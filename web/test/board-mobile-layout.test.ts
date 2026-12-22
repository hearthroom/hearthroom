/**
 * 首頁手機版面（owner 2026-10-02，來自成員意見）：
 *   - 「角色卡／關注動態」那顆分段控制拿掉，「關注」併到排序列：它是看另一個榜，不是換排法，
 *     選中時其他分頁全部不亮、榜單期間、類型列與張數不畫；
 *   - R18 開關搬到頁首（App.vue），榜單頁自己不再畫；
 *   - 類型列在窄螢幕收成一顆「類型」鈕，跟分級選單同一列；點開浮層列出全部分類（站方 2026-11-02，owner 2026-11-03）。
 *     選中的類型攤在鈕旁邊、點一下就拿掉（看得到自己開了什麼篩選、關得掉）；浮層 Esc 或點外面收，焦點回鈕。
 *     寬螢幕照舊全部攤開，沒有這顆鈕。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { TAG_CATALOG } from "../../shared/tag-catalog";
import BoardPage from "../src/pages/BoardPage.vue";
import * as api from "../src/lib/api";
import { useSession } from "../src/lib/session";

vi.mock("../src/lib/api", async (original) => ({ ...await original<typeof api>(),
  fetchBoard: vi.fn(async () => ({ items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "day" })),
}));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "board", setSurface: () => {} }));
vi.mock("moonstage/stage", () => ({}));
vi.mock("moonstage/stage.css", () => ({}));

let app: App | undefined;
let root: HTMLElement;
let router: Router;
/** 窄螢幕與否：元件問的是 matchMedia，這裡直接答 */
let narrow = true;
const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };

async function mount(path: string, hiddenTags: string[] = []) {
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: BoardPage }, { path: "/:pathMatch(.*)*", component: { template: "<div />" } }] });
  await router.push(path); await router.isReady();
  root = document.createElement("div"); document.body.appendChild(root);
  const pinia = createPinia(); setActivePinia(pinia);
  if (hiddenTags.length) useSession().profile = { handle: "abcdefgh", memberSince: 0, reviewer: false, identities: [], showNsfw: false, ageVerified: false, adultConsent: false, hiddenTags } as never;
  app = createApp({ template: "<router-view />" }).use(pinia).use(i18n).use(router);
  app.mount(root); await settle();
}
const buttons = () => [...root.querySelectorAll<HTMLButtonElement>("button")];
const button = (label: string) => buttons().find((x) => x.textContent?.trim() === label);
const sortButtons = () => [...root.querySelectorAll<HTMLButtonElement>(".sorts__item")];
const periods = () => [...root.querySelectorAll<HTMLButtonElement>(".sorts__periods button")];
const selectedPeriod = () => periods().find(b => b.getAttribute("aria-pressed") === "true")?.textContent?.trim();
const modeButton = () => sortButtons().find((b) => b.textContent?.trim() === i18n.global.t("board.mode.following"));
const tagsNav = () => root.querySelector<HTMLElement>(".discovery-tags");

