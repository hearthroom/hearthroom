import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n, loadLocale, LOCALE_CODES } from "../src/lib/i18n";
import { ApiError, isRetryableServerError, json, retryOnceOnRetryable503 } from "../src/lib/api";

vi.mock("../src/lib/oauth", () => ({
  restorePersisted: () => null,
  refresh: async () => null,
  persist: () => {},
  revokeSession: async () => {},
  beginLogin: async () => {},
}));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "card", setSurface: () => {} }));
vi.mock("../src/lib/stage-host", () => ({
  ensureStage: vi.fn(async () => ({ name: "FakeStage", render: () => h("div", { "data-stage-ok": "" }, "Stage Ready") })),
  preloadStage: async () => {},
  remergeStageMessages: vi.fn(),
  stageToasts: { list: [] }, stageNotices: { list: [] },
}));
vi.mock("../src/lib/share-ref", async (original) => ({
  ...(await original<typeof import("../src/lib/share-ref")>()),
  currentReferralCode: async () => null,
  ownReferralCode: async () => null,
}));
vi.mock("moonstage/stage", () => ({}));
vi.mock("moonstage/stage.css", () => ({}));

import CardPage from "../src/pages/CardPage.vue";
import PlayPage from "../src/pages/PlayPage.vue";
import { DEFAULT_PROVIDER } from "../src/lib/provider";
import { useSession } from "../src/lib/session";

const CARD = {
  id: "card-106851",
  roleId: "role-106851",
  num: 106851,
  zone: "zh",
  name: "狼人殺測試卡",
  summary: "推理派對遊戲",
  names: { zh: "狼人殺測試卡", en: "", ja: "", ko: "" },
  summaries: { zh: "推理派對遊戲", en: "", ja: "", ko: "" },
  avatarUrl: null,
  backgroundUrl: null,
  slug: null,
  tags: ["推理"],
  author: { handle: "official", accountNumId: 1, name: "官方", avatar: "" },
  talkNum: 5,
  followNum: 2,
  trending: 0,
  registeredAt: 1,
  syncedAt: 1,
  provider: DEFAULT_PROVIDER,
  rating: null,
};

let app: App | null = null;
let root: HTMLElement | null = null;
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};

beforeEach(() => {
  sessionStorage.clear();
  i18n.global.locale.value = "zh-Hant" as never;
  setActivePinia(createPinia());
});

afterEach(() => {
  app?.unmount();
  root?.remove();
  app = null;
  root = null;
  vi.unstubAllGlobals();
});

