import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import app from '../src/index';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appAdmins, bearer, identities, makeMember, resetDb, restoreUpstream } from './helpers';
import { upstream } from '../src/upstream';
import { beginLink, acceptIdentity, communityView, completeLink, projection, publicCommunityView } from '../src/community/service';
import { appearanceView, saveAppearance, syncAppearance } from '../src/community/appearance';
import { opsMetrics } from '../src/ops-metrics';
import type { Env } from '../src/types';
import { XMAS_2026 } from '../shared/xmas-2026';

const config = (xmas = 'on') => ({ ...env, XMAS2026: xmas, COMMUNITY_ENABLED: 'true', COMMUNITY_GUILD_ID: '123456789012345678', COMMUNITY_BRIDGE_KEY: 'a'.repeat(64), DISCORD_CLIENT_ID: '223456789012345678', DISCORD_CLIENT_SECRET: 'test', COMMUNITY_SITE_URL: 'https://hearthroom.club' }) as Env;
const base = { avatarSource: 'site', nameStyle: 'none', frame: 'none', publicAppearance: true };
let member: string;

const own = (...keys: string[]) => env.DB.batch(keys.map(k => env.DB.prepare('INSERT INTO community_cosmetic_grants(member_id,item_key,granted_at) VALUES(?,?,?)').bind(member, k, Date.now())));
const refund = (...keys: string[]) => env.DB.batch(keys.map(k => env.DB.prepare('DELETE FROM community_cosmetic_grants WHERE member_id=? AND item_key=?').bind(member, k)));
const stored = () => env.DB.prepare('SELECT name_style,frame,avatar,banner,tag,theme FROM community_appearance_preferences WHERE member_id=?').bind(member).first();
const failure = (p: Promise<unknown>) => p.then(() => null, (e: { status?: number; message?: string }) => ({ status: e.status, code: e.message }));
const plain = { avatarUrl: null, decorationUrl: null, nameStyle: 'none', frame: 'none' };
const user = '423456789012345678';
async function boostingSupporter() {
  const nonce = 'n'.repeat(40), start = await beginLink(config(), member, nonce);
  await completeLink(config(), member, await acceptIdentity(config(), start.state, { id: user, name: 'Member' }), nonce);
  await syncAppearance(config(), { user, version: (await projection(config(), user)).version, observedAt: Date.now(), member: true, boostingSince: Date.now() - 10000, avatar: null, guildAvatar: null, decoration: null, guildDecoration: null });
}

beforeEach(async () => { await resetDb(); member = await makeMember(21); });
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

