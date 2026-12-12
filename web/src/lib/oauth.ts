import { managedAuth, isManagedAuth, authRequest, managedToken, rememberManaged, restoreManaged, dropManagedToken, forgetManaged, managedLogout, rememberLoginLanguage } from './managed-auth';
import { safeReturnTo } from './login-return';
import { takeSilentFlow } from './silent-login';
import { readCredential, writeCredential, removeCredential, scopedStorageKeys } from './credential-store';
import { oauthTransportBaseOf, oauthBaseOf, currentProvider, providerFromAlias, scopeOf, type ProviderId } from "./provider";
import { track } from "./track";
import { i18n } from "./i18n";
import { SITE } from "./site";
import { hasBrowserGrantBridge, previousProviderNamespace } from "./provider-compatibility";

/**
 * Authorization Code + PKCE。
 *
 * 這是個瀏覽器應用，屬於 public client：沒有 client secret，也不能有——原始碼是公開的。
 * 安全性靠 PKCE 與 redirect_uri 比對，不靠藏密鑰。
 *
 * 託管模式由 Worker 保存 client_id、PKCE 與長期授權；前端只取得短期 access token。
 * 未啟用託管的自架部署保留以下動態註冊及本機憑證相容流程。
 */

const STORE = {
  client: "hearthroom.oauth.client",
  verifier: "hearthroom.oauth.verifier",
  state: "hearthroom.oauth.state",
  refresh: "hearthroom.oauth.refresh",
  access: "hearthroom.oauth.access",
  grantClient: "hearthroom.oauth.grant_client",
  issuer: "hearthroom.oauth.issuer",
  uncertain: "hearthroom.oauth.refresh_uncertain",
  returnTo: "hearthroom.oauth.return_to",
  completedReturn: "hearthroom.oauth.completed_return",
} as const;

const COMPLETED_RETURN_TTL_MS = 10 * 60 * 1000;

const redirectUri = () => `${location.origin}/auth/callback`;

/** 這些錯誤會直接顯示給使用者。檔案在 Vue 元件外，所以用 global 而不是 useI18n()。 */
const t = (key: string, named?: Record<string, unknown>) =>
  named ? i18n.global.t(key, named) : i18n.global.t(key);

