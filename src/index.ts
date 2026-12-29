import { providerModerationWebhook } from './card-moderation-webhook';
import { deliverCardReportAlerts } from "./card-report-alerts";
import { evaluateRoomAnomalyAlerts, RoomTelemetryEntrypoint } from "./room-alerts";
import { deliverNewRoomReportAlerts, deliverRoomReportDeadlineAlerts } from "./room-report-alerts";
export { RoomTelemetryEntrypoint };
export { MetricsCollector } from "./metrics-collector";
import { moderationCaseViewRoutes } from "./moderation-case-view";
import { moderationProposalRoutes, proposalById, proposalForCard, reconcileModerationProposals } from "./moderation-proposals";
import { reviewerNames } from "./reviewer-name";
import { moderationV2Enabled, moderationVisibilityEnabled } from "./moderation-v2";
import { cardReportRoutes } from "./card-report-routes";
import { createMemberBlockRoutes } from "./member-block-routes";
import { createRoomReportRoutes } from "./room-report-routes";
import { roomModerationRoutes } from "./room-moderation-routes";
import { roomAvatar } from "./room-avatar";
import { backfillRoomReportShortCodes, purgeExpiredRoomReportData } from "./room-reports";
import { markCardReportsOverdue } from "./card-reports";
import { CHAT_BODY_MISSING, chatBodyObservation } from "../shared/chat-body-observation";
import { nextRankOutageExpiry, rankOutageExposureKey, type RankOutageExposure } from './rank-outage-exposure';
import { reopenMetadataView, stageReopenMetadata, cardForReopen } from "./review-reopen-metadata";
import { isSiteNoticeId, SITE_NOTICE_ACTIONS, SITE_NOTICE_PATH } from "../shared/site-notice";
import { siteNoticeResponse } from "./site-notice";
import { chatDraftRestoreReason } from "../shared/chat-draft-restore";
import { cardMicrophoneEvent } from "../shared/card-microphone";
import { stageWayBack } from "../shared/stage-way-back";
import { isRatingClaimActive } from "./rating-correction";
import {setCardCommentPin} from './card-comment-pin';
import {parseCountryRegion, updateCountryRegion} from './country-region';
import { promoCampaign, promoRoutes } from './promo-attribution';
import {viewerCountryRegion, assertRegionCard, viewerAllowsAdultContent, viewerDiscoveryAccess, normalizeHiddenTags, confirmAdult} from './members';
import { cardRewardMaintenance } from "./card-reward-service";
import {readOwnCardView,suspendedWork} from './card-owner-view';
import { lengthExemptionRoutes } from './review-length-exemption-routes';
import { reviewLengthExemptForCard } from './review-length-exemption';
import { reviewLength } from './review-length';
import {spendLeaderboardRoutes} from './spend-leaderboard';
import {workshopRoutes} from './workshop-routes';
import {commentWorkshopAt, drainProviderWorkshopOutbox, WORKSHOP_OUTBOX_MINUTE_BATCH} from './workshop';
import type { RankWindow } from '../shared/rank-honors';
import {allCardHonors} from './rank-honors';
import {rankMaintenance,rankPaymentMaintenance,RANK_CRON,RANK_RETRY_CRON} from './rank-maintenance';
import { BOARD_QUERY_KEYS, LANDING_AT_ROOT } from "../shared/landing-switch";
import { aboutPlan, landingHeadOf, landingRootPage } from "./landing-ssr";
import { landingPosts } from "./landing-posts";
import { landingUpdates } from "./landing-updates";
import { LANDING_EDGE_TTL, landingEdgeKey, landingShowcase, refreshLandingList } from "./landing";
import {RANK_OUTAGES,RANK_DURATION,NOV_20_COMPENSATION_DEPLOYED_AT,nov20RankExtension,type RankOutage} from './rank-settlement';
import {badgeStatsMaintenance} from './badge-stats';
import {annualBoard,isAnnualYear} from './annual-honors';
import {badgeRewardMaintenance} from './community/badge-rewards';
import {achievementBoard,currentMonth,monthRange,refreshAchievementBoards} from './community/achievement-board';
import {annualYearOf} from '../shared/annual-honors';
import {badgeStatsBackfill} from './badge-stats-backfill';
import {reviewPlayAccessRoutes} from './review-play-access';
import {reviewVersionStatesRoutes} from './review-version-states';
import {enforcementNoticeRoutes} from './enforcement-notices';
import { maintenanceResponse, readMaintenance } from './maintenance';
import { aggregateProofPeriod, isPublicCatalogMutation, refreshScheduledAggregateProof } from './scheduled-aggregate-proof';
import { maintainCatalogCounts, tryProjectedCatalogCounts, tryProjectedTopTags } from './public-catalog-counts';
import {qaAccountControlRoutes} from './qa-account-control';
import {qaSessionHint} from './test-accounts';
import {applyQAIdentity} from './members';
import { HEAT_CRON, syncHeat } from "./heat";
import { transferGateRoutes, isTransferHeld } from './draft-transfer-gate';
import { syncCardQualityPlay } from './card-quality-play-sync';
import { edgeRequest } from './client-ip';
import { type PinSaveStep, invalidPinOrder, parsePinOrder, pinAction, profilePins, readPins, savePins } from "./author-card-pins";
import { bumpOp, bumpApiProxy, failureRoute, refreshRewardBacklog } from './ops-metrics';
import { bindMetricsDb, collectorFor, flushMetricsWithRetry, parseMetricsFlushMs } from './metrics-buffer';
import { apiProxyRequestPath, proxyApi } from './api-proxy';
import { roomAiReady } from './room-ai-open';
import { createRoomEntryRoutes, newRoomCode } from './room-entry';
import { roomBlockBridge, roomReportBridge } from './room-bridges';
import { bindRoomMembership, roomCards, roomsOf } from './room-cards';
import { reviewActiveRooms } from './room-sweep';
import { roomVersionRoutes, sweepExpiredRoomCardVersions } from './room-version';
import { accountAuthRoutes, accountAuthMaintenance, canReadSiteSession, siteSessionCookie, siteSessionIdentity, syncNickname } from './account-auth';
import { PROVIDER_ENVELOPE_PATH, providerEnvelopeRoutes } from './credential-envelope-cutover';
import { CREDENTIAL_MOVE_CRON, runCredentialMove } from './credential-move';
import { snapshot } from './snapshot-cache';
import { readCardQuality } from './card-quality';
import { backfillCardQualityLengths } from './card-quality-backfill';
import { cardEntry, accessLink, linkPreview } from './card-link';
import { AUTHOR_SHARED_STATE_PATH, cardStateRoutes } from './card-state-routes';
import { boardKey, discoveryCacheKey, listResponseCacheTtl, publicResponseCacheTtl, readBoardCache, readOrFillDiscoveryCache, supportsSharedFirstScreen, verifiedListKey, writeBoardCache } from "./board-cache";
export { boardCache } from "./board-cache";
import { authorCoverState, COVER_FLAG_COLUMNS, coverState, readCoverFlags, saveAuthorCover, saveReviewerCover, type CoverFlags } from "./cover-sensitive";
import { ALTERNATE_COVER_KEY, ALTERNATE_COVER_MAX_BYTES, alternateCoverImage, hasAlternateCoverShare, reviewAlternateCoverKey, uploadAlternateCover } from "./alternate-cover";
import { moderationRoutes, normalizeTags, reviewSummary } from "./moderation";
import { reconcileReviewerCardDeletions, reviewerCardDeleteRoutes } from "./reviewer-card-deletion";
import { listReviewDecisions, correctReview, correctionEligibility } from './review-correction';
import { flipDetail, startFlip, withdrawFlip } from './review-flip';
import { pickLocale } from './types';
import { communityMaintenance, NOTIFICATION_RETENTION_MS, purgeExpiredCommunityNotifications } from "./community/service";
import { announcementRoutes } from "./announcements";
import { communityRoutes, notificationSummary, readNotificationPoll } from "./community/routes";
import { dispatchPush, queuePush } from "./community/push";
import { libraryRoutes } from "./library";
import {workSharingRoutes} from './work-sharing';
import {reviewStatusRoutes,submissionReceipt} from './review-status';
import {reviewWithdrawRoutes} from './review-withdraw';
import {reviewStatsRoutes} from './review-stats';
import {workSharingCommandRoutes} from './work-sharing-commands';
import { assertNotPermanentlyRemoved } from "./permanent-removal";
import {workSubmissionRoutes} from './work-submission';
import {registerLegacyShare} from './work-share-registration';
import {privatePlayerCard} from './private-player';
import {publicPosition,publicCandidates,publicCandidatePage,parsePublicCandidates,bindCachedFirstPage} from './work-pagination';
import { sukiRoutes, sukiRecall } from "./suki";
import { rewardRoutes } from "./rewards";
import { rewardEventRoutes, reportComment as reportRewardComment, reportCommentRemoved, reportRating, rewardEventMaintenance, flushRewardEvents, newChartProof } from "./reward-events";
import { maintainUpdates, updateLocale, updatesRoutes } from "./updates";
import { hostGateway, hostingKey, submitHosted, hostingDecision, beginHostedEdit } from "./hosting";
import { drainSealJobs, processSealJob } from "./hosting-seal-queue";
import { saveCommunityProfile, cleanAvatars, publicAvatar } from "./community-profile";
import { AVATAR_MAX_BYTES } from '../shared/avatar';
import { siteName } from "../shared/site-name";
import { readTipLinks } from "../shared/tip-links";
import { bodyLimit } from "hono/body-limit";
import { authoringSource, copiesFor, workFor, worksFor } from "./card-sync";
import { configuredApiBase, openApiBaseOf } from "./providers";
import { connectedMemberId } from './connections';
import { saveMemberId } from './members';
import { type Context, Hono } from "hono";
import { matchedRoutes } from "hono/route";
import {
  CARD_NUMBER,
  syncStatement,
  dueForSync,
  getAuthor,
  getCard, readAccessCard, type AccessRow, type AccessPolicy,
  getPublicCard,
  previewCard,
  ensureCardNumber,
  ensureCardNumbers,
  listAuthors,
  listCards,
  catalogAndRatingCounts,
  toAuthor,
  toCard,
  topTags,
  unregister,
  upsertCard,
  registeredAmong,
} from "./cards";
import {
  BEACON_DETAILS, BEACON_EVENTS, clientKind, emit, note, refHostOf, safeSubject, shapeTerm, surfaceOf,
  type EventFields, type Pending,
} from "./analytics";
import { blogGroupUrl, blogIndexMeta, blogUrl, postMeta } from "./blog-head";
import { campaignLocale, campaignMeta, campaignUrl, cardRewardMeta, inviteMeta, isInviteLink } from "./campaign-head";
import { getRewardCampaign } from "./card-reward";
import { getPublicCampaign } from "./campaign";
import { authorLine, cardArtPreloads, componentsMeta, downloadMeta, guideMeta, homeMeta, landingMeta, preloadImageTag, renderDefaultShareHead, renderHead, siteOgImage, updatesMeta } from "./head";
import { aliasTarget, HOST, canonicalUrl, isPlayHost } from "./site";
import { cardThumbUrl, landingZone } from "../shared/card-thumb";
import { PRIMARY_HOST, isDeviceHost, siteRootOf } from "../shared/site-hosts";
import { forgetPair, serveDeviceHost } from "./device-host";
import { FORGET_PATH } from "../shared/device-bridge";
import { draftStateOf, loadMine, publishedTalkCounts, type MineAccess, type MineFilter } from "./mine";
import { allowsCoverControls, isAdultTag, LOCKABLE_TAGS, lockedDiscoveryKeys, PRESET_TAG_CATALOG, TAG_GROUPS, tagNamesFor } from "../shared/tag-catalog";
import { ADULT_CONSENT_VERSION } from "../shared/adult-consent";
import { withoutAdultTags } from "./adult-tags";
import { bearerOf, blogWriterHint } from "./community-admin";
import {scheduledFailureKind} from './scheduled-failure';
import {reconcileUnfencedPublications,releaseEventCards,runWorkReconciliation,WORK_RECONCILE_CRON} from './work-reconcile';
import {workPolicyGateway} from "./work-policy";
import {AGGREGATE_RESPONSE_TTL_SECONDS,filterPublicRows,currentCardAccess,unlistedCardRow,proveCachedPublicAggregates,proveScheduledPublicCatalog,type VisibilityReadSurface} from './work-read';
import { d1DiagnosticMessage, d1FailureCode, d1ReadFailure, d1TransientFailure, d1RejectedInQueue, aggregateProofFailure, AggregateProofExpired, AggregateProofRevisionChanged, publicReadFailureDetail, VisibilityProviderUnavailable } from './work-read-failures';
import { cardAuthorMemberSql, providerOf, requestIdentity, reviewerRole, isHumanReviewer, isReviewAgent, memberByHandle, memberNsfw, memberProfile, missingMemberStatements, requireMember, requireReviewer, resolveMember, updateMemberNsfw, viewerAllowsNsfw, memberHiddenTags, updateMemberHiddenTags } from "./members";
import { followList, ownFollowVisibility, parseFollowVisibility, publicFollowStats, updateFollowVisibility } from "./follow-visibility";
import { configuredProviders, hasChat, parseProvider, requireConfigured, DEFAULT_PROVIDER, PROVIDER_NAMES, type ProviderId, reviewEnabled, responseProvider } from "./providers";
import { providerApiBaseFor } from "./providers";
import { weeklyLimitAt, weeklyUsageForMember, openPack, needsFirstRegistration } from "./quota";
import { hashDeviceToken, recordRewardDevice, trimRewardDevices } from "./reward-device";
import {
  CLAIM_TTL_MS, STAMPS_REQUIRED, NOT_DECIDED, NOT_WITHDRAWING, assertReviewAvailable, claimIsLive, claim as claimSubmission, getSubmission, hasStamped, listQueue, queueCounts, resetQueueCountsMemo,
  release as releaseSubmission, stamp as stampSubmission, FLIP_HIDDEN, REVIEW_NOTE_MAX, submissionHistory, recordReviewLengthStatement, hold as holdSubmission, unhold as unholdSubmission, holdOf, reopenCard, PUBLIC_REOPEN_SOURCE, withdrawReopen, recordReviewCountsStatement, reviewCounts,
} from "./review";
import { authorCards, reviewAuthor, submissionType } from "./review-author";
import { alternateCoverSelected, approvedAlternateCover, isAdult, setCardFeatured, toDiscoveryCard } from "./cards";
import { loadSnapshot, type PublicReopenSnapshot } from "./review-snapshot";
import { streamJson } from "./stream-json";
import { reviewCardEvent, purgeRetainedSnapshots, retainedUntil } from "./review";
import { originalityReport } from "./originality";
import { dropBatch, dropSubmission, groupItems, groupSubmissionIds, isDropped, listDropped, restoreBatch, restoreSubmission, type DroppedFilter, type GroupScope } from "./review-drop";
import { applyBatchMarks, authorProfiles, deviceSignals, markAuthor, revokeAuthorMark } from "./review-profile";
import { queueContext as queueContextOf, recordOriginalityStatement, reviewEventStatement } from "./review-v2";
import { computeDiffSummary, diffMaintenance, diffView } from "./review-diff-store";
import { reviewTimeline } from "./review-timeline";
import { parseReviewReasons } from "../shared/review-reasons";
import { type Env, HttpError } from "./types";
import { isSandboxHost, serveSandbox } from "./sandbox";
import { serveGameRelay } from "./game-relay";
import { componentPreview, gameRoutes, usedGameComponents } from "./game-routes";
import { README_MEDIA_PATH } from "./game-readme-media";
import { gameSourceRoutes } from "./game-source-routes";
import { EVENT_API, FEATURES, GAME_API, ROOM_API, ROOM_INVITE_PATH, canReportRoomWhileGateOff, carriesGameFields, featureOn, scrubGameFields, type Feature } from "./feature-gates";
import { gameSubmissionNotice, pendingGamePromoImages, publishedPromoImages } from "./game-cards";
import { cardGameTagVotes, gameTagCounts, gameVoteEligibility, parseGameTag, refreshGameTagFilters, refreshGameVoterStatuses, saveGameVote } from "./game-votes";
import { readSaveWriter, startPlayWindow } from "./play-windows";
import { checkedSave, openSaves, parseSaveCondition, parseSaveRev, putSave, removeSave, sandboxSources, SAVE_MAX_VALUE_BYTES, type SaveSnapshot } from "./saves";
import { parseReplay, replayBase, replayOwner, replaySaves } from "./save-replay";
import { commentCard, countTop, deleteComment, listReplies, listTop, postComment, requireCommentViewer, setLike, sortOf, type CommentTarget, type Viewer } from "./comments";
import { livePost, publicPostById } from "./blog";
import { reportComment } from "./comment-moderation";
import { commentModerationRoutes } from "./comment-moderation-routes";
import { reviewAiRoutes } from "./review-ai-routes";
import { activeManualReview, assertNewReviewLane, assertNotReviewCardAuthor, moveManualReview } from "./review-manual";
import { finalize as finalizeTwoStage } from "./review-two-stage";
import { BOARD_CONTROL_CLICK, BOARD_TAB_CLICK, boardClick } from "../shared/board-events";
import { authorActivity } from "./review-ai";
import { assertAuthorSubmissionRating, authorRatingFields, authorRatingState, writeAuthorRatingDraft } from "./author-rating";
import { fastTrackDuplicateOf, FAST_TRACK_ACTOR, FAST_TRACK_SOURCE } from "./review-fast-track";
import { blogRoutes } from "./blog-routes";
import { cardSitemapXml, refreshCardSitemap, sitemapIndexXml, sitemapXml } from "./sitemap";
import { campaignRoutes } from "./campaign-routes";
import { queueEntryReviews } from "./card-event-review";
import { cardEventRoutes } from "./card-event-routes";
import { assertEntryEditable, retireCancelledEntries } from "./card-events";
import { issueShortLink } from "./short-link-issuance";
import { cardRewardRoutes, rewardOnApproval } from "./card-reward-routes";
import {CARD_REWARD_PUBLICATION_PATH,cardRewardPublicationRoutes} from './card-reward-publication';
import { campaignMaintenance } from "./campaign-evidence";
import { readSettings } from "./community-settings";
import { clearScore, publicScore, setScore } from "./card-scores";
import { IMAGE_HOSTS, SVG_WRAP_LIMIT, TOUCH_ICON_SIZE, allowedImageUrl, cardManifest, iconSize, signShortcutKey, svgWrap, verifyShortcutKey } from "./shortcut";
import { buildSearchName, buildSearchText, RoleGone, upstream, ZONES, type Zone, CREATION_METHOD, type CommunityStatus, type UpstreamRole } from "./upstream";
import { resolveFandom } from "./fandom";
import { evaluateRating, questionnaireFor, RATINGS, R18_LOCK_ERROR, R18_LOCK_MESSAGES, RatingAnswersError, type Rating, type RatingResult } from "../shared/content-rating";
import { fandomPage, rankedFandoms, topFandoms } from "./cards";
import { wikidata } from "./wikidata";
import { bookmarkFrom, isPublicAggregatePath, withD1Session } from "./d1-session";
import { renderSiteManifest } from "./site-manifest";
import { analyticsRoutes } from "./ga4";
import { isPromoPurchasePath, promoRedirect } from './promo-links';

import { qaContextRoutes, verifyQAContext, excludeQABrowser, isQABrowser } from './qa-browser-context';

function failureReason(...errors: unknown[]) {
  const reasons = errors.map(error => d1ReadFailure(error)).filter(reason => reason !== null);
  return reasons.find(reason => reason !== "d1_other") ?? reasons.at(0) ?? "other";
}

const app = new Hono<{ Bindings: Env; Variables: { ev: Pending; pinStep?: PinSaveStep; summaryFailure?: ReturnType<typeof failureReason> } }>();

// The session exclusion check can itself fail before analytics is safe.
// Count only an allowlisted template and reason, never a URL or identity.
app.use("*", async (c, next) => {
  await next();
  if (c.res.status < 500 || isQABrowser(c.env)) return;
  const route = matchedRoutes(c).find(r => r.method === c.req.method && !r.path.includes("*"))?.path ?? c.req.routePath;
  try {
    c.executionCtx.waitUntil(bumpOp(c.env.DB, "route_5xx", failureRoute(route), c.get("summaryFailure") ?? failureReason(c.error)));
  } catch {
    // A missing or closed execution context must not replace the response.
  }
});

const isPublicFeedPath = (path: string) => path === '/v1/cards' || isPublicAggregatePath(path);

const avatarPath = /^\/v1\/avatars\/[a-z]{8}\/[-a-f0-9]{36}\.(?:webp|gif|png)$/;
const publicConfigPaths = new Set([SITE_NOTICE_PATH, '/v1/community/config', '/v1/auth/config', '/v1/push/config']);
const readMethod = (method: string) => method === 'GET' || method === 'HEAD';

// Public identities and avatar aliases cannot expose a test member, including
// encoded direct URLs and HTML-head paths that otherwise fall back to the SPA.
app.use('*',async(c,next)=>{
 const rawPath = new URL(c.req.url).pathname;
 // The canonical image handler checks the fence and current key together.
 // Encoded aliases and SPA fallbacks still need the early identity fence.
 if (readMethod(c.req.method) && avatarPath.test(rawPath)) return next();
 let path:string;try{path=decodeURIComponent(rawPath);}catch{await next();return;}
 const match=path.match(/^\/(?:(?:zh-Hant|zh-Hans|en|ja|ko)\/)?(?:authors|community\/members|v1\/authors|v1\/community\/members|v1\/avatars)\/([a-z]{8})(?:\/|$)/);
 if(match&&(await c.env.DB.prepare("SELECT 1 FROM members WHERE handle=? AND account_class='test' UNION ALL SELECT 1 FROM legacy_account_fence WHERE handle=?").bind(match[1],match[1]).first()))return c.notFound();
 await next();
});

// The trusted exclusion context is established before the first product page,
// and before any analytics, anonymous attribution or share-event producer.
app.use('*',async(c,next)=>{
 const path=new URL(c.req.url).pathname;
 if(path==='/internal/qa/accounts')return qaAccountControlRoutes.fetch(c.req.raw,c.env,c.executionCtx);
 if(path==='/internal/qa/browser-context')return qaContextRoutes.fetch(c.req.raw,c.env,c.executionCtx);
 // These resource handlers emit no product or attribution events. Match
 // only literal read paths so a product request always gets its QA fence.
 if (readMethod(c.req.method) && (path.startsWith('/assets/') || path.startsWith(README_MEDIA_PATH) || avatarPath.test(path) || publicConfigPaths.has(path))) return next();
 // Auth writes and credential issuance still take their own fresh snapshot.
 const sharesSession = path !== '/v1/providers' && canReadSiteSession(c);
 if(await verifyQAContext(c.req.raw,c.env)||await qaSessionHint(c.req.raw,c.env.DB,sharesSession?c.env.siteSessionRead:undefined)){
  c.env=excludeQABrowser(c.env);
  c.header('Cache-Control','private, no-store');
  if(path==='/v1/analytics/session')return c.json({enabled:false});
  if(path==='/v1/analytics/signup')return c.json({first:false});
  if(['/v1/e','/v1/share/open','/v1/campaign/visits'].includes(path))return c.body(null,204);
 }
 await next();
});

/**
 * 埋點：一個請求發一個數據點。
 *
 * 中間件先掛一份空的在 context 上，handler 往裡填只有它知道的東西（結果數、排序鍵、卡片 id），
 * 回來之後補上路由、狀態、耗時、快取命中再發出去。這樣不會重複計數，也拿得到 handler 手上的語義；
 * handler 拋例外時 onError 已經把回應寫好了，這裡照樣發得出去。
 */
app.use("*", async (c, next) => {
  const started = Date.now();
  const ev: Pending = {};
  c.set("ev", ev);
  await next();
  if (/^\/v1\/(cards|tags|authors)(?:\/|$)/.test(c.req.path) || /^\/(?:zh-Hant\/|zh-Hans\/|en\/|ja\/|ko\/)?cards\//.test(c.req.path)) c.header('Cache-Control',c.res.headers.get('Cache-Control')?.includes('private')?'private, no-store':'no-store');
  // beacon 端點自己發事件；健康檢查沒有分析價值
  const path = new URL(c.req.url).pathname;
  if (path === "/v1/e" || path === "/v1/health" || path === "/v1/region") return;
  if (c.res.status >= 500) {
    if (c.req.method === "GET" && isPublicFeedPath(c.req.path)) {
      ev.detail = c.error ? publicReadFailureDetail(c.error) : "public_other";
    } else if (failureRoute(c.req.routePath) !== "other") {
      const reason = c.get("summaryFailure") ?? failureReason(c.error);
      if (reason !== "other") ev.detail ??= reason;
    }
  }
  const campaign = ev.event === 'page_html' && c.req.method === 'GET'
    && clientKind(c.req.header('User-Agent')) !== 'bot'
    && c.res.status >= 200 && c.res.status < 300
    && c.res.headers.get('Content-Type')?.toLowerCase().includes('text/html')
    ? promoCampaign(new URL(c.req.url)) : '';
  emit(c.env, c.executionCtx, {
    event: ev.event ?? "api",
    from: surfaceOf(c.req.header("X-From")),
    route: c.req.routePath,
    locale: c.req.query("lang") ?? "",
    country: (c.req.raw.cf?.country as string) ?? "",
    client: clientKind(c.req.header("User-Agent")),
    cache: c.res.headers.get("X-Cache") ?? "",
    status: c.res.status,
    durationMs: Date.now() - started,
    outcome: ev.outcome ?? (c.res.status < 400 ? "ok" : "error"),
    ...ev,
    campaign,
  } as EventFields);
});

/**
 * 別名主機（www、搬家前的舊網域）來的一律 301 到正本，路徑與查詢字串原樣帶過去。
 *
 * 掛在埋點中間件之後，所以這些請求照樣進報表（`host_redirect`，`detail` 是來源主機），
 * 看得出還有多少人走舊網址進來——那個數字降到零之前，舊網域不能拔。
 *
 * 用 301 而不是 302：搜尋引擎才會把累積的排名轉過來，瀏覽器與抓取器也才會記住。
 */
/**
 * 沙箱子網域（c<roleId>.hearthroom.club）：只出殼頁與它的 js/css，其餘 404（src/sandbox.ts）。
 * 掛在別名轉向之前：這些主機不是別名，也不該落到主站的路由。
 */
app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  if (url.pathname.startsWith("/gh/")) {
    return isSandboxHost(url.hostname) ? serveGameRelay(c.req.raw, c.env, c.executionCtx) : c.notFound();
  }
  const served = await serveSandbox(c);
  if (served) {
    note(c, { event: "sandbox_shell", detail: served.status === 200 ? "ok" : String(served.status) });
    return served;
  }
  return next();
});

app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  const target = aliasTarget(url.host);
  if (!target) return next();
  note(c, { event: "host_redirect", detail: url.host, refHost: c.req.header("Referer") ? new URL(c.req.header("Referer")!).host : "" });
  url.host = target;
  url.port = "";
  return c.redirect(url.toString(), 301);
});

// Conversation and installable card-app documents are distinct from public card profiles.
app.use("*", async (c, next) => {
  await next();
  const url = new URL(c.req.url);
  if ((isPlayHost(url.host) || SITE_PLAY_PATH.test(url.pathname) || ROOM_INVITE_PATH.test(url.pathname)) &&
      c.res.headers.get("Content-Type")?.toLowerCase().includes("text/html") &&
      !c.res.headers.get("X-Robots-Tag")?.includes("noindex")) {
    c.header("X-Robots-Tag", "noindex, nofollow");
  }
});

// Every site HTML path, including fallbacks and error shells, gets its installation
// identity in the initial response. Card-app and sandbox identities stay separate.
app.use("*", async (c, next) => {
  await next();
  const url = new URL(c.req.url);
  const siteHost = siteRootOf(url.hostname) || url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (c.req.method !== "GET" || !siteHost || isPlayHost(url.host)
    || SITE_API_PATH.test(url.pathname) || SITE_STATIC_PATH.test(url.pathname)
    || !c.res.headers.get("Content-Type")?.toLowerCase().includes("text/html")) return;
  const response = renderSiteManifest(c.res, url.pathname, c.req.header("Accept-Language") ?? "");
  c.res = response;
  // Hono merges the old response headers when assigning c.res. Apply the
  // transformed body's validators and language variation after that merge.
  c.header("ETag", undefined);
  c.header("Last-Modified", undefined);
  const vary = response.headers.get("Vary");
  if (vary) c.header("Vary", vary);
});

app.use('/go/*', async (c, next) => isPromoPurchasePath(c.req.path)
  ? next() : promoRedirect(c));

// 遊戲專區只對測試分組開（test-group-design.md）：非成員打遊戲介面拿到跟撤下的介面一樣的 404；
// 其他回應裡的遊戲欄位由這裡統一拿掉——個別端點漏改也不外洩。遊戲的審核頁不受分組限制（owner 12/14）；卡片賽事的審核路徑一樣要擋。
// 要先註冊在所有路由之前：Hono 依註冊順序串接，排在路由後面的中介層不會被執行。
app.use("/v1/*", async (c, next) => {
  const path = c.req.path;
  const gated = GAME_API.test(path) ? "games" : EVENT_API.test(path) ? "events" : ROOM_API.test(path) ? "rooms" : null;
  if (gated && !(await featureOn(c, gated))) {
    if (gated !== "rooms" || !(await canReportRoomWhileGateOff(c))) {
      // 讀取跟撤下的介面一樣（下面 app.get("*") 的那份）；其他方法跟沒有這條路一樣
      return c.req.method === "GET" || c.req.method === "HEAD" ? c.json({ error: "not_found" }, 404, { "Cache-Control": "private, no-store" }) : c.notFound();
    }
  }
  await next();
  if (path.startsWith("/v1/review/") || !(c.res.headers.get("Content-Type") ?? "").includes("application/json")) return;
  const text = await c.res.clone().text();
  if (!carriesGameFields(text) || await featureOn(c, "games")) return;
  c.res = new Response(scrubGameFields(text), { status: c.res.status, statusText: c.res.statusText, headers: c.res.headers });
  // 指派 c.res 時 Hono 會把舊回應的標頭併回來；內容變了，長度與驗證碼要在併完之後拿掉。
  c.header("Content-Length", undefined);
  c.header("ETag", undefined);
});

/** 這個人能用的功能：只列開著的，關著的不出現——功能名稱本身也不給非成員。 */
app.get("/v1/me/features", async (c) => {
  const on: Partial<Record<Exclude<Feature, "room_ai" | "room_save"> | "roomAi" | "roomSave", true>> = {};
  for (const feature of FEATURES) if (feature !== "room_ai" && feature !== "room_save" && await featureOn(c, feature)) on[feature] = true;
  // 房間共同 AI 要房間開著、接了計費伺服器、自己的開關也開著；少一個，卡片就走沒有 AI 的做法
  if (on.rooms && roomAiReady(c.env) && await featureOn(c, "room_ai")) on.roomAi = true;
  if (on.rooms && await featureOn(c, "room_save")) on.roomSave = true;
  return c.json(on, 200, { "Cache-Control": "private, no-store" });
});

app.route('/',reviewPlayAccessRoutes());
app.route('/',reviewVersionStatesRoutes());
app.route('/',enforcementNoticeRoutes());
app.route('/',providerModerationWebhook);
app.route('/',cardRewardPublicationRoutes);
app.route("/", moderationRoutes);
app.route("/", moderationProposalRoutes);
app.route("/", moderationCaseViewRoutes({ proposalForCard, proposalById }));
app.get("/v1/moderation/capabilities", async c => {
  await requireReviewer(c);
  return c.json({ moderationV2: moderationV2Enabled(c.env) }, 200, { "Cache-Control": "private, no-store" });
});
app.route("/", gameRoutes);
app.route("/", gameSourceRoutes);
app.route("/", reviewerCardDeleteRoutes);
app.route("/", commentModerationRoutes);
app.route("/", cardReportRoutes);
app.route("/", createMemberBlockRoutes(roomBlockBridge));
app.route("/", createRoomReportRoutes(roomReportBridge));
app.route("/", roomModerationRoutes);
app.route("/", reviewAiRoutes);
app.use('/v1/*',async(c,next)=>{
  if(c.req.header('X-Provider'))parseProvider(c.req.header('X-Provider'));
  return next();
});
app.route("/", accountAuthRoutes);
app.route("/", providerEnvelopeRoutes);
app.route('/',workSharingRoutes);
app.route('/',reviewStatusRoutes);
app.route('/',reviewWithdrawRoutes);
app.route('/',reviewStatsRoutes);
app.route('/',workSharingCommandRoutes);
app.route('/',workSubmissionRoutes);
app.route("/", analyticsRoutes);
app.route("/", roomVersionRoutes);
bindRoomMembership();
app.route("/", createRoomEntryRoutes({ rooms: roomsOf, cards: roomCards((c) => lang(c)), newCode: newRoomCode }));

app.route("/", transferGateRoutes);

app.onError(async (err, c) => {
  if (/(?:permanent_removal|reviewer_card_deletion)_restricted/.test(String(err))) {
    return c.json({error:"visibility_restricted"},409);
  }
  if(isTransferHeld(err)){
    await bumpOp(c.env.DB,"draft_transfer_gate","admission","denied");
    return c.json({error:"draft_transfer_held"},409);
  }
  const ev = c.get("ev") as Pending | undefined;
  if (err instanceof HttpError) {
    if (err.message === R18_LOCK_ERROR) {
      const reason = err.extra?.reason === "reviewer" ? "reviewer" : "author";
      const locale = questionnaireFor(c.req.header("Accept-Language") ? lang(c) : c.req.query("lang") ?? "en").locale;
      c.header("Cache-Control", "private, no-store");
      if (ev) ev.outcome = "rejected";
      return c.json({ error: R18_LOCK_ERROR, reason, message: R18_LOCK_MESSAGES[reason][locale] }, 409);
    }
    if(err.message==='region_unavailable'){c.header('Cache-Control','private, no-store');await bumpOp(c.env.DB,'country_region',c.req.path==='/v1/me/settings'?'save':'admission','denied');}
    if(c.req.path==='/v1/me/card-sync')console.error('card_sync_failed',{status:err.status});
    if (ev) {
      ev.outcome = err.status === 404 ? "not_found" : err.status === 403 ? "forbidden" : err.status === 502 ? "upstream_error" : "rejected";
      if (err.status === 503 && c.req.routePath === AUTHOR_SHARED_STATE_PATH) {
        const operation = c.req.method === "PUT" ? "toggle" : "read";
        const reason = ["declaration_unavailable", "visibility_sync_pending", "visibility_provider_unavailable"].includes(err.message)
          ? err.message : "other";
        const policyTimeout = err instanceof VisibilityProviderUnavailable && err.reason === "timeout";
        ev.detail = `shared_state_${operation}_${policyTimeout ? "visibility_provider_timeout" : reason}`;
      }
    }
    return c.json({ error: err.message, ...err.extra, ...(err.detail ? {detail:err.detail} : {}) }, err.status);
  }
  if (ev) ev.outcome = "internal";
  const d1Code = d1FailureCode(err);
  const d1Message = d1DiagnosticMessage(err);
  const pinStep = c.get("pinStep");
  console.error("unhandled_error", {
    category: publicReadFailureDetail(err),
    ...(d1Code ? { d1Code } : {}),
    ...(d1Message ? { d1Message } : {}),
    ...(pinStep ? { pinStep } : {}),
  });
  const shell = await siteErrorShell(c.req.raw, c.req.path, c.env);
  if (shell) {
    if (ev) {
      ev.event = "page_html";
      ev.detail = publicReadFailureDetail(err) === "public_d1_overloaded" ? "page_shell_d1_overloaded" : "page_shell_internal";
    }
    return shell;
  }
  // D1 暫時性失敗不是程式錯：回 503 讓宿主與組件知道可以稍後重試（2026-12-19 主庫停擺時存檔寫入全掉到 500）。
  // 讀取任何暫時性失敗都可重試；寫入只有 D1 明說「排隊被拒」（丟錯的那一句沒跑）才標成可重試，其他 7429、逾時與重置都可能已落庫。
  // 同一個請求裡先前的語句可能已經寫入，所以這只是告訴呼叫端「可以稍後再試」，冪等與否仍由各路由自己保證。
  const readOnly = c.req.method === "GET" || c.req.method === "HEAD";
  if (readOnly ? d1TransientFailure(err) : d1RejectedInQueue(err)) {
    if (ev) ev.outcome = "unavailable";
    return c.json({ error: "temporarily_unavailable" }, 503, { "Cache-Control": "private, no-store", "Retry-After": "2" });
  }
  return c.json({ error: "internal error" }, 500);
});

const lang = (c: { req: { query: (k: string) => string | undefined; header: (k: string) => string | undefined } }) =>
  c.req.query("lang") || c.req.header("Accept-Language")?.split(",")[0] || "zh";

const clamp = (raw: string | undefined, fallback: number, max: number) => {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), max) : fallback;
};

/** 轉發作者自己的 token 問上游「你是誰」。用完即棄：不落庫、不進日誌、不進快取。 */
async function requireAuthor(c: { env: Env; req: { header: (k: string) => string | undefined } }) {
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (!bearer) throw new HttpError(401, "missing bearer token");
  const me=await upstream.fetchMe(c.env, bearer, providerOf(c));
  applyQAIdentity(c,me);
  return me;
}

app.route('/',lengthExemptionRoutes);
app.get("/v1/health", (c) => c.json({ ok: true }));
app.get(SITE_NOTICE_PATH, c => siteNoticeResponse(c.env.proofShadowDb ?? c.env.DB, c.env.DB, c.executionCtx));

/** Compatibility discovery endpoint; only the configured provider API is returned. */
app.get("/v1/region", (c) => {
  const country = ((c.req.raw.cf?.country as string) || c.req.header("cf-ipcountry") || "").toUpperCase();
  const apiBase = providerApiBaseFor(c.env, country);
  return c.json({ country, apiBase }, 200, { "Cache-Control": "no-store" });
});

/**
 * 這個部署接了哪幾家供應商。登入頁照這個列按鈕——前端寫死的話，沒配第二家的部署
 * （包括自架的人）也會看到那顆按鈕，按下去每個請求都 400。
 * 不需要登入：登入頁本來就還沒有身分。
 */
app.get("/v1/providers", (c) =>
  c.json(
    { providers: configuredProviders(c.env).map((id) => ({ id, name: PROVIDER_NAMES[id] })),
      ...(c.env.WORK_SHARING_ENABLED === 'true' || c.env.CARD_QUALITY_UI_ACTIVE ? { capabilities: {
        ...(c.env.WORK_SHARING_ENABLED === 'true' ? { workVisibility: true } : {}),
        ...(c.env.CARD_QUALITY_UI_ACTIVE ? { cardQuality: true } : {}),
      } } : {}) },
    200,
    { "Cache-Control": "public, max-age=300" },
  ),
);

/**
 * 圖片代抓，只給「匯出成 PNG 卡」用。
 *
 * 匯出要把設定寫進頭像那張 PNG 的 tEXt，所以前端得拿到圖的位元組；而上游的圖片主機沒開
 * CORS，瀏覽器直接 fetch 會被擋，前端只能退回存 JSON。走同源的這條路就沒有 CORS 問題。
 *
 * 只放行上游的圖片主機，不然這就是一個開放代理。回應用 Cache API 快取一天：同一張頭像
 * 被反覆匯出時不必每次都回上游拿。
 */
export const imageCache = { namespace: "image" };

