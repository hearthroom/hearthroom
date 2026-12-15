<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import { wrapTab } from "@/lib/focus-trap";

/**
 * 遊戲卡的宣傳圖（ui.md §4.1）：最多 8 張、16:9，橫向 scroll-snap 一次一張；
 * 寬螢幕有左右箭頭與縮圖列，手機用滑的（箭頭收起、縮圖變小）。點圖開全頁檢視，Esc 或關閉鈕收起，左右鍵換張。
 * 圖是作者的內容，不裁不加濾鏡；載入失敗的那張留灰底，不擋其他張。
 */
/**
 * layout="grid"：審核頁用（美術總監 12/14）——一排編號縮圖（200px、16:9，窄於兩張時改兩欄流動寬度），
 * 點了開同一個全頁檢視；沒有輪播、箭頭與縮圖列。
 */
const props = withDefaults(defineProps<{ images: string[]; layout?: "carousel" | "grid" }>(), { layout: "carousel" });
const index = ref(0);
const track = ref<HTMLElement | null>(null);
const viewing = ref(false);
const box = ref<HTMLElement | null>(null);
let opener: HTMLElement | null = null;

function onScroll() {
  const el = track.value;
  if (!el || !el.clientWidth) return;
  index.value = Math.min(props.images.length - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth)));
}
function go(i: number, smooth = true) {
  const n = props.images.length;
  const next = (i + n) % n;
  index.value = next;
  track.value?.scrollTo({ left: next * (track.value.clientWidth || 0), behavior: smooth ? "smooth" : "auto" });
}
watch(() => props.images.join("\n"), () => { index.value = 0; track.value?.scrollTo({ left: 0 }); });

async function open(i: number) {
  if (document.activeElement instanceof HTMLElement) opener = document.activeElement;
  index.value = i;
  viewing.value = true;
  await nextTick();
  box.value?.querySelector<HTMLElement>(".lb__close")?.focus();
}
function close() {
  viewing.value = false;
  go(index.value, false);
  opener?.focus();
  opener = null;
}
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") { e.preventDefault(); close(); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); index.value = (index.value + props.images.length - 1) % props.images.length; }
  else if (e.key === "ArrowRight") { e.preventDefault(); index.value = (index.value + 1) % props.images.length; }
  else wrapTab(e, box.value);
}
onBeforeUnmount(() => { if (viewing.value) opener?.focus(); });
const ARROW = "M15 6l-6 6 6 6";
</script>

<template>
  <section class="media" :class="{ 'media--grid': layout === 'grid' }" :aria-label="$t('games.card.media.label')">
    <ul v-if="layout === 'grid'" class="media__grid">
      <li v-for="(src, i) in images" :key="src">
        <button type="button" class="media__cell" :aria-label="`${$t('games.card.media.open')} ${i + 1} / ${images.length}`" @click="open(i)">
          <img :src="src" alt="" loading="lazy" decoding="async" />
          <span class="media__n" aria-hidden="true">{{ i + 1 }}</span>
        </button>
      </li>
    </ul>
    <template v-else>
    <div class="media__main">
      <div ref="track" class="media__track" tabindex="0" :aria-label="$t('games.card.media.label')" @scroll.passive="onScroll"
        @keydown.left.prevent="go(index - 1)" @keydown.right.prevent="go(index + 1)">
        <button v-for="(src, i) in images" :key="src" type="button" class="media__item" :aria-label="`${$t('games.card.media.open')} ${i + 1} / ${images.length}`" @click="open(i)">
          <img :src="src" alt="" :loading="i ? 'lazy' : 'eager'" decoding="async" />
        </button>
      </div>
      <span v-if="images.length > 1" class="media__count" aria-hidden="true">{{ index + 1 }} / {{ images.length }}</span>
      <template v-if="images.length > 1">
        <button type="button" class="media__arrow media__arrow--prev" :aria-label="$t('games.cp.shots.prev')" @click="go(index - 1)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="ARROW" /></svg>
        </button>
        <button type="button" class="media__arrow media__arrow--next" :aria-label="$t('games.cp.shots.next')" @click="go(index + 1)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="ARROW" transform="matrix(-1 0 0 1 24 0)" /></svg>
        </button>
      </template>
    </div>
    <div v-if="images.length > 1" class="media__thumbs">
      <button v-for="(src, i) in images" :key="src" type="button" class="media__thumb" :aria-current="i === index" :aria-label="$t('games.card.media.thumb', { i: i + 1 })" @click="go(i)">
        <img :src="src" alt="" loading="lazy" decoding="async" />
      </button>
    </div>
    </template>

    <Teleport to="body">
      <div v-if="viewing" ref="box" class="lb" role="dialog" aria-modal="true" :aria-label="$t('games.card.media.label')" @keydown="onKey" @click.self="close">
        <div class="lb__bar">
          <span>{{ index + 1 }} / {{ images.length }}</span>
          <button type="button" class="lb__btn lb__close" :aria-label="$t('games.card.media.close')" @click="close">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <img class="lb__img" :src="images[index]" alt="" />
        <div v-if="images.length > 1" class="lb__nav">
          <button type="button" class="lb__btn" :aria-label="$t('games.cp.shots.prev')" @click="index = (index + images.length - 1) % images.length">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="ARROW" /></svg>
          </button>
          <button type="button" class="lb__btn" :aria-label="$t('games.cp.shots.next')" @click="index = (index + 1) % images.length">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="ARROW" transform="matrix(-1 0 0 1 24 0)" /></svg>
          </button>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.media { display: grid; gap: var(--s-2); min-width: 0; }
