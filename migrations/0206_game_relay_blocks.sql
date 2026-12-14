CREATE TABLE game_relay_blocks (
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  commit_sha TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner, repo, commit_sha)
) WITHOUT ROWID;

CREATE TABLE game_relay_block_revisions (
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  generation TEXT NOT NULL,
  PRIMARY KEY(owner,repo,commit_sha)
) WITHOUT ROWID;
