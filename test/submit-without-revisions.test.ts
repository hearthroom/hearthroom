import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostGateway } from "../src/hosting";
import { drainSealJobs } from "../src/hosting-seal-queue";
import worker from "../src/index";
import { HttpError } from "../src/types";
import { workPolicyGateway } from "../src/work-policy";
import { refreshWorkAccess } from "../src/work-refresh";
import { approveFixtureResponse } from "./hosted-fixture";
import { bearer, identities, makeMember, ratingBody, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, rolesOnMainSite } from "./helpers";
import { legacyPolicyFixture, restoreLegacyPolicyFixture } from "./work-policy-fixture";

// 送審沒帶卡片公開狀態的版本號：站台用當下的狀態補上，結果跟帶了一樣。
const AUTHOR = 12001, CARD = "plain-submission";
const flags = env as { WORK_SHARING_ENABLED?: string; ASYNC_SEAL_ENABLED?: string };

async function call(method: string, path: string, body?: unknown, token = "author") {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://e.test" + path, {
    method, headers: { ...(token ? bearer(token) : {}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }), env, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}
const visibility = async () => (await call("GET", `/v1/me/cards/${CARD}/visibility`)).json.workVisibility;
const revisions = async () => { const v = await visibility(); return { expectedPolicyRevision: v.policyRevision, expectedApprovalRevision: v.approvalRevision }; };
const plain = (operationId: string = crypto.randomUUID()) => ({ roleId: CARD, ...ratingBody(false), operationId });
async function submit(body: Record<string, unknown>) {
  const res = await call("POST", "/v1/cards", body);
  await drainSealJobs(env, Date.now() + 1000);
  return res;
}
const approve = (versionId: string) => approveFixtureResponse(Response.json({ versionId }));
async function setAccess(targetAccess: string) {
  return call("POST", `/v1/me/cards/${CARD}/visibility`, { operationId: crypto.randomUUID(), action: "set_access", targetAccess, ...await revisions() });
}
const policy = () => env.DB.prepare("SELECT access,epoch,restriction,sync_state,approved_role_id IS NOT NULL AS approved FROM managed_work_access WHERE source_role_id=?").bind(CARD).first();
const count = async (table: string) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>("n");
const stored = async () => JSON.parse((await env.DB.prepare("SELECT visibility_consent FROM hosting_versions ORDER BY rowid DESC LIMIT 1").first<string>("visibility_consent")) ?? "null");
const cardRating = () => env.DB.prepare("SELECT rating FROM cards WHERE source_role_id=?").bind(CARD).first("rating");
const listed = async () => (await call("GET", "/v1/cards", undefined, "")).json.items.length;

const sealedReview = (id: string) => Response.json({ responses: {
  [`/role/detail?roleId=${id}`]: { characterRoleId: id, accountNumId: AUTHOR, authorName: "Author", roleName: "Sealed", userName: "Player", roleDesc: "Synthetic", roleDetailDesc: "Synthetic setting ".repeat(250),
    roleWelcome: "Welcome", roleAvatar: "https://cdn.test/a.png", roleBackground: "https://cdn.test/b.png", roleTag: ["Roleplay"], roleType: "original", language: "zh-Hant", creationMethod: "hearthroom" },
  [`/worldbook/bindings?roleId=${id}`]: { bindings: [] }, [`/role/author-asset?roleId=${id}`]: { rules: [] },
} });

