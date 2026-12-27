<script setup lang="ts">
/**
 * 2026 年報（/2026）：一頁一頁點著看的全螢幕故事（owner 2026-12-10 核可的原型 refs/yr-proto），最後一頁是總結卡，
 * 可以存成同樣子的直式海報。只有本人看得到；一次掛載讀一次。
 *
 * 這是儀式舞台（DESIGN.md §2 第 4 條的例外）：固定的聖誕夜色與緋紅，不跟深淺模式與主題走。桌機在中間放 9:16 的舞台。
 * 沒有資料的那一頁不出；新朋友、開放前、結束後、還在準備、登入過期、載入不了都是同一個舞台上的一頁。
 * 操作：點左三分之一回上一頁、其他地方下一頁；按住或空白鍵暫停；← → 翻頁；Esc 關閉；分頁切到背景時暫停。
 * 減少動態：每一頁都是靜態的，不自動往下翻。動畫只動 transform 與 opacity；每頁的圖到那一頁才載入，並預載下一頁的。
 * AI 回覆次數照 Harbor 算（重新生成也算），跟成就頁的輪數算法不同，所以用「回覆了幾次」的說法，不放在一起。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { fetchReferral } from "@/lib/api";
import { whole } from "@/lib/format";
import { contentLang, pageTitle } from "@/lib/i18n";
import { cardStill } from "@/lib/card-thumb";
import { loginPath } from "@/lib/login-return";
import { downloadBlob, safeFileName } from "@/lib/save-file";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import {
  busiest, clockHands, daysTogether, drawPoster, latestClock, loadYearReport, localHours, markYearReportSeen, posterData, POSTER_ART, POSTER_MASCOT, recordPoster, replyPace,
  shareLabel, storySlides, titleFacts, topPercent, YEAR, YEAR_CUTOFF, YEAR_END, YEAR_SINCE, YEAR_START, type PosterCopy, type Slide, type YearBadge, type YearCard, type YearReport, type YearView,
} from "@/lib/year-report";
import RankBadge from "@/components/RankBadge.vue";
import CommunityIcon from "@/components/CommunityIcon.vue";
import { honorName, parseHonorKey } from "@/lib/honors";
import { siteName } from "../../../shared/site-name";
import { BADGE_ICONS } from "../../../shared/community-badges";
import { YEAR_TITLE_COUNT } from "../../../shared/year-titles";

const { t, locale } = useI18n();
const route = useRoute();
const router = useRouter();
const session = useSession();
const { lp } = useLocalePath();

const view = ref<YearView | null>(null);
const failed = ref(false);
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
    if (v.state === "ok") markYearReportSeen();
  } catch {
    failed.value = true;
  }
}
onMounted(() => {
  document.title = pageTitle(t("yearReport.title", { year: YEAR }));
  void load();
});

const report = computed(() => (view.value?.state === "ok" ? view.value.report : null));
/** 舞台上只放一頁的狀態；story＝正式的故事 */
const state = computed(() => {
  if (failed.value) return "failed";
  const v = view.value;
  if (!v) return "loading";
  if (v.state === "not_open") return now < YEAR_START ? "opens" : "closed";
  if (v.state === "ok") return v.report.title === "newcomer" ? "newcomer" : "story";
  return v.state;
});

/** 開放、結束、算到的時刻：台北時間（簡中寫北京时间、英文寫 UTC+8 的地方照字串）；日文、韓文換成當地時間 */
const zone = computed(() => ({ ja: "Asia/Tokyo", ko: "Asia/Seoul" } as Record<string, string>)[locale.value] ?? "Asia/Taipei");
const time = (ms: number) => new Intl.DateTimeFormat(locale.value, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone.value }).format(ms);
const until = computed(() => t("yearReport.until", { time: time(report.value?.cutoff ? Date.parse(report.value.cutoff) : YEAR_CUTOFF) }));

const latest = computed(() => latestClock(report.value?.latestChatAt ?? null, zone.value));
const together = computed(() => daysTogether(report.value?.firstChatDay ?? null));
const firstDate = computed(() => {
  const d = report.value?.firstChatDay;
  return d ? new Intl.DateTimeFormat(locale.value, { month: "long", day: "numeric", timeZone: "UTC" }).format(Date.parse(`${d}T00:00:00Z`)) : "";
});
const pace = computed(() => {
  const p = replyPace(report.value?.turns ?? 0, together.value);
  if (!p) return "";
  return "perDay" in p ? t("yearReport.story.replies.perDay", { n: whole(p.perDay) }, p.perDay)
    : t("yearReport.story.replies.everyDays", { n: whole(p.everyDays) }, p.everyDays);
});
const pct = (part: number, total: number) => new Intl.NumberFormat(locale.value, { style: "percent", maximumFractionDigits: 0 }).format(total ? part / total : 0);
/** Harbor 給的日期（YYYY-MM-DD，換日在台北 04:00）照語言寫成月日；short＝11/20 這種 */
const day = (d: string | null | undefined, short = false) => (d ? new Intl.DateTimeFormat(locale.value, short ? { month: "numeric", day: "numeric", timeZone: "UTC" } : { month: "long", day: "numeric", timeZone: "UTC" }).format(Date.parse(`${d}T00:00:00Z`)) : "");
const titleName = computed(() => (report.value ? t(`yearReport.titles.${report.value.title}.name`) : ""));
const share = computed(() => shareLabel(report.value?.titleShare ?? null, locale.value));
const shareLine = computed(() => !share.value ? t("yearReport.story.title.shareUnknown")
  : t(share.value.rare ? "yearReport.story.title.shareRare" : "yearReport.story.title.share", { pct: share.value.text, title: titleName.value }));
/** 統計期間：到數字截止那天（預覽是當天） */
const period = computed(() => t("yearReport.period", { from: day(YEAR_SINCE), to: new Intl.DateTimeFormat(locale.value, { month: "long", day: "numeric", timeZone: zone.value }).format(report.value ? Date.parse(report.value.cutoff) : YEAR_CUTOFF) }));
/** 稱號的理由：填進這個人自己的數字（規則在 Harbor，數字從年報來）；海報會分享出去，成人卡與私人卡在那裡不寫卡名 */
function whyLine(r: YearReport, poster = false): string {
  const f = titleFacts(r);
  return t(`yearReport.titles.${r.title}.why`, {
    n: whole(f.n ?? 0), pct: pct(f.pct ?? 0, 1), date: day(f.date), card: f.card ? cardName(poster && (f.card.adult || f.card.private) ? { ...f.card, name: null } : f.card) : "", cards: whole(f.cards ?? 0), time: latest.value ?? "",
  }, f.n ?? 1);
}
const why = computed(() => (report.value ? whyLine(report.value) : ""));
const cardName = (c: Pick<YearCard, "name" | "private" | "adult">) =>
  c.name ?? (c.adult && !c.private ? t("yearReport.card.adult") : t("yearReport.card.private"));

/** 卡那一頁：聊到 10 次以上的幾張、不到 3 次的幾張；舊版年報沒有這兩個數，照舊寫 */
const cardsLine = computed(() => {
  const r = report.value;
  const y = r?.rhythm;
  if (!r) return "";
  if (!y || r.cards < 2 || (!y.cardsOver10 && !y.cardsBrief)) return t("yearReport.story.cards.body", { n: whole(r.cards) }, r.cards);
  const a = whole(y.cardsOver10), b = whole(y.cardsBrief);
  if (y.cardsOver10 && y.cardsBrief) return t("yearReport.story.cards.split", { a, b }, y.cardsOver10);
  return y.cardsOver10 ? t("yearReport.story.cards.splitDeep", { a }, y.cardsOver10) : t("yearReport.story.cards.splitBrief", { b }, y.cardsBrief);
});

