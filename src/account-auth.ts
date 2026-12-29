import { clientIp } from './client-ip';
import {countryRegionDefaults,initializeCountryRegion} from './country-region';
import { flushMetrics, recordAuthMetric } from './metrics-buffer';
import { excludeQABrowser, isQABrowser } from "./qa-browser-context";
import { Hono, type Context } from 'hono';
import type { Pending } from './analytics';
import { getCookie, setCookie } from 'hono/cookie';
import { countAuthStep, type AuthFunnelDimensions } from './auth-funnel';
import { bodyLimit } from 'hono/body-limit';
import { HttpError, type Env } from './types';
import { testAccountsEnabled } from './transport-settings';
import { ARKOLINK_OPEN_API, DEFAULT_PROVIDER, apiBaseOf, credentialBaseOf, parseProvider, previousApiOrigin, previousCredentialAudience, previousProviderBinding, requireConfigured, responseProvider, type CredentialAudience, type ProviderId } from './providers';
import { connectedMemberId } from './connections';
import { currentSession, hashSession as hash, requestSiteSession, SITE_SESSION_COOKIE, siteSessionCookie, type Session } from './session-read';
import { memberProfile, resolveMember, reviewerRole } from './members';
import { upstream } from './upstream';
import { HANDOFF_ROUTE_ORIGINS, isHandoffRouteOrigin, pairedOrigin } from '../shared/site-hosts';
import { previousProviderNamespace } from './provider-alias';

export { siteSessionCookie } from './session-read';

/** Token-mediating backend. Only short-lived access tokens cross the browser boundary. */
type AuthContext={Bindings:Env;Variables:{ev:Pending;authFunnel:AuthFunnelDimensions;authFunnelError:string;authFunnelSession:boolean}};
type C = Context<AuthContext>;
type Waiter = {waitUntil(p:Promise<unknown>):void};
const DAY=86400000, ATTEMPT_TTL=10*60000, SESSION_IDLE=30*DAY, SESSION_MAX=180*DAY, SESSION_TOUCH=DAY;
const SESSION=SITE_SESSION_COOKIE, FLOW='__Host-hr-auth';
const REAUTH='__Host-hr-reauth', REAUTH_DONE='__Host-hr-reauth-done';
const ROUTE_SOURCE='__Host-hr-route-source', ROUTE_TARGET='__Host-hr-route-target', ROUTE_TTL=60000;
// profile.write：把本站的顯示名稱寫回 Harbor 當暱稱（見 syncNickname）。加這項之前，Harbor 那邊的固定客戶端要先登記它，
// 否則授權請求會因為超出客戶端的範圍被拒。
const scopes:Partial<Record<ProviderId,string>>={[DEFAULT_PROVIDER]:'profile.read profile.write email.read role.read role.write chat.play referral'};
// 我的預設：Harbor 只讓登記過的第一方客戶端申請這兩項。固定客戶端那邊允許之前不能送（整個登入會被拒），
// 所以由 PRESET_SCOPES_ENABLED 開；開了之後舊登入沒有這兩項，玩家第一次進預設頁會被請去重新同意一次。
// media.generate：資源頁「生成圖片」以登入身分花購買點數，同理由 AUTH_MEDIA_GENERATE_ENABLED 在客戶端登記、讀回確認後才打開。
const scopeFor=(env:Env,provider:ProviderId)=>{
  if(provider!==DEFAULT_PROVIDER)return scopes[provider]!;
  // wrangler types 把變數收成字面型別（"false" 時跟 'true' 比會被判成永遠不等），先轉成 string 再比
  return [scopes[provider]!,
    String(env.PRESET_SCOPES_ENABLED)==='true'?'preset.read preset.write':'',
    String(env.AUTH_MEDIA_GENERATE_ENABLED)==='true'?'media.generate':''].filter(Boolean).join(' ');
};
type Pair={accessToken:string;refreshToken:string;clientId:string;expiresAt:number;audience?:CredentialAudience};
type Attempt={state_hash:string;browser_hash:string;origin:string;provider:ProviderId;source_session:string|null;payload:string;phase:string;expires_at:number};
export type Credential={provider:ProviderId;external_id:string;generation:string;payload:string;state:string;expires_at:number;refresh_started:number|null;updated_at:number;audience:string};
type Flow={verifier:string;clientId:string;redirectUri:string;returnTo:string;audience?:CredentialAudience;locale?:string;silent?:boolean;logoutGeneration?:string;linkFrom?:ProviderId;pair?:Pair;externalId?:number;resultSession?:string};
const SILENT_ERRORS=new Set(['login_required','consent_required','interaction_required','account_selection_required']);
const bytes=(s:string)=>new TextEncoder().encode(s);
const base64=(a:Uint8Array)=>btoa(String.fromCharCode(...a));
const decode=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const random=()=>base64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');

