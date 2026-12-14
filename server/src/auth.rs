use super::*;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    extract::Request,
    http::{header, request::Parts},
    middleware::Next,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{RngCore, rngs::OsRng};
use sha2::{Digest, Sha256};

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/auth/session", get(session))
        .route("/me", get(me).patch(update))
        .route("/ws", get(socket))
}

pub(crate) fn secret() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

pub(crate) fn digest(token: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(token.as_bytes()))
}

pub(crate) fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
}

pub(crate) async fn guard(State(app): State<App>, req: Request, next: Next) -> Api<Response> {
    let h = req.headers();
    let path = req.uri().path();
    if let Some(origin) = h.get(header::ORIGIN) {
        let source = origin.to_str().map_err(|_| denied())?;
        if source != app.config.origin
            && !(app.config.sandbox
                && source == format!("http://localhost:{}", app.config.listen.port()))
        {
            return Err(denied());
        }
    }
    if app.config.sandbox
        && h.get(header::HOST).is_some_and(|host| {
            let name = host.to_str().unwrap_or("").split(':').next().unwrap_or("");
            !matches!(name, "127.0.0.1" | "localhost" | "10.0.2.2")
        })
    {
        return Err(denied());
    }
    if !matches!(
        *req.method(),
        axum::http::Method::GET | axum::http::Method::HEAD
    ) && path.starts_with("/api/")
        && !h.get(header::CONTENT_TYPE).is_some_and(|v| {
            v.as_bytes().starts_with(b"application/json")
                || v.as_bytes().starts_with(b"multipart/form-data") && h.contains_key("x-muno")
        })
    {
        return Err(bad("Ожидается JSON"));
    }
    if matches!(
        path,
        "/api/auth/login" | "/api/auth/register" | "/oauth/register" | "/oauth/token"
    ) {
        let ip = req
            .extensions()
            .get::<axum::extract::ConnectInfo<SocketAddr>>()
            .map(|addr| addr.0.ip().to_string())
            .unwrap_or_default();
        app.limit(
            &format!("access:{ip}"),
            if app.config.sandbox { 300 } else { 30 },
            60,
        )
        .await?;
    }
    Ok(next.run(req).await)
}

#[derive(Clone)]
pub(crate) struct User {
    pub id: Uuid,
    pub admin: bool,
    pub lang: String,
    pub session: String,
    pub agent: Option<Uuid>,
}
impl User {
    pub(crate) fn require_admin(&self) -> Api<()> {
        if self.admin && self.agent.is_none() {
            Ok(())
        } else {
            Err(denied())
        }
    }
}

fn session_token(headers: &HeaderMap) -> Option<&str> {
    bearer(headers).or_else(|| {
        headers
            .get(header::COOKIE)?
            .to_str()
            .ok()?
            .split(';')
            .find_map(|s| s.trim().strip_prefix("muno="))
    })
}
pub(crate) async fn session_is_valid(app: &App, headers: &HeaderMap) -> Api<bool> {
    let Some(token) = session_token(headers) else {
        return Ok(false);
    };
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE digest=$1 AND expires_at>now() AND NOT a.suspended)")
        .bind(digest(token)).fetch_one(&app.db).await?)
}

impl FromRequestParts<App> for User {
    type Rejection = Problem;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Api<Self> {
        let token = session_token(&parts.headers).ok_or_else(unauth)?;
        let session = digest(token);
        let (id,admin,lang):(Uuid,bool,String)=sqlx::query_as("SELECT a.id,a.admin,a.lang FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.digest=$1 AND s.expires_at>now() AND NOT a.suspended")
      .bind(&session).fetch_optional(&app.db).await?.ok_or_else(unauth)?;
        Ok(User {
            id,
            admin,
            lang,
            session,
            agent: None,
        })
    }
}

async fn session(state: State<App>, user: Result<User, Problem>) -> Api {
    match user {
        Ok(user) => me(state, user).await,
        Err(Problem(StatusCode::UNAUTHORIZED, _)) => Ok(Json(Value::Null)),
        Err(other) => Err(other),
    }
}

#[derive(Deserialize)]
struct Credentials {
    email: String,
    password: String,
    alias: Option<String>,
    lang: Option<String>,
}

pub(crate) fn language(lang: &str) -> Api<&str> {
    if commands::languages().contains(&lang) {
        Ok(lang)
    } else {
        Err(bad("Выберите поддерживаемый язык"))
    }
}
fn email(input: &str) -> Api<String> {
    let s = text_limit(input, 5, 220)?.to_lowercase();
    if s.contains(char::is_whitespace)
        || s.matches('@').count() != 1
        || s.starts_with('@')
        || !s.split('@').next_back().is_some_and(|s| s.contains('.'))
    {
        return Err(bad("Проверьте электронную почту"));
    }
    Ok(s)
}

