/**
 * 首頁榜單（2026-09-26 實測）：
 *   - 開了成人內容的人開首頁，榜單讀了兩次：身分還沒到時讀一次一般版，身分到了再讀成人版、整排換掉。
 *     伺服器現在照 cookie 判斷並標明含不含成人內容，對得上就不必再讀。
 *   - 切換日榜／週榜等分頁每次都要等伺服器：看過的分頁先畫記住的那份，背景再更新。
 *   - 首頁預設最熱；開窗的榜（日／週／月）第一頁不到一屏時，下面接上最熱（2026-10-11）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, ref, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n } from "../src/lib/i18n";

vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "board", setSurface: () => {} }));
vi.mock("moonstage/stage", () => ({}));
vi.mock("moonstage/stage.css", () => ({}));

import { boardListEndKey } from "../src/lib/site-links";
const listEndAllowed = ref(false);
import BoardPage from "../src/pages/BoardPage.vue";
import { useSession } from "../src/lib/session";
import { useCheckin } from "../src/lib/checkin-store";
import * as onboarding from "../src/lib/onboarding";
import { resetManagedAuthForTest } from "../src/lib/managed-auth";
import { forgetBoards } from "../src/lib/board-memory";
import { resetInlineBoardForTest } from "../src/lib/board-inline";
import { recallCard } from "../src/lib/card-memory";

const PROFILE = { handle: "abcdefgh", memberSince: 0, reviewer: false, identities: [], showNsfw: true, ageVerified: true, adultConsent: true, hiddenTags: [] as string[] };
const card = (id: string, name: string) => ({
  id, roleId: `role-${id}`, num: 0, zone: "zh", name, summary: "", names: { zh: name, en: "", ja: "", ko: "" }, summaries: { zh: "", en: "", ja: "", ko: "" },
  avatarUrl: null, backgroundUrl: null, slug: null, tags: [], author: { handle: null, accountNumId: 7, name: "月光", avatar: "" },
  talkNum: 0, followNum: 0, trending: 0, registeredAt: 0, syncedAt: 0, provider: "arkolink", rating: null,
});
const boardCalls: string[] = [];
/** 首頁（最熱）讀了幾次 */
const landingCalls = () => boardCalls.filter((c) => c.includes("sort=day"));
let boardDelay = 10;
/** 伺服器依 cookie 判斷：開了的人拿到成人版並標明 */
let cookieAdult = true;
/** 哪些榜是空的（新站日榜常常整天空著） */
let empty = new Set<string>();
/** 最熱的第一頁也有日榜那張卡：補位時要去掉重複 */
let hotIncludesDay = false;
let includeStoryCard = false;

const later = <T,>(ms: number, value: () => T) => new Promise<T>((r) => setTimeout(() => r(value()), ms));
function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const auth = new Headers(init?.headers).get("Authorization");
  const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json", ...headers } });
  if (url.endsWith("/v1/auth/config")) return Promise.resolve(json({ managed: true }));
  if (url.endsWith("/v1/auth/session")) return later(40, () => json({ provider: "arkolink", me: { accountNumId: 7, nickName: "月光", avatar: "" }, profile: PROFILE, token: { accessToken: "tok", expiresAt: Date.now() + 3_600_000 } }));
  if (url.includes("/v1/cards?")) {
    boardCalls.push(url + (auth ? " [auth]" : ""));
    const adult = auth ? url.includes("nsfw=1") : cookieAdult;
    const query = new URL(url, "https://x").searchParams;
    const sort = query.get("sort") ?? "hot";
    const items = empty.has(sort) ? [] : [card(`${sort}-1`, `${sort}${adult ? "（成人版）" : ""}`)];
    if (sort === "day" && includeStoryCard && !query.get("hide")?.split(",").includes("story")) {
      items.push({ ...card("story", "劇情卡對照"), tags: ["Story"] });
    }
    if (sort === "hot" && hotIncludesDay) items.unshift(card("day-1", "day"));
    return later(boardDelay, () => json({ items, total: items.length, hasNext: false, limit: 20, offset: 0, sort }, { "X-Adult-Content": adult ? "1" : "0" }));
  }
  return Promise.resolve(json({}));
}

