/**
 * 已登入首頁的蘇綺面板（owner 2026-10-13）：
 *   - 不替人挑卡：「接著上次的故事」列的是自己最近的對話，最多三段；一段都沒有就不出這個選項
 *   - 「找新卡」交給榜單（通知首頁切日榜、捲過去），面板自己不讀榜
 *   - 「隨便來一張」擲到幾張就給幾張：只讀一張隨機卡
 *   - 場景照裝置時間分五段，每段都有好幾張、每天輪一張；同一段同一天之內固定；晚上與深夜用深色場景
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";

vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "board", setSurface: () => {} }));

import MascotHome from "../src/components/MascotHome.vue";
import { useSession } from "../src/lib/session";
import { resetManagedAuthForTest } from "../src/lib/managed-auth";
import { clearLibraryCache } from "../src/lib/library";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { POSES, SCENES, isNight, poseOf, sceneOf, slotOf, type Slot } from "../src/lib/mascot-home";
import { setXmasMode } from "../src/lib/appearance";

const BASE_PROFILE = { handle: "abcdefgh", memberSince: 0, reviewer: false, identities: [], showNsfw: false, ageVerified: false, adultConsent: false, hiddenTags: [] };
const chat = (n: number) => ({ provider: "arkolink", conversationId: `c${n}`, conversationRoleId: `r${n}`, cardNumber: n, conversationTitle: null, roleName: `角色${n}`, roleAvatar: "", lastChatTime: new Date(Date.now() - n * 3_600_000).toISOString() });
let conversations: unknown[] = [];
let profile = { ...BASE_PROFILE };
const calls: string[] = [];

function fakeFetch(input: RequestInfo | URL): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  calls.push(url);
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  if (url.endsWith("/v1/auth/config")) return Promise.resolve(json({ managed: true }));
  if (url.endsWith("/v1/auth/session")) return Promise.resolve(json({ provider: "arkolink", me: { accountNumId: 7, nickName: "小月", avatar: "" }, profile, token: { accessToken: "tok", expiresAt: Date.now() + 3_600_000 } }));
  if (url.includes("/me/conversations")) return Promise.resolve(json({ conversations, hasNextPage: false }));
  if (url.includes("/v1/cards?")) return Promise.resolve(json({ items: [{ id: "x", num: 42, name: "夜班便利店", summary: "凌晨三點", avatarUrl: null }], total: 1, hasNext: false, limit: 1, offset: 0 }));
  return Promise.resolve(json({}));
}

let app: App | null = null;
let el: HTMLElement | null = null;
let discovered = 0;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function open() {
  el = document.createElement("div");
  document.body.appendChild(el);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
  const pinia = createPinia();
  setActivePinia(pinia);
  await router.push("/");
  await router.isReady();
  await useSession().restore();
  const Root = defineComponent({ render: () => h(MascotHome, { onDiscover: () => { discovered++; } }) });
  app = createApp(Root).use(pinia).use(router).use(i18n);
  app.mount(el);
  await wait(30);
  await nextTick();
}
const chips = () => [...el!.querySelectorAll<HTMLButtonElement>(".home__intent")];
const chip = (text: string) => chips().find((b) => b.textContent?.includes(text));

beforeEach(() => { resetManagedAuthForTest(true); clearLibraryCache(); vi.stubGlobal("fetch", fakeFetch); conversations = []; profile = { ...BASE_PROFILE }; calls.length = 0; discovered = 0; i18n.global.locale.value = "zh-Hant"; });
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; vi.unstubAllGlobals(); });

describe("蘇綺面板", () => {
  it("聖誕節日元素開著才換聖誕蘇綺，關著是平常的姿勢", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-24T12:00:00+08:00"));
    onTestFinished(() => { setXmasMode("off"); vi.useRealTimers(); });
    setXmasMode("off");
    await open();
    const suki = () => el!.querySelector<HTMLImageElement>(".home__suki")!.getAttribute("src");
    expect(suki()).toMatch(/^\/mascot\/home\/pose-/);
    setXmasMode("on");
    await nextTick();
    expect(suki()).toBe("/skins/xmas/suki.webp");
  });

  it("有對話時先列自己最近的三段，點了接回那段對話", async () => {
    conversations = [chat(1), chat(2), chat(3), chat(4)];
    await open();
    const rows = [...el!.querySelectorAll<HTMLAnchorElement>(".home__row")];
    expect(rows).toHaveLength(3);
    expect(rows[0].getAttribute("href")).toContain("/play/1?resume=c1");
    expect(chips()[0].getAttribute("aria-pressed")).toBe("true");
    expect(calls.some((u) => u.includes("/v1/cards?"))).toBe(false);
  });

  it("成人內容關著：最近的對話裡的成人卡不列在面板上；只剩成人卡就不出「接著」", async () => {
    conversations = [{ ...chat(1), adult: true }, chat(2), chat(3), chat(4)];
    await open();
    const rows = [...el!.querySelectorAll<HTMLAnchorElement>(".home__row")];
    expect(rows.map((r) => r.getAttribute("href"))).toEqual([expect.stringContaining("/play/2?"), expect.stringContaining("/play/3?"), expect.stringContaining("/play/4?")]);
    app!.unmount(); el!.remove();
    conversations = [{ ...chat(1), adult: true }];
    await open();
    expect(chips().some((b) => b.textContent?.includes("接著"))).toBe(false);
    expect(el!.querySelectorAll(".home__row")).toHaveLength(0);
  });

  it("成人內容開著：成人卡照列", async () => {
    profile = { ...BASE_PROFILE, showNsfw: true, ageVerified: true, adultConsent: true };
    conversations = [{ ...chat(1), adult: true }, chat(2)];
    await open();
    expect([...el!.querySelectorAll(".home__row")]).toHaveLength(2);
  });

  it("一段對話都沒有：不出「接著」那個選項，也不列卡", async () => {
    await open();
    expect(chips().some((b) => b.textContent?.includes("接著"))).toBe(false);
    expect(el!.querySelectorAll(".home__row")).toHaveLength(0);
  });

  it("找新卡：通知首頁去榜單，面板自己不讀榜", async () => {
    await open();
    chip("找新卡")!.click();
    await nextTick();
    expect(discovered).toBe(1);
    expect(calls.some((u) => u.includes("/v1/cards?"))).toBe(false);
  });

  it("隨便來一張：只讀一張隨機卡，畫在泡泡裡", async () => {
    await open();
    chip("隨便來一張")!.click();
    await wait(30);
    const board = calls.filter((u) => u.includes("/v1/cards?"));
    expect(board).toHaveLength(1);
    expect(board[0]).toContain("sort=random");
    expect(board[0]).toContain("limit=1");
    expect(el!.querySelector(".home__rolled")?.textContent).toContain("夜班便利店");
  });
});

describe("場景與姿勢", () => {
  const at = (y: number, m: number, d: number, h: number) => new Date(y, m - 1, d, h);
  it("同一段同一天之內固定，晚上換深色場景", () => {
    expect(sceneOf(at(2026, 10, 13, 9)).id).toBe(sceneOf(at(2026, 10, 13, 10)).id);
    expect(slotOf(at(2026, 10, 13, 18))).toBe("dusk");
    expect(isNight(at(2026, 10, 13, 22))).toBe(true);
    expect(sceneOf(at(2026, 10, 13, 22)).night).toBe(true);
    expect(sceneOf(at(2026, 10, 13, 10)).night).toBe(false);
  });
  it("每一段在每個月都至少有兩張可以輪", () => {
    const hour: Record<Slot, number> = { late: 2, morning: 8, afternoon: 14, dusk: 18, night: 21 };
    for (let m = 0; m < 12; m++) for (const [slot, h] of Object.entries(hour)) {
      const seen = new Set<string>();
      for (let d = 1; d <= 28; d++) seen.add(sceneOf(new Date(2026, m, d, h)).id);
      expect(seen.size, `${slot} ${m + 1}月`).toBeGreaterThanOrEqual(2);
    }
  });
  it("季節限定的場景只在那幾個月出現", () => {
    for (const s of SCENES.filter((x) => x.months)) {
      for (let d = 1; d <= 60; d++) {
        const day = new Date(2026, 0, d, 10);
        if (!s.months!.includes(day.getMonth() + 1)) expect(sceneOf(day).id).not.toBe(s.id);
      }
    }
  });
  it("姿勢跟著日子換，同一天固定", () => {
    expect(poseOf("roll", at(2026, 10, 13, 9))).toBe(poseOf("roll", at(2026, 10, 13, 18)));
  });
  it("每張場景與姿勢的圖都在", () => {
    const missing = [
      ...SCENES.map((x) => `scene-${x.id}`),
      ...Object.values(POSES).flatMap((p) => [...p.day, ...p.night]).map((x) => `pose-${x}`),
    ].filter((name) => !existsSync(resolve("public/mascot/home", `${name}.webp`)));
    expect(missing).toEqual([]);
  });
});

// 首頁跳動（2026-12-02）：頂端那塊蘇綺在身分確認前就照上次的登入狀態放好
describe("身分確認前", () => {
  it("上次是登入的：先當成員放面板，不放歡迎橫幅；沒登入過：先放歡迎橫幅", async () => {
    const { useMascotWelcome } = await import("../src/lib/mascot-home");
    const { rememberSignedIn } = await import("../src/lib/signin-hint");
    setActivePinia(createPinia());
    rememberSignedIn(7);
    let w = useMascotWelcome();
    expect(useSession().ready).toBe(false);
    expect(w.member.value).toBe(true);
    expect(w.visible.value).toBe(false);
    setActivePinia(createPinia());
    rememberSignedIn(null);
    w = useMascotWelcome();
    expect(w.member.value).toBe(false);
    expect(w.visible.value).toBe(true);
  });

  it("這台沒記過登入，但首頁 HTML 說這次帶著登入 cookie（新裝置）：一樣先放面板", async () => {
    const { useMascotWelcome } = await import("../src/lib/mascot-home");
    const { rememberSignedIn } = await import("../src/lib/signin-hint");
    const { resetInlineBoardForTest } = await import("../src/lib/board-inline");
    rememberSignedIn(null);
    resetInlineBoardForTest();
    const node = Object.assign(document.createElement("script"), { id: "board-inline", type: "application/json", textContent: JSON.stringify({ query: { zone: "zh", lang: "zh", sort: "day", offset: 0 }, page: { items: [] }, session: true }) });
    document.head.append(node);
    setActivePinia(createPinia());
    const w = useMascotWelcome();
    expect(w.member.value).toBe(true);
    expect(w.visible.value).toBe(false);
    resetInlineBoardForTest();
  });
  it("面板比身分早掛上：等身分確認完再讀對話，「接著上次的故事」照樣出現", async () => {
    conversations = [chat(1), chat(2)];
    el = document.createElement("div");
    document.body.appendChild(el);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
    const pinia = createPinia();
    setActivePinia(pinia);
    await router.push("/");
    await router.isReady();
    app = createApp(defineComponent({ render: () => h(MascotHome) })).use(pinia).use(router).use(i18n);
    app.mount(el);
    await wait(60);
    await nextTick();
    expect(el.querySelectorAll(".home__row")).toHaveLength(2);
  });
  it("手機上先照上次讀完的高度撐住，讀完放開並記下這次的高度", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("760px"), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    const { rememberSignedIn } = await import("../src/lib/signin-hint");
    rememberSignedIn(7);
    localStorage.setItem("hr.mascotHome.height", JSON.stringify({ key: `7:${window.innerWidth}:zh-Hant`, h: 248 }));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/me/conversations")) await gate;
      return fakeFetch(input);
    });
    const offset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return this.classList?.contains("home") ? 262 : 0; } });
    onTestFinished(() => { Object.defineProperty(HTMLElement.prototype, "offsetHeight", offset); });
    await open();
    const home = el!.querySelector<HTMLElement>(".home")!;
    expect(home.style.minHeight).toBe("248px");
    const { useCheckin } = await import("../src/lib/checkin-store");
    useCheckin().disabled = true;
    release();
    await wait(30); await nextTick(); await nextTick();
    expect(home.style.minHeight).toBe("");
    expect(JSON.parse(localStorage.getItem("hr.mascotHome.height")!)).toEqual({ key: `7:${window.innerWidth}:zh-Hant`, h: 262 });
  });
});
