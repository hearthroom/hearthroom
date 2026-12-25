import { env, SELF } from "cloudflare:test";
import { ADULT_TAG_KEYS } from "../shared/tag-catalog";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/types";
import { type ListOptions, catalogAndRatingCounts, rankedFandoms, topTags, catalogTagCounts, getAuthor, listCardIds, ratingCounts, upsertCard } from "../src/cards";
import { NOV_20_DAILY_COHORT_START, NOV_20_OUTAGE_START, RANK_DURATION, RANK_OUTAGES } from "../src/rank-settlement";
import { rankMaintenance, rankTransport } from "../src/rank-maintenance";
import { DEFAULT_PROVIDER } from "../src/providers";
import { countTop, listTop, postComment, setLike, type CommentTarget } from "../src/comments";
import { publicCandidatePage, publicCandidates } from "../src/work-pagination";
import { filterPublicRows, localWorkPolicies, provePublicAggregates } from "../src/work-read";
import { readOwnerVisibilities } from "../src/work-sharing";
import { workPolicyGateway, type ManagedWork } from "../src/work-policy";
import { bearer, identities, makeMember, resetDb, restoreUpstream, role } from "./helpers";
import { seal, sign } from "../src/community/crypto";
import { cravingKey, localDay } from "../shared/suki-care";
import { tagNamesFor } from "../shared/tag-catalog";
import { bindOwnedHistory } from "../src/owned-history";

type QueryRecord = { sql: string; reads: number; writes: number; rows: number; plan: string[] };

describe("rank outage query costs", () => {
  beforeEach(resetDb);
  afterEach(() => vi.restoreAllMocks());

  it("seeks only publication ranges with unfinished settlement work, including old partial periods", async () => {
    const local = (date: string) => Date.parse(`${date}T12:00:00+08:00`);
    const closed = local("2026-10-05");
    const partial = local("2026-10-06");
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1800)
        INSERT INTO cards(id,provider,source_role_id,author_num_id,registered_at,last_synced_at,status)
        SELECT 100000+i,'arkolink','closed-'||i,11,?,1,'approved' FROM n`).bind(closed),
      env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,author_num_id,registered_at,last_synced_at,status)
        VALUES(102001,'arkolink','partial',11,?,1,'approved')`).bind(partial),
      env.DB.prepare("INSERT INTO rank_publications SELECT id,registered_at,registered_at FROM cards"),
      env.DB.prepare(`INSERT INTO rank_settlements(zone,window,period,settled_at,receipt,snapshot) VALUES
        ('clean','day','2026-10-05',1,'clean-day','{}'),('all','day','2026-10-05',1,'all-day','{}'),
        ('clean','week','2026-10-05',1,'clean-week','{}'),('all','week','2026-10-05',1,'all-week','{}'),
        ('clean','month','2026-10-01',1,'clean-month','{}'),('all','month','2026-10-01',1,'all-month','{}'),
        ('clean','day','2026-10-06',1,'partial-day','{}')`),
    ]);
    const heats = vi.spyOn(rankTransport, "heats").mockImplementation(async (_env, windows) =>
      windows.map(window => ({ ...window, heat: 150, complete: true })));
    const tracked = instrumentReadsWrites(env.DB, true);
    await rankMaintenance({ ...env, DB: tracked.db }, local("2026-12-09"));

    expect(heats.mock.calls.flatMap(([, windows]) => windows.map(window => window.roleId))).toEqual(["partial"]);
    expect(await env.DB.prepare("SELECT receipt FROM rank_settlements WHERE zone='clean' AND window='day' AND period='2026-10-06'").first("receipt")).toBe("partial-day");
    expect(await env.DB.prepare("SELECT heat FROM rank_window_scores WHERE card_id=102001 AND window='day'").first("heat")).toBe(150);
    const eligibility = tracked.log.find(query => query.sql.includes("AS hosted,p.published_at"));
    expect(eligibility?.rows).toBe(1);
    expect(eligibility?.reads).toBeLessThan(30);
    expect(eligibility?.plan.join("\n")).toMatch(/rank_publications_at \(published_at>\? AND published_at<\?\)/);
  });

  it("bounds reads for overlapping weekly registration ranges without changing eligibility or ties", async () => {
    const outage = RANK_OUTAGES[1];
    const now = outage.end + 2 * RANK_DURATION.day;
    const since = now - RANK_DURATION.week;
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<300)
        INSERT INTO cards(id,provider,source_role_id,author_num_id,zone,registered_at,last_synced_at,status,heat)
        SELECT 100000+i,'arkolink','current-'||i,11,CASE WHEN i%2=0 THEN 'all' ELSE 'zh' END,?,1,'approved',50 FROM n`).bind(since),
      env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,author_num_id,zone,registered_at,last_synced_at,status,heat)
        VALUES (100301,'arkolink','restored',11,'zh',?,1,'approved',70),
               (100302,'arkolink','expired',11,'zh',?,1,'approved',100),
               (100303,'arkolink','unshared',11,'zh',?,1,'unshared',100)`)
        .bind(since - 6 * 3_600_000, since - RANK_DURATION.week, since),
      env.DB.prepare("INSERT INTO rank_publications SELECT id,registered_at,registered_at FROM cards"),
    ]);
    const tracked = instrumentReadsWrites(env.DB, true);
    const options = { sort: "hot", zone: "zh", boardWindow: "week", since, limit: 3, offset: 0,
      rankOutageExposure: [{ ...outage, startedAt: now - 60_000, maxAdjustment: 0 }] } as const;
    const first = await listCardIds(tracked.db, options);
    expect(first).toMatchObject({ rows: [{ id: "100301" }, { id: "100002" }, { id: "100004" }], hasNext: true });
    expect((await listCardIds(tracked.db, { ...options, offset: 3 })).rows)
      .toEqual([{ id: "100006" }, { id: "100008" }, { id: "100010" }]);
    expect(await listCardIds(tracked.db, { ...options, indexedCatalog: true })).toEqual(first);
    const selection = tracked.log.find(query => query.sql.includes("WITH rank_candidates"));
    expect(selection?.reads).toBeLessThan(2_250);
  });
});

describe("rank outage exposure evaluation bounds", () => {
  const outage = RANK_OUTAGES[1];
  beforeAll(async () => {
    await resetDb();
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<2200)
        INSERT INTO cards(id,provider,source_role_id,author_num_id,zone,registered_at,last_synced_at,status,heat)
        SELECT 100000+i,'arkolink','historical-'||i,11,'zh',?,1,'approved',100 FROM n`).bind(outage.start - 90 * 86_400_000),
      env.DB.prepare("INSERT INTO rank_publications SELECT id,registered_at,registered_at FROM cards"),
    ]);
  });
  afterAll(resetDb);

  it.each(["day", "week", "month"] as const)("limits %s exposure evaluation to indexed candidates", async board => {
    const duration = RANK_DURATION[board];
    const now = outage.end + duration + 1_800_000;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM rank_publications WHERE card_id IN (102301, 102302, 102303)"),
      env.DB.prepare("DELETE FROM cards WHERE id IN (102301, 102302, 102303)"),
      env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,author_num_id,zone,registered_at,last_synced_at,status,heat)
        VALUES(102301,'arkolink','restored-by-publication',11,'zh',?,1,'approved',50),
              (102302,'arkolink','ordinary',11,'zh',?,1,'approved',40),
              (102303,'arkolink','outside',11,'zh',?,1,'approved',60)`).bind(outage.end + 600_000, now - 1000, outage.end + 600_000),
      env.DB.prepare(`INSERT INTO rank_publications(card_id,published_at,captured_at)
        VALUES(102301,?,?),(102302,?,?),(102303,?,?)`)
        .bind(outage.end - 1, outage.end + 600_000, now - 1000, now - 1000, outage.end + 600_000, outage.end + 600_000),
    ]);
    const tracked = instrumentReadsWrites(env.DB, true);
    const options = { sort: "hot", zone: "zh", boardWindow: board, since: now - duration, limit: 5, offset: 0,
      rankOutageExposure: [{ ...outage, startedAt: outage.end + 60_000, maxAdjustment: 0 }] } as const;
    expect((await listCardIds(tracked.db, options)).rows).toEqual([{ id: "102301" }, { id: "102302" }]);
    const selection = tracked.log.find(query => query.sql.includes("WITH RECURSIVE"));
    if (board !== "month") {
      expect(selection?.reads).toBeLessThan(100);
      expect(selection?.plan.join("\n")).toMatch(/idx_cards_\w+ .*registered_at>\?/);
    }
    expect(selection?.plan.filter(step => /SEARCH p USING INTEGER PRIMARY KEY/.test(step))).toHaveLength(1);
  });
});

const legacyLocalPolicySql =
  "SELECT * FROM managed_work_access WHERE provider='arkolink' AND source_role_id IN(SELECT value FROM json_each(?))";

