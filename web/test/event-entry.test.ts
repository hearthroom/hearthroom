/**
 * 作者報名的三個入口：賽事頁選卡、編輯器報名，以及送審時順便選。
 * 最要緊的是送審那三條路：沒開功能的人一步、一個請求都不多；選了賽事的卡不會被當成一般卡發布，反過來也不會。
 * 伺服器是一個記得報名列的假 fetch，`sent` 記下真的送出去的請求與順序。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, type App, type Component } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";

const sent = vi.hoisted(() => [] as string[]);
const m = vi.hoisted(() => ({ visibility: vi.fn(), change: vi.fn(), op: vi.fn(), register: vi.fn(), cards: vi.fn(), ask: vi.fn(), detail: vi.fn(), askEvent: vi.fn(), complete: vi.fn() }));
vi.mock("../src/lib/work-visibility-capability", async () => { const v = await import("vue"); return { useWorkVisibilityCapability: () => v.ref(true) }; });
vi.mock("../src/lib/work-visibility", async (o) => ({ ...(await o<object>()), fetchWorkVisibility: m.visibility, changeWorkVisibility: m.change, fetchVisibilityOperation: m.op }));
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
  provisionRole: async () => ({ roleId: "r1" }), completeRoleProvision: m.complete, patchRoleDocument: async () => ({}),
  registerCardIdentity: async () => ({ num: 100021, provider: "arkolink", sourceRoleId: "r1" }),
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
import AuthorVisibility from "../src/components/AuthorVisibility.vue";
import CardOwnerActions from "../src/components/CardOwnerActions.vue";
import EventChoiceDialog from "../src/components/EventChoiceDialog.vue";
import { ApiError } from "../src/lib/api";
import * as lib from "../src/lib/card-events";
import { confirmState } from "../src/lib/confirm";
import { setEventsForTest, watchFeatures } from "../src/lib/features";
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
type Entry = { roleId: string; name: string | null; coverUrl: null; review: string; group: number | null; enteredAt: number; removed?: true; published?: true; resubmit?: true; autoStatus?: string; waitsUntil?: number };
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
  m.op.mockReset().mockRejectedValue(new TypeError("Failed to fetch"));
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
/** 使用者真的按鍵時事件從焦點所在處冒上來；焦點掉出彈層時是 body */
const key = async (k: string) => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); await settled(); };
const writes = () => sent.filter((s) => !s.startsWith("GET"));
const PUT = "PUT /me/card-events/cup/entry", POST = "POST /cards";

/** 三條送審的路：各自打開「公開範圍」，選公開、按送審 */
const card = { id: "100021", num: 100021, provider: "arkolink", roleId: "sealed", sourceRoleId: "r1", status: "approved", name: "夜行偵探", author: { accountNumId: 22, name: "作者" } };
const PATHS: [string, () => Promise<void>, () => boolean][] = [
  ["card page", async () => { await mount(CardOwnerActions, "/cards/100021", { card }); await press(one(".author-visibility > button")); }, () => one<HTMLButtonElement>(".author-visibility > button")!.disabled],
  ["my cards", async () => { await mount(MyCardsPage, "/mine"); await press(one(".card__more-btn")); await press(named(document, T("visibility.menu"))); }, () => !!one('.card [aria-busy="true"], .card :disabled')],
  ["editor", async () => { await mount(CardEditorPage, "/cards/r1/edit?section=publish"); }, () => one<HTMLInputElement>('.visibility-picker input[value="private"]')!.disabled],
];
async function submitFrom(open: () => Promise<void>) {
  await open();
  await press(one('.visibility-picker input[value="public"]'));
  await press(one("[data-visibility-apply]"));
}

