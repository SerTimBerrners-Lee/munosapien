use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{FromRow, PgPool, Postgres, Transaction};
use std::{net::SocketAddr, sync::Arc};
use tokio::sync::broadcast;
use uuid::Uuid;

mod agent;
mod auth;
mod commands;
mod finance;
mod geo;
pub mod language;
mod media;
mod orders;
mod people;
pub mod pricing;
mod rates;
mod rights;
mod safety;

type Tx<'a> = Transaction<'a, Postgres>;
type Api<T = Json<Value>> = Result<T, Problem>;

#[derive(Debug)]
struct Problem(StatusCode, String);
impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}
impl From<sqlx::Error> for Problem {
    fn from(error: sqlx::Error) -> Self {
        if let Some(db) = error.as_database_error() {
            if db.code().as_deref() == Some("23P01") {
                return conflict("Время пересекается с другим заказом");
            }
            if db.is_unique_violation() {
                return conflict("Запись уже существует или заказ уже принят");
            }
            if db.is_check_violation() || db.is_foreign_key_violation() {
                return bad("Проверьте параметры операции");
            }
        }
        tracing::error!(%error,"database");
        Problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Ошибка базы данных".into(),
        )
    }
}

fn bad(msg: &str) -> Problem {
    Problem(StatusCode::BAD_REQUEST, msg.into())
}
fn conflict(msg: &str) -> Problem {
    Problem(StatusCode::CONFLICT, msg.into())
}
fn denied() -> Problem {
    Problem(StatusCode::FORBIDDEN, "Нет доступа к действию".into())
}
fn missing() -> Problem {
    Problem(StatusCode::NOT_FOUND, "Запись не найдена".into())
}
fn unauth() -> Problem {
    Problem(StatusCode::UNAUTHORIZED, "Войдите в аккаунт".into())
}
fn unavailable(msg: &str) -> Problem {
    Problem(StatusCode::SERVICE_UNAVAILABLE, msg.into())
}
fn env(key: &str) -> String {
    std::env::var(key).unwrap_or_default()
}
fn value_or(key: &str, fallback: &str) -> String {
    let s = env(key);
    if s.is_empty() { fallback.to_owned() } else { s }
}
fn text_limit(value: &str, min: usize, max: usize) -> Api<&str> {
    let text = value.trim();
    if !(min..=max).contains(&text.chars().count())
        || text.chars().any(|c| c.is_control() && c != '\n')
    {
        return Err(bad("Проверьте длину и формат текста"));
    }
    Ok(text)
}