function instrumentReadsWrites(db: D1Database, explain = false): { db: D1Database; log: QueryRecord[] } {
  const log: QueryRecord[] = [];
  const wrapStmt = (stmt: D1PreparedStatement, sql: string, bound: unknown[] = []): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop) {
        if (prop === "bind") {
          return (...values: unknown[]) => wrapStmt(target.bind(...values), sql, values);
        }
        if (prop === "all" || prop === "first" || prop === "run") {
          return async () => {
            let plan: string[] = [];
            if (explain && /^\s*(?:SELECT|WITH)\b/i.test(sql)) {
              const p = await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...bound).all<{ detail: string }>();
              plan = p.results.map((r) => r.detail);
            }
            if (prop === "all") {
              const res = await target.all();
              log.push({ sql, reads: res.meta?.rows_read ?? 0, writes: res.meta?.rows_written ?? 0, rows: res.results.length, plan });
              return res;
            }
            if (prop === "first") {
              // Capture meta via all() on a clone or target.first() — use raw execution via all() only for SELECT measurement if needed.
              const res = await target.all();
              log.push({ sql, reads: res.meta?.rows_read ?? 0, writes: res.meta?.rows_written ?? 0, rows: res.results.length, plan });
              return (res.results[0] ?? null) as never;
            }
            const res = await target.run();
            log.push({ sql, reads: res.meta?.rows_read ?? 0, writes: res.meta?.rows_written ?? 0, rows: 0, plan });
            return res;
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

  // Track original sql + binds for batch statements too.
  const stmtMeta = new WeakMap<object, { sql: string; bound: unknown[]; raw: D1PreparedStatement }>();
  const trackStmt = (raw: D1PreparedStatement, sql: string, bound: unknown[] = []): D1PreparedStatement => {
    const proxied = wrapStmt(raw, sql, bound);
    const outer = new Proxy(proxied, {
      get(target, prop) {
        if (prop === "bind") {
          return (...values: unknown[]) => trackStmt(raw.bind(...values), sql, values);
        }
        return Reflect.get(target, prop);
      },
    });
    stmtMeta.set(outer, { sql, bound, raw });
    return outer;
  };

  const wrapDb = <D extends object>(source: D): D =>
    new Proxy(source, {
      get(target, prop) {
        if (prop === "withSession") {
          return (constraint?: string) => wrapDb((target as unknown as D1Database).withSession(constraint));
        }
        if (prop === "prepare") {
          return (sql: string) => trackStmt((target as unknown as D1Database).prepare(sql), sql);
        }
        if (prop === "batch") {
          return async <T = unknown>(statements: D1PreparedStatement[]) => {
            const metas = statements.map((s) => stmtMeta.get(s));
            const rawStmts = statements.map((s, i) => metas[i]?.raw ?? s);
            const plans: string[][] = [];
            for (let i = 0; i < rawStmts.length; i++) {
              const m = metas[i];
              if (explain && m && /^\s*(?:SELECT|WITH)\b/i.test(m.sql)) {
                const p = await db.prepare(`EXPLAIN QUERY PLAN ${m.sql}`).bind(...m.bound).all<{ detail: string }>();
                plans.push(p.results.map((r) => r.detail));
              } else {
                plans.push([]);
              }
            }
            const results = await (target as unknown as D1Database).batch<T>(rawStmts);
            results.forEach((res, i) => {
              log.push({
                sql: metas[i]?.sql ?? "<batch>",
                reads: res.meta?.rows_read ?? 0,
                writes: res.meta?.rows_written ?? 0,
                rows: res.results?.length ?? 0,
                plan: plans[i] ?? [],
              });
            });
            return results;
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return { db: wrapDb(db), log };
}

describe("D1 read optimization: author heat candidates", () => {
  let author = "";
  let linkedFrom = "";
  let aliasMember = "";

  beforeAll(async () => {
    await resetDb();
    author = await makeMember(11);
    linkedFrom = await makeMember(22);
    aliasMember = await makeMember(33);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO member_connections VALUES ('arkolink','22',?,1)").bind(author),
      env.DB.prepare("UPDATE member_identities SET external_id='00011' WHERE member_id=?").bind(aliasMember),
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<3000)
        INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,heat,talk_num,registered_at,last_synced_at,status)
        SELECT 200000+n,'arkolink','unrelated-'||n,'zh',999,'Other',500+n,50,n,n,'approved' FROM seq`),
      env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,heat,talk_num,registered_at,last_synced_at,status,rating,board_hidden)
        VALUES (100001,'arkolink','z-tied','zh',11,'Alias',100,10,1000,1000,'approved','G',0),
               (100002,'arkolink','a-tied','en',22,'Linked',100,10,1000,1000,'approved','R',0),
               (100003,'arkolink','hidden','zh',22,'Linked',1000,20,2000,2000,'approved','G',0),
               (100004,'arkolink','unrelated-author','zh',44,'Other',1000,20,2000,2000,'approved','G',0)`),
    ]);
    await env.DB.prepare("UPDATE cards SET board_hidden=1 WHERE id=100003").run();
  });
  afterAll(resetDb);

  it.each([true, false])("narrows author heat candidates before checking linked ownership (adult=%s)", async (allowNsfw) => {
    const { db, log } = instrumentReadsWrites(env.DB, true);
    const opts = { authorMemberId: author, allowNsfw, sort: "hot", offset: 0, limit: 1 } as const;
    const first = await listCardIds(db, opts);
    const [candidate] = log;
    const legacy = await listCardIds(db, { ...opts, provider: "arkolink" });
    const oldReads = log[1].reads;
    console.log("author heat candidate reads", { baseline: oldReads, candidate: candidate.reads });
    expect(candidate.reads).toBeLessThanOrEqual(oldReads / 4);
    expect(candidate.plan).toContainEqual(expect.stringContaining("idx_cards_author (author_num_id=?)"));
    expect(first).toEqual(legacy);
    expect(first.rows.map(row => row.id)).toEqual([allowNsfw ? "100002" : "100001"]);
    expect(first.hasNext).toBe(allowNsfw);
    expect(await listCardIds(db, { ...opts, offset: 1 })).toMatchObject({
      rows: allowNsfw ? [{ id: "100001" }] : [], hasNext: false,
    });
    for (const member of [linkedFrom, aliasMember, "unknown-author"]) {
      expect((await listCardIds(db, { ...opts, authorMemberId: member })).rows).toEqual([]);
    }
  });
});

describe("D1 read optimization: filtered and recent pages", () => {
  beforeAll(async () => {
    await resetDb();
    await env.DB.prepare(`WITH RECURSIVE t(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM t WHERE i<3600)
      INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,status,rating,tags,heat,talk_num,registered_at,last_synced_at)
      SELECT 100000+i,'arkolink','x'||i,CASE i%21 WHEN 0 THEN 'all' WHEN 1 THEN 'en' ELSE 'zh' END,
        77,'approved',CASE WHEN i%7=0 THEN 'R' ELSE 'G' END,CASE WHEN i%5=0 THEN '["a","hide"]' WHEN i%11=0 THEN '["a","b","R18G"]' ELSE '["a","b"]' END,
        i/50,1,i/50,1 FROM t`).run();
  });
  afterAll(resetDb);

  const outage = RANK_OUTAGES[1];
  const filterCases: [string, Omit<ListOptions, "limit" | "offset">][] = [
    ["hot with tag groups and exclusions", { sort: "hot", tagGroups: [["a"], ["b", "alias"]], excludeTags: ["hide"] }],
    ["new", { sort: "new" }],
    ["new with locked tags", { sort: "new", lockedTags: ["r18g"] }],
    ["hot with locked tags and tag groups", { sort: "hot", lockedTags: ["r18g"], tagGroups: [["a"], ["b"]] }],
    ["monthly hot with outage exposure", { sort: "hot", boardWindow: "month", since: 10, rankOutageExposure: [{ ...outage, startedAt: outage.end, maxAdjustment: 0 }] }],
  ];

  it.each(filterCases)("keeps filtered and recent pages in order with bounded zone reads (%s)", async (_label, filter) => {
    const { db, log } = instrumentReadsWrites(env.DB, false);
    for (const offset of [0, 200]) {
      const page = { ...filter, skipCount: true, allowNsfw: false, zone: "zh", limit: 200, offset } as const;
      const old = await listCardIds(db, page);
      const baseline = log.at(-1)!;
      expect(await listCardIds(db, { ...page, indexedCatalog: true })).toEqual(old);
      const scan = log.at(-1)!;
      if (filter.lockedTags) {
        expect(old.rows).toHaveLength(200);
        // Every 11th card carries the locked tag unless it is one of the "hide" rows.
        expect(old.rows.some(({ id }) => { const i = Number(id) - 100000; return i % 11 === 0 && i % 5 !== 0; })).toBe(false);
      }
      if (!offset) {
        console.log("bounded zone reads", filter.sort, baseline.reads, scan.reads);
        expect(scan.reads).toBeLessThan(3000);
      }
    }
  });
});

describe("D1 read optimization: author newest candidates", () => {
  let author = "";
  let linkedFrom = "";
  let aliasMember = "";

  beforeAll(async () => {
    await resetDb();
    author = await makeMember(51);
    linkedFrom = await makeMember(52);
    aliasMember = await makeMember(53);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO member_connections VALUES ('arkolink','52',?,1)").bind(author),
      env.DB.prepare("UPDATE member_identities SET external_id='0051' WHERE member_id=?").bind(aliasMember),
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<12000)
        INSERT INTO cards(id,provider,source_role_id,author_num_id,registered_at,last_synced_at,status)
        SELECT 200000+n,'arkolink','other-'||n,999,n,n,'approved' FROM seq`),
      env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,registered_at,last_synced_at,status,rating)
        VALUES (100051,'arkolink','original','zh',51,300,1,'approved','G'),
               (100052,'arkolink','linked','en',52,300,1,'approved','G'),
               (100053,'arkolink','adult','ja',52,400,1,'approved','R'),
               (100054,'arkolink','older','zh',51,200,1,'approved','G'),
               (100055,'arkolink','draft','zh',51,500,1,'draft','G'),
               (100056,'arkolink','blocked','zh',51,600,1,'approved','G')`),
      env.DB.prepare("UPDATE cards SET public_blocked=1 WHERE id=100056"),
    ]);
  });
  afterAll(resetDb);

  it.each([true, false])("seeks author cards before sorting by newest (adult=%s)", async (allowNsfw) => {
    const tracked = instrumentReadsWrites(env.DB, true);
    const source = { authorMemberId: author, allowNsfw, sort: "new", offset: 0, limit: 2 } as const;
    const scope = { ...env, DB: tracked.db };
    const first = await publicCandidates(scope, source, 0);
    expect(first.ids).toEqual(allowNsfw ? ["100053", "100052", "100051", "100054"] : ["100052", "100051", "100054"]);
    const later = await publicCandidates(scope, source, 1);
    expect(later.ids).toEqual(first.ids.slice(1));
    for (const member of [linkedFrom, aliasMember, "unknown-author"]) {
      expect((await publicCandidates(scope, { ...source, authorMemberId: member }, 0)).ids).toEqual([]);
    }
    console.log("author newest candidate reads", tracked.log.map(probe => probe.reads));
    for (const probe of tracked.log) {
      expect(probe.reads).toBeLessThan(100);
      expect(probe.plan).toContainEqual(expect.stringContaining("idx_cards_author (author_num_id=?)"));
    }
  });
});

