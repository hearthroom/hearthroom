<script setup lang="ts">
/**
 * 聖誕通行證頁（原型 #red-pass）：主視覺、等級與星星、今日任務、三排十級獎勵、三張通行證、我的聖誕裝扮、
 * 聖誕之星牆與最近解鎖。每一個數字（等級門檻、星星、每級積分與道具、價格與付款就到帳的積分、能不能買）
 * 都照 Harbor 回的表，這裡不留價格。一次掛載只讀一次（頁首到期時的同步若正在路上就共用），不輪詢。
 * 活動沒開（404）就回首頁；Harbor 讀不到時數字寫讀不到，擁有的裝扮照列；令牌被拒請他重新登入。
 */
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import AccountIcon from "@/components/AccountIcon.vue";
import CommunityAvatar from "@/components/CommunityAvatar.vue";
import CommunityName from "@/components/CommunityName.vue";
import { communityRequest } from "@/lib/community";
import { skinOf, type EffectiveAppearance } from "@/lib/community-appearance";
import { useAppearance } from "@/lib/appearance";
import { relativeTime, whole } from "@/lib/format";
import { pageTitle } from "@/lib/i18n";
import { loginPath } from "@/lib/login-return";
import { planDate, planPrice } from "@/lib/period-plan";
import {
  cosmeticName, loadPass, passCheckout, projectedTooLate, rowCredits, saleOpenAt, SALE_END, SALE_LAST_DAY, SALE_START,
  TASKS, TIERS, upgradeCredits, type PassView, type Product, type TaskState, type Tier,
} from "@/lib/pass";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { cosmetic } from "../../../shared/cosmetics";
import { XMAS_2026 } from "../../../shared/xmas-2026";

type Wall = { stars: { handle: string; name: string | null }[]; more?: boolean; recent: { handle: string; name: string | null; item: string; at: number }[] };

const { t, locale } = useI18n();
const route = useRoute();
const router = useRouter();
const session = useSession();
const { lp } = useLocalePath();
const { skin, xmasOpen } = useAppearance();

const view = ref<PassView | null>(null);
const wall = ref<Wall | null>(null);
/** 最近解鎖：同一人的靜態版與動態版同名，只列一次 */
const recent = computed(() => (wall.value?.recent ?? []).filter((r, i, all) => all.findIndex((o) => o.handle === r.handle && o.item.replace(/_a$/, "") === r.item.replace(/_a$/, "")) === i));
const failed = ref(false);
const now = Date.now();
const inWindow = saleOpenAt(now);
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
    const v = await loadPass(token, String(id));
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
});

const pass = computed(() => (view.value?.state === "ok" ? view.value.pass : null));
const owned = computed(() => (view.value?.state === "ok" || view.value?.state === "unavailable" ? view.value.owned : [])
  .filter((k) => cosmetic(k)?.series === "xmas2026"));

const day = (ms: number) => new Intl.DateTimeFormat(locale.value, { month: "numeric", day: "numeric", timeZone: "Asia/Taipei" }).format(ms);
const dates = computed(() => t("pass.dates", { start: day(SALE_START), end: day(SALE_LAST_DAY) }));
const daysLeft = Math.ceil((SALE_END - now) / 86_400_000);
const doubleDays = computed(() => {
  const d = XMAS_2026.doubleDays.map((s) => Date.parse(`${s}T12:00:00+08:00`));
  return t("pass.dates", { start: day(d[0]), end: day(d[d.length - 1]) });
});
/** 停止累積的時刻：台北時間（簡中寫北京时间、英文寫 UTC+8，字串裡帶著）；日文、韓文換成當地時間 */
const deadlineZone = computed(() => ({ ja: "Asia/Tokyo", ko: "Asia/Seoul" } as Record<string, string>)[locale.value] ?? "Asia/Taipei");
const clock = (ms: number) => new Intl.DateTimeFormat(locale.value, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: deadlineZone.value }).format(ms);
const deadline = computed(() => clock(SALE_END));
/** 開賣前寫幾點開賣；結束後不再列購買卡，停止累積那行換成活動已結束 */
const beforeSale = now < SALE_START;
const ended = now >= SALE_END;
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
/** 推算的滿級日；落在活動結束之後就改說照這個速度趕不上 */
const projected = computed(() => {
  const p = pass.value;
  if (!p?.projectedMaxOn) return "";
  return projectedTooLate(p) ? t("pass.projectedLate") : t("pass.projected", { date: planDate(p.projectedMaxOn, locale.value) });
});
/** 任務狀態：領了獎勵才算完成（星星跟著領取算）；沒完成就寫進度 */
function task(state: TaskState | undefined) {
  const done = !!state?.claimed;
  return { done, progress: state && !done && state.target ? `${whole(state.progress)} / ${whole(state.target)}` : "" };
}
const tasks = computed(() => TASKS.map((k) => ({ k, ...task(pass.value?.today?.[k]) })));

