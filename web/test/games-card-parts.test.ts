/**
 * 遊戲專區（任務 2026-12-14-game-zone-frontend）卡片頁與編輯頁的零件：
 * 卡片磚標籤列的取捨、宣傳圖輪播與全頁檢視、遊戲類型的顯示門檻、編輯頁的類型與宣傳圖排序，
 * 以及 games.* 文案五語齊全（i18n-check 只報覆蓋率不擋，這裡擋新專區漏翻）。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, ref, type App, type Component } from "vue";
import { createPinia, setActivePinia, type Pinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import zhHant from "../src/locales/zh-Hant.json";
import zhHans from "../src/locales/zh-Hans.json";
import en from "../src/locales/en.json";
import ja from "../src/locales/ja.json";
import ko from "../src/locales/ko.json";
import gZhHantZone from "../src/locales/games/zh-Hant.json";
import cZhHant from "../src/locales/components/zh-Hant.json";
import gZhHansZone from "../src/locales/games/zh-Hans.json";
import cZhHans from "../src/locales/components/zh-Hans.json";
import gEnZone from "../src/locales/games/en.json";
import cEn from "../src/locales/components/en.json";
import gJaZone from "../src/locales/games/ja.json";
import cJa from "../src/locales/components/ja.json";
import gKoZone from "../src/locales/games/ko.json";
import cKo from "../src/locales/components/ko.json";
import { i18n, applyLocale, loadGamesMessages } from "../src/lib/i18n";
import { loadGameTags } from "../src/lib/game-tags";
import { fitTagRow } from "../src/lib/tag-row-fit";
import { guideDocUrl, safeContact, sourceReadError } from "../src/lib/games";
import { cliSiteUrl } from "../src/lib/agent-setup";
import { useSession } from "../src/lib/session";
import { renderReadme } from "../src/lib/card-readme";

// 遊戲專區與組件庫各一包，測試併起來看
const gZhHant = { ...cZhHant, ...gZhHantZone };
const gZhHans = { ...cZhHans, ...gZhHansZone };
const gEn = { ...cEn, ...gEnZone };
const gJa = { ...cJa, ...gJaZone };
const gKo = { ...cKo, ...gKoZone };
vi.mock("../src/lib/oauth", () => ({ restorePersisted: () => null, refresh: async () => null, persist: () => {}, revokeSession: async () => {}, beginLogin: async () => {} }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "card", setSurface: () => {} }));

import GameMedia from "../src/components/GameMedia.vue";
import GameGenres from "../src/components/GameGenres.vue";
import GameEditorSection from "../src/components/editor/GameEditorSection.vue";
import ComponentReportDialog from "../src/components/ComponentReportDialog.vue";
import SourcePage from "../src/pages/SourcePage.vue";
import ComponentPage from "../src/pages/ComponentPage.vue";
import enginePhaser from "./fixtures/component-engine-phaser.json";

let app: App | null = null, el: HTMLElement | null = null, pinia: Pinia | null = null;
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); });
async function mount(comp: Component, props: Record<string, unknown>) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
  el = document.createElement("div"); document.body.append(el);
  pinia = createPinia(); setActivePinia(pinia);
  app = createApp(comp, props).use(pinia).use(router).use(i18n);
  app.mount(el); await nextTick(); await nextTick();
  return el;
}
beforeAll(async () => { await applyLocale("zh-Hant"); await loadGamesMessages("zh-Hant"); await loadGameTags(); });

describe("tag row fit", () => {
  const plus = () => 30;
  it("keeps every tag when they fit, with no +N", () => {
    expect(fitTagRow([40, 40, 40], 200, 4, 0, plus)).toEqual({ shown: 3, hidden: 0, shrinkFirst: false });
  });
  it("drops whole tags from the end into +N, counting the room +N itself takes", () => {
    // 3 顆 128 放不下 120；2 顆 + gap + 「+1」= 40+4+40+4+30 = 118
    expect(fitTagRow([40, 40, 40], 120, 4, 0, plus)).toEqual({ shown: 2, hidden: 1, shrinkFirst: false });
  });
  it("adds tags already outside the candidates to +N", () => {
    expect(fitTagRow([40], 200, 4, 3, plus)).toEqual({ shown: 1, hidden: 3, shrinkFirst: false });
  });
  it("shrinks the last ordinary tag with an ellipsis instead of hiding it", () => {
    expect(fitTagRow([200, 40], 100, 4, 0, plus)).toEqual({ shown: 1, hidden: 1, shrinkFirst: true });
  });
  it("never shrinks a pinned game mark", () => {
    expect(fitTagRow([200, 40], 100, 4, 0, plus, true).shrinkFirst).toBe(false);
  });
});

describe("promo media", () => {
  const images = ["/a.png", "/b.png", "/c.png"];
  it("shows count, arrows and one thumb per image, the first marked current", async () => {
    const root = await mount(GameMedia, { images });
    expect(root.querySelector(".media__count")?.textContent?.trim()).toBe("1 / 3");
    expect(root.querySelectorAll(".media__arrow")).toHaveLength(2);
    const thumbs = [...root.querySelectorAll(".media__thumb")];
    expect(thumbs.map((t) => t.getAttribute("aria-current"))).toEqual(["true", "false", "false"]);
  });
  it("a single image has no count, arrows or thumbs", async () => {
    const root = await mount(GameMedia, { images: ["/only.png"] });
    expect(root.querySelector(".media__count")).toBeNull();
    expect(root.querySelector(".media__arrow")).toBeNull();
    expect(root.querySelector(".media__thumbs")).toBeNull();
  });
  it("opens the viewer on the clicked image, steps with arrow keys, and returns focus on Escape", async () => {
    const root = await mount(GameMedia, { images });
    const second = root.querySelectorAll<HTMLButtonElement>(".media__item")[1];
    second.focus(); second.click(); await nextTick(); await nextTick();
    const lb = document.querySelector<HTMLElement>(".lb")!;
    expect(lb.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement?.classList.contains("lb__close")).toBe(true);
    expect(lb.querySelector<HTMLImageElement>(".lb__img")!.getAttribute("src")).toBe("/b.png");
    lb.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); await nextTick();
    expect(lb.querySelector<HTMLImageElement>(".lb__img")!.getAttribute("src")).toBe("/c.png");
    lb.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); await nextTick();
    expect(lb.querySelector<HTMLImageElement>(".lb__img")!.getAttribute("src")).toBe("/a.png");
    lb.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await nextTick();
    expect(document.querySelector(".lb")).toBeNull();
    expect(document.activeElement).toBe(second);
  });
});

describe("promo media grid (review page)", () => {
  it("shows numbered cells in the author's order that open the same viewer, with no carousel", async () => {
    const root = await mount(GameMedia, { images: ["/a.png", "/b.png"], layout: "grid" });
    const cells = [...root.querySelectorAll<HTMLButtonElement>(".media__cell")];
    expect(cells.map((c) => c.querySelector(".media__n")?.textContent)).toEqual(["1", "2"]);
    expect(cells.map((c) => c.querySelector("img")?.getAttribute("src"))).toEqual(["/a.png", "/b.png"]);
    expect(root.querySelector(".media__track, .media__thumbs, .media__arrow")).toBeNull();
    cells[1].click(); await nextTick(); await nextTick();
    expect(document.querySelector(".lb img")?.getAttribute("src")).toBe("/b.png");
  });
});

describe("game genres on the card page", () => {
  it("shows author picks and tags with 3+ votes, most votes first, at most 5, own votes marked", async () => {
    const votes = [
      { id: 19, votes: 12, author: true, mine: false },
      { id: 492, votes: 2, author: false, mine: true },   // 未達門檻、不是作者選的：不出現在卡片頁
      { id: 1625, votes: 1, author: true, mine: false },  // 作者選的：票少也出現
      { id: 3959, votes: 7, author: false, mine: true },
      { id: 21, votes: 6, author: false, mine: false },
      { id: 122, votes: 5, author: false, mine: false },
      { id: 597, votes: 4, author: false, mine: false },
    ];
    const root = await mount(GameGenres, { cardId: "701", votes, state: { canVote: true, limit: 5 }, adult: false });
    const chips = [...root.querySelectorAll<HTMLAnchorElement>(".genres__chip")];
    expect(chips).toHaveLength(5);
    expect(chips[0].textContent?.trim()).toBe("動作");
    expect(chips.map((c) => c.getAttribute("href"))).not.toContain("/games?gtag=492");
    expect(chips.filter((c) => c.classList.contains("genres__chip--mine")).map((c) => c.getAttribute("href"))).toEqual(["/games?gtag=3959"]);
  });
  it("hides adult tags unless adult content is visible", async () => {
    const catalog = await loadGameTags();
    const adultId = catalog.tags.find((t) => t.adult)!.id;
    const votes = [{ id: adultId, votes: 9, author: true, mine: false }];
    expect((await mount(GameGenres, { cardId: "701", votes, state: null, adult: false })).querySelectorAll(".genres__chip")).toHaveLength(0);
    app?.unmount(); el?.remove();
    expect((await mount(GameGenres, { cardId: "701", votes, state: null, adult: true })).querySelectorAll(".genres__chip")).toHaveLength(1);
  });
});

/** 登入狀態：假的帳號與 token，只給要送出的元件用 */
function signIn() {
  const session = useSession(pinia!);
  session.me = { accountNumId: 1 } as never;
  session.accessToken = (async () => "t") as never;
}
const flush = async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); await nextTick(); } };

