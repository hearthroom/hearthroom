import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appAdmins, bearer, identities, makeMember, resetDb, restoreUpstream } from './helpers';
import { upstream } from '../src/upstream';
import { opsMetrics } from '../src/ops-metrics';
import { yearReportCache } from '../src/year-report';
import { XMAS_2026 } from '../shared/xmas-2026';
import { ADULT_CONSENT_VERSION } from '../shared/adult-consent';

const settings = env as unknown as { XMAS2026?: string };
const saved = settings.XMAS2026;
const START = Date.parse(XMAS_2026.yearReport.start), END = Date.parse(XMAS_2026.yearReport.end);
const HOSTED_WORK = '7d7c3a52-1b1e-4f5a-9d55-0c2b7c1f0001';
type Harbor = { status: number; body: unknown; down?: boolean };
let harbor: Harbor;
let calls: { path: string; token: string | null }[];
let member: string;
let generation = 0;

const summary = (over: Record<string, unknown> = {}) => ({
  year: 2026, cutoff: '2026-12-31T04:00:00+08:00', firstChatDay: '2026-09-20', turns: 120, cards: 4,
  topCards: [{ workId: 'role-public', turns: 70 }, { workId: 'role-private', turns: 20 }, { workId: 'role-adult', turns: 10 }],
  latestChatAt: '2026-11-02T03:30:00+08:00', checkinDays: 30, longestCheckinStreak: 9, title: 'night_owl', titleShare: 0.12, ...over,
});

const cover = (id: number) => `https://img.test/${id}.webp`;
async function card(id: number, roleId: string, opts: { status?: string; rating?: string; author?: number } = {}) {
  await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider,rating,background_url) VALUES(?,?,?,?,'{}',1,1,?,'arkolink',?,?)")
    .bind(id, roleId, opts.author ?? 30, JSON.stringify({ zh: `卡${id}`, en: `Card ${id}` }), opts.status ?? 'approved', opts.rating ?? 'G', cover(id)).run();
  await env.DB.prepare("INSERT OR IGNORE INTO card_numbers(provider,source_role_id) VALUES('arkolink',?)").bind(roleId).run();
}

beforeEach(async () => {
  await resetDb();
  yearReportCache.name = `year-report-test-${++generation}-${Date.now()}`;
  member = await makeMember(11); await makeMember(12); await makeMember(13);
  identities({ player: 11, admin: 12, other: 13, foreign: 11 });
  appAdmins('admin');
  settings.XMAS2026 = 'on';
  harbor = { status: 200, body: summary() };
  calls = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START + 3600_000);
  await card(100001, 'role-public');
  await card(100002, 'role-private', { status: 'unlisted' });
  await card(100003, 'role-adult', { rating: 'R' });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input, init), url = new URL(req.url), token = req.headers.get('Authorization');
    calls.push({ path: url.pathname + url.search, token });
    if (token === 'Bearer foreign') return Response.json({ error: 'forbidden' }, { status: 403 });
    if (harbor.down) throw new TypeError('network down');
    if (url.pathname === '/open/v1/me/year-summary') return Response.json(harbor.body, { status: harbor.status });
    throw new Error('Unexpected fixture request ' + url.pathname);
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); restoreUpstream(); settings.XMAS2026 = saved; });

const read = (token = 'player', lang = 'en') => SELF.fetch(`https://c.test/v1/me/year-report?lang=${lang}`, { headers: bearer(token) });
const poster = (ok: boolean, token = 'player') => SELF.fetch('https://c.test/v1/me/year-report/poster', { method: 'POST', headers: { ...bearer(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ ok }) });
const metric = async (operation: string, outcome: string) => {
  const line = (await opsMetrics(env.DB)).split('\n').find(l => l.startsWith(`hearthroom_campaign_operations_total{operation="${operation}",outcome="${outcome}"}`));
  return Number(line?.split(' ').pop() ?? 0);
};

it('switch off: 404 before identity or Harbor, also for the poster count', async () => {
  settings.XMAS2026 = undefined;
  expect((await read()).status).toBe(404);
  expect((await poster(true)).status).toBe(404);
  expect(calls).toEqual([]);
});

it('preview: only admins and internal accounts read it', async () => {
  settings.XMAS2026 = 'preview';
  expect((await read('player')).status).toBe(404);
  expect(calls).toEqual([]);
  const res = await read('admin');
  expect(res.status).toBe(200);
  expect(calls).toEqual([{ path: '/open/v1/me/year-summary?year=2026', token: 'Bearer admin' }]);
});

it('outside the report window: 404 not_open without asking Harbor', async () => {
  for (const at of [START - 1, END]) {
    vi.setSystemTime(at);
    const res = await read();
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: 'not_open' });
    expect((await poster(true)).status).toBe(404);
  }
  expect(calls).toEqual([]);
  expect(await metric('year_report_open', 'not_open')).toBe(2);
});

