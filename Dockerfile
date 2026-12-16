FROM node:24-bookworm-slim AS web
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /build/web
RUN npm install --global pnpm@11.22.0
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY shared/commands.json /build/shared/commands.json
COPY web/ ./
ARG NEXT_PUBLIC_SITE_URL
RUN pnpm build

FROM rust:1.97.1-bookworm AS server
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY server/ ./server/
COPY shared/ ./shared/
RUN cargo build --locked --release --jobs 2 --bin munosapien && strip target/release/munosapien

FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && apt-get clean
WORKDIR /app
COPY --from=server /build/target/release/munosapien /usr/local/bin/munosapien
COPY --from=web /build/web/out/ /app/web/out/
# Require an explicit deployment environment and credentials at startup.
ENV MUNO_MODE=testnet MUNO_LISTEN=0.0.0.0:3815 WEB_ROOT=/app/web/out
USER 10001:10001
EXPOSE 3815
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD ["curl","--fail","--silent","--show-error","http://127.0.0.1:3815/api/health"]
ENTRYPOINT ["/usr/local/bin/munosapien"]
