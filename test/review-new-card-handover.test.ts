import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { enrollWorkAccess, workPolicyGateway } from '../src/work-policy';
import { opsMetrics } from '../src/ops-metrics';
import { readSealedForReview } from '../src/review-snapshot';
import { upstream } from '../src/upstream';
import { legacyPolicyFixture, restoreLegacyPolicyFixture } from './work-policy-fixture';
import { bearer, identities, makeReviewer, ratingBody, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, rolesOnMainSite } from './helpers';

beforeEach(async () => {
  await resetDb();
  legacyPolicyFixture();
  identities({ author: 10001, reviewer: 20001, other: 20002, outsider: 20003 });
  rolesOnMainSite({ roleId: 'role-1', authorNumId: 10001 });
  reviewUpstream();
  reviewOn();
  await makeReviewer(20001);
  await makeReviewer(20002);
});
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); reviewOff(); restoreLegacyPolicyFixture(); });

const json = async (res: Response) => (await res.json()) as any;
const post = (path: string, token: string, body: unknown = {}) => SELF.fetch(`https://c.test${path}`, { method: 'POST', headers: { ...bearer(token), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** 作者送審（首次或更新），回這張單的編號 */
async function submit(adult = false): Promise<string> {
  const res = await post('/v1/cards', 'author', { roleId: 'role-1', ...ratingBody(adult), operationId: crypto.randomUUID() });
  expect([200, 201]).toContain(res.status);
  return (await env.DB.prepare('SELECT id FROM review_submissions ORDER BY rowid DESC LIMIT 1').first<{ id: string }>())!.id;
}
async function humanDecide(id: string, verdict: 'approve' | 'reject') {
  const claim = await post(`/v1/review/${id}/claim`, 'reviewer');
  const { generation } = await json(claim);
  const res = await post(`/v1/review/${id}/stamp`, 'reviewer', { verdict, note: verdict === 'reject' ? '開場需要讓角色提出一件事。' : '', generation, ...(verdict === 'reject' ? { reasons: ['opening.no_reply_hook'] } : {}) });
  expect(res.status, await res.clone().text()).toBe(200);
}
/** 已上架的卡，作者送了一次更新：回 { first, update } */
async function liveCardWithUpdate(opts: { adultUpdate?: boolean } = {}) {
  const first = await submit();
  await humanDecide(first, 'approve');
  expect((await post('/v1/cards/role-1/edit', 'author')).status).toBe(200);
  rolesOnMainSite({ roleId: 'role-1', authorNumId: 10001, name: 'New name' });
  const update = await submit(opts.adultUpdate);
  return { first, update };
}

const get = (path: string, token = 'reviewer') => SELF.fetch(`https://c.test/v1/review${path}`, { headers: bearer(token) });

it('大型封存更新單以分段回應提供完整審核詳情', async () => {
  const { update } = await liveCardWithUpdate();
  expect((await post(`/v1/review/${update}/claim`, 'reviewer')).status).toBe(200);
  const revision = (await env.DB.prepare('SELECT source_role_id FROM review_submissions WHERE id=?')
    .bind(update).first<{ source_role_id: string }>())!.source_role_id;
  vi.spyOn(upstream, 'readSealedForReview').mockImplementation((bindings, roleId, provider) =>
    readSealedForReview({ ...bindings, HOSTING_SERVICE_KEY: 'synthetic-review-key' }, roleId, provider));

  const encode = new TextEncoder();
  const replace = '合成規則🙂'.repeat(10_000);
  const bookId = 'synthetic-book';
  const fixed = {
    [`/role/detail?roleId=${revision}`]: { roleName: '合成大卡', roleDetailDesc: '合成設定', roleTag: ['Roleplay'] },
    [`/worldbook/bindings?roleId=${revision}`]: { bindings: [{ worldbookId: bookId }] },
    [`/worldbook/detail?worldbookId=${bookId}`]: { name: '合成世界書' },
    [`/worldbook/entry/list?worldbookId=${bookId}`]: {
      entries: Array.from({ length: 380 }, (_, index) => ({ name: `entry-${index}`, content: '合成詞條', keywords: ['fixture'] })),
    },
  };
  function* sealedBody() {
    yield `{"responses":${JSON.stringify(fixed).slice(0, -1)},${JSON.stringify(`/role/author-asset?roleId=${revision}`)}:{"rules":[`;
    for (let index = 0; index < 182; index++) {
      if (index) yield ',';
      yield JSON.stringify({ id: String(index), find: 'fixture', replace });
    }
    yield '],"mountLayer":"over"}}}';
  }
  const fetchBefore = globalThis.fetch;
  let sealedReads = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (!String(input).endsWith(`/hosting/revisions/${revision}/review`)) return fetchBefore(input, init);
    sealedReads++;
    const pieces = sealedBody();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const piece = pieces.next();
        if (piece.done) controller.close();
        else controller.enqueue(encode.encode(piece.value));
      },
    });
    const response = new Response(stream, { headers: { 'Content-Type': 'application/json' } });
    // A complete body read is the production memory failure mode. Exercise a
    // real 29 MB stream without letting the old path kill the test isolate.
    vi.spyOn(response, 'json').mockRejectedValue(new RangeError('synthetic full-body memory limit'));
    return response;
  });
  const outsider = await get(`/${update}/detail`, 'outsider');
  expect(outsider.status).toBe(403);
  expect(sealedReads).toBe(0);
  const response = await get(`/${update}/detail`);
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toContain('application/json');
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');

  const decoder = new TextDecoder();
  const reader = response.body!.getReader();
  let bytes = 0;
  let largestChunk = 0;
  let suffix = '';
  let replacementCount = 0;
  const pattern = '"find":"fixture"';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    largestChunk = Math.max(largestChunk, value.byteLength);
    const chunk = suffix + decoder.decode(value, { stream: true });
    replacementCount += chunk.split(pattern).length - 1;
    // Retain only a partial prefix that might complete in the next chunk.
    suffix = '';
    for (let i = pattern.length - 1; i > 0; i--) {
      if (chunk.endsWith(pattern.slice(0, i))) { suffix = pattern.slice(0, i); break; }
    }
  }
  expect(sealedReads).toBe(1);
  expect(bytes).toBeGreaterThan(50_000_000);
  expect(largestChunk).toBeLessThan(1024 * 1024);
  expect(replacementCount).toBe(364);
  expect(await opsMetrics(env.DB)).toContain('hearthroom_review_detail_load_total{operation="sealed",outcome="success"} 1\n');
}, 60_000);

