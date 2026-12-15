-- Phase one allowed a member to register the alias now reserved for the platform.
-- Keep its history in place while removing its claims on public component IDs and GitHub repository keys.
PRAGMA defer_foreign_keys=ON;
UPDATE game_component_versions SET source_name='legacy:community',component_id='legacy:'||component_id WHERE source_name='community';
UPDATE game_component_sources SET name='legacy:community',owner='legacy:'||owner WHERE name='community';

CREATE TABLE member_game_component_sources (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  contact TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (member_id,owner,repo),
  UNIQUE (member_id,name)
) WITHOUT ROWID;

CREATE TABLE game_source_previews (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  hour INTEGER NOT NULL,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  PRIMARY KEY (member_id,hour,owner,repo)
) WITHOUT ROWID;
CREATE INDEX game_source_previews_by_hour ON game_source_previews(hour);

CREATE TABLE game_platform_source_metadata (
  name TEXT PRIMARY KEY CHECK(name IN ('official','community')),
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  title TEXT NOT NULL,
  contact TEXT NOT NULL,
  readmes TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE game_component_reports (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  component_id TEXT NOT NULL,
  component_version TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('rating','malicious','copyright','other')),
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(member_id, source, component_id)
) WITHOUT ROWID;
CREATE INDEX game_component_reports_recent ON game_component_reports(created_at DESC,source,component_id,member_id);
