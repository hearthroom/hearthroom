// @vitest-environment happy-dom
import { effectScope, nextTick, shallowRef } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRoomFunding, type FundingEvent, type FundingState, type RoomFundingLink } from "../src/lib/room-funding";

const limits = { shared: { totalLimit: 240, perCallLimit: 18 } };
const at = (revision: number, over: Partial<FundingState> = {}): FundingState => ({ revision, available: true, ai: { status: "needs_payer" }, segment: null, mine: null, ...over });
const paying = (revision: number, isSelf = false, segmentId = "s1"): FundingState => at(revision, {
  ai: { status: "ready" }, segment: { segmentId, mode: "host", status: "active", payers: [{ memberId: "yu", isSelf }] },
  mine: isSelf ? { segmentId, status: "active", limits, spent: null, latestEndAt: null, confirm: null, result: null } : null,
});
const settled = (revision: number): FundingState => at(revision, { mine: { segmentId: "s1", status: "settled", limits, spent: 214, latestEndAt: null, confirm: null, result: { charged: 214, returned: 26, expired: 0, refunded: 0 } } });

let reply: () => { status?: number; body: unknown };
let asked: string[], told: FundingEvent[], reopen: ReturnType<typeof vi.fn>, scope: ReturnType<typeof effectScope>;
const link = shallowRef<RoomFundingLink | null>(null);
beforeEach(() => {
  vi.useFakeTimers(); asked = []; told = []; reopen = vi.fn(async () => {});
  link.value = { roomId: "r1", previousRoomId: null, revision: 1 };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { asked.push(String(url)); const { status = 200, body } = reply(); return new Response(JSON.stringify(body), { status }); }));
});
afterEach(() => { scope.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const settle = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); await nextTick(); };
const start = async () => {
  scope = effectScope();
  const funding = scope.run(() => useRoomFunding({ link: () => link.value, token: async () => "tok", reopen: reopen as () => Promise<void>, told: (e) => told.push(e) }))!;
  await settle();
  return funding;
};
const changed = async (next: FundingState) => { reply = () => ({ body: next }); link.value = { ...link.value!, revision: next.revision }; await settle(); };

it("房間說變了就重讀；晚回來的舊資料丟掉", async () => {
  reply = () => ({ body: at(5) });
  const { state } = await start();
  expect(asked).toEqual([expect.stringMatching(/\/open\/v1\/room-funding\/state\?roomId=r1$/)]);
  await changed(paying(6));
  await changed(at(4));
  expect(state.value!.revision).toBe(6);
});

it("只說親眼看到的變化：進房時已經有人付款不再說一次，之後換人付才說", async () => {
  reply = () => ({ body: paying(1) });
  const { dropped } = await start();
  expect([told, dropped.value]).toEqual([[], false]);
  await changed(at(2, { ai: { status: "settling" } }));
  expect(dropped.value).toBe(true);
  await changed(paying(3, false, "s2"));
  expect(told).toEqual([{ kind: "started", payer: { memberId: "yu", isSelf: false }, mine: null }]);
  expect(dropped.value).toBe(false);
});

it("從來沒有人付過的房間不催人付款", async () => {
  reply = () => ({ body: at(1) });
  const { dropped } = await start();
  await changed(at(2));
  expect(dropped.value).toBe(false);
});

it("自己付的那一段結清後說一次結果；重新整理後不再說", async () => {
  reply = () => ({ body: at(1) });
  await start();
  await changed(paying(2, true)); await changed(settled(3)); await changed(settled(4));
  expect(told.map((e) => e.kind)).toEqual(["started", "ended"]);
  scope.stop(); told = [];
  await start();
  expect(told).toEqual([]);
});

it("計費伺服器還不認得這間房：補開局只請一次，每秒重問，五次後不出現", async () => {
  reply = () => ({ status: 409, body: { error: "room_funding_not_ready" } });
  const { state } = await start();
  await settle(20_000);
  expect([asked.length, reopen.mock.calls.length, state.value]).toEqual([6, 1, null]);
});

it("卡片不支援或沒開放：不出現也不重問；暫時連不上時留著手上的，稍後再問", async () => {
  reply = () => ({ body: paying(1) });
  const { state } = await start();
  reply = () => ({ status: 503, body: { error: "temporarily_unavailable" } });
  link.value = { ...link.value!, revision: 2 }; await settle();
  expect(state.value!.revision).toBe(1);
  reply = () => ({ body: paying(2) });
  await settle(3_000);
  expect(state.value!.revision).toBe(2);
  reply = () => ({ status: 422, body: { error: "room_funding_unsupported" } });
  link.value = { ...link.value!, revision: 3 }; await settle();
  const before = asked.length;
  await settle(60_000);
  expect([state.value, asked.length]).toEqual([null, before]);
});

it("換到另一間房：上一間的付款不留在畫面上", async () => {
  reply = () => ({ body: paying(9) });
  const { state } = await start();
  reply = () => ({ body: at(1) });
  link.value = { roomId: "r2", previousRoomId: "r1", revision: 1 }; await settle();
  expect(state.value!.revision).toBe(1);
  link.value = null; await settle();
  expect(state.value).toBeNull();
});

it("自己付款的房間結束後，等結清了說完花費才收起", async () => {
  reply = () => ({ body: paying(1, true) });
  const { state } = await start();
  const closing = { ...paying(2, true), segment: null }; closing.mine = { ...closing.mine!, status: "closing" };
  reply = () => ({ body: closing });
  link.value = null; await settle();
  expect([told, state.value?.mine?.status]).toEqual([[], "closing"]);
  reply = () => ({ body: settled(3) });
  await settle(3_000);
  expect(told).toEqual([{ kind: "ended", roomId: "r1", segmentId: "s1", result: settled(3).mine!.result }]);
  expect(state.value).toBeNull();
  const before = asked.length;
  await settle(60_000);
  expect(asked.length).toBe(before);
});
