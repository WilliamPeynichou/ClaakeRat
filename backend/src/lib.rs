pub mod auth;
pub mod bundle;
pub mod db;
pub mod mcp;
pub mod routes;

use axum::Router;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;
use sqlx::PgPool;
use std::sync::Arc;

pub struct Config {
    pub database_url: String,
    pub port: u16,
    pub public_url: String,
    pub admin_secret: Option<String>,
    pub max_bundle_bytes: usize,
    pub max_fiches_per_key: i64,
}

impl Config {
    pub fn from_env() -> Result<Config, String> {
        fn var<T: std::str::FromStr>(name: &str, default: T) -> Result<T, String> {
            match std::env::var(name) {
                Ok(v) => v.parse().map_err(|_| format!("{name} is invalid: {v}")),
                Err(_) => Ok(default),
            }
        }
        let public_url: String = var("PUBLIC_URL", "http://localhost:8787".to_string())?;
        Ok(Config {
            database_url: std::env::var("DATABASE_URL").map_err(|_| "DATABASE_URL is required")?,
            port: var("PORT", 8787)?,
            public_url: public_url.trim_end_matches('/').to_string(),
            admin_secret: std::env::var("ADMIN_SECRET").ok().filter(|s| !s.is_empty()),
            max_bundle_bytes: var::<usize>("MAX_BUNDLE_MB", 10)? * 1024 * 1024,
            max_fiches_per_key: var("MAX_FICHES_PER_KEY", 1000)?,
        })
    }
}

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub config: Arc<Config>,
}

pub async fn migrate(db: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    sqlx::migrate!("./migrations").run(db).await
}

pub fn router(state: AppState) -> Router {
    routes::router()
        .merge(mcp::router(state.clone()))
        .layer(tower_http::cors::CorsLayer::permissive())
        .with_state(state)
}

/// JSON error response: `{"error": "..."}`.
#[derive(Debug)]
pub struct ApiError(pub StatusCode, pub String);

impl ApiError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self(StatusCode::BAD_REQUEST, msg.into())
    }
    pub fn not_found() -> Self {
        Self(StatusCode::NOT_FOUND, "not found".into())
    }
    pub fn unauthorized() -> Self {
        Self(StatusCode::UNAUTHORIZED, "missing or invalid Bearer key".into())
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        tracing::error!("database error: {e}");
        Self(StatusCode::INTERNAL_SERVER_ERROR, "internal error".into())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, axum::Json(json!({ "error": self.1 }))).into_response()
    }
}