const rowOpen = (row: Tier) => row === "free" || (row === "basic" ? pass.value?.tier !== "free" : pass.value?.tier === "plus");
const levels = computed(() => Array.from({ length: Math.max(0, ...TIERS.map((r) => pass.value?.rows[r]?.length ?? 0)) }, (_, i) => i + 1));
const upgrade = computed(() => (pass.value ? upgradeCredits(pass.value) : 0));
const itemList = (keys: string[]) => new Intl.ListFormat(locale.value, { type: "conjunction" }).format(keys.map((k) => cosmeticName(t, k)));
/** 一排送的裝扮，靜態與動態分開列（動態版與靜態版同名） */
function looks(row: Tier) {
  const keys = pass.value?.rows[row]?.flatMap((r) => r.items) ?? [];
  const animated = keys.filter((k) => cosmetic(k)?.motion === "animated"), still = keys.filter((k) => !animated.includes(k));
  return [
    ...(still.length ? [t("pass.card.items", { items: itemList(still) })] : []),
    ...(animated.length ? [t("pass.card.itemsAnimated", { items: itemList(animated) })] : []),
  ];
}
const totals = computed(() => {
  const rows = pass.value?.rows;
  const basic = rowCredits(rows?.basic), plus = basic + rowCredits(rows?.plus);
  return { free: rowCredits(rows?.free), basic, plus };
});
/** 縮圖：主題用它的底圖，頭像、頭像框、橫幅用道具圖；名字與稱號牌只寫字 */
const thumb = (key: string) => (cosmetic(key)?.slot === "theme" ? `/skins/xmas/${skinOf(key)}/kv.webp` : cosmetic(key)?.asset || "");
/** 名字與稱號牌沒有圖：照衣櫃的做法，直接用那個效果畫出來 */
const lookOf = (key: string): EffectiveAppearance => ({ avatarUrl: null, decorationUrl: null, nameStyle: cosmetic(key)?.slot === "name" ? key : "none", frame: "none", ...(cosmetic(key)?.slot === "tag" ? { tag: key } : {}) });
</script>

