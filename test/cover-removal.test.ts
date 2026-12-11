import { createExecutionContext, env, SELF, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it } from 'vitest';
import worker from '../src/index';
import { upsertCard, syncStatement } from '../src/cards';
import { bearer, envWithAssets, identities, makeMember, makeReviewer, resetDb, restoreUpstream, role } from './helpers';

const original = {
  ...role({ roleId: 'cover-removal', name: 'Synthetic cover', tags: ['r18g'] }),
  shareImageUrl: 'https://assets.arkolink.com/share.png',
  backgroundLandscapeUrl: 'https://assets.arkolink.com/landscape.png',
};
const fallback = '/images/moderated-cover.webp';
const alternate = 'a'.repeat(32);
let card: string;

const read = (path: string, token?: string) => SELF.fetch('https://c.test' + path, { headers: token ? bearer(token) : {} });
const remove = (patch: Record<string, unknown> = {}, actor = 'reviewer') =>
  SELF.fetch(`https://c.test/v1/moderation/cards/${card}/remove-cover`, {
    method: 'POST', headers: { ...bearer(actor), 'Content-Type': 'application/json' },
    body: JSON.stringify({ operationId: crypto.randomUUID(), version: '', reason: 'cover', confirmed: true, ...patch }),
  });

beforeEach(async () => {
  await resetDb();
  await makeReviewer(2);
  await makeReviewer(3);
  await makeMember(10001);
  identities({ author: 10001, reviewer: 2, other: 3 });
  card = (await upsertCard(env.DB, original, Date.now())).id;
});
afterEach(restoreUpstream);

it('replaces the public media across discovery, card and share preview, and records one author notice', async () => {
  const discovery = () => read('/v1/cards?zone=all').then(r => r.json()) as Promise<{items: unknown[]}>;
  const page = () => read(`/v1/cards/${card}`).then(r => r.json());
  await env.DB.prepare('UPDATE card_numbers SET cover_alternate_enabled=1,cover_alternate_key=? WHERE num=?').bind(alternate,card).run();
  expect((await discovery()).items[0]).toMatchObject({ avatarUrl: original.backgroundUrl, coverAlternatePending: true });
  expect(await page()).toMatchObject({ shareImageUrl: original.shareImageUrl, landscapeUrl: original.backgroundLandscapeUrl });
  const operationId = crypto.randomUUID();
  expect((await remove({ operationId })).status).toBe(201);
  expect((await remove({ operationId })).status).toBe(200);
  expect((await remove({ note:'Different request', reason:'other', operationId })).status).toBe(409);
  expect((await remove()).status).toBe(409);

  const list = (await discovery()).items[0];
  expect(list).toMatchObject({ avatarUrl: fallback, coverSensitive: false });
  expect(list).not.toHaveProperty('coverAlternatePending');
  expect(await page()).toMatchObject({ avatarUrl: fallback, shareImageUrl: null, landscapeUrl: null });
  const ctx = createExecutionContext();
  const html = await worker.fetch(new Request(`https://c.test/cards/${card}`),envWithAssets(),ctx).then(r => r.text());
  await waitOnExecutionContext(ctx);
  expect(html).toContain(`<meta property="og:image" content="https://sukisuki.ai${fallback}">`);
  expect(html).not.toContain('assets.arkolink.com');
  expect(await env.DB.prepare('SELECT cover_alternate_enabled,cover_alternate_key FROM card_numbers WHERE num=?').bind(card).first())
    .toEqual({ cover_alternate_enabled: 0, cover_alternate_key: null });
  expect(await read(`/v1/moderation/cards/${card}`, 'reviewer').then(r => r.json())).toMatchObject({
    card: { canRemoveCover: false }, events: [{ action: 'remove_cover', reason: 'cover' }],
  });
  const notices = await env.DB.prepare("SELECT member_id,kind,path,extra FROM community_notifications WHERE kind='cover_removed'").all();
  expect(notices.results).toHaveLength(1);
  expect(notices.results[0]).toMatchObject({ member_id: 'member-10001', path: `/cards/${card}/edit` });
  expect(JSON.parse(String(notices.results[0].extra))).toMatchObject({ reason: 'cover' });
  expect(await read('/metrics').then(r=>r.text())).toContain('hearthroom_moderation_requests_total{operation="remove_cover",outcome="success"}');
});

