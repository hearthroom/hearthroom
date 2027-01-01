<script setup lang="ts">
/** 審核試玩：作者預設的擴充有幾個沒帶上、為什麼、怎麼補上。不擋試玩；收起後留一個小標籤，點了再展開。 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { adultAsk, askAdult } from "@/lib/adult-ask";
import { fetchSiteMe } from "@/lib/api";
import { foldOmitted, isOmittedFolded, omittedRows, type OmittedDefault } from "@/lib/review-omitted";
import { useSession } from "@/lib/session";

const props = defineProps<{ conversationId: string; items: OmittedDefault[]; settingsHref: string }>();
const session = useSession();
const { t, n } = useI18n();

const rows = computed(() => omittedRows(props.items, session.profile));
const fixable = computed(() => rows.value.some(({ row }) => row !== "regionUnavailable"));
const text = (key: string, count: number) => t(`play.reviewOmitted.${key}`, { n: n(count) }, count);

const folded = ref(false);
watch(() => props.conversationId, (id) => { folded.value = isOmittedFolded(id); }, { immediate: true });
const toggle = ref<HTMLButtonElement | null>(null);
async function fold(value: boolean) {
  folded.value = value;
  foldOmitted(props.conversationId, value);
  await nextTick();
  toggle.value?.focus({ preventScroll: true });
}

// 同意後那顆按鈕會消失，焦點交給收起鈕；取消時聲明窗自己會還回原按鈕。
async function confirmAdult() {
  if (!await askAdult()) return;
  await nextTick();
  toggle.value?.focus({ preventScroll: true });
}

// 國家／地區與成人內容也可能在另一個分頁改：回到這一頁時重讀帳號，那幾行才會跟著變。
async function refreshViewer() {
  if (document.hidden || rows.value.every(({ row }) => row === "ready" || row === "lookup")) return;
  // 讀取期間換了帳號、或同一頁剛完成確認，晚到的回應就不套用。
  const now = () => [session.me?.accountNumId, session.profile?.countryRegion, session.profile?.ageVerified, session.profile?.adultConsent, session.profile?.showNsfw].join();
  const before = now();
  try {
    const bearer = await session.accessToken();
    if (!bearer) return;
    const { countryRegion, ageVerified, adultConsent, showNsfw } = await fetchSiteMe(bearer);
    if (session.me && session.profile && now() === before) {
      Object.assign(session.profile, { countryRegion, ageVerified, adultConsent, showNsfw });
    }
  } catch { /* 讀不到就維持原樣，下次回來再讀 */ }
}
onMounted(() => document.addEventListener("visibilitychange", refreshViewer));
onBeforeUnmount(() => document.removeEventListener("visibilitychange", refreshViewer));
</script>

<template>
  <!-- 提示堆疊本身有位移，標籤要貼畫面右邊只能掛到外面 -->
  <Teleport v-if="folded" to="body">
    <button ref="toggle" type="button" class="omitted-chip" aria-expanded="false" :aria-label="text('chip', items.length)" @click="fold(false)">
      <span class="omitted-chip__face">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 21h20L12 3Z" /><path d="M12 9v5m0 3v1" /></svg>
        <span class="omitted-chip__count">{{ n(items.length) }}</span>
      </span>
    </button>
  </Teleport>
  <section v-else class="omitted" :class="{ 'omitted--behind': adultAsk.open }" role="status" data-review-omitted>
    <div class="omitted__head">
      <strong>{{ text("title", items.length) }}</strong>
      <button ref="toggle" type="button" class="omitted__fold" :tabindex="adultAsk.open ? -1 : undefined" aria-expanded="true" :aria-label="t('play.reviewOmitted.fold')" @click="fold(true)">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg>
      </button>
    </div>
    <ul class="omitted__rows">
      <li v-for="{ row, count } in rows" :key="row" :data-row="row">
        <span>{{ text(row, count) }}</span>
        <button v-if="row === 'adult'" type="button" class="omitted__action" :tabindex="adultAsk.open ? -1 : undefined" @click="confirmAdult">{{ t("play.reviewOmitted.adultAction") }}</button>
        <a v-else-if="row === 'regionUnset'" class="omitted__action" :href="settingsHref" target="_blank" rel="noopener">{{ t("play.reviewOmitted.regionAction") }}</a>
      </li>
    </ul>
    <p v-if="fixable" class="omitted__next">{{ t("play.reviewOmitted.next") }}</p>
  </section>
</template>

<style scoped>
.omitted { box-sizing: border-box; width: 100%; padding: var(--s-2) var(--s-4) var(--s-3); display: grid; gap: 6px; border: 1px solid var(--line-strong); border-left: 3px solid var(--warning-text); border-radius: var(--r-md); background: var(--surface); color: var(--text); box-shadow: var(--shadow-md); font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; pointer-events: auto; }
/* 提示堆疊在聲明窗上層：開著時先隱掉；仍可聚焦，關窗後焦點才回得到原按鈕。 */
.omitted--behind { opacity: 0; pointer-events: none; }
.omitted:lang(ko) { word-break: keep-all; }
.omitted:lang(ja) { word-break: auto-phrase; }
.omitted__head { display: flex; align-items: center; gap: var(--s-2); }
.omitted__head strong { flex: 1; min-width: 0; font-weight: 600; }
.omitted__fold { flex: none; display: grid; place-items: center; width: 44px; height: 44px; margin-right: calc(-1 * var(--s-2)); padding: 0; border: 0; background: none; color: var(--text-2); cursor: pointer; }
.omitted__rows { display: grid; gap: var(--s-1); margin: 0; padding: 0; list-style: none; }
.omitted__rows li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-1) var(--s-3); min-height: 28px; }
.omitted__rows li > span { flex: 1 1 150px; min-width: 0; }
.omitted__action { flex: none; display: inline-flex; align-items: center; min-height: var(--h-lg); padding: 0 14px; border: 1px solid color-mix(in srgb, var(--accent-text) 34%, transparent); border-radius: var(--r-pill); background: var(--accent-tint); color: var(--accent-text); font: inherit; font-size: 13px; font-weight: 600; text-decoration: none; cursor: pointer; }
.omitted__next { margin: 0; padding-top: var(--s-2); border-top: 1px solid var(--line); color: var(--text-2); font-size: 13px; }
/* 外圈 44 是點擊區，看得到的標籤 32 高 */
/* 遊戲卡把設定鍵放在右上第一排：整頁舞台在 y 8–52，從頁首下方開始的舞台在 y 60–104。標籤從 108 起，兩種都讓開。 */
.omitted-chip { position: fixed; top: calc(108px + env(safe-area-inset-top, 0px)); right: calc(var(--s-2) + env(safe-area-inset-right, 0px)); z-index: 99; display: grid; place-items: center; min-width: 56px; height: 44px; padding: 0; border: 0; background: none; cursor: pointer; }
.omitted-chip__face { display: flex; align-items: center; gap: 5px; height: 32px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--surface); color: var(--warning-text); box-shadow: var(--shadow-md); }
.omitted-chip__count { color: var(--text); font-size: 13px; font-weight: 600; line-height: 1; }
@media (min-width: 481px) { .omitted__fold { width: 32px; height: 32px; } .omitted__action { min-height: var(--h-md); } }
</style>