<template>
  <div v-if="session.me" class="page pass-page">
    <header v-if="heroOn" class="pass-hero">
      <img v-if="!heroArtFailed" class="pass-hero__art" :src="`/skins/xmas/${skin ?? 'red'}/kv.webp`" alt="" decoding="async" @error="heroArtFailed = true" />
      <p class="eyebrow pass-hero__eyebrow"><span data-dates>{{ dates }}</span><template v-if="inWindow"> · {{ $t("pass.daysLeft", { n: daysLeft }, daysLeft) }}</template></p>
      <h1 class="display pass-hero__title">{{ $t("pass.title") }}</h1>
      <p class="pass-hero__lead">{{ $t("pass.lead") }}</p>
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
              <b>★ {{ $t("pass.stars", { n: whole(pass.stars) }, pass.stars) }}</b>
              <span v-if="toNext !== null">{{ $t("pass.next", { n: whole(toNext), level: pass.level + 1 }, toNext) }}<template v-if="projected && inWindow"> · <span data-projected>{{ projected }}</span></template></span>
              <span v-else>{{ $t("pass.maxed") }}</span>
            </div>
            <div class="meter" role="progressbar" aria-valuemin="0" :aria-valuemax="pass.nextThreshold ?? pass.stars" :aria-valuenow="pass.stars" :aria-label="$t('pass.starsLabel')"><i :style="{ '--v': meter }" /></div>
            <template v-if="inWindow">
              <h2 class="sr-only">{{ $t("pass.today") }}</h2>
              <ul class="pass-me__today" data-today>
                <li v-for="x in tasks" :key="x.k" :class="{ 'is-done': x.done }"><span class="pass-me__check" aria-hidden="true">{{ x.done ? "✓" : "" }}</span>{{ $t(`pass.task.${x.k}`) }}<span v-if="x.done" class="sr-only">{{ $t("pass.task.done") }}</span><small v-if="x.progress">{{ x.progress }}</small></li>
              </ul>
            </template>
            <p class="pass-me__how">
              <span>{{ $t("pass.how") }}</span>
              <span v-if="inWindow && pass.doubleToday" class="pass-me__double">{{ $t("pass.doubleToday") }}</span>
              <span v-else-if="inWindow">{{ $t("pass.doubleDays", { dates: doubleDays }) }}</span>
              <span>{{ $t("pass.yourTier", { tier: tierName(pass.tier) }) }}</span>
            </p>
            <p class="subtle pass-me__deadline" data-deadline>{{ ended ? $t("pass.ended") : $t("pass.deadline", { time: deadline }) }}</p>
          </div>
          <div v-if="offer('upgrade').buyable" class="pass-me__upgrade">
            <p>{{ pass.level > 0
              ? $t("pass.upgrade.text", { price: price('upgrade'), now: whole(offer('upgrade').credits), credits: whole(upgrade), levels: pass.level }, pass.level)
              : $t("pass.upgrade.textNone", { price: price('upgrade'), now: whole(offer('upgrade').credits) }) }}</p>
            <a class="btn btn--primary" data-buy="upgrade" :href="passCheckout('upgrade')" target="_blank" rel="noopener">{{ $t("pass.upgrade.button", { price: price('upgrade') }) }}</a>
          </div>
        </section>

        <template v-if="pass">
          <h2 class="pass-page__h2">{{ $t("pass.rewards") }}</h2>
          <p class="pass-page__sub">{{ $t("pass.rewards.sub") }}</p>
          <section class="panel pass-track">
            <div class="pass-grid" :style="{ '--cols': levels.length }">
              <div class="pass-grid__corner" />
              <div v-for="n in levels" :key="n" class="pass-grid__col" :class="{ 'is-now': n === pass.level }" data-col>
                <b>Lv{{ n }}</b>
                <template v-if="pass.thresholds?.[n - 1] != null"><span aria-hidden="true">★{{ whole(pass.thresholds[n - 1]) }}</span><span class="sr-only">{{ $t("pass.stars", { n: whole(pass.thresholds[n - 1]) }, pass.thresholds[n - 1]) }}</span></template>
              </div>
              <template v-for="r in TIERS" :key="r">
                <div class="pass-grid__rowh">{{ tierName(r) }}</div>
                <div v-for="(cell, i) in pass.rows[r]" :key="i" class="pass-cell" :data-row="r" :data-locked="rowOpen(r) ? undefined : ''"
                  :class="{ 'pass-cell--got': rowOpen(r) && cell.claimed, 'pass-cell--future': !cell.reachable, [`pass-cell--${r}`]: true }">
                  <span v-if="!rowOpen(r)" class="pass-cell__lock"><AccountIcon name="lock" /><span class="sr-only">{{ $t("pass.cell.locked") }}</span></span>
                  <span v-else-if="cell.claimed" class="pass-cell__got" aria-hidden="true">✓</span>
                  <span v-if="cell.claimed && rowOpen(r)" class="sr-only">{{ $t("pass.cell.claimed") }}</span>
                  <img v-for="k in cell.items.filter(thumb)" :key="k" class="pass-cell__art" :src="thumb(k)" alt="" loading="lazy" decoding="async" />
                  <small v-for="k in cell.items" :key="k" class="pass-cell__name">{{ cosmeticName(t, k) }}</small>
                  <span class="pass-cell__credits">{{ $t("pass.cell.credits", { n: whole(cell.credits) }) }}</span>
                </div>
              </template>
            </div>
          </section>

          <template v-if="!ended">
          <h2 class="pass-page__h2">{{ $t("pass.cards") }}</h2>
          <p class="pass-page__sub">{{ $t("pass.cards.sub") }}</p>
          <div class="pass-cards">
            <section class="panel pass-card">
              <p class="pass-card__price">{{ $t("pass.card.everyone") }}</p>
              <h3>{{ tierName("free") }}</h3>
              <ul>
                <li>{{ $t("pass.card.total", { credits: whole(totals.free), levels: pass.rows.free.length }, pass.rows.free.length) }}</li>
                <li v-for="line in looks('free')" :key="line">{{ line }}</li>
              </ul>
              <p class="pass-card__foot"><span class="pass-card__ok">{{ $t("pass.card.joined") }}</span></p>
            </section>
            <section class="panel pass-card" :class="{ 'pass-card--mine': pass.tier !== 'free' }">
              <p class="pass-card__price">{{ price("basic") }}</p>
              <h3>{{ tierName("basic") }}</h3>
              <ul>
                <li>{{ $t("pass.card.now", { now: whole(offer("basic").credits), levels: whole(totals.basic) }) }}</li>
                <li>{{ $t("pass.card.levels") }}</li>
                <li>{{ $t("pass.card.grand", { credits: whole(offer("basic").credits + totals.basic) }) }}</li>
                <li v-for="line in looks('basic')" :key="line">{{ line }}</li>
              </ul>
              <p class="pass-card__foot">
                <a v-if="offer('basic').buyable" class="btn btn--primary btn--sm" data-buy="basic" :href="passCheckout('basic')" target="_blank" rel="noopener">{{ $t("pass.card.buyBasic") }}</a>
                <span v-else :class="reason('basic') === 'owned' ? 'pass-card__ok' : 'subtle'" data-blocked="basic">{{ blockedText(reason("basic")) }}</span>
              </p>
            </section>
            <section class="panel pass-card" :class="{ 'pass-card--mine': pass.tier === 'plus' }">
              <p class="pass-card__price">{{ price("plus") }}</p>
              <h3>{{ tierName("plus") }}</h3>
              <ul>
                <li>{{ $t("pass.card.now", { now: whole(offer("plus").credits), levels: whole(totals.plus) }) }}</li>
                <li>{{ $t("pass.card.levels") }}</li>
                <li>{{ $t("pass.card.grand", { credits: whole(offer("plus").credits + totals.plus) }) }}</li>
                <li v-for="line in looks('plus')" :key="line">{{ line }}</li>
              </ul>
              <p class="pass-card__foot">
                <a v-if="offer('plus').buyable" class="btn btn--primary btn--sm" data-buy="plus" :href="passCheckout('plus')" target="_blank" rel="noopener">{{ $t("pass.card.buyPlus") }}</a>
                <a v-else-if="offer('plus').blockedReason === 'upgrade_instead' && offer('upgrade').buyable" class="btn btn--primary btn--sm" data-buy="upgrade" :href="passCheckout('upgrade')" target="_blank" rel="noopener">{{ $t("pass.upgrade.button", { price: price("upgrade") }) }}</a>
                <span v-else :class="plusReason() === 'owned' ? 'pass-card__ok' : 'subtle'" data-blocked="plus">{{ blockedText(plusReason()) }}</span>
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
.pass-me__xp b { font-size: 18px; font-variant-numeric: tabular-nums; }
.pass-me__xp span { font-size: 12.5px; color: var(--text-2); }
.pass-me__today { list-style: none; display: flex; flex-wrap: wrap; gap: var(--s-2); margin: var(--s-3) 0 0; padding: 0; }
.pass-me__today li { display: inline-flex; align-items: center; gap: var(--s-1); min-height: 30px; padding: 0 var(--s-3) 0 var(--s-1); border-radius: var(--r-pill); background: var(--surface-2); font-size: 13px; }
.pass-me__today li small { color: var(--text-3); font-variant-numeric: tabular-nums; }
.pass-me__check { display: flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--line-strong); font-size: 12px; }
.pass-me__today li.is-done .pass-me__check { background: var(--accent-grad); color: var(--on-accent); box-shadow: none; }
.pass-me__how { display: flex; flex-wrap: wrap; gap: var(--s-1) var(--s-4); margin: var(--s-3) 0 0; font-size: 12.5px; color: var(--text-2); }
.pass-me__double { color: var(--accent-text); font-weight: 700; }
.pass-me__deadline { margin: var(--s-2) 0 0; }
.pass-me__upgrade { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3) var(--s-4); padding: var(--s-4); border-radius: var(--r-md); background: var(--accent-tint); }
.pass-me__upgrade p { flex: 1 1 22rem; margin: 0; font-size: 13.5px; }
@media (max-width: 560px) { .pass-me { grid-template-columns: minmax(0, 1fr); } }

