-- 裝扮擁有：community_cosmetic_grants 是 Harbor 通行證道具的鏡像（同步時寫入、退款收回時刪除）；
-- member_cosmetics 是綺夢社自己發的（聖誕精選榜），同步永遠不碰。擁有＝兩張表的聯集。
CREATE TABLE community_cosmetic_grants (
 member_id TEXT NOT NULL REFERENCES members(id), item_key TEXT NOT NULL, granted_at INTEGER NOT NULL,
 PRIMARY KEY(member_id,item_key)
);
CREATE TABLE member_cosmetics (
 member_id TEXT NOT NULL REFERENCES members(id), item_key TEXT NOT NULL, source TEXT NOT NULL, granted_at INTEGER NOT NULL,
 PRIMARY KEY(member_id,item_key)
);
-- 第一次拿到通行證裝扮時自動公開外觀，只做一次；之後玩家關掉就不再打開。
ALTER TABLE community_appearance_preferences ADD COLUMN pass_public_applied INTEGER NOT NULL DEFAULT 0;
-- Discord 頭像與裝飾只在玩家自己存過「公開」時才公開；自動公開不算同意（owner 12/07）。既有公開的人保留原狀。
ALTER TABLE community_appearance_preferences ADD COLUMN public_discord INTEGER NOT NULL DEFAULT 0;
-- 停用帳號（legacy_account_fence）的寫入觸發會 RAISE(ABORT)，略過它們，否則整個 migration 中止（同 0103）。
UPDATE community_appearance_preferences SET public_discord=1 WHERE public_enabled=1 AND member_id NOT IN (SELECT member_id FROM legacy_account_fence WHERE member_id IS NOT NULL);
-- 公開外觀快取跟著擁有變動失效（同 0032）。
CREATE TRIGGER snapshot_community_cosmetic_grants_insert AFTER INSERT ON community_cosmetic_grants BEGIN
 UPDATE members SET public_cache_revision=lower(hex(randomblob(16))) WHERE id=NEW.member_id;
END;
CREATE TRIGGER snapshot_community_cosmetic_grants_delete AFTER DELETE ON community_cosmetic_grants BEGIN
 UPDATE members SET public_cache_revision=lower(hex(randomblob(16))) WHERE id=OLD.member_id;
END;
CREATE TRIGGER snapshot_member_cosmetics_insert AFTER INSERT ON member_cosmetics BEGIN
 UPDATE members SET public_cache_revision=lower(hex(randomblob(16))) WHERE id=NEW.member_id;
END;
CREATE TRIGGER snapshot_member_cosmetics_delete AFTER DELETE ON member_cosmetics BEGIN
 UPDATE members SET public_cache_revision=lower(hex(randomblob(16))) WHERE id=OLD.member_id;
END;
