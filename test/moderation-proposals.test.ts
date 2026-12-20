import { upstream } from "../src/upstream";
import { HttpError } from "../src/types";
import worker from "../src/index";
import { reconcileModerationProposals } from "../src/moderation-proposals";
import { reconcileReviewerCardDeletions } from "../src/reviewer-card-deletion";
import { SELF, env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upsertCard } from "../src/cards";
import { appAdmins, bearer, identities, makeAgent, makeReviewer, resetDb, restoreUpstream, reviewUpstream, role } from "./helpers";

const db = env.DB;
const flags = env as typeof env & { MODERATION_V2_ENABLED?: string; HOSTING_SERVICE_KEY: string };
const original = { mod: flags.MODERATION_V2_ENABLED, key: flags.HOSTING_SERVICE_KEY };
const request = (path: string, token = "first", body?: unknown) =>
  SELF.fetch("https://c.test/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: { ...bearer(token), "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const path = "moderation/proposals";
let card: string;
const proposal = (action = "make_private") => ({
  action,
  cardId: Number(card),
  reason: "internal-only",
  authorNote: "public note",
  expectedVersion: "original",
  expectedEpoch: 1,
  operationId: crypto.randomUUID(),
});
const decision = (decision = "approve") => ({
  decision,
  expectedVersion: "original",
  expectedEpoch: 1,
  operationId: crypto.randomUUID(),
});
const first = (sql: string) => db.prepare(sql).first();
beforeEach(async () => {
  await resetDb();
  reviewUpstream();
  identities({ author: 10001, first: 2, second: 3, agent: 4, other: 5 });
  const owner = await makeReviewer(10001);
  await makeReviewer(2);
  await makeReviewer(3);
  await makeAgent(4);
  await makeReviewer(5);
  card = (await upsertCard(db, role({ roleId: "reviewed", name: "Published", authorNumId: 10001 }), Date.now())).id;
  await db.batch([
    db
      .prepare(
        "INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES('work',?,'arkolink','reviewed',1)",
      )
      .bind(owner),
    db
      .prepare(
        `INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,hosted_revision_id,card_id,public_role,state,created_at)
      VALUES('original','work',?,'op','reviewed','arkolink','sealed-original',?,'{}','approved',1)`,
      )
      .bind(owner, card),
    db
      .prepare("UPDATE cards SET approved_version_id='original',approved_hosted_role_id='sealed-original' WHERE id=?")
      .bind(card),
    db.prepare(
      "INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id) VALUES('work','arkolink','reviewed','public',1,'none','sealed-original')",
    ),
  ]);
  flags.MODERATION_V2_ENABLED = "true";
  flags.HOSTING_SERVICE_KEY = "fixture";
});
afterEach(() => {
  flags.MODERATION_V2_ENABLED = original.mod;
  flags.HOSTING_SERVICE_KEY = original.key;
  restoreUpstream();
  vi.restoreAllMocks();
});

async function create(body = proposal()) {
  const res = await request(path, "first", body);
  expect(res.status, await res.clone().text()).toBe(201);
  const row = await res.json<{ id: string; status: string }>();
  expect(row.status).toBe("pending");
  expect(row.id).toBeTruthy();
  return row.id;
}
it("blocks old writes before touching visibility, permissions or notices", async () => {
  const op = crypto.randomUUID();
  for (const [route, body] of [
    ["moderation/cases", { cardId: card, action: "suspend", reason: "internal", operationId: op }],
    [`moderation/cards/${card}/landing`, { excluded: true, operationId: op }],
    [`review/cards/${card}/delete`, { reason: "internal", operationId: op }],
    [`review/cards/${card}/restore`, { operationId: op }],
  ] as const)
    expect((await request(route, "first", body)).status, route).toBe(409);
  expect(await first("SELECT public_blocked FROM cards")).toEqual({ public_blocked: 0 });
  expect(await first("SELECT 1 FROM reviewer_card_deletions")).toBeNull();
  expect(await first("SELECT 1 FROM card_moderation_receipts")).toBeNull();
});
it("pending and rejection leave the card unchanged; replay is bound to actor and intent", async () => {
  const body = proposal();
  const id = await create(body);
  expect((await request(path, "first", body)).status).toBeLessThan(300);
  expect((await request(path, "first", { ...body, authorNote: "changed" })).status).toBe(409);
  expect((await request(path, "second", proposal("delete"))).status).toBe(409);
  expect(await first("SELECT 1 FROM moderation_cases")).toBeNull();
  const url = path + "/" + id + "/decision";
  for (const token of ["first", "author", "agent"]) expect((await request(url, token, decision())).status).toBe(403);
  const reject = decision("reject");
  for (let i = 0; i < 2; i++)
    expect(await (await request(url, "second", reject)).json()).toMatchObject({ status: "rejected" });
  expect((await request(url, "other", decision())).status).toBe(409);
  expect(await first("SELECT access,epoch,sync_state FROM managed_work_access")).toEqual({
    access: "public",
    epoch: 1,
    sync_state: "complete",
  });
  expect(await first("SELECT 1 FROM card_moderation_receipts")).toBeNull();
});

async function decide(id: string, token = "second", body = decision()) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request("https://c.test/v1/" + path + "/" + id + "/decision", {
      method: "POST",
      headers: { ...bearer(token), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    flags,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}
function issuer() {
  const originalFetch = globalThis.fetch;
  const calls: Record<string, string>[] = [];
  const hiddenAt = Date.now();
  const expiresAt = hiddenAt + 30 * 86400000;
  const control = { status: 200, wrong: false, wrongWork: false, calls, expiresAt };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (!String(input).includes("/hosting/work-access/reviewed")) return originalFetch(input, init);
    const cmd = JSON.parse(String(init?.body));
    calls.push(cmd);
    if (control.status !== 200) return Response.json({ error: "work_access_conflict" }, { status: control.status });
    const state = cmd.action === "hide" ? "hidden" : cmd.action === "restore" ? "restored" : "complete";
    return Response.json({
      operationId: cmd.operationId,
      sourceRoleId: control.wrong ? "wrong" : "reviewed",
      workId: control.wrongWork ? "other" : "work",
      state,
      removalId: cmd.removalId,
      hiddenAt,
      expiresAt,
      access: "private",
      epoch: cmd.action === "restore" ? 4 : 2,
      reviewEpochFloor: cmd.action === "restore" ? 4 : 2,
      requiresReview: true,
      restriction: "none",
    });
  });
  return control;
}
it("requires independent active humans, age and the sealed target; permits withdrawal after version drift", async () => {
  for (const actor of ["author", "agent"]) expect((await request(path, actor, proposal())).status).toBe(403);
  expect((await request(path, "first", { ...proposal(), reportId: "bad", reportGroupId: "bad" })).status).toBe(409);
  expect((await request(path, "first", { ...proposal(), expectedVersion: "other" })).status).toBe(409);
  await db.prepare("UPDATE cards SET rating='R'").run();
  expect((await request(path, "first", proposal())).status).toBe(403);
  await db.prepare("UPDATE members SET age_verified_at=1 WHERE id='member-2'").run();
  const id = await create();
  expect((await decide(id)).status).toBe(403);
  await db.prepare("UPDATE members SET age_verified_at=1 WHERE id='member-3'").run();
  await db.prepare("UPDATE reviewers SET revoked_at=1 WHERE member_id='member-2'").run();
  expect((await decide(id)).status).toBe(409);
  await db.prepare("UPDATE reviewers SET revoked_at=NULL WHERE member_id='member-2'").run();
  await db.prepare("UPDATE cards SET approved_version_id='changed'").run();
  expect((await decide(id)).status).toBe(409);
  expect(await (await request(path + "/" + id, "second")).json()).toMatchObject({ canApprove: false, canReject: true });
  const url = path + "/" + id + "/withdraw";
  expect((await request(url, "second", { operationId: crypto.randomUUID() })).status).toBe(403);
  expect(await (await request(url, "first", { operationId: crypto.randomUUID() })).json()).toMatchObject({
    status: "withdrawn",
  });
});
it("reconciles the original operation after an ambiguous reply and a local commit failure, even when disabled", async () => {
  const id = await create(),
    mock = issuer();
  mock.wrong = true;
  const body = decision();
  const res = await decide(id, "second", body);
  expect(res.status, await res.clone().text()).toBe(202);
  expect(mock.calls).toHaveLength(1);
  expect(await first("SELECT sync_state FROM managed_work_access")).toEqual({ sync_state: "changing" });
  expect(await first("SELECT 1 FROM card_moderation_receipts")).toBeNull();
  expect((await decide(id, "second", body)).status).toBe(202);
  mock.wrong = false;
  flags.MODERATION_V2_ENABLED = "false";
  expect((await request(path)).status).toBe(404);
  await db
    .prepare(
      "CREATE TRIGGER fail_once BEFORE INSERT ON card_moderation_receipts BEGIN SELECT RAISE(ABORT,'local_failure'); END",
    )
    .run();
  await reconcileModerationProposals(flags, Date.now() + 120000);
  expect(await first("SELECT status FROM moderation_proposals")).toEqual({ status: "applying" });
  expect(await first("SELECT sync_state FROM managed_work_access")).toEqual({ sync_state: "changing" });
  await db.prepare("DROP TRIGGER fail_once").run();
  await reconcileModerationProposals(flags, Date.now() + 120000);
  expect(mock.calls).toHaveLength(3);
  expect(new Set(mock.calls.map((c) => c.operationId)).size).toBe(1);
  expect(await first("SELECT status FROM moderation_proposals")).toEqual({ status: "applied" });
  expect(await first("SELECT status FROM cards")).toEqual({ status: "unshared" });
  expect(await first("SELECT access,requires_review,epoch FROM managed_work_access")).toEqual({
    access: "private",
    requires_review: 1,
    epoch: 2,
  });
  expect(await first("SELECT action,reason FROM card_moderation_receipts")).toEqual({
    action: "made_private",
    reason: "public note",
  });
  const metrics = await SELF.fetch("https://c.test/metrics").then((r) => r.text());
  expect(metrics).toContain('hearthroom_moderation_proposals_total{operation="make_private",outcome="applied"} 1');
});
it("serializes concurrent votes and keeps only the winning effect", async () => {
  const id = await create(),
    mock = issuer();
  const responses = await Promise.all([decide(id), decide(id, "other", decision("reject"))]);
  expect(responses.filter((r) => r.status === 409)).toHaveLength(1);
  const approved = responses[0].status === 202;
  expect(responses[1].status).toBe(approved ? 409 : 200);
  expect(mock.calls.length).toBe(Number(approved));
  expect(await first("SELECT count(*) n FROM card_moderation_receipts")).toEqual({ n: Number(approved) });
});
it("releases only a never-hidden reservation on explicit conflict; unknown hide stays fenced", async () => {
  const id = await create(proposal("delete")),
    mock = issuer();
  mock.status = 503;
  expect((await decide(id)).status).toBe(202);
  expect(await first("SELECT state FROM reviewer_card_deletions")).toEqual({ state: "hiding" });
  await reconcileReviewerCardDeletions(flags, Date.now());
  expect(mock.calls).toHaveLength(1);
  mock.status = 409;
  await reconcileModerationProposals(flags, Date.now() + 120000);
  expect(await first("SELECT status FROM moderation_proposals")).toEqual({ status: "failed" });
  expect(await first("SELECT public_blocked FROM cards")).toEqual({ public_blocked: 0 });
  expect(await first("SELECT 1 FROM reviewer_card_deletions")).toBeNull();
  expect(await first("SELECT 1 FROM card_moderation_receipts")).toBeNull();
});
async function hidden() {
  const id = await create(proposal("delete")),
    mock = issuer();
  expect((await decide(id)).status).toBe(202);
  expect(mock.calls[0]).toMatchObject({
    action: "hide",
    expectedEpoch: 1,
    workId: "work",
    versionRoleId: "sealed-original",
  });
  const list = await request("review/cards/deleted");
  const { items } = await list.json<{ items: { removalId: string; expiresAt: number; canRestore: boolean }[] }>();
  expect(await first("SELECT epoch FROM managed_work_access")).toEqual({ epoch: 2 });
  expect(items[0]).toMatchObject({ canRestore: true, expiresAt: mock.expiresAt });
  const inbox = await first("SELECT path,extra FROM community_notifications WHERE kind='card_moderation'");
  expect(inbox?.path).toBe("/me/notifications");
  expect(JSON.parse(String(inbox?.extra))).toMatchObject({
    action: "deleted",
    reason: "public note",
    restoreUntil: mock.expiresAt,
  });
  expect(String(inbox?.extra)).not.toContain("internal-only");
  return {
    mock,
    body: { removalId: items[0].removalId, operationId: crypto.randomUUID() },
    url: "review/cards/" + card + "/restore",
  };
}
it("restores only the specified generation, privately, with one new notice", async () => {
  const { mock, body, url } = await hidden();
  expect((await request(url, "first", { ...body, removalId: crypto.randomUUID() })).status).toBe(409);
  for (let i = 0; i < 2; i++) {
    const res = await request(url, "first", body);
    expect(await res.json()).toMatchObject({ state: "restored", access: "private" });
  }
  expect(mock.calls).toHaveLength(2);
  expect(await first("SELECT count(*) n FROM card_moderation_receipts")).toEqual({ n: 2 });
  expect(await first("SELECT status,public_blocked FROM cards")).toEqual({ status: "unshared", public_blocked: 0 });
});
it("keeps restoring through the expiry sweep if the issuer already committed", async () => {
  const { mock, body, url } = await hidden();
  mock.wrong = true;
  expect((await request(url, "first", body)).status).toBe(202);
  await reconcileReviewerCardDeletions(flags, mock.expiresAt);
  expect(await first("SELECT state FROM reviewer_card_deletions")).toEqual({ state: "restoring" });
  mock.wrong = false;
  await reconcileModerationProposals(flags, mock.expiresAt);
  expect(mock.calls[1]).toEqual(mock.calls[2]);
  expect(await first("SELECT state FROM reviewer_card_deletions")).toEqual({ state: "restored" });
});
it("returns to hidden on a first issuer attempt past expiry without another notification", async () => {
  const { mock, body, url } = await hidden();
  mock.status = 410;
  expect((await request(url, "first", body)).status).toBe(410);
  expect(await first("SELECT state FROM reviewer_card_deletions")).toEqual({ state: "hidden" });
  expect(await first("SELECT count(*) n FROM card_moderation_receipts")).toEqual({ n: 1 });
  await db.prepare("UPDATE reviewer_card_deletions SET expires_at=?").bind(Date.now()).run();
  expect((await request(url, "first", { ...body, operationId: crypto.randomUUID() })).status).toBe(410);
});
it("does not approve when a sealed edition disappears, but still allows rejection", async () => {
  const id = await create();
  vi.spyOn(upstream, "readSealedForReview").mockRejectedValue(new HttpError(404, "not_found"));
  expect((await decide(id)).status).toBe(409);
  expect((await decide(id, "second", decision("reject"))).status).toBe(200);
});
it("does not leak reviewer handles or accept restricted commands from excluded regions", async () => {
  await db.prepare("UPDATE members SET display_name='合成審核' WHERE id='member-2'").run();
  const id = await create();
  const res = await request(path + "?q=Published", "second");
  expect(res.headers.get("Cache-Control")).toContain("no-store");
  const text = await res.text();
  expect(text).not.toContain("member-2");
  expect(JSON.parse(text).items[0]).toMatchObject({ createdBy: "合成審核", canApprove: true });
  await db.prepare("UPDATE members SET country_region='CN',age_verified_at=1").run();
  await db.prepare("UPDATE cards SET rating='R'").run();
  expect((await decide(id)).status).toBe(403);
});
it("retains the proposal age floor through the deleted list and restoration", async () => {
  await db.prepare("UPDATE members SET age_verified_at=1 WHERE id IN ('member-2','member-3')").run();
  await db.prepare("UPDATE cards SET rating='R'").run();
  const { body, url } = await hidden();
  await db.prepare("UPDATE cards SET rating=NULL").run();
  expect(await (await request("review/cards/deleted", "other")).json()).toMatchObject({ items: [] });
  expect((await request(url, "other", body)).status).toBe(403);
  flags.MODERATION_V2_ENABLED = "false";
  expect(await (await request("review/cards/deleted", "other")).json()).toMatchObject({ items: [] });
  flags.MODERATION_V2_ENABLED = "true";
  expect((await request(url, "first", body)).status).toBe(200);
  await db.prepare("UPDATE members SET age_verified_at=NULL WHERE id='member-2'").run();
  expect((await request(url, "first", body)).status).toBe(403);
});
it("uses the last approved edition for a private card, never a draft", async () => {
  await db.prepare("UPDATE managed_work_access SET access='private'").run();
  await db
    .prepare(
      "UPDATE cards SET status='unshared',last_public_version_id='original',approved_version_id=NULL,approved_hosted_role_id=NULL",
    )
    .run();
  expect((await request(path, "first", proposal())).status).toBe(409);
  expect((await request(path, "first", { ...proposal("delete"), expectedVersion: "draft" })).status).toBe(409);
  const { mock, body, url } = await hidden();
  expect((await request(url, "first", body)).status).toBe(200);
  expect(mock.calls[1]).toMatchObject({ action: "restore", workId: "work" });
});
it("keeps a mismatched work receipt fenced until a matching replay", async () => {
  const id = await create(proposal("delete")),
    mock = issuer();
  mock.wrongWork = true;
  expect((await decide(id)).status).toBe(202);
  expect(await first("SELECT state FROM reviewer_card_deletions")).toEqual({ state: "hiding" });
  expect(await first("SELECT 1 FROM card_moderation_receipts")).toBeNull();
  mock.wrongWork = false;
  await reconcileModerationProposals(flags, Date.now() + 120000);
  expect(await first("SELECT state FROM reviewer_card_deletions")).toEqual({ state: "hidden" });
});
it.each([0, 1])("keeps both the live report age floor and its snapshot (initial %i)", async (restricted) => {
  await db.batch([
    db.prepare("UPDATE members SET age_verified_at=1 WHERE id='member-2'"),
    db
      .prepare(
        `INSERT INTO card_report_groups(id,card_id,provider,source_role_id,author_num_id,names,created_at,due_at,assigned_to,claimed_at,restricted)
    VALUES('group',?,'arkolink','reviewed',10001,'{}',10,99,'member-2',11,?)`,
      )
      .bind(card, restricted),
    db
      .prepare(
        `INSERT INTO card_reports(id,group_id,card_id,reporter,operation_id,reporter_code,version,reason,note,created_at,due_at)
    VALUES('report','group',?,'member-5','op','code','approved:original','tags','note',10,99)`,
      )
      .bind(card),
  ]);
  const res = await request(path, "first", { ...proposal(), reportGroupId: "group", reportId: "report" });
  expect(res.status, await res.clone().text()).toBe(201);
  const { id } = await res.json<{ id: string }>();
  await db
    .prepare("UPDATE card_report_groups SET restricted=?")
    .bind(1 - restricted)
    .run();
  expect((await request(path + "/" + id, "second")).status).toBe(403);
  expect((await decide(id)).status).toBe(403);
  expect(await first("SELECT status FROM moderation_proposals")).toEqual({ status: "pending" });
});
it("shows only actionable proposals in summary and keeps both write paths closed during rollback", async () => {
  appAdmins();
  const id = await create();
  for (const [token, count] of [
    ["first", 0],
    ["second", 1],
    ["author", 0],
    ["agent", 0],
  ] as const) {
    expect(await (await request("moderation/summary", token)).json()).toMatchObject({ cases: count });
  }
  expect(await (await request(path + "?history=1", "second")).json()).toMatchObject({ items: [] });
  flags.MODERATION_V2_ENABLED = "read-only";
  expect((await request(path, "first", proposal())).status).toBe(404);
  expect((await request("moderation/cases", "first", { ...proposal(), action: "suspend" })).status).toBe(409);
  expect(
    (await request("review/cards/" + card + "/delete", "first", { operationId: crypto.randomUUID(), reason: "x" }))
      .status,
  ).toBe(409);
  expect(await first("SELECT id,status FROM moderation_proposals")).toEqual({ id, status: "pending" });
});
it("matches all selected tags on the proposed edition and distinguishes version drift", async () => {
  await db
    .prepare("UPDATE hosting_versions SET public_role=? WHERE version_id='original'")
    .bind(JSON.stringify({ tags: ["one", "two", "three"] }))
    .run();
  const id = await create();
  await db.prepare("UPDATE cards SET tags='[\"other\"]', approved_version_id='newer'").run();
  const page = await request(path + "?tag=one%2Ctwo", "second");
  expect(await page.json()).toMatchObject({ items: [{ id, canApprove: false, readOnlyReason: "version_changed" }] });
  expect(await (await request(path + "?tag=one,other", "second")).json()).toMatchObject({ items: [] });
});

it("uses the real proposal for all three case views and suppresses decisions on an unclaimed report", async () => {
  upstream.fetchCommunityStatus = async () => ({ admin: false, featuredUsed: 0, featuredQuota: 50 });
  await db.prepare("UPDATE members SET display_name='梔子' WHERE id='member-2'").run();
  const id = await create();
  await db.batch([
    db.prepare(`INSERT INTO card_report_groups(id,card_id,provider,source_role_id,author_num_id,names,created_at,due_at)
      VALUES('group',?,'arkolink','reviewed',10001,'{}',10,99)`).bind(card),
    db.prepare(`INSERT INTO card_reports(id,group_id,card_id,reporter,operation_id,reporter_code,version,reason,note,created_at,due_at)
      VALUES('report','group',?,'member-5','op','code','approved:original','tags','note',10,99)`).bind(card),
  ]);
  const view = async (route: string) => {
    const response = await request(route, "second");
    expect(response.status, route).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    return response.json<{ detail: unknown }>();
  };
  const item = await view(path + "/" + id + "/detail");
  expect(item).toMatchObject({ availability: "available", proposal: { id, createdBy: "梔子", canApprove: true, canReject: true } });
  const management = await view("moderation/cards/" + card + "/detail");
  expect(management).toMatchObject({ proposal: { id }, actions: [] });
  const report = await view("moderation/card-reports/group/reports/report/detail");
  expect(report).toMatchObject({ proposal: { id, canApprove: false, canReject: false, canWithdraw: false }, actions: [] });
  expect(report.detail).toEqual(item.detail);
  expect(management.detail).toEqual(item.detail);
  expect(await (await request("review/me", "second")).json()).toMatchObject({ cases: 1 });
  expect(await (await request("me/header-summary", "second")).json()).toMatchObject({ review: { cases: 1 } });
  const metrics = await (await SELF.fetch("https://c.test/metrics")).text();
  for (const operation of ["proposal", "card", "report"])
    expect(metrics).toContain(`hearthroom_moderation_case_views_total{operation="${operation}",outcome="success"} 1`);
});

it("omits frozen legacy cases from all reviewer badges during a read-only rollback", async () => {
  upstream.fetchCommunityStatus = async () => ({ admin: false, featuredUsed: 0, featuredQuota: 50 });
  await db.prepare(`INSERT INTO moderation_cases
    (id,provider,source_role_id,version_id,title,author_member_id,action,reason,created_by,operation_id,created_at,card_number,rating,public_evidence)
    SELECT 'legacy',provider,source_role_id,'original','Synthetic','member-10001','delist','reason','member-2','op',1,id,rating,'{}' FROM cards WHERE id=?`).bind(card).run();
  for (const [flag, cases] of [["false", 1], ["read-only", 0], ["true", 0]] as const) {
    flags.MODERATION_V2_ENABLED = flag;
    for (const route of ["moderation/summary", "review/me", "me/header-summary"]) {
      const result = await (await request(route, "second")).json();
      expect(result, route + " " + flag).toMatchObject(route === "me/header-summary" ? { review: { cases } } : { cases });
    }
  }
});

it("keeps proposal decisions out of the legacy proposal counter", async () => {
  const id = await create();
  expect((await request(path + "/" + id + "/decision", "second", decision("reject"))).status).toBe(200);
  const metrics = await SELF.fetch("https://c.test/metrics").then(r => r.text());
  for (const op of ["propose","reject"])
    expect(metrics).toContain(`hearthroom_moderation_proposals_total{operation="${op}",outcome="accepted"} 1`);
  expect(await first("SELECT coalesce(sum(value),0) n FROM moderation_metrics WHERE operation='propose'")).toEqual({ n: 0 });
});

it("allows a human reviewer to find a delisted card by number for deletion, without listing private drafts", async () => {
  const items = async (q = card, who = "first") => {
    const res = await request("moderation/cards?q=" + encodeURIComponent(q), who);
    if (res.status === 403) return [];
    expect(res.status).toBe(200);
    return (await res.json<{items: {id:string}[]}>()).items.map(x=>x.id);
  };
  await db.prepare("UPDATE cards SET status='unshared',approved_hosted_role_id=NULL").run();
  await db.prepare("UPDATE managed_work_access SET access='private',approved_role_id=NULL,requires_review=1,moderation_reason=''").run();
  expect(await items()).toEqual([card]);
  expect(await items("#" + card)).toEqual([card]);
  expect(await items("")).toEqual([]);
  expect(await items("Published")).toEqual([]);
  expect(await items(card, "author")).toEqual([]);
  expect(await items(card, "agent")).toEqual([]);
  flags.MODERATION_V2_ENABLED = "read-only";
  expect(await items()).toEqual([]);
  flags.MODERATION_V2_ENABLED = "true";
  await db.prepare("UPDATE hosting_versions SET rating='R'").run();
  await db.prepare("UPDATE members SET age_verified_at=NULL").run();
  expect(await items()).toEqual([]);
  await db.prepare("UPDATE hosting_versions SET rating=NULL").run();
  await db.prepare("UPDATE managed_work_access SET requires_review=0").run();
  expect(await items()).toEqual([]);
  await db.prepare("UPDATE managed_work_access SET requires_review=1").run();
  await db.prepare("UPDATE hosting_versions SET state='rejected'").run();
  expect(await items()).toEqual([]);
});
