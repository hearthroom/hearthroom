import { readonly, ref, type ComputedRef, type InjectionKey } from "vue";
import { isSiteNoticeActive, isSiteNoticeId, parseSiteNotice, SITE_NOTICE_PATH, type SiteNotice, type SiteNoticeLocale } from "../../../shared/site-notice";

const POLL_MS = 5 * 60_000;
export const SITE_NOTICE_STORAGE_KEY = "hearthroom.dismissed-site-notices";
const STORED_IDS = 20;

export const siteNoticeSuppressesUpdatesKey: InjectionKey<ComputedRef<boolean>> = Symbol("site-notice-visible");

export function siteNoticeMessage(notice: SiteNotice, locale: string): { locale: SiteNoticeLocale; text: string } | null {
  const requested = locale as SiteNoticeLocale;
  const text = notice.messages[requested];
  if (typeof text === "string") return { locale: requested, text };
  const fallback = notice.messages["zh-Hant"];
  return fallback ? { locale: "zh-Hant", text: fallback } : null;
}

export function dismissedSiteNotices(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(SITE_NOTICE_STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter(isSiteNoticeId).slice(-STORED_IDS) : [];
  } catch {
    return [];
  }
}

export function recordSiteNoticeDismissal(ids: string[], id: string): string[] {
  const previous = new Set([...ids, ...dismissedSiteNotices()]);
  previous.delete(id);
  previous.add(id);
  const next = [...previous].slice(-STORED_IDS);
  try {
    window.localStorage.setItem(SITE_NOTICE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Closing still applies for this page if this origin has no storage.
  }
  return next;
}

export function createSiteNoticeMonitor(fetcher: typeof fetch = fetch) {
  const state = ref<SiteNotice | null>(null);
  const ready = ref(false);
  let poll: ReturnType<typeof setInterval> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;

  function scheduleExpiry() {
    clearTimeout(expiry);
    const remaining = (state.value?.endsAt ?? 0) - Date.now();
    if (remaining <= 0) {
      state.value = null;
      return;
    }
    expiry = setTimeout(scheduleExpiry, Math.min(remaining, 2_147_483_647));
  }

  async function check() {
    if (request || document.visibilityState === "hidden") return;
    const current = new AbortController();
    request = current;
    let notice: SiteNotice | null = null;
    try {
      const response = await fetcher(SITE_NOTICE_PATH, {
        cache: "no-store", credentials: "omit",
        signal: AbortSignal.any([current.signal, AbortSignal.timeout(5000)]),
      });
      if (response.ok) {
        const body = await response.json();
        if (body.notice != null) notice = parseSiteNotice(body.notice);
      }
    } catch {
      // A failed read has the same presentation as an empty response.
    } finally {
      if (request === current) {
        request = undefined;
        state.value = notice && isSiteNoticeActive(notice) ? notice : null;
        scheduleExpiry();
        ready.value = true;
      }
    }
  }

  function refresh() {
    scheduleExpiry();
    void check();
  }

  return {
    state: readonly(state),
    ready: readonly(ready),
    start() {
      if (poll !== undefined) return;
      poll = setInterval(refresh, POLL_MS);
      document.addEventListener("visibilitychange", refresh);
      window.addEventListener("focus", refresh);
      window.addEventListener("pageshow", refresh);
      refresh();
    },
    stop() {
      clearInterval(poll);
      clearTimeout(expiry);
      poll = undefined;
      request?.abort();
      request = undefined;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    },
  };
}
