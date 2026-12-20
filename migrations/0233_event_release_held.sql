-- 待放出的報名卡記在卡片同一列（cards.event_release_held），公開榜單與發布時間擷取只比對這一欄，
-- 不再對每張候選卡查一次 card_event_release_queue。旗標跟著佇列列：寫入佇列設 1，移出佇列
-- （放出、換卡、退出作廢許可、外鍵串聯刪除）清回 0。佇列以 card_id 為主鍵，一張卡最多一列；
-- INSERT OR REPLACE 換掉的仍是同一張卡，INSERT 觸發器會再設 1。值沒變就不寫。
ALTER TABLE cards ADD COLUMN event_release_held INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER card_event_release_held_insert AFTER INSERT ON card_event_release_queue
BEGIN
  UPDATE cards SET event_release_held = 1 WHERE id = NEW.card_id AND event_release_held = 0;
END;

CREATE TRIGGER card_event_release_held_delete AFTER DELETE ON card_event_release_queue
BEGIN
  UPDATE cards SET event_release_held = 0 WHERE id = OLD.card_id AND event_release_held = 1;
END;
