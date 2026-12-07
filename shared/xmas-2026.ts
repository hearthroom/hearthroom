/**
 * Christmas 2026 event configuration. Times are Asia/Taipei with the 04:00 business-day start;
 * logic reads them from here, never inline. Level tables and per-level credits come from Harbor.
 */
export const XMAS_2026 = {
  pass: 'xmas2026',
  /** Pass sale and star accrual: [start, end). */
  sale: { start: '2026-12-20T04:00:00+08:00', end: '2026-12-31T04:00:00+08:00' },
  /** Business days that count stars twice. */
  doubleDays: ['2026-12-29', '2026-12-30'],
  /** Homepage banner and Christmas mascot stay until this instant. */
  festiveEnd: '2027-01-03T04:00:00+08:00',
  yearReport: { start: '2026-12-31T04:00:00+08:00', end: '2027-01-31T04:00:00+08:00' },
  /**
   * Pass prices (US$) and the credits a purchase adds at once, as in Harbor's season-pass config
   * (provider/deploy/season-pass/xmas2026.json): Harbor's pass response carries no prices. Per-level credits
   * always come from Harbor's rows. Change both together.
   */
  tiers: { basic: { usd: 5, credits: 15000 }, plus: { usd: 20, credits: 60000 }, upgrade: { usd: 15, credits: 45000 } },
  /**
   * Christmas pick: cards first published in [publish.start, publish.end) are ranked once, at settle, by heat over
   * heatDays after publication (shares the week board's score cache, so heatDays stays 7). Top 10 by band get
   * rewards (credits, leaderboard pool). The homepage slot shows live standings from publish.start, then the result
   * until showcaseEnd.
   */
  pick: {
    publish: { start: '2026-12-20T04:00:00+08:00', end: '2026-12-31T04:00:00+08:00' },
    heatDays: 7,
    settle: '2027-01-08T04:00:00+08:00',
    showcaseEnd: '2027-01-15T04:00:00+08:00',
    rewards: { 1: 50000, 3: 25000, 10: 10000 },
  },
} as const;

/** Pass badges: t1–t3 follow the basic row level, t4–t5 the plus row level, as Harbor reports them. */
export const XMAS_2026_BADGES = [
  { badge: 'event_xmas_2026_t1', row: 'basic', level: 1 },
  { badge: 'event_xmas_2026_t2', row: 'basic', level: 5 },
  { badge: 'event_xmas_2026_t3', row: 'basic', level: 10 },
  { badge: 'event_xmas_2026_t4', row: 'plus', level: 5 },
  { badge: 'event_xmas_2026_t5', row: 'plus', level: 10 },
] as const;

/** Worker var XMAS2026: off (default, also any unknown value) | preview (admins and internal accounts) | on. */
export type Xmas2026Mode = 'off' | 'preview' | 'on';
export const xmas2026Mode = (raw: unknown): Xmas2026Mode => raw === 'on' || raw === 'preview' ? raw : 'off';
