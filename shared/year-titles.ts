/**
 * Year report title: one per member, first rule that holds wins (newcomer, night owl, devoted, explorer),
 * otherwise regular. Inputs are Harbor's year summary numbers; turns are AI replies, regenerations included.
 */
export const YEAR_TITLE_RULES = {
  /** Night owl: the latest chat (Asia/Taipei clock, business day starts 04:00) is in [from, to) hours. */
  nightOwl: { from: 0, to: 4 },
  /** Devoted: the most-played card holds more than this share of all turns. */
  devotedShare: 0.5,
  /** Explorer: chatted with at least this many cards. */
  explorerCards: 20,
} as const;

export const YEAR_TITLES = ['newcomer', 'night_owl', 'devoted', 'explorer', 'regular'] as const;
export type YearTitle = (typeof YEAR_TITLES)[number];

export interface YearTitleInput { turns: number; cards: number; topCards: readonly { turns: number }[]; latestChatAt: string | null }

/** Hour on the Asia/Taipei clock (UTC+8, no daylight saving). */
const taipeiHour = (iso: string) => new Date(Date.parse(iso) + 8 * 3_600_000).getUTCHours();

export function yearTitle(s: YearTitleInput): YearTitle {
  const r = YEAR_TITLE_RULES;
  if (s.turns <= 0) return 'newcomer';
  if (s.latestChatAt && Number.isFinite(Date.parse(s.latestChatAt))) {
    const hour = taipeiHour(s.latestChatAt);
    if (hour >= r.nightOwl.from && hour < r.nightOwl.to) return 'night_owl';
  }
  if ((s.topCards[0]?.turns ?? 0) > s.turns * r.devotedShare) return 'devoted';
  if (s.cards >= r.explorerCards) return 'explorer';
  return 'regular';
}