app.get("/v1/image", async (c) => {
  const raw = c.req.query("u") ?? "";
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    throw new HttpError(400, "invalid image url");
  }
  if (target.protocol !== "https:" || !IMAGE_HOSTS.has(target.hostname)) throw new HttpError(403, "image host not allowed");

  const cache = await caches.open(imageCache.namespace);
  const key = new Request(target.toString());
  const hit = await cache.match(key);
  if (hit) return hit;

  const res = await fetch(target.toString(), { headers: { "User-Agent": "Hearthroom/0.1 (image export)" } });
  // 圖本來就不存在（上游 404／410）是呼叫端給了壞網址，不是我們的上游壞了：照實回 404，
  // 不然探測不存在的圖會把 5xx 告警灌滿（2026-11-17 一個來源在 20 分鐘內打出 200 多筆 502）。
  if (res.status === 404 || res.status === 410) throw new HttpError(404, "image not found");
  if (!res.ok) throw new HttpError(502, `image fetch failed with ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (!type.startsWith("image/")) throw new HttpError(502, "not an image");
  const out = new Response(res.body, {
    status: 200,
    headers: {
      "content-type": type,
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    },
  });
  c.executionCtx.waitUntil(cache.put(key, out.clone()));
  return out;
});

/** zone 參數：四區之一、all（不分區）、或沒帶（中文）。 */
function parseZone(raw: string | undefined): Zone | undefined {
  if (raw === "all") return undefined;
  return (ZONES as readonly string[]).includes(raw ?? "") ? (raw as Zone) : "zh";
}

const outageConfigKey = JSON.stringify(RANK_OUTAGES);
const NOV19_OUTAGE_EXPOSURE_SETTING = 'nov19_rank_outage_exposure_started';
const NOV20_OUTAGE_REEXPOSURE_SETTING = 'nov20_rank_outage_reexposure_started';
const NOV20_OUTAGE_PARTIAL_REEXPOSURE_SETTING = 'nov20_rank_outage_partial_reexposure_started';

/** Start an outage exposure window once, on the first eligible public board request. */
async function startOutageExposure(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, settingKey: string, now: number, outageEnd?: number): Promise<{updated_at: number; value: string} | null> {
  const db = c.env.DB;
  try {
    const write = outageEnd !== undefined
      // Bound the extra exposure cache path using only moderation adjustments that existed during the incident.
      ? db.prepare(`INSERT OR IGNORE INTO community_settings(key,value,updated_at)
          SELECT ?,json_group_object(board,max_adjustment),? FROM (
            SELECT board,MAX(adjustment) AS max_adjustment FROM (
              SELECT mc.board,SUM(mc.milliseconds) AS adjustment FROM moderation_compensation mc
              JOIN moderation_events ev ON ev.id=mc.event_id
              WHERE ev.created_at<? GROUP BY mc.provider,mc.source_role_id,mc.board
            ) GROUP BY board
          )`).bind(settingKey, now, outageEnd)
      : db.prepare("INSERT OR IGNORE INTO community_settings (key,value,updated_at) VALUES (?,'true',?)").bind(settingKey, now);
    const [saved, current] = await db.batch<{updated_at: number; value: string}>([
      write, db.prepare("SELECT updated_at,value FROM community_settings WHERE key=?").bind(settingKey),
    ]);
    if (saved.meta.changes) c.executionCtx.waitUntil(bumpOp(db, 'rank_settlement', 'exposure', 'success'));
    return current.results[0] ?? null;
  } catch {
    c.executionCtx.waitUntil(bumpOp(db, 'rank_settlement', 'exposure', 'error'));
    return null;
  }
}

type ModerationRevisionRow = {
  revision: number;
  outageStartedAt?: number | null;
  nov20ReexposureStartedAt?: number | null;
  nov20PartialReexposureStartedAt?: number | null;
  rankOutageClocks?: string;
};

async function readModerationWithPlacement(query: D1PreparedStatement): Promise<ModerationRevisionRow | null> {
  const { results, meta } = await query.all<ModerationRevisionRow>();
  const { served_by_region, served_by_primary } = meta;
  if (typeof served_by_primary === "boolean" && typeof served_by_region === "string" && /^[A-Z]{2,6}$/.test(served_by_region)) {
    console.info({ served_by_region, served_by_primary });
  }
  return results[0] ?? null;
}

/** Read the version that gates cached public data in the caller's D1 session. */
async function moderationRevision(
  c: Context<{ Bindings: Env; Variables: { ev: Pending } }>,
  nowForOutageExposure?: number,
  observePlacement = false,
  outageBoard?: { now: number; board: RankWindow; outages: readonly RankOutage[] },
) {
  const started = performance.now();
  const columns = ['revision'];
  const keys: string[] = [];
  if (nowForOutageExposure !== undefined) {
    columns.push(
      '(SELECT updated_at FROM community_settings WHERE key=?) AS outageStartedAt',
      '(SELECT updated_at FROM community_settings WHERE key=?) AS nov20ReexposureStartedAt',
      '(SELECT updated_at FROM community_settings WHERE key=?) AS nov20PartialReexposureStartedAt',
    );
    keys.push(NOV19_OUTAGE_EXPOSURE_SETTING, NOV20_OUTAGE_REEXPOSURE_SETTING, NOV20_OUTAGE_PARTIAL_REEXPOSURE_SETTING);
  }
  if (outageBoard) {
    columns.push(`(SELECT json_group_object(key,json_array(updated_at,json_extract(value,?)))
      FROM community_settings WHERE key IN (SELECT value FROM json_each(?))) AS rankOutageClocks`);
    keys.push(`$.${outageBoard.board}`, JSON.stringify(outageBoard.outages.map(outage => rankOutageExposureKey(outage.id))));
  }
  const statement = c.env.DB.prepare(`SELECT ${columns.join(',')} FROM moderation_clock WHERE id=1`);
  const query = keys.length ? statement.bind(...keys) : statement;
  const revision = observePlacement ? await readModerationWithPlacement(query) : await query.first<ModerationRevisionRow>();
  if (moderationVisibilityEnabled(c.env) && !Number.isSafeInteger(revision?.revision)) {
    throw new HttpError(503, "visibility_sync_pending");
  }
  let outageStartedAt = revision?.outageStartedAt ?? null;
  let nov20ReexposureStartedAt = revision?.nov20ReexposureStartedAt ?? null;
  let nov20PartialReexposureStartedAt = revision?.nov20PartialReexposureStartedAt ?? null;
  if (nowForOutageExposure !== undefined) {
    if (outageStartedAt === null) {
      outageStartedAt = (await startOutageExposure(c, NOV19_OUTAGE_EXPOSURE_SETTING, nowForOutageExposure))?.updated_at ?? null;
    }
    if (nov20ReexposureStartedAt === null && nowForOutageExposure >= NOV_20_COMPENSATION_DEPLOYED_AT) {
      nov20ReexposureStartedAt = (await startOutageExposure(c, NOV20_OUTAGE_REEXPOSURE_SETTING, nowForOutageExposure))?.updated_at ?? null;
    }
    if (nov20PartialReexposureStartedAt === null && nowForOutageExposure >= NOV_20_COMPENSATION_DEPLOYED_AT) {
      nov20PartialReexposureStartedAt = (await startOutageExposure(c, NOV20_OUTAGE_PARTIAL_REEXPOSURE_SETTING, nowForOutageExposure))?.updated_at ?? null;
    }
  }
  const rankOutageExposure: RankOutageExposure[] = [];
  if (outageBoard) {
    const clocks = JSON.parse(revision?.rankOutageClocks ?? '{}') as Record<string, [number, number | null]>;
    for (const outage of outageBoard.outages) {
      const key = rankOutageExposureKey(outage.id);
      const clock = clocks[key];
      if (clock) {
        rankOutageExposure.push({ ...outage, startedAt: clock[0], maxAdjustment: clock[1] ?? 0 });
        continue;
      }
      const saved = await startOutageExposure(c, key, outageBoard.now, outage.end);
      if (saved) {
        const adjustments = JSON.parse(saved.value) as Partial<Record<RankWindow, number>>;
        rankOutageExposure.push({ ...outage, startedAt: saved.updated_at, maxAdjustment: adjustments[outageBoard.board] ?? 0 });
      } else {
        rankOutageExposure.push({ ...outage, startedAt: null, maxAdjustment: 0 });
      }
    }
  }
  return { revision: revision?.revision ?? 0, rankOutageExposure, outageStartedAt, nov20ReexposureStartedAt, nov20PartialReexposureStartedAt, timing: `moderation;dur=${(performance.now() - started).toFixed(1)}` };
}

function boardResponse(body: string, adult: boolean, layer: "edge" | "kv" | "origin", timing: string): Response {
  return new Response(body, { headers: {
    "Content-Type": "application/json; charset=UTF-8",
    "Cache-Control": adult ? "private, no-store" : "no-store",
    "X-Cache": layer === "origin" ? "miss" : "hit",
    "X-Cache-Layer": layer,
    // 這份清單含不含成人內容：前端開頁時還不知道帳號開關，靠它判斷不必等身分到了再讀一次
    "X-Adult-Content": adult ? "1" : "0",
    "Server-Timing": timing,
  } });
}

/** 榜單與類型張數：沒開成人內容的人拿到的那份去掉成人類型（src/adult-tags.ts）。 */
function publicBoardResponse(body: string, adult: boolean, layer: "edge" | "kv" | "origin", timing: string): Response {
  return boardResponse(adult ? body : withoutAdultTags(body), adult, layer, timing);
}

async function confirmAggregateRevision(db:D1Database,revision:number) {
  const current=await db.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');
  if(current===null)throw new HttpError(503,'visibility_sync_pending');
  if(current!==revision)throw new AggregateProofRevisionChanged(current);
}

type AggregateContext = Context<{ Bindings: Env; Variables: { ev: Pending } }>;

async function aggregateModeration(c: AggregateContext, minimumRevision?: number) {
  const moderation = await moderationRevision(c);
  if (minimumRevision !== undefined && moderation.revision < minimumRevision) {
    throw new AggregateProofRevisionChanged(minimumRevision);
  }
  return moderation;
}

function retryAggregateRevision<T>(c: AggregateContext, read: (minimumRevision?: number) => Promise<T>): Promise<T> {
  const event = c.get('ev');
  const initialEvent = { ...event };
  return read().catch(async (error: unknown) => {
    const expiredRetry = error instanceof AggregateProofExpired && error.retryable && error.revision !== undefined;
    if (!(error instanceof AggregateProofRevisionChanged) && !expiredRetry) throw error;
    const original = c.env;
    const raw = original.proofShadowDb ?? original.DB;
    const fresh = withD1Session(c.req.raw, { ...original, DB: raw }).env;
    const flushMs = parseMetricsFlushMs(original.METRICS_FLUSH_MS);
    c.env = flushMs > 0 ? { ...fresh, DB: bindMetricsDb(fresh.DB, raw, c.executionCtx, flushMs, { collector: collectorFor(original) }) } : fresh;
    for (const key of Object.keys(event) as (keyof Pending)[]) delete event[key];
    Object.assign(event, initialEvent);
    try {
      const result = await read(error.revision);
      note(c, { aggregateProofOutcome: expiredRetry ? 'expired_recovered' : 'revision_recovered' });
      return result;
    } finally {
      c.env = original;
    }
  }).catch((error: unknown) => {
    const outcome = error instanceof Error ? aggregateProofFailure(error) : undefined;
    if (outcome) note(c, { aggregateProofOutcome: outcome });
    throw error;
  });
}

/** Cache responses by verified access, and by proof lifetime for public aggregates. */
async function cachedJson(c: AggregateContext, compute: (revision:number, excludedCardIds:readonly number[], allowNsfw:boolean) => Promise<unknown>, opts: {
  edgeOnly?: boolean;
  readAdultAccess?: () => Promise<boolean>;
  fresh?: (body: string) => string | Promise<string>;
  discovery?: { operation: "tags" | "fandoms" | "suggest"; scope: readonly unknown[] };
} = {}) {
  return retryAggregateRevision(c, async minimumRevision => {
    const moderation = await aggregateModeration(c, minimumRevision);
    const proofStarted = performance.now();
    const proof = isPublicAggregatePath(c.req.path)
      ? await proveCachedPublicAggregates(c.env, c.executionCtx, c.req.url, parseZone(c.req.query("zone")), moderation.revision)
      : undefined;
    if (proof) note(c, { proofRemainingMs: Math.max(0, proof.expiresAt - Date.now()) });
    if (proof?.scheduled) note(c,{detail:'aggregate_proof_scheduled'});
    const proofTiming = proof ? `, aggregate-proof;desc="${proof.scheduled ? "scheduled" : proof.hit ? "hit" : "miss"}";dur=${(performance.now() - proofStarted).toFixed(1)}` : "";
    const allowNsfw = opts.readAdultAccess ? await opts.readAdultAccess() : false;
    if (opts.discovery && proof) {
      const { operation } = opts.discovery;
      // Separate results during rollout, including in-flight cache fills.
      const scope = c.env.INDEXED_CATALOG_ACTIVE ? ["indexed-v1", ...opts.discovery.scope] : opts.discovery.scope;
      const key = await discoveryCacheKey(c.req.url, moderation.revision, proof.expiresAt, proof.excludedCardIds.length ? [...scope,proof.excludedCardIds] : scope);
      const expiry = { expiresAt: proof.expiresAt, ttlSeconds: AGGREGATE_RESPONSE_TTL_SECONDS };
      const result = await readOrFillDiscoveryCache(c.env, c.executionCtx, key, expiry, async () => {
        const body = JSON.stringify(await compute(moderation.revision,proof.excludedCardIds,allowNsfw));
        if (proof.scheduled || proof.excludedCardIds.length) await confirmAggregateRevision(c.env.DB, moderation.revision);
        return body;
      }, outcome => {
        c.executionCtx.waitUntil(bumpOp(c.env.DB, "discovery_cache", operation, outcome));
      });
      const output = opts.fresh ? await opts.fresh(result.body) : result.body;
      if (proof.expiresAt <= Date.now()) throw new AggregateProofExpired(true, moderation.revision);
      const timing = `${moderation.timing}${proofTiming}, cache;dur=${result.cacheMs.toFixed(1)}`;
      return boardResponse(output, allowNsfw, result.layer,
        result.queryMs === undefined ? timing : `${timing}, query;dur=${result.queryMs.toFixed(1)}`);
    }
    const key = await boardKey(c.req.url, moderation.revision, allowNsfw, undefined, proof);
    const started = performance.now();
    // A proof lives at the edge that validated it, so its matching response does too.
    const hit = await readBoardCache(c.env, c.executionCtx, key, Boolean(proof));
    const cacheTiming = `${moderation.timing}${proofTiming}, cache;dur=${(performance.now() - started).toFixed(1)}`;
    const queryStarted = performance.now();
    const body = hit?.body ?? JSON.stringify(await compute(moderation.revision,proof?.excludedCardIds ?? [],allowNsfw));
    if (proof && (proof.scheduled || proof.excludedCardIds.length) && !hit) await confirmAggregateRevision(c.env.DB,moderation.revision);
    const timing = hit ? cacheTiming : `${cacheTiming}, query;dur=${(performance.now() - queryStarted).toFixed(1)}`;
    // fresh：快取裡放不得的欄位（作者的關注／粉絲可見度），每次讀時另外補上
    const output = opts.fresh ? await opts.fresh(body) : body;
    if (proof && proof.expiresAt <= Date.now()) throw new AggregateProofExpired(true, moderation.revision);
    if (!hit) writeBoardCache(c.env, c.executionCtx, key, body, { edgeOnly: Boolean(proof) || opts.edgeOnly, expiresAt: proof?.expiresAt, ttlSeconds: proof ? AGGREGATE_RESPONSE_TTL_SECONDS : undefined });
    return boardResponse(output, allowNsfw, hit?.layer ?? "origin", timing);
  });
}

/** 榜單與搜尋。匿名可讀。 */
/** 榜的種類與各自的窗口。day／week／month 是「上榜時間在窗口內」，hot／new／random／score（評分）／favorites（收藏）／updated（最近更新）不開窗。top 是 hot 的舊名字。 */
const BOARD_WINDOW: Record<string, number> = { day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 };
function parseBoardSort(raw: string | undefined, now: number): { sort: "hot" | "new" | "random" | "relevance" | "score" | "favorites" | "updated"; since?: number; key: string } {
  if (raw && raw in BOARD_WINDOW) return { sort: "hot", since: now - BOARD_WINDOW[raw], key: raw };
  if (raw === "new" || raw === "random" || raw === "relevance" || raw === "score" || raw === "favorites" || raw === "updated") return { sort: raw, key: raw };
  return { sort: "hot", key: "hot" };
}

/**
 * 榜單與類型數量共用的類型條件。?tag= 每一個都要有（類型鍵展開成五語名字，不是鍵照字面）；
 * 看的人不想看的類型（?hide=鍵,鍵）：鍵展開成五語名字後排除；不是鍵的忽略。
 * 明確點了要看的類型（?tag=）永遠贏——分享來的連結、榜單上點的籤，不能因為在隱藏名單裡就變成空榜。
 * 這是查詢字串的一部分，所以回應照常進公開快取（同一組隱藏名單共用一份）。超過 60 個類型回 null。
 */
/** ?rating= 分級最高到這一級（ratingClause）；不認得的值、限制級＝不篩。 */
function maxRatingOf(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>): Rating | undefined {
  const raw = c.req.query("rating");
  return (RATINGS as readonly string[]).includes(raw ?? "") && raw !== "R" ? (raw as Rating) : undefined;
}

function tagFilters(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, allowNsfw: boolean): { tagGroups: string[][]; excludeTags?: string[] } | null {
  // 沒開成人內容的人不能用成人類型挑卡：那幾顆當作沒選（shared/tag-catalog ADULT_TAG_KEYS）
  const selectedTags = [...new Set((c.req.queries("tag") ?? []).map(t => t.trim()).filter(t => t && (allowNsfw || !isAdultTag(t))))];
  if (selectedTags.length > 60) return null;
  const tagGroups = selectedTags.map(tag => tagNamesFor(tag) ?? [tag]);
  const raw = c.req.query("hide")?.trim();
  if (!raw) return { tagGroups };
  const names = new Set(raw.split(",").flatMap((k) => tagNamesFor(k.trim()) ?? []));
  for (const name of tagGroups.flat()) names.delete(name);
  return { tagGroups, excludeTags: names.size ? [...names] : undefined };
}

type PublicBoardContext = Context<{ Bindings: Env; Variables: { ev: Pending } }>;
type BoardModeration = Awaited<ReturnType<typeof moderationRevision>>;
const BOARD_REVISION_MEMO_MS = 10_000;
const BOARD_STALE_MS = 30_000;
const BOARD_OVERLOAD_MAX_AGE_MS = 60_000;
const boardRevisionMemo = new WeakMap<D1Database, Map<string, { readAt: number; value: BoardModeration }>>();
const latestBoardRevision = new WeakMap<D1Database, number>();
const boardRefreshEnvs = new WeakSet<Env>();
const boardRefreshes = new Set<string>();

function refreshPublicBoard(c: PublicBoardContext, key: string): void {
  // Cache API is colo-local, while this gate coordinates requests in one isolate.
  if (boardRefreshes.has(key)) return;
  boardRefreshes.add(key);
  const refresh = async () => {
    const { env } = withD1Session(c.req.raw, { ...c.env, DB: c.env.proofShadowDb ?? c.env.DB, ANALYTICS_ENABLED: "false" });
    boardRefreshEnvs.add(env);
    const response = await app.fetch(c.req.raw, env, c.executionCtx);
    await response.body?.cancel();
  };
  c.executionCtx.waitUntil(refresh()
    .catch(() => { console.warn("Public board refresh unavailable"); })
    .finally(() => { boardRefreshes.delete(key); }));
}

app.get("/v1/cards", async c => {
  const refresh = boardRefreshEnvs.has(c.env);
  const response = await publicBoard(c, refresh ? "refresh" : "normal");
  // 所有榜單快取只保存共用內容。實際讀取成功後才在個別回應簽發憑證，不讓預載或背景刷新取得。
  if (refresh || response.status !== 200 || c.req.raw.method !== "GET" || c.req.query("sort") !== "new" ||
      ["author", "game", "q", "fandom", "period"].some(k => c.req.query(k)) ||
      /prefetch|prerender/i.test([c.req.header("Purpose"), c.req.header("Sec-Purpose")].join(" "))) return response;
  const proof = await chartProofForViewer(c).catch(() => null);
  if (proof) {
    response.headers.set("X-New-Chart-Proof", proof);
    response.headers.set("Cache-Control", "private, no-store");
  }
  return response;
});

async function chartProofForViewer(c: PublicBoardContext) {
  const bearer = bearerOf(c);
  if (!bearer && !siteSessionCookie(c.req.header("Cookie"))) return null;
  const provider = providerOf(c);
  const me = await (bearer ? requestIdentity(c, bearer, provider) : siteSessionIdentity(c, provider));
  if (!me || me.accountClass === "test") return null;
  return newChartProof(c.env, provider, me.accountNumId, Date.now());
}

/** 介紹頁的置頂文章（shared/landing-posts.ts）：清單空就回空陣列，前端整區不畫 */
app.get("/v1/landing/posts", async (c) => {
  const items = await landingPosts(c.env.DB, c.req.query("locale") ?? "zh-Hant", Date.now());
  return c.json({ items }, 200, { "Cache-Control": "public, max-age=300" });
});

/** 介紹頁的更新日誌橫滑列（shared/landing-updates.ts）：已上線、對所有人、全年齡且不談錢，最新在前 */
app.get("/v1/landing/updates", async (c) => {
  const items = await landingUpdates(c.env, updateLocale(c.req.query("locale")), Date.now());
  return c.json({ items }, 200, { "Cache-Control": "public, max-age=300" });
});

/**
 * 介紹頁的卡牆（landing.ts）：月榜與總榜交錯的全年齡卡，只給卡號、卡名、封面。
 * 結果在邊緣停留 LANDING_EDGE_TTL 秒：沒登入的訪客全都先打這一支，不能每次都到 D1。
 */
app.get("/v1/landing/cards", async (c) => {
  const zone = parseZone(c.req.query("zone")) ?? "zh";
  const name = (ZONES as readonly string[]).includes(c.req.query("lang") ?? "") ? (c.req.query("lang") as Zone) : zone;
  const now = Date.now();
  const edgeKey = landingEdgeKey(zone, name, now);
  // Keep the existing invalidation key. A stale fill can replace an entry, but
  // cannot serve it to a later request after the visibility revision changes.
  const revision = moderationVisibilityEnabled(c.env) ? String((await moderationRevision(c)).revision) : null;
  const cache = await caches.open("landing");
  // 邊緣那份留 LANDING_EDGE_TTL 秒；給瀏覽器的一律 no-store，下架或排除最遲就是邊緣那 5 分鐘，不再疊上瀏覽器自己的快取
  const toBrowser = (body: BodyInit | null) => new Response(body, { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  const hit = await cache.match(edgeKey).catch(() => undefined);
  if (hit && (revision === null || hit.headers.get("X-Moderation-Revision") === revision)) return toBrowser(hit.body);
  const items = await landingShowcase(c.env, zone, name, now);
  const body = JSON.stringify({ items });
  c.executionCtx.waitUntil(cache.put(edgeKey, new Response(body, {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${LANDING_EDGE_TTL}`,
      ...(revision === null ? {} : { "X-Moderation-Revision": revision }) },
  })).catch(() => {}));
  return toBrowser(body);
});

async function publicBoard(c: PublicBoardContext, mode: "normal" | "fresh-revision" | "refresh"): Promise<Response> {
  // 遊戲榜只對遊戲專區開著的人：其他人的 game／gtag 當成不認得的參數，連快取鍵都不留，
  // 否則一般榜會被存進 game=1 的快取格、再被成員讀到（test-group-design.md）。
  const gameOnly = c.req.query("game") === "1" && await featureOn(c, "games");
  const boardUrl = new URL(c.req.url);
  if (boardUrl.searchParams.has("engine") || (!gameOnly && (boardUrl.searchParams.has("gtag") || boardUrl.searchParams.has("game")))) {
    // Keep the raw spelling of the remaining keys so Hono resolves them the same way for the handler and cache.
    boardUrl.search = boardUrl.search.slice(1).split("&").filter(field => {
      const name = new URLSearchParams(`name=${field.split("=", 1)[0]}`).get("name");
      return name !== "engine" && (gameOnly || (name !== "gtag" && name !== "game"));
    }).join("&");
  }
  const requestUrl = boardUrl.href;
  const now = Date.now();
  const { sort, since: sortSince, key: sortKey } = parseBoardSort(c.req.query("sort"), now);
  const period = c.req.query("period");
  const offset=clamp(c.req.query('offset'),0,10_000);
  const responseTtl = listResponseCacheTtl(requestUrl, c.env.PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS);
  const simpleFirstScreen = offset === 0 && supportsSharedFirstScreen(requestUrl);
  const author = c.req.query("author");
  // Overload recovery and the short revision memo both bypass a fresh
  // visibility check. Keep only the revision-keyed page cache during rollout.
  const anonymousRecovery = !moderationVisibilityEnabled(c.env) && responseTtl > 0 && !author && !isQABrowser(c.env) && c.req.query("nsfw") !== "1" &&
    !c.req.header("Authorization") && !siteSessionCookie(c.req.header("Cookie")) && !bookmarkFrom(c.req.raw);
  const dailyRankExtension = sortKey === "day" && !period
    ? nov20RankExtension(c.env.NOV_20_DAILY_RANK_EXTENSION_MINUTES) ?? 0 : 0;
  const rankedBoard: RankWindow | undefined = !period && c.env.RANK_OUTAGE_EXPOSURE_ENABLED === "true" &&
    (sortKey === "day" || sortKey === "week" || sortKey === "month") ? sortKey : undefined;
  const endedOutages = rankedBoard ? RANK_OUTAGES.filter(outage => now >= outage.end) : [];
  const outageBoard = rankedBoard && endedOutages.length ? { now, board: rankedBoard, outages: endedOutages } : undefined;
  const memoKey = `${dailyRankExtension}:${outageBoard?.board ?? ""}:${endedOutages.length}`;
  // Shortening the response TTL to its previous value also restores per-request revision reads.
  const tieredCache = responseTtl > 60 && anonymousRecovery;
  const rawDb = c.env.proofShadowDb ?? c.env.DB;
  const minimumRevision = () => latestBoardRevision.get(rawDb) ?? 0;
  const memo = tieredCache && mode === "normal" ? boardRevisionMemo.get(rawDb)?.get(memoKey) : undefined;
  const recentRevision = memo && memo.value.revision >= minimumRevision() && now >= memo.readAt && now - memo.readAt < BOARD_REVISION_MEMO_MS
    ? { ...memo.value, timing: "moderation;desc=memo" } : null;
  // Viewer access is checked on every request, including cache hits.
  const readModeration = async () => {
    const observePlacement = mode !== "refresh" && c.env.observePublicListPlacement === true;
    const value = await moderationRevision(c, dailyRankExtension ? now : undefined, observePlacement, outageBoard);
    if (responseTtl) {
      // A different session can land on a slower replica. Keep the highest
      // observed version across all first-page keys in this isolate.
      if (value.revision < minimumRevision()) throw new HttpError(503, "visibility_sync_pending");
      latestBoardRevision.set(rawDb, value.revision);
    }
    if (tieredCache) {
      const revisions = boardRevisionMemo.get(rawDb) ?? new Map();
      const previous = revisions.get(memoKey);
      if (!previous || value.revision > previous.value.revision || (value.revision === previous.value.revision && now >= previous.readAt)) {
        revisions.set(memoKey, { readAt: now, value });
        boardRevisionMemo.set(rawDb, revisions);
      }
    }
    return value;
  };
  // Read the revision and build the page in the same sequentially consistent session.
  const firstRevision = responseTtl ? recentRevision ?? await readModeration().catch((error: unknown) => {
    if (mode !== "refresh" && anonymousRecovery && error instanceof Error && publicReadFailureDetail(error) === "public_d1_overloaded") return error;
    throw error;
  }) : null;
  const accessStarted = performance.now();
  let accessMs = 0;
  const [{ allowNsfw, unlockedTags }, moderation] = await Promise.all([
    viewerDiscoveryAccess(c).then(value => { accessMs = performance.now() - accessStarted; return value; }),
    firstRevision ?? readModeration(),
  ]);
  const gameTags = gameOnly ? [...new Set(boardUrl.searchParams.getAll("gtag").map(tag => parseGameTag(tag, allowNsfw)))].sort((a,b) => a-b) : [];
  const gameTagRevision = gameOnly ? await c.env.DB.prepare("SELECT revision FROM game_tag_projection_clock WHERE id=1").first<number>("revision") ?? 0 : undefined;
  const limit=Math.max(1,clamp(c.req.query('limit'),24,100));
  const lockedTags = author || gameOnly ? [] : lockedDiscoveryKeys(unlockedTags);
  // Existing cursors have an empty context. Accounts start with no unlocks, and
  // the current lockedTags are applied again when the next page is read.
  const cursorUnlocks = author || gameOnly ? "" : unlockedTags.join(",");
  // Author filters still need to resolve the author's public handle.
  const zone = author ? undefined : parseZone(c.req.query("zone"));
  const filters = tagFilters(c, allowNsfw);
  if (!filters) {
    if (moderation instanceof Error) throw moderation;
    return c.json({ error: "too_many_tags" }, 400);
  }
  const { tagGroups, excludeTags } = filters;
  const indexedCatalog = c.env.INDEXED_CATALOG_ACTIVE;
  const keyScope = {
    indexedCatalog, locale: lang(c), sort: sortKey, limit, zone, author: author || undefined, period: period || undefined,
    tagGroups, excludeTags, lockedTags, rating: maxRatingOf(c), gameOnly, gameTags, gameTagRevision,
  };
  // author 是作者的本站公開 ID（members.handle），不是上游的數字 ID。沒這個人就是空榜。
  const authorMemberId = author ? ((await memberByHandle(c.env.DB, author)) ?? "") : undefined;

  const profile = authorMemberId && c.req.query("profile")==="1" && (sortKey==="new" || sortKey==="hot")
    && !gameOnly && !period && !c.req.query("q") && !c.req.query("fandom") && !keyScope.rating
    && !tagGroups.length && !excludeTags?.length;
  const profilePinIds = profile ? await profilePins(c.env.DB, authorMemberId) : undefined;
  const cursorContext = profilePinIds ? "profile:"+profilePinIds.join(",") : cursorUnlocks;
  const position=await publicPosition(c.env,requestUrl,offset,allowNsfw,cursorContext);
  const recoveryScope = outageBoard ? `recovery:${outageConfigKey}:${endedOutages.length}` : undefined;
  const recoveryKey = () => verifiedListKey(requestUrl, "last-verified", keyScope, recoveryScope);
  if (moderation instanceof Error) {
    if (allowNsfw || position.raw !== 0) throw moderation;
    const started = performance.now();
    const pointer = await readBoardCache(c.env, c.executionCtx, await recoveryKey(), true);
    const savedKey = pointer?.body.match(/^(\d+)(?::(.+))?$/);
    const revision = Number(savedKey?.[1]);
    const outageKey = savedKey?.[2];
    if (!Number.isSafeInteger(revision) || revision < minimumRevision() || (outageKey && !outageBoard)) throw moderation;
    const verified = await verifiedListKey(requestUrl, revision, keyScope, outageKey);
    const cached = await readBoardCache(c.env, c.executionCtx, verified, true);
    if (!cached?.recoveryUntil || cached.recoveryUntil <= Date.now()) throw moderation;
    const body = await bindCachedFirstPage(c.env, cached.body, position.binding);
    if (body === null || cached.recoveryUntil <= Date.now() || revision < minimumRevision()) throw moderation;
    note(c, { event: "list", outcome: body.startsWith('{"items":[]}') ? "empty" : "ok",
      detail: "first_screen_d1_overload_fallback", sortKey, offset, zoneScope: c.req.query("zone") === "all" ? "all" : "current" });
    return publicBoardResponse(body, false, cached.layer, `verified-cache;dur=${(performance.now() - started).toFixed(1)}`);
  }
  const periods: Record<string, number> = { week: 7, month: 30, quarter: 90, year: 365 };
  const since = period && Object.hasOwn(periods, period) ? now - periods[period] * 86_400_000 : sortSince;
  const nov19OutageExposure = moderation.outageStartedAt !== null &&
    now < moderation.outageStartedAt + dailyRankExtension;
  const nov20OutageReexposure = moderation.nov20ReexposureStartedAt !== null &&
    now < moderation.nov20ReexposureStartedAt + dailyRankExtension;
  const nov20PartialReexposureElapsed = dailyRankExtension > 0 &&
    moderation.nov20PartialReexposureStartedAt !== null &&
    now < moderation.nov20PartialReexposureStartedAt + dailyRankExtension
    ? Math.max(0, now - moderation.nov20PartialReexposureStartedAt)
    : undefined;
  const allExposuresReady = moderation.rankOutageExposure.every(outage => outage.startedAt !== null);
  let latestExposure = 0;
  if (outageBoard) {
    for (const outage of moderation.rankOutageExposure) {
      if (outage.startedAt === null) continue;
      latestExposure = Math.max(latestExposure, outage.startedAt,
        outage.end + RANK_DURATION[outageBoard.board] + outage.maxAdjustment) + outage.duration;
    }
  }
  const rankOutageExposure = now < latestExposure ? moderation.rankOutageExposure : undefined;
  const outageKey = rankOutageExposure
    ? JSON.stringify([outageConfigKey, rankOutageExposure.map(outage => outage.startedAt)])
    : undefined;
  // 語區是榜單的必要條件，不帶就給中文——不做「全部語言混在一起」的總榜。
  // 兩個例外：作者主頁（看一個人的作品時語言不是篩選條件）、搜尋頁明說 zone=all。
  const source = {
    profilePinIds,
    indexedCatalog, zone,
    q: c.req.query("q")?.trim() || undefined,
    tagGroups,
    excludeTags,
    lockedTags,
    maxRating: keyScope.rating,
    gameOnly,
    gameTags,
    fandom: c.req.query("fandom")?.trim() || undefined,
    authorMemberId,
    allowNsfw,
    sort,
    since,
    boardWindow: period ? undefined : c.req.query("sort"),
    dailyRankExtension,
    nov19OutageExposure,
    nov20OutageReexposure,
    nov20PartialReexposureElapsed,
    rankOutageExposure,
    randomSeed:position.randomSeed,
    limit,
    offset,
  } as const;
  const outage = dailyRankExtension || outageKey !== undefined
    ? {
      duration: dailyRankExtension,
      nov19Exposure: nov19OutageExposure,
      nov20Reexposure: nov20OutageReexposure,
      nov20PartialReexposure: nov20PartialReexposureElapsed !== undefined,
      rankOutageKey: outageKey,
    }
    : undefined;
  const firstScreen = simpleFirstScreen && position.raw === 0 && !allowNsfw;
  const sharedFirstScreen = firstScreen && c.env.PUBLIC_CANDIDATE_PROJECTION_ACTIVE === true;
  const legacyFirstScreenDetail = firstScreen && !sharedFirstScreen ? "first_screen_legacy" : undefined;
  const verifiedKey = responseTtl > 0 && position.raw === 0 && !allowNsfw &&
    allExposuresReady &&
    !nov19OutageExposure && !nov20OutageReexposure && nov20PartialReexposureElapsed === undefined
    ? await verifiedListKey(requestUrl, moderation.revision, keyScope, outageKey) : null;
  const storeVerifiedPage = async (body: string, items: readonly {id: string | number}[]) => {
    if (!verifiedKey) return;
    if (moderation.revision < minimumRevision()) throw new HttpError(503, "visibility_sync_pending");
    let windowExpiry: number | null = null;
    if (outageBoard && rankOutageExposure) {
      try {
        windowExpiry = await nextRankOutageExpiry(c.env.DB, items.map(item => String(item.id)), outageBoard.board, rankOutageExposure, now);
      } catch {
        // A computed page can still be served when only its cache deadline is unknown.
        return;
      }
    }
    const revalidateAt = Math.min(now + responseTtl * 1000, windowExpiry ?? Infinity);
    const recoveryUntil = anonymousRecovery ? Math.min(revalidateAt, now + BOARD_OVERLOAD_MAX_AGE_MS) : undefined;
    const expiresAt = Math.min(revalidateAt + (tieredCache ? BOARD_STALE_MS : 0), windowExpiry ?? Infinity);
    const expiry = { edgeOnly: true, expiresAt, revalidateAt, recoveryUntil };
    const saved = writeBoardCache(c.env, c.executionCtx, verifiedKey, body, expiry);
    // Only a verified anonymous page can seed the local overload recovery pointer.
    if (recoveryUntil !== undefined) {
      const pointer = outageKey === undefined ? String(moderation.revision) : `${moderation.revision}:${outageKey}`;
      writeBoardCache(c.env, c.executionCtx, await recoveryKey(), pointer, { edgeOnly: true, expiresAt: recoveryUntil });
    }
    if (mode === "refresh") await saved;
  };
  const firstScreenDetail = verifiedKey ? "first_screen_response_miss" : legacyFirstScreenDetail;
  if (verifiedKey && mode !== "refresh") {
    const started = performance.now();
    const cached = await readBoardCache(c.env, c.executionCtx, verifiedKey, true);
    const stale = cached?.revalidateAt !== undefined && cached.revalidateAt <= now;
    if (cached && (!stale || tieredCache)) {
      const body = await bindCachedFirstPage(c.env, cached.body, position.binding);
      if (body !== null) {
        if (moderation.revision < minimumRevision()) throw new HttpError(503, "visibility_sync_pending");
        if (stale) refreshPublicBoard(c, verifiedKey.edge.url);
        note(c, { event: "list", outcome: body.startsWith('{"items":[]}') ? "empty" : "ok",
          detail: stale ? "first_screen_response_stale" : "first_screen_response_hit", sortKey, offset, zoneScope: c.req.query("zone") === "all" ? "all" : "current" });
        return publicBoardResponse(body, false, cached.layer,
          `${moderation.timing}, access;dur=${accessMs.toFixed(1)}, verified-cache;${stale ? "desc=stale;" : ""}dur=${(performance.now() - started).toFixed(1)}`);
      }
    }
  }
  // A memoized revision can select a hit. It cannot authorize a new response.
  if (recentRevision) return publicBoard(c, "fresh-revision");
  const cacheKey = await boardKey(requestUrl, moderation.revision, allowNsfw, lang(c), undefined, outage, sharedFirstScreen, gameTagRevision, indexedCatalog, lockedTags, profilePinIds);
  const cacheStarted = performance.now();
  const hit = sort === "random" || mode === "refresh" ? null : await readBoardCache(c.env, c.executionCtx, cacheKey);
  const timing = `${moderation.timing}, access;dur=${accessMs.toFixed(1)}, cache;dur=${(performance.now() - cacheStarted).toFixed(1)}`;
  const cachedCandidates=hit?parsePublicCandidates(hit.body):null;
  if (hit&&cachedCandidates) {
    let socialLayer='none';
    const page=await publicCandidatePage(c.env,cachedCandidates,position,{limit,offset,lang:lang(c),allowNsfw,ctx:c.executionCtx,onSocial:layer=>{socialLayer=layer;}},source);
    const body=JSON.stringify({...page,sort:sortKey});
    await storeVerifiedPage(body,page.items);
    // 快取命中一樣是一次瀏覽行為；結果數這條路上沒有，但空不空看得出來——不標的話中間件會把每次命中都記成 ok，空結果率就偏低
    const q0 = c.req.query("q")?.trim();
    note(c, {
      event: q0 ? "search" : "list",
      outcome: body.startsWith('{"items":[]') ? "empty" : "ok",
      detail: firstScreenDetail ?? (sharedFirstScreen ? "first_screen_hit" : undefined),
      sortKey: c.req.query("sort") ?? "hot",
      tag: c.req.query("tag")?.trim() ?? "",
      term: q0 ? shapeTerm(q0) : "",
      subject: c.req.query("author") ?? "",
      zoneScope: c.req.query("zone") === "all" ? "all" : "current",
      offset: clamp(c.req.query("offset"), 0, 10_000),
    });
    return publicBoardResponse(body, allowNsfw, hit.layer, `${timing}, social;desc=${socialLayer}`);
  }
  const queryStarted = performance.now();
  const candidates = await publicCandidates(c.env,source,position.raw);
  let socialLayer='none';
  const page=await publicCandidatePage(c.env,candidates,position,{limit,offset,lang:lang(c),allowNsfw,ctx:c.executionCtx,onSocial:layer=>{socialLayer=layer;}},source);
  const q = c.req.query("q")?.trim();
  // 搜尋與榜單是兩種行為，分開記；結果數只有這裡拿得到（total 有篩選時是 null，中間件讀不到）
  note(c, {
    event: q ? "search" : "list",
    sortKey,
    tag: c.req.query("tag")?.trim() ?? "",
    term: q ? shapeTerm(q) : "",
    subject: author ?? "",
    zoneScope: c.req.query("zone") === "all" ? "all" : "current",
    resultCount: page.items.length,
    offset,
    detail: firstScreenDetail ?? (sharedFirstScreen ? "first_screen_miss" : undefined),
    outcome: page.items.length ? "ok" : "empty",
  });
  const body=JSON.stringify({...page,sort:sortKey});
  await storeVerifiedPage(body,page.items);
  if (sort !== "random") writeBoardCache(c.env,c.executionCtx,cacheKey,JSON.stringify(candidates));
  return publicBoardResponse(body, allowNsfw, "origin", `${timing}, query;dur=${(performance.now() - queryStarted).toFixed(1)}, social;desc=${socialLayer}`);
}