describe("D1 read optimization: regional hot candidates", () => {
  beforeAll(async () => {
    await resetDb();
    const author = await makeMember(4011);
    const testAuthor = await makeMember(4012);
    await env.DB.batch([
      env.DB.prepare("UPDATE members SET account_class='test' WHERE id=?").bind(testAuthor),
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<12000)
        INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,heat,talk_num,registered_at,last_synced_at,status)
        SELECT 200000+n,'arkolink','heat-'||n,
          CASE WHEN n%10=0 THEN 'all' WHEN n%10<7 THEN 'zh' WHEN n%10<9 THEN 'en' ELSE 'ja' END,
          4011,'Author',n%1100,n%7,n,n,'approved' FROM seq`),
      env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,heat,talk_num,registered_at,last_synced_at,status,rating,board_hidden,public_blocked)
        VALUES (100021,'arkolink','tied-zh-1','zh',4011,'Author',2000,100,5000,5000,'approved','G',0,0),
               (100023,'arkolink','tied-all','all',4011,'Author',2000,100,5000,5000,'approved','G',0,0),
               (100022,'arkolink','tied-zh-2','zh',4011,'Author',2000,100,5000,5000,'approved','G',0,0),
               (100025,'arkolink','adult','all',4011,'Author',2500,100,5000,5000,'approved','R',0,0),
               (100026,'arkolink','hidden','zh',4011,'Author',2500,100,5000,5000,'approved','G',1,0),
               (100027,'arkolink','blocked','zh',4011,'Author',2500,100,5000,5000,'approved','G',0,1),
               (100028,'arkolink','pending','zh',4011,'Author',2500,100,5000,5000,'pending','G',0,0),
               (100029,'arkolink','test-account','zh',4012,'Test',2500,100,5000,5000,'approved','G',0,0),
               (100030,'arkolink','private','zh',4011,'Author',2500,100,5000,5000,'approved','G',0,0),
               (100031,'arkolink','copy','zh',4011,'Author',2500,100,5000,5000,'approved','G',0,0)`),
      env.DB.prepare("UPDATE cards SET board_hidden=1 WHERE id=100026"),
      env.DB.prepare("UPDATE cards SET public_blocked=1 WHERE id=100027"),
      env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES('hot-private',?,'arkolink','private',1)").bind(author),
      env.DB.prepare(`INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,sync_state,moderation_revision,confirmed_moderation_revision)
        VALUES('hot-private','arkolink','private','private',1,'none','complete',1,1)`),
      env.DB.prepare("INSERT INTO work_copies(work_id,provider,external_id,role_id,updated_at) VALUES('hot-private','arkolink',4011,'copy',1)"),
    ]);
    await env.DB.prepare(`UPDATE cards SET
      tags=CASE WHEN id=100022 THEN '["rare","alias"]' WHEN id%3=0 AND id>200000 THEN '["other"]' ELSE '["common"]' END,
      provider_public_blocked=(id=200999)`).run();
  });
  afterAll(resetDb);

  const cases: readonly (readonly ["zh" | "en" | "ko", boolean])[] = [
    ["zh", true], ["zh", false],
    ["en", true], ["en", false],
    ["ko", true], ["ko", false],
  ];

  it.each(cases)("bounds regional hot candidates and preserves public filtering and sequence (zone=%s, adult=%s)", async (zone, allowNsfw) => {
    const { db, log } = instrumentReadsWrites(env.DB, true);
    const { db: plainDb } = instrumentReadsWrites(env.DB, false);
    // The redundant provider predicate keeps this call on the prior candidate shape.
    // Pin the serving plan seen in production for equal-key order on the legacy side.
    const pinLegacy = (base: D1Database) => new Proxy(base, {
      get(target, key) {
        if (key === "prepare") return (sql: string) => target.prepare(
          sql.replace("FROM cards c LEFT JOIN", "FROM cards c INDEXED BY idx_cards_provider_zone LEFT JOIN"),
        );
        return Reflect.get(target, key);
      },
    });
    const legacyDb = pinLegacy(db);
    const legacyPlainDb = pinLegacy(plainDb);

    const opts = { zone, allowNsfw, sort: "hot", limit: 200, offset: 0, skipCount: true } as const;
    const legacy = await listCardIds(legacyDb, { ...opts, provider: "arkolink" });
    const baseline = log.at(-1)!;
    const candidate = await listCardIds(db, opts);
    const optimized = log.at(-1)!;
    console.log("zoned heat candidate reads", { zone, allowNsfw, baseline: baseline.reads, candidate: optimized.reads });
    expect(candidate).toEqual(legacy);
    const indexed = await listCardIds(db, { ...opts, indexedCatalog: true });
    const scan = log.at(-1)!;
    expect(indexed).toEqual(legacy);
    expect(scan.plan.filter(step => step.includes("idx_cards_listed_heat"))).toHaveLength(2);
    expect(scan.plan.join(" ")).toContain("idx_managed_unlisted");
    expect(scan.plan.join(" ")).toContain("idx_members_test_ids");
    expect(scan.reads).toBeLessThan(optimized.reads);
    console.log("indexed candidate", { zone, allowNsfw, reads: scan.reads, previous: optimized.reads });
    if (zone === "zh") {
      expect(candidate.rows.slice(0, allowNsfw ? 4 : 3).map(({ id }) => id)).toEqual([
        ...(allowNsfw ? ["100025"] : []), "100023", "100021", "100022",
      ]);
    }
    expect(optimized.plan.filter(step => step.includes("idx_cards_zone_heat (zone=?)"))).toHaveLength(2);
    expect(optimized.reads).toBeLessThan(baseline.reads * (zone === "ko" ? 0.8 : 0.35));
    for (const group of [["common", "alias"], ["rare"]]) {
      const tagged = { ...opts, tagGroups: [group] };
      const original = await listCardIds(legacyDb, { ...tagged, provider: "arkolink" });
      const before = log.at(-1)!;
      const result = await listCardIds(db, tagged);
      const after = log.at(-1)!;
      console.log("tagged heat reads", zone, allowNsfw, group[0], before.reads, after.reads);
      expect(result).toEqual(original);
      expect(after.plan.filter(step => step.includes("idx_cards_zone_heat (zone=?)"))).toHaveLength(2);
      if (group[0] === "rare") expect(result.rows).toEqual(zone === "zh" ? [{ id: "100022" }] : []);
      if (zone === "zh") expect(after.reads).toBeLessThan(before.reads * 0.6);
      for (const offset of [1, 200]) {
        const page = { ...tagged, offset, limit: 2 };
        const currentPage = await listCardIds(plainDb, page);
        expect(await listCardIds(plainDb, { ...page, indexedCatalog: true })).toEqual(currentPage);
        expect(currentPage).toEqual(await listCardIds(legacyPlainDb, { ...page, provider: "arkolink" }));
      }
    }
    for (const offset of [1, 200, 12020]) {
      const page = { ...opts, offset, limit: 2 };
      const original = await listCardIds(legacyPlainDb, { ...page, provider: "arkolink" });
      expect(await listCardIds(plainDb, page)).toEqual(original);
      expect(await listCardIds(plainDb, { ...page, indexedCatalog: true })).toEqual(original);
    }
  });
});

