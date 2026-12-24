-- Approving a card accepts the pending game submission on its version (0227). An author who
-- cannot see the game zone must not get a game that way, so drop the pending submission first
-- unless the live version already is a game. Same rule as maySubmitGame in src/game-cards.ts.
-- BEFORE matters: the AFTER triggers move approved_version_id, and is_game follows it.
CREATE TRIGGER drop_ungated_game_before_approval BEFORE UPDATE OF status ON review_submissions
WHEN NEW.status='approved' AND OLD.status IS NOT 'approved' BEGIN
  UPDATE card_game_reviews SET status='none', generation=lower(hex(randomblob(16)))
  WHERE status='pending'
    AND version_id IN (SELECT version_id FROM hosting_versions WHERE submission_id=NEW.id)
    AND NOT EXISTS(SELECT 1 FROM hosting_versions v WHERE v.submission_id=NEW.id AND (
      EXISTS(SELECT 1 FROM feature_gates f WHERE f.feature='games' AND (f.mode='on' OR (f.mode='group' AND EXISTS(
        SELECT 1 FROM test_group_members t WHERE t.group_id=f.group_id AND t.member_id=v.member_id))))
      OR EXISTS(SELECT 1 FROM cards c WHERE c.id=v.card_id AND c.is_game=1)));
END;
