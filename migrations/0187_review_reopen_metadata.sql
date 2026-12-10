-- Pending reviewer edits are scoped to the re-review submission.
ALTER TABLE review_submissions ADD COLUMN reopen_metadata TEXT;

CREATE TRIGGER review_reopen_clear_metadata AFTER UPDATE OF status ON review_submissions
WHEN OLD.status='pending' AND NEW.status<>'pending' AND NEW.reopen_metadata IS NOT NULL
BEGIN
  UPDATE review_submissions SET reopen_metadata=NULL WHERE id=NEW.id;
END;
