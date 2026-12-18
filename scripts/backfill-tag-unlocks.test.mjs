import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  LOCKABLE_TAG_ALIASES,
  applyBackfill,
  classifyCardTags,
  computePlan,
  readD1DatabaseId,
  readbackBackfill,
  restoreSnapshot,
  sanitizeWranglerError,
  writePlanFile,
} from "./backfill-tag-unlocks.mjs";

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);
const UNLOCKED_TAGS_DDL = "ALTER TABLE members ADD COLUMN unlocked_tags TEXT NOT NULL DEFAULT '{}';";

function makeMemoryDb({ withDiscoveryTagMigration = true } = {}) {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith(".sql")).sort()) {
    if (!withDiscoveryTagMigration && file.includes("discovery_tag_unlocks")) continue;
    db.exec(readFileSync(new URL(file, MIGRATIONS_DIR), "utf8"));
  }
  if (withDiscoveryTagMigration) {
    const hasCol = db.prepare("PRAGMA table_info(members)").all().some(c => c.name === "unlocked_tags");
    if (!hasCol) db.exec(UNLOCKED_TAGS_DDL);
  }
  return db;
}

function makeAdapter(db, { onQuery } = {}) {
  return {
    query(sql) {
      const stmt = db.prepare(sql);
      const rows = stmt.all();
      onQuery?.(sql, rows);
      return { results: rows, rowsRead: rows.length };
    },
    exec(sql) {
      db.exec(sql);
      return { changes: 0, rowsWritten: 0 };
    },
  };
}

function seedFixture(db) {
  db.exec(`
    INSERT INTO members(id, handle, created_at, show_nsfw, country_region) VALUES
      ('m-chat-r18g',      'chatr18g',   1, 1, 'TW'),
      ('m-chat-hc-hosted', 'chathchost', 1, 1, 'TW'),
      ('m-chat-hc-copy',   'chathccopy', 1, 1, 'TW'),
      ('m-chat-orig-role', 'chatorig',   1, 1, 'TW'),
      ('m-fav-r18g',       'favr18g',    1, 1, 'TW'),
      ('m-fav-both',       'favboth',    1, 0, 'CN'),
      ('m-pub-work',       'pubwork',    1, 1, 'TW'),
      ('m-pub-conn',       'pubconn',    1, 1, 'TW'),
      ('m-pub-ident',      'pubident',   1, 1, 'TW'),
      ('m-draft-only',     'draftonly',  1, 1, 'TW'),
      ('m-normal-only',    'normalonly', 1, 1, 'TW'),
      ('m-manual-hc',      'manualhc',   1, 1, 'TW'),
      ('m-new-clean',      'newclean',   1, 1, 'TW');

    INSERT INTO member_identities(provider, external_id, member_id, display_name, linked_at) VALUES
      ('arkolink', '2001', 'm-pub-ident', 'ident', 1),
      ('arkolink', '2002', 'm-new-clean', 'old',   1),
      ('arkolink', '2003', 'm-draft-only','draft', 1);

    INSERT INTO member_connections(provider, external_id, owner_member_id, linked_at) VALUES
      ('arkolink', '2002', 'm-pub-conn', 2);

    -- Cards across tags (localized / uppercase / whitespace) and statuses
    INSERT INTO cards(id, source_role_id, author_num_id, tags, registered_at, last_synced_at, provider, status, approved_hosted_role_id) VALUES
      (100101, 'role-r18g-src',      9001, '[" R18G ", "劇情"]',            1, 1, 'arkolink', 'approved', 'role-r18g-hosted'),
      (100102, 'role-hc-jp',         9002, '["ハード"]',                    1, 1, 'arkolink', 'approved', NULL),
      (100103, 'role-both-kr',       2002, '["r18g", "하드코어"]',           1, 1, 'arkolink', 'approved', NULL),
      (100104, 'role-hc-ident',      2001, '["重口味"]',                    1, 1, 'arkolink', 'approved', NULL),
      (100105, 'role-draft-r18g',    2003, '["R18G"]',                      1, 1, 'arkolink', 'unlisted', NULL),
      (100106, 'role-rej-hc',        2003, '["hardcore"]',                  1, 1, 'arkolink', 'rejected', NULL),
      (100107, 'role-loli-only',     9007, '["萝莉", "劇情"]',              1, 1, 'arkolink', 'approved', NULL),
      (100108, 'role-unshared',      2003, '["R18G"]',                      1, 1, 'arkolink', 'unshared', NULL),
      (100109, 'role-copy-indexed',  9009, '["R18G"]',                      1, 1, 'arkolink', 'unlisted', NULL),
      (100110, 'role-bad-json',      9010, '{not-json',                     1, 1, 'arkolink', 'approved', NULL);

    -- Work + older hosted revision + work copy for 100102 (hardcore), plus copy-indexed card 100109 -> original work role
    INSERT INTO works(id, member_id, source_provider, source_role_id, created_at) VALUES
      ('work-r18g',       'm-pub-work', 'arkolink', 'role-r18g-src',     1),
      ('work-hc',         'm-pub-work', 'arkolink', 'role-hc-jp',        1),
      ('work-orig-owner', 'm-pub-work', 'arkolink', 'role-orig-source',  1);

    INSERT INTO hosting_versions(version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, state, created_at) VALUES
      ('ver-hc-1', 'work-hc', 'm-pub-work', 'op-1', 'role-hc-jp', 'arkolink', 'role-hc-rev1', 100102, 'ready', 1);

    INSERT INTO hosting_replicas(version_id, provider, source_role_id, hosted_revision_id, state, created_at) VALUES
      ('ver-hc-1', 'arkolink', 'role-hc-jp', 'role-hc-replica1', 'ready', 1);

    INSERT INTO work_copies(work_id, provider, external_id, role_id, updated_at) VALUES
      ('work-hc',         'arkolink', 9002, 'role-hc-copy1',     1),
      ('work-orig-owner', 'arkolink', 9009, 'role-copy-indexed', 1);

    -- Conversations (Rule 2: sent >= 1 message)
    INSERT INTO member_conversations(member_id, provider, role_id, conversation_id, created_at, updated_at) VALUES
      ('m-chat-r18g',      'arkolink', 'role-r18g-hosted',  'conv-1', 1, 1),
      ('m-chat-hc-hosted', 'arkolink', 'role-hc-replica1',  'conv-2', 1, 1),
      ('m-chat-hc-copy',   'arkolink', 'role-hc-copy1',     'conv-3', 1, 1),
      ('m-chat-orig-role', 'arkolink', 'role-orig-source',  'conv-6', 1, 1),
      ('m-normal-only',    'arkolink', 'role-loli-only',    'conv-4', 1, 1),
      ('m-manual-hc',      'arkolink', 'role-r18g-src',     'conv-5', 1, 1);

    -- Favorites (Rule 3)
    INSERT INTO member_favorites(member_id, card_id, created_at) VALUES
      ('m-fav-r18g',    100101, 1),
      ('m-fav-both',    100103, 1),
      ('m-normal-only', 100107, 1);
  `);
}

