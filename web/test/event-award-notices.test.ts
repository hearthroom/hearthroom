import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyLocale } from '../src/lib/i18n';
import { isExternalNotice, isPinnedNotice, noticeDetail, noticePath, noticeText, orderNotices } from '../src/lib/notifications';
import type { CommunityNotice } from '../src/lib/community';

// 活動獎勵的三種通知；推播與 Discord 私訊同一套字，由 test/event-award-push.test.ts 對照。
const NOW = Date.parse('2027-01-09T00:00:00Z'), DISCORD = 'https://discord.gg/fixture';
const DATE = Date.parse('2027-01-12T00:00:00+08:00');
const notice = (kind: string, extra: Record<string, unknown>, path = '/events?editions=xmas-2026'): CommunityNotice => ({ id: 'a', kind, path, created_at: NOW - 1, read_at: null, actor: null, card: null, extra: { names: { zh: '雪夜便利店' }, ...extra } });
const excluded = (extra: Record<string, unknown> = {}) => notice('event_award_excluded', { event: 'xmas-2026', reason: '刷熱度。', deadline: NOW + 86_400_000, ...extra }, DISCORD);
const plain = (s: string) => s.replace(/\u00a0/g, ' ');
beforeEach(async () => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); await applyLocale('zh-Hant'); });
afterEach(() => vi.useRealTimers());

it('says what was won in one notice, without anything to claim', async () => {
  const say = (extra: Record<string, unknown>) => { const n = notice('event_award', extra), d = noticeDetail(n)!; expect(d.cta).toBe(''); expect(isPinnedNotice(n)).toBe(false); expect(noticePath(n)).toBe('/events?editions=xmas-2026'); return [noticeText(n), plain(d.body)]; };
  expect(say({ rank: 1, credits: 1_515_000, entry: true })).toEqual(['聖誕活動得獎', '你的參賽卡「雪夜便利店」拿到第 1 名，含參賽獎共獲得 1,515,000 積分。']);
  expect(say({ rank: 4, credits: 150_000, entry: false })).toEqual(['聖誕活動得獎', '你的參賽卡「雪夜便利店」拿到第 4 名，獲得 150,000 積分。']);
  expect(say({ rank: null, credits: 15_000, entry: true })).toEqual(['聖誕活動參賽獎', '你的參賽卡「雪夜便利店」獲得 15,000 積分。']);
});

it('pins an exclusion and leads to Discord only while an appeal is possible', () => {
  const open = excluded();
  expect(noticeText(open)).toBe('參賽卡「雪夜便利店」不列入聖誕活動獎勵');
  expect(noticeDetail(open)).toMatchObject({ cta: '前往申訴', body: expect.stringMatching(/^原因：刷熱度。如需申訴，請在 .+ 前到 Discord 聯絡團隊。$/) });
  expect([isExternalNotice(open), isPinnedNotice(open), noticePath(open)]).toEqual([true, true, DISCORD]);
  expect(orderNotices([{ ...notice('event_award', {}), created_at: NOW }, open])[0]).toBe(open);
  for (const over of [excluded({ deadline: NOW }), excluded({ closed: true })]) {
    expect(noticeDetail(over)).toMatchObject({ cta: '', body: expect.stringContaining('原因：刷熱度') });
    expect([isExternalNotice(over), noticePath(over)]).toEqual([false, '/events?editions=xmas-2026']);
  }
});

it('gives the restored entry the day in Taipei wherever the reader is', () => {
  expect(noticeText(notice('event_award_restored', { expectedAt: DATE }))).toBe('參賽卡「雪夜便利店」已恢復列入聖誕活動名單');
  expect(noticeDetail(notice('event_award_restored', { expectedAt: DATE }))).toEqual({ body: '結果預計 2027年1月12日 公布。', cta: '' });
});
