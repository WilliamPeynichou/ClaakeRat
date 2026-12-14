//! MCP server (streamable HTTP, stateless) for coding agents. Auth: same Bearer key as the REST API.

use crate::{ApiError, AppState, auth, db, routes};
use axum::Router;
use axum::extract::{Request, State};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use rmcp::handler::server::tool::Extension;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock, ServerCapabilities, ServerConfig};
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::{ErrorData, ServerHandler, schemars, tool, tool_handler, tool_router};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

#[derive(Clone, Copy)]
struct LibraryId(Uuid);

pub fn router(state: AppState) -> Router<AppState> {
    let config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_sse_keep_alive(None)
        // Auth is a Bearer header, never a cookie, so DNS rebinding does not apply.
        .disable_allowed_hosts();
    let service = StreamableHttpService::new(
        {
            let state = state.clone();
            move || Ok(Mcp { state: state.clone() })
        },
        Arc::new(LocalSessionManager::default()),
        config,
    );
    Router::new()
        .route_service("/mcp", service)
        .layer(middleware::from_fn_with_state(state, require_key))
}

async fn require_key(State(s): State<AppState>, mut req: Request, next: Next) -> Response {
    match auth::authenticate(&s, req.headers()).await {
        Ok(Some(id)) => {
            req.extensions_mut().insert(LibraryId(id));
            next.run(req).await
        }
        Ok(None) => ApiError::unauthorized().into_response(),
        Err(e) => e.into_response(),
    }
}

#[derive(Clone)]
struct Mcp {
    state: AppState,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ListArgs {
    /// Number of fiches to return, newest first. Default 50, max 100.
    limit: Option<i64>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct GetFicheArgs {
    /// Fiche id, as returned by list_fiches.
    id: String,
    /// File of the bundle to read. Default "resume.md". Examples: "fiche.md", "details/styles.md", "fiche.json", "svg/logo.svg".
    part: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct GetImageArgs {
    /// Fiche id.
    id: String,
    /// Image path in the bundle, e.g. "images/capture.png".
    path: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ReportCheckArgs {
    /// Fiche id.
    id: String,
    /// How close your result is to the fiche, from 0 (unrelated) to 100 (identical).
    score: f64,
    /// One or two sentences on what matches and what does not.
    summary: Option<String>,
    /// Concrete differences you found, e.g. [{"what": "button radius", "expected": "12px", "got": "4px"}].
    diffs: Option<Value>,
}

fn text(s: impl Into<String>) -> CallToolResult {
    CallToolResult::success(vec![ContentBlock::text(s)])
}

fn failure(s: impl Into<String>) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(s)])
}

fn internal(e: sqlx::Error) -> CallToolResult {
    tracing::error!("database error: {e}");
    failure("internal error")
}

impl Mcp {
    fn library(parts: &http::request::Parts) -> Result<Uuid, ErrorData> {
        parts
            .extensions
            .get::<LibraryId>()
            .map(|l| l.0)
            .ok_or_else(|| ErrorData::internal_error("missing library", None))
    }
}

#[tool_router]
impl Mcp {
    #[tool(
        description = "List your saved design fiches (specs of a component, page or site design), newest first. Returns id, title, kind, source_url, visibility and created_at for each, plus the share url when the fiche is public. Start here to find the fiche to build from."
    )]
    async fn list_fiches(
        &self,
        Extension(parts): Extension<http::request::Parts>,
        Parameters(args): Parameters<ListArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        let library = Self::library(&parts)?;
        Ok(match routes::list_page(&self.state, library, args.limit, None).await {
            Ok((items, _)) => text(json!(items).to_string()),
            Err(e) => internal(e),
        })
    }

    #[tool(
        description = "Read one file of a fiche as text. Default part is resume.md: a short summary, read it first. Then read fiche.md (full spec) and the details/*.md files it links to. Fails for images: use get_image."
    )]
    async fn get_fiche(
        &self,
        Extension(parts): Extension<http::request::Parts>,
        Parameters(args): Parameters<GetFicheArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        let library = Self::library(&parts)?;
        let part = args.part.as_deref().unwrap_or("resume.md");
        Ok(match db::get_file(&self.state.db, Some(library), &args.id, part).await {
            Ok(Some((content_type, bytes))) if crate::bundle::is_text(&content_type) => {
                text(String::from_utf8_lossy(&bytes).into_owned())
            }
            Ok(Some(_)) => failure(format!("{part} is an image: use get_image")),
            Ok(None) => failure(format!("no file {part} in fiche {}", args.id)),
            Err(e) => internal(e),
        })
    }

    #[tool(
        description = "Get an image of a fiche, such as images/capture.png (the main screenshot of the design). SVG files (svg/*.svg) come back as text."
    )]
    async fn get_image(
        &self,
        Extension(parts): Extension<http::request::Parts>,
        Parameters(args): Parameters<GetImageArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        let library = Self::library(&parts)?;
        Ok(match db::get_file(&self.state.db, Some(library), &args.id, &args.path).await {
            Ok(Some((content_type, bytes))) if content_type == "image/svg+xml" => {
                text(String::from_utf8_lossy(&bytes).into_owned())
            }
            Ok(Some((content_type, bytes))) if content_type.starts_with("image/") => {
                CallToolResult::success(vec![ContentBlock::image(
                    base64::engine::general_purpose::STANDARD.encode(bytes),
                    content_type,
                )])
            }
            Ok(Some(_)) => failure(format!("{} is not an image: use get_fiche", args.path)),
            Ok(None) => failure(format!("no file {} in fiche {}", args.path, args.id)),
            Err(e) => internal(e),
        })
    }

    #[tool(
        description = "After you rebuilt the design, report how close it is to the fiche: score 0-100, a short summary, and the concrete differences. Stored on the fiche for its owner. Only works on your own fiches."
    )]
    async fn report_check(
        &self,
        Extension(parts): Extension<http::request::Parts>,
        Parameters(args): Parameters<ReportCheckArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        let library = Self::library(&parts)?;
        if let Err(e) = routes::validate_check(args.score, args.summary.as_deref()) {
            return Ok(failure(e.1));
        }
        let db = &self.state.db;
        match db::owns_fiche(db, library, &args.id).await {
            Ok(true) => {}
            Ok(false) => return Ok(failure(format!("fiche {} not found in your library", args.id))),
            Err(e) => return Ok(internal(e)),
        }
        let summary = args.summary.as_deref().unwrap_or("");
        Ok(
            match db::add_check(db, &args.id, args.score as f32, summary, args.diffs.as_ref()).await {
                Ok(check) => text(format!(
                    "Recorded check {} with score {}",
                    check["id"].as_str().unwrap_or(""),
                    args.score
                )),
                Err(e) => internal(e),
            },
        )
    }
}

#[tool_handler]
impl ServerHandler for Mcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build()).with_instructions(
            "Claake Rat stores design fiches: specs of a component, page or site design. \
             Call list_fiches, read resume.md with get_fiche, then fiche.md and details as needed. \
             Build the design from the fiche, then call report_check with a score.",
        )
    }
}
