-- A verified catalog receipt can remove individually denied cards.
ALTER TABLE public_aggregate_proof ADD COLUMN excluded_card_ids TEXT NOT NULL DEFAULT '[]';

-- Keep Provider takedowns separate from a card's approval and the site's own
-- restrictions. A restore of one role cannot remove a hold on the other role.
ALTER TABLE cards ADD COLUMN provider_public_blocked INTEGER NOT NULL DEFAULT 0
  CHECK(provider_public_blocked IN (0,1));
ALTER TABLE cards ADD COLUMN provider_public_epoch INTEGER NOT NULL DEFAULT 0;

-- Historical notice receipts could omit restorations for already-unshared cards.
-- Only a verified receipt inserted after this migration can activate a hold.
ALTER TABLE card_moderation_receipts ADD COLUMN projects_discovery INTEGER NOT NULL DEFAULT 0
  CHECK(projects_discovery IN (0,1));

CREATE VIEW provider_blocked_cards AS
SELECT DISTINCT c.id AS card_id
FROM cards c JOIN card_moderation_receipts r ON r.card_id=c.id
 AND r.provider_role_id IN (c.source_role_id,c.approved_hosted_role_id)
WHERE r.provider_role_id IS NOT NULL AND r.action='provider_takedown' AND r.projects_discovery=1
AND NOT EXISTS (
  SELECT 1 FROM card_moderation_receipts newer
  WHERE newer.provider_role_id=r.provider_role_id AND newer.card_id=c.id
    AND newer.created_at>r.created_at
    AND newer.action IN ('provider_takedown','provider_restore')
);

CREATE TRIGGER provider_public_block_from_receipt
AFTER INSERT ON card_moderation_receipts
WHEN NEW.provider_role_id IS NOT NULL AND NEW.action IN ('provider_takedown','provider_restore')
BEGIN
  UPDATE card_moderation_receipts SET projects_discovery=1 WHERE event_key=NEW.event_key;
  UPDATE cards SET provider_public_blocked=EXISTS(SELECT 1 FROM provider_blocked_cards WHERE card_id=NEW.card_id),
    provider_public_epoch=provider_public_epoch+1
  WHERE id=NEW.card_id;
END;

CREATE TRIGGER provider_public_block_from_repin
AFTER UPDATE OF source_role_id,approved_hosted_role_id ON cards
WHEN OLD.source_role_id IS NOT NEW.source_role_id OR OLD.approved_hosted_role_id IS NOT NEW.approved_hosted_role_id
BEGIN
  UPDATE cards SET provider_public_blocked=EXISTS(SELECT 1 FROM provider_blocked_cards WHERE card_id=NEW.id)
  WHERE id=NEW.id;
END;

CREATE TRIGGER provider_public_block_from_registration
AFTER INSERT ON cards
WHEN EXISTS(SELECT 1 FROM provider_blocked_cards WHERE card_id=NEW.id)
BEGIN
  UPDATE cards SET provider_public_blocked=1 WHERE id=NEW.id;
END;

CREATE TRIGGER provider_public_block_invalidate
AFTER UPDATE OF provider_public_blocked ON cards
WHEN OLD.provider_public_blocked IS NOT NEW.provider_public_blocked
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
  INSERT INTO catalog_count_outbox(card_id) VALUES (NEW.id);
  INSERT INTO ops_metrics(metric,operation,outcome,value)
  VALUES('provider_takedown_projection','apply',IIF(NEW.provider_public_blocked=1,'blocked','cleared'),1)
  ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
END;
