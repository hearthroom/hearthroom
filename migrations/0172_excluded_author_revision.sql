-- Invalidate the short-lived public author exclusion set in the same transaction
-- as a class, fence or excluded identity change. Existing rows need no backfill.
CREATE TABLE excluded_author_revision (
 id INTEGER PRIMARY KEY CHECK(id=1),
 revision INTEGER NOT NULL
);
INSERT INTO excluded_author_revision VALUES (1,0);

CREATE TRIGGER excluded_authors_member_insert AFTER INSERT ON members
WHEN NEW.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.id)
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER excluded_authors_member_update AFTER UPDATE OF id,account_class ON members
WHEN (OLD.id IS NOT NEW.id OR OLD.account_class IS NOT NEW.account_class)
 AND (OLD.account_class='test' OR NEW.account_class='test'
  OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id IN(OLD.id,NEW.id)))
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER excluded_authors_member_delete AFTER DELETE ON members
WHEN OLD.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=OLD.id)
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER excluded_authors_fence_insert AFTER INSERT ON legacy_account_fence
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER excluded_authors_fence_update AFTER UPDATE OF member_id ON legacy_account_fence
WHEN OLD.member_id IS NOT NEW.member_id
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER excluded_authors_fence_delete AFTER DELETE ON legacy_account_fence
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER excluded_authors_identity_insert AFTER INSERT ON member_identities
WHEN EXISTS(SELECT 1 FROM members WHERE id=NEW.member_id AND account_class='test')
 OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id)
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER excluded_authors_identity_update AFTER UPDATE OF provider,external_id,member_id ON member_identities
WHEN (OLD.provider IS NOT NEW.provider OR OLD.external_id IS NOT NEW.external_id OR OLD.member_id IS NOT NEW.member_id)
 AND (EXISTS(SELECT 1 FROM members WHERE id IN(OLD.member_id,NEW.member_id) AND account_class='test')
  OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id IN(OLD.member_id,NEW.member_id)))
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER excluded_authors_identity_delete AFTER DELETE ON member_identities
WHEN EXISTS(SELECT 1 FROM members WHERE id=OLD.member_id AND account_class='test')
 OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=OLD.member_id)
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER excluded_authors_connection_insert AFTER INSERT ON member_connections
WHEN EXISTS(SELECT 1 FROM members WHERE id=NEW.owner_member_id AND account_class='test')
 OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.owner_member_id)
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER excluded_authors_connection_update AFTER UPDATE OF provider,external_id,owner_member_id ON member_connections
WHEN (OLD.provider IS NOT NEW.provider OR OLD.external_id IS NOT NEW.external_id OR OLD.owner_member_id IS NOT NEW.owner_member_id)
 AND (EXISTS(SELECT 1 FROM members WHERE id IN(OLD.owner_member_id,NEW.owner_member_id) AND account_class='test')
  OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id IN(OLD.owner_member_id,NEW.owner_member_id)))
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER excluded_authors_connection_delete AFTER DELETE ON member_connections
WHEN EXISTS(SELECT 1 FROM members WHERE id=OLD.owner_member_id AND account_class='test')
 OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=OLD.owner_member_id)
BEGIN
 UPDATE excluded_author_revision SET revision=revision+1 WHERE id=1;
END;
