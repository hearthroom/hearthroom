/**
 * 工坊管理分頁入口與遊玩視窗的存檔設定。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, reactive, type App, type Component } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { ApiError } from "../src/lib/api";
import type { CardWorkshopPage, ExtensionSummary } from "../src/lib/workshop";
import type { ConversationMod, ConversationMods } from "../src/lib/workshop-mods";
import { openPlayModDefaultNotice, recordPlayModDefaultNotice, setPlayModScope } from "../src/lib/play-mod-window";

const ws = vi.hoisted(() => ({ listUniversalMods: vi.fn(), fetchPlayerShares: vi.fn(), fetchCardWorkshop: vi.fn(), fetchWorkshopsByIds: vi.fn(), fetchConversationMods: vi.fn(), applyConversationMod: vi.fn() }));
vi.mock("../src/lib/workshop", async (original) => ({ ...(await original<object>()), ...ws }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ me: { accountNumId: 7 }, accessToken: async () => "tok" }) }));
import WorkshopTab from "../src/components/workshop/WorkshopTab.vue";
import PlayModWindow from "../src/components/workshop/PlayModWindow.vue";

let app: App | undefined;
const settle = async () => { for (let i = 0; i < 8; i++) { await nextTick(); await Promise.resolve(); } };
beforeEach(() => { i18n.global.locale.value = "zh-Hant"; ws.listUniversalMods.mockResolvedValue({ items: [] }); ws.fetchPlayerShares.mockResolvedValue({ items: [] }); });
afterEach(() => { app?.unmount(); app = undefined; document.body.innerHTML = ""; vi.clearAllMocks(); });

async function mount(component: Component, props: Record<string, unknown>) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:rest(.*)*", component: { render: () => null } }] });
  await router.push("/cards/100001?tab=workshop");
  await router.isReady();
  const root = document.createElement("div"); document.body.append(root);
  app = createApp({ render: () => h(component, { ...props }) }); app.use(i18n); app.use(router); app.mount(root);
  await settle();
  return root;
}
const ext = (id: string, over: Partial<ExtensionSummary> = {}): ExtensionSummary => ({
  id, cardId: "100001", name: `擴充${id}`, summary: "", coverUrl: "", author: { handle: null, name: "阿柚" }, joinCount: 12,
  kind: "lorebook", loreCount: 12, version: 1, updatedAt: 0, kinds: ["lore"], rating: "G", adult: false, ownerState: "visible", ...over,
});
const page = (items: ExtensionSummary[]): CardWorkshopPage => ({ tabVisible: true, allowNew: true, viewerIsOwner: true, total: items.length, page: 1, hasMore: false, items });

it("the card author manages visibility from the filtered management page", async () => {
  ws.fetchPlayerShares.mockResolvedValue({ items: [{ new: true }] });
  const root = await mount(WorkshopTab, { cardId: "100001", cardNum: "100001", roleId: "role-a", initial: page([ext("a")]), state: null, joinBusy: null });
  expect(root.querySelector('[data-ext-kind=lorebook]')).not.toBeNull();
  expect(root.querySelector('[data-ext-hide]')).toBeNull();
  const manage = [...root.querySelectorAll("a")].find((link) => link.textContent?.includes("到工坊管理"));
  expect(manage?.href).toContain("tab=workshop-management&card=100001");
  expect(root.textContent).toContain("有 1 個新的玩家擴充");
});

it("author DLC tiles never offer hide", async () => {
  const root = await mount(WorkshopTab, { cardId: "100001", cardNum: "100001", initial: page([ext("d", { kind: "dlc", kinds: ["lore", "display"] })]), state: null, joinBusy: null });
  expect(root.querySelector("[data-ext-kind=dlc]")).not.toBeNull();
  expect(root.querySelector("[data-ext-hide]")).toBeNull();
});

const view = (over: Partial<ConversationMods> = {}): ConversationMods => ({
  version: "rev1", triggeredCount: 0, availableCount: 0, workshopClosed: false, privateEntryCount: 0, activePrivateEntryCount: 0,
  items: [
    { workshopId: "d", name: "雨夜篇", kind: "dlc", residentChars: 0, status: "resident", enabled: true },
    { workshopId: "a", name: "月下書房", kind: "lorebook", residentChars: 120, status: "resident", enabled: true },
  ],
  ...over,
});

it("reopens an unread notice after switching away while its list is still loading", async () => {
  const id = "legacy-switch-away";
  let finishFirstLoad!: (value: ConversationMods) => void;
  ws.fetchConversationMods.mockImplementationOnce(() => new Promise<ConversationMods>(resolve => { finishFirstLoad = resolve; }));
  const shown = vi.fn(recordPlayModDefaultNotice);
  const props = reactive({
    open: true, conversationId: id, token: async () => "tok", acceptedTurn: 0,
    settingsChanged: 0, browseHref: "/cards/100001?tab=workshop", onDefaultNoticeShown: shown,
  });
  const notice = view({ autoAttached: { id: "delayed", count: 1, name: "雨夜篇" } });
  expect(openPlayModDefaultNotice(id, "delayed")).toBe(true);
  await mount(PlayModWindow, props);
  setPlayModScope("another-save");
  props.conversationId = "another-save";
  props.open = false;
  await settle();
  finishFirstLoad(notice);
  await settle();
  expect(shown).not.toHaveBeenCalled();
  expect(openPlayModDefaultNotice(id, "delayed")).toBe(true);
  ws.fetchConversationMods.mockResolvedValueOnce(notice);
  props.conversationId = id;
  props.open = true;
  await settle();
  expect(shown).toHaveBeenCalledWith(id, "delayed");
  expect(openPlayModDefaultNotice(id, "delayed")).toBe(false);
  setPlayModScope("");
});

async function mountWindow(value: ConversationMods) {
  ws.fetchConversationMods.mockResolvedValue(value);
  await mount(PlayModWindow, {
    open: true, conversationId: "one-save", token: async () => "tok", acceptedTurn: 0,
    settingsChanged: 0, browseHref: "/cards/100001?tab=workshop",
  });
  const dialog = document.querySelector<HTMLDialogElement>("dialog.mod-window");
  expect(dialog?.open).toBe(true);
  return dialog!;
}

it.each([undefined, true] as const)("offers the trial DLC toggle only when the Provider advertises it (%s)", async (canToggleTrialDlc) => {
  const before = view();
  ws.fetchConversationMods.mockResolvedValueOnce(view({ items: [before.items[0]], canToggleTrialDlc }));
  await mount(PlayModWindow, {
    open: true, conversationId: "trial-save", trialWorkshopId: "d", token: async () => "tok",
    acceptedTurn: 0, settingsChanged: 0, browseHref: "",
  });
  const toggle = document.querySelector<HTMLButtonElement>('dialog [role="switch"][aria-checked="true"]');
  if (!canToggleTrialDlc) {
    expect(toggle).toBeNull();
    expect(document.querySelector("dialog")?.textContent).toContain("雨夜篇");
    expect(ws.applyConversationMod).not.toHaveBeenCalled();
    return;
  }
  ws.applyConversationMod.mockResolvedValueOnce(view({
    version: "trial-rev2", items: [{ ...before.items[0], enabled: false, status: "disabled" }],
    canToggleTrialDlc,
  }));
  expect(toggle).not.toBeNull();
  toggle?.click();
  await settle();
  expect(ws.applyConversationMod).toHaveBeenCalledWith("trial-save", "rev1", {
    action: "toggle", workshopId: "d", enabled: false,
  }, "tok", "d");
  expect(document.querySelector('dialog [role="switch"][aria-checked="false"]')).not.toBeNull();
});

it("the conversation workshop identifies each layer and waits for a successful toggle", async () => {
  const current = view();
  const dialog = await mountWindow(current);
  const rows = [...dialog.querySelectorAll(".mod-window__row")].map(row => row.textContent);
  expect(rows[0]).toContain("作者 DLC");
  expect(rows[1]).toContain("玩家擴充");
  let finish!: (next: ConversationMods) => void;
  ws.applyConversationMod.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const toggle = dialog.querySelector<HTMLButtonElement>('[role="switch"]')!;
  toggle.click();
  await settle();
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(toggle.disabled).toBe(true);
  expect(ws.applyConversationMod).toHaveBeenCalledWith("one-save", "rev1", { action: "toggle", workshopId: "d", enabled: false }, "tok", undefined);
  finish(view({ version: "rev2", items: [{ ...current.items[0]!, enabled: false, status: "disabled" }, current.items[1]!] }));
  await settle();
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain("從下一句起生效");
});

it("closing the workshop suspends switches and private entries and hides the browse link", async () => {
  const items = view().items.map(item => ({ ...item, status: "disabled" as const, reason: "workshop_closed" }));
  items.push({ workshopId: "off", name: "自己關掉的", kind: "lorebook", residentChars: 0, status: "disabled", reason: "player_disabled", enabled: false });
  const dialog = await mountWindow(view({ items, workshopClosed: true }));
  expect(dialog.querySelector("[data-mod-paused]")?.textContent).toContain("原作者已關閉這張卡的工坊");
  const rows = [...dialog.querySelectorAll(".mod-window__row")];
  expect(rows.every(row => row.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled)).toBe(true);
  expect(rows[2]?.textContent).toContain("已關閉");
  expect(dialog.querySelector<HTMLButtonElement>('[data-mod-private]')?.disabled).toBe(true);
  expect(dialog.querySelector('a[href="/cards/100001?tab=workshop"]')).toBeNull();
});

it("joins an owned universal extension from the current save and waits for confirmation", async () => {
  ws.listUniversalMods.mockResolvedValue({ items: [{ id: "universal", name: "旅行備忘", summary: "", entryCount: 1, residentChars: 20, joined: false }] });
  const current = view();
  ws.applyConversationMod.mockResolvedValue(view({ version: "rev2", items: [...current.items, {
    workshopId: "universal", name: "旅行備忘", kind: "universal", residentChars: 20, status: "resident", enabled: true,
  }] }));
  const dialog = await mountWindow(current);
  dialog.querySelector<HTMLButtonElement>("[data-mod-universal]")!.click();
  await settle();
  expect(dialog.querySelector("#play-universal-title")?.textContent).toBe("加入通用擴充");
  dialog.querySelector<HTMLButtonElement>(".mod-window__universal-join")!.click();
  await settle();
  expect(ws.applyConversationMod).toHaveBeenCalledWith("one-save", "rev1", { action: "join_universal", workshopId: "universal" }, "tok", undefined);
  expect(dialog.querySelector(".mod-window__universal-join")).toBeNull();
  dialog.querySelector<HTMLButtonElement>("[data-universal-back]")!.click();
  await settle();
  expect([...dialog.querySelectorAll(".mod-window__row")].find((row) => row.textContent?.includes("旅行備忘"))?.textContent).toContain("通用");
});

it("hides unconfirmed default DLC from a device locked as underage", async () => {
  const current = view();
  localStorage.setItem("hr-underage-until", String(Date.now() + 60_000));
  try {
    const dialog = await mountWindow(view({ items: [...current.items, {
      workshopId: "age-gated", name: "", kind: "dlc", residentChars: 0, status: "disabled", enabled: false,
      defaultAttached: true, requiresAdultConfirmation: true,
    }] }));
    expect(dialog.querySelectorAll(".mod-window__row")).toHaveLength(current.items.length);
    expect(ws.applyConversationMod).not.toHaveBeenCalled();
  } finally {
    localStorage.removeItem("hr-underage-until");
  }
});

it("shows the legacy default notice once and turns off a group with one versioned write", async () => {
  const current = view({ autoAttached: { id: "legacy-notice", count: 2 } });
  const dialog = await mountWindow(current);
  const notice = dialog.querySelector("[data-mod-auto-attached]")!;
  expect(notice.querySelector("[role=status]")!.textContent).toBe("已自動加入 2 個預設擴充。");
  ws.applyConversationMod.mockResolvedValue(view({ version: "rev2", autoAttached: undefined }));
  notice.querySelector<HTMLButtonElement>("button")!.click();
  await settle();
  expect(ws.applyConversationMod).toHaveBeenCalledWith("one-save", "rev1", {
    action: "disable_auto_attached", noticeId: "legacy-notice",
  }, "tok", undefined);
  expect(dialog.querySelector("[data-mod-auto-attached]")).toBeNull();
});

it("acknowledges the displayed legacy default when leaving the window", async () => {
  const current = view({ autoAttached: { id: "seen", count: 1, name: "雨夜 DLC" } });
  const dialog = await mountWindow(current);
  expect(dialog.querySelector("[data-mod-auto-attached]")?.textContent).toContain("雨夜 DLC");
  ws.applyConversationMod.mockResolvedValue(view({ version: "rev2", autoAttached: undefined }));
  dialog.querySelector<HTMLButtonElement>("[autofocus]")!.click();
  await settle();
  expect(ws.applyConversationMod).toHaveBeenCalledWith("one-save", "rev1", {
    action: "ack_default_attach", noticeId: "seen",
  }, "tok", undefined);
});

it.each(["seen", "next-batch", undefined])("refreshes a stale acknowledgement with current notice %s", async (latestId) => {
  const autoAttached = { id: "seen", count: 1, name: "雨夜 DLC" };
  const dialog = await mountWindow(view({ autoAttached }));
  ws.fetchConversationMods.mockResolvedValueOnce(view({
    version: "rev2", autoAttached: latestId ? { ...autoAttached, id: latestId } : undefined,
  }));
  ws.applyConversationMod.mockRejectedValueOnce(new ApiError(409, "Stale version", "selection_stale"))
    .mockResolvedValue(view({ version: "rev3" }));
  dialog.querySelector<HTMLButtonElement>("[autofocus]")!.click();
  await settle();

  const ack = { action: "ack_default_attach", noticeId: "seen" };
  expect(ws.fetchConversationMods).toHaveBeenCalledTimes(2);
  expect(ws.applyConversationMod.mock.calls).toEqual(latestId === "seen"
    ? [["one-save", "rev1", ack, "tok", undefined], ["one-save", "rev2", ack, "tok", undefined]]
    : [["one-save", "rev1", ack, "tok", undefined]]);
});

it("keeps the reopened save's latest notice when a stale acknowledgement fetch returns", async () => {
  const props = reactive({
    open: true, conversationId: "one-save", token: async () => "tok", acceptedTurn: 0,
    settingsChanged: 0, browseHref: "/cards/100001?tab=workshop",
  });
  ws.fetchConversationMods.mockResolvedValueOnce(view({
    autoAttached: { id: "seen", count: 1, name: "雨夜 DLC" },
  }));
  await mount(PlayModWindow, props);

  const oldRead = Promise.withResolvers<ConversationMods>();
  ws.fetchConversationMods.mockReturnValueOnce(oldRead.promise);
  ws.applyConversationMod.mockRejectedValueOnce(new ApiError(409, "Stale version", "selection_stale"));
  document.querySelector<HTMLButtonElement>("dialog.mod-window [autofocus]")!.click();
  await settle();
  expect(ws.fetchConversationMods).toHaveBeenCalledTimes(2);

  ws.fetchConversationMods.mockResolvedValueOnce(view({ version: "another" }));
  props.conversationId = "another-save";
  await settle();
  ws.fetchConversationMods.mockResolvedValueOnce(view({
    version: "rev3", autoAttached: { id: "new-batch", count: 1, name: "新批次 DLC" },
  }));
  props.conversationId = "one-save";
  await settle();
  expect(document.querySelector("[data-mod-auto-attached]")?.textContent ?? "").toContain("新批次 DLC");

  oldRead.resolve(view({ version: "rev2" }));
  await settle();
  expect(document.querySelector("[data-mod-auto-attached]")?.textContent ?? "").toContain("新批次 DLC");
  expect(ws.applyConversationMod).toHaveBeenCalledTimes(1);
});

const trialRows = (): ConversationMod[] => [
  { workshopId: "d", name: "雨夜篇", kind: "dlc", residentChars: 0, status: "resident", enabled: true, defaultAttached: true,
    packs: [{ id: "p", name: "港口", residentChars: 0, defaultEnabled: true, enabled: true }] },
  { workshopId: "mine", name: "我的書房", kind: "own", residentChars: 12, status: "resident", enabled: true },
  // A trial cannot confirm this one, so it must not ask.
  { workshopId: "adult", name: "", kind: "dlc", residentChars: 0, status: "unavailable", enabled: true, requiresAdultConfirmation: true },
];
// The ordinary play page opens a trial save without knowing it is one.
it.each([
  ["ordinary", undefined], ["trial", "mine"],
] as const)("a player's trial save opened from the %s page offers no switch that cannot work", async (_entry, trialWorkshopId) => {
  ws.fetchConversationMods.mockResolvedValue(view({ items: trialRows(), trialWorkshopId: "mine", availableCount: 2 }));
  await mount(PlayModWindow, {
    open: true, conversationId: "trial-save", trialWorkshopId, token: async () => "tok",
    acceptedTurn: 0, settingsChanged: 0, browseHref: "/cards/100001?tab=workshop",
  });
  const dialog = document.querySelector("dialog")!;
  expect(dialog.textContent).toContain("我的書房");
  dialog.querySelector<HTMLButtonElement>("[aria-expanded=false]")!.click();
  await settle();
  expect(dialog.textContent).toContain("港口");
  expect(dialog.querySelectorAll("[role=switch]")).toHaveLength(0);
  // Close and the pack list's own arrow; nothing else here can be changed in a trial.
  expect(dialog.querySelectorAll("button")).toHaveLength(2);
  expect(dialog.querySelectorAll("a")).toHaveLength(0);
  expect(ws.listUniversalMods).not.toHaveBeenCalled();
});

it.each([undefined, "mine"])("the card author switches a trial save from either page (%s)", async (trialWorkshopId) => {
  const advertised = view({ items: trialRows(), trialWorkshopId: "mine", canToggleTrialDlc: true });
  ws.fetchConversationMods.mockResolvedValue(advertised);
  await mount(PlayModWindow, {
    open: true, conversationId: "trial-save", trialWorkshopId, token: async () => "tok",
    acceptedTurn: 0, settingsChanged: 0, browseHref: "/cards/100001?tab=workshop",
  });
  const dialog = document.querySelector("dialog")!;
  dialog.querySelector<HTMLButtonElement>("[aria-expanded=false]")!.click();
  await settle();
  expect(dialog.querySelectorAll("[role=switch]")).toHaveLength(3);
  expect(dialog.querySelector("[data-mod-private]")).toBeNull();
  ws.applyConversationMod.mockResolvedValueOnce(view({ ...advertised, version: "rev2" }));
  dialog.querySelector<HTMLButtonElement>("[role=switch]")!.click();
  await settle();
  expect(ws.applyConversationMod).toHaveBeenCalledWith("trial-save", "rev1", { action: "toggle", workshopId: "d", enabled: false }, "tok", "mine");
});

it("says so when a switch is refused, and shows what is really on", async () => {
  const dialog = await mountWindow(view());
  ws.applyConversationMod.mockRejectedValueOnce(new ApiError(404, "not found", "not_found"));
  ws.fetchConversationMods.mockResolvedValue(view({ version: "rev2", items: [{ ...view().items[0], status: "disabled", enabled: false }] }));
  dialog.querySelectorAll<HTMLButtonElement>("[role=switch]")[1].click();
  await settle();
  const alert = dialog.querySelector("[role=alert]");
  expect(alert?.textContent).toContain("「月下書房」現在不能切換，設定維持原樣。");
  expect(alert?.querySelector("button")).toBeNull();
  expect([...dialog.querySelectorAll("[role=switch]")].map(el => el.getAttribute("aria-checked"))).toEqual(["false"]);
});
