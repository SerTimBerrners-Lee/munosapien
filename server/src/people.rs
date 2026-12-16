use super::*;
use auth::User;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/cities", get(cities))
        .route("/area", get(area))
        .route("/places", get(places))
        .route("/providers", get(providers))
        .route("/provider", post(save))
        .route("/provider/heartbeat", post(heartbeat))
        .route("/provider/check", post(check))
        .route("/provider/offline", post(offline))
        .route("/routes", get(route))
        .route("/catalog", get(|| async { Json(commands::catalog()) }))
}
pub(crate) async fn city_data(app: &App) -> Api<Vec<Value>> {
    regional(app, None).await
}
async fn regional(app: &App, slug: Option<&str>) -> Api<Vec<Value>> {
    Ok(sqlx::query_scalar(r#"SELECT to_jsonb(c)||jsonb_build_object(
   'online',(SELECT count(*) FROM available p WHERE p.city=c.slug AND ST_DWithin(p.position,ST_SetSRID(ST_MakePoint(c.lon,c.lat),4326)::geography,30000)),
   'hourly_usd',r.hourly_usd,'period',r.period,'source',r.source,'gram_usd',f.usd,'fx_at',f.updated_at
 ) FROM cities c LEFT JOIN rates r ON r.iso=c.iso AND r.period::int>=extract(year FROM now())-6
 LEFT JOIN fx f ON f.asset='GRAM' AND f.updated_at>now()-interval '48 hours'
 WHERE ($1::text IS NULL AND c.weight<100) OR c.slug=$1
 ORDER BY c.weight"#).bind(slug).fetch_all(&app.db).await?)
}
async fn cities(State(app): State<App>) -> Api {
    Ok(Json(json!(city_data(&app).await?)))
}

#[derive(Deserialize)]
struct Area {
    lat: f64,
    lon: f64,
    city: Option<String>,
}

async fn area(State(app): State<App>, Query(point): Query<Area>) -> Api {
    app.limit("area", 600, 60).await?;
    let slug = geo::resolve(&app, point.city.as_deref(), point.lat, point.lon).await?;
    Ok(Json(
        regional(&app, Some(&slug))
            .await?
            .pop()
            .ok_or_else(missing)?,
    ))
}

#[derive(Deserialize)]
struct Search {
    q: String,
}
async fn places(State(app): State<App>, headers: HeaderMap, Query(q): Query<Search>) -> Api {
    let term = text_limit(&q.q, 2, 100)?;
    app.limit("city-index", 1200, 60).await?;
    let mut found: Vec<Value> = city_data(&app)
        .await?
        .into_iter()
        .filter(|c| {
            ["slug", "name", "country", "district"].iter().any(|k| {
                c[*k]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase()
                    .contains(&term.to_lowercase())
            })
        })
        .collect();
    let global = geo::find(term);
    let featured: Vec<_> = found
        .iter()
        .map(|r| {
            format!(
                "{}, {}",
                r["name"].as_str().unwrap_or_default(),
                r["country"].as_str().unwrap_or_default()
            )
        })
        .collect();
    found.extend(
        global
            .into_iter()
            .filter(|v| !featured.iter().any(|name| v["name"] == *name)),
    );
    if !app.config.map_key.is_empty() && auth::session_is_valid(&app, &headers).await? {
        match lookup(&app, term).await {
            Ok(mut result) => found.append(&mut result),
            Err(error) if found.is_empty() => return Err(error),
            Err(_) => tracing::debug!("using local city catalog"),
        }
    }
    Ok(Json(json!(found)))
}

async fn lookup(app: &App, term: &str) -> Api<Vec<Value>> {
    app.limit("geocode", 100, 60).await?;
    let mut found = Vec::new();
    let mut url = url::Url::parse("https://api.maptiler.com/geocoding/").unwrap();
    url.path_segments_mut()
        .unwrap()
        .pop_if_empty()
        .push(&format!("{term}.json"));
    let response = app
        .client
        .get(url)
        .query(&[
            ("key", app.config.map_key.as_str()),
            ("language", "ru"),
            ("limit", "5"),
        ])
        .timeout(std::time::Duration::from_secs(2))
        .send()
        .await
        .map_err(|_| unavailable("Поиск адресов недоступен"))?;
    let data: Value = response
        .error_for_status()
        .map_err(|_| unavailable("Поиск адресов недоступен"))?
        .json()
        .await
        .map_err(|_| bad("Не удалось прочитать адреса"))?;
    for feature in data["features"].as_array().into_iter().flatten() {
        let (Some(lon), Some(lat)) = (feature["center"][0].as_f64(), feature["center"][1].as_f64())
        else {
            continue;
        };
        found.push(json!({"name":feature["place_name"],"lat":lat,"lon":lon}));
    }
    Ok(found)
}
pub(crate) fn coordinates(lat: f64, lon: f64) -> Api<()> {
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return Err(bad("Проверьте координаты"));
    }
    Ok(())
}

#[derive(Deserialize)]
pub(crate) struct Nearby {
    pub lat: f64,
    pub lon: f64,
    pub radius: Option<i32>,
    pub minutes: Option<i32>,
    pub kind: Option<String>,
}

