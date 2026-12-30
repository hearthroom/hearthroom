<script setup lang="ts">
/**
 * 聖誕通行證頁（原型 #red-pass）：主視覺、等級與星星、今日任務、三排十級獎勵、三張通行證、我的聖誕裝扮、
 * 聖誕之星牆與最近解鎖。每一個數字（等級門檻、星星、每級積分與道具、價格與付款就到帳的積分、能不能買）
 * 都照 Harbor 回的表，這裡不留價格。首次掛載與跨過停售換日時讀取，不輪詢。
 * 活動沒開（404）就回首頁；Harbor 讀不到時數字寫讀不到，擁有的裝扮照列；令牌被拒請他重新登入。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import AccountIcon from "@/components/AccountIcon.vue";
import BadgeMedal from "@/components/BadgeMedal.vue";
import CheckinStage, { type StageOutcome } from "@/components/checkin/CheckinStage.vue";
import CommunityAvatar from "@/components/CommunityAvatar.vue";
import CommunityName from "@/components/CommunityName.vue";
import { useCheckin } from "@/lib/checkin-store";
import { communityRequest } from "@/lib/community";
import { skinOf, type EffectiveAppearance } from "@/lib/community-appearance";
import { useAppearance } from "@/lib/appearance";
import { relativeTime, whole } from "@/lib/format";
import { pageTitle } from "@/lib/i18n";
import type { RewardTask } from "@/lib/rewards";
import { loginPath } from "@/lib/login-return";
import { planDate, planPrice } from "@/lib/period-plan";
import {
  starDeadline, chatProgress, cosmeticName, eventClock, loadPass, packCompare, passCheckout, passViewFor, projectedTooLate, reachableLevel, rowCredits, saleOpenAt, SALE_END, SALE_LAST_DAY, SALE_START,
  TASKS, TIERS, upgradeCredits, type PassView, type Product, type TaskState, type Tier,
} from "@/lib/pass";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { badgeRarity } from "@/lib/badge-rarity";
import { COSMETICS, cosmetic } from "../../../shared/cosmetics";
import { XMAS_2026, XMAS_2026_BADGES } from "../../../shared/xmas-2026";

type Wall = { stars: { handle: string; name: string | null }[]; more?: boolean; recent: { handle: string; name: string | null; item: string; at: number }[] };

const { t, locale } = useI18n();
const route = useRoute();
const router = useRouter();
const session = useSession();
const rewards = useCheckin();
const { lp } = useLocalePath();
const { skin, xmasOpen } = useAppearance();

const view = ref<PassView | null>(null);
watch(() => passViewFor(String(session.me?.accountNumId)), (next) => {
  if (next?.state === "ok" && view.value?.state === "ok") view.value = next;
});
const wall = ref<Wall | null>(null);
/** 最近解鎖：同一人的靜態版與動態版同名，只列一次 */
const recent = computed(() => (wall.value?.recent ?? []).filter((r, i, all) => all.findIndex((o) => o.handle === r.handle && o.item.replace(/_a$/, "") === r.item.replace(/_a$/, "")) === i));
const failed = ref(false);
const now = ref(Date.now());
const saleEnded = computed(() => now.value >= SALE_END);
const selling = computed(() => saleOpenAt(now.value));
/** 頁首：站台設定說開著才先畫；讀開關失敗時守衛放行，等這頁自己的通行證回應（沒開就 404 回首頁）再畫 */
/** 主視覺讀不到就整張拿掉，只留深色底，不露出破圖示 */
const heroArtFailed = ref(false);
const heroOn = computed(() => xmasOpen.value || (!!view.value && view.value.state !== "gone"));

async function load() {
  failed.value = false;
  const id = session.me?.accountNumId;
  try {
    const token = id ? await session.accessToken() : null;
    // 有身分卻拿不到令牌＝登入過期：寫重新登入，不停在載入中
    if (!id || !token) { view.value = { state: "denied" }; return; }
    const samePlayer = () => session.me?.accountNumId === id;
    const v = await loadPass(token, String(id), true, samePlayer);
    if (!samePlayer()) return;
    if (v?.state === "gone") { void router.replace(lp("/")); return; }
    view.value = v;
    if (v?.state === "ok" || v?.state === "unavailable")
      void communityRequest<Wall>("/community/pass/wall", token).then((w) => { wall.value = w; }).catch(() => {});
  } catch {
    failed.value = true;
  }
}
onMounted(() => {
  document.title = pageTitle(t("pass.title"));
  void load();
  // 簽到面板給今日任務的「可領取」；和通行證並行讀，讀不到就照舊只寫進度
  if (session.me) void rewards.load();
});

const pass = computed(() => (view.value?.state === "ok" ? view.value.pass : null));
const starEnd = computed(() => pass.value ? starDeadline(pass.value) : SALE_END);
const inWindow = computed(() => now.value >= SALE_START && now.value < starEnd.value);
const extended = computed(() => starEnd.value > SALE_END);
const doubleToday = computed(() => !saleEnded.value && pass.value?.doubleToday);
// 停售與集星分開計時。跨過原本的換日點時重讀當天任務，避免沿用加倍日的進度。
watch([now, starEnd], ([at, until], _, onCleanup) => {
  const next = at < SALE_END ? SALE_END : until;
  if (at < SALE_START || !(at < next)) return;
  const timer = window.setTimeout(() => { now.value = Date.now(); }, Math.min(2_147_483_647, Math.max(0, next - Date.now())));
  onCleanup(() => window.clearTimeout(timer));
}, { immediate: true });
watch(saleEnded, (closed) => {
  if (closed && inWindow.value) {
    void load();
    if (session.me) void rewards.load();
  }
});
const owned = computed(() => (view.value?.state === "ok" || view.value?.state === "unavailable" ? view.value.owned : [])
  .filter((k) => cosmetic(k)?.series === "xmas2026"));

