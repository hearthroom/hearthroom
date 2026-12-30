import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appAdmins, bearer, identities, makeMember, resetDb, restoreUpstream } from './helpers';
import { opsMetrics } from '../src/ops-metrics';
import { saveAppearance, appearanceView } from '../src/community/appearance';
import { publicCommunityView } from '../src/community/service';
import { upstream } from '../src/upstream';
import { COSMETICS } from '../shared/cosmetics';
import { XMAS_2026 } from '../shared/xmas-2026';
import type { Env } from '../src/types';

const settings = env as unknown as { XMAS2026?: string; COMMUNITY_ENABLED?: string };
const saved = settings.XMAS2026, savedCommunity = settings.COMMUNITY_ENABLED;
type Harbor = { key?: string; tier: 'free' | 'basic' | 'plus'; level: number; items: { key: string; grantedAt: string }[]; down: '' | 'settle' | 'items' | 'all'; deny: string[]; drop?: string };
let harbor: Harbor & { chatCatchUp?: { turnsPerStar: number; bonusStars: number; turnsToNext: number }; starsEndAt?: string };
let calls: { method: string; path: string; token: string | null }[];
let member: string;

beforeEach(async () => {
  await resetDb();
  member = await makeMember(11); await makeMember(12);
  identities({ player: 11, admin: 12, foreign: 11 });
  appAdmins('admin');
  settings.XMAS2026 = 'on';
  harbor = { tier: 'free', level: 0, items: [], down: '', deny: ['foreign'] };
  calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input, init), path = new URL(req.url).pathname, token = req.headers.get('Authorization');
    calls.push({ method: req.method, path, token });
    if (harbor.deny.some(t => token === `Bearer ${t}`)) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (harbor.down === 'all') throw new TypeError('network down');
    const offer = { usdMicro: 5_000_000, credits: 15000, buyable: true, blockedReason: null };
    const pass: Record<string, unknown> = { key: harbor.key ?? XMAS_2026.pass, tier: harbor.tier, level: harbor.level, stars: 3, saleOpen: true, thresholds: [2, 4, 6, 9, 12, 16, 20, 24, 28, 32], rows: { free: [], basic: [], plus: [] }, offers: { basic: offer, plus: offer, upgrade: offer } };
    if (harbor.starsEndAt) pass.starsEndAt = harbor.starsEndAt;
    if (harbor.chatCatchUp) pass.chatCatchUp = harbor.chatCatchUp;
    if (harbor.drop) delete pass[harbor.drop];
    if (path === '/open/v1/me/pass/settle' && req.method === 'POST') return harbor.down === 'settle' ? new Response('', { status: 503 }) : Response.json({ pass, granted: [] });
    if (path === '/open/v1/me/pass' && req.method === 'GET') return Response.json({ pass });
    if (path === '/open/v1/me/rewards/items') return harbor.down === 'items' ? new Response('', { status: 500 }) : Response.json({ items: harbor.items });
    throw new Error('Unexpected fixture request ' + path);
  });
});
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); settings.XMAS2026 = saved; settings.COMMUNITY_ENABLED = savedCommunity; });

const sync = (token = 'player') => SELF.fetch('https://c.test/v1/me/pass/sync', { method: 'POST', headers: bearer(token) });
const read = (token = 'player') => SELF.fetch('https://c.test/v1/me/pass', { headers: bearer(token) });
const item = (key: string) => ({ key, grantedAt: '2026-12-21T00:00:00Z' });
const mirror = async () => (await env.DB.prepare('SELECT item_key FROM community_cosmetic_grants WHERE member_id=? ORDER BY item_key').bind(member).all<{ item_key: string }>()).results.map(r => r.item_key);
const badges = async () => (await env.DB.prepare("SELECT badge FROM community_awards WHERE member_id=? AND revoked_at IS NULL AND badge LIKE 'event_xmas_2026_%' ORDER BY badge").bind(member).all<{ badge: string }>()).results.map(r => r.badge);
const publicFlag = async () => (await env.DB.prepare('SELECT public_enabled FROM community_appearance_preferences WHERE member_id=?').bind(member).first<number>('public_enabled')) ?? 0;