function randomString(bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** 範圍字串壓成一小段可當 key 的字：內容一樣就是同一顆 client，不同就各存各的。 */
function scopeTag(scope: string): string {
  return scope.split(/\s+/).filter(Boolean).sort().join(",");
}

function scopedClient(namespace: string, provider: ProviderId): string | null {
  const scope = scopeTag(scopeOf(provider));
  return localStorage.getItem(`${STORE.client}.${namespace}${scope ? `.${scope}` : ""}`);
}

async function clientId(provider:ProviderId=currentProvider()): Promise<string> {
  // 客戶端是在供應商那邊註冊的，一家一組；共用一組等於拿 A 家的 client 去 B 家換 token。
  // 範圍也算進識別：註冊時登記的範圍就是這顆 client 的上限，之後改不了，所以要多要一項
  // 就得換一顆——沿用舊的只會在授權時被回 invalid_scope。
  const scope = scopeOf(provider);
  const cacheKey = `${STORE.client}.${provider}${scope ? `.${scopeTag(scope)}` : ""}`;
  const cached = localStorage.getItem(cacheKey);
  if (cached) return cached;

  const res = await fetch(`${oauthBaseOf(provider)}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: SITE.clientName,
      redirect_uris: [redirectUri()],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "none",
      // 不帶的話拿到的是那一家的預設；Harbor 的預設是唯讀，寫不了卡。
      ...(scope ? { scope } : {}),
    }),
  });
  if (!res.ok) throw new Error(t("auth.registerFailed", { status: res.status }));
  const id = ((await res.json()) as { client_id?: string }).client_id;
  if (!id) throw new Error(t("auth.noClientId"));
  localStorage.setItem(cacheKey, id);
  return id;
}

export async function beginLogin(returnTo: string, options: {provider?:ProviderId; linkFrom?:ProviderId} = {}): Promise<void> {
  const provider=options.provider ?? currentProvider();
  if(await managedAuth()){
    // 按下登入就是互動登入：之前沒走完的靜默嘗試（例如中途按了返回）不能讓這次的拒絕變成安靜返回
    takeSilentFlow();
    // 回呼失敗時「重新登入」要回到同一頁：伺服器那份流程失敗就沒了，這裡自己也記一份。
    sessionStorage.setItem(STORE.returnTo, safeReturnTo(returnTo));
    rememberLoginLanguage();
    const result=await authRequest<{url:string}>("start",{provider,linkFrom:options.linkFrom,returnTo:safeReturnTo(returnTo),locale:String(i18n.global.locale.value)});
    location.assign(result.url);return;
  }
  track("login_start");
  const verifier = randomString();
  const state = randomString(16);
  sessionStorage.setItem(STORE.verifier, verifier);
  sessionStorage.setItem(STORE.state, state);
  sessionStorage.setItem(STORE.returnTo, returnTo);

  const client = await clientId(provider);
  sessionStorage.setItem("hearthroom.oauth.pending",JSON.stringify({provider,clientId:client,issuer:"current",linkFrom:options.linkFrom}));
  const params = new URLSearchParams({
    response_type: "code",
    client_id: client,
    redirect_uri: redirectUri(),
    state,
    code_challenge: await s256(verifier),
    code_challenge_method: "S256",
    resource: `${oauthBaseOf(provider)}/open/v1`,
  });
  // Harbor 不給 scope 只會拿到唯讀，寫不了卡。
  const scope = scopeOf(provider);
  if (scope) params.set("scope", scope);
  // 登入／同意頁用玩家在這裡的介面語言（OIDC ui_locales）。
  params.set("ui_locales", String(i18n.global.locale.value));
  location.assign(`${oauthBaseOf(provider)}/oauth/authorize?${params}`);
}

export interface TokenPair {
  accessToken: string;
  clientId?: string;
  issuer?: "current" | "previous";
  refreshToken?: string;
  /** epoch ms。存起來，重新整理後還沒過期就直接用，不必多跑一次換發。 */
  expiresAt: number;
}

/** 換發失敗時要不要把憑證丟掉——只有伺服器明確說「這張不算數」才丟。 */
export class AuthExpired extends Error {}
export class AuthUnavailable extends Error {}
class BrowserGrantNotDispatched extends AuthUnavailable {}

const browserGrantPreDispatch = new Map([
  ['auth_input_invalid', 400],
  ['auth_origin_denied', 403],
  ['auth_route_rate_limited', 429],
  ['auth_route_limit_unavailable', 503],
  ['auth_browser_grant_unavailable', 503],
]);

async function grantClientId(provider: ProviderId): Promise<string> {
  const saved = readCredential(STORE.grantClient, provider);
  if (saved) return saved;
  // 已發出的 refresh token 屬於舊 client；增加 scope 不能改變這個綁定。
  const legacy = localStorage.getItem(`${STORE.client}.${provider}.profile.read,role.read,role.write`)
    ?? readCredential(STORE.client, provider);
  return legacy || await clientId(provider);
}

async function exchange(body: Record<string, string>, provider:ProviderId=currentProvider(), savedClient?:string): Promise<TokenPair> {
  const grantClient = savedClient ?? (body.grant_type === 'refresh_token' ? await grantClientId(provider) : await clientId(provider));
  const res = await fetch(`${oauthTransportBaseOf(provider)}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...body, client_id: grantClient, resource: `${oauthBaseOf(provider)}/open/v1` }),
  });
  if (!res.ok) {
    // 4xx 是「這張憑證不算數」，5xx 與斷網是「現在問不到」。只有前者該把人登出——
    // 把兩者混為一談，會讓一次網路抖動變成強制重新登入。
    if (res.status >= 400 && res.status < 500 && res.status !== 429) throw new AuthExpired(t("auth.credentialExpired", { status: res.status }));
    throw new AuthUnavailable(t("auth.exchangeFailed", { status: res.status }));
  }
  const data = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };

  return {
    accessToken: data.access_token,
    clientId: grantClient,
    issuer: "current",
    ...(data.refresh_token ? {refreshToken:data.refresh_token} : {}),
    // 提早 60 秒視為過期，避免請求正好卡在邊界上。
    expiresAt: Date.now() + Math.max(0, (data.expires_in ?? 3600) - 60) * 1000,
  };
}

