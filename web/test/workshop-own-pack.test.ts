/**
 * 玩家替別人的卡做的擴充：沒有公開也列在自己的對話裡；真的沒有別人看得到時才標「只有你看得到」。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import type { ConversationMod, ConversationMods } from "../src/lib/workshop-mods";

const ws = vi.hoisted(() => ({ listUniversalMods: vi.fn(), fetchConversationMods: vi.fn(), applyConversationMod: vi.fn() }));
vi.mock("../src/lib/workshop", async (original) => ({ ...(await original<object>()), ...ws }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ me: { accountNumId: 7 }, accessToken: async () => "tok" }) }));
import PlayModWindow from "../src/components/workshop/PlayModWindow.vue";

let app: App | undefined;
const settle = async () => { for (let i = 0; i < 8; i++) { await nextTick(); await Promise.resolve(); } };
beforeEach(() => { i18n.global.locale.value = "zh-Hant"; ws.listUniversalMods.mockResolvedValue({ items: [] }); });
afterEach(() => { app?.unmount(); app = undefined; document.body.innerHTML = ""; vi.clearAllMocks(); });

const own = (over: Partial<ConversationMod> = {}): ConversationMod => ({
  workshopId: "mine", name: "雨夜的書店", kind: "own", onlyMe: true, residentChars: 320, status: "disabled", reason: "player_disabled", enabled: false, ...over,
});
const view = (item: ConversationMod): ConversationMods => ({
  version: "rev1", triggeredCount: 0, availableCount: 0, workshopClosed: false, privateEntryCount: 0, activePrivateEntryCount: 0,
  items: [{ workshopId: "d", name: "雨夜篇", kind: "dlc", residentChars: 0, status: "resident", enabled: true }, item],
});

async function open(item: ConversationMod) {
  ws.fetchConversationMods.mockResolvedValue(view(item));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:rest(.*)*", component: { render: () => null } }] });
  await router.push("/play/x");
  await router.isReady();
  const root = document.createElement("div"); document.body.append(root);
  app = createApp({ render: () => h(PlayModWindow, {
    open: true, conversationId: "c1", token: async () => "tok", browseHref: "/cards/100001?tab=workshop", acceptedTurn: 0, settingsChanged: 0,
  }) });
  app.use(i18n); app.use(router); app.mount(root);
  await settle();
  return [...document.querySelectorAll<HTMLElement>(".mod-window__list > li")].find(row => row.textContent?.includes("雨夜的書店"))!;
}

it("lists the player's own extension as theirs alone and switches it on", async () => {
  const row = await open(own());
  expect(row.querySelector(".chip")?.textContent).toBe("我的擴充");
  expect(row.querySelector("[data-mod-own]")?.textContent).toBe("只有你看得到");
  const toggle = row.querySelector<HTMLButtonElement>("[role=switch]")!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  ws.applyConversationMod.mockResolvedValue(view(own({ enabled: true, status: "resident", reason: undefined })));
  toggle.click();
  await settle();
  expect(ws.applyConversationMod).toHaveBeenCalledWith("c1", "rev1", { action: "toggle", workshopId: "mine", enabled: true }, "tok", undefined);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(row.textContent).toContain("320");
});

it("does not call it private once the card's author can read it", async () => {
  const row = await open(own({ onlyMe: undefined }));
  expect(row.querySelector(".chip")?.textContent).toBe("我的擴充");
  expect(row.querySelector("[data-mod-own]")).toBeNull();
});

it("names a row that has no title", async () => {
  await open(own({ name: "" }));
  const row = [...document.querySelectorAll<HTMLElement>(".mod-window__list > li")].find(li => li.textContent?.includes("我的擴充"))!;
  expect(row.querySelector("strong")?.textContent).toBe("未命名擴充");
  expect(row.querySelector("[role=switch]")?.getAttribute("aria-label")).toContain("未命名擴充");
});

it("says why an oversized extension is not applied", async () => {
  const row = await open(own({ enabled: true, reason: "constant_char_limit", residentChars: 1800 }));
  expect(row.querySelector("[data-mod-over]")?.textContent).toContain("1,500");
  expect(row.textContent).not.toContain("1,800");
});

it("names every kind in all five languages", () => {
  for (const locale of ["zh-Hant", "zh-Hans", "en", "ja", "ko"] as const) {
    i18n.global.locale.value = locale;
    for (const kind of ["dlc", "ext", "universal", "own"]) expect(i18n.global.te(`workshop.window.layer.${kind}`), `${locale} ${kind}`).toBe(true);
  }
});
