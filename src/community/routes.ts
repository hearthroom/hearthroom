import {updateNoticeVisibility,type UpdateNoticeRef} from './update-visibility';
import {recordCommunityMetric} from '../metrics-buffer';
import {notificationRecipientEligible} from '../card-update';
import {eligibleNotification} from '../test-accounts';
import { changeOfficialAuthor } from '../official-authors';
import { pendingReviewDeliveries, leaseReviewDelivery, checkReviewDelivery, finishReviewDelivery, reviewNotificationEligible } from './review-notifications';
import { publicIdentities } from './public-cache';
import { badgeCollection, setFeaturedBadges, createEventBadge, changeBadgeAward, badgeManagement } from './badges';
import { claimBadgeRewards } from './badge-rewards';
import { claimSelfRefresh, runSelfRefresh } from '../badge-stats';
import { syncAppearance, saveAppearance, appearanceMedia, ownAppearance } from './appearance';
import { passWall, requirePassAccess, previewStatus, readPass, syncPass } from './pass';
import { XMAS_2026, xmas2026Mode } from '../../shared/xmas-2026';
import { PICK_AT, PICK_SHOWCASE_HIDDEN, pickShowcase } from '../xmas-pick';
import { requireYearReportOpen, yearReport } from '../year-report';
import { bumpOp } from '../ops-metrics';
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HttpError, pickLocale, type Env } from "../types";
import { siteName } from "../../shared/site-name";
import { isEnforcementKind } from "../../shared/enforcement-notice";
import { hasSubscription, pushConfigured, pushLine, pushLocale, pushTitle, queuePush, removeSubscription, saveSubscription } from "./push";
import { requireMember, memberByHandle, memberNsfw, viewerDiscoveryAccess } from "../members";
import { hashDeviceToken, notificationDeviceColumns, notificationPreferences, type DeviceRead } from "../reward-device";
import { getCard, isAdult } from "../cards";
import { updateBridge, updateTitle } from "../updates";
import { random, digest, verifyBridge, seal, unseal } from "./crypto";
import {
  enabled,
  site,
  invite,
  beginLink,
  linkReturnOrigin,
  acceptIdentity,
  completeLink,
  unlink,
  communityView,
  setPreferences,
  projection,
  finishProjection,
  ingestXP,
  snowflake,
  NOTIFICATION_RETENTION_MS,
  type XPEvent,
} from "./service";
export const communityRoutes = new Hono<{ Bindings: Env }>();
const app = communityRoutes;
app.onError((error, c) =>
  c.json(
    {
      error:
        error instanceof HttpError ? error.message : "community_unavailable",
    },
    error instanceof HttpError ? error.status : 503,
  ),
);
for (const path of [
  "/v1/me/community*",
  "/internal/community/*",
  "/v1/community/discord/callback",
  "/v1/community/media/*",
])
  app.use(path, async (c, next) => {
    const operation = c.req.path.includes("/official/manage") ? "official_admin"
      : c.req.path.includes("/badges/manage") ? "badge_admin"
      : c.req.path.includes("/badges") ? (c.req.method==="GET"?"badge_read":"badge_write")
      : c.req.path.startsWith("/internal/")
      ? "bridge"
      : c.req.path.startsWith("/v1/community/media/") ? "media"
      : c.req.path.endsWith("/callback")
        ? "oauth"
        : "member";
    let outcome = "success";
    try {
      await next();
      outcome =
        c.res.status < 400
          ? "success"
          : c.res.status < 500
            ? "denied"
            : "error";
    } catch (e) {
      outcome = e instanceof HttpError && e.status < 500 ? "denied" : "error";
      throw e;
    } finally {
      await recordCommunityMetric(c.env.DB, operation, outcome, c.executionCtx);
    }
  });
