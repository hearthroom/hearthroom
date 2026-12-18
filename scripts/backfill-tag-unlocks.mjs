#!/usr/bin/env node
// One-time initial unlock backfill for discovery locked tags (r18g, hardcore).
// Rules (confirmed 2026-12-18):
//   1. Compute r18g and hardcore separately.
//   2. Chatted: member_conversations contains >= 1 recorded session on a card with that tag
//      (official web stage writes only on conversationActivity after sending >= 1 message;
//      resolves source_role_id, approved_hosted_role_id, hosting_versions [incl. retired
//      source_role_id after work adoption], hosting_replicas, and work_copies).
//   3. Favorited: currently in member_favorites for a card with that tag.
//   4. Published: author of an approved (published, non-draft) card with that tag.
//   5. One-time backfill only; new accounts default to locked '{}'.
//
// Execution safety for Cloudflare D1 primary:
//   - Wrangler remote D1 execute routes to the primary instance (D1 read replicas are Workers
//     withSession-only). Therefore every single read query on user/card/lineage tables is
//     strictly bounded by PK/index keyset pagination + hard LIMIT, with zero json_each in
//     SQLite, zero TEMP B-TREE sorts on read paths, and an explicit inter-query pause
//     (--pause-ms, default 200 ms on --remote).
//   - Dry-run and readback use SELECT only and print aggregate counts without identifiers;
//     WRANGLER_WRITE_LOGS=false prevents Wrangler from writing raw JSON responses to disk.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const LOCKABLE_TAG_ALIASES = Object.freeze({
  r18g: Object.freeze(["r18g"]),
  hardcore: Object.freeze(["hardcore", "重口味", "ハード", "하드코어"]),
});

const R18G_ALIAS_SET = new Set(LOCKABLE_TAG_ALIASES.r18g.map(a => a.toLowerCase()));
const HARDCORE_ALIAS_SET = new Set(LOCKABLE_TAG_ALIASES.hardcore.map(a => a.toLowerCase()));
const MEMBER_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

export const DEFAULT_CARD_BATCH_SIZE = 500;
export const DEFAULT_MEMBER_BATCH_SIZE = 200;
export const DEFAULT_READ_LIMIT = 1500;
export const DEFAULT_FAV_LIMIT_CAP = 500;
export const DEFAULT_WRITE_BATCH_SIZE = 50;
export const DEFAULT_REMOTE_PAUSE_MS = 200;
const LINEAGE_CHUNK_SIZE = 50;
const VERSIONS_CHUNK_SIZE = 15;
const FAV_CARD_CHUNK_SIZE = 20;
const READBACK_CHUNK_SIZE = 100;

