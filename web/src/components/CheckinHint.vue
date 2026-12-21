<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { checkinLikelyPending, useCheckin } from '@/lib/checkin-store';
import { signedInGuess, signedInHint } from '@/lib/signin-hint';
import { useSession } from '@/lib/session';
import { useLocalePath } from '@/lib/use-locale';
import { headerOverlaysKey } from '@/lib/site-links';
import { useMediaQuery } from '@/lib/use-media';
import { festiveOn } from '@/lib/appearance';
const checkin = useCheckin(), session = useSession(), { lp } = useLocalePath();
const overlays = inject(headerOverlaysKey, new Set<symbol>());
const narrow = useMediaQuery('(max-width: 700px)');
const visible = ref(false), used = ref(false);
// 手機上提示佔一條 56px 的位置。等面板讀回才插進來，下面的首頁整片往下跳；所以照上次看到的狀態先留好，
// 讀回確定今天不用提示（別台裝置簽過、獎勵沒開）才收起來。提示關掉（8 秒到、按 ×、選單蓋上、別處簽到了）時，
// 位置用一段高度收合還回去，不留一條空白（12-21 玩家回報：分頁列下面多一塊空白）。
// 本機沒記過帳號、但這次開頁帶著登入 cookie（新裝置）：沒有簽到紀錄可查，當今天還沒簽（-1 不會對上任何紀錄）
const reserved = ref(narrow.value && checkinLikelyPending(session.me?.accountNumId ?? (session.ready ? null : signedInHint() ?? (signedInGuess() ? -1 : null))));
const placement = ref<Record<string, string>>({});
let timer: ReturnType<typeof setTimeout> | undefined;
const knownPending = computed(() => !!session.me && !!checkin.panel && !checkin.loading && !checkin.error && !checkin.disabled && checkin.canCheckIn);
/** 面板讀回了（或確定讀不到、沒開）：今天要不要提示已經知道 */
const known = computed(() => !session.me ? session.ready : !checkin.loading && (!!checkin.panel || !!checkin.error || checkin.disabled));
watch(known, (now) => { if (now && !used.value && !knownPending.value) reserved.value = false; }, { immediate: true });
const releasing = ref(false);
let releaseTimer: ReturnType<typeof setTimeout> | undefined;
/** 收合跑完（或減少動態時沒有過渡）才把保留位整個拿掉；那時高度已經是 0，拿掉不會再動 */
function released() { clearTimeout(releaseTimer); releasing.value = false; reserved.value = false; }
function close() {
  visible.value = false; clearTimeout(timer);
  if (!reserved.value || releasing.value) return;
  releasing.value = true;
  releaseTimer = setTimeout(released, 600);
}
async function locate() {
  await nextTick();
  const header = document.querySelector<HTMLElement>('.header');
  const credits = document.querySelector<HTMLElement>('.acct__credits');
  const avatar = document.querySelector<HTMLElement>('.acct__btn');
  const anchor = credits && credits.getBoundingClientRect().width ? credits : avatar;
  if (!header || !anchor) return;
  const rect = anchor.getBoundingClientRect();
  placement.value = { top: `${header.getBoundingClientRect().bottom + 8}px`, right: `${Math.max(16, innerWidth - rect.right)}px` };
}
watch([knownPending, () => overlays.size], ([pending, open]) => {
  // 還不知道今天要不要提示時不動保留位（首繪的預留留到讀回）；出現過又變成不用提示才收
  if (!pending) { if (visible.value) close(); return; }
  // 選單開著：出現過的提示收掉（連同位置）；還沒出現過的先不出，位置留給選單關上後那一次
  if (open) { if (used.value) close(); return; }
  if (used.value) return;
  used.value = true; visible.value = true; reserved.value = narrow.value;
  void locate(); timer = setTimeout(close, 8000);
}, { immediate: true });
// Account changes dismiss this page's hint; a prior member's pending state cannot reappear.
// 第一次讀到身分（undefined → id）不算換帳號：那時首繪預留的位置還要留給接著出現的提示
watch(() => session.me?.accountNumId, (now, before) => { if (before !== undefined && now !== before) close(); });
watch(narrow, value => { if (value && visible.value) reserved.value = true; });
window.addEventListener('resize', locate);
onBeforeUnmount(() => { clearTimeout(timer); clearTimeout(releaseTimer); window.removeEventListener('resize', locate); });
</script>
<template>
  <div class="checkin-hint-slot" :class="{ 'checkin-hint-slot--reserved': reserved, 'checkin-hint-slot--releasing': releasing }" @transitionend.self="releasing && released()">
    <aside v-if="visible" class="checkin-hint panel" :style="narrow ? undefined : placement" data-checkin-hint>
      <RouterLink :to="lp('/checkin')" @click="close">{{ $t(festiveOn() ? 'home.checkinHint.xmas' : 'home.checkinHint') }}</RouterLink>
      <button type="button" class="btn btn--ghost btn--icon btn--sm" :aria-label="$t('home.checkinHintDismiss')" @click="close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
    </aside>
  </div>
</template>
<style scoped>
.checkin-hint-slot { display: contents; }
.checkin-hint { position: fixed; z-index: 20; width: max-content; max-width: min(240px, calc(100vw - 32px)); display: flex; align-items: center; gap: var(--s-2); padding: var(--s-2); }
.checkin-hint a { min-width: 0; min-height: var(--h-sm); display: flex; align-items: center; font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; color: var(--text-2); }
.checkin-hint button { flex: none; width: var(--h-sm); }
.checkin-hint svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.75; }
@media(max-width:700px) {
  .checkin-hint-slot--reserved { display: block; min-height: 56px; position: relative; transition: min-height var(--dur-slow) var(--ease); }
  .checkin-hint-slot--releasing { min-height: 0; }
  .checkin-hint { position: absolute; top: var(--s-2); right: var(--s-4); }
}
</style>
