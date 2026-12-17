import type { Env } from './types';
import { getPath } from 'hono/utils/url';
import { AggregateProofRevisionChanged } from './work-read-failures';

// Older Workers must never consume a receipt whose exclusions they cannot enforce.
const SCOPE = 'scheduled-global-v2';
const LEASE_MS = 45_000;
// One full 60s cron cadence plus dispatch jitter so a 5-minute proof rolls over
// in D1 a minute before expiry instead of racing the expiry second.
const EARLY_REFRESH_MS = 75_000;
const RETRY_MS = 15_000;
export const MAX_AGGREGATE_EXCLUSIONS = 200;

export interface AggregateProof {
  expiresAt: number;
  excludedCardIds: number[];
}

export function decodeAggregateExclusions(json: string): number[] | null {
  try {
    const ids: unknown = JSON.parse(json);
    return Array.isArray(ids) && ids.length <= MAX_AGGREGATE_EXCLUSIONS
      && ids.every(id => Number.isSafeInteger(id) && id > 0) ? ids : null;
  } catch {
    return null;
  }
}
const VISIBILITY_POST = /^\/v1\/(?:me\/cards\/[^/]+\/(?:visibility|delete)|review\/(?:cards\/[^/]+\/(?:delete|restore)|[^/]+\/(?:drop|restore|stamp|flip)|drop-batch|restore-batch)|moderation\/cases\/[^/]+\/(?:vote|resolve))\/?$/;
const CARD_DELETE = /^\/v1\/cards\/[^/]+\/?$/;

export function isPublicCatalogMutation(request: Request): boolean {
  const path = getPath(request);
  return (request.method === 'POST' && (VISIBILITY_POST.test(path) || path === '/internal/provider/moderation-webhook')) ||
    (request.method === 'DELETE' && CARD_DELETE.test(path));
}

export function aggregateProofPeriod(env: Env): number {
  const minutes = Number(env.PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES);
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 10 ? minutes * 60_000 : 0;
}

export async function readScheduledAggregateProof(db: D1Database, revision: number, period: number, minRemainingMs = 0): Promise<AggregateProof | null> {
  if (!period) return null;
  try {
    const now = Date.now();
    const minExpiresAt = now + Math.max(0, minRemainingMs);
    const row = await db.prepare(`
      SELECT expires_at,excluded_card_ids FROM public_aggregate_proof
      WHERE scope=? AND revision=? AND expires_at>? AND expires_at<=?
    `).bind(SCOPE,revision,minExpiresAt,now+period).first<{expires_at:number;excluded_card_ids:string}>();
    if (!row) return null;
    const excludedCardIds = decodeAggregateExclusions(row.excluded_card_ids);
    return excludedCardIds === null ? null : { expiresAt: row.expires_at, excludedCardIds };
  } catch {
    // The existing proof path handles an unavailable receipt.
    return null;
  }
}

export async function refreshScheduledAggregateProof(
  db: D1Database,
  period: number,
  trigger: 'cron' | 'visibility_change',
  prove: (revision: number, deadline: number) => Promise<number[]>,
): Promise<boolean> {
  if (!period) return false;
  const now = Date.now();
  const deadline = now + Math.min(period,LEASE_MS);
  const lease = crypto.randomUUID();
  const earlyRefresh = Math.min(EARLY_REFRESH_MS, Math.floor(period / 2));
  const threshold = trigger === 'cron' ? now+earlyRefresh : 0;
  const claimed = await db.prepare(`
    INSERT INTO public_aggregate_proof(scope,revision,lease,lease_until)
    SELECT ?,revision,?,? FROM moderation_clock WHERE id=1
    ON CONFLICT(scope) DO UPDATE SET
      expires_at=CASE WHEN revision=excluded.revision THEN expires_at ELSE 0 END,
      revision=excluded.revision, lease=excluded.lease, lease_until=excluded.lease_until,
      failed_until=0
    WHERE lease_until<=? AND (revision<>excluded.revision OR failed_until<=?)
      AND (revision<>excluded.revision OR expires_at<=? OR expires_at>?)
    RETURNING revision
  `).bind(SCOPE,lease,deadline,now,now,threshold,now+period).first<number>('revision');
  if (claimed === null) return false;

  let published = false;
  let failedUntil = () => Date.now() + RETRY_MS;
  try {
    const excludedCardIds = await prove(claimed,deadline);
    const finished = Date.now();
    if (finished >= deadline) return false;
    const result = await db.prepare(`
      UPDATE public_aggregate_proof SET expires_at=?,excluded_card_ids=?,lease='',lease_until=0
      WHERE scope=? AND revision=? AND lease=? AND lease_until>?
        AND EXISTS(SELECT 1 FROM moderation_clock WHERE id=1 AND revision=?)
    `).bind(now+period,JSON.stringify(excludedCardIds),SCOPE,claimed,lease,finished,claimed).run();
    published = result.meta.changes === 1;
    return published;
  } catch (error) {
    if (error instanceof AggregateProofRevisionChanged) failedUntil = () => 0;
    throw error;
  } finally {
    if (!published) {
      await db.prepare(`
        UPDATE public_aggregate_proof SET lease='',lease_until=0,failed_until=?
        WHERE scope=? AND lease=?
      `).bind(failedUntil(),SCOPE,lease).run();
    }
  }
}
