-- 介紹頁卡牆的人工排除（2026-12-11 landing-page）：審核員可把單張卡排除在介紹頁之外。
-- 只影響介紹頁；榜單、卡片頁照舊。每次讀取都重判這張表，所以排除不必清每日名單。
CREATE TABLE landing_exclusions (
 card_id INTEGER PRIMARY KEY,
 excluded_by TEXT NOT NULL,
 excluded_at INTEGER NOT NULL
);