function responseOf(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("ApiError Retry-After & retryOnceOnRetryable503", () => {
  it("parses Retry-After on 503 and distinguishes retryable 503 from 404/403/500", async () => {
    const res503 = responseOf({ error: "temporarily_unavailable" }, 503, { "Retry-After": "2" });
    await expect(json(res503)).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(503);
      expect((err as ApiError).retryAfter).toBe(2);
      expect(isRetryableServerError(err)).toBe(true);
      return true;
    });

    const res503NoHeader = responseOf({ error: "temporarily_unavailable" }, 503);
    await expect(json(res503NoHeader)).rejects.toSatisfy((err: unknown) => {
      expect(isRetryableServerError(err)).toBe(false);
      return true;
    });

    for (const status of [403, 404, 500]) {
      const res = responseOf({ error: "internal error" }, status, { "Retry-After": "2" });
      await expect(json(res)).rejects.toSatisfy((err: unknown) => {
        expect(isRetryableServerError(err)).toBe(false);
        return true;
      });
    }
  });

  it("retries once on retryable 503 and skips non-retryable or cancelled calls", async () => {
    let calls = 0;
    const recovered = await retryOnceOnRetryable503(
      async () => {
        calls++;
        if (calls === 1) throw new ApiError(503, "busy", "temporarily_unavailable", undefined, "", undefined, undefined, undefined, 0);
        return "ok";
      },
      { delayMs: 0 },
    );
    expect(recovered).toBe("ok");
    expect(calls).toBe(2);

    let fatalCalls = 0;
    await expect(
      retryOnceOnRetryable503(
        async () => {
          fatalCalls++;
          throw new ApiError(500, "internal", "internal_error");
        },
        { delayMs: 0 },
      ),
    ).rejects.toMatchObject({ status: 500 });
    expect(fatalCalls).toBe(1);

    let cancelledCalls = 0;
    await expect(
      retryOnceOnRetryable503(
        async () => {
          cancelledCalls++;
          throw new ApiError(503, "busy", "temporarily_unavailable", undefined, "", undefined, undefined, undefined, 0);
        },
        { cancelled: () => true, delayMs: 0 },
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(cancelledCalls).toBe(1);
  });

  it("defines temporaryBusy and refresh copy in all five locales", async () => {
    const initial = i18n.global.locale.value;
    try {
      for (const locale of LOCALE_CODES) {
        await loadLocale(locale);
        i18n.global.locale.value = locale as never;
        expect(i18n.global.te("state.temporaryBusy")).toBe(true);
        expect(i18n.global.te("state.refresh")).toBe(true);
        expect(i18n.global.t("state.temporaryBusy").trim().length).toBeGreaterThan(0);
        expect(i18n.global.t("state.refresh").trim().length).toBeGreaterThan(0);
      }
    } finally {
      i18n.global.locale.value = initial;
    }
  });
});

describe("CardPage retryable 503 recovery", () => {
  async function mountCard(id = "106851") {
    root = document.createElement("div");
    document.body.appendChild(root);
    const pinia = createPinia();
    setActivePinia(pinia);
    const session = useSession();
    session.ready = true;
    session.me = null;
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/cards/:id", component: CardPage },
        { path: "/:pathMatch(.*)*", component: { template: "<div />" } },
      ],
    });
    await router.push(`/cards/${id}`);
    await router.isReady();
    app = createApp({ template: "<RouterView />" }).use(pinia).use(router).use(i18n);
    app.mount(root);
    await flush();
    return root;
  }

  it("auto-retries once on retryable 503 and renders card seamlessly when 2nd attempt succeeds", async () => {
    let cardHits = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (/\/v1\/cards\/106851(?:\?|$)/.test(url)) {
          cardHits++;
          if (cardHits === 1) return responseOf({ error: "temporarily_unavailable" }, 503, { "Retry-After": "0" });
          return responseOf(CARD, 200);
        }
        if (url.includes("/platforms")) return responseOf({ platforms: [] });
        if (url.includes("/versions")) return responseOf({ items: [], page: 1, hasMore: false });
        if (url.includes("/comments")) return responseOf({ total: 0, comments: [], isRoleCreator: false });
        if (url.includes("/leaderboard")) return responseOf({ list: [], self: null, total: 0, offset: 0, nextOffset: null, selfState: "guest" });
        return responseOf({ error: "not_found" }, 404);
      }),
    );

    const el = await mountCard("106851");
    await vi.waitFor(() => expect(el.textContent).toContain("狼人殺測試卡"));
    expect(cardHits).toBe(2);
    expect(el.querySelector(".notice--error")).toBeNull();
  });

  it("shows temporary busy copy and Refresh button after retryable 503 fails twice, and Refresh recovers", async () => {
    let cardHits = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (/\/v1\/cards\/106851(?:\?|$)/.test(url)) {
          cardHits++;
          if (cardHits <= 2) return responseOf({ error: "temporarily_unavailable" }, 503, { "Retry-After": "0" });
          return responseOf(CARD, 200);
        }
        if (url.includes("/platforms")) return responseOf({ platforms: [] });
        if (url.includes("/versions")) return responseOf({ items: [], page: 1, hasMore: false });
        if (url.includes("/comments")) return responseOf({ total: 0, comments: [], isRoleCreator: false });
        return responseOf({ error: "not_found" }, 404);
      }),
    );

    const el = await mountCard("106851");
    await vi.waitFor(() => expect(el.querySelector(".notice--error")).not.toBeNull());
    expect(cardHits).toBe(2);
    expect(el.querySelector(".notice--error")?.textContent).toContain(i18n.global.t("state.temporaryBusy"));
    expect(el.querySelector(".notice--error")?.textContent).not.toContain("internal error");
    const refreshBtn = el.querySelector<HTMLButtonElement>(".notice--error button");
    expect(refreshBtn?.textContent).toBe(i18n.global.t("state.refresh"));

    refreshBtn!.click();
    await vi.waitFor(() => expect(el.textContent).toContain("狼人殺測試卡"));
    expect(cardHits).toBe(3);
  });

  it("does not auto-retry real 500 error and does not show Refresh button", async () => {
    let cardHits = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (/\/v1\/cards\/106851(?:\?|$)/.test(url)) {
          cardHits++;
          return responseOf({ error: "internal error" }, 500);
        }
        return responseOf({ platforms: [] });
      }),
    );

    const el = await mountCard("106851");
    await vi.waitFor(() => expect(el.querySelector(".notice--error")).not.toBeNull());
    expect(cardHits).toBe(1);
    expect(el.querySelector(".notice--error button")).toBeNull();
  });

  it("cancels scheduled retryable-503 retry when CardPage unmounts before timer fires", async () => {
    let cardHits = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (/\/v1\/cards\/106851(?:\?|$)/.test(url)) {
          cardHits++;
          return responseOf({ error: "temporarily_unavailable" }, 503, { "Retry-After": "1" });
        }
        return responseOf({ platforms: [] });
      }),
    );

    await mountCard("106851");
    expect(cardHits).toBe(1);
    app!.unmount();
    app = null;
    await new Promise((r) => setTimeout(r, 1100));
    expect(cardHits).toBe(1);
  });
});

