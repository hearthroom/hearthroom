import { env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GENERAL_RATING, identities, makeMember, resetDb, restoreUpstream, role, rolesOnMainSite } from './helpers';
import { legacyPolicyFixture } from './work-policy-fixture';
import { beginHostedEdit, submitHosted } from '../src/hosting';
import { claim, stamp } from '../src/review';
import { finalizeManagedReview } from '../src/work-publication';
import { enrollWorkAccess, workPolicyGateway } from '../src/work-policy';
import { opsMetrics } from '../src/ops-metrics';
import { HttpError } from '../src/types';
import { getCard } from '../src/cards';
import { reconcileWorkAccess } from '../src/work-reconcile';
import { readOwnerVisibility } from '../src/work-sharing';

const updateNote = '新增第二章劇情以及全新分支結局';
const source = 'managed-update-fixture';
let author: string;
let follower: string;

beforeEach(async () => {
  await resetDb();
  identities({ owner: 11001 });
  rolesOnMainSite({ roleId: source, authorNumId: 11001 });
  legacyPolicyFixture();
  author = await makeMember(11001);
  follower = await makeMember(21001);
});
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

async function submit(updateKind: 'minor' | 'major' = 'minor', expectedVisibility?: { policyRevision: string; approvalRevision: string }) {
  return submitHosted(env, {
    memberId: author, account: 11001, role: role({ roleId: source, authorNumId: 11001 }),
    token: 'owner', rating: GENERAL_RATING, operationId: crypto.randomUUID(), now: Date.now(),
    updateKind, expectedVisibility, ...(updateKind === 'major' ? { updateNote } : {}),
  });
}
async function submissionId(version: string) {
  const row = await env.DB.prepare('SELECT submission_id FROM hosting_versions WHERE version_id=?')
    .bind(version).first<{ submission_id: string }>();
  expect(row).not.toBeNull();
  return row!.submission_id;
}
async function approve(id: string, reviewer = 'managed-reviewer') {
  await claim(env.DB, id, reviewer, Date.now());
  return stamp(env.DB, { submissionId: id, memberId: reviewer, verdict: 'approve', note: '', now: Date.now() }, env);
}
async function fixture() {
  const initial = await submit();
  const first = await submissionId(initial.versionId);
  await approve(first, 'initial-reviewer-a');
  await enrollWorkAccess(env, { memberId: author, roleId: source, operationId: crypto.randomUUID(), access: 'public', token: 'owner' });
  const card = await env.DB.prepare('SELECT id FROM cards WHERE source_role_id=?').bind(source).first<{ id: number }>();
  await env.DB.prepare('INSERT INTO member_follows VALUES(?,?,?)').bind(follower, author, Date.now()).run();
  // One recipient is both following and collecting: publication must still notify once.
  await env.DB.prepare('INSERT INTO member_favorites VALUES(?,?,?)').bind(follower, card!.id, Date.now()).run();
  const update = await submit('major');
  return { initial, update, id: await submissionId(update.versionId), cardId: card!.id };
}
const event = (version: string) => env.DB.prepare('SELECT state,published_at FROM card_update_events WHERE version_id=?')
  .bind(version).first<{ state: string; published_at: number | null }>();
const updateNotices = () => env.DB.prepare("SELECT member_id,extra FROM community_notifications WHERE kind='followed_work' AND json_extract(extra,'$.event')='update'")
  .all<{ member_id: string; extra: string }>();
const queued = () => env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='card_update' AND operation='publish' AND outcome='queued'")
  .first<{ value: number }>();

const publicationFence = (workId: string) => env.DB.prepare(
  'SELECT epoch,access,restriction,sync_state,sync_operation_id FROM managed_work_access WHERE work_id=?',
).bind(workId).first();
const permit = (version: string) => env.DB.prepare('SELECT operation_id,state FROM work_publication_permits WHERE version_id=?')
  .bind(version).first<{ operation_id: string; state: string }>();