describe.each(PATHS)("submitting from the %s", (_name, open, isBusy) => {
  const again = async () => { app!.unmount(); el.remove(); document.body.innerHTML = ""; sent.length = 0; await submitFrom(open); };
  const back = () => press(one('[role="alertdialog"] [data-cancel]'));
  const entered = (title = "織夢杯") => T("events.submit.entered", { title });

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
    m.visibility.mockResolvedValue({ workVisibility: policy({ policyRevision: "after-private-bind" }) });
    await confirm();
    expect(writes()).toEqual([PUT, POST]);
    expect(m.register.mock.calls[0]![7]).toMatchObject({ policyRevision: "after-private-bind", approvalRevision: "0" });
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

  it.each([["did", true], ["did not", false]])("backing out after a lost entry that %s arrive: the page says it is unsure, reads again, and the next submission knows", async (_s, arrived) => {
    refuse = [{ match: /^PUT/, with: () => { if (arrived) entries.cup = [entry("r1")]; return offline(); } }];
    await submitFrom(open);
    await pickEvent("cup");
    await confirm();
    const reads = m.visibility.mock.calls.length; sent.length = 0;
    await back();
    expect(el.textContent).toContain(T("events.submit.maybe", { title: "織夢杯" }));
    expect([m.visibility.mock.calls.length > reads, sent]).toEqual([true, ["GET /card-events", "GET /me/card-events/cup"]]);
    await again();
    expect([!!choice(), !!confirmBox()]).toEqual([!arrived, arrived]);
    if (!arrived) return;
    expect(confirmBox()!.textContent).toContain(entered());
    expect(confirmBox()!.textContent).toContain(T("events.ask.hold"));
    await confirm();
    expect(writes()).toEqual([POST]);
  });

  it("a card entered in a trial edition is told again that it will not be published", async () => {
    events = [cup({ rehearsal: true })]; entries.cup = [entry("r1")];
    await submitFrom(open);
    expect([choice(), confirmBox()!.textContent!.includes(entered()), confirmBox()!.textContent!.includes(T("events.ask.trial"))]).toEqual([null, true, true]);
  });

  it("a card entered after entries closed is told it is entered, and only the submission is sent", async () => {
    events = [cup({ phase: "closed" })]; entries.cup = [entry("r1")];
    await submitFrom(open);
    expect([choice(), confirmBox()!.textContent!.includes(entered()), confirmBox()!.textContent!.includes(T("events.ask.hold"))]).toEqual([null, true, true]);
    await confirm();
    expect(writes()).toEqual([POST]);
  });

  it("after the content lock refuses the submission it does not say to submit again", async () => {
    events = [cup({ phase: "closed" })]; entries.cup = [entry("r1")];
    m.register.mockRejectedValueOnce(new ApiError(409, "fixture refusal", "event_content_locked"));
    await submitFrom(open);
    await confirm();
    const text = confirmBox()!.textContent!;
    expect([text.includes("fixture refusal"), text.includes(T("events.submit.left", { title: "織夢杯" }))]).toEqual([true, false]);
  });

  it("a refused entry is read again too, and the page claims nothing", async () => {
    refuse = [{ match: /^PUT/, with: error(409, "event_card_public") }];
    await submitFrom(open); await pickEvent("cup"); await confirm();
    const reads = m.visibility.mock.calls.length;
    await back();
    expect([m.visibility.mock.calls.length > reads, el.textContent!.includes("織夢杯」。")]).toEqual([true, false]);
  });

  // 裁決 D-20261221-01：「有連結的人」的卡可以選賽事，確認框說明後果，按下才改為僅自己，再報名、送審
  describe("a card shared by link", () => {
    let current: ReturnType<typeof policy>;
    beforeEach(() => {
      current = policy({ access: "unlisted", effectiveAccess: "link" });
      m.visibility.mockImplementation(async () => ({ workVisibility: current }));
      m.change.mockImplementation(async (_i: string, _t: string, _p: string, cmd: { operationId: string }) => {
        sent.push("POST visibility"); current = policy({ policyRevision: "after-switch" });
        return { operation: { operationId: cmd.operationId, state: "complete" }, workVisibility: current };
      });
    });

    it("can choose the event, is told what entering does, and the switch comes first", async () => {
      await submitFrom(open);
      expect(one<HTMLInputElement>('[data-event-choice] input[value="cup"]')!.disabled).toBe(false);
      expect(one("[data-event-choice] [data-link-note]")).toBeNull();
      await press(one('[data-event-choice] input[value="cup"]'));
      expect(one("[data-event-choice] [data-link-note]")!.textContent).toContain(T("events.enter.linkNote"));
      await press(one("[data-event-choice] [data-next]"));
      expect(confirmBox()!.textContent).toContain(T("events.enter.linkNote"));
      expect(confirmBox()!.querySelector("[data-confirm]")!.textContent!.trim()).toBe(T("events.submit.switchConfirm"));
      expect(writes()).toEqual([]);
      await confirm();
      expect(writes()).toEqual(["POST visibility", PUT, POST]);
      expect(m.change.mock.calls[0]!.slice(0, 2)).toEqual(["r1", "tok"]);
      expect(m.change.mock.calls[0]![3]).toMatchObject({ targetAccess: "private" });
      // 送審綁的是改完之後的版本
      expect(m.register.mock.calls[0]![7]).toMatchObject({ policyRevision: "after-switch" });
    });

    it("backing out of the confirm changes nothing", async () => {
      await submitFrom(open); await pickEvent("cup"); await back();
      expect([m.change.mock.calls.length, writes()]).toEqual([0, []]);
    });

    it("choosing not to enter submits it as it is", async () => {
      await submitFrom(open); await pickEvent("");
      expect(confirmBox()!.textContent).not.toContain(T("events.enter.linkNote"));
      await confirm();
      expect([m.change.mock.calls.length, writes()]).toEqual([0, [POST]]);
    });

    it("a refused switch enters and submits nothing", async () => {
      m.change.mockRejectedValue(new VisibilityError(409, { error: "conflict" }));
      await submitFrom(open); await pickEvent("cup"); await confirm();
      expect(writes()).toEqual([]);
      expect(confirmBox()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.submit.switchFailed"));
    });

    it("an unconfirmed switch says so and sends nothing else", async () => {
      m.change.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      await submitFrom(open); await pickEvent("cup"); await confirm();
      expect(writes()).toEqual([]);
      expect(confirmBox()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.submit.switchUnsure"));
    });

    it("a refused entry after the switch says the card is now only me", async () => {
      refuse = [{ match: /^PUT/, with: error(409, "event_signup_closed") }];
      await submitFrom(open); await pickEvent("cup"); await confirm();
      expect(writes()).toEqual(["POST visibility", PUT]);
      expect(confirmBox()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.submit.switchedRefused", { reason: T("events.error.event_signup_closed") }));
      // 已經改好了：再按只剩報名，按鈕與說明不再提改為僅自己
      expect([confirmBox()!.querySelector("[data-confirm]")!.textContent!.trim(), confirmBox()!.textContent!.includes(T("events.enter.linkNote"))]).toEqual([T("events.submit.confirm"), false]);
      await back();
      expect(el.textContent).toContain(T("events.submit.switchedRefused", { reason: T("events.error.event_signup_closed") }));
    });

    it("a switch the server never received is sent again, as the same request, on the next press", async () => {
      m.change.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      m.op.mockRejectedValue(new VisibilityError(404, { error: "visibility_operation_not_found" }));
      await submitFrom(open); await pickEvent("cup"); await confirm();
      expect(confirmBox()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.submit.switchUnsure"));
      await confirm();
      expect(writes()).toEqual(["POST visibility", PUT, POST]);
      expect(m.change.mock.calls[1]![3].operationId).toBe(m.change.mock.calls[0]![3].operationId);
    });
  });

  it("looks busy while the editions are being read, and not afterwards", async () => {
    let answer = () => {};
    refuse = [{ match: /^GET \/card-events/, with: () => new Promise<Response>((r) => { answer = () => r(Response.json({ items: [], current: null, now: NOW, nextAt: null })); }) }];
    // 面板自己也會讀屆次：先讓它讀完，再開始攔
    const held = refuse; refuse = [];
    await open(); await press(one('.visibility-picker input[value="public"]'));
    refuse = held;
    await press(one("[data-visibility-apply]"));
    expect([isBusy(), choice(), confirmBox()]).toEqual([true, null, null]);
    answer(); await settled();
    expect([isBusy(), !!confirmBox()]).toEqual([false, true]);
  });

  it.each([["cover_required"], ["preset_tag_required"]])("%s after the entry: the card stays entered, the author is told, and the retry only submits", async (code) => {
    m.register.mockRejectedValueOnce(new ApiError(409, "fixture", code));
    await submitFrom(open); await pickEvent("cup"); await confirm();
    expect([confirmBox(), writes(), entries.cup!.map((e) => e.roleId)]).toEqual([null, [PUT], ["r1"]]);
    expect(el.textContent).toContain(T("events.submit.left", { title: "織夢杯" }));
    await again();
    expect([choice(), confirmBox()!.textContent!.includes(entered())]).toEqual([null, true]);
    await confirm();
    expect(writes()).toEqual([POST]);
  });

  it("a lost answer to the submission is called unknown, not unfinished", async () => {
    m.register.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await submitFrom(open); await pickEvent("cup"); await confirm();
    const unknown = T("events.submit.unknown", { title: "織夢杯" }), left = T("events.submit.left", { title: "織夢杯" });
    expect([confirmBox()!.textContent!.includes(unknown), confirmBox()!.textContent!.includes(left)]).toEqual([true, false]);
    await back();
    expect([el.textContent!.includes(unknown), el.textContent!.includes(left)]).toEqual([true, false]);
  });

  it("the reason a review is too short survives on the page next to the entry message", async () => {
    m.register.mockRejectedValueOnce(new ApiError(422, "字數不足的原因", "review_length_insufficient"));
    await submitFrom(open); await pickEvent("cup"); await confirm(); await back();
    expect(el.textContent).toContain("字數不足的原因");
    expect(el.textContent).toContain(T("events.submit.left", { title: "織夢杯" }));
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
  const ask = (roleId = "r1") => {
    const box = { got: undefined as unknown };
    void lib.askEvent(roleId).then((v) => { box.got = v; });
    return box;
  };

  it.each([["closed", false], ["never decided", null]])("answers at once and asks nothing while the feature is %s", async (_s, on) => {
    setEventsForTest(on);
    expect([await lib.askEvent("r1"), sent]).toEqual([{ eventId: null }, []]);
  });
  it("a card from another service is not asked about", async () => {
    expect([await lib.askEvent("r1", { provider: "retired" as never }), sent]).toEqual([{ eventId: null }, []]);
  });
  it("a card already entered is not asked twice", async () => {
    entries.cup = [entry("r1")];
    expect([await lib.askEvent("r1"), choice(), writes()]).toMatchObject([{ eventId: null, event: { id: "cup" } }, null, []]);
  });
  it("does not ask about a card entered in an edition whose entries have closed", async () => {
    events = [cup(), cup({ id: "old", title: "上一屆", phase: "closed" })];
    entries.old = [entry("r1")];
    expect([await lib.askEvent("r1"), choice()]).toMatchObject([{ eventId: null, event: { id: "old" } }, null]);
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
    (document.activeElement as HTMLElement).blur(); // 點了彈層裡的字
    await key("Tab");
    expect(choice()!.contains(document.activeElement)).toBe(true);
    (document.activeElement as HTMLElement).blur();
    await key("Escape");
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

it("sign-up closing after a lost answer still leaves the entry unknown, so it is not called refused", async () => {
  const entry = lib.eventSubmission({ eventId: "cup", event: cup() as never }, "r1"), submit = vi.fn(), maybe = T("events.submit.maybe", { title: "織夢杯" });
  refuse = [{ match: /^PUT/, with: offline }, { match: /^PUT/, with: error(409, "event_signup_closed") }];
  await expect(entry.send("tok", submit)).rejects.toThrow(T("events.submit.unsure"));
  await expect(entry.send("tok", submit)).rejects.toThrow(maybe);
  expect([entry.message(""), entry.unfinished, submit.mock.calls.length]).toEqual([maybe, true, 0]);
});

describe("enrollment in the editor", () => {
  const open = () => mount(CardEditorPage, "/cards/r1/edit?section=publish");
  it("saves a new card privately before entering and leaves publication to the author", async () => {
    m.complete.mockImplementationOnce(async () => { sent.push("SAVE"); });
    await mount(CardEditorPage, "/create?section=publish");
    const name = one<HTMLInputElement>("#f-name")!;
    name.value = "New event card";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    await settled();
    await press(one('[data-enter-event="cup"]'));
    expect(writes()).toEqual([]);
    await confirm();
    expect(m.complete).toHaveBeenCalledWith("r1", expect.objectContaining({ visibility: "private" }), "tok");
    expect(writes()).toEqual(["SAVE", PUT]);
    expect(entries.cup).toMatchObject([{ roleId: "r1", review: "none" }]);
    expect(one("[data-editor-events]")!.textContent).toContain(T("events.editor.pre"));
  });

  it("enters privately, opens the replacement picker and can cancel without submitting", async () => {
    await open();
    await press(one('[data-enter-event="cup"]'));
    expect(confirmBox()!.textContent).toContain(T("events.editor.rules"));
    await confirm();
    expect(writes()).toEqual([PUT]);
    expect(one("[data-editor-events]")!.textContent).toContain(T("events.editor.pre"));
    expect(one<HTMLInputElement>('.visibility-picker input[value="unlisted"]')!.disabled).toBe(true);
    await press(one("[data-editor-replace]"));
    expect(one("[data-event-entry]")).toBeTruthy();
    await key("Escape");
    await press(one("[data-editor-withdraw]"));
    await confirm();
    expect(writes()).toEqual([PUT, "DELETE /me/card-events/cup/entry/r1"]);
    expect(one('[data-enter-event="cup"]')).toBeTruthy();
  });

  // 裁決 D-20261221-01：發布區的報名列也一樣，「有連結的人」的卡確認後先改為僅自己再報名
  describe("a card shared by link", () => {
    let current: ReturnType<typeof policy>;
    const cancelConfirm = () => press(one('[role="alertdialog"] [data-cancel]'));
    const alert = () => one("[data-editor-events] [role=alert]")!.textContent;
    beforeEach(() => {
      current = policy({ access: "unlisted", effectiveAccess: "link" });
      m.visibility.mockImplementation(async () => ({ workVisibility: current }));
      m.change.mockImplementation(async (_i: string, _t: string, _p: string, cmd: { operationId: string }) => {
        sent.push("POST visibility"); current = policy({ policyRevision: "after-switch" });
        return { operation: { operationId: cmd.operationId, state: "complete" }, workVisibility: current };
      });
    });

    it("can enter, is told what entering does, and the switch comes first", async () => {
      await open();
      expect(one('[data-enter-event="cup"]')!.getAttribute("aria-disabled")).toBe("false");
      await press(one('[data-enter-event="cup"]'));
      expect(confirmBox()!.textContent).toContain(T("events.enter.linkNote"));
      expect(confirmBox()!.querySelector("[data-confirm]")!.textContent!.trim()).toBe(T("events.enter.switchConfirm"));
      await confirm();
      expect(writes()).toEqual(["POST visibility", PUT]);
      expect(m.change.mock.calls[0]![3]).toMatchObject({ targetAccess: "private" });
      expect(one("[data-editor-events]")!.textContent).toContain(T("events.editor.pre"));
    });

    it("backing out changes nothing", async () => {
      await open(); await press(one('[data-enter-event="cup"]')); await cancelConfirm();
      expect([m.change.mock.calls.length, writes()]).toEqual([0, []]);
    });

    it("a refused switch enters nothing", async () => {
      m.change.mockRejectedValue(new VisibilityError(409, { error: "conflict" }));
      await open(); await press(one('[data-enter-event="cup"]')); await confirm();
      expect(writes()).toEqual([]);
      expect(alert()).toContain(T("events.enter.switchFailed"));
    });

    it("a refused entry after the switch says the card is now only me", async () => {
      refuse = [{ match: /^PUT/, with: error(409, "event_signup_closed") }];
      await open(); await press(one('[data-enter-event="cup"]')); await confirm();
      expect(writes()).toEqual(["POST visibility", PUT]);
      expect(alert()).toContain(T("events.enter.switchedNotEntered", { reason: T("events.error.event_signup_closed") }));
    });

    it("keeps an unfinished switch where the page's visibility controls look for it", async () => {
      const identity = useSession().profile!.identities[0]!;
      identity.externalId = 99;
      try {
        m.change.mockRejectedValue(new TypeError("Failed to fetch"));
        await open(); await press(one('[data-enter-event="cup"]')); await confirm();
        expect(alert()).toContain(T("events.enter.switchUnsure"));
        expect(Object.keys(localStorage).filter((k) => k.startsWith("hr.visibility.v1:")).map((k) => k.split(":").slice(-2).join(":"))).toEqual(["99:r1"]);
      } finally { identity.externalId = 22; }
    });

    it("the visibility controls wait while the card is being switched and entered", async () => {
      let answer = () => {};
      m.change.mockImplementation((_i: string, _t: string, _p: string, cmd: { operationId: string }) => new Promise((r) => { answer = () => { current = policy({ policyRevision: "after-switch" }); r({ operation: { operationId: cmd.operationId, state: "complete" }, workVisibility: current }); }; }));
      await open(); await press(one('[data-enter-event="cup"]'));
      one<HTMLButtonElement>('[role="alertdialog"] [data-confirm]')!.click(); await settled();
      expect(one<HTMLInputElement>('.visibility-picker input[value="unlisted"]')!.disabled).toBe(true);
      answer(); await settled();
      expect(writes()).toEqual([PUT]);
    });

    it("a card that has been public still cannot enter", async () => {
      current = policy({ access: "unlisted", everPublic: true });
      await open();
      expect(one('[data-enter-event="cup"]')!.getAttribute("aria-disabled")).toBe("true");
      await press(one('[data-enter-event="cup"]'));
      expect([one("[data-event-reason]")!.textContent, confirmBox(), writes()]).toEqual([T("events.enter.public"), null, []]);
    });
  });

  it("explains full events on hover and tap without attempting entry", async () => {
    entries.cup = [entry("other")];
    events.push(cup({ id: "later", phase: "upcoming" }));
    await open();
    expect(one('[data-enter-event="later"]')).toBeNull();
    const button = one('[data-enter-event="cup"]')!;
    expect(button.getAttribute("aria-disabled")).toBe("true");
    button.dispatchEvent(new MouseEvent("mouseenter")); await nextTick();
    expect(one("[data-event-reason]")!.textContent).toContain(T("events.ask.full", { n: 1 }, 1));
    button.dispatchEvent(new MouseEvent("mouseleave")); await nextTick();
    expect(one("[data-event-reason]")).toBeNull();
    await press(button);
    expect(one("[data-event-reason]")).toBeTruthy();
    expect([writes(), confirmBox()]).toEqual([[], null]);
  });

  it("shows an approved private entry as waiting for release in the visibility controls", async () => {
    entries.cup = [entry("r1", { review: "approved" })];
    m.visibility.mockResolvedValue({ workVisibility: policy({ review: "pending", actions: ["set_private", "cancel_review"] }) });
    await open();
    expect(one(".visibility-picker")!.textContent).toContain(T("events.mine.approved"));
    expect(one(".visibility-picker")!.textContent).not.toContain(T("mine.badge.pending"));
    expect(el.textContent).not.toContain(T("visibility.state.pendingEditor"));
  });

  it("the publish section also says a rejected entry has to be resubmitted", async () => {
    entries.cup = [entry("r1", { review: "rejected", resubmit: true })];
    await open();
    expect(one("[data-editor-events]")!.textContent).toContain(T("events.mine.resubmit", { time: monthDayTime(NOW + 6 * DAY) }));
    expect(one("[data-editor-events] .enroll-act")).toBeTruthy();
    expect(one("[data-editor-events]")!.textContent).not.toContain(T("events.editor.rules"));
  });

  it("tells the author the card is waiting for quota and until when, and to resubmit once it was changed", async () => {
    events = [cup({ phase: "closed", contentUntil: NOW + 2 * DAY })];
    entries.cup = [entry("r1", { autoStatus: "waiting", waitsUntil: NOW + DAY })];
    await open();
    expect(one("[data-editor-events]")!.textContent).toContain(T("events.auto.waiting", { time: monthDayTime(NOW + DAY) }));
    expect(one("[data-editor-events] .enroll-act")).toBeNull();
    app!.unmount(); el.remove();
    entries.cup = [entry("r1", { autoStatus: "edited" })];
    await open();
    expect(one("[data-editor-events] .enroll-act")!.textContent).toBe(T("events.mine.resubmit", { time: monthDayTime(NOW + 2 * DAY) }));
  });

  it.each([false, true])("says once that a waiting card goes out by itself, never to come back next Monday (shared device: %s)", async (deviceShared) => {
    const note = T("events.auto.waiting", { time: monthDayTime(NOW + DAY) }), full = T(deviceShared ? "mine.quota.exceededDevice" : "mine.quota.exceeded");
    const times = (text: string) => document.body.textContent!.split(text).length - 1;
    m.cards.mockResolvedValue(page([mineCard("r1", "夜行偵探")], { quota: { used: 3, limit: 3, weekStart: NOW - DAY, weekEnd: NOW + 6 * DAY, deviceShared } }));
    events = [cup({ phase: "closed", contentUntil: NOW + 2 * DAY })];
    const publicOff = () => one<HTMLInputElement>('.visibility-picker input[value="public"]')!.disabled;
    entries.cup = [entry("r1", { autoStatus: "waiting", waitsUntil: NOW + DAY })];
    await open();
    expect([times(note), times(full), publicOff()]).toEqual([1, 0, true]);
    app!.unmount(); el.remove();
    // 公開範圍彈窗沒有上面那一區，等待說明寫在選項底下
    await mount(MyCardsPage, "/mine"); await press(one(".card__more-btn")); await press(named(document, T("visibility.menu")));
    const dialog = one(".visibility-dialog")!.textContent!;
    expect([dialog.includes(note), dialog.includes(full), publicOff()]).toEqual([true, false, true]);
    app!.unmount(); el.remove(); document.body.innerHTML = "";
    // 不在等待的卡照舊
    entries.cup = [entry("r1", { autoStatus: "failed" })];
    await open();
    expect([times(note), times(full), publicOff()]).toEqual([0, 1, true]);
  });

  // 名額和參賽狀態分開讀：參賽狀態還沒回來時，不能先說「下週一再來」
  describe.each(PATHS)("quota is used up and the entry is slow to load on the %s", (name, show) => {
    const full = () => T("mine.quota.exceeded"), says = (text: string) => document.body.textContent!.includes(text);
    const publicOff = () => one<HTMLInputElement>('.visibility-picker input[value="public"]')!.disabled;
    let release: (() => void)[];
    beforeEach(async () => {
      release = [];
      m.cards.mockResolvedValue(page([mineCard("r1", "夜行偵探")], { quota: { used: 3, limit: 3, weekStart: NOW - DAY, weekEnd: NOW + 6 * DAY } }));
      events = [cup({ phase: "closed", contentUntil: NOW + 2 * DAY })];
    });
    const slow = (answer: () => Response) => { for (let i = 0; i < 6; i++) refuse.push({ match: /GET .*\/me\/card-events\/cup/, with: () => new Promise<Response>((done) => release.push(() => done(answer()))) }); };
    const finish = async () => { release.forEach((go) => go()); await settled(); };

    it("never shows the old line to a waiting card", async () => {
      slow(() => Response.json({ entries: [entry("r1", { autoStatus: "waiting", waitsUntil: NOW + DAY })], limit: 1 }));
      await show();
      expect([release.length > 0, says(full()), publicOff()]).toEqual([true, false, true]);
      await finish();
      expect([says(full()), says(T("events.auto.waiting", { time: monthDayTime(NOW + DAY) })), publicOff()]).toEqual([false, true, true]);
    });

    it("explains the quota once the card turns out not to be entered", async () => {
      slow(() => Response.json({ entries: [], limit: 1 }));
      await show(); await finish();
      expect([says(full()), publicOff()]).toEqual([true, true]);
    });

    it("explains the quota when the entry cannot be read", async () => {
      slow(() => Response.json({ error: "internal" }, { status: 500 }));
      await show(); await finish();
      expect([says(full()), publicOff()]).toEqual([true, true]);
    });

    it("explains the quota at once when events are not open", async () => {
      setEventsForTest(false);
      await show();
      expect([says(full()), publicOff(), sent]).toEqual([true, true, []]);
    });

    it("stays quiet while it is still unknown whether events are open", async () => {
      setEventsForTest(null);
      slow(() => Response.json({ entries: [entry("r1", { autoStatus: "waiting", waitsUntil: NOW + DAY })], limit: 1 }));
      await show();
      expect([says(full()), publicOff()]).toEqual([false, true]);
      setEventsForTest(true); await settled();
      expect([release.length > 0, says(full())]).toEqual([true, false]);
      await finish();
      expect([says(full()), says(T("events.auto.waiting", { time: monthDayTime(NOW + DAY) }))]).toEqual([false, true]);
    });

    it("explains the quota once events turn out not to be open", async () => {
      setEventsForTest(null);
      await show(); setEventsForTest(false); await settled();
      expect([says(full()), publicOff(), sent]).toEqual([true, true, []]);
    });
  });

  describe("quota is used up and the entry has to be read again", () => {
    const full = () => document.body.textContent!.includes(T("mine.quota.exceeded"));
    const held = () => { let go = () => {}; refuse.push({ match: /GET .*\/me\/card-events\/cup/, with: () => new Promise<Response>((done) => { go = () => done(Response.json({ entries: [], limit: 1 })); }) }); return async () => { go(); await settled(); }; };
    beforeEach(() => { events = [cup({ phase: "closed", contentUntil: NOW + 2 * DAY })]; });

    it("waits for the new card's entry, whatever the old read does", async () => {
      const id = ref("r1"), first = held(), second = held();
      await mount({ setup: () => () => h(AuthorVisibility, { id: id.value, provider: "arkolink", actor: "a", name: "卡", token: async () => "tok", inline: true, quotaFull: true, quotaShared: false }) }, "/x");
      id.value = "r2"; await settled();
      await first(); expect(full()).toBe(false);
      await second(); expect(full()).toBe(true);
      const third = held(); id.value = "r3"; await settled();
      expect(full()).toBe(false);
      await third(); expect(full()).toBe(true);
    });

    it("waits again when the editor reads the entry anew", async () => {
      m.cards.mockResolvedValue(page([mineCard("r1", "夜行偵探")], { quota: { used: 3, limit: 3, weekStart: NOW - DAY, weekEnd: NOW + 6 * DAY } }));
      await mount(CardEditorPage, "/cards/r1/edit?section=publish");
      expect(full()).toBe(true);
      const release = [held(), held(), held()];
      await applyLocale("en"); await settled(); // 換語言會清掉報名清單重讀
      expect([!!one(".visibility-picker"), full()]).toEqual([true, false]);
      for (const go of release) await go();
      expect(full()).toBe(true);
    });
  });

  it("locks a live card at the server deadline, even before scoring ends", async () => {
    events = [cup({ phase: "running", contentUntil: NOW })];
    entries.cup = [entry("r1", { review: "approved", published: true })];
    await open();
    expect(one("[data-editor-events]")!.textContent).toContain(T("events.editor.locked"));
    expect(one<HTMLInputElement>('.visibility-picker input[value="public"]')!.disabled).toBe(true);
    expect(one("[data-visibility-apply]")).toBeNull();
  });

  it("keeps an entered card editable when signup closes and offers no new entry", async () => {
    events = [cup({ phase: "running", contentUntil: NOW + DAY })];
    entries.cup = [entry("r1", { review: "rejected" })];
    await open();
    expect(one("[data-editor-events]")!.textContent).toContain(T("events.editor.fixed"));
    expect(one("[data-editor-replace], [data-editor-withdraw], [data-enter-event]")).toBeNull();
    expect(one<HTMLInputElement>('.visibility-picker input[value="public"]')!.disabled).toBe(false);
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

  it("the banner lets the author swap or withdraw a pre-release card", async () => {
    entries.cup = [entry("r1", { review: "approved" })];
    await open();
    const banner = one("[data-event-banner]")!;
    expect(banner.textContent).toContain(T("events.editor.pre"));
    expect(named(banner, T("events.mine.replace"))).toBeTruthy();
    expect(named(banner, T("events.mine.withdraw"))).toBeTruthy();
  });

  it("an entry waiting for quota says so and offers no submission, until it was changed or the wait ran out", async () => {
    events = [cup({ phase: "closed", contentUntil: NOW + 2 * DAY })];
    const see = async (o: Partial<Entry>) => {
      entries.cup = [entry("r1", o)];
      await open();
      const row = rows()[0]!, got = [row.textContent!, !!row.querySelector("[data-fix]")] as const;
      app!.unmount(); el.remove();
      return got;
    };
    const [waiting, submit] = await see({ autoStatus: "waiting", waitsUntil: NOW + DAY });
    expect(waiting).toContain(T("events.auto.waiting.label"));
    expect(waiting).toContain(T("events.auto.waiting", { time: monthDayTime(NOW + DAY) }));
    expect(waiting).not.toContain(T("events.mine.none"));
    expect(submit).toBe(false);
    const edited = await see({ autoStatus: "edited" });
    expect([edited[0].includes(T("events.mine.resubmit", { time: monthDayTime(NOW + 2 * DAY) })), edited[1]]).toEqual([true, true]);
    const failed = await see({ autoStatus: "failed" });
    expect([failed[0].includes(T("events.auto.failed")), failed[1]]).toEqual([true, true]);
  });

  it("at the deadline a live entry no longer links to an update", async () => {
    entries.cup = [entry("r1", { review: "approved", published: true })];
    events = [cup({ phase: "running", contentUntil: NOW })];
    await open();
    expect(one("[data-event-banner] [data-fix]")).toBeNull();
    expect(rows()[0]!.textContent).toContain(T("events.editor.locked"));
  });

  it("after the start the banner links to updates only", async () => {
    entries.cup = [entry("r1", { review: "approved", published: true })];
    events = [cup({ phase: "running", contentUntil: NOW + 1 })];
    await open();
    expect(one("[data-event-banner] [data-fix]")?.textContent).toBe(T("events.editor.update"));
    expect(one("[data-event-banner] button")).toBeNull();
    expect(one("[data-event-banner]")!.textContent).not.toContain(T("events.editor.pre"));
  });

  it("the picker sends an unsubmitted card on to review", async () => {
    await open();
    await press(enterButton());
    expect(m.cards).toHaveBeenCalledWith("tok", expect.objectContaining({ access: "nonpublic" }));
    await pick("r1");
    await press(one("[data-event-entry] [data-confirm]"));
    expect(writes()).toEqual([PUT]);
    expect(picker()!.textContent).toContain(T("events.enter.send", { time: monthDayTime(events[0]!.groups[0]!.releaseAt) }));
    expect(named(picker()!, T("events.enter.toReview"))!.getAttribute("href")).toBe("/cards/r1/edit?section=publish");
    // 頁面自己也換成新的狀態
    expect(rows().map((r) => r.textContent!.includes("夜行偵探") && r.textContent!.includes(T("events.mine.none")))).toEqual([true]);
    expect(sent.filter((s) => s === "GET /card-events").length).toBe(2);
    await press(named(picker()!, T("dialog.close")));
    expect([picker(), enterButton(), el.textContent!.includes(T("events.enter.full", { n: 1 }, 1))]).toEqual([null, null, true]);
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
      link: [false, expect.stringContaining(T("events.enter.linked"))], ok: [false, expect.any(String)],
    });
  });

  // 裁決 D-20261221-01：規則不放寬，「有連結的人」的卡在彈窗裡說明後果，作者按下才改成僅自己再報名
  describe("a card shared by link", () => {
    const linkCard = () => mineCard("link", "分享中", { workVisibility: policy({ access: "unlisted", effectiveAccess: "link" }) });
    const switched = () => m.change.mockImplementation(async (_id: string, _t: string, _p: string, cmd: { operationId: string }) => {
      sent.push("POST visibility"); return { operation: { operationId: cmd.operationId, state: "complete" }, workVisibility: policy() };
    });
    beforeEach(() => {
      m.cards.mockResolvedValue(page([linkCard()]));
      m.visibility.mockResolvedValue({ workVisibility: policy({ access: "unlisted", effectiveAccess: "link" }) });
    });
    const go = () => one<HTMLButtonElement>("[data-event-entry] [data-confirm]");

    it("explains what entering does and switches it to only me before entering", async () => {
      switched();
      await open(); await press(enterButton());
      expect(one("[data-event-entry] [data-link-note]")).toBeNull();
      await pick("link");
      expect(one("[data-event-entry] [data-link-note]")!.textContent).toContain(T("events.enter.linkNote"));
      expect(go()!.textContent!.trim()).toBe(T("events.enter.switchConfirm"));
      await press(go());
      expect(m.change).toHaveBeenCalledWith("link", "tok", "arkolink", expect.objectContaining({ targetAccess: "private" }));
      expect(writes()).toEqual(["POST visibility", PUT]);
      expect(picker()!.textContent).toContain(T("events.enter.done", { name: "分享中", title: "織夢杯" }));
    });

    it("leaving without pressing changes nothing", async () => {
      await open(); await press(enterButton()); await pick("link");
      await press(one("[data-event-entry] [data-cancel]"));
      expect([m.change.mock.calls.length, writes()]).toEqual([0, []]);
    });

    it("a refused switch does not enter the card", async () => {
      m.change.mockRejectedValue(new VisibilityError(409, { error: "conflict" }));
      await open(); await press(enterButton()); await pick("link"); await press(go());
      expect(writes()).toEqual([]);
      expect(picker()!.querySelector('[role="alert"]')).toBeTruthy();
    });

    it("says the card is now only me when the entry itself is refused", async () => {
      switched();
      refuse = [{ match: /^PUT/, with: error(409, "event_signup_closed") }];
      await open(); await press(enterButton()); await pick("link"); await press(go());
      expect(writes()).toEqual(["POST visibility", PUT]);
      expect(picker()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.enter.switchedNotEntered", { reason: T("events.error.event_signup_closed") }));
      // 卡已經是僅自己：主按鈕回到一般的報名，說明也收起來
      expect([go()!.textContent!.trim(), one("[data-event-entry] [data-link-note]")]).toEqual([T("events.enter.confirm"), null]);
    });

    it("an unconfirmed switch says so and enters nothing", async () => {
      m.change.mockRejectedValue(new TypeError("Failed to fetch"));
      await open(); await press(enterButton()); await pick("link"); await press(go());
      expect(writes()).toEqual([]);
      expect(picker()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.enter.switchUnsure"));
    });

    it("a lost answer to the entry after the switch says the card is now only me", async () => {
      switched();
      refuse = [{ match: /^PUT/, with: offline }];
      await open(); await press(enterButton()); await pick("link"); await press(go());
      expect(picker()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.enter.switchedUnsure"));
    });

    it("swapping in a shared card says what the swap does to it", async () => {
      switched();
      entries.cup = [entry("old")];
      await open(); await press(named(rows()[0]!, T("events.mine.replace"))); await pick("link");
      expect(go()!.textContent!.trim()).toBe(T("events.enter.switchSwap"));
      await press(go());
      expect(confirmBox()!.textContent).toContain(T("events.enter.linkNote"));
      await press(named(confirmBox()!, T("events.enter.switchSwap")));
      expect(writes()).toEqual(["POST visibility", PUT]);
    });

    it("a switch the server never received is sent again, as the same request, on the next press", async () => {
      switched();
      m.change.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      m.op.mockRejectedValue(new VisibilityError(404, { error: "visibility_operation_not_found" }));
      await open(); await press(enterButton()); await pick("link"); await press(go());
      expect(picker()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.enter.switchUnsure"));
      await press(go());
      expect(writes()).toEqual(["POST visibility", PUT]);
      expect(m.change.mock.calls[1]![3].operationId).toBe(m.change.mock.calls[0]![3].operationId);
    });

    it("a card that has been public still cannot enter", async () => {
      m.cards.mockResolvedValue(page([mineCard("was", "公開過", { workVisibility: policy({ access: "unlisted", everPublic: true }) })]));
      await open(); await press(enterButton());
      expect(one<HTMLInputElement>('[data-event-entry] input[value="was"]')!.disabled).toBe(true);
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
    await key("Escape");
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

  it("after a refusal the keyboard is still in the picker: Tab stays inside and Esc closes it", async () => {
    let answer = (_r: Response) => {};
    refuse = [{ match: /^PUT/, with: () => new Promise<Response>((r) => { answer = r; }) }];
    await open(); await press(enterButton()); await pick("r1");
    await press(one("[data-event-entry] [data-confirm]"));
    (document.activeElement as HTMLElement).blur(); // 瀏覽器在按鈕停用時把焦點丟回 body
    answer(error(409, "event_card_public")()); await settled();
    expect(document.activeElement).toBe(one("[data-event-entry] [data-confirm]"));
    (document.activeElement as HTMLElement).blur();
    await key("Tab");
    expect(picker()!.contains(document.activeElement)).toBe(true);
    (document.activeElement as HTMLElement).blur();
    await key("Escape");
    expect(picker()).toBeNull();
  });

  it("with the swap confirm open, Esc closes only that, and the keyboard returns to the picker", async () => {
    entries.cup = [entry("old")];
    await open(); await press(named(rows()[0]!, T("events.mine.replace"))); await pick("r1");
    await press(one("[data-event-entry] [data-confirm]"));
    (document.activeElement as HTMLElement).blur();
    await key("Escape");
    expect([confirmBox(), !!picker(), picker()!.contains(document.activeElement)]).toEqual([null, true, true]);
    await key("Escape");
    expect([picker(), writes()]).toEqual([null, []]);
  });

  it("a lost answer to the entry, then closing: the list shows what the server has", async () => {
    refuse = [{ match: /^PUT/, with: () => { entries.cup = [entry("r1")]; return offline(); } }];
    await open(); await press(enterButton()); await pick("r1");
    await press(one("[data-event-entry] [data-confirm]"));
    expect(picker()!.querySelector('[role="alert"]')!.textContent).toContain(T("events.unsure"));
    await press(one("[data-event-entry] [data-cancel]"));
    expect([picker(), rows().length, enterButton()]).toEqual([null, 1, null]);
  });

  it.each([["lost", offline], ["refused", error(409, "event_card_public")]])("a swap that was %s, then closing: the old card's cancelled review is shown", async (_s, fail) => {
    entries.cup = [entry("old", { review: "pending" })];
    refuse = [{ match: /^PUT/, with: () => { entries.cup = [entry("old")]; return fail(); } }];
    await open(); await press(named(rows()[0]!, T("events.mine.replace"))); await pick("r1");
    await press(one("[data-event-entry] [data-confirm]")); await confirm();
    await press(one('[role="alertdialog"] [data-cancel]'));
    expect(picker()!.querySelector('[role="alert"]')).toBeTruthy();
    await press(one("[data-event-entry] [data-cancel]"));
    expect([rows().length, rows()[0]!.textContent!.includes(T("events.mine.none"))]).toEqual([1, true]);
  });

  it("a lost answer to a withdrawal, then closing: the list is read again, or says that it may be out of date", async () => {
    entries.cup = [entry("old", { review: "pending" })];
    const lost = { match: /^DELETE/, with: () => { entries.cup = []; return offline(); } };
    await open();
    refuse = [lost, { match: /^GET \/card-events$/, with: offline }]; // 重讀也斷線
    await press(named(rows()[0]!, T("events.mine.withdraw"))); await confirm();
    await press(one('[role="alertdialog"] [data-cancel]'));
    expect([rows().length, one('[data-my-entries] [role="alert"]')!.textContent!.includes(T("events.mine.stale"))]).toEqual([1, true]);
    await press(named(one("[data-my-entries]")!, T("home.retry")));
    expect([rows().length, one("[data-my-entries]"), enterButton()!.disabled]).toEqual([0, null, false]);
  });

  it("an approved card in a trial edition is not said to be waiting for release", async () => {
    events = [cup({ rehearsal: true })]; entries.cup = [entry("r1", { review: "approved" })];
    await open();
    expect([rows()[0]!.textContent!.includes(T("events.mine.approved")), rows()[0]!.textContent!.includes(T("events.mine.approved.trial")), rows()[0]!.textContent!.includes(T("events.trial"))]).toEqual([false, true, true]);
  });

  it("an older read that answers after the write does not hide that the list may be out of date", async () => {
    entries.cup = [entry("old", { review: "pending" })];
    await open();
    let slow = () => {};
    const before = Response.json({ entries: entries.cup, limit: 1 });
    refuse = [{ match: /^GET \/me/, with: () => new Promise<Response>((r) => { slow = () => r(before); }) }];
    document.dispatchEvent(new Event("visibilitychange")); await settled(); // 切回分頁的重讀，還沒有答案
    let events = () => {};
    refuse = [{ match: /^DELETE/, with: offline }, { match: /^GET \/card-events$/, with: () => new Promise<Response>((_, no) => { events = () => no(new TypeError("x")); }) }];
    await press(named(rows()[0]!, T("events.mine.withdraw"))); await confirm();
    await press(one('[role="alertdialog"] [data-cancel]'));
    slow(); await settled(); events(); await settled();
    expect(one('[data-my-entries] [role="alert"]')?.textContent).toContain(T("events.mine.stale"));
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

  it("a card that will not be submitted by itself says so, until it is resubmitted", async () => {
    entries.cup = [entry("r1", { review: "rejected", resubmit: true })];
    await open();
    const note = T("events.mine.resubmit", { time: monthDayTime(NOW + 6 * DAY) });
    expect(rows()[0]!.textContent).toContain(note);
    expect(rows()[0]!.querySelector(".ev-mine__hint--act")!.textContent).toBe(note);
    expect(rows()[0]!.textContent).not.toContain(T("events.mine.deadline", { time: monthDayTime(NOW + 10 * DAY) }));
    entries.cup = [entry("r1", { review: "pending" })];
    app!.unmount(); el.remove();
    await open();
    expect(rows()[0]!.textContent).not.toContain(note);
    expect(rows()[0]!.querySelector(".ev-mine__hint--act")).toBeNull();
  });

  it("once signup has closed nobody is told to resubmit by a time that has passed", async () => {
    events = [cup({ phase: "running", signupUntil: NOW - 1 })];
    entries.cup = [entry("r1", { review: "rejected", resubmit: true })];
    await open();
    expect(rows()[0]!.textContent).not.toContain(T("events.mine.resubmit", { time: monthDayTime(NOW - 1) }));
    expect(rows()[0]!.querySelector(".ev-mine__hint--act")).toBeNull();
  });

  it("a card rejected before it entered is still submitted at the close of signup", async () => {
    entries.cup = [entry("r1", { review: "rejected" })];
    await open();
    expect(rows()[0]!.textContent).toContain(T("events.mine.deadline", { time: monthDayTime(NOW + 10 * DAY) }));
  });

  it("a removed card says so, offers nothing to press and frees the place", async () => {
    entries.cup = [entry("r1", { removed: true, review: "none" })];
    await open();
    expect(rows()[0]!.textContent).toContain(T("events.mine.removed"));
    expect(rows()[0]!.textContent).toContain(T("events.mine.removed.hint"));
    expect([rows()[0]!.querySelectorAll("button, a").length, enterButton()!.disabled]).toEqual([0, false]);
  });

  it("after the content deadline nothing can be changed, and a card that did not pass says it will not appear", async () => {
    events = [cup({ phase: "locked", rehearsal: true, contentUntil: NOW - 1000 })];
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

  it.each(["signup", "closed"])("a trial edition in %s promises no release in the visibility panel", async (phase) => {
    events = [cup({ phase, rehearsal: true })]; entries.cup = [entry("r1")];
    await mount(CardOwnerActions, "/cards/100021", { card });
    await press(one(".author-visibility > button"));
    expect(one("[data-event-notice]")!.textContent).toBe(T(`visibility.event.${phase}.trial`, { title: "織夢杯" }));
  });

  it("an ended trial still keeps its cards locked in the visibility panel", async () => {
    events = [cup({ phase: "ended", rehearsal: true })]; entries.cup = [entry("r1")];
    await mount(CardOwnerActions, "/cards/100021", { card });
    await press(one(".author-visibility > button"));
    expect(one("[data-event-notice]")!.textContent).toBe(T("visibility.event.locked", { title: "織夢杯" }));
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
    events = [cup({ phase: "locked", rehearsal: true })];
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

  describe("a card the event has already released", () => {
    const restorable = { everPublic: true, restorable: true, revisionState: "same", restoreReason: "none", actions: ["set_private", "set_unlisted", "restore_public"] };
    const panel = async (visibility: Record<string, unknown>, o: Partial<Entry> = {}, event: Record<string, unknown> = {}) => {
      events = [cup({ phase: "running", contentUntil: NOW - DAY, contentResumeAt: NOW + DAY, groups: [{ no: 1, releaseAt: NOW - DAY }], ...event })];
      entries.cup = [entry("r1", { review: "approved", group: 1, published: true, ...o })];
      m.visibility.mockResolvedValue({ workVisibility: policy(visibility) });
      await mount(CardOwnerActions, "/cards/100021", { card });
      await press(one(".author-visibility > button"));
      return one(".visibility-picker")!;
    };
    const choices = (box: HTMLElement) => [...box.querySelectorAll<HTMLInputElement>("input[type=radio]")].map((i) => [i.value, i.disabled]);

    it("offers public again while updates are paused, and sends only the visibility change", async () => {
      const box = await panel(restorable);
      expect(choices(box)).toEqual([["private", false], ["unlisted", true], ["public", false]]);
      expect(box.textContent).toContain(T("visibility.event.released", { title: "織夢杯" }));
      expect(box.textContent).toContain(T("visibility.public.restore"));
      m.change.mockResolvedValue({ workVisibility: PUBLIC, operation: { operationId: "o", state: "complete" } });
      await press(one('.visibility-picker input[value="public"]'));
      await press(one("[data-visibility-apply]"));
      expect(m.change.mock.calls[0]).toEqual(expect.arrayContaining([expect.objectContaining({ targetAccess: "public" })]));
    });

    it("says before going private that it can come back unchanged", async () => {
      const box = await panel({ ...restorable, access: "public", effectiveAccess: "everyone" });
      await press(one('.visibility-picker input[value="private"]'));
      expect(box.querySelector(".visibility-effect")!.textContent).toContain(T("visibility.event.comeBack", { title: "織夢杯" }));
      expect(box.querySelector(".visibility-effect")!.textContent).not.toContain(T("visibility.event.giveUp", { title: "織夢杯" }));
    });

    it("keeps public locked for changed content without an update credit", async () => {
      const changed = await panel({ everPublic: true, revisionState: "changed", restoreReason: "content_changed", actions: ["set_private", "set_unlisted", "submit_review"] });
      expect(choices(changed)).toEqual([["private", false], ["unlisted", true], ["public", true]]);
      expect(changed.textContent).toContain(T("visibility.event.locked", { title: "織夢杯" }));
    });

    it("keeps public locked for a card the event has not released", async () => {
      expect(choices(await panel(restorable, { published: undefined }))).toEqual([["private", false], ["unlisted", true], ["public", true]]);
    });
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

describe("my cards", () => {
  const tile = () => one(".wall .card")!;
  const show = async (o: Partial<Entry> | null, visibility: Record<string, unknown> = { review: "pending" }) => {
    m.cards.mockResolvedValue(page([mineCard("r1", "夜行偵探", { workVisibility: policy(visibility) })]));
    entries.cup = o ? [entry("r1", o)] : [];
    await mount(MyCardsPage, "/mine");
  };

  it("an approved entry waiting for release is not called under review", async () => {
    await show({ review: "approved" });
    expect(tile().textContent).toContain(T("events.mine.approved"));
    expect(tile().textContent).not.toContain(T("mine.badge.pending"));
  });
  it("one that has waited over a week is not told to cancel", async () => {
    await show({ review: "approved" }, { review: "pending", reviewSince: NOW - 8 * DAY, actions: ["cancel_review"] });
    expect(one("[data-wait-long], [data-cancel-review]")).toBeNull();
  });
  it("an overturned rejection waiting for release is not called rejected", async () => {
    await show({ review: "approved" }, { review: "rejected", reviewReasons: ["incomplete"], reviewId: "s1" });
    expect(tile().textContent).toContain(T("events.mine.approved"));
    expect(tile().textContent).not.toContain(T("visibility.state.rejected"));
    expect(one("[data-review-fix]")).toBeNull();
  });
  it("in a trial edition it says approved only", async () => {
    events = [cup({ rehearsal: true })];
    await show({ review: "approved" });
    expect(tile().textContent).toContain(T("events.mine.approved.trial"));
    expect(tile().textContent).not.toContain(T("events.mine.approved"));
  });
  it.each([["still under review", { review: "pending" }], ["withdrawn by staff", { review: "approved", removed: true as const }], ["not entered", null]])("%s: under review", async (_name, o) => {
    await show(o);
    expect(tile().textContent).toContain(T("mine.badge.pending"));
  });
  it("a failed read of the entries keeps the list as it is", async () => {
    refuse = [{ match: /^GET \/card-events/, with: error(503, "x") }];
    await show({ review: "approved" });
    expect(tile().textContent).toContain(T("mine.badge.pending"));
    expect(one('[role="alert"]')).toBeNull();
  });
  it("reads the entries once the event switch arrives after the list", async () => {
    setEventsForTest(null);
    await show({ review: "approved" });
    expect(sent).toEqual([]);
    setEventsForTest(true); await settled();
    expect(tile().textContent).toContain(T("events.mine.approved"));
  });
  it("without a card in review nothing about events is asked", async () => {
    await show(null, {});
    expect(sent).toEqual([]);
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

/** 放在最後：watchFeatures 開了就不會停，之後 null 都算「還在問」 */
describe.each(PATHS)("the features answer is still on its way, from the %s", (_name, open, isBusy) => {
  const ordinary = async () => {
    expect([choice(), isBusy(), confirmBox()!.querySelector("[data-confirm]")!.textContent!.trim()]).toEqual([null, false, T("mine.consent.confirm")]);
    await confirm();
    expect([sent, m.ask.mock.calls.length, m.register.mock.calls.length, confirmBox()]).toEqual([[POST], 1, 1, null]);
  };
  it.each([["late", () => Response.json({})], ["as an error", error(503, "x")], ["never", null]] as const)("it comes %s: an ordinary author takes the same steps and sends the same requests", async (_s, reply) => {
    const session = useSession() as unknown as { ready: boolean };
    let answer = (_r: Response) => {};
    session.ready = false;
    refuse = [{ match: /features/, with: () => new Promise<Response>((r) => { answer = r; }) }];
    watchFeatures(); await settled();
    session.ready = true; await settled();
    expect(refuse).toEqual([]); // 真的問出去了，還沒有答案
    await open(); await press(one('.visibility-picker input[value="public"]'));
    if (!reply) vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await press(one("[data-visibility-apply]"));
      // 還沒有答案就不問、不忙、不發賽事請求，直接是一般的確認框
      expect(sent).toEqual([]);
      await ordinary();
      if (reply) answer(reply());
      await settled();
    } finally { vi.useRealTimers(); }
    answer(Response.json({})); await settled();
  });
});
