/**
 * 綁定型別由 `npm run types`（wrangler types）從 wrangler.toml 產生，不要手寫。
 *
 * 兩處放寬：埋點的資料集綁定是可選的（分叉的人多半不會配，那時 env.EVENTS 就是 undefined，
 * 型別上就逼呼叫端判空，而不是等執行期炸），開關是任意字串（產生器把它縮成了字面值 "true"）。
 */
export type Env = Omit<Cloudflare.Env, "EVENTS" | "ROOMS" | "ROOM_SNAPSHOTS" | "ROOMS_ORIGIN" | "VISIT_LIMIT" | "AUTH_ROUTE_LIMIT" | "CARD_SAVE_MEMBER_LIMIT" | "PLAY_WINDOWS" | "CARD_SAVE_VERSIONS" | "CARD_SAVE_REPLAY" | "AUTH_SILENT_ENABLED" | "AUTH_MEDIA_GENERATE_ENABLED" | "ANALYTICS_ENABLED" | "GA4_ENABLED" | "REVIEW_ENABLED" | "PUSH_VAPID_PUBLIC_KEY" | "PUSH_VAPID_SUBJECT" | "NOV_20_DAILY_RANK_EXTENSION_MINUTES" | "RANK_OUTAGE_EXPOSURE_ENABLED" | "METRICS_FLUSH_MS" | "METRICS_COLLECTOR" | "METRICS_COLLECTOR_ENABLED" | "CONVERSATION_BADGE_REWARD_FREEZE" | "PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS" | "PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS" | "PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES" | "PUBLIC_CATALOG" | "PUBLIC_CATALOG_SYNC_ENABLED" | "PUBLIC_CATALOG_COUNTS_ENABLED" | "PUBLIC_CATALOG_TAGS_ENABLED" | "ARKOLINK_OPEN_API_PERCENT" | "CREDENTIAL_AUDIENCE_TARGET" | "CREDENTIAL_ENVELOPE_V2" | "ARKOLINK_CLIENT_ID" | "ARKOLINK_AUTHORIZATION_ORIGIN" | "ARKOLINK_API_BASE" | "XMAS2026" | "GAME_RELAY_COUNTRIES" | "GAME_OFFICIAL_SOURCE" | "GAME_COMMUNITY_SOURCE"> & import("./client-ip").EdgeBindings & {
  /** 聖誕 2026 活動開關：off（預設）| preview（只有應用管理員與內部測試帳號）| on。見 shared/xmas-2026.ts。 */
  XMAS2026?: string;
  /** 聯機房間快照專用私有 R2 bucket（hearthroom-room-snapshots，只限 src/room-version.ts 存取；未綁定時開房回 503，不影響網站其他功能）。 */
  ROOM_SNAPSHOTS?: R2Bucket;
  /** Raw binding for independent primary reads and binding-scoped presentation data. */
  proofShadowDb?: D1Database;
  /** 這次向 GitHub 讀檔算誰的額度：平台自己上架組件用自己的，不跟會員讀其他來源共用。 */
  gitFetchBudget?: "platform";
  observePublicListPlacement?: boolean;
  /** Read-only session snapshot used inside one request. */
  siteSessionRead?: import('./session-read').SiteSessionRead;
  PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES?: string;
  PUBLIC_CATALOG?: D1Database;
  PUBLIC_CATALOG_SYNC_ENABLED?: string;
  PUBLIC_CATALOG_COUNTS_ENABLED?: string;
  PUBLIC_CATALOG_TAGS_ENABLED?: string;
  /** 開始對話類五枚徽章的積分凍結模式："all"（全部歸零，預設 fail-closed）、ISO/ms 截止時間（截止前已得且未排除者仍可領），或 "off"。 */
  CONVERSATION_BADGE_REWARD_FREEZE?: string;
  /** Worker secret：逗號分隔的 member_id 排除名單，在截止時間制下即使早於截止時間也不發這五枚徽章積分。 */
  CONVERSATION_BADGE_FREEZE_EXCLUDED?: string;
  /** Isolate telemetry counter coalescing window in ms ("0" = direct per-event write). */
  METRICS_FLUSH_MS?: string;
  METRICS_COLLECTOR_ENABLED?: string;
  METRICS_COLLECTOR?: Cloudflare.Env["METRICS_COLLECTOR"];
  /** Worker secret JSON: fixed audit memberId and SHA-256 of the private blog-only key. Unset disables it. */
  BLOG_PUBLISHER_CONFIG?: string;
  /** 審卡員固定金鑰：{"memberId","keySha256"}。空或沒設＝金鑰一律無效（撤銷就清空它）。 */
  REVIEW_AGENT_CONFIG?: string;
  /** Enable expanded AI publication only for this active criteria version. */
  REVIEW_AI_AUTO_APPROVE_CRITERIA?: string;
  ARKOLINK_BADGES_CLIENT_ID?:string;
  ARKOLINK_BADGES_CLIENT_SECRET?:string;
  QA_BROWSER_CONTEXT_KEY?: string;
  QA_PREVIOUS_CONTEXT_COOKIE?: string;
 QA_ACCOUNT_CONTROL_KEY?: string;
  TEST_ACCOUNTS_ENABLED?: string;
  DRAFT_TRANSFER_CONTROL_SECRET?: string;
  /** Worker secret shared with the Provider edge verifier. */
  ARKOLINK_EDGE_SECRET?: string;
  /** Worker secret that lets this site read card display assets on a visitor's behalf. Unset on self-hosted sites. */
  ARKOLINK_CARD_ASSET_KEY?: string;
  /** Signing secret from the Provider application webhook endpoint. */
  PROVIDER_MODERATION_WEBHOOK_SECRET?: string;
  DRAFT_TRANSFER_CONTROL_SCOPE?: string;
  DRAFT_TRANSFER_CONTROL_CARD_NUM?: string;
  AUTH_ENABLED?: string;
  AUTH_PROVIDER_CUTOVER_REQUIRED?: string;
  AUTH_PREVIOUS_PROVIDER_NAMESPACE?: string;
  AUTH_BROWSER_LEGACY_ORIGIN?: string;
  PREVIOUS_PROVIDER_API_ORIGIN?: string;
  PREVIOUS_CREDENTIAL_AUDIENCE?: string;
  PREVIOUS_PROVIDER_BINDING_PREFIX?: string;
  PREVIOUS_MEDIA_ART_ALIAS?: string;
  PREVIOUS_OBJECTS_ART_ALIAS?: string;
  PUBLIC_SNAPSHOT_CACHE_NAMESPACE?: string;
  API_PROXY_METRIC_KEY?: string;
  GAME_RELAY_SECRET?: string;
  GAME_RELAY_COUNTRIES?: string;
  GAME_OFFICIAL_SOURCE?: string;
  GAME_COMMUNITY_SOURCE?: string;
  GAME_OFFICIAL_INDEX_KEY?: string;
  GAME_COMMUNITY_INDEX_KEY?: string;
  /** Enable only after Harbor prompt=none has deployed and passed live readback. */
  AUTH_SILENT_ENABLED?: string;
  /** Request media.generate only after Harbor's fixed client allows it (otherwise every sign-in fails). */
  AUTH_MEDIA_GENERATE_ENABLED?: string;
  AUTH_ROUTE_LIMIT?: RateLimit;
  SHORT_LINKS_LOCAL_TEST?: string;
  SHORT_MINT_LIMIT?: RateLimit;
  AUTH_ALLOWED_ORIGINS?: string;
  /** Add explicit serving origins without replacing the existing encrypted allowlist. */
  AUTH_ADDITIONAL_ORIGINS?: string;
  AUTH_KEYRING?: string;
  CREDENTIAL_ENVELOPE_V2?: string;
  AUTH_METRICS_SECRET?: string;
  COMMUNITY_ENABLED?: string;
  /** Request-scoped value loaded with the primary maintenance check. */
  PUBLIC_CANDIDATE_PROJECTION_ACTIVE?: boolean;
  INDEXED_CATALOG_ACTIVE?: boolean;
  PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS?: string;
  PUBLIC_TAG_COUNTS_RESPONSE_CACHE_TTL_SECONDS?: string;
  COMMUNITY_GUILD_ID?: string;
  COMMUNITY_SITE_URL?: string;
  CARD_REPORT_DISCORD_WEBHOOK?: string;
  /** 非同步背景封存：先收件成單，封存與轉審核佇列改由背景與每分鐘排程完成。須先部署 Provider /open/v1/hosting/seal-managed。 */
  ASYNC_SEAL_ENABLED?: string;
  /** 背景封存連續失敗時的內部通知 webhook（只送卡號、版本號、嘗試次數與錯誤分類，不含卡片內容）。 */
  SEAL_FAILURE_DISCORD_WEBHOOK?: string;
  COMMUNITY_INVITE_URL?: string;
  COMMUNITY_BRIDGE_KEY?: string;
  COMMUNITY_XP_CHANNELS?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  /** Web Push (VAPID): public key and subject are plain vars, the private key is a secret; unset = feature off. */
  PUSH_VAPID_PUBLIC_KEY?: string;
  PUSH_VAPID_PRIVATE_KEY?: string;
  PUSH_VAPID_SUBJECT?: string;
  EVENTS?: AnalyticsEngineDataset;
  /** 分享碼訪客計數的限流（wrangler.toml [[ratelimits]]）；沒綁就不限。 */
  VISIT_LIMIT?: RateLimit;
  /** Hearthroom → Harbor issuer credential. */
  HOSTING_SERVICE_KEY?: string;
  /** Private list of additional HTTPS consoles that can submit account notice links. */
  ENFORCEMENT_CONSOLE_ORIGINS?: string;
  /** Author controls remain off until the complete visibility release is approved. */
  WORK_SHARING_ENABLED?: string;
  CARD_QUALITY_UI_ACTIVE?: boolean;
  MODERATION_V2_ENABLED?: string;
  WORK_LEGACY_BIND_RECOVERY_ENABLED?: string;
  /** 卡片分享情境（?share=）的平台總開關："true" 才轉送給卡片；其他值一律關（卡片拿到 null、分享鈕照常）。 */
  SHARE_CONTEXT_ENABLED?: string;
  /** "true"：登入時多要 preset.read／preset.write（Harbor 固定客戶端允許之後才開） */
  PRESET_SCOPES_ENABLED?: string;
  /** 卡片共用狀態（投票、共鬥計數器、排行榜）的平台總開關："true" 才開。 */
  CARD_STATE_ENABLED?: string;
  /** "on"：存檔要核對視窗（src/play-windows.ts）。 */
  PLAY_WINDOWS?: string;
  /** 共用狀態寫入的限流：每位會員（全部卡合計）與每張卡（wrangler.toml [[ratelimits]]）；沒綁就不限。 */
  CARD_STATE_MEMBER_LIMIT?: RateLimit;
  CARD_STATE_CARD_LIMIT?: RateLimit;
  /** 共用狀態讀取的限流（每個連線 IP），遊客也算。 */
  CARD_STATE_READ_LIMIT?: RateLimit;
  /** 組件庫讀取的限流（每個連線 IP，只算沒命中共用快取的）；沒綁就不限。 */
  COMPONENT_READ_LIMIT?: RateLimit;
  /** 沙箱卡存檔寫入（sdk.save.set）的限流：每位會員每分鐘 60 次（wrangler.toml [[ratelimits]]）；沒綁就不限。 */
  CARD_SAVE_MEMBER_LIMIT?: RateLimit;
  /** 房間服務（rooms/，另一個 Worker 的 Durable Object）。沒綁就不能開房與進房。 */
  ROOMS?: DurableObjectNamespace;
  /** 頁面連房間用的位址，{site} 會換成玩家正在用的站台網域；沒設就不能開房與進房。 */
  ROOMS_ORIGIN?: string;
  /** 房間裡頭像網址的加密密鑰；沒設就不給頭像。 */
  ROOM_AVATAR_SECRET?: string;
  /** 開房、讀邀請、進房、去下一間合計的限流（每位成員）；沒綁就不限。 */
  ROOM_ENTRY_LIMIT?: RateLimit;
  /** 計費伺服器的 …/open/v1/hosting/rooms 與主站自己的一把簽章密鑰；兩個都設了，有宣告的卡建房後才會開房間共同 AI。 */
  ROOM_BILLING_URL?: string;
  ROOM_BILLING_SECRET?: string;
  /** "on"：進頁讀存檔時附上每一格的版本，頁面才會讓卡片附條件存檔；其他值一律不附。 */
  CARD_SAVE_VERSIONS?: string;
  /** "on"：進頁讀存檔時附上補送要用的版本，頁面才會記下、補送離頁沒送完的存檔；"test"：只給測試帳號；其他值一律不附。 */
  CARD_SAVE_REPLAY?: string;
  /** Hearthroom 在 Harbor 的固定 OAuth 客戶端（公開識別，非密鑰）；設了就不再動態註冊。 */
  ARKOLINK_CLIENT_ID?: string;
  /** Optional managed OAuth authorization UI origin. Token exchange follows the flow or stored audience. */
  ARKOLINK_AUTHORIZATION_ORIGIN?: string;
  /** 綺夢社開放 API 流量分到 Arkolink 主機的百分比（0–100 整數）；OAuth 不受影響。 */
  ARKOLINK_OPEN_API_PERCENT?: string;
  CREDENTIAL_AUDIENCE_TARGET?: string;
  /** 應用獎勵上報用的機密客戶端（client_credentials，只有 rewards.report）；沒設就不送，事件留在待送清單 */
  ARKOLINK_REWARDS_CLIENT_ID?: string;
  ARKOLINK_REWARDS_CLIENT_SECRET?: string;
  ARKOLINK_CARD_REWARDS_CLIENT_ID?: string;
  ARKOLINK_CARD_REWARDS_CLIENT_SECRET?: string;
  ARKOLINK_API_BASE?: string;
  /** "true" 才放行 10/17 以前舊卡榜單補發榮譽的積分撥款（預設關閉，只發榮譽徽章）。 */
  RANK_PRE_LAUNCH_PAYOUTS_ENABLED?: string;
  NOV_20_DAILY_RANK_EXTENSION_MINUTES?: string;
  RANK_OUTAGE_EXPOSURE_ENABLED?: string;
  /** 分享連結訪客雜湊的鑰匙（每週由它衍生一把）；沒設就用 isolate 內的隨機鑰匙 */
  SHARE_VISITOR_SECRET?: string;
  /** 裝置安裝識別（X-Device-Token）HMAC 雜湊金鑰（`wrangler secret put REWARD_DEVICE_SECRET`）；未設則退回帳號計。 */
  REWARD_DEVICE_SECRET?: string;
  ANALYTICS_ENABLED?: string;
  /** GA4 is off until its resource settings and privacy notice are approved. */
  GA4_ENABLED?: string;
  /** 社群審核開關："true" 才審；其餘退回「登記即上榜」，見 src/providers.ts。 */
  REVIEW_ENABLED?: string;
  /** 成人卡「加到主畫面」鑰匙的簽章密鑰（`wrangler secret put SHORTCUT_SECRET`）。沒設就不發鑰匙，見 src/shortcut.ts。 */
  SHORTCUT_SECRET?: string;
};

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 502 | 503,
    message: string,
    readonly detail?: import("./sync-error").SyncDetail | Record<string, unknown>,
    /** 跟 error 並列放進回應本體的欄位（例如禁言的到期時間）。 */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** 一張卡自帶四個語言版本。缺的語言回退到 zh。 */
export type Localized = { zh: string; en: string; ja: string; ko: string };

export const pickLocale = (v: Localized, lang: string): string => {
  const key = lang.startsWith("en") ? "en" : lang.startsWith("ja") ? "ja" : lang.startsWith("ko") ? "ko" : "zh";
  return v[key] || v.zh;
};
