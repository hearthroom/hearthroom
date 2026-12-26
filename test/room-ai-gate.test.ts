/** 房間共同 AI 的開關：遷移不動別的開關、房間服務來問時怎麼答、開局與代理層依原開房者擋付款／個人提問。 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { proxyApi } from "../src/api-proxy";
import { everyoneHas, gateMode, resetFeatureGateCache } from "../src/feature-gates";
import { RoomTelemetryEntrypoint } from "../src/index";
import { setRoomMembershipGateway } from "../src/room-version";
import type { Env } from "../src/types";
import { bearer, identities, makeMember, resetDb, restoreUpstream, roomAiGate } from "./helpers";

beforeEach(resetDb);
afterEach(() => {
  vi.restoreAllMocks();
  setRoomMembershipGateway(null);
  restoreUpstream();
});
const ask = (people: unknown, DB: unknown = env.DB) => RoomTelemetryEntrypoint.prototype.roomAiOpen.call({ env: { ...env, DB } } as never, people);
const set = (mode: string) => env.DB.prepare("UPDATE feature_gates SET mode=? WHERE feature='room_ai'").bind(mode).run();

it("0245 只多一個關著的 room_ai：原有每個開關的值、名單、時間與觸發器都不變", async () => {
  const migration = env.TEST_MIGRATIONS.find((m) => m.name === "0245_room_ai_gate.sql")!;
  const trigger = () => env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='drop_ungated_game_before_approval'").first<{ sql: string }>();
  const gates = async () => (await env.DB.prepare("SELECT * FROM feature_gates WHERE feature<>'room_ai' ORDER BY feature").all()).results;
  const people = async () => (await env.DB.prepare("SELECT * FROM test_group_members ORDER BY group_id, member_id").all()).results;
  const before = (await trigger())!.sql;
  // 換回 0244 時的樣子，三個開關各放不同的值
  await env.DB.batch([
    "DROP TRIGGER drop_ungated_game_before_approval",
    "DROP TABLE feature_gates",
    `CREATE TABLE feature_gates (feature TEXT PRIMARY KEY CHECK(feature IN ('games','events','rooms')), mode TEXT NOT NULL CHECK(mode IN ('off','group','on')),
      group_id TEXT REFERENCES test_groups(id), updated_at INTEGER NOT NULL, CHECK((mode = 'group') = (group_id IS NOT NULL))) WITHOUT ROWID`,
    before,
    "INSERT OR IGNORE INTO test_groups(id, title, created_at) VALUES ('old-group', 'Old', 3)",
    "INSERT INTO feature_gates VALUES ('games','on',NULL,11), ('events','off',NULL,22), ('rooms','group','old-group',33)",
  ].map((sql) => env.DB.prepare(sql)));
  const member = await makeMember(5201);
  await env.DB.prepare("INSERT INTO test_group_members(group_id, member_id, added_at) VALUES ('old-group', ?, 44)").bind(member).run();
  const [was, who] = [await gates(), await people()];
  expect(was).toEqual([{ feature: "events", mode: "off", group_id: null, updated_at: 22 }, { feature: "games", mode: "on", group_id: null, updated_at: 11 }, { feature: "rooms", mode: "group", group_id: "old-group", updated_at: 33 }]);
  await expect(env.DB.prepare("INSERT INTO feature_gates VALUES ('room_ai','off',NULL,1)").run()).rejects.toThrow(/CHECK/);

  await env.DB.batch(migration.queries.map((sql) => env.DB.prepare(sql)));

  expect(await gates()).toEqual(was);
  expect(await people()).toEqual(who);
  expect(await env.DB.prepare("SELECT mode, group_id FROM feature_gates WHERE feature='room_ai'").first()).toEqual({ mode: "off", group_id: null });
  expect((await trigger())!.sql.replace(/\s+/g, " ")).toBe(before.replace(/\s+/g, " "));
  await expect(env.DB.prepare("INSERT INTO feature_gates VALUES ('else','off',NULL,1)").run()).rejects.toThrow(/CHECK/);
  await expect(env.DB.prepare("UPDATE feature_gates SET mode='group' WHERE feature='room_ai'").run()).rejects.toThrow(/CHECK/);
});

it("房間服務來問：全開、全關；分組時房裡每一位都要在，重複的不影響", async () => {
  const [a, b] = [await makeMember(5202), await makeMember(5203)];
  expect(await ask([a])).toBe(false);
  await roomAiGate("on");
  expect(await ask([a, b])).toBe(true);
  await roomAiGate("group", 5202);
  expect(await Promise.all([ask([a]), ask([a, a]), ask([a, b]), ask([b]), ask([])])).toEqual([true, true, false, false, false]);
});

it("格式不對就當關；查不到開關丟錯，由房間服務當關", async () => {
  await roomAiGate("on");
  expect(await Promise.all([ask(null), ask([]), ask([""]), ask([1]), ask(Array(65).fill("m"))])).toEqual([false, false, false, false, false]);
  resetFeatureGateCache();
  await expect(ask(["m"], { prepare() { throw new Error("no such table: feature_gates"); } })).rejects.toThrow();
});

it("關掉之後最多 5 秒就答關，不等一般頁面用的快取", async () => {
  await roomAiGate("on");
  const now = Date.now();
  expect(await gateMode(env.DB, "room_ai", now)).toMatchObject({ mode: "on" });
  await set("off");
  expect(await gateMode(env.DB, "room_ai", now + 4_999, 5_000)).toMatchObject({ mode: "on" });
  expect(await gateMode(env.DB, "room_ai", now + 5_000, 5_000)).toMatchObject({ mode: "off" });
  expect(await everyoneHas(env.DB, "room_ai", ["m"], 0)).toBe(false);
});

it("代理層依 room_ai 開關與原開房者擋 start／ask（含 /rooms/:code 代理與大小寫重複 roomId 拒絕），放行 state／stop／spending／ask/stop", async () => {
  const [hostIn, hostOut, friend] = [await makeMember(5401), await makeMember(5402), await makeMember(5403)];
  identities({ "tok-friend": 5403 });
  const ROOM_IN = "a".repeat(64);
  const ROOM_OUT = "b".repeat(64);
  const ROOM_GONE = "c".repeat(64);
  const CODE = "RM23AAAA22";
  const now = Date.now();

  await env.DB.batch([
    env.DB.prepare("INSERT INTO room_card_snapshots (snapshot_hash, r2_key, byte_size, created_at, last_referenced_at) VALUES ('snap_g', 'k_g', 10, ?, ?)").bind(now, now),
    env.DB.prepare("INSERT INTO room_card_versions (room_id, card_id, provider, source_role_id, pinned_role_id, is_unlisted, version_token, snapshot_hash, extensions_json, created_at, expires_at, ended_at) VALUES (?, 100007, 'arkolink', 'src', 'rev-1', 0, 'v1', 'snap_g', '[]', ?, ?, NULL)")
      .bind(ROOM_OUT, now, now + 3_600_000),
    env.DB.prepare("INSERT INTO cards (id, source_role_id, author_num_id, names, summaries, registered_at, last_synced_at, status, provider) VALUES (100007, 'src', 5402, '{\"zh-Hant\":\"測試卡\"}', '{}', ?, ?, 'approved', 'arkolink')").bind(now, now),
  ]);
  setRoomMembershipGateway({
    membership: async (_e, code, accountKey) => code === CODE && accountKey === friend
      ? { roomId: ROOM_OUT, memberId: "m_friend", version: "v1", from: null }
      : null,
    withdraw: async () => true,
  });

  const hostLookupCalls: string[] = [];
  const fakeRooms = {
    idFromName: (name: string) => ({ toString: () => name }),
    idFromString: (id: string) => ({ toString: () => id }),
    get: (id: { toString(): string }) => ({
      aiHostKey: async () => {
        const key = id.toString();
        hostLookupCalls.push(key);
        if (key === ROOM_IN) return hostIn;
        if (key === ROOM_OUT) return hostOut;
        return null;
      },
    }),
  };
  const snapshotJson = JSON.stringify({
    schema: 2,
    roleDetail: { roleId: "rev-1", roleName: "測試卡", roomFunding: { modes: ["host"] } },
    authorAsset: {},
    workshopOpenings: [],
    workshopDlc: { items: [] },
    extensions: [],
  });
  const snapshotBucket = {
    get: async () => ({
      text: async () => snapshotJson,
      json: async () => JSON.parse(snapshotJson),
    }),
  };
  const proxyEnv = {
    ...env,
    ARKOLINK_API_BASE: "https://api.arkolink.com",
    ARKOLINK_OPEN_API_PERCENT: "100",
    ARKOLINK_EDGE_SECRET: "test-edge-secret",
    HOSTING_SERVICE_KEY: "test-hosting-key",
    ROOMS: fakeRooms,
    ROOM_SNAPSHOTS: snapshotBucket,
  } as unknown as Env;

  const upstreamSeen: Array<{ path: string; method: string; body: string }> = [];
  const origFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url);
    if (url.pathname === "/open/v1/hosting/work-access/batch") {
      const body = (await req.json()) as { items: { sourceRoleId: string; workId?: string; targetRoleId?: string }[] };
      return Response.json({
        items: body.items.map((item) => ({
          sourceRoleId: item.sourceRoleId,
          workId: item.workId ?? "",
          managed: true,
          access: "public",
          epoch: 1,
          restriction: "none",
          sourceLive: true,
          shareRoleId: "rev-1",
          approvedRoleId: "rev-1",
          targetRoleId: item.targetRoleId || item.sourceRoleId,
          targetReadable: true,
          listed: true,
        })),
      });
    }
    if (url.pathname.startsWith("/open/v1/room-funding/") || url.pathname.startsWith("/open/v1/room-ai/")) {
      upstreamSeen.push({ path: url.pathname, method: req.method, body: req.method === "GET" ? "" : await req.text() });
      return Response.json({ ok: true });
    }
    return origFetch(input, init);
  });

  const callProxyRaw = (path: string, method: "GET" | "POST", rawBody?: string, token?: string) =>
    proxyApi(new Request(`https://sukisuki.chat/arkolink-api${path}`, {
      method,
      headers: {
        "CF-Connecting-IP": "203.0.113.7",
        ...(rawBody !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? bearer(token) : {}),
      },
      body: rawBody,
    }), proxyEnv);
  const callProxy = (path: string, method: "GET" | "POST", body?: unknown, token?: string) =>
    callProxyRaw(path, method, body !== undefined ? JSON.stringify(body) : undefined, token);

  // 1) off：直接 403 room_funding_unavailable，不查 DO、不轉上游；state／stop／spending／ask/stop 照常放行
  await roomAiGate("off");
  for (const path of ["/open/v1/room-funding/start", "/open/v1/room-ai/ask", `/rooms/${CODE}/open/v1/room-funding/start`, `/rooms/${CODE}/open/v1/room-ai/ask`]) {
    const res = await callProxy(path, "POST", { roomId: ROOM_IN }, "tok-friend");
    const json = await res.json();
    expect([res.status, json], path).toEqual([403, { error: "room_funding_unavailable" }]);
  }
  expect(hostLookupCalls).toEqual([]);
  expect(upstreamSeen).toEqual([]);

  for (const [path, method, body] of [
    ["/open/v1/room-funding/state?roomId=" + ROOM_IN, "GET", undefined],
    ["/open/v1/room-funding/spending?roomId=" + ROOM_IN, "GET", undefined],
    ["/open/v1/room-funding/stop", "POST", { roomId: ROOM_IN, paymentId: "p1" }],
    ["/open/v1/room-ai/ask/stop", "POST", { roomId: ROOM_IN, step: "s1" }],
  ] as const) {
    const res = await callProxy(path, method, body, "tok-friend");
    expect(res.status, path).toBe(200);
  }
  expect(hostLookupCalls).toEqual([]);
  expect(upstreamSeen).toHaveLength(4);

  // 2) group：只在問 DO 一次查原開房者；原開房者在分組內放行（含原樣 body），不在或查不到都擋 403
  upstreamSeen.length = 0;
  await roomAiGate("group", 5401);

  const okStart = await callProxy("/open/v1/room-funding/start", "POST", { roomId: ROOM_IN, mode: "host" });
  expect(okStart.status).toBe(200);
  expect(upstreamSeen.at(-1)).toEqual({ path: "/open/v1/room-funding/start", method: "POST", body: JSON.stringify({ roomId: ROOM_IN, mode: "host" }) });

  const okAsk = await callProxy("/open/v1/room-ai/ask", "POST", { roomId: ROOM_IN, step: "d1" });
  expect(okAsk.status).toBe(200);
  expect(hostLookupCalls).toEqual([ROOM_IN, ROOM_IN]);

  const denyOutDirect = await callProxy("/open/v1/room-funding/start", "POST", { roomId: ROOM_OUT, mode: "host" });
  expect(denyOutDirect.status).toBe(403);
  expect(await denyOutDirect.json()).toEqual({ error: "room_funding_unavailable" });

  // /rooms/<CODE>/open/v1/... 代理路徑同樣受 group 原開房者管制
  const denyOutProxy = await callProxy(`/rooms/${CODE}/open/v1/room-funding/start`, "POST", { roomId: ROOM_OUT, mode: "host" }, "tok-friend");
  expect(denyOutProxy.status).toBe(403);
  expect(await denyOutProxy.json()).toEqual({ error: "room_funding_unavailable" });

  const denyOutAskProxy = await callProxy(`/rooms/${CODE}/open/v1/room-ai/ask`, "POST", { roomId: ROOM_OUT, step: "d1" }, "tok-friend");
  expect(denyOutAskProxy.status).toBe(403);

  // 房間不存在、沒帶 roomId、或頂層出現重複／大小寫變體 roomId（避免繞過 Go 不分大小寫解碼）：一律 fail-closed 403
  expect((await callProxy("/open/v1/room-funding/start", "POST", { roomId: ROOM_GONE })).status).toBe(403);
  expect((await callProxy("/open/v1/room-funding/start", "POST", {})).status).toBe(403);
  for (const tricky of [
    `{"roomId":"${ROOM_IN}","roomID":"${ROOM_OUT}"}`,
    `{"roomId":"${ROOM_IN}","roomId":"${ROOM_OUT}"}`,
    `{"roomID":"${ROOM_IN}"}`,
    `{"roomId":"${ROOM_IN}","room\\u0049d":"${ROOM_OUT}"}`,
  ]) {
    const res = await callProxyRaw("/open/v1/room-funding/start", "POST", tricky);
    expect(res.status, tricky).toBe(403);
    expect(await res.json(), tricky).toEqual({ error: "room_funding_unavailable" });
  }
  // 巢狀物件裡的同名鍵不誤殺，只有頂層必須唯一且精確拼寫
  const okNested = await callProxy("/open/v1/room-ai/ask", "POST", { roomId: ROOM_IN, vars: { roomID: "nested" } });
  expect(okNested.status).toBe(200);

  // group 下非分組房的 stop 仍放行
  expect((await callProxy("/open/v1/room-funding/stop", "POST", { roomId: ROOM_OUT, paymentId: "p2" })).status).toBe(200);

  // 3) on：不查 DO，直接轉上游
  hostLookupCalls.length = 0;
  upstreamSeen.length = 0;
  await roomAiGate("on");
  expect((await callProxy("/open/v1/room-funding/start", "POST", { roomId: ROOM_OUT, mode: "host" })).status).toBe(200);
  expect((await callProxy("/open/v1/room-ai/ask", "POST", { roomId: ROOM_OUT, step: "d2" })).status).toBe(200);
  expect(hostLookupCalls).toEqual([]);
  expect(upstreamSeen).toHaveLength(2);
});