/**
 * 類型列每顆籤後面的張數（catalogTagCounts）與分級選單各級的張數（ratingCounts，不套分級本身）：條件跟榜單一樣，快取也走榜單那一套
 * （看的人開沒開成人內容分開放，審核一動就換一份）。
 */
app.get("/v1/tags/counts", (c) => retryAggregateRevision(c, async minimumRevision => {
  const zone = parseZone(c.req.query("zone"));
  const responseTtl = publicResponseCacheTtl(c.env.PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS, 1800);
  const useProjection = responseTtl > 0 && !!c.env.PUBLIC_CATALOG && c.env.PUBLIC_CATALOG_COUNTS_ENABLED === 'true';
  const accessStarted = performance.now();
  const [{ allowNsfw, unlockedTags }, moderation] = await Promise.all([viewerDiscoveryAccess(c), aggregateModeration(c, minimumRevision)]);
  const lockedTags = lockedDiscoveryKeys(unlockedTags);
  const proofStarted = performance.now();
  const proof = await proveCachedPublicAggregates(c.env, c.executionCtx, c.req.url, zone, moderation.revision);
  note(c, { proofRemainingMs: Math.max(0, proof.expiresAt - Date.now()) });
  if (proof.scheduled) note(c,{detail:'aggregate_proof_scheduled'});
  const proofMs = performance.now() - proofStarted;
  const timing = `${moderation.timing}, aggregate-proof;desc="${proof.scheduled ? "scheduled" : proof.hit ? "hit" : "miss"}";dur=${proofMs.toFixed(1)}`;
  // The long response cache can be reused only after the current proof agrees
  // about the catalog revision and excluded contributors.
  const key = await boardKey(c.req.url,
    responseTtl ? `tag-counts-v2:${moderation.revision}:${useProjection ? "projected" : "source"}` : moderation.revision,
    allowNsfw,undefined,{excludedCardIds:proof.excludedCardIds}, undefined, false, undefined, c.env.INDEXED_CATALOG_ACTIVE, lockedTags);
  const cacheStarted=performance.now();
  const hit = await readBoardCache(c.env, c.executionCtx, key);
  const cacheMs=performance.now()-cacheStarted;
  note(c, {tagCountsTiming: {
    proof: proof.scheduled ? "scheduled" : proof.shared ? "shared" : proof.hit ? "cached" : "cold",
    accessRevisionMs: proofStarted - accessStarted, proofMs, cacheMs,
  }});
  if (hit && responseTtl) note(c,{detail:'tag_counts_response_hit'});
  const filters = hit ? undefined : tagFilters(c, allowNsfw);
  if (filters === null) return c.json({ error: "too_many_tags" }, 400);
  const scope = { indexedCatalog: c.env.INDEXED_CATALOG_ACTIVE, zone, ...filters, lockedTags, allowNsfw, maxRating: maxRatingOf(c), excludedCardIds:proof.excludedCardIds };
  const projected = hit || !useProjection || proof.excludedCardIds.length ? null : await tryProjectedCatalogCounts(c.env, scope, moderation.revision);
  const body = hit?.body ?? JSON.stringify(projected ?? await catalogAndRatingCounts(c.env.DB, scope));
  if (projected) note(c,{detail:'tag_counts_projection'});
  if ((proof.scheduled || proof.excludedCardIds.length) && !hit) await confirmAggregateRevision(c.env.DB,moderation.revision);
  if (proof.expiresAt <= Date.now()) throw new AggregateProofExpired(true, moderation.revision);
  if (!hit) writeBoardCache(c.env, c.executionCtx, key, body, responseTtl ? {ttlSeconds:responseTtl} : {});
  return publicBoardResponse(body, allowNsfw, hit?.layer ?? "origin", hit && responseTtl ? `${timing}, verified-cache;dur=${cacheMs.toFixed(1)}` : timing);
}));

app.get("/v1/game-tags/counts", c => retryAggregateRevision(c, async minimumRevision => {
  const [adult, moderation, gameRevision] = await Promise.all([viewerAllowsNsfw(c), aggregateModeration(c, minimumRevision),
    c.env.DB.prepare("SELECT revision FROM game_tag_projection_clock WHERE id=1").first<number>("revision")]);
  const proof = await proveCachedPublicAggregates(c.env, c.executionCtx, c.req.url, undefined, moderation.revision);
  note(c, { proofRemainingMs: Math.max(0, proof.expiresAt - Date.now()) });
  const rating = maxRatingOf(c);
  const key = await discoveryCacheKey(c.req.url, moderation.revision, proof.expiresAt,
    ["game_tag_counts", gameRevision, adult, rating, proof.excludedCardIds]);
  const expiration = { expiresAt: Math.min(proof.expiresAt, Date.now()+600_000), ttlSeconds: 600 };
  const result = await readOrFillDiscoveryCache(c.env, c.executionCtx, key, expiration, async () => {
    const counts = await gameTagCounts(c.env.DB, adult, rating, proof.excludedCardIds);
    if (proof.scheduled || proof.excludedCardIds.length) await confirmAggregateRevision(c.env.DB, moderation.revision);
    return JSON.stringify({ counts });
  }, outcome => note(c, { detail: `game_tag_counts_${outcome}` }));
  if (proof.expiresAt <= Date.now()) throw new AggregateProofExpired(true, moderation.revision);
  return publicBoardResponse(result.body, adult, result.layer, "game-tags");
}));

/** 平台預設分類與玩法固定目錄（四組＋五語顯示名）：公開上架至少需命中其中一項的顯示名。 */
app.get("/v1/tags/catalog", (c) => c.json({ groups: TAG_GROUPS, items: PRESET_TAG_CATALOG }));

/** 這一區最常見的標籤，給榜單的類型篩選列。標籤分佈變得慢，快取久一點。 */
app.get("/v1/tags", (c) => {
  const limit = Math.max(1, clamp(c.req.query("limit"), 24, 60));
  const offset = clamp(c.req.query("offset"), 0, 10_000);
  const zone = parseZone(c.req.query("zone"));
  const query = c.req.query("q")?.trim() || undefined;
  const catalogTags = !!c.env.PUBLIC_CATALOG && c.env.PUBLIC_CATALOG_TAGS_ENABLED === "true";
  return cachedJson(c, async (revision,excludedCardIds) => {
    const projected = excludedCardIds.length ? null : await tryProjectedTopTags(c.env, revision, zone, limit + 1, query, offset);
    if (projected) note(c,{detail:'tag_frequency_projection'});
    const rows = projected ?? await topTags(c.env.DB, zone, limit + 1, query, offset, excludedCardIds, c.env.INDEXED_CATALOG_ACTIVE);
    return { items: rows.slice(0, limit), hasNext: rows.length > limit, limit, offset };
  }, { discovery: { operation: "tags", scope: [zone, query, limit, offset, catalogTags] } });
});

/** 這一區的原作清單，給搜尋頁的「熱門原作」與原作篩選。只算一般內容；分佈變得慢，快取久一點。 */
app.get("/v1/fandoms", (c) => {
  const limit = Math.max(1, clamp(c.req.query("limit"), 24, 60));
  const offset = clamp(c.req.query("offset"), 0, 10_000);
  const zone = parseZone(c.req.query("zone"));
  const query = c.req.query("q")?.trim() || undefined;
  return cachedJson(c, (_revision,excludedCardIds) => rankedFandoms(c.env.DB, zone, query, excludedCardIds, c.env.INDEXED_CATALOG_ACTIVE), {
    discovery: { operation: "fandoms", scope: [zone, query] },
    fresh: body => {
      const rows = fandomPage(JSON.parse(body), lang(c), limit + 1, offset);
      return JSON.stringify({ items: rows.slice(0, limit), hasNext: rows.length > limit, limit, offset });
    },
  });
});

/**
 * 原作的候選：作者填原作時打字，這裡去 Wikidata 找（幾種語言同時搜），回幾筆帶編號、名字、一句說明。
 * 選了哪一筆由送審或審核那條路存進本站，這裡不落庫。對方的結果照一般清單的規則快取幾分鐘。
 */
app.get("/v1/fandom-lookup", (c) =>
  cachedJson(c, async () => {
    const q = c.req.query("q")?.trim() ?? "";
    if ([...q].length < 1 || [...q].length > 80) return { items: [] };
    return { items: await wikidata.search(q) };
  }, { edgeOnly: true }),
);

/**
 * 搜尋框打字時的建議：標籤、原作、卡名各幾個。只給一般內容；
 * 卡名照榜單排除未解鎖與個人隱藏的類型，同一組條件可以共用快取。
 */
app.get("/v1/suggest", async (c) => {
  const q = c.req.query("q")?.trim() ?? "";
  const zone = parseZone(c.req.query("zone"));
  const lockedTags = lockedDiscoveryKeys((await viewerDiscoveryAccess(c)).unlockedTags);
  const excludeTags = (() => {
    const raw = c.req.query("hide")?.trim();
    if (!raw) return undefined;
    const names = new Set(raw.split(",").flatMap((k) => tagNamesFor(k.trim()) ?? []));
    return names.size ? [...names] : undefined;
  })();
  const l = lang(c);
  // 事件名與字在快取外先記：命中快取時也算一次建議（結果數只有算過才有，命中那次照中間件的預設記 ok）
  note(c, { event: "suggest", term: shapeTerm(q), zoneScope: "current" });
  return cachedJson(c, async (_revision,excludedCardIds) => {
    if (!q) return { tags: [], fandoms: [], cards: [] };
    const [tags, fandoms, cards] = await Promise.all([
      topTags(c.env.DB, zone, 5, q, 0, excludedCardIds, c.env.INDEXED_CATALOG_ACTIVE),
      topFandoms(c.env.DB, zone, 5, q, 0, l, excludedCardIds, c.env.INDEXED_CATALOG_ACTIVE),
      listCards(c.env.DB, { indexedCatalog: c.env.INDEXED_CATALOG_ACTIVE, zone, q, excludeTags, lockedTags, excludedCardIds, sort: "relevance", limit: 5, offset: 0, allowNsfw: false }),
    ]);
    const items = cards.rows.map((r) => {
      const { num, name, avatarUrl, coverSensitive, ...card } = toDiscoveryCard(r,l);
      return { num, name, avatarUrl, coverSensitive,
        ...('coverAlternateUrl' in card ? { coverAlternateUrl: card.coverAlternateUrl } : {}),
        ...('coverAlternatePending' in card ? { coverAlternatePending: card.coverAlternatePending } : {}),
      };
    });
    // 建議有沒有幫上忙，看的是空結果率有沒有跟著降：記成自己的事件，跟搜尋分開數
    note(c, { resultCount: tags.length + fandoms.length + items.length, outcome: tags.length + fandoms.length + items.length ? "ok" : "empty" });
    return { tags, fandoms, cards: items };
  }, { discovery: { operation: "suggest", scope: [zone, q, l, [...(excludeTags ?? [])].sort(), lockedTags] } });
});

/** 作者榜：按作品在本站的合計排。 */
app.get("/v1/authors", (c) => {
  return cachedJson(c, async (_revision,excludedCardIds,allowNsfw) => {
    const sortParam = c.req.query("sort");
    const sort = sortParam === "cards" || sortParam === "hot" ? sortParam : "talk";
    const limit = Math.max(1, clamp(c.req.query("limit"), 24, 100));
    const offset = clamp(c.req.query("offset"), 0, 10_000);
    const { rows, hasNext } = await listAuthors(c.env.DB, {
      zone: parseZone(c.req.query("zone")),
      q: c.req.query("q")?.trim() || undefined,
      sort, limit, offset, allowNsfw, excludedCardIds,
    });
    return { items: rows.map(toAuthor), hasNext, limit, offset, sort };
  }, { readAdultAccess: () => viewerAllowsNsfw(c), fresh: async (body) => {
    const page = JSON.parse(body) as { items: { handle: string | null }[] };
    const stats = await publicFollowStats(c.env.DB, page.items.map((a) => a.handle ?? ""));
    // 沒有成員列的作者（只有上游身分）不能被關注：人數 0
    page.items = page.items.map((a) => {
      const s = a.handle ? stats.get(a.handle) : undefined;
      return { ...a, followers: s?.followers ?? 0, following: s ? s.following : 0 };
    });
    return JSON.stringify(page);
  } });
});

/** Owner fallback for host-private legacy assets; never forwards credentials to a guessed provider. */
async function checkedCardAccess(c:Context<{Bindings:Env;Variables:{ev:Pending}}>,row:AccessRow,surface:VisibilityReadSurface='detail',policy?:AccessPolicy|null){
  try{return await currentCardAccess(c.env,row,surface,policy);}
  catch(error){
    c.header('Cache-Control','private, no-store');c.header('X-Robots-Tag','noindex, nofollow');
    throw error;
  }
}


async function ownCardView(c:Context<{Bindings:Env;Variables:{ev:Pending}}>,id:string,row:Awaited<ReturnType<typeof getCard>>,entry?:'author-reference'){
 const own=await readOwnCardView(c.env,id,row,lang(c),bearerOf(c),providerOf(c),entry);
 if(own)await assertRegionCard(c,row??own);
 return own;
}

/** Owner-only identity resolution for authoring; public viewing keeps its adult gate. */
app.get('/v1/me/cards/:id/author-reference', async c => {
  if (!bearerOf(c)) throw new HttpError(401, 'missing bearer token');
  const entry = await cardEntry(c.env, c.req.param('id'), providerOf(c));
  const row = entry.blocked ? entry.row : entry.link.row;
  const source = entry.blocked ? entry.row.source_role_id : entry.link.source?.roleId;
  const own = await ownCardView(c, source ?? c.req.param('id'), row, 'author-reference');
  if (!own) throw new HttpError(404, 'card not found');
  c.header('Cache-Control', 'private, no-store');
  c.header('X-Robots-Tag', 'noindex, nofollow');
  const metadata = row ? toCard(row, lang(c)) : null;
  return c.json({ num: own.num, provider: own.provider, sourceRoleId: own.sourceRoleId ?? own.roleId,
    ...(metadata?.fandom ? { fandom: metadata.fandom } : {}),
    ...(metadata?.fandomKey ? { fandomKey: metadata.fandomKey } : {}),
  });
});

/** 年度榜單積分（年冠）：結算前是暫定排名，結算後照快照。匿名可讀，公開資料只有名次、分數與作者公開資料。 */
app.get('/v1/rankings/annual',async c=>{
  const zone=c.req.query('zone')??'all';
  if(zone!=='all'&&zone!=='clean')throw new HttpError(400,'annual_zone');
  const year=Number(c.req.query('year')??annualYearOf(Date.now()));
  if(!isAnnualYear(year))throw new HttpError(400,'annual_year');
  return cachedJson(c,()=>annualBoard(c.env,year,zone),{edgeOnly:true});
});

/** 成就榜：author＝作者成就（創作與榜單），all＝綜合（不含消費、邀請，只收公開徽章的成員）；period＝all 或 YYYY-MM。 */
app.get('/v1/rankings/achievements',async c=>{
  const board=c.req.query('board')??'author';
  if(board!=='author'&&board!=='all')throw new HttpError(400,'achievement_board');
  const period=c.req.query('period')??'all';
  if(period!=='all'&&(!monthRange(period)||period<'2026-09'||period>currentMonth()))throw new HttpError(400,'achievement_period');
  return cachedJson(c,()=>achievementBoard(c.env,board,period),{edgeOnly:true});
});

app.get('/v1/cards/:id/honors',async c=>{
 const {row,policy}=await readAccessCard(c.env.DB,c.req.param('id'),providerOf(c));
 if(!row||row.public_blocked)throw new HttpError(404,'card not found');
 const access=await checkedCardAccess(c,row,'detail',policy);
 if(!access.reachable||(!access.managed&&row.status!=='approved'&&row.status!=='unlisted'))throw new HttpError(404,'card not found');
 await assertRegionCard(c,row);
 if((isAdult(row)||access.access==='unlisted')&&!await viewerAllowsAdultContent(c))throw new HttpError(403,'adult_content');
 c.header('Cache-Control','private, no-store');
 return c.json({items:await allCardHonors(c.env.DB,Number(row.id))});
});
app.get('/v1/cards/:id/quality', async c => {
  c.header('Cache-Control', 'private, no-store');
  const { row,policy } = await accessLink(c.env, c.req.param('id'), providerOf(c));
  if (!row) throw new HttpError(404, 'card not found');
  const access = await checkedCardAccess(c, row,'detail',policy);
  if (!access.reachable) throw new HttpError(404, 'card not found');
  await assertRegionCard(c, row);
  if ((isAdult(row) || access.access === 'unlisted') && !(await viewerAllowsNsfw(c, { card: true }))) {
    throw new HttpError(403, 'adult_content');
  }
  // The unlisted link resolves to the saved source. Its old approved revision may have different content.
  const quality = access.access === 'unlisted'
    ? { length: null, deepPlay: null }
    : await readCardQuality(c.env.DB, row.id, row.approved_version_id);
  const target = { id: row.id, provider: providerOf(c), authorNumId: row.author_num_id,
    adult: isAdult(row) || access.access === 'unlisted', rewardEligible: row.status === 'approved' };
  const signals = await snapshot(c.env, ['card-quality-social', row.id, row.comment_revision, row.score_revision], 30, async () => {
    const [score, comments] = await Promise.all([
      publicScore(c.env,{...target,scoreRevision:row.score_revision},null,c.executionCtx),
      countTop(c.env.DB, { kind: 'card', card: target }),
    ]);
    return { rating: score.sufficient && score.average !== null ? { average: score.average, count: score.count } : null, comments };
  }, c.executionCtx);
  return c.json({ ...quality, ...signals.value });
});

app.get('/v1/cards/:id/alternate-cover', async c => {
  c.header('Cache-Control','private, no-store');
  const revision = c.req.query('revision');
  const id = c.req.param('id');
  if (!revision || !ALTERNATE_COVER_KEY.test(revision) || !/^\d{6,}$/.test(id)) throw new HttpError(404,'card not found');
  const {row,policy} = await readAccessCard(c.env.DB,id,undefined,true);
  if (!row || row.public_blocked || row.board_hidden || approvedAlternateCover(row,JSON.parse(row.tags)) !== revision) {
    throw new HttpError(404,'card not found');
  }
  const access = await checkedCardAccess(c,row,'metadata',policy);
  if (!access.indexable || access.access !== 'public') throw new HttpError(404,'card not found');
  await assertRegionCard(c,row);
  const share = c.req.query('variant') === 'share';
  const image = await alternateCoverImage(c.env,revision,share ? 'share' : 'list');
  if (image) return image;
  if (share) return c.redirect(siteOgImage('default',c.req.query('locale') ?? 'zh-Hant'),302);
  throw new HttpError(404,'cover not found');
});

async function suspendedPreview(c:Context<{Bindings:Env;Variables:{ev:Pending}}>,row:NonNullable<Awaited<ReturnType<typeof getCard>>>) {
  c.header('Cache-Control','private, no-store');
  c.header('X-Robots-Tag','noindex, nofollow');
  const own=await ownCardView(c,row.source_role_id,row);
  if(!own)throw new HttpError(404,'card not found');
  if(isAdult(row) && !(await viewerAllowsNsfw(c,{card:true})))throw new HttpError(403,'adult_content');
  return {...own,status:'private' as const};
}

async function cardDetail(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, id: string, view: boolean) {
  const requestedProvider = c.req.header('X-Provider');
  c.header('Vary', 'X-Provider', { append: true });
  const forClient = <T extends {provider:string}>(card: T) => ({ ...card, provider: responseProvider(card.provider, requestedProvider) });
  const entry = await cardEntry(c.env, id, providerOf(c));
  if (entry.blocked) {
    const own = await suspendedPreview(c,entry.row);
    return c.json({...forClient(own), ...shareFields(c,'author')});
  }
  const link = entry.link;
  let row = link.row;
  if(!row&&c.env.WORK_SHARING_ENABLED==='true'&&providerOf(c)===DEFAULT_PROVIDER){
    c.header('Cache-Control','private, no-store');c.header('X-Robots-Tag','noindex, nofollow');
    row=await registerLegacyShare(c.env,link.source?.roleId??id,()=>viewerAllowsAdultContent(c));
    if(!row){
      const own=await ownCardView(c,link.source?.roleId??id,row);
      await bumpOp(c.env.DB,'visibility_read','detail',own?'allow':'denied');
      if(own)return c.json({...forClient(own),canInteract:false,listed:false,...shareFields(c,'author')});
      throw new HttpError(404,'card not found');
    }
  }
  const access = row ? await checkedCardAccess(c,row,'detail',link.policy) : null;
  if(access&&(access.managed||row?.status==='unlisted')){
    c.header('Cache-Control','private, no-store');
    if(!access.indexable)c.header('X-Robots-Tag','noindex, nofollow');
  }
  if (access && !access.reachable&&(access.managed||row?.status==='unlisted')) {
    const own = await ownCardView(c,link.source?.roleId??id,row);
    if (own) return c.json({...forClient(own),...shareFields(c,'author')},200,{'Cache-Control':'private, no-store'});
    if(row&&access.access==='private'){
      // 玩過這張私卡的人照樣打得開，但新朋友打不開：分享鈕要看的是後者，所以一樣是 author
      const played=await privatePlayerCard(c.env,row,bearerOf(c),lang(c),'detail',()=>viewerAllowsAdultContent(c));
      if(played)return c.json({...forClient(played),...shareFields(c,'author')});
    }
    throw new HttpError(404,'card not found');
  }
  if(row)await assertRegionCard(c,row);
  if (row && access?.reachable && access.access==='unlisted') {
    c.header('Cache-Control','private, no-store');
    c.header('X-Robots-Tag','noindex');
    // Saved source content has not been classified by the approval snapshot.
    // Check the conservative adult gate before fetching any source fields.
    if (!(await viewerAllowsNsfw(c,{card:true}))) throw new HttpError(403,await viewerCountryRegion(c)==='CN'?'region_unavailable':'adult_content',undefined,{reason:'unrated'});
    row=await unlistedCardRow(c.env,row);
  }
  // 榜單審核與連結存取分開；公開資料仍由來源平台授權。
  if (!row || (row.status !== 'approved' && !access?.reachable)) {
    if (row && isAdult(row) && !(await viewerAllowsNsfw(c, { card: true }))) throw new HttpError(403,'adult_content');
    const preview = await linkPreview(c.env,id,link,lang(c));
    if (preview) return c.json({...forClient(preview),...shareFields(c,'link')},200,{'Cache-Control':'private, no-store'});
    const own = await ownCardView(c, link.source?.roleId ?? id, row);
    if (own) return c.json({...forClient(own),...shareFields(c,'author')}, 200, { "Cache-Control": "private, no-store" });
    throw new HttpError(404, "card not found");
  }
  // 成人內容：沒開（或沒登入、沒驗年齡）的人拿不到內容，但要知道「這是成人內容、要登入／驗年齡」
  // 才能引導（owner 2026-09-08 改成 Steam 式的門，不是 404）。403 只透露這一件事，內容一個欄位都不給。
  const requiresAdult = isAdult(row) || access?.access === 'unlisted';
  const allowNsfw = requiresAdult ? await viewerAllowsNsfw(c, { card: true }) : false;
  if (requiresAdult && !allowNsfw) throw new HttpError(403, "adult_content");
  // 卡片瀏覽只在這裡記一次。HTML 殼那條路（page_html）多半是抓取器，卡片頁替作者發的
  // 「其他作品」副請求則是 /v1/cards?author=，兩者都不算一次瀏覽，否則分母會被灌水三倍。
  // 對話頁為了換 manifest 也讀這一條（view=0）：那不是一次瀏覽，卡片頁已經記過、從主畫面圖示直接進來的更不是
  if (view) note(c, { event: "card_view", subject: row.source_role_id, zoneScope: "current" });
  // 過了成人門的人拿一把「加到主畫面」的鑰匙：manifest 與圖示是瀏覽器抓的，帶不了登入（src/shortcut.ts）
  const secret = c.env.SHORTCUT_SECRET;
  const shortcutKey = allowNsfw && secret ? await signShortcutKey(secret, row.id) : undefined;
  const card = toCard(row, lang(c), true);
  // 「這張卡用了哪些組件」給所有人看，不受遊戲專區開關影響（owner 2026-12-24），也不限遊戲卡。
  const used = access?.access === 'public' ? await usedGameComponents(c.env.DB, row.approved_version_id, lang(c), () => viewerAllowsNsfw(c, { card: true })) : null;
  // 遊戲區塊（宣傳圖、類型票）只算給遊戲專區開著的人；其他人連查都不查，回應過濾再保一層。
  const gamesOpen = card.isGame || bearerOf(c) ? await featureOn(c, "games") : false;
  const pendingPromo = gamesOpen && bearerOf(c) && access?.access === 'public' ? await pendingGamePromoImages(c.env.DB, Number(row.id)) : null;
  const gameViewer = gamesOpen && (card.isGame || pendingPromo) ? await scoreViewer(c) : null;
  const ownerHasPendingPromo = !!pendingPromo && pendingPromo.member_id === gameViewer?.memberId;
  const promoImages = gamesOpen && card.isGame && !card.coverSensitive && access?.access === 'public'
    ? await publishedPromoImages(c.env.DB, Number(row.id), row.approved_version_id) : [];
  const gameDetail = gamesOpen && card.isGame && access?.access === 'public' && !ownerHasPendingPromo ? await (async () => {
    const adult = await viewerAllowsNsfw(c, { card: true });
    const memberId = gameViewer?.memberId ?? null;
    const gameVote = await gameVoteEligibility(c.env, row, memberId, bearerOf(c)).catch(error => {
      if (error instanceof HttpError && error.status === 503) return undefined;
      throw error;
    });
    const gameTagVotes = await cardGameTagVotes(c.env.DB, row, memberId, adult);
    return { gameTagVotes, ...(gameVote ? { gameVote } : {}) };
  })() : {};
  const gamePromo = ownerHasPendingPromo ? { isGame: false, promoImages: JSON.parse(pendingPromo.promo_images) }
    : promoImages.length ? { promoImages } : {};
  // 打賞連結只在單卡頁給（卡片頁的作者區塊用）；榜單一頁幾十張卡，用不到也不該多帶
  // 拿著連結才打得開：unlisted，或已從探索拿掉（delisted）但連結照樣能玩
  const audience = access?.access==='unlisted'||(access?.managed&&!access.indexable) ? 'link' : 'public';
  return c.json({ ...forClient(card), ...(used?.items.length ? { usedComponents: used.items } : {}), ...gameDetail, ...gamePromo, ...(access&&(access.managed||access.access==='unlisted')?{canInteract:true,listed:access.indexable,...(access.access==='unlisted'?{status:'unlisted'}:{})}:{}), author: { ...card.author, tips: readTipLinks(row.author_tip_links) }, ...(shortcutKey ? { shortcutKey } : {}), ...shareFields(c,audience) }, 200, ownerHasPendingPromo||card.isGame||used?.adult||allowNsfw||access?.managed ? { "Cache-Control": "private, no-store" } : {});
}

app.get("/v1/cards/:id", async c => {
  try {
    return await cardDetail(c, c.req.param("id"), c.req.query("view") !== "0");
  } catch (error) {
    const d1Failure = d1TransientFailure(error);
    if (d1Failure) {
      c.set("summaryFailure", d1Failure);
      note(c, { outcome: "unavailable", detail: d1Failure });
      return c.json({ error: "temporarily_unavailable" }, 503, { "Cache-Control": "private, no-store", "Retry-After": "2" });
    }
    if (error instanceof HttpError && error.status === 503) c.header("Retry-After", "2");
    throw error;
  }
});

for (const method of ["put", "delete"] as const) app[method]("/v1/cards/:id/game-tags/:tagId", async c => {
  c.header("Cache-Control", "private, no-store");
  const member = await requireMember(c);
  const card = await getCard(c.env.DB, c.req.param("id"), providerOf(c));
  if (!card || card.status !== "approved" || card.is_game !== 1 || card.board_hidden) throw new HttpError(404, "card_not_found");
  const access = await checkedCardAccess(c, card);
  if (access.access !== "public" || !access.reachable) throw new HttpError(404, "card_not_found");
  await assertRegionCard(c, card);
  const adult = await viewerAllowsNsfw(c, { card: true });
  if (isAdult(card) && !adult) throw new HttpError(403, "adult_content");
  return c.json(await saveGameVote(c.env, card, member, bearerOf(c)!, c.req.param("tagId"), adult, method === "delete"));
});

app.post("/v1/short-links", bodyLimit({ maxSize: 1024 }), c => {
  return issueShortLink(c, async id => {
    const result = await cardDetail(c, id, false);
    const { id: cardId, num, audience } = await result.json<{ id: string; num: number; audience: string }>();
    if (audience !== "public" && audience !== "link") throw new HttpError(404, "card not found");
    return { id: cardId, num };
  });
});

/**
 * 遊玩頁給卡內分享鈕用的兩個欄位（design：docs/studio/tasks/2026-10-25-card-share-context/design.md）：
 * audience 是拿到分享連結的新朋友打不打得開：author＝打不開（私卡，只有作者與玩過的人）、link＝有連結就行、public＝所有人；shareContext 是平台的分享情境開關
 * （SHARE_CONTEXT_ENABLED；關著時遊玩頁不轉送 ?share=，卡片拿到的情境碼一律是 null）。
 */
function shareFields(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, audience: 'author' | 'link' | 'public') {
  return { audience, ...(c.env.SHARE_CONTEXT_ENABLED === 'true' ? { shareContext: true } : {}) };
}

/**
 * 把一張卡加到主畫面：卡片專屬的 manifest 與圖示。設計見 src/shortcut.ts。
 *
 * 兩條路都是瀏覽器自己抓的（沒有 Authorization）：不在榜一律 404；成人內容要帶有效的鑰匙（?k=），
 * 沒有就 404。快取期短：名字與頭像每小時同步一次，圖示另有自己的 Cache API 快取。
 */
async function shortcutCard(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>) {
  let row = await getCard(c.env.DB, c.req.param("id") ?? "");
  if (!row || row.provider !== DEFAULT_PROVIDER || row.public_blocked) throw new HttpError(404, "card not found");
  const access=await checkedCardAccess(c,row,'metadata');
  if(access.managed||row.status==='unlisted'){
    c.header('Cache-Control','private, no-store');
    if(!access.reachable)throw new HttpError(404,'card not found');
  }else if(row.status!=='approved')throw new HttpError(404,'card not found');
  await assertRegionCard(c,row);
  const key = c.req.query("k");
  const adult=isAdult(row)||access.access==='unlisted';
  if (adult && !(await verifyShortcutKey(c.env.SHORTCUT_SECRET, row.id, key))) throw new HttpError(404, "card not found");
  if(access.access==='unlisted'){
    c.header('X-Robots-Tag','noindex');
    row=await unlistedCardRow(c.env,row);
  }
  return { row, key: adult ? key : undefined, managed:access.managed||access.access==='unlisted' };
}

app.get("/v1/cards/:id/manifest.webmanifest", async (c) => {
  const { row, key, managed } = await shortcutCard(c);
  return c.json(cardManifest(row, lang(c), key, { playApp: isPlayHost(requestHost(c)) }), 200, {
    "Content-Type": "application/manifest+json; charset=utf-8",
    // 快取期要短：瀏覽器安裝與更新檢查都讀這份，改了顯示模式（例如全螢幕）拿到一小時前的舊版就裝錯
    "Cache-Control": key||managed ? "private, no-store" : "public, max-age=60",
  });
});

/**
 * 請求打到哪個主機。注意本機 wrangler dev 會把網址與 Host 都改寫成第一條路由的主機（hearthroom.club），
 * 要驗卡片 App 網域得另起一個 `wrangler dev --host play.hearthroom.club` 的實例。
 */
const requestHost = (c: { req: { url: string; header: (k: string) => string | undefined } }): string =>
  c.req.header("host") ?? new URL(c.req.url).host;

/**
 * 站台自己的 manifest 在卡片 App 網域上不存在：那裡若裝得了範圍是「/」的站台 App，所有卡片 App
 * 就又被它罩住（Android 的已安裝判定看範圍）。主站照舊由資源層出檔。
 */
app.get("/manifest.webmanifest", async (c) => {
  if (isPlayHost(requestHost(c))) throw new HttpError(404, "not on this host");
  return c.env.ASSETS.fetch(c.req.raw);
});

export const iconCache = { namespace: "card-icon" };

// icon-192.png／icon-512.png 給 manifest（退路可以是 SVG）；touch-icon.png 給 iOS（退路是原圖）
app.get("/v1/cards/:id/:file{(icon-[0-9]+|touch-icon)\\.png}", async (c) => {
  const { row, managed } = await shortcutCard(c);
  const file = c.req.param("file");
  const raster = file === "touch-icon.png";
  const size = raster ? TOUCH_ICON_SIZE : iconSize(file.slice("icon-".length, -".png".length));
  const src = allowedImageUrl(row.background_url);
  // 沒頭像（或頭像不在放行主機上）：退回站台自己的圖示，至少還裝得起來
  const siteIcon = () => c.redirect(new URL(`/icons/icon-${size >= 512 ? 512 : 192}.png`, c.req.url).toString(), 302);
  if (!src) return siteIcon();

  const cache = await caches.open(iconCache.namespace);
  const key = new Request(`https://icon.invalid/${row.id}/${size}/${raster ? "raw" : "any"}?src=${encodeURIComponent(src.toString())}`);
  const hit = await cache.match(key);
  if (hit) {
    if(!managed)return hit;
    const headers=new Headers(hit.headers);headers.set('Cache-Control','private, no-store');
    return new Response(hit.body,{status:hit.status,headers});
  }

  const res = await fetch(src.toString(), { headers: { "User-Agent": "Hearthroom/0.1 (home screen icon)" } });
  if (!res.ok) return siteIcon();
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!type.startsWith("image/")) return siteIcon();
  const bytes = await res.arrayBuffer();

  const headers = { "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" };
  let out: Response | null = null;
  // 1. Images 綁定：裁成正方形、轉 PNG。帳號沒開 Images 時這裡會丟錯，往下退。
  if (c.env.IMAGES) {
    try {
      const png = await c.env.IMAGES.input(new Blob([bytes]).stream()).transform({ width: size, height: size, fit: "cover" }).output({ format: "image/png" });
      out = new Response(await png.response().arrayBuffer(), { status: 200, headers: { ...headers, "content-type": "image/png" } });
    } catch { out = null; }
  }
  // 2. 本來就是 PNG：原樣給。3. 其他格式：包一層 SVG（要原圖的 raster=1 除外）。
  if (!out && (type === "image/png" || raster)) out = new Response(bytes, { status: 200, headers: { ...headers, "content-type": type } });
  if (!out && bytes.byteLength <= SVG_WRAP_LIMIT) out = new Response(svgWrap(bytes, type, size), { status: 200, headers: { ...headers, "content-type": "image/svg+xml" } });
  if (!out) return siteIcon();
  c.executionCtx.waitUntil(cache.put(key, out.clone()));
  if(managed){
    const headers=new Headers(out.headers);headers.set('Cache-Control','private, no-store');
    return new Response(out.body,{status:out.status,headers});
  }
  return out;
});

/**
 * 作者自己的卡片清單（含尚未登記的）。
 *
 * 這條路刻意收到伺服器端而不是讓前端直接打上游：只有在這裡才有地方放邊緣快取，
 * 也才能把回應裁成畫面真的需要的欄位。細節見 src/mine.ts。
 */
async function ownedCardIdentity(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, roleId: string) {
  const me = await requireAuthor(c);
  const provider = providerOf(c);
  const token = c.req.header('Authorization')!.replace(/^Bearer\s+/i,'');
  const role = await hostGateway.read(c.env,token,roleId,provider);
  if (role.authorNumId !== me.accountNumId) throw new HttpError(403,'not the author of this card');
  if (role.creationMethod !== CREATION_METHOD) throw new HttpError(403,'only cards created on this site can be listed');
  const work = await workFor(c.env.DB,provider,role.roleId);
  const sourceProvider = work?.source_provider ?? provider;
  const sourceRoleId = work?.source_role_id ?? role.roleId;
  return {sourceProvider,sourceRoleId,cover:role.backgroundUrl || role.avatarUrl,eligible:allowsCoverControls(role.tags)};
}

app.get('/v1/me/cards/:roleId/cover', async c => {
  const {sourceProvider,sourceRoleId,cover} = await ownedCardIdentity(c,c.req.param('roleId'));
  const row = await c.env.DB.prepare(`SELECT ${COVER_FLAG_COLUMNS} FROM card_numbers WHERE provider=? AND source_role_id=?`)
    .bind(sourceProvider,sourceRoleId).first<CoverFlags>();
  return c.json(authorCoverState(row ?? {},cover),200,{'Cache-Control':'private, no-store'});
});

app.get('/v1/me/cards/:roleId/cover-alternate', async c => {
  const {sourceProvider,sourceRoleId} = await ownedCardIdentity(c,c.req.param('roleId'));
  const row = await c.env.DB.prepare('SELECT cover_alternate_key FROM card_numbers WHERE provider=? AND source_role_id=?')
    .bind(sourceProvider,sourceRoleId).first<CoverFlags>();
  const image = await alternateCoverImage(c.env,row?.cover_alternate_key,'original');
  if (!image) throw new HttpError(404,'cover not found');
  return image;
});

