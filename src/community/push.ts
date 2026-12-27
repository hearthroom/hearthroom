import {updateNoticeVisibility} from './update-visibility';
import {privateUpdateCopy} from '../../shared/card-update-copy';
import {reviewCorrectionCopy} from '../../shared/review-correction-copy';
import {eligibleNotification} from '../test-accounts';
import { SITE_NAME, siteName } from "../../shared/site-name";
import { buildPushPayload, type PushSubscription } from "@block65/webcrypto-web-push";
import { HttpError, pickLocale, type Env, type Localized } from "../types";
import { memberNsfw } from "../members";
import { updateTitle } from "../updates";
import { noticeNote } from "../../shared/notice-note";
import { enforcementDeadline, isEnforcementKind } from "../../shared/enforcement-notice";
import { awardDate, awardReason, isAwardNotice } from "../../shared/event-awards";

/**
 * 瀏覽器推播。
 *
 * 通知的正本是 community_notifications（由 trigger 寫入）；這裡只負責「有新的就推給訂閱了的
 * 瀏覽器」。派送是拉的：每次會產生通知的請求結尾、以及每小時的排程，都呼叫 dispatchPush 把
 * push_at 還是空的通知推出去。這樣 trigger 不必知道推播存在，推播掛了也只是晚一點收到。
 *
 * 推播內容在這裡組（五語），跟網站上鈴鐺的句子是同一套意思；網站那份在 web/src/locales，
 * 兩邊都改才算改完。Discord 私訊也用 pushLine 這句（經 bridge 的 notification 交給 bot）。
 * 送出去的只有一句話和落點路徑：名字與卡名已經是站內公開資訊。
 */
export const PUSH_LOCALES = ["zh-Hant", "zh-Hans", "en", "ja", "ko"] as const;
export type PushLocale = (typeof PUSH_LOCALES)[number];
export const pushLocale = (value: unknown): PushLocale => (PUSH_LOCALES.includes(value as PushLocale) ? (value as PushLocale) : "zh-Hant");

export function pushConfigured(env: Env): boolean {
  return !!(env.PUSH_VAPID_PUBLIC_KEY && env.PUSH_VAPID_PRIVATE_KEY && env.PUSH_VAPID_SUBJECT);
}

type Row = {
  card_id: string | number | null;
  workshop_id?: string | null;
  card_rating?: string | null;
  workshop_rating?: string | null;
  id: string;
  member_id: string;
  kind: string;
  path: string;
  extra: string | null;
  actor_name: string | null;
  actor_handle: string | null;
  card_names: string | null;
};
type Sub = { id: string; endpoint: string; p256dh: string; auth: string; locale: string | null; failures: number };

