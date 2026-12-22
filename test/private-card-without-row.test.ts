import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS } from "../shared/card-events";
import { writeAuthorRatingDraft } from "../src/author-rating";
import { queueEntryReviews } from "../src/card-event-review";
import { hostGateway } from "../src/hosting";
import { drainSealJobs } from "../src/hosting-seal-queue";
import worker from "../src/index";
import { spendGateway } from "../src/spend-leaderboard";
import { HttpError } from "../src/types";
import { policyOperationId, enrollWorkAccess, workPolicyGateway } from "../src/work-policy";
import { ADULT_RATING, bearer, eventsGate, GENERAL_RATING, identities, makeMember, ratingBody, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, rolesOnMainSite } from "./helpers";
import { legacyPolicyFixture, restoreLegacyPolicyFixture, savedContent } from "./work-policy-fixture";

// 私人狀態已經確認、站上卻還沒有卡片列：報名賽事與中斷的首次送審都會停在這裡。
const AUTHOR = 11001, OTHER = 11002, CARD = "rowless-card";
const flags = env as { WORK_SHARING_ENABLED?: string; ASYNC_SEAL_ENABLED?: string };
let author: string;
let providerDown = false;
/** Provider 認得作者本人讀自己的原稿。 */
let authorReadsSource = false;
/** 封存副本相對於完整卡片的差異。 */
let sealedAs: Record<string, unknown> = {};

