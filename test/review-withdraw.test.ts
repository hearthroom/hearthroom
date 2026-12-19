import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { getCard, upsertCard } from "../src/cards";
import { hostGateway } from "../src/hosting";
import { opsMetrics } from "../src/ops-metrics";
import { workshopUpstream } from "../src/workshop-gateway";
import { identitiesFor, makeMember, makeReviewer, resetDb, restoreUpstream, role } from "./helpers";

beforeEach(resetDb);
afterEach(() => {
  vi.restoreAllMocks();
  restoreUpstream();
});

async function request(path: string, token = "owner", body?: unknown, enabled = true) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request("https://c.test" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { ...env, HOSTING_SERVICE_KEY: "fixture-issuer", WORK_SHARING_ENABLED: enabled ? "true" : "false", REVIEW_ENABLED: "true" },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

async function setupFixture(opts: { managed?: boolean; approved?: boolean; access?: "private" | "unlisted" | "public" } = {}) {
  const managed = opts.managed ?? true;
  const approved = opts.approved ?? true;
  const access = opts.access ?? (approved ? "public" : "unlisted");
  const source = crypto.randomUUID();
  const work = crypto.randomUUID();
  const approvedRole = approved ? crypto.randomUUID() : null;
  const approvedVersion = approved ? crypto.randomUUID() : null;
  const member = await makeMember(11);
  const reviewer = await makeReviewer(42);
  identitiesFor({ arkolink: { owner: 11, readOnly: 11, other: 77, reviewer: 42 } });

  await upsertCard(env.DB, role({ roleId: source, authorNumId: 11 }), Date.now(), { status: approved ? "approved" : "pending" });
  const card = (await getCard(env.DB, source))!;
  if (approved) {
    await env.DB.prepare("UPDATE cards SET approved_hosted_role_id=?, approved_version_id=? WHERE id=?")
      .bind(approvedRole, approvedVersion, card.id).run();
  }
  await env.DB.prepare("INSERT INTO works VALUES(?,?,?,?,?)").bind(work, member, "arkolink", source, Date.now()).run();
  if (managed) {
    await env.DB.prepare(
      "INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id) VALUES(?,'arkolink',?,?,2,'none',?)",
    ).bind(work, source, access, approvedRole).run();
  }

  const current = {
    sourceRoleId: source,
    workId: managed ? work : "00000000-0000-0000-0000-000000000000",
    managed,
    access,
    epoch: managed ? 2 : 0,
    restriction: "none",
    state: "complete",
    replayed: false,
    revisionState: approved ? "same" : "unknown",
    restorable: approved,
    restoreReason: approved ? "same" : "not_approved",
    approvalRevision: "approved-opaque-revision",
    policyRevision: "policy-opaque-revision",
    providerRestriction: "none",
    approvedRoleId: approvedRole ?? "",
  };
  const receipts = new Map<string, Record<string, unknown>>();
  const behavior = { commands: 0 };

  vi.spyOn(hostGateway, "read").mockImplementation(async (_e, _t, id) => role({ roleId: id, authorNumId: 11 }));
  vi.spyOn(workshopUpstream, "state").mockResolvedValue({ workId: work, allowNew: false, revision: 1, items: [] });

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    if (path.startsWith(`/open/v1/hosting/work-access/${source}/operations/`)) {
      const receipt = receipts.get(path.split("/").at(-1)!);
      return receipt ? Response.json(receipt) : Response.json({ error: "not_found" }, { status: 404 });
    }
    if (path !== `/open/v1/hosting/work-access/${source}`) {
      throw new Error("Unexpected fixture fetch: " + path);
    }
    if ((init?.method ?? "GET") === "GET" && !url.searchParams.has("include")) {
      return Response.json(current);
    }
    const bearer = new Headers(init?.headers).get("Authorization");
    if (bearer !== "Bearer owner" && bearer !== "Bearer readOnly") {
      return Response.json({ error: "role_not_author" }, { status: 403 });
    }
    if (bearer === "Bearer readOnly" && (url.searchParams.get("intent") === "write" || init?.method === "POST")) {
      return Response.json({ error: "insufficient_scope" }, { status: 403 });
    }
    if (init?.method === "POST") {
      const cmd = JSON.parse(String(init.body)) as {
        operationId: string; workId: string; expectedEpoch: number; expectedOwnerRevision?: string; action: string;
      };
      const prior = receipts.get(cmd.operationId);
      if (prior) return Response.json({ ...prior, replayed: true });
      if (cmd.expectedEpoch !== current.epoch || cmd.expectedOwnerRevision !== current.policyRevision) {
        return Response.json({ error: "work_access_conflict" }, { status: 409 });
      }
      behavior.commands++;
      current.epoch++;
      current.policyRevision = "policy-opaque-revision-" + current.epoch;
      const receipt = {
        sourceRoleId: source,
        workId: current.workId,
        operationId: cmd.operationId,
        access: current.access,
        epoch: current.epoch,
        restriction: current.restriction,
        state: "complete",
        replayed: false,
      };
      receipts.set(cmd.operationId, receipt);
      return Response.json(receipt);
    }
    return Response.json(current);
  });

  const addPending = async (kind: "first" | "re" = approved ? "re" : "first") => {
    const submissionId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const permitId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,claimed_by,claimed_at,review_length_total) VALUES(?,?,'arkolink',?,?,'pending',?,?,?,5000)",
      ).bind(submissionId, card.id, source, kind, Date.now(), reviewer, Date.now()),
      env.DB.prepare(
        "INSERT INTO review_snapshots(submission_id,detail,created_at) VALUES(?,?,'10')",
      ).bind(submissionId, "{}"),
      env.DB.prepare(
        "INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,submission_id,state,created_at) VALUES(?,?,?,?,?,'arkolink',?,?,'pending',10)",
      ).bind(versionId, work, member, crypto.randomUUID(), source, card.id, submissionId),
      ...(managed
        ? [env.DB.prepare("INSERT INTO work_publication_permits(version_id,operation_id,epoch,state) VALUES(?,?,2,'prepared')").bind(versionId, permitId)]
        : []),
    ]);
    return { submissionId, versionId, permitId };
  };

  return { source, work, member, reviewer, card, approvedRole, approvedVersion, current, behavior, addPending };
}

