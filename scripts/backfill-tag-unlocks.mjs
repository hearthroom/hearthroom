#!/usr/bin/env node
// One-time initial unlock backfill for discovery locked tags (r18g, hardcore).
// Rules (confirmed 2026-12-18):
//   1. Compute r18g and hardcore separately.
//   2. Chatted: member_conversations contains >= 1 recorded session on a card with that tag
//      (official web stage writes only on conversationActivity after sending >= 1 message;
//      resolves source_role_id, approved_hosted_role_id, hosting_versions, hosting_replicas,
//      and work_copies).
//   3. Favorited: currently in member_favorites for a card with that tag.
//   4. Published: author of an approved (published, non-draft) card with that tag.
//   5. One-time backfill only; new accounts default to locked '{}'.
//
// Dry-run and readback use SELECT only and print aggregate counts without identifiers.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const LOCKABLE_TAG_ALIASES = Object.freeze({
  r18g: Object.freeze(["r18g"]),
  hardcore: Object.freeze(["hardcore", "重口味", "ハード", "하드코어"]),
});

const ALL_ALIASES = [...LOCKABLE_TAG_ALIASES.r18g, ...LOCKABLE_TAG_ALIASES.hardcore];
const MEMBER_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

export class ReadbackMismatchError extends Error {
  constructor(message) {
    super(message);
    this.name = "ReadbackMismatchError";
  }
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function aliasInList(aliases) {
  return aliases.map(sqlLiteral).join(",");
}

function tagMatchExpr(column, aliases) {
  return `EXISTS (SELECT 1 FROM json_each(${column}) WHERE trim(value) COLLATE NOCASE IN (${aliasInList(aliases)}))`;
}

function parseUnlockedJson(raw) {
  if (!raw || typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function assertMemberId(id) {
  if (typeof id !== "string" || !MEMBER_ID_RE.test(id)) {
    throw new Error("Invalid member_id shape encountered.");
  }
}

function assertBatchSize(batchSize) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new Error("--batch-size must be an integer between 1 and 100.");
  }
}

function assertPauseMs(pauseMs) {
  if (!Number.isFinite(pauseMs) || pauseMs < 0) {
    throw new Error("--pause-ms must be a non-negative number.");
  }
}

function buildPatch(keys, value = true) {
  const obj = {};
  for (const key of ["r18g", "hardcore"]) {
    if (keys.includes(key)) obj[key] = value;
  }
  return obj;
}

export function readD1DatabaseId(configPath) {
  const path = configPath ?? fileURLToPath(new URL("../wrangler.toml", import.meta.url));
  const text = readFileSync(path, "utf8");
  const blocks = text.split(/\[\[d1_databases\]\]/).slice(1);
  for (const block of blocks) {
    const binding = /\bbinding\s*=\s*"([^"]+)"/.exec(block)?.[1];
    if (binding === "DB") {
      const id = /\bdatabase_id\s*=\s*"([^"]+)"/.exec(block)?.[1];
      if (id) return id;
    }
  }
  throw new Error("Could not find D1 DB database_id in wrangler configuration.");
}

export function sanitizeWranglerError(err) {
  const stdout = typeof err?.stdout === "string" ? err.stdout : "";
  try {
    const parsed = JSON.parse(stdout);
    const code = parsed?.error?.code;
    const name = typeof parsed?.error?.name === "string" ? parsed.error.name : "APIError";
    if (code !== undefined) return new Error(`D1 ${name} (code ${code}).`);
  } catch { /* Non-JSON output; never forward raw stdout/stderr/SQL. */ }
  const code = err?.code || (typeof err?.status === "number" ? `exit ${err.status}` : "unknown");
  return new Error(`D1 command failed (${code}).`);
}

