//! Integration tests against a real Postgres (postgresql_embedded, kept under target/).
//! One Postgres per test binary, a fresh database per test; requests go straight into the axum Router.

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Method, Request, StatusCode};
use claake_rat_server::{AppState, Config, migrate, router};
use http_body_util::BodyExt;
use postgresql_embedded::{PostgreSQL, Settings};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use tower::ServiceExt;

const PUBLIC_URL: &str = "https://rat.test";

fn pg_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-postgres")
}

unsafe extern "C" {
    fn atexit(callback: extern "C" fn()) -> i32;
}

/// The test harness never drops statics, so stop Postgres by hand when the process exits.
extern "C" fn stop_postgres() {
    if let Ok(pid_file) = std::fs::read_to_string(pg_dir().join("data/postmaster.pid"))
        && let Some(pid) = pid_file.lines().next()
    {
        let _ = std::process::Command::new("kill").args(["-INT", pid]).status();
    }
}

/// Admin URL (`.../postgres`) of the shared Postgres, started on first use on its own runtime thread.
fn admin_url() -> &'static str {
    static URL: OnceLock<String> = OnceLock::new();
    URL.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let dir = pg_dir();
                    let _ = std::fs::remove_dir_all(dir.join("data"));
                    std::fs::create_dir_all(&dir).unwrap();
                    let mut pg = PostgreSQL::new(Settings {
                        installation_dir: dir.join("install"),
                        data_dir: dir.join("data"),
                        password_file: dir.join("pgpass"),
                        password: "postgres".into(),
                        temporary: false,
                        version: postgresql_embedded::VersionReq::parse("^17").unwrap(),
                        timeout: Some(std::time::Duration::from_secs(120)),
                        ..Settings::default()
                    });
                    pg.setup().await.expect("postgres setup");
                    // The embedded binaries ship without the UTC zone file, which sqlx asks for on connect.
                    let utc = pg.settings().installation_dir.join("share/timezone/UTC");
                    if !utc.exists() {
                        std::fs::copy("/usr/share/zoneinfo/UTC", &utc).expect("copy UTC zone file");
                    }
                    pg.start().await.expect("postgres start");
                    unsafe { atexit(stop_postgres) };
                    tx.send(pg.settings().url("postgres")).unwrap();
                    std::future::pending::<()>().await;
                })
        });
        rx.recv().expect("postgres did not start")
    })
}

struct TestApp {
    app: Router,
    db: PgPool,
}

impl TestApp {
    async fn new() -> Self {
        Self::with(|_| {}).await
    }

    async fn with(tweak: impl FnOnce(&mut Config)) -> Self {
        let admin = PgPool::connect(admin_url()).await.unwrap();
        let name = format!("t_{}", claake_rat_server::auth::random_base62(12).to_lowercase());
        sqlx::query(&format!("CREATE DATABASE {name}"))
            .execute(&admin)
            .await
            .unwrap();
        let database_url = format!("{}/{name}", admin_url().strip_suffix("/postgres").unwrap());
        let db = PgPool::connect(&database_url).await.unwrap();
        migrate(&db).await.unwrap();
        let mut config = Config {
            database_url,
            port: 0,
            public_url: PUBLIC_URL.into(),
            admin_secret: None,
            max_bundle_bytes: 10 * 1024 * 1024,
            max_fiches_per_key: 1000,
        };
        tweak(&mut config);
        let app = router(AppState {
            db: db.clone(),
            config: Arc::new(config),
        });
        Self { app, db }
    }

    async fn send(&self, method: Method, uri: &str, key: Option<&str>, content_type: &str, body: Vec<u8>) -> Reply {
        let mut req = Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", content_type);
        if let Some(key) = key {
            req = req.header("authorization", format!("Bearer {key}"));
        }
        let res = self
            .app
            .clone()
            .oneshot(req.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let (parts, body) = res.into_parts();
        Reply {
            status: parts.status,
            headers: parts.headers,
            body: body.collect().await.unwrap().to_bytes().to_vec(),
        }
    }

    async fn get(&self, uri: &str, key: Option<&str>) -> Reply {
        self.send(Method::GET, uri, key, "text/plain", vec![]).await
    }

    async fn post_json(&self, uri: &str, key: Option<&str>, body: Value) -> Reply {
        self.send(
            Method::POST,
            uri,
            key,
            "application/json",
            body.to_string().into_bytes(),
        )
        .await
    }

    async fn upload(&self, key: &str, zip: Vec<u8>) -> Reply {
        self.send(Method::POST, "/v1/fiches", Some(key), "application/zip", zip)
            .await
    }

    async fn upload_private(&self, key: &str, zip: Vec<u8>) -> Reply {
        self.send(Method::POST, "/v1/private/fiches", Some(key), "application/zip", zip)
            .await
    }

    async fn new_key(&self) -> String {
        let reply = self.post_json("/v1/keys", None, json!({})).await;
        assert_eq!(reply.status, StatusCode::CREATED);
        reply.json()["key"].as_str().unwrap().to_string()
    }

    async fn upload_ok(&self, key: &str, title: &str) -> String {
        let reply = self.upload(key, valid_bundle("component", title)).await;
        assert_eq!(reply.status, StatusCode::CREATED, "{}", reply.text());
        reply.json()["id"].as_str().unwrap().to_string()
    }

    async fn upload_private_ok(&self, key: &str, title: &str) -> String {
        let reply = self.upload_private(key, valid_bundle("component", title)).await;
        assert_eq!(reply.status, StatusCode::CREATED, "{}", reply.text());
        assert!(reply.json().get("url").is_none(), "private upload must not return a public url");
        reply.json()["id"].as_str().unwrap().to_string()
    }

    async fn mcp(&self, key: Option<&str>, body: Value) -> Reply {
        let mut req = Request::builder()
            .method(Method::POST)
            .uri("/mcp")
            .header("content-type", "application/json")
            .header("host", "rat.test")
            .header("accept", "application/json, text/event-stream");
        if let Some(key) = key {
            req = req.header("authorization", format!("Bearer {key}"));
        }
        let res = self
            .app
            .clone()
            .oneshot(req.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let (parts, body) = res.into_parts();
        Reply {
            status: parts.status,
            headers: parts.headers,
            body: body.collect().await.unwrap().to_bytes().to_vec(),
        }
    }
}

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
}

impl Reply {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_else(|_| panic!("not JSON: {}", self.text()))
    }
    fn header(&self, name: &str) -> &str {
        self.headers.get(name).map(|v| v.to_str().unwrap()).unwrap_or("")
    }
    fn error(&self) -> String {
        self.json()["error"].as_str().unwrap_or_default().to_string()
    }
}

fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (path, bytes) in files {
        zip.start_file(*path, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn fiche_json(kind: &str, title: &str) -> String {
    json!({
        "schemaVersion": 1,
        "kind": kind,
        "title": title,
        "source": { "url": "https://linear.app/pricing", "title": "Linear", "capturedAt": "2026-12-14T13:00:00Z" },
        "viewport": { "width": 1440, "height": 900, "dpr": 2 }
    })
    .to_string()
}

const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 1, 2, 3, 4];
const SVG: &str = "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";

fn bundle_with_json(fiche: &str) -> Vec<u8> {
    zip_of(&[
        ("fiche.json", fiche.as_bytes()),
        ("resume.md", b"# Pricing card\nRadius 12px."),
        ("fiche.md", b"# Full spec"),
        ("details/styles.md", b"# Styles"),
        ("images/capture.png", PNG),
        ("svg/logo.svg", SVG.as_bytes()),
    ])
}

fn valid_bundle(kind: &str, title: &str) -> Vec<u8> {
    bundle_with_json(&fiche_json(kind, title))
}

fn with_extra(path: &str) -> Vec<u8> {
    zip_of(&[
        ("fiche.json", fiche_json("page", "t").as_bytes()),
        ("resume.md", b"r"),
        ("fiche.md", b"f"),
        (path, b"x"),
    ])
}

#[tokio::test]
async fn creates_keys_and_stores_only_the_hash() {
    let t = TestApp::new().await;
    assert_eq!(t.get("/health", None).await.text(), "ok");
    let a = t.new_key().await;
    let b = t.new_key().await;
    assert_ne!(a, b);
    assert!(a.starts_with("rat_") && a.len() == 36 && a[4..].chars().all(|c| c.is_ascii_alphanumeric()));
    let stored: Vec<String> = sqlx::query_scalar("SELECT key_hash FROM libraries")
        .fetch_all(&t.db)
        .await
        .unwrap();
    assert_eq!(stored.len(), 2);
    assert!(stored.iter().all(|h| h != &a && h != &b && h.len() == 64));
}

#[tokio::test]
async fn private_routes_need_a_valid_key() {
    let t = TestApp::new().await;
    assert_eq!(t.get("/v1/fiches", None).await.status, StatusCode::UNAUTHORIZED);
    let bad = t.get("/v1/fiches", Some("rat_nope")).await;
    assert_eq!(bad.status, StatusCode::UNAUTHORIZED);
    assert!(!bad.error().is_empty());
    assert_eq!(
        t.upload("rat_nope", valid_bundle("page", "x")).await.status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn upload_is_served_by_link_with_security_headers() {
    let t = TestApp::new().await;
    let key = t.new_key().await;
    let reply = t.upload(&key, valid_bundle("component", "Pricing card")).await;
    assert_eq!(reply.status, StatusCode::CREATED);
    let id = reply.json()["id"].as_str().unwrap().to_string();
    assert_eq!(id.len(), 16);
    assert_eq!(reply.json()["url"], format!("{PUBLIC_URL}/f/{id}"));

    let resume = t.get(&format!("/f/{id}"), None).await;
    assert_eq!(resume.status, StatusCode::OK);
    assert_eq!(resume.text(), "# Pricing card\nRadius 12px.");
    assert_eq!(resume.header("content-type"), "text/plain; charset=utf-8");
    assert_eq!(resume.header("x-content-type-options"), "nosniff");
    assert_eq!(
        resume.header("content-security-policy"),
        "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'"
    );

    let png = t.get(&format!("/f/{id}/images/capture.png"), None).await;
    assert_eq!((png.header("content-type"), png.body.as_slice()), ("image/png", PNG));
    let svg = t.get(&format!("/f/{id}/svg/logo.svg"), None).await;
    assert_eq!(svg.header("content-type"), "image/svg+xml");
    assert_eq!(svg.header("x-content-type-options"), "nosniff");
    assert_eq!(
        t.get(&format!("/f/{id}/fiche.json"), None).await.header("content-type"),
        "application/json"
    );

    for missing in [
        format!("/f/{id}/nope.md"),
        "/f/unknownunknownun".to_string(),
        "/f/unknownunknownun/resume.md".to_string(),
    ] {
        let r = t.get(&missing, None).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{missing}");
        assert_eq!(r.header("x-content-type-options"), "nosniff");
    }

    let list = t.get("/v1/fiches", Some(&key)).await.json();
    assert_eq!(list["items"][0]["id"], id);
    assert_eq!(list["items"][0]["title"], "Pricing card");
    assert_eq!(list["items"][0]["kind"], "component");
    assert_eq!(list["items"][0]["source_url"], "https://linear.app/pricing");
    assert_eq!(list["items"][0]["url"], format!("{PUBLIC_URL}/f/{id}"));
    assert!(list["next"].is_null());
}

#[tokio::test]
async fn rejects_bad_bundles_with_a_clear_message() {
    let t = TestApp::new().await;
    let key = t.new_key().await;
    let ok = |files: &[(&str, &[u8])]| zip_of(files);
    let fiche = fiche_json("page", "t");
    let cases: Vec<(&str, Vec<u8>, &str)> = vec![
        ("parent dir", with_extra("../evil.md"), "unsafe path"),
        ("nested parent dir", with_extra("details/../../evil.md"), "unsafe path"),
        ("absolute", with_extra("/etc/evil.md"), "unsafe path"),
        ("uppercase", with_extra("Details/Styles.md"), "unsafe path"),
        ("backslash", with_extra("details\\styles.md"), "unsafe path"),
        ("html", with_extra("details/page.html"), "file type not allowed"),
        ("no extension", with_extra("details/readme"), "file type not allowed"),
        ("not a zip", b"hello".to_vec(), "not a valid ZIP"),
        (
            "no resume",
            ok(&[("fiche.json", fiche.as_bytes()), ("fiche.md", b"f")]),
            "missing required file: resume.md",
        ),
        (
            "no fiche.md",
            ok(&[("fiche.json", fiche.as_bytes()), ("resume.md", b"r")]),
            "missing required file: fiche.md",
        ),
        (
            "no fiche.json",
            ok(&[("resume.md", b"r"), ("fiche.md", b"f")]),
            "missing required file: fiche.json",
        ),
        ("bad json", bundle_with_json("{nope"), "not valid JSON"),
        (
            "schema 2",
            bundle_with_json(&fiche.replace("\"schemaVersion\":1", "\"schemaVersion\":2")),
            "schemaVersion",
        ),
        ("bad kind", bundle_with_json(&fiche_json("widget", "t")), "kind"),
        (
            "title not a string",
            bundle_with_json(&fiche.replace("\"title\":\"t\"", "\"title\":7")),
            "title",
        ),
        (
            "no source url",
            bundle_with_json(&json!({"schemaVersion":1,"kind":"page","title":"t","source":{}}).to_string()),
            "source.url",
        ),
        (
            "nul in json",
            bundle_with_json(&fiche.replace("\"t\"", "\"a\\u0000b\"")),
            "u0000",
        ),
        (
            "invalid utf-8",
            ok(&[
                ("fiche.json", fiche.as_bytes()),
                ("resume.md", &[0xff, 0xfe]),
                ("fiche.md", b"f"),
            ]),
            "UTF-8",
        ),
    ];
    for (name, zip, expected) in cases {
        let reply = t.upload(&key, zip).await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{name}: {}", reply.text());
        assert!(reply.error().contains(expected), "{name}: {}", reply.error());
    }

    let mut many: Vec<(String, &[u8])> = (0..197)
        .map(|i| (format!("details/s{i}.md"), b"x".as_slice()))
        .collect();
    many.extend([
        ("fiche.json".to_string(), fiche.as_bytes()),
        ("resume.md".to_string(), b"r".as_slice()),
        ("fiche.md".to_string(), b"f".as_slice()),
    ]);
    let refs: Vec<(&str, &[u8])> = many.iter().map(|(p, b)| (p.as_str(), *b)).collect();
    assert_eq!(
        t.upload(&key, ok(&refs)).await.status,
        StatusCode::CREATED,
        "200 files are allowed"
    );
    let mut too_many = refs.clone();
    too_many.push(("details/one-more.md", b"x"));
    let reply = t.upload(&key, ok(&too_many)).await;
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
    assert!(reply.error().contains("too many files"));

    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM fiches")
        .fetch_one(&t.db)
        .await
        .unwrap();
    assert_eq!(count, 1, "rejected bundles store nothing");
}

#[tokio::test]
async fn rejects_oversize_uploads() {
    let t = TestApp::with(|c| c.max_bundle_bytes = 64 * 1024).await;
    let key = t.new_key().await;
    let reply = t.upload(&key, vec![0u8; 100 * 1024]).await;
    assert_eq!(reply.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(reply.error().contains("too large"));

    // Small ZIP that inflates far beyond the limit.
    let big = vec![b'a'; 2 * 1024 * 1024];
    let zip = zip_of(&[
        ("fiche.json", fiche_json("page", "t").as_bytes()),
        ("resume.md", &big),
        ("fiche.md", b"f"),
    ]);
    assert!(zip.len() < 64 * 1024);
    let reply = t.upload(&key, zip).await;
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
    assert!(reply.error().contains("too large"));
}

#[tokio::test]
async fn caps_fiches_per_key() {
    let t = TestApp::with(|c| c.max_fiches_per_key = 2).await;
    let key = t.new_key().await;
    t.upload_ok(&key, "one").await;
    t.upload_ok(&key, "two").await;
    let third = t.upload(&key, valid_bundle("page", "three")).await;
    assert_eq!(third.status, StatusCode::TOO_MANY_REQUESTS);
    let other = t.new_key().await;
    t.upload_ok(&other, "other library").await;
}

#[tokio::test]
async fn libraries_are_isolated() {
    let t = TestApp::new().await;
    let (a, b) = (t.new_key().await, t.new_key().await);
    let id = t.upload_ok(&a, "mine").await;

    assert_eq!(
        t.get("/v1/fiches", Some(&b)).await.json()["items"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    let delete = t
        .send(
            Method::DELETE,
            &format!("/v1/fiches/{id}"),
            Some(&b),
            "text/plain",
            vec![],
        )
        .await;
    assert_eq!(delete.status, StatusCode::NOT_FOUND);
    let check = t
        .post_json(&format!("/v1/fiches/{id}/checks"), Some(&b), json!({"score": 50}))
        .await;
    assert_eq!(check.status, StatusCode::NOT_FOUND);
    assert_eq!(
        t.get(&format!("/v1/fiches/{id}/checks"), Some(&b)).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        t.get(&format!("/f/{id}"), None).await.status,
        StatusCode::OK,
        "still there"
    );

    let delete = t
        .send(
            Method::DELETE,
            &format!("/v1/fiches/{id}"),
            Some(&a),
            "text/plain",
            vec![],
        )
        .await;
    assert_eq!(delete.status, StatusCode::NO_CONTENT);
    assert_eq!(t.get(&format!("/f/{id}"), None).await.status, StatusCode::NOT_FOUND);
    let files: i64 = sqlx::query_scalar("SELECT count(*) FROM fiche_files")
        .fetch_one(&t.db)
        .await
        .unwrap();
    assert_eq!(files, 0, "files are deleted with the fiche");
}

#[tokio::test]
async fn lists_with_a_cursor() {
    let t = TestApp::new().await;
    let key = t.new_key().await;
    let mut ids = vec![];
    for i in 0..3 {
        ids.push(t.upload_ok(&key, &format!("fiche {i}")).await);
    }
    let first = t.get("/v1/fiches?limit=2", Some(&key)).await.json();
    let got: Vec<&str> = first["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap())
        .collect();
    assert_eq!(got, [ids[2].as_str(), ids[1].as_str()], "newest first");
    let next = first["next"].as_str().unwrap();
    let second = t
        .get(&format!("/v1/fiches?limit=2&before={next}"), Some(&key))
        .await
        .json();
    assert_eq!(second["items"].as_array().unwrap().len(), 1);
    assert_eq!(second["items"][0]["id"], ids[0]);
    assert!(second["next"].is_null());
    assert_eq!(
        t.get("/v1/fiches?before=garbage", Some(&key)).await.status,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn checks_round_trip() {
    let t = TestApp::new().await;
    let key = t.new_key().await;
    let id = t.upload_ok(&key, "card").await;
    let path = format!("/v1/fiches/{id}/checks");

    for bad in [
        json!({"score": 101}),
        json!({"score": -1}),
        json!({"summary": "no score"}),
        json!({"score": "high"}),
    ] {
        let reply = t.post_json(&path, Some(&key), bad.clone()).await;
        assert!(reply.status.is_client_error(), "{bad}");
    }
    assert_eq!(
        t.get(&path, Some(&key)).await.json()["items"].as_array().unwrap().len(),
        0
    );

    let diffs = json!([{"what": "radius", "expected": "12px", "got": "4px"}]);
    let first = t
        .post_json(
            &path,
            Some(&key),
            json!({"score": 62.5, "summary": "close", "diffs": diffs}),
        )
        .await;
    assert_eq!(first.status, StatusCode::CREATED);
    t.post_json(&path, Some(&key), json!({"score": 91})).await;

    let items = t.get(&path, Some(&key)).await.json()["items"].clone();
    assert_eq!(items[0]["score"], 91.0, "newest first");
    assert_eq!(items[0]["summary"], "");
    assert_eq!(items[1]["score"], 62.5);
    assert_eq!(items[1]["summary"], "close");
    assert_eq!(items[1]["diffs"], diffs);
}

#[tokio::test]
async fn reports_are_stored_with_or_without_a_key() {
    let t = TestApp::new().await;
    let key = t.new_key().await;
    let id = t.upload_ok(&key, "card").await;
    let page = "https://example.com/x";

    assert_eq!(
        t.post_json("/v1/reports", None, json!({"page_url": page, "message": "broken"}))
            .await
            .status,
        StatusCode::CREATED
    );
    let with_key = json!({"page_url": page, "message": "bad fiche", "fiche_id": id});
    assert_eq!(
        t.post_json("/v1/reports", Some(&key), with_key).await.status,
        StatusCode::CREATED
    );
    let too_long = json!({"page_url": page, "message": "x".repeat(4001)});
    assert_eq!(
        t.post_json("/v1/reports", None, too_long).await.status,
        StatusCode::BAD_REQUEST
    );
    let unknown = json!({"page_url": page, "message": "m", "fiche_id": "nope"});
    assert_eq!(
        t.post_json("/v1/reports", None, unknown).await.status,
        StatusCode::BAD_REQUEST
    );
    let bad_key = t
        .post_json(
            "/v1/reports",
            Some("rat_nope"),
            json!({"page_url": page, "message": "m"}),
        )
        .await;
    assert_eq!(bad_key.status, StatusCode::UNAUTHORIZED);
    let stored: i64 = sqlx::query_scalar("SELECT count(*) FROM reports")
        .fetch_one(&t.db)
        .await
        .unwrap();
    assert_eq!(stored, 2);
}

#[tokio::test]
async fn admin_is_hidden_without_a_secret() {
    let t = TestApp::new().await;
    assert_eq!(
        t.get("/admin/stats", Some("anything")).await.status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn admin_stats_need_the_secret() {
    let t = TestApp::with(|c| c.admin_secret = Some("s3cret".into())).await;
    let key = t.new_key().await;
    let id = t.upload_ok(&key, "card").await;
    t.upload(&key, valid_bundle("dna", "site")).await;
    t.post_json(&format!("/v1/fiches/{id}/checks"), Some(&key), json!({"score": 40}))
        .await;
    t.post_json(&format!("/v1/fiches/{id}/checks"), Some(&key), json!({"score": 80}))
        .await;
    t.post_json(
        "/v1/reports",
        None,
        json!({"page_url": "https://a.test", "message": "hi"}),
    )
    .await;

    assert_eq!(t.get("/admin/stats", None).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        t.get("/admin/stats", Some("wrong")).await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        t.get("/admin/stats", Some(&key)).await.status,
        StatusCode::UNAUTHORIZED,
        "a library key is not the admin secret"
    );

    let stats = t.get("/admin/stats", Some("s3cret")).await;
    assert_eq!(stats.status, StatusCode::OK);
    let stats = stats.json();
    assert_eq!(stats["libraries"], 1);
    assert_eq!(stats["fiches"], json!({"component": 1, "dna": 1}));
    assert_eq!(stats["checks"], json!({"count": 2, "average_score": 60.0}));
    assert_eq!(stats["latest_reports"][0]["message"], "hi");
}

fn rpc(id: u32, method: &str, params: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
}

fn tool_call(id: u32, name: &str, arguments: Value) -> Value {
    rpc(id, "tools/call", json!({"name": name, "arguments": arguments}))
}

/// The JSON-RPC message of an MCP reply (plain JSON, or the first SSE `data:` line).
fn rpc_result(reply: &Reply) -> Value {
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.text());
    let text = reply.text();
    let data = text
        .lines()
        .find_map(|l| l.strip_prefix("data: ").filter(|d| !d.is_empty()))
        .unwrap_or(&text);
    serde_json::from_str(data).unwrap_or_else(|_| panic!("not JSON-RPC: {text}"))
}

#[tokio::test]
async fn mcp_requires_a_key() {
    let t = TestApp::new().await;
    let init = rpc(
        1,
        "initialize",
        json!({"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}),
    );
    assert_eq!(t.mcp(None, init.clone()).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(t.mcp(Some("rat_nope"), init).await.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn mcp_flow() {
    let t = TestApp::new().await;
    let key = t.new_key().await;
    let other = t.new_key().await;
    let id = t.upload_ok(&key, "Pricing card").await;

    let init = rpc(
        1,
        "initialize",
        json!({"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}),
    );
    let init = rpc_result(&t.mcp(Some(&key), init).await);
    assert!(init["result"]["capabilities"]["tools"].is_object(), "{init}");

    let tools = rpc_result(&t.mcp(Some(&key), rpc(2, "tools/list", json!({}))).await);
    let mut names: Vec<&str> = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    names.sort();
    assert_eq!(names, ["get_fiche", "get_image", "list_fiches", "report_check"]);

    let list = rpc_result(&t.mcp(Some(&key), tool_call(3, "list_fiches", json!({}))).await);
    let items: Value = serde_json::from_str(list["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(items[0]["id"], id);

    let resume = rpc_result(&t.mcp(Some(&key), tool_call(4, "get_fiche", json!({"id": id}))).await);
    assert_eq!(resume["result"]["content"][0]["text"], "# Pricing card\nRadius 12px.");
    let styles = rpc_result(
        &t.mcp(
            Some(&key),
            tool_call(5, "get_fiche", json!({"id": id, "part": "details/styles.md"})),
        )
        .await,
    );
    assert_eq!(styles["result"]["content"][0]["text"], "# Styles");
    let missing = rpc_result(
        &t.mcp(
            Some(&key),
            tool_call(6, "get_fiche", json!({"id": id, "part": "nope.md"})),
        )
        .await,
    );
    assert_eq!(missing["result"]["isError"], true);
    let image_as_text = rpc_result(
        &t.mcp(
            Some(&key),
            tool_call(7, "get_fiche", json!({"id": id, "part": "images/capture.png"})),
        )
        .await,
    );
    assert_eq!(image_as_text["result"]["isError"], true);

    let png = rpc_result(
        &t.mcp(
            Some(&key),
            tool_call(8, "get_image", json!({"id": id, "path": "images/capture.png"})),
        )
        .await,
    );
    assert_eq!(png["result"]["content"][0]["type"], "image");
    assert_eq!(png["result"]["content"][0]["mimeType"], "image/png");
    assert_eq!(png["result"]["content"][0]["data"], "iVBORwECAwQ=");
    let svg = rpc_result(
        &t.mcp(
            Some(&key),
            tool_call(9, "get_image", json!({"id": id, "path": "svg/logo.svg"})),
        )
        .await,
    );
    assert_eq!(svg["result"]["content"][0]["type"], "text");
    assert!(
        svg["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with("<svg")
    );

    let report = tool_call(
        10,
        "report_check",
        json!({"id": id, "score": 77, "summary": "close", "diffs": [{"what": "gap"}]}),
    );
    let report = rpc_result(&t.mcp(Some(&key), report).await);
    assert_ne!(report["result"]["isError"], true, "{report}");
    let checks = t.get(&format!("/v1/fiches/{id}/checks"), Some(&key)).await.json();
    assert_eq!(checks["items"][0]["score"], 77.0);
    assert_eq!(checks["items"][0]["summary"], "close");
    assert_eq!(checks["items"][0]["diffs"], json!([{"what": "gap"}]));

    let foreign = rpc_result(
        &t.mcp(
            Some(&other),
            tool_call(11, "report_check", json!({"id": id, "score": 1})),
        )
        .await,
    );
    assert_eq!(foreign["result"]["isError"], true);
    let invalid = rpc_result(
        &t.mcp(
            Some(&key),
            tool_call(12, "report_check", json!({"id": id, "score": 500})),
        )
        .await,
    );
    assert_eq!(invalid["result"]["isError"], true);
    assert_eq!(
        t.get(&format!("/v1/fiches/{id}/checks"), Some(&key)).await.json()["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let own = rpc_result(&t.mcp(Some(&other), tool_call(13, "list_fiches", json!({}))).await);
    assert_eq!(own["result"]["content"][0]["text"], "[]");
}

#[tokio::test]
async fn private_fiche_is_owner_only_and_not_cached() {
    let t = TestApp::new().await;
    let owner = t.new_key().await;
    let other = t.new_key().await;

    assert_eq!(
        t.send(Method::POST, "/v1/private/fiches", None, "application/zip", valid_bundle("component", "x"))
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        t.upload_private("rat_nope", valid_bundle("component", "x")).await.status,
        StatusCode::UNAUTHORIZED
    );

    let reply = t.upload_private(&owner, valid_bundle("component", "Secret card")).await;
    assert_eq!(reply.status, StatusCode::CREATED);
    let body = reply.json();
    let id = body["id"].as_str().unwrap().to_string();
    assert_eq!(id.len(), 16);
    assert!(body.get("url").is_none(), "private upload must not expose a public url");

    // Owner reads resume and assets with no-store and sandboxing headers.
    let resume = t.get(&format!("/v1/private/fiches/{id}"), Some(&owner)).await;
    assert_eq!(resume.status, StatusCode::OK);
    assert_eq!(resume.text(), "# Pricing card\nRadius 12px.");
    assert_eq!(resume.header("cache-control"), "no-store");
    assert_eq!(resume.header("x-content-type-options"), "nosniff");
    assert_eq!(
        resume.header("content-security-policy"),
        "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'"
    );

    let png = t.get(&format!("/v1/private/fiches/{id}/images/capture.png"), Some(&owner)).await;
    assert_eq!(png.status, StatusCode::OK);
    assert_eq!((png.header("content-type"), png.body.as_slice()), ("image/png", PNG));
    assert_eq!(png.header("cache-control"), "no-store");

    let missing = t.get(&format!("/v1/private/fiches/{id}/nope.md"), Some(&owner)).await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    assert_eq!(missing.header("cache-control"), "no-store");

    // Anonymous and other libraries are blocked (errors also carry no-store).
    let anon = t.get(&format!("/v1/private/fiches/{id}"), None).await;
    assert_eq!(anon.status, StatusCode::UNAUTHORIZED);
    assert_eq!(anon.header("cache-control"), "no-store");

    let foreign = t.get(&format!("/v1/private/fiches/{id}"), Some(&other)).await;
    assert_eq!(foreign.status, StatusCode::NOT_FOUND);
    assert_eq!(foreign.header("cache-control"), "no-store");
    assert_eq!(
        t.get(&format!("/v1/private/fiches/{id}/images/capture.png"), Some(&other))
            .await
            .status,
        StatusCode::NOT_FOUND
    );

    // Even a public fiche owned by `owner` is not readable via `other`'s private endpoint.
    let public_id = t.upload_ok(&owner, "Public card").await;
    assert_eq!(
        t.get(&format!("/v1/private/fiches/{public_id}"), Some(&other)).await.status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn private_fiche_is_hidden_everywhere_until_shared() {
    let t = TestApp::new().await;
    let owner = t.new_key().await;
    let other = t.new_key().await;
    let id = t.upload_private_ok(&owner, "Private spec").await;

    // Public share paths never serve a private fiche, even with an Authorization header.
    assert_eq!(t.get(&format!("/f/{id}"), None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.get(&format!("/f/{id}"), Some(&other)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.get(&format!("/f/{id}"), Some(&owner)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(
        t.get(&format!("/f/{id}/images/capture.png"), None).await.status,
        StatusCode::NOT_FOUND
    );

    // REST list shows private fiches to their owner without a share url, and never to others.
    let owner_list = t.get("/v1/fiches", Some(&owner)).await.json();
    assert_eq!(owner_list["items"][0]["id"], id);
    assert_eq!(owner_list["items"][0]["visibility"], "private");
    assert!(owner_list["items"][0].get("url").is_none());
    assert_eq!(
        t.get("/v1/fiches", Some(&other)).await.json()["items"]
            .as_array()
            .unwrap()
            .len(),
        0
    );

    // Reports must not act as an existence oracle for private fiches.
    let report_body = json!({"page_url": "https://example.com", "message": "probe", "fiche_id": id});
    assert_eq!(
        t.post_json("/v1/reports", None, report_body.clone()).await.status,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        t.post_json("/v1/reports", Some(&other), report_body.clone()).await.status,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        t.post_json("/v1/reports", Some(&owner), report_body).await.status,
        StatusCode::CREATED
    );

    // MCP hides private fiches from other libraries, while letting the owner use all tools.
    let other_list = rpc_result(&t.mcp(Some(&other), tool_call(1, "list_fiches", json!({}))).await);
    assert_eq!(other_list["result"]["content"][0]["text"], "[]");
    let other_get = rpc_result(&t.mcp(Some(&other), tool_call(2, "get_fiche", json!({"id": id}))).await);
    assert_eq!(other_get["result"]["isError"], true);
    let other_img = rpc_result(
        &t.mcp(
            Some(&other),
            tool_call(3, "get_image", json!({"id": id, "path": "images/capture.png"})),
        )
        .await,
    );
    assert_eq!(other_img["result"]["isError"], true);
    let other_check = rpc_result(
        &t.mcp(Some(&other), tool_call(4, "report_check", json!({"id": id, "score": 50})))
            .await,
    );
    assert_eq!(other_check["result"]["isError"], true);

    let owner_mcp_list = rpc_result(&t.mcp(Some(&owner), tool_call(5, "list_fiches", json!({}))).await);
    let mcp_items: Value = serde_json::from_str(owner_mcp_list["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(mcp_items[0]["id"], id);
    assert_eq!(mcp_items[0]["visibility"], "private");
    assert!(mcp_items[0].get("url").is_none());

    let owner_get = rpc_result(&t.mcp(Some(&owner), tool_call(6, "get_fiche", json!({"id": id}))).await);
    assert_eq!(owner_get["result"]["content"][0]["text"], "# Pricing card\nRadius 12px.");
    let owner_img = rpc_result(
        &t.mcp(
            Some(&owner),
            tool_call(7, "get_image", json!({"id": id, "path": "images/capture.png"})),
        )
        .await,
    );
    assert_eq!(owner_img["result"]["content"][0]["type"], "image");
    let owner_check = rpc_result(
        &t.mcp(Some(&owner), tool_call(8, "report_check", json!({"id": id, "score": 88})))
            .await,
    );
    assert_ne!(owner_check["result"]["isError"], true);

    // Only the owner can share the fiche.
    assert_eq!(
        t.post_json(&format!("/v1/fiches/{id}/share"), None, json!({})).await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        t.post_json(&format!("/v1/fiches/{id}/share"), Some(&other), json!({}))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        t.post_json("/v1/fiches/unknownunknownun/share", Some(&owner), json!({}))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        t.get(&format!("/f/{id}"), None).await.status,
        StatusCode::NOT_FOUND,
        "failed share must leave fiche private"
    );

    // Owner shares the fiche (idempotent).
    let expected_url = format!("{PUBLIC_URL}/f/{id}");
    for _ in 0..2 {
        let shared = t.post_json(&format!("/v1/fiches/{id}/share"), Some(&owner), json!({})).await;
        assert_eq!(shared.status, StatusCode::OK);
        assert_eq!(shared.json(), json!({"id": id, "url": expected_url}));
    }

    // Now the share link works, the owner list carries url, and private reads still work for the owner.
    assert_eq!(t.get(&format!("/f/{id}"), None).await.status, StatusCode::OK);
    assert_eq!(
        t.get(&format!("/f/{id}/images/capture.png"), None).await.status,
        StatusCode::OK
    );
    let owner_list_after = t.get("/v1/fiches", Some(&owner)).await.json();
    assert_eq!(owner_list_after["items"][0]["visibility"], "public");
    assert_eq!(owner_list_after["items"][0]["url"], expected_url);
    let owner_private_after = t.get(&format!("/v1/private/fiches/{id}"), Some(&owner)).await;
    assert_eq!(owner_private_after.status, StatusCode::OK);
    assert_eq!(owner_private_after.header("cache-control"), "no-store");

    // Other libraries can now read the public fiche via MCP, but still never see it in their own list or private route.
    let other_get_after = rpc_result(&t.mcp(Some(&other), tool_call(9, "get_fiche", json!({"id": id}))).await);
    assert_eq!(other_get_after["result"]["content"][0]["text"], "# Pricing card\nRadius 12px.");
    assert_eq!(
        t.get("/v1/fiches", Some(&other)).await.json()["items"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        t.get(&format!("/v1/private/fiches/{id}"), Some(&other)).await.status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn pairing_code_is_single_use_and_grants_private_access() {
    let t = TestApp::new().await;
    let ext_key = t.new_key().await;
    let third_key = t.new_key().await;
    let fiche_id = t.upload_private_ok(&ext_key, "Paired private card").await;

    assert_eq!(
        t.post_json("/v1/pairings", None, json!({})).await.status,
        StatusCode::UNAUTHORIZED
    );
    let status_before = t.get("/v1/pairings/status", Some(&ext_key)).await;
    assert_eq!(status_before.status, StatusCode::OK);
    assert_eq!(status_before.header("cache-control"), "no-store");
    assert_eq!(status_before.json()["paired"], false);

    let created = t.post_json("/v1/pairings", Some(&ext_key), json!({})).await;
    assert_eq!(created.status, StatusCode::CREATED);
    assert_eq!(created.header("cache-control"), "no-store");
    let code = created.json()["code"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 14, "expected XXXX-XXXX-XXXX, got {code}");
    assert!(created.json()["expires_at"].is_string());

    // Only the hash of the code is stored in Postgres.
    let stored_hashes: Vec<String> = sqlx::query_scalar("SELECT code_hash FROM pairing_codes")
        .fetch_all(&t.db)
        .await
        .unwrap();
    assert_eq!(stored_hashes.len(), 1);
    assert_ne!(stored_hashes[0], code);
    assert_eq!(stored_hashes[0].len(), 64);

    // Invalid / blank codes are rejected.
    assert_eq!(
        t.post_json("/v1/pairings/claim", None, json!({"code": "   "}))
            .await
            .status,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        t.post_json("/v1/pairings/claim", None, json!({"code": "AAAA-BBBB-CCCC"}))
            .await
            .status,
        StatusCode::NOT_FOUND
    );

    // Claim works even with lowercase / stripped dashes and issues a distinct library key.
    let claimed = t
        .post_json(
            "/v1/pairings/claim",
            None,
            json!({"code": code.replace('-', "").to_lowercase()}),
        )
        .await;
    assert_eq!(claimed.status, StatusCode::OK);
    assert_eq!(claimed.header("cache-control"), "no-store");
    let app_key = claimed.json()["key"].as_str().unwrap().to_string();
    assert!(app_key.starts_with("rat_"));
    assert_ne!(app_key, ext_key);

    // Single-use: a second claim fails with 404.
    let replay = t.post_json("/v1/pairings/claim", None, json!({"code": code})).await;
    assert_eq!(replay.status, StatusCode::NOT_FOUND);
    assert_eq!(replay.header("cache-control"), "no-store");

    // Library now reports paired=true.
    let status_after = t.get("/v1/pairings/status", Some(&ext_key)).await;
    assert_eq!(status_after.json()["paired"], true);

    // The paired app key can read the extension's private fiche via REST and MCP.
    let priv_read = t
        .get(&format!("/v1/private/fiches/{fiche_id}"), Some(&app_key))
        .await;
    assert_eq!(priv_read.status, StatusCode::OK);
    assert_eq!(priv_read.header("cache-control"), "no-store");
    assert_eq!(priv_read.text(), "# Pricing card\nRadius 12px.");

    let app_mcp = rpc_result(
        &t.mcp(Some(&app_key), tool_call(1, "get_fiche", json!({"id": fiche_id})))
            .await,
    );
    assert_eq!(app_mcp["result"]["content"][0]["text"], "# Pricing card\nRadius 12px.");

    // Unrelated third library remains completely isolated.
    assert_eq!(
        t.get(&format!("/v1/private/fiches/{fiche_id}"), Some(&third_key))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn expired_pairing_code_cannot_be_claimed() {
    let t = TestApp::new().await;
    let key = t.new_key().await;
    let created = t.post_json("/v1/pairings", Some(&key), json!({})).await;
    let code = created.json()["code"].as_str().unwrap().to_string();

    sqlx::query("UPDATE pairing_codes SET expires_at = now() - interval '1 minute'")
        .execute(&t.db)
        .await
        .unwrap();

    assert_eq!(
        t.post_json("/v1/pairings/claim", None, json!({"code": code}))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        t.get("/v1/pairings/status", Some(&key)).await.json()["paired"],
        false
    );
}
