import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { createPinia, setActivePinia } from "pinia";
import { i18n, loadLocale } from "../src/lib/i18n";
import type { UpdateItem } from "../../shared/updates";
import {
  acknowledge, emptyState, initialState, keysForPath, localDay, mergeState, returningBrowser, spotlightKeys, stripDecision,
  STRIP_COOLDOWN, STRIP_WINDOW, useUpdates,
} from "../src/lib/updates";
import UpdateStrip from "../src/components/UpdateStrip.vue";
import DownloadBanner from "../src/components/DownloadBanner.vue";
import { installPrompt } from "../src/lib/pwa";
import NewMark from "../src/components/NewMark.vue";
import UpdatesPage from "../src/pages/UpdatesPage.vue";

// The locale path helper imports the router, but this suite doesn't need the board's banner assets.
vi.mock("../src/pages/BoardPage.vue", () => ({ default: { template: "<div />" } }));

const HOUR = 3_600_000, DAY = 86_400_000;
const NOW = new Date(2026, 9, 5, 21, 0, 0).getTime();
const item = (id: string, over: Partial<UpdateItem> = {}): UpdateItem => ({
  id, tier: "feature", audience: "everyone", liveAt: NOW - HOUR, announcedAt: NOW - HOUR, title: `標題 ${id}`, body: null, try: "/me/notifications", spotlight: [], ...over,
});

describe("第一次見到讀者", () => {
  it("新訪客從現在開始算；回訪的人往回看兩週", () => {
    expect(initialState(NOW, false).seenThrough).toBe(NOW);
    expect(initialState(NOW, true).seenThrough).toBe(NOW - STRIP_WINDOW);
  });
  it("以前某一天來過、或自己做過選擇才算回訪；第一次打開時本站自己寫的鍵不算", () => {
    const store = (entries: Record<string, string>) => ({ getItem: (k: string) => entries[k] ?? null });
    const today = "2026-10-05";
    expect(returningBrowser(store({}), today)).toBe(false);
    expect(returningBrowser(store({ "hearthroom.provider": "arkolink", "hearthroom.pwa.days": '["2026-10-05"]', "hearthroom.updates": "{}" }), today)).toBe(false);
    expect(returningBrowser(store({ "hearthroom.pwa.days": '["2026-10-03","2026-10-05"]' }), today)).toBe(true);
    expect(returningBrowser(store({ "hearthroom.mode": "dark" }), today)).toBe(true);
    expect(returningBrowser(store({ "hearthroom.pwa.days": "broken" }), today)).toBe(false);
    expect(returningBrowser(null, today)).toBe(false);
  });
});

describe("首頁提示列", () => {
  const seen = emptyState(NOW - DAY);

  it("有沒看過的新功能才出現：重點優先，再來是最新的；數字算上其他沒看過的，包括修正", () => {
    const d = stripDecision([item("a", { announcedAt: NOW - 2 * HOUR }), item("hl", { tier: "highlight", announcedAt: NOW - 3 * HOUR }), item("fix", { tier: "fix" }), item("old", { announcedAt: NOW - 2 * DAY })], seen, NOW, false);
    expect(d.show).toBe(true);
    if (!d.show) return;
    expect(d.top.id).toBe("hl");
    expect(d.more).toBe(2);
    expect(d.state).toMatchObject({ stripDays: 1, stripDay: localDay(NOW) });
  });

  it("只有修正、或全部看過時不出現", () => {
    expect(stripDecision([item("fix", { tier: "fix" })], seen, NOW, false).show).toBe(false);
    expect(stripDecision([item("a")], emptyState(NOW), NOW, false).show).toBe(false);
  });

  it("寫卡的更新只算給登入的人；兩週前的不算", () => {
    expect(stripDecision([item("a", { audience: "authors" })], seen, NOW, false).show).toBe(false);
    expect(stripDecision([item("a", { audience: "authors" })], seen, NOW, true).show).toBe(true);
    expect(stripDecision([item("a", { announcedAt: NOW - 15 * DAY })], emptyState(0), NOW, false).show).toBe(false);
  });

  it("關掉之後 20 小時內，新上線的也先不出現", () => {
    const closed = acknowledge(seen, NOW - HOUR, true);
    const later = [item("b", { announcedAt: NOW - 30 * 60_000 })];
    expect(stripDecision(later, closed, NOW, false).show).toBe(false);
    expect(stripDecision(later, closed, NOW - HOUR + STRIP_COOLDOWN + 1, false).show).toBe(true);
  });

  it("同一天出現幾次都只算一天；第四天沒理會就自己收起來並推進游標", () => {
    let state = emptyState(NOW - 5 * DAY);
    const items = [item("a", { announcedAt: NOW - 4 * DAY })];
    for (let day = 0; day < 3; day++) {
      const at = NOW - 3 * DAY + day * DAY;
      const first = stripDecision(items, state, at, false);
      expect(first.show).toBe(true);
      state = first.state;
      expect(stripDecision(items, state, at + HOUR, false).state.stripDays).toBe(day + 1);
    }
    const fourth = stripDecision(items, state, NOW, false);
    expect(fourth.show).toBe(false);
    expect(fourth.state.seenThrough).toBe(NOW);
    expect(fourth.state.stripDays).toBe(0);
  });
});

