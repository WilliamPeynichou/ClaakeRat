use crate::auth::{Library, MaybeLibrary, hash_key, new_key, random_base62};
use crate::{ApiError, AppState, bundle, db};
use axum::body::{Body, to_bytes};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use tower_http::set_header::SetResponseHeaderLayer;

type ApiResult<T> = Result<T, ApiError>;

pub fn router() -> Router<AppState> {
    // The files come from arbitrary sites (SVG included): never let a browser run or sniff them.
    let files = Router::new()
        .route("/f/{id}", get(get_resume))
        .route("/f/{id}/{*path}", get(get_file))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'"),
        ));
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/v1/keys", post(create_key))
        .route("/v1/fiches", post(upload_fiche).get(list_fiches))
        .route("/v1/fiches/{id}", axum::routing::delete(delete_fiche))
        .route("/v1/fiches/{id}/checks", post(add_check).get(list_checks))
        .route("/v1/reports", post(add_report))
        .route("/admin/stats", get(admin_stats))
        .merge(files)
}

async fn create_key(State(s): State<AppState>) -> ApiResult<(StatusCode, Json<Value>)> {
    let key = new_key();
    db::create_library(&s.db, &hash_key(&key)).await?;
    Ok((StatusCode::CREATED, Json(json!({ "key": key }))))
}

async fn upload_fiche(
    State(s): State<AppState>,
    Library(library): Library,
    body: Body,
) -> ApiResult<(StatusCode, Json<Value>)> {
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
    if !db::insert_fiche(&s.db, library, &id, &bundle, s.config.max_fiches_per_key).await? {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            format!(
                "library is full ({} fiches): delete some first",
                s.config.max_fiches_per_key
            ),
        ));
    }
    let url = format!("{}/f/{id}", s.config.public_url);
    Ok((StatusCode::CREATED, Json(json!({ "id": id, "url": url }))))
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
        && !db::fiche_exists(&s.db, id).await?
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
    serve_file(&s, &id, "resume.md").await
}

async fn get_file(State(s): State<AppState>, Path((id, path)): Path<(String, String)>) -> ApiResult<Response> {
    serve_file(&s, &id, &path).await
}

async fn serve_file(s: &AppState, id: &str, path: &str) -> ApiResult<Response> {
    let (content_type, bytes) = db::get_file(&s.db, id, path).await?.ok_or_else(ApiError::not_found)?;
    Ok(([(header::CONTENT_TYPE, content_type)], bytes).into_response())
}