it('passes optional chat progress through on both read and settle without adding it twice', async () => {
  expect((await (await read()).json<{ pass: object }>()).pass).not.toHaveProperty('chatCatchUp');
  harbor.level = 1;
  harbor.chatCatchUp = { turnsPerStar: 10, bonusStars: 1, turnsToNext: 3 };
  harbor.starsEndAt = "2026-12-31T20:00:00Z";
  for (const request of [read, sync]) {
    const res = await request();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ pass: { stars: 3, level: 1, tier: 'free', chatCatchUp: harbor.chatCatchUp, starsEndAt: harbor.starsEndAt } });
  }
});

it('catalog holds every plan key once, with the appearance-design row and level for pass items', () => {
  const keys = COSMETICS.map(c => c.key);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys.filter(k => k.includes('_xmas_')).sort()).toEqual([
    'theme_xmas_red', 'theme_xmas_night', 'theme_xmas_warm', 'theme_xmas_red_a', 'theme_xmas_night_a', 'theme_xmas_warm_a',
    'frame_xmas_candy', 'frame_xmas_snow', 'frame_xmas_holly', 'frame_xmas_snow_a', 'frame_xmas_ruby_a', 'frame_xmas_crystal_a',
    'avatar_xmas_chuchu', 'avatar_xmas_cat', 'avatar_xmas_suki', 'avatar_xmas_cat_a', 'avatar_xmas_suki_a',
    'banner_xmas_snowtown', 'banner_xmas_snowtown_a', 'banner_xmas_goldsatin_a',
    'name_xmas_frost', 'name_xmas_holly_a', 'tag_xmas_pick', 'pet_xmas_suki',
  ].sort());
  const by = Object.fromEntries(COSMETICS.map(c => [c.key, c]));
  expect(by.theme_xmas_red.source).toEqual({ kind: 'pass', row: 'free', level: 1 });
  expect(by.frame_xmas_candy.source).toEqual({ kind: 'pass', row: 'free', level: 10 });
  expect(by.frame_xmas_ruby_a.source).toEqual({ kind: 'pass', row: 'plus', level: 8 });
  expect(by.avatar_xmas_suki.source).toEqual({ kind: 'pass', row: 'basic', level: 9 });
  // 聖誕桌寵：標準排 Lv2（高級含標準排，一樣拿得到）
  expect(by.pet_xmas_suki).toMatchObject({ slot: 'pet', source: { kind: 'pass', row: 'basic', level: 2 }, asset: '/cosmetics/xmas2026/pet_xmas_suki.webp' });
  // Paid name colours are permanent tier gifts, independent of level.
  expect(by.name_xmas_frost.source).toEqual({ kind: 'pass', row: 'basic' });
  expect(by.name_xmas_holly_a.source).toEqual({ kind: 'pass', row: 'plus' });
  expect(by.name_xmas_frost.until).toBeUndefined();
  expect(by.name_xmas_holly_a.until).toBeUndefined();
  expect(by.frame_xmas_crystal_a.source).toEqual({ kind: 'rank' });
  expect(by.tag_xmas_pick.source).toEqual({ kind: 'rank' });
  // Name colours never move; Holly keeps its _a key from when it did
  for (const c of COSMETICS) expect(c.motion === 'animated').toBe(c.key.endsWith('_a') && c.slot !== 'name');
  expect(COSMETICS.filter(c => c.series === 'sponsor').map(c => c.key).sort()).toEqual(['aurora', 'ember', 'glow', 'hearth']);
});

it('switch off: pass routes are 404 without contacting Harbor and config reports off', async () => {
  settings.XMAS2026 = undefined;
  expect((await sync()).status).toBe(404);
  expect((await read()).status).toBe(404);
  expect(calls).toEqual([]);
  expect(await (await SELF.fetch('https://c.test/v1/community/config')).json()).toMatchObject({ xmas2026: 'off' });
  settings.XMAS2026 = 'bogus';
  expect((await read()).status).toBe(404);
});