app.use("/v1/me/community*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Referrer-Policy", "no-referrer");
  await next();
});
// A raw Discord response on an account page must reach the same state-verified
// callback as the advertised redirect URI, rather than becoming an inert SPA query.
for (const prefix of ["", "/en", "/ja", "/ko", "/zh-Hans"])
for (const page of ["/me", "/me/community"])
app.get(prefix + page, async (c, next) => {
  const query = new URL(c.req.url).searchParams;
  if (query.get("iss") !== "discord" || !query.get("state") || !(query.get("code") || query.get("error"))) {
    await next(); return;
  }
  const forwarded = new URLSearchParams();
  for (const key of ["code", "state", "error", "iss"]) {
    const value = query.get(key);
    if (value !== null) forwarded.set(key, value);
  }
  c.header("Cache-Control", "private, no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect("/v1/community/discord/callback?" + forwarded.toString(), 302);
});
app.use(
  "/v1/me/community/*",
  bodyLimit({
    maxSize: 16000,
    onError: (c) => c.json({ error: "community_input" }, 413),
  }),
);
app.use(
  "/internal/community/*",
  bodyLimit({
    maxSize: 200000,
    onError: (c) => c.json({ error: "community_input" }, 413),
  }),
);
app.get("/v1/community/config", (c) =>
  c.json({
    enabled: c.env.COMMUNITY_ENABLED === "true",
    invite: invite(c.env),
    xmas2026: xmas2026Mode(c.env.XMAS2026),
  }),
);
/** 聖誕通行證：XMAS2026 關著時 404；鏡像與徽章見 ./pass.ts。前端 10 分鐘內不重打 sync。 */
app.get("/v1/me/pass", async c => {
  const member = await requirePassAccess(c);
  return c.json(await readPass(c, member.id), 200, { "Cache-Control": "private, no-store" });
});
app.post("/v1/me/pass/sync", async c => {
  const member = await requirePassAccess(c);
  return c.json(await syncPass(c, member.id), 200, { "Cache-Control": "private, no-store" });
});
/** 通行證頁的聖誕之星牆與最近解鎖：只讀、10 分鐘快取，只列公開外觀的人。 */
app.get("/v1/community/pass/wall", async c => {
  await requirePassAccess(c);
  return c.json(await passWall(c), 200, { "Cache-Control": "private, no-store" });
});
/** 2026 年報：只有本人讀得到；XMAS2026 關著 404，年報窗外 404 not_open，都不打 Harbor。見 ../year-report.ts */
app.get("/v1/me/year-report", async c => {
  const member = await requirePassAccess(c);
  return c.json(await yearReport(c, member), 200, { "Cache-Control": "private, no-store" });
});
/** 海報做好或做失敗：只記次數（成功、失敗兩種），不帶任何內容 */
app.post("/v1/me/year-report/poster", async c => {
  await requirePassAccess(c);
  requireYearReportOpen();
  const body = await c.req.json<{ ok?: unknown }>().catch(() => ({ ok: false }));
  await bumpOp(c.env.DB, "campaign", "year_poster", body.ok === true ? "success" : "error");
  return c.json({});
});
/**
 * 首頁的聖誕精選：XMAS2026 關著 404；預覽時只有管理員與內部帳號看得到。收件開始到展示結束之外 404。
 * 所有人共用排名快照，回應依讀者的標籤鎖過濾，限制級一律不上，見 ../xmas-pick.ts。
 */
app.get("/v1/xmas2026/pick", async c => {
  // owner 2026-12-20：首頁聖誕精選先下架（P0），規則與呈現另議；排名與結算照跑，只是不展示。
  if (PICK_SHOWCASE_HIDDEN) throw new HttpError(404, "not_found");
  const mode = xmas2026Mode(c.env.XMAS2026);
  if (mode !== "on") await requirePassAccess(c);
  const now = Date.now();
  if (now < PICK_AT.start || now >= PICK_AT.showcaseEnd) throw new HttpError(404, "not_found");
  const revision = await c.env.DB.prepare("SELECT revision FROM moderation_clock WHERE id=1").first<number>("revision") ?? 0;
  const lang = c.req.query("lang") ?? "";
  const { unlockedTags } = await viewerDiscoveryAccess(c, {card:true});
  return c.json(await pickShowcase(c.env, revision, ["en", "ja", "ko"].includes(lang) ? lang : "zh", c.executionCtx, unlockedTags), 200, { "Cache-Control": mode === "on" ? "no-store" : "private, no-store" });
});
app.get("/v1/me/community", async (c) =>
  c.json(await communityView(c.env, (await requireMember(c)).id)),
);
/** 本人打開成就頁（只有成就頁帶 ?refresh=1；我的頁、展示徽章等其他讀取不觸發）：先回已存的數字，同時在背景刷新自己一次（10 分鐘一次）；有刷新就帶 refreshing，前端稍後不帶參數重讀 */
app.get('/v1/me/community/badges',async c=>{
 const member=(await requireMember(c)).id;
 const claim=c.req.query('refresh')==='1'?await claimSelfRefresh(c.env,member).catch(()=>null):null;
 if(claim)c.executionCtx.waitUntil(runSelfRefresh(c.env,member,claim));
 const collection=await badgeCollection(c.env,member);
 return c.json(claim?{...collection,refreshing:true}:collection);
});
app.patch('/v1/me/community/badges/featured',async c=>{
 const member=await requireMember(c);const b=await c.req.json();await setFeaturedBadges(c.env,member.id,b.featured,b.public);return c.json(await badgeCollection(c.env,member.id));
});
/**
 * 領徽章積分：伺服器自己判斷哪些已取得、各值多少，不收前端給的數字。body.keys 指定要領哪幾枚，省略＝全部可領的。
 * 收藏只算一次，寫完領取紀錄就回應，發點在回應之後背景進行（2026-11-20 D1 過載後改成一個請求）。
 */
async function claimRoute(c:Context<{Bindings:Env}>,keys:string[]|null){
 const member=await requireMember(c);
 const collection=await badgeCollection(c.env,member.id);
 const claimable=collection.items.filter(b=>b.state==='earned'&&(b.reward??0)>0&&!b.claim);
 const wanted=keys?collection.items.filter(b=>keys.includes(b.key)):claimable;
 if(keys&&(wanted.length!==keys.length||wanted.some(b=>b.state!=='earned')))throw new HttpError(409,'badge_reward_unavailable');
 if(!wanted.length)return c.json(collection);
 const states=await claimBadgeRewards(c.env,member.id,wanted.map(b=>({key:b.key,amount:b.reward??0})),Date.now(),c.executionCtx);
 for(const b of collection.items)if(states[b.key])b.claim=states[b.key];
 return c.json(collection);
}
app.post('/v1/me/community/badges/claim',async c=>{
 const body=await c.req.json().catch(()=>({})) as {keys?:unknown};
 const keys=body.keys===undefined?null:Array.isArray(body.keys)&&body.keys.length<=100&&body.keys.every(k=>typeof k==='string')?body.keys as string[]:(()=>{throw new HttpError(400,'community_input')})();
 return claimRoute(c,keys);
});
/** 舊前端（還開著的頁面）一枚一個請求：走同一條路 */
app.post('/v1/me/community/badges/:key/claim',async c=>claimRoute(c,[c.req.param('key')]));
app.post('/v1/me/community/official/manage',async c=>c.json(await changeOfficialAuthor(c,await c.req.json().catch(()=>{throw new HttpError(400,'official_input')}))));
app.get('/v1/me/community/badges/manage',async c=>c.json(await badgeManagement(c.env,(await requireMember(c)).id)));
app.post('/v1/me/community/badges/manage/definitions',async c=>{
 const member=await requireMember(c);await createEventBadge(c.env,member.id,await c.req.json());return c.json(await badgeManagement(c.env,member.id));
});
app.post('/v1/me/community/badges/manage/awards',async c=>{
 const member=await requireMember(c);await changeBadgeAward(c.env,member.id,await c.req.json());return c.json(await badgeManagement(c.env,member.id));
});
app.get('/v1/community/members/:handle/badges',async c=>{
 c.header('Cache-Control','no-store');const member=await memberByHandle(c.env.DB,c.req.param('handle'));if(!member)throw new HttpError(404,'community_member_missing');return c.json(await badgeCollection(c.env,member,true));
});
/**
 * 本人戴著的外觀（公開開關關著也照戴）：頂欄自己的頭像用，比整份社群檢視輕。
 * owned 給網頁列出擁有的網站主題（不看 XMAS2026 開關）；xmasPreview＝預覽模式下這個帳號看得到節日預覽（管理員、內部測試帳號、Harbor 預覽名單），
 * 跟 owned 同一次到，免得兩個訊號互相搶先；yearPreview 見下。
 */
app.get("/v1/me/community/appearance", async c => {
  const member = await requireMember(c);
  const view = await ownAppearance(c.env, member.id);
  // 只在預覽模式問 Harbor（正式開放後每次開頁不多一趟）；yearPreview＝在 Harbor 預覽名單上、年報還沒開，首頁放年報入口。
  let xmasPreview = false, yearPreview = false;
  if (xmas2026Mode(c.env.XMAS2026) === 'preview') {
    const s = member.accountClass === 'test' ? { admin: false, listed: false } : await previewStatus(c);
    xmasPreview = member.accountClass === 'test' || s.admin || s.listed;
    yearPreview = s.listed && Date.now() < Date.parse(XMAS_2026.yearReport.start);
  }
  return c.json({ ...view.effective, owned: view.owned, xmasPreview, yearPreview });
});
app.patch("/v1/me/community/appearance", async c => {
  enabled(c.env);
  const member = await requireMember(c);
  await saveAppearance(c.env,member.id,await c.req.json());
  return c.json(await communityView(c.env,member.id));
});
app.get("/v1/community/media/:key", async c => appearanceMedia(c.env,c.req.param('key')));
app.post("/v1/me/community/link", async (c) => {
  const m = await requireMember(c);
  const b = await c.req.json();
  const started = await beginLink(c.env, m.id, b.nonce, new URL(c.req.url).origin);
  return c.json({ url: started.url });
});
app.post("/v1/me/community/complete", async (c) => {
  enabled(c.env);
  const m = await requireMember(c),
    b = await c.req.json();
  if (
    typeof b.receipt !== "string" ||
    typeof b.nonce !== "string" ||
    b.receipt.length > 150 ||
    b.nonce.length > 128
  )
    throw new HttpError(400, "community_input");
  await completeLink(c.env, m.id, b.receipt, b.nonce);
  return c.json(await communityView(c.env, m.id));
});
app.delete("/v1/me/community/link", async (c) => {
  const m = await requireMember(c);
  await unlink(c.env, m.id);
  return c.json(await communityView(c.env, m.id));
});
app.patch("/v1/me/community/preferences", async (c) => {
  const m = await requireMember(c);
  await setPreferences(c.env, m.id, await c.req.json());
  return c.json(await communityView(c.env, m.id));
});
app.post("/v1/me/community/retry", async (c) => {
  const m = await requireMember(c);
  await c.env.DB.prepare(
    "UPDATE community_subjects SET dirty=1,retry_at=0,revision=lower(hex(randomblob(16))),sync_state='pending' WHERE discord_id IN(SELECT discord_id FROM discord_links WHERE member_id=?)",
  )
    .bind(m.id)
    .run();
  return c.json(await communityView(c.env, m.id));
});
app.get('/v1/community/members', async c => {
 c.header('Cache-Control','no-store');
 const handles=c.req.queries('handle')??[];
 if(handles.length>50||handles.some(h=>!h||h.length>80))throw new HttpError(400,'community_input');
 const result=await publicIdentities(c.env,handles,c.executionCtx);
 c.header('X-Cache',result.layer==='origin'?'miss':'hit');c.header('X-Cache-Layer',result.layer);
 return c.json({members:result.members});
});
app.get("/v1/community/members/:handle", async (c) => {
 c.header('Cache-Control','no-store');const handle=c.req.param('handle');
 const result=await publicIdentities(c.env,[handle],c.executionCtx);
 c.header('X-Cache',result.layer==='origin'?'miss':'hit');c.header('X-Cache-Layer',result.layer);
 return c.json(result.members[handle]);
});
// The OAuth access token is used only for identify and immediately revoked/discarded.
export const discordOAuth = {
  async identify(env: Env, code: string) {
    const fields = {
      client_id: env.DISCORD_CLIENT_ID!,
      client_secret: env.DISCORD_CLIENT_SECRET!,
    };
    const tokenResponse = await fetch(
      "https://discord.com/api/v10/oauth2/token",
      {
        method: "POST",
        body: new URLSearchParams({
          ...fields,
          grant_type: "authorization_code",
          code,
          redirect_uri: site(env) + "/v1/community/discord/callback",
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!tokenResponse.ok) throw new HttpError(400, "community_oauth");
    const token = (await tokenResponse.json()) as { access_token: string };
    try {
      const r = await fetch("https://discord.com/api/v10/users/@me", {
        headers: { Authorization: "Bearer " + token.access_token },
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) throw new HttpError(400, "community_oauth");
      const u = (await r.json()) as {
        id: string;
        global_name?: string;
        username: string;
      };
      return { id: u.id, name: u.global_name || u.username };
    } finally {
      try {
        await fetch("https://discord.com/api/v10/oauth2/token/revoke", {
          method: "POST",
          body: new URLSearchParams({
            ...fields,
            token: token.access_token,
            token_type_hint: "access_token",
          }),
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        /* Discard regardless; never persist OAuth tokens. */
      }
    }
  },
};
app.get("/v1/community/discord/callback", async (c) => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  enabled(c.env);
  const state = c.req.query("state") ?? "",
    code = c.req.query("code") ?? "";
  if (
    state.length > 150 ||
    code.length > 2048 ||
    !(await c.env.DB.prepare(
      "SELECT 1 FROM discord_link_attempts WHERE state=? AND receipt IS NULL AND expires>?",
    )
      .bind(await digest(state), Date.now())
      .first())
  )
    return c.redirect(site(c.env) + "/me#discord_error=expired");
  if (!code) return c.redirect(linkReturnOrigin(c.env, state) + "/me#discord_error="
    + (c.req.query("error") === "access_denied" ? "cancelled" : "oauth"));
  try {
    const receipt = await acceptIdentity(
      c.env,
      state,
      await discordOAuth.identify(c.env, code),
    );
    return c.redirect(linkReturnOrigin(c.env, state) + "/me#discord_receipt=" + receipt);
  } catch {
    return c.redirect(linkReturnOrigin(c.env, state) + "/me#discord_error=oauth");
  }
});
/** A shipped-report notice names the update in the reader's language; the text lives with the release, not in the row. */
function withUpdateTitle(kind: string, extra: Record<string, unknown> | null, lang: string) {
  if (kind !== "report_shipped" || typeof extra?.entry !== "string") return extra;
  return { ...extra, title: updateTitle(extra.entry, lang) };
}
/** Interface languages the website offers; anything else is ignored rather than stored. */
const NOTICE_LOCALES = ["zh-Hant", "zh-Hans", "en", "ja", "ko"];
const langOf = (c: { req: { query: (k: string) => string | undefined; header: (k: string) => string | undefined } }) =>
  c.req.query("lang") || c.req.header("Accept-Language")?.split(",")[0] || "zh";
app.get("/v1/me/community/notifications", async (c) => {
  const m = await requireMember(c);
  const lang = langOf(c);
  const adult = await memberNsfw(c.env.DB,m.id);
  const now = Date.now();
  const retentionCutoff = now - NOTIFICATION_RETENTION_MS;
  // Unread account and author compensation notices come first so a busy list never pushes them out of the 50.
  const rows = await c.env.DB.prepare(
    `SELECT n.id,CASE WHEN ${reviewNotificationEligible} THEN n.kind ELSE 'review_reminder_expired' END AS kind,CASE WHEN ${reviewNotificationEligible} THEN n.path ELSE '/review' END AS path,n.created_at,n.read_at,n.extra,
     a.handle AS actor_handle,a.display_name AS actor_name,n.card_id,c.id AS card_num,c.names AS card_names
     FROM community_notifications n LEFT JOIN members a ON a.id=n.actor_id LEFT JOIN cards c ON c.id=n.card_id LEFT JOIN workshops w ON w.id=n.workshop_id LEFT JOIN cards wc ON wc.id=w.card_id
     WHERE ${eligibleNotification()} AND n.member_id=? AND n.created_at>=? AND (? IS NOT 'CN' OR (c.rating IS NOT 'R' AND w.rating IS NOT 'R' AND wc.rating IS NOT 'R')) ORDER BY ((n.kind IN ('enforcement_notice','enforcement_result') OR n.kind='author_compensation') AND n.read_at IS NULL) DESC,n.created_at DESC LIMIT 50`,
  )
    .bind(now,now,m.id,retentionCutoff,adult.countryRegion)
    .all<{ card_id:string|number|null; id: string; kind: string; path: string; created_at: number; read_at: number | null; extra: string | null; actor_handle: string | null; actor_name: string | null; card_num: number | null; card_names: string | null }>();
  const visibility=await updateNoticeVisibility(c.env,rows.results,adult.showNsfw&&!!adult.ageVerifiedAt&&adult.adultConsent);
  // Only public identity leaves here: the actor's handle and display name, the card's number and name.
  const items = rows.results.map(({ extra, actor_handle, actor_name, card_num, card_names, card_id:_cardId, ...n }) => ({
    ...n,
    actor: actor_handle ? { handle: actor_handle, name: actor_name || actor_handle } : null,
    // An expired claim no longer belongs to this reviewer, so its card is not named.
    card: card_num !== null && n.kind !== "review_reminder_expired" && (!visibility.newIds.has(n.id)||visibility.readable.has(n.id)) ? { id: card_num, name: pickLocale(JSON.parse(card_names || "{}"), lang) } : null,
    extra: withUpdateTitle(n.kind, extra ? {...JSON.parse(extra),...(visibility.newIds.has(n.id)&&!visibility.readable.has(n.id)?{note:undefined}:{})} : null, lang),
  }));
  return c.json({ items });
});
type PollRead = DeviceRead & {unread:number; reviewer:number};
const unreadSql=(member:string,cutoff:string,region:string)=>`SELECT COUNT(*) AS unread FROM community_notifications n LEFT JOIN cards c ON c.id=n.card_id LEFT JOIN workshops w ON w.id=n.workshop_id LEFT JOIN cards wc ON wc.id=w.card_id WHERE ${eligibleNotification()} AND n.member_id=${member} AND n.read_at IS NULL AND n.created_at>=${cutoff} AND (${region} IS NOT 'CN' OR (c.rating IS NOT 'R' AND w.rating IS NOT 'R' AND wc.rating IS NOT 'R'))`;

/** The common header poll resolves the role, preferences and unread range
 * together. Keep independent reads for the standalone route and failures. */
export async function readNotificationPoll(env:Env,memberId:string,deviceToken:string|undefined) {
  const deviceHash=await hashDeviceToken(env,deviceToken);
  const row=await env.DB.prepare(`SELECT ${notificationDeviceColumns},
    EXISTS(SELECT role FROM reviewers WHERE member_id=m.id AND revoked_at IS NULL) AS reviewer,
    (${unreadSql("m.id","?3","m.country_region")}) AS unread
    FROM members m WHERE m.id=?1`)
    .bind(memberId,deviceHash,Date.now()-NOTIFICATION_RETENTION_MS).first<PollRead>();
  return row ? {row,deviceHash} : null;
}

export async function notificationSummary(env: Env, memberId: string, locale: string | undefined, deviceToken: string | undefined,
  poll?:Awaited<ReturnType<typeof readNotificationPoll>>) {
  const deviceHash=poll ? poll.deviceHash : await hashDeviceToken(env,deviceToken);
  const preferences=await notificationPreferences(env.DB,memberId,deviceHash,poll?.row);
  const retentionCutoff = Date.now() - NOTIFICATION_RETENTION_MS;
  // Preserve the conditional update for concurrent polls from different devices.
  if (locale && locale !== preferences.locale && NOTICE_LOCALES.includes(locale))
    await env.DB.prepare("UPDATE members SET locale=? WHERE id=? AND (locale IS NULL OR locale<>?)").bind(locale, memberId, locale).run();
  if(poll)return {unread:poll.row.unread};
  const row = await env.DB.prepare(unreadSql("?","?","?"))
    .bind(memberId,retentionCutoff,preferences.countryRegion)
    .first<{ unread: number }>();
  return { unread: row?.unread ?? 0 };
}
app.get("/v1/me/community/notifications/summary", async (c) => {
  const m = await requireMember(c);
  return c.json(await notificationSummary(c.env, m.id, c.req.query("lang"), c.req.header("X-Device-Token")));
});
// Browser push: the public key lets a browser subscribe; the subscription lands on the signed-in member.
app.get("/v1/push/config", (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ enabled: pushConfigured(c.env), publicKey: pushConfigured(c.env) ? c.env.PUSH_VAPID_PUBLIC_KEY : null });
});
app.get("/v1/me/push/subscription", async (c) => {
  const m = await requireMember(c);
  return c.json({ subscribed: await hasSubscription(c.env, m.id, c.req.query("endpoint")) });
});
app.put("/v1/me/push/subscription", async (c) => {
  if (!pushConfigured(c.env)) throw new HttpError(503, "community_unavailable");
  const m = await requireMember(c);
  await saveSubscription(c.env, m.id, (await c.req.json()) as Record<string, unknown>);
  return c.json({ ok: true });
});
app.delete("/v1/me/push/subscription", async (c) => {
  const m = await requireMember(c);
  await removeSubscription(c.env, m.id, ((await c.req.json().catch(() => ({}))) as { endpoint?: unknown }).endpoint);
  return c.json({ ok: true });
});
app.post("/v1/me/community/notifications/read-all", async (c) => {
  const m = await requireMember(c);
  await c.env.DB.prepare("UPDATE community_notifications SET read_at=? WHERE member_id=? AND read_at IS NULL")
    .bind(Date.now(), m.id)
    .run();
  return c.json({ ok: true });
});
app.post("/v1/me/community/notifications/read", async (c) => {
  const m = await requireMember(c),
    b = await c.req.json();
  await c.env.DB.prepare(
    "UPDATE community_notifications SET read_at=? WHERE member_id=? AND id=?",
  )
    .bind(Date.now(), m.id, String(b.id))
    .run();
  return c.json({ ok: true });
});
async function activeCaseLink(env: Env, member: string) {
  const link = await env.DB.prepare(
    "SELECT l.discord_id,l.version FROM discord_links l JOIN community_preferences p ON p.member_id=l.member_id AND p.case_access=1 WHERE l.member_id=? AND l.state='active'",
  )
    .bind(member)
    .first<{ discord_id: string; version: string }>();
  if (!link) throw new HttpError(403, "community_case_link_required");
  return link;
}
app.post("/v1/me/community/cases", async (c) => {
  enabled(c.env);
  const m = await requireMember(c),
    l = await activeCaseLink(c.env, m.id),
    b = await c.req.json();
  if (
    ![
      "list",
      "read",
      "create",
      "supplement",
      "request_close",
      "request_reopen",
    ].includes(b.action) ||
    typeof b.requestId !== "string" ||
    !/^[a-zA-Z0-9-]{20,80}$/.test(b.requestId)
  )
    throw new HttpError(400, "community_input");
  const id = await digest(m.id + ":" + l.version + ":" + b.requestId);
  const existing = await c.env.DB.prepare(
    "SELECT id FROM community_case_jobs WHERE id=? AND member_id=? AND expires>?",
  )
    .bind(id, m.id, Date.now())
    .first();
  if (existing) return c.json({ id });
  if (
    (await c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM community_case_jobs WHERE member_id=? AND expires>?",
    )
      .bind(m.id, Date.now())
      .first<{ n: number }>())!.n >= 20
  )
    throw new HttpError(429, "community_rate_limited");
  const payload: Record<string, unknown> = { action: b.action };
  if (b.action === "list") {
    payload.offset =
      Number.isSafeInteger(b.offset) && b.offset >= 0 && b.offset <= 1000
        ? b.offset
        : 0;
  } else if (b.action === "create") {
    if (
      typeof b.title !== "string" ||
      !b.title.trim() ||
      b.title.length > 80 ||
      typeof b.body !== "string" ||
      !b.body.trim() ||
      b.body.length > 1000 ||
      ![
        "bug",
        "billing",
        "account",
        "card_error",
        "review",
        "card_report",
        "general",
      ].includes(b.category)
    )
      throw new HttpError(400, "community_input");
    Object.assign(payload, {
      title: b.title,
      body: b.body,
      category: b.category,
    });
    if (b.card) {
      const card = await getCard(c.env.DB, String(b.card));
      const access = await memberNsfw(c.env.DB, m.id);
      if (
        !card ||
        card.status !== "approved" ||
        card.public_blocked ||
        (isAdult(card) && !(access.ageVerifiedAt && access.showNsfw))
      )
        throw new HttpError(404, "not_found");
      const canonical = await c.env.DB.prepare(
        "SELECT work_id FROM community_card_owners WHERE card_id=?",
      )
        .bind(card.id)
        .first<{ work_id: string }>();
      payload.body =
        b.body +
        "\n\n" +
        site(c.env) +
        "/cards/" +
        String(card.id) +
        "\nWork: " +
        (canonical?.work_id ?? "") +
        "\nVersion: " +
        (card.approved_version_id ?? "published");
    }
  } else {
    if (
      typeof b.caseId !== "string" ||
      !/^[a-f0-9]{24}$/.test(b.caseId) ||
      (b.action !== "read" && !Number.isSafeInteger(b.version)) ||
      typeof (b.body ?? "") !== "string" ||
      (b.body ?? "").length > 1400
    )
      throw new HttpError(400, "community_input");
    Object.assign(payload, {
      caseId: b.caseId,
      version: b.version ?? 0,
      body: b.body ?? "",
    });
  }
  await c.env.DB.prepare(
    "DELETE FROM community_case_jobs WHERE id=? AND expires<?",
  )
    .bind(id, Date.now())
    .run();
  await c.env.DB.prepare(
    "INSERT OR IGNORE INTO community_case_jobs(id,member_id,discord_id,link_version,payload,expires) VALUES(?,?,?,?,?,?)",
  )
    .bind(
      id,
      m.id,
      l.discord_id,
      l.version,
      await seal(c.env.COMMUNITY_BRIDGE_KEY!, payload),
      Date.now() + 600000,
    )
    .run();
  return c.json({ id });
});
app.get("/v1/me/community/cases/:id", async (c) => {
  const m = await requireMember(c),
    l = await activeCaseLink(c.env, m.id);
  const job = await c.env.DB.prepare(
    "SELECT status,result FROM community_case_jobs WHERE id=? AND member_id=? AND link_version=? AND expires>?",
  )
    .bind(c.req.param("id"), m.id, l.version, Date.now())
    .first<{ status: string; result: string | null }>();
  if (!job) throw new HttpError(404, "not_found");
  return c.json({
    status: job.status,
    result: job.result
      ? await unseal(c.env.COMMUNITY_BRIDGE_KEY!, job.result)
      : null,
  });
});
app.post("/internal/community/:operation", async (c) => {
  c.header("Cache-Control", "no-store");
  const b = await verifyBridge(c.env, c.req.raw),
    op = c.req.param("operation");
  if (b.guild !== c.env.COMMUNITY_GUILD_ID)
    throw new HttpError(403, "community_guild");
  if (['review-pending-v2','review-project-v2','review-check-v2','review-ack-v2'].includes(op)) enabled(c.env);
  if (op === 'review-pending-v2') return c.json(await pendingReviewDeliveries(c.env.DB,Date.now()));
  if (op === 'review-project-v2') return c.json(await leaseReviewDelivery(c.env.DB,String(b.id),String(b.channel),String(b.lang??'zh-Hant'),Date.now()));
  if (op === 'review-check-v2') return c.json({valid:await checkReviewDelivery(c.env.DB,String(b.id),String(b.lease),Number(b.revision),Date.now())});
  if (op === 'review-ack-v2') return c.json(await finishReviewDelivery(c.env.DB,b,Date.now()));
  if (op.startsWith('update-')) {
    enabled(c.env);
    const result = await updateBridge(c.env, op, b, Date.now());
    // 回報者通知寫進了鈴鐺：跟其他通知一樣，回應送出後推給訂閱的瀏覽器
    if (op === 'update-report-ack') queuePush(c);
    return c.json(result);
  }
  if (op === "appearance-sync") {
    enabled(c.env);
    return c.json({accepted:await syncAppearance(c.env,b)});
  }
  if (op === "card") {
    if (typeof b.card !== "string" || !/^[1-9]\d{0,11}$/.test(b.card))
      throw new HttpError(400, "community_input");
    const card = await getCard(c.env.DB, b.card);
    if (!card || card.status !== "approved" || card.public_blocked || isAdult(card))
      throw new HttpError(404, "not_found");
    const names = JSON.parse(card.names),
      summaries = JSON.parse(card.summaries);
    const language = b.lang === "en" ? "en" : "zh";
    return c.json({
      title: String(names[language] || names.zh || siteName(language === "en" ? "en" : "zh-Hant")).slice(0, 100),
      summary: String(summaries[language] || summaries.zh || "").slice(0, 300),
      url: site(c.env) + "/cards/" + b.card,
    });
  }
  if (op === "events") {
    enabled(c.env);
    if (!Array.isArray(b.events) || b.events.length > 50)
      throw new HttpError(400, "community_input");
    const receipts = [];
    for (const event of b.events) {
      try {
        receipts.push({
          id: event.id,
          ...(await ingestXP(c.env, event as XPEvent)),
        });
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        receipts.push({ id: event?.id, error: "rejected" });
      }
    }
    return c.json({ receipts });
  }
  if (op === "pending") {
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM community_case_jobs WHERE expires<?").bind(
        now,
      ),
      c.env.DB.prepare(
        "DELETE FROM discord_link_attempts WHERE expires<?",
      ).bind(now),
    ]);
    const subjects = await c.env.DB.prepare(
      "SELECT discord_id FROM community_subjects WHERE retry_at<? AND (dirty=1 OR synced_at<? OR (EXISTS(SELECT 1 FROM discord_links l WHERE l.discord_id=community_subjects.discord_id AND l.state='active' AND (synced_at<? OR NOT EXISTS(SELECT 1 FROM community_discord_appearance a WHERE a.member_id=l.member_id AND a.link_version=l.version))))) ORDER BY retry_at LIMIT 20",
    )
      .bind(now, now - 86400000, now - 900000)
      .all<{ discord_id: string }>();
    const jobs = await c.env.DB.prepare(
      "SELECT j.id FROM community_case_jobs j JOIN discord_links l ON l.member_id=j.member_id AND l.version=j.link_version AND l.state='active' JOIN community_preferences p ON p.member_id=l.member_id AND p.case_access=1 WHERE j.status='pending' AND j.lease_until<? AND j.expires>? LIMIT 10",
    )
      .bind(now, now)
      .all();
    const notifications = await c.env.DB.prepare(
      // Keep the small opted-in recipient set outside the notification scan.
      // CROSS JOIN fixes that loop order without changing eligibility or limits.
      // Expired notifications are filtered here and purged on the daily schedule.
      `SELECT n.id,n.kind,n.extra,n.card_id FROM community_preferences p JOIN discord_links l ON l.member_id=p.member_id AND l.state='active' CROSS JOIN community_notifications n WHERE n.member_id=p.member_id AND p.discord_dm=1 AND p.notifications=1 AND ${eligibleNotification()} AND n.delivered=0 AND n.retry_at<? AND n.created_at>=? AND ${notificationRecipientEligible()} AND ${reviewNotificationEligible} AND (n.review_submission IS NULL OR n.review_link_version=l.version) ORDER BY n.created_at LIMIT 10`,
    )
      .bind(now,now - NOTIFICATION_RETENTION_MS,now)
      .all<UpdateNoticeRef>();
    const updateVisibility=await updateNoticeVisibility(c.env,notifications.results);
    const withheld=notifications.results.filter(r=>updateVisibility.newIds.has(r.id)&&!updateVisibility.reachable.has(r.id));
    if(withheld.length)await c.env.DB.batch(withheld.map(r=>updateVisibility.unavailable
      ?c.env.DB.prepare('UPDATE community_notifications SET retry_at=? WHERE id=? AND delivered=0').bind(Date.now()+60000,r.id)
      :c.env.DB.prepare('UPDATE community_notifications SET delivered=1 WHERE id=? AND delivered=0').bind(r.id)));

    const review = await c.env.DB.prepare(
      "SELECT revision FROM community_review_signal WHERE delivered=0",
    ).first();
    return c.json({
      subjects: subjects.results.map((r) => r.discord_id),
      jobs: jobs.results,
      notifications: notifications.results.filter(r=>!updateVisibility.newIds.has(r.id)||updateVisibility.reachable.has(r.id)).map(r=>({id:r.id})),
      review,
    });
  }
  if (op === "projection" || op === "ack" || op === "xp-preference") {
    if (!snowflake(b.user)) throw new HttpError(400, "community_input");
    if (op === "ack")
      return c.json({
        accepted: await finishProjection(
          c.env,
          b.user,
          String(b.revision),
          String(b.state),
        ),
      });
    if (op === "xp-preference") {
      if (typeof b.enabled !== "boolean")
        throw new HttpError(400, "community_input");
      await c.env.DB.prepare(
        "INSERT INTO community_subjects(discord_id,xp_enabled) VALUES(?,?) ON CONFLICT(discord_id) DO UPDATE SET xp_enabled=excluded.xp_enabled",
      )
        .bind(b.user, b.enabled ? 1 : 0)
        .run();
    }
    return c.json(await projection(c.env, b.user));
  }
  if (op === "case-lease") {
    const lease = random(),
      now = Date.now();
    const j = await c.env.DB.prepare(
      `UPDATE community_case_jobs SET lease=?,lease_until=? WHERE id=? AND status='pending' AND lease_until<? AND expires>? AND EXISTS(SELECT 1 FROM discord_links l JOIN community_preferences p ON p.member_id=l.member_id AND p.case_access=1 WHERE l.member_id=community_case_jobs.member_id AND l.version=community_case_jobs.link_version AND l.state='active') RETURNING id,discord_id,link_version,payload`,
    )
      .bind(lease, now + 15000, String(b.id), now, now)
      .first<{
        id: string;
        discord_id: string;
        link_version: string;
        payload: string;
      }>();
    if (!j) throw new HttpError(409, "community_stale");
    return c.json({
      id: j.id,
      user: j.discord_id,
      version: j.link_version,
      lease,
      expires: now + 15000,
      payload: await unseal(c.env.COMMUNITY_BRIDGE_KEY!, j.payload),
    });
  }
  if (op === "case-check" || op === "case-result") {
    const j = await c.env.DB.prepare(
      `SELECT j.id FROM community_case_jobs j JOIN discord_links l ON l.member_id=j.member_id AND l.version=j.link_version AND l.state='active' JOIN community_preferences p ON p.member_id=l.member_id AND p.case_access=1 WHERE j.id=? AND j.lease=? AND j.lease_until>? AND j.expires>?`,
    )
      .bind(String(b.id), String(b.lease), Date.now(), Date.now())
      .first();
    if (!j) throw new HttpError(409, "community_stale");
    if (op === "case-result")
      await c.env.DB.prepare(
        "UPDATE community_case_jobs SET result=?,status='done' WHERE id=? AND lease=?",
      )
        .bind(
          await seal(c.env.COMMUNITY_BRIDGE_KEY!, b.result),
          String(b.id),
          String(b.lease),
        )
        .run();
    return c.json({ ok: true });
  }
  if (op === "notification") {
    const now = Date.now();
    const n = await c.env.DB.prepare(
      `SELECT n.id,n.card_id,n.kind,n.path,n.extra,a.display_name AS actor_name,a.handle AS actor_handle,CASE WHEN c.rating='R' AND n.kind NOT IN ('review_result','review_reminder') THEN NULL ELSE c.names END AS card_names,l.discord_id,m.locale FROM community_notifications n JOIN members m ON m.id=n.member_id LEFT JOIN members a ON a.id=n.actor_id LEFT JOIN cards c ON c.id=n.card_id JOIN discord_links l ON l.member_id=n.member_id AND l.state='active' JOIN community_preferences p ON p.member_id=n.member_id AND p.discord_dm=1 AND p.notifications=1 WHERE ${eligibleNotification()} AND n.id=? AND n.delivered=0 AND n.created_at>=? AND ${notificationRecipientEligible()} AND ${reviewNotificationEligible} AND (n.review_submission IS NULL OR n.review_link_version=l.version)`,
    )
      .bind(String(b.id),now - NOTIFICATION_RETENTION_MS,now)
      .first<Parameters<typeof pushLine>[0] & UpdateNoticeRef & { path: string; discord_id: string; locale: string | null }>();
    if (!n) throw new HttpError(404, "not_found");
    const visibility=await updateNoticeVisibility(c.env,[n]);
    if(visibility.newIds.has(n.id)){
      if(visibility.unavailable)throw new HttpError(503,'visibility_sync_pending');
      if(!visibility.reachable.has(n.id))throw new HttpError(404,'not_found');
      if(!visibility.readable.has(n.id))n.card_names=null;
    }
    if (b.delivered === true)
      await c.env.DB.prepare(
        "UPDATE community_notifications SET delivered=1 WHERE id=?",
      )
        .bind(String(b.id))
        .run();
    else
      await c.env.DB.prepare(
        "UPDATE community_notifications SET retry_at=? WHERE id=?",
      )
        .bind(Date.now() + 300000, String(b.id))
        .run();
    // The DM carries the same sentence as the browser push. Without a recorded language it
    // stays bilingual, as the bot's DMs always were. Adult card titles reach Discord only for
    // the card's author (review result) and its claiming reviewer, who are adults by policy;
    // followers and commenters are not guaranteed to be.
    // A Arkolink account notice names its sender first; its link is off-site, so the bot falls back to the notification list.
    const line = (l: ReturnType<typeof pushLocale>) => (isEnforcementKind(n.kind) ? pushTitle(n, l) + "\n" + pushLine(n, l) : pushLine(n, l));
    const text = n.locale ? line(pushLocale(n.locale)) : line("zh-Hant") + " / " + line("en");
    return c.json({ kind: n.kind, path: n.path, discord_id: n.discord_id, locale: n.locale, text });
  }
  if (op === "review-ack") {
    await c.env.DB.prepare(
      "UPDATE community_review_signal SET delivered=1 WHERE revision=?",
    )
      .bind(String(b.revision))
      .run();
    return c.json({ ok: true });
  }
  throw new HttpError(404, "not_found");
});
