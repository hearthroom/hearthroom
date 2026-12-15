import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

test('preview partitions suspensions without returning identities or changing state', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE moderation_state(provider,source_role_id,public_blocked,board_hidden);
    CREATE TABLE moderation_cases(provider,source_role_id,status,action,version_id,author_member_id);
    CREATE TABLE cards(provider,source_role_id,id,public_blocked,provider_public_blocked,approved_version_id,approved_hosted_role_id,status);
    CREATE TABLE managed_work_access(provider,source_role_id,work_id,access,restriction,sync_state,moderation_revision,confirmed_moderation_revision,approved_role_id);
    CREATE TABLE works(id,source_provider,source_role_id,member_id);
    CREATE TABLE hosting_versions(version_id,provider,source_role_id,card_id,work_id,member_id,state,hosted_revision_id);
    CREATE TABLE reviewer_card_deletions(card_id,state);
    CREATE TABLE permanent_card_removals(provider,source_role_id,removed);
    CREATE TABLE landing_exclusions(card_id);
    CREATE TABLE review_submissions(card_id,status);
    INSERT INTO moderation_state VALUES ('arkolink',1,1,0),('arkolink',2,1,0),('arkolink',3,1,0),
      ('arkolink',4,1,0),('arkolink',5,1,0),('arkolink',6,1,0),('arkolink',7,0,1);
    INSERT INTO cards SELECT provider,source_role_id,source_role_id,1,0,source_role_id,source_role_id,'approved' FROM moderation_state;
    INSERT INTO moderation_cases SELECT provider,id,iif(id=2,'disputed','pending'),'suspend',id,'secret' FROM cards;
    INSERT INTO works SELECT id,provider,id,'secret' FROM cards;
    INSERT INTO hosting_versions SELECT id,provider,id,id,id,'secret','approved',id FROM cards WHERE id<>6;
    INSERT INTO managed_work_access SELECT provider,id,id,'public','suspended',iif(id=4,'changing','complete'),1,1,id FROM cards WHERE id<>3;
    INSERT INTO review_submissions VALUES (5,'pending');
    PRAGMA query_only=ON;`);
  const sql = readFileSync(new URL('./moderation-preview.sql', import.meta.url),'utf8');
  const rows = db.prepare(sql).all();
  assert.deepEqual(Object.fromEntries(rows.map(({bucket,n})=>[bucket,n])), {
    verify_provider:1, disputed:1, unbound:1, syncing:1, in_review:1, version_mismatch:1
  });
  assert.deepEqual(Object.keys(rows[0]), ['bucket','n']);
  db.close();
});
