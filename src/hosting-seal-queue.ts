import { getCard } from './cards';
import { type ResolvedFandom } from './fandom';
import { finalizeSealedSubmission, hostGateway, type PublicationConsent } from './hosting';
import { bumpOp } from './ops-metrics';
import { type ProviderId } from './providers';
import { computeDiffSummary } from './review-diff-store';
import { readSealedBundleForReview } from './review-snapshot';
import { type Env, HttpError } from './types';
import { projectRole, type UpstreamRole } from './upstream';
import { managedWork } from './work-policy';
import { type RatingResult } from '../shared/content-rating';

export const SEAL_JOB_LEASE_MS = 180_000;
export const SEAL_JOB_BASE_RETRY_MS = 60_000;
export const SEAL_JOB_MAX_RETRY_MS = 15 * 60_000;
export const SEAL_JOB_ALERT_AFTER_ATTEMPTS = 3;
export const SEAL_JOB_MAX_ATTEMPTS = 12;
export const SEAL_JOB_BATCH_LIMIT = 5;

const DISCORD_WEBHOOK_PATTERN = /^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w-]+$/;

interface SealJobRow {
  version_id: string;
  work_id: string;
  member_id: string;
  provider: ProviderId;
  source_role_id: string;
  account_num_id: number;
  expected_epoch: number;
  fandom_json: string;
  rating_json: string;
  pack_id: string | null;
  device_hash: string | null;
  draft_role_json: string;
  state: 'queued' | 'done' | 'superseded' | 'failed';
  attempts: number;
  next_attempt_at: number;
  last_error: string | null;
  alerted_at: number | null;
  created_at: number;
  updated_at: number;
}

export type SealJobOutcome = 'done' | 'retry' | 'superseded' | 'failed' | 'skipped';

export function sealRetryDelayMs(attempts: number): number {
  const shift = Math.min(Math.max(attempts - 1, 0), 4);
  return Math.min(SEAL_JOB_MAX_RETRY_MS, SEAL_JOB_BASE_RETRY_MS * (2 ** shift));
}

function errorCodeOf(error: unknown): string {
  if (error instanceof HttpError) return `${error.status}:${error.message}`.slice(0, 120);
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'timeout';
  if (error instanceof Error && /weekly_quota_exceeded|registration_pack_unavailable/.test(error.message)) {
    return '403:weekly_quota_exceeded';
  }
  if (error instanceof Error && error.message.includes('NOT NULL constraint failed: review_submissions.card_id')) {
    return '403:rating_downgrade_blocked';
  }
  return (error instanceof Error ? error.name : 'unknown_error').slice(0, 120);
}

function isConflictSealError(error: unknown): boolean {
  if (error instanceof HttpError) {
    if (error.status === 404 && error.message === 'role_not_found') return true;
    if (error.status === 409 && error.message !== 'hosting_requires_uploaded_media' && error.message !== 'private settings unavailable') {
      return true;
    }
  }
  const msg = String(error);
  return msg.includes('CHECK constraint failed: update_credits') || msg.includes('submission_pending') || msg.includes('reviewer_card_deletion_restricted');
}

function isPermanentSealError(error: unknown): boolean {
  if (error instanceof HttpError) {
    if (error.status === 400 || error.status === 403 || error.status === 422) return true;
    if (error.status === 404 && error.message !== 'role_not_found') return true;
    if (error.status === 409 && (error.message === 'hosting_requires_uploaded_media' || error.message === 'private settings unavailable')) return true;
  }
  const msg = String(error);
  return /weekly_quota_exceeded|registration_pack_unavailable/.test(msg)
    || msg.includes('NOT NULL constraint failed: review_submissions.card_id');
}

/**
 * 背景封存連續失敗或最終失敗時，以內部 webhook 通知工作室排查；只附卡號、版本與錯誤代碼，不含卡片原文。
 */
