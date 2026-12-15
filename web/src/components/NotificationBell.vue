<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter, RouterLink } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  isExternalNotice,
  isPinnedNotice,
  noticeDetail,
  noticePath,
  noticeText,
  noticeUpdateNote,
  useNotifications,
} from "@/lib/notifications";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import { useAnnouncements } from "@/lib/announcements";
import { currentProvider } from "@/lib/provider";
import { useHeaderOverlay } from "@/lib/site-links";
import { useMediaQuery } from "@/lib/use-media";
import { wrapTab } from "@/lib/focus-trap";
import { returningBrowser } from "@/lib/updates";
import { startHeaderPolling } from "@/lib/header-polling";
import { track } from "@/lib/track";
import type { CommunityNotice } from "@/lib/community";
import type { Announcement, AnnouncementCopy, Category } from "../../../shared/announcements";
import NewMark from "./NewMark.vue";
import AnnouncementBody from "./AnnouncementBody.vue";
import AnnouncementLink from "./AnnouncementLink.vue";

type Tab = Category | "personal";
type Row = AnnouncementCopy & {
  id: string;
  startsAt: number;
  button?: { label: string; href: string };
  unread: boolean;
  notice?: CommunityNotice;
};
const props = defineProps<{ blocked?: boolean; claimEntry?: () => boolean }>();
const route = useRoute(),
  router = useRouter();
const { t } = useI18n();
const { lp, locale } = useLocalePath();
const store = useNotifications(),
  session = useSession(),
  news = useAnnouncements();
const mobile = useMediaQuery("(max-width: 860px)");
const trigger = ref<HTMLButtonElement>(),
  box = ref<HTMLElement>(),
  list = ref<HTMLElement>(),
  detail = ref<HTMLElement>();
const open = ref(false),
  popup = ref<Announcement>(),
  busy = ref(false),
  skeleton = ref(false),
  expired = ref(false);
const visible = computed(() => open.value || !!popup.value);
useHeaderOverlay(visible);
const tab = ref<Tab>("news"),
  selected = ref(""),
  limit = ref(20);
const tabs = computed<Tab[]>(() => (session.me ? ["personal", "news", "models"] : ["news", "models"]));
const unread = computed(() => news.unread.value.length + (session.me ? store.unread : 0));
const count = (key: Tab) =>
  key === "personal" ? store.unread : news.unread.value.filter((i) => i.category === key).length;
const failed = computed(() => (tab.value === "personal" ? store.failed : news.failed.value));
const date = (time: number) => new Date(time).toLocaleDateString(locale.value);
const category = (key: Tab) =>
  t("announcements." + (key === "news" ? "system" : key === "models" ? "modelUpdate" : key));
const event = (detail: string) => track("announcement_center", { detail });

function personal(n: CommunityNotice): Row {
  const note = noticeDetail(n),
    update = noticeUpdateNote(n);
  const summary = [note?.body, update].filter(Boolean).join("\n");
  return {
    id: n.id,
    notice: n,
    startsAt: n.created_at,
    unread: !n.read_at,
    title: noticeText(n),
    summary,
    body: summary ? [{ type: "paragraph", text: summary }] : [],
    button: { href: noticePath(n), label: t(isExternalNotice(n) ? "announcements.appeal" : "announcements.go") },
  };
}
const rows = computed<Row[]>(() =>
  tab.value === "personal" ? store.items.map(personal) : news.items.value.filter((i) => i.category === tab.value),
);
const active = computed(() => rows.value.find((i) => i.id === selected.value));
const inDetail = computed(() => mobile.value && !!active.value && !failed.value);
const footerPath = computed(() => lp(tab.value === "personal" ? "/me/notifications" : "/updates"));
let timer: ReturnType<typeof setTimeout> | undefined, loadingTimer: ReturnType<typeof setTimeout> | undefined;
let request = 0,
  depth = 0,
  entered = false;
