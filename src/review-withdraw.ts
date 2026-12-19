import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { note, type Pending } from "./analytics";
import { auditStmtIfChanged } from "./audit";
import { getCard, type CardRow } from "./cards";
import { requireMember } from "./members";
import { bumpOp } from "./ops-metrics";
import { DEFAULT_PROVIDER } from "./providers";
import { resetQueueCountsMemo } from "./review";
import { assertReviewerCardVisible } from "./reviewer-card-visibility";
import { assertNormalMember } from "./test-accounts";
import { type Env, HttpError } from "./types";
import { managedWork, type WorkAccess, workPolicyGateway } from "./work-policy";
import { d1ReadFailure } from "./work-read-failures";
import { ownerCardSource } from "./work-sharing";
import { cancelManagedPendingSubmission, findManagedCancelOperation } from "./work-sharing-commands";

const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

interface PendingSubmissionRow {
  id: string;
  card_id: string;
  kind: string;
  version_id: string | null;
  work_id: string | null;
}

interface QueuedSealRow {
  version_id: string;
  work_id: string;
}

interface WithdrawAuditRow {
  subject_kind: string;
  subject_id: string;
  action: string;
  after_json: string;
}

interface WithdrawAuditAfter {
  cardId?: number;
  sourceRoleId?: string;
  versionId?: string | null;
  access?: string;
}

// Matches projectOwnerVisibility in work-sharing.ts: unmanaged cards that already have
// an approved public listing on Hearthroom have effective access "public" even when
// Provider reports managed=false, access="unlisted".
function effectiveOwnerAccess(ownerView: { managed: boolean; access: WorkAccess }, card: CardRow | null): WorkAccess {
  if (ownerView.managed) return ownerView.access;
  if (card?.status === "approved") return "public";
  return ownerView.access === "private" ? "private" : "unlisted";
}

function publicVersionOf(card: CardRow | null, access: string, effectiveAccess?: string): string | null {
  if (!card || card.status !== "approved" || card.public_blocked || card.board_hidden) return null;
  if (effectiveAccess !== undefined ? effectiveAccess !== "public" : access !== "public") return null;
  return card.approved_version_id ?? null;
}

async function readWithdrawAuditByOperation(
  db: D1Database,
  memberId: string,
  operationId: string,
): Promise<WithdrawAuditRow | null> {
  return db.prepare(
    `SELECT subject_kind, subject_id, action, after_json
     FROM audit_log
     WHERE actor_member_id = ? AND operation_id = ?
     LIMIT 1`,
  ).bind(memberId, operationId).first<WithdrawAuditRow>();
}

function parseAuditAfter(raw: string): WithdrawAuditAfter {
  try {
    return JSON.parse(raw) as WithdrawAuditAfter;
  } catch {
    return {};
  }
}

async function readPendingTarget(
  db: D1Database,
  cardId: string | null,
  source: string,
  memberId: string,
): Promise<{ pendingSub: PendingSubmissionRow | null; queuedSeal: QueuedSealRow | null }> {
  const [pendingSub, queuedSeal] = await Promise.all([
    cardId
      ? db.prepare(
          `SELECT s.id, CAST(s.card_id AS TEXT) AS card_id, s.kind, v.version_id, v.work_id
           FROM review_submissions s INDEXED BY idx_submissions_card
           LEFT JOIN hosting_versions v ON v.submission_id = s.id
           WHERE s.card_id = ? AND s.provider = '${DEFAULT_PROVIDER}' AND s.status = 'pending'
             AND s.reopen_of IS NULL AND s.flip_of IS NULL
             AND NOT EXISTS (SELECT 1 FROM work_review_decisions d WHERE d.submission_id = s.id)
           ORDER BY s.submitted_at DESC, s.rowid DESC LIMIT 1`,
        ).bind(cardId).first<PendingSubmissionRow>()
      : Promise.resolve(null),
    db.prepare(
      `SELECT version_id, work_id FROM hosting_seal_jobs
       WHERE provider = '${DEFAULT_PROVIDER}' AND source_role_id = ? AND member_id = ? AND state = 'queued'
       ORDER BY created_at DESC LIMIT 1`,
    ).bind(source, memberId).first<QueuedSealRow>(),
  ]);
  return { pendingSub, queuedSeal };
}

