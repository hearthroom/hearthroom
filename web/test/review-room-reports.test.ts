/**
 * 審核員的「房間檢舉」頁（任務 2026-12-25-mp-party-ui）：真的 session、真的請求層、假的 fetch。
 *   - 一般案子點兩下就能結：理由照檢舉原因先帶好，預設處分是最輕的 1 小時；
 *   - 選「不成立」就沒有處分這一塊，也不會送出處分；改過的理由不會被蓋掉；
 *   - 證據的標示：只有明確是本人輸入才不標，AI 的話不標主控裝置也不標本人輸入；
 *   - 撞到別人先更新、處分現任審核員、結案沒成功：選項與理由都留著，重送沿用同一個操作編號；
 *   - 讀案件會留查看紀錄，所以開始處理之後不重讀。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, RouterView, type Router } from "vue-router";
import { i18n, loadRoomModerationMessages } from "../src/lib/i18n";
import ConfirmDialog from "../src/components/ConfirmDialog.vue";
import Page from "../src/pages/ReviewRoomReportsPage.vue";
import { resetManagedAuthForTest } from "../src/lib/managed-auth";
import { mainReason, muteLabel, operations, spanLabel, type EvidenceLine, type RoomCase } from "../src/lib/room-moderation";
import { useReviewer } from "../src/lib/review";
import { useSession } from "../src/lib/session";

const HOUR = 3_600_000;
const line = (seq: number, speakerRole: string, text: string, more: Partial<EvidenceLine> = {}): EvidenceLine =>
  ({ seq, at: 1_766_600_000_000 + seq * 1000, speakerRole, asLead: false, fromAi: speakerRole === "ai", confirmedHumanInput: speakerRole !== "ai", text, ...more });
const report = (id: string, more: object = {}) => ({
  id, reporterCode: "c" + id, reason: "abuse", note: "", anchorSeq: 3, abusiveFlag: false, createdAt: 1_766_600_000_000, evidencePurged: false,
  evidence: { messages: [line(1, "reporter", "輪到誰"), line(2, "ai", "天亮了"), line(3, "target", "你真的很爛")] }, ...more,
});
const makeCase = (more: Partial<RoomCase> = {}): RoomCase => ({
  id: "g1", cardId: 42, cardNames: { zh: "狼人殺", "zh-Hant": "狼人殺" }, restricted: false, targetHandle: "miso", targetDisplayName: "米糰", count: 2, revision: 4,
  createdAt: 1, dueAt: Date.now() + 28 * HOUR + 60_000, assignedTo: "me", mine: true, canTakeOver: false, closedAt: null, result: null, disposition: null,
  roomEndedAt: 5, targetMuteHistory: { count: 0, lastDuration: null, lastAt: null }, internalNote: null, evidencePurged: false,
  reports: [report("r1"), report("r2")] as never, reportsHasNext: false, ...more,
});

type Reply = { status?: number; body: unknown };
let replies: Record<string, Reply | ((body: any) => Reply)> = {};
let requests: { method: string; path: string; body: any }[] = [];
const sent = (method: string, end: string) => requests.filter((r) => r.method === method && r.path.split("?")[0].endsWith(end));
function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = String(input instanceof Request ? input.url : input).replace(/^.*?\/v1/, "");
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  requests.push({ method, path, body });
  const found = replies[`${method} ${path.split("?")[0]}`];
  const { status = 200, body: out } = typeof found === "function" ? found(body) : found ?? { body: {} };
  return Promise.resolve(new Response(JSON.stringify(out), { status, headers: { "Content-Type": "application/json" } }));
}

let app: App | null = null, router: Router, role = "reviewer";
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
async function open(url = "/review/rooms?case=g1") {
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/review/rooms", component: Page }] });
  await router.push(url);
  app = createApp({ render: () => [h(RouterView), h(ConfirmDialog)] });
  app.use(router).use(i18n);
  app.mount(document.body.appendChild(document.createElement("div")));
  await flush();
}
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = async (el: HTMLElement | null | undefined) => { el!.click(); await flush(); };
const choose = async (value: string) => { const input = document.querySelector<HTMLInputElement>(`input[value="${value}"]`)!; input.click(); await flush(); };
const reason = () => document.querySelector<HTMLTextAreaElement>(".close textarea")!;
const write = async (el: HTMLTextAreaElement, value: string) => { el.value = value; el.dispatchEvent(new Event("input")); await flush(); };
const dialog = () => document.querySelector<HTMLElement>("[role=dialog], [role=alertdialog]");
const confirmClose = () => press([...dialog()!.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent!.trim() === "結案"));

beforeEach(async () => {
  requests = []; role = "reviewer";
  const row = makeCase();
  replies = {
    "GET /moderation/room-reports": { body: { items: [row], total: 1, hasNext: false } },
    "GET /moderation/room-reports/g1": { body: row },
    "POST /moderation/room-reports/g1/close": { body: { id: "g1" } },
  };
  await loadRoomModerationMessages("zh-Hant");
  resetManagedAuthForTest(true);
  vi.stubGlobal("fetch", fakeFetch);
  setActivePinia(createPinia());
  const session = useSession();
  session.me = { accountNumId: 7, nickName: "審核員", avatar: "" } as never;
  session.ready = true;
  vi.spyOn(session, "accessToken").mockResolvedValue("tok");
  await useReviewer().refresh(async () => ({ reviewer: true, role: role as "reviewer" }));
  i18n.global.locale.value = "zh-Hant" as never;
});
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("列表", () => {
  it.each(["age", "region"])("受限的待處理案件只有計數，直接開啟說明原因 %s", async (reason) => {
    replies["GET /moderation/room-reports"] = { body: { items: [], total: 0, hasNext: false, blockedCount: 2, blockedReason: reason } };
    replies["GET /moderation/room-reports/g1"] = { status: 403, body: { error: "age_verification_required", reason } };
    await open();
    expect(text()).toContain("有 2 件限制級檢舉");
    expect(text()).not.toContain("沒有待處理的檢舉");
    expect(byId("rooms-tab-open")?.textContent).toContain("2");
    const links = document.querySelectorAll('a[href="/settings/content"]');
    expect(links).toHaveLength(reason === "age" ? 2 : 0);
    expect(document.querySelector(".case")?.textContent).toContain(reason === "age" ? "完成年齡驗證" : "你所在的地區無法查看");
    if (reason === "region") expect(text()).not.toContain("年齡驗證");
    await router.push("/review/rooms?tab=closed"); await flush();
    expect(text()).not.toContain("限制級檢舉");
  });
  it("待處理徽章計入受限件，仍列出可讀案件", async () => {
    replies["GET /moderation/room-reports"] = { body: { items: [makeCase()], total: 1, hasNext: false, blockedCount: 2, blockedReason: "age" } };
    await open("/review/rooms");
    expect(byId("rooms-tab-open")?.textContent).toContain("3");
    expect(text()).toContain("有 2 件限制級檢舉");
    expect(text()).toContain("米糰");
  });

  it("寫出對象、卡名、份數、期限與誰在處理；選了哪一件寫在網址", async () => {
    replies["GET /moderation/room-reports"] = { body: { total: 2, hasNext: false, items: [
      makeCase({ dueAt: Date.now() - HOUR - 60_000, assignedTo: "qiao", mine: false }),
      makeCase({ id: "g2", cardNames: null, cardId: null, targetDisplayName: null, targetHandle: null, assignedTo: null, mine: false, count: 1 }),
    ] } };
    await open("/review/rooms");
    const rows = [...document.querySelectorAll<HTMLElement>("[data-case]")];
    expect(rows[0].textContent).toContain("米糰"); expect(rows[0].textContent).toContain("《狼人殺》・2 份檢舉");
    expect(rows[0].textContent).toContain("已逾時 1 小時"); expect(rows[0].textContent).toContain("qiao 處理中");
    expect(rows[1].textContent).toContain("已註銷的帳號"); expect(rows[1].textContent).toContain("已刪除的卡片"); expect(rows[1].textContent).toContain("還沒有人處理");
    expect(byId("rooms-tab-open")!.textContent).toContain("2");
    // 還沒點開就不讀案件：每讀一次都會留查看紀錄
    expect(sent("GET", "/g1")).toHaveLength(0);
    await press(rows[0]);
    expect(router.currentRoute.value.query.case).toBe("g1");
    expect(sent("GET", "/g1")).toHaveLength(1);
  });
  it("已結案的寫結果與處分", async () => {
    replies["GET /moderation/room-reports"] = { body: { total: 2, hasNext: false, items: [
      makeCase({ closedAt: 9, result: "upheld", disposition: "room_mute_3d" }), makeCase({ id: "g2", closedAt: 9, result: "dismissed", disposition: "none" })] } };
    await open("/review/rooms?tab=closed");
    expect(requests.some((r) => r.path.includes("tab=closed"))).toBe(true);
    expect(text()).toContain("成立・3 天不能進聯機房間"); expect(text()).toContain("不成立");
  });
  it("AI 帳號與載入失敗各說各的", async () => {
    replies["GET /moderation/room-reports"] = { status: 403, body: { error: "agent_not_allowed" } };
    await open("/review/rooms");
    expect(text()).toContain("房間檢舉只由真人審核員處理");
    app!.unmount(); document.body.innerHTML = "";
    replies["GET /moderation/room-reports"] = { status: 500, body: {} };
    await open("/review/rooms");
    expect(text()).toContain("檢舉載入不了"); expect(text()).toContain("重新載入");
  });
});

describe("短編號", () => {
  const copied: string[] = [];
  let works = true;
  beforeEach(() => {
    copied.length = 0; works = true;
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText: async (v: string) => { if (!works) throw new Error("denied"); copied.push(v); } } } }));
  });
  it("列表每一件都看得到；按複製只複製，不打開案件（打開會留查看紀錄）", async () => {
    replies["GET /moderation/room-reports"] = { body: { total: 2, hasNext: false, items: [makeCase({ shortCode: "RR-K7QF-3M9W" }), makeCase({ id: "g2", shortCode: null })] } };
    await open("/review/rooms");
    const codes = document.querySelectorAll<HTMLElement>('[data-testid="room-case-code"]');
    // 還沒補上編號的舊案件不留空的一行
    expect(codes).toHaveLength(1);
    expect(codes[0].textContent).toContain("RR-K7QF-3M9W");
    await press(codes[0]);
    expect(copied).toEqual(["RR-K7QF-3M9W"]);
    expect(codes[0].getAttribute("aria-label")).toBe("已複製編號");
    expect(router.currentRoute.value.query.case).toBeUndefined();
    expect(sent("GET", "/g1")).toHaveLength(0);
  });
  it("詳情也有；結案送的仍是完整編號；不能複製時說得出來", async () => {
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ shortCode: "RR-K7QF-3M9W" }) };
    works = false;
    await open();
    await press(document.querySelector<HTMLElement>('.case [data-testid="room-case-code"]'));
    expect(text()).toContain("無法複製，請手動選取編號。");
    replies["POST /moderation/room-reports/g1/close"] = { body: {} };
    await press(byId("room-case-submit"));
    await confirmClose();
    expect(sent("POST", "/g1/close")).toHaveLength(1);
    expect(JSON.stringify(requests)).not.toContain("RR-K7QF");
  });
});

describe("證據", () => {
  it("只有明確是本人輸入才不標；AI 的話不標本人輸入", async () => {
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ reports: [report("r1", { evidence: { messages: [
      line(1, "other_2", "欸"), line(2, "ai", "天亮了"), line(3, "target", "很爛", { asLead: true, confirmedHumanInput: undefined }), line(4, "reporter", "別這樣")] } })] as never }) };
    await open();
    const items = [...document.querySelectorAll<HTMLElement>(".talk li")].map((li) => li.textContent!);
    expect(items[0]).toContain("其他人 2"); expect(items[0]).not.toContain("無法確認");
    expect(items[1]).toContain("AI 寫的內容"); expect(items[1]).not.toContain("無法確認"); expect(items[1]).not.toContain("由主控裝置送出");
    expect(items[2]).toContain("被檢舉人"); expect(items[2]).toContain("由主控裝置送出"); expect(items[2]).toContain("無法確認是本人輸入"); expect(items[2]).toContain("被檢舉的這一句");
    expect(items[3]).toContain("檢舉人 1");
    expect(text()).toContain("不要只憑標示處分");
  });
  it("沒有指出哪一句、或對話已經刪除，都說出來", async () => {
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ reports: [report("r1", { anchorSeq: null }), report("r2", { evidencePurged: true, evidence: null })] as never }) };
    await open();
    expect(text()).toContain("檢舉人沒有指出是哪一句"); expect(text()).toContain("這份檢舉的對話已經刪除");
    expect(document.querySelector(".talk__hit")).toBeNull();
  });
});

describe("開始處理", () => {
  it("還沒有人處理時先按開始處理才結得了；成功後不重讀案件", async () => {
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ assignedTo: null, mine: false }) };
    replies["POST /moderation/room-reports/g1/claim"] = { body: { revision: 5 } };
    await open();
    expect(byId("room-case-close")).toBeNull();
    await press(byId("room-case-claim"));
    expect(sent("POST", "/claim")[0].body).toMatchObject({ revision: 4 });
    expect(byId("room-case-close")).not.toBeNull();
    expect(sent("GET", "/g1")).toHaveLength(1);
    await press(byId("room-case-submit")); await confirmClose();
    expect(sent("POST", "/close")[0].body.revision).toBe(5);
  });
  it("別人處理中只能看；逾時後可以接手", async () => {
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ assignedTo: "qiao", mine: false }) };
    await open();
    expect(text()).toContain("qiao 正在處理"); expect(byId("room-case-claim")).toBeNull();
    app!.unmount(); document.body.innerHTML = "";
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ assignedTo: "qiao", mine: false, dueAt: Date.now() - HOUR, canTakeOver: true }) };
    await open();
    expect(byId("room-case-claim")!.textContent!.trim()).toBe("接手");
  });
  it("主管不用等逾時就能接手，接手後可以結案", async () => {
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ assignedTo: "qiao", mine: false, canTakeOver: true }) };
    await open();
    expect(text()).toContain("你是主管，可以直接接手"); expect(text()).not.toContain("已經逾時");
    await press(byId("room-case-claim"));
    expect(byId("room-case-close")).not.toBeNull();
  });
});

describe("結案", () => {
  it("一般案子點兩下：理由帶好、處分預設 1 小時，結完回到列表", async () => {
    await open();
    expect(reason().value).toBe("對話中有辱罵或騷擾。");
    expect(text()).toContain("以前沒有被處分過");
    expect([...document.querySelectorAll<HTMLInputElement>("[name=room-penalty]")].map((i) => i.value)).toEqual(["none", "room_mute_1h", "room_mute_6h", "room_mute_1d", "room_mute_3d", "room_mute_7d"]);
    await press(byId("room-case-submit"));
    expect(sent("POST", "/close")).toHaveLength(0);
    expect(dialog()!.textContent).toContain("結案並限制米糰 1 小時"); expect(dialog()!.textContent).toContain("結案後不能重開");
    await confirmClose();
    expect(sent("POST", "/close")[0].body).toMatchObject({ result: "upheld", disposition: "room_mute_1h", internalNote: "對話中有辱罵或騷擾。", revision: 4 });
    expect(router.currentRoute.value.query.case).toBeUndefined();
    expect(text()).toContain("已結案。");
  });
  it("選不成立：處分整塊收起，不送處分；可以標記濫用的檢舉", async () => {
    await open();
    await choose("room_mute_7d"); await choose("dismissed");
    expect(byId("room-penalty")).toBeNull();
    expect(reason().value).toBe("對話中沒有看到辱罵或騷擾。");
    await choose("r2");
    await press(byId("room-case-submit")); await confirmClose();
    expect(sent("POST", "/close")[0].body).toMatchObject({ result: "dismissed", disposition: "none", abusiveReportIds: ["r2"] });
  });
  it("勾過濫用再改回成立，不會把濫用一起送出", async () => {
    await open();
    await choose("dismissed"); await choose("r1"); await choose("upheld");
    await press(byId("room-case-submit")); await confirmClose();
    expect(sent("POST", "/close")[0].body.abusiveReportIds).toBeUndefined();
  });
  it("改過的理由不會被換掉；清空就不能結案", async () => {
    await open();
    await write(reason(), "提醒後仍繼續"); await choose("dismissed");
    expect(reason().value).toBe("提醒後仍繼續");
    await write(reason(), "  ");
    expect((byId("room-case-submit") as HTMLButtonElement).disabled).toBe(true);
  });
  it("以前被處分過就寫次數與上次多久；已經有更久的限制，確認時說不會縮短", async () => {
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ targetRoomMuteUntil: Date.now() + 72 * HOUR, targetMuteHistory: { count: 2, lastDuration: "6h", lastAt: Date.now() - 24 * HOUR } }) };
    await open();
    expect(text()).toContain("以前被處分 2 次，上次 6 小時");
    await press(byId("room-case-submit"));
    expect(dialog()!.textContent).toContain("不會縮短");
  });
  it("沒有結案成功：選項與理由都在，重送沿用同一個編號；內容改了就換新的", async () => {
    replies["POST /moderation/room-reports/g1/close"] = { status: 500, body: {} };
    await open();
    await choose("room_mute_1d"); await write(reason(), "連續辱罵");
    for (let i = 0; i < 2; i++) { await press(byId("room-case-submit")); await confirmClose(); }
    expect(text()).toContain("這次沒有結案"); expect(reason().value).toBe("連續辱罵");
    expect(document.querySelector<HTMLInputElement>("input[value=room_mute_1d]")!.checked).toBe(true);
    await choose("room_mute_3d"); await press(byId("room-case-submit")); await confirmClose();
    const ids = sent("POST", "/close").map((r) => r.body.operationId);
    expect(ids[0]).toBe(ids[1]); expect(ids[2]).not.toBe(ids[0]);
  });
  it("別人先更新：請他重新載入，寫好的理由還在", async () => {
    replies["POST /moderation/room-reports/g1/close"] = { status: 409, body: { error: "moderation_conflict" } };
    await open();
    await write(reason(), "連續辱罵"); await press(byId("room-case-submit")); await confirmClose();
    expect(text()).toContain("這一件剛被更新");
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ revision: 9 }) };
    await press(byId("room-case-reload"));
    expect(reason().value).toBe("連續辱罵"); expect(text()).not.toContain("這一件剛被更新");
  });
  it("處分現任審核員：說要主管決定", async () => {
    replies["POST /moderation/room-reports/g1/close"] = { status: 403, body: { error: "moderation_forbidden" } };
    await open();
    await press(byId("room-case-submit")); await confirmClose();
    expect(text()).toContain("米糰是現任審核員，處分要由主管決定。案件會留在列表，請主管接著處理。");
  });
  it("帳號已註銷：不選處分，只結案", async () => {
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ targetHandle: null, targetDisplayName: null }) };
    await open();
    expect(byId("room-penalty")).toBeNull(); expect(text()).toContain("這個帳號已經註銷");
    await press(byId("room-case-submit")); await confirmClose();
    expect(sent("POST", "/close")[0].body.disposition).toBe("none");
  });
});

describe("房間禁入", () => {
  it("一般審核員看得到現況，沒有更改", async () => { await open(); expect(text()).toContain("目前的房間禁入"); expect(byId("room-mute-open")).toBeNull(); });
  it("主管可以設定與解除，都要寫原因", async () => {
    await useReviewer().refresh(async () => ({ reviewer: true, role: "manager" }));
    const until = Date.now() + 72 * HOUR;
    replies["GET /moderation/room-reports/g1"] = { body: makeCase({ targetRoomMuteUntil: until }) };
    replies["PUT /moderation/members/miso/room-mute"] = { body: { until: Date.now() + HOUR } };
    replies["DELETE /moderation/members/miso/room-mute"] = { body: { muted: false } };
    await open();
    await press(byId("room-mute-open"));
    const sheet = byId("room-mute")!;
    expect((byId("room-mute-clear") as HTMLButtonElement).disabled).toBe(true);
    await write(sheet.querySelector("textarea")!, "誤判");
    expect((byId("room-mute-save") as HTMLButtonElement).disabled).toBe(true);
    await press(sheet.querySelector<HTMLElement>("input[value='1h']")); await press(byId("room-mute-save"));
    expect(sent("PUT", "/room-mute")[0].body).toMatchObject({ duration: "1h", reason: "誤判" });
    expect(byId("room-mute")).toBeNull();
    await press(byId("room-mute-open")); await write(byId("room-mute")!.querySelector("textarea")!, "誤判"); await press(byId("room-mute-clear"));
    expect(sent("DELETE", "/room-mute")[0].body).toMatchObject({ reason: "誤判" });
    expect(document.querySelector(".case__mute")!.textContent).toContain("沒有");
  });
});

describe("規則與文案", () => {
  it("時長、剩餘時間與主要原因", () => {
    expect(["1h", "6h", "1d", "7d"].map((k) => muteLabel(k as "1h"))).toEqual(["1 小時", "6 小時", "1 天", "7 天"]);
    expect(spanLabel(28 * HOUR)).toBe("1 天 4 小時"); expect(spanLabel(-5 * 60_000)).toBe("5 分鐘"); expect(spanLabel(10)).toBe("1 分鐘");
    expect(mainReason([{ reason: "spam" }, { reason: "abuse" }, { reason: "abuse" }])).toBe("abuse");
    expect(mainReason([{ reason: "spam" }, { reason: "abuse" }])).toBe("spam");
    let n = 0; const op = operations(() => String(++n));
    expect([op({ a: 1 }), op({ a: 1 }), op({ a: 2 })]).toEqual(["1", "1", "2"]);
  });
  it("五種語言的鍵與變數一致", () => {
    const packs = Object.values(import.meta.glob<Record<string, string>>("../src/locales/room-moderation/*.json", { eager: true, import: "default" }));
    expect(packs).toHaveLength(5);
    const shape = (p: Record<string, string>) => Object.entries(p).map(([k, v]) => `${k}:${[...new Set(v.match(/\{\w+\}/g) ?? [])].sort()}`).sort();
    for (const p of packs) expect(shape(p)).toEqual(shape(packs[0]));
  });
});
