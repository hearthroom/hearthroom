/**
 * 名字旁的勳章列：只放展示中徽章的圖，說明寫在氣泡裡（滑鼠移上去、鍵盤停上去、手指點一下）；
 * 作者沒有對外可見的徽章時整列連同「全部徽章」連結都不出現。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n, applyLocale } from "../src/lib/i18n";
const api = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../src/lib/community", async (original) => ({ ...(await original<object>()), communityRequest: api.request }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ profile: { handle: "me" }, accessToken: async () => "token" }) }));
import WornBadges from "../src/components/WornBadges.vue";

let app: App, el: HTMLDivElement;
const settle = async () => { for (let i = 0; i < 4; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); } };
const badge = (key: string, extra: Record<string, unknown> = {}) => ({ key, icon: "star", category: "creation", titles: { en: `Title ${key}` }, descriptions: { en: `How to get ${key}` }, state: "earned", earnedAt: Date.UTC(2026, 9, 20), expiresAt: null, ...extra });
async function mount(collection: unknown, props: Record<string, unknown> = { handle: "moon" }) {
  api.request.mockResolvedValue(collection);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
  app = createApp(WornBadges, props).use(router).use(i18n); app.mount(el); await settle();
}
beforeEach(async () => { vi.clearAllMocks(); await applyLocale("en"); el = document.createElement("div"); document.body.append(el); });
afterEach(() => { app?.unmount(); el.remove(); document.body.innerHTML = ""; vi.restoreAllMocks(); });

it("lists featured badges in the member's order, names board honors in full and counts repeats", async () => {
  await mount({ items: [badge("a"), badge("rank_clean_week_1", { icon: "award", category: "rank", count: 3, lastPeriod: "2026-11-02" }), badge("b")], featured: ["rank_clean_week_1", "a"] });
  expect(api.request).toHaveBeenCalledWith("/community/members/moon/badges", undefined);
  const medals = [...el.querySelectorAll(".worn__row button")];
  // 只有圖，名字給讀屏器；上過兩次以上的榜在角上寫次數
  expect(medals.map((m) => m.getAttribute("aria-label"))).toEqual(["SFW Weekly #1 ×3", "Title a"]);
  expect(medals[1].textContent).toBe("");
  expect(medals[0].querySelector(".worn__times")?.textContent).toBe("×3");
  expect(medals[0].querySelector(".rank-badge")).not.toBeNull();
  expect(el.querySelector(".worn__all")?.textContent).toBe("All badges (3)");
  expect(el.querySelector(".worn__all")?.getAttribute("href")).toBe("/authors/moon/badges");
});

it("shows nothing at all when the author has no public badges", async () => {
  await mount({ items: [], featured: [] });
  expect(el.querySelector(".worn")).toBeNull();
});

it("keeps the link but no empty row when badges are earned but none are featured", async () => {
  await mount({ items: [badge("a")], featured: [] });
  expect(el.querySelector(".worn__row")).toBeNull();
  expect(el.querySelector(".worn__all")?.textContent).toBe("All badges (1)");
});

const medal = (i = 0) => el.querySelectorAll<HTMLButtonElement>(".worn__row button")[i]!;
const tip = () => document.querySelector(".worn-tip");
const pointer = (type: string, pointerType: string) => Object.assign(new MouseEvent(type), { pointerType });

it("a mouse shows the bubble on hover with name, rarity, condition and period, and hides it on leave", async () => {
  await mount({ items: [badge("rank_all_month_10", { icon: "award", category: "rank", count: 1, lastPeriod: "2026-10-01" })], featured: ["rank_all_month_10"] });
  expect(tip()).toBeNull();
  medal().dispatchEvent(pointer("pointerenter", "mouse")); await settle();
  expect(tip()?.querySelector("b")?.textContent).toBe("Overall Monthly Top 10");
  expect(tip()?.querySelector(".worn-tip__rarity")?.textContent).toBeTruthy();
  expect(tip()?.textContent).toContain("How to get rank_all_month_10");
  expect(tip()?.textContent).toContain("Honor for October 2026");
  expect(medal().getAttribute("aria-describedby")).toBe(tip()?.id);
  // 滑鼠停著點一下不會把氣泡關掉
  medal().click(); await settle();
  expect(tip()).not.toBeNull();
  medal().dispatchEvent(pointer("pointerleave", "mouse")); await settle();
  expect(tip()).toBeNull();
});

it("a finger taps to open, taps another to switch, and taps again, elsewhere, scrolls or Escape to close", async () => {
  await mount({ items: [badge("a"), badge("b")], featured: ["a", "b"] });
  const tap = async (i: number) => { medal(i).dispatchEvent(pointer("pointerenter", "touch")); medal(i).dispatchEvent(pointer("pointerleave", "touch")); medal(i).click(); await settle(); };
  await tap(0); expect(tip()?.textContent).toContain("Title a");
  await tap(1); expect(tip()?.textContent).toContain("Title b");
  await tap(1); expect(tip()).toBeNull();
  await tap(0); document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); await settle(); expect(tip()).toBeNull();
  await tap(0); window.dispatchEvent(new Event("scroll")); await settle(); expect(tip()).toBeNull();
  await tap(0); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await settle(); expect(tip()).toBeNull();
});

it("uses the collection the profile page already loaded instead of asking again", async () => {
  await mount(null, { handle: "me", own: true, collection: { items: [badge("a")], featured: ["a"], public: true } });
  expect(api.request).not.toHaveBeenCalled();
  expect(el.querySelector(".worn__all")?.getAttribute("href")).toBe("/me/badges");
});

it("keeps the entry to the badges page on your own profile even before you earn anything", async () => {
  await mount(null, { handle: "me", own: true, collection: { items: [], featured: [], public: false } });
  expect(el.querySelector(".worn__row")).toBeNull();
  expect(el.querySelector(".worn__all")?.getAttribute("href")).toBe("/me/badges");
});