const day = (ms: number) => new Intl.DateTimeFormat(locale.value, { month: "numeric", day: "numeric", timeZone: "Asia/Taipei" }).format(ms);
const dates = computed(() => t("pass.dates", { start: day(SALE_START), end: day(extended.value ? starEnd.value - 86_400_000 : SALE_LAST_DAY) }));
const daysLeft = computed(() => Math.ceil((starEnd.value - now.value) / 86_400_000));
const doubleDays = computed(() => {
  const d = XMAS_2026.doubleDays.map((s) => Date.parse(`${s}T12:00:00+08:00`));
  return t("pass.dates", { start: day(d[0]), end: day(d[d.length - 1]) });
});
const clock = (ms: number) => eventClock(ms, locale.value);
const deadline = computed(() => {
  if (extended.value && !saleEnded.value) return t("pass.chat.deadlines", { sale: clock(SALE_END), chat: clock(starEnd.value) });
  if (now.value >= starEnd.value) return t("pass.ended");
  return t("pass.deadline", { time: clock(starEnd.value) });
});
/** 開賣前寫幾點開賣；結束後不再列購買卡，停止累積那行換成活動已結束 */
const FESTIVE_END = Date.parse(XMAS_2026.festiveEnd);
const beforeSale = now.value < SALE_START;
const blockedText = (r: string) => (r === "not_on_sale" && beforeSale ? t("pass.blocked.opensAt", { time: clock(SALE_START) }) : t(`pass.blocked.${r}`));
const offer = (x: Product) => pass.value!.offers[x];
const price = (x: Product) => planPrice({ priceMicro: offer(x).usdMicro, currency: "USD" }, locale.value);
/** 不能買的原因（not_on_sale、owned、needs_basic、upgrade_instead）；不認得的當作不在販售期間 */
const BLOCKED = ["not_on_sale", "owned", "needs_basic", "upgrade_instead"];
const reason = (x: Product) => (BLOCKED.includes(offer(x).blockedReason ?? "") ? offer(x).blockedReason! : "not_on_sale");
/** 高級卡：Harbor 說改買升級、升級卻也買不了時，寫升級不能買的原因，不叫人去按不存在的按鈕 */
const plusReason = () => (reason("plus") === "upgrade_instead" ? reason("upgrade") : reason("plus"));
const tierName = (tier: Tier) => t(`pass.tier.${tier}`);

const toNext = computed(() => (pass.value?.nextThreshold != null ? Math.max(0, pass.value.nextThreshold - pass.value.stars) : null));
const meter = computed(() => (pass.value?.nextThreshold ? Math.min(1, pass.value.stars / pass.value.nextThreshold) : 1));
/**
 * 任務狀態分兩件事：星有沒有算（通行證 claimed：達標或領了就算，打勾）、積分有沒有領（簽到面板）。
 * 積分還沒領的項，尾端多一個領取；領了還在處理、星也還沒算的寫處理中；其餘沒算的寫進度。
 * 簽到不在這裡領（補簽、月卡代領都在簽到頁）。
 */
function task(k: (typeof TASKS)[number], state: TaskState | undefined) {
  const done = !!state?.claimed;
  const r = k === "checkin" ? undefined : rewards.panel?.tasks.daily.find((x) => x.id === k);
  const title = k === "rotation" && r?.type === "new_chart_view" ? t("task.newChart.title") : t(`pass.task.${k}`);
  const claimable = r?.status === "claimable" ? r : null;
  const pending = !done && r?.status === "pending";
  return { title, done, claimable, pending, progress: state && !done && !claimable && !pending && state.target ? `${whole(state.progress)} / ${whole(state.target)}` : "" };
}
const tasks = computed(() => TASKS.map((k) => ({ k, ...task(k, pass.value?.today?.[k]) })));
/** 領取鈕的朗讀：星已算的說「已算星，積分可領取」，星沒算的（舊伺服器、截止後）只說積分 */
function claimLabel({ k, done, title }: (typeof tasks.value)[number]) {
  const failed = claimFailed.value.has(k);
  const key = done ? (failed ? "pass.task.retryAria" : "pass.task.claimAria") : (failed ? "pass.task.creditsRetryAria" : "pass.task.creditsAria");
  return t(key, { task: title });
}

// ---- 在這頁領今日任務（和簽到頁同一個領取、同一個開箱舞台） ----
const claiming = ref<string | null>(null);
interface StageRun { id: number; k: string; chest: string; request: () => Promise<StageOutcome>; scrollY: number }
const stage = shallowRef<StageRun | null>(null);
let runs = 0;
let outcome: StageOutcome | null = null;
/** 給螢幕閱讀器：進頁（或回到頁面）時說一次今天幾項算進星星；領取不改星數，不再宣告 */
const counted = ref("");
watch(() => !!pass.value, (ready) => {
  if (ready) void nextTick(() => { counted.value = t("pass.task.counted", { n: tasks.value.filter((x) => x.done).length, total: TASKS.length }); });
}, { immediate: true });
/** 直接給積分的任務（沒有寶箱）領不到時，按鈕改寫再試一次（同簽到頁） */
const claimFailed = ref(new Set<string>());
const toast = ref("");
let toastTimer = 0;
function say(text: string) { toast.value = text; window.clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { toast.value = ""; }, 2600); }
onBeforeUnmount(() => window.clearTimeout(toastTimer));
async function claim(k: string, r: RewardTask) {
  if (claiming.value) return;
  claiming.value = k;
  if (r.reward.chest) {
    outcome = null;
    stage.value = { id: ++runs, k, chest: r.reward.chest, scrollY: window.scrollY, request: async () => ({ claims: [await rewards.claimTask(r)], recap: false }) };
    return;
  }
  let ok = false;
  let amount = 0;
  try {
    const c = await rewards.claimTask(r);
    claimFailed.value.delete(k);
    // 只有真的發了才說拿到多少；處理中或沒發放的照重讀的結果寫
    ok = c.status === "granted";
    amount = c.credits ?? r.reward.credits ?? 0;
  } catch {
    // 沒領到：照舊可領取，按鈕改寫再試一次（朗讀也改）
    claimFailed.value = new Set([...claimFailed.value, k]);
  }
  try {
    await afterClaim();
  } finally {
    claiming.value = null;
  }
  if (ok) say(t("task.claimed.toast", { amount: whole(amount) }));
  await nextTick();
  focusTask(k);
}
/** 焦點放回那一項：還能按（沒領到）就回到按鈕，領完不再是按鈕就回到那一列 */
function focusTask(k: string) {
  const row = document.querySelector<HTMLElement>(`[data-today] [data-task="${k}"]`);
  (row?.querySelector<HTMLElement>("button") ?? row)?.focus({ preventScroll: true });
}
async function closeStage() {
  const run = stage.value;
  stage.value = null;
  if (!run) return;
  try {
    await afterClaim();
  } finally {
    claiming.value = null;
  }
  await nextTick();
  // 回到打開前的位置
  window.scrollTo({ top: run.scrollY, behavior: "instant" as ScrollBehavior });
  focusTask(run.k);
}
/** 領完重讀簽到面板與錢包（領取鈕換成已領）和通行證（星星不因領取而變，照讀以防伺服器較舊）；沒領到也重讀 */
async function afterClaim() {
  const id = session.me?.accountNumId;
  const passAgain = async () => {
    const token = id ? await session.accessToken() : null;
    const samePlayer = () => session.me?.accountNumId === id;
    const v = token ? await loadPass(token, String(id), true, samePlayer).catch(() => null) : null;
    if (samePlayer() && v?.state === "ok") view.value = v;
  };
  // 重讀失敗（含錢包）不影響已領到的結果：照現有畫面，下次進頁再讀
  await Promise.all([passAgain().catch(() => {}), rewards.settle().catch(() => {})]);
}