it('switch preview: only app admins reach the pass routes', async () => {
  settings.XMAS2026 = 'preview';
  expect(await (await SELF.fetch('https://c.test/v1/community/config')).json()).toMatchObject({ xmas2026: 'preview' });
  expect((await sync('player')).status).toBe(404);
  expect(calls.filter(c => c.path.startsWith('/open/v1/me/pass'))).toEqual([]);
  expect((await sync('admin')).status).toBe(200);
  expect((await read('admin')).status).toBe(200);
  // Internal QA accounts also see the preview.
  const realMe = upstream.fetchMe;
  upstream.fetchMe = async (e, token, provider) => token === 'qa' ? { accountNumId: 80001, accountClass: 'test', testState: 'active', testGeneration: 1 } : realMe(e, token, provider);
  expect((await sync('qa')).status).toBe(200);
  expect((await read('qa')).status).toBe(200);
});

it('switch on: mirrors pass items with the player token, ignores unknown and rank keys, and is idempotent', async () => {
  expect(await (await SELF.fetch('https://c.test/v1/community/config')).json()).toMatchObject({ xmas2026: 'on' });
  harbor = { ...harbor, tier: 'basic', level: 5, items: [item('theme_xmas_red'), item('theme_xmas_night'), item('avatar_xmas_cat'), item('unknown_key'), item('frame_xmas_crystal_a'), item('gold_frame')] };
  const res = await sync();
  expect(res.status).toBe(200);
  expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  const body = await res.json<{ pass: { tier: string }; owned: string[]; unavailable?: boolean }>();
  expect(body.pass.tier).toBe('basic');
  expect(body.unavailable).toBeUndefined();
  expect(body.owned.sort()).toEqual(['avatar_xmas_cat', 'name_xmas_frost', 'theme_xmas_night', 'theme_xmas_red']);
  expect(calls.map(c => `${c.method} ${c.path} ${c.token}`)).toEqual(['POST /open/v1/me/pass/settle Bearer player', 'GET /open/v1/me/rewards/items Bearer player']);
  expect(await mirror()).toEqual(['avatar_xmas_cat', 'name_xmas_frost', 'theme_xmas_night', 'theme_xmas_red']);
  expect(await badges()).toEqual([]);
  const revision = await env.DB.prepare('SELECT public_cache_revision FROM members WHERE id=?').bind(member).first<string>('public_cache_revision');
  expect((await sync()).status).toBe(200);
  expect(await mirror()).toEqual(['avatar_xmas_cat', 'name_xmas_frost', 'theme_xmas_night', 'theme_xmas_red']);
  expect(await badges()).toEqual([]);
  expect(await env.DB.prepare('SELECT public_cache_revision FROM members WHERE id=?').bind(member).first<string>('public_cache_revision')).toBe(revision);
  expect(await opsMetrics(env.DB)).toContain('hearthroom_campaign_operations_total{operation="pass_sync",outcome="success"} 2');
});

it('plus Lv10 wears only the epic form and both name colours; a refund falls back to the free form and keeps ranking cosmetics', async () => {
  await env.DB.prepare("INSERT INTO member_cosmetics(member_id,item_key,source,granted_at) VALUES(?,'frame_xmas_crystal_a','xmas_pick',1)").bind(member).run();
  harbor = { ...harbor, tier: 'plus', level: 10, items: [item('theme_xmas_red'), item('theme_xmas_red_a'), item('banner_xmas_goldsatin_a')] };
  await sync();
  expect(await badges()).toEqual(['event_xmas_2026_t3']);
  expect((await mirror()).filter(k => k.startsWith('name_'))).toEqual(['name_xmas_frost', 'name_xmas_holly_a']);
  harbor = { ...harbor, tier: 'free', items: [item('theme_xmas_red')] };
  const body = await (await sync()).json<{ owned: string[] }>();
  expect(await mirror()).toEqual(['theme_xmas_red']);
  expect(await badges()).toEqual(['event_xmas_2026_t1']);
  expect(body.owned.sort()).toEqual(['frame_xmas_crystal_a', 'theme_xmas_red']);
  // An admin-granted copy of a pass badge (different source) is not revoked by sync.
  await env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES(?,'event_xmas_2026_t3','event',1) ON CONFLICT(member_id,badge) DO UPDATE SET source='event',revoked_at=NULL").bind(member).run();
  await sync();
  expect(await badges()).toEqual(['event_xmas_2026_t1', 'event_xmas_2026_t3']);
});

