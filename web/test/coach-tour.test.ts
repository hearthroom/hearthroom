/**
 * 新手引導（owner 2026-10-10，照魅魔島）：一頁一頁框出要點的地方，「下一步」自動跳頁。
 * 這裡用三個替身頁（首頁、卡片頁、對話頁）放上引導要框的元件，照真的路由走一遍。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick } from "vue";
import { createMemoryHistory, createRouter, RouterView, type Router } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { nextStep, prevStep, stepsOf, tourState } from "../src/lib/coach-tour";

const starters = vi.hoisted(() => ({ zh: { general: null as number | null, adult: null as number | null }, en: { general: null, adult: null }, ja: { general: null, adult: null }, ko: { general: null, adult: null } }));
vi.mock("../../shared/starter-cards", () => ({ STARTER_CARDS: starters }));
const session = vi.hoisted(() => ({ ready: true, me: null as null | { accountNumId: number }, profile: null as null | { memberSince: number; showNsfw: boolean; countryRegion?: string } }));
vi.mock("../src/lib/session", () => ({ useSession: () => session }));
vi.mock("../src/lib/adult-consent", async () => {
  const { reactive } = await import("vue");
  return { viewerAdult: () => session.me && session.profile ? reactive(session.profile) : null };
});
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "", setSurface: () => {} }));

import CoachTour from "../src/components/CoachTour.vue";

describe("步驟", () => {
  const base = { adult: false, sandbox: false, prologue: true };
  it("一般卡：首頁 → 卡片頁（分級、介紹、評分、開始對話）→ 開場 → 開場選項", () => {
    expect(stepsOf(base)).toEqual(["card", "grade", "intro", "score", "play", "opening", "prologue"]);
    expect(stepsOf({ ...base, adult: true }).slice(0, 3)).toEqual(["card", "r18", "choose"]);
  });
  it("一般卡沒有開場選項：開場就是最後一步", () => {
    expect(nextStep("opening", { ...base, prologue: false })).toBeNull();
  });
  it("同層卡：對話頁只有一步，提示貼底", () => {
    expect(stepsOf({ ...base, sandbox: true }).slice(-1)).toEqual(["stage"]);
  });
  it("卡片頁缺的區塊（沒有評級、沒寫介紹、不在榜）整步略過", () => {
    expect(stepsOf({ ...base, missing: ["grade", "score"] })).toEqual(["card", "intro", "play", "opening", "prologue"]);
    expect(prevStep("intro", { ...base, missing: ["grade"] })).toBe("card");
  });
  it("上一步可以回到上一頁那一步；第一步沒有上一步", () => {
    expect(prevStep("grade", base)).toBe("card");
    expect(prevStep("card", base)).toBeNull();
  });
});

let app: ReturnType<typeof createApp> | undefined; let root: HTMLElement | undefined; let router: Router;
let sandboxPlay = false;
/** 卡片頁替身沒有評級（舊一般卡）、沒寫介紹 */
let plainCard = false;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async () => { await wait(260); await nextTick(); };
const Home = defineComponent({ render: () => h("div", [h("button", { class: "r18" }, "R18"), h("div", { "data-tour": "starter" }, "starter")]) });
const Card = defineComponent({ render: () => h("div", [
  plainCard ? null : h("div", { "data-tour": "card-grade" }, "grade"),
  plainCard ? null : h("section", { "data-tour": "card-intro" }, "intro"),
  h("section", { "data-tour": "card-score" }, "score"),
  h("button", { "data-tour": "card-play" }, "play"),
]) });
const Play = defineComponent({ render: () => sandboxPlay ? h("iframe", { "data-lt": "sandbox-frame" }) : h("div", [h("div", { "data-lt": "message" }, "opening"), h("div", { "data-lt": "prologue" }, "options")]) });

