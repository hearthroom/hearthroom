import { defineStore } from "pinia";
import { ref, watch } from "vue";
import { communityRequest, type CommunityNotice } from "./community";
import { i18n } from "./i18n";
import { useSession } from "./session";
import { glueUnits } from "./format";
import { noticeNote } from "../../../shared/notice-note";
import { enforcementDeadline, isEnforcementKind } from "../../../shared/enforcement-notice";
import { appealOpen, awardDate, awardReason, isAwardNotice } from "../../../shared/event-awards";
import { reasonSummary } from "./review-reasons";
import { reportCardName } from "./card-reports";
import { isCardModerationAction, PROVIDER_TAKEDOWN_REASONS } from "../../../shared/card-moderation-notice";
import { currentProvider } from "./provider";

export function fetchNotificationSummary(token: string, locale: string, signal?: AbortSignal) {
  return communityRequest<{ unread: number }>(`/me/community/notifications/summary?lang=${encodeURIComponent(locale)}`, token, "GET", undefined, signal);
}

/**
 * 頁首鈴鐺的狀態：未讀數（每分鐘與回到分頁時輪詢）與打開浮層時才載入的清單。
 *
 * 輪詢順便把目前的介面語言交給伺服器，Discord 私訊才知道該用哪種語言說話。
 * 已讀是樂觀更新：先把畫面改掉再送出，送失敗也只是下一次輪詢把數字修回來。
 */
export const useNotifications = defineStore("notifications", () => {
  const session = useSession();
  const unread = ref(0);
  const items = ref<CommunityNotice[]>([]);
  const loaded = ref(false);
  const busy = ref(false);
  const failed = ref(false);
  let generation = 0;
  let listRequest = 0;
  let sessionVersion = 0;

  async function token(): Promise<string | null> {
    return session.me ? await session.accessToken() : null;
  }
  function reset() {
    sessionVersion++; generation++; listRequest++;
    unread.value = 0; items.value = []; loaded.value = busy.value = failed.value = false;
  }

  async function refresh(locale: string, load = fetchNotificationSummary): Promise<void> {
    const requestGeneration = ++generation;
    try {
      const t = await token();
      if (!t || requestGeneration !== generation) return;
      const result = await load(t, locale);
      if (requestGeneration === generation) unread.value = result.unread;
    } catch { /* 下一輪再試；鈴鐺上的數字只是提示 */ }
  }
  async function load(locale: string): Promise<void> {
    // Summary polls update the badge, but must not cancel the localized list.
    const request = ++listRequest;
    const requestGeneration = generation;
    busy.value = true;
    failed.value = false;
    try {
      const t = await token();
      if (request !== listRequest) return;
      if (!t) throw new Error("Session unavailable");
      const result = await communityRequest<{ items: CommunityNotice[] }>(`/me/community/notifications?lang=${encodeURIComponent(locale)}`, t);
      if (request !== listRequest) return;
      if (requestGeneration === generation) {
        unread.value = result.items.filter(n => !n.read_at).length;
      } else {
        // A read or a newer summary took precedence while this list was in flight.
        const read = new Map(items.value.map(n => [n.id, n.read_at]));
        for (const n of result.items) n.read_at ??= read.get(n.id) ?? null;
      }
      items.value = orderNotices(result.items);
      loaded.value = true;
    } catch { if (request === listRequest) failed.value = true; }
    finally { if (request === listRequest) busy.value = false; }
  }
  // Keep the full message in the open page even if it falls outside the next 50 after reading.
  async function readLetter(notice: CommunityNotice): Promise<void> {
    if (notice.read_at || notice.kind !== "author_compensation") return;
    // Reopening the bell can replace the list during the POST, even in the same session.
    const version = sessionVersion;
    const current = () => version === sessionVersion
      ? items.value.find(n => n.id === notice.id && n.kind === notice.kind && !n.read_at)
      : undefined;
    const t = await token();
    if (!t || !current()) return;
    await communityRequest("/me/community/notifications/read", t, "POST", { id: notice.id });
    const item = current();
    if (!item) return;
    generation++;
    item.read_at = Date.now();
    unread.value = Math.max(0, unread.value - 1);
    items.value.sort(compareNotices);
  }
  async function read(notice: CommunityNotice): Promise<void> {
    if (notice.read_at) return;
    generation++;
    notice.read_at = Date.now();
    unread.value = Math.max(0, unread.value - 1);
    try { const t = await token(); if (t) await communityRequest("/me/community/notifications/read", t, "POST", { id: notice.id }); } catch { /* 下一次輪詢修正 */ }
  }
  /** Leave for an off-site notice in the same tab once the read mark is sent (or has had a moment to be). */
  async function follow(notice: CommunityNotice): Promise<void> {
    await Promise.race([read(notice), new Promise(resolve => setTimeout(resolve, 800))]);
    leave.to(notice.path);
  }
  async function readAll(): Promise<void> {
    generation++;
    const now = Date.now();
    for (const n of items.value) if (!n.read_at) n.read_at = now;
    items.value.sort(compareNotices);
    unread.value = 0;
    try { const t = await token(); if (t) await communityRequest("/me/community/notifications/read-all", t, "POST"); } catch { /* 同上 */ }
  }

  watch(() => [currentProvider(), session.me?.accountNumId ?? null] as const, () => reset());
  return { unread, items, loaded, busy, failed, refresh, load, read, readLetter, follow, readAll };
});

