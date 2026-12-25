/**
 * 聯機房間的平台面板（任務 2026-12-25-mp-party-ui）：真的 session、真的請求層、假的 fetch 與假的房間宿主。
 *   - 遊戲停住的提示只給旁觀的人看，玩家看不到；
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
import { reportFailure, reportOperations, type RoomInvite, type RoomPanelHost, type RoomPanelMember, type RoomPanelState } from "../src/lib/rooms";
import { useSession } from "../src/lib/session";

const member = (id: string, name: string, more: Partial<RoomPanelMember> = {}): RoomPanelMember => ({ id, name, avatarUrl: "", spectator: false, presence: "online", muted: false, ...more });
const room = (self: string, more: Partial<RoomPanelState["info"]> = {}, members = [member("yu", "小羽"), member("kai", "阿凱"), member("mi", "米糰", { presence: "offline" }), member("chen", "老陳", { spectator: true })]): RoomPanelState => ({
  code: "K7WM2QHX4T", url: "https://sukisuki.ai/r/K7WM2QHX4T", cardName: "狼人殺", hasSaves: true, leadId: null, members,
  info: { self, host: "yu", locked: false, presence: "everyone", leadPaused: false, closingAt: null, ...more },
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
  return { host: Object.assign(host, { setLocked: act("setLocked"), remove: act("remove"), end: act("end"), now: () => Date.now() + clock.skew }) as RoomPanelHost & { state: RoomPanelState | null }, calls, fail, clock };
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

describe("打開面板", () => {
  it("焦點先放在內容，不落在關閉鈕；要小心按的那幾張放在留下", async () => {
    const { host } = fakeHost(room("kai", { host: "kai" }));
    const panels = await mount(RoomPanels, { host });
    panels.value.open("members"); await flush();
    expect(document.activeElement!.className).toContain("room-panel");
    byId("room-end")!.click(); await flush();
    expect(document.activeElement!.textContent).toContain("留在房間");
  });
});

describe("遊戲停住", () => {
  it("只有旁觀的人看得到，有人接手就收掉；玩家看不到，也沒有要選誰", async () => {
    const { host } = fakeHost(room("chen", { leadPaused: true }));
    await mount(RoomPanels, { host });
    expect(byId("room-paused")!.textContent).toContain("有玩家回來就會繼續");
    expect(byId("room-paused")!.querySelector("button")).toBeNull();
    host.state = room("chen"); await flush();
    expect(byId("room-paused")).toBeNull();
    host.state = room("kai", { leadPaused: true }); await flush();
    expect(byId("room-paused")).toBeNull();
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
    expect(bar()).toMatch(/^這張卡已停止開放，房間將在 (60|59) 秒後結束，請先存檔。$/);
  });
  it("沒有存檔的卡不提存檔", async () => {
    const { host } = fakeHost(closing("kai", { hasSaves: false }));
    await mount(RoomPanels, { host });
    expect(bar()).toMatch(/^這張卡已停止開放，房間將在 (60|59) 秒後結束。$/);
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
    expect(bar()).toBe("房間已結束，這張卡已停止開放。");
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
    expect(text()).not.toContain("停止開放");
  });
  it("遊戲這時停住：兩條都在，但不說會繼續", async () => {
    const { host } = fakeHost(room("chen", { closingAt: Date.now() + 60_000, leadPaused: true }));
    await mount(RoomPanels, { host });
    expect(byId("room-closing")).not.toBeNull();
    expect(byId("room-paused")!.textContent).not.toContain("就會繼續");
  });
  it("倒數時沒有人進得來：不給連結，也不給重新開放或鎖房；房主還是能提早結束", async () => {
    const { host } = fakeHost({ ...closing("yu") });
    const panels = await mount(RoomPanels, { host });
    panels.value.open("invite"); await flush();
    expect(byId("room-link")).toBeNull();
    expect(byId("room-unlock")).toBeNull();
    expect(text()).toContain("朋友打開連結也無法加入");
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
  // 開房不先問（12-26）；用了哪些擴充從房間自己的邀請資料來，重新整理後也還在
  it("邀請面板列出這間房用的擴充；沒有用或讀不到就不出現那一行", async () => {
    const { host } = fakeHost(room("yu"));
    const panels = await mount(RoomPanels, { host });
    const invite = async (reply: Reply) => { replies["GET /rooms/K7WM2QHX4T/invite"] = reply; panels.value.open("members"); await flush(); panels.value.open("invite"); await flush(); };
    await invite({ body: { kind: "open", extensions: packs } });
    expect(text()).toContain("房間會使用 2 個擴充");
    expect([...byId("room-extensions")!.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["雪山莊", "新身分包"]);
    await invite({ body: { kind: "open", extensions: [] } });
    expect(byId("room-extensions")).toBeNull();
    await invite({ status: 503, body: {} });
    expect([byId("room-extensions"), byId("room-link") !== null, byId("room-panel")!.querySelector("[role=alert]")]).toEqual([null, true, null]);
  });
  it("被處分的人開房：說到什麼時候，不說誰檢舉；沒在房間裡也看得到", async () => {
    const { host } = fakeHost(room("yu"));
    host.state = null;
    const panels = await mount(RoomPanels, { host });
    panels.value.showRestricted(new Date(2026, 11, 25, 21, 30).getTime());
    await flush();
    expect(text()).toContain("暫時無法使用多人房間");
    expect(text()).toMatch(/2026.*12.*25.*9:30 後就能使用/);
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
    expect(text()).toContain("檢舉已送出");
    replies["POST /me/blocks"] = { status: 201, body: { blocked: true, blockId: "b9", roomSynced: true } };
    await click("report-block");
    expect(text()).toContain("已封鎖米糰");
    expect(byId("room-panel")).toBeNull();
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
    expect(text()).not.toContain("檢舉已送出");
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
    expect(text()).toContain("檢舉已送出");
  });
  it("滿三次但沒有最早那份的資料：只說先前的都在", async () => {
    replies[POST] = { status: 409, body: { error: "room_report_snippet_limit" } };
    await openReport();
    await pick("spam");
    await click("report-send");
    expect(byId("report-replace")).toBeNull();
    expect(text()).toContain("管理員會一起處理先前送出的檢舉");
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
  }
  it("名單存好了、房間慢了一步：說清楚並給重試", async () => {
    let synced = false;
    replies["POST /me/blocks"] = () => ({ status: 201, body: { blocked: true, roomSynced: synced } });
    await openBlock();
    expect(requests.at(-1)!.body).toMatchObject({ roomCode: "K7WM2QHX4T", targetMemberId: "mi", nickname: "米糰", cardName: "狼人殺" });
    expect(text()).toContain("這一局仍會顯示米糰的訊息");
    synced = true;
    await click(button("再試一次"));
    expect(text()).not.toContain("這一局仍會顯示");
    expect(text()).toContain("已封鎖米糰");
  });
  it("按下去就封鎖，不先問；可以復原，復原也會告訴這間房", async () => {
    replies["POST /me/blocks"] = { status: 201, body: { blocked: true, blockId: "b9", roomSynced: true } };
    replies["DELETE /me/blocks/id/b9"] = { status: 503, body: {} };
    await openBlock();
    expect(byId("room-panel")).toBeNull();
    expect(text()).toContain("已封鎖米糰");
    await click(button("復原"));
    expect(text()).toContain("這次沒有成功，請再試一次。");
    replies["DELETE /me/blocks/id/b9"] = { body: { blocked: false } };
    await click(button("再試一次"));
    expect(requests.at(-1)!.path).toBe("/me/blocks/id/b9?roomCode=K7WM2QHX4T");
    expect(text()).toContain("已解除封鎖米糰");
    expect(button("復原")).toBeFalsy();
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
  it("加入前看得到自己會用的名字，不念房間怎麼運作", async () => {
    const { enter } = await page(invited);
    expect(text()).toContain("小羽邀你玩《狼人殺》");
    expect(text()).toContain("你會以「阿凱」的名字加入");
    expect(text()).not.toMatch(/裝置|刪除|小時/);
    await click("room-join");
    expect(enter).toHaveBeenCalledWith("K7WM2QHX4T", { spectator: false });
  });
  it("列出房主的擴充；沒有就不提", async () => {
    await page(invited);
    expect(text()).not.toContain("擴充");
    app!.unmount(); document.body.innerHTML = "";
    await page({ ...invited, extensions: packs });
    expect(text()).toContain("房間會使用 2 個擴充");
    expect(text()).toContain("新身分包");
    expect(byId("room-join")).not.toBeNull();
  });
  it("有一個擴充不能用：進房前說是哪一個，加入與觀戰都收起", async () => {
    await page({ ...invited, extensions: [packs[0], { ...packs[1], usable: false }] });
    expect(byId("room-ext-blocked")!.textContent).toBe("你無法使用「新身分包」，所以不能加入。可以請小羽關閉後重新開房間。");
    expect(byId("room-join")).toBeNull(); expect(byId("room-watch")).toBeNull();
  });
  it("看頁面時被處分：按加入後換成說明，看得到結束時間，不能再按加入", async () => {
    const load = vi.fn<() => Promise<RoomInvite>>(async () => invited);
    await mount(RoomInvitePage, { code: "K7WM2QHX4T", source: { load, enter: async () => { throw Object.assign(new Error(), { code: "NOT_ALLOWED" }); } } });
    load.mockResolvedValue({ kind: "restricted", until: new Date(2026, 11, 25, 21, 30).getTime() });
    await click("room-join");
    expect(text()).toContain("暫時無法使用多人房間");
    expect(text()).toMatch(/9:30 後就能使用/);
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
  it.each([[{ kind: "adult" }, "這是成人內容"], [{ kind: "region" }, "暫不提供"], [{ kind: "card_closed" }, "無法加入這個房間"], [{ kind: "unavailable" }, "無法加入這個房間"]] as [RoomInvite, string][])("%o 不寫卡名與邀請的人", async (invite, title) => {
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

describe("AI 積分", () => {
  const limits = { shared: { totalLimit: 240, perCallLimit: 18 } };
  let funding: Record<string, unknown>;
  const none = { revision: 1, available: true, ai: { status: "needs_payer" }, segment: null, mine: null };
  const mineNow = (more = {}) => ({ revision: 2, available: true, ai: { status: "ready" }, segment: { segmentId: "s1", mode: "host_pays", status: "active", payers: [{ memberId: "kai", isSelf: true }] }, mine: { segmentId: "s1", status: "active", limits, spent: null, latestEndAt: null, confirm: null, result: null, ...more } });
  const quote = (more = {}) => ({ status: "ready", mode: "host_pays", termsHash: "h1", available: 1860, minTotalLimit: 90, maxTotalLimit: 1860, perCallLimit: 18, roundCredits: 240, options: [{ kind: "one_round", totalLimit: 240, rounds: 1, affordable: true, expiring: null }], defaultTotalLimit: 240, selected: null, previousTotalLimit: null, pollAfterMs: null, ...more });
  const at = (path: string) => requests.filter((r) => r.path.startsWith(`/room-funding/${path}`));
  async function start(first: Record<string, unknown>, self = "kai") {
    await loadRoomsMessages("zh-Hant");
    funding = first;
    replies["GET /room-funding/state"] = () => ({ body: funding });
    replies["POST /room-funding/quote"] = () => ({ body: quote() });
    const { host } = fakeHost({ ...room(self), funding: { roomId: "r1", previousRoomId: null, revision: 1 } });
    const panels = await mount(RoomPanels, { host });
    const push = async (next: Record<string, unknown>) => { funding = next; host.state = { ...host.state!, funding: { roomId: "r1", previousRoomId: null, revision: Number(next.revision) } }; await flush(); };
    return { panels, push };
  }

  it("房間沒有付款這回事：成員面板沒有這一列，也不打計費伺服器", async () => {
    const panels = await mount(RoomPanels, { host: fakeHost(room("kai")).host });
    panels.value.open("members"); await flush();
    expect(byId("room-payment")).toBeNull();
    expect(panels.value.open("payment")).toBe(false);
    expect(at("")).toEqual([]);
  });

  it("從成員面板付款：按鈕寫最多多少，送出的就是畫面上的那一份報價", async () => {
    const { panels } = await start(none);
    panels.value.open("members"); await flush();
    expect(byId("room-payment")!.textContent).toContain("目前沒有人支付");
    await click("room-payment");
    expect(byId("pay-submit")!.textContent).toBe("支付，最多 240 積分");
    expect(text()).toContain("AI 每次回覆最多 18 積分，用到上限就停，沒用完會退回。");
    replies["POST /room-funding/start"] = () => ({ body: mineNow() });
    await click("pay-submit");
    expect(at("start").map((r) => r.body)).toEqual([{ roomId: "r1", previousRoomId: null, mode: "host_pays", totalLimit: 240, perCallLimit: 18, termsHash: "h1" }]);
    expect(byId("pay-submit")).toBeNull();
    expect(text()).toContain("AI 積分由你支付，最多 240 積分");
  });

  it("說明只有兩句；有快到期的積分才多一句；只列整局的選項", async () => {
    const { panels } = await start(none);
    const option = (kind: string, totalLimit: number, rounds: number, expiring: unknown = null) => ({ kind, totalLimit, rounds, affordable: true, expiring });
    replies["POST /room-funding/quote"] = () => ({ body: quote({ options: [option("one_round", 240, 1), option("one_and_half_rounds", 360, 1.5), option("two_rounds", 480, 2, { credits: 60, earliestAt: "2026-12-26T15:59:00Z" })] }) });
    panels.value.open("payment"); await flush();
    const lines = () => byId("pay-terms")!.querySelectorAll("li").length;
    expect(lines()).toBe(2);
    const radios = document.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect([...radios].map((e) => e.value)).toEqual(["240", "480", "own"]);
    radios[1]!.click(); await flush();
    expect(lines()).toBe(3);
    expect(byId("pay-terms")!.textContent).toContain("其中 60 積分");
  });

  it("費用剛好變了：換上新的數字要他再按一次，不會自動送出", async () => {
    const { panels } = await start(none);
    panels.value.open("payment"); await flush();
    replies["POST /room-funding/start"] = () => ({ status: 409, body: { error: "room_funding_terms_changed", detail: { quote: quote({ termsHash: "h2", perCallLimit: 30, selected: { totalLimit: 240, rounds: 1, expiring: null } }) } } });
    await click("pay-submit");
    expect(text()).toContain("費用有更新");
    expect(text()).toContain("每次回覆最多 30 積分");
    replies["POST /room-funding/start"] = () => ({ body: mineNow() });
    expect(at("start")).toHaveLength(1);
    await click("pay-submit");
    expect(at("start")[1]!.body.termsHash).toBe("h2");
  });

  it("別人先付了：面板收起來，不說失敗", async () => {
    const { panels } = await start(none);
    panels.value.open("payment"); await flush();
    replies["POST /room-funding/start"] = () => ({ status: 409, body: { error: "room_funding_taken" } });
    funding = { ...none, revision: 3, ai: { status: "ready" }, segment: { segmentId: "s9", mode: "host_pays", status: "active", payers: [{ memberId: "yu", isSelf: false }] } };
    await click("pay-submit");
    expect(byId("pay-submit")).toBeNull();
    expect(text()).toContain("AI 積分由小羽支付，你不用付");
    expect(text()).not.toContain("請再試一次");
  });

  it("自己付款：按停止付款就停，不再問；結清後說花了多少", async () => {
    const { panels } = await start(mineNow());
    panels.value.open("payment"); await flush();
    expect(text()).toContain("結束後顯示");
    replies["POST /room-funding/stop"] = () => ({ body: { ...none, revision: 3, mine: { ...mineNow().mine, status: "settled", spent: 214, result: { charged: 214, returned: 26, expired: 0, refunded: 0 } } } });
    const wallet = vi.spyOn(useSession(), "refreshWallet").mockResolvedValue(undefined as never);
    await click("payment-stop");
    expect(at("stop")).toHaveLength(1);
    expect(wallet).toHaveBeenCalledTimes(1);
    expect(byId("payment-stop")).toBeNull();
    expect(text()).toContain("用了 214 積分，退回 26 積分");
    // 剛停的人不用再請他付
    expect(byId("room-pay-dropped")).toBeNull();
  });

  it("每次最多付的變高：只有付款的人看到橫條，同意時送的是他看到的數字", async () => {
    await start(mineNow({ confirm: { kind: "per_call", perCallLimit: { from: 18, to: 30 }, totalLimit: { from: 240, to: 240 }, expiresAt: "2026-12-26T00:00:00Z", termsHash: "h3" } }));
    expect(byId("room-pay-confirm")!.textContent).toContain("AI 每次回覆最多 30 積分（原本 18）");
    replies["POST /room-funding/limits"] = () => ({ body: { ...mineNow(), revision: 3 } });
    await click("room-pay-agree");
    expect(at("limits").map((r) => r.body)).toEqual([{ roomId: "r1", segmentId: "s1", totalLimit: 240, perCallLimit: 30, termsHash: "h3" }]);
    expect(byId("room-pay-confirm")).toBeNull();
  });

  it("付款停下來才請人接著付，可以收起；從沒人付過的房間不出現", async () => {
    const { panels, push } = await start(none);
    expect(byId("room-pay-dropped")).toBeNull();
    await push({ ...none, revision: 2, ai: { status: "ready" }, segment: { segmentId: "s2", mode: "host_pays", status: "active", payers: [{ memberId: "yu", isSelf: false }] } });
    await push({ ...none, revision: 3 });
    expect(byId("room-pay-dropped")!.textContent).toContain("有人支付積分，就能接著用 AI");
    await click(button("關閉"));
    expect(byId("room-pay-dropped")).toBeNull();
    // 只說一次；想接手的人從成員面板付
    await push({ ...none, revision: 4, ai: { status: "ready" }, segment: { segmentId: "s3", mode: "host_pays", status: "active", payers: [{ memberId: "yu", isSelf: false }] } });
    await push({ ...none, revision: 5 });
    expect(byId("room-pay-dropped")).toBeNull();
    panels.value.open("members"); await flush();
    await click("room-payment");
    expect(byId("pay-submit")).not.toBeNull();
  });

  it("等付款的人確認時，其他人看得出是 AI 停了、遊戲照常，沒有要按的東西", async () => {
    await start({ ...none, ai: { status: "waiting_payer" }, segment: { segmentId: "s2", mode: "host_pays", status: "active", payers: [{ memberId: "yu", isSelf: false }] } });
    expect(byId("room-pay-waiting")!.textContent).toContain("AI 暫停中，遊戲照常進行");
    expect(byId("room-pay-waiting")!.textContent).toContain("等小羽確認積分上限");
    expect(byId("room-pay-waiting")!.querySelector("button")).toBeNull();
  });
});
