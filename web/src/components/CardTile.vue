<script setup lang="ts">
import { BOARD_PATH } from "@/lib/board-path";
import CommunityAvatar from "@/components/CommunityAvatar.vue";
import CommunityName from "@/components/CommunityName.vue";
import { computed, ref, watch, nextTick, onMounted, onBeforeUnmount } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import { compact, compactTile, hueFrom, relativeTime, relativeTimeShort } from "@/lib/format";
import { zoneLabel } from "@/lib/i18n";
import { titleLayout } from "@/lib/title-layout";
import { useLocalePath } from "@/lib/use-locale";
import { cardStill, cardThumb } from "@/lib/card-thumb";
import { displayName } from "@/lib/display-name";
import type { CommunityCard } from "@/lib/types";
import CoverReveal from "./CoverReveal.vue";
import { useCoverReveal } from "@/lib/cover-reveal";
import { useCoverTone } from "@/lib/cover-tone";
import RankBadge from "./RankBadge.vue";
import { fitCoverHonors } from "@/lib/cover-honor-fit";
import { coverHonors, HONOR_COLORS } from "@/lib/honors";
import { ratingName } from "@/lib/rating";
import { useCardQualityCapability } from "@/lib/card-quality-capability";
import { cardPreview, openCardPreview } from "@/lib/card-preview";
import { useSession } from "@/lib/session";
import { adultTagsVisible } from "@/lib/adult-consent";
import { visibleCardTags } from "../../../shared/tag-catalog";
import { gameTagIndex, gameTagName } from "../../../shared/game-tags";
import { gamesOpen } from "@/lib/features";
import { useGameTags } from "@/lib/game-tags";
import { fitTagRow } from "@/lib/tag-row-fit";
import GameMark from "./GameMark.vue";

const props = defineProps<{
  card: CommunityCard;
  rank?: number;
  showZone?: boolean;
  selectOnly?: boolean;
  discovery?: boolean;
  /** 首屏那幾張不要懶載入：它們就是最大內容繪製 */
  eager?: boolean;
  /** 遊戲榜裡的磚：標籤列換成遊戲類型（不畫「遊戲」標記，整頁都是遊戲） */
  gameZone?: boolean;
}>();

const emit = defineEmits<{ revealed: [] }>();

// 沒封面的卡用角色名決定色相：同一張卡永遠同一個顏色，一排佔位卡也彼此可辨。
const { lp, locale } = useLocalePath();
const { t } = useI18n();
const hue = computed(() => hueFrom(props.card.name));
// 標題照介面字形顯示；佔位色照原標題算，同一張卡換語言也是同一個顏色。
const name = computed(() => displayName(props.card.name, locale.value));
const initial = computed(() => [...name.value][0] ?? "?");
const title = computed(() => titleLayout(name.value));
const href = computed(() => lp(`/cards/${props.card.num ?? props.card.id}`));
/*
 * 先用縮到卡片大小的圖（動圖照樣會動，見 card-thumb）；動圖太大轉不了就用縮好的第一格（不動）；
 * 那也拿不到才用原圖；原圖也掛了（上游換圖、刪圖）就當沒圖：退回單字佔位，不留一個破圖
 */
const alternate = computed(() => props.discovery && (!!props.card.coverAlternateUrl || props.card.coverAlternatePending === true));
const alternateFailed = ref(false);
watch(() => props.card.coverAlternateUrl, () => { alternateFailed.value = false; }, { flush: 'sync' });
const { concealed, reveal } = useCoverReveal(
  () => (alternate.value ? 'alternate:' : '') + String(props.card.num ?? props.card.id),
  () => alternate.value ? `${props.card.coverAlternateUrl ?? ''}|${props.card.avatarUrl ?? ''}` : props.card.avatarUrl ?? "",
  () => alternate.value || props.card.coverSensitive === true,
);
const showAlternate = computed(() => alternate.value && concealed.value && !!props.card.coverAlternateUrl && !alternateFailed.value);
const blurCover = computed(() => concealed.value && !showAlternate.value);
const cardElement = ref<HTMLElement>();
const announced = ref(false);
async function revealCover() {
  reveal();
  announced.value = true;
  await nextTick();
  if (props.selectOnly) emit("revealed");
  else cardElement.value?.querySelector<HTMLElement>(".card__link")?.focus({ preventScroll: true });
}
const art = ref<"thumb" | "still" | "original" | "broken">("thumb");
watch([() => props.card.avatarUrl, concealed, showAlternate], () => { art.value = "thumb"; announced.value = false; }, { flush: "sync" });
const hasArt = computed(() => showAlternate.value || (!!props.card.avatarUrl && art.value !== "broken"));
const artSrc = computed(() => {
  if (showAlternate.value) return props.card.coverAlternateUrl!;
  const url = props.card.avatarUrl ?? "";
  if (blurCover.value) return cardStill(url);
  return art.value === "thumb" ? cardThumb(url) : art.value === "still" ? cardStill(url) : url;
});
// 遮著的時候取樣封面中央亮度，決定提示框用哪一種玻璃（只在載入後、瀏覽器空閒時算一次）
const { tone: coverTone, sample: sampleTone } = useCoverTone(() => (concealed.value ? artSrc.value : ""));
function onArtLoad(event: Event) {
  if (concealed.value) sampleTone(event);
}
function onArtError() {
  const url = props.card.avatarUrl;
  if (showAlternate.value) alternateFailed.value = true;
  else if (blurCover.value) art.value = "broken";
  else if (art.value === "thumb" && artSrc.value !== url) art.value = "still";
  else if (art.value === "still" && artSrc.value !== url) art.value = "original";
  else art.value = "broken";
}

