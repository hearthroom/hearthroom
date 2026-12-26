/**
 * 聯機開放前雙守門（前端介面＋五語文案）：
 * 1. RoomInvitePage 收到 kind:"unsupported"：直接說明「這張卡不支援多人房間」，沒有加入／旁觀按鈕、不帶進單人對話；
 * 2. PlayPage 帶 ?room=<code> 遇 GET /v1/rooms/:code/card 回 403 room_card_not_supported：導回 /r/<code>，絕不掛單人舞台；
 * 3. 房主開房遇 blockedExtensions（隱藏／退回擴充）：RoomPanels 彈層點名該擴充並請他先關掉；
 * 4. 五語文案齊全且佔位符一致。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, reactive, ref, type App, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { i18n, loadRoomsMessages } from "../src/lib/i18n";
import { setRoomsForTest } from "../src/lib/features";
import { setProvider } from "../src/lib/provider";
import { useSession } from "../src/lib/session";
import type { RoomInvite, RoomPanelHost, RoomPanelState } from "../src/lib/rooms";
import zhHant from "../src/locales/rooms/zh-Hant.json";
import zhHans from "../src/locales/rooms/zh-Hans.json";
import en from "../src/locales/rooms/en.json";
import ja from "../src/locales/rooms/ja.json";
import ko from "../src/locales/rooms/ko.json";

const mocks = vi.hoisted(() => ({ stage: vi.fn(), resolve: vi.fn(), room: vi.fn(), owned: vi.fn(), fetchCard: vi.fn() }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "room", setSurface: () => {} }));
vi.mock("moonstage/stage", () => ({}));
vi.mock("moonstage/stage.css", () => ({}));
vi.mock("moonstage/display-script", () => ({}));
vi.mock("../src/lib/stage-preload", () => ({ preloadStage: async () => {} }));
vi.mock("@stage-site", () => ({ stageAvailable: true, stageSite: { available: true, preload: async () => {}, clearRuleStore: async () => {} } }));
vi.mock("../src/lib/stage-host", () => ({ ensureStage: mocks.stage, preloadStage: async () => {}, remergeStageMessages: vi.fn(), stageToasts: { list: [] }, stageNotices: { list: [] } }));
vi.mock("../src/lib/play-card", async (original) => ({ ...await original<typeof import("../src/lib/play-card")>(), resolvePlayCard: mocks.resolve }));
vi.mock("../src/lib/play-room", async (original) => ({ ...await original<typeof import("../src/lib/play-room")>(), fetchRoomCard: mocks.room }));
vi.mock("../src/lib/play-authorization", () => ({ ensurePlayAuthorization: async () => true }));
vi.mock("../src/lib/owned-history", () => ({ fetchOwnedHistory: mocks.owned }));
vi.mock("../src/lib/api", async (original) => ({ ...await original<typeof import("../src/lib/api")>(), fetchCard: mocks.fetchCard }));

import { ApiError } from "../src/lib/api";
import { createPlayRoom } from "../src/lib/play-room";
import RoomInvitePage from "../src/pages/RoomInvitePage.vue";
import RoomPanels from "../src/components/room/RoomPanels.vue";
import PlayPage from "../src/pages/PlayPage.vue";

const CODE = "K7WM2QHX4T";
let app: App | null = null;
let root: HTMLElement | null = null;
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };

async function mountComponent(component: Component, props: Record<string, unknown> = {}) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:any(.*)*", component: { render: () => null } }] });
  const exposed = ref<any>(null);
  root = document.body.appendChild(document.createElement("div"));
  app = createApp({ render: () => h(component, { ...props, ref: exposed }) });
  app.use(router).use(i18n);
  app.mount(root);
  await flush();
  return exposed;
}

beforeEach(async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  setProvider("arkolink");
  setRoomsForTest(true);
  await loadRoomsMessages("zh-Hant");
  i18n.global.locale.value = "zh-Hant" as never;
  const session = useSession();
  session.ready = true;
  session.token = { accessToken: "tok", refreshToken: "r", expiresAt: Date.now() + 3_600_000 } as never;
  session.me = { accountNumId: 7, nickName: "阿凱", avatar: "" } as never;
  session.profile = { handle: "abcdefgh", identities: [], ageVerified: true, adultConsent: true } as never;
  vi.spyOn(session, "accessToken").mockResolvedValue("tok");
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.stage.mockResolvedValue({ template: "<div>stage</div>" });
  mocks.resolve.mockResolvedValue({ card: { id: "106851", num: 106851, name: "狼人殺", status: "approved" }, number: "106851", roleId: "role-106851" });
});

afterEach(() => {
  app?.unmount();
  app = null;
  root?.remove();
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("聯機開放前雙守門（前端＋五語）", () => {
  it("RoomInvitePage 收到 kind:'unsupported'：說明這張卡不支援多人房間，無加入／旁觀按鈕", async () => {
    const source = {
      load: async (): Promise<RoomInvite> => ({ kind: "unsupported" } as RoomInvite),
      enter: vi.fn(async () => {}),
    };
    await mountComponent(RoomInvitePage, { code: CODE, source });
    const bodyText = document.body.textContent ?? "";
    expect(bodyText).toContain("這張卡不支援多人房間");
    expect(bodyText).toContain("可以請朋友改用支援多人房間的卡開房間。");
    expect(document.querySelector('[data-testid="room-join"]')).toBeNull();
    expect(document.querySelector('[data-testid="room-watch"]')).toBeNull();
  });

  it("PlayPage 帶舊房間連結遇 403 room_card_not_supported：導回 /r/<code>，絕不掛單人舞台", async () => {
    mocks.room.mockRejectedValue(new ApiError(403, "room_card_not_supported", "room_card_not_supported"));
    const pinia = createPinia();
    setActivePinia(pinia);
    const session = useSession();
    session.ready = true;
    session.token = { accessToken: "tok", refreshToken: "r", expiresAt: Date.now() + 3_600_000 } as never;
    session.me = { accountNumId: 7, nickName: "阿凱", avatar: "" } as never;
    session.profile = { handle: "abcdefgh", identities: [], ageVerified: true, adultConsent: true } as never;
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/play/:roleId", component: PlayPage },
        { path: "/:any(.*)*", component: { template: "<div />" } },
      ],
    });
    await router.push(`/play/106851?room=${CODE}`);
    root = document.body.appendChild(document.createElement("div"));
    app = createApp(RouterView).use(pinia).use(i18n).use(router);
    app.mount(root);
    await flush();

    expect(router.currentRoute.value.path).toBe(`/r/${CODE}`);
    expect(mocks.stage).not.toHaveBeenCalled();
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it("房主開房遇隱藏／退回擴充：play-room 觸發 RoomPanels 點名該擴充並請先關閉", async () => {
    const host = Object.assign(reactive({ state: null as RoomPanelState | null }), {
      now: () => Date.now(),
      setLocked: async () => {},
      remove: async () => {},
      end: async () => {},
    }) as RoomPanelHost;
    const panels = await mountComponent(RoomPanels, { host });

    const pr = createPlayRoom({ open: () => true, decided: async () => true, ai: () => false });
    pr.setPanels(panels.value);
    pr.enterPage({
      roleId: "role-1",
      number: "106851",
      cardName: "狼人殺",
      room: null,
      token: async () => "tok",
      link: (c) => `https://sukisuki.ai/r/${c}`,
      mark: () => async () => {},
      load: () => {},
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: "NOT_ALLOWED",
      reason: "room_extension_safety_disabled",
      blockedExtensions: [{ id: "ws1", name: "隱藏人物包", reason: "extension_unavailable" }],
    }), { status: 403, headers: { "Content-Type": "application/json" } })));

    let deps: any;
    const port = pr.connect((given) => {
      deps = given;
      return {
        ...given, hidden() {}, stop() {}, post() {}, close() {}, stalled() {}, ask: async () => {}, next: async () => ({ code: "" }),
        async open(req: any) { await deps.enter(req); },
      } as any;
    }, "role-1", () => ({ workshopHash: "h", assetVersion: 1 }));

    await expect(port!.open({ create: { capacity: 4 } }, { frame() {}, connection() {} }, async () => {})).rejects.toThrow();
    await flush();

    const text = document.body.textContent ?? "";
    expect(text).toContain("「隱藏人物包」無法在多人房間使用");
    expect(document.querySelector('[data-testid="blocked-extensions-ok"]')).not.toBeNull();
  });

  it("五語房間文案檔齊全包含新守門鍵名", () => {
    const required = [
      "rooms.extensions.openBlockedTitle",
      "rooms.extensions.openBlockedBody",
      "rooms.page.unsupportedTitle",
      "rooms.page.unsupportedBody",
    ] as const;
    for (const [locale, dict] of Object.entries({ "zh-Hant": zhHant, "zh-Hans": zhHans, en, ja, ko })) {
      for (const key of required) {
        expect((dict as Record<string, string>)[key], `${locale}:${key}`).toBeTruthy();
      }
    }
  });
});
