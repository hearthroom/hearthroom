/**
 * 賽事頁（/events）：橫幅在上、篩選居中、卡片在下。篩選全寫在網址裡，網址跟畫面隨時一致；
 * 不認得的值退回預設，晚到的舊回應不蓋掉新的選擇。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";

const mocks = vi.hoisted(() => ({ fetchEvents: vi.fn(), fetchEventCards: vi.fn(), myEvents: vi.fn() }));
vi.mock("../src/lib/session", async () => {
  const { reactive } = await import("vue");
  const s = reactive({ ready: true, restoreError: false, me: { accountNumId: 1 }, profile: { showNsfw: false, ageVerified: false, adultConsent: false }, accessToken: async () => "tok" });
  return { useSession: () => s };
});
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "campaign", setSurface: () => {} }));
vi.mock("../src/lib/card-events", async (original) => ({ ...(await original<object>()), ...mocks }));

import { applyLocale, i18n, pageTitle } from "../src/lib/i18n";
import { monthDayTime } from "../src/lib/format";
import { useSession } from "../src/lib/session";
import { TAG_CATALOG, tagLabel } from "../../shared/tag-catalog";
import { setLoginViewer, setNsfwViewer } from "../src/lib/api";
import EventsPage from "../src/pages/EventsPage.vue";

const DAY = 86_400_000, NOW = Date.now();
const T = (key: string, named: Record<string, unknown> = {}, n?: number) => n === undefined ? i18n.global.t(key, named) : i18n.global.t(key, named, n);
const event = (id: string, o: Record<string, unknown> = {}) => ({
  id, kind: "contest", entryMode: "signup", phase: "ended", title: id, intro: "", bannerUrl: null, startsAt: null, signupUntil: null, contentUntil: null,
  groups: [], entered: 0, publicCards: 0, scoreDays: 28, rehearsal: false, ...o,
});
const groups = (...days: number[]) => days.map((d, i) => ({ no: i + 1, releaseAt: NOW + d * DAY }));
const xmas = event("xmas", { title: "聖誕活動", kind: "activity", entryMode: "window", phase: "running", publicCards: 30, entered: 30 });
const signup = event("cup-3", { title: "第三屆", phase: "signup", signupUntil: NOW + 6 * DAY, entered: 86, groups: groups(20, 27) });
const past = event("cup-2", { title: "第二屆", phase: "ended", publicCards: 2, entered: 2, groups: groups(-60, -53) });
const oldest = event("cup-1", { title: "第一屆", phase: "ended", publicCards: 2, entered: 2, groups: groups(-160, -153) });
const card = (id: number, name = `卡${id}`) => ({
  id: String(id), roleId: `r${id}`, num: id, zone: "zh", name, summary: "", names: { zh: name, en: "", ja: "", ko: "" }, summaries: { zh: "", en: "", ja: "", ko: "" },
  avatarUrl: null, backgroundUrl: null, slug: null, tags: [], author: { handle: null, accountNumId: 7, name: "月光", avatar: "" },
  talkNum: 0, followNum: 0, trending: 0, registeredAt: 0, syncedAt: 0, provider: "arkolink", rating: null,
});
const cards = (ids: number[], o: Record<string, unknown> = {}) => ({ items: ids.map((id) => ({ card: card(id), group: null, rank: null })), total: ids.length, tags: ["school", "story"], ranked: false, ...o });
const ranked = (ids: number[]) => cards([], { items: ids.map((id, i) => ({ card: card(id), group: null, rank: i + 1 })), total: ids.length, ranked: true });

let app: App | null = null, el: HTMLElement, router: Router;
const session = useSession() as unknown as { profile: { showNsfw: boolean; ageVerified: boolean; adultConsent: boolean } };
/** 伺服器的屆次列表：now 是它算階段的時刻，nextAt 是下一次會變的時刻 */
const list = (items: unknown[], current: string | null, o: { now?: number; nextAt?: number | null } = {}) => ({ items, current, now: NOW, nextAt: null, ...o });
beforeEach(async () => {
  await applyLocale("zh-Hant");
  vi.stubGlobal("fetch", async () => new Response("{}")); // 頁面周邊的小請求不要真的連出去
  session.profile = { showNsfw: false, ageVerified: false, adultConsent: false };
  mocks.fetchEvents.mockReset().mockResolvedValue(list([signup, past, oldest, xmas], "cup-2"));
  mocks.myEvents.mockReset().mockResolvedValue([]); // 自己的參賽卡在 event-entry.test.ts
  mocks.fetchEventCards.mockReset().mockImplementation(async (id: string) => cards(id === "xmas" ? [901] : [201, 202]));
});
afterEach(() => { app?.unmount(); app = null; el?.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

async function mount(path: string, spy?: (router: Router) => void) {
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:locale(en)?/events", component: EventsPage }, { path: "/:rest(.*)*", component: { template: "<div />" } }] });
  await router.push(path);
  spy?.(router);
  el = document.createElement("div"); document.body.append(el);
  app = createApp({ template: "<RouterView />" }).use(createPinia()).use(router).use(i18n);
  app.mount(el);
  await settled();
}
const settled = async () => { for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const row = (name: string) => el.querySelector<HTMLElement>(`[data-filter="${name}"]`);
const chips = (name: string) => [...(row(name)?.querySelectorAll<HTMLButtonElement>(name === "edition" ? "[data-edition]" : "button") ?? [])];
const labels = (name: string) => chips(name).map((b) => b.textContent!.trim());
const on = (name: string) => chips(name).filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent!.trim());
const pick = async (name: string, label: string) => { chips(name).find((b) => b.textContent!.trim() === label)!.click(); await settled(); };
const shown = () => [...el.querySelectorAll(".card__name")].map((h) => h.textContent!.trim());
const query = () => router.currentRoute.value.query;
const banner = () => el.querySelector<HTMLElement>("[data-event-banner]")!;
const lastAsk = () => mocks.fetchEventCards.mock.calls.at(-1)!;

const check = (id: string) => el.querySelector<HTMLInputElement>(`[data-edition-check="${id}"]`)!;
const click = async (selector: string) => { el.querySelector<HTMLButtonElement>(selector)!.click(); await settled(); };
describe("filters", () => {
  it("starts with all live editions and returns to All from both types", async () => {
    await mount("/events");
    expect(labels("edition")).toEqual(["第三屆", "聖誕活動"]);
    expect(lastAsk()[0]).toBe("cup-3,xmas");
    expect(row("group")).toBeNull();
    for (const [type, title] of [["contest", "第三屆"], ["activity", "聖誕活動"]] as const) {
      await pick("type", T("events.type." + type));
      expect(labels("edition")).toEqual([title]);
      expect(query()).toEqual({ type });
      await pick("type", T("events.all"));
      expect(query()).toEqual({});
      expect(lastAsk()[0]).toBe("cup-3,xmas");
    }
  });

  it("checks past editions, switches from combined to single and removes directly", async () => {
    await mount("/events");
    await click("[data-edition-toggle]");
    const ids = [...el.querySelectorAll<HTMLInputElement>("[data-edition-check]")].map(c => [c.dataset.editionCheck, c.checked]);
    expect(ids).toEqual([["cup-3", true], ["xmas", true], ["cup-2", false], ["cup-1", false]]);
    check("cup-1").click(); await settled();
    expect(lastAsk()[0]).toBe("cup-3,cup-1,xmas");
    await click("[data-edition-toggle]");
    await pick("edition", "第一屆");
    expect(lastAsk()[0]).toBe("cup-1");
    expect(row("group")).not.toBeNull();
    await click("[data-combined]");
    expect(lastAsk()[0]).toBe("cup-3,cup-1,xmas");
    expect(row("group")).toBeNull();
    await click('[data-remove-edition="cup-1"]');
    expect(check("cup-1").checked).toBe(false);
    expect(lastAsk()[0]).toBe("cup-3,xmas");
    await click('[data-remove-edition="cup-3"]');
    await click('[data-remove-edition="xmas"]');
    expect(labels("edition")).toEqual([]);
    expect(shown()).toEqual([]);
    expect(el.textContent).toContain(T("events.editions.choose"));
    await router.push("/events"); await settled();
    expect(labels("edition")).toEqual(["第三屆","聖誕活動"]);
  });

  it("keeps a chosen edition that still fits the new type, and drops one that does not", async () => {
    await mount("/events?edition=cup-1&group=2&tag=school");
    await pick("type", T("events.type.contest"));
    expect([on("edition"), query()]).toEqual([["第一屆"], { type: "contest", edition: "cup-1" }]);
    await pick("type", T("events.type.activity"));
    expect(query()).toEqual({ type: "activity" });
  });

  it("ungrouped editions have no group filter", async () => {
    await mount("/events?edition=xmas");
    expect(row("group")).toBeNull();
    await pick("edition", "第三屆");
    expect(labels("group")).toEqual([T("events.all"), T("events.group", { n: 1 }), T("events.group", { n: 2 })]);
  });

  it("filters live in the URL and survive reload", async () => {
    await mount("/events");
    expect(query()).toEqual({});
    check("cup-1").click(); await settled();
    await pick("edition", "第一屆");
    await pick("sort", T("card.stat.follow"));
    await pick("group", T("events.group", { n: 2 }));
    await pick("tag", "校園");
    expect(query()).toEqual({ editions: "cup-3,xmas,cup-1", edition: "cup-1", sort: "favorites", group: "2", tag: "school" });
    expect(lastAsk()).toEqual(["cup-1", { sort: "favorites", group: 2, tag: "school" }]);
    const path = router.currentRoute.value.fullPath;
    app!.unmount(); el.remove(); mocks.fetchEventCards.mockClear();
    await mount(path);
    expect([on("edition"), on("sort"), on("group"), on("tag")]).toEqual([["第一屆"], [T("card.stat.follow")], [T("events.group", { n: 2 })], ["校園"]]);
    // 單看歷屆時，橫幅另讀前三名。
    expect(mocks.fetchEventCards.mock.calls).toEqual([["cup-1", { sort: "favorites", group: 2, tag: "school" }], ["cup-1", { sort: "rank" }]]);
    // 選回預設就從網址拿掉；換屆次會清掉組別與標籤
    await pick("tag", "校園");
    expect(query().tag).toBeUndefined();
    await pick("sort", T("card.stat.heat"));
    expect(query().sort).toBeUndefined();
    await click('[data-remove-edition="cup-1"]');
    expect(query()).toEqual({});
  });

  it("back and forward restore the earlier selection", async () => {
    await mount("/events");
    await pick("edition", "聖誕活動");
    expect(shown()).toEqual(["卡901"]);
    router.back(); await settled();
    expect([on("edition"), shown()]).toEqual([[], ["卡201", "卡202"]]);
    router.forward(); await settled();
    expect([on("edition"), shown()]).toEqual([["聖誕活動"], ["卡901"]]);
  });

  it.each([
    ["a tag outside the catalogue", "/events?type=zzz&edition=nope&sort=new&group=9&tag=沒有這個&utm_source=x"],
    // 目錄裡有、這一屆沒有：卡片回來才知道，仍然跟其他錯的值一起拿掉
    ["a tag this edition does not have", "/events?type=zzz&edition=nope&sort=rank&group=9&tag=wuxia&utm_source=x"],
    ["no tag", "/events?type=zzz&group=9&utm_source=x"],
  ])("unknown values fall back to the default in one replace: %s", async (_what, path) => {
    const spies: ReturnType<typeof vi.spyOn>[] = [];
    await mount(path, (r) => { spies.push(vi.spyOn(r, "replace"), vi.spyOn(r, "push")); });
    expect([on("type"), on("edition"), on("sort"), on("group"), on("tag")]).toEqual([[T("events.all")], [], [T("card.stat.heat")], [], [T("events.all")]]);
    expect(query()).toEqual({ utm_source: "x" });
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(shown()).toEqual(["卡201", "卡202"]);
    expect(spies.map((s) => s.mock.calls.length)).toEqual([1, 0]);
  });

  it("clicking what is already selected changes nothing", async () => {
    await mount("/events?type=contest&edition=cup-1&group=2&tag=school");
    const asked = mocks.fetchEventCards.mock.calls.length, before = router.currentRoute.value.fullPath;
    const push = vi.spyOn(router, "push");
    await pick("type", T("events.type.contest"));
    await pick("edition", "第一屆");
    await pick("group", T("events.group", { n: 2 }));
    expect([router.currentRoute.value.fullPath, push.mock.calls.length, mocks.fetchEventCards.mock.calls.length]).toEqual([before, 0, asked]);
  });

  it("tags are the board's categories, named in the page language", async () => {
    await mount("/events");
    const named = (l: string) => ["school", "story"].map((k) => tagLabel(TAG_CATALOG.find((e) => e.key === k)!, l));
    expect(labels("tag")).toEqual([T("events.all"), ...named("zh-Hant")]);
    await applyLocale("en"); await router.push("/en/events"); await settled();
    expect(labels("tag")).toEqual(["All", ...named("en")]);
    await pick("tag", "School");
    expect(query()).toEqual({ tag: "school" });
  });

  it("an adult category in the link is never shown or asked for without adult access", async () => {
    await mount("/events?tag=ntr");
    expect([labels("tag"), query(), lastAsk()[1].tag]).toEqual([[T("events.all"), "校園", "劇情"], {}, undefined]);
    expect(mocks.fetchEventCards).toHaveBeenCalledTimes(1);
  });

  it("the chosen tag stays removable when the cards cannot be read", async () => {
    mocks.fetchEventCards.mockImplementation(async (_id: string, q: { tag?: string }) => { if (q.tag) throw new Error("down"); return cards([201]); });
    await mount("/events?tag=school");
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    expect([on("tag"), query()]).toEqual([["校園"], { tag: "school" }]);
    await pick("tag", "校園");
    expect([query(), shown(), el.querySelector('[role="alert"]')]).toEqual([{}, ["卡201"], null]);
  });

  it("a very long edition name keeps its full text at hand", async () => {
    const long = "很長的屆次名稱".repeat(17);
    mocks.fetchEvents.mockResolvedValue(list([event("cup-9", { title: long, phase: "running" })], "cup-9"));
    await mount("/events");
    expect([chips("edition")[0]!.title, labels("edition")]).toEqual([long, [long]]);
  });

  it("a group without the chosen tag clears the tag only", async () => {
    mocks.fetchEventCards.mockImplementation(async (_id: string, q: { group?: number; tag?: string }) => q.group === 2
      ? cards(q.tag === "school" ? [] : [202], { tags: ["story"] }) : cards([201, 202]));
    await mount("/events?edition=cup-3&tag=school");
    await pick("group", T("events.group", { n: 2 }));
    expect([query(), labels("tag"), shown()]).toEqual([{ edition: "cup-3", group: "2" }, [T("events.all"), "劇情"], ["卡202"]]);
  });

  it("offers the final ranking only when there is one, and names it as the default", async () => {
    await mount("/events");
    expect(labels("sort")).toEqual([T("card.stat.heat"), T("card.stat.follow"), T("card.stat.talk")]);
    expect(on("sort")).toEqual([T("card.stat.heat")]);
    mocks.fetchEventCards.mockImplementation(async () => ranked([11, 12, 13, 14]));
    check("cup-1").click(); await settled();
    await pick("edition", "第一屆");
    expect(on("sort")).toEqual([T("events.sort.rank")]);
    expect(query()).toEqual({ editions: "cup-3,xmas,cup-1", edition: "cup-1" });
    await pick("sort", T("card.stat.heat"));
    expect([query().sort, on("sort")]).toEqual(["heat", [T("card.stat.heat")]]);
    // 名次是存檔的名次，不是這一頁的順序
    expect([...el.querySelectorAll(".card__rank")].map((m) => m.textContent)).toEqual(["1", "2", "3", "4"]);
  });

  it("leaves another page's query alone", async () => {
    await mount("/events?edition=cup-1");
    document.title = "搜尋"; // 網址變的同時這一頁就卸下，不會再整理篩選或改頁名
    await router.push("/search?sort=new&tag=x&type=y"); await settled();
    expect([query(), document.title]).toEqual([{ sort: "new", tag: "x", type: "y" }, "搜尋"]);
  });
});

describe("banner", () => {
  it("signup banner sits above the merged roster", async () => {
    await mount("/events");
    const text = banner().textContent!;
    expect(text).toContain("第三屆");
    expect(text).toContain(T("events.phase.signup"));
    expect(text).toContain(T("events.banner.signup", { n: "86", time: monthDayTime(signup.signupUntil as number) }, 86));
    expect([...banner().querySelectorAll("button, a")].map((b) => b.textContent!.trim())).toEqual([T("events.enter.open")]);
    expect(shown()).toEqual(["卡201", "卡202"]);
    expect(lastAsk()[0]).toBe("cup-3,xmas");
    expect(banner().compareDocumentPosition(row("type")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row("sort")!.compareDocumentPosition(el.querySelector(".card")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 選到橫幅那一屆時不必再說是哪一屆
    mocks.fetchEventCards.mockResolvedValue(cards([], { tags: [] }));
    await pick("edition", "第三屆");
    expect(el.querySelector("[data-showing]")).toBeNull();
  });

  it("an edition taking entries wins the banner over one that starts later", async () => {
    // 伺服器照開始時間由新到舊排：還沒開始的聖誕排在報名中的那一屆前面
    const later = { ...xmas, phase: "upcoming", startsAt: NOW + 2 * DAY, publicCards: 0, entered: 0 };
    mocks.fetchEvents.mockResolvedValue(list([later, signup, past], "xmas"));
    await mount("/events");
    expect(banner().textContent).toContain("第三屆");
    expect([...banner().querySelectorAll("button, a")].map((b) => b.textContent!.trim())).toEqual([T("events.enter.open")]);
  });

  it.each(["closed", "locked", "running"])("an edition already %s wins the banner over one that hasn't started", async (phase) => {
    // 報名截止之後，還沒開始的聖誕仍排在前面；已經在進行的那一屆要留在橫幅上
    const later = { ...xmas, phase: "upcoming", startsAt: NOW + 2 * DAY, publicCards: 0, entered: 0 };
    mocks.fetchEvents.mockResolvedValue(list([later, { ...signup, phase, groups: groups(phase === "running" ? -1 : 2, 9) }, past], "xmas"));
    await mount("/events");
    expect(banner().textContent).toContain("第三屆");
    expect(banner().textContent).not.toContain(T("events.phase.upcoming"));
  });

  it.each([
    ["before the start", { phase: "closed", entered: 104, groups: groups(2, 9, 16, 23) }, () => T("events.banner.closedGroups", { n: "104", groups: 4, time: monthDayTime(NOW + 2 * DAY) }, 104)],
    ["locked before the start", { phase: "locked", entered: 8, groups: groups(2) }, () => T("events.banner.closed", { n: "8", time: monthDayTime(NOW + 2 * DAY) }, 8)],
    ["before sign-up opens", { phase: "upcoming", startsAt: NOW + 10 * DAY, groups: groups(30, 37) }, () => T("events.banner.opensGroups", { time: monthDayTime(NOW + 10 * DAY), groups: 2, release: monthDayTime(NOW + 30 * DAY) })],
    ["before sign-up opens, one group", { phase: "upcoming", startsAt: NOW + 10 * DAY, groups: groups(30) }, () => T("events.banner.opens", { time: monthDayTime(NOW + 10 * DAY), release: monthDayTime(NOW + 30 * DAY) })],
    ["before an event without sign-up", { phase: "upcoming", kind: "activity", entryMode: "window", startsAt: NOW + 2 * DAY }, () => T("events.banner.starts", { time: monthDayTime(NOW + 2 * DAY) })],
    ["while groups are coming out", { phase: "running", publicCards: 52, groups: groups(-9, -2, 5, 12) }, () => T("events.banner.groupsOut", { groups: 4, out: 2, n: "52", next: 3, time: monthDayTime(NOW + 5 * DAY) }, 52)],
    ["once every group is out", { phase: "running", publicCards: 104, groups: groups(-9, -2) }, () => T("events.banner.groupsAllOut", { groups: 2, n: "104" }, 104)],
  ])("%s it says what is known, never names", async (_when, state, line) => {
    const live = event("cup-9", { title: "第九屆", ...state });
    mocks.fetchEvents.mockResolvedValue(list([live, past], "cup-2"));
    await mount("/events");
    expect(banner().textContent).toContain(line());
    expect(banner().querySelector("a, button")).toBeNull();
  });

  it("says when Christmas starts, above and in the empty list", async () => {
    const startsAt = Date.parse("2026-12-20T04:00:00+08:00");
    mocks.fetchEvents.mockResolvedValue(list([{ ...xmas, phase: "upcoming", startsAt, publicCards: 0, entered: 0 }], "xmas", { now: startsAt - DAY, nextAt: startsAt }));
    mocks.fetchEventCards.mockResolvedValue(cards([], { tags: [] }));
    await mount("/events");
    const line = T("events.banner.starts", { time: monthDayTime(startsAt) });
    expect(line).toMatch(/12.+(19|20)/);
    expect(banner().textContent).toContain(line);
    expect(el.querySelector(".empty")!.textContent).toContain(line);
  });

  it("counts the groups by the server's clock, not the browser's", async () => {
    // 這台裝置慢了三天：伺服器那邊第二組已經放出
    const server = NOW + 3 * DAY, live = event("cup-9", { phase: "running", publicCards: 52, groups: groups(-9, 2, 9) });
    mocks.fetchEvents.mockResolvedValue(list([live], "cup-9", { now: server }));
    await mount("/events");
    expect(banner().textContent).toContain(T("events.banner.groupsOut", { groups: 3, out: 2, n: "52", next: 3, time: monthDayTime(NOW + 9 * DAY) }, 52));
  });

  it("with nothing under way, an ended edition shows its top three", async () => {
    mocks.fetchEvents.mockResolvedValue(list([past, oldest], "cup-2"));
    mocks.fetchEventCards.mockResolvedValue(ranked([11, 12, 13, 14]));
    await mount("/events?sort=heat");
    expect(banner().textContent).toContain(T("events.phase.ended"));
    expect([...banner().querySelectorAll("a")].map((a) => [a.textContent!.trim(), a.getAttribute("href")])).toEqual([["卡11", "/cards/11"], ["卡12", "/cards/12"], ["卡13", "/cards/13"]]);
    expect([...banner().querySelectorAll(".medal")].map((m) => m.textContent!.trim())).toEqual(["1", "2", "3"]);
  });

  it("a trial edition says its cards are not published", async () => {
    const trial = event("cup-t", { title: "試辦", phase: "running", rehearsal: true, entered: 3, groups: groups(-2, 5) });
    mocks.fetchEvents.mockResolvedValue(list([trial], "cup-t"));
    mocks.fetchEventCards.mockResolvedValue(cards([], { tags: [] }));
    await mount("/events");
    expect(banner().textContent).toContain(T("events.trial"));
    expect(el.querySelector(".empty")!.textContent).toContain(T("events.trial"));
  });
});

describe("loading", () => {
  it("failure and empty states differ", async () => {
    mocks.fetchEvents.mockRejectedValueOnce(new Error("down"));
    await mount("/events");
    expect(el.querySelector('[role="alert"]')!.textContent).toContain(T("home.firstError"));
    expect(el.querySelector(".empty")).toBeNull();
    mocks.fetchEventCards.mockRejectedValueOnce(new Error("down"));
    el.querySelector<HTMLButtonElement>('[role="alert"] button')!.click(); await settled();
    // 屆次回來了、卡片沒有：篩選照樣能用，只有卡片那一塊要重試
    expect(labels("edition")).toHaveLength(2);
    expect(el.querySelectorAll('[role="alert"]')).toHaveLength(1);
    mocks.fetchEventCards.mockResolvedValue(cards([], { tags: [] }));
    el.querySelector<HTMLButtonElement>('[role="alert"] button')!.click(); await settled();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelector(".empty")!.textContent).toContain(T("events.empty.cards.title"));
  });

  it("a group that is not out yet says when it will be", async () => {
    const live = event("cup-9", { phase: "running", publicCards: 1, groups: groups(-2, 5) });
    mocks.fetchEvents.mockResolvedValue(list([live], "cup-9"));
    mocks.fetchEventCards.mockImplementation(async (_id: string, q: { group?: number }) => cards(q.group === 2 ? [] : [201], { tags: [] }));
    await mount("/events?group=2");
    expect(el.querySelector(".empty")!.textContent).toContain(T("events.release.group", { n: 2, time: monthDayTime(NOW + 5 * DAY) }));
  });

  it("no editions at all is its own empty state", async () => {
    mocks.fetchEvents.mockResolvedValue(list([], null));
    await mount("/events");
    expect(el.querySelector(".empty")!.textContent).toContain(T("events.empty.none.title"));
    expect(mocks.fetchEventCards).not.toHaveBeenCalled();
  });

  it("a late answer does not replace the newer filter", async () => {
    await mount("/events");
    const waiting: Record<string, (v: unknown) => void> = {};
    mocks.fetchEventCards.mockImplementation((_id: string, q: { tag?: string }) => new Promise((resolve) => { waiting[q.tag ?? ""] = resolve; }));
    await pick("tag", "校園");
    await pick("tag", "劇情");
    waiting["story"]!(cards([302])); await settled();
    expect(shown()).toEqual(["卡302"]);
    waiting["school"]!(cards([301])); await settled();
    expect([shown(), on("tag")]).toEqual([["卡302"], ["劇情"]]);
  });

  it("loads more by page size, and a late page never joins a newer list", async () => {
    const many = Array.from({ length: 23 }, (_, i) => 400 + i); // 一頁 24 張裡有一張剛下架
    mocks.fetchEventCards.mockResolvedValue(cards(many, { total: 30 }));
    await mount("/events");
    let finish: (v: unknown) => void = () => {};
    mocks.fetchEventCards.mockImplementation((_id: string, q: { offset?: number }) => q.offset ? new Promise((r) => { finish = r; }) : Promise.resolve(cards([501], { total: 30 })));
    const more = () => el.querySelector<HTMLButtonElement>("[data-more]")!;
    more().click(); await settled();
    expect(lastAsk()[1]).toMatchObject({ offset: 24 });
    expect(more().disabled).toBe(true);
    finish(cards([422, 600], { total: 30 })); await settled();
    expect(shown()).toHaveLength(24); // 422 已經在上一頁，不重複
    expect(el.querySelector("[data-more]")).toBeNull();

    await pick("sort", T("card.stat.talk"));
    expect(shown()).toEqual(["卡501"]);
    more().click(); await settled();
    const late = finish;
    await pick("sort", T("card.stat.follow"));
    late(cards([999], { total: 30 })); await settled();
    expect(shown()).toEqual(["卡501"]);
    expect(more().disabled).toBe(false);
  });

  it.each(["showNsfw", "ageVerified", "adultConsent"] as const)("clears the cards at once and reads again when %s changes", async (field) => {
    await mount("/events");
    expect([mocks.fetchEvents.mock.calls.length, mocks.fetchEventCards.mock.calls.length]).toEqual([1, 1]);
    mocks.fetchEventCards.mockReturnValue(new Promise(() => {}));
    mocks.fetchEvents.mockReturnValue(new Promise(() => {}));
    session.profile[field] = true; await settled();
    expect([mocks.fetchEvents.mock.calls.length, mocks.fetchEventCards.mock.calls.length]).toEqual([2, 2]);
    expect(shown()).toEqual([]);
  });

  describe("while the page stays open", () => {
    const visible = async (state: string) => { vi.spyOn(document, "visibilityState", "get").mockReturnValue(state as DocumentVisibilityState); document.dispatchEvent(new Event("visibilitychange")); await settled(); };
    const later = (phase: string, out: number) => list([event("cup-9", { title: "第九屆", phase, publicCards: out, groups: groups(1, 8) })], "cup-9", { now: NOW + DAY, nextAt: null });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    it("looks again when the tab comes back, and keeps what it had if that fails", async () => {
      mocks.fetchEvents.mockResolvedValue(list([event("cup-9", { phase: "locked", entered: 2, groups: groups(1, 8) })], "cup-9"));
      await mount("/events");
      expect(banner().textContent).toContain(T("events.phase.closed"));
      mocks.fetchEvents.mockRejectedValueOnce(new Error("down"));
      await visible("hidden"); expect(mocks.fetchEvents).toHaveBeenCalledTimes(1);
      await visible("visible"); expect(mocks.fetchEvents).toHaveBeenCalledTimes(2);
      expect([banner().textContent!.includes(T("events.phase.closed")), el.querySelector('[role="alert"]'), shown()]).toEqual([true, null, ["卡201", "卡202"]]);
      mocks.fetchEvents.mockResolvedValue(later("running", 1));
      mocks.fetchEventCards.mockResolvedValue(cards([777]));
      await visible("visible");
      expect(banner().textContent).toContain(T("events.phase.running"));
      expect(shown()).toEqual(["卡777"]); // 放出了一組：卡片也重讀
      const asked = mocks.fetchEventCards.mock.calls.length;
      await visible("visible");
      expect(mocks.fetchEventCards).toHaveBeenCalledTimes(asked); // 什麼都沒變：不動已經載到的卡
    });

    it("loads the roster when a running group finishes publication without a phase change", async () => {
      mocks.fetchEvents.mockResolvedValue(later("running", 0));
      mocks.fetchEventCards.mockResolvedValue(cards([]));
      await mount("/events");
      expect(shown()).toEqual([]);
      mocks.fetchEvents.mockResolvedValue(later("running", 2));
      mocks.fetchEventCards.mockResolvedValue(cards([715, 716]));
      await visible("visible");
      expect(shown()).toEqual(["卡715", "卡716"]);
    });

    it("looks again at the next boundary, with one timer that ends with the page", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const tick = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); for (let i = 0; i < 6; i++) await nextTick(); };
      mocks.fetchEvents.mockResolvedValue(list([event("cup-9", { phase: "locked", groups: groups(1, 8) })], "cup-9", { now: NOW, nextAt: NOW + 60_000 }));
      const mounting = mount("/events"); await tick(100); await mounting;
      mocks.fetchEvents.mockResolvedValue(later("running", 1));
      await tick(58_000); expect(mocks.fetchEvents).toHaveBeenCalledTimes(1);
      await tick(5_000); expect(mocks.fetchEvents).toHaveBeenCalledTimes(2);
      expect(banner().textContent).toContain(T("events.phase.running"));

      // 很遠的時刻不會因為 setTimeout 溢位而馬上、不停地觸發
      mocks.fetchEvents.mockResolvedValue(list([signup], "cup-3", { now: NOW, nextAt: NOW + 60 * DAY }));
      await visibleNow(tick);
      const asked = mocks.fetchEvents.mock.calls.length;
      await tick(DAY); expect(mocks.fetchEvents).toHaveBeenCalledTimes(asked);
      const before = vi.getTimerCount();
      app!.unmount(); app = null;
      expect(vi.getTimerCount()).toBeLessThan(before);
      await tick(90 * DAY); document.dispatchEvent(new Event("visibilitychange")); await tick(0);
      expect(mocks.fetchEvents).toHaveBeenCalledTimes(asked);
    });
    const visibleNow = async (tick: (ms: number) => Promise<void>) => { document.dispatchEvent(new Event("visibilitychange")); await tick(100); };
  });
});

describe("page identity and requests", () => {
  it("names the tab on every filter change and keeps the page out of search engines", async () => {
    await mount("/events");
    document.title = "x"; // 每次導航路由守衛都會先放回站名
    await pick("edition", "聖誕活動");
    expect(document.title).toBe(pageTitle(T("nav.events")));
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex");
    app!.unmount(); app = null;
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  });

  it("asks as the signed-in member, in the page language", async () => {
    const real = await vi.importActual<typeof import("../src/lib/card-events")>("../src/lib/card-events");
    const asked: [string, string | null][] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      asked.push([String(url).replace(/^.*\/v1/, ""), (init.headers as Record<string, string>).Authorization ?? null]);
      return new Response(JSON.stringify({ items: [], current: null, total: 0, tags: [], ranked: false }), { headers: { "content-type": "application/json" } });
    }));
    setNsfwViewer(null); setLoginViewer(async () => "member-token");
    await real.fetchEvents();
    await real.fetchEventCards("cup-1", { sort: "talks", group: 2, tag: "school", offset: 24 });
    setNsfwViewer(async () => "adult-token");
    await real.fetchEventCards("cup-1", {});
    setNsfwViewer(null); setLoginViewer(null);
    expect(asked).toEqual([
      ["/card-events?lang=zh-Hant", "Bearer member-token"],
      [`/card-events/cup-1/cards?${new URLSearchParams({ sort: "talks", group: "2", tag: "school", offset: "24", lang: "zh-Hant" })}`, "Bearer member-token"],
      ["/card-events/cup-1/cards?lang=zh-Hant&nsfw=1", "Bearer adult-token"],
    ]);
  });
});

