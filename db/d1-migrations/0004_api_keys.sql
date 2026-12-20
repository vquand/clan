-- Root-issued keys that let an agent manage one clan's members over the API.
-- Only a SHA-256 hash of each key is kept; the key itself is shown once.
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (trim(name) <> ''),
  clan_id TEXT NOT NULL REFERENCES clans(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX api_keys_clan_id_idx ON api_keys(clan_id);
