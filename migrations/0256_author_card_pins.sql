-- Each slot belongs to one author. Gaps after automatic removal are harmless.
CREATE TABLE author_card_pins (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position IN (0,1,2)),
  card_id INTEGER NOT NULL UNIQUE REFERENCES cards(id) ON DELETE CASCADE,
  PRIMARY KEY(member_id, position)
) WITHOUT ROWID;

-- One conditional INSERT replaces the entire order or does nothing. No
-- intermediate empty list can be observed, even by a concurrent writer.
CREATE VIEW author_pin_orders AS
  SELECT member_id, json_group_array(CAST(card_id AS TEXT) ORDER BY position) AS ids
  FROM author_card_pins GROUP BY member_id;
CREATE TRIGGER author_pin_replace INSTEAD OF INSERT ON author_pin_orders BEGIN
  DELETE FROM author_card_pins WHERE member_id=NEW.member_id;
  INSERT INTO author_card_pins(member_id,position,card_id)
    SELECT NEW.member_id,key,value FROM json_each(NEW.ids);
END;

CREATE TRIGGER author_pins_unlist AFTER UPDATE OF status,board_hidden,public_blocked,provider_public_blocked,event_release_held,author_num_id,provider,source_role_id ON cards
WHEN NEW.status<>'approved' OR NEW.board_hidden<>0 OR NEW.public_blocked<>0
  OR NEW.provider_public_blocked<>0 OR NEW.event_release_held<>0
  OR NEW.author_num_id<>OLD.author_num_id OR NEW.provider<>OLD.provider OR NEW.source_role_id<>OLD.source_role_id
BEGIN
  DELETE FROM author_card_pins WHERE card_id=OLD.id;
END;

-- A transient sync fence is not a change of publication intent.
CREATE TRIGGER author_pins_policy_insert AFTER INSERT ON managed_work_access
WHEN NEW.access<>'public' OR NEW.restriction<>'none'
BEGIN
  DELETE FROM author_card_pins WHERE card_id=(
    SELECT id FROM cards WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id
  );
END;
CREATE TRIGGER author_pins_policy_update AFTER UPDATE OF access,restriction ON managed_work_access
WHEN NEW.access<>'public' OR NEW.restriction<>'none'
BEGIN
  DELETE FROM author_card_pins WHERE card_id=(
    SELECT id FROM cards WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id
  );
END;
