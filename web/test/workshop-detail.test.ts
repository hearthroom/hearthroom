/**
 * 擴充詳情頁：主按鈕列的四種狀態、成人擴充的年齡門、分頁記在網址。
 * 請求函式整組換掉（網頁照伺服器回的 availability／清單畫，這裡就是在釘「照什麼畫」）；
 * 評論區換成樁，成人聲明窗用實際元件驗證加入提示。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, reactive, type App } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter, RouterView, type Router } from "vue-router";
import { i18n, loadLocale } from "../src/lib/i18n";
import type { ExtensionDetail, Selection } from "../src/lib/workshop";

const api = vi.hoisted(() => ({
  fetchWorkshop: vi.fn(),
  fetchWorkshopVersions: vi.fn(),
  fetchSelection: vi.fn(),
  fetchUsageSummary: vi.fn(),
  installWorkshop: vi.fn(),
  uninstallWorkshop: vi.fn(),
  confirm: vi.fn(),
  fetchSiteMe: vi.fn(),
}));
const fake = vi.hoisted(() => ({ session: null as null | Record<string, unknown> }));

vi.mock("../src/lib/workshop", async (original) => ({
  ...(await original<typeof import("../src/lib/workshop")>()),
  fetchWorkshop: api.fetchWorkshop,
  fetchWorkshopVersions: api.fetchWorkshopVersions,
  fetchSelection: api.fetchSelection,
  fetchUsageSummary: api.fetchUsageSummary,
  installWorkshop: api.installWorkshop,
  uninstallWorkshop: api.uninstallWorkshop,
}));
vi.mock("../src/lib/confirm", async (original) => ({ ...(await original<typeof import("../src/lib/confirm")>()), confirmDialog: api.confirm }));
vi.mock("../src/lib/session", () => ({ useSession: () => fake.session }));
// 頁面的站方區塊會問 /review/me；不換掉就真的去連本機伺服器，印一串 ECONNREFUSED。這裡一律當一般玩家
vi.mock("../src/lib/api", async (original) => ({ ...(await original<object>()), fetchSiteMe: api.fetchSiteMe, fetchReviewMe: async () => ({ reviewer: false }) }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "card", setSurface: () => {} }));
vi.mock("../src/components/CommentPanel.vue", async () => {
  const { defineComponent: dc, h: hh, onMounted } = await import("vue");
  return {
    default: dc({
      props: { target: { type: Object, required: false } },
      emits: ["count"],
      setup(props, { emit }) {
        onMounted(() => emit("count", 7));
        return () => hh("div", { "data-comment-stub": JSON.stringify(props.target) });
      },
    }),
  };
});
vi.mock("../src/pages/BoardPage.vue", () => ({ default: { template: "<div />" } }));

import ExtensionPage from "../src/pages/ExtensionPage.vue";
import { forgetCardWorkshops } from "../src/lib/card-workshop";

const DETAIL: ExtensionDetail = {
  id: "w1", cardId: "c1", name: "霧鐘鎮", summary: "多一段支線", coverUrl: "", author: { handle: "h", name: "月光" },
  joinCount: 1234, version: 3, updatedAt: 1_763_100_000_000, kinds: ["lore", "opening"], rating: null, adult: false,
  readme: "", commentCount: 2,
  card: { id: "c1", num: 100021, name: "夜行偵探", roleId: "role-1" },
  contents: { loreCount: 4, ruleCount: 0, openingCount: 1 }, residentChars: 1200, availability: "open",
};
const selection = (ids: string[]): Selection => ({
  revision: 1,
  items: ids.map((workshopId) => ({ workshopId, enabled: true, name: "x", coverUrl: "", kinds: [], residentChars: 0, availability: "open" as const })),
});

let app: App | null = null;
let router: Router;
// 路由切換要跨過幾個 macrotask，光等微任務不夠
const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };

function signIn(profile: Record<string, unknown> = { showNsfw: true, ageVerified: true, adultConsent: true }) {
  fake.session = reactive({ me: { accountNumId: 7 }, profile, accessToken: vi.fn(async () => "tok") });
}

async function mount(path = "/workshops/w1") {
  const root = document.createElement("div");
  document.body.append(root);
  const blank = defineComponent({ render: () => null });
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/workshops/:id", component: ExtensionPage },
      { path: "/:rest(.*)*", component: blank },
    ],
  });
  await router.push(path);
  await router.isReady();
  app = createApp({ render: () => h(RouterView) });
  app.use(createPinia());
  app.use(router);
  app.use(i18n);
  app.mount(root);
  await settle();
  return root;
}

beforeEach(() => {
  fake.session = reactive({ me: null, profile: null, accessToken: vi.fn(async () => null) });
  api.fetchWorkshop.mockResolvedValue(DETAIL);
  api.fetchWorkshopVersions.mockResolvedValue({ items: [], hasMore: false });
  api.fetchSelection.mockResolvedValue(selection([]));
  api.fetchUsageSummary.mockRejectedValue(new Error("skip"));
  api.installWorkshop.mockResolvedValue(selection(["w1"]));
  api.uninstallWorkshop.mockResolvedValue(selection([]));
  api.confirm.mockResolvedValue(false);
  api.fetchSiteMe.mockImplementation(async () => fake.session?.profile);
});
afterEach(() => {
  app?.unmount();
  i18n.global.locale.value = "zh-Hant";
  app = null;
  document.body.innerHTML = "";
  forgetCardWorkshops();
  vi.clearAllMocks();
});

const mode = (root: HTMLElement) => root.querySelector<HTMLElement>("[data-ext-mode]")?.dataset.extMode;

describe("主按鈕列", () => {
  it("未加入：只有一顆主按鈕「加入」，按了就加進清單並變成已加入", async () => {
    signIn();
    const root = await mount();
    expect(mode(root)).toBe("join");
    const join = root.querySelector<HTMLButtonElement>("[data-ext-join]")!;
    expect(join.classList.contains("btn--primary")).toBe(true);
    expect(root.querySelectorAll(".btn--primary")).toHaveLength(1);
    join.click();
    await settle();
    expect(api.installWorkshop).toHaveBeenCalledWith("role-1", "w1", "tok", undefined);
    expect(mode(root)).toBe("joined");
    expect(document.body.textContent).toContain("已加入「霧鐘鎮」");
  });

  it("已加入：綠 chip＋管理＋移除；移除後立刻變回加入，toast 帶復原", async () => {
    signIn();
    api.fetchSelection.mockResolvedValue(selection(["w1"]));
    const root = await mount();
    expect(mode(root)).toBe("joined");
    expect(root.querySelector("[data-ext-joined]")?.classList.contains("ws-chip--ok")).toBe(true);
    expect(root.querySelector("[data-ext-manage]")).not.toBeNull();
    expect(root.querySelector(".btn--primary")).toBeNull();
    root.querySelector<HTMLButtonElement>("[data-ext-leave]")!.click();
    await settle();
    expect(api.uninstallWorkshop).toHaveBeenCalledWith("role-1", "w1", "tok");
    // 詳情帶的 joined 旗標已經過時：清單讀到之後以清單為準
    expect(mode(root)).toBe("join");
    const undo = document.body.querySelector<HTMLButtonElement>(".ws-toast__undo");
    expect(undo?.textContent).toContain("復原");
  });

  it("已加入時「管理」開啟管理視窗", async () => {
    signIn();
    api.fetchSelection.mockResolvedValue(selection(["w1"]));
    const root = await mount();
    root.querySelector<HTMLButtonElement>("[data-ext-manage]")!.click();
    await settle();
    expect(document.body.querySelector("#ws-manage-title")).not.toBeNull();
  });

  it("已下架：停用的「已下架」加說明；在清單裡多一顆移除，不在就沒有", async () => {
    signIn();
    api.fetchWorkshop.mockResolvedValue({ ...DETAIL, availability: "removed" });
    api.fetchSelection.mockResolvedValue(selection(["w1"]));
    let root = await mount();
    expect(mode(root)).toBe("removed");
    const off = root.querySelector<HTMLButtonElement>("[data-ext-disabled]")!;
    expect(off.disabled).toBe(true);
    expect(off.textContent).toContain("已下架");
    expect(root.querySelector("[data-ext-note=removed]")?.textContent).toContain("這個擴充已下架");
    expect(root.querySelector("[data-ext-leave]")).not.toBeNull();
    expect(root.querySelector("[data-ext-join]")).toBeNull();

    app!.unmount(); document.body.innerHTML = ""; forgetCardWorkshops();
    api.fetchSelection.mockResolvedValue(selection([]));
    root = await mount();
    expect(mode(root)).toBe("removed");
    expect(root.querySelector("[data-ext-leave]")).toBeNull();
  });

  it("被隱藏（新玩家）：停用的「暫不開放加入」加說明，沒有加入鈕", async () => {
    api.fetchWorkshop.mockResolvedValue({ ...DETAIL, availability: "hidden" });
    const root = await mount();
    expect(mode(root)).toBe("hidden");
    const off = root.querySelector<HTMLButtonElement>("[data-ext-disabled]")!;
    expect(off.disabled).toBe(true);
    expect(off.textContent).toContain("暫不開放加入");
    expect(root.querySelector("[data-ext-note=hidden]")?.textContent).toContain("原作者暫時隱藏了這個擴充");
    expect(root.querySelector("[data-ext-join]")).toBeNull();
  });

  it("身分晚到：帶 token 重讀詳情，並讀玩家清單", async () => {
    const root = await mount();
    expect(api.fetchWorkshop).toHaveBeenLastCalledWith("w1", null);
    api.fetchSelection.mockResolvedValue(selection(["w1"]));
    fake.session!.accessToken = vi.fn(async () => "tok");
    fake.session!.profile = { showNsfw: true, ageVerified: true, adultConsent: true };
    fake.session!.me = { accountNumId: 7 };
    await settle();
    expect(api.fetchWorkshop).toHaveBeenLastCalledWith("w1", "tok");
    expect(mode(root)).toBe("joined");
  });
});

describe("成人擴充", () => {
  it.each([
    ["zh-Hant", "這個擴充含成人內容，分級高於這張卡。"],
    ["zh-Hans", "这个扩展含有成人内容，分级高于这张卡。"],
    ["en", "This extension has adult content, and its rating is higher than the card’s."],
    ["ja", "この拡張パックは成人向けの内容を含み、このカードより高いレーティングです。"],
    ["ko", "이 확장팩에는 성인 콘텐츠가 있고, 이 카드보다 등급이 높아요."],
  ])("沒同意過成人內容：按加入先說明分級並要求年齡確認，不直接加入 (%s)", async (lang, note) => {
    await loadLocale(lang);
    i18n.global.locale.value = lang as never;
    signIn({ showNsfw: false, ageVerified: false, adultConsent: false });
    api.fetchWorkshop.mockResolvedValue({ ...DETAIL, adult: true });
    const root = await mount();
    expect(root.querySelector("[data-ext-adult]")).not.toBeNull();
    root.querySelector<HTMLButtonElement>("[data-ext-join]")!.click();
    await settle();
    const messages = document.querySelectorAll('form[aria-labelledby="adult-consent-title"] p.dlg__msg');
    expect([...messages].map(p => p.textContent)).toEqual([note, i18n.global.t("adultConsent.intro")]);
    expect(messages[0]!.previousElementSibling?.id).toBe("adult-consent-title");
    expect(messages[1]!.previousElementSibling).toBe(messages[0]);
    expect(messages[0]!.childElementCount).toBe(0);
    expect(document.querySelector(".dlg__terms")?.children).toHaveLength(2);
    expect(document.querySelector('[autocomplete="bday-year"]')).not.toBeNull();
    expect(api.installWorkshop).not.toHaveBeenCalled();
  });

  it("與原卡同級的限制級擴充只顯示一般聲明", async () => {
    signIn({ showNsfw: false, ageVerified: false, adultConsent: false });
    api.fetchWorkshop.mockResolvedValue({ ...DETAIL, rating: "R", adult: false });
    const root = await mount();
    root.querySelector<HTMLButtonElement>("[data-ext-join]")!.click();
    await settle();
    const messages = document.querySelectorAll('form[aria-labelledby="adult-consent-title"] p.dlg__msg');
    expect([...messages].map(p => p.textContent)).toEqual([i18n.global.t("adultConsent.intro")]);
    expect(api.installWorkshop).not.toHaveBeenCalled();
  });

  it("已同意過：再問一次這個擴充含成人內容，取消就不加入", async () => {
    signIn();
    api.fetchWorkshop.mockResolvedValue({ ...DETAIL, adult: true });
    const root = await mount();
    root.querySelector<HTMLButtonElement>("[data-ext-join]")!.click();
    await settle();
    expect(api.confirm).toHaveBeenCalledTimes(1);
    expect(api.confirm.mock.calls[0]![0]).toMatchObject({ focusCancel: true, message: i18n.global.t("workshop.age.body") });
    expect(api.installWorkshop).not.toHaveBeenCalled();
    expect(mode(root)).toBe("join");
  });

  it("已開成人內容：同意這個擴充後帶確認直接加入", async () => {
    signIn();
    api.fetchWorkshop.mockResolvedValue({ ...DETAIL, adult: true });
    api.confirm.mockResolvedValue(true);
    const root = await mount();
    root.querySelector<HTMLButtonElement>("[data-ext-join]")!.click();
    await settle();
    expect(api.confirm).toHaveBeenCalledTimes(1);
    expect(api.installWorkshop).toHaveBeenCalledWith("role-1", "w1", "tok", true);
    expect(document.querySelector("#adult-consent-title")).toBeNull();
    expect(mode(root)).toBe("joined");
  });

  it("已開成人內容的玩家在 R 級卡加入同級 DLC 時不重問", async () => {
    signIn();
    api.fetchWorkshop.mockResolvedValue({ ...DETAIL, rating: "R", adult: false });
    const root = await mount();
    root.querySelector<HTMLButtonElement>("[data-ext-join]")!.click();
    await settle();
    expect(api.confirm).not.toHaveBeenCalled();
    expect(api.installWorkshop).toHaveBeenCalledWith("role-1", "w1", "tok", true);
    expect(document.querySelector("#adult-consent-title")).toBeNull();
    expect(mode(root)).toBe("joined");
  });

  it("已開成人內容的頁面遇到伺服器地區變更，不送出 DLC 安裝", async () => {
    signIn();
    api.fetchWorkshop.mockResolvedValue({ ...DETAIL, rating: "R", adult: false });
    api.fetchSiteMe.mockResolvedValue({ showNsfw: false, ageVerified: true, adultConsent: true, countryRegion: "CN" });
    const root = await mount();
    root.querySelector<HTMLButtonElement>("[data-ext-join]")!.click();
    await settle();

    expect(api.installWorkshop).not.toHaveBeenCalled();
    expect(document.querySelector("#adult-consent-title")).toBeNull();
    expect(document.body.textContent).toContain(i18n.global.t("region.unavailable.title"));
  });

  it("離開後再回到原擴充，不會復活較高分級的舊確認", async () => {
    signIn();
    api.fetchWorkshop.mockImplementation(async (id: string) => ({ ...DETAIL, id, rating: "R", adult: true }));
    let resolve: (accepted: boolean) => void = () => {};
    api.confirm.mockReturnValue(new Promise<boolean>((done) => { resolve = done; }));
    const root = await mount();
    root.querySelector<HTMLButtonElement>("[data-ext-join]")!.click();
    await settle();
    expect(api.confirm).toHaveBeenCalledTimes(1);

    await router.push("/workshops/w2");
    await settle();
    await router.push("/workshops/w1");
    await settle();
    resolve(true);
    await settle();
    expect(api.installWorkshop).not.toHaveBeenCalled();
  });

  it("確認期間切到同一張卡的另一件擴充會取消原本的加入意圖", async () => {
    signIn({ showNsfw: false, ageVerified: true, adultConsent: false });
    api.fetchWorkshop.mockImplementation(async (id: string) => ({ ...DETAIL, id, adult: true }));
    const root = await mount();
    root.querySelector<HTMLButtonElement>("[data-ext-join]")!.click();
    await settle();
    expect(document.querySelector("#adult-consent-title")).not.toBeNull();

    await router.push("/workshops/w2");
    await settle();
    expect(document.querySelector("#adult-consent-title")).toBeNull();
    expect(api.installWorkshop).not.toHaveBeenCalled();
  });
});

describe("分頁", () => {
  it("沒有參數是介紹；點更新紀錄、評論寫進網址，網址決定顯示哪一頁", async () => {
    api.fetchWorkshopVersions.mockResolvedValue({ items: [{ version: 3, publishedAt: 1_763_100_000_000, note: "<b>新增</b>三條" }, { version: 1, publishedAt: null, note: "" }], hasMore: false });
    const root = await mount();
    expect(root.querySelector("[data-ext-resident]")?.textContent).toContain("1,200");
    expect(root.querySelector("[data-include=regex]")).toBeNull();
    expect(root.querySelector("[data-include=lore]")?.textContent).toContain("世界書 4 條");

    root.querySelector<HTMLButtonElement>("#ext-tab-log")!.click();
    await settle();
    expect(router.currentRoute.value.query.tab).toBe("log");
    expect(api.fetchWorkshopVersions).toHaveBeenCalledWith("w1", 1);
    const current = root.querySelector('[data-version="3"]');
    expect(current?.querySelector("[data-current-version]")?.textContent).toContain("目前版本");
    // 作者寫的更新說明是純文字
    expect(current?.textContent).toContain("<b>新增</b>三條");
    expect(current?.querySelector("b")).toBeNull();
    expect(root.querySelector('[data-version="1"] [data-current-version]')).toBeNull();
    expect(root.querySelector('[data-version="1"]')?.textContent).toContain("首次發布");

    root.querySelector<HTMLButtonElement>("#ext-tab-comments")!.click();
    await settle();
    expect(router.currentRoute.value.query.tab).toBe("comments");
    expect(JSON.parse(root.querySelector<HTMLElement>("[data-comment-stub]")!.dataset.commentStub!)).toEqual({ kind: "workshop", workshopId: "w1" });
    // 評論數以評論區回報的為準
    expect(root.querySelector("#ext-tab-comments")?.textContent).toContain("7");

    root.querySelector<HTMLButtonElement>("#ext-tab-about")!.click();
    await settle();
    expect(router.currentRoute.value.query.tab).toBeUndefined();
  });

  it("直接開 ?tab=comments 就在評論分頁；不認得的值回到介紹", async () => {
    let root = await mount("/workshops/w1?tab=comments");
    expect(root.querySelector("#ext-tab-comments")?.getAttribute("aria-selected")).toBe("true");
    expect(root.querySelector("[data-comment-stub]")).not.toBeNull();
    app!.unmount(); document.body.innerHTML = "";
    root = await mount("/workshops/w1?tab=bogus");
    expect(root.querySelector("#ext-tab-about")?.getAttribute("aria-selected")).toBe("true");
  });

  it("登入時讀更新紀錄會帶 bearer token（私人卡作者 DLC 版本需要身分驗證）", async () => {
    signIn();
    api.fetchWorkshopVersions.mockResolvedValue({ items: [{ version: 1, publishedAt: 1_763_100_000_000, note: "初版" }], hasMore: false });
    await mount("/workshops/w1?tab=log");
    expect(api.fetchWorkshopVersions).toHaveBeenCalledWith("w1", 1, "tok");
  });

  it("登出後重讀私人卡擴充收到 404 時立刻清除畫面內容，不殘留原內容", async () => {
    const { ApiError } = await import("../src/lib/api");
    signIn();
    api.fetchWorkshop.mockResolvedValueOnce({ ...DETAIL, readme: "僅作者可見的私密說明" });
    const root = await mount("/workshops/w1");
    expect(root.textContent).toContain("僅作者可見的私密說明");

    api.fetchWorkshop.mockRejectedValueOnce(new ApiError(404, "not_found", "not_found"));
    fake.session!.me = null;
    await settle();
    expect(root.textContent).not.toContain("僅作者可見的私密說明");
    expect(root.textContent).toContain("找不到這個擴充");
  });
});

describe("載入", () => {
  it("找不到畫 404；其他錯誤畫錯誤＋重試", async () => {
    const { ApiError } = await import("../src/lib/api");
    api.fetchWorkshop.mockRejectedValueOnce(new ApiError(404, "not_found", "not_found"));
    let root = await mount();
    expect(root.textContent).toContain("找不到這個擴充");
    app!.unmount(); document.body.innerHTML = "";

    api.fetchWorkshop.mockRejectedValueOnce(new Error("offline"));
    root = await mount();
    const err = root.querySelector(".notice--error");
    expect(err?.textContent).toContain("這個擴充暫時載入不了");
    err!.querySelector<HTMLButtonElement>("button")!.click();
    await settle();
    expect(mode(root)).toBe("join");
  });
});

it("an adult extension the viewer hasn't opted into shows the same age gate as an R-rated card, not a load error", async () => {
  const { ApiError } = await import("../src/lib/api");
  fake.session = reactive({ me: { accountNumId: 7 }, profile: { showNsfw: false, ageVerified: false, adultConsent: false }, accessToken: vi.fn(async () => "tok"), restore: vi.fn(async () => {}) });
  api.fetchWorkshop.mockRejectedValue(new ApiError(403, "forbidden", "adult_content"));
  const root = await mount("/workshops/w5");
  await settle();
  expect(root.querySelector("section.gate")).not.toBeNull();
  expect(root.textContent).not.toContain("載入不了");
  expect(root.querySelector("[data-ext-skeleton]")).toBeNull();
});

it("rechecks a stale detail page and never offers undo for a retained installation", async () => {
  signIn();
  const retained = selection(["w1"]);
  retained.items[0].creatorDeleted = true;
  api.fetchSelection.mockResolvedValueOnce(selection(["w1"])).mockResolvedValue(retained);
  api.uninstallWorkshop.mockRejectedValueOnce({ status: 409, code: "selection_stale" });
  const root = await mount();
  root.querySelector<HTMLButtonElement>("[data-ext-leave]")!.click();
  await settle();
  expect(api.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("無法再加入") }));
  expect(api.uninstallWorkshop).toHaveBeenCalledTimes(1);
  expect(mode(root)).toBe("joined");
  api.confirm.mockResolvedValue(true);
  root.querySelector<HTMLButtonElement>("[data-ext-leave]")!.click();
  await settle();
  expect(api.uninstallWorkshop).toHaveBeenLastCalledWith("role-1", "w1", "tok", true);
  expect(document.body.querySelector(".ws-toast__undo")).toBeNull();
});