it('Harbor preview list: before the window a listed member reads a preview with its own cutoff; others stay not_open; the real report is not served from the preview cache', async () => {
  upstream.fetchCommunityStatus = async (_env, token) => ({ admin: token === 'admin', preview: token === 'player', featuredUsed: 0, featuredQuota: 50 });
  vi.setSystemTime(START - 86400_000);
  harbor.body = summary({ cutoff: '2026-12-21T04:00:00+08:00', titleShare: null, turns: 7 });
  const res = await read('player');
  expect(res.status).toBe(200);
  expect((await res.json<{ report: unknown }>()).report).toMatchObject({ turns: 7, cutoff: '2026-12-21T04:00:00+08:00', titleShare: null });
  for (const who of ['other', 'admin']) {
    const r = await read(who);
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: 'not_open' });
  }
  expect(calls).toEqual([{ path: '/open/v1/me/year-summary?year=2026', token: 'Bearer player' }]);
  vi.setSystemTime(START + 60_000);
  harbor.body = summary({ turns: 9 });
  expect((await (await read('player')).json<{ report: { turns: number; cutoff: string } }>()).report).toMatchObject({ turns: 9, cutoff: '2026-12-31T04:00:00+08:00' });
  expect(calls).toHaveLength(2);
});

it('names and covers only public cards; private ones carry neither, adult ones only for members who turned adult content on; no ids', async () => {
  const res = await read();
  expect(res.status).toBe(200);
  expect(res.headers.get('Cache-Control')).toContain('no-store');
  const body = await res.json<{ report: Record<string, unknown> }>();
  expect(body.report).toMatchObject({
    firstChatDay: '2026-09-20', turns: 120, cards: 4, latestChatAt: '2026-11-02T03:30:00+08:00', checkinDays: 30, longestCheckinStreak: 9, author: null,
    title: 'night_owl', titleShare: 0.12,
    topCards: [
      { name: 'Card 100001', turns: 70, private: false, adult: false, cover: cover(100001) },
      { name: null, turns: 20, private: true, adult: false, cover: null },
      { name: null, turns: 10, private: false, adult: true, cover: null },
    ],
  });
  expect(typeof body.report.badges).toBe('number');
  expect(body.report.badgeShow).toEqual([]);
  const text = JSON.stringify(body);
  for (const leak of ['role-', 'workId', '100002', '100003', member]) expect(text).not.toContain(leak);
});

it('the badge count is the badge wall rule in one indexed read: each defined badge once, revoked, expired and unknown ones left out', async () => {
  const now = Date.now();
  for (const key of ['event_xmas_2026_t1', 'event_xmas_2026_t2', 'event_xmas_2026_t3', 'event_xmas_2026_pick'])
    await env.DB.prepare("INSERT OR IGNORE INTO community_badge_definitions(key,icon,category,titles,descriptions,created_at) VALUES(?,'xmas-1','event','{}','{}',0)").bind(key).run();
  const award = (badge: string, extra = '') => env.DB.prepare(`INSERT INTO community_awards(member_id,badge,source,created_at${extra ? ',' + extra : ''}) VALUES(?,?,'test',?${extra ? ',?' : ''})`);
  await award('event_xmas_2026_t1').bind(member, 'event_xmas_2026_t1', now).run();
  await award('event_xmas_2026_t2', 'revoked_at').bind(member, 'event_xmas_2026_t2', now, now).run();
  await award('event_xmas_2026_t3', 'expires_at').bind(member, 'event_xmas_2026_t3', now, now - 1).run();
  await award('event_xmas_2026_pick', 'expires_at').bind(member, 'event_xmas_2026_pick', now, now + 86_400_000).run();
  await award('no_such_badge').bind(member, 'no_such_badge', now).run();
  const body = await (await read()).json<{ report: { badges: number } }>();
  expect(body.report.badges).toBe(2);
});

it('adult card names show on the private page once the member turned adult content on', async () => {
  await env.DB.prepare('UPDATE members SET show_nsfw=1, adult_consent_version=? WHERE id=?').bind(ADULT_CONSENT_VERSION, member).run();
  const body = await (await read()).json<{ report: { topCards: unknown[] } }>();
  expect(body.report.topCards[2]).toEqual({ name: 'Card 100003', turns: 10, private: false, adult: true, cover: cover(100003) });
});

it('a cover the author or a reviewer marked sensitive is left out even when the name shows', async () => {
  await env.DB.prepare("UPDATE card_numbers SET cover_review_sensitive=1 WHERE source_role_id='role-public'").run();
  const body = await (await read()).json<{ report: { topCards: { name: string | null; cover: string | null }[] } }>();
  expect(body.report.topCards[0]).toMatchObject({ name: 'Card 100001', cover: null });
});