it('the first pass cosmetic turns public appearance on once; a later opt-out sticks', async () => {
  harbor = { ...harbor, level: 1 };
  await sync();
  expect(await publicFlag()).toBe(0);
  harbor = { ...harbor, items: [item('theme_xmas_red')] };
  await sync();
  expect(await publicFlag()).toBe(1);
  await saveAppearance(env as Env, member, { avatarSource: 'site', nameStyle: 'none', frame: 'none', publicAppearance: false });
  harbor = { ...harbor, level: 3, items: [item('theme_xmas_red'), item('avatar_xmas_chuchu')] };
  await sync();
  expect(await publicFlag()).toBe(0);
});

it('a player who saved appearance with public off before the first pass cosmetic stays private', async () => {
  await saveAppearance(env as Env, member, { avatarSource: 'site', nameStyle: 'none', frame: 'none', publicAppearance: false });
  harbor = { ...harbor, level: 1, items: [item('theme_xmas_red')] };
  await sync();
  expect(await publicFlag()).toBe(0);
  expect(await env.DB.prepare('SELECT pass_public_applied FROM community_appearance_preferences WHERE member_id=?').bind(member).first('pass_public_applied')).toBe(0);
  // A saved public choice is kept as is too.
  await saveAppearance(env as Env, member, { avatarSource: 'site', nameStyle: 'none', frame: 'none', publicAppearance: true });
  harbor = { ...harbor, level: 3, items: [item('theme_xmas_red'), item('avatar_xmas_chuchu')] };
  await sync();
  expect(await publicFlag()).toBe(1);
});

it('one achievement, three forms: each pass reaches its own at Lv10, an upgrade swaps it, nothing before that', async () => {
  for (const [tier, level, held] of [['free', 9, []], ['free', 10, ['event_xmas_2026_t1']], ['basic', 10, ['event_xmas_2026_t2']], ['plus', 10, ['event_xmas_2026_t3']]] as const) {
    harbor = { ...harbor, tier, level };
    await sync();
    expect(await badges()).toEqual(held);
  }
});

it('existing and newly synced Lv0 colours remain owned past the old cutoff', async () => {
  harbor = { ...harbor, tier: 'basic', level: 0 };
  const owned = async () => (await (await sync()).json<{ owned: string[] }>()).owned;
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(Date.parse(XMAS_2026.sale.start));
    expect(await owned()).toEqual(['name_xmas_frost']);
    vi.setSystemTime(Date.parse('2027-01-07T04:00:00+08:00'));
    expect((await (await read()).json<{ owned: string[] }>()).owned).toEqual(['name_xmas_frost']);
    expect(await owned()).toEqual(['name_xmas_frost']);
    vi.setSystemTime(Date.parse('2028-01-01T04:00:00+08:00'));
    // A pre-fix sync after the cutoff may already have removed the old mirror entry.
    await env.DB.prepare("DELETE FROM community_cosmetic_grants WHERE member_id=? AND item_key='name_xmas_frost'").bind(member).run();
    expect(await owned()).toEqual(['name_xmas_frost']);
    harbor.tier = 'plus';
    expect(await owned()).toEqual(['name_xmas_frost', 'name_xmas_holly_a']);
    expect(await mirror()).toEqual(['name_xmas_frost', 'name_xmas_holly_a']);
  } finally { vi.useRealTimers(); }
});

it('refunds remove tier gifts even when an old level table still lists the colours', async () => {
  harbor = { ...harbor, tier: 'plus', level: 7, items: [item('name_xmas_frost'), item('name_xmas_holly_a'), item('theme_xmas_red')] };
  await sync();
  expect(await mirror()).toEqual(['name_xmas_frost', 'name_xmas_holly_a', 'theme_xmas_red']);
  harbor.tier = 'basic';
  await sync();
  expect(await mirror()).toEqual(['name_xmas_frost', 'theme_xmas_red']);
  harbor.tier = 'free';
  await sync();
  expect(await mirror()).toEqual(['theme_xmas_red']);
});

it('another pass cannot grant or remove Christmas gifts', async () => {
  harbor.tier = 'basic';
  await sync();
  harbor.key = 'other-season';
  for (const tier of ['free', 'plus'] as const) {
    harbor.tier = tier;
    expect(await (await sync()).json()).toMatchObject({ unavailable: true, owned: ['name_xmas_frost'] });
    expect(await mirror()).toEqual(['name_xmas_frost']);
  }
});

