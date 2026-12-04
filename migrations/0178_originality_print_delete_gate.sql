-- During the text's AFTER DELETE cascade the parent row is already gone.
-- Probe that primary key first so each fingerprint does not walk the gate graph.
-- A direct fingerprint delete with a live parent still checks both gate nodes.
DROP TRIGGER draft_transfer_hold_originality_prints_delete;
CREATE TRIGGER draft_transfer_hold_originality_prints_delete BEFORE DELETE ON originality_prints
WHEN EXISTS (
  SELECT 1 FROM originality_texts t
  WHERE t.id=OLD.text_id AND EXISTS (
    SELECT 1 FROM draft_transfer_gate_nodes
    WHERE node IN ('s:'||t.submission_id,'c:'||t.card_id)
  )
)
BEGIN
  SELECT RAISE(ABORT,'draft_transfer_held');
END;