describe("author withdraw pending review submission", () => {
  it("withdraws a pending update on a managed public card, removes it from queue, keeps public version and visibility, and writes audit + timeline records", async () => {
    const { card, member, approvedVersion, approvedRole, behavior, addPending } = await setupFixture({ managed: true, approved: true, access: "public" });
    const { submissionId, versionId } = await addPending("re");

    // Queue contains the pending submission before withdrawal.
    const beforeQueue = await (await request("/v1/review/queue", "reviewer")).json() as { items: { id: string }[] };
    expect(beforeQueue.items.some((i) => i.id === submissionId)).toBe(true);

    // Withdraw by community card number.
    const res = await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "owner", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      withdrawn: true,
      cardId: String(card.id),
      submissionId,
      versionId,
      previousStatus: "pending",
      status: "superseded",
      publicVersionId: approvedVersion,
      access: "public",
    });
    expect(behavior.commands).toBe(1);

    // Removed from reviewer queue immediately; snapshot cleared.
    const afterQueue = await (await request("/v1/review/queue", "reviewer")).json() as { items: { id: string }[] };
    expect(afterQueue.items.some((i) => i.id === submissionId)).toBe(false);
    expect(await env.DB.prepare("SELECT status, claimed_by, claimed_at FROM review_submissions WHERE id=?").bind(submissionId).first())
      .toMatchObject({ status: "superseded", claimed_by: null, claimed_at: null });
    expect(await env.DB.prepare("SELECT 1 FROM review_snapshots WHERE submission_id=?").bind(submissionId).first()).toBeNull();

    // Public version and visibility remain unchanged.
    const cardAfter = await getCard(env.DB, card.id);
    expect(cardAfter?.status).toBe("approved");
    expect(cardAfter?.approved_version_id).toBe(approvedVersion);
    expect(cardAfter?.approved_hosted_role_id).toBe(approvedRole);
    expect(await env.DB.prepare("SELECT access FROM managed_work_access WHERE source_role_id=?").bind(card.source_role_id).first()).toEqual({ access: "public" });

    // Audit log records who and when; review_events records superseded for timeline.
    const audit = await env.DB.prepare(
      "SELECT subject_kind, subject_id, actor_member_id, actor_kind, action, created_at FROM audit_log WHERE subject_kind='review_submission' AND subject_id=?",
    ).bind(submissionId).first<{ subject_kind: string; subject_id: string; actor_member_id: string; actor_kind: string; action: string; created_at: number }>();
    expect(audit).toMatchObject({
      subject_kind: "review_submission",
      subject_id: submissionId,
      actor_member_id: member,
      actor_kind: "human",
      action: "author_withdraw",
    });
    expect(audit!.created_at).toBeGreaterThan(0);
    const event = await env.DB.prepare("SELECT action, from_state, to_state FROM review_events WHERE submission_id=? AND action='superseded'").bind(submissionId).first();
    expect(event).toEqual({ action: "superseded", from_state: "pending", to_state: "superseded" });

    // Ops metric emitted.
    expect(await opsMetrics(env.DB)).toContain('hearthroom_review_withdrawals_total{operation="withdraw",outcome="success"} 1');
  });

  it("withdraws a pending submission on an unmanaged (CLI-submitted) card by card number", async () => {
    const { card, member, addPending } = await setupFixture({ managed: false, approved: false, access: "unlisted" });
    const { submissionId, versionId } = await addPending("first");

    const res = await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "owner", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      withdrawn: true,
      cardId: String(card.id),
      submissionId,
      versionId,
      previousStatus: "pending",
      status: "superseded",
      publicVersionId: null,
      access: "unlisted",
    });

    const afterQueue = await (await request("/v1/review/queue", "reviewer")).json() as { items: { id: string }[] };
    expect(afterQueue.items.some((i) => i.id === submissionId)).toBe(false);
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(submissionId).first()).toEqual({ status: "superseded" });
    expect(await env.DB.prepare("SELECT state FROM hosting_versions WHERE version_id=?").bind(versionId).first()).toEqual({ state: "superseded" });
    const cardAfter = await getCard(env.DB, card.id);
    expect(cardAfter?.approved_version_id).toBeNull();
    expect(cardAfter?.status).toBe("needs_review");

    const audit = await env.DB.prepare(
      "SELECT actor_member_id, action FROM audit_log WHERE subject_kind='review_submission' AND subject_id=?",
    ).bind(submissionId).first();
    expect(audit).toEqual({ actor_member_id: member, action: "author_withdraw" });
  });

  it("withdraws a pending update on an unmanaged approved public card, preserving access='public', publicVersionId, audit access, and idempotent replay", async () => {
    // Unmanaged approved cards report managed=false, access="unlisted" from Provider
    // while D1 cards.status='approved' holds the active public version (mirrors readOwnerVisibility).
    const { card, member, approvedVersion, approvedRole, addPending } = await setupFixture({
      managed: false,
      approved: true,
      access: "unlisted",
    });
    const { submissionId, versionId } = await addPending("re");
    const opId = crypto.randomUUID();

    const res = await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "owner", { operationId: opId });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      withdrawn: true,
      cardId: String(card.id),
      submissionId,
      versionId,
      previousStatus: "pending",
      status: "superseded",
      publicVersionId: approvedVersion,
      access: "public",
    });

    const cardAfter = await getCard(env.DB, card.id);
    expect(cardAfter?.status).toBe("approved");
    expect(cardAfter?.approved_version_id).toBe(approvedVersion);
    expect(cardAfter?.approved_hosted_role_id).toBe(approvedRole);

    const audit = await env.DB.prepare(
      "SELECT actor_member_id, action, after_json FROM audit_log WHERE subject_kind='review_submission' AND subject_id=?",
    ).bind(submissionId).first<{ actor_member_id: string; action: string; after_json: string }>();
    expect(audit).toMatchObject({ actor_member_id: member, action: "author_withdraw" });
    expect(JSON.parse(audit!.after_json)).toMatchObject({ access: "public", versionId });

    // Idempotent replay returns the exact same publicVersionId and access.
    const replay = await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "owner", { operationId: opId });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      withdrawn: true,
      cardId: String(card.id),
      submissionId,
      versionId,
      previousStatus: "pending",
      status: "superseded",
      publicVersionId: approvedVersion,
      access: "public",
    });
  });

  it("shares the same audit recording when withdrawn via website visibility cancel_review", async () => {
    const { card, member, addPending } = await setupFixture({ managed: true, approved: true, access: "public" });
    const { submissionId } = await addPending("re");

    const vis = await (await request(`/v1/me/cards/${card.id}/visibility`, "owner")).json() as {
      workVisibility: { policyRevision: string; approvalRevision: string };
    };
    const cancel = await request(`/v1/me/cards/${card.id}/visibility`, "owner", {
      operationId: crypto.randomUUID(),
      action: "cancel_review",
      expectedPolicyRevision: vis.workVisibility.policyRevision,
      expectedApprovalRevision: vis.workVisibility.approvalRevision,
    });
    expect(cancel.status).toBe(200);

    const audit = await env.DB.prepare(
      "SELECT actor_member_id, action FROM audit_log WHERE subject_kind='review_submission' AND subject_id=?",
    ).bind(submissionId).first();
    expect(audit).toEqual({ actor_member_id: member, action: "author_withdraw" });
  });

  it("rejects withdrawal when submission is already decided (approved/rejected) or none pending", async () => {
    const { card, source } = await setupFixture({ managed: true, approved: true, access: "public" });

    // No pending submission at all -> 409
    const noneRes = await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "owner", {});
    expect(noneRes.status).toBe(409);
    expect(await noneRes.json()).toMatchObject({ error: "no_pending_submission", latestStatus: null });

    // Approved submission -> 409
    const approvedSub = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,decided_at) VALUES(?,?,'arkolink',?,'first','approved',10,20)",
    ).bind(approvedSub, card.id, source).run();
    const approvedRes = await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "owner", {});
    expect(approvedRes.status).toBe(409);
    expect(await approvedRes.json()).toMatchObject({ error: "no_pending_submission", latestStatus: "approved" });

    // Rejected submission -> 409
    const rejectedSub = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,decided_at) VALUES(?,?,'arkolink',?,'re','rejected',30,40)",
    ).bind(rejectedSub, card.id, source).run();
    const rejectedRes = await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "owner", {});
    expect(rejectedRes.status).toBe(409);
    expect(await rejectedRes.json()).toMatchObject({ error: "no_pending_submission", latestStatus: "rejected" });

    // Reviewer-initiated reopen cannot be withdrawn by the author -> 409
    const reopenSub = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,reopen_of) VALUES(?,?,'arkolink',?,'re','pending',50,?)",
    ).bind(reopenSub, card.id, source, approvedSub).run();
    const reopenRes = await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "owner", {});
    expect(reopenRes.status).toBe(409);
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(reopenSub).first()).toEqual({ status: "pending" });

    // A pending submission with a recorded reviewer decision (publication syncing) cannot be withdrawn -> 409
    const decidedSub = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at) VALUES(?,?,'arkolink',?,'re','pending',60)",
      ).bind(decidedSub, card.id, source),
      env.DB.prepare("INSERT INTO work_review_decisions(submission_id,decided_at) VALUES(?,61)").bind(decidedSub),
    ]);
    const decidedRes = await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "owner", {});
    expect(decidedRes.status).toBe(409);
    expect(await decidedRes.json()).toMatchObject({ error: "no_pending_submission", latestStatus: "approved" });
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(decidedSub).first()).toEqual({ status: "pending" });
  });

  it("rejects non-author and read-only tokens with 403 and unauthenticated requests with 401", async () => {
    const { card, addPending } = await setupFixture({ managed: false, approved: false, access: "unlisted" });
    const { submissionId } = await addPending("first");

    expect((await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "", {})).status).toBe(401);
    expect((await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "other", {})).status).toBe(403);
    expect((await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "readOnly", {})).status).toBe(403);

    // Pending submission untouched.
    expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(submissionId).first()).toEqual({ status: "pending" });
  });

  it("withdraws a queued background seal job before a submission row is created", async () => {
    const { card, work, member, source } = await setupFixture({ managed: true, approved: false, access: "unlisted" });
    const versionId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,state,created_at) VALUES(?,?,?,?,?,'arkolink',?,'preparing',10)",
      ).bind(versionId, work, member, crypto.randomUUID(), source, card.id),
      env.DB.prepare(
        `INSERT INTO hosting_seal_jobs(version_id,work_id,member_id,provider,source_role_id,account_num_id,expected_epoch,fandom_json,rating_json,draft_role_json,state,attempts,next_attempt_at,created_at,updated_at)
         VALUES(?,?,?,'arkolink',?,11,2,'{}','{}','{}','queued',0,10,10,10)`,
      ).bind(versionId, work, member, source),
    ]);

    const res = await request(`/v1/me/cards/${card.id}/submissions/withdraw`, "owner", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      withdrawn: true,
      cardId: String(card.id),
      submissionId: `seal:${versionId}`,
      versionId,
      previousStatus: "pending",
      status: "superseded",
    });
    expect(await env.DB.prepare("SELECT state FROM hosting_seal_jobs WHERE version_id=?").bind(versionId).first()).toEqual({ state: "superseded" });
    expect(await env.DB.prepare("SELECT state FROM hosting_versions WHERE version_id=?").bind(versionId).first()).toEqual({ state: "superseded" });
    const audit = await env.DB.prepare(
      "SELECT actor_member_id, action FROM audit_log WHERE subject_kind='review_submission' AND subject_id=?",
    ).bind(`seal:${versionId}`).first();
    expect(audit).toEqual({ actor_member_id: member, action: "author_withdraw" });
  });

  it("uses indexed D1 query plans for pending submission and queued seal lookups", async () => {
    const subPlan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN
       SELECT s.id, CAST(s.card_id AS TEXT) AS card_id, s.kind, v.version_id, v.work_id
       FROM review_submissions s INDEXED BY idx_submissions_card
       LEFT JOIN hosting_versions v ON v.submission_id = s.id
       WHERE s.card_id = ? AND s.provider = 'arkolink' AND s.status = 'pending'
         AND s.reopen_of IS NULL AND s.flip_of IS NULL
         AND NOT EXISTS (SELECT 1 FROM work_review_decisions d WHERE d.submission_id = s.id)
       ORDER BY s.submitted_at DESC, s.rowid DESC LIMIT 1`,
    ).bind("100001").all<{ detail: string }>();
    const subSteps = subPlan.results.map((r) => r.detail).join("\n");
    expect(subSteps).toMatch(/SEARCH s USING INDEX idx_submissions_card/);
    expect(subSteps).not.toMatch(/SCAN s\b/);

    const sealPlan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN
       SELECT version_id, work_id FROM hosting_seal_jobs
       WHERE provider = 'arkolink' AND source_role_id = ? AND member_id = ? AND state = 'queued'
       ORDER BY created_at DESC LIMIT 1`,
    ).bind("role-1", "member-1").all<{ detail: string }>();
    const sealSteps = sealPlan.results.map((r) => r.detail).join("\n");
    expect(sealSteps).toMatch(/SEARCH hosting_seal_jobs USING INDEX hosting_seal_jobs_source_queued/);
    expect(sealSteps).not.toMatch(/SCAN hosting_seal_jobs\b/);

    const auditPlan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN
       SELECT subject_kind, subject_id, action, after_json
       FROM audit_log
       WHERE actor_member_id = ? AND operation_id = ?
       LIMIT 1`,
    ).bind("member-1", "op-1").all<{ detail: string }>();
    const auditSteps = auditPlan.results.map((r) => r.detail).join("\n");
    expect(auditSteps).toMatch(/SEARCH audit_log USING INDEX sqlite_autoindex_audit_log_\d+ \(actor_member_id=\? AND operation_id=\?\)/);
    expect(auditSteps).not.toMatch(/SCAN audit_log\b/);
  });

  it("replays idempotent 200 on retry with same operationId and returns 409 on cross-card reuse (managed and unmanaged)", async () => {
    const first = await setupFixture({ managed: true, approved: true, access: "public" });
    const { submissionId, versionId } = await first.addPending("re");
    const opId = crypto.randomUUID();

    const r1 = await request(`/v1/me/cards/${first.card.id}/submissions/withdraw`, "owner", { operationId: opId });
    expect(r1.status).toBe(200);
    const r2 = await request(`/v1/me/cards/${first.card.id}/submissions/withdraw`, "owner", { operationId: opId });
    expect(r2.status).toBe(200);
    expect(await r2.json()).toMatchObject({
      withdrawn: true,
      cardId: String(first.card.id),
      submissionId,
      versionId,
      status: "superseded",
    });
    expect(first.behavior.commands).toBe(1);

    // Unmanaged card idempotent replay & cross-card reuse -> 409 (never 500)
    await resetDb();
    const u1 = await setupFixture({ managed: false, approved: false, access: "unlisted" });
    const uSub = await u1.addPending("first");
    const uOp = crypto.randomUUID();

    const ur1 = await request(`/v1/me/cards/${u1.card.id}/submissions/withdraw`, "owner", { operationId: uOp });
    expect(ur1.status).toBe(200);
    const ur2 = await request(`/v1/me/cards/${u1.card.id}/submissions/withdraw`, "owner", { operationId: uOp });
    expect(ur2.status).toBe(200);
    expect(await ur2.json()).toMatchObject({
      withdrawn: true,
      cardId: String(u1.card.id),
      submissionId: uSub.submissionId,
      versionId: uSub.versionId,
      status: "superseded",
    });

    // Different audit entry with same operationId on another card -> 409 visibility_operation_conflict
    const otherSource = crypto.randomUUID();
    await upsertCard(env.DB, role({ roleId: otherSource, authorNumId: 11 }), Date.now(), { status: "pending" });
    const otherCard = (await getCard(env.DB, otherSource))!;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
      sourceRoleId: otherSource,
      workId: "00000000-0000-0000-0000-000000000000",
      managed: false,
      access: "unlisted",
      epoch: 0,
      restriction: "none",
      state: "complete",
      replayed: false,
      revisionState: "unknown",
      restorable: false,
      restoreReason: "not_approved",
      approvalRevision: "approved-opaque-revision",
      policyRevision: "policy-opaque-revision",
      providerRestriction: "none",
      approvedRoleId: "",
    }));
    const conflictRes = await request(`/v1/me/cards/${otherCard.id}/submissions/withdraw`, "owner", { operationId: uOp });
    expect(conflictRes.status).toBe(409);
    expect(await conflictRes.json()).toMatchObject({ error: "visibility_operation_conflict" });
  });

  it("fails closed with 503 when Provider reports managed but local managed_work_access row is missing, and returns 409 visibility_restricted on takedown", async () => {
    const f = await setupFixture({ managed: true, approved: false, access: "unlisted" });
    await f.addPending("first");
    // Takedown restriction -> 409 visibility_restricted (not no_pending_submission)
    f.current.providerRestriction = "takedown";
    const takedownRes = await request(`/v1/me/cards/${f.card.id}/submissions/withdraw`, "owner", {});
    expect(takedownRes.status).toBe(409);
    expect(await takedownRes.json()).toMatchObject({ error: "visibility_restricted" });

    // Local managed_work_access missing while Provider reports managed -> 503
    f.current.providerRestriction = "none";
    await env.DB.prepare("DELETE FROM managed_work_access WHERE source_role_id=?").bind(f.source).run();
    const mismatchRes = await request(`/v1/me/cards/${f.card.id}/submissions/withdraw`, "owner", {});
    expect(mismatchRes.status).toBe(503);
    expect(await mismatchRes.json()).toMatchObject({ error: "visibility_provider_unavailable" });
  });
});
