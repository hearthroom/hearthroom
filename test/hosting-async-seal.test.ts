import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCard } from '../src/cards';
import { hostGateway } from '../src/hosting';
import {
  drainSealJobs,
  processSealJob,
  SEAL_JOB_BASE_RETRY_MS,
  SEAL_JOB_LEASE_MS,
  sealRetryDelayMs,
} from '../src/hosting-seal-queue';
import { opsMetrics } from '../src/ops-metrics';
import { HttpError } from '../src/types';
import { upstream } from '../src/upstream';
import { readOwnerVisibilities } from '../src/work-sharing';
import {
  makeMember,
  makeReviewer,
  ratingBody,
  resetDb,
  restoreUpstream,
  reviewOff,
  reviewOn,
  role,
} from './helpers';
import { legacyPolicyFixture, restoreLegacyPolicyFixture } from './work-policy-fixture';

const PRIVATE_MARKER = 'PRIVATE_SECRET_DO_NOT_LEAK_IN_ALERT';
const WEBHOOK_URL = 'https://discord.com/api/webhooks/1234567890/test-seal-alert-token';

function sealedDetailJson(roleId: string, authorNumId: number) {
  return {
    characterRoleId: roleId,
    accountNumId: authorNumId,
    authorName: 'TestAuthor',
    authorAvatar: '',
    roleName: 'Async Seal Card',
    userName: 'Player',
    roleDesc: 'Public summary for async seal test',
    roleDetailDesc: `${PRIVATE_MARKER} ${'背景設定內容'.repeat(700)}`,
    roleWelcome: 'Hello from sealed revision',
    roleAvatar: 'https://cdn.test/avatar.png',
    roleBackground: 'https://cdn.test/bg.png',
    roleTag: ['Roleplay'],
    roleType: 'original',
    roleSex: 'other',
    roleSpeech: '',
    language: 'zh-Hant',
    creationMethod: 'hearthroom',
    talkNum: 0,
    followNum: 0,
  };
}

function mockSealedReviewEndpoint(hostedRevisionId: string, authorNumId: number) {
  const realFetch = globalThis.fetch;
  const detail = sealedDetailJson(hostedRevisionId, authorNumId);
  const query = encodeURIComponent(hostedRevisionId);
  const responses: Record<string, Record<string, unknown>> = {
    [`/role/detail?roleId=${query}`]: detail,
    [`/worldbook/bindings?roleId=${query}`]: { bindings: [] },
    [`/role/author-asset?roleId=${query}`]: { rules: [] },
  };
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === `/open/v1/hosting/revisions/${query}/review`) {
      const headers = new Headers(init?.headers);
      expect(headers.get('X-Hosting-Key')).toBe('fixture');
      expect(headers.get('Authorization')).toBeNull();
      return Response.json({ responses });
    }
    return realFetch(input, init);
  });
}

function setupAsyncAuthorEnv(sourceRoleId: string, authorNumId = 10001) {
  reviewOn();
  const mutableEnv = env as unknown as Record<string, string | undefined>;
  mutableEnv.HOSTING_SERVICE_KEY = 'fixture';
  mutableEnv.WORK_SHARING_ENABLED = 'true';
  mutableEnv.ASYNC_SEAL_ENABLED = 'true';
  mutableEnv.SEAL_FAILURE_DISCORD_WEBHOOK = WEBHOOK_URL;

  const draft = role({ roleId: sourceRoleId, authorNumId });
  vi.spyOn(upstream, 'fetchMe').mockResolvedValue({ accountNumId: authorNumId });
  vi.spyOn(upstream, 'fetchRole').mockResolvedValue(draft);
  vi.spyOn(hostGateway, 'read').mockImplementation(async (_env, _token, id) => ({ ...draft, roleId: id }));
  vi.spyOn(upstream, 'readForReview').mockResolvedValue({
    document: {
      roleName: 'Async Seal Card',
      userName: 'Player',
      roleTag: ['Roleplay'],
      roleDetailDesc: `${PRIVATE_MARKER} ${'背景設定內容'.repeat(700)}`,
    },
    greetings: { welcome: 'Hello from draft', alternates: [], prologue: [] },
    hashes: { card: 'c', welcome: 'w', worldbook: 'wb', authorAsset: 'a', content: 'content' },
  });
  return {
    draft,
    headers: { Authorization: 'Bearer author-token', 'Content-Type': 'application/json' },
  };
}

