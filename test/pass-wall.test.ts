import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { appAdmins, bearer, identities, makeMember, resetDb, restoreUpstream } from './helpers';
import { snapshotCache } from '../src/snapshot-cache';
import { XMAS_2026 } from '../shared/xmas-2026';

/**
 * 聖誕之星牆與最近解鎖：只讀、10 分鐘快取、只列公開外觀的一般帳號，對外只有公開 handle。
 * 開關關著 404；預覽模式只有管理員與內部帳號看得到。
 */
const settings = env as unknown as { XMAS2026?: string };
const saved = settings.XMAS2026;
let generation = 0;

beforeEach(async () => {
  await resetDb();
  snapshotCache.namespace = `pass-wall-${++generation}-${Date.now()}`;
  for (const n of [11, 12, 13, 14, 15]) await makeMember(n);
  identities({ player: 11, admin: 12 });
  appAdmins('admin');
  settings.XMAS2026 = 'on';
});
afterEach(() => { restoreUpstream(); settings.XMAS2026 = saved; });

/** 開賣（12/20 04:00 台北）之後第 ms 毫秒；開賣前的是內測發給管理員的道具 */
const SALE = Date.parse(XMAS_2026.sale.start);
const wall = (token = 'player') => SELF.fetch('https://c.test/v1/community/pass/wall', { headers: bearer(token) });
const grant = (n: number, key: string, at: number) => env.DB.prepare('INSERT INTO community_cosmetic_grants(member_id,item_key,granted_at) VALUES(?,?,?)').bind(`member-${n}`, key, SALE + at).run();
const publicLook = (n: number, on: boolean) => env.DB.prepare('INSERT INTO community_appearance_preferences(member_id,public_enabled) VALUES(?,?) ON CONFLICT(member_id) DO UPDATE SET public_enabled=excluded.public_enabled').bind(`member-${n}`, on ? 1 : 0).run();
const handle = async (n: number) => (await env.DB.prepare('SELECT handle FROM members WHERE id=?').bind(`member-${n}`).first<string>('handle'))!;

it('switch off and preview without access: 404', async () => {
  settings.XMAS2026 = undefined;
  expect((await wall()).status).toBe(404);
  settings.XMAS2026 = 'preview';
  expect((await wall('player')).status).toBe(404);
  expect((await wall('admin')).status).toBe(200);
});

it('lists max-level premium players and recent unlocks, public normal members only, by handle', async () => {
  await env.DB.prepare("UPDATE members SET display_name='Star One' WHERE id='member-11'").run();
  await env.DB.prepare("UPDATE members SET account_class='test' WHERE id='member-15'").run();
  for (const n of [11, 12, 14, 15]) await publicLook(n, true);
  await publicLook(13, false);
  await grant(11, 'banner_xmas_goldsatin_a', 1000);
  await grant(12, 'banner_xmas_goldsatin_a', 2000);
  await grant(13, 'banner_xmas_goldsatin_a', 500); // 外觀不公開
  await grant(15, 'banner_xmas_goldsatin_a', 400); // 內部帳號
  await grant(14, 'frame_xmas_snow', 3000);
  await grant(11, 'theme_xmas_red', 900);
  const res = await wall();
  expect(res.status).toBe(200);
  const body = await res.json<{ stars: { handle: string; name: string | null }[]; recent: { handle: string; item: string; at: number }[] }>();
  expect(body.stars).toEqual([{ handle: await handle(11), name: 'Star One' }, { handle: await handle(12), name: null }]);
  expect(body.recent.map(r => [r.handle, r.item, r.at])).toEqual([
    [await handle(14), 'frame_xmas_snow', SALE + 3000], [await handle(12), 'banner_xmas_goldsatin_a', SALE + 2000],
    [await handle(11), 'banner_xmas_goldsatin_a', SALE + 1000], [await handle(11), 'theme_xmas_red', SALE + 900],
  ]);
  expect(JSON.stringify(body)).not.toContain('member-');
  expect(body).toMatchObject({ more: false });
});

it('leaves out items handed out before the sale (admins\' internal test grants)', async () => {
  for (const n of [11, 12]) await publicLook(n, true);
  await grant(12, 'banner_xmas_goldsatin_a', -7 * 86_400_000);
  await grant(12, 'name_xmas_frost', -1);
  await grant(11, 'banner_xmas_goldsatin_a', 0);
  const body = await (await wall()).json<{ stars: { handle: string }[]; recent: { handle: string }[] }>();
  expect(body.stars.map(s => s.handle)).toEqual([await handle(11)]);
  expect(body.recent.map(r => r.handle)).toEqual([await handle(11)]);
});

it('caps the wall at 60 and says so', async () => {
  for (let n = 100; n < 161; n++) { await makeMember(n); await publicLook(n, true); await grant(n, 'banner_xmas_goldsatin_a', n); }
  const body = await (await wall()).json<{ stars: { handle: string }[]; more: boolean }>();
  expect(body.stars).toHaveLength(60);
  expect(body.stars[0].handle).toBe(await handle(100));
  expect(body.more).toBe(true);
});

it('serves the cached aggregate for 10 minutes', async () => {
  await publicLook(11, true);
  await grant(11, 'banner_xmas_goldsatin_a', 1000);
  const first = await (await wall()).json<{ stars: unknown[] }>();
  await publicLook(12, true);
  await grant(12, 'banner_xmas_goldsatin_a', 2000);
  const second = await (await wall()).json<{ stars: unknown[] }>();
  expect(second).toEqual(first);
  expect(first.stars).toHaveLength(1);
});
