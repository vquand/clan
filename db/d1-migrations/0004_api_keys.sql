-- The one root API key that lets an agent list clans and manage their members.
-- Only a SHA-256 hash is kept; the key itself is shown once. A new key replaces it.
CREATE TABLE root_api_key (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  key_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
