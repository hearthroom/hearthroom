-- 外觀六欄（裝扮設計 §7）：新增頭像、橫幅、稱號牌、網站主題四欄，值是裝扮目錄鍵或 'none'。
-- frame、name_style 原本就沒有 CHECK，改由伺服器照目錄驗證（贊助舊值 hearth／ember／aurora／glow 本身就是目錄鍵）。
ALTER TABLE community_appearance_preferences ADD COLUMN avatar TEXT NOT NULL DEFAULT 'none';
ALTER TABLE community_appearance_preferences ADD COLUMN banner TEXT NOT NULL DEFAULT 'none';
ALTER TABLE community_appearance_preferences ADD COLUMN tag TEXT NOT NULL DEFAULT 'none';
ALTER TABLE community_appearance_preferences ADD COLUMN theme TEXT NOT NULL DEFAULT 'none';