describe("genre vote across a card change", () => {
  it("drops a vote result that comes back after the page moved to another card", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => { answer = r; })));
    const card = ref("701");
    const votesB = [{ id: 19, votes: 9, author: true, mine: false }];
    const Host = defineComponent(() => () => h(GameGenres, { cardId: card.value, votes: card.value === "701" ? [] : votesB, state: { canVote: true, limit: 5 }, adult: false }));
    const root = await mount(Host, {});
    signIn();
    root.querySelector<HTMLButtonElement>(".genres .btn")!.click(); await flush();
    document.querySelector<HTMLButtonElement>(".gpick__item")!.click(); await flush();
    card.value = "702"; await flush();
    answer(new Response(JSON.stringify({ gameTagVotes: [{ id: 21, votes: 1, author: false, mine: true }], gameVote: { canVote: true, limit: 5 } }), { status: 200, headers: { "Content-Type": "application/json" } }));
    await flush();
    expect([...root.querySelectorAll<HTMLAnchorElement>(".genres__chip")].map((c) => c.getAttribute("href"))).toEqual(["/games?gtag=19"]);
  });
});

describe("component report dialog", () => {
  it("moves focus to Close after sending, so Esc and Tab keep working", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 201 })));
    await mount(ComponentReportDialog, { component: "community/x", source: "github:o/r", version: "1.0.0" });
    signIn();
    document.querySelector<HTMLInputElement>("input[name=creport-reason]")!.click(); await flush();
    document.querySelector<HTMLButtonElement>(".modal__actions .btn--primary")!.click(); await flush();
    expect(document.querySelector(".creport__done")).not.toBeNull();
    expect(document.activeElement?.textContent?.trim()).toBe(String(i18n.global.t("dialog.close")));
    expect(JSON.parse(String((fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0][1].body)).source).toBe("github:o/r");
  });
});

