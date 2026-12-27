/**
 * 對話頁的卡片資訊面板（任務 2026-11-06-play-info-panel，規格 2026-11-04-play-info-panel-design/ui.md）：
 * 三個分頁（資訊預設、評論、榜單），疊在畫布上；第一次打開才掛，關掉只藏起來，草稿與分頁都留著；
 * 作者關評論就沒有評論分頁；投訴在宿主開表單，卡片頁連結另開新分頁；榜單只列拿到的榮譽，沒有就不畫那一塊。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, inject, nextTick, ref, type App } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n, applyLocale, LOCALE_CODES } from "../src/lib/i18n";
import { withLocale } from "../src/router";
import { PLAY_PANEL_LINKS, playReportEntry, playSocial, registerPlayCard } from "../src/lib/play-social";
import { cardMicrophone } from "../src/lib/card-microphone";
import type { CommunityCard } from "../src/lib/types";

vi.mock("../src/lib/oauth", () => ({ restorePersisted: () => null, refresh: async () => null, persist: () => {}, revokeSession: async () => {}, beginLogin: async () => {} }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "play", setSurface: () => {} }));
const api = vi.hoisted(() => ({
  fetchCard: vi.fn(), fetchCardScore: vi.fn(), fetchCardHonors: vi.fn(), fetchRoleDetail: vi.fn(),
}));
vi.mock("../src/lib/api", async (orig) => ({ ...(await orig<typeof import("../src/lib/api")>()), ...api }));
vi.mock("../src/components/CommentPanel.vue", () => ({
  default: defineComponent({
    emits: ["count"],
    setup(_, { emit }) {
      const draft = ref("");
      emit("count", 7);
      return () => h("textarea", { class: "cmt-stub", value: draft.value, onInput: (e: Event) => { draft.value = (e.target as HTMLTextAreaElement).value; } });
    },
  }),
}));
vi.mock("../src/components/CardSpendLeaderboard.vue", () => ({
  // Reports whether it sits under the panel's "links open in a new tab" provider (the real board's player names read it).
  default: defineComponent({ props: ["cardId", "layout"], setup: (p) => { const newTab = inject(PLAY_PANEL_LINKS, false); return () => h("section", { class: "spend-stub", "data-layout": p.layout, "data-new-tab": String(newTab) }); } }),
}));

import PlayInfoPanel from "../src/components/PlayInfoPanel.vue";

const CARD: CommunityCard = {
  id: "c1", roleId: "role", num: 100021, zone: "zh", name: "夜行偵探", summary: "民國背景推理",
  names: { zh: "夜行偵探", en: "", ja: "", ko: "" }, summaries: { zh: "民國背景推理", en: "", ja: "", ko: "" },
  avatarUrl: null, backgroundUrl: null, slug: null, tags: ["推理", "民國"], fandom: "",
  author: { handle: "abcdefgh", accountNumId: 7, name: "月光", avatar: "" },
  talkNum: 1200, followNum: 0, favoriteCount: 30, trending: 0, heat: 50, registeredAt: 1, syncedAt: 1, provider: "retired", rating: "G", honors: [],
} as unknown as CommunityCard;

let app: App | null = null;
let wide = false;
async function mount(card: Partial<CommunityCard> = {}, detail: { comments: boolean; readme: string } | null = { comments: true, readme: "" }, hash = "") {
  registerPlayCard({ roleId: "role", cardId: "c1", provider: "retired", card: { ...CARD, ...card } as CommunityCard });
  playSocial.detail = detail;
  const host = document.body.appendChild(document.createElement("div"));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:locale?/play/:id", component: { template: "<div />" } }] });
  await router.push(withLocale(`/play/100021${hash}`, i18n.global.locale.value));
  app = createApp(PlayInfoPanel).use(createPinia()).use(router).use(i18n);
  app.mount(host);
  await nextTick();
  return router;
}
async function flush() { for (let i = 0; i < 6; i++) { await nextTick(); await Promise.resolve(); } }
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
const shown = (el: Element | null) => !!el && (el as HTMLElement).style.display !== "none" && !(el as HTMLElement).closest('[style*="display: none"]');

beforeEach(async () => {
  // 頭像與名字樣式會去問公開外觀；這裡不測它
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  // 預設手機寬度（底部面板）；桌機案例自己改 wide
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: wide && query.includes("min-width: 760px"), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  wide = false;
  await applyLocale("zh-Hant");
  api.fetchCard.mockResolvedValue(CARD);
  api.fetchCardScore.mockResolvedValue({ average: 4.5, count: 12, histogram: [0, 0, 1, 3, 8], mine: null });
  api.fetchCardHonors.mockResolvedValue([]);
});
afterEach(() => { vi.unstubAllGlobals(); app?.unmount(); app = null; registerPlayCard(null); document.body.innerHTML = ""; vi.clearAllMocks(); });

describe("PlayInfoPanel", () => {
  it("mounts nothing and asks for nothing until the player first opens it", async () => {
    await mount();
    expect(dialog()).toBeNull();
    expect(api.fetchCardScore).not.toHaveBeenCalled();
    playSocial.open = true;
    await flush();
    expect(dialog()?.getAttribute("aria-label")).toBe("卡片資訊");
    expect(tabs().map(t => t.textContent?.replace(/\d+$/, "").trim())).toEqual(["資訊", "評論", "榜單"]);
    expect(tabs()[0].getAttribute("aria-selected")).toBe("true");
    // Focus lands on the panel itself, so a touch open draws no focus ring on a tab.
    expect(document.activeElement).toBe(dialog());
    expect(api.fetchCardScore).toHaveBeenCalledTimes(1);
    // The card read when the play page opened paints the header at once.
    expect(document.querySelector(".pip-info__name")?.textContent).toContain("夜行偵探");
  });

  it.each(LOCALE_CODES)("%s: opens and closes the heat explanation without leaving the panel", async (locale) => {
    await applyLocale(locale);
    await mount();
    playSocial.open = true;
    await flush();
    const toggle = dialog()!.querySelector<HTMLButtonElement>(".pip-info__stats dt button")!;
    expect(toggle).not.toBeNull();
    expect(toggle.textContent?.trim()).toBe(i18n.global.t("card.stat.heat"));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const hint = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(hint).not.toBeNull();
    expect(shown(hint)).toBe(false);
    toggle.click();
    await flush();
    expect(shown(hint)).toBe(true);
    expect(hint.textContent).toBe(i18n.global.t("card.stat.heatHint"));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.closest("[title]")).toBeNull();
    expect(dialog()!.querySelectorAll(".pip-info__stats dd")[1].textContent).toBe("50");
    toggle.click();
    await flush();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(shown(hint)).toBe(false);
    expect(shown(dialog())).toBe(true);
  });

  it("resets heat help across languages, tabs, panel sessions and cards", async () => {
    const router = await mount({ heat: 0 });
    playSocial.open = true;
    await flush();
    expect(dialog()!.querySelectorAll(".pip-info__stats dd")[1].textContent).toBe("—");
    const button = () => dialog()!.querySelector<HTMLButtonElement>(".pip-info__stats dt button")!;
    async function openHelp() {
      expect(button().getAttribute("aria-expanded")).toBe("false");
      button().click();
      await flush();
      expect(button().getAttribute("aria-expanded")).toBe("true");
    }
    await openHelp();
    await applyLocale("en");
    await router.push("/en/play/100021");
    await flush();
    await openHelp();
    tabs()[1].click();
    await flush();
    tabs()[0].click();
    await flush();
    await openHelp();
    playSocial.open = false;
    await flush();
    playSocial.open = true;
    await flush();
    await openHelp();
    registerPlayCard({ roleId: "next", cardId: "c2", provider: "retired", card: { ...CARD, id: "c2" } });
    await flush();
    playSocial.open = true;
    await flush();
    expect(button().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens the comments tab when sign-in returns to the play page's comment anchor", async () => {
    await mount({}, { comments: true, readme: "" }, "#comments");
    await flush();
    expect(shown(dialog())).toBe(true);
    expect(tabs()[1].getAttribute("aria-selected")).toBe("true");
    expect(shown(document.querySelector(".cmt-stub"))).toBe(true);
  });

  it("has no comments tab when the author turned comments off", async () => {
    await mount({}, { comments: false, readme: "" });
    playSocial.open = true;
    await flush();
    expect(tabs().map(t => t.textContent?.trim())).toEqual(["資訊", "榜單"]);
    expect(document.querySelector(".cmt-stub")).toBeNull();
  });

  it("keeps the comment draft and the last tab across close and reopen, and across tab switches", async () => {
    await mount();
    playSocial.open = true;
    await flush();
    tabs()[1].click();
    await flush();
    const input = document.querySelector<HTMLTextAreaElement>(".cmt-stub")!;
    input.value = "寫到一半";
    input.dispatchEvent(new Event("input"));
    expect(tabs()[1].textContent).toContain("7");
    tabs()[2].click();
    await flush();
    tabs()[1].click();
    await flush();
    playSocial.open = false;
    await flush();
    await new Promise((done) => setTimeout(done, 30));
    expect(shown(dialog())).toBe(false);
    playSocial.open = true;
    await flush();
    expect(playSocial.tab).toBe("comments");
    expect(document.querySelector<HTMLTextAreaElement>(".cmt-stub")).toBe(input);
    expect(input.value).toBe("寫到一半");
    // Reopening refreshes the card quietly.
    expect(api.fetchCard).toHaveBeenCalledTimes(1);
  });

  it("switches tabs with the arrow keys", async () => {
    await mount();
    playSocial.open = true;
    await flush();
    tabs()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await flush();
    expect(playSocial.tab).toBe("comments");
    tabs()[1].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    tabs()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    await flush();
    expect(playSocial.tab).toBe("rankings");
  });

  it("opens the card page in a new tab and the report form without leaving play", async () => {
    await mount({ tags: ["推理"], fandom: "福爾摩斯" });
    const open = vi.fn();
    playReportEntry.value = { roleId: "role-1", label: "Card report", open };
    try {
      playSocial.open = true;
      await flush();
      const links = [...dialog()!.querySelectorAll<HTMLAnchorElement>("a[href]")];
      expect(links).toHaveLength(1);
      expect(links[0].target).toBe("_blank");
      expect(links[0].rel).toContain("noopener");
      expect(new URL(links[0].href).pathname).toBe("/cards/100021");
      expect(dialog()!.querySelector(".pip-info__chips a")).toBeNull();
      expect(dialog()!.querySelector(".pip-info__chips")?.textContent).toContain("#推理");
      dialog()!.querySelector<HTMLButtonElement>("button.pip-info__report")!.click();
      expect(open).toHaveBeenCalledOnce();
      expect(playSocial.open).toBe(false);
    } finally { playReportEntry.value = null; }
  });

  it("shows one line when the card has no honors and no kindred-spirit board", async () => {
    await mount();
    playSocial.tab = "rankings";
    playSocial.open = true;
    await flush();
    expect(api.fetchCardHonors).not.toHaveBeenCalled();
    expect(document.querySelector(".pip-rank__honors")).toBeNull();
    expect(document.querySelector(".pip-rank__empty")?.textContent).toBe("這張卡還沒有榜單紀錄");
  });

  it("lists only the honors earned, with ×N, and the kindred-spirit board for Harbor cards", async () => {
    api.fetchCardHonors.mockResolvedValue([
      { zone: "clean", window: "day", band: 1, period: "2026-11-03", at: 1 },
      { zone: "clean", window: "day", band: 1, period: "2026-11-04", at: 2 },
      { zone: "all", window: "week", band: 3, period: "2026-11-02", at: 3 },
    ]);
    await mount({ provider: "arkolink", honors: [{ zone: "clean", window: "day", band: 1 }, { zone: "all", window: "week", band: 3 }] });
    playSocial.tab = "rankings";
    playSocial.open = true;
    await flush();
    const labels = [...document.querySelectorAll(".pip-rank__honors .badge-label")];
    expect(labels.map(l => `${l.querySelector(".badge-label__text")?.textContent}${l.querySelector(".badge-label__times")?.textContent ?? ""}`)).toEqual(["清水日榜第一×2", "綜合週榜前三"]);
    expect(document.querySelector(".pip-rank__all")?.textContent).toBe("查看全部 3 項");
    expect(document.querySelector(".spend-stub")?.getAttribute("data-layout")).toBe("summary");
    expect(document.querySelector(".pip-rank__empty")).toBeNull();
  });

  it("closes on Escape unless a dialog opened from the panel is on top", async () => {
    await mount();
    playSocial.open = true;
    await flush();
    const nested = document.body.appendChild(document.createElement("div"));
    nested.className = "modal-backdrop";
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(playSocial.open).toBe(true);
    nested.remove();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(playSocial.open).toBe(false);
  });

  it("keeps swipes and the wheel from reaching the chat below unless the pane under the finger can still scroll", async () => {
    await mount();
    playSocial.open = true;
    await flush();
    const pane = document.querySelector<HTMLElement>("#pip-pane-info")!;
    pane.style.overflowY = "auto";
    const geometry = (box: { scrollHeight: number; clientHeight: number; scrollTop?: number }) => {
      Object.defineProperty(pane, "scrollHeight", { configurable: true, value: box.scrollHeight });
      Object.defineProperty(pane, "clientHeight", { configurable: true, value: box.clientHeight });
      Object.defineProperty(pane, "scrollTop", { configurable: true, writable: true, value: box.scrollTop ?? 0 });
    };
    const swipe = (target: Element, fromY: number, toY: number) => {
      const at = (y: number) => [{ clientX: 100, clientY: y }];
      const start = new Event("touchstart", { bubbles: true, cancelable: true });
      Object.defineProperty(start, "touches", { value: at(fromY) });
      target.dispatchEvent(start);
      const move = new Event("touchmove", { bubbles: true, cancelable: true });
      Object.defineProperty(move, "touches", { value: at(toY) });
      target.dispatchEvent(move);
      return move.defaultPrevented;
    };
    const inside = pane.querySelector(".pip-info__summary")!;
    geometry({ scrollHeight: 200, clientHeight: 400 });
    expect(swipe(inside, 300, 200)).toBe(true);
    geometry({ scrollHeight: 1000, clientHeight: 400, scrollTop: 0 });
    expect(swipe(inside, 300, 200)).toBe(false);
    expect(swipe(inside, 200, 300)).toBe(true);
    geometry({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 });
    expect(swipe(inside, 300, 200)).toBe(true);
    expect(swipe(inside, 200, 300)).toBe(false);
    geometry({ scrollHeight: 1000, clientHeight: 400, scrollTop: 100 });
    expect(swipe(document.querySelector(".pip__tabs")!, 300, 200)).toBe(true);
    expect(swipe(document.querySelector(".pip")!, 300, 200)).toBe(true);
    geometry({ scrollHeight: 200, clientHeight: 400 });
    const wheel = new WheelEvent("wheel", { deltaY: 40, bubbles: true, cancelable: true });
    inside.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
  });

  it("closes when the handle is dragged down past 80px, and snaps back when not", async () => {
    await mount();
    playSocial.open = true;
    await flush();
    const handle = document.querySelector<HTMLElement>(".pip__handle")!;
    const pointer = (type: string, y: number) => { const e = new MouseEvent(type, { bubbles: true, clientY: y }); Object.defineProperty(e, "pointerId", { value: 1 }); handle.dispatchEvent(e); };
    pointer("pointerdown", 100); pointer("pointermove", 150); pointer("pointerup", 150);
    expect(playSocial.open).toBe(true);
    pointer("pointerdown", 100); pointer("pointermove", 200); pointer("pointerup", 200);
    expect(playSocial.open).toBe(false);
  });

  it("on a wide window floats beside the chat without a mask, below the stage header", async () => {
    wide = true;
    const header = document.body.appendChild(document.createElement("div"));
    header.setAttribute("data-lt", "header");
    header.getBoundingClientRect = () => ({ bottom: 64 } as DOMRect);
    await mount();
    playSocial.open = true;
    await flush();
    const overlay = document.querySelector<HTMLElement>(".pip")!;
    expect(overlay.classList.contains("pip--side")).toBe(true);
    expect(dialog()?.getAttribute("aria-modal")).toBe("false");
    expect(overlay.style.getPropertyValue("--pip-top")).toBe("64px");
    expect(document.querySelector(".pip__handle")).toBeNull();
    // Clicking beside the panel reaches the chat; it does not close the panel.
    overlay.click();
    expect(playSocial.open).toBe(true);
  });

  it("is not held open by the stage's closed popups, which keep aria-modal on hidden content", async () => {
    // canvas-popup.vue: the closed popup root is hidden + inert, its content still says aria-modal="true".
    const popup = document.body.appendChild(document.createElement("div"));
    popup.hidden = true;
    popup.setAttribute("inert", "");
    popup.innerHTML = '<div role="dialog" aria-modal="true"></div>';
    await mount();
    playSocial.open = true;
    await flush();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(playSocial.open).toBe(false);
  });

  it("on a wide window leaves Esc to the chat when focus is outside the panel, and ignores IME composition", async () => {
    wide = true;
    await mount();
    playSocial.open = true;
    await flush();
    const composer = document.body.appendChild(document.createElement("textarea"));
    composer.focus();
    composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(playSocial.open).toBe(true);
    const tab = tabs()[0];
    tab.focus();
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }));
    expect(playSocial.open).toBe(true);
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(playSocial.open).toBe(false);
    // Clicking plain text inside the panel drops focus to body; Esc still closes it.
    playSocial.open = true;
    await flush();
    (document.activeElement as HTMLElement | null)?.blur();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(playSocial.open).toBe(false);
  });

  it("keeps the header and shows an error with reload when the card details could not be read", async () => {
    await mount({}, null);
    playSocial.detailStatus = "failed";
    playSocial.open = true;
    await flush();
    expect(document.querySelector(".pip-info__name")?.textContent).toContain("夜行偵探");
    const notice = document.querySelector<HTMLElement>(".pip-info__error")!;
    expect(notice.textContent).toContain("卡片資訊暫時無法載入");
    api.fetchRoleDetail.mockResolvedValueOnce({ roleReadme: "# 介紹" });
    notice.querySelector("button")!.click();
    await flush();
    expect(api.fetchRoleDetail).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".pip-info__error")).toBeNull();
    expect(document.querySelector(".pip-info__intro-wrap")).not.toBeNull();
  });

  it("draws a placeholder for the introduction while the card details are still loading", async () => {
    await mount({}, null);
    playSocial.detailStatus = "loading";
    playSocial.open = true;
    await flush();
    const ghost = document.querySelector(".pip-info__intro-ghost");
    expect(ghost).not.toBeNull();
    // The loading region is announced as busy; the header stays readable and is not marked busy.
    expect(ghost?.closest('[aria-busy="true"]')?.getAttribute("aria-label")).toBe("介紹");
    expect(ghost?.closest('[aria-hidden="true"]')).toBeNull();
    expect(document.querySelector(".pip-info__head")?.closest('[aria-busy="true"]')).toBeNull();
  });

  it("keeps Tab inside the phone sheet: past the last link it wraps to the first control, skipping hidden tabs' controls", async () => {
    await mount();
    playSocial.open = true;
    await flush();
    const tab = (target: Element, shift = false) => {
      const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true, cancelable: true });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const links = [...dialog()!.querySelectorAll<HTMLAnchorElement>("a[href]")];
    const lastLink = links[links.length - 1];
    lastLink.focus();
    expect(tab(lastLink)).toBe(true);
    const first = document.activeElement as HTMLElement;
    expect(first.getAttribute("role")).toBe("tab");
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(tab(first, true)).toBe(true);
    expect(document.activeElement).toBe(lastLink);
    // From the panel itself (where focus lands on open), Shift+Tab stays inside too.
    dialog()!.focus();
    expect(tab(dialog()!, true)).toBe(true);
    expect(document.activeElement).toBe(lastLink);
  });

  it("tells the pieces it reuses to open their links in a new tab, so a player name never replaces the play page", async () => {
    await mount({ provider: "arkolink" });
    playSocial.tab = "rankings";
    playSocial.open = true;
    await flush();
    expect(document.querySelector(".spend-stub")?.getAttribute("data-new-tab")).toBe("true");
  });

  it("shows the insufficient-ratings notice instead of average and star when rating count is under 5", async () => {
    api.fetchCardScore.mockResolvedValueOnce({ average: 2.5, count: 2, sufficient: false, histogram: [1, 0, 0, 1, 0], mine: null });
    await mount();
    playSocial.open = true;
    await flush();
    const scoreEl = document.querySelector(".pip-info__score")!;
    expect(scoreEl.textContent?.trim()).toBe("評分樣本過少");
    expect(scoreEl.querySelector(".pip-info__star")).toBeNull();
  });
});

describe("the card's microphone switch", () => {
  afterEach(() => { cardMicrophone.value = null; vi.restoreAllMocks(); });
  const row = () => document.querySelector<HTMLElement>("[data-card-microphone]");
  const browser = (state: string) => vi.spyOn(navigator.permissions, "query").mockResolvedValue({ state } as PermissionStatus);

  it("appears only for a card that can use the microphone, and reflects the player's choice", async () => {
    browser("prompt");
    await mount(); playSocial.open = true; await flush();
    expect(row()).toBeNull();
    const choose = vi.fn();
    cardMicrophone.value = { roleId: "role", choice: null, choose }; await flush();
    const toggle = row()!.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(row()!.textContent).toContain("已關閉");
    toggle.click();
    expect(choose).toHaveBeenLastCalledWith(true);
    cardMicrophone.value = { roleId: "role", choice: "allowed", choose }; await flush();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(row()!.textContent).toContain("已允許");
    toggle.click();
    expect(choose).toHaveBeenLastCalledWith(false);
  });

  it("offers to reload where this page cannot record, keeps the button's width while it works, and recovers when it does not go", async () => {
    browser("prompt");
    let done: (went: boolean) => void = () => {};
    const reload = vi.fn(() => new Promise<boolean>((r) => { done = r; }));
    cardMicrophone.value = { roleId: "role", choice: null, choose: () => {}, reload };
    await mount(); playSocial.open = true; await flush();
    expect(row()!.querySelector('[role="switch"]')).toBeNull();
    expect(row()!.textContent).toContain("重新載入後就能錄音，打好的字會保留。");
    const button = row()!.querySelector<HTMLButtonElement>("button")!;
    button.click(); await flush(); button.click();
    expect(reload).toHaveBeenCalledOnce();
    expect([button.disabled, button.getAttribute("aria-busy"), button.textContent]).toEqual([true, "true", "重新載入"]);
    done(false); await flush();
    expect(button.disabled).toBe(false);
  });

  it("says when the browser itself is what blocks it, and asks again each time the panel opens", async () => {
    browser("denied");
    cardMicrophone.value = { roleId: "role", choice: "allowed", choose: () => {} };
    await mount(); playSocial.open = true; await flush();
    expect(row()!.textContent).toContain("瀏覽器已封鎖");
    playSocial.open = false; await flush();
    browser("granted");
    playSocial.open = true; await flush();
    expect(row()!.textContent).toContain("已允許");
  });
});