pub struct Config {
    pub sandbox: bool,
    mainnet: bool,
    pub listen: SocketAddr,
    pub origin: String,
    pub database_url: String,
    pub redis_url: String,
    livekit_url: String,
    livekit_key: String,
    livekit_secret: String,
    jev: String,
    model: Option<language::Model>,
    translate: String,
    map_key: String,
    treasury: Option<String>,
}
impl Config {
    pub fn mode(&self) -> &'static str {
        if self.sandbox {
            "sandbox"
        } else if self.mainnet {
            "mainnet"
        } else {
            "testnet"
        }
    }
    fn toncenter(&self) -> &'static str {
        if self.mainnet {
            "https://toncenter.com/api/v3/transactions"
        } else {
            "https://testnet.toncenter.com/api/v3/transactions"
        }
    }
    pub fn load() -> anyhow::Result<Self> {
        let mode = value_or("MUNO_MODE", "sandbox");
        anyhow::ensure!(
            matches!(mode.as_str(), "sandbox" | "testnet" | "mainnet"),
            "Unrecognized MUNO_MODE"
        );
        let sandbox = mode == "sandbox";
        let mainnet = mode == "mainnet";
        let listen: SocketAddr = value_or("MUNO_LISTEN", "127.0.0.1:3815").parse()?;
        let origin = value_or("PUBLIC_ORIGIN", "http://127.0.0.1:3815")
            .trim_end_matches('/')
            .to_owned();
        let parsed = url::Url::parse(&origin)?;
        anyhow::ensure!(
            parsed.origin().ascii_serialization() == origin
                && matches!(parsed.scheme(), "http" | "https"),
            "PUBLIC_ORIGIN must be the canonical origin without a path"
        );
        let local = parsed
            .host_str()
            .is_some_and(|s| matches!(s, "127.0.0.1" | "localhost" | "[::1]"));
        anyhow::ensure!(
            !sandbox || (listen.ip().is_loopback() && local),
            "Sandbox must use localhost"
        );
        anyhow::ensure!(
            local || origin.starts_with("https://"),
            "Public deployment requires HTTPS"
        );
        if !sandbox {
            for key in [
                "DATABASE_URL",
                "REDIS_URL",
                "LIVEKIT_URL",
                "LIVEKIT_KEY",
                "LIVEKIT_SECRET",
            ] {
                anyhow::ensure!(!env(key).is_empty(), "Missing {key}");
            }
            anyhow::ensure!(
                env("LIVEKIT_KEY") != "muno-local"
                    && env("LIVEKIT_URL").starts_with("wss://")
                    && env("LIVEKIT_SECRET").len() >= 32
                    && env("LIVEKIT_SECRET") != "only-for-the-loopback-development-video-service",
                "Set secure LiveKit credentials"
            );
        }
        if mainnet {
            anyhow::ensure!(
                !local && parsed.scheme() == "https",
                "Set a public HTTPS origin"
            );
            anyhow::ensure!(
                finance::raw_address(&env("TON_TREASURY")).is_ok()
                    && !env("TONCENTER_API_KEY").is_empty(),
                "Set TON_TREASURY and TONCENTER_API_KEY"
            );
            anyhow::ensure!(
                env("DISABLE_NETWORK") != "1" && !env("DATABASE_URL").contains("muno_dev"),
                "Set a separate database and allow TON verification"
            );
        }
        Ok(Self {
            sandbox,
            mainnet,
            listen,
            origin,
            database_url: value_or(
                "DATABASE_URL",
                "postgres://muno:muno_dev@127.0.0.1:5467/muno",
            ),
            redis_url: value_or("REDIS_URL", "redis://127.0.0.1:6397"),
            livekit_url: value_or("LIVEKIT_URL", "ws://127.0.0.1:7880"),
            livekit_key: value_or("LIVEKIT_KEY", "muno-local"),
            livekit_secret: value_or(
                "LIVEKIT_SECRET",
                "only-for-the-loopback-development-video-service",
            ),
            jev: network_key("JEV_API_KEY"),
            model: language::Model::load()?,
            translate: network_key("GOOGLE_TRANSLATION_KEY"),
            map_key: network_key("MAPTILER_KEY"),
            treasury: if sandbox {
                None
            } else {
                finance::raw_address(&env("TON_TREASURY")).ok()
            },
        })
    }
}

#[derive(Clone, Debug)]
struct Notice {
    users: Vec<Uuid>,
    payload: Value,
}

#[derive(Clone)]
pub struct App {
    pub config: Arc<Config>,
    pub db: PgPool,
    redis: redis::aio::ConnectionManager,
    client: reqwest::Client,
    bus: broadcast::Sender<Notice>,
    hasher: Arc<tokio::sync::Semaphore>,
    images: Arc<tokio::sync::Semaphore>,
}

impl App {
    pub async fn start(config: Config) -> anyhow::Result<Self> {
        let db = sqlx::postgres::PgPoolOptions::new()
            .max_connections(12)
            .connect(&config.database_url)
            .await?;
        sqlx::migrate!("./migrations").run(&db).await?;
        Self::with_pool(config, db).await
    }

    pub async fn with_pool(config: Config, db: PgPool) -> anyhow::Result<Self> {
        let environment = config.mode();
        sqlx::query("INSERT INTO deployment(id,mode) VALUES(1,$1) ON CONFLICT DO NOTHING")
            .bind(environment)
            .execute(&db)
            .await?;
        let actual: String = sqlx::query_scalar("SELECT mode FROM deployment WHERE id=1")
            .fetch_one(&db)
            .await?;
        anyhow::ensure!(
            actual == environment,
            "Use a separate database per environment"
        );
        let redis = redis::Client::open(config.redis_url.clone())?
            .get_connection_manager()
            .await?;
        let (bus, _) = broadcast::channel(512);
        let app = App {
            config: Arc::new(config),
            db,
            redis,
            bus,
            client: reqwest::Client::builder()
                .user_agent("Munosapien/0.1")
                .connect_timeout(std::time::Duration::from_secs(3))
                .timeout(std::time::Duration::from_secs(8))
                .build()?,
            hasher: Arc::new(tokio::sync::Semaphore::new(3)),
            images: Arc::new(tokio::sync::Semaphore::new(2)),
        };
        tokio::task::spawn_blocking(geo::warm).await?;
        rates::baseline(&app).await?;
        if app.config.sandbox {
            auth::seed(&app).await?;
        }
        Ok(app)
    }

