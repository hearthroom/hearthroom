import { CANONICAL_ASSET_ORIGIN, LEGACY_ASSET_ORIGIN } from '../src/asset-origin';
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GENERAL_RATING, makeMember, makeReviewer, resetDb, role } from './helpers';
import { beginHostedEdit, hostGateway, submitHosted } from '../src/hosting';
import { claim, listQueue, pendingSubmissionOf, queueCounts, statusAmong, stamp } from '../src/review';
import { dropBatch, dropSubmission, groupSubmissionIds, listDropped, restoreBatch, restoreSubmission } from '../src/review-drop';
import { authorProfiles, autoTier, markAuthor, revokeAuthorMark, wilsonLower } from '../src/review-profile';
import { contentFingerprint } from '../src/review-v2';
import { reviewTimeline } from '../src/review-timeline';
import { REVIEW_REASON_VERSION } from '../shared/review-reasons';
import { getCard } from '../src/cards';
import { upstream } from '../src/upstream';

// 審卡 V2 第一批（任務 2026-11-23-review-system-v2）：結構化駁回理由、不受理、同內容自動移出、批量、事件紀錄。
beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

const LONG = '設定'.repeat(1600);
interface Content { setting: string; welcome: string; entries?: string[]; introduction?: Record<string, string> }

async function setup(opts: { account?: number; roleId?: string } = {}) {
  const account = opts.account ?? 10001, roleId = opts.roleId ?? 'draft';
  const memberId = await makeMember(account);
  const draft = role({ roleId, authorNumId: account });
  const content: Content = { setting: LONG, welcome: '月台上的廣播叫出你的名字。你要上車嗎？' };
  let seal = 0;
  vi.spyOn(hostGateway, 'seal').mockImplementation(async (_env, _token, _id, workId, versionId) => ({ workId, versionId, hostedRevisionId: `sealed-${roleId}-${++seal}` }));
  vi.spyOn(hostGateway, 'read').mockImplementation(async (_env, _token, id) => ({ ...draft, roleId: id }));
  // 每次封存，世界書都換新編號（Harbor CloneHostedBook）：指紋不能因此變
  vi.spyOn(upstream, 'readForReview').mockImplementation(async () => ({
    document: { ...content.introduction, roleName: 'Fixture', roleTag: ['Roleplay'], roleDetailDesc: content.setting, roleBackground: `https://cdn.test/versions/${crypto.randomUUID()}` },
    greetings: { welcome: content.welcome, alternates: [], prologue: [] },
    worldbooks: [{ worldbookId: crypto.randomUUID(), name: 'book', description: '', format: '', entries: (content.entries ?? []).map((e, i) => ({ entryId: String(i), name: 'e', content: e, keywords: [], secondaryKeywords: [], category: '', isEnabled: true, isConstant: false, triggerRegion: '' })) }],
    authorAsset: { rules: [], mountTrigger: '', mountLayer: '', pageMode: 'classic', status: 'ok', version: seal },
    hashes: { card: '', welcome: '', worldbook: '', authorAsset: '', content: '' },
  }) as never);
  const submit = (deviceHash?: string) => submitHosted(env, { memberId, account, role: draft, token: 'fixture', rating: GENERAL_RATING, operationId: crypto.randomUUID(), now: Date.now(), deviceHash: deviceHash ?? null });
  const pending = async () => (await pendingSubmissionOf(env.DB, (await getCard(env.DB, roleId, 'arkolink'))!.id))!;
  const edit = () => beginHostedEdit(env.DB, memberId, roleId, Date.now());
  return { memberId, draft, content, submit, pending, edit, roleId };
}

const reviewer = async (n: number, manager = false) => {
  const id = await makeReviewer(n);
  if (manager) await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id=?").bind(id).run();
  return id;
};
const events = async (submissionId: string) => (await env.DB.prepare('SELECT action, source, reasons, actor_kind FROM review_events WHERE submission_id=? ORDER BY id').bind(submissionId).all<{ action: string; source: string | null; reasons: string | null; actor_kind: string }>()).results;
const reject = async (id: string, member: string, body: { reasons?: unknown; note?: string; coaching?: boolean }) => {
  await claim(env.DB, id, member, Date.now());
  return stamp(env.DB, { submissionId: id, memberId: member, verdict: 'reject', note: body.note ?? '', now: Date.now(), reasons: body.reasons, coaching: body.coaching });
};

