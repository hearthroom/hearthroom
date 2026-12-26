// @vitest-environment happy-dom
import { effectScope, nextTick, shallowRef } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FundingError, stopFunding, useRoomFunding, type FundingEvent, type FundingState, type RoomFundingLink } from "../src/lib/room-funding";

type Mine = NonNullable<FundingState["mine"]>;
const at = (revision: number, over: Partial<FundingState> = {}): FundingState => ({ revision, available: true, ai: { status: "needs_payer" }, funding: null, mine: null, ...over });
const own = (over: Partial<Mine> = {}): Mine => ({ paymentId: "p1", status: "active", pauseReason: null, endReason: null, creditLimit: null, spent: null, latestEndAt: null, ...over });
const paying = (revision: number, isSelf = false, memberId = isSelf ? "me" : "yu"): FundingState => at(revision, {
  ai: { status: "ready" }, funding: { mode: "host", payers: [{ memberId, isSelf }] }, mine: isSelf ? own() : null,
});
const ended = (revision: number, over: Partial<Mine> = {}): FundingState => at(revision, { mine: own({ status: "ended", endReason: "stopped", spent: 214, ...over }) });

let reply: () => { status?: number; body: unknown };
let asked: string[], told: FundingEvent[], reopen: ReturnType<typeof vi.fn>, scope: ReturnType<typeof effectScope>;
const link = shallowRef<RoomFundingLink | null>(null);
beforeEach(() => {
  vi.useFakeTimers(); asked = []; told = []; reopen = vi.fn(async () => {});
  link.value = { roomId: "r1", revision: 1 };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { asked.push(String(url)); const { status = 200, body } = reply(); return new Response(JSON.stringify(body), { status }); }));
});
afterEach(() => { scope.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const settle = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); await nextTick(); };
const start = async (personal = vi.fn()) => {
  scope = effectScope();
  const funding = scope.run(() => useRoomFunding({ personal, link: () => link.value, token: async () => "tok", reopen: reopen as () => Promise<void>, told: (e) => told.push(e) }))!;
  await settle();
  return funding;
};
const changed = async (next: FundingState) => { reply = () => ({ body: next }); link.value = { ...link.value!, revision: next.revision }; await settle(); };

it("請客未開也只用登入者的 personal，重讀同一版可收回且不沿用遲到結果", async () => {
  const personal = vi.fn();
  reply = () => ({ body: at(3, { available: false, ai: { status: "off" }, personal: ["advisor"] }) });
  await start(personal);
  expect(personal).toHaveBeenLastCalledWith(link.value, ["advisor"]);
  await changed(at(3, { personal: [] }));
  expect(personal).toHaveBeenLastCalledWith(link.value, []);
  await changed(at(2, { personal: ["old"] }));
  expect(personal).not.toHaveBeenCalledWith(expect.anything(), ["old"]);
  await changed(at(4));
  expect(personal).toHaveBeenLastCalledWith(link.value, []);
});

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
  await changed(at(2));
  expect(dropped.value).toBe(true);
  await changed(paying(3, false, "chen"));
  expect(told).toEqual([{ kind: "started", payer: { memberId: "chen", isSelf: false } }]);
  expect(dropped.value).toBe(false);
});

it("換上限是同一個人接著付，不再說一次開始，也不說停了", async () => {
  reply = () => ({ body: paying(1, true) });
  await start();
  await changed({ ...paying(2, true), mine: own({ paymentId: "p2", creditLimit: 300 }) });
  expect(told).toEqual([]);
});

it("從來沒有人付過的房間不催人付款", async () => {
  reply = () => ({ body: at(1) });
  const { dropped } = await start();
  await changed(at(2));
  expect(dropped.value).toBe(false);
});

it("自己停下來後說一次用了多少；重新整理後不再說", async () => {
  reply = () => ({ body: at(1) });
  const { dropped } = await start();
  await changed(paying(2, true)); await changed(ended(3)); await changed(ended(4));
  expect(told).toEqual([{ kind: "started", payer: { memberId: "me", isSelf: true } }, { kind: "ended", roomId: "r1", reason: "stopped", spent: 214 }]);
  // 自己按停的不用再請他付
  expect(dropped.value).toBe(false);
  scope.stop(); told = [];
  await start();
  expect(told).toEqual([]);
});

it("停的時候還有一則在寫：寫完的新數字標成更新，不是又停了一次", async () => {
  reply = () => ({ body: paying(1, true) });
  await start();
  await changed(ended(2)); await changed(ended(3, { spent: 230 })); await changed(ended(4, { spent: 230 }));
  expect(told).toEqual([{ kind: "ended", roomId: "r1", reason: "stopped", spent: 214 }, { kind: "recounted", spent: 230 }]);
});

