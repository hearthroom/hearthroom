-- 停止發放修訂表以外的一般舊成就（owner 2026-12-02）：慧眼系列、評分、初次見面、存檔點、自我介紹、老朋友、精選作者、
-- 邀請階梯、開站與內測元老。清空 metric／threshold，每小時掃描與本人徽章頁不再發；邀請階梯由 src/badge-stats.ts 另外停發。
-- 已拿到的獲獎紀錄保留（顯示「已停止發放」，見 shared/community-badges.ts 的 RETIRED_BADGES），已領的積分不動。
UPDATE community_badge_definitions SET metric=NULL,threshold=NULL
 WHERE key IN ('player_scout_1','player_scout_5','player_scout_20','player_rater_10','player_rater_50','player_first_play','player_saver',
  'member_profile','member_anniversary','creator_featured','invite_3','invite_10','invite_30','invite_100','invite_paid_10','opening_veteran','beta_veteran');
UPDATE public_catalog_clock SET revision=lower(hex(randomblob(16))) WHERE id=1;