it('一般作者無法存取，新卡可轉人工、重試、領取、駁回，兩個分頁張數一致', async () => {
  const id = await submit();
  expect((await get('/queue?tab=new', 'outsider')).status).toBe(403);
  const { generation } = await json(await post(`/v1/review/${id}/claim?lane=new`, 'reviewer'));
  const path = `/v1/review/${id}/transfer-to-manual`;
  expect((await post(path, 'outsider', { generation, reason: '請複核' })).status).toBe(403);
  expect((await post(path, 'reviewer', { generation, reason: ' ' })).status).toBe(400);
  expect((await post(path, 'other', { generation, reason: '請複核' })).status).toBe(409);
  const first = await post(path, 'reviewer', { generation, reason: '請複核' });
  expect(first.status, await first.clone().text()).toBe(200);
  expect(await json(first)).toMatchObject({ id, lane: 'manual' });
  expect((await post(path, 'reviewer', { generation, reason: '請複核' })).status).toBe(200);
  expect((await post(path, 'reviewer', { generation, reason: '改寫原操作' })).status).toBe(409);
  expect((await post(`/v1/review/${id}/stamp?lane=new`, 'reviewer', { generation, verdict: 'approve' })).status).toBe(409);
  expect(await json(await get('/queue?tab=new'))).toMatchObject({ items: [], counts: { new: 0, manual: 1, updates: 0, dropped: 0 } });
  expect(await json(await get('/queue?tab=manual'))).toMatchObject({ items: [{ id, manualReview: { reason: '請複核' } }] });
  const before = await env.DB.prepare("SELECT status, claimed_by FROM review_submissions WHERE id=?").bind(id).first();
  expect(before).toEqual({ status: 'pending', claimed_by: null });
  const { n } = (await env.DB.prepare("SELECT count(*) AS n FROM audit_log WHERE action='review_manual_handover'").first<{ n: number }>())!;
  expect(n).toBe(1);
  await humanDecide(id, 'reject');
  expect(await json(await get('/queue?tab=manual'))).toMatchObject({ items: [], counts: { new: 0, manual: 0, updates: 0, dropped: 0 } });
  const metrics = await opsMetrics(env.DB);
  for (const outcome of ['ai_handover', 'manual', 'rejected']) {
    expect(metrics).toContain(`hearthroom_review_new_card_route_total{operation="route",outcome="${outcome}"} 1\n`);
  }
});