let poll: (() => void) | undefined;
const auto = ref(false);
const foreground = ref(document.visibilityState !== "hidden");
function visibility() {
  foreground.value = document.visibilityState !== "hidden";
}
function mark(row: Row) {
  if (!row.unread) return;
  if (row.notice?.kind === "author_compensation") {
    const letter = row.notice;
    void store.readLetter(letter).catch(() => {
      if (store.items.includes(letter) && !letter.read_at) store.failed = true;
    });
  } else if (row.notice) void store.read(row.notice);
  else void news.mark({ id: row.id });
}
watch(
  [selected, tab, open, busy, failed, auto, foreground, mobile],
  () => {
    clearTimeout(timer);
    if (
      auto.value &&
      !mobile.value &&
      open.value &&
      foreground.value &&
      !busy.value &&
      !failed.value &&
      // Addressed letters stay pinned until explicitly opened, even on desktop.
      active.value?.notice?.kind !== "author_compensation" &&
      active.value?.unread
    )
      timer = setTimeout(() => {
        if (active.value) mark(active.value);
      }, 1000);
  },
  { flush: "post" },
);
function pushLayer() {
  if (!mobile.value) return;
  history.pushState({ ...history.state, announcementLayer: ++depth }, "", location.href);
}
function choose(row: Row, manual = true) {
  if (failed.value) return;
  if (manual && mobile.value && !active.value) pushLayer();
  auto.value = !manual;
  selected.value = row.id;
  if (manual) {
    mark(row);
    event("select");
  }
  void nextTick(() => {
    if (detail.value) detail.value.scrollTop = 0;
    if (mobile.value) box.value?.querySelector<HTMLElement>(".bell__back")?.focus();
    else list.value?.querySelector<HTMLElement>("[aria-current=true]")?.scrollIntoView?.({ block: "nearest" });
  });
}
function switchTab(key: Tab, target?: Row) {
  tab.value = key;
  selected.value = "";
  limit.value = 20;
  if (list.value) list.value.scrollTop = 0;
  if (failed.value || busy.value) return;
  const row = target ?? rows.value.find((r) => r.unread) ?? rows.value[0];
  if (row && (!mobile.value || target)) {
    limit.value = Math.max(20, 20 * Math.ceil((rows.value.findIndex((r) => r.id === row.id) + 1) / 20));
    choose(row, !!target && mobile.value);
  }
}
let explicitTab = false;
function changeTab(key: Tab) {
  explicitTab = true;
  if (tab.value !== key) {
    switchTab(key);
    event(key);
  }
  void nextTick(focusTab);
}
function focusTab() {
  box.value?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
}
function arrow(e: KeyboardEvent) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const keys = tabs.value;
  const i = keys.indexOf(tab.value) + (e.key === "ArrowRight" ? 1 : -1);
  changeTab(keys[e.key === "Home" ? 0 : e.key === "End" ? keys.length - 1 : (i + keys.length) % keys.length]!);
}
async function show(target?: string, retry = false) {
  const id = ++request;
  explicitTab = false;
  entered = true;
  if (!open.value) {
    open.value = true;
    pushLayer();
    event("open");
    tab.value = session.me ? "personal" : "news";
    void nextTick(focusTab);
  }
  busy.value = true;
  expired.value = false;
  selected.value = "";
  clearTimeout(loadingTimer);
  loadingTimer = setTimeout(() => (skeleton.value = true), 200);
  await Promise.all([news.load(locale.value), session.me ? store.load(locale.value) : undefined]);
  if (id !== request || !open.value) return;
  clearTimeout(loadingTimer);
  busy.value = skeleton.value = false;
  if (explicitTab) {
    switchTab(tab.value);
    return;
  }
  const deep = target ? news.items.value.find((i) => i.id === target) : undefined;
  expired.value = !!target && !deep && !news.failed.value;
  const initial =
    session.me && (store.unread || !news.unread.value.length)
      ? "personal"
      : count("news")
        ? "news"
        : count("models")
          ? "models"
          : "news";
  switchTab(deep?.category ?? (target && news.failed.value ? "news" : retry ? tab.value : initial), deep);
  if (!inDetail.value) focusTab();
}
function dismissPopup() {
  const item = popup.value;
  if (!item) return;
  void news.mark({ id: item.id });
  popup.value = undefined;
  event("dismiss");
}
function close(navigate = false) {
  if (popup.value) {
    dismissPopup();
    return;
  }
  request++;
  clearTimeout(loadingTimer);
  open.value = busy.value = skeleton.value = false;
  selected.value = "";
  if (depth && !navigate) history.go(-depth);
  depth = 0;
  if (!navigate && route.query.announcement != null) {
    const query = { ...route.query };
    delete query.announcement;
    void router.replace({ path: route.path, query, hash: route.hash });
  }
}
// A failed read replaces the phone detail with the list and retry prompt.
// Drop its history entry too, so retrying cannot stack a second detail.
watch(failed, (value) => {
  if (value && open.value && depth === 2 && selected.value) history.back();
});
function back(pop = false) {
  if (inDetail.value || (pop && depth === 2)) {
    // One history change, one transition. Only popstate consumes the detail entry.
    if (!pop && depth > 1) {
      history.back();
      return;
    }
    const id = selected.value;
    selected.value = "";
    if (depth > 1) depth--;
    void nextTick(() =>
      Array.from(list.value?.querySelectorAll("button") ?? [])
        .find((b) => b.dataset.key === id)
        ?.focus({ preventScroll: true }),
    );
  } else close();
}
function onPop(e: PopStateEvent) {
  if (!open.value || !depth) return;
  if (depth === 2 && e.state?.announcementLayer === 1) back(true);
  else {
    depth = 0;
    close();
  }
}
function follow() {
  // The destination page handles addressed letters by hash.
  if (active.value && open.value && active.value.notice?.kind !== "author_compensation") mark(active.value);
  event("follow");
  close(true);
}
function readAll() {
  if (tab.value === "personal") void store.readAll();
  else void news.mark({ category: tab.value });
}
function keydown(e: KeyboardEvent) {
  e.stopPropagation();
  if (e.key === "Escape") {
    e.preventDefault();
    back();
  } else
    wrapTab(
      e,
      box.value ?? null,
      inDetail.value
        ? "button.bell__back,.bell__detail a[href]"
        : 'button:not(:disabled):not([tabindex="-1"]),a[href],[tabindex="0"]',
    );
}
let oldOverflow = "",
  previous: HTMLElement | null = null;
