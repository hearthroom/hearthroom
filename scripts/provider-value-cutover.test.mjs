import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerValueBatch, providerValueLedger } from './provider-value-cutover.mjs';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE community_settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO community_settings VALUES ('site_maintenance','{"enabled":true}');
    INSERT INTO community_settings VALUES ('provider_cutover','true');
    CREATE VIEW draft_transfer_gate_active AS SELECT 1 WHERE 0;
    CREATE TABLE member_identities (
      provider TEXT NOT NULL, external_id TEXT NOT NULL, member_id TEXT NOT NULL,
      PRIMARY KEY (provider,external_id)
    );
    CREATE TABLE community_awards (id TEXT PRIMARY KEY, source TEXT NOT NULL, UNIQUE(source));
    INSERT INTO member_identities VALUES ('harbor','1','a'), ('lunatalk','1','b');
    INSERT INTO community_awards VALUES ('a','lunatalk:same:suffix'), ('b','ordinary:tag');
    ${providerValueLedger}`);
  return db;
}

function execute(db, sql) {
  try {
    db.exec('BEGIN;' + sql + 'COMMIT;');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK;');
    throw error;
  }
}

const query = (db, sql) => db.prepare(sql).all().map(row => Object.values(row));
const batch = (field, expected, mode='forward', id=1) => providerValueBatch({run: 'fixture', field, expected, mode, id});

test('a forward batch and its reversal preserve the two identity families and record their input and result', () => {
  const db=fixture();
  execute(db,batch('member_identities.provider',2));
  assert.deepEqual(query(db,'SELECT provider,external_id,member_id FROM member_identities ORDER BY member_id'),
    [['arkolink','1','a'],['retired','1','b']]);
  assert.deepEqual(query(db,'SELECT prior_value,next_value FROM provider_value_ledger ORDER BY row_id'),
    [['harbor','arkolink'],['lunatalk','retired']]);
  execute(db,batch('member_identities.provider',2,'rollback'));
  assert.deepEqual(query(db,'SELECT provider,external_id,member_id FROM member_identities ORDER BY member_id'),
    [['harbor','1','a'],['lunatalk','1','b']]);
  assert.deepEqual(query(db,'SELECT restored,row_count FROM provider_value_batches'),[[1,2]]);
});

test('a count or destination conflict aborts the transaction before any batch is recorded', () => {
  const db=fixture();
  assert.throws(()=>execute(db,batch('member_identities.provider',1)),/CHECK constraint/);
  db.exec("INSERT INTO member_identities VALUES ('retired','1','unrelated')");
  assert.throws(()=>execute(db,batch('member_identities.provider',2)),/UNIQUE constraint/);
  assert.deepEqual(query(db,'SELECT count(*) FROM provider_value_batches'),[[0]]);
  assert.deepEqual(query(db,'SELECT count(*) FROM provider_value_ledger'),[[0]]);
  assert.deepEqual(query(db,'SELECT provider FROM member_identities WHERE member_id<>\'unrelated\' ORDER BY member_id'),
    [['harbor'],['lunatalk']]);
});

test('a rollback stops when one applied value changed and leaves other rows intact', () => {
  const db=fixture();
  execute(db,batch('member_identities.provider',2));
  db.exec("UPDATE member_identities SET provider='other' WHERE member_id='b'");
  assert.throws(()=>execute(db,batch('member_identities.provider',2,'rollback')),/CHECK constraint/);
  assert.deepEqual(query(db,'SELECT provider FROM member_identities ORDER BY member_id'),[['arkolink'],['other']]);
  assert.deepEqual(query(db,'SELECT restored FROM provider_value_batches'),[[0]]);
});

test('rewrites only the exact retired award prefix and blocks writes outside the maintenance window', () => {
  const db=fixture();
  db.exec("INSERT INTO community_awards VALUES ('c','LUNATALK:other'); UPDATE community_settings SET value='{\"enabled\":false}' WHERE key='site_maintenance'");
  assert.throws(()=>execute(db,batch('community_awards.source',1)),/CHECK constraint/);
  db.exec("UPDATE community_settings SET value='{\"enabled\":true}' WHERE key='site_maintenance'");
  execute(db,batch('community_awards.source',1));
  assert.deepEqual(query(db,'SELECT source FROM community_awards ORDER BY id'),
    [['retired:same:suffix'],['ordinary:tag'],['LUNATALK:other']]);
  execute(db,batch('community_awards.source',1,'rollback'));
  assert.deepEqual(query(db,'SELECT source FROM community_awards WHERE id=\'a\''),[['lunatalk:same:suffix']]);
});

test('moves the indexed draft gate locator while keeping its payload and immutable checks', () => {
  const db=fixture();
  db.exec(`CREATE TABLE draft_transfer_gate_events (provider TEXT, payload TEXT);
    CREATE TRIGGER draft_transfer_gate_no_update BEFORE UPDATE ON draft_transfer_gate_events BEGIN SELECT RAISE(ABORT,'draft_transfer_gate_immutable'); END;
    INSERT INTO draft_transfer_gate_events VALUES ('harbor','["preserved","harbor"]');`);
  execute(db,batch('draft_transfer_gate_events.provider',1));
  assert.deepEqual(query(db,'SELECT provider,payload FROM draft_transfer_gate_events'),
    [['arkolink','["preserved","harbor"]']]);
  assert.throws(()=>db.exec("UPDATE draft_transfer_gate_events SET payload='changed'"),/draft_transfer_gate_immutable/);
  execute(db,batch('draft_transfer_gate_events.provider',1,'rollback'));
  assert.deepEqual(query(db,'SELECT provider,payload FROM draft_transfer_gate_events'),
    [['harbor','["preserved","harbor"]']]);
});
