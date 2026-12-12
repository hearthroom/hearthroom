<script setup lang="ts">
/**
 * 每天第一次進首頁，桌寵彈出的新手七日提示（ui.md §15.3、art.md §12）。
 * 卡片疊在桌寵正上方、跟著她走；沒有遮罩、不鎖捲動、不自動收起，只有兩顆按鈕。
 * 首頁常駐卡載好之後 1.2 秒才出現；彈過就記在帳號上，換裝置不重複彈。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { useCheckin } from "@/lib/checkin-store";
import { newcomerGoalCopy, newcomerPlayGoal, newcomerSukiKey, newcomerView } from "@/lib/checkin";
import { loadPrompt, markPrompt, newcomerPrompt } from "@/lib/newcomer-prompt";
import { startNewcomerTour } from "@/lib/newcomer-tour";
import { firstTourPending } from "@/lib/onboarding";
import { tourState } from "@/lib/coach-tour";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { glueUnits } from "@/lib/format";
import { suki } from "@/pet/events";
import { nudgeAnchor } from "@/pet/placement";

const store = useCheckin();
const session = useSession();
const router = useRouter();
const { t, locale } = useI18n();
const { lp } = useLocalePath();

// 首次導覽在走或還會出現時先等它（導覽優先）；不會出現的語言或裝置不等
const view = computed(() => (session.me && store.panel && !tourState.step && !firstTourPending(String(locale.value), session.profile?.memberSince) ? newcomerView(store.panel) : null));
const goal = computed(() => {
  const { key, n } = newcomerGoalCopy(store.panel?.newcomer, view.value?.day ?? 0);
  return view.value ? glueUnits(t(key, { n }, n)) : "";
});
// 達標未領也不彈：首頁常駐卡已經有「領取」，只留一個入口
const due = computed(() => !!view.value && !view.value.todayDone && !view.value.claimable && !view.value.finished && newcomerPrompt.loaded && !newcomerPrompt.shown && !newcomerPrompt.later && !newcomerPrompt.thisVisit);
const pos = ref<{ right: number; bottom: number; tail?: number } | null>(null);
const card = ref<HTMLElement | null>(null);
let timer = 0;
let follow = 0;

/** 卡片底邊＝桌寵頂邊＋10；桌寵不在（關掉了）就貼右下角。 */
function place() {
  const pet = document.querySelector<HTMLElement>(".suki-pet");
  const r = pet?.getBoundingClientRect();
  if (!r || !r.width) { pos.value = { right: 16, bottom: 16 }; return; }
  if (!pet!.classList.contains("suki-pet--mobile")) { pos.value = { right: Math.max(8, innerWidth - r.right), bottom: Math.max(8, innerHeight - r.top + 10) }; return; }
  // 卡寬：畫出來了就量，還沒畫出來照 CSS 的寬（760 以下 min(195px, 50vw)）
  const cardW = card.value?.offsetWidth || (innerWidth <= 760 ? Math.min(195, innerWidth / 2) : 280);
  pos.value = { ...nudgeAnchor(innerWidth, r, cardW), bottom: Math.max(8, innerHeight - r.top + 10) };
}

watch(due, (now) => {
  window.clearTimeout(timer);
  if (!now) return;
  timer = window.setTimeout(async () => {
    if (!due.value || document.querySelector(".coach, .stage-wrap, .dlg-backdrop")) return;
    place();
    newcomerPrompt.showing = true;
    const token = await session.accessToken().catch(() => null);
    if (token) void markPrompt(token, "shown");
  }, 1200);
}, { immediate: true });

// 登入狀態常常比首頁晚到：等到有人登入再讀今天彈過了沒
watch(() => session.me?.accountNumId, async (id) => {
  if (!id || newcomerPrompt.loaded) return;
  const token = await session.accessToken().catch(() => null);
  if (token) await loadPrompt(token);
}, { immediate: true });
onMounted(() => { follow = window.setInterval(() => { if (newcomerPrompt.showing) place(); }, 500); });
onBeforeUnmount(() => { window.clearTimeout(timer); window.clearInterval(follow); newcomerPrompt.showing = false; });

function go() {
  newcomerPrompt.showing = false;
  if (view.value) startNewcomerTour(view.value.day, router, lp, newcomerPlayGoal(store.panel?.newcomer, view.value.day));
}
async function later() {
  newcomerPrompt.showing = false;
  suki({ type: "cheer", mood: "ok" });
  const token = await session.accessToken().catch(() => null);
  if (token) void markPrompt(token, "later");
}
function onKey(e: KeyboardEvent) { if (e.key === "Escape") void later(); }
</script>

<template>
  <section
    v-if="newcomerPrompt.showing && view" ref="card" class="nudge panel" role="status" :style="pos ? { right: `${pos.right}px`, bottom: `${pos.bottom}px`, ...(pos.tail === undefined ? {} : { '--tail': `${pos.tail}px` }) } : {}"
    :aria-label="t('newcomer.prompt.title', { n: view.day })" @keydown="onKey"
  >
    <span class="nudge__title">{{ t("newcomer.prompt.title", { n: view.day }) }}</span>
    <p class="nudge__line">{{ t(newcomerSukiKey(store.panel?.newcomer, view.day)) }}</p>
    <strong class="nudge__goal">{{ goal }}</strong>
    <button type="button" class="btn btn--primary nudge__btn" @click="go">{{ t("newcomer.prompt.go") }}</button>
    <button type="button" class="btn btn--ghost nudge__btn" @click="later">{{ t("newcomer.prompt.later") }}</button>
  </section>
</template>

<style scoped>
/* 跟桌寵同一層（45）：在頁面內容之上、在彈層與引導之下 */
.nudge {
  position:fixed; z-index:45; width:280px; padding:var(--s-3) var(--s-4) var(--s-4); display:grid; gap:var(--s-2);
  box-shadow:0 0 0 1px var(--line), var(--shadow-md); animation:nudge-in var(--dur-slow) var(--ease) both;
}
.nudge::after { content:""; position:absolute; right:var(--tail, 40px); bottom:-7px; width:14px; height:14px; background:var(--surface); transform:rotate(45deg); box-shadow:1px 1px 0 0 var(--line); }
.nudge__title { font-size:12px; color:var(--text-2); }
.nudge__line { margin:0; font-size:13px; line-height:1.55; color:var(--text); display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; text-wrap:pretty; }
.nudge__goal { font-size:13px; line-height:1.45; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.nudge__btn { width:100%; height:var(--h-lg); }
@keyframes nudge-in { from { opacity:0; transform:translateY(8px); } to { opacity:1; transform:none; } }
@media (max-width: 760px) { .nudge { width:min(195px, 50vw); padding:var(--s-3); } }
@media (max-height: 480px) { .nudge__line { display:none; } }
:lang(ko) .nudge__line, :lang(ko) .nudge__goal { word-break:keep-all; }
</style>
