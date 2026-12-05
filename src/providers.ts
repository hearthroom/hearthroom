import { HttpError } from "./types";

/** Historical receipts may name a retired issuer; runtime requests accept Harbor only. */
export type ProviderId = "harbor" | "lunatalk";
export const PROVIDER_IDS = ["harbor"] as const;
export const DEFAULT_PROVIDER: ProviderId = "harbor";
export const PROVIDER_NAMES: Partial<Record<ProviderId,string>> = {harbor:"Arkolink"};
export interface ProviderEnv { PROVIDER_API_BASE_HARBOR?: string; ARKOLINK_OPEN_API_PERCENT?: string }

/** 已存的登入屬於哪個品牌主機的開放 API audience（account_credentials.audience）。 */
export type CredentialAudience = "harbor" | "arkolink";

// 綺夢社的開放 API 流量逐步從 Harbor 主機搬到 Arkolink 主機（同一個 Provider，權杖兩邊互認）。
// 只搬 /open/v1：權杖端點、註冊與 OAuth resource 仍是 Harbor issuer（apiBaseOf），已登入的憑證照舊續期。
// 兩個主機寫死在這裡，設定只給比例：設錯也不會把玩家權杖或邊緣密鑰送到別的網域。
const HARBOR_OPEN_API = "https://api.harperharbor.com";
const ARKOLINK_OPEN_API = "https://api.arkolink.com";

/** ARKOLINK_OPEN_API_PERCENT：0–100 的整數；沒設或格式不對一律當 0（全留 Harbor）。 */
function arkolinkShare(env:ProviderEnv):number {
 const raw=(env.ARKOLINK_OPEN_API_PERCENT??"").trim();
 return /^\d{1,3}$/.test(raw)&&Number(raw)<=100?Number(raw):0;
}

/** 這一次呼叫該打哪個主機的開放 API；issuer 不是正式 Harbor（自架、測試）就照舊打 issuer。 */
export function openApiOrigin(env:ProviderEnv,issuer:string,roll=Math.random()):string {
 if(issuer.replace(/\/$/,"")!==HARBOR_OPEN_API)return issuer;
 return roll*100<arkolinkShare(env)?ARKOLINK_OPEN_API:HARBOR_OPEN_API;
}

/** 伺服器端打 /open/v1 用這個；/oauth/* 與 resource 用 apiBaseOf。 */
export function openApiBaseOf(env:ProviderEnv,provider:ProviderId=DEFAULT_PROVIDER,roll=Math.random()):string {
 return openApiOrigin(env,apiBaseOf(env,provider),roll);
}
/** 這個 audience 的權杖端點與 resource 所在主機；issuer 不是正式 Harbor（自架、測試）就一律是 issuer。 */
export function credentialBaseOf(env:ProviderEnv,provider:ProviderId,audience:CredentialAudience):string {
 const issuer=apiBaseOf(env,provider);
 return audience==="arkolink"&&issuer.replace(/\/$/,"")===HARBOR_OPEN_API?ARKOLINK_OPEN_API:issuer;
}
export function parseProvider(header: string | undefined | null): ProviderId {
 const raw=(header??"harbor").trim().toLowerCase()||"harbor";
 if(raw!=="harbor")throw new HttpError(400,"unknown provider");
 return "harbor";
}
export function apiBaseOf(env:ProviderEnv,provider:ProviderId=DEFAULT_PROVIDER,_country=""):string {
 parseProvider(provider);
 const base=(env.PROVIDER_API_BASE_HARBOR??"").trim();
 if(!base)throw new HttpError(400,"provider not configured");
 return base;
}
export function configuredProviders(env:ProviderEnv):ProviderId[]{return env.PROVIDER_API_BASE_HARBOR?.trim()?["harbor"]:[]}
export function requireConfigured(env:ProviderEnv,provider:ProviderId):ProviderId {apiBaseOf(env,provider);return provider}
export function providerApiBaseFor(env:ProviderEnv,_country:string):string{return apiBaseOf(env)}
export function hasChat(provider:ProviderId):boolean{return provider==="harbor"}
export function reviewEnabled(env:{REVIEW_ENABLED?:string}):boolean{return (env.REVIEW_ENABLED??"").trim().toLowerCase()==="true"}