describe("D1 read optimization: compensated daily candidates", () => {
  const extension = 6 * 3600_000;
  const since = NOV_20_OUTAGE_START + 2 * 3600_000;

  beforeAll(async () => {
    await resetDb();
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<10000)
        INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,heat,talk_num,registered_at,last_synced_at,status)
        SELECT 200000+n,?,'old-'||n, CASE WHEN n%8=0 THEN 'all' ELSE 'zh' END,
          1,'Author',900+n,5,?,?,'approved' FROM seq`).bind(DEFAULT_PROVIDER, since - extension - 1, since),
      env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,heat,talk_num,registered_at,last_synced_at,status,rating,board_hidden)
        VALUES (100101,?1,'tie-zh','zh',1,'Author',10,5,?,?,'approved','G',0),
               (100102,?1,'tie-all','all',1,'Author',10,5,?,?,'approved','G',0),
               (100103,?1,'outage','zh',1,'Author',90,5,?,?,'approved','R',0),
               (100104,?1,'moderated','zh',1,'Author',80,5,?,?,'approved','G',0),
               (100105,?1,'outside','zh',1,'Author',100,5,?,?,'approved','G',0),
               (100106,?1,'hidden','zh',1,'Author',120,5,?,?,'approved','G',1),
               (100107,?1,'other-zone','en',1,'Author',130,5,?,?,'approved','G',0),
               (100108,?1,'both-compensations','zh',1,'Author',70,5,?,?,'approved','G',0)`)
        .bind(DEFAULT_PROVIDER, since, since, since, since, since - extension, since, since - extension - 10, since, since - extension, since, since, since, since, since, since - extension - 10, since),
      env.DB.prepare("INSERT INTO rank_publications(card_id,published_at,captured_at) VALUES (100103,?,?),(100105,?,?),(100108,?,?)")
        .bind(NOV_20_DAILY_COHORT_START, since, NOV_20_OUTAGE_START + 1, since, NOV_20_OUTAGE_START, since),
      env.DB.prepare(`INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id) VALUES
        ('daily-moderation-a',?1,'moderated','moderator','compensation','fixture','{}','{}',?,'a'),
        ('daily-moderation-b',?1,'both-compensations','moderator','compensation','fixture','{}','{}',?,'b')`).bind(DEFAULT_PROVIDER, since, since),
      env.DB.prepare(`INSERT INTO moderation_compensation VALUES
        ('daily-moderation-a',?1,'moderated','day',?),
        ('daily-moderation-b',?1,'both-compensations','day',10)`).bind(DEFAULT_PROVIDER, extension + 10),
    ]);
    await env.DB.batch([
      env.DB.prepare("UPDATE cards SET board_hidden=1 WHERE id=100106"),
      env.DB.prepare(`UPDATE cards SET tags='["day"]' WHERE id<200000`),
    ]);
  });
  afterAll(resetDb);

  it.each([false, true])("reads compensated daily candidates by date and keeps eligibility and tie order (adult=%s)", async (allowNsfw) => {
    const { db, log } = instrumentReadsWrites(env.DB, true);
    const { db: plainDb, log: plainLog } = instrumentReadsWrites(env.DB, false);
    const pinLegacy = (base: D1Database) => new Proxy(base, {
      get(target, key) {
        if (key === "prepare") return (sql: string) => target.prepare(
          sql.replace("FROM cards c LEFT JOIN", "FROM cards c INDEXED BY idx_cards_provider_zone LEFT JOIN"),
        );
        return Reflect.get(target, key);
      },
    });
    const legacyDb = pinLegacy(db);
    const legacyPlainDb = pinLegacy(plainDb);
    const options = { zone: "zh", allowNsfw, sort: "hot", since, boardWindow: "day", dailyRankExtension: extension, skipCount: true, offset: 0, limit: 2 } as const;
    const filtered = { ...options, tagGroups: [["day"]] };
    const oldPage = await listCardIds(legacyPlainDb, filtered);
    expect(await listCardIds(plainDb, { ...filtered, indexedCatalog: true })).toEqual(oldPage);
    console.log("filtered day reads", plainLog.at(-1)!.reads);
    expect(plainLog.at(-1)!.reads).toBeLessThan(3000);
    const expected = [...(allowNsfw ? ["100103"] : []), "100104", "100108", "100102", "100101"];
    for (const offset of [0, 2, 4, 6]) {
      const page = { ...options, offset };
      const useExplain = offset === 0;
      const targetDb = useExplain ? db : plainDb;
      const targetLegacy = useExplain ? legacyDb : legacyPlainDb;
      const targetLog = useExplain ? log : plainLog;
      const old = await listCardIds(targetLegacy, { ...page, provider: DEFAULT_PROVIDER });
      const baseline = targetLog.at(-1)!;
      const current = await listCardIds(targetDb, page);
      const candidate = targetLog.at(-1)!;
      expect(current).toEqual(old);
      expect(await listCardIds(plainDb, { ...page, indexedCatalog: true })).toEqual(old);
      expect(current.rows.map(row => row.id)).toEqual(expected.slice(offset, offset + page.limit));
      if (offset === 0) {
        console.log("compensated daily reads", { allowNsfw, baseline: baseline.reads, candidate: candidate.reads });
        expect(candidate.reads).toBeLessThan(baseline.reads * 0.25);
        expect(candidate.plan).toContainEqual(expect.stringContaining("idx_cards_provider_zone (provider=? AND zone=? AND registered_at>?)"));
      }
    }
  });
});