let app: App | null = null;
let el: HTMLElement | null = null;
let router: Router;
let boardPinia: ReturnType<typeof createPinia>;
beforeEach(() => { PROFILE.showNsfw = true; PROFILE.hiddenTags = []; resetManagedAuthForTest(true); forgetBoards(); resetInlineBoardForTest(); document.getElementById("board-inline")?.remove(); vi.stubGlobal("fetch", fakeFetch); boardCalls.length = 0; boardDelay = 10; cookieAdult = true; empty = new Set(); hotIncludesDay = false; includeStoryCard = false; });
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function open(path = "/", position?: number, state: "loaded" | "loading" = "loaded") {
  el = document.createElement("div");
  document.body.appendChild(el);
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: BoardPage }, { path: "/:pathMatch(.*)*", component: { template: "<div />" } }] });
  const pinia = createPinia();
  boardPinia = pinia;
  setActivePinia(pinia);
  await router.push(path);
  await router.isReady();
  if (position !== undefined) router.options.history.replace(path, { position });
  app = createApp({ template: "<RouterView />" }).use(pinia).use(router).use(i18n);
  app.provide(boardListEndKey, listEndAllowed);
  app.mount(el);
  // 跟正式站一樣：頁面先開始讀榜，身分之後才到
  const session = useSession(pinia);
  await session.restore();
  // A restored identity can trigger another board load. Observe its real loading
  // state; the individual tests still decide whether the returned cards are right.
  await vi.waitUntil(async () => {
    await nextTick();
    const loading = !!el!.querySelector('[data-board-tail] > .sr-only[role="status"]');
    return loading === (state === "loading");
  }, { timeout: 4000, interval: 10 });
  return session;
}

describe("首頁第一次讀榜", () => {
  it("第一次就照帳號開關讀到成人版：身分到了不再讀第二次", async () => {
    await open();
    expect(el!.textContent).toContain("day（成人版）");
    expect(landingCalls(), boardCalls.join("\n")).toHaveLength(1);
  });

  it("第一次拿到的跟開關對不上（伺服器沒認出來）：身分到了照舊重讀一次", async () => {
    cookieAdult = false;
    // The first response deliberately arrives after the former 200ms setup sleep.
    boardDelay = 260;
    await open();
    expect(el!.textContent).toContain("day（成人版）");
    expect(landingCalls(), boardCalls.join("\n")).toHaveLength(2);
  });

  it("身分比榜單先到也一樣：榜單回來時才比對，對得上就不重讀", async () => {
    boardDelay = 120;
    await open();
    await later(100, () => null);
    expect(el!.textContent).toContain("day（成人版）");
    expect(landingCalls(), boardCalls.join("\n")).toHaveLength(1);
  });
});

