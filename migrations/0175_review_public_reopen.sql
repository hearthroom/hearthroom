-- 舊同步卡以公開指紋綁定重審單；新版本上架或同步換指紋後，舊單與公開副本一起作廢。
CREATE TRIGGER review_public_reopen_stale AFTER UPDATE OF approved_version_id, reviewed_hash ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id OR NEW.reviewed_hash IS NOT OLD.reviewed_hash
BEGIN
 UPDATE review_submissions SET status='superseded',claimed_by=NULL,claimed_at=NULL,claim_generation='',decided_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE card_id=NEW.id AND status='pending' AND reopen_of='public-card';
 DELETE FROM review_snapshots WHERE submission_id IN (
  SELECT id FROM review_submissions WHERE card_id=NEW.id AND status='superseded' AND reopen_of='public-card'
 );
END;

-- 領取後分級可上調。定案寫入當下再驗齡，包含持有非逾時領取的改判單。
CREATE TRIGGER review_stamp_adult_age_guard BEFORE INSERT ON review_stamps
WHEN NEW.claim_generation<>'' AND NEW.member_id<>'system:ai-fast-track'
 AND EXISTS(SELECT 1 FROM review_submissions s WHERE s.id=NEW.submission_id AND s.rating='R')
 AND NOT EXISTS(SELECT 1 FROM members m WHERE m.id=NEW.member_id AND m.age_verified_at IS NOT NULL)
BEGIN
 SELECT RAISE(ABORT,'age_verification_required');
END;
