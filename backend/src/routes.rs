use crate::auth::{Library, MaybeLibrary, hash_key, new_key, new_pairing_code, normalize_pairing_code, random_base62};
use crate::{ApiError, AppState, bundle, db};
use axum::body::{Body, to_bytes};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use tower_http::set_header::SetResponseHeaderLayer;

type ApiResult<T> = Result<T, ApiError>;

pub fn router() -> Router<AppState> {
    let files = sandboxed(
        Router::new()
            .route("/f/{id}", get(get_resume))
            .route("/f/{id}/{*path}", get(get_file)),
    );
    // Private reads (errors included) must never be stored by a browser or a proxy.
    let private_files = sandboxed(
        Router::new()
            .route("/v1/private/fiches/{id}", get(get_private_resume))
            .route("/v1/private/fiches/{id}/{*path}", get(get_private_file)),
    )
    .layer(SetResponseHeaderLayer::overriding(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    ));
    let pairings = Router::new()
        .route("/v1/pairings", post(create_pairing))
        .route("/v1/pairings/status", get(pairing_status))
        .route("/v1/pairings/claim", post(claim_pairing))
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ));
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/v1/keys", post(create_key))
        .route("/v1/fiches", post(upload_public_fiche).get(list_fiches))
        .route("/v1/private/fiches", post(upload_private_fiche))
        .route("/v1/fiches/{id}", axum::routing::delete(delete_fiche))
        .route("/v1/fiches/{id}/share", post(share_fiche))
        .route("/v1/fiches/{id}/checks", post(add_check).get(list_checks))
        .route("/v1/reports", post(add_report))
        .route("/admin/stats", get(admin_stats))
        .merge(files)
        .merge(private_files)
        .merge(pairings)
}

/// The files come from arbitrary sites (SVG included): never let a browser run or sniff them.
fn sandboxed(routes: Router<AppState>) -> Router<AppState> {
    routes
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'"),
        ))
}

async fn create_key(State(s): State<AppState>) -> ApiResult<(StatusCode, Json<Value>)> {
    let key = new_key();
    db::create_library(&s.db, &hash_key(&key)).await?;
    Ok((StatusCode::CREATED, Json(json!({ "key": key }))))
}

const PAIRING_TTL_MINUTES: i64 = 5;

/// Creates a short-lived, single-use code so another client (Claake Code) can join this library.
async fn create_pairing(
    State(s): State<AppState>,
    Library(library): Library,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let code = new_pairing_code();
    let expires_at = Utc::now() + Duration::minutes(PAIRING_TTL_MINUTES);
    let code_hash = hash_key(&normalize_pairing_code(&code));
    db::create_pairing(&s.db, library, &code_hash, expires_at).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "code": code, "expires_at": expires_at })),
    ))
}

async fn pairing_status(State(s): State<AppState>, Library(library): Library) -> ApiResult<Json<Value>> {
    let paired = db::is_paired(&s.db, library).await?;
    Ok(Json(json!({ "paired": paired })))
}

#[derive(Deserialize)]
struct ClaimPairing {
    code: String,
}

/// Exchanges a single-use pairing code for a fresh key belonging to the same library.
async fn claim_pairing(State(s): State<AppState>, Json(body): Json<ClaimPairing>) -> ApiResult<Json<Value>> {
    let normalized = normalize_pairing_code(&body.code);
    if normalized.is_empty() || normalized.len() > 64 {
        return Err(ApiError::bad_request("invalid pairing code"));
    }
    let key = new_key();
    let Some(_) = db::claim_pairing(&s.db, &hash_key(&normalized), &hash_key(&key)).await? else {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "invalid or expired pairing code".into(),
        ));
    };
    Ok(Json(json!({ "key": key })))
}

async fn upload_public_fiche(
    State(s): State<AppState>,
    Library(library): Library,
    body: Body,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let id = store_upload(&s, library, body, true).await?;
    let url = share_url(&s, &id);
    Ok((StatusCode::CREATED, Json(json!({ "id": id, "url": url }))))
}

/// Same limits as a public upload, but no share link: the fiche stays readable by its owner only.
async fn upload_private_fiche(
    State(s): State<AppState>,
    Library(library): Library,
    body: Body,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let id = store_upload(&s, library, body, false).await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

fn share_url(s: &AppState, id: &str) -> String {
    format!("{}/f/{id}", s.config.public_url)
}

async fn store_upload(s: &AppState, library: uuid::Uuid, body: Body, public: bool) -> ApiResult<String> {
    let limit = s.config.max_bundle_bytes;
    let bytes = to_bytes(body, limit).await.map_err(|_| {
        ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("bundle too large (max {} MB)", limit >> 20),
        )
    })?;
    let max_unzipped = 5 * limit as u64;
    let bundle = tokio::task::spawn_blocking(move || bundle::parse(&bytes, max_unzipped))
        .await
        .map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "internal error".into()))?
        .map_err(ApiError::bad_request)?;
    let id = random_base62(16);
    if !db::insert_fiche(&s.db, library, &id, &bundle, s.config.max_fiches_per_key, public).await? {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            format!(
                "library is full ({} fiches): delete some first",
                s.config.max_fiches_per_key
            ),
        ));
    }
    Ok(id)
}

/// Explicit private -> public transition. Idempotent.
async fn share_fiche(
    State(s): State<AppState>,
    Library(library): Library,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    if !db::share_fiche(&s.db, library, &id).await? {
        return Err(ApiError::not_found());
    }
    Ok(Json(json!({ "id": id, "url": share_url(&s, &id) })))
}

#[derive(Deserialize)]
struct ListQuery {
    limit: Option<i64>,
    before: Option<String>,
}

