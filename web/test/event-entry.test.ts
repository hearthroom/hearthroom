/**
 * 作者報名的兩個入口：賽事頁選卡，以及送審時順便選。
 * 最要緊的是送審那三條路：沒開功能的人一步、一個請求都不多；選了賽事的卡不會被當成一般卡發布，反過來也不會。
 * 伺服器是一個記得報名列的假 fetch，`sent` 記下真的送出去的請求與順序。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App, type Component } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";

const sent = vi.hoisted(() => [] as string[]);
const m = vi.hoisted(() => ({ visibility: vi.fn(), change: vi.fn(), register: vi.fn(), cards: vi.fn(), ask: vi.fn(), detail: vi.fn(), askEvent: vi.fn() }));
vi.mock("../src/lib/work-visibility-capability", async () => { const v = await import("vue"); return { useWorkVisibilityCapability: () => v.ref(true) }; });
vi.mock("../src/lib/work-visibility", async (o) => ({ ...(await o<object>()), fetchWorkVisibility: m.visibility, changeWorkVisibility: m.change }));
vi.mock("../src/lib/share-ref", async (o) => ({ ...(await o<object>()), currentReferralCode: async () => null, ownReferralCode: async () => null }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "create", setSurface: () => {} }));
vi.mock("../src/lib/rating", async (o) => ({ ...(await o<object>()), askRating: m.ask }));
vi.mock("../src/lib/session", async () => {
  const { reactive } = await import("vue");
  const s = reactive({ ready: true, restoreError: false, me: { accountNumId: 22, nickName: "作者", avatar: "" }, profile: { identities: [{ provider: "arkolink", externalId: 22 }], showNsfw: false }, accessToken: async () => "tok" });
  return { useSession: () => s };
});
vi.mock("../src/lib/connections", async (o) => ({ ...(await o<object>()), accountToken: async () => "tok" }));
vi.mock("../src/lib/api", async (o) => ({
  ...(await o<object>()), registerCard: m.register, fetchMyCards: m.cards, fetchRoleDetail: m.detail,
  fetchRatingDraft: async () => ({ answers: null, ratingFloor: null, ratingLock: null }), saveRatingDraft: async (_id: string, answers: unknown) => ({ answers, ratingFloor: null, ratingLock: null }), fetchCardDeletion: async () => ({ deletion: null }),
  fetchAuthorAsset: async () => ({ rules: [], mountTrigger: "", mountLayer: "", pageMode: "classic", status: "none", version: 0 }), fetchRoleWorldbooks: async () => [], fetchMyWorldbooks: async () => [],
  fetchDraftState: async () => ({ status: "unlisted", draftChanged: false }), fetchEditorCardReference: async () => ({ num: 100021, provider: "arkolink", sourceRoleId: "r1" }),
}));
// 記下有沒有問過；問的仍是真的那一份
vi.mock("../src/lib/card-events", async (o) => {
  const real = await o<typeof import("../src/lib/card-events")>();
  return { ...real, askEvent: m.askEvent.mockImplementation(real.askEvent) };
});

import ConfirmDialog from "../src/components/ConfirmDialog.vue";
import CardOwnerActions from "../src/components/CardOwnerActions.vue";
import EventChoiceDialog from "../src/components/EventChoiceDialog.vue";
import { ApiError } from "../src/lib/api";
import * as lib from "../src/lib/card-events";
import { confirmState } from "../src/lib/confirm";
import { setEventsForTest } from "../src/lib/features";
import { monthDayTime } from "../src/lib/format";
import { applyLocale, i18n } from "../src/lib/i18n";
import { lastShown } from "../src/lib/mine-memory";
import { useSession } from "../src/lib/session";
import { VisibilityError } from "../src/lib/work-visibility";
import CardEditorPage from "../src/pages/CardEditorPage.vue";
import EventsPage from "../src/pages/EventsPage.vue";
import MyCardsPage from "../src/pages/MyCardsPage.vue";
import en from "../src/locales/en.json";
import ja from "../src/locales/ja.json";
import ko from "../src/locales/ko.json";
import zhHans from "../src/locales/zh-Hans.json";
import zhHant from "../src/locales/zh-Hant.json";

const DAY = 86_400_000, NOW = Date.now();
const T = (key: string, named: Record<string, unknown> = {}, n?: number) => n === undefined ? i18n.global.t(key, named) : i18n.global.t(key, named, n);
const cup = (o: Record<string, unknown> = {}) => ({
  id: "cup", kind: "contest", entryMode: "signup", phase: "signup", title: "織夢杯", intro: "", bannerUrl: null, startsAt: NOW - DAY, signupUntil: NOW + 6 * DAY, contentUntil: NOW + 9 * DAY,
  groups: [{ no: 1, releaseAt: NOW + 10 * DAY }], entered: 86, publicCards: 0, scoreDays: 28, rehearsal: false, ...o,
});
type Entry = { roleId: string; name: string | null; coverUrl: null; review: string; group: number | null; enteredAt: number; removed?: true };
const entry = (roleId: string, o: Partial<Entry> = {}): Entry => ({ roleId, name: null, coverUrl: null, review: "none", group: null, enteredAt: NOW, ...o });
const policy = (o: Record<string, unknown> = {}) => ({
  access: "private", effectiveAccess: "owner", review: "none", update: "none", everPublic: false, revisionState: "unknown", restorable: false, restoreReason: "no_approval", draftChanged: false,
  restriction: "none", policyRevision: "1", approvalRevision: "0", actions: ["set_private", "set_unlisted", "submit_review"], syncState: "complete", ...o,
});
const PUBLIC = policy({ access: "public", effectiveAccess: "everyone", everPublic: true, draftChanged: true, nextMajorUpdateAt: 0, actions: ["set_private", "set_unlisted", "submit_update"] });
const mineCard = (roleId: string, name: string, o: Record<string, unknown> = {}) => ({ roleId, sourceRoleId: roleId, sourceProvider: "arkolink", provider: "arkolink", name, summary: "", avatarUrl: null, backgroundUrl: null, zone: "zh", talkNum: 0, visibility: "private", registered: false, workVisibility: policy(), ...o });
const page = (items: unknown[], o: Record<string, unknown> = {}) => ({ items, total: items.length, registeredTotal: 0, hasNext: false, page: 1, pageSize: 24, quota: { used: 0, limit: 3, weekStart: NOW - DAY, weekEnd: NOW + 6 * DAY }, ...o });

/** 假伺服器：一屆的報名列表；refuse 讓下一個符合的請求失敗一次 */
let events: ReturnType<typeof cup>[], entries: Record<string, Entry[]>, refuse: { match: RegExp; with: () => Response | Promise<Response> }[];
const error = (status: number, code: string) => () => Response.json({ error: code }, { status });
const offline = () => { throw new TypeError("Failed to fetch"); };
async function server(input: string, init: RequestInit = {}) {
  const url = new URL(input, "https://x.test"), path = url.pathname.replace(/^\/v1/, ""), method = init.method ?? "GET";
  const i = refuse.findIndex((r) => r.match.test(`${method} ${path}`));
  if (path.includes("card-events")) sent.push(`${method} ${path}`);
  if (i >= 0) return refuse.splice(i, 1)[0]!.with();
  if (!path.includes("card-events")) return Response.json({});
  if (path === "/card-events") return Response.json({ items: events, current: null, now: NOW, nextAt: null });
  if (path.startsWith("/card-events/")) return Response.json({ items: [], total: 0, tags: [], ranked: false });
  const [, id, , gone] = path.slice("/me/card-events".length).split("/");
  const list = entries[id!] ??= [];
  if (method === "PUT") {
    const { roleId, replaceRoleId } = JSON.parse(String(init.body));
    entries[id!] = [...list.filter((e) => e.roleId !== replaceRoleId && e.roleId !== roleId), entry(roleId)];
  } else if (method === "DELETE") entries[id!] = list.filter((e) => e.roleId !== decodeURIComponent(gone!));
  return Response.json({ entries: entries[id!], limit: 1 });
}

