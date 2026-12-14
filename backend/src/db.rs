//! All SQL. Queries are runtime-checked (no `query!` macros).

use crate::bundle::Bundle;
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

pub async fn create_library(db: &PgPool, key_hash: &str) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO libraries (key_hash) VALUES ($1)")
        .bind(key_hash)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn library_by_hash(db: &PgPool, key_hash: &str) -> sqlx::Result<Option<Uuid>> {
    sqlx::query_scalar("SELECT id FROM libraries WHERE key_hash = $1")
        .bind(key_hash)
        .fetch_optional(db)
        .await
}

/// Returns false when the library already holds `max` fiches.
pub async fn insert_fiche(db: &PgPool, library: Uuid, id: &str, bundle: &Bundle, max: i64) -> sqlx::Result<bool> {
    let mut tx = db.begin().await?;
    // Serialises concurrent uploads of one library so the quota holds.
    sqlx::query("SELECT 1 FROM libraries WHERE id = $1 FOR UPDATE")
        .bind(library)
        .execute(&mut *tx)
        .await?;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM fiches WHERE library_id = $1")
        .bind(library)
        .fetch_one(&mut *tx)
        .await?;
    if count >= max {
        return Ok(false);
    }
    sqlx::query("INSERT INTO fiches (id, library_id, kind, title, source_url, size_bytes, doc) VALUES ($1, $2, $3, $4, $5, $6, $7)")
        .bind(id)
        .bind(library)
        .bind(&bundle.kind)
        .bind(&bundle.title)
        .bind(&bundle.source_url)
        .bind(bundle.size_bytes)
        .bind(&bundle.doc)
        .execute(&mut *tx)
        .await?;
    for file in &bundle.files {
        sqlx::query("INSERT INTO fiche_files (fiche_id, path, content_type, bytes) VALUES ($1, $2, $3, $4)")
            .bind(id)
            .bind(&file.path)
            .bind(file.content_type)
            .bind(&file.bytes)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(true)
}

#[derive(FromRow)]
pub struct FicheRow {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub source_url: String,
    pub created_at: DateTime<Utc>,
}

impl FicheRow {
    pub fn to_json(&self, public_url: &str) -> Value {
        json!({
            "id": self.id,
            "title": self.title,
            "kind": self.kind,
            "source_url": self.source_url,
            "created_at": self.created_at,
            "url": format!("{public_url}/f/{}", self.id),
        })
    }

    pub fn cursor(&self) -> String {
        format!("{}_{}", self.created_at.timestamp_micros(), self.id)
    }
}

/// Cursor format: `<created_at in microseconds>_<id>`.
pub fn parse_cursor(cursor: &str) -> Option<(DateTime<Utc>, String)> {
    let (micros, id) = cursor.split_once('_')?;
    Some((DateTime::from_timestamp_micros(micros.parse().ok()?)?, id.to_string()))
}

/// Newest first. Fetches `limit + 1` rows so the caller can tell if there is a next page.
pub async fn list_fiches(
    db: &PgPool,
    library: Uuid,
    limit: i64,
    before: Option<(DateTime<Utc>, String)>,
) -> sqlx::Result<Vec<FicheRow>> {
    let (at, id) = before.unzip();
    sqlx::query_as(
        "SELECT id, title, kind, source_url, created_at FROM fiches
         WHERE library_id = $1 AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3))
         ORDER BY created_at DESC, id DESC LIMIT $4",
    )
    .bind(library)
    .bind(at)
    .bind(id)
    .bind(limit + 1)
    .fetch_all(db)
    .await
}

pub async fn delete_fiche(db: &PgPool, library: Uuid, id: &str) -> sqlx::Result<bool> {
    let done = sqlx::query("DELETE FROM fiches WHERE id = $1 AND library_id = $2")
        .bind(id)
        .bind(library)
        .execute(db)
        .await?;
    Ok(done.rows_affected() > 0)
}