function createWranglerAdapter({ mode, persistTo, config }) {
  function runWrangler(sql) {
    const args = ["--no-install", "wrangler", "d1", "execute", "DB", `--${mode}`, "--json", "--command", sql];
    if (persistTo) args.push("--persist-to", persistTo);
    if (config) args.push("--config", config);
    let raw;
    try {
      raw = execFileSync("npx", args, {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      throw sanitizeWranglerError(err);
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed[0]?.success) {
      throw new Error("D1 command failed.");
    }
    return parsed[0];
  }
  return {
    query(sql) {
      const res = runWrangler(sql);
      return { results: res.results ?? [], rowsRead: Number(res.meta?.rows_read ?? 0) };
    },
    exec(sql) {
      const res = runWrangler(sql);
      return { changes: Number(res.meta?.changes ?? 0), rowsWritten: Number(res.meta?.rows_written ?? 0) };
    },
  };
}

export function computePlan(adapter) {
  let rowsRead = 0;
  const q = (sql) => {
    const res = adapter.query(sql);
    rowsRead += Number(res.rowsRead ?? 0);
    return res.results;
  };

  const schemaRow = q("SELECT sql FROM sqlite_master WHERE type='table' AND name='members';")[0];
  const hasUnlockedTagsColumn = typeof schemaRow?.sql === "string" && /\bunlocked_tags\b/i.test(schemaRow.sql);

  const totalMembersRow = q("SELECT COUNT(*) AS n FROM members;")[0];
  const totalMembers = Number(totalMembersRow?.n ?? 0);

  // Q1: All cards carrying R18G or hardcore (case-insensitive, trimmed, five-locale aliases).
  const taggedCards = q(`
    SELECT id, provider, source_role_id, approved_hosted_role_id, status,
      ${tagMatchExpr("tags", LOCKABLE_TAG_ALIASES.r18g)} AS is_r18g,
      ${tagMatchExpr("tags", LOCKABLE_TAG_ALIASES.hardcore)} AS is_hardcore,
      COALESCE(
        (SELECT w.member_id FROM works w WHERE w.source_provider=cards.provider AND w.source_role_id=cards.source_role_id),
        (SELECT mc.owner_member_id FROM member_connections mc WHERE mc.provider=cards.provider AND mc.external_id=CAST(cards.author_num_id AS TEXT)),
        (SELECT mi.member_id FROM member_identities mi WHERE mi.provider=cards.provider AND mi.external_id=CAST(cards.author_num_id AS TEXT))
      ) AS author_member_id
    FROM cards
    WHERE ${tagMatchExpr("tags", ALL_ALIASES)}
  `);

  const cardMeta = new Map();
  let taggedR18g = 0;
  let taggedHardcore = 0;
  let approvedR18g = 0;
  let approvedHardcore = 0;

  const rules = {
    r18g: { chatted: new Set(), favorited: new Set(), published: new Set() },
    hardcore: { chatted: new Set(), favorited: new Set(), published: new Set() },
  };

  for (const row of taggedCards) {
    const id = Number(row.id);
    const isR18g = Number(row.is_r18g) === 1;
    const isHardcore = Number(row.is_hardcore) === 1;
    cardMeta.set(id, { isR18g, isHardcore });
    if (isR18g) taggedR18g++;
    if (isHardcore) taggedHardcore++;
    if (row.status === "approved") {
      if (isR18g) approvedR18g++;
      if (isHardcore) approvedHardcore++;
      if (row.author_member_id) {
        if (isR18g) rules.r18g.published.add(row.author_member_id);
        if (isHardcore) rules.hardcore.published.add(row.author_member_id);
      }
    }
  }

  // Q2: Rule 3 — current favorites on tagged cards (uses member_favorites_card index).
  const taggedCardIds = [...cardMeta.keys()];
  for (const idBatch of chunk(taggedCardIds, 100)) {
    const favRows = q(`
      SELECT DISTINCT member_id, card_id
      FROM member_favorites
      WHERE card_id IN (${idBatch.join(",")})
    `);
    for (const row of favRows) {
      const meta = cardMeta.get(Number(row.card_id));
      if (!meta || !row.member_id) continue;
      if (meta.isR18g) rules.r18g.favorited.add(row.member_id);
      if (meta.isHardcore) rules.hardcore.favorited.add(row.member_id);
    }
  }

  // Q3a: Rule 2 — conversations via source_role_id, approved_hosted_role_id, hosting_replicas, hosting_versions (4-term UNION).
  if (taggedCards.length > 0) {
    const convDirectAndHosted = q(`
      WITH tagged_cards AS MATERIALIZED (
        SELECT provider, source_role_id, approved_hosted_role_id,
          ${tagMatchExpr("tags", LOCKABLE_TAG_ALIASES.r18g)} AS is_r18g,
          ${tagMatchExpr("tags", LOCKABLE_TAG_ALIASES.hardcore)} AS is_hardcore
        FROM cards
        WHERE ${tagMatchExpr("tags", ALL_ALIASES)}
      ),
      tagged_works AS MATERIALIZED (
        SELECT w.id AS work_id, tc.is_r18g, tc.is_hardcore
        FROM tagged_cards tc
        JOIN works w ON w.source_provider = tc.provider AND w.source_role_id = tc.source_role_id
        UNION
        SELECT cp.work_id, tc.is_r18g, tc.is_hardcore
        FROM tagged_cards tc
        JOIN work_copies cp ON cp.provider = tc.provider AND cp.role_id = tc.source_role_id
      ),
      tagged_roles AS (
        SELECT provider, source_role_id AS role_id, is_r18g, is_hardcore FROM tagged_cards
        UNION ALL
        SELECT provider, approved_hosted_role_id, is_r18g, is_hardcore FROM tagged_cards WHERE approved_hosted_role_id IS NOT NULL
        UNION ALL
        SELECT hr.provider, hr.hosted_revision_id, tw.is_r18g, tw.is_hardcore
        FROM tagged_works tw
        JOIN hosting_versions hv ON hv.work_id = tw.work_id
        JOIN hosting_replicas hr ON hr.version_id = hv.version_id
        UNION ALL
        SELECT hv.provider, hv.hosted_revision_id, tw.is_r18g, tw.is_hardcore
        FROM tagged_works tw
        JOIN hosting_versions hv ON hv.work_id = tw.work_id
        WHERE hv.hosted_revision_id IS NOT NULL
      ),
      distinct_roles AS (
        SELECT provider, role_id, MAX(is_r18g) AS is_r18g, MAX(is_hardcore) AS is_hardcore
        FROM tagged_roles
        GROUP BY provider, role_id
      )
      SELECT mc.member_id, MAX(dr.is_r18g) AS is_r18g, MAX(dr.is_hardcore) AS is_hardcore
      FROM member_conversations mc
      JOIN distinct_roles dr ON dr.provider = mc.provider AND dr.role_id = mc.role_id
      GROUP BY mc.member_id
    `);
    for (const row of convDirectAndHosted) {
      if (!row.member_id) continue;
      if (Number(row.is_r18g) === 1) rules.r18g.chatted.add(row.member_id);
      if (Number(row.is_hardcore) === 1) rules.hardcore.chatted.add(row.member_id);
    }

    // Q3b: Rule 2 — conversations via work_copies and original works of copy-indexed cards.
    const copyRoleRows = q(`
      WITH tagged_cards AS MATERIALIZED (
        SELECT provider, source_role_id,
          ${tagMatchExpr("tags", LOCKABLE_TAG_ALIASES.r18g)} AS is_r18g,
          ${tagMatchExpr("tags", LOCKABLE_TAG_ALIASES.hardcore)} AS is_hardcore
        FROM cards
        WHERE ${tagMatchExpr("tags", ALL_ALIASES)}
      ),
      tagged_works AS MATERIALIZED (
        SELECT w.id AS work_id, tc.is_r18g, tc.is_hardcore
        FROM tagged_cards tc
        JOIN works w ON w.source_provider = tc.provider AND w.source_role_id = tc.source_role_id
        UNION
        SELECT cp.work_id, tc.is_r18g, tc.is_hardcore
        FROM tagged_cards tc
        JOIN work_copies cp ON cp.provider = tc.provider AND cp.role_id = tc.source_role_id
      ),
      extra_roles AS (
        SELECT cp.provider, cp.role_id, tw.is_r18g, tw.is_hardcore
        FROM tagged_works tw
        JOIN work_copies cp ON cp.work_id = tw.work_id
        WHERE cp.role_id IS NOT NULL
        UNION ALL
        SELECT w.source_provider, w.source_role_id, tw.is_r18g, tw.is_hardcore
        FROM tagged_works tw
        JOIN works w ON w.id = tw.work_id
      )
      SELECT provider, role_id, MAX(is_r18g) AS is_r18g, MAX(is_hardcore) AS is_hardcore
      FROM extra_roles
      WHERE NOT EXISTS (
        SELECT 1 FROM tagged_cards tc WHERE tc.provider = extra_roles.provider AND tc.source_role_id = extra_roles.role_id
      )
      GROUP BY provider, role_id
    `);
    if (copyRoleRows.length > 0) {
      const convCopies = q(`
        WITH tagged_cards AS MATERIALIZED (
          SELECT provider, source_role_id,
            ${tagMatchExpr("tags", LOCKABLE_TAG_ALIASES.r18g)} AS is_r18g,
            ${tagMatchExpr("tags", LOCKABLE_TAG_ALIASES.hardcore)} AS is_hardcore
          FROM cards
          WHERE ${tagMatchExpr("tags", ALL_ALIASES)}
        ),
        tagged_works AS MATERIALIZED (
          SELECT w.id AS work_id, tc.is_r18g, tc.is_hardcore
          FROM tagged_cards tc
          JOIN works w ON w.source_provider = tc.provider AND w.source_role_id = tc.source_role_id
          UNION
          SELECT cp.work_id, tc.is_r18g, tc.is_hardcore
          FROM tagged_cards tc
          JOIN work_copies cp ON cp.provider = tc.provider AND cp.role_id = tc.source_role_id
        ),
        extra_roles AS (
          SELECT cp.provider, cp.role_id, tw.is_r18g, tw.is_hardcore
          FROM tagged_works tw
          JOIN work_copies cp ON cp.work_id = tw.work_id
          WHERE cp.role_id IS NOT NULL
          UNION ALL
          SELECT w.source_provider, w.source_role_id, tw.is_r18g, tw.is_hardcore
          FROM tagged_works tw
          JOIN works w ON w.id = tw.work_id
        ),
        copy_roles AS (
          SELECT provider, role_id, MAX(is_r18g) AS is_r18g, MAX(is_hardcore) AS is_hardcore
          FROM extra_roles
          GROUP BY provider, role_id
        )
        SELECT mc.member_id, MAX(cr.is_r18g) AS is_r18g, MAX(cr.is_hardcore) AS is_hardcore
        FROM member_conversations mc
        JOIN copy_roles cr ON cr.provider = mc.provider AND cr.role_id = mc.role_id
        GROUP BY mc.member_id
      `);
      for (const row of convCopies) {
        if (!row.member_id) continue;
        if (Number(row.is_r18g) === 1) rules.r18g.chatted.add(row.member_id);
        if (Number(row.is_hardcore) === 1) rules.hardcore.chatted.add(row.member_id);
      }
    }
  }

  // Merge candidate member IDs and verify existence + read current unlocked_tags in chunks.
  const candidateIds = new Set([
    ...rules.r18g.chatted,
    ...rules.r18g.favorited,
    ...rules.r18g.published,
    ...rules.hardcore.chatted,
    ...rules.hardcore.favorited,
    ...rules.hardcore.published,
  ]);

  const existingMembers = new Map();
  const sortedCandidates = [...candidateIds].sort();
  for (const idBatch of chunk(sortedCandidates, 200)) {
    for (const id of idBatch) assertMemberId(id);
    const inSql = idBatch.map(sqlLiteral).join(",");
    const colSql = hasUnlockedTagsColumn ? "unlocked_tags" : "'{}' AS unlocked_tags";
    const rows = q(`SELECT id, ${colSql} FROM members WHERE id IN (${inSql})`);
    for (const row of rows) {
      existingMembers.set(row.id, typeof row.unlocked_tags === "string" ? row.unlocked_tags : "{}");
    }
  }

  // Filter rule sets to existing members only (ignores orphaned references).
  const keepExisting = (set) => new Set([...set].filter(id => existingMembers.has(id)));
  const r18gChatted = keepExisting(rules.r18g.chatted);
  const r18gFavorited = keepExisting(rules.r18g.favorited);
  const r18gPublished = keepExisting(rules.r18g.published);
  const r18gUnion = new Set([...r18gChatted, ...r18gFavorited, ...r18gPublished]);

  const hcChatted = keepExisting(rules.hardcore.chatted);
  const hcFavorited = keepExisting(rules.hardcore.favorited);
  const hcPublished = keepExisting(rules.hardcore.published);
  const hcUnion = new Set([...hcChatted, ...hcFavorited, ...hcPublished]);

  const allEligible = [...new Set([...r18gUnion, ...hcUnion])].sort();
  let r18gOnly = 0;
  let hardcoreOnly = 0;
  let both = 0;
  let alreadySatisfied = 0;
  let pendingUpdates = 0;

  const entries = [];
  for (const memberId of allEligible) {
    const needR18g = r18gUnion.has(memberId);
    const needHc = hcUnion.has(memberId);
    if (needR18g && needHc) both++;
    else if (needR18g) r18gOnly++;
    else hardcoreOnly++;

    const expectedKeys = [];
    if (needR18g) expectedKeys.push("r18g");
    if (needHc) expectedKeys.push("hardcore");

    const beforeRaw = existingMembers.get(memberId) ?? "{}";
    const beforeObj = parseUnlockedJson(beforeRaw);
    const missingKeys = expectedKeys.filter(k => beforeObj[k] !== true);
    const needsWrite = missingKeys.length > 0;
    if (needsWrite) pendingUpdates++;
    else alreadySatisfied++;

    entries.push({
      memberId,
      before: beforeRaw,
      expectedKeys,
      missingKeys,
      patch: buildPatch(missingKeys, true),
      needsWrite,
    });
  }

  return {
    entries,
    summary: {
      hasUnlockedTagsColumn,
      totalMembers,
      taggedCards: {
        r18g: taggedR18g,
        hardcore: taggedHardcore,
        union: taggedCards.length,
        approvedR18g,
        approvedHardcore,
      },
      rules: {
        r18g: {
          chatted: r18gChatted.size,
          favorited: r18gFavorited.size,
          published: r18gPublished.size,
          union: r18gUnion.size,
        },
        hardcore: {
          chatted: hcChatted.size,
          favorited: hcFavorited.size,
          published: hcPublished.size,
          union: hcUnion.size,
        },
      },
      combined: {
        r18gOnly,
        hardcoreOnly,
        both,
        totalEligible: allEligible.length,
      },
      writes: {
        alreadySatisfied,
        pendingUpdates,
      },
      rowsRead,
    },
  };
}

function buildPatchUpdateSql(batch) {
  const values = batch.map(entry => {
    assertMemberId(entry.memberId);
    return `(${sqlLiteral(entry.memberId)},${sqlLiteral(JSON.stringify(entry.patch))})`;
  }).join(",");
  return `WITH batch(id, patch) AS (VALUES ${values})
    UPDATE members
    SET unlocked_tags = json_patch(
      CASE WHEN json_valid(unlocked_tags) AND json_type(unlocked_tags) = 'object' THEN unlocked_tags ELSE '{}' END,
      (SELECT b.patch FROM batch b WHERE b.id = members.id)
    )
    WHERE id IN (SELECT id FROM batch);`;
}

function verifyBatchUnlocked(adapter, batch) {
  const ids = batch.map(e => sqlLiteral(e.memberId)).join(",");
  const { results } = adapter.query(`SELECT id, unlocked_tags FROM members WHERE id IN (${ids})`);
  const byId = new Map(results.map(r => [r.id, parseUnlockedJson(r.unlocked_tags)]));
  for (const entry of batch) {
    const actual = byId.get(entry.memberId);
    if (!actual || !entry.expectedKeys.every(k => actual[k] === true)) {
      return false;
    }
  }
  return true;
}

const sleep = (ms) => ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();

function persistSnapshot(snapshotPath, snapshot, firstWrite) {
  writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2) + "\n", {
    flag: firstWrite ? "wx" : "w",
    mode: 0o600,
  });
}