const rowOpen = (row: Tier) => row === "free" || (row === "basic" ? pass.value?.tier !== "free" : pass.value?.tier === "plus");
const levels = computed(() => Array.from({ length: Math.max(0, ...TIERS.map((r) => pass.value?.rows[r]?.length ?? 0)) }, (_, i) => i + 1));
const upgrade = computed(() => (pass.value ? upgradeCredits(pass.value) : 0));
const itemList = (keys: string[]) => new Intl.ListFormat(locale.value, { type: "conjunction" }).format(keys.map((k) => cosmeticName(t, k)));
/** 每天做滿任務最多升到幾級：活動後期才開始的人升不滿，卡片只算到這一級（活動窗外照整排） */
const catchUp = computed(() => pass.value ? chatProgress(pass.value, now.value) : null);
const cap = computed(() => (pass.value && inWindow.value ? reachableLevel(pass.value, now.value) : Infinity));
const capped = computed(() => cap.value < (pass.value?.thresholds.length ?? 0));
const projected = computed(() => {
  const p = pass.value;
  if (!p || !inWindow.value || catchUp.value) return "";
  if (capped.value) return t("pass.projectedCap", { level: whole(cap.value) });
  if (!p.projectedMaxOn || projectedTooLate(p)) return "";
  return t("pass.projected", { date: planDate(p.projectedMaxOn, locale.value) });
});
const totals = computed(() => {
  const rows = pass.value?.rows, n = cap.value;
  const basic = rowCredits(rows?.basic, n), plus = basic + rowCredits(rows?.plus, n);
  return { free: rowCredits(rows?.free, n), basic, plus };
});
/** 舊等級表可能仍有隨方案附贈的名稱色，只列目錄中確實有解鎖等級的通行證裝扮。 */
const levelItems = (items: string[]) => items.filter((k) => {
  const item = cosmetic(k);
  return item?.series === "xmas2026" && item.source.kind === "pass" && item.source.level != null;
});
/** 滿級那格的徽章：一枚成就三種形態，每一排一種 */
const formOf = (row: Tier) => { const b = XMAS_2026_BADGES.find((x) => x.row === row)!; return { key: b.badge, icon: b.icon, category: "event", level: b.level }; };
const badgeAt = (row: Tier, level: number) => (formOf(row).level === level ? formOf(row) : null);
const rarityName = (row: Tier) => t(`badgeWall.rarity.${badgeRarity(formOf(row))}`);
/** 一格裡的東西：道具，滿級再加徽章（格子窄，只寫短名；全名與稀有度在滑鼠提示與下面的卡片） */
const cellName = (row: Tier, level: number, items: string[], rarity = false) => new Intl.ListFormat(locale.value, { type: "conjunction" }).format([...items.map((k) => cosmeticName(t, k)), ...(badgeAt(row, level) ? [rarity ? `${t("pass.badge")} · ${rarityName(row)}` : t("pass.badgeShort")] : [])]);
/** 縮圖：主題用它的底圖，頭像、頭像框、橫幅用道具圖；名字樣式沒有圖 */
const thumb = (key: string) => (cosmetic(key)?.slot === "theme" ? `/skins/xmas/${skinOf(key)}/kv.webp` : cosmetic(key)?.asset || "");
/** 一格的圖：動態版與靜態版共用一張圖，同一張只放一次 */
const arts = (items: string[]) => [...new Set(items.map(thumb).filter(Boolean))];
const names = (items: string[]) => itemList(items);

/** 三張卡：滿級共得（付費＝付款就到帳＋升級領取）、和同價點數包比、送哪些裝扮（高級含標準那排） */
const CARD_BANNER: Record<Tier, string> = { free: "/skins/xmas/red/kv.webp", basic: "/cosmetics/xmas2026/banner_xmas_snowtown.webp", plus: "/cosmetics/xmas2026/banner_xmas_goldsatin_a.webp" };
const times = (n: number) => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(n);
const cards = computed(() => TIERS.map((x) => {
  const paid = x === "free" ? 0 : offer(x).credits;
  const total = paid + totals.value[x];
  const keys = (x === "plus" ? ["plus", "basic"] as Tier[] : [x]).flatMap((r) => levelItems(pass.value?.rows[r]?.flatMap((c) => c.items) ?? []));
  const pics = [...new Set(keys.map(thumb).filter(Boolean))];
  return {
    x, paid, total, keys, cost: x === "free" ? "" : price(x), pics: pics.slice(0, 4), more: Math.max(0, pics.length - 4),
    animated: keys.filter((k) => cosmetic(k)?.motion === "animated").length,
    // 直接隨方案附贈的名稱顏色，高級含標準那一款
    gifts: COSMETICS.filter((c) => c.series === "xmas2026" && c.slot === "name" && c.source.kind === "pass" && c.source.level == null
      && (c.source.row === x || (x === "plus" && c.source.row === "basic"))).map((c) => c.key),
    vs: x === "free" ? null : packCompare(offer(x).usdMicro, total),
    mine: x === "free" || (x === "basic" ? pass.value?.tier !== "free" : pass.value?.tier === "plus"),
  };
}));
/** 免費玩家、標準買得到：進度卡上提示買標準，已達到的等級立刻補發 */
const toCards = () => document.getElementById("pass-cards")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
const nudge = computed(() => (pass.value?.tier === "free" && offer("basic").buyable ? rowCredits(pass.value.rows.basic, pass.value.level) : null));
/** 名字與稱號牌沒有圖：照衣櫃的做法，直接用那個效果畫出來 */
const lookOf = (key: string): EffectiveAppearance => ({ avatarUrl: null, decorationUrl: null, nameStyle: cosmetic(key)?.slot === "name" ? key : "none", frame: "none", ...(cosmetic(key)?.slot === "tag" ? { tag: key } : {}) });
</script>