.media__main { position: relative; border-radius: var(--r-lg); overflow: hidden; box-shadow: 0 0 0 1px var(--line); background: var(--surface-2); }
.media__track { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; scrollbar-width: none; }
.media__track::-webkit-scrollbar { display: none; }
.media__item { flex: 0 0 100%; min-width: 0; aspect-ratio: 16 / 9; padding: 0; border: 0; background: none; scroll-snap-align: center; cursor: zoom-in; }
.media__item img, .media__thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
/* 疊在作者的圖上：底色固定半透明黑才讀得到，跟卡片磚上的時間標籤同一個做法 */
.media__count { position: absolute; right: 10px; bottom: 10px; padding: 2px 10px; border-radius: var(--r-pill); background: rgba(16, 16, 19, 0.62); color: #fff; font-size: 12px; font-variant-numeric: tabular-nums; }
.media__arrow {
  position: absolute; top: 50%; transform: translateY(-50%); width: var(--h-md); height: var(--h-md); padding: 0;
  border: 0; border-radius: 50%; background: rgba(16, 16, 19, 0.5); color: #fff; display: grid; place-items: center; cursor: pointer;
}
.media__arrow svg { width: 18px; height: 18px; }
.media__arrow--prev { left: 10px; }
.media__arrow--next { right: 10px; }
@media (max-width: 860px) { .media__arrow { display: none; } }
.media__thumbs { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; padding: 2px; }
.media__thumbs::-webkit-scrollbar { display: none; }
.media__thumb {
  flex: none; width: 96px; aspect-ratio: 16 / 9; padding: 0; border: 0; border-radius: var(--r-sm); overflow: hidden;
  background: var(--surface-2); box-shadow: 0 0 0 1px var(--line); opacity: 0.7; cursor: pointer;
  transition: opacity var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.media__thumb[aria-current="true"] { opacity: 1; box-shadow: 0 0 0 2px var(--accent); }
@media (max-width: 860px) { .media__thumb { width: 72px; } }

/* 放大檢視：兩種色彩模式都是固定的深色底（ui.md §6「全螢幕深色底」），圖的顏色不被淺色底沖淡；
   層級跟站上其他對話框一樣（.modal-backdrop 105），確認框（110）仍在它上面 */
.lb {
  position: fixed; inset: 0; z-index: 105; display: grid; place-items: center;
  padding: calc(56px + env(safe-area-inset-top)) var(--s-3) calc(64px + env(safe-area-inset-bottom));
  background: rgba(8, 8, 10, 0.94); color: #fff;
  animation: fade var(--dur) var(--ease);
}
.lb__img { max-width: min(1100px, 100%); max-height: 100%; border-radius: var(--r-sm); object-fit: contain; }
.lb__bar { position: absolute; top: calc(var(--s-2) + env(safe-area-inset-top)); left: var(--s-3); right: var(--s-3); display: flex; align-items: center; justify-content: space-between; color: rgba(255, 255, 255, 0.78); font-size: 13px; font-variant-numeric: tabular-nums; }
.lb__btn { width: var(--h-lg); height: var(--h-lg); padding: 0; border: 0; border-radius: 50%; background: rgba(255, 255, 255, 0.12); color: #fff; display: grid; place-items: center; cursor: pointer; }
.lb__btn:hover { background: rgba(255, 255, 255, 0.2); }
.lb__btn:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.lb__btn svg { width: 20px; height: 20px; }
.lb__nav { position: absolute; bottom: calc(var(--s-3) + env(safe-area-inset-bottom)); left: 0; right: 0; display: flex; justify-content: center; gap: var(--s-3); }
/* 審核頁：編號縮圖格（與封面 .art 同寬同圓角）；容器窄於兩張 200px 時兩欄流動寬度，換行不橫捲 */
.media--grid { container-type: inline-size; }
.media__grid { display: grid; grid-template-columns: repeat(auto-fill, 200px); gap: var(--s-2); margin: 0; padding: 0; list-style: none; }
@container (max-width: 407px) { .media__grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.media__cell { position: relative; display: block; width: 100%; aspect-ratio: 16 / 9; padding: 0; border: 0; border-radius: var(--r-md); overflow: hidden; background: var(--surface-2); cursor: zoom-in; }
.media__cell img { display: block; width: 100%; height: 100%; object-fit: cover; }
.media__cell:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.media__n { position: absolute; top: 6px; left: 6px; min-width: 20px; height: 20px; padding: 0 6px; border-radius: var(--r-pill); background: rgba(16, 16, 19, .68); color: #fff; font-size: 11px; line-height: 20px; text-align: center; pointer-events: none; }
</style>