export async function applyBackfill(adapter, { mode, scope, snapshotPath, batchSize = 50, pauseMs = 0 }) {
  if (!snapshotPath) throw new Error("Supply --snapshot <private-path> before applying.");
  assertBatchSize(batchSize);
  assertPauseMs(pauseMs);
  const plan = computePlan(adapter);
  if (!plan.summary.hasUnlockedTagsColumn) {
    throw new Error("members.unlocked_tags column does not exist. Apply migration 0228 first.");
  }
  const pending = plan.entries.filter(e => e.needsWrite);
  const snapshot = {
    version: 2,
    mode,
    scope,
    createdAt: new Date().toISOString(),
    plannedCount: pending.length,
    appliedEntries: [],
  };
  // Reserve snapshot path atomically (0600, fail if file already exists) before any D1 write.
  persistSnapshot(snapshotPath, snapshot, true);

  let updated = 0;
  const skipped = [];
  const batches = chunk(pending, batchSize);
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    let batchWriteOk = false;
    let batchWriteErr = null;
    try {
      adapter.exec(buildPatchUpdateSql(batch));
      batchWriteOk = true;
    } catch (err) {
      batchWriteErr = err;
    }

    if (batchWriteOk) {
      // Verification runs outside write-fallback catch so a readback error always aborts.
      if (!verifyBatchUnlocked(adapter, batch)) {
        throw new ReadbackMismatchError(`Batch ${i + 1}/${batches.length} failed immediate readback verification.`);
      }
      for (const entry of batch) {
        snapshot.appliedEntries.push({
          memberId: entry.memberId,
          before: entry.before,
          appliedKeys: entry.missingKeys,
        });
      }
      persistSnapshot(snapshotPath, snapshot, false);
      updated += batch.length;
    } else if (batch.length === 1) {
      // Single-row fallback per SOP §5: skip individual stuck row.
      skipped.push({ memberId: batch[0].memberId, error: String(batchWriteErr instanceof Error ? batchWriteErr.message : batchWriteErr).slice(0, 200) });
    } else {
      for (const entry of batch) {
        let rowWriteOk = false;
        let rowWriteErr = null;
        try {
          adapter.exec(buildPatchUpdateSql([entry]));
          rowWriteOk = true;
        } catch (err) {
          rowWriteErr = err;
        }
        if (rowWriteOk) {
          if (!verifyBatchUnlocked(adapter, [entry])) {
            throw new ReadbackMismatchError("Single-row immediate readback verification failed.");
          }
          snapshot.appliedEntries.push({
            memberId: entry.memberId,
            before: entry.before,
            appliedKeys: entry.missingKeys,
          });
          persistSnapshot(snapshotPath, snapshot, false);
          updated++;
        } else {
          skipped.push({ memberId: entry.memberId, error: String(rowWriteErr instanceof Error ? rowWriteErr.message : rowWriteErr).slice(0, 200) });
        }
      }
    }
    if (i + 1 < batches.length) await sleep(pauseMs);
  }

  if (skipped.length > 0) {
    writeFileSync(`${snapshotPath}.skipped.json`, JSON.stringify({ version: 1, skipped }, null, 2) + "\n", { mode: 0o600 });
  }

  return {
    mode,
    totalEligible: plan.summary.combined.totalEligible,
    alreadySatisfied: plan.summary.writes.alreadySatisfied,
    plannedUpdates: pending.length,
    updated,
    skipped: skipped.length,
    batches: batches.length,
  };
}