export class ReadbackMismatchError extends Error {
  constructor(message) {
    super(message);
    this.name = "ReadbackMismatchError";
  }
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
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

export function classifyCardTags(rawTags) {
  let isR18g = false;
  let isHardcore = false;
  if (typeof rawTags !== "string" || !rawTags) return { isR18g, isHardcore };
  let parsed;
  try {
    parsed = JSON.parse(rawTags);
  } catch {
    return { isR18g, isHardcore };
  }
  if (!Array.isArray(parsed)) return { isR18g, isHardcore };
  for (const item of parsed) {
    if (typeof item !== "string") continue;
    const normalized = item.trim().toLowerCase();
    if (R18G_ALIAS_SET.has(normalized)) isR18g = true;
    if (HARDCORE_ALIAS_SET.has(normalized)) isHardcore = true;
    if (isR18g && isHardcore) break;
  }
  return { isR18g, isHardcore };
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function groupByProvider(items, providerFn, valueFn) {
  const byProvider = new Map();
  for (const item of items) {
    const provider = providerFn(item);
    const val = valueFn(item);
    if (!provider || val === null || val === undefined) continue;
    let set = byProvider.get(provider);
    if (!set) {
      set = new Set();
      byProvider.set(provider, set);
    }
    set.add(String(val));
  }
  return byProvider;
}

function mergeFlags(map, key, isR18g, isHardcore) {
  const prev = map.get(key);
  if (prev) {
    if (isR18g) prev.isR18g = true;
    if (isHardcore) prev.isHardcore = true;
  } else {
    map.set(key, { isR18g: Boolean(isR18g), isHardcore: Boolean(isHardcore) });
  }
}

function assertMemberId(id) {
  if (typeof id !== "string" || !MEMBER_ID_RE.test(id)) {
    throw new Error("Invalid member_id shape encountered.");
  }
}

function assertIntRange(value, min, max, flagName) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${flagName} must be an integer between ${min} and ${max}.`);
  }
}

function assertPauseMs(pauseMs) {
  if (!Number.isFinite(pauseMs) || pauseMs < 0 || pauseMs > 10000) {
    throw new Error("--pause-ms must be a number between 0 and 10000.");
  }
}

function assertNonEmptyPath(value, flagName) {
  if (value !== undefined && (typeof value !== "string" || value.trim().length === 0)) {
    throw new Error(`${flagName} requires a non-empty file path.`);
  }
}

function buildPatch(keys, value = true) {
  const obj = {};
  for (const key of ["r18g", "hardcore"]) {
    if (keys.includes(key)) obj[key] = value;
  }
  return obj;
}

export function resolveWranglerConfigPath(configPath) {
  return resolve(configPath ?? fileURLToPath(new URL("../wrangler.toml", import.meta.url)));
}

export function readD1Config(configPath) {
  const resolvedPath = resolveWranglerConfigPath(configPath);
  const text = readFileSync(resolvedPath, "utf8");
  const topSection = text.split(/\n\[/)[0] ?? "";
  const accountId = /^\s*account_id\s*=\s*"([^"]+)"/m.exec(topSection)?.[1] ?? null;
  const blocks = text.split(/\[\[d1_databases\]\]/).slice(1);
  for (const block of blocks) {
    const section = block.split(/\n\[/)[0] ?? block;
    const binding = /\bbinding\s*=\s*"([^"]+)"/.exec(section)?.[1];
    if (binding === "DB") {
      const databaseId = /\bdatabase_id\s*=\s*"([^"]+)"/.exec(section)?.[1];
      const previewDatabaseId = /\bpreview_database_id\s*=\s*"([^"]+)"/.exec(section)?.[1] ?? null;
      if (databaseId) {
        return { configPath: resolvedPath, databaseId, previewDatabaseId, accountId };
      }
    }
  }
  throw new Error("Could not find D1 DB database_id in wrangler configuration.");
}

export function readD1DatabaseId(configPath) {
  return readD1Config(configPath).databaseId;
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

function resolveWranglerCommand() {
  const localBin = fileURLToPath(new URL("../node_modules/.bin/wrangler", import.meta.url));
  if (existsSync(localBin)) {
    return { cmd: localBin, prefixArgs: [] };
  }
  return { cmd: "npx", prefixArgs: ["--no-install", "wrangler"] };
}

function createWranglerAdapter({ mode, persistTo, config }) {
  const { cmd, prefixArgs } = resolveWranglerCommand();
  const resolvedConfig = resolveWranglerConfigPath(config);
  function runWrangler(sql) {
    const args = [...prefixArgs, "d1", "execute", "DB", `--${mode}`, "--json", "--config", resolvedConfig, "--command", sql];
    if (persistTo) args.push("--persist-to", persistTo);
    let raw;
    try {
      raw = execFileSync(cmd, args, {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...process.env,
          WRANGLER_WRITE_LOGS: "false",
        },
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

const sleep = (ms) => ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();

function createRunner(adapter, { pauseMs = 0 } = {}) {
  let queryCount = 0;
  let rowsRead = 0;
  let maxQueryRowsRead = 0;
  let rowsWritten = 0;
  let maxQueryRowsWritten = 0;
  let ranAny = false;

  async function pace() {
    if (ranAny && pauseMs > 0) await sleep(pauseMs);
    ranAny = true;
  }

  return {
    async query(sql) {
      await pace();
      const res = await adapter.query(sql);
      const r = Number(res.rowsRead ?? 0);
      queryCount++;
      rowsRead += r;
      if (r > maxQueryRowsRead) maxQueryRowsRead = r;
      return res.results ?? [];
    },
    async exec(sql) {
      await pace();
      const res = await adapter.exec(sql);
      const w = Number(res.rowsWritten ?? res.changes ?? 0);
      queryCount++;
      rowsWritten += w;
      if (w > maxQueryRowsWritten) maxQueryRowsWritten = w;
      return res;
    },
    stats() {
      return { queryCount, rowsRead, maxQueryRowsRead, rowsWritten, maxQueryRowsWritten };
    },
  };
}

async function checkHasUnlockedTagsColumn(runner) {
  const rows = await runner.query("SELECT sql FROM sqlite_master WHERE type='table' AND name='members' LIMIT 1;");
  const schemaRow = rows[0];
  return typeof schemaRow?.sql === "string" && /\bunlocked_tags\b/i.test(schemaRow.sql);
}

// Phase A: Bounded keyset scan of cards (parsing tags in JS, zero json_each in SQLite),
// followed by exact PK/unique-index lineage, author, and tagged-card favorite lookups.
async function loadTaggedMetadata(runner, { cardBatchSize, favLimit, onProgress }) {
  const taggedCards = [];
  let cardsScanned = 0;
  let lastCardId = null;
  let taggedR18g = 0;
  let taggedHardcore = 0;
  let approvedR18g = 0;
  let approvedHardcore = 0;

  while (true) {
    const whereClause = lastCardId === null ? "" : `WHERE id > ${lastCardId}`;
    const rows = await runner.query(
      `SELECT id, provider, source_role_id, approved_hosted_role_id, status, author_num_id, tags
       FROM cards
       ${whereClause}
       ORDER BY id ASC
       LIMIT ${cardBatchSize}`,
    );
    if (rows.length === 0) break;
    cardsScanned += rows.length;
    for (const row of rows) {
      const id = Number(row.id);
      if (!Number.isSafeInteger(id)) throw new Error("Invalid card id encountered.");
      lastCardId = id;
      const { isR18g, isHardcore } = classifyCardTags(row.tags);
      if (!isR18g && !isHardcore) continue;
      if (isR18g) taggedR18g++;
      if (isHardcore) taggedHardcore++;
      if (row.status === "approved") {
        if (isR18g) approvedR18g++;
        if (isHardcore) approvedHardcore++;
      }
      taggedCards.push({
        id,
        provider: row.provider,
        sourceRoleId: row.source_role_id,
        approvedHostedRoleId: row.approved_hosted_role_id,
        status: row.status,
        authorNumId: row.author_num_id,
        isR18g,
        isHardcore,
      });
    }
    if (rows.length < cardBatchSize) break;
  }

  onProgress?.(`phase=cards scanned=${cardsScanned} tagged=${taggedCards.length} maxQueryRowsRead=${runner.stats().maxQueryRowsRead}`);

  const cardMeta = new Map();
  const taggedRoleMap = new Map(); // `${provider}\0${roleId}` -> { isR18g, isHardcore }
  const publishedR18g = new Set();
  const publishedHardcore = new Set();
  const favoritedR18g = new Set();
  const favoritedHardcore = new Set();

  if (taggedCards.length === 0) {
    return {
      taggedCardsCount: 0,
      taggedR18g,
      taggedHardcore,
      approvedR18g,
      approvedHardcore,
      taggedRoleMap,
      publishedR18g,
      publishedHardcore,
      favoritedR18g,
      favoritedHardcore,
    };
  }

  for (const card of taggedCards) {
    cardMeta.set(card.id, { isR18g: card.isR18g, isHardcore: card.isHardcore });
    mergeFlags(taggedRoleMap, `${card.provider}\0${card.sourceRoleId}`, card.isR18g, card.isHardcore);
    if (card.approvedHostedRoleId) {
      mergeFlags(taggedRoleMap, `${card.provider}\0${card.approvedHostedRoleId}`, card.isR18g, card.isHardcore);
    }
  }

  // A3a: Resolve works by (source_provider, source_role_id) via UNIQUE(source_provider, source_role_id).
  const workBySourceKey = new Map(); // `${provider}\0${sourceRoleId}` -> { id, memberId }
  const workSourceById = new Map(); // work_id -> { provider, roleId }
  const taggedWorks = new Map(); // work_id -> { isR18g, isHardcore }
  const cardsBySourceKey = new Map();
  for (const card of taggedCards) {
    const key = `${card.provider}\0${card.sourceRoleId}`;
    let list = cardsBySourceKey.get(key);
    if (!list) {
      list = [];
      cardsBySourceKey.set(key, list);
    }
    list.push(card);
  }

  for (const [provider, roleSet] of groupByProvider(taggedCards, c => c.provider, c => c.sourceRoleId)) {
    for (const batch of chunk([...roleSet], LINEAGE_CHUNK_SIZE)) {
      const inSql = batch.map(sqlLiteral).join(",");
      const rows = await runner.query(
        `SELECT id, member_id, source_provider, source_role_id
         FROM works
         WHERE source_provider = ${sqlLiteral(provider)} AND source_role_id IN (${inSql})`,
      );
      for (const row of rows) {
        const key = `${row.source_provider}\0${row.source_role_id}`;
        workBySourceKey.set(key, { id: row.id, memberId: row.member_id });
        workSourceById.set(row.id, { provider: row.source_provider, roleId: row.source_role_id });
        for (const card of cardsBySourceKey.get(key) ?? []) {
          mergeFlags(taggedWorks, row.id, card.isR18g, card.isHardcore);
        }
      }
    }
  }

  // A3b: Resolve copy-indexed cards via work_copies UNIQUE(provider, role_id).
  for (const [provider, roleSet] of groupByProvider(taggedCards, c => c.provider, c => c.sourceRoleId)) {
    for (const batch of chunk([...roleSet], LINEAGE_CHUNK_SIZE)) {
      const inSql = batch.map(sqlLiteral).join(",");
      const rows = await runner.query(
        `SELECT work_id, provider, role_id
         FROM work_copies
         WHERE provider = ${sqlLiteral(provider)} AND role_id IN (${inSql})`,
      );
      for (const row of rows) {
        const key = `${row.provider}\0${row.role_id}`;
        for (const card of cardsBySourceKey.get(key) ?? []) {
          mergeFlags(taggedWorks, row.work_id, card.isR18g, card.isHardcore);
        }
      }
    }
  }

  // A3c: Propagate merged work flags back to each work's original (source_provider, source_role_id),
  // fetching works by PK(id) only for copy-indexed works not already loaded in A3a.
  const missingWorkIds = [];
  for (const [workId, flags] of taggedWorks) {
    const known = workSourceById.get(workId);
    if (known) {
      mergeFlags(taggedRoleMap, `${known.provider}\0${known.roleId}`, flags.isR18g, flags.isHardcore);
    } else {
      missingWorkIds.push(workId);
    }
  }
  for (const batch of chunk(missingWorkIds, LINEAGE_CHUNK_SIZE)) {
    const inSql = batch.map(sqlLiteral).join(",");
    const rows = await runner.query(
      `SELECT id, source_provider, source_role_id
       FROM works
       WHERE id IN (${inSql})`,
    );
    for (const row of rows) {
      const flags = taggedWorks.get(row.id);
      if (flags) {
        mergeFlags(taggedRoleMap, `${row.source_provider}\0${row.source_role_id}`, flags.isR18g, flags.isHardcore);
      }
    }
  }

  // A3d: All work_copies of tagged works via PK(work_id, provider), hard-capped at favLimit per query.
  const sortedWorkIds = [...taggedWorks.keys()].sort();
  const recordCopyRows = (rows) => {
    for (const row of rows) {
      const flags = taggedWorks.get(row.work_id);
      if (flags && row.role_id) {
        mergeFlags(taggedRoleMap, `${row.provider}\0${row.role_id}`, flags.isR18g, flags.isHardcore);
      }
    }
  };
  for (const idChunk of chunk(sortedWorkIds, LINEAGE_CHUNK_SIZE)) {
    let remainingIds = idChunk;
    while (remainingIds.length > 0) {
      const inSql = remainingIds.map(sqlLiteral).join(",");
      const rows = await runner.query(
        `SELECT work_id, provider, role_id
         FROM work_copies
         WHERE work_id IN (${inSql}) AND role_id IS NOT NULL
         ORDER BY work_id ASC, provider ASC
         LIMIT ${favLimit}`,
      );
      recordCopyRows(rows);
      if (rows.length < favLimit) break;
      const last = rows[rows.length - 1];
      let lastProvider = last.provider;
      while (true) {
        const cont = await runner.query(
          `SELECT work_id, provider, role_id
           FROM work_copies
           WHERE work_id = ${sqlLiteral(last.work_id)} AND provider > ${sqlLiteral(lastProvider)} AND role_id IS NOT NULL
           ORDER BY provider ASC
           LIMIT ${favLimit}`,
        );
        recordCopyRows(cont);
        if (cont.length < favLimit) break;
        lastProvider = cont[cont.length - 1].provider;
      }
      remainingIds = remainingIds.filter(id => id > last.work_id);
    }
  }

  // A3e: All hosting_versions of tagged works via idx_hosting_versions_work_submission(work_id, submission_id),
  // hard-capped at favLimit per query; also captures retired source_role_id from pre-adoption versions.
  const taggedVersions = new Map(); // version_id -> { isR18g, isHardcore }
  const recordVersionRows = (rows) => {
    for (const row of rows) {
      const flags = taggedWorks.get(row.work_id);
      if (!flags) continue;
      mergeFlags(taggedVersions, row.version_id, flags.isR18g, flags.isHardcore);
      if (row.hosted_revision_id) {
        mergeFlags(taggedRoleMap, `${row.provider}\0${row.hosted_revision_id}`, flags.isR18g, flags.isHardcore);
      }
      if (row.source_role_id) {
        mergeFlags(taggedRoleMap, `${row.provider}\0${row.source_role_id}`, flags.isR18g, flags.isHardcore);
      }
    }
  };
  for (const idChunk of chunk(sortedWorkIds, VERSIONS_CHUNK_SIZE)) {
    let remainingIds = idChunk;
    while (remainingIds.length > 0) {
      const inSql = remainingIds.map(sqlLiteral).join(",");
      const rows = await runner.query(
        `SELECT rowid, version_id, work_id, provider, source_role_id, hosted_revision_id, submission_id
         FROM hosting_versions
         WHERE work_id IN (${inSql})
         ORDER BY work_id ASC, submission_id ASC, rowid ASC
         LIMIT ${favLimit}`,
      );
      recordVersionRows(rows);
      if (rows.length < favLimit) break;
      const last = rows[rows.length - 1];
      const curWorkId = last.work_id;
      let curSub = last.submission_id;
      let curRowId = Number(last.rowid);
      if (!Number.isSafeInteger(curRowId)) throw new Error("Invalid hosting_versions cursor encountered.");

      // If cursor stopped in NULL submission_id section, drain remaining NULL rows, then non-NULL rows.
      if (curSub === null || curSub === undefined) {
        while (true) {
          const contNull = await runner.query(
            `SELECT rowid, version_id, work_id, provider, source_role_id, hosted_revision_id, submission_id
             FROM hosting_versions INDEXED BY idx_hosting_versions_work_submission
             WHERE work_id = ${sqlLiteral(curWorkId)} AND submission_id IS NULL AND rowid > ${curRowId}
             ORDER BY work_id ASC, submission_id ASC, rowid ASC
             LIMIT ${favLimit}`,
          );
          recordVersionRows(contNull);
          if (contNull.length < favLimit) break;
          curRowId = Number(contNull[contNull.length - 1].rowid);
        }
        // Now drain non-NULL submission_id rows for curWorkId.
        const firstNonNull = await runner.query(
          `SELECT rowid, version_id, work_id, provider, source_role_id, hosted_revision_id, submission_id
           FROM hosting_versions
           WHERE work_id = ${sqlLiteral(curWorkId)} AND submission_id IS NOT NULL
           ORDER BY submission_id ASC, rowid ASC
           LIMIT ${favLimit}`,
        );
        recordVersionRows(firstNonNull);
        if (firstNonNull.length === favLimit) {
          curSub = firstNonNull[firstNonNull.length - 1].submission_id;
          curRowId = Number(firstNonNull[firstNonNull.length - 1].rowid);
        } else {
          curSub = null;
        }
      }
      if (curSub !== null && curSub !== undefined) {
        while (true) {
          const contSub = await runner.query(
            `SELECT rowid, version_id, work_id, provider, source_role_id, hosted_revision_id, submission_id
             FROM hosting_versions
             WHERE work_id = ${sqlLiteral(curWorkId)}
               AND (submission_id, rowid) > (${sqlLiteral(curSub)}, ${curRowId})
             ORDER BY submission_id ASC, rowid ASC
             LIMIT ${favLimit}`,
          );
          recordVersionRows(contSub);
          if (contSub.length < favLimit) break;
          curSub = contSub[contSub.length - 1].submission_id;
          curRowId = Number(contSub[contSub.length - 1].rowid);
        }
      }
      remainingIds = remainingIds.filter(id => id > curWorkId);
    }
  }

  // A3f: All hosting_replicas of those versions via PK(version_id, provider), hard-capped at favLimit per query.
  const sortedVersionIds = [...taggedVersions.keys()].sort();
  const recordReplicaRows = (rows) => {
    for (const row of rows) {
      const flags = taggedVersions.get(row.version_id);
      if (flags && row.hosted_revision_id) {
        mergeFlags(taggedRoleMap, `${row.provider}\0${row.hosted_revision_id}`, flags.isR18g, flags.isHardcore);
      }
    }
  };
  for (const idChunk of chunk(sortedVersionIds, LINEAGE_CHUNK_SIZE)) {
    let remainingIds = idChunk;
    while (remainingIds.length > 0) {
      const inSql = remainingIds.map(sqlLiteral).join(",");
      const rows = await runner.query(
        `SELECT version_id, provider, hosted_revision_id
         FROM hosting_replicas
         WHERE version_id IN (${inSql})
         ORDER BY version_id ASC, provider ASC
         LIMIT ${favLimit}`,
      );
      recordReplicaRows(rows);
      if (rows.length < favLimit) break;
      const last = rows[rows.length - 1];
      let lastProvider = last.provider;
      while (true) {
        const cont = await runner.query(
          `SELECT version_id, provider, hosted_revision_id
           FROM hosting_replicas
           WHERE version_id = ${sqlLiteral(last.version_id)} AND provider > ${sqlLiteral(lastProvider)}
           ORDER BY provider ASC
           LIMIT ${favLimit}`,
        );
        recordReplicaRows(cont);
        if (cont.length < favLimit) break;
        lastProvider = cont[cont.length - 1].provider;
      }
      remainingIds = remainingIds.filter(id => id > last.version_id);
    }
  }

  // A3g/h: Resolve approved card authors: works.member_id -> member_connections -> member_identities.
  const approvedCards = taggedCards.filter(c => c.status === "approved");
  const needConnCards = [];
  for (const card of approvedCards) {
    const work = workBySourceKey.get(`${card.provider}\0${card.sourceRoleId}`);
    if (work?.memberId !== undefined && work?.memberId !== null) {
      if (work.memberId) {
        if (card.isR18g) publishedR18g.add(work.memberId);
        if (card.isHardcore) publishedHardcore.add(work.memberId);
      }
    } else {
      needConnCards.push(card);
    }
  }

  const connByKey = new Map();
  for (const [provider, extSet] of groupByProvider(needConnCards, c => c.provider, c => String(c.authorNumId))) {
    for (const batch of chunk([...extSet], LINEAGE_CHUNK_SIZE)) {
      const inSql = batch.map(sqlLiteral).join(",");
      const rows = await runner.query(
        `SELECT provider, external_id, owner_member_id
         FROM member_connections
         WHERE provider = ${sqlLiteral(provider)} AND external_id IN (${inSql})`,
      );
      for (const row of rows) {
        connByKey.set(`${row.provider}\0${row.external_id}`, row.owner_member_id);
      }
    }
  }

  const needIdentCards = [];
  for (const card of needConnCards) {
    const key = `${card.provider}\0${String(card.authorNumId)}`;
    const ownerId = connByKey.get(key);
    if (ownerId !== undefined && ownerId !== null) {
      if (ownerId) {
        if (card.isR18g) publishedR18g.add(ownerId);
        if (card.isHardcore) publishedHardcore.add(ownerId);
      }
    } else {
      needIdentCards.push(card);
    }
  }

  const identByKey = new Map();
  for (const [provider, extSet] of groupByProvider(needIdentCards, c => c.provider, c => String(c.authorNumId))) {
    for (const batch of chunk([...extSet], LINEAGE_CHUNK_SIZE)) {
      const inSql = batch.map(sqlLiteral).join(",");
      const rows = await runner.query(
        `SELECT provider, external_id, member_id
         FROM member_identities
         WHERE provider = ${sqlLiteral(provider)} AND external_id IN (${inSql})`,
      );
      for (const row of rows) {
        identByKey.set(`${row.provider}\0${row.external_id}`, row.member_id);
      }
    }
  }

  for (const card of needIdentCards) {
    const key = `${card.provider}\0${String(card.authorNumId)}`;
    const memberId = identByKey.get(key);
    if (memberId) {
      if (card.isR18g) publishedR18g.add(memberId);
      if (card.isHardcore) publishedHardcore.add(memberId);
    }
  }

  onProgress?.(`phase=lineage roles=${taggedRoleMap.size} maxQueryRowsRead=${runner.stats().maxQueryRowsRead}`);

  // A4: Rule 3 — favorites on tagged cards via member_favorites_card(card_id), hard-capped at favLimit per query.
  const recordFavRows = (rows) => {
    for (const row of rows) {
      const meta = cardMeta.get(Number(row.card_id));
      if (!meta || !row.member_id) continue;
      if (meta.isR18g) favoritedR18g.add(row.member_id);
      if (meta.isHardcore) favoritedHardcore.add(row.member_id);
    }
  };

  const sortedCardIds = [...cardMeta.keys()].sort((a, b) => a - b);
  for (const idChunk of chunk(sortedCardIds, FAV_CARD_CHUNK_SIZE)) {
    let remainingIds = idChunk;
    while (remainingIds.length > 0) {
      const rows = await runner.query(
        `SELECT rowid, member_id, card_id
         FROM member_favorites
         WHERE card_id IN (${remainingIds.join(",")})
         ORDER BY card_id ASC, rowid ASC
         LIMIT ${favLimit}`,
      );
      recordFavRows(rows);
      if (rows.length < favLimit) break;
      const last = rows[rows.length - 1];
      const lastCardId = Number(last.card_id);
      let lastRowId = Number(last.rowid);
      if (!Number.isSafeInteger(lastCardId) || !Number.isSafeInteger(lastRowId)) {
        throw new Error("Invalid favorite cursor encountered.");
      }
      while (true) {
        const cont = await runner.query(
          `SELECT rowid, member_id, card_id
           FROM member_favorites
           WHERE card_id = ${lastCardId} AND rowid > ${lastRowId}
           ORDER BY rowid ASC
           LIMIT ${favLimit}`,
        );
        recordFavRows(cont);
        if (cont.length < favLimit) break;
        lastRowId = Number(cont[cont.length - 1].rowid);
      }
      remainingIds = remainingIds.filter(id => id > lastCardId);
    }
  }

  onProgress?.(`phase=favorites r18g=${favoritedR18g.size} hardcore=${favoritedHardcore.size} maxQueryRowsRead=${runner.stats().maxQueryRowsRead}`);

  return {
    taggedCardsCount: taggedCards.length,
    taggedR18g,
    taggedHardcore,
    approvedR18g,
    approvedHardcore,
    taggedRoleMap,
    publishedR18g,
    publishedHardcore,
    favoritedR18g,
    favoritedHardcore,
  };
}

// Phase B: Stream members by PK keyset (id > lastMemberId LIMIT memberBatchSize),
// and scan member_conversations strictly within [firstId, lastId] via covering index + hard LIMIT.
async function scanMembersAndRules(runner, {
  hasUnlockedTagsColumn,
  metadata,
  memberBatchSize,
  readLimit,
  startAfterMemberId = null,
  onMemberBatch,
  onProgress,
}) {
  let totalMembers = 0;
  let memberBatches = 0;
  let lastMemberId = startAfterMemberId ?? null;

  let r18gChattedCount = 0;
  let r18gFavoritedCount = 0;
  let r18gPublishedCount = 0;
  let r18gUnionCount = 0;

  let hcChattedCount = 0;
  let hcFavoritedCount = 0;
  let hcPublishedCount = 0;
  let hcUnionCount = 0;

  let r18gOnly = 0;
  let hardcoreOnly = 0;
  let both = 0;
  let alreadySatisfied = 0;
  let pendingUpdates = 0;

  const entries = [];
  const colSql = hasUnlockedTagsColumn ? "unlocked_tags" : "'{}' AS unlocked_tags";

  while (true) {
    const whereClause = lastMemberId === null
      ? "WHERE id IS NOT NULL"
      : `WHERE id > ${sqlLiteral(lastMemberId)}`;
    const memberRows = await runner.query(
      `SELECT id, ${colSql}
       FROM members
       ${whereClause}
       ORDER BY id ASC
       LIMIT ${memberBatchSize}`,
    );
    if (memberRows.length === 0) break;
    memberBatches++;
    totalMembers += memberRows.length;

    const batchMembers = new Map();
    for (const row of memberRows) {
      if (typeof row.id !== "string") throw new Error("Non-string member id encountered.");
      batchMembers.set(row.id, typeof row.unlocked_tags === "string" ? row.unlocked_tags : "{}");
    }
    const firstId = memberRows[0].id;
    const lastId = memberRows[memberRows.length - 1].id;
    lastMemberId = lastId;

    const batchR18gChat = new Set();
    const batchHcChat = new Set();

    if (metadata.taggedRoleMap.size > 0) {
      let convCursor = null;
      while (true) {
        const sql = convCursor === null
          ? `SELECT member_id, provider, role_id
             FROM member_conversations
             WHERE member_id >= ${sqlLiteral(firstId)} AND member_id <= ${sqlLiteral(lastId)}
             ORDER BY member_id ASC, provider ASC, role_id ASC
             LIMIT ${readLimit}`
          : `SELECT member_id, provider, role_id
             FROM member_conversations
             WHERE member_id <= ${sqlLiteral(lastId)}
               AND (member_id, provider, role_id) > (${sqlLiteral(convCursor.member_id)}, ${sqlLiteral(convCursor.provider)}, ${sqlLiteral(convCursor.role_id)})
             ORDER BY member_id ASC, provider ASC, role_id ASC
             LIMIT ${readLimit}`;
        const convRows = await runner.query(sql);
        for (const row of convRows) {
          if (!batchMembers.has(row.member_id)) continue;
          const flags = metadata.taggedRoleMap.get(`${row.provider}\0${row.role_id}`);
          if (!flags) continue;
          if (flags.isR18g) batchR18gChat.add(row.member_id);
          if (flags.isHardcore) batchHcChat.add(row.member_id);
        }
        if (convRows.length < readLimit) break;
        convCursor = convRows[convRows.length - 1];
      }
    }

    const batchPending = [];
    for (const [memberId, beforeRaw] of batchMembers) {
      const rChat = batchR18gChat.has(memberId);
      const rFav = metadata.favoritedR18g.has(memberId);
      const rPub = metadata.publishedR18g.has(memberId);
      const needR18g = rChat || rFav || rPub;

      const hChat = batchHcChat.has(memberId);
      const hFav = metadata.favoritedHardcore.has(memberId);
      const hPub = metadata.publishedHardcore.has(memberId);
      const needHc = hChat || hFav || hPub;

      if (rChat) r18gChattedCount++;
      if (rFav) r18gFavoritedCount++;
      if (rPub) r18gPublishedCount++;
      if (needR18g) r18gUnionCount++;

      if (hChat) hcChattedCount++;
      if (hFav) hcFavoritedCount++;
      if (hPub) hcPublishedCount++;
      if (needHc) hcUnionCount++;

      if (!needR18g && !needHc) continue;
      if (needR18g && needHc) both++;
      else if (needR18g) r18gOnly++;
      else hardcoreOnly++;

      const expectedKeys = [];
      if (needR18g) expectedKeys.push("r18g");
      if (needHc) expectedKeys.push("hardcore");

      const beforeObj = parseUnlockedJson(beforeRaw);
      const missingKeys = expectedKeys.filter(k => beforeObj[k] !== true);
      const needsWrite = missingKeys.length > 0;
      if (needsWrite) pendingUpdates++;
      else alreadySatisfied++;

      const entry = {
        memberId,
        before: beforeRaw,
        expectedKeys,
        missingKeys,
        patch: buildPatch(missingKeys, true),
        needsWrite,
      };
      if (!onMemberBatch) entries.push(entry);
      if (needsWrite) batchPending.push(entry);
    }

    if (onMemberBatch) {
      await onMemberBatch(batchPending, lastId);
    }

    if (memberBatches % 10 === 0 || memberRows.length < memberBatchSize) {
      const s = runner.stats();
      onProgress?.(`phase=members batches=${memberBatches} scanned=${totalMembers} eligible=${r18gOnly + hardcoreOnly + both} pending=${pendingUpdates} maxQueryRowsRead=${s.maxQueryRowsRead}`);
    }

    if (memberRows.length < memberBatchSize) break;
  }

  const stats = runner.stats();
  return {
    entries,
    summary: {
      hasUnlockedTagsColumn,
      totalMembers,
      memberBatches,
      taggedCards: {
        r18g: metadata.taggedR18g,
        hardcore: metadata.taggedHardcore,
        union: metadata.taggedCardsCount,
        approvedR18g: metadata.approvedR18g,
        approvedHardcore: metadata.approvedHardcore,
      },
      rules: {
        r18g: {
          chatted: r18gChattedCount,
          favorited: r18gFavoritedCount,
          published: r18gPublishedCount,
          union: r18gUnionCount,
        },
        hardcore: {
          chatted: hcChattedCount,
          favorited: hcFavoritedCount,
          published: hcPublishedCount,
          union: hcUnionCount,
        },
      },
      combined: {
        r18gOnly,
        hardcoreOnly,
        both,
        totalEligible: r18gOnly + hardcoreOnly + both,
      },
      writes: {
        alreadySatisfied,
        pendingUpdates,
      },
      queryCount: stats.queryCount,
      rowsRead: stats.rowsRead,
      maxQueryRowsRead: stats.maxQueryRowsRead,
    },
  };
}

export async function computePlan(adapter, {
  cardBatchSize = DEFAULT_CARD_BATCH_SIZE,
  memberBatchSize = DEFAULT_MEMBER_BATCH_SIZE,
  readLimit = DEFAULT_READ_LIMIT,
  favLimit,
  pauseMs = 0,
  onProgress,
} = {}) {
  assertIntRange(cardBatchSize, 1, 500, "--card-batch-size");
  assertIntRange(memberBatchSize, 1, 500, "--member-batch-size");
  assertIntRange(readLimit, 1, 2000, "--read-limit");
  const resolvedFavLimit = favLimit ?? Math.min(readLimit, DEFAULT_FAV_LIMIT_CAP);
  assertIntRange(resolvedFavLimit, 1, 2000, "--fav-limit");
  assertPauseMs(pauseMs);

  const runner = createRunner(adapter, { pauseMs });
  const hasUnlockedTagsColumn = await checkHasUnlockedTagsColumn(runner);
  const metadata = await loadTaggedMetadata(runner, { cardBatchSize, favLimit: resolvedFavLimit, onProgress });
  return scanMembersAndRules(runner, {
    hasUnlockedTagsColumn,
    metadata,
    memberBatchSize,
    readLimit,
    onProgress,
  });
}

function writeAtomicPrivateJson(targetPath, data) {
  const tmpPath = `${targetPath}.tmp.${process.pid}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", { flag: "w", mode: 0o600 });
  renameSync(tmpPath, targetPath);
}

export function writePlanFile(planPath, { mode, scope, entries }) {
  assertNonEmptyPath(planPath, "--plan");
  if (!planPath) throw new Error("--plan requires a non-empty file path.");
  const payload = {
    version: 1,
    mode,
    scope,
    createdAt: new Date().toISOString(),
    totalEligible: entries.length,
    entries: entries.map(entry => {
      assertMemberId(entry.memberId);
      return { memberId: entry.memberId, expectedKeys: [...entry.expectedKeys] };
    }),
  };
  writeFileSync(planPath, JSON.stringify(payload, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}

function loadAndValidatePlan(planPath, { mode, scope }) {
  const plan = JSON.parse(readFileSync(planPath, "utf8"));
  if (plan.version !== 1 || plan.mode !== mode || plan.scope !== scope || !Array.isArray(plan.entries)) {
    throw new Error("Plan file does not match the selected D1 environment.");
  }
  const seen = new Set();
  for (const entry of plan.entries) {
    assertMemberId(entry?.memberId);
    if (seen.has(entry.memberId)) {
      throw new Error("Duplicate memberId found in plan file.");
    }
    seen.add(entry.memberId);
    if (
      !Array.isArray(entry.expectedKeys) ||
      entry.expectedKeys.length === 0 ||
      !entry.expectedKeys.every(k => k === "r18g" || k === "hardcore")
    ) {
      throw new Error("Invalid expectedKeys in plan file.");
    }
  }
  return plan;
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

async function verifyBatchUnlocked(runner, batch) {
  const ids = batch.map(e => sqlLiteral(e.memberId)).join(",");
  const results = await runner.query(`SELECT id, unlocked_tags FROM members WHERE id IN (${ids})`);
  const byId = new Map(results.map(r => [r.id, parseUnlockedJson(r.unlocked_tags)]));
  for (const entry of batch) {
    const actual = byId.get(entry.memberId);
    if (!actual || !entry.expectedKeys.every(k => actual[k] === true)) {
      return false;
    }
  }
  return true;
}

function persistSnapshot(snapshotPath, snapshot, firstWrite) {
  if (firstWrite) {
    writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return;
  }
  writeAtomicPrivateJson(snapshotPath, snapshot);
}

function toSnapshotRecord(entry) {
  return {
    memberId: entry.memberId,
    before: entry.before,
    appliedKeys: [...entry.missingKeys],
  };
}

function mergeAppliedEntry(snapshot, record) {
  const existing = snapshot.appliedEntries.find(e => e.memberId === record.memberId);
  if (existing) {
    for (const k of record.appliedKeys) {
      if (!existing.appliedKeys.includes(k)) existing.appliedKeys.push(k);
    }
  } else {
    snapshot.appliedEntries.push({
      memberId: record.memberId,
      before: record.before,
      appliedKeys: [...record.appliedKeys],
    });
  }
}

function advanceLastMemberId(snapshot, candidateId) {
  if (typeof candidateId !== "string") return;
  if (snapshot.lastMemberId === null || candidateId > snapshot.lastMemberId) {
    snapshot.lastMemberId = candidateId;
  }
}

function validateSnapshotEntries(entries, fieldName) {
  if (!Array.isArray(entries)) throw new Error(`Invalid snapshot ${fieldName}.`);
  for (const entry of entries) {
    assertMemberId(entry?.memberId);
    if (!Array.isArray(entry.appliedKeys) || !entry.appliedKeys.every(k => k === "r18g" || k === "hardcore")) {
      throw new Error(`Invalid snapshot ${fieldName} appliedKeys.`);
    }
  }
}

function loadAndValidateResumeSnapshot(snapshotPath, { mode, scope }) {
  if (!existsSync(snapshotPath)) {
    throw new Error("Cannot --resume: snapshot file does not exist.");
  }
  const snap = JSON.parse(readFileSync(snapshotPath, "utf8"));
  if (snap.version !== 2 || snap.mode !== mode || snap.scope !== scope || !Array.isArray(snap.appliedEntries)) {
    throw new Error("Snapshot does not match the selected D1 environment.");
  }
  validateSnapshotEntries(snap.appliedEntries, "appliedEntries");
  const inFlight = snap.inFlightEntries ?? [];
  validateSnapshotEntries(inFlight, "inFlightEntries");
  if (snap.lastMemberId !== null && snap.lastMemberId !== undefined) {
    assertMemberId(snap.lastMemberId);
  }
  return {
    version: 2,
    mode: snap.mode,
    scope: snap.scope,
    createdAt: typeof snap.createdAt === "string" ? snap.createdAt : new Date().toISOString(),
    plannedCount: Number.isInteger(snap.plannedCount) ? snap.plannedCount : snap.appliedEntries.length,
    lastMemberId: snap.lastMemberId ?? null,
    inFlightEntries: inFlight.map(e => ({
      memberId: e.memberId,
      before: typeof e.before === "string" ? e.before : "{}",
      appliedKeys: [...e.appliedKeys],
    })),
    appliedEntries: snap.appliedEntries.map(e => ({
      memberId: e.memberId,
      before: typeof e.before === "string" ? e.before : "{}",
      appliedKeys: [...e.appliedKeys],
    })),
  };
}

async function reconcileInFlightEntries(runner, snapshot, snapshotPath) {
  if (snapshot.inFlightEntries.length === 0) return 0;
  const liveById = new Map();
  const ids = [...new Set(snapshot.inFlightEntries.map(e => e.memberId))];
  for (const idBatch of chunk(ids, READBACK_CHUNK_SIZE)) {
    const inSql = idBatch.map(sqlLiteral).join(",");
    const rows = await runner.query(`SELECT id, unlocked_tags FROM members WHERE id IN (${inSql})`);
    for (const row of rows) {
      liveById.set(row.id, parseUnlockedJson(row.unlocked_tags));
    }
  }
  let reconciled = 0;
  let allPrecedingCommitted = true;
  for (const entry of snapshot.inFlightEntries) {
    const actual = liveById.get(entry.memberId);
    const committedKeys = entry.appliedKeys.filter(k => actual?.[k] === true);
    if (committedKeys.length > 0) {
      mergeAppliedEntry(snapshot, {
        memberId: entry.memberId,
        before: entry.before,
        appliedKeys: committedKeys,
      });
      reconciled++;
    }
    if (committedKeys.length === entry.appliedKeys.length && allPrecedingCommitted) {
      advanceLastMemberId(snapshot, entry.memberId);
    } else {
      allPrecedingCommitted = false;
    }
  }
  snapshot.inFlightEntries = [];
  persistSnapshot(snapshotPath, snapshot, false);
  return reconciled;
}

function isStrictlyAscending(entries) {
  for (let i = 1; i < entries.length; i++) {
    if (!(entries[i].memberId > entries[i - 1].memberId)) return false;
  }
  return true;
}

function recordSkippedEntry(skipped, snapshotPath, entry, err) {
  const errMsg = String(err instanceof Error ? err.message : err).slice(0, 200);
  const existing = skipped.find(s => s.memberId === entry.memberId);
  if (existing) {
    existing.error = errMsg;
  } else {
    skipped.push({ memberId: entry.memberId, error: errMsg });
  }
  writeAtomicPrivateJson(`${snapshotPath}.skipped.json`, { version: 1, skipped });
}

function clearSkippedEntry(skipped, snapshotPath, memberId) {
  const idx = skipped.findIndex(s => s.memberId === memberId);
  if (idx === -1) return;
  skipped.splice(idx, 1);
  writeAtomicPrivateJson(`${snapshotPath}.skipped.json`, { version: 1, skipped });
}

async function applyPendingWriteBatches(runner, pendingEntries, { batchSize, snapshot, snapshotPath, skipped, state }) {
  for (const batch of chunk(pendingEntries, batchSize)) {
    state.writeBatches++;
    // Write-ahead: record the batch in snapshot.inFlightEntries BEFORE sending UPDATE to D1 so a crash,
    // lost Wrangler response, or readback failure still leaves a rollbackable record.
    snapshot.inFlightEntries = batch.map(toSnapshotRecord);
    persistSnapshot(snapshotPath, snapshot, false);

    let batchWriteOk = false;
    let batchWriteErr = null;
    try {
      await runner.exec(buildPatchUpdateSql(batch));
      batchWriteOk = true;
    } catch (err) {
      batchWriteErr = err;
    }

    if (batchWriteOk) {
      // Verification runs outside write-fallback catch so a readback error always aborts
      // (leaving inFlightEntries intact for safe restore or --resume reconciliation!).
      if (!(await verifyBatchUnlocked(runner, batch))) {
        throw new ReadbackMismatchError(`Write batch ${state.writeBatches} failed immediate readback verification.`);
      }
      for (const entry of batch) {
        mergeAppliedEntry(snapshot, toSnapshotRecord(entry));
        clearSkippedEntry(skipped, snapshotPath, entry.memberId);
      }
      snapshot.inFlightEntries = [];
      if (skipped.length === 0) {
        advanceLastMemberId(snapshot, batch[batch.length - 1].memberId);
      }
      persistSnapshot(snapshotPath, snapshot, false);
      state.updated += batch.length;
    } else if (batch.length === 1) {
      // Single-row fallback per SOP §5: persist skipped row immediately and freeze cursor before it.
      snapshot.inFlightEntries = [];
      persistSnapshot(snapshotPath, snapshot, false);
      recordSkippedEntry(skipped, snapshotPath, batch[0], batchWriteErr);
    } else {
      snapshot.inFlightEntries = [];
      persistSnapshot(snapshotPath, snapshot, false);
      for (const entry of batch) {
        snapshot.inFlightEntries = [toSnapshotRecord(entry)];
        persistSnapshot(snapshotPath, snapshot, false);
        let rowWriteOk = false;
        let rowWriteErr = null;
        try {
          await runner.exec(buildPatchUpdateSql([entry]));
          rowWriteOk = true;
        } catch (err) {
          rowWriteErr = err;
        }
        if (rowWriteOk) {
          if (!(await verifyBatchUnlocked(runner, [entry]))) {
            throw new ReadbackMismatchError("Single-row immediate readback verification failed.");
          }
          mergeAppliedEntry(snapshot, toSnapshotRecord(entry));
          clearSkippedEntry(skipped, snapshotPath, entry.memberId);
          snapshot.inFlightEntries = [];
          if (skipped.length === 0) {
            advanceLastMemberId(snapshot, entry.memberId);
          }
          persistSnapshot(snapshotPath, snapshot, false);
          state.updated++;
        } else {
          snapshot.inFlightEntries = [];
          persistSnapshot(snapshotPath, snapshot, false);
          recordSkippedEntry(skipped, snapshotPath, entry, rowWriteErr);
        }
      }
    }
  }
}

export async function applyBackfill(adapter, {
  mode,
  scope,
  snapshotPath,
  planPath,
  resume = false,
  cardBatchSize = DEFAULT_CARD_BATCH_SIZE,
  memberBatchSize = DEFAULT_MEMBER_BATCH_SIZE,
  readLimit = DEFAULT_READ_LIMIT,
  favLimit,
  batchSize = DEFAULT_WRITE_BATCH_SIZE,
  pauseMs = 0,
  onProgress,
}) {
  assertNonEmptyPath(snapshotPath, "--snapshot");
  assertNonEmptyPath(planPath, "--plan");
  if (!snapshotPath) throw new Error("Supply --snapshot <private-path> before applying.");
  assertIntRange(batchSize, 1, 100, "--batch-size");
  assertIntRange(cardBatchSize, 1, 500, "--card-batch-size");
  assertIntRange(memberBatchSize, 1, 500, "--member-batch-size");
  assertIntRange(readLimit, 1, 2000, "--read-limit");
  const resolvedFavLimit = favLimit ?? Math.min(readLimit, DEFAULT_FAV_LIMIT_CAP);
  assertIntRange(resolvedFavLimit, 1, 2000, "--fav-limit");
  assertPauseMs(pauseMs);

  const plan = planPath !== undefined ? loadAndValidatePlan(planPath, { mode, scope }) : null;
  let snapshot;
  let resumedFromApplied = 0;
  if (resume) {
    snapshot = loadAndValidateResumeSnapshot(snapshotPath, { mode, scope });
    resumedFromApplied = snapshot.appliedEntries.length;
  }

  const runner = createRunner(adapter, { pauseMs });
  const hasUnlockedTagsColumn = await checkHasUnlockedTagsColumn(runner);
  if (!hasUnlockedTagsColumn) {
    throw new Error("members.unlocked_tags column does not exist. Apply the discovery_tag_unlocks migration first.");
  }

  let reconciledInFlight = 0;
  const skipped = [];
  if (resume) {
    reconciledInFlight = await reconcileInFlightEntries(runner, snapshot, snapshotPath);
    const priorSkippedPath = `${snapshotPath}.skipped.json`;
    if (existsSync(priorSkippedPath)) {
      try {
        const prior = JSON.parse(readFileSync(priorSkippedPath, "utf8"));
        if (Array.isArray(prior?.skipped)) skipped.push(...prior.skipped);
      } catch { /* Ignore unreadable prior sidecar; new skips will still be recorded. */ }
    }
  } else {
    snapshot = {
      version: 2,
      mode,
      scope,
      createdAt: new Date().toISOString(),
      plannedCount: 0,
      lastMemberId: null,
      inFlightEntries: [],
      appliedEntries: [],
    };
    // Reserve snapshot path atomically (0600, fail if file already exists) before any D1 write.
    persistSnapshot(snapshotPath, snapshot, true);
  }

  const state = { updated: 0, writeBatches: 0 };

  if (plan) {
    let alreadySatisfied = 0;
    let missingMembers = 0;
    let plannedUpdates = 0;
    let remainingPlanEntries = plan.entries;
    if (resume) {
      const appliedKeysById = new Map(snapshot.appliedEntries.map(e => [e.memberId, new Set(e.appliedKeys)]));
      const skippedIds = new Set(skipped.map(s => s.memberId));
      const canUseCursor = snapshot.lastMemberId !== null && isStrictlyAscending(plan.entries);
      remainingPlanEntries = [];
      for (const item of plan.entries) {
        const doneByCursor = canUseCursor && item.memberId <= snapshot.lastMemberId && !skippedIds.has(item.memberId);
        const appliedKeys = appliedKeysById.get(item.memberId);
        const doneByApplied = appliedKeys !== undefined && item.expectedKeys.every(k => appliedKeys.has(k));
        if (doneByCursor || doneByApplied) {
          alreadySatisfied++;
        } else {
          remainingPlanEntries.push(item);
        }
      }
    }

    const chunks = chunk(remainingPlanEntries, batchSize);
    for (let i = 0; i < chunks.length; i++) {
      const planBatch = chunks[i];
      const inSql = planBatch.map(e => sqlLiteral(e.memberId)).join(",");
      const liveRows = await runner.query(`SELECT id, unlocked_tags FROM members WHERE id IN (${inSql})`);
      const liveById = new Map(liveRows.map(r => [r.id, typeof r.unlocked_tags === "string" ? r.unlocked_tags : "{}"]));

      const pending = [];
      for (const item of planBatch) {
        if (!liveById.has(item.memberId)) {
          missingMembers++;
          continue;
        }
        const beforeRaw = liveById.get(item.memberId);
        const beforeObj = parseUnlockedJson(beforeRaw);
        const missingKeys = item.expectedKeys.filter(k => beforeObj[k] !== true);
        if (missingKeys.length === 0) {
          alreadySatisfied++;
          continue;
        }
        plannedUpdates++;
        pending.push({
          memberId: item.memberId,
          before: beforeRaw,
          expectedKeys: item.expectedKeys,
          missingKeys,
          patch: buildPatch(missingKeys, true),
          needsWrite: true,
        });
      }

      snapshot.plannedCount = Math.max(snapshot.plannedCount, snapshot.appliedEntries.length + pending.length);
      if (pending.length > 0) {
        await applyPendingWriteBatches(runner, pending, { batchSize, snapshot, snapshotPath, skipped, state });
      }
      if (skipped.length === 0) {
        advanceLastMemberId(snapshot, planBatch[planBatch.length - 1].memberId);
      }
      if ((i + 1) % 10 === 0 || i + 1 === chunks.length) {
        const s = runner.stats();
        onProgress?.(`phase=apply-plan batch=${i + 1}/${chunks.length} updated=${state.updated} totalApplied=${snapshot.appliedEntries.length} skipped=${skipped.length} maxQueryRowsRead=${s.maxQueryRowsRead}`);
      }
    }
    snapshot.plannedCount = Math.max(snapshot.plannedCount, snapshot.appliedEntries.length);
    persistSnapshot(snapshotPath, snapshot, false);
    if (skipped.length > 0) {
      writeAtomicPrivateJson(`${snapshotPath}.skipped.json`, { version: 1, skipped });
    }
    const s = runner.stats();
    return {
      mode,
      source: "plan",
      resumed: Boolean(resume),
      resumedFromApplied,
      reconciledInFlight,
      totalEligible: plan.entries.length,
      alreadySatisfied,
      missingMembers,
      plannedUpdates,
      updated: state.updated,
      totalApplied: snapshot.appliedEntries.length,
      skipped: skipped.length,
      batches: state.writeBatches,
      queryCount: s.queryCount,
      rowsRead: s.rowsRead,
      maxQueryRowsRead: s.maxQueryRowsRead,
      rowsWritten: s.rowsWritten,
    };
  }

  // Streaming member-ID-range mode (no --plan): reads & writes per member batch with strict per-query row caps.
  const metadata = await loadTaggedMetadata(runner, { cardBatchSize, favLimit: resolvedFavLimit, onProgress });
  const scan = await scanMembersAndRules(runner, {
    hasUnlockedTagsColumn,
    metadata,
    memberBatchSize,
    readLimit,
    startAfterMemberId: resume ? snapshot.lastMemberId : null,
    onProgress,
    onMemberBatch: async (batchPending, lastId) => {
      snapshot.plannedCount += batchPending.length;
      if (batchPending.length > 0) {
        await applyPendingWriteBatches(runner, batchPending, { batchSize, snapshot, snapshotPath, skipped, state });
      }
      if (skipped.length === 0) {
        advanceLastMemberId(snapshot, lastId);
      }
    },
  });
  snapshot.plannedCount = Math.max(snapshot.plannedCount, snapshot.appliedEntries.length);
  persistSnapshot(snapshotPath, snapshot, false);

  if (skipped.length > 0) {
    writeAtomicPrivateJson(`${snapshotPath}.skipped.json`, { version: 1, skipped });
  }

  const s = runner.stats();
  return {
    mode,
    source: "live-stream",
    resumed: Boolean(resume),
    resumedFromApplied,
    reconciledInFlight,
    totalEligible: scan.summary.combined.totalEligible,
    alreadySatisfied: scan.summary.writes.alreadySatisfied,
    plannedUpdates: scan.summary.writes.pendingUpdates,
    updated: state.updated,
    totalApplied: snapshot.appliedEntries.length,
    skipped: skipped.length,
    batches: state.writeBatches,
    memberBatches: scan.summary.memberBatches,
    queryCount: s.queryCount,
    rowsRead: s.rowsRead,
    maxQueryRowsRead: s.maxQueryRowsRead,
    rowsWritten: s.rowsWritten,
  };
}

export async function readbackBackfill(adapter, {
  mode,
  scope,
  snapshotPath,
  cardBatchSize = DEFAULT_CARD_BATCH_SIZE,
  memberBatchSize = DEFAULT_MEMBER_BATCH_SIZE,
  readLimit = DEFAULT_READ_LIMIT,
  favLimit,
  pauseMs = 0,
  onProgress,
} = {}) {
  assertNonEmptyPath(snapshotPath, "--snapshot");
  assertPauseMs(pauseMs);
  if (snapshotPath !== undefined) {
    const snap = JSON.parse(readFileSync(snapshotPath, "utf8"));
    if (snap.version !== 2 || (mode && snap.mode !== mode) || (scope && snap.scope !== scope) || !Array.isArray(snap.appliedEntries)) {
      throw new Error("Snapshot does not match the selected D1 environment.");
    }
    const runner = createRunner(adapter, { pauseMs });
    let verified = 0;
    let missing = 0;
    let missingR18g = 0;
    let missingHardcore = 0;
    const chunks = chunk(snap.appliedEntries, READBACK_CHUNK_SIZE);
    for (let i = 0; i < chunks.length; i++) {
      const batch = chunks[i];
      for (const entry of batch) assertMemberId(entry.memberId);
      const ids = batch.map(e => sqlLiteral(e.memberId)).join(",");
      const results = await runner.query(`SELECT id, unlocked_tags FROM members WHERE id IN (${ids})`);
      const byId = new Map(results.map(r => [r.id, parseUnlockedJson(r.unlocked_tags)]));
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
      if ((i + 1) % 10 === 0 || i + 1 === chunks.length) {
        onProgress?.(`phase=readback batch=${i + 1}/${chunks.length} verified=${verified} missing=${missing}`);
      }
    }
    const s = runner.stats();
    return {
      source: "snapshot",
      totalEligible: snap.appliedEntries.length,
      inFlightCount: Array.isArray(snap.inFlightEntries) ? snap.inFlightEntries.length : 0,
      verified,
      missing,
      missingR18g,
      missingHardcore,
      queryCount: s.queryCount,
      rowsRead: s.rowsRead,
      maxQueryRowsRead: s.maxQueryRowsRead,
    };
  }

  const plan = await computePlan(adapter, { cardBatchSize, memberBatchSize, readLimit, favLimit, pauseMs, onProgress });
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
    queryCount: plan.summary.queryCount,
    rowsRead: plan.summary.rowsRead,
    maxQueryRowsRead: plan.summary.maxQueryRowsRead,
  };
}

export async function restoreSnapshot(adapter, { mode, scope, snapshotPath, batchSize = DEFAULT_WRITE_BATCH_SIZE, pauseMs = 0, onProgress }) {
  assertNonEmptyPath(snapshotPath, "--snapshot");
  if (!snapshotPath) throw new Error("Supply --snapshot <private-path> to restore.");
  assertIntRange(batchSize, 1, 100, "--batch-size");
  assertPauseMs(pauseMs);
  const snap = JSON.parse(readFileSync(snapshotPath, "utf8"));
  if (snap.version !== 2 || snap.mode !== mode || snap.scope !== scope || !Array.isArray(snap.appliedEntries)) {
    throw new Error("Snapshot does not match the selected D1 environment.");
  }
  // Include any write-ahead inFlightEntries (deduped by memberId, unioning appliedKeys) so an aborted
  // batch that committed on D1 before readback is also safely rolled back.
  const rollbackByMember = new Map();
  const allEntries = [
    ...snap.appliedEntries,
    ...(Array.isArray(snap.inFlightEntries) ? snap.inFlightEntries : []),
  ];
  for (const entry of allEntries) {
    assertMemberId(entry?.memberId);
    if (!Array.isArray(entry.appliedKeys) || !entry.appliedKeys.every(k => k === "r18g" || k === "hardcore")) {
      throw new Error("Invalid snapshot appliedKeys.");
    }
    const existing = rollbackByMember.get(entry.memberId);
    if (existing) {
      for (const k of entry.appliedKeys) {
        if (!existing.appliedKeys.includes(k)) existing.appliedKeys.push(k);
      }
    } else {
      rollbackByMember.set(entry.memberId, { memberId: entry.memberId, appliedKeys: [...entry.appliedKeys] });
    }
  }

  const runner = createRunner(adapter, { pauseMs });
  let restored = 0;
  const batches = chunk([...rollbackByMember.values()], batchSize);
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    // Remove ONLY the keys this backfill actually added (via json_patch null), preserving any concurrent unlocks
    // on other tags and keeping every batch statement strictly <= ~17 KB (well under D1's 100 KB limit).
    const patchBatch = batch.map(entry => ({
      memberId: entry.memberId,
      patch: buildPatch(entry.appliedKeys, null),
      appliedKeys: entry.appliedKeys,
    }));
    await runner.exec(buildPatchUpdateSql(patchBatch));
    const ids = patchBatch.map(e => sqlLiteral(e.memberId)).join(",");
    const results = await runner.query(`SELECT id, unlocked_tags FROM members WHERE id IN (${ids})`);
    const byId = new Map(results.map(r => [r.id, parseUnlockedJson(r.unlocked_tags)]));
    for (const entry of patchBatch) {
      const actual = byId.get(entry.memberId);
      if (!actual || entry.appliedKeys.some(k => actual[k] === true)) {
        throw new ReadbackMismatchError(`Restore batch ${i + 1}/${batches.length} failed readback verification.`);
      }
    }
    restored += batch.length;
    if ((i + 1) % 10 === 0 || i + 1 === batches.length) {
      onProgress?.(`phase=restore batch=${i + 1}/${batches.length} restored=${restored}`);
    }
  }
  const s = runner.stats();
  return { mode, restored, batches: batches.length, queryCount: s.queryCount, rowsRead: s.rowsRead, rowsWritten: s.rowsWritten };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      remote: { type: "boolean", default: false },
      "persist-to": { type: "string" },
      config: { type: "string" },
      plan: { type: "string" },
      snapshot: { type: "string" },
      resume: { type: "boolean", default: false },
      "card-batch-size": { type: "string", default: String(DEFAULT_CARD_BATCH_SIZE) },
      "member-batch-size": { type: "string", default: String(DEFAULT_MEMBER_BATCH_SIZE) },
      "read-limit": { type: "string", default: String(DEFAULT_READ_LIMIT) },
      "batch-size": { type: "string", default: String(DEFAULT_WRITE_BATCH_SIZE) },
      "pause-ms": { type: "string" },
      progress: { type: "boolean" },
      quiet: { type: "boolean", default: false },
    },
  });
  const [command = "dry-run"] = positionals;
  if (positionals.length > 1 || !["dry-run", "apply", "readback", "restore"].includes(command)) {
    throw new Error(
      "Usage: node scripts/backfill-tag-unlocks.mjs [dry-run|apply|readback|restore] [--remote] [--persist-to DIR] [--config PATH] [--plan PATH] [--snapshot PATH] [--resume] [--member-batch-size N] [--read-limit N] [--card-batch-size N] [--batch-size N] [--pause-ms N] [--progress] [--quiet]",
    );
  }
  assertNonEmptyPath(values.plan, "--plan");
  assertNonEmptyPath(values.snapshot, "--snapshot");
  assertNonEmptyPath(values.config, "--config");
  assertNonEmptyPath(values["persist-to"], "--persist-to");

  if (values.remote && !process.env.CLOUDFLARE_ACCOUNT_ID) {
    throw new Error("Set CLOUDFLARE_ACCOUNT_ID before running with --remote.");
  }
  if (values.remote && values["persist-to"] !== undefined) {
    throw new Error("--persist-to is only valid for local D1.");
  }
  if (values.resume && command !== "apply") {
    throw new Error("--resume is only valid for apply.");
  }
  if (command === "dry-run" && values.snapshot !== undefined) {
    throw new Error("dry-run is strictly read-only and does not take --snapshot.");
  }
  if (command === "dry-run" && values.plan !== undefined && existsSync(values.plan)) {
    throw new Error("Plan file already exists; choose a new --plan path.");
  }
  if ((command === "readback" || command === "restore") && values.plan !== undefined) {
    throw new Error(`${command} does not take --plan.`);
  }

  const cardBatchSize = Number(values["card-batch-size"]);
  const memberBatchSize = Number(values["member-batch-size"]);
  const readLimit = Number(values["read-limit"]);
  const batchSize = Number(values["batch-size"]);
  const pauseMs = values["pause-ms"] !== undefined ? Number(values["pause-ms"]) : (values.remote ? DEFAULT_REMOTE_PAUSE_MS : 0);
  assertIntRange(cardBatchSize, 1, 500, "--card-batch-size");
  assertIntRange(memberBatchSize, 1, 500, "--member-batch-size");
  assertIntRange(readLimit, 1, 2000, "--read-limit");
  assertIntRange(batchSize, 1, 100, "--batch-size");
  assertPauseMs(pauseMs);

  const mode = values.remote ? "remote" : "local";
  const d1Config = readD1Config(values.config);
  if (values.remote && d1Config.accountId && d1Config.accountId !== process.env.CLOUDFLARE_ACCOUNT_ID) {
    throw new Error("wrangler.toml account_id does not match CLOUDFLARE_ACCOUNT_ID.");
  }
  const resolvedPersistTo = values.remote
    ? undefined
    : resolve(values["persist-to"] ?? resolve(dirname(d1Config.configPath), ".wrangler/state"));
  const scope = values.remote
    ? `${process.env.CLOUDFLARE_ACCOUNT_ID}:${d1Config.databaseId}`
    : `${resolvedPersistTo}:${d1Config.databaseId}`;
  const showProgress = values.quiet ? false : (values.progress ?? values.remote);
  const onProgress = showProgress ? (line) => console.error(`[backfill] ${line}`) : undefined;
  const adapter = createWranglerAdapter({ mode, persistTo: resolvedPersistTo, config: d1Config.configPath });

  if (command === "dry-run") {
    const { entries, summary } = await computePlan(adapter, { cardBatchSize, memberBatchSize, readLimit, pauseMs, onProgress });
    if (values.plan !== undefined) {
      writePlanFile(values.plan, { mode, scope, entries });
    }
    console.log(JSON.stringify({ mode, ...summary }, null, 2));
    return;
  }
  if (command === "apply") {
    const result = await applyBackfill(adapter, {
      mode,
      scope,
      snapshotPath: values.snapshot,
      planPath: values.plan,
      resume: values.resume,
      cardBatchSize,
      memberBatchSize,
      readLimit,
      batchSize,
      pauseMs,
      onProgress,
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.skipped > 0) process.exitCode = 1;
    return;
  }
  if (command === "readback") {
    const result = await readbackBackfill(adapter, {
      mode,
      scope,
      snapshotPath: values.snapshot,
      cardBatchSize,
      memberBatchSize,
      readLimit,
      pauseMs,
      onProgress,
    });
    console.log(JSON.stringify({ mode, ...result }, null, 2));
    if (result.missing > 0) process.exitCode = 1;
    return;
  }
  if (command === "restore") {
    const result = await restoreSnapshot(adapter, { mode, scope, snapshotPath: values.snapshot, batchSize, pauseMs, onProgress });
    console.log(JSON.stringify(result, null, 2));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