app.put('/v1/me/cards/:roleId/cover-alternate', bodyLimit({
  maxSize:ALTERNATE_COVER_MAX_BYTES, onError:c=>c.json({error:'cover_alternate_invalid'},400),
}), async c => {
  const {sourceProvider,sourceRoleId,cover,eligible} = await ownedCardIdentity(c,c.req.param('roleId'));
  await workPolicyGateway.owner(c.env,sourceProvider,sourceRoleId,c.req.header('Authorization')!.slice(7),true);
  await assertEntryEditable(c.env.DB,sourceProvider,sourceRoleId,Date.now());
  if (!eligible) throw new HttpError(409,'cover_alternate_tags_required');
  const num = await ensureCardNumber(c.env.DB,sourceProvider,sourceRoleId);
  const stored = await readCoverFlags(c.env.DB,num);
  await uploadAlternateCover(c.env,num,stored.cover_alternate_key ?? null,c.req.raw);
  return c.json({num,...authorCoverState(await readCoverFlags(c.env.DB,num),cover)},200,{'Cache-Control':'private, no-store'});
});

app.delete('/v1/me/cards/:roleId/cover-alternate', async c => {
  const {sourceProvider,sourceRoleId} = await ownedCardIdentity(c,c.req.param('roleId'));
  await workPolicyGateway.owner(c.env,sourceProvider,sourceRoleId,c.req.header('Authorization')!.slice(7),true);
  await assertEntryEditable(c.env.DB,sourceProvider,sourceRoleId,Date.now());
  await c.env.DB.prepare('UPDATE card_numbers SET cover_alternate_key=NULL,cover_alternate_digest=NULL WHERE provider=? AND source_role_id=? AND cover_alternate_key IS NOT NULL')
    .bind(sourceProvider,sourceRoleId).run();
  return c.body(null,204,{'Cache-Control':'private, no-store'});
});

app.post('/v1/me/card-identities', async c => {
  const body = await c.req.json().catch(() => null) as {roleId?:unknown;coverSensitive?:unknown;coverAlternate?:unknown}|null;
  if (typeof body?.roleId !== 'string' || !body.roleId || body.roleId.length > 128) throw new HttpError(400,'invalid_arguments');
  const sensitive = body.coverSensitive;
  const alternate = body.coverAlternate;
  if ((sensitive !== undefined && typeof sensitive !== 'boolean') ||
      (alternate !== undefined && typeof alternate !== 'boolean') || (sensitive === true && alternate === true)) {
    throw new HttpError(400,'invalid_arguments');
  }
  const {sourceProvider,sourceRoleId,cover,eligible} = await ownedCardIdentity(c,body.roleId);
  const token = c.req.header('Authorization')!.slice(7);
  const explicit = sensitive !== undefined || alternate !== undefined;
  if (explicit) {
    await workPolicyGateway.owner(c.env,sourceProvider,sourceRoleId,token,true);
    await assertEntryEditable(c.env.DB,sourceProvider,sourceRoleId,Date.now());
  }
  if (eligible && sensitive && !cover) throw new HttpError(409,'cover_mark_missing');
  const num = await ensureCardNumber(c.env.DB,sourceProvider,sourceRoleId);
  let stored = await readCoverFlags(c.env.DB,num);
  if (explicit || (!eligible && (stored.cover_author_sensitive === 1 || stored.cover_alternate_enabled === 1))) {
    if (!explicit) await workPolicyGateway.owner(c.env,sourceProvider,sourceRoleId,token,true);
    stored = await saveAuthorCover(c.env.DB,num,{eligible,sensitive,alternate}) ?? await readCoverFlags(c.env.DB,num);
  }
  return c.json({id:String(num),num,provider:sourceProvider,sourceRoleId,...authorCoverState(stored,cover)},200,{'Cache-Control':'private, no-store'});
});

app.get("/v1/me/cards", async (c) => {
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (!bearer) throw new HttpError(401, "missing bearer token");

  const page = Math.max(1, clamp(c.req.query("page"), 1, 500));
  const pageSize = Math.max(1, clamp(c.req.query("pageSize"), 24, 100));
  // 前端改過卡之後會帶 fresh=1：它知道自己剛寫過，比任何 TTL 都準。
  const fresh = c.req.query("fresh") === "1";
  const filterParam = c.req.query("filter");
  const filter: MineFilter = filterParam === "listed" || filterParam === "unlisted" ? filterParam : "all";
  const access=c.req.query('access');
  // nonpublic＝僅自己＋有連結：個人主頁「私密」分區要兩種一起排序、一起分頁
  if(access!==undefined&&!['private','unlisted','public','nonpublic'].includes(access))throw new HttpError(400,'invalid_arguments');
  // 搜尋關鍵字（卡名或簡介，繁簡互通）；太長的只取前 100 個字
  const q = [...(c.req.query("q") ?? "").trim()].slice(0, 100).join("");

  const provider = providerOf(c);
  if(access!==undefined&&(provider!==DEFAULT_PROVIDER||c.env.WORK_SHARING_ENABLED!=='true'))throw new HttpError(409,'visibility_disabled');
  // 讀取時本站 session 就認得出是誰，不必先跨洋問供應商（約 0.4 s）；卡片清單仍用這個人的 token 讀
  const started = performance.now();
  const me = await requestIdentity(c, bearer, provider);
  const identified = performance.now();
  const deviceHash = await hashDeviceToken(c.env, c.req.header("X-Device-Token"));
  const resolvedMemberForDevice = deviceHash ? await connectedMemberId(c.env.DB, provider, me.accountNumId) : null;
  if (resolvedMemberForDevice && deviceHash) await recordRewardDevice(c.env.DB, resolvedMemberForDevice, deviceHash, Date.now());
  const { body, source } = await loadMine(c.env, bearer, me, { page, pageSize, fresh, filter, provider, q, deviceHash, ...(access?{access:access as MineAccess}:{}) });

  const listedAt = performance.now();
  note(c, { event: "mine_view", resultCount: body.items.length, offset: (page - 1) * pageSize, detail: filter });
  c.header("X-Cache", source);
  // 這是私人資料：可以放進使用者自己的瀏覽器，但任何共用快取都不准碰。
  c.header("Cache-Control", "private, no-store");
  // 一頁的卡一起查（屬於哪個作品、卡號），不是每張各查兩趟：作者卡多時這一頁不該跟著張數變慢
  const sourceRoleIds = body.items.map((item) => item.roleId);
  const [works, talkCounts] = await Promise.all([
    worksFor(c.env.DB, provider, sourceRoleIds),
    publishedTalkCounts(c.env.DB, provider, me.accountNumId, sourceRoleIds),
  ]);
  const numbered = body.items.map((item) => { const work = works.get(item.roleId); return { provider: work?.source_provider ?? provider, roleId: work?.source_role_id ?? item.roleId }; });
  const numbers = await ensureCardNumbers(c.env.DB, numbered);
  const nums = [...new Set(numbers.values())];
  const unreadComments = new Map<number, number>();
  const memberId = nums.length ? await connectedMemberId(c.env.DB, provider, me.accountNumId) : null;
  if (memberId) {
    const rows = await c.env.DB.prepare(
      `SELECT card_id, CAST(json_extract(extra, '$.count') AS INTEGER) AS n FROM community_notifications
       WHERE event_key IN (SELECT value FROM json_each(?)) AND member_id=? AND read_at IS NULL AND created_at>=?`,
    ).bind(JSON.stringify(nums.map((n) => `card_comments:${n}`)), memberId, Date.now() - NOTIFICATION_RETENTION_MS).all<{ card_id: number; n: number }>();
    for (const r of rows.results) if (r.n > 0) unreadComments.set(Number(r.card_id), r.n);
  }
  const items = body.items.map((item, i) => {
    const work = works.get(item.roleId);
    const num = numbers.get(`${numbered[i]!.provider}\n${numbered[i]!.roleId}`)!;
    const source = work ? authoringSource(work, provider, item.roleId) : null;
    const newComments = unreadComments.get(num);
    return {...item, talkNum:talkCounts.get(item.roleId) ?? item.talkNum, num, detailId:String(num), provider, workId:work?.id, sourceProvider:source?.provider, sourceRoleId:source?.roleId, ...(newComments ? {newComments} : {})};
  });
  // 各段耗時（毫秒，不含任何資料）：認人、讀清單（含上游與登記狀態）、補作品與卡號
  c.header("Server-Timing", `identity;dur=${(identified - started).toFixed(1)}, list;dur=${(listedAt - identified).toFixed(1)}, works;dur=${(performance.now() - listedAt).toFixed(1)}`);
  return c.json({...body, items});
});

/** 作者主頁。這裡只認得他登記過的卡——本站看不到、也不該看到他的其他作品。 */
/**
 * 公開作者頁：網址是本站的公開 ID，不是上游的數字 ID。
 * 一個成員之後可能把卡關聯到多家供應商，作者頁把各家的卡合在一起看，並說明支援哪些供應商。
 * 不是「由哪家提供」——卡是作者的，供應商只是能玩它的地方（owner 2026-09-08）。
 */
app.get("/v1/authors/:handle", async (c) => {
  const handle = c.req.param("handle");
  const [member,allowNsfw,moderation]=await Promise.all([
    c.env.DB.prepare("SELECT id,public_cache_revision FROM members WHERE handle=? AND account_class='normal'").bind(handle).first<{id:string;public_cache_revision:string}>(),
    viewerAllowsNsfw(c),moderationRevision(c),
  ]);
  c.header('Cache-Control',allowNsfw?'private, no-store':'no-store');
  const result=await snapshot(c.env,['author',member?.id,handle,member?.public_cache_revision,moderation.revision,allowNsfw],300,()=>member?getAuthor(c.env.DB,member.id,allowNsfw):Promise.resolve(null),c.executionCtx);
  c.header('X-Cache',result.layer==='origin'?'miss':'hit');c.header('X-Cache-Layer',result.layer);
  const author=result.value;
  if (!author) throw new HttpError(404, "author has no registered cards");
  note(c, { event: "author_view", subject: handle, resultCount: author.card_count });
  if (allowNsfw) c.header("Cache-Control", "private, no-store");
  // 可見度與人數不進快照：剛改成隱藏、剛被關注，下一次讀就要反映
  const follows = author.handle ? (await publicFollowStats(c.env.DB, [author.handle])).get(author.handle) : undefined;
  return c.json({
    handle: author.handle,
    official: author.is_official === 1,
    name: author.author_name,
    avatar: author.author_avatar,
    bio: author.bio,
    tips: readTipLinks(author.tip_links),
    cardCount: author.card_count,
    talkTotal: author.talk_total ?? 0,
    joinedAt: author.joined_at,
    providers: author.providers,
    cover: author.cover ?? "",
    followers: follows?.followers ?? 0,
    following: follows ? follows.following : 0,
    followersVisibility: follows?.followersVisibility ?? "count",
    followingVisibility: follows?.followingVisibility ?? "count",
  });
});

/** 作者的關注／粉絲名單：由作者對應的公開設定決定能否查看（src/follow-visibility.ts）。 */
for (const kind of ["following", "followers"] as const) {
  app.get(`/v1/authors/:handle/${kind}`, async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await countedFollowList(c, kind, () => followList(c.env.DB, { handle: c.req.param("handle") }, kind, listOffset(c))));
  });
}
/**
 * 本人查看自己的粉絲與關注名單，不受自己的公開設定影響。
 * 關注名單另開一條：/v1/me/following 是圖書館那份（含簡介、不數總數），/v1/me/following/:target 是關注開關。
 */
for (const [path, kind] of [["/v1/me/followers", "followers"], ["/v1/me/following-list", "following"]] as const) {
  app.get(path, async (c) => {
    c.header("Cache-Control", "private, no-store");
    const member = await requireMember(c);
    return c.json(await countedFollowList(c, `own_${kind}`, () => followList(c.env.DB, { memberId: member.id }, kind, listOffset(c))));
  });
}
const listOffset = (c: Context) => Math.min(100000, Math.max(0, Math.floor(Number(c.req.query("offset")) || 0)));
async function countedFollowList<T>(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, kind: "following" | "followers" | "own_followers" | "own_following", read: () => Promise<T>): Promise<T> {
  try {
    const page = await read();
    c.executionCtx.waitUntil(bumpOp(c.env.DB, "follow_list", kind, "success"));
    return page;
  } catch (error) {
    const outcome = error instanceof HttpError && error.status === 403 ? "not_public" : error instanceof HttpError && error.status === 404 ? "not_found" : "error";
    c.executionCtx.waitUntil(bumpOp(c.env.DB, "follow_list", kind, outcome));
    throw error;
  }
}

/**
 * 登入者在本站的身分：公開 ID、加入時間、連結了哪些供應商帳號、是不是審核人。
 * 第一次呼叫就建成員——所以登入後前端立刻問一次，「我的」頁才有 ID 可顯示。
 */
