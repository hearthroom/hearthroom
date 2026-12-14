ALTER TABLE cards ADD COLUMN is_game INTEGER NOT NULL DEFAULT 0 CHECK (is_game IN (0, 1));
ALTER TABLE cards ADD COLUMN game_engine TEXT;
CREATE INDEX idx_cards_game_heat ON cards (is_game, heat DESC, talk_num DESC, registered_at DESC) WHERE is_game=1;

CREATE TABLE card_game_reviews (
  version_id TEXT PRIMARY KEY REFERENCES hosting_versions(version_id) ON DELETE CASCADE,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  engine TEXT NOT NULL CHECK (engine IN ('phaser','three','dom','none')),
  how_to_play TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('none','pending','confirmed','denied')),
  generation TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX card_game_review_queue ON card_game_reviews(created_at,version_id) WHERE status='pending';
CREATE INDEX hosting_game_latest_version ON hosting_versions(card_id,created_at DESC) WHERE submission_id IS NOT NULL;

CREATE TABLE card_component_declarations (
  version_id TEXT NOT NULL REFERENCES hosting_versions(version_id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  component_version TEXT NOT NULL,
  source TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  manifest_sha TEXT NOT NULL,
  PRIMARY KEY(version_id,id)
) WITHOUT ROWID;
CREATE INDEX card_component_usage ON card_component_declarations(id,component_version,source,commit_sha,manifest_sha,version_id);

-- Publication can advance through either automatic or manual review. Only the currently
-- approved version supplies the public game badge on every publication path.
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
CREATE TRIGGER game_board_revision AFTER UPDATE OF is_game,game_engine ON cards
WHEN OLD.is_game IS NOT NEW.is_game OR OLD.game_engine IS NOT NEW.game_engine BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;
