import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legacyPolicyFixture, restoreLegacyPolicyFixture } from './work-policy-fixture';
import { bearer, identities, makeReviewer, ratingBody, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, rolesOnMainSite } from './helpers';
import { opsMetrics } from '../src/ops-metrics';
import { FAST_TRACK_ACTOR, fastTrackSeams } from '../src/review-fast-track';
import { CLAIM_TTL_MS, claim, STAMPS_REQUIRED } from '../src/review';
import { enrollWorkAccess, workPolicyGateway } from '../src/work-policy';
import { finalizeManagedReview } from '../src/work-publication';
import { reconcileWorkAccess } from '../src/work-reconcile';

// AI 審卡快速通道（任務 2026-11-25-ai-review-fast-track）：已上架卡的更新，分級不變、AI 用目前判準判通過且沒有審核標記，就自動核准。
const KEY = 'b'.repeat(64);
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
let managerId = '';

async function seedReviewAgentIdentity() {
  const migration = (env as unknown as { TEST_MIGRATIONS: { name: string; queries: string[] }[] }).TEST_MIGRATIONS.find((m) => m.name.endsWith('_review_ai.sql') || m.name.endsWith('_review_ai'))!;
  for (const q of migration.queries.filter((q) => /_review_agent_identity_guard|system-review-agent/.test(q))) await env.DB.prepare(q).run();
}

