-- Allow 'godot' in card_game_reviews.engine while preserving all existing rows,
-- columns (including promo_images/author_tags from 0215), indexes, and triggers.
DROP TRIGGER IF EXISTS project_game_published_version;
DROP TRIGGER IF EXISTS project_game_review_status;

CREATE TABLE __next_card_game_reviews (
  version_id TEXT PRIMARY KEY REFERENCES hosting_versions(version_id) ON DELETE CASCADE,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  engine TEXT NOT NULL CHECK (engine IN ('phaser','three','godot','dom','none')),
  how_to_play TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('none','pending','confirmed','denied')),
  generation TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  promo_images TEXT NOT NULL DEFAULT '[]',
  author_tags TEXT NOT NULL DEFAULT '[]'
);

INSERT INTO __next_card_game_reviews (
  version_id, card_id, engine, how_to_play, status, generation, created_at, promo_images, author_tags
)
SELECT
  version_id, card_id, engine, how_to_play, status, generation, created_at, promo_images, author_tags
FROM card_game_reviews;

DROP TABLE card_game_reviews;
ALTER TABLE __next_card_game_reviews RENAME TO card_game_reviews;

CREATE INDEX card_game_review_queue ON card_game_reviews(created_at,version_id) WHERE status='pending';
CREATE INDEX card_game_reviews_active_by_card ON card_game_reviews(card_id)
  WHERE status IN ('pending', 'confirmed');

CREATE TRIGGER project_game_published_version AFTER UPDATE OF approved_version_id ON cards
WHEN OLD.approved_version_id IS NOT NEW.approved_version_id BEGIN
  UPDATE cards SET
    game_engine=(SELECT engine FROM card_game_reviews WHERE version_id=NEW.approved_version_id AND status='confirmed'),
    is_game=EXISTS(SELECT 1 FROM card_game_reviews WHERE version_id=NEW.approved_version_id AND status='confirmed')
  WHERE id=NEW.id;
END;

CREATE TRIGGER project_game_review_status AFTER UPDATE OF status,engine ON card_game_reviews
WHEN OLD.status IS NOT NEW.status OR OLD.engine IS NOT NEW.engine BEGIN
  UPDATE cards SET
    game_engine=CASE WHEN NEW.status='confirmed' THEN NEW.engine END,
    is_game=(NEW.status='confirmed')
  WHERE id=NEW.card_id AND approved_version_id=NEW.version_id;
END;
