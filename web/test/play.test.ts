/**
 * /play/:roleId：舞台套件當成普通元件掛進站內。
 *
 * 套件本身（stage/）有自己的測試；這裡只驗接線：套件是動態載入、只裝一次、拿到的是本站的
 * token 與 API 位址、畫布收到路由上的 roleId、卡片頁的「開始對話」是站內連結。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { useSession } from "../src/lib/session";

const {recordConversation,clearLibraryCache} = vi.hoisted(() => ({recordConversation:vi.fn(async () => {}),clearLibraryCache:vi.fn()}));
const workshop = vi.hoisted(() => ({
  fetchCardWorkshop: vi.fn(async () => ({ allowNew: true, items: [] })),
  fetchPolicy: vi.fn(async () => { throw Object.assign(new Error("forbidden"), { status: 403 }); }),
}));
vi.mock("../src/lib/workshop", async original => ({ ...await original<typeof import("../src/lib/workshop")>(), ...workshop }));
vi.mock('../src/lib/library', () => ({
  recordConversation, clearLibraryCache,
  libraryRequest: vi.fn(async () => ({ cardNumber: 100009, provider: 'arkolink', roleId: 'role-9' })),
}));
vi.mock('../src/lib/owned-history',()=>({fetchOwnedHistory:async(_provider:string,id:string)=>({conversationId:id,roleId:'role-9',canGenerate:true,title:'Owned history'})}));
vi.mock('../src/lib/play-authorization',()=>({ensurePlayAuthorization:async()=>true}));
const installMoonStage = vi.fn(async () => {});
const mergeStageMessages = vi.fn();
const MoonStage = defineComponent({
  name: "MoonStage",
  props: { roleId: { type: String, default: "" }, resumeConversationId: String, wsTrial: String, wsOpening: String },
  setup: (props) => () => h("div", { class: "stage-stub", "data-role": props.roleId, "data-resume": props.resumeConversationId, "data-ws-trial": props.wsTrial, "data-ws-opening": props.wsOpening }, "stage"),
});
vi.mock("moonstage/stage", () => ({
  installMoonStage,
  mergeStageMessages,
  browserHost: (o: Record<string, unknown>) => ({ storage: {}, clipboard: {}, events: { on: vi.fn() }, scrollTo() {}, ...o }),
  MoonStage,
}));
vi.mock("moonstage/stage.css", () => ({}));
vi.mock("../src/lib/api", () => ({
  fetchCard: vi.fn(async (id:string) => ({id:`10000${id.slice(-1)}`,num:Number(`10000${id.slice(-1)}`)})),
  fetchCardPlatforms: vi.fn(async (id:string) => [{provider:"arkolink",roleId:`role-${id.slice(-1)}`,playable:true}]),
  fetchMe: vi.fn(async () => ({ accountNumId: 1, nickName: "測試", avatar: "" })),
  fetchWallet: vi.fn(async () => ({ score: 0, tempScore: 0, plans: [] })),
  fetchSiteMe: vi.fn(async () => ({ handle: "abcdefgh", memberSince: 0, reviewer: false, identities: [] })),
  setNsfwViewer: () => {},
  setLoginViewer: () => {},
  setViewerHiddenTags: () => {},
  fetchCardSaves: vi.fn(async () => ({})),
  putCardSave: vi.fn(async () => {}),
  deleteCardSave: vi.fn(async () => {}),
  fetchReviewDetail: vi.fn(),
}));
import { fetchCard, fetchReviewDetail } from "../src/lib/api";
import { settleAdultAsk } from "../src/lib/adult-ask";

let app: App | null = null;
let router: Router;
let root: HTMLElement;
const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};

async function mount(path: string, stage = true) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSession();
  session.token = { accessToken: "tok-1", refreshToken: "r", expiresAt: Date.now() + 3600_000 } as never;
  session.me = { accountNumId: 1, nickName: "測試", avatar: "" } as never;
  const { default: PlayPage } = await import("../src/pages/PlayPage.vue");
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/play/:roleId", component: PlayPage, meta: { auth: true, bare: true } },
      { path: "/cards/:id", component: { template: "<div class='card-stub' />" } },
      { path: "/", component: { template: "<div />" } },
    ],
  });
  await router.push(path);
  await router.isReady();
  root = document.createElement("div");
  document.body.appendChild(root);
  app = createApp({ template: "<RouterView />" }).use(pinia).use(i18n).use(router);
  app.mount(root);
  // 套件是動態載入的（三個 import 串起來），冷的 CI 主機上固定等幾個 tick 不夠，等到畫布真的掛上為止
  if (stage) await waitForStage();
  await flush();
}

const waitForStage = (role?: string) =>
  vi.waitFor(() => {
    const stub = root.querySelector<HTMLElement>(".stage-stub");
    if (!stub || (role && stub.dataset.role !== role)) throw new Error("stage not mounted yet");
  }, { timeout: 10_000, interval: 20 });

beforeEach(() => {
  installMoonStage.mockClear();
  mergeStageMessages.mockClear();
});
afterEach(() => {
  app?.unmount();
  app = null;
  root?.remove();
});

describe("/play/:roleId", () => {

  it("審核試玩沒領著（或領取過了時效）：說要回審核頁重新領取，按鈕帶回審核頁，不說「稍後再試」", async () => {
    // 跟 lib/api 的 ApiError 一樣：伺服器原文在 code，message 已經是在地化的「請求失敗」
    vi.mocked(fetchReviewDetail).mockRejectedValueOnce(Object.assign(new Error(i18n.global.t("state.requestFailed")), { status: 409, code: "claim this submission first" }));
    await mount("/play/100221?review=s-1", false);
    await vi.waitFor(() => expect(root.textContent).toContain(i18n.global.t("play.claimFirst")));
    expect(root.textContent).not.toContain(i18n.global.t("play.loadFailed"));
    const back = [...root.querySelectorAll("a")].find((a) => a.textContent?.trim() === i18n.global.t("play.backToReview"));
    expect(back?.getAttribute("href")).toBe("/review/s-1");
  });

  it("審核這輪已結束：講結束了，一樣帶回審核頁", async () => {
    vi.mocked(fetchReviewDetail).mockRejectedValueOnce(Object.assign(new Error(i18n.global.t("state.requestFailed")), { status: 410, code: "review no longer active" }));
    await mount("/play/100221?review=s-2", false);
    await vi.waitFor(() => expect(root.textContent).toContain(i18n.global.t("review.inactive")));
    expect([...root.querySelectorAll("a")].some((a) => a.getAttribute("href") === "/review/s-2")).toBe(true);
  });

  it("動態載入套件、以本站的 token 與 API 位址安裝，畫布拿到路由上的 roleId", async () => {
    await mount("/play/role-9");
    expect(installMoonStage).toHaveBeenCalledTimes(1);
    const [, options] = installMoonStage.mock.calls[0] as unknown as [unknown, { auth: { getAccessToken(): Promise<string | null> }; api: { base: string }; host: { ui: { toast(t: string): void } } }];
    const host = options.host as typeof options.host & { workshopWindow?: { allowed(roleId: string): boolean } };
    expect(host.workshopWindow?.allowed("role-9")).toBe(true);
    expect(host.workshopWindow?.allowed("another-role")).toBe(false);
    expect(workshop.fetchPolicy).not.toHaveBeenCalled();
    expect(recordConversation).not.toHaveBeenCalled();
    const handler = (options.host as any).events.on.mock.calls.find((call: any[]) => call[0] === 'updateConversationId')?.[1];
    await handler?.({conversationId:'empty-conversation'});
    expect(recordConversation).not.toHaveBeenCalled();
    const activity = (options.host as any).events.on.mock.calls.find((call: any[]) => call[0] === 'conversationActivity')?.[1];
    expect(activity).toBeTypeOf('function');
    await activity({roleId:'role-9',conversationId:'played-conversation'});
    expect(recordConversation).toHaveBeenLastCalledWith('tok-1','arkolink','role-9','played-conversation');
    recordConversation.mockClear();
    await handler?.({conversationId:'new-empty-conversation'});
    expect(recordConversation).not.toHaveBeenCalled();
    await activity({roleId:'previous-role',conversationId:'late-conversation'});
    expect(recordConversation).not.toHaveBeenCalled();
    expect(options.api.base).toMatch(/^https?:\/\//);
    await expect(options.auth.getAccessToken()).resolves.toBe("tok-1");
    // 畫布送訊息前看的是登入的人：宿主要把 session 裡的人交出去
    expect((options.auth as { user?: { id: string } }).user).toEqual({ id: "1", nickName: "測試", avatar: "" });
    const stub = root.querySelector<HTMLElement>(".stage-stub");
    expect(stub?.dataset.role).toBe("role-9");
    // 卡片要開分級較高的作者 DLC：開的是網站現有的聲明窗；取消、離開頁面都算沒有確認
    const confirmAdult = (options.host as unknown as { confirmAdult(): Promise<boolean> }).confirmAdult;
    const cancelled = confirmAdult();
    await flush();
    const consent = document.querySelector<HTMLElement>('[aria-labelledby="adult-consent-title"]');
    expect(consent?.textContent).toContain(i18n.global.t("workshop.age.gateNote"));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await expect(cancelled).resolves.toBe(false);
    await flush();
    expect(document.querySelector('[aria-labelledby="adult-consent-title"]')).toBeNull();
    const confirmed = confirmAdult();
    settleAdultAsk(true);
    await expect(confirmed).resolves.toBe(true);
    // 舞台丟出來的提示畫在頁面上
    options.host.ui.toast("已複製");
    await flush();
    expect(root.textContent).toContain("已複製");
  });

  it("套件只裝一次：換卡再進來不重裝（安裝狀態跨測試共用，所以比的是前後差值）", async () => {
    await mount("/play/role-1");
    const installs = installMoonStage.mock.calls.length;
    await router.push("/play/role-2");
    await waitForStage("role-2");
    expect(installMoonStage.mock.calls.length).toBe(installs);
    expect(root.querySelector<HTMLElement>(".stage-stub")?.dataset.role).toBe("role-2");
  });
  it.each(['?provider=arkolink', '?resume=local-resume&provider=arkolink'])(
    'keeps the current player mounted when an overlay pop revisits the same route: %s',
    async (query) => {
      await mount(`/play/100009${query}`);
      const player = root.querySelector('.stage-stub');
      expect(player).not.toBeNull();
      // A same-document overlay traversal gives Vue Router a new route object,
      // with the same card and query values. The player's local state must survive.
      await router.replace({
        path: router.currentRoute.value.path,
        query: { ...router.currentRoute.value.query },
        force: true,
      });
      await flush();
      expect(root.querySelector('.stage-stub')).toBe(player);
    },
  );
  it('passes the exact verified save to the player on each re-entry and clears it for a plain card link', async () => {
    await mount('/play/100009?resume=selected-save');
    const stage = () => root.querySelector<HTMLElement>('.stage-stub');
    expect(stage()?.dataset.resume).toBe('selected-save');
    await router.push('/');
    await router.push('/play/100009?resume=selected-save');
    await waitForStage('role-9');
    expect(stage()?.dataset.resume).toBe('selected-save');
    await router.push('/play/100009');
    await vi.waitFor(() => {
      expect(stage()).not.toBeNull();
      expect(stage()?.dataset.resume).toBeUndefined();
    });
  });
  it('mounts a polite toast region before messages arrive and marks errors as alerts', async () => {
    await mount('/play/100221');
    expect(root.querySelector('.play__toasts')?.getAttribute('aria-live')).toBe('polite');
    const { pushStageToast, stageToasts } = await import('../src/lib/stage-host');
    try {
      pushStageToast('Synthetic error', 'error');
      pushStageToast('Synthetic update', 'info');
      await nextTick();
      expect(root.querySelector('.play__toast--error')?.getAttribute('role')).toBe('alert');
      expect(root.querySelector('.play__toast--info')?.getAttribute('role')).toBe('status');
    } finally { stageToasts.list = []; }
  });

  it("玩家擴充試玩從 source roleId 進入會轉成卡號並把 wsTrial 與 wsOpening 交給舞台", async () => {
    await mount("/play/source-role-9?wsTrial=ws-r-1&wsOpening=base");
    const stub = root.querySelector<HTMLElement>(".stage-stub");
    expect(stub?.dataset.role).toBe("role-9");
    expect(stub?.dataset.wsTrial).toBe("ws-r-1");
    expect(stub?.dataset.wsOpening).toBe("base");
    expect(router.currentRoute.value.fullPath).toBe("/play/100009?wsTrial=ws-r-1&wsOpening=base");
  });

  it("限制級原卡的玩家擴充試玩在未開成人開關時顯示成人門，不顯示舞台載不進來", async () => {
    vi.mocked(fetchCard).mockRejectedValueOnce(Object.assign(new Error(i18n.global.t("state.requestFailed")), { status: 403, code: "adult_content" }));
    await mount("/play/100009?wsTrial=ws-r-2&wsOpening=base", false);
    await vi.waitFor(() => expect(root.textContent).not.toContain(i18n.global.t("play.loadFailed")));
    expect(root.querySelector(".stage-stub")).toBeNull();
    expect(root.querySelector(".play__state")).not.toBeNull();
  });
});