it('projects current Harbor access after a refused commit and lets the author resubmit and publish', async () => {
  const f = await fixture();
  const before = (await workPolicyGateway.state(env, 'arkolink', source))!;
  // Harbor advanced after the permit was prepared. Its real fixture CAS now refuses commit.
  const current = await workPolicyGateway.change(env, 'arkolink', source, {
    action: 'private', workId: f.update.workId, operationId: crypto.randomUUID(), expectedEpoch: before.epoch,
  });
  await expect(approve(f.id)).rejects.toThrow('visibility_operation_conflict');
  expect(await publicationFence(f.update.workId)).toEqual({
    epoch: current.epoch, access: 'private', restriction: current.restriction, sync_state: 'complete', sync_operation_id: null,
  });
  expect(await permit(f.update.versionId)).toMatchObject({ state: 'conflict' });
  expect(await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(f.id).first())
    .toEqual({ status: 'superseded' });
  expect(await event(f.update.versionId)).toBeNull();
  expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_operations_total{operation="publish",outcome="conflict"} 1');

  const { workVisibility } = await readOwnerVisibility(env, source, 'owner', await getCard(env.DB, source, 'arkolink'));
  expect(workVisibility.syncState).toBe('complete');
  expect(workVisibility.actions).toContain('submit_review');
  const retry = await submit('minor', {
    policyRevision: workVisibility.policyRevision, approvalRevision: workVisibility.approvalRevision,
  });
  expect(retry.versionId).not.toBe(f.update.versionId);
  expect((await approve(await submissionId(retry.versionId), 'retry-reviewer')).submission.status).toBe('approved');
  expect(await permit(retry.versionId)).toMatchObject({ state: 'published' });
  expect(await env.DB.prepare('SELECT approved_version_id FROM cards WHERE id=?').bind(f.cardId).first())
    .toEqual({ approved_version_id: retry.versionId });
});

it('keeps the original review recoverable when Harbor refuses commit but policy readback fails', async () => {
  const f = await fixture();
  const before = (await workPolicyGateway.state(env, 'arkolink', source))!;
  await workPolicyGateway.change(env, 'arkolink', source, {
    action: 'private', workId: f.update.workId, operationId: crypto.randomUUID(), expectedEpoch: before.epoch,
  });
  vi.spyOn(workPolicyGateway, 'state').mockRejectedValueOnce(new Error('Synthetic policy read unavailable'));
  await expect(approve(f.id)).rejects.toThrow('visibility_sync_pending');
  expect(await permit(f.update.versionId)).toMatchObject({ state: 'prepared' });
  expect(await publicationFence(f.update.workId)).toMatchObject({
    epoch: before.epoch, sync_state: 'changing', sync_operation_id: (await permit(f.update.versionId))!.operation_id,
  });
  expect(await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(f.id).first())
    .toEqual({ status: 'pending' });

  await reconcileWorkAccess(env);
  expect(await permit(f.update.versionId)).toMatchObject({ state: 'conflict' });
  expect(await publicationFence(f.update.workId)).toMatchObject({ sync_state: 'complete', sync_operation_id: null });
});

it('waits for Harbor policy readback to catch up to a successful commit receipt', async () => {
  const f = await fixture();
  const before = (await workPolicyGateway.state(env, 'arkolink', source))!;
  const commit = vi.spyOn(workPolicyGateway, 'commit');
  vi.spyOn(workPolicyGateway, 'state').mockResolvedValueOnce(before);
  await expect(approve(f.id)).rejects.toThrow('visibility_sync_pending');
  expect(await permit(f.update.versionId)).toMatchObject({ state: 'prepared' });
  expect(await publicationFence(f.update.workId)).toMatchObject({ epoch: before.epoch, sync_state: 'changing' });

  await reconcileWorkAccess(env);
  expect(commit).toHaveBeenCalledTimes(1);
  expect(await permit(f.update.versionId)).toMatchObject({ state: 'published' });
});

it('preserves a newer fence taken while a publication conflict is being read back', async () => {
  const f = await fixture();
  const current = (await workPolicyGateway.state(env, 'arkolink', source))!;
  const newerOperation = crypto.randomUUID();
  vi.spyOn(workPolicyGateway, 'commit').mockRejectedValueOnce(new HttpError(409, 'visibility_operation_conflict'));
  vi.spyOn(workPolicyGateway, 'state').mockImplementationOnce(async () => {
    await env.DB.prepare('UPDATE managed_work_access SET sync_operation_id=? WHERE work_id=?').bind(newerOperation, f.update.workId).run();
    return current;
  });

  await expect(approve(f.id)).rejects.toThrow('visibility_operation_conflict');
  expect(await publicationFence(f.update.workId)).toMatchObject({ epoch: current.epoch, sync_state: 'changing', sync_operation_id: newerOperation });
  expect(await permit(f.update.versionId)).toMatchObject({ state: 'conflict' });
});

it('returns the settled 409 to both finalizers of the same permit', async () => {
  const f = await fixture();
  const before = (await workPolicyGateway.state(env, 'arkolink', source))!;
  await workPolicyGateway.change(env, 'arkolink', source, {
    action: 'private', workId: f.update.workId, operationId: crypto.randomUUID(), expectedEpoch: before.epoch,
  });
  let signalCommit!: () => void;
  const reachedCommit = new Promise<void>(resolve => { signalCommit = resolve; });
  let resume!: () => void;
  const held = new Promise<void>(resolve => { resume = resolve; });
  const commit = workPolicyGateway.commit;
  vi.spyOn(workPolicyGateway, 'commit').mockImplementationOnce(async (...args) => {
    signalCommit();
    await held;
    return commit(...args);
  });
  const first = expect(approve(f.id)).rejects.toThrow('visibility_operation_conflict');
  await reachedCommit;
  try {
    await expect(finalizeManagedReview(env, f.id)).rejects.toThrow('visibility_operation_conflict');
  } finally {
    resume();
  }
  await first;
  expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_operations_total{operation="publish",outcome="conflict"} 1');
});