async fn password(app: &App, pass: String, hash: Option<String>) -> Api<String> {
    if pass.len() > 256 || pass.chars().count() < 10 {
        return Err(bad("Пароль должен содержать не менее 10 символов"));
    }
    let slot = app
        .hasher
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| unavailable("Вход недоступен"))?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        if let Some(encoded) = hash {
            let parsed = PasswordHash::new(&encoded).map_err(|_| unauth())?;
            Argon2::default()
                .verify_password(pass.as_bytes(), &parsed)
                .map_err(|_| {
                    Problem(StatusCode::UNAUTHORIZED, "Неверная почта или пароль".into())
                })?;
            Ok(encoded)
        } else {
            Argon2::default()
                .hash_password(pass.as_bytes(), &SaltString::generate(&mut OsRng))
                .map(|h| h.to_string())
                .map_err(|_| unavailable("Регистрация недоступна"))
        }
    })
    .await
    .map_err(|_| unavailable("Вход недоступен"))?
}
async fn issue(app: &App, id: Uuid, headers: &HeaderMap) -> Api<Response> {
    let token = secret();
    sqlx::query(
        "INSERT INTO sessions(digest,account_id,expires_at) VALUES($1,$2,now()+interval '30 days')",
    )
    .bind(digest(&token))
    .bind(id)
    .execute(&app.db)
    .await?;
    let secure = if app.config.origin.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    let cookie = format!("muno={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000{secure}");
    let mut data = json!({"id":id});
    if headers.get("x-muno-client").is_some_and(|s| s == "native") {
        data["token"] = json!(token);
    }
    Ok(([(header::SET_COOKIE, cookie)], Json(data)).into_response())
}
async fn login(
    State(app): State<App>,
    h: HeaderMap,
    Json(input): Json<Credentials>,
) -> Api<Response> {
    let row: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT id,password_hash FROM accounts WHERE email=$1 AND NOT suspended AND NOT robot",
    )
    .bind(email(&input.email)?)
    .fetch_optional(&app.db)
    .await?;
    let Some((id, hash)) = row else {
        password(&app, input.password, None).await?;
        return Err(Problem(
            StatusCode::UNAUTHORIZED,
            "Неверная почта или пароль".into(),
        ));
    };
    password(&app, input.password, Some(hash)).await?;
    issue(&app, id, &h).await
}
async fn register(
    State(app): State<App>,
    h: HeaderMap,
    Json(input): Json<Credentials>,
) -> Api<Response> {
    let alias = commands::public_name(text_limit(input.alias.as_deref().unwrap_or(""), 2, 40)?)?;
    let email = email(&input.email)?;
    let lang = language(input.lang.as_deref().unwrap_or("ru"))?;
    let hash = password(&app, input.password, None).await?;
    let id = create(&app, email, hash, alias, lang, false).await?;
    issue(&app, id, &h).await
}
async fn create(
    app: &App,
    email: String,
    hash: String,
    alias: &str,
    lang: &str,
    admin: bool,
) -> Api<Uuid> {
    let mut tx = app.db.begin().await?;
    let id:Uuid=sqlx::query_scalar("INSERT INTO accounts(email,password_hash,alias,lang,admin) VALUES($1,$2,$3,$4,$5) RETURNING id")
   .bind(email).bind(hash).bind(alias).bind(lang).bind(admin).fetch_one(&mut *tx).await?;
    if app.config.sandbox {
        finance::entry(
            &mut tx,
            Some(id),
            None,
            "sandbox",
            100 * pricing::GRAM,
            0,
            &format!("demo:{id}"),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(id)
}

async fn logout(State(app): State<App>, user: User) -> Api<Response> {
    sqlx::query("DELETE FROM sessions WHERE digest=$1")
        .bind(&user.session)
        .execute(&app.db)
        .await?;
    sqlx::query("UPDATE providers SET online=false WHERE account_id=$1")
        .bind(user.id)
        .execute(&app.db)
        .await?;
    Ok((
        [(
            header::SET_COOKIE,
            "muno=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
        )],
        Json(json!({"ok":true})),
    )
        .into_response())
}
async fn me(State(app): State<App>, user: User) -> Api {
    let mut info: Value = sqlx::query_scalar(
        r#"SELECT jsonb_build_object(
   'id',a.id,'alias',a.alias,'email',a.email,'lang',a.lang,'balance',a.balance,'admin',a.admin,
   'held',coalesce((SELECT sum(held_delta) FROM ledger WHERE account_id=a.id),0),
   'earned',coalesce((SELECT sum(delta) FROM ledger WHERE account_id=a.id AND entry='payout'),0),
   'ratings',(SELECT jsonb_agg(to_jsonb(s)-'id') FROM scores s WHERE s.id=a.id))
   FROM accounts a WHERE id=$1"#,
    )
    .bind(user.id)
    .fetch_one(&app.db)
    .await?;
    info["provider"] = people::profile(&app, user.id).await?.unwrap_or(Value::Null);
    info["sandbox"] = json!(app.config.sandbox);
    info["network"] = json!(app.config.mode());
    Ok(Json(info))
}
#[derive(Deserialize)]
struct Preferences {
    alias: String,
    lang: String,
}
async fn update(State(app): State<App>, user: User, Json(p): Json<Preferences>) -> Api {
    sqlx::query("UPDATE accounts SET alias=$1,lang=$2 WHERE id=$3")
        .bind(commands::public_name(text_limit(&p.alias, 2, 40)?)?)
        .bind(language(&p.lang)?)
        .bind(user.id)
        .execute(&app.db)
        .await?;
    me(State(app), user).await
}

async fn socket(
    State(app): State<App>,
    user: User,
    ws: axum::extract::WebSocketUpgrade,
) -> Response {
    use axum::extract::ws::Message;
    let mut rx = app.bus.subscribe();
    ws.max_message_size(1024).on_upgrade(move|mut conn|async move{
   let mut ping=tokio::time::interval(std::time::Duration::from_secs(20));
   loop{
     tokio::select!{
       _=ping.tick()=>{
         if !session_active(&app,&user).await || conn.send(Message::Ping(vec![].into())).await.is_err(){break}
       }
       item=rx.recv()=>{
         let payload=match item{
          Ok(n) if n.users.is_empty() || n.users.contains(&user.id)=>n.payload,
          Err(broadcast::error::RecvError::Lagged(_))=>json!({"type":"refresh"}),
          _=>continue
         };
         if payload["type"]=="message" && !session_active(&app,&user).await{break}
         if conn.send(Message::Text(payload.to_string().into())).await.is_err(){break}
       }
       msg=conn.recv()=>if matches!(msg,None|Some(Err(_))|Some(Ok(Message::Close(_)))){break}
     }
   }
 })
}

async fn session_active(app: &App, user: &User) -> bool {
    sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE digest=$1 AND expires_at>now() AND NOT a.suspended)")
        .bind(&user.session).fetch_one(&app.db).await.unwrap_or(false)
}

