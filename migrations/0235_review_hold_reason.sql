-- 冷凍理由（選填，D-20261222-26）：審核員看得到為什麼冷凍。解凍不再限冷凍人與管理員，規則見 src/review.ts unhold。
ALTER TABLE review_holds ADD COLUMN reason TEXT NOT NULL DEFAULT '';
