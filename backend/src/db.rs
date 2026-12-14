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
    sqlx::query_scalar(
        "SELECT id FROM libraries WHERE key_hash = $1
         UNION ALL
         SELECT library_id FROM library_keys WHERE key_hash = $1
         LIMIT 1",
    )
    .bind(key_hash)
    .fetch_optional(db)
    .await
}

pub async fn create_pairing(
    db: &PgPool,
    library: Uuid,
    code_hash: &str,
    expires_at: DateTime<Utc>,
) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM pairing_codes WHERE expires_at <= now()")
        .execute(db)
        .await?;
    sqlx::query("INSERT INTO pairing_codes (code_hash, library_id, expires_at) VALUES ($1, $2, $3)")
        .bind(code_hash)
        .bind(library)
        .bind(expires_at)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn is_paired(db: &PgPool, library: Uuid) -> sqlx::Result<bool> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM library_keys WHERE library_id = $1)")
        .bind(library)
        .fetch_one(db)
        .await
}

/// Atomically consumes a valid, unexpired pairing code and registers a fresh key hash for its library.
pub async fn claim_pairing(db: &PgPool, code_hash: &str, new_key_hash: &str) -> sqlx::Result<Option<Uuid>> {
    let mut tx = db.begin().await?;
    let library: Option<Uuid> = sqlx::query_scalar(
        "DELETE FROM pairing_codes WHERE code_hash = $1 AND expires_at > now() RETURNING library_id",
    )
    .bind(code_hash)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(library) = library else {
        return Ok(None);
    };
    sqlx::query("INSERT INTO library_keys (key_hash, library_id) VALUES ($1, $2)")
        .bind(new_key_hash)
        .bind(library)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Some(library))
}

/// Returns false when the library already holds `max` fiches.
pub async fn insert_fiche(
    db: &PgPool,
    library: Uuid,
    id: &str,
    bundle: &Bundle,
    max: i64,
    public: bool,
) -> sqlx::Result<bool> {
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
    sqlx::query("INSERT INTO fiches (id, library_id, kind, title, source_url, size_bytes, doc, visibility) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)")
        .bind(id)
        .bind(library)
        .bind(&bundle.kind)
        .bind(&bundle.title)
        .bind(&bundle.source_url)
        .bind(bundle.size_bytes)
        .bind(&bundle.doc)
        .bind(if public { "public" } else { "private" })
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
    pub visibility: String,
    pub created_at: DateTime<Utc>,
}

impl FicheRow {
    /// The share `url` is only present while the fiche is public.
    pub fn to_json(&self, public_url: &str) -> Value {
        let mut item = json!({
            "id": self.id,
            "title": self.title,
            "kind": self.kind,
            "source_url": self.source_url,
            "visibility": self.visibility,
            "created_at": self.created_at,
        });
        if self.visibility == "public" {
            item["url"] = json!(format!("{public_url}/f/{}", self.id));
        }
        item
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
        "SELECT id, title, kind, source_url, visibility, created_at FROM fiches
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

/// Makes a fiche public. False when `library` does not own it.
pub async fn share_fiche(db: &PgPool, library: Uuid, id: &str) -> sqlx::Result<bool> {
    let done = sqlx::query("UPDATE fiches SET visibility = 'public' WHERE id = $1 AND library_id = $2")
        .bind(id)
        .bind(library)
        .execute(db)
        .await?;
    Ok(done.rows_affected() > 0)
}

/// True when the fiche is public or owned by `viewer`.
pub async fn can_view_fiche(db: &PgPool, viewer: Option<Uuid>, id: &str) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM fiches WHERE id = $1 AND (visibility = 'public' OR library_id = $2))",
    )
    .bind(id)
    .bind(viewer)
    .fetch_one(db)
    .await
}

/// `(content_type, bytes)` of one bundle file, only if the fiche is public or owned by `viewer`.
pub async fn get_file(
    db: &PgPool,
    viewer: Option<Uuid>,
    fiche_id: &str,
    path: &str,
) -> sqlx::Result<Option<(String, Vec<u8>)>> {
    sqlx::query_as(
        "SELECT ff.content_type, ff.bytes FROM fiche_files ff JOIN fiches f ON f.id = ff.fiche_id
         WHERE ff.fiche_id = $1 AND ff.path = $2 AND (f.visibility = 'public' OR f.library_id = $3)",
    )
    .bind(fiche_id)
    .bind(path)
    .bind(viewer)
    .fetch_optional(db)
    .await
}

/// `(content_type, bytes)` of one bundle file, only if owned by `library` (regardless of visibility).
pub async fn get_owned_file(
    db: &PgPool,
    library: Uuid,
    fiche_id: &str,
    path: &str,
) -> sqlx::Result<Option<(String, Vec<u8>)>> {
    sqlx::query_as(
        "SELECT ff.content_type, ff.bytes FROM fiche_files ff JOIN fiches f ON f.id = ff.fiche_id
         WHERE ff.fiche_id = $1 AND ff.path = $2 AND f.library_id = $3",
    )
    .bind(fiche_id)
    .bind(path)
    .bind(library)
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