it("有隱藏行動的卡：停的時候只說停了，房間結束後才說用了多少", async () => {
  reply = () => ({ body: paying(1, true) });
  await start();
  await changed(ended(2, { spent: null }));
  expect(told).toEqual([{ kind: "ended", roomId: "r1", reason: "stopped", spent: null }]);
  reply = () => ({ body: { ...ended(3), available: false, ai: { status: "off" } } });
  link.value = null; await settle();
  expect(told[1]).toEqual({ kind: "ended", roomId: "r1", reason: "stopped", spent: 214 });
});

it("滿 6 小時停下來，支付的人自己也會被請一次", async () => {
  reply = () => ({ body: paying(1, true) });
  const { dropped } = await start();
  await changed(ended(2, { endReason: "time_limit" }));
  expect(dropped.value).toBe(true);
});

it("看不懂的支付方式當作不支援，畫面不出現", async () => {
  reply = () => ({ body: { ...paying(1), funding: { mode: "split", payers: [] } } });
  const { state } = await start();
  expect(state.value).toBeNull();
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
  link.value = { roomId: "r2", revision: 1 }; await settle();
  expect(state.value!.revision).toBe(1);
  link.value = null; await settle();
  expect(state.value).toBeNull();
});

it("自己付的房間結束後，等到說完用了多少才收起", async () => {
  reply = () => ({ body: paying(1, true) });
  const { state } = await start();
  link.value = null; await settle();
  expect([told, state.value?.mine?.status]).toEqual([[], "active"]);
  reply = () => ({ body: { ...ended(3, { endReason: "room_ended" }), available: false, ai: { status: "off" } } });
  await settle(3_000);
  expect(told).toEqual([{ kind: "ended", roomId: "r1", reason: "room_ended", spent: 214 }]);
  expect(state.value).toBeNull();
  const before = asked.length;
  await settle(60_000);
  expect(asked.length).toBe(before);
});

it("自己先離開、花費還不能說：不在背後一直問", async () => {
  reply = () => ({ body: paying(1, true) });
  await start();
  reply = () => ({ body: { ...ended(2, { endReason: "left", spent: null }), available: false, ai: { status: "off" } } });
  link.value = null; await settle();
  const before = asked.length;
  await settle(60_000);
  expect(asked.length).toBe(before);
});

it("停止支付連不上或 503 時以相同 roomId 與 paymentId 補送一次並成功；兩次都失敗就丟錯；4xx 不補送", async () => {
  const sent: Array<{ url: string; body: string }> = [];
  const nextReply: Array<() => Promise<Response>> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: String(init?.body ?? "") });
    return nextReply.shift()!();
  }));
  const done = ended(3);

  // 1. 網路失敗後補送一次成功（送出完全相同的 roomId 與 paymentId）
  nextReply.push(
    () => Promise.reject(new TypeError("offline")),
    async () => new Response(JSON.stringify(done), { status: 200 }),
  );
  expect(await stopFunding("tok", { roomId: "r1", paymentId: "p1" })).toEqual(done);
  expect(sent).toHaveLength(2);
  expect(sent.map((s) => JSON.parse(s.body))).toEqual([
    { roomId: "r1", paymentId: "p1" },
    { roomId: "r1", paymentId: "p1" },
  ]);

  // 2. 503（可能第一次已停掉但回應遺失）補送同 paymentId 一次成功
  sent.length = 0;
  nextReply.push(
    async () => new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }),
    async () => new Response(JSON.stringify(done), { status: 200 }),
  );
  expect(await stopFunding("tok", { roomId: "r1", paymentId: "p1" })).toEqual(done);
  expect(sent).toHaveLength(2);
  expect(sent.map((s) => JSON.parse(s.body))).toEqual([
    { roomId: "r1", paymentId: "p1" },
    { roomId: "r1", paymentId: "p1" },
  ]);

  // 3. 連兩次 503 只補送一次就丟錯
  sent.length = 0;
  nextReply.push(
    async () => new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }),
    async () => new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }),
  );
  await expect(stopFunding("tok", { roomId: "r1", paymentId: "p1" })).rejects.toMatchObject({ code: "temporarily_unavailable", status: 503 });
  expect(sent).toHaveLength(2);

  // 4. 4xx 不補送
  sent.length = 0;
  nextReply.push(
    async () => new Response(JSON.stringify({ error: "room_funding_unavailable" }), { status: 404 }),
  );
  await expect(stopFunding("tok", { roomId: "r1", paymentId: "p1" })).rejects.toBeInstanceOf(FundingError);
  expect(sent).toHaveLength(1);
});
