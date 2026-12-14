-- Additional keys minted when another client (e.g. Claake Code) claims a one-time pairing code.
CREATE TABLE library_keys (
    key_hash text PRIMARY KEY,
    library_id uuid NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX library_keys_library ON library_keys (library_id);

-- Short-lived, single-use pairing codes. Only the SHA-256 hash of the normalized code is stored.
CREATE TABLE pairing_codes (
    code_hash text PRIMARY KEY,
    library_id uuid NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pairing_codes_expires ON pairing_codes (expires_at);
