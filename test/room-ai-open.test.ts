import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkBody } from "../shared/harbor-signature";
import { openRoomAi } from "../src/room-ai-open";
import type { Env } from "../src/types";
import { makeMember, resetDb, restoreUpstream, roomAiGate } from "./helpers";

const ROOM = "f".repeat(64);
const extension = { workshopId: "w1", releaseId: "r1", version: 1, name: "n", rating: "G", kinds: ["rules"], contentHash: "h" };
const roster = { roomId: ROOM, revision: 1, leaderTerm: 1, ended: false, members: [{ memberId: "m_1", accountNumId: 51001, status: "offline" }] };
const originalFetch = globalThis.fetch;
let sent: Array<{ url: string; raw: string; signature: string | null }> = [];
let reply = () => Response.json({ revision: 1, ai: { status: "needs_payer" }, funding: null });
let steps: string[] = [];
const room = { aiRoster: async () => { steps.push("roster"); return { host: 51001, roster }; }, aiOpened: async (body: Record<string, unknown>) => { steps.push(`opened ${(body.ai as { status: string }).status}`); return true; } };
const roomWithHost = (hostKey: string | null) => ({ ...room, aiHostKey: async () => { steps.push("hostKey"); return hostKey; } });
const configured = (more: Partial<Env> = {}) => ({ ...env, ROOM_BILLING_URL: "https://billing.test/open/v1/hosting/rooms", ROOM_BILLING_SECRET: "site-key", ...more }) as unknown as Env;
const snapshot = (roomFunding?: unknown, roomSupported?: boolean) => ({ get: async () => ({ json: async () => ({ schema: 2, roleDetail: { roomFunding, ...(roomSupported !== undefined ? { roomSupported } : {}) }, authorAsset: {} }) }) }) as never;

beforeEach(async () => {
  await resetDb();
  await roomAiGate("on");
  sent = []; steps = []; reply = () => Response.json({ revision: 1, ai: { status: "needs_payer" }, funding: null });
  globalThis.fetch = (async (url: string, init: RequestInit) => { sent.push({ url: String(url), raw: init.body as string, signature: new Headers(init.headers).get("Harbor-Signature") }); return reply(); }) as typeof fetch;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO room_card_snapshots (snapshot_hash, r2_key, byte_size, created_at, last_referenced_at) VALUES ('s', 'k', 1, 1, 1)"),
    env.DB.prepare("INSERT INTO room_card_versions (room_id, card_id, provider, source_role_id, pinned_role_id, is_unlisted, version_token, snapshot_hash, extensions_json, created_at, expires_at, ended_at) VALUES (?, 7, 'arkolink', 'src', 'rev-1', 0, 'v', 's', ?, 1, ?, NULL)").bind(ROOM, JSON.stringify([extension]), Date.now() + 3_600_000),
  ]);
});
afterEach(() => { globalThis.fetch = originalFetch; restoreUpstream(); });
const listed = () => env.DB.prepare("INSERT INTO hosting_versions(version_id, work_id, member_id, operation_id, source_role_id, provider, hosted_revision_id, card_id, public_role, state, created_at) VALUES ('ver', 'work-1', 'x', 'op', 'src', 'arkolink', 'rev-1', 7, '{}', 'approved', 1)").run();

it("過審的卡：送鎖住的那一版、房主、擴充與名單，簽主站自己的章；開成就告訴房間", async () => {
  await listed();
  expect(await openRoomAi(configured(), ROOM, room, "zh-Hant", true)).toBe(true);
  expect(sent.map((s) => s.url)).toEqual(["https://billing.test/open/v1/hosting/rooms/open"]);
  expect(JSON.parse(sent[0].raw)).toEqual({ action: "open", ...roster, workId: "work-1", versionId: "rev-1", language: "zh-Hant", host: 51001, extensions: [extension] });
  expect(await checkBody("site-key", sent[0].signature, sent[0].raw, Date.now())).toBe(true);
  expect(steps).toEqual(["roster", "opened needs_payer"]);
});

const originalRole = async (access: number) => {
  await env.DB.prepare("UPDATE room_card_versions SET pinned_role_id = source_role_id, is_unlisted = ? WHERE room_id = ?").bind(access, ROOM).run();
};

const saved = (workId: string | null, revisionHash: unknown, supported = true) => ({
  get: async () => ({ json: async () => ({
    schema: 2, workId, sourceRoleId: "src", pinnedRoleId: "src", authorAsset: {},
    roleDetail: { revisionHash, roomSupported: supported },
  }) }),
}) as never;

it.each([1, 2, 0])("連結卡、作者測試房及舊公開原卡（模式 %i）用建房快照，不讀作者後來修改的版本", async (mode) => {
  await originalRole(mode);
  const options = configured({ ROOM_SNAPSHOTS: saved("frozen-work", "hash-v1") });
  for (const declared of [true, undefined]) {
    expect(await openRoomAi(options, ROOM, room, "en", declared)).toBe(true);
  }
  expect(sent).toHaveLength(2);
  for (const req of sent) {
    expect(JSON.parse(req.raw)).toEqual({ action: "open", ...roster, workId: "frozen-work", versionId: "src", expectedRevisionHash: "hash-v1", language: "en", host: 51001, extensions: [extension] });
    expect(await checkBody("site-key", req.signature, req.raw, Date.now())).toBe(true);
  }
});

it("舊卡無作品編號照送原卡與快照雜湊，計費拒絕不得啟用或降級重試", async () => {
  await originalRole(1);
  reply = () => Response.json({ error: "room_report_conflict" }, { status: 409 });
  expect(await openRoomAi(configured({ ROOM_SNAPSHOTS: saved(null, "h1") }), ROOM, room, "en", true)).toBe(false);
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0].raw)).toEqual({ action: "open", ...roster, versionId: "src", expectedRevisionHash: "h1", language: "en", host: 51001, extensions: [extension] });
  expect(steps).toEqual(["roster"]);
});

