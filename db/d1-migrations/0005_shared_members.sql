-- A member lives in one home clan (members.clan_id) and can also appear in
-- other clans, so one record serves every clan and an edit shows in all of them.
-- clan_relation is per clan: a wife who married in here is lineage in her birth clan.
CREATE TABLE member_clans (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  clan_id TEXT NOT NULL REFERENCES clans(id) ON DELETE CASCADE,
  clan_relation TEXT NOT NULL CHECK (clan_relation IN ('lineage', 'marriage')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (member_id, clan_id)
);
CREATE INDEX member_clans_clan_id_idx ON member_clans(clan_id);
