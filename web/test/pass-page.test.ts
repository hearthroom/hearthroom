/**
 * 聖誕通行證頁：數字照 Harbor 回的表；沒登入不打同步；10 分鐘內只同步一次；免費玩家兩排鎖著；
 * 標準玩家看到補差價升級與補發金額；加倍日 ×2；Harbor 讀不到時數字寫讀不到、擁有的裝扮照列（審查焦點 6）；
 * 活動窗外只寫日期；404 回首頁；令牌被拒寫重新登入。升級提示在減少動態時是靜態的。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, onMounted, ref, type App } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n, applyLocale } from "../src/lib/i18n";
import { setOwned, setXmasMode } from "../src/lib/appearance";
import { chatProgress, levelUp, loadPass, markLevelSeen, reachableLevel, refreshPassProgress, SYNC_RETRY, type Pass } from "../src/lib/pass";
import { ledgerParts } from "../src/lib/ledger-parts";
import { installPrompt } from "../src/lib/pwa";
import { useCheckin } from "../src/lib/checkin-store";
import PassPage from "../src/pages/PassPage.vue";
import PassLevelUp from "../src/components/pass/PassLevelUp.vue";
import PassEntry from "../src/components/pass/PassEntry.vue";
import InstallToast from "../src/components/InstallToast.vue";

const session = vi.hoisted(() => ({ me: { accountNumId: 7 } as { accountNumId: number } | null, token: "test" as string | null, walletFails: false }));
vi.mock("../src/lib/session", () => ({
  useSession: () => ({ get me() { return session.me; }, displayName: "Member", avatarUrl: "", profile: { handle: "member" }, accessToken: async () => (session.me ? session.token : null), refreshWallet: async () => { if (session.walletFails) throw new Error("wallet"); } }),
}));

/** 開箱舞台換成替身：照 stageMode 送出領取（或中途關掉），再關掉；舞台本身由簽到頁的測試負責 */
const stageCtl = vi.hoisted(() => ({ mode: "ok" as "ok" | "abort", opened: [] as string[][] }));
vi.mock("../src/components/checkin/CheckinStage.vue", () => ({
  default: defineComponent({
    props: { chests: Array, plan: Object, request: Function, checkin: Boolean, source: String, makeupDay: String, pity: Number, at: String },
    emits: ["close", "settled"],
    setup(props, { emit }) {
      onMounted(async () => {
        stageCtl.opened.push(props.chests as string[]);
        if (stageCtl.mode === "ok") emit("settled", await (props.request as () => Promise<unknown>)());
        emit("close", null, true);
      });
      return () => h("div", { class: "stage-stub" });
    },
  }),
}));

type Tier = "free" | "basic" | "plus";
const row = (credits: number[], items: string[][]) => credits.map((c, i) => ({ credits: c, items: items[i] ?? [], claimed: false, reachable: false }));
const ROWS = {
  free: row([200, 200, 300, 300, 400, 400, 500, 600, 800, 1300], [["theme_xmas_red"], [], ["avatar_xmas_chuchu"], [], [], [], [], [], [], ["frame_xmas_candy"]]),
  basic: row([3000, 3000, 3000, 3000, 3000, 2000, 2500, 3000, 3000, 4500], [["theme_xmas_night"], ["avatar_xmas_cat"], ["frame_xmas_snow"], ["theme_xmas_warm"], [], ["banner_xmas_snowtown"], [], ["frame_xmas_holly"], ["avatar_xmas_suki"], []]),
  plus: row([9000, 9000, 9000, 9000, 9000, 8000, 10000, 11000, 12000, 16000], [["theme_xmas_red_a", "theme_xmas_night_a"], ["avatar_xmas_cat_a"], ["frame_xmas_snow_a"], ["theme_xmas_warm_a"], [], ["banner_xmas_snowtown_a"], [], ["frame_xmas_ruby_a"], ["avatar_xmas_suki_a"], ["banner_xmas_goldsatin_a"]]),
};
const THRESHOLDS = [2, 4, 6, 9, 12, 16, 20, 24, 28, 32];
const reach = (level: number) => Object.fromEntries(Object.entries(ROWS).map(([k, cells]) => [k, cells.map((c, i) => ({ ...c, reachable: i < level }))]));
const offer = (usd: number, credits: number, blockedReason: string | null = null) => ({ usdMicro: usd * 1_000_000, credits, buyable: blockedReason === null, blockedReason });
/** 跟 Harbor 的 purchaseBlock 一樣：免費玩家可買標準、高級；標準玩家買升級；高級全都有了 */
const offersOf = (tier: Tier, saleOpen = true) => {
  const no = (why: string) => (saleOpen ? why : "not_on_sale");
  return {
    basic: offer(5, 15000, tier === "free" ? (saleOpen ? null : "not_on_sale") : "owned"),
    plus: offer(20, 60000, tier === "plus" ? "owned" : tier === "basic" ? no("upgrade_instead") : saleOpen ? null : "not_on_sale"),
    upgrade: offer(15, 45000, tier === "plus" ? "owned" : tier === "free" ? no("needs_basic") : saleOpen ? null : "not_on_sale"),
  };
};
const passOf = (tier: Tier, level: number, over: Record<string, unknown> = {}) => ({
  key: "xmas2026", saleOpen: true, tier, stars: 18, level, thresholds: THRESHOLDS, nextThreshold: THRESHOLDS[level] ?? null, doubleToday: false, saleEndsAt: "2026-12-31T04:00:00+08:00",
  today: { checkin: { progress: 1, target: 1, claimed: true }, chat5: { progress: 5, target: 5, claimed: true }, chat15: { progress: 9, target: 15, claimed: false }, rotation: { progress: 0, target: 3, claimed: false } },
  projectedMaxOn: "2026-12-27", rows: reach(level), offers: offersOf(tier, over.saleOpen !== false), ...over,
});

let reply: () => Response | Promise<Response>;
/** 簽到面板（/me/rewards）：今天的每日任務狀態；null＝讀不到 */
const dailyTask = (id: string, status: string, progress: number, target: number) => ({ id, type: "turns", progress, target, reward: { chest: "task" }, status, period: "2026-12-26" });
let rewardsDaily: unknown[] | null = null;
let claimFails = false;
let claimStatus = "granted";
let wallMore = false;
let wallRecent: unknown[] = [];
const calls: { method: string; path: string }[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = new URL(String(input), "https://x.test").pathname.replace(/^.*\/v1/, "");
  if (path.startsWith("/me/pass")) { calls.push({ method: init?.method ?? "GET", path }); return reply(); }
  if (path === "/me/rewards") { return rewardsDaily ? json({ serverNow: "2026-12-26T04:00:00Z", businessDay: "2026-12-26", nextResetAt: "2026-12-27T20:00:00Z", planVersion: 1, checkin: { todayClaimed: true }, pityRemaining: 3, tasks: { daily: rewardsDaily, weekly: [] }, hints: [] }) : json({ error: "unavailable" }, 503); }
  if (path === "/me/rewards/checkin") return json({ claims: [], streak: 1, replayed: false });
  if (path.startsWith("/me/rewards/tasks/")) { calls.push({ method: init?.method ?? "GET", path }); return claimFails ? json({ error: "unavailable" }, 503) : json({ claim: { status: claimStatus, rewardKind: "task_daily", credits: 40 } }); }
  if (path === "/community/pass/wall") return json({ stars: [{ handle: "starone", name: "Star One" }], more: wallMore, recent: wallRecent });
  if (path === "/community/members") return json({ members: {} });
  return json({ error: "not_found" }, 404);
}