async function prepare(async = true) {
  await resetDb();
  identities({ author: AUTHOR });
  rolesOnMainSite({ roleId: CARD, authorNumId: AUTHOR });
  reviewUpstream();
  reviewOn();
  legacyPolicyFixture();
  const policies = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const id = /\/hosting\/revisions\/([^/]+)\/review$/.exec(new URL(input instanceof Request ? input.url : String(input)).pathname)?.[1];
    return id ? sealedReview(id) : policies(input, init);
  });
  flags.WORK_SHARING_ENABLED = "true";
  flags.ASYNC_SEAL_ENABLED = String(async);
  vi.spyOn(hostGateway, "sealManaged").mockImplementation(async (_env, source, workId, versionId, expectedEpoch) => {
    if ((await workPolicyGateway.state(env, "arkolink", source))!.epoch !== expectedEpoch) throw new HttpError(409, "hosting_version_conflict");
    return { workId, versionId, hostedRevisionId: "sealed-" + versionId };
  });
  const read = hostGateway.read;
  vi.spyOn(hostGateway, "read").mockImplementation(async (e, token, id, provider) => id.startsWith("sealed-") ? { ...await read(e, token, CARD, provider), roleId: id } : read(e, token, id, provider));
  // 內容沒改過、又已經核准：Provider 回報可以直接恢復公開
  const owner = workPolicyGateway.owner;
  vi.spyOn(workPolicyGateway, "owner").mockImplementation(async (...args) => {
    const view = await owner(...args);
    return view.approvedRoleId ? { ...view, restorable: true, revisionState: "same", restoreReason: "same" } : view;
  });
  await makeMember(AUTHOR);
}
beforeEach(() => prepare());
afterEach(() => {
  delete flags.WORK_SHARING_ENABLED;
  flags.ASYNC_SEAL_ENABLED = "false";
  vi.restoreAllMocks();
  restoreUpstream();
  reviewOff();
  restoreLegacyPolicyFixture();
});

describe.each([true, false])("a submission without revisions (sealed in the background: %s)", (async) => {
  it("ends exactly where one with revisions does, at every step", async () => {
    const walk = async (named: boolean) => {
      vi.restoreAllMocks();
      restoreUpstream();
      restoreLegacyPolicyFixture();
      await prepare(async);
      const sent = await submit({ ...plain(), ...(named ? await revisions() : {}) });
      const pending = { status: sent.status, policy: await policy(), listed: await listed(), permit: await env.DB.prepare("SELECT state,epoch FROM work_publication_permits").first() };
      await approve(sent.json.versionId);
      const { policyRevision: _p, approvalRevision: _a, reviewSince: _s, ...view } = await visibility();
      const approved = { policy: await policy(), listed: await listed(), view, card: await env.DB.prepare("SELECT status FROM cards").first("status") };
      const hidden = [(await setAccess("private")).status, await listed()];
      const again = [(await setAccess("public")).json, await listed()].map((x) => typeof x === "number" ? x : x.error ?? x.operation?.state);
      return { pending, approved, hidden, again };
    };
    const named = await walk(true);
    expect(named).toMatchObject({
      pending: { status: 201, policy: { access: "private", epoch: 1 }, listed: 0, permit: { state: "prepared" } },
      approved: { policy: { access: "public", approved: 1 }, listed: 1, card: "approved" },
      hidden: [200, 0],
      again: ["complete", 1],
    });
    expect(await walk(false)).toEqual(named);
  });
});

// 先前上架、沒有權限紀錄的卡：作者不改內容再送一次就會補上，這是它們唯一的補救方法
describe("a listed card without an access record", () => {
  beforeEach(async () => {
    flags.WORK_SHARING_ENABLED = flags.ASYNC_SEAL_ENABLED = "false";
    await approve((await submit(plain())).json.versionId);
    flags.WORK_SHARING_ENABLED = flags.ASYNC_SEAL_ENABLED = "true";
    expect([await count("managed_work_access"), await listed()]).toEqual([0, 1]);
  });

  it.each([["without revisions", false], ["with revisions", true]])("can be submitted again unchanged, %s, and has its public access at once", async (_name, named) => {
    const res = await submit({ ...plain(), ...(named ? await revisions() : {}) });
    expect([res.status, res.json.submissionStatus]).toEqual([200, "pending"]);
    expect(await policy()).toMatchObject({ access: "public", restriction: "none", sync_state: "complete", approved: 1 });
    expect(await listed()).toBe(1);
    expect((await approve(res.json.versionId)).status).toBe(200);
    expect(await policy()).toMatchObject({ access: "public", sync_state: "complete" });
    expect((await setAccess("private")).status).toBe(200);
    expect((await setAccess("public")).status).toBe(200);
    expect(await listed()).toBe(1);
  });
});