/**
 * Helper to submit a card via HTTP while pausing the background waitUntil worker
 * (simulating an in-flight slow seal or cron-driven execution), so tests can
 * deterministically inspect queued state and drive processSealJob / drainSealJobs.
 */
async function submitAndHoldQueued(sourceRoleId: string, headers: Record<string, string>) {
  // Pause waitUntil's sealManaged by failing attempt 0 transiently, then reset job to fresh queued state.
  // We also assert POST /v1/cards itself returns 201 immediately without calling sync hostGateway.seal.
  const visRes = await SELF.fetch(`https://c.test/v1/me/cards/${sourceRoleId}/visibility`, { headers });
  expect(visRes.status).toBe(200);
  const { workVisibility: vis } = await visRes.json() as {
    workVisibility: { policyRevision: string; approvalRevision: string };
  };
  const opId = crypto.randomUUID();
  let releaseWaitUntil!: () => void;
  const waitUntilPaused = new Promise<void>((resolve) => { releaseWaitUntil = resolve; });
  const holdSpy = vi.spyOn(hostGateway, 'sealManaged').mockImplementationOnce(async () => {
    await waitUntilPaused;
    throw new DOMException('Paused for test inspection', 'TimeoutError');
  });

  const body = JSON.stringify({
    roleId: sourceRoleId,
    ...ratingBody(false),
    operationId: opId,
    expectedPolicyRevision: vis.policyRevision,
    expectedApprovalRevision: vis.approvalRevision,
  });

  const submitRes = await SELF.fetch('https://c.test/v1/cards', { method: 'POST', headers, body });
  expect(submitRes.status).toBe(201);
  const submitJson = await submitRes.json() as {
    id: string;
    status: string;
    versionId: string;
    submissionStatus: string;
    submissionId?: string;
  };
  return {
    vis,
    opId,
    body,
    submitJson,
    async settleInitialHoldAndReset() {
      releaseWaitUntil();
      // Let the held waitUntil promise catch and settle its DB update, then reset attempts/next_attempt_at
      await new Promise((r) => setTimeout(r, 25));
      holdSpy.mockRestore();
      await env.DB.prepare("UPDATE hosting_seal_jobs SET attempts=0, next_attempt_at=0, last_error=NULL WHERE version_id=? AND state='queued'")
        .bind(submitJson.versionId)
        .run();
      await env.DB.prepare("DELETE FROM ops_metrics WHERE metric='hosting_seal_queue' AND operation='process'").run();
    },
  };
}

beforeEach(async () => {
  await resetDb();
  legacyPolicyFixture();
});

afterEach(() => {
  restoreLegacyPolicyFixture();
  restoreUpstream();
  vi.restoreAllMocks();
  reviewOff();
  const mutableEnv = env as unknown as Record<string, string | undefined>;
  delete mutableEnv.HOSTING_SERVICE_KEY;
  delete mutableEnv.WORK_SHARING_ENABLED;
  mutableEnv.ASYNC_SEAL_ENABLED = 'false';
  delete mutableEnv.SEAL_FAILURE_DISCORD_WEBHOOK;
});