it('requires confirmation, a reason and reviewer permission; rejects a changed version', async () => {
  expect((await remove({ confirmed: false })).status).toBe(400);
  expect((await remove({ reason: 'other', note: '  ' })).status).toBe(400);
  expect((await remove({ reason: 'unrecognized' })).status).toBe(400);
  const stale = await remove({ version: 'stale' });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({error:'cover_removal_conflict'});
  expect((await remove({}, 'author')).status).toBe(403);
  const owned = await upsertCard(env.DB, role({ roleId: 'reviewer-owned', authorNumId: 2 }), Date.now());
  card = owned.id;
  expect((await remove()).status).toBe(403);
  expect(await env.DB.prepare("SELECT count(*) n FROM moderation_events WHERE action='remove_cover'").first()).toEqual({n:0});
});

it('keeps the fallback through sync and restores only a different cover after approval', async () => {
  expect((await remove()).status).toBe(201);
  const page = () => read(`/v1/cards/${card}`).then(r => r.json());
  const changed = { ...original, backgroundUrl: 'https://assets.arkolink.com/new-cover.png' };
  await syncStatement(env.DB,card,0,changed,Date.now()).run();
  expect(await page()).toMatchObject({ avatarUrl: fallback });
  const now = Date.now() + 100;
  async function prepareReview(id: string, cover: string, submittedAt: number) {
    await env.DB.prepare("INSERT INTO review_submissions(id,card_id,kind,content_hash,status,submitted_at,rating,provider,source_role_id) VALUES(?,?,'re',?,'pending',?,'G','arkolink',?)")
      .bind(id,card,id,submittedAt,original.roleId).run();
    await env.DB.prepare("INSERT INTO hosting_versions(version_id,submission_id,card_id,source_role_id,hosted_revision_id,member_id,work_id,operation_id,provider,public_role,state,created_at) VALUES(?,?,?,?,?,'member-10001','fixture',?,'arkolink',?,'prepared',?)")
      .bind(id,id,card,original.roleId,id,id,JSON.stringify({...original,backgroundUrl:cover}),submittedAt).run();
  }
  await prepareReview('same-cover',original.backgroundUrl!,now);
  await env.DB.prepare("UPDATE review_submissions SET status='approved' WHERE id='same-cover'").run();
  expect(await page()).toMatchObject({ avatarUrl: fallback });
  await prepareReview('new-cover',changed.backgroundUrl,now+1);
  expect(await page()).toMatchObject({ avatarUrl: fallback });
  await env.DB.prepare("UPDATE review_submissions SET status='approved' WHERE id='new-cover'").run();
  expect(await page()).toMatchObject({ avatarUrl: changed.backgroundUrl });
  // Correction projects an older approved version and its media in one UPDATE.
  await env.DB.prepare("UPDATE cards SET approved_version_id='same-cover',background_url=?,share_image_url=?,landscape_url=? WHERE id=?")
    .bind(original.backgroundUrl, original.shareImageUrl, original.backgroundLandscapeUrl, card).run();
  expect(await page()).toMatchObject({ avatarUrl: fallback, shareImageUrl: null, landscapeUrl: null });
});

it('records a claimed complaint disposition and delivers only the author-facing reason', async () => {
  function post(path: string, token: string, body: object) {
    return SELF.fetch('https://c.test' + path, {
      method: 'POST', headers: { ...bearer(token), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  }
  const path = `/v1/cards/${card}/reports`;
  const { versionToken } = await read(path).then(r => r.json()) as {versionToken: string};
  expect((await post(path,'other',{ versionToken, reason:'cover', operationId:crypto.randomUUID() })).status).toBe(201);
  const root = '/v1/moderation/card-reports';
  const { items: [group] } = await read(root,'reviewer').then(r => r.json()) as {items:{id:string}[]};
  const claim = await post(`${root}/${group.id}/claim`,'reviewer',{operationId:crypto.randomUUID()});
  expect(claim.status).toBe(200);
  const { revision } = await claim.json() as {revision:number};
  expect((await remove({reason:'other',note:'The portrait contains a direct spoiler.'})).status).toBe(201);
  expect(await read(`${root}/${group.id}`,'reviewer').then(r=>r.json())).toMatchObject({actions:['remove_cover']});
  const closed = await post(`${root}/${group.id}/close`,'reviewer',{
    operationId:crypto.randomUUID(),revision,result:'upheld',note:'Internal complaint note',
  });
  expect(closed.status).toBe(200);
  expect(await closed.json()).toMatchObject({disposition:'remove_cover'});
  const notices = '/v1/me/community/notifications';
  const author = await read(notices,'author').then(r=>r.json());
  expect(author).toMatchObject({ items:[{ kind:'cover_removed',extra:{reason:'other',note:'The portrait contains a direct spoiler.'} }] });
  expect(JSON.stringify(author)).not.toContain('Internal complaint note');
  expect(await read(notices,'other').then(r=>r.text())).not.toContain('The portrait contains a direct spoiler.');
});
