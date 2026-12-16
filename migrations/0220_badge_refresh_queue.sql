-- Existing receipts remain authoritative. The scheduled worker seeds older members
-- in primary-key order, independently of this schema change.
CREATE TABLE badge_refresh_seed (id INTEGER PRIMARY KEY CHECK(id=1), through_id TEXT);
ALTER TABLE badge_qualification_refresh ADD COLUMN queued INTEGER NOT NULL DEFAULT 1;
CREATE INDEX badge_refresh_due ON badge_qualification_refresh(attempted_at,member_id) WHERE queued=1;

-- A placeholder is not a claim. New members cannot fall behind the seed cursor.
CREATE TRIGGER badge_refresh_join AFTER INSERT ON members WHEN NEW.account_class='normal' BEGIN
 INSERT INTO badge_qualification_refresh(member_id,receipt,attempted_at) VALUES(NEW.id,'',-1)
 ON CONFLICT(member_id) DO NOTHING;
END;

-- Class changes retain the receipt. -1 is excluded from link-based wake-ups.
CREATE TRIGGER badge_refresh_reclassify AFTER UPDATE OF account_class ON members
 WHEN NEW.account_class<>OLD.account_class BEGIN
 INSERT INTO badge_qualification_refresh(member_id,receipt,attempted_at,queued)
 VALUES(NEW.id,'',-1,CASE NEW.account_class WHEN 'normal' THEN 1 ELSE -1 END)
 ON CONFLICT(member_id) DO UPDATE SET queued=excluded.queued;
END;

-- The worker parks accounts without a usable identity. Wake them on a possible
-- ownership change, preserving the last real attempt and its receipt.
CREATE TRIGGER badge_refresh_identity AFTER INSERT ON member_identities BEGIN
 UPDATE badge_qualification_refresh SET queued=1 WHERE queued=0 AND member_id IN
 (NEW.member_id,(SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=NEW.external_id));
END;
CREATE TRIGGER badge_refresh_identity_move AFTER UPDATE OF member_id,provider,external_id ON member_identities BEGIN
 UPDATE badge_qualification_refresh SET queued=1 WHERE queued=0 AND member_id IN
 (NEW.member_id,(SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=NEW.external_id));
END;
CREATE TRIGGER badge_refresh_connect AFTER INSERT ON member_connections BEGIN
 UPDATE badge_qualification_refresh SET queued=1 WHERE queued=0 AND member_id=NEW.owner_member_id;
END;
CREATE TRIGGER badge_refresh_transfer AFTER UPDATE OF owner_member_id,provider,external_id ON member_connections BEGIN
 UPDATE badge_qualification_refresh SET queued=1 WHERE queued=0 AND member_id IN
 (NEW.owner_member_id,(SELECT member_id FROM member_identities WHERE provider=OLD.provider AND external_id=OLD.external_id));
END;
CREATE TRIGGER badge_refresh_disconnect AFTER DELETE ON member_connections BEGIN
 UPDATE badge_qualification_refresh SET queued=1 WHERE queued=0 AND member_id=
 (SELECT member_id FROM member_identities WHERE provider=OLD.provider AND external_id=OLD.external_id);
END;

-- Only the primary's per-author verification needs this access path.
CREATE INDEX badge_workshop_author ON workshops(author_member_id,card_id)
 WHERE moderation_state='approved' AND owner_state='visible' AND install_count>=20;