it('accepts submission immediately while seal is still in-flight, hides unsealed job from reviewers, and transitions to pending once on background seal', async () => {
  const sourceRoleId = 'async-card-1';
  const { headers } = setupAsyncAuthorEnv(sourceRoleId);
  const sealInlineSpy = vi.spyOn(hostGateway, 'seal');

  // 1. Author submits: returns 201 IMMEDIATELY even though background sealManaged is still hanging
  const { vis, opId, body, submitJson, settleInitialHoldAndReset } = await submitAndHoldQueued(sourceRoleId, headers);
  expect(submitJson.status).toBe('pending');
  expect(submitJson.submissionStatus).toBe('pending');
  expect(submitJson.submissionId).toBeUndefined();
  expect(sealInlineSpy).not.toHaveBeenCalled();

  // 2. While background seal is still in-flight, reviewer queue MUST be empty
  const reviewerId = await makeReviewer(20001);
  expect(reviewerId).toBeTruthy();
  const pendingSubsBefore = await env.DB.prepare("SELECT count(*) AS n FROM review_submissions WHERE status='pending'").first<{ n: number }>();
  expect(pendingSubsBefore?.n).toBe(0);

  // 3. Author visibility (single + batch), review-status, and publication operation all reflect pending/complete
  const visQueuedRes = await SELF.fetch(`https://c.test/v1/me/cards/${sourceRoleId}/visibility`, { headers });
  expect(visQueuedRes.status).toBe(200);
  const { workVisibility: visQueued } = await visQueuedRes.json() as {
    workVisibility: { review: string; actions: string[]; reviewSince?: number };
  };
  expect(visQueued.review).toBe('pending');
  expect(visQueued.actions).toContain('cancel_review');
  expect(visQueued.reviewSince).toBeGreaterThan(0);

  const batchVis = await readOwnerVisibilities(env, [sourceRoleId], 'author-token');
  expect(batchVis.get(sourceRoleId)?.review).toBe('pending');
  expect(batchVis.get(sourceRoleId)?.actions).toContain('cancel_review');

  const reviewStatusRes = await SELF.fetch(`https://c.test/v1/me/cards/${sourceRoleId}/review-status`, { headers });
  expect(reviewStatusRes.status).toBe(200);
  const reviewStatusJson = await reviewStatusRes.json() as { latestSubmission: { status: string; versionId: string } | null };
  expect(reviewStatusJson.latestSubmission).toMatchObject({ status: 'pending', versionId: submitJson.versionId });

  const opReadRes = await SELF.fetch(`https://c.test/v1/me/cards/${sourceRoleId}/publication/operations/${opId}`, { headers });
  expect(opReadRes.status).toBe(200);
  expect(await opReadRes.json()).toMatchObject({ operation: { operationId: opId, state: 'complete' } });

  // Brand-new card keeps registered_at=0 until background seal commits review_submissions
  const cardBeforeSeal = await getCard(env.DB, sourceRoleId, 'arkolink');
  expect(cardBeforeSeal?.registered_at).toBe(0);

  // 4. Idempotent replay returns same versionId; different operationId is rejected with 409
  const replayRes = await SELF.fetch('https://c.test/v1/cards', { method: 'POST', headers, body });
  expect(replayRes.status).toBe(200);
  expect(await replayRes.json()).toMatchObject({ versionId: submitJson.versionId, submissionStatus: 'pending' });

  const dupRes = await SELF.fetch('https://c.test/v1/cards', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      roleId: sourceRoleId,
      ...ratingBody(false),
      operationId: crypto.randomUUID(),
      expectedPolicyRevision: vis.policyRevision,
      expectedApprovalRevision: vis.approvalRevision,
    }),
  });
  expect(dupRes.status).toBe(409);

  // 5. Release initial hold and run background worker to seal via sealManaged + X-Hosting-Key review bundle
  await settleInitialHoldAndReset();
  const queuedJob = await env.DB.prepare('SELECT state, expected_epoch, attempts FROM hosting_seal_jobs WHERE version_id=?')
    .bind(submitJson.versionId)
    .first<{ state: string; expected_epoch: number; attempts: number }>();
  expect(queuedJob).toMatchObject({ state: 'queued', attempts: 0 });
  expect(queuedJob!.expected_epoch).toBeGreaterThan(0);

  const hostedRevisionId = `sealed-${submitJson.versionId}`;
  const sealManagedSpy = vi.spyOn(hostGateway, 'sealManaged').mockResolvedValueOnce({
    workId: (await env.DB.prepare('SELECT work_id FROM hosting_seal_jobs WHERE version_id=?').bind(submitJson.versionId).first<{ work_id: string }>())!.work_id,
    versionId: submitJson.versionId,
    hostedRevisionId,
  });
  mockSealedReviewEndpoint(hostedRevisionId, 10001);

  const now = Date.now() + 1000;
  const outcome = await processSealJob(env, submitJson.versionId, now);
  expect(outcome).toBe('done');
  expect(sealManagedSpy).toHaveBeenCalledTimes(1);
  expect(sealManagedSpy).toHaveBeenCalledWith(
    env,
    sourceRoleId,
    expect.any(String),
    submitJson.versionId,
    queuedJob!.expected_epoch,
    'arkolink',
  );

  // Second concurrent/duplicate run is a no-op
  expect(await processSealJob(env, submitJson.versionId, now + 100)).toBe('skipped');

  const jobAfter = await env.DB.prepare('SELECT state, draft_role_json, fandom_json FROM hosting_seal_jobs WHERE version_id=?')
    .bind(submitJson.versionId)
    .first<{ state: string; draft_role_json: string; fandom_json: string }>();
  expect(jobAfter).toEqual({ state: 'done', draft_role_json: '{}', fandom_json: '{}' });

  const cardAfterSeal = await getCard(env.DB, sourceRoleId, 'arkolink');
  expect(cardAfterSeal?.registered_at).toBeGreaterThan(0);

  const subsAfter = await env.DB.prepare("SELECT id, status, source_role_id FROM review_submissions WHERE status='pending'").all();
  expect(subsAfter.results).toHaveLength(1);
  expect(subsAfter.results[0]).toMatchObject({ status: 'pending', source_role_id: hostedRevisionId });

  const snapsAfter = await env.DB.prepare('SELECT count(*) AS n FROM review_snapshots').first<{ n: number }>();
  expect(snapsAfter?.n).toBe(1);

  const metrics = await opsMetrics(env.DB);
  expect(metrics).toContain('hearthroom_hosting_seal_queue_total{operation="enqueue",outcome="queued"} 1');
  expect(metrics).toContain('hearthroom_hosting_seal_queue_total{operation="enqueue",outcome="replayed"} 1');
  expect(metrics).toContain('hearthroom_hosting_seal_queue_total{operation="process",outcome="success"} 1');
});

