use super::*;
use auth::User;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as URL};
use hmac::{Hmac, Mac};

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/orders/{id}/video", post(token))
        .route("/orders/{id}/frame", post(send_frame).get(frame))
        .route("/orders/{id}/snapshot", post(request_frame))
}

fn sign(app: &App, identity: String, video: Value, seconds: i64) -> String {
    let now = Utc::now().timestamp();
    let header = URL.encode(br#"{"alg":"HS256","typ":"JWT"}"#);
    let payload=URL.encode(json!({"iss":app.config.livekit_key,"sub":identity,"video":video,"nbf":now-8,"exp":now+seconds}).to_string());
    let mut mac =
        Hmac::<sha2::Sha256>::new_from_slice(app.config.livekit_secret.as_bytes()).expect("hmac");
    mac.update(format!("{header}.{payload}").as_bytes());
    format!(
        "{header}.{payload}.{}",
        URL.encode(mac.finalize().into_bytes())
    )
}
async fn token(State(app): State<App>, user: User, Path(id): Path<Uuid>) -> Api {
    let order: orders::Order = sqlx::query_as("SELECT * FROM orders WHERE id=$1")
        .bind(id)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(missing)?;
    let customer = order.role(&user)?;
    if !matches!(order.status.as_str(), "accepted" | "live" | "paused")
        || order.demo
        || order.kind != "video"
        || order.scheduled_at > Utc::now()
        || order.deadline <= Utc::now()
    {
        return Err(conflict("Эфир недоступен"));
    }
    let grants = json!({"roomJoin":true,"room":id,"canSubscribe":customer,"canPublish":!customer,"canPublishData":false,
   "canPublishSources":if customer{vec![]}else{vec!["camera"]},"canUpdateOwnMetadata":false});
    let jwt = sign(&app, user.id.to_string(), grants, 90);
    Ok(Json(
        json!({"url":app.config.livekit_url,"token":jwt,"role":if customer{"viewer"}else{"publisher"}}),
    ))
}

async fn service(app: &App, id: Uuid, method: &str, body: Value) -> Api<Value> {
    let jwt = sign(
        app,
        "muno-control".to_string(),
        json!({"roomAdmin":true,"roomCreate":true,"room":id}),
        30,
    );
    let url = app.config.livekit_url.replacen("ws", "http", 1);
    let fail = || unavailable("Видеосервер временно недоступен");
    app.client
        .post(format!(
            "{}/twirp/livekit.RoomService/{method}",
            url.trim_end_matches('/')
        ))
        .timeout(std::time::Duration::from_secs(2))
        .bearer_auth(jwt)
        .json(&body)
        .send()
        .await
        .map_err(|_| fail())?
        .error_for_status()
        .map_err(|_| fail())?
        .json()
        .await
        .map_err(|_| fail())
}
pub(crate) async fn is_publishing(app: &App, id: Uuid, identity: Uuid) -> Api<bool> {
    let data = service(app, id, "ListParticipants", json!({"room":id})).await?;
    Ok(data["participants"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|p| {
            p["identity"] == identity.to_string()
                && p["tracks"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|t| (t["type"] == "VIDEO" || t["type"] == 1) && t["muted"] != true)
        }))
}
pub(crate) async fn close(app: &App, id: Uuid) {
    let _ = service(app, id, "DeleteRoom", json!({"room":id})).await;
}

async fn request_frame(State(app): State<App>, user: User, Path(id): Path<Uuid>) -> Api {
    request(&app, &user, id).await.map(Json)
}
pub(crate) async fn request(app: &App, user: &User, id: Uuid) -> Api<Value> {
    app.limit(&format!("frame:{}", user.id), 5, 60).await?;
    let mut tx = app.db.begin().await?;
    let order = orders::lock(&mut tx, id).await?;
    rights::recheck(&mut tx, user).await?;
    if !order.role(user)? || order.status != "live" || order.demo {
        return Err(denied());
    }
    if let Some((seq, left)) = sqlx::query_as::<_, (i64, i32)>(
        "SELECT seq,ceil(extract(epoch from(valid_until-now())))::int FROM events
    WHERE order_id=$1 AND code='photo_request' AND valid_until>now() ORDER BY seq DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    {
        tx.commit().await?;
        return Ok(json!({"request":seq,"expires_in":left}));
    }
    let seq:i64=sqlx::query_scalar("INSERT INTO events(order_id,actor,category,code,valid_until) VALUES($1,$2,'status','photo_request',now()+interval '60 seconds') RETURNING seq")
    .bind(id).bind(user.id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    order.notify(app);
    Ok(json!({"request":seq,"expires_in":60}))
}

// Decode and re-encode only pixel data. In particular no APP1 (GPS / EXIF),
// embedded thumbnail, free text comments or device identifiers survive.
fn clean_frame(input: &[u8]) -> Api<Vec<u8>> {
    use jpeg_decoder::{Decoder, PixelFormat};
    use jpeg_encoder::{ColorType, Encoder};
    let invalid = || bad("Нужен снимок JPEG до 800 КБ");
    if input.len() > 800_000
        || !input.starts_with(&[255, 216, 255])
        || !input.ends_with(&[255, 217])
    {
        return Err(invalid());
    }
    let mut decoder = Decoder::new(input);
    decoder.set_max_decoding_buffer_size(3 * 3840 * 2160);
    decoder.read_info().map_err(|_| invalid())?;
    let info = decoder.info().ok_or_else(invalid)?;
    if info.width.max(info.height) > 4096
        || u32::from(info.width) * u32::from(info.height) > 3840 * 2160
    {
        return Err(invalid());
    }
    let color = match info.pixel_format {
        PixelFormat::RGB24 => ColorType::Rgb,
        PixelFormat::L8 => ColorType::Luma,
        _ => return Err(invalid()),
    };
    let pixels = decoder.decode().map_err(|_| invalid())?;
    let mut clean = Vec::new();
    for quality in [82, 65, 46] {
        clean.clear();
        Encoder::new(&mut clean, quality)
            .encode(&pixels, info.width, info.height, color)
            .map_err(|_| invalid())?;
        if clean.len() <= 800_000 {
            return Ok(clean);
        }
    }
    Err(invalid())
}

async fn send_frame(
    State(app): State<App>,
    user: User,
    Path(id): Path<Uuid>,
    mut form: axum::extract::Multipart,
) -> Api {
    // Never keep a reservation locked while waiting for an upload or processing a frame.
    app.limit(&format!("upload:{}", user.id), 8, 60).await?;
    let request:i64=sqlx::query_scalar("SELECT e.seq FROM orders o JOIN events e ON o.id=e.order_id
   WHERE o.id=$1 AND o.provider=$2 AND o.status='live' AND e.code='photo_request' AND e.valid_until>now()
   ORDER BY e.seq DESC LIMIT 1").bind(id).bind(user.id).fetch_optional(&app.db).await?.ok_or_else(denied)?;
    let field = form
        .next_field()
        .await
        .map_err(|_| bad("Ошибка файла"))?
        .ok_or_else(missing)?;
    let bytes = field.bytes().await.map_err(|_| bad("Ошибка снимка"))?;
    let slot = app
        .images
        .clone()
        .try_acquire_owned()
        .map_err(|_| unavailable("Обрабатывается другой снимок. Повторите ещё раз"))?;
    let clean = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        clean_frame(&bytes)
    })
    .await
    .map_err(|_| bad("Не удалось прочитать снимок"))??;
    let mut tx = app.db.begin().await?;
    let order = orders::lock(&mut tx, id).await?;
    if order.provider != Some(user.id) || order.status != "live" {
        return Err(denied());
    }
    let active=sqlx::query("UPDATE events SET valid_until=now() WHERE order_id=$1 AND code='photo_request' AND seq=$2 AND valid_until>now()")
   .bind(id).bind(request).execute(&mut *tx).await?;
    if active.rows_affected() == 0 {
        return Err(conflict("Запрос снимка истёк"));
    }
    let seq:i64=sqlx::query_scalar("INSERT INTO events(order_id,actor,category,code,valid_until) VALUES($1,$2,'status','photo_ready',now()+interval '180 seconds') RETURNING seq")
    .bind(id).bind(user.id).fetch_one(&mut *tx).await?;
    let _: () = redis::cmd("SET")
        .arg(format!("muno:frame:{id}:{seq}"))
        .arg(clean)
        .arg("EX")
        .arg(180u32)
        .query_async(&mut app.redis.clone())
        .await
        .map_err(|_| unavailable("Не удалось сохранить снимок"))?;
    tx.commit().await?;
    order.notify(&app);
    Ok(Json(json!({"ok":true})))
}

pub(crate) async fn load_frame(app: &App, user: &User, id: Uuid) -> Api<Vec<u8>> {
    let order: orders::Order = sqlx::query_as("SELECT * FROM orders WHERE id=$1")
        .bind(id)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(missing)?;
    order.authorize(user)?;
    if order.status != "live" {
        return Err(denied());
    }
    let seq:i64=sqlx::query_scalar("SELECT seq FROM events WHERE order_id=$1 AND code='photo_ready' AND valid_until>now() ORDER BY seq DESC LIMIT 1")
    .bind(id).fetch_optional(&app.db).await?.ok_or_else(missing)?;
    let bytes: Option<Vec<u8>> = redis::cmd("GET")
        .arg(format!("muno:frame:{id}:{seq}"))
        .query_async(&mut app.redis.clone())
        .await
        .map_err(|_| unavailable("Снимок недоступен"))?;
    bytes.ok_or_else(missing)
}
async fn frame(State(app): State<App>, user: User, Path(id): Path<Uuid>) -> Api<Response> {
    Ok((
        [(axum::http::header::CONTENT_TYPE, "image/jpeg")],
        load_frame(&app, &user, id).await?,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snapshot_removes_embedded_metadata() {
        let mut encoded = Vec::new();
        jpeg_encoder::Encoder::new(&mut encoded, 80)
            .encode(&[90; 3 * 16 * 16], 16, 16, jpeg_encoder::ColorType::Rgb)
            .unwrap();
        let tag = b"Exif\0\0GPS-location-fake";
        let segment = [vec![0xff, 0xe1, 0, tag.len() as u8 + 2], tag.to_vec()].concat();
        encoded.splice(2..2, segment);
        let result = clean_frame(&encoded).unwrap();
        assert!(!result.windows(tag.len()).any(|s| s == tag));
        assert!(clean_frame(&result).is_ok());
        assert!(clean_frame(&encoded[..encoded.len() / 2]).is_err());
        assert!(clean_frame(&[255, 216, 255, 1, 2, 255, 217]).is_err());
    }
}
