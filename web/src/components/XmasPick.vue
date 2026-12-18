<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import CardTile from "./CardTile.vue";
import { COMMUNITY_API } from "@/lib/config";
import { contentLang } from "@/lib/i18n";
import { festiveOn } from "@/lib/appearance";
import { useSession } from "@/lib/session";
import type { CommunityCard } from "@/lib/types";
import { XMAS_2026 } from "../../../shared/xmas-2026";

/**
 * 首頁的聖誕精選：活動期間是目前熱度的前幾名，結算後是得獎名單，展示到 showcaseEnd。
 * 限制級作品照常排名與得獎，只是不上這裡；名次照實際名次寫，中間空的號碼就是那幾張。
 * 開關與預覽資格跟其他節日元素同一套（festiveOn）；伺服器也照同一個開關與時段回 404。
 */
type Pick = { phase: "live" | "final"; items: { rank: number; card: CommunityCard }[] };
const PICK = XMAS_2026.pick;
/** 有獎的名次數：獎勵表最後一檔 */
const TOP = Math.max(...Object.keys(PICK.rewards).map(Number));
const START = Date.parse(PICK.publish.start), END = Date.parse(PICK.publish.end), SETTLE = Date.parse(PICK.settle), SHOWCASE_END = Date.parse(PICK.showcaseEnd);

const { t, locale } = useI18n();
const session = useSession();
const pick = ref<Pick | null>(null);
let request = 0;
watch([() => festiveOn(Date.now(), SHOWCASE_END) && Date.now() >= START ? contentLang(locale.value) : null,
  () => session.profile?.showNsfw, () => session.profile?.unlockedTags?.join(",")], async ([lang]) => {
  const mine = ++request;
  pick.value = null;
  if (!lang) return;
  try {
    // 預覽模式要登入才看得到；正式開放後不帶也一樣
    const token = session.me ? await session.accessToken().catch(() => null) : null;
    const res = await fetch(`${COMMUNITY_API}/xmas2026/pick?lang=${encodeURIComponent(lang)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const body = res.ok ? await res.json() as Pick : null;
    if (mine === request) pick.value = body && Array.isArray(body.items) ? body : null;
  } catch { if (mine === request) pick.value = null; }
}, { immediate: true });

const day = (ms: number) => new Intl.DateTimeFormat(locale.value, { month: "numeric", day: "numeric", timeZone: "Asia/Taipei" }).format(ms);
const rule = computed(() => {
  // 結束時刻是 04:00 換日的那一刻，最後一個營業日是前一天
  const period = new Intl.DateTimeFormat(locale.value, { month: "numeric", day: "numeric", timeZone: "Asia/Taipei" }).formatRange(START, END - 86_400_000);
  return t(pick.value?.phase === "final" ? "xmasPick.ruleFinal" : "xmasPick.ruleLive", { period, days: PICK.heatDays, top: TOP, date: day(SETTLE) });
});
const skipped = computed(() => !!pick.value?.items.some((item, i) => item.rank !== i + 1));
</script>

<template>
  <section v-if="pick" class="xmas-pick" aria-labelledby="xmas-pick-title">
    <div class="xmas-pick__head">
      <h2 id="xmas-pick-title" class="xmas-pick__title">{{ $t("xmasPick.title") }}</h2>
      <span class="chip">{{ $t(pick.phase === "final" ? "xmasPick.final" : "xmasPick.live") }}</span>
    </div>
    <p class="xmas-pick__rule muted">{{ rule }}</p>
    <div v-if="pick.items.length" class="xmas-pick__rail">
      <CardTile v-for="item in pick.items" :key="item.card.id" :card="item.card" :rank="item.rank" discovery />
    </div>
    <p v-else class="subtle">{{ $t("xmasPick.empty") }}</p>
    <p v-if="skipped" class="xmas-pick__note subtle">{{ $t("xmasPick.adultHidden") }}</p>
  </section>
</template>

<style scoped>
.xmas-pick { margin-bottom: var(--s-5); }
.xmas-pick__head { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; }
/* 字級跟頁面本文同一套（body），不另訂數字：這個網站沒有字級 token */
.xmas-pick__title { margin: 0; font-size: inherit; font-weight: 700; }
.xmas-pick__rule { margin: var(--s-1) 0 var(--s-3); }
/* 一排橫捲，每張跟下面榜單的一欄一樣寬（--board-columns 由首頁給） */
.xmas-pick__rail {
  --cols: var(--board-columns, 2);
  display: grid; grid-auto-flow: column; gap: var(--s-4);
  grid-auto-columns: calc((100% - (var(--cols) - 1) * var(--s-4)) / var(--cols));
  overflow-x: auto; overscroll-behavior-x: contain; scroll-snap-type: x mandatory; padding-bottom: var(--s-2);
}
.xmas-pick__rail > * { scroll-snap-align: start; }
.xmas-pick__note { margin: var(--s-2) 0 0; }
</style>