describe("「新」標記", () => {
  it("上線兩週內、沒用過的入口，取最新的三個，而且只算畫面上有掛的", () => {
    const items = [
      item("a", { spotlight: ["header.bell"], announcedAt: NOW - 5 * HOUR }),
      item("b", { spotlight: ["menu.updates", "mine.agent"], announcedAt: NOW - 4 * HOUR }),
      item("c", { spotlight: ["menu.resources"], announcedAt: NOW - 3 * HOUR }),
      item("d", { spotlight: ["header.search"], announcedAt: NOW - 15 * DAY }),
    ];
    const all = ["header.bell", "menu.updates", "mine.agent", "menu.resources", "header.search"];
    expect(spotlightKeys(items, emptyState(0), NOW, false, all)).toEqual(["menu.resources", "menu.updates", "mine.agent"]);
    expect(spotlightKeys(items, { ...emptyState(0), spotlights: ["menu.resources"] }, NOW, false, all)).toEqual(["menu.updates", "mine.agent", "header.bell"]);
    expect(spotlightKeys(items, emptyState(0), NOW, false, ["header.bell"])).toEqual(["header.bell"]);
  });
  it("去過說明的「去試試」那一頁，就算用過它的入口；首頁不算", () => {
    const items = [item("a", { try: "/me/notifications#push", spotlight: ["notifications.push"] }), item("b", { try: "/", spotlight: ["header.search"] })];
    expect(keysForPath(items, "/en/me/notifications")).toEqual(["notifications.push"]);
    expect(keysForPath(items, "/")).toEqual([]);
  });
});

it("兩台裝置的狀態合併：時間取較晚，用過的入口取聯集", () => {
  const a = { seenThrough: 5, stripClosedAt: 1, stripDays: 2, stripDay: "2026-10-04", spotlights: ["x"] };
  const b = { seenThrough: 3, stripClosedAt: 4, stripDays: 0, stripDay: "2026-10-05", spotlights: ["y", "x"] };
  expect(mergeState(a, b)).toEqual({ seenThrough: 5, stripClosedAt: 4, stripDays: 2, stripDay: "2026-10-05", spotlights: ["x", "y"] });
});

// ---- 元件 ----------------------------------------------------------------------

