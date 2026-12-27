import { API_PROXY_PREFIX } from '../../../shared/api-proxy';
import { stageAvailable } from "@stage-site";
import { CONSOLE_ORIGIN } from "./topup";
import { scopedStorageKeys } from "./credential-store";
import { CURRENT_PROVIDER_ID } from "../../../shared/provider-id";
import { previousProviderNamespace } from "./provider-compatibility";

/** Active platform, capabilities and issuer-scoped credential compatibility. */
export type ProviderId = typeof CURRENT_PROVIDER_ID;

/** 名稱是專有名詞，各語言都一樣，不進翻譯檔。 */
/* i18n-ignore */
export const PROVIDERS: { id: ProviderId; name: string }[] = [
  { id: CURRENT_PROVIDER_ID, name: "Arkolink" },
];

/** 預設那家。沒選過就是它，地區閘道也只作用在它身上。 */
export const DEFAULT_PROVIDER = CURRENT_PROVIDER_ID;

const STORE_KEY = "hearthroom.provider";
const ACCESS_KEY = "hearthroom.oauth.access";
const REFRESH_KEY = "hearthroom.oauth.refresh";
const CLIENT_KEY = "hearthroom.oauth.client";
const GRANT_CLIENT_KEY = "hearthroom.oauth.grant_client";

/** Legacy mirrors follow the last-selected issuer; scoped credentials remain independent. */
const CREDENTIAL_KEYS = [
  ACCESS_KEY,
  REFRESH_KEY,
  CLIENT_KEY,
  GRANT_CLIENT_KEY,
  "hearthroom.oauth.issuer",
  "hearthroom.oauth.verifier",
  "hearthroom.oauth.state",
];

/** 那一家自己的帳號頁。使用者要改密碼、換信箱、換綁第三方，都只能回它家做。 */
export const ACCOUNT_PAGE: Record<ProviderId, string | null> = {
  [DEFAULT_PROVIDER]: CONSOLE_ORIGIN + "/me/account",
};

/**
 * 那一家的服務條款與隱私政策。按「使用 X 帳號繼續」就是在那家開帳號，所以登入頁的同意行指向它家。
 * 兩邊語言代碼一致（zh-Hant / zh-Hans / en / ja / ko），直接帶目前語言；那邊沒翻的語言會自己退回英文。
 */
export function legalPage(provider: ProviderId, slug: "terms" | "privacy", locale: string): string {
  const base: Record<ProviderId, string> = { [DEFAULT_PROVIDER]: "https://arkolink.com" };
  return `${base[provider]}/${locale}/legal/${slug}/`;
}

const ARKOLINK_API = "https://api.arkolink.com";
const CONFIGURED_API = import.meta.env.VITE_ARKOLINK_API_BASE;

/**
 * Arkolink OAuth 授權範圍。
 * Harbor 不給 scope 只會拿到唯讀，寫不了卡。
 */
const SCOPES: Record<ProviderId, string> = {
  [DEFAULT_PROVIDER]: "profile.read profile.write email.read role.read role.write chat.play referral",
};

/**
 * Arkolink 的能力宣告；會員方案由服務供應商決定。
 * 這兩個入口在那一家的會話裡收起來——不是藏起來的半成品，是那邊真的沒有這條 API。
 */
const FEATURES: Record<ProviderId, Record<string, boolean>> = {
  [DEFAULT_PROVIDER]: {
    editor: stageAvailable, worldbook: true, regex: true, library: true, persona: true,
    validation: true, deleteRole: true, tags: true, welcomeExtras: true,
    outputContract: true, chatTest: stageAvailable, previewPage: stageAvailable, review: true,
    world: true,
    // 卡片變數（任務 2026-11-09-card-state）：編輯器的「卡片變數」一區跟著這個開關
    state: true,
    // 我的預設（任務 2026-10-29-preset-library，owner 批准上線）。要關就改回 false，Worker 的 PRESET_SCOPES_ENABLED 一起關
    presets: true,
    // 長期指令組的管理頁（任務 2026-10-31-long-term-instructions）。畫布裡「管理指令組」的連結跟著同一個開關
    instructions: true,
    // 遊戲專區（任務 2026-12-14-game-zone-frontend）：頁首與手機頁籤的入口、/games 各頁、卡片磚的「遊戲」標記、卡片頁與編輯頁的遊戲區塊
    // 全跟著這個開關。打包時一律在；誰看得到由伺服器的測試分組決定（lib/features.ts、/v1/me/features），非成員連遊戲文案都不載。
    // 跟站台 Worker 第二輪同班上線：網頁與 Worker 同一次部署，不會出現前端先打到還沒上的遊戲端點。
    games: true,
  },
};

function isProvider(raw: string | null): raw is ProviderId {
  return PROVIDERS.some((p) => p.id === raw);
}

export function providerFromAlias(value: unknown): ProviderId | null {
  const previous = previousProviderNamespace();
  return value === DEFAULT_PROVIDER || !!previous && value === previous ? DEFAULT_PROVIDER : null;
}

