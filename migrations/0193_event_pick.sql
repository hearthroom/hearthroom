-- 活動精選（聖誕精選）：一個活動結算一次、只有一列；前 10 名的積分走榜單獎池，付款鍵就是 id，重跑與重試都只入帳一次。
-- 徽章與裝扮從這張表推出（community_awards、member_cosmetics，INSERT OR IGNORE），結算時沒有社群帳號的作者之後連結了再補。
CREATE TABLE event_pick_settlements (
 event TEXT PRIMARY KEY,
 settled_at INTEGER NOT NULL,
 receipt TEXT NOT NULL,
 snapshot TEXT NOT NULL CHECK(json_valid(snapshot))
);
CREATE TABLE event_pick_awards (
 id TEXT PRIMARY KEY,
 event TEXT NOT NULL REFERENCES event_pick_settlements(event),
 card_id INTEGER NOT NULL,
 rank INTEGER NOT NULL CHECK(rank BETWEEN 1 AND 10),
 member_id TEXT,
 account_no INTEGER NOT NULL,
 amount INTEGER NOT NULL CHECK(amount>0),
 awarded_at INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid')),
 attempts INTEGER NOT NULL DEFAULT 0,
 attempted_at INTEGER,
 paid_at INTEGER,
 UNIQUE(event,rank),
 UNIQUE(event,card_id)
);
CREATE INDEX event_pick_awards_payable ON event_pick_awards(attempted_at,id) WHERE status='pending';
