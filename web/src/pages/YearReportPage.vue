<script setup lang="ts">
/**
 * 2026 年報（/2026）：年度稱號、這一年的數字、最常聊的三張卡、作者的數字，可以存成直式海報分享。
 * 只有本人看得到；一次掛載讀一次。年報窗外寫開放或結束的日期；Harbor 還沒好寫還在準備；活動沒開（404）回首頁。
 * AI 回覆次數照 Harbor 算（重新生成也算），跟成就頁的輪數算法不同，所以用「回覆了幾次」的說法，不放在一起。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { fetchReferral } from "@/lib/api";
import { useAppearance } from "@/lib/appearance";
import { whole } from "@/lib/format";
import { contentLang, pageTitle } from "@/lib/i18n";
import { loginPath } from "@/lib/login-return";
import { planDate } from "@/lib/period-plan";
import { downloadBlob, safeFileName } from "@/lib/save-file";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import {
  drawPoster, latestClock, loadYearReport, posterData, recordPoster, YEAR, YEAR_CUTOFF, YEAR_END, YEAR_START,
  type PosterCopy, type PosterData, type YearView,
} from "@/lib/year-report";
import { siteName } from "../../../shared/site-name";
import { yearTitle, type YearTitle } from "../../../shared/year-titles";

const { t, locale } = useI18n();
const route = useRoute();
const router = useRouter();
const session = useSession();
const { lp } = useLocalePath();
const { skin } = useAppearance();

const view = ref<YearView | null>(null);
const failed = ref(false);
/** 主視覺讀不到就整張拿掉，只留深色底，不露出破圖示 */
const heroArtFailed = ref(false);
const now = Date.now();

async function load() {
  failed.value = false;
  try {
    const token = await session.accessToken();
    // 有身分卻拿不到令牌＝登入過期：寫重新登入，不停在載入中
    if (!token) { view.value = { state: "denied" }; return; }
    const v = await loadYearReport(token, contentLang(locale.value));
    if (v.state === "gone") { void router.replace(lp("/")); return; }
    view.value = v;
  } catch {
    failed.value = true;
  }
}
onMounted(() => {
  document.title = pageTitle(t("yearReport.title", { year: YEAR }));
  void load();
});

const report = computed(() => (view.value?.state === "ok" ? view.value.report : null));
const title = computed<YearTitle>(() => (report.value ? yearTitle(report.value) : "newcomer"));
const latest = computed(() => latestClock(report.value?.latestChatAt ?? null, zone.value));

/** 開放、結束、算到的時刻：台北時間（簡中寫北京时间、英文寫 UTC+8 的地方照字串）；日文、韓文換成當地時間 */
const zone = computed(() => ({ ja: "Asia/Tokyo", ko: "Asia/Seoul" } as Record<string, string>)[locale.value] ?? "Asia/Taipei");
const time = (ms: number) => new Intl.DateTimeFormat(locale.value, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone.value }).format(ms);
const until = computed(() => t("yearReport.until", { time: time(YEAR_CUTOFF) }));

const why = (key: YearTitle) => t(`yearReport.titles.${key}.why`, { time: latest.value ?? "", n: whole(report.value?.cards ?? 0) });
const days = (n: number) => t("yearReport.unit.days", { n: whole(n) }, n);
/** 這一年的數字：值與說明 */
const stats = computed(() => {
  const r = report.value;
  if (!r) return [];
  return [
    { k: "replies", label: t("yearReport.stat.replies"), value: t("yearReport.unit.times", { n: whole(r.turns) }, r.turns) },
    { k: "cards", label: t("yearReport.stat.cards"), value: t("yearReport.unit.cards", { n: whole(r.cards) }, r.cards) },
    { k: "latest", label: t("yearReport.stat.latest"), value: latest.value ?? "—" },
    { k: "firstDay", label: t("yearReport.stat.firstDay"), value: r.firstChatDay ? planDate(r.firstChatDay, locale.value) : "—" },
    { k: "checkin", label: t("yearReport.stat.checkin"), value: days(r.checkinDays) },
    { k: "badges", label: t("yearReport.stat.badges"), value: t("yearReport.unit.badges", { n: whole(r.badges) }, r.badges) },
    { k: "streak", label: t("yearReport.stat.streak"), value: days(r.longestCheckinStreak) },
  ];
});
const replies = (n: number) => t("yearReport.topReplies", { n: whole(n) }, n);
const cardName = (c: { name: string | null; private?: boolean; adult?: boolean }) =>
  c.name ?? (c.adult && !c.private ? t("yearReport.card.adult") : t("yearReport.card.private"));