it('supersedes queued job without alerting when Provider rejects stale epoch, or when author edits or cancels review', async () => {
  // Case A: Provider sealManaged returns 409 hosting_version_conflict (epoch moved)
  {
    const sourceRoleId = 'async-epoch-conflict';
    const { headers } = setupAsyncAuthorEnv(sourceRoleId);
    const { submitJson, settleInitialHoldAndReset } = await submitAndHoldQueued(sourceRoleId, headers);
    await settleInitialHoldAndReset();

    vi.spyOn(hostGateway, 'sealManaged').mockRejectedValueOnce(new HttpError(409, 'hosting_version_conflict'));
    const webhookSpy = vi.fn(async () => new Response(null, { status: 204 }));
    const outcome = await processSealJob(env, submitJson.versionId, Date.now() + 1000, webhookSpy);
    expect(outcome).toBe('superseded');
    expect(webhookSpy).not.toHaveBeenCalled();

    const job = await env.DB.prepare('SELECT state FROM hosting_seal_jobs WHERE version_id=?').bind(submitJson.versionId).first<{ state: string }>();
    const ver = await env.DB.prepare('SELECT state, submission_id FROM hosting_versions WHERE version_id=?').bind(submitJson.versionId).first<{ state: string; submission_id: string | null }>();
    const card = await getCard(env.DB, sourceRoleId, 'arkolink');
    expect(job?.state).toBe('superseded');
    expect(ver).toEqual({ state: 'superseded', submission_id: null });
    expect(card?.status).toBe('needs_review');
    expect((await env.DB.prepare('SELECT count(*) AS n FROM review_submissions').first<{ n: number }>())?.n).toBe(0);
  }

  // Case B: Author begins editing before background seal runs
  {
    const sourceRoleId = 'async-author-edit';
    const { headers } = setupAsyncAuthorEnv(sourceRoleId);
    const { submitJson, settleInitialHoldAndReset } = await submitAndHoldQueued(sourceRoleId, headers);
    await settleInitialHoldAndReset();

    const editRes = await SELF.fetch(`https://c.test/v1/cards/${sourceRoleId}/edit`, { method: 'POST', headers });
    expect(editRes.status).toBe(200);
    const job = await env.DB.prepare('SELECT state FROM hosting_seal_jobs WHERE version_id=?').bind(submitJson.versionId).first<{ state: string }>();
    expect(job?.state).toBe('superseded');
  }

  // Case C: Author cancels review via visibility command while queued
  {
    const sourceRoleId = 'async-author-cancel';
    const { headers } = setupAsyncAuthorEnv(sourceRoleId);
    const { submitJson, settleInitialHoldAndReset } = await submitAndHoldQueued(sourceRoleId, headers);
    await settleInitialHoldAndReset();

    const visQueued = await (await SELF.fetch(`https://c.test/v1/me/cards/${sourceRoleId}/visibility`, { headers })).json() as {
      workVisibility: { policyRevision: string; approvalRevision: string; review: string; actions: string[] };
    };
    expect(visQueued.workVisibility.review).toBe('pending');
    expect(visQueued.workVisibility.actions).toContain('cancel_review');

    const cancelRes = await SELF.fetch(`https://c.test/v1/me/cards/${sourceRoleId}/visibility`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        action: 'cancel_review',
        expectedPolicyRevision: visQueued.workVisibility.policyRevision,
        expectedApprovalRevision: visQueued.workVisibility.approvalRevision,
      }),
    });
    expect(cancelRes.status).toBe(200);
    const cancelJson = await cancelRes.json() as { workVisibility: { review: string } };
    expect(cancelJson.workVisibility.review).toBe('none');

    const job = await env.DB.prepare('SELECT state FROM hosting_seal_jobs WHERE version_id=?').bind(submitJson.versionId).first<{ state: string }>();
    const ver = await env.DB.prepare('SELECT state FROM hosting_versions WHERE version_id=?').bind(submitJson.versionId).first<{ state: string }>();
    expect(job?.state).toBe('superseded');
    expect(ver?.state).toBe('superseded');
  }
});

