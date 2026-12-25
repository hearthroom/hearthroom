-- 聯機房間鎖定卡片版本與內容雜湊快照追蹤（任務 2026-12-25-mp-room-version，方案 A）
-- 主鍵使用房間服務另給的 room_id（不可拿來進房），不儲存房間邀請碼。
-- 快照本體存於獨立私有 R2 bucket（env.ROOM_SNAPSHOTS／hearthroom-room-snapshots）前綴 room-snapshots/<sha256>-<gen>.json，同內容雜湊跨房共用一份。

CREATE TABLE IF NOT EXISTS room_card_snapshots (
  snapshot_hash TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_referenced_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_room_card_snapshots_last_ref
  ON room_card_snapshots (last_referenced_at);

CREATE TABLE IF NOT EXISTS room_card_versions (
  room_id TEXT PRIMARY KEY,
  card_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  source_role_id TEXT NOT NULL,
  pinned_role_id TEXT NOT NULL,
  is_unlisted INTEGER NOT NULL DEFAULT 0,
  version_token TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL,
  extensions_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ended_at INTEGER
);

-- 最後一間用到該快照的房間結束後才刪 R2 物件（覆蓋索引，避免全表掃描）
CREATE INDEX IF NOT EXISTS idx_room_card_versions_snapshot_active
  ON room_card_versions (snapshot_hash, ended_at, expires_at);

-- 排程保底清理：僅掃描未標記結束且已到期的列
CREATE INDEX IF NOT EXISTS idx_room_card_versions_expires_active
  ON room_card_versions (ended_at, expires_at)
  WHERE ended_at IS NULL;

-- 依卡片查進行中房間，並讓定時巡查一次掃出有哪些卡片正在被玩（覆蓋索引，照索引順序分組，不排序）
CREATE INDEX IF NOT EXISTS idx_room_card_versions_card_active
  ON room_card_versions (provider, source_role_id, version_token, ended_at, expires_at, created_at, room_id)
  WHERE ended_at IS NULL;