pub(crate) async fn search(app: &App, q: &Nearby) -> Api<Vec<Value>> {
    coordinates(q.lat, q.lon)?;
    // One coarse public cell per provider, independent of the search origin.
    let data=sqlx::query_scalar(r#"WITH candidates AS (
   SELECT a.*,ST_SnapToGrid(a.position::geometry,0.0025) AS cell FROM available a
   WHERE a.max_minutes>=$4 AND ST_DWithin(a.position,ST_SetSRID(ST_MakePoint($1,$2),4326)::geography,$3::float8+250)
     AND fits_booking(a.timezone,a.from_hour,a.to_hour,now(),$4*60,a.eta,$5)
     AND free_period(a.account_id,now(),$4*60,a.eta)
 )
 SELECT jsonb_build_object('id',p.account_id,'alias',p.alias,'lang',p.lang,'device',p.device,'movement',p.movement,
   'lat',ST_Y(p.cell),'lon',ST_X(p.cell),'hourly',p.hourly,'eta',p.eta,'from_hour',p.from_hour,'to_hour',p.to_hour,
   'max_minutes',p.max_minutes,'quality',p.quality,'rating',s.rating,'reviews',s.reviews,'demo',p.robot,
   'meters',round(ST_Distance(p.cell::geography,ST_SetSRID(ST_MakePoint($1,$2),4326)::geography)/50)*50)
 FROM candidates p JOIN scores s ON s.id=p.account_id AND s.as_provider
 WHERE ST_DWithin(p.cell::geography,ST_SetSRID(ST_MakePoint($1,$2),4326)::geography,$3)
 ORDER BY p.robot,p.eta=1 DESC,s.rating DESC,p.quality DESC,p.hourly LIMIT 100"#)
 .bind(q.lon).bind(q.lat).bind(f64::from(q.radius.unwrap_or(3000).clamp(200,30000))).bind(q.minutes.unwrap_or(15).clamp(15,120)).bind(q.kind.as_deref()!=Some("errand")).fetch_all(&app.db).await?;
    Ok(data)
}
async fn providers(State(app): State<App>, Query(q): Query<Nearby>) -> Api {
    Ok(Json(json!(search(&app, &q).await?)))
}
pub(crate) async fn profile(app: &App, id: Uuid) -> Api<Option<Value>> {
    let mut data:Option<Value>=sqlx::query_scalar(r#"SELECT (to_jsonb(p)-'position')||jsonb_build_object('lat',ST_Y(p.position::geometry),'lon',ST_X(p.position::geometry),
 'visible',EXISTS(SELECT 1 FROM available a WHERE a.account_id=p.account_id)) FROM providers p WHERE p.account_id=$1"#)
 .bind(id).fetch_optional(&app.db).await?;
    if let Some(item) = &mut data
        && let Some(slug) = item["city"].as_str()
    {
        item["area"] = regional(app, Some(slug)).await?.pop().ok_or_else(missing)?;
    }
    Ok(data)
}

#[derive(Deserialize)]
struct Profile {
    city: String,
    lat: f64,
    lon: f64,
    hourly: i64,
    eta: i32,
    max_minutes: i32,
    from_hour: i32,
    to_hour: i32,
    device: String,
    movement: String,
    online: bool,
    timezone: Option<String>,
}