/** Same-tab navigation off the site; a seam so tests can watch where a notice leads. */
export const leave = { to: (url: string) => { window.location.assign(url); } };

/**
 * Arkolink account notices (account action, appeal result) point at the appeal page on the
 * Arkolink console, an absolute https link; every other notice is a path on this site.
 */
export function isExternalNotice(n: CommunityNotice): boolean {
  return (isEnforcementKind(n.kind) || canAppeal(n)) && /^https:\/\//.test(n.path);
}
/** An entry left out of the event rewards: the way to appeal closes with the deadline or the case. */
const canAppeal = (n: CommunityNotice) => n.kind === "event_award_excluded" && appealOpen(n.extra, Date.now());
/** An unread account or author compensation notice stays on top and carries the warning stripe; once read it is an ordinary notice. */
export function isPinnedNotice(n: CommunityNotice): boolean {
  return (isEnforcementKind(n.kind) || n.kind === "author_compensation" || n.kind === "event_award_excluded") && !n.read_at;
}
function compareNotices(a: CommunityNotice, b: CommunityNotice) {
  return Number(isPinnedNotice(b)) - Number(isPinnedNotice(a)) || b.created_at - a.created_at;
}
export function noticePath(n: CommunityNotice): string {
  return n.kind === "author_compensation" ? "/me/notifications#notice-" + encodeURIComponent(n.id)
    : n.kind === "event_award_excluded" && !isExternalNotice(n) ? (canAppeal(n) ? "/me/notifications" : `/events?editions=${encodeURIComponent(String(n.extra?.event ?? ""))}`)
    : n.path;
}
// Only the addressed member receives the localized text. Render as text, never HTML.
function letterCopy(n: CommunityNotice) {
  const copy = n.extra?.copy as Record<string, { title?: unknown; body?: unknown }> | undefined;
  const text = copy?.[String(i18n.global.locale.value)] ?? copy?.["zh-Hant"];
  return typeof text?.title === "string" && typeof text.body === "string"
    ? { title: text.title, body: text.body } : null;
}
export function orderNotices(list: CommunityNotice[]): CommunityNotice[] {
  return [...list].sort(compareNotices);
}
// Older reviewer deletions used "suspend" with the card number and restore deadline.
function deletionReceipt(extra: CommunityNotice["extra"]) {
  const { action, cardNumber, restoreUntil } = extra ?? {};
  if ((action === "suspend" || action === "deleted") &&
      typeof cardNumber === "number" && Number.isSafeInteger(cardNumber) &&
      typeof restoreUntil === "number" && Number.isFinite(new Date(restoreUntil).getTime())) {
    return { cardNumber, restoreUntil };
  }
  return null;
}

/** The line under the title and the call to action, for notices that have them. */
export function noticeDetail(n: CommunityNotice): { body: string; cta: string } | null {
  const t = i18n.global.t;
  if (n.kind === "author_compensation") return { body: letterCopy(n)?.body ?? "", cta: "" };
  if (n.kind === "card_moderation") {
    const action = n.extra?.action;
    if (!isCardModerationAction(action)) return null;
    const raw = typeof n.extra?.reason === "string" ? n.extra.reason.trim() : "";
    const reason = action === "provider_takedown" && (PROVIDER_TAKEDOWN_REASONS as readonly string[]).includes(raw)
      ? t(`cardModeration.providerReason.${raw}`) : raw;
    const explanation = reason ? t("cardModeration.reason", { reason }) : "";
    const deletion = deletionReceipt(n.extra);
    if (deletion) {
      const { cardNumber, restoreUntil } = deletion;
      const deadline = new Intl.DateTimeFormat(String(i18n.global.locale.value), {
        dateStyle: "medium", timeStyle: "short", ...(action === "deleted" ? { timeZone: "UTC" } : {}),
      }).format(restoreUntil);
      const detail = t("cardModeration.reviewerDeleteDetail", { cardNumber, deadline: action === "deleted" ? deadline + " UTC" : deadline });
      return { body: [explanation, detail].filter(Boolean).join(" "), cta: "" };
    }
    if (action === "deleted") return {body: explanation || t("cardModeration.action.deleted"), cta:""};
    if (action === "made_private" || action === "restored_private" || action === "migrated_private") {
      return {body:[explanation,t("cardModeration.requiresReview")].filter(Boolean).join(" "),cta:t("cardModeration.view")};
    }
    const restored = action === "restore_public" || action === "restore_listing" || action === "provider_restore";
    const appeal = action === "suspend" || action === "provider_takedown";
    const next = restored ? t("cardModeration.restored")
      : appeal ? t(reason ? "cardModeration.appeal" : "cardModeration.appealNoReason") : t("cardModeration.edit");
    const description = explanation || (action === "review_metadata" ? t("cardModeration.metadata") : "");
    return { body: [description,next].filter(Boolean).join(" "),cta:t("cardModeration.view") };
  }
  if (n.kind === "card_report_result") {
    const result = t(n.extra?.result === "upheld" ? "cardReports.result.upheld" : "cardReports.result.dismissed");
    return { body: t("cardReports.noticeBody", { result }), cta: t("cardReports.viewMine") };
  }
  if (n.kind === "enforcement_notice") {
    const deadline = enforcementDeadline(n.extra?.deadline);
    return { body: deadline ? t("enforcement.reason.referral_abuse.notification", { deadline: deadline + t("enforcement.deadlineZone") }) : "", cta: t("enforcement.notification.cta") };
  }
  if (n.kind === "enforcement_result") return { body: t("enforcement.result.notification.body"), cta: "" };
  if (isAwardNotice(n.kind)) return awardDetail(n);
  return null;
}

