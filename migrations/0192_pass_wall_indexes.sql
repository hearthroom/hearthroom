-- 通行證頁的聖誕之星牆（擁有高級 Lv10 那件的人）與最近解鎖（最新的鏡像道具）：兩個讀取都只走索引前幾列，
-- 不掃整張鏡像表。結果另外在 KV／邊緣快取 10 分鐘。
CREATE INDEX idx_cosmetic_grants_item ON community_cosmetic_grants(item_key, granted_at);
CREATE INDEX idx_cosmetic_grants_recent ON community_cosmetic_grants(granted_at);