/* position：格子裡的 .sr-only 是絕對定位，包含塊要落在捲動框裡，不然會逃出來把手機整頁撐寬 */
.pass-track { position: relative; overflow-x: auto; padding: var(--s-4); }
.pass-grid { display: grid; grid-template-columns: 72px repeat(var(--cols), minmax(68px, 1fr)); gap: 6px; min-width: 760px; }
.pass-grid__col { display: grid; justify-items: center; font-size: 11.5px; font-weight: 500; color: var(--text-2); }
.pass-grid__col b { font-size: 12.5px; }
.pass-grid__col.is-now { color: var(--accent-text); }
/* 窄螢幕橫向捲動時，左欄的排名（免費、標準、高級）留在原地 */
.pass-grid__rowh, .pass-grid__corner { position: sticky; left: 0; z-index: 1; background: var(--surface); }
.pass-grid__rowh { display: flex; align-items: center; font-size: 12px; font-weight: 700; color: var(--text-2); }
.pass-cell { position: relative; display: grid; justify-items: center; align-content: center; gap: 4px; min-height: 92px; padding: var(--s-2) 4px; border-radius: var(--r-sm); background: var(--surface-2); text-align: center; }
.pass-cell--plus { background: color-mix(in srgb, var(--accent) 12%, var(--surface-2)); }
.pass-cell--got { box-shadow: inset 0 0 0 1.5px var(--accent); }
.pass-cell--future { opacity: 0.6; }
.pass-cell__lock, .pass-cell__got { position: absolute; top: 4px; right: 5px; display: flex; color: var(--text-3); font-size: 11px; }
.pass-cell__got { color: var(--accent-text); }
.pass-cell__lock :deep(svg) { width: 12px; height: 12px; }
.pass-cell__art { width: 38px; height: 38px; border-radius: var(--r-sm); object-fit: cover; }
.pass-cell__name { font-size: 10.5px; line-height: 1.2; color: var(--text-2); }
.pass-cell__credits { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }

.pass-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s-3); }
@media (max-width: 760px) { .pass-cards { grid-template-columns: minmax(0, 1fr); } }
.pass-card { display: grid; grid-template-rows: auto auto 1fr auto; gap: var(--s-2); padding: var(--s-4); }
.pass-card--mine { box-shadow: inset 0 0 0 1.5px var(--accent), var(--shadow-sm); }
.pass-card__price { margin: 0; font-size: 20px; font-weight: 700; }
.pass-card h3 { margin: 0; font-size: 16px; }
.pass-card ul { display: grid; gap: var(--s-2); margin: 0; padding-left: 1.1em; font-size: 13px; color: var(--text-2); }
.pass-card__foot { display: flex; justify-content: flex-end; margin: var(--s-2) 0 0; }
.pass-card__ok { font-size: 13px; font-weight: 600; color: var(--accent-text); }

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