describe("D1 read optimization (Batch 2)", () => {
  beforeEach(async () => {
    await resetDb();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    restoreUpstream();
  });

  it("seeks profile totals through both identities without crediting a replaced owner", async () => {
    const owner = await makeMember(11);
    const prior = await makeMember(22);
    const alias = await makeMember(33);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO member_connections VALUES ('arkolink','22',?,1)").bind(owner),
      env.DB.prepare("UPDATE member_identities SET external_id='00011' WHERE member_id=?").bind(alias),
      env.DB.prepare(`WITH RECURSIVE t(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM t WHERE i<1200)
        INSERT INTO cards(id,provider,source_role_id,author_num_id,status,rating,talk_num,registered_at,last_synced_at)
        SELECT 100000+i,'arkolink','p'||i,CASE WHEN i<4 THEN i*11 ELSE 99 END,'approved',
          CASE WHEN i=2 THEN 'R' ELSE 'G' END,i,i,i FROM t`),
    ]);
    const { db, log } = instrumentReadsWrites(env.DB, true);
    expect(await getAuthor(db, owner, true)).toMatchObject({ card_count: 2, talk_total: 3 });
    expect(await getAuthor(db, owner)).toMatchObject({ card_count: 1, talk_total: 1 });
    expect(await getAuthor(db, owner, true, DEFAULT_PROVIDER, [100001])).toMatchObject({ card_count: 1, talk_total: 2 });
    for (const id of [prior, alias]) expect(await getAuthor(db, id, true)).toMatchObject({ card_count: 0 });
    console.log("single author reads", log[0].reads);
    expect(log[0].reads).toBeLessThan(100);
  });

  it("shares D1 bindings across zones with proof exclusions, hidden tags and the full tag budget", async () => {
    await env.DB.prepare(`WITH RECURSIVE t(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM t WHERE i<10)
      INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,status,rating,tags,heat,talk_num,registered_at,last_synced_at)
      SELECT 100000+i,'arkolink','z'||i,CASE WHEN i%2 THEN 'zh' ELSE 'all' END,11,'approved',
        CASE WHEN i=4 THEN 'R' ELSE 'G' END,CASE WHEN i=3 THEN '["a","hide"]' ELSE '["a"]' END,
        1,1,1,1 FROM t`).run();
    const opts = { zone: "zh", allowNsfw: true, sort: "hot", limit: 4, offset: 0, skipCount: true,
      excludedCardIds: [100001,100002], maxRating: "G", excludeTags: ["hide"],
      tagGroups: Array.from({length: 60}, (_, i) => ["a", "alias" + i]) } satisfies ListOptions;
    const expected = await listCardIds(env.DB, opts);
    expect(expected.rows.map(r => r.id)).toEqual(["100006","100008","100010","100005"]);
    expect(await listCardIds(env.DB, { ...opts, indexedCatalog: true })).toEqual(expected);
  });

  it("stays within D1's bind limit when legacy and current recovery windows overlap", async () => {
    const outage = RANK_OUTAGES[1];
    const db = env.DB;
    const opts = { zone: "zh", sort: "hot", limit: 200, offset: 0, skipCount: true,
      tagGroups: Array.from({length: 60}, (_, i) => ["tag" + i]),
      boardWindow: "day", since: outage.end + 3 * RANK_DURATION.day, dailyRankExtension: 21_600_000,
      nov19OutageExposure: true, nov20OutageReexposure: true, nov20PartialReexposureElapsed: 10,
      rankOutageExposure: [{ ...outage, startedAt: outage.end, maxAdjustment: 0 }] } satisfies ListOptions;
    const expected = await listCardIds(db, opts);
    expect(await listCardIds(db, { ...opts, indexedCatalog: true })).toEqual(expected);
  });

  it("returns an empty page when a hot search has only punctuation", async () => {
    const opts = { zone: "zh", sort: "hot", q: "!!!", limit: 20, offset: 0 } as const;
    const old = await listCardIds(env.DB, opts);
    expect(old.rows).toEqual([]);
    expect(await listCardIds(env.DB, { ...opts, indexedCatalog: true })).toEqual(old);
  });

  it("can resume a filtered hot cursor across the catalog migration, even with planner statistics", async () => {
    const db = env.DB;
    // Restore the pre-migration plan in this isolated test DB, then replay its actual DDL.
    const ddl = await db.prepare("SELECT sql FROM sqlite_schema WHERE name='idx_cards_listed_heat'").first<string>("sql");
    await db.prepare("DROP INDEX idx_cards_listed_heat").run();
    try {
      await db.batch([
        db.prepare(`WITH RECURSIVE t(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM t WHERE i<6)
          INSERT INTO cards(id,provider,source_role_id,author_num_id,zone,status,heat,talk_num,registered_at,last_synced_at)
          SELECT 100000+i,'arkolink','R'||(7-i),1,
            CASE i%3 WHEN 0 THEN 'zh' WHEN 1 THEN 'all' ELSE 'en' END,
            'approved',CASE WHEN i%3 THEN i%2 ELSE 0 END,1,1,1 FROM t`),
        db.prepare(`WITH RECURSIVE t(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM t WHERE i<5000)
          INSERT INTO cards(id,provider,source_role_id,author_num_id,zone,status,heat,talk_num,registered_at,last_synced_at)
          SELECT 100006+i,'arkolink','t'||i,1,
            CASE i%5 WHEN 1 THEN 'all' WHEN 2 THEN 'en' WHEN 3 THEN 'ja' ELSE 'zh' END,
            CASE WHEN i%2 THEN 'approved' ELSE 'pending' END,0,0,0,0 FROM t`),
      ]);
      await db.prepare("ANALYZE").run();
      const opts = { sort: "hot", zone: "zh", maxRating: "PG15", allowNsfw: false, limit: 200, offset: 0, skipCount: true } as const;
      const first = await listCardIds(db, opts);
      expect(first.rows).toHaveLength(200);
      await db.prepare(ddl!).run();
      for (const indexedCatalog of [false, true]) {
        const tracked = instrumentReadsWrites(db);
        const next = await listCardIds(tracked.db, { ...opts, indexedCatalog, offset: 2 });
        expect(next.rows.slice(0, 2)).toEqual(first.rows.slice(2, 4));
        if (indexedCatalog) {
          // Both optimized branches now have explicit tie keys. Compare the
          // entire overlap with the pre-migration page, including the all zone.
          expect(next.rows.slice(0, 198)).toEqual(first.rows.slice(2));
          continue;
        }
        // Even when this SQLite build happens to choose the old order, the
        // heat index must be ineligible on a branch without explicit tie keys.
        const forced = tracked.log[0].sql.replace("FROM cards c LEFT JOIN", "FROM cards c INDEXED BY idx_cards_listed_heat LEFT JOIN");
        await expect(db.prepare("EXPLAIN QUERY PLAN " + forced).bind("zh", "[]", 201, 2).all()).rejects.toThrow(/no query solution/);
      }
    } finally {
      if (!await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='idx_cards_listed_heat'").first()) await db.prepare(ddl!).run();
    }
  });

  it("uses the same visibility restrictions in filtered totals and public facets", async () => {
    const { id } = await upsertCard(env.DB, role({ roleId: "facet", tags: ["visible"] }), 1, { status: "approved" });
    await env.DB.prepare("UPDATE cards SET fandom_key='source',fandom='source' WHERE id=?").bind(id).run();
    const { db, log } = instrumentReadsWrites(env.DB, true);
    const read = async (indexedCatalog: boolean) => {
      const scope = { indexedCatalog, allowNsfw: false, zone: "zh" } as const;
      return [
        await listCardIds(db, { ...scope, sort: "new", limit: 10, offset: 0 }),
        await catalogAndRatingCounts(db, scope),
        await topTags(db, "zh", 10, undefined, 0, [], indexedCatalog),
        await rankedFandoms(db, "zh", undefined, [], indexedCatalog),
      ];
    };
    const previous = await read(false);
    expect(previous[0]).toMatchObject({ total: 1 });
    log.length = 0;
    expect(await read(true)).toEqual(previous);
    const scans = log.filter(q => q.sql.includes("FROM cards"));
    expect(scans).toHaveLength(5);
    for (const scan of scans) expect(scan.plan.join(" ")).toContain("idx_managed_unlisted");
  });

  it("#2 comments index: eliminates full table scan for COUNT and newest pagination on normal and hot cards while preserving removed-with-replies and pinned semantics", async () => {
    const author = await makeMember(1001);
    const fan = await makeMember(2001);
    const hotCard = await upsertCard(env.DB, role({ roleId: "hot-card", authorNumId: 1001 }), 1000);
    const smallCard = await upsertCard(env.DB, role({ roleId: "small-card", authorNumId: 1001 }), 1001);

    // Seed 2,000 comments across other cards + 500 top-level comments on hotCard + 30 on smallCard.
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<1500)
        INSERT INTO comments(id, card_id, member_id, content, created_at, status, reply_count, like_count)
        SELECT 'other-'||n, 900000 + (n % 25), ?, 'other '||n, 1000 + n, 'visible', 0, n % 5 FROM seq`).bind(fan),
      // Hot card: 460 visible, 20 removed with reply_count=2 (must appear as placeholder), 10 removed with reply_count=0 (hidden), 10 deleted (hidden).
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<460)
        INSERT INTO comments(id, card_id, member_id, content, created_at, status, reply_count, like_count, pinned_at)
        SELECT 'hot-vis-'||n, ?, ?, 'hot '||n, 10000 + n, 'visible', CASE WHEN n <= 5 THEN 1 ELSE 0 END, n % 50, CASE WHEN n = 1 THEN 5000 ELSE NULL END FROM seq`).bind(Number(hotCard.id), fan),
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<20)
        INSERT INTO comments(id, card_id, member_id, content, created_at, deleted_at, status, reply_count, like_count)
        SELECT 'hot-rem-keep-'||n, ?, ?, 'removed '||n, 20000 + n, 25000, 'removed', 2, 0 FROM seq`).bind(Number(hotCard.id), fan),
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<10)
        INSERT INTO comments(id, card_id, member_id, content, created_at, deleted_at, status, reply_count, like_count)
        SELECT 'hot-rem-drop-'||n, ?, ?, 'removed0 '||n, 21000 + n, 25000, 'removed', 0, 0 FROM seq`).bind(Number(hotCard.id), fan),
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<10)
        INSERT INTO comments(id, card_id, member_id, content, created_at, deleted_at, status, reply_count, like_count)
        SELECT 'hot-del-'||n, ?, ?, 'deleted '||n, 22000 + n, 25000, 'deleted', 0, 0 FROM seq`).bind(Number(hotCard.id), fan),
      // Small card: 30 visible top-level comments.
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<30)
        INSERT INTO comments(id, card_id, member_id, content, created_at, status, reply_count, like_count)
        SELECT 'small-vis-'||n, ?, ?, 'small '||n, 30000 + n, 'visible', 0, n % 10 FROM seq`).bind(Number(smallCard.id), fan),
    ]);
    await env.DB.prepare("ANALYZE").run();

    const targetHot: CommentTarget = { kind: "card", card: { id: hotCard.id, provider: "arkolink", authorNumId: 1001, adult: false } };
    const targetSmall: CommentTarget = { kind: "card", card: { id: smallCard.id, provider: "arkolink", authorNumId: 1001, adult: false } };
    const viewer = { memberId: null, moderator: false };

    const { db: mDb, log } = instrumentReadsWrites(env.DB, true);
    const smallPage = await listTop(mDb, targetSmall, viewer, 1, "new");
    const hotNewPage = await listTop(mDb, targetHot, viewer, 1, "new");
    const hotHotPage = await listTop(mDb, targetHot, viewer, 1, "hot");
    const hotCountOnly = await countTop(mDb, targetHot);

    // Measure write cost of posting a top-level comment, reply, and like (use fresh poster to avoid 6/min rate limit).
    const poster = await makeMember(2002);
    const { db: wDb, log: wLog } = instrumentReadsWrites(env.DB, false);
    const posted = await postComment(wDb, { target: targetSmall, memberId: poster, content: "new top", now: 50000 });
    await postComment(wDb, { target: targetSmall, memberId: poster, content: "new reply", rootId: posted.commentId, now: 50001 });
    await setLike(wDb, posted.commentId, author, true, 50002);

    const countQueries = log.filter((q) => q.sql.startsWith("SELECT COUNT(*) AS n FROM comments"));
    const listQueries = log.filter((q) => q.sql.includes("FROM comments c JOIN members m") && q.sql.includes("LIMIT ?3 OFFSET ?4"));
    console.log("COMMENTS_BENCH", JSON.stringify({
      smallTotal: smallPage.total,
      hotTotal: hotNewPage.total,
      hotCountOnly,
      counts: countQueries.map((q) => ({ reads: q.reads, plan: q.plan })),
      lists: listQueries.map((q) => ({ reads: q.reads, plan: q.plan })),
      writes: wLog.filter((q) => q.writes > 0).map((q) => ({ sql: q.sql.slice(0, 50), writes: q.writes })),
    }));

    // Functional invariants: 460 visible + 20 removed-with-replies = 480; pinned first on page 1.
    expect(smallPage.total).toBe(30);
    expect(smallPage.comments).toHaveLength(20);
    expect(hotNewPage.total).toBe(480);
    expect(hotNewPage.comments).toHaveLength(20);
    expect(hotNewPage.comments[0].commentId).toBe("hot-vis-1");
    expect(hotNewPage.comments[0].isPinned).toBe(true);
    expect(hotNewPage.comments[1].commentId).toBe("hot-rem-keep-20");
    expect(hotNewPage.comments[1].removed).toBe(true);
    expect(hotHotPage.total).toBe(480);
    expect(hotCountOnly).toBe(460);

    // Performance assertions: no full SCAN of comments on any of these queries, and newest avoids TEMP B-TREE ORDER BY.
    for (const q of countQueries) {
      expect(q.plan.join("\n")).not.toMatch(/\bSCAN comments\b/);
    }
    for (const q of listQueries) {
      expect(q.plan.join("\n")).not.toMatch(/\bSCAN c\b/);
    }
    // Small card COUNT + newest page should read far fewer rows than the 2,030-row table.
    expect(countQueries[0].reads).toBeLessThan(100);
    expect(listQueries[0].reads).toBeLessThan(150);
    // Hot card newest page should use index order without TEMP B-TREE for ORDER BY.
    expect(listQueries[1].plan.join("\n")).not.toContain("USE TEMP B-TREE FOR ORDER BY");
    expect(listQueries[1].reads).toBeLessThan(200);
  });

  it("#3 expired notification cleanup: moved out of Discord pending polling, reads enforce 30-day retention, daily cron purges expired rows", async () => {
    identities({ reader: 30001 });
    const member = await makeMember(30001);
    const otherMember = await makeMember(30002);
    const now = Date.now();
    const expiredAt = now - 31 * 86_400_000;
    const freshAt = now - 60_000;

    await env.DB.batch([
      env.DB.prepare("INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,delivered) VALUES(?,?,?,?,?,0)")
        .bind("expired-1", member, "comment", "/cards/1", expiredAt),
      env.DB.prepare("INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,delivered) VALUES(?,?,?,?,?,0)")
        .bind("fresh-1", member, "comment", "/cards/1", freshAt),
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<400)
        INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,delivered)
        SELECT 'bulk-'||n, ?, 'comment', '/cards/1', ?, 1 FROM seq`).bind(otherMember, freshAt),
    ]);

    // Check unread summary and list exclude the expired row BEFORE any purge runs.
    const listRes = await SELF.fetch("https://c.test/v1/me/community/notifications", { headers: bearer("reader") });
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json() as { items: { created_at: number }[] };
    expect(listBody.items).toHaveLength(1);
    expect(listBody.items[0].created_at).toBe(freshAt);

    const summaryRes = await SELF.fetch("https://c.test/v1/me/community/notifications/summary", { headers: bearer("reader") });
    expect(summaryRes.status).toBe(200);
    expect(await summaryRes.json()).toEqual({ unread: 1 });

    // Trigger Discord bridge /internal/community/pending with an instrumented DB and verify it does NOT run DELETE FROM community_notifications.
    const bridgeKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const guildId = "123456789012345678";
    const bridgeEnv = { ...env, COMMUNITY_ENABLED: "true", COMMUNITY_BRIDGE_KEY: bridgeKey, COMMUNITY_SITE_URL: "https://c.test", COMMUNITY_GUILD_ID: guildId };
    const callBridge = async (op: string, bodyObj: Record<string, unknown>, targetDb: D1Database) => {
      const ts = String(now);
      const nonce = crypto.randomUUID();
      const payload = JSON.stringify({ guild: guildId, ...bodyObj });
      const sig = await sign(bridgeKey, "POST", `/internal/community/${op}`, ts, nonce, payload);
      return worker.fetch(
        new Request(`https://c.test/internal/community/${op}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Community-Time": ts,
            "X-Community-Nonce": nonce,
            "X-Community-Signature": sig,
          },
          body: payload,
        }),
        { ...bridgeEnv, DB: targetDb } as Env,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
      );
    };

    // Opt member into Discord DM to verify pending DM query and single-notification fetch also enforce 30-day retention.
    await env.DB.batch([
      env.DB.prepare("INSERT INTO community_subjects(discord_id) VALUES('123456789012345679')"),
      env.DB.prepare("INSERT INTO discord_links(member_id,discord_id,name,version,state,created_at) VALUES(?,'123456789012345679','reader','v1','active',?)").bind(member, now),
      env.DB.prepare("INSERT INTO community_preferences(member_id,notifications,discord_dm) VALUES(?,1,1)").bind(member),
    ]);
    const expiredRow = await env.DB.prepare("SELECT id FROM community_notifications WHERE event_key='expired-1'").first<{ id: string }>();
    const freshRow = await env.DB.prepare("SELECT id FROM community_notifications WHERE event_key='fresh-1'").first<{ id: string }>();

    const { db: mDb, log } = instrumentReadsWrites(env.DB, false);
    const pendingRes = await callBridge("pending", {}, mDb);
    expect(pendingRes.status).toBe(200);
    const pendingBody = await pendingRes.json() as { notifications: { id: string }[] };
    expect(pendingBody.notifications.map((n) => n.id)).toEqual([freshRow!.id]);

    const notifDeletes = log.filter((q) => /DELETE\s+FROM\s+community_notifications/i.test(q.sql));
    console.log("PENDING_NOTIF_DELETES", notifDeletes.length);
    expect(notifDeletes).toHaveLength(0);

    // Direct single-notification fetch for the expired row also enforces retention (404).
    const expiredFetch = await callBridge("notification", { id: expiredRow!.id, delivered: true }, env.DB);
    expect(expiredFetch.status).toBe(404);
    // Expired row is still in table until daily purge runs.
    const beforePurge = await env.DB.prepare("SELECT COUNT(*) AS n FROM community_notifications WHERE event_key='expired-1'").first<{ n: number }>();
    expect(beforePurge?.n).toBe(1);

    // Daily cron (RANK_CRON = "23 16 * * *") purges expired notifications without deleting fresh ones.
    const waits: Promise<unknown>[] = [];
    await worker.scheduled(
      { cron: "23 16 * * *", scheduledTime: now, noRetry() {} } as ScheduledController,
      env,
      { waitUntil(p: Promise<unknown>) { waits.push(Promise.resolve(p)); }, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    await Promise.all(waits);
    const afterExpired = await env.DB.prepare("SELECT COUNT(*) AS n FROM community_notifications WHERE event_key='expired-1'").first<{ n: number }>();
    const afterFresh = await env.DB.prepare("SELECT COUNT(*) AS n FROM community_notifications WHERE event_key='fresh-1'").first<{ n: number }>();
    expect(afterExpired?.n).toBe(0);
    expect(afterFresh?.n).toBe(1);
    expect(seal).toBeTypeOf("function");
  });

  it("reads only the exclusion revision on a warm list, then honors class and ownership changes", async () => {
    const member = await makeMember(9001);
    const retired = await makeMember(9002);
    const visible = {provider: "arkolink", status: "approved" as const, board_hidden: 0,
      public_blocked: 0, approved_hosted_role_id: null, rating: "G" as const};
    const rows = [
      {...visible, id: "1", author_num_id: 9001, source_role_id: "one"},
      {...visible, id: "2", author_num_id: 9002, source_role_id: "two"},
    ];
    const {db, log} = instrumentReadsWrites(env.DB, false);
    const read = async () => (await filterPublicRows({...env, DB: db, proofShadowDb: db}, rows, "list")).rows.map(row => row.id);
    expect(await read()).toEqual(["1", "2"]);
    log.length = 0;
    expect(await read()).toEqual(["1", "2"]);
    expect(log.filter(q => q.sql.includes("excluded_members"))).toHaveLength(0);
    expect(log.find(q => q.sql.includes("excluded_author_revision"))?.reads).toBe(1);
    await env.DB.prepare("UPDATE members SET account_class='test' WHERE id=?").bind(member).run();
    expect(await read()).toEqual(["2"]);
    await env.DB.prepare("INSERT INTO member_connections(provider,external_id,owner_member_id,linked_at) VALUES('arkolink','9002',?,1)").bind(member).run();
    expect(await read()).toEqual([]);
    await env.DB.prepare("DELETE FROM member_connections WHERE provider='arkolink' AND external_id='9002'").run();
    expect(await read()).toEqual(["2"]);
    await env.DB.prepare("INSERT INTO legacy_account_fence(public_no,member_id,request_id,created_at) VALUES(279,?,'memo-fixture',1)").bind(retired).run();
    expect(await read()).toEqual([]);
    await env.DB.prepare("DELETE FROM legacy_account_fence WHERE public_no=279").run();
    expect(await read()).toEqual(["2"]);
  });

  it("#4-1 testCardIdsForRows: avoids re-reading cards table in filterPublicRows and reuses exclusion set across provePublicAggregates batches", async () => {
    const testMember = await makeMember(9001);
    await env.DB.prepare("UPDATE members SET account_class='test' WHERE id=?").bind(testMember).run();
    const retired = await makeMember(279);
    await env.DB.prepare("INSERT INTO legacy_account_fence(public_no,member_id,handle,request_id,created_at) VALUES(279,?,'ret-279','req-1',1)").bind(retired).run();
    await makeMember(1001);

    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<200)
        INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,names,summaries,tags,registered_at,last_synced_at,status)
        SELECT 300000+n,'arkolink','r-'||n,'zh',CASE WHEN n<=5 THEN 9001 WHEN n=6 THEN 279 ELSE 1001 END,'Author','{"zh":"C"}','{"zh":"S"}','[]',n,n,'approved' FROM seq`),
    ]);
    const rows = (await env.DB.prepare("SELECT * FROM cards ORDER BY id").all<any>()).results;
    const { db: mDb, log } = instrumentReadsWrites(env.DB, false);
    const filtered = await filterPublicRows({ ...env, DB: mDb } as Env, rows, "list");
    expect(filtered.rows).toHaveLength(194);

    const exclusionQueries = log.filter((q) => q.sql.includes("excluded_members") || q.sql.includes("account_class='test'"));
    const exclusionReads = exclusionQueries.reduce((s, q) => s + q.reads, 0);
    console.log("TEST_CARD_IDS_READS", { count: exclusionQueries.length, reads: exclusionReads, sql: exclusionQueries.map((q) => q.sql.slice(0, 80)) });
    // Should read only the small excluded member/identity set (not 200 cards + 200 json_each rows).
    expect(exclusionReads).toBeLessThan(60);

    // Also verify provePublicAggregates across 2 batches (205 managed cards) queries excluded_members only ONCE.
    await resetDb();
    const owner = await makeMember(1005);
    const retired2 = await makeMember(279);
    await env.DB.prepare("INSERT INTO legacy_account_fence(public_no,member_id,handle,request_id,created_at) VALUES(279,?,'ret-279','req-1',1)").bind(retired2).run();
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<205)
        INSERT INTO works(id,member_id,source_provider,source_role_id,created_at)
        SELECT 'pw-'||n,?,'arkolink','pr-'||n,1 FROM seq`).bind(owner),
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<205)
        INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,sync_state,moderation_revision,confirmed_moderation_revision)
        SELECT 'pw-'||n,'arkolink','pr-'||n,'public',1,'none','complete',1,1 FROM seq`),
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<205)
        INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,names,summaries,tags,registered_at,last_synced_at,status)
        SELECT 350000+n,'arkolink','pr-'||n,'zh',1005,'Author','{"zh":"C"}','{"zh":"S"}','[]',n,n,'approved' FROM seq`),
    ]);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { items: { sourceRoleId: string; workId: string; targetRoleId: string }[] };
      return Response.json({
        items: body.items.map((item) => ({
          ...item,
          managed: true,
          access: "public",
          restriction: "none",
          epoch: 1,
          shareRoleId: item.targetRoleId,
          approvedRoleId: item.targetRoleId,
          targetReadable: true,
          listed: true,
        })),
      });
    });
    const { db: pDb, log: pLog } = instrumentReadsWrites(env.DB, false);
    await provePublicAggregates({ ...env, DB: pDb, HOSTING_SERVICE_KEY: "test-key" } as Env, "zh");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(pLog.filter(q => q.sql.includes("FROM managed_work_access p JOIN cards c"))).toHaveLength(1);
    const aggExcl = pLog.filter((q) => q.sql.includes("excluded_members"));
    expect(aggExcl).toHaveLength(1);
    // The candidate query already joins the local gate for every managed work.
    // A cold proof should not read those 205 policies again.
    const policyReads = pLog.filter((q) => q.sql.includes("CROSS JOIN managed_work_access p"));
    expect(policyReads.reduce((reads, q) => reads + q.reads, 0)).toBe(0);
  });

  it("reads fewer local policy rows while keeping every legacy policy field and provider filter", async () => {
    const owner = await makeMember(1002);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO works VALUES
        ('public-work',?,'arkolink','001',1),('fenced-work',?,'arkolink','1',1),
        ('other-work',?,'other','001',1),('other-only-work',?,'other','missing',1)`)
        .bind(owner, owner, owner, owner),
      env.DB.prepare(`INSERT INTO managed_work_access
        (work_id,provider,source_role_id,access,epoch,restriction,approved_role_id,sync_state,sync_operation_id,moderation_revision)
        VALUES ('public-work','arkolink','001','public',2,'none','approved-target','complete',NULL,0),
               ('fenced-work','arkolink','1','private',3,'suspended',NULL,'changing','pending-operation',4),
               ('other-work','other','001','private',1,'none',NULL,'complete',NULL,0),
               ('other-only-work','other','missing','public',1,'none',NULL,'complete',NULL,0)`),
    ]);
    const sources = ["1", "001", "missing", ...Array.from({ length: 197 }, (_, i) => `legacy-${i}`)];
    const legacy = await env.DB.prepare(legacyLocalPolicySql).bind(JSON.stringify(sources)).all<ManagedWork>();
    const { db, log } = instrumentReadsWrites(env.DB);
    const rows = [
      ...sources.map(source_role_id => ({ provider: "arkolink", source_role_id })),
      { provider: "arkolink", source_role_id: "001" },
      { provider: "other", source_role_id: "other-ignore" },
    ];
    const policies = await localWorkPolicies({ ...env, DB: db } as Env, rows);
    expect(policies).toEqual(new Map(legacy.results.map(policy => [policy.source_role_id, policy])));
    expect(policies.size).toBe(2);
    expect(log).toHaveLength(1);
    expect(log[0].reads).toBeLessThanOrEqual(legacy.meta.rows_read! * 0.9);
    await expect(localWorkPolicies({ ...env, DB: db } as Env, [
      ...rows, { provider: "arkolink", source_role_id: "one-over-limit" },
    ])).rejects.toThrow("visibility_read_budget_exceeded");
    expect(log).toHaveLength(1);
  });

  it("#4-2 ownerVisibilityBatch: reduces local policy reads and still re-reads after refresh", async () => {
    const owner = await makeMember(1002);
    const sources = ["src-1", "src-2", "src-3"];
    await env.DB.batch(
      sources.flatMap((s, i) => [
        env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES(?,?,'arkolink',?,1)")
          .bind(`w-${i + 1}`, owner, s),
        env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,sync_state,moderation_revision,confirmed_moderation_revision) VALUES(?,'arkolink',?,'public',1,'none','complete',1,1)")
          .bind(`w-${i + 1}`, s),
      ]),
    );
    vi.spyOn(workPolicyGateway, "owners").mockResolvedValue(
      sources.map((s, i) => ({
        managed: true,
        workId: `w-${i + 1}`,
        sourceRoleId: s,
        access: "public",
        epoch: 1,
        restriction: "none",
        providerRestriction: "none",
        approvedRoleId: "",
        revisionState: "same",
        restorable: false,
        restoreReason: "none",
        policyRevision: "p1",
        approvalRevision: "a1",
        operationId: "",
        state: "complete",
        replayed: false,
      })),
    );
    const legacy = await env.DB.prepare(legacyLocalPolicySql).bind(JSON.stringify(sources)).all();
    const isLocalPolicyBatch = (q: QueryRecord) => q.sql.includes("managed_work_access")
      && q.sql.includes("json_each(?)") && !q.sql.includes("JOIN cards");
    const { db: mDb, log } = instrumentReadsWrites(env.DB, false);
    const visibility = await readOwnerVisibilities({ ...env, DB: mDb } as Env, sources, "token");
    expect([...visibility.keys()]).toEqual(sources);
    const mwaReads = log.filter(isLocalPolicyBatch);
    expect(mwaReads).toHaveLength(1);
    expect(mwaReads[0].reads).toBeLessThanOrEqual(legacy.meta.rows_read! * 0.9);

    // When epoch advanced (refresh.length > 0), ownerVisibilityBatch MUST re-read managed_work_access after refresh.
    vi.spyOn(workPolicyGateway, "owners").mockResolvedValue(
      sources.map((s, i) => ({
        managed: true,
        workId: `w-${i + 1}`,
        sourceRoleId: s,
        access: "public",
        epoch: i === 0 ? 2 : 1,
        restriction: "none",
        providerRestriction: "none",
        approvedRoleId: "",
        revisionState: "same",
        restorable: false,
        restoreReason: "none",
        policyRevision: "p1",
        approvalRevision: "a1",
        operationId: "",
        state: "complete",
        replayed: false,
      })),
    );
    const { db: rDb, log: rLog } = instrumentReadsWrites(env.DB, false);
    await readOwnerVisibilities({ ...env, DB: rDb } as Env, sources, "token");
    const mwaReadsAfterRefresh = rLog.filter(isLocalPolicyBatch);
    expect(mwaReadsAfterRefresh).toHaveLength(2);
    for (const read of mwaReadsAfterRefresh) expect(read.reads).toBeLessThanOrEqual(legacy.meta.rows_read! * 0.9);
  });

  it("#4-3 publicCandidates: skips discarded COUNT(*) when managed_work_access is non-empty, keeps exact total when unmanaged", async () => {
    await makeMember(1001);
    await env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<250)
      INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,names,summaries,tags,heat,registered_at,last_synced_at,status)
      SELECT 400000+n,'arkolink','board-'||n,'zh',1001,'Author','{"zh":"C"}','{"zh":"S"}','[]',n,n,n,'approved' FROM seq`).run();
    const source = { zone: "zh" as const, sort: "hot" as const, limit: 24, offset: 0, allowNsfw: false };
    const pos = { raw: 0, trail: [], binding: "b" };

    // Unmanaged catalog: still computes exact total=250.
    const unmanagedCand = await publicCandidates(env, source, 0);
    const unmanagedPage = await publicCandidatePage(env, unmanagedCand, pos, { limit: 24, offset: 0, lang: "zh-Hant", allowNsfw: false }, source);
    expect(unmanagedCand.total).toBe(250);
    expect(unmanagedPage.total).toBe(250);

    // Managed catalog (production state): publicCandidatePage always returns total=null, so publicCandidates skips COUNT(*).
    const owner = await makeMember(1003);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES('w-any',?,'arkolink','other-role',1)").bind(owner),
      env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,sync_state,moderation_revision,confirmed_moderation_revision) VALUES('w-any','arkolink','other-role','private',1,'none','complete',1,1)"),
    ]);
    const { db: mDb, log } = instrumentReadsWrites(env.DB, false);
    const managedCand = await publicCandidates({ ...env, DB: mDb } as Env, source, 0);
    const countQueries = log.filter((q) => q.sql.startsWith("SELECT COUNT(*) AS n FROM cards"));
    console.log("PUBLIC_CANDIDATES_COUNT_QUERIES", countQueries.length, managedCand.total);
    expect(countQueries).toHaveLength(0);
    expect(managedCand.total).toBeNull();
  });

  it("#4-4 suki visit cravingMet: indexes card lookup instead of provider scan, and short-circuits when already craved or no story today", async () => {
    identities({ sukiFan: 40001 });
    const fan = await makeMember(40001);
    const now = Date.now();
    const day = localDay(now, -480);
    const targetTag = (tagNamesFor(cravingKey(day)) ?? ["劇情"])[0]!;

    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<400)
        INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,names,summaries,tags,registered_at,last_synced_at,status)
        SELECT 500000+n,'arkolink','noise-'||n,'zh',1001,'Author','{"zh":"N"}','{"zh":"S"}','["other"]',n,n,'approved' FROM seq`),
      env.DB.prepare("INSERT INTO cards(id,provider,source_role_id,approved_hosted_role_id,zone,author_num_id,author_name,names,summaries,tags,registered_at,last_synced_at,status) VALUES(500999,'arkolink','crave-src','crave-hosted','zh',1001,'Author','{\"zh\":\"C\"}','{\"zh\":\"S\"}',?,1,1,'approved')")
        .bind(JSON.stringify([targetTag])),
    ]);
    await env.DB.prepare("ANALYZE").run();

    // Visit 1: no conversations yet today -> short-circuits cravingMet (0 cards read).
    const { db: db1, log: log1 } = instrumentReadsWrites(env.DB, true);
    const r1 = await worker.fetch(
      new Request("https://c.test/v1/me/suki/visit", { method: "POST", headers: { ...bearer("sukiFan"), "Content-Type": "application/json" }, body: JSON.stringify({ tzOffset: -480 }) }),
      { ...env, DB: db1 } as Env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect(r1.status).toBe(200);
    const craving1 = log1.filter((q) => q.sql.includes("json_each(c.tags)"));
    expect(craving1).toHaveLength(0);

    // Play the card via its approved_hosted_role_id today, then visit -> cravingMet runs using index seek (not 400-row cards scan).
    await env.DB.prepare("INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at) VALUES(?,?,?,?,?,?)")
      .bind(fan, "arkolink", "crave-hosted", "conv-today", now, now).run();
    const { db: db2, log: log2 } = instrumentReadsWrites(env.DB, true);
    const r2 = await worker.fetch(
      new Request("https://c.test/v1/me/suki/visit", { method: "POST", headers: { ...bearer("sukiFan"), "Content-Type": "application/json" }, body: JSON.stringify({ tzOffset: -480 }) }),
      { ...env, DB: db2 } as Env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect(r2.status).toBe(200);
    const body2 = await r2.json() as { news: { kind: string }[]; state: { cravedDay?: string } };
    expect(body2.news.map((n) => n.kind)).toContain("craved");
    expect(body2.state.cravedDay).toBe(day);
    const craving2 = log2.filter((q) => q.sql.includes("json_each(c.tags)"));
    console.log("SUKI_CRAVING_READS", craving2.map((q) => ({ reads: q.reads, plan: q.plan })));
    expect(craving2.length).toBe(1);
    expect(craving2[0].reads).toBeLessThan(50);

    // Visit 3 on the same day: cravedDay === day -> short-circuits cravingMet completely.
    const { db: db3, log: log3 } = instrumentReadsWrites(env.DB, true);
    const r3 = await worker.fetch(
      new Request("https://c.test/v1/me/suki/visit", { method: "POST", headers: { ...bearer("sukiFan"), "Content-Type": "application/json" }, body: JSON.stringify({ tzOffset: -480 }) }),
      { ...env, DB: db3 } as Env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect(r3.status).toBe(200);
    expect(log3.filter((q) => q.sql.includes("json_each(c.tags)"))).toHaveLength(0);
  });

  it("#4-5 /v1/tags/counts: computes catalogTagCounts and ratingCounts in one cards scan with identical results across all scopes", async () => {
    await env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<300)
      INSERT INTO cards(id,provider,source_role_id,zone,author_num_id,author_name,names,summaries,tags,rating,registered_at,last_synced_at,status)
      SELECT 600000+n,'arkolink','tc-'||n,CASE WHEN n%3=0 THEN 'en' ELSE 'zh' END,1001,'Author','{"zh":"T"}','{"zh":"S"}',
        CASE WHEN n%2=0 THEN '["Story","Game"]' ELSE '["Story"]' END,
        CASE n%6 WHEN 0 THEN 'G' WHEN 1 THEN 'P' WHEN 2 THEN 'PG12' WHEN 3 THEN 'PG15' WHEN 4 THEN 'R' ELSE NULL END,
        n,n,'approved' FROM seq`).run();

    for (const query of ["zone=zh", "zone=zh&rating=G", "zone=zh&rating=PG15", "zone=en&tag=story"]) {
      const url = `https://c.test/v1/tags/counts?${query}`;
      const params = new URL(url).searchParams;
      const scope = {
        zone: params.get("zone") ?? "zh",
        tagGroups: params.get("tag") ? [tagNamesFor(params.get("tag")!) ?? [params.get("tag")!]] : [],
        allowNsfw: false,
        maxRating: (params.get("rating") as "G" | "PG15" | null) ?? undefined,
      };
      const expectedCounts = await catalogTagCounts(env.DB, scope);
      const expectedRatings = await ratingCounts(env.DB, scope);

      const { db: mDb, log } = instrumentReadsWrites(env.DB, false);
      const res = await worker.fetch(
        new Request(url),
        { ...env, DB: mDb } as Env,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
      );
      expect(res.status).toBe(200);
      const body = await res.json() as { counts: Record<string, number>; ratings: Record<string, number> };
      // 訪客：成人類型的鍵不給（src/adult-tags.ts）
      expect(body.counts).toEqual(Object.fromEntries(Object.entries(expectedCounts).filter(([key]) => !ADULT_TAG_KEYS.has(key))));
      expect(body.ratings).toEqual(expectedRatings);

      const cardsScans = log.filter((q) => q.sql.includes("FROM cards c WHERE") && q.sql.includes("GROUP BY"));
      console.log("TAG_COUNTS_SCANS", query, cardsScans.map((q) => ({ reads: q.reads, sql: q.sql.slice(0, 60) })));
      expect(cardsScans).toHaveLength(1);
    }
  });
});