export function readbackBackfill(adapter, { mode, scope, snapshotPath } = {}) {
  if (snapshotPath) {
    const snap = JSON.parse(readFileSync(snapshotPath, "utf8"));
    if (snap.version !== 2 || (mode && snap.mode !== mode) || (scope && snap.scope !== scope) || !Array.isArray(snap.appliedEntries)) {
      throw new Error("Snapshot does not match the selected D1 environment.");
    }
    let rowsRead = 0;
    let verified = 0;
    let missing = 0;
    let missingR18g = 0;
    let missingHardcore = 0;
    for (const batch of chunk(snap.appliedEntries, 200)) {
      for (const entry of batch) assertMemberId(entry.memberId);
      const ids = batch.map(e => sqlLiteral(e.memberId)).join(",");
      const res = adapter.query(`SELECT id, unlocked_tags FROM members WHERE id IN (${ids})`);
      rowsRead += Number(res.rowsRead ?? 0);
      const byId = new Map(res.results.map(r => [r.id, parseUnlockedJson(r.unlocked_tags)]));
      for (const entry of batch) {
        const current = byId.get(entry.memberId);
        const keys = entry.appliedKeys ?? [];
        if (current && keys.every(k => current[k] === true)) {
          verified++;
        } else {
          missing++;
          if (keys.includes("r18g") && current?.r18g !== true) missingR18g++;
          if (keys.includes("hardcore") && current?.hardcore !== true) missingHardcore++;
        }
      }
    }
    return {
      source: "snapshot",
      totalEligible: snap.appliedEntries.length,
      verified,
      missing,
      missingR18g,
      missingHardcore,
      rowsRead,
    };
  }

  const plan = computePlan(adapter);
  if (!plan.summary.hasUnlockedTagsColumn) {
    throw new Error("members.unlocked_tags column does not exist.");
  }
  let verified = 0;
  let missing = 0;
  let missingR18g = 0;
  let missingHardcore = 0;
  for (const entry of plan.entries) {
    if (!entry.needsWrite) {
      verified++;
    } else {
      missing++;
      const current = parseUnlockedJson(entry.before);
      if (entry.expectedKeys.includes("r18g") && current.r18g !== true) missingR18g++;
      if (entry.expectedKeys.includes("hardcore") && current.hardcore !== true) missingHardcore++;
    }
  }
  return {
    source: "live",
    totalEligible: plan.entries.length,
    verified,
    missing,
    missingR18g,
    missingHardcore,
    rowsRead: plan.summary.rowsRead,
  };
}

