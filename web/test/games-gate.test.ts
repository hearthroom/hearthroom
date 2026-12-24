/**
 * 遊戲專區只對測試分組開（test-group-design.md）：前端只認伺服器的 /v1/me/features。
 * 未登入也問（不帶身分，全開時訪客看得到）、問不到當關、換帳號重新判斷；/games 底下對非成員畫一般的找不到頁，不載遊戲頁的程式碼。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";

vi.mock("../src/lib/oauth", () => ({ restorePersisted: () => null, refresh: async () => null, persist: () => {}, revokeSession: async () => {}, beginLogin: async () => {} }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "card", setSurface: () => {} }));
vi.mock("../src/lib/provider", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/provider")>();
  return { ...real, can: (feature: string) => feature === "games" || real.can(feature as never) };
});

import { i18n, applyLocale } from "../src/lib/i18n";
import { useSession } from "../src/lib/session";
import { gamesOpen, gamesPending, setGamesForTest, watchFeatures } from "../src/lib/features";
import FeatureGate from "../src/components/FeatureGate.vue";

const flush = async () => { for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
let app: App | null = null;
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); });
beforeAll(async () => { await applyLocale("zh-Hant"); });

describe("features from the server", () => {
  it("asks for everyone (signed-out without credentials), believes only the server, and re-asks when the account changes", async () => {
    const pinia = createPinia(); setActivePinia(pinia);
    const session = useSession(pinia);
    // 空字串＝未登入：分組模式回 {}，全開才回 games
    const answers: Record<string, unknown> = { "": {}, a: { games: true }, b: {} };
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const token = String((init.headers as Record<string, string>).Authorization ?? "").replace("Bearer ", "");
      asked.push(`${url} ${token}`);
      if (token === "c") return new Response("{}", { status: 503 });
      return new Response(JSON.stringify(answers[token] ?? {}), { status: 200, headers: { "content-type": "application/json" } });
    }));
    // 一個帳號一個 token；accessToken 讀目前的帳號
    let token = "a";
    session.accessToken = (async () => token) as never;
    session.ready = true as never;
    watchFeatures();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await vi.waitFor(() => expect(gamesPending.value).toBe(false));
    expect(asked[0]).toMatch(/\/me\/features $/);
    expect(gamesOpen.value).toBe(false);

    session.me = { accountNumId: 1 } as never;
    await vi.waitFor(() => expect(gamesOpen.value).toBe(true));
    expect(asked.at(-1)).toMatch(/\/me\/features a$/);
    // 開之前先把遊戲文案載好
    expect(i18n.global.t("nav.games")).toBe("遊戲");

    token = "b";
    session.me = { accountNumId: 2 } as never;
    await vi.waitFor(() => expect(asked.at(-1)).toMatch(/ b$/));
    await vi.waitFor(() => expect(gamesPending.value).toBe(false));
    expect(gamesOpen.value).toBe(false);

    token = "c";
    session.me = { accountNumId: 3 } as never;
    await vi.waitFor(() => expect(asked.at(-1)).toMatch(/ c$/));
    await vi.waitFor(() => expect(gamesPending.value).toBe(false));
    expect(gamesOpen.value).toBe(false);
    expect(gamesPending.value).toBe(false);

    // 全開：登出後的訪客也看得到
    answers[""] = { games: true };
    session.me = null as never;
    await vi.waitFor(() => expect(gamesOpen.value).toBe(true));
    expect(asked.at(-1)).toMatch(/\/me\/features $/);
  });
});

describe("/games pages", () => {
  async function mountAt(state: boolean | null) {
    setGamesForTest(state);
    const loaded = vi.fn();
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: "/games", component: FeatureGate, meta: { feature: "games", page: () => { loaded(); return Promise.resolve({ __esModule: true, default: defineComponent({ render: () => h("p", { class: "games" }, "games") }) }); } } },
      { path: "/:rest(.*)*", component: defineComponent({ render: () => null }) },
    ] });
    await router.push("/games");
    const el = document.createElement("div"); document.body.append(el);
    app = createApp({ render: () => h(RouterView) }).use(router).use(i18n);
    app.mount(el);
    await flush();
    await vi.waitFor(() => { if (state !== null) expect(el.querySelector(".games, h1")).not.toBeNull(); }, 8000); // 找不到頁是現載的，機器忙時第一次載超過預設的 1 秒
    return { el, loaded };
  }

  it("shows the ordinary not-found page to non-members without loading the games page", async () => {
    const { el, loaded } = await mountAt(false);
    expect(el.querySelector("h1")).not.toBeNull();
    expect(el.querySelector(".games")).toBeNull();
    expect(loaded).not.toHaveBeenCalled();
  });

  it("shows the games page to members", async () => {
    const { el, loaded } = await mountAt(true);
    expect(el.querySelector(".games")).not.toBeNull();
    expect(loaded).toHaveBeenCalledTimes(1);
  });

  it("draws nothing while the server has not answered, so neither page flashes", async () => {
    const { el, loaded } = await mountAt(null);
    expect(el.querySelector("h1")).toBeNull();
    expect(el.querySelector(".games")).toBeNull();
    expect(loaded).not.toHaveBeenCalled();
  });
});

describe("game requests carry the member's sign-in", () => {
  // 遊戲介面只對分組開：伺服器要認得是誰，沒開成人內容的成員也一樣（只靠 cookie 的環境會被當成陌生人）
  it("sends the token on game reads and the game board, but not on the ordinary board", async () => {
    const { setLoginViewer, setNsfwViewer, fetchBoard } = await import("../src/lib/api");
    const { fetchComponents, fetchComponent, fetchPlatformSource, fetchGameTagCounts } = await import("../src/lib/games");
    setNsfwViewer(null);
    setLoginViewer(async () => "member-token");
    const seen: Record<string, string | null> = {};
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
      seen[new URL(url, "https://x.test").pathname + (String(url).includes("game=1") ? "?game" : "")] = (init.headers as Record<string, string> | undefined)?.Authorization ?? null;
      const body = String(url).includes("/cards?") ? { items: [], total: 0, hasNext: false } : String(url).includes("counts") ? { counts: {} } : { items: [], total: 0, sources: [], versions: [], manifest: {} };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }));
    await fetchComponents({}).catch(() => {});
    await fetchComponent("official/pixel").catch(() => {});
    await fetchPlatformSource("official", "zh-Hant").catch(() => {});
    await fetchGameTagCounts().catch(() => {});
    await fetchBoard({ game: 1 }).catch(() => {});
    await fetchBoard({}).catch(() => {});
    setLoginViewer(null);
    const entries = Object.entries(seen);
    expect(entries.filter(([path]) => path !== "/v1/cards").every(([, auth]) => auth === "Bearer member-token"), JSON.stringify(seen)).toBe(true);
    expect(entries.length).toBeGreaterThanOrEqual(6);
    expect(seen["/v1/cards"]).toBeNull();
  });
});