function unlock() {
  document.body.style.overflow = oldOverflow;
  delete document.body.dataset.announcementPopup;
}
watch(
  visible,
  (value) => {
    if (value) {
      previous = document.activeElement as HTMLElement | null;
      oldOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      if (popup.value) {
        document.body.dataset.announcementPopup = "";
      }
    } else {
      const wasPopup = document.body.hasAttribute("data-announcement-popup");
      unlock();
      void nextTick(() => (wasPopup ? previous : trigger.value)?.focus({ preventScroll: true }));
    }
  },
  { flush: "sync" },
);

function blocked() {
  return (
    props.blocked ||
    route.meta.bare ||
    route.meta.adultLogin ||
    route.meta.workspace ||
    /\/(login|auth|wallet|checkout|payment|go\/topup|play|sandbox)(\/|$)/.test(route.path) ||
    !!document.querySelector("dialog[open],[aria-modal=true],.coach,.dlg-backdrop,.sheet-backdrop,.stage-wrap")
  );
}
let returning = false;
try {
  returning = returningBrowser(localStorage, new Date().toISOString().slice(0, 10));
} catch {
  /* no persistence */
}
let initialized = false,
  disposed = false;
async function start() {
  if (!initialized || !session.ready) return;
  const firstEntry = !entered && (props.claimEntry?.() ?? true);
  entered = true;
  const target = route.query.announcement;
  if (typeof target === "string" && target) {
    await show(target);
    return;
  }
  const eligible = firstEntry && returning && !blocked();
  if (!(await news.load(locale.value, true)) || !eligible || blocked() || visible.value) return;
  const candidate = news.unread.value.find((i) => i.popup);
  if (!candidate || !(await news.load(locale.value)) || blocked() || visible.value) return;
  popup.value = news.items.value.find((i) => i.popup && i.unread && i.id === candidate.id);
  if (popup.value) event("popup");
}
const observer = new MutationObserver(() => {
  if (
    popup.value &&
    document.querySelector("dialog[open],.coach,.dlg-backdrop,.sheet-backdrop,[aria-modal=true]:not(.bell__panel)")
  )
    popup.value = undefined;
});
watch(
  () => [currentProvider(), session.me?.accountNumId, session.ready, locale.value] as const,
  () => {
    popup.value = undefined;
    if (open.value) close(true);
    news.reset();
    void start();
  },
);
watch(
  () => route.fullPath,
  () => {
    popup.value = undefined;
    if (open.value) close(true);
    if (initialized && typeof route.query.announcement === "string" && session.ready)
      void show(route.query.announcement);
  },
);
watch(mobile, () => {
  if (open.value) switchTab(tab.value);
});
let expiry: ReturnType<typeof setInterval>;
onMounted(() => {
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("popstate", onPop);
  // Locale resolution can replace the initial route. Decide popup eligibility only after it settles.
  void router.isReady().then(async () => {
    await nextTick();
    if (disposed) return;
    initialized = true;
    if (!open.value) void start();
  });
  poll = startHeaderPolling(async () => {
    if (session.ready && !visible.value) await news.load(locale.value, true);
  });
});
watch(
  popup,
  (item) => {
    if (item) box.value?.querySelector<HTMLElement>(".bell__close")?.focus();
  },
  { flush: "post" },
);
watch(popup, (item) => {
  observer.disconnect();
  if (item)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open", "aria-modal"],
    });
});
watch(visible, (showing) => {
  clearInterval(expiry);
  if (!showing) return;
  expiry = setInterval(() => {
    if (!visible.value || busy.value) return;
    news.expire(Date.now());
    if (popup.value && !news.unread.value.some((i) => i.id === popup.value?.id)) popup.value = undefined;
    if (open.value && selected.value && !active.value && !busy.value) switchTab(tab.value);
  }, 1000);
});
onBeforeUnmount(() => {
  disposed = true;
  request++;
  news.reset();
  poll?.();
  observer.disconnect();
  clearTimeout(timer);
  clearTimeout(loadingTimer);
  clearInterval(expiry);
  document.removeEventListener("visibilitychange", visibility);
  window.removeEventListener("popstate", onPop);
  if (visible.value) unlock();
});
</script>