describe('結構化駁回理由', () => {
  it('理由代碼跟駁回同一筆寫入，作者通知帶代碼並連到結果頁，首次定案記一筆', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const a = await reviewer(20001);
    await reject(s.id, a, { reasons: ['opening.no_reply_hook', 'opening.exposition_only', 'opening.no_reply_hook'], coaching: true });
    const row = await env.DB.prepare('SELECT status, reject_reasons, reason_version, reject_coaching FROM review_submissions WHERE id=?').bind(s.id).first<Record<string, unknown>>();
    expect(row).toEqual({ status: 'rejected', reject_reasons: '["opening.no_reply_hook","opening.exposition_only"]', reason_version: REVIEW_REASON_VERSION, reject_coaching: 1 });
    const notice = await env.DB.prepare("SELECT path, extra FROM community_notifications WHERE kind='review_result'").first<{ path: string; extra: string }>();
    expect(notice!.path).toBe('/mine/reviews/' + s.id);
    expect(JSON.parse(notice!.extra)).toEqual({ status: 'rejected', kind: 'first', reasons: ['opening.no_reply_hook', 'opening.exposition_only'] });
    const ev = await events(s.id);
    expect(ev.map((e) => e.action)).toEqual(['submit', 'reject', 'first_decision']);
    expect(JSON.parse(ev[2].reasons!)).toEqual(['opening.no_reply_hook', 'opening.exposition_only']);
  });

  it('沒有理由不能駁回；「其他」要補充；不認得的代碼擋下', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const a = await reviewer(20001);
    await expect(reject(s.id, a, { reasons: [] })).rejects.toThrow('review_reasons_required');
    await expect(reject(s.id, a, { reasons: ['other'] })).rejects.toThrow('review_other_needs_note');
    await expect(reject(s.id, a, { reasons: ['made.up'] })).rejects.toThrow('review_reason_invalid');
    expect((await f.pending()).status).toBe('pending');
  });

  it('舊頁面只送說明：記成「其他」，說明當補充', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    await reject(s.id, await reviewer(20001), { note: '開場沒有可以接的地方' });
    const row = await env.DB.prepare('SELECT reject_reasons, note FROM review_submissions WHERE id=?').bind(s.id).first<{ reject_reasons: string; note: string }>();
    expect(row).toEqual({ reject_reasons: '["other"]', note: '開場沒有可以接的地方' });
    expect((await events(s.id)).find((e) => e.action === 'reject')?.source).toBe('legacy_note');
  });

  it('有效字數未達標：駁回一定帶「有效字數不足」', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    await env.DB.prepare('UPDATE review_submissions SET review_length_total=10 WHERE id=?').bind(s.id).run();
    await reject(s.id, await reviewer(20001), { reasons: ['opening.too_short'] });
    const row = await env.DB.prepare('SELECT reject_reasons FROM review_submissions WHERE id=?').bind(s.id).first<{ reject_reasons: string }>();
    expect(JSON.parse(row!.reject_reasons)).toEqual(['opening.too_short', 'content.min_length']);
  });
});

describe('審核標記與新理由（owner 2026-11-23）', () => {
  it('駁回可以選「讀起來像未修改的 AI 生成文字」「直接搬運現成文本」；標記記在事件、餵作者側寫、出現在紀錄', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const a = await reviewer(20001);
    await claim(env.DB, s.id, a, Date.now());
    await stamp(env.DB, { submissionId: s.id, memberId: a, verdict: 'reject', note: '', now: Date.now(), reasons: ['opening.unedited_generated', 'character.copied_verbatim'], marks: ['suspect_copied', 'suspect_ai_text', 'suspect_ai_text'] });
    const row = await env.DB.prepare('SELECT reject_reasons FROM review_submissions WHERE id=?').bind(s.id).first<{ reject_reasons: string }>();
    expect(JSON.parse(row!.reject_reasons)).toEqual(['opening.unedited_generated', 'character.copied_verbatim']);
    const ev = await env.DB.prepare("SELECT marks FROM review_events WHERE action='reject' AND submission_id=?").bind(s.id).first<{ marks: string }>();
    expect(JSON.parse(ev!.marks)).toEqual(['suspect_ai_text', 'suspect_copied']);
    expect((await authorProfiles(env.DB, [f.memberId], Date.now())).get(f.memberId)?.basis.marks90d).toEqual({ suspect_ai_text: 1, suspect_copied: 1 });
    const { items } = await reviewTimeline(env.DB, s.id, a);
    expect(items.find((i) => i.action === 'reject')?.marks).toEqual(['suspect_ai_text', 'suspect_copied']);
  });

  it('不受理也能帶標記；不認得的標記擋下', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const a = await reviewer(20001);
    await expect(dropSubmission(env.DB, { submissionId: s.id, memberId: a, now: Date.now(), marks: ['made_up'] })).rejects.toThrow('review_mark_invalid');
    await dropSubmission(env.DB, { submissionId: s.id, memberId: a, now: Date.now(), marks: ['suspect_ai_text'] });
    const ev = await env.DB.prepare("SELECT marks FROM review_events WHERE action='drop' AND submission_id=?").bind(s.id).first<{ marks: string }>();
    expect(JSON.parse(ev!.marks)).toEqual(['suspect_ai_text']);
  });
});