<template>
  <div v-if="session.me" class="page pass-page">
    <header v-if="heroOn" class="pass-hero">
      <img v-if="!heroArtFailed" class="pass-hero__art" :src="`/skins/xmas/${skin ?? 'red'}/kv.webp`" alt="" decoding="async" @error="heroArtFailed = true" />
      <p class="eyebrow pass-hero__eyebrow"><span data-dates>{{ dates }}</span><template v-if="inWindow"> · {{ $t("pass.daysLeft", { n: daysLeft }, daysLeft) }}</template></p>
      <h1 class="display pass-hero__title">{{ $t("pass.title") }}</h1>
      <p class="pass-hero__lead">{{ $t(saleEnded && inWindow ? "pass.chat.only" : "pass.lead") }}</p>
    </header>

    <p v-if="failed" class="notice notice--error" role="alert">{{ $t("community.failed") }} <button type="button" class="btn btn--sm" @click="load()">{{ $t("linked.retry") }}</button></p>
    <p v-else-if="!view" class="muted" role="status">{{ $t("state.loading") }}</p>
    <p v-else-if="view.state === 'denied'" class="notice" role="alert">{{ $t("pass.denied") }} <RouterLink class="btn btn--sm" :to="lp(loginPath(route.fullPath))">{{ $t("pass.signIn") }}</RouterLink></p>

    <div v-else class="pass-page__body">
      <div class="pass-page__main">
        <p v-if="view.state === 'unavailable'" class="notice" role="status">{{ $t("pass.unavailable") }}</p>

        <section v-if="pass" class="panel pass-me">
          <div class="pass-me__lv" role="img" :aria-label="$t('pass.levelLabel', { n: pass.level })"><small aria-hidden="true">LV</small><b aria-hidden="true">{{ pass.level }}</b></div>
          <div class="pass-me__info">
            <div class="pass-me__xp">
              <span class="pass-me__title"><b>★ {{ $t("pass.stars", { n: whole(pass.stars) }, pass.stars) }}</b><span class="pass-me__tier" :class="`pass-me__tier--${pass.tier}`">{{ $t("pass.yourTier", { tier: tierName(pass.tier) }) }}</span></span>
              <span v-if="toNext !== null">{{ $t("pass.next", { n: whole(toNext), level: pass.level + 1 }, toNext) }}<template v-if="projected && inWindow"> · <span data-projected>{{ projected }}</span></template></span>
              <span v-else>{{ $t("pass.maxed") }}</span>
            </div>
            <div class="meter" role="progressbar" aria-valuemin="0" :aria-valuemax="pass.nextThreshold ?? pass.stars" :aria-valuenow="pass.stars" :aria-label="$t('pass.starsLabel')"><i :style="{ '--v': meter }" /></div>
            <template v-if="inWindow">
              <h2 class="sr-only">{{ $t("pass.today") }}</h2>
              <ul class="pass-me__today" data-today>
                <li v-for="x in tasks" :key="x.k" :data-task="x.k" tabindex="-1" :class="{ 'is-done': x.done, 'is-claimable': x.claimable, 'is-pending': x.pending }">
                  <button v-if="x.claimable" type="button" class="pass-me__claim" :disabled="claiming === x.k" :aria-busy="claiming === x.k" :aria-label="claimLabel(x)" @click="claim(x.k, x.claimable)">
                    <span class="pass-me__check" aria-hidden="true">{{ x.done ? "✓" : "" }}</span>
                    <span class="pass-me__label">{{ x.title }}</span>
                    <span class="pass-me__cta" aria-hidden="true">{{ claimFailed.has(x.k) ? $t("task.cta.retry") : $t("task.cta.claim") }}</span>
                  </button>
                  <template v-else>
                    <span class="pass-me__check" aria-hidden="true"><svg v-if="x.pending" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8" /><path d="M12 8v4l2.5 2" /></svg><template v-else>{{ x.done ? "✓" : "" }}</template></span>{{ x.title }}<span v-if="x.done" class="sr-only">{{ $t("pass.task.done") }}</span><small v-if="x.progress">{{ x.progress }}</small><small v-if="x.pending">{{ $t("wallet.record.pending") }}</small>
                  </template>
                </li>
              </ul>
              <p class="sr-only" role="status" data-today-status>{{ counted }}</p>
            </template>
            <div v-if="catchUp" class="pass-me__catch-up" data-chat-catch-up>
              <strong>{{ $t("pass.chat.progress", { bonus: whole(catchUp.bonusStars), next: whole(catchUp.turnsToNext) }) }}</strong>
              <span>{{ $t("pass.chat.rule", { step: whole(catchUp.turnsPerStar) }) }}</span>
              <span>{{ $t("pass.chat.left", { n: whole(catchUp.toMax) }, catchUp.toMax) }}</span>
            </div>
            <p v-if="inWindow && catchUp" class="pass-me__how">
              <span :class="{ 'pass-me__double': doubleToday }">{{ $t("pass.chat.daily", { n: doubleToday ? 2 : 1 }, doubleToday ? 2 : 1) }}</span>
            </p>
            <p v-else-if="!saleEnded || inWindow" class="pass-me__how">
              <span>{{ $t("pass.how") }}</span>
              <span v-if="inWindow && doubleToday" class="pass-me__double">{{ $t("pass.doubleToday") }}</span>
              <span v-else-if="selling">{{ $t("pass.doubleDays", { dates: doubleDays }) }}</span>
            </p>
            <p class="subtle pass-me__deadline" data-deadline>{{ deadline }}</p>
          </div>
          <div v-if="selling && offer('upgrade').buyable" class="pass-me__upgrade">
            <p>{{ pass.level > 0
              ? $t("pass.upgrade.text", { price: price('upgrade'), now: whole(offer('upgrade').credits), credits: whole(upgrade), levels: pass.level }, pass.level)
              : $t("pass.upgrade.textNone", { price: price('upgrade'), now: whole(offer('upgrade').credits) }) }}</p>
            <a class="btn btn--primary" data-buy="upgrade" :href="passCheckout('upgrade')" target="_blank" rel="noopener">{{ $t("pass.upgrade.button", { price: price('upgrade') }) }}</a>
          </div>
          <div v-else-if="selling && nudge !== null" class="pass-me__upgrade" data-nudge>
            <p>{{ pass.level > 0
              ? $t("pass.nudge.text", { now: whole(offer('basic').credits), credits: whole(nudge), levels: pass.level }, pass.level)
              : $t("pass.nudge.textNone", { now: whole(offer('basic').credits) }) }}</p>
            <button type="button" class="btn btn--primary" @click="toCards">{{ $t("pass.cards") }}</button>
          </div>
        </section>

        <template v-if="pass">
          <h2 class="pass-page__h2">{{ $t("pass.rewards") }}</h2>
          <p class="pass-page__sub">{{ $t("pass.rewards.sub") }}</p>
          <section class="panel pass-track">
            <div class="pass-grid" :style="{ '--cols': levels.length }">
              <div class="pass-grid__corner" />
              <div v-for="n in levels" :key="n" class="pass-grid__col" :class="{ 'is-now': n === pass.level }" :style="{ '--l': n }" data-col>
                <b>Lv{{ n }}</b>
                <template v-if="pass.thresholds?.[n - 1] != null"><span aria-hidden="true">★{{ whole(pass.thresholds[n - 1]) }}</span><span class="sr-only">{{ $t("pass.stars", { n: whole(pass.thresholds[n - 1]) }, pass.thresholds[n - 1]) }}</span></template>
              </div>
              <template v-for="(r, ri) in TIERS" :key="r">
                <div class="pass-grid__rowh" :class="`pass-grid__rowh--${r}`" :style="{ '--t': ri + 1 }">
                  <b>{{ tierName(r) }}</b>
                  <small v-if="r !== 'free'">{{ price(r) }}</small>
                  <AccountIcon v-if="!rowOpen(r)" name="lock" />
                </div>
                <div v-for="(cell, i) in pass.rows[r]" :key="i" class="pass-cell" :style="{ '--t': ri + 1, '--l': i + 1 }" :data-row="r" :data-locked="rowOpen(r) ? undefined : ''" :title="cellName(r, i + 1, levelItems(cell.items), true) || undefined"
                  :class="{ 'pass-cell--got': rowOpen(r) && cell.claimed, 'is-now': i + 1 === pass.level, [`pass-cell--${r}`]: true }">
                  <span v-if="!rowOpen(r)" class="pass-cell__mark"><AccountIcon name="lock" /><span class="sr-only">{{ $t("pass.cell.locked") }}</span></span>
                  <span v-else-if="cell.claimed" class="pass-cell__mark pass-cell__mark--got" aria-hidden="true">✓</span>
                  <span v-if="cell.claimed && rowOpen(r)" class="sr-only">{{ $t("pass.cell.claimed") }}</span>
                  <span class="pass-cell__art" aria-hidden="true">
                    <img v-for="src in arts(levelItems(cell.items)).slice(0, 2)" :key="src" :src="src" alt="" loading="lazy" decoding="async" />
                    <BadgeMedal v-if="badgeAt(r, i + 1)" :badge="badgeAt(r, i + 1)!" />
                    <AccountIcon v-else-if="!levelItems(cell.items).length" name="gift" class="pass-cell__gift" />
                  </span>
                  <small class="pass-cell__name">{{ cellName(r, i + 1, levelItems(cell.items)) }}</small>
                  <span class="pass-cell__credits">{{ $t("pass.cell.credits", { n: whole(cell.credits) }) }}</span>
                </div>
              </template>
            </div>
          </section>

          <template v-if="!saleEnded">
          <h2 class="pass-page__h2">{{ $t("pass.cards") }}</h2>
          <p class="pass-page__sub">{{ $t("pass.cards.sub", { time: clock(FESTIVE_END) }) }}</p>
          <div id="pass-cards" class="pass-cards">
            <section v-for="c in cards" :key="c.x" class="panel pass-card" :class="[`pass-card--${c.x}`, { 'pass-card--mine': c.x !== 'free' && c.mine }]" :data-card="c.x">
              <header class="pass-card__head">
                <img :src="CARD_BANNER[c.x]" alt="" loading="lazy" decoding="async" />
                <span v-if="c.x === 'plus'" class="pass-card__flag">{{ $t("pass.card.pick") }}</span>
                <h3>{{ c.cost ? tierName(c.x) : $t("pass.card.everyone") }}</h3>
                <p class="pass-card__price">{{ c.cost || tierName(c.x) }}</p>
              </header>
              <div class="pass-card__value">
                <p class="pass-card__cap" data-cap>{{ capped ? $t("pass.card.reach", { level: cap }) : $t(catchUp ? "pass.chat.ifMax" : "pass.card.max", { levels: pass.rows[c.x].length }) }}</p>
                <p class="pass-card__total" data-total>{{ $t("pass.card.credits", { n: whole(c.total) }) }}</p>
                <p v-if="c.vs && (c.vs.times || capped)" class="pass-card__vs" data-vs><template v-if="c.vs.times"><b>{{ $t("pass.card.times", { x: times(c.vs.times) }) }}</b> </template><span>{{ $t("pass.card.regular", { price: c.cost, credits: whole(c.vs.regular) }) }}</span></p>
              </div>
              <dl class="pass-card__parts">
                <div v-if="c.x !== 'free'"><dt>{{ $t("pass.card.paid") }}</dt><dd data-paid>{{ whole(c.paid) }}</dd></div>
                <div><dt>{{ $t("pass.card.byLevel") }}</dt><dd>{{ whole(totals[c.x]) }}</dd></div>
              </dl>
              <div class="pass-card__extra">
                <p class="pass-card__medal" data-badge><BadgeMedal :badge="formOf(c.x)" /><span>{{ $t("pass.card.badge", { name: $t("pass.badge") }) }}<b :data-rarity="badgeRarity(formOf(c.x))">{{ rarityName(c.x) }}</b></span></p>
                <div v-if="c.gifts.length" class="pass-card__gift" data-gift>
                  <p>{{ $t("pass.card.gift") }}</p>
                  <p class="pass-card__colors"><CommunityName v-for="k in c.gifts" :key="k" :name="cosmeticName(t, k)" :appearance="lookOf(k)" /></p>
                </div>
              </div>
              <div class="pass-card__looks" data-looks>
                <p>{{ $t("pass.card.looks", { n: c.keys.length }, c.keys.length) }}<template v-if="c.animated"> · {{ $t("pass.card.looksAnimated", { n: c.animated }, c.animated) }}</template></p>
                <ul aria-hidden="true">
                  <li v-for="src in c.pics" :key="src"><img :src="src" alt="" loading="lazy" decoding="async" /></li>
                  <li v-if="c.more" class="pass-card__more">{{ $t("pass.cell.credits", { n: c.more }) }}</li>
                </ul>
                <p class="sr-only">{{ $t("pass.card.items", { items: names(c.keys) }) }}</p>
              </div>
              <p class="pass-card__foot">
                <span v-if="c.x === 'free'" class="pass-card__ok">{{ $t("pass.card.joined") }}</span>
                <template v-else-if="c.x === 'basic'">
                  <a v-if="offer('basic').buyable" class="btn btn--primary" data-buy="basic" :href="passCheckout('basic')" target="_blank" rel="noopener">{{ $t("pass.card.buyBasic") }}</a>
                  <span v-else :class="reason('basic') === 'owned' ? 'pass-card__ok' : 'pass-card__wait'" data-blocked="basic">{{ blockedText(reason("basic")) }}</span>
                </template>
                <template v-else>
                  <a v-if="offer('plus').buyable" class="btn btn--primary" data-buy="plus" :href="passCheckout('plus')" target="_blank" rel="noopener">{{ $t("pass.card.buyPlus") }}</a>
                  <a v-else-if="offer('plus').blockedReason === 'upgrade_instead' && offer('upgrade').buyable" class="btn btn--primary" data-buy="upgrade" :href="passCheckout('upgrade')" target="_blank" rel="noopener">{{ $t("pass.upgrade.button", { price: price("upgrade") }) }}</a>
                  <span v-else :class="plusReason() === 'owned' ? 'pass-card__ok' : 'pass-card__wait'" data-blocked="plus">{{ blockedText(plusReason()) }}</span>
                </template>
              </p>
            </section>
          </div>
          </template>
        </template>
      </div>

      <aside class="pass-page__side">
        <section class="panel pass-side">
          <h2>{{ $t("pass.style") }}</h2>
          <ul v-if="owned.length" class="pass-owned">
            <li v-for="k in owned" :key="k" :data-owned="k">
              <img v-if="thumb(k)" :src="thumb(k)" alt="" loading="lazy" decoding="async" />
              <span><CommunityName v-if="cosmetic(k)?.slot === 'name' || cosmetic(k)?.slot === 'tag'" :name="cosmetic(k)?.slot === 'name' ? cosmeticName(t, k) : ''" :appearance="lookOf(k)" /><template v-else>{{ cosmeticName(t, k) }}</template><small v-if="cosmetic(k)?.motion === 'animated'" class="pass-owned__motion">{{ $t("style.motion.animated") }}</small></span>
            </li>
          </ul>
          <p v-else class="subtle">{{ $t("pass.style.empty") }}</p>
          <RouterLink class="btn btn--sm" :to="lp('/style')">{{ $t("pass.style.go") }}</RouterLink>
        </section>
        <section v-if="wall" class="panel pass-side">
          <h2>{{ $t("pass.wall") }}</h2>
          <p class="subtle">{{ $t("pass.wall.sub") }}</p>
          <ul v-if="wall.stars.length" class="pass-people">
            <li v-for="p in wall.stars" :key="p.handle"><RouterLink :to="lp(`/authors/${p.handle}`)" class="pass-people__who"><CommunityAvatar :handle="p.handle" :name="p.name || p.handle" /><CommunityName :handle="p.handle" :name="p.name || p.handle" /></RouterLink></li>
          </ul>
          <p v-else class="subtle">{{ $t("pass.wall.empty") }}</p>
          <p v-if="wall.more" class="subtle" data-wall-capped>{{ $t("pass.wall.capped", { n: whole(wall.stars.length) }) }}</p>
        </section>
        <section v-if="wall?.recent.length" class="panel pass-side">
          <h2>{{ $t("pass.recent") }}</h2>
          <ul class="pass-people">
            <li v-for="r in recent" :key="`${r.handle}:${r.item}`">
              <RouterLink :to="lp(`/authors/${r.handle}`)" class="pass-people__who"><CommunityAvatar :handle="r.handle" :name="r.name || r.handle" /><CommunityName :handle="r.handle" :name="r.name || r.handle" /></RouterLink>
              <span class="pass-people__what">{{ $t("pass.recent.item", { item: cosmeticName(t, r.item) }) }}</span>
              <time class="subtle">{{ relativeTime(r.at) }}</time>
            </li>
          </ul>
          <p class="subtle">{{ $t("pass.publicOnly") }}</p>
        </section>
      </aside>
    </div>
    <CheckinStage
      v-if="stage" :key="stage.id" :chests="[stage.chest]" :plan="rewards.plan" :request="stage.request" :checkin="false" source="task" :pity="rewards.panel?.pityRemaining" :at="rewards.panel?.serverNow"
      @settled="(o) => (outcome = o)" @close="closeStage"
    />
    <div class="toast" role="status" :hidden="!toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.pass-page { max-width: 1240px; }