describe("PlayPage retryable 503 recovery", () => {
  async function mountPlay(id = "106851") {
    root = document.createElement("div");
    document.body.appendChild(root);
    const pinia = createPinia();
    setActivePinia(pinia);
    const session = useSession();
    session.ready = true;
    session.me = null;
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/play/:roleId", component: PlayPage },
        { path: "/cards/:id", component: { template: "<div>Card</div>" } },
      ],
    });
    await router.push(`/play/${id}`);
    await router.isReady();
    app = createApp({ template: "<RouterView />" }).use(pinia).use(router).use(i18n);
    app.mount(root);
    await flush();
    return root;
  }

  it("auto-retries once on retryable 503 and mounts stage when 2nd attempt succeeds", async () => {
    let cardHits = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (/\/v1\/cards\/106851\/platforms/.test(url)) {
          return responseOf({ platforms: [{ provider: DEFAULT_PROVIDER, roleId: "role-106851", playable: true }] });
        }
        if (/\/v1\/cards\/106851(?:\?|$)/.test(url)) {
          cardHits++;
          if (cardHits === 1) return responseOf({ error: "temporarily_unavailable" }, 503, { "Retry-After": "0" });
          return responseOf(CARD, 200);
        }
        return responseOf({ error: "not_found" }, 404);
      }),
    );

    const el = await mountPlay("106851");
    await vi.waitFor(() => expect(el.querySelector("[data-stage-ok]")).not.toBeNull());
    expect(cardHits).toBe(2);
    expect(el.querySelector(".play__error")).toBeNull();
  });

  it("shows temporary busy copy (not stage loadFailed) + Refresh button after retryable 503 fails twice, and Refresh recovers", async () => {
    let cardHits = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (/\/v1\/cards\/106851\/platforms/.test(url)) {
          return responseOf({ platforms: [{ provider: DEFAULT_PROVIDER, roleId: "role-106851", playable: true }] });
        }
        if (/\/v1\/cards\/106851(?:\?|$)/.test(url)) {
          cardHits++;
          if (cardHits <= 2) return responseOf({ error: "temporarily_unavailable" }, 503, { "Retry-After": "0" });
          return responseOf(CARD, 200);
        }
        return responseOf({ error: "not_found" }, 404);
      }),
    );

    const el = await mountPlay("106851");
    await vi.waitFor(() => expect(el.querySelector(".play__error")).not.toBeNull());
    expect(cardHits).toBe(2);
    expect(el.querySelector(".play__error")?.textContent).toBe(i18n.global.t("state.temporaryBusy"));
    expect(el.querySelector(".play__error")?.textContent).not.toBe(i18n.global.t("play.loadFailed"));
    const refreshBtn = el.querySelector<HTMLButtonElement>(".play__recovery-actions button");
    expect(refreshBtn?.textContent).toBe(i18n.global.t("state.refresh"));

    refreshBtn!.click();
    await vi.waitFor(() => expect(el.querySelector("[data-stage-ok]")).not.toBeNull());
    expect(cardHits).toBe(3);
  });

  it("keeps original play.loadFailed message on non-retryable 500 without auto-retry", async () => {
    let cardHits = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (/\/v1\/cards\/106851\/platforms/.test(url)) {
          return responseOf({ platforms: [{ provider: DEFAULT_PROVIDER, roleId: "role-106851", playable: true }] });
        }
        if (/\/v1\/cards\/106851(?:\?|$)/.test(url)) {
          cardHits++;
          return responseOf({ error: "internal error" }, 500);
        }
        return responseOf({ error: "not_found" }, 404);
      }),
    );

    const el = await mountPlay("106851");
    await vi.waitFor(() => expect(el.querySelector(".play__error")).not.toBeNull());
    expect(cardHits).toBe(1);
    expect(el.querySelector(".play__error")?.textContent).toBe(i18n.global.t("play.loadFailed"));
    expect(el.querySelector(".play__recovery-actions button")).toBeNull();
  });
});