/** 卡片上只放兩個標籤，多的用 +N 帶過——標籤是給人掃的，不是給人讀的。 */
const TAGS_SHOWN = 2;
const session = useSession();
/** 沒開成人內容的人看不到成人類型的標籤（shared/tag-catalog ADULT_TAG_KEYS），+N 也不算它們 */
const shownTags = computed(() => visibleCardTags(props.card.tags, adultTagsVisible(session)));
/**
 * 遊戲專區（任務 2026-12-14-game-zone-frontend）：遊戲卡在榜單、作者頁、搜尋等處的標籤列第一格是「遊戲」標記，
 * 標記算兩格之一；遊戲榜裡的磚改列遊戲類型（伺服器排好的前幾個），不畫標記。
 */
const gameMark = computed(() => !props.gameZone && props.card.isGame === true && gamesOpen.value);
const gameTagCatalog = props.gameZone ? useGameTags() : null;
const labels = computed<{ key: string; text: string; to: { path: string; query: Record<string, string> } }[]>(() => {
  if (!props.gameZone) return shownTags.value.map((tag) => ({ key: tag, text: tag, to: { path: lp(BOARD_PATH), query: { tag } } }));
  const catalog = gameTagCatalog?.value;
  if (!catalog) return [];
  const index = gameTagIndex(catalog);
  return (props.card.gameTags ?? []).flatMap((id) => {
    const tag = index.get(id);
    return tag ? [{ key: String(id), text: gameTagName(tag, locale.value), to: { path: lp("/games"), query: { gtag: String(id) } } }] : [];
  });
});
const candidates = computed(() => labels.value.slice(0, TAGS_SHOWN - (gameMark.value ? 1 : 0)));
const restTags = computed(() => labels.value.length - candidates.value.length);
/* 放不下的整顆收進 +N（lib/tag-row-fit）：量的是隱藏鏡像列裡每顆的自然寬 */
const tagRow = ref<HTMLElement | null>(null);
const tagMirror = ref<HTMLElement | null>(null);
const tagFit = ref({ shown: 99, hidden: -1, shrinkFirst: false });
/** 只有遊戲卡與遊戲榜才量寬度整顆收進 +N；其他卡的標籤列照舊（兩顆＋N，過長靠省略號） */
const fitting = computed(() => gameMark.value || !!props.gameZone);
const tags = computed(() => candidates.value.slice(0, fitting.value ? tagFit.value.shown : TAGS_SHOWN));
const moreTags = computed(() => fitting.value && tagFit.value.hidden >= 0 ? tagFit.value.hidden : restTags.value);
function fitTags() {
  if (!fitting.value) return;
  const row = tagRow.value, mirror = tagMirror.value;
  if (!row || !mirror) return;
  const items = [...mirror.querySelectorAll<HTMLElement>("[data-fit]")];
  const widths = items.map((el) => el.getBoundingClientRect().width);
  const plus = mirror.querySelector<HTMLElement>("[data-fit-more]");
  const gap = parseFloat(getComputedStyle(row).columnGap) || 4;
  const pinned = gameMark.value ? 1 : 0;
  const markWidth = pinned ? widths[0] : 0;
  const fitted = fitTagRow(widths.slice(pinned), row.getBoundingClientRect().width - (pinned ? markWidth + gap : 0), gap, restTags.value,
    () => plus?.getBoundingClientRect().width ?? 24, pinned === 1);
  tagFit.value = fitted;
}
let tagObserver: ResizeObserver | undefined;
/* 只有要量寬度的磚才開 ResizeObserver：一般榜單一頁幾十張磚，不為用不到的列各開一個 */
function observeRow(el: HTMLElement | null) {
  if (!el || typeof ResizeObserver === "undefined") return;
  tagObserver ??= new ResizeObserver(fitTags);
  tagObserver.observe(el);
}
onMounted(() => {
  if (!fitting.value) return;
  observeRow(tagRow.value);
  void document.fonts?.ready.then(fitTags);
  fitTags();
});
onBeforeUnmount(() => tagObserver?.disconnect());
watch(tagRow, (el, before) => { if (before) tagObserver?.unobserve(before); observeRow(el); });
watch([candidates, locale], async () => { tagFit.value = { shown: 99, hidden: -1, shrinkFirst: false }; await nextTick(); fitTags(); });

/**
 * 關注動態的卡（API 帶 feedEvent）：左上標「新卡／更新」，右下時間換成事件時間；
 * 更新項的簡介位置放那次的更新日誌（同樣兩行，卡片高度不變）。其他清單沒有這欄，照舊。
 */
