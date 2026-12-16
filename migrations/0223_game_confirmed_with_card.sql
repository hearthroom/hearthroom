-- A game submission is part of the card submission. When any review path approves the
-- submission, the pending game declaration on its version is accepted with it. A reviewer
-- who approves the card without the game marks the declaration denied in the same batch,
-- before the submission status changes. Only pending rows change here.
CREATE TRIGGER confirm_game_with_card_approval AFTER UPDATE OF status ON review_submissions
WHEN NEW.status='approved' AND OLD.status IS NOT 'approved' BEGIN
  UPDATE card_game_reviews SET status='confirmed', generation=lower(hex(randomblob(16)))
  WHERE status='pending' AND version_id IN (SELECT version_id FROM hosting_versions WHERE submission_id=NEW.id);
END;
