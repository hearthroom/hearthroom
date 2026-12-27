import { expect, it } from 'vitest';
import { applyLocale, i18n } from '../src/lib/i18n';
import { CARD_MODERATION_ACTIONS } from "../../shared/card-moderation-notice";
import { noticeDetail, noticeText } from '../src/lib/notifications';
import type { CommunityNotice } from '../src/lib/community';

const locales = ['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko'] as const;
const generic = ['新通知', '新通知', 'New notification', '新しいお知らせ', '새 알림'];
const digest = ['「合成卡」有 3 則新評論', '「合成卡」有 3 条新评论', '“合成卡” has 3 new comments',
  '『合成卡』に新しいコメントが 3 件あります', '“合成卡”에 새 댓글이 3개 달렸습니다'];
const notice = (kind: string): CommunityNotice => ({ id: 'fixture', kind, path: '/me/notifications', created_at: 1, read_at: null });

// Producer inventory, not an automatic catalog: SQL triggers (0062, 0092, 0114,
// 0117), comment-moderation, review-notifications, moderation, updates, suki,
// campaign-review/payout, enforcement-notices; routes derives the expired kind.
// Include sparse payloads: dedicated detail branches must retain plain labels.
const kinds = [
  'comment_reply', 'comment_like', 'card_comments', 'followed_work',
  'review_result', 'review_reminder', 'review_reminder_expired', 'review_hold_released', 'comment_removed',
  'registration_pack', 'campaign_rule_notice', 'report_shipped', 'suki_recall',
  'share_needs_info', 'share_approved', 'share_rejected', 'share_paid', 'share_queued',
  'enforcement_notice', 'enforcement_result', 'card_moderation',
  'event_award', 'event_award_excluded', 'event_award_restored',
];

it.each(locales)('has local copy for every audited producer kind in %s', async locale => {
  await applyLocale(locale);
  for (const kind of kinds) {
    const key = kind === 'enforcement_notice' ? 'enforcement.notification.title'
      : kind === 'enforcement_result' ? 'enforcement.result.subject.maintained'
      : kind === 'event_award' ? 'eventAwards.notice.entry'
      : kind.startsWith('event_award_') ? `eventAwards.notice.${kind.slice('event_award_'.length)}`
      : `community.notices.${kind}`;
    expect(i18n.global.te(key, locale), `${locale}: ${kind}`).toBe(true);
    expect(noticeText(notice(kind))).not.toMatch(/^(?:community\.|enforcement\.|eventAwards\.)/);
  }
  for (const key of ['community.noticeText.card_comments', 'community.notices.card_comments',
    'enforcement.result.subject.revoked', 'notifications.newNotice']) {
    expect(i18n.global.te(key, locale), `${locale}: ${key}`).toBe(true);
  }
});

it.each(locales)('shows a neutral label for an unknown kind in %s', async locale => {
  await applyLocale(locale);
  expect(noticeText(notice('future_kind'))).toBe(generic[locales.indexOf(locale)]);
});

it.each(locales)('retains the card name and comment count in %s', async locale => {
  await applyLocale(locale);
  expect(noticeText({ ...notice('card_comments'), card: { id: 12, name: '合成卡' }, extra: { count: 3 } }))
    .toBe(digest[locales.indexOf(locale)]);
});