it('0209 folds the five preview badges into three forms and clears retired names and tags', async () => {
  const run = async (name: string) => { for (const sql of env.TEST_MIGRATIONS.find(m => m.name.includes(name))!.queries) await env.DB.prepare(sql).run(); };
  await run('_xmas2026_badges');
  for (const b of ['t4', 't5']) await env.DB.prepare("INSERT OR IGNORE INTO community_badge_definitions(key,icon,category,titles,descriptions,created_at) VALUES(?,'xmas-4','event','{}','{}',0)").bind('event_xmas_2026_' + b).run();
  for (const b of ['t1', 't5']) await env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES(?,?,'xmas2026_pass',1)").bind(member, 'event_xmas_2026_' + b).run();
  for (const k of ['name_xmas_holly', 'tag_xmas_star', 'name_xmas_frost']) await env.DB.prepare('INSERT INTO community_cosmetic_grants(member_id,item_key,granted_at) VALUES(?,?,1)').bind(member, k).run();
  await env.DB.prepare("INSERT INTO community_appearance_preferences(member_id,avatar_source,name_style,frame,tag,public_enabled) VALUES (?,'site','name_xmas_holly','none','tag_xmas_star',1)").bind(member).run();
  await run('_xmas2026_badge_forms');
  expect(await badges()).toEqual([]);
  expect(await mirror()).toEqual(['name_xmas_frost']);
  expect(await env.DB.prepare('SELECT name_style,tag FROM community_appearance_preferences WHERE member_id=?').bind(member).first()).toEqual({ name_style: 'none', tag: 'none' });
  const defs = (await env.DB.prepare("SELECT key,icon,titles FROM community_badge_definitions WHERE key LIKE 'event_xmas_2026_t%' ORDER BY key").all<{ key: string; icon: string; titles: string }>()).results;
  expect(defs.map(d => [d.key.slice(-2), d.icon, JSON.parse(d.titles)['zh-Hans']])).toEqual([['t1', 'xmas-2', '2026 圣诞季'], ['t2', 'xmas-3', '2026 圣诞季'], ['t3', 'xmas-5', '2026 圣诞季']]);
});

it.each(['all', 'settle', 'items'] as const)('Harbor %s failure returns the mirror as unavailable and changes nothing', async down => {
  harbor = { ...harbor, tier: 'basic', level: 1, items: [item('theme_xmas_red'), item('theme_xmas_night')] };
  await sync();
  harbor = { ...harbor, tier: 'free', items: [], down };
  const res = await sync();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ pass: null, owned: ['name_xmas_frost', 'theme_xmas_night', 'theme_xmas_red'], unavailable: true });
  expect(await mirror()).toEqual(['name_xmas_frost', 'theme_xmas_night', 'theme_xmas_red']);
  expect(await badges()).toEqual([]);
  expect(await opsMetrics(env.DB)).toContain('hearthroom_campaign_operations_total{operation="pass_sync",outcome="unavailable"} 1');
});

it.each(['key', 'offers', 'thresholds', 'rows'])('a pass without %s reads as unavailable, not a blank page', async drop => {
  harbor = { ...harbor, drop };
  expect(await (await read()).json()).toEqual({ pass: null, owned: [], unavailable: true });
  expect(await (await sync()).json()).toEqual({ pass: null, owned: [], unavailable: true });
});

it('GET reads the pass and owned set without writing; unavailable falls back to the mirror', async () => {
  harbor = { ...harbor, tier: 'basic', level: 2, items: [item('avatar_xmas_cat')] };
  const first = await (await read()).json<{ pass: { level: number }; owned: string[] }>();
  expect(first).toMatchObject({ pass: { level: 2 }, owned: [] });
  expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['GET /open/v1/me/pass']);
  await sync();
  harbor.down = 'all';
  expect(await (await read()).json()).toEqual({ pass: null, owned: ['avatar_xmas_cat', 'name_xmas_frost'], unavailable: true });
});

it('a token Harbor refuses is 403 and leaves the mirror alone', async () => {
  harbor = { ...harbor, items: [item('theme_xmas_red')] };
  await sync();
  const res = await sync('foreign');
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: 'pass_denied' });
  expect((await read('foreign')).status).toBe(403);
  expect(await mirror()).toEqual(['theme_xmas_red']);
  expect(await opsMetrics(env.DB)).toContain('hearthroom_campaign_operations_total{operation="pass_sync",outcome="denied"} 1');
});

