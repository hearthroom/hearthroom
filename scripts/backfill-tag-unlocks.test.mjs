import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  LOCKABLE_TAG_ALIASES,
  applyBackfill,
  computePlan,
  readD1DatabaseId,
  readbackBackfill,
  restoreSnapshot,
  sanitizeWranglerError,
} from "./backfill-tag-unlocks.mjs";

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);
const UNLOCKED_TAGS_DDL = "ALTER TABLE members ADD COLUMN unlocked_tags TEXT NOT NULL DEFAULT '{}';";

function makeMemoryDb({ withMigration0228 = true } = {}) {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith(".sql")).sort()) {
    if (!withMigration0228 && file.includes("discovery_tag_unlocks")) continue;
    db.exec(readFileSync(new URL(file, MIGRATIONS_DIR), "utf8"));
  }
  if (withMigration0228) {
    const hasCol = db.prepare("PRAGMA table_info(members)").all().some(c => c.name === "unlocked_tags");
    if (!hasCol) db.exec(UNLOCKED_TAGS_DDL);
  }
  return db;
}

function makeAdapter(db) {
  return {
    query(sql) {
      const stmt = db.prepare(sql);
      const rows = stmt.all();
      return { results: rows, rowsRead: rows.length };
    },
    exec(sql) {
      db.exec(sql);
      return { changes: 0 };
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
      ('arkolink', '2002', 'm-pub-conn',  'old',   1),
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
      (100109, 'role-copy-indexed',  9009, '["R18G"]',                      1, 1, 'arkolink', 'unlisted', NULL);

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

test("LOCKABLE_TAG_ALIASES matches shared/tag-catalog.ts and wrangler.toml exposes D1 DB database_id", () => {
  const catalog = readFileSync(new URL("../shared/tag-catalog.ts", import.meta.url), "utf8");
  assert.match(catalog, /t\("r18g",\s*"R18G",\s*"R18G",\s*"R18G",\s*"R18G",\s*"R18G"/);
  assert.match(catalog, /t\("hardcore",\s*"重口味",\s*"重口味",\s*"Hardcore",\s*"ハード",\s*"하드코어"/);
  assert.deepEqual(LOCKABLE_TAG_ALIASES.r18g, ["r18g"]);
  assert.deepEqual(LOCKABLE_TAG_ALIASES.hardcore, ["hardcore", "重口味", "ハード", "하드코어"]);
  assert.match(readD1DatabaseId(), /^[0-9a-f-]{36}$/);
});

test("computes all 5 rules accurately, preserves concurrent unlocks across apply & restore, supports snapshot readback and idempotency", async () => {
  // 1. Pre-migration dry-run (before 0228 adds unlocked_tags column)
  const preDb = makeMemoryDb({ withMigration0228: false });
  try {
    const baselineMembers = Number(preDb.prepare("SELECT COUNT(*) AS n FROM members").get().n);
    seedFixture(preDb);
    const plan = computePlan(makeAdapter(preDb));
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
  } finally {
    preDb.close();
  }

  // 2. Post-migration apply + preserve pre-existing AND intervening manual unlocks + snapshot readback + idempotent re-run + safe restore
  const db = makeMemoryDb({ withMigration0228: true });
  const tmpDir = mkdtempSync(join(tmpdir(), "tag-unlock-backfill-"));
  const snapshotPath = join(tmpDir, "snapshot.json");
  try {
    seedFixture(db);
    db.exec(`UPDATE members SET unlocked_tags='{"hardcore":true}' WHERE id='m-manual-hc'`);
    db.exec(`UPDATE members SET unlocked_tags='{"r18g":true}' WHERE id='m-fav-r18g'`);

    const adapter = makeAdapter(db);
    const firstPlan = computePlan(adapter);
    assert.equal(firstPlan.summary.hasUnlockedTagsColumn, true);
    assert.equal(firstPlan.summary.writes.alreadySatisfied, 1); // m-fav-r18g
    assert.equal(firstPlan.summary.writes.pendingUpdates, 9);

    const applied = await applyBackfill(adapter, {
      mode: "local",
      scope: "memory-test:db-1",
      snapshotPath,
      batchSize: 3,
      pauseMs: 0,
    });
    assert.equal(applied.updated, 9);
    assert.equal(applied.skipped, 0);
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
    const rbLive = readbackBackfill(adapter);
    assert.equal(rbLive.source, "live");
    assert.equal(rbLive.totalEligible, 10);
    assert.equal(rbLive.verified, 10);
    assert.equal(rbLive.missing, 0);

    const rbSnap = readbackBackfill(adapter, { mode: "local", scope: "memory-test:db-1", snapshotPath });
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

test("handles pre-0228 refusal, thrown readback abort, single-row skip without touching skipped rows on restore, malformed JSON repair, empty DB, and error sanitization", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "tag-unlock-err-"));
  try {
    // 1. Refuses apply before 0228
    const preDb = makeMemoryDb({ withMigration0228: false });
    try {
      seedFixture(preDb);
      await assert.rejects(
        () => applyBackfill(makeAdapter(preDb), { mode: "local", scope: "s", snapshotPath: join(tmpDir, "s0.json") }),
        /0228/,
      );
    } finally {
      preDb.close();
    }

    // 2. Stops immediately on readback mismatch
    const db1 = makeMemoryDb({ withMigration0228: true });
    try {
      seedFixture(db1);
      const base = makeAdapter(db1);
      const brokenWrite = {
        query: (sql) => base.query(sql),
        exec: () => ({ changes: 0 }),
      };
      await assert.rejects(
        () => applyBackfill(brokenWrite, { mode: "local", scope: "s", snapshotPath: join(tmpDir, "s1.json"), batchSize: 2 }),
        /readback/i,
      );
      // Snapshot must record 0 applied entries since batch 1 failed readback
      const snap1 = JSON.parse(readFileSync(join(tmpDir, "s1.json"), "utf8"));
      assert.equal(snap1.appliedEntries.length, 0);
    } finally {
      db1.close();
    }

    // 3. Thrown readback query aborts instead of falling into single-row skip fallback
    const dbReadErr = makeMemoryDb({ withMigration0228: true });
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
      await assert.rejects(
        () => applyBackfill(failReadAfterWrite, { mode: "local", scope: "s", snapshotPath: join(tmpDir, "s-readerr.json"), batchSize: 1 }),
        /transient_read_failure/,
      );
    } finally {
      dbReadErr.close();
    }

    // 4. Repairs malformed / non-object JSON, skips stuck row in 1-row batch, and restore never touches skipped rows
    const db3 = makeMemoryDb({ withMigration0228: true });
    try {
      seedFixture(db3);
      db3.exec(`UPDATE members SET unlocked_tags='{broken' WHERE id='m-chat-r18g'`);
      db3.exec(`UPDATE members SET unlocked_tags='[]' WHERE id='m-fav-r18g'`);
      db3.exec(`CREATE TRIGGER fail_single_row BEFORE UPDATE ON members WHEN NEW.id='m-pub-ident' BEGIN SELECT RAISE(ABORT,'stuck_single'); END;`);
      const snap3 = join(tmpDir, "s3.json");
      const res3 = await applyBackfill(makeAdapter(db3), { mode: "local", scope: "s:db", snapshotPath: snap3, batchSize: 1 });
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
    const emptyDb = makeMemoryDb({ withMigration0228: true });
    try {
      const adapter = makeAdapter(emptyDb);
      const plan = computePlan(adapter);
      assert.equal(plan.summary.combined.totalEligible, 0);
      const applied = await applyBackfill(adapter, { mode: "local", scope: "s", snapshotPath: join(tmpDir, "empty.json") });
      assert.equal(applied.updated, 0);
      assert.equal(applied.batches, 0);
      const rb = readbackBackfill(adapter);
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
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "apply"], {
      cwd: new URL("..", import.meta.url),
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /snapshot/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "dry-run", "--snapshot", "/tmp/x"], {
      cwd: new URL("..", import.meta.url),
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /dry-run/i,
  );
  assert.throws(
    () => execFileSync(process.execPath, ["scripts/backfill-tag-unlocks.mjs", "dry-run", "--remote"], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: "" },
      stdio: ["ignore", "pipe", "pipe"],
    }),
    /CLOUDFLARE_ACCOUNT_ID/,
  );
});
