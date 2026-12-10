/**
 * 成人內容開關三個入口（首頁 R18、卡片頁的門、設定頁）共用的判斷：
 * 年齡沒驗過、或沒同意目前這一版聲明，打開前都要先走聲明窗（AdultConsentDialog）；
 * 兩樣都齊了才能一鍵打開。關閉永遠一鍵。
 */
import { UNDERAGE_LOCK_MS } from "../../../shared/adult-consent";
import { adultUnavailable } from "./country-region";
import { ApiError, updateSiteSettings, type SiteMe, type SiteSettings } from "./api";
import type { useSession } from "./session";

type Session = ReturnType<typeof useSession>;
type AdultState = Pick<SiteSettings, "showNsfw" | "ageVerified" | "adultConsent">;

export function needsAdultConsent(profile: Pick<SiteMe, "ageVerified" | "adultConsent"> | null | undefined): boolean {
  return !profile?.ageVerified || !profile.adultConsent;
}

/** 設定改完，把伺服器回的現況寫回 session.profile（清單頁看到開關變了會自己重讀）。 */
export function applyAdultSettings(profile: SiteMe | null, result: SiteSettings | AdultState): void {
  if (!profile) return;
  profile.showNsfw = result.showNsfw;
  profile.ageVerified = result.ageVerified;
  profile.adultConsent = result.adultConsent;
}

/** 只用已登入會員的帳號設定。 */
export function viewerAdult(session: Session): AdultState | null {
  return session.me ? session.profile : null;
}

/**
 * 成人類型（shared/tag-catalog ADULT_TAG_KEYS）在類型列、篩選與卡片標籤上看不看得到：開關、年齡、聲明三樣都齊才算，
 * 不提供限制級的地區一律不算，跟伺服器放不放成人卡同一套條件。身分還在確認（null）時當沒開：寧可晚一步出現，不先露出再收。
 */
export function adultTagsVisible(session: Session): boolean {
  const state = viewerAdult(session);
  return !!state?.showNsfw && !!state.ageVerified && !!state.adultConsent && !adultUnavailable(session.me ? session.profile : null);
}

/** 改帳號開關。伺服器說未滿 18 就把這台裝置鎖上（UNDERAGE_LOCK_MS）。 */
export async function saveAdult(session: Session, input: { showNsfw: boolean; birthdate?: string; consentVersion?: number }): Promise<void> {
  try {
    const member = session.me;
    if (!member) throw new Error("site_session_required");
    const token = await session.accessToken();
    if (session.me?.accountNumId !== member.accountNumId) throw new Error("site_session_required");
    const result = await updateSiteSettings(input, token ?? "");
    if (session.me?.accountNumId === member.accountNumId) applyAdultSettings(session.profile, result);
  } catch (err) {
    if (err instanceof ApiError && err.code === "underage") lockUnderage();
    throw err;
  }
}

const LOCK_KEY = "hr-underage-until";
export function lockUnderage(now = Date.now()): void {
  try { localStorage.setItem(LOCK_KEY, String(now + UNDERAGE_LOCK_MS)); } catch { /* 無痕模式：這次不記 */ }
}
/** 這台裝置還在未成年鎖的期限內嗎。 */
export function underageLocked(now = Date.now()): boolean {
  try { return Number(localStorage.getItem(LOCK_KEY) || 0) > now; } catch { return false; }
}