it.each(locales)('formats campaign_rule_notice with Taipei effectiveAt and falls back when missing in %s', async locale => {
  await applyLocale(locale);
  const effectiveAt = Date.UTC(2026, 10, 30, 0, 0, 0);
  const at = new Intl.DateTimeFormat(locale, {
    timeZone: 'Asia/Taipei',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(effectiveAt);
  expect(noticeText({ ...notice('campaign_rule_notice'), extra: { slug: 'creator-season', effectiveAt } }))
    .toBe(i18n.global.t('community.noticeText.campaign_rule_notice', { at }));
  expect(noticeText({ ...notice('campaign_rule_notice'), extra: { slug: 'creator-season' } }))
    .toBe(i18n.global.t('community.notices.campaign_rule_notice'));
});

it('also shields plain and detailed card comment copy missing in every loaded language', async () => {
  for (const locale of locales) await applyLocale(locale);
  const saved = locales.map(locale => i18n.global.getLocaleMessage(locale));
  try {
    for (const locale of locales) {
      const messages = { ...i18n.global.getLocaleMessage(locale) };
      delete messages['community.notices.comment_reply'];
      delete messages['community.notices.card_comments'];
      delete messages['community.noticeText.card_comments'];
      i18n.global.setLocaleMessage(locale, messages);
    }
    for (const locale of locales) {
      await applyLocale(locale);
      expect(noticeText(notice('comment_reply'))).toBe(generic[locales.indexOf(locale)]);
      expect(noticeText(notice('card_comments'))).toBe(generic[locales.indexOf(locale)]);
      expect(noticeText({ ...notice('card_comments'), card: { id: 12, name: '合成卡' }, extra: { count: 3 } }))
        .toBe(generic[locales.indexOf(locale)]);
    }
  } finally {
    locales.forEach((locale, index) => i18n.global.setLocaleMessage(locale, saved[index]));
  }
});

it.each(locales)('renders the card name, reason and recovery steps in %s',async locale=>{
  await applyLocale(locale);
  for (const action of CARD_MODERATION_ACTIONS) {
    const n={...notice('card_moderation'),extra:{action,names:{zh:'合成卡',en:'Fixture card',ja:'検証カード',ko:'검증 카드'},
      reason:action==='provider_takedown'?'copyright':'QA explanation from the effective decision'}};
    expect(noticeText(n)).toContain(i18n.global.t(`cardModeration.action.${action}`));
    const detail=noticeDetail(n);
    expect(detail?.cta).toBe(action==='deleted'?'':i18n.global.t('cardModeration.view'));
    expect(detail?.body).toContain(action==='provider_takedown'?i18n.global.t('cardModeration.providerReason.copyright'):'QA explanation from the effective decision');
    if (action==='suspend'||action==='provider_takedown') expect(detail?.body).toContain('Discord');
  }
});

it.each(locales)('shows reviewer deletion reason, public card number and restore deadline in %s', async locale => {
  await applyLocale(locale);
  const restoreUntil = Date.UTC(2027, 0, 14, 8, 30);
  const reason = 'Synthetic review reason';
  const story = { ...notice('card_moderation'), extra: { action: 'suspend', names: { en: 'Fixture' }, reason, cardNumber: 100123, restoreUntil } };
  expect(noticeText(story)).toContain(i18n.global.t('cardModeration.action.deleted'));
  for (const partial of [{restoreUntil: undefined}, {cardNumber: null}, {restoreUntil: 1e20}]) {
    const ordinary = {...story, extra: {...story.extra, ...partial}};
    expect(noticeText(ordinary)).toContain(i18n.global.t('cardModeration.action.made_private'));
    expect(noticeDetail(ordinary)?.cta).toBe(i18n.global.t('cardModeration.view'));
  }
  const deadline = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(restoreUntil);
  expect(i18n.global.te('cardModeration.reviewerDeleteDetail', locale)).toBe(true);
  expect(noticeDetail(story)).toEqual({ body: expect.stringContaining(deadline), cta: '' });
  expect(noticeDetail(story)!.body).toContain('100123');
  expect(noticeDetail(story)!.body).toMatch(/30 ?(?:天|days|日|일)/);
  expect(noticeDetail(story)!.body).toContain(reason);
  for (const action of ['suspend', 'deleted']) {
    const blank = {...story, extra: {...story.extra, action, reason: '  '}};
    const detail = noticeDetail(blank);
    expect(detail?.body).not.toMatch(/[:：]\s*[。.]/);
    expect(detail?.body).toContain('100123');
    expect(detail?.body).toContain('Discord');
    expect(detail?.body).toMatch(/30 ?(?:天|days|日|일)/);
    expect(detail?.cta).toBe('');
  }
});

it.each(locales)('distinguishes private and deleted notices and shows deletion expiry with zone in %s',async locale=>{
 await applyLocale(locale);
 const story=(action:string)=>({...notice('card_moderation'),extra:{action,names:{zh:'合成卡',en:'Fixture',ja:'検証',ko:'검증'},reason:'Public reason',cardNumber:100123,restoreUntil:Date.UTC(2027,0,14,8,30)}});
 const deleted=story('deleted');
 expect(noticeText(deleted)).not.toBe(noticeText(story('made_private')));
 expect(noticeDetail(deleted)).toEqual({body:expect.stringContaining('Public reason'),cta:''});
 expect(noticeDetail(deleted)?.body).toContain('UTC');
 expect(noticeDetail(story('restored_private'))?.body).toBeTruthy();
});

it.each([
  ['zh-Hant', '移出榜單', '不在榜單', '不在介紹頁顯示'],
  ['zh-Hans', '移出榜单', '不在榜单', '不在介绍页显示'],
  ['en', 'Removed from rankings', 'Not in rankings', 'Hidden from the landing page'],
  ['ja', 'ランキングから除外', 'ランキング対象外', '紹介ページに表示しない'],
  ['ko', '랭킹에서 제외', '랭킹 대상 아님', '소개 페이지에 표시 안 함'],
] as const)('distinguishes ranking, landing page and public access in %s', async (locale, removed, unlisted, hidden) => {
  await applyLocale(locale);
  const t = i18n.global.t;
  const title = (action: string) => noticeText({...notice('card_moderation'),extra:{action,names:{en:'Fixture'}}});
  expect(title('delist')).toContain(removed);
  for (const action of ['suspend', 'migrated_private']) expect(title(action)).toContain(t('cardModeration.action.made_private'));
  for (const key of ['moderation.grid.chipSuspended', 'moderation.blocked', 'visibility.badge.suspended'])
    expect(t(key)).toBe(t('visibility.badge.madePrivate'));
  for (const key of ['moderation.grid.chipDelisted', 'review.author.unlisted', 'visibility.badge.delisted'])
    expect(t(key)).toBe(unlisted);
  expect(t('moderation.landingChip')).toBe(hidden);
  expect(t('moderationV2.deleteEffect')).toContain('30');
});

it.each(locales)('does not refer to a missing takedown reason in %s', async locale => {
  await applyLocale(locale);
  for (const action of ['suspend', 'provider_takedown']) {
    const body = (reason?: string) => noticeDetail({...notice('card_moderation'), extra: {action, reason}})?.body;
    for (const blank of [undefined, '  ']) {
      expect(body(blank)).not.toMatch(/原因|理由|사유|reason/i);
      expect(body(blank)).toContain('Discord');
    }
    expect(body('Public explanation')).toContain('Public explanation');
    expect(body('Public explanation')).toContain(i18n.global.t('cardModeration.appeal'));
  }
});