/* 底色是深色：白字平常壓在主視覺上，圖沒載入時也讀得到 */
.pass-hero { position: relative; overflow: hidden; isolation: isolate; display: grid; gap: var(--s-2); padding: var(--s-6) var(--s-5); margin-bottom: var(--s-5); border-radius: var(--r-lg); background: #17171c; color: #fff; }
.pass-hero__art { position: absolute; inset: -1px; z-index: -2; width: calc(100% + 2px); height: calc(100% + 2px); object-fit: cover; }
.pass-hero::before { content: ""; position: absolute; inset: -1px; z-index: -1; background: linear-gradient(90deg, rgba(0, 0, 0, 0.66), rgba(0, 0, 0, 0.18) 75%); }
.pass-hero__eyebrow, .pass-hero__lead { margin: 0; color: rgba(255, 255, 255, 0.86); }
.pass-hero__title { margin: 0; font-size: 30px; }
.pass-hero__lead { max-width: 36rem; font-size: 14px; line-height: 1.6; }
.pass-page__body { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: var(--s-5); align-items: start; }
@media (max-width: 980px) { .pass-page__body { grid-template-columns: minmax(0, 1fr); } }
.pass-page__main, .pass-page__side { display: grid; gap: var(--s-3); min-width: 0; }
.pass-page__h2 { margin: var(--s-4) 0 0; font-size: 18px; }
.pass-page__sub { margin: 0; font-size: 13px; color: var(--text-2); }

.pass-me { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--s-4); align-items: center; padding: var(--s-5); }
.pass-me__lv { display: grid; place-items: center; align-content: center; width: 76px; height: 76px; border-radius: 50%; line-height: 1.05; text-align: center; background: var(--accent-grad); color: var(--on-accent); }
.pass-me__lv small { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; }
.pass-me__lv b { font-size: 28px; }
.pass-me__xp { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--s-1) var(--s-3); margin-bottom: var(--s-2); }
.pass-me__title { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--s-1) var(--s-2); }
.pass-me__xp b { font-size: 18px; font-variant-numeric: tabular-nums; }
.pass-me__xp .pass-me__tier { display: inline-flex; align-items: center; height: 22px; padding: 0 var(--s-2); border-radius: var(--r-pill); background: var(--surface-2); font-size: 12px; font-weight: 600; color: var(--text-2); }
.pass-me__xp .pass-me__tier--basic, .pass-me__xp .pass-me__tier--plus { background: var(--accent-tint); color: var(--accent-text); }
.pass-me__xp span { font-size: 12.5px; color: var(--text-2); }
.pass-me__today { list-style: none; display: flex; flex-wrap: wrap; gap: var(--s-2); margin: var(--s-3) 0 0; padding: 0; }
.pass-me__today li { display: inline-flex; align-items: center; gap: var(--s-1); min-height: 30px; padding: 0 var(--s-3) 0 var(--s-1); border-radius: var(--r-pill); background: var(--surface-2); font-size: 13px; }
.pass-me__today li small { color: var(--text-3); font-variant-numeric: tabular-nums; }
.pass-me__check { display: flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--line-strong); font-size: 12px; }
.pass-me__today li.is-done .pass-me__check { background: var(--accent-grad); color: var(--on-accent); box-shadow: none; }
.pass-me__today li:focus { outline: none; }
.pass-me__today li:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.pass-me__check svg { width: 14px; height: 14px; }
.pass-me__today li.is-pending .pass-me__check { box-shadow: none; color: var(--text-3); }
/* 積分可領取：整顆是按鈕，淡底細框（同簽到頁的領取鍵），不搶購買的實心主行動；星已算時圈內照樣打勾 */
.pass-me__today li.is-claimable { padding: 0; background: none; }
.pass-me__claim { position: relative; display: inline-flex; align-items: center; gap: var(--s-1); max-width: 100%; min-height: 30px; padding: 0 var(--s-3) 0 var(--s-1); border: 0; border-radius: var(--r-pill); background: var(--accent-tint); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 35%, transparent); color: var(--text); font: inherit; font-size: 13px; text-align: start; cursor: pointer; }
.pass-me__claim::before { content: ""; position: absolute; inset: -3px; }
.pass-me__claim:hover { background: var(--accent-soft); }
.pass-me__claim:disabled { opacity: .7; cursor: default; }
.pass-me__claim .pass-me__check { background: var(--surface); box-shadow: none; color: var(--accent-text); }
.pass-me__label { font-weight: 600; }
.pass-me__cta { color: var(--accent-text); font-weight: 700; }
.pass-me__today li:lang(ja), .pass-me__claim:lang(ja) { word-break: auto-phrase; }
.pass-me__today li:lang(ko), .pass-me__claim:lang(ko) { word-break: keep-all; }
.pass-me__how { display: flex; flex-wrap: wrap; gap: var(--s-1) var(--s-4); margin: var(--s-3) 0 0; font-size: 12.5px; color: var(--text-2); }
.pass-me__catch-up { display: grid; gap: var(--s-1); margin-top: var(--s-3); padding: var(--s-3) var(--s-4); border-radius: 12px; background: color-mix(in srgb, var(--accent) 7%, transparent); font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
.pass-me__catch-up strong { color: var(--accent-text); font-size: 15px; }
.pass-me__double { color: var(--accent-text); font-weight: 700; }
.pass-me__deadline { margin: var(--s-2) 0 0; }
.pass-me__upgrade { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3) var(--s-4); padding: var(--s-4); border-radius: var(--r-md); background: var(--accent-tint); }
.pass-me__upgrade p { flex: 1 1 22rem; margin: 0; font-size: 13.5px; }
@media (max-width: 560px) { .pass-me { grid-template-columns: minmax(0, 1fr); } }

