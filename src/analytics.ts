import { CHAT_BODY_MISSING, type chatBodyObservation } from "../shared/chat-body-observation";
import { isSelfHost } from "./site";
import type { Env } from "./types";
import type { AggregateProofOutcome } from "./work-read-failures";
import { LANDING_CTA, LANDING_SIGNALS } from "../shared/landing-events";
import { BOARD_CONTROL_CLICK, BOARD_TAB_CLICK } from "../shared/board-events";

/**
 * 埋点。
 *
 * 分工：**Cloudflare Web Analytics 管「有多少人来」**（页面浏览、访客、来源、Core Web Vitals），
 * 这里只管**「他们做了什么」**。两边不重复建设，也就不用为对方的口径打补丁。
 *
 * 为什么不在这里数页面浏览：前端是 SPA，站内跳转由 vue-router 接管，连一次 HTTP 请求都不产生；
 * 而 wrangler.toml 的 run_worker_first 只列了卡片页与作者页，首页和搜索页的文件请求根本不进 Worker。
 * 真正的行为信号是 API 调用本身——看榜单就会打 /v1/cards，看卡片就会打 /v1/cards/:id。
 *
 * 一个请求只发一个数据点：中间件先建一份空的，handler 往里填它才知道的东西（结果数、排序键、
 * 卡片 id），中间件在 next() 之后补上路由、状态、耗时、快取命中，然后发出去。这样既不会重复
 * 计数，也拿得到只有 handler 手上才有的语义。
 *
 * 失败一律吞掉：埋点是可选的可观测性，绝不能让业务请求跟着 500。绑定没配（分叉的人多半不会配）
 * 就静默跳过。
 */

/** 一个数据点。欄位顺序就是 blob 的顺序，改动要同步 README 的报表章节与既有查询。 */
export interface EventFields {
  /** 事件名。也是 AE 的采样键：采样按 index 值分桶，所以低频事件不会被高频的淹掉。 */
  event: string;
  /** 从哪个页面来的。SPA 的同源 fetch 带的 Referer 是当前页自己，问不出来源，所以前端显式送 X-From。 */
  from?: string;
  /** 路由模板（Hono 的 routePath），不是真实 URL——搜寻词在 query 里。 */
  route?: string;
  locale?: string;
  /** 搜寻页那个「目前语言／全部语言」开关。语区本身是介面语言推导出来的，不是独立维度。 */
  zoneScope?: string;
  country?: string;
  /** 外部来源的网域，只有 HTML 首次载入才有值——分享链接的归因就靠它。 */
  refHost?: string;
  sortKey?: string;
  tag?: string;
  /** 搜寻原词，已过形态过滤。 */
  term?: string;
  /** 这个事件是关于哪张卡／哪位作者的。 */
  subject?: string;
  outcome?: string;
  cache?: string;
  /** 事件专属的小分类（分享走了哪条路、错误类型）。合法值在 README 穷举。 */
  detail?: string;
  /** server / beacon / bot */
  client?: string;
  /** Registered promotional campaign only; appended to preserve blob1..15. */
  campaign?: string;
  durationMs?: number;
  resultCount?: number;
  offset?: number;
  status?: number;
  /** Changed talk-count rows in the heat_sync batch; appended as double5. */
  talk_updated?: number;
  chatBody?: NonNullable<ReturnType<typeof chatBodyObservation>>;
  aggregateProofOutcome?: AggregateProofOutcome;
  /** Milliseconds remaining on the aggregate proof when acquired; emitted as double9. */
  proofRemainingMs?: number;
  tagCountsTiming?: {
    proof: "scheduled" | "shared" | "cached" | "cold";
    accessRevisionMs: number;
    proofMs: number;
    cacheMs: number;
  };
}

/** blob 的顺序。查询时 blob1..blob16 就照这个数。 */
const BLOBS: (keyof EventFields)[] = [
  "event", "from", "route", "locale", "zoneScope", "country", "refHost",
  "sortKey", "tag", "term", "subject", "outcome", "cache", "detail", "client",
  "campaign",
];
const DOUBLES: (keyof EventFields)[] = ["durationMs", "resultCount", "offset", "status", "talk_updated"];

