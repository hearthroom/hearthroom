import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { d1DiagnosticMessage, AggregateProofD1ScanError, d1FailureCode, d1ReadFailure, d1TransientFailure, publicReadFailureDetail } from '../src/work-read-failures';
import { scheduledFailureKind } from '../src/scheduled-failure';

const scan = (message: string) => new AggregateProofD1ScanError('scan', { cause: new Error(message) });

it.each([
  ['D1_ERROR: D1 DB is overloaded. Requests queued for too long.', 'd1_overloaded'],
  ['D1_ERROR: database admission failed (7429)', 'd1_overloaded'],
  ['D1_ERROR: operation timed out', 'd1_timeout'],
  ['D1 DB storage operation exceeded timeout which caused object to be reset.', 'd1_timeout'],
  ['D1 DB reset because its code was updated.', 'd1_reset'],
  ['D1_ERROR: Network connection lost.', 'd1_connection'],
])('names the transient D1 failure (%s)', (message, reason) => {
  for (const error of [new Error(message), new Error('wrapped', { cause: new Error(message) }), scan(message)]) {
    expect(d1ReadFailure(error)).toBe(reason);
    expect(d1TransientFailure(error)).toBe(reason);
    expect(publicReadFailureDetail(error)).toBe(`public_${reason}`);
    expect(scheduledFailureKind(error)).toBe(reason);
  }
});

it.each([
  new Error('D1_ERROR: internal error; reference = fixture'),
  new Error('D1_TYPE_ERROR: Type fixture not supported'),
  new Error('wrapped', { cause: new Error('D1_ERROR: no such table: fixture: SQLITE_ERROR') }),
  scan('unrecognised platform failure'),
])('keeps an unrecognised D1 failure apart from application errors (%s)', error => {
  expect(d1ReadFailure(error)).toBe('d1_other');
  // Not known to be temporary, so no caller may turn it into a retryable response.
  expect(d1TransientFailure(error)).toBeNull();
  expect(publicReadFailureDetail(error)).toBe('public_d1_other');
  expect(scheduledFailureKind(error)).toBe('d1_other');
});

it.each([
  new Error('Upstream timed out'),
  new Error('connection reset'),
  new Error('Network connection lost.'),
  new Error('failed near D1_ERROR: 7429'),
  Object.assign(new Error('fixture'), { code: 7429 }),
  new TypeError('undefined is not a function'),
  'D1_ERROR: thrown as text', null, undefined,
])('does not blame D1 without a D1 source (%s)', error => {
  expect(d1ReadFailure(error)).toBeNull();
  expect(d1TransientFailure(error)).toBeNull();
  expect(d1FailureCode(error)).toBeUndefined();
  if (error instanceof Error) expect(publicReadFailureDetail(error)).toBe('public_other');
});

it('trusts a caller that caught the exception at the binding', () => {
  expect(d1ReadFailure(new Error('Network connection lost.'), true)).toBe('d1_connection');
  expect(d1ReadFailure(new Error('fixture'), true)).toBe('d1_other');
  expect(d1ReadFailure(undefined, true)).toBe('d1_other');
});

it.each([
  ['D1_ERROR: database admission failed (7429)', '7429'],
  ['D1_ERROR: 7500: internal error', '7500'],
  ['D1_ERROR: UNIQUE constraint failed: members.handle: SQLITE_CONSTRAINT', 'SQLITE_CONSTRAINT'],
  ['D1_ERROR: no such column: fixture at offset 7: SQLITE_ERROR', 'SQLITE_ERROR'],
  ['D1_EXEC_ERROR: Error in line 1: SELECT fixture', 'D1_EXEC_ERROR'],
  ['D1_ERROR: internal error; reference = 7123fixture', 'D1_ERROR'],
  // Values outside the fixed list never become a code, whatever they look like.
  ['D1_FIXTURE_ERROR: SQLITE_FIXTURE (7999)', undefined],
  ['D1 DB reset because its code was updated.', undefined],
  // A number inside data is not an error code.
  ['D1_ERROR: no such table: account_7429', 'D1_ERROR'],
])('reports only a fixed D1 code (%s)', (message, code) => {
  expect(d1FailureCode(new Error(message))).toBe(code);
  expect(d1FailureCode(new Error('wrapped', { cause: new Error(message) }))).toBe(code);
});

it("recognises D1's own report of a missing result column", async () => {
  const error = await env.DB.prepare('SELECT 1 AS present').first('absent').catch((cause: unknown) => cause);
  expect(d1ReadFailure(error)).toBe('d1_other');
  expect(d1FailureCode(error)).toBe('D1_COLUMN_NOTFOUND');
  expect(scheduledFailureKind(error)).toBe('d1_other');
});

it('retains only bounded diagnostic words from D1, even for wrapped errors with embedded inputs', () => {
  const detail = (text:string) => d1DiagnosticMessage(new Error('app', {cause:new Error('D1_ERROR: '+text)}));
  expect(detail('cannot modify author_pin_orders because it is a view: SQLITE_ERROR')).toBe('cannot modify ? because it is a view');
  expect(detail('malformed JSON: SQLITE_ERROR')).toBe('malformed JSON');
  expect(detail("no such column: 'database error' at offset 12345: SQLITE_ERROR")).toBe('no such column ? at offset ?');
  expect(detail('near "syntax error": syntax error')).toBe('near ? syntax error');
  expect(detail("near 'secret''database': syntax error")).toBe('near ? syntax error');
  expect(detail("no such table: [database error]")).toBe('no such table ?');
  expect(detail('constraint failed: abc@example.test 98765 127.0.0.1 short 短字串 SELECT * FROM members '+ 'x'.repeat(200))).toBe('constraint failed ?');
  expect(detail('database error: "unclosed database error')).toBe('database error ?');
  expect(detail('too many SQL variables '.repeat(60))!.length).toBeLessThanOrEqual(160);
  expect(d1DiagnosticMessage(new Error('application error SQLITE_ERROR'))).toBeUndefined();
});
