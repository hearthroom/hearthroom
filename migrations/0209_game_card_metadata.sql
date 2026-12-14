ALTER TABLE card_game_reviews ADD COLUMN promo_images TEXT NOT NULL DEFAULT '[]';
ALTER TABLE card_game_reviews ADD COLUMN author_tags TEXT NOT NULL DEFAULT '[]';

CREATE TABLE game_voting_accounts (
  account_num_id INTEGER PRIMARY KEY,
  active INTEGER NOT NULL CHECK(active IN (0, 1)),
  checked_at INTEGER NOT NULL
);
CREATE INDEX game_voting_accounts_due ON game_voting_accounts(checked_at,account_num_id);

CREATE TABLE card_game_tag_votes (
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  account_num_id INTEGER NOT NULL REFERENCES game_voting_accounts(account_num_id),
  tag_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (card_id, member_id, tag_id)
) WITHOUT ROWID;
CREATE INDEX card_game_tag_votes_by_tag ON card_game_tag_votes(card_id, tag_id, member_id);
CREATE INDEX card_game_tag_votes_by_member ON card_game_tag_votes(member_id, card_id);
CREATE INDEX card_game_tag_votes_by_account ON card_game_tag_votes(account_num_id,card_id,tag_id);

CREATE TABLE card_game_tag_vote_totals (
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL,
  votes INTEGER NOT NULL CHECK(votes>=0),
  PRIMARY KEY (card_id,tag_id)
) WITHOUT ROWID;

CREATE TABLE card_game_tags_dirty (
  card_id INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE
);

CREATE TRIGGER game_tag_vote_add AFTER INSERT ON card_game_tag_votes
WHEN (SELECT active FROM game_voting_accounts WHERE account_num_id=NEW.account_num_id) = 1 BEGIN
  INSERT INTO card_game_tag_vote_totals(card_id,tag_id,votes) VALUES(NEW.card_id,NEW.tag_id,1)
  ON CONFLICT(card_id,tag_id) DO UPDATE SET votes=votes+1;
  INSERT OR IGNORE INTO card_game_tags_dirty(card_id) VALUES(NEW.card_id);
END;
CREATE TRIGGER game_tag_vote_remove AFTER DELETE ON card_game_tag_votes
WHEN (SELECT active FROM game_voting_accounts WHERE account_num_id=OLD.account_num_id) = 1 BEGIN
  UPDATE card_game_tag_vote_totals SET votes=votes-1 WHERE card_id=OLD.card_id AND tag_id=OLD.tag_id;
  DELETE FROM card_game_tag_vote_totals WHERE card_id=OLD.card_id AND tag_id=OLD.tag_id AND votes=0;
  INSERT OR IGNORE INTO card_game_tags_dirty(card_id) SELECT id FROM cards WHERE id=OLD.card_id;
END;
CREATE TRIGGER game_tag_voter_status AFTER UPDATE OF active ON game_voting_accounts
WHEN OLD.active IS NOT NEW.active BEGIN
  INSERT INTO card_game_tag_vote_totals(card_id,tag_id,votes)
  SELECT card_id,tag_id,COUNT(*) FROM card_game_tag_votes WHERE account_num_id=NEW.account_num_id AND NEW.active=1
  GROUP BY card_id,tag_id ON CONFLICT(card_id,tag_id) DO UPDATE SET votes=votes+excluded.votes;
  UPDATE card_game_tag_vote_totals SET votes=votes-(SELECT COUNT(*) FROM card_game_tag_votes
    WHERE account_num_id=NEW.account_num_id AND card_id=card_game_tag_vote_totals.card_id AND tag_id=card_game_tag_vote_totals.tag_id)
  WHERE NEW.active=0 AND (card_id,tag_id) IN(SELECT card_id,tag_id FROM card_game_tag_votes WHERE account_num_id=NEW.account_num_id);
  INSERT OR IGNORE INTO card_game_tags_dirty(card_id) SELECT card_id FROM card_game_tag_votes WHERE account_num_id=NEW.account_num_id;
END;
CREATE TRIGGER game_tags_public_version AFTER UPDATE OF approved_version_id,is_game ON cards
WHEN OLD.is_game IS NOT NEW.is_game OR (NEW.is_game=1 AND OLD.approved_version_id IS NOT NEW.approved_version_id) BEGIN
  INSERT OR IGNORE INTO card_game_tags_dirty(card_id) VALUES(NEW.id);
END;

CREATE TABLE card_game_tag_filters (
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL,
  adult_view INTEGER NOT NULL CHECK(adult_view IN (0, 1)),
  version_id TEXT NOT NULL,
  display_order INTEGER,
  PRIMARY KEY (card_id, adult_view, tag_id)
) WITHOUT ROWID;
CREATE INDEX card_game_tag_filters_by_tag ON card_game_tag_filters(tag_id, adult_view, card_id);

CREATE TABLE game_tag_projection_clock (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL
);
INSERT INTO game_tag_projection_clock(id,revision) VALUES(1,0);

CREATE TABLE game_action_limits (
  operation TEXT NOT NULL,
  subject TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (operation, subject)
) WITHOUT ROWID;
