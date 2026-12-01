/**
 * 首頁跳動（2026-12-02）：桌機類型列的張數讀到才補上，籤變寬換行、籤列長高，下面的卡整片被推下去（正式站 CLS 0.16）。
 *   - 沒登入的人：首頁 HTML 跟第一屏榜單一起帶張數，首繪就是最終寬度，前端不再讀；訪客成人開關讀到一樣時也不重讀。
 *   - 沒帶的人（登入的人）：先照這個瀏覽器上次看到的張數撐寬度（數字不顯示），讀回再換上真的。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n } from "../src/lib/i18n";
import BoardPage from "../src/pages/BoardPage.vue";
import * as api from "../src/lib/api";
import { guestAdult } from "../src/lib/adult-consent";
import { useSession } from "../src/lib/session";
import { resetInlineBoardForTest, takeInlineBoard, takeInlineCounts } from "../src/lib/board-inline";

const fresh: Record<string, number> = { roleplay: 12, story: 0, wuxia: 3 };
const RATINGS = { G: 1, P: 0, PG12: 0, PG15: 2, R: 0, none: 0 };
vi.mock("../src/lib/api", async (original) => ({ ...await original<typeof api>(),
  fetchBoard: vi.fn(async () => ({ items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "day" })),
  fetchTagCounts: vi.fn(),
}));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "board", setSurface: () => {} }));
vi.mock("moonstage/stage", () => ({}));
vi.mock("moonstage/stage.css", () => ({}));

let app: App | undefined; let root: HTMLElement; let router: Router;
const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const chipN = (label: string) => [...root.querySelectorAll<HTMLButtonElement>(".tagchip")].find((b) => b.querySelector(".tagchip__label")?.textContent?.trim() === label)?.querySelector<HTMLElement>(".tagchip__n");
function inline(counts?: { counts: Record<string, number>; ratings: Record<string, number>; adult: boolean }, zone = "zh") {
  const node = document.createElement("script");
  node.id = "board-inline"; node.type = "application/json";
  node.textContent = JSON.stringify({ query: { zone, lang: zone, sort: "day", offset: 0 }, page: { items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "day", adult: false }, ...(counts ? { counts } : {}) });
  document.head.append(node);
}
async function mount() {
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:locale(zh-Hans|en|ja|ko)?", component: BoardPage }, { path: "/:pathMatch(.*)*", component: { template: "<div />" } }] });
  await router.push("/"); await router.isReady();
  root = document.createElement("div"); document.body.appendChild(root);
  const pinia = createPinia(); setActivePinia(pinia);
  app = createApp({ template: "<router-view />" }).use(pinia).use(i18n).use(router);
  app.mount(root);
}
beforeEach(() => {
  localStorage.clear(); resetInlineBoardForTest(); document.getElementById("board-inline")?.remove();
  i18n.global.locale.value = "zh-Hant";
  Object.assign(guestAdult, { loaded: false, available: false, showNsfw: false });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }));
});
afterEach(() => { app?.unmount(); root?.remove(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("首頁 HTML 帶來的類型張數", () => {
  it("首繪就標好張數、不再讀；訪客開關讀到一樣也不重讀，開了成人內容才重讀", async () => {
    vi.mocked(api.fetchTagCounts).mockResolvedValue({ counts: { roleplay: 99 }, ratings: RATINGS });
    inline({ counts: { roleplay: 7, story: 0 }, ratings: RATINGS, adult: false });
    await mount(); await nextTick();
    expect(chipN("角色扮演")?.textContent?.trim()).toBe("7");
    useSession().ready = true;
    Object.assign(guestAdult, { loaded: true, available: true, showNsfw: false }); await settle();
    expect(api.fetchTagCounts).not.toHaveBeenCalled();
    expect(chipN("角色扮演")?.textContent?.trim()).toBe("7");
    guestAdult.showNsfw = true; await settle();
    expect(api.fetchTagCounts).toHaveBeenCalledTimes(1);
    expect(chipN("角色扮演")?.textContent?.trim()).toBe("99");
  });

  it("訪客換了介面語言（語區跟著換）：不再沿用首頁 HTML 那份，照新語區讀", async () => {
    vi.mocked(api.fetchTagCounts).mockResolvedValue({ counts: { roleplay: 4 }, ratings: RATINGS });
    inline({ counts: { roleplay: 7 }, ratings: RATINGS, adult: false });
    await mount(); await settle();
    expect(api.fetchTagCounts).not.toHaveBeenCalled();
    await router.push("/en"); await settle();
    expect(vi.mocked(api.fetchTagCounts).mock.calls.at(-1)?.[0].zone).toBe("en");
    await router.push("/"); await settle();
    expect(vi.mocked(api.fetchTagCounts).mock.calls.at(-1)?.[0].zone).toBe("zh");
  });

  it("榜單與張數各只拿一次；語區對不上的不用", () => {
    inline({ counts: { roleplay: 7 }, ratings: RATINGS, adult: false });
    expect(takeInlineCounts("en")).toBeNull();
    expect(takeInlineCounts("zh")).toBeNull();
    expect(takeInlineBoard({ zone: "zh", lang: "zh", sort: "day", offset: 0, tag: [] })?.sort).toBe("day");
    expect(takeInlineBoard({ zone: "zh", lang: "zh", sort: "day", offset: 0, tag: [] })).toBeNull();
    resetInlineBoardForTest(); inline({ counts: { roleplay: 7 }, ratings: RATINGS, adult: false });
    expect(takeInlineBoard({ zone: "zh", lang: "zh", sort: "day", offset: 0, tag: [] })).not.toBeNull();
    expect(takeInlineCounts("zh")?.counts.roleplay).toBe(7);
  });
});

describe("沒帶張數：照上次的寬度先排", () => {
  it("上次的數字只撐寬度、不顯示也不讓籤變灰；讀回換上真的並記下", async () => {
    localStorage.setItem("hr.tagCounts", JSON.stringify({ zone: "zh", counts: { roleplay: 345, story: 0 } }));
    let resolve!: (v: { counts: Record<string, number>; ratings: Record<string, number> }) => void;
    vi.mocked(api.fetchTagCounts).mockReturnValue(new Promise((r) => { resolve = r; }));
    inline();
    await mount(); await nextTick();
    const shape = chipN("角色扮演")!;
    expect(shape.classList.contains("tagchip__n--shape")).toBe(true);
    expect(shape.getAttribute("aria-hidden")).toBe("true");
    expect(shape.textContent?.trim()).toBe("345");
    expect(root.querySelector<HTMLButtonElement>(".tagchip.is-empty")).toBeNull();
    resolve({ counts: fresh, ratings: RATINGS }); await settle();
    expect(chipN("角色扮演")?.classList.contains("tagchip__n--shape")).toBe(false);
    expect(chipN("角色扮演")?.textContent?.trim()).toBe("12");
    expect(JSON.parse(localStorage.getItem("hr.tagCounts")!)).toEqual({ zone: "zh", counts: fresh });
  });

  it("讀不到張數：撐寬度的空位也收起，跟以前一樣不標", async () => {
    localStorage.setItem("hr.tagCounts", JSON.stringify({ zone: "zh", counts: { roleplay: 345 } }));
    vi.mocked(api.fetchTagCounts).mockRejectedValue(new Error("offline"));
    await mount(); await settle();
    expect(chipN("角色扮演")).toBeNull();
  });
});