let app: App | undefined;
let el: HTMLElement | undefined;
const fetches: string[] = [];
function respond(items: UpdateItem[], stats = { features: 3, fixes: 2, days: 30 }) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    fetches.push(url);
    return new Response(JSON.stringify({ items, stats }), { headers: { "Content-Type": "application/json" } });
  }));
}
beforeEach(() => { setActivePinia(createPinia()); fetches.length = 0; localStorage.clear(); i18n.global.locale.value = "zh-Hant" as never; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => { app?.unmount(); el?.remove(); app = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

async function mount(component: object, path = "/") {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div/>" } }] });
  await router.push(path); await router.isReady();
  el = document.createElement("div"); document.body.append(el);
  const pinia = createPinia(); setActivePinia(pinia);
  app = createApp(component).use(pinia).use(router).use(i18n);
  app.mount(el);
  for (let i = 0; i < 5; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); }
  return { root: el, router };
}
const returning = () => localStorage.setItem("hearthroom.pwa.days", JSON.stringify(["2026-10-01"]));

describe("提示列元件", () => {
  it("回訪的人看到最重要的那一則與剩下幾項；按關閉就收起來並記住", async () => {
    returning();
    respond([item("hl", { tier: "highlight", title: "通知鈴鐺會告訴你誰回覆了你。" }), item("a"), item("fix", { tier: "fix" })]);
    const { root } = await mount(UpdateStrip);
    const strip = root.querySelector(".update-strip");
    expect(strip).not.toBeNull();
    expect(root.querySelector(".update-strip__title")!.textContent).toBe("通知鈴鐺會告訴你誰回覆了你。");
    expect(root.querySelector(".update-strip__title")!.getAttribute("href")).toBe("/me/notifications");
    expect(root.querySelector(".update-strip__long")!.textContent).toBe("還有 2 項更新");
    expect(root.querySelector(".update-strip__short")!.textContent).toBe("還有 2 項");
    expect(fetches[0]).toContain("/v1/updates?lang=zh-Hant&view=summary");
    root.querySelector<HTMLButtonElement>(".update-strip__close")!.click();
    await nextTick();
    expect(root.querySelector(".update-strip")).toBeNull();
    const saved = JSON.parse(localStorage.getItem("hearthroom.updates")!);
    expect(saved.stripClosedAt).toBeGreaterThan(0);
    expect(saved.seenThrough).toBeGreaterThan(0);
  });

  it("第一次來的人不出現，即使加到主畫面提示已經記下今天（UTC 日期）", async () => {
    localStorage.setItem("hearthroom.pwa.days", JSON.stringify([new Date().toISOString().slice(0, 10)]));
    localStorage.setItem("hearthroom.provider", "arkolink");
    respond([item("hl", { tier: "highlight" })]);
    const { root } = await mount(UpdateStrip);
    expect(root.querySelector(".update-strip")).toBeNull();
  });

  it("Android 下載氣泡會出現時讓位", async ({ onTestFinished }) => {
    returning();
    const supported = installPrompt.nativeSupported;
    installPrompt.nativeSupported = false;
    onTestFinished(() => { installPrompt.nativeSupported = supported; });
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14; wv) Version/4.0 Chrome/133 Mobile Safari/537.36");
    respond([item("hl", { tier: "highlight" })]);
    const { root } = await mount(UpdateStrip);
    expect(root.querySelector(".update-strip")).toBeNull();
  });
  it.each(["八秒後自動收起", "按關閉"] as const)("下載氣泡%s，提示列就回來；重回首頁時氣泡照舊再判斷一次", async (how) => {
    returning();
    const supported = installPrompt.nativeSupported;
    installPrompt.nativeSupported = false;
    onTestFinished(() => { installPrompt.nativeSupported = supported; vi.useRealTimers(); });
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14; wv) Version/4.0 Chrome/133 Mobile Safari/537.36");
    respond([item("hl", { tier: "highlight" })]);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOW, shouldAdvanceTime: true });
    const Home = { components: { DownloadBanner, UpdateStrip }, template: "<DownloadBanner /><UpdateStrip />" };
    const { root } = await mount(Home);
    expect(root.querySelector(".download-banner")).not.toBeNull();
    expect(root.querySelector(".update-strip")).toBeNull();
    if (how === "按關閉") { root.querySelector<HTMLButtonElement>(".download-banner__close")!.click(); await nextTick(); }
    else await vi.advanceTimersByTimeAsync(8000);
    expect(root.querySelector(".download-banner")).toBeNull();
    expect(root.querySelector(".update-strip")).not.toBeNull();
    app!.unmount(); el!.remove();
    const again = (await mount(Home)).root;
    expect(again.querySelector(".download-banner") !== null).toBe(how !== "按關閉");
    expect(again.querySelector(".update-strip") !== null).toBe(how === "按關閉");
  });
  it("Android 支援 PWA 時不必替下載氣泡讓位", async () => {
    returning();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/133 Mobile Safari/537.36");
    respond([item("hl", { tier: "highlight" })]);
    const { root } = await mount(UpdateStrip);
    expect(root.querySelector(".update-strip")).not.toBeNull();
  });
});

describe("「新」標記元件", () => {
  it("掛在入口上，點了入口就收起來", async () => {
    returning();
    respond([item("a", { spotlight: ["header.bell"] })]);
    const Host = { components: { NewMark }, template: '<button class="host">鈴鐺<NewMark k="header.bell" dot /></button>' };
    const { root } = await mount(Host);
    useUpdates();
    await useUpdates().load("zh-Hant");
    await nextTick();
    const mark = root.querySelector<HTMLElement>(".new-mark")!;
    expect(mark.style.display).not.toBe("none");
    root.querySelector<HTMLButtonElement>(".host")!.click();
    await nextTick();
    expect(mark.style.display).toBe("none");
    expect(JSON.parse(localStorage.getItem("hearthroom.updates")!).spotlights).toEqual(["header.bell"]);
  });
});