describe("source README relative paths", () => {
  const C = "0123456789abcdef0123456789abcdef01234567";
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
  const srcs = (html: string) => [...html.matchAll(/src="([^"]+)"/g)].map((m) => m[1]);
  it("points a root README's relative link and image at that commit on GitHub", () => {
    const html = renderReadme("[規則](docs/rules.md#submit) ![圖](./shot.png)", { owner: "alice", repo: "pixel-kit", commit: C });
    expect(hrefs(html)).toEqual([`https://github.com/alice/pixel-kit/blob/${C}/docs/rules.md#submit`]);
    expect(srcs(html)).toEqual([`https://raw.githubusercontent.com/alice/pixel-kit/${C}/shot.png`]);
  });
  it("resolves a component README against its folder, and / against the repository root", () => {
    const base = { owner: "alice", repo: "pixel-kit", commit: C, dir: "components/dice/" };
    const html = renderReadme("[範例](examples/a.md) [上層](../shared.md) [根](/LICENSE) ![骰](img/d6.png)", base);
    expect(hrefs(html)).toEqual([
      `https://github.com/alice/pixel-kit/blob/${C}/components/dice/examples/a.md`,
      `https://github.com/alice/pixel-kit/blob/${C}/components/shared.md`,
      `https://github.com/alice/pixel-kit/blob/${C}/LICENSE`,
    ]);
    expect(srcs(html)).toEqual([`https://raw.githubusercontent.com/alice/pixel-kit/${C}/components/dice/img/d6.png`]);
  });
  it("leaves absolute links, in-page anchors and card READMEs (no base) alone", () => {
    const base = { owner: "alice", repo: "pixel-kit", commit: C };
    expect(hrefs(renderReadme("[a](https://example.com/x) [b](#install) [c](mailto:a@b.dev)", base)))
      .toEqual(["https://example.com/x", "#install", "mailto:a@b.dev"]);
    expect(srcs(renderReadme("![x](shot.png)"))).toEqual([]);   // 卡片介紹：相對圖照舊不畫
    expect(hrefs(renderReadme("[r](docs/a.md)"))).toEqual(["docs/a.md"]);
  });
});

