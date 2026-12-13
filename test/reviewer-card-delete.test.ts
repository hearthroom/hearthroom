import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dueForSync } from '../src/cards';
import { startsAtPrimary } from '../src/d1-session';
import { syncBatch } from '../src/index';
import { reconcileReviewerCardDeletions } from '../src/reviewer-card-deletion';
import { RoleGone, upstream } from '../src/upstream';
import { legacyPolicyFixture, restoreLegacyPolicyFixture } from './work-policy-fixture';
import { bearer, identities, makeReviewer, ratingBody, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, rolesOnMainSite } from './helpers';

const hour = 60 * 60 * 1000;
const origin = 'https://c.test';
const bound = env as typeof env & { HOSTING_SERVICE_KEY: string };
let originalKey: string;

const get = (path: string, token?: string) => SELF.fetch(origin + path, { headers: token ? bearer(token) : {} });
const post = (path: string, token: string, body: unknown) => SELF.fetch(origin + path, {
  method: 'POST', headers: { ...bearer(token), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

beforeEach(async () => {
  await resetDb();
  legacyPolicyFixture();
  identities({ author: 10001, reviewer: 20001, outsider: 20003 });
  rolesOnMainSite({ roleId: 'role-1', authorNumId: 10001 });
  reviewUpstream();
  reviewOn();
  await makeReviewer(20001);
  await makeReviewer(10001);
  originalKey = bound.HOSTING_SERVICE_KEY;
  bound.HOSTING_SERVICE_KEY = 'fixture';
});
afterEach(() => {
  bound.HOSTING_SERVICE_KEY = originalKey;
  vi.restoreAllMocks();
  restoreUpstream();
  reviewOff();
  restoreLegacyPolicyFixture();
});

async function publishCard() {
  const registered = await post('/v1/cards', 'author', {
    roleId: 'role-1', ...ratingBody(false), operationId: crypto.randomUUID(),
  });
  expect([200, 201]).toContain(registered.status);
  const review = await env.DB.prepare('SELECT id,card_id FROM review_submissions').first<{ id: string; card_id: number }>();
  expect(review).toBeTruthy();
  const claim = await post(`/v1/review/${review!.id}/claim`, 'reviewer', {});
  const { generation } = await claim.json<{ generation: string }>();
  const decided = await post(`/v1/review/${review!.id}/stamp`, 'reviewer', { verdict: 'approve', generation });
  expect(decided.status, await decided.clone().text()).toBe(200);
  return review!.card_id;
}

function mockProviderChanges() {
  const originalFetch = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (!String(input).endsWith('/hosting/work-access/role-1/reviewer-deletion')) return originalFetch(input, init);
    const { action, removalId, operationId: op } = JSON.parse(String(init?.body));
    expect(new Headers(init?.headers).get('X-Hosting-Key')).toBe('fixture');
    const hiddenAt = Date.now();
    return Response.json({ sourceRoleId: 'role-1', removalId, operationId: op,
      state: action === 'hide' ? 'hidden' : 'restored', hiddenAt, expiresAt: hiddenAt + 30 * 24 * hour });
  });
}

it('審核員可隱藏與還原，其他帳號被拒，重送刪除只通知作者一次', async () => {
  const card = await publishCard();
  const route = `/v1/review/cards/${card}`;
  const operationId = crypto.randomUUID();
  const provider = mockProviderChanges();
  const body = { operationId, reason: '明確的合成處置原因' };
  expect((await post(route + '/delete', 'outsider', body)).status).toBe(403);
  expect((await post(route + '/delete', 'reviewer', { ...body, reason: ' ' })).status).toBe(400);
  const nil = '00000000-0000-0000-0000-000000000000';
  expect((await post(route + '/delete', 'reviewer', { ...body, operationId: nil })).status).toBe(400);
  const self = await post(route + '/delete', 'author', body);
  expect(self.status).toBe(403);
  expect(await self.json()).toMatchObject({ error: 'moderation_self_review' });
  expect((await get(`/v1/cards/${card}?view=0`)).status).toBe(200);
  expect((await dueForSync(env.DB, 20)).map(row => Number(row.id))).toContain(card);

  const deleted = await post(route + '/delete', 'reviewer', body);
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  expect(await deleted.json()).toMatchObject({ cardNumber: card, state: 'hidden', operationId });
  expect((await get(`/v1/cards/${card}?view=0`)).status).toBe(404);
  expect((await dueForSync(env.DB, 20)).map(row => Number(row.id))).not.toContain(card);
  expect((await post(route + '/restore', 'reviewer', { operationId: nil })).status).toBe(400);
  expect(startsAtPrimary('GET', '/v1/review/cards/deleted')).toBe(true);
  const listed = await get('/v1/review/cards/deleted', 'reviewer');
  expect(await listed.json()).toMatchObject({ items: [{ cardNumber: card, state: 'hidden' }] });
  expect((await post(route + '/delete', 'reviewer', body)).status).toBe(200);
  expect(provider.mock.calls.filter(([input]) => String(input).endsWith('/reviewer-deletion'))).toHaveLength(1);
  const notice = await env.DB.prepare("SELECT COUNT(*) FROM card_moderation_receipts WHERE card_id=? AND action='suspend'").bind(card).first<number>();
  expect(Object.values(notice!)[0]).toBe(1);

  const receiptTime = Date.now();
  const providerNotice = (action: 'provider_takedown' | 'provider_restore', at: number) => env.DB.prepare(`INSERT INTO card_moderation_receipts
    (event_key, card_id, provider_role_id, action, reason, created_at) VALUES (?, ?, 'role-1', ?, '', ?)`)
    .bind(crypto.randomUUID(), card, action, at).run();
  await providerNotice('provider_takedown', receiptTime);
  expect((await post(route + '/restore', 'reviewer', { operationId: crypto.randomUUID() })).status).toBe(200);
  expect((await get(`/v1/cards/${card}?view=0`)).status).toBe(404);
  expect((await dueForSync(env.DB, 20)).map(row => Number(row.id))).not.toContain(card);
  await providerNotice('provider_restore', receiptTime + 1);
  expect((await get(`/v1/cards/${card}?view=0`)).status).toBe(200);
  expect((await dueForSync(env.DB, 20)).map(row => Number(row.id))).toContain(card);
  expect(await (await get('/v1/review/cards/deleted', 'reviewer')).json()).toMatchObject({ items: [] });
});

it.each([false, true])('藏卡中讀到的 404 不影響還原（同步寫回前已還原：%s）', async restoreBeforeWrite => {
  const card = await publishCard();
  const readCard = () => env.DB.prepare('SELECT status, public_blocked, approved_hosted_role_id FROM cards WHERE id=?')
    .bind(card).first<{ status: string; public_blocked: number; approved_hosted_role_id: string }>();
  expect((await readCard())?.approved_hosted_role_id).toBeTruthy();
  const route = `/v1/review/cards/${card}`;
  const restore = () => post(route + '/restore', 'reviewer', { operationId: crypto.randomUUID() });
  mockProviderChanges();
  const started = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<void>();
  vi.spyOn(upstream, 'fetchRole').mockImplementation(async () => {
    started.resolve();
    await delayed.promise;
    throw new RoleGone();
  });
  const sync = syncBatch(env);
  try {
    await Promise.race([started.promise, sync.then(() => { throw new Error('同步未讀取目標卡'); })]);
    const hidden = await post(route + '/delete', 'reviewer', {
      operationId: crypto.randomUUID(), reason: '合成同步競態測試',
    });
    expect(hidden.status, await hidden.text()).toBe(200);
    if (restoreBeforeWrite) expect((await restore()).status).toBe(200);
  } finally {
    delayed.resolve();
    await sync;
  }
  if (!restoreBeforeWrite) expect((await restore()).status).toBe(200);
  expect(await readCard()).toMatchObject({ status: 'approved', public_blocked: 0 });
});

it('到期才清除卡片資料，保留墓碑、審核稽核和一筆作者通知', async () => {
  const card = await publishCard();
  const route = `/v1/review/cards/${card}`;
  const hiddenAt = Date.now();
  const expiresAt = hiddenAt + 30 * 24 * hour;
  const alternate = crypto.randomUUID();
  const version = crypto.randomUUID();
  const { source_role_id, member_id, work_id } = (await env.DB.prepare(`SELECT c.source_role_id,w.member_id,w.id AS work_id
    FROM cards c JOIN works w ON w.source_role_id=c.source_role_id AND w.source_provider=c.provider WHERE c.id=?`)
    .bind(card).first<{source_role_id:string; member_id:string; work_id:string}>())!;
  await env.DB.batch([
    env.DB.prepare("UPDATE card_numbers SET cover_alternate_key=?,cover_alternate_digest='synthetic-digest' WHERE num=?").bind(alternate,card),
    env.DB.prepare(`INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,created_at,card_id,
      update_kind,update_note,cover_alternate_key) VALUES(?,?,?,?,?,'arkolink',?,?,'major','Synthetic author update',?)`)
      .bind(version,work_id,member_id,crypto.randomUUID(),source_role_id,hiddenAt,card,alternate),
    env.DB.prepare(`INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,card_id,extra)
      VALUES(?,?,'followed_work','/cards/fixture',?,?,json_object('event','update','note','Synthetic author update'))`)
      .bind('update:'+version+':fixture',member_id,hiddenAt,card),
  ]);
  const avatar = env.AVATARS!;
  const prefix = 'alternate-covers/'+alternate;
  await Promise.all(['original','list','share'].map(variant => avatar.put(prefix+'/'+variant,'synthetic')));
  const originalFetch = globalThis.fetch;
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (!String(input).endsWith('/hosting/work-access/role-1/reviewer-deletion')) return originalFetch(input, init);
    const { action, removalId, operationId } = JSON.parse(String(init?.body));
    return Response.json({ sourceRoleId: 'role-1', removalId, operationId,
      state: action === 'hide' ? 'hidden' : 'purged', hiddenAt, expiresAt });
  });
  const operationId = crypto.randomUUID();
  const reason = '合成稽核理由';
  expect((await post(route + '/delete', 'reviewer', { operationId, reason })).status).toBe(200);
  const notices = await env.DB.prepare('SELECT kind,extra FROM community_notifications WHERE event_key=?')
    .bind('reviewer-card-deletion:' + operationId).all<{kind: string; extra: string}>();
  expect(notices.results).toHaveLength(1);
  expect(JSON.parse(notices.results[0]!.extra)).toMatchObject({ reason, cardNumber: card, restoreUntil: expiresAt });
  await reconcileReviewerCardDeletions(env, expiresAt - 1);
  expect(provider.mock.calls.filter(([input]) => String(input).endsWith('/reviewer-deletion'))).toHaveLength(1);
  expect(await env.DB.prepare('SELECT names FROM cards WHERE id=?').bind(card).first()).not.toMatchObject({ names: '{}' });
  const unavailable = new Proxy(avatar, {
    get(target, property) {
      if (property === 'delete') return async () => { throw new Error('temporary synthetic object store outage'); };
      return Reflect.get(target, property);
    },
  });
  await reconcileReviewerCardDeletions({ ...env, AVATARS: unavailable }, expiresAt);
  expect(await env.DB.prepare('SELECT state FROM reviewer_card_deletions WHERE removal_id=?').bind(operationId).first())
    .toEqual({ state:'purging' });
  expect(await avatar.head(prefix+'/original')).toBeTruthy();
  await reconcileReviewerCardDeletions(env, expiresAt + 1);
  expect(provider.mock.calls.filter(([input]) => String(input).endsWith('/reviewer-deletion'))).toHaveLength(3);
  expect(await env.DB.prepare('SELECT id,names,search_body,status,public_blocked FROM cards WHERE id=?').bind(card).first())
    .toMatchObject({ id: card, names: '{}', search_body: '', status: 'unshared', public_blocked: 1 });
  expect(await env.DB.prepare('SELECT state,reason FROM reviewer_card_deletions WHERE removal_id=?').bind(operationId).first())
    .toMatchObject({ state: 'purged', reason });
  expect(await env.DB.prepare('SELECT update_kind,update_note,cover_alternate_key FROM hosting_versions WHERE version_id=?').bind(version).first())
    .toEqual({ update_kind:'major',update_note:'',cover_alternate_key:null });
  expect(await env.DB.prepare('SELECT cover_alternate_key,cover_alternate_digest FROM card_numbers WHERE num=?').bind(card).first())
    .toEqual({ cover_alternate_key:null,cover_alternate_digest:null });
  expect(await env.DB.prepare("SELECT json_extract(extra,'$.note') AS note FROM community_notifications WHERE event_key=?")
    .bind('update:'+version+':fixture').first()).toEqual({ note:null });
  expect(await Promise.all(['original','list','share'].map(variant => avatar.head(prefix+'/'+variant)))).toEqual([null,null,null]);
  const audit = await env.DB.prepare("SELECT action FROM audit_log WHERE subject_id=? AND action LIKE 'reviewer_card_%' ORDER BY action")
    .bind(String(card)).all();
  expect(audit.results).toEqual([{ action: 'reviewer_card_delete' }, { action: 'reviewer_card_purge' }]);
  expect(await (await get('/v1/review/cards/deleted', 'reviewer')).json()).toMatchObject({ items: [] });
  expect((await get(`/v1/cards/${card}?view=0`)).status).toBe(404);
});