describe('通過並附改進建議（owner 2026-11-23）', () => {
  it('卡照常通過；建議代碼存在單上、事件記成 suggestions、作者通知連到結果頁並帶代碼', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const a = await reviewer(20001);
    await claim(env.DB, s.id, a, Date.now());
    const r = await stamp(env.DB, { submissionId: s.id, memberId: a, verdict: 'approve', note: '', now: Date.now(), suggestions: ['opening.no_reply_hook', 'opening.no_reply_hook'] });
    expect(r.submission.status).toBe('approved');
    const row = await env.DB.prepare('SELECT approve_suggestions, reject_reasons FROM review_submissions WHERE id=?').bind(s.id).first<{ approve_suggestions: string; reject_reasons: string | null }>();
    expect(row).toEqual({ approve_suggestions: '["opening.no_reply_hook"]', reject_reasons: null });
    const ev = await env.DB.prepare("SELECT source, reasons FROM review_events WHERE action='approve' AND submission_id=?").bind(s.id).first<{ source: string; reasons: string }>();
    expect(ev).toEqual({ source: 'suggestions', reasons: '["opening.no_reply_hook"]' });
    const notice = await env.DB.prepare("SELECT path, extra FROM community_notifications WHERE kind='review_result'").first<{ path: string; extra: string }>();
    expect(notice!.path).toBe('/mine/reviews/' + s.id);
    expect(JSON.parse(notice!.extra)).toEqual({ status: 'approved', kind: 'first', suggestions: ['opening.no_reply_hook'] });
    // 統計的駁回理由只看駁回：首次定案事件不帶建議
    const first = await env.DB.prepare("SELECT reasons FROM review_events WHERE action='first_decision' AND submission_id=?").bind(s.id).first<{ reasons: string | null }>();
    expect(first!.reasons).toBeNull();
    expect((await reviewTimeline(env.DB, s.id, a)).items.find((i) => i.action === 'approve')?.suggestions).toEqual(['opening.no_reply_hook']);
    expect((await authorProfiles(env.DB, [f.memberId], Date.now())).get(f.memberId)?.basis.suggestions90d).toBe(1);
  });

  it('沒附建議的通過照舊連「我的卡片」；不認得的代碼擋下', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const a = await reviewer(20001);
    await claim(env.DB, s.id, a, Date.now());
    await expect(stamp(env.DB, { submissionId: s.id, memberId: a, verdict: 'approve', note: '', now: Date.now(), suggestions: ['nope'] })).rejects.toThrow('review_reason_invalid');
    // 有效字數不足、分級不符只能駁回，不能當建議
    await expect(stamp(env.DB, { submissionId: s.id, memberId: a, verdict: 'approve', note: '', now: Date.now(), suggestions: ['rating.mismatch'] })).rejects.toThrow('review_reason_invalid');
    await stamp(env.DB, { submissionId: s.id, memberId: a, verdict: 'approve', note: '', now: Date.now() });
    const notice = await env.DB.prepare("SELECT path, extra FROM community_notifications WHERE kind='review_result'").first<{ path: string; extra: string }>();
    expect(notice!.path).toBe('/mine');
    expect(JSON.parse(notice!.extra).suggestions).toBeUndefined();
  });

  it('附建議時的補充說明會給作者：寫在單上（結果頁讀得到），過內部字詞檢查；「其他」一定要寫；沒附建議的補充只留在審核章', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const a = await reviewer(20001);
    await claim(env.DB, s.id, a, Date.now());
    const base = { submissionId: s.id, memberId: a, verdict: 'approve' as const, now: Date.now() };
    await expect(stamp(env.DB, { ...base, note: '', suggestions: ['other'] })).rejects.toThrow('review_other_needs_note');
    await expect(stamp(env.DB, { ...base, note: '同裝置有 3 個帳號，下次注意', suggestions: ['other'] })).rejects.toThrow('author_note_internal');
    await stamp(env.DB, { ...base, note: '  開場可以再多一個要玩家回應的問題。 ', suggestions: ['other'] });
    const row = await env.DB.prepare('SELECT status, note, approve_suggestions FROM review_submissions WHERE id=?').bind(s.id).first();
    expect(row).toEqual({ status: 'approved', note: '開場可以再多一個要玩家回應的問題。', approve_suggestions: '["other"]' });
    // 通知連到結果頁（結果頁的「審核員補充」讀單上的說明）
    const notice = await env.DB.prepare("SELECT path, extra FROM community_notifications WHERE kind='review_result'").first<{ path: string; extra: string }>();
    expect(notice!.path).toBe('/mine/reviews/' + s.id);
    expect(JSON.parse(notice!.extra)).toEqual({ status: 'approved', kind: 'first', suggestions: ['other'] });

    // 沒附建議：補充說明只在審核章上，作者看不到，也不擋內部字詞
    const g = await setup({ account: 10002, roleId: 'draft-2' });
    await g.submit();
    const t = await g.pending();
    await claim(env.DB, t.id, a, Date.now());
    await stamp(env.DB, { submissionId: t.id, memberId: a, verdict: 'approve', now: Date.now(), note: '同裝置有 3 個帳號，先放行觀察' });
    expect(await env.DB.prepare('SELECT note FROM review_submissions WHERE id=?').bind(t.id).first()).toEqual({ note: '' });
    expect(await env.DB.prepare('SELECT note FROM review_stamps WHERE submission_id=?').bind(t.id).first()).toEqual({ note: '同裝置有 3 個帳號，先放行觀察' });
    const plain = await env.DB.prepare("SELECT extra FROM community_notifications WHERE kind='review_result' AND card_id=?").bind(t.card_id).first<{ extra: string }>();
    expect(JSON.parse(plain!.extra).note ?? null).toBeNull();
  });
});

