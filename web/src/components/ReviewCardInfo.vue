<script setup lang="ts">
import ReviewIntroduction from "./ReviewIntroduction.vue";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { readTags, readTalkExample } from "@/lib/role-draft";
import { ratingLocale } from "@/lib/rating";
import { permissionsText } from "@/lib/review-diff-labels";
import { RATING_OTHER, RATING_TOPICS } from "../../../shared/content-rating";
import type { ReviewDetail } from "@/lib/api";
import RatingMark from "./RatingMark.vue";

type Section = "changes" | "basic" | "rating" | "persona" | "originality" | "dialogue" | "worldbook" | "display" | "cost" | "history";

// Only display fields cross this boundary. Submission-only fetches and controls stay in slots.
const props = defineProps<{
  info: Pick<ReviewDetail["detail"], "document" | "greetings" | "worldbook" | "authorAsset" | "costProfile">
    & Partial<Pick<ReviewDetail["submission"], "rating" | "ratingAnswers" | "ratingDescriptors">>
    & { worldbooks?: NonNullable<ReviewDetail["detail"]["worldbook"]>[]; tags?: string[]; fandom?: string; unavailable?: Partial<Record<Section, string>> };
  hasChanges?: boolean;
  similarity?: string;
  isOpeningPage?: boolean;
}>();
const { t, locale } = useI18n();
const section = defineModel<Section>("section", { default: "basic" });
const doc = computed(() => props.info.document);
const books = computed(() => props.info.worldbooks ?? (props.info.worldbook ? [props.info.worldbook] : []));
const talkTurns = computed(() => readTalkExample(doc.value.talkExample));
const READ_SECTIONS: readonly Section[] = ["basic", "rating", "persona", "originality", "dialogue", "worldbook", "display", "cost", "history"];
const REVIEW_SECTIONS: readonly string[] = ["changes", "rating", "originality", "display", "cost", "history"];
const SECTIONS = computed<readonly Section[]>(() => (props.hasChanges ? ["changes", ...READ_SECTIONS] : READ_SECTIONS));
function revealFocusedTab(event: FocusEvent) {
  const tab = event.currentTarget as HTMLElement;
  // 原生 focus 捲動完成後再揭露整個項目；聚焦不會切換正在閱讀的分頁。
  requestAnimationFrame(() => {
    if (document.activeElement === tab) tab.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}

/**
 * 作者的分級問卷（owner 2026-10-10）：審核人看一眼答案，對照內容是不是他說的那樣。
 * 每一類列出作者選的那一項與它對應的級別；沒勾的類型也列出來，審核人才看得出「他說沒有」。
 */
const ratingLang = computed(() => ratingLocale(String(locale.value)));
const ratingRows = computed(() => {
  const a = props.info.ratingAnswers;
  if (!a) return [];
  return RATING_TOPICS.map((topic) => {
    const opt = topic.options.find((o) => o.id === a.topics[topic.id]);
    return { id: topic.id, title: topic.title[ratingLang.value], answer: opt?.text[ratingLang.value] ?? null, rating: opt?.rating ?? null };
  });
});
const ratingOther = computed(() => {
  const a = props.info.ratingAnswers;
  const opt = a ? RATING_OTHER.options.find((o) => o.id === a.other) : undefined;
  return opt ? { text: opt.text[ratingLang.value], rating: opt.rating } : null;
});
const sectionLabel = (s: Section) => {
  const label = REVIEW_SECTIONS.includes(s) ? t(`review.section.${s}`) : t(`editor.section.${s}`);
  return s === "originality" && props.similarity ? `${label} · ${props.similarity}` : label;
};
</script>

<template>
      <nav class="tabs-bar" :aria-label="$t('review.read.tabs')">
        <div class="seg tabs">
          <!-- 八格都排在分頁條上、橫滑可達：審核員每張卡都會看「正則與版面」「成本側寫」（owner 2026-11-02），不收進「更多」 -->
          <button v-for="s in SECTIONS" :key="s" class="seg__item" :class="{ 'seg__item--on': section === s }" :aria-pressed="section === s" @focus="revealFocusedTab" @click="section = s; ($event.currentTarget as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' })">
            {{ sectionLabel(s) }}
          </button>
        </div>
      </nav>
      <slot name="changes" />
      <section v-show="section === 'basic'" class="pane panel">
        <div class="field"><label>{{ $t("editor.name") }}</label><input class="input" :value="doc.roleName" readonly /></div>
        <div class="field"><label>{{ $t("editor.summary") }}</label><pre class="text">{{ doc.roleDesc }}</pre></div>
        <ReviewIntroduction :doc="doc" />
        <slot name="tags">
          <div class="field"><label>{{ t("review.fandom") }}</label><p class="text">{{ info.fandom || t("review.fandom.none") }}</p></div>
          <div class="field"><label>{{ t("review.tags") }}</label>
            <ul class="tags"><li v-for="tag in info.tags ?? readTags(doc.roleTag)" :key="tag" class="chip">{{ tag }}</li></ul>
          </div>
        </slot>
        <slot name="cover">
          <div v-if="doc.roleBackground || doc.roleAvatar" class="field">
            <label>{{ t("editor.section.media") }}</label>
            <img class="art" :src="doc.roleBackground || doc.roleAvatar" referrerpolicy="no-referrer" :alt="t('editor.background')" />
          </div>
        </slot>
        <!-- 審核頁放遊戲卡的宣傳圖；覆核案件不放 -->
        <slot name="media" />
        <!-- 分享圖（選填）也是訪客看得到的內容：貼連結時的預覽大圖 -->
        <div v-if="doc.roleShareImage" class="field"><label>{{ $t("editor.shareImage") }}</label><img class="art art--share" :src="doc.roleShareImage" alt="" /></div>
      </section>

      <section v-show="section === 'rating'" class="pane panel" data-rating-answers>
        <slot name="ratingEdit" />
        <template v-if="info.rating && info.ratingAnswers">
          <RatingMark :rating="info.rating" :descriptors="info.ratingDescriptors ?? []" />
          <slot name="ratingDifference" />
          <p class="subtle small-note">{{ $t("review.rating.answersHint") }}</p>
          <dl class="answers">
            <template v-for="row in ratingRows" :key="row.id">
              <dt>{{ row.title }}</dt>
              <dd>
                <template v-if="row.answer"><RatingMark :rating="row.rating!" variant="chip" /> {{ row.answer }}</template>
                <span v-else class="subtle">{{ $t("review.rating.notPicked") }}</span>
              </dd>
            </template>
            <template v-if="ratingOther">
              <dt>{{ $t("review.rating.other") }}</dt>
              <dd><RatingMark v-if="ratingOther.rating !== 'G'" :rating="ratingOther.rating" variant="chip" /> {{ ratingOther.text }}</dd>
            </template>
          </dl>
        </template>
        <p v-else class="subtle">{{ $t("review.rating.legacy") }}</p>
      </section>

      <section v-show="section === 'persona'" class="pane panel">
        <div class="field"><label>{{ $t("editor.detail") }}</label><pre class="text mono">{{ doc.roleDetailDesc }}</pre></div>
        <div class="field"><label>{{ $t("editor.contract") }}</label><pre class="text mono">{{ doc.roleOutputContract }}</pre></div>
        <div class="field"><label>{{ $t("editor.jailbreak") }}</label><pre class="text mono">{{ doc.customInstructions ?? doc.jailbreak }}</pre></div>
      </section>

      <slot name="originality">
        <section v-show="section === 'originality'" class="pane panel">{{ info.unavailable?.originality }}</section>
      </slot>
      <section v-show="section === 'dialogue'" class="pane panel">
        <slot name="opening">
          <p v-if="info.authorAsset.openingPageTruncated" class="notice">{{ t("review.openingPage.tooLargeNoPlay") }}</p>
          <div v-else-if="info.authorAsset.openingPage" class="field">
            <label>{{ t("editor.opening.page") }}</label>
            <pre class="text mono">{{ info.authorAsset.openingPage }}</pre>
          </div>
        </slot>
        <div v-if="!isOpeningPage || info.greetings.welcome" class="field"><label>{{ $t("editor.welcome") }}</label><pre class="text mono">{{ info.greetings.welcome }}</pre></div>
        <div v-if="info.greetings.alternates.length" class="field">
          <label>{{ $t("editor.alternates") }}</label>
          <pre v-for="(a, i) in info.greetings.alternates" :key="i" class="text mono">{{ a }}</pre>
        </div>
        <div v-if="info.greetings.prologue.length" class="field">
          <label>{{ $t("editor.prologue") }}</label>
          <ul class="tags"><li v-for="(p, i) in info.greetings.prologue" :key="i" class="chip">{{ p }}</li></ul>
        </div>
        <div class="field">
          <label>{{ $t("editor.talkExample") }}</label>
          <ol v-if="talkTurns.length" class="turns">
            <li v-for="(turn, i) in talkTurns" :key="i" class="turn" :class="`turn--${turn.roleType}`">
              <span class="turn__who">{{ $t(turn.roleType === "user" ? "editor.talkExample.user" : "editor.talkExample.ai") }}</span>
              <pre class="text">{{ turn.content }}</pre>
            </li>
          </ol>
          <!-- 解不開的才原樣給看：那代表資料本身有問題，審核人該看到 -->
          <pre v-else-if="doc.talkExample" class="text mono">{{ doc.talkExample }}</pre>
          <p v-else class="subtle">—</p>
        </div>
      </section>

      <section v-show="section === 'worldbook'" class="pane panel">
        <p v-if="info.unavailable?.worldbook" class="notice">{{ info.unavailable.worldbook }}</p>
        <p v-else-if="!books.length" class="subtle">{{ $t("review.wb.none") }}</p>
        <template v-else>
          <!-- 整本預設收起：三百條世界書沒人看得完，審核人抽查幾條就夠；展開後每條也先只露標題與關鍵詞 -->
          <details v-for="book in books" :key="book.worldbookId" class="book">
            <summary class="book__sum">
              <strong>{{ book.name }}</strong>
              <span class="subtle">{{ $t("review.wb.book", { n: book.entries.length }) }}</span>
            </summary>
            <details v-for="e in book.entries" :key="e.entryId" class="entry" :class="{ 'entry--off': !e.isEnabled }">
              <summary class="entry__head">
                <strong>{{ e.name || $t("wb.entry.untitled") }}</strong>
                <span v-if="e.isConstant" class="chip">{{ $t("review.entry.constant") }}</span>
                <span v-if="!e.isEnabled" class="chip">{{ $t("review.entry.disabled") }}</span>
                <span v-if="e.keywords.length" class="subtle">{{ e.keywords.join("、") }}</span>
                <span v-if="e.secondaryKeywords.length" class="subtle">+ {{ e.secondaryKeywords.join("、") }}</span>
              </summary>
              <pre class="entry__body">{{ e.content }}</pre>
            </details>
          </details>
        </template>
      </section>

      <section v-show="section === 'display'" class="pane panel">
        <p v-if="!info.authorAsset.rules.length" class="subtle">{{ $t("review.rules.none") }}</p>
        <template v-else-if="info.unavailable">
          <details v-for="rule in info.authorAsset.rules" :key="rule.id" class="entry">
            <summary>{{ rule.name || rule.id }} <span v-if="!rule.enabled" class="chip">{{ t("review.entry.disabled") }}</span></summary>
            <label>{{ t("regex.rule.find") }}</label><pre class="entry__body">{{ rule.find }}</pre>
            <label>{{ t("regex.rule.replace") }}</label><pre class="entry__body">{{ rule.replace }}</pre>
          </details>
        </template>
        <template v-else>
          <!-- 只列數量與名字：規則內容是給機器讀的，又長又佔位；審核人要驗效果直接去試玩 -->
          <p class="subtle">{{ $t("review.rules.count", { n: info.authorAsset.rules.length }) }}</p>
          <ul class="tags">
            <li v-for="r in info.authorAsset.rules" :key="r.id" class="chip" :class="{ 'chip--off': !r.enabled }">{{ r.name || r.id }}</li>
          </ul>
        </template>
        <div v-if="info.authorAsset.mountTrigger" class="field">
          <label>{{ $t("review.mount") }}</label>
          <input class="input" :value="`${info.authorAsset.mountTrigger} · ${info.authorAsset.mountLayer} · ${info.authorAsset.pageMode}`" readonly />
        </div>
        <div v-if="info.authorAsset.permissions?.length" class="field" data-permissions>
          <label>{{ $t("editor.permissions.title") }}</label>
          <input class="input" :value="permissionsText(info.authorAsset.permissions.join(', '), t)" readonly />
          <p v-if="info.authorAsset.permissions.includes('microphone')" class="subtle">{{ $t("play.microphone.review") }}</p>
        </div>
        <slot name="openingLink" />
      </section>
      <slot name="history">
        <section v-show="section === 'history'" class="pane panel">{{ info.unavailable?.history }}</section>
      </slot>
      <section v-show="section === 'cost'" class="pane panel">
        <dl class="cost">
          <dt>{{ $t("review.cost.persona") }}</dt><dd>{{ info.costProfile.personaChars }}</dd>
          <dt>{{ $t("review.cost.entries") }}</dt>
          <dd>{{ info.costProfile.worldbookEntryCount }}（{{ info.costProfile.worldbookEnabledCount }} / {{ info.costProfile.worldbookConstantCount }}）</dd>
        </dl>
        <p class="notice">{{ $t("review.cost.constantTokens", { n: info.costProfile.estimatedConstantTokens }) }}</p>
        <p class="notice">{{ $t("review.cost.maxTokens", { n: info.costProfile.estimatedMaxTokens }) }}</p>
      </section>
</template>

<style scoped>
/* 分頁條黏在頁首下方（z 15，不透明底，內容不會從底下透出來）；讀到很長的人設也換得了分頁 */
.tabs-bar { position: sticky; top: var(--header-h); z-index: 15; background: var(--hr-page-bg); padding-block: var(--s-2); margin-bottom: var(--s-2); }
@media (max-width: 1079px) {
  /* 右緣漸層：分頁比畫面寬時，提示還可以往右滑 */
  .tabs-bar::after { content: ""; position: absolute; top: 0; right: 0; width: 36px; height: calc(var(--h-sm) + var(--s-2) * 2 + var(--s-1) * 2); pointer-events: none; background: linear-gradient(to right, transparent, var(--hr-page-bg)); }
}
/* 分段控制預設是 inline-flex，會照內容撐寬、自己永遠不捲；外層又把超出的部分裁掉，窄螢幕右邊的分頁就點不到。
   這裡改成跟容器同寬、可以橫向滑動，每格不壓縮 */
.tabs { display: flex; max-width: 100%; padding: var(--s-1); overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none; }
.tabs::-webkit-scrollbar { display: none; }
.tabs .seg__item { flex: none; scroll-margin-inline: var(--s-1); }
.pane { padding: var(--s-4); margin-bottom: var(--s-4); }
.pane .field:last-child { margin-bottom: 0; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
.art { max-width: 200px; border-radius: var(--r-md); }
.art--share { max-width: 320px; }
.tags { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--s-2); }
.text { margin: 0; padding: var(--s-3); border-radius: var(--r-sm); background: var(--surface-2); font-size: 14px; line-height: 1.7; white-space: pre-wrap; word-break: break-word; }
.text + .text { margin-top: var(--s-2); }
.turns { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-2); }
.turn { display: grid; gap: 4px; }
.turn__who { font-size: 12px; font-weight: 600; color: var(--text-3); }
.turn--ai .turn__who { color: var(--accent-text); }
.book__sum { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; cursor: pointer; padding: var(--s-2) 0; }
.book[open] > .book__sum { margin-bottom: var(--s-2); border-bottom: 1px solid var(--line); }
.entry { padding: var(--s-3) 0; border-top: 1px solid var(--line); }
.entry:first-of-type { border-top: 0; }
.entry > summary { cursor: pointer; }
.chip--off { opacity: 0.55; text-decoration: line-through; }
.entry--off { opacity: 0.6; }
.entry__head { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; margin-bottom: var(--s-2); }
.entry__body { margin: 0; padding: var(--s-3); border-radius: var(--r-sm); background: var(--surface-2); font-size: 13px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; overflow-x: auto; }
.cost { display: grid; grid-template-columns: auto 1fr; gap: var(--s-2) var(--s-4); margin: 0 0 var(--s-3); }
.cost dt { color: var(--text-3); font-size: 13px; }
.cost dd { margin: 0; font-variant-numeric: tabular-nums; }
.answers { display: grid; grid-template-columns: max-content 1fr; gap: 10px var(--s-4); margin: 0; font-size: 14px; line-height: 1.5; }
.answers dt { color: var(--text-2); }
.answers dd { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
@media (max-width: 480px) { .answers { grid-template-columns: 1fr; gap: 4px; } .answers dd { margin-bottom: 8px; } }

.pane { min-width: 0; overflow-wrap: anywhere; }
.turn { min-width: 0; }
.tags .chip,.entry__head .chip { max-width:100%; white-space:normal; height:auto; overflow-wrap:anywhere; }
@media(max-width:760px) { .tabs .seg__item { min-height:var(--h-lg); } }
.art { width: min(100%, 200px); }
.art--share { width: min(100%, 320px); }
</style>
