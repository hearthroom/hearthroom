/**
 * Year report titles. The rules live in one place, Harbor's year summary (yearsummary.titleRules and slots): 18 rules
 * in order, then eleven clock slots; the batch gives each title to at most 5% of an app's chatting members (owner
 * 2026-12-12). Newcomer (no AI replies) is not a title. Harbor's batch counts each title's share once; the Worker
 * passes both through. This file only names them for the copy keys.
 */
export const YEAR_RULE_TITLES = [
  'marathon', 'chatterbox', 'binge', 'explorer', 'devoted', 'attendance', 'daily', 'night_owl', 'early_bird', 'restarter',
  'taster', 'weekend', 'returner', 'one_sitting', 'regular', 'pioneer', 'first_love', 'winter_new',
] as const;
export const YEAR_SLOT_TITLES = ['slot_00', 'slot_02', 'slot_05', 'slot_08', 'slot_10', 'slot_12', 'slot_14', 'slot_16', 'slot_18', 'slot_20', 'slot_22'] as const;
export const YEAR_TITLES = ['newcomer', ...YEAR_RULE_TITLES, ...YEAR_SLOT_TITLES] as const;
export type YearTitle = (typeof YEAR_TITLES)[number];
/** How many titles there are to hold (newcomer is not one) */
export const YEAR_TITLE_COUNT = YEAR_RULE_TITLES.length + YEAR_SLOT_TITLES.length;