function ring(env:Env):{active:string;keys:Record<string,string>} {
  try {
    const r=JSON.parse(env.AUTH_KEYRING||'');
    if(!/^[a-zA-Z0-9_-]{1,32}$/.test(r.active)||!r.keys||decode(r.keys[r.active]).length!==32)throw new Error();
    return r;
  }catch{throw new HttpError(503,'auth_configuration_unavailable');}
}
export async function sealAuth(env:Env,purpose:string,value:unknown,version?:2):Promise<string> {
  const r=ring(env), iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await crypto.subtle.importKey('raw',decode(r.keys[r.active]),'AES-GCM',false,['encrypt']);
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:bytes(purpose)},key,bytes(JSON.stringify(value)));
  return JSON.stringify({v:version,key:r.active,iv:base64(iv),data:base64(new Uint8Array(ciphertext))});
}
export async function openAuth<T>(env:Env,purpose:string,payload:string):Promise<T> {
  try {
    const r=ring(env), p=JSON.parse(payload);
    const key=await crypto.subtle.importKey('raw',decode(r.keys[p.key]),'AES-GCM',false,['decrypt']);
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(p.iv),additionalData:bytes(purpose)},key,decode(p.data))));
  }catch{throw new HttpError(503,'auth_credentials_unavailable');}
}
function origins(env:Env):string[]{return [env.AUTH_ALLOWED_ORIGINS,env.AUTH_ADDITIONAL_ORIGINS].filter(Boolean).join(',').split(',').map(s=>s.trim()).filter(Boolean);}
function enabled(env:Env){
  if(env.AUTH_ENABLED!=='true')throw new HttpError(503,'auth_not_enabled');
  ring(env);
  if(!origins(env).length)throw new HttpError(503,'auth_configuration_unavailable');
  if(env.AUTH_PROVIDER_CUTOVER_REQUIRED==='true'&&!configuredOAuthClient(env)){
    throw new HttpError(503,'auth_configuration_unavailable');
  }
}
function originOf(c:C){
  const origin=new URL(c.req.url).origin;
  if(!origin.startsWith('https://')||!origins(c.env).includes(origin))throw new HttpError(403,'auth_origin_denied');
  return origin;
}
function writeCookie(c:C,name:string,value:string,seconds:number){
  setCookie(c,name,value,{httpOnly:true,secure:true,sameSite:'Lax',path:'/',maxAge:seconds});
}
function pendingLogout(c: C): string | undefined {
  const generation = getCookie(c, REAUTH);
  return generation && generation !== getCookie(c, REAUTH_DONE) ? generation : undefined;
}
function acknowledgeLogout(c: C, generation: string | undefined) {
  // A response may arrive after another tab logs out again. Acknowledging only
  // this generation leaves any later logout in effect, regardless of response order.
  if (generation) writeCookie(c, REAUTH_DONE, generation, SESSION_MAX/1000);
}
const publicPair=(pair:Pair)=>({accessToken:pair.accessToken,expiresAt:pair.expiresAt});
function providerOf(value:unknown,env:Env):ProviderId {
  if(typeof value!=='string'||!value)throw new HttpError(400,'auth_provider_required');
  return requireConfigured(env,parseProvider(value));
}
function safePath(raw:unknown):string {
  return typeof raw==='string'&&/^\/(?![\/\\])/.test(raw)&&!/[\x00-\x20\\]/.test(raw)?raw:'/';
}
function routeOrigin(raw:unknown,env:Env):string {
  if(!isHandoffRouteOrigin(raw)||!origins(env).includes(raw))throw new HttpError(400,'auth_route_denied');
  return raw;
}
function routePath(raw:unknown):string {
  const path=safePath(raw);
  return /^\/(?:zh-Hant\/|zh-Hans\/|en\/|ja\/|ko\/)?auth\/route(?:\/|[?#]|$)/.test(path)?'/':path;
}
function routeValue(raw:unknown):string {
  if(typeof raw!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(raw))throw new HttpError(400,'auth_route_invalid');
  return raw;
}
function routePrepareNavigation(c:C):boolean {
  if(c.req.method!=='GET'||c.req.path!=='/auth/route/prepare')return false;
  const mode=c.req.header('Sec-Fetch-Mode'),destination=c.req.header('Sec-Fetch-Dest');
  if(mode!==undefined||destination!==undefined){
    if(mode!=='navigate')return false;
    if(destination==='document')return true;
    if(destination!=='empty')return false;
    // Installed older SWs re-fetch both top-level and iframe navigation as
    // navigate/empty; they are indistinguishable here and both need an HTML
    // failure page. Explicit iframe metadata and API fetches still get JSON.
  }
  // Require HTML for the legacy SW case and browsers without fetch metadata.
  return (c.req.header('Accept')||'').split(',').some(part=>part.split(';')[0].trim().toLowerCase()==='text/html');
}
async function authBody(c:C):Promise<Record<string,unknown>> {
  let malformed=false;
  const body:unknown=await c.req.json().catch(()=>{malformed=true;return {};});
  if(malformed||body===null||typeof body!=='object'||Array.isArray(body))throw new HttpError(400,'auth_input_invalid');
  return body as Record<string,unknown>;
}
function browserGrantIssuer(env: Env): string | undefined {
  if (env.AUTH_ENABLED && env.AUTH_ENABLED !== 'false') return;
  const value = env.AUTH_BROWSER_LEGACY_ORIGIN?.trim();
  const url = value && URL.parse(value);
  if (url && url.protocol === 'https:' && url.origin === value && previousProviderNamespace(env)) return value;
}
function browserGrantValue(value: unknown, max = 2048): value is string {
  return typeof value === 'string' && value.length <= max && /^[A-Za-z0-9._~-]+$/.test(value);
}
const ROUTE_OPERATIONS=new Set(['route-start','route-issue','route-redeem']);
async function limitRoute(c:C){
  if(!c.env.AUTH_ROUTE_LIMIT)throw new HttpError(503,'auth_route_limit_unavailable');
  let allowed:boolean;
  try{allowed=(await c.env.AUTH_ROUTE_LIMIT.limit({key:clientIp(c.req.raw)||'unknown'})).success;}
  catch{throw new HttpError(503,'auth_route_limit_unavailable');}
  if(!allowed)throw new HttpError(429,'auth_route_rate_limited');
}
export async function metric(env:Env,operation:string,provider:string,outcome:string){
  await recordAuthMetric(env.DB,operation,provider,outcome);
}
/**
 * 讀取請求由本站登入 session 認人，不必再跨洋問供應商「你是誰」。
 *
 * 本站 session 就是簽發供應商授權的依據（見 /v1/auth/token），所以它認出的人跟 token 是同一個；
 * 登出會當場刪掉 session，沒有「撤銷後還能用一陣子」的空窗。只給 GET／HEAD 用：寫入照舊驗
 * bearer，cookie 認人不會替寫入打開跨站請求的路。條件不符（沒開託管登入、沒 cookie、網域不對、
 * 供應商不同、綁定已換人）一律回 null，由呼叫端走原本的供應商驗證。只讀、不續期、不改 cookie。
 */
/**
 * 本站 session 認得出的讀者，連同他的成人內容設定，一次查完：session 有效、帳號仍歸這個成員、成員設定。
 * 分開問是三趟往返（每趟約 40 ms），而開頁的每支讀取都要先過這一關。
 * 只給讀取用（GET/HEAD）：寫入一律驗 Bearer，cookie 不開跨站寫入的路。
 */
type SiteSessionContext = {env:Env;executionCtx?:Waiter;req:{header:(k:string)=>string|undefined;url:string;method:string}};

export function canReadSiteSession(c: SiteSessionContext): boolean {
  return (c.req.method==='GET'||c.req.method==='HEAD') &&
    c.env.AUTH_ENABLED==='true' && origins(c.env).includes(new URL(c.req.url).origin);
}

type SessionIdentity = {
  accountNumId:number; accountClass?:'test'; testGeneration?:number; resolvedMemberId?:string;
};
type SiteSessionReader = SessionIdentity & {
  memberId:string; countryRegion:string|null; showNsfw:number|null;
  ageVerifiedAt:number|null; adultConsentVersion:number|null; unlockedTags:string|null;
};

export async function siteSessionReader(c:SiteSessionContext,provider:ProviderId):Promise<SiteSessionReader|null>{
  try{
    if(!canReadSiteSession(c))return null;
    const raw=siteSessionCookie(c.req.header('Cookie'));
    if(!raw)return null;
    const row=await requestSiteSession(c.env.DB,raw,c.env.siteSessionRead);
    const now=Date.now();
    if(!row?.token_hash||row.origin!==new URL(c.req.url).origin||row.expires_at<=now||row.created_at<=now-SESSION_MAX||
      row.provider!==provider||row.owner_id!==row.member_id)return null;
    if(row.account_class==='test'){
      if(row.test_generation===null)return null;
      const proof=await c.env.DB.prepare('SELECT 1 FROM qa_session_generation WHERE token_hash=? AND test_generation=?').bind(row.token_hash,row.test_generation).first();
      if(!proof)return null;
      await validateTestSession(c,provider,Number(row.external_id),row.member_id,row.test_generation);
      c.env=excludeQABrowser(c.env);
    }else if(isQABrowser(c.env))return null;
    const accountNumId=Number(row.external_id);
    // The ordinary read path already has the canonical owner plus the member
    // fields it needs. Keep the independent resolver for QA, the retired ID,
    // legacy spellings, and members that might still need initialization.
    const resolvedMemberId=row.account_class==='normal' && row.test_generation===0 &&
      String(accountNumId)===row.external_id && !(provider===DEFAULT_PROVIDER&&accountNumId===279) &&
      row.country_region!==null ? row.member_id : undefined;
    return {
      accountNumId,memberId:row.member_id,countryRegion:row.country_region,showNsfw:row.show_nsfw,
      ageVerifiedAt:row.age_verified_at,adultConsentVersion:row.adult_consent_version,unlockedTags:row.unlocked_tags,resolvedMemberId,
      ...(row.account_class==='test'&&row.test_generation!==null?{accountClass:'test',testGeneration:row.test_generation}:{}),
    };
  }catch{return null;}
}
const RETIRED_GUEST_ADULT_COOKIE='__Host-hr-adult';

export async function siteSessionIdentity(c:SiteSessionContext,provider:ProviderId):Promise<SessionIdentity|null>{
  const reader=await siteSessionReader(c,provider);
  return reader?{
    accountNumId:reader.accountNumId,resolvedMemberId:reader.resolvedMemberId,
    ...(reader.accountClass==='test'?{accountClass:'test',testGeneration:reader.testGeneration}:{}),
  }:null;
}
async function validateTestSession(c:{env:Env;executionCtx?:Waiter},provider:ProviderId,externalId:number,memberId:string,generation:number){
  const env=c.env,pair=await delegatedAccess(c,provider,externalId,memberId);
  const me=await upstream.fetchMe(env,pair.accessToken,provider);
  if(me.accountNumId!==externalId||me.accountClass!=='test'||me.testState!=='active'||me.testGeneration!==generation)throw new HttpError(401,'test_account_inactive');
}
async function readSession(c:C,required=true):Promise<Session|null>{
  const raw=getCookie(c,SESSION);
  // Auth handlers always take a fresh snapshot and keep their later write/issue guards.
  const row=raw?await currentSession(c.env.DB,raw,originOf(c),SESSION_MAX):null;
  const externalId=row?Number(row.external_id):0;
  const owner=row&&row.provider===DEFAULT_PROVIDER
    ? (String(externalId)===row.external_id?row.owner_id:await connectedMemberId(c.env.DB,row.provider,externalId))
    : null;
  if(!row||owner!==row.member_id){
    if(required)throw new HttpError(401,'site_session_required');
    return null;
  }
  if(row.account_class==='test'){
    if(row.test_generation===null)throw new HttpError(401,'site_session_required');
    const proof=await c.env.DB.prepare('SELECT 1 FROM qa_session_generation WHERE token_hash=? AND test_generation=?').bind(row.token_hash,row.test_generation).first();
    if(!proof)throw new HttpError(401,'site_session_required');
    await validateTestSession(c,row.provider,externalId,row.member_id,row.test_generation);
    c.env=excludeQABrowser(c.env);
  }else if(isQABrowser(c.env))throw new HttpError(403,'auth_connection_denied');
  // 閒置期限一天最多往後推一次。每個請求都寫的話，讀取複寫的工作階段一寫就得跟主庫對齊，
  // 後面的查詢全都回到跨洋往返（d1-session.ts）。30 天的閒置期，晚一天推不影響任何人。
  const extended=Math.min(Date.now()+SESSION_IDLE,row.created_at+SESSION_MAX);
  if(extended-row.expires_at>=SESSION_TOUCH)await c.env.DB.prepare('UPDATE account_sessions SET expires_at=? WHERE token_hash=?').bind(extended,row.token_hash).run();
  writeCookie(c,SESSION,raw!,Math.floor(Math.min(SESSION_IDLE,row.created_at+SESSION_MAX-Date.now())/1000));
  return row;
}
// Workers supports manual redirects; callers reject non-2xx without forwarding credentials.
async function upstreamPost(env:Env,provider:ProviderId,path:string,body:Record<string,string>,base=apiBaseOf(env,provider)):Promise<Response>{
  return fetch(base+path,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body),redirect:'manual',signal:AbortSignal.timeout(15000)});
}
/**
 * 供應商這次怎麼沒給出新權杖。回應本體與狀態碼跟一般 503 相同，只多帶分類給批次換發判斷：
 * none＝沒拿到回應（可能已用掉 refresh token）、client／server＝拿到 4xx／5xx、body＝200 但內容不對（已用掉）。
 */
export class ProviderAnswerError extends HttpError {
  constructor(readonly answer:'none'|'client'|'server'|'body'){super(503,'auth_provider_unavailable');}
}
class InvalidGrantError extends HttpError {
  constructor(){super(401,'auth_reauthorization_required');}
}
async function exchange(env:Env,provider:ProviderId,clientId:string,body:Record<string,string>,audience?:CredentialAudience,base=credentialBaseOf(env,provider,audience)):Promise<Pair>{
  let response:Response;
  try{response=await upstreamPost(env,provider,'/oauth/token',{...body,client_id:clientId,resource:base+'/open/v1'},base);}
  catch{throw new ProviderAnswerError('none');}
  if(!response.ok){
    const error=await response.json().catch(()=>({})) as {error?:string};
    if(response.status===400&&error.error==='invalid_grant')throw new InvalidGrantError();
    throw new ProviderAnswerError(response.status>=500?'server':'client');
  }
  const data=await response.json().catch(()=>({})) as {access_token?:string;refresh_token?:string;expires_in?:number};
  if(!data.access_token||!data.refresh_token||!Number.isFinite(data.expires_in)||data.expires_in!<=0)throw new ProviderAnswerError('body');
  return {accessToken:data.access_token,refreshToken:data.refresh_token,clientId,audience:audience??previousCredentialAudience(env)??DEFAULT_PROVIDER,expiresAt:Date.now()+Math.max(0,data.expires_in!-60)*1000};
}

