/**
 * 類型列分組與張數（2026-10-11）：52 顆籤平鋪佔掉半屏，而且點下去常常是空的。
 *   - 分成玩法、題材、角色、偏好四組，各組前面有組名；寬螢幕四組全部攤開（2026-11-03 起組名一欄、籤一欄）。
 *   - 每顆籤後面標張數（再加上這一類會剩幾張）；0 張的變灰、點不下去，已選中的照樣點得掉。
 *   - 成人類型（偏好組＋蘿莉、正太、扶她）只畫給開了成人內容的人（2026-12-06）；身分還沒確認時看首屏榜單是不是成人版。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n } from "../src/lib/i18n";
import BoardPage from "../src/pages/BoardPage.vue";
import SearchPage from "../src/pages/SearchPage.vue";
import SettingsContent from "../src/components/settings/SettingsContent.vue";
import { useSession } from "../src/lib/session";
import * as api from "../src/lib/api";

const counts: Record<string, number> = { roleplay: 12, story: 0, wuxia: 3, hypnosis: 2 };
vi.mock("../src/lib/api", async (original) => ({ ...await original<typeof api>(),
  fetchBoard: vi.fn(async () => ({ items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "hot" })),
  fetchTagCounts: vi.fn(async () => ({ counts, ratings: { G: 0, P: 0, PG12: 0, PG15: 0, R: 0, none: 0 } })),
  setTagUnlocked: vi.fn(async (key: string, unlocked: boolean) => ({ key, unlocked })),
  fetchTags: async () => [], fetchFandoms: async () => [], fetchAuthors: async () => ({ items: [] }), searchTags: async () => ({ items: [] }),
  fetchSiteMe: async () => null,
}));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "board", setSurface: () => {} }));
vi.mock("moonstage/stage", () => ({}));
vi.mock("moonstage/stage.css", () => ({}));

let app: App | undefined; let root: HTMLElement; let router: Router;
const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
async function mount(path: string) {
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: BoardPage }, { path: "/search", component: SearchPage }, { path: "/settings/content", component: SettingsContent }, { path: "/:pathMatch(.*)*", component: { template: "<div />" } }] });
  await router.push(path); await router.isReady();
  root = document.createElement("div"); document.body.appendChild(root);
  setActivePinia(createPinia());
  app = createApp({ template: "<router-view />" }).use(createPinia()).use(i18n).use(router);
  app.mount(root); await settle();
}
/** 首屏榜單照成人版讀（伺服器看到開了成人內容的 cookie）：身分確認前就照它畫成人類型 */
function adultBoard() {
  vi.mocked(api.fetchBoard).mockImplementation(async () => ({ items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "hot", adult: true }) as any);
}
const chip = (label: string) => [...root.querySelectorAll<HTMLButtonElement>(".tagchip")].find((b) => b.querySelector(".tagchip__label")?.textContent?.trim() === label);
const visible = (el: HTMLElement | null | undefined) => !!el && !el.closest("[data-group]")?.hasAttribute("hidden") && (el.closest("[data-group]") as HTMLElement | null)?.style.display !== "none";
const groupLabel = (g: string) => root.querySelector(`[data-group-label="${g}"]`)?.textContent?.trim();