pub async fn owns_fiche(db: &PgPool, library: Uuid, id: &str) -> sqlx::Result<bool> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM fiches WHERE id = $1 AND library_id = $2)")
        .bind(id)
        .bind(library)
        .fetch_one(db)
        .await
}

pub async fn fiche_exists(db: &PgPool, id: &str) -> sqlx::Result<bool> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM fiches WHERE id = $1)")
        .bind(id)
        .fetch_one(db)
        .await
}

/// `(content_type, bytes)` of one bundle file.
pub async fn get_file(db: &PgPool, fiche_id: &str, path: &str) -> sqlx::Result<Option<(String, Vec<u8>)>> {
    sqlx::query_as("SELECT content_type, bytes FROM fiche_files WHERE fiche_id = $1 AND path = $2")
        .bind(fiche_id)
        .bind(path)
        .fetch_optional(db)
        .await
}

pub async fn add_check(
    db: &PgPool,
    fiche_id: &str,
    score: f32,
    summary: &str,
    diffs: Option<&Value>,
) -> sqlx::Result<Value> {
    let (id, created_at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        "INSERT INTO checks (fiche_id, score, summary, diffs) VALUES ($1, $2, $3, $4) RETURNING id, created_at",
    )
    .bind(fiche_id)
    .bind(score)
    .bind(summary)
    .bind(diffs)
    .fetch_one(db)
    .await?;
    Ok(json!({ "id": id, "score": score, "summary": summary, "diffs": diffs, "created_at": created_at }))
}

#[derive(FromRow, Serialize)]
pub struct CheckRow {
    pub id: Uuid,
    pub score: f32,
    pub summary: String,
    pub diffs: Option<Value>,
    pub created_at: DateTime<Utc>,
}

pub async fn list_checks(db: &PgPool, fiche_id: &str) -> sqlx::Result<Vec<CheckRow>> {
    sqlx::query_as("SELECT id, score, summary, diffs, created_at FROM checks WHERE fiche_id = $1 ORDER BY created_at DESC LIMIT 100")
        .bind(fiche_id)
        .fetch_all(db)
        .await
}

pub async fn add_report(
    db: &PgPool,
    library: Option<Uuid>,
    fiche_id: Option<&str>,
    page_url: &str,
    message: &str,
) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO reports (library_id, fiche_id, page_url, message) VALUES ($1, $2, $3, $4)")
        .bind(library)
        .bind(fiche_id)
        .bind(page_url)
        .bind(message)
        .execute(db)
        .await?;
    Ok(())
}

#[derive(FromRow, Serialize)]
struct ReportRow {
    id: Uuid,
    library_id: Option<Uuid>,
    fiche_id: Option<String>,
    page_url: String,
    message: String,
    created_at: DateTime<Utc>,
}

pub async fn stats(db: &PgPool) -> sqlx::Result<Value> {
    let libraries: i64 = sqlx::query_scalar("SELECT count(*) FROM libraries")
        .fetch_one(db)
        .await?;
    let by_kind: Vec<(String, i64)> = sqlx::query_as("SELECT kind, count(*) FROM fiches GROUP BY kind")
        .fetch_all(db)
        .await?;
    let (checks, avg_score): (i64, Option<f64>) = sqlx::query_as("SELECT count(*), avg(score) FROM checks")
        .fetch_one(db)
        .await?;
    let reports: Vec<ReportRow> = sqlx::query_as(
        "SELECT id, library_id, fiche_id, page_url, message, created_at FROM reports ORDER BY created_at DESC LIMIT 50",
    )
    .fetch_all(db)
    .await?;
    let fiches: serde_json::Map<String, Value> = by_kind.into_iter().map(|(k, n)| (k, json!(n))).collect();
    Ok(json!({
        "libraries": libraries,
        "fiches": fiches,
        "checks": { "count": checks, "average_score": avg_score },
        "latest_reports": reports,
    }))
}