describe("owned history lineage reads", () => {
  beforeEach(resetDb);

  it("avoids walking the work catalog for a migrated pointer and still rejects ambiguous lineage", async () => {
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<600)
        INSERT INTO works(id,member_id,source_provider,source_role_id,created_at)
        SELECT 'work-'||n,'owner','arkolink','source-'||n,1 FROM seq`),
      env.DB.prepare(`INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,hosted_revision_id,state,created_at)
        SELECT 'version-'||id,id,member_id,'op-'||id,source_role_id,source_provider,'legacy-'||id,'pending',1 FROM works`),
    ]);
    const tracked = instrumentReadsWrites(env.DB, true);
    const bindings = { ...env, DB: tracked.db };
    const migrated = { conversationId: "saved-conversation", roleId: "source-1", canGenerate: true };
    // Old pending versions can identify a work even when no replica or approved card exists.
    expect(await bindOwnedHistory(bindings, "legacy-work-1", migrated.conversationId, migrated)).toEqual(migrated);
    expect(await bindOwnedHistory(bindings, "absent-role", migrated.conversationId, migrated)).toBeNull();

    await env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,author_num_id,registered_at,last_synced_at,approved_hosted_role_id)
      VALUES(100501,'arkolink','source-2',11,1,1,'legacy-work-1')`).run();
    expect(await bindOwnedHistory(bindings, "legacy-work-1", migrated.conversationId, migrated)).toBeNull();
    const lookups = tracked.log.filter(query => query.sql.includes("WITH identities(work_id)"));
    expect(lookups).toHaveLength(6);
    expect(Math.max(...lookups.map(query => query.reads))).toBeLessThan(650);
  });
});