describe("what a submission without revisions may not do", () => {
  it("keeps a private card private until a reviewer approves it", async () => {
    expect((await submit(plain())).status).toBe(201);
    expect(await policy()).toMatchObject({ access: "private", sync_state: "complete" });
    expect((await call("GET", `/v1/cards/${CARD}`, undefined, "")).status).toBe(404);
    expect(await listed()).toBe(0);
  });

  it("keeps a link-only card link-only until a reviewer approves it", async () => {
    expect((await setAccess("unlisted")).status).toBe(200);
    expect((await submit(plain())).status).toBe(200);
    expect(await policy()).toMatchObject({ access: "unlisted" });
    expect(await stored()).toMatchObject({ initialAccess: "unlisted" });
    expect(await listed()).toBe(0);
  });

  it("does not publish a card its author took back while it was in review", async () => {
    const { json } = await submit(plain());
    expect((await setAccess("private")).status).toBe(200);
    await approve(json.versionId).catch(() => undefined);
    expect(await policy()).toMatchObject({ access: "private" });
    expect(await listed()).toBe(0);
  });

  it("is refused for a published card its author just made private, like one with revisions", async () => {
    await approve((await submit(plain())).json.versionId);
    expect((await setAccess("private")).status).toBe(200);
    const versions = await count("hosting_versions");
    for (const body of [plain(), { ...plain(), ...await revisions() }]) {
      const res = await submit(body);
      expect([res.status, res.json.error, res.json.detail?.reason]).toEqual([409, "visibility_restricted", "approved_content_unchanged"]);
      expect(res.json.detail.hint).toContain("Set the card public instead");
    }
    expect(await count("hosting_versions")).toBe(versions);
    expect(await listed()).toBe(0);

    // 改成連結分享也一樣不能送審；照說明直接設公開才會上架
    expect((await setAccess("unlisted")).status).toBe(200);
    expect((await submit(plain())).json.detail?.reason).toBe("approved_content_unchanged");
    expect((await setAccess("public")).status).toBe(200);
    expect(await listed()).toBe(1);
    expect((await submit(plain())).json.detail?.hint).toContain("already public");
  });

  // 作者改自己的分級或原作：內容沒變也收，走一樣的審核
  it.each([["without revisions", false], ["with revisions", true]])("takes a new rating for a public card whose content is unchanged, %s", async (_name, named) => {
    await approve((await submit(plain())).json.versionId);
    const res = await submit({ ...plain(), ...ratingBody(true), ...(named ? await revisions() : {}) });
    expect([res.status, res.json.submissionStatus]).toEqual([200, "pending"]);
    expect(await cardRating()).toBe("G");
    expect(await listed()).toBe(1);
    expect((await approve(res.json.versionId)).status).toBe(200);
    expect(await cardRating()).toBe("R");
    expect(await policy()).toMatchObject({ access: "public", sync_state: "complete" });
  });

  it("keeps a private card private until its new rating is approved", async () => {
    await approve((await submit(plain())).json.versionId);
    expect((await setAccess("private")).status).toBe(200);
    expect((await submit({ ...plain(), ...ratingBody(true) })).status).toBe(200);
    expect(await policy()).toMatchObject({ access: "private" });
    expect(await listed()).toBe(0);
  });

  it("takes a changed original work, and does not read a missing one as a change", async () => {
    await approve((await submit({ ...plain(), fandom: "Example Saga" })).json.versionId);
    for (const body of [plain(), { ...plain(), fandom: "Example Saga" }]) expect((await submit(body)).json.detail?.reason).toBe("approved_content_unchanged");
    expect((await submit({ ...plain(), fandom: "Another Saga" })).status).toBe(200);
  });

  it("does not take the author's original work as a change once a reviewer has corrected it", async () => {
    const body = () => ({ ...plain(), fandom: "Example Saga" });
    await approve((await submit(body())).json.versionId);
    const corrected = JSON.stringify({ fandom: "Corrected Saga", qid: null, key: "corrected saga", search: "corrected saga" });
    await env.DB.batch([
      env.DB.prepare("INSERT INTO moderation_state(provider,source_role_id,fandom_override) VALUES('arkolink',?,?) ON CONFLICT(provider,source_role_id) DO UPDATE SET fandom_override=excluded.fandom_override").bind(CARD, corrected),
      env.DB.prepare("UPDATE cards SET fandom='Corrected Saga',fandom_key='corrected saga' WHERE source_role_id=?").bind(CARD),
    ]);
    expect((await submit(body())).json.detail?.reason).toBe("approved_content_unchanged");
    expect((await submit({ ...body(), ...ratingBody(true) })).status).toBe(200);
  });

  it("does not take an update note, or a rating the reviewers changed, as the author's change", async () => {
    await approve((await submit(plain())).json.versionId);
    expect((await submit({ ...plain(), updateKind: "major", updateNote: "A synthetic note" })).json.error).toBe("visibility_restricted");
    await env.DB.prepare("UPDATE cards SET rating='PG15'").run();
    expect((await submit(plain())).json.error).toBe("visibility_restricted");
  });

  it("still refuses a new rating sent with revisions that are out of date", async () => {
    await approve((await submit(plain())).json.versionId);
    const old = await revisions();
    expect((await setAccess("private")).status).toBe(200);
    expect((await submit({ ...plain(), ...ratingBody(true), ...old })).json.error).toBe("visibility_operation_conflict");
  });

  it.each([
    ["suspended here", "UPDATE cards SET public_blocked=1", ["visibility_restricted", "restricted"]],
    ["waiting for a new review", "UPDATE managed_work_access SET requires_review=1,access='private'", ["review_required", undefined]],
  ])("is refused for a card that is %s", async (_name, sql, why) => {
    await approve((await submit(plain())).json.versionId);
    const versions = await count("hosting_versions");
    await env.DB.prepare(sql).run();
    const res = await submit(plain());
    expect([res.status, res.json.error, res.json.detail?.reason]).toEqual([409, ...why]);
    expect(await count("hosting_versions")).toBe(versions);
  });

  it("writes nothing when the current state cannot be read", async () => {
    vi.spyOn(workPolicyGateway, "owner").mockRejectedValue(new HttpError(503, "visibility_provider_unavailable"));
    expect((await submit(plain())).status).toBe(503);
    for (const table of ["hosting_versions", "managed_work_access", "card_registrations"]) expect(await count(table)).toBe(0);
  });

  it("stops when the card is saved between reading its state and binding it", async () => {
    const change = workPolicyGateway.change;
    vi.spyOn(workPolicyGateway, "change").mockImplementation(async (e, p, source, command, token) => {
      if (command.action === "bind") throw new HttpError(409, "visibility_operation_conflict");
      return change(e, p, source, command, token);
    });
    expect((await submit(plain())).status).toBe(409);
    expect(await count("review_submissions")).toBe(0);
  });

  it("leaves submissions alone while visibility is switched off", async () => {
    flags.WORK_SHARING_ENABLED = "false";
    flags.ASYNC_SEAL_ENABLED = "false";
    expect((await submit(plain())).status).toBe(201);
    expect(await stored()).toBeNull();
    expect(await count("managed_work_access")).toBe(0);
  });
});

