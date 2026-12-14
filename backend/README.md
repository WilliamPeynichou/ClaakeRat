# Claake Rat server

Small Rust server for Claake Rat. It stores fiche bundles (see [`docs/BUNDLE.md`](../docs/BUNDLE.md)), serves them by share link, keeps check scores, and exposes the fiches to coding agents over MCP. Apart from the `fiche.json` envelope, it never parses or renders fiche content.

## Run locally

You need Rust (edition 2024, tested with 1.91) and a Postgres database.

```sh
createdb claake_rat
export DATABASE_URL=postgres://localhost/claake_rat
cargo run
```

Migrations run at startup. The server listens on `http://localhost:8787`.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | required | Postgres connection string |
| `PORT` | `8787` | HTTP port |
| `PUBLIC_URL` | `http://localhost:8787` | Base of the share links (`<PUBLIC_URL>/f/<id>`) |
| `ADMIN_SECRET` | unset | Bearer secret for `/admin/stats`. When unset, that route answers 404 |
| `MAX_BUNDLE_MB` | `10` | Max size of an uploaded ZIP. Unzipped content is capped at 5 times this |
| `MAX_FICHES_PER_KEY` | `1000` | Max fiches in one library (429 above) |

## Identity

There are no accounts. `POST /v1/keys` creates a library and returns its key once (`rat_` followed by 32 random characters). Only the SHA-256 of the key is stored. Private routes take `Authorization: Bearer <key>`. Lose the key and the library is gone.

## Routes

Errors are JSON: `{"error": "..."}`.

| Route | Auth | Description |
|---|---|---|
| `GET /health` | none | `ok` |
| `POST /v1/keys` | none | Create a library. 201 `{key}` |
| `POST /v1/pairings` | key | Create a single-use pairing code (5 min TTL) for another client to join this library. 201 `{code, expires_at}`, `Cache-Control: no-store` |
| `GET /v1/pairings/status` | key | `{paired: bool}` (true once a paired client claimed a code), `Cache-Control: no-store` |
| `POST /v1/pairings/claim` | none | Body `{code}`. Atomically consumes the code and returns a fresh library key: 200 `{key}`, `Cache-Control: no-store`, or 404 |
| `POST /v1/fiches` | key | Body: the ZIP bundle. Creates a public fiche. 201 `{id, url}`. 400 on an invalid bundle, 413 over `MAX_BUNDLE_MB`, 429 over `MAX_FICHES_PER_KEY` |
| `POST /v1/private/fiches` | key | Body: the ZIP bundle. Creates a private fiche (no share link). 201 `{id}` |
| `GET /v1/private/fiches/{id}` | key, owner | `resume.md` of an owned fiche, with `Cache-Control: no-store` |
| `GET /v1/private/fiches/{id}/{path}` | key, owner | Any file of an owned fiche, with `Cache-Control: no-store` |
| `POST /v1/fiches/{id}/share` | key, owner | Makes a fiche public (idempotent). 200 `{id, url}`, or 404 |
| `GET /v1/fiches?limit=50&before=<cursor>` | key | `{items: [{id, title, kind, source_url, visibility, created_at, url?}], next}`, newest first (`url` present only when public). `limit` max 100. Pass `next` as `before` for the next page |
| `DELETE /v1/fiches/{id}` | key, owner | 204, or 404 |
| `POST /v1/fiches/{id}/checks` | key, owner | Body `{score (0-100), summary?, diffs?}`. 201 |
| `GET /v1/fiches/{id}/checks` | key, owner | `{items}`, newest first |
| `POST /v1/reports` | key optional | Body `{page_url, message (max 4000 chars), fiche_id?}`. 201 |
| `GET /f/{id}` | none | `resume.md` of a public fiche |
| `GET /f/{id}/{path}` | none | Any file of a public bundle. The id is the secret |
| `GET /admin/stats` | `ADMIN_SECRET` | Counts and the 50 latest reports |
| `/mcp` | key | MCP, streamable HTTP, stateless |

A bundle is checked on upload: at most 200 files; paths with lowercase letters, digits, `.`, `_`, `-` and `/` only, no `..`; extensions `md`, `txt`, `json`, `png`, `webp`, `jpg`, `svg`; text files in UTF-8; `fiche.json`, `resume.md` and `fiche.md` present; `fiche.json` has `schemaVersion` 1, a `kind` of `component`, `page` or `dna`, a string `title` and a string `source.url`.

Every `/f` response carries `X-Content-Type-Options: nosniff` and a sandboxing `Content-Security-Policy`, because SVG files come from arbitrary sites.

## Connect an agent to MCP

```sh
claude mcp add --transport http claake-rat <PUBLIC_URL>/mcp --header "Authorization: Bearer rat_..."
```

Tools:

- `list_fiches(limit?)`: the library's fiches, newest first.
- `get_fiche(id, part?)`: a text file of a fiche. Default `resume.md`.
- `get_image(id, path)`: an image as base64 with its MIME type. SVG comes back as text.
- `report_check(id, score, summary?, diffs?)`: store a check on one of your own fiches.

## Tests

```sh
cargo test
```

The integration tests start a real Postgres with `postgresql_embedded` (version 17, downloaded on the first run) under `target/test-postgres/`. They need network access once, and `/usr/share/zoneinfo/UTC` on the machine.