it('retries transient failures with backoff, alerts Discord once without private content, recovers cleanly, and stops on permanent errors', async () => {
  // Part 1: Transient failures → retry backoff → alert once at attempt 3 → eventual recovery
  {
    const sourceRoleId = 'async-retry-recover';
    const { headers } = setupAsyncAuthorEnv(sourceRoleId);
    const { submitJson, settleInitialHoldAndReset } = await submitAndHoldQueued(sourceRoleId, headers);
    await settleInitialHoldAndReset();
    const { id: cardId, versionId } = submitJson;
    const hostedRevisionId = `sealed-${versionId}`;

    let call = 0;
    vi.spyOn(hostGateway, 'sealManaged').mockImplementation(async (_env, _roleId, workId, vId) => {
      call++;
      if (call <= 4) throw new DOMException('Upstream deadline exceeded', 'TimeoutError');
      return { workId, versionId: vId, hostedRevisionId };
    });

    const sentAlerts: { url: string; content: string }[] = [];
    const fakeSend = vi.fn(async (url: string, init: RequestInit) => {
      const parsed = JSON.parse(String(init.body)) as { content: string };
      sentAlerts.push({ url, content: parsed.content });
      return new Response(null, { status: 204 });
    });

    let now = Date.now() + 1_000;
    // Attempt 1 → retry, no alert
    expect(await drainSealJobs(env, now, 5, fakeSend)).toMatchObject({ scanned: 1, retry: 1 });
    expect(sentAlerts).toHaveLength(0);

    // Within backoff window → skipped
    expect(await drainSealJobs(env, now + SEAL_JOB_BASE_RETRY_MS - 1, 5, fakeSend)).toMatchObject({ scanned: 0 });

    // Attempt 2 → retry, no alert
    now += sealRetryDelayMs(1);
    expect(await drainSealJobs(env, now, 5, fakeSend)).toMatchObject({ scanned: 1, retry: 1 });
    expect(sentAlerts).toHaveLength(0);

    // Attempt 3 → retry AND sends Discord alert ONCE (no private card content!)
    now += sealRetryDelayMs(2);
    expect(await drainSealJobs(env, now, 5, fakeSend)).toMatchObject({ scanned: 1, retry: 1 });
    expect(sentAlerts).toHaveLength(1);
    expect(sentAlerts[0].url).toBe(WEBHOOK_URL);
    expect(sentAlerts[0].content).toContain(cardId);
    expect(sentAlerts[0].content).toContain(versionId);
    expect(sentAlerts[0].content).toContain('timeout');
    expect(sentAlerts[0].content).not.toContain(PRIVATE_MARKER);

    // Attempt 4 → retry, MUST NOT alert again
    now += sealRetryDelayMs(3);
    expect(await drainSealJobs(env, now, 5, fakeSend)).toMatchObject({ scanned: 1, retry: 1 });
    expect(sentAlerts).toHaveLength(1);

    // Attempt 5 → recovers and creates exactly 1 pending review submission
    mockSealedReviewEndpoint(hostedRevisionId, 10001);
    now += sealRetryDelayMs(4);
    expect(await drainSealJobs(env, now, 5, fakeSend)).toMatchObject({ scanned: 1, done: 1 });
    expect((await env.DB.prepare("SELECT count(*) AS n FROM review_submissions WHERE status='pending'").first<{ n: number }>())?.n).toBe(1);
    expect(await opsMetrics(env.DB)).toContain('hearthroom_hosting_seal_queue_total{operation="alert",outcome="sent"} 1');
  }

  // Part 2: Permanent failure (hosting_requires_uploaded_media) fails immediately, alerts once,
  // does not pollute registered_at, and rejects retrying the failed operationId (no wedged preparing row)
  {
    await makeMember(10002);
    const sourceRoleId = 'async-permanent-fail';
    const { headers } = setupAsyncAuthorEnv(sourceRoleId, 10002);
    const { opId, body, submitJson, settleInitialHoldAndReset } = await submitAndHoldQueued(sourceRoleId, headers);
    await settleInitialHoldAndReset();
    const { versionId } = submitJson;

    vi.spyOn(hostGateway, 'sealManaged').mockRejectedValueOnce(new HttpError(409, 'hosting_requires_uploaded_media'));
    const fakeSend = vi.fn(async () => new Response(null, { status: 204 }));
    const now = Date.now() + SEAL_JOB_LEASE_MS;
    expect(await processSealJob(env, versionId, now, fakeSend)).toBe('failed');
    expect(fakeSend).toHaveBeenCalledTimes(1);

    const job = await env.DB.prepare('SELECT state, last_error, draft_role_json, fandom_json FROM hosting_seal_jobs WHERE version_id=?').bind(versionId).first<{ state: string; last_error: string; draft_role_json: string; fandom_json: string }>();
    expect(job).toEqual({ state: 'failed', last_error: '409:hosting_requires_uploaded_media', draft_role_json: '{}', fandom_json: '{}' });
    expect((await getCard(env.DB, sourceRoleId, 'arkolink'))?.registered_at).toBe(0);

    // Operation readback reports conflict and retrying the failed operationId is cleanly rejected without wedging
    const opRes = await SELF.fetch(`https://c.test/v1/me/cards/${sourceRoleId}/publication/operations/${opId}`, { headers });
    expect(opRes.status).toBe(200);
    expect(await opRes.json()).toMatchObject({ operation: { operationId: opId, state: 'conflict' } });

    const retryFailedRes = await SELF.fetch('https://c.test/v1/cards', { method: 'POST', headers, body });
    expect(retryFailedRes.status).toBe(409);
    const verAfterRetry = await env.DB.prepare('SELECT state FROM hosting_versions WHERE version_id=?').bind(versionId).first<{ state: string }>();
    expect(verAfterRetry?.state).toBe('failed');

    // Subsequent drain must not pick up failed job
    expect(await drainSealJobs(env, now + 10_000_000, 5, fakeSend)).toMatchObject({ scanned: 0 });
  }
});