describe("source read errors", () => {
  it("tells the user to remove and re-add a renamed source, with no retry", () => {
    expect(sourceReadError("source_changed")).toEqual({ key: "games.src.err.changed", retry: false });
    expect(sourceReadError("github_rate_limited").retry).toBe(true);
  });
});

describe("source contact link", () => {
  it("keeps https and mailto, drops every other scheme", () => {
    expect(safeContact("https://example.com/me/")).toEqual({ href: "https://example.com/me/", label: "example.com/me" });
    expect(safeContact("mailto:a@b.dev")).toEqual({ href: "mailto:a@b.dev", label: "a@b.dev" });
    expect(safeContact("javascript:alert(1)")).toBeNull();
    expect(safeContact(" JavaScript:alert(1)")).toBeNull();
    expect(safeContact("http://example.com")).toBeNull();
    expect(safeContact("data:text/html,x")).toBeNull();
    expect(safeContact("example.com")).toBeNull();
    expect(safeContact(undefined)).toBeNull();
  });
});

describe("editor game section", () => {
  const base = { tags: [19, 492], images: ["/a.png", "/b.png", "/c.png"], adult: false, tagsAlert: false, badImage: null };
  it("moves an image one step and disables the outward button at each end", async () => {
    const moved: string[][] = [];
    const root = await mount(GameEditorSection, { ...base, "onUpdate:images": (v: string[]) => moved.push(v) });
    expect(root.querySelector<HTMLButtonElement>('[data-promo-move="0:-1"]')!.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('[data-promo-move="2:1"]')!.disabled).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-promo-move="0:1"]')!.click();
    expect(moved).toEqual([["/b.png", "/a.png", "/c.png"]]);
  });
  it("removes a genre from its chip and marks the empty list when the save was refused", async () => {
    const sent: number[][] = [];
    const root = await mount(GameEditorSection, { ...base, "onUpdate:tags": (v: number[]) => sent.push(v) });
    root.querySelector<HTMLButtonElement>(".game-edit__chip")!.click();
    expect(sent).toEqual([[492]]);
    app?.unmount(); el?.remove();
    const empty = await mount(GameEditorSection, { ...base, tags: [], tagsAlert: true });
    expect(empty.querySelector("#game-genre-err")?.textContent).toBe("至少選一個遊戲類型");
    expect(empty.querySelector("[data-game-genres] button.btn")!.getAttribute("aria-describedby")).toBe("game-genre-err");
  });
  it("marks the refused image by its address, wherever it now sits", async () => {
    const root = await mount(GameEditorSection, { ...base, images: ["/c.png", "/a.png", "/b.png"], badImage: { src: "/b.png", message: "第 3 張宣傳圖不是 PNG、JPEG 或 WebP" } });
    const tiles = [...root.querySelectorAll(".pt")];
    expect(tiles.map((t) => t.classList.contains("pt--bad"))).toEqual([false, false, true]);
    expect(tiles[2].querySelector(".pt__err")?.textContent).toContain("WebP");
  });
  // 2026-12-16：網頁投稿的人沒有 CLI；沒有宣傳圖時只說選填（game-definition-and-intake ui.md §3.3）
  it("only says promo images are optional when there are none", async () => {
    const root = await mount(GameEditorSection, { ...base, images: [] });
    expect(root.querySelector(".ptgrid")).toBeNull();
    expect(root.querySelector("[data-game-promo] .notice")).toBeNull();
    expect(root.querySelector("[data-game-promo]")?.textContent).toContain("宣傳圖不是必填。");
    expect(root.querySelector("[data-game-promo]")?.textContent).not.toContain("CLI");
  });
});

