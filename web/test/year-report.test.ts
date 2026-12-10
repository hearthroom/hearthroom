/**
 * 2026 年報：年度稱號規則；海報資料不帶私人卡名、不放成人卡、不帶任何 ID；窗外寫開放或結束的日期；
 * 沒有對話的帳號看到新手版；Harbor 還沒好是「還在準備」，不是錯誤頁；活動沒開（404）回首頁；
 * 海報畫不出來時寫重試並記一筆失敗。首頁入口只在年報窗內、開關開著時出現。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n, applyLocale } from "../src/lib/i18n";
import { setOwned, setXmasMode } from "../src/lib/appearance";
import { latestClock, posterData, yearReportEntryOn, type YearReport } from "../src/lib/year-report";
import { yearTitle } from "../../shared/year-titles";
import YearReportPage from "../src/pages/YearReportPage.vue";

const session = vi.hoisted(() => ({ me: { accountNumId: 7 } as { accountNumId: number } | null, token: "test" as string | null }));
vi.mock("../src/lib/session", () => ({
  useSession: () => ({ get me() { return session.me; }, displayName: "Member", avatarUrl: "", profile: { handle: "member" }, accessToken: async () => (session.me ? session.token : null) }),
}));

const report = (over: Partial<YearReport> = {}): YearReport => ({
  firstChatDay: "2026-09-20", turns: 120, cards: 4, latestChatAt: "2026-11-02T03:30:00+08:00", checkinDays: 30, longestCheckinStreak: 9, badges: 6, author: null,
  topCards: [
    { name: "Moon Inn", turns: 70, private: false, adult: false },
    { name: null, turns: 20, private: true, adult: false },
    { name: "Velvet Night", turns: 10, private: false, adult: true },
  ],
  ...over,
});

describe("年度稱號", () => {
  const base = { turns: 100, cards: 5, topCards: [{ turns: 40 }], latestChatAt: "2026-11-02T22:10:00+08:00" };
  it("沒有對話是新手；凌晨 0 點到 4 點前聊過是夜貓子；一張卡超過一半是長情派；20 張卡以上是探險家；其餘是常客", () => {
    expect(yearTitle({ ...base, turns: 0, topCards: [], latestChatAt: null })).toBe("newcomer");
    expect(yearTitle({ ...base, latestChatAt: "2026-11-02T03:30:00+08:00" })).toBe("night_owl");
    expect(yearTitle({ ...base, latestChatAt: "2026-11-02T00:00:00+08:00" })).toBe("night_owl");
    expect(yearTitle({ ...base, latestChatAt: "2026-11-02T04:00:00+08:00" })).toBe("regular");
    // 同一刻寫成 UTC 也照台北時間算
    expect(yearTitle({ ...base, latestChatAt: "2026-11-01T17:30:00Z" })).toBe("night_owl");
    expect(yearTitle({ ...base, topCards: [{ turns: 51 }] })).toBe("devoted");
    expect(yearTitle({ ...base, topCards: [{ turns: 50 }] })).toBe("regular");
    expect(yearTitle({ ...base, cards: 20 })).toBe("explorer");
    expect(yearTitle({ ...base, cards: 19 })).toBe("regular");
  });
});

describe("海報資料", () => {
  it("私人卡只寫一張私人卡、成人卡不上海報、不帶任何 ID", () => {
    const data = posterData(report(), "AB12CD");
    expect(data.top).toEqual([{ name: "Moon Inn", turns: 70 }, { name: null, turns: 20 }]);
    const text = JSON.stringify(data);
    expect(text).not.toContain("Velvet Night");
    expect(text).not.toMatch(/workId|accountNumId|"id"/);
    expect(data).toMatchObject({ title: "night_owl", turns: 120, cards: 4, latest: "03:30", invite: "AB12CD" });
  });
  it("最晚聊到的時刻照讀者的時區：日文東京、韓文首爾，其他台北（跟頁面上「數字算到」同一個時區）", () => {
    expect(latestClock("2026-06-01T15:30:00Z")).toBe("23:30");
    expect(latestClock("2026-06-01T15:30:00Z", "Asia/Tokyo")).toBe("00:30");
    expect(posterData(report(), null, "Asia/Seoul").latest).toBe(latestClock(report().latestChatAt, "Asia/Seoul"));
    expect(posterData(report(), null, "Asia/Seoul").latest).not.toBe(posterData(report(), null).latest);
  });
  it("前三張都是成人卡時海報沒有卡片清單", () => {
    expect(posterData(report({ topCards: [{ name: null, turns: 3, private: false, adult: true }] }), null).top).toEqual([]);
  });
});

describe("首頁入口", () => {
  const at = (iso: string) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(iso)); };
  afterEach(() => { vi.useRealTimers(); });
  it("年報窗內、開關開著才出現", () => {
    setXmasMode("on");
    // 數字算到 04:00，頁面 08:00 才開：中間是 Harbor 批次把每個人的年報先算好放進表的時間
    at("2026-12-31T07:59:00+08:00");
    expect(yearReportEntryOn()).toBe(false);
    at("2026-12-31T08:00:00+08:00");
    expect(yearReportEntryOn()).toBe(true);
    at("2027-01-31T04:00:00+08:00");
    expect(yearReportEntryOn()).toBe(false);
    at("2027-01-10T12:00:00+08:00");
    setXmasMode("off");
    expect(yearReportEntryOn()).toBe(false);
    setXmasMode("preview");
    setOwned([], false);
    expect(yearReportEntryOn()).toBe(false);
    setOwned([], true);
    expect(yearReportEntryOn()).toBe(true);
  });
});

let reply: () => Response;
const calls: { method: string; path: string; body?: string }[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "https://x.test"), path = url.pathname.replace(/^.*\/v1/, "");
  calls.push({ method: init?.method ?? "GET", path, body: typeof init?.body === "string" ? init.body : undefined });
  if (path === "/me/year-report") return reply();
  if (path === "/me/year-report/poster") return json({});
  if (path === "/open/v1/me/referral") return json({ enabled: true, code: "AB12CD" });
  return json({ error: "not_found" }, 404);
}

let app: App | null = null;
let router: Router;
let el: HTMLElement;
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
async function mount() {
  el = document.createElement("div");
  document.body.append(el);
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/2026", component: YearReportPage }, { path: "/:pathMatch(.*)*", component: { template: "<p>home</p>" } }] });
  await router.push("/2026");
  await router.isReady();
  app = createApp({ template: "<RouterView />" }).use(router).use(i18n);
  app.mount(el);
  await flush();
}
const text = () => el.textContent ?? "";
const at = (iso: string) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(iso)); };

describe("年報頁", () => {
  beforeEach(async () => {
    await applyLocale("en");
    vi.stubGlobal("fetch", fakeFetch);
    calls.length = 0;
    session.me = { accountNumId: 7 };
    session.token = "test";
    reply = () => json({ report: report() });
    setXmasMode("on");
    at("2027-01-02T12:00:00+08:00");
  });
  afterEach(() => { app?.unmount(); app = null; el?.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("數字、稱號與最常聊的卡；私人卡與成人卡不寫卡名（成人卡名只有本人開了成人內容才有）", async () => {
    reply = () => json({ report: report({ topCards: [...report().topCards.slice(0, 2), { name: null, turns: 10, private: false, adult: true }] }) });
    await mount();
    expect(calls[0]).toMatchObject({ method: "GET", path: "/me/year-report" });
    expect(el.querySelector("[data-title]")?.textContent).toContain("Night Owl");
    expect(text()).toContain("120 times");
    expect(text()).toContain("03:30");
    const top = [...el.querySelectorAll("[data-top] li")].map((li) => li.textContent ?? "");
    expect(top[0]).toContain("Moon Inn");
    expect(top[1]).toContain("A private card");
    expect(top[2]).toContain("An adult card");
    expect(el.querySelector("[data-poster]")).not.toBeNull();
    expect(el.querySelector("[data-newcomer]")).toBeNull();
  });

  it("作者看到自己發布的卡與被聊的輪數", async () => {
    reply = () => json({ report: report({ author: { published: 2, turns: 4321 } }) });
    await mount();
    expect(el.querySelector("[data-author]")?.textContent).toContain("4,321");
  });

  it("「數字算到」寫資料截止的 04:00，不是頁面開放的 08:00", async () => {
    await mount();
    expect(text()).toContain("12/31");
    expect(text()).toContain("04:00");
    expect(text()).not.toContain("08:00");
  });

  it("徽章與作者的數字是到現在的累計，跟「數字算到」那一行分開寫", async () => {
    reply = () => json({ report: report({ author: { published: 2, turns: 4321 } }) });
    for (const lang of ["zh-Hant", "zh-Hans", "en", "ja", "ko"]) {
      await applyLocale(lang);
      await mount();
      const so = { "zh-Hant": "累計", "zh-Hans": "累计", en: "so far", ja: "これまで", ko: "지금까지" }[lang]!;
      expect(el.querySelector('[data-stat="badges"] dt')?.textContent).toContain(so);
      for (const dt of el.querySelectorAll("[data-author] dt")) expect(dt.textContent).toContain(so);
      // 這一年的數字（回覆、卡片）不寫累計
      expect(el.querySelector('[data-stat="replies"] dt')?.textContent).not.toContain(so);
      app?.unmount(); el.remove();
    }
    app = null;
  });

  it("有身分但拿不到令牌：寫重新登入，不一直轉圈", async () => {
    session.token = null;
    await mount();
    expect(text()).toContain(i18n.global.t("yearReport.denied"));
    expect(text()).not.toContain(i18n.global.t("state.loading"));
  });

  it("沒有對話的帳號看到新手版，不出海報", async () => {
    reply = () => json({ report: report({ turns: 0, cards: 0, topCards: [], firstChatDay: null, latestChatAt: null, checkinDays: 0, longestCheckinStreak: 0, badges: 0 }) });
    await mount();
    expect(el.querySelector("[data-newcomer]")).not.toBeNull();
    expect(el.querySelector("[data-title]")?.textContent).toContain("Newcomer");
    expect(el.querySelector("[data-poster]")).toBeNull();
    expect(el.querySelector("[data-top]")).toBeNull();
  });

  it("窗外 404：開放前寫開放日期，結束後寫結束日期", async () => {
    reply = () => json({ error: "not_open" }, 404);
    at("2026-12-30T12:00:00+08:00");
    await mount();
    expect(el.querySelector("[data-opens]")?.textContent).toContain("12/31");
    expect(el.querySelector("[data-opens]")?.textContent).toContain("08:00");
    app?.unmount(); el.remove();
    at("2027-02-02T12:00:00+08:00");
    await mount();
    expect(el.querySelector("[data-closed]")?.textContent).toContain("1/31");
    expect(router.currentRoute.value.path).toBe("/2026");
  });

  it("活動沒開或沒有預覽資格（404）回首頁", async () => {
    reply = () => json({ error: "not_found" }, 404);
    await mount();
    expect(router.currentRoute.value.path).toBe("/");
  });

  it("Harbor 還沒好：寫還在準備，不是錯誤", async () => {
    reply = () => json({ report: null, unavailable: true });
    await mount();
    expect(el.querySelector('[data-not-ready][role="status"]')).not.toBeNull();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    // 有重試：按一下再讀一次，好了就直接顯示
    reply = () => json({ report: report() });
    (el.querySelector("[data-not-ready] button") as HTMLButtonElement).click();
    await flush();
    expect(el.querySelector("[data-not-ready]")).toBeNull();
    expect(el.querySelector("[data-title]")).not.toBeNull();
  });

  it("海報畫不出來：寫重試、記一筆失敗，不帶任何內容", async () => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof original;
    try {
      await mount();
      el.querySelector<HTMLButtonElement>("[data-poster] button")!.click();
      await flush();
      expect(el.querySelector("[data-poster-failed]")).not.toBeNull();
      const report = calls.find((c) => c.path === "/me/year-report/poster");
      expect(report).toMatchObject({ method: "POST", body: JSON.stringify({ ok: false }) });
    } finally {
      HTMLCanvasElement.prototype.getContext = original;
    }
  });
});