// 根網址分流打開後榜單在 /discover（訪客的 `/` 是介紹頁）；會員的 `/` 也是榜單
const BOARD = "/discover";
const Landing = defineComponent({ render: () => h("div", "landing") });
async function mount(path = BOARD, rootIsBoard = false) {
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: rootIsBoard ? Home : Landing }, { path: BOARD, component: Home }, { path: "/cards/:id", component: Card }, { path: "/play/:id", component: Play }] });
  await router.push(path);
  root = document.createElement("div"); document.body.append(root);
  app = createApp(defineComponent({ render: () => [h(RouterView), h(CoachTour)] })).use(router).use(i18n);
  app.mount(root);
  await settle();
}
const title = () => document.querySelector("#coach-title")?.textContent ?? null;
const t = (k: string) => i18n.global.t(k);
async function press(key: string) {
  [...document.querySelectorAll<HTMLButtonElement>(".coach button")].find((b) => b.textContent?.trim() === t(key))!.click();
  await settle();
}

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); i18n.global.locale.value = "zh-Hant";
  Element.prototype.scrollIntoView = () => {};
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 100, 200, 44));
  starters.zh.general = 100001; starters.zh.adult = null;
  session.me = null; session.profile = null; sandboxPlay = false; plainCard = false;
  tourState.step = null; tourState.card = 0;
});
afterEach(() => { app?.unmount(); root?.remove(); app = undefined; vi.restoreAllMocks(); });

