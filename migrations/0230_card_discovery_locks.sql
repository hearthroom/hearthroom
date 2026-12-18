-- Locked discovery tags as a per-card bitmask (shared/tag-catalog.ts DISCOVERY_LOCK_BITS).
-- Public lists compare the bits instead of expanding every card's tags on each read.
-- Same match as before: trimmed tag, ASCII case-insensitive, against the five-language names.
-- The bits are computed from the row as it stands (cards.tags), not NEW.tags: the moderation
-- triggers may replace tags with an override in the same statement, in either trigger order.
-- Unchanged bits are not rewritten.
ALTER TABLE cards ADD COLUMN discovery_locks INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER cards_discovery_locks_insert AFTER INSERT ON cards
BEGIN
  UPDATE cards SET discovery_locks =
    CASE WHEN EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('r18g')) THEN 1 ELSE 0 END
    | CASE WHEN EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('hardcore','重口味','ハード','하드코어')) THEN 2 ELSE 0 END
  WHERE id = NEW.id AND discovery_locks IS NOT (
    CASE WHEN EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('r18g')) THEN 1 ELSE 0 END
    | CASE WHEN EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('hardcore','重口味','ハード','하드코어')) THEN 2 ELSE 0 END);
END;

-- Card syncs rewrite tags with the same value; only a real change recomputes.
CREATE TRIGGER cards_discovery_locks_update AFTER UPDATE OF tags ON cards
WHEN NEW.tags IS NOT OLD.tags
BEGIN
  UPDATE cards SET discovery_locks =
    CASE WHEN EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('r18g')) THEN 1 ELSE 0 END
    | CASE WHEN EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('hardcore','重口味','ハード','하드코어')) THEN 2 ELSE 0 END
  WHERE id = NEW.id AND discovery_locks IS NOT (
    CASE WHEN EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('r18g')) THEN 1 ELSE 0 END
    | CASE WHEN EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('hardcore','重口味','ハード','하드코어')) THEN 2 ELSE 0 END);
END;