describe('不受理', () => {
  it('不必領取就能移出；移出後不在佇列、領不到也蓋不了章；復原回到原位', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const a = await reviewer(20001), b = await reviewer(20002);
    await dropSubmission(env.DB, { submissionId: s.id, memberId: a, now: Date.now() });
    expect(await listQueue(env.DB, b, Date.now(), 'zh')).toEqual([]);
    expect(await queueCounts(env.DB)).toEqual({ new: 0, manual: 0, updates: 0, dropped: 1 });
    await expect(claim(env.DB, s.id, b, Date.now())).rejects.toThrow('review_dropped');
    // 資料庫也擋：繞過程式直接寫章會失敗
    await expect(env.DB.prepare("INSERT INTO review_stamps(submission_id,member_id,verdict,note,created_at,claim_generation) VALUES(?,?,'approve','',?,'')").bind(s.id, b, Date.now()).run()).rejects.toThrow(/review_dropped/);
    const dropped = await listDropped(env.DB, { memberId: b, adultAllowed: true, now: Date.now(), lang: 'zh' }, 'all');
    expect(dropped.items.map((i) => [i.id, i.source])).toEqual([[s.id, 'single']]);
    expect((await restoreSubmission(env.DB, { submissionId: s.id, memberId: b, now: Date.now() })).restored).toBe(true);
    const back = await listQueue(env.DB, b, Date.now(), 'zh');
    expect(back.map((q) => [q.id, q.submittedAt])).toEqual([[s.id, s.submitted_at]]);
    expect((await events(s.id)).map((e) => e.action)).toEqual(['submit', 'drop', 'restore']);
  });

  it('別人領著、冷凍中的不能移出；自己領著的可以並放回領取', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const a = await reviewer(20001), b = await reviewer(20002);
    await claim(env.DB, s.id, a, Date.now());
    await expect(dropSubmission(env.DB, { submissionId: s.id, memberId: b, now: Date.now() })).rejects.toThrow('claimed_by_other');
    await dropSubmission(env.DB, { submissionId: s.id, memberId: a, now: Date.now() });
    expect((await env.DB.prepare('SELECT claimed_by FROM review_submissions WHERE id=?').bind(s.id).first<{ claimed_by: string | null }>())!.claimed_by).toBeNull();
    await restoreSubmission(env.DB, { submissionId: s.id, memberId: a, now: Date.now() });
    await env.DB.prepare('INSERT INTO review_holds(card_id,member_id,submission_id,created_at) VALUES(?,?,?,?)').bind(s.card_id, a, s.id, Date.now()).run();
    await expect(dropSubmission(env.DB, { submissionId: s.id, memberId: b, now: Date.now() })).rejects.toThrow('review_held');
  });

  it('審核員自己寫的卡：不受理清單看不到、也不能用唯讀查看；事件不記作者帳號', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    await dropSubmission(env.DB, { submissionId: s.id, memberId: await reviewer(20001), now: Date.now() });
    await env.DB.prepare('INSERT OR IGNORE INTO reviewers (member_id, granted_at, granted_by) VALUES (?, ?, ?)').bind(f.memberId, Date.now(), 'test').run();
    expect((await listDropped(env.DB, { memberId: f.memberId, adultAllowed: true, now: Date.now(), lang: 'zh' }, 'all')).items).toEqual([]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM review_events WHERE actor_member_id=?").bind(f.memberId).first<{ n: number }>())!.n).toBe(0);
  });

  it('作者那邊看不出差別：不受理前後審核狀態完全一樣', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const author = async () => {
      const st = (await statusAmong(env.DB, [f.roleId])).get(f.roleId);
      const own = await env.DB.prepare("SELECT s.status, s.note FROM review_submissions s WHERE s.id=?").bind(s.id).first();
      return { st, own };
    };
    const before = await author();
    await dropSubmission(env.DB, { submissionId: s.id, memberId: await reviewer(20001), now: Date.now() });
    expect(await author()).toEqual(before);
    expect(before.st?.status).toBe('pending');
  });

  it.each(['welcome', 'roleReadme', 'roleReadmeJa', 'roleNameEn', 'roleDescKo', 'roleWelcomeEn'])('作者撤回後原樣重送：沿用原不受理案件，只改 %s 再送就回待審並標記', async (field) => {
    const f = await setup();
    if (field !== 'welcome') f.content.introduction = { [field]: 'Before' };
    await f.submit();
    const first = await f.pending();
    const a = await reviewer(20001);
    const { caseId } = await dropSubmission(env.DB, { submissionId: first.id, memberId: a, now: Date.now() });
    await f.edit();
    await f.submit();
    const second = await f.pending();
    expect(second.id).not.toBe(first.id);
    expect(await listQueue(env.DB, a, Date.now(), 'zh')).toEqual([]);
    const drop = await env.DB.prepare('SELECT case_id, source FROM review_drops WHERE submission_id=? AND restored_at IS NULL').bind(second.id).first<{ case_id: string; source: string }>();
    expect(drop).toEqual({ case_id: caseId, source: 'auto_same_content' });
    // 審核頻道不再為原樣重送發一則待審
    expect(await env.DB.prepare('SELECT 1 FROM review_deliveries WHERE id=?').bind('review:' + second.id).first()).toBeNull();
    expect(await env.DB.prepare('SELECT 1 FROM review_deliveries WHERE id=?').bind('review:' + first.id).first()).not.toBeNull();
    expect((await events(first.id)).map((e) => [e.action, e.source])).toContainEqual(['superseded', 'dropped']);

    await f.edit();
    if (field === 'welcome') f.content.welcome = '列車進站，車門打開。站務員看著你：「要上車嗎？還是留在月台？」';
    else f.content.introduction = { [field]: 'After' };
    await f.submit();
    const third = await f.pending();
    const queue = await listQueue(env.DB, a, Date.now(), 'zh');
    expect(queue.map((q) => [q.id, q.afterDrop])).toEqual([[third.id, true]]);
    expect((await env.DB.prepare('SELECT close_reason FROM review_drop_cases WHERE id=?').bind(caseId).first<{ close_reason: string }>())!.close_reason).toBe('resubmitted_changed');
  });
});

