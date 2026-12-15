/**
 * 外觀頁（衣櫃）：沒擁有的不能選、寫明怎麼拿；選了預覽立刻跟著變；存檔被拒（403）退回原本的並說明；
 * 公開開關關掉時預覽標「只有你看得到」。活動沒開時只列擁有的聖誕裝扮，贊助組照舊。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n, applyLocale } from "../src/lib/i18n";
import { setOwned, setXmasMode } from "../src/lib/appearance";
import { clearAppearanceCache } from "../src/lib/community-appearance";
import StylePage from "../src/pages/StylePage.vue";
import CosmeticGrid from "../src/components/style/CosmeticGrid.vue";

vi.mock("../src/lib/session", () => ({
  useSession: () => ({ me: { id: 1 }, displayName: "Member", avatarUrl: "/original.png", profile: { handle: "member" }, accessToken: async () => "test" }),
}));

type Prefs = { avatarSource: string; nameStyle: string; frame: string; avatar: string; banner: string; tag: string; theme: string; publicAppearance: boolean };
const prefs = (over: Partial<Prefs> = {}): Prefs => ({ avatarSource: "site", nameStyle: "none", frame: "none", avatar: "none", banner: "none", tag: "none", theme: "none", publicAppearance: true, ...over });
let owned: string[] = [];
let supporter = false;
let link: { name: string; state: string } | null = null;
let stored = prefs();
let patch: (body: Prefs) => Promise<Response> | Response;
const patches: Prefs[] = [];
let reads = 0;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const view = () => ({
  enabled: true, invite: null, link, xp: 0, level: 0, badges: [], xpEnabled: true,
  preferences: { public_badges: 0, public_level: 0, notifications: 1, discord_dm: 0, case_access: 0 },
  appearance: { preferences: stored, supporter: { active: supporter, boostingSince: null, verifiedAt: null, stale: false }, available: link ? { discordAvatar: "/discord.png", discordDecoration: "/decoration.png" } : {}, effective: { avatarUrl: null, decorationUrl: null, nameStyle: "none", frame: "none" }, owned },
});
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  if (url.endsWith("/me/community/appearance") && init?.method === "PATCH") {
    const body = JSON.parse(String(init.body)) as Prefs;
    patches.push(body);
    return patch(body);
  }
  if (url.endsWith("/me/community")) { reads++; return json(view()); }
  return json({ error: "not_found" }, 404);
}

let app: App | null = null;
let el: HTMLElement;
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
async function mount() {
  el = document.createElement("div");
  document.body.append(el);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:pathMatch(.*)*", component: StylePage }] });
  await router.push("/style");
  await router.isReady();
  app = createApp({ template: "<RouterView />" }).use(router).use(i18n);
  app.mount(el);
  await flush();
}
const tab = (slot: string) => el.querySelector<HTMLButtonElement>(`[role="tab"][data-slot="${slot}"]`)!;
const tile = (value: string) => el.querySelector<HTMLButtonElement>(`[data-item="${value}"]`);
const previewFrame = () => el.querySelector(".style-preview__head .community-avatar__frame")?.getAttribute("src");

beforeEach(async () => {
  await applyLocale("en");
  vi.stubGlobal("fetch", fakeFetch);
  clearAppearanceCache();
  owned = ["frame_xmas_snow", "frame_xmas_candy"];
  supporter = false;
  link = null;
  stored = prefs({ frame: "frame_xmas_candy" });
  patches.length = 0;
  reads = 0;
  patch = (body) => { stored = body; return json(view()); };
  setXmasMode("on");
  setOwned(owned);
  delete document.documentElement.dataset.skin;
  localStorage.clear();
});
afterEach(() => { app?.unmount(); app = null; el.remove(); vi.unstubAllGlobals(); });

describe("外觀頁", () => {
  it("沒擁有的不能選，寫明怎麼拿", async () => {
    await mount();
    tab("frame").click();
    await flush();
    const ruby = tile("frame_xmas_ruby_a")!;
    expect(ruby.getAttribute("aria-disabled")).toBe("true");
    expect(ruby.textContent).toContain("Premium Lv.8");
    // 鎖著的也畫出戴上的樣子
    expect(ruby.querySelector(".community-avatar__frame")?.getAttribute("src")).toBe("/cosmetics/xmas2026/frame_xmas_ruby_a.webp");
    expect(tile("frame_xmas_crystal_a")!.textContent).toContain(i18n.global.t("appearance.xmas.lock.rank"));
    expect(tile("frame_xmas_holly")!.textContent).toContain("Standard Lv.8");
    // 贊助：沒有在 Discord 助力就鎖著
    expect(tile("hearth")!.getAttribute("aria-disabled")).toBe("true");
    expect(tile("hearth")!.textContent).toContain(i18n.global.t("appearance.xmas.lock.sponsor"));
    ruby.click();
    tile("hearth")!.click();
    await flush();
    expect(patches).toHaveLength(0);
    expect(previewFrame()).toBe("/cosmetics/xmas2026/frame_xmas_candy.webp");
    // 擁有的沒有鎖，戴著的標「佩戴中」
    expect(tile("frame_xmas_snow")!.getAttribute("aria-disabled")).toBeNull();
    expect(tile("frame_xmas_candy")!.getAttribute("aria-pressed")).toBe("true");
    expect(tile("frame_xmas_candy")!.textContent).toContain(i18n.global.t("style.worn"));
  });

  it("選了預覽立刻跟著變，存好之後標「佩戴中」", async () => {
    let release!: () => void;
    patch = (body) => new Promise((resolve) => { release = () => { stored = body; resolve(json(view())); }; });
    await mount();
    tab("frame").click();
    await flush();
    tile("frame_xmas_snow")!.click();
    await nextTick();
    expect(previewFrame()).toBe("/cosmetics/xmas2026/frame_xmas_snow.webp");
    expect(patches[0]).toEqual(prefs({ frame: "frame_xmas_snow" }));
    release();
    await flush();
    expect(tile("frame_xmas_snow")!.getAttribute("aria-pressed")).toBe("true");
    expect(tile("frame_xmas_candy")!.getAttribute("aria-pressed")).toBe("false");
  });

  it("存檔被拒（403）：退回原本的並說明", async () => {
    patch = () => json({ error: "cosmetic_not_owned" }, 403);
    await mount();
    tab("frame").click();
    await flush();
    tile("frame_xmas_snow")!.click();
    await flush();
    expect(previewFrame()).toBe("/cosmetics/xmas2026/frame_xmas_candy.webp");
    expect(tile("frame_xmas_candy")!.getAttribute("aria-pressed")).toBe("true");
    expect(el.querySelector('[role="alert"]')?.textContent).toBe(i18n.global.t("community.cosmeticNotOwned"));
    // 存不了就重讀一次最新狀態（例如助力剛到期）
    expect(reads).toBe(2);
  });

  it("公開開關關掉時，預覽標「只有你看得到」", async () => {
    await mount();
    expect(el.textContent).not.toContain(i18n.global.t("style.onlyYou"));
    const toggle = el.querySelector<HTMLInputElement>('input[role="switch"]')!;
    expect(toggle.checked).toBe(true);
    toggle.click();
    await flush();
    expect(patches.at(-1)?.publicAppearance).toBe(false);
    expect(el.querySelector(".style-preview")!.textContent).toContain(i18n.global.t("style.onlyYou"));
  });

  it("活動沒開：只列擁有的聖誕裝扮，贊助組照舊", async () => {
    setXmasMode("off");
    await mount();
    tab("frame").click();
    await flush();
    expect(tile("frame_xmas_snow")).not.toBeNull();
    expect(tile("frame_xmas_ruby_a")).toBeNull();
    expect(tile("frame_xmas_crystal_a")).toBeNull();
    expect(tile("hearth")).not.toBeNull();
    tab("banner").click();
    await flush();
    expect(el.textContent).not.toContain(i18n.global.t("style.group.xmas2026"));
  });

  it("網站主題：換上擁有的主題，存到外觀並套到整站", async () => {
    owned = ["theme_xmas_night"];
    setOwned(owned);
    await mount();
    tab("theme").click();
    await flush();
    expect(tile("theme_xmas_red")!.getAttribute("aria-disabled")).toBe("true");
    // 鎖住的寫法跟通行證頁的排名同名：免費／標準／高級
    expect(tile("theme_xmas_red")!.textContent).toContain("Free Lv.1");
    expect(tile("theme_xmas_red")!.querySelector<HTMLElement>(".cos-tile__theme")!.style.backgroundImage).toContain("/skins/xmas/red/kv.webp");
    tile("theme_xmas_night")!.click();
    await flush();
    expect(patches.at(-1)?.theme).toBe("theme_xmas_night");
    expect(document.documentElement.dataset.skin).toBe("night");
    tile("none")!.click();
    await flush();
    expect(patches.at(-1)?.theme).toBe("none");
    expect(document.documentElement.dataset.skin).toBeUndefined();
  });

  it("名字與稱號：預覽用選的樣式", async () => {
    owned = ["name_xmas_frost", "tag_xmas_pick"];
    stored = prefs();
    await mount();
    tab("tag").click();
    await flush();
    tile("tag_xmas_pick")!.click();
    await nextTick();
    expect(el.querySelector(".style-preview__head .community-tag")?.textContent).toContain("Top Pick Author");
    tab("name").click();
    await flush();
    // 限時款寫用到什麼時候；沒有的寫隨哪一張通行證附贈
    expect(tile("name_xmas_frost")!.textContent).toContain("Yours until 1/7, 04:00 (UTC+8)");
    expect(tile("name_xmas_holly_a")!.textContent).toContain("Comes with Premium");
    tile("name_xmas_frost")!.click();
    await nextTick();
    expect(el.querySelector(".style-preview__head .community-name--name_xmas_frost")).not.toBeNull();
  });

  it("頭像來源：連了 Discord 可以換成 Discord 頭像；贊助外框照助力資格", async () => {
    link = { name: "member", state: "synced" };
    await mount();
    tab("frame").click();
    await flush();
    expect(tile("discord")!.getAttribute("aria-disabled")).toBe("true");
    tab("avatar").click();
    await flush();
    expect(tile("none")!.getAttribute("aria-pressed")).toBe("true");
    tile("src:discord")!.click();
    await nextTick();
    expect(el.querySelector(".style-preview__head img")?.getAttribute("src")).toBe("/discord.png");
    await flush();
    expect(patches.at(-1)).toMatchObject({ avatarSource: "discord", avatar: "none" });
    expect(tile("src:discord")!.getAttribute("aria-pressed")).toBe("true");
    tile("none")!.click();
    await flush();
    expect(patches.at(-1)).toMatchObject({ avatarSource: "site", avatar: "none" });
  });

  it("沒連 Discord：頭像分頁沒有 Discord 來源", async () => {
    await mount();
    tab("avatar").click();
    await flush();
    expect(tile("src:discord")).toBeNull();
    expect(tile("none")).not.toBeNull();
  });

  it("預覽模式：沒擁有的主題可以試穿，只套在這台裝置、不存檔", async () => {
    owned = [];
    setXmasMode("preview");
    setOwned([], true);
    localStorage.setItem("hearthroom.skin.preview", "1");
    await mount();
    tab("theme").click();
    await flush();
    const red = tile("theme_xmas_red_a")!;
    expect(red.getAttribute("aria-disabled")).toBeNull();
    expect(red.textContent).toContain(i18n.global.t("style.trial"));
    expect(red.textContent).not.toContain("Premium Lv.1");
    red.click();
    await flush();
    expect(patches).toHaveLength(0);
    expect(document.documentElement.dataset.skin).toBe("red");
    expect(tile("none")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("戴著的主題再點一次：這台裝置沒套就重新套上，不存檔", async () => {
    owned = ["theme_xmas_night"];
    setOwned(owned);
    stored = prefs({ theme: "theme_xmas_night" });
    await mount();
    tab("theme").click();
    await flush();
    expect(document.documentElement.dataset.skin).toBeUndefined();
    tile("theme_xmas_night")!.click();
    await flush();
    expect(patches).toHaveLength(0);
    expect(document.documentElement.dataset.skin).toBe("night");
  });

  it("鎖著但來源不明的格子只寫「尚未擁有」", async () => {
    app = createApp(CosmeticGrid, { slot: "avatar", items: [{ value: "src:discord", owned: false }], worn: "none", name: "Member", lookFor: () => ({ avatarUrl: null, decorationUrl: null, nameStyle: "none", frame: "none" }) }).use(i18n);
    el = document.createElement("div");
    document.body.append(el);
    app.mount(el);
    await nextTick();
    expect(tile("src:discord")!.querySelector(".cos-tile__how")!.textContent).toBe(i18n.global.t("style.locked"));
  });
});
