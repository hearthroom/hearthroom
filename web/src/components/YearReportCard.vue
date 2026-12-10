<script setup lang="ts">
/**
 * 「我的」頁頂部的年報入口（owner 2026-12-10）：年報窗內、這台裝置還沒看過才出現。
 * 版面照簽到卡（同一列、同樣的縮圖與按鈕），縮圖用年報封面那個禮物；關掉或打開年報後就不再出現。
 */
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { useLocalePath } from "@/lib/use-locale";
import { markYearReportSeen, YEAR, yearReportNudge } from "@/lib/year-report";

const { t } = useI18n();
const { lp } = useLocalePath();
const shown = ref(yearReportNudge());

function dismiss() {
  markYearReportSeen();
  shown.value = false;
}
</script>

<template>
  <div v-if="shown" class="yrc panel">
    <RouterLink :to="lp(`/${YEAR}`)" class="yrc__link">
      <img class="yrc__art" src="/skins/xmas/gift.webp" alt="" width="56" height="56" decoding="async" />
      <span class="yrc__text">
        <strong>{{ t("yearReport.card.title", { year: YEAR }) }}</strong>
        <span class="yrc__body">{{ t("yearReport.card.body") }}</span>
      </span>
      <span class="btn btn--primary">{{ t("yearReport.card.open") }}</span>
    </RouterLink>
    <button type="button" class="btn btn--ghost btn--icon yrc__close" :aria-label="t('yearReport.card.dismiss')" @click="dismiss">
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
    </button>
  </div>
</template>

<style scoped>
/* 照簽到卡：放不下時按鈕換到下一列、滿寬；文字欄至少 200（標題比簽到卡長，手機上一律換列），關閉鈕在最右，44 見方 */
.yrc { width: 100%; display: flex; align-items: center; gap: var(--s-1); padding-right: var(--s-1); }
.yrc__link { flex: 1 1 auto; min-width: 0; min-height: 72px; display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2) var(--s-3); padding: var(--s-2) var(--s-2) var(--s-2) var(--s-2); color: inherit; text-decoration: none; border-radius: inherit; transition: background var(--dur) var(--ease); }
.yrc__link:hover { background: var(--surface-2); }
.yrc__art { flex: none; width: 56px; height: 56px; border-radius: var(--r-md); object-fit: contain; background: var(--accent-tint); }
.yrc__text { flex: 9999 1 200px; min-width: 200px; display: grid; gap: 2px; }
.yrc__text strong { font-size: 15px; font-weight: 600; }
.yrc__body { font-size: 13px; color: var(--text-2); }
.yrc__link .btn { flex: 1 0 auto; min-height: 44px; pointer-events: none; }
.yrc__close { flex: none; width: 44px; height: 44px; align-self: flex-start; margin-top: var(--s-1); }
</style>
