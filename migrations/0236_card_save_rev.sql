-- 存檔的版本（docs：CardSaveVersionCondition V0.3 §3）。
--
-- 每次寫入都換一個，寫入時可以拿來核對「這一格還是我看到的那一版」。新網站寫入時自己帶 rev；
-- 沒帶的（換版期間還在跑、或退回去的舊網站）由觸發器補一個新的，所以不論誰寫的都比對得出來。
-- 既有的列不回填：rev 是空的就以 't' 加上 updated_at 當版本，下次寫入時換成真的。
ALTER TABLE card_saves ADD COLUMN rev TEXT;

CREATE TRIGGER card_saves_rev_insert AFTER INSERT ON card_saves WHEN NEW.rev IS NULL
BEGIN
  UPDATE card_saves SET rev = lower(hex(randomblob(12))) WHERE member_id = NEW.member_id AND role_id = NEW.role_id AND key = NEW.key;
END;

-- 內容相同的寫入也算一次；觸發器自己只改 rev，不會再觸發這一條。
CREATE TRIGGER card_saves_rev_update AFTER UPDATE OF value ON card_saves WHEN NEW.rev IS OLD.rev
BEGIN
  UPDATE card_saves SET rev = lower(hex(randomblob(12))) WHERE member_id = NEW.member_id AND role_id = NEW.role_id AND key = NEW.key;
END;