async fn save(State(app): State<App>, user: User, Json(p): Json<Profile>) -> Api {
    let city = geo::resolve(&app, Some(&p.city), p.lat, p.lon).await?;
    let zone = if let Some(z) = p.timezone {
        z.parse::<chrono_tz::Tz>()
            .map_err(|_| bad("Неизвестный часовой пояс"))?
            .to_string()
    } else {
        sqlx::query_scalar("SELECT zone FROM cities WHERE slug=$1")
            .bind(&city)
            .fetch_optional(&app.db)
            .await?
            .ok_or_else(missing)?
    };
    sqlx::query(r#"INSERT INTO providers(account_id,city,position,timezone,hourly,eta,max_minutes,from_hour,to_hour,device,movement,online)
 VALUES($1,$2,ST_SetSRID(ST_MakePoint($3,$4),4326)::geography,$5,$6,$7,$8,$9,$10,$11,$12,$13)
 ON CONFLICT(account_id) DO UPDATE SET city=$2,position=excluded.position,timezone=$5,hourly=$6,eta=$7,max_minutes=$8,
 from_hour=$9,to_hour=$10,device=$11,movement=$12,online=$13,seen_at=now(),
 quality=CASE WHEN providers.device=$11 THEN providers.quality ELSE 0 END,
 equipment=CASE WHEN providers.device=$11 THEN providers.equipment END,
 verified_handsfree=providers.verified_handsfree AND providers.device=$11,verified_360=providers.verified_360 AND providers.device=$11"#)
 .bind(user.id).bind(&city).bind(p.lon).bind(p.lat).bind(zone).bind(p.hourly).bind(p.eta).bind(p.max_minutes).bind(p.from_hour).bind(p.to_hour)
 .bind(p.device).bind(p.movement).bind(p.online).execute(&app.db).await?;
    app.notify(vec![], json!({"type":"availability"}));
    Ok(Json(profile(&app, user.id).await?.ok_or_else(missing)?))
}

#[derive(Deserialize)]
struct Beat {
    lat: Option<f64>,
    lon: Option<f64>,
}
async fn heartbeat(State(app): State<App>, user: User, Json(p): Json<Beat>) -> Api {
    if let (Some(lat), Some(lon)) = (p.lat, p.lon) {
        coordinates(lat, lon)?;
        sqlx::query("UPDATE providers SET seen_at=now(),position=ST_SetSRID(ST_MakePoint($1,$2),4326)::geography WHERE account_id=$3 AND online")
      .bind(lon).bind(lat).bind(user.id).execute(&app.db).await?;
    } else {
        sqlx::query("UPDATE providers SET seen_at=now() WHERE account_id=$1 AND online")
            .bind(user.id)
            .execute(&app.db)
            .await?;
    }
    Ok(Json(json!({"ok":true})))
}
async fn offline(State(app): State<App>, user: User) -> Api {
    sqlx::query("UPDATE providers SET online=false WHERE account_id=$1")
        .bind(user.id)
        .execute(&app.db)
        .await?;
    app.notify(vec![], json!({"type":"availability"}));
    Ok(Json(json!({"online":false})))
}

#[derive(Deserialize, serde::Serialize)]
struct Diagnostic {
    width: u32,
    height: u32,
    frames: u32,
    seconds: f64,
    latency_ms: f64,
    dropped: u32,
    privacy: bool,
}
impl Diagnostic {
    fn grade(&self, hands: bool, sphere: bool) -> Api<i32> {
        if self.seconds < 3.0
            || self.frames < 3
            || self.dropped > self.frames
            || !self.privacy
            || self.latency_ms < 0.0
            || self.width == 0
            || self.height == 0
        {
            return Err(bad("Проверьте камеру и защиту лиц"));
        }
        let hd = self.width.min(self.height) >= 720
            && self.frames as f64 / self.seconds >= 15.0
            && self.dropped as f64 / self.frames as f64 <= 0.10
            && self.latency_ms <= 600.0;
        Ok(if !hd {
            0
        } else if sphere {
            40
        } else if hands && self.width.min(self.height) >= 1080 {
            30
        } else if hands {
            20
        } else {
            10
        })
    }
}
async fn check(State(app): State<App>, user: User, Json(d): Json<Diagnostic>) -> Api {
    let (hands, sphere, device): (bool, bool, String) = sqlx::query_as(
        "SELECT verified_handsfree,verified_360,device FROM providers WHERE account_id=$1",
    )
    .bind(user.id)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(|| bad("Сначала сохраните профиль исполнителя"))?;
    let grade = d.grade(hands, sphere)?;
    let updated = sqlx::query(
        "UPDATE providers SET equipment=$1,quality=$2 WHERE account_id=$3 AND device=$4",
    )
    .bind(json!(d))
    .bind(grade)
    .bind(user.id)
    .bind(device)
    .execute(&app.db)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(conflict("Камера изменилась. Повторите проверку"));
    }
    Ok(Json(json!({"quality":grade})))
}

#[derive(Deserialize)]
struct Route {
    lat: f64,
    lon: f64,
    to_lat: f64,
    to_lon: f64,
}
async fn route(State(app): State<App>, _: User, Query(q): Query<Route>) -> Api {
    coordinates(q.lat, q.lon)?;
    coordinates(q.to_lat, q.to_lon)?;
    if app.config.map_key.is_empty() {
        return Err(unavailable("Маршруты не настроены"));
    }
    app.limit("routes", 120, 60).await?;
    let url = format!(
        "https://api.maptiler.com/routing/v1/directions/pedestrian/{},{};{},{}",
        q.lon, q.lat, q.to_lon, q.to_lat
    );
    let r = app
        .client
        .get(url)
        .query(&[
            ("key", app.config.map_key.as_str()),
            ("geometries", "geojson"),
        ])
        .send()
        .await
        .map_err(|_| unavailable("Маршрут недоступен"))?;
    let data: Value = r
        .error_for_status()
        .map_err(|_| unavailable("Маршрут недоступен"))?
        .json()
        .await
        .map_err(|_| bad("Некорректный маршрут"))?;
    Ok(Json(data))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn diagnostic_does_not_trust_device_name() {
        let mut d = Diagnostic {
            width: 1920,
            height: 1080,
            frames: 80,
            seconds: 4.,
            latency_ms: 65.,
            dropped: 1,
            privacy: true,
        };
        assert_eq!(d.grade(false, false).unwrap(), 10);
        assert_eq!(d.grade(true, false).unwrap(), 30);
        d.privacy = false;
        assert!(d.grade(true, true).is_err());
    }
    #[test]
    fn invalid_coordinates_are_rejected() {
        assert!(coordinates(f64::NAN, 0.).is_err());
        assert!(coordinates(0., -180.1).is_err());
    }
}
