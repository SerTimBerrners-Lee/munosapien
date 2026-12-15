use super::*;
use auth::{User, digest, secret};
use axum::{Form, response::Redirect};
use url::Url;

const SCOPES: &[&str] = &["read", "order", "commands", "photo", "extend", "finish"];

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/access", get(list).post(issue))
        .route("/access/{id}/revoke", post(revoke))
        .route("/access/request", get(consent).post(approve))
}
pub(crate) fn oauth_routes() -> Router<App> {
    Router::new()
        .route("/.well-known/oauth-authorization-server", get(metadata))
        .route("/.well-known/oauth-protected-resource/mcp", get(resource))
        .route("/.well-known/oauth-protected-resource", get(resource))
        .route("/oauth/register", post(register))
        .route("/oauth/authorize", get(authorize))
        .route("/oauth/token", post(token))
}

async fn metadata(State(app): State<App>) -> Json<Value> {
    let host = &app.config.origin;
    Json(
        json!({"issuer":host,"authorization_endpoint":format!("{host}/oauth/authorize"),
    "token_endpoint":format!("{host}/oauth/token"),"registration_endpoint":format!("{host}/oauth/register"),
    "response_types_supported":["code"],"code_challenge_methods_supported":["S256"],"scopes_supported":SCOPES,
    "grant_types_supported":["authorization_code"],"token_endpoint_auth_methods_supported":["none"]}),
    )
}
async fn resource(State(app): State<App>) -> Json<Value> {
    Json(
        json!({"resource":format!("{}/mcp",app.config.origin),"authorization_servers":[app.config.origin],
    "bearer_methods_supported":["header"],"scopes_supported":SCOPES}),
    )
}

pub(crate) async fn recheck(tx: &mut Tx<'_>, user: &User) -> Api<()> {
    if let Some(id) = user.agent {
        let grant:Option<Uuid>=sqlx::query_scalar("SELECT id FROM grants WHERE id=$1 AND account_id=$2 AND expires_at>clock_timestamp() AND NOT revoked FOR UPDATE")
       .bind(id).bind(user.id).fetch_optional(&mut **tx).await?;
        if grant.is_none() {
            return Err(denied());
        }
    }
    Ok(())
}

pub(crate) async fn charge(tx: &mut Tx<'_>, grant: Option<Uuid>, amount: i64) -> Api<()> {
    if let Some(id) = grant {
        let changed=sqlx::query("UPDATE grants SET used=used+$2 WHERE id=$1 AND used+$2 BETWEEN 0 AND budget AND ($2<=0 OR (expires_at>now() AND NOT revoked))")
       .bind(id).bind(amount).execute(&mut **tx).await?;
        if changed.rows_affected() != 1 {
            return Err(Problem(
                StatusCode::FORBIDDEN,
                "Недостаточно лимита агента или доступ отозван".into(),
            ));
        }
    }
    Ok(())
}

#[derive(Clone)]
pub(crate) struct ClientUser {
    pub user: User,
    pub scopes: Vec<String>,
}
impl ClientUser {
    pub fn require(&self, scope: &str) -> Api<()> {
        if self.scopes.iter().any(|s| s == scope) {
            Ok(())
        } else {
            Err(denied())
        }
    }
}

pub(crate) async fn verify(app: &App, h: &HeaderMap) -> Api<ClientUser> {
    let raw = auth::bearer(h).ok_or_else(unauth)?;
    let (id,account,scopes,lang):(Uuid,Uuid,Vec<String>,String)=sqlx::query_as(
 "SELECT g.id,g.account_id,g.scopes,a.lang FROM grants g JOIN accounts a ON a.id=g.account_id WHERE digest=$1 AND NOT g.revoked AND g.expires_at>now() AND NOT a.suspended")
 .bind(digest(raw)).fetch_optional(&app.db).await?.ok_or_else(unauth)?;
    app.limit(&format!("mcp:{id}"), 180, 60).await?;
    Ok(ClientUser {
        user: User {
            id: account,
            admin: false,
            lang,
            session: String::new(),
            agent: Some(id),
        },
        scopes,
    })
}