it('the title and its share come from Harbor; an unknown share stays null, a missing or unknown title is not ready', async () => {
  harbor.body = summary({ titleShare: null });
  expect((await (await read()).json<{ report: { title: string; titleShare: unknown } }>()).report).toMatchObject({ title: 'night_owl', titleShare: null });
  for (const bad of [{ title: undefined }, { title: 'king' }, { titleShare: 2 }]) {
    yearReportCache.name = `year-report-test-${++generation}-${Date.now()}`;
    harbor.body = summary(bad);
    expect(await (await read()).json()).toEqual({ report: null, unavailable: true });
  }
});

it('a hosted work maps to its card through the work; an unknown role is a private card', async () => {
  await env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES(?,?,'arkolink','role-public',1)").bind(HOSTED_WORK, 'member-13').run();
  harbor.body = summary({ topCards: [{ workId: HOSTED_WORK, turns: 5 }, { workId: '00000000-0000-4000-8000-000000000009', turns: 2 }] });
  const body = await (await read('player', 'zh-Hant')).json<{ report: { topCards: unknown[] } }>();
  expect(body.report.topCards).toEqual([{ name: '卡100001', turns: 5, private: false, adult: false, cover: cover(100001) }, { name: null, turns: 2, private: true, adult: false, cover: null }]);
});

it('authors see their published cards and how much they were chatted with', async () => {
  await card(100010, 'role-mine-1', { author: 11 });
  await card(100011, 'role-mine-2', { author: 11 });
  await card(100012, 'role-mine-draft', { author: 11, status: 'needs_review' });
  await env.DB.prepare('INSERT INTO badge_qualifications(member_id,account_no,effective_invites,net_topup_usd_micros,consumed_credits,verified_at,author_turns) VALUES(?,11,0,0,0,1,4321)').bind(member).run();
  const body = await (await read()).json<{ report: { author: unknown } }>();
  expect(body.report.author).toEqual({ published: 2, turns: 4321 });
});

it('Harbor switched off, closed or down reads as not ready yet; a refused token is pass_denied', async () => {
  for (const h of [{ status: 404, body: { error: 'not_enabled' } }, { status: 404, body: { error: 'not_open' } }, { status: 503, body: {} }, { status: 200, body: { turns: 'x' } }, { status: 200, body: summary(), down: true }]) {
    harbor = h;
    const res = await read();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ report: null, unavailable: true });
  }
  const denied = await read('foreign');
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ error: 'pass_denied' });
  expect(await metric('year_report_open', 'unavailable')).toBe(5);
  expect(await metric('year_report_open', 'denied')).toBe(1);
});

it('a second visit within minutes reuses the composed report instead of asking Harbor again', async () => {
  expect((await read()).status).toBe(200);
  expect((await read()).status).toBe(200);
  expect(calls).toHaveLength(1);
  expect(await metric('year_report_open', 'success')).toBe(2);
  // another member is never served this one
  harbor.body = summary({ turns: 1 });
  const other = await (await read('other')).json<{ report: { turns: number } }>();
  expect(other.report.turns).toBe(1);
});

it('card names are looked up on every read: a card made private or restricted loses its name at once, without asking Harbor again', async () => {
  harbor.body = summary({ title: 'devoted', topCards: [{ workId: 'role-public', turns: 70 }], ...rhythm() });
  expect(await (await read()).text()).toContain('Card 100001');
  await env.DB.prepare("UPDATE cards SET status='unlisted' WHERE id=100001").run();
  const res = await read();
  const body = await res.clone().json<{ report: { turns: number; topCards: unknown[]; rhythm: { longestChat: unknown } } }>();
  expect(body.report.turns).toBe(120);
  expect(body.report.topCards).toEqual([{ name: null, turns: 70, private: true, adult: false, cover: null }]);
  expect(body.report.rhythm.longestChat).toEqual({ name: null, turns: 33, private: true, adult: false, cover: null });
  for (const leak of ['Card 100001', '100001', 'role-', 'workId']) expect(await res.clone().text()).not.toContain(leak);
  await env.DB.prepare("UPDATE cards SET status='approved', rating='R' WHERE id=100001").run();
  expect((await (await read()).json<{ report: { topCards: unknown[] } }>()).report.topCards).toEqual([{ name: null, turns: 70, private: false, adult: true, cover: null }]);
  expect(calls).toHaveLength(1);
});

it('the read before a poster is not counted as an open', async () => {
  expect((await read()).status).toBe(200);
  expect((await SELF.fetch('https://c.test/v1/me/year-report?lang=en&for=poster', { headers: bearer('player') })).status).toBe(200);
  expect(await metric('year_report_open', 'success')).toBe(1);
});