/* position：格子裡的 .sr-only 是絕對定位，包含塊要落在捲動框裡，不然會逃出來把手機整頁撐寬 */
.pass-track { position: relative; overflow-x: auto; padding: var(--s-4); }
.pass-grid { display: grid; grid-template-columns: 64px repeat(var(--cols), minmax(68px, 1fr)); gap: 6px; min-width: 800px; }
/* 桌機：等級橫排、三種通行證直排；手機轉過來，一列一個等級、三欄是三種通行證，不用左右滑 */
.pass-grid__corner { grid-area: 1 / 1; }
.pass-grid__col { grid-area: 1 / calc(var(--l) + 1); }
.pass-grid__rowh { grid-area: calc(var(--t) + 1) / 1; }
.pass-cell { grid-area: calc(var(--t) + 1) / calc(var(--l) + 1); }
.pass-grid__col { display: grid; justify-items: center; gap: 2px; padding-bottom: 2px; font-size: 11.5px; font-weight: 500; color: var(--text-2); }
.pass-grid__col b { display: inline-flex; align-items: center; height: 22px; padding: 0 var(--s-2); border-radius: var(--r-pill); font-size: 12.5px; color: var(--text); }
.pass-grid__col.is-now { color: var(--accent-text); }
.pass-grid__col.is-now b { background: var(--accent-grad); color: var(--on-accent); }
/* 窄螢幕橫向捲動時，左欄的排名（免費、標準、高級）留在原地 */
.pass-grid__rowh, .pass-grid__corner { position: sticky; left: 0; z-index: 1; background: var(--surface); }
.pass-grid__rowh { display: grid; align-content: center; justify-items: start; gap: 2px; padding-right: var(--s-2); font-size: 13px; color: var(--text); }
.pass-grid__rowh small { font-size: 12px; font-weight: 600; color: var(--text-2); font-variant-numeric: tabular-nums; }
.pass-grid__rowh :deep(svg) { width: 14px; height: 14px; color: var(--text-3); }
.pass-grid__rowh--plus b, .pass-grid__rowh--plus small { color: var(--accent-text); }
/* 每格同一個骨架：圖、名字（兩行高）、積分；積分永遠在同一條線上 */
.pass-cell { position: relative; display: grid; grid-template-rows: 48px 2.5em auto; justify-items: center; align-items: center; gap: 4px; padding: var(--s-2) 4px; border-radius: var(--r-sm); background: var(--surface-2); text-align: center; box-shadow: inset 0 0 0 1px var(--line); }
.pass-cell--plus { background: color-mix(in srgb, var(--accent) 11%, var(--surface-2)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 30%, transparent); }
.pass-cell.is-now { box-shadow: inset 0 0 0 1px var(--accent); }
.pass-cell--got { box-shadow: inset 0 0 0 1.5px var(--accent); }
.pass-cell__mark { position: absolute; top: 4px; right: 4px; display: flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 50%; color: var(--text-3); font-size: 10px; }
.pass-cell__mark :deep(svg) { width: 12px; height: 12px; }
.pass-cell__mark--got { background: var(--accent-grad); color: var(--on-accent); }
.pass-cell__art { display: flex; align-items: center; justify-content: center; width: 100%; height: 48px; min-width: 0; }
.pass-cell__art img { width: 44px; height: 44px; flex: none; border-radius: var(--r-sm); object-fit: cover; }
/* 一格兩件：第二張疊在第一張右下，兩件都看得到 */
.pass-cell__art img + img { width: 36px; height: 36px; margin: 14px 0 0 -18px; box-shadow: 0 0 0 2px var(--surface-2); }
/* 滿級的徽章：單獨一枚放大，跟道具同一格時疊在右下 */
.pass-cell__art .badge-medal { --medal: 50px; }
.pass-cell__art img + .badge-medal { --medal: 42px; margin: 10px 0 0 -18px; }
.pass-cell__gift { width: 22px; height: 22px; color: var(--text-3); }
.pass-cell__name { align-self: start; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; max-width: 100%; font-size: 11px; line-height: 1.25; color: var(--text-2); }
@media (max-width: 600px) {
  .pass-track { overflow: visible; padding: var(--s-3); }
  .pass-grid { grid-template-columns: 48px repeat(3, minmax(0, 1fr)); min-width: 0; }
  .pass-grid__col { grid-area: calc(var(--l) + 1) / 1; align-content: center; }
  .pass-grid__rowh { grid-area: 1 / calc(var(--t) + 1); justify-items: center; padding: 0 0 2px; text-align: center; }
  .pass-grid__rowh, .pass-grid__corner { position: static; }
  .pass-cell { grid-area: calc(var(--l) + 1) / calc(var(--t) + 1); }
}
.pass-cell__credits { font-size: 12.5px; font-weight: 700; font-variant-numeric: tabular-nums; }