async function previousGrantExchange(body: Record<string,string>): Promise<TokenPair> {
  if (!hasBrowserGrantBridge()) throw new AuthUnavailable(t('state.serverBusy'));
  const response = await fetch('/v1/auth/browser-grant', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Hearthroom-Request': '1' },
    body: JSON.stringify(body),
  }).catch(() => { throw new AuthUnavailable(t('state.serverBusy')); });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && data?.error === 'auth_reauthorization_required') {
      throw new AuthExpired(t('state.serverBusy'));
    }
    if (browserGrantPreDispatch.get(data?.error) === response.status) {
      throw new BrowserGrantNotDispatched(t('state.serverBusy'));
    }
  }
  if (!response.ok || !data?.access_token || !data.refresh_token || !Number.isFinite(data.expires_in) || data.expires_in <= 60) {
    throw new AuthUnavailable(t('state.serverBusy'));
  }
  return {
    accessToken: data.access_token, refreshToken: data.refresh_token, clientId: body.clientId,
    issuer: 'previous', expiresAt: Date.now() + (data.expires_in - 60) * 1000,
  };
}

async function renewPrevious(namespace:string,refreshToken:string,clientId:string): Promise<TokenPair|null> {
  if (!hasBrowserGrantBridge()) return null;
  const markerKey=`${STORE.uncertain}.${namespace}`;
  const fingerprint=await s256(refreshToken);
  if(localStorage.getItem(markerKey)===fingerprint)return null;
  // Save the marker before dispatch. Closing a tab with a request in flight
  // must not allow another tab to reuse a possibly consumed refresh token.
  localStorage.setItem(markerKey,fingerprint);
  try {
    return await previousGrantExchange({kind:'refresh',namespace,clientId,refreshToken});
  } catch(error) {
    if(error instanceof AuthExpired || error instanceof BrowserGrantNotDispatched) localStorage.removeItem(markerKey);
    throw error;
  }
}

/** 這次登入原本要回去的頁面（回呼失敗時給「重新登入」用）。 */
export function pendingReturnTo(): string {
  return safeReturnTo(sessionStorage.getItem(STORE.returnTo) || "/");
}

async function rememberCompletedReturn(state: string | null, returnTo: string): Promise<void> {
  if (!state) return;
  try {
    sessionStorage.setItem(STORE.completedReturn, JSON.stringify({
      stateHash: await s256(state),
      returnTo: safeReturnTo(returnTo),
      expiresAt: Date.now() + COMPLETED_RETURN_TTL_MS,
    }));
  } catch { /* The return hint is optional for login. */ }
}

export async function recoveredCallbackReturnTo(state: string, fallback: string): Promise<string> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE.completedReturn) || "null");
    if (saved?.expiresAt > Date.now() && saved.stateHash === await s256(state)) {
      return safeReturnTo(saved.returnTo, fallback);
    }
  } catch { /* Use this tab's pending return destination. */ }
  return fallback;
}