async fn list_fiches(
    State(s): State<AppState>,
    Library(library): Library,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<Value>> {
    let before = match q.before {
        Some(c) => Some(db::parse_cursor(&c).ok_or_else(|| ApiError::bad_request("invalid cursor"))?),
        None => None,
    };
    let (items, next) = list_page(&s, library, q.limit, before).await?;
    Ok(Json(json!({ "items": items, "next": next })))
}

/// One page of a library's fiches as JSON, with the cursor of the next page.
pub async fn list_page(
    s: &AppState,
    library: uuid::Uuid,
    limit: Option<i64>,
    before: Option<(chrono::DateTime<chrono::Utc>, String)>,
) -> sqlx::Result<(Vec<Value>, Option<String>)> {
    let limit = limit.unwrap_or(50).clamp(1, 100);
    let mut rows = db::list_fiches(&s.db, library, limit, before).await?;
    let has_more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    let next = if has_more {
        rows.last().map(|r| r.cursor())
    } else {
        None
    };
    Ok((rows.iter().map(|r| r.to_json(&s.config.public_url)).collect(), next))
}

async fn delete_fiche(
    State(s): State<AppState>,
    Library(library): Library,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    if db::delete_fiche(&s.db, library, &id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found())
    }
}

#[derive(Deserialize)]
struct NewCheck {
    score: f64,
    summary: Option<String>,
    diffs: Option<Value>,
}

const MAX_SUMMARY_CHARS: usize = 4000;

pub fn validate_check(score: f64, summary: Option<&str>) -> Result<(), ApiError> {
    if !(0.0..=100.0).contains(&score) {
        return Err(ApiError::bad_request("score must be a number between 0 and 100"));
    }
    if summary.is_some_and(|s| s.chars().count() > MAX_SUMMARY_CHARS) {
        return Err(ApiError::bad_request(format!(
            "summary is limited to {MAX_SUMMARY_CHARS} characters"
        )));
    }
    Ok(())
}

async fn add_check(
    State(s): State<AppState>,
    Library(library): Library,
    Path(id): Path<String>,
    Json(body): Json<NewCheck>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    validate_check(body.score, body.summary.as_deref())?;
    if !db::owns_fiche(&s.db, library, &id).await? {
        return Err(ApiError::not_found());
    }
    let check = db::add_check(
        &s.db,
        &id,
        body.score as f32,
        body.summary.as_deref().unwrap_or(""),
        body.diffs.as_ref(),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(check)))
}

async fn list_checks(
    State(s): State<AppState>,
    Library(library): Library,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    if !db::owns_fiche(&s.db, library, &id).await? {
        return Err(ApiError::not_found());
    }
    Ok(Json(json!({ "items": db::list_checks(&s.db, &id).await? })))
}

#[derive(Deserialize)]
struct NewReport {
    page_url: String,
    message: String,
    fiche_id: Option<String>,
}

async fn add_report(
    State(s): State<AppState>,
    MaybeLibrary(library): MaybeLibrary,
    Json(body): Json<NewReport>,
) -> ApiResult<StatusCode> {
    if body.message.trim().is_empty() || body.message.chars().count() > 4000 {
        return Err(ApiError::bad_request("message must be 1 to 4000 characters"));
    }
    if body.page_url.is_empty() || body.page_url.chars().count() > 2000 {
        return Err(ApiError::bad_request("page_url must be 1 to 2000 characters"));
    }
    if let Some(id) = &body.fiche_id
        && !db::can_view_fiche(&s.db, library, id).await?
    {
        return Err(ApiError::bad_request("unknown fiche_id"));
    }
    db::add_report(&s.db, library, body.fiche_id.as_deref(), &body.page_url, &body.message).await?;
    Ok(StatusCode::CREATED)
}

async fn admin_stats(State(s): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let Some(secret) = &s.config.admin_secret else {
        return Err(ApiError::not_found());
    };
    // Compare hashes so the comparison does not leak the secret's length or prefix.
    match crate::auth::bearer(&headers) {
        Some(given) if hash_key(given) == hash_key(secret) => Ok(Json(db::stats(&s.db).await?)),
        _ => Err(ApiError::unauthorized()),
    }
}

async fn get_resume(State(s): State<AppState>, Path(id): Path<String>) -> ApiResult<Response> {
    serve_file(&s, None, &id, "resume.md").await
}

async fn get_file(State(s): State<AppState>, Path((id, path)): Path<(String, String)>) -> ApiResult<Response> {
    serve_file(&s, None, &id, &path).await
}

async fn get_private_resume(
    State(s): State<AppState>,
    Library(library): Library,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    serve_owned_file(&s, library, &id, "resume.md").await
}

async fn get_private_file(
    State(s): State<AppState>,
    Library(library): Library,
    Path((id, path)): Path<(String, String)>,
) -> ApiResult<Response> {
    serve_owned_file(&s, library, &id, &path).await
}

/// Owner only, whatever the visibility. Other callers get the same 404 as for a missing fiche.
async fn serve_owned_file(s: &AppState, library: uuid::Uuid, id: &str, path: &str) -> ApiResult<Response> {
    let (content_type, bytes) = db::get_owned_file(&s.db, library, id, path)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(([(header::CONTENT_TYPE, content_type)], bytes).into_response())
}

async fn serve_file(s: &AppState, viewer: Option<uuid::Uuid>, id: &str, path: &str) -> ApiResult<Response> {
    let (content_type, bytes) = db::get_file(&s.db, viewer, id, path)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(([(header::CONTENT_TYPE, content_type)], bytes).into_response())
}