beforeEach(async () => {
  await resetDb();
  identities({ author: AUTHOR, other: OTHER });
  rolesOnMainSite({ roleId: CARD, authorNumId: AUTHOR });
  reviewUpstream();
  reviewOn();
  legacyPolicyFixture();
  const policies = globalThis.fetch;
  providerDown = false;
  authorReadsSource = false;
  sealedAs = {};
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (providerDown) return new Response(null, { status: 503 });
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    // 私人卡只有真的玩過的人讀得到；這裡沒有人玩過
    if (pathname === "/open/v1/role/detail")
      return authorReadsSource && new Headers(init?.headers).get("Authorization") === "Bearer author" ? Response.json({ accountNumId: AUTHOR }) : new Response(null, { status: 404 });
    const id = /\/hosting\/revisions\/([^/]+)\/review$/.exec(pathname)?.[1];
    return id ? sealedReview(id) : policies(input, init);
  });
  flags.WORK_SHARING_ENABLED = "true";
  flags.ASYNC_SEAL_ENABLED = "true";
  author = await makeMember(AUTHOR);
  await makeMember(OTHER);
  await eventsGate("on");
  const t = Date.now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO card_events (id, kind, entry_mode, state, rehearsal, title, signup_from, signup_until, content_until, per_author, score_days, created_at, updated_at)
      VALUES ('cup', 'contest', 'signup', 'open', 0, '{"en":"Cup"}', ?, ?, ?, 1, 28, 0, 0)`).bind(t - DAY_MS, t + DAY_MS, t + DAY_MS),
    env.DB.prepare("INSERT INTO card_event_groups (event_id, no, release_at) VALUES ('cup', 1, ?)").bind(t + 2 * DAY_MS),
  ]);
  await writeAuthorRatingDraft(env.DB, author, "arkolink", CARD, GENERAL_RATING, t);
});
afterEach(() => {
  delete flags.WORK_SHARING_ENABLED;
  flags.ASYNC_SEAL_ENABLED = "false";
  vi.restoreAllMocks();
  restoreUpstream();
  reviewOff();
  restoreLegacyPolicyFixture();
});

async function call(method: string, path: string, body?: unknown, token = "author") {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://e.test" + path, {
    method, headers: { ...(token ? bearer(token) : {}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }), env, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}
const enter = () => call("PUT", "/v1/me/card-events/cup/entry", { roleId: CARD });
const open = async (token: string) => { const r = await call("GET", "/v1/cards/" + CARD, undefined, token); return [r.status, r.json?.error ?? null]; };
const row = () => env.DB.prepare("SELECT status FROM cards WHERE source_role_id=?").bind(CARD).first("status");
const visibility = async () => (await call("GET", `/v1/me/cards/${CARD}/visibility`)).json.workVisibility;
/** 中斷的首次送審：只留下已確認的私人狀態。 */
async function bindOnly() {
  await env.DB.prepare("INSERT INTO works VALUES (?,?,?,?,?)").bind(crypto.randomUUID(), author, "arkolink", CARD, 1).run();
  await enrollWorkAccess(env, { memberId: author, roleId: CARD, token: "author", access: "private", operationId: await policyOperationId("rowless-test") });
  expect(await row()).toBeNull();
}
async function submit() {
  const v = await visibility();
  return call("POST", "/v1/cards", { roleId: CARD, ...ratingBody(false), operationId: crypto.randomUUID(), expectedPolicyRevision: v.policyRevision, expectedApprovalRevision: v.approvalRevision });
}
async function setAccess(targetAccess: string) {
  const v = await visibility();
  return call("POST", `/v1/me/cards/${CARD}/visibility`, { operationId: crypto.randomUUID(), action: "set_access", targetAccess, expectedPolicyRevision: v.policyRevision, expectedApprovalRevision: v.approvalRevision });
}
const sealedReview = (id: string) => Response.json({ responses: {
  [`/role/detail?roleId=${id}`]: { characterRoleId: id, accountNumId: AUTHOR, authorName: "Author", roleName: "Sealed", userName: "Player", roleDesc: "Synthetic", roleDetailDesc: "Synthetic setting ".repeat(250),
    roleWelcome: "Welcome", roleAvatar: "https://cdn.test/a.png", roleBackground: "https://cdn.test/b.png", roleTag: ["Roleplay"], roleType: "original", language: "zh-Hant", creationMethod: "hearthroom", ...sealedAs },
  [`/worldbook/bindings?roleId=${id}`]: { bindings: [] }, [`/role/author-asset?roleId=${id}`]: { rules: [] },
} });
/** Provider 只封存版號相符的內容。 */
const sealing = () => vi.spyOn(hostGateway, "sealManaged").mockImplementation(async (_env, source, workId, versionId, expectedEpoch) => {
  if ((await workPolicyGateway.state(env, "arkolink", source))!.epoch !== expectedEpoch) throw new HttpError(409, "hosting_version_conflict");
  return { workId, versionId, hostedRevisionId: "sealed-" + versionId };
});
const reviews = () => env.DB.prepare("SELECT COUNT(*) AS n FROM review_submissions WHERE status='pending'").first("n");

describe("a brand-new private card that enters an event", () => {
  it("still opens for its author and stays hidden from everyone else", async () => {
    expect((await enter()).status).toBe(200);
    expect(await open("author")).toEqual([200, null]);
    expect(await open("other")).toEqual([404, "card not found"]);
    expect(await open("")).toEqual([404, "card not found"]);
  });

  it("stays locked to private while it is entered", async () => {
    expect((await enter()).status).toBe(200);
    const res = await setAccess("unlisted");
    expect([res.status, res.json.error]).toEqual([409, "event_entry_locked"]);
  });

  it("can be opened to link holders after it leaves the event", async () => {
    expect((await enter()).status).toBe(200);
    expect((await call("DELETE", `/v1/me/card-events/cup/entry/${CARD}`)).status).toBe(200);
    savedContent(CARD);
    expect((await visibility()).access).toBe("private");
    expect((await setAccess("unlisted")).status).toBe(200);
    expect((await visibility()).access).toBe("unlisted");
  });

  it("opens by the card number the play page uses", async () => {
    expect((await enter()).status).toBe(200);
    const number = await env.DB.prepare("SELECT num FROM card_numbers WHERE source_role_id=?").bind(CARD).first("num");
    const byNumber = async (token: string) => (await call("GET", `/v1/cards/${number}`, undefined, token)).status;
    expect(await byNumber("author")).toBe(200);
    expect(await byNumber("other")).toBe(404);
    expect(await byNumber("")).toBe(404);
  });

  it("gives its author a playable copy, and nobody else", async () => {
    expect((await enter()).status).toBe(200);
    authorReadsSource = true;
    const copies = (token: string) => call("GET", `/v1/me/card-copies/${CARD}`, undefined, token);
    const own = await copies("author");
    expect([own.status, own.json.copies]).toMatchObject([200, [{ roleId: CARD, status: "source" }]]);
    expect((await copies("other")).status).toBe(404);
    expect((await copies("")).status).toBe(401);
  });

  it("does not leave a card row the public lists can see", async () => {
    expect((await enter()).status).toBe(200);
    expect(await env.DB.prepare("SELECT status, registered_at, approved_version_id, public_blocked FROM cards").first()).toEqual({ status: "unshared", registered_at: 0, approved_version_id: null, public_blocked: 0 });
    expect((await call("GET", "/v1/cards", undefined, "")).json.items).toEqual([]);
  });

  it("waits for the next sweep when the version check fails at signup close", async () => {
    expect((await enter()).status).toBe(200);
    savedContent(CARD);
    const now = Date.now() + DAY_MS + 1000;
    vi.spyOn(Date, "now").mockReturnValue(now);
    providerDown = true;
    await queueEntryReviews(env, now);
    expect(await env.DB.prepare("SELECT auto_status FROM card_event_entries").first("auto_status")).toBe("ready");
    providerDown = false;
    await queueEntryReviews(env, now + 60_000);
    expect(await env.DB.prepare("SELECT auto_status FROM card_event_entries").first("auto_status")).toBe("queued");
  });

  it("opens in the editor by role ID and by card number", async () => {
    expect((await enter()).status).toBe(200);
    const num = await env.DB.prepare("SELECT num FROM card_numbers WHERE source_role_id=?").bind(CARD).first<number>("num");
    for (const id of [CARD, String(num)]) {
      expect((await call("GET", `/v1/me/cards/${id}/author-reference`)).json).toMatchObject({ num, sourceRoleId: CARD });
      expect((await call("GET", `/v1/me/cards/${id}/visibility`)).status).toBe(200);
    }
    expect((await call("POST", `/v1/cards/${CARD}/edit`, {})).status).toBe(200);
  });

  it.each([false, true])("can be submitted by hand, and opens afterwards (content saved after signup: %s)", async (saved) => {
    expect((await enter()).status).toBe(200);
    if (saved) savedContent(CARD);
    sealing();
    expect([200, 201]).toContain((await submit()).status);
    expect(await open("author")).toEqual([200, null]);
    await drainSealJobs(env, Date.now() + 1000);
    expect(await reviews()).toBe(1);
    expect(await open("author")).toEqual([200, null]);
  });

  it.each([[false, false], [true, false], [false, true], [true, true]])("is submitted automatically when signup closes (content saved after signup: %s, entered before rows were written: %s)", async (saved, rowless) => {
    expect((await enter()).status).toBe(200);
    if (rowless) await env.DB.prepare("DELETE FROM cards").run();
    if (saved) savedContent(CARD);
    sealing();
    const now = Date.now() + DAY_MS + 1000;
    vi.spyOn(Date, "now").mockReturnValue(now);
    await queueEntryReviews(env, now);
    expect(await drainSealJobs(env, now)).toMatchObject({ done: 1 });
    expect(await reviews()).toBe(1);
    expect(await open("author")).toEqual([200, null]);
  });
});

/** 報名已截止：排程先排隊、再封存。 */
async function signupCloses() {
  sealing();
  const now = Date.now() + DAY_MS + 1000;
  vi.spyOn(Date, "now").mockReturnValue(now);
  await queueEntryReviews(env, now);
  await drainSealJobs(env, now);
}
const myEntry = async () => (await call("GET", "/v1/me/card-events/cup")).json;

describe("what the signup-close submission sends", () => {
  it("is the last saved version, not the one that was entered", async () => {
    expect((await enter()).status).toBe(200);
    savedContent(CARD);
    sealedAs = { roleName: "Second draft" };
    await signupCloses();
    expect(await reviews()).toBe(1);
    expect(await env.DB.prepare("SELECT public_role FROM hosting_versions").first("public_role")).toContain("Second draft");
  });

  it("carries the rating the author saved last", async () => {
    expect((await enter()).status).toBe(200);
    await writeAuthorRatingDraft(env.DB, author, "arkolink", CARD, ADULT_RATING, Date.now());
    savedContent(CARD);
    await signupCloses();
    expect(await env.DB.prepare("SELECT v.rating FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id").first("rating")).toBe("R");
  });

  it.each([
    ["no cover", { roleAvatar: "", roleBackground: "" }],
    ["no opening", { roleWelcome: "" }],
    ["no description", { roleDetailDesc: "" }],
    ["no tags", { roleTag: [] }],
  ])("is marked failed for the author when the saved card has %s", async (_name, saved) => {
    expect((await enter()).status).toBe(200);
    savedContent(CARD);
    sealedAs = saved;
    await signupCloses();
    expect(await reviews()).toBe(0);
    expect(await env.DB.prepare("SELECT auto_status FROM card_event_entries").first("auto_status")).toBe("failed");
    expect(JSON.stringify(await myEntry())).toContain('"autoStatus":"failed"');
    expect(await open("author")).toEqual([200, null]);
  });
});

describe("a confirmed private card with no site row", () => {
  it("opens for its author, is a plain 404 for others, and registers nothing", async () => {
    await bindOnly();
    expect(await open("author")).toEqual([200, null]);
    expect(await open("other")).toEqual([404, "card not found"]);
    expect(await open("")).toEqual([404, "card not found"]);
    expect(await row()).toBeNull();
  });

  it("is a 404 for its author too once deleted", async () => {
    await bindOnly();
    rolesOnMainSite();
    expect(await open("author")).toEqual([404, "card not found"]);
  });

  it("answers the spend board the same way", async () => {
    await bindOnly();
    vi.spyOn(spendGateway, "read").mockResolvedValue({ list: [], self: null, total: 0 });
    const board = async (token: string) => (await call("GET", `/v1/cards/${CARD}/leaderboard`, undefined, token)).status;
    expect(await board("other")).toBe(404);
    expect(await board("author")).toBe(200);
  });

  it.each(["sync_state='changing',sync_operation_id='op'", "moderation_revision=confirmed_moderation_revision+1"])("keeps the retry answer while a change is unconfirmed: %s", async (set) => {
    await bindOnly();
    await env.DB.prepare(`UPDATE managed_work_access SET ${set}`).run();
    expect(await open("author")).toEqual([503, "visibility_sync_pending"]);
  });

  it.each([false, true])("can be submitted for review (content saved since: %s)", async (saved) => {
    await bindOnly();
    if (saved) savedContent(CARD);
    sealing();
    expect([200, 201]).toContain((await submit()).status);
    expect(await open("author")).toEqual([200, null]);
  });

  it("can be opened to link holders and closed again", async () => {
    await bindOnly();
    expect((await setAccess("unlisted")).status).toBe(200);
    expect((await visibility()).access).toBe("unlisted");
    expect((await setAccess("private")).status).toBe(200);
    expect(await open("other")).toEqual([404, "card not found"]);
  });
});