describe("更新頁", () => {
  it.each([
    ["en", 1, 1, "1 new feature and 1 fix went live in the last 30 days."],
    ["en", 1, 2, "1 new feature and 2 fixes went live in the last 30 days."],
    ["en", 2, 1, "2 new features and 1 fix went live in the last 30 days."],
    ["en", 0, 0, "0 new features and 0 fixes went live in the last 30 days."],
    ["en", 2, 3, "2 new features and 3 fixes went live in the last 30 days."],
    ["zh-Hant", 1, 1, "過去 30 天上線了 1 項新功能，修正了 1 個問題。"],
    ["zh-Hans", 1, 1, "过去 30 天上线了 1 项新功能，修复了 1 个问题。"],
    ["ja", 1, 1, "この 30 日間で 1 件の新機能と 1 件の修正を公開しました。"],
    ["ko", 1, 1, "지난 30일 동안 새 기능 1개와 수정 1개가 반영되었습니다."],
  ] as const)("formats %s stats independently (features=%i, fixes=%i)", async (lang, features, fixes, expected) => {
    await loadLocale(lang);
    i18n.global.locale.value = lang as never;
    respond([], { features, fixes, days: 30 });
    const { root } = await mount(UpdatesPage, "/updates");
    expect(root.querySelector(".updates__lead")!.textContent).toBe(expected);
  });

  it("依日期分組、重點排前面、修正收合；打開這頁就算全部看過", async () => {
    returning();
    respond([
      item("a", { title: "一般更新。", body: "說明。", announcedAt: NOW - HOUR }),
      item("hl", { tier: "highlight", title: "重點更新。", announcedAt: NOW - 2 * HOUR }),
      item("fix1", { tier: "fix", try: null, title: "修好一件事。", announcedAt: NOW - 3 * HOUR }),
      item("older", { title: "前幾天的。", announcedAt: NOW - 3 * DAY, try: "/search" }),
    ]);
    const { root } = await mount(UpdatesPage, "/updates?from=discord");
    expect(fetches.some((u) => u.includes("view=full"))).toBe(true);
    expect(root.querySelector(".updates__lead")!.textContent).toBe("過去 30 天上線了 3 項新功能，修正了 2 個問題。");
    const days = [...root.querySelectorAll(".updates__day")];
    expect(days).toHaveLength(2);
    expect([...days[0]!.querySelectorAll(".updates__title")].map((h) => h.textContent)).toEqual(["重點更新。", "一般更新。"]);
    expect(days[0]!.querySelector(".updates__fixes-toggle")!.textContent).toContain("修正了 1 個問題");
    expect(days[0]!.querySelector(".updates__fix-list")).toBeNull();
    days[0]!.querySelector<HTMLButtonElement>(".updates__fixes-toggle")!.click();
    await nextTick();
    expect(days[0]!.querySelector(".updates__fix-list")!.textContent).toContain("修好一件事。");
    expect(root.querySelector("#older .updates__try")!.getAttribute("href")).toBe("/search");
    expect(root.querySelectorAll(".updates__dot").length).toBeGreaterThan(0);
    expect(JSON.parse(localStorage.getItem("hearthroom.updates")!).seenThrough).toBeGreaterThan(NOW - DAY);
  });

  it.each([
    ["Cards no longer add space for side buttons.", "New imports keep their layout."],
    ["양옆 여백 문제를 수정했어요.", "새로 가져오는 카드에 적용돼요."],
  ])("separates a fix title from its optional body: %s", async (title, body) => {
    respond([item("fix-spacing", { tier: "fix", try: null, title, body })]);
    const { root } = await mount(UpdatesPage, "/updates");
    root.querySelector<HTMLButtonElement>(".updates__fixes-toggle")!.click();
    await nextTick();
    expect(root.querySelector("#fix-spacing")!.textContent!.trim()).toBe(`${title} ${body}`);
  });

  it.each([
    ["2026-11-19-wallet-service-link", "2026-11-19-wallet-link"],
    ["2026-11-19-wallet-service-link", "2026-11-19-wallet-service-link"],
    ["2026-11-19-wallet-link", "2026-11-19-wallet-service-link"],
  ])("scrolls a wallet link %s when the feed supplies %s", async (anchor, itemId) => {
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    try {
      respond([item(itemId, { title: "Arkolink wallet" })]);
      const { root } = await mount(UpdatesPage, `/updates#${anchor}`);
      expect(root.querySelector(`[id="${itemId}"]`)?.textContent).toContain("Arkolink wallet");
      expect(scroll.mock.contexts).toContain(root.querySelector(`[id="${itemId}"]`));
    } finally {
      scroll.mockRestore();
    }
  });

  it("讀不到時說清楚，並給重新載入", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    const { root } = await mount(UpdatesPage, "/updates");
    expect(root.querySelector(".notice--error")!.textContent).toContain("更新紀錄暫時讀不到。");
    expect(root.querySelector(".notice--error button")!.textContent).toBe("重新載入");
  });
});

it("伺服器回了別的形狀時不提示，也不丟例外", async () => {
  returning();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ cards: [] }), { headers: { "Content-Type": "application/json" } })));
  const { root } = await mount(UpdateStrip);
  expect(root.querySelector(".update-strip")).toBeNull();
  expect(useUpdates().items).toEqual([]);
});