beforeEach(() => {
  vi.mocked(api.fetchBoard).mockImplementation(async () => ({ items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "day" }));
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: narrow && /max-width/.test(query), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }));
  narrow = true;
});
afterEach(() => { app?.unmount(); root?.remove(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("首頁：榜單與排序列", () => {
  const TABS = ["board", "hot", "new", "following", "updated", "random"];
  const label = (s: string) => i18n.global.t(s === "board" ? "nav.board" : s === "following" ? "board.mode.following" : `board.sort.${s}`);
  it("六個主分頁，預設選中榜單並在下方展開日、週、月榜", async () => {
    await mount("/");
    expect(sortButtons().map((b) => b.textContent?.trim())).toEqual(TABS.map(label));
    expect(root.querySelector(".sorts__mode")).toBeNull();
    expect(modeButton()?.getAttribute("aria-pressed")).toBe("false");
    expect(sortButtons()[0].getAttribute("aria-expanded")).toBe("true");
    expect(sortButtons()[0].getAttribute("aria-pressed")).toBe("true");
    expect(periods().map(b => b.textContent?.trim())).toEqual(["day", "week", "month"].map(label));
    expect(selectedPeriod()).toBe(label("day"));
    expect(root.querySelector(".r18")).toBeNull();
  });

  it.each([
    ["/", "day"],
    ["/?sort=day&offset=24&cursor=old", "day"],
    ["/?sort=week&tag=roleplay", "week"],
    ["/?sort=month&rating=PG15", "month"],
  ])("已在榜單時再點主分頁，保留原頁與選中的期間（%s）", async (path, period) => {
    await mount(path);
    const push = vi.spyOn(router, "push");
    sortButtons()[0].click(); await settle();
    expect(push).not.toHaveBeenCalled();
    expect(router.currentRoute.value.fullPath).toBe(path);
    expect(selectedPeriod()).toBe(label(period));
  });

  it("從最熱點榜單進日榜，切換期間保留篩選、清掉分頁，切到最熱收起", async () => {
    await mount("/?sort=hot&tag=roleplay&rating=PG15&offset=24&cursor=old");
    expect(periods()).toHaveLength(0);
    expect(sortButtons()[0].getAttribute("aria-expanded")).toBe("false");
    for (const [tab, sort] of [["board", "day"], ["week", "week"], ["month", "month"]]) {
      button(label(tab))!.click(); await settle();
      expect(router.currentRoute.value.query).toEqual({ sort, tag: "roleplay", rating: "PG15" });
      expect(sortButtons()[0].getAttribute("aria-pressed")).toBe("true");
      expect(selectedPeriod()).toBe(label(sort));
    }
    button(label("hot"))!.click(); await settle();
    expect(periods()).toHaveLength(0);
    expect(button(label("hot"))?.getAttribute("aria-pressed")).toBe("true");
  });

  it("寬螢幕直達月榜與瀏覽器返回都會展開對應期間", async () => {
    narrow = false;
    await mount("/?sort=month");
    expect(selectedPeriod()).toBe(label("month"));
    button(label("new"))!.click(); await settle();
    expect(periods()).toHaveLength(0);
    router.back(); await settle();
    expect(selectedPeriod()).toBe(label("month"));
  });

  it.each(["favorites", "score"])("拿掉的分頁（?sort=%s）舊網址退回日榜", async (old) => {
    await mount(`/?sort=${old}`);
    expect(sortButtons().filter((b) => b.classList.contains("sorts__item--on")).map((b) => b.textContent?.trim())).toEqual([label("board")]);
    expect(selectedPeriod()).toBe(label("day"));
    expect(vi.mocked(api.fetchBoard)).toHaveBeenCalled();
    expect(vi.mocked(api.fetchBoard)).not.toHaveBeenCalledWith(expect.objectContaining({ sort: old }));
  });

  it("點「關注」進關注動態：網址只剩 mode=following，其他分頁全部不亮，類型列與張數不畫", async () => {
    await mount("/?sort=hot&tag=roleplay&rating=PG15");
    modeButton()!.click(); await settle();
    expect(router.currentRoute.value.query).toEqual({ mode: "following" });
    expect(modeButton()?.getAttribute("aria-pressed")).toBe("true");
    expect(sortButtons().filter((b) => b !== modeButton()).every((b) => !b.classList.contains("sorts__item--on") && b.getAttribute("aria-pressed") === "false")).toBe(true);
    expect(tagsNav()).toBeNull();
    expect(root.querySelector(".feed")).not.toBeNull();
    expect(periods()).toHaveLength(0);
    button(label("board"))!.click(); await settle();
    expect(router.currentRoute.value.query).toEqual({ sort: "day" });
    expect(selectedPeriod()).toBe(label("day"));
    button(label("updated"))!.click(); await settle();
    expect(periods()).toHaveLength(0);
    expect(router.currentRoute.value.query).toEqual({ sort: "updated" });
    expect(tagsNav()).not.toBeNull();
  });

  it("成就榜搬到獨立頁面：舊網址 ?mode=achievements 帶著榜別與期間轉到 /achievements，榜單頁沒有成就分頁", async () => {
    await mount("/?mode=achievements&board=author&period=all");
    expect(router.currentRoute.value.path).toBe("/achievements");
    expect(router.currentRoute.value.query).toEqual({ board: "author", period: "all" });
  });
});

describe("首頁窄螢幕：類型收成一顆鈕＋浮層", () => {
  const opener = () => root.querySelector<HTMLButtonElement>(".discovery-tags__button");
  const panel = () => root.querySelector<HTMLElement>(".discovery-tags__panel");
  const picked = () => [...root.querySelectorAll<HTMLButtonElement>(".discovery-tags__picked")];
  // 這一組照開了成人內容的人來畫（首屏榜單是成人版），四組都在；沒開的人另見最後一條
  beforeEach(() => {
    vi.mocked(api.fetchBoard).mockImplementation(async () => ({ items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "day", adult: true }) as never);
  });

  it("沒開成人內容：浮層裡沒有偏好組與蘿莉、正太、扶她；網址帶著成人類型也不顯示成已選", async () => {
    vi.mocked(api.fetchBoard).mockImplementation(async () => ({ items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "day" }));
    await mount("/?tag=hypnosis");
    expect(picked()).toHaveLength(0);
    expect(opener()?.classList.contains("is-on")).toBe(false);
    opener()!.click(); await settle();
    expect([...panel()!.querySelectorAll("[data-group]")].map((x) => x.getAttribute("data-group"))).toEqual(["play", "setting", "character"]);
    for (const label of ["催眠", "蘿莉", "正太", "扶她"]) expect(button(label)).toBeUndefined();
    expect(panel()!.querySelector(".discovery-tags__clear")).toBeNull();
  });

  it("不畫四組，只有一顆類型鈕，放在分級那一列；點開才列出四組", async () => {
    await mount("/");
    expect(root.querySelectorAll("[data-group]")).toHaveLength(0);
    expect(opener()?.textContent?.trim()).toBe(i18n.global.t("board.tags"));
    expect(opener()?.closest(".count-row")?.querySelector(".rating-filter select")).not.toBeNull();
    expect(opener()?.getAttribute("aria-expanded")).toBe("false");
    // 新手引導框的是 nav.discovery-tags：窄螢幕也要在
    expect(tagsNav()?.contains(opener()!)).toBe(true);
    opener()!.click(); await settle();
    expect(opener()?.getAttribute("aria-expanded")).toBe("true");
    expect([...panel()!.querySelectorAll("[data-group]")].map((x) => x.getAttribute("data-group"))).toEqual(["play", "setting", "character", "kink"]);
    expect(panel()!.querySelectorAll(".tagchip[aria-pressed]")).toHaveLength(TAG_CATALOG.filter(tag => tag.discovery === "normal").length);
    expect(panel()!.querySelector('[data-tag-key="loli"]')).toBeNull();
    expect(panel()!.querySelectorAll(".tagchip.is-locked")).toHaveLength(2);
    panel()!.querySelector<HTMLButtonElement>('[data-tag-key="hardcore"]')!.click(); await settle();
    expect(panel()!.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(panel()!.querySelector('[data-tag-unlock="hardcore"]')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await settle();
    expect(panel()).not.toBeNull();
    expect(panel()!.querySelector('[role="switch"]')).toBeNull();
  });

  it("在浮層裡選類型：浮層不收、可以連選；選中的籤攤在鈕旁邊，點一下就拿掉", async () => {
    await mount("/");
    opener()!.click(); await settle();
    button("催眠")!.click(); await settle();
    expect(router.currentRoute.value.query.tag).toEqual(["hypnosis"]);
    expect(panel()).not.toBeNull();
    button("武俠")!.click(); await settle();
    expect(router.currentRoute.value.query.tag).toEqual(["hypnosis", "wuxia"]);
    expect(opener()?.classList.contains("is-on")).toBe(true);
    expect(picked().map((b) => b.querySelector(".tagchip__label")?.textContent)).toEqual(["催眠", "武俠"]);
    expect(picked()[0]?.getAttribute("aria-label")).toBe(i18n.global.t("board.tags.remove", { name: "催眠" }));
    picked()[0]!.click(); await settle();
    expect(router.currentRoute.value.query.tag).toEqual(["wuxia"]);
  });

  it("浮層開著時選類型，榜單照樣載新的第一頁（浮層不算會擋住載卡的頁首選單）", async () => {
    // 測試環境的元素預設沒有版面；給每個元素一個框，載卡的閘門才會把畫著的浮層當成「看得見」
    const rects = vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    try {
      await mount("/");
      opener()!.click(); await settle();
      vi.mocked(api.fetchBoard).mockClear();
      button("催眠")!.click(); await settle();
      expect(panel()).not.toBeNull();
      expect(vi.mocked(api.fetchBoard)).toHaveBeenCalledWith(expect.objectContaining({ tag: ["hypnosis"] }));
    } finally { rects.mockRestore(); }
  });

  it("網址帶著類型進來：浮層沒開也看得到選了什麼", async () => {
    await mount("/?tag=hypnosis&tag=roleplay");
    expect(panel()).toBeNull();
    expect(picked().map((b) => b.querySelector(".tagchip__label")?.textContent)).toEqual(["催眠", "角色扮演"]);
  });

  it("Esc 收浮層、焦點回鈕；點浮層外面也收", async () => {
    await mount("/");
    opener()!.click(); await settle();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await settle();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(opener());
    opener()!.click(); await settle();
    expect(panel()).not.toBeNull();
    sortButtons()[0]!.click(); await settle();
    expect(panel()).toBeNull();
  });

  it("清除類型與已隱藏的入口在浮層裡", async () => {
    await mount("/?tag=hypnosis", ["loli", "ntr"]);
    opener()!.click(); await settle();
    expect(panel()!.querySelectorAll('a[href$="#hidden"]')).toHaveLength(1);
    expect(button("蘿莉")).toBeUndefined();
    panel()!.querySelector<HTMLButtonElement>(".discovery-tags__clear")!.click(); await settle();
    expect(router.currentRoute.value.query.tag).toBeUndefined();
    expect(picked()).toHaveLength(0);
  });

  it("寬螢幕直接攤開四組，榜單獨佔整列", async () => {
    narrow = false;
    vi.stubGlobal("innerWidth", 1920);
    await mount("/");
    expect(opener()).toBeNull();
    expect(root.querySelectorAll("[data-group]")).toHaveLength(4);
    expect(root.querySelector(".board-page > .board-main .sorts")).not.toBeNull();
    expect(root.querySelector(".home-sidebar")).toBeNull();
  });
});