describe("新卡榜每日任務", () => {
  const proofFor = (day: string, age = 0) => day + "." + (Date.parse(day + "T19:59:59Z") - age) + "." + "a".repeat(64);
  const latestCalls = () => boardCalls.filter((url) => url.includes("sort=new"));
  function mockRewards(type = "new_chart_view") {
    vi.useFakeTimers({ toFake: ["Date"] });
    const post = vi.fn(async (_init?: RequestInit): Promise<{ ok: boolean; queued?: boolean }> => ({ ok: true }));
    let day = "2026-12-21";
    const issue = vi.fn((): string | undefined => proofFor(day));
    const reject = vi.fn((): number | undefined => undefined);
    let reported = "";
    const read = vi.fn(async (value: unknown) => new Response(JSON.stringify(value)));
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/v1/rewards/new-chart-view") {
        const result = await post(init);
        const status = reject();
        if (status) return new Response(JSON.stringify({ error: status === 403 ? "invalid_chart_proof" : "rate_limited" }), { status });
        if (result.ok && !result.queued) reported = day;
        return new Response(JSON.stringify(result));
      }
      if (url.endsWith("/open/v1/me/rewards")) return read({
        businessDay: day, serverNow: day + "T19:59:59Z", nextResetAt: day + "T20:00:00Z",
        checkin: {}, tasks: { daily: [{ id: "rotation", type, status: reported === day ? "claimable" : "locked" }], weekly: [] },
      });
      const res = await fakeFetch(input, init);
      if (url.includes("/v1/cards?") && url.includes("sort=new")) {
        const proof = issue();
        if (proof) res.headers.set("X-New-Chart-Proof", proof);
      }
      return res;
    });
    return { post, read, issue, reject, changeDay: () => { day = "2026-12-22"; } };
  }

  it("直接進最新榜，等登入與前景才送；不開卡也能刷新任務，重返同一榜不重送", async () => {
    const { post } = mockRewards();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await open("/?sort=new");
    expect(post).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(useCheckin(boardPinia).panel?.tasks.daily[0].status).toBe("claimable"));
    const [init] = post.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ proof: proofFor("2026-12-21") });
    expect(latestCalls()).toHaveLength(1);
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer tok");
    await router.push("/?sort=day");
    await router.push("/?sort=new");
    await nextTick();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("手動切榜只在最新榜有結果後上報，網路錯誤後可重試，換日可重新計算", async () => {
    const { post, changeDay } = mockRewards();
    post.mockRejectedValueOnce(new TypeError("offline"));
    await open();
    await router.push("/?sort=new&mode=following");
    await nextTick();
    expect(post).not.toHaveBeenCalled();
    await router.push("/?sort=new");
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(useCheckin(boardPinia).panel?.tasks.daily[0].status).toBe("claimable"));
    expect(post).toHaveBeenCalledTimes(2);
    changeDay();
    vi.setSystemTime(new Date(Date.now() + 1_000));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    expect(JSON.parse(String(post.mock.calls[2][0]?.body))).toEqual({ proof: proofFor("2026-12-22") });
    expect(latestCalls()).toHaveLength(2);
    await vi.waitFor(() => expect(useCheckin(boardPinia).panel?.tasks.daily[0].status).toBe("claimable"));
  });

  it.each([
    ["missing", undefined],
    ["malformed", proofFor("2026-12-21").slice(0, -1)],
    ["expired", proofFor("2026-12-21", 300_001)],
    ["previous-day", proofFor("2026-12-20")],
  ])("%s：只帶登入身分重讀一次同一個篩選的最新榜", async (_reason, initial) => {
    const { post, issue } = mockRewards();
    PROFILE.showNsfw = cookieAdult = false;
    issue.mockReturnValueOnce(initial);
    await open("/?sort=new&tag=story&rating=G");
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(latestCalls()).toHaveLength(2);
    expect(latestCalls()[0]).not.toContain("[auth]");
    expect(latestCalls()[1]).toContain("[auth]");
    expect(latestCalls()[1]).not.toContain("nsfw=1");
    expect(latestCalls()[1]).toContain("tag=story");
    expect(latestCalls()[1]).toContain("rating=G");
    expect(latestCalls()[1]).toContain("zone=zh");
    expect(latestCalls()[1]).toContain("lang=zh");
    expect(JSON.parse(String(post.mock.calls[0][0]?.body))).toEqual({ proof: proofFor("2026-12-21") });
  });

  it.each(["hidden", "logout", "leave", "reopen"])("補讀中離開可見的最新榜（%s），舊回應不會觸發任務", async (action) => {
    vi.spyOn(onboarding, "tourDone").mockReturnValue(true);
    const { post, issue } = mockRewards();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const session = await open();
    issue.mockReturnValueOnce(undefined);
    let resume!: () => void;
    const request = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!resume && String(input).includes("sort=new") && issue.mock.calls.length === 1) {
        await new Promise<void>(resolve => { resume = resolve; });
      }
      return request(input, init);
    });
    await router.push("/?sort=new");
    await vi.waitFor(() => expect(resume).toBeDefined());
    if (action === "hidden") visibility.mockReturnValue("hidden");
    if (action === "logout") session.me = null;
    if (action === "leave") await router.push("/?sort=day");
    if (action === "reopen") {
      await router.push("/checkin");
      await router.push("/?sort=new");
      await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    }
    const issued = issue.mock.calls.length;
    resume();
    await vi.waitFor(() => expect(issue.mock.calls.length).toBeGreaterThan(issued));
    expect(post).toHaveBeenCalledTimes(action === "reopen" ? 1 : 0);
  });

  it("重讀仍無憑據，不送、不循環，回前景可再試", async () => {
    const { post, issue } = mockRewards();
    issue.mockReturnValue(undefined);
    await open("/?sort=new");
    await vi.waitFor(() => expect(issue).toHaveBeenCalledTimes(2));
    expect(post).not.toHaveBeenCalled();
    issue.mockReturnValue(proofFor("2026-12-21"));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(issue).toHaveBeenCalledTimes(3);
  });

  it("伺服器拒絕舊身分的憑據，重讀後再被拒也不循環", async () => {
    const { post, issue, reject } = mockRewards();
    issue.mockReturnValueOnce(proofFor("2026-12-21", 2000));
    reject.mockReturnValue(403);
    await open("/?sort=new");
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(latestCalls()).toHaveLength(2);
    expect(JSON.parse(String(post.mock.calls[1][0]?.body))).toEqual({ proof: proofFor("2026-12-21") });
    expect(useCheckin(boardPinia).panel?.tasks.daily[0].status).toBe("locked");
  });

  it("限流不自動重讀或重送", async () => {
    const { post, reject } = mockRewards();
    reject.mockReturnValue(429);
    await open("/?sort=new");
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(latestCalls()).toHaveLength(1);
    expect(useCheckin(boardPinia).panel?.tasks.daily[0].status).toBe("locked");
  });

  it("舊輪替任務不送", async () => {
    const { post } = mockRewards("new_work_main_turns");
    await open("/?sort=new");
    await useCheckin(boardPinia).load();
    expect(post).not.toHaveBeenCalled();
  });

  it("訪客與讀取失敗的榜單不上報", async () => {
    vi.spyOn(onboarding, "tourDone").mockReturnValue(true);
    const { post } = mockRewards();
    const session = await open();
    const fetchWithRewards = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => String(input).includes("/v1/cards?")
      ? Promise.reject(new TypeError("offline")) : fetchWithRewards(input, init));
    await router.push("/?sort=new");
    await vi.waitFor(() => expect(el!.querySelector("[data-board-tail] [role=alert]")).toBeTruthy());
    expect(post).not.toHaveBeenCalled();
    session.me = null;
    vi.stubGlobal("fetch", fetchWithRewards);
    await router.push("/?sort=day");
    await router.push("/?sort=new");
    await vi.waitFor(() => expect(el!.textContent).toContain("new（成人版）"));
    expect(post).not.toHaveBeenCalled();
  });

  it("排隊不當成任務已完成，重返時先查面板，仍未完成才能再送", async () => {
    const { post, read } = mockRewards();
    post.mockResolvedValueOnce({ ok: true, queued: true });
    await open("/?sort=new");
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(useCheckin(boardPinia).panel?.tasks.daily[0].status).toBe("locked");
    await router.push("/?sort=day");
    await router.push("/?sort=new");
    await vi.waitFor(() => expect(useCheckin(boardPinia).panel?.tasks.daily[0].status).toBe("claimable"));
    expect(post).toHaveBeenCalledTimes(2);
    expect(read.mock.invocationCallOrder[2]).toBeLessThan(post.mock.invocationCallOrder[1]);
  });

  it("上報前已返回簽到頁，等舊面板回來後重讀，進度不被舊回應覆蓋", async () => {
    const { post, read } = mockRewards();
    let finishPost!: () => void;
    let finishRead!: () => void;
    post.mockImplementationOnce(() => new Promise((resolve) => {
      finishPost = () => resolve({ ok: true });
    }));
    await open("/?sort=new");
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    await router.push("/checkin");
    const store = useCheckin(boardPinia);
    read.mockImplementationOnce((value) => new Promise((resolve) => {
      finishRead = () => resolve(new Response(JSON.stringify(value)));
    }));
    const old = store.load();
    await vi.waitFor(() => expect(finishRead).toBeDefined());
    finishPost();
    await nextTick();
    finishRead();
    await old;
    await vi.waitFor(() => expect(store.panel?.tasks.daily[0].status).toBe("claimable"));
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe("切換分頁", () => {
  it("切回看過的清單：已讀批次立刻畫出來，不背景重排", async () => {
    await open();
    await router.push("/?sort=week");
    await later(100, () => null);
    expect(el!.textContent).toContain("week");
    boardDelay = 500;
    await router.push("/");
    await nextTick();
    await nextTick();
    // 伺服器還沒回，最熱已經在畫面上，而且不是變淡的等待狀態
    expect(el!.textContent).toContain("day（成人版）");
    expect(el!.querySelector("[aria-busy='true']")).toBeNull();
    // 背景照常重讀
    await later(30, () => null);
    expect(boardCalls.at(-1)).toContain("sort=week");
  });

  it("推薦每次都重洗：不拿記住的那份", async () => {
    await open("/?sort=random");
    await router.push("/?sort=week");
    await later(100, () => null);
    boardDelay = 500;
    await router.push("/?sort=random");
    await nextTick();
    await nextTick();
    expect(el!.textContent).not.toContain("random-1");
  });
});

describe("首頁預設日週月榜接最熱", () => {
  const on = () => el!.querySelector(".sorts__item--on")?.textContent?.trim();
  // 預設首頁依序擴大上榜時間窗口，最後才接不開窗的最熱。
  it("一進首頁先日榜：排在最左，載完依序接週榜、月榜與最熱", async () => {
    await open();
    expect(on()).toBe(i18n.global.t("board.sort.day"));
    expect(el!.querySelector(".sorts__item")?.textContent?.trim()).toBe(i18n.global.t("board.sort.day"));
    expect(el!.textContent).toContain("day（成人版）");
    expect(boardCalls[0]).toContain("sort=day");
    expect(boardCalls.slice(0, 4).map(url => new URL(url, "https://x").searchParams.get("sort"))).toEqual(["day", "week", "month", "hot"]);
    expect([...el!.querySelectorAll<HTMLElement>("[data-board-segment]")].map(el => el.dataset.boardSegment)).toEqual(["week", "month", "hot"]);
  });
});

describe("default ranking continuation", () => {
  it("keeps a manual day tab separate from the four-segment landing snapshot", async () => {
    await open();
    expect(el!.querySelector('[data-board-segment="week"]')).not.toBeNull();
    const before = boardCalls.length;
    await router.push("/?sort=day"); await later(100, () => null); await nextTick();
    expect(boardCalls.slice(before).map(url => new URL(url, "https://x").searchParams.get("sort"))).toEqual(["day", "hot"]);
    expect(el!.querySelector('[data-board-segment="week"]')).toBeNull();
    expect(el!.querySelector('[data-board-segment="month"]')).toBeNull();
  });

  // owner 12/17：空掉的週榜、月榜不畫；說明句在分隔線上方，屬於上一段
  it("skips empty segments and closes the last board that had cards above the next divider", async () => {
    empty = new Set(["week", "month"]);
    await open();
    expect([...el!.querySelectorAll<HTMLElement>("[data-board-segment]")].map(el => el.dataset.boardSegment)).toEqual(["hot"]);
    const lead = el!.querySelector<HTMLElement>('[data-board-end-before="hot"]')!;
    expect(lead.textContent).toBe(i18n.global.t("home.dailyEnd"));
    expect(lead.nextElementSibling?.getAttribute("data-board-segment")).toBe("hot");
    expect(lead.closest("[data-board-segment]")).toBeNull();
  });

  it("says once that the chosen board has no cards, then shows the first board that does", async () => {
    empty = new Set(["day", "week"]);
    await open();
    expect([...el!.querySelectorAll<HTMLElement>("[data-board-segment]")].map(el => el.dataset.boardSegment)).toEqual(["month", "hot"]);
    expect(el!.querySelector('[data-board-end-before="month"]')?.textContent).toBe(i18n.global.t("home.dailyNone"));
    expect(el!.querySelector('[data-board-end-before="hot"]')?.textContent).toBe(i18n.global.t("home.monthEnd"));
  });

  it("counts week and month cards when exposing the list-end landing surface", async () => {
    empty = new Set(["day", "hot"]);
    await open();
    expect(listEndAllowed.value).toBe(true);
    expect(el!.querySelector('[data-board-segment="week"] .card')).not.toBeNull();
    expect(el!.querySelector('[data-board-segment="month"] .card')).not.toBeNull();
  });
});

describe("開窗的榜卡太少", () => {
  const more = () => el!.querySelector("[data-board-more]");
  it("日榜不到一屏：下面接上大家都在聊的（最熱），去掉已經在上面的", async () => {
    hotIncludesDay = true;
    await open("/?sort=day");
    expect(el!.querySelector(".sorts__item--on")?.textContent?.trim()).toBe(i18n.global.t("board.sort.day"));
    expect(more()?.textContent).toContain(i18n.global.t("board.sort.hot"));
    expect(more()?.textContent).toContain("hot（成人版）");
    expect(more()?.textContent).not.toContain("day");
  });

  it("日榜整個空：照實是空的日榜，下面一樣接上最熱", async () => {
    empty = new Set(["day"]);
    await open("/?sort=day");
    expect(el!.querySelector(".sorts__item--on")?.textContent?.trim()).toBe(i18n.global.t("board.sort.day"));
    expect(more()?.textContent).toContain("hot（成人版）");
  });

  it("篩選日榜同樣接同條件最熱；明選最熱不插日榜", async () => {
    await open("/?sort=day&tag=roleplay");
    expect(more()).not.toBeNull();
    expect(boardCalls.at(-1)).toContain("tag=roleplay");
    app?.unmount(); el?.remove();
    await open("/?sort=week");
    expect(more()).toBeNull();
    app?.unmount(); el?.remove();
    await open("/?sort=hot");
    expect(more()).toBeNull();
  });
});

describe("首頁 HTML 裡已經放好第一屏的榜單", () => {
  function plant(page: unknown, query = { zone: "zh", lang: "zh", sort: "day", offset: 0 }) {
    const node = document.createElement("script");
    node.id = "board-inline";
    node.type = "application/json";
    node.textContent = JSON.stringify({ query, page });
    document.head.appendChild(node);
  }
  const inlinePage = (sort: string, name: string) => ({ items: [card(`inline-${sort}`, name)], total: 1, hasNext: false, limit: 20, offset: 0, sort, adult: true });

  it("直接畫出來、不再讀最熱；用過就拿掉；卡片記住了，點進去立刻有", async () => {
    plant(inlinePage("day", "預先放好的卡"));
    await open();
    expect(el!.textContent).toContain("預先放好的卡");
    expect(landingCalls(), boardCalls.join("\n")).toHaveLength(0);
    expect(document.getElementById("board-inline")).toBeNull();
    expect(recallCard("inline-day")?.name).toBe("預先放好的卡");
  });

  it("條件對不上（例如另一個語區）就不用，照常讀", async () => {
    plant(inlinePage("day", "英文區的卡"), { zone: "en", lang: "en", sort: "day", offset: 0 });
    await open();
    expect(el!.textContent).not.toContain("英文區的卡");
    expect(landingCalls()).toHaveLength(1);
  });

  it("身分到了、發現開關對不上（HTML 裡是一般版）：照舊重讀一次", async () => {
    plant({ ...inlinePage("day", "一般版"), adult: false });
    await open();
    expect(el!.textContent).toContain("day（成人版）");
    expect(landingCalls()).toHaveLength(1);
  });

  it("登入偏好到達後重讀日榜，返回首頁時復原套好偏好的清單", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T14:58:35Z"));
    PROFILE.hiddenTags = ["story"];
    includeStoryCard = true;
    const boardTitles = () => [...el!.querySelectorAll("[data-board-list] .card__link")].map(link => link.textContent);
    // A full first screen leaves the stream tail below the fold.
    const measure = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-board-tail") ? new DOMRect(0, 3000, 600, 0) : measure.call(this);
    });
    plant({ ...inlinePage("day", "劇情卡對照"), hasNext: true });
    const session = await open();
    expect(landingCalls()).toEqual([expect.stringContaining("hide=story")]);
    expect(boardTitles()).toContain("day（成人版）");
    expect(boardTitles()).not.toContain("劇情卡對照");

    await router.push("/cards/day-1");
    await nextTick();
    expect(boardTitles()).toEqual([]);
    router.back();
    await vi.waitFor(() => {
      expect(router.currentRoute.value.path).toBe("/");
      expect(boardTitles()).toContain("day（成人版）");
    });
    expect(boardTitles()).not.toContain("劇情卡對照");
    expect(landingCalls()).toHaveLength(1);

    session.profile!.hiddenTags = [];
    await vi.waitFor(() => expect(boardTitles(), landingCalls().join("\n")).toContain("劇情卡對照"));
    expect(landingCalls()).toHaveLength(2);
    expect(landingCalls()[1]).not.toContain("hide=");
    session.profile!.hiddenTags = ["story"];
    await vi.waitFor(() => {
      expect(boardTitles()).toContain("day（成人版）");
      expect(boardTitles()).not.toContain("劇情卡對照");
    });
  });
});

describe("推薦的卡片返回", () => {
  it("同一history entry返回保留清單；重新切進推薦才重洗", async () => {
    await open('/?sort=random', 7);
    const calls = () => boardCalls.filter(c => c.includes('sort=random'));
    expect(calls()).toHaveLength(1);
    await router.push('/cards/example'); await nextTick();
    router.back(); await later(100, () => null); await nextTick();
    expect(el!.textContent).toContain('random（成人版）');
    expect(calls()).toHaveLength(1);
  });
});

describe("桌寵到底台詞的清單事實", () => {
  it("成功結束且有卡片才允許", async () => {
    await open(); expect(listEndAllowed.value).toBe(true);
  });
  it("成功空清單不允許", async () => {
    empty = new Set(['day', 'week', 'month', 'hot']); await open(); expect(listEndAllowed.value).toBe(false);
  });
  it("仍在載入不允許", async () => {
    boardDelay = 600; await open("/", undefined, "loading"); expect(listEndAllowed.value).toBe(false);
  });
});