beforeEach(async () => {
  await resetDb(); legacyPolicyFixture();
  identities({ author: 10001, reviewer: 20001, mgr: 20002 });
  rolesOnMainSite({ roleId: 'role-1', authorNumId: 10001 });
  reviewUpstream(); reviewOn();
  await makeReviewer(20001);
  managerId = await makeReviewer(20002);
  await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id=?").bind(managerId).run();
  await seedReviewAgentIdentity();
  (env as { REVIEW_AGENT_CONFIG?: string }).REVIEW_AGENT_CONFIG = JSON.stringify({ memberId: 'system-review-agent', keySha256: await sha(KEY) });
});
afterEach(() => { Object.assign(fastTrackSeams ?? {}, { afterClaim: null, beforeStamp: null }); restoreUpstream(); reviewOff(); restoreLegacyPolicyFixture(); delete (env as { REVIEW_AGENT_CONFIG?: string }).REVIEW_AGENT_CONFIG; });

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
const suggest = (id: string, body: Record<string, unknown> = {}, path = 'suggestion') =>
  SELF.fetch(`https://c.test/v1/review-ai/submissions/${id}/${path}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Review-Agent-Key': KEY },
    body: JSON.stringify({ criteriaVersion: 'v1', model: 'deepseek/deepseek-v4.1-flash', verdict: 'pass', ...(body.verdict === 'reject' ? { reasons: ['opening.no_reply_hook'], authorNote: '開場停在描寫，請讓角色提出一件需要玩家回應的事。' } : {}), ...body }),
  });
const statusOf = async (id: string) => (await env.DB.prepare('SELECT status FROM review_submissions WHERE id=?').bind(id).first<{ status: string }>())!.status;
const metric = async (outcome: string) => {
  const m = (await opsMetrics(env.DB)).match(new RegExp(`hearthroom_review_fast_track_total\\{operation="evaluate",outcome="${outcome}"\\} (\\d+)`));
  return m ? Number(m[1]) : 0;
};

async function moderateCard(action: 'delist' | 'suspend' | 'restore_listing' | 'restore_public') {
  const card = (await env.DB.prepare('SELECT id FROM cards').first<{ id: number }>())!;
  return post('/v1/moderation/cases', 'reviewer', {
    cardId: card.id, action, reason: '重新檢查卡片在排行榜的狀態。', operationId: crypto.randomUUID(),
    ...(action === 'delist' ? { confirmImmediateDelist: true } : {}),
  });
}

async function delistCard() {
  const delist = await moderateCard('delist');
  expect(delist.status, await delist.clone().text()).toBe(201);
  expect(await json(delist)).toMatchObject({ status: 'confirmed' });
}

async function delistAndRestore() {
  await delistCard();
  const restore = await moderateCard('restore_listing');
  expect(restore.status, await restore.clone().text()).toBe(201);
  const { id } = await json(restore);
  expect((await post(`/v1/moderation/cases/${id}/vote`, 'mgr', { vote: 'confirm', reason: '已人工確認恢復。' })).status).toBe(200);
  expect(await env.DB.prepare('SELECT board_hidden, public_blocked FROM cards').first()).toEqual({ board_hidden: 0, public_blocked: 0 });
}

describe('自動核准', () => {
  it.each(['unmanaged', 'managed'] as const)('擴大通道可以發布榜單已除名的更新，作品仍維持除名（%s）', async (mode) => {
    await humanDecide(await submit(), 'approve');
    expect((await post('/v1/cards/role-1/edit', 'author')).status).toBe(200);
    await delistCard();
    Object.assign(env, { REVIEW_AI_AUTO_APPROVE_CRITERIA: 'v1' });
    try {
      if (mode === 'managed') {
        const work = (await env.DB.prepare('SELECT id, member_id FROM works').first<{ id: string; member_id: string }>())!;
        const active = { workId: work.id, sourceRoleId: 'role-1', operationId: '', access: 'public' as const,
          restriction: 'delisted' as const, epoch: 1, state: 'complete' as const, replayed: false };
        vi.spyOn(workPolicyGateway, 'change').mockImplementation(async (_env, _provider, _source, cmd) => ({
          ...active, operationId: cmd.operationId, state: cmd.action === 'prepare' ? 'prepared' : 'complete',
        }));
        vi.spyOn(workPolicyGateway, 'state').mockImplementation(async () => active);
        vi.spyOn(workPolicyGateway, 'operation').mockResolvedValue(null);
        vi.spyOn(workPolicyGateway, 'commit').mockImplementation(async (_env, _provider, _source, _work, operationId) => {
          active.epoch++;
          return { ...active, operationId };
        });
        await enrollWorkAccess(env, { memberId: work.member_id, roleId: 'role-1', operationId: crypto.randomUUID(), access: 'public', token: 'author' });
      }
      rolesOnMainSite({ roleId: 'role-1', authorNumId: 10001, name: 'New revision after delist' });
      const update = await submit();
      expect((await suggest(update)).status).toBe(200);
      expect(await statusOf(update)).toBe('approved');
      expect(await env.DB.prepare('SELECT status, board_hidden, public_blocked FROM cards').first())
        .toEqual({ status: 'approved', board_hidden: 1, public_blocked: 0 });
      if (mode === 'managed') {
        expect(await env.DB.prepare('SELECT access, restriction, sync_state FROM managed_work_access').first())
          .toEqual({ access: 'public', restriction: 'delisted', sync_state: 'complete' });
      }
    } finally {
      vi.restoreAllMocks();
      Reflect.deleteProperty(env, 'REVIEW_AI_AUTO_APPROVE_CRITERIA');
    }
  });

  it('擴大通道仍擋住正在管理員下架的作品', async () => {
    const { update } = await liveCardWithUpdate();
    const suspension = await moderateCard('suspend');
    expect(suspension.status, await suspension.clone().text()).toBe(201);
    expect(await env.DB.prepare('SELECT public_blocked FROM cards').first()).toEqual({ public_blocked: 1 });
    Object.assign(env, { REVIEW_AI_AUTO_APPROVE_CRITERIA: 'v1' });
    try {
      expect((await suggest(update)).status).toBe(200);
      expect(await statusOf(update)).toBe('pending');
      expect(await metric('ineligible_status')).toBe(1);
    } finally { Reflect.deleteProperty(env, 'REVIEW_AI_AUTO_APPROVE_CRITERIA'); }
  });

  it('擴大旗標與現行判準一致時，新卡通過直接上架並計入新卡指標', async () => {
    Object.assign(env, { REVIEW_AI_AUTO_APPROVE_CRITERIA: 'v1' });
    try {
      const id = await submit();
      expect((await suggest(id)).status).toBe(200);
      expect(await statusOf(id)).toBe('approved');
      expect(await env.DB.prepare('SELECT status, approved_version_id FROM cards').first()).toMatchObject({ status: 'approved', approved_version_id: expect.any(String) });
      expect(await opsMetrics(env.DB)).toContain('hearthroom_review_ai_auto_approve_total{kind="new_card",outcome="published"} 1');
    } finally { Reflect.deleteProperty(env, 'REVIEW_AI_AUTO_APPROVE_CRITERIA'); }
  });

  it('擴大旗標只在同一判準有效，開啟後更新沿用送審分級', async () => {
    const { update } = await liveCardWithUpdate();
    await env.DB.prepare("UPDATE cards SET rating='PG15'").run();
    Object.assign(env, { REVIEW_AI_AUTO_APPROVE_CRITERIA: 'v2' });
    try {
      await suggest(update);
      expect(await statusOf(update)).toBe('pending');
      Object.assign(env, { REVIEW_AI_AUTO_APPROVE_CRITERIA: 'v1' });
      await suggest(update);
      expect(await statusOf(update)).toBe('approved');
      expect(await opsMetrics(env.DB)).toContain('hearthroom_review_ai_auto_approve_total{kind="update",outcome="published"} 1');
    } finally { Reflect.deleteProperty(env, 'REVIEW_AI_AUTO_APPROVE_CRITERIA'); }
  });

  it.each(['first rejection', 'revoked update', 'restored delist'])('擴大旗標開啟時，過往人工處置不阻擋本次通過（%s）', async (history) => {
    let resubmission: string;
    if (history === 'first rejection') {
      await humanDecide(await submit(), 'reject');
      rolesOnMainSite({ roleId: 'role-1', authorNumId: 10001, name: 'Revision after human decision' });
      resubmission = await submit();
    } else if (history === 'revoked update') {
      const { update } = await liveCardWithUpdate();
      await suggest(update);
      expect(await statusOf(update)).toBe('approved');
      const correction = await post(`/v1/review/${update}/correction`, 'mgr', {
        operationId: crypto.randomUUID(), note: '這次更新的開場還需要調整。',
      });
      expect(correction.status).toBe(200);
      rolesOnMainSite({ roleId: 'role-1', authorNumId: 10001, name: 'Revision after human decision' });
      resubmission = await submit();
    } else {
      ({ update: resubmission } = await liveCardWithUpdate());
      await delistAndRestore();
    }
    Object.assign(env, { REVIEW_AI_AUTO_APPROVE_CRITERIA: 'v1' });
    try {
      expect((await suggest(resubmission)).status).toBe(200);
      expect(await statusOf(resubmission)).toBe('approved');
      expect(await env.DB.prepare('SELECT member_id, verdict FROM review_stamps WHERE submission_id=?').bind(resubmission).first())
        .toEqual({ member_id: FAST_TRACK_ACTOR, verdict: 'approve' });
      const kind = history === 'first rejection' ? 'new_card' : 'update';
      const expectedPublished = history === 'revoked update' ? 2 : 1;
      expect(await opsMetrics(env.DB)).toContain(`hearthroom_review_ai_auto_approve_total{kind="${kind}",outcome="published"} ${expectedPublished}`);
    } finally { Reflect.deleteProperty(env, 'REVIEW_AI_AUTO_APPROVE_CRITERIA'); }
  });

  it.each(['prepared', 'missing', 'interrupted_before_fence', 'ahead_of_projection', 'behind_projection'])('託管新卡需要許可並在 Provider 確認公開後才計入發布（%s）', async (permitState) => {
    const first = await submit();
    expect((await post('/v1/cards/role-1/edit', 'author')).status).toBe(200);
    const work = (await env.DB.prepare("SELECT id, member_id FROM works WHERE source_role_id='role-1'").first<{id: string; member_id: string}>())!;
    const receipt = { workId: work.id, sourceRoleId: 'role-1', access: 'private' as const, restriction: 'none' as const, epoch: 1, state: 'complete' as const, operationId: '', replayed: false };
    const permitEpoch = permitState === 'ahead_of_projection' ? 2 : 1;
    vi.spyOn(workPolicyGateway, 'change').mockImplementation(async (_env, _provider, _source, cmd) => ({
      ...receipt, operationId: cmd.operationId, epoch: cmd.action === 'prepare' ? permitEpoch : 1, state: cmd.action === 'prepare' ? 'prepared' : 'complete',
    }));
    vi.spyOn(workPolicyGateway, 'state').mockResolvedValue({ ...receipt, epoch: permitEpoch });
    vi.spyOn(workPolicyGateway, 'operation').mockResolvedValue(null);
    const commit = vi.spyOn(workPolicyGateway, 'commit').mockRejectedValue(new Error('injected'));
    Object.assign(env, { REVIEW_AI_AUTO_APPROVE_CRITERIA: 'v1' });
    try {
      await enrollWorkAccess(env, { memberId: work.member_id, roleId: 'role-1', operationId: crypto.randomUUID(), access: 'private', token: 'author' });
      const id = await submit();
      expect(await statusOf(first)).toBe('superseded');
      if (permitState === 'missing') {
        await env.DB.prepare('DELETE FROM work_publication_permits WHERE version_id=(SELECT version_id FROM hosting_versions WHERE submission_id=?)').bind(id).run();
      }
      if (permitState === 'behind_projection') {
        await env.DB.prepare('UPDATE managed_work_access SET epoch=2 WHERE work_id=?').bind(work.id).run();
      }
      expect((await suggest(id)).status).toBe(200);
      expect(await statusOf(id)).toBe('pending');
      const decision = await env.DB.prepare('SELECT 1 FROM work_review_decisions WHERE submission_id=?').bind(id).first();
      if (permitState === 'missing' || permitState === 'behind_projection') {
        expect(decision).toBeNull();
        expect(commit).not.toHaveBeenCalled();
        expect(await opsMetrics(env.DB)).toContain('hearthroom_review_ai_auto_approve_total{kind="new_card",outcome="manual"} 1');
        return;
      }
      expect(decision).not.toBeNull();
      expect(await opsMetrics(env.DB)).not.toContain('hearthroom_review_ai_auto_approve_total{kind="new_card",outcome="published"}');
      const permit = (await env.DB.prepare('SELECT p.operation_id FROM work_publication_permits p JOIN hosting_versions v ON v.version_id=p.version_id WHERE v.submission_id=?')
        .bind(id).first<{operation_id: string}>())!;
      const confirmed = { ...receipt, operationId: permit.operation_id, access: 'public' as const, epoch: permitEpoch + 1 };
      commit.mockResolvedValue(confirmed);
      vi.mocked(workPolicyGateway.state).mockResolvedValue(confirmed);
      if (permitState === 'interrupted_before_fence') {
        // The D1 approval survived, but execution stopped before retaining the publication fence.
        await env.DB.prepare("UPDATE managed_work_access SET sync_state='complete', sync_operation_id=NULL WHERE work_id=?").bind(work.id).run();
        expect(await reconcileWorkAccess(env, 1)).toEqual({ complete: 1, pending: 0 });
        expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_operations_total{operation="reconcile",outcome="success"} 1');
      } else {
        await finalizeManagedReview(env, id);
      }
      expect(await statusOf(id)).toBe('approved');
      await finalizeManagedReview(env, id);
      expect(await opsMetrics(env.DB)).toContain('hearthroom_review_ai_auto_approve_total{kind="new_card",outcome="published"} 1');
    } finally {
      vi.restoreAllMocks();
      Reflect.deleteProperty(env, 'REVIEW_AI_AUTO_APPROVE_CRITERIA');
    }
  });

  it('新卡的駁回、逾時與錯誤交人工，低於送審門檻的通過也不發布', async () => {
    Object.assign(env, { REVIEW_AI_AUTO_APPROVE_CRITERIA: 'v1' });
    try {
      const id = await submit();
      await suggest(id, { verdict: 'reject' });
      await suggest(id, { verdict: 'handoff', handoffCause: 'timeout' });
      await suggest(id, { verdict: 'handoff', handoffCause: 'error' });
      await env.DB.prepare('UPDATE review_submissions SET review_length_total=3000 WHERE id=?').bind(id).run();
      expect((await suggest(id)).status).toBe(200);
      expect(await statusOf(id)).toBe('pending');
      expect(await env.DB.prepare('SELECT claimed_by FROM review_submissions WHERE id=?').bind(id).first()).toEqual({ claimed_by: null });
      expect(await opsMetrics(env.DB)).toContain('hearthroom_review_ai_auto_approve_total{kind="new_card",outcome="manual"} 4');
    } finally { Reflect.deleteProperty(env, 'REVIEW_AI_AUTO_APPROVE_CRITERIA'); }
  });

  it('已上架卡的更新、分級不變、AI 通過無標記：系統蓋章核准、上架新版、通知作者、留稽核', async () => {
    const { first, update } = await liveCardWithUpdate();
    const before = await env.DB.prepare('SELECT approved_version_id FROM cards').first<{ approved_version_id: string }>();
    const res = await suggest(update);
    expect(res.status).toBe(200);
    // 審卡員收到的回應不變（不告訴它自動核准了）
    expect(Object.keys(await json(res)).sort()).toEqual(['criteriaVersion', 'id', 'phase', 'verdict']);
    expect(await statusOf(update)).toBe('approved');
    expect(await statusOf(first)).toBe('approved');
    const card = await env.DB.prepare('SELECT status, approved_version_id FROM cards').first<{ status: string; approved_version_id: string }>();
    expect(card!.status).toBe('approved');
    expect(card!.approved_version_id).not.toBe(before!.approved_version_id);
    // 系統身分蓋的章：一章就足額（不論 STAMPS_REQUIRED 之後調成幾章）
    const stamps = await env.DB.prepare('SELECT member_id, verdict, claim_generation FROM review_stamps WHERE submission_id=?').bind(update).all<{ member_id: string; verdict: string }>();
    expect(stamps.results).toHaveLength(1);
    expect(stamps.results[0]).toMatchObject({ member_id: FAST_TRACK_ACTOR, verdict: 'approve' });
    const event = await env.DB.prepare("SELECT actor_kind, final_source, ai_suggestion_id FROM review_events WHERE submission_id=? AND action='approve'").bind(update).first<{ actor_kind: string; final_source: string; ai_suggestion_id: string }>();
    expect(event).toMatchObject({ actor_kind: 'system', final_source: 'ai_fast_track' });
    const suggestionId = (await env.DB.prepare('SELECT id FROM review_ai_suggestions WHERE submission_id=?').bind(update).first<{ id: string }>())!.id;
    expect(event!.ai_suggestion_id).toBe(suggestionId);
    const audit = await env.DB.prepare("SELECT actor_kind, action, after_json FROM audit_log WHERE subject_kind='review_submission' AND subject_id=?").bind(update).first<{ actor_kind: string; action: string; after_json: string }>();
    expect(audit).toMatchObject({ actor_kind: 'ai', action: 'review_fast_track_approve' });
    expect(JSON.parse(audit!.after_json)).toMatchObject({ criteriaVersion: 'v1', suggestionId, reasons: [], flags: [] });
    const notice = await env.DB.prepare("SELECT extra FROM community_notifications WHERE event_key=?").bind('review:' + update).first<{ extra: string }>();
    expect(JSON.parse(notice!.extra)).toMatchObject({ status: 'approved' });
    // 系統的領取在蓋章時就放回了
    expect(await env.DB.prepare('SELECT claimed_by FROM review_submissions WHERE id=?').bind(update).first()).toEqual({ claimed_by: null });
    expect(await metric('approved')).toBe(1);
    // 同一筆結論重送不會再處理
    expect((await suggest(update)).status).toBe(200);
    expect(await metric('approved')).toBe(1);
  });

  it('需要的章數調高時，快速通道一章仍然足額', async () => {
    const saved = { ...STAMPS_REQUIRED };
    STAMPS_REQUIRED.re = 2; STAMPS_REQUIRED.first = 2;
    try {
      const first = await submit();
      // 首次送審要兩章：人工蓋兩章
      for (const token of ['reviewer', 'mgr']) {
        const { generation } = await json(await post(`/v1/review/${first}/claim`, token));
        expect((await post(`/v1/review/${first}/stamp`, token, { verdict: 'approve', note: '', generation })).status).toBe(200);
      }
      expect(await statusOf(first)).toBe('approved');
      expect((await post('/v1/cards/role-1/edit', 'author')).status).toBe(200);
      const update = await submit();
      await suggest(update);
      expect(await statusOf(update)).toBe('approved');
    } finally { Object.assign(STAMPS_REQUIRED, saved); }
  });

  it('人類審核員不能把定案來源寫成快速通道', async () => {
    const { update } = await liveCardWithUpdate();
    const { generation } = await json(await post(`/v1/review/${update}/claim`, 'reviewer'));
    const res = await post(`/v1/review/${update}/stamp`, 'reviewer', { verdict: 'approve', note: '', generation, finalSource: 'ai_fast_track' });
    expect(res.status).toBe(400);
    expect(await statusOf(update)).toBe('pending');
    // 被擋下的那一下沒留下任何章：審核員放回後，AI 通過照樣走快速通道
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM review_stamps WHERE submission_id=?').bind(update).first()).toEqual({ n: 0 });
    await post(`/v1/review/${update}/release`, 'reviewer', { generation });
    await suggest(update);
    expect(await statusOf(update)).toBe('approved');
  });
});

describe('不走快速通道（留在人工佇列）', () => {
  it('旗標關閉時曾被駁回的卡，即使後續有人核准，更新仍交人工', async () => {
    await humanDecide(await submit(), 'reject');
    rolesOnMainSite({ roleId: 'role-1', authorNumId: 10001, name: 'Approved revision' });
    const { update } = await liveCardWithUpdate();
    expect((await suggest(update)).status).toBe(200);
    expect(await statusOf(update)).toBe('pending');
    expect(await metric('ineligible_status')).toBe(1);
  });

  it('曾被人工除名的卡，恢復後更新仍須人審', async () => {
    const { update } = await liveCardWithUpdate();
    await delistAndRestore();
    expect((await suggest(update)).status).toBe(200);
    expect(await statusOf(update)).toBe('pending');
    expect(await metric('ineligible_status')).toBe(1);
  });

  it('從未上架的新卡', async () => {
    const id = await submit();
    await suggest(id);
    expect(await statusOf(id)).toBe('pending');
    expect(await metric('ineligible_status')).toBe(1);
  });

  it('分級等級或內容標示不同', async () => {
    const { update } = await liveCardWithUpdate();
    await env.DB.prepare(`UPDATE review_submissions SET rating_descriptors='["violence.mild"]' WHERE id=?`).bind(update).run();
    await suggest(update);
    expect(await statusOf(update)).toBe('pending');
    expect(await metric('ineligible_rating')).toBe(1);
    // 內容標示一樣、等級不同（上架版本的等級被更正過）
    await env.DB.prepare("UPDATE review_submissions SET rating_descriptors=(SELECT rating_descriptors FROM cards) WHERE id=?").bind(update).run();
    await env.DB.prepare("UPDATE cards SET rating='PG15'").run();
    await suggest(update, { model: 'deepseek/deepseek-v4.1-flash-2' });
    expect(await statusOf(update)).toBe('pending');
    expect(await metric('ineligible_rating')).toBe(2);
  });

  it('AI 判不通過、交人工、有審核標記、不是目前判準版本', async () => {
    const { update } = await liveCardWithUpdate();
    await suggest(update, { verdict: 'reject' });
    await suggest(update, { verdict: 'handoff', handoffCause: 'unsure', reasons: ['quality_evidence'] });
    expect(await metric('ineligible_verdict')).toBe(2);
    await suggest(update, { flags: ['ai_unedited'] });
    expect(await metric('ineligible_flags')).toBe(1);
    expect(await statusOf(update)).toBe('pending');
    // 目前判準是 v2：v1 的通過不算
    await env.DB.prepare("INSERT INTO community_settings (key, value, updated_by, updated_at) VALUES ('review_ai_criteria', '\"v2\"', 'test', 0)").run();
    await suggest(update, { flags: [] });
    expect(await statusOf(update)).toBe('pending');
    expect(await metric('ineligible_verdict')).toBe(3);
  });

  it('只打標記、或試跑已定案的單，不觸發', async () => {
    const { update } = await liveCardWithUpdate();
    await suggest(update, { verdict: undefined, flags: [] }, 'tags');
    expect(await statusOf(update)).toBe('pending');
    expect((await opsMetrics(env.DB)).match(/hearthroom_review_fast_track_total\{/g)).toBeNull();
    // 寫結論才觸發
    await suggest(update);
    expect(await statusOf(update)).toBe('approved');
    // 已定案的單（試跑）再寫結論不再判
    expect((await json(await suggest(update, { model: 'deepseek/deepseek-v4.1-flash-2' }))).phase).toBe('backfill');
    expect((await opsMetrics(env.DB)).match(/hearthroom_review_fast_track_total\{[^}]*\} \d+/g)).toEqual(['hearthroom_review_fast_track_total{operation="evaluate",outcome="approved"} 1']);
  });

  it('人工已經領著或定案', async () => {
    const { update } = await liveCardWithUpdate();
    await post(`/v1/review/${update}/claim`, 'reviewer');
    await suggest(update);
    expect(await statusOf(update)).toBe('pending');
    expect(await metric('skipped_decided')).toBe(1);
    // 審核員照常定案
    const { generation } = await json(await post(`/v1/review/${update}/claim`, 'reviewer'));
    expect((await post(`/v1/review/${update}/stamp`, 'reviewer', { verdict: 'approve', note: '', generation })).status).toBe(200);
    await suggest(update, { model: 'deepseek/deepseek-v4.1-flash-2' });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM review_stamps WHERE submission_id=?').bind(update).first()).toEqual({ n: 1 });
  });

  it('冷凍中、被處置中、已下架、有不受理案件、上一次更新被駁回', async () => {
    const { update } = await liveCardWithUpdate();
    await env.DB.prepare('INSERT INTO review_holds (card_id, member_id, submission_id, created_at) SELECT card_id, ?, id, ? FROM review_submissions WHERE id=?').bind(managerId, Date.now(), update).run();
    await suggest(update);
    expect(await statusOf(update)).toBe('pending');
    await env.DB.prepare('DELETE FROM review_holds').run();
    await env.DB.prepare('UPDATE cards SET public_blocked=1').run();
    await suggest(update, { model: 'deepseek/deepseek-v4.1-flash-2' });
    expect(await statusOf(update)).toBe('pending');
    await env.DB.prepare('UPDATE cards SET public_blocked=0').run();
    // 已下架（作者收回公開）
    await env.DB.prepare("UPDATE cards SET status='unshared'").run();
    await suggest(update, { model: 'deepseek/deepseek-v4.1-flash-3' });
    expect(await statusOf(update)).toBe('pending');
    await env.DB.prepare("UPDATE cards SET status='approved'").run();
    // 這張卡有還開著的不受理案件
    await env.DB.prepare("INSERT INTO review_drop_cases (id, card_id, source, opened_by, opened_at) SELECT 'case-1', card_id, 'single', ?, ? FROM review_submissions WHERE id=?").bind(managerId, Date.now(), update).run();
    await suggest(update, { model: 'deepseek/deepseek-v4.1-flash-4' });
    expect(await statusOf(update)).toBe('pending');
    await env.DB.prepare('DELETE FROM review_drop_cases').run();
    expect(await metric('ineligible_status')).toBe(4);
    // 更新被駁回後作者改稿重送：走人工
    await humanDecide(update, 'reject');
    const again = await submit();
    await suggest(again);
    expect(await statusOf(again)).toBe('pending');
    expect(await metric('ineligible_status')).toBe(5);
  });
});

describe('撤回、紀錄與報表', () => {
  it('管理員撤回：這次更新改為駁回、上架版本退回前一版、作者收到通知；一般審核員不能撤', async () => {
    const { first, update } = await liveCardWithUpdate();
    const previous = await env.DB.prepare('SELECT approved_version_id FROM cards').first<{ approved_version_id: string }>();
    await suggest(update);
    expect(await statusOf(update)).toBe('approved');
    const correct = (token: string, operationId = crypto.randomUUID()) => post(`/v1/review/${update}/correction`, token, { operationId, note: '這次更新的開場還需要調整。' });
    expect((await correct('reviewer')).status).toBe(403);
    const operationId = crypto.randomUUID();
    const res = await correct('mgr', operationId);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await json(res)).toMatchObject({ status: 'rejected', publicState: 'previous_version', publicVersionId: previous!.approved_version_id });
    expect(await statusOf(update)).toBe('rejected');
    expect(await statusOf(first)).toBe('approved');
    expect(await env.DB.prepare('SELECT status, approved_version_id FROM cards').first()).toEqual({ status: 'approved', approved_version_id: previous!.approved_version_id });
    const notice = await env.DB.prepare('SELECT extra FROM community_notifications WHERE event_key=?').bind('review-correction:' + operationId).first<{ extra: string }>();
    expect(JSON.parse(notice!.extra)).toMatchObject({ status: 'rejected', note: '這次更新的開場還需要調整。' });
    expect(await opsMetrics(env.DB)).toContain('hearthroom_review_fast_track_revokes_total{operation="revoke",outcome="success"} 1');
    // 重送同一個撤回不多算
    expect((await correct('mgr', operationId)).status).toBe(200);
    expect(await opsMetrics(env.DB)).toContain('hearthroom_review_fast_track_revokes_total{operation="revoke",outcome="success"} 1');
  });

  it('一般人工改判不算快速通道撤回', async () => {
    const { update } = await liveCardWithUpdate();
    await humanDecide(update, 'approve');
    expect((await post(`/v1/review/${update}/correction`, 'mgr', { operationId: crypto.randomUUID(), note: '這次更新的開場還需要調整。' })).status).toBe(200);
    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('# TYPE hearthroom_review_fast_track_revokes_total counter');
    expect(metrics).not.toContain('hearthroom_review_fast_track_revokes_total{operation="revoke",outcome="success"}');
    expect(metrics).toContain('hearthroom_review_corrections_total{operation="correct",outcome="success"} 1');
  });

  it('審核紀錄可以篩快速通道（限管理員）；詳情標出快速通道那一章；報表算件數、通過率、撤回數', async () => {
    const { update } = await liveCardWithUpdate();
    await suggest(update);
    const list = await SELF.fetch('https://c.test/v1/review/decisions?source=ai_fast_track', { headers: bearer('mgr') });
    expect(list.status).toBe(200);
    const items = (await json(list)).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: update, verdict: 'approve', status: 'approved', canCorrect: true, finalSource: 'ai_fast_track' });
    expect((await SELF.fetch('https://c.test/v1/review/decisions?source=ai_fast_track', { headers: bearer('reviewer') })).status).toBe(403);
    expect((await SELF.fetch('https://c.test/v1/review/decisions?source=other', { headers: bearer('mgr') })).status).toBe(400);
    // 我自己的紀錄裡沒有系統蓋的章
    expect((await json(await SELF.fetch('https://c.test/v1/review/decisions', { headers: bearer('mgr') }))).items).toEqual([]);

    const detail = await json(await SELF.fetch(`https://c.test/v1/review/${update}/detail`, { headers: bearer('mgr') }));
    expect(detail.submission.stamps).toEqual([expect.objectContaining({ verdict: 'approve', mine: false, finalSource: 'ai_fast_track' })]);
    expect(detail.submission.canCorrect).toBe(true);
    const timeline = await json(await SELF.fetch(`https://c.test/v1/review/${update}/timeline`, { headers: bearer('mgr') }));
    expect(timeline.items.filter((i: any) => i.current && i.action === 'approve')).toEqual([expect.objectContaining({ actor: null, mine: false, system: 'ai_fast_track' })]);

    const report = async () => (await json(await SELF.fetch('https://c.test/v1/review-ai/report', { headers: bearer('mgr') }))).versions.find((v: any) => v.criteriaVersion === 'v1');
    let v1 = await report();
    expect(v1.fastTrack).toEqual({ approved: 1, eligible: 1, rate: 1, revoked: 0 });
    expect(v1.finalSource).toMatchObject({ ai_fast_track: 1 });
    // 快速通道不是人的判斷：不進人機對照矩陣
    expect(v1.matrix.approved.pass).toBe(0);
    expect((await post(`/v1/review/${update}/correction`, 'mgr', { operationId: crypto.randomUUID(), note: '這次更新的開場還需要調整。' })).status).toBe(200);
    v1 = await report();
    expect(v1.fastTrack).toMatchObject({ approved: 1, revoked: 1 });
  });
});