#[derive(Deserialize)]
struct Grant {
    name: String,
    scopes: Vec<String>,
    budget: i64,
    hours: i32,
}
fn check(scopes: &[String], budget: i64, hours: i32) -> Api<()> {
    if scopes.is_empty()
        || scopes.len() > SCOPES.len()
        || !scopes.iter().any(|s| s == "read")
        || !scopes.iter().all(|s| SCOPES.contains(&s.as_str()))
        || !(0..=10_000 * pricing::GRAM).contains(&budget)
        || !(1..=720).contains(&hours)
    {
        return Err(bad("Проверьте права, лимит и срок действия"));
    }
    Ok(())
}
async fn grant(tx: &mut Tx<'_>, owner: Uuid, g: Grant) -> Api<String> {
    check(&g.scopes, g.budget, g.hours)?;
    let raw = format!("ms_{}", secret());
    sqlx::query("INSERT INTO grants(account_id,name,digest,scopes,budget,expires_at) VALUES($1,$2,$3,$4,$5,now()+make_interval(hours=>$6))")
   .bind(owner).bind(text_limit(&g.name,1,80)?).bind(digest(&raw)).bind(g.scopes).bind(g.budget).bind(g.hours)
   .execute(&mut **tx).await?;
    Ok(raw)
}
async fn issue(State(app): State<App>, user: User, Json(g): Json<Grant>) -> Api {
    let mut tx = app.db.begin().await?;
    let token = grant(&mut tx, user.id, g).await?;
    tx.commit().await?;
    Ok(Json(json!({"token":token})))
}
async fn list(State(app): State<App>, user: User) -> Api {
    let data:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(g)-'digest'-'account_id' FROM grants g WHERE account_id=$1 AND NOT revoked AND expires_at>now() ORDER BY created_at DESC")
  .bind(user.id).fetch_all(&app.db).await?;
    Ok(Json(
        json!({"url":format!("{}/mcp",app.config.origin),"agents":data}),
    ))
}
async fn revoke(State(app): State<App>, user: User, Path(id): Path<Uuid>) -> Api {
    sqlx::query("UPDATE grants SET revoked=true WHERE account_id=$1 AND id=$2")
        .bind(user.id)
        .bind(id)
        .execute(&app.db)
        .await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
struct Registration {
    client_name: Option<String>,
    redirect_uris: Vec<String>,
}
fn valid_redirect(s: &str) -> bool {
    if s.len() > 1500 {
        return false;
    }
    Url::parse(s).is_ok_and(|url| {
        url.has_host()
            && url.fragment().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && (url.scheme() == "https"
                || (url.scheme() == "http"
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
    })
}
async fn register(
    State(app): State<App>,
    Json(data): Json<Registration>,
) -> Api<(StatusCode, Json<Value>)> {
    if data.redirect_uris.is_empty()
        || data.redirect_uris.len() > 12
        || !data.redirect_uris.iter().all(|s| valid_redirect(s))
    {
        return Err(bad("Недопустимый адрес возврата"));
    }
    let name = text_limit(data.client_name.as_deref().unwrap_or("MCP"), 1, 80)?;
    let id: Uuid =
        sqlx::query_scalar("INSERT INTO clients(name,redirects) VALUES($1,$2) RETURNING id")
            .bind(name)
            .bind(&data.redirect_uris)
            .fetch_one(&app.db)
            .await?;
    Ok((
        StatusCode::CREATED,
        Json(
            json!({"client_id":id,"client_name":name,"redirect_uris":data.redirect_uris,"response_types":["code"],"grant_types":["authorization_code"],"token_endpoint_auth_method":"none"}),
        ),
    ))
}
#[derive(Deserialize)]
struct Consent {
    client_id: Uuid,
    redirect_uri: String,
    response_type: String,
    code_challenge_method: String,
    code_challenge: String,
    scope: Option<String>,
    state: Option<String>,
    resource: Option<String>,
}
async fn validate(app: &App, c: &Consent) -> Api<(String, Vec<String>)> {
    if c.response_type != "code"
        || c.code_challenge_method != "S256"
        || c.code_challenge.len() != 43
        || c.state.as_ref().is_some_and(|s| s.len() > 2048)
        || c.resource
            .as_ref()
            .is_some_and(|s| *s != format!("{}/mcp", app.config.origin))
    {
        return Err(bad("Неверные параметры авторизации"));
    }
    let name: String =
        sqlx::query_scalar("SELECT name FROM clients WHERE id=$1 AND $2=ANY(redirects)")
            .bind(c.client_id)
            .bind(&c.redirect_uri)
            .fetch_optional(&app.db)
            .await?
            .ok_or_else(denied)?;
    let scopes: Vec<String> = c
        .scope
        .as_deref()
        .unwrap_or("read")
        .split_whitespace()
        .map(str::to_string)
        .collect();
    check(&scopes, 0, 1)?;
    Ok((name, scopes))
}
async fn authorize(
    State(app): State<App>,
    Query(c): Query<Consent>,
    uri: axum::http::Uri,
) -> Api<Redirect> {
    validate(&app, &c).await?;
    let mut location = Url::parse(&app.config.origin).map_err(|_| denied())?;
    location
        .query_pairs_mut()
        .append_pair("authorize", uri.query().unwrap_or(""));
    Ok(Redirect::to(location.as_str()))
}
async fn consent(State(app): State<App>, _: User, Query(c): Query<Consent>) -> Api {
    let (name, scopes) = validate(&app, &c).await?;
    Ok(Json(
        json!({"name":name,"scopes":scopes,"redirect":c.redirect_uri}),
    ))
}
#[derive(Deserialize)]
struct Approval {
    #[serde(flatten)]
    consent: Consent,
    budget: i64,
    allow: bool,
}
async fn approve(State(app): State<App>, user: User, Json(a): Json<Approval>) -> Api {
    let c = a.consent;
    let (_, scopes) = validate(&app, &c).await?;
    let mut uri = Url::parse(&c.redirect_uri).map_err(|_| denied())?;
    if let Some(state) = c.state {
        uri.query_pairs_mut().append_pair("state", &state);
    }
    if a.allow {
        check(&scopes, a.budget, 24)?;
        let raw = secret();
        sqlx::query("INSERT INTO auth_codes(digest,account_id,client_id,challenge,redirect,scopes,budget) VALUES($1,$2,$3,$4,$5,$6,$7)")
     .bind(digest(&raw)).bind(user.id).bind(c.client_id).bind(c.code_challenge).bind(c.redirect_uri).bind(scopes).bind(a.budget).execute(&app.db).await?;
        uri.query_pairs_mut().append_pair("code", &raw);
    } else {
        uri.query_pairs_mut().append_pair("error", "access_denied");
    }
    Ok(Json(json!({"redirect":uri.to_string()})))
}
#[derive(Deserialize)]
struct TokenRequest {
    client_id: Uuid,
    grant_type: String,
    redirect_uri: String,
    code: String,
    code_verifier: String,
    resource: Option<String>,
}
async fn token(State(app): State<App>, Form(c): Form<TokenRequest>) -> Api<Response> {
    if c.grant_type != "authorization_code"
        || !(43..=128).contains(&c.code_verifier.len())
        || c.resource
            .is_some_and(|s| s != format!("{}/mcp", app.config.origin))
    {
        return Err(denied());
    }
    let mut tx = app.db.begin().await?;
    let (owner,scopes,budget):(Uuid,Vec<String>,i64)=sqlx::query_as("DELETE FROM auth_codes WHERE digest=$1 AND client_id=$2 AND redirect=$3 AND challenge=$4 AND expires_at>now() RETURNING account_id,scopes,budget")
   .bind(digest(&c.code)).bind(c.client_id).bind(c.redirect_uri).bind(digest(&c.code_verifier)).fetch_optional(&mut *tx).await?.ok_or_else(denied)?;
    let name = sqlx::query_scalar("SELECT name FROM clients WHERE id=$1")
        .bind(c.client_id)
        .fetch_one(&mut *tx)
        .await?;
    let scope = scopes.join(" ");
    let token = grant(
        &mut tx,
        owner,
        Grant {
            name,
            scopes,
            budget,
            hours: 24,
        },
    )
    .await?;
    tx.commit().await?;
    Ok((
        [("cache-control", "no-store")],
        Json(json!({"access_token":token,"expires_in":86400,"token_type":"Bearer","scope":scope})),
    )
        .into_response())
}
