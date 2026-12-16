import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App, type Component } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { confirmState, settleConfirm } from "../src/lib/confirm";
import type { ExtensionSummary, MineItem, WorkshopCardChoice } from "../src/lib/workshop";

const ws = vi.hoisted(() => ({
  fetchDraft: vi.fn(), deleteWorkshop: vi.fn(), getUniversalMod: vi.fn(), deleteUniversalMod: vi.fn(), fetchMyWorkshops: vi.fn(), listUniversalMods: vi.fn(), fetchWorkshopCards: vi.fn(), fetchPolicy: vi.fn(), savePolicy: vi.fn(),
}));
const api = vi.hoisted(() => ({ fetchCard: vi.fn() }));
vi.mock("../src/lib/workshop", async (original) => ({ ...(await original<object>()), ...ws }));
vi.mock("../src/lib/api", async (original) => ({ ...(await original<object>()), ...api }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ me: { accountNumId: 7 }, accessToken: async () => "tok" }) }));
import ConfirmDialog from "../src/components/ConfirmDialog.vue";
import MineExtensions from "../src/components/workshop/MineExtensions.vue";
import CardPickerDialog from "../src/components/workshop/CardPickerDialog.vue";
import OwnerWorkshopBlock from "../src/components/workshop/OwnerWorkshopBlock.vue";

let app: App | undefined;
const settle = async () => { for (let i = 0; i < 8; i++) { await nextTick(); await Promise.resolve(); } };
beforeEach(() => { i18n.global.locale.value = "zh-Hant"; ws.listUniversalMods.mockResolvedValue({ items: [] }); });
afterEach(() => { app?.unmount(); app = undefined; document.body.innerHTML = ""; vi.clearAllMocks(); if (confirmState.current) settleConfirm(false); });

const Blank = { render: () => null };
async function mount(component: Component, props: Record<string, unknown> = {}, at = "/mine"): Promise<Router> {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: "/:rest(.*)*", component: Blank },
  ] });
  await router.push(at);
  await router.isReady();
  const root = document.createElement("div"); document.body.append(root);
  app = createApp({ render: () => [h(component, props), h(ConfirmDialog)] }); app.use(i18n); app.use(router); app.mount(root);
  await settle();
  return router;
}

const summary = (id: string, over: Partial<ExtensionSummary> = {}): ExtensionSummary => ({
  id, cardId: "100001", name: `擴充${id}`, summary: "", coverUrl: "", author: { handle: null, name: "鹽與帆" },
  joinCount: 12, version: 2, updatedAt: 0, kinds: ["lore"], kind: "lorebook", loreCount: 3, rating: "G", adult: false, ownerState: "visible", ...over,
});
const mine = (id: string, over: Partial<MineItem> = {}): MineItem => ({
  ...summary(id), card: { id: "100001", num: 100001, name: "霧港燈塔", roleId: "role-1" },
  status: "live", ownerState: "visible", workshopClosed: false, ...over,
});
const row = (id: string) => document.querySelector<HTMLElement>(`[data-ws-mine="${id}"]`)!;

it("my extensions show the current share state and the card workshop closure", async () => {
  ws.fetchMyWorkshops.mockResolvedValue({ items: [
    mine("dlc", { kind: "dlc", status: "draft", name: "" }),
    mine("closed", { workshopClosed: true, playerShareState: "displayed" }),
    mine("hid", { ownerState: "hidden", playerShareState: "unlisted", status: "live_changed" }),
    mine("ownclosed", { kind: "dlc", workshopClosed: true }),
  ] });
  await mount(MineExtensions);
  expect(row("dlc").querySelector("[data-ws-kind]")?.textContent).toBe("作者 DLC");
  expect(row("dlc").querySelector("[data-ws-status]")?.textContent).toBe("草稿");
  expect(row("dlc").querySelector(".mine-ws__name")?.textContent).toBe("未命名 DLC");
  expect(row("closed").querySelector("[data-ws-kind]")?.textContent).toBe("玩家擴充");
  expect(row("closed").querySelector("[data-ws-status]")?.textContent).toBe("展示中");
  expect(row("closed").querySelector("[data-ws-closed]")?.textContent).toBe("作者已關閉工坊");
  expect(row("closed").querySelector("[data-ws-closed-note]")?.textContent).toContain("重新開啟後會自動恢復");
  expect(row("hid").querySelector("[data-ws-status]")?.textContent).toBe("作者未展示");
  // 自己的 DLC 用第一人稱，不自稱「原作者」
  expect(row("ownclosed").querySelector("[data-ws-closed]")?.textContent).toBe("工坊已關閉");
  expect(document.body.textContent).not.toMatch(/申訴|審核|分潤/);
  expect(document.querySelector("[data-ws-appeal]")).toBeNull();
});

