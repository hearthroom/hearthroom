import { clearModerationDrafts } from "./moderation-drafts";
import {clearPublicationDrafts} from './confirm';
import { clearDiscordAttempt } from './discord-attempt';
import { managedAuth, managedLogout, dropManagedToken, forgetManaged, isManagedAuth, authRequest, rememberManaged, ManagedAuthUnavailable } from './managed-auth';
import { clearLibraryCache } from './library';
import { forgetCards } from './card-memory';
import { clearStageStorage } from './stage-storage';
import { rememberSignedIn, signedInHint } from './signin-hint';
import { lastShown } from './mine-memory';
import { isDeviceHost, isHandoffRouteOrigin } from '../../../shared/site-hosts';
import { markLoggedOut } from './silent-login';
import { currentProvider, providerFromAlias, setProvider, type ProviderId } from './provider';
import {useProviderUpstream} from './config';
import { PROVIDERS } from "./provider";
import { defineStore } from "pinia";
import { computed, onScopeDispose, ref, watch } from "vue";
import { LOCKABLE_TAGS } from "../../../shared/tag-catalog";
import { i18n } from "./i18n";
import { siteName } from "../../../shared/site-name";
import { ApiError, fetchMe, fetchSiteMe, fetchWallet, setLoginViewer, setNsfwViewer, setViewerHiddenTags } from "./api";
import type { Me, SiteMe, Wallet } from "./api";
import {
  beginLogin,
  AuthUnavailable,
  dropPersistedAccess,
  persist,
  refresh,
  restorePersisted,
  revokeSession,
  type TokenPair,
} from "./oauth";

/**
 * 登入狀態。
 *
 * 託管模式由 HttpOnly 本站 session 恢復；access token 僅留記憶體。
 * 未啟用託管的自架部署保留既有瀏覽器憑證模式。
 *
 * **restore() 與 accessToken() 都必須單飛。** refresh token 是一次性的，伺服器把
 * 重複使用視為重放並把整個 session 標成 revoked——所以兩個並發的換發不是慢一點，
 * 是兩個都死。路由守衛與 App 的 onMounted 本來就會同時觸發，這不是罕見情況。
 */