pub(crate) async fn seed(app: &App) -> anyhow::Result<()> {
    for (name, nick, admin) in [
        ("demo", "Давид", false),
        ("host", "Мика", false),
        ("admin", "Арбитр", true),
    ] {
        let addr = format!("{name}@muno.test");
        if !sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM accounts WHERE email=$1)")
            .bind(&addr)
            .fetch_one(&app.db)
            .await?
        {
            let hash = password(app, "Tokyo-284-local!".into(), None)
                .await
                .map_err(|e| anyhow::anyhow!("{e:?}"))?;
            create(app, addr, hash, nick, "ru", admin)
                .await
                .map_err(|e| anyhow::anyhow!("{e:?}"))?;
        }
    }
    sqlx::query(r#"WITH actors AS (
    INSERT INTO accounts (email,password_hash,alias,lang,robot)
    SELECT slug||'-'||n::text||'@walk.local','!', 'Sapien '||((ARRAY[284,132,615,374,906,528])[n]+(weight-1)*11)::text,
         'ru',true FROM cities CROSS JOIN generate_series(1,6) n
    WHERE weight<100 AND n<=greatest(2,7-weight)
    ON CONFLICT DO NOTHING RETURNING id,email
 )
 INSERT INTO providers(account_id,city,position,timezone,hourly,eta,max_minutes,from_hour,to_hour,device,movement,quality,online,verified_handsfree)
 SELECT a.id,c.slug,ST_SetSRID(ST_MakePoint(c.lon+(ARRAY[-0.0015,0.002,0.0039,-0.0048,-0.003,0.0052])[n],c.lat+(ARRAY[0.001,0.0019,-0.002,-0.0028,0.0039,0.004])[n]),4326)::geography,
    c.zone,(ARRAY[12,8,11,9,14,7])[n]::bigint*1000000000,(ARRAY[1,4,3,7,5,2])[n],(ARRAY[120,60,30,120,60,30])[n],0,24,
    (ARRAY['glasses','phone','external','phone','360','phone'])[n],
    CASE WHEN n=3 THEN 'bike' ELSE 'walk' END,(ARRAY[30,10,20,10,40,0])[n],true,n IN (1,3)
 FROM actors a JOIN cities c ON a.email LIKE c.slug||'-%' CROSS JOIN generate_series(1,6) n
 WHERE a.email=c.slug||'-'||n::text||'@walk.local'"#).execute(&app.db).await?;
    Ok(())
}
