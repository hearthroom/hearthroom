import { auditStmt } from "./audit";
import { hostingKey } from "./hosting";
import { bumpOp } from "./ops-metrics";
import { DEFAULT_PROVIDER, openApiBaseOf } from "./providers";
import { resetQueueCountsMemo } from "./review";
import { HttpError, type Env } from "./types";
import { invalidateReviewStatements, privateProjectionStatements } from "./work-sharing-moderation";

type Action = "make_private" | "delete" | "restore";
export type Target = {
  provider: typeof DEFAULT_PROVIDER;
  source_role_id: string;
  card_id: number;
  work_id: string;
  expected_epoch: number;
  hosted_revision_id: string | null;
};
type Operation = Target & {
  operation_id: string;
  proposal_id: string | null;
  actor_member_id: string;
  action: Action;
  command: string;
  state: string;
  error_code: string | null;
  intent_hash: string;
};
type Command = {
  operationId: string;
  removalId?: string;
  action: "moderator_private" | "hide" | "restore";
  workId?: string;
  expectedEpoch?: number;
  versionRoleId?: string;
};
type Receipt = {
  operationId: string;
  sourceRoleId: string;
  workId: string;
  epoch: number;
  state: string;
  access: string;
  restriction: "none" | "delisted" | "suspended";
  requiresReview: boolean;
  reviewEpochFloor: number;
  hiddenAt: number;
  expiresAt: number;
  removalId: string;
};
export function conflict(): never {
  throw new HttpError(409, "moderation_conflict");
}
export function uuid(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ||
    value === "00000000-0000-0000-0000-000000000000"
  )
    throw new HttpError(400, "invalid_arguments");
  return value.toLowerCase();
}
async function digest(data: unknown) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(data)));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
// Scope client keys to the reviewer. Never let a caller choose another removal's issuer key.
export async function operation(actor: string, id: string, intent: unknown) {
  const hash = await digest(["moderation-v2", actor, id]);
  return {
    key: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`,
    hash: await digest(intent),
    actor,
    id,
  };
}
type Key = Awaited<ReturnType<typeof operation>>;
export async function replay(db: D1Database, key: Key) {
  const op = await db
    .prepare("SELECT * FROM moderation_operations WHERE operation_id=?")
    .bind(key.key)
    .first<Operation>();
  if (op && (op.actor_member_id !== key.actor || op.intent_hash !== key.hash)) conflict();
  return op;
}
// Abort the entire batch on a lost compare-and-swap, including the audit and the outbox.
// abs(INT64_MIN) is a SQLite error, evaluated only on the failing branch of CASE.
export function exactlyOne(db: D1Database) {
  return db.prepare("SELECT CASE WHEN changes()<>1 THEN abs(-9223372036854775808) ELSE 1 END");
}
export async function submit(db: D1Database, statements: D1PreparedStatement[], key: Key) {
  try {
    await db.batch(statements);
  } catch (error) {
    if (!/integer overflow|UNIQUE constraint|moderation_conflict/i.test(String(error))) throw error;
    if (!(await replay(db, key))) conflict();
  }
}
export function journal(
  db: D1Database,
  t: Target,
  key: Key,
  proposal: string | null,
  action: string,
  now: number,
  command?: Command,
) {
  return [
    db
      .prepare(
        `INSERT INTO moderation_operations(operation_id,provider,source_role_id,card_id,action,state,intent_hash,
      proposal_id,actor_member_id,work_id,expected_epoch,command,created_at,updated_at,retry_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .bind(
        key.key,
        t.provider,
        t.source_role_id,
        t.card_id,
        action,
        command ? "applying" : "complete",
        key.hash,
        proposal,
        key.actor,
        t.work_id,
        t.expected_epoch,
        command ? JSON.stringify(command) : null,
        now,
        now,
        now + 30000,
      ),
    auditStmt(db, {
      subjectKind: "card_state",
      subjectId: String(t.card_id),
      actorMemberId: key.actor,
      actorKind: "human",
      action: "moderation_" + action,
      operationId: "moderation:" + key.key,
      now,
    }),
  ];
}
export function reserve(
  db: D1Database,
  t: Target,
  key: Key,
  proposal: string | null,
  action: Action,
  now: number,
  removalId?: string,
) {
  const command: Command =
    action === "restore"
      ? { action: "restore", removalId, operationId: key.key, workId: t.work_id }
      : {
          action: action === "delete" ? "hide" : "moderator_private",
          operationId: key.key,
          workId: t.work_id,
          expectedEpoch: t.expected_epoch,
          versionRoleId: t.hosted_revision_id!,
          ...(action === "delete" ? { removalId: key.key } : {}),
        };
  return [
    ...journal(db, t, key, proposal, action, now, command),
    db
      .prepare(
        `UPDATE managed_work_access SET sync_state='changing',sync_operation_id=?
      WHERE work_id=? AND provider=? AND source_role_id=? AND epoch=? AND sync_state='complete'
        AND moderation_revision=confirmed_moderation_revision AND restriction='none'
        AND NOT EXISTS(SELECT 1 FROM permanent_card_removals WHERE provider=? AND source_role_id=? AND removed=1)`,
      )
      .bind(key.key, t.work_id, t.provider, t.source_role_id, t.expected_epoch, t.provider, t.source_role_id),
    exactlyOne(db),
    db.prepare("UPDATE moderation_clock SET revision=revision+1 WHERE id=1"),
    db
      .prepare(
        "UPDATE cards SET provider_public_epoch=provider_public_epoch+1 WHERE id=? AND provider=? AND source_role_id=?",
      )
      .bind(t.card_id, t.provider, t.source_role_id),
    exactlyOne(db),
    ...(action === "delete"
      ? [
          db
            .prepare(
              `INSERT INTO reviewer_card_deletions
      (removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at,proposal_id,author_note)
      SELECT ?,c.id,c.provider,c.source_role_id,?,p.reason,c.public_blocked,'hiding',?,p.id,p.author_note
      FROM moderation_proposals p JOIN cards c ON c.id=p.card_id WHERE p.id=? AND p.status='applying'`,
            )
            .bind(key.key, key.actor, now, proposal),
          exactlyOne(db),
        ]
      : []),
  ];
}

async function dispatch(env: Env, op: Operation, cmd: Command) {
  const key = hostingKey(env, op.provider);
  if (!key || cmd.operationId !== op.operation_id) throw new HttpError(503, "visibility_sync_pending");
  const suffix = op.action === "make_private" ? "" : "/reviewer-deletion";
  const res = await fetch(
    openApiBaseOf(env, op.provider) + "/open/v1/hosting/work-access/" + encodeURIComponent(op.source_role_id) + suffix,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Hosting-Key": key },
      body: op.command,
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (res.status === 410 && op.action === "restore") return "reviewer_card_deletion_expired";
  const r = await res.json<Receipt & { error?: string }>().catch(() => null);
  if (res.status === 409 && (r?.error === "card_reward_public_locked" || r?.error === "work_access_conflict"))
    return r.error;
  if (
    !res.ok ||
    !r ||
    r.sourceRoleId !== op.source_role_id ||
    r.operationId !== op.operation_id ||
    r.workId !== op.work_id ||
    !Number.isSafeInteger(r.epoch) ||
    r.epoch <= op.expected_epoch ||
    r.state !== ({ make_private: "complete", delete: "hidden", restore: "restored" } as const)[op.action] ||
    (op.action !== "make_private" &&
      (r.removalId !== cmd.removalId ||
        !Number.isSafeInteger(r.hiddenAt) ||
        r.hiddenAt <= 0 ||
        r.expiresAt !== r.hiddenAt + 30 * 86400000)) ||
    (op.action !== "delete" &&
      (r.access !== "private" ||
        r.requiresReview !== true ||
        !["none", "delisted"].includes(r.restriction) ||
        r.reviewEpochFloor !== r.epoch))
  )
    throw new HttpError(503, "visibility_sync_pending");
  return r;
}
function release(db: D1Database, op: Operation, epoch: number) {
  return [
    db
      .prepare(
        `UPDATE managed_work_access SET epoch=?,sync_state='complete',sync_operation_id=NULL
    WHERE work_id=? AND provider=? AND source_role_id=? AND sync_state='changing' AND sync_operation_id=? AND epoch=?`,
      )
      .bind(epoch, op.work_id, op.provider, op.source_role_id, op.operation_id, op.expected_epoch),
    exactlyOne(db),
  ];
}
function finishRemoval(db: D1Database, op: Operation, cmd: Command, result: Receipt | string, now: number) {
  if (op.action === "make_private") return [];
  if (op.action === "restore") {
    const ok = typeof result !== "string";
    return [
      db
        .prepare(
          `UPDATE reviewer_card_deletions SET state=?,updated_at=?,
      transition_id=CASE WHEN ? THEN transition_id END,restore_reviewer_id=CASE WHEN ? THEN restore_reviewer_id END
      WHERE removal_id=? AND card_id=? AND state='restoring' AND transition_id=? AND (? IS NULL OR (hidden_at=? AND expires_at=?))`,
        )
        .bind(
          ok ? "restored" : "hidden",
          now,
          +ok,
          +ok,
          cmd.removalId,
          op.card_id,
          op.operation_id,
          ok ? result.hiddenAt : null,
          ok ? result.hiddenAt : null,
          ok ? result.expiresAt : null,
        ),
      exactlyOne(db),
    ];
  }
  if (typeof result !== "string")
    return [
      db
        .prepare(
          `UPDATE reviewer_card_deletions SET state='hidden',hidden_at=?,expires_at=?,updated_at=?
    WHERE removal_id=? AND proposal_id=? AND state='hiding' AND hidden_at IS NULL`,
        )
        .bind(result.hiddenAt, result.expiresAt, now, op.operation_id, op.proposal_id),
      exactlyOne(db),
    ];
  return [
    db
      .prepare(
        `DELETE FROM reviewer_card_deletions WHERE removal_id=? AND proposal_id=? AND state='hiding'
      AND hidden_at IS NULL AND card_id=? AND previous_blocked=0`,
      )
      .bind(op.operation_id, op.proposal_id, op.card_id),
    exactlyOne(db),
    db
      .prepare(
        `UPDATE cards SET public_blocked=CASE WHEN EXISTS(SELECT 1 FROM permanent_card_removals r
      WHERE r.provider=cards.provider AND r.source_role_id=cards.source_role_id AND r.removed=1)
      OR EXISTS(SELECT 1 FROM moderation_state m WHERE m.provider=cards.provider AND m.source_role_id=cards.source_role_id
        AND m.public_blocked=1) THEN 1 ELSE 0 END,provider_public_epoch=provider_public_epoch+1 WHERE id=?`,
      )
      .bind(op.card_id),
  ];
}

async function finalize(db: D1Database, op: Operation, cmd: Command, result: Receipt | string) {
  const now = Date.now(),
    ok = typeof result !== "string";
  const proposal = op.proposal_id
    ? await db
        .prepare("SELECT author_note FROM moderation_proposals WHERE id=?")
        .bind(op.proposal_id)
        .first<{ author_note: string }>()
    : null;
  const note = op.action === "restore" ? "" : (proposal?.author_note ?? "");
  const action = op.action === "restore" ? "restored_private" : op.action === "delete" ? "deleted" : "made_private";
  const source = { provider: op.provider, sourceRoleId: op.source_role_id, now };
  const statements = [
    db
      .prepare(
        `UPDATE moderation_operations SET state=?,receipt=?,error_code=?,updated_at=? WHERE operation_id=? AND state='applying'
      AND EXISTS(SELECT 1 FROM managed_work_access m WHERE m.work_id=moderation_operations.work_id
        AND m.sync_operation_id=moderation_operations.operation_id AND m.sync_state='changing' AND m.epoch=moderation_operations.expected_epoch)`,
      )
      .bind(ok ? "complete" : "failed", ok ? JSON.stringify(result) : null, ok ? null : result, now, op.operation_id),
    exactlyOne(db),
    ...(op.proposal_id
      ? [
          db
            .prepare(
              `UPDATE moderation_proposals SET status=?,failure_code=?
      WHERE id=? AND status='applying' AND card_id=? AND provider=? AND source_role_id=?`,
            )
            .bind(
              ok ? "applied" : "failed",
              ok ? null : result,
              op.proposal_id,
              op.card_id,
              op.provider,
              op.source_role_id,
            ),
          exactlyOne(db),
        ]
      : []),
    ...(ok && op.action !== "delete"
      ? privateProjectionStatements(db, {
          ...source,
          workId: op.work_id,
          operationId: op.operation_id,
          expectedEpoch: op.expected_epoch,
          epoch: result.epoch,
          restriction: result.restriction,
          authorNote: note,
          restored: op.action === "restore",
        })
      : [
          ...(ok ? invalidateReviewStatements(db, source) : []),
          ...release(db, op, ok ? result.epoch : op.expected_epoch),
        ]),
    ...finishRemoval(db, op, cmd, result, now),
    db.prepare("UPDATE moderation_clock SET revision=revision+1 WHERE id=1"),
    ...(ok
      ? [
          db
            .prepare(
              `INSERT INTO card_moderation_receipts(event_key,card_id,action,reason,created_at)
      VALUES(?,?,?,?,?)`,
            )
            .bind(
              (action === "deleted" ? "reviewer-card-deletion:" : "moderation-v2:") + op.operation_id,
              op.card_id,
              action,
              note,
              now,
            ),
        ]
      : []),
    db
      .prepare(
        `INSERT INTO ops_metrics(metric,operation,outcome,value) VALUES('moderation_proposal',?,?,1)
      ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1`,
      )
      .bind(op.action, ok ? "applied" : "failed"),
  ];
  await db.batch(statements);
  resetQueueCountsMemo();
}

export async function executeOperation(env: Env, key: string) {
  const db = env.DB;
  const op = await db
    .prepare("SELECT * FROM moderation_operations WHERE operation_id=? AND state='applying'")
    .bind(key)
    .first<Operation>();
  if (!op) return;
  try {
    const cmd = JSON.parse(op.command) as Command;
    await finalize(db, op, cmd, await dispatch(env, op, cmd));
  } catch {
    // A lost response or a failed local commit is not proof that the issuer refused.
    const pending = await db
      .prepare(
        `UPDATE moderation_operations SET attempts=attempts+1,retry_at=?,updated_at=?
      WHERE operation_id=? AND state='applying'`,
      )
      .bind(Date.now() + 60000, Date.now(), key)
      .run();
    if (pending.meta.changes) await bumpOp(db, "moderation_proposal", op.action, "retry");
  }
}

export async function reconcileModerationProposals(env: Env, now: number) {
  const due = await env.DB.prepare(
    `SELECT operation_id FROM moderation_operations
    WHERE state='applying' AND retry_at<=? ORDER BY retry_at LIMIT 4`,
  )
    .bind(now)
    .all<{ operation_id: string }>();
  await Promise.all(due.results.map((row) => executeOperation(env, row.operation_id)));
}
