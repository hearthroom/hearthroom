/**
 * 遊戲投稿與確認（任務 2026-12-16-game-definition-and-intake，ui.md §3–§5）：
 * 編輯頁投稿區的各種狀態、審核頁的遊戲確認區與頁籤。試玩步驟依 owner 12/16 裁定拿掉，畫面上不得再出現。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n, applyLocale, loadGamesMessages } from "../src/lib/i18n";
import { loadGameTags } from "../src/lib/game-tags";
import { gameSubmitState, promoImagesWrite } from "../src/lib/game-submit";

vi.mock("../src/lib/oauth", () => ({ restorePersisted: () => null, refresh: async () => null, persist: () => {}, revokeSession: async () => {}, beginLogin: async () => {} }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "card", setSurface: () => {} }));

import GameSubmitSection from "../src/components/editor/GameSubmitSection.vue";
import ReviewListTabs from "../src/components/ReviewListTabs.vue";

let app: App | null = null, el: HTMLElement | null = null;
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; document.body.innerHTML = ""; });
async function mount(comp: Component, props: Record<string, unknown>) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
  el = document.createElement("div"); document.body.append(el);
  setActivePinia(createPinia());
  app = createApp(comp, props).use(router).use(i18n);
  app.mount(el); await nextTick(); await nextTick();
  return el;
}
const text = (root: HTMLElement, sel: string) => root.querySelector(sel)?.textContent?.trim() ?? "";
beforeAll(async () => { await applyLocale("zh-Hant"); await loadGamesMessages("zh-Hant"); await loadGameTags(); });

describe("submission state", () => {
  it("shows not submitted without a declaration, and not sent when the site has no record yet", () => {
    expect(gameSubmitState(false, { status: "confirmed", versionId: "v", reason: null })).toBe("none");
    expect(gameSubmitState(true, null)).toBe("queued");
    expect(gameSubmitState(true, { status: "none", versionId: null, reason: null })).toBe("queued");
    expect(gameSubmitState(true, { status: "denied", versionId: "v", reason: "x" })).toBe("denied");
  });
});

describe("promo images after a withdrawal", () => {
  it("lets the site reuse the kept images when the author resubmits without touching them", () => {
    expect(promoImagesWrite(["/a", "/b"], ["/a", "/b"], true)).toEqual({});
  });
  it("sends the new order, a shorter list, or a clear when the author changed them", () => {
    expect(promoImagesWrite(["/b", "/a"], ["/a", "/b"], true)).toEqual({ promoImages: ["/b", "/a"] });
    expect(promoImagesWrite(["/b"], ["/a", "/b"], true)).toEqual({ promoImages: ["/b"] });
    expect(promoImagesWrite([], ["/a", "/b"], true)).toEqual({ promoImages: null });
  });
  it("keeps the declared card rule: empty images are left out", () => {
    expect(promoImagesWrite([], [], false)).toEqual({});
    expect(promoImagesWrite(["/a"], [], false)).toEqual({ promoImages: ["/a"] });
    expect(promoImagesWrite([], [], true)).toEqual({});
  });
});

describe("editor: submit as a game", () => {
  const base = { isNew: false, declared: false, published: false, review: null, reviewState: "ready", busy: false, saveFailed: false,
    tags: [] as number[], images: [] as string[], adult: false, tagsAlert: false, badImage: null };

  it("a new card cannot submit before it is saved", async () => {
    const root = await mount(GameSubmitSection, { ...base, isNew: true });
    expect(root.querySelector<HTMLButtonElement>("[data-game-submit-open]")!.disabled).toBe(true);
    expect(text(root, "[data-game-submit]")).toContain("先儲存卡片，才能投稿。");
  });

  it("opens the form in place with no play steps field; a submit without genres marks them and sends nothing", async () => {
    const sent: unknown[] = [];
    const root = await mount(GameSubmitSection, { ...base, onSubmit: (v: unknown) => sent.push(v) });
    expect(root.querySelector("[data-game-genres]")).toBeNull();
    root.querySelector<HTMLButtonElement>("[data-game-submit-open]")!.click();
    await nextTick();
    expect(root.querySelector("[data-game-genres]")).not.toBeNull();
    expect(root.querySelector("textarea")).toBeNull();
    expect(text(root, "[data-game-submit]")).not.toContain("試玩步驟");
    root.querySelector<HTMLButtonElement>("[data-game-submit-send]")!.click();
    await nextTick(); await nextTick();
    expect(text(root, "#game-genre-err")).toBe("至少選一個遊戲類型");
    expect(document.activeElement?.closest("[data-game-genres]")).not.toBeNull();
    expect(sent).toEqual([]);
  });

  it("sends with only the genres filled in", async () => {
    const sent: unknown[] = [];
    const root = await mount(GameSubmitSection, { ...base, tags: [19], onSubmit: (v: unknown) => sent.push(v) });
    root.querySelector<HTMLButtonElement>("[data-game-submit-open]")!.click();
    await nextTick();
    root.querySelector<HTMLButtonElement>("[data-game-submit-send]")!.click();
    expect(sent).toEqual([{ tags: [19] }]);
  });

  it("a declared card on a published card says the submission goes with the next version", async () => {
    const root = await mount(GameSubmitSection, { ...base, declared: true, published: true, tags: [19] });
    expect(text(root, "[data-game-submit-chip]")).toBe("尚未送出");
    expect(text(root, "[data-game-submit]")).toContain("投稿會隨下一個送出的版本進入確認");
    expect(root.querySelector("[data-game-submit-send]")).toBeNull();
    expect(root.querySelector("[data-game-withdraw]")).not.toBeNull();
  });

  it("an unpublished declared card says confirmation starts after it is sent", async () => {
    const root = await mount(GameSubmitSection, { ...base, declared: true, tags: [19] });
    expect(text(root, "[data-game-submit]")).toContain("卡片送審後才會進入確認");
  });

  it("shows the reviewer's note when it was not confirmed", async () => {
    const root = await mount(GameSubmitSection, { ...base, declared: true, tags: [19], review: { status: "denied", versionId: "v", reason: "看不出要怎麼玩" } });
    expect(text(root, "[data-game-submit-chip]")).toBe("未確認");
    expect(text(root, "[data-game-denied-reason]")).toContain("看不出要怎麼玩");
  });

  it("asks before withdrawing through the page", async () => {
    let withdrawn = 0;
    const root = await mount(GameSubmitSection, { ...base, declared: true, tags: [19], review: { status: "pending", versionId: "v", reason: null }, onWithdraw: () => withdrawn++ });
    expect(text(root, "[data-game-submit-chip]")).toBe("待確認");
    root.querySelector<HTMLButtonElement>("[data-game-withdraw]")!.click();
    expect(withdrawn).toBe(1);
  });

  it("only offers reload when the status cannot be read, without stale fields", async () => {
    let reloads = 0;
    const root = await mount(GameSubmitSection, { ...base, declared: true, tags: [19], reviewState: "error", onReload: () => reloads++ });
    expect(text(root, "[data-game-submit]")).toContain("投稿狀態無法載入。");
    expect(root.querySelector("[data-game-genres]")).toBeNull();
    expect(root.querySelector("[data-game-submit-chip]")).toBeNull();
    root.querySelector<HTMLButtonElement>("[data-game-submit-reload]")!.click();
    expect(reloads).toBe(1);
  });
});

describe("review tabs", () => {
  it("has no separate games tab: game submissions stay in the card review lists", async () => {
    const root = await mount(ReviewListTabs, { active: "updates", counts: { new: 1, updates: 2, dropped: 0 } });
    const tabs = [...root.querySelectorAll<HTMLElement>("[data-review-tab]")].map((t) => t.dataset.reviewTab);
    expect(tabs).toEqual(["new", "manual", "updates", "dropped", "history"]);
  });
});
