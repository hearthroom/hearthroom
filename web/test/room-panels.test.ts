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
    // 舞台認得、這一版還沒有的面板：說做不到，不開一張空的
    expect(panels.value.open("payment")).toBe(false);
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
  it("總開關關著且非成員（兩邊都 404）：整塊不出現，也不出現錯誤訊息", async () => {
    setRoomsForTest(false);
    replies["GET /me/room-reports"] = { status: 404, body: { error: "not_found" } };
    replies["GET /me/recent-rooms"] = { status: 404, body: { error: "not_found" } };
    await mount(MyCardReports);
    expect(text()).not.toContain("房間裡的檢舉");
    expect(byId("recent-open")).toBeNull();
    expect(document.querySelector(".notice--error")).toBeNull();
  });
  it("總開關關著但仍在可檢舉期限內：顯示入口且能離開後再檢舉", async () => {
    setRoomsForTest(false);
    replies["GET /me/room-reports"] = { body: { items: [], hasNext: false } };
    replies["POST /rooms/K7WM2QHX4T/reports"] = { status: 201, body: { stored: true } };
    await mount(MyCardReports);
    expect(text()).toContain("房間裡的檢舉");
    expect(byId("recent-open")).not.toBeNull();
    await click("recent-open");
    await click([...document.querySelectorAll<HTMLElement>(".room-row")].find((r) => r.textContent!.includes("米糰"))!);
    await pick("spam");
    await click("report-send");
    const sent = requests.find((r) => r.method === "POST")!.body;
    expect(sent).toMatchObject({ reportTarget: "rpt_x", reason: "spam" });
    expect(sent.targetMemberId).toBeUndefined();
  });
  it("總開關關著且房間已過期、但有檢舉紀錄：顯示結果，不顯示離開後再檢舉，無錯誤訊息", async () => {
    setRoomsForTest(false);
    replies["GET /me/room-reports"] = { body: { items: [{ id: "r2", reason: "abuse", createdAt: 1_766_664_840_000, closedAt: 1_766_665_000_000, result: "upheld", cardName: "狼人殺" }], hasNext: false } };
    replies["GET /me/recent-rooms"] = { status: 404, body: { error: "not_found" } };
    await mount(MyCardReports);
    expect(text()).toContain("房間裡的檢舉");
    expect(text()).toContain("狼人殺");
    expect(byId("recent-open")).toBeNull();
    expect(document.querySelector(".notice--error")).toBeNull();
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
  const none = { revision: 1, available: true, ai: { status: "needs_payer" }, funding: null, mine: null };
  const by = (memberId: string, isSelf: boolean) => ({ mode: "host", payers: [{ memberId, isSelf }] });
  const mineNow = (more = {}, over = {}) => ({ revision: 2, available: true, ai: { status: "ready" }, funding: by("kai", true), mine: { paymentId: "p1", status: "active", pauseReason: null, endReason: null, creditLimit: null, spent: null, latestEndAt: null, ...more }, ...over });
  const others = (revision: number, status = "ready") => ({ ...none, revision, ai: { status }, funding: by("yu", false) });
  const paused = (pauseReason: string, more = {}) => mineNow({ status: "paused", pauseReason, ...more }, { ai: { status: "payer_short" } });
  const at = (path: string) => requests.filter((r) => r.path.startsWith(`/room-funding/${path}`));
  let funding: Record<string, unknown>;
  async function start(first: Record<string, unknown>, self = "kai") {
    await loadRoomsMessages("zh-Hant");
    funding = first;
    replies["GET /room-funding/state"] = () => ({ body: funding });
    const { host } = fakeHost({ ...room(self), funding: { roomId: "r1", revision: 1 } });
    const panels = await mount(RoomPanels, { host });
    const push = async (next: Record<string, unknown>) => { funding = next; host.state = { ...host.state!, funding: { roomId: "r1", revision: Number(next.revision) } }; await flush(); };
    const shut = async (aiOff: boolean) => { host.state = { ...host.state!, aiOff }; await flush(); };
    return { panels, push, shut, host };
  }
  const type = async (value: string) => { const e = byId("pay-limit") as HTMLInputElement; e.value = value; e.dispatchEvent(new Event("input", { bubbles: true })); await flush(); };

  it("房間沒有這回事：成員面板沒有這一列，也不打計費伺服器", async () => {
    const panels = await mount(RoomPanels, { host: fakeHost(room("kai")).host });
    panels.value.open("members"); await flush();
    expect(byId("room-payment")).toBeNull();
    expect(panels.value.open("payment")).toBe(false);
    expect(at("")).toEqual([]);
  });

  it("站方關掉房間裡的 AI：不能再開始支付，開著的支付面板收掉；打開後照舊", async () => {
    const { panels, shut } = await start(none);
    panels.value.open("members"); await flush();
    await click("room-payment");
    expect(byId("pay-submit")).not.toBeNull();
    await shut(true);
    expect(byId("pay-submit")).toBeNull();
    panels.value.open("members"); await flush();
    expect(byId("room-payment")!.textContent).toContain("目前無法使用 AI");
    await click("room-payment");
    expect(byId("pay-submit")).toBeNull();
    await shut(false);
    await click("room-payment");
    expect(byId("pay-submit")).not.toBeNull();
  });

  it("站方關掉時正在支付的人：還是能停止", async () => {
    const { panels, shut } = await start(mineNow());
    await shut(true);
    panels.value.open("members"); await flush();
    await click("room-payment");
    expect(byId("payment-stop")).not.toBeNull();
  });

  it("從成員面板支付：一句說明、一顆按鈕，沒有任何數字", async () => {
    const { panels } = await start(none);
    panels.value.open("members"); await flush();
    expect(byId("room-payment")!.textContent).toContain("目前沒有人支付");
    await click("room-payment");
    const panel = byId("pay-submit")!.closest(".room-panel")!;
    expect(panel.textContent).toContain("房間裡的 AI 回覆由你支付積分，和平常聊天一樣，回覆一則扣一則。隨時可以停止。");
    expect(panel.textContent).not.toMatch(/\d/);
    expect(panel.querySelectorAll("button, input")).toHaveLength(1);
    replies["POST /room-funding/start"] = () => ({ body: mineNow() });
    await click("pay-submit");
    expect(at("start").map((r) => r.body)).toEqual([{ roomId: "r1", mode: "host", termsVersion: "2026-12-26", creditLimit: null }]);
    expect(byId("pay-submit")).toBeNull();
    expect(text()).toContain("AI 積分由你支付");
  });

  it("積分不足：說平常聊天那句話，給儲值，也說別人可以支付", async () => {
    const { panels } = await start(none);
    panels.value.open("payment"); await flush();
    replies["POST /room-funding/start"] = () => ({ status: 402, body: { error: "insufficient_credits" } });
    await click("pay-submit");
    expect(text()).toContain("目前積分不足以產生回覆，也可以由房間裡的其他人支付。");
    expect(byId("pay-topup")!.textContent).toBe("儲值");
  });

  it("沒收到回應再按一次用同一把鍵；伺服器說不行之後換新的", async () => {
    const { panels } = await start(none);
    panels.value.open("payment"); await flush();
    const keys: string[] = [];
    const answer = (status: number, error: string) => { replies["POST /room-funding/start"] = () => ({ status, body: { error } }); };
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => { const k = new Headers(init?.headers).get("Idempotency-Key"); if (k) keys.push(k); return real(url, init); });
    answer(503, "temporarily_unavailable"); await click("pay-submit");
    panels.value.open("members"); await flush();
    expect(byId("pay-submit")).toBeNull();
    panels.value.open("payment"); await flush();
    await click("pay-submit");
    answer(409, "idempotency_conflict"); await click("pay-submit"); await click("pay-submit");
    expect([keys[0] === keys[1], keys[1] === keys[2], keys[2] === keys[3]]).toEqual([true, true, false]);
  });

  it("別人先付了：面板收起來，不說失敗", async () => {
    const { panels } = await start(none);
    panels.value.open("payment"); await flush();
    replies["POST /room-funding/start"] = () => ({ status: 409, body: { error: "room_funding_taken" } });
    funding = others(3);
    await click("pay-submit");
    expect(byId("pay-submit")).toBeNull();
    expect(text()).toContain("AI 積分由小羽支付，你不用付");
    expect(text()).not.toContain("請再試一次");
  });

  it("自己支付：按停止就停，不再問；停了說用了多少", async () => {
    const { panels } = await start(mineNow());
    panels.value.open("payment"); await flush();
    expect(text()).toContain("結束後顯示");
    expect(byId("payment-limit")!.textContent).toContain("未設定");
    replies["POST /room-funding/stop"] = () => ({ body: { ...none, revision: 3, mine: { ...mineNow().mine, status: "ended", endReason: "stopped", spent: 214 } } });
    const wallet = vi.spyOn(useSession(), "refreshWallet").mockResolvedValue(undefined as never);
    await click("payment-stop");
    expect(at("stop").map((r) => r.body)).toEqual([{ roomId: "r1", paymentId: "p1" }]);
    expect(wallet).toHaveBeenCalledTimes(1);
    expect(byId("payment-stop")).toBeNull();
    expect(text()).toContain("你在這個房間用了 214 積分");
    expect(byId("room-pay-dropped")).toBeNull();
  });

  it("花費還不能說的卡，停了只說已停止", async () => {
    const { panels } = await start(mineNow());
    panels.value.open("payment"); await flush();
    replies["POST /room-funding/stop"] = () => ({ body: { ...none, revision: 3, mine: { ...mineNow().mine, status: "ended", endReason: "stopped" } } });
    await click("payment-stop");
    expect(text()).toContain("已停止支付");
  });

  it("上限選填：填數字就設，清空就不設；填錯按不下去", async () => {
    const { panels } = await start(mineNow());
    panels.value.open("payment"); await flush();
    await click("payment-limit");
    for (const bad of ["0", "abc", "1.5"]) { await type(bad); expect((byId("pay-submit") as HTMLButtonElement).disabled).toBe(true); }
    await type("300");
    replies["POST /room-funding/start"] = () => ({ body: mineNow({ paymentId: "p2", creditLimit: 300 }, { revision: 3 }) });
    await click("pay-submit");
    // 存好回到上一張，看得到新的上限
    expect(byId("payment-limit")!.textContent).toContain("300 積分");
    await click("payment-limit");
    expect((byId("pay-limit") as HTMLInputElement).value).toBe("300");
    await type("");
    replies["POST /room-funding/start"] = () => ({ body: mineNow({ paymentId: "p3" }, { revision: 4 }) });
    await click("pay-submit");
    expect(at("start").map((r) => r.body.creditLimit)).toEqual([300, null]);
    expect(byId("payment-limit")!.textContent).toContain("未設定");
  });

  it("按下由我支付之前與支付中，都能另開分頁看積分說明，不離開房間", async () => {
    const { panels } = await start(mineNow());
    panels.value.open("payment"); await flush();
    const link = byId("payment-about") as HTMLAnchorElement;
    expect(new URL(link.href).pathname).toBe("/room-credits");
    expect(link.target).toBe("_blank");
    app!.unmount(); document.body.innerHTML = "";
    const next = await start(none);
    next.panels.value.open("payment"); await flush();
    expect(new URL((byId("pay-about") as HTMLAnchorElement).href).pathname).toBe("/room-credits");
  });

  it("上限不夠下一則：本人看到調整上限；還是不夠會再說一次", async () => {
    await start(paused("limit", { creditLimit: 300 }));
    expect(byId("room-pay-limit")!.textContent).toContain("你設的積分上限不夠下一則回覆，調高或取消上限就能繼續。");
    await click("room-pay-main");
    await type("310");
    replies["POST /room-funding/start"] = () => ({ body: { ...paused("limit", { creditLimit: 310, paymentId: "p2" }), revision: 3 } });
    await click("pay-submit");
    expect(byId("pay-limit")).toBeNull();
    expect(byId("room-pay-limit")).not.toBeNull();
    await click("room-pay-close");
    expect(byId("room-pay-limit")).toBeNull();
  });

  it("積分不夠下一則：本人看到儲值，收得起來，原因與停止支付仍在面板裡；補了積分就收掉", async () => {
    const { panels, push } = await start(paused("credits"));
    const bar = byId("room-pay-credits")!;
    expect(bar.textContent).toContain("AI 暫停中");
    // 有些遊戲沒有 AI 就走不下去，不能說遊戲會繼續
    expect(bar.textContent).not.toContain("照常");
    expect(bar.textContent).toContain("目前積分不足以產生這次回覆。");
    expect(bar.querySelector("a")!.textContent).toBe("儲值");
    await click("room-pay-close");
    expect(byId("room-pay-credits")).toBeNull();
    panels.value.open("payment"); await flush();
    expect(byId("payment-paused")!.textContent).toBe("目前積分不足以產生這次回覆。");
    expect(byId("payment-topup")!.textContent).toBe("儲值");
    expect(byId("payment-stop")).not.toBeNull();
    await push(mineNow({}, { revision: 3 }));
    expect(byId("payment-paused")).toBeNull();
    expect(byId("room-pay-credits")).toBeNull();
  });

  it("支付的人暫停時，別人只知道 AI 暫停，可以接手；不說是誰、為什麼", async () => {
    const { panels } = await start(others(1, "payer_short"));
    const bar = byId("room-pay-dropped")!;
    expect(bar.textContent).toContain("有人支付積分，就能接著用 AI");
    expect(bar.textContent).not.toContain("小羽");
    panels.value.open("members"); await flush();
    expect(byId("room-payment")!.textContent).toContain("AI 暫停中");
    await click("room-payment");
    expect(byId("pay-submit")).not.toBeNull();
  });

  it("恢復後又暫停：沒有收起過的人會再看到，收起過的不會", async () => {
    const { push } = await start(others(1, "payer_short"));
    await push(others(2));
    expect(byId("room-pay-dropped")).toBeNull();
    await push(others(3, "payer_short"));
    expect(byId("room-pay-dropped")).not.toBeNull();
    await click("room-pay-close");
    await push(others(4));
    await push(others(5, "payer_short"));
    expect(byId("room-pay-dropped")).toBeNull();
  });

  it.each(["credits", "limit"])("站方關掉房間的 AI：暫停中（%s）的支付者不再被叫去補，只說 AI 不能用，仍可停止；開回來再說原因", async (reason) => {
    const { panels, shut } = await start(paused(reason, { creditLimit: 300 }));
    expect(byId(`room-pay-${reason}`)).not.toBeNull();
    await shut(true);
    expect(byId(`room-pay-${reason}`)).toBeNull();
    panels.value.open("payment"); await flush();
    expect(byId("payment-paused")!.textContent).toBe("目前無法使用 AI");
    expect(byId("payment-topup")).toBeNull();
    expect(byId("payment-stop")).not.toBeNull();
    expect(byId("payment-limit")!.tagName).not.toBe("BUTTON");
    expect(byId("payment-limit")!.textContent).toContain("300 積分");
    await shut(false);
    expect(byId("payment-limit")!.tagName).toBe("BUTTON");
    expect(byId(`room-pay-${reason}`)).not.toBeNull();
  });

  it("剛關掉、通知還沒到時按由我支付：面板收起來，說 AI 不能用", async () => {
    const { panels } = await start(none);
    panels.value.open("payment"); await flush();
    replies["POST /room-funding/start"] = () => ({ status: 403, body: { error: "room_funding_unavailable" } });
    await click("pay-submit");
    expect(byId("pay-submit")).toBeNull();
    expect(document.querySelector(".toast")!.textContent).toContain("目前無法使用 AI");
  });

  it("正在改上限時站方關掉：回到支付面板，不留一張按了沒用的", async () => {
    const { panels, shut } = await start(mineNow());
    panels.value.open("payment"); await flush();
    await click("payment-limit");
    await shut(true);
    expect(byId("pay-limit")).toBeNull();
    expect(byId("payment-stop")).not.toBeNull();
  });

  describe("平均分攤", () => {
    const BOTH = ["host", "split"];
    const shares = (ids: string[]) => ({ mode: "split", payers: ids.map((memberId) => ({ memberId, isSelf: memberId === "kai" })) });
    const open = { ...none, modes: BOTH };
    const mine = (more = {}) => ({ paymentId: "s1", mode: "split", status: "active", stopRequested: false, pauseReason: null, endReason: null, creditLimit: 500, spent: 42, latestEndAt: "2026-12-26T14:14:00Z", ...more });
    const sharing = (revision: number, ids = ["yu", "kai", "mi"], more = {}, over = {}) => ({ revision, available: true, modes: BOTH, ai: { status: "ready" }, funding: ids.length ? shares(ids) : null, mine: mine(more), ...over });
    const stopping = (revision: number, more = {}, over = {}) => sharing(revision, ["yu", "kai"], { status: "stopping", stopRequested: true, ...more }, over);
    const payment = async (first: Record<string, unknown>) => { const now = await start(first); now.panels.value.open("payment"); await flush(); return now; };
    const shown = () => byId("room-panel")!.textContent!.replace(/\s+/g, " ");
    const page = (mode: string) => byId(`pay-page-${mode}`)!;
    const bodies = () => at("start").map((r) => r.body);
    const go = () => byId("pay-submit")!.querySelector(".pay__go > span:not([aria-hidden])")!.textContent;
    const head = () => document.querySelector(".sheet__title")!.textContent!.trim();
    const RULES = ["中途離開房間或停止分攤，仍會支付到這一局結束。", "其他分攤的人積分不夠或到上限時，你分攤的積分會變多。", "積分上限只能在開始前設定，開始後只能調高或取消。"];

    const expectCreditsLink = (root: ParentNode, id: string) => {
      const link = root.querySelector<HTMLAnchorElement>(`a[data-testid="${id}"]`)!;
      expect(new URL(link.href).pathname).toBe("/room-credits");
      expect(link.target).toBe("_blank");
      expect(link.relList.contains("noopener")).toBe(true);
    };

    function delayRead() {
      let release!: () => void;
      const wait = new Promise<void>((done) => { release = done; });
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (String(url).includes("/room-funding/state")) await wait;
        return fakeFetch(url, init);
      });
      return release;
    }

    it("成員面板也等重連，再按最新狀態進付款明細", async () => {
      const { panels, push } = await start(open);
      panels.value.open("members"); await flush();
      const release = delayRead();
      await push(sharing(2));
      await click("room-payment");
      expect(byId("pay-submit")).toBeNull();
      release(); await flush();
      expect(byId("payment-stop")).not.toBeNull();
    });

    it("重連早按支付：等本人狀態後直接進分攤，重複點擊只開一次", async () => {
      const release = delayRead();
      const { panels } = await start(sharing(2));
      const first = panels.value.open("payment"), again = panels.value.open("payment");
      await flush();
      expect(byId("payment-stop")).toBeNull();
      release();
      expect(await Promise.all([first, again])).toEqual([true, true]);
      await flush();
      expect(byId("payment-stop")).not.toBeNull();
      expect(at("state")).toHaveLength(1);
    });

    it.each(["join", "limit", "stop"])("重連早按 %s：同版次也要等新狀態，只送一次", async (act) => {
      const first = act === "join" ? { ...none, modes: ["split"] } : sharing(2);
      const { push } = await payment(first);
      if (act === "limit") { await click("payment-limit"); await type("600"); }
      const release = delayRead();
      await push(first);
      const path = act === "stop" ? "stop" : "start";
      replies["POST /room-funding/" + path] = () => ({ body: act === "stop" ? stopping(3) : sharing(3) });
      const button = byId(act === "stop" ? "payment-stop" : "pay-submit")!;
      button.click(); button.click(); await flush();
      expect(at(path)).toHaveLength(0);
      release(); await flush();
      expect(at(path)).toHaveLength(1);
      expect(at(path)[0]!.body).toMatchObject(act === "stop" ? { paymentId: "s1" } : { mode: "split", creditLimit: act === "limit" ? 600 : null });
    });

    it("重連等待中付款已換人，不送舊的上限", async () => {
      const { push } = await payment(sharing(2));
      await click("payment-limit"); await type("600");
      const release = delayRead();
      await push(sharing(3, ["kai"], { paymentId: "new" }));
      await click("pay-submit"); release(); await flush();
      expect(at("start")).toHaveLength(0);
    });

    it("重連等待逾時只提示一次，遲到的本人狀態不補送", async () => {
      const { push } = await payment(sharing(2));
      const release = delayRead();
      await push(sharing(2));
      vi.useFakeTimers();
      try {
        byId("payment-stop")!.click();
        await vi.advanceTimersByTimeAsync(5000);
        expect(text()).toContain("這次沒有成功");
        release(); await vi.advanceTimersByTimeAsync(100);
        expect(at("stop")).toHaveLength(0);
      } finally { vi.useRealTimers(); }
    });

    it("只有平均分攤：直接是參與分攤，三件事都在按鈕之前，不用再點開", async () => {
      await payment({ ...none, modes: ["split"] });
      expect(head()).toBe("參與分攤");
      expect(document.querySelector("[role=radiogroup]")).toBeNull();
      for (const rule of RULES) expect(shown()).toContain(rule);
      expect(shown().indexOf(RULES[2]!)).toBeLessThan(shown().lastIndexOf("參與分攤"));
      expectCreditsLink(document, "pay-about");
      await type("300");
      replies["POST /room-funding/start"] = () => ({ body: sharing(2, ["kai"], { creditLimit: 300 }) });
      await click("pay-submit");
      expect(bodies()).toEqual([{ roomId: "r1", mode: "split", termsVersion: "2026-12-26-v2", creditLimit: 300 }]);
    });

    it("兩種都有：並排給他選，先停在房主支付；方向鍵切得過去，沒選的那一頁點不到", async () => {
      await payment(open);
      expect(head()).toBe("AI 積分");
      const [host, split] = ["host", "split"].map((m) => byId(`pay-mode-${m}`)!);
      expect([host!.textContent, split!.textContent]).toEqual(["房主支付", "平均分攤"]);
      expect(host!.getAttribute("aria-checked")).toBe("true");
      expect([page("host").hasAttribute("inert"), page("split").hasAttribute("inert")]).toEqual([false, true]);
      expect(go()).toBe("由我支付");
      host!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); await flush();
      expect(document.activeElement).toBe(split);
      expect([page("host").hasAttribute("inert"), page("split").hasAttribute("inert")]).toEqual([true, false]);
      expect(go()).toBe("參與分攤");
      // 在分攤填過的上限不會跟著房主支付送出去
      await type("300");
      await click(host!);
      replies["POST /room-funding/start"] = () => ({ body: { ...mineNow({ mode: "host" }), modes: BOTH } });
      await click("pay-submit");
      expect(bodies()).toEqual([{ roomId: "r1", mode: "host", termsVersion: "2026-12-26", creditLimit: null }]);
    });

    it("只有一人支付的舊計費端拒絕分攤，表單顯示失敗並允許改選", async () => {
      await payment(open);
      await click("pay-mode-split");
      replies["POST /room-funding/start"] = () => ({ status: 400, body: { error: "invalid_request" } });
      await click("pay-submit");
      expect(text()).toContain("這次沒有成功，請再試一次");
      await click("pay-mode-host");
      expect(go()).toBe("由我支付");
    });

    it("加入後留在 AI 積分，看得到誰在分攤、用了多少、最晚到幾點，沒有別人的花費", async () => {
      await payment(open);
      await click("pay-mode-split");
      expectCreditsLink(page("split"), "pay-about");
      replies["POST /room-funding/start"] = () => ({ body: sharing(2) });
      await click("pay-submit");
      expect(byId("pay-submit")).toBeNull();
      expectCreditsLink(document, "payment-about");
      expect(byId("payment-payers")!.textContent).toBe("小羽、米糰和阿凱（你）");
      expect(byId("payment-sum")!.textContent).toContain("42 積分");
      expect(byId("payment-sum")!.textContent).toContain("最晚結束");
      expect(byId("payment-stop")!.textContent).toBe("停止分攤");
      expect(document.querySelector(".room-toast")).toBeNull();
    });

    it("成員面板寫誰在分攤：兩個人以上、只有一位別人、只剩自己", async () => {
      const { panels, push } = await start({ ...open, revision: 1, ai: { status: "ready" }, funding: shares(["yu", "mi"]) });
      panels.value.open("members"); await flush();
      const note = () => byId("room-payment")!.querySelector("small")!.textContent;
      expect(note()).toBe("由小羽和米糰平均分攤");
      await push({ ...open, revision: 2, ai: { status: "ready" }, funding: shares(["yu"]) });
      expect(note()).toBe("目前由小羽分攤");
      await push({ ...open, revision: 3, ai: { status: "ready" }, funding: shares(["離開的人"]) });
      expect(note()).toBe("平均分攤");
      await push(sharing(4, ["kai"]));
      expect(note()).toBe("目前只有你在分攤");
      await push(stopping(5));
      expect(note()).toBe("這一局結束後停止分攤");
      // 別人在分攤、AI 沒停：不跳橫條
      expect(byId("room-pay-dropped")).toBeNull();
    });

    it("只剩自己時在面板裡說清楚，有人加入就不說", async () => {
      const { push } = await payment(sharing(1, ["kai"]));
      expect(byId("payment-alone")!.textContent).toBe("目前只有你在分攤，AI 回覆的積分都由你支付。");
      await push(sharing(2, ["kai", "yu"]));
      expect(byId("payment-alone")).toBeNull();
    });

    it("停止：面板留著，說付到這一局結束；不能只改上限，可以重新加入並帶原本的上限", async () => {
      await payment(sharing(1));
      replies["POST /room-funding/stop"] = () => ({ body: stopping(2) });
      byId("payment-stop")!.focus();
      await click("payment-stop");
      // 按的那顆不見了，焦點留在面板裡
      expect(byId("room-panel")!.contains(document.activeElement)).toBe(true);
      expect(byId("payment-stopping")!.textContent).toBe("這一局結束後停止分攤，結束前仍會繼續支付。");
      expect(byId("payment-stop")).toBeNull();
      expect(byId("payment-limit")!.tagName).not.toBe("BUTTON");
      expect(byId("payment-limit")!.textContent).toContain("500 積分");
      await click("payment-rejoin");
      expect(head()).toBe("參與分攤");
      for (const rule of RULES) expect(shown()).toContain(rule);
      expect((byId("pay-limit") as HTMLInputElement).value).toBe("500");
      replies["POST /room-funding/start"] = () => ({ body: sharing(3) });
      await click("pay-submit");
      expect(bodies()).toMatchObject([{ mode: "split", creditLimit: 500 }]);
      expect(byId("payment-stop")).not.toBeNull();
      expect(byId("payment-stopping")).toBeNull();
    });

    it("調整上限只能調高或取消：調低當場說明、送不出去；伺服器退回時說同一句", async () => {
      await payment(sharing(1));
      await click("payment-limit");
      const submit = () => byId("pay-submit") as HTMLButtonElement;
      await type("6");
      expect(submit().disabled).toBe(true);
      expect(byId("pay-limit-locked")).toBeNull();
      await type("499");
      expect(byId("pay-limit-locked")!.textContent).toBe("這一局不能新增或調低上限，已設的上限只能調高或取消。");
      expect(byId("pay-limit")!.getAttribute("aria-invalid")).toBe("true");
      expect(submit().disabled).toBe(true);
      await type("600");
      expect(byId("pay-limit-locked")).toBeNull();
      replies["POST /room-funding/start"] = () => ({ status: 409, body: { error: "room_funding_limit_locked" } });
      await click("pay-submit");
      expect(byId("pay-limit-locked")).not.toBeNull();
      await type("");
      expect(byId("pay-limit-locked")).toBeNull();
      replies["POST /room-funding/start"] = () => ({ body: sharing(2, ["yu", "kai"], { creditLimit: null }) });
      await click("pay-submit");
      expect(bodies().map((b) => [b.mode, b.creditLimit])).toEqual([["split", 600], ["split", null]]);
      // 取消以後中途不能再設
      expect(byId("payment-limit")!.tagName).not.toBe("BUTTON");
      expect(byId("payment-limit")!.textContent).toContain("未設定");
    });

    it("停止還在路上時不能改上限或改付法；換一台裝置停了，開著的上限表單也收回，免得存一次就又加入", async () => {
      const { push } = await payment(sharing(1));
      const real = globalThis.fetch;
      let answer = () => {};
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { if (String(url).includes("/stop")) await new Promise<void>((done) => { answer = done; }); return real(url, init); });
      replies["POST /room-funding/stop"] = () => ({ body: stopping(2) });
      await click("payment-stop");
      expect([byId("payment-limit"), byId("payment-takeover")].map((b) => (b as HTMLButtonElement).disabled)).toEqual([true, true]);
      answer(); await flush();
      expect(byId("payment-stopping")).not.toBeNull();
      await push(sharing(3));
      await click("payment-limit");
      expect(byId("pay-limit")).not.toBeNull();
      await push(stopping(4));
      expect(byId("pay-limit")).toBeNull();
      expect(byId("payment-stopping")).not.toBeNull();
    });

    it("等自動重試時版次前進，重試結果不明再按仍沿用最後送出的鍵與原文", async () => {
      const { push } = await payment(open);
      const real = globalThis.fetch;
      const sent: Array<{ key: string; body: string }> = [];
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
        const key = new Headers(init?.headers).get("Idempotency-Key");
        if (key) {
          sent.push({ key, body: String(init?.body) });
          if (sent.length === 3) return Promise.reject(new TypeError("offline"));
          replies["POST /room-funding/start"] = sent.length === 1
            ? { status: 409, body: { error: "room_funding_not_ready" } }
            : { status: sent.length === 2 ? 503 : 408, body: {} };
        }
        return real(url, init);
      });
      await click("pay-submit");
      await push({ ...open, revision: 2 });
      await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 3000 });
      await flush();
      await click("pay-submit");
      await click("pay-submit");
      await click("pay-submit");
      expect(sent).toHaveLength(5);
      expect(sent).toEqual(Array(5).fill(sent[0]));
    });

    it.each(["refused", "revision", "success"])("結果不明後 %s 使原鍵失效，切回全付真正生效", async (outcome) => {
      const { push } = await payment(open);
      const real = globalThis.fetch, keys: string[] = [];
      const applied = new Set<string>();
      let active = "";
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
        const key = new Headers(init?.headers).get("Idempotency-Key");
        if (key) {
          keys.push(key);
          const mode = JSON.parse(String(init?.body)).mode;
          if (keys.length === 2 && outcome === "refused") {
            replies["POST /room-funding/start"] = { status: 409, body: { error: "room_funding_limit_locked" } };
          } else {
            if (!applied.has(key)) { applied.add(key); active = mode; }
            replies["POST /room-funding/start"] = keys.length === 1
              ? { status: 503, body: { error: "temporarily_unavailable" } }
              : { body: mode === "split" ? sharing(3) : mineNow({ mode }, { revision: 4, modes: BOTH }) };
          }
        }
        return real(url, init);
      });
      await click("pay-submit");
      if (outcome === "revision") await push({ ...open, revision: 2 });
      else {
        await click("pay-mode-split"); await click("pay-submit");
        if (outcome === "success") {
          expect(active).toBe("split");
          await click("payment-takeover");
        } else await click("pay-mode-host");
      }
      await click("pay-submit");
      expect(keys).toHaveLength(outcome === "revision" ? 2 : 3);
      expect(keys.at(-1)).not.toBe(keys[0]);
      expect(active).toBe("host");
      expect(applied.size).toBe(outcome === "success" ? 3 : 2);
    });

    it("送出途中欄位鎖住，看到的就是送出的；沒收到回應時，換另一種試過再換回來仍用原本那把鍵", async () => {
      await payment(open);
      await click("pay-mode-split");
      await type("500");
      const keys: string[] = [], real = globalThis.fetch;
      let answer = () => {};
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { const k = new Headers(init?.headers).get("Idempotency-Key"); if (k) { keys.push(k); if (keys.length === 1) await new Promise<void>((done) => { answer = done; }); } return real(url, init); });
      replies["POST /room-funding/start"] = () => ({ status: 503, body: { error: "temporarily_unavailable" } });
      await click("pay-submit");
      expect((byId("pay-limit") as HTMLInputElement).readOnly).toBe(true);
      answer(); await flush();
      expect((byId("pay-limit") as HTMLInputElement).readOnly).toBe(false);
      await click("pay-mode-host"); await click("pay-submit");
      await click("pay-mode-split"); await click("pay-submit");
      expect(keys[1]).not.toBe(keys[0]);
      expect(keys[2]).toBe(keys[0]);
    });

    it("表單開著時少了一種付法：沒選的那種當場拿掉；選中的那種沒了就收起，不默默換成另一種", async () => {
      const { push } = await payment({ ...open, revision: 1 });
      await click("pay-mode-split");
      await type("500");
      await push({ ...open, revision: 2, modes: ["split"] });
      expect([byId("pay-mode-host"), byId("pay-page-host")]).toEqual([null, null]);
      expect([(byId("pay-limit") as HTMLInputElement).value, go()]).toEqual(["500", "參與分攤"]);
      await push({ ...open, revision: 3, modes: ["host"] });
      expect(byId("pay-submit")).toBeNull();
      expect(at("start")).toEqual([]);
    });

    it("停止之後 AI 才因為沒人付停下：橫條、成員面板和 AI 積分都說暫停，主要動作是重新加入；自己一按就停的不跳橫條", async () => {
      const alone = (revision: number, more = {}) => stopping(revision, more, { ai: { status: "needs_payer" }, funding: null });
      const { panels, push } = await start(stopping(1));
      expect(byId("room-pay-dropped")).toBeNull();
      await push(alone(2, { pauseReason: "credits" }));
      expect(byId("room-pay-dropped")!.textContent).toContain("有人支付積分，就能接著用 AI");
      expect(byId("room-pay-main")!.textContent).toBe("參與分攤");
      panels.value.open("members"); await flush();
      expect(byId("room-payment")!.querySelector("small")!.textContent).toBe("AI 暫停中");
      await click("room-payment");
      expect(byId("payment-stalled")!.textContent).toContain("AI 暫停中");
      // 只儲值不會恢復，不把他帶去花錢
      expect(byId("payment-topup")).toBeNull();
      expect(byId("payment-rejoin")!.classList.contains("btn--primary")).toBe(true);
      await click("payment-rejoin");
      expect((byId("pay-limit") as HTMLInputElement).value).toBe("500");
      await push(stopping(3));
      expect(byId("room-pay-dropped")).toBeNull();
    });

    it("其實加入了、回應沒收到：狀態更新後換成 AI 積分面板，不會無聲關掉", async () => {
      const { push } = await payment({ ...open, revision: 1 });
      await click("pay-mode-split");
      replies["POST /room-funding/start"] = () => ({ status: 503, body: { error: "temporarily_unavailable" } });
      await click("pay-submit");
      await push(sharing(2));
      expect(byId("pay-submit")).toBeNull();
      expect(byId("payment-stop")!.textContent).toBe("停止分攤");
    });

    it("自己的上限已經不夠時改成全付：要調高或取消才送得出去，不會一按就讓全房停住", async () => {
      await payment(sharing(1, ["yu"], { status: "paused", pauseReason: "limit" }));
      await click("payment-takeover");
      const submit = () => byId("pay-submit") as HTMLButtonElement;
      expect(submit().disabled).toBe(true);
      expect(shown()).toContain("你設的積分上限不夠下一則回覆，調高或取消上限就能繼續。");
      await type("600");
      expect(submit().disabled).toBe(false);
      await type("");
      expect(submit().disabled).toBe(false);
    });

    it("離開的人還在一起付：名字留著，不寫成只有一個人在分攤；沒見過的人就不列名單", async () => {
      const { panels, push, host } = await start(sharing(1, ["yu", "kai"]));
      const note = () => byId("room-payment")!.querySelector("small")!.textContent;
      host.state = { ...host.state!, members: host.state!.members.filter((m) => m.id !== "yu") }; await flush();
      panels.value.open("members"); await flush();
      expect(note()).toBe("由小羽和阿凱（你）平均分攤");
      await push(sharing(2, ["沒見過", "kai"]));
      expect(note()).toBe("平均分攤");
      await click("room-payment");
      expect(byId("payment-payers")).toBeNull();
    });

    it("沒設過上限的人重新加入：不給上限欄位", async () => {
      await payment(stopping(1, { creditLimit: null }));
      await click("payment-rejoin");
      expect(byId("pay-limit")).toBeNull();
      expect(shown()).toContain(RULES[0]);
    });

    it.each([["credits", "你的積分不夠下一則回覆，目前由其他分攤成員支付。儲值補足後會自動恢復分攤。", "payment-topup"], ["limit", "你設的積分上限不夠下一則回覆，目前由其他分攤成員支付。調高或取消上限就會恢復分攤。", "payment-adjust"]])("自己付不出來（%s）、別人照付：不跳橫條，原因和能做的事在面板裡", async (pauseReason, why, button) => {
      const { push } = await payment(sharing(1, ["yu", "mi"], { status: "paused", pauseReason }));
      expect(document.querySelector(".room-bar")).toBeNull();
      expect(byId("payment-paused")!.textContent).toBe(why);
      expect(byId("payment-payers")!.textContent).toBe("小羽和米糰");
      expect(byId(button)).not.toBeNull();
      // 大家都付不出來，AI 停了才出橫條；只剩停止的人時伺服器說的是沒有人支付，也要出
      await push(sharing(2, [], { status: "paused", pauseReason }, { ai: { status: "payer_short" }, funding: shares([]) }));
      expect(byId(`room-pay-${pauseReason}`)).not.toBeNull();
      await push(sharing(3, [], { status: "paused", pauseReason }, { ai: { status: "needs_payer" } }));
      expect(byId(`room-pay-${pauseReason}`)).not.toBeNull();
      await push(sharing(4));
      expect(document.querySelector(".room-bar")).toBeNull();
    });

    it("大家都付不出來時，沒參與的人看到可以支付，不說是誰、為什麼", async () => {
      await start({ ...open, modes: ["split"], ai: { status: "payer_short" }, funding: shares([]) });
      const bar = byId("room-pay-dropped")!;
      expect(bar.textContent).toContain("有人支付積分，就能接著用 AI");
      expect(byId("room-pay-main")!.textContent).toBe("參與分攤");
      await click("room-pay-main");
      expect(head()).toBe("參與分攤");
    });

    it("分攤的人改成由自己全付：先說停止後仍要分攤，也看得到會套用的上限；付了留在面板", async () => {
      await payment(sharing(1));
      await click("payment-takeover");
      expect(head()).toBe("由我支付");
      expect(shown()).toContain("如果你在這一局結束前離開房間或停止支付，仍會照分攤支付到這一局結束。");
      expect(shown()).not.toContain("隨時可以停止");
      expect((byId("pay-limit") as HTMLInputElement).value).toBe("500");
      expect(shown()).toContain("這個房間用到上限時，AI 會暫停。");
      // 改成一人付是新的一筆，上限可以比分攤時低
      await type("200");
      const paying = { ...mineNow({ mode: "host", creditLimit: 200 }), modes: BOTH };
      replies["POST /room-funding/start"] = () => ({ body: paying });
      await click("pay-submit");
      expect(bodies()).toEqual([{ roomId: "r1", mode: "host", creditLimit: 200, termsVersion: "2026-12-26-v2" }]);
      expect(byId("payment-stop")!.textContent).toBe("停止支付");
      // 又停止：回到分攤、付到局末，不說「已停止支付」
      replies["POST /room-funding/stop"] = () => ({ body: stopping(3, {}, { ai: { status: "needs_payer" }, funding: null }) });
      await click("payment-stop");
      // 面板開著：寫在面板裡，不用會被蓋住的提示
      expect(byId("payment-stopping")!.textContent).toBe("已停止由你一人支付，這一局結束前仍會照分攤繼續支付。");
      expect(document.querySelector(".room-toast")).toBeNull();
      expect(text()).not.toContain("已停止支付");
      expect(byId("room-pay-dropped")).toBeNull();
    });

    it("沒設上限的人改成全付：不出現上限欄位", async () => {
      await payment(sharing(1, ["yu", "kai"], { creditLimit: null }));
      await click("payment-takeover");
      expect(byId("pay-limit")).toBeNull();
    });

    it("接手的人又停了：「你不用付」的提示跟著收掉，不和暫停的橫條互相矛盾", async () => {
      const { push } = await start(sharing(1));
      const taken = { modes: BOTH, mine: mine({ status: "ended", endReason: "taken_over" }) };
      await push({ ...others(2), ...taken });
      expect(document.querySelector(".room-toast")!.textContent).toContain("你不用付");
      await push({ ...open, revision: 3, mine: taken.mine });
      expect(byId("room-pay-dropped")).not.toBeNull();
      expect(document.querySelector(".room-toast")).toBeNull();
    });

    it("別人接手全付：開著的面板收掉，只說由誰支付", async () => {
      const { push } = await payment(sharing(1));
      await click("payment-limit");
      await push({ ...others(2), modes: BOTH, mine: mine({ status: "ended", endReason: "taken_over" }) });
      expect(byId("room-panel")).toBeNull();
      expect(text()).toContain("AI 積分由小羽支付，你不用付");
    });

    it("卡片只有平均分攤：沒有「由我支付」；開關關掉後仍能停止，不能重新加入", async () => {
      const { push } = await payment(sharing(1, undefined, {}, { modes: ["split"] }));
      expect(byId("payment-takeover")).toBeNull();
      await push(sharing(2, undefined, {}, { modes: [] }));
      expect(byId("payment-stop")).not.toBeNull();
      await push(stopping(3, {}, { modes: [] }));
      expect(byId("payment-rejoin")).toBeNull();
    });
  });

  describe("本人提問（軍師）", () => {
    const tell = async (panels: any, notice: unknown) => { panels.value.asked(notice); await flush(); };
    const SAID = "個人提問的積分由你支付";

    it("別人在支付時也說清楚由自己支付；同一間房只說一次，重新整理後不再說，換一間會再說", async () => {
      const { panels } = await start(others(1));
      await tell(panels, { kind: "started" });
      expect(text()).toContain(SAID);
      app!.unmount(); document.body.innerHTML = "";
      const again = await start(others(1));
      await tell(again.panels, { kind: "started" });
      expect(text()).not.toContain(SAID);
      app!.unmount(); document.body.innerHTML = "";
      const { host } = fakeHost({ ...room("kai"), funding: { roomId: "r2", revision: 1 } });
      await tell(await mount(RoomPanels, { host }), { kind: "started" });
      expect(text()).toContain(SAID);
    });

    it("積分不夠：說平常聊天那句，給儲值；別的原因由卡片說，站上不重複", async () => {
      const opened = vi.fn(); vi.stubGlobal("open", opened);
      const { panels } = await start(others(1));
      for (const reason of ["busy", "unavailable", "network"]) { await tell(panels, { kind: "refused", reason }); expect(document.querySelector(".toast")).toBeNull(); }
      await tell(panels, { kind: "refused", reason: "credits" });
      expect(document.querySelector(".toast")!.textContent).toContain("目前積分不足以產生這次回覆。");
      await click(button("儲值"));
      expect(new URL(opened.mock.calls[0]![0]).hash).toBe("#top-up");
      // 沒問成就不算問過
      panels.value.open("members"); await flush();
      expect(byId("room-asked")).toBeNull();
    });

    it("問過的人從成員面板看得到自己的明細，沒問過的沒有這一列；寫完更新錢包", async () => {
      const wallet = vi.spyOn(useSession(), "refreshWallet").mockResolvedValue(undefined as never);
      const { panels } = await start(others(1));
      panels.value.open("members"); await flush();
      expect(byId("room-asked")).toBeNull();
      await tell(panels, { kind: "started" }); await tell(panels, { kind: "ended" });
      expect(wallet).toHaveBeenCalledTimes(1);
      replies["GET /room-funding/spending"] = () => ({ body: { total: 7, payers: [{ memberId: "kai", isSelf: true, charged: 7 }], items: [{ memberId: "kai", kind: "reply", at: "2026-12-26T01:00:00Z", credits: 7 }], nextCursor: null } });
      await click("room-asked");
      expect(byId("spending-sum")!.textContent).toContain("7 積分");
    });

    it("還不能看明細時不寫總數，免得寫成 0", async () => {
      const { panels } = await start(others(1));
      await tell(panels, { kind: "started" });
      panels.value.open("members"); await flush();
      replies["GET /room-funding/spending"] = () => ({ status: 409, body: { error: "room_funding_not_visible" } });
      await click("room-asked");
      expect(byId("spending-sum")).toBeNull();
      expect(text()).toContain("房間結束後才看得到明細。");
    });
  });

  it("停止支付後才請人接著付，可以收起；從沒人付過的房間不出現", async () => {
    const { panels, push } = await start(none);
    expect(byId("room-pay-dropped")).toBeNull();
    await push(others(2));
    await push({ ...none, revision: 3 });
    expect(byId("room-pay-dropped")!.textContent).toContain("有人支付積分，就能接著用 AI");
    await click("room-pay-close");
    expect(byId("room-pay-dropped")).toBeNull();
    // 只說一次；想接手的人從成員面板付
    await push(others(4));
    await push({ ...none, revision: 5 });
    expect(byId("room-pay-dropped")).toBeNull();
    panels.value.open("members"); await flush();
    await click("room-payment");
    expect(byId("pay-submit")).not.toBeNull();
  });

  it("明細從結束的提示進去，只列自己付的", async () => {
    const { push } = await start(mineNow());
    replies["GET /room-funding/spending"] = () => ({ body: { total: 50, payers: [{ memberId: "kai", isSelf: true, charged: 25 }, { memberId: "yu", isSelf: false, charged: 30 }], items: [{ memberId: "kai", kind: "reply", at: "2026-12-25T12:31:00Z", credits: 20 }, { memberId: "yu", kind: "retry", at: "2026-12-25T12:33:00Z", credits: 30 }], nextCursor: null } });
    await push({ ...none, revision: 3, mine: { ...mineNow().mine, status: "ended", endReason: "room_ended", spent: 20 } });
    // 最後一則寫完，數字多了：同一條提示直接換數字
    await push({ ...none, revision: 4, mine: { ...mineNow().mine, status: "ended", endReason: "room_ended", spent: 25 } });
    expect(text()).toContain("你在這個房間用了 25 積分");
    expect(text()).not.toContain("用了 20 積分");
    await click(button("查看明細"));
    expect(byId("spending-sum")!.textContent).toContain("25 積分");
    expect(text()).toContain("AI 回覆");
    expect(text()).not.toContain("AI 重說");
  });
});