describe('批量不受理（管理員）', () => {
  it('同一個安裝的待審單一次移出；不是管理員擋下；別人領著的略過並寫原因；可一鍵復原', async () => {
    const one = await setup({ account: 10001, roleId: 'r1' });
    await one.submit('v1:device-a');
    const two = await setup({ account: 10002, roleId: 'r2' });
    await two.submit('v1:device-a');
    const s1 = await one.pending(), s2 = await two.pending();
    const plain = await reviewer(20001), mgr = await reviewer(20003, true);
    expect((await groupSubmissionIds(env.DB, s1.id, 'device'))?.sort()).toEqual([s1.id, s2.id].sort());
    await expect(dropBatch(env.DB, { anchorId: s1.id, scope: 'device', ids: [s1.id, s2.id], memberId: plain, now: Date.now() })).rejects.toThrow('review_batch_manager_required');
    await claim(env.DB, s2.id, plain, Date.now());
    const result = await dropBatch(env.DB, { anchorId: s1.id, scope: 'device', ids: [s1.id, s2.id, 'elsewhere'], memberId: mgr, now: Date.now() });
    expect(result.dropped).toEqual([s1.id]);
    expect(result.skipped).toEqual([{ id: s2.id, reason: 'claimed_by_other' }, { id: 'elsewhere', reason: 'not_in_group' }]);
    expect((await events(s1.id)).find((e) => e.action === 'drop')?.source).toBe('device_batch');
    // 已在不受理清單的不再算進這一組（提示列、sheet 標題、按鈕同一個口徑）
    expect(await groupSubmissionIds(env.DB, s2.id, 'device')).toEqual([s2.id]);
    expect((await restoreBatch(env.DB, { batchId: result.batchId, memberId: mgr, now: Date.now() })).restored).toEqual([s1.id]);
  });

  it('重送同一個批次不報成略過；復原這一批連作者原樣重送、自動回清單的那張一起復原', async () => {
    const one = await setup({ account: 10001, roleId: 'r1' });
    await one.submit('v1:device-a');
    const two = await setup({ account: 10002, roleId: 'r2' });
    await two.submit('v1:device-a');
    const s1 = await one.pending(), s2 = await two.pending();
    const mgr = await reviewer(20003, true);
    const batchId = crypto.randomUUID();
    const first = await dropBatch(env.DB, { anchorId: s1.id, scope: 'device', ids: [s1.id, s2.id], memberId: mgr, now: Date.now(), batchId });
    expect(first.dropped.sort()).toEqual([s1.id, s2.id].sort());
    const again = await dropBatch(env.DB, { anchorId: s1.id, scope: 'device', ids: [s1.id, s2.id], memberId: mgr, now: Date.now(), batchId });
    expect(again).toEqual({ batchId, dropped: [s1.id, s2.id], skipped: [] });
    // 作者撤回 s2 後原樣重送：新單自動回清單（沒有批次編號）。最後一個 setup 的封存替身是 two 的
    await two.edit();
    await two.submit('v1:device-a');
    const s2b = await two.pending();
    expect(s2b.id).not.toBe(s2.id);
    const restored = await restoreBatch(env.DB, { batchId, memberId: mgr, now: Date.now() });
    expect(restored.restored.sort()).toEqual([s1.id, s2b.id].sort());
    expect((await listQueue(env.DB, mgr, Date.now(), 'zh')).map((q) => q.id).sort()).toEqual([s1.id, s2b.id].sort());
  });

  it('安裝不認識就沒有同裝置這一組', async () => {
    const f = await setup();
    await f.submit();
    expect(await groupSubmissionIds(env.DB, (await f.pending()).id, 'device')).toBeNull();
  });

  it('離開待審就刪掉這張單的安裝紀錄', async () => {
    const f = await setup();
    await f.submit('v1:device-a');
    const s = await f.pending();
    await reject(s.id, await reviewer(20001), { reasons: ['opening.too_short'] });
    expect(await env.DB.prepare('SELECT 1 FROM review_submission_devices WHERE submission_id=?').bind(s.id).first()).toBeNull();
  });
});

