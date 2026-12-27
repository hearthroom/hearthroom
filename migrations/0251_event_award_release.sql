-- 活動發獎：結算只產生名單，核對與放行之後才寫名次、裝扮與應發，再由排程付款。
-- 舊的結算表從沒寫過資料；真的有列就中止，不刪任何發獎紀錄。
CREATE TABLE event_award_migration_guard (n INTEGER NOT NULL CHECK(n = 0));
INSERT INTO event_award_migration_guard(n)
  SELECT (SELECT COUNT(*) FROM event_pick_settlements) + (SELECT COUNT(*) FROM event_pick_awards);
DROP TABLE event_award_migration_guard;
DROP TABLE event_pick_awards;
DROP TABLE event_pick_settlements;

-- 預計公布日期，活動頁照這個值顯示。只有要核對名單的活動才有。
ALTER TABLE card_events ADD COLUMN results_expected_at INTEGER;
-- 2027-01-12 00:00 UTC+8
UPDATE card_events SET results_expected_at = 1799683200000 WHERE id = 'xmas-2026';

-- 每一版成績快照：重算新增一版，舊版不改。
CREATE TABLE event_award_lists (
  event TEXT NOT NULL REFERENCES card_events(id),
  revision INTEGER NOT NULL CHECK(revision > 0),
  snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
  created_at INTEGER NOT NULL,
  created_by TEXT,
  reason TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(event, revision)
) WITHOUT ROWID;
CREATE TRIGGER event_award_lists_frozen BEFORE UPDATE ON event_award_lists
BEGIN SELECT RAISE(ABORT, 'event_award_list_frozen'); END;

-- 剔除與恢復：一列一個動作。確認的人不能是提出的人。卡目前的狀態看最後一筆已確認的動作。
CREATE TABLE event_award_marks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL REFERENCES card_events(id),
  card_id INTEGER NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('exclude','restore')),
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 300),
  proposed_by TEXT NOT NULL,
  proposed_at INTEGER NOT NULL,
  confirmed_by TEXT,
  confirmed_at INTEGER,
  cancelled_by TEXT,
  cancelled_at INTEGER,
  appeal_until INTEGER,
  appeal_opened_at INTEGER,
  appeal_resolved_at INTEGER,
  CHECK(confirmed_by IS NULL OR confirmed_by <> proposed_by),
  CHECK((confirmed_by IS NULL) = (confirmed_at IS NULL)),
  CHECK((cancelled_by IS NULL) = (cancelled_at IS NULL)),
  CHECK(confirmed_at IS NULL OR cancelled_at IS NULL),
  CHECK(appeal_until IS NULL OR (action = 'exclude' AND confirmed_at IS NOT NULL)),
  CHECK(appeal_opened_at IS NULL OR appeal_until IS NOT NULL),
  CHECK(appeal_resolved_at IS NULL OR appeal_opened_at IS NOT NULL)
);
CREATE INDEX event_award_marks_card ON event_award_marks(event, card_id, id);
CREATE UNIQUE INDEX event_award_marks_pending ON event_award_marks(event, card_id)
  WHERE confirmed_at IS NULL AND cancelled_at IS NULL;

-- 核對完成：針對某一版、當時已確認的動作數與名單摘要。standings 是那時的名次，用來列出之後的變動。
CREATE TABLE event_award_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL REFERENCES card_events(id),
  revision INTEGER NOT NULL,
  marks INTEGER NOT NULL,
  digest TEXT NOT NULL,
  standings TEXT NOT NULL CHECK(json_valid(standings)),
  reviewed_by TEXT NOT NULL,
  reviewed_at INTEGER NOT NULL
);
CREATE INDEX event_award_reviews_event ON event_award_reviews(event, id);

-- 一個活動只放行一次。receipt 是那次放行自己的收據，同一批後面的寫入都要對得上。
CREATE TABLE event_award_releases (
  event TEXT PRIMARY KEY REFERENCES card_events(id),
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  receipt TEXT NOT NULL,
  released_by TEXT NOT NULL,
  released_at INTEGER NOT NULL
) WITHOUT ROWID;

-- 公開名次；徽章與裝扮從這裡推出，之後才連結社群帳號的作者也補得到。
CREATE TABLE event_pick_awards (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL REFERENCES event_award_releases(event),
  card_id INTEGER NOT NULL,
  rank INTEGER NOT NULL CHECK(rank BETWEEN 1 AND 10),
  member_id TEXT,
  account_no INTEGER NOT NULL,
  awarded_at INTEGER NOT NULL,
  UNIQUE(event, rank),
  UNIQUE(event, card_id)
);

-- 每一筆應發，id 就是付款編號：重試只會入帳一次。manual 不自動重試。
CREATE TABLE event_payouts (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL REFERENCES event_award_releases(event),
  card_id INTEGER NOT NULL,
  account_no INTEGER NOT NULL,
  prize TEXT NOT NULL CHECK(prize IN ('rank','entry')),
  part INTEGER NOT NULL CHECK(part > 0),
  parts INTEGER NOT NULL CHECK(parts >= part),
  amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 1000000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','manual')),
  reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  attempted_at INTEGER,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  UNIQUE(event, card_id, prize, part),
  CHECK((status = 'paid') = (paid_at IS NOT NULL))
);
CREATE INDEX event_payouts_payable ON event_payouts(attempted_at, id) WHERE status = 'pending';
CREATE INDEX event_payouts_manual ON event_payouts(event) WHERE status = 'manual';