describe("final ranking under review", () => {
  const settled2027 = event("xmas-2026", { title: "聖誕活動", kind: "activity", phase: "ended", publicCards: 3, entered: 3, groups: groups(-10) });
  it("holds the place of the final ranking until it is published, then swaps in the top three", async () => {
    let review: object | undefined = { expectedAt: Date.parse("2027-01-12T00:00:00+08:00") };
    mocks.fetchEvents.mockImplementation(async () => list([{ ...settled2027, ...(review ? { awardsReview: review } : {}) }], "xmas-2026"));
    mocks.fetchEventCards.mockImplementation(async () => (review ? cards([1, 2, 3]) : ranked([1, 2, 3])));
    await mount("/events?editions=xmas-2026");
    const box = banner().querySelector("[data-awards-review]")!;
    expect([...box.children].map((c) => c.textContent)).toEqual(["名次核對中", "預計 2027年1月12日 公布。"]);
    expect(box.getAttribute("role")).toBe("status");
    expect(box.querySelector("button, a")).toBeNull();
    expect(banner().querySelector(".ev-banner__top")).toBeNull();
    expect(labels("sort")).not.toContain(T("events.sort.rank"));
    review = undefined;
    document.dispatchEvent(new Event("visibilitychange")); await settled();
    expect(banner().querySelector("[data-awards-review]")).toBeNull();
    expect(banner().querySelectorAll(".ev-banner__top li")).toHaveLength(3);
    expect(on("sort")).toEqual([T("events.sort.rank")]);
  });

  it("tells the author which entry gets no reward, without calling it a re-entry ban", async () => {
    mocks.fetchEvents.mockResolvedValue(list([settled2027], "xmas-2026"));
    mocks.myEvents.mockResolvedValue([{ event: settled2027, limit: 3, entries: [{ roleId: "a", name: "甲", coverUrl: null, review: "approved", group: 1, enteredAt: 1, published: true, awardExcluded: true }] }]);
    await mount("/events?editions=xmas-2026");
    const mine = el.querySelector("[data-my-entry]")!;
    expect(mine.textContent).toContain(T("events.mine.excluded"));
    expect(mine.textContent).toContain(T("events.mine.excluded.hint"));
    expect(mine.textContent).not.toContain(T("events.mine.removed"));
    expect(mine.querySelector("button")).toBeNull();
  });
});