describe("guide links", () => {
  it("are shown now that the docs site is live, and can still be switched off", () => {
    expect(guideDocUrl("games", "zh-Hant", undefined, undefined, "sukisuki.ai")).toBe("https://cli.sukisuki.ai/zh-Hant/guides/games/");
    expect(guideDocUrl("games", "zh-Hant", undefined, false, "sukisuki.ai")).toBeNull();
  });
  it("point to the docs site per language, English without a prefix, with section anchors", () => {
    expect(guideDocUrl("games", "zh-Hant", undefined, true, "hearthroom.club")).toBe("https://cli.hearthroom.club/zh-Hant/guides/games/");
    expect(guideDocUrl("games", "en", undefined, true, "hearthroom.club")).toBe("https://cli.hearthroom.club/guides/games/");
    expect(guideDocUrl("sources", "ja", "create", true, "hearthroom.club")).toBe("https://cli.hearthroom.club/ja/guides/sources/#create");
    expect(guideDocUrl("sources", "ko", "submit", true, "hearthroom.club")).toBe("https://cli.hearthroom.club/ko/guides/sources/#submit");
  });
  it("stay on the domain the visitor is using", () => {
    expect(guideDocUrl("games", "zh-Hant", undefined, true, "sukisuki.ai")).toBe("https://cli.sukisuki.ai/zh-Hant/guides/games/");
    expect(guideDocUrl("games", "en", undefined, true, "www.sukisuki.pro")).toBe("https://cli.sukisuki.pro/guides/games/");
    expect(guideDocUrl("sources", "ja", "create", true, "sukisuki.chat")).toBe("https://cli.sukisuki.chat/ja/guides/sources/#create");
  });
});

describe("games copy", () => {
  it("every games.* key exists in all five languages", () => {
    const games = { zhHans: gZhHans, en: gEn, ja: gJa, ko: gKo } as Record<string, Record<string, string>>;
    const main = { zhHans, en, ja, ko } as Record<string, Record<string, string>>;
    const gameKeys = Object.keys(gZhHant);
    const promoKeys = Object.keys(zhHant).filter((k) => k.startsWith("error.validateReject.promoImage"));
    expect(gameKeys.length).toBeGreaterThan(100);
    for (const code of Object.keys(games)) {
      expect(gameKeys.filter((k) => !games[code]![k]?.trim()), code).toEqual([]);
      expect(promoKeys.filter((k) => !main[code]![k]?.trim()), code).toEqual([]);
    }
  });

  it("keeps the games zone copy out of the main language files (non-members never download it)", () => {
    for (const [code, file] of Object.entries({ zhHant, zhHans, en, ja, ko }) as [string, Record<string, string>][]) {
      expect(Object.keys(file).filter((k) => k.startsWith("games.") || k === "nav.games"), code).toEqual([]);
    }
    expect(Object.keys(gZhHant).every((k) => k.startsWith("games.") || k === "nav.games")).toBe(true);
  });
});