async function latestAuthorSubmissionStatus(db: D1Database, cardId: string | null): Promise<string | null> {
  if (!cardId) return null;
  const row = await db.prepare(
    `SELECT s.status, EXISTS (SELECT 1 FROM work_review_decisions d WHERE d.submission_id = s.id) AS decided
     FROM review_submissions s INDEXED BY idx_submissions_card
     WHERE s.card_id = ? AND s.provider = '${DEFAULT_PROVIDER}' AND s.reopen_of IS NULL AND s.flip_of IS NULL
     ORDER BY s.submitted_at DESC, s.rowid DESC LIMIT 1`,
  ).bind(cardId).first<{ status: string; decided: number }>();
  if (!row) return null;
  if (row.status === "pending" && row.decided) return "approved";
  return row.status;
}

async function withdrawUnmanagedPendingSubmission(
  db: D1Database,
  input: {
    memberId: string;
    source: string;
    row: CardRow | null;
    pendingSub: PendingSubmissionRow | null;
    queuedSeal: QueuedSealRow | null;
    operationId: string;
    access: string;
    now: number;
  },
): Promise<{ withdrawn: boolean; submissionId: string; versionId: string | null }> {
  const { memberId, source, row, pendingSub, queuedSeal, operationId, access, now } = input;
  const writes: D1PreparedStatement[] = [];

  if (pendingSub) {
    writes.push(
      db.prepare(
        `UPDATE review_submissions
         SET status = 'superseded', claimed_by = NULL, claimed_at = NULL, claim_generation = '', decided_at = ?
         WHERE id = ? AND status = 'pending' AND reopen_of IS NULL AND flip_of IS NULL
           AND NOT EXISTS (SELECT 1 FROM work_review_decisions d WHERE d.submission_id = review_submissions.id)`,
      ).bind(now, pendingSub.id),
      auditStmtIfChanged(db, {
        subjectKind: "review_submission",
        subjectId: pendingSub.id,
        actorMemberId: memberId,
        actorKind: "human",
        action: "author_withdraw",
        before: { status: "pending", cardId: Number(pendingSub.card_id) },
        after: {
          status: "superseded",
          cardId: Number(pendingSub.card_id),
          sourceRoleId: source,
          versionId: pendingSub.version_id,
          access,
        },
        operationId,
        now,
      }),
      db.prepare(
        `DELETE FROM review_snapshots
         WHERE submission_id = ? AND EXISTS (SELECT 1 FROM review_submissions WHERE id = ? AND status = 'superseded')`,
      ).bind(pendingSub.id, pendingSub.id),
      db.prepare(
        `UPDATE work_publication_permits SET state = 'cancelled'
         WHERE state = 'prepared'
           AND version_id IN (SELECT version_id FROM hosting_versions WHERE submission_id = ?)
           AND EXISTS (SELECT 1 FROM review_submissions WHERE id = ? AND status = 'superseded')`,
      ).bind(pendingSub.id, pendingSub.id),
      db.prepare(
        `UPDATE cards SET status = 'needs_review'
         WHERE id = ? AND approved_version_id IS NULL AND status = 'pending'
           AND NOT EXISTS (
             SELECT 1 FROM review_submissions
             WHERE card_id = ? AND status = 'pending' AND reopen_of IS NULL AND flip_of IS NULL
           )`,
      ).bind(pendingSub.card_id, pendingSub.card_id),
    );
    if (queuedSeal) {
      writes.push(
        db.prepare(
          `UPDATE hosting_seal_jobs SET state = 'superseded', draft_role_json = '{}', fandom_json = '{}', updated_at = ?
           WHERE provider = '${DEFAULT_PROVIDER}' AND source_role_id = ? AND member_id = ? AND state = 'queued'
             AND EXISTS (SELECT 1 FROM review_submissions WHERE id = ? AND status = 'superseded')`,
        ).bind(now, source, memberId, pendingSub.id),
        db.prepare(
          `UPDATE hosting_versions SET state = 'superseded'
           WHERE version_id = ? AND submission_id IS NULL AND state IN ('preparing', 'cancelling', 'failed')
             AND EXISTS (SELECT 1 FROM review_submissions WHERE id = ? AND status = 'superseded')`,
        ).bind(queuedSeal.version_id, pendingSub.id),
      );
    }
    const results = await db.batch(writes);
    if (!results[0].meta.changes) {
      return { withdrawn: false, submissionId: pendingSub.id, versionId: pendingSub.version_id };
    }
    resetQueueCountsMemo();
    return { withdrawn: true, submissionId: pendingSub.id, versionId: pendingSub.version_id };
  }

  if (!queuedSeal) {
    return { withdrawn: false, submissionId: "", versionId: null };
  }

  const sealSubmissionId = `seal:${queuedSeal.version_id}`;
  writes.push(
    db.prepare(
      `UPDATE hosting_seal_jobs SET state = 'superseded', draft_role_json = '{}', fandom_json = '{}', updated_at = ?
       WHERE version_id = ? AND member_id = ? AND state = 'queued'`,
    ).bind(now, queuedSeal.version_id, memberId),
    auditStmtIfChanged(db, {
      subjectKind: "review_submission",
      subjectId: sealSubmissionId,
      actorMemberId: memberId,
      actorKind: "human",
      action: "author_withdraw",
      before: { status: "pending", ...(row ? { cardId: Number(row.id) } : {}) },
      after: {
        status: "superseded",
        ...(row ? { cardId: Number(row.id) } : {}),
        sourceRoleId: source,
        versionId: queuedSeal.version_id,
        access,
      },
      operationId,
      now,
    }),
    db.prepare(
      `UPDATE hosting_versions SET state = 'superseded'
       WHERE version_id = ? AND submission_id IS NULL AND state IN ('preparing', 'cancelling', 'failed')
         AND EXISTS (SELECT 1 FROM hosting_seal_jobs WHERE version_id = ? AND state = 'superseded')`,
    ).bind(queuedSeal.version_id, queuedSeal.version_id),
  );
  if (row) {
    writes.push(
      db.prepare(
        `UPDATE cards SET status = 'needs_review'
         WHERE id = ? AND approved_version_id IS NULL AND status = 'pending'
           AND EXISTS (SELECT 1 FROM hosting_seal_jobs WHERE version_id = ? AND state = 'superseded')`,
      ).bind(row.id, queuedSeal.version_id),
    );
  }
  const results = await db.batch(writes);
  if (!results[0].meta.changes) {
    return { withdrawn: false, submissionId: sealSubmissionId, versionId: queuedSeal.version_id };
  }
  resetQueueCountsMemo();
  return { withdrawn: true, submissionId: sealSubmissionId, versionId: queuedSeal.version_id };
}