it("card picker: other people's closed cards are greyed out with the reason; open ones say 玩家擴充; my cards say DLC", async () => {
  const cards: WorkshopCardChoice[] = [
    { cardId: "100003", num: 100003, name: "封閉的圖書館", author: { name: "鹽與帆" }, roleId: "r3", allowNew: false },
    { cardId: "100002", num: 100002, name: "星砂旅店", author: { name: "Kai" }, roleId: "r2", allowNew: true },
    { cardId: "100004", num: 100004, name: "我的燈塔", author: { name: "我" }, roleId: "r4", allowNew: true, viewerIsOwner: true },
    { cardId: "100005", num: 100005, name: "我的舊卡", author: { name: "我" }, roleId: "r5", allowNew: false, viewerIsOwner: true },
  ];
  ws.fetchWorkshopCards.mockResolvedValue({ items: cards });
  const router = await mount(CardPickerDialog);
  const closed = document.querySelector<HTMLButtonElement>('[data-ws-pick="100003"]')!;
  expect(closed.getAttribute("aria-disabled")).toBe("true");
  expect(closed.textContent).toContain("作者沒有開啟工坊");
  expect(document.querySelector('[data-ws-pick-settings="100003"]')).toBeNull();
  expect(document.querySelector('[data-ws-pick="100002"]')?.textContent).toContain("玩家擴充");
  expect(document.querySelector('[data-ws-pick="100004"]')?.textContent).toContain("你的卡・建立 DLC");
  expect(document.querySelector('[data-ws-pick="100005"]')?.textContent).toContain("你的卡・工坊關閉");
  expect(document.querySelector<HTMLAnchorElement>('[data-ws-pick-settings="100005"]')?.getAttribute("href")).toBe("/cards/100005/edit");
  expect(document.body.textContent).not.toContain("通知我");
  closed.click();
  await settle(); await new Promise((r) => setTimeout(r, 0)); await settle();
  expect(router.currentRoute.value.path).toBe("/mine");
  document.querySelector<HTMLButtonElement>('[data-ws-pick="100002"]')!.click();
  await settle(); await new Promise((r) => setTimeout(r, 0)); await settle();
  expect(router.currentRoute.value.path).toMatch(/\/mine\/workshops\/new$/);
  expect(router.currentRoute.value.query.card).toBe("100002");
});

const counts = (over = {}) => ({ dlcPublished: 2, dlcDrafts: 1, lorebookPublished: 5, lorebookDrafts: 0, joinCount: 320, ...over });
it("owner switch: off by default; turning it on saves right away and shows both layers", async () => {
  ws.fetchPolicy.mockResolvedValue({ allowNew: false, revision: 3, items: [], counts: counts({ dlcPublished: 0, dlcDrafts: 0, lorebookPublished: 0, joinCount: 0 }) });
  ws.savePolicy.mockImplementation(async (_r: string, allowNew: boolean, rev: number) => ({ allowNew, revision: rev + 1, items: [], counts: counts({ dlcPublished: 0, dlcDrafts: 0, lorebookPublished: 0, joinCount: 0 }) }));
  await mount(OwnerWorkshopBlock, { roleId: "role-1", cardId: "100001" });
  const sw = () => document.querySelector<HTMLButtonElement>("[data-ws-owner-switch]")!;
  expect(sw().getAttribute("aria-checked")).toBe("false");
  expect(document.querySelector("[data-ws-owner-layers]")).toBeNull();
  expect(document.querySelector("[data-ws-owner-kept]")).toBeNull();
  sw().click();
  await settle();
  expect(confirmState.current).toBeNull();
  expect(ws.savePolicy).toHaveBeenCalledWith("100001", true, 3, "tok");
  expect(sw().getAttribute("aria-checked")).toBe("true");
  expect(document.querySelector("[data-ws-owner-dlc]")?.textContent).toContain("還沒有 DLC");
  expect(document.querySelector("[data-ws-owner-ext]")?.textContent).toContain("還沒有玩家擴充");
  expect(document.querySelector<HTMLAnchorElement>("[data-ws-owner-create]")?.getAttribute("href")).toBe("/mine/workshops/new?card=100001");
  expect(document.querySelector<HTMLAnchorElement>("[data-ws-owner-go]")?.getAttribute("href")).toBe("/cards/100001?tab=workshop");
});

