CREATE TABLE libraries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    key_hash text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE fiches (
    id text PRIMARY KEY,
    library_id uuid NOT NULL REFERENCES libraries (id),
    kind text NOT NULL CHECK (kind IN ('component', 'page', 'dna')),
    title text NOT NULL,
    source_url text NOT NULL,
    size_bytes bigint NOT NULL,
    doc jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fiches_library_created ON fiches (library_id, created_at DESC, id DESC);

CREATE TABLE fiche_files (
    fiche_id text NOT NULL REFERENCES fiches (id) ON DELETE CASCADE,
    path text NOT NULL,
    content_type text NOT NULL,
    bytes bytea NOT NULL,
    PRIMARY KEY (fiche_id, path)
);

CREATE TABLE checks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    fiche_id text NOT NULL REFERENCES fiches (id) ON DELETE CASCADE,
    score real NOT NULL CHECK (score >= 0 AND score <= 100),
    summary text NOT NULL DEFAULT '',
    diffs jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX checks_fiche_created ON checks (fiche_id, created_at DESC);

CREATE TABLE reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    library_id uuid REFERENCES libraries (id),
    fiche_id text REFERENCES fiches (id) ON DELETE SET NULL,
    page_url text NOT NULL,
    message text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_created ON reports (created_at DESC);