test("LOCKABLE_TAG_ALIASES matches shared/tag-catalog.ts, classifyCardTags handles aliases/malformed JSON, and wrangler.toml exposes D1 DB database_id", () => {
  const catalog = readFileSync(new URL("../shared/tag-catalog.ts", import.meta.url), "utf8");
  assert.match(catalog, /t\("r18g",\s*"R18G",\s*"R18G",\s*"R18G",\s*"R18G",\s*"R18G"/);
  assert.match(catalog, /t\("hardcore",\s*"重口味",\s*"重口味",\s*"Hardcore",\s*"ハード",\s*"하드코어"/);
  assert.deepEqual(LOCKABLE_TAG_ALIASES.r18g, ["r18g"]);
  assert.deepEqual(LOCKABLE_TAG_ALIASES.hardcore, ["hardcore", "重口味", "ハード", "하드코어"]);
  assert.deepEqual(classifyCardTags('[" R18G ", "하드코어"]'), { isR18g: true, isHardcore: true });
  assert.deepEqual(classifyCardTags('["萝莉"]'), { isR18g: false, isHardcore: false });
  assert.deepEqual(classifyCardTags('{not-json'), { isR18g: false, isHardcore: false });
  assert.deepEqual(classifyCardTags('[["R18G"]]'), { isR18g: false, isHardcore: false });
  assert.deepEqual(classifyCardTags('[{"toString":0}]'), { isR18g: false, isHardcore: false });
  assert.match(readD1DatabaseId(), /^[0-9a-f-]{36}$/);
});

test("computes all 5 rules accurately via bounded member-range batching, preserves concurrent unlocks across apply & restore, supports snapshot readback and idempotency", async () => {
  // 1. Pre-migration dry-run (before discovery_tag_unlocks adds unlocked_tags column)
  const preDb = makeMemoryDb({ withDiscoveryTagMigration: false });
  try {
    const baselineMembers = Number(preDb.prepare("SELECT COUNT(*) AS n FROM members").get().n);
    seedFixture(preDb);
    const plan = await computePlan(makeAdapter(preDb), {
      cardBatchSize: 3,
      memberBatchSize: 4,
      readLimit: 3,
      pauseMs: 0,
    });
    assert.equal(plan.summary.hasUnlockedTagsColumn, false);
    assert.equal(plan.summary.totalMembers, baselineMembers + 13);
    assert.equal(plan.summary.rules.r18g.chatted, 3); // m-chat-r18g, m-chat-orig-role, m-manual-hc
    assert.equal(plan.summary.rules.r18g.favorited, 2); // m-fav-r18g, m-fav-both
    assert.equal(plan.summary.rules.r18g.published, 2); // m-pub-work, m-pub-conn
    assert.equal(plan.summary.rules.r18g.union, 7);

    assert.equal(plan.summary.rules.hardcore.chatted, 2); // m-chat-hc-hosted, m-chat-hc-copy
    assert.equal(plan.summary.rules.hardcore.favorited, 1); // m-fav-both
    assert.equal(plan.summary.rules.hardcore.published, 3); // m-pub-work, m-pub-conn, m-pub-ident
    assert.equal(plan.summary.rules.hardcore.union, 6);

    const eligibleIds = new Set(plan.entries.map(e => e.memberId));
    assert.equal(eligibleIds.has("m-draft-only"), false);
    assert.equal(eligibleIds.has("m-normal-only"), false);
    assert.equal(eligibleIds.has("m-new-clean"), false);
    assert.equal(eligibleIds.has("m-chat-orig-role"), true); // copy-indexed card resolves original role chat
    assert.equal(eligibleIds.has("m-fav-both"), true); // CN / show_nsfw=0 still stores unlock; read gate enforces adult policy
    assert.equal(plan.summary.combined.totalEligible, 10);
    assert.equal(plan.summary.combined.both, 3);
    assert.equal(plan.summary.combined.r18gOnly, 4);
    assert.equal(plan.summary.combined.hardcoreOnly, 3);
    assert.equal(plan.summary.writes.pendingUpdates, 10);
    assert.ok(plan.summary.queryCount > 5);
    assert.ok(plan.summary.maxQueryRowsRead <= 4);
  } finally {
    preDb.close();
  }

  // 2. Post-migration streaming apply + preserve pre-existing AND intervening manual unlocks + snapshot readback + idempotent re-run + safe restore
  const db = makeMemoryDb({ withDiscoveryTagMigration: true });
  const tmpDir = mkdtempSync(join(tmpdir(), "tag-unlock-backfill-"));
  const snapshotPath = join(tmpDir, "snapshot.json");
  try {
    seedFixture(db);
    db.exec(`UPDATE members SET unlocked_tags='{"hardcore":true}' WHERE id='m-manual-hc'`);
    db.exec(`UPDATE members SET unlocked_tags='{"r18g":true}' WHERE id='m-fav-r18g'`);

    const adapter = makeAdapter(db);
    const firstPlan = await computePlan(adapter, { cardBatchSize: 3, memberBatchSize: 4, readLimit: 3, pauseMs: 0 });
    assert.equal(firstPlan.summary.hasUnlockedTagsColumn, true);
    assert.equal(firstPlan.summary.writes.alreadySatisfied, 1); // m-fav-r18g
    assert.equal(firstPlan.summary.writes.pendingUpdates, 9);

    const applied = await applyBackfill(adapter, {
      mode: "local",
      scope: "memory-test:db-1",
      snapshotPath,
      cardBatchSize: 3,
      memberBatchSize: 4,
      readLimit: 3,
      batchSize: 3,
      pauseMs: 0,
    });
    assert.equal(applied.updated, 9);
    assert.equal(applied.skipped, 0);
    assert.equal(applied.alreadySatisfied, 1);
    assert.equal(applied.totalEligible, 10);
    assert.equal(statSync(snapshotPath).mode & 0o777, 0o600);

    // Pre-existing manual unlock preserved via json_patch
    assert.deepEqual(
      JSON.parse(db.prepare("SELECT unlocked_tags FROM members WHERE id='m-manual-hc'").get().unlocked_tags),
      { hardcore: true, r18g: true },
    );

    // Clean/draft/normal accounts remain locked '{}'
    for (const untouched of ["m-draft-only", "m-normal-only", "m-new-clean"]) {
      assert.equal(db.prepare("SELECT unlocked_tags FROM members WHERE id=?").get(untouched).unlocked_tags, "{}");
    }

    // Both live and snapshot-scoped readback pass 100%
    const rbLive = await readbackBackfill(adapter, { cardBatchSize: 3, memberBatchSize: 4, readLimit: 3, pauseMs: 0 });
    assert.equal(rbLive.source, "live");
    assert.equal(rbLive.totalEligible, 10);
    assert.equal(rbLive.verified, 10);
    assert.equal(rbLive.missing, 0);

    const rbSnap = await readbackBackfill(adapter, { mode: "local", scope: "memory-test:db-1", snapshotPath, pauseMs: 0 });
    assert.equal(rbSnap.source, "snapshot");
    assert.equal(rbSnap.totalEligible, 9);
    assert.equal(rbSnap.verified, 9);
    assert.equal(rbSnap.missing, 0);

    // Idempotency: second apply writes 0 rows
    const snapshotPath2 = join(tmpDir, "snapshot-2.json");
    const second = await applyBackfill(adapter, {
      mode: "local",
      scope: "memory-test:db-1",
      snapshotPath: snapshotPath2,
      cardBatchSize: 3,
      memberBatchSize: 4,
      readLimit: 3,
      batchSize: 3,
      pauseMs: 0,
    });
    assert.equal(second.updated, 0);
    assert.equal(second.alreadySatisfied, 10);

    // Simulate an intervening concurrent unlock AFTER backfill: m-chat-r18g manually unlocks hardcore
    db.exec(`UPDATE members SET unlocked_tags=json_patch(unlocked_tags, '{"hardcore":true}') WHERE id='m-chat-r18g'`);

    // Restore removes ONLY backfill-applied keys and PRESERVES both pre-existing and intervening manual unlocks
    const restored = await restoreSnapshot(adapter, {
      mode: "local",
      scope: "memory-test:db-1",
      snapshotPath,
      batchSize: 3,
      pauseMs: 0,
    });
    assert.equal(restored.restored, 9);
    assert.deepEqual(
      JSON.parse(db.prepare("SELECT unlocked_tags FROM members WHERE id='m-chat-r18g'").get().unlocked_tags),
      { hardcore: true },
    );
    assert.deepEqual(
      JSON.parse(db.prepare("SELECT unlocked_tags FROM members WHERE id='m-manual-hc'").get().unlocked_tags),
      { hardcore: true },
    );
    assert.equal(db.prepare("SELECT unlocked_tags FROM members WHERE id='m-fav-r18g'").get().unlocked_tags, '{"r18g":true}');
    assert.equal(db.prepare("SELECT unlocked_tags FROM members WHERE id='m-chat-hc-hosted'").get().unlocked_tags, "{}");
  } finally {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("enforces strict per-query row caps, zero json_each, zero temp B-trees, and exact multi-page cursor pagination across skewed conversations and favorites", async () => {
  const db = makeMemoryDb({ withDiscoveryTagMigration: true });
  try {
    // Seed 12 cards (3 tagged with dense favorites) and 15 members including a power user with 11 conversations
    for (let i = 1; i <= 12; i++) {
      const cardId = 100200 + i;
      const tags = i === 2 ? '["R18G"]' : i === 5 ? '["重口味"]' : i === 9 ? '["r18g","hardcore"]' : '["劇情"]';
      db.prepare(`INSERT INTO cards(id, source_role_id, author_num_id, tags, registered_at, last_synced_at, provider, status)
        VALUES (?, ?, ?, ?, 1, 1, 'arkolink', 'approved')`).run(cardId, `role-${i}`, 8000 + i, tags);
    }
    for (let i = 1; i <= 15; i++) {
      const id = `mem-${String(i).padStart(3, "0")}`;
      db.prepare(`INSERT INTO members(id, handle, created_at, show_nsfw) VALUES (?, ?, 1, 1)`).run(id, `h${i}`);
    }
    // Power user mem-003 has 11 conversations (exceeding readLimit=4), with the matching R18G role as the 11th!
    for (let j = 1; j <= 10; j++) {
      db.prepare(`INSERT INTO member_conversations(member_id, provider, role_id, conversation_id, created_at, updated_at)
        VALUES ('mem-003', 'arkolink', ?, ?, 1, 1)`).run(`role-filler-${String(j).padStart(2, "0")}`, `c-f-${j}`);
    }
    db.prepare(`INSERT INTO member_conversations(member_id, provider, role_id, conversation_id, created_at, updated_at)
      VALUES ('mem-003', 'arkolink', 'role-2', 'c-match-r18g', 1, 1)`).run();
    // Another member mem-004 in the SAME member batch has a matching hardcore conversation
    db.prepare(`INSERT INTO member_conversations(member_id, provider, role_id, conversation_id, created_at, updated_at)
      VALUES ('mem-004', 'arkolink', 'role-5', 'c-match-hc', 1, 1)`).run();
    // Dense favorites on card 100202 (7 members, exceeding favLimit=3) and card 100209 (4 members)
    for (let i = 5; i <= 11; i++) {
      db.prepare(`INSERT INTO member_favorites(member_id, card_id, created_at) VALUES (?, 100202, 1)`).run(`mem-${String(i).padStart(3, "0")}`);
    }
    for (let i = 10; i <= 13; i++) {
      db.prepare(`INSERT INTO member_favorites(member_id, card_id, created_at) VALUES (?, 100209, 1)`).run(`mem-${String(i).padStart(3, "0")}`);
    }
    // Insert work + 7 hosting_versions (4 NULL submission_id + 3 non-NULL submission_id, incl. a retired pre-adoption source_role_id)
    // to exercise multi-page hosting_versions pagination (favLimit=3) and work-adoption lineage!
    db.prepare(`INSERT INTO works(id, member_id, source_provider, source_role_id, created_at)
      VALUES ('work-dense', 'mem-001', 'arkolink', 'role-5', 1)`).run();
    for (let v = 1; v <= 4; v++) {
      db.prepare(`INSERT INTO hosting_versions(version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, state, submission_id, created_at)
        VALUES (?, 'work-dense', 'mem-001', ?, ?, 'arkolink', ?, 100205, 'ready', NULL, 1)`).run(
        `ver-null-${v}`, `op-n-${v}`, v === 4 ? "role-retired-pre-adopt" : "role-5", `rev-null-${v}`,
      );
    }
    for (let v = 1; v <= 3; v++) {
      db.prepare(`INSERT INTO hosting_versions(version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, state, submission_id, created_at)
        VALUES (?, 'work-dense', 'mem-001', ?, 'role-5', 'arkolink', ?, 100205, 'ready', ?, 1)`).run(
        `ver-sub-${v}`, `op-s-${v}`, `rev-sub-${v}`, `sub-${v}`,
      );
    }
    // mem-014 chatted with the retired pre-adoption source_role_id; mem-015 chatted with the 3rd non-NULL hosted revision
    db.prepare(`INSERT INTO member_conversations(member_id, provider, role_id, conversation_id, created_at, updated_at)
      VALUES ('mem-014', 'arkolink', 'role-retired-pre-adopt', 'c-retired', 1, 1),
             ('mem-015', 'arkolink', 'rev-sub-3', 'c-revsub3', 1, 1)`).run();

    // Insert orphaned rows whose member_id falls lexicographically INSIDE [mem-001, mem-015]
    db.exec("PRAGMA foreign_keys = OFF;");
    db.prepare(`INSERT INTO member_conversations(member_id, provider, role_id, conversation_id, created_at, updated_at)
      VALUES ('mem-003b-orphan', 'arkolink', 'role-2', 'c-orphan', 1, 1)`).run();
    db.prepare(`INSERT INTO member_favorites(member_id, card_id, created_at) VALUES ('mem-007b-orphan', 100202, 1)`).run();
    db.exec("PRAGMA foreign_keys = ON;");

    const observedQueries = [];
    const adapter = makeAdapter(db, {
      onQuery(sql, rows) {
        assert.equal(/\bjson_each\b/i.test(sql), false, `Query must not use json_each: ${sql}`);
        const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map(r => r.detail).join(" | ");
        assert.equal(/TEMP B-TREE/i.test(plan), false, `Unexpected TEMP B-TREE in: ${sql}\nPlan: ${plan}`);
        if (/FROM\s+member_conversations\b/i.test(sql)) {
          assert.match(plan, /SEARCH member_conversations USING COVERING INDEX/, `member_conversations must use covering index seek: ${plan}`);
          assert.ok(rows.length <= 4, `member_conversations query returned ${rows.length} > readLimit 4`);
        }
        if (/FROM\s+member_favorites\b/i.test(sql)) {
          assert.match(plan, /SEARCH member_favorites USING INDEX member_favorites_card/, `member_favorites must use card index: ${plan}`);
          assert.ok(rows.length <= 3, `member_favorites query returned ${rows.length} > favLimit 3`);
        }
        if (/FROM\s+(hosting_versions|hosting_replicas|work_copies)\b/i.test(sql)) {
          assert.ok(rows.length <= 3, `lineage query returned ${rows.length} > favLimit 3: ${sql}`);
        }
        if (/FROM\s+cards\b/i.test(sql)) {
          assert.ok(rows.length <= 4, `cards query returned ${rows.length} > cardBatchSize 4`);
        }
        if (/FROM\s+members\b/i.test(sql)) {
          assert.ok(rows.length <= 3, `members query returned ${rows.length} > memberBatchSize 3`);
        }
        observedQueries.push({ sql, count: rows.length, plan });
      },
    });

    const plan = await computePlan(adapter, {
      cardBatchSize: 4,
      memberBatchSize: 3,
      readLimit: 4,
      favLimit: 3,
      pauseMs: 0,
    });

    const byId = new Map(plan.entries.map(e => [e.memberId, e.expectedKeys]));
    assert.deepEqual(byId.get("mem-001"), ["hardcore"]); // published work-dense (card 100205)
    assert.deepEqual(byId.get("mem-003"), ["r18g"]);
    assert.deepEqual(byId.get("mem-004"), ["hardcore"]);
    for (let i = 5; i <= 9; i++) {
      assert.deepEqual(byId.get(`mem-${String(i).padStart(3, "0")}`), ["r18g"]);
    }
    for (let i = 10; i <= 13; i++) {
      assert.deepEqual(byId.get(`mem-${String(i).padStart(3, "0")}`), ["r18g", "hardcore"]);
    }
    assert.deepEqual(byId.get("mem-014"), ["hardcore"]); // retired pre-adoption source_role_id
    assert.deepEqual(byId.get("mem-015"), ["hardcore"]); // non-NULL submission_id version past favLimit
    assert.equal(byId.has("mem-003b-orphan"), false);
    assert.equal(byId.has("mem-007b-orphan"), false);
    assert.equal(byId.has("mem-002"), false);
    assert.equal(plan.summary.combined.totalEligible, 14);
    assert.ok(plan.summary.maxQueryRowsRead <= 4);
    assert.ok(observedQueries.some(q => /\(member_id,\s*provider,\s*role_id\)\s*>/i.test(q.sql)), "Must exercise multi-page conversation cursor");
    assert.ok(observedQueries.some(q => /card_id\s*=\s*100202\s+AND\s+rowid\s*>/i.test(q.sql)), "Must exercise multi-page favorite cursor");
    assert.ok(observedQueries.some(q => /submission_id\s+IS\s+NULL\s+AND\s+rowid\s*>/i.test(q.sql)), "Must exercise multi-page hosting_versions NULL cursor");
  } finally {
    db.close();
  }
});

test("supports dry-run --plan -> apply --plan --snapshot without re-scanning conversations, while re-checking live unlocked_tags and skipping deleted members", async () => {
  const db = makeMemoryDb({ withDiscoveryTagMigration: true });
  const tmpDir = mkdtempSync(join(tmpdir(), "tag-unlock-plan-"));
  const planPath = join(tmpDir, "plan.json");
  const snapshotPath = join(tmpDir, "snapshot.json");
  try {
    seedFixture(db);
    const baseAdapter = makeAdapter(db);
    const computed = await computePlan(baseAdapter, { cardBatchSize: 5, memberBatchSize: 5, readLimit: 10, pauseMs: 0 });
    writePlanFile(planPath, { mode: "local", scope: "memory-test:db-plan", entries: computed.entries });
    assert.equal(statSync(planPath).mode & 0o777, 0o600);

    // Refuses to overwrite existing plan file
    assert.throws(
      () => writePlanFile(planPath, { mode: "local", scope: "memory-test:db-plan", entries: computed.entries }),
      /EEXIST/,
    );

    // Simulate concurrent changes between dry-run --plan and apply --plan:
    // 1. m-manual-hc manually unlocks hardcore
    // 2. m-fav-r18g manually unlocks r18g (already satisfied)
    // 3. m-pub-ident deletes account
    db.exec(`UPDATE members SET unlocked_tags='{"hardcore":true}' WHERE id='m-manual-hc'`);
    db.exec(`UPDATE members SET unlocked_tags='{"r18g":true}' WHERE id='m-fav-r18g'`);
    db.exec(`DELETE FROM members WHERE id='m-pub-ident'`);

    // Assert apply --plan NEVER scans cards or member_conversations!
    const applyAdapter = makeAdapter(db, {
      onQuery(sql) {
        assert.equal(/\bFROM\s+(cards|member_conversations|member_favorites)\b/i.test(sql), false, `apply --plan must not re-scan source tables: ${sql}`);
      },
    });

    // Rejects mismatched scope
    await assert.rejects(
      () => applyBackfill(applyAdapter, {
        mode: "local",
        scope: "memory-test:wrong-db",
        planPath,
        snapshotPath: join(tmpDir, "bad-scope.json"),
        batchSize: 3,
        pauseMs: 0,
      }),
      /does not match/i,
    );

    const applied = await applyBackfill(applyAdapter, {
      mode: "local",
      scope: "memory-test:db-plan",
      planPath,
      snapshotPath,
      batchSize: 3,
      pauseMs: 0,
    });
    assert.equal(applied.source, "plan");
    assert.equal(applied.updated, 8); // 10 planned - 1 alreadySatisfied (m-fav-r18g) - 1 deleted (m-pub-ident)
    assert.equal(applied.alreadySatisfied, 1);
    assert.equal(applied.missingMembers, 1);
    assert.equal(applied.skipped, 0);

    // Preserved manual unlock on m-manual-hc
    assert.deepEqual(
      JSON.parse(db.prepare("SELECT unlocked_tags FROM members WHERE id='m-manual-hc'").get().unlocked_tags),
      { hardcore: true, r18g: true },
    );

    // Snapshot readback passes 100%
    const rb = await readbackBackfill(baseAdapter, { mode: "local", scope: "memory-test:db-plan", snapshotPath, pauseMs: 0 });
    assert.equal(rb.verified, 8);
    assert.equal(rb.missing, 0);

    // Rejects malformed / duplicate plan entries
    const dupPlan = join(tmpDir, "dup-plan.json");
    writeFileSync(dupPlan, JSON.stringify({
      version: 1,
      mode: "local",
      scope: "memory-test:db-plan",
      entries: [
        { memberId: "m-fav-r18g", expectedKeys: ["r18g"] },
        { memberId: "m-fav-r18g", expectedKeys: ["r18g"] },
      ],
    }));
    await assert.rejects(
      () => applyBackfill(applyAdapter, {
        mode: "local",
        scope: "memory-test:db-plan",
        planPath: dupPlan,
        snapshotPath: join(tmpDir, "dup-snap.json"),
      }),
      /duplicate/i,
    );
  } finally {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("supports same-snapshot --resume after mid-run interruption for both --plan and live-stream modes, reconciling committed and uncommitted inFlightEntries", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "tag-unlock-resume-"));
  try {
    // 1. --plan mode: interrupt after batch 1 (clean stop), then resume with same snapshot; also test already-committed & uncommitted inFlightEntries
    const db1 = makeMemoryDb({ withDiscoveryTagMigration: true });
    try {
      seedFixture(db1);
      const base1 = makeAdapter(db1);
      const planPath1 = join(tmpDir, "plan1.json");
      const snapPath1 = join(tmpDir, "snap1.json");
      const computed = await computePlan(base1, { cardBatchSize: 5, memberBatchSize: 5, readLimit: 10, pauseMs: 0 });
      writePlanFile(planPath1, { mode: "local", scope: "memory-test:resume-1", entries: computed.entries });

      // Simulate SIGKILL right after batch 2 commits to D1 (before batch 2 readback!)
      let execCalls = 0;
      const killOnSecondWriteReadback = {
        query(sql) {
          if (execCalls === 2 && /SELECT id, unlocked_tags FROM members WHERE id IN/i.test(sql)) {
            throw new Error("simulated_sigkill_after_commit");
          }
          return base1.query(sql);
        },
        exec(sql) {
          execCalls++;
          return base1.exec(sql);
        },
      };
      await assert.rejects(
        () => applyBackfill(killOnSecondWriteReadback, {
          mode: "local",
          scope: "memory-test:resume-1",
          planPath: planPath1,
          snapshotPath: snapPath1,
          batchSize: 2,
          pauseMs: 0,
        }),
        /simulated_sigkill_after_commit/,
      );
      const midSnap = JSON.parse(readFileSync(snapPath1, "utf8"));
      assert.equal(midSnap.appliedEntries.length, 2);
      assert.equal(midSnap.inFlightEntries.length, 2); // committed on D1, not yet promoted!

      // Without --resume, reusing same snapshot still refuses with EEXIST
      await assert.rejects(
        () => applyBackfill(base1, {
          mode: "local",
          scope: "memory-test:resume-1",
          planPath: planPath1,
          snapshotPath: snapPath1,
          batchSize: 2,
          pauseMs: 0,
        }),
        /EEXIST/,
      );

      // With --resume and wrong scope, refuses before touching D1
      await assert.rejects(
        () => applyBackfill(base1, {
          mode: "local",
          scope: "memory-test:wrong-scope",
          planPath: planPath1,
          snapshotPath: snapPath1,
          resume: true,
          batchSize: 2,
          pauseMs: 0,
        }),
        /does not match/i,
      );

      // With --resume and matching scope: reconciles the 2 committed inFlight entries, finishes remaining 6 in SAME snapshot
      const resumed1 = await applyBackfill(base1, {
        mode: "local",
        scope: "memory-test:resume-1",
        planPath: planPath1,
        snapshotPath: snapPath1,
        resume: true,
        batchSize: 2,
        pauseMs: 0,
      });
      assert.equal(resumed1.resumed, true);
      assert.equal(resumed1.resumedFromApplied, 2);
      assert.equal(resumed1.reconciledInFlight, 2);
      assert.equal(resumed1.updated, 6);
      assert.equal(resumed1.totalApplied, 10);
      assert.equal(resumed1.skipped, 0);

      // Single snapshot verifies ALL 10 and restores ALL 10!
      const rb1 = await readbackBackfill(base1, { mode: "local", scope: "memory-test:resume-1", snapshotPath: snapPath1, pauseMs: 0 });
      assert.equal(rb1.totalEligible, 10);
      assert.equal(rb1.verified, 10);
      assert.equal(rb1.missing, 0);
      assert.equal(rb1.inFlightCount, 0);

      // Idempotent second --resume writes 0 rows and keeps all 10 entries
      const idemResume = await applyBackfill(base1, {
        mode: "local",
        scope: "memory-test:resume-1",
        planPath: planPath1,
        snapshotPath: snapPath1,
        resume: true,
        batchSize: 2,
        pauseMs: 0,
      });
      assert.equal(idemResume.updated, 0);
      assert.equal(idemResume.totalApplied, 10);

      const rest1 = await restoreSnapshot(base1, { mode: "local", scope: "memory-test:resume-1", snapshotPath: snapPath1, batchSize: 3, pauseMs: 0 });
      assert.equal(rest1.restored, 10);
      const afterRest1 = await computePlan(base1, { pauseMs: 0 });
      assert.equal(afterRest1.summary.writes.pendingUpdates, 10);
    } finally {
      db1.close();
    }

    // 2. Live-stream mode (no --plan): interrupt between batches + uncommitted inFlightEntry, then --resume skips completed members!
    const db2 = makeMemoryDb({ withDiscoveryTagMigration: true });
    try {
      seedFixture(db2);
      const base2 = makeAdapter(db2);
      const snapPath2 = join(tmpDir, "snap2.json");

      let writeBatchesDone = 0;
      let stopped = false;
      const stopAfterFirstWriteBatch = {
        query(sql) {
          if (stopped) throw new Error("simulated_sigkill_between_batches");
          const res = base2.query(sql);
          if (writeBatchesDone === 1 && /SELECT id, unlocked_tags FROM members WHERE id IN/i.test(sql)) {
            stopped = true;
          }
          return res;
        },
        exec(sql) {
          if (stopped) throw new Error("simulated_sigkill_between_batches");
          writeBatchesDone++;
          return base2.exec(sql);
        },
      };
      await assert.rejects(
        () => applyBackfill(stopAfterFirstWriteBatch, {
          mode: "local",
          scope: "memory-test:resume-2",
          snapshotPath: snapPath2,
          cardBatchSize: 5,
          memberBatchSize: 4,
          readLimit: 4,
          batchSize: 2,
          pauseMs: 0,
        }),
        /simulated_sigkill_between_batches/,
      );
      const snapMid2 = JSON.parse(readFileSync(snapPath2, "utf8"));
      assert.equal(snapMid2.appliedEntries.length, 2);
      assert.ok(snapMid2.lastMemberId);
      // Also simulate an uncommitted inFlight entry left by SIGKILL before D1 write committed!
      snapMid2.inFlightEntries = [{ memberId: "m-pub-work", before: "{}", appliedKeys: ["r18g", "hardcore"] }];
      writeFileSync(snapPath2, JSON.stringify(snapMid2, null, 2) + "\n", { mode: 0o600 });

      // Resume in live-stream mode: assert Phase B starts directly at WHERE id > lastMemberId!
      const memberQueriesOnResume = [];
      const resumeAdapter2 = makeAdapter(db2, {
        onQuery(sql) {
          if (/FROM\s+members\b/i.test(sql) && /ORDER BY id ASC/i.test(sql)) {
            memberQueriesOnResume.push(sql);
          }
        },
      });
      const resumed2 = await applyBackfill(resumeAdapter2, {
        mode: "local",
        scope: "memory-test:resume-2",
        snapshotPath: snapPath2,
        resume: true,
        cardBatchSize: 5,
        memberBatchSize: 4,
        readLimit: 4,
        batchSize: 2,
        pauseMs: 0,
      });
      assert.equal(resumed2.resumed, true);
      assert.equal(resumed2.resumedFromApplied, 2);
      assert.equal(resumed2.updated, 8);
      assert.equal(resumed2.totalApplied, 10);
      assert.match(memberQueriesOnResume[0], new RegExp(`WHERE id > '${snapMid2.lastMemberId}'`));

      const rb2 = await readbackBackfill(base2, { mode: "local", scope: "memory-test:resume-2", snapshotPath: snapPath2, pauseMs: 0 });
      assert.equal(rb2.verified, 10);
      assert.equal(rb2.missing, 0);

      const rest2 = await restoreSnapshot(base2, { mode: "local", scope: "memory-test:resume-2", snapshotPath: snapPath2, batchSize: 3, pauseMs: 0 });
      assert.equal(rest2.restored, 10);
    } finally {
      db2.close();
    }

    // 3. Skipped stuck row is persisted immediately, not lost on --resume, and clears once fixed
    const dbSkip = makeMemoryDb({ withDiscoveryTagMigration: true });
    try {
      seedFixture(dbSkip);
      dbSkip.exec(`CREATE TRIGGER fail_once BEFORE UPDATE ON members WHEN NEW.id='m-pub-ident' BEGIN SELECT RAISE(ABORT,'stuck'); END;`);
      const snapSkip = join(tmpDir, "snap-skip.json");
      const baseSkip = makeAdapter(dbSkip);
      const firstRun = await applyBackfill(baseSkip, {
        mode: "local",
        scope: "memory-test:resume-skip",
        snapshotPath: snapSkip,
        batchSize: 3,
        memberBatchSize: 5,
        pauseMs: 0,
      });
      assert.equal(firstRun.skipped, 1);
      assert.equal(firstRun.updated, 9);
      const skipSidecar1 = JSON.parse(readFileSync(`${snapSkip}.skipped.json`, "utf8"));
      assert.equal(skipSidecar1.skipped.length, 1);

      // Fix the stuck row and re-run with --resume on the SAME snapshot -> retries m-pub-ident, reaches 10/10, clears skipped!
      dbSkip.exec(`DROP TRIGGER fail_once;`);
      const secondRun = await applyBackfill(baseSkip, {
        mode: "local",
        scope: "memory-test:resume-skip",
        snapshotPath: snapSkip,
        resume: true,
        batchSize: 3,
        memberBatchSize: 5,
        pauseMs: 0,
      });
      assert.equal(secondRun.skipped, 0);
      assert.equal(secondRun.updated, 1);
      assert.equal(secondRun.totalApplied, 10);
      const rbSkip = await readbackBackfill(baseSkip, { mode: "local", scope: "memory-test:resume-skip", snapshotPath: snapSkip, pauseMs: 0 });
      assert.equal(rbSkip.verified, 10);
      assert.equal(rbSkip.missing, 0);
    } finally {
      dbSkip.close();
    }

    // 4. --resume rejects non-existent snapshot file
    const db3 = makeMemoryDb({ withDiscoveryTagMigration: true });
    try {
      await assert.rejects(
        () => applyBackfill(makeAdapter(db3), {
          mode: "local",
          scope: "s",
          snapshotPath: join(tmpDir, "missing-snap.json"),
          resume: true,
        }),
        /does not exist/i,
      );
    } finally {
      db3.close();
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("handles pre-migration refusal, thrown readback abort, single-row skip without touching skipped rows on restore, malformed JSON repair, empty DB, and error sanitization", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "tag-unlock-err-"));
  try {
    // 1. Refuses apply before discovery_tag_unlocks migration (and does not leave snapshot behind)
    const preDb = makeMemoryDb({ withDiscoveryTagMigration: false });
    try {
      seedFixture(preDb);
      await assert.rejects(
        () => applyBackfill(makeAdapter(preDb), { mode: "local", scope: "s", snapshotPath: join(tmpDir, "s0.json") }),
        /discovery_tag_unlocks/,
      );
    } finally {
      preDb.close();
    }

    // 2. Stops immediately on readback mismatch
    const db1 = makeMemoryDb({ withDiscoveryTagMigration: true });
    try {
      seedFixture(db1);
      const base = makeAdapter(db1);
      const brokenWrite = {
        query: (sql) => base.query(sql),
        exec: () => ({ changes: 0, rowsWritten: 0 }),
      };
      await assert.rejects(
        () => applyBackfill(brokenWrite, { mode: "local", scope: "s", snapshotPath: join(tmpDir, "s1.json"), batchSize: 2, memberBatchSize: 5 }),
        /readback/i,
      );
      // Snapshot must record 0 applied entries since batch 1 failed readback
      const snap1 = JSON.parse(readFileSync(join(tmpDir, "s1.json"), "utf8"));
      assert.equal(snap1.appliedEntries.length, 0);
    } finally {
      db1.close();
    }

    // 3. Thrown readback query aborts instead of falling into single-row skip fallback,
    //    AND write-ahead inFlightEntries allows restoreSnapshot to roll back the committed write!
    const dbReadErr = makeMemoryDb({ withDiscoveryTagMigration: true });
    try {
      seedFixture(dbReadErr);
      const base = makeAdapter(dbReadErr);
      let wrote = false;
      const failReadAfterWrite = {
        query(sql) {
          if (wrote) throw new Error("transient_read_failure");
          return base.query(sql);
        },
        exec(sql) {
          wrote = true;
          return base.exec(sql);
        },
      };
      const snapReadErr = join(tmpDir, "s-readerr.json");
      await assert.rejects(
        () => applyBackfill(failReadAfterWrite, { mode: "local", scope: "s", snapshotPath: snapReadErr, batchSize: 2, memberBatchSize: 5 }),
        /transient_read_failure/,
      );
      const savedErrSnap = JSON.parse(readFileSync(snapReadErr, "utf8"));
      assert.equal(savedErrSnap.appliedEntries.length, 0);
      assert.ok(savedErrSnap.inFlightEntries.length > 0, "Write-ahead inFlightEntries must capture committed batch before readback");
      const rbUndo = await restoreSnapshot(base, { mode: "local", scope: "s", snapshotPath: snapReadErr, batchSize: 2 });
      assert.equal(rbUndo.restored, savedErrSnap.inFlightEntries.length);
      for (const e of savedErrSnap.inFlightEntries) {
        assert.equal(dbReadErr.prepare("SELECT unlocked_tags FROM members WHERE id=?").get(e.memberId).unlocked_tags, "{}");
      }
    } finally {
      dbReadErr.close();
    }

    // 4. Repairs malformed / non-object JSON, exercises multi-row -> single-row fallback (batchSize: 3) skipping stuck row,
    //    and restore never touches skipped rows
    const db3 = makeMemoryDb({ withDiscoveryTagMigration: true });
    try {
      seedFixture(db3);
      db3.exec(`UPDATE members SET unlocked_tags='{broken' WHERE id='m-chat-r18g'`);
      db3.exec(`UPDATE members SET unlocked_tags='[]' WHERE id='m-fav-r18g'`);
      db3.exec(`CREATE TRIGGER fail_single_row BEFORE UPDATE ON members WHEN NEW.id='m-pub-ident' BEGIN SELECT RAISE(ABORT,'stuck_single'); END;`);
      const snap3 = join(tmpDir, "s3.json");
      const res3 = await applyBackfill(makeAdapter(db3), { mode: "local", scope: "s:db", snapshotPath: snap3, batchSize: 3, memberBatchSize: 5 });
      assert.equal(res3.skipped, 1);
      assert.equal(res3.updated, 9);
      assert.deepEqual(JSON.parse(db3.prepare("SELECT unlocked_tags FROM members WHERE id='m-chat-r18g'").get().unlocked_tags), { r18g: true });
      assert.deepEqual(JSON.parse(db3.prepare("SELECT unlocked_tags FROM members WHERE id='m-fav-r18g'").get().unlocked_tags), { r18g: true });
      const skipped3 = JSON.parse(readFileSync(`${snap3}.skipped.json`, "utf8"));
      assert.equal(skipped3.skipped.length, 1);
      assert.equal(skipped3.skipped[0].memberId, "m-pub-ident");

      // Restore rejects wrong scope/DB-ID and invalid batchSize
      await assert.rejects(
        () => restoreSnapshot(makeAdapter(db3), { mode: "local", scope: "s:other-db", snapshotPath: snap3 }),
        /does not match/i,
      );
      await assert.rejects(
        () => restoreSnapshot(makeAdapter(db3), { mode: "local", scope: "s:db", snapshotPath: snap3, batchSize: 0 }),
        /batch-size/i,
      );

      // Restore succeeds WITHOUT hitting fail_single_row trigger (proving skipped row is untouched!)
      const restored3 = await restoreSnapshot(makeAdapter(db3), { mode: "local", scope: "s:db", snapshotPath: snap3, batchSize: 2 });
      assert.equal(restored3.restored, 9);
    } finally {
      db3.close();
    }

    // 5. Empty DB succeeds cleanly
    const emptyDb = makeMemoryDb({ withDiscoveryTagMigration: true });
    try {
      const adapter = makeAdapter(emptyDb);
      const plan = await computePlan(adapter);
      assert.equal(plan.summary.combined.totalEligible, 0);
      const applied = await applyBackfill(adapter, { mode: "local", scope: "s", snapshotPath: join(tmpDir, "empty.json") });
      assert.equal(applied.updated, 0);
      assert.equal(applied.batches, 0);
      const rb = await readbackBackfill(adapter);
      assert.equal(rb.totalEligible, 0);
      assert.equal(rb.missing, 0);
    } finally {
      emptyDb.close();
    }

    // 6. Error sanitizer strips SQL / member IDs / raw provider notes
    const leaked = sanitizeWranglerError({
      status: 1,
      stdout: JSON.stringify({ error: { name: "APIError", code: 7500, notes: [{ text: "failed near member-secret-id-999" }] } }),
      message: "Command failed: npx wrangler ... WHERE id IN ('member-secret-id-999')",
    });
    assert.equal(leaked.message, "D1 APIError (code 7500).");
    assert.equal(leaked.message.includes("member-secret-id-999"), false);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI validates required flags and never leaks member IDs on dry-run", () => {
  const cwd = new URL("..", import.meta.url);
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "apply"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /snapshot/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "dry-run", "--snapshot", "/tmp/x"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /dry-run/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "readback", "--plan", "/tmp/x"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /plan/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "dry-run", "--member-batch-size", "9999"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /member-batch-size/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "dry-run", "--read-limit", "99999"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /read-limit/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "apply", "--plan", "", "--snapshot", "/tmp/x"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /non-empty/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "readback", "--snapshot", ""], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /non-empty/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "dry-run", "--resume"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /resume/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "readback", "--resume"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /resume/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "dry-run", "--remote"], {
      cwd,
      env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: "" },
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /CLOUDFLARE_ACCOUNT_ID/,
  );
});
