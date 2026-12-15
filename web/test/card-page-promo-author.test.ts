import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { useSession } from "../src/lib/session";
import { setGamesForTest } from "../src/lib/features";

/**
 * 作者看自己還沒確認成遊戲的卡（含暫停中的作者預覽）：伺服器只對作者回 promoImages，
 * 預覽卡的 author.handle 是 null，認作者要看供應商＋帳號編號，不能只比 handle。
 */
const PROMO = "https://media.example/promo.webp";
const CARD = {
  id: "abc", roleId: "role-abc", num: 100021, zone: "zh", name: "夜行偵探", summary: "民國背景推理",
  names: { zh: "夜行偵探", en: "", ja: "", ko: "" }, summaries: { zh: "民國背景推理", en: "", ja: "", ko: "" },
  avatarUrl: "", backgroundUrl: "", landscapeUrl: null, slug: null, tags: [],
  author: { handle: null, accountNumId: 7, name: "月光", avatar: "" },
  talkNum: 0, followNum: 0, trending: 0, registeredAt: 1, syncedAt: 1, provider: "arkolink", rating: null,
  isGame: false, promoImages: [PROMO], status: "private", audience: "author",
};

let app: App | null = null;
let el: HTMLElement | null = null;
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; vi.unstubAllGlobals(); setGamesForTest(null); });

async function page(viewer: number, provider = "arkolink") {
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
    if (url.includes("/platforms")) return json({ platforms: [] });
    if (url.includes("/comments")) return json({ total: 0, comments: [], isRoleCreator: false });
    if (url.includes("/score")) return json({ average: null, count: 0, mine: null });
    if (/\/v1\/cards\/[^?/]+(\?|$)/.test(url)) return json({ ...CARD, provider });
    return json({ error: "not_found" }, 404);
  });
  el = document.createElement("div"); document.body.appendChild(el);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/cards/:id", component: CardPage }, { path: "/:pathMatch(.*)*", component: { template: "<div />" } }] });
  const pinia = createPinia(); setActivePinia(pinia);
  const session = useSession(pinia);
  session.accessToken = (async () => "tok") as never;
  setGamesForTest(true);
  await router.push("/cards/role-abc"); await router.isReady();
  app = createApp({ template: "<RouterView />" }).use(pinia).use(router).use(i18n);
  app.mount(el); await flush();
  // 開頁時 session 自己還原成未登入；等它還原完再換成這個帳號
  await session.restore();
  session.me = { accountNumId: viewer } as never;
  await flush();
  return el;
}

describe("card page: the author's own promo images before the game is confirmed", () => {
  it("shows them to the author even when the preview has no handle", async () => {
    expect((await page(7)).querySelector(".role__media")).not.toBeNull();
  });
  it("does not treat another account, or the same number on another provider, as the author", async () => {
    expect((await page(8)).querySelector(".role__media")).toBeNull();
    app?.unmount(); el?.remove();
    expect((await page(7, "other")).querySelector(".role__media")).toBeNull();
  });
});