export async function deliverSealFailureAlert(
  env: Env,
  info: { versionId: string; cardId: string | null; attempts: number; terminal: boolean; errorCode: string },
  now: number,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<boolean> {
  const webhook = env.SEAL_FAILURE_DISCORD_WEBHOOK;
  if (!webhook) {
    await bumpOp(env.DB, 'hosting_seal_queue', 'alert', 'skipped');
    return false;
  }
  if (!DISCORD_WEBHOOK_PATTERN.test(webhook)) {
    console.warn('Invalid seal failure Discord webhook configuration');
    await bumpOp(env.DB, 'hosting_seal_queue', 'alert', 'error');
    return false;
  }
  const statusLabel = info.terminal ? '已達上限停止重試' : '持續重試中';
  const content = [
    '背景封存異常通知',
    `卡片：${info.cardId ?? '尚未建號'}｜版本：${info.versionId}`,
    `嘗試次數：${info.attempts}｜狀態：${statusLabel}｜錯誤：${info.errorCode}`,
  ].join('\n');
  let threwClass: string | null = null;
  const response = await send(webhook, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(8_000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
  }).catch((error) => {
    threwClass = error instanceof Error && /^[A-Za-z0-9_.-]{1,64}$/.test(error.name?.trim() ?? '') ? error.name.trim() : (error instanceof Error ? 'Error' : typeof error);
    return null;
  });
  if (response?.ok) {
    await env.DB.prepare('UPDATE hosting_seal_jobs SET alerted_at=?, updated_at=? WHERE version_id=? AND alerted_at IS NULL')
      .bind(now, now, info.versionId).run();
    await bumpOp(env.DB, 'hosting_seal_queue', 'alert', 'sent');
    return true;
  }
  console.warn(`[hosting-seal-queue] webhook delivery failed: ${threwClass ?? `http_${response?.status ?? 'unknown'}`}`);
  await bumpOp(env.DB, 'hosting_seal_queue', 'alert', 'error');
  return false;
}

/**
 * 處理單筆排隊中的背景封存任務：
 * 1. 先原子搶租約（180 秒），避免 waitUntil 與每分鐘 cron 同時處理同一版；
 * 2. 呼叫 Harbor issuer-only seal-managed（帶 expectedEpoch 防舊版覆蓋）；
 * 3. 用 X-Hosting-Key 讀回封存版並原子建立唯一的 review_submissions(pending) 與 review_snapshots；
 * 4. 遇 epoch 衝突標為 superseded（不告警）；遇暫時性錯誤退避重試，第 3 次起發一次內部告警。
 */
export async function processSealJob(
  env: Env,
  versionId: string,
  now = Date.now(),
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<SealJobOutcome> {
  const db = env.DB;
  const leaseUntil = now + SEAL_JOB_LEASE_MS;
  const claimed = await db.prepare(
    `UPDATE hosting_seal_jobs
     SET attempts = attempts + 1, next_attempt_at = ?, updated_at = ?
     WHERE version_id = ? AND state = 'queued' AND next_attempt_at <= ?`,
  ).bind(leaseUntil, now, versionId, now).run();
  if (!claimed.meta.changes) return 'skipped';

  const job = await db.prepare('SELECT * FROM hosting_seal_jobs WHERE version_id=?').bind(versionId).first<SealJobRow>();
  if (!job || job.state !== 'queued') return 'skipped';

  const version = await db.prepare('SELECT state, submission_id, visibility_consent, card_id FROM hosting_versions WHERE version_id=?')
    .bind(versionId).first<{ state: string; submission_id: string | null; visibility_consent: string | null; card_id: string | null }>();

  if (version?.submission_id) {
    await db.prepare("UPDATE hosting_seal_jobs SET state='done', last_error=NULL, draft_role_json='{}', fandom_json='{}', updated_at=? WHERE version_id=? AND state='queued' AND attempts=?")
      .bind(now, versionId, job.attempts).run();
    return 'done';
  }
  if (!version || version.state === 'cancelling' || version.state === 'superseded') {
    const res = await db.prepare("UPDATE hosting_seal_jobs SET state='superseded', draft_role_json='{}', fandom_json='{}', updated_at=? WHERE version_id=? AND state='queued' AND attempts=?")
      .bind(now, versionId, job.attempts).run();
    if (res.meta.changes) await bumpOp(db, 'hosting_seal_queue', 'process', 'superseded');
    return 'superseded';
  }

  try {
    const receipt = await hostGateway.sealManaged(
      env,
      job.source_role_id,
      job.work_id,
      job.version_id,
      job.expected_epoch,
      job.provider,
    );
    const { rawDetail, settings } = await readSealedBundleForReview(env, receipt.hostedRevisionId, job.provider);
    const { gameProjection, ...sealed } = projectRole(rawDetail, true);
    if (sealed.authorNumId !== job.account_num_id || sealed.roleId !== receipt.hostedRevisionId) {
      throw new HttpError(502, 'hosting_receipt_invalid');
    }
    const rating = JSON.parse(job.rating_json) as RatingResult;
    const fandom = JSON.parse(job.fandom_json) as ResolvedFandom;
    // 定時送審沒有在作者端暫存草稿，指紋以這次實際封存的內容為準。
    const draftRole = job.draft_role_json === '{}' ? { ...sealed, roleId: job.source_role_id, gameProjection } : JSON.parse(job.draft_role_json) as UpstreamRole;
    const consent = version.visibility_consent ? JSON.parse(version.visibility_consent) as PublicationConsent : null;
    const existing = await getCard(db, job.source_role_id, job.provider);

    const finalized = await finalizeSealedSubmission({
      env,
      provider: job.provider,
      memberId: job.member_id,
      account: job.account_num_id,
      sourceRoleId: job.source_role_id,
      workId: job.work_id,
      versionId: job.version_id,
      receipt,
      sealed,
      gameProjection,
      settings,
      draftRole,
      rating,
      answers: JSON.stringify(rating.answers),
      fandom,
      consent,
      existing,
      packId: job.pack_id,
      deviceHash: job.device_hash,
      now,
      markJobDone: true,
    });

    await computeDiffSummary(env, finalized.submissionId).catch(() => undefined);
    await bumpOp(db, 'hosting_seal_queue', 'process', 'success');
    return 'done';
  } catch (error) {
    const finishedAt = Math.max(now, Date.now());
    const latest = await db.prepare('SELECT state, submission_id, card_id FROM hosting_versions WHERE version_id=?')
      .bind(versionId).first<{ state: string; submission_id: string | null; card_id: string | null }>();
    if (latest?.submission_id) {
      await db.prepare("UPDATE hosting_seal_jobs SET state='done', last_error=NULL, draft_role_json='{}', fandom_json='{}', updated_at=? WHERE version_id=? AND state='queued'")
        .bind(finishedAt, versionId).run();
      return 'done';
    }
    if (!latest || latest.state === 'cancelling' || latest.state === 'superseded') {
      const res = await db.prepare("UPDATE hosting_seal_jobs SET state='superseded', draft_role_json='{}', fandom_json='{}', updated_at=? WHERE version_id=? AND state='queued' AND attempts=?")
        .bind(finishedAt, versionId, job.attempts).run();
      if (res.meta.changes) await bumpOp(db, 'hosting_seal_queue', 'process', 'superseded');
      return 'superseded';
    }

    if (isConflictSealError(error)) {
      const managed = await managedWork(db, job.provider, job.source_role_id);
      const temporaryFence = error instanceof HttpError
        && error.message === 'visibility_operation_conflict'
        && managed?.sync_state === 'changing';
      if (!temporaryFence) {
        const cardId = latest.card_id ?? version.card_id;
        const batchRes = await db.batch([
          db.prepare("UPDATE hosting_seal_jobs SET state='superseded', draft_role_json='{}', fandom_json='{}', updated_at=? WHERE version_id=? AND state='queued' AND attempts=?")
            .bind(finishedAt, versionId, job.attempts),
          db.prepare("UPDATE hosting_versions SET state='superseded' WHERE version_id=? AND submission_id IS NULL AND EXISTS(SELECT 1 FROM hosting_seal_jobs WHERE version_id=? AND state='superseded')")
            .bind(versionId, versionId),
          ...(cardId
            ? [db.prepare("UPDATE cards SET status='needs_review' WHERE id=? AND approved_version_id IS NULL AND status='pending' AND EXISTS(SELECT 1 FROM hosting_seal_jobs WHERE version_id=? AND state='superseded')").bind(cardId, versionId)]
            : []),
        ]);
        if (batchRes[0].meta.changes) await bumpOp(db, 'hosting_seal_queue', 'process', 'superseded');
        return 'superseded';
      }
    }

    const code = errorCodeOf(error);
    const cardId = latest.card_id ?? version.card_id;
    if (isPermanentSealError(error) || job.attempts >= SEAL_JOB_MAX_ATTEMPTS) {
      const batchRes = await db.batch([
        db.prepare("UPDATE hosting_seal_jobs SET state='failed', last_error=?, draft_role_json='{}', fandom_json='{}', updated_at=? WHERE version_id=? AND state='queued' AND attempts=?")
          .bind(code, finishedAt, versionId, job.attempts),
        db.prepare("UPDATE hosting_versions SET state='failed' WHERE version_id=? AND submission_id IS NULL AND EXISTS(SELECT 1 FROM hosting_seal_jobs WHERE version_id=? AND state='failed')")
          .bind(versionId, versionId),
        ...(cardId
          ? [db.prepare("UPDATE cards SET status='needs_review' WHERE id=? AND approved_version_id IS NULL AND status='pending' AND EXISTS(SELECT 1 FROM hosting_seal_jobs WHERE version_id=? AND state='failed')").bind(cardId, versionId)]
          : []),
      ]);
      if (batchRes[0].meta.changes) {
        await bumpOp(db, 'hosting_seal_queue', 'process', 'failed');
        if (!job.alerted_at) {
          await deliverSealFailureAlert(env, { versionId, cardId, attempts: job.attempts, terminal: true, errorCode: code }, finishedAt, send);
        }
      }
      return 'failed';
    }

    const nextAt = finishedAt + sealRetryDelayMs(job.attempts);
    const retryRes = await db.prepare("UPDATE hosting_seal_jobs SET next_attempt_at=?, last_error=?, updated_at=? WHERE version_id=? AND state='queued' AND attempts=?")
      .bind(nextAt, code, finishedAt, versionId, job.attempts).run();
    if (retryRes.meta.changes) {
      await bumpOp(db, 'hosting_seal_queue', 'process', 'retry');
      if (job.attempts >= SEAL_JOB_ALERT_AFTER_ATTEMPTS && !job.alerted_at) {
        await deliverSealFailureAlert(env, { versionId, cardId, attempts: job.attempts, terminal: false, errorCode: code }, finishedAt, send);
      }
    }
    return 'retry';
  }
}

/**
 * 每分鐘排程掃描到期的背景封存任務，走 partial index `hosting_seal_jobs_due`。
 */
export async function drainSealJobs(
  env: Env,
  now = Date.now(),
  limit = SEAL_JOB_BATCH_LIMIT,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<{ scanned: number; done: number; retry: number; superseded: number; failed: number }> {
  const due = await env.DB.prepare(
    `SELECT version_id FROM hosting_seal_jobs
     WHERE state='queued' AND next_attempt_at<=?
     ORDER BY next_attempt_at LIMIT ?`,
  ).bind(now, limit).all<{ version_id: string }>();

  const summary = { scanned: due.results.length, done: 0, retry: 0, superseded: 0, failed: 0 };
  for (const row of due.results) {
    const stepNow = Math.max(now, Date.now());
    const outcome = await processSealJob(env, row.version_id, stepNow, send);
    if (outcome === 'done') summary.done++;
    else if (outcome === 'retry') summary.retry++;
    else if (outcome === 'superseded') summary.superseded++;
    else if (outcome === 'failed') summary.failed++;
  }
  return summary;
}
