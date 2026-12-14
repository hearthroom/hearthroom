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
