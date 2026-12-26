-- Keep the class boundary on room sanctions. Only a human reviewer listed for
-- rooms may cross from normal to test. Never grant the reverse direction.

DROP TRIGGER qa_room_mute_history_insert;
CREATE TRIGGER qa_room_mute_history_insert BEFORE INSERT ON room_mute_history
 WHEN (SELECT account_class FROM members WHERE id = NEW.member_id)
   <> (SELECT account_class FROM members WHERE id = NEW.by_member_id)
 AND NOT EXISTS (
   SELECT 1 FROM members target
   JOIN reviewers r ON r.member_id = NEW.by_member_id AND r.revoked_at IS NULL
   JOIN test_group_members t ON t.group_id = 'rooms-preview' AND t.member_id = r.member_id
   WHERE target.id = NEW.member_id AND target.account_class = 'test'
     AND NOT EXISTS (SELECT 1 FROM review_agents a WHERE a.member_id = r.member_id AND a.revoked_at IS NULL)
 )
 BEGIN SELECT RAISE(ABORT, 'test_account_operation_not_allowed'); END;

DROP TRIGGER qa_room_mutes_insert;
CREATE TRIGGER qa_room_mutes_insert BEFORE INSERT ON room_mutes
 WHEN (SELECT account_class FROM members WHERE id = NEW.member_id)
   <> (SELECT account_class FROM members WHERE id = NEW.by_member_id)
 AND NOT EXISTS (
   SELECT 1 FROM members target
   JOIN reviewers r ON r.member_id = NEW.by_member_id AND r.revoked_at IS NULL
   JOIN test_group_members t ON t.group_id = 'rooms-preview' AND t.member_id = r.member_id
   WHERE target.id = NEW.member_id AND target.account_class = 'test'
     AND NOT EXISTS (SELECT 1 FROM review_agents a WHERE a.member_id = r.member_id AND a.revoked_at IS NULL)
 )
 BEGIN SELECT RAISE(ABORT, 'test_account_operation_not_allowed'); END;

DROP TRIGGER qa_room_mutes_update;
CREATE TRIGGER qa_room_mutes_update BEFORE UPDATE ON room_mutes
 WHEN (SELECT account_class FROM members WHERE id = NEW.member_id)
   <> (SELECT account_class FROM members WHERE id = NEW.by_member_id)
 AND NOT EXISTS (
   SELECT 1 FROM members target
   JOIN reviewers r ON r.member_id = NEW.by_member_id AND r.revoked_at IS NULL
   JOIN test_group_members t ON t.group_id = 'rooms-preview' AND t.member_id = r.member_id
   WHERE target.id = NEW.member_id AND target.account_class = 'test'
     AND NOT EXISTS (SELECT 1 FROM review_agents a WHERE a.member_id = r.member_id AND a.revoked_at IS NULL)
 )
 BEGIN SELECT RAISE(ABORT, 'test_account_operation_not_allowed'); END;
