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

const D1_ERROR = /^(?:D1_(?:(?:[A-Z]+_)?ERROR|COLUMN_NOTFOUND):|D1 DB\b)/i;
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

export function publicReadFailureDetail(error: Error) {
  if (error instanceof VisibilityProviderUnavailable) return 'public_provider_unavailable';
  if (error instanceof AggregateProofRevisionChanged) return 'public_proof_revision_changed';
  if (error instanceof AggregateProofExpired) return 'public_proof_expired';
  if (error instanceof HttpError) {
    if (error.status === 502) return 'public_provider_unavailable';
    if (error.status === 503 && PROOF_UNAVAILABLE.has(error.message)) return 'public_proof_unavailable';
  }

  const failure = d1ReadFailure(error);
  return failure ? `public_${failure}` as const : 'public_other';
}

export type D1TransientFailure = 'd1_overloaded' | 'd1_timeout' | 'd1_reset' | 'd1_connection';
export type D1Failure = D1TransientFailure | 'd1_other';

/** The part of the cause chain that comes from D1. The aggregate scan and D1 binding can each wrap the original error. */
function d1Causes(error: unknown, knownSource: boolean): Error[] {
  const found: Error[] = [];
  let cause: unknown = error;
  for (let depth = 0; depth < 4 && cause instanceof Error; depth++, cause = cause.cause) {
    if (knownSource || found.length || cause instanceof AggregateProofD1ScanError || D1_ERROR.test(cause.message)) found.push(cause);
  }
  return found;
}

/**
 * Null means nothing ties the error to D1; 'd1_other' means it is D1's but matches no known kind.
 * Pass knownSource for exceptions caught directly at a D1 binding.
 * To decide whether a request may be retried, use d1TransientFailure: 'd1_other' includes plain SQL mistakes.
 */
export function d1ReadFailure(error: unknown, knownSource: true): D1Failure;
export function d1ReadFailure(error: unknown): D1Failure | null;
export function d1ReadFailure(error: unknown, knownSource = false): D1Failure | null {
  const causes = d1Causes(error, knownSource);
  if (!causes.length && !knownSource) return null;
  const some = (pattern: RegExp) => causes.some(cause => pattern.test(cause.message));
  if (some(D1_OVERLOAD) || causes.some(cause => 'code' in cause && String(cause.code) === '7429')) return 'd1_overloaded';
  if (some(D1_TIMEOUT) || causes.some(cause => cause.name === 'TimeoutError')) return 'd1_timeout';
  if (some(/\breset\b/i)) return 'd1_reset';
  if (some(/network connection lost|replica disconnected|transient issue on remote node/i)) return 'd1_connection';
  return 'd1_other';
}

/** The D1 failures known to pass on their own; null for every other error, D1's or not. */
export function d1TransientFailure(error: unknown): D1TransientFailure | null {
  const failure = d1ReadFailure(error);
  return failure === 'd1_other' ? null : failure;
}

/** Most telling first. A fixed list, so nothing from a message, statement or parameter can reach a log through it. */
const D1_CODES = [
  ...['7429', '7500'].map(code => [code, new RegExp(`\\(${code}\\)|\\bcode\\s*[:=]?\\s*${code}\\b|^D1_(?:[A-Z]+_)?ERROR:\\s*${code}\\b`, 'i')] as const),
  ...['SQLITE_CONSTRAINT', 'SQLITE_ERROR', 'SQLITE_BUSY', 'SQLITE_FULL', 'SQLITE_TOOBIG'].map(code => [code, new RegExp(`\\b${code}(?![A-Z])`)] as const),
  ...['D1_EXEC_ERROR', 'D1_TYPE_ERROR', 'D1_SESSION_ERROR', 'D1_DUMP_ERROR', 'D1_COLUMN_NOTFOUND', 'D1_ERROR'].map(code => [code, new RegExp(`^${code}:`)] as const),
];

export function d1FailureCode(error: unknown): string | undefined {
  const causes = d1Causes(error, false);
  return D1_CODES.find(([code, pattern]) => causes.some(cause => pattern.test(cause.message) || ('code' in cause && String(cause.code) === code)))?.[0];
}

// D1 messages may echo SQL, bindings or user-defined trigger text. Only emit
// fixed diagnostic words, including when an identifier is short or unquoted.
const DIAGNOSTIC_WORDS = new Set(`
  malformed JSON path error invalid escape string blob or too big large small
  no such table column index view function trigger module database schema main
  near at offset syntax incomplete input ambiguous name has named duplicate
  foreign key mismatch references PRIMARY KEY UNIQUE NOT NULL CHECK constraint failed
  datatype type value integer overflow number of arguments wrong to unrecognized token
  many SQL variables terms in compound expression tree is maximum depth parser stack
  recursion recursive limit exceeded query long pattern LIKE GLOB complex out memory
  cannot modify because it a view readonly read-only write attempt locked busy transaction
  within commit rollback statements progress interrupted aborted authorized not allowed
  misuse aggregate window functions use virtual missing required disk image full
  internal logic I/O bind parameter range values for columns rows returned
  overloaded timeout timed reset network connection lost operation storage
`.trim().split(/\s+/));

export function d1DiagnosticMessage(error: unknown): string | undefined {
  const source = d1Causes(error, false).find(cause => D1_ERROR.test(cause.message));
  if (!source) return;
  const input = source.message.slice(0, 1024).replace(D1_ERROR, '').replace(/:\s*SQLITE_[A-Z_]+\s*$/, '');
  // Consume whole quoted spans, including doubled quotes and unterminated tails.
  const words = input.replace(/'(?:''|\\.|[^'\\])*'?|"(?:""|\\.|[^"\\])*"?|`[^`]*`?|\[[^\]]*\]?/gs, ' ? ')
    .split(/[\s:]+/).filter(Boolean);
  const safe: string[] = [];
  for (const word of words) {
    if (DIAGNOSTIC_WORDS.has(word)) safe.push(word);
    else if (safe.at(-1) !== '?') safe.push('?');
  }
  return safe.join(' ').slice(0, 160) || '?';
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