it('reserves before Provider commit and recovers its lost reply without publishing twice', async () => {
  const f = await fixture();
  const commitAtProvider = workPolicyGateway.commit;
  const commit = vi.spyOn(workPolicyGateway, 'commit').mockImplementation(async (...args) => {
    expect(await event(f.update.versionId)).toEqual({ state: 'reserved', published_at: null });
    expect((await updateNotices()).results).toHaveLength(0);
    expect(await env.DB.prepare('SELECT approved_version_id FROM cards WHERE id=?').bind(f.cardId).first())
      .toEqual({ approved_version_id: f.initial.versionId });
    // The Provider did commit. Only the response disappears; its operation readback survives.
    await commitAtProvider(...args);
    throw new Error('Synthetic reply lost after Provider commit');
  });
  await expect(approve(f.id)).rejects.toThrow('visibility_sync_pending');
  expect(commit).toHaveBeenCalledTimes(1);
  expect(await event(f.update.versionId)).toEqual({ state: 'reserved', published_at: null });
  expect(await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(f.id).first())
    .toEqual({ status: 'pending' });
  expect(await queued()).toBeNull();
  expect((await updateNotices()).results).toHaveLength(0);

  const recovered = await stamp(env.DB, { submissionId: f.id, memberId: 'managed-reviewer', verdict: 'approve', note: '', now: Date.now() }, env);
  expect(recovered.submission.status).toBe('approved');
  expect(commit).toHaveBeenCalledTimes(1);
  expect(await event(f.update.versionId)).toEqual({ state: 'published', published_at: expect.any(Number) });
  expect(await env.DB.prepare('SELECT approved_version_id,last_public_version_id FROM cards WHERE id=?').bind(f.cardId).first())
    .toEqual({ approved_version_id: f.update.versionId, last_public_version_id: f.update.versionId });
  expect((await updateNotices()).results).toEqual([{ member_id: follower, extra: expect.any(String) }]);
  expect(JSON.parse((await updateNotices()).results[0].extra)).toEqual({ event: 'update', note: updateNote, version: f.update.versionId });
  expect(await queued()).toEqual({ value: 1 });
  expect(await opsMetrics(env.DB)).toContain('hearthroom_card_update_notifications_total{operation="publish",outcome="queued"} 1');

  await finalizeManagedReview(env, f.id);
  await finalizeManagedReview(env, f.id);
  expect(commit).toHaveBeenCalledTimes(1);
  expect((await updateNotices()).results).toHaveLength(1);
  expect(await queued()).toEqual({ value: 1 });
  expect((await env.DB.prepare("SELECT COUNT(*) n FROM card_update_events WHERE work_id=? AND state='published'").bind(f.update.workId).first<{ n: number }>())?.n).toBe(1);
});

it('rechecks a cooldown acquired after submission before calling Provider commit', async () => {
  const f = await fixture();
  // Admission was allowed, but another publication has consumed the cooldown before this review finishes.
  await env.DB.prepare("INSERT INTO card_update_events(version_id,work_id,state,reserved_at,published_at) VALUES(?,?,'published',?,?)")
    .bind(f.initial.versionId, f.update.workId, Date.now(), Date.now()).run();
  const commit = vi.spyOn(workPolicyGateway, 'commit');
  await expect(approve(f.id)).rejects.toThrow('update_notification_cooldown');
  expect(commit).not.toHaveBeenCalled();
  expect(await event(f.update.versionId)).toBeNull();
  expect(await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(f.id).first()).toEqual({ status: 'pending' });
  expect(await env.DB.prepare('SELECT approved_version_id FROM cards WHERE id=?').bind(f.cardId).first())
    .toEqual({ approved_version_id: f.initial.versionId });
  expect((await updateNotices()).results).toHaveLength(0);
  expect(await queued()).toBeNull();
  expect(await opsMetrics(env.DB)).toContain('hearthroom_card_update_notifications_total{operation="admission",outcome="cooldown"} 1');
});