it('a row forced public by the old pass sync never publishes Discord avatars or decorations; only the player\'s own public save does', async () => {
  settings.COMMUNITY_ENABLED = 'true';
  const now = Date.now();
  await env.DB.prepare("INSERT INTO community_subjects(discord_id) VALUES ('123456789012345678')").run();
  await env.DB.prepare("INSERT INTO discord_links VALUES (?,'123456789012345678','name','v1','active',1)").bind(member).run();
  await env.DB.prepare("INSERT INTO community_discord_appearance VALUES (?,'v1','sync',?,?,1,?)").bind(member, now, now, JSON.stringify({ discordAvatar: '/v1/community/media/a', discordDecoration: '/v1/community/media/d' })).run();
  // A row the old pass sync forced public over a saved private choice (public on, Discord consent never given).
  await env.DB.prepare("INSERT INTO community_appearance_preferences(member_id,avatar_source,name_style,frame,public_enabled,pass_public_applied) VALUES (?,'discord','glow','discord',1,1)").bind(member).run();
  harbor = { ...harbor, level: 1, items: [item('theme_xmas_red')] };
  await sync();
  expect(await publicFlag()).toBe(1);
  const pub = (await appearanceView(env as Env, member, true)).effective;
  expect(pub).toMatchObject({ avatarUrl: null, decorationUrl: null, nameStyle: 'glow' });
  expect(pub.frame).not.toBe('discord');
  expect(JSON.stringify(await publicCommunityView(env as Env, member))).not.toContain('/v1/community/media/');
  // The player's own view is unchanged.
  expect((await appearanceView(env as Env, member)).effective).toMatchObject({ avatarUrl: '/v1/community/media/a', decorationUrl: '/v1/community/media/d' });
  // Consent is the player's own act on the public switch: turning it off and on again publishes the Discord media.
  await saveAppearance(env as Env, member, { avatarSource: 'discord', nameStyle: 'glow', frame: 'discord', publicAppearance: false });
  await saveAppearance(env as Env, member, { avatarSource: 'discord', nameStyle: 'glow', frame: 'discord', publicAppearance: true });
  expect((await appearanceView(env as Env, member, true)).effective).toMatchObject({ avatarUrl: '/v1/community/media/a', decorationUrl: '/v1/community/media/d', frame: 'discord' });
});

it('a wardrobe pick on a row forced public by the old pass sync keeps Discord media private; flipping the switch or newly choosing Discord while public consents', async () => {
  settings.COMMUNITY_ENABLED = 'true';
  const now = Date.now();
  await env.DB.prepare("INSERT INTO community_subjects(discord_id) VALUES ('123456789012345678')").run();
  await env.DB.prepare("INSERT INTO discord_links VALUES (?,'123456789012345678','name','v1','active',1)").bind(member).run();
  await env.DB.prepare("INSERT INTO community_discord_appearance VALUES (?,'v1','sync',?,?,1,?)").bind(member, now, now, JSON.stringify({ discordAvatar: '/v1/community/media/a', discordDecoration: '/v1/community/media/d' })).run();
  // A row the old pass sync forced public over a saved private choice (public on, Discord consent never given).
  await env.DB.prepare("INSERT INTO community_appearance_preferences(member_id,avatar_source,name_style,frame,public_enabled,pass_public_applied) VALUES (?,'discord','none','discord',1,1)").bind(member).run();
  harbor = { ...harbor, level: 10, items: [item('theme_xmas_red'), item('frame_xmas_candy')] };
  await sync();
  expect(await publicFlag()).toBe(1);
  const consent = () => env.DB.prepare('SELECT public_discord FROM community_appearance_preferences WHERE member_id=?').bind(member).first<number>('public_discord');
  const wardrobe = { avatarSource: 'discord', nameStyle: 'none', frame: 'discord', avatar: 'none', banner: 'none', tag: 'none', theme: 'none', publicAppearance: true };
  // The wardrobe sends the whole set with every pick; a Christmas frame is not consent to show the Discord avatar.
  await saveAppearance(env as Env, member, { ...wardrobe, frame: 'frame_xmas_candy' });
  expect(await consent()).toBe(0);
  expect((await appearanceView(env as Env, member, true)).effective).toMatchObject({ avatarUrl: null, decorationUrl: null, frame: 'frame_xmas_candy' });
  expect(JSON.stringify(await publicCommunityView(env as Env, member))).not.toContain('/v1/community/media/');
  // Off then on again: consent follows the switch.
  await saveAppearance(env as Env, member, { ...wardrobe, frame: 'frame_xmas_candy', publicAppearance: false });
  expect(await consent()).toBe(0);
  await saveAppearance(env as Env, member, { ...wardrobe, frame: 'frame_xmas_candy', publicAppearance: true });
  expect(await consent()).toBe(1);
  expect((await appearanceView(env as Env, member, true)).effective).toMatchObject({ avatarUrl: '/v1/community/media/a' });
  // Newly choosing the Discord avatar while public is consent too.
  await env.DB.prepare("UPDATE community_appearance_preferences SET avatar_source='site',public_discord=0 WHERE member_id=?").bind(member).run();
  await saveAppearance(env as Env, member, { ...wardrobe, frame: 'frame_xmas_candy', avatarSource: 'discord' });
  expect(await consent()).toBe(1);
  expect((await appearanceView(env as Env, member, true)).effective).toMatchObject({ avatarUrl: '/v1/community/media/a', frame: 'frame_xmas_candy' });
});

