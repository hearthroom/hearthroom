-- 測試分組與功能開關（任務 2026-12-14-game-zone-frontend，test-group-design.md）。
-- 功能可以「全站關／只對某分組開／全開」；成員只存站內成員 id（由帳號編號對上），不存信箱或其他身分資料。
-- 加減成員與改開關都由 scripts/test-group.mjs 做，同一批寫入稽核（audit_log 主題 test_group、feature_gate）。

CREATE TABLE test_groups (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 2 AND 40 AND id GLOB '[a-z]*' AND id NOT GLOB '*[^a-z0-9-]*'),
  title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE test_group_members (
  group_id TEXT NOT NULL REFERENCES test_groups(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  added_at INTEGER NOT NULL,
  PRIMARY KEY(group_id, member_id)
) WITHOUT ROWID;

CREATE TABLE feature_gates (
  feature TEXT PRIMARY KEY CHECK(feature IN ('games')),
  mode TEXT NOT NULL CHECK(mode IN ('off','group','on')),
  group_id TEXT REFERENCES test_groups(id),
  updated_at INTEGER NOT NULL,
  CHECK((mode = 'group') = (group_id IS NOT NULL))
) WITHOUT ROWID;

-- 遊戲專區一上就是「只對 game-preview 開」，分組是空的：在有人被加進去之前，對所有人都等於關。
INSERT INTO test_groups(id, title, created_at) VALUES ('game-preview', '遊戲專區預覽', 1797264000000);
INSERT INTO feature_gates(feature, mode, group_id, updated_at) VALUES ('games', 'group', 'game-preview', 1797264000000);
