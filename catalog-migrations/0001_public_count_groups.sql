-- Public catalog database. A tombstone keeps only the ID and ordering token of a formerly public row.
CREATE TABLE catalog_count_cards (
  card_id INTEGER PRIMARY KEY,
  source_revision INTEGER NOT NULL CHECK (source_revision >= 0),
  zone TEXT,
  rating TEXT,
  tag_set TEXT,
  CHECK (
    (zone IS NULL AND rating IS NULL AND tag_set IS NULL) OR
    (zone IS NOT NULL AND rating IS NOT NULL AND tag_set IS NOT NULL AND json_valid(tag_set))
  )
);
CREATE INDEX catalog_count_public_source_revision ON catalog_count_cards(source_revision, card_id) WHERE zone IS NOT NULL;

-- The original JSON group preserves exact co-occurrence for selected and
-- hidden tags, including legacy JSON values and duplicate tag names.
CREATE TABLE catalog_count_groups (
  zone TEXT NOT NULL,
  rating TEXT NOT NULL,
  tag_set TEXT NOT NULL,
  n INTEGER NOT NULL CHECK (n > 0),
  PRIMARY KEY (zone, rating, tag_set)
) WITHOUT ROWID;

CREATE TABLE catalog_count_sync (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  through_seq INTEGER NOT NULL DEFAULT 0,
  source_revision INTEGER NOT NULL DEFAULT 0,
  ready INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0, 1)),
  caught_up INTEGER NOT NULL DEFAULT 0 CHECK (caught_up IN (0, 1)),
  applied_at INTEGER NOT NULL DEFAULT 0,
  needs_reset INTEGER NOT NULL DEFAULT 0 CHECK (needs_reset IN (0, 1)),
  seed_anchor INTEGER,
  seed_after INTEGER NOT NULL DEFAULT 0,
  seed_sweeping INTEGER NOT NULL DEFAULT 0 CHECK (seed_sweeping IN (0, 1))
);
INSERT INTO catalog_count_sync(id) VALUES (1);

CREATE TRIGGER catalog_count_card_insert
AFTER INSERT ON catalog_count_cards
WHEN NEW.zone IS NOT NULL
BEGIN
  INSERT INTO catalog_count_groups(zone, rating, tag_set, n)
  VALUES (NEW.zone, NEW.rating, NEW.tag_set, 1)
  ON CONFLICT(zone, rating, tag_set) DO UPDATE SET n = n + 1;
END;

CREATE TRIGGER catalog_count_card_update
AFTER UPDATE OF zone, rating, tag_set ON catalog_count_cards
WHEN OLD.zone IS NOT NEW.zone OR OLD.rating IS NOT NEW.rating OR OLD.tag_set IS NOT NEW.tag_set
BEGIN
  DELETE FROM catalog_count_groups
  WHERE zone = OLD.zone AND rating = OLD.rating AND tag_set = OLD.tag_set AND n = 1;
  UPDATE catalog_count_groups SET n = n - 1
  WHERE zone = OLD.zone AND rating = OLD.rating AND tag_set = OLD.tag_set;

  INSERT INTO catalog_count_groups(zone, rating, tag_set, n)
  SELECT NEW.zone, NEW.rating, NEW.tag_set, 1 WHERE NEW.zone IS NOT NULL
  ON CONFLICT(zone, rating, tag_set) DO UPDATE SET n = n + 1;
END;

CREATE TRIGGER catalog_count_card_delete
AFTER DELETE ON catalog_count_cards
WHEN OLD.zone IS NOT NULL
BEGIN
  DELETE FROM catalog_count_groups
  WHERE zone = OLD.zone AND rating = OLD.rating AND tag_set = OLD.tag_set AND n = 1;
  UPDATE catalog_count_groups SET n = n - 1
  WHERE zone = OLD.zone AND rating = OLD.rating AND tag_set = OLD.tag_set;
END;
