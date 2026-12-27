import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const dir = new URL('../migrations/', import.meta.url);
const files = readdirSync(dir).filter(n => n.endsWith('.sql')).sort();
// 發布時編號可能改，照名稱找。
const target = files.find(n => n.endsWith('_event_award_release.sql'));
const sql = name => readFileSync(new URL(name, dir), 'utf8');
function baseline() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of files.filter(n => n < target)) db.exec(sql(name));
  db.exec("INSERT INTO card_event_entries(event_id,provider,source_role_id,member_id,state,group_no,entered_at,updated_at) VALUES('xmas-2026','arkolink','r1','m1','entered',1,5,6),('xmas-2026','arkolink','r2','m2','withdrawn',NULL,7,8)");
  return db;
}
function migrate(db) {
  db.exec('BEGIN');
  try { db.exec(sql(target)); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
}
const entries = db => db.prepare('SELECT * FROM card_event_entries ORDER BY source_role_id').all();

test('keeps every signup and gives only the Christmas event an expected date', () => {
  const db = baseline(), before = entries(db);
  db.exec("INSERT INTO card_events(id,kind,entry_mode,title,created_at,updated_at) VALUES('other','contest','signup','{}',1,1)");
  migrate(db);
  assert.deepEqual(entries(db), before);
  assert.deepEqual(db.prepare('SELECT id,results_expected_at AS at FROM card_events ORDER BY id').all().map(r => ({ ...r })), [{ id: 'other', at: null }, { id: 'xmas-2026', at: Date.parse('2027-01-12T00:00:00+08:00') }]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name IN('event_pick_settlements','event_award_migration_guard')").get().n, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('stops and leaves the old awards in place when any exist', () => {
  const db = baseline();
  db.exec("INSERT INTO event_pick_settlements(event,settled_at,receipt,snapshot) VALUES('xmas2026',1,'r','{}')");
  db.exec("INSERT INTO event_pick_awards(id,event,card_id,rank,account_no,amount,awarded_at) VALUES('a','xmas2026',1,1,1,1,1)");
  assert.throws(() => migrate(db), /CHECK constraint failed/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM event_pick_awards').get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name='event_payouts'").get().n, 0);
});