app.post('/v1/me/card-sync', () => {throw new HttpError(410,'service_retired')});
app.get('/v1/me/card-copies/:roleId',async(c)=>{
 const member=await requireMember(c);const provider=providerOf(c);const bearer=c.req.header('Authorization')!.slice(7);
 // Ownership is checked by the upstream even for a card not registered in the community.
 const r=await fetch(`${openApiBaseOf(c.env,provider)}/open/v1/role/detail?roleId=${encodeURIComponent(c.req.param('roleId'))}`,{headers:{Authorization:`Bearer ${bearer}`},signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw new HttpError(404,'card not found');const role=await r.json() as {accountNumId:number};
 if(role.accountNumId!==member.externalId)throw new HttpError(403,'not the author of this card');
 // A saved draft gets its works row only on first submission; the editor's chat test
 // still needs the verified role itself as the playable source before that.
 const copies=await copiesFor(c.env.DB,provider,c.req.param('roleId'));
 if(!copies.length)copies.push({provider,roleId:c.req.param('roleId'),status:'source',error:'',updatedAt:0});
 const requestedProvider = c.req.header('X-Provider');
 return c.json({copies:copies.map(copy=>({...copy,provider:responseProvider(copy.provider,requestedProvider)}))},200,{'Cache-Control':'no-store'});
});
/**
 * 卡片封面的同網域來源，給主網域的圖片轉換用（web/src/lib/card-thumb.ts）。
 * 縮圖只在主網域轉一次、邊緣快取後所有網域共用：每個網域各轉一次就各收一次錢（owner 2026-09-26）。
 * 來源放在自己的網域上，轉換設定的「來源」只需允許本網域。只轉發白名單上的來源與路徑形狀，而且必須是圖。
 */
const MEDIA_ART_PATH = /^(?:(?:versions|media)\/[A-Za-z0-9-]{1,80}|card-media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
type ArtSource = { origin: string; path: RegExp; animatedPreview?: boolean };
const MEDIA_ART_SOURCE: ArtSource = { origin: "https://assets.arkolink.com", path: MEDIA_ART_PATH, animatedPreview: true };
const OBJECTS_ART_SOURCE: ArtSource = { origin: "https://objects.lunatalk.ai", path: /^hosting\/[A-Za-z0-9-]{1,80}$/ };
const ART_SOURCES = new Map<string, ArtSource>([
  ["media", MEDIA_ART_SOURCE],
  ["arkolink", MEDIA_ART_SOURCE],
  ["objects", OBJECTS_ART_SOURCE],
]);
app.get("/v1/art/:source/*", async (c) => {
  const alias = c.req.param("source");
  // Cached pages can use the configured previous route for a fixed image source.
  const source = ART_SOURCES.get(alias) ?? (/^[a-z][a-z0-9_-]{1,31}$/.test(alias)
    ? alias === c.env.PREVIOUS_MEDIA_ART_ALIAS ? MEDIA_ART_SOURCE
      : alias === c.env.PREVIOUS_OBJECTS_ART_ALIAS ? OBJECTS_ART_SOURCE : undefined
    : undefined);
  const path = new URL(c.req.url).pathname.split("/").slice(4).join("/");
  if (!source || !source.path.test(path)) throw new HttpError(404, "not found");
  const raw = new URL(c.req.url).searchParams.get("raw") === "1" ? "?raw=1" : "";
  const upstream = await fetch(`${source.origin}/${path}${raw}`, { cf: { cacheEverything: true, cacheTtl: 31536000 } } as RequestInit);
  if (!upstream.ok) throw new HttpError(upstream.status === 404 ? 404 : 502, "art unavailable");
  const type = upstream.headers.get("content-type") ?? "";
  if (!type.startsWith("image/")) throw new HttpError(404, "not found");
  const art = (body: BodyInit | null, contentType: string, cache = "public, max-age=31536000, immutable") =>
    new Response(body, { headers: { "Content-Type": contentType, "Cache-Control": cache, "X-Content-Type-Options": "nosniff" } });
  if (!source.animatedPreview || type !== "image/webp" || raw) return art(upstream.body, type);
  // 動圖所有格子加起來超過 Cloudflare 轉換的上限就轉不了（連動的縮圖都出不來），改向 Harbor 要一份縮小、
  // 照樣會動的（見 Harbor media.Service.Preview）。Harbor 還沒縮好（正在縮別張、出錯）就先給原圖、只快取十分鐘，之後再來要。
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  if (animatedArea(bytes) <= CF_ANIMATION_LIMIT) return art(bytes, type);
  const base = configuredApiBase(c.env).replace(/\/$/, "");
  // 縮好的那份快取一年；404／出錯只快取一下（Harbor 剛上線、正在縮別張時會這樣），之後自己好。v＝快取版本，改規則時換一個
  const preview = base ? await fetch(`${base}/preview/${path}?v=1`, { cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 31536000, "404": 60, "500-599": 0 } } } as RequestInit).catch(() => null) : null;
  if (preview?.ok && preview.headers.get("content-type") === "image/webp") return art(preview.body, "image/webp");
  return art(bytes, type, "public, max-age=600");
});

/** Cloudflare 圖片轉換對動圖的上限：所有格子加起來的像素數 */
const CF_ANIMATION_LIMIT = 50_000_000;
/** 動態 WebP 標頭裡的畫布 × 格數；不是動態 WebP 回 0。只讀 chunk 標頭，不解碼 */
function animatedArea(b: Uint8Array): number {
  const tag = (at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
  if (b.length < 30 || tag(0) !== "RIFF" || tag(8) !== "WEBP" || tag(12) !== "VP8X") return 0;
  const le24 = (at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
  const width = 1 + le24(24), height = 1 + le24(27);
  let frames = 0;
  for (let at = 12; at + 8 <= b.length;) {
    const size = (b[at + 4] | (b[at + 5] << 8) | (b[at + 6] << 16) | (b[at + 7] << 24)) >>> 0;
    if (tag(at) === "ANMF") frames++;
    at += 8 + size + (size & 1);
  }
  return frames > 1 ? width * height * frames : 0;
}

app.get('/v1/cards/:roleId/platforms',async(c)=>{
 try {
 const requestedAlias = c.req.header('X-Provider');
 c.header('Vary', 'X-Provider', { append: true });
 const forClient = (provider: ProviderId, roleId: string) => ({
  provider: responseProvider(provider, requestedAlias), roleId, playable: hasChat(provider),
 });
 const requestedRole=c.req.param('roleId');
 const requestedProvider=providerOf(c);
 const revisionCheck=c.req.query('revisionCheck')==='1';
 const entry=await cardEntry(c.env,requestedRole,requestedProvider);
 if(entry.blocked){
  if(revisionCheck)throw new HttpError(404,'card not found');
  const own=await suspendedPreview(c,entry.row);
  return c.json({platforms:[forClient(DEFAULT_PROVIDER,own.roleId)]});
 }
 const link=entry.link;
 const base=link.row;
 if(revisionCheck){
  c.header('Cache-Control','private, no-store');
  if(requestedProvider!==DEFAULT_PROVIDER||!base||base.status!=='approved'||base.approved_hosted_role_id!==requestedRole)
   throw new HttpError(503,'play_revision_unconfirmed');
 }
 if(base){
  const access=await checkedCardAccess(c,base,'metadata',link.policy);
  if(revisionCheck&&access.managed&&(!access.reachable||access.access!=='public'||access.shareRoleId!==requestedRole))
   throw new HttpError(503,'play_revision_unconfirmed');
  if(access.managed||base.status==='unlisted'){
   c.header('Cache-Control','private, no-store');
   if(!access.reachable){
    if(access.access==='private'){
     c.header('X-Robots-Tag','noindex, nofollow');
     if(moderationVisibilityEnabled(c.env)){
      const own=await ownCardView(c,base.source_role_id,base);
      if(own){
       if(isAdult(base)&&!await viewerAllowsAdultContent(c))throw new HttpError(403,'adult_content');
       return c.json({platforms:[forClient(DEFAULT_PROVIDER,own.roleId)]});
      }
     }
     const played=await privatePlayerCard(c.env,base,bearerOf(c),lang(c),'metadata',()=>viewerAllowsAdultContent(c));
     if(played)return c.json({platforms:[forClient(DEFAULT_PROVIDER,played.roleId)]});
    }
    throw new HttpError(404,'card not found');
   }
   await assertRegionCard(c,base);
   if((isAdult(base)||access.access==='unlisted')&&!await viewerAllowsAdultContent(c))throw new HttpError(403,'adult_content');
   if(access.access==='unlisted')c.header('X-Robots-Tag','noindex');
   // Current work authority already validated this exact target; no unrelated
   // copies or old approval pointers may be advertised as playable.
   return c.json({platforms:[forClient(DEFAULT_PROVIDER,access.shareRoleId)],...(revisionCheck?{revisionChecked:true}:{})});
  }
 }
 if(base)await assertRegionCard(c,base);
 if(base?.approved_version_id && base.status!=='approved')throw new HttpError(404,'card not found');
 if(base && isAdult(base) && !await viewerAllowsNsfw(c, { card: true }))throw new HttpError(403,'nsfw_gated');
 if(revisionCheck)return c.json({platforms:[forClient(DEFAULT_PROVIDER,requestedRole)],revisionChecked:true});
 let source=link.source;
 if(!base || base.status!=='approved') {
  const preview=await linkPreview(c.env,c.req.param('roleId'),link,lang(c));
  if(preview) source={provider:preview.provider,roleId:preview.sourceRoleId};
  else {
   const own=await ownCardView(c,source?.roleId ?? c.req.param('roleId'),base);
   if(!own)throw new HttpError(404,'card not found');
   source={provider:own.provider as ProviderId,roleId:source?.roleId ?? own.roleId};
   return c.json({platforms:[forClient(source.provider,source.roleId)]},200,{'Cache-Control':'private, no-store'});
  }
 }
 if(!source)throw new HttpError(404,'card not found');
 const {provider,roleId}=source;
 if(base?.status==='approved' && base.approved_version_id && base.approved_hosted_role_id) {
  const decision=await hostingDecision(c.env.DB,base.approved_version_id);
  const replicas=decision.status==='approved'?await c.env.DB.prepare(`SELECT provider,hosted_revision_id FROM hosting_replicas WHERE version_id=? AND provider='${DEFAULT_PROVIDER}' AND state='ready' ORDER BY provider=? DESC,provider`).bind(base.approved_version_id,base.provider).all<{provider:ProviderId;hosted_revision_id:string}>():{results:[]};
  const available=await Promise.all(replicas.results.map(async r=>{
   try{await upstream.fetchRole(c.env,r.hosted_revision_id,r.provider);return forClient(r.provider,r.hosted_revision_id)}
   catch(error){if(error instanceof HttpError&&(error.status===403||error.status===404))return null;throw error}
  }));
  return c.json({platforms:available.filter(r=>r!==null)},200,{'Cache-Control':'no-store'});
 }
 const candidates=[{provider,roleId},...(await copiesFor(c.env.DB,provider,roleId)).filter(x=>x.roleId && ['source','synced','pending','published'].includes(x.status)).map(x=>({provider:x.provider as ProviderId,roleId:x.roleId as string}))];
 const platforms=[];
 let lookupUnavailable=false;
 for(const x of candidates.filter((x,i,all)=>all.findIndex(y=>y.provider===x.provider&&y.roleId===x.roleId)===i)) {
  try{await upstream.fetchRole(c.env,x.roleId,x.provider);platforms.push(forClient(x.provider,x.roleId));}
  catch(error){if(!(error instanceof HttpError&&(error.status===403||error.status===404)))lookupUnavailable=true;}
 }
 if(!platforms.length&&lookupUnavailable)throw new HttpError(503,'play_platforms_unavailable');
 return c.json({platforms},200,{'Cache-Control':'no-store'});
 } catch (error) {
  const d1Failure = d1TransientFailure(error);
  if (d1Failure) {
   c.set("summaryFailure", d1Failure);
   note(c, { outcome: "unavailable", detail: d1Failure });
   return c.json({ error: "play_platforms_unavailable" }, 503, { "Cache-Control": "private, no-store", "Retry-After": "2" });
  }
  if (error instanceof HttpError && error.status === 503) c.header("Retry-After", "2");
  throw error;
 }
});

for(const path of ['/v1/me/connections','/v1/me/connections/preview'])app.post(path,()=>{throw new HttpError(410,'service_retired')});
app.delete('/v1/me/connections/:provider',()=>{throw new HttpError(410,'service_retired')});

app.get("/v1/me/card-pins", async c => {
  c.header("Cache-Control", "private, no-store");
  const member = await requireMember(c);
  return c.json(await readPins(c.env, member.id, lang(c), await viewerAllowsNsfw(c)));
});

app.put("/v1/me/card-pins", bodyLimit({maxSize:4096, onError:async c=>{
  c.header("Cache-Control", "private, no-store");
  await bumpOp(c.env.DB, "author_card_pin", "save", "denied");
  throw invalidPinOrder(lang(c));
}}), async c => {
  c.header("Cache-Control", "private, no-store");
  let action = "save";
  try {
    const member = await requireMember(c);
    const order = parsePinOrder(await c.req.json().catch(()=>null), lang(c));
    action = pinAction(order);
    const result = await savePins(c.env, member.id, lang(c), await viewerAllowsNsfw(c), order, step => c.set("pinStep", step));
    c.set("pinStep", undefined);
    await bumpOp(c.env.DB, "author_card_pin", action, "ok");
    return c.json(result);
  } catch (error) {
    const outcome = error instanceof HttpError && error.status<500
      ? error.message==="pins_full" ? "full" : error.message==="pins_changed" ? "conflict" : "denied"
      : "error";
    await bumpOp(c.env.DB, "author_card_pin", action, outcome);
    throw error;
  }
});

app.put("/v1/me/profile", bodyLimit({maxSize: AVATAR_MAX_BYTES + 16384, onError: c => c.json({error:"avatar_invalid"},400)}), async c => {
  const member = await requireMember(c);
  const profile = await saveCommunityProfile(c.env, member.id, c.req.raw);
  // 本站是暱稱的來源：改名後寫回 Harbor，控制台的「我的用戶」才看得到名字。
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (member.provider === DEFAULT_PROVIDER && bearer && profile?.displayName) syncNickname(c, bearer, profile.displayName);
  const role = await reviewerRole(c.env.DB, member.id);
  return c.json({...profile, reviewer: role !== null, reviewerRole: role}, 200, {"Cache-Control":"no-store"});
});

app.get('/v1/avatars/:handle/:file',async c=>{
 const handle=c.req.param('handle'), file=c.req.param('file');
 if(!/^[a-z]{8}$/.test(handle)||!/^[-a-f0-9]{36}\.(webp|gif|png)$/.test(file))throw new HttpError(404,'avatar not found');
 return publicAvatar(c.env, c.executionCtx, c.req.url, handle, file);
});
/** 房間裡的頭像：網址看不出是誰。圖片讀取帶不了登入資料，所以不受房間總開關管；只認伺服器自己發的網址。 */
app.get('/v1/room-avatars/:token',c=>roomAvatar(c.env,c.executionCtx,c.req.url,c.req.param('token')));

/**
 * 文章留言：跟卡片留言同一套（src/comments.ts），只有公開文章有留言區，未公開一律 404。
 * 要登記在 blogRoutes 之前：列表的路徑跟單篇文章的 /v1/blog/posts/:column/:slug 同形，
 * 不是公開文章的 id 就交給下一個路由（slug 剛好叫 comments 的文章照常讀得到）。
 */
async function commentPostFor(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>): Promise<CommentTarget | null> {
  const post = await livePost(c.env.DB, c.req.param("postId") ?? "", Date.now());
  return post ? { kind: "post", post } : null;
}
async function mustCommentPost(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>): Promise<CommentTarget> {
  const target = await commentPostFor(c);
  if (!target) throw new HttpError(404, "blog_post_not_found");
  return target;
}

app.get("/v1/blog/posts/:postId/comments", async (c, next) => {
  const target = await commentPostFor(c);
  if (!target) return next();
  c.header('Cache-Control', 'private, no-store');
  const res = await listTop(c.env.DB, target, await requireCommentViewer(c), pageOf(c.req.query("page")), sortOf(c.req.query("sort")));
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

app.get("/v1/blog/posts/:postId/comments/count", async (c) => {
  const count = await countTop(c.env.DB, await mustCommentPost(c));
  return c.json({ count }, 200, { "Cache-Control": "private, no-store" });
});

app.get("/v1/blog/posts/:postId/comments/:rootId/replies", async (c) => {
  const target = await mustCommentPost(c);
  c.header('Cache-Control', 'private, no-store');
  const res = await listReplies(c.env.DB, target, c.req.param("rootId"), await requireCommentViewer(c), pageOf(c.req.query("page")));
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

app.post("/v1/blog/posts/:postId/comments", async (c) => {
  const member = await requireMember(c);
  const target = await mustCommentPost(c);
  const body = (await c.req.json().catch(() => ({}))) as { content?: unknown; parentId?: unknown; rootId?: unknown };
  const created = await postComment(c.env.DB, { target, memberId: member.id, content: body.content, parentId: body.parentId, rootId: body.rootId, now: Date.now() });
  note(c, { event: "comment_create", subject: c.req.param("postId"), detail: body.rootId || body.parentId ? "reply" : "root" });
  queuePush(c);
  return c.json({ commentId: created.commentId, status: created.status }, 201);
});

app.route("/", announcementRoutes);
app.route("/", communityRoutes);
app.route("/", campaignRoutes);
app.route("/", cardEventRoutes({ revision: async (c) => (await moderationRevision(c as never)).revision, allowNsfw: (c) => viewerAllowsNsfw(c) }));
app.route("/", promoRoutes);
// 卡片共用狀態（sdk.shared：投票、共鬥計數器、排行榜）；設計見 src/card-state.ts
app.route("/", cardStateRoutes);
app.route("/", cardRewardRoutes);
app.route("/", blogRoutes);
const SITEMAP_HEADERS = { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" };
app.get("/sitemap.xml", async (c) => c.body(await sitemapIndexXml(c.env.CACHE), 200, SITEMAP_HEADERS));
app.get("/sitemap-pages.xml", async (c) => c.body(await sitemapXml(c.env.DB, Date.now()), 200, SITEMAP_HEADERS));
app.get("/:file{sitemap-cards-.+\\.xml}", async (c) => {
  // 頁碼不合格是 NaN，跟超出範圍一樣回 404，不落到 SPA 的殼
  const xml = await cardSitemapXml(c.env.CACHE, Number(/^sitemap-cards-([1-9]\d*)\.xml$/.exec(c.req.param("file"))?.[1]));
  return xml ? c.body(xml, 200, SITEMAP_HEADERS) : c.text("not found", 404);
});
app.route("/", libraryRoutes);
app.route("/", sukiRoutes);
app.route("/", rewardRoutes);
app.route("/", rewardEventRoutes);
app.route("/", updatesRoutes);
app.route('/',spendLeaderboardRoutes);
app.route('/',workshopRoutes);

app.get("/v1/me", async (c) => {
  const timings: string[] = [];
  const member = await requireMember(c, (phase, duration) => timings.push(`${phase};dur=${duration.toFixed(1)}`));
  const started = performance.now();
  const [profile, role] = await Promise.all([memberProfile(c.env.DB, member.id), reviewerRole(c.env.DB, member.id)]);
  if (!profile) throw new HttpError(404, "member not found");
  timings.push(`profile;dur=${(performance.now() - started).toFixed(1)}`);
  return c.json({ ...profile, reviewer: role !== null, reviewerRole: role }, 200, { "Cache-Control": "no-store", "Server-Timing": timings.join(", ") });
});

/**
 * 本站的個人設定，兩樣，各自可單獨送：
 *   - showNsfw 成人內容開關。開要驗年齡：沒驗過要帶生日（YYYY-MM-DD）且滿 18；生日只看一眼、不落庫、不寫日誌。
 *     未滿 18 回 403 underage，什麼都不存。還要同意目前這一版聲明：沒同意過或同意的是舊版，
 *     要帶 consentVersion（shared/adult-consent.ts），不符回 400 consent_required。關只關開關，驗證與同意留著。
 *   - hiddenTags 不想看的類型：完整清單（目錄鍵），整份換掉。
 *   - followingVisibility（list／count／hidden）、followersVisibility（list／count）：他人看主頁時的關注與粉絲（src/follow-visibility.ts）。
 * 都沒給回 400。回應永遠是完整的現況（showNsfw、ageVerified、adultConsent、hiddenTags、followingVisibility、followersVisibility）。
 */
app.post("/v1/me/settings", async (c) => {
  const member = await requireMember(c);
  const body = (await c.req.json().catch(() => ({}))) as { showNsfw?: unknown; birthdate?: unknown; consentVersion?: unknown; hiddenTags?: unknown; followingVisibility?: unknown; followersVisibility?: unknown; countryRegion?:unknown };
  if(body.countryRegion !== undefined)parseCountryRegion(body.countryRegion);
  const follow = parseFollowVisibility(body);
  if (typeof body.showNsfw !== "boolean" && body.hiddenTags === undefined && follow.following === undefined && follow.followers === undefined && body.countryRegion === undefined) throw new HttpError(400, "showNsfw_required");
  // Validate the combined request before saving any preferences. In particular,
  // a rejected CN + adult-enable request must not silently switch the region.
  if(body.hiddenTags!==undefined)normalizeHiddenTags(body.hiddenTags);
  if(body.showNsfw===true){
    const current=await memberNsfw(c.env.DB,member.id);
    if((body.countryRegion??current.countryRegion)==='CN')throw new HttpError(403,'region_unavailable');
    confirmAdult(current,{birthdate:typeof body.birthdate==='string'?body.birthdate:undefined,consentVersion:typeof body.consentVersion==='number'?body.consentVersion:undefined},Date.now());
  }
  if(body.countryRegion!==undefined)await updateCountryRegion(c.env.DB,member.id,body.countryRegion);
  if (follow.following !== undefined || follow.followers !== undefined) {
    await updateFollowVisibility(c.env.DB, member.id, follow);
    note(c, { event: "settings", detail: [follow.following && `following_${follow.following}`, follow.followers && `followers_${follow.followers}`].filter(Boolean).join(",") });
  }
  const visibility = await ownFollowVisibility(c.env.DB, member.id);
  let hiddenTags: string[];
  if (body.hiddenTags !== undefined) {
    hiddenTags = await updateMemberHiddenTags(c.env.DB, member.id, body.hiddenTags);
    note(c, { event: "settings", detail: "hidden_tags" });
  } else {
    hiddenTags = await memberHiddenTags(c.env.DB, member.id);
  }
  let nsfw: { showNsfw: boolean; ageVerified: boolean; adultConsent: boolean };
  if (typeof body.showNsfw === "boolean") {
    const birthdate = typeof body.birthdate === "string" ? body.birthdate : undefined;
    const consentVersion = typeof body.consentVersion === "number" ? body.consentVersion : undefined;
    nsfw = await updateMemberNsfw(c.env.DB, member.id, { showNsfw: body.showNsfw, birthdate, consentVersion }, Date.now());
    note(c, { event: "settings", detail: nsfw.showNsfw ? "nsfw_on" : "nsfw_off" });
  } else {
    const current = await memberNsfw(c.env.DB, member.id);
    nsfw = { showNsfw: current.showNsfw && current.ageVerifiedAt !== null, ageVerified: current.ageVerifiedAt !== null, adultConsent: current.adultConsent };
  }
  return c.json({ ...nsfw, hiddenTags, ...visibility, countryRegion:await viewerCountryRegion(c) }, 200, { "Cache-Control": "no-store" });
});

app.put("/v1/me/settings/tag-unlocks/:key", async c => {
  const member = await requireMember(c);
  const key = c.req.param("key");
  const body = await c.req.json<{ unlocked?: unknown }>().catch(() => null);
  if (!LOCKABLE_TAGS.some(tag => tag.key === key) || typeof body?.unlocked !== "boolean") throw new HttpError(400, "invalid_tag_unlock");
  // Patch one key atomically, so simultaneous changes from different devices cannot overwrite the other tag.
  const saved = await c.env.DB.prepare(`UPDATE members SET unlocked_tags=json_patch(unlocked_tags, ?)
    WHERE id=? AND (?=0 OR (country_region IS NOT 'CN' AND show_nsfw=1 AND age_verified_at IS NOT NULL AND adult_consent_version=?))
    RETURNING id`).bind(JSON.stringify({ [key]: body.unlocked || null }), member.id, Number(body.unlocked), ADULT_CONSENT_VERSION).first();
  if (!saved) throw new HttpError(403, "adult_content_required");
  return c.json({ key, unlocked: body.unlocked }, 200, { "Cache-Control": "no-store" });
});

/**
 * 卡片頁給作者本人的草稿狀態（owner 2026-10-08：改了卡、卡片頁沒說，按遊玩玩到的還是過審那一版）。
 * 只回旗標與審核狀態；不是作者本人一律 404（不透露有沒有這張卡）。
 */
app.get("/v1/me/cards/:roleId/draft", async (c) => {
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (!bearer) throw new HttpError(401, "missing bearer token");
  const provider = providerOf(c);
  const me = await requestIdentity(c, bearer, provider);
  const roleId = c.req.param("roleId");
  const row = await c.env.DB.prepare("SELECT author_num_id FROM cards WHERE provider = ? AND source_role_id = ?").bind(provider, roleId).first<{ author_num_id: number }>();
  if (!row || row.author_num_id !== me.accountNumId) throw new HttpError(404, "card not found");
  return c.json(await draftStateOf(c.env, bearer, roleId, provider), 200, { "Cache-Control": "private, no-store" });
});

/**
 * 沙箱卡的存檔（sdk.save.*）：舞台代作者腳本讀寫，每個成員每張卡最多 10 個 key、所有 key 加總 1 MB（單一 key 可以用滿）、每分鐘 60 次寫入。
 * 讀回整包（殼進頁時預載）；寫與刪各一個 key。錯誤碼：key_invalid、value_too_large、saves_full、rate_limited。
 *
 * versions 是每一格的版本。頁面看到有這個欄位（沒有存檔時是空物件）才讓卡片附條件存檔，所以要等舊版網站
 * 完全退場才打開 CARD_SAVE_VERSIONS；要停用也是關它，已開著的頁面照樣存得了。?fresh=1 是寫入結果不明時的重讀，一律附上。
 *
 * replay（CARD_SAVE_REPLAY）是另一件事：網站自己補送離頁沒送完的存檔要用的，不交給卡片，所以不能放在 versions 裡。
 */
const openedSaves = (env: Env, { saves, versions }: SaveSnapshot) => (env.CARD_SAVE_VERSIONS === "on" ? { saves, versions } : { saves });
app.get("/v1/me/cards/:roleId/saves", async (c) => {
  const member = await requireMember(c);
  const memberId = await saveMemberId(c.env.DB, member);
  const { card, snapshot: { saves, versions } } = await openSaves(c.env.DB, memberId, c.req.param("roleId"));
  const replayOn = c.env.CARD_SAVE_REPLAY === "on" || (c.env.CARD_SAVE_REPLAY === "test" && member.accountClass === "test");
  return c.json({
    saves,
    ...(c.env.CARD_SAVE_VERSIONS === "on" || c.req.query("fresh") === "1" ? { versions } : {}),
    ...(replayOn && c.req.query("fresh") !== "1" ? { replay: await replayBase(memberId, card, versions) } : {}),
  }, 200, { "Cache-Control": "no-store" });
});

/**
 * 沙箱卡的殼網址改成每張卡一個之後，舊網址（每版一個）上的 localStorage 要搬過來：
 * 回這位玩家玩過這張卡的哪些版本，舞台只開這些舊網址。
 */
app.get("/v1/me/cards/:roleId/sandbox-sources", async (c) => {
  const member = await requireMember(c);
  const roleIds = await sandboxSources(c.env.DB, member.id, member.provider, c.req.param("roleId"));
  note(c, { event: "sandbox_sources", detail: roleIds.length ? "found" : "none" });
  return c.json({ roleIds }, 200, { "Cache-Control": "private, no-store" });
});

const saveBodyLimit = bodyLimit({ maxSize: SAVE_MAX_VALUE_BYTES + 4096, onError: (c) => c.json({ error: "value_too_large" }, 400) });

/** 每分鐘 60 次寫入；刪除不算。 */
async function limitSaveWrites(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, memberId: string): Promise<void> {
  if (!c.env.CARD_SAVE_MEMBER_LIMIT) return;
  let blocked = false;
  try {
    blocked = !(await c.env.CARD_SAVE_MEMBER_LIMIT.limit({ key: memberId })).success;
  } catch {
    blocked = false;
  }
  if (!blocked) return;
  note(c, { event: "card_save", detail: "rate_limited" });
  throw new HttpError(429, "rate_limited");
}

/** 一次存檔寫入，記下結果；被別的視窗接手的另外記，看得出頁面有沒有停下來。 */
async function writeSave(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, detail: "set" | "remove", write: () => Promise<void>) {
  try {
    await write();
  } catch (err) {
    if (err instanceof HttpError && err.message === "play_window_replaced") note(c, { event: "card_save", detail: "window_replaced" });
    throw err;
  }
  note(c, { event: "card_save", detail });
  return c.json({ ok: true }, 200, { "Cache-Control": "no-store" });
}

const playWindowsOn = (env: Env) => env.PLAY_WINDOWS === "on";

/** 一局一個視窗：頁面向後端上游接手後來登記，同時拿到整份存檔；已經有更新的視窗就回 409。 */
app.post("/v1/me/cards/:roleId/window", async (c) => {
  const member = await requireMember(c);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") throw new HttpError(400, "window_invalid");
  const snapshot = await startPlayWindow(c.env.DB, await saveMemberId(c.env.DB, member), c.req.param("roleId"), body, Date.now());
  note(c, { event: "play_window", detail: snapshot ? "taken" : "replaced" });
  if (!snapshot) throw new HttpError(409, "play_window_replaced");
  return c.json(openedSaves(c.env, snapshot), 200, { "Cache-Control": "no-store" });
});

/**
 * 遊玩頁寫存檔走這裡，一律說出是哪一段對話（還沒有對話就是 null）。本體：
 * {"key", "value", "rev"（可省略）} 或 {"key", "remove": true}，加上 conversationId、window、seq。
 */
app.post("/v1/me/cards/:roleId/saves", saveBodyLimit, async (c) => {
  const member = await requireMember(c);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || (body.remove !== true && !("value" in body))) throw new HttpError(400, "value_required");
  const writer = readSaveWriter(body);
  const check = playWindowsOn(c.env) ? writer : "off";
  const key = String(body.key ?? "");
  const rev = body.rev === undefined ? undefined : parseSaveRev(body.rev);
  const memberId = await saveMemberId(c.env.DB, member);
  if (body.remove !== true) await limitSaveWrites(c, memberId);
  return body.remove === true
    ? writeSave(c, "remove", () => removeSave(c.env.DB, memberId, c.req.param("roleId"), key, check))
    : writeSave(c, "set", () => putSave(c.env.DB, memberId, c.req.param("roleId"), key, body.value, Date.now(), rev, check));
});

// 下面兩條是還開著的舊頁面在用，說不出是哪一段對話：這份存檔有哪一段接手過，就不收。
// 本體是 {"value": <值>, "rev": <這次寫入的新版本，可省略>}：值的上限加一點信封。超過的不讀進記憶體，直接當成值太大。
app.put("/v1/me/cards/:roleId/saves/:key", saveBodyLimit, async (c) => {
  const member = await requireMember(c);
  const body = (await c.req.json().catch(() => null)) as { value?: unknown; rev?: unknown } | null;
  if (!body || typeof body !== "object" || !("value" in body)) throw new HttpError(400, "value_required");
  const rev = body.rev === undefined ? undefined : parseSaveRev(body.rev);
  const memberId = await saveMemberId(c.env.DB, member);
  await limitSaveWrites(c, memberId);
  return writeSave(c, "set", () => putSave(c.env.DB, memberId, c.req.param("roleId"), c.req.param("key"), body.value, Date.now(), rev, playWindowsOn(c.env) ? "legacy" : "off"));
});

/**
 * 附條件的寫入：{ifVersion, value, rev}，或刪除 {ifVersion, remove: true}。ifVersion 是頁面看到的版本，null 是空格。
 * 另開路徑，舊版網站才會回 404，不會把條件丟掉照寫。三種結果都帶回整份存檔：成功、409 outdated、400 saves_full。
 * 遊玩頁另外帶 conversationId、window、seq；被別的視窗接手是 409 play_window_replaced。沒說是哪一段對話的，跟舊頁面一樣看待。
 */
app.post("/v1/me/cards/:roleId/saves/:key/checked", saveBodyLimit, async (c) => {
  const member = await requireMember(c);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const remove = body?.remove === true;
  if (!body || typeof body !== "object" || (!remove && !("value" in body))) throw new HttpError(400, "value_required");
  const wanted = parseSaveCondition(body.ifVersion);
  const change = remove ? null : { value: body.value, rev: parseSaveRev(body.rev) };
  if (change && wanted.includes(change.rev)) throw new HttpError(400, "version_invalid");
  const writer = body.conversationId === undefined ? "legacy" : readSaveWriter(body);
  const memberId = await saveMemberId(c.env.DB, member);
  if (change) await limitSaveWrites(c, memberId);
  const { result, saves, versions } = await checkedSave(c.env.DB, memberId, c.req.param("roleId"), c.req.param("key"), change, wanted, Date.now(), playWindowsOn(c.env) ? writer : "off");
  note(c, { event: "card_save", detail: result === "ok" ? (remove ? "checked_remove" : "checked_set") : result === "replaced" ? "window_replaced" : result });
  if (result === "ok") return c.json({ ok: true, saves, versions }, 200, { "Cache-Control": "no-store" });
  if (result === "replaced") throw new HttpError(409, "play_window_replaced");
  return c.json({ error: result === "full" ? "saves_full" : "outdated", saves, versions }, result === "full" ? 400 : 409, { "Cache-Control": "no-store" });
});

/**
 * 離頁沒送完的存檔整包補送（save-replay.ts）：{owner, items: [{key, accept, value, rev} | {key, accept, remove: true}]}。
 * owner 是讀存檔時給的代號：另一個分頁換過帳號，這一頁留下的就不是現在這位的，不寫。
 * 四種結果都是 200 並帶回整份存檔；頁面拿它當進頁讀到的那一份。開關關掉之後仍收，已經開著的頁面還會送。
 */
const replayBodyLimit = bodyLimit({ maxSize: SAVE_MAX_VALUE_BYTES + 64 * 1024, onError: (c) => c.json({ error: "value_too_large" }, 400) });
app.post("/v1/me/cards/:roleId/saves/replay", replayBodyLimit, async (c) => {
  const member = await requireMember(c);
  const body = (await c.req.json().catch(() => null)) as { owner?: unknown; items?: unknown } | null;
  const items = parseReplay(body?.items);
  const memberId = await saveMemberId(c.env.DB, member);
  if (body?.owner !== await replayOwner(memberId)) throw new HttpError(409, "account_changed");
  await limitSaveWrites(c, memberId);
  const done = await replaySaves(c.env.DB, memberId, c.req.param("roleId"), items, Date.now());
  note(c, { event: "card_save", detail: `replay_${done.result}` });
  return c.json(done, 200, { "Cache-Control": "no-store" });
});

app.delete("/v1/me/cards/:roleId/saves/:key", async (c) => {
  const memberId = await saveMemberId(c.env.DB, await requireMember(c));
  return writeSave(c, "remove", () => removeSave(c.env.DB, memberId, c.req.param("roleId"), c.req.param("key"), playWindowsOn(c.env) ? "legacy" : "off"));
});

/**
 * 留言：本站自己的資料（src/comments.ts）。供應商不參與——哪一家登入的都是本站成員，
 * 同一張卡底下是同一串留言。讀正文、寫、讚、刪都要登入。
 *
 * 成人內容的卡：留言區跟卡片頁同一道門，沒過門的人連留言也讀不到。
 */
async function scoreViewer(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>): Promise<Viewer> {
  if (!c.req.header("Authorization")) return { memberId: null, moderator: false };
  try {
    return await requireCommentViewer(c);
  } catch (err) {
    // 失效的登入權杖仍可讀取公開評分統計。
    if (err instanceof HttpError && err.status === 401) return { memberId: null, moderator: false };
    throw err;
  }
}
async function commentCardFor(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>) {
  return commentCardAt(c,c.req.param('id')??'');
}
async function commentCardAt(c:Context<{Bindings:Env;Variables:{ev:Pending}}>,id:string){
  c.header('Cache-Control','private, no-store');
  const card = await commentCard(c.env, id);
  if(card.adult)await assertRegionCard(c,{rating:'R'});
  if (card.adult && !(await viewerAllowsNsfw(c, { card: true }))) throw new HttpError(403, "adult_content");
  return card;
}
async function commentTargetAccess(c:Context<{Bindings:Env;Variables:{ev:Pending}}>){
  const target=await c.env.DB.prepare("SELECT card_id,post_id,workshop_id FROM comments WHERE id=? AND deleted_at IS NULL AND status='visible'")
    .bind(c.req.param('id')).first<{card_id:string;post_id:string|null;workshop_id:string|null}>();
  if(!target)throw new HttpError(404,'comment not found');
  if(target.workshop_id){
    c.header('Cache-Control','private, no-store');
    await commentWorkshopAt(c,target.workshop_id);
  }else if(!target.post_id){
    await commentCardAt(c,String(target.card_id));
  }
}
const pageOf = (raw: string | undefined) => Math.min(500, Math.max(1, Math.floor(Number(raw)) || 1));

/** Public version metadata follows current card access and each revision's adult gate. */
app.get('/v1/cards/:id/versions', async c => {
  c.header('Cache-Control','private, no-store');
  const card=await commentCardFor(c);
  const allowAdult=await viewerAllowsNsfw(c,{card:true});
  const page=pageOf(c.req.query('page'));
  const target=c.req.query('target');
  if(target!==undefined&&!/^[a-zA-Z0-9_-]{1,128}$/.test(target))throw new HttpError(400,'invalid_arguments');
  const select=`SELECT v.version_id AS versionId,v.update_kind AS updateKind,
    CASE WHEN v.update_kind='major' THEN v.update_note ELSE '' END AS updateNote,
    COALESCE(v.published_at,s.decided_at) AS publishedAt,
    CASE WHEN v.published_at IS NOT NULL THEN 'published' WHEN s.decided_at IS NOT NULL THEN 'review' ELSE 'unknown' END AS publicationTimeSource
    FROM hosting_versions v LEFT JOIN review_submissions s ON s.id=v.submission_id
    WHERE v.card_id=? AND v.state='approved' AND (s.id IS NULL OR s.status='approved')
    AND (v.rating IS NOT 'R' OR ?)`;
  const rows=await c.env.DB.prepare(select+` ORDER BY COALESCE(v.published_at,s.decided_at,v.created_at) DESC,v.rowid DESC LIMIT 21 OFFSET ?`)
    .bind(card.id,allowAdult?1:0,(page-1)*20).all();
  const selected=target?await c.env.DB.prepare(select+' AND v.version_id=?').bind(card.id,allowAdult?1:0,target).first():null;
  return c.json({items:rows.results.slice(0,20),page,hasMore:rows.results.length>20,...(target?{target:selected}:{})});
});

app.get("/v1/cards/:id/comments", async (c) => {
  const card = await commentCardFor(c);
  const res = await listTop(c.env.DB, { kind: "card", card }, await requireCommentViewer(c), pageOf(c.req.query("page")), sortOf(c.req.query("sort")));
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

for (const method of ['put','delete'] as const) app[method]('/v1/cards/:id/comments/:commentId/pin', async c => {
 const member=await requireMember(c);
 const card=await commentCardFor(c);
 const result=await setCardCommentPin(c.env.DB,card,c.req.param('commentId'),member.id,method==='put',Date.now());
 queuePush(c);
 return c.json(result);
});

app.get("/v1/cards/:id/comments/count", async (c) => {
  const card = await commentCardFor(c);
  const revision=await c.env.DB.prepare('SELECT comment_revision FROM cards WHERE id=?').bind(card.id).first<{comment_revision:string}>();
  const result=await snapshot(c.env,['comment-count',card.id,revision?.comment_revision],30,()=>countTop(c.env.DB,{kind:"card",card}),c.executionCtx);
  c.header('X-Cache',result.layer==='origin'?'miss':'hit');
  return c.json({ count: result.value }, 200, { "Cache-Control": "private, no-store" });
});

app.get("/v1/cards/:id/comments/:rootId/replies", async (c) => {
  const card = await commentCardFor(c);
  const res = await listReplies(c.env.DB, { kind: "card", card }, c.req.param("rootId"), await requireCommentViewer(c), pageOf(c.req.query("page")));
  return c.json(res, 200, { "Cache-Control": "private, no-store" });
});

app.post("/v1/cards/:id/comments", async (c) => {
  const member = await requireMember(c);
  const card = await commentCardFor(c);
  const body = (await c.req.json().catch(() => ({}))) as { content?: unknown; parentId?: unknown; rootId?: unknown };
  const now = Date.now();
  const created = await postComment(c.env.DB, { target: { kind: "card", card }, memberId: member.id, content: body.content, parentId: body.parentId, rootId: body.rootId, now });
  note(c, { event: "comment_create", subject: card.id, detail: body.rootId || body.parentId ? "reply" : "root" });
  // 公開留言才上報獎勵，廣告詞待審留言在放行後才上報。
  if (created.published && card.rewardEligible && typeof body.content === "string") {
    await reportRewardComment(c.env.DB, { cardId: String(card.id), memberId: member.id, commentId: created.commentId, content: body.content, reply: !!(body.rootId || body.parentId), now });
    c.executionCtx.waitUntil(flushRewardEvents(c.env, now).catch(() => undefined));
  }
  queuePush(c);
  return c.json({ commentId: created.commentId, status: created.status }, 201);
});

app.delete("/v1/comments/:id", async (c) => {
  const member = await requireMember(c);
  const now = Date.now();
  const removed = await deleteComment(c.env.DB, c.req.param("id"), { memberId: member.id, moderator: await isHumanReviewer(c.env.DB, member.id) }, now);
  if (removed?.cardId) {
    await reportCommentRemoved(c.env.DB, { cardId: String(removed.cardId), memberId: removed.memberId, commentId: c.req.param("id"), now });
    c.executionCtx.waitUntil(flushRewardEvents(c.env, now).catch(() => undefined));
  }
  return c.body(null, 204);
});

app.put("/v1/comments/:id/like", async (c) => {
  const member = await requireMember(c);
  await commentTargetAccess(c);
  await setLike(c.env.DB, c.req.param("id"), member.id, true, Date.now());
  queuePush(c);
  return c.body(null, 204);
});

app.delete("/v1/comments/:id/like", async (c) => {
  const member = await requireMember(c);
  await commentTargetAccess(c);
  await setLike(c.env.DB, c.req.param("id"), member.id, false, Date.now());
  return c.body(null, 204);
});

app.post("/v1/comments/:id/report", async (c) => {
  const member = await requireMember(c);
  await commentTargetAccess(c);
  const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown; note?: unknown };
  const out = await reportComment(c.env.DB, { commentId: c.req.param("id"), reporterId: member.id, reason: body.reason, note: body.note, now: Date.now() }, await readSettings(c.env.DB));
  note(c, { event: "comment_report", detail: out.flagged ? "flagged" : "recorded" });
  return c.json({ ok: true }, 200, { "Cache-Control": "no-store" });
});

/** 評分（src/card-scores.ts）：讀不用登入，評與收回要登入。門跟留言一樣：只有在榜的卡、成人卡要過門。 */
app.get("/v1/cards/:id/score", async (c) => {
  const card = await commentCardFor(c);
  const viewer = await scoreViewer(c);
  const score = await publicScore(c.env,card,viewer.memberId,c.executionCtx);
  return c.json(score, 200, { "Cache-Control": "private, no-store" });
});

app.put("/v1/cards/:id/score", async (c) => {
  const member = await requireMember(c);
  const card = await commentCardFor(c);
  const body = (await c.req.json().catch(() => ({}))) as { score?: unknown };
  const now = Date.now();
  await setScore(c.env, card, member.id, body.score, now, bearerOf(c)!);
  if(card.rewardEligible)await reportRating(c.env.DB, { cardId: String(card.id), memberId: member.id, now });
  // 跟留言一樣當場送：新手「留言或評分」那天，評完回簽到頁就該能領，不等每小時的排程
  c.executionCtx.waitUntil(flushRewardEvents(c.env, now).catch(() => undefined));
  note(c, { event: "card_score", subject: card.id, detail: `set_${body.score}` });
  return c.body(null, 204);
});

app.delete("/v1/cards/:id/score", async (c) => {
  const member = await requireMember(c);
  const card = await commentCardFor(c);
  await clearScore(c.env.DB, card.id, member.id);
  note(c, { event: "card_score", subject: card.id, detail: "clear" });
  return c.body(null, 204);
});

/** 問卷答案計分；答案不對回 400，錯誤碼說明是形狀不對還是問卷改版了。 */
function rate(answers: unknown): RatingResult {
  try {
    return evaluateRating(answers);
  } catch (error) {
    if (error instanceof RatingAnswersError) throw new HttpError(400, error.message);
    throw error;
  }
}

// ---- 分級問卷 ----------------------------------------------------------------
//
// 題目公開：網頁內建同一份，CLI 與替作者寫卡的 AI 從這裡讀。試算只算不寫，給送審前先看結果。

app.get("/v1/rating/questionnaire", (c) => {
  // 沒指定語言時照請求的語言回：那種回應不能進共用快取，否則下一個人會拿到別人的語言
  const locale = c.req.query("locale");
  c.header("Cache-Control", locale ? "public, max-age=3600" : "private, max-age=3600");
  return c.json(questionnaireFor(locale ?? lang(c)));
});

app.post("/v1/rating/evaluate", async (c) => {
  return c.json(rate(await c.req.json().catch(() => null)));
});

/** 提前做好的評測：作者自己的草稿，以「誰存的＋哪張卡」為鍵，送審時預填。 */
app.get("/v1/cards/:roleId/rating-draft", async (c) => {
  const member = await requireMember(c);
  c.header("Cache-Control", "private, no-store");
  const state = await authorRatingState(c.env.DB, member.id, providerOf(c), c.req.param("roleId"));
  const extra = authorRatingFields(state);
  if (!state.answers) return c.json({ answers: null, ...extra });
  try {
    return c.json({ ...evaluateRating(JSON.parse(state.answers)), ...extra });
  } catch {
    // 問卷改版後的舊草稿不能直接用：當作沒有，讓作者重填
    return c.json({ answers: null, ...extra });
  }
});

app.put("/v1/cards/:roleId/rating-draft", async (c) => {
  const member = await requireMember(c);
  const result = rate(await c.req.json().catch(() => null));
  const stored = await writeAuthorRatingDraft(c.env.DB, member.id, providerOf(c), c.req.param("roleId"), result, Date.now());
  return c.json(stored, 200, { "Cache-Control": "private, no-store" });
});

/**
 * 登記一張卡。
 *
 * 作者只送 roleId，內容一概不收——先確認這張卡真是他的，再由公開資料填滿所有欄位。
 *
 * 為什麼非得問上游一次：「這張卡是我寫的」這個事實只存在於上游，本地怎麼算都變不
 * 出來，任何在客戶端推導的方案都可偽造。但這不需要特權，轉發使用者自己授權的
 * token 就夠。
 */
app.post("/v1/cards", async (c) => {
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1] ?? "";
  const me = await requireAuthor(c);
  if(me.accountClass==='test')throw new HttpError(403,'test_account_operation_not_allowed');
  const body = (await c.req.json().catch(() => ({}))) as { roleId?: unknown; ratingAnswers?: unknown; fandom?: unknown; fandomId?: unknown; distribute?: unknown; operationId?: unknown;updateKind?:unknown;updateNote?:unknown;expectedPolicyRevision?:unknown;expectedApprovalRevision?:unknown };
  const roleId = typeof body.roleId === "string" ? body.roleId.trim() : "";
  if (!roleId) throw new HttpError(400, "roleId is required");
  await assertNotPermanentlyRemoved(c.env.DB, providerOf(c), roleId);
  const hasConsent=body.expectedPolicyRevision!==undefined||body.expectedApprovalRevision!==undefined;
  if(hasConsent&&[body.expectedPolicyRevision,body.expectedApprovalRevision].some(v=>typeof v!=='string'||v.length<16||v.length>128))throw new HttpError(400,'invalid_arguments');
  if(hasConsent&&c.env.WORK_SHARING_ENABLED!=='true')throw new HttpError(409,'visibility_disabled');
  // 每次送審都要附分級問卷（owner 2026-10-10）：級別由這裡算，客戶端只送答案。
  // 問卷上線前的一般卡沒有級別，作者下次送審就得補上；只送舊的成人勾選一樣不收。
  if (body.ratingAnswers === undefined) throw new HttpError(400, "rating_required");
  const rating = rate(body.ratingAnswers);
  // 原作選填：對到 Wikidata 的給編號，沒對到的照打的字；形狀不對（網址、換行、太長、假編號）直接 400
  const fandom = await resolveFandom(c.env.DB, body);

  const provider = providerOf(c);
  if(!hostingKey(c.env,provider))throw new HttpError(503,"hosting_unavailable");
  const role = await hostGateway.read(c.env,bearer,roleId,provider);
  if (role.authorNumId !== me.accountNumId) throw new HttpError(403, "not the author of this card");
  await assertEntryEditable(c.env.DB, provider, roleId, Date.now());
  // 登記的人一定是成員：作者頁與卡片上的作者連結都靠成員的公開 ID
  const memberId = await resolveMember(c.env.DB, provider, me.accountNumId, Date.now(),me);
  if(Array.isArray(body.distribute)&&body.distribute.length)throw new HttpError(410,'service_retired');
  // 榜單只收在本站建的卡。作者在主站建的卡不是這裡的東西——「我的卡片」也不會列它，
  // 這條是防直接打 API 的那一手。
  if (role.creationMethod !== CREATION_METHOD) throw new HttpError(403, "only cards created on this site can be listed");

  const mapped = await workFor(c.env.DB, provider, roleId);
  const original = mapped ? authoringSource(mapped, provider, roleId) : null;
  if (original && (original.provider !== provider || original.roleId !== roleId)) throw new HttpError(409, 'publication_use_original');

  if (!reviewEnabled(c.env)) throw new HttpError(503,"hosting_review_required");
  const operationId=typeof body.operationId==='string'?body.operationId:'';
  if(!/^[0-9a-f-]{36}$/i.test(operationId))throw new HttpError(400,'hosting_operation_required');
  if (rating.rating !== "R") await assertAuthorSubmissionRating(c.env.DB, memberId, provider, roleId, rating.rating, operationId);

  // 每週額度（見 quota.ts）。已經在榜上的卡再送一次是「刷新」，不佔額度；
  // 這週登記過又撤掉的同一張卡再登也不佔——它已經算過了。
  // 免費額度用完，有補充包就扣一個包；扣包跟登記同一批寫入，資料庫的 trigger 再驗一次。
  const now = Date.now();
  const deviceHash = await hashDeviceToken(c.env, c.req.header("X-Device-Token"));
  await recordRewardDevice(c.env.DB, memberId, deviceHash, now);
  const existing = await getCard(c.env.DB, roleId, provider);
  let packId: string | null = null;
  let checkedUsage: Awaited<ReturnType<typeof weeklyUsageForMember>> | null = null;
  let checkedLimit = 0;
  if (await needsFirstRegistration(c.env.DB, provider, roleId)) {
    const [usage, limit] = await Promise.all([
      weeklyUsageForMember(c.env.DB, memberId, now, deviceHash),
      weeklyLimitAt(c.env.DB, now),
    ]);
    checkedUsage = usage;
    checkedLimit = limit;
    if (!usage.allOwnWorks.has(`${provider}:${roleId}`) && usage.effectiveFreeWorks.size >= limit) {
      packId = await openPack(c.env.DB, memberId);
      if (!packId) {
        const blockedByDevice = usage.deviceShared && usage.ownFreeWorks.size < limit;
        if (usage.deviceCapActive) {
          await bumpOp(c.env.DB, "card_reward_device_cap", "check", blockedByDevice ? "blocked_device" : "blocked_account");
        }
        note(c, { event: "register", subject: roleId, detail: blockedByDevice ? "quota_device" : "quota" });
        throw new HttpError(403, "weekly_quota_exceeded", undefined, blockedByDevice ? { reason: "device_shared" } : undefined);
      }
    }
  }

  {
    let receipt: Awaited<ReturnType<typeof submitHosted>>;
    try {
      receipt=await submitHosted(c.env,{provider,memberId,account:me.accountNumId,role,token:bearer,rating,fandom,fandomNamed:body.fandom!==undefined||body.fandomId!==undefined,operationId,now,packId,deviceHash,updateKind:body.updateKind,updateNote:body.updateNote,...(hasConsent?{expectedVisibility:{policyRevision:body.expectedPolicyRevision as string,approvalRevision:body.expectedApprovalRevision as string}}:{})});
    } catch (err) {
      if (String(err).includes("CHECK constraint failed: update_credits")) throw new HttpError(409, "event_content_locked");
      if (err instanceof HttpError && err.message === "weekly_quota_exceeded") {
        const latest = await weeklyUsageForMember(c.env.DB, memberId, now, deviceHash);
        const limit = checkedLimit || (await weeklyLimitAt(c.env.DB, now));
        const blockedByDevice = latest.deviceShared && latest.ownFreeWorks.size < limit;
        if (latest.deviceCapActive) {
          await bumpOp(c.env.DB, "card_reward_device_cap", "check", blockedByDevice ? "blocked_device" : "blocked_account");
        }
        note(c, { event: "register", subject: roleId, detail: blockedByDevice ? "quota_device" : "quota" });
        throw new HttpError(403, "weekly_quota_exceeded", undefined, blockedByDevice ? { reason: "device_shared" } : undefined);
      }
      throw err;
    }
    if (checkedUsage?.deviceCapActive) {
      await bumpOp(
        c.env.DB,
        "card_reward_device_cap",
        "check",
        checkedUsage.exempt ? "exempt" : !checkedUsage.hasDeviceSignal ? "fallback_account" : "allowed",
      );
    }
    const row=(await getCard(c.env.DB,roleId,provider))!;
    note(c,{event:"register",detail:packId?"pack_submitted":"submitted"});
    queuePush(c);
    // 背景封存：立刻透過 waitUntil 啟動第一次封存（不佔作者等待時間）；失敗或沒有執行環境（測試）就交給每分鐘排程接手
    if (receipt.queued) {
      try{c.executionCtx.waitUntil(processSealJob(c.env,receipt.versionId).catch(()=>undefined));}catch{/* 沒有執行環境（測試）就交給排程 */}
    } else {
      // 更新差異的摘要在回應之後補算：Harbor 讀失敗不影響送審，排程會再補（review-diff-store.ts）
      try{c.executionCtx.waitUntil((async()=>{const v=await c.env.DB.prepare('SELECT submission_id FROM hosting_versions WHERE version_id=?').bind(receipt.versionId).first<{submission_id:string|null}>();if(v?.submission_id)await computeDiffSummary(c.env,v.submission_id);})().catch(()=>{}));}catch{/* 沒有執行環境（測試）就交給排程 */}
    }
    // This is the submission receipt: its rating describes this questionnaire,
    // while the public card keeps its previous rating until review approves it.
    return c.json({...toCard(row,lang(c)),rating:rating.rating,ratingDescriptors:rating.descriptors,status:row.status,versionId:receipt.versionId,...await submissionReceipt(c.env.DB,receipt.versionId),...await gameSubmissionNotice(c.env.DB,role.gameProjection,receipt.versionId,c.req.query('lang')??'zh-Hant')},existing?200:201,{'Cache-Control':'private, no-store'});
  }


});

app.post('/v1/cards/:roleId/edit',async(c)=>{
 const me=await requireAuthor(c);
 const provider=providerOf(c);
 if(!hostingKey(c.env,provider))throw new HttpError(503,'hosting_unavailable');
 const memberId=await resolveMember(c.env.DB,provider,me.accountNumId,Date.now(),me);
 await assertEntryEditable(c.env.DB,provider,c.req.param('roleId'),Date.now(),memberId);
 const result=await beginHostedEdit(c.env.DB,memberId,c.req.param('roleId'),Date.now(),provider,c.env);
 note(c,{event:'register',detail:result.resubmit?'review_superseded':'draft_edit'});
 return c.json(result,200,{'Cache-Control':'private, no-store'});
});

app.get('/v1/hosting/versions/:versionId/decision',async(c)=>{
 c.header('Cache-Control','no-store');
 return c.json(await hostingDecision(c.env.DB,c.req.param('versionId')));
});

// ---- 社群審核 ----------------------------------------------------------------
//
// 共享佇列、領取、蓋章。誰能審由 reviewers 表決定（初期站方手動登記，見 scripts/grant-reviewer.mjs）。
// 佇列不帶作者；審核頁帶原作者與他的其他卡（owner 2026-11-08 取消盲審，見 review-author.ts）。詳情是作者送審當下本站替這張單存的快照，定案就刪；
// 同步開的重審單沒有快照（那時手上沒有作者的 token），審核人看的是變動後的公開資料。

async function reviewerSummary(env: Env, member: { id: string }, bearer: string, provider: ReturnType<typeof providerOf>, signal?: AbortSignal, knownNonReviewer=false) {
  const summary = knownNonReviewer ? {reviewer:false,pending:0,cases:0,reviews:0,comments:0}
    : await reviewSummary(env.DB, member, false, env);
  // 精選開關要不要出現：問供應商「這個人能不能代表本站」。只對審核人問——別人不會看到管理面板。
  let featured: CommunityStatus | null = null;
  if (summary.reviewer) {
    try {
      featured = await upstream.fetchCommunityStatus(env, bearer, provider, signal);
    } catch {
      featured = null;
    }
  }
  // 部落格入口：應用 owner／admin 就有，不必是審核人。審核人剛問過供應商，直接用那個答案；其他人走一小時的快取。
  const humanReviewer = summary.reviewer && await isHumanReviewer(env.DB, member.id);
  const blogWriter = summary.reviewer
    ? featured?.admin === true && humanReviewer
    : await blogWriterHint(env, member.id, bearer, provider, signal);
  return { ...summary, featured, blogWriter, canManageLengthExemptions: humanReviewer };
}

app.get("/v1/review/me", async (c) => {
  const member = await requireMember(c);
  return c.json(await reviewerSummary(c.env, member, bearerOf(c), providerOf(c)), 200, { "Cache-Control": "private, no-store" });
});

app.get("/v1/me/header-summary", async (c) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Referrer-Policy", "no-referrer");
  note(c, { event: "header_summary" });
  // A Provider hint is optional. Give it a shorter deadline than the browser request.
  const hintDeadline = AbortSignal.timeout(5_000);
  const member = await requireMember(c);
  const deviceToken=c.req.header("X-Device-Token");
  // A failed joined read must not turn a partial response into an outage.
  // Retry each branch independently, including the original reviewer guard.
  let pollError:unknown;
  const poll=await readNotificationPoll(c.env,member.id,deviceToken).catch(error=>{pollError=error;return null;});
  const [review, notifications] = await Promise.allSettled([
    reviewerSummary(c.env, member, bearerOf(c), providerOf(c), hintDeadline,poll?.row.reviewer===0),
    notificationSummary(c.env, member.id, c.req.query("lang"), deviceToken,poll),
  ]);
  if (review.status === "rejected" && notifications.status === "rejected") {
    c.set("summaryFailure", failureReason(review.reason, notifications.reason, pollError));
    return c.json({ error: "header_summary_unavailable" }, 503);
  }
  note(c, { outcome: review.status === "fulfilled" && notifications.status === "fulfilled" ? "ok" : "partial" });
  return c.json({
    review: review.status === "fulfilled" ? review.value : null,
    notifications: notifications.status === "fulfilled" ? notifications.value : null,
  });
});

/**
 * HearthRoom 精選卡（owner 2026-09-22）：審核人裡在供應商那邊是本站管理員的人，替社群把一張在榜的卡
 * 標成精選。標記先用他自己的令牌送到供應商（那邊決定作者的返點等級並管配額），成功了本站才記時間畫徽章。
 */
app.post("/v1/review/cards/:id/featured", async (c) => {
  await requireReviewer(c);
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1] ?? "";
  const body = (await c.req.json().catch(() => ({}))) as { featured?: unknown };
  if (typeof body.featured !== "boolean") throw new HttpError(400, "featured must be a boolean");
  // 卡屬於哪家供應商就用那家的令牌去標：令牌與卡不同家，供應商那邊本來就認不得這張卡。
  const provider = providerOf(c);
  const row = await getCard(c.env.DB, c.req.param("id"), provider);
  if (!row || row.status !== "approved" || row.provider !== provider) throw new HttpError(404, "card not found");
  await upstream.setFeatured(c.env, bearer, row.source_role_id, body.featured, provider);
  const featuredAt = body.featured ? Date.now() : null;
  await setCardFeatured(c.env.DB, row.id, featuredAt);
  note(c, { event: "card_featured", subject: row.source_role_id, detail: body.featured ? "on" : "off" });
  return c.json({ id: row.id, featured: body.featured, featuredAt });
});

app.get('/v1/review/decisions',async(c)=>{
 const member=await requireReviewer(c);
 const raw=c.req.query('before');
 const before=raw===undefined?undefined:Number(raw);
 if(before!==undefined&&(!Number.isSafeInteger(before)||before<=0))throw new HttpError(400,'invalid cursor');
 const q=(c.req.query('q')??'').trim().slice(0,100);
 // source=ai_fast_track：AI 快速通道核准的單（限管理員，見 review-fast-track.ts）
 const source=c.req.query('source');
 if(source!==undefined&&source!=='ai_fast_track')throw new HttpError(400,'invalid_arguments',undefined,{field:'source'});
 return c.json(await listReviewDecisions(c.env.DB,member.id,Date.now(),lang(c),before,q||undefined,source),200,{'Cache-Control':'private, no-store'});
});

app.get('/v1/mine/reviews/:id',async(c)=>{
 const member=await requireMember(c);
 const row=await c.env.DB.prepare(`SELECT s.status,CASE WHEN s.status IN ('approved','rejected') THEN s.note END AS note,s.submitted_at AS submittedAt,s.decided_at AS decidedAt,s.kind,
  CASE WHEN s.status='rejected' THEN s.reject_reasons END AS reasons,CASE WHEN s.status='rejected' THEN s.reject_coaching ELSE 0 END AS coaching,
  CASE WHEN s.status='approved' THEN s.approve_suggestions END AS suggestions,
  s.card_id AS cardNumber,w.source_provider AS provider,
  v.version_id AS versionId,v.public_role,x.state AS correctionState,x.created_at AS correctedAt,
  coalesce(x.state='complete' AND json_array_length(json_extract(x.command,'$.rewardPayoutEntryIds'))>0,0) AS rewardKept
  FROM review_submissions s
  -- 改判通過後版本列轉給了改判單（0152）：原本那張駁回的結果頁照樣打得開
  JOIN hosting_versions v ON v.submission_id IN (s.id,(SELECT f.id FROM review_submissions f WHERE f.flip_of=s.id AND f.status IN ('pending','approved') LIMIT 1))
  JOIN works w ON w.id=v.work_id
  LEFT JOIN review_corrections x ON x.submission_id=s.id AND x.state='complete'
  WHERE s.id=? AND w.member_id=? AND NOT ${FLIP_HIDDEN('s')}`).bind(c.req.param('id'),member.id).first<{
   status:string;note:string;submittedAt:number;decidedAt:number|null;versionId:string;public_role:string;correctionState:string|null;correctedAt:number|null;kind:string;reasons:string|null;coaching:number;suggestions:string|null;cardNumber:number;provider:string;
  }>();
 if(!row)throw new HttpError(404,'review result not found');
 // 作者只看到結果、理由代碼與審核員寫給他的補充。待審（含不受理中）一律是 pending，不分是否被移出佇列
 const {public_role,correctionState,reasons,coaching,suggestions,...result}=row;
 // 通過並附改進建議：作者結果頁的「可以更好的地方」（一律用輔導版的完整改法）
 return c.json({...result,reasons:parseReviewReasons(reasons),coaching:!!coaching,suggestions:parseReviewReasons(suggestions),name:pickLocale(JSON.parse(public_role).names,lang(c)),corrected:correctionState==='complete'},200,{'Cache-Control':'private, no-store'});
});

app.post('/v1/review/:id/correction',async(c)=>{
 const member=await requireReviewer(c);
 const body=await c.req.json().catch(()=>({})) as {operationId?:unknown;note?:unknown};
 if(typeof body.operationId!=='string'||typeof body.note!=='string')throw new HttpError(400,'invalid review correction');
 try{
  const result=await correctReview(c.env,{id:c.req.param('id'),member:member.id,operationId:body.operationId,note:body.note,now:Date.now()});
  queuePush(c);return c.json(result,200,{'Cache-Control':'private, no-store'});
 }catch(error){
  if(error instanceof HttpError&&(error.status===400||error.status===403))await bumpOp(c.env.DB,'review_correction','correct','denied');
  throw error;
 }
});

/**
 * 駁回改判為通過：原審核員或管理員用同一個送審版本開改判單，由發起人領取。
 * 冪等鍵 operationId（UUID）：同一個 operation 重送回當初的結果，拿去改別張單是 409。規則見 src/review-flip.ts。
 */
app.post('/v1/review/:id/flip',async(c)=>{
 const member=await requireReviewer(c);
 const body=await c.req.json().catch(()=>({})) as {operationId?:unknown;reason?:unknown};
 try{
  const result=await startFlip(c.env,{id:c.req.param('id'),memberId:member.id,operationId:body.operationId,reason:body.reason,now:Date.now()});
  note(c,{event:'review_flip',detail:'start'});
  queuePush(c);return c.json(result,result.replayed?200:201,{'Cache-Control':'private, no-store'});
 }catch(error){
  if(error instanceof HttpError&&(error.status===400||error.status===403))await bumpOp(c.env.DB,'review_flip','start','denied');
  if(error instanceof HttpError&&error.status===409&&error.message==='review_flip_superseded')await bumpOp(c.env.DB,'review_flip','start','superseded');
  throw error;
 }
});

/** 發起人撤回改判：維持原本的駁回，不通知作者。 */
app.post('/v1/review/:id/flip/withdraw',async(c)=>{
 const member=await requireReviewer(c);
 try{
  await withdrawFlip(c.env.DB,{id:c.req.param('id'),memberId:member.id,now:Date.now()});
  await bumpOp(c.env.DB,'review_flip','withdraw','success');
  note(c,{event:'review_flip',detail:'withdraw'});
  queuePush(c);return c.json({status:'rejected'},200,{'Cache-Control':'private, no-store'});
 }catch(error){
  if(error instanceof HttpError)await bumpOp(c.env.DB,'review_flip','withdraw',error.status===409?'conflict':'denied');
  throw error;
 }
});

function reviewDisplayNames(env: Env) {
  return moderationV2Enabled(env) ? reviewerNames(env.DB) : undefined;
}

app.get("/v1/review/queue", async (c) => {
  const member = await requireReviewer(c);
  const now = Date.now();
  const locale = lang(c);
  const rawTab = c.req.query("tab");
  const events = await featureOn(c, "events");
  if (rawTab === "entries" && !events) throw new HttpError(404, "not_found");
  const tab = rawTab === "new" || rawTab === "manual" || rawTab === "updates" || rawTab === "entries" ? rawTab : undefined;
  const items = await listQueue(c.env.DB, member.id, now, locale, tab, tab === "new" && c.req.query("lane") === "new", await reviewDisplayNames(c.env), events);
  const counts = await queueCounts(c.env.DB, now, c.req.query("refreshCounts") === "1", events);
  // 疑似批量的提示列只給管理員：同一個安裝的待審卡一組
  const manager = ["manager", "owner"].includes(String(await reviewerRole(c.env.DB, member.id)));
  note(c, { event: "review_queue", resultCount: items.length });
  return c.json({ items, counts, batchGroups: manager ? await suspectedBatchGroups(c.env.DB, now) : [], claimTtlMs: 45 * 60 * 1000 }, 200, { "Cache-Control": "private, no-store" });
});

/** 待審（不含不受理）裡疑似批量的安裝群組：每組一張錨點單與張數，不帶雜湊與帳號 */
async function suspectedBatchGroups(db: D1Database, now: number): Promise<{ scope: "device"; anchorId: string; count: number }[]> {
  // 張數跟批次 sheet 同一個口徑（groupSubmissionIds）：排除不受理中、重新審核單與共用電腦白名單成員
  const rows = await db.prepare(`SELECT sd.device_hash, MIN(s.id) AS anchor, COUNT(*) AS n FROM review_submissions s JOIN review_submission_devices sd ON sd.submission_id=s.id
    JOIN hosting_versions v ON v.submission_id=s.id
    WHERE s.status='pending' AND s.reopen_of IS NULL AND ${NOT_DECIDED} AND ${NOT_WITHDRAWING} AND NOT EXISTS(SELECT 1 FROM review_drops d WHERE d.submission_id=s.id AND d.restored_at IS NULL)
    AND NOT EXISTS(SELECT 1 FROM quota_device_exemptions e WHERE e.member_id=v.member_id AND e.revoked_at IS NULL)
    GROUP BY sd.device_hash HAVING COUNT(*)>=2 LIMIT 50`).all<{ device_hash: string; anchor: string; n: number }>();
  const signals = await deviceSignals(db, rows.results.map((r) => r.device_hash), now);
  return rows.results.filter((r) => signals.get(r.device_hash)?.suspected).map((r) => ({ scope: "device" as const, anchorId: r.anchor, count: r.n }));
}

/**
 * 不受理（審卡 V2）：不必先領取；不寫理由、不通知作者，作者端仍顯示審核中。任何審核員都能移出與復原，
 * 批量限管理員。規則見 src/review-drop.ts。
 */
app.post("/v1/review/:id/drop", async (c) => {
  const member = await requireReviewer(c);
  try {
    const body = (await c.req.json().catch(() => ({}))) as { marks?: unknown };
    const result = await dropSubmission(c.env.DB, { submissionId: c.req.param("id"), memberId: member.id, now: Date.now(), marks: body.marks });
    await bumpOp(c.env.DB, "review_drop", "drop", "success");
    note(c, { event: "review_drop", detail: "drop" });
    queuePush(c);
    return c.json(result, 200, { "Cache-Control": "private, no-store" });
  } catch (error) {
    if (error instanceof HttpError) await bumpOp(c.env.DB, "review_drop", "drop", error.status === 409 ? "conflict" : "denied");
    throw error;
  }
});

app.post("/v1/review/:id/restore", async (c) => {
  const member = await requireReviewer(c);
  const result = await restoreSubmission(c.env.DB, { submissionId: c.req.param("id"), memberId: member.id, now: Date.now() });
  await bumpOp(c.env.DB, "review_drop", "restore", result.restored ? "success" : "noop");
  note(c, { event: "review_drop", detail: "restore" });
  queuePush(c);
  return c.json(result, 200, { "Cache-Control": "private, no-store" });
});

app.get("/v1/review/dropped", async (c) => {
  const member = await requireReviewer(c);
  const raw = c.req.query("filter");
  const filter: DroppedFilter = raw === "single" || raw === "batch" || raw === "auto" || raw === "aged" ? raw : "all";
  const adultAllowed = (await memberNsfw(c.env.DB, member.id)).ageVerifiedAt !== null;
  const result = await listDropped(c.env.DB, { memberId: member.id, adultAllowed, now: Date.now(), lang: lang(c) }, filter, await reviewDisplayNames(c.env));
  note(c, { event: "review_dropped", resultCount: result.items.length });
  return c.json(result, 200, { "Cache-Control": "private, no-store" });
});

/** 批量 sheet 的內容：同一位作者或同一個安裝的待審卡（限管理員；安裝不認識就回 409） */
app.get("/v1/review/:id/group", async (c) => {
  const member = await requireReviewer(c);
  if (!["manager", "owner"].includes(String(await reviewerRole(c.env.DB, member.id)))) throw new HttpError(403, "review_batch_manager_required");
  const scope: GroupScope = c.req.query("scope") === "author" ? "author" : "device";
  const ids = await groupSubmissionIds(c.env.DB, c.req.param("id"), scope);
  if (!ids) throw new HttpError(409, "review_group_unknown");
  const adultAllowed = (await memberNsfw(c.env.DB, member.id)).ageVerifiedAt !== null;
  return c.json({ scope, items: await groupItems(c.env.DB, ids, { memberId: member.id, adultAllowed, now: Date.now(), lang: lang(c) }) }, 200, { "Cache-Control": "private, no-store" });
});

app.post("/v1/review/drop-batch", async (c) => {
  const member = await requireReviewer(c);
  const body = (await c.req.json().catch(() => ({}))) as { anchorId?: unknown; scope?: unknown; ids?: unknown; batchId?: unknown };
  if (typeof body.anchorId !== "string" || (body.scope !== "author" && body.scope !== "device") || !Array.isArray(body.ids) || body.ids.some((v) => typeof v !== "string")) throw new HttpError(400, "invalid batch");
  const batchId = typeof body.batchId === "string" && /^[0-9a-f-]{36}$/.test(body.batchId) ? body.batchId : undefined;
  const result = await dropBatch(c.env.DB, { anchorId: body.anchorId, scope: body.scope, ids: body.ids as string[], memberId: member.id, now: Date.now(), batchId });
  await bumpOp(c.env.DB, "review_drop", "batch", result.skipped.length ? (result.dropped.length ? "partial" : "conflict") : "success");
  note(c, { event: "review_drop", detail: "batch", resultCount: result.dropped.length });
  queuePush(c);
  return c.json(result, 200, { "Cache-Control": "private, no-store" });
});

app.post("/v1/review/restore-batch", async (c) => {
  const member = await requireReviewer(c);
  const body = (await c.req.json().catch(() => ({}))) as { batchId?: unknown };
  if (typeof body.batchId !== "string") throw new HttpError(400, "invalid batch");
  const result = await restoreBatch(c.env.DB, { batchId: body.batchId, memberId: member.id, now: Date.now() });
  await bumpOp(c.env.DB, "review_drop", "restore_batch", "success");
  queuePush(c);
  return c.json(result, 200, { "Cache-Control": "private, no-store" });
});

app.post("/v1/review/:id/claim", async (c) => {
  const member = await requireReviewer(c);
  const id = c.req.param("id");
  const now = Date.now();
  const managedNew = c.req.query("lane") === "new";
  if (managedNew) await assertNewReviewLane(c.env.DB, id);
  const s = await claimSubmission(c.env.DB, id, member.id, now, false, managedNew);
  if (managedNew) await reviewEventStatement(c.env.DB, {
    key: `review_ai_handover:${id}`, submissionId: id, cardId: s.card_id,
    at: now, action: "review_ai_handover", actorKind: "reviewer", actorMemberId: member.id,
  }).run();
  note(c, { event: "review_claim", subject: s.source_role_id });
  return c.json({ id: s.id, claimedAt: s.claimed_at, generation:s.claim_generation });
});

app.post("/v1/review/:id/transfer-to-manual", async (c) => {
  const member = await requireReviewer(c);
  const body = await c.req.json().catch(() => null) as { generation?: unknown; reason?: unknown } | null;
  const result = await moveManualReview(c.env.DB, {
    id: c.req.param("id"), memberId: member.id, action: "handover",
    transferId: body?.generation, reason: body?.reason, now: Date.now(),
  }, await reviewDisplayNames(c.env));
  return c.json(result, 200, { "Cache-Control": "private, no-store" });
});

app.post("/v1/review/:id/return-to-new", async (c) => {
  const member = await requireReviewer(c);
  const body = await c.req.json().catch(() => null) as { transferId?: unknown } | null;
  const result = await moveManualReview(c.env.DB, {
    id: c.req.param("id"), memberId: member.id, action: "return", transferId: body?.transferId, now: Date.now(),
  }, await reviewDisplayNames(c.env));
  return c.json(result, 200, { "Cache-Control": "private, no-store" });
});

app.post("/v1/review/:id/release", async (c) => {
  const member = await requireReviewer(c);
  const body=await c.req.json().catch(()=>({})) as {generation?:unknown};
  if(typeof body.generation!=='string'||!body.generation)throw new HttpError(409,'claim changed');
  await releaseSubmission(c.env.DB, c.req.param("id"), member.id,body.generation);
  return c.body(null, 204);
});

app.post("/v1/review/:id/stamp", async (c) => {
  const member = await requireReviewer(c);
  const body = (await c.req.json().catch(() => ({}))) as { verdict?: unknown; note?: unknown; generation?:unknown; reasons?: unknown; coaching?: unknown; marks?: unknown; suggestions?: unknown; finalSource?: unknown; aiNoteTypes?: unknown; aiNote?: unknown; aiSuggestionId?: unknown; aiSuggestionAt?: unknown; authorNote?: unknown; aiInaccurate?: unknown; gameSkipReason?: unknown };
  if(typeof body.generation!=='string'||!body.generation)throw new HttpError(409,'claim changed');
  const submissionId = c.req.param("id");
  const managedNew = c.req.query("lane") === "new";
  if (managedNew) await assertNewReviewLane(c.env.DB, submissionId, {
    memberId: member.id, approveGeneration: body.verdict === "approve" ? body.generation : undefined,
  });
  // AI 為主（owner 2026-11-24）：審核頁定案時帶 finalSource（照 AI／改了 AI／無 AI 對照）；沒帶的舊頁面照舊直接蓋章。
  // 照 AI 定案不必帶結論（伺服器蓋 AI 那一筆），其他都要
  const twoStage = body.finalSource !== undefined;
  if (managedNew && twoStage) throw new HttpError(400, "invalid_arguments", undefined, { field: "finalSource" });
  const verdict = body.verdict === "approve" || body.verdict === "reject" ? body.verdict : null;
  if (!verdict && !(twoStage && body.finalSource === "ai")) throw new HttpError(400, "verdict must be approve or reject");
  const noteText = typeof body.note === "string" ? body.note : "";
  // 駁回要理由代碼（至少一個，「其他」要補充）；只送說明的舊頁面記成「其他」。規則見 normalizeRejectReasons
  // 說明是寫給作者的：超過上限整個拒絕，不默默截掉尾巴讓審核員以為作者收到了全文
  if (noteText.trim().length > REVIEW_NOTE_MAX) throw new HttpError(400, "note_too_long");
  const decision = verdict ? { verdict: verdict as "approve" | "reject", note: noteText, reasons: body.reasons, coaching: body.coaching === true, marks: body.marks, suggestions: body.suggestions } : null;
  const gameSkip = body.gameSkipReason !== undefined ? { gameSkipReason: body.gameSkipReason } : {};
  const metricVerdict = (verdict ?? "approve") as "approve" | "reject";
  const result = await (twoStage
    ? finalizeTwoStage(c.env.DB, c.env, { submissionId, memberId: member.id, now: Date.now(), generation: body.generation, source: body.finalSource, decision, aiNoteTypes: body.aiNoteTypes, aiNote: body.aiNote, aiSuggestionId: body.aiSuggestionId, aiSuggestionAt: body.aiSuggestionAt, authorNote: body.authorNote, aiInaccurate: body.aiInaccurate, ...gameSkip })
        .then(async (r) => { await bumpOp(c.env.DB, "review_two_stage", "final", r.finalSource); return r; })
    : stampSubmission(c.env.DB, { submissionId, memberId: member.id, verdict: verdict!, note: noteText, now: Date.now(), generation:body.generation, managedNew, reasons: body.reasons, coaching: body.coaching === true, marks: body.marks, suggestions: body.suggestions, ...gameSkip },c.env))
    .catch(async (error) => { if (error instanceof HttpError && [400, 403, 409, 410].includes(error.status)) await bumpOp(c.env.DB, "review_stamp", metricVerdict, error.status === 409 || error.status === 410 ? "conflict" : "denied");
      // 賽事還在預覽：預覽以外的審核員只知道現在不能核准，不知道是因為參賽
      if (error instanceof HttpError && error.message === "event_entry_unmanaged" && !(await featureOn(c, "events"))) throw new HttpError(409, "review_approval_unavailable");
      throw error; });
  if (result.submission.status !== "pending") resetQueueCountsMemo();
  const finalVerdict = result.submission.status === "rejected" ? "reject" : "approve";
  await bumpOp(c.env.DB, "review_stamp", finalVerdict, "success");
  note(c, { event: "review_stamp", subject: result.submission.source_role_id, detail: finalVerdict === "reject" ? "reject" : result.cardStatus === "approved" ? "approved" : "approve" });
  // 過審操作已透過服務身分發放；這裡只讀結果，失敗由專用排程重試。
  const paid = result.submission.status === "approved" ? await rewardOnApproval(c, member.id, Number(result.submission.card_id)) : { reward: null };
  queuePush(c);
  return c.json({
    id: result.submission.id,
    status: result.submission.status,
    cardStatus: result.cardStatus,
    stamps: { approve: result.approvals, required: result.required },
    // 定案實際記下的來源（無 AI 對照但 AI 剛好判完會記成 modified）
    ...("finalSource" in result ? { finalSource: result.finalSource } : {}),
    ...paid,
  });
});

/**
 * 冷凍並討論（審核員 2026-11-08）：先把一張卡擋下來討論。冷凍中誰都不能通過或駁回；
 * 任何審核員都能解凍，解別人的要寫理由（D-20261222-26）。規則見 src/review.ts hold／unhold。
 */
app.post("/v1/review/:id/hold", async (c) => {
  const member = await requireReviewer(c);
  const body = (await c.req.json().catch(() => ({}))) as { generation?: unknown; reason?: unknown };
  if (typeof body.generation !== "string" || !body.generation) throw new HttpError(409, "claim changed");
  try {
    const { hold, placed } = await holdSubmission(c.env.DB, { submissionId: c.req.param("id"), memberId: member.id, now: Date.now(), generation: body.generation, reason: typeof body.reason === "string" ? body.reason : "" }, await reviewDisplayNames(c.env));
    if (placed) await bumpOp(c.env.DB, "review_hold", "hold", "success");
    note(c, { event: "review_hold", detail: "hold" });
    queuePush(c);
    return c.json({ hold }, 200, { "Cache-Control": "private, no-store" });
  } catch (error) {
    if (error instanceof HttpError) await bumpOp(c.env.DB, "review_hold", "hold", error.status === 409 ? "conflict" : "denied");
    throw error;
  }
});

/**
 * 重新審核（審核員 2026-11-08）：已發布的卡回到待審清單。發起任一審核員、撤銷限管理員，
 * 規則見 src/review.ts reopenCard／withdrawReopen；決定走一般的 stamp（重審單另有分支）。
 */
app.post("/v1/moderation/cards/:id/reopen", async (c) => {
  try {
    const member = await requireReviewer(c);
    const body = (await c.req.json<{ reason?: unknown }>().catch(() => null)) ?? {};
    const { id, source } = await reopenCard(c.env, { cardId: c.req.param("id"), memberId: member.id, reason: typeof body.reason === "string" ? body.reason : "", now: Date.now() });
    await bumpOp(c.env.DB, "review_reopen", "open", "success");
    if (source === "public") await bumpOp(c.env.DB, "review_reopen", "open_public", "success");
    note(c, { event: "review_reopen", detail: "open" });
    queuePush(c);
    return c.json({ id }, 201, { "Cache-Control": "private, no-store" });
  } catch (error) {
    const outcome = error instanceof HttpError && error.status < 500 ? (error.status === 409 ? "conflict" : "denied") : "error";
    await bumpOp(c.env.DB, "review_reopen", "open", outcome);
    throw error;
  }
});

app.post("/v1/review/:id/withdraw", async (c) => {
  const member = await requireReviewer(c);
  const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown };
  try {
    await withdrawReopen(c.env.DB, { submissionId: c.req.param("id"), memberId: member.id, reason: typeof body.reason === "string" ? body.reason : "", now: Date.now() });
    await bumpOp(c.env.DB, "review_reopen", "withdraw", "success");
    note(c, { event: "review_reopen", detail: "withdraw" });
    queuePush(c);
    return c.json({ status: "superseded" }, 200, { "Cache-Control": "private, no-store" });
  } catch (error) {
    if (error instanceof HttpError) await bumpOp(c.env.DB, "review_reopen", "withdraw", error.status === 409 ? "conflict" : "denied");
    throw error;
  }
});

app.post("/v1/review/:id/unhold", async (c) => {
  const member = await requireReviewer(c);
  const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown; heldAt?: unknown };
  try {
    const released = await unholdSubmission(c.env.DB, { submissionId: c.req.param("id"), memberId: member.id, reason: typeof body.reason === "string" ? body.reason : "",
      heldAt: typeof body.heldAt === "number" ? body.heldAt : null, now: Date.now() }, await reviewDisplayNames(c.env));
    if (released) await bumpOp(c.env.DB, "review_hold", "release", "success");
    note(c, { event: "review_hold", detail: "release" });
    queuePush(c);
    return c.json({ hold: null }, 200, { "Cache-Control": "private, no-store" });
  } catch (error) {
    if (error instanceof HttpError) await bumpOp(c.env.DB, "review_hold", "release", error.status === 409 ? "conflict" : "denied");
    throw error;
  }
});

/**
 * 角色設定查重（只給審核人，作者看不到）。跟審核頁同一道門；結果每次現算，見 src/originality.ts。
 * 分開一支端點：查重慢或出錯都不拖累審核頁本身。
 */
app.get("/v1/review/:id/originality", async (c) => {
  const { s, finished } = await claimedSubmission(c);
  // 已定案的單只在保留期內查重（owner 2026-11-24：複核用）
  const snapshot = !finished || (await retainedUntil(c.env.DB, s.id, Date.now())) ? await loadSnapshot(c.env.DB, s.id) : null;
  const report = await originalityReport(c.env.DB, s, snapshot, lang(c));
  if (report.available && !finished) await recordOriginalityStatement(c.env.DB, s.id, report.similarity, "ngram1", Date.now()).run();
  note(c, { event: "review_originality", subject: s.source_role_id, detail: !report.available ? report.reason : report.similarity >= 0.3 ? "high" : report.similarity > 0 ? "some" : "none" });
  return c.json(report, 200, { "Cache-Control": "private, no-store" });
});

/**
 * 審核時改標籤（owner 2026-09-27）：作者少勾、勾錯標籤不值得退件，領著這張單的審核人直接改對再過審。
 * 只改這一次送審的版本：過審時跟名字、簡介一起從這一版帶上榜。作者之後編輯卡片就是重新送審，
 * 新版本用作者自己的標籤，不留站方覆蓋值——作者覺得不該有那個標籤，改卡刪掉再送審就好。
 */
app.post("/v1/review/:id/tags", async (c) => {
  const { member, s } = await claimedSubmission(c);
  if (s.status !== "pending") throw new HttpError(410, "review no longer active");
  if (s.claimed_by !== member.id || !claimIsLive(s, Date.now())) throw new HttpError(409, "claim this submission first");
  const body = (await c.req.json().catch(() => ({}))) as { tags?: unknown; fandom?: unknown; fandomId?: unknown; generation?: unknown };
  if (typeof body.generation === "string" && body.generation !== s.claim_generation) throw new HttpError(409, "claim changed");
  if (s.reopen_of) {
    if (!body.generation) throw new HttpError(409, "claim changed");
    const tags = body.tags === undefined ? undefined : normalizeTags(body.tags);
    const fandom = await resolveFandom(c.env.DB, body);
    const staged = await stageReopenMetadata(c.env.DB, s, {
      memberId: member.id, now: Date.now(), claimTtl: CLAIM_TTL_MS, tags, fandom,
    });
    return c.json(staged, 200, { "Cache-Control": "private, no-store" });
  }
  const tags = normalizeTags(body.tags);
  // 原作：沒帶就不動；帶了（編號或文字，含空字串）就換成那個
  const fandomInput = await resolveFandom(c.env.DB, body);
  // 改判單待審時版本列還在原本那張駁回單上（0152），核准時才轉過來
  const owner = s.flip_of ? { id: s.flip_of, state: "rejected" } : { id: s.id, state: "pending" };
  const version = await c.env.DB.prepare("SELECT version_id, public_role FROM hosting_versions WHERE submission_id = ? AND state = ?")
    .bind(owner.id, owner.state).first<{ version_id: string; public_role: string }>();
  // 舊流程由同步開的重審單沒有版本可改（公開資料跟著供應商走）
  if (!version?.public_role) throw new HttpError(409, "tags_not_editable");
  const role = JSON.parse(version.public_role) as UpstreamRole & { searchName?: string; searchText?: string; searchBody?: string; fandomQid?: string | null; fandomKey?: string; fandomSearch?: string };
  const fandom = fandomInput ?? { fandom: role.fandom ?? "", qid: role.fandomQid ?? null, key: role.fandomKey ?? "", search: role.fandomSearch ?? "" };
  // 標籤在簡介那一欄、原作在名稱那一欄：各自重算自己那一欄
  const next = { ...role, tags, fandom: fandom.fandom, fandomQid: fandom.qid, fandomKey: fandom.key, fandomSearch: fandom.search, searchName: buildSearchName({ ...role, fandom: fandom.fandom, fandomSearch: fandom.search }), searchText: buildSearchText({ ...role, tags }) };
  const fandomChanged = fandomInput !== undefined && fandomInput.key !== (role.fandomKey ?? "");
  await c.env.DB.batch([
    ...(fandomChanged ? [c.env.DB.prepare("INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id,public_change) SELECT ?,provider,source_role_id,?,'fandom','review',?,?,?,?,0 FROM cards WHERE id=?")
      .bind(crypto.randomUUID(), member.id, role.fandom ?? "", fandom.fandom, Date.now(), crypto.randomUUID(), s.card_id)] : []),
    c.env.DB.prepare("UPDATE hosting_versions SET public_role = ? WHERE version_id = ? AND submission_id = ? AND state = ?")
      .bind(JSON.stringify(next), version.version_id, owner.id, owner.state),
    // 稽核紀錄跟管理後台改標籤同一張表，卡片的管理頁看得到誰在什麼時候改了什麼
    c.env.DB.prepare("INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id,public_change) SELECT ?,provider,source_role_id,?,'tags','review',?,?,?,?,0 FROM cards WHERE id=?")
      .bind(crypto.randomUUID(), member.id, JSON.stringify(role.tags ?? []), JSON.stringify(tags), Date.now(), crypto.randomUUID(), s.card_id),
  ]);
  note(c, { event: "review_tags", subject: s.source_role_id });
  return c.json({ tags, fandom: fandom.fandom, fandomId: fandom.qid ?? undefined });
});

/** 這一版過審後會上榜的標籤與原作（審核人可能改過）。舊流程的單沒有版本：什麼都不回。 */
async function versionMeta(db: D1Database, submissionId: string, pendingUpdate: boolean) {
  // 改判單待審時版本列還在原本那張駁回單上（0152）
  const row = await db.prepare(`SELECT json_extract(public_role,'$.tags') AS tags,
    json_extract(public_role,'$.fandom') AS fandom, json_extract(public_role,'$.fandomQid') AS fandom_qid,
    update_kind, update_note FROM hosting_versions
    WHERE submission_id IN (?1, (SELECT flip_of FROM review_submissions WHERE id = ?1)) LIMIT 1`)
    .bind(submissionId).first<{
      tags: string | null; fandom: string | null; fandom_qid: string | null;
      update_kind: "minor" | "major"; update_note: string;
    }>();
  if (!row) return {};
  return {
    ...(row.tags ? { tags: JSON.parse(row.tags) as string[], fandom: row.fandom ?? "",
      ...(row.fandom_qid ? { fandomId: row.fandom_qid } : {}) } : {}),
    ...(pendingUpdate ? { updateKind: row.update_kind,
      ...(row.update_kind === "major" && row.update_note ? { updateNote: row.update_note } : {}) } : {}),
  };
}

/** 審核頁的公開欄位投影。 */
function publicReviewDetail(card: Pick<ReturnType<typeof toCard>, "name" | "summary" | "avatarUrl" | "backgroundUrl" | "tags">, contentHash: string, welcome = "") {
  return {
    partial: true,
    document: {
      roleName: card.name, roleDesc: card.summary,
      roleAvatar: card.avatarUrl ?? "", roleBackground: card.backgroundUrl ?? "", roleTag: JSON.stringify(card.tags),
      userName: "", roleDetailDesc: "", roleType: "", roleSex: "", roleSpeech: "", language: "", talkExample: "", roleOutputContract: "",
    },
    greetings: { welcome, alternates: [], prologue: [] },
    worldbook: null, worldbookAvailable: false,
    authorAsset: { rules: [], mountTrigger: "", mountLayer: "", pageMode: "classic", status: "", version: 0 },
    hashes: { card: "", welcome: "", worldbook: "", authorAsset: "", content: contentHash },
    costProfile: { personaChars: 0, worldbookEntryCount: 0, worldbookEnabledCount: 0, worldbookConstantCount: 0, worldbookChars: 0, worldbookConstantChars: 0, estimatedConstantTokens: 0, estimatedMaxTokens: 0 },
  };
}

/**
 * 審核人讀整份設定。要先領著這張單：沒領就沒在看，不該讀得到別人的卡。
 * 蓋過章的人例外：回頭看自己審過的單（等下一章、或已定案）是唯讀，不必再領。
 */
async function claimedSubmission(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>) {
  const member = await requireReviewer(c);
  const s = await getSubmission(c.env.DB, c.req.param("id")!);
  await assertReviewAvailable(c.env.DB, s.id);
  if (s.manual_review_id) await assertNotReviewCardAuthor(c.env.DB, s.card_id, member.id);
  if (s.status === "superseded" && s.reopen_of && !await cardForReopen(c.env.DB, s.id)) {
    throw new HttpError(409, "review_reopen_stale");
  }
  const stampedByMe = await hasStamped(c.env.DB, s.id, member.id);
  const role=await reviewerRole(c.env.DB,member.id);
  // 冷凍人回頭看自己冷凍的單也不必領：單子可能正被別人領著讀，他要能找到解凍
  const heldByMe=s.status==='pending'&&!!await c.env.DB.prepare('SELECT 1 FROM review_holds WHERE card_id=? AND member_id=?').bind(s.card_id,member.id).first();
  // 不受理清單的「查看」：唯讀，不必領取（不受理中的單本來就不能領）
  // 自己寫的卡例外：作者（包括身兼審核員的作者）永遠不該知道卡被不受理
  const droppedNow=s.status==='pending'&&await isDropped(c.env.DB,s.id)&&!await c.env.DB.prepare('SELECT 1 FROM hosting_versions WHERE submission_id=? AND member_id=?').bind(s.id,member.id).first();
  // 改判單：別的管理員可以唯讀查看（頁面寫明只有發起人能處理）；發起人的領取不逾時
  const flipReadOnly=s.status==='pending'&&!!s.flip_of&&s.flip_by!==member.id&&(role==='manager'||role==='owner');
  // 核准已記下、還沒上架的單（壓住的參賽卡會停好幾天）狀態仍是 pending，但審核已經結束：照已定案的單讀，不多給也不能改
  const finished=s.status!=='pending'||!!await c.env.DB.prepare('SELECT 1 FROM work_review_decisions WHERE submission_id=?').bind(s.id).first();
  if(!stampedByMe&&!heldByMe&&!droppedNow&&!flipReadOnly&&!(finished&&(role==='manager'||role==='owner'))){
    if(s.status!=='pending')throw new HttpError(410,'review no longer active');
    if(s.claimed_by!==member.id||!claimIsLive(s,Date.now()))throw new HttpError(409,'claim this submission first');
  }
  if(s.rating==='R'&&(await memberNsfw(c.env.DB,member.id)).ageVerifiedAt===null)throw new HttpError(403,'age_verification_required');
  return { member, s, stampedByMe, droppedNow, finished };
}

/** 作者側寫（審卡 V2）：只給審核頁；回標記、依據與覆寫，不回帳號以外的身分、不回裝置雜湊 */
async function reviewAuthorProfile(db: D1Database, submissionId: string, now: number) {
  const row = await db.prepare(`SELECT v.member_id, sd.device_hash FROM hosting_versions v LEFT JOIN review_submission_devices sd ON sd.submission_id=v.submission_id
    WHERE v.submission_id IN (?1, (SELECT flip_of FROM review_submissions WHERE id = ?1)) LIMIT 1`)
    .bind(submissionId).first<{ member_id: string; device_hash: string | null }>();
  if (!row) return null;
  const profiles = await authorProfiles(db, [row.member_id], now);
  await applyBatchMarks(db, profiles, now);
  const profile = profiles.get(row.member_id)!;
  const device = row.device_hash ? (await deviceSignals(db, [row.device_hash], now)).get(row.device_hash) : undefined;
  const ctx = await queueContextOf(db, submissionId);
  return {
    ...profile,
    batchSuspected: profile.manual.batch ? profile.batchSuspected : !!device?.suspected,
    autoBatch: !!device?.suspected,
    basis: { ...profile.basis, deviceAccounts: device ? device.accounts : null, deviceRecentWorks: device ? device.recentWorks : null },
    pendingSameAuthor: ctx.sameAuthor, pendingSameDevice: ctx.sameDevice,
  };
}

app.post("/v1/review/:id/author-mark", async (c) => {
  const { member, s } = await claimedSubmission(c);
  const body = (await c.req.json().catch(() => ({}))) as { kind?: unknown; value?: unknown; reasonCode?: unknown; note?: unknown; revoke?: unknown };
  if (body.kind !== "tier" && body.kind !== "batch") throw new HttpError(400, "review_mark_invalid");
  const author = await c.env.DB.prepare("SELECT member_id FROM hosting_versions WHERE submission_id=?").bind(s.id).first<{ member_id: string }>();
  if (!author) throw new HttpError(409, "review_author_unknown");
  const now = Date.now();
  if (body.revoke === true) {
    await revokeAuthorMark(c.env.DB, { authorMemberId: author.member_id, kind: body.kind, now });
    await bumpOp(c.env.DB, "review_author_mark", body.kind, "success");
    return c.json({ revoked: true, profile: await reviewAuthorProfile(c.env.DB, s.id, now) }, 200, { "Cache-Control": "private, no-store" });
  }
  const current = await reviewAuthorProfile(c.env.DB, s.id, now);
  const result = await markAuthor(c.env.DB, {
    authorMemberId: author.member_id, kind: body.kind, value: String(body.value ?? ""), reasonCode: String(body.reasonCode ?? ""),
    note: typeof body.note === "string" ? body.note : "", autoValue: body.kind === "tier" ? String(current?.autoTier ?? "unknown") : current?.autoBatch ? "suspected" : "clear",
    actorMemberId: member.id, now,
  });
  await bumpOp(c.env.DB, "review_author_mark", body.kind, "success");
  return c.json({ ...result, profile: await reviewAuthorProfile(c.env.DB, s.id, now) }, 200, { "Cache-Control": "private, no-store" });
});

/**
 * 更新差異（審卡 V2 第二批）：這張更新單跟送審時固定的基準版（上次過審版，或駁回後重送的上次駁回版）比。
 * 跟審核頁同一道門；只在待審期間讀（定案後不再讀私有設定），作者自己（身兼審核員）也看不到自己的卡。
 * 兩邊都是即時讀的 Harbor 封存版，不落本站；讀不到回 unreadable，畫面顯示無法比較。
 */
app.get("/v1/review/:id/diff", async (c) => {
  const { member, s, finished } = await claimedSubmission(c);
  if (finished) throw new HttpError(410, "review no longer active");
  if (await c.env.DB.prepare("SELECT 1 FROM hosting_versions WHERE submission_id=? AND member_id=?").bind(s.id, member.id).first()) throw new HttpError(403, "review_own_card");
  // 基準版有自己的分級：舊版是限制級、這次改成一般，未驗年齡的審核員也不能讀到舊版的原文
  const base = await c.env.DB.prepare("SELECT v.rating FROM review_submission_diffs d JOIN hosting_versions v ON v.hosted_revision_id=d.base_revision WHERE d.submission_id=?").bind(s.id).first<{ rating: string | null }>();
  if (base?.rating === "R" && (await memberNsfw(c.env.DB, member.id)).ageVerifiedAt === null) throw new HttpError(403, "age_verification_required");
  return c.json(await diffView(c.env, s.id), 200, { "Cache-Control": "private, no-store" });
});

/** 單卡審核紀錄（審卡 V2 第二批）：跟審核頁同一道門；審核員本人寫的卡看不到（作者不該知道卡被不受理） */
app.get("/v1/review/:id/timeline", async (c) => {
  const { member, s } = await claimedSubmission(c);
  await assertNotReviewCardAuthor(c.env.DB, s.card_id, member.id);
  return c.json(await reviewTimeline(c.env.DB, s.id, member.id, await reviewDisplayNames(c.env)), 200, { "Cache-Control": "private, no-store" });
});

function reviewCoverOf(document:unknown) {
  if (!document || typeof document !== 'object') return null;
  const {roleBackground,roleAvatar} = document as Record<string,unknown>;
  return typeof roleBackground === 'string' && roleBackground ? roleBackground : typeof roleAvatar === 'string' ? roleAvatar : null;
}

async function canMarkReviewCover(db:D1Database,s:Awaited<ReturnType<typeof getSubmission>>,memberId:string) {
  if (s.status !== 'pending' || s.claimed_by !== memberId || !claimIsLive(s,Date.now())) return false;
  const own = await db.prepare(`SELECT 1 FROM cards c WHERE c.id=? AND (
    EXISTS(SELECT 1 FROM member_identities i WHERE i.member_id=?2 AND i.provider=c.provider AND i.external_id=CAST(c.author_num_id AS TEXT))
    OR EXISTS(SELECT 1 FROM member_connections m WHERE m.owner_member_id=?2 AND m.provider=c.provider AND m.external_id=CAST(c.author_num_id AS TEXT))
    OR EXISTS(SELECT 1 FROM hosting_versions v WHERE v.card_id=c.id AND v.member_id=?2)
  )`).bind(s.card_id,memberId).first();
  return !own;
}

app.post("/v1/review/:id/cover", async c => {
  const {member,s,droppedNow} = await claimedSubmission(c);
  if (droppedNow || !await canMarkReviewCover(c.env.DB,s,member.id)) throw new HttpError(403,'cover_mark_forbidden');
  const row = await c.env.DB.prepare(`SELECT COALESCE(NULLIF(json_extract(v.public_role,'$.backgroundUrl'),''),
    NULLIF(json_extract(v.public_role,'$.avatarUrl'),''),c.background_url) AS cover
    FROM cards c LEFT JOIN hosting_versions v ON v.submission_id=COALESCE(?2,?3) WHERE c.id=?1`)
    .bind(s.card_id,s.flip_of,s.id).first<{cover:string|null}>();
  const body = await c.req.json<Record<string,unknown>>().catch(()=>({}));
  return c.json(await saveReviewerCover(c.env.DB,String(s.card_id),member.id,row?.cover??null,body,{id:s.id,generation:s.claim_generation}),200,{'Cache-Control':'private, no-store'});
});

app.get('/v1/review/:id/cover-alternate', async c => {
  const {s,finished} = await claimedSubmission(c);
  if (finished && !await retainedUntil(c.env.DB,s.id,Date.now())) throw new HttpError(404,'cover not found');
  const image = await alternateCoverImage(c.env,await reviewAlternateCoverKey(c.env.DB,s),'original');
  if (!image) throw new HttpError(404,'cover not found');
  return image;
});

async function reviewDuplicateDetail(
  c: Context<{ Bindings: Env; Variables: { ev: Pending } }>,
  submission: { id: string; card_id: string; flip_of?: string | null; reopen_of: string | null },
  memberId: string,
  canViewCurrent: boolean,
) {
  const db = c.env.DB;
  const inherited = submission.flip_of ?? submission.reopen_of;
  if (!canViewCurrent && !inherited) return null;
  if (inherited === PUBLIC_REOPEN_SOURCE) return null;
  const original = inherited ? await db.prepare("SELECT COALESCE(flip_of,id) AS id FROM review_submissions WHERE id=? AND card_id=?")
    .bind(inherited, submission.card_id).first<{ id: string }>() : null;
  if (inherited && (!original || !await retainedUntil(db, original.id, Date.now()))) return null;
  const evidenceId = original?.id ?? submission.id;
  const match = await fastTrackDuplicateOf(db, evidenceId);
  if (!match) return null;
  const author = await db.prepare(`SELECT 1 FROM cards c WHERE c.id=?1 AND (
      ${cardAuthorMemberSql("c")}=?2 OR EXISTS (SELECT 1 FROM hosting_versions v
        WHERE v.submission_id IN (?3, ?4) AND v.member_id=?2))`)
    .bind(submission.card_id, memberId, submission.id, evidenceId).first();
  if (author) return null;
  const sources = await Promise.all(match.sources.map(async (source) => {
    const card = await getPublicCard(c.env.DB, source.cardId);
    if (!card || card.status !== "approved" || card.public_blocked) {
      return { ...source, status: card?.status === "pending" ? "pending" : "removed", name: null };
    }
    // The matched card can have become private or age-restricted after the check.
    const access = await currentCardAccess(c.env, card).catch(() => null);
    if (!access?.reachable || access.access !== "public") return { ...source, status: "removed", name: null };
    if (isAdult(card) && !(await viewerAllowsNsfw(c, { card: true }))) return { ...source, status: "restricted", name: null };
    return { ...source, status: "approved", name: pickLocale(JSON.parse(card.names), lang(c)) };
  }));
  return { ...match, sources };
}

app.get("/v1/review/:id/detail", async (c) => {
  const { member, s, stampedByMe, droppedNow, finished } = await claimedSubmission(c);
  if (c.req.query("lane") === "new") await assertNewReviewLane(c.env.DB, s.id, { memberId: member.id, read: true });
  const retainUntil = !finished ? null : await retainedUntil(c.env.DB, s.id, Date.now());
  // 已定案、保留期過了：快照即使排程還沒刪掉也不再給
  let detail = !finished || retainUntil ? await loadSnapshot(c.env.DB, s.id) : null;
  const publicReopen = s.reopen_of === PUBLIC_REOPEN_SOURCE;
  if (publicReopen && !finished) {
    const snapshot = detail?.publicReopen as PublicReopenSnapshot | undefined;
    if (!snapshot) throw new HttpError(404, "snapshot not found");
    const card = {
      name: pickLocale(JSON.parse(snapshot.names), lang(c)),
      summary: pickLocale(JSON.parse(snapshot.summaries), lang(c)),
      avatarUrl: snapshot.cover, backgroundUrl: snapshot.cover, tags: JSON.parse(snapshot.tags) as string[],
    };
    detail = publicReviewDetail(card, s.content_hash, snapshot.welcome);
  }
  // 本站只留了查重原文：完整設定向 Harbor 讀作者送審的那一版。定案後只在保留期內讀（owner 2026-11-24：
  // 審核員要能回頭複核與仲裁；7 天，與 AI 不一致未仲裁最長 14 天），過期只給公開資料
  const useSealed = Boolean(detail?.slim);
  if (useSealed) {
    try {
      detail = await upstream.readSealedForReview(c.env, s.source_role_id, s.provider as ProviderId);
    } catch (error) {
      await bumpOp(c.env.DB, "review_detail_load", "sealed", "error");
      if (!finished) {
        // A Provider takedown receipt can arrive during the sealed read.
        if (s.reopen_of && error instanceof HttpError && error.status === 404) await assertReviewAvailable(c.env.DB, s.id);
        throw error;
      }
      detail = null;
    }
    if (detail) await bumpOp(c.env.DB, "review_detail_load", "sealed", "success");
  }
  if (!detail && finished) {
    // 定案時快照已刪（本站不留私有設定）：回頭看的審核人只拿得到社群登記的公開資料。
    const row = await getCard(c.env.DB, String(s.card_id));
    if (!row) throw new HttpError(404, 'card not found');
    if (publicReopen && row.rating === "R" && (await memberNsfw(c.env.DB, member.id)).ageVerifiedAt === null) {
      throw new HttpError(403, "age_verification_required");
    }
    const card = toCard(row, lang(c));
    const version=await c.env.DB.prepare('SELECT public_role FROM hosting_versions WHERE submission_id=?').bind(s.id).first<{public_role:string}>();
    if(version){
     const publicRole=JSON.parse(version.public_role) as UpstreamRole;
     card.name=pickLocale(publicRole.names,lang(c));card.summary=pickLocale(publicRole.summaries,lang(c));
     card.tags=publicRole.tags;card.backgroundUrl=publicRole.backgroundUrl??publicRole.avatarUrl??null;
    }
    detail = { ...publicReviewDetail(card, s.content_hash), closed: true };
  }
  if(!detail&&s.content_hash.startsWith('version:'))throw new HttpError(404,'snapshot not found');
  if (!detail) {
    // 沒有快照：同步發現公開資料變了而開的重審單。變的就是公開資料，審核人看現在的公開版本。
    const role = await upstream.fetchRole(c.env, s.source_role_id, s.provider as ProviderId);
    detail = {
      partial: true,
      document: {
        roleName: role.names.zh || role.names.en || role.names.ja || role.names.ko, roleDesc: role.summaries.zh || role.summaries.en || role.summaries.ja || role.summaries.ko,
        roleAvatar: role.avatarUrl ?? "", roleBackground: role.backgroundUrl ?? "", roleTag: JSON.stringify(role.tags),
        userName: "", roleDetailDesc: "", roleType: "", roleSex: "", roleSpeech: "", language: "", talkExample: "", roleOutputContract: "",
      },
      greetings: { welcome: role.welcome, alternates: [], prologue: [] },
      worldbook: null, worldbookAvailable: false,
      authorAsset: { rules: [], mountTrigger: "", mountLayer: "", pageMode: "classic", status: "", version: 0 },
      hashes: { card: "", welcome: "", worldbook: "", authorAsset: "", content: s.content_hash },
      costProfile: { personaChars: 0, worldbookEntryCount: 0, worldbookEnabledCount: 0, worldbookConstantCount: 0, worldbookChars: 0, worldbookConstantChars: 0, estimatedConstantTokens: 0, estimatedMaxTokens: 0 },
    };
  }
  if(!detail.partial){
    const length=reviewLength(detail);
    detail.reviewLength=length;
    if(s.review_length_total===null&&!finished)await recordReviewLengthStatement(c.env.DB,s.id,length.total).run();
    if(s.review_worldbook_entries===null&&!finished)await recordReviewCountsStatement(c.env.DB,s.id,reviewCounts(detail)).run();
  }
  if (!finished || retainUntil) {
    const game = await c.env.DB.prepare(`SELECT g.promo_images,g.author_tags,g.status,a.reason FROM hosting_versions v
      JOIN card_game_reviews g ON g.version_id=v.version_id
      LEFT JOIN audit_log a ON g.status='denied' AND a.subject_kind='game_review'
        AND a.subject_id=g.version_id AND a.operation_id=g.generation AND a.action='denied'
      WHERE v.submission_id IN (?1,?2)`).bind(s.id, s.flip_of ?? s.id)
      .first<{ promo_images: string; author_tags: string; status: string; reason: string | null }>();
    if (game && game.promo_images !== "[]") detail.promoImages = JSON.parse(game.promo_images);
    // 這版同時投稿成遊戲：待審＝通過就一併收錄；定案後保留期間顯示收錄結果。改判單核准前版本列還掛在原單上
    if (game && game.status !== "none") detail.game = { status: game.status as "pending" | "confirmed" | "denied", tags: JSON.parse(game.author_tags) as number[],
      ...(game.status === "denied" && game.reason ? { reason: game.reason } : {}) };
  }
  // 作者另外從卡片登記列給（reviewAuthor），審核單種類都一樣；快照裡的不用
  delete detail.authorNumId;
  delete detail.gameHowToPlay;
  const ratingCard = s.status === "pending" && !stampedByMe && s.claimed_by === member.id &&
    await isRatingClaimActive(c.env.DB, s.card_id, member.id, { reviewId: s.id, generation: s.claim_generation }, Date.now())
    ? await c.env.DB.prepare("SELECT c.names,c.rating,c.status,c.approved_version_id,f.rating AS rating_floor,f.set_at AS floor_set_at FROM cards c LEFT JOIN review_rating_floors f ON f.card_id=c.id WHERE c.id=?").bind(s.card_id).first<{ names: string; rating: string | null; status: string; approved_version_id: string | null; rating_floor: string | null; floor_set_at: number | null }>()
    : null;
  const ratingCorrection = ratingCard ? {
    id: String(s.card_id), cardNumber: Number(s.card_id), name: pickLocale(JSON.parse(ratingCard.names), lang(c)),
    rating: ratingCard.rating, ratingFloor: ratingCard.rating_floor,
    hasPublishedVersion: !!ratingCard.approved_version_id || ratingCard.status === "approved",
    adjusted: ratingCard.floor_set_at !== null && ratingCard.floor_set_at >= s.submitted_at,
  } : null;
  const history = await submissionHistory(c.env.DB, s.id);
  // 我這一章是怎麼定案的（照 AI／改了 AI／無 AI 對照；舊資料可能是 blind）；只回給本人
  const myFinalSource = (await c.env.DB.prepare("SELECT final_source FROM review_events WHERE event_key=?").bind(`stamp:${s.id}:${member.id}`).first<{ final_source: string | null }>())?.final_source ?? null;
  const stamps = await c.env.DB
    .prepare("SELECT verdict, note, created_at, member_id FROM review_stamps WHERE submission_id = ? ORDER BY created_at ASC")
    .bind(s.id)
    .all<{ verdict: string; note: string; created_at: number; member_id: string }>();
  const names = await reviewDisplayNames(c.env);
  // 核准已記下但還沒上架；賽事只對預覽成員說
  const event = await featureOn(c, "events") ? await reviewCardEvent(c.env.DB, s.card_id, lang(c)) : null;
  const held = finished && s.status === "pending" ? { decided: true, ...(event ? { inEvent: true } : {}) } : {};
  note(c, { event: "review_detail", subject: s.source_role_id, detail: s.kind });
  const body = {
    submission: {
      id: s.id, kind: s.kind, status: s.status, ...held, ...(event ? { event } : {}), contentHash: s.content_hash, submittedAt: s.submitted_at, decidedAt: s.decided_at,
      // 作者問卷：級別、情節名稱、每題答案。審核人對照內容看是不是他說的那樣；問卷上線前送的單是 null
      lengthExempt:await reviewLengthExemptForCard(c.env.DB,s.card_id),
      rating: s.rating, ratingDescriptors: s.rating_descriptors ? JSON.parse(s.rating_descriptors) : [], ratingAnswers: s.rating_answers ? JSON.parse(s.rating_answers) : null,
      claimedByMe: s.claimed_by === member.id, stampedByMe, claimGeneration:s.claim_generation, required: STAMPS_REQUIRED[s.kind],
      hold: !finished ? await holdOf(c.env.DB, s.card_id, member.id, names) : null,
      // 重新審核：發起理由只給審核員看
      ...(s.reopen_of ? { reopen: true, reopenSource: publicReopen ? "public" : "sealed", reopenReason: s.reopen_reason } : {}),
      // 同一張卡第幾次送審、上一次的結果與說明：審核人不必靠記憶認出「被退後重送」的卡
      ...history,
      type: submissionType({ reopen_of: s.reopen_of, kind: s.kind, previous: history.previous?.status ?? null }),
      // mine：哪一章是我蓋的（結果卡顯示「你的決定」）；不帶審核員身分
      // AI 快速通道（系統身分）蓋的章標出來源，審核員與管理員才認得出那一章不是人蓋的
      stamps: stamps.results.map((st) => ({ verdict: st.verdict, note: st.note, at: st.created_at, mine: st.member_id === member.id,
        ...(st.member_id === member.id && myFinalSource ? { finalSource: myFinalSource } : st.member_id === FAST_TRACK_ACTOR ? { finalSource: FAST_TRACK_SOURCE } : {}) })),
      correction:await c.env.DB.prepare("SELECT note,created_at AS at,state,operation_id AS operationId,public_state AS publicState,actor_member_id=? AS canResume FROM review_corrections WHERE submission_id=? ORDER BY rowid DESC LIMIT 1").bind(member.id,s.id).first(),
      ...(await correctionEligibility(c.env.DB,s.id,member.id,Date.now())),
      // 駁回改判為通過：這張是改判單就帶改判說明；是駁回單就帶能不能改判、作者有沒有改稿重送
      ...(await flipDetail(c.env.DB, s, member.id, names)),
    },
    ratingCorrection,
    manualReview: !finished && s.manual_review_id ? await activeManualReview(c.env.DB, s.id, member.id, names) : null,
    fastTrackDuplicate: await reviewDuplicateDetail(c, s, member.id, !finished || !!retainUntil),
    // 審核人可能改過這一版的標籤（見 /v1/review/:id/tags）：審核頁看的是過審時會上榜的那一份
    card: { id: String(s.card_id), roleId: s.source_role_id, ...(s.reopen_of ? await reopenMetadataView(c.env.DB, s) : await versionMeta(c.env.DB, s.id, !finished && s.kind === "re")),
      ...((!finished || retainUntil) && await reviewAlternateCoverKey(c.env.DB,s) ? { hasAlternateCover:true } : {}),
    },
    coverMark: {
      ...coverState(await readCoverFlags(c.env.DB,s.card_id),reviewCoverOf(detail.document)),
      canMark: !droppedNow && await canMarkReviewCover(c.env.DB,s,member.id),
    },
    // 原作者：供應商帳號名稱、數字帳號 ID、本站代號與卡數。只有審核頁給，作者端與玩家端不變
    author: await reviewAuthor(c.env.DB, s.card_id),
    // 審卡 V2：作者標記與依據（只給審核員）、不受理狀態、送審特徵（快速審的重點檢查用）、駁回理由
    authorProfile: !finished ? await reviewAuthorProfile(c.env.DB, s.id, Date.now()) : null,
    dropped: droppedNow,
    features: await c.env.DB.prepare("SELECT features, after_drop AS afterDrop FROM review_submission_features WHERE submission_id=?").bind(s.id).first<{ features: string; afterDrop: number }>()
      .then((f) => (f ? { ...(JSON.parse(f.features) as Record<string, unknown>), afterDrop: !!f.afterDrop } : null)),
    rejectReasons: s.status === "rejected" ? parseReviewReasons(s.reject_reasons) : [],
    // 定案後的保留期（到期時間）；過期或讀不到時 null，頁面顯示「內容已過保留期」
    retainUntil,
    rejectCoaching: s.status === "rejected" ? !!s.reject_coaching : false,
    detail,
  };
  const headers = { "Cache-Control": "private, no-store" };
  if (useSealed) return c.body(streamJson(body), 200, { ...headers, "Content-Type": "application/json; charset=UTF-8" });
  return c.json(body, 200, headers);
});

/**
 * 同一位作者的所有卡與各自的審核狀態（owner 2026-11-08：盜卡抓到一張要能一串查出）。
 * 跟審核頁同一道門；作者用審核單找，伺服器端解析，網址與回應都沒有成員 ID。
 * 未驗年齡的審核員看不到成人卡的名稱與封面，卡號與狀態照列。
 */
/**
 * 作者行為（只給審核員，owner 2026-11-24）：本週送審額度、近 24 小時／7 天送審數、送審間隔、近期每張字數、
 * 同裝置帳號數，以及超過門檻的異常提示。跟審核頁同一道門；只回數字，不回帳號或裝置識別碼。
 */
app.get("/v1/review/:id/author-activity", async (c) => {
  // 使用量（owner 要看審核員有沒有在用這一區）：讀成功、被擋（沒領取、不是審核員、找不到作者等 4xx）、出錯
  try {
    const { s } = await claimedSubmission(c);
    const activity = await authorActivity(c.env.DB, s.id, Date.now());
    if (!activity) throw new HttpError(404, "author_unknown");
    await bumpOp(c.env.DB, "review_author_activity", "read", "success");
    return c.json(activity, 200, { "Cache-Control": "private, no-store" });
  } catch (error) {
    await bumpOp(c.env.DB, "review_author_activity", "read", error instanceof HttpError && error.status < 500 ? "denied" : "error");
    throw error;
  }
});

app.get("/v1/review/:id/author-cards", async (c) => {
  const { member, s } = await claimedSubmission(c);
  const adultAllowed = (await memberNsfw(c.env.DB, member.id)).ageVerifiedAt !== null;
  const result = await authorCards(c.env.DB, s.card_id, { lang: lang(c), adultAllowed });
  if (!result) throw new HttpError(404, "card not found");
  note(c, { event: "review_author_cards", resultCount: result.items.length });
  return c.json(result, 200, { "Cache-Control": "private, no-store" });
});

/** 作者自己撤銷登記。這是作品離開榜單的唯一途徑。 */
app.delete("/v1/cards/:id", async (c) => {
  const me = await requireAuthor(c);
  await unregister(c.env.DB, c.req.param("id"), me.accountNumId, providerOf(c), c.env, bearerOf(c));
  note(c, { event: "unregister", subject: c.req.param("id") });
  return c.body(null, 204);
});

/**
 * 前端的事件回報。
 *
 * 只收服務端看不到的那幾件事：外連 CTA 點擊、分享走了哪條路、登入流程、前端錯誤。
 * 頁面瀏覽不走這裡——看榜單就會打 /v1/cards、看卡片就會打 /v1/cards/:id，那才是行為信號。
 *
 * 這是全站唯一不需要登入就能寫入的端點，所以三道門：同源、事件白名單、批量上限。
 * 任何一道沒過都靜默回 204——不給刷的人任何「我被擋了」的回饋，也不佔回應體頻寬。
 * 這裡的數字天生可偽造，只能看趨勢，永遠不進排序、榜單或結算。
 */
const BEACON_MAX = 20;

app.post("/v1/e", async (c) => {
  const origin = c.req.header("Origin");
  if (origin) {
    try {
      if (new URL(origin).host !== new URL(c.req.url).host) return c.body(null, 204);
    } catch {
      return c.body(null, 204);
    }
  }
  const body = (await c.req.json().catch(() => null)) as unknown;
  if (!Array.isArray(body)) return c.body(null, 204);
  const country = (c.req.raw.cf?.country as string) ?? "";
  const client = clientKind(c.req.header("User-Agent"));
  for (const raw of body.slice(0, BEACON_MAX)) {
    const item = (raw ?? {}) as Record<string, unknown>;
    const event = String(item.event ?? "");
    if (!BEACON_EVENTS.has(event)) continue;
    if (event === BOARD_TAB_CLICK || event === BOARD_CONTROL_CLICK) {
      const click = boardClick(event, item);
      if (click) emit(c.env, c.executionCtx, { event, ...click, outcome: "ok", client: client === "bot" ? "bot" : "beacon" });
      continue;
    }
    if (event === CHAT_BODY_MISSING) {
      const chatBody = chatBodyObservation(item);
      if (chatBody) emit(c.env, c.executionCtx, { event, detail: chatBody.modelFamily, chatBody });
      continue;
    }
    if (event === "site_notice") {
      const action = SITE_NOTICE_ACTIONS.find(value => value === item.detail);
      if (action && isSiteNoticeId(item.subject)) {
        emit(c.env, c.executionCtx, {
          event, subject: item.subject, detail: action, outcome: "ok", client: client === "bot" ? "bot" : "beacon",
        });
      }
      continue;
    }
    const draftRestored = event === "chat_draft_restored";
    // 遊玩畫布的固定結果：只收列好的值，其餘欄位一律不寫
    const microphone = event === "card_mic";
    const fixed = draftRestored || microphone || event === "stage_left_full";
    const detail = draftRestored ? chatDraftRestoreReason(item.detail) : microphone ? cardMicrophoneEvent(item.detail) : fixed ? stageWayBack(item.detail) : String(item.detail ?? "");
    if (fixed && !detail) continue;
    emit(c.env, c.executionCtx, {
      event,
      from: surfaceOf(typeof item.from === "string" ? item.from : undefined),
      route: !fixed && typeof item.route === "string" ? item.route : "",
      locale: !fixed && typeof item.locale === "string" ? item.locale.slice(0, 16) : "",
      country,
      subject: fixed ? "" : safeSubject(item.subject),
      detail: fixed || BEACON_DETAILS.has(detail) ? detail : "",
      outcome: draftRestored || item.ok === false ? "error" : "ok",
      client: client === "bot" ? "bot" : "beacon",
    });
  }
  return c.body(null, 204);
});

/**
 * 有界並發。
 *
 * 開 limit 個工作者共用一個游標，各自取下一筆做完再取——所以慢的那幾筆不會拖住
 * 其他人，總時間趨近「總量 ÷ 並發數」而不是總量的線性和。
 *
 * 游標的 cursor++ 在 JS 的單執行緒事件迴圈裡是原子的，不需要鎖。
 */
async function pooled<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      await work(items[cursor++]!);
    }
  });
  await Promise.all(workers);
}