beforeEach(() => {
  vi.mocked(api.fetchBoard).mockImplementation(async () => ({ items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "hot" }));
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }));
});
afterEach(() => { app?.unmount(); root?.remove(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("類型列分組", () => {
  it("開了成人內容：首頁四組預設全部顯示", async () => {
    adultBoard();
    await mount("/");
    expect(groupLabel("play")).toBe(i18n.global.t("board.tagGroup.play"));
    for (const label of ["角色扮演", "武俠", "御姐", "催眠"]) expect(visible(chip(label))).toBe(true);
    expect(chip("蘿莉")).toBeUndefined();
  });

  it("沒開成人內容（訪客、搜尋引擎）：成人類型整顆不畫，偏好組連組名都沒有", async () => {
    await mount("/");
    for (const label of ["角色扮演", "武俠", "御姐"]) expect(visible(chip(label))).toBe(true);
    for (const label of ["催眠", "NTR", "蘿莉", "正太", "扶她"]) expect(chip(label)).toBeUndefined();
    expect(groupLabel("kink")).toBeUndefined();
    expect(root.textContent).not.toContain("催眠");
  });

  it("組名與籤分成兩欄：組名不在籤的換行流裡，四組的籤從同一欄開始（站方 2026-11-02：標題和按鈕混在一起）", async () => {
    adultBoard();
    await mount("/");
    const inner = root.querySelector<HTMLElement>(".discovery-tags__inner")!;
    const cells = [...inner.children].map((x) => x.getAttribute("data-group-label") ? `label:${x.getAttribute("data-group-label")}` : `chips:${x.getAttribute("data-group")}`);
    expect(cells).toEqual(["label:play", "chips:play", "label:setting", "chips:setting", "label:character", "chips:character", "label:kink", "chips:kink"]);
    expect(inner.querySelector("[data-group] .discovery-tags__group")).toBeNull();
  });

  it("沒選類型時不畫一顆點不動的「全部」；選了才在籤尾出現「清除類型」，點了清空", async () => {
    await mount("/");
    const texts = () => [...root.querySelectorAll<HTMLButtonElement>(".discovery-tags button")].map((b) => b.textContent?.trim());
    expect(texts()).not.toContain("全部");
    expect(root.querySelector(".discovery-tags__clear")).toBeNull();
    chip("角色扮演")!.click(); await settle();
    const clear = root.querySelector<HTMLButtonElement>(".discovery-tags__tail .discovery-tags__clear");
    expect(clear?.textContent?.trim()).toBe(i18n.global.t("board.tags.clear"));
    clear!.click(); await settle();
    expect(router.currentRoute.value.query.tag).toBeUndefined();
    expect(root.querySelector(".discovery-tags__clear")).toBeNull();
  });

  it("網址帶著類型進來：那顆籤是選中的", async () => {
    adultBoard();
    await mount("/?tag=hypnosis");
    expect(visible(chip("催眠"))).toBe(true);
    expect(chip("催眠")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("沒開成人內容時網址帶著成人類型：不畫成已選，也沒有「清除類型」", async () => {
    await mount("/?tag=hypnosis");
    expect(root.textContent).not.toContain("催眠");
    expect(root.querySelector(".discovery-tags__clear")).toBeNull();
  });
});

it("turns unlocked tags into ordinary filters and only relocks them in content settings", async () => {
  await mount("/?tag=loli");
  const session = useSession();
  session.me = { accountNumId: 7 } as any;
  session.profile = { handle: "reader", showNsfw: true, ageVerified: true, adultConsent: true, hiddenTags: [], unlockedTags: [] } as any;
  vi.spyOn(session, "accessToken").mockResolvedValue("token");
  await settle();
  const tag = (key: string) => root.querySelector<HTMLButtonElement>(`[data-tag-key="${key}"]`)!;
  const toggle = (key: string) => root.querySelector<HTMLInputElement>(`[data-tag-unlock="${key}"] input`)!;
  expect(tag("loli")).toBeNull();
  expect(tag("r18g").disabled).toBe(false); // a locked tag with zero visible cards can still open its switch
  tag("r18g").click(); await settle();
  expect(toggle("hardcore")).toBeNull();
  toggle("r18g").click(); await settle();
  expect(session.profile!.unlockedTags).toEqual(["r18g"]);
  expect(router.currentRoute.value.query.tag).toBe("loli");
  expect(root.querySelector(".tag-lock-panel")).toBeNull();
  expect(root.querySelector("[data-group] button:not([data-tag-key])")).toBeNull();

  await router.push("/search"); await settle();
  root.querySelector<HTMLButtonElement>(".search__filter")!.click(); await settle();
  expect(tag("loli")).toBeNull();
  expect(tag("hardcore").classList.contains("is-locked")).toBe(true);
  expect(root.querySelector("[data-group] button:not([data-tag-key])")).toBeNull();
  expect(tag("r18g").hasAttribute("aria-expanded")).toBe(false);
  expect(tag("r18g").querySelector("svg")).toBeNull();
  tag("r18g").click(); await settle();
  expect(router.currentRoute.value.query.tag).toEqual(["r18g"]);
  expect(tag("r18g").getAttribute("aria-pressed")).toBe("true");
  tag("r18g").click(); await settle();
  expect(router.currentRoute.value.query.tag).toBeUndefined();
  expect(tag("r18g").getAttribute("aria-pressed")).toBe("false");
  expect(root.querySelector(".tag-lock-panel")).toBeNull();
  expect(api.setTagUnlocked).toHaveBeenCalledTimes(1);

  await router.push("/settings/content"); await settle();
  expect(toggle("r18g").checked).toBe(true);
  expect(toggle("hardcore").checked).toBe(false);
  toggle("hardcore").click(); await settle();
  await router.push("/search?tag=hardcore"); await settle();
  root.querySelector<HTMLButtonElement>(".search__filter")!.click(); await settle();
  expect(tag("hardcore").getAttribute("aria-pressed")).toBe("true");
  tag("hardcore").click(); await settle();
  expect(router.currentRoute.value.query.tag).toBeUndefined();
  expect(api.setTagUnlocked).toHaveBeenCalledTimes(2);

  await router.push("/settings/content"); await settle();
  expect(toggle("hardcore").checked).toBe(true);
  toggle("hardcore").click(); await settle();
  expect(session.profile!.unlockedTags).toEqual(["r18g"]);
  expect(api.setTagUnlocked).toHaveBeenLastCalledWith("hardcore", false, "token");
  await router.push("/"); await settle();
  expect(tag("hardcore").classList.contains("is-locked")).toBe(true);
  expect(tag("r18g").classList.contains("is-locked")).toBe(false);
  tag("hardcore").click(); await settle();
  expect(toggle("hardcore").checked).toBe(false);
  session.tagUnlockSaved("reader", "hardcore", true); // same account unlocks in another tab
  await settle();
  expect(root.querySelector(".tag-lock-panel")).toBeNull();
  expect(tag("hardcore").hasAttribute("aria-expanded")).toBe(false);
});

describe("類型張數", () => {
  it("每顆籤標張數；0 張的變灰、點不下去", async () => {
    await mount("/");
    expect(chip("角色扮演")?.querySelector(".tagchip__n")?.textContent?.trim()).toBe("12");
    expect(chip("劇情")?.disabled).toBe(true);
    expect(chip("劇情")?.classList.contains("is-empty")).toBe(true);
    expect(chip("角色扮演")?.disabled).toBe(false);
    expect(vi.mocked(api.fetchTagCounts)).toHaveBeenCalledWith(expect.objectContaining({ zone: "zh", tag: [] }));
  });

  it("已選中的類型就算是 0 也點得掉", async () => {
    await mount("/?tag=story");
    expect(chip("劇情")?.disabled).toBe(false);
    chip("劇情")!.click(); await settle();
    expect(router.currentRoute.value.query.tag).toBeUndefined();
  });
});

it('automatically follows opaque next cursors without changing history, and clears them on filter changes',async()=>{
 vi.mocked(api.fetchBoard).mockImplementation(async query=>({items:[],total:null,hasNext:!query?.offset,limit:24,offset:query?.offset??0,sort:'new',...(query?.offset?{previousCursor:'opaque-previous'}:{nextCursor:'opaque-next'})}));
 await mount('/?sort=new');
 expect(api.fetchBoard).toHaveBeenLastCalledWith(expect.objectContaining({cursor:'opaque-next',offset:24}));
 expect(router.currentRoute.value.query).toEqual({sort:'new'});
 expect(root.querySelector('.pager')).toBeNull();
 chip('武俠')!.click();await settle();expect(router.currentRoute.value.query.cursor).toBeUndefined();
});

it('clears a cursor when adult authorization changes',async()=>{
 const {useSession}=await import('../src/lib/session');
 await mount('/?offset=24&cursor=old-consent');
 const session=useSession();session.profile={showNsfw:false,hiddenTags:[]} as any;await settle();
 session.profile.showNsfw=true;await settle();
 expect(router.currentRoute.value.query.cursor).toBeUndefined();
 expect(router.currentRoute.value.query.offset).toBeUndefined();
});
it('does not keep a cached public board when current visibility becomes unavailable',async()=>{
 const card={id:'remembered',roleId:'remembered',name:'Remembered public card',summary:'',author:{name:'A'},tags:[],names:{},summaries:{}} as any;
 vi.mocked(api.fetchBoard).mockResolvedValue({items:[card],total:1,hasNext:false,limit:24,offset:0,sort:'hot'});
 await mount('/');expect(root.textContent).toContain(card.name);
 vi.mocked(api.fetchBoard).mockRejectedValue(new Error('Current visibility unavailable'));
 await router.push('/?sort=new');await settle();
 await router.push('/');await settle();
 expect(root.textContent).not.toContain(card.name);expect(root.querySelector('[role=alert]')).not.toBeNull();
});