describe('寫入順序與競態（獨立審查 2026-11-25）', () => {
  const checks = async (id: string) => (await env.DB.prepare("SELECT source FROM review_events WHERE submission_id=? AND action='fast_track_check' ORDER BY id").bind(id).all<{ source: string }>()).results.map((r) => r.source);
  const claimOf = async (id: string) => (await env.DB.prepare('SELECT claimed_by FROM review_submissions WHERE id=?').bind(id).first<{ claimed_by: string | null }>())!.claimed_by;
  const stampCount = async (id: string) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM review_stamps WHERE submission_id=?').bind(id).first<{ n: number }>())!.n;

  it('先打標記、再寫沒帶 flags 的通過：標記保留，不走快速通道；明寫 flags: [] 才清掉', async () => {
    const { update } = await liveCardWithUpdate();
    await suggest(update, { verdict: undefined, flags: ['copied_text'] }, 'tags');
    await SELF.fetch(`https://c.test/v1/review-ai/submissions/${update}/suggestion`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Review-Agent-Key': KEY },
      body: JSON.stringify({ criteriaVersion: 'v1', model: 'deepseek/deepseek-v4.1-flash', verdict: 'pass' }),
    });
    expect(await statusOf(update)).toBe('pending');
    expect(JSON.parse((await env.DB.prepare('SELECT flags FROM review_ai_suggestions WHERE submission_id=?').bind(update).first<{ flags: string }>())!.flags)).toEqual(['copied_text']);
    expect(await checks(update)).toEqual(['ineligible_flags']);
    await suggest(update, { flags: [] });
    expect(await statusOf(update)).toBe('approved');
  });

  it('同一判準版本另一個審卡員判了不通過或打了標記：不走快速通道', async () => {
    const { update } = await liveCardWithUpdate();
    const other = (verdict: string, flags: string[]) => env.DB.prepare(`INSERT INTO review_ai_suggestions (id,submission_id,card_id,agent_member_id,criteria_version,model,verdict,reasons,flags,phase,created_at,updated_at)
      SELECT ?, id, card_id, 'other-agent', 'v1', 'm', ?, '[]', ?, 'shadow', 0, 0 FROM review_submissions WHERE id=?
      ON CONFLICT(submission_id,agent_member_id,criteria_version) DO UPDATE SET verdict=excluded.verdict, flags=excluded.flags`).bind(crypto.randomUUID(), verdict, JSON.stringify(flags), update).run();
    await other('reject', []);
    await suggest(update);
    expect(await statusOf(update)).toBe('pending');
    await other('pass', ['mass_produced']);
    await suggest(update, { model: 'deepseek/deepseek-v4.1-flash-2' });
    expect(await statusOf(update)).toBe('pending');
    expect(await checks(update)).toEqual(['ineligible_verdict', 'ineligible_flags']);
  });

  it('領取之後卡片被封鎖：重新檢查擋下，放回領取', async () => {
    const { update } = await liveCardWithUpdate();
    fastTrackSeams.afterClaim = async () => { await env.DB.prepare('UPDATE cards SET public_blocked=1').run(); };
    await suggest(update);
    expect(await statusOf(update)).toBe('pending');
    expect(await claimOf(update)).toBeNull();
    expect(await stampCount(update)).toBe(0);
    expect(await checks(update)).toEqual(['ineligible_status']);
  });

  it('重新檢查之後、蓋章那一批之前卡片被下架或封鎖：整批不寫，放回領取', async () => {
    const { update } = await liveCardWithUpdate();
    fastTrackSeams.beforeStamp = async () => { await env.DB.prepare("UPDATE cards SET board_hidden=1").run(); };
    await suggest(update);
    expect(await statusOf(update)).toBe('pending');
    expect(await claimOf(update)).toBeNull();
    expect(await stampCount(update)).toBe(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action='review_fast_track_approve'").first()).toEqual({ n: 0 });
    expect(await checks(update)).toEqual(['ineligible_status']);
    expect(await env.DB.prepare('SELECT status, board_hidden FROM cards').first()).toEqual({ status: 'approved', board_hidden: 1 });
  });

  it('蓋章前被人工除名又恢復：仍須人審且放回領取', async () => {
    const { update } = await liveCardWithUpdate();
    fastTrackSeams.beforeStamp = delistAndRestore;
    expect((await suggest(update)).status).toBe(200);
    expect(await statusOf(update)).toBe('pending');
    expect(await claimOf(update)).toBeNull();
    expect(await stampCount(update)).toBe(0);
    expect(await checks(update)).toEqual(['ineligible_status']);
  });

  it('核准的判定事件跟蓋章同一批；中途出錯也放回領取', async () => {
    const { update } = await liveCardWithUpdate();
    fastTrackSeams.beforeStamp = async () => { throw new Error('injected'); };
    await suggest(update);
    expect(await statusOf(update)).toBe('pending');
    expect(await claimOf(update)).toBeNull();
    expect(await checks(update)).toEqual(['error']);
    fastTrackSeams.beforeStamp = null;
    await suggest(update, { model: 'deepseek/deepseek-v4.1-flash-2' });
    expect(await statusOf(update)).toBe('approved');
    expect(await checks(update)).toEqual(['error', 'approved']);
  });

  it('系統領取在蓋章前中斷（Worker 掛掉）：一分鐘後審核員就能領', async () => {
    const { update } = await liveCardWithUpdate();
    const reviewerId = (await env.DB.prepare("SELECT member_id FROM reviewers WHERE member_id<>? AND role<>'manager' LIMIT 1").bind(managerId).first<{ member_id: string }>())!.member_id;
    let claimedAt = 0;
    fastTrackSeams.afterClaim = async (id) => {
      claimedAt = (await env.DB.prepare('SELECT claimed_at FROM review_submissions WHERE id=?').bind(id).first<{ claimed_at: number }>())!.claimed_at;
      // 這時候系統還領著：一分鐘內別人領不到，過了一分鐘就領得到
      await expect(claim(env.DB, id, reviewerId, Date.now())).rejects.toThrow();
      await claim(env.DB, id, reviewerId, Date.now() + 61_000);
    };
    await suggest(update);
    expect(claimedAt).toBeLessThanOrEqual(Date.now() - CLAIM_TTL_MS + 61_000);
    expect(await statusOf(update)).toBe('pending');
    expect(await claimOf(update)).toBe(reviewerId);
    expect(await checks(update)).toEqual(['skipped_decided']);
  });
});