it("原卡沒有快照雜湊、未宣告或原房主不在測試組時不送開局", async () => {
  await originalRole(2);
  for (const hash of [null, "", "   ", 1]) {
    expect(await openRoomAi(configured({ ROOM_SNAPSHOTS: saved("w", hash) }), ROOM, room, "en", true)).toBe(false);
  }
  expect(await openRoomAi(configured({ ROOM_SNAPSHOTS: saved("w", "h", false) }), ROOM, room, "en")).toBe(false);
  const outsider = await makeMember(5503);
  await roomAiGate("group", 5501);
  expect(await openRoomAi(configured({ ROOM_SNAPSHOTS: saved("w", "h") }), ROOM, roomWithHost(outsider), "en", true)).toBe(false);
  expect([sent, steps]).toEqual([[], ["hostKey"]]);
});

it("沒設定、沒宣告、還不支援的版本：都不叫計費伺服器，也不動名單的版次", async () => {
  expect(await openRoomAi(configured(), ROOM, room, "en", true)).toBe(false);
  await listed();
  expect(await openRoomAi(configured({ ROOM_BILLING_SECRET: undefined }), ROOM, room, "en", true)).toBe(false);
  expect(await openRoomAi(configured(), ROOM, room, "en", false)).toBe(false);
  expect(await openRoomAi(configured({ ROOM_SNAPSHOTS: snapshot() }), ROOM, room, "en")).toBe(false);
  expect(await openRoomAi(configured({ ROOM_SNAPSHOTS: snapshot({ modes: ["unknown"] }) }), ROOM, room, "en")).toBe(false);
  expect(await openRoomAi(configured(), "e".repeat(64), room, "en", true)).toBe(false);
  expect([sent, steps]).toEqual([[], []]);
});

it.each([["host"], ["split"], ["host", "split"]].map(modes => ({ modes })))("補開共同 AI 以房內鎖定的 $modes 宣告為準", async ({ modes }) => {
  await listed();
  const e = configured({ ROOM_SNAPSHOTS: snapshot({ modes }) });
  expect(await openRoomAi(e, ROOM, room, "en")).toBe(true);
  expect(steps).toEqual(["roster", "opened needs_payer"]);
  expect(sent).toHaveLength(1);
});

it("純本人提問也能補開，總開關關閉時不接觸計費", async () => {
  await listed();
  const e = configured({ ROOM_SNAPSHOTS: snapshot(undefined, true) });
  await roomAiGate("off");
  expect(await openRoomAi(e, ROOM, room, "en")).toBe(false);
  expect([sent, steps]).toEqual([[], []]);
  await roomAiGate("on");
  for (const personal of [[], [""], "advisor", [false], ["advisor"]]) {
    expect(await openRoomAi(configured({ ROOM_SNAPSHOTS: snapshot({ personal }) }), ROOM, room, "en")).toBe(false);
  }
  reply = () => Response.json({ revision: 1, ai: { status: "off" }, funding: null });
  expect(await openRoomAi(e, ROOM, room, "en")).toBe(true);
  expect(steps).toEqual(["roster", "opened off"]);
});

it("補開：從鎖住的快照看有沒有宣告；計費伺服器拒絕或連不到都只是沒開成", async () => {
  await listed();
  const again = configured({ ROOM_SNAPSHOTS: snapshot({ modes: ["host"] }) });
  for (const bad of [() => new Response("{}", { status: 422 }), () => new Response(null, { status: 503 }), () => { throw new TypeError("offline"); }]) { reply = bad; expect(await openRoomAi(again, ROOM, room, "en")).toBe(false); }
  expect(steps).toEqual(["roster", "roster", "roster"]);
  reply = () => Response.json({ revision: 1, ai: { status: "ready" }, funding: null });
  expect(await openRoomAi(again, ROOM, room, "en")).toBe(true);
});

it("room_ai 關掉或分組未涵蓋原開房者時不開局、也不動名單（不預發 pay 給頁面）；原開房者在分組內即使非分組隊友補開也開得成", async () => {
  await listed();
  const [hostInGroup, outsiderHost] = [await makeMember(5301), await makeMember(5302)];
  const again = configured({ ROOM_SNAPSHOTS: snapshot({ modes: ["host"] }) });

  // off：直接擋，不查 aiHostKey、不叫 aiRoster、不打計費
  await roomAiGate("off");
  expect(await openRoomAi(again, ROOM, roomWithHost(hostInGroup), "zh-Hant", true)).toBe(false);
  expect([sent, steps]).toEqual([[], []]);

  // group：原開房者不在名單內 → 只問 aiHostKey、絕不叫 aiRoster 或計費
  await roomAiGate("group", 5301);
  expect(await openRoomAi(again, ROOM, roomWithHost(outsiderHost), "zh-Hant", true)).toBe(false);
  expect([sent, steps]).toEqual([[], ["hostKey"]]);

  // group：原開房者紀錄不存在（null）→ 直接擋
  steps = [];
  expect(await openRoomAi(again, ROOM, roomWithHost(null), "zh-Hant", true)).toBe(false);
  expect([sent, steps]).toEqual([[], ["hostKey"]]);

  // group：原開房者在名單內 → 補開（即使不看呼叫者身分）照常開局成功
  steps = [];
  expect(await openRoomAi(again, ROOM, roomWithHost(hostInGroup), "zh-Hant")).toBe(true);
  expect(sent).toHaveLength(1);
  expect(steps).toEqual(["hostKey", "roster", "opened needs_payer"]);
});