/** 「你的 24 小時」：日文、韓文的頁面用當地時間（比台北快一小時） */
const rhythm = computed(() => {
  const r = report.value, y = r?.rhythm;
  if (!r || !y) return null;
  const hours = localHours(y.hours, locale.value === "ja" || locale.value === "ko" ? 1 : 0);
  const top = Math.max(1, ...hours), peak = busiest(hours);
  const facts: { k: string; label: string; value: string; note: string }[] = [];
  if (y.busiestDay && y.busiestDayTurns > 0)
    facts.push({ k: "busiest", label: t("yearReport.story.rhythm.busiest.label"), value: day(y.busiestDay), note: t("yearReport.story.rhythm.busiest.note", { n: whole(y.busiestDayTurns) }, y.busiestDayTurns) });
  if (y.longestChat && y.longestChat.turns > 1)
    facts.push({ k: "longest", label: t("yearReport.story.rhythm.longest.label"), value: t("yearReport.story.rhythm.longest.value", { n: whole(y.longestChat.turns) }, y.longestChat.turns), note: t("yearReport.story.rhythm.longest.note", { card: cardName(y.longestChat) }) });
  if (y.longestChatStreak > 1 && y.chatStreakFrom) {
    const to = new Date(Date.parse(`${y.chatStreakFrom}T00:00:00Z`) + (y.longestChatStreak - 1) * 86_400_000).toISOString().slice(0, 10);
    facts.push({ k: "streak", label: t("yearReport.story.rhythm.streak.label"), value: t("yearReport.story.rhythm.streak.value", { n: whole(y.longestChatStreak) }, y.longestChatStreak), note: t("yearReport.story.rhythm.streak.note", { from: day(y.chatStreakFrom, true), to: day(to, true) }) });
  }
  const above = topPercent(y.turnsAbove);
  if (above !== null) facts.push({ k: "rank", label: t("yearReport.story.rhythm.rank.label"), value: t("yearReport.story.rhythm.rank.value", { top: `${above}%` }), note: t("yearReport.story.rhythm.rank.note", { pct: pct(y.turnsAbove ?? 0, 1) }) });
  else facts.push({ k: "days", label: t("yearReport.story.rhythm.days.label"), value: t("yearReport.story.rhythm.days.value", { n: whole(y.activeDays) }, y.activeDays), note: "" });
  const wd = busiest(y.weekdays);
  return {
    bars: hours.map((v, h) => ({ h: v / top, peak: h === peak })),
    peak: peak < 0 ? "" : t("yearReport.story.rhythm.hour", { h: peak }),
    facts: facts.slice(0, 4),
    // 2026-01-05 是星期一；Harbor 的星期幾從星期一數
    weekday: wd >= 0 && y.activeDays > 1 ? t("yearReport.story.rhythm.weekday", { day: new Intl.DateTimeFormat(locale.value, { weekday: "long", timeZone: "UTC" }).format(Date.UTC(2026, 0, 5 + wd)) }) : "",
  };
});

/** 徽章：稀有度底座跟徽章牆同一套；榜單徽章的名稱由榜別、期別、名次組出來 */
const SHOWN_BADGES = 9;
const badgeName = (b: YearBadge) => { const h = parseHonorKey(b.key); return h ? honorName(t, h) : b.name; };
const badgeArt = (b: YearBadge) => (b.icon !== "discord" && (BADGE_ICONS as readonly string[]).includes(b.icon) ? `/badges/icons/${b.icon}.webp` : "");
const badgesMore = computed(() => Math.max(0, (report.value?.badges ?? 0) - (report.value?.badgeShow.length ?? 0)));
const coverSrc = (c: YearCard | undefined) => (c?.cover ? cardStill(c.cover) : "");
const hands = computed(() => clockHands(latest.value ?? "00:00"));
const streakBars = computed(() => Math.min(14, report.value?.longestCheckinStreak ?? 0));
/** 扇形的卡：有封面的先放，其他是卡背；最多七張 */
const fan = computed(() => {
  const r = report.value;
  if (!r) return [];
  const covers = r.topCards.map(coverSrc).filter(Boolean);
  const n = Math.min(7, Math.max(r.cards, covers.length));
  return Array.from({ length: n }, (_, i) => ({ src: covers[i] ?? "", r: (i - (n - 1) / 2) * 11 }));
});

/** 每一頁的主視覺、取景與要不要下雪 */
type Bg = "red" | "warm" | "night";
const LOOK: Record<Slide | "state", { bg: Bg; pos: string; snow?: boolean; deep?: boolean }> = {
  cover: { bg: "red", pos: "12% 50%", snow: true },
  firstDay: { bg: "warm", pos: "50% 50%" },
  replies: { bg: "red", pos: "0% 60%", snow: true },
  cards: { bg: "night", pos: "98% 50%", snow: true, deep: true },
  top: { bg: "warm", pos: "20% 50%" },
  latest: { bg: "night", pos: "7% 50%", snow: true, deep: true },
  rhythm: { bg: "red", pos: "0% 60%", deep: true },
  checkin: { bg: "red", pos: "100% 40%", snow: true },
  badges: { bg: "night", pos: "60% 50%", deep: true },
  author: { bg: "warm", pos: "85% 50%" },
  title: { bg: "night", pos: "7% 50%", snow: true, deep: true },
  summary: { bg: "red", pos: "72% 50%" },
  state: { bg: "warm", pos: "40% 50%", snow: true },
};
const kv = (bg: Bg) => `/skins/xmas/${bg}/kv.webp`;

// ---- 播放 ----
const DURATION = 6500;
const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const nav = typeof navigator === "undefined" ? null : (navigator as Navigator & { deviceMemory?: number });
const lowEnd = !!nav && ((nav.hardwareConcurrency || 8) <= 4 || (nav.deviceMemory ?? 8) <= 4);
const slides = computed<Slide[]>(() => (state.value === "story" && report.value ? storySlides(report.value) : []));
const cur = ref(0);
const slide = computed<Slide | "state">(() => slides.value[cur.value] ?? "state");
const look = computed(() => LOOK[slide.value]);
/** 封面等人點開、總結卡是最後一頁，這兩頁不自動往下 */
const autoAdvance = computed(() => !reduce && slides.value.length > 0 && slide.value !== "cover" && slide.value !== "summary");
const userPaused = ref(false);
const held = ref(false);
const hidden = ref(typeof document !== "undefined" && document.hidden);
const paused = computed(() => userPaused.value || held.value || hidden.value);
/** 每換一頁加一，重新開始進度條的動畫 */
const run = ref(0);
let timer: ReturnType<typeof setTimeout> | undefined, left = DURATION, startedAt = 0;

function arm(ms: number) {
  clearTimeout(timer);
  left = ms;
  startedAt = performance.now();
  if (autoAdvance.value && !paused.value) timer = setTimeout(() => go(cur.value + 1), ms);
}
function go(i: number) {
  if (i < 0 || i >= slides.value.length) return;
  cur.value = i;
  run.value++;
  arm(DURATION);
  preload(i + 1);
}
watch(paused, (p) => {
  if (!autoAdvance.value) return;
  if (p) { clearTimeout(timer); left = Math.max(0, left - (performance.now() - startedAt)); }
  else arm(left);
});
watch(slides, (list) => { if (list.length) { cur.value = 0; run.value++; arm(DURATION); preload(1); } });

/** 下一頁的圖先載好：主視覺、封面、徽章 */
function imagesOf(s: Slide | undefined): string[] {
  const r = report.value;
  if (!s || !r) return [];
  const list = [kv(LOOK[s].bg)];
  if (s === "cards") list.push(...fan.value.map((f) => f.src).filter(Boolean));
  if (s === "top" || s === "summary") list.push(coverSrc(r.topCards[0]));
  if (s === "badges") list.push(...r.badgeShow.map(badgeArt), ...new Set(r.badgeShow.map((b) => `/badges/medal-${b.rarity === "unique" ? "legendary" : b.rarity}.webp`)));
  if (s === "summary") list.push(POSTER_ART.bow, POSTER_MASCOT);
  if (s === "cover") list.push("/skins/xmas/gift.webp");
  return list.filter(Boolean);
}
const preloaded = new Set<string>();
function preload(i: number) {
  for (const src of imagesOf(slides.value[i])) {
    if (preloaded.has(src)) continue;
    preloaded.add(src);
    const img = new Image();
    img.decoding = "async";
    img.src = src;
  }
}

/** 按住暫停：按下 220ms 還沒放開就算按住，放開時不翻頁。不會自動往下的頁沒有東西可暫停，按多久都算點 */
let holdTimer: ReturnType<typeof setTimeout> | undefined, swallowClick = false;
function down() {
  swallowClick = false;
  clearTimeout(holdTimer);
  if (!autoAdvance.value) return;
  holdTimer = setTimeout(() => { held.value = true; swallowClick = true; }, 220);
}
function up() { clearTimeout(holdTimer); held.value = false; }
function tapPrev() { if (!swallowClick) go(cur.value - 1); swallowClick = false; }
function tapNext() { if (!swallowClick) go(cur.value + 1); swallowClick = false; }