it('counts poster results with a two-value outcome', async () => {
  expect((await poster(true)).status).toBe(200);
  expect((await poster(false)).status).toBe(200);
  expect((await poster(true)).status).toBe(200);
  expect(await metric('year_poster', 'success')).toBe(2);
  expect(await metric('year_poster', 'error')).toBe(1);
});

const rhythm = (over: Record<string, unknown> = {}) => ({
  hours: Array.from({ length: 24 }, (_, h) => (h === 22 ? 60 : h === 12 ? 30 : h === 1 ? 30 : 0)), weekdays: [10, 10, 10, 10, 40, 20, 20],
  activeDays: 12, lastChatDay: '2026-12-20', busiestDay: '2026-11-03', busiestDayTurns: 40, longestChatStreak: 5, chatStreakFrom: '2026-11-01',
  conversations: 9, longestChat: { workId: 'role-public', turns: 33 }, cardsOver10: 2, cardsBrief: 1, turnsAbove: 0.92, ...over,
});

it('the rhythm passes through; the longest chat names its card the same way as the top cards; no work ids', async () => {
  harbor.body = summary({ ...rhythm(), title: 'slot_22', titleShare: 0.046 });
  const body = await (await read()).json<{ report: Record<string, unknown> }>();
  expect(body.report).toMatchObject({ title: 'slot_22', titleShare: 0.046 });
  expect(body.report.rhythm).toEqual({
    ...rhythm(), longestChat: { name: 'Card 100001', turns: 33, private: false, adult: false, cover: cover(100001) },
  });
  expect(JSON.stringify(body)).not.toContain('role-');
  harbor.body = summary({ ...rhythm({ longestChat: { workId: 'role-private', turns: 8 } }) });
  yearReportCache.name = `year-report-test-${++generation}-${Date.now()}`;
  expect((await (await read()).json<{ report: { rhythm: { longestChat: unknown } } }>()).report.rhythm.longestChat)
    .toEqual({ name: null, turns: 8, private: true, adult: false, cover: null });
});

it('a summary from before the rhythm still reads with rhythm null; a malformed rhythm is not ready', async () => {
  expect((await (await read()).json<{ report: { rhythm: unknown } }>()).report.rhythm).toBeNull();
  for (const bad of [{ hours: [1, 2] }, { weekdays: [1, 2, 3, 4, 5, 6, -1] }, { turnsAbove: 3 }, { longestChat: { workId: 1, turns: 2 } }]) {
    yearReportCache.name = `year-report-test-${++generation}-${Date.now()}`;
    harbor.body = summary(rhythm(bad));
    expect(await (await read()).json()).toEqual({ report: null, unavailable: true });
  }
});

it('earned badges come as a list: rarest first, at most nine, named in the reader language, with how many hold the rarest', async () => {
  // the holder census is a 30-minute snapshot shared with the badge wall: read it in a bucket no earlier test filled
  vi.setSystemTime(START + 5 * 3600_000);
  const now = Date.now();
  const def = (key: string, icon: string, category: string) => env.DB.prepare("INSERT OR IGNORE INTO community_badge_definitions(key,icon,category,titles,descriptions,created_at) VALUES(?,?,?,?,'{}',0)")
    .bind(key, icon, category, JSON.stringify({ en: `B ${key}`, 'zh-Hans': `徽章 ${key}` })).run();
  const award = (who: string, badge: string) => env.DB.prepare("INSERT INTO community_awards(member_id,badge,source,created_at) VALUES(?,?,'test',?)").bind(who, badge, now).run();
  // player_turns_10000 and invite_10 are in the seeded catalog (names in the reader's language)
  for (let i = 0; i < 10; i++) { await def(`common_${i}`, 'compass', 'play'); await award(member, `common_${i}`); }
  await award(member, 'player_turns_10000');
  await award(member, 'invite_10');
  await award('member-13', 'player_turns_10000');
  const body = await (await read('player', 'zh-Hans')).json<{ report: { badges: number; badgeShow: { key: string; name: string; icon: string; rarity: string }[]; rarestHolders: number | null } }>();
  expect(body.report.badges).toBe(12);
  expect(body.report.badgeShow).toHaveLength(9);
  expect(body.report.badgeShow.slice(0, 2)).toEqual([
    { key: 'player_turns_10000', name: '织言筑梦师', icon: 'lantern', rarity: 'legendary' },
    { key: 'invite_10', name: '引路人', icon: 'invite-2', rarity: 'rare' },
  ]);
  expect(body.report.badgeShow[2].rarity).toBe('common');
  expect(body.report.rarestHolders).toBe(2);
});