it('owners wear Christmas items in all six slots; a forged request for an unowned item is 403 (review focus 7)', async () => {
  identities({ player: 21 });
  const patch = async (body: object) => {
    const ctx = createExecutionContext();
    const res = await app.fetch(new Request('https://c.test/v1/me/community/appearance', { method: 'PATCH', headers: { ...bearer('player'), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), config(), ctx);
    await waitOnExecutionContext(ctx);
    return res;
  };
  const forged = await patch({ ...base, frame: 'frame_xmas_ruby_a' });
  expect(forged.status).toBe(403);
  expect(await forged.json()).toMatchObject({ error: 'cosmetic_not_owned' });
  expect(await stored()).toBeNull();

  const outfit = { nameStyle: 'name_xmas_frost', frame: 'frame_xmas_snow', avatar: 'avatar_xmas_cat', banner: 'banner_xmas_snowtown', tag: 'tag_xmas_pick', theme: 'theme_xmas_night' };
  await own(...Object.values(outfit));
  const ok = await patch({ ...base, ...outfit });
  expect(ok.status).toBe(200);
  expect((await ok.json<{ appearance: { preferences: object; effective: object } }>()).appearance).toMatchObject({ preferences: outfit, effective: outfit });
  expect(await publicCommunityView(config(), member)).toMatchObject({ appearance: { ...outfit, avatarUrl: null, decorationUrl: null } });
  // Each slot on its own: owned key passes, unowned key in the same slot is refused.
  for (const [field, key] of [['avatar', 'avatar_xmas_suki'], ['banner', 'banner_xmas_goldsatin_a'], ['theme', 'theme_xmas_red'], ['nameStyle', 'name_xmas_holly_a']])
    expect(await failure(saveAppearance(config(), member, { ...base, ...outfit, [field]: key }))).toEqual({ status: 403, code: 'cosmetic_not_owned' });
  const metrics = await opsMetrics(env.DB);
  expect(metrics).toContain('hearthroom_cosmetic_equip_total{slot="frame",motion="static",outcome="success"} 1');
  expect(metrics).toContain('hearthroom_cosmetic_equip_total{slot="frame",motion="animated",outcome="denied"} 1');
  expect(metrics).toContain('hearthroom_cosmetic_equip_total{slot="banner",motion="animated",outcome="denied"} 1');
  expect(metrics).toContain('hearthroom_cosmetic_equip_total{slot="theme",motion="static",outcome="success"} 1');
});

it('rejects unknown keys and keys from another slot as bad input', async () => {
  await own('name_xmas_frost', 'tag_xmas_pick');
  for (const bad of [{ frame: 'name_xmas_frost' }, { avatar: 'hearth' }, { tag: 'tag_xmas_unknown' }, { theme: 'discord' }, { banner: 1 }, { nameStyle: 'tag_xmas_pick' }, { extra: 'none' }])
    expect(await failure(saveAppearance(config(), member, { ...base, ...bad }))).toEqual({ status: 400, code: 'community_input' });
});

it('a basic owner of the static version cannot wear the animated one', async () => {
  await own('frame_xmas_snow', 'avatar_xmas_cat', 'theme_xmas_night', 'banner_xmas_snowtown');
  await saveAppearance(config(), member, { ...base, frame: 'frame_xmas_snow', avatar: 'avatar_xmas_cat' });
  for (const animated of [{ frame: 'frame_xmas_snow_a' }, { avatar: 'avatar_xmas_cat_a' }, { theme: 'theme_xmas_night_a' }, { banner: 'banner_xmas_snowtown_a' }])
    expect(await failure(saveAppearance(config(), member, { ...base, ...animated }))).toEqual({ status: 403, code: 'cosmetic_not_owned' });
  expect(await stored()).toMatchObject({ frame: 'frame_xmas_snow', avatar: 'avatar_xmas_cat' });
});

it('a lapsed Discord boost greys out sponsor perks but not Christmas items; sponsor rule and error code unchanged', async () => {
  await boostingSupporter();
  await own('name_xmas_frost', 'tag_xmas_pick');
  await saveAppearance(config(), member, { ...base, frame: 'hearth', nameStyle: 'name_xmas_frost', tag: 'tag_xmas_pick' });
  expect((await appearanceView(config(), member)).effective).toMatchObject({ frame: 'hearth', nameStyle: 'name_xmas_frost', tag: 'tag_xmas_pick' });
  await env.DB.prepare('UPDATE community_discord_appearance SET verified_at=?').bind(Date.now() - 86400001).run();
  const lapsed = await appearanceView(config(), member);
  expect(lapsed.supporter.active).toBe(false);
  expect(lapsed.effective).toMatchObject({ frame: 'none', nameStyle: 'name_xmas_frost', tag: 'tag_xmas_pick' });
  expect(lapsed.preferences.frame).toBe('hearth');
  expect((await publicCommunityView(config(), member)).appearance).toMatchObject({ frame: 'none', nameStyle: 'name_xmas_frost', tag: 'tag_xmas_pick' });
  expect(await failure(saveAppearance(config(), member, { ...base, frame: 'hearth', nameStyle: 'glow', tag: 'tag_xmas_pick' }))).toEqual({ status: 403, code: 'community_supporter_required' });
  // The dormant sponsor frame may be kept while changing a Christmas slot.
  await saveAppearance(config(), member, { ...base, frame: 'hearth', nameStyle: 'none', tag: 'tag_xmas_pick' });
  expect(await stored()).toMatchObject({ frame: 'hearth', name_style: 'none', tag: 'tag_xmas_pick' });
  // The cosmetic metric counts Christmas items only: the hearth equip and the glow denial are not in it.
  const metrics = await opsMetrics(env.DB);
  expect(metrics).toContain('hearthroom_cosmetic_equip_total{slot="name",motion="static",outcome="success"} 1');
  expect(metrics).toContain('hearthroom_cosmetic_equip_total{slot="tag",motion="static",outcome="success"} 1');
  expect(metrics).not.toContain('hearthroom_cosmetic_equip_total{slot="frame"');
  expect(metrics).not.toContain('hearthroom_cosmetic_equip_total{slot="name",motion="static",outcome="denied"}');
});

it('public projection stays plain while publicAppearance is off', async () => {
  await own('frame_xmas_candy', 'avatar_xmas_chuchu', 'tag_xmas_pick', 'theme_xmas_red');
  await saveAppearance(config(), member, { ...base, publicAppearance: false, frame: 'frame_xmas_candy', avatar: 'avatar_xmas_chuchu', tag: 'tag_xmas_pick', theme: 'theme_xmas_red' });
  expect((await appearanceView(config(), member, true)).effective).toEqual(plain);
  expect((await publicCommunityView(config(), member)).appearance).toBeUndefined();
  expect((await appearanceView(config(), member)).effective).toMatchObject({ frame: 'frame_xmas_candy', avatar: 'avatar_xmas_chuchu', tag: 'tag_xmas_pick', theme: 'theme_xmas_red' });
});

it('a refund that removes the mirror rows drops the items from the public view and normalises the stored preference', async () => {
  await own('frame_xmas_snow', 'banner_xmas_snowtown', 'tag_xmas_pick');
  await saveAppearance(config(), member, { ...base, frame: 'frame_xmas_snow', banner: 'banner_xmas_snowtown', tag: 'tag_xmas_pick' });
  await refund('frame_xmas_snow', 'banner_xmas_snowtown');
  expect((await appearanceView(config(), member, true)).effective).toEqual({ ...plain, tag: 'tag_xmas_pick' });
  expect((await publicCommunityView(config(), member)).appearance).toEqual({ ...plain, tag: 'tag_xmas_pick' });
  // Public and badge reads never write; the player's own community read does.
  expect(await stored()).toMatchObject({ frame: 'frame_xmas_snow', banner: 'banner_xmas_snowtown' });
  const mine = (await communityView(config(), member)).appearance;
  expect(mine.preferences).toMatchObject({ frame: 'none', banner: 'none', tag: 'tag_xmas_pick' });
  expect(await stored()).toMatchObject({ frame: 'none', banner: 'none', tag: 'tag_xmas_pick' });
  // Re-buying does not silently re-equip, and an old client echoing the refunded key is refused.
  await own('frame_xmas_snow');
  expect((await appearanceView(config(), member)).effective.frame).toBe('none');
  await refund('frame_xmas_snow');
  expect(await failure(saveAppearance(config(), member, { ...base, frame: 'frame_xmas_snow', tag: 'tag_xmas_pick' }))).toEqual({ status: 403, code: 'cosmetic_not_owned' });
});

it('a save normalises a refunded item even when the client leaves the slot out', async () => {
  await own('avatar_xmas_cat', 'theme_xmas_night');
  await saveAppearance(config(), member, { ...base, avatar: 'avatar_xmas_cat', theme: 'theme_xmas_night' });
  await refund('avatar_xmas_cat');
  // Old clients send only the original four fields; new slots keep their owned values.
  await saveAppearance(config(), member, base);
  expect(await stored()).toMatchObject({ avatar: 'none', theme: 'theme_xmas_night' });
});

it('paid colours stay visible and wearable after the old cutoff until refunded', async () => {
  await own('name_xmas_frost', 'name_xmas_holly_a', 'frame_xmas_snow');
  const worn = { ...base, nameStyle: 'name_xmas_holly_a', frame: 'frame_xmas_snow' };
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const oldCutoff = Date.parse('2027-01-07T04:00:00+08:00');
    vi.setSystemTime(oldCutoff - 1);
    await saveAppearance(config(), member, worn);
    expect((await publicCommunityView(config(), member)).appearance).toMatchObject({ nameStyle: 'name_xmas_holly_a' });
    vi.setSystemTime(oldCutoff);
    expect((await publicCommunityView(config(), member)).appearance).toMatchObject({ nameStyle: 'name_xmas_holly_a' });
    expect((await appearanceView(config(), member)).effective).toMatchObject({ nameStyle: 'name_xmas_holly_a' });
    await saveAppearance(config('off'), member, { ...worn, nameStyle: 'name_xmas_frost' });
    expect((await publicCommunityView(config('off'), member)).appearance).toMatchObject({ nameStyle: 'name_xmas_frost' });
    await refund('name_xmas_holly_a', 'name_xmas_frost');
    expect((await publicCommunityView(config(), member)).appearance).toMatchObject({ nameStyle: 'none', frame: 'frame_xmas_snow' });
    expect((await appearanceView(config(), member)).effective).toMatchObject({ nameStyle: 'none', frame: 'frame_xmas_snow' });
    expect(await failure(saveAppearance(config(), member, worn))).toEqual({ status: 403, code: 'cosmetic_not_owned' });
  } finally { vi.useRealTimers(); }
});

it('switch: ownership is the only gate; off, unknown, preview and on all let owners equip and refuse non-owners', async () => {
  await own('frame_xmas_candy', 'tag_xmas_pick');
  for (const mode of ['off', 'bogus', 'preview', 'on']) {
    expect(await failure(saveAppearance(config(mode), member, { ...base, frame: 'frame_xmas_snow' }))).toEqual({ status: 403, code: 'cosmetic_not_owned' });
    await saveAppearance(config(mode), member, { ...base, frame: 'frame_xmas_candy', tag: 'tag_xmas_pick' });
    expect((await appearanceView(config(mode), member)).effective).toMatchObject({ frame: 'frame_xmas_candy', tag: 'tag_xmas_pick' });
    expect((await publicCommunityView(config(mode), member)).appearance).toMatchObject({ frame: 'frame_xmas_candy', tag: 'tag_xmas_pick' });
    await saveAppearance(config(mode), member, { ...base, tag: 'none' });
    expect(await stored()).toMatchObject({ frame: 'none', tag: 'none' });
  }
});

it('xmasPreview rides on the own look: true only in preview mode for app admins and test accounts', async () => {
  await makeMember(22);
  identities({ player: 21, admin: 22 });
  appAdmins('admin');
  const realMe = upstream.fetchMe;
  upstream.fetchMe = async (e, token, provider) => token === 'qa' ? { accountNumId: 80001, accountClass: 'test', testState: 'active', testGeneration: 1 } : realMe(e, token, provider);
  const preview = async (who: string, mode: string) => {
    const ctx = createExecutionContext();
    const res = await app.fetch(new Request('https://c.test/v1/me/community/appearance', { headers: bearer(who) }), config(mode), ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    return (await res.json<{ xmasPreview: boolean }>()).xmasPreview;
  };
  expect(await preview('admin', 'preview')).toBe(true);
  expect(await preview('qa', 'preview')).toBe(true);
  expect(await preview('player', 'preview')).toBe(false);
  for (const mode of ['on', 'off']) for (const who of ['admin', 'qa', 'player']) expect(await preview(who, mode)).toBe(false);
});

it('Harbor preview list: in preview mode listed accounts see the festive preview, and yearPreview until the year report opens', async () => {
  await makeMember(22); await makeMember(23);
  identities({ player: 21, admin: 22, tester: 23 });
  upstream.fetchCommunityStatus = async (_env, token) => ({ admin: token === 'admin', preview: token === 'tester', featuredUsed: 0, featuredQuota: 50 });
  const look = async (who: string, mode: string) => {
    const ctx = createExecutionContext();
    const res = await app.fetch(new Request('https://c.test/v1/me/community/appearance', { headers: bearer(who) }), config(mode), ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    const body = await res.json<{ xmasPreview: boolean; yearPreview: boolean }>();
    return [body.xmasPreview, body.yearPreview];
  };
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(Date.parse(XMAS_2026.yearReport.start) - 86400_000);
    expect(await look('tester', 'preview')).toEqual([true, true]);
    expect(await look('admin', 'preview')).toEqual([true, false]);
    expect(await look('player', 'preview')).toEqual([false, false]);
    expect(await look('tester', 'on')).toEqual([false, false]);
    vi.setSystemTime(Date.parse(XMAS_2026.yearReport.start));
    expect(await look('tester', 'preview')).toEqual([true, false]);
  } finally {
    vi.useRealTimers();
  }
});

it('the owner reads their own worn look even with public appearance off; others see nothing', async () => {
  identities({ player: 21 });
  await own('frame_xmas_ruby_a', 'tag_xmas_pick');
  await saveAppearance(config(), member, { ...base, publicAppearance: false, frame: 'frame_xmas_ruby_a', tag: 'tag_xmas_pick' });
  const read = async (headers: Record<string, string>) => {
    const ctx = createExecutionContext();
    const res = await app.fetch(new Request('https://c.test/v1/me/community/appearance', { headers }), config(), ctx);
    await waitOnExecutionContext(ctx);
    return res;
  };
  const res = await read(bearer('player'));
  expect(res.status).toBe(200);
  expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  const body = await res.json<{ owned: string[] }>();
  expect(body).toMatchObject({ frame: 'frame_xmas_ruby_a', tag: 'tag_xmas_pick' });
  // The owned list rides along so the web can offer owned site themes even when XMAS2026 is off.
  expect([...body.owned].sort()).toEqual(['frame_xmas_ruby_a', 'tag_xmas_pick']);
  expect((await publicCommunityView(config(), member)).appearance).toBeUndefined();
  expect((await read({})).status).toBe(401);
});