it('轉出、退回、再次轉入各有操作稽核，已退回的轉入重試不改去向', async () => {
  const id = await submit();
  const { generation } = await json(await post(`/v1/review/${id}/claim`, 'reviewer'));
  const inPath = `/v1/review/${id}/transfer-to-manual`;
  const outPath = `/v1/review/${id}/return-to-new`;
  const input = { generation, reason: '請人工複核' };
  const result = await json(await post(inPath, 'reviewer', input));
  expect(result.manualReview.transferId).toBe(generation);
  await env.DB.prepare(`INSERT INTO reviewers(member_id,granted_at,granted_by)
    SELECT member_id,1,'test' FROM member_identities WHERE provider='arkolink' AND external_id='10001'`).run();
  expect(await json(await get('/queue?tab=manual', 'author'))).toMatchObject({items: []});
  expect((await post(`/v1/review/${id}/claim`, 'author')).status).toBe(403);
  expect((await post(outPath, 'author', { transferId: generation })).status).toBe(403);
  expect((await get(`/${id}/detail`, 'author')).status).toBe(403);
  expect((await post(`/v1/review/${id}/drop`, 'author')).status).toBe(403);
  expect((await post(outPath, 'other', { transferId: generation })).status).toBe(200);
  expect((await post(outPath, 'other', { transferId: generation })).status).toBe(200);
  expect((await post(inPath, 'reviewer', input)).status).toBe(200);
  expect(await json(await get('/queue?tab=new'))).toMatchObject({ items: [{ id }], counts: { new: 1, manual: 0 } });
  const { card_id } = (await env.DB.prepare("SELECT card_id FROM review_submissions WHERE id=?").bind(id).first<{card_id: number}>())!;
  const cardHistory = (token: string) => SELF.fetch(`https://c.test/v1/moderation/cards/${card_id}`, {headers: bearer(token)});
  expect((await cardHistory('outsider')).status).toBe(403);
  const history = await cardHistory('reviewer');
  expect(history.status).toBe(200);
  expect(await json(history)).toMatchObject({events: expect.arrayContaining([
    expect.objectContaining({action:'review_manual_handover', actor: expect.any(String), at: expect.any(Number), reason:input.reason}),
    expect.objectContaining({action:'review_manual_return', actor: expect.any(String), at: expect.any(Number)}),
  ])});
  const authorHistory = await cardHistory('author');
  expect(authorHistory.status).toBe(200);
  expect((await json(authorHistory)).events.filter((event: {action: string}) => event.action.startsWith('review_manual_'))).toEqual([]);
  const next = await json(await post(`/v1/review/${id}/claim?lane=new`, 'reviewer'));
  expect(next.generation).not.toBe(generation);
  expect((await post(inPath, 'reviewer', { ...input, generation: next.generation })).status).toBe(200);
  expect((await post(outPath, 'reviewer', { transferId: generation })).status).toBe(409);
});

it('未過審的重送可由 CLI 新卡路徑領取、查看和轉交人工', async () => {
  const first = await submit();
  await humanDecide(first, 'reject');
  rolesOnMainSite({ roleId: 'role-1', authorNumId: 10001, name: 'Revised after rejection' });
  const resubmission = await submit();
  expect(await json(await get('/queue?tab=new&lane=new'))).toMatchObject({
    items: [{ id: resubmission, type: 'resubmit', attempt: 2 }], counts: { new: 1, updates: 0 },
  });
  const claim = await post(`/v1/review/${resubmission}/claim?lane=new`, 'reviewer');
  expect(claim.status).toBe(200);
  const { generation } = await json(claim);
  expect((await get(`/${resubmission}/detail?lane=new`)).status).toBe(200);
  expect((await post(`/v1/review/${resubmission}/transfer-to-manual`, 'reviewer', { generation, reason: '請複核' })).status).toBe(200);
  expect(await json(await get('/queue?tab=manual'))).toMatchObject({
    items: [{ id: resubmission, type: 'resubmit', attempt: 2 }], counts: { new: 0, manual: 1, updates: 0 },
  });
});

