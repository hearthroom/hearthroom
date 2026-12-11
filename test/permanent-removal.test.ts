import { env, SELF } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { upsertCard } from '../src/cards';
import { appAdmins, bearer, GENERAL_RATING, identities, makeMember, resetDb, restoreUpstream, role } from './helpers';
import { workPolicyGateway } from '../src/work-policy';

const source = 'ad371e0b-b317-42cd-bcc5-c69c3c5b9a53';
const sync = (card: string, token: string) => SELF.fetch('https://c.test/v1/moderation/cards/' + card + '/permanent-removal/sync', {
  method: 'POST', headers: bearer(token),
});

afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

it('syncs an issuer removal, retires pending reviews and denies legacy submissions', async () => {
  await resetDb();
  await makeMember(10001);
  await makeMember(10002);
  identities({author: 10001, admin: 10002});
  appAdmins('admin');
  const card = await upsertCard(env.DB, role({roleId: source, name: 'Synthetic card', authorNumId: 10001}), Date.now());
  await env.DB.prepare(`INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,content_hash,submitted_at)
    VALUES('pending-review',?,'arkolink',?,'re','pending','hash',?)`).bind(card.id, source, Date.now()).run();

  expect((await sync(card.id, 'author')).status).toBe(403);
  vi.spyOn(workPolicyGateway, 'permanentRemoval').mockResolvedValue({ revision: 1, removed: true });
  const clockBefore = Number(await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first('revision'));
  const response = await sync(card.id, 'admin');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ revision: 1, removed: true });
  expect(await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first('revision')).toBe(clockBefore+1);
  expect((await sync(card.id, 'admin')).status).toBe(200);
  expect(await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first('revision')).toBe(clockBefore+1);
  expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id='pending-review'").first('status')).toBe('superseded');
  expect((await SELF.fetch('https://c.test/v1/cards/' + source)).status).toBe(404);
  const legacy = await SELF.fetch('https://c.test/v1/cards', {
    method: 'POST', headers: {...bearer('author'), 'Content-Type': 'application/json'},
    body: JSON.stringify({roleId: source, ratingAnswers: GENERAL_RATING, operationId: crypto.randomUUID()}),
  });
  expect(legacy.status).toBe(409);
  expect(await legacy.json()).toMatchObject({error: 'visibility_restricted'});
  await expect(env.DB.prepare(`INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,content_hash,submitted_at)
    VALUES('racing-review',?,'arkolink',?,'re','pending','hash',?)`).bind(card.id, source, Date.now()).run())
    .rejects.toThrow('permanent_removal_restricted');
  await env.DB.prepare("UPDATE cards SET public_blocked=0 WHERE id=?").bind(card.id).run();
  expect(await env.DB.prepare("SELECT public_blocked FROM cards WHERE id=?").bind(card.id).first('public_blocked')).toBe(1);


  vi.mocked(workPolicyGateway.permanentRemoval).mockResolvedValue({revision: 2, removed: false});
  expect((await sync(card.id, 'admin')).status).toBe(200);
  expect((await SELF.fetch('https://c.test/v1/cards/' + source)).status).toBe(200);
  vi.mocked(workPolicyGateway.permanentRemoval).mockResolvedValue({revision: 1, removed: true});
  expect((await sync(card.id, 'admin')).status).toBe(409);
  expect((await SELF.fetch('https://c.test/v1/cards/' + source)).status).toBe(200);
});
