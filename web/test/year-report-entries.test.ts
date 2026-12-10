/**
 * 年報除了首頁輪播，另外兩個入口（owner 2026-12-10）：「我的」頁頂部一張卡、蘇綺說一次。
 * 兩個都只在年報窗內、還沒看過時出現；打開年報或關掉那張卡就一起收起，蘇綺整個年報期間只說一次。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { setXmasMode } from "../src/lib/appearance";
import { markYearReportSeen, yearReportNudge, yearReportSeen } from "../src/lib/year-report";
import { SukiPet, type PetOptions } from "../src/pet/pet-ui";

const state = vi.hoisted(() => ({ events: [] as { type: string; key?: string; once?: boolean; text?: string; showIf?: () => boolean; action?: { run: () => void } }[] }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ ready: true, me: { accountNumId: 7 }, wallet: null, accessToken: async () => null }) }));
vi.mock("../src/lib/notifications", () => ({ useNotifications: () => ({ unread: 0, items: [] }), noticeText: () => "" }));
vi.mock("../src/lib/review", () => ({ useReviewer: () => ({ pending: 0 }) }));

const at = (iso: string) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(iso)); };
const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const OPEN = "2027-01-02T12:00:00+08:00";

beforeEach(() => { localStorage.clear(); setXmasMode("on"); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("which entries show", () => {
  it("shows inside the report window until the report has been seen", () => {
    at("2026-12-31T07:59:00+08:00");
    expect(yearReportNudge()).toBe(false);
    at(OPEN);
    expect(yearReportNudge()).toBe(true);
    markYearReportSeen();
    expect(yearReportSeen()).toBe(true);
    expect(yearReportNudge()).toBe(false);
  });
  it("hides after the window and when the festive switch is off", () => {
    at("2027-01-31T04:00:00+08:00");
    expect(yearReportNudge()).toBe(false);
    at(OPEN);
    setXmasMode("off");
    expect(yearReportNudge()).toBe(false);
  });
});

describe("the card on 我的", () => {
  let app: App | null = null, el: HTMLElement;
  afterEach(() => { app?.unmount(); app = null; el?.remove(); });
  async function mount() {
    const { default: YearReportCard } = await import("../src/components/YearReportCard.vue");
    const page = defineComponent({ render: () => h("div") });
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/me", component: page }, { path: "/2026", component: page }] });
    await router.push("/me"); await router.isReady();
    el = document.createElement("div"); document.body.append(el);
    app = createApp(YearReportCard).use(router).use(i18n); app.mount(el); await settle();
    return router;
  }
  it("links to the report and goes away for good once closed", async () => {
    at(OPEN);
    await mount();
    const link = el.querySelector<HTMLAnchorElement>("a[href='/2026']");
    expect(link).not.toBeNull();
    const close = el.querySelector<HTMLButtonElement>("button[aria-label]");
    expect(close?.getAttribute("aria-label")).toBeTruthy();
    close!.click(); await settle();
    expect(el.querySelector("a[href='/2026']")).toBeNull();
    expect(yearReportSeen()).toBe(true);
  });
  it("stays hidden once the report has been seen or outside the window", async () => {
    at(OPEN); markYearReportSeen();
    await mount();
    expect(el.querySelector("a")).toBeNull();
    app?.unmount(); el.remove(); localStorage.clear();
    at("2026-12-30T12:00:00+08:00");
    await mount();
    expect(el.querySelector("a")).toBeNull();
  });
});

describe("Suki's reminder", () => {
  it("asks once with a way to the report, and drops it once the report is seen", async () => {
    vi.resetModules();
    vi.doMock("../src/pet/pet-ui", () => ({ SukiPet: class { async start() {} stop() {} on(e: (typeof state.events)[number]) { state.events.push(e); } setGuide() {} tuckAside() {} setSkin() { return Promise.resolve(); } } }));
    vi.stubGlobal("requestIdleCallback", (f: () => void) => f());
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    (await import("../src/lib/appearance")).setXmasMode("on");
    at(OPEN);
    const { default: Pet } = await import("../src/components/SukiPet.vue");
    const page = defineComponent({ render: () => h("div") });
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: page }, { path: "/2026", component: page }] });
    await router.push("/");
    const app = createApp(Pet).use(router).use(i18n); app.mount(document.createElement("div")); await settle();
    const nudge = state.events.find((e) => e.type === "daily" && e.key === "year-report-2026");
    expect(nudge?.once).toBe(true);
    expect(nudge?.text).toBeTruthy();
    expect(nudge?.showIf?.()).toBe(true);
    nudge!.action!.run(); await settle();
    expect(router.currentRoute.value.path).toBe("/2026");
    (await import("../src/lib/year-report")).markYearReportSeen();
    expect(nudge?.showIf?.()).toBe(false);
    app.unmount(); vi.doUnmock("../src/pet/pet-ui");
  });
  it("does not remind after the report has been seen", async () => {
    vi.resetModules(); state.events.length = 0;
    vi.doMock("../src/pet/pet-ui", () => ({ SukiPet: class { async start() {} stop() {} on(e: (typeof state.events)[number]) { state.events.push(e); } setGuide() {} tuckAside() {} setSkin() { return Promise.resolve(); } } }));
    vi.stubGlobal("requestIdleCallback", (f: () => void) => f());
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    (await import("../src/lib/appearance")).setXmasMode("on");
    at(OPEN); (await import("../src/lib/year-report")).markYearReportSeen();
    const { default: Pet } = await import("../src/components/SukiPet.vue");
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: defineComponent({ render: () => h("div") }) }] });
    await router.push("/");
    const app = createApp(Pet).use(router).use(i18n); app.mount(document.createElement("div")); await settle();
    expect(state.events.some((e) => e.key === "year-report-2026")).toBe(false);
    app.unmount(); vi.doUnmock("../src/pet/pet-ui");
  });
  it("says a once-only reminder a single time across days, counting only when the bubble was shown", () => {
    const pet = new SukiPet({ base: "", skin: "day", label: "Suki", height: 220, line: (k: string) => k } as PetOptions);
    let shows = true;
    const act = vi.spyOn(pet as unknown as { act: (a: { onShown?: () => void }) => void }, "act").mockImplementation((a) => { if (shows) a.onShown?.(); });
    const remind = () => pet.on({ type: "daily", key: "year-report-2026", once: true, text: "x" });
    // 手機貼邊時她不主動說話：沒說出來就不算，下次還會再試
    shows = false;
    at("2027-01-02T12:00:00+08:00"); remind();
    shows = true;
    at("2027-01-02T13:00:00+08:00"); remind();
    at("2027-01-05T12:00:00+08:00"); remind();
    expect(act).toHaveBeenCalledTimes(2);
    pet.stop();
  });
});