it("owner switch: turning off with published content asks first (focus on cancel); without any it saves right away", async () => {
  ws.fetchPolicy.mockResolvedValue({ allowNew: true, revision: 3, items: [], counts: counts() });
  ws.savePolicy.mockImplementation(async (_r: string, allowNew: boolean, rev: number) => ({ allowNew, revision: rev + 1, items: [], counts: counts() }));
  await mount(OwnerWorkshopBlock, { roleId: "role-1", cardId: "100001" });
  const sw = () => document.querySelector<HTMLButtonElement>("[data-ws-owner-switch]")!;
  expect(document.querySelector("[data-ws-owner-dlc]")?.textContent).toContain("已發布 2・草稿 1");
  expect(document.querySelector("[data-ws-owner-ext]")?.textContent).toContain("5 個・共 320 人加入");
  sw().click();
  await settle();
  expect(confirmState.current?.title).toBe("關閉工坊？");
  expect(confirmState.current?.message).toContain("2 個 DLC 與 5 個玩家擴充停用");
  // 兩句接在同一段：中文不留半形空格（\n 在確認框裡會變成一個空格）
  expect(confirmState.current?.message).toContain("不受影響。內容與加入紀錄");
  expect(confirmState.current?.focusCancel).toBe(true);
  settleConfirm(false);
  await settle();
  expect(ws.savePolicy).not.toHaveBeenCalled();
  sw().click();
  await settle();
  settleConfirm(true);
  await settle();
  expect(ws.savePolicy).toHaveBeenCalledWith("100001", false, 3, "tok");
  expect(sw().getAttribute("aria-checked")).toBe("false");
  expect(document.querySelector("[data-ws-owner-kept]")?.textContent).toContain("2 個 DLC 與 5 個玩家擴充的內容保留");

  app?.unmount(); app = undefined; document.body.innerHTML = ""; vi.clearAllMocks();
  const none = counts({ dlcPublished: 0, dlcDrafts: 1, lorebookPublished: 0, joinCount: 0 });
  ws.fetchPolicy.mockResolvedValue({ allowNew: true, revision: 1, items: [], counts: none });
  ws.savePolicy.mockResolvedValue({ allowNew: false, revision: 2, items: [], counts: none });
  await mount(OwnerWorkshopBlock, { roleId: "role-1", cardId: "100001" });
  sw().click();
  await settle();
  expect(confirmState.current).toBeNull();
  expect(ws.savePolicy).toHaveBeenCalledWith("100001", false, 1, "tok");
});

it("owner switch: a failed save re-reads the server state; retry sends the same intent again", async () => {
  const empty = counts({ dlcPublished: 0, dlcDrafts: 0, lorebookPublished: 0, joinCount: 0 });
  ws.fetchPolicy.mockResolvedValue({ allowNew: false, revision: 3, items: [], counts: empty });
  ws.savePolicy.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ allowNew: true, revision: 4, items: [], counts: empty });
  await mount(OwnerWorkshopBlock, { roleId: "role-1", cardId: "100001" });
  document.querySelector<HTMLButtonElement>("[data-ws-owner-switch]")!.click();
  await settle();
  expect(ws.fetchPolicy).toHaveBeenCalledTimes(2);
  expect(document.querySelector("[data-ws-owner-switch]")?.getAttribute("aria-checked")).toBe("false");
  expect(document.querySelector("[data-ws-owner-error]")?.textContent).toContain("設定未儲存");
  document.querySelector<HTMLButtonElement>("[data-ws-owner-error] button")!.click();
  await settle();
  expect(ws.savePolicy).toHaveBeenLastCalledWith("100001", true, 3, "tok");
  expect(document.querySelector("[data-ws-owner-switch]")?.getAttribute("aria-checked")).toBe("true");
  expect(document.querySelector("[data-ws-owner-error]")).toBeNull();
});