function awardDetail(n: CommunityNotice): { body: string; cta: string } {
  const t = i18n.global.t, locale = String(i18n.global.locale.value), extra = n.extra ?? {};
  if (n.kind === "event_award") {
    // 金額與單位不斷行
    const named = { card: awardCard(extra, locale), rank: Number(extra.rank), credits: new Intl.NumberFormat(locale).format(Number(extra.credits) || 0) };
    return { body: glueUnits(t(!extra.rank ? "eventAwards.notice.entry.body" : extra.entry ? "eventAwards.notice.won.both" : "eventAwards.notice.won.rank", named)), cta: "" };
  }
  if (n.kind === "event_award_restored") {
    return { body: typeof extra.expectedAt === "number" ? t("eventAwards.notice.restored.body", { date: awardDate(extra.expectedAt, locale) }) : "", cta: "" };
  }
  const reason = awardReason(extra.reason);
  const deadline = typeof extra.deadline === "number" ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(extra.deadline) : "";
  return { body: reason && deadline ? t("eventAwards.notice.excluded.body", { reason, deadline }) : "", cta: isExternalNotice(n) ? t("announcements.appeal") : "" };
}

/** 作者可能有好幾張參賽卡，用寫通知當下的卡名分辨。 */
function awardCard(extra: Record<string, unknown>, locale: string): string {
  const name = reportCardName((extra.names ?? {}) as Record<string, string>, locale);
  return name && quote(locale, name);
}

/** Quote a card name the way each language does; vue-i18n keeps the brackets out of the translations. */
function quote(locale: string, name: string): string {
  if (locale.startsWith("zh")) return `「${name}」`;
  if (locale === "ja") return `『${name}』`;
  return `“${name}”`;
}

export function noticeUpdateNote(n:CommunityNotice):string {
 return n.kind==='followed_work'&&n.extra?.event==='update'&&typeof n.extra.note==='string'?n.extra.note:'';
}