/**
 * 每小時同步一批卡片的名稱、封面與作者資料；熱度另由 syncHeat 每小時 :52 整批同步。
 * 作者在上游改了卡或換了圖，這裡下一輪自動跟上，不必回來重新登記。
 *
 * 並發而不是串行：每張卡要一次跨網域往返，串起來跑的話總時間隨卡量線性成長，
 * 撞到 Worker 的執行時間上限之後，那一批後面的卡整輪都不會同步——而且不會報錯，
 * 只是榜單悄悄停在舊值。並發上限刻意壓在個位數：目標是「明顯更快」，
 * 不是把上游打滿。
 */
/** Worker 一次執行最多 50 個對外請求（見 wrangler.toml SYNC_BATCH_SIZE 的說明）；留兩個餘裕。 */
const SUBREQUEST_BUDGET = 48;
/**
 * 一輪最多下榜幾張。真的刪卡是零星的；同一小時一批卡同時「不見了」，比較可能是上游出狀況
 * （資料庫還原、租戶設定、權限）而不是作者們同時刪卡——那一輪一張都不下榜，當成暫時性失敗。
 */
const GONE_PER_ROUND = 3;

export async function syncBatch(env: Env): Promise<{ ok: number; failed: number; delisted: number; ms: number }> {
  const started = Date.now();
  let spent = 0; // 這一輪已經用掉的子請求
  // 只讀取目前已核准的封存版本；草稿改動不觸發版本切換或重審。
  const limit = Math.max(1, Math.min(Number(env.SYNC_BATCH_SIZE) || 50, SUBREQUEST_BUDGET));
  const batch = await dueForSync(env.DB, limit);
  // 已發布到另一家的副本：熱度加總（owner 2026-09-17）。一次查完整批，D1 也算子請求。
  const concurrency = Math.max(1, Number(env.SYNC_CONCURRENCY) || 6);
  let ok = 0;
  let failed = 0;
  let delisted = 0;
  const now = Date.now();

  const writes: D1PreparedStatement[] = [];
  const gone: typeof batch = [];
  const authorsSeen = new Map<string, { provider: ProviderId; externalId: number }>();

  await pooled(batch, concurrency, async (row) => {
    try {
      const provider = row.provider as ProviderId;
      spent++;
      if(!row.approved_hosted_role_id){
        writes.push(env.DB.prepare('UPDATE cards SET last_synced_at=? WHERE id=?').bind(now,row.id));return;
      }
      // 原作是本站的欄位，上游沒有：從卡上帶回來（含作品各語言的名字），重算的索引才不會把它洗掉
      const role = { ...(await upstream.fetchRole(env, row.approved_hosted_role_id, provider)), fandom: row.fandom, fandomSearch: row.fandom_search };
      // 重審改過的標籤屬於目前公開版，封存內容同步不能拿作者原值蓋掉。
      if (row.reopen_tags_edited) role.tags = JSON.parse(row.tags) as string[];
      writes.push(syncStatement(env.DB, row.id, row.talk_num, role, now, row));
      if (typeof role.gameEligible === "boolean" && role.roleId === row.approved_hosted_role_id && row.approved_version_id) {
        const next = role.gameEligible ? "pending" : "none";
        writes.push(env.DB.prepare(`UPDATE card_game_reviews SET status=?,generation=?
          WHERE version_id=? AND card_id=? AND ${role.gameEligible ? "status='none'" : "status<>'none'"}
          AND EXISTS(SELECT 1 FROM cards WHERE id=? AND approved_version_id=? AND approved_hosted_role_id=? AND provider_public_epoch=?)`)
          .bind(next, crypto.randomUUID(), row.approved_version_id, row.id, row.id, row.approved_version_id, row.approved_hosted_role_id, row.provider_public_epoch));
      }
      // 作者一定要有成員列（公開 ID 從那裡來）。0005 之前登記、之後沒再登入過的作者會缺——
      // 先記下來，迴圈外一次查、缺的併進同一批寫入（D1 呼叫也算子請求，迴圈裡逐張查會吃掉上游的額度）。
      authorsSeen.set(`${row.provider}:${role.authorNumId}`, { provider: row.provider as ProviderId, externalId: role.authorNumId });
      ok++;
    } catch (err) {
      // Harbor 親口說這張不在了（role_not_found）：先記下來，迴圈外決定要不要下榜。
      if (err instanceof RoleGone) {
        gone.push(row);
        return;
      }
      // 其餘失敗（服務重啟、網路抖動、5xx、邊緣或路由的裸 404）當暫時性：保留，下一輪仍排在最前面重試。
      // 不因為一次讀不到就刪掉作者的登記——那個代價遠大於榜單短暫顯示舊資料。
      failed++;
      console.error("sync failed", { provider:row.provider });
    }
  });

  // 下榜：排到隊尾，登記與審核紀錄都留著。以前一律當暫時性失敗——不推進 last_synced_at，
  // 於是它每輪都排第一個、永遠佔一個名額，榜上一直掛著舊資料（2026-09-28 起一張在 Harbor 已刪除的卡每小時重讀一次）。
  // 只在讀的仍是過審那一份時才下榜：讀到一半剛好換了新的過審版，舊版消失是正常的。
  // 'unshared' 是既有的「不上榜、卡片頁 404」狀態，改回 approved 就恢復，不刪任何東西。
  if (gone.length > GONE_PER_ROUND) {
    failed += gone.length;
    console.warn("sync: too many cards reported gone in one round; delisting none", { count: gone.length });
  } else {
    for (const row of gone) {
      writes.push(env.DB.prepare("UPDATE cards SET status=CASE WHEN status='approved' THEN 'unshared' ELSE status END, last_synced_at=? WHERE id=? AND approved_hosted_role_id=? AND provider_public_blocked=0 AND provider_public_epoch=?").bind(now, row.id, row.approved_hosted_role_id, row.provider_public_epoch));
      delisted++;
    }
    if (gone.length) console.warn("sync delisted", { count: gone.length });
  }

  // 缺成員列的作者補上（一次查詢；id 與公開 ID 在這裡產生，寫入併進下面那一批）。
  writes.push(...(await missingMemberStatements(env.DB, [...authorsSeen.values()], now)));

  // 一次寫完而不是邊抓邊寫：D1 是單寫者，一筆一個往返的話寫入會蓋掉並發抓取的收益。
  // 代價是整批一起成功或一起失敗——對同步來說可以接受，下一輪本來就會重跑。
  if (writes.length) await env.DB.batch(writes);

  return { ok, failed, delisted, ms: Date.now() - started };
}

