-- Narrow moderation_clock triggers to changes that can affect public discovery.
-- Non-approved drafts, private/unlisted visibility binds, epoch-only draft save
-- refreshes, and already-ineligible fence transitions cannot change public
-- listings or aggregates.
--
-- Public eligibility matches src/cards.ts (managedWorkListable) and
-- idx_managed_unlisted:
--   access='public' AND restriction='none' AND sync_state='complete'
--   AND moderation_revision=confirmed_moderation_revision

DROP TRIGGER IF EXISTS managed_discovery_insert;
CREATE TRIGGER managed_discovery_insert AFTER INSERT ON managed_work_access
WHEN NEW.access='public'
  OR EXISTS(
    SELECT 1 FROM cards
    WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND status='approved'
  )
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

DROP TRIGGER IF EXISTS managed_discovery_delete;
CREATE TRIGGER managed_discovery_delete AFTER DELETE ON managed_work_access
WHEN OLD.access='public'
  OR EXISTS(
    SELECT 1 FROM cards
    WHERE provider=OLD.provider AND source_role_id=OLD.source_role_id AND status='approved'
  )
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

DROP TRIGGER IF EXISTS managed_discovery_update;
CREATE TRIGGER managed_discovery_update
AFTER UPDATE OF access,restriction,approved_role_id,sync_state,moderation_revision,confirmed_moderation_revision ON managed_work_access
WHEN (
  (OLD.access='public' AND OLD.restriction='none' AND OLD.sync_state='complete' AND OLD.moderation_revision=OLD.confirmed_moderation_revision)
  <>
  (NEW.access='public' AND NEW.restriction='none' AND NEW.sync_state='complete' AND NEW.moderation_revision=NEW.confirmed_moderation_revision)
) OR (
  (NEW.access='public' AND NEW.restriction='none' AND NEW.sync_state='complete' AND NEW.moderation_revision=NEW.confirmed_moderation_revision)
  AND OLD.approved_role_id IS NOT NEW.approved_role_id
)
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

DROP TRIGGER IF EXISTS board_cache_visibility;
CREATE TRIGGER board_cache_visibility AFTER UPDATE OF status, rating, approved_version_id ON cards
WHEN (OLD.status='approved' OR NEW.status='approved')
  AND (NEW.status IS NOT OLD.status OR NEW.rating IS NOT OLD.rating
    OR NEW.approved_version_id IS NOT OLD.approved_version_id)
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

DROP TRIGGER IF EXISTS board_cache_delete;
CREATE TRIGGER board_cache_delete AFTER DELETE ON cards
WHEN OLD.status='approved'
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

DROP TRIGGER IF EXISTS game_board_revision;
CREATE TRIGGER game_board_revision AFTER UPDATE OF is_game, game_engine ON cards
WHEN (OLD.status='approved' OR NEW.status='approved')
  AND (OLD.is_game IS NOT NEW.is_game OR OLD.game_engine IS NOT NEW.game_engine)
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;