function close() {
  if (window.history.state?.back) router.back();
  else void router.push(lp("/"));
}
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") { close(); return; }
  if (state.value !== "story") return;
  if (e.key === "ArrowRight") go(cur.value + 1);
  else if (e.key === "ArrowLeft") go(cur.value - 1);
  else if ((e.key === " " || e.key === "Enter") && !e.repeat && !(e.target as HTMLElement | null)?.closest?.("button,a,input")) {
    // 封面：拆開；之後的頁：空白鍵暫停
    if (slide.value === "cover") { e.preventDefault(); go(cur.value + 1); }
    else if (e.key === " ") { e.preventDefault(); userPaused.value = !userPaused.value; }
  }
}
function onVisibility() { hidden.value = document.hidden; }
onMounted(() => {
  window.addEventListener("keydown", onKey);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
  document.addEventListener("visibilitychange", onVisibility);
});
onBeforeUnmount(() => {
  clearTimeout(timer);
  clearTimeout(holdTimer);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("pointerup", up);
  window.removeEventListener("pointercancel", up);
  document.removeEventListener("visibilitychange", onVisibility);
  if (posterUrl) URL.revokeObjectURL(posterUrl);
});

/** 雪：位置與速度只算一次；低階手機減半；減少動態不下雪 */
const snow = reduce ? [] : Array.from({ length: lowEnd ? 14 : 28 }, () => {
  const s = 2 + Math.random() * 5;
  return { "--x": `${(Math.random() * 100).toFixed(1)}%`, "--s": `${s.toFixed(1)}px`, "--o": (0.35 + s / 10).toFixed(2), "--t": `${(7 + Math.random() * 7).toFixed(1)}s`, "--d": `-${(Math.random() * 14).toFixed(1)}s`, "--w": `${(Math.random() * 60 - 30).toFixed(0)}px` };
});

// ---- 總結卡與海報 ----
const stats = computed(() => {
  const r = report.value;
  if (!r) return [];
  return [
    { k: "replies", label: t("yearReport.stat.replies"), value: whole(r.turns) },
    { k: "cards", label: t("yearReport.stat.cards"), value: whole(r.cards) },
    { k: "latest", label: t("yearReport.stat.latest"), value: latest.value ?? "—" },
    { k: "checkin", label: t("yearReport.stat.checkin"), value: whole(r.checkinDays) },
    { k: "badges", label: t("yearReport.stat.badges"), value: whole(r.badges) },
    { k: "together", label: t("yearReport.story.summary.together"), value: together.value ? whole(together.value) : "—" },
  ];
});
/** 總結卡的第一名：成人卡不放（跟海報一樣），私人卡寫一張私人卡、沒有封面 */
function topOf(r: YearReport) {
  const shown = posterData(r, null, zone.value).top;
  if (!shown.length) return null;
  const rest = shown.slice(1);
  const hidden = rest.filter((c) => !c.name).length;
  /** 其他幾張：公開卡寫卡名，私人卡合成一句「還有幾張私人卡」，不重複寫同一個名字 */
  const others = [...rest.flatMap((c) => (c.name ? [c.name] : [])), ...(hidden ? [t("yearReport.card.privateMore", { n: hidden }, hidden)] : [])];
  return { name: shown[0].name ?? t("yearReport.card.private"), cover: shown[0].cover ? cardStill(shown[0].cover) : "", others: others.join(" · ") };
}
const summaryTop = computed(() => (report.value ? topOf(report.value) : null));
const host = typeof location === "undefined" ? "" : location.host;
const invite = ref<string | null>(null);
const footer = computed(() => (invite.value ? `${t("yearReport.poster.invite", { code: invite.value })} · ${host}` : host));
watch(() => slide.value === "summary", async (on) => {
  if (!on || invite.value !== null) return;
  const token = await session.accessToken().catch(() => null);
  invite.value = token ? await fetchReferral(token).then((x) => (x.enabled && x.code ? x.code : "")).catch(() => "") : "";
});

const stage = ref<HTMLElement | null>(null);
const posterState = ref<"idle" | "making" | "done" | "failed">("idle");
let posterUrl = "";
async function makePoster() {
  if (!report.value || posterState.value === "making") return;
  posterState.value = "making";
  const token = await session.accessToken().catch(() => null);
  try {
    if (invite.value === null) invite.value = token ? await fetchReferral(token).then((x) => (x.enabled && x.code ? x.code : "")).catch(() => "") : "";
    // 頁面可能開了很久：畫之前重讀一次，剛轉成私人或限制級的卡不把舊卡名帶上海報；讀不到就不畫。頁面照舊，不跳回封面。
    const fresh = token ? await loadYearReport(token, contentLang(locale.value), true) : null;
    if (fresh?.state !== "ok") throw new Error("year_report_stale");
    const top = topOf(fresh.report);
    const css = stage.value ? getComputedStyle(stage.value) : null;
    const copy: PosterCopy = {
      brand: t("yearReport.story.brand", { year: YEAR }),
      kicker: t("yearReport.title", { year: YEAR }),
      title: titleName.value,
      why: whyLine(fresh.report, true),
      stats: stats.value.map(({ label, value }) => ({ label, value })),
      topLabel: t("yearReport.story.summary.topLabel"),
      top: top && { ...top, cover: top.cover || null },
      footer: footer.value,
    };
    const blob = await drawPoster(copy, {
      serif: css?.getPropertyValue("--yr-serif").trim() || "serif",
      numerals: css?.getPropertyValue("--yr-num").trim() || "serif",
      sans: getComputedStyle(document.documentElement).getPropertyValue("--font").trim() || "sans-serif",
    });
    if (posterUrl) URL.revokeObjectURL(posterUrl);
    posterUrl = URL.createObjectURL(blob);
    downloadBlob(blob, `${safeFileName(`${siteName(locale.value)} ${YEAR}`, "year-report")}.png`);
    posterState.value = "done";
    if (token) recordPoster(token, true);
  } catch {
    posterState.value = "failed";
    if (token) recordPoster(token, false);
  }
}
function again() {
  posterState.value = "idle";
  go(0);
  void nextTick(() => stage.value?.focus());
}
</script>