/**
 * 下載頁、卡片頁與作者頁的 HTML：把分享預覽寫進 <head>，其餘照 SPA 的 index.html。
 *
 * 只有 wrangler.toml 裡 run_worker_first 列出的路徑會進到這裡；其他路徑直接由
 * 靜態資源層回應，不經過 Worker。找不到的卡回 404 狀態，但內容仍是 index.html——
 * 前端會畫自己的 404 頁，而抓取器與搜尋引擎得到正確的狀態碼。
 */
const OTHER_SOURCE_PAGE = /^(?:\/(?:zh-Hans|en|ja|ko))?\/components\/(?:sources\/)?gh\//;
/** 組件庫、平台源頁與平台源的單一組件頁：分享預覽寫自己的標題與簡介 */
const COMPONENTS_PAGE = /^(?:\/(zh-Hans|en|ja|ko))?\/components(?:\/sources\/(?:official|community)|\/((?:official|community)\/[a-z0-9-]+))?\/?$/;
/** 單一組件頁最多等目錄多久；等不到就先送出頁面，前端自己會讀 */
const COMPONENT_PREVIEW_MS = 800;
/** 組件庫 2026-12-24 從遊戲專區搬到 /components；外面已經貼出去的舊網址轉過去，語言前綴與查詢條件照留 */
const OLD_COMPONENTS_PAGE = /^((?:\/(?:zh-Hans|en|ja|ko))?)\/games(\/components(?:\/.*)?)$/;
const PAGE = /^(?:\/(zh-Hans|en|ja|ko))?\/(download|updates|guide|cards|authors)(?:\/([^/]+))?\/?$/;
const PAGE_TTL = 60;

function robotsNoindex(rewriter: HTMLRewriter, restrictedAdult: boolean, cardNotFound = false): HTMLRewriter {
  const directives = restrictedAdult ? 'noindex,nofollow' : 'noindex, nofollow';
  const marker = cardNotFound ? ' data-card-not-found' : '';
  return rewriter.on('head', { element(e) { e.append(`<meta name="robots" content="${directives}"${marker}>`, { html: true }); } });
}

function noindexShell(shell: Response, status = 200, restrictedAdult = false): Response {
  const response = robotsNoindex(new HTMLRewriter(), restrictedAdult, status === 404 && !restrictedAdult)
    .transform(new Response(shell.body, { status, headers: shell.headers }));
  response.headers.set('Cache-Control', 'private, no-store');
  setNoindexHeader(response, restrictedAdult);
  response.headers.delete('etag');
  response.headers.delete('last-modified');
  return response;
}

function setNoindexHeader(response: Response, restrictedAdult: boolean): void {
  response.headers.set('X-Robots-Tag', restrictedAdult ? 'noindex, nofollow, noimageindex' : 'noindex, nofollow');
}
const SITE_ROUTE_LOCALE = /^\/(zh-Hans|en|ja|ko)(?:\/|$)/;
const SITE_API_PATH = /^\/(?:v1|api)(?:\/|$)/;
const SITE_PLAY_PATH = /^(?:\/(?:zh-Hans|en|ja|ko))?\/play(?:\/|$)/;
const SITE_STATIC_PATH = /^\/(?:assets|icons|mascot|og|sandbox)(?:\/|$)|\.[a-z0-9]{1,8}$/i;
const SITE_NON_SPA_PATH = /^\/(?:auth|internal|go|metrics)(?:\/|$)/;
const PUBLIC_DIRECTORY_PATH = /^\/(?:campaigns|achievements)\/?$/;

async function siteErrorShell(request: Request, path: string, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (request.method !== "GET" || !request.headers.get("Accept")?.includes("text/html") ||
      !siteRootOf(url.hostname) || SITE_API_PATH.test(path) ||
      SITE_STATIC_PATH.test(path) || SITE_NON_SPA_PATH.test(path) || apiProxyRequestPath(path)) return null;
  try {
    const shell = await env.ASSETS.fetch(new Request(new URL("/", url)));
    if (!shell.ok || !shell.headers.get("Content-Type")?.includes("text/html")) return null;
    const response = noindexShell(shell, 503);
    response.headers.set("Retry-After", "5");
    return response;
  } catch {
    return null;
  }
}

/**
 * 靜態檔：先問資源層（當前版），找不到才回退到 ASSET_ARCHIVE（舊部署的 hash 檔，deploy 時歸檔、30 天到期）。
 *
 * 為什麼要有這一層：頁面按路由懶載入，每次部署 hash 都變，資源層只留當前版。部署前就開著的分頁
 * 點到還沒載入的頁面就拿到 404，路由靜默失敗，使用者看到的是「按鈕沒反應」。hash 檔的內容永遠不變，
 * 把舊的給舊頁面是安全的；index.html 不進歸檔，新開與重新整理永遠是當前版。
 */
app.get("/assets/*", async (c) => {
  const current = await c.env.ASSETS.fetch(c.req.raw);
  // 資源層配了 single-page-application：找不到檔不是 404，是 200 的 index.html。對 /assets/* 來說
  // 那就是「找不到」——一份 HTML 冒充 JS 正是瀏覽器報 dynamically imported module 失敗的原因。
  const missing = current.status === 404 || (current.headers.get("content-type") ?? "").includes("text/html");
  const key = new URL(c.req.url).pathname;
  if (!missing) {
    // Vite emits an eight-character content hash. Mutable names and errors must revalidate.
    if ((current.status === 200 || current.status === 304) && /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/.test(key)) {
      const headers = new Headers(current.headers);
      headers.set("Cache-Control", "public, max-age=31536000, immutable");
      return new Response(current.body, { status: current.status, headers });
    }
    return current;
  }
  const archived = await c.env.ASSET_ARCHIVE.getWithMetadata<{ contentType?: string }>(key, "arrayBuffer");
  // 兩邊都沒有：回真正的 404，別再把 index.html 當 JS 交出去
  if (!archived.value) return new Response("not found", { status: 404 });
  note(c, { event: "asset_archive_hit" });
  return new Response(archived.value, {
    headers: {
      "content-type": archived.metadata?.contentType ?? "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
});

/**
 * 首頁：把第一屏的榜單直接放進 HTML，第一張卡的縮圖也先叫瀏覽器下載。
 *
 * 新訪客冷開首頁原本是一串接一串：HTML → 主程式 → 讀榜（約 0.5 s）→ 圖。榜單在 HTML 裡的話，
 * 主程式一跑起來就有卡可畫，縮圖也跟主程式同時下載（2026-09-26，首頁要激進地快）。
 *
 * 用看的人自己的 cookie 讀，所以登入、開了成人內容的人拿到的也是他的版本；有 cookie 的回應不進任何快取。
 * 首頁預設的榜是最熱（前端 BoardPage 的 SORTS）。只做沒帶任何篩選的首頁、只在正式網域上；
 * 讀榜超過 LANDING_BUDGET_MS（快取沒命中）就照舊回純殼，前端自己讀——HTML 不能因此變慢。
 * 快取命中約 50 ms；沒命中要 0.3–0.5 s（部署後與冷門語區常見，快取 5 分鐘）。預算放寬到 400 ms 時，
 * 沒命中的人反而比原本多等 0.4 s（2026-09-26 部署後實測），所以壓到 150 ms，
 * 而且沒趕上的那次讀取照樣在背景跑完、填進快取，前端緊接著自己讀時就是命中。
 */
const LANDING = /^(?:\/(zh-Hans|en|ja|ko))?\/?$/;
/** 根網址分流打開後的榜單（shared/landing-switch.ts）；關著時這條路不存在 */
const DISCOVER = /^(?:\/(zh-Hans|en|ja|ko))?\/discover\/?$/;

/**
 * 根網址與 /discover 的 HTML 要哪一種（跟前端 lib/root-view.ts 同一套規則，伺服器只看得到 cookie 與參數）。
 * 分流關著時一律是今天的首頁；打開後 `/` 對沒登入、沒帶榜單參數的人是介紹頁（邀請連結也是，PM 12/11：邀請進站看介紹頁、
 * 分享預覽仍是邀請版），/discover 接手今天首頁的榜單與分享預覽。
 */
export function rootHtml(on: boolean, req: { discover: boolean; invite: boolean; filtered: boolean; signedIn: boolean }): "board" | "landing" {
  if (!on || req.discover || req.filtered || req.signedIn) return "board";
  return "landing";
}
const LANDING_FILTERS = ["sort", "tag", "offset", "mode", "q", "period"];
const LANDING_BUDGET_MS = 150;
const LANDING_COUNTS_GRACE_MS = 20;
type LandingBoard = { body: { items: { avatarUrl?: string | null }[] } & Record<string, unknown>; adult: boolean };
type LandingCounts = { counts: Record<string, number>; ratings: Record<string, number>; adult: boolean };

async function landingPage(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, url: URL, locale: string): Promise<Response | null> {
  const zone = landingZone(locale);
  const cookie = c.req.header("Cookie") ?? "";
  const read = async (): Promise<LandingBoard | null> => {
    const res = await app.request(new URL(`/v1/cards?zone=${zone}&sort=day&offset=0&lang=${zone}`, url).toString(), { headers: { Cookie: cookie } }, c.env, c.executionCtx);
    if (!res.ok) return null;
    return { body: (await res.json()) as LandingBoard["body"], adult: res.headers.get("X-Adult-Content") === "1" };
  };
  // 類型列每顆籤後面的張數：前端讀到才補上，籤變寬換行，桌機下面的卡整片被推下去（2026-12-02 首頁跳動）。
  // 只替沒登入的人放：讀的是前端本來就會讀的同一份快取，前端拿到這份就不再讀；登入的人的開關與隱藏類型由前端帶，照舊自己讀。
  const guest = !cookie.includes("__Host-hr-session=");
  const readCounts = async (): Promise<LandingCounts | null> => {
    const res = await app.request(new URL(`/v1/tags/counts?zone=${zone}`, url).toString(), { headers: { Cookie: cookie } }, c.env, c.executionCtx);
    if (!res.ok) return null;
    return { ...((await res.json()) as Omit<LandingCounts, "adult">), adult: res.headers.get("X-Adult-Content") === "1" };
  };
  const reading = read().catch(() => null);
  const countReading = guest ? readCounts().catch(() => null) : Promise.resolve(null);
  c.executionCtx.waitUntil(reading);
  c.executionCtx.waitUntil(countReading);
  const board = await Promise.race([
    reading,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), LANDING_BUDGET_MS)),
  ]);
  if (!board) return null;
  // 張數跟榜單同時開讀，多半已經好了；沒好只再等一下下，HTML 不能為它變慢
  const counts = await Promise.race([countReading, new Promise<null>((resolve) => setTimeout(() => resolve(null), LANDING_COUNTS_GRACE_MS))]);
  const shell = await c.env.ASSETS.fetch(new Request(new URL("/", url).toString()));
  if (!shell.ok) return null;
  // 卡名、簡介是作者寫的字：放進 <script> 之前把 < 與兩個 JS 換行字元跳脫，作者寫了 </script> 也關不掉這一段
  // session：這個請求帶著登入 cookie（只看有沒有，不查資料庫）。這台瀏覽器沒記過登入狀態時（新裝置、清過資料），
  // 前端靠它在身分確認前就把首頁頂端排成登入後的樣子，不先放訪客橫幅再換。
  const payload = JSON.stringify({ query: { zone, lang: zone, sort: "day", offset: 0 }, page: { ...board.body, adult: board.adult }, ...(counts ? { counts } : {}), ...(guest ? {} : { session: true }) })
    .replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  const first = board.body.items.find((item) => item.avatarUrl)?.avatarUrl;
  const thumb = first ? cardThumbUrl(PRIMARY_HOST, first) : null;
  // 縮圖先下載，但不搶主程式：慢網路上一張動圖可能上 MB，跟主程式平分頻寬反而讓整頁更晚能動（Slow 4G 實測）
  const tags = `<script id="board-inline" type="application/json">${payload}</script>${thumb ? preloadImageTag(thumb, "auto") : ""}`;
  const res = new HTMLRewriter().on("head", { element(e) { e.append(tags, { html: true }); } }).transform(shell);
  res.headers.set("Cache-Control", cookie.includes("__Host-hr-session=") ? "private, no-store" : "no-store");
  res.headers.delete("etag");
  res.headers.delete("last-modified");
  return res;
}

/**
 * 部落格頁面：/blog、/blog/:column、/blog/:column/:slug。文章與欄目的 <head> 由 blog-head.ts 算；
 * 找不到或未公開的文章回殼＋noindex＋404（照卡片不在榜的處理），定時發布的文章時間到前一律當不存在。
 */
const BLOG_PAGE = /^(?:\/(zh-Hans|en|ja|ko))?\/blog(?:\/([^/]+))?(?:\/([^/]+))?\/?$/;
async function blogPage(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, url: URL, m: RegExpMatchArray): Promise<Response> {
  // 網址編碼壞掉＝找不到；資料庫讀取出錯不吞掉，照一般錯誤路徑回 5xx（爬蟲不會把暫時的錯當成文章下架）
  const decode = (part: string | undefined): string | undefined | null => {
    if (part === undefined) return undefined;
    try { return decodeURIComponent(part); } catch { return null; }
  };
  const column = decode(m[2]);
  const slug = decode(m[3]);
  // 短網址 /blog/p/<id>：公開文章 302 到正式網址（保留語言前綴）；不是公開的照下面的 404
  if (column === "p" && slug) {
    const target = await publicPostById(c.env.DB, slug, Date.now());
    if (target) {
      const res = c.redirect(`${target.locale === "zh-Hant" ? "" : `/${target.locale}`}/blog/${encodeURIComponent(target.column)}/${encodeURIComponent(target.slug)}`, 302);
      res.headers.set("Cache-Control", `public, max-age=${PAGE_TTL}`);
      return res;
    }
  }
  const shell = await c.env.ASSETS.fetch(new Request(new URL("/", url).toString()));
  if (!shell.ok) return shell;
  const locale = m[1] ?? "zh-Hant";
  note(c, { event: "page_html", refHost: refHostOf(c.req.header("Referer"), url.host), locale, subject: m[3] ?? m[2] ?? "", detail: "blog" });
  // 分組頁 /blog/g/<分組>：分組不是文章，不走 postMeta
  const meta = column === null || slug === null ? null
    : column === "g" && slug ? await blogIndexMeta(c.env.DB, locale, { group: slug }, blogGroupUrl(locale, slug))
    : column && slug ? await postMeta(c.env.DB, column, slug, Date.now(),locale,url.searchParams.get("articleLang") ?? undefined)
    : await blogIndexMeta(c.env.DB, locale, { column }, blogUrl(locale, column));
  if (!meta) {
    const res = new HTMLRewriter().on("head", { element(e) { e.append('<meta name="robots" content="noindex, nofollow">', { html: true }); } }).transform(new Response(shell.body, { status: 404, headers: shell.headers }));
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    res.headers.delete("etag");
    res.headers.delete("last-modified");
    return res;
  }
  const res = renderHead(shell, meta);
  res.headers.set("Cache-Control", `public, max-age=${PAGE_TTL}`);
  return res;
}