/** 海報：只放數字、公開卡的卡名（私人卡寫一張私人卡，成人卡不放）、邀請碼與網址 */
const posterState = ref<"idle" | "making" | "done" | "failed">("idle");
const posterUrl = ref("");
function copyOf(d: PosterData): PosterCopy {
  const pick = ["replies", "cards", "latest", "firstDay", "checkin", "badges"];
  return {
    site: siteName(locale.value),
    heading: t("yearReport.title", { year: YEAR }),
    titleLabel: t("yearReport.titleLabel"),
    title: t(`yearReport.titles.${d.title}.name`),
    why: why(d.title),
    stats: stats.value.filter((s) => pick.includes(s.k)).map(({ label, value }) => ({ label, value })),
    topHeading: t("yearReport.top"),
    top: d.top.map((c) => ({ name: cardName(c), value: replies(c.turns) })),
    invite: d.invite ? t("yearReport.poster.invite", { code: d.invite }) : null,
    host: location.host,
  };
}
async function makePoster() {
  const r = report.value;
  if (!r || posterState.value === "making") return;
  posterState.value = "making";
  const token = await session.accessToken().catch(() => null);
  try {
    const invite = token ? await fetchReferral(token).then((x) => (x.enabled && x.code ? x.code : null)).catch(() => null) : null;
    const blob = await drawPoster(copyOf(posterData(r, invite, zone.value)), skin.value ?? "red");
    if (posterUrl.value) URL.revokeObjectURL(posterUrl.value);
    posterUrl.value = URL.createObjectURL(blob);
    downloadBlob(blob, `${safeFileName(`${siteName(locale.value)} ${YEAR}`, "year-report")}.png`);
    posterState.value = "done";
    if (token) recordPoster(token, true);
  } catch {
    posterState.value = "failed";
    if (token) recordPoster(token, false);
  }
}
onBeforeUnmount(() => { if (posterUrl.value) URL.revokeObjectURL(posterUrl.value); });
</script>

<template>
  <div v-if="session.me" class="page year-page">
    <header class="year-hero">
      <img v-if="!heroArtFailed" class="year-hero__art" :src="`/skins/xmas/${skin ?? 'red'}/kv.webp`" alt="" decoding="async" @error="heroArtFailed = true" />
      <p class="eyebrow year-hero__eyebrow">{{ until }}</p>
      <h1 class="display year-hero__title">{{ $t("yearReport.title", { year: YEAR }) }}</h1>
      <p class="year-hero__lead">{{ $t("yearReport.lead") }}</p>
    </header>

    <p v-if="failed" class="notice notice--error" role="alert">{{ $t("community.failed") }} <button type="button" class="btn btn--sm" @click="load()">{{ $t("linked.retry") }}</button></p>
    <p v-else-if="!view" class="muted" role="status">{{ $t("state.loading") }}</p>
    <p v-else-if="view.state === 'denied'" class="notice" role="alert">{{ $t("yearReport.denied") }} <RouterLink class="btn btn--sm" :to="lp(loginPath(route.fullPath))">{{ $t("pass.signIn") }}</RouterLink></p>
    <p v-else-if="view.state === 'not_ready'" class="notice" role="status" data-not-ready>{{ $t("yearReport.notReady") }} <button type="button" class="btn btn--sm" @click="load()">{{ $t("linked.retry") }}</button></p>
    <template v-else-if="view.state === 'not_open'">
      <p v-if="now < YEAR_START" class="notice" role="status" data-opens>{{ $t("yearReport.opens", { time: time(YEAR_START) }) }}</p>
      <p v-else class="notice" role="status" data-closed>{{ $t("yearReport.closed", { year: YEAR, time: time(YEAR_END) }) }}</p>
    </template>

    <div v-else-if="report" class="year-page__body">
      <section class="panel year-title" data-title>
        <p class="year-title__label">{{ $t("yearReport.titleLabel") }}</p>
        <p class="display year-title__name">{{ $t(`yearReport.titles.${title}.name`) }}</p>
        <p class="year-title__why">{{ why(title) }}</p>
      </section>

      <section v-if="title === 'newcomer'" class="panel year-newcomer" data-newcomer>
        <p>{{ $t("yearReport.newcomer") }}</p>
        <RouterLink class="btn btn--primary" :to="lp('/')">{{ $t("yearReport.newcomer.cta") }}</RouterLink>
      </section>

      <template v-else>
        <h2 class="sr-only">{{ $t("yearReport.stats") }}</h2>
        <dl class="year-stats">
          <div v-for="s in stats" :key="s.k" class="panel year-stat" :data-stat="s.k">
            <dt>{{ s.label }}</dt>
            <dd>{{ s.value }}</dd>
          </div>
        </dl>

        <section v-if="report.topCards.length" class="panel year-top" data-top>
          <h2>{{ $t("yearReport.top") }}</h2>
          <ol>
            <li v-for="(c, i) in report.topCards" :key="i">
              <span class="year-top__rank" aria-hidden="true">{{ i + 1 }}</span>
              <span class="year-top__name" :class="{ 'is-hidden': !c.name }">{{ cardName(c) }}</span>
              <span class="year-top__n">{{ replies(c.turns) }}</span>
            </li>
          </ol>
        </section>

        <section v-if="report.author" class="panel year-author" data-author>
          <h2>{{ $t("yearReport.author") }}</h2>
          <dl class="year-author__grid">
            <div><dt>{{ $t("yearReport.author.published") }}</dt><dd>{{ $t("yearReport.unit.cards", { n: whole(report.author.published) }, report.author.published) }}</dd></div>
            <div><dt>{{ $t("yearReport.author.turns") }}</dt><dd>{{ $t("yearReport.unit.rounds", { n: whole(report.author.turns) }, report.author.turns) }}</dd></div>
          </dl>
        </section>

        <section class="panel year-poster" data-poster>
          <h2>{{ $t("yearReport.poster.title", { year: YEAR }) }}</h2>
          <p class="subtle">{{ $t("yearReport.poster.note") }}</p>
          <button type="button" class="btn btn--primary" :disabled="posterState === 'making'" @click="makePoster()">
            {{ posterState === "making" ? $t("yearReport.poster.making") : $t("yearReport.poster.save") }}
          </button>
          <p v-if="posterState === 'failed'" class="notice notice--error" role="alert" data-poster-failed>{{ $t("yearReport.poster.failed") }}</p>
          <img v-if="posterState === 'done' && posterUrl" class="year-poster__preview" :src="posterUrl" :alt="$t('yearReport.poster.alt', { year: YEAR })" />
        </section>
      </template>

      <p class="subtle year-page__private">{{ $t("yearReport.private") }}</p>
    </div>
  </div>
