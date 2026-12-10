-- D1-12. Store only the changed card key, or a NULL key for an exclusion-set change.
CREATE TABLE catalog_count_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id INTEGER,
  changed_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TRIGGER catalog_count_card_create AFTER INSERT ON cards
WHEN NEW.provider = 'harbor' AND NEW.status = 'approved'
BEGIN
  INSERT INTO catalog_count_outbox(card_id) VALUES (NEW.id);
END;

CREATE TRIGGER catalog_count_card_change
AFTER UPDATE OF provider, source_role_id, author_num_id, status, board_hidden, public_blocked, approved_hosted_role_id, zone, rating, tags ON cards
WHEN ((OLD.provider = 'harbor' AND OLD.status = 'approved') OR
      (NEW.provider = 'harbor' AND NEW.status = 'approved'))
 AND (OLD.provider IS NOT NEW.provider OR OLD.source_role_id IS NOT NEW.source_role_id
   OR OLD.author_num_id IS NOT NEW.author_num_id OR OLD.status IS NOT NEW.status
   OR OLD.board_hidden IS NOT NEW.board_hidden OR OLD.public_blocked IS NOT NEW.public_blocked
   OR OLD.approved_hosted_role_id IS NOT NEW.approved_hosted_role_id
   OR OLD.zone IS NOT NEW.zone OR OLD.rating IS NOT NEW.rating OR OLD.tags IS NOT NEW.tags)
BEGIN
  INSERT INTO catalog_count_outbox(card_id) VALUES (NEW.id);
END;

CREATE TRIGGER catalog_count_card_remove AFTER DELETE ON cards
WHEN OLD.provider = 'harbor' AND OLD.status = 'approved'
BEGIN
  INSERT INTO catalog_count_outbox(card_id) VALUES (OLD.id);
END;

CREATE TRIGGER catalog_count_policy_create AFTER INSERT ON managed_work_access
WHEN NEW.provider = 'harbor'
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = NEW.provider AND source_role_id = NEW.source_role_id AND status = 'approved';
END;

CREATE TRIGGER catalog_count_policy_change
AFTER UPDATE OF provider, source_role_id, access, epoch, restriction, approved_role_id, sync_state, moderation_revision, confirmed_moderation_revision ON managed_work_access
WHEN OLD.provider IS NOT NEW.provider OR OLD.source_role_id IS NOT NEW.source_role_id
  OR OLD.access IS NOT NEW.access OR OLD.epoch IS NOT NEW.epoch OR OLD.restriction IS NOT NEW.restriction
  OR OLD.approved_role_id IS NOT NEW.approved_role_id OR OLD.sync_state IS NOT NEW.sync_state
  OR OLD.moderation_revision IS NOT NEW.moderation_revision
  OR OLD.confirmed_moderation_revision IS NOT NEW.confirmed_moderation_revision
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE NEW.provider = 'harbor' AND provider = NEW.provider
    AND source_role_id = NEW.source_role_id AND status = 'approved';
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE OLD.provider = 'harbor' AND provider = OLD.provider
    AND source_role_id = OLD.source_role_id AND status = 'approved'
    AND (OLD.provider IS NOT NEW.provider OR OLD.source_role_id IS NOT NEW.source_role_id);
END;

CREATE TRIGGER catalog_count_policy_remove AFTER DELETE ON managed_work_access
WHEN OLD.provider = 'harbor'
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = OLD.provider AND source_role_id = OLD.source_role_id AND status = 'approved';
END;

CREATE TRIGGER catalog_count_copy_create AFTER INSERT ON work_copies
WHEN NEW.provider = 'harbor' AND NEW.role_id IS NOT NULL
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = NEW.provider AND source_role_id = NEW.role_id AND status = 'approved';
END;

CREATE TRIGGER catalog_count_copy_change AFTER UPDATE OF provider, role_id ON work_copies
WHEN OLD.provider IS NOT NEW.provider OR OLD.role_id IS NOT NEW.role_id
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE OLD.provider = 'harbor' AND provider = OLD.provider
    AND source_role_id = OLD.role_id AND status = 'approved';
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE NEW.provider = 'harbor' AND provider = NEW.provider
    AND source_role_id = NEW.role_id AND status = 'approved';
END;

CREATE TRIGGER catalog_count_copy_remove AFTER DELETE ON work_copies
WHEN OLD.provider = 'harbor' AND OLD.role_id IS NOT NULL
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = OLD.provider AND source_role_id = OLD.role_id AND status = 'approved';
END;

-- The exclusion revision already tracks account class, fences and identity changes.
-- Rebuild in bounded batches rather than copying account identifiers.
CREATE TRIGGER catalog_count_exclusions_changed AFTER UPDATE OF revision ON excluded_author_revision
WHEN NEW.revision IS NOT OLD.revision
BEGIN
  INSERT INTO catalog_count_outbox(card_id) VALUES (NULL);
END;
