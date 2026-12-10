/**
 * Year report titles. The rules live in one place, Harbor's year summary (yearsummary.TitleOf): first that holds wins,
 * newcomer (no AI replies), night owl (latest chat 00:00–03:59 Asia/Taipei), devoted (one card holds more than half
 * the replies), explorer (20+ cards), otherwise regular. Harbor's batch counts each title's share once; the Worker
 * passes both through. This file only names them for the copy keys.
 */
export const YEAR_TITLES = ['newcomer', 'night_owl', 'devoted', 'explorer', 'regular'] as const;
export type YearTitle = (typeof YEAR_TITLES)[number];
