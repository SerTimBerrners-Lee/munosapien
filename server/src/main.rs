use anyhow::{Context, Result};
use munosapien::{App, Config};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| "munosapien=info".into()),
        )
        .init();
    let cfg = Config::load()?;
    let listener = tokio::net::TcpListener::bind(cfg.listen)
        .await
        .context("bind")?;
    let service = App::start(cfg).await?;
    tracing::info!("Munosapien {}", service.config.origin);
    service.run_workers();
    axum::serve(
        listener,
        service
            .router()
            .into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        let _ = tokio::signal::ctrl_c().await;
    })
    .await?;
    Ok(())
}