describe('佇列分頁與作者標記', () => {
  it('首次通過前多次駁回重送都在新卡，保留重送標記和次數', async () => {
    const f = await setup();
    await f.submit();
    const a = await reviewer(20001);
    expect((await listQueue(env.DB, a, Date.now(), 'zh', 'new')).length).toBe(1);
    expect((await listQueue(env.DB, a, Date.now(), 'zh', 'updates')).length).toBe(0);
    for (const attempt of [2, 3]) {
      await reject((await f.pending()).id, a, { reasons: ['opening.too_short'] });
      await f.edit();
      f.content.welcome = `新的開場 ${attempt}`;
      await f.submit();
      expect(await listQueue(env.DB, a, Date.now(), 'zh', 'new')).toMatchObject([{ type: 'resubmit', attempt }]);
      expect(await listQueue(env.DB, a, Date.now(), 'zh', 'updates')).toEqual([]);
      expect(await queueCounts(env.DB)).toEqual({ new: 1, manual: 0, updates: 0, dropped: 0 });
    }
  });

  it('第一張卡的作者是新人；佇列不帶作者身分', async () => {
    const f = await setup();
    await f.submit();
    const [item] = await listQueue(env.DB, await reviewer(20001), Date.now(), 'zh');
    expect(item.authorMark).toEqual({ tier: 'new', manualTier: false, batchSuspected: false, deviceAccounts: null });
    expect(JSON.stringify(item)).not.toContain(f.memberId);
    expect(item.fast).toBe(false);
  });

  it('頭部門檻：20 件首次定案、Wilson 下限 ≥ 75；穩定：5 件 80%', () => {
    expect(autoTier({ works: 25, decided: 20, firstPass: 20, legacy: false })).toBe('top');
    expect(Math.round(wilsonLower(20, 20) * 100)).toBe(84);
    expect(autoTier({ works: 25, decided: 20, firstPass: 17, legacy: false })).toBe('stable');
    expect(autoTier({ works: 6, decided: 5, firstPass: 3, legacy: false })).toBe('general');
    expect(autoTier({ works: 2, decided: 0, firstPass: 0, legacy: true })).toBe('unknown');
    expect(autoTier({ works: 2, decided: 0, firstPass: 0, legacy: false })).toBe('new');
  });

  it('取消標記恢復自動標記；復原的不受理不算作者的不受理次數', async () => {
    const f = await setup();
    await f.submit();
    const s = await f.pending();
    const a = await reviewer(20001);
    await markAuthor(env.DB, { authorMemberId: f.memberId, kind: 'tier', value: 'top', reasonCode: 'content_checked', note: '', autoValue: 'new', actorMemberId: a, now: Date.now() });
    expect((await authorProfiles(env.DB, [f.memberId], Date.now())).get(f.memberId)?.tier).toBe('top');
    expect(await revokeAuthorMark(env.DB, { authorMemberId: f.memberId, kind: 'tier', now: Date.now() })).toBe(1);
    const back = (await authorProfiles(env.DB, [f.memberId], Date.now())).get(f.memberId)!;
    expect([back.tier, back.manual.tier]).toEqual(['new', undefined]);
    await dropSubmission(env.DB, { submissionId: s.id, memberId: a, now: Date.now() });
    expect((await authorProfiles(env.DB, [f.memberId], Date.now())).get(f.memberId)?.basis.dropCases90d).toBe(1);
    await restoreSubmission(env.DB, { submissionId: s.id, memberId: a, now: Date.now() });
    expect((await authorProfiles(env.DB, [f.memberId], Date.now())).get(f.memberId)?.basis.dropCases90d).toBe(0);
  });

  it('沒有成員列的作者量不到', async () => {
    expect((await authorProfiles(env.DB, ['nobody'], Date.now())).get('nobody')?.basis.memberSince).toBeNull();
  });
});