const event = computed(() => props.card.feedEvent);
const shownAt = computed(() => event.value?.at ?? props.card.updatedAt);
const timeLabel = computed(() => shownAt.value === undefined ? "" : event.value?.kind === "new"
  ? t("library.feedPublishedAgo", { time: relativeTime(shownAt.value) })
  : t("card.updatedAgo", { time: relativeTime(shownAt.value) }));
const note = computed(() => event.value?.kind === "update" ? event.value.note ?? "" : "");

/** 榜單榮譽：伺服器已挑好每期別最高一枚，這裡再整理一次，舊快取或多給的資料也不會讓封面多出第四枚 */
const honors = computed(() => coverHonors(props.card.honors ?? []));
const marks = ref<HTMLElement | null>(null);
const measure = ref<HTMLElement | null>(null);
const fit = ref({ shown: 3, firstWidth: 1000, lastWidth: 1000 });
const hiddenHonors = computed(() => honors.value.length - fit.value.shown);
function fitMarks() {
  const row = marks.value, mirror = measure.value;
  if (!row || !mirror) return;
  if (getComputedStyle(mirror).display === 'none') { fit.value = { shown: 3, firstWidth: 1000, lastWidth: 1000 }; return; }
  const widths = [...mirror.querySelectorAll<HTMLElement>('.card__honor-mark')].map(el => el.getBoundingClientRect().width);
  const prefixWidth = [...row.querySelectorAll<HTMLElement>('.card__pin, .card__rank, .card__kind')]
    .reduce((sum, el) => sum + el.getBoundingClientRect().width + parseFloat(getComputedStyle(el).marginRight || '0'), 0);
  const plus = mirror.querySelector<HTMLElement>('.card__honor-more')!.getBoundingClientRect().width;
  // clientWidth rounds fractional cover space up (128.5 → 129), pushing +1 onto a third row.
  fit.value = fitCoverHonors(widths, row.getBoundingClientRect().width, parseFloat(getComputedStyle(row).gap) || 0, prefixWidth, plus, !!props.card.pinned);
}
let marksObserver: ResizeObserver | undefined;
onMounted(() => {
  if (typeof ResizeObserver !== "undefined") marksObserver = new ResizeObserver(fitMarks);
  if (marks.value) marksObserver?.observe(marks.value);
  if (measure.value) marksObserver?.observe(measure.value);
  window.addEventListener('resize', fitMarks);
  void document.fonts?.ready.then(fitMarks);
  fitMarks();
});
onBeforeUnmount(() => { marksObserver?.disconnect(); window.removeEventListener('resize', fitMarks); });
watch(marks, (el, before) => { if (before) marksObserver?.unobserve(before); if (el) marksObserver?.observe(el); });
watch([honors, locale, () => props.rank, () => props.card.rating, () => props.card.pinned], async () => { await nextTick(); fitMarks(); });

/*
 * 卡片品質信號（任務 2026-11-28-card-quality-signals）：伺服器打開旗標後，封面右下角多一顆預覽鈕，時間改短寫。
 * 磚上不列篇幅或續玩率（owner 2026-11-29 撤掉那一行），數據只在預覽與卡片頁。旗標沒開時整張磚照舊。
 */
const quality = useCardQualityCapability();
/** 沒有任何數字的卡（快照還沒算到）不放預覽鈕：打開也是空的 */
const canPreview = computed(() => quality.value && !props.selectOnly && !!props.card.qualitySignal);
const previewOpen = computed(() => cardPreview.value?.card.id === props.card.id);
function openPreview(event: MouseEvent) {
  // 封面遮著就照遮著傳：磚上的圖載不到時也一樣，預覽頭部的縮圖不能比磚更露
  openCardPreview({ card: props.card, opener: event.currentTarget as HTMLElement, concealed: concealed.value });
}

/** 封面上的限制級縮成「R」方塊：文字藥丸約 52 寬，最窄的封面（135）放不下它和左上那一列 */
const adultLabel = computed(() => ratingName("R", String(locale.value)));
</script>