it.each(['cancel', 'superseded'] as const)('clears a reserved intent and never notifies after %s', async mode => {
  const f = await fixture();
  const commitAtProvider = workPolicyGateway.commit;
  const commit = vi.spyOn(workPolicyGateway, 'commit').mockRejectedValueOnce(new Error('Synthetic Provider unavailable'));
  await expect(approve(f.id)).rejects.toThrow('visibility_sync_pending');
  expect(await event(f.update.versionId)).toEqual({ state: 'reserved', published_at: null });

  if (mode === 'cancel') {
    await beginHostedEdit(env.DB, author, source, Date.now(), 'arkolink', env);
    expect(await env.DB.prepare('SELECT state FROM work_publication_permits WHERE version_id=?').bind(f.update.versionId).first())
      .toEqual({ state: 'cancelled' });
  } else {
    commit.mockImplementation(commitAtProvider);
    const current = await workPolicyGateway.state(env, 'arkolink', source);
    vi.spyOn(workPolicyGateway, 'state').mockResolvedValue({ ...current!, epoch: current!.epoch + 2, access: 'private' });
    await expect(finalizeManagedReview(env, f.id)).rejects.toThrow('visibility_operation_conflict');
    expect(await env.DB.prepare('SELECT state FROM work_publication_permits WHERE version_id=?').bind(f.update.versionId).first())
      .toEqual({ state: 'conflict' });
  }
  expect(await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(f.id).first()).toEqual({ status: 'superseded' });
  expect(await event(f.update.versionId)).toBeNull();
  const calls = commit.mock.calls.length;
  await expect(finalizeManagedReview(env, f.id)).rejects.toThrow('visibility_operation_conflict');
  expect(commit).toHaveBeenCalledTimes(calls);
  expect((await updateNotices()).results).toHaveLength(0);
  expect(await queued()).toBeNull();
  expect(await env.DB.prepare('SELECT approved_version_id FROM cards WHERE id=?').bind(f.cardId).first())
    .toEqual({ approved_version_id: f.initial.versionId });
});

it('publishes consecutive exempt managed versions and replays the second without duplicate effects',async()=>{
  const f=await fixture();
  await approve(f.id);
  await env.DB.prepare("INSERT INTO card_update_cooldown_exempt VALUES(?,?,'Synthetic author request')").bind(f.update.workId,Date.now()).run();
  const next=await submit('major');
  const id=await submissionId(next.versionId);
  expect((await approve(id,'next-reviewer')).submission.status).toBe('approved');
  await finalizeManagedReview(env,id);await finalizeManagedReview(env,id);
  expect((await updateNotices()).results).toHaveLength(2);
  expect(await queued()).toEqual({value:2});
  expect(await event(next.versionId)).toEqual({state:'published',published_at:expect.any(Number)});
  expect((await env.DB.prepare("SELECT COUNT(*) n FROM card_update_events WHERE work_id=? AND state='published'").bind(f.update.workId).first<{n:number}>())?.n).toBe(2);
});

it('seeks single-card review history by direct and hosted source without changing the author projection', async () => {
  const now = Date.now();
  await env.DB.prepare(`WITH RECURSIVE fixture(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM fixture WHERE x<1800)
    INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at)
    SELECT 'unrelated-'||x,100000+x,'arkolink','unrelated-source-'||x,'first','approved',? FROM fixture`).bind(now + 100).run();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,submitted_at,note)
      VALUES ('direct-approved',100001,'arkolink',?,'first','approved',?,''),
             ('direct-pending',100001,'arkolink',?,'re','pending',?,''),
             ('hosted-rejected',100001,'arkolink','old-hosted-source','re','rejected',?,'fixture note'),
             ('other-provider',100001,'retired',?,'re','approved',?,'')`)
      .bind(source, now - 1, source, now, now, source, now + 2),
    env.DB.prepare(`INSERT INTO hosting_versions
      (version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,submission_id,state,created_at)
      VALUES ('linked-legacy-review','fixture-work',?,'fixture-op',?,'arkolink',100001,'hosted-rejected','rejected',?)`).bind(author, source, now),
  ]);
  const plans = new Map<string, string[]>();
  const reads = new Map<string, number>();
  const db = new Proxy(env.DB, { get(target, key) {
    if (key === 'prepare') return (sql: string) => {
      const name = sql.includes('s.approve_suggestions') ? 'latest' : sql.includes('AS ever_public') ? 'history' : null;
      if (!name) return target.prepare(sql);
      return { bind: (...values: unknown[]) => ({
        first: async () => {
          const plan = await target.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...values).all<{ detail: string }>();
          const result = await target.prepare(sql).bind(...values).all();
          plans.set(name, plan.results.map(row => row.detail));
          reads.set(name, result.meta.rows_read);
          return result.results[0] ?? null;
        },
      }) };
    };
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } }) as D1Database;
  const { workVisibility } = await readOwnerVisibility({ ...env, DB: db }, source, 'owner', null);
  expect(workVisibility).toMatchObject({ review: 'rejected', everPublic: true, reviewNote: 'fixture note', reviewId: 'hosted-rejected' });
  console.log('Owner review reads and plans', [...reads], [...plans]);
  expect(reads.size).toBe(2);
  expect([...reads.values()].reduce((sum, n) => sum + n, 0)).toBeLessThan(100);
});