<template>
  <div class="bell">
    <button
      ref="trigger"
      type="button"
      class="bell__btn"
      :aria-label="unread ? t('announcements.label', { count: unread }) : t('announcements.title')"
      aria-haspopup="dialog"
      :aria-expanded="open"
      @click="show()"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M6 9a6 6 0 0 1 12 0v4l2 3H4l2-3Z" />
        <path d="M10 19a2 2 0 0 0 4 0" />
      </svg>
      <span v-if="unread" class="bell__count" aria-hidden="true">{{ unread > 99 ? "99+" : unread }}</span>
      <NewMark v-else k="header.bell" dot />
    </button>
  </div>
  <Teleport to="body">
    <div v-if="visible" class="bell__scrim" :class="{ 'is-popup': popup }" @click.self="close()" @keydown="keydown">
      <section
        ref="box"
        class="bell__panel panel"
        :class="{ 'is-popup': popup, 'is-detail': inDetail }"
        role="dialog"
        aria-modal="true"
        :lang="locale"
        :aria-label="popup?.title || t('announcements.title')"
      >
        <template v-if="popup">
          <header class="bell__head">
            <span class="bell__chip">{{ category(popup.category) }}</span><small>{{ date(popup.startsAt) }}</small>
            <button class="bell__close" :aria-label="t('dialog.close')" @click="dismissPopup">×</button>
          </header>
          <div class="bell__preview"><AnnouncementBody :copy="popup" short @follow="follow" /></div>
        </template>
        <template v-else>
          <header v-if="inDetail" class="bell__head">
            <button class="bell__back" :aria-label="t('card.back')" @click="back()">
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                <path d="M13 3l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="1.8" />
              </svg>
            </button>
            <strong>{{ category(tab) }}</strong>
          </header>
          <header v-else class="bell__head">
            <strong>{{ t("announcements.title") }}</strong>
            <small v-if="unread" role="status">{{ t("announcements.count", { count: unread }) }}</small>
            <button class="bell__close" :aria-label="t('dialog.close')" @click="close()">×</button>
          </header>
          <span v-if="expired" role="status" class="bell__expired">{{ t("announcements.expired") }}</span>
          <div class="bell__grid">
            <div v-show="!inDetail" class="bell__left" :inert="inDetail">
              <div class="seg" role="tablist" :aria-label="t('announcements.tabs')" @keydown="arrow">
                <button
                  v-for="key in tabs"
                  :key="key"
                  class="seg__item"
                  :class="{ 'seg__item--on': key === tab }"
                  role="tab"
                  :data-tab="key"
                  :aria-selected="tab === key"
                  :tabindex="tab === key ? 0 : -1"
                  @click="changeTab(key)"
                >
                  {{ t("announcements." + key)
                  }}<span v-if="count(key)" class="bell__dot" role="img" :aria-label="t('community.unread')" />
                </button>
              </div>
              <div ref="list" class="bell__list" :aria-busy="busy">
                <template v-if="skeleton"
                  ><div v-for="n in 4" :key="n" class="ghost" role="status" :aria-label="t('state.loading')"
                /></template>
                <template v-else-if="!busy">
                  <button
                    v-for="row in rows.slice(0, limit)"
                    :key="row.id"
                    class="bell__item"
                    :data-key="row.id"
                    :disabled="failed"
                    :class="{
                      'bell__item--unread': row.unread,
                      'bell__item--pinned': row.notice && isPinnedNotice(row.notice),
                    }"
                    :aria-current="!mobile && selected === row.id ? 'true' : undefined"
                    @click="choose(row)"
                  >
                    <span class="bell__meta">
                      <small>{{ date(row.startsAt) }}</small>
                      <span v-if="row.unread" class="bell__dot" role="img" :aria-label="t('community.unread')" />
                    </span>
                    <strong class="bell__text">{{ row.title }}</strong>
                    <span v-if="row.summary" class="bell__note">{{ row.summary }}</span>
                  </button>
                  <button v-if="rows.length > limit" class="btn btn--ghost" @click="limit += 20">
                    {{ t("comment.loadMore") }}
                  </button>
                </template>
              </div>
            </div>
            <div
              v-if="!mobile || inDetail || (!busy && (failed || !rows.length))"
              ref="detail"
              class="bell__detail"
              :class="{ 'has-action': active?.button, 'bell__letter': active?.notice?.kind === 'author_compensation' }"
            >
              <template v-if="skeleton"><div v-for="n in 3" :key="n" class="ghost" /></template>
              <div v-else-if="!busy && failed" class="bell__state" role="alert">
                <strong>{{ t("announcements.error") }}</strong><span>{{ t("announcements.retained") }}</span>
                <button
                  class="btn btn--lg"
                  @click="
                    show(typeof route.query.announcement === 'string' ? route.query.announcement : undefined, true)
                  "
                >
                  {{ t("updates.retry") }}
                </button>
              </div>
              <template v-else-if="!busy && active">
                <div class="bell__meta">
                  <strong v-if="!mobile">{{ category(tab) }}</strong>
                  <small>{{
                    active.notice
                      ? new Date(active.startsAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })
                      : date(active.startsAt)
                  }}</small>
                </div>
                <AnnouncementBody :copy="active" @follow="follow" />
                <RouterLink
                  v-if="active.notice && noticeUpdateNote(active.notice)"
                  class="bell__log link"
                  :to="lp('/me/notifications#notice-' + encodeURIComponent(active.id))"
                  @click="follow"
                  >{{ t("cardUpdate.notice.showUpdateLog") }}</RouterLink
                >
                <div v-if="active.notice && active.button" class="bell__cta-wrap">
                  <AnnouncementLink
                    class="btn btn--primary btn--lg bell__cta"
                    :href="active.button.href"
                    @click="follow"
                    >{{ active.button.label }}</AnnouncementLink
                  >
                </div>
              </template>
              <div v-else-if="!busy" class="bell__state" role="status">
                <template v-if="tab === 'personal'">{{ t("notifications.empty") }}</template>
                <template v-else
                  ><strong>{{ t("announcements.empty." + tab) }}</strong
                  ><span>{{ t("announcements.hint." + tab) }}</span></template
                >
              </div>
            </div>
            <footer v-if="!inDetail" class="bell__foot">
              <button class="bell__action" :disabled="!count(tab) || busy || failed" @click="readAll">
                {{ t("notifications.readAll") }}
              </button>
              <RouterLink class="bell__all" :to="footerPath" @click="close(true)">{{
                t(tab === "personal" ? "notifications.viewAll" : "nav.updates")
              }}</RouterLink>
            </footer>
          </div>
        </template>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.bell {
  position: relative;
  display: inline-flex;
}
.bell__btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  background: transparent;
  border: 0;
  border-radius: var(--r-pill);
  color: var(--text-2);
  cursor: pointer;
  transition:
    background var(--dur) var(--ease),
    color var(--dur) var(--ease);
}
.bell__btn:hover,
.bell__btn[aria-expanded="true"] {
  background: var(--surface-2);
  color: var(--text);
}
.bell__btn svg {
  width: 18px;
  height: 18px;
}
.bell__count {
  position: absolute;
  top: 2px;
  right: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: var(--r-pill);
  background: var(--danger);
  color: var(--on-danger);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}
