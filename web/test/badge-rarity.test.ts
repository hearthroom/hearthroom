import { it, expect } from 'vitest';
import { badgeRarity } from '../src/lib/badge-rarity';

it('ranks honors by window and placement', () => {
  const r = (key: string) => badgeRarity({ key, category: 'rank' });
  expect(r('rank_clean_month_1')).toBe('legendary');
  expect(r('rank_all_month_1')).toBe('legendary');
  expect(r('rank_all_week_1')).toBe('epic');
  expect(r('rank_clean_month_3')).toBe('epic');
  expect(r('rank_clean_day_1')).toBe('rare');
  expect(r('rank_all_day_10')).toBe('rare');
});

it('maps tiered milestones and falls back by category', () => {
  expect(badgeRarity({ key: 'invite_3', category: 'invite' })).toBe('common');
  expect(badgeRarity({ key: 'invite_100', category: 'invite' })).toBe('legendary');
  expect(badgeRarity({ key: 'spend_3', category: 'spend' })).toBe('epic');
  expect(badgeRarity({ key: 'first_work', category: 'creation' })).toBe('common');
  expect(badgeRarity({ key: 'event_summer', category: 'event' })).toBe('epic');
  expect(badgeRarity({ key: 'something_new', category: 'play' })).toBe('common');
});

it('keeps the existing first_work badge common while sole_ badges are one of a kind', () => {
  expect(badgeRarity({ key: 'first_work', category: 'creation' })).toBe('common');
  expect(badgeRarity({ key: 'sole_grand_slam', category: 'creation' })).toBe('unique');
  expect(badgeRarity({ key: 'sole_grand_slam_pioneer', category: 'creation' })).toBe('epic');
});

it('grades the Christmas pass badges by how hard the level is, still worth no AP', async () => {
  const { badgeAp } = await import('../src/lib/badge-rarity');
  const r = (key: string) => badgeRarity({ key, category: 'event' });
  // Standard row (Lv1/5/10) and premium Lv5 are epic; only the premium row's top level is legendary.
  expect(['t1', 't2', 't3', 't4', 't5'].map(t => r(`event_xmas_2026_${t}`))).toEqual(['epic', 'epic', 'epic', 'epic', 'legendary']);
  // Paying buys looks only: the grade is display, never achievement points.
  expect(['t1', 't2', 't3', 't4', 't5'].map(t => badgeAp({ key: `event_xmas_2026_${t}`, category: 'event' }))).toEqual([0, 0, 0, 0, 0]);
  expect(r('event_xmas_2026_pick')).toBe('epic');
});
