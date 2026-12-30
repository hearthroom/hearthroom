/**
 * Christmas 2026 event configuration. Times are Asia/Taipei with the 04:00 business-day start;
 * logic reads them from here, never inline. Level tables, per-level credits, prices and buyability come from Harbor's pass.
 */
export const XMAS_2026 = {
  pass: 'xmas2026',
  /** Buying and upgrading the pass: [start, end). */
  sale: { start: '2026-12-20T04:00:00+08:00', end: '2026-12-31T04:00:00+08:00' },
  /** The pass event itself (stars and levels) runs from sale.start until this instant, one day past the sale. */
  eventEnd: '2027-01-01T04:00:00+08:00',
  /**
   * Christmas chest day: Harbor's plan b is active for exactly this business day and turns the daily, day 3 and day 7
   * chests into the Christmas chest. The plan only changes amounts, so the name follows this window.
   */
  bigChest: { start: '2026-12-25T04:00:00+08:00', end: '2026-12-26T04:00:00+08:00' },
  /** Business days that count stars twice. */
  doubleDays: ['2026-12-29', '2026-12-30'],
  /** Homepage banner and Christmas mascot stay until this instant. */
  festiveEnd: '2027-01-03T04:00:00+08:00',
  /**
   * Year report page (/2026): open [start, end). Harbor's year summary counts up to cutoff (= HARBOR_YEAR_SUMMARY_CUTOFF);
   * the four hours between cutoff and start are for Harbor's batch to store every account's report, so opens read a table
   * instead of computing on the shared pool at the 12/31 spike.
   */
  yearReport: { year: 2026, cutoff: '2026-12-31T04:00:00+08:00', start: '2026-12-31T08:00:00+08:00', end: '2027-01-31T04:00:00+08:00' },
  /**
   * Christmas pick: signed-up cards first published in [publish.start, publish.end) are ranked once, at settle, by heat over
   * heatDays after publication (shares the week board's score cache, so heatDays stays 7). Settling only produces a list:
   * credits, badges and ranks go out after staff review and release it (src/event-awards.ts). Credits come from the event's
   * default pool, not the leaderboard pool. Every eligible entry gets entryCredits, on top of rankCredits for the top 10.
   */
  pick: {
    eventId: 'xmas-2026',
    signupFrom: '2026-12-20T04:00:00+08:00',
    publish: { start: '2026-12-25T08:00:00+08:00', end: '2026-12-31T04:00:00+08:00' },
    heatDays: 7,
    settle: '2027-01-08T04:00:00+08:00',
    /** Index 0 is 1st place. */
    rankCredits: [1_500_000, 750_000, 500_000, 150_000, 150_000, 150_000, 150_000, 150_000, 150_000, 150_000],
    entryCredits: 15_000,
  },
} as const;

/**
 * One achievement (Christmas 2026) in three forms, one per pass row, each at the last level. Ordered low to high:
 * a member holds only the highest form reached (pass.ts revokes the rest).
 */
export const XMAS_2026_BADGES = [
  { badge: 'event_xmas_2026_t1', icon: 'xmas-2', row: 'free', level: 10 },
  { badge: 'event_xmas_2026_t2', icon: 'xmas-3', row: 'basic', level: 10 },
  { badge: 'event_xmas_2026_t3', icon: 'xmas-5', row: 'plus', level: 10 },
] as const;

/** Worker var XMAS2026: off (default, also any unknown value) | preview (admins and internal accounts) | on. */
export type Xmas2026Mode = 'off' | 'preview' | 'on';
export const xmas2026Mode = (raw: unknown): Xmas2026Mode => raw === 'on' || raw === 'preview' ? raw : 'off';