const quote = (locale: PushLocale, name: string) => (locale.startsWith("zh") ? `「${name}」` : locale === "ja" ? `『${name}』` : `“${name}”`);
type Copy = {
  title: string; reply: string; replyPlain: string; cardComments: string; cardCommentsMany?: string; cardCommentsPlain: string; work: string; workNew: string; workUpdate: string; workPlain: string;
  approved: string; approvedUpdate: string; rejected: string; rejectedNote: string; rejectedUpdate: string; rejectedUpdateNote: string; reviewPlain: string;
  like: string; likes: string; pack: string; packCount: string; campaignRuleNotice: string; campaignRuleNoticePlain: string; reminder: string; reminderCard: string; holdReleased: string; holdReleasedCard: string; shipped: string; generic: string;
  /** 蘇綺的召回：標題是她的名字，內容是她的口吻 */
  sukiTitle: string; sukiHungry: string; sukiPostcard: string;
  /** 分享活動：只說結果，不提金額與發放方式；理由在活動頁看 */
  share: Record<"share_needs_info" | "share_approved" | "share_rejected" | "share_paid" | "share_queued", string>;
  /** Arkolink 平台的帳號通知：平台口吻（蘇綺不說），標題帶 Arkolink；字照 docs/studio/tasks/2026-10-30-enforcement-notice-appeal/copy.md C、E2 */
  enforcement: { title: string; notice: string; zone: string; maintained: string; revoked: string; result: string };
};
const copy: Record<PushLocale, Copy> = {
  "zh-Hant": {
    title: siteName("zh-Hant"), reply: "{actor} 回覆了你在{card}的留言", replyPlain: "有人回覆你的留言",
    cardComments: "{card}有 {count} 則新評論", cardCommentsPlain: "你的卡片有新評論",
    work: "{actor} 發佈或更新了{card}", workNew: "{actor} 發佈了{card}", workUpdate: "{actor} 更新了{card}", workPlain: "追蹤的作者有新作品或更新",
    approved: "{card}審核通過了", approvedUpdate: "{card}的更新審核通過了",
    rejected: "{card}這次沒有通過審核", rejectedNote: "{card}這次沒有通過審核，審核員說：{note}",
    rejectedUpdate: "{card}的更新這次沒有通過審核", rejectedUpdateNote: "{card}的更新這次沒有通過審核，審核員說：{note}", reviewPlain: "審核結果已更新",
    like: "{actor} 讚了你在{card}的留言", likes: "{actor} 和另外 {others} 人讚了你在{card}的留言",
    pack: "你收到了額外的登記次數", packCount: "你可以在每週額度之外再登記 {count} 次",
    campaignRuleNotice: "創作季自 {at} 起，同一台裝置的帳號共用每週額度，共用電腦可到 Discord 找客服申請獨立額度。",
    campaignRuleNoticePlain: "創作季的每週送審額度將改為同一台裝置共用，共用電腦可到 Discord 找客服申請獨立額度。",
    reminder: "你認領的作品即將到期，請繼續審核或放回待審清單", reminderCard: "你認領的{card}即將到期，請繼續審核或放回待審清單", holdReleased: "你冷凍的卡已由其他審核員解凍", holdReleasedCard: "{actor} 解除了你對{card}的冷凍，理由：{reason}",
    shipped: "你回報的事已經處理好了：{title}", generic: "有新的通知",
    sukiTitle: "蘇綺", sukiHungry: "肚子餓了……今晚講一個故事給我聽好不好？", sukiPostcard: "我去{card}的世界逛了一圈，那邊的人在問你什麼時候回去～",
    share: { share_needs_info: "你的分享申請需要補充資料", share_approved: "你的分享申請通過了", share_rejected: "你的分享申請沒有通過", share_paid: "分享獎勵已入帳", share_queued: "分享獎勵排隊發放中" },
    enforcement: { title: "Arkolink 帳號處置通知", notice: "你的推薦碼出現異常，我們已採取處置。{deadline}前可以申訴。", zone: "（台北時間）", maintained: "申訴結果：維持原處置", revoked: "申訴結果：處置已撤銷", result: "點開查看我們的回覆。" },
  },
  "zh-Hans": {
    title: siteName("zh-Hans"), reply: "{actor} 回复了你在{card}的评论", replyPlain: "有人回复你的评论",
    cardComments: "{card}有 {count} 条新评论", cardCommentsPlain: "你的卡片有新评论",
    work: "{actor} 发布或更新了{card}", workNew: "{actor} 发布了{card}", workUpdate: "{actor} 更新了{card}", workPlain: "关注的作者有新作品或更新",
    approved: "{card}审核通过了", approvedUpdate: "{card}的更新审核通过了",
    rejected: "{card}这次没有通过审核", rejectedNote: "{card}这次没有通过审核，审核员说：{note}",
    rejectedUpdate: "{card}的更新这次没有通过审核", rejectedUpdateNote: "{card}的更新这次没有通过审核，审核员说：{note}", reviewPlain: "审核结果已更新",
    like: "{actor} 点赞了你在{card}的评论", likes: "{actor} 和另外 {others} 人点赞了你在{card}的评论",
    pack: "你收到了额外的登记次数", packCount: "你可以在每周额度之外再登记 {count} 次",
    campaignRuleNotice: "创作季自 {at} 起，同一台设备的账号共用每周额度，共用电脑可到 Discord 找客服申请独立额度。",
    campaignRuleNoticePlain: "创作季的每周提交额度将改为同一台设备共用，共用电脑可到 Discord 找客服申请独立额度。",
    reminder: "你认领的作品即将到期，请继续审核或放回待审列表", reminderCard: "你认领的{card}即将到期，请继续审核或放回待审列表", holdReleased: "你冻结的卡已由其他审核员解冻", holdReleasedCard: "{actor} 解除了你对{card}的冻结，理由：{reason}",
    shipped: "你反馈的事已经处理好了：{title}", generic: "有新的通知",
    sukiTitle: "苏绮", sukiHungry: "肚子饿了……今晚讲一个故事给我听好不好？", sukiPostcard: "我去{card}的世界逛了一圈，那边的人在问你什么时候回去～",
    share: { share_needs_info: "你的分享申请需要补充资料", share_approved: "你的分享申请通过了", share_rejected: "你的分享申请没有通过", share_paid: "分享奖励已到账", share_queued: "分享奖励排队发放中" },
    enforcement: { title: "Arkolink 账号处置通知", notice: "你的推荐码出现异常，我们已采取处置。{deadline}前可以申诉。", zone: "（北京时间）", maintained: "申诉结果：维持原处置", revoked: "申诉结果：处置已撤销", result: "点开查看我们的回复。" },
  },
  en: {
    title: SITE_NAME, reply: "{actor} replied to your comment on {card}", replyPlain: "Someone replied to your comment",
    cardComments: "{card} has {count} new comment", cardCommentsMany: "{card} has {count} new comments", cardCommentsPlain: "Your card has new comments",
    work: "{actor} published or updated {card}", workNew: "{actor} published {card}", workUpdate: "{actor} updated {card}", workPlain: "An author you follow published or updated a work",
    approved: "{card} passed review", approvedUpdate: "Your update to {card} passed review",
    rejected: "{card} did not pass review this time", rejectedNote: "{card} did not pass review this time. The reviewer wrote: {note}",
    rejectedUpdate: "Your update to {card} did not pass review this time", rejectedUpdateNote: "Your update to {card} did not pass review this time. The reviewer wrote: {note}", reviewPlain: "Your review result was updated",
    like: "{actor} liked your comment on {card}", likes: "{actor} and {others} others liked your comment on {card}",
    pack: "You received extra listings", packCount: "You can now list {count} more beyond your weekly quota",
    campaignRuleNotice: "From {at}, accounts on the same device share the Creator Season weekly limit; if you share a computer, contact support on Discord for a separate limit.",
    campaignRuleNoticePlain: "Accounts on the same device will share the Creator Season weekly limit; if you share a computer, contact support on Discord for a separate limit.",
    reminder: "Your review claim expires soon. Continue reviewing or release it to the queue.", reminderCard: "Your claim on {card} expires soon. Continue reviewing or release it to the queue.", holdReleased: "Another reviewer released your hold on a card.", holdReleasedCard: "{actor} released your hold on {card}. Reason: {reason}",
    shipped: "What you reported is now live: {title}", generic: "You have a new notification",
    sukiTitle: "Suki", sukiHungry: "I'm hungry… tell me a story tonight?", sukiPostcard: "I took a trip into the world of {card}. Everyone there is asking when you'll be back~",
    share: { share_needs_info: "Your share submission needs more information", share_approved: "Your share submission was approved", share_rejected: "Your share submission was not approved", share_paid: "Your share reward has arrived", share_queued: "Your share reward is in the queue" },
    enforcement: { title: "Arkolink account action notice", notice: "We found unusual activity on your referral code and took action. You can appeal until {deadline}.", zone: " (UTC+8)", maintained: "Appeal result: the action stands", revoked: "Appeal result: the action was withdrawn", result: "Open to read our reply." },
  },
  ja: {
    title: SITE_NAME, reply: "{actor} さんが{card}へのコメントに返信しました", replyPlain: "コメントに返信がありました",
    cardComments: "{card}に新しいコメントが {count} 件あります", cardCommentsPlain: "カードに新しいコメントがあります",
    work: "{actor} さんが{card}を公開・更新しました", workNew: "{actor} さんが{card}を公開しました", workUpdate: "{actor} さんが{card}を更新しました", workPlain: "フォロー中の作者が作品を公開・更新しました",
    approved: "{card}が審査を通過しました", approvedUpdate: "{card}の更新が審査を通過しました",
    rejected: "{card}は今回審査を通過しませんでした", rejectedNote: "{card}は今回審査を通過しませんでした。審査担当者のコメント：{note}",
    rejectedUpdate: "{card}の更新は今回審査を通過しませんでした", rejectedUpdateNote: "{card}の更新は今回審査を通過しませんでした。審査担当者のコメント：{note}", reviewPlain: "審査結果が更新されました",
    like: "{actor} さんが{card}へのコメントにいいねしました", likes: "{actor} さんと他 {others} 人が{card}へのコメントにいいねしました",
    pack: "追加の掲載枠を受け取りました", packCount: "週ごとの枠とは別に、あと {count} 件掲載できるようになりました",
    campaignRuleNotice: "創作シーズンは{at}より、同じ端末のアカウント間で週の提出枠を共有します。共有パソコンの方は Discord のサポートで個別枠を申請できます。",
    campaignRuleNoticePlain: "創作シーズンでは、同じ端末のアカウント間で週の提出枠を共有します。共有パソコンの方は Discord のサポートで個別枠を申請できます。",
    reminder: "担当の有効期限が近づいています。審査を続けるか、一覧に戻してください。", reminderCard: "担当中の{card}の有効期限が近づいています。審査を続けるか、一覧に戻してください。", holdReleased: "あなたが保留にしたカードは、他の審査員が保留を解除しました。", holdReleasedCard: "{actor} さんが{card}の保留を解除しました。理由：{reason}",
    shipped: "ご報告いただいた件が反映されました：{title}", generic: "新しいお知らせがあります",
    sukiTitle: "スキ", sukiHungry: "おなかすいた……今夜、お話ひとつ聞かせてくれる？", sukiPostcard: "{card}の世界をひとまわりしてきたよ。みんな、あなたはいつ戻るのって聞いてた～",
    share: { share_needs_info: "シェアの申請に追加の情報が必要です", share_approved: "シェアの申請が承認されました", share_rejected: "シェアの申請は承認されませんでした", share_paid: "シェア特典が付与されました", share_queued: "シェア特典は順番待ちです" },
    enforcement: { title: "Arkolink アカウント対応のお知らせ", notice: "紹介コードに異常が見つかり、対応を行いました。{deadline}まで異議を申し立てられます。", zone: "（UTC+8）", maintained: "異議申し立ての結果：対応は維持されます", revoked: "異議申し立ての結果：対応を取り消しました", result: "タップして回答を確認できます。" },
  },
  ko: {
    title: SITE_NAME, reply: "{actor} 님이 {card}에 남긴 내 댓글에 답글을 달았습니다", replyPlain: "내 댓글에 답글이 달렸습니다",
    cardComments: "{card}에 새 댓글이 {count}개 달렸습니다", cardCommentsPlain: "내 카드에 새 댓글이 달렸습니다",
    work: "{actor} 님이 {card}을(를) 공개하거나 업데이트했습니다", workNew: "{actor} 님이 {card}을(를) 공개했습니다", workUpdate: "{actor} 님이 {card}을(를) 업데이트했습니다", workPlain: "팔로우하는 작가가 작품을 공개하거나 업데이트했습니다",
    approved: "{card}이(가) 심사를 통과했습니다", approvedUpdate: "{card}의 업데이트가 심사를 통과했습니다",
    rejected: "{card}이(가) 이번 심사를 통과하지 못했습니다", rejectedNote: "{card}이(가) 이번 심사를 통과하지 못했습니다. 검토자 의견: {note}",
    rejectedUpdate: "{card}의 업데이트가 이번 심사를 통과하지 못했습니다", rejectedUpdateNote: "{card}의 업데이트가 이번 심사를 통과하지 못했습니다. 검토자 의견: {note}", reviewPlain: "심사 결과가 업데이트되었습니다",
    like: "{actor} 님이 {card}에 남긴 내 댓글을 좋아합니다", likes: "{actor} 님 외 {others}명이 {card}에 남긴 내 댓글을 좋아합니다",
    pack: "추가 등록 횟수를 받았습니다", packCount: "주간 한도와 별도로 {count}번 더 등록할 수 있습니다",
    campaignRuleNotice: "창작 시즌은 {at}부터 같은 기기의 계정이 주간 제출 한도를 함께 써요. 공용 컴퓨터를 쓴다면 Discord 고객지원에 별도 한도를 신청할 수 있어요.",
    campaignRuleNoticePlain: "창작 시즌에서는 같은 기기의 계정이 주간 제출 한도를 함께 써요. 공용 컴퓨터를 쓴다면 Discord 고객지원에 별도 한도를 신청할 수 있어요.",
    reminder: "검토 담당 시간이 곧 만료됩니다. 검토를 계속하거나 대기 목록으로 돌려보내세요.", reminderCard: "담당한 {card}의 검토 시간이 곧 만료됩니다. 검토를 계속하거나 대기 목록으로 돌려보내세요.", holdReleased: "내가 보류한 카드의 보류를 다른 심사자가 해제했습니다.", holdReleasedCard: "{actor} 님이 {card}의 보류를 해제했습니다. 사유: {reason}",
    shipped: "제보하신 내용이 반영되었습니다: {title}", generic: "새 알림이 있습니다",
    sukiTitle: "스키", sukiHungry: "배고파… 오늘 밤에 이야기 하나 들려줄래?", sukiPostcard: "{card}의 세계에 잠깐 다녀왔어. 다들 너 언제 돌아오냐고 묻더라~",
    share: { share_needs_info: "공유 신청에 추가 자료가 필요해요", share_approved: "공유 신청이 승인되었어요", share_rejected: "공유 신청이 승인되지 않았어요", share_paid: "공유 보상이 지급되었어요", share_queued: "공유 보상이 지급 대기 중이에요" },
    enforcement: { title: "Arkolink 계정 조치 안내", notice: "추천 코드에서 이상 징후를 발견해 조치했어요. {deadline}까지 이의를 신청할 수 있어요.", zone: " (UTC+8)", maintained: "이의 신청 결과: 조치 유지", revoked: "이의 신청 결과: 조치 취소", result: "눌러서 답변을 확인하세요." },
  },
};
/** 活動獎勵的三種通知；網站那份是 web/src/locales 的 eventAwards.notice.*，字相同。 */
const awardCopy: Record<PushLocale, Record<"won" | "wonBoth" | "wonRank" | "entry" | "entryBody" | "excluded" | "excludedBody" | "restored" | "restoredBody", string>> = {
  "zh-Hant": { won: "聖誕活動得獎", wonBoth: "你的參賽卡{card}拿到第 {rank} 名，含參賽獎共獲得 {credits} 積分。", wonRank: "你的參賽卡{card}拿到第 {rank} 名，獲得 {credits} 積分。", entry: "聖誕活動參賽獎", entryBody: "你的參賽卡{card}獲得 {credits} 積分。", excluded: "參賽卡{card}不列入聖誕活動獎勵", excludedBody: "原因：{reason}。如需申訴，請在 {deadline} 前到 Discord 聯絡團隊。", restored: "參賽卡{card}已恢復列入聖誕活動名單", restoredBody: "結果預計 {date} 公布。" },
  "zh-Hans": { won: "圣诞活动获奖", wonBoth: "你的参赛卡{card}拿到第 {rank} 名，含参赛奖共获得 {credits} 积分。", wonRank: "你的参赛卡{card}拿到第 {rank} 名，获得 {credits} 积分。", entry: "圣诞活动参赛奖", entryBody: "你的参赛卡{card}获得 {credits} 积分。", excluded: "参赛卡{card}不列入圣诞活动奖励", excludedBody: "原因：{reason}。如需申诉，请在 {deadline} 前到 Discord 联系团队。", restored: "参赛卡{card}已恢复列入圣诞活动名单", restoredBody: "结果预计 {date} 公布。" },
  "en": { won: "Christmas event award", wonBoth: "Your entry {card} placed #{rank} and earned {credits} credits, including the entry reward.", wonRank: "Your entry {card} placed #{rank} and earned {credits} credits.", entry: "Christmas event entry reward", entryBody: "Your entry {card} earned {credits} credits.", excluded: "Your entry {card} was removed from Christmas event rewards", excludedBody: "Reason: {reason}. To appeal, contact the team on Discord before {deadline}.", restored: "Your entry {card} is back in the Christmas event", restoredBody: "Results are expected on {date}." },
  "ja": { won: "クリスマスイベント入賞", wonBoth: "エントリーした{card}が{rank}位になりました。参加賞を含めて {credits} ポイントを獲得しました。", wonRank: "エントリーした{card}が{rank}位になり、{credits} ポイントを獲得しました。", entry: "クリスマスイベント参加賞", entryBody: "エントリーした{card}に {credits} ポイントが贈られました。", excluded: "{card}がクリスマスイベントの報酬の対象外になりました", excludedBody: "理由：{reason}。異議がある場合は、{deadline}までに Discord で運営にご連絡ください。", restored: "{card}がクリスマスイベントの対象に戻りました", restoredBody: "結果は{date}に発表予定です。" },
  "ko": { won: "크리스마스 이벤트 수상", wonBoth: "참가 카드 {card}의 순위는 {rank}위예요. 참가상을 포함해 {credits}포인트를 받았어요.", wonRank: "참가 카드 {card}의 순위는 {rank}위예요. {credits}포인트를 받았어요.", entry: "크리스마스 이벤트 참가상", entryBody: "참가 카드 {card}의 참가상으로 {credits}포인트를 받았어요.", excluded: "{card} 카드가 크리스마스 이벤트 보상에서 제외됐어요", excludedBody: "사유: {reason}. 이의가 있으면 {deadline}까지 Discord에서 운영팀에 문의해 주세요.", restored: "{card} 카드가 크리스마스 이벤트 명단에 다시 올랐어요", restoredBody: "결과는 {date}에 발표할 예정이에요." },
};
const awardCard = (extra: Record<string, unknown>, locale: PushLocale) => { const name = pickLocale((extra.names ?? {}) as Localized, locale); return name ? quote(locale, name) : ""; };
const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? ""));
/** The browser notification's title: the site name, except where someone else is speaking (Suki, the Arkolink platform). */
export function pushTitle(row: Pick<Row, "kind" | "extra">, locale: PushLocale): string {
  const c = copy[locale];
  if (row.kind === "suki_recall") return c.sukiTitle;
  if (row.kind === "enforcement_notice") return c.enforcement.title;
  if (isAwardNotice(row.kind)) {
    const award = awardCopy[locale];
    const extra = row.extra ? (JSON.parse(row.extra) as Record<string, unknown>) : {};
    if (row.kind !== "event_award") return fill(row.kind === "event_award_excluded" ? award.excluded : award.restored, { card: awardCard(extra, locale) });
    return extra.rank ? award.won : award.entry;
  }
  if (row.kind === "enforcement_result") {
    const extra = row.extra ? (JSON.parse(row.extra) as Record<string, unknown>) : {};
    return extra.decision === "revoked" ? c.enforcement.revoked : c.enforcement.maintained;
  }
  return c.title;
}
/** The sentence a browser notification and a Discord DM show; mirrors noticeText on the website. */
export function pushLine(row: Pick<Row, "kind" | "extra" | "actor_name" | "actor_handle" | "card_names">, locale: PushLocale): string {
  const c = copy[locale];
  const extra = row.extra ? (JSON.parse(row.extra) as Record<string, unknown>) : {};
  const actor = row.actor_name || row.actor_handle || "";
  const card = row.card_names ? quote(locale, pickLocale(JSON.parse(row.card_names) as Localized, locale)) : "";
  const count = Number(extra.count ?? 1);
  if (row.kind === "comment_reply") return actor && card ? fill(c.reply, { actor, card }) : c.replyPlain;
  if (row.kind === "card_comments") return card ? fill(c.cardCommentsMany && count > 1 ? c.cardCommentsMany : c.cardComments, { card, count }) : c.cardCommentsPlain;
  if (row.kind === "followed_work") {
    if (!actor || !card) return typeof extra.version==='string'?privateUpdateCopy[locale]:c.workPlain;
    return fill(extra.event === "new" ? c.workNew : extra.event === "update" ? c.workUpdate : c.work, { actor, card }) + (extra.event === "update" && typeof extra.note === "string" ? "\n" + extra.note : "");
  }
  if (row.kind === "review_result") {
    if(extra.correction===true){
      const corrected=reviewCorrectionCopy[locale],note=noticeNote(extra.note),reward=extra.rewardKept===true;
      return fill(!card?reward?corrected.correctedPlainReward:corrected.correctedPlain:note?reward?corrected.correctedNoteReward:corrected.correctedNote:reward?corrected.correctedReward:corrected.corrected,{card,note});
    }
    if (!card) return c.reviewPlain;
    const update = extra.kind === "re";
    if (extra.status !== "rejected") return fill(update ? c.approvedUpdate : c.approved, { card });
    // 審卡 V2 的駁回帶理由代碼：推播與私訊只說沒通過，理由與改法在點進去的結果頁（網站鈴鐺另外列理由名稱）
    const note = Array.isArray(extra.reasons) && extra.reasons.length ? "" : noticeNote(extra.note);
    return fill(note ? (update ? c.rejectedUpdateNote : c.rejectedNote) : update ? c.rejectedUpdate : c.rejected, { card, note });
  }
  if (Object.hasOwn(c.share, row.kind)) return c.share[row.kind as keyof Copy["share"]];
  if (row.kind === "enforcement_notice") {
    const deadline = enforcementDeadline(extra.deadline);
    return deadline ? fill(c.enforcement.notice, { deadline: deadline + c.enforcement.zone }) : c.enforcement.title;
  }
  if (row.kind === "enforcement_result") return c.enforcement.result;
  if (isAwardNotice(row.kind)) {
    const award = awardCopy[locale];
    const values = {
      card: awardCard(extra, locale), rank: Number(extra.rank), credits: new Intl.NumberFormat(locale).format(Number(extra.credits) || 0), reason: awardReason(extra.reason),
      // 送到手機與 Discord 時不知道讀者的時區，寫明是哪裡的時間。
      deadline: typeof extra.deadline === "number" ? enforcementDeadline(new Date(extra.deadline).toISOString()) + c.enforcement.zone : "",
      date: typeof extra.expectedAt === "number" ? awardDate(extra.expectedAt, locale) : "",
    };
    if (row.kind === "event_award_excluded") return values.reason && values.deadline ? fill(award.excludedBody, values) : fill(award.excluded, values);
    if (row.kind === "event_award_restored") return values.date ? fill(award.restoredBody, values) : fill(award.restored, values);
    return fill(!extra.rank ? award.entryBody : extra.entry ? award.wonBoth : award.wonRank, values);
  }
  if (row.kind === "suki_recall") return extra.variant === "postcard" && card ? fill(c.sukiPostcard, { card }) : c.sukiHungry;
  if (row.kind === "comment_like" && actor && card) return count > 1 ? fill(c.likes, { actor, card, others: count - 1 }) : fill(c.like, { actor, card });
  if (row.kind === "registration_pack") return Number(extra.granted) > 0 ? fill(c.packCount, { count: Number(extra.granted) }) : c.pack;
  if (row.kind === "campaign_rule_notice") {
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
      return fill(c.campaignRuleNotice, { at });
    }
    return c.campaignRuleNoticePlain;
  }
  if (row.kind === "review_hold_released") {
    const reason = noticeNote(extra.reason);
    return actor && card && reason ? fill(c.holdReleasedCard, { actor, card, reason }) : c.holdReleased;
  }
  if (row.kind === "review_reminder") return card ? fill(c.reminderCard, { card }) : c.reminder;
  if (row.kind === "report_shipped" && typeof extra.entry === "string") {
    const title = updateTitle(extra.entry, locale);
    if (title) return fill(c.shipped, { title: title.replace(/[。.]$/, "") });
  }
  const ws = typeof extra.workshopName === "string" && extra.workshopName.trim() ? quote(locale, extra.workshopName.trim()) : "";

  return c.generic;
}