it('已通過的卡更新遭駁回再送仍在更新，CLI 新卡路徑不可領取', async () => {
  const { update } = await liveCardWithUpdate();
  await humanDecide(update, 'reject');
  rolesOnMainSite({ roleId: 'role-1', authorNumId: 10001, name: 'Revised update' });
  const resubmission = await submit();
  expect(await json(await get('/queue?tab=updates'))).toMatchObject({
    items: [{ id: resubmission, type: 'resubmit', attempt: 3 }], counts: { new: 0, updates: 1 },
  });
  expect((await post(`/v1/review/${resubmission}/claim?lane=new`, 'reviewer')).status).toBe(409);
  const { generation } = await json(await post(`/v1/review/${resubmission}/claim`, 'reviewer'));
  expect(generation).toBeTruthy();
  expect((await get(`/${resubmission}/detail?lane=new`)).status).toBe(409);
  expect((await post(`/v1/review/${resubmission}/transfer-to-manual`, 'reviewer', { generation, reason: '請複核' })).status).toBe(409);
  expect((await post(`/v1/review/${resubmission}/stamp?lane=new`, 'reviewer', { generation, verdict: 'approve' })).status).toBe(409);
});


it('受管核准的暫時同步失敗允許同一審核員與世代恢復', async () => {
  await submit();
  expect((await post('/v1/cards/role-1/edit', 'author')).status).toBe(200);
  const work = (await env.DB.prepare("SELECT id, member_id FROM works").first<{ id: string; member_id: string }>())!;
  const privateState = { workId: work.id, sourceRoleId: 'role-1', access: 'private' as const, restriction: 'none' as const, epoch: 1, state: 'complete' as const, operationId: '', replayed: false };
  vi.spyOn(workPolicyGateway, 'change').mockImplementation(async (_env, _provider, _source, cmd) => ({
    ...privateState, operationId: cmd.operationId, state: cmd.action === 'prepare' ? 'prepared' : 'complete',
  }));
  const state = vi.spyOn(workPolicyGateway, 'state').mockResolvedValue(privateState);
  vi.spyOn(workPolicyGateway, 'operation').mockResolvedValue(null);
  const commit = vi.spyOn(workPolicyGateway, 'commit').mockRejectedValueOnce(new Error('fixture timeout'));
  commit.mockImplementation(async (_env, _provider, _source, _work, operationId) => {
    const published = { ...privateState, operationId, access: 'public' as const, epoch: 2 };
    state.mockResolvedValue(published);
    return published;
  });
  await enrollWorkAccess(env, { memberId: work.member_id, roleId: 'role-1', operationId: crypto.randomUUID(), access: 'private', token: 'author' });
  const id = await submit();
  const { generation } = await json(await post(`/v1/review/${id}/claim?lane=new`, 'reviewer'));
  const path = `/v1/review/${id}/stamp?lane=new`;
  const decision = { generation, verdict: 'approve' };
  expect((await post(path, 'reviewer', decision)).status).toBe(503);
  expect((await get(`/${id}/detail?lane=new`)).status).toBe(200);
  expect((await post(path, 'other', decision)).status).toBe(409);
  expect((await post(path, 'reviewer', { ...decision, generation: 'wrong' })).status).toBe(409);
  expect((await post(path, 'reviewer', decision)).status).toBe(200);
  expect((await post(path, 'reviewer', decision)).status).toBe(200);
  expect(await env.DB.prepare('SELECT count(*) AS n FROM review_stamps WHERE submission_id=?').bind(id).first()).toEqual({ n: 1 });
  expect(await opsMetrics(env.DB)).toContain('hearthroom_review_new_card_route_total{operation="route",outcome="approved"} 1\n');
});
