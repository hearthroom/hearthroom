/**
 * 遊玩頁接聯機房間（lib/play-room）：真的 communityRequest、假的 fetch 與假的連線。
 * 連線本身在 moonstage 的 room.spec.ts 測；這裡只看主站要什麼、網址記哪一間、面板看到什麼。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayRoom, fetchRoomCard, roomCodeOf, type LoadedPage, type PlayRoomPage, type RoomFrame, type RoomRequest, type RoomSink, type RoomSocketDeps, type Readdress } from "../src/lib/play-room";

import { setPlayModScope } from "../src/lib/play-mod-window";

const CODE = "K7WM2QHX4T", NEXT = "ABCDEFGHJK";
type Reply = { status?: number; body: unknown };
let replies: Record<string, Reply> = {};
let asked: Array<{ path: string; body: any }> = [];
beforeEach(() => {
  asked = [];
  replies = { "/rooms": { body: pass(CODE, "v1") }, [`/rooms/${CODE}/enter`]: { body: pass(CODE, "v1") }, [`/rooms/${NEXT}/enter`]: { body: pass(NEXT, "v1") } };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input).replace(/^.*?\/v1/, "");
    asked.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const { status = 200, body } = replies[path] ?? { status: 404, body: { error: "not_found" } };
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

function pass(code: string, version: string) { return { code, url: `wss://rooms.test/r/${code}`, ticket: "t", page: 1, version, card: "7" }; }
const info = (code: string) => ({ code, self: "a", host: "a", locked: false, presence: "everyone", leadPaused: false, closingAt: null });
const sync = (code: string): RoomFrame => ({ t: "sync", now: Date.now() + 5_000, info: info(code), members: [], lead: { id: "a" } }) as unknown as RoomFrame;

/** 跟真的一樣的順序：先要入場券，再離開原本那間（舊的收到結束），才接上新的。 */
function rig(over: Partial<PlayRoomPage> = {}, loaded: LoadedPage = { workshopHash: "h", assetVersion: 3 }, gate: boolean | null = true, readdress?: Readdress, ai = true) {
  let deps!: RoomSocketDeps;
  let now: RoomSink | null = null;
  const dial = vi.fn(async () => {});
  const socket = { hidden: vi.fn(), stop: vi.fn(), ask: vi.fn(async () => {}), post: vi.fn(), close: vi.fn(), stalled: vi.fn() };
  const page = { roleId: "role", number: "7", cardName: "狼人殺", room: null, token: async () => "tok", link: (code: string) => `https://site.test/r/${code}`, mark: vi.fn(() => async () => {}), load: vi.fn(), ...over };
  const panels = { open: vi.fn(() => true), showRestricted: vi.fn(), showWithdrawn: vi.fn(), asked: vi.fn() };
  const room = createPlayRoom({ open: () => gate, decided: async () => gate === true, ai: () => ai });
  room.enterPage(page);
  room.setPanels(panels);
  const port = room.connect((given) => { deps = given; return { ...socket, pending: deps.pending, link: deps.link, panel: deps.panel, next: (options) => deps.next(CODE, options),
    async open(request, sink, admitted) { await deps.enter(request); await admitted(); now = sink; await dial(); sink.connection("online"); } }; }, "role", () => loaded, readdress);
  const seen: unknown[] = [];
  const sink = { personal: () => seen.push("personal"), frame: (f: RoomFrame) => { seen.push(f.t); }, connection: (c: string) => { seen.push(c); } };
  const open = (request: RoomRequest, admitted = async () => {}) => port!.open(request, sink, admitted);
  return { room, port, page, panels, socket, dial, seen, open, enter: (request: RoomRequest, resume?: number) => deps.enter(request, resume), tell: (frame: RoomFrame) => now!.frame(frame), line: (c: "online" | "reconnecting" | "replaced") => now!.connection(c) };
}
const create: RoomRequest = { create: { capacity: 4 } };
const join = (code: string | null): RoomRequest => ({ join: { code, spectator: false } });

