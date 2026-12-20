-- 禁止更新只在 [content_until, content_resume_at) 生效，舊報名制賽事預設在計分結束時解鎖。
ALTER TABLE card_events ADD COLUMN content_resume_at INTEGER;
UPDATE card_events SET content_resume_at=(SELECT MAX(release_at) FROM card_event_groups WHERE event_id=card_events.id)+score_days*86400000
  WHERE entry_mode='signup';
ALTER TABLE card_event_entries ADD COLUMN update_credits INTEGER NOT NULL DEFAULT 0 CHECK(update_credits >= 0);
-- 已驗證的舊報名卡也沿用全站卡號，不要求先送審或公開。
INSERT INTO card_numbers(provider,source_role_id)
  SELECT DISTINCT e.provider,e.source_role_id FROM card_event_entries e
  WHERE e.state<>'withdrawn' AND NOT EXISTS (
    SELECT 1 FROM card_numbers n WHERE n.provider=e.provider AND n.source_role_id=e.source_role_id
  );
ALTER TABLE card_event_entries ADD COLUMN signup_preview TEXT;
ALTER TABLE card_event_entries ADD COLUMN auto_status TEXT;
ALTER TABLE card_event_entries ADD COLUMN device_hash TEXT;
ALTER TABLE card_event_entries ADD COLUMN auto_consent TEXT;
ALTER TABLE card_event_entries ADD COLUMN auto_version TEXT;
CREATE INDEX card_event_pending_review ON card_event_entries(event_id,entered_at) WHERE auto_status='ready' AND state='entered';
CREATE TRIGGER card_event_auto_result AFTER UPDATE OF state ON hosting_seal_jobs
WHEN OLD.state='queued' AND NEW.state<>'queued' BEGIN
  UPDATE card_event_entries SET auto_status=iif(NEW.state='done','done','failed')
  WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND state='entered' AND auto_version=NEW.version_id;
END;

-- 聖誕活動改為主動報名。沿用 UTC+8 的 04:00 換日，12/20 開放，12/25 04:00 截止，08:00 放出並禁止更新，12/31 04:00 恢復更新。
-- 原本按時間窗列出的普通卡沒有報名紀錄，不替作者報名。
UPDATE card_events SET entry_mode='signup', signup_from=1797710400000, signup_until=1798142400000,
  content_until=1798156800000, content_resume_at=1798660800000, window_from=NULL, window_until=NULL, per_author=1,
  revision=revision+1, updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
WHERE id='xmas-2026' AND entry_mode='window';
INSERT INTO card_event_groups(event_id,no,release_at) VALUES ('xmas-2026',1,1798156800000);

-- 預先核准的版本逐張向供應商確認發布，同一批全部處理過才一起上榜。
CREATE TABLE card_event_release_queue (
  card_id INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL UNIQUE REFERENCES work_publication_permits(version_id) ON DELETE CASCADE,
  release_at INTEGER NOT NULL,
  started_at INTEGER
);
CREATE INDEX card_event_release_due ON card_event_release_queue(release_at);
CREATE TRIGGER card_event_release_cancel AFTER UPDATE OF state ON work_publication_permits
WHEN NEW.state IN ('cancelled','conflict') BEGIN
  DELETE FROM card_event_release_queue WHERE version_id=NEW.version_id;
END;

-- 成功建立審核單的同一批寫入才扣一次。草稿、封存失敗及同一版本重試都不扣。
CREATE TRIGGER card_event_consume_update AFTER UPDATE OF submission_id ON hosting_versions
WHEN OLD.submission_id IS NULL AND NEW.submission_id IS NOT NULL BEGIN
  UPDATE card_event_entries SET signup_preview = NULL
    WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND state='entered' AND signup_preview IS NOT NULL;
  UPDATE card_event_entries SET update_credits = update_credits - 1
    WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND state='entered'
    AND event_id IN (SELECT id FROM card_events WHERE state IN ('open','settled')
      AND content_until<=NEW.created_at AND content_resume_at>NEW.created_at) AND auto_version IS NOT NEW.version_id;
END;
