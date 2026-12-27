/**
 * 2026 年報：故事頁照原型的順序、沒有資料的那一頁不出；翻頁、暫停、自動往下、減少動態不自動翻、分頁在背景時暫停；
 * 稱號與占比照 Worker 回的（規則只在 Harbor）；海報資料不帶私人卡名與封面、不放成人卡、不帶任何 ID；窗外寫開放或結束的日期；
 * 沒有對話的帳號看到新朋友那一頁；Harbor 還沒好是「還在準備」，不是錯誤頁；活動沒開（404）回首頁；
 * 海報畫不出來時寫重試並記一筆失敗。首頁入口只在年報窗內、開關開著時出現。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n, applyLocale } from "../src/lib/i18n";
import { setOwned, setXmasMode } from "../src/lib/appearance";
import { busiest, clockHands, daysTogether, drawPoster, latestClock, localHours, posterData, replyPace, shareLabel, storySlides, titleFacts, topPercent, yearReportEntryOn, yearReportSeen, type YearReport, type YearRhythm } from "../src/lib/year-report";
import { YEAR_TITLES } from "../../shared/year-titles";
import YearReportPage from "../src/pages/YearReportPage.vue";

const session = vi.hoisted(() => ({ me: { accountNumId: 7 } as { accountNumId: number } | null, token: "test" as string | null }));
vi.mock("../src/lib/session", () => ({
  useSession: () => ({ get me() { return session.me; }, displayName: "Member", avatarUrl: "", profile: { handle: "member" }, accessToken: async () => (session.me ? session.token : null) }),
}));

// 照舊畫海報，只是記下交給畫布的字
vi.mock("../src/lib/year-report", async (original) => {
  const real = await original<typeof import("../src/lib/year-report")>();
  return { ...real, drawPoster: vi.fn(real.drawPoster) };
});

const report = (over: Partial<YearReport> = {}): YearReport => ({
  firstChatDay: "2026-09-20", turns: 120, cards: 4, latestChatAt: "2026-11-02T03:30:00+08:00", checkinDays: 30, longestCheckinStreak: 9, badges: 6, author: null,
  badgeShow: [], rarestHolders: null, rhythm: null,
  topCards: [
    { name: "Moon Inn", turns: 70, private: false, adult: false, cover: "https://assets.test/moon.webp" },
    { name: null, turns: 20, private: true, adult: false, cover: null },
    { name: "Velvet Night", turns: 10, private: false, adult: true, cover: "https://assets.test/velvet.webp" },
  ],
  title: "night_owl", titleShare: 0.12, cutoff: "2026-12-31T04:00:00+08:00",
  ...over,
});

const rhythm = (over: Partial<YearRhythm> = {}): YearRhythm => ({
  hours: Array.from({ length: 24 }, (_, h) => (h === 22 ? 60 : h === 12 ? 30 : h === 1 ? 30 : 0)), weekdays: [10, 10, 10, 10, 40, 20, 20],
  activeDays: 12, lastChatDay: "2026-12-20", busiestDay: "2026-11-03", busiestDayTurns: 40, longestChatStreak: 5, chatStreakFrom: "2026-11-01",
  conversations: 9, longestChat: { name: "Moon Inn", turns: 33, private: false, adult: false, cover: null }, cardsOver10: 2, cardsBrief: 1, turnsAbove: 0.92, ...over,
});

describe("故事頁的頁序", () => {
  it("照原型的順序；沒有資料的那一頁不出", () => {
    expect(storySlides(report())).toEqual(["cover", "firstDay", "replies", "cards", "top", "latest", "checkin", "badges", "title", "summary"]);
    expect(storySlides(report({ author: { published: 2, turns: 30 } }))).toContain("author");
    expect(storySlides(report({ author: { published: 1, turns: 0 } }))).not.toContain("author");
    expect(storySlides(report({ checkinDays: 0, longestCheckinStreak: 0, badges: 0, topCards: [], latestChatAt: null }))).toEqual(["cover", "firstDay", "replies", "cards", "title", "summary"]);
  });
  it("一起過的天數算到數字截止那天（不含）；平均每天幾次，不到一天一次改成每幾天一次", () => {
    expect(daysTogether("2026-09-17")).toBe(105);
    expect(daysTogether("2026-12-30")).toBe(1);
    expect(daysTogether(null)).toBe(0);
    expect(replyPace(213, 105)).toEqual({ perDay: 2 });
    expect(replyPace(30, 105)).toEqual({ everyDays: 4 });
    expect(replyPace(0, 105)).toBeNull();
  });
  it("稱號占比：10% 以下留一位小數，不到 0.1% 寫 <0.1%，25% 以下算稀有；不知道就是 null", () => {
    expect(shareLabel(0.12, "en")).toEqual({ text: "12%", rare: true });
    expect(shareLabel(0.6, "en")).toEqual({ text: "60%", rare: false });
    expect(shareLabel(0.004, "en")?.text).toBe("0.4%");
    expect(shareLabel(0.046, "en")?.text).toBe("4.6%");
    expect(shareLabel(0.0004, "en")?.text).toBe("<0.1%");
    expect(shareLabel(null, "en")).toBeNull();
  });
  it("有節奏資料才出「24 小時」那一頁，排在最後一次之後", () => {
    expect(storySlides(report({ rhythm: rhythm() }))).toEqual(["cover", "firstDay", "replies", "cards", "top", "latest", "rhythm", "checkin", "badges", "title", "summary"]);
  });
  it("稱號理由的數字從這份年報來", () => {
    const r = report({ rhythm: rhythm() });
    expect(titleFacts({ ...r, title: "marathon" })).toEqual({ n: 33 });
    expect(titleFacts({ ...r, title: "binge" })).toEqual({ n: 40, date: "2026-11-03" });
    expect(titleFacts({ ...r, title: "devoted" })).toMatchObject({ pct: 70 / 120, card: { name: "Moon Inn" } });
    expect(titleFacts({ ...r, title: "night_owl" }).pct).toBeCloseTo(30 / 120);
    expect(titleFacts({ ...r, title: "weekend" }).pct).toBeCloseTo(40 / 120);
    expect(titleFacts({ ...r, title: "returner" })).toEqual({ n: 91 });
    expect(titleFacts({ ...r, title: "restarter" })).toEqual({ n: 9, cards: 4 });
    expect(titleFacts({ ...r, title: "slot_22" })).toEqual({});
  });
  it("24 小時：日文、韓文往後挪一小時；最多的那一格；全站前幾 %（不到前一半不寫）", () => {
    const h = Array.from({ length: 24 }, (_, i) => (i === 23 ? 5 : i === 3 ? 2 : 0));
    expect(localHours(h, 1)[0]).toBe(5);
    expect(localHours(h, 1)[4]).toBe(2);
    expect(busiest(h)).toBe(23);
    expect(busiest(new Array(24).fill(0))).toBe(-1);
    expect(topPercent(0.92)).toBe(8);
    expect(topPercent(0.999)).toBe(1);
    expect(topPercent(0.4)).toBeNull();
    expect(topPercent(null)).toBeNull();
  });
  it("時鐘：時針照時刻，分針多轉四圈停在分鐘", () => {
    expect(clockHands("02:41")).toEqual({ hour: (2 + 41 / 60) * 30, minute: 1440 + 246 });
    expect(clockHands("14:00").hour).toBe(60);
  });
});

describe("海報資料", () => {
  it("私人卡只寫一張私人卡、沒有封面；成人卡不上海報；不帶任何 ID", () => {
    const data = posterData(report(), "AB12CD");
    expect(data.top).toEqual([{ name: "Moon Inn", turns: 70, cover: "https://assets.test/moon.webp" }, { name: null, turns: 20, cover: null }]);
    const text = JSON.stringify(data);
    expect(text).not.toContain("Velvet Night");
    expect(text).not.toContain("velvet");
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
    expect(posterData(report({ topCards: [{ name: null, turns: 3, private: false, adult: true, cover: null }] }), null).top).toEqual([]);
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
  it("Harbor 預覽名單：年報開放前就有入口；開放後回到一般規則", () => {
    setXmasMode("preview");
    at("2026-12-20T12:00:00+08:00");
    setOwned([], true, false);
    expect(yearReportEntryOn()).toBe(false);
    setOwned([], true, true);
    expect(yearReportEntryOn()).toBe(true);
    at("2026-12-31T08:00:00+08:00");
    setOwned([], false, true);
    expect(yearReportEntryOn()).toBe(false);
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
/** 目前這一頁（離場動畫還在的那一頁不算） */
const current = () => [...el.querySelectorAll<HTMLElement>("[data-slide]")].pop()?.dataset.slide;
const key = async (k: string) => { window.dispatchEvent(new KeyboardEvent("keydown", { key: k })); await nextTick(); await nextTick(); };
async function goTo(slide: string) {
  for (let i = 0; i < 12 && current() !== slide; i++) await key("ArrowRight");
  expect(current()).toBe(slide);
}
const reduceMotion = (on: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: on && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));