export async function restoreSnapshot(adapter, { mode, scope, snapshotPath, batchSize = 50, pauseMs = 0 }) {
  if (!snapshotPath) throw new Error("Supply --snapshot <private-path> to restore.");
  assertBatchSize(batchSize);
  assertPauseMs(pauseMs);
  const snap = JSON.parse(readFileSync(snapshotPath, "utf8"));
  if (snap.version !== 2 || snap.mode !== mode || snap.scope !== scope || !Array.isArray(snap.appliedEntries)) {
    throw new Error("Snapshot does not match the selected D1 environment.");
  }
  let restored = 0;
  const batches = chunk(snap.appliedEntries, batchSize);
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    // Remove ONLY the keys this backfill actually added (via json_patch null), preserving any concurrent unlocks
    // on other tags and keeping every batch statement strictly <= ~17 KB (well under D1's 100 KB limit).
    const patchBatch = batch.map(entry => {
      assertMemberId(entry.memberId);
      if (!Array.isArray(entry.appliedKeys) || !entry.appliedKeys.every(k => k === "r18g" || k === "hardcore")) {
        throw new Error("Invalid snapshot appliedKeys.");
      }
      return { memberId: entry.memberId, patch: buildPatch(entry.appliedKeys, null), appliedKeys: entry.appliedKeys };
    });
    adapter.exec(buildPatchUpdateSql(patchBatch));
    const ids = patchBatch.map(e => sqlLiteral(e.memberId)).join(",");
    const { results } = adapter.query(`SELECT id, unlocked_tags FROM members WHERE id IN (${ids})`);
    const byId = new Map(results.map(r => [r.id, parseUnlockedJson(r.unlocked_tags)]));
    for (const entry of patchBatch) {
      const actual = byId.get(entry.memberId);
      if (!actual || entry.appliedKeys.some(k => actual[k] === true)) {
        throw new ReadbackMismatchError(`Restore batch ${i + 1}/${batches.length} failed readback verification.`);
      }
    }
    restored += batch.length;
    if (i + 1 < batches.length) await sleep(pauseMs);
  }
  return { mode, restored, batches: batches.length };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      remote: { type: "boolean", default: false },
      "persist-to": { type: "string" },
      config: { type: "string" },
      snapshot: { type: "string" },
      "batch-size": { type: "string", default: "50" },
      "pause-ms": { type: "string" },
    },
  });
  const [command = "dry-run"] = positionals;
  if (positionals.length > 1 || !["dry-run", "apply", "readback", "restore"].includes(command)) {
    throw new Error("Usage: node scripts/backfill-tag-unlocks.mjs [dry-run|apply|readback|restore] [--remote] [--persist-to DIR] [--config PATH] [--snapshot PATH] [--batch-size N] [--pause-ms N]");
  }
  if (values.remote && !process.env.CLOUDFLARE_ACCOUNT_ID) {
    throw new Error("Set CLOUDFLARE_ACCOUNT_ID before running with --remote.");
  }
  if (values.remote && values["persist-to"]) {
    throw new Error("--persist-to is only valid for local D1.");
  }
  if (command === "dry-run" && values.snapshot) {
    throw new Error("dry-run is strictly read-only and does not take --snapshot.");
  }
  const mode = values.remote ? "remote" : "local";
  const dbId = readD1DatabaseId(values.config);
  const scope = values.remote
    ? `${process.env.CLOUDFLARE_ACCOUNT_ID}:${dbId}`
    : `${resolve(values["persist-to"] ?? ".wrangler/state")}:${dbId}`;
  const batchSize = Number(values["batch-size"]);
  const pauseMs = values["pause-ms"] !== undefined ? Number(values["pause-ms"]) : (values.remote ? 50 : 0);
  assertBatchSize(batchSize);
  assertPauseMs(pauseMs);
  const adapter = createWranglerAdapter({ mode, persistTo: values["persist-to"], config: values.config });

  if (command === "dry-run") {
    const { summary } = computePlan(adapter);
    console.log(JSON.stringify({ mode, ...summary }, null, 2));
    return;
  }
  if (command === "apply") {
    const result = await applyBackfill(adapter, { mode, scope, snapshotPath: values.snapshot, batchSize, pauseMs });
    console.log(JSON.stringify(result, null, 2));
    if (result.skipped > 0) process.exitCode = 1;
    return;
  }
  if (command === "readback") {
    const result = readbackBackfill(adapter, { mode, scope, snapshotPath: values.snapshot });
    console.log(JSON.stringify({ mode, ...result }, null, 2));
    if (result.missing > 0) process.exitCode = 1;
    return;
  }
  if (command === "restore") {
    const result = await restoreSnapshot(adapter, { mode, scope, snapshotPath: values.snapshot, batchSize, pauseMs });
    console.log(JSON.stringify(result, null, 2));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
