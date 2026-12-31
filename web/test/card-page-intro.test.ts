import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";

vi.mock("../src/lib/oauth", () => ({
  restorePersisted: () => null,
  refresh: async () => null,
  persist: () => {},
  revokeSession: async () => {},
  beginLogin: async () => {},
}));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "card", setSurface: () => {} }));
vi.mock("moonstage/stage", () => ({}));
vi.mock("moonstage/stage.css", () => ({}));
import CardPage from "../src/pages/CardPage.vue";
import { forgetCards, rememberCard } from "../src/lib/card-memory";
import { setGamesForTest } from "../src/lib/features";
import type { CommunityCard } from "../src/lib/types";

/**
 * 每次審核通過都會換一個 roleId（托管的核准版本）。上一屏（榜單、我的卡片）記住的還是舊的那個，
 * 卡片頁先用它畫、先用它讀介紹；伺服器那份回來之後，介紹要跟著新的 roleId 走。
 */
const CARD = {
  id: "abc", roleId: "role-new", num: 100021, zone: "zh", name: "夜行偵探", summary: "民國背景推理",
  names: { zh: "夜行偵探", en: "", ja: "", ko: "" }, summaries: { zh: "民國背景推理", en: "", ja: "", ko: "" },
  avatarUrl: "", backgroundUrl: "", landscapeUrl: null, slug: null, tags: [],
  author: { handle: null, accountNumId: 7, name: "月光", avatar: "" },
  talkNum: 0, followNum: 0, trending: 0, registeredAt: 1, syncedAt: 1, provider: "arkolink", rating: null,
  isGame: false, promoImages: [], status: "listed",
};

let app: App | null = null;
let el: HTMLElement | null = null;
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; vi.unstubAllGlobals(); forgetCards(); setGamesForTest(null); });

/** 卡片與每個 roleId 的介紹都由測試決定什麼時候回來。 */
async function page(shownRoleId: string | null, card: Record<string, unknown> = CARD) {
  const waiting = new Map<string, (status?: number) => void>();
  const asked: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const hold = (key: string, body: unknown) => new Promise<Response>((resolve) => waiting.set(key, (status = 200) => resolve(json(body, status))));
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/platforms")) return Promise.resolve(json({ platforms: [] }));
    if (url.includes("/comments")) return Promise.resolve(json({ total: 0, comments: [], isRoleCreator: false }));
    if (url.includes("/score")) return Promise.resolve(json({ average: null, count: 0, mine: null }));
    if (url.includes("/role/detail")) {
      const roleId = new URL(url, "https://site.example").searchParams.get("roleId")!;
      asked.push(roleId);
      return hold(roleId, { roleReadme: `intro of ${roleId}` });
    }
    if (/\/v1\/cards\/[^?/]+(\?|$)/.test(url)) return hold("card", card);
    return Promise.resolve(json({ error: "not_found" }, 404));
  });
  if (shownRoleId) rememberCard({ ...CARD, roleId: shownRoleId } as unknown as CommunityCard);
  el = document.createElement("div"); document.body.appendChild(el);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/cards/:id", component: CardPage }, { path: "/:pathMatch(.*)*", component: { template: "<div />" } }] });
  const pinia = createPinia(); setActivePinia(pinia);
  await router.push("/cards/100021"); await router.isReady();
  app = createApp({ template: "<RouterView />" }).use(pinia).use(router).use(i18n);
  app.mount(el); await flush();
  return { asked, answer: async (key: string, status?: number) => { expect([...waiting.keys()]).toContain(key); waiting.get(key)!(status); await flush(); } };
}
const intro = () => el!.querySelector(".role__intro")?.textContent?.trim() ?? null;
const placeholder = () => el!.querySelector(".role__intro-ghost") !== null;

describe("card page: the introduction of a card that was just updated", () => {
  it("reads it again under the role id the server gives, when the old answer comes last", async () => {
    const p = await page("role-old");
    await p.answer("card");
    await p.answer("role-old");
    expect(p.asked).toContain("role-new");
    expect(intro()).toBeNull();
    await p.answer("role-new");
    expect(intro()).toBe("intro of role-new");
    expect(placeholder()).toBe(false);
  });
  it("replaces an old introduction that was already on screen", async () => {
    const p = await page("role-old");
    await p.answer("role-old");
    expect(intro()).toBe("intro of role-old");
    await p.answer("card");
    await p.answer("role-new");
    expect(intro()).toBe("intro of role-new");
  });
  it("shows the new introduction when the old version can no longer be read", async () => {
    const p = await page("role-old");
    await p.answer("role-old", 404);
    await p.answer("card");
    await p.answer("role-new");
    expect(intro()).toBe("intro of role-new");
  });
  it("asks once when the role id did not change", async () => {
    const p = await page("role-new");
    await p.answer("card");
    await p.answer("role-new");
    expect(p.asked).toEqual(["role-new"]);
    expect(intro()).toBe("intro of role-new");
  });
  it("still reads it once when the page is opened directly", async () => {
    const p = await page(null);
    await p.answer("card");
    await p.answer("role-new");
    expect(p.asked).toEqual(["role-new"]);
    expect(intro()).toBe("intro of role-new");
  });
});

describe("card page: promo images and the introduction", () => {
  const GAME = { ...CARD, isGame: true, promoImages: ["https://media.example/promo.webp"] };
  it("keeps the images directly above the introduction, in the same block", async () => {
    setGamesForTest(true);
    const p = await page(null, GAME);
    await p.answer("card");
    const parts = () => [...el!.querySelector(".role__lead")!.children].map((c) => c.classList[0] === "media" ? "images" : c.classList[0]);
    expect(parts()).toEqual(["images", "role__intro-wrap"]);
    await p.answer("role-new");
    expect(parts()).toEqual(["images", "role__intro-wrap"]);
    expect(intro()).toBe("intro of role-new");
  });
});