/** 伺服器暫時回不了（5xx、429、網路斷一下）：不是登出，等一下再問就好。 */
function isTransient(e: unknown): boolean {
  return e instanceof ManagedAuthUnavailable || e instanceof AuthUnavailable || e instanceof TypeError || e instanceof ApiError && (e.status >= 500 || e.status === 429);
}
async function withTransientRetry<T>(call: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (e) {
      if (attempt >= 2 || !isTransient(e)) throw e;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
}

export const useSession = defineStore("session", () => {
  const token = ref<TokenPair | null>(null);
  const me = ref<Me | null>(null);
  watch(() => me.value?.accountNumId, (id, previous) => {
    if (previous != null && previous !== id) clearModerationDrafts();
  }, {flush: "sync"});
  /** 積分與會員。頁首要顯示餘額，所以跟身分一起載；讀不到不影響登入。 */
  const wallet = ref<Wallet | null>(null);
  const walletLoading = ref(false);
  let walletSeq = 0;
  /** 本站的身分（公開 ID、連結的帳號）。登入後問一次就建好成員；讀不到不影響登入。 */
  const profile = ref<SiteMe | null>(null);
  let tagChanges: BroadcastChannel | undefined;
  try {
    if (typeof window !== "undefined" && window.BroadcastChannel) tagChanges = new window.BroadcastChannel("hr-discovery-tag-unlocks");
  } catch { /* Embedded browsers can disable cross-tab messaging. */ }
  function applyTagUnlock(handle: string, key: string, unlocked: boolean) {
    if (!profile.value || profile.value.handle !== handle || !LOCKABLE_TAGS.some(tag => tag.key === key)) return;
    const keys = new Set(profile.value.unlockedTags ?? []);
    if (unlocked) keys.add(key);
    else keys.delete(key);
    profile.value.unlockedTags = [...keys].sort();
  }
  if (tagChanges) {
    tagChanges.onmessage = ({ data }) => {
      if (typeof data?.unlocked === "boolean") applyTagUnlock(data.handle, data.key, data.unlocked);
    };
    onScopeDispose(() => { tagChanges?.close(); tagChanges = undefined; });
  }
  function tagUnlockSaved(handle: string, key: string, unlocked: boolean) {
    applyTagUnlock(handle, key, unlocked);
    tagChanges?.postMessage({ handle, key, unlocked });
  }
  const ready = ref(false);
  /**
   * 這個瀏覽器經換線帶過去、還登入著的其他線路（官方網址，不含目前這條）。
   * 有的話登出時問一句要不要一起登出；各網域自己登入的不算（伺服器證明不了是同一個瀏覽器）。
   */
  const otherLines = ref<string[]>([]);
  const restoreError = ref(false);
  const authExpired = ref(false);
  watch([me, () => profile.value?.handle, () => profile.value?.showNsfw, () => profile.value?.ageVerified, () => profile.value?.adultConsent, () => profile.value?.hiddenTags?.join(','), () => profile.value?.countryRegion], clearLibraryCache, {flush:'sync'});
  // 換了國家／地區：聊天、收藏與記住的卡都要照新地區重讀（中國大陸不提供限制級卡）
  watch(() => profile.value?.countryRegion, (now, before) => { if (before !== undefined && now !== before) forgetCards(); }, {flush:'sync'});
  const displayName = computed(() => profile.value?.displayName || profile.value?.handle || siteName(String(i18n.global.locale.value)));
  const avatarUrl = computed(() => profile.value?.avatarUrl || "");

  async function loadWallet(accessToken: string) {
    const seq = ++walletSeq;
    walletLoading.value = true;
    try {
      const value = await fetchWallet(accessToken);
      if (seq === walletSeq) wallet.value = value;
    } catch {
      if (seq === walletSeq) wallet.value = null;
    } finally {
      if (seq === walletSeq) walletLoading.value = false;
    }
  }
  /** 正在載的本站身分：公開讀取要等它到了再決定要不要帶成人內容，不然第一屏永遠是沒開的版本 */
  let profilePromise: Promise<void> | null = null;
  function loadProfile(bearerToken: string, firstEntry?: "interactive" | "silent"): Promise<void> {
    const expected=generation;
    profilePromise = (async () => {
      try {
        const value=isManagedAuth()
          ? (await authRequest<{profile:SiteMe}>("session",{provider:currentProvider(),firstEntry})).profile
          : await fetchSiteMe(bearerToken);
        if(expected===generation)profile.value=value;
      } catch {
        if(expected===generation)profile.value = null;
      }
    })();
    return profilePromise;
  }
  // 開了成人內容（且驗過年齡）的人：公開讀取帶 token，伺服器才給成人內容。
  // 身分還在載就先等它——卡片頁第一次讀常常比 /v1/me 早到，等一下比讀成 403 再重讀便宜。
  setNsfwViewer(async () => {
    if (profilePromise) await profilePromise;
    return profile.value?.showNsfw && profile.value.ageVerified ? await accessToken() : null;
  });
  // 登入了就給卡片頁一把 token：作者看自己還沒上榜的卡要靠它（伺服器只對作者本人放行）。
  // 從「我的卡片」點進去是整頁載入，卡片頁讀卡常常比恢復登入早；那時 me 還是空的，讀卡沒帶 token
  // 就被當陌生人回 404。這個瀏覽器登入過，就先等恢復登入再答；從沒登入過的訪客不等。
  setLoginViewer(async () => {
    if (!ready.value && signedInHint() !== null) await restore();
    return me.value ? await accessToken() : null;
  });
  // 不想看的類型：同樣等身分載好再答，第一屏就是過濾好的版本
  setViewerHiddenTags(async () => {
    if (profilePromise) await profilePromise;
    return profile.value?.hiddenTags ?? [];
  });

  let restoring: Promise<void> | null = null;
  let generation=0;

  async function adopt(pair: TokenPair, expected=generation, firstEntry?: "interactive" | "silent") {
    const identity=await fetchMe(pair.accessToken);
    if(expected!==generation)return;
    authExpired.value = false;
    token.value = pair;
    persist(pair);
    me.value = identity;
    rememberSignedIn(identity.accountNumId);
    void loadWallet(pair.accessToken);
    void loadProfile(pair.accessToken, firstEntry);
  }

  function restore(): Promise<void> {
    if (ready.value) return Promise.resolve();
    // 存 Promise 而不是等 finally 裡的旗標——旗標在非同步邊界之前都還是舊值，
    // 並發的呼叫者會全部通過守衛。
    if (restoring) return restoring;

    const expected=generation;
    let unreachable = false;
    restoring = (async () => {
      try {
        if(await managedAuth()){
          // 授權跟著 session 一起回來：少一趟串在開頁路上的往返。放進授權暫存之後，
          // 下面的 refresh() 直接命中，不再另外問伺服器。
          const site=await withTransientRetry(()=>authRequest<{provider:ProviderId;me:Me;profile:SiteMe;token?:TokenPair|null;otherLines?:unknown}>('session',{provider:currentProvider(),token:true}));
          if(expected!==generation)return;
          otherLines.value=Array.isArray(site.otherLines)?site.otherLines.filter(isHandoffRouteOrigin):[];
          const provider = providerFromAlias(site.provider) ?? currentProvider();
          if(site.token)rememberManaged(site.token,provider);
          setProvider(provider);useProviderUpstream();
          me.value=site.me;
          profile.value={...site.profile,identities:(site.profile.identities ?? []).map(identity=>({
            ...identity,provider:providerFromAlias(identity.provider) ?? identity.provider,
          }))};
          try{
            const pair=await refresh();
            if(pair&&expected===generation){token.value=pair;void loadWallet(pair.accessToken);}
          }catch{/* The community session survives a disconnected provider. */}
          return;
        }
        if(expected!==generation)return;
        // 還沒過期就直接用，一次網路都不用跑。
        const saved = restorePersisted();
        if (saved) {
          const identity=await fetchMe(saved.accessToken);
          if(expected!==generation)return;
          token.value = saved;
          me.value = identity;
          void loadWallet(saved.accessToken);
          void loadProfile(saved.accessToken);
          return;
        }
        const pair = await refresh();
        if (pair && expected===generation) await adopt(pair,expected);
      } catch (e) {
        unreachable = isTransient(e);
        if(expected===generation){
          restoreError.value = unreachable;
          if(!unreachable){token.value = null;me.value = null;}
        }
      } finally {
        if (expected === generation && !unreachable) restoreError.value = false;
        ready.value = true;
        // 記下這個瀏覽器目前是誰登入（或沒人）：「我的卡片」下次可以先開頁、身分在背景確認。
        // 伺服器暫時連不上不代表登出，那時不動這個記號。
        if (expected === generation && !unreachable) rememberSignedIn(me.value?.accountNumId ?? null);
        restoring = null;
      }
    })();
    return restoring;
  }

  function retryRestore(): Promise<void> {
    if (restoring) return restoring;
    ready.value = false;
    return restore();
  }

  let renewing: Promise<string | null> | null = null;
  /** 每次用之前檢查有效期，過期或剛被供應商回 401 拒絕就換新的；換不到就是真的登出了。 */
  async function accessToken(rejected?: string): Promise<string | null> {
    const provider = currentProvider();
    if (rejected) {
      dropManagedToken(provider, rejected);
      if (!isManagedAuth()) {
        if (token.value?.accessToken === rejected) token.value = null;
        dropPersistedAccess(provider, rejected);
      }
    }
    if (!isManagedAuth() && token.value && token.value.expiresAt > Date.now()) return token.value.accessToken;
    if (renewing) return renewing;
    // refresh() 與 adopt() 一起單飛：並發請求同時收到 401 時共用同一趟換發與身分核對。
    const expected=generation;
    const task = (async () => {
      const pair = await refresh(provider);
      if(expected!==generation)return null;
      if (!pair) {
        if (me.value != null) authExpired.value = true;
        token.value = null;
        if(!isManagedAuth())me.value = null;
        return null;
      }
      authExpired.value = false;
      if(isManagedAuth())token.value=pair;
      else await adopt(pair,expected);
      return expected===generation?pair.accessToken:null;
    })();
    renewing = task;
    void task.finally(() => { if (renewing === task) renewing = null; }).catch(() => {});
    return task;
  }

  async function logout(o: { allRoutes?: boolean } = {}) {
    generation++;
    renewing = null;
    authExpired.value = false;
    clearDiscordAttempt();
    clearPublicationDrafts();
    clearModerationDrafts();
    // 剛登出的網域不靜默登入，否則一登出馬上又被登回去（lib/silent-login.ts）
    markLoggedOut();
    otherLines.value = [];
    forgetManaged();
    token.value = null;
    me.value = null;
    walletSeq++;
    walletLoading.value = false;
    wallet.value = null;
    profile.value = null;
    restoreError.value = false;
    setNsfwViewer(null);
    setLoginViewer(null);
    rememberSignedIn(null);
    lastShown.clear();
    // 舞台存在這台裝置上的聊天快取（作者規則的定稿結果）：登出就刪，下一個用這台裝置的人讀不到。
    await clearStageStorage();
    if(await managedAuth()){
      await managedLogout(o);
      // 主站與它的 device. 是同一個登入：另一邊存在這台裝置上的草稿與聊天快取也清掉
      if(isDeviceHost(location.hostname))await (await import('./device-sync')).signOutMain();
      else (await import('./device-page')).forgetDevice();
      location.reload();
    }
    else await Promise.all(PROVIDERS.map(provider => revokeSession(provider.id)));
  }

  async function ensureProfile() { if (profilePromise) await profilePromise; }

  /** 剛充完值回來、或想看最新餘額時呼叫。 */
  async function refreshWallet() {
    try {
      const t = await accessToken();
      if (t) await loadWallet(t);
    } catch (error) {
      // 餘額重讀不應中斷已完成動作的收尾；暫時失聯保留舊餘額。
      if (!isTransient(error)) throw error;
    }
  }

  /** 重新向供應商授權（真正開始 OAuth）。進站的「登入」一律先到本站的登入頁（/login），由那一頁呼叫這個。 */
  function adoptFromCallback(pair: TokenPair, silent: boolean) {
    return adopt(pair, generation, silent ? "silent" : "interactive");
  }
  return { displayName, avatarUrl, token, me, wallet, walletLoading, profile, ready, restoreError, authExpired, otherLines, adopt, adoptFromCallback, restore, retryRestore, accessToken, ensureProfile, refreshWallet, logout, login: beginLogin, tagUnlockSaved };
});
