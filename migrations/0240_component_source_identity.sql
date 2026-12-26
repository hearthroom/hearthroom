-- 組件來源的封鎖以 GitHub 倉庫的固定編號比對。
-- 名字 → 固定編號：每次向 GitHub 讀到就記下。同一個名字可能先後屬於不同倉庫，所以編號也在主鍵裡。
CREATE TABLE game_source_identities (
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  repo_id INTEGER NOT NULL,
  PRIMARY KEY (owner, repo, repo_id)
) WITHOUT ROWID;

-- 封整個來源時記下它的固定編號；當時查不到就留空，只按名字擋。
ALTER TABLE game_relay_blocks ADD COLUMN repo_id INTEGER;
CREATE INDEX game_relay_blocks_repo_id ON game_relay_blocks(repo_id) WHERE repo_id IS NOT NULL;
CREATE INDEX game_relay_blocks_commit ON game_relay_blocks(commit_sha) WHERE commit_sha<>'';
