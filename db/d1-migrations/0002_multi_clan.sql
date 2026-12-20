-- Multiple clans, password-only accounts, and per-account clan access.
-- Every existing record moves into one default clan that keeps today's data.

CREATE TABLE clans (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE CHECK (trim(name) <> ''),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO clans (id, name, created_at)
VALUES ('00000000-0000-4000-8000-000000000001', 'Default clan', '2000-01-01 00:00:00');

-- SQLite cannot add a NOT NULL column with a REFERENCES clause, so clan
-- deletion removes clan rows explicitly in one batch instead of cascading.
ALTER TABLE members ADD COLUMN clan_id TEXT NOT NULL
  DEFAULT '00000000-0000-4000-8000-000000000001';
ALTER TABLE events ADD COLUMN clan_id TEXT NOT NULL
  DEFAULT '00000000-0000-4000-8000-000000000001';
CREATE INDEX members_clan_id_idx ON members(clan_id);
CREATE INDEX events_clan_id_idx ON events(clan_id);

-- One current clan head per clan instead of one overall.
DROP INDEX members_one_current_clan_head_idx;
CREATE UNIQUE INDEX members_one_current_clan_head_idx
ON members (clan_id)
WHERE is_clan_head;

-- Location names become unique per clan. Rebuilding the table may null
-- events.location_id through ON DELETE SET NULL, so keep the links and restore them.
CREATE TABLE event_location_backup (
  event_id TEXT PRIMARY KEY NOT NULL,
  location_id TEXT NOT NULL
);
INSERT INTO event_location_backup (event_id, location_id)
SELECT id, location_id FROM events WHERE location_id IS NOT NULL;

CREATE TABLE clan_locations_next (
  id TEXT PRIMARY KEY NOT NULL,
  clan_id TEXT NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001',
  name TEXT NOT NULL CHECK (trim(name) <> ''),
  address TEXT NOT NULL DEFAULT '',
  google_map_url TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (clan_id, name)
);
INSERT INTO clan_locations_next (
  id, clan_id, name, address, google_map_url, created_at, updated_at
)
SELECT
  id, '00000000-0000-4000-8000-000000000001', name, address, google_map_url,
  created_at, updated_at
FROM clan_locations;
DROP TABLE clan_locations;
ALTER TABLE clan_locations_next RENAME TO clan_locations;

UPDATE events
SET location_id = (
  SELECT backup.location_id
  FROM event_location_backup AS backup
  WHERE backup.event_id = events.id
)
WHERE id IN (SELECT event_id FROM event_location_backup);
DROP TABLE event_location_backup;

-- Password-only accounts. password_lookup is an HMAC of the password keyed by
-- the root session secret, so a password identifies exactly one account.
CREATE TABLE accounts (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (trim(name) <> ''),
  password_lookup TEXT NOT NULL UNIQUE,
  session_version INTEGER NOT NULL DEFAULT 1 CHECK (session_version > 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE account_clans (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  clan_id TEXT NOT NULL REFERENCES clans(id) ON DELETE CASCADE,
  PRIMARY KEY (account_id, clan_id)
);
CREATE INDEX account_clans_clan_id_idx ON account_clans(clan_id);
