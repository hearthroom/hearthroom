import { createExecutionContext, env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it } from 'vitest';
import worker from '../src/index';
import { ADULT_CONSENT_VERSION } from '../shared/adult-consent';
import { CLAIM_TTL_MS } from '../src/review';
import { bearer, identities, makeReviewer, ratingBody, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, rolesOnMainSite } from './helpers';
import { legacyPolicyFixture } from './work-policy-fixture';

const REVIEWER = 20001;
let review: string, submitted: string, member: string;

const access = (query: Record<string, string> = {}, { key = 'fixture-key', db = env.DB } = {}) => worker.fetch(
  new Request(`https://c.test/internal/workshop/default-attach-access?${new URLSearchParams({
    roleId: submitted, accountNumId: String(REVIEWER), reviewId: review, ...query,
  })}`, { headers: { 'X-Hosting-Key': key } }),
  { ...env, HOSTING_SERVICE_KEY: 'fixture-key', DB: db }, createExecutionContext(),
);
const listed = (roleId: string) => worker.fetch(
  new Request(`https://c.test/internal/workshop/default-attach-access?roleId=${roleId}&accountNumId=${REVIEWER}`, { headers: { 'X-Hosting-Key': 'fixture-key' } }),
  { ...env, HOSTING_SERVICE_KEY: 'fixture-key' }, createExecutionContext(),
);
const run = (sql: string, ...values: unknown[]) => env.DB.prepare(sql).bind(...values).run();

beforeEach(async () => {
  await resetDb();
  legacyPolicyFixture();
  identities({ author: 10001, reviewer: REVIEWER });
  rolesOnMainSite({ roleId: 'draft', authorNumId: 10001 });
  reviewUpstream();
  reviewOn();
  const response = await worker.fetch(new Request('https://c.test/v1/cards', {
    method: 'POST', headers: { ...bearer('author'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ roleId: 'draft', ...ratingBody(true), operationId: crypto.randomUUID() }),
  }), env, createExecutionContext());
  expect(response.status).toBe(201);
  const row = (await env.DB.prepare('SELECT id, source_role_id, rating FROM review_submissions').first<{ id: string; source_role_id: string; rating: string }>())!;
  ({ id: review, source_role_id: submitted } = row);
  // The sealed version and the author's source card are different roles.
  expect(submitted).not.toBe('draft');
  expect(row.rating).toBe('R');
  member = await makeReviewer(REVIEWER);
  await run("UPDATE members SET country_region='TW',age_verified_at=? WHERE id=?", Date.now(), member);
  await run('UPDATE review_submissions SET claimed_by=?,claimed_at=? WHERE id=?', member, Date.now(), review);
});
afterEach(() => { restoreUpstream(); reviewOff(); });

it('tells the claiming reviewer the submitted rating of a card that is not listed', async () => {
  expect((await listed('draft')).status).toBe(404);
  expect((await listed(submitted)).status).toBe(404);
  const response = await access();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(await response.json()).toEqual({ roleId: submitted, accountNumId: REVIEWER, rating: 'R', adultGate: 'confirmation_required' });
});

it('uses the submitted rating for an update of a listed card', async () => {
  await run("UPDATE cards SET status='approved',rating='G' WHERE source_role_id='draft'");
  expect(await (await listed('draft')).json()).toMatchObject({ rating: 'G' });
  expect(await (await access()).json()).toMatchObject({ rating: 'R' });
});

it('keeps the reviewer under their own adult confirmation and region', async () => {
  await run('UPDATE members SET adult_consent_version=? WHERE id=?', ADULT_CONSENT_VERSION, member);
  expect(await (await access()).json()).toMatchObject({ adultGate: 'confirmed' });
  await run("UPDATE members SET country_region='CN' WHERE id=?", member);
  expect(await (await access()).json()).toMatchObject({ adultGate: 'unavailable' });
});

it('answers nobody but the current claimant of this submitted version', async () => {
  const denied = async (query: Record<string, string> = {}) => expect((await access(query)).status).toBe(404);
  expect((await access({}, { key: 'wrong' })).status).toBe(401);
  for (const reviewId of ['', 'not-a-review', crypto.randomUUID()]) await denied({ reviewId });
  await denied({ accountNumId: '20002' });
  await denied({ roleId: 'draft' });
  await denied({ roleId: crypto.randomUUID() });
  const now = Date.now();
  await run('UPDATE review_submissions SET claimed_at=? WHERE id=?', now - CLAIM_TTL_MS, review);
  await denied();
  await run('UPDATE review_submissions SET claimed_by=NULL,claimed_at=? WHERE id=?', now, review);
  await denied();
  await run('UPDATE review_submissions SET claimed_by=? WHERE id=?', member, review);
  expect((await access()).status).toBe(200);
  await run('UPDATE reviewers SET revoked_at=? WHERE member_id=?', now, member);
  await denied();
  await run('UPDATE reviewers SET revoked_at=NULL WHERE member_id=?', member);
  await run("UPDATE review_submissions SET status='superseded' WHERE id=?", review);
  await denied();
});

it('never falls back to what a listed card answers without the review', async () => {
  await run("UPDATE cards SET status='approved',rating='G' WHERE source_role_id='draft'");
  expect((await access({ roleId: 'draft' })).status).toBe(404);
  expect((await access({ roleId: 'draft', reviewId: '' })).status).toBe(404);
  expect((await access({ roleId: 'draft', ownerPreview: '1' })).status).toBe(404);
});

it('reads a bounded number of indexed rows', async () => {
  const plans: string[] = [];
  let reads = 0;
  const db = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({
    async first() {
      const plan = await env.DB.prepare('EXPLAIN QUERY PLAN ' + sql).bind(...values).all<{ detail: string }>();
      plans.push(plan.results.map(row => row.detail).join('\n'));
      const result = await env.DB.prepare(sql).bind(...values).all();
      reads += result.meta.rows_read;
      return result.results[0] ?? null;
    },
  }) }) } as unknown as D1Database;
  expect((await access({}, { db })).status).toBe(200);
  expect(plans.join('\n')).not.toMatch(/SCAN (?!CONSTANT)/);
  expect(reads).toBeLessThanOrEqual(12);
});
