import { HttpError } from "./types";
import { CURRENT_PROVIDER_ID, RETIRED_PROVIDER_ID } from '../shared/provider-id';
import { isCurrentProviderAlias, PREVIOUS_PROVIDER_ID } from './provider-alias';

/** Historical receipts may name a retired issuer; runtime requests accept Harbor only. */
export type ProviderId = typeof CURRENT_PROVIDER_ID | typeof RETIRED_PROVIDER_ID;
export const DEFAULT_PROVIDER = CURRENT_PROVIDER_ID;
export const PROVIDER_IDS = [DEFAULT_PROVIDER] as const;
export const PROVIDER_NAMES: Partial<Record<ProviderId,string>> = {[DEFAULT_PROVIDER]:"Arkolink"};
export interface ProviderEnv {
 ARKOLINK_API_BASE?: string;
 ARKOLINK_OPEN_API_PERCENT?: string;
 PREVIOUS_PROVIDER_API_ORIGIN?: string;
 PREVIOUS_PROVIDER_BINDING_PREFIX?: string;
 PREVIOUS_CREDENTIAL_AUDIENCE?: string;
}

/** During deployment transition, read the same existing bindings under the private prefix. */
/** 本站後端與上游邊緣共用的密鑰；沒設（自架站）是 undefined。只送往本站設定的上游。 */
export function edgeSecretOf(env: ProviderEnv & { ARKOLINK_EDGE_SECRET?: string }): string | undefined {
  return env.ARKOLINK_EDGE_SECRET || previousProviderBinding(env, prefix => `${prefix}_HEARTHROOM_PROXY_SECRET`) || undefined;
}

export function previousProviderBinding(env: ProviderEnv, keyOf: (prefix: string) => string): string | undefined {
 const prefix=env.PREVIOUS_PROVIDER_BINDING_PREFIX;
 if(!prefix||!/^[A-Z][A-Z0-9_]{1,31}$/.test(prefix))return;
 const value=(env as Record<string,unknown>)[keyOf(prefix)];
 return typeof value==='string'?value:undefined;
}
/** The stored value is part of the existing credential and sealed attempt format. */
export type CredentialAudience = string;

export function previousCredentialAudience(env: ProviderEnv): CredentialAudience | undefined {
 const value=env.PREVIOUS_CREDENTIAL_AUDIENCE;
 if(value&&value!==DEFAULT_PROVIDER&&value!==RETIRED_PROVIDER_ID&&/^[a-z][a-z0-9_-]{1,31}$/.test(value))return value;
}

export const ARKOLINK_OPEN_API = "https://api.arkolink.com";

/** Private deployment configuration supplies the exact origin for existing grants. */
export function previousApiOrigin(env: ProviderEnv): string | undefined {
 const configured=env.PREVIOUS_PROVIDER_API_ORIGIN?.trim();
 if(!configured)return;
 const url=URL.parse(configured);
 if(url?.protocol==='https:'&&url.origin===configured&&configured!==ARKOLINK_OPEN_API)return configured;
}

/** ARKOLINK_OPEN_API_PERCENT：0–100 的整數；沒設或格式不對時全走 Arkolink。 */
function arkolinkShare(env:ProviderEnv):number {
 const raw=(env.ARKOLINK_OPEN_API_PERCENT??"").trim();
 return /^\d{1,3}$/.test(raw)&&Number(raw)<=100?Number(raw):100;
}

/** 開放 API 只對私設舊主機套用分流比例，其他 issuer 沿用自己的來源。 */
export function openApiOrigin(env:ProviderEnv,issuer:string,roll=Math.random()):string {
 const previous=previousApiOrigin(env);
 if(!previous||issuer.replace(/\/$/,"")!==previous)return issuer;
 return roll*100<arkolinkShare(env)?ARKOLINK_OPEN_API:previous;
}

/** 伺服器端打 /open/v1 用這個；/oauth/* 與 resource 用 apiBaseOf。 */
export function openApiBaseOf(env:ProviderEnv,provider:ProviderId=DEFAULT_PROVIDER,roll=Math.random()):string {
 return openApiOrigin(env,apiBaseOf(env,provider),roll);
}
/** 正式品牌依已記錄的 audience 選主機；自架和測試沿用自己的設定。 */
export function credentialBaseOf(env:ProviderEnv,provider:ProviderId,audience?:CredentialAudience):string {
 const issuer=apiBaseOf(env,provider);
 const origin=issuer.replace(/\/$/,"");
 const previous=previousApiOrigin(env);
 if(origin!==previous&&origin!==ARKOLINK_OPEN_API)return issuer;
 if(audience==='arkolink')return ARKOLINK_OPEN_API;
 const previousAudience=previousCredentialAudience(env);
 if(!previous||!previousAudience||(audience!==undefined&&audience!==previousAudience)) {
  throw new HttpError(503,'auth_configuration_unavailable');
 }
 return previous;
}
export function parseProvider(header: string | undefined | null): ProviderId {
 const raw=header?.trim().toLowerCase()||DEFAULT_PROVIDER;
 if(!isCurrentProviderAlias(raw))throw new HttpError(400,"unknown provider");
 return DEFAULT_PROVIDER;
}
export function configuredApiBase(env:ProviderEnv):string {
 return (env.ARKOLINK_API_BASE??previousProviderBinding(env,prefix=>`PROVIDER_API_BASE_${prefix}`)??"").trim();
}
// Cached clients still compare the explicit provider in play and session responses.
export function responseProvider(provider: string, requested: unknown): string {
 return PREVIOUS_PROVIDER_ID && provider === DEFAULT_PROVIDER && typeof requested === 'string' && requested.trim().toLowerCase() === PREVIOUS_PROVIDER_ID
  ? PREVIOUS_PROVIDER_ID
  : provider;
}
export function apiBaseOf(env:ProviderEnv,provider:ProviderId=DEFAULT_PROVIDER,_country=""):string {
 parseProvider(provider);
 const base=configuredApiBase(env);
 if(!base)throw new HttpError(400,"provider not configured");
 return base;
}
export function configuredProviders(env:ProviderEnv):ProviderId[]{return configuredApiBase(env)?[DEFAULT_PROVIDER]:[]}
export function requireConfigured(env:ProviderEnv,provider:ProviderId):ProviderId {apiBaseOf(env,provider);return parseProvider(provider)}
export function providerApiBaseFor(env:ProviderEnv,_country:string):string{return apiBaseOf(env)}
export function hasChat(provider:ProviderId):boolean{return provider===DEFAULT_PROVIDER}
export function reviewEnabled(env:{REVIEW_ENABLED?:string}):boolean{return (env.REVIEW_ENABLED??"").trim().toLowerCase()==="true"}
