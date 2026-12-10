-- 停止發放關注作者、收藏卡片兩組（owner 2026-12-01）：零成本、沒有上限，刷不出差距。清空 metric／threshold，
-- 每小時掃描與本人徽章頁就不會再發；已拿到的獲獎紀錄保留（顯示「已停止發放」，見 shared/community-badges.ts 的 RETIRED_BADGES）。
UPDATE community_badge_definitions SET metric=NULL,threshold=NULL
 WHERE key IN ('player_follows_5','player_follows_20','player_follows_50','player_favorites_10','player_favorites_50','player_favorites_100');
UPDATE public_catalog_clock SET revision=lower(hex(randomblob(16))) WHERE id=1;
