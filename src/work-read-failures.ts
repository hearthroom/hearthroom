import { HttpError } from './types';

export type ReadFailureReason = 'timeout' | 'transport' | 'http_5xx' | 'http_4xx' | 'http_429' | 'http_other' | 'invalid_response' | 'missing_key';

export class VisibilityProviderUnavailable extends HttpError {
  constructor(readonly reason: ReadFailureReason) { super(503, 'visibility_provider_unavailable'); }
}

export class AggregateProofD1ScanError extends Error {}

export class AggregateProofRevisionChanged extends HttpError {
  constructor(readonly revision: number) { super(503, 'visibility_sync_pending'); }
}

export class AggregateProofExpired extends HttpError {
  constructor(readonly retryable = false, readonly revision?: number) { super(503, 'visibility_provider_unavailable'); }
}

export type AggregateProofOutcome = 'revision_recovered' | 'expired_recovered' | 'revision_changed' | 'expired' | 'budget' | 'unconfirmed' | 'authority_unavailable';

const D1_ERROR = /^(?:D1_(?:[A-Z]+_)?ERROR:|D1 DB\b)/i;
const D1_OVERLOAD = /\bD1 DB is overloaded\b|\(7429\)|(?:\bcode\s*[:=]?\s*|^D1_(?:[A-Z]+_)?ERROR:\s*)7429\b/i;
const D1_TIMEOUT = /\b(?:timed out|timeout)\b/i;
const PROOF_UNAVAILABLE = new Set([
  'visibility_provider_unavailable',
  'visibility_read_budget_exceeded',
  'visibility_sync_pending',
]);

export function aggregateProofFailure(error: Error | undefined): AggregateProofOutcome | undefined {
  if (!(error instanceof HttpError) || error.status !== 503) return;
  if (error instanceof AggregateProofRevisionChanged) return 'revision_changed';
  if (error instanceof AggregateProofExpired) return 'expired';
  if (error.message === 'visibility_read_budget_exceeded') return 'budget';
  if (error.message === 'visibility_sync_pending') return 'unconfirmed';
  if (error.message === 'visibility_provider_unavailable') return 'authority_unavailable';
}

export function publicReadFailureDetail(error: Error): string {
  if (error instanceof VisibilityProviderUnavailable) return 'public_provider_unavailable';
  if (error instanceof AggregateProofRevisionChanged) return 'public_proof_revision_changed';
  if (error instanceof AggregateProofExpired) return 'public_proof_expired';
  if (error instanceof HttpError) {
    if (error.status === 502) return 'public_provider_unavailable';
    if (error.status === 503 && PROOF_UNAVAILABLE.has(error.message)) return 'public_proof_unavailable';
  }

  const failure = d1ReadFailure(error);
  if (failure === 'd1_overloaded') return 'public_d1_overloaded';
  if (failure === 'd1_timeout') return 'public_d1_timeout';
  return 'public_other';
}

/** Pass knownSource for exceptions caught directly at a D1 binding. */
export function d1ReadFailure(error: unknown, knownSource = false) {
  let fromD1 = knownSource;
  let timedOut = false;
  let reset = false;
  let disconnected = false;
  // The aggregate scan and D1 binding can each wrap the original error.
  let cause: unknown = error;
  for (let depth = 0; depth < 4 && cause instanceof Error; depth++, cause = cause.cause) {
    fromD1 ||= cause instanceof AggregateProofD1ScanError || D1_ERROR.test(cause.message);
    if (!fromD1) continue;
    const code = 'code' in cause ? cause.code : undefined;
    if (code === 7429 || code === '7429' || D1_OVERLOAD.test(cause.message)) return 'd1_overloaded';
    timedOut ||= cause.name === 'TimeoutError' || D1_TIMEOUT.test(cause.message);
    reset ||= /\breset\b/i.test(cause.message);
    disconnected ||= /network connection lost|replica disconnected|transient issue on remote node/i.test(cause.message);
  }
  if (timedOut) return 'd1_timeout';
  if (reset) return 'd1_reset';
  if (disconnected) return 'd1_connection';
  return 'd1_other';
}

/** A write may be retried after an explicit queue rejection, before SQL ran. Other 7429 messages leave the write's outcome unknown. */
export function d1RejectedInQueue(error: unknown): boolean {
  if (d1ReadFailure(error) !== 'd1_overloaded') return false;
  let cause = error;
  for (let depth = 0; depth < 4 && cause instanceof Error; depth++, cause = cause.cause) {
    if (/\bD1 DB is overloaded[.:]\s*(?:Requests queued for too long|Too many requests queued)\b/i.test(cause.message)) return true;
  }
  return false;
}