/** 靜默登入（lib/silent-login.ts）回來但沒登入：Harbor 那邊沒登入或還不是本站會員。不是錯誤，安靜地回原頁。 */
export interface SilentMiss { silent: true; authenticated: false; returnTo: string }
export const isSilentMiss = (r: object): r is SilentMiss => "authenticated" in r && r.authenticated === false;
export async function completeLogin(query: URLSearchParams): Promise<{ token: TokenPair; returnTo: string; provider:ProviderId; linkFrom?:ProviderId; silent?: boolean } | SilentMiss> {
  if(await managedAuth()){
    const silent=takeSilentFlow();
    if(silent!==null&&query.get("error")){
      // Harbor 說沒登入（或任何其他答覆）：都是安靜地回原頁。伺服器不認得的錯誤碼會拒收，那時取消流程、照樣回原頁
      const fallback=safeReturnTo(silent);
      sessionStorage.removeItem(STORE.returnTo);
      try{
        const miss=await authRequest<{silent:boolean;authenticated:boolean;returnTo:string;error:string}>("complete",{state:query.get("state"),error:query.get("error")});
        return {silent:true,authenticated:false,returnTo:safeReturnTo(miss.returnTo)};
      }catch{
        await authRequest("cancel",{}).catch(()=>{});
        return {silent:true,authenticated:false,returnTo:fallback};
      }
    }
    const denial=query.get("error");
    if(denial){await authRequest("cancel",{callbackError:denial==="access_denied"?denial:"other_error"});throw new Error("oauth_denied");}
    forgetManaged();
    const done=await authRequest<{ token: TokenPair; returnTo: string; provider:ProviderId; linkFrom?:ProviderId; silent?: boolean; authenticated?: boolean }>("complete",{code:query.get("code"),state:query.get("state")});
    sessionStorage.removeItem(STORE.returnTo);
    if(done.silent&&done.authenticated===false)return {silent:true,authenticated:false,returnTo:safeReturnTo(done.returnTo)};
    await rememberCompletedReturn(query.get("state"), done.returnTo);
    return done;
  }
  const pending=JSON.parse(sessionStorage.getItem("hearthroom.oauth.pending") || "{}");
  const provider=providerFromAlias(pending.provider);
  if(!provider||pending.linkFrom)throw new Error(t('auth.badState'));
  // 穩定的碼，由回呼頁翻成使用者的語言（翻好的句子沒辦法在畫面上判斷是哪一種失敗）。
  if (query.get("error")) throw new Error("oauth_denied");

  const code = query.get("code");
  const state = query.get("state");
  const expectedState = sessionStorage.getItem(STORE.state);
  const verifier = sessionStorage.getItem(STORE.verifier);
  sessionStorage.removeItem(STORE.state);
  sessionStorage.removeItem(STORE.verifier);

  if (!code) throw new Error(t("auth.noCode"));
  // state 對不上代表這次回調不是本頁發起的，直接丟掉。
  if (!state || state !== expectedState) throw new Error(t("auth.badState"));
  if (!verifier) throw new Error(t("auth.noVerifier"));
  const client = typeof pending.clientId === 'string' && pending.clientId
    ? pending.clientId : scopedClient(pending.provider,provider);
  if(pending.provider!==provider&&!client)throw new Error(t('auth.badState'));

  const previousIssuer=!!previousProviderNamespace()&&pending.issuer!=='current';
  if(previousIssuer&&(!client||!hasBrowserGrantBridge()))throw new Error(t('auth.badState'));
  const token = previousIssuer
    ? await previousGrantExchange({kind:'code',namespace:pending.provider,clientId:client!,code,verifier})
    : await exchange({grant_type:"authorization_code",code,redirect_uri:redirectUri(),code_verifier:verifier},provider,client??undefined);
  const returnTo = sessionStorage.getItem(STORE.returnTo) || "/";
  sessionStorage.removeItem(STORE.returnTo);
  sessionStorage.removeItem("hearthroom.oauth.pending");
  return { token, returnTo: safeReturnTo(returnTo), provider, linkFrom:pending.linkFrom };
}

/**
 * 換一顆新的 access token。
 *
 * **同一時間只能有一個在飛。** refresh token 是一次性的，伺服器把重複使用視為重放
 * 並且直接把整個 session 標成 revoked——所以兩個並發的換發不是「多跑一次」，
 * 是「兩個都死」。並發的呼叫者共用同一個 Promise。
 */
const inFlight = new Map<ProviderId, Promise<TokenPair|null>>();

function previousGrantSuffixes(provider:ProviderId): string[] {
  return scopedStorageKeys(localStorage,STORE.refresh)
    .map(key => key.slice(STORE.refresh.length+1))
    .filter(suffix => suffix!==provider&&/^[a-z0-9][a-z0-9_-]*$/i.test(suffix))
    .sort();
}

function removePreviousGrant(suffix:string): void {
  localStorage.removeItem(`${STORE.refresh}.${suffix}`);
  localStorage.removeItem(`${STORE.access}.${suffix}`);
  localStorage.removeItem(`${STORE.grantClient}.${suffix}`);
  localStorage.removeItem(`${STORE.client}.${suffix}`);
  localStorage.removeItem(`${STORE.issuer}.${suffix}`);
  localStorage.removeItem(`${STORE.uncertain}.${suffix}`);
  for(const entry of scopedStorageKeys(localStorage,`${STORE.client}.${suffix}`))localStorage.removeItem(entry);
}