describe("retrying", () => {
  const refuseFirstBind = () => {
    const change = workPolicyGateway.change;
    let refused = false;
    vi.spyOn(workPolicyGateway, "change").mockImplementation(async (e, p, source, command, token) => {
      if (command.action === "bind" && !refused) { refused = true; throw new HttpError(409, "visibility_operation_conflict"); }
      return change(e, p, source, command, token);
    });
  };

  // 指令工具送審失敗後會一直沿用同一個 id，直到卡片內容變了
  it.each([["right away", false], ["after maintenance cleared the refused attempt", true]])("starts over under the same id when the first bind was refused, %s", async (_name, maintained) => {
    refuseFirstBind();
    const body = plain();
    expect((await submit(body)).status).toBe(409);
    if (maintained) {
      expect(await refreshWorkAccess(env, 1)).toEqual({ complete: 1, pending: 0 });
      expect(await env.DB.prepare("SELECT state FROM hosting_versions").first("state")).toBe("superseded");
    }
    expect((await submit(body)).status).toBe(201);
    expect((await submit(body)).status).toBe(200);
    expect(await count("review_submissions")).toBe(1);
    expect(await policy()).toMatchObject({ access: "private", sync_state: "complete" });
  });

  it("starts over when the author changed access after an attempt that never reached review", async () => {
    flags.ASYNC_SEAL_ENABLED = "false";
    const body = plain();
    vi.spyOn(hostGateway, "seal").mockRejectedValueOnce(new Error("Fixture seal failed"));
    expect((await submit(body)).status).toBe(503);
    expect((await setAccess("unlisted")).status).toBe(200);
    const again = await submit(body);
    expect([again.status, again.json.submissionStatus]).toEqual([200, "pending"]);
    expect(await stored()).toMatchObject({ filled: true, initialAccess: "unlisted" });
    expect(await count("review_submissions")).toBe(1);
  });

  it("answers a lost reply with the superseded submission after its author changed access", async () => {
    const body = plain();
    expect((await submit(body)).status).toBe(201);
    expect((await setAccess("unlisted")).status).toBe(200);
    const again = await submit(body);
    expect([again.status, again.json.submissionStatus]).toEqual([200, "superseded"]);
  });

  it("keeps a refused id for the submission it was first used for", async () => {
    refuseFirstBind();
    const body = plain();
    expect((await submit(body)).status).toBe(409);
    expect((await submit({ ...body, ...ratingBody(true) })).json.error).toBe("hosting_operation_conflict");
    expect(await count("hosting_versions")).toBe(1);
  });

  it("does not start over for a client that named its revisions", async () => {
    refuseFirstBind();
    const refused = { ...plain(), ...await revisions() };
    expect((await submit(refused)).status).toBe(409);
    expect((await submit(refused)).status).toBe(409);
    expect(await count("hosting_versions")).toBe(1);
  });

  it("still refuses a superseded submission that named its revisions", async () => {
    const body = { ...plain(), ...await revisions() };
    expect((await submit(body)).status).toBe(201);
    expect((await setAccess("unlisted")).status).toBe(200);
    expect((await submit(body)).json.error).toBe("visibility_operation_conflict");
  });

  it("resumes a submission without revisions on the state it first read", async () => {
    const body = plain();
    vi.spyOn(hostGateway, "sealManaged").mockRejectedValueOnce(new Error("Fixture reply lost"));
    const first = await call("POST", "/v1/cards", body);
    expect(first.status).toBe(201);
    const consent = await stored();
    const retry = await submit(body);
    expect(retry.status).toBe(200);
    expect(retry.json.versionId).toBe(first.json.versionId);
    expect(await stored()).toEqual(consent);
    expect(await count("hosting_versions")).toBe(1);
    expect((await submit(body)).json.versionId).toBe(first.json.versionId);
  });

  it("does not let a retry switch between naming revisions and not naming them", async () => {
    const named = await revisions();
    const body = plain();
    expect((await submit(body)).status).toBe(201);
    const swapped = await submit({ ...body, ...named });
    expect([swapped.status, swapped.json.error]).toEqual([409, "visibility_operation_conflict"]);
  });

  it("still holds a submission that named revisions to them", async () => {
    const body = plain();
    expect((await submit({ ...body, ...await revisions() })).status).toBe(201);
    expect((await submit(body)).json.error).toBe("visibility_operation_conflict");
    expect((await submit({ ...plain(), expectedPolicyRevision: "stale".repeat(8), expectedApprovalRevision: "stale".repeat(8) })).json.error).toBe("visibility_operation_conflict");
  });

  it("finishes one that was started before the site filled revisions in", async () => {
    flags.WORK_SHARING_ENABLED = "false";
    flags.ASYNC_SEAL_ENABLED = "false";
    const body = plain();
    vi.spyOn(hostGateway, "seal").mockRejectedValueOnce(new Error("Fixture reply lost"));
    expect((await submit(body)).status).toBe(503);
    flags.WORK_SHARING_ENABLED = "true";
    flags.ASYNC_SEAL_ENABLED = "true";
    expect((await submit(body)).status).toBe(201);
    expect(await stored()).toBeNull();
    expect(await count("review_submissions")).toBe(1);
  });
});

it("gives a card that was listed without an access record one when it is submitted again", async () => {
  flags.WORK_SHARING_ENABLED = "false";
  flags.ASYNC_SEAL_ENABLED = "false";
  await approve((await submit(plain())).json.versionId);
  flags.WORK_SHARING_ENABLED = "true";
  flags.ASYNC_SEAL_ENABLED = "true";
  expect([await policy(), await listed()]).toEqual([null, 1]);
  const again = await submit(plain());
  expect(again.status).toBe(200);
  expect([await policy(), await listed()]).toMatchObject([{ access: "public", approved: 1 }, 1]);
  await approve(again.json.versionId);
  expect([await policy(), await listed()]).toMatchObject([{ access: "public", approved: 1 }, 1]);
});
