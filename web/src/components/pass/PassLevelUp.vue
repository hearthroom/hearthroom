<script setup lang="ts">
/**
 * 通行證升級提示：回到首頁或通行證頁時，上次看過之後升了級就出現一次。對話頁不出現（App 只在這兩頁掛它）。
 * 禮盒彈一下、星星閃一下；要求減少動態的人看到的是同樣內容的靜態提示。
 * 「加到主畫面」提示也貼在底部，它真的畫在畫面上時這張先等它收起（只是排隊、被延後時照常顯示）；z-index 49 壓過看板娘（45–48）、讓給一般提示（90）。
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { markLevelSeen, passViewFor, settledLevelUp, TIERS } from "@/lib/pass";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { installPrompt } from "@/lib/pwa";

const route = useRoute();
const session = useSession();
const { lp } = useLocalePath();
const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const onPass = computed(() => route.path === lp("/pass"));
const view = computed(() => passViewFor(String(session.me?.accountNumId)));
const levelUp = computed(() => view.value ? settledLevelUp.value : 0);
// 同步成功時仍可能有待發積分，所有已解鎖列都到帳才顯示收訖訊息。
const received = computed(() => {
  if (view.value?.state !== "ok") return false;
  const { rows, tier } = view.value.pass;
  return TIERS.slice(0, TIERS.indexOf(tier) + 1).every(row => rows[row][levelUp.value - 1]?.claimed);
});
</script>

<template>
  <div v-if="levelUp && !installPrompt.onScreen" class="pass-levelup panel" :class="{ 'pass-levelup--anim': !still }" role="status">
    <img class="pass-levelup__art" src="/skins/xmas/gift.webp" alt="" width="56" height="52" decoding="async" />
    <div class="pass-levelup__body">
      <p class="pass-levelup__title">{{ $t("pass.levelUp.title", { n: levelUp }) }}</p>
      <p v-if="received" class="muted">{{ $t("pass.levelUp.body") }}</p>
    </div>
    <div class="pass-levelup__actions">
      <RouterLink v-if="!onPass" :to="lp('/pass')" class="btn btn--primary btn--sm" @click="markLevelSeen()">{{ $t("pass.levelUp.view") }}</RouterLink>
      <button type="button" class="btn btn--sm" @click="markLevelSeen()">{{ $t("pass.levelUp.close") }}</button>
    </div>
  </div>
</template>

<style scoped>
.pass-levelup {
  position: fixed; left: 50%; bottom: calc(var(--s-5) + env(safe-area-inset-bottom, 0px)); z-index: 49; transform: translateX(-50%);
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3); width: min(460px, calc(100% - 2 * var(--s-3)));
  padding: var(--s-3) var(--s-4); box-shadow: var(--shadow-md);
}
.pass-levelup__art { width: 56px; height: auto; flex: none; }
.pass-levelup__body { flex: 1 1 12rem; min-width: 0; }
.pass-levelup__body p { margin: 0; }
.pass-levelup__title { font-weight: 700; font-size: 16px; }
.pass-levelup__body .muted { font-size: 13px; }
.pass-levelup__actions { display: flex; gap: var(--s-2); }
@media (pointer: coarse) { .pass-levelup__actions .btn { height: var(--h-lg); } }
.pass-levelup--anim { animation: pass-levelup-in var(--dur-slow) var(--ease) both; }
.pass-levelup--anim .pass-levelup__art { transform-origin: 50% 90%; animation: pass-levelup-pop 0.9s var(--ease) 0.2s both; }
@keyframes pass-levelup-in { from { opacity: 0; transform: translate(-50%, 12px); } to { opacity: 1; transform: translate(-50%, 0); } }
@keyframes pass-levelup-pop { 0% { transform: scale(0.6); } 45% { transform: scale(1.18) rotate(-6deg); } 70% { transform: scale(0.96) rotate(4deg); } 100% { transform: none; } }
</style>
