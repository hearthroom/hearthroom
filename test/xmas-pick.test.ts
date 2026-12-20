import { env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appAdmins, identities, makeMember, resetDb, restoreUpstream } from './helpers';
import { rankMaintenance, rankPaymentMaintenance, rankTransport } from '../src/rank-maintenance';
import { RANK_DURATION } from '../src/rank-settlement';
import { cardRewardTransport } from '../src/card-reward-service';
import { snapshotCache } from '../src/snapshot-cache';
import { XMAS_2026 } from '../shared/xmas-2026';
import { PICK_SETTLE_PAUSED } from '../src/xmas-pick';
import type { Env } from '../src/types';

/**
 * 聖誕精選：活動窗內首次發布的卡比發布起 7 天熱度，1/8 結算一次；前 10 名的積分走榜單獎池，
 * 另得徽章與兩件裝扮。限制級照常排名與發獎。XMAS2026 不是 on 就不結算。
 */
const PICK = XMAS_2026.pick;
const START = Date.parse(PICK.publish.start), END = Date.parse(PICK.publish.end), SETTLE = Date.parse(PICK.settle);
const on = { ...env, XMAS2026: 'on' } as Env;
const settings = env as unknown as { XMAS2026?: string };
const saved = settings.XMAS2026;
const real = { ...rankTransport }, token = cardRewardTransport.token;
let generation = 0;
/** roleId → heat for any window asked; every answer is complete. */
const heats = new Map<string, number>();

beforeEach(async () => {
  await resetDb();
  heats.clear();
  snapshotCache.namespace = `xmas-pick-${++generation}-${Date.now()}`;
  for (const n of [11, 12, 13]) await makeMember(n);
  identities({ player: 11, admin: 12 });
  appAdmins('admin');
  rankTransport.heats = async (_env, windows) => windows.map(w => ({ ...w, heat: heats.get(w.roleId) ?? 0, complete: true }));
  cardRewardTransport.token = async () => 'service-only';
});
afterEach(() => { vi.useRealTimers(); Object.assign(rankTransport, real); cardRewardTransport.token = token; settings.XMAS2026 = saved; restoreUpstream(); });

async function card(id: number, publishedAt: number, heat: number, opts: { author?: number; rating?: string; ordinary?: boolean } = {}) {
  const role = `pick-${id}`;
  heats.set(role, heat);
  if (!opts.ordinary) await env.DB.prepare("INSERT INTO card_event_entries(event_id,provider,source_role_id,member_id,state,group_no,entered_at,updated_at) VALUES ('xmas-2026','arkolink',?,?,'entered',1,1,1)").bind(role, 'member-'+(opts.author ?? 11)).run();
  await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,rating,heat,talk_num) VALUES(?,?,?,?,'{}',?,1,'approved','arkolink',?,?,0)")
    .bind(id, role, opts.author ?? 11, JSON.stringify({ zh: `卡${id}` }), publishedAt, opts.rating ?? 'G', heat).run();
  await env.DB.prepare('INSERT INTO rank_publications(card_id,published_at,captured_at) VALUES(?,?,?)').bind(id, publishedAt, publishedAt).run();
}
/** Eleven entrants inside the window (one adult, highest), plus two just outside it with more heat. */
async function cohort() {
  await card(100001, START, 2000, { author: 12, rating: 'R' });
  for (let i = 2; i <= 11; i++) await card(100000 + i, START + i * 3600_000, 1000 - i * 10);
  await card(100020, START - 1, 5000);
  await card(100021, END, 5000);
  // 普通卡即使熱度最高，也不能進活動展示、結算或發獎。
  await card(100022, START + 1, 10000, { ordinary: true });
}
const awards = async () => (await env.DB.prepare('SELECT card_id,rank,amount,member_id,status FROM event_pick_awards ORDER BY rank').all<{ card_id: number; rank: number; amount: number; member_id: string | null; status: string }>()).results;

it('keeps the heat window inside the week board cache and settles after the last entrant finishes', () => {
  expect(PICK.heatDays * 86400_000).toBe(RANK_DURATION.week);
  expect(SETTLE).toBeGreaterThanOrEqual(END + RANK_DURATION.week);
});