function parseOperationId(raw: unknown): { operationId: string; explicit: boolean } {
  if (raw === undefined || raw === null) return { operationId: crypto.randomUUID(), explicit: false };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "invalid_arguments");
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((k) => k !== "operationId")) throw new HttpError(400, "invalid_arguments");
  if (body.operationId === undefined || body.operationId === "") return { operationId: crypto.randomUUID(), explicit: false };
  if (typeof body.operationId !== "string" || !UUID_PATTERN.test(body.operationId)) {
    throw new HttpError(400, "invalid_arguments");
  }
  return { operationId: body.operationId, explicit: true };
}

export const reviewWithdrawRoutes = new Hono<{
  Bindings: Env;
  Variables: { ev: Pending; summaryFailure?: "d1_overloaded" | "d1_timeout" | "d1_reset" | "d1_connection" | "other" };
}>();

reviewWithdrawRoutes.post("/v1/me/cards/:id/submissions/withdraw", bodyLimit({ maxSize: 2048 }), async (c) => {
  c.header("Cache-Control", "private, no-store");
  try {
    const member = await requireMember(c);
    if (member.provider !== DEFAULT_PROVIDER) throw new HttpError(404, "card_not_found");
    await assertNormalMember(c.env.DB, member.id);

    const rawText = await c.req.text();
    let parsedBody: unknown = undefined;
    if (rawText.trim() !== "") {
      try {
        parsedBody = JSON.parse(rawText);
      } catch {
        throw new HttpError(400, "invalid_arguments");
      }
    }
    const { operationId, explicit } = parseOperationId(parsedBody);

    const { source, row } = await ownerCardSource(c.env, c.req.param("id"));
    await assertReviewerCardVisible(c.env.DB, DEFAULT_PROVIDER, source);
    if (row && row.author_num_id !== Number(member.externalId)) {
      throw new HttpError(403, "not_the_author");
    }
    const token = c.req.header("Authorization")!.replace(/^Bearer\s+/i, "");
    const ownerView = await workPolicyGateway.owner(c.env, DEFAULT_PROVIDER, source, token, true);

    const managed = await managedWork(c.env.DB, DEFAULT_PROVIDER, source);
    if (!managed && ownerView.managed) {
      throw new HttpError(503, "visibility_provider_unavailable");
    }

    // Check explicit operationId before pending lookup so lost-reply retries replay cleanly
    // and cross-card / cross-action reuse fails with 409 instead of a DB unique constraint 500.
    const existingManagedOp = explicit ? await findManagedCancelOperation(c.env, member.id, operationId) : null;
    if (existingManagedOp) {
      const parsedIntent = JSON.parse(existingManagedOp.intent) as { action?: string };
      if (existingManagedOp.source_role_id !== source || parsedIntent.action !== "cancel_review") {
        throw new HttpError(409, "visibility_operation_conflict");
      }
    }

    const existingAudit = explicit ? await readWithdrawAuditByOperation(c.env.DB, member.id, operationId) : null;
    if (existingAudit) {
      const after = parseAuditAfter(existingAudit.after_json);
      const matchesCard =
        existingAudit.subject_kind === "review_submission"
        && existingAudit.action === "author_withdraw"
        && (after.sourceRoleId === source || (row && after.cardId === Number(row.id)));
      if (!matchesCard) {
        throw new HttpError(409, "visibility_operation_conflict");
      }
      if (!existingManagedOp || existingManagedOp.state === "complete") {
        const cardAfter = await getCard(c.env.DB, source, DEFAULT_PROVIDER);
        const access = after.access ?? effectiveOwnerAccess(ownerView, cardAfter);
        await bumpOp(c.env.DB, "review_withdraw", "withdraw", "success");
        return c.json({
          withdrawn: true,
          cardId: cardAfter ? String(cardAfter.id) : (row ? String(row.id) : null),
          submissionId: existingAudit.subject_id,
          versionId: after.versionId ?? null,
          previousStatus: "pending",
          status: "superseded",
          publicVersionId: publicVersionOf(cardAfter, access),
          access,
        });
      }
    }

    const { pendingSub, queuedSeal } = await readPendingTarget(c.env.DB, row ? String(row.id) : null, source, member.id);
    if (!pendingSub && !queuedSeal && !existingManagedOp) {
      const latestStatus = await latestAuthorSubmissionStatus(c.env.DB, row ? String(row.id) : null);
      await bumpOp(c.env.DB, "review_withdraw", "withdraw", "no_pending");
      return c.json({ error: "no_pending_submission", latestStatus }, 409);
    }

    if (managed) {
      let result: Awaited<ReturnType<typeof cancelManagedPendingSubmission>>;
      try {
        result = await cancelManagedPendingSubmission(c.env, { member, source, token, row, operationId });
      } catch (err) {
        if (err instanceof HttpError && err.message === "no_pending_submission") {
          const latestStatus = await latestAuthorSubmissionStatus(c.env.DB, row ? String(row.id) : null);
          await bumpOp(c.env.DB, "review_withdraw", "withdraw", "no_pending");
          return c.json({ error: "no_pending_submission", latestStatus }, 409);
        }
        throw err;
      }
      if (result.state === "pending") {
        await bumpOp(c.env.DB, "review_withdraw", "withdraw", "pending");
        return c.json({ withdrawn: false, operation: { operationId: result.operationId, state: "pending" } }, 202);
      }
      if (result.state === "conflict") {
        const afterCheck = await readPendingTarget(c.env.DB, row ? String(row.id) : null, source, member.id);
        if (!afterCheck.pendingSub && !afterCheck.queuedSeal) {
          const latestStatus = await latestAuthorSubmissionStatus(c.env.DB, row ? String(row.id) : null);
          await bumpOp(c.env.DB, "review_withdraw", "withdraw", "no_pending");
          return c.json({ error: "no_pending_submission", latestStatus }, 409);
        }
        throw new HttpError(409, "visibility_operation_conflict");
      }
      const [cardAfter, recordedAudit] = await Promise.all([
        getCard(c.env.DB, source, DEFAULT_PROVIDER),
        readWithdrawAuditByOperation(c.env.DB, member.id, result.operationId),
      ]);
      const recordedAfter = recordedAudit ? parseAuditAfter(recordedAudit.after_json) : {};
      const submissionId = recordedAudit?.subject_id ?? pendingSub?.id ?? (queuedSeal ? `seal:${queuedSeal.version_id}` : "");
      const versionId = recordedAfter.versionId ?? pendingSub?.version_id ?? queuedSeal?.version_id ?? null;
      const access = result.access ?? ownerView.access;
      const publicVersionId = publicVersionOf(cardAfter, access, result.effectiveAccess);
      await bumpOp(c.env.DB, "review_withdraw", "withdraw", "success");
      note(c, { event: "review_withdraw", detail: "managed" });
      return c.json({
        withdrawn: true,
        cardId: cardAfter ? String(cardAfter.id) : (row ? String(row.id) : null),
        submissionId,
        versionId,
        previousStatus: "pending",
        status: "superseded",
        publicVersionId,
        access,
      });
    }

    const now = Date.now();
    const initialAccess = effectiveOwnerAccess(ownerView, row);
    const outcome = await withdrawUnmanagedPendingSubmission(c.env.DB, {
      memberId: member.id,
      source,
      row,
      pendingSub,
      queuedSeal,
      operationId,
      access: initialAccess,
      now,
    });
    if (!outcome.withdrawn) {
      const latestStatus = await latestAuthorSubmissionStatus(c.env.DB, row ? String(row.id) : null);
      await bumpOp(c.env.DB, "review_withdraw", "withdraw", "no_pending");
      return c.json({ error: "no_pending_submission", latestStatus }, 409);
    }

    const cardAfter = await getCard(c.env.DB, source, DEFAULT_PROVIDER);
    const access = effectiveOwnerAccess(ownerView, cardAfter);
    const publicVersionId = publicVersionOf(cardAfter, access);
    await bumpOp(c.env.DB, "review_withdraw", "withdraw", "success");
    note(c, { event: "review_withdraw", detail: "unmanaged" });
    return c.json({
      withdrawn: true,
      cardId: cardAfter ? String(cardAfter.id) : (row ? String(row.id) : null),
      submissionId: outcome.submissionId,
      versionId: outcome.versionId,
      previousStatus: "pending",
      status: "superseded",
      publicVersionId,
      access,
    });
  } catch (error) {
    const d1Failure = d1ReadFailure(error);
    if (d1Failure !== "d1_other") {
      c.set("summaryFailure", d1Failure);
      note(c, { outcome: "unavailable", detail: `review_withdraw_${d1Failure}` });
      await bumpOp(c.env.DB, "review_withdraw", "withdraw", "error");
      return c.json({ error: "temporarily_unavailable" }, 503, { "Cache-Control": "private, no-store", "Retry-After": "2" });
    }
    if (error instanceof HttpError && error.status === 503) c.header("Retry-After", "2");
    await bumpOp(
      c.env.DB,
      "review_withdraw",
      "withdraw",
      error instanceof HttpError && [401, 403, 404].includes(error.status) ? "denied" : "error",
    );
    throw error;
  }
});