describe("source page when an added source was renamed upstream", () => {
  it("asks to remove and re-add, offers Remove, and no retry", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ error: "source_changed" }), { status: 409, headers: { "content-type": "application/json" } });
    }));
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/components/sources/gh/:owner/:repo", component: SourcePage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
    el = document.createElement("div"); document.body.append(el);
    pinia = createPinia(); setActivePinia(pinia);
    signIn();
    useSession(pinia).ready = true as never;
    await router.push("/components/sources/gh/alice/pixel-kit");
    app = createApp({ render: () => h(defineComponent({ setup: () => () => h(SourcePage) })) }).use(pinia).use(router).use(i18n);
    app.mount(el); await flush(); await flush();
    expect(calls.some((u) => u.includes("/me/component-sources/alice/pixel-kit"))).toBe(true);
    const alert = el.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(gZhHant["games.src.err.changed"]);
    expect(alert?.textContent).not.toContain(zhHant["home.retry"]);
    const buttons = [...el.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(buttons).toContain(gZhHant["games.src.remove"]);
  });
});

describe("component page: how to add it to a card", () => {
  it("switches between the CLI command and the AI assistant prompt", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(enginePhaser), { status: 200, headers: { "content-type": "application/json" } })));
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/components/:source(official|community)/:name", component: ComponentPage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
    el = document.createElement("div"); document.body.append(el);
    pinia = createPinia(); setActivePinia(pinia);
    signIn();
    useSession(pinia).ready = true as never;
    await router.push("/components/official/engine-phaser");
    app = createApp({ render: () => h(defineComponent({ setup: () => () => h(ComponentPage) })) }).use(pinia).use(router).use(i18n);
    app.mount(el); await flush(); await flush();
    const tabs = () => [...el.querySelectorAll('.cp-get [role="tab"]')] as HTMLButtonElement[];
    const panel = () => el.querySelector('.cp-get [role="tabpanel"]')?.textContent ?? "";
    expect(tabs().map((b) => b.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(panel()).toContain("hearthroom");
    // 「還沒有 CLI？安裝」跟著訪客正在用的網域（這裡是測試環境的主網域）
    expect(el.querySelector<HTMLAnchorElement>('.cp-get .hint a')?.href).toBe(cliSiteUrl());
    tabs()[1]!.click(); await flush();
    expect(tabs().map((b) => b.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    expect(panel()).toContain(enginePhaser.id);
    expect(panel()).not.toMatch(/^hearthroom /);
    tabs()[0]!.click(); await flush();
    expect(tabs().map((b) => b.getAttribute("aria-selected"))).toEqual(["true", "false"]);
  });
});