describe('內容指紋', () => {
  const draft = { avatarUrl: 'https://cdn.test/u/a.png', backgroundUrl: 'https://cdn.test/u/b.png' };
  const settings = (over: Record<string, unknown> = {}) => ({
    document: { roleName: 'A', roleDetailDesc: 'x', roleBackground: 'https://cdn.test/versions/1' },
    greetings: { welcome: 'hi', alternates: [], prologue: [] },
    worldbooks: [{ worldbookId: 'w1', name: 'b', entries: [{ entryId: '0', content: 'c' }] }],
    authorAsset: { rules: [], status: 'ok', version: 1 },
    ...over,
  });
  const fp = (s: Record<string, unknown>, d: typeof draft = draft, answers = '{}') => contentFingerprint(s, d, { ratingAnswers: answers, fandomKey: '' });

  it('重新封存（新的圖片路徑、世界書編號、版本號）指紋不變', async () => {
    const again = settings({ document: { roleName: 'A', roleDetailDesc: 'x', roleBackground: 'https://cdn.test/versions/2' }, worldbooks: [{ worldbookId: 'w2', name: 'b', entries: [{ entryId: '0', content: 'c' }] }], authorAsset: { rules: [], status: 'x', version: 9 } });
    expect(await fp(again)).toBe(await fp(settings()));
  });

  it('只換頭像也會變（頭像不在封存複製之列，留在設定裡比）', async () => {
    const base = await fp(settings());
    expect(await fp(settings({ document: { roleName: 'A', roleDetailDesc: 'x', roleBackground: 'https://cdn.test/versions/1', roleAvatar: 'https://cdn.test/u/new-face.png' } }))).not.toBe(base);
  });

  it('換封面、改世界書內容、改分級答案都會變', async () => {
    const base = await fp(settings());
    expect(await fp(settings(), { ...draft, backgroundUrl: 'https://cdn.test/u/c.png' })).not.toBe(base);
    expect(await fp(settings({ worldbooks: [{ worldbookId: 'w1', name: 'b', entries: [{ entryId: '0', content: 'changed' }] }] }))).not.toBe(base);
    expect(await fp(settings(), draft, '{"q":1}')).not.toBe(base);
  });

  it('以封存替代圖的內容辨認只換圖的重送，相同內容保留原指紋', async () => {
    const withAlternate = (alternateCoverDigest: string) =>
      contentFingerprint(settings(),draft,{ratingAnswers:'{}',fandomKey:'',alternateCoverDigest});
    const original = await withAlternate('same-image-content');
    expect(original).not.toBe(await fp(settings()));
    expect(await withAlternate('new-image-content')).not.toBe(original);
    expect(await withAlternate('same-image-content')).toBe(original);
  });

  it('讀不到設定就算不出來', async () => {
    expect(await fp({})).toBeNull();
  });

  it('同桶雙網域（舊素材網域與 assets.arkolink.com）封面與頭像算出同一個指紋；換路徑才變', async () => {
    const oldBg = `${LEGACY_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222`;
    const newBg = `${CANONICAL_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222`;
    const oldLand = `${LEGACY_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/33333333-3333-3333-3333-333333333333`;
    const newLand = `${CANONICAL_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/33333333-3333-3333-3333-333333333333`;
    const oldShare = `${LEGACY_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/44444444-4444-4444-4444-444444444444`;
    const newShare = `${CANONICAL_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/44444444-4444-4444-4444-444444444444`;
    const fpOld = await contentFingerprint(
      settings({ document: { roleName: 'A', roleDetailDesc: 'x', roleAvatar: oldBg, roleBackground: `${LEGACY_ASSET_ORIGIN}versions/1` } }),
      { backgroundUrl: oldBg, backgroundLandscapeUrl: oldLand, shareImageUrl: oldShare },
      { ratingAnswers: '{}', fandomKey: '' },
    );
    const fpNew = await contentFingerprint(
      settings({ document: { roleName: 'A', roleDetailDesc: 'x', roleAvatar: newBg, roleBackground: `${CANONICAL_ASSET_ORIGIN}versions/2` } }),
      { backgroundUrl: newBg, backgroundLandscapeUrl: newLand, shareImageUrl: newShare },
      { ratingAnswers: '{}', fandomKey: '' },
    );
    expect(fpNew).toBe(fpOld);
    const fpDifferent = await contentFingerprint(
      settings({ document: { roleName: 'A', roleDetailDesc: 'x', roleAvatar: newBg, roleBackground: `${CANONICAL_ASSET_ORIGIN}versions/2` } }),
      { backgroundUrl: `${CANONICAL_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/99999999-9999-9999-9999-999999999999`, backgroundLandscapeUrl: newLand, shareImageUrl: newShare },
      { ratingAnswers: '{}', fandomKey: '' },
    );
    expect(fpDifferent).not.toBe(fpNew);
  });

  it('既有不受理案件存的是切換前的舊網域指紋，切到 Arkolink 後原樣重送仍自動回到不受理', async () => {
    const oldBg = `${LEGACY_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222`;
    const newBg = `${CANONICAL_ASSET_ORIGIN}card-media/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222`;
    const f = await setup();
    let currentBg = oldBg;
    vi.spyOn(upstream, 'readForReview').mockImplementation(async () => ({
      document: { roleName: 'Fixture', roleTag: ['Roleplay'], roleDetailDesc: f.content.setting, roleAvatar: currentBg, roleBackground: currentBg },
      greetings: { welcome: f.content.welcome, alternates: [], prologue: [] },
      worldbooks: [],
      authorAsset: { rules: [], mountTrigger: '', mountLayer: '', pageMode: 'classic', status: 'ok', version: 1 },
      hashes: { card: '', welcome: '', worldbook: '', authorAsset: '', content: '' },
    }) as never);
    f.draft.avatarUrl = oldBg;
    f.draft.backgroundUrl = oldBg;
    await f.submit();
    const first = await f.pending();
    const a = await reviewer(20001);
    const { caseId } = await dropSubmission(env.DB, { submissionId: first.id, memberId: a, now: Date.now() });

    // 模擬切換前就存在 D1 的舊網域指紋列（未正規化、以舊素材網域算出）
    const savedAnswers = (await env.DB.prepare('SELECT rating_answers FROM review_submissions WHERE id=?').bind(first.id).first<{ rating_answers: string }>())!.rating_answers;
    const legacyPayload = {
      authorAsset: { mountLayer: '', mountTrigger: '', pageMode: 'classic', rules: [] },
      document: { roleAvatar: oldBg, roleDetailDesc: f.content.setting, roleName: 'Fixture', roleTag: ['Roleplay'] },
      fandom: '',
      greetings: { alternates: [], prologue: [], welcome: f.content.welcome },
      media: { background: oldBg, landscape: '', share: '' },
      ratingAnswers: savedAnswers,
      worldbooks: [],
    };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(legacyPayload)));
    const legacyFp = 'fp1:' + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    // 確認模擬的舊網域指紋確實不同於正規化後的 Arkolink 指紋，才會真正驗到候選比對
    expect(legacyFp).not.toBe((await env.DB.prepare('SELECT content_fingerprint FROM review_submissions WHERE id=?').bind(first.id).first<{ content_fingerprint: string }>())!.content_fingerprint);
    await env.DB.prepare('UPDATE review_drop_cases SET fingerprint=? WHERE id=?').bind(legacyFp, caseId).run();

    // 切到 assets.arkolink.com 後原樣重送，必須仍命中同一個不受理案件
    currentBg = newBg;
    f.draft.avatarUrl = newBg;
    f.draft.backgroundUrl = newBg;
    await f.edit();
    await f.submit();
    const second = await f.pending();
    const drop = await env.DB.prepare('SELECT case_id, source FROM review_drops WHERE submission_id=? AND restored_at IS NULL').bind(second.id).first<{ case_id: string; source: string }>();
    expect(drop).toEqual({ case_id: caseId, source: 'auto_same_content' });
  });
});