describe("本人提問", () => {
  const ROOM = "f".repeat(64);
  const signal = new AbortController().signal;
  const enter = async () => { const r = rig(); await r.open(create); r.tell(sync(CODE)); return r; };

  it("重連從斷線到重新同步都不沿用本人的舊狀態，同支付版次也重新讀", async () => {
    const { room, line, port, panels, tell } = await enter();
    tell({ t: "ai", ai: { status: "ready" } });
    tell({ t: "pay", roomId: ROOM, revision: 1 });
    const link = room.host.state!.funding!;
    room.host.personal!(link, ["advisor"]);
    line("reconnecting"); line("online");
    expect(room.host.state!.funding!.reconnecting).toBe(true);
    tell({ ...sync(CODE), ai: { status: "ready" } } as RoomFrame);
    expect(room.host.state!.funding).not.toBe(link);
    expect(room.host.state!.funding!.reconnecting).toBeFalsy();
    expect(port!.personal!()).toBe(false);
    const waitFunding = vi.fn(async () => true);
    room.setPanels({ ...panels, waitFunding });
    await port!.waitFunding!();
    expect(waitFunding).toHaveBeenCalledOnce();
  });

  it("面板逾時才掛上，舊的支付與提問不再執行", async () => {
    const { room, port, panels, tell } = await enter();
    tell({ t: "ai", ai: { status: "ready" } });
    room.setPanels(null);
    vi.useFakeTimers();
    try {
      const open = port!.panel("payment", null), wait = port!.waitFunding!();
      await vi.advanceTimersByTimeAsync(4500);
      room.setPanels({ ...panels, waitFunding: async () => true });
      expect(await Promise.all([open, wait])).toEqual([false, false]);
      expect(panels.open).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("拿登入時重連，等本人資格重驗，未受理不能送，已受理仍能續讀", async () => {
    const { room, port, panels, page, tell, line } = await enter();
    tell({ t: "ai", ai: { status: "ready" } });
    tell({ t: "pay", roomId: ROOM, revision: 1 });
    room.host.personal!(room.host.state!.funding!, ["advisor"]);
    const body = { ai: { id: "advisor" }, step: "one" };
    let release!: () => void;
    const waiting = new Promise<boolean>((done) => { release = () => done(true); });
    const waitFunding = vi.fn(() => waiting);
    room.setPanels({ ...panels, waitFunding });
    const token = vi.spyOn(page, "token").mockImplementationOnce(async () => { line("reconnecting"); return "tok"; });
    replies["/room-ai/ask"] = { body: { ok: 1 } };
    const pending = port!.askPost!("/ask", body, signal);
    await Promise.resolve(); await Promise.resolve();
    expect(asked.some(x => x.path === "/room-ai/ask")).toBe(false);
    line("online"); tell({ ...sync(CODE), ai: { status: "ready" } } as RoomFrame);
    room.host.personal!(room.host.state!.funding!, []);
    release();
    expect((await pending).status).toBe(404);
    expect(waitFunding).toHaveBeenCalledOnce();
    expect((await port!.askPost!("/ask", body, signal, true)).ok).toBe(true);
    expect(asked.filter(x => x.path === "/room-ai/ask")).toHaveLength(1);
    token.mockRestore();
  });

  it("只採自己當前房間的 personal，關掉、重開、404 及離開都不沿用舊資格", async () => {
    const { port, tell, seen, room: { host } } = await enter();
    const off = { status: "off", siteOpen: true as const };
    tell({ t: "ai", ai: off });
    tell({ t: "pay", roomId: ROOM, revision: 2 });
    const initial = host.state!.funding!;
    host.personal!(initial, ["advisor"]);
    expect(port!.personal!("advisor")).toBe(true);
    expect(port!.personal!("other")).toBe(false);
    expect(seen.at(-1)).toBe("personal");
    tell({ t: "ai", ai: { status: "off" } });
    expect(port!.personal!()).toBe(false);
    tell({ t: "ai", ai: off });
    expect(host.state!.funding).not.toBe(initial);
    host.personal!(initial, ["advisor"]);
    expect(port!.personal!()).toBe(false);
    const next = host.state!.funding!;
    host.personal!(next, ["advisor"]);
    replies["/room-ai/ask"] = { status: 404, body: { error: "room_funding_unavailable" } };
    const res = await port!.askPost!("/ask", { context: "advisor" }, signal);
    expect(await res.json()).toEqual({ error: "room_funding_unavailable" });
    expect(port!.personal!()).toBe(false);
    expect(host.state!.funding).not.toBe(next);
    const last = host.state!.funding!;
    host.personal!(last, ["advisor"]);
    expect(port!.personal!()).toBe(true);
    tell({ t: "end", reason: "left" });
    host.personal!(last, ["advisor"]);
    expect(port!.personal!()).toBe(false);
  });

  it("補上房間編號與登入送到計費伺服器，回應原樣交回；房間編號不經過卡片", async () => {
    const { port, tell, seen } = await enter();
    tell({ t: "pay", roomId: ROOM, revision: 1 });
    replies["/room-ai/ask"] = { body: { ok: 1 } };
    const res = await port!.askPost!("/ask", { step: "d1", roomId: "別間" }, signal);
    expect(await res.json()).toEqual({ ok: 1 });
    expect(asked.at(-1)).toEqual({ path: "/room-ai/ask", body: { step: "d1", roomId: ROOM } });
    expect(seen).not.toContain("pay");
  });

  it("還沒開局：請主站補開局再試，開好了就送出去；一直沒開好回不能用", async () => {
    vi.useFakeTimers();
    try {
      const { port, tell } = await enter();
      replies[`/rooms/${CODE}/ai`] = { body: { ok: true } };
      const sent = port!.askPost!("/ask", { step: "d1" }, signal);
      await vi.advanceTimersByTimeAsync(500);
      expect(asked.at(-1)!.path).toBe(`/rooms/${CODE}/ai`);
      tell({ t: "pay", roomId: ROOM, revision: 1 });
      replies["/room-ai/ask"] = { status: 409, body: { error: "room_funding_not_ready" } };
      await vi.advanceTimersByTimeAsync(1_000);
      replies["/room-ai/ask"] = { body: { ok: 1 } };
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await sent).ok).toBe(true);
      expect(asked.filter((x) => x.path.endsWith("/ai"))).toHaveLength(1);
      const other = (await enter()).port!.askPost!("/ask", { step: "d1" }, signal);
      await vi.advanceTimersByTimeAsync(10_000);
      expect([(await other).status, await (await other).json()]).toEqual([404, { error: "room_funding_unavailable" }]);
    } finally { vi.useRealTimers(); }
  });

  it("問得怎樣只交給平台面板；停止只送一次，不補開局", async () => {
    const { port, panels } = await enter();
    port!.asked!({ kind: "started" });
    await Promise.resolve();
    expect(panels.asked).toHaveBeenCalledWith({ kind: "started" });
    expect((await port!.askPost!("/ask/stop", { step: "d1" }, signal)).status).toBe(404);
    expect(asked.some((x) => x.path.endsWith("/ai"))).toBe(false);
  });
});

describe("AI 積分", () => {
  it("站方關掉房間裡的 AI 時面板知道；關掉時保留 funding 讓付款人能停止支付；重開後給新物件觸發重讀；非分組好友進分組房也能用房間 AI", async () => {
    const { room: { host }, open, tell } = rig();
    await open(create);
    tell(sync(CODE));
    tell({ t: "pay", roomId: "f".repeat(64), revision: 2 });
    const beforeOff = host.state!.funding;
    expect(host.state?.aiOff).toBe(false);
    tell({ t: "ai", ai: { status: "off", running: [] } } as unknown as RoomFrame);
    expect(host.state?.aiOff).toBe(true);
    // 關掉時維持 funding 不為 null，付款人才能看到「停止支付」
    expect(host.state?.funding).toBe(beforeOff);
    // 重新打開時換一個新的 funding 物件，讓 useRoomFunding 自動重讀 /state
    tell({ t: "ai", ai: { status: "needs_payer", running: [] } } as unknown as RoomFrame);
    expect(host.state?.aiOff).toBe(false);
    expect(host.state?.funding).toEqual(beforeOff);
    expect(host.state?.funding).not.toBe(beforeOff);
    const afterReopen = host.state!.funding;
    // 重連同步收到 off 後再同步恢復，同樣換新物件
    tell({ ...sync(CODE), ai: { status: "off", running: [] } } as unknown as RoomFrame);
    expect(host.state?.aiOff).toBe(true);
    expect(host.state?.funding).toBe(afterReopen);
    tell({ ...sync(CODE), ai: { status: "ready", running: [] } } as unknown as RoomFrame);
    expect(host.state?.aiOff).toBe(false);
    expect(host.state?.funding).toEqual(afterReopen);
    expect(host.state?.funding).not.toBe(afterReopen);

    // 非分組好友（gate.ai() === false）進房前為 false；收到該房 sync.ai 後為 true；離房後回到 false
    const friend = rig({ room: { code: CODE, version: "v1", invited: true } }, undefined, true, undefined, false);
    expect(friend.port!.ai!()).toBe(false);
    await friend.open(join(null));
    friend.tell({ ...sync(CODE), ai: { status: "needs_payer", running: [] } } as unknown as RoomFrame);
    expect(friend.port!.ai!()).toBe(true);
    friend.tell({ t: "end", reason: "ended" });
    expect(friend.port!.ai!()).toBe(false);
  });

  it("支付通知留給平台面板，不往卡片送；重新連上換一個新的物件，換到別間就不留舊的", async () => {
    const { room, open, tell, seen, port } = rig();
    await open(create);
    expect([port!.ai!(), rig(undefined, undefined, true, undefined, false).port!.ai!()]).toEqual([true, false]);
    tell(sync(CODE));
    expect(room.host.state!.funding).toBe(null);
    tell({ t: "pay", roomId: "f".repeat(64), revision: 3 });
    const first = room.host.state!.funding;
    expect(first).toEqual({ roomId: "f".repeat(64), revision: 3 });
    tell(sync(CODE));
    expect(room.host.state!.funding).toBe(first);
    tell({ t: "pay", roomId: "f".repeat(64), revision: 3 });
    expect(room.host.state!.funding).not.toBe(first);
    expect(seen.filter((x) => x === "pay")).toEqual([]);
    tell(sync("KJHGFEDCBA"));
    expect(room.host.state!.funding).toBe(null);
  });

  it("面板請主站補開局：用這間房的邀請碼", async () => {
    const { room, open, tell } = rig();
    await open(create);
    tell(sync(CODE));
    replies[`/rooms/${CODE}/ai`] = { body: { opened: true } };
    asked.length = 0;
    await room.host.openFunding!();
    expect(asked).toEqual([{ path: `/rooms/${CODE}/ai`, body: {} }]);
  });
});

describe("開房", () => {
  it("從當前對話開房帶上舞台的擴充範圍，沒有對話就維持原請求", async () => {
    const id = "12345678-1234-4000-8000-000000000001";
    setPlayModScope(id);
    try {
      await rig().open(create);
      expect(asked[0].body.page).toEqual({ roleId: "role", workshopHash: "h", assetVersion: 3, conversationId: id });
    } finally { setPlayModScope(""); }
  });

  it("按下去就開，不先問；帶這一頁載的內容，成功後只換網址不重載", async () => {
    const { room, open, page, tell, port } = rig();
    await open(create);
    expect(asked).toEqual([{ path: "/rooms", body: { card: "7", options: { capacity: 4 }, page: { roleId: "role", workshopHash: "h", assetVersion: 3 } } }]);
    expect([page.mark.mock.calls, page.load.mock.calls.length]).toEqual([[[CODE]], 0]);
    // 離開後舞台要一頁乾淨的：載入不帶房間的那一頁
    port!.goSolo!();
    expect(page.load.mock.calls).toEqual([[null]]);
    tell(sync(CODE));
    expect(room.host.state).toMatchObject({ code: CODE, url: `https://site.test/r/${CODE}`, cardName: "狼人殺", leadId: "a", hasSaves: false });
    expect(room.host.now() - Date.now()).toBeGreaterThan(4_000);
    expect(room.contentBase()).toMatch(new RegExp(`^https?://.+/rooms/${CODE}$`));
  });

  it("說不準這一頁裝了哪些擴充：整頁載入房間那一版，不往下連", async () => {
    const { open, page, dial } = rig({}, {});
    void open(create);
    await vi.waitFor(() => expect(page.load).toHaveBeenCalledWith(CODE));
    expect(dial).not.toHaveBeenCalled();
  });

  it("被限制開房：面板說到什麼時候，卡片只拿到代碼", async () => {
    replies["/rooms"] = { status: 403, body: { error: "NOT_ALLOWED", until: 123 } };
    const { open, panels } = rig();
    await expect(open(create)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await vi.waitFor(() => expect(panels.showRestricted).toHaveBeenCalledWith(123));
  });

  it("面板載不下來：開房失敗而不是一直等", async () => {
    const { room, open } = rig();
    room.setPanels(null);
    const waiting = open(create);
    waiting.catch(() => {});
    await vi.waitFor(() => expect(room.wanted.value).toBe(true));
    room.panelsFailed();
    await expect(waiting).rejects.toMatchObject({ code: "NETWORK" });
    expect(asked).toEqual([]);
  });
});

describe("進房與換房", () => {
  const inRoom = { room: { code: CODE, version: "v1", invited: true } };

  it("從邀請過來：進得去就接上，之後重新整理算回來", async () => {
    const { port, open, page } = rig(inRoom);
    expect(port!.pending()).toBe("invite");
    await open(join(null));
    expect([port!.pending(), page.mark.mock.calls.length, page.load.mock.calls.length]).toEqual(["rejoin", 0, 0]);
  });

  it("平常的頁面輸入邀請碼加入：內容不是房間那一版，整頁載入", async () => {
    const { open, page } = rig();
    void open(join(CODE));
    await vi.waitFor(() => expect(page.load).toHaveBeenCalledWith(CODE));
  });

  it("平常的頁面開過房、版本一樣，再去卡片指定的別間還是整頁重載；自己開的下一間不用", async () => {
    const { port, open, page, tell } = rig();
    await open(create); tell(sync(CODE));
    replies[`/rooms/${CODE}/next`] = { body: { code: NEXT } };
    await port!.next(null);
    await open(join(NEXT)); tell(sync(NEXT));
    expect(page.load).not.toHaveBeenCalled();
    replies["/rooms/CCCCCCCCCC/enter"] = { body: pass("CCCCCCCCCC") };
    void open(join("CCCCCCCCCC"));
    await vi.waitFor(() => expect(page.load).toHaveBeenCalledWith("CCCCCCCCCC"));
  });

  it("下一間同一版：舊的那間結束不動網址，直接換到新的；版本不同就整頁載入", async () => {
    const { room, open, page, tell } = rig(inRoom);
    await open(join(null)); tell(sync(CODE));
    await open(join(NEXT), async () => { tell({ t: "end", reason: "left" } as RoomFrame); });
    expect(page.mark.mock.calls).toEqual([[NEXT]]);
    tell(sync(NEXT));
    expect(room.host.state).toMatchObject({ code: NEXT });
    replies[`/rooms/${CODE}/enter`] = { body: pass(CODE, "v2") };
    void open(join(CODE));
    await vi.waitFor(() => expect(page.load).toHaveBeenCalledWith(CODE));
  });

  it("換房途中，舊的那間重連的回應才回來：網址還是記新的那間", async () => {
    const { open, enter, page, tell } = rig(inRoom);
    await open(join(null)); tell(sync(CODE));
    await open(join(NEXT), async () => { await enter(join(CODE), 1); });
    expect(page.mark.mock.calls).toEqual([[NEXT]]);
  });

  it("在等的那間已經沒有了：網址拿掉，照原樣告訴卡片；網路不通的留著可以再試", async () => {
    const gone = rig(inRoom);
    replies[`/rooms/${CODE}/enter`] = { status: 503, body: { error: "x" } };
    await expect(gone.open(join(null))).rejects.toMatchObject({ code: "NETWORK" });
    expect(gone.port!.pending()).toBe("invite");
    replies[`/rooms/${CODE}/enter`] = { status: 404, body: { error: "ROOM_UNAVAILABLE" } };
    await expect(gone.open(join(null))).rejects.toMatchObject({ code: "ROOM_UNAVAILABLE" });
    expect([gone.page.mark.mock.calls, gone.port!.pending()]).toEqual([[[null]], null]);
  });

  it("房間結束：網址拿掉、面板收起來；平台收回的才說那一句", async () => {
    for (const reason of ["ended", "withdrawn"]) {
      const { room, open, page, panels, tell, seen } = rig(inRoom);
      await open(join(null)); tell(sync(CODE)); tell({ t: "end", reason });
      await Promise.resolve();
      expect([page.mark.mock.calls, room.host.state, room.contentBase(), panels.showWithdrawn.mock.calls.length]).toEqual([[[null]], null, null, reason === "withdrawn" ? 1 : 0]);
      expect(seen).toEqual(["online", "sync", "end"]);
    }
  });

  it("另一個視窗接手：面板收起來，但這一頁還是屬於那間", async () => {
    const { room, open, port, tell, line } = rig(inRoom);
    await open(join(null)); tell(sync(CODE)); line("replaced");
    expect([room.host.state, port!.pending()]).toEqual([null, "rejoin"]);
  });
});

describe("改網址要經過舞台", () => {
  it("進房、離房、換頁都交給舞台做，照順序；換頁那一步不結束，舞台才不會再墊紀錄；離開這一頁後才輪到的不做", async () => {
    const waiting: Array<() => void | Promise<void>> = [];
    const done: unknown[] = [];
    const { room, open, port, tell, page } = rig({ mark: vi.fn((code) => async () => { done.push(code); }), load: vi.fn((code) => { done.push(["load", code]); }) }, undefined, true,
      async (change) => { waiting.push(change); });
    await open(create);
    // 存檔要在舞台動瀏覽紀錄之前就記下來
    expect([page.mark.mock.calls, done]).toEqual([[[CODE]], []]);
    tell(sync(CODE)); tell({ t: "end", reason: "left" }); port!.goSolo!();
    expect(waiting.length).toBe(3);
    await waiting[0]!(); await waiting[1]!();
    const last = await Promise.race([waiting[2]!(), new Promise((r) => setTimeout(() => r("還在"), 20))]);
    expect([done, last]).toEqual([[CODE, null, ["load", null]], "還在"]);
    port!.goSolo!(); room.leavePage(); await waiting[3]!();
    expect(done.length).toBe(3);
  });
});

describe("什麼時候沒有房間", () => {
  it("沒開放就不給；還沒問到的先給，用的時候再等答案", async () => {
    expect(rig({}, {}, false).port).toBe(null);
    const waiting = rig({}, {}, null);
    await expect(waiting.open(create)).rejects.toMatchObject({ code: "NOT_SUPPORTED" });
    expect(asked).toEqual([]);
  });

  it("別張卡、離開這一頁之後都不給；離開時連線停掉", async () => {
    const { room, socket } = rig();
    expect(room.connect(() => { throw new Error("no"); }, "other", () => ({}))).toBe(null);
    room.leavePage();
    expect(socket.stop).toHaveBeenCalled();
    expect(room.connect(() => { throw new Error("no"); }, "role", () => ({}))).toBe(null);
  });

  it("面板上按的送到房間；頁面切到背景也會說", async () => {
    const { room, socket } = rig();
    await room.host.setLocked(true); await room.host.remove("b"); await room.host.end();
    expect(socket.ask.mock.calls).toEqual([[{ t: "room", act: "update", set: { locked: true } }], [{ t: "room", act: "remove", to: "b" }], [{ t: "room", act: "end" }]]);
    const before = socket.hidden.mock.calls.length;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(socket.hidden.mock.calls).toHaveLength(before + 1);
  });
});

it("房間的卡片只留用得到的；網址上的碼格式不對就當沒有", async () => {
  replies[`/rooms/${CODE}/card`] = { body: { cardNumber: "7", roleId: "role", version: "v1", roomId: "secret", roleDetail: { roleName: "狼人殺" } } };
  expect(await fetchRoomCard(CODE, "tok")).toEqual({ cardNumber: "7", roleId: "role", version: "v1", name: "狼人殺" });
  expect([roomCodeOf(CODE.toLowerCase()), roomCodeOf("nope"), roomCodeOf([CODE]), roomCodeOf(undefined)]).toEqual([CODE, null, null, null]);
});