it('counts unexpected sync failures as errors', async () => {
  harbor = { ...harbor, items: [item('theme_xmas_red')] };
  await env.DB.prepare('DROP TRIGGER snapshot_community_cosmetic_grants_insert').run();
  await env.DB.prepare("CREATE TRIGGER snapshot_community_cosmetic_grants_insert AFTER INSERT ON community_cosmetic_grants BEGIN SELECT RAISE(ABORT,'boom'); END").run();
  try {
    expect((await sync()).status).toBe(503);
    expect(await mirror()).toEqual([]);
    expect(await opsMetrics(env.DB)).toContain('hearthroom_campaign_operations_total{operation="pass_sync",outcome="error"} 1');
  } finally {
    await env.DB.prepare('DROP TRIGGER snapshot_community_cosmetic_grants_insert').run();
    await env.DB.prepare('CREATE TRIGGER snapshot_community_cosmetic_grants_insert AFTER INSERT ON community_cosmetic_grants BEGIN UPDATE members SET public_cache_revision=lower(hex(randomblob(16))) WHERE id=NEW.member_id; END').run();
  }
});

// 0189 的 Discord 同意回填會寫到每個公開外觀的人；停用帳號（legacy_account_fence）的寫入觸發會 ABORT，整支 migration 就失敗。
it('0190 consent backfill skips the fenced legacy account so the migration applies on production data', async () => {
  await env.DB.prepare("INSERT INTO community_appearance_preferences(member_id,avatar_source,name_style,frame,public_enabled) VALUES (?,'site','none','none',1)").bind(member).run();
  await env.DB.prepare("INSERT INTO members(id,handle,created_at) VALUES('legacy','cccccccc',1)").run();
  await env.DB.prepare("INSERT INTO community_appearance_preferences(member_id,avatar_source,name_style,frame,public_enabled) VALUES ('legacy','site','none','none',1)").run();
  await env.DB.prepare("INSERT INTO legacy_account_fence(public_no,member_id,handle,request_id,created_at) VALUES(279,'legacy','cccccccc','fixture-fence',1)").run();
  const backfill = env.TEST_MIGRATIONS.find(m => m.name.includes('_cosmetics_owned'))!.queries.filter(q => /^\s*(--[^\n]*\n\s*)*UPDATE community_appearance_preferences/.test(q));
  expect(backfill).toHaveLength(1);
  await env.DB.prepare(backfill[0]).run();
  const rows = (await env.DB.prepare('SELECT member_id,public_discord FROM community_appearance_preferences ORDER BY member_id').all<{ member_id: string; public_discord: number }>()).results;
  expect(rows).toEqual([{ member_id: 'legacy', public_discord: 0 }, { member_id: member, public_discord: 1 }].sort((x, y) => x.member_id.localeCompare(y.member_id)));
});
