CREATE TABLE permanent_card_removals (
  provider TEXT NOT NULL,
  source_role_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  removed INTEGER NOT NULL CHECK (removed IN (0, 1)),
  synced_at INTEGER NOT NULL,
  PRIMARY KEY (provider, source_role_id)
);

-- Keep normal moderation intact. The permanent fence overrides its card projection.
CREATE TRIGGER permanent_removal_public_insert AFTER INSERT ON cards
WHEN NEW.public_blocked = 0 AND EXISTS (
  SELECT 1 FROM permanent_card_removals p WHERE p.provider = NEW.provider
    AND p.source_role_id = NEW.source_role_id AND p.removed = 1
)
BEGIN
  UPDATE cards SET public_blocked = 1 WHERE id = NEW.id;
END;

CREATE TRIGGER permanent_removal_public_update AFTER UPDATE OF public_blocked ON cards
WHEN NEW.public_blocked = 0 AND EXISTS (
  SELECT 1 FROM permanent_card_removals p WHERE p.provider = NEW.provider
    AND p.source_role_id = NEW.source_role_id AND p.removed = 1
)
BEGIN
  UPDATE cards SET public_blocked = 1 WHERE id = NEW.id;
END;

CREATE TRIGGER permanent_removal_review_insert BEFORE INSERT ON review_submissions
WHEN NEW.status IN ('pending', 'approved') AND EXISTS (
  SELECT 1 FROM permanent_card_removals p WHERE p.provider = NEW.provider
    AND p.source_role_id = NEW.source_role_id AND p.removed = 1
)
BEGIN
  SELECT RAISE(ABORT, 'permanent_removal_restricted');
END;

CREATE TRIGGER permanent_removal_review_update BEFORE UPDATE OF status ON review_submissions
WHEN NEW.status IN ('pending', 'approved') AND OLD.status <> NEW.status AND EXISTS (
  SELECT 1 FROM permanent_card_removals p WHERE p.provider = NEW.provider
    AND p.source_role_id = NEW.source_role_id AND p.removed = 1
)
BEGIN
  SELECT RAISE(ABORT, 'permanent_removal_restricted');
END;