async function recoverPreviousGrant(provider:ProviderId): Promise<TokenPair|null> {
  const suffix=previousProviderNamespace();
  if(!suffix)return null;
  const refreshKey=`${STORE.refresh}.${suffix}`;
  const refreshToken=localStorage.getItem(refreshKey);
  const client=localStorage.getItem(`${STORE.grantClient}.${suffix}`)
    ??localStorage.getItem(`${STORE.client}.${suffix}.profile.read,role.read,role.write`)
    ??scopedClient(suffix,provider)
    ??localStorage.getItem(`${STORE.client}.${suffix}`);
  if(!refreshToken||!client)return null;
  try{
    const pair=await renewPrevious(suffix,refreshToken,client);
    if(localStorage.getItem(refreshKey)!==refreshToken)return restorePersisted(provider);
    if(!pair)return null;
    persist(pair,provider);
    if(readCredential(STORE.refresh,provider)===pair.refreshToken)removePreviousGrant(suffix);
    return pair;
  }catch(error){
    if(!(error instanceof AuthExpired))throw error;
    if(localStorage.getItem(refreshKey)===refreshToken)removePreviousGrant(suffix);
    return null;
  }
}

export async function refresh(provider:ProviderId=currentProvider()): Promise<TokenPair | null> {
  if(await managedAuth())return managedToken(provider);
  const running=inFlight.get(provider); if(running) return running;
  const requested = readCredential(STORE.refresh,provider);
  const renew = async () => {
    const refreshToken = readCredential(STORE.refresh,provider);
    try {
      if (!refreshToken) return await recoverPreviousGrant(provider);
      if (refreshToken !== requested) {
        const renewedByAnotherTab = restorePersisted(provider);
        if (renewedByAnotherTab) return renewedByAnotherTab;
      }
      const issuer=readCredential(STORE.issuer,provider);
      const usePrevious=issuer==='previous'||(!!previousProviderNamespace()&&issuer!=='current');
      if(usePrevious&&!hasBrowserGrantBridge())return null;
      const oldClient = usePrevious ? readCredential(STORE.grantClient,provider)
        ?? localStorage.getItem(`${STORE.client}.${provider}.profile.read,role.read,role.write`)
        ?? scopedClient(provider,provider)
        ?? readCredential(STORE.client,provider) : null;
      if(usePrevious&&!oldClient)return null;
      const pair=usePrevious
        ? await renewPrevious(provider,refreshToken,oldClient!)
        : await exchange({ grant_type: "refresh_token", refresh_token: refreshToken },provider);
      if (readCredential(STORE.refresh,provider)!==refreshToken) return restorePersisted(provider);
      if(!pair)return null;
      persist(pair,provider); return pair;
    } catch (err) {
      // 只有伺服器明確拒絕才清掉原本那份憑證。
      if (err instanceof AuthExpired) {
        if (readCredential(STORE.refresh,provider)===refreshToken) forgetSession(provider);
        return null;
      }
      throw err instanceof AuthUnavailable ? err : new AuthUnavailable(t('state.serverBusy'));
    }
  };
  // 一般續期與換命名空間共用鎖。一次性 refresh token 要在拿到鎖後才讀取。
  const task = (async () => navigator.locks
    ? await navigator.locks.request(STORE.refresh,renew)
    : await renew())();
  inFlight.set(provider,task);
  void task.then(()=>inFlight.delete(provider),()=>inFlight.delete(provider));
  return task;
}

/**
 * 把目前的憑證存起來 / 讀回來。
 *
 * 託管模式只存記憶體；以下 localStorage 分支僅供未啟用託管的自架部署。
 * refresh token 的有效期與輪替規則由供應商決定。
 */
function olderAccessKey(provider: string): string | null {
  const previous = previousProviderNamespace();
  if(!previous||previous===provider)return null;
  return localStorage.getItem(`${STORE.refresh}.${previous}`) ? null : `${STORE.access}.${previous}`;
}