/** 這個會話接的是哪一家。沒選過、或存進去的值壞了，一律回預設那家。 */
export function currentProvider(): ProviderId {
  try {
    const raw = sessionStorage.getItem(STORE_KEY) ?? localStorage.getItem(STORE_KEY);
    return isProvider(raw) ? raw : DEFAULT_PROVIDER;
  } catch {
    return DEFAULT_PROVIDER;
  }
}

/** Pin this tab to its platform. Another tab's selection cannot reroute its requests. */
export function setProvider(id: ProviderId): void {
  if (!isProvider(id)) return;
  try {
    const stored=localStorage.getItem(STORE_KEY);
    const mirrorProvider=isProvider(stored)?stored:null;
    if(stored!==id&&stored===previousProviderNamespace()&&!localStorage.getItem(`${REFRESH_KEY}.${stored}`)){
      const refresh=localStorage.getItem(REFRESH_KEY);
      for(const key of refresh ? [REFRESH_KEY, CLIENT_KEY, GRANT_CLIENT_KEY] : [ACCESS_KEY]){
        const value=localStorage.getItem(key);
        if(value&&!localStorage.getItem(`${key}.${stored}`))localStorage.setItem(`${key}.${stored}`,value);
      }
    }
    for(const key of CREDENTIAL_KEYS){
      for(const entry of scopedStorageKeys(localStorage,key)){
        const suffix=entry.slice(key.length+1).split('.')[0];
        if(suffix!==id&&(suffix!==previousProviderNamespace()||
          (key!==CLIENT_KEY&&key!==ACCESS_KEY&&!localStorage.getItem(`${REFRESH_KEY}.${suffix}`))))localStorage.removeItem(entry);
      }
      for(const entry of scopedStorageKeys(sessionStorage,key)){
        const suffix=entry.slice(key.length+1).split('.')[0];
        if(suffix!==id)sessionStorage.removeItem(entry);
      }
      if(mirrorProvider===null)localStorage.removeItem(key);
    }
    sessionStorage.removeItem('hr.apiBase');
    sessionStorage.setItem(STORE_KEY,id);
    if(mirrorProvider===id){localStorage.setItem(STORE_KEY,id);return;}
    for(const key of CREDENTIAL_KEYS)localStorage.removeItem(key);
    localStorage.setItem(STORE_KEY,id);
    for(const key of CREDENTIAL_KEYS) {
      if(!key.endsWith('.access')&&!key.endsWith('.refresh'))continue;
      const value=localStorage.getItem(`${key}.${id}`);
      if(value)localStorage.setItem(key,value);
    }
  } catch { /* Storage unavailable: requests remain subject to authentication. */ }
}

export function apiBaseOf(id: ProviderId = currentProvider()): string {
  if(!isProvider(id))throw new Error("unknown_provider");
  return officialProxy() ?? CONFIGURED_API ?? ARKOLINK_API;
}

function officialProxy(): string | undefined {
  // Official API origins use the selected site proxy. Self-hosted backends use
  // their configured transport, including for OAuth.
  if (CONFIGURED_API !== undefined && CONFIGURED_API !== ARKOLINK_API) return;
  if (import.meta.env.VITE_ARKOLINK_API_TRANSPORT !== "proxy") return;
  if (typeof location === 'undefined' || !location.origin || location.origin === 'null') return;
  const origin = new URL(location.origin);
  const hosts = (import.meta.env.VITE_ARKOLINK_PROXY_HOSTS ?? "sukisuki.chat,sukisuki.pro,qimengchat.com,qimengchat1.com").split(",").map(h => h.trim()).filter(Boolean);
  if (origin.protocol === "https:" && hosts.some(h => [h, `play.${h}`, `www.${h}`, `device.${h}`].includes(origin.hostname))) {
    return `${origin.origin}${API_PROXY_PREFIX}`;
  }
}

export function oauthTransportBaseOf(id: ProviderId = currentProvider()): string {
  const issuer = oauthBaseOf(id);
  return issuer;
}

/** New browser authorizations use the configured current issuer. */
export function oauthBaseOf(id: ProviderId = currentProvider()): string {
  if(!isProvider(id))throw new Error("unknown_provider");
  return CONFIGURED_API ?? ARKOLINK_API;
}

export function scopeOf(id: ProviderId = currentProvider()): string {
  // 預設的 preset.read／preset.write 只給第一方固定客戶端，由託管登入（src/account-auth.ts）要；
  // 這裡是自架的動態註冊路徑，供應商限制動態註冊的客戶端申請，加了整個登入會被拒。
  return SCOPES[id] ?? "";
}

/** 目前這家有沒有這項能力。 */
export function can(feature: keyof (typeof FEATURES)[ProviderId], id: ProviderId = currentProvider()): boolean {
  return FEATURES[id]?.[feature] ?? false;
}

export function providerName(id: string): string {
  return PROVIDERS.find((p) => p.id === providerFromAlias(id))?.name ?? id;
}
