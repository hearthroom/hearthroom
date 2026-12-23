-- 同一局一次只在一個視窗玩（D-20261223-04）：這段對話現在由哪個視窗、第幾號在玩。號碼由 Harbor 發，只會變大。
-- window 是 NULL 時誰都不能寫，要重新接手（資料庫還原後的狀態）。seqs 是這個視窗每個存檔 key 收到第幾筆，換視窗就清空。
CREATE TABLE play_windows (
  member_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  save_key TEXT NOT NULL,
  window TEXT,
  number INTEGER NOT NULL,
  seqs TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (member_id, conversation_id)
);