const REFRESH_UPSTREAM = 'refresh_upstream';
async function refreshExchange(env:Env,provider:ProviderId,pair:Pair,from:CredentialAudience,to:CredentialAudience,base:string):Promise<Pair>{
  const target=base===ARKOLINK_OPEN_API?'arkolink':base===previousApiOrigin(env)?'previous':'other';
  const audience=from===DEFAULT_PROVIDER?'arkolink':from===previousCredentialAudience(env)?'previous':'other';
  let result='unavailable';
  try{
    const next=await exchange(env,provider,pair.clientId,{grant_type:'refresh_token',refresh_token:pair.refreshToken},to,base);
    result='success';
    return next;
  }catch(e){
    if(e instanceof InvalidGrantError)result='invalid_grant';
    throw e;
  }finally{
    await metric(env,REFRESH_UPSTREAM,target,`${audience}:${result}`).catch(()=>{});
  }
}
function configuredOAuthClient(env:Env):string {
  return (env.ARKOLINK_CLIENT_ID??previousProviderBinding(env,prefix=>`${prefix}_CLIENT_ID`)??'').trim();
}
function authorizationOrigin(env:Env,provider:ProviderId):string {
  const configured=(env.ARKOLINK_AUTHORIZATION_ORIGIN??previousProviderBinding(env,prefix=>`${prefix}_AUTHORIZATION_ORIGIN`))?.trim();
  if(!configured)return apiBaseOf(env,provider);
  const url=URL.parse(configured);
  if(!configuredOAuthClient(env)||url?.protocol!=='https:'||url.origin!==configured){
    throw new HttpError(503,'auth_configuration_unavailable');
  }
  return url.origin;
}
// 客戶端決定授權與建的卡歸哪個應用。動態註冊一律落在開放生態，而且每個網域註冊出來都是
// 另一個應用（2026-09-24：加了 sukisuki 兩個網域後，授權多出好幾張、卡片全掉進 open）。
// 設了 ARKOLINK_CLIENT_ID 就只用它，任何網域都一樣，絕不退回註冊；新網域加在它的回呼網址上。
// 沒設（分叉自架）才維持逐網域動態註冊。
async function registeredClient(c:C,provider:ProviderId,origin:string){
  const fixed=provider===DEFAULT_PROVIDER?configuredOAuthClient(c.env):'';
  if(fixed)return fixed;
  const scope=scopeFor(c.env,provider);
  let row=await c.env.DB.prepare('SELECT client_id FROM account_auth_clients WHERE origin=? AND provider=? AND scope=?').bind(origin,provider,scope).first<{client_id:string}>();
  if(row)return row.client_id;
  const response=await fetch(apiBaseOf(c.env,provider)+'/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'Hearthroom',redirect_uris:[origin+'/auth/callback'],grant_types:['authorization_code','refresh_token'],token_endpoint_auth_method:'none',...(scope?{scope}:{})}),redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new HttpError(503,'auth_provider_unavailable');
  const data=await response.json() as {client_id?:string};
  if(!data.client_id)throw new HttpError(503,'auth_provider_unavailable');
  await c.env.DB.prepare('INSERT OR IGNORE INTO account_auth_clients VALUES(?,?,?,?)').bind(origin,provider,scope,data.client_id).run();
  row=await c.env.DB.prepare('SELECT client_id FROM account_auth_clients WHERE origin=? AND provider=? AND scope=?').bind(origin,provider,scope).first<{client_id:string}>();
  return row!.client_id;
}
const legacyCredentialPurpose=(provider:ProviderId,id:string,generation:string)=>`credential:${provider}:${id}:${generation}`;
const credentialPurpose=(id:string,generation:string)=>`credential-v2:${id}:${generation}`;

async function openCredential(env:Env,row:Credential):Promise<Pair>{
  try{
    return await openAuth<Pair>(env,credentialPurpose(row.external_id,row.generation),row.payload);
  }catch{
    const purpose=legacyCredentialPurpose(row.provider,row.external_id,row.generation);
    return openAuth<Pair>(env,purpose,row.payload);
  }
}

export async function rewrapCredential(env:Env,row:Credential):Promise<string>{
  const pair=await openCredential(env,row);
  return sealAuth(env,credentialPurpose(row.external_id,row.generation),pair,2);
}

function sealCredential(env:Env,provider:ProviderId,id:string,generation:string,pair:Pair):Promise<string>{
  if(env.CREDENTIAL_ENVELOPE_V2==='true')return sealAuth(env,credentialPurpose(id,generation),pair,2);
  return sealAuth(env,legacyCredentialPurpose(provider,id,generation),pair);
}
async function queueRevocation(env:Env,provider:ProviderId,pair:Pair,generation:string){
  await env.DB.prepare('INSERT OR IGNORE INTO account_auth_revocations VALUES(?,?,?,?)').bind(generation,provider,await sealAuth(env,'revoke:'+generation,pair),Date.now()).run();
}
async function credentialStatements(env:Env,provider:ProviderId,externalId:number,pair:Pair,guard?:{attempt:Attempt;session?:Session;phase?:string}):Promise<D1PreparedStatement[]> {
  const id=String(externalId),generation=random();
  const old=await env.DB.prepare('SELECT * FROM account_credentials WHERE provider=? AND external_id=?').bind(provider,id).first<Credential>();
  const statements:D1PreparedStatement[]=[];
  if(old){
    const previous=await openCredential(env,old);
    statements.push(env.DB.prepare('INSERT OR IGNORE INTO account_auth_revocations VALUES(?,?,?,?)').bind(old.generation,provider,await sealAuth(env,'revoke:'+old.generation,{...previous,audience:old.audience}),Date.now()));
  }
  const gate=guard?` AND EXISTS(SELECT 1 FROM account_auth_attempts WHERE state_hash=? AND phase=? AND expires_at>?)${guard.session?' AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND member_id=? AND expires_at>?)':''}`:'';
  const gateArgs=guard?[guard.attempt.state_hash,guard.phase??'confirm',Date.now(),...(guard.session?[guard.session.token_hash,guard.session.member_id,Date.now()]:[])]:[];
  // A NOT NULL failure rolls the whole link+promotion transaction back when a concurrent grant won.
  // Columns are named so a later column (with a default) can be added before this code ships.
  statements.push(env.DB.prepare(`INSERT INTO account_credentials(provider,external_id,generation,payload,state,expires_at,refresh_started,updated_at,audience) VALUES(?,?,
    CASE WHEN COALESCE((SELECT generation FROM account_credentials WHERE provider=? AND external_id=?),'')=?${gate} THEN ? ELSE NULL END,
    ?,'active',?,NULL,?,?) ON CONFLICT(provider,external_id) DO UPDATE SET generation=excluded.generation,payload=excluded.payload,state='active',expires_at=excluded.expires_at,refresh_started=NULL,updated_at=excluded.updated_at,audience=excluded.audience`)
    .bind(provider,id,provider,id,old?.generation??'',...gateArgs,generation,await sealCredential(env,provider,id,generation,pair),pair.expiresAt,Date.now(),pair.audience??DEFAULT_PROVIDER));
  if(guard)statements.push(env.DB.prepare("UPDATE account_auth_attempts SET phase='committed' WHERE state_hash=?").bind(guard.attempt.state_hash));
  return statements;
}
async function attemptFor(c:C,state?:string):Promise<Attempt>{
  const browser=getCookie(c,FLOW);
  if(!browser)throw new HttpError(400,'auth_state_invalid');
  const query=state?'state_hash=? AND browser_hash=?':'browser_hash=?';
  const values=state?[await hash(state),await hash(browser)]:[await hash(browser)];
  const row=await c.env.DB.prepare(`SELECT * FROM account_auth_attempts WHERE ${query} AND origin=? AND expires_at>?`).bind(...values,originOf(c),Date.now()).first<Attempt>();
  if(!row||row.provider!==DEFAULT_PROVIDER||row.source_session)throw new HttpError(400,'auth_state_invalid');
  if(row.source_session){const session=await readSession(c);if(session!.token_hash!==row.source_session)throw new HttpError(401,'site_session_required');}
  return row;
}

export const accountAuthRoutes=new Hono<AuthContext>();
accountAuthRoutes.use('/auth/callback',async(c,next)=>{
  await next();
  c.header('Cache-Control','private, no-store');c.header('Referrer-Policy','no-referrer');
});
accountAuthRoutes.onError((error,c)=>{
  // Never put the request, code or error details on the failure-page URL. The
  // existing completion page can show failure without attempting redemption.
  if(routePrepareNavigation(c)){
    // Display context only: preserve the one known TWA marker, never arbitrary
    // input or anything that authorizes a handoff.
    const display=c.req.query('_hr_app')==='twa'?'?_hr_app=twa':'';
    return c.redirect('/auth/route/complete'+display+'#failed=1',302);
  }
  if(error instanceof HttpError)return c.json({error:error.message},error.status);
  return c.json({error:'auth_provider_unavailable'},503);
});
accountAuthRoutes.use('/v1/auth/*',async(c,next)=>{
  c.header('Cache-Control','private, no-store');c.header('Referrer-Policy','no-referrer');
  c.header('X-Content-Type-Options','nosniff');
  if(c.req.path==='/v1/auth/config'){await next();return;}
  const browserGrant=c.req.path==='/v1/auth/browser-grant';
  if(!browserGrant)enabled(c.env);
  originOf(c);
  if(c.req.method!=='POST'||c.req.header('Origin')!==new URL(c.req.url).origin||c.req.header('X-Hearthroom-Request')!=='1')throw new HttpError(403,'auth_origin_denied');
  if(browserGrant||ROUTE_OPERATIONS.has(c.req.path.split('/').pop()!))await limitRoute(c);
  await next();
});
accountAuthRoutes.use('/v1/auth/*',bodyLimit({maxSize:16384,onError:c=>c.json({error:'auth_input_invalid'},400)}));
accountAuthRoutes.use('/v1/auth/*',async(c,next)=>{
  if(c.req.method==='POST'){
    const body=await authBody(c),operation=c.req.path.split('/').pop()!;
    // Reject malformed transfer inputs before the durable metric middleware as well
    // as before session reads: garbage must not become a D1 write amplification path.
    if(operation==='route-start')routeOrigin(body.targetOrigin,c.env);
    if(operation==='route-issue')routeValue(body.request);
    if(operation==='route-redeem')routeValue(body.code);
  }
  await next();
});
accountAuthRoutes.use('/v1/auth/*',async(c,next)=>{
  const operation=c.req.path.split('/').pop()!;
  const measured=operation==='browser-grant'
    ? !!browserGrantIssuer(c.env)
    : c.env.AUTH_ENABLED==='true'&&['start','complete','session','token','commit','cancel','logout','disconnect',...ROUTE_OPERATIONS].includes(operation);
  if(!measured){await next();return;}
  try{await next();}finally{
    const outcome=c.res.status>=500?'unavailable':c.res.status>=400?'denied':'ok';
    try{await metric(c.env,operation,'site',outcome);}catch{console.warn('Account authorization metric unavailable');}
  }
});
accountAuthRoutes.get('/v1/auth/config',c=>{
  const managed=c.env.AUTH_ENABLED==='true';
  if(c.env.AUTH_ENABLED&&c.env.AUTH_ENABLED!=='false'&&!managed)throw new HttpError(503,'auth_configuration_unavailable');
  if(managed){enabled(c.env);originOf(c);}
  const previousProvider=origins(c.env).includes(new URL(c.req.url).origin)?previousProviderNamespace(c.env):undefined;
  const browserGrantBridge=!!browserGrantIssuer(c.env);
  if(c.env.AUTH_PROVIDER_CUTOVER_REQUIRED==='true'&&(!previousProvider||!previousApiOrigin(c.env)||(managed?!previousCredentialAudience(c.env):!browserGrantBridge))){
    throw new HttpError(503,'auth_configuration_unavailable');
  }
  return c.json({managed,...(previousProvider?{previousProvider,browserGrantBridge}:{})});
});
accountAuthRoutes.post('/v1/auth/browser-grant',async c=>{
  const issuer=browserGrantIssuer(c.env);
  if(!issuer)throw new HttpError(503,'auth_browser_grant_unavailable');
  const body=await authBody(c);
  const {kind,namespace,clientId}=body;
  if((namespace!==DEFAULT_PROVIDER&&namespace!==previousProviderNamespace(c.env))||!browserGrantValue(clientId,256)){
    throw new HttpError(400,'auth_input_invalid');
  }
  let form:Record<string,string>;
  if(kind==='refresh'&&browserGrantValue(body.refreshToken)){
    form={grant_type:'refresh_token',refresh_token:body.refreshToken};
  }else if(kind==='code'&&browserGrantValue(body.code)&&browserGrantValue(body.verifier,128)&&body.verifier.length>=43){
    form={grant_type:'authorization_code',code:body.code,code_verifier:body.verifier,redirect_uri:originOf(c)+'/auth/callback'};
  }else if(kind==='revoke'&&browserGrantValue(body.refreshToken)){
    form={token:body.refreshToken,token_type_hint:'refresh_token'};
  }else throw new HttpError(400,'auth_input_invalid');

  const response=await upstreamPost(c.env,DEFAULT_PROVIDER,kind==='revoke'?'/oauth/revoke':'/oauth/token',
    { ...form,client_id:clientId,...(kind==='revoke'?{}:{resource:issuer+'/open/v1'}) },issuer);
  if(kind==='revoke'&&response.ok)return c.body(null,204);
  const result=await response.json().catch(()=>null) as Record<string,unknown>|null;
  if((response.status===400&&result?.error==='invalid_grant')||
    ((response.status===400||response.status===401)&&result?.error==='invalid_client')){
    throw new HttpError(401,'auth_reauthorization_required');
  }
  if(!response.ok||!result||!browserGrantValue(result.access_token)||!browserGrantValue(result.refresh_token)
    ||typeof result.expires_in!=='number'||!Number.isFinite(result.expires_in)||result.expires_in<=60){
    throw new HttpError(503,'auth_provider_unavailable');
  }
  return c.json({access_token:result.access_token,refresh_token:result.refresh_token,expires_in:result.expires_in});
});
accountAuthRoutes.post('/v1/auth/route-start',async c=>{
  const session=(await readSession(c))!,body=await authBody(c);
  const source=routeOrigin(originOf(c),c.env),target=routeOrigin(body.targetOrigin,c.env);
  if(source===target)throw new HttpError(400,'auth_route_denied');
  const request=random(),browser=random(),requestHash=await hash(request);
  const results=await c.env.DB.batch([
    c.env.DB.prepare('INSERT OR IGNORE INTO account_route_families SELECT token_hash,token_hash FROM account_sessions WHERE token_hash=?').bind(session.token_hash),
    c.env.DB.prepare('DELETE FROM account_route_handoffs WHERE source_session=? AND consumed_session IS NULL').bind(session.token_hash),
    c.env.DB.prepare(`INSERT INTO account_route_handoffs(request_hash,source_session,source_browser,source_origin,target_origin,return_to,expires_at)
      SELECT ?,token_hash,?,?,?,?,? FROM account_sessions WHERE token_hash=? AND expires_at>? RETURNING request_hash`)
      .bind(requestHash,await hash(browser),source,target,routePath(body.returnTo),Date.now()+ROUTE_TTL,session.token_hash,Date.now()),
  ]);
  if(!results[2].results.length)throw new HttpError(401,'site_session_required');
  writeCookie(c,ROUTE_SOURCE,browser,ROUTE_TTL/1000);
  const url=new URL(target+'/auth/route/prepare');url.searchParams.set('request',request);
  return c.json({url:url.toString()});
});
accountAuthRoutes.use('/auth/route/prepare',async(c,next)=>{
  c.header('Cache-Control','private, no-store');c.header('Referrer-Policy','no-referrer');
  enabled(c.env);routeOrigin(originOf(c),c.env);
  await limitRoute(c);routeValue(c.req.query('request'));
  try{await next();}finally{
    // onError may have replaced an error response with a page redirect. Keep
    // the original failure outcome rather than recording the 302 as success.
    const status=c.error?(c.error instanceof HttpError?c.error.status:503):c.res.status;
    if(c.env.AUTH_ENABLED==='true')try{await metric(c.env,'route-prepare','site',status>=500?'unavailable':status>=400?'denied':'ok');}catch{console.warn('Account authorization metric unavailable');}
  }
});
accountAuthRoutes.get('/auth/route/prepare',async c=>{
  enabled(c.env);const target=routeOrigin(originOf(c),c.env),request=routeValue(c.req.query('request'));
  const existingBrowser=getCookie(c,ROUTE_TARGET);
  // Overlapping transfers to this host share a browser fence for their short TTL.
  // Rotating it on every prepare would hide earlier receipts from a later logout.
  const browser=existingBrowser&&/^[A-Za-z0-9_-]{43}$/.test(existingBrowser)?existingBrowser:random(),requestHash=await hash(request);
  const row=await c.env.DB.prepare(`UPDATE account_route_handoffs SET target_browser=?
    WHERE request_hash=? AND target_origin=? AND target_browser IS NULL AND code_hash IS NULL AND expires_at>?
      AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=source_session AND expires_at>?)
    RETURNING source_origin`).bind(await hash(browser),requestHash,target,Date.now(),Date.now()).first<{source_origin:string}>();
  if(!row)throw new HttpError(400,'auth_route_invalid');
  const source=routeOrigin(row.source_origin,c.env);
  writeCookie(c,ROUTE_TARGET,browser,ROUTE_TTL/1000);
  return c.redirect(source+'/auth/route/issue#'+new URLSearchParams({request}).toString(),302);
});
accountAuthRoutes.post('/v1/auth/route-issue',async c=>{
  const body=await authBody(c),requestHash=await hash(routeValue(body.request));
  const browser=getCookie(c,ROUTE_SOURCE),session=await readSession(c,false);
  if(!browser||!session)throw new HttpError(400,'auth_route_invalid');
  const code=random();
  const row=await c.env.DB.prepare(`UPDATE account_route_handoffs SET code_hash=?
    WHERE request_hash=? AND source_session=? AND source_browser=? AND source_origin=?
      AND target_browser IS NOT NULL AND code_hash IS NULL AND expires_at>?
      AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=source_session AND expires_at>?)
    RETURNING target_origin`).bind(await hash(code),requestHash,session.token_hash,await hash(browser),originOf(c),Date.now(),Date.now()).first<{target_origin:string}>();
  if(!row)throw new HttpError(400,'auth_route_invalid');
  const target=routeOrigin(row.target_origin,c.env);
  writeCookie(c,ROUTE_SOURCE,'',0);
  return c.json({url:target+'/auth/route/complete#'+new URLSearchParams({code}).toString()});
});
accountAuthRoutes.post('/v1/auth/route-redeem',async c=>{
  const body=await authBody(c),codeHash=await hash(routeValue(body.code)),browser=getCookie(c,ROUTE_TARGET);
  if(!browser)throw new HttpError(400,'auth_route_invalid');
  const target=routeOrigin(originOf(c),c.env),browserHash=await hash(browser);
  const row=await c.env.DB.prepare('SELECT return_to,source_origin FROM account_route_handoffs WHERE code_hash=? AND target_browser=? AND target_origin=?')
    .bind(codeHash,browserHash,target).first<{return_to:string;source_origin:string}>();
  if(!row)throw new HttpError(400,'auth_route_invalid');
  routeOrigin(row.source_origin,c.env);
  const raw=random(),sessionHash=await hash(raw),old=getCookie(c,SESSION),now=Date.now();
  // The conditional INSERT and receipt consumption are one D1 transaction. A missing,
  // revoked, reassigned or expired source cannot create a destination session, including
  // when logout races this request after its preliminary read.
  const results=await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO account_sessions
      SELECT ?,s.member_id,s.provider,s.external_id,h.target_origin,s.created_at,MIN(s.expires_at,?)
      FROM account_route_handoffs h JOIN account_sessions s ON s.token_hash=h.source_session
      WHERE h.code_hash=? AND h.target_browser=? AND h.target_origin=? AND h.consumed_session IS NULL AND h.expires_at>?
        AND EXISTS(SELECT 1 FROM members qa WHERE qa.id=s.member_id AND qa.account_class='normal')
        AND s.origin=h.source_origin AND s.provider='${DEFAULT_PROVIDER}' AND s.expires_at>? AND s.created_at>?
        AND s.member_id=COALESCE(
          (SELECT owner_member_id FROM member_connections WHERE provider=s.provider AND external_id=s.external_id),
          (SELECT member_id FROM member_identities WHERE provider=s.provider AND external_id=s.external_id))
      RETURNING expires_at`).bind(sessionHash,now+SESSION_IDLE,codeHash,browserHash,target,now,now,now-SESSION_MAX),
    c.env.DB.prepare(`INSERT INTO account_route_families
      SELECT ?,f.family_hash FROM account_route_handoffs h JOIN account_route_families f ON f.token_hash=h.source_session
      WHERE h.code_hash=? AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=?)`).bind(sessionHash,codeHash,sessionHash),
    c.env.DB.prepare('UPDATE account_route_handoffs SET consumed_session=? WHERE code_hash=? AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=?)').bind(sessionHash,codeHash,sessionHash),
    c.env.DB.prepare('DELETE FROM account_sessions WHERE token_hash=? AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=?)').bind(old?await hash(old):'',sessionHash),
  ]);
  const created=results[0].results[0] as {expires_at:number}|undefined;
  if(!created)throw new HttpError(400,'auth_route_invalid');
  writeCookie(c,SESSION,raw,Math.max(0,Math.floor((created.expires_at-now)/1000)));
  acknowledgeLogout(c, pendingLogout(c));
  // Retain the short-lived browser fence until expiry or logout, including when
  // another tab prepared a transfer while this session response was in flight.
  return c.json({ok:true,returnTo:row.return_to});
});
accountAuthRoutes.use('/v1/auth/start',async(c,next)=>{
  const body=await authBody(c);
  await next();
  c.executionCtx.waitUntil(countAuthStep(c.env,'hearthroom_start',
    {mode:body.silent===true?'silent':'interactive',locale:body.locale},c.req.raw,authFunnelError(c)));
});
accountAuthRoutes.use('/v1/auth/complete',async(c,next)=>{
  await next();
  const dimensions=c.get('authFunnel')??{mode:'unknown',locale:undefined};
  const error=authFunnelError(c);
  if(c.get('authFunnelSession')){
    c.executionCtx.waitUntil(countAuthStep(c.env,'hearthroom_callback',dimensions,c.req.raw));
    c.executionCtx.waitUntil(countAuthStep(c.env,'hearthroom_session',dimensions,c.req.raw,error));
  }else{
    c.executionCtx.waitUntil(countAuthStep(c.env,'hearthroom_callback',dimensions,c.req.raw,error));
  }
});
accountAuthRoutes.use('/v1/auth/session',async(c,next)=>{
  await next();
  const firstEntry=c.get('authFunnel');
  if(firstEntry)c.executionCtx.waitUntil(countAuthStep(c.env,'hearthroom_first_entry',firstEntry,c.req.raw,authFunnelError(c)));
});
function authFunnelError(c:C):string|undefined{
  if(c.error instanceof HttpError){
    if(c.error.message==='unknown provider')return 'provider_unsupported';
    if(c.error.message==='provider not configured')return 'provider_not_configured';
    return c.error.message;
  }
  if(c.error)return 'auth_provider_unavailable';
  return c.get('authFunnelError')??(c.res.status>=400?'other_error':undefined);
}
async function wasSignedOutOnAnotherRoute(c: C): Promise<boolean> {
  // A sibling origin cannot set our cookies. Its logout transaction records the
  // removed session so the old cookie here can still require a fresh sign-in.
  const session = getCookie(c, SESSION);
  if (!session) return false;
  return !!await c.env.DB.prepare('SELECT 1 FROM account_route_logouts WHERE token_hash=? AND expires_at>?')
    .bind(await hash(session), Date.now()).first();
}

accountAuthRoutes.post('/v1/auth/start',async c=>{
  const body=await authBody(c),provider=providerOf(body.provider,c.env),origin=originOf(c);
  if(body.linkFrom)throw new HttpError(410,'service_retired');
  const logoutGeneration = pendingLogout(c);
  const reauthenticate = !!logoutGeneration || await wasSignedOutOnAnotherRoute(c);
  if(body.silent===true&&(c.env.AUTH_SILENT_ENABLED!=='true'||reauthenticate))throw new HttpError(503,'auth_silent_not_enabled');
  const url=new URL(authorizationOrigin(c.env,provider)+'/oauth/authorize');
  const browser=random(),state=random(),stateHash=await hash(state),verifier=random();
  const clientId=await registeredClient(c,provider,origin),redirectUri=origin+'/auth/callback';
  // Keep the chosen UI language across the provider redirect and callback.
  const locale=typeof body.locale==='string'&&/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(body.locale)?body.locale:'';
  const resourceBase=apiBaseOf(c.env,provider);
  const usePreviousOrigin=resourceBase.replace(/\/$/,'')===previousApiOrigin(c.env);
  const audience=usePreviousOrigin?previousCredentialAudience(c.env):DEFAULT_PROVIDER;
  const boundResource=credentialBaseOf(c.env,provider,audience)+'/open/v1';
  const flow:Flow={verifier,clientId,redirectUri,audience,returnTo:safePath(body.returnTo),...(locale?{locale}:{}),...(body.silent===true?{silent:true}:{}),...(logoutGeneration?{logoutGeneration}:{})};
  await c.env.DB.prepare('INSERT INTO account_auth_attempts VALUES(?,?,?,?,?,?,?,?)').bind(stateHash,await hash(browser),origin,provider,null,await sealAuth(c.env,'attempt:'+stateHash,flow),'code',Date.now()+ATTEMPT_TTL).run();
  writeCookie(c,FLOW,browser,ATTEMPT_TTL/1000);
  // 玩家在這裡用的介面語言：Harbor 的登入／同意頁用它，也記成成員的語言。只收像語言標籤的值。
  url.search=new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:redirectUri,state,code_challenge:await hash(verifier),code_challenge_method:'S256',resource:boundResource,...(scopeFor(c.env,provider)?{scope:scopeFor(c.env,provider)}:{}),...(locale?{ui_locales:locale}:{})}).toString();
  if(flow.silent)url.searchParams.set('prompt','none');
  else if(reauthenticate)url.searchParams.set('prompt','login');
  return c.json({url:url.toString()});
});
accountAuthRoutes.post('/v1/auth/complete',async c=>{
  const body=await authBody(c);
  if(typeof body.state!=='string'||body.state.length>128)throw new HttpError(400,'auth_state_invalid');
  const a=await attemptFor(c,body.state);
  const flow=await openAuth<Flow>(c.env,'attempt:'+a.state_hash,a.payload);
  c.set('authFunnel',{mode:flow.silent?'silent':'interactive',locale:flow.locale});
  if(body.error!==undefined){
    if(!flow.silent||typeof body.error!=='string'||!SILENT_ERRORS.has(body.error)||body.code!==undefined)throw new HttpError(400,'auth_state_invalid');
    const ended=await c.env.DB.prepare("DELETE FROM account_auth_attempts WHERE state_hash=? AND phase='code' AND expires_at>? RETURNING state_hash").bind(a.state_hash,Date.now()).first();
    if(!ended)throw new HttpError(400,'auth_state_invalid');
    writeCookie(c,FLOW,'',0);
    c.set('authFunnelError',body.error);
    await metric(c.env,'silent','site',body.error);
    return c.json({silent:true,authenticated:false,error:body.error,returnTo:flow.returnTo});
  }
  if(typeof body.code!=='string'||!body.code||body.code.length>4096)throw new HttpError(400,'auth_state_invalid');
  const consumed=await c.env.DB.prepare("UPDATE account_auth_attempts SET phase='exchanging' WHERE state_hash=? AND phase='code' RETURNING state_hash").bind(a.state_hash).first();
  if(!consumed)throw new HttpError(400,'auth_state_invalid');
  const pair=await exchange(c.env,a.provider,flow.clientId,{grant_type:'authorization_code',code:body.code,redirect_uri:flow.redirectUri,code_verifier:flow.verifier},flow.audience);
  c.set('authFunnelSession',true);
  const stored=await c.env.DB.prepare("UPDATE account_auth_attempts SET payload=? WHERE state_hash=? AND phase='exchanging' RETURNING state_hash").bind(await sealAuth(c.env,'attempt:'+a.state_hash,{...flow,pair}),a.state_hash).first();
  if(!stored){await queueRevocation(c.env,a.provider,pair,a.state_hash);throw new HttpError(400,'auth_state_invalid');}
  const me=await upstream.fetchMe(c.env,pair.accessToken,a.provider);
  if(!Number.isSafeInteger(me.accountNumId)||me.accountNumId<=0)throw new HttpError(503,'auth_provider_unavailable');
  if(isQABrowser(c.env)&&me.accountClass!=='test')throw new HttpError(403,'auth_connection_denied');
  if(me.accountClass==='test')c.env=excludeQABrowser(c.env);
  if(a.source_session){
    const session=await readSession(c);
    const sourceClass=await c.env.DB.prepare('SELECT account_class FROM members WHERE id=?').bind(session!.member_id).first<{account_class:string}>();
    if(me.accountClass==='test'||sourceClass?.account_class==='test')throw new HttpError(403,'auth_connection_denied');
    if(session!.token_hash!==a.source_session)throw new HttpError(401,'site_session_required');
    const confirmed=await c.env.DB.prepare("UPDATE account_auth_attempts SET phase='confirm',payload=? WHERE state_hash=? AND phase='exchanging' AND expires_at>? RETURNING state_hash").bind(await sealAuth(c.env,'attempt:'+a.state_hash,{...flow,pair,externalId:me.accountNumId}),a.state_hash,Date.now()).first();
    if(!confirmed)throw new HttpError(400,'auth_state_invalid');
  }else{
    // Silent authorization only restores an existing community member. Even a provider
    // regression returning a code for a new account must not create a member here.
    const existing=flow.silent?await connectedMemberId(c.env.DB,a.provider,me.accountNumId):null;
    if(flow.silent&&!existing){
      await queueRevocation(c.env,a.provider,pair,a.state_hash);
      await c.env.DB.prepare("DELETE FROM account_auth_attempts WHERE state_hash=? AND phase='exchanging'").bind(a.state_hash).run();
      writeCookie(c,FLOW,'',0);
      c.set('authFunnelError','consent_required');
      await metric(c.env,'silent','site','consent_required');
      return c.json({silent:true,authenticated:false,error:'consent_required',returnTo:flow.returnTo});
    }
    const member=await resolveMember(c.env.DB,a.provider,me.accountNumId,Date.now(),me);
    // Persist before releasing the bearer token: callback requests may race the
    // first profile/session read, and their browser language is not the UI choice.
    const defaults=countryRegionDefaults(c.req);
    await initializeCountryRegion(c.env.DB,member,defaults.country,flow.locale||defaults.locale);
    const raw=random(),sessionHash=await hash(raw),old=getCookie(c,SESSION);
    const statements=await credentialStatements(c.env,a.provider,me.accountNumId,pair,{attempt:a,phase:'exchanging'});
    if(me.accountClass==='test')statements.push(c.env.DB.prepare('INSERT INTO qa_session_generation(token_hash,test_generation) VALUES(?,?)').bind(sessionHash,me.testGeneration));
    statements.push(
      c.env.DB.prepare('DELETE FROM account_sessions WHERE token_hash=?').bind(old?await hash(old):''),
      c.env.DB.prepare('INSERT INTO account_sessions VALUES(?,?,?,?,?,?,?)').bind(sessionHash,member,a.provider,String(me.accountNumId),originOf(c),Date.now(),Date.now()+SESSION_IDLE),
      c.env.DB.prepare('UPDATE account_auth_attempts SET payload=? WHERE state_hash=?').bind(await sealAuth(c.env,'attempt:'+a.state_hash,{...flow,pair,resultSession:sessionHash}),a.state_hash),
    );
    try{await c.env.DB.batch(statements);}catch{throw new HttpError(400,'auth_state_invalid');}
    if(getCookie(c,RETIRED_GUEST_ADULT_COOKIE))writeCookie(c,RETIRED_GUEST_ADULT_COOKIE,'',0);
    // 本站的顯示名稱跟 Harbor 的暱稱對不上就寫回去；舊授權沒有 profile.write 會被拒，重新授權後才補得上。
    if(a.provider===DEFAULT_PROVIDER){
      const shown=await c.env.DB.prepare('SELECT display_name FROM members WHERE id=?').bind(member).first<{display_name:string|null}>();
      const name=shown?.display_name?.trim();
      if(name&&name!==(me.nickName??'').trim())syncNickname(c,pair.accessToken,name);
    }
    writeCookie(c,SESSION,raw,SESSION_IDLE/1000);
    acknowledgeLogout(c, flow.logoutGeneration);
    // Keep the receipt cookie until expiry: a concurrent logout must also invalidate this session.
  }
  if(flow.silent)await metric(c.env,'silent','site','granted');
  return c.json({token:publicPair(pair),provider:a.provider,returnTo:flow.returnTo,...(flow.linkFrom?{linkFrom:flow.linkFrom}:{}),...(flow.silent?{silent:true,authenticated:true}:{})});
});
accountAuthRoutes.post('/v1/auth/commit',async c=>{
  const a=await attemptFor(c);
  if(a.phase!=='committed')throw new HttpError(409,'auth_confirmation_required');
  writeCookie(c,FLOW,'',0);return c.json({ok:true});
});
async function cancelAttempt(c:C,logout=false,callbackError?:string){
  const browser=getCookie(c,FLOW);
  if(browser){
    // Fence first and retain the encrypted snapshot until revocation is durably queued.
    const a=await c.env.DB.prepare("UPDATE account_auth_attempts SET phase=CASE WHEN phase IN ('committed','closed') THEN 'closed' ELSE 'cancelled' END WHERE browser_hash=? AND origin=? RETURNING *").bind(await hash(browser),originOf(c)).first<Attempt>();
    if(a){
      const f=await openAuth<Flow>(c.env,'attempt:'+a.state_hash,a.payload);
      if(f.pair&&a.phase==='cancelled')await queueRevocation(c.env,a.provider,f.pair,a.state_hash);
      if(logout&&f.resultSession)await c.env.DB.prepare('DELETE FROM account_sessions WHERE token_hash=?').bind(f.resultSession).run();
      const ended=await c.env.DB.prepare("DELETE FROM account_auth_attempts WHERE state_hash=? AND phase IN ('closed','cancelled')").bind(a.state_hash).run();
      if(callbackError&&ended.meta.changes===1)c.executionCtx.waitUntil(countAuthStep(c.env,'hearthroom_callback',
        {mode:f.silent?'silent':'interactive',locale:f.locale},c.req.raw,callbackError));
    }
  }
  writeCookie(c,FLOW,'',0);
}
accountAuthRoutes.post('/v1/auth/cancel',async c=>{
  const {callbackError}=await authBody(c);
  await cancelAttempt(c,false,typeof callbackError==='string'?(callbackError==='access_denied'?callbackError:'other_error'):undefined);
  return c.json({ok:true});
});
// Older clients can still read the disabled state during a rollout.
accountAuthRoutes.post('/v1/auth/adult',async c=>{
  const body=await authBody(c);
  if(typeof body.showNsfw==='boolean'){
    try{await metric(c.env,'adult','guest','login_required');}catch{console.warn('Guest adult metric unavailable');}
    throw new HttpError(401,'site_session_required');
  }
  return c.json({showNsfw:false,ageVerified:false,adultConsent:false});
});
async function issueToken(c:C,session:Session,provider:ProviderId,externalId:number){
  const pair=await delegatedAccess(c,provider,externalId,session.member_id);
  // Logout may have completed while the provider was rotating its token.
  // Recheck membership and generation after the network wait; never release another account's token.
  const [alive,owner]=await Promise.all([
    c.env.DB.prepare('SELECT 1 FROM account_sessions WHERE token_hash=? AND expires_at>?').bind(session.token_hash,Date.now()).first(),
    connectedMemberId(c.env.DB,provider,externalId),
  ]);
  if(!alive)throw new HttpError(401,'site_session_required');
  if(owner!==session.member_id)throw new HttpError(403,'auth_connection_denied');
  return pair;
}
accountAuthRoutes.post('/v1/auth/session',async c=>{
  const started=Date.now(),phases:string[]=[];
  const session=(await readSession(c))!,body=await authBody(c);
  if(body.firstEntry==='interactive'||body.firstEntry==='silent'){
    c.set('authFunnel',{mode:body.firstEntry,locale:c.req.header('language')});
  }
  phases.push(`session;dur=${Date.now()-started}`);
  // 前端要求時把授權一起帶回：開頁本來是 session 回來才去要 token，兩趟往返串在一起。
  // 換不到授權（供應商那邊斷了）不影響本站 session，token 就是 null，前端照舊處理。
  // 換不到授權（供應商斷線、要重新授權）一律回 null：本站 session 不能因此失敗，否則前端會把人當成登出。
  const tokenFor=async(provider:string,externalId:number)=>{
    try{return await issueToken(c,session,providerOf(provider,c.env),externalId);}
    catch{return null;}
  };
  // 成員資料、審核人身分、授權三件事同時問。授權先用 session 上的身分開始換；
  // 成員資料回來後選出的身分若不是它（極少見：前端指定了別的供應商），再用選出的那個重換。
  const guess=body.token===true?tokenFor(session.provider,Number(session.external_id)):null;
  guess?.catch(()=>{});
  const [profile,role,family]=await Promise.all([
    memberProfile(c.env.DB,session.member_id,countryRegionDefaults(c.req)),reviewerRole(c.env.DB,session.member_id),
    c.env.DB.prepare(`SELECT DISTINCT s.origin FROM account_sessions s JOIN account_route_families f ON f.token_hash=s.token_hash
      WHERE f.family_hash=(SELECT family_hash FROM account_route_families WHERE token_hash=?)
        AND s.member_id=? AND s.origin<>? AND s.expires_at>? AND s.created_at>?`)
      .bind(session.token_hash,session.member_id,originOf(c),Date.now(),Date.now()-SESSION_MAX).all<{origin:string}>(),
  ]);
  const otherLines=HANDOFF_ROUTE_ORIGINS.filter(o=>o!==pairedOrigin(originOf(c))&&origins(c.env).includes(o)&&family.results.some(row=>row.origin===o));
  phases.push(`profile;dur=${Date.now()-started}`);
  const selected=profile!.identities.find(i=>i.provider===body.provider)??profile!.identities.find(i=>i.provider===session.provider);
  if(!selected)throw new HttpError(401,'site_session_required');
  let token:{accessToken:string;expiresAt:number}|null|undefined;
  if(guess){
    token=selected.provider===session.provider&&selected.externalId===Number(session.external_id)?await guess:await tokenFor(selected.provider,selected.externalId);
    phases.push(`token;dur=${Date.now()-started}`);
  }
  // 各段耗時（從請求開始算的毫秒數，不含任何資料），給量測開頁用。
  c.header('Server-Timing',phases.join(', '));
  const forClient = (provider: string) => responseProvider(provider,body.provider);
  const identities = profile!.identities.map(identity=>({...identity,provider:forClient(identity.provider)}));
  return c.json({provider:forClient(selected.provider),me:{accountNumId:selected.externalId,nickName:profile!.displayName,avatar:profile!.avatarUrl},profile:{...profile!,identities,reviewer:role!==null,reviewerRole:role},otherLines,...(token===undefined?{}:{token})});
});
accountAuthRoutes.post('/v1/auth/token',async c=>{
  const session=(await readSession(c))!,body=await authBody(c),provider=providerOf(body.provider,c.env);
  const profile=await memberProfile(c.env.DB,session.member_id),identity=profile?.identities.find(i=>i.provider===provider);
  if(!identity)throw new HttpError(403,'auth_connection_denied');
  return c.json(await issueToken(c,session,provider,identity.externalId));
});
accountAuthRoutes.post('/v1/auth/logout',async c=>{
  const body=await authBody(c),session=body.allRoutes===true?await readSession(c,false):null;
  const targetBrowser=getCookie(c,ROUTE_TARGET);
  if(targetBrowser){
    const targetHash=await hash(targetBrowser),origin=originOf(c);
    // Fence both transaction orders: logout first removes the handoff so a queued
    // redemption cannot insert; redemption first leaves its receipt so logout can
    // delete that new session even before its Set-Cookie reaches this browser.
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM account_sessions WHERE token_hash IN (SELECT consumed_session FROM account_route_handoffs WHERE target_origin=? AND target_browser=?)').bind(origin,targetHash),
      c.env.DB.prepare('DELETE FROM account_route_handoffs WHERE target_origin=? AND target_browser=?').bind(origin,targetHash),
    ]);
  }
  await cancelAttempt(c,true);
  const raw=getCookie(c,SESSION);
  if(session)await c.env.DB.batch([
    c.env.DB.prepare(`INSERT OR IGNORE INTO account_route_logouts (token_hash, expires_at)
      SELECT s.token_hash, MIN(?,s.created_at+?) FROM account_route_families f
      JOIN account_sessions s ON s.token_hash=f.token_hash
      WHERE f.family_hash=(SELECT family_hash FROM account_route_families WHERE token_hash=?)
        AND s.origin<>? AND s.created_at>?`)
      .bind(Date.now()+SESSION_IDLE,SESSION_MAX,session.token_hash,originOf(c),Date.now()-SESSION_MAX),
    c.env.DB.prepare(`DELETE FROM account_route_handoffs WHERE source_session IN (
      SELECT token_hash FROM account_route_families WHERE family_hash=COALESCE((SELECT family_hash FROM account_route_families WHERE token_hash=?),?))`)
      .bind(session.token_hash,session.token_hash),
    c.env.DB.prepare(`DELETE FROM account_sessions WHERE token_hash IN (
      SELECT token_hash FROM account_route_families WHERE family_hash=COALESCE((SELECT family_hash FROM account_route_families WHERE token_hash=?),?))`)
      .bind(session.token_hash,session.token_hash),
  ]);
  if(raw){
    const token=await hash(raw),pair=pairedOrigin(originOf(c));
    // 主站與它的 device. 對使用者是同一個站：一邊登出，另一邊帶過去的登入也結束。
    if(pair)await c.env.DB.batch([
      c.env.DB.prepare(`INSERT OR IGNORE INTO account_route_logouts (token_hash, expires_at)
        SELECT s.token_hash, MIN(?,s.created_at+?) FROM account_route_families f JOIN account_sessions s ON s.token_hash=f.token_hash
        WHERE f.family_hash=(SELECT family_hash FROM account_route_families WHERE token_hash=?) AND s.origin=?`)
        .bind(Date.now()+SESSION_IDLE,SESSION_MAX,token,pair),
      c.env.DB.prepare(`DELETE FROM account_sessions WHERE origin=? AND token_hash IN (
        SELECT token_hash FROM account_route_families WHERE family_hash=(SELECT family_hash FROM account_route_families WHERE token_hash=?))`)
        .bind(pair,token),
    ]);
    await c.env.DB.prepare('DELETE FROM account_sessions WHERE token_hash=?').bind(token).run();
  }
  writeCookie(c,ROUTE_SOURCE,'',0);writeCookie(c,ROUTE_TARGET,'',0);
  writeCookie(c,REAUTH,random(),SESSION_MAX/1000);
  writeCookie(c,SESSION,'',0);return c.json({ok:true});
});
accountAuthRoutes.post('/v1/auth/disconnect',async c=>{
  const session=(await readSession(c))!,body=await authBody(c),provider=providerOf(body.provider,c.env);
  const profile=await memberProfile(c.env.DB,session.member_id),identity=profile?.identities.find(i=>i.provider===provider);
  if(!identity)throw new HttpError(403,'auth_connection_denied');
  const row=await c.env.DB.prepare('SELECT * FROM account_credentials WHERE provider=? AND external_id=?').bind(provider,String(identity.externalId)).first<Credential>();
  let pending=false;
  if(row){
    const pair=await openCredential(c.env,row);
    // Queue first; an interrupted request is still revoked by maintenance, with generation isolation.
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT OR IGNORE INTO account_auth_revocations VALUES(?,?,?,?)').bind(row.generation,provider,await sealAuth(c.env,'revoke:'+row.generation,{...pair,audience:row.audience}),Date.now()),
      c.env.DB.prepare("UPDATE account_credentials SET state='revoked' WHERE generation=?").bind(row.generation),
    ]);
    pending=!await revokeQueued(c.env,row.generation);
  }
  return c.json({ok:true,pending});
});
async function revokeQueued(env:Env,generation:string):Promise<boolean>{
  const row=await env.DB.prepare('SELECT * FROM account_auth_revocations WHERE generation=?').bind(generation).first<{provider:ProviderId;payload:string}>();
  if(!row)return true;
  try{
    const pair=await openAuth<Pair>(env,'revoke:'+generation,row.payload);
    const issuer=apiBaseOf(env,row.provider).replace(/\/$/,'');
    const response=await upstreamPost(env,row.provider,'/oauth/revoke',{token:pair.refreshToken,client_id:pair.clientId},issuer);
    if(!response.ok)throw new Error();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM account_auth_revocations WHERE generation=?').bind(generation),
      env.DB.prepare("DELETE FROM account_credentials WHERE generation=? AND state='revoked'").bind(generation),
    ]);
    return true;
  }catch{
    await env.DB.prepare('UPDATE account_auth_revocations SET retry_at=? WHERE generation=?').bind(Date.now()+60000,generation).run();
    return false;
  }
}
export async function accountAuthMaintenance(env:Env){
  if(!env.AUTH_KEYRING)return;
  const expired=await env.DB.prepare(`UPDATE account_auth_attempts SET phase=CASE WHEN phase IN ('committed','closed') THEN 'closed' ELSE 'cancelled' END WHERE state_hash IN (SELECT state_hash FROM account_auth_attempts WHERE provider='${DEFAULT_PROVIDER}' AND expires_at<=? ORDER BY expires_at LIMIT 50) RETURNING *`).bind(Date.now()).all<Attempt>();
  for(const a of expired.results){
    const flow=await openAuth<Flow>(env,'attempt:'+a.state_hash,a.payload);
    if(flow.pair&&a.phase==='cancelled')await queueRevocation(env,a.provider,flow.pair,a.state_hash);
    await env.DB.prepare("DELETE FROM account_auth_attempts WHERE state_hash=? AND phase IN ('closed','cancelled')").bind(a.state_hash).run();
  }
  const jobs=await env.DB.prepare(`SELECT generation FROM account_auth_revocations WHERE provider='${DEFAULT_PROVIDER}' AND retry_at<=? ORDER BY retry_at LIMIT 50`).bind(Date.now()).all<{generation:string}>();
  for(const job of jobs.results)await revokeQueued(env,job.generation);
  await env.DB.prepare('DELETE FROM account_sessions WHERE expires_at<=? OR created_at<=?').bind(Date.now(),Date.now()-SESSION_MAX).run();
  await env.DB.prepare('DELETE FROM account_route_handoffs WHERE expires_at<=?').bind(Date.now()).run();
  await env.DB.prepare(`DELETE FROM account_route_logouts WHERE token_hash IN (
    SELECT token_hash FROM account_route_logouts WHERE expires_at<=? ORDER BY expires_at LIMIT 500)`)
    .bind(Date.now()).run();
  await env.DB.prepare('DELETE FROM account_route_families WHERE NOT EXISTS(SELECT 1 FROM account_sessions s WHERE s.token_hash=account_route_families.token_hash)').run();
  await metric(env,'cleanup','site','ok');
}
accountAuthRoutes.get('/internal/auth/metrics',async c=>{
  if(!c.env.AUTH_METRICS_SECRET||c.req.header('Authorization')!==`Bearer ${c.env.AUTH_METRICS_SECRET}`)throw new HttpError(401,'unauthorized');
  await flushMetrics(c.env.DB, { force: true, scrape: true });
  const rows=await c.env.DB.prepare('SELECT * FROM account_auth_metrics').all<{operation:string;provider:string;outcome:string;value:number}>();
  const metrics=['# TYPE hearthroom_auth_operations_total counter'];
  const refreshes=['# TYPE hearthroom_oauth_refresh_upstream_total counter'];
  for(const row of rows.results){
    if(row.operation===REFRESH_UPSTREAM){
      const [audience,result]=row.outcome.split(':');
      refreshes.push(`hearthroom_oauth_refresh_upstream_total{target="${row.provider}",audience="${audience}",result="${result}"} ${row.value}`);
    }else{
      metrics.push(`hearthroom_auth_operations_total{operation="${row.operation}",provider="${row.provider}",outcome="${row.outcome}"} ${row.value}`);
    }
  }
  c.header('Cache-Control','no-store');
  return c.text([...metrics,...refreshes,''].join('\n'));
});

/** Internal operator reuse of the same fenced credential refresh; never an HTTP token export. */
/** 背景寫回暱稱，不擋回應；結果記進 hearthroom_auth_operations_total{operation="nickname_sync"}。 */
export function syncNickname(c:{env:Env;executionCtx:Waiter},token:string,name:string){
  const done=upstream.setNickname(c.env,token,DEFAULT_PROVIDER,name).then(outcome=>metric(c.env,'nickname_sync',DEFAULT_PROVIDER,outcome)).catch(()=>{});
  try{c.executionCtx.waitUntil(done);}catch{/* 沒有執行環境（測試）就讓它自己跑完 */}
}

/** Arkolink accepts the saved client and validates the allowed audience pair. */
function credentialTarget(env:Env,base:string,from:CredentialAudience):CredentialAudience{
  if(base!==ARKOLINK_OPEN_API)return from;
  if(from!==DEFAULT_PROVIDER&&from!==previousCredentialAudience(env))throw new HttpError(503,'auth_configuration_unavailable');
  return DEFAULT_PROVIDER;
}
/** 只有固定客戶端的登入能在兩個品牌主機間換（Provider 只讓它換）。 */
function movableClient(env:Env,provider:ProviderId,clientId:string):boolean{
  const fixed=provider===DEFAULT_PROVIDER?configuredOAuthClient(env):'';
  return fixed!==''&&clientId===fixed;
}
/** 批次換發一筆的結果；分類見 credential-move.ts。 */
export type MoveOutcome='moved'|'other_client'|'busy'|'lost'|'invalid_grant'|'client_error'|'ambiguous';
/**
 * 批次換發：把一份還在 Harbor audience 的登入提早換到 Arkolink。跟自然續期用同一把認領鎖，搶不到就跳過，
 * 不會兩邊同時拿同一顆 refresh token 去換（那會觸發重放撤族）。失敗一律放鎖、原列不動，留給自然續期；
 * 從不刪列、從不標 uncertain。沒拿到回應時 refresh token 可能已被用掉，回 ambiguous 交給呼叫端暫停整批。
 */
export async function moveCredentialAudience(env:Env,row:Credential):Promise<MoveOutcome>{
  const id=row.external_id;
  const previousAudience=previousCredentialAudience(env);
  if(!previousAudience||row.audience!==previousAudience)return 'busy';
  const pair=await openCredential(env,row);
  if(!movableClient(env,DEFAULT_PROVIDER,pair.clientId))return 'other_client';
  const claimed=await env.DB.prepare(`UPDATE account_credentials SET refresh_started=? WHERE provider='${DEFAULT_PROVIDER}' AND external_id=? AND generation=? AND state='active' AND audience=? AND refresh_started IS NULL AND expires_at=? RETURNING generation`).bind(Date.now(),id,row.generation,previousAudience,row.expires_at).first();
  if(!claimed)return 'busy';
  const release=()=>env.DB.prepare(`UPDATE account_credentials SET refresh_started=NULL WHERE provider='${DEFAULT_PROVIDER}' AND external_id=? AND generation=? AND audience=?`).bind(id,row.generation,previousAudience).run();
  let next:Pair;
  try{next=await refreshExchange(env,DEFAULT_PROVIDER,pair,previousAudience,DEFAULT_PROVIDER,credentialBaseOf(env,DEFAULT_PROVIDER,DEFAULT_PROVIDER).replace(/\/$/,''));}
  catch(e){
    await release();
    // 只有明確的拒絕（invalid_grant、其他 4xx）確定沒用掉 refresh token。5xx 可能是閘道在供應商提交之後才失敗，
    // 跟沒拿到回應一樣當成 ambiguous。
    if(e instanceof ProviderAnswerError)return e.answer==='client'?'client_error':'ambiguous';
    if(e instanceof HttpError&&e.status===401)return 'invalid_grant';
    return 'ambiguous';
  }
  const saved=await env.DB.prepare(`UPDATE account_credentials SET payload=?,expires_at=?,audience='arkolink',refresh_started=NULL,updated_at=? WHERE provider='${DEFAULT_PROVIDER}' AND external_id=? AND generation=? AND state='active' RETURNING generation`).bind(await sealCredential(env,row.provider,id,row.generation,next),next.expiresAt,Date.now(),id,row.generation).first();
  if(!saved){await queueRevocation(env,DEFAULT_PROVIDER,next,random());return 'lost';}
  return 'moved';
}
/** 一次換發最久要多久；認領超過這個時間還沒放掉，就當那個請求已經死了。 */
const REFRESH_CLAIM_MS=30_000;
/** 別的請求正在換發時，隔多久再看一次（共 2.5 秒；換發通常不到半秒）。等完還沒好才回 503。 */
const REFRESH_WAITS_MS=[250,500,750,1000];
/**
 * 換一份新憑證並存檔。認領、換發、存檔（或標成 uncertain）必須一次做完：中途停掉，這一列就永遠停在
 * 「換發中」，玩家 30 秒後會被登出。所以呼叫端要把整個 promise 交給 waitUntil（見 delegatedAccess）。
 */
async function refreshCredential(env:Env,provider:ProviderId,id:string,row:Credential,pair:Pair):Promise<{row:Credential;pair:Pair}>{
  const base=apiBaseOf(env,provider).replace(/\/$/,'');
  // 這一列可能是複本上的舊版（讀取複寫，見 d1-session.ts）：別的請求也許已經換發過了。
  // 拿著舊的 refresh token 去換會被供應商拒絕，下面的 denied 分支就會把整份授權刪掉。
  // 所以認領時連 expires_at 一起比對——主庫上的已經不是我們讀到的那份，就認領不到；
  // 認領寫過主庫之後，同一個工作階段再讀一定是最新的，那份還有效就直接用。
  const claim=async(r:Credential)=>{
    // Validate the saved audience before claiming the single-use grant.
    credentialTarget(env,base,r.audience);
    return !!await env.DB.prepare("UPDATE account_credentials SET refresh_started=? WHERE provider=? AND external_id=? AND generation=? AND state='active' AND refresh_started IS NULL AND expires_at=? RETURNING generation").bind(Date.now(),provider,id,r.generation,r.expires_at).first();
  };
  for(let turn=0;!await claim(row);turn++){
    // 認領不到的那次寫入已經問過主庫，這裡讀到的不會比它舊。只讀不寫地等，複本可能一直是舊的。
    const fresh=await env.DB.prepare('SELECT * FROM account_credentials WHERE provider=? AND external_id=?').bind(provider,id).first<Credential>();
    if(!fresh||fresh.state==='revoked'||fresh.state==='uncertain')throw new HttpError(401,'auth_reauthorization_required');
    // 認領超過換發的時限還沒放掉：那個請求死在半路，跟 uncertain 一樣不知道 refresh token 用掉沒。
    if(fresh.refresh_started!==null&&Date.now()-fresh.refresh_started>REFRESH_CLAIM_MS){
      await metric(env,'refresh',provider,'abandoned');
      throw new HttpError(401,'auth_reauthorization_required');
    }
    if(fresh.state!=='active'||fresh.generation!==row.generation)throw new HttpError(503,'auth_provider_unavailable');
    if(fresh.refresh_started===null){
      row=fresh;
      pair=await openCredential(env,row);
      if(pair.expiresAt>Date.now())return {row,pair};
    }
    const wait=REFRESH_WAITS_MS[turn];
    if(wait===undefined)throw new HttpError(503,'auth_provider_unavailable');
    // 沒人在換、只是手上那份舊了：不必等，直接用剛讀到的去認領。
    if(fresh.refresh_started!==null)await new Promise(r=>setTimeout(r,wait));
  }
  const from=row.audience;
  const audience=credentialTarget(env,base,from);
  try{
    pair=await refreshExchange(env,provider,pair,from,audience,base);
    const saved=await env.DB.prepare("UPDATE account_credentials SET payload=?,expires_at=?,audience=?,refresh_started=NULL,updated_at=? WHERE provider=? AND external_id=? AND generation=? AND state='active' RETURNING generation").bind(await sealCredential(env,row.provider,id,row.generation,pair),pair.expiresAt,audience,Date.now(),provider,id,row.generation).first();
    if(!saved){await queueRevocation(env,provider,pair,random());throw new HttpError(401,'auth_reauthorization_required');}
    await metric(env,'refresh',provider,'ok');
    if(audience!==from)await metric(env,'audience_move',provider,audience);
    return {row,pair};
  }catch(e){
    const denied=e instanceof HttpError&&e.status===401;
    const refusedMove=audience!==from&&e instanceof InvalidGrantError;
    // The Provider uses the same response for invalid, replayed and
    // ineligible grants. Preserve the sealed row and fence off retries.
    if(denied&&!refusedMove)await env.DB.prepare('DELETE FROM account_credentials WHERE generation=?').bind(row.generation).run();
    else await env.DB.prepare("UPDATE account_credentials SET state='uncertain' WHERE generation=? AND state='active'").bind(row.generation).run();
    if(refusedMove)await metric(env,'audience_move',provider,'refused');
    await metric(env,'refresh',provider,denied?'denied':'unavailable');throw e;
  }
}
export async function delegatedAccess(c:{env:Env;executionCtx?:Waiter},provider:ProviderId,externalId:number,memberId:string){
  const env=c.env,id=String(externalId);
  // 兩件互不相依的讀取同時問，少一趟往返。
  const [owner,first]=await Promise.all([
    connectedMemberId(env.DB,provider,externalId),
    env.DB.prepare('SELECT * FROM account_credentials WHERE provider=? AND external_id=?').bind(provider,id).first<Credential>(),
  ]);
  if(owner!==memberId)throw new HttpError(403,'auth_connection_denied');
  let row=first;
  // uncertain：上一次換發送出去了卻沒拿到回應，refresh token 可能已被用掉，不能重放；它自己也好不了，
  // 所以直接要求重新授權，而不是回一個看起來會好、其實永遠 503 的錯誤。
  if(!row||row.state==='revoked'||row.state==='uncertain')throw new HttpError(401,'auth_reauthorization_required');
  if(row.state!=='active')throw new HttpError(503,'auth_provider_unavailable');
  let pair=await openCredential(env,row);
  // 「換發中」只會出現在已過期的那份上。複本可能停在別人換到一半的時候，主庫其實早就換好了：
  // 交給 refreshCredential 的認領去問主庫。
  if(row.refresh_started!==null&&pair.expiresAt>Date.now())throw new HttpError(503,'auth_provider_unavailable');
  if(pair.expiresAt<=Date.now()){
    const work=refreshCredential(env,provider,id,row,pair);
    // 玩家切走或關頁會中斷這個請求；登記之後，換發仍會跑完並存檔。
    try{c.executionCtx?.waitUntil(work.catch(()=>{}));}catch{/* 沒有執行環境（測試）就讓它自己跑完 */}
    ({row,pair}=await work);
  }
  const [ownerAfter,stillValid]=await Promise.all([
    connectedMemberId(env.DB,provider,externalId),
    env.DB.prepare("SELECT 1 FROM account_credentials WHERE provider=? AND external_id=? AND generation=? AND state='active'").bind(provider,id,row.generation).first(),
  ]);
  if(ownerAfter!==memberId)throw new HttpError(403,'auth_connection_denied');
  if(!stillValid)throw new HttpError(401,'auth_reauthorization_required');
  if(testAccountsEnabled(env)){
   const local=await env.DB.prepare('SELECT account_class,test_generation FROM members WHERE id=?').bind(memberId).first<{account_class:string;test_generation:number}>();
   const me=await upstream.fetchMe(env,pair.accessToken,provider);
   if(!local||me.accountNumId!==externalId||local.account_class!==(me.accountClass??'normal')||(local.account_class==='test'&&local.test_generation!==me.testGeneration))throw new HttpError(403,'auth_connection_denied');
  }
  return publicPair(pair);
}
