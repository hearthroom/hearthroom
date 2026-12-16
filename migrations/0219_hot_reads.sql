CREATE INDEX notifications_unread ON community_notifications(member_id, created_at DESC) WHERE read_at IS NULL;
CREATE INDEX review_active_claims ON review_submissions(claimed_at, claimed_by, flip_by) WHERE claimed_by IS NOT NULL;
CREATE INDEX community_xp_sum ON community_xp(discord_id, points);
CREATE INDEX conversation_page ON member_conversations(member_id, provider, updated_at DESC, role_id);

CREATE TABLE reward_backlog_sample (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  sampled_at INTEGER NOT NULL,
  total INTEGER NOT NULL,
  overdue INTEGER NOT NULL
);

-- The histogram counts only rows joined to a normal member. Score writes
-- already bump the revision. Also invalidate when the join itself changes.
CREATE INDEX scores_by_member ON card_scores(member_id,card_id);
CREATE TRIGGER score_member_insert AFTER INSERT ON members WHEN NEW.account_class='normal' BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16)))
    WHERE id IN (SELECT card_id FROM card_scores WHERE member_id=NEW.id);
END;
CREATE TRIGGER score_member_delete AFTER DELETE ON members WHEN OLD.account_class='normal' BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16)))
    WHERE id IN (SELECT card_id FROM card_scores WHERE member_id=OLD.id);
END;
CREATE TRIGGER score_member_update AFTER UPDATE OF account_class,id ON members
WHEN OLD.account_class IS NOT NEW.account_class OR OLD.id IS NOT NEW.id BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16)))
    WHERE id IN (SELECT card_id FROM card_scores WHERE member_id IN (OLD.id,NEW.id));
END;
CREATE TRIGGER score_move AFTER UPDATE OF card_id,member_id ON card_scores
WHEN OLD.card_id IS NOT NEW.card_id OR OLD.member_id IS NOT NEW.member_id BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16))) WHERE id IN (OLD.card_id,NEW.card_id);
END;

-- Scores can survive withdrawal. Do not reuse a previous incarnation's
-- empty revision when a card returns under the same number.
CREATE TRIGGER score_card_insert AFTER INSERT ON cards WHEN NEW.score_revision='' BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16))) WHERE id=NEW.id;
END;