<template>
  <div v-if="session.me" class="yr" :class="{ 'yr--paused': paused, 'yr--still': reduce }">
    <div class="yr__backdrop" :style="{ backgroundImage: `url(/skins/xmas/${look.bg}/bg.webp)` }" aria-hidden="true" />
    <main ref="stage" class="yr__stage" tabindex="-1" :aria-label="t('yearReport.story.label', { year: YEAR })">
      <div v-if="look.snow && snow.length" class="yr__snow" aria-hidden="true"><i v-for="(f, i) in snow" :key="i" :style="f" /></div>

      <div v-if="slides.length" class="yr__bars" aria-hidden="true">
        <i v-for="(s, i) in slides" :key="s" :class="{ done: i < cur || (i === cur && !autoAdvance), now: i === cur && autoAdvance }"><b :key="i === cur ? run : -1" /></i>
      </div>
      <p class="yr__brand">{{ t("yearReport.story.brand", { year: YEAR }) }}</p>
      <div class="yr__tools">
        <button v-if="autoAdvance" type="button" class="yr__tool" :aria-label="userPaused ? t('yearReport.story.play') : t('yearReport.story.pause')" :aria-pressed="userPaused" @click="userPaused = !userPaused">
          <svg v-if="userPaused" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" /></svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" /></svg>
        </button>
        <button type="button" class="yr__tool" :aria-label="t('yearReport.story.close')" @click="close()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" fill="none" /></svg>
        </button>
      </div>
      <p v-if="slides.length" class="sr-only" aria-live="polite">{{ t("yearReport.story.position", { n: cur + 1, total: slides.length }) }}</p>

      <Transition name="yr-fade">
        <section :key="slides.length ? `${slide}-${run}` : state" class="yr__slide" :data-slide="slide" :data-state="slides.length ? undefined : state">
          <img class="yr__bg" :src="kv(look.bg)" :style="{ objectPosition: look.pos }" alt="" decoding="async" />
          <div class="yr__shade" :class="{ 'yr__shade--deep': look.deep }" />

          <!-- 狀態頁：載入、載入不了、登入過期、還在準備、開放前、結束後、新朋友 -->
          <div v-if="!slides.length" class="yr__copy yr__copy--mid">
            <p class="yr__k yr-a">{{ t("yearReport.story.cover.kicker", { year: YEAR }) }}</p>
            <template v-if="state === 'newcomer'">
              <div data-title class="yr__newtitle yr-a" style="--d: 0.15s">
                <p class="yr__k yr__k--ice">{{ t("yearReport.titleLabel") }}</p>
                <p class="yr__hero yr-gold">{{ t("yearReport.titles.newcomer.name") }}</p>
              </div>
              <p class="yr__p yr-a" style="--d: 0.35s" data-newcomer>{{ t("yearReport.newcomer") }}</p>
              <RouterLink class="yr__btn yr__btn--pri yr-a" style="--d: 0.5s" :to="lp('/')">{{ t("yearReport.newcomer.cta") }}</RouterLink>
            </template>
            <p v-else-if="state === 'loading'" class="yr__h yr-a" role="status">{{ t("state.loading") }}</p>
            <template v-else-if="state === 'failed'">
              <p class="yr__h yr-a" role="alert">{{ t("community.failed") }}</p>
              <button type="button" class="yr__btn yr__btn--pri yr-a" style="--d: 0.2s" @click="load()">{{ t("linked.retry") }}</button>
            </template>
            <template v-else-if="state === 'denied'">
              <p class="yr__h yr-a" role="alert">{{ t("yearReport.denied") }}</p>
              <RouterLink class="yr__btn yr__btn--pri yr-a" style="--d: 0.2s" :to="lp(loginPath(route.fullPath))">{{ t("pass.signIn") }}</RouterLink>
            </template>
            <template v-else-if="state === 'not_ready'">
              <p class="yr__h yr-a" role="status" data-not-ready>{{ t("yearReport.notReady") }}</p>
              <button type="button" class="yr__btn yr__btn--pri yr-a" style="--d: 0.2s" data-retry @click="load()">{{ t("linked.retry") }}</button>
            </template>
            <p v-else-if="state === 'opens'" class="yr__h yr-a" role="status" data-opens>{{ t("yearReport.opens", { time: time(YEAR_START) }) }}</p>
            <template v-else-if="state === 'closed'">
              <p class="yr__h yr-a" role="status" data-closed>{{ t("yearReport.closed", { year: YEAR, time: time(YEAR_END) }) }}</p>
              <RouterLink class="yr__btn yr__btn--sec yr-a" style="--d: 0.2s" :to="lp('/')">{{ t("yearReport.newcomer.cta") }}</RouterLink>
            </template>
          </div>

          <template v-else-if="report">
            <template v-if="slide === 'cover'">
              <img class="yr__gift" src="/skins/xmas/gift.webp" alt="" decoding="async" />
              <div class="yr__copy">
                <p class="yr__k yr-a" style="--d: 0.5s">{{ t("yearReport.story.cover.kicker", { year: YEAR }) }}</p>
                <h1 class="yr__h yr-a" style="--d: 0.7s"><span class="yr-gold">{{ t("yearReport.story.cover.line1") }}</span><br />{{ t("yearReport.story.cover.line2") }}</h1>
                <span class="yr__tap" aria-hidden="true">{{ t("yearReport.story.cover.tap") }}</span>
                <p class="yr__meta yr-a" style="--d: 1s"><span data-period>{{ period }}</span><br />{{ until }} · {{ t("yearReport.private") }}</p>
              </div>
            </template>

            <div v-else-if="slide === 'firstDay'" class="yr__copy">
              <p class="yr__k yr-a">{{ t("yearReport.story.firstDay.kicker") }}</p>
              <p class="yr__mid yr-gold yr-a" style="--d: 0.25s; --a: yr-bloom">{{ firstDate }}</p>
              <p class="yr__h yr-a" style="--d: 0.9s">
                <i18n-t keypath="yearReport.story.firstDay.together" tag="span" scope="global" :plural="together">
                  <template #n><span class="yr-gold yr-num">{{ whole(together) }}</span></template>
                </i18n-t>
              </p>
            </div>

            <div v-else-if="slide === 'replies'" class="yr__copy">
              <p class="yr__k yr-a">{{ t("yearReport.story.replies.kicker") }}</p>
              <p class="yr__count yr-a" style="--d: 0.2s; --a: yr-pop" data-stat="replies">
                <i18n-t keypath="yearReport.story.replies.count" tag="span" scope="global" :plural="report.turns">
                  <template #n><span class="yr__big yr-gold">{{ whole(report.turns) }}</span></template>
                </i18n-t>
              </p>
              <p v-if="pace" class="yr__h yr-a" style="--d: 1s"><span class="yr-holly">{{ pace }}</span></p>
            </div>

            <template v-else-if="slide === 'cards'">
              <div class="yr__fan" aria-hidden="true">
                <span v-for="(c, i) in fan" :key="i" :class="{ 'is-back': !c.src }" :style="{ '--i': i, '--r': `${c.r}deg`, backgroundImage: c.src ? `url(${c.src})` : `url(${POSTER_ART.bow})` }" />
              </div>
              <div class="yr__copy">
                <p class="yr__k yr__k--ice yr-a" style="--d: 0.9s">{{ t("yearReport.story.cards.kicker") }}</p>
                <p class="yr__count yr-a" style="--d: 1s; --a: yr-pop">
                  <i18n-t keypath="yearReport.story.cards.count" tag="span" scope="global" :plural="report.cards">
                    <template #n><span class="yr__big yr-gold">{{ whole(report.cards) }}</span></template>
                  </i18n-t>
                </p>
                <p class="yr__p yr-a" style="--d: 1.3s" data-cards-line>{{ cardsLine }}</p>
              </div>
            </template>

            <div v-else-if="slide === 'top'" class="yr__copy" data-top>
              <img v-if="coverSrc(report.topCards[0])" class="yr__cover yr-a" style="--d: 0.1s; --a: yr-pop" :src="coverSrc(report.topCards[0])" alt="" decoding="async" />
              <p class="yr__k yr-a">{{ t("yearReport.story.top.kicker") }}</p>
              <p class="yr__name yr-gold yr-a" style="--d: 0.2s; --a: yr-bloom">{{ cardName(report.topCards[0]) }}</p>
              <p class="yr__p yr-a" style="--d: 0.6s">{{ t("yearReport.story.top.body", { n: whole(report.topCards[0].turns), pct: pct(report.topCards[0].turns, report.turns) }, report.topCards[0].turns) }}</p>
              <ol class="yr__rank">
                <li v-for="(c, i) in report.topCards" :key="i" class="yr-a" :style="{ '--d': `${1 + i * 0.15}s` }">
                  <b class="yr-num" :class="['yr-gold', 'yr-ice', 'yr-rose'][i]">{{ i + 1 }}</b>
                  <em :class="{ 'is-hidden': !c.name }">{{ cardName(c) }}</em>
                  <small>{{ t("yearReport.unit.times", { n: whole(c.turns) }, c.turns) }}</small>
                </li>
              </ol>
            </div>

            <template v-else-if="slide === 'latest'">
              <div class="yr__clock" aria-hidden="true" :style="{ '--hr': `${hands.hour}deg`, '--mn': `${hands.minute}deg` }"><i class="hr" /><i class="mn" /></div>
              <div class="yr__copy">
                <p class="yr__k yr__k--ice yr-a" style="--d: 0.3s">{{ t("yearReport.story.latest.kicker") }}</p>
                <p class="yr__mid yr-num yr-ice yr-a" style="--d: 2.2s; --a: yr-bloom" data-stat="latest">{{ latest }}</p>
                <p class="yr__h yr-a" style="--d: 2.6s"><span :class="{ 'yr-gold': report.title === 'night_owl' }">{{ t(report.title === "night_owl" ? "yearReport.story.latest.night" : "yearReport.story.latest.day") }}</span></p>
              </div>
            </template>

            <div v-else-if="slide === 'rhythm' && rhythm" class="yr__flow" data-rhythm>
              <div>
                <p class="yr__k yr-a">{{ t("yearReport.story.rhythm.kicker") }}</p>
                <p v-if="rhythm.peak" class="yr__h yr__h--sm yr-a" style="--d: 0.15s">
                  <i18n-t keypath="yearReport.story.rhythm.peak" tag="span" scope="global"><template #time><span class="yr-gold">{{ rhythm.peak }}</span></template></i18n-t>
                </p>
              </div>
              <div class="yr__hist" aria-hidden="true">
                <i v-for="(b, h) in rhythm.bars" :key="h" :class="{ pk: b.peak }" :style="{ '--h': b.h, '--i': h }" />
              </div>
              <div class="yr__axis" aria-hidden="true"><span>0</span><span>6</span><span>12</span><span>18</span><span>24</span></div>
              <dl class="yr__facts">
                <div v-for="(f, i) in rhythm.facts" :key="f.k" class="yr-a" :style="{ '--d': `${0.9 + i * 0.15}s` }" :data-fact="f.k">
                  <dt>{{ f.label }}</dt><dd>{{ f.value }}</dd><small v-if="f.note">{{ f.note }}</small>
                </div>
              </dl>
              <p v-if="rhythm.weekday" class="yr__p yr-a" style="--d: 1.6s">{{ rhythm.weekday }}</p>
            </div>

            <div v-else-if="slide === 'checkin'" class="yr__copy">
              <p class="yr__k yr-a">{{ t("yearReport.story.checkin.kicker") }}</p>
              <p class="yr__count yr-a" style="--d: 0.2s; --a: yr-pop">
                <i18n-t keypath="yearReport.story.checkin.count" tag="span" scope="global" :plural="report.checkinDays">
                  <template #n><span class="yr__big yr-gold">{{ whole(report.checkinDays) }}</span></template>
                </i18n-t>
              </p>
              <template v-if="streakBars">
                <p class="yr__p yr-a" style="--d: 0.8s">{{ t("yearReport.story.checkin.streak", { n: whole(report.longestCheckinStreak) }, report.longestCheckinStreak) }}</p>
                <div class="yr__streak yr-a" style="--d: 0.9s" aria-hidden="true"><i v-for="i in streakBars" :key="i"><b :style="{ '--i': i - 1 }" /></i></div>
              </template>
            </div>

            <div v-else-if="slide === 'badges'" class="yr__flow" data-badges>
              <ul v-if="report.badgeShow.length" class="yr__medals" :aria-label="t('yearReport.story.badges.kicker')">
                <li v-for="(b, i) in report.badgeShow.slice(0, SHOWN_BADGES)" :key="b.key" class="yr__m" :class="`yr__m--${b.rarity}`" :style="{ '--i': i }">
                  <span class="yr__md" aria-hidden="true">
                    <RankBadge v-if="parseHonorKey(b.key)" :honor="parseHonorKey(b.key)!" decorative />
                    <span v-else-if="badgeArt(b)" class="yr__md-art" :style="{ backgroundImage: `url(${badgeArt(b)})` }" />
                    <CommunityIcon v-else-if="b.icon === 'discord'" name="discord" />
                  </span>
                  <b>{{ badgeName(b) }}</b>
                  <em>{{ t(`badgeWall.rarity.${b.rarity}`) }}</em>
                </li>
                <li v-if="badgesMore" class="yr__more">{{ t("yearReport.story.badges.more", { n: whole(badgesMore) }, badgesMore) }}</li>
              </ul>
              <div class="yr__flow-foot">
                <p class="yr__k yr__k--ice yr-a" style="--d: 0.6s">{{ t("yearReport.story.badges.kicker") }}</p>
                <p class="yr__h yr__h--sm yr-a" style="--d: 0.8s" data-stat="badges">
                  <i18n-t :keypath="report.badgeShow.length ? 'yearReport.story.badges.rarest' : 'yearReport.story.badges.count'" tag="span" scope="global" :plural="report.badges">
                    <template #n><span class="yr-gold yr-num">{{ whole(report.badges) }}</span></template>
                    <template v-if="report.badgeShow.length" #name><span class="yr-gold">{{ badgeName(report.badgeShow[0]) }}</span></template>
                  </i18n-t>
                </p>
                <p v-if="report.rarestHolders !== null" class="yr__p yr-a" style="--d: 1s">{{ t("yearReport.story.badges.holders", { n: whole(report.rarestHolders) }, report.rarestHolders) }}</p>
              </div>
            </div>

            <template v-else-if="slide === 'author' && report.author">
              <div class="yr__ripple" aria-hidden="true"><i style="--i: 0" /><i style="--i: 1" /><i style="--i: 2" /></div>
              <div class="yr__copy" data-author>
                <p class="yr__k yr-a">{{ t("yearReport.story.author.kicker") }}</p>
                <p class="yr__count yr-a" style="--d: 0.2s; --a: yr-pop">
                  <i18n-t keypath="yearReport.story.author.count" tag="span" scope="global" :plural="report.author.turns">
                    <template #n><span class="yr__big yr-gold">{{ whole(report.author.turns) }}</span></template>
                  </i18n-t>
                </p>
                <p class="yr__p yr-a" style="--d: 0.8s">{{ t("yearReport.story.author.body") }}</p>
              </div>
            </template>

            <template v-else-if="slide === 'title'">
              <div class="yr__reveal"><div>
                <div class="yr__back" />
                <div class="yr__face" data-title>
                  <span class="yr__seal">{{ YEAR }}</span>
                  <p class="yr__k yr__k--ice">{{ t("yearReport.titleLabel") }}</p>
                  <p class="yr__t yr-gold">{{ titleName }}</p>
                  <p class="yr__p" data-why>{{ why }}</p>
                  <p class="yr__of">{{ t("yearReport.story.title.of", { n: YEAR_TITLE_COUNT }) }}</p>
                </div>
              </div></div>
              <div class="yr__copy">
                <p v-if="share" class="yr__pct yr-gold yr-num yr-a" style="--d: 2.1s; --a: yr-pop" data-share-pct>{{ share.text }}</p>
                <p class="yr__h yr__h--sm yr-a" style="--d: 2.3s" data-share>{{ shareLine }}</p>
              </div>
            </template>

            <template v-else-if="slide === 'summary'">
              <div class="yr__sheet" data-summary>
                <img class="yr__sheet-bow" :src="POSTER_ART.bow" alt="" decoding="async" />
                <div>
                  <p class="yr__k">{{ t("yearReport.title", { year: YEAR }) }}</p>
                  <p class="yr__hero yr-gold">{{ titleName }}</p>
                </div>
                <dl class="yr__grid">
                  <div v-for="s in stats" :key="s.k" :data-stat="s.k"><dt>{{ s.label }}</dt><dd class="yr-num">{{ s.value }}</dd></div>
                </dl>
                <div v-if="summaryTop" class="yr__top">
                  <img v-if="summaryTop.cover" :src="summaryTop.cover" alt="" decoding="async" />
                  <div>
                    <p class="yr__k yr__k--gold">{{ t("yearReport.story.summary.topLabel") }}</p>
                    <p class="yr__top-name">{{ summaryTop.name }}</p>
                    <p v-if="summaryTop.others" class="yr__sub">{{ summaryTop.others }}</p>
                  </div>
                </div>
                <div v-else />
                <p class="yr__sub yr__foot">{{ footer }}</p>
                <img class="yr__suki" :src="POSTER_MASCOT" alt="" decoding="async" />
              </div>
              <div class="yr__actions" data-poster>
                <button type="button" class="yr__btn yr__btn--sec" @click.stop="again()">{{ t("yearReport.story.summary.again") }}</button>
                <button type="button" class="yr__btn yr__btn--pri" :disabled="posterState === 'making'" @click.stop="makePoster()">
                  {{ posterState === "making" ? t("yearReport.poster.making") : posterState === "done" ? t("yearReport.poster.saved") : t("yearReport.poster.save") }}
                </button>
                <p v-if="posterState === 'failed'" class="yr__fail" role="alert" data-poster-failed>{{ t("yearReport.poster.failed") }}</p>
              </div>
            </template>
          </template>
        </section>
      </Transition>

      <!-- 封面沒有上一頁：不放那一塊，整頁（包括左下角那顆「拆開它」）都是下一頁 -->
      <div v-if="slides.length" class="yr__zones" @pointerdown="down">
        <button v-if="cur > 0" type="button" class="yr__zone-prev" :aria-label="t('yearReport.story.prev')" @click="tapPrev" />
        <button type="button" :aria-label="t('yearReport.story.next')" :disabled="cur === slides.length - 1" @click="tapNext" />
      </div>
    </main>
    <p class="yr__hint" aria-hidden="true">{{ t("yearReport.story.hint") }}</p>
  </div>
