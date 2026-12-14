CREATE TABLE game_component_sources (
  name TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  delisted_at INTEGER,
  generation TEXT NOT NULL,
  UNIQUE(owner,repo)
);

CREATE TABLE game_component_versions (
  review_id TEXT PRIMARY KEY,
  source_name TEXT NOT NULL REFERENCES game_component_sources(name),
  component_id TEXT NOT NULL,
  version TEXT NOT NULL,
  version_order TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  manifest_sha TEXT NOT NULL,
  directory TEXT NOT NULL,
  kind TEXT NOT NULL,
  engine TEXT NOT NULL,
  rating TEXT NOT NULL,
  manifest TEXT NOT NULL,
  media TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','denied','delisted')),
  generation TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(component_id,version)
);
CREATE INDEX game_component_pending ON game_component_versions(created_at,review_id) WHERE status='pending';
CREATE INDEX game_component_listed ON game_component_versions(component_id,version_order DESC) WHERE status='approved';
CREATE INDEX game_component_source_versions ON game_component_versions(source_name,created_at DESC);