.bell__scrim {
  position: fixed;
  inset: 0;
  z-index: 104;
  background: var(--modal-scrim);
  display: grid;
  place-items: center;
}
.bell__panel {
  position: relative;
  z-index: 105;
  display: flex;
  flex-direction: column;
  width: min(920px, 100vw - 48px);
  height: min(640px, 80dvh);
  padding: 0;
  border-radius: var(--r-lg);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-md);
  overflow: hidden;
  overflow-wrap: anywhere;
}
.bell__panel:lang(ko) {
  word-break: keep-all;
}
.bell__panel:lang(ja) {
  word-break: auto-phrase;
}
.bell__head,
.bell__meta,
.bell__foot {
  display: flex;
  align-items: center;
  gap: var(--s-2);
}
.bell__head {
  flex: none;
  height: 64px;
  padding: 0 var(--s-3) 0 var(--s-5);
  border-bottom: 1px solid var(--line);
  font-size: 18px;
}
.bell__head strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bell__head small,
.bell__meta small {
  flex: none;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-2);
}
.bell__head small {
  font-size: 13px;
}
.bell__close,
.bell__back,
.bell__action,
.bell__item {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0;
}
.bell__close,
.bell__back {
  width: var(--h-lg);
  height: var(--h-lg);
  flex: none;
  display: grid;
  place-items: center;
  border-radius: var(--r-pill);
  font-size: 24px;
}
.bell__close {
  margin-inline-start: auto;
}
.bell__close:hover,
.bell__item:hover,
.bell__back:hover {
  background: var(--surface-2);
}
.bell__grid {
  display: grid;
  flex: 1;
  min-height: 0;
  grid-template-columns: 300px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr) auto;
}
.bell__left {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border-inline-end: 1px solid var(--line);
}
.seg {
  margin: var(--s-3);
  flex: none;
}
.seg__item {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--s-1);
  min-width: 0;
  padding-inline: 0;
}
.bell__list,
.bell__detail,
.bell__preview {
  overflow: auto;
  overscroll-behavior: contain;
  min-height: 0;
  scrollbar-width: thin;
}
.bell__list {
  flex: 1;
  padding: var(--s-1) var(--s-3);
}
.bell__list .btn {
  width: 100%;
}
.bell__item {
  display: grid;
  width: 100%;
  gap: var(--s-1);
  padding: var(--s-3);
  border-radius: var(--r-md);
  text-align: start;
  margin-bottom: var(--s-1);
  line-height: 1.5;
}
.bell__item--unread {
  background: var(--accent-tint);
}
.bell__item[aria-current] {
  background: var(--surface-2);
  box-shadow: inset 0 0 0 1px var(--line-strong);
}
.bell__item--pinned {
  position: relative;
}
.bell__item--pinned::before {
  content: "";
  position: absolute;
  inset: 8px auto 8px 0;
  width: 3px;
  border-radius: var(--r-pill);
  background: var(--warning-text);
}
.bell__meta {
  min-width: 0;
  flex-wrap: wrap;
  font-size: 13px;
}
.bell__dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--danger);
}
.bell__meta .bell__dot {
  margin-inline-start: auto;
}
.bell__chip {
  font-weight: 600;
  white-space: nowrap;
  padding: 2px 7px;
  font-size: 12px;
  border-radius: var(--r-pill);
  background: var(--surface-2);
  color: var(--text-2);
}
.bell__text,
.bell__note {
  font-size: 14px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.bell__note {
  font-size: 13px;
  color: var(--text-2);
  white-space: pre-wrap;
}
.bell__detail {
  grid-area: 1/2/3/3;
  padding: var(--s-6) 36px;
}
.bell__letter:lang(ko) {
  word-break: keep-all;
}
.bell__letter:lang(ja) {
  word-break: auto-phrase;
}
.bell__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--s-3);
  min-height: 100%;
  font-size: 14px;
  color: var(--text-2);
  text-align: center;
}
.bell__state strong {
  font-size: 18px;
  color: var(--text);
}
.bell__foot {
  border-top: 1px solid var(--line);
  border-inline-end: 1px solid var(--line);
  min-height: 48px;
  padding: 0 var(--s-4);
  justify-content: space-between;
  font-size: 13px;
  color: var(--accent-text);
}
.bell__foot > * {
  display: flex;
  align-items: center;
  min-height: var(--h-sm);
  font-size: inherit;
}
.bell__action:disabled {
  color: var(--text-3);
  cursor: default;
}
.bell__log {
  display: inline-flex;
  align-items: center;
  min-height: var(--h-lg);
}
.bell__cta-wrap {
  margin-top: var(--s-5);
}
.bell__expired {
  color: var(--text-2);
  font-size: 13px;
  padding: var(--s-2) var(--s-4);
  background: var(--surface-2);
}
.ghost {
  height: 96px;
  margin: 0 0 var(--s-3);
  border-radius: var(--r-md);
}
.bell__detail .ghost:first-child {
  width: 70%;
  height: 32px;
}
.bell__panel.is-popup {
  width: min(440px, 100vw - 32px);
  height: auto;
  max-height: 80dvh;
  --announcement-title: 20px;
}
.is-popup .bell__head {
  border: 0;
  height: 56px;
}
.bell__preview {
  padding: 0 var(--s-5) var(--s-4);
}
@media (max-width: 860px) {
  .bell__panel:not(.is-popup) {
    width: 100vw;
    height: 100vh;
    height: 100dvh;
    border-radius: 0;
    padding-top: env(safe-area-inset-top, 0px);
    --announcement-title: 20px;
  }
  .bell__head {
    height: 56px;
    padding-inline: var(--s-4) var(--s-2);
    font-size: 16px;
  }
  .bell__grid {
    display: flex;
    flex-direction: column;
  }
  .bell__left {
    flex: 1;
    border: 0;
  }
  .bell__foot > * {
    min-height: var(--h-lg);
  }
  .bell__foot {
    flex: none;
    border-inline: 0;
    padding-bottom: env(safe-area-inset-bottom, 0px);
    min-height: calc(48px + env(safe-area-inset-bottom, 0px));
  }
  .bell__detail {
    padding: var(--s-5) var(--s-4) calc(var(--s-5) + env(safe-area-inset-bottom, 0px));
    flex: 1;
  }
  .bell__grid:has(.bell__detail) .bell__left {
    flex: 0 1 auto;
  }
  .bell__grid:has(.bell__detail) .bell__list {
    flex: 0 1 auto;
    max-height: 30dvh;
  }
  .bell__detail.has-action {
    padding-bottom: calc(92px + env(safe-area-inset-bottom, 0px));
  }
  .bell__cta-wrap {
    position: absolute;
    inset: auto 0 0;
    padding: var(--s-3) var(--s-4) calc(var(--s-3) + env(safe-area-inset-bottom, 0px));
    border-top: 1px solid var(--line);
    background: color-mix(in srgb, var(--bg) 84%, transparent);
    backdrop-filter: blur(16px) saturate(1.2);
  }
  .bell__cta {
    width: 100%;
  }
}
@media (max-width: 480px) {
  .bell__scrim.is-popup {
    align-items: end;
  }
  .bell__panel.is-popup {
    width: 100vw;
    border-radius: 24px 24px 0 0;
    max-height: 78dvh;
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
}
</style>
<style>
body[data-announcement-popup] :is(.toast, .install, .download-banner) {
  visibility: hidden;
}
</style>