/** 单个 blob 的长度上限。AE 限制是一个数据点所有 blob 合计 5120 字节，逐个截断就不可能超。 */
const MAX_BLOB = 128;

const str = (v: unknown) => (typeof v === "string" ? v.slice(0, MAX_BLOB) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * 发一个数据点。
 *
 * writeDataPoint 会立刻返回、由 runtime 在背景写，不占 CPU 时间预算；再包一层 waitUntil 是因为
 * 官方只说了「不用 await」，没说 invocation 结束后背景任务保证跑完，包一层的代价接近零。
 */
export function emit(env: Env, ctx: { waitUntil(p: Promise<unknown>): void } | undefined, fields: EventFields): void {
  try {
    if (env.ANALYTICS_ENABLED === "false") return;
    const dataset = env.EVENTS;
    if (!dataset) return; // 分叉没配绑定：静默跳过，这不是错误
    const blobs = BLOBS.map(k => str(fields[k]));
    const doubles = DOUBLES.map((k) => num(fields[k]));
    const chatBody = fields.chatBody;
    if (chatBody) {
      // Chat visibility owns blob17–20 on its events.
      blobs.push(String(chatBody.hasDisplayRules), String(chatBody.hasCardCss), chatBody.pageMode, String(chatBody.hasThinking));
    } else if (fields.tagCountsTiming) {
      const {proof, accessRevisionMs, proofMs, cacheMs} = fields.tagCountsTiming;
      blobs.push(fields.aggregateProofOutcome ?? "", proof);
      doubles.push(num(accessRevisionMs), num(proofMs), num(cacheMs));
      if (fields.proofRemainingMs !== undefined) doubles.push(num(fields.proofRemainingMs));
    } else {
      if (fields.aggregateProofOutcome) {
        // Public proof outcomes use blob17 on aggregate reads only.
        blobs.push(fields.aggregateProofOutcome);
      }
      if (fields.proofRemainingMs !== undefined) {
        doubles.push(0, 0, 0, num(fields.proofRemainingMs));
      }
    }
    const point = {
      indexes: [str(fields.event)],
      blobs,
      doubles,
    };
    const write = () => dataset.writeDataPoint(point);
    if (ctx) ctx.waitUntil(Promise.resolve().then(write));
    else write();
  } catch {
    // 绑定异常、配额异常都不该拖垮请求
  }
}

/**
 * 搜寻词的形态过滤。
 *
 * 搜寻框里什么都可能被打进去。这里挡掉「一看就不是搜寻词」的那几类——误贴的邮箱、网址、
 * 电话或订单号——剩下的才留原词。频次门槛放在报表侧而不是这里：零结果查询的价值全部在长尾，
 * 只出现过一次的词才是内容缺口，在采集端就按频次砍等于把要找的东西先扔掉。
 */
export function shapeTerm(raw: string | undefined): string {
  const q = (raw ?? "").trim();
  if (!q) return "";
  if (q.includes("@") || q.includes("://")) return "";
  if (/\d{9,}/.test(q)) return "";
  return q.slice(0, 64);
}

/**
 * 只留站外来源的网域。站内跳转的 referer 是自己，对归因没有意义。
 * 搬家前用过的主机也算自己人——不然从旧网域 301 过来的人会被记成「来自旧网域的外部流量」。
 */
export function refHostOf(referer: string | undefined, selfHost: string): string {
  if (!referer) return "";
  try {
    const host = new URL(referer).host;
    return host && host !== selfHost && !isSelfHost(host) ? host : "";
  } catch {
    return "";
  }
}

/**
 * 是不是机器人。抓取器不跑 JS，所以真人行为其实已经被 beacon 那条路天然筛过一遍；
 * 这里只是让服务端事件也能在报表里把爬虫扣掉。关键字比对就够，不值得引一个 UA 解析库。
 */
const BOT = /bot|crawler|spider|crawling|facebookexternalhit|slurp|bingpreview|discordbot|telegrambot|whatsapp|twitterbot|linkedinbot|embedly|quora link preview|preview|scrape|curl|wget|python-requests|headless/i;
export const clientKind = (ua: string | undefined): "bot" | "server" => (ua && BOT.test(ua) ? "bot" : "server");

/** 前端送来的来源标记。白名单挡住随手塞进来的任意字串。 */
const SURFACES = new Set(["board", "search", "card", "author", "mine", "create", "wallet", "checkin", "plan", "play", "game", "components", "review", "updates", "blog", "campaign", "about", "direct", "404"]);
export const surfaceOf = (raw: string | undefined) => (raw && SURFACES.has(raw) ? raw : "direct");

/**
 * beacon 收得下的事件。白名单之外一律丢弃而不是记成 unknown——这是全站唯一不需要登入就能写入的
 * 端点，任何来路不明的值都不该在报表里占一行。
 *
 * 为什么这些非得走 beacon：评论、建立／编辑卡片、钱包都是直接打上游的跨域请求，本站的 Worker
 * 完全看不到；外观与语言切换更是连一次请求都不产生。服务端那条路记不到它们。
 */
export const BEACON_EVENTS = new Set([
  "site_notice", CHAT_BODY_MISSING,
  BOARD_TAB_CLICK, BOARD_CONTROL_CLICK,
  // 转化与分享
  "cta", "share",
  // 帐号
  "login_start", "login_done", "login_fail", "login_recovered", "logout",
  // 评论（互动的核心，全部打上游）
  "comment_tab", "comment_post", "comment_like", "comment_delete",
  // 作者供给侧（建立、编辑、匯入匯出都打上游或纯客户端）
  "card_create", "card_edit", "card_import", "card_export",
  // 钱包与变现
  "wallet_view", "topup_click",
  // 月卡入口（開到 Console 帳單頁）：detail 是從哪按的（wallet 積分頁、newcomer 新手第 7 天）。
  // 畫布積分不夠的那條路不在這裡：它先到 /go/plan，記成 credits_shortfall_click（detail 是 plan）
  "plan_click",
  // 邀請獎勵入口（積分頁）：detail 分辨是去填碼、看自己的碼、複製推薦碼，還是讀不到資料時的普通入口
  "invite_click",
  // 偏好（纯客户端，没有请求）
  "appearance", "locale_switch",
  // 其他
  "page_404", "error",
  // 舊分頁向歸檔要舊版區塊的次數：持續為 0 代表沒人撞到部署，可以評估要不要縮短 30 天
  "asset_archive_hit",
  // 裝到主畫面：站台提示卡按了安裝／以後再說，以及卡片頁的「加到主畫面」（subject 是 roleId）
  "pwa_install_click", "pwa_install_later", "pwa_card_install_click",
  // 「讓 AI Agent 幫你寫卡」：按鈕複製設定指令（subject 是按鈕所在的頁：guide／mine）。
  // 對照資源層 /agent-setup.md 的請求數，看得出複製之後有多少真的交給了 Agent
  "agent_onboard",
  // 更新說明：首頁提示列（detail 是 shown／dismissed／clicked，subject 是說明 id）、更新頁被打開（detail 是從哪來）、
  // 按了「去試試」（detail 是從哪按的）、功能入口的「新」標記被點（subject 是入口鍵）
  "announcement_center", "updates_strip", "updates_page", "update_try", "spotlight_click",
  // 打賞：打開作者的打賞面板、點了某個平台（subject 是平台代號）。不記哪位作者、哪張卡——
  // 要看的是哪些平台真的有人點，作者自己的收入在那個平台上看
  "tip_open", "tip_click",
  // 官方部落格：進文章頁、讀到文末、分享、文內行動按鈕（subject 是文章 slug，不放成員 id）
  "blog_view", "blog_read_end", "blog_share", "blog_cta", "blog_like",
  // 分享活動：進活動頁、送出申請、複製自己的分享連結（subject 是活動 slug，不放成員 id 或內容 id）
  "campaign_view", "campaign_apply", "campaign_share",
  // 遊玩畫布「積分不夠」：卡片顯示一次記一次；兩條路的點擊在落地頁記（detail 是 checkin／plan）。
  // 卡片是畫布畫的，宿主只給字和連結，所以只能這樣數；不帶任何帳號、卡或對話的識別
  "credits_shortfall_shown", "credits_shortfall_click",
  "chat_draft_restored",
  // 遊玩畫布：玩家用返回關掉卡片的全螢幕（detail 是誰給回去的入口 card／platform／none）。不帶卡、對話或帳號
  "stage_left_full",
  // 離頁沒送完的卡片存檔補了三次都沒有結果，丟掉了（detail 是 dropped）。補成、不符、放不下由服務端記（card_save 的 replay_*）
  "card_save_replay",
  // 遊玩畫布：卡片要用麥克風的結果，以及錄音怎麼結束的（shared/card-microphone.ts）。不帶卡、對話或帳號
  "card_mic",
  // 線路（換網域）：慢的時候的提示卡（detail 是 shown／switch／all／dismissed）、線路清單（opened／switched／failed）、
  // 換手過場頁（arrived／issue_failed／complete_failed）。subject 只放線路編號 1–4，不放任何帳號或網址
  "routes_prompt", "routes_dialog", "routes_handoff",
  // 直接開另一個網域時，供應商已有登入狀態而免按登入就進來了（對照 login_done 看靜默登入省掉多少次）
  "login_silent",
  // 卡內分享情境：從帶 ?share= 的連結開卡（detail 是 delivered／invalid／disabled，subject 是 roleId）。
  // 情境碼本身從不送：那是卡片自訂的字，不進 blob
  "share_context",
  // 介紹頁：detail 是哪顆按鈕或哪個動作（shared/landing-events.ts）；subject 是 about 或 root（根網址那份），
  // FAQ 與文章例外，subject 是第幾題／第幾篇（1 起算）
  "landing",
]);

/** beacon 事件的 detail 小分类。同样白名单，避免自由字串进 blob。 */
export const BEACON_DETAILS = new Set([
  "open","personal","news","models","popup","dismiss","follow","select",
  "share_web", "share_clipboard", "share_manual", "share_abort",
  "api_error", "js_error", "unhandled_rejection", "display_rule_timeout",
  "oauth_denied", "oauth_state", "oauth_state_after_session", "oauth_exchange", "oauth_other",
  "comment_root", "comment_reply", "like_on", "like_off",
  // 外观分两类，实际选了哪一个放 subject——不然每加一套主题都要回来改白名单，忘了就静默变空
  "mode", "theme",
  // 卡片檔案格式：匯入匯出的載體，看得出作者手上的卡多半長什麼樣；mmd／fengyue 是那兩個來源的匯入
  "png", "json", "mmd", "fengyue",
  "invite_redeem", "invite_mine", "invite_copy", "invite_fallback",
  // 月卡入口的位置
  "wallet", "newcomer",
  // 設定指令：剪貼簿寫入成功，或拿不到剪貼簿、讀者要自己選取
  "onboard_copied", "onboard_manual",
  // 更新說明：提示列的三種結果，與更新頁、「去試試」的來源
  "shown", "dismissed", "clicked", "strip", "footer", "menu", "discord", "page", "spotlight", "notification", "direct",
  // 積分不夠的兩條路：落到簽到頁（今日任務）或月卡入口
  "checkin", "plan",
  // 作者頁首的組件庫入口（cta；同一組的 Discord 在上面）
  "components",
  // 線路：提示卡、清單與換手過場頁的結果
  "switch", "all", "opened", "switched", "failed", "arrived", "issue_failed", "complete_failed",
  // 卡內分享情境：情境碼送到卡片、格式不對沒送、平台開關關著沒送
  "delivered", "invalid", "disabled",
  // 離頁補送試了幾次都不成
  "dropped",
  // 介紹頁的行動鈕與閱讀訊號（清單在 shared/landing-events.ts）
  ...LANDING_CTA, ...LANDING_SIGNALS,
]);

/**
 * beacon 送来的 subject。roleId 是 UUID、主题是小写词、语言像 zh-Hant，都落在这个字元集里。
 * 收窄成这一套是为了让这个无鉴权端点不可能把任意字串塞进报表。
 */
export const safeSubject = (raw: unknown): string =>
  typeof raw === "string" ? raw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) : "";

/** Hono context 上挂的那份 pending event。 */
export type Pending = Partial<EventFields>;

/** handler 往 pending event 里填自己才知道的东西。 */
export function note(c: { get(key: "ev"): Pending | undefined }, fields: Pending): void {
  Object.assign(c.get("ev") ?? {}, fields);
}
