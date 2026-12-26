import { env } from "cloudflare:test";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { opsMetrics } from "../src/ops-metrics";
import { openRoomAi } from "../src/room-ai-open";
import { createRoomEntryRoutes, type RoomCardCheck, type RoomEntryDeps, type RoomStub } from "../src/room-entry";
import { createRoomReportRoutes } from "../src/room-report-routes";
import { recordMemberRoomParticipation } from "../src/room-reports";
import { ROOM_REVIEW_SQL, ROOM_SWEEP_ACTIVE_WINDOW_MS } from "../src/room-sweep";
import { ROOM_SAVE_D1_BUFFER_MS, ROOM_SAVE_KEEP_DAYS_SETTING_KEY, touchRoomCardVersion } from "../src/room-version";
import { HttpError, type Env } from "../src/types";
import { bearer, identities, makeMember, resetDb, restoreUpstream, roomAiGate, roomsGate, roomSaveGate } from "./helpers";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CODE = "ABCDEFGHJK";
const NEXT = "KJHGFEDCBA";
const card = { id: 7, name: "測試卡", coverUrl: null };
const fine: RoomCardCheck = { ok: true, card, version: "v1", extensions: [] };

function setup(over: { room?: Partial<RoomStub>; check?: RoomCardCheck; hostPay?: boolean; touch?: () => Promise<void> } = {}) {
  const calls: Array<[string, ...unknown[]]> = [];
  const note = <A extends unknown[], R>(name: string, fn: (...a: A) => R) => (...a: A) => { calls.push([name, ...a]); return fn(...a); };
  const room: RoomStub = {
    membership: async () => null,
    preview: async () => ({ version: "v1", host: { name: "Host", avatarUrl: "" }, people: [{ name: "Host", avatarUrl: "" }], capacity: 4, full: false, spectatable: true }),
    enter: async () => ({ ok: true, ticket: "t.t.t", page: 1 }),
    next: async (_p, _o, opening) => ({ ok: true, code: opening?.code ?? null }),
    evidence: async () => ({ ok: false, code: "ROOM_NOT_FOUND" }),
    accountOf: async () => null,
    setMutes: async () => {},
    withdraw: async () => true,
    expel: async () => true,
    textRules: async () => true,
    aiRoster: async () => null,
    aiOpened: async () => true,
    ...over.room,
  };
  const stub = {
    enter: note("enter", room.enter),
    next: note("next", room.next),
    preview: note("preview", room.preview),
    membership: note("membership", room.membership),
  } as RoomStub;
  const deps: RoomEntryDeps = {
    rooms: () => ({ idFromName: (code) => ({ toString: () => `id-of-${code}` }), idFromString: (id) => ({ toString: () => id }), get: () => stub }),
    newCode: () => NEXT,
    cards: {
      capture: note("capture", async () => ({ version: "v2", card, hostPay: over.hostPay })),
      check: note("check", async () => over.check ?? fine),
      touch: note("touch", over.touch ?? (async () => {})),
      release: note("release", async () => {}),
      openAi: note("openAi", async () => true),
    },
  };
  const app = new Hono<{ Bindings: Env }>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: "internal" }, 500 as never)));
  app.route("/", createRoomEntryRoutes(deps));
  app.route("/", createRoomReportRoutes());
  const call = async (path: string, token = "alice", body?: unknown) => {
    const res = await app.request(`https://c.test${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(token ? bearer(token) : {}), "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, { ...env, ROOMS_ORIGIN: "wss://rooms.{site}", ROOM_AVATAR_SECRET: "s", ROOM_ENTRY_LIMIT: undefined } as unknown as Env);
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  return { call, calls };
}

let alice = "";
let bob = "";

beforeEach(async () => {
  await resetDb();
  await roomsGate("on");
  identities({ alice: 51001, bob: 51002 });
  alice = await makeMember(51001);
  bob = await makeMember(51002);
});
afterEach(restoreUpstream);

describe("房間存檔（主站開關、D1 緩衝、同步與巡查）", () => {
  it("room_save 預設關閉：/v1/me/features 不含 roomSave；開房與 next 不注入 keepDays", async () => {
    const featRes = await worker.fetch(new Request("https://c.test/v1/me/features", { headers: bearer("alice") }), env as never, { waitUntil() {}, passThroughOnException() {} } as never);
    const feat = await featRes.json<Record<string, unknown>>();
    expect(feat.rooms).toBe(true);
    expect("roomSave" in feat).toBe(false);

    const { call, calls } = setup();
    const opened = await call("/v1/rooms", "alice", { card: "7", options: { capacity: 4, keep: true } });
    expect(opened.status).toBe(200);
    const captureArg = calls.find(([n]) => n === "capture")![2] as Record<string, unknown>;
    const enterArg = calls.find(([n]) => n === "enter")![4] as Record<string, unknown>;
    expect("keepDays" in captureArg).toBe(false);
    expect("keepDays" in enterArg).toBe(false);

    // 即使上一間是保留房，room_save 關著時 next(options: null) 也不會開新的保留房
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO room_card_versions (room_id, card_id, provider, source_role_id, pinned_role_id, is_unlisted, version_token, snapshot_hash, extensions_json, created_at, expires_at, ended_at, keep_days, last_active_at)
       VALUES (?, 7, 'harbor', 'r1', 'p1', 0, 'v1', 'h1', '[]', ?, ?, NULL, 30, ?)`,
    ).bind(`id-of-${CODE}`, now, now + 30 * DAY, now).run();
    const nxt = await call(`/v1/rooms/${CODE}/next`, "alice", { options: null });
    expect(nxt.status).toBe(200);
    const nextCalls = calls.filter(([n]) => n === "next");
    expect((nextCalls[1][3] as Record<string, unknown>).keepDays).toBeUndefined();
  });

  it("room_save 開啟：/v1/me/features 顯示 roomSave；開房與 next(options: null) 注入伺服器 keepDays（可由設定調整）", async () => {
    await roomSaveGate("on");
    await env.DB.prepare("INSERT OR REPLACE INTO community_settings (key, value, updated_at) VALUES (?, ?, ?)").bind(ROOM_SAVE_KEEP_DAYS_SETTING_KEY, "45", Date.now()).run();

    const featRes = await worker.fetch(new Request("https://c.test/v1/me/features", { headers: bearer("alice") }), env as never, { waitUntil() {}, passThroughOnException() {} } as never);
    const feat = await featRes.json<Record<string, unknown>>();
    expect(feat.roomSave).toBe(true);

    // 若 rooms 總開關關著，即使 room_save 開著也不暴露 roomSave
    await roomsGate("off");
    const featOffRes = await worker.fetch(new Request("https://c.test/v1/me/features", { headers: bearer("alice") }), env as never, { waitUntil() {}, passThroughOnException() {} } as never);
    const featOff = await featOffRes.json<Record<string, unknown>>();
    expect("roomSave" in featOff).toBe(false);
    await roomsGate("on");

    const { call, calls } = setup();
    const opened = await call("/v1/rooms", "alice", { card: "7", options: { capacity: 4, keep: true } });
    expect(opened.status).toBe(200);
    const captureArg = calls.find(([n]) => n === "capture")![2] as Record<string, unknown>;
    const enterArg = calls.find(([n]) => n === "enter")![4] as Record<string, unknown>;
    expect(captureArg.keepDays).toBe(45);
    expect(enterArg.keepDays).toBe(45);

    // next(options: null) 從保留房沿用 keep 並由主站注入 keepDays
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO room_card_versions (room_id, card_id, provider, source_role_id, pinned_role_id, is_unlisted, version_token, snapshot_hash, extensions_json, created_at, expires_at, ended_at, keep_days, last_active_at)
       VALUES (?, 7, 'harbor', 'r1', 'p1', 0, 'v1', 'h1', '[]', ?, ?, NULL, 30, ?)`,
    ).bind(`id-of-${CODE}`, now, now + 30 * DAY, now).run();
    const nxt = await call(`/v1/rooms/${CODE}/next`, "alice", { options: null });
    expect(nxt.status).toBe(200);
    const nextCalls = calls.filter(([n]) => n === "next");
    expect((nextCalls[1][3] as Record<string, unknown>).keepDays).toBe(45);
  });

  it("ROOM_UNAVAILABLE 不帶 ended: true（被移出／上鎖）絕不釋放快照或標記結束；僅 ended: true 才標記結束與釋放", async () => {
    const now = Date.now();
    await recordMemberRoomParticipation(env.DB, { memberId: alice, roomCode: CODE, cardId: 7, cardName: "測試卡", now, keepDays: 30 });

    // 被踢／上鎖回 ROOM_UNAVAILABLE（沒有 ended: true）
    const s1 = setup({ room: { enter: async () => ({ ok: false, code: "ROOM_UNAVAILABLE" }) } });
    const r1 = await s1.call(`/v1/rooms/${CODE}/enter`, "alice", {});
    expect(r1.status).toBe(404);
    expect(s1.calls.filter(([n]) => n === "release")).toHaveLength(0);
    const row1 = await env.DB.prepare("SELECT ended_at FROM member_recent_rooms WHERE member_id = ? AND room_code = ?").bind(alice, CODE).first<{ ended_at: number | null }>();
    expect(row1?.ended_at).toBeNull();

    // 房間真的已到期回 ROOM_UNAVAILABLE ＋ ended: true
    const s2 = setup({ room: { enter: async () => ({ ok: false, code: "ROOM_UNAVAILABLE", ended: true }) } });
    const r2 = await s2.call(`/v1/rooms/${CODE}/enter`, "alice", {});
    expect(r2.status).toBe(404);
    expect(s2.calls.filter(([n]) => n === "release")).toHaveLength(1);
    const row2 = await env.DB.prepare("SELECT ended_at FROM member_recent_rooms WHERE member_id = ? AND room_code = ?").bind(alice, CODE).first<{ ended_at: number | null }>();
    expect(row2?.ended_at).not.toBeNull();
  });

  it("被禁入房間（room_mutes）者不能喚醒休眠中的保留房（即使 state 仍為 in）", async () => {
    const now = Date.now();
    await env.DB.prepare("INSERT INTO room_mutes (member_id, duration, until, reason, by_member_id, created_at) VALUES (?, '1d', ?, 'test', ?, ?)")
      .bind(alice, now + DAY, bob, now).run();

    const { call } = setup({
      room: { membership: async () => ({ roomId: `id-of-${CODE}`, memberId: "m_1", version: "v1", from: null, sleeping: true }) },
    });
    const inv = await call(`/v1/rooms/${CODE}/invite`, "alice");
    expect(inv.body.kind).toBe("restricted");
    const ent = await call(`/v1/rooms/${CODE}/enter`, "alice", {});
    expect(ent.status).toBe(403);
    expect(ent.body.error).toBe("NOT_ALLOWED");
  });

  it("/enter 成功同步 removedAccountKeys 寫入 removed_at，並只對未移出成員順延 keep_until；recent-rooms 依此與開關回傳 resumable", async () => {
    const t0 = Date.now() - 10 * DAY;
    await recordMemberRoomParticipation(env.DB, { memberId: alice, roomCode: CODE, cardId: 7, cardName: "測試卡", now: t0, keepDays: 30 });
    await recordMemberRoomParticipation(env.DB, { memberId: bob, roomCode: CODE, cardId: 7, cardName: "測試卡", now: t0, keepDays: 30 });
    const bobBefore = await env.DB.prepare("SELECT keep_until FROM member_recent_rooms WHERE member_id = ? AND room_code = ?").bind(bob, CODE).first<{ keep_until: number }>();

    const { call } = setup({
      room: {
        enter: async () => ({ ok: true, ticket: "t.t.t", page: 2, keepDays: 30, activeAccountKeys: [alice], removedAccountKeys: [bob] }),
        membership: async () => ({ roomId: `id-of-${CODE}`, memberId: "m_1", version: "v1", from: null, sleeping: false }),
      },
    });
    const res = await call(`/v1/rooms/${CODE}/enter`, "alice", {});
    expect(res.status).toBe(200);

    // Alice 的 keep_until 被順延且 resumable=true；Bob 被標記 removed_at、keep_until 不順延且 resumable=false
    const bobAfter = await env.DB.prepare("SELECT keep_until, removed_at FROM member_recent_rooms WHERE member_id = ? AND room_code = ?").bind(bob, CODE).first<{ keep_until: number; removed_at: number | null }>();
    expect(bobAfter?.removed_at).not.toBeNull();
    expect(bobAfter?.keep_until).toBe(bobBefore?.keep_until);

    const aliceRecent = await call("/v1/me/recent-rooms", "alice");
    expect((aliceRecent.body.items as Array<Record<string, unknown>>)[0]).toMatchObject({ roomCode: CODE, resumable: true, keepDays: 30 });
    const bobRecent = await call("/v1/me/recent-rooms", "bob");
    expect((bobRecent.body.items as Array<Record<string, unknown>>)[0]).toMatchObject({ roomCode: CODE, resumable: false, keepDays: 30 });

    // 主站 rooms 開關關著時，即使未移出且未到期，resumable 一律為 false
    await roomsGate("off");
    const aliceOffRecent = await call("/v1/me/recent-rooms", "alice");
    expect((aliceOffRecent.body.items as Array<Record<string, unknown>>)[0]).toMatchObject({ roomCode: CODE, resumable: false });
  });

  it("touchRoomCardVersion 延長 D1 expires_at（含 +25h 緩衝）與快照最後引用時間；openRoomAi 僅在保留房送 keepDays", async () => {
    const t0 = Date.now() - 5 * DAY;
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO room_card_snapshots (snapshot_hash, r2_key, byte_size, created_at, last_referenced_at) VALUES ('hash_save_1', 'room-snapshots/h1.json', 100, ?, ?)").bind(t0, t0),
      env.DB.prepare(
        `INSERT INTO room_card_versions (room_id, card_id, provider, source_role_id, pinned_role_id, is_unlisted, version_token, snapshot_hash, extensions_json, created_at, expires_at, ended_at, keep_days, last_active_at)
         VALUES ('rid_save_01', 7, 'harbor', 'r1', 'p1', 0, 'v1', 'hash_save_1', '[]', ?, ?, NULL, 30, ?)`,
      ).bind(t0, t0 + 30 * DAY, t0),
      env.DB.prepare("INSERT INTO hosting_versions(version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, public_role, state, created_at) VALUES ('hv_1', 'work_1', ?, 'op_1', 'r1', 'harbor', 'p1', 7, '{}', 'approved', ?)").bind(alice, t0),
    ]);

    await touchRoomCardVersion(env, "rid_save_01", 30, now);
    const vRow = await env.DB.prepare("SELECT expires_at, last_active_at FROM room_card_versions WHERE room_id = 'rid_save_01'").first<{ expires_at: number; last_active_at: number }>();
    const sRow = await env.DB.prepare("SELECT last_referenced_at FROM room_card_snapshots WHERE snapshot_hash = 'hash_save_1'").first<{ last_referenced_at: number }>();
    expect(vRow?.expires_at).toBe(now + 30 * DAY + ROOM_SAVE_D1_BUFFER_MS);
    expect(vRow?.last_active_at).toBe(now);
    expect(sRow?.last_referenced_at).toBe(now);

    // 驗證 openRoomAi：一般房不送 keepDays、保留房送 keepDays
    await roomAiGate("on");
    const payloads: Array<Record<string, unknown>> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      payloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return Response.json({ revision: 1, ai: { status: "needs_payer" } });
    }) as typeof fetch;
    try {
      const testEnv = { ...env, ROOM_BILLING_URL: "https://billing.test/open/v1/hosting/rooms", ROOM_BILLING_SECRET: "sec" } as unknown as Env;
      await openRoomAi(testEnv, "rid_save_01", { aiRoster: async () => ({ host: 51001, roster: { roomId: "rid_save_01", revision: 1, leaderTerm: 1, ended: false, members: [] } }), aiOpened: async () => true }, "zh-Hant", true);
      await openRoomAi(testEnv, "rid_save_01", { aiRoster: async () => ({ host: 51001, keepDays: 30, roster: { roomId: "rid_save_01", revision: 1, leaderTerm: 1, ended: false, sleeping: false, sleepCount: 0, members: [] } }), aiOpened: async () => true }, "zh-Hant", true);
    } finally {
      globalThis.fetch = origFetch;
    }
    expect("keepDays" in payloads[0]).toBe(false);
    expect(payloads[1].keepDays).toBe(30);
  });

  it("巡查查詢計畫全部走索引不排序，且 26 小時活躍窗會把休眠超過 26 小時的保留房排除在外", async () => {
    const args: Record<string, unknown[]> = { cards: [1, 2], rooms: [1, 2, "p", "r", "v", 9], people: [1], codes: ["m", 1], text: [1] };
    for (const [name, sql] of Object.entries(ROOM_REVIEW_SQL)) {
      const plan = (await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...args[name]).all<{ detail: string }>()).results.map((x) => x.detail).join(" | ");
      expect(plan, name).toMatch(name === "cards" || name === "rooms" ? /USING COVERING INDEX/ : /USING (COVERING )?INDEX/);
      expect(plan, name).not.toMatch(/TEMP B-TREE/);
    }

    const now = Date.now();
    const activeAt = now - 2 * HOUR;
    const sleepingAt = now - ROOM_SWEEP_ACTIVE_WINDOW_MS - HOUR;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO room_card_versions (room_id, card_id, provider, source_role_id, pinned_role_id, is_unlisted, version_token, snapshot_hash, extensions_json, created_at, expires_at, ended_at, keep_days, last_active_at)
         VALUES ('rid_active', 7, 'harbor', 'r_act', 'p_act', 0, 'v_act', 'h_act', '[]', ?, ?, NULL, 30, ?)`,
      ).bind(activeAt, now + 30 * DAY, activeAt),
      env.DB.prepare(
        `INSERT INTO room_card_versions (room_id, card_id, provider, source_role_id, pinned_role_id, is_unlisted, version_token, snapshot_hash, extensions_json, created_at, expires_at, ended_at, keep_days, last_active_at)
         VALUES ('rid_sleep', 8, 'harbor', 'r_slp', 'p_slp', 0, 'v_slp', 'h_slp', '[]', ?, ?, NULL, 30, ?)`,
      ).bind(sleepingAt, now + 28 * DAY, sleepingAt),
    ]);
    const found = await env.DB.prepare(ROOM_REVIEW_SQL.cards).bind(now, now - 60_000).all<{ room_id: string }>();
    expect(found.results.map((r) => r.room_id)).toEqual(["rid_active"]);
  });

  it("進房續期 touch 失敗時不擋進房，但會記錄並輸出 room_entry/touch/error 計數", async () => {
    const { call } = setup({
      room: { enter: async () => ({ ok: true, ticket: "t.t.t", page: 1, keepDays: 30 }) },
      touch: async () => { throw new Error("d1_busy"); },
    });
    const res = await call(`/v1/rooms/${CODE}/enter`, "alice", {});
    expect(res.status).toBe(200);
    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_room_entry_total{operation="touch",outcome="error"} 1');
  });
});