describe("年報頁", () => {
  beforeEach(async () => {
    await applyLocale("en");
    vi.stubGlobal("fetch", fakeFetch);
    reduceMotion(false);
    calls.length = 0;
    session.me = { accountNumId: 7 };
    session.token = "test";
    reply = () => json({ report: report() });
    setXmasMode("on");
    at("2027-01-02T12:00:00+08:00");
  });
  afterEach(() => { app?.unmount(); app = null; el?.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("從封面開始，一頁一頁往下：數字、最常聊的卡（私人卡與成人卡不寫卡名）、稱號與占比、總結卡", async () => {
    reply = () => json({ report: report({ topCards: [...report().topCards.slice(0, 2), { name: null, turns: 10, private: false, adult: true, cover: null }] }) });
    await mount();
    expect(calls[0]).toMatchObject({ method: "GET", path: "/me/year-report" });
    expect(current()).toBe("cover");
    expect(el.querySelector("[aria-live]")?.textContent).toContain("Page 1 of 10");
    await goTo("replies");
    expect(el.querySelector('[data-stat="replies"]')?.textContent).toContain("120");
    await goTo("top");
    const top = [...el.querySelectorAll("[data-top] li")].map((li) => li.textContent ?? "");
    expect(top[0]).toContain("Moon Inn");
    expect(top[1]).toContain("A private card");
    expect(top[2]).toContain("An adult card");
    expect(el.querySelector("[data-top] img")?.getAttribute("src")).toContain("moon.webp");
    await goTo("latest");
    expect(text()).toContain("03:30");
    await goTo("title");
    expect(el.querySelector("[data-title]")?.textContent).toContain("Night Owl");
    expect(el.querySelector("[data-share]")?.textContent).toContain("Only 12%");
    await goTo("summary");
    expect(el.querySelector("[data-poster]")).not.toBeNull();
    await key("ArrowLeft");
    expect(current()).toBe("title");
  });

  it("V2：卡的分布、你的 24 小時、真正拿到的徽章、稱號的理由用自己的數字、占比放大", async () => {
    const badgeShow = [
      { key: "player_turns_10000", name: "Dream Weaver", icon: "lantern", rarity: "legendary" },
      { key: "invite_10", name: "Guide", icon: "invite-2", rarity: "rare" },
      { key: "rank_all_day_1", name: "", icon: "award", rarity: "epic" },
    ];
    reply = () => json({ report: report({ rhythm: rhythm(), badges: 12, badgeShow, rarestHolders: 2, title: "slot_22", titleShare: 0.046 }) });
    await mount();
    await goTo("cards");
    expect(el.querySelector("[data-cards-line]")?.textContent).toBe("2 of them got 10+ replies, and 1 only a hello.");
    await goTo("rhythm");
    const r = el.querySelector("[data-rhythm]")!;
    expect(r.textContent).toContain("22:00");
    expect(r.querySelectorAll(".yr__hist i")).toHaveLength(24);
    expect(r.querySelector(".yr__hist i.pk")).toBe(r.querySelectorAll(".yr__hist i")[22]);
    expect([...r.querySelectorAll("[data-fact]")].map((f) => (f as HTMLElement).dataset.fact)).toEqual(["busiest", "longest", "streak", "rank"]);
    expect(r.querySelector('[data-fact="longest"]')?.textContent).toContain("33 turns");
    expect(r.querySelector('[data-fact="longest"]')?.textContent).toContain("Moon Inn");
    expect(r.querySelector('[data-fact="streak"]')?.textContent).toContain("11/1 to 11/5");
    expect(r.querySelector('[data-fact="rank"]')?.textContent).toContain("Top 8%");
    expect(r.textContent).toContain("Friday was your favorite day");
    await goTo("badges");
    const b = el.querySelector("[data-badges]")!;
    const names = [...b.querySelectorAll(".yr__m b")].map((x) => x.textContent ?? "");
    expect(names.slice(0, 2)).toEqual(["Dream Weaver", "Guide"]);
    // 榜單徽章的名稱照徽章牆，由榜別、期別、名次組出來
    expect(names[2]).toMatch(/\S/);
    expect(b.querySelector(".yr__m--epic svg, .yr__m--epic [class*=rank]")).not.toBeNull();
    expect(b.querySelector(".yr__m--legendary .yr__md-art")?.getAttribute("style")).toContain("/badges/icons/lantern.webp");
    expect(b.querySelector(".yr__more")?.textContent).toContain("9 more");
    expect(b.textContent).toContain("the rarest is “Dream Weaver”");
    expect(b.textContent).toContain("Only 2 members have it.");
    await goTo("title");
    expect(el.querySelector("[data-why]")?.textContent).toBe("You came by most often between 10 PM and midnight (UTC+8).");
    expect(el.querySelector("[data-title]")?.textContent).toContain("One of 29 titles");
    expect(el.querySelector("[data-share-pct]")?.textContent).toBe("4.6%");
    expect(el.querySelector("[data-share]")?.textContent).toBe("Only 4.6% of members who chatted got “Bedtime Story Collector”");
  });

  it("日文、韓文的 24 小時用當地時間（比台北快一小時）", async () => {
    await applyLocale("ja");
    reply = () => json({ report: report({ rhythm: rhythm() }) });
    await mount();
    await goTo("rhythm");
    expect(el.querySelector("[data-rhythm] .yr__h")?.textContent).toContain("23 時");
    expect(el.querySelectorAll("[data-rhythm] .yr__hist i")[23].classList.contains("pk")).toBe(true);
  });

  it("沒有資料的頁不出：沒簽到、沒徽章、沒有作者數字就直接跳過", async () => {
    reply = () => json({ report: report({ checkinDays: 0, longestCheckinStreak: 0, badges: 0, author: null }) });
    await mount();
    await goTo("latest");
    await key("ArrowRight");
    expect(current()).toBe("title");
  });

  it("作者看到自己的卡被聊的輪數", async () => {
    reply = () => json({ report: report({ author: { published: 2, turns: 4321 } }) });
    await mount();
    await goTo("author");
    expect(el.querySelector("[data-author]")?.textContent).toContain("4,321");
  });

  it("占比還不知道：寫不帶數字的那一句", async () => {
    reply = () => json({ report: report({ titleShare: null }) });
    await mount();
    await goTo("title");
    expect(el.querySelector("[data-share]")?.textContent).toBe(i18n.global.t("yearReport.story.title.shareUnknown"));
  });

  it("自動往下翻；空白鍵暫停；分頁切到背景時也暫停", async () => {
    await mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    vi.setSystemTime(new Date("2027-01-02T12:00:00+08:00"));
    await key("ArrowRight");
    expect(current()).toBe("firstDay");
    vi.advanceTimersByTime(6600);
    await nextTick();
    expect(current()).toBe("replies");
    await key(" ");
    vi.advanceTimersByTime(20_000);
    await nextTick();
    expect(current()).toBe("replies");
    await key(" ");
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
    await nextTick();
    vi.advanceTimersByTime(20_000);
    await nextTick();
    expect(current()).toBe("replies");
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
    await nextTick();
    vi.advanceTimersByTime(6600);
    await nextTick();
    expect(current()).toBe("cards");
  });

  it("減少動態：不自動往下翻，也不下雪", async () => {
    reduceMotion(true);
    await mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await key("ArrowRight");
    vi.advanceTimersByTime(30_000);
    await nextTick();
    expect(current()).toBe("firstDay");
    expect(el.querySelector(".yr__snow")).toBeNull();
  });

  it("點左邊回上一頁、點右邊下一頁；按鈕有名字", async () => {
    await mount();
    const zones = () => [...el.querySelectorAll<HTMLButtonElement>(".yr__zones button")];
    await key("ArrowRight");
    expect(zones().map((b) => b.getAttribute("aria-label"))).toEqual(["Previous", "Next"]);
    zones()[1].click();
    await flush();
    expect(current()).toBe("replies");
    zones()[0].click();
    await flush();
    expect(current()).toBe("firstDay");
    zones()[0].click();
    await flush();
    expect(current()).toBe("cover");
  });

  it("封面整頁都是下一頁：翻頁區只有一顆、沒有按不動的「上一頁」蓋住左下角那顆「點一下，拆開它」", async () => {
    await mount();
    const zones = [...el.querySelectorAll<HTMLButtonElement>(".yr__zones button")];
    expect(zones.map((b) => [b.getAttribute("aria-label"), b.disabled])).toEqual([["Next", false]]);
    zones[0].click();
    await flush();
    expect(current()).toBe("firstDay");
  });

  it("封面按久一點再放開也會翻頁（封面不自動往下，沒有「按住暫停」）；故事裡按住仍然只是暫停", async () => {
    await mount();
    const press = async () => {
      const next = [...el.querySelectorAll<HTMLButtonElement>(".yr__zones button")].pop()!;
      next.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 260));
      window.dispatchEvent(new Event("pointerup"));
      next.click();
      await flush();
    };
    await press();
    expect(current()).toBe("firstDay");
    await press();
    expect(current()).toBe("firstDay");
  });

  it.each(["Enter", " "])("封面按鍵盤 %j 也拆得開，而且不會順便暫停", async (k) => {
    await mount();
    await key(k);
    expect(current()).toBe("firstDay");
    expect(el.querySelector(".yr--paused")).toBeNull();
  });

  it("「數字算到」寫資料截止的 04:00，不是頁面開放的 08:00", async () => {
    await mount();
    expect(text()).toContain("12/31");
    expect(text()).toContain("04:00");
    expect(text()).not.toContain("08:00");
  });

  it("預覽：「數字算到」寫 Harbor 回的截止（當天 04:00），不是 12/31", async () => {
    reply = () => json({ report: report({ cutoff: "2026-12-21T04:00:00+08:00" }) });
    await mount();
    expect(text()).toContain("12/21");
    expect(text()).not.toContain("12/31");
  });

  it("總結卡：徽章寫到現在的累計，跟這一年的數字分開寫；成人卡不上總結卡", async () => {
    reply = () => json({ report: report({ topCards: [report().topCards[2], report().topCards[0]] }) });
    for (const lang of ["zh-Hant", "zh-Hans", "en", "ja", "ko"]) {
      await applyLocale(lang);
      await mount();
      await goTo("summary");
      const so = { "zh-Hant": "累計", "zh-Hans": "累计", en: "so far", ja: "これまで", ko: "지금까지" }[lang]!;
      expect(el.querySelector('[data-summary] [data-stat="badges"] dt')?.textContent).toContain(so);
      expect(el.querySelector('[data-summary] [data-stat="replies"] dt')?.textContent).not.toContain(so);
      expect(el.querySelector("[data-summary]")?.textContent).not.toContain("Velvet Night");
      expect(el.querySelector("[data-summary]")?.textContent).toContain("Moon Inn");
      app?.unmount(); el.remove();
    }
    app = null;
  });

  it("總結卡：其他幾張都是私人卡時合成一句幾張私人卡，不重複寫同一個名字", async () => {
    const priv = { name: null, private: true, adult: false, cover: null };
    reply = () => json({ report: report({ topCards: [{ ...priv, turns: 70 }, { ...priv, turns: 20 }, { ...priv, turns: 5 }] }) });
    await mount();
    await goTo("summary");
    const sheet = el.querySelector("[data-summary]")?.textContent ?? "";
    const one = i18n.global.t("yearReport.card.private");
    expect(sheet).not.toContain(`${one} · ${one}`);
    expect(sheet).toContain(i18n.global.t("yearReport.card.privateMore", { n: 2 }, 2));
  });

  it("讀到年報才算看過（「我的」頁那張卡與蘇綺的提醒跟著收起）；讀不到不算", async () => {
    localStorage.clear();
    session.token = null;
    await mount();
    expect(yearReportSeen()).toBe(false);
    app?.unmount(); el.remove();
    session.token = "test";
    await mount();
    expect(yearReportSeen()).toBe(true);
  });

  it("有身分但拿不到令牌：寫重新登入，不一直轉圈", async () => {
    session.token = null;
    await mount();
    expect(text()).toContain(i18n.global.t("yearReport.denied"));
    expect(text()).not.toContain(i18n.global.t("state.loading"));
  });

  it("沒有對話的帳號看到新朋友那一頁，不進故事、不出海報", async () => {
    reply = () => json({ report: report({ turns: 0, cards: 0, topCards: [], firstChatDay: null, latestChatAt: null, checkinDays: 0, longestCheckinStreak: 0, badges: 0, title: "newcomer" }) });
    await mount();
    expect(el.querySelector("[data-newcomer]")).not.toBeNull();
    expect(el.querySelector("[data-title]")?.textContent).toContain("Newcomer");
    expect(el.querySelector("[data-poster]")).toBeNull();
    expect(el.querySelector(".yr__zones")).toBeNull();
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

  it("Harbor 還沒好：寫還在準備，不是錯誤；按重試好了就從封面開始", async () => {
    reply = () => json({ report: null, unavailable: true });
    await mount();
    expect(el.querySelector('[data-not-ready][role="status"]')).not.toBeNull();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    reply = () => json({ report: report() });
    (el.querySelector("[data-retry]") as HTMLButtonElement).click();
    await flush();
    expect(el.querySelector("[data-not-ready]")).toBeNull();
    expect(current()).toBe("cover");
  });

  it("海報畫不出來：寫重試、記一筆失敗，不帶任何內容", async () => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof original;
    try {
      await mount();
      await goTo("summary");
      el.querySelectorAll<HTMLButtonElement>("[data-poster] button")[1].click();
      await flush();
      expect(el.querySelector("[data-poster-failed]")).not.toBeNull();
      const report = calls.find((c) => c.path === "/me/year-report/poster");
      expect(report).toMatchObject({ method: "POST", body: JSON.stringify({ ok: false }) });
    } finally {
      HTMLCanvasElement.prototype.getContext = original;
    }
  });

  it.each(["devoted", "first_love"] as const)("稱號理由帶卡名（%s）：成人卡名只有本人在頁面上看得到，不上海報", async (title) => {
    const adult = { name: "Velvet Night", turns: 90, private: false, adult: true, cover: null };
    reply = () => json({ report: report({ title, topCards: [adult] }) });
    vi.mocked(drawPoster).mockClear();
    await mount();
    await goTo("title");
    expect([...el.querySelectorAll("[data-why]")].pop()?.textContent).toContain("Velvet Night");
    await goTo("summary");
    el.querySelectorAll<HTMLButtonElement>("[data-poster] button")[1].click();
    await flush();
    const copy = vi.mocked(drawPoster).mock.calls[0][0];
    expect(copy.why).toContain("An adult card");
    expect(JSON.stringify(copy)).not.toContain("Velvet Night");
  });

  it.each(["devoted", "first_love"] as const)("打開年報後卡片轉成私人（%s）：存海報前重讀一次，海報五語都不寫舊卡名與舊封面", async (title) => {
    for (const lang of ["zh-Hant", "zh-Hans", "en", "ja", "ko"]) {
      await applyLocale(lang);
      reply = () => json({ report: report({ title, topCards: [report().topCards[0]] }) });
      vi.mocked(drawPoster).mockClear();
      await mount();
      await goTo("summary");
      reply = () => json({ report: report({ title, topCards: [{ name: null, turns: 70, private: true, adult: false, cover: null }] }) });
      el.querySelectorAll<HTMLButtonElement>("[data-poster] button")[1].click();
      await flush();
      const copy = vi.mocked(drawPoster).mock.calls[0][0];
      expect(copy.why).toContain(i18n.global.t("yearReport.card.private"));
      expect(JSON.stringify(copy)).not.toMatch(/Moon Inn|moon\.webp/);
      expect(current()).toBe("summary");
      app?.unmount(); el.remove();
    }
    app = null;
  });

  it("存海報前讀不到最新的年報：不拿舊卡名去畫，寫重試", async () => {
    vi.mocked(drawPoster).mockClear();
    await mount();
    await goTo("summary");
    reply = () => json({ report: null, unavailable: true });
    el.querySelectorAll<HTMLButtonElement>("[data-poster] button")[1].click();
    await flush();
    expect(drawPoster).not.toHaveBeenCalled();
    expect(el.querySelector("[data-poster-failed]")).not.toBeNull();
  });

  it("不管拿到哪個稱號，成人卡與私人卡的名字都不上海報", async () => {
    const hidden = [{ name: "Velvet Night", turns: 90, private: false, adult: true, cover: "https://assets.test/velvet.webp" }, { name: null, turns: 9, private: true, adult: false, cover: null }];
    for (const title of YEAR_TITLES.filter((x) => x !== "newcomer")) {
      reply = () => json({ report: report({ title, topCards: hidden, rhythm: rhythm({ longestChat: hidden[0] }) }) });
      vi.mocked(drawPoster).mockClear();
      await mount();
      await goTo("summary");
      el.querySelectorAll<HTMLButtonElement>("[data-poster] button")[1].click();
      await flush();
      expect(JSON.stringify(vi.mocked(drawPoster).mock.calls[0][0]), title).not.toMatch(/Velvet Night|velvet\.webp/);
      app?.unmount(); el.remove();
    }
    app = null;
  });

  it("封面寫統計期間：9/17 起，到數字截止那天；五語照各自的日期寫法", async () => {
    const want = { "zh-Hant": "統計期間：9月17日至12月31日", "zh-Hans": "统计期间：9月17日至12月31日", en: "September 17 to December 31", ja: "9月17日〜12月31日", ko: "9월 17일~12월 31일" };
    for (const [lang, line] of Object.entries(want)) {
      await applyLocale(lang);
      await mount();
      expect(el.querySelector("[data-period]")?.textContent).toContain(line);
      app?.unmount(); el.remove();
    }
    await applyLocale("en");
    reply = () => json({ report: report({ cutoff: "2026-12-21T04:00:00+08:00" }) });
    await mount();
    expect(el.querySelector("[data-period]")?.textContent).toContain("September 17 to December 21");
  });

  it("稱號理由帶卡名：公開的一般卡照樣寫在海報上", async () => {
    reply = () => json({ report: report({ title: "devoted" }) });
    vi.mocked(drawPoster).mockClear();
    await mount();
    await goTo("summary");
    el.querySelectorAll<HTMLButtonElement>("[data-poster] button")[1].click();
    await flush();
    expect(vi.mocked(drawPoster).mock.calls[0][0].why).toContain("Moon Inn");
  });
});