it('uses partial indexes on hosting_seal_jobs for all queue drain and owner visibility queries (EXPLAIN QUERY PLAN)', async () => {
  const explain = async (sql: string, binds: unknown[]) => {
    const res = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...binds).all<{ detail: string }>();
    return res.results.map((r) => r.detail).join(' | ');
  };

  const duePlan = await explain(
    "SELECT version_id FROM hosting_seal_jobs WHERE state='queued' AND next_attempt_at<=? ORDER BY next_attempt_at LIMIT ?",
    [Date.now(), 5],
  );
  expect(duePlan).toContain('hosting_seal_jobs_due');
  expect(duePlan).not.toContain('SCAN hosting_seal_jobs');

  const sourcePlan = await explain(
    "SELECT source_role_id,version_id,expected_epoch,created_at FROM hosting_seal_jobs WHERE provider='arkolink' AND source_role_id=? AND state='queued' ORDER BY created_at DESC LIMIT 1",
    ['role-1'],
  );
  expect(sourcePlan).toContain('hosting_seal_jobs_source_queued');
  expect(sourcePlan).not.toContain('SCAN hosting_seal_jobs');

  const batchPlan = await explain(
    "SELECT source_role_id,version_id,expected_epoch,created_at FROM hosting_seal_jobs WHERE provider='arkolink' AND state='queued' AND source_role_id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC",
    [JSON.stringify(['role-1', 'role-2'])],
  );
  expect(batchPlan).toContain('hosting_seal_jobs_source_queued');
  expect(batchPlan).not.toContain('SCAN hosting_seal_jobs');
});