it("owner switch: if the failed save actually landed, the re-read clears the error and retry never flips it back", async () => {
  ws.fetchPolicy.mockResolvedValueOnce({ allowNew: true, revision: 3, items: [], counts: counts() })
    .mockResolvedValueOnce({ allowNew: false, revision: 4, items: [], counts: counts() });
  ws.savePolicy.mockRejectedValue(new Error("response lost"));
  await mount(OwnerWorkshopBlock, { roleId: "role-1", cardId: "100001" });
  document.querySelector<HTMLButtonElement>("[data-ws-owner-switch]")!.click();
  await settle();
  settleConfirm(true);
  await settle();
  expect(document.querySelector("[data-ws-owner-switch]")?.getAttribute("aria-checked")).toBe("false");
  expect(document.querySelector("[data-ws-owner-error]")).toBeNull();
  expect(confirmState.current).toBeNull();
  expect(ws.savePolicy).toHaveBeenCalledTimes(1);
});

it("owner switch saves by role id when the editor has no card number yet (a card that is not listed here)", async () => {
  ws.fetchPolicy.mockResolvedValue({ allowNew: false, revision: 1, items: [], counts: counts({ dlcPublished: 0, dlcDrafts: 0, lorebookPublished: 0, joinCount: 0 }) });
  ws.savePolicy.mockImplementation(async (_r: string, allowNew: boolean, rev: number) => ({ allowNew, revision: rev + 1, items: [], counts: counts({ dlcPublished: 0, dlcDrafts: 0, lorebookPublished: 0, joinCount: 0 }) }));
  await mount(OwnerWorkshopBlock, { roleId: "6f1b6a52-6c1e-4f43-9f43-1b7c1a000001" });
  const sw = document.querySelector<HTMLButtonElement>("[data-ws-owner-switch]")!;
  expect(sw.disabled).toBe(false);
  sw.click();
  await settle();
  expect(ws.savePolicy).toHaveBeenCalledWith("6f1b6a52-6c1e-4f43-9f43-1b7c1a000001", true, 1, "tok");
  expect(document.querySelector("[data-ws-owner-error]")).toBeNull();
  expect(document.querySelector<HTMLAnchorElement>("[data-ws-owner-create]")?.getAttribute("href")).toContain("card=6f1b6a52-6c1e-4f43-9f43-1b7c1a000001");
});

it("owner switch waits for the real role id (the editor starts with the card number)", async () => {
  ws.fetchPolicy.mockResolvedValue({ allowNew: true, revision: 1, items: [] });
  await mount(OwnerWorkshopBlock, { roleId: "100001" });
  expect(ws.fetchPolicy).not.toHaveBeenCalled();
});

const click = async (selector: string) => {
 const el = document.querySelector<HTMLButtonElement>(selector);
 expect(el,selector).toBeTruthy();
 el!.click();
 await settle();
};
const typeWord = async (word:string) => {
 const input = document.querySelector<HTMLInputElement>("[data-typed]")!;
 input.value = word;
 input.dispatchEvent(new Event("input"));
 await settle();
};
it("deletes only after confirmation and refreshes stale publication state without resubmitting", async () => {
 ws.fetchMyWorkshops.mockResolvedValue({items:[mine("one",{kind:"dlc"}),mine("two")]});
 const draft={workshopId:"one", name:"Snow", revision:2,kind:"dlc",published:null};
 ws.fetchDraft.mockResolvedValueOnce(draft).mockResolvedValue({...draft, published:{version:1,joinCount:3}});
 ws.deleteWorkshop.mockRejectedValueOnce({status:409,code:"draft_stale"}).mockResolvedValue({deleted:true});
 await mount(MineExtensions);
 await click("[data-ws-delete]");
 expect(document.activeElement).toBe(document.querySelector("[data-cancel]"));
 expect(ws.deleteWorkshop).not.toHaveBeenCalled();
 await click("[data-confirm]");
 await settle();
 expect(ws.deleteWorkshop).toHaveBeenCalledTimes(1);
 expect(confirmState.current?.requireText).toBe("Snow");
 await typeWord("x");
 await click("[data-confirm]");
 expect(ws.deleteWorkshop).toHaveBeenCalledTimes(1);
 await typeWord(" Snow ");
 await click("[data-confirm]");
 expect(ws.deleteWorkshop).toHaveBeenLastCalledWith("one", expect.objectContaining({expectedRevision:2,expectedPublishedVersion:1,expectedJoinCount:3,confirmDelete:true}), "tok");
 await vi.waitFor(() => expect(row("one")).toBeNull());
 expect(document.activeElement).toBe(row("two").querySelector("[data-ws-delete]"));
});
it("universal deletion can be cancelled and a lost response is checked read-only",async()=>{
 ws.fetchMyWorkshops.mockResolvedValue({items:[]});
 ws.listUniversalMods.mockResolvedValue({items:[{id:"universal",name:"Notes"}]});
 ws.getUniversalMod.mockResolvedValue({id:"universal",revision:"r1",name:"Notes"});
 ws.deleteUniversalMod.mockRejectedValueOnce(new TypeError("offline"));
 await mount(MineExtensions);
 await click("[data-ws-delete]");
 await click("[data-cancel]");
 expect(ws.deleteUniversalMod).not.toHaveBeenCalled();
 await click("[data-ws-delete]");
 await click("[data-confirm]");
 expect(row("universal")).toBeTruthy();
 ws.getUniversalMod.mockRejectedValueOnce({status:404,code:"not_found"});
 await click("[data-confirm]");
 expect(ws.deleteUniversalMod).toHaveBeenCalledTimes(1);
 expect(row("universal")).toBeNull();
});

