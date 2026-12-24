/**
 * 組件庫對所有人開放（任務 2026-12-24-component-library-entry）：不跟遊戲專區的開關走、不提遊戲專區；
 * 舊網址轉過來並保留查詢條件；文案另包一份，沒登入的人也載得到，但不帶進遊戲專區的字。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";

vi.mock("../src/lib/oauth", () => ({ restorePersisted: () => null, refresh: async () => null, persist: () => {}, revokeSession: async () => {}, beginLogin: async () => {} }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "components", setSurface: () => {} }));

import { applyLocale, i18n, LOCALE_CODES, loadComponentsMessages } from "../src/lib/i18n";
import { COMPONENTS_PATH, parseSourceInput } from "../src/lib/games";
import { setGamesForTest } from "../src/lib/features";
import { router as siteRouter, surfaceOf } from "../src/router";
import { useSession } from "../src/lib/session";
import CardUsedComponents from "../src/components/CardUsedComponents.vue";
import ComponentsPage from "../src/pages/ComponentsPage.vue";
import ComponentPage from "../src/pages/ComponentPage.vue";
import SourcePage from "../src/pages/SourcePage.vue";
import AddSourceDialog from "../src/components/AddSourceDialog.vue";
import zhHant from "../src/locales/zh-Hant.json";

const flush = async () => { for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
let app: App | null = null;
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); setGamesForTest(null); });
beforeAll(async () => { await applyLocale("zh-Hant"); });

const item = (id: string, kind: string, engine = "dom") => ({ id, version: "1.0.0", kind, engine, rating: "G", title: id, summary: "s", source: "github:hearthroom/components", license: "MIT" });

describe("component library", () => {
  it("resolves the new addresses without the game-zone gate and sends old ones over with their query", async () => {
    for (const path of ["/components", "/en/components/official/dice", "/components/sources/community", "/ja/components/sources/gh/alice/kit", "/components/gh/alice/kit/dice"]) {
      const to = siteRouter.resolve(path);
      expect(to.meta.feature, path).toBeUndefined();
      expect(to.meta.auth, path).toBeUndefined();
      expect(to.meta.componentsMessages, path).toBe(true);
    }
    for (const [from, to] of [
      ["/games/components?kind=ui", "/components?kind=ui"],
      ["/games/components/official/dice", "/components/official/dice"],
      ["/games/components/sources/gh/alice/kit?x=1", "/components/sources/gh/alice/kit?x=1"],
      ["/en/games/components/gh/alice/kit/dice", "/en/components/gh/alice/kit/dice"],
    ] as const) {
      const record = siteRouter.resolve(from).matched.at(-1)!;
      const target = (record.redirect as (to: unknown) => { path: string; query: Record<string, string> })(siteRouter.resolve(from));
      expect(siteRouter.resolve(target).fullPath, from).toBe(to);
    }
    // 遊戲專區本身照舊有門
    expect(siteRouter.resolve("/games").meta.feature).toBe("games");
    expect(surfaceOf("/en/components/official/dice")).toBe("components");
  });

  it("accepts source page links from before and after the move", () => {
    for (const path of ["/components", "/games/components"])
      expect(parseSourceInput(`https://sukisuki.ai${path}/sources/gh/alice/kit`)).toEqual({ owner: "alice", repo: "kit" });
  });

  it("ships its words to everyone without the game-zone copy", async () => {
    for (const code of LOCALE_CODES) {
      await loadComponentsMessages(code);
      const messages = i18n.global.getLocaleMessage(code) as Record<string, string>;
      expect(messages["games.comp.lede"], code).toBeTruthy();
      expect(messages["nav.games"], code).toBeUndefined();
      expect(messages["games.submit.title"], code).toBeUndefined();
    }
  });

  it.each([false, null])("lists for a signed-out visitor with no way into the game zone (games=%s)", async (games) => {
    setGamesForTest(games);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [item("official/dice", "ui")], hasNext: false, offset: 0, limit: 60 })));
    const el = document.createElement("div"); document.body.append(el);
    const pinia = createPinia(); setActivePinia(pinia); useSession(pinia).ready = true as never;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: COMPONENTS_PATH, component: ComponentsPage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
    await router.push(COMPONENTS_PATH);
    app = createApp({ render: () => h(RouterView) }).use(pinia).use(router).use(i18n); app.mount(el); await flush();
    expect(el.querySelector("h1")?.textContent).toBe(zhHant["componentLibrary.title"]);
    expect(el.querySelectorAll(".ctile")).toHaveLength(1);
    expect(el.querySelector('a[href="/games"]')).toBeNull();
    expect(el.textContent).not.toMatch(/遊戲|games\./);
  });

  it("copies one instruction that takes an AI assistant from setup to a checked card", async () => {
    const write = vi.fn(async (_: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [item("official/dice", "ui")], hasNext: false, offset: 0, limit: 60 })));
    const el = document.createElement("div"); document.body.append(el);
    const pinia = createPinia(); setActivePinia(pinia); useSession(pinia).ready = true as never;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: ComponentsPage }] });
    await router.push(COMPONENTS_PATH);
    app = createApp({ render: () => h(RouterView) }).use(pinia).use(router).use(i18n); app.mount(el); await flush();
    const button = el.querySelector<HTMLButtonElement>(".zone-head .btn--primary")!;
    expect(button.textContent?.trim()).toBe("複製給 AI 助手");
    expect(el.querySelectorAll(".btn--primary")).toHaveLength(1);
    button.click(); await flush();
    const text = write.mock.calls[0]![0];
    expect(text).toContain("https://sukisuki.ai/agent-setup.md");
    const steps = ["component search", "component add", "component guide", "component verify", "card check"].map((c) => text.indexOf(`\`hearthroom ${c}\``));
    expect(steps.every((n, i) => n > (steps[i - 1] ?? -1))).toBe(true);
    expect(document.querySelector(".onboard__pop")?.textContent).toContain(text);
  });

  it("shows another source as loading until the session is known, then asks a signed-out reader to sign in", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
    const el = document.createElement("div"); document.body.append(el);
    const pinia = createPinia(); setActivePinia(pinia); const session = useSession(pinia); session.ready = false as never;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/components/sources/gh/:owner/:repo", component: SourcePage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
    await router.push("/components/sources/gh/alice/kit");
    app = createApp({ render: () => h(RouterView) }).use(pinia).use(router).use(i18n); app.mount(el); await flush();
    expect(el.querySelector(".spage__ghosts")).not.toBeNull();
    session.ready = true as never; await flush();
    expect(el.querySelector(".spage__ghosts")).toBeNull();
    expect(el.querySelector(".spage__login")).not.toBeNull();
  });

  it.each([
    ["github_rate_limited", "GitHub"],
    ["source_unreachable", "請確認它是公開的"],
  ])("tells an author adding a source what went wrong: %s", async (code, words) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: code, code }, { status: 503 })));
    const el = document.createElement("div"); document.body.append(el);
    const pinia = createPinia(); setActivePinia(pinia); const session = useSession(pinia);
    session.me = { accountNumId: 1 } as never; session.accessToken = (async () => "tok") as never;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
    await router.push(COMPONENTS_PATH);
    app = createApp({ render: () => h(AddSourceDialog) }).use(pinia).use(router).use(i18n); app.mount(el); await flush();
    const input = document.querySelector<HTMLInputElement>("#addsrc-input")!;
    input.value = "github:alice/kit"; input.dispatchEvent(new Event("input")); await flush();
    document.querySelector("form.addsrc")!.dispatchEvent(new Event("submit", { cancelable: true })); await flush();
    const said = document.querySelector("#addsrc-err")?.textContent ?? "";
    expect(said).toContain(words);
    if (code === "github_rate_limited") expect(said).not.toContain("公開");
    expect(input.value).toBe("github:alice/kit");
  });

  it("says nothing about games when the library is empty", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [], hasNext: false, offset: 0, limit: 60 })));
    const el = document.createElement("div"); document.body.append(el);
    const pinia = createPinia(); setActivePinia(pinia); useSession(pinia).ready = true as never;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: ComponentsPage }] });
    await router.push(COMPONENTS_PATH);
    app = createApp({ render: () => h(RouterView) }).use(pinia).use(router).use(i18n); app.mount(el); await flush();
    expect(el.querySelector(".comps-empty")).not.toBeNull();
    expect(el.querySelector('a[href="/games"]')).toBeNull();
    expect(el.textContent).not.toMatch(/遊戲|games\./);
  });

  it("starts a component page's breadcrumb at the library and checks an ordinary card with a command that works on it", async () => {
    setGamesForTest(false);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...item("official/dice", "ui"), manifest: { id: "official/dice", version: "1.0.0", kind: "ui", engine: "dom" }, versions: [{ version: "1.0.0" }], usingCards: [] })));
    const el = document.createElement("div"); document.body.append(el);
    const pinia = createPinia(); setActivePinia(pinia); useSession(pinia).ready = true as never;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/components/:source(official|community)/:name", component: ComponentPage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
    await router.push("/components/official/dice");
    app = createApp({ render: () => h(RouterView) }).use(pinia).use(router).use(i18n); app.mount(el); await flush();
    const crumb = [...el.querySelectorAll(".crumb a")].map((a) => [a.getAttribute("href"), a.textContent?.trim()]);
    expect(crumb).toEqual([["/components", "組件庫"]]);
    // `game check` 要求卡片宣告成遊戲，一般卡跑了只會報錯
    expect(i18n.global.t("games.cp.get.prompt", { id: "a", version: "1" })).toMatch(/hearthroom component verify.*hearthroom card check/);
    expect(i18n.global.t("games.cp.get.prompt", { id: "a", version: "1" })).not.toContain("game check");
  });

  it.each([
    [{ version: "1.9.11", newer: true }, "社群版 v1.9.11（較新）"],
    [{ version: "1.0.0", newer: false }, "社群版 v1.0.0"],
    [null, null],
  ])("links an official component to its community twin and to where problems are reported (%j)", async (twin, text) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...item("official/dice", "ui"), manifest: { id: "official/dice", version: "1.0.0", kind: "ui", engine: "dom" }, versions: [{ version: "1.0.0" }], usingCards: [],
      issues: "https://github.com/alice/commons/issues",
      readmeBase: { owner: "alice", repo: "commons", commit: "c".repeat(40), dir: "components/dice" }, ...(twin ? { counterpart: { id: "community/dice", source: { kind: "community" }, ...twin } } : {}) })));
    const el = document.createElement("div"); document.body.append(el);
    const pinia = createPinia(); setActivePinia(pinia); useSession(pinia).ready = true as never;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/components/:source(official|community)/:name", component: ComponentPage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
    await router.push("/components/official/dice");
    app = createApp({ render: () => h(RouterView) }).use(pinia).use(router).use(i18n); app.mount(el); await flush();
    const link = el.querySelector('.cp-chips a[href="/components/community/dice"]');
    expect(link?.textContent?.trim() ?? null).toBe(text);
    expect(el.querySelector('a[href="https://github.com/alice/commons/issues"]')?.textContent?.trim()).toBe("回報問題");
    // The code button opens this version's own folder, not the front page of the repository.
    expect(el.querySelector(".cp-act a[target=_blank]")?.getAttribute("href")).toBe(`https://github.com/alice/commons/tree/${"c".repeat(40)}/components/dice`);
  });

  it.each([
    ["template", undefined, false],
    ["template", "dist/harbor.mjs", true],
    ["ui", "dist/index.mjs", true],
  ])("offers the install command only for what the command can install (%s, entry %s)", async (kind, entry, offered) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...item("community/sample", kind), manifest: { id: "community/sample", version: "1.0.0", kind, engine: "none", entry, files: [{ path: "a.mjs", bytes: 2048 }] },
      versions: [{ version: "1.0.0" }], usingCards: [], demoCard: "123", readmeBase: { owner: "alice", repo: "commons", commit: "c".repeat(40), dir: "cards/sample" } })));
    const el = document.createElement("div"); document.body.append(el);
    const pinia = createPinia(); setActivePinia(pinia); useSession(pinia).ready = true as never;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/components/:source(official|community)/:name", component: ComponentPage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
    await router.push("/components/community/sample");
    app = createApp({ render: () => h(RouterView) }).use(pinia).use(router).use(i18n); app.mount(el); await flush();
    expect(el.querySelector(".cp-act a[href='/cards/123']")).not.toBeNull();
    expect(el.querySelector(".cp-act a[target=_blank]")?.getAttribute("href")).toMatch(/\/cards\/sample$/);
    expect(el.querySelector(".cp-get") !== null).toBe(offered);
    expect(el.textContent!.includes("hearthroom component add")).toBe(offered);
    // The listed files are not the whole card, so their count and size would mislead.
    expect(el.textContent!.includes("檔案清單")).toBe(offered);
    expect([...el.querySelectorAll("dt")].some((dt) => dt.textContent === "大小")).toBe(offered);
  });

  it("shows a card's components with words even when the game zone is closed", async () => {
    setGamesForTest(false);
    const el = document.createElement("div"); document.body.append(el);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
    app = createApp(CardUsedComponents, { items: [{ id: "official/dice", title: "擲骰", version: "1.0.0", cover: null }] }).use(router).use(i18n);
    app.mount(el); await flush();
    expect(el.querySelector("h2")?.textContent).toBe("使用的組件");
    expect(el.querySelector("a")?.getAttribute("href")).toBe("/components/official/dice");
    expect(el.textContent).not.toMatch(/games\./);
  });
});