it('delivers seal failure alert via real workerd fetch (rejects 3xx without following, counts error/sent without URL leak)', async () => {
  await makeMember(10003);
  const sourceRoleId = 'async-workerd-alert';
  const { headers } = setupAsyncAuthorEnv(sourceRoleId, 10003);
  const { submitJson, settleInitialHoldAndReset } = await submitAndHoldQueued(sourceRoleId, headers);
  await settleInitialHoldAndReset();
  const { versionId } = submitJson;

  const webhookPath = '/api/webhooks/777000333/secret-seal-workerd-token';
  const webhookUrl = `https://discord.com${webhookPath}`;
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const replies = [
    new Response(null, { status: 302, headers: { Location: 'https://evil.example/steal' } }),
    new Response(null, { status: 204 }),
  ];
  let seenRequests = 0;
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    // Real workerd Request constructor rejects redirect:"error" before any network I/O.
    const req = new Request(input, init);
    expect(req.url).toBe(webhookUrl);
    expect(req.redirect).toBe('manual');
    seenRequests++;
    return replies.shift()!;
  });
  try {
    const envWithWebhook = { ...env, SEAL_FAILURE_DISCORD_WEBHOOK: webhookUrl };

    // 1. 第 3 次重試觸發告警，回 302 視為失敗、不跟轉、記 error、log 不洩漏 webhook 網址
    await env.DB.prepare('UPDATE hosting_seal_jobs SET attempts = 2 WHERE version_id = ?').bind(versionId).run();
    vi.spyOn(hostGateway, 'sealManaged').mockRejectedValueOnce(new HttpError(503, 'upstream_down'));
    const t1 = Date.now() + SEAL_JOB_LEASE_MS;
    expect(await processSealJob(envWithWebhook, versionId, t1)).toBe('retry');
    expect(seenRequests).toBe(1);
    expect(warnSpy).toHaveBeenCalled();
    expect(warnSpy.mock.calls.flat().join(' ')).not.toContain('secret-seal-workerd-token');
    expect(warnSpy.mock.calls.flat().join(' ')).not.toContain('discord.com');
    const after302 = await env.DB.prepare('SELECT alerted_at FROM hosting_seal_jobs WHERE version_id = ?').bind(versionId).first<{ alerted_at: number | null }>();
    expect(after302?.alerted_at).toBeNull();

    // 2. 第 4 次重試因尚未送達（alerted_at IS NULL），再發告警收到 204 成功
    vi.spyOn(hostGateway, 'sealManaged').mockRejectedValueOnce(new HttpError(503, 'upstream_down'));
    const t2 = t1 + SEAL_JOB_BASE_RETRY_MS * 100;
    expect(await processSealJob(envWithWebhook, versionId, t2)).toBe('retry');
    expect(seenRequests).toBe(2);
    const after204 = await env.DB.prepare('SELECT alerted_at FROM hosting_seal_jobs WHERE version_id = ?').bind(versionId).first<{ alerted_at: number | null }>();
    expect(after204?.alerted_at).toBe(t2);

    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_hosting_seal_queue_total{operation="alert",outcome="error"} 1');
    expect(metrics).toContain('hearthroom_hosting_seal_queue_total{operation="alert",outcome="sent"} 1');
  } finally {
    fetchSpy.mockRestore();
    warnSpy.mockRestore();
  }
});