<template>
  <!--
    整張卡都可以點，但標籤與作者各自是連結——所以外層不是 <a>（連結不能套連結）。
    名字的連結用 ::after 撐滿整張卡，標籤與作者疊在它上面。
  -->
  <!-- 進場用 settle 不用 rise：卡片就是首屏最大的內容，要一出現就看得見（見 base.css） -->
  <article ref="cardElement" class="card settle" :class="{ 'card--previewing': previewOpen }">
    <div class="card__art" :class="{ 'card__art--concealed': blurCover && hasArt, 'card__art--alternate': showAlternate }">
      <img
        v-if="hasArt"
        :key="artSrc"
        :src="artSrc"
        alt=""
        :loading="eager ? 'eager' : 'lazy'"
        :fetchpriority="eager ? 'high' : undefined"
        @load="onArtLoad"
        @error="onArtError"
      />
      <div
        v-else
        class="card__void"
        :style="{ background: `linear-gradient(160deg, hsl(${hue} 45% 78%), hsl(${(hue + 40) % 360} 40% 62%))` }"
      >
        <span>{{ initial }}</span>
      </div>
      <CoverReveal v-if="concealed && hasArt" :tone="coverTone" :alternate="showAlternate" @reveal="revealCover" />
      <!-- 名次是個小徽章，前三名用慣例的金銀銅；不搶立繪的戲 -->
      <!-- 分級與精選都標在立繪角上：不跟名字搶那兩行的寬度 -->
      <span v-if="card.rating === 'R'" class="card__flag" role="img" :aria-label="adultLabel" :title="adultLabel">R</span>
      <!-- 底下一列：精選標在左、時間在右，放同一個 flex 列裡。英日韓的精選標很長，各自絕對定位時會蓋掉時間；時間不縮，精選標截斷。
           品質信號上線後（card__corner--quality）：由左到右是時間、精選、預覽鈕；精選放不下整個標就不顯示，不截成「精…」 -->
      <div v-if="card.featured || shownAt || canPreview" class="card__corner" :class="{ 'card__corner--quality': quality }">
      <span v-if="card.featured" class="card__feat-slot"><span class="card__featured" :title="$t('card.featuredHint')">{{ $t("card.featuredShort") }}</span></span>
      <!-- 幾天前更新：目前上線那一版過審的時刻（跟「更新」榜同一個口徑）。標在立繪右下角（像影片縮圖的時長）：
         底下那一行在手機上只有 140px，作者、時間、對話數三樣放不下。畫面只放時鐘與相對時間，整句給提示與讀屏 -->
      <span v-if="shownAt" class="card__updated" :title="timeLabel">
        <span class="sr-only">{{ timeLabel }}</span>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.3" />
          <path d="M8 4.8V8l2.2 1.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <time :datetime="new Date(shownAt).toISOString()" aria-hidden="true"><span class="card__time-full">{{ relativeTime(shownAt) }}</span><span v-if="quality" class="card__time-short">{{ relativeTimeShort(shownAt) }}</span></time>
      </span>
      <!-- 預覽鈕：半透明深色玻璃配白色面板輪廓（不用眼睛，眼睛是「顯示敏感封面」）；點擊區用偽元素擴到 44 -->
      <button v-if="canPreview" type="button" class="card__preview" :aria-label="t('quality.preview', { name })" aria-haspopup="dialog" :aria-expanded="previewOpen" data-board-control="card_preview" @click.stop.prevent="openPreview">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.6" /><path d="M2.2 9.2h11.6" /></svg>
      </button>
      </div>
      <!--
        左上先放目前名次或關注動態的事件類別，再按日、週、月排列榜單榮譽。
        手機用單列圖示，寬版封面的級距標籤可另起一列。
      -->
      <div v-if="card.pinned || rank || (event && !rank) || honors.length" ref="marks" class="card__marks">
        <!-- 作者置頂：固定暗色小標，和精選、事件類別同一家族，不跟主題換色 -->
        <span v-if="card.pinned" class="card__pin">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 3 6 6-3 1-4 4v4l-2 2-3-5-5-3 2-2h4l4-4 1-3Z" /><path d="m8 16-5 5" /></svg>
          <span class="card__pin-text">{{ $t("pins.mark") }}</span>
        </span>
        <!-- 關注動態不排名，放事件類別。強調色只給新卡：更新比較常出現，是預設態 -->
        <span v-if="event && !rank" class="card__kind" :class="event.kind === 'new' && 'card__kind--new'">{{ $t(event.kind === "new" ? "library.feedKindNew" : "library.feedKindUpdate") }}</span>
        <span v-if="rank" class="medal card__rank" :class="!gameZone && rank <= 3 && `medal--${rank}`" role="img" :aria-label="$t('board.rank', { n: rank })">{{ rank }}</span>
        <span v-for="(honor, index) in honors" :key="honor.window" class="card__honor-mark" :class="{ 'card__honor-mark--first': honor.band === 1, 'card__honor-mark--hidden': index >= fit.shown }" :style="{ '--honor-color': HONOR_COLORS[honor.window], maxWidth: `${index === 0 ? fit.firstWidth : fit.lastWidth}px` }">
          <RankBadge :honor="honor" class="card__honor" />
          <span class="card__honor-tier" aria-hidden="true">{{ t('honor.badgeLabel', { window: t(`honor.window.${honor.window}`), band: t(`honor.band.${honor.band}`) }) }}</span>
        </span>
        <span v-if="hiddenHonors > 0" class="card__honor-more" :aria-label="t('honor.more', { n: hiddenHonors }, hiddenHonors)">+{{ hiddenHonors }}</span>
      </div>
      <div ref="measure" class="card__honor-measure" aria-hidden="true">
        <span v-for="honor in honors" :key="honor.window" class="card__honor-mark" :class="{ 'card__honor-mark--first': honor.band === 1 }">
          <RankBadge :honor="honor" class="card__honor" />
          <span class="card__honor-tier">{{ t('honor.badgeLabel', { window: t(`honor.window.${honor.window}`), band: t(`honor.band.${honor.band}`) }) }}</span>
        </span>
        <span class="card__honor-more">+1</span>
      </div>
    </div>

    <span class="sr-only" role="status">{{ announced ? $t("coverSensitive.revealed") : "" }}</span>
    <div class="card__body" :class="{ 'card__body--menu': $slots.menu }" :inert="selectOnly || undefined">
      <h2 class="card__name" :class="{ 'card__name--designed': title.designed }" :style="title.designed ? { '--title-em': title.widestEm } : undefined">
        <RouterLink :to="href" class="card__link">{{ title.text }}</RouterLink>
      </h2>
      <!-- 作者自己的主頁在卡名右側放「⋯」；排在卡名之後，Tab 順序是卡名、⋯、標籤 -->
      <div v-if="$slots.menu" class="card__menu-slot"><slot name="menu" /></div>
      <p v-if="note" class="card__hook card__hook--note"><b>{{ $t("cardUpdate.card.updateNote") }}</b>{{ displayName(note, locale) }}</p>
      <p v-else class="card__hook">{{ displayName(card.summary, locale) || $t("card.noSummary") }}</p>

      <ul v-if="!fitting && tags.length" class="card__tags">
        <li v-for="tag in tags" :key="tag.key">
          <RouterLink :to="tag.to" class="tag">{{ tag.text }}</RouterLink>
        </li>
        <li v-if="moreTags" class="tag tag--more">+{{ moreTags }}</li>
      </ul>
      <div v-else-if="fitting && (gameMark || candidates.length)" class="card__tagbox">
        <ul ref="tagRow" class="card__tags card__tags--fit">
          <li v-if="gameMark" class="card__tag-pin"><GameMark /></li>
          <li v-for="(tag, i) in tags" :key="tag.key" :class="{ 'card__tag-shrink': i === 0 && tagFit.shrinkFirst }">
            <RouterLink :to="tag.to" class="tag" :class="{ 'tag--whole': gameZone }">{{ tag.text }}</RouterLink>
          </li>
          <li v-if="moreTags > 0" class="tag tag--more">+{{ moreTags }}</li>
        </ul>
        <!-- 量自然寬度用的鏡像列：看不見、不佔位、讀屏不讀 -->
        <ul ref="tagMirror" class="card__tags card__tags--mirror" aria-hidden="true" inert>
          <li v-if="gameMark" data-fit><GameMark /></li>
          <li v-for="tag in candidates" :key="tag.key" data-fit><span class="tag" :class="{ 'tag--whole': gameZone }">{{ tag.text }}</span></li>
          <li data-fit-more class="tag tag--more">+{{ Math.max(1, labels.length) }}</li>
        </ul>
      </div>

      <div class="card__meta">
        <span v-if="showZone" class="card__by">{{ zoneLabel(card.zone) }}</span>
        <RouterLink v-else-if="card.author.handle" :to="lp(`/authors/${card.author.handle}`)" class="card__by card__by--link">
          <CommunityAvatar :handle="card.author.handle ?? undefined" :src="card.author.avatar" :name="card.author.name" class="card__face" />
          <CommunityName :handle="card.author.handle ?? undefined" :name="card.author.name" :official="card.author.official" class="card__author" />
        </RouterLink>
        <span v-else class="card__by">
          <CommunityAvatar :handle="card.author.handle ?? undefined" :src="card.author.avatar" :name="card.author.name" class="card__face" />
          <CommunityName :handle="card.author.handle ?? undefined" :name="card.author.name" :official="card.author.official" class="card__author" />
        </span>
        <span v-if="(card.heat ?? 0) > 0" class="card__num" :title="$t('card.heatCount', { n: compact(card.heat!) })">
          <span class="sr-only">{{ $t("card.heatCount", { n: compact(card.heat!) }) }}</span>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 14.5c2.6 0 4.5-1.8 4.5-4.3 0-2.2-1.4-3.6-2.6-5-.3 1-.9 1.7-1.6 2C8.4 5 7.6 3.1 6.2 1.8c-.1 2.2-1.3 3.4-2.4 4.8-.8 1-1.3 2.2-1.3 3.6 0 2.5 2.1 4.3 5.5 4.3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
          </svg>
          <span aria-hidden="true">{{ compactTile(card.heat!) }}</span>
        </span>
      </div>
    </div>
  </article>
