-- 卡片賽事／活動（任務 card-events step 1）：功能開關加上 events、建賽事表，並寫入聖誕屆次。
-- feature_gates 的 CHECK 只允許 games，SQLite 改不了約束，所以重建；原有列原樣複製（線上模式可能已被改過）。
-- 此表沒有索引、觸發器，也沒有別的表以外鍵指向它。

CREATE TABLE feature_gates_new (
  feature TEXT PRIMARY KEY CHECK(feature IN ('games','events')),
  mode TEXT NOT NULL CHECK(mode IN ('off','group','on')),
  group_id TEXT REFERENCES test_groups(id),
  updated_at INTEGER NOT NULL,
  CHECK((mode = 'group') = (group_id IS NOT NULL))
) WITHOUT ROWID;
INSERT INTO feature_gates_new(feature, mode, group_id, updated_at) SELECT feature, mode, group_id, updated_at FROM feature_gates;
DROP TABLE feature_gates;
ALTER TABLE feature_gates_new RENAME TO feature_gates;

-- 分組是空的：有人被加進去之前，對所有人都等於關。
INSERT INTO test_groups(id, title, created_at) VALUES ('events-preview', '卡片賽事預覽', 1797465600000);
INSERT INTO feature_gates(feature, mode, group_id, updated_at) VALUES ('events', 'group', 'events-preview', 1797465600000);

CREATE TABLE card_events (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 2 AND 40 AND id NOT GLOB '*[^a-z0-9-]*'),
  kind TEXT NOT NULL CHECK(kind IN ('contest','activity')),
  entry_mode TEXT NOT NULL CHECK(entry_mode IN ('signup','window')),
  state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','open','cancelled','settled')),
  rehearsal INTEGER NOT NULL DEFAULT 1 CHECK(rehearsal IN (0,1)),
  title TEXT NOT NULL CHECK(json_valid(title)),
  intro TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(intro)),
  banner_key TEXT,
  signup_from INTEGER, signup_until INTEGER, content_until INTEGER,
  window_from INTEGER, window_until INTEGER,
  per_author INTEGER NOT NULL DEFAULT 1 CHECK(per_author BETWEEN 1 AND 20),
  score_days INTEGER NOT NULL DEFAULT 28 CHECK(score_days BETWEEN 1 AND 30),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE card_event_groups (
  event_id TEXT NOT NULL REFERENCES card_events(id), no INTEGER NOT NULL CHECK(no BETWEEN 1 AND 20),
  release_at INTEGER NOT NULL, PRIMARY KEY(event_id, no)
) WITHOUT ROWID;
CREATE TABLE card_event_entries (
  event_id TEXT NOT NULL REFERENCES card_events(id), provider TEXT NOT NULL, source_role_id TEXT NOT NULL,
  member_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('entered','withdrawn','removed')),
  group_no INTEGER, entered_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY(event_id, provider, source_role_id)
) WITHOUT ROWID;
-- 一張卡同一時間只能參加一屆
CREATE UNIQUE INDEX card_event_one_active ON card_event_entries(provider, source_role_id) WHERE state='entered';
CREATE INDEX card_event_by_member ON card_event_entries(member_id, event_id, state);
-- 每分鐘收掉已取消屆次的報名：兩個部分索引讓沒事可做的那一輪只讀索引
CREATE INDEX card_event_cancelled ON card_events(id) WHERE state='cancelled';
CREATE INDEX card_event_entered ON card_event_entries(event_id, updated_at) WHERE state='entered';

-- 聖誕屆次：時間窗與 XMAS_2026.pick.publish 相同（2026-12-20T04:00+08:00 至 2026-12-31T04:00+08:00）。
INSERT INTO card_events(id, kind, entry_mode, state, rehearsal, title, window_from, window_until, score_days, created_at, updated_at)
VALUES ('xmas-2026', 'activity', 'window', 'open', 0, '{"zh-Hant":"聖誕活動","zh-Hans":"圣诞活动","en":"Christmas event","ja":"クリスマスイベント","ko":"크리스마스 이벤트"}', 1797710400000, 1798660800000, 7, 1797465600000, 1797465600000);
