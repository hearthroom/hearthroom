<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import type { SiteNotice, SiteNoticeLocale } from "../../../shared/site-notice";
import { mainSiteLinks } from "@/lib/site";
import { useLocalePath } from "@/lib/use-locale";

const props = defineProps<{
  notice: SiteNotice;
  text: string;
  lang: SiteNoticeLocale;
  mode: "site" | "bare" | "play";
}>();
const emit = defineEmits<{ height: [pixels: number]; dismiss: []; follow: [] }>();

const { lp, locale } = useLocalePath();
const root = ref<HTMLElement | null>(null);
const message = ref<HTMLElement | null>(null);
const expanded = ref(false);
const clipped = ref(false);
const play = computed(() => props.mode === "play");
const inlineExpanded = computed(() => expanded.value && !play.value);
const detailHref = computed(() => {
  const link = props.notice.link;
  if (!link?.startsWith("/")) return link;
  const site = mainSiteLinks({ locale: locale.value, lp });
  const localized = /^\/(?:zh-Hans|en|ja|ko)(?:[/?#]|$)/.test(link) ? link : site.lp(link);
  return play.value || site.origin !== location.origin ? site.origin + localized : localized;
});
const usesAnchor = computed(() => !!detailHref.value && !detailHref.value.startsWith("/"));
const opensNewTab = computed(() => play.value || (props.notice.link != null && !props.notice.link.startsWith("/")));

function measure() {
  if (message.value && !inlineExpanded.value) {
    clipped.value = message.value.scrollHeight > message.value.clientHeight;
  }
  const height = root.value?.getBoundingClientRect().height ?? 0;
  emit("height", height);
}

let observer: ResizeObserver | undefined;
onMounted(() => {
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(measure);
    if (root.value) observer.observe(root.value);
    if (message.value) observer.observe(message.value);
  }
  window.addEventListener("resize", measure);
  void document.fonts?.ready.then(() => { if (root.value) measure(); });
  measure();
});
onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener("resize", measure);
  emit("height", 0);
});
watch([() => props.notice.id, () => props.text, () => props.mode], async () => {
  expanded.value = false;
  await nextTick();
  measure();
});
watch(expanded, () => { void nextTick(measure); });
</script>

<template>
  <aside ref="root" class="site-notice" :class="`site-notice--${mode}`" role="region" :aria-label="$t('siteNotice.region')">
    <div class="site-notice__row">
      <svg class="site-notice__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>
      </svg>
      <p ref="message" :id="play ? undefined : 'site-notice-message'" class="site-notice__message"
        :class="{ 'site-notice__message--clamp': !inlineExpanded }" :lang="lang" :aria-hidden="play && expanded || undefined">{{ text }}</p>
      <div v-if="detailHref || clipped || expanded" class="site-notice__actions">
        <component v-if="detailHref" :is="usesAnchor ? 'a' : RouterLink"
          class="btn btn--sm btn--ghost site-notice__action site-notice__link"
          v-bind="usesAnchor
            ? { href: detailHref, target: opensNewTab ? '_blank' : undefined, rel: opensNewTab ? 'noopener noreferrer' : undefined }
            : { to: detailHref }"
          @click="emit('follow')" @auxclick.middle="emit('follow')">
          {{ $t('siteNotice.details') }}
          <svg v-if="play" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 18 18 6m-9 0h9v9"/></svg>
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>
        </component>
        <button v-if="clipped || expanded" type="button" class="btn btn--sm btn--ghost site-notice__action"
          :aria-expanded="expanded" aria-controls="site-notice-message" @click="expanded = !expanded">
          {{ $t(expanded ? 'siteNotice.less' : 'siteNotice.more') }}
        </button>
      </div>
      <button type="button" class="btn btn--sm btn--ghost btn--icon site-notice__action site-notice__close"
        :aria-label="$t('dialog.close')" @click="emit('dismiss')">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg>
      </button>
    </div>
    <div v-if="play" v-show="expanded" class="site-notice__overlay">
      <p id="site-notice-message" class="site-notice__message" :lang="lang">{{ text }}</p>
    </div>
  </aside>
</template>

<style scoped>
.site-notice {
  width: 100%;
  flex: none;
  color: var(--text);
  background: var(--accent-tint);
  box-shadow: inset 0 -1px var(--line);
}
.site-notice--bare, .site-notice--play { padding-top: env(safe-area-inset-top, 0px); }
.site-notice--play { position: fixed; inset: 0 0 auto; z-index: 100; box-shadow: inset 0 -1px var(--line-strong); }
.site-notice__row {
  max-width: var(--page);
  margin-inline: auto;
  padding: var(--s-2) max(var(--s-5), env(safe-area-inset-right, 0px)) var(--s-2) max(var(--s-5), env(safe-area-inset-left, 0px));
  display: flex;
  align-items: flex-start;
  gap: var(--s-2);
}
.site-notice__icon { flex: 0 0 16px; width: 16px; height: 16px; margin-top: 3px; color: var(--accent-text); }
.site-notice__message {
  align-self: center;
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.site-notice__message:lang(ko) { word-break: keep-all; }
.site-notice__message:lang(ja) { word-break: auto-phrase; }
.site-notice__message--clamp { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.site-notice__actions { display: flex; align-items: center; gap: var(--s-1); }
.site-notice__action { position: relative; padding-inline: var(--s-2); font-size: 14px; white-space: nowrap; }
.site-notice__action::after { content: ""; position: absolute; inset-inline: 0; top: 50%; height: var(--h-lg); transform: translateY(-50%); }
.site-notice__action:hover { background: color-mix(in srgb, var(--accent) 12%, transparent); }
.site-notice__link { color: var(--accent-text); font-weight: 600; }
.site-notice__action svg { width: 16px; height: 16px; }
.site-notice__close { width: var(--h-sm); flex: 0 0 var(--h-sm); padding: 0; }
.site-notice__close::after {
  inset-inline: auto;
  left: 50%;
  width: var(--h-lg);
  transform: translate(-50%, -50%);
}
.site-notice__overlay {
  position: absolute;
  inset: 100% 0 auto;
  max-height: 40dvh;
  overflow: auto;
  padding: var(--s-3) max(var(--s-5), calc((100% - var(--page)) / 2 + var(--s-5)));
  background: var(--accent-tint);
  box-shadow: inset 0 -1px var(--line-strong);
}
@media (max-width: 759px) {
  .site-notice__row {
    padding-inline: max(var(--s-4), env(safe-area-inset-left, 0px)) max(var(--s-3), env(safe-area-inset-right, 0px));
    display: grid;
    grid-template-columns: 16px minmax(0, 1fr) var(--h-sm);
    row-gap: var(--s-1);
  }
  .site-notice__message { grid-column: 2; grid-row: 1; align-self: start; }
  .site-notice__actions { grid-column: 2; grid-row: 2; margin-inline-start: calc(-1 * var(--s-2)); }
  .site-notice__close { grid-column: 3; grid-row: 1; }
}
</style>