.pass-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s-3); align-items: stretch; }
@media (max-width: 760px) { .pass-cards { grid-template-columns: minmax(0, 1fr); } }
/* 三張卡用同一組列：標題、總額、明細、徽章與贈品、裝扮、按鈕各自對齊 */
.pass-card { display: grid; grid-row: span 6; grid-template-rows: subgrid; grid-template-columns: minmax(0, 1fr); row-gap: var(--s-3); overflow: hidden; padding: 0 0 var(--s-4); }
.pass-card > :not(.pass-card__head) { margin-inline: var(--s-4); }
.pass-card--plus { box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--accent) 60%, transparent), var(--shadow-sm); }
.pass-card--mine { box-shadow: 0 0 0 1.5px var(--accent), var(--shadow-sm); }
.pass-card__head { position: relative; isolation: isolate; display: grid; align-content: end; gap: 2px; min-height: 104px; padding: var(--s-4); color: #fff; background: #17171c; }
.pass-card__head img { position: absolute; inset: -1px; z-index: -2; width: calc(100% + 2px); height: calc(100% + 2px); object-fit: cover; }
.pass-card__head::before { content: ""; position: absolute; inset: -1px; z-index: -1; background: linear-gradient(180deg, rgba(0, 0, 0, 0.05), rgba(0, 0, 0, 0.62)); }
.pass-card__head h3 { margin: 0; font-size: 15px; font-weight: 600; color: rgba(255, 255, 255, 0.9); }
.pass-card__price { margin: 0; font-size: 26px; font-weight: 800; line-height: 1.1; letter-spacing: -0.01em; }
.pass-card__flag { position: absolute; top: var(--s-3); right: var(--s-3); display: inline-flex; align-items: center; height: 24px; padding: 0 var(--s-3); border-radius: var(--r-pill); background: var(--accent-grad); color: var(--on-accent); font-size: 12px; font-weight: 700; }
.pass-card__value { display: grid; align-content: start; gap: 2px; }
.pass-card__value p { margin: 0; }
.pass-card__cap { font-size: 12.5px; color: var(--text-2); }
.pass-card__total { font-size: 24px; font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
.pass-card--plus .pass-card__total, .pass-card--basic .pass-card__total { color: var(--accent-text); }
.pass-card__vs { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px var(--s-2); margin-top: var(--s-1) !important; font-size: 12.5px; color: var(--text-2); }
.pass-card__vs b { display: inline-flex; align-items: center; height: 22px; padding: 0 var(--s-2); border-radius: var(--r-pill); background: var(--accent-tint); color: var(--accent-text); font-size: 12.5px; }
.pass-card__parts { display: grid; align-content: start; gap: var(--s-1); margin: 0; padding: var(--s-3) 0 0; border-top: 1px solid var(--line); font-size: 13px; }
.pass-card__parts div { display: flex; justify-content: space-between; gap: var(--s-3); }
.pass-card__parts dt { color: var(--text-2); }
.pass-card__parts dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
.pass-card__extra { display: grid; align-content: start; gap: var(--s-3); }
.pass-card__extra p { margin: 0; font-size: 13px; color: var(--text-2); }
.pass-card__medal { display: flex; align-items: center; gap: var(--s-2); --medal: 44px; }
.pass-card__medal > span:last-child { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; min-width: 0; }
.pass-card__medal b { padding: 0 7px; border-radius: var(--r-pill); background: color-mix(in srgb, var(--ink) 14%, transparent); color: var(--ink); font-size: 11.5px; line-height: 1.6; --ink: #1d7044; }
.pass-card__medal b[data-rarity="rare"] { --ink: #1d5bd6; }
.pass-card__medal b[data-rarity="epic"] { --ink: #6d28d9; }
:root[data-mode="dark"] .pass-card__medal b { --ink: #7fdba6; }
:root[data-mode="dark"] .pass-card__medal b[data-rarity="rare"] { --ink: #8ab8ff; }
:root[data-mode="dark"] .pass-card__medal b[data-rarity="epic"] { --ink: #cfa6ff; }
.pass-card__gift { display: grid; gap: 2px; padding: var(--s-3); border-radius: var(--r-md); background: var(--surface-2); }
.pass-card__extra .pass-card__colors { display: flex; flex-wrap: wrap; gap: 0 var(--s-4); font-size: 17px; font-weight: 800; line-height: 1.5; }
.pass-card__looks { display: grid; align-content: start; gap: var(--s-2); }
.pass-card__looks p { margin: 0; font-size: 13px; color: var(--text-2); }
.pass-card__looks ul { list-style: none; display: flex; gap: 6px; margin: 0; padding: 0; }
.pass-card__looks li { display: flex; align-items: center; justify-content: center; width: 40px; height: 40px; flex: none; border-radius: var(--r-sm); overflow: hidden; background: var(--surface-2); }
.pass-card__looks img { width: 100%; height: 100%; object-fit: cover; }
.pass-card__more { font-size: 12px; font-weight: 600; color: var(--text-2); }
.pass-card__foot { display: flex; align-items: end; margin-block: 0; }
.pass-card__foot .btn { width: 100%; }
.pass-card__foot > span { display: flex; align-items: center; justify-content: center; width: 100%; min-height: var(--h-md); border-radius: var(--r-pill); font-size: 13px; text-align: center; }
.pass-card__ok { font-weight: 600; color: var(--accent-text); background: var(--accent-tint); }
.pass-card__wait { color: var(--text-2); background: var(--surface-2); }

.pass-side { display: grid; gap: var(--s-2); padding: var(--s-4); }
.pass-side h2 { margin: 0; font-size: 15px; }
.pass-side p { margin: 0; }
.pass-side > .btn { justify-self: start; }
@media (pointer: coarse) { .pass-card .btn, .pass-side > .btn, .pass-me__upgrade .btn { height: var(--h-lg); } }
.pass-owned { list-style: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(118px, 1fr)); gap: var(--s-2); margin: 0; padding: 0; }
.pass-owned li { display: flex; align-items: center; gap: var(--s-2); min-width: 0; font-size: 12.5px; }
.pass-owned__motion { display: block; color: var(--accent-text); font-size: 11px; }
.pass-owned img { width: 32px; height: 32px; flex: none; border-radius: var(--r-sm); object-fit: cover; }
.pass-people { list-style: none; display: grid; gap: var(--s-2); margin: 0; padding: 0; font-size: 13px; }
/* 名字一列、時間靠右，拿到什麼固定在第二列：有沒有稱號牌，每列高度都一樣 */
.pass-people li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 2px var(--s-2); min-width: 0; }
.pass-people__who { display: inline-flex; align-items: center; gap: var(--s-2); min-width: 0; color: var(--text); text-decoration: none; }
.pass-people__what { grid-column: 1 / -1; grid-row: 2; color: var(--text-2); }
.pass-people time { grid-column: 2; grid-row: 1; }
</style>