let app: App | null = null;
let router: Router;
let el: HTMLElement;
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
async function mount() {
  el = document.createElement("div");
  document.body.append(el);
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/pass", component: PassPage }, { path: "/:pathMatch(.*)*", component: { template: "<p>home</p>" } }] });
  await router.push("/pass");
  await router.isReady();
  app = createApp({ template: "<RouterView />" }).use(createPinia()).use(router).use(i18n);
  app.mount(el);
  await flush();
}
const text = () => el.textContent ?? "";
const at = (iso: string) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(iso)); };

beforeEach(async () => {
  await applyLocale("en");
  vi.stubGlobal("fetch", fakeFetch);
  localStorage.clear();
  calls.length = 0;
  rewardsDaily = null;
  claimFails = false;
  claimStatus = "granted";
  session.walletFails = false;
  stageCtl.mode = "ok";
  stageCtl.opened.length = 0;
  wallMore = false;
  wallRecent = [{ handle: "starone", name: "Star One", item: "frame_xmas_snow", at: Date.now() - 60_000 }];
  session.me = { accountNumId: 7 };
  session.token = "test";
  reply = () => json({ pass: passOf("free", 3, { stars: 7 }), owned: ["theme_xmas_red", "avatar_xmas_chuchu"] });
  setXmasMode("on");
  setOwned([]);
  at("2026-12-26T12:00:00+08:00");
});
afterEach(() => { app?.unmount(); app = null; el?.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("通行證頁", () => {
  it("完成訊號在舊讀取途中到達時，接著唯讀更新已開面板", async () => {
    reply = () => json({ pass: passOf("free", 0, { stars: 1 }), owned: [] });
    await mount();
    expect(el.querySelector(".pass-me__lv")?.getAttribute("aria-label")).toContain("0");

    let completeFirst!: (response: Response) => void;
    const waiting = new Promise<Response>(resolve => { completeFirst = resolve; });
    reply = () => waiting;
    const previous = loadPass("test", "7");
    refreshPassProgress({ me: session.me, accessToken: async () => session.token }, 7);
    reply = () => json({ pass: passOf("free", 1, { stars: 2 }), owned: [] });
    completeFirst(json({ pass: passOf("free", 0, { stars: 1 }), owned: [] }));
    await previous;
    await flush();

    expect(el.querySelector(".pass-me__lv")?.getAttribute("aria-label")).toContain("1");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /me/pass/sync", "GET /me/pass", "GET /me/pass"]);
  });

  it("沒登入不打同步", async () => {
    session.me = null;
    await mount();
    expect(calls).toEqual([]);
  });

  it("10 分鐘內只同步一次，其他時候唯讀", async () => {
    expect((await loadPass("t", "7"))?.state).toBe("ok");
    await loadPass("t", "7");
    expect(await loadPass("t", "7", false)).not.toBeNull();
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await loadPass("t", "7");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /me/pass/sync", "GET /me/pass", "POST /me/pass/sync"]);
  });

  it("免費玩家：兩排鎖著；付費卡寫付款就到帳的積分與升級怎麼來，不承諾回本", async () => {
    await mount();
    expect(el.querySelectorAll('[data-row="basic"][data-locked]').length).toBe(10);
    expect(el.querySelectorAll('[data-row="plus"][data-locked]').length).toBe(10);
    expect(el.querySelectorAll('[data-row="free"][data-locked]').length).toBe(0);
    // owner 2026-12-08：活動說清楚就好，不承諾每天簽到拿回本金
    expect(text()).not.toMatch(/earn back|what you paid/);
    expect(el.querySelector<HTMLAnchorElement>('[data-buy="basic"]')!.href).toContain("pass_xmas2026_basic");
    // 數字照 Harbor 回的表：免費排總和
    expect(el.querySelector('[data-card="free"] [data-total]')?.textContent).toBe("5,000 credits");
    // 免費玩家、販售中：進度卡提示買標準，寫立刻收到多少、已達到的等級補多少
    expect(el.querySelector("[data-nudge]")?.textContent).toContain("15,000 credits right away, plus 9,000 credits for the 3 levels");
    expect(text()).toContain("2 more stars to Lv.4");
    expect(el.querySelector("[data-wall-capped]")).toBeNull();
    // 標準玩家才有的升級鈕不出現（Harbor 說 needs_basic）
    expect(el.querySelector('[data-buy="upgrade"]')).toBeNull();
    expect(el.querySelector<HTMLAnchorElement>('[data-buy="plus"]')!.href).toContain("pass_xmas2026_plus");
  });

  it("價格與付款就到帳的積分照 Harbor 的 offers，不用本地抄的", async () => {
    const offers = { ...offersOf("free"), basic: offer(6, 12000), plus: offer(25, 70000) };
    reply = () => json({ pass: passOf("free", 3, { stars: 7, offers }), owned: [] });
    await mount();
    expect(text()).toContain("$6");
    expect(text()).toContain("$25");
    expect(el.querySelector('[data-card="basic"] [data-paid]')?.textContent).toBe("12,000");
    expect(el.querySelector('[data-card="plus"] [data-paid]')?.textContent).toBe("70,000");
    // 價格對不上任何點數包：不寫和平常儲值的比較
    expect(el.querySelector("[data-vs]")).toBeNull();
  });

  it("付費卡寫滿級共得多少積分，和同樣價錢平常儲值比是幾倍（無條件捨去，不多說）", async () => {
    await mount();
    const card = (x: string) => el.querySelector(`[data-card="${x}"]`)!;
    expect(card("basic").querySelector("[data-total]")?.textContent).toBe("45,000 credits");
    expect(card("basic").querySelector("[data-vs]")?.textContent).toMatch(/1\.5× .*\$5.*30,000 credits/);
    // 高級含標準那排：60,000＋30,000＋102,000；同樣 US$20 的點數包是 124,800（1.53 倍寫成 1.5）
    expect(card("plus").querySelector("[data-total]")?.textContent).toBe("192,000 credits");
    expect(card("plus").querySelector("[data-vs]")?.textContent).toMatch(/1\.5× .*\$20.*124,800 credits/);
    expect(card("free").querySelector("[data-vs]")).toBeNull();
    // 裝扮數：高級含標準那排的全部
    expect(card("basic").querySelector("[data-looks]")?.textContent).toContain("7 Christmas items");
    expect(card("plus").querySelector("[data-looks]")?.textContent).toContain("16 Christmas items");
  });

  it("聊天補星開放時，最後一天也可追滿，任務雙倍不套到補星", async () => {
    at("2026-12-30T12:00:00+08:00");
    const chatCatchUp = { turnsPerStar: 10, bonusStars: 2, turnsToNext: 3 };
    reply = () => json({ pass: passOf("free", 2, { stars: 5, doubleToday: true, chatCatchUp }), owned: [] });
    await mount();
    const bonus = el.querySelector("[data-chat-catch-up]");
    expect(bonus?.textContent).toContain("10");
    expect(bonus?.textContent).toContain("3 more");
    expect(bonus?.textContent).toContain("2");
    expect(bonus?.textContent).toContain("263");
    expect(el.textContent).not.toContain("Double stars today");
    expect(el.textContent).not.toContain("Doing every task daily");
    expect(el.querySelector('[data-card="plus"] [data-cap]')?.textContent).toContain("10");
    expect(el.querySelector('[data-card="plus"] [data-total]')?.textContent).toBe("192,000 credits");
  });

  it("補星遵守活動期間與伺服器的餘數，未開、壞資料或其他活動不改上限", () => {
    const chatCatchUp = { turnsPerStar: 10, bonusStars: 5, turnsToNext: 1 };
    const data = passOf("basic", 9, { stars: 31, chatCatchUp }) as unknown as Pass;
    const now = Date.parse("2026-12-30T12:00:00+08:00");
    expect(chatProgress(data, now)?.toMax).toBe(1);
    expect(chatProgress(data, Date.parse("2026-12-31T04:00:00+08:00"))).toBeNull();
    expect(chatProgress(data, Date.parse("2026-12-20T03:59:59+08:00"))).toBeNull();
    expect(chatProgress({ ...data, saleOpen: false }, now)?.toMax).toBe(1); // 不能購買仍可升級
    expect(chatProgress({ ...data, key: "other" }, now)).toBeNull();
    expect(chatProgress({ ...data, chatCatchUp: undefined }, now)).toBeNull();
    for (const bad of [{ turnsToNext: 11 }, { turnsToNext: 0 }, { turnsPerStar: -1 }, { bonusStars: -1 }, { bonusStars: 40 }, { turnsPerStar: 0.5 }]) {
      expect(chatProgress({ ...data, chatCatchUp: { ...chatCatchUp, ...bad } }, now)).toBeNull();
    }
  });

  it("補星提示在活動截止時自動收掉，開著頁面也不繼續促購", async () => {
    at("2026-12-31T03:59:59+08:00");
    const clock = vi.spyOn(window, "setTimeout");
    try {
      const chatCatchUp = { turnsPerStar: 10, bonusStars: 4, turnsToNext: 1 };
      reply = () => json({ pass: passOf("free", 9, { stars: 31, chatCatchUp }), owned: [] });
      await mount();
      expect(el.querySelector("[data-chat-catch-up]")?.textContent).toContain("1 more turn ");
      const timer = clock.mock.calls.find(([, ms]) => ms === 1000)?.[0];
      expect(typeof timer).toBe("function");
      vi.setSystemTime(Date.now() + 1000);
      if (typeof timer === "function") timer();
      await nextTick();
      expect(el.querySelector("[data-chat-catch-up]")).toBeNull();
      expect(el.querySelector("[data-buy]")).toBeNull();
      expect(text()).toContain("The event has ended");
    } finally { clock.mockRestore(); }
  });

  it("跨過停售日保留每日集星和聊天，收起付費與雙倍提示，截止後收起任務", async () => {
    at("2026-12-31T03:59:59+08:00");
    const timer = vi.spyOn(window, "setTimeout");
    try {
      const chatCatchUp = { turnsPerStar: 5, bonusStars: 2, turnsToNext: 1 };
      reply = () => json({ pass: passOf("basic", 9, { stars: 31, chatCatchUp, starsEndAt: "2027-01-01T04:00:00+08:00", doubleToday: Date.now() < Date.parse("2026-12-31T04:00:00+08:00") }), owned: [] });
      await mount();
      const deadline = () => el.querySelector("[data-deadline]")?.textContent;
      expect(deadline()).toContain("12/31");
      expect(deadline()).toContain("1/1");
      expect(el.querySelector("[data-buy=upgrade]")).not.toBeNull();
      const tick = async (ms: number) => {
        const run = timer.mock.calls.find(([, delay]) => delay === ms)?.[0];
        expect(typeof run).toBe("function");
        vi.setSystemTime(Date.now() + ms);
        if (typeof run === "function") run();
        await nextTick();
      };
      await tick(1000);
      await flush();
      expect(el.querySelector("[data-chat-catch-up]")?.textContent).toContain("1 more turn ");
      expect(deadline()).toContain("1/1");
      expect(text()).not.toContain("The event has ended");
      expect(text()).toContain("Each daily task earns 1 star today");
      expect(el.querySelector("[data-today]")).not.toBeNull();
      expect(el.querySelector("[data-buy], [data-nudge], [data-card], .pass-me__double")).toBeNull();
      await tick(86_400_000);
      expect(el.querySelector("[data-chat-catch-up]")).toBeNull();
      expect(el.querySelector("[data-today]")).toBeNull();
      expect(deadline()).toContain("The event has ended");
    } finally { timer.mockRestore(); }
  });

  it("停售後第一次開頁，依伺服器截止時間顯示與更新兩種集星，不延長購買", async () => {
    at("2026-12-31T22:00:00+08:00");
    const chatCatchUp = { turnsPerStar: 10, bonusStars: 3, turnsToNext: 7 };
    const starsEndAt = "2026-12-31T20:00:00Z";
    reply = () => json({ pass: passOf("free", 9, { stars: 31, chatCatchUp, starsEndAt, saleOpen: false }), owned: [] });
    await mount();
    expect(el.querySelector("[data-chat-catch-up]")?.textContent).toContain("7 more");
    expect(el.querySelector("[data-deadline]")?.textContent).toContain("04:00");
    expect(el.querySelector("[data-today]")).not.toBeNull();
    expect(el.querySelector("[data-buy], [data-nudge], [data-card]")).toBeNull();
    expect(text()).not.toContain("The event has ended");
    reply = () => json({ pass: passOf("free", 9, { stars: 31, chatCatchUp: { ...chatCatchUp, turnsToNext: 6 }, starsEndAt, saleOpen: false }), owned: [] });
    refreshPassProgress({ me: session.me, accessToken: async () => session.token }, 7);
    await flush();
    expect(el.querySelector("[data-chat-catch-up]")?.textContent).toContain("6 more");
  });

  it("滿級後不再要求聊天", async () => {
    const chatCatchUp = { turnsPerStar: 10, bonusStars: 24, turnsToNext: 0 };
    reply = () => json({ pass: passOf("free", 10, { stars: 32, chatCatchUp }), owned: [] });
    await mount();
    expect(el.querySelector("[data-chat-catch-up]")).toBeNull();
    expect(text()).toContain("Max level reached");
  });

  it("活動後期星星不夠升滿：卡片寫每天做滿任務最多升到幾級、共得多少，不再說升滿", async () => {
    // 12/30（加倍日）中午、0 顆星、今天四項都還沒領：最多 8 顆，到 Lv3
    at("2026-12-30T12:00:00+08:00");
    const none = { progress: 0, target: 1, claimed: false };
    reply = () => json({ pass: passOf("free", 0, { stars: 0, doubleToday: true, projectedMaxOn: null, today: { checkin: none, chat5: none, chat15: none, rotation: none } }), owned: [] });
    await mount();
    const card = (x: string) => el.querySelector(`[data-card="${x}"]`)!;
    expect(card("basic").textContent).toContain("Lv.3");
    expect(card("basic").querySelector("[data-total]")?.textContent).toBe("24,000 credits");
    // 比同價點數包少：不寫倍數，只寫平常儲值拿多少
    expect(card("basic").querySelector("[data-vs]")?.textContent).toBe("The same $5 top-up gets 30,000 credits");
    expect(card("plus").querySelector("[data-total]")?.textContent).toBe("96,000 credits");
    expect(card("free").querySelector("[data-total]")?.textContent).toBe("700 credits");
    expect(el.querySelector('[data-buy="basic"]')).not.toBeNull();
  });

  it("最多可達等級：今天沒領的任務算進去，之後每天 4 顆、加倍日 8 顆；夠滿級就照舊", async () => {
    const none = { progress: 0, target: 1, claimed: false };
    const zero = { stars: 0, projectedMaxOn: null, today: { checkin: none, chat5: none, chat15: none, rotation: none } };
    const base = passOf("free", 0, zero) as unknown as Pass;
    // 12/26：4＋4＋4＋8＋8＝28，到 Lv9
    expect(reachableLevel(base, Date.parse("2026-12-26T12:00:00+08:00"))).toBe(9);
    // 12/25：32，滿級
    expect(reachableLevel(base, Date.parse("2026-12-25T12:00:00+08:00"))).toBe(10);
    // 12/26 凌晨 03:00 還算 12/25 那個業務日
    expect(reachableLevel(base, Date.parse("2026-12-26T03:00:00+08:00"))).toBe(10);
    // 已有的星星與已達的等級不會被算低
    expect(reachableLevel(passOf("free", 5, { ...zero, stars: 12 }) as unknown as Pass, Date.parse("2026-12-30T12:00:00+08:00"))).toBe(7);
    // 活動結束後：就是現在的等級
    expect(reachableLevel(passOf("free", 4, { ...zero, stars: 9 }) as unknown as Pass, Date.parse("2026-12-31T05:00:00+08:00"))).toBe(4);
  });

  it("付費卡列出隨方案永久附贈的名稱顏色，不列期限；滿級徽章三種稀有度", async () => {
    await mount();
    const card = (x: string) => el.querySelector(`[data-card="${x}"]`)!;
    expect(card("free").querySelector("[data-gift]")).toBeNull();
    const colors = (x: string) => [...card(x).querySelectorAll("[data-gift] .community-name > span:first-child")].map((n) => n.className);
    expect(colors("basic")).toEqual(["community-name--name_xmas_frost"]);
    expect(colors("plus")).toEqual(["community-name--name_xmas_frost", "community-name--name_xmas_holly_a"]);
    for (const tier of ["basic", "plus"]) {
      const gift = card(tier).querySelector("[data-gift]")?.textContent;
      expect(gift).toContain("Permanent name color");
      expect(gift).not.toMatch(/until|limited-time|1\/7/i);
    }
    expect(["free", "basic", "plus"].map((x) => card(x).querySelector("[data-badge] b")?.textContent)).toEqual(["Uncommon", "Rare", "Epic"]);
    // 等級表的最後一級放那枚徽章
    expect(el.querySelectorAll(".pass-cell .badge-medal")).toHaveLength(3);
    expect([...el.querySelectorAll(".pass-cell")].filter((c) => c.querySelector(".badge-medal")).map((c) => c.querySelector(".pass-cell__name")?.textContent)).toEqual([
      "Candy Cane and Badge", "Badge", "Gold Satin Starfall and Badge",
    ]);
  });

  it("五語販售說明區分永久名稱色與桌寵自動穿戴的期限", async () => {
    await mount();
    const cardsSub = () => el.querySelector("#pass-cards")?.previousElementSibling?.textContent ?? "";
    expect(cardsSub()).toMatch(/name color included, is yours to keep.*Christmas Desk Pet.*1\/3, 04:00 \(UTC\+8\).*Appearance and language/);
    expect(cardsSub()).not.toContain("{time}");
    for (const [loc, pattern] of [
      ["zh-Hant", /含名稱顏色）永久保留.*桌寵聖誕裝.*1\/3\s*04:00（台北時間）.*外觀與語言/],
      ["zh-Hans", /含名称颜色）永久保留.*桌宠圣诞装.*1\/3\s*04:00（北京时间）.*外观与语言/],
      ["ja", /名前カラーを含め.*使用期限はありません.*クリスマスのデスクペット.*1\/3\s*05:00（日本時間）.*外観と言語/],
      ["ko", /이름 색상을 포함해.*영구 보관.*크리스마스 데스크 펫.*1\. 3\. 05:00\(한국 시간\).*모양과 언어/],
    ] as const) {
      await applyLocale(loc);
      await flush();
      expect(cardsSub(), loc).toMatch(pattern);
      expect(cardsSub(), loc).not.toContain("{time}");
    }
  });

  it("Harbor 還在用舊的等級表時，已經拿掉的名稱顏色與稱號不上畫面", async () => {
    const rows = reach(10);
    rows.basic![4]!.items = ["name_xmas_frost"]; rows.basic![6]!.items = ["name_xmas_holly", "name_xmas_holly_a"]; rows.free![5]!.items = ["tag_xmas_season"];
    reply = () => json({ pass: passOf("free", 3, { rows }), owned: [] });
    await mount();
    expect(el.querySelector('[data-card="basic"] [data-looks]')?.textContent).toContain("7 Christmas items");
    expect(el.querySelector(".pass-grid")?.textContent).not.toMatch(/_xmas_|Frosted/);
  });

  it("買不買得到照 offers[x].buyable，不能買時寫原因", async () => {
    // 活動窗內但 Harbor 停售
    const offers = { basic: offer(5, 15000, "not_on_sale"), plus: offer(20, 60000, "not_on_sale"), upgrade: offer(15, 45000, "needs_basic") };
    reply = () => json({ pass: passOf("free", 3, { stars: 7, offers }), owned: [] });
    await mount();
    expect(el.querySelector("[data-buy]")).toBeNull();
    expect(el.querySelector('[data-blocked="basic"]')?.textContent).toBe("Not on sale right now");
    expect(el.querySelector('[data-blocked="plus"]')?.textContent).toBe("Not on sale right now");
    for (const [why, copy] of [["owned", "Purchased"], ["needs_basic", "Buy Standard first"], ["upgrade_instead", "You have Standard, so just pay the difference to upgrade"]]) expect(i18n.global.t(`pass.blocked.${why}`)).toBe(copy);
    for (const l of ["zh-Hant", "zh-Hans", "ja", "ko"]) {
      await applyLocale(l as Parameters<typeof applyLocale>[0]);
      for (const k of ["pass.blocked.not_on_sale", "pass.blocked.owned", "pass.blocked.needs_basic", "pass.blocked.upgrade_instead", "pass.projectedCap"]) expect(i18n.global.te(k), `${l} ${k}`).toBe(true);
    }
  });

  it("高級卡：該改買升級、升級卻也不能買時，寫升級不能買的原因", async () => {
    const offers = { basic: offer(5, 15000, "owned"), plus: offer(20, 60000, "upgrade_instead"), upgrade: offer(15, 45000, "not_on_sale") };
    reply = () => json({ pass: passOf("basic", 6, { offers }), owned: [] });
    await mount();
    expect(el.querySelector('[data-buy]')).toBeNull();
    expect(el.querySelector('[data-blocked="plus"]')?.textContent).toBe("Not on sale right now");
  });

  it("獎勵格的欄頭寫每一級要的累計星星", async () => {
    await mount();
    const cols = [...el.querySelectorAll("[data-col] [aria-hidden]")].map((n) => n.textContent);
    expect(cols).toEqual(THRESHOLDS.map((n) => `★${n}`));
    expect(el.querySelector("[data-col] .sr-only")?.textContent).toBe("2 Christmas stars");
  });

  it.each([
    ["2026-12-21T04:00:00+08:00", 0, 0],
    ["2026-12-22T04:00:00+08:00", 4, 2],
    ["2026-12-23T04:00:00+08:00", 8, 3],
  ])("玩家仍能滿級時隱藏落在活動截止日的推算（%s）", async (now, stars, level) => {
    at(now);
    const none = { progress: 0, target: 1, claimed: false };
    reply = () => json({ pass: passOf("free", level, {
      stars, projectedMaxOn: "2026-12-31", today: { checkin: none, chat5: none, chat15: none, rotation: none },
    }), owned: [] });
    await mount();
    expect(el.querySelector(".pass-me__lv")).not.toBeNull();
    expect(el.querySelector("[data-projected]")).toBeNull();
  });

  it.each([
    ["2026-12-30T12:00:00+08:00", null],
    ["2026-12-31T03:59:00+08:00", "2026-12-30"],
  ])("加倍日仍升不到滿級時顯示最高可達等級（%s）", async (now, projectedMaxOn) => {
    at(now);
    const none = { progress: 0, target: 1, claimed: false };
    reply = () => json({ pass: passOf("free", 0, {
      stars: 0, doubleToday: true, projectedMaxOn, today: { checkin: none, chat5: none, chat15: none, rotation: none },
    }), owned: [] });
    await mount();
    expect(el.querySelector("[data-projected]")?.textContent).toBe("Doing every task daily, you can reach up to Lv.3");
  });

  it("玩家仍能滿級且推算早於截止時保留日期", async () => {
    reply = () => json({ pass: passOf("free", 3, { stars: 7, projectedMaxOn: "2026-12-30" }), owned: [] });
    await mount();
    expect(el.querySelector("[data-projected]")?.textContent).toMatch(/max level on 12\/30/);
  });

  it("已滿級時隱藏舊推算，保留滿級狀態", async () => {
    reply = () => json({ pass: passOf("free", 10, { stars: 32, projectedMaxOn: "2026-12-31" }), owned: [] });
    await mount();
    expect(text()).toContain("Max level reached");
    expect(el.querySelector("[data-projected]")).toBeNull();
  });

  it("一次掛載只打一次：頁首同時同步時共用，回到分頁、過幾分鐘都不再讀", async () => {
    el = document.createElement("div");
    document.body.append(el);
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/pass", component: PassPage }, { path: "/:pathMatch(.*)*", component: { template: "<p />" } }] });
    await router.push("/pass");
    await router.isReady();
    app = createApp({ components: { PassEntry }, template: "<PassEntry /><RouterView />" }).use(router).use(i18n);
    app.mount(el);
    await flush();
    expect(el.querySelector("[data-col]")).not.toBeNull();
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    vi.setSystemTime(Date.now() + 5 * 60_000);
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /me/pass/sync"]);
  });

  it("聖誕之星牆被截斷時寫明只列前面幾位", async () => {
    wallMore = true;
    await mount();
    expect(el.querySelector("[data-wall-capped]")?.textContent).toBe("Showing the first 1 players to reach max level");
  });

  it("標準玩家：補差價升級，補發高級排已達等級的總和", async () => {
    reply = () => json({ pass: passOf("basic", 6), owned: [] });
    await mount();
    expect(text()).toContain("53,000 credits for the 6 Premium levels");
    expect(text()).toContain("45,000 credits right away");
    const upgrade = el.querySelector<HTMLAnchorElement>('[data-buy="upgrade"]')!;
    expect(upgrade.href).toContain("pass_xmas2026_upgrade");
    expect(upgrade.textContent).toContain("$15");
    expect(el.querySelector('[data-buy="basic"]')).toBeNull();
    expect(el.querySelector('[data-blocked="basic"]')?.textContent).toBe("Purchased");
    // 高級卡：Harbor 說 upgrade_instead，按鈕換成補差價升級
    expect(el.querySelectorAll('[data-buy="upgrade"]').length).toBe(2);
    expect(el.querySelector('[data-buy="plus"]')).toBeNull();
    expect(el.querySelectorAll('[data-row="basic"][data-locked]').length).toBe(0);
  });

  it("加倍日顯示 ×2", async () => {
    reply = () => json({ pass: passOf("free", 3, { doubleToday: true }), owned: [] });
    await mount();
    expect(text()).toContain("Double stars today");
  });

  it("完成任務就算星，寫出停止累積的時間", async () => {
    await mount();
    expect(text()).toContain("Each task you complete adds 1 star");
    // 台北時間 12/31 04:00，跟讀者電腦的時區無關
    expect(el.querySelector("[data-deadline]")?.textContent).toContain("Stars stop counting at 12/31, 04:00 (UTC+8).");
    // 完成的任務不只靠打勾的符號
    expect([...el.querySelectorAll("[data-today] li.is-done .sr-only")].map((n) => n.textContent)).toEqual(["Done", "Done"]);
    // 沒領的寫進度
    expect([...el.querySelectorAll("[data-today] li:not(.is-done) small")].map((n) => n.textContent)).toEqual(["9 / 15", "0 / 3"]);
  });

  it("Harbor 讀不到或出錯也算一次同步：讀不到 2 分鐘後再試，出錯 10 分鐘內不再同步", async () => {
    reply = () => json({ pass: null, owned: [], unavailable: true });
    expect((await loadPass("t", "7"))?.state).toBe("unavailable");
    expect(await loadPass("t", "7", false)).not.toBeNull();
    await loadPass("t", "7");
    vi.setSystemTime(Date.now() + SYNC_RETRY);
    reply = () => json({ error: "boom" }, 500);
    await expect(loadPass("t", "7")).rejects.toThrow();
    await expect(loadPass("t", "7")).rejects.toThrow();
    expect(await loadPass("t", "7", false)).not.toBeNull();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /me/pass/sync", "GET /me/pass", "POST /me/pass/sync", "GET /me/pass"]);
  });

  it("Harbor 讀不到：數字寫讀不到，擁有的裝扮照列", async () => {
    reply = () => json({ pass: null, owned: ["theme_xmas_red", "avatar_xmas_chuchu"], unavailable: true });
    await mount();
    expect(text()).toContain(i18n.global.t("pass.unavailable"));
    expect(el.querySelector("[data-row]")).toBeNull();
    const owned = [...el.querySelectorAll("[data-owned]")].map((n) => n.getAttribute("data-owned"));
    expect(owned).toEqual(["theme_xmas_red", "avatar_xmas_chuchu"]);
  });

  it("活動窗外只顯示日期", async () => {
    at("2026-12-31T10:00:00+08:00");
    reply = () => json({ pass: passOf("basic", 6, { saleOpen: false }), owned: [] });
    await mount();
    expect(el.querySelector("[data-dates]")?.textContent).toMatch(/12\/20.+12\/30/);
    expect(text()).not.toMatch(/days? left/);
    expect(el.querySelector("[data-today]")).toBeNull();
    expect(el.querySelector("[data-buy]")).toBeNull();
  });

  it("開賣前：購買卡寫幾點開賣，不是只說不在販售期間", async () => {
    at("2026-12-19T22:00:00+08:00");
    reply = () => json({ pass: passOf("free", 0, { saleOpen: false }), owned: [] });
    await mount();
    const blocked = el.querySelector('[data-blocked="basic"]')?.textContent ?? "";
    expect(blocked).toContain("04:00");
    expect(blocked).toContain("UTC+8");
    expect(blocked).not.toBe(i18n.global.t("pass.blocked.not_on_sale"));
  });

  it("活動結束後：寫活動已結束，不再列購買卡（高級玩家也不會看到不在販售期間）", async () => {
    at("2026-12-31T10:00:00+08:00");
    reply = () => json({ pass: passOf("plus", 10, { saleOpen: false, offers: offersOf("plus", false) }), owned: [] });
    await mount();
    expect(text()).toContain(i18n.global.t("pass.ended"));
    expect(el.querySelector("[data-deadline]")?.textContent).not.toMatch(/stop counting at/);
    expect(el.querySelector("[data-blocked]")).toBeNull();
    expect(text()).not.toContain(i18n.global.t("pass.cards"));
  });

  it("有身分但拿不到令牌：寫重新登入，不一直轉圈", async () => {
    session.token = null;
    await mount();
    expect(text()).toContain(i18n.global.t("pass.denied"));
    expect(text()).not.toContain(i18n.global.t("state.loading"));
    expect(calls).toEqual([]);
  });

  it("開關沒讀到（守衛放行）：等通行證回了才畫頁首，活動沒開就直接回首頁", async () => {
    // 讀開關失敗時頁面不知道活動開沒開；setXmasMode("off") 跟「還不知道」一樣不算開著
    setXmasMode("off");
    let answer!: (r: Response) => void;
    reply = () => new Promise<Response>((r) => { answer = r; });
    await mount();
    expect(el.querySelector(".pass-hero")).toBeNull();
    expect(text()).toContain(i18n.global.t("state.loading"));
    answer(json({ error: "not_found" }, 404));
    await flush();
    expect(router.currentRoute.value.path).toBe("/");
    app?.unmount(); el.remove(); localStorage.clear();
    reply = () => json({ pass: passOf("free", 3, { stars: 7 }), owned: [] });
    await mount();
    expect(el.querySelector(".pass-hero")).not.toBeNull();
  });

  it("我的聖誕裝扮：動態版標「動態」，跟同名的靜態版分得開", async () => {
    reply = () => json({ pass: passOf("plus", 10), owned: ["avatar_xmas_cat", "avatar_xmas_cat_a"] });
    await mount();
    const still = el.querySelector('[data-owned="avatar_xmas_cat"]')!.textContent!, moving = el.querySelector('[data-owned="avatar_xmas_cat_a"]')!.textContent!;
    expect(moving).toContain(i18n.global.t("style.motion.animated"));
    expect(still).not.toContain(i18n.global.t("style.motion.animated"));
  });

  it("我的聖誕裝扮：主題用主視覺當縮圖，名字與稱號牌直接畫出效果", async () => {
    reply = () => json({ pass: passOf("plus", 10), owned: ["theme_xmas_night", "name_xmas_frost", "tag_xmas_pick"] });
    await mount();
    expect(el.querySelector('[data-owned="theme_xmas_night"] img')?.getAttribute("src")).toBe("/skins/xmas/night/kv.webp");
    expect(el.querySelector('[data-owned="name_xmas_frost"] .community-name--name_xmas_frost')?.textContent).toBe(i18n.global.t("cosmetics.name.name_xmas_frost"));
    expect(el.querySelector('[data-owned="tag_xmas_pick"] .community-tag')?.textContent).toContain(i18n.global.t("cosmetics.tag.tag_xmas_pick"));
  });

  it("最近解鎖：同一人同時拿到靜態版與動態版只列一次", async () => {
    wallRecent = [
      { handle: "starone", name: "Star One", item: "frame_xmas_snow_a", at: Date.now() - 60_000 },
      { handle: "starone", name: "Star One", item: "frame_xmas_snow", at: Date.now() - 60_000 },
    ];
    await mount();
    const name = i18n.global.t("cosmetics.name.frame_xmas_snow");
    expect([...el.querySelectorAll(".pass-people__what")].filter((n) => n.textContent!.includes(name)).length).toBe(1);
  });

  it("主視覺讀不到：拿掉圖，只留深色底，不露出破圖示", async () => {
    await mount();
    const art = () => el.querySelector(".pass-hero__art");
    art()!.dispatchEvent(new Event("error"));
    await flush();
    expect(art()).toBeNull();
    expect(el.querySelector(".pass-hero")).not.toBeNull();
  });

  it("活動沒開（404）回首頁；令牌被拒寫重新登入", async () => {
    reply = () => json({ error: "not_found" }, 404);
    await mount();
    expect(router.currentRoute.value.path).toBe("/");
    app?.unmount(); el.remove(); localStorage.clear();
    reply = () => json({ error: "pass_denied" }, 403);
    await mount();
    expect(text()).toContain(i18n.global.t("pass.denied"));
  });
});

describe("頁首入口", () => {
  it("簽到後在同步期限內重讀星級，既不必開面板也不提前結算獎勵", async () => {
    reply = () => json({ pass: passOf("free", 0, { stars: 1 }), owned: [] });
    el = document.createElement("div");
    document.body.append(el);
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:pathMatch(.*)*", component: { template: "<p />" } }] });
    await router.push("/checkin");
    const pinia = createPinia();
    app = createApp({ render: () => [h(PassEntry), h(PassLevelUp)] }).use(pinia).use(router).use(i18n);
    app.mount(el);
    await flush();
    expect(el.querySelector(".pass-entry__star")).toBeNull();

    reply = () => json({ pass: passOf("free", 1, { stars: 2 }), owned: [] });
    await useCheckin(pinia).checkin();
    await flush();

    expect(router.currentRoute.value.path).toBe("/checkin");
    expect(el.querySelector(".pass-entry__star")).not.toBeNull();
    expect(el.querySelector(".pass-levelup")).toBeNull();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /me/pass/sync", "GET /me/pass"]);
  });

  // 手機上照放（owner 2026-12-08）：放不放由寬度決定（CSS，見 pass-entry-header-fit.test.ts），元件一律出入口
  it("手機的精簡頁首也放入口，同步照常（10 分鐘內只一次）", async () => {
    el = document.createElement("div");
    document.body.append(el);
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:pathMatch(.*)*", component: { template: "<p />" } }] });
    await router.push("/");
    app = createApp(PassEntry).use(router).use(i18n);
    app.mount(el);
    await flush();
    expect(el.querySelector("a.pass-entry")?.getAttribute("href")).toBe("/pass");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /me/pass/sync"]);
  });

  it("回到上一頁時重讀星級，即使瀏覽器從 BFCache 還原", async () => {
    const member = 29;
    session.me = { accountNumId: member };
    localStorage.setItem(`hearthroom.pass.syncAfter.${member}`, String(Date.now() + 600_000));
    reply = () => json({ pass: passOf("free", 0, { stars: 1 }), owned: [] });
    el = document.createElement("div");
    document.body.append(el);
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:pathMatch(.*)*", component: { template: "<p />" } }] });
    await router.push("/cards/100001");
    app = createApp(PassEntry).use(router).use(i18n);
    app.mount(el);
    await flush();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /me/pass"]);
    expect(el.querySelector(".pass-entry__star")).toBeNull();

    reply = () => json({ pass: passOf("free", 1, { stars: 2 }), owned: [] });
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await flush();
    expect(el.querySelector(".pass-entry__star")).not.toBeNull();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /me/pass", "GET /me/pass"]);
  });
});

describe("升級提示", () => {
  it("同頁切換帳號時不顯示前一位玩家的升級提示", async () => {
    await loadPass("t", "7");
    expect(levelUp.value).toBe(3);
    session.me = { accountNumId: 8 };
    el = document.createElement("div");
    document.body.append(el);
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:pathMatch(.*)*", component: { template: "<p />" } }] });
    await router.push("/");
    app = createApp(PassLevelUp).use(router).use(i18n);
    app.mount(el);
    await flush();
    expect(el.querySelector(".pass-levelup")).toBeNull();
  });

  it("唯讀時看到比上次同步更高的等級：先補同步（結算）再提示，不在沒入帳時說已送到", async () => {
    await loadPass("t", "7");
    reply = () => json({ pass: passOf("free", 4, { stars: 9 }), owned: [] });
    await loadPass("t", "7");
    expect(levelUp.value).toBe(4);
    // 同一級不再多打：之後照常唯讀
    await loadPass("t", "7");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /me/pass/sync", "GET /me/pass", "POST /me/pass/sync", "GET /me/pass"]);
  });

  it("減少動態時是靜態提示，看過就收起", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    await loadPass("t", "7");
    expect(levelUp.value).toBe(3);
    el = document.createElement("div");
    document.body.append(el);
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:pathMatch(.*)*", component: { template: "<p />" } }] });
    await router.push("/");
    app = createApp(PassLevelUp).use(router).use(i18n);
    app.mount(el);
    await flush();
    const notice = el.querySelector(".pass-levelup")!;
    expect(notice.textContent).toContain("Lv.3");
    expect(notice.classList.contains("pass-levelup--anim")).toBe(false);
    markLevelSeen();
    await flush();
    expect(el.querySelector(".pass-levelup")).toBeNull();
  });

  it("「加到主畫面」提示真的在畫面上時，升級提示先等它收起（兩張都貼底，會疊在一起）；提示被延後沒畫出來時照常顯示", async () => {
    session.me = { accountNumId: 8 };
    await loadPass("t", "8");
    expect(levelUp.value).toBe(3);
    el = document.createElement("div");
    document.body.append(el);
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:pathMatch(.*)*", component: { template: "<p />" } }] });
    await router.push("/");
    const deferred = ref(true);
    app = createApp({ render: () => [h(InstallToast, { defer: deferred.value }), h(PassLevelUp)] }).use(router).use(i18n);
    app.mount(el);
    installPrompt.visible = true;
    await flush();
    // 延後中：安裝提示沒畫出來，升級提示不能跟著消失
    expect(el.querySelector(".install")).toBeNull();
    expect(el.querySelector(".pass-levelup")?.textContent).toContain("Lv.3");
    deferred.value = false;
    await flush();
    expect(el.querySelector(".install")).not.toBeNull();
    expect(el.querySelector(".pass-levelup")).toBeNull();
    installPrompt.visible = false;
    await flush();
    expect(el.querySelector(".pass-levelup")?.textContent).toContain("Lv.3");
  });
});

describe("通行證頁：達標即算星，積分在同一顆膠囊領（2026-12-20 進度滿了沒打勾）", () => {
  // 伺服器：達標就算星（claimed＝已算星）；簽到面板：積分還沒領
  const full = { checkin: { progress: 1, target: 1, claimed: true }, chat5: { progress: 5, target: 5, claimed: true }, chat15: { progress: 15, target: 15, claimed: true }, rotation: { progress: 1, target: 2, claimed: false } };
  const items = () => [...el.querySelectorAll<HTMLElement>("[data-today] li")];
  const claimButtons = () => [...el.querySelectorAll<HTMLButtonElement>("[data-today] button")];
  const credits = (id: string, status: string, p: number, n: number, amount: number) => ({ ...dailyTask(id, status, p, n), reward: { credits: amount } });
  beforeEach(() => {
    reply = () => json({ pass: passOf("free", 1, { stars: 3, today: full }), owned: [] });
    rewardsDaily = [credits("chat5", "claimable", 5, 5, 40), credits("chat15", "claimable", 15, 15, 80), dailyTask("rotation", "locked", 1, 2)];
  });

  it.each(["zh-Hant", "zh-Hans", "en", "ja", "ko"] as const)("%s：新卡榜的任務名稱與領取、重試朗讀一致", async (locale) => {
    await applyLocale(locale);
    const t = i18n.global.t;
    const name = t("task.newChart.title");
    reply = () => json({ pass: passOf("free", 1, { today: { ...full, rotation: { progress: 1, target: 1, claimed: true } } }), owned: [] });
    rewardsDaily = [{ ...credits("rotation", "claimable", 1, 1, 40), type: "new_chart_view" }];
    await mount();
    const button = el.querySelector<HTMLButtonElement>('[data-task="rotation"] button')!;
    expect(button.querySelector(".pass-me__label")?.textContent).toBe(name);
    expect(button.getAttribute("aria-label")).toBe(t("pass.task.claimAria", { task: name }));
    claimFails = true;
    button.click();
    await flush();
    expect(button.getAttribute("aria-label")).toBe(t("pass.task.retryAria", { task: name }));
  });

  it.each(["new_chart_view", "new_work_main_turns"])("未達標的任務名稱按面板類型顯示：%s", async (type) => {
    await applyLocale("zh-Hant");
    rewardsDaily = [{ ...credits("rotation", "locked", 0, 1, 40), type }];
    await mount();
    expect(el.querySelector('[data-task="rotation"]')?.textContent)
      .toContain(type === "new_chart_view" ? "逛一次新卡榜" : "今日輪換任務");
  });

  it("玩家截圖的狀態：三顆打勾，積分沒領的兩顆尾端有領取，輪換寫進度；進頁說一次幾項算星", async () => {
    await mount();
    expect(items().map((li) => li.classList.contains("is-done"))).toEqual([true, true, true, false]);
    expect(claimButtons().map((b) => b.getAttribute("aria-label"))).toEqual(["Chat for 5 turns, star counted, credits ready to claim", "Chat for 15 turns, star counted, credits ready to claim"]);
    expect(claimButtons().map((b) => b.querySelector(".pass-me__check")?.textContent)).toEqual(["✓", "✓"]);
    expect(claimButtons().every((b) => b.textContent?.includes("Claim"))).toBe(true);
    expect(text()).not.toContain("5 / 5");
    expect([...el.querySelectorAll("[data-today] li:not(.is-done) small")].map((n) => n.textContent)).toEqual(["1 / 2"]);
    expect(el.querySelector("[data-today-status]")?.textContent).toBe("3 of 4 tasks counted toward today's stars");
  });

  it("領積分：說拿到多少，尾端領取消失、勾和星數不變，焦點回到那一項", async () => {
    await mount();
    rewardsDaily = [credits("chat5", "claimed", 5, 5, 40), credits("chat15", "claimable", 15, 15, 80), dailyTask("rotation", "locked", 1, 2)];
    calls.length = 0;
    claimButtons()[0].click();
    await flush();
    expect(stageCtl.opened).toEqual([]);
    expect(calls).toContainEqual({ method: "POST", path: "/me/rewards/tasks/chat5/claim" });
    expect(el.querySelector(".toast")?.textContent).toBe("Claimed +40 credits");
    expect(items()[1].classList.contains("is-done")).toBe(true);
    expect(items()[1].querySelector("button")).toBeNull();
    expect(text()).toContain("3 Christmas stars");
    expect(document.activeElement).toBe(items()[1]);
    expect(claimButtons().map((b) => b.getAttribute("aria-label"))).toEqual(["Chat for 15 turns, star counted, credits ready to claim"]);
  });

  it("任務獎勵是寶箱時照舊開箱；中途關掉沒領到，那一顆仍可領", async () => {
    rewardsDaily = [dailyTask("chat5", "claimable", 5, 5), dailyTask("chat15", "claimable", 15, 15), dailyTask("rotation", "locked", 1, 2)];
    await mount();
    rewardsDaily = [dailyTask("chat5", "claimed", 5, 5), dailyTask("chat15", "claimable", 15, 15), dailyTask("rotation", "locked", 1, 2)];
    claimButtons()[0].click();
    await flush();
    expect(stageCtl.opened).toEqual([["task"]]);
    expect(items()[1].querySelector("button")).toBeNull();
    expect(items()[1].classList.contains("is-done")).toBe(true);
    expect(document.activeElement).toBe(items()[1]);

    stageCtl.mode = "abort";
    calls.length = 0;
    claimButtons()[0].click();
    await flush();
    expect(calls.some((c) => c.path.startsWith("/me/rewards/tasks/"))).toBe(false);
    expect(claimButtons()).toHaveLength(1);
    expect(claimButtons()[0].disabled).toBe(false);
  });

  it("積分領不到：勾留著，尾端寫再試一次，朗讀也說星已算", async () => {
    claimFails = true;
    await mount();
    claimButtons()[0].click();
    await flush();
    expect(items()[1].classList.contains("is-done")).toBe(true);
    expect(claimButtons()[0].textContent).toContain("Try again");
    expect(claimButtons()[0].getAttribute("aria-label")).toBe("Chat for 5 turns, star counted, credits not claimed, try again");
    expect(claimButtons()[0].disabled).toBe(false);
    expect(document.activeElement).toBe(claimButtons()[0]);
  });

  it("領取回處理中：不說拿到多少，勾照通行證留著", async () => {
    claimStatus = "pending";
    await mount();
    rewardsDaily = [credits("chat5", "pending", 5, 5, 40), credits("chat15", "claimable", 15, 15, 80), dailyTask("rotation", "locked", 1, 2)];
    claimButtons()[0].click();
    await flush();
    expect(el.querySelector<HTMLElement>(".toast")?.hidden).toBe(true);
    expect(items()[1].classList.contains("is-done")).toBe(true);
    expect(items()[1].querySelector("button")).toBeNull();
    expect(items()[1].textContent).not.toContain("Processing");
  });

  it("領完錢包重讀失敗：另一顆仍按得下去", async () => {
    session.walletFails = true;
    await mount();
    claimButtons()[0].click();
    await flush();
    expect(claimButtons()[0].disabled).toBe(false);
    calls.length = 0;
    claimButtons()[claimButtons().length - 1].click();
    await flush();
    expect(calls).toContainEqual({ method: "POST", path: "/me/rewards/tasks/chat15/claim" });
  });

  it("星沒算的（領取被扣住審核中）寫處理中、不打勾；簽到面板讀不到時只看通行證", async () => {
    rewardsDaily = [credits("chat5", "pending", 5, 5, 40), credits("chat15", "claimable", 15, 15, 80), dailyTask("rotation", "locked", 1, 2)];
    reply = () => json({ pass: passOf("free", 0, { stars: 2, today: { ...full, chat5: { ...full.chat5, claimed: false } } }), owned: [] });
    await mount();
    expect(items()[1].classList.contains("is-done")).toBe(false);
    expect(items()[1].textContent).toContain("Processing");
    expect(claimButtons()).toHaveLength(1);

    rewardsDaily = null;
    await mount();
    expect(claimButtons()).toHaveLength(0);
    expect(items().map((li) => li.classList.contains("is-done"))).toEqual([true, false, true, false]);
  });

  it("伺服器還沒改（達標沒算星）：照樣可在這裡領，圈內不打勾", async () => {
    reply = () => json({ pass: passOf("free", 0, { stars: 1, today: { ...full, chat5: { ...full.chat5, claimed: false }, chat15: { ...full.chat15, claimed: false } } }), owned: [] });
    await mount();
    expect(claimButtons()).toHaveLength(2);
    expect(claimButtons().map((b) => b.querySelector(".pass-me__check")?.textContent)).toEqual(["", ""]);
    expect(items()[1].classList.contains("is-done")).toBe(false);
    expect(claimButtons().map((b) => b.getAttribute("aria-label"))).toEqual(["Chat for 5 turns, credits ready to claim", "Chat for 15 turns, credits ready to claim"]);
  });
});

it("錢包流水的通行證等級獎勵五語都有名字", async () => {
  for (const l of ["zh-Hant", "zh-Hans", "en", "ja", "ko"]) {
    await applyLocale(l as Parameters<typeof applyLocale>[0]);
    expect(i18n.global.te("wallet.reason.pass")).toBe(true);
  }
  expect(ledgerParts([{ source: "pass", amount: 5 }, { source: "purchase", amount: 5 }], 10)?.map((r) => r.key)).toContain("wallet.reason.pass");
});