let app: App | null = null, el: HTMLElement, router: Router;
beforeEach(async () => {
  await applyLocale("zh-Hant");
  vi.clearAllMocks(); lastShown.clear(); localStorage.clear(); sessionStorage.clear(); sent.length = 0;
  events = [cup()]; entries = {}; refuse = [];
  vi.stubGlobal("fetch", server);
  setEventsForTest(true);
  m.ask.mockResolvedValue({ version: 1, topics: {}, other: "other.none" });
  m.visibility.mockResolvedValue({ workVisibility: policy() });
  m.change.mockReset();
  m.register.mockReset().mockImplementation(async () => { sent.push("POST /cards"); return { status: "pending" }; });
  m.cards.mockReset().mockResolvedValue(page([mineCard("r1", "夜行偵探")]));
  m.detail.mockImplementation(async (id: string) => ({ roleName: id === "r1" ? "夜行偵探" : "舊卡", roleDesc: "簡介", roleDetailDesc: "設定", roleWelcome: "你好", roleTag: ["角色扮演"], roleAvatar: "https://img.test/a.png", roleBackground: "https://img.test/b.png" }));
});
afterEach(() => { app?.unmount(); app = null; el?.remove(); confirmState.current = null; setEventsForTest(null); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
const settled = async () => { for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };

async function mount(view: Component, path: string, props: Record<string, unknown> = {}) {
  router = createRouter({ history: createMemoryHistory(), routes: [
    { path: "/cards/:roleId/edit", component: view }, { path: "/away", component: { template: "<div />" } }, { path: "/:rest(.*)*", component: { render: () => h(view, props) } },
  ] });
  await router.push(path);
  el = document.createElement("div"); document.body.append(el);
  app = createApp({ render: () => [h(Root), h(ConfirmDialog), h(EventChoiceDialog)] }).use(createPinia()).use(router).use(i18n);
  app.mount(el);
  await settled();
}
const Root = { template: "<RouterView />" };
const all = <E extends HTMLElement>(sel: string) => [...document.querySelectorAll<E>(sel)];
const one = <E extends HTMLElement>(sel: string) => document.querySelector<E>(sel);
const press = async (b: HTMLElement | null | undefined) => { expect(b).toBeTruthy(); b!.click(); await settled(); };
const named = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLElement>("button, a")].find((b) => b.textContent!.trim() === label);
const choice = () => one("[data-event-choice]");
const pickEvent = async (id: string) => { await press(one(`[data-event-choice] input[value="${id}"]`)); await press(one("[data-event-choice] [data-next]")); };
const confirmBox = () => one('[role="alertdialog"]');
const confirm = () => press(one('[role="alertdialog"] [data-confirm]'));
const writes = () => sent.filter((s) => !s.startsWith("GET"));
const PUT = "PUT /me/card-events/cup/entry", POST = "POST /cards";

/** 三條送審的路：各自打開「公開範圍」，選公開、按送審 */
const card = { id: "100021", num: 100021, provider: "arkolink", roleId: "sealed", sourceRoleId: "r1", status: "approved", name: "夜行偵探", author: { accountNumId: 22, name: "作者" } };
const PATHS: [string, () => Promise<void>][] = [
  ["card page", async () => { await mount(CardOwnerActions, "/cards/100021", { card }); await press(one(".author-visibility > button")); }],
  ["my cards", async () => { await mount(MyCardsPage, "/mine"); await press(one(".card__more-btn")); await press(named(document, T("visibility.menu"))); }],
  ["editor", async () => { await mount(CardEditorPage, "/cards/r1/edit?section=publish"); }],
];
async function submitFrom(open: () => Promise<void>) {
  await open();
  await press(one('.visibility-picker input[value="public"]'));
  await press(one("[data-visibility-apply]"));
}

describe.each(PATHS)("submitting from the %s", (_name, open) => {
  it("people outside the preview never see the question", async () => {
    setEventsForTest(false);
    await submitFrom(open);
    expect([choice(), !!confirmBox(), confirmBox()!.textContent!.includes(T("workspace.reviewConsent", { site: "" }).slice(0, 12))]).toEqual([null, true, true]);
    expect(confirmBox()!.querySelector("[data-confirm]")!.textContent!.trim()).toBe(T("mine.consent.confirm"));
    await confirm();
    expect([sent, m.ask.mock.calls.length, m.register.mock.calls.length, confirmBox()]).toEqual([[POST], 1, 1, null]);
  });

  it("a card already public is never asked", async () => {
    m.visibility.mockResolvedValue({ workVisibility: PUBLIC });
    await submitFrom(open);
    expect([m.ask.mock.calls.length, m.askEvent.mock.calls.length, choice(), !!confirmBox()]).toEqual([1, 0, null, true]);
    await confirm();
    expect(writes()).toEqual([POST]);
  });

  it("the entry is saved before the submission", async () => {
    await submitFrom(open);
    expect([!!choice(), confirmBox(), writes()]).toEqual([true, null, []]);
    await pickEvent("cup");
    expect(confirmBox()!.textContent).toContain(T("events.submit.enter", { title: "織夢杯" }));
    expect(writes()).toEqual([]);
    await confirm();
    expect(writes()).toEqual([PUT, POST]);
    expect(m.register.mock.calls[0]!.slice(0, 2)).toEqual(["r1", "tok"]);
    expect([confirmBox(), entries.cup!.map((e) => e.roleId)]).toEqual([null, ["r1"]]);
  });

  it("choosing not to enter submits the card the ordinary way", async () => {
    await submitFrom(open);
    await pickEvent("");
    expect(confirmBox()!.textContent).not.toContain("織夢杯");
    await confirm();
    expect([writes(), entries.cup]).toEqual([[POST], []]);
  });

  it("a refused entry stops the submission", async () => {
    refuse = [{ match: /^PUT/, with: error(409, "event_card_public") }];
    await submitFrom(open);
    await pickEvent("cup");
    await confirm();
    expect(writes()).toEqual([PUT]);
    expect(confirmBox()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.submit.refused", { reason: T("events.error.event_card_public") }));
  });

  it("a lost answer to the entry stops too, and pressing again finishes the same action", async () => {
    refuse = [{ match: /^PUT/, with: offline }];
    await submitFrom(open);
    await pickEvent("cup");
    await confirm();
    expect(writes()).toEqual([PUT]);
    expect(confirmBox()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.submit.unsure"));
    await confirm();
    expect([writes(), choice(), m.askEvent.mock.calls.length]).toEqual([[PUT, PUT, POST], null, 1]);
  });

  it("when only the submission fails it says the card is entered, and the retry enters nothing again", async () => {
    m.register.mockRejectedValueOnce(new ApiError(409, "fixture refusal", "submission_pending"));
    await submitFrom(open);
    await pickEvent("cup");
    await confirm();
    const left = T("events.submit.left", { title: "織夢杯" });
    expect(confirmBox()!.textContent).toContain(left);
    expect(confirmBox()!.textContent).toContain("fixture refusal");
    await confirm();
    expect([writes(), m.askEvent.mock.calls.length, m.ask.mock.calls.length]).toEqual([[PUT, POST], 1, 1]);
  });

  it("giving up after a failed submission leaves the same message on the page, and the next submission does not ask", async () => {
    m.register.mockRejectedValueOnce(new ApiError(409, "fixture refusal", "submission_pending"));
    await submitFrom(open);
    await pickEvent("cup");
    await confirm();
    await press(one('[role="alertdialog"] [data-cancel]'));
    expect(el.textContent).toContain(T("events.submit.left", { title: "織夢杯" }));
    app!.unmount(); el.remove(); document.body.innerHTML = ""; sent.length = 0;
    await submitFrom(open);
    expect([choice(), !!confirmBox()]).toEqual([null, true]);
    await confirm();
    expect(writes()).toEqual([POST]);
  });

  it("cancelling leaves everything untouched", async () => {
    await submitFrom(open);
    await press(one("[data-event-choice] [data-cancel]"));
    expect([choice(), confirmBox(), writes()]).toEqual([null, null, []]);
    app!.unmount(); el.remove(); document.body.innerHTML = "";
    await submitFrom(open);
    await pickEvent("cup");
    await press(one('[role="alertdialog"] [data-cancel]'));
    expect([confirmBox(), writes(), entries.cup]).toEqual([null, [], []]);
  });

  it("an entered card is told why it cannot be shared", async () => {
    entries.cup = [entry("r1")];
    await open();
    expect(one(".visibility-picker")!.textContent).toContain(T("visibility.event.signup", { title: "織夢杯" }));
    expect(one<HTMLInputElement>('.visibility-picker input[value="unlisted"]')!.disabled).toBe(true);
    expect(one<HTMLInputElement>('.visibility-picker input[value="public"]')!.disabled).toBe(false);
  });
});

describe("askEvent", () => {
  it("people outside the preview are left with nothing running in the background", async () => {
    setEventsForTest(false);
    vi.useFakeTimers();
    try {
      expect(await m.askEvent("r1")).toEqual({ eventId: null });
      expect([vi.getTimerCount(), sent]).toEqual([0, []]);
    } finally { vi.useRealTimers(); }
  });

  beforeEach(async () => { await mount({ template: "<div />" }, "/"); });
  const ask = (roleId = "r1", provider?: "retired") => {
    const box = { got: undefined as unknown };
    void lib.askEvent(roleId, provider as never).then((v) => { box.got = v; });
    return box;
  };

  it.each([["closed", false], ["never decided", null]])("answers at once and asks nothing while the feature is %s", async (_s, on) => {
    setEventsForTest(on);
    expect([await lib.askEvent("r1"), sent]).toEqual([{ eventId: null }, []]);
  });
  it("a card from another service is not asked about", async () => {
    expect([await lib.askEvent("r1", "retired" as never), sent]).toEqual([{ eventId: null }, []]);
  });
  it("a card already entered is not asked twice", async () => {
    entries.cup = [entry("r1")];
    expect([await lib.askEvent("r1"), choice(), writes()]).toEqual([{ eventId: null }, null, []]);
  });
  it("does not ask about a card entered in an edition whose entries have closed", async () => {
    events = [cup(), cup({ id: "old", title: "上一屆", phase: "closed" })];
    entries.old = [entry("r1")];
    expect([await lib.askEvent("r1"), choice()]).toEqual([{ eventId: null }, null]);
  });
  it("does not offer the edition this card was removed from", async () => {
    entries.cup = [entry("r1", { removed: true })];
    expect(await lib.askEvent("r1")).toEqual({ eventId: null });
  });
  it("asks nothing when no edition takes entries", async () => {
    events = [cup({ phase: "upcoming" }), cup({ id: "x", entryMode: "window", phase: "running" })];
    expect([await lib.askEvent("r1"), sent]).toEqual([{ eventId: null }, ["GET /card-events"]]);
  });
  it("someone taken out of the preview meanwhile submits as before", async () => {
    refuse = [{ match: /card-events/, with: error(404, "not found") }];
    expect(await lib.askEvent("r1")).toEqual({ eventId: null });
  });
  it("an edition the author has filled is shown but cannot be chosen", async () => {
    entries.cup = [entry("other")];
    ask(); await settled();
    expect(one<HTMLInputElement>('[data-event-choice] input[value="cup"]')!.disabled).toBe(true);
    expect(choice()!.textContent).toContain(T("events.ask.full", { n: 1 }, 1));
  });
  it("nothing is chosen for the author", async () => {
    ask(); await settled();
    expect([all<HTMLInputElement>("[data-event-choice] input").some((i) => i.checked), one<HTMLButtonElement>("[data-event-choice] [data-next]")!.disabled]).toEqual([false, true]);
  });
  it("a trial edition says so before the author chooses", async () => {
    events = [cup({ rehearsal: true })];
    ask(); await settled();
    expect(choice()!.textContent).toContain(T("events.ask.trial"));
  });

  it("a failed lookup offers another try, submitting without an event, or stopping", async () => {
    refuse = [{ match: /^GET \/card/, with: error(503, "x") }, { match: /^GET \/me/, with: error(503, "x") }];
    const a = ask(); await settled();
    expect([a.got, choice()!.textContent!.includes(T("events.ask.failed"))]).toEqual([undefined, true]);
    await press(one("[data-event-choice] [data-retry]")); // 這次換第二個請求失敗
    expect(choice()!.textContent).toContain(T("events.ask.failed"));
    await press(one("[data-event-choice] [data-retry]"));
    expect(one('[data-event-choice] input[value="cup"]')).toBeTruthy();
    await pickEvent("cup");
    expect(a.got).toMatchObject({ eventId: "cup" });
    refuse = [{ match: /^GET \/card/, with: offline }];
    const b = ask(); await settled();
    await press(one("[data-event-choice] [data-skip]"));
    expect([b.got, choice()]).toEqual([{ eventId: null }, null]);
    refuse = [{ match: /^GET \/card/, with: offline }];
    const c = ask(); await settled();
    await press(one("[data-event-choice] [data-cancel]"));
    expect([c.got, choice()]).toEqual([null, null]);
  });

  it("Esc, the backdrop, a second question and leaving the page all count as cancelling", async () => {
    const esc = ask(); await settled();
    choice()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await settled();
    expect([esc.got, choice()]).toEqual([null, null]);
    const back = ask(); await settled();
    await press(choice()!.parentElement);
    expect([back.got, choice()]).toEqual([null, null]);
    const first = ask("r1"), second = ask("r2"); await settled();
    expect([first.got, second.got, all("[data-event-choice]").length]).toEqual([null, undefined, 1]);
    await router.push("/away"); await settled();
    expect([second.got, choice()]).toEqual([null, null]);
  });
});

describe("the event page", () => {
  const open = async () => { await mount(EventsPage, "/events"); };
  const enterButton = () => one<HTMLButtonElement>("[data-event-enter]");
  const picker = () => one("[data-event-entry]");
  const rows = () => all("[data-my-entry]");
  const pick = (id: string) => press(one(`[data-event-entry] input[value="${id}"]`));

  it("during sign-up the banner shows the deadline, the count and the button, and no button outside sign-up", async () => {
    await open();
    expect(one("[data-event-banner]")!.textContent).toContain(T("events.banner.signup", { n: "86", time: monthDayTime(events[0]!.signupUntil) }, 86));
    expect(enterButton()!.textContent!.trim()).toBe(T("events.enter.open"));
    for (const phase of ["upcoming", "closed", "locked", "running", "ended", "cancelled"]) {
      app!.unmount(); el.remove();
      events = [cup({ phase })];
      await open();
      expect([phase, enterButton()]).toEqual([phase, null]);
    }
  });

  it("the picker sends an unsubmitted card on to review", async () => {
    await open();
    await press(enterButton());
    expect(m.cards).toHaveBeenCalledWith("tok", expect.objectContaining({ access: "nonpublic" }));
    await pick("r1");
    await press(one("[data-event-entry] [data-confirm]"));
    expect(writes()).toEqual([PUT]);
    expect(picker()!.textContent).toContain(T("events.enter.send", { time: monthDayTime(events[0]!.contentUntil) }));
    expect(named(picker()!, T("events.enter.toReview"))!.getAttribute("href")).toBe("/cards/r1/edit?section=publish");
    // 頁面自己也換成新的狀態
    expect(rows().map((r) => r.textContent!.includes("夜行偵探") && r.textContent!.includes(T("events.mine.none")))).toEqual([true]);
    expect(sent.filter((s) => s === "GET /card-events").length).toBe(2);
    await press(named(picker()!, T("dialog.close")));
    expect([picker(), enterButton()!.disabled, el.textContent!.includes(T("events.enter.full", { n: 1 }, 1))]).toEqual([null, true, true]);
  });

  it("names why a card cannot be chosen", async () => {
    entries.cup = [entry("gone", { removed: true })];
    m.cards.mockResolvedValue(page([
      mineCard("gone", "移出的"), mineCard("was", "公開過", { workVisibility: policy({ everPublic: true }) }), mineCard("link", "分享中", { workVisibility: policy({ access: "unlisted" }) }), mineCard("ok", "可以的"),
    ]));
    await open(); await press(enterButton());
    const state = Object.fromEntries(all("[data-event-entry] .visibility-option").map((o) => [o.querySelector("input")!.value, [o.querySelector("input")!.disabled, o.textContent]]));
    expect(state).toMatchObject({
      gone: [true, expect.stringContaining(T("events.enter.removed"))], was: [true, expect.stringContaining(T("events.enter.public"))],
      link: [true, expect.stringContaining(T("events.enter.shared"))], ok: [false, expect.any(String)],
    });
  });

  it("shows the server's reason when the list could not know it", async () => {
    refuse = [{ match: /^PUT/, with: error(409, "event_card_public") }];
    await open(); await press(enterButton()); await pick("r1");
    await press(one("[data-event-entry] [data-confirm]"));
    expect(picker()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.error.event_card_public"));
    expect(writes()).toEqual([PUT]);
  });

  it("a double click enters once, and the dialog stays until the answer is in", async () => {
    let answer = (_r: Response) => {};
    refuse = [{ match: /^PUT/, with: () => new Promise<Response>((r) => { answer = r; }) }];
    await open(); await press(enterButton()); await pick("r1");
    const go = one<HTMLButtonElement>("[data-event-entry] [data-confirm]")!;
    go.click(); go.click(); await settled();
    picker()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await settled();
    expect([writes(), !!picker()]).toEqual([[PUT], true]);
    entries.cup = [entry("r1")];
    answer(Response.json({ entries: entries.cup, limit: 1 })); await settled();
    expect(picker()!.textContent).toContain(T("events.enter.toReview"));
  });

  it("leaving while the entry is on its way leaves nothing behind, and the list shows it on return", async () => {
    let answer = (_r: Response) => {};
    refuse = [{ match: /^PUT/, with: () => new Promise<Response>((r) => { answer = r; }) }];
    await open(); await press(enterButton()); await pick("r1");
    await press(one("[data-event-entry] [data-confirm]"));
    await router.push("/away"); await settled();
    expect(picker()).toBeNull();
    entries.cup = [entry("r1")];
    answer(Response.json({ entries: entries.cup, limit: 1 })); await settled();
    expect([picker(), confirmBox()]).toEqual([null, null]);
    await router.push("/events"); await settled();
    expect([rows().length, writes()]).toEqual([1, [PUT]]);
  });

  it("a visitor is sent to sign in first", async () => {
    const session = useSession() as unknown as { me: unknown }, me = session.me;
    session.me = null;
    await open();
    expect([enterButton()!.textContent!.trim(), enterButton()!.getAttribute("href"), sent.some((s) => s.includes("/me/"))]).toEqual([T("events.enter.login"), "/login?returnTo=%2Fevents", false]);
    session.me = me;
  });

  it("the search, more pages and an empty list", async () => {
    m.cards.mockResolvedValueOnce(page([mineCard("r1", "夜行偵探")], { hasNext: true, total: 2 })).mockResolvedValueOnce(page([mineCard("r2", "第二張")], { page: 2, total: 2 })).mockResolvedValueOnce(page([]));
    await open(); await press(enterButton());
    await press(one("[data-event-entry] [data-more]"));
    expect(all<HTMLInputElement>("[data-event-entry] input[type=radio]").map((i) => i.value)).toEqual(["r1", "r2"]);
    const search = one<HTMLInputElement>("[data-event-entry] input[type=search]")!;
    search.value = "沒有"; search.dispatchEvent(new Event("input")); search.form!.requestSubmit(); await settled();
    expect(m.cards.mock.calls.at(-1)![1]).toMatchObject({ q: "沒有", page: 1 });
    expect(picker()!.textContent).toContain(T("mine.searchEmpty", { q: "沒有" }));
  });

  it("replacing asks first and names both cards", async () => {
    entries.cup = [entry("old", { review: "pending" })];
    await open();
    expect(rows()[0]!.textContent).toContain("舊卡");
    await press(named(rows()[0]!, T("events.mine.replace")));
    await pick("r1");
    await press(one("[data-event-entry] [data-confirm]"));
    expect(confirmBox()!.textContent).toContain("舊卡");
    expect(confirmBox()!.textContent).toContain("夜行偵探");
    expect(confirmBox()!.textContent).toContain(T("events.mine.replace.message", { old: "舊卡", new: "夜行偵探" }));
    expect(writes()).toEqual([]);
    await confirm();
    expect([writes(), entries.cup.map((e) => e.roleId), rows().map((r) => r.textContent!.includes("夜行偵探"))]).toEqual([[PUT], ["r1"], [true]]);
  });

  it("withdrawing says what happens, then the page follows", async () => {
    entries.cup = [entry("old", { review: "pending" })];
    await open();
    await press(named(rows()[0]!, T("events.mine.withdraw")));
    expect(confirmBox()!.textContent).toContain(T("events.mine.withdraw.message"));
    expect(writes()).toEqual([]);
    await press(one('[role="alertdialog"] [data-cancel]'));
    expect([writes(), rows().length]).toEqual([[], 1]);
    // 回應遺失：伺服器其實退了，再按一次照樣成功
    refuse = [{ match: /^DELETE/, with: () => { entries.cup = []; return offline(); } }, { match: /^DELETE/, with: error(404, "not_found") }];
    await press(named(rows()[0]!, T("events.mine.withdraw")));
    await confirm();
    expect(confirmBox()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.unsure"));
    await confirm();
    expect([writes(), confirmBox(), rows().length, enterButton()!.disabled]).toEqual([["DELETE /me/card-events/cup/entry/old", "DELETE /me/card-events/cup/entry/old"], null, 0, false]);
  });

  it.each([
    ["none", {}, "events.mine.none", "events.enter.toReview"],
    ["in review", { review: "pending" }, "mine.badge.pending", null],
    ["approved", { review: "approved" }, "events.mine.approved", null],
    ["rejected", { review: "rejected" }, "mine.badge.rejected", "events.mine.fix"],
  ])("my entries: %s", async (_name, o, label, link) => {
    entries.cup = [entry("r1", o as Partial<Entry>)];
    await open();
    expect(rows()[0]!.textContent).toContain(T(label));
    const a = rows()[0]!.querySelector("a[data-fix]");
    expect(a && [a.textContent!.trim(), a.getAttribute("href")]).toEqual(link && [T(link), "/cards/r1/edit?section=publish"]);
    expect(named(rows()[0]!, T("events.mine.withdraw"))).toBeTruthy();
  });

  it("a removed card says so, offers nothing to press and frees the place", async () => {
    entries.cup = [entry("r1", { removed: true, review: "none" })];
    await open();
    expect(rows()[0]!.textContent).toContain(T("events.mine.removed"));
    expect(rows()[0]!.textContent).toContain(T("events.mine.removed.hint"));
    expect([rows()[0]!.querySelectorAll("button, a").length, enterButton()!.disabled]).toEqual([0, false]);
  });

  it("after the content deadline nothing can be changed, and a card that did not pass says it will not appear", async () => {
    events = [cup({ phase: "locked", contentUntil: NOW - 1000 })];
    entries.cup = [entry("r1", { review: "rejected" })];
    await open();
    expect(rows()[0]!.textContent).toContain(T("events.mine.missed"));
    expect(rows()[0]!.querySelectorAll("button, a").length).toBe(0);
  });

  it("a failed read of my entries offers another try without hiding the page", async () => {
    refuse = [{ match: /^GET \/me/, with: error(503, "x") }];
    await open();
    const box = one("[data-my-entries]")!;
    expect(box.querySelector('[role="alert"]')).toBeTruthy();
    entries.cup = [entry("r1")];
    await press(named(box, T("home.retry")));
    expect(rows().length).toBe(1);
  });
});

describe("refusals while a card is entered", () => {
  it("sharing: the page that did not know the entry explains the refusal", async () => {
    setEventsForTest(false);
    m.change.mockRejectedValue(new VisibilityError(409, { error: "event_entry_locked" }));
    await mount(CardOwnerActions, "/cards/100021", { card });
    await press(one(".author-visibility > button"));
    await press(one('.visibility-picker input[value="unlisted"]'));
    await press(one("[data-visibility-apply]"));
    expect(one('.visibility-dialog [role="alert"]')!.textContent).toContain(T("events.error.event_entry_locked"));
  });

  it("editing: saving in the editor explains that the content is locked and changes nothing", async () => {
    refuse = [{ match: /^POST \/cards\/r1\/edit/, with: error(409, "event_content_locked") }];
    await mount(CardEditorPage, "/cards/r1/edit");
    const field = one<HTMLInputElement>("#f-name")!;
    field.value = "新名字"; field.dispatchEvent(new Event("input")); await settled();
    one<HTMLFormElement>("form")!.requestSubmit(); await settled();
    expect(el.textContent).toContain(T("events.error.event_content_locked"));
    expect(field.value).toBe("新名字");
  });

  it("after the content deadline: no submission, and cancelling the review says it gives this edition up", async () => {
    events = [cup({ phase: "locked" })];
    entries.cup = [entry("r1", { review: "pending" })];
    m.visibility.mockResolvedValue({ workVisibility: policy({ review: "pending", actions: ["set_private", "set_unlisted", "cancel_review"] }) });
    await mount(CardOwnerActions, "/cards/100021", { card });
    await press(one(".author-visibility > button"));
    const box = one(".visibility-picker")!;
    expect(box.textContent).toContain(T("visibility.event.locked", { title: "織夢杯" }));
    expect([...box.querySelectorAll<HTMLInputElement>("input[type=radio]")].map((i) => [i.value, i.disabled])).toEqual([["private", false], ["unlisted", true], ["public", true]]);
    await press(named(box, T("visibility.action.cancelReview")));
    expect(box.querySelector(".visibility-effect")!.textContent).toContain(T("visibility.event.giveUp", { title: "織夢杯" }));
  });

  it("before it, cancelling says the card stays on the list and has to pass again", async () => {
    entries.cup = [entry("r1", { review: "pending" })];
    m.visibility.mockResolvedValue({ workVisibility: policy({ review: "pending", actions: ["set_private", "set_unlisted", "cancel_review"] }) });
    await mount(CardOwnerActions, "/cards/100021", { card });
    await press(one(".author-visibility > button"));
    await press(named(one(".visibility-picker")!, T("visibility.action.cancelReview")));
    expect(one(".visibility-effect")!.textContent).toContain(T("visibility.event.keep", { title: "織夢杯" }));
  });
});

describe("copy", () => {
  /** 作者會遇到的碼（src/card-events.ts、src/work-sharing-commands.ts）；只有站方會遇到的在賽事管理頁那個任務 */
  const AUTHOR_CODES = ["event_signup_not_open", "event_signup_closed", "event_entry_removed", "event_card_public", "event_card_shared", "event_replace_invalid", "event_card_taken", "event_entry_limit", "event_entry_locked", "event_content_locked"];
  const FILES: Record<string, Record<string, string>> = { "zh-Hant": zhHant, "zh-Hans": zhHans, en, ja, ko };
  it.each(AUTHOR_CODES)("%s tells the author what to do, in five languages", async (code) => {
    const { describeApiError } = await import("../src/lib/api");
    for (const [locale, text] of Object.entries(FILES)) {
      expect(text[`events.error.${code}`], locale).toBeTruthy();
      await applyLocale(locale);
      expect(describeApiError(409, code)).toBe(text[`events.error.${code}`]);
    }
  });
});
