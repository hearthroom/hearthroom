<script setup lang="ts">
import {onMounted,onUnmounted,ref} from 'vue';
import {useLocalePath} from '@/lib/use-locale';
import {isStandalone} from '@/lib/pwa';
import {dismissAndroidBanner,readAndroidBannerDismissed,shouldShowAndroidBanner} from '@/lib/download';
const {lp}=useLocalePath();
// 只有 Android 瀏覽器、不在 App／已安裝的 PWA 裡、沒按過關閉才出現（規則在 lib/download.ts）。
const visible=ref(shouldShowAndroidBanner({ua:navigator.userAgent,standalone:isStandalone(),dismissed:readAndroidBannerDismissed()}));

// 自動收起只影響這次瀏覽，只有按關閉才記住。鍵盤操作時保留焦點。
let timer: number | undefined;
function pause() { window.clearTimeout(timer); }
function startTimer() {
  pause();
  timer = window.setTimeout(() => { visible.value = false; }, 8000);
}
onMounted(() => { if (visible.value) startTimer(); });
onUnmounted(pause);
function close() {
  pause();
  visible.value = false;
  dismissAndroidBanner();
}
</script>
<template>
  <aside v-if="visible" class="download-banner" :aria-label="$t('download.bannerTitle')" @focusin="pause" @focusout="startTimer">
    <RouterLink class="download-banner__link" :to="lp('/download')" :title="$t('download.bannerBody')">
      <img src="/mascot/suki-mark.webp" width="32" height="32" alt="" />
      <strong>{{ $t('download.bannerTitle') }}</strong>
      <span class="btn btn--primary btn--sm">{{ $t('download.bannerAction') }}</span>
    </RouterLink>
    <button type="button" class="btn btn--icon btn--ghost download-banner__close" :aria-label="$t('dialog.close')" @click="close">
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none" /></svg>
    </button>
  </aside>
</template>
<style scoped>
.download-banner {
  position: fixed; z-index: 49; bottom: calc(var(--s-4) + env(safe-area-inset-bottom, 0px));
  left: var(--s-3); right: var(--s-3); width: fit-content; max-width: calc(100% - 2 * var(--s-3)); margin-inline: auto;
  display: flex; align-items: center; padding: var(--s-1); border-radius: 28px;
  background: var(--surface); box-shadow: 0 0 0 1px var(--line), var(--shadow-md);
  animation: download-in var(--dur-slow) var(--ease);
}
@keyframes download-in { from { opacity: 0; transform: translateY(12px); } }
.download-banner__link {
  display: flex; align-items: center; gap: var(--s-2); min-width: 0; min-height: 44px;
  padding-left: var(--s-2); border-radius: var(--r-pill); font-size: 14px; line-height: 1.3;
}
.download-banner__link img { flex: none; }
.download-banner__link strong { font-weight: 600; overflow-wrap: anywhere; }
.download-banner__link .btn { flex: none; height: 32px; }
.download-banner__close { flex: none; width: 44px; height: 44px; }
.download-banner__close svg { width: 16px; height: 16px; }
@media (max-width: 360px) {
  .download-banner__link { font-size: 13px; gap: 6px; padding-left: var(--s-1); }
  .download-banner__link .btn { padding-inline: 10px; }
}
/* 導覽、其他提示和篩選選單優先。 */
main[inert] .download-banner,
body:has(.install, .pass-levelup, .toast:not([hidden]), .nudge, .coach, .rprompt, #discovery-tags-panel, [data-discovery-overlay]) .download-banner { display: none; }
</style>