describe("component page: switching language keeps the chosen version", () => {
  it("asks for the same version after the language prefix changes", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      asked.push(String(url));
      const version = new URL(String(url), "https://x.test").searchParams.get("version") ?? "1.1.1";
      return new Response(JSON.stringify({ ...enginePhaser, version }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:locale(zh-Hans|en|ja|ko)?/components/:source(official|community)/:name", component: ComponentPage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
    el = document.createElement("div"); document.body.append(el);
    pinia = createPinia(); setActivePinia(pinia);
    signIn();
    useSession(pinia).ready = true as never;
    await router.push("/components/official/engine-phaser");
    app = createApp({ render: () => h(defineComponent({ setup: () => () => h(ComponentPage) })) }).use(pinia).use(router).use(i18n);
    app.mount(el); await flush(); await flush();
    const select = el.querySelector(".pillsel select") as HTMLSelectElement;
    select.value = "1.0.0"; select.dispatchEvent(new Event("change")); await flush(); await flush();
    expect(asked.at(-1)).toContain("version=1.0.0");
    await applyLocale("en");
    await router.push("/en/components/official/engine-phaser"); await flush(); await flush();
    await applyLocale("zh-Hant");
    const last = new URL(asked.at(-1)!, "https://x.test");
    expect(last.searchParams.get("lang")).toBe("en");
    expect(last.searchParams.get("version")).toBe("1.0.0");
  });
});


describe("component page: README of an official component", () => {
  async function open(body: Record<string, unknown>) {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...enginePhaser, ...body }), { status: 200, headers: { "content-type": "application/json" } })));
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/components/:source(official|community)/:name", component: ComponentPage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
    el = document.createElement("div"); document.body.append(el);
    pinia = createPinia(); setActivePinia(pinia);
    useSession(pinia).ready = true as never;
    await router.push("/components/official/engine-phaser");
    app = createApp({ render: () => h(defineComponent({ setup: () => () => h(ComponentPage) })) }).use(pinia).use(router).use(i18n);
    app.mount(el); await flush(); await flush();
    return el.querySelector(".cp-readme");
  }
  const base = { owner: "hearthroom", repo: "components", commit: "a".repeat(40), dir: "engine-phaser" };

  it("shows the README in the visitor's language, images included, without a fallback note", async () => {
    const box = await open({ readme: "# 用法\n\n![圖](shot.png)", readmeLang: "zh-Hant", readmeBase: base });
    expect(box?.textContent).toContain("用法");
    expect(box?.querySelector("img")?.getAttribute("src")).toContain(`${base.commit}/engine-phaser/shot.png`);
    expect(box?.getAttribute("lang")).toBe("zh-Hant");
    expect(el!.querySelector(".cp-readme-note")).toBeNull();
    // 遊戲接口只認五語代碼；送 zh 會被當成不認得的語言而退回英文
    const url = new URL(String(vi.mocked(fetch).mock.calls.find(([u]) => String(u).includes("/components/official/"))?.[0]), "http://x");
    expect(url.searchParams.get("lang")).toBe("zh-Hant");
  });

  it("says the visitor's language is missing when only the default README exists", async () => {
    const box = await open({ readme: "# Usage", readmeLang: "default", readmeBase: base });
    expect(box?.textContent).toContain("Usage");
    expect(box?.getAttribute("lang")).toBe("en");
    expect(el!.querySelector(".cp-readme-note")?.textContent).toBe(i18n.global.t("games.cp.readme.fallback", { language: "繁體中文" }));
  });

  it("shows no README section when the component has none", async () => {
    expect(await open({ readme: null, readmeLang: null })).toBeNull();
    expect(el!.textContent).not.toContain(gZhHant["games.src.readme.title"]);
  });
});

describe("component catalogue: load failure", () => {
  it("says what failed and offers a retry, without a second line repeating the button", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "internal" }), { status: 500, headers: { "content-type": "application/json" } })));
    const ComponentsPage = (await import("../src/pages/ComponentsPage.vue")).default;
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/components", component: ComponentsPage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
    el = document.createElement("div"); document.body.append(el);
    pinia = createPinia(); setActivePinia(pinia);
    useSession(pinia).ready = true as never;
    await router.push("/components");
    app = createApp({ render: () => h(defineComponent({ setup: () => () => h(ComponentsPage) })) }).use(pinia).use(router).use(i18n);
    app.mount(el); await flush(); await flush(); await flush();
    const alert = el.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(gZhHant["games.comp.error.title"]);
    expect([...alert!.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual([zhHant["home.retry"]]);
    expect(alert!.querySelectorAll("p").length).toBe(1);
  });
});
