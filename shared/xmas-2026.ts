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