</template>

<style scoped>
/* min-width: 0 不能省：grid item 預設 min-width: auto，名字一長就把整欄撐開 */
.card {
  position: relative;
  display: flex; flex-direction: column; min-width: 0;
  background: var(--surface);
  border-radius: var(--r-md);
  /* 髮絲線用 box-shadow 而不是 border：不佔版面、圓角處也不會出現 1px 的斷差 */
  box-shadow: 0 0 0 1px var(--line), var(--shadow-sm);
  overflow: hidden;
}
/*
 * hover 只放大封面、名字變色，卡片本身不動：陰影淡入淡出會連同動圖封面整張重畫，GPU 吃緊的電腦會整條閃白；
 * 上抬則讓游標停在下緣時來回觸發（見 card-hover-no-repaint.test）
 */

.card__art { position: relative; aspect-ratio: 3 / 4; background: var(--surface-2); overflow: hidden; container-type: inline-size; --mark-h: 26px; --mark-in: 6px; }
.card__art img { width: 100%; height: 100%; object-fit: cover; transition: transform var(--dur-slow) var(--ease); }
.card:hover .card__art:not(.card__art--concealed) img, .card:active .card__art:not(.card__art--concealed) img { transform: scale(1.04); }
/* 圖片內緣一道極淡的線：淺色立繪的邊緣才不會跟白卡糊在一起 */
.card__art--concealed { z-index: 1; }
.card__art--alternate { z-index: 1; }
.card__art--alternate .card__corner { translate: 0 -24px; }
.card .card__art--concealed img { filter: blur(3.5cqw) saturate(1.2); transform: scale(1.06); }
.card__art::after { content: ""; position: absolute; inset: 0; box-shadow: inset 0 0 0 1px rgba(16, 16, 24, 0.05); pointer-events: none; }
.card__void { display: grid; place-items: center; width: 100%; height: 100%; }
.card__void span { font-size: 40px; font-weight: 600; color: rgba(255, 255, 255, 0.9); }