describe('介紹指紋切換期間重送', () => {
  it.each([
    ['舊案清空原文', { roleReadme: 'Before' }, true],
    ['舊案清空日文', { roleReadmeJa: '以前' }, true],
    ['舊案清空最後一份譯文', { roleNameKo: '이름' }, true],
    ['舊案原本就空', {}, false],
    ['舊封存版讀不到', null, true],
  ] as const)('%s', async (_, oldFields, shouldQueue) => {
    const f = await setup();
    // The old submission projection omitted every introduction field, even when
    // present on the sealed edition. Only the later drop uses current code.
    await f.submit();
    const first = await f.pending();
    await env.DB.prepare("UPDATE review_submission_features SET features=json_remove(features,'$.introductionCompared') WHERE submission_id=?").bind(first.id).run();
    const a = await reviewer(20001);
    const { caseId } = await dropSubmission(env.DB, { submissionId: first.id, memberId: a, now: Date.now() });
    await f.edit();
    const read = vi.spyOn(upstream, 'readSealedForReview').mockImplementation(async () => {
      if (!oldFields) throw new Error('Unavailable');
      return { document: { roleDetailDesc: LONG, ...oldFields } } as never;
    });
    await f.submit();
    const second = await f.pending();
    const queue = await listQueue(env.DB, a, Date.now(), 'zh');
    expect(queue.map(q => [q.id, q.afterDrop])).toEqual(shouldQueue ? [[second.id, true]] : []);
    const drop = await env.DB.prepare('SELECT source FROM review_drops WHERE submission_id=?').bind(second.id).first('source');
    expect(drop).toBe(shouldQueue ? null : 'auto_same_content');
    const notice = await env.DB.prepare('SELECT 1 FROM review_deliveries WHERE id=?').bind('review:' + second.id).first();
    expect(!!notice).toBe(shouldQueue);
    expect(await env.DB.prepare('SELECT close_reason FROM review_drop_cases WHERE id=?').bind(caseId).first('close_reason'))
      .toBe(shouldQueue ? 'resubmitted_changed' : null);
    expect(read.mock.calls.map(call => call[1])).toEqual([first.source_role_id]);
  });

  it('新案原樣重送無須再讀舊封存版', async () => {
    const f = await setup();
    await f.submit();
    const a = await reviewer(20001);
    await dropSubmission(env.DB, { submissionId: (await f.pending()).id, memberId: a, now: Date.now() });
    await f.edit();
    const read = vi.spyOn(upstream, 'readSealedForReview').mockRejectedValue(new Error('Unavailable'));
    await f.submit();
    expect(await listQueue(env.DB, a, Date.now(), 'zh')).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});