</template>

<style>
/*
 * 年報的字：標題用思源宋體（Noto Serif，按語言各一份子集），數字用 Fraunces 斜體；都是 OFL、自己放、只含頁面上會出現的字。
 * 卡名是使用者的字，不在子集裡，走系統的宋體／明朝體。
 */
@font-face { font-family: "YR Serif SC"; src: url(/fonts/year-report/serif-zh-Hans.woff2) format("woff2"); font-weight: 700 900; font-display: swap; }
@font-face { font-family: "YR Serif TC"; src: url(/fonts/year-report/serif-zh-Hant.woff2) format("woff2"); font-weight: 700 900; font-display: swap; }
@font-face { font-family: "YR Serif JP"; src: url(/fonts/year-report/serif-ja.woff2) format("woff2"); font-weight: 700 900; font-display: swap; }
@font-face { font-family: "YR Serif KR"; src: url(/fonts/year-report/serif-ko.woff2) format("woff2"); font-weight: 700 900; font-display: swap; }
@font-face { font-family: "YR Fraunces"; src: url(/fonts/year-report/fraunces-italic.woff2) format("woff2"); font-weight: 700 900; font-style: italic; font-display: swap; }
</style>

<style scoped>
/* 儀式舞台的固定配色：緋紅、夜藍、金、奶油、玫瑰、冰藍、冬青（DESIGN.md §2 第 4 條例外，只在舞台內） */
.yr {
  --gold: linear-gradient(180deg, #fff1c1 0%, #f6cf73 45%, #c98a2b 100%);
  --cream: #fff4de; --rose: #ffb7c5; --ice: #cfe7ff; --holly: #a6ecc0;
  --sys-serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", serif;
  --yr-serif: "YR Serif SC", var(--sys-serif);
  --yr-num: "YR Fraunces", "Fraunces", Georgia, "Times New Roman", serif;
  position: fixed; inset: 0; z-index: 100; overflow: hidden; background: #120707; color: var(--cream);
  font-family: var(--font); -webkit-tap-highlight-color: transparent; user-select: none;
}
.yr:lang(zh-Hant) { --sys-serif: "Noto Serif TC", "Source Han Serif TC", "Songti TC", "PMingLiU", serif; --yr-serif: "YR Serif TC", var(--sys-serif); }
.yr:lang(ja) { --sys-serif: "Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", serif; --yr-serif: "YR Serif JP", var(--sys-serif); }
.yr:lang(ko) { --sys-serif: "Noto Serif KR", "Nanum Myeongjo", "AppleMyungjo", serif; --yr-serif: "YR Serif KR", var(--sys-serif); }
.yr :lang(ko) { word-break: keep-all; }
.yr :lang(ja) { word-break: auto-phrase; }

.yr__backdrop { position: absolute; inset: -40px; background: center / cover no-repeat; opacity: 0.5; transform: scale(1.1); }
.yr__stage { position: absolute; inset: 0; margin: auto; height: 100dvh; width: min(100vw, calc(100dvh * 9 / 16)); overflow: hidden; background: #120707; outline: none; box-shadow: 0 30px 120px rgba(0, 0, 0, 0.6); }
@media (min-width: 700px) {
  .yr__stage { height: min(100dvh - 48px, 900px); width: calc(min(100dvh - 48px, 900px) * 9 / 16); border-radius: 28px; }
}
.yr__hint { position: absolute; right: 24px; bottom: 20px; margin: 0; font-size: 13px; color: rgba(255, 244, 222, 0.6); display: none; }
@media (min-width: 860px) { .yr__hint { display: block; } }

.yr__bars { position: absolute; z-index: 20; top: max(12px, env(safe-area-inset-top)); left: 12px; right: 12px; display: flex; gap: 4px; }
.yr__bars i { flex: 1; height: 3px; border-radius: 3px; background: rgba(255, 255, 255, 0.28); overflow: hidden; }
.yr__bars b { display: block; height: 100%; background: #fff; transform: scaleX(0); transform-origin: left; }
.yr__bars .done b { transform: scaleX(1); }
.yr__bars .now b { animation: yr-fill 6.5s linear forwards; }
.yr--paused .yr__bars .now b { animation-play-state: paused; }
@keyframes yr-fill { to { transform: scaleX(1); } }
.yr__brand { position: absolute; z-index: 20; top: calc(max(12px, env(safe-area-inset-top)) + 16px); left: 16px; margin: 0; font-size: 13px; font-weight: 700; letter-spacing: 0.08em; color: rgba(255, 244, 222, 0.85); }
.yr__tools { position: absolute; z-index: 22; top: calc(max(12px, env(safe-area-inset-top)) + 6px); right: 6px; display: flex; }
.yr__tool { display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: var(--r-pill); background: none; color: #fff; cursor: pointer; }
.yr__tool svg { width: 22px; height: 22px; }
.yr__tool:focus-visible, .yr__btn:focus-visible, .yr__zones button:focus-visible { outline: 2px solid #ffe7a8; outline-offset: -4px; }

.yr__slide { position: absolute; inset: 0; }
.yr-fade-enter-active, .yr-fade-leave-active { transition: opacity 0.45s; }
.yr-fade-enter-from, .yr-fade-leave-to { opacity: 0; }
.yr__bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; animation: yr-kb 9s ease-out both; }
@keyframes yr-kb { from { transform: scale(1.12); } to { transform: scale(1); } }
.yr__shade { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(10, 4, 4, 0.55) 0%, rgba(10, 4, 4, 0) 30%, rgba(10, 4, 4, 0.15) 55%, rgba(10, 4, 4, 0.85) 100%); }
.yr__shade--deep { background: linear-gradient(180deg, rgba(6, 10, 30, 0.5), rgba(6, 10, 30, 0.2) 40%, rgba(6, 10, 30, 0.9)); }

.yr__snow { position: absolute; inset: 0; z-index: 1; pointer-events: none; overflow: hidden; }
.yr__snow i { position: absolute; top: -20px; left: var(--x); width: var(--s); height: var(--s); border-radius: 50%; background: radial-gradient(circle, #fff 0 35%, rgba(255, 255, 255, 0) 70%); opacity: var(--o); animation: yr-fall var(--t) linear var(--d) infinite; }
@keyframes yr-fall { to { transform: translate3d(var(--w), calc(100dvh + 40px), 0); } }
.yr--paused .yr__snow i { animation-play-state: paused; }

.yr__copy { position: absolute; z-index: 2; left: 0; right: 0; bottom: 0; display: grid; gap: 10px; padding: 0 26px calc(40px + env(safe-area-inset-bottom)); }
.yr__copy--mid { top: 0; align-content: center; padding-top: 60px; }
.yr__copy p, .yr__copy h1, .yr__copy ol { margin: 0; }
.yr__k { margin: 0; font-size: 15px; font-weight: 500; letter-spacing: 0.04em; color: var(--rose); }
.yr__k--ice { color: var(--ice); }
.yr__k--gold { color: #ffe3a0; }
.yr__h { font: 900 clamp(28px, 8vw, 38px) / 1.2 var(--yr-serif); text-wrap: balance; overflow-wrap: anywhere; }
.yr__p { font-size: 16px; line-height: 1.65; color: rgba(255, 244, 222, 0.88); text-wrap: pretty; }
.yr__meta { font-size: 12px; color: rgba(255, 244, 222, 0.7); }
.yr__count { font: 900 28px / 1 var(--yr-serif); }
.yr__big { font: italic 800 clamp(88px, 28vw, 146px) / 0.9 var(--yr-num); letter-spacing: -0.02em; margin-right: 6px; }
.yr__mid { font: italic 800 clamp(52px, 16vw, 84px) / 1 var(--yr-num); }
.yr__mid:not(.yr-num) { font-family: var(--yr-serif); font-style: normal; font-weight: 900; }
.yr__name, .yr__hero { margin: 0; font: 900 clamp(32px, 9.5vw, 46px) / 1.12 var(--sys-serif); text-wrap: balance; overflow-wrap: anywhere; }
.yr__hero { font-family: var(--yr-serif); }
.yr-num { font-family: var(--yr-num); font-style: italic; font-weight: 800; font-variant-numeric: lining-nums; }
.yr-gold { background: var(--gold); -webkit-background-clip: text; background-clip: text; color: transparent; }
.yr-ice { color: var(--ice); } .yr-holly { color: var(--holly); } .yr-rose { color: var(--rose); }

/* 進場：每個 .yr-a 等 --d 後播一次 --a（預設往上浮現）；只動 transform 與 opacity */
.yr-a { animation: var(--a, yr-rise) 0.8s cubic-bezier(0.2, 0.8, 0.2, 1) var(--d, 0s) both; }
@keyframes yr-rise { from { opacity: 0; transform: translateY(28px); } to { opacity: 1; transform: none; } }
@keyframes yr-pop { 0% { opacity: 0; transform: scale(0.4) rotate(-8deg); } 70% { opacity: 1; transform: scale(1.08) rotate(2deg); } 100% { opacity: 1; transform: none; } }
@keyframes yr-bloom { from { opacity: 0; transform: scale(1.18); } to { opacity: 1; transform: none; } }

.yr__gift { position: absolute; left: 19%; top: 14%; width: 62%; animation: yr-pop 0.9s 0.2s both, yr-bob 2.4s 1.2s ease-in-out infinite; }
@keyframes yr-bob { 50% { transform: translateY(-10px) rotate(-2deg); } }
.yr__tap { position: relative; justify-self: start; padding: 12px 22px; border-radius: var(--r-pill); background: rgba(255, 244, 222, 0.14); border: 1px solid rgba(255, 244, 222, 0.35); font-size: 15px; font-weight: 700; animation: yr-rise 0.8s 1.2s both; }
.yr__tap::after { content: ""; position: absolute; inset: -1px; border-radius: inherit; border: 2px solid rgba(255, 244, 222, 0.45); animation: yr-ring 2s 2s ease-out infinite; opacity: 0; }
@keyframes yr-ring { 0% { opacity: 0.8; transform: scale(1); } 100% { opacity: 0; transform: scale(1.25, 1.6); } }

.yr__fan { position: absolute; left: 50%; top: 30%; width: 0; height: 0; }
.yr__fan span { position: absolute; width: 86px; height: 118px; left: -43px; top: -59px; border-radius: 12px; background: #f3e3c4 center / cover no-repeat; border: 3px solid #fff; box-shadow: 0 12px 30px rgba(0, 0, 0, 0.4); transform-origin: 50% 260%; animation: yr-deal 0.7s cubic-bezier(0.2, 0.9, 0.3, 1.2) calc(0.3s + var(--i) * 0.09s) both; }
.yr__fan span.is-back { background-color: #8e1424; background-size: 80%; }
@keyframes yr-deal { from { opacity: 0; transform: rotate(0) translateY(60px); } to { opacity: 1; transform: rotate(var(--r)); } }

.yr__cover { width: 116px; aspect-ratio: 3 / 4; object-fit: cover; border-radius: 14px; border: 3px solid #f6cf73; box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5); rotate: -4deg; }
.yr__rank { display: grid; gap: 10px; margin-top: 6px !important; padding: 0; list-style: none; }
.yr__rank li { display: grid; grid-template-columns: 30px minmax(0, 1fr) auto; align-items: baseline; gap: 10px; padding: 11px 14px; border-radius: 16px; background: rgba(255, 244, 222, 0.12); border: 1px solid rgba(255, 244, 222, 0.16); }
.yr__rank li:first-child { background: rgba(246, 207, 115, 0.18); border-color: rgba(246, 207, 115, 0.5); }
.yr__rank b { font-size: 24px; }
.yr__rank em { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 16px; font-weight: 700; font-style: normal; }
.yr__rank em.is-hidden { font-weight: 500; color: rgba(255, 244, 222, 0.75); }
.yr__rank small { white-space: nowrap; font-size: 13px; color: rgba(255, 244, 222, 0.78); }

.yr__clock { position: absolute; left: 50%; top: 31%; width: min(56vw, 230px); aspect-ratio: 1; translate: -50% -50%; border-radius: 50%; background: radial-gradient(circle, rgba(255, 246, 220, 0.16), rgba(255, 246, 220, 0.04) 70%); border: 2px solid rgba(255, 236, 190, 0.55); box-shadow: 0 0 60px rgba(255, 220, 140, 0.25); }
.yr__clock i { position: absolute; left: 50%; bottom: 50%; width: 4px; margin-left: -2px; border-radius: 4px; background: #ffe7a8; transform-origin: 50% 100%; }
.yr__clock .hr { height: 26%; transform: rotate(var(--hr)); animation: yr-spin-h 2.2s cubic-bezier(0.3, 0.7, 0.2, 1) 0.4s both; }
.yr__clock .mn { height: 38%; width: 3px; background: #fff7e2; transform: rotate(var(--mn)); animation: yr-spin-m 2.2s cubic-bezier(0.3, 0.7, 0.2, 1) 0.4s both; }
@keyframes yr-spin-h { from { transform: rotate(0); } }
@keyframes yr-spin-m { from { transform: rotate(0); } }
.yr__clock::after { content: ""; position: absolute; left: 50%; top: 50%; width: 12px; height: 12px; margin: -6px; border-radius: 50%; background: #ffe7a8; }

.yr__streak { display: flex; gap: 6px; margin-top: 4px; }
.yr__streak i { flex: 1; height: 14px; border-radius: 7px; background: rgba(255, 244, 222, 0.15); overflow: hidden; }
.yr__streak b { display: block; height: 100%; background: linear-gradient(90deg, #9be3b5, #f6cf73); transform: scaleX(0); transform-origin: left; animation: yr-fillx 0.35s ease-out calc(1s + var(--i) * 0.12s) forwards; }
@keyframes yr-fillx { to { transform: scaleX(1); } }

/* 徽章：3×3，底座按稀有度（跟徽章牆同一組圖），上面疊圖示或榜單徽章 */
.yr__medals { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px 8px; margin: 0; padding: 0; list-style: none; }
.yr__m { --medal: url(/badges/medal-common.webp); --ink: #7a5a2a; display: flex; flex-direction: column; align-items: center; gap: 3px; min-width: 0; text-align: center; animation: yr-drop 0.7s cubic-bezier(0.3, 1.4, 0.5, 1) calc(0.2s + var(--i) * 0.09s) both; }
.yr__m--fine { --medal: url(/badges/medal-fine.webp); --ink: #1d7044; }
.yr__m--rare { --medal: url(/badges/medal-rare.webp); --ink: #1d5bd6; }
.yr__m--epic { --medal: url(/badges/medal-epic.webp); --ink: #6d28d9; }
.yr__m--legendary, .yr__m--unique { --medal: url(/badges/medal-legendary.webp); --ink: #9a5800; }
.yr__md { position: relative; display: grid; place-items: center; width: min(84px, 9.5dvh); aspect-ratio: 1; background: var(--medal) center / contain no-repeat; color: #ead7b6; filter: drop-shadow(0 6px 12px rgba(0, 0, 0, 0.5)); --rank-badge-h: 26px; }
.yr__md-art { position: absolute; inset: 22%; background: center / contain no-repeat; }
.yr__md > svg { width: 26px; height: 26px; }
.yr__m b { max-width: 100%; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; font-size: 12.5px; font-weight: 700; line-height: 1.25; overflow-wrap: anywhere; }
.yr__m em { padding: 1px 8px; border-radius: var(--r-pill); background: rgba(255, 250, 240, 0.9); color: var(--ink); font-size: 11px; font-weight: 700; font-style: normal; line-height: 1.5; white-space: nowrap; }
.yr__more { grid-column: 1 / -1; font-size: 13px; text-align: center; color: rgba(255, 244, 222, 0.85); }
@keyframes yr-drop { from { opacity: 0; transform: translateY(-60px) scale(0.6); } to { opacity: 1; transform: none; } }

/* 一頁從上排到下的版面（24 小時、徽章）：頂部讓出進度條與按鈕，底部留安全區 */
.yr__flow { position: absolute; z-index: 2; inset: calc(max(12px, env(safe-area-inset-top)) + 60px) 0 0; display: flex; flex-direction: column; gap: 12px; padding: 0 24px calc(36px + env(safe-area-inset-bottom)); }
.yr__flow p { margin: 0; }
.yr__flow-foot { display: grid; gap: 8px; margin-top: auto; }
.yr__h--sm { font-size: clamp(22px, 6.4vw, 30px); }
.yr__hist { flex: 1 1 0; min-height: 70px; max-height: 240px; display: flex; align-items: flex-end; gap: 3px; }
.yr__hist i { flex: 1; height: calc(max(var(--h), 0.02) * 100%); border-radius: 3px 3px 0 0; background: rgba(255, 244, 222, 0.3); transform-origin: bottom; animation: yr-grow 0.6s cubic-bezier(0.2, 0.8, 0.2, 1) calc(0.3s + var(--i) * 0.025s) both; }
.yr__hist i.pk { background: linear-gradient(180deg, #fff1c1, #e2a84c); }
@keyframes yr-grow { from { transform: scaleY(0); } }
.yr__axis { display: flex; justify-content: space-between; margin-top: -6px; font-size: 11px; color: rgba(255, 244, 222, 0.7); }
.yr__facts { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 0; }
.yr__facts div { min-width: 0; padding: 10px 12px; border-radius: 14px; background: rgba(255, 244, 222, 0.1); border: 1px solid rgba(255, 244, 222, 0.18); }
.yr__facts dt { font-size: 12px; color: rgba(255, 244, 222, 0.78); }
.yr__facts dd { margin: 2px 0 0; font: 900 clamp(18px, 5.4vw, 22px) / 1.2 var(--yr-serif); color: #ffe3a0; overflow-wrap: anywhere; }
.yr__facts small { display: block; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; color: rgba(255, 244, 222, 0.75); }

.yr__ripple { position: absolute; left: 50%; top: 30%; width: 10px; height: 10px; translate: -50% -50%; }
.yr__ripple i { position: absolute; inset: -60px; border-radius: 50%; border: 2px solid rgba(246, 207, 115, 0.6); opacity: 0; animation: yr-wave 3s ease-out calc(var(--i) * 0.7s) infinite; }
@keyframes yr-wave { 0% { opacity: 0.9; transform: scale(0.2); } 100% { opacity: 0; transform: scale(2.4); } }

.yr__reveal { position: absolute; left: 50%; top: 38%; translate: -50% -50%; width: 74%; aspect-ratio: 3 / 4; perspective: 900px; }
.yr__reveal > div { position: absolute; inset: 0; transform-style: preserve-3d; animation: yr-flip 1.2s cubic-bezier(0.5, 0, 0.2, 1) 0.7s both; }
@keyframes yr-flip { from { transform: rotateY(180deg); } to { transform: rotateY(0); } }
.yr__face, .yr__back { position: absolute; inset: 0; display: grid; place-items: center; padding: 24px; border-radius: 22px; border: 3px solid #f6cf73; text-align: center; backface-visibility: hidden; }
.yr__back { transform: rotateY(180deg); background: #8e1424 url(/skins/xmas/bow.webp) center / 70% no-repeat; }
.yr__face { align-content: center; gap: 10px; background: radial-gradient(circle at 50% 30%, #1d2b5c, #0b1230); box-shadow: 0 30px 80px rgba(0, 0, 0, 0.6), inset 0 0 40px rgba(246, 207, 115, 0.18); }
.yr__face p { margin: 0; }
.yr__t { font: 900 clamp(36px, 12vw, 56px) / 1.08 var(--yr-serif); overflow-wrap: anywhere; text-wrap: balance; }
.yr__of { font-size: 12px; color: rgba(255, 244, 222, 0.62); }
.yr__pct { font-size: clamp(56px, 18vw, 84px); line-height: 1; }
.yr__seal { position: absolute; right: 14px; top: 14px; padding: 6px 10px; border: 2px solid var(--rose); border-radius: 8px; font-size: 13px; font-weight: 700; color: var(--rose); transform: rotate(-6deg); animation: yr-stamp 0.5s 2s both; }
@keyframes yr-stamp { 0% { opacity: 0; transform: scale(2.6) rotate(-14deg); } 60% { opacity: 1; transform: scale(0.94) rotate(-6deg); } 100% { opacity: 1; transform: rotate(-6deg); } }

.yr__sheet { position: absolute; z-index: 2; inset: calc(max(12px, env(safe-area-inset-top)) + 52px) 18px calc(104px + env(safe-area-inset-bottom)); display: grid; grid-template-rows: auto auto 1fr auto; gap: 14px; overflow: hidden; padding: 22px 20px; border-radius: 24px; border: 1px solid rgba(246, 207, 115, 0.45); background: linear-gradient(170deg, #8e1424 0%, #5a0b16 60%, #3a0710 100%); box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55); animation: yr-rise 0.9s 0.1s both; }
.yr__sheet p { margin: 0; }
.yr__sheet-bow { position: absolute; right: -30px; top: -30px; width: 170px; opacity: 0.9; transform: rotate(18deg); pointer-events: none; }
.yr__sheet .yr__hero { position: relative; font-size: 38px; }
.yr__grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 14px; margin: 0; }
.yr__grid div { display: flex; flex-direction: column-reverse; }
.yr__grid dt { font-size: 12px; color: rgba(255, 244, 222, 0.8); }
.yr__grid dd { margin: 0; font-size: 30px; line-height: 1.05; color: #ffe3a0; }
.yr__top { position: relative; z-index: 1; display: flex; gap: 12px; align-items: center; align-self: start; max-width: 62%; }
.yr__top img { width: 60px; aspect-ratio: 3 / 4; flex: none; object-fit: cover; border-radius: 10px; border: 2px solid #f6cf73; }
.yr__top-name { font: 900 20px / 1.3 var(--sys-serif); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }
.yr__sub { margin-top: 2px !important; font-size: 12px; color: rgba(255, 244, 222, 0.78); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.yr__foot { position: relative; z-index: 1; max-width: 56%; }
.yr__suki { position: absolute; right: -6px; bottom: -8px; width: 44%; filter: drop-shadow(0 10px 20px rgba(0, 0, 0, 0.4)); pointer-events: none; }
.yr__actions { position: absolute; z-index: 23; left: 18px; right: 18px; bottom: calc(30px + env(safe-area-inset-bottom)); display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.yr__fail { grid-column: 1 / -1; margin: 0; font-size: 13px; text-align: center; color: var(--rose); }
.yr__btn { display: inline-flex; align-items: center; justify-content: center; min-height: var(--h-lg); padding: 0 20px; border-radius: var(--r-pill); border: 0; font: 700 16px var(--font); text-decoration: none; cursor: pointer; }
.yr__btn--pri { background: linear-gradient(180deg, #ffe7a8, #e2a84c); color: #3a1a00; }
.yr__btn--sec { background: rgba(255, 244, 222, 0.14); color: var(--cream); border: 1px solid rgba(255, 244, 222, 0.35); }
.yr__btn:disabled { opacity: 0.7; cursor: default; }
.yr__copy .yr__btn { justify-self: start; margin-top: 6px; }
.yr__newtitle { display: grid; gap: 4px; }

.yr__zones { position: absolute; inset: calc(max(12px, env(safe-area-inset-top)) + 50px) 0 0; z-index: 10; display: flex; }
.yr__zones button { flex: 2; border: 0; background: none; cursor: pointer; }
.yr__zones .yr__zone-prev { flex: 1; }
.yr__zones button:disabled { cursor: default; }
[data-slide="summary"] ~ .yr__zones { bottom: calc(100px + env(safe-area-inset-bottom)); }

/* 矮的手機（320×568 這種）：稀有度看底座就知道，小標籤收起來，標題縮一號，讓底下那句留在畫面裡 */
@media (max-height: 640px) {
  .yr__medals { gap: 6px; }
  .yr__m em { display: none; }
  .yr__flow .yr__h--sm { font-size: 20px; }
  .yr__reveal { top: 36%; width: 72%; }
  .yr__face { gap: 6px; padding: 40px 14px 14px; }
  .yr__face .yr__p { font-size: 13px; line-height: 1.45; }
  .yr__seal { top: 10px; right: 10px; padding: 3px 7px; font-size: 11px; }
  .yr__t { font-size: 30px; }
  .yr__pct { font-size: 48px; }
}

/* 減少動態：靜態畫面，不自動往下翻（base.css 已關掉全站動畫，這裡把動畫的終點補上） */
.yr--still .yr-a, .yr--still .yr__fan span, .yr--still .yr__m, .yr--still .yr__hist i, .yr--still .yr__sheet { animation: none; opacity: 1; transform: none; }
.yr--still .yr__fan span { transform: rotate(var(--r)); }
.yr--still .yr__streak b { animation: none; transform: none; }
.yr--still .yr__clock .hr, .yr--still .yr__clock .mn, .yr--still .yr__reveal > div, .yr--still .yr__bg, .yr--still .yr__gift, .yr--still .yr__seal, .yr--still .yr__tap { animation: none; }
.yr--still .yr__tap::after, .yr--still .yr__ripple i { display: none; }
</style>