it("refuses a missing published count and returns focus to the trigger after cancel",async()=>{
 ws.fetchMyWorkshops.mockResolvedValue({items:[mine("one")]});
 const draft={workshopId:"one", name:"Snow", revision:2,kind:"dlc"};
 ws.fetchDraft.mockResolvedValueOnce({...draft,published:{version:1}}).mockResolvedValue({...draft,published:{version:1,joinCount:0}});
 await mount(MineExtensions);
 await click("[data-ws-delete]");
 expect(confirmState.current).toBeNull();
 expect(document.body.textContent).toContain("暫時無法確認");
 await click("[data-ws-delete]");
 expect(confirmState.current?.requireText).toBeUndefined();
 await click("[data-cancel]");
 expect(document.activeElement).toBe(row("one").querySelector("[data-ws-delete]"));
 expect(ws.deleteWorkshop).not.toHaveBeenCalled();
});

it("checks a lost response without replay and allows only cancellation after an ownership denial",async()=>{
 ws.fetchMyWorkshops.mockResolvedValue({items:[mine("one")]});
 ws.fetchDraft.mockResolvedValue({workshopId:"one",name:"Snow",revision:2,kind:"lorebook",playerShare:{everAllowed:true,allowed:false,joinCount:1,generation:2}});
 ws.deleteWorkshop.mockRejectedValueOnce({status:502}).mockRejectedValueOnce({status:403});
 await mount(MineExtensions);
 await click("[data-ws-delete]");
 expect(confirmState.current?.hint).toBeUndefined();
 await typeWord("Snow");
 await click("[data-confirm]");
 expect(document.querySelector("[data-confirm]")?.textContent).toContain("確認結果");
 await click("[data-confirm]");
 expect(document.querySelector(".dlg__error")?.textContent).toContain("內容還在");
 expect(ws.deleteWorkshop).toHaveBeenCalledTimes(1);
 await click("[data-confirm]");
 expect(ws.deleteWorkshop).toHaveBeenLastCalledWith("one",expect.objectContaining({expectedShareGeneration:2}),"tok");
 expect(document.querySelector(".dlg__error")?.textContent).toContain("無法刪除");
 expect(document.querySelector("[data-confirm]")).toBeNull();
 await click("[data-cancel]");
 expect(row("one")).toBeTruthy();
});

it("uses a single-line confirmation name for works created with embedded line breaks",async()=>{
 ws.fetchMyWorkshops.mockResolvedValue({items:[mine("one")]});
 ws.fetchDraft.mockResolvedValue({workshopId:"one", name:"A\r\nB",revision:2,kind:"dlc",published:{version:1,joinCount:1}});
 await mount(MineExtensions);
 await click("[data-ws-delete]");
 expect(confirmState.current?.requireText).toBe("A B");
 expect(confirmState.current?.title).toContain("A B");
 await click("[data-cancel]");
});
