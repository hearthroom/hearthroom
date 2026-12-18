-- Backfill for 0230: existing cards. Writes only cards that carry a locked tag.
UPDATE cards SET discovery_locks =
  CASE WHEN EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('r18g')) THEN 1 ELSE 0 END
  | CASE WHEN EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('hardcore','重口味','ハード','하드코어')) THEN 2 ELSE 0 END
WHERE EXISTS (SELECT 1 FROM json_each(cards.tags) WHERE trim(value) COLLATE NOCASE IN ('r18g','hardcore','重口味','ハード','하드코어'));