/*
 * 左上一列與右上 R 方塊：同高（--mark-h）、同一個頂邊距（--mark-in），中心在同一條線上。
 * 封面 ≤150 寬（320 手機的兩欄約 135）整列降到 24px，「目前名次＋三枚＋R」才排得進一列（美術總監 2026-11-03 確認）。
 */
@container (max-width: 150px) { .card__marks, .card__flag { --mark-h: 24px; --mark-in: 5px; } .card__marks { gap: 1px; } .card__rank { margin-right: 1px; } }
.card__marks {
  position: absolute; top: var(--mark-in); left: var(--mark-in); z-index: 2; pointer-events: none;
  display: flex; align-items: center; gap: 1.5px; height: var(--mark-h); max-width: calc(100% - var(--mark-in) * 2);
}
/* 目前名次在封面上是和徽章同高的圓（兩位數以上撐成膠囊），和第一枚徽章之間多留一點，兩者長相不同 */
.card__rank { flex: none; box-sizing: border-box; min-width: var(--mark-h); height: var(--mark-h); padding: 0 4px; margin-right: 2.5px; font-size: 11px; }
.card__pin {
  display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 4px; box-sizing: border-box;
  height: var(--mark-h); padding: 0 9px 0 7px; margin-right: 2.5px; border-radius: var(--r-pill);
  background: rgba(16, 16, 19, 0.62); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.22);
  color: #fff; font-size: 11px; font-weight: 700; line-height: 1; white-space: nowrap;
}
.card__pin svg { width: 12px; height: 12px; flex: none; }
/* 有榜單徽章的窄封面放不下字，只留圖釘（字仍給讀屏）；沒有徽章的卡永遠帶字 */
@container (max-width: 190px) {
  .card__marks:has(.card__honor-mark) .card__pin { width: var(--mark-h); padding: 0; }
  .card__marks:has(.card__honor-mark) .card__pin-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
}
/* 榜單徽章是固定彩色圖示（不隨主題），輕陰影讓它在任何封面圖上都看得見 */
.card__honor { --rank-badge-h: var(--mark-h); filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.4)); }
.card__honor-mark { display: flex; align-items: center; flex: none; }
.card__honor-tier, .card__honor-more, .card__honor-measure { display: none; }