/**
 * 活動頁 /campaign/:slug：分享預覽的標題、簡介、圖片（campaign-head.ts）。非公開活動回殼＋noindex＋404。
 * 沒有語言前綴時語言看抓取器的 Accept-Language，所以回應帶 Vary。
 */
const CAMPAIGN_PAGE = /^(?:\/(zh-Hans|en|ja|ko))?\/campaign\/([a-z0-9-]{1,40})\/?$/;
async function campaignPage(c: Context<{ Bindings: Env; Variables: { ev: Pending } }>, url: URL, m: RegExpMatchArray): Promise<Response> {
  const shell = await c.env.ASSETS.fetch(new Request(new URL("/", url).toString()));
  if (!shell.ok) return shell;
  const slug = m[2]!;
  const locale = campaignLocale(m[1], c.req.header("Accept-Language"));
  note(c, { event: "page_html", refHost: refHostOf(c.req.header("Referer"), url.host), locale, subject: slug, detail: "campaign" });
  const campaign = await getPublicCampaign(c.env.DB, slug);
  // 沒有公開的分享活動就找發卡獎勵活動（創作季），跟公開 API 同一個順序。
  const reward = campaign ? null : await getRewardCampaign(c.env.DB, slug);
  if (reward?.status === "active") {
    const res = renderHead(shell, cardRewardMeta(reward, locale, campaignUrl(m[1], slug)));
    res.headers.set("Cache-Control", `public, max-age=${PAGE_TTL}`);
    res.headers.append("Vary", "Accept-Language");
    return res;
  }
  if (!campaign) {
    const res = new HTMLRewriter().on("head", { element(e) { e.append('<meta name="robots" content="noindex, nofollow">', { html: true }); } }).transform(new Response(shell.body, { status: 404, headers: shell.headers }));
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    res.headers.delete("etag");
    res.headers.delete("last-modified");
    return res;
  }
  const res = renderHead(shell, campaignMeta(campaign, locale, campaignUrl(m[1], slug)));
  res.headers.set("Cache-Control", `public, max-age=${PAGE_TTL}`);
  res.headers.append("Vary", "Accept-Language");
  return res;
}

app.get("*", async (c) => {
  const url = new URL(c.req.url);
  // Retired API routes must keep returning 404 with the SPA assets installed.
  if (/^\/v1\/(?:moderation\/workshop-appeals|review\/component-sources|review\/games|components\/sources\/register)(?:\/|$)/.test(url.pathname)) {
    return c.json({ error: "not_found" }, 404, { "Cache-Control": "private, no-store" });
  }
  const campaignMatch = url.pathname.match(CAMPAIGN_PAGE);
  if (campaignMatch) return campaignPage(c, url, campaignMatch);
  const landing = url.pathname.match(LANDING) ?? (LANDING_AT_ROOT ? url.pathname.match(DISCOVER) : null);
  if (landing && siteRootOf(url.hostname) && !isPlayHost(url.host)) {
    const discover = DISCOVER.test(url.pathname);
    // 專屬連結（?ref=）給沒來過的朋友看：換成邀請版預覽，語言照活動頁的規則（沒有前綴時看 Accept-Language，分不出來用簡體）
    const invite = !discover && isInviteLink(url);
    const locale = invite ? campaignLocale(landing[1], c.req.header("Accept-Language")) : landing[1] ?? "zh-Hant";
    const home = new URL(landing[1] ? `/${landing[1]}` : "/", `https://${PRIMARY_HOST}`).toString();
    const filtered = LANDING_FILTERS.some((key) => url.searchParams.has(key));
    // 分流用的榜單參數跟前端同一份（BOARD_QUERY_KEYS）；LANDING_FILTERS 只管要不要塞榜單，照舊
    const boardQuery = BOARD_QUERY_KEYS.some((key) => url.searchParams.has(key));
    const plan = rootHtml(LANDING_AT_ROOT, { discover, invite, filtered: boardQuery, signedIn: (c.req.header("Cookie") ?? "").includes("__Host-hr-session=") });
    // 首頁的 canonical 跟分流之前一樣（/、/en⋯⋯）；/discover 指自己
    const prefix = locale === "zh-Hant" ? "" : `/${locale}`;
    const canonical = new URL(discover ? `${prefix}/discover` : prefix || "/", `https://${PRIMARY_HOST}`).toString();
    if (plan === "landing") {
      // 分流打開後沒登入的訪客：前端畫介紹頁，分享預覽也換成介紹頁那份；不塞榜單
      note(c, { event: "page_html", refHost: refHostOf(c.req.header("Referer"), url.host), detail: "page" });
      // 正文、FAQ 與結構化資料都在 HTML 裡（src/landing-ssr.ts），不跑 JS 的爬蟲也讀得到
      const shell = await c.env.ASSETS.fetch(new Request(new URL("/", url).toString()));
      if (!shell.ok) return shell;
      // 邀請連結：正文是介紹頁（首屏換邀請小標），分享預覽仍是邀請版
      const meta = invite ? inviteMeta(locale as Parameters<typeof inviteMeta>[0], home) : undefined;
      const res = landingRootPage(shell, locale, canonical, { head: await landingHeadOf(c.env.ASSETS, url.origin), invite: invite ? (url.searchParams.get("ref") ?? "").trim().toUpperCase() : null, host: url.hostname, meta });
      res.headers.set("Cache-Control", "no-store");
      // 同一個網址，有沒有登入看到的不同：任何中間快取都要分開存
      res.headers.append("Vary", "Cookie");
      if (invite) res.headers.append("Vary", "Accept-Language");
      return res;
    }
    // 首頁的標題與分享預覽在這裡就寫進 <head>：不跑 JS 的爬蟲與連結預覽只看得到這份（src/head.ts）。
    const baseMeta = invite ? inviteMeta(locale as Parameters<typeof inviteMeta>[0], home) : homeMeta(locale, canonical);
    // 這次開頁帶著登入 cookie：寫在 <html> 上，讀榜超時回純殼時前端也知道先排榜單，不先閃介紹頁（新裝置還沒有本機登入紀錄時）
    const signedIn = (c.req.header("Cookie") ?? "").includes("__Host-hr-session=");
    const meta = signedIn ? { ...baseMeta, htmlData: { session: "1" } } : baseMeta;
    const page = filtered ? null : await landingPage(c, url, locale);
    note(c, { event: "page_html", refHost: refHostOf(c.req.header("Referer"), url.host), detail: page ? "landing" : "page" });
    const vary = (r: Response) => { if (invite) r.headers.append("Vary", "Accept-Language"); return r; };
    if (page) return vary(renderHead(page, meta));
    // 讀榜超時或帶著篩選：回純殼，<head> 一樣要有首頁的標題
    const shell = await c.env.ASSETS.fetch(new Request(new URL("/", url).toString()));
    if (!shell.ok) return shell;
    return vary(renderHead(shell, meta));
  }
  // 介紹頁 /about（2026-12-11 landing-page）：開關關著是預覽（noindex、不進 sitemap、站上沒有入口）；
  // 打開後訪客（含爬蟲）301 到 /，已登入的人照常看、canonical 指 /（src/landing-ssr.ts aboutPlan）
  const about = url.pathname.match(/^(?:\/(zh-Hans|en|ja|ko))?\/about\/?$/);
  if (about && siteRootOf(url.hostname) && !isPlayHost(url.host)) {
    const plan = aboutPlan(LANDING_AT_ROOT, (c.req.header("Cookie") ?? "").includes("__Host-hr-session="));
    const root = about[1] ? `/${about[1]}` : "/";
    if (plan === "redirect") return new Response(null, { status: 301, headers: { Location: `${root}${url.search}`, "Cache-Control": "no-store", Vary: "Cookie" } });
    const shell = await c.env.ASSETS.fetch(new Request(new URL("/", url).toString()));
    if (!shell.ok || plan === "preview") return shell.ok ? noindexShell(shell) : shell;
    const res = renderHead(shell, landingMeta(about[1] ?? "zh-Hant", new URL(root, `https://${PRIMARY_HOST}`).toString()));
    res.headers.set("Cache-Control", "private, no-store");
    res.headers.append("Vary", "Cookie");
    return res;
  }
  const movedComponents = url.pathname.match(OLD_COMPONENTS_PAGE);
  if (movedComponents && siteRootOf(url.hostname) && !isPlayHost(url.host)) {
    return new Response(null, { status: 301, headers: { Location: `${movedComponents[1]}${movedComponents[2]}${url.search}`, "Cache-Control": "public, max-age=3600" } });
  }
  // 組件庫裡「其他源」的源頁與組件頁：內容來自使用者自己加的 GitHub 倉庫，不是站方審過的東西，
  // 不給搜尋引擎收錄、也不進任何共用快取（任務 2026-12-14-game-zone-frontend，ui.md §5）
  if (OTHER_SOURCE_PAGE.test(url.pathname) && siteRootOf(url.hostname) && !isPlayHost(url.host)) {
    const shell = await c.env.ASSETS.fetch(new Request(new URL("/", url).toString()));
    return shell.ok ? noindexShell(shell) : shell;
  }
  const componentsPage = url.pathname.match(COMPONENTS_PAGE);
  if (componentsPage && siteRootOf(url.hostname) && !isPlayHost(url.host)) {
    const shell = await c.env.ASSETS.fetch(new Request(new URL("/", url).toString()));
    if (!shell.ok) return shell;
    const locale = componentsPage[1] ?? "zh-Hant";
    note(c, { event: "page_html", refHost: refHostOf(c.req.header("Referer"), url.host), locale, detail: "page" });
    const id = componentsPage[2];
    // 找不到或限制級（null）：預覽用組件庫自己的字、標準網址指回組件庫，不透露那個組件。
    // 讀目錄失敗或太慢（undefined）：頁面不等，先用組件庫自己的字，而且不留快取
    const component = !id ? null : await Promise.race([
      componentPreview(c.env.DB, id, locale).catch(() => undefined),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), COMPONENT_PREVIEW_MS)),
    ]);
    const page = new URL(url);
    page.pathname = page.pathname.replace(id && component === null ? /\/(?:official|community)\/[^/]+\/?$/ : /\/$/, "");
    const res = renderHead(shell, componentsMeta(locale, canonicalUrl(page), component ?? undefined));
    res.headers.set("Cache-Control", component === undefined ? "no-store" : `public, max-age=${PAGE_TTL}`);
    return res;
  }
  const blog = url.pathname.match(BLOG_PAGE);
  if (blog) return blogPage(c, url, blog);
  const play=url.pathname.match(/^(?:\/(?:zh-Hans|en|ja|ko))?\/play\/([^/]+)\/?$/)
    ??(isPlayHost(url.host)||isDeviceHost(url.hostname)?url.pathname.match(/^\/([1-9]\d{0,11})\/?$/):null);
  if(play){
    const resume = url.searchParams.get('resume');
    // Resume is authorized by the member pointer and Provider's owned-history
    // endpoint in the client. Serve a neutral shell before public metadata
    // checks so a withdrawn card cannot block that independent authorization.
    if (resume && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(resume)) {
      const shell = await c.env.ASSETS.fetch(new Request(new URL('/', url)));
      return shell.ok ? noindexShell(shell) : shell;
    }
    let id:string;try{id=decodeURIComponent(play[1]!);}catch{id='';}
    const entry=id?await cardEntry(c.env,id,DEFAULT_PROVIDER):null;
    if(entry?.blocked){
      if(!await suspendedWork(c.env.DB,entry.row))throw new HttpError(404,'card not found');
      const shell=await c.env.ASSETS.fetch(new Request(new URL('/',url)));
      return shell.ok ? noindexShell(shell) : shell;
    }
    const row = entry?.link.row;
    const access = row ? await checkedCardAccess(c, row, 'metadata',entry?.link.policy) : null;
    const restrictedAdult = !!row && isAdult(row) && !(await viewerAllowsNsfw(c, { card: true }));
    if (access?.managed || restrictedAdult) {
      const shell=await c.env.ASSETS.fetch(new Request(new URL('/',url)));
      // An owned conversation can still load this shell after the work becomes
      // private. Its history authorization is independent of new admissions.
      if (restrictedAdult || !access?.indexable) return noindexShell(shell, 200, restrictedAdult);
      const response=new Response(shell.body,{status:shell.status,headers:shell.headers});
      response.headers.set('Cache-Control','private, no-store');
      response.headers.delete('etag');response.headers.delete('last-modified');
      return response;
    }
  }
  const m = url.pathname.match(PAGE);
  // 不是要注入的頁面就原樣交回資源層——靜態檔給檔案本身，其餘走它的 SPA 回退。
  // 一律回殼的話，/assets/x.js 會拿到一份 HTML，整站直接掛。
  const standalone = m?.[2] === "download" || m?.[2] === "updates" || m?.[2] === "guide";
  if (!m || (standalone ? m[3] !== undefined : !m[3])
    || (m[2] === "guide" && (!siteRootOf(url.hostname) || isPlayHost(url.host)))) {
    // HEAD 也用 GET 取：資源層對 HEAD 回的是沒有內容、標頭不可改的回應，下面改寫 <head> 會丟錯；
    // 框架回應 HEAD 時會自己去掉內容。原請求的其他標頭照帶（靜態檔的 If-None-Match 仍可回 304）。
    const passthrough = await c.env.ASSETS.fetch(c.req.method === "HEAD" ? new Request(c.req.raw, { method: "GET" }) : c.req.raw);
    note(c, { event: "page_html", refHost: refHostOf(c.req.header("Referer"), url.host), detail: "page" });
    const html = (passthrough.headers.get("content-type") ?? "").toLowerCase().includes("text/html");
    const sitePage = !!siteRootOf(url.hostname) && !isPlayHost(url.host)
      && !SITE_API_PATH.test(url.pathname) && !SITE_PLAY_PATH.test(url.pathname) && !SITE_STATIC_PATH.test(url.pathname);
    if (!html || !sitePage) return passthrough;
    // 沒有語言前綴的頁面照活動頁的規則：看抓取器的 Accept-Language 分繁簡，分不出來用簡體（owner 2026-10-17）
    const prefix = url.pathname.match(SITE_ROUTE_LOCALE)?.[1];
    const locale = campaignLocale(prefix, c.req.header("Accept-Language"));
    const barePath = prefix ? url.pathname.slice(prefix.length + 1) : url.pathname;
    const shared = PUBLIC_DIRECTORY_PATH.test(barePath)
      ? renderHead(passthrough, homeMeta(locale, canonicalUrl(new URL(url.pathname.replace(/\/$/, ""), url))))
      : renderDefaultShareHead(passthrough, locale);
    if (!prefix) shared.headers.append("Vary", "Accept-Language");
    return shared;
  }
  // 用 "/" 而不是 "/index.html"：資源層預設會把後者 301 到前者。
  // 不轉發原請求的 headers：If-None-Match 是對 /cards/x 那份內容的驗證器，拿去驗殼會拿到 304，
  // 卡改了名字也永遠回「沒變」。
  const shell = await c.env.ASSETS.fetch(new Request(new URL("/", url).toString()));
  if (!shell.ok) return shell;
  const locale = m[1] ?? "zh-Hant";
  const l = locale.startsWith("zh") ? "zh" : locale;
  const normalized = new URL(url);
  normalized.pathname = normalized.pathname.replace(/\/$/, "");
  const self = canonicalUrl(normalized);

  note(c, {
    event: "page_html",
    refHost: refHostOf(c.req.header("Referer"), url.host),
    locale,
    subject: m[3] ?? "",
    detail: m[2],
  });
  if (m[2] === "guide") {
    const res = renderHead(shell, guideMeta(locale, self));
    res.headers.set("Cache-Control", `public, max-age=${PAGE_TTL}`);
    return res;
  }
  if (m[2] === "download") {
    const res = renderHead(shell, downloadMeta(locale, self));
    res.headers.set("Cache-Control", `public, max-age=${PAGE_TTL}`);
    return res;
  }
  if (m[2] === "updates") {
    const res = renderHead(shell, updatesMeta(locale, self));
    res.headers.set("Cache-Control", `public, max-age=${PAGE_TTL}`);
    return res;
  }
  if (m[2] === "cards") {
    let id: string;
    try { id = decodeURIComponent(m[3]!); } catch { return noindexShell(shell, 404); }
    const entry = await cardEntry(c.env,id,DEFAULT_PROVIDER);
    if(entry.blocked){
      if(!await suspendedWork(c.env.DB,entry.row))throw new HttpError(404,'card not found');
      return noindexShell(shell);
    }
    const link = entry.link;
    const row=link.row;
    const access = row ? await checkedCardAccess(c, row, 'metadata',link.policy) : null;
    const restrictedAdult = !!row && isAdult(row) && !(await viewerAllowsNsfw(c, { card: true }));
    if (access?.managed) {
      if (!access.reachable) return noindexShell(shell, 404, restrictedAdult);
      // Unlisted content uses the unreviewed saved source. Crawlers have no
      // adult credential, so their initial shell contains no card metadata.
      if (!access.indexable) return noindexShell(shell, 200, restrictedAdult);
    }
    if (!row || row.status !== 'approved') {
      const preview = row && isAdult(row) ? null : await linkPreview(c.env,id,link,l);
      if (!preview && !row) return noindexShell(shell, 404);
      return noindexShell(shell, 200, restrictedAdult);
    }
    const tags = JSON.parse(row.tags) as string[];
    const alternate = alternateCoverSelected(row,tags);
    const approvedKey = access?.indexable ? approvedAlternateCover(row,tags) : null;
    const shareAlternate = approvedKey && await hasAlternateCoverShare(c.env,approvedKey)
      ? new URL(`/v1/cards/${row.id}/alternate-cover?revision=${approvedKey}&variant=share&locale=${locale}`,self).href
      : null;
    // 成人卡的標題、簡介與真實封面維持年齡門。審查過的替代圖可單獨用於連結預覽。
    if (isAdult(row)) {
      const card = toCard(row, l);
      // 開了成人內容的人（本站登入 cookie 認得出來）：跟一般卡一樣，卡片圖一進 HTML 就開始下載。
      // 只加這一行，不放標題與分享資訊；這份因人而異，任何快取都不能留。
      const preload = cardArtPreloads(card);
      const canPreload = preload && !restrictedAdult;
      if (canPreload || shareAlternate || restrictedAdult) {
        const rewriter = new HTMLRewriter();
        if (restrictedAdult) robotsNoindex(rewriter, true);
        if (canPreload) rewriter.on("head", { element(e) { e.append(preload, { html: true }); } });
        if (shareAlternate) rewriter
          .on('meta[property="og:image"]', { element(e) { e.setAttribute('content',shareAlternate); } })
          .on('meta[name="twitter:image"]', { element(e) { e.setAttribute('content',shareAlternate); } });
        const res = rewriter.transform(shell);
        if (restrictedAdult) setNoindexHeader(res, true);
        res.headers.set("Cache-Control", "private, no-store");
        res.headers.set("Vary", "Cookie");
        res.headers.delete("etag");
        res.headers.delete("last-modified");
        return res;
      }
      return new Response(shell.body, { status: 200, headers: shell.headers });
    }
    const card = toCard(row, l);
    // Canonical uses the community-wide ID: provider-local IDs can collide.
    const canonical = canonicalUrl(new URL(normalized.pathname.replace(/[^/]+$/, encodeURIComponent(row.id)), url));
    // 分享預覽圖：作者畫的分享圖 → 橫式背景 → 直式背景。直式背景會被抓取器從中間裁成 1.91:1、切掉畫在圖上的標題，
    // 所以排最後。只有分享圖註明尺寸（作者照 1200×630 畫的）；兩張背景的尺寸不知道，就不寫。
    const res = renderHead(shell, {
      lang: locale, title: `${card.name} · ${siteName(locale)}`, description: card.summary, url: canonical, type: "profile",
      image: alternate ? shareAlternate ?? siteOgImage("default",locale)
        : card.coverSensitive ? siteOgImage("default",locale) : card.shareImageUrl || card.landscapeUrl || card.avatarUrl,
      ...(alternate || card.coverSensitive || card.shareImageUrl ? { imageSize: { width: 1200, height: 630 } } : {}),
      preload: cardArtPreloads(card),
    });
    res.headers.set("Cache-Control", access?.managed ? "private, no-store" : "no-store");
    return res;
  }
  return retryAggregateRevision(c, async minimumRevision => {
    const [memberId, moderation] = await Promise.all([memberByHandle(c.env.DB, m[3]!), aggregateModeration(c, minimumRevision)]);
    const proofStarted = performance.now();
    const proof = await proveCachedPublicAggregates(c.env, c.executionCtx, c.req.url, undefined, moderation.revision);
    note(c, { proofRemainingMs: Math.max(0, proof.expiresAt - Date.now()) });
    if (proof.scheduled) note(c,{detail:'aggregate_proof_scheduled'});
    const proofTiming = `aggregate-proof;desc="${proof.scheduled ? "scheduled" : proof.hit ? "hit" : "miss"}";dur=${(performance.now() - proofStarted).toFixed(1)}`;
    const author = memberId ? await getAuthor(c.env.DB, memberId, false, DEFAULT_PROVIDER, proof.excludedCardIds) : null;
    if (proof.scheduled || proof.excludedCardIds.length) await confirmAggregateRevision(c.env.DB,moderation.revision);
    const remaining = proof.expiresAt - Date.now();
    if (remaining <= 0) throw new AggregateProofExpired(true, moderation.revision);
    if (!author) return new Response(shell.body, { status: 404, headers: shell.headers });
    const res = renderHead(shell, {
      lang: locale, title: `${author.author_name} · ${siteName(locale)}`, description: authorLine(locale, author.card_count, author.talk_total ?? 0), image: author.author_avatar || null, url: self, type: "profile",
    });
    // An HTTP cache must not extend the visibility proof's lifetime.
    res.headers.set("Cache-Control", `public, max-age=${Math.min(AGGREGATE_RESPONSE_TTL_SECONDS, Math.floor(remaining / 1000))}, must-revalidate`);
    res.headers.set("Server-Timing", `${moderation.timing}, ${proofTiming}`);
    return res;
  });
});

function refreshPublicCatalogProof(env:Env, trigger:'cron'|'visibility_change') {
  const run=()=>refreshScheduledAggregateProof(env.DB,aggregateProofPeriod(env),trigger,
    (revision,deadline)=>proveScheduledPublicCatalog(env,revision,deadline));
  return run()
    .catch(error=>error instanceof AggregateProofRevisionChanged ? run() : Promise.reject(error))
    .catch(()=>{console.warn('Scheduled public aggregate proof unavailable');});
}

async function serve(input: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { request, peer, verified } = await edgeRequest(input, env);
  const metricsFlushMs = parseMetricsFlushMs(env.METRICS_FLUSH_MS);
  const scopedEnv = env.DB && metricsFlushMs > 0
    ? { ...env, DB: bindMetricsDb(env.DB, env.DB, ctx, metricsFlushMs, { collector: collectorFor(env) }) }
    : env;
  const controls = { publicProjection: false, cardQualityUi: false, indexedCatalog: false };
  const maintenance = await maintenanceResponse(request, scopedEnv, ctx, controls, env.DB);
  if (maintenance) return maintenance;
  const path = new URL(request.url).pathname;
  // Transport is independent of the community schema, HTML transforms and cookies.
  if (apiProxyRequestPath(path)) {
    if (peer) ctx.waitUntil(bumpOp(scopedEnv.DB, "edge_identity", "proxy", verified ? "verified" : "fallback"));
    const response = await proxyApi(request, scopedEnv);
    ctx.waitUntil(bumpApiProxy(scopedEnv.DB, request, response.status, scopedEnv.API_PROXY_METRIC_KEY));
    return response;
  }
  // The maintenance controller reads through its own primary session.
  // A generic request session has no withSession API and must not replace its binding.
  if (path === "/internal/community/draft-transfer-gate" || path === CARD_REWARD_PUBLICATION_PATH || path === PROVIDER_ENVELOPE_PATH) {
    return app.fetch(request, scopedEnv, ctx);
  }
  const d1 = withD1Session(request, {
    ...env,
    proofShadowDb: env.DB,
    siteSessionRead: {},
    ...(controls.publicProjection ? { PUBLIC_CANDIDATE_PROJECTION_ACTIVE: true } : {}),
    ...(controls.cardQualityUi ? { CARD_QUALITY_UI_ACTIVE: true } : {}),
    INDEXED_CATALOG_ACTIVE: controls.indexedCatalog,
  });
  const requestEnv = d1.env.DB && metricsFlushMs > 0
    ? { ...d1.env, DB: bindMetricsDb(d1.env.DB, env.DB, ctx, metricsFlushMs, { collector: collectorFor(env) }) }
    : d1.env;
  const response = d1.finish(await app.fetch(request, requestEnv, ctx));
  if (response.ok && aggregateProofPeriod(env) && isPublicCatalogMutation(request)) {
    ctx.waitUntil(refreshPublicCatalogProof(env,'visibility_change'));
  }
  return response;
}

export default {
  fetch(input: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(input.url);
    if (!isDeviceHost(url.hostname)) {
      if (url.pathname !== FORGET_PATH) return serve(input, env, ctx);
      return forgetPair(input, request => serve(request, env, ctx)).then(done => done ?? new Response("not found", { status: 404 }));
    }
    return serveDeviceHost(input, request => serve(request, env, ctx),
      answer => { if (env.DB) ctx.waitUntil(bumpOp(env.DB, "device_host", "request", answer)); });
  },
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    const metricsFlushMs = parseMetricsFlushMs(env.METRICS_FLUSH_MS);
    const cronEnv = env.DB && metricsFlushMs > 0
      ? { ...env, DB: bindMetricsDb(env.DB, env.DB, ctx, metricsFlushMs, { deferToExplicitFlush: true, collector: collectorFor(env) }) }
      : env;
    const tasks: Promise<unknown>[] = [];
    const run = (p: Promise<unknown>) => { tasks.push(p); };
    const finish = () => {
      if (!tasks.length) return;
      ctx.waitUntil(
        Promise.allSettled(tasks)
          .then(() => (metricsFlushMs > 0 && env.DB ? flushMetricsWithRetry(cronEnv.DB) : undefined))
          .catch(() => {}),
      );
    };
    if (event.cron === WORK_RECONCILE_CRON) {
      // Keep this invocation alive through the last projection and the metrics flush.
      if (!await runWorkReconciliation(cronEnv)) return;
      if (metricsFlushMs > 0 && env.DB) await flushMetricsWithRetry(cronEnv.DB);
      return;
    }
    try { if ((await readMaintenance(cronEnv.DB)).enabled) return; }
    catch { console.warn("Maintenance status unavailable; scheduled work held"); return; }
    // 品牌遷移的批次換發：開關在 community_settings，預設關（credential-move.ts）。自己一支排程，
    // D1 每次執行 1000 次查詢的額度不跟每分鐘那支的其他工作分；排程字串的限制見 CREDENTIAL_MOVE_CRON。
    if(event.cron===CREDENTIAL_MOVE_CRON){
      run(runCredentialMove(cronEnv,event.scheduledTime).catch(()=>{console.warn('Credential audience batch unavailable');}));
      finish();
      return;
    }
    if(event.cron===RANK_CRON){
      const settled=rankMaintenance(cronEnv,event.scheduledTime).catch(async()=>{await bumpOp(cronEnv.DB,'rank_settlement','run','error');});
      run(settled);
      // Daily cleanup of expired site notifications (moved off Discord pending polling).
      run(purgeExpiredCommunityNotifications(cronEnv, event.scheduledTime).catch(() => { console.warn("Expired notification cleanup unavailable"); }));
      // 介紹頁卡牆的每日名單：等榜單結算跑完再建各語區（結算失敗也照建，月榜熱度不靠結算）；在那之前讀取沿用昨天那份
      run(settled.then(() => Promise.all(ZONES.map((zone) => refreshLandingList(cronEnv, zone, event.scheduledTime).catch(() => { console.warn("Landing showcase list unavailable"); })))));
      finish();
      return;
    }
    if(event.cron===RANK_RETRY_CRON){
      run(deliverCardReportAlerts(cronEnv.DB,cronEnv.CARD_REPORT_DISCORD_WEBHOOK,event.scheduledTime,fetch,cronEnv.COMMUNITY_SITE_URL).catch(() => console.warn("Card report reminder delivery unavailable")));
      run(deliverNewRoomReportAlerts(cronEnv.DB, cronEnv.CARD_REPORT_DISCORD_WEBHOOK, event.scheduledTime, fetch, cronEnv.COMMUNITY_SITE_URL).catch(() => console.warn("New room report alert delivery unavailable")));
      run(evaluateRoomAnomalyAlerts(cronEnv.DB, event.scheduledTime).catch(() => console.warn("Room anomaly alert evaluation unavailable")));
      run(markCardReportsOverdue(cronEnv.DB,event.scheduledTime).catch(() => console.warn("Card report SLA sweep unavailable")));
      run(refreshPublicCatalogProof(env,'cron'));
      if (cronEnv.PUBLIC_CATALOG_SYNC_ENABLED === "true") run(maintainCatalogCounts(cronEnv,event.scheduledTime).catch(() => console.warn('Public catalog counts sync unavailable')));
      run(backfillCardQualityLengths(cronEnv, event.scheduledTime).catch(() => { console.warn('Card quality length backfill unavailable'); }));
      run(badgeStatsBackfill(cronEnv,event.scheduledTime).catch(async()=>{console.warn('Badge qualification backfill unavailable');await bumpOp(cronEnv.DB,'badge_stats','backfill','error');}));
      const minute=Math.floor(event.scheduledTime/60000);
      if (minute%10===7 && cronEnv.HOSTING_SERVICE_KEY) {
        run(syncCardQualityPlay(cronEnv).catch(() => { console.warn('Card quality snapshot unavailable'); }));
      }
      const refreshedGameVoters = refreshGameVoterStatuses(cronEnv, event.scheduledTime);
      if (minute % 10 === 7) {
        const started = Date.now();
        run(refreshedGameVoters.then(() => refreshGameTagFilters(cronEnv.DB, event.scheduledTime)).then(count => {
          emit(cronEnv, ctx, { event: "game_tag_projection", outcome: "ok", resultCount: count, durationMs: Date.now()-started });
        }).catch(() => {
          emit(cronEnv, ctx, { event: "game_tag_projection", outcome: "error", durationMs: Date.now()-started });
        }));
        run(cronEnv.DB.prepare(`DELETE FROM game_source_previews WHERE hour<?`).bind(Math.floor(started / 3_600_000)-1).run());
      } else run(refreshedGameVoters.catch(() => { emit(cronEnv, ctx, { event: "game_tag_projection", outcome: "status_unavailable" }); }));
      run(refreshAchievementBoards(cronEnv,event.scheduledTime).catch(()=>{console.warn('Achievement board refresh unavailable');}));
      const phase=minute%3;
      const work=phase===0?rankMaintenance(cronEnv,event.scheduledTime):phase===1?rankPaymentMaintenance(cronEnv,event.scheduledTime):badgeStatsMaintenance(cronEnv,event.scheduledTime);
      run(work.catch(async()=>{console.warn('Rank and badge maintenance unavailable');await bumpOp(cronEnv.DB,'rank_settlement','run','error');}));
      // 徽章積分重試：跟付榜單獎金同一拍，各自接錯
      if(phase===1)run(badgeRewardMaintenance(cronEnv,event.scheduledTime).catch(async()=>{console.warn('Badge reward retry unavailable');await bumpOp(cronEnv.DB,'badge_reward','payout','error');}));
      // 工坊同步每分鐘拉一批（作者開關、發布、隱藏要盡快出現在卡片頁）；跟排行各自 waitUntil、各自接錯，互不阻擋。
      // 只在這裡拉，每小時那輪不再拉，同一分鐘不會有兩輪重疊。
      run(drainProviderWorkshopOutbox(cronEnv,DEFAULT_PROVIDER,WORKSHOP_OUTBOX_MINUTE_BATCH).then((r)=>(r.applied>0?dispatchPush(cronEnv):0)).catch(()=>{console.warn('Workshop outbox sync unavailable');}));
      // 背景封存佇列每分鐘掃到期任務（補跑 waitUntil 未完成或暫時性失敗的封存）
      run(queueEntryReviews(cronEnv,event.scheduledTime).catch(()=>{console.warn('Card event review queue unavailable');})
        .then(()=>drainSealJobs(cronEnv,event.scheduledTime)).catch(()=>{console.warn('Hosting seal queue drain unavailable');}));
      run(releaseEventCards(cronEnv,event.scheduledTime).catch(()=>console.warn('Card event release unavailable')));
      run(retireCancelledEntries(cronEnv,event.scheduledTime).catch(async()=>{console.warn('Cancelled card event sweep unavailable');await bumpOp(cronEnv.DB,'card_event','retire','error');}));
      finish();
      return;
    }
    if (event.cron === '*/5 * * * *') {
      run(reconcileUnfencedPublications(cronEnv,event.scheduledTime));
      // Accepted operations must settle even while new proposals are disabled.
      run(reconcileModerationProposals(cronEnv, event.scheduledTime).catch(() => console.warn("Moderation proposal reconciliation unavailable")));
      run(reconcileReviewerCardDeletions(cronEnv, event.scheduledTime).catch(() => console.warn('Reviewer card deletion reconciliation unavailable')));
      run(refreshRewardBacklog(cronEnv.DB).catch(() => console.warn('Reward backlog sample unavailable')));
      run(cardRewardMaintenance(cronEnv).catch(() => { console.warn('Card reward recovery unavailable'); }));
      // 定案後審核快照的保留期到了就刪（7 天；與 AI 不一致未仲裁最長 14 天）
      run(purgeRetainedSnapshots(cronEnv.DB, event.scheduledTime)
        .then((n) => (n ? bumpOp(cronEnv.DB, 'review_retention', 'purge', 'deleted', n) : undefined))
        .catch(async () => { console.warn('Review snapshot retention purge unavailable'); await bumpOp(cronEnv.DB, 'review_retention', 'purge', 'error'); }));
      run(purgeExpiredRoomReportData(cronEnv.DB, event.scheduledTime)
        .catch(async () => { console.warn('Room report retention purge unavailable'); await bumpOp(cronEnv.DB, 'room_reports', 'purge', 'error'); }));
      run(backfillRoomReportShortCodes(cronEnv.DB)
        .catch(() => console.warn('Room report short code backfill unavailable')));
      // 進行中的房間：卡片被撤回就收房、停權的帳號移出、文字規則改了就送
      run(reviewActiveRooms(cronEnv, event.scheduledTime).catch(() => { console.warn('Active room review unavailable'); }));
      run(deliverRoomReportDeadlineAlerts(cronEnv.DB, cronEnv.CARD_REPORT_DISCORD_WEBHOOK, event.scheduledTime, fetch, cronEnv.COMMUNITY_SITE_URL)
        .catch(() => console.warn('Room report deadline alert delivery unavailable')));
      // 聯機房間鎖定卡片版本的過期快照保底清理
      run(sweepExpiredRoomCardVersions(cronEnv, event.scheduledTime).catch(() => { console.warn('Room card version snapshot sweep unavailable'); }));
      // 審卡 V2：更新差異的摘要補漏（送審後當下沒算成的、0146 之前就在排隊的單）。每 5 分鐘 3 張：
      // 掛在每小時那一支時一小時只補 3 張，上線後舊的待審更新單要補好幾個小時（2026-11-23 讀回發現）
      run(diffMaintenance(cronEnv, event.scheduledTime).catch(() => { console.warn('Review diff maintenance unavailable'); }));
      // 卡片頁的 sitemap 名單，每小時 :35 一次。每 200 張卡問一次 Provider；不掛 :17 那支，它的對外請求額度留給卡片同步
      if (new Date(event.scheduledTime).getUTCMinutes() === 35) run(refreshCardSitemap(cronEnv).catch(error => { console.warn("Card sitemap unavailable", scheduledFailureKind(error)); }));
      finish();
      return;
    }
    // 熱度有自己的排程（wrangler.toml）：一次執行的子請求額度全給 Harbor 的批次讀。
    if (event.cron === HEAT_CRON) {
      run(
        syncHeat(cronEnv).then((r) => {
          console.log("heat sync done", r);
          emit(cronEnv, ctx, { event: "heat_sync", resultCount: r.updated, talk_updated: r.talk_updated, status: r.failed, offset: r.scanned, durationMs: r.ms, client: "server", outcome: r.busy ? "busy" : r.failed ? "partial" : "ok" });
          if (r.cycle) {
            emit(cronEnv, ctx, { event: "heat_sync_cycle", resultCount: r.cycle.scanned, status: r.cycle.failed, durationMs: r.cycle.ms, client: "server", outcome: r.cycle.failed ? "partial" : "ok" });
          }
        }).catch(() => {
          console.warn("heat sync unavailable");
          emit(cronEnv, ctx, { event: "heat_sync", client: "server", outcome: "error" });
        }),
      );
      finish();
      return;
    }
    // A stale or unknown trigger must not start another hourly maintenance batch.
    if (event.cron !== '17 * * * *') return;
    run(accountAuthMaintenance(cronEnv).catch(error => { console.warn('Account authorization maintenance unavailable', scheduledFailureKind(error)); }));
    run(communityMaintenance(cronEnv,event.scheduledTime).catch(error => { console.warn("Community maintenance unavailable", scheduledFailureKind(error)); }));
    // Backstop for notifications created outside a request hook (triggers fired by the sync job, reminders).
    // 蘇綺的召回先寫進通知，同一輪就推出去
    run(sukiRecall(cronEnv).catch(error => { console.warn("Suki recall unavailable", scheduledFailureKind(error)); return 0; })
      .then(() => dispatchPush(cronEnv)).catch(error => { console.warn("push dispatch unavailable", scheduledFailureKind(error)); }));
    run(cleanAvatars(cronEnv).catch(error => { console.warn('Avatar cleanup unavailable', scheduledFailureKind(error)); }));
    // 應用獎勵：送出待送的事件、清掉過期的訪客雜湊與裝置關聯
    run(rewardEventMaintenance(cronEnv, Date.now()).catch(error => { console.warn("reward events maintenance unavailable", scheduledFailureKind(error)); }));
    run(trimRewardDevices(cronEnv.DB, Date.now()).catch(error => { console.warn("reward devices cleanup unavailable", scheduledFailureKind(error)); }));
    // 分享活動的截圖：未掛上的過期刪除、保留期到了刪物件
    run(campaignMaintenance(cronEnv, Date.now()).catch(error => { console.warn("campaign maintenance unavailable", scheduledFailureKind(error)); }));
    // 更新說明：登記這個 build 的說明、台北晚上八點後建當天的 Discord 彙整
    run(maintainUpdates(cronEnv, Date.now()).catch(error => { console.warn("updates maintenance unavailable", scheduledFailureKind(error)); }));
    run(
      syncBatch(cronEnv).then((r) => {
        console.log("sync done", r);
        emit(cronEnv, ctx, { event: "sync", resultCount: r.ok, status: r.failed, durationMs: r.ms, client: "server", outcome: r.failed ? "partial" : "ok" });
      }).catch(error => { console.warn('Card sync unavailable', scheduledFailureKind(error)); }),
    );
    finish();
  },
};