export async function saveSubscription(env: Env, member: string, input: Record<string, unknown>): Promise<void> {
  const keys = (input.keys ?? {}) as Record<string, unknown>;
  const endpoint = typeof input.endpoint === "string" ? input.endpoint : "";
  if (!/^https:\/\/[^\s]{1,2000}$/.test(endpoint) || typeof keys.p256dh !== "string" || typeof keys.auth !== "string" || !/^[A-Za-z0-9_-]{80,100}$/.test(keys.p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(keys.auth))
    throw new HttpError(400, "community_input");
  const locale = PUSH_LOCALES.includes(input.locale as PushLocale) ? (input.locale as string) : null;
  // A browser re-subscribing (or another member signing in on the same browser) replaces the old owner of that endpoint.
  await env.DB.prepare(
    "INSERT INTO push_subscriptions(member_id,endpoint,p256dh,auth,locale,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET member_id=excluded.member_id,p256dh=excluded.p256dh,auth=excluded.auth,locale=COALESCE(excluded.locale,push_subscriptions.locale),failures=0",
  ).bind(member, endpoint, keys.p256dh, keys.auth, locale, Date.now()).run();
}
export async function removeSubscription(env: Env, member: string, endpoint: unknown): Promise<void> {
  if (typeof endpoint !== "string") throw new HttpError(400, "community_input");
  await env.DB.prepare("DELETE FROM push_subscriptions WHERE member_id=? AND endpoint=?").bind(member, endpoint).run();
}
export async function hasSubscription(env: Env, member: string, endpoint: unknown): Promise<boolean> {
  if (typeof endpoint !== "string") return false;
  return !!(await env.DB.prepare("SELECT 1 FROM push_subscriptions WHERE member_id=? AND endpoint=?").bind(member, endpoint).first());
}

export type PushSender = (sub: PushSubscription, data: { title: string; body: string; path: string; tag: string }, env: Env) => Promise<number>;
/** Encrypts and posts one message; returns the push service's status code. */
export const sendWebPush: PushSender = async (sub, data, env) => {
  const payload = await buildPushPayload({ data, options: { ttl: 86400, urgency: "normal", topic: data.tag.slice(0, 32) } }, sub, {
    subject: env.PUSH_VAPID_SUBJECT,
    publicKey: env.PUSH_VAPID_PUBLIC_KEY,
    privateKey: env.PUSH_VAPID_PRIVATE_KEY,
  });
  const res = await fetch(sub.endpoint, payload);
  return res.status;
};

const MAX_FAILURES = 5;
/**
 * Push every notification nobody has pushed yet to its member's subscribed browsers.
 * Gone subscriptions (404/410) are dropped at once; other failures count up and the
 * subscription is dropped after MAX_FAILURES in a row. Returns how many messages went out.
 */
export async function dispatchPush(env: Env, send: PushSender = sendWebPush): Promise<number> {
  if (!pushConfigured(env)) return 0;
  const now = Date.now();
  const rows = (
    await env.DB.prepare(
      `SELECT n.id,n.member_id,n.kind,n.path,n.extra,n.card_id,n.workshop_id,a.display_name AS actor_name,a.handle AS actor_handle,c.names AS card_names,COALESCE(c.rating,wc.rating) AS card_rating,w.rating AS workshop_rating
       FROM community_notifications n LEFT JOIN members a ON a.id=n.actor_id LEFT JOIN cards c ON c.id=n.card_id LEFT JOIN workshops w ON w.id=n.workshop_id LEFT JOIN cards wc ON wc.id=w.card_id
       WHERE ${eligibleNotification()} AND n.push_at IS NULL AND n.created_at>? AND EXISTS(SELECT 1 FROM push_subscriptions s WHERE s.member_id=n.member_id)
       ORDER BY n.created_at LIMIT 40`,
    ).bind(now - 86400000).all<Row>()
  ).results;
  // Everything else without a subscriber is settled in one statement so the index stays small.
  await env.DB.prepare("UPDATE community_notifications SET push_at=? WHERE push_at IS NULL AND created_at<=? AND NOT EXISTS(SELECT 1 FROM push_subscriptions s WHERE s.member_id=community_notifications.member_id)").bind(now, now).run();
  const visibility=await updateNoticeVisibility(env,rows);
  let sent = 0;
  for (const row of rows) {
    if ((row.workshop_id || row.kind.startsWith("workshop_")) && (row.workshop_rating === "R" || row.card_rating === "R")) {
      const nsfw = await memberNsfw(env.DB, row.member_id);
      const blockedByRegion = nsfw.countryRegion === "CN";
      const blockedPublicAdult =
        row.kind.startsWith('workshop_') &&
        (!nsfw.showNsfw || !nsfw.ageVerifiedAt || !nsfw.adultConsent);
      if (blockedByRegion || blockedPublicAdult) {
        await env.DB.prepare("UPDATE community_notifications SET push_at=? WHERE id=?").bind(now, row.id).run();
        continue;
      }
    }
    if(visibility.newIds.has(row.id)&&!visibility.reachable.has(row.id)){
      if(!visibility.unavailable)await env.DB.prepare('UPDATE community_notifications SET push_at=? WHERE id=?').bind(now,row.id).run();
      continue;
    }
    if(visibility.newIds.has(row.id)&&!visibility.readable.has(row.id))row.card_names=null;
    const subs = (await env.DB.prepare("SELECT id,endpoint,p256dh,auth,locale,failures FROM push_subscriptions WHERE member_id=?").bind(row.member_id).all<Sub>()).results;
    // A platform account notice links off-site (the Arkolink console); the push opens the notification list, where it sits on top.
    const site = row.path.startsWith("/") ? row.path : isEnforcementKind(row.kind) || isAwardNotice(row.kind) ? "/me/notifications" : "/me/community";
    for (const sub of subs) {
      const locale = pushLocale(sub.locale);
      let status = 0;
      try {
        status = await send({ endpoint: sub.endpoint, expirationTime: null, keys: { p256dh: sub.p256dh, auth: sub.auth } }, { title: pushTitle(row, locale), body: pushLine(row, locale), path: site, tag: row.id }, env);
      } catch { status = 0; }
      if (status >= 200 && status < 300) {
        sent++;
        await env.DB.prepare("UPDATE push_subscriptions SET last_ok=?,failures=0 WHERE id=?").bind(now, sub.id).run();
      } else if (status === 404 || status === 410 || sub.failures + 1 >= MAX_FAILURES) {
        await env.DB.prepare("DELETE FROM push_subscriptions WHERE id=?").bind(sub.id).run();
      } else {
        await env.DB.prepare("UPDATE push_subscriptions SET failures=failures+1 WHERE id=?").bind(sub.id).run();
      }
    }
    await env.DB.prepare("UPDATE community_notifications SET push_at=? WHERE id=?").bind(now, row.id).run();
  }
  return sent;
}

/** Hook for request handlers that just created notifications: push after the response goes out. */
export function queuePush(c: { env: Env; executionCtx: { waitUntil(p: Promise<unknown>): void } }): void {
  if (!pushConfigured(c.env)) return;
  c.executionCtx.waitUntil(dispatchPush(c.env).catch(() => { console.warn("push dispatch unavailable"); }));
}
