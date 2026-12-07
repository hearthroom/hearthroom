<script setup lang="ts">
/**
 * 聖誕主題下右下角的「今日禮物」：今天還沒簽到時出現，點了去簽到頁；在簽到頁或簽過就收起來。
 * 擁有動態版時禮盒每隔幾秒搖一下，底下一團光在呼吸。
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useCheckin, useCheckinFreshOnShow } from "@/lib/checkin-store";
import { useLocalePath } from "@/lib/use-locale";

const { lp } = useLocalePath();
const route = useRoute();
const checkin = useCheckin();
useCheckinFreshOnShow();
const shown = computed(() => checkin.canCheckIn && !route.path.startsWith(lp("/checkin")));
</script>

<template>
  <RouterLink v-if="shown" :to="lp('/checkin')" class="skin-gift">
    <img src="/skins/xmas/gift.webp" alt="" width="72" height="67" decoding="async" />
    <span class="skin-gift__label">{{ $t("xmas.gift.label") }}</span>
  </RouterLink>
</template>

<style scoped>
.skin-gift {
  position: fixed; right: 18px; bottom: calc(70px + env(safe-area-inset-bottom, 0px)); z-index: 40;
  display: grid; justify-items: center; width: 84px; text-decoration: none;
}
.skin-gift::before {
  content: ""; position: absolute; inset: -6px -6px 10px; border-radius: 50%; opacity: 0.55;
  background: radial-gradient(closest-side, color-mix(in srgb, var(--accent) 60%, transparent), transparent 72%);
}
.skin-gift img { position: relative; width: 72px; height: auto; filter: drop-shadow(0 10px 14px rgba(0, 0, 0, 0.5)); }
.skin-gift__label {
  position: relative; margin-top: -10px; padding: 4px 10px; border-radius: var(--r-pill);
  background: var(--accent-grad); color: var(--on-accent); font-size: 12px; font-weight: 700; white-space: nowrap;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
}
:root.fx-on .skin-gift::before { animation: skin-gift-glow 2.4s ease-in-out infinite alternate; }
:root.fx-on .skin-gift img { transform-origin: 50% 90%; animation: skin-gift-shake 3.2s ease-in-out infinite; }
@keyframes skin-gift-glow { from { opacity: 0.4; transform: scale(0.9); } to { opacity: 0.95; transform: scale(1.18); } }
@keyframes skin-gift-shake {
  0%, 56%, 100% { transform: none; } 62% { transform: rotate(-10deg) translateY(-4px); } 68% { transform: rotate(9deg) translateY(-7px); }
  74% { transform: rotate(-7deg) translateY(-4px); } 80% { transform: rotate(5deg); } 88% { transform: rotate(-2deg); }
}
@media (max-width: 700px) {
  .skin-gift { right: 8px; bottom: calc(62px + env(safe-area-inset-bottom, 0px)); width: 70px; }
  .skin-gift img { width: 58px; }
  /* 標籤比禮盒寬（en、ja）：欄寬固定成禮盒寬，標籤靠右對齊往左長，不超出螢幕右緣 */
  .skin-gift { grid-template-columns: minmax(0, 1fr); }
  .skin-gift__label { justify-self: end; }
}
@media (prefers-reduced-motion: reduce) { .skin-gift::before, .skin-gift img { animation: none !important; } }
</style>