    pub fn router(&self) -> Router {
        use axum::http::{HeaderName, HeaderValue};
        use tower_http::{services::ServeDir, set_header::SetResponseHeaderLayer};
        let api = Router::new()
            .route("/health", get(health))
            .merge(auth::routes())
            .merge(people::routes())
            .merge(orders::routes())
            .merge(media::routes())
            .merge(safety::routes())
            .merge(finance::routes())
            .merge(rights::routes())
            .fallback(|| async { missing() })
            .layer(SetResponseHeaderLayer::overriding(
                axum::http::header::CACHE_CONTROL,
                HeaderValue::from_static("no-store"),
            ));
        Router::new()
            .nest("/api", api)
            .route("/tonconnect-manifest.json", get(finance::manifest))
            .merge(rights::oauth_routes())
            .with_state(self.clone())
            .merge(agent::router(self.clone()))
            .fallback_service(
                ServeDir::new(value_or("WEB_ROOT", "web/out"))
                    .append_index_html_on_directories(true),
            )
            .layer(axum::middleware::from_fn_with_state(
                self.clone(),
                auth::guard,
            ))
            .layer(SetResponseHeaderLayer::overriding(
                HeaderName::from_static("x-content-type-options"),
                HeaderValue::from_static("nosniff"),
            ))
            .layer(SetResponseHeaderLayer::overriding(
                HeaderName::from_static("x-frame-options"),
                HeaderValue::from_static("DENY"),
            ))
            .layer(SetResponseHeaderLayer::overriding(
                HeaderName::from_static("referrer-policy"),
                HeaderValue::from_static("no-referrer"),
            ))
    }
    fn notify(&self, users: Vec<Uuid>, payload: Value) {
        let _ = self.bus.send(Notice { users, payload });
    }
    pub fn run_workers(&self) {
        let app = self.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(1));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                if let Err(e) = orders::sweep(&app).await {
                    tracing::warn!(?e, "order timeout");
                }
            }
        });
        let app = self.clone();
        tokio::spawn(async move {
            loop {
                if let Err(e) = rates::refresh(&app).await {
                    tracing::warn!(%e,"rates unavailable");
                }
                let _ = sqlx::query("DELETE FROM sessions WHERE expires_at<now()")
                    .execute(&app.db)
                    .await;
                let _ = sqlx::query("DELETE FROM auth_codes WHERE expires_at<now()")
                    .execute(&app.db)
                    .await;
                tokio::time::sleep(std::time::Duration::from_secs(86400)).await;
            }
        });
        finance::worker(self.clone());
    }
    async fn limit(&self, bucket: &str, max: u64, period: u64) -> Api<()> {
        let key = format!(
            "muno:{}:{bucket}:{}",
            self.config.listen.port(),
            Utc::now().timestamp() as u64 / period
        );
        let n: u64 = redis::pipe()
            .atomic()
            .incr(&key, 1)
            .expire(&key, period as i64 + 1)
            .ignore()
            .query_async::<(u64,)>(&mut self.redis.clone())
            .await
            .map_err(|_| unavailable("Сервис временно недоступен"))?
            .0;
        if n > max {
            return Err(Problem(
                StatusCode::TOO_MANY_REQUESTS,
                "Слишком часто. Повторите позже".into(),
            ));
        }
        Ok(())
    }
}
async fn health(State(app): State<App>) -> Api {
    sqlx::query("SELECT 1").execute(&app.db).await?;
    let _: String = redis::cmd("PING")
        .query_async(&mut app.redis.clone())
        .await
        .map_err(|_| unavailable("Redis"))?;
    Ok(Json(
        json!({"ok":true,"mode":app.config.mode(),"free_text":app.config.model.is_some(),"maps":!app.config.map_key.is_empty()}),
    ))
}

fn network_key(name: &str) -> String {
    if env("DISABLE_NETWORK") == "1" {
        String::new()
    } else {
        env(name)
    }
}
