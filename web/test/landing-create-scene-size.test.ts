import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import LandingCreateScene from "../src/components/landing/LandingCreateScene.vue";

let app: App | null = null;
let el: HTMLElement | null = null;
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; vi.unstubAllGlobals(); });

describe("creation scene before it has been reported on screen", () => {
  it("lays the opening terminal out for this screen, not a default desktop size", async () => {
    // 快速跳到場景（點錨點、甩動）時，相交回報還沒來：終端機不能先用預設的 1280 寬算出桌機位置
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 844);
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} unobserve() {} });
    el = document.createElement("div");
    document.body.append(el);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
    app = createApp(LandingCreateScene, { playTo: "/discover" }).use(router).use(i18n);
    app.mount(el);
    await nextTick();
    const term = el.querySelector<HTMLElement>(".term")!;
    const left = parseFloat(term.style.left);
    const width = parseFloat(term.style.width);
    // 手機版面：正中打開時寬 390 − 32、貼底時寬 390 − 20；桌機版面（窄條 ≤ 292、正中 720）都不算
    expect(width).toBeGreaterThanOrEqual(390 - 32);
    expect(left).toBeGreaterThanOrEqual(10);
    expect(left + width).toBeLessThanOrEqual(390 - 10);
  });
});