@media (min-width: 761px) {
  @container (min-width: 151px) {
    .card__marks:has(.card__honor-mark) {
      right: var(--mark-in); height: auto; flex-wrap: wrap; gap: var(--s-1);
    }
    .card__flag ~ .card__marks:has(.card__honor-mark) {
      right: calc(2 * var(--mark-in) + var(--mark-h));
    }
    /* 寬版封面的徽章是帶字膠囊、會換行：置頂也帶字，排第一個 */
    .card__marks:has(.card__honor-mark) .card__pin { width: auto; padding: 0 9px 0 7px; }
    .card__marks:has(.card__honor-mark) .card__pin-text { position: static; width: auto; height: auto; clip-path: none; }
    .card__honor-mark, .card__honor-more {
      box-sizing: border-box; min-width: 0; max-width: 100%; height: var(--mark-h); gap: var(--s-1); padding-inline: var(--s-1) var(--s-2);
      border-radius: var(--r-pill); background: var(--surface-2); color: var(--text);
      box-shadow: var(--shadow-sm);
    }
    .card__honor-mark .card__honor {
      --rank-badge-h: 18px; --rank-badge-words: none; filter: none;
    }
    .card__honor-tier { display: block; font-size: 12px; font-weight: 700; line-height: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
    .card__honor-mark--first { border: 1.5px solid var(--honor-color); padding-inline: calc(var(--s-1) - 1.5px) calc(var(--s-2) - 1.5px); font-weight: 800; }
    .card__honor-mark--first .card__honor-tier { font-weight: 800; }
    .card__honor-mark--hidden { display: none; }
    .card__honor-more { display: flex; align-items: center; padding-inline: var(--s-2); font-size: 12px; font-weight: 700; }
    .card__honor-measure { position: absolute; display: flex; gap: var(--s-1); visibility: hidden; pointer-events: none; width: max-content; }
    .card__honor-measure .card__honor-mark { max-width: none; }
  }
}

/* 「⋯」在卡名右側、整張卡的連結之上；選單往上開到封面，要蓋得過遮住的敏感封面 */
.card__body--menu { position: relative; }
.card__body--menu:has([role="menu"]) { z-index: 3; }
.card__body--menu .card__name { padding-right: 28px; }
.card__menu-slot { position: absolute; top: 5px; right: 6px; z-index: 2; }
@media (pointer: coarse) { .card__body--menu .card__name { padding-right: 36px; } .card__menu-slot { top: -2px; right: 0; } }
.card--previewing { box-shadow: 0 0 0 2px var(--accent), var(--shadow-sm); }
.card__body { display: grid; gap: 5px; padding: 10px 12px 11px; container-type: inline-size; }
.card__corner {
  position: absolute; left: 8px; right: 8px; bottom: 8px; z-index: 2; pointer-events: none;
  display: flex; align-items: center; gap: 4px;
}
.card__feat-slot { display: flex; min-width: 0; }
/*
 * 品質信號版的底列：時間 → 精選 → 預覽鈕（靠右）。精選放在一格會換行的槽裡，前面墊一個零寬的項目：
 * 整個標放得下就留在第一行，放不下就掉到第二行被裁掉（不截成「精…」，PM 2026-11-28 裁定）。
 */
.card__corner--quality .card__updated { order: 0; margin-left: 0; }
/* 最窄的封面（約 135 寬）放不下「2025年10月4日」加預覽鈕：改寫短格式，一年以上只到年份（PM 2026-11-28），不省略字 */
.card__time-short { display: none; }
@container (max-width: 150px) {
  .card__corner--quality .card__time-full { display: none; }
  .card__corner--quality .card__time-short { display: inline; }
}
.card__corner--quality .card__feat-slot { order: 1; flex: 1 1 0; flex-wrap: wrap; align-items: center; height: 20px; overflow: hidden; }
.card__corner--quality .card__feat-slot::before { content: ""; width: 0; height: 20px; }
.card__corner--quality .card__featured { flex: none; overflow: visible; text-overflow: clip; }
.card__preview {
  order: 2; position: relative; flex: none; margin-left: auto; pointer-events: auto;
  display: flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 0;
  border-radius: var(--r-pill); background: rgba(16, 16, 19, 0.62); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.22);
  color: #fff; cursor: pointer;
}
.card__preview::before { content: ""; position: absolute; inset: -6px; border-radius: var(--r-pill); }
.card__preview svg { width: 16px; height: 16px; }
.card__preview:hover { background: rgba(16, 16, 19, 0.78); }
/* block 而不是 inline-flex：文字直接當 flex 項目時省略號不會出現 */
.card__featured {
  display: block; min-width: 0; height: 20px; line-height: 20px; padding: 0 5px;
  /* 深一階強調色：--accent 配白字只有 3.49:1，11px 粗體壓不住；--accent-deep 配 --on-accent 七套主題深淺色都過 4.5:1 */
  border-radius: 4px; background: var(--accent-deep); color: var(--on-accent);
  font-size: 11px; font-weight: 700; letter-spacing: 0.02em;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 關注動態的事件類別：跟精選標同一家族。封面上的疊色不跟主題走，兩個底色是封面上的例外 */
.card__kind {
  flex: 0 1 auto; min-width: 0; margin-right: 2.5px;
  display: inline-flex; align-items: center; height: 20px; padding: 0 7px;
  border-radius: 4px; background: rgba(16, 16, 19, 0.62); color: #fff;
  font-size: 11px; font-weight: 700; letter-spacing: 0.02em; line-height: 1;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.card__kind--new { background: var(--accent-deep); color: var(--on-accent); }
/* 限制級：R 圓角方塊，底色取官方標識的紅（和 RatingMark 的 chip 同色） */
.card__flag {
  position: absolute; top: var(--mark-in); right: var(--mark-in); z-index: 2; pointer-events: none;
  display: flex; align-items: center; justify-content: center; width: var(--mark-h); height: var(--mark-h);
  border-radius: var(--r-sm); background: #e5141e; color: #fff; font-size: 13px; font-weight: 800; line-height: 1;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
}

/* 名字最多兩行：窄欄位一行只放得下幾個字，長名字至少要看得出是哪張卡。
   pre-line：作者自己換的行要留著。break-word 而不是 anywhere：先在空格換行，一段比欄位寬才段內斷。 */
.card__name {
  font-size: 14px; font-weight: 600; line-height: 1.35; letter-spacing: -0.01em;
  white-space: pre-line; overflow-wrap: break-word;
  display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  /* 固定兩行高：短名字的卡不該讓整排的簡介與標籤參差 */
  min-height: calc(14px * 1.35 * 2);
}
/* 排過版的標題（見 title-layout.ts）：置中，中日韓字不在段內斷，換行只落在作者留的空格上 */
.card__name--designed {
  text-align: center; word-break: keep-all; letter-spacing: 0;
  /* 最寬的一段放不下就把字縮到剛好放下（最小 11px），不讓它在裝飾符號中間被切開 */
  font-size: clamp(11px, 100cqi / var(--title-em, 1), 14px);
  /* 行高釘在 14px 的兩行高：字縮小時行高跟著縮，兩行就比固定高度矮，第三行的頂端會從底下露出來 */
  line-height: calc(14px * 1.35);
}
/* 名字的連結撐滿整張卡；沒有 z-index 的東西都在它底下，標籤與作者有 z-index 所以在它上面 */
.card__link::after { content: ""; position: absolute; inset: 0; }
.card__link:hover { color: var(--accent-text); }
.card__hook {
  font-size: 12.5px; line-height: 1.5; color: var(--text-2);
  display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  /* 固定兩行高：一張沒簡介的卡不該讓整排的底線參差 */
  min-height: calc(12.5px * 1.5 * 2);
}

.card__hook--note { color: var(--text); }
.card__hook--note b { margin-right: 4px; font-size: 11px; font-weight: 600; color: var(--text-3); }
.card__hook--note:lang(ko) { word-break: keep-all; }

.card__tags { display: flex; gap: 4px; margin: 1px 0 0; padding: 0; list-style: none; overflow: hidden; }
/* 包著連結的 li 若是一般的 list-item，會多一條文字基線把標籤往下推 2px，跟直接當 li 的「+N」對不齊 */
.card__tags > li { display: flex; min-width: 0; }
/* 遊戲卡與遊戲榜：每顆照自然寬度，放不下的整顆收進 +N（fitTags）。只剩一顆普通標籤仍放不下，才讓它縮、靠省略號 */
.card__tags--fit > li { flex: none; }
.card__tags--fit > li.card__tag-shrink { flex: 0 1 auto; min-width: 0; }
/* 遊戲類型（Steam 標籤名）整顆顯示，不設 9em 上限：日文「人生シミュレーション」不被截（美術總監第八輪） */
.tag--whole { max-width: none; }
.card__tagbox { position: relative; min-width: 0; }
.card__tags--mirror { position: absolute; inset: 0 auto auto 0; visibility: hidden; pointer-events: none; overflow: visible; width: max-content; }
.tag {
  position: relative; z-index: 1;
  display: inline-flex; align-items: center; height: 20px; padding: 0 7px;
  border-radius: 6px;
  font-size: 11px; font-weight: 500; color: var(--text-2);
  background: var(--surface-2);
  max-width: 9em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
a.tag:hover { background: var(--accent-soft); color: var(--accent-text); }
.tag--more { color: var(--text-3); padding: 0 5px; }

/* min-width: 0：卡片內文是 grid，Safari 會拿作者名整行的寬度當這一列的最小寬，
   名字一長整列就撐出卡片外，右邊的對話數被裁掉（玩家回報 2026-09-27）。 */
.card__meta {
  min-width: 0;
  display: flex; align-items: center; justify-content: space-between; gap: var(--s-2);
  margin-top: 3px; padding-top: 8px;
  box-shadow: 0 -1px 0 var(--line);
  font-size: 12px; color: var(--text-3);
}
.card__by { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; }
.card__by--link { position: relative; z-index: 1; transition: color var(--dur) var(--ease); }
.card__by--link:hover { color: var(--accent-text); }
.card__face { width: 16px; height: 16px; border-radius: var(--r-pill); object-fit: cover; flex: none; }
.card__author { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 省略號要加在名字文字那一層（CommunityName 外層是 flex，自己不會出現「…」） */
.card__author > :deep(span:first-child) { overflow: hidden; text-overflow: ellipsis; }
/* 窄卡片放不下稱號牌：牌子不縮，名字會被擠到只剩一兩個字，所以窄時只留名字。容器是 .card__body，量的是扣掉左右 padding 的內文寬：
   手機兩欄（≤430）約 147–169px 藏；桌機 1280／1366／1440／1536／1920 實測 196／216／179／197／215px 顯示 */
@container (max-width: 172px) { .card__author :deep(.community-tag) { display: none; } }
/* 桌機也可能放不下（英文稱號牌約 110px，是中文的一倍半）：名字保底 4 個字寬，其餘才給牌子；排不下時牌子換到第二行，
   被一行高裁掉。不靠語言或稱號長度另設門檻 */
.card__author { flex-wrap: wrap; max-height: 20px; align-content: flex-start; }
.card__author > :deep(span:first-child) { flex: 1 1 4em; max-width: max-content; }
/* 立繪右下角的更新時間：半透明深底白字，任何立繪上都讀得到 */
.card__updated {
  flex: none; margin-left: auto;
  display: inline-flex; align-items: center; gap: 3px;
  padding: 2px 5px; border-radius: var(--r-pill);
  background: rgba(16, 16, 19, 0.62); color: #fff;
  font-size: 11px; line-height: 16px; white-space: nowrap; pointer-events: none;
}
.card__updated svg { width: 11px; height: 11px; }
.card__num { display: inline-flex; align-items: center; gap: 3px; flex: none; font-variant-numeric: tabular-nums; }
.card__num svg { width: 13px; height: 13px; }
</style>