describe("走一遍", () => {
  it("新成員登入後落在 `/`（會員看到的是榜單）：導覽一樣開始", async () => {
    session.me = { accountNumId: 7 }; session.profile = { memberSince: Date.now(), showNsfw: false };
    await mount("/", true);
    expect(title()).toBe("入門卡");
  });

  it("訪客的 `/` 是介紹頁：不在那裡開始導覽", async () => {
    await mount("/");
    expect(title()).toBeNull();
  });

  it("未啟用導覽時不輪詢 DOM，也不在 scroll／resize 做量測", async () => {
    await mount("/play/100999");
    const query = vi.spyOn(document, "querySelector");
    await wait(450);
    window.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    expect(query).not.toHaveBeenCalled();
  });

  it("離開進行中導覽的頁面便停止量測，回來仍會定位並顯示", async () => {
    await mount();
    await router.push("/play/100999"); await settle();
    const query = vi.spyOn(document, "querySelector");
    await wait(450);
    window.dispatchEvent(new Event("scroll"));
    expect(query).not.toHaveBeenCalled();
    query.mockRestore();
    await router.push(BOARD); await settle();
    expect(title()).toBe(t("tour.card.title"));
  });

  it("一般卡：框入門卡 → 下一步跳卡片頁 → 分級 → 介紹 → 評分 → 開始對話 → 下一步跳對話頁 → 開場 → 開場選項 → 完成", async () => {
    await mount();
    expect(title()).toBe(t("tour.card.title"));
    await press("tour.next");
    expect(router.currentRoute.value.path).toBe("/cards/100001");
    expect(title()).toBe(t("tour.grade.title"));
    await press("tour.next");
    expect(title()).toBe(t("tour.intro.title"));
    await press("tour.next");
    expect(title()).toBe(t("tour.score.title"));
    await press("tour.next");
    expect(title()).toBe(t("tour.play.title"));
    await press("tour.next");
    expect(router.currentRoute.value.path).toBe("/play/100001");
    expect(title()).toBe(t("tour.opening.title"));
    await press("tour.next");
    expect(title()).toBe(t("tour.prologue.title"));
    await press("tour.done");
    expect(title()).toBeNull();
    expect(localStorage.getItem("hr-tour-done")).toBe("1");
  });

  it("先介紹入門卡，第二步才介紹成人內容，關閉第二步仍可選一般卡", async () => {
    starters.zh.adult = 100002;
    session.me = { accountNumId: 7 }; session.profile = { memberSince: Date.now(), showNsfw: false };
    await mount();
    expect(title()).toBe(t("tour.card.title"));
    await press("tour.next");
    expect(router.currentRoute.value.path).toBe(BOARD);
    expect(title()).toBe(t("tour.r18.title"));
    (document.querySelector(".coach__close") as HTMLButtonElement).click();
    await settle();
    expect(title()).toBe(t("tour.card.title"));
    expect(localStorage.getItem("hr-tour-done")).toBeNull();
    expect(router.currentRoute.value.path).toBe(BOARD);
    await press("tour.next");
    expect(router.currentRoute.value.path).toBe("/cards/100001");
  });

  it("地區選了中國大陸的新成員：頁首沒有 R18 鈕，跳過成人內容那一步，直接進一般入門卡", async () => {
    starters.zh.adult = 100002;
    session.me = { accountNumId: 7 }; session.profile = { memberSince: Date.now(), showNsfw: false, countryRegion: "CN" };
    await mount();
    expect(title()).toBe(t("tour.card.title"));
    await press("tour.next");
    expect(title()).not.toBe(t("tour.r18.title"));
    expect(router.currentRoute.value.path).toBe("/cards/100001");
  });

  it("在 R18 第二步開啟成人內容：回到卡片提示，等使用者選卡才進成人版", async () => {
    starters.zh.adult = 100002;
    session.me = { accountNumId: 7 }; session.profile = { memberSince: Date.now(), showNsfw: false };
    await mount();
    await press("tour.next");
    expect(title()).toBe(t("tour.r18.title"));
    const { viewerAdult } = await import("../src/lib/adult-consent");
    viewerAdult(session as never)!.showNsfw = true;
    await settle();
    expect(title()).toBe(t("tour.card.title"));
    expect(router.currentRoute.value.path).toBe(BOARD);
    await router.push("/cards/100002"); await settle();
    expect(title()).toBe(t("tour.grade.title"));
    expect(tourState.card).toBe(100002);
  });

  it("第二步上一步回到卡片介紹，不會離開首頁", async () => {
    starters.zh.adult = 100002;
    session.me = { accountNumId: 7 }; session.profile = { memberSince: Date.now(), showNsfw: false };
    await mount();
    await press("tour.next");
    await press("tour.prev");
    expect(title()).toBe(t("tour.card.title"));
    expect(router.currentRoute.value.path).toBe(BOARD);
  });

  it("同層卡：對話頁只剩一步，按完成就結束", async () => {
    sandboxPlay = true;
    await mount();
    for (let i = 0; i < 5; i++) await press("tour.next");
    expect(title()).toBe(t("tour.stage.title"));
    await press("tour.done");
    expect(title()).toBeNull();
  });

  it("直接點了入門卡或開始對話，不按下一步：一樣往下走", async () => {
    await mount();
    await router.push("/cards/100001"); await settle();
    expect(title()).toBe(t("tour.grade.title"));
    await router.push("/play/100001"); await settle();
    expect(title()).toBe(t("tour.opening.title"));
  });

  it("卡片沒有評級、沒寫介紹：直接從評分開始，上一步回首頁", async () => {
    plainCard = true;
    await mount();
    await press("tour.next");
    expect(title()).toBe(t("tour.score.title"));
    await press("tour.prev");
    expect(router.currentRoute.value.path).toBe(BOARD);
    expect(title()).toBe(t("tour.card.title"));
  });

  it("上一步會跳回上一頁", async () => {
    await mount();
    await press("tour.next");
    await press("tour.prev");
    expect(router.currentRoute.value.path).toBe(BOARD);
    expect(title()).toBe(t("tour.card.title"));
  });

  it("略過：收起來，這台裝置不再出現", async () => {
    await mount();
    (document.querySelector(".coach__close") as HTMLButtonElement).click();
    await settle();
    expect(title()).toBeNull();
    app!.unmount(); root!.remove(); tourState.step = null;
    await mount();
    expect(title()).toBeNull();
  });

  it("捲動時框下一格畫面就跟上，用 transform 移動（不等輪詢、不重畫整片遮罩）", async () => {
    let top = 300;
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.matches('[data-tour="starter"]') ? new DOMRect(40, top, 200, 100) : new DOMRect(0, 0, 0, 0);
    });
    try {
      await mount();
      const hole = document.querySelector<HTMLElement>(".coach__hole")!;
      expect(hole.style.transform).toBe("translate(32px, 292px)");
      top = 120;
      window.dispatchEvent(new Event("scroll"));
      await wait(40); await nextTick();
      expect(hole.style.transform).toBe("translate(32px, 112px)");
      expect(hole.style.top).toBe("");
    } finally { spy.mockRestore(); }
  });

  it("這個語言沒設入門卡、或是老成員：不出現", async () => {
    starters.zh.general = null;
    await mount();
    expect(title()).toBeNull();
    app!.unmount(); root!.remove();
    starters.zh.general = 100001; session.me = { accountNumId: 1 }; session.profile = { memberSince: Date.now() - 30 * 86_400_000, showNsfw: false };
    await mount();
    expect(title()).toBeNull();
  });
});
