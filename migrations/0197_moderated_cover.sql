ALTER TABLE card_numbers ADD COLUMN cover_removed_at INTEGER;
ALTER TABLE card_numbers ADD COLUMN cover_last_removal_at INTEGER;
ALTER TABLE card_numbers ADD COLUMN cover_removed_url TEXT;

-- Recompute only when the approved version changes. An approval correction
-- can restore an older revision, so retain the removal fence after replacement.
CREATE TRIGGER moderated_cover_replacement AFTER UPDATE OF approved_version_id ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
  UPDATE card_numbers SET cover_removed_at=IIF(NULLIF(NEW.background_url,'') IS NOT NULL
    AND NEW.background_url IS NOT cover_removed_url AND EXISTS (
      SELECT 1 FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id
      WHERE v.version_id=NEW.approved_version_id AND s.card_id=NEW.id AND s.status='approved'
        AND s.submitted_at>=card_numbers.cover_last_removal_at AND s.reopen_of IS NULL AND s.flip_of IS NULL
    ) ,NULL,cover_last_removal_at)
  WHERE num=NEW.id AND cover_last_removal_at IS NOT NULL;
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
