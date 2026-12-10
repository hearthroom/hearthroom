import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const migration = readFileSync(new URL('../catalog-migrations/0001_public_count_groups.sql', import.meta.url), 'utf8');

test('maintains exact public count groups when a card changes tag, zone, rating or visibility', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(migration);
    const upsert = db.prepare(`
      INSERT INTO catalog_count_cards(card_id, source_revision, zone, rating, tag_set)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(card_id) DO UPDATE SET
        source_revision=excluded.source_revision,
        zone=excluded.zone,
        rating=excluded.rating,
        tag_set=excluded.tag_set
      WHERE excluded.source_revision > catalog_count_cards.source_revision
    `);
    const groups = () => db.prepare('SELECT zone, rating, tag_set, n FROM catalog_count_groups ORDER BY zone, rating, tag_set')
      .all().map(row => [row.zone, row.rating, row.tag_set, row.n]);

    upsert.run(100001, 1, 'zh', 'none', '["劇情","劇情","Story"]');
    upsert.run(100002, 2, 'zh', 'none', '["劇情","劇情","Story"]');
    assert.deepEqual(groups(), [['zh', 'none', '["劇情","劇情","Story"]', 2]]);

    upsert.run(100001, 3, 'all', 'PG12', '["角色扮演"]');
    assert.deepEqual(groups(), [
      ['all', 'PG12', '["角色扮演"]', 1],
      ['zh', 'none', '["劇情","劇情","Story"]', 1],
    ]);
    upsert.run(100001, 4, null, null, null);
    upsert.run(100001, 3, 'all', 'PG12', '["角色扮演"]');
    assert.deepEqual(groups(), [['zh', 'none', '["劇情","劇情","Story"]', 1]]);
    upsert.run(100002, 5, null, null, null);
    assert.deepEqual(groups(), []);

    upsert.run(100002, 6, 'zh', 'R', '["Adventure"]');
    db.prepare('DELETE FROM catalog_count_cards WHERE card_id = ?').run(100002);
    assert.deepEqual(groups(), []);
    assert.throws(() => upsert.run(100003, 7, null, 'PG12', '["Private"]'), /CHECK constraint/);
  } finally {
    db.close();
  }
});

test('enqueues catalog-equivalent source changes and ignores non-catalog writes', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const dir = new URL('../migrations/', import.meta.url);
    for (const file of readdirSync(dir).filter(file => file.endsWith('.sql')).sort()) {
      db.exec(readFileSync(new URL(file, dir), 'utf8'));
    }
    const getKeys = () => db.prepare('SELECT card_id FROM catalog_count_outbox ORDER BY seq')
      .all().map(row => row.card_id);
    db.exec(`
      INSERT INTO cards(id, source_role_id, author_num_id, registered_at, last_synced_at, search_text, status, provider)
      VALUES (910001, 'catalog-source', 900001, 1, 1, '', 'pending', 'arkolink');
      UPDATE cards SET talk_num=150 WHERE id=910001;
    `);
    assert.deepEqual(getKeys(), []);
    db.exec(`UPDATE cards SET status='approved' WHERE id=910001;
      UPDATE cards SET talk_num=151 WHERE id=910001;
      UPDATE cards SET tags='["Story"]', rating='G' WHERE id=910001;`);
    assert.deepEqual(getKeys(), [910001, 910001]);
    db.exec(`
      INSERT INTO works VALUES('count-work','count-author','arkolink','catalog-source',1);
      INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction)
      VALUES ('count-work','arkolink','catalog-source','public',1,'none');
      UPDATE managed_work_access SET access='private' WHERE work_id='count-work';
      UPDATE managed_work_access SET epoch=2 WHERE work_id='count-work';
      INSERT INTO work_copies(work_id,provider,external_id,role_id,updated_at)
      VALUES('other-work','arkolink',123,'catalog-source',1);
      DELETE FROM work_copies WHERE work_id='other-work';
    `);
    assert.deepEqual(getKeys(), Array(7).fill(910001));
    db.exec(`
      INSERT INTO members(id,handle,created_at) VALUES('count-author','countaut',1);
      UPDATE members SET account_class='test' WHERE id='count-author';
      DELETE FROM cards WHERE id=910001;
    `);
    assert.deepEqual(getKeys(), [...Array(7).fill(910001), null, 910001]);
    db.exec(`
      INSERT INTO members(id,handle,created_at) VALUES('count-normal','countnor',1);
      INSERT INTO member_identities(provider, external_id, member_id, linked_at)
      VALUES('arkolink','900001','count-normal',1);
      UPDATE member_identities SET member_id='count-author' WHERE external_id='900001';
      INSERT INTO member_connections(provider, external_id, owner_member_id, linked_at)
      VALUES('arkolink','900001','count-author',1);
      UPDATE member_connections SET linked_at=2 WHERE external_id='900001';
    `);
    assert.deepEqual(getKeys(), [...Array(7).fill(910001), null, 910001, null, null]);
  } finally {
    db.close();
  }
});
