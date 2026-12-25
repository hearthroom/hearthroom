/**
 * 聯機房間的平台面板（任務 2026-12-25-mp-party-ui）：真的 session、真的請求層、假的 fetch 與假的房間宿主。
 *   - 遊戲停住時誰看得到什麼：規則跟房間的 takeover 一致，在線狀態不公開的房間不說房主在不在；
 *   - 檢舉的「已收到」與「案件已在處理、沒有另外存」是兩種畫面；送不出去時留著選的原因與寫的字，重送用同一個編號；
 *   - 封鎖名單上從房間封鎖的人不露帳號；總開關關著時設定頁與「我的投訴」都不出現、也不打那些 API；
 *   - 卡片不能再玩：倒數照房間的時間算，切到背景再回來要對；沒有存檔的卡不提存檔；別的結束原因不說這句；
 *   - 邀請頁：看不到內容的三種畫面不寫卡名與邀請的人。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, reactive, ref, type App, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n, loadRoomsMessages } from "../src/lib/i18n";

vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "room", setSurface: () => {} }));
vi.mock("moonstage/stage", () => ({}));
vi.mock("moonstage/stage.css", () => ({}));

import MyCardReports from "../src/components/MyCardReports.vue";
import RoomPanels from "../src/components/room/RoomPanels.vue";
import RoomBlockList from "../src/components/room/RoomBlockList.vue";
import RoomInvitePage from "../src/pages/RoomInvitePage.vue";
import { installPrompt } from "../src/lib/pwa";
import { setRoomsForTest } from "../src/lib/features";
import { resetManagedAuthForTest } from "../src/lib/managed-auth";
import { reportFailure, reportOperations, takeoverChoices, type RoomInvite, type RoomPanelHost, type RoomPanelMember, type RoomPanelState } from "../src/lib/rooms";
import { useSession } from "../src/lib/session";

const member = (id: string, name: string, more: Partial<RoomPanelMember> = {}): RoomPanelMember => ({ id, name, avatarUrl: "", spectator: false, presence: "online", muted: false, ...more });
const room = (self: string, more: Partial<RoomPanelState["info"]> = {}, members = [member("yu", "小羽"), member("kai", "阿凱"), member("mi", "米糰", { presence: "offline" }), member("chen", "老陳", { spectator: true })]): RoomPanelState => ({
  code: "K7WM2QHX4T", url: "https://sukisuki.ai/r/K7WM2QHX4T", cardName: "狼人殺", hasSaves: true, leadId: null, members,
  info: { self, host: "yu", locked: false, presence: "everyone", leadPaused: false, leadSlipped: [], closingAt: null, ...more },
});
const hidden = (list: RoomPanelMember[], self: string) => list.map((m) => ({ ...m, presence: m.id === self ? m.presence : null }));

type Reply = { status?: number; body: unknown };
let replies: Record<string, Reply | ((body: any) => Reply)> = {};
let requests: { method: string; path: string; body: any }[] = [];
function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  const path = url.replace(/^.*?\/v1/, "");
  requests.push({ method, path, body });
  const found = replies[`${method} ${path.split("?")[0]}`];
  const { status = 200, body: out } = typeof found === "function" ? found(body) : found ?? { body: {} };
  return Promise.resolve(new Response(JSON.stringify(out), { status, headers: { "Content-Type": "application/json" } }));
}

let app: App | null = null;
let root: HTMLElement;
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
async function mount(component: Component, props: Record<string, unknown> = {}) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:any(.*)*", component: { render: () => null } }] });
  const exposed = ref<any>(null);
  root = document.body.appendChild(document.createElement("div"));
  app = createApp({ render: () => h(component, { ...props, ref: exposed }) });
  app.use(router).use(i18n);
  app.mount(root);
  await flush();
  return exposed;
}
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (target: string | HTMLElement | null) => { (typeof target === "string" ? byId(target) : target)!.click(); await flush(); };
const button = (label: string) => [...document.querySelectorAll<HTMLElement>("button, a")].find((b) => b.textContent!.trim() === label) ?? null;
const pick = async (reason: string) => { const input = document.querySelector<HTMLInputElement>(`input[value="${reason}"]`)!; input.checked = true; input.dispatchEvent(new Event("change")); await flush(); };

function fakeHost(state: RoomPanelState | null) {
  const clock = { skew: 0 };
  const host = reactive({ state }) as { state: RoomPanelState | null };
  const calls: unknown[][] = [];
  const fail: Record<string, string> = {};
  const act = (name: string) => async (...args: unknown[]) => { calls.push([name, ...args]); if (fail[name]) throw Object.assign(new Error(fail[name]), { code: fail[name] }); };
  return { host: Object.assign(host, { setLocked: act("setLocked"), remove: act("remove"), end: act("end"), takeover: act("takeover"), now: () => Date.now() + clock.skew }) as RoomPanelHost & { state: RoomPanelState | null }, calls, fail, clock };
}

beforeEach(async () => {
  replies = {}; requests = [];
  await loadRoomsMessages("zh-Hant");
  localStorage.clear();
  resetManagedAuthForTest(true);
  vi.stubGlobal("fetch", fakeFetch);
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSession();
  session.me = { accountNumId: 7, nickName: "阿凱", avatar: "" } as never;
  session.ready = true;
  vi.spyOn(session, "accessToken").mockResolvedValue("tok");
  i18n.global.locale.value = "zh-Hant" as never;
});
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ""; setRoomsForTest(null); vi.unstubAllGlobals(); });

const packs = [{ id: "a", name: "雪山莊" }, { id: "b", name: "新身分包" }];

describe("遊戲停住時誰能接手", () => {
  const paused = { leadPaused: true, leadSlipped: ["yu"] };
  it("房主能選在線、坐在位子上的人；離線與旁觀的不列", () => {
    const c = takeoverChoices(room("yu", paused));
    expect(c.others.map((m) => m.id)).toEqual(["kai"]);
    expect(c).toMatchObject({ self: true, waitForHost: false });
  });
  it("剛停住的排後面", () => {
    const c = takeoverChoices(room("yu", { leadPaused: true, leadSlipped: ["kai"] }, [member("yu", "小羽"), member("kai", "阿凱"), member("lan", "小蘭")]));
    expect(c.others.map((m) => m.id)).toEqual(["lan", "kai"]);
  });
  it("其他人一直按得到「由我接手」：房主把頁面切走時名單仍是在線", () => {
    expect(takeoverChoices(room("kai", paused))).toMatchObject({ self: true, others: [], waitForHost: true });
  });
  it("旁觀的人不能接手", () => expect(takeoverChoices(room("chen", paused)).self).toBe(false));
  it("在線狀態不公開：房主與其他人看到的一樣，不說房主在不在", () => {
    const list = room("yu").members as RoomPanelMember[];
    const host = takeoverChoices(room("yu", { ...paused, presence: "lead" }, hidden(list, "yu")));
    const other = takeoverChoices(room("kai", { ...paused, presence: "lead" }, hidden(list, "kai")));
    expect(host).toEqual({ self: true, others: [], waitForHost: false });
    expect(other).toEqual(host);
  });

  it("停住時自己出現，有人接手就收掉", async () => {
    const { host, calls } = fakeHost(room("yu", paused));
    await mount(RoomPanels, { host });
    expect(byId("room-paused")!.textContent).toContain("遊戲停住了");
    await click("room-pick");
    await click([...document.querySelectorAll<HTMLElement>(".room-row")].find((r) => r.textContent!.includes("阿凱"))!);
    expect(calls).toEqual([["takeover", "kai"]]);
    host.state = room("yu");
    await flush();
    expect(byId("room-paused")).toBeNull();
    expect(byId("room-panel")).toBeNull();
  });
  it("選到的人頁面不在前面：留在原地，請人選別人", async () => {
    const { host, fail } = fakeHost(room("yu", paused));
    fail.takeover = "CONFLICT";
    await mount(RoomPanels, { host });
    await click("room-pick");
    await click([...document.querySelectorAll<HTMLElement>(".room-row")].find((r) => r.textContent!.includes("阿凱"))!);
    expect(text()).toContain("阿凱現在不在，請選別人");
  });
  it("房主其實還在：說明等房主選，按鈕還在", async () => {
    const { host, fail } = fakeHost(room("kai", paused));
    fail.takeover = "NOT_ALLOWED";
    await mount(RoomPanels, { host });
    await click("room-takeover-self");
    expect(byId("room-paused")!.textContent).toContain("房主還在");
    expect(byId("room-takeover-self")).not.toBeNull();
  });
  it("在線狀態不公開時，就算被拒絕也不提房主", async () => {
    const { host, fail } = fakeHost(room("kai", { ...paused, presence: "lead" }));
    fail.takeover = "NOT_ALLOWED";
    await mount(RoomPanels, { host });
    await click("room-takeover-self");
    expect(byId("room-paused")!.textContent).not.toContain("房主");
  });
});

describe("卡片不能再玩，房間要結束了", () => {
  const bar = () => byId("room-closing")?.querySelector("p")?.textContent?.trim();
  const foreground = async () => { document.dispatchEvent(new Event("visibilitychange")); await flush(); };
  afterEach(() => { vi.useRealTimers(); });
  const closing = (self = "kai", more: Partial<RoomPanelState> = {}) => ({ ...room(self, { closingAt: Date.now() + 60_000 }), ...more });

  it("平常沒有；平台宣布後倒數，請人存檔", async () => {
    const { host } = fakeHost(room("kai"));
    await mount(RoomPanels, { host });
    expect(byId("room-closing")).toBeNull();
    host.state = closing();
    await flush();
    expect(bar()).toMatch(/^這張卡現在不能玩了，房間將在 (60|59) 秒後結束，要留的進度請先存檔。$/);
  });
  it("沒有存檔的卡不提存檔", async () => {
    const { host } = fakeHost(closing("kai", { hasSaves: false }));
    await mount(RoomPanels, { host });
    expect(bar()).toMatch(/^這張卡現在不能玩了，房間將在 (60|59) 秒後結束。$/);
    // 倒數途中卡片第一次寫了存檔
    host.state = { ...host.state!, hasSaves: true };
    await flush();
    expect(bar()).toContain("請先存檔");
  });
  it("裝置時鐘不準：照房間的時間倒數", async () => {
    const { host, clock } = fakeHost(null);
    clock.skew = 300_000;
    host.state = room("kai", { closingAt: Date.now() + 300_000 + 42_500 });
    await mount(RoomPanels, { host });
    expect(bar()).toMatch(/ (43|42) 秒/);
  });
  it("切到背景再回來，馬上是對的秒數；過了時間停在 0，不自己說已經結束", async () => {
    const { host, clock } = fakeHost(closing());
    await mount(RoomPanels, { host });
    clock.skew = 30_000;
    await foreground();
    expect(bar()).toMatch(/ (30|29) 秒/);
    clock.skew = 90_000;
    await foreground();
    expect(bar()).toContain(" 0 秒");
    expect(bar()).not.toContain("已結束");
  });
  it("每秒自己往下數；讀屏只念一次", async () => {
    vi.useFakeTimers();
    const { host } = fakeHost(closing());
    const mounting = mount(RoomPanels, { host });
    await vi.advanceTimersByTimeAsync(20); await mounting;
    const spoken = () => byId("room-closing-spoken")!.textContent;
    const first = spoken();
    expect(bar()).toContain(" 60 秒");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(bar()).toContain(" 55 秒");
    expect(first).toContain(" 60 秒");
    expect(spoken()).toBe(first);
    expect(byId("room-closing")!.querySelector("p")!.closest("[role=status],[aria-live]:not([aria-live=off])")).toBeNull();
  });
  it("可以收成一小顆，還看得到剩幾秒；再按就展開", async () => {
    const { host } = fakeHost(closing());
    await mount(RoomPanels, { host });
    await click("room-closing-hide");
    expect(byId("room-closing")).toBeNull();
    expect(byId("room-closing-open")!.textContent).toMatch(/^房間 (60|59) 秒後結束$/);
    await click("room-closing-open");
    expect(byId("room-closing")).not.toBeNull();
  });
  it("時間到，平台說是這張卡不能玩：換成結束那句，按掉才消失；進了別的房間也收掉", async () => {
    const { host } = fakeHost(closing());
    const panels = await mount(RoomPanels, { host });
    await click("room-closing-hide");
    host.state = null; panels.value.showWithdrawn();
    await flush();
    expect(bar()).toBe("房間已結束，這張卡現在不能玩了。");
    await click("room-closing-dismiss");
    expect(byId("room-closing")).toBeNull();
    panels.value.showWithdrawn(); await flush();
    host.state = room("kai"); await flush();
    expect(byId("room-closing")).toBeNull();
  });
  it("在房間裡與剛結束時不跳安裝提示；離開、按掉結束那句、或離開這一頁後恢復", async () => {
    const { host } = fakeHost(null);
    const panels = await mount(RoomPanels, { host });
    expect(installPrompt.inRoom).toBe(false);
    host.state = closing(); await flush();
    expect(installPrompt.inRoom).toBe(true);
    host.state = null; panels.value.showWithdrawn(); await flush();
    expect(installPrompt.inRoom).toBe(true);
    await click("room-closing-dismiss");
    expect(installPrompt.inRoom).toBe(false);
    host.state = room("kai"); await flush();
    expect(installPrompt.inRoom).toBe(true);
    app!.unmount(); app = null;
    expect(installPrompt.inRoom).toBe(false);
  });
  it("倒數時房主結束、或自己離開：橫條收掉，不說這張卡不能玩", async () => {
    const { host } = fakeHost(closing());
    await mount(RoomPanels, { host });
    host.state = null;
    await flush();
    expect(text()).not.toContain("不能玩了");
  });
  it("遊戲這時停住：兩條都在，還是能接手", async () => {
    const { host, calls } = fakeHost(room("kai", { closingAt: Date.now() + 60_000, leadPaused: true, presence: "lead" }));
    await mount(RoomPanels, { host });
    expect(byId("room-closing")).not.toBeNull();
    // 房間快沒了，不能再說進度都還在
    expect(byId("room-paused")!.textContent).not.toContain("進度都還在");
    await click("room-takeover-self");
    expect(calls).toEqual([["takeover", "kai"]]);
  });
  it("倒數時沒有人進得來：不給連結，也不給重新開放或鎖房；房主還是能提早結束", async () => {
    const { host } = fakeHost({ ...closing("yu") });
    const panels = await mount(RoomPanels, { host });
    panels.value.open("invite"); await flush();
    expect(byId("room-link")).toBeNull();
    expect(byId("room-unlock")).toBeNull();
    expect(text()).toContain("朋友打開連結也進不來");
    panels.value.open("members"); await flush();
    expect(byId("room-invite")).toBeNull();
    expect(byId("room-lock")).toBeNull();
    expect(byId("room-end")).not.toBeNull();
  });
});

describe("成員與房主的動作", () => {
  it("只有房主看得到移出、鎖房與結束", async () => {
    const { host } = fakeHost(room("kai"));
    const panels = await mount(RoomPanels, { host });
    expect(panels.value.open("members")).toBe(true);
    await flush();
    expect(text()).toContain("阿凱（你）");
    expect(byId("room-lock")).toBeNull();
    expect(byId("room-end")).toBeNull();
    panels.value.open("member", "mi");
    await flush();
    expect(byId("member-report")).not.toBeNull();
    expect(byId("member-remove")).toBeNull();
  });
  it("在線狀態不公開的房間，主控者自己的名單上也不寫誰離線", async () => {
    const { host } = fakeHost({ ...room("kai", { presence: "lead" }), leadId: "kai" });
    const panels = await mount(RoomPanels, { host });
    panels.value.open("members");
    await flush();
    expect(text()).not.toContain("離線");
  });
  it("移出要先確認，焦點在留下；失敗時留在原地", async () => {
    const { host, calls, fail } = fakeHost(room("yu"));
    fail.remove = "NETWORK";
    const panels = await mount(RoomPanels, { host });
    panels.value.open("member", "mi");
    await flush();
    await click("member-remove");
    expect(calls).toEqual([]);
    expect(document.activeElement!.textContent).toContain("留下米糰");
    await click("remove-confirm");
    expect(calls).toEqual([["remove", "mi"]]);
    expect(text()).toContain("請再試一次");
    delete fail.remove;
    await click("remove-confirm");
    expect(byId("room-panel")).toBeNull();
  });
  it("不在房間裡或沒有這個人：開不了", async () => {
    const { host } = fakeHost(room("yu"));
    const panels = await mount(RoomPanels, { host });
    expect(panels.value.open("member", "nobody")).toBe(false);
    host.state = null;
    expect(panels.value.open("invite")).toBe(false);
  });
  it("房間鎖著時不給沒有用的連結", async () => {
    const { host, calls } = fakeHost(room("yu", { locked: true }));
    const panels = await mount(RoomPanels, { host });
    panels.value.open("invite");
    await flush();
    expect(byId("room-link")).toBeNull();
    await click("room-unlock");
    expect(calls).toEqual([["setLocked", false]]);
  });
  it("第一次開房看須知；看過就不再問，取消不算看過", async () => {
    const { host } = fakeHost(null);
    const panels = await mount(RoomPanels, { host });
    let asked: Promise<boolean> = panels.value.confirmStart();
    await flush();
    expect(text()).toContain("那個人有辦法看到隱藏的內容");
    expect(text()).not.toMatch(/結束 \d+ 小時後刪除/);
    expect(text()).not.toContain("擴充");
    await click(button("取消"));
    expect(await asked).toBe(false);
    asked = panels.value.confirmStart(24, packs);
    await flush();
    expect(text()).toContain("結束 24 小時後刪除");
    expect(text()).toContain("這間房會用你開啟的 2 個擴充");
    await click("room-start");
    expect(await asked).toBe(true);
    expect(await panels.value.confirmStart()).toBe(true);
    expect(byId("room-panel")).toBeNull();
    // 有開擴充：每次開房都列出來，但不再重念整份須知
    asked = panels.value.confirmStart(24, packs);
    await flush();
    expect([...byId("room-extensions")!.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["雪山莊", "新身分包"]);
    expect(text()).not.toContain("那個人有辦法看到隱藏的內容");
    await click(button("取消"));
    expect(await asked).toBe(false);
  });
  it("被處分的人開房：說到什麼時候，不說誰檢舉；沒在房間裡也看得到", async () => {
    const { host } = fakeHost(room("yu"));
    host.state = null;
    const panels = await mount(RoomPanels, { host });
    panels.value.showRestricted(new Date(2026, 11, 25, 21, 30).getTime());
    await flush();
    expect(text()).toContain("你暫時不能進聯機房間");
    expect(text()).toMatch(/2026.*12.*25.*9:30 後就能再進來/);
    expect(text()).not.toContain("檢舉");
    await click("restricted-ok");
    expect(byId("room-panel")).toBeNull();
  });
});

describe("檢舉", () => {
  const POST = "POST /rooms/K7WM2QHX4T/reports";
  async function openReport(anchor?: { seq: number; text: string }) {
    const { host } = fakeHost(room("kai"));
    const panels = await mount(RoomPanels, { host });
    panels.value.open("member", "mi", anchor);
    await flush();
    if (!anchor) await click("member-report");
    return host;
  }
  it("送出房間裡的代號與那句話的序號，收到後可以接著封鎖", async () => {
    replies[POST] = { status: 201, body: { stored: true } };
    await openReport({ seq: 12, text: "再跟票就別玩了" });
    expect(text()).toContain("再跟票就別玩了");
    expect((byId("report-send") as HTMLButtonElement).disabled).toBe(true);
    await pick("abuse");
    await click("report-send");
    expect(requests.find((r) => r.method === "POST")!.body).toMatchObject({ targetMemberId: "mi", anchorSeq: 12, reason: "abuse", note: "" });
    expect(text()).toContain("收到了");
    await click("report-block");
    expect(text()).toContain("封鎖米糰？");
  });
  it("原因只有三種，順序固定", async () => {
    await openReport();
    expect([...document.querySelectorAll<HTMLInputElement>("input[name=room-report-reason]")].map((i) => i.value)).toEqual(["abuse", "spam", "other"]);
    expect([...document.querySelectorAll(".report__reason")].map((l) => l.textContent!.trim())).toEqual(["辱罵或騷擾", "廣告或洗版", "其他"]);
  });
  it("伺服器說沒有存下來：不說收到了，留在表單可以再送", async () => {
    replies[POST] = { body: { stored: false } };
    await openReport();
    await pick("abuse");
    await click("report-send");
    expect(text()).toContain("這次沒有送出");
    expect(text()).not.toContain("收到了");
  });
  it("「其他」要寫說明才能送", async () => {
    await openReport();
    await pick("other");
    expect((byId("report-send") as HTMLButtonElement).disabled).toBe(true);
    expect(text()).toContain("補充說明（必填）");
  });
  it("沒送出去：原因與說明都還在，重送用同一個編號，改了內容才換新的", async () => {
    replies[POST] = { status: 503, body: { error: "room_report_storage_failed" } };
    await openReport();
    await pick("spam");
    await click("report-send");
    await click("report-send");
    expect(text()).toContain("這次沒有送出");
    expect(document.querySelector<HTMLInputElement>("input[value=spam]")!.checked).toBe(true);
    await pick("abuse");
    await click("report-send");
    const ids = requests.filter((r) => r.method === "POST").map((r) => r.body.operationId);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
  });
  it("滿三次：列出最早那份，兩個按鈕一樣重；換掉時帶那份的編號", async () => {
    replies[POST] = (body) => body.replaceReportId ? { status: 201, body: { stored: true } } : { status: 409, body: { error: "room_report_snippet_limit", oldest: { id: "r1", reason: "abuse", createdAt: 1_766_664_840_000 } } };
    await openReport();
    await pick("spam");
    await click("report-send");
    expect(text()).toContain("辱罵或騷擾");
    expect(document.querySelector("[data-testid=room-panel] .btn--primary")).toBeNull();
    await click("report-replace");
    expect(requests.at(-1)!.body.replaceReportId).toBe("r1");
    expect(text()).toContain("收到了");
  });
  it("滿三次但沒有最早那份的資料：只說先前的都在", async () => {
    replies[POST] = { status: 409, body: { error: "room_report_snippet_limit" } };
    await openReport();
    await pick("spam");
    await click("report-send");
    expect(byId("report-replace")).toBeNull();
    expect(text()).toContain("先前送出的檢舉都在");
  });
  it("房間結束時檢舉畫面留著，其餘面板關掉", async () => {
    const host = await openReport();
    await pick("spam");
    host.state = null;
    await flush();
    expect(byId("report-send")).not.toBeNull();
  });
  it("錯誤碼各有各的說法", () => {
    const kind = (code: string) => reportFailure(Object.assign(new Error(code), { code })).kind;
    expect(["room_report_ai_message", "room_report_no_target_message", "room_report_empty_evidence", "room_report_closed", "room_report_unavailable", "room_service_unavailable"].map(kind))
      .toEqual(["ai", "nothing", "nothing", "closed", "closed", "failed"]);
  });
  it("前後空白不算改內容", () => {
    let n = 0;
    const id = reportOperations(() => String(++n));
    expect([id({ reason: "spam", note: "a" }), id({ reason: "spam", note: " a " }), id({ reason: "spam", note: "b" })]).toEqual(["1", "1", "2"]);
  });
});

describe("封鎖", () => {
  async function openBlock() {
    const { host } = fakeHost(room("kai"));
    const panels = await mount(RoomPanels, { host });
    panels.value.open("member", "mi");
    await flush();
    await click("member-block");
    await click("block-confirm");
  }
  it("名單存好了、房間慢了一步：說清楚並給重試", async () => {
    let synced = false;
    replies["POST /me/blocks"] = () => ({ status: 201, body: { blocked: true, roomSynced: synced } });
    await openBlock();
    expect(requests.at(-1)!.body).toMatchObject({ roomCode: "K7WM2QHX4T", targetMemberId: "mi", nickname: "米糰", cardName: "狼人殺" });
    expect(text()).toContain("這一局還看得到米糰說的話");
    synced = true;
    await click(button("再試一次"));
    expect(text()).not.toContain("這一局還看得到");
    expect(text()).toContain("已封鎖米糰");
  });
  it("名單滿了給得出路", async () => {
    replies["POST /me/blocks"] = { status: 409, body: { error: "block_limit_reached" } };
    await openBlock();
    expect(button("查看封鎖名單")!.getAttribute("href")).toContain("/settings/content#blocked");
  });
  it("名單上從房間封鎖的人只有暱稱與在哪張卡遇到，解除用代號", async () => {
    replies["GET /me/blocks"] = { body: { items: [{ id: "b1", source: "room", handle: null, displayName: "米糰", avatarUrl: "", cardName: "狼人殺", createdAt: 1 }, { id: "b2", source: "profile", handle: "aman_0412", displayName: "阿滿", avatarUrl: "", cardName: null, createdAt: 1 }], hasNext: false, total: 2, limit: 30 } };
    await mount(RoomBlockList);
    expect(text()).toContain("在《狼人殺》遇到");
    expect(text()).toContain("@aman_0412");
    await click(document.querySelector<HTMLElement>("[aria-label='解除封鎖米糰']"));
    expect(requests.at(-1)).toMatchObject({ method: "DELETE", path: "/me/blocks/id/b1" });
    expect(text()).toContain("已解除封鎖米糰");
  });
});

describe("我的投訴", () => {
  beforeEach(() => {
    replies["GET /me/card-reports"] = { body: { items: [], hasNext: false } };
    replies["GET /me/room-reports"] = { body: { items: [{ id: "r", reason: "abuse", createdAt: 1_766_664_840_000, closedAt: null, result: null, cardName: "狼人殺" }], hasNext: false } };
    replies["GET /me/recent-rooms"] = { body: { items: [{ roomCode: "K7WM2QHX4T", cardName: "狼人殺", joinedAt: 1, endedAt: 2, reportUntil: 1_766_750_000_000, peers: [{ reportTarget: "rpt_x", nickname: "米糰", avatarUrl: "" }] }] } };
  });
  it("總開關關著：不出現也不打 API", async () => {
    setRoomsForTest(false);
    await mount(MyCardReports);
    expect(text()).not.toContain("房間裡的檢舉");
    expect(requests.some((r) => r.path.includes("room"))).toBe(false);
  });
  it("離開後挑房間、挑人再檢舉，送的是那間房的代號", async () => {
    setRoomsForTest(true);
    replies["POST /rooms/K7WM2QHX4T/reports"] = { status: 201, body: { stored: true } };
    await mount(MyCardReports);
    expect(text()).toContain("狼人殺");
    await click("recent-open");
    await click([...document.querySelectorAll<HTMLElement>(".room-row")].find((r) => r.textContent!.includes("米糰"))!);
    await pick("spam");
    await click("report-send");
    const sent = requests.find((r) => r.method === "POST")!.body;
    expect(sent).toMatchObject({ reportTarget: "rpt_x", reason: "spam" });
    expect(sent.targetMemberId).toBeUndefined();
    expect(byId("report-block")).toBeNull();
  });
});

describe("邀請頁", () => {
  const invited: RoomInvite = { kind: "open", cardName: "狼人殺", coverUrl: null, hostName: "小羽", members: [{ name: "小羽", avatarUrl: "" }], memberCount: 3, seatsLeft: 3, canSpectate: true, self: { name: "阿凱", avatarUrl: "" } };
  const page = (invite: RoomInvite, enter = vi.fn(async () => {})) => { const load = vi.fn(async () => invite); return mount(RoomInvitePage, { code: "K7WM2QHX4T", source: { load, enter } }).then(() => ({ load, enter })); };
  it("加入前看得到須知與自己的名字", async () => {
    const { enter } = await page({ ...invited, retentionHours: 24 });
    expect(text()).toContain("小羽邀你玩《狼人殺》");
    expect(text()).toContain("你會以「阿凱」的名字進入");
    expect(text()).toContain("結束 24 小時後刪除");
    await click("room-join");
    expect(enter).toHaveBeenCalledWith("K7WM2QHX4T", { spectator: false });
  });
  it("列出房主的擴充；沒有就不提", async () => {
    await page(invited);
    expect(text()).not.toContain("擴充");
    app!.unmount(); document.body.innerHTML = "";
    await page({ ...invited, extensions: packs });
    expect(text()).toContain("這間房使用房主的 2 個擴充");
    expect(text()).toContain("新身分包");
    expect(byId("room-join")).not.toBeNull();
  });
  it("有一個擴充不能用：進房前說是哪一個，加入與觀戰都收起", async () => {
    await page({ ...invited, extensions: [packs[0], { ...packs[1], usable: false }] });
    expect(byId("room-ext-blocked")!.textContent).toBe("你不能使用「新身分包」，所以不能加入這間房。可以請小羽關掉後重新開一間。");
    expect(byId("room-join")).toBeNull(); expect(byId("room-watch")).toBeNull();
  });
  it("看頁面時被處分：按加入後換成說明，看得到結束時間，不能再按加入", async () => {
    const load = vi.fn<() => Promise<RoomInvite>>(async () => invited);
    await mount(RoomInvitePage, { code: "K7WM2QHX4T", source: { load, enter: async () => { throw Object.assign(new Error(), { code: "NOT_ALLOWED" }); } } });
    load.mockResolvedValue({ kind: "restricted", until: new Date(2026, 11, 25, 21, 30).getTime() });
    await click("room-join");
    expect(text()).toContain("你暫時不能進聯機房間");
    expect(text()).toMatch(/9:30 後就能再進來/);
    expect(byId("room-join")).toBeNull();
  });
  it("進不去、重讀後又說進得去：要說這次沒有加入", async () => {
    await page(invited, vi.fn(async () => { throw Object.assign(new Error(), { code: "NOT_ALLOWED" }); }));
    await click("room-join");
    expect(text()).toContain("這次沒有加入");
  });
  it("坐滿時只剩旁觀，而且是主按鈕", async () => {
    await page({ ...invited, seatsLeft: 0 });
    expect(byId("room-join")).toBeNull();
    expect(byId("room-watch")!.className).toContain("btn--primary");
  });
  it("按下去時剛好進不去：重讀一次", async () => {
    const { load } = await page(invited, vi.fn(async () => { throw Object.assign(new Error(), { code: "ROOM_FULL" }); }));
    await click("room-join");
    expect(load).toHaveBeenCalledTimes(2);
  });
  it.each([[{ kind: "adult" }, "這是成人內容"], [{ kind: "region" }, "暫不提供"], [{ kind: "card_closed" }, "你目前不能玩這張卡"], [{ kind: "unavailable" }, "這個房間進不去了"]] as [RoomInvite, string][])("%o 不寫卡名與邀請的人", async (invite, title) => {
    await page(invite);
    expect(text()).toContain(title);
    expect(text()).not.toMatch(/狼人殺|小羽/);
  });
});

describe("文案", () => {
  const packs = import.meta.glob("../src/locales/rooms/*.json", { eager: true, import: "default" }) as Record<string, Record<string, string>>;
  it("五語的鍵一致，也沒有來源語言沒給的變數", () => {
    const vars = (s: string) => s.match(/\{\w+\}/g) ?? [];
    const source = Object.entries(packs).find(([file]) => file.includes("zh-Hant"))![1];
    expect(Object.keys(packs)).toHaveLength(5);
    for (const [file, pack] of Object.entries(packs)) {
      expect(Object.keys(pack).sort(), file).toEqual(Object.keys(source).sort());
      for (const [key, value] of Object.entries(pack)) expect(vars(source[key]!), `${file} ${key}`).toEqual(expect.arrayContaining(vars(value)));
    }
  });
});