function readBrowserAccess(provider: ProviderId) {
  const current = readCredential(STORE.access,provider);
  const oldKey = !current && !readCredential(STORE.refresh,provider) ? olderAccessKey(provider) : null;
  return { raw: current ?? (oldKey ? localStorage.getItem(oldKey) : null), oldKey };
}

export function persist(pair: TokenPair, provider:ProviderId=currentProvider()): void {
  if(isManagedAuth()){rememberManaged(pair,provider);return;}
  try {
    if (pair.clientId) writeCredential(STORE.grantClient, pair.clientId, provider);
    writeCredential(STORE.access, JSON.stringify({accessToken:pair.accessToken,expiresAt:pair.expiresAt}),provider);
    if(pair.refreshToken) {
      if(pair.issuer)writeCredential(STORE.issuer,pair.issuer,provider);
      writeCredential(STORE.refresh,pair.refreshToken,provider);
    }
    const oldAccess = olderAccessKey(provider);
    if (oldAccess) localStorage.removeItem(oldAccess);
  } catch {
    /* 隱私模式寫不進去，退回每次換發 */
  }
}

export function restorePersisted(provider:ProviderId=currentProvider()): TokenPair | null {
  if(isManagedAuth())return restoreManaged(provider);
  try {
    const { raw } = readBrowserAccess(provider);
    if (!raw) return null;
    const pair = JSON.parse(raw) as TokenPair;
    return pair.accessToken && pair.expiresAt > Date.now() ? pair : null;
  } catch {
    return null;
  }
}

/** 供應商拒絕了手上這張 access token：只清掉被拒絕的那一張，保留 refresh token 供下次換發。 */
export function dropPersistedAccess(provider: ProviderId = currentProvider(), rejected?: string): void {
  if (isManagedAuth()) {
    dropManagedToken(provider, rejected);
    return;
  }
  try {
    const { raw, oldKey } = readBrowserAccess(provider);
    if (!raw) return;
    if (rejected !== undefined) {
      const pair = JSON.parse(raw) as Partial<TokenPair>;
      if (pair.accessToken !== rejected) return;
    }
    if (!oldKey) removeCredential(STORE.access, provider);
    const fallback = oldKey ?? olderAccessKey(provider);
    if (fallback) localStorage.removeItem(fallback);
  } catch {
    removeCredential(STORE.access, provider);
  }
}

export function forgetSession(provider:ProviderId=currentProvider()): void {
  forgetManaged(provider);
  removeCredential(STORE.grantClient,provider);
  removeCredential(STORE.issuer,provider);
  removeCredential(STORE.uncertain,provider);
  removeCredential(STORE.refresh,provider);
  removeCredential(STORE.access,provider);
  for(const suffix of previousGrantSuffixes(provider))removePreviousGrant(suffix);
  const oldAccess = olderAccessKey(provider);
  if (oldAccess) localStorage.removeItem(oldAccess);
}

/** 登出時順手告訴伺服器把 refresh token 作廢，不要留一顆到過期為止都還能用的憑證。 */
export async function revokeSession(provider:ProviderId=currentProvider()): Promise<void> {
  if(await managedAuth()){await managedLogout();return;}
  const refreshToken = readCredential(STORE.refresh,provider);
  const issuer=readCredential(STORE.issuer,provider);
  const usePrevious=issuer==='previous'||(!!previousProviderNamespace()&&issuer!=='current');
  const grantClient = refreshToken
    ? usePrevious ? readCredential(STORE.grantClient,provider) : await grantClientId(provider)
    : null;
  forgetSession(provider);
  if (!refreshToken||!grantClient||(usePrevious&&!hasBrowserGrantBridge())) return;
  try {
    if(usePrevious){
      await fetch('/v1/auth/browser-grant',{
        method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json','X-Hearthroom-Request':'1'},
        body:JSON.stringify({kind:'revoke',namespace:provider,clientId:grantClient,refreshToken}),
      });
      return;
    }
    await fetch(`${oauthTransportBaseOf(provider)}/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken, client_id: grantClient! }),
    });
  } catch {
    // 本地憑證已經清掉，撤銷失敗只是伺服器那顆會留到過期，不影響使用者。
  }
}
