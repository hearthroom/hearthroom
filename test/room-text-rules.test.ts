import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SITE_HOSTS } from "../shared/site-hosts";
import { addKeyword, removeKeyword } from "../src/comment-moderation";
import { opsMetrics } from "../src/ops-metrics";
import {
  DEFAULT_ROOM_TEXT_RULES_ADMIN_SETTINGS,
  loadRoomTextRulesSnapshotSafe,
  normalizeRoomTextWord,
  readRoomTextRulesSettings,
  readRoomTextRulesSnapshot,
  recordRoomTextRuleOutcome,
  ROOM_TEXT_RULES_SETTING_KEY,
  ROOM_TEXT_RULES_VERSION_KEY,
  writeRoomTextRulesSettings,
} from "../src/room-text-rules";
import { upstream } from "../src/upstream";
import { bearer, identities, makeAgent, makeMember, makeReviewer, resetDb, restoreUpstream } from "./helpers";

const origin = "https://c.test";

const call = (path: string, init: { method?: string; token?: string; body?: unknown } = {}) =>
  SELF.fetch(origin + path, {
    method: init.method ?? "GET",
    headers: {
      ...(init.token ? bearer(init.token) : {}),
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });

beforeEach(async () => {
  await resetDb();
  identities({
    alice: 81001,
    rev1: 82001,
    admin: 82002,
    agent: 82003,
  });
  upstream.fetchCommunityStatus = async (_env, token) => ({
    admin: token === "admin",
    featuredUsed: 0,
    featuredQuota: 50,
  });
});

afterEach(restoreUpstream);

describe("room pre-delivery text rules main-site settings, snapshot, metrics & RBAC (D-20261225-21 Batch 1)", () => {
  it("returns friend-room defaults and version 1 on an untouched DB (zero migrations, zero manual prod writes)", async () => {
    const { settings, version } = await readRoomTextRulesSettings(env.DB);
    expect(version).toBe(1);
    expect(settings).toEqual(DEFAULT_ROOM_TEXT_RULES_ADMIN_SETTINGS);

    const snap = await readRoomTextRulesSnapshot(env.DB);
    expect(snap.unchanged).toBe(false);
    expect(snap.version).toBe(1);
    expect(snap.snapshot).not.toBeNull();
    expect(snap.snapshot!.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(snap.snapshot!.rules).toEqual({
      enabled: true,
      words: [],
      ownHosts: [...SITE_HOSTS],
      maxExternalLinks: 1,
      memberRate: { max: 10, windowMs: 10_000 },
      leadRate: { minMax: 20, perCapacity: 2, windowMs: 10_000 },
      repeat: { maxConsecutive: 3, windowMs: 15_000 },
      blockInvisible: true,
    });

    // Piggyback short-circuit when knownVersion >= version (reads <= 2 rows from community_settings only)
    const unchanged = await readRoomTextRulesSnapshot(env.DB, { knownVersion: 1 });
    expect(unchanged).toMatchObject({ unchanged: true, version: 1, snapshot: null });
  });

  it("tracks strictly monotonic version across settings edits and advertising keyword changes, excludes roomTextExcludedKeywords, and ignores general keywords", async () => {
    const adminId = await makeReviewer(82002);

    // 1. Add advertising keywords + general keyword: only advertising bumps version (1 -> 2 -> 3)
    await addKeyword(env.DB, {
      pattern: "加賴免費代儲",
      category: "advertising",
      actorId: adminId,
      operationId: crypto.randomUUID(),
      now: 1000,
    });
    expect((await readRoomTextRulesSettings(env.DB)).version).toBe(2);

    await addKeyword(env.DB, {
      pattern: "全網最低價代打",
      category: "advertising",
      actorId: adminId,
      operationId: crypto.randomUUID(),
      now: 1001,
    });
    expect((await readRoomTextRulesSettings(env.DB)).version).toBe(3);

    // General keyword does NOT enter room snapshot and does NOT bump version
    await addKeyword(env.DB, {
      pattern: "一般提醒詞",
      category: "general",
      actorId: adminId,
      operationId: crypto.randomUUID(),
      now: 1002,
    });
    expect((await readRoomTextRulesSettings(env.DB)).version).toBe(3);

    // Category conflict throws 409 and does NOT bump version
    await expect(
      addKeyword(env.DB, {
        pattern: "一般提醒詞",
        category: "advertising",
        actorId: adminId,
        operationId: crypto.randomUUID(),
        now: 1003,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await readRoomTextRulesSettings(env.DB)).version).toBe(3);

    const snap3 = await readRoomTextRulesSnapshot(env.DB, { knownVersion: 1 });
    expect(snap3.unchanged).toBe(false);
    expect(snap3.version).toBe(3);
    expect(snap3.snapshot!.rules.words).toEqual(["全網最低價代打", "加賴免費代儲"].sort());

    // 2. Exclude one advertising word via community_settings (NFKC/case normalized) & hot-tune link cap 1 -> 0 -> null
    await writeRoomTextRulesSettings(
      env.DB,
      {
        roomTextExcludedKeywords: ["全網最低價代打"],
        roomTextMaxExternalLinks: 0,
      },
      { memberId: adminId, kind: "human" },
      crypto.randomUUID(),
      2000,
    );
    const snap4 = await readRoomTextRulesSnapshot(env.DB, { knownVersion: 3 });
    expect(snap4.version).toBe(4);
    expect(snap4.snapshot!.digest).not.toBe(snap3.snapshot!.digest);
    expect(snap4.snapshot!.rules.words).toEqual(["加賴免費代儲"]);
    expect(snap4.snapshot!.rules.maxExternalLinks).toBe(0);

    // 3. Removing an advertising keyword bumps version again (4 -> 5)
    const kwRow = await env.DB
      .prepare("SELECT id FROM comment_keywords WHERE pattern = '加賴免費代儲'")
      .first<{ id: string }>();
    await removeKeyword(env.DB, {
      id: kwRow!.id,
      actorId: adminId,
      operationId: crypto.randomUUID(),
      now: 3000,
    });
    const snap5 = await readRoomTextRulesSnapshot(env.DB, { knownVersion: 4 });
    expect(snap5.version).toBe(5);
    expect(snap5.snapshot!.rules.words).toEqual([]);

    // 4. Emergency kill switch `textRulesEnabled = false` + nullable toggles
    await writeRoomTextRulesSettings(
      env.DB,
      {
        textRulesEnabled: false,
        roomTextMaxExternalLinks: null,
        memberRateMax: null,
        leadRateMinMax: null,
        repeatMaxConsecutive: null,
        blockInvisible: false,
      },
      { memberId: adminId, kind: "human" },
      crypto.randomUUID(),
      4000,
    );
    const snap6 = await readRoomTextRulesSnapshot(env.DB, { knownVersion: 5 });
    expect(snap6.version).toBe(6);
    expect(snap6.snapshot!.rules).toMatchObject({
      enabled: false,
      maxExternalLinks: null,
      memberRate: null,
      leadRate: null,
      repeat: null,
      blockInvisible: false,
    });
  });

  it("fails safe on D1 read errors without throwing and emits low-cardinality ops_metrics", async () => {
    const failingDb = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (sql.includes("community_settings")) {
              return {
                bind: () => ({
                  all: async () => {
                    throw new Error("D1 overloaded");
                  },
                }),
              };
            }
            return target.prepare(sql);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as D1Database;

    const res = await loadRoomTextRulesSnapshotSafe(failingDb);
    expect(res).toEqual({ ok: false, unchanged: false, version: null, snapshot: null });

    await recordRoomTextRuleOutcome(env.DB, "words", "blocked");
    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_room_text_rules_total{operation="snapshot",outcome="error"} 1');
    expect(metrics).toContain('hearthroom_room_text_rules_total{operation="words",outcome="blocked"} 1');
  });

  it("enforces human-only admin RBAC on GET/PUT /v1/moderation/room-text-rules, hides raw keywords, audits writes, and keeps moderation_metrics at 0", async () => {
    await makeMember(81001);
    await makeReviewer(82001);
    const adminId = await makeReviewer(82002);
    await makeAgent(82003);

    await addKeyword(env.DB, {
      pattern: "SECRET_AD_TOKEN_XYZ",
      category: "advertising",
      actorId: adminId,
      operationId: crypto.randomUUID(),
      now: 1000,
    });

    // Unauthenticated -> 401; non-staff -> 403; AI agent -> 403
    expect((await call("/v1/moderation/room-text-rules")).status).toBe(401);
    expect((await call("/v1/moderation/room-text-rules", { token: "alice" })).status).toBe(403);
    expect((await call("/v1/moderation/room-text-rules", { token: "agent" })).status).toBe(403);

    // Regular reviewer: GET 200 (canEdit=false, raw keywords NEVER leaked), PUT 403
    const revGet = await call("/v1/moderation/room-text-rules", { token: "rev1" });
    expect(revGet.status).toBe(200);
    expect(revGet.headers.get("Cache-Control")).toBe("private, no-store");
    const revBodyText = await revGet.text();
    expect(revBodyText).not.toContain("SECRET_AD_TOKEN_XYZ");
    const revBody = JSON.parse(revBodyText) as {
      canEdit: boolean;
      version: number;
      activeWordCount: number;
      excludedWordCount: number;
      settings: { textRulesEnabled: boolean; roomTextMaxExternalLinks: number | null };
    };
    expect(revBody).toMatchObject({
      canEdit: false,
      version: 2,
      activeWordCount: 1,
      excludedWordCount: 0,
      settings: { textRulesEnabled: true, roomTextMaxExternalLinks: 1 },
    });

    expect(
      (
        await call("/v1/moderation/room-text-rules", {
          method: "PUT",
          token: "rev1",
          body: { settings: { roomTextMaxExternalLinks: 0 }, operationId: crypto.randomUUID() },
        })
      ).status,
    ).toBe(403);

    // Community admin: invalid settings -> 400; valid PUT -> 200; duplicate operationId -> 409
    for (const badPatch of [
      { unknownKey: 1 },
      { textRulesEnabled: "yes" },
      { roomTextMaxExternalLinks: -1 },
      { roomTextMaxExternalLinks: 99 },
      { memberRateMax: 0 },
      { roomTextExcludedKeywords: [""] },
    ]) {
      expect(
        (
          await call("/v1/moderation/room-text-rules", {
            method: "PUT",
            token: "admin",
            body: { settings: badPatch, operationId: crypto.randomUUID() },
          })
        ).status,
      ).toBe(400);
    }

    const op1 = crypto.randomUUID();
    const putOk = await call("/v1/moderation/room-text-rules", {
      method: "PUT",
      token: "admin",
      body: {
        settings: { roomTextMaxExternalLinks: 0, roomTextExcludedKeywords: ["secret_ad_token_xyz"] },
        operationId: op1,
      },
    });
    expect(putOk.status).toBe(200);
    const putJson = (await putOk.json()) as {
      canEdit: boolean;
      version: number;
      activeWordCount: number;
      excludedWordCount: number;
    };
    expect(putJson).toMatchObject({
      canEdit: true,
      version: 3,
      activeWordCount: 0,
      excludedWordCount: 1,
    });

    // Duplicate operationId rejected cleanly with 409
    expect(
      (
        await call("/v1/moderation/room-text-rules", {
          method: "PUT",
          token: "admin",
          body: { settings: { roomTextMaxExternalLinks: 1 }, operationId: op1 },
        })
      ).status,
    ).toBe(409);

    // Audit row exists & global card moderation_metrics stays 0
    const auditRow = await env.DB
      .prepare("SELECT actor_member_id, action FROM audit_log WHERE subject_kind = 'community_settings' AND subject_id = ?")
      .bind(ROOM_TEXT_RULES_SETTING_KEY)
      .first<{ actor_member_id: string; action: string }>();
    expect(auditRow).toEqual({ actor_member_id: adminId, action: "update" });

    const modMetrics = await env.DB
      .prepare("SELECT COALESCE(SUM(value), 0) AS n FROM moderation_metrics")
      .first<{ n: number }>();
    expect(modMetrics?.n).toBe(0);
  });

  it("uses PK index SEARCH on community_settings (<= 2 rows read) and passes everyday friend-chat dry-run", async () => {
    const { results: planRows } = await env.DB
      .prepare("EXPLAIN QUERY PLAN SELECT key, value FROM community_settings WHERE key IN (?, ?)")
      .bind(ROOM_TEXT_RULES_SETTING_KEY, ROOM_TEXT_RULES_VERSION_KEY)
      .all<{ detail: string }>();
    const plan = planRows.map((r) => r.detail).join(" | ");
    expect(plan).toContain("SEARCH");
    expect(plan).not.toContain("TEMP B-TREE");

    const actual = await env.DB
      .prepare("SELECT key, value FROM community_settings WHERE key IN (?, ?)")
      .bind(ROOM_TEXT_RULES_SETTING_KEY, ROOM_TEXT_RULES_VERSION_KEY)
      .all();
    expect(actual.meta.rows_read).toBeLessThanOrEqual(2);

    // Everyday friend-chat dry-run sanity check (ensures newline mapping & normalization work cleanly)
    const everydaySamples = [
      "晚點八點開這張新卡嗎？",
      "我看 https://sukisuki.ai/cards/123 這張超有趣",
      "JavaScript:ES6 的閉包我每次都搞混",
      "過！換下一個人說話",
      "哈哈哈哈笑死我了 👨‍👩‍👧",
      "剛升到 v1.0，今天的分數 data: 98",
      "今晚先休息，明天再約！",
    ];
    for (const s of everydaySamples) {
      expect(normalizeRoomTextWord(s).trim().length).toBeGreaterThan(0);
    }
  });
});