</template>

<style scoped>
.year-page { max-width: 960px; }
/* 底色是深色：白字平常壓在主視覺上，圖沒載入時也讀得到 */
.year-hero { position: relative; overflow: hidden; isolation: isolate; display: grid; gap: var(--s-2); padding: var(--s-6) var(--s-5); margin-bottom: var(--s-5); border-radius: var(--r-lg); background: #17171c; color: #fff; }
.year-hero__art { position: absolute; inset: -1px; z-index: -2; width: calc(100% + 2px); height: calc(100% + 2px); object-fit: cover; }
.year-hero::before { content: ""; position: absolute; inset: -1px; z-index: -1; background: linear-gradient(90deg, rgba(0, 0, 0, 0.66), rgba(0, 0, 0, 0.18) 75%); }
.year-hero__eyebrow, .year-hero__lead { margin: 0; color: rgba(255, 255, 255, 0.86); }
.year-hero__title { margin: 0; font-size: 30px; }
.year-hero__lead { max-width: 36rem; font-size: 14px; line-height: 1.6; }

.year-page__body { display: grid; gap: var(--s-3); }
.year-page__private { margin: 0; }
.year-title { display: grid; gap: var(--s-1); padding: var(--s-5); }
.year-title p { margin: 0; }
.year-title__label { font-size: 13px; color: var(--text-2); }
.year-title__name { font-size: 34px; color: var(--accent-text); }
.year-title__why { font-size: 14px; }
.year-newcomer { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3) var(--s-4); padding: var(--s-4); }
.year-newcomer p { flex: 1 1 18rem; margin: 0; }

.year-stats { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: var(--s-3); margin: 0; }
.year-stat { display: flex; flex-direction: column-reverse; gap: var(--s-1); padding: var(--s-4); }
.year-stat dt { font-size: 13px; color: var(--text-2); }
.year-stat dd { margin: 0; font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums; }

.year-top, .year-author, .year-poster { display: grid; gap: var(--s-2); padding: var(--s-4); }
.year-top h2, .year-author h2, .year-poster h2 { margin: 0; font-size: 16px; }
.year-top ol { display: grid; gap: var(--s-2); margin: 0; padding: 0; list-style: none; }
.year-top li { display: flex; align-items: baseline; gap: var(--s-3); min-width: 0; }
.year-top__rank { width: 1.5em; flex: none; font-weight: 700; color: var(--accent-text); font-variant-numeric: tabular-nums; }
.year-top__name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.year-top__name.is-hidden { font-weight: 400; color: var(--text-2); }
.year-top__n { flex: none; font-size: 13px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.year-author__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: var(--s-3); margin: 0; }
.year-author__grid div { display: flex; flex-direction: column-reverse; gap: var(--s-1); }
.year-author__grid dt { font-size: 13px; color: var(--text-2); }
.year-author__grid dd { margin: 0; font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }
.year-poster p { margin: 0; }
.year-poster > .btn { justify-self: start; }
.year-poster__preview { width: min(100%, 360px); aspect-ratio: 9 / 16; border-radius: var(--r-md); box-shadow: var(--shadow-md); }
</style>
