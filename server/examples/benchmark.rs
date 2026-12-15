#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    let rounds = std::env::args()
        .nth(1)
        .ok_or_else(|| anyhow::anyhow!("Pass a round count to enable paid model calls"))?
        .parse::<usize>()?;

    munosapien::language::benchmark(rounds).await
}
