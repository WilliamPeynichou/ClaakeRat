use crate::{ApiError, AppState};
use axum::extract::FromRequestParts;
use axum::http::{HeaderMap, header, request::Parts};
use rand::Rng;
use rand::distr::Alphanumeric;
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub fn random_base62(len: usize) -> String {
    rand::rng()
        .sample_iter(Alphanumeric)
        .take(len)
        .map(char::from)
        .collect()
}

pub fn new_key() -> String {
    format!("rat_{}", random_base62(32))
}

const PAIRING_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/// 12 characters of unambiguous base32 (~60 bits of entropy), formatted as `XXXX-XXXX-XXXX`.
pub fn new_pairing_code() -> String {
    let mut rng = rand::rng();
    let chars: Vec<char> = (0..12)
        .map(|_| PAIRING_ALPHABET[rng.random_range(0..PAIRING_ALPHABET.len())] as char)
        .collect();
    format!(
        "{}-{}-{}",
        chars[0..4].iter().collect::<String>(),
        chars[4..8].iter().collect::<String>(),
        chars[8..12].iter().collect::<String>(),
    )
}

/// Strips dashes and whitespace and uppercases so typed or URL-passed codes match.
pub fn normalize_pairing_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

pub fn hash_key(key: &str) -> String {
    format!("{:x}", Sha256::digest(key.as_bytes()))
}

pub fn bearer(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then_some(token.trim())
}

/// `Ok(None)` when no Authorization header is sent; `Err` when the key is unknown.
pub async fn authenticate(state: &AppState, headers: &HeaderMap) -> Result<Option<Uuid>, ApiError> {
    if !headers.contains_key(header::AUTHORIZATION) {
        return Ok(None);
    }
    let key = bearer(headers).ok_or_else(ApiError::unauthorized)?;
    match crate::db::library_by_hash(&state.db, &hash_key(key)).await? {
        Some(id) => Ok(Some(id)),
        None => Err(ApiError::unauthorized()),
    }
}

/// Library id of the caller. Rejects with 401 without a valid key.
#[derive(Clone, Copy)]
pub struct Library(pub Uuid);

impl FromRequestParts<AppState> for Library {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        authenticate(state, &parts.headers)
            .await?
            .map(Library)
            .ok_or_else(ApiError::unauthorized)
    }
}

/// Library id when a valid key is sent; `None` without a header; 401 for a bad key.
pub struct MaybeLibrary(pub Option<Uuid>);

impl FromRequestParts<AppState> for MaybeLibrary {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        Ok(MaybeLibrary(authenticate(state, &parts.headers).await?))
    }
}