/** One line that says who did what to which card; falls back to the plain kind label when the record carries no detail. */
export function noticeText(n: CommunityNotice): string {
  const t = (key: string, named?: Record<string, unknown>, plural?: number): string => {
    const label = plural !== undefined ? i18n.global.t(key, named ?? {}, plural)
      : named ? i18n.global.t(key, named) : i18n.global.t(key);
    return label === key ? i18n.global.t("notifications.newNotice") : label;
  };
  const locale = String(i18n.global.locale.value);
  if (n.kind === "author_compensation") return letterCopy(n)?.title || t("notifications.newNotice");
  const card = n.card?.name ? quote(locale, n.card.name) : "";
  const actor = n.actor?.name ?? "";
  const extra = n.extra ?? {};
  const count = Number(extra.count ?? 1);
  if (n.kind === 'cover_tag_rule') {
    return count === 1 && card
      ? t('community.noticeText.cover_tag_rule_single', { card })
      : t('community.noticeText.cover_tag_rule_many', { count });
  }
  if (n.kind === "card_moderation") {
    const action = deletionReceipt(n.extra) ? "deleted" : n.extra?.action;
    const names = extra.names as Record<string,string> | undefined;
    const name = names && reportCardName(names,locale);
    return name && isCardModerationAction(action)
      ? t("cardModeration.title", {card:quote(locale,name),action:t(`cardModeration.action.${action}`)})
      : t("community.notices.card_moderation");
  }
  if (n.kind === "card_report_result") return t("cardReports.noticeTitle");
  if (n.kind === "enforcement_notice") return t("enforcement.notification.title");
  if (n.kind === "event_award") return t(extra.rank ? "eventAwards.notice.won" : "eventAwards.notice.entry");
  if (n.kind === "event_award_excluded") return t("eventAwards.notice.excluded", { card: awardCard(extra, locale) });
  if (n.kind === "event_award_restored") return t("eventAwards.notice.restored", { card: awardCard(extra, locale) });
  if (n.kind === "enforcement_result") return t(extra.decision === "revoked" ? "enforcement.result.subject.revoked" : "enforcement.result.subject.maintained");
  if(n.kind==='review_result'&&extra.correction===true){
    const note=noticeNote(extra.note),reward=extra.rewardKept===true;
    const key='community.noticeText.review_corrected'+(!card?'_plain':note?'_note':'')+(reward?'_reward':'');
    return t(key,{card,note});
  }
  if (n.kind === "comment_reply" && actor && card) return t("community.noticeText.comment_reply", { actor, card });
  if (n.kind === "card_comments") return card ? t("community.noticeText.card_comments", { card, count }, count) : t("community.notices.card_comments", { count }, count);
  if(n.kind==='followed_work'&&typeof extra.version==='string')return actor&&card?t('cardUpdate.notice.updateBy',{actor,card}):t('cardUpdate.notice.updatePrivate');
  if (n.kind === "followed_work" && actor && card)
    return t(extra.event === "new" ? "community.noticeText.followed_work_new" : extra.event === "update" ? "community.noticeText.followed_work_update" : "community.noticeText.followed_work", { actor, card });
  if (n.kind === "review_result" && card) {
    const update = extra.kind === "re";
    // 通過並附改進建議：仍是「已通過」，多一句還有地方可以更好（點進結果頁看）
    if (extra.status !== "rejected" && Array.isArray(extra.suggestions) && extra.suggestions.length)
      return t(update ? "reviewV2.author.noticeUpdateApprovedSuggest" : "reviewV2.author.noticeApprovedSuggest", { card });
    if (extra.status !== "rejected") return t(update ? "community.noticeText.review_update_approved" : "community.noticeText.review_approved", { card });
    // 審卡 V2：新的駁回帶理由代碼、不帶審核員的話；說是哪幾項，點進去（結果頁）看怎麼改。認不出任何代碼就照舊
    const reasons = Array.isArray(extra.reasons)
      ? reasonSummary(t, extra.reasons.filter((c): c is string => typeof c === "string"), /^(en|ko)/.test(locale) ? ", " : "、") : "";
    if (reasons) return t(update ? "reviewV2.author.noticeUpdate" : "reviewV2.author.noticeNew", { card, reasons });
    const note = noticeNote(extra.note);
    const key = (update ? "community.noticeText.review_update_rejected" : "community.noticeText.review_rejected") + (note ? "_note" : "");
    return t(key, { card, note });
  }
  if (n.kind === "comment_removed") {
    const reason = noticeNote(extra.reason);
    if (reason && typeof extra.count === 'number') {
      return t('community.noticeText.comment_removed_bulk', { n: new Intl.NumberFormat(locale).format(count), reason });
    }
    if (reason) return t("community.noticeText.comment_removed", { reason });
  }
  if (n.kind === "report_shipped" && typeof extra.title === "string") return t("community.noticeText.report_shipped", { title: extra.title.replace(/[。.]$/, "") });
  if (n.kind === "comment_like" && actor && card)
    return count > 1 ? t("community.noticeText.comment_like_many", { actor, card, others: count - 1 }) : t("community.noticeText.comment_like", { actor, card });
  if (n.kind === "registration_pack" && Number(extra.granted) > 0) return t("community.noticeText.registration_pack", { count: Number(extra.granted) });
  if (n.kind === "campaign_rule_notice") {
    const effectiveAt = Number(extra.effectiveAt);
    if (Number.isSafeInteger(effectiveAt) && effectiveAt > 0) {
      const at = new Intl.DateTimeFormat(locale, {
        timeZone: "Asia/Taipei",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(effectiveAt);
      return t("community.noticeText.campaign_rule_notice", { at });
    }
    return t("community.notices.campaign_rule_notice");
  }
  if (n.kind === "review_reminder" && card) return t("community.noticeText.review_reminder", { card });
  if (n.kind === "review_hold_released") {
    const reason = noticeNote(extra.reason);
    if (actor && card && reason) return t("community.noticeText.review_hold_released", { actor, card, reason });
  }
  if (n.kind === "suki_recall") return extra.variant === "postcard" && card ? t("community.noticeText.suki_postcard", { card }) : t("community.noticeText.suki_hungry");
  return t("community.notices." + n.kind);
}