it.skipIf(PICK_SETTLE_PAUSED)('settles once on the settle date: only cards first published in the window, adult cards ranked and paid', async () => {
  await cohort();
  await rankMaintenance(on, SETTLE - 1);
  expect(await awards()).toEqual([]);
  await rankMaintenance(on, SETTLE);
  const won = await awards();
  expect(won.map(a => a.card_id)).toEqual([100001, 100002, 100003, 100004, 100005, 100006, 100007, 100008, 100009, 100010]);
  expect(won.map(a => a.amount)).toEqual([50000, 25000, 25000, 10000, 10000, 10000, 10000, 10000, 10000, 10000]);
  expect(won[0].member_id).toBe('member-12');
  const badges = (await env.DB.prepare("SELECT member_id,source FROM community_awards WHERE badge='event_xmas_2026_pick' ORDER BY member_id").all()).results;
  expect(badges).toEqual([{ member_id: 'member-11', source: 'xmas_pick' }, { member_id: 'member-12', source: 'xmas_pick' }]);
  const looks = (await env.DB.prepare('SELECT member_id,item_key,source FROM member_cosmetics ORDER BY member_id,item_key').all()).results;
  expect(looks).toEqual([
    { member_id: 'member-11', item_key: 'frame_xmas_crystal_a', source: 'xmas_pick' }, { member_id: 'member-11', item_key: 'tag_xmas_pick', source: 'xmas_pick' },
    { member_id: 'member-12', item_key: 'frame_xmas_crystal_a', source: 'xmas_pick' }, { member_id: 'member-12', item_key: 'tag_xmas_pick', source: 'xmas_pick' },
  ]);

  // Rerun: nothing new, nothing paid twice.
  await rankMaintenance(on, SETTLE + 60_000);
  expect(await awards()).toEqual(won);
  expect(await env.DB.prepare('SELECT COUNT(*) n FROM event_pick_settlements').first('n')).toBe(1);
  const paid: { key: string; amount: number; accountNo: number; campaignRef: string }[] = [];
  const pools = new Set<string | undefined>();
  rankTransport.pay = async (_env, bearerToken, input, pool) => { expect(bearerToken).toBe('service-only'); if (input.key.startsWith('pick-')) { paid.push(input); pools.add(pool); } return input; };
  for (let i = 0; i < 4; i++) await rankPaymentMaintenance(on, SETTLE + i * 3600_000);
  expect(paid.map(p => p.amount).sort((a, b) => b - a)).toEqual(won.map(a => a.amount));
  expect(new Set(paid.map(p => p.key)).size).toBe(10);
  expect(paid.find(p => p.amount === 50000)).toMatchObject({ accountNo: 12, campaignRef: 'pick:xmas2026' });
  expect((await awards()).every(a => a.status === 'paid')).toBe(true);
  // The pick is the event's own spend: it comes out of the event (default) pool, never the leaderboard pool.
  expect([...pools]).toEqual(['default']);
});

it('paused: due and switched on, nothing is scored, settled or paid', async () => {
  // Regular leaderboard payouts still run while the Christmas pick is paused.
  const pay = vi.fn<typeof rankTransport.pay>(async (_env, _token, input) => input);
  rankTransport.pay = pay;
  await cohort();
  await rankMaintenance(on, SETTLE);
  await rankPaymentMaintenance(on, SETTLE + 60_000);
  expect(await env.DB.prepare('SELECT COUNT(*) n FROM event_pick_settlements').first('n')).toBe(0);
  expect(await awards()).toEqual([]);
  expect(pay.mock.calls.some(([, , input, pool]) =>
    pool === 'default' || input.key.startsWith('pick-') || input.campaignRef.startsWith('pick:'))).toBe(false);
});

it.skipIf(PICK_SETTLE_PAUSED)('does not settle while the switch is off or in preview, nor before every entrant is scored', async () => {
  await cohort();
  rankTransport.heats = async (_env, windows) => windows.map(w => ({ ...w, heat: 1, complete: w.roleId !== 'pick-100011' }));
  await rankMaintenance(on, SETTLE);
  expect(await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='rank_settlement' AND operation='pick' AND outcome='pending'").first('value')).toBe(1);
  rankTransport.heats = async (_env, windows) => windows.map(w => ({ ...w, heat: 1, complete: true }));
  const held = () => env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='rank_settlement' AND operation='pick' AND outcome='held'").first('value');
  await rankMaintenance({ ...env, XMAS2026: 'off' } as Env, SETTLE - 1);
  expect(await held()).toBeNull();
  await rankMaintenance({ ...env, XMAS2026: 'off' } as Env, SETTLE);
  await rankMaintenance({ ...env, XMAS2026: 'preview' } as Env, SETTLE);
  expect(await awards()).toEqual([]);
  // Due but held by the switch: visible, not silent.
  expect(await held()).toBe(2);
  // Once on, it settles; a settled cohort is no longer reported as held.
  await rankMaintenance(on, SETTLE);
  expect(await env.DB.prepare('SELECT COUNT(*) n FROM event_pick_settlements').first('n')).toBe(1);
  await rankMaintenance({ ...env, XMAS2026: 'off' } as Env, SETTLE + 60_000);
  expect(await held()).toBe(2);
});

it.skipIf(PICK_SETTLE_PAUSED)('pays the full table even with fewer than ten entrants', async () => {
  await card(100001, START, 300);
  await card(100002, START + 1, 200);
  await card(100003, START + 2, 100);
  await card(100004, START + 3, 0);
  await rankMaintenance(on, SETTLE);
  expect((await awards()).map(a => [a.card_id, a.rank, a.amount])).toEqual([[100001, 1, 50000], [100002, 2, 25000], [100003, 3, 25000]]);
});

it.skipIf(PICK_SETTLE_PAUSED)('grants the badge and looks when a winner links a community account later', async () => {
  await cohort();
  await env.DB.prepare('UPDATE cards SET author_num_id=30 WHERE id=100002').run();
  await rankMaintenance(on, SETTLE);
  expect((await awards())[1]).toMatchObject({ card_id: 100002, member_id: null });
  await makeMember(30);
  await rankMaintenance(on, SETTLE + 60_000);
  expect((await awards())[1].member_id).toBe('member-30');
  expect(await env.DB.prepare("SELECT COUNT(*) n FROM member_cosmetics WHERE member_id='member-30'").first('n')).toBe(2);
  expect(await env.DB.prepare("SELECT source FROM community_awards WHERE member_id='member-30' AND badge='event_xmas_2026_pick'").first('source')).toBe('xmas_pick');
});
