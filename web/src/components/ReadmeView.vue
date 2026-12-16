<script setup lang="ts">
/**
 * 作者寫的介紹（Markdown → HTML，見 lib/card-readme.ts）。卡片頁與編輯器的預覽共用，兩邊看到的一樣。
 * 傳 html（已經算好的）或 source（原文），擇一。
 *
 * variant="docs"：組件頁與源頁的 README 是程式文件（任務 2026-12-17-component-readme-rendering ui.md）。
 * 程式碼區塊有複製與自動換行、圖可以點開放大、載不到的圖換成可重試的失敗框。
 * 內容是 v-html，所以按鈕都用事件委派；load／error 不冒泡，在外層用捕獲接。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { renderReadme, type ReadmeBase, type ReadmeLabels } from "@/lib/card-readme";
import { wrapTab } from "@/lib/focus-trap";

// images 是布林 prop：沒傳時 Vue 會當 false，所以預設寫明 true
const props = withDefaults(defineProps<{
  html?: string; source?: string; base?: ReadmeBase;
  variant?: "docs";
  /** false：不畫任何圖（其他源的 README 在看的人沒開成人內容時） */
  images?: boolean;
  /** README 開頭的標題與這句相同時不渲染 */
  dropTitle?: string;
}>(), { images: true });
const { t } = useI18n();
const docs = computed(() => props.variant === "docs");
const labels = computed<ReadmeLabels>(() => ({
  copy: t("readme.code.copy"), copied: t("readme.code.copied"), copyFailed: t("readme.code.copyFailed"),
  code: t("readme.code.label"), wrap: t("readme.code.wrap"),
  zoom: t("readme.image.zoom"), zoomAlt: t("readme.image.zoomAlt", { alt: "{alt}" }),
}));
const out = computed(() => {
  if (props.html !== undefined) return props.html;
  if (!props.source?.trim()) return "";
  return docs.value
    ? renderReadme(props.source, props.base, { docs: true, labels: labels.value, images: props.images, dropTitle: props.dropTitle })
    : renderReadme(props.source, props.base, { images: props.images });
});

const root = ref<HTMLElement | null>(null);
const status = ref("");

// ---- 圖：載入中佔位、載好、失敗 ----
/** 載好之後，實際尺寸比畫面上大才值得放大；本來就顯示完整的小圖不給放大 */
function markZoomable(img: HTMLImageElement) {
  const button = img.parentElement?.closest<HTMLButtonElement>(".readme__zoom");
  if (!button) return;
  const zoomable = img.naturalWidth > img.clientWidth + 1 || img.naturalHeight > img.clientHeight + 1;
  button.dataset.zoomable = zoomable ? "yes" : "no";
  // 名稱先收起來：重新載入後可能換邊
  button.dataset.label ??= button.getAttribute("aria-label") ?? "";
  // 不能放大的圖不是按鈕：拿掉焦點與名稱，讀屏器直接唸圖的替代文字
  if (zoomable) { button.removeAttribute("tabindex"); button.setAttribute("aria-label", button.dataset.label); }
  else { button.tabIndex = -1; button.removeAttribute("aria-label"); }
}
function settle(img: HTMLImageElement) {
  img.removeAttribute("data-pending");
  if (docs.value) markZoomable(img);
}
/** 失敗框的原圖（含放大按鈕）先收著，重新載入時放回去 */
const failed = new WeakMap<HTMLElement, HTMLElement>();
function fail(img: HTMLImageElement) {
  if (!docs.value) return settle(img);
  const holder = img.parentElement?.closest<HTMLElement>(".readme__zoom") ?? img;
  if (!holder.isConnected) return;
  const box = document.createElement("span");
  box.className = "readme__fail";
  const text = document.createElement("span");
  text.className = "readme__fail-text";
  text.textContent = img.alt || t("readme.image.failed");
  box.append(text);
  // 連結裡的圖不放按鈕（連結裡不能再有按鈕），點它照樣開連結
  if (!img.closest("a")) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn btn--sm readme__retry";
    retry.textContent = t("readme.image.retry");
    box.append(retry);
  }
  failed.set(box, holder);
  holder.replaceWith(box);
}
function retry(box: HTMLElement) {
  const holder = failed.get(box);
  const img = holder && (holder instanceof HTMLImageElement ? holder : holder.querySelector("img"));
  if (!holder || !img) return;
  // 換一個網址再試：瀏覽器記得剛才那個網址失敗，原樣再載會直接拿到同一個失敗
  const url = new URL(img.getAttribute("src") ?? "", location.href);
  url.searchParams.set("r", String(Date.now()));
  img.setAttribute("data-pending", "");
  img.src = url.href;
  box.replaceWith(holder);
  if (holder instanceof HTMLButtonElement) holder.focus();
}
function onLoad(e: Event) {
  if (e.target instanceof HTMLImageElement) settle(e.target);
}
function onError(e: Event) {
  if (e.target instanceof HTMLImageElement) fail(e.target);
}
/** 處理器接上之前就已經載完或失敗的圖（快取命中、離線），補處理一次 */
function sweep() {
  for (const img of root.value?.querySelectorAll<HTMLImageElement>("img[data-pending]") ?? []) {
    if (!img.complete || !img.currentSrc) continue;
    if (img.naturalWidth) settle(img);
    // 只有寬高屬性的 SVG 在部分瀏覽器 naturalWidth 也是 0：交給 decode() 判斷真的壞了沒
    else img.decode().then(() => settle(img), () => {
      // 等 decode 的期間 error 事件或下一輪掃描可能已經處理過這張圖
      if (img.isConnected && img.hasAttribute("data-pending")) fail(img);
    });
  }
}
onMounted(sweep);
watch(out, () => void nextTick(sweep));

// ---- 程式碼：複製、自動換行 ----
const timers = new WeakMap<HTMLElement, number>();
function legacyCopy(text: string): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;";
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  area.remove();
  return ok;
}
async function copy(button: HTMLElement) {
  const text = button.closest(".code")?.querySelector("pre")?.textContent ?? "";
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = legacyCopy(text); }
  button.dataset.state = ok ? "done" : "fail";
  status.value = ok ? t("readme.code.copied") : t("readme.code.copyFailed");
  clearTimeout(timers.get(button));
  timers.set(button, window.setTimeout(() => { delete button.dataset.state; status.value = ""; }, 1600));
}
function toggleWrap(button: HTMLElement) {
  const block = button.closest<HTMLElement>(".code");
  if (!block) return;
  const on = button.getAttribute("aria-pressed") !== "true";
  button.setAttribute("aria-pressed", String(on));
  block.toggleAttribute("data-wrap", on);
}

// ---- 放大 ----
const viewer = ref<{ src: string; alt: string } | null>(null);
const box = ref<HTMLElement | null>(null);
let opener: HTMLElement | null = null;
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") return void close();
  wrapTab(e, box.value);
}
async function open(button: HTMLElement) {
  const img = button.querySelector("img");
  if (!img || button.dataset.zoomable !== "yes") return;
  opener = button;
  viewer.value = { src: img.currentSrc || img.src, alt: img.alt };
  // 檢視層開著時後面的頁不捲（同站上其他全頁彈層）
  document.body.style.overflow = "hidden";
  document.addEventListener("keydown", onKey);
  await nextTick();
  box.value?.querySelector<HTMLElement>(".viewer__close")?.focus();
}
async function close() {
  document.removeEventListener("keydown", onKey);
  document.body.style.overflow = "";
  viewer.value = null;
  await nextTick();
  if (opener?.isConnected) opener.focus();
  opener = null;
}
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKey);
  if (viewer.value) document.body.style.overflow = "";
});

function onClick(e: MouseEvent) {
  if (!docs.value || !(e.target instanceof Element)) return;
  const target = e.target.closest<HTMLElement>(".code__copy, .code__wrap, .readme__zoom, .readme__retry");
  if (!target) return;
  if (target.classList.contains("code__copy")) void copy(target);
  else if (target.classList.contains("code__wrap")) toggleWrap(target);
  else if (target.classList.contains("readme__retry")) { const fail = target.closest<HTMLElement>(".readme__fail"); if (fail) retry(fail); }
  else void open(target);
}
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- 介紹只收 Markdown，不收內嵌 HTML（見 lib/card-readme.ts） -->
  <div ref="root" class="readme" :class="{ 'readme--docs': docs }" @load.capture="onLoad" @error.capture="onError" @click="onClick" v-html="out" />
  <span v-if="docs" class="sr-only" role="status">{{ status }}</span>
  <Teleport v-if="docs" to="body">
    <div v-if="viewer" ref="box" class="viewer" role="dialog" aria-modal="true" :aria-label="viewer.alt || $t('readme.image.zoom')" @click="close">
      <button type="button" class="btn btn--icon viewer__close" :aria-label="$t('dialog.close')" @click.stop="close">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
      <img :src="viewer.src" :alt="viewer.alt" />
      <p v-if="viewer.alt" class="viewer__cap">{{ viewer.alt }}</p>
    </div>
  </Teleport>
</template>

<style scoped>
/* ===== 卡片介紹（卡片頁、編輯器預覽、工坊、遊玩資訊）：標題已經降兩級（h3 起），顏色全走設計變數。
 * :where() 讓選擇器權重跟改版前一樣，遊玩資訊面板對 .readme 的覆寫照舊勝出 ===== */
.readme:where(:not(.readme--docs)) { max-width: 72ch; font-size: 15px; line-height: 1.8; overflow-wrap: anywhere; }
.readme:where(:not(.readme--docs)) :deep(> :first-child) { margin-top: 0; }
.readme:where(:not(.readme--docs)) :deep(> :last-child) { margin-bottom: 0; }
.readme:where(:not(.readme--docs)) :deep(p) { margin: 0.6em 0; }
.readme:where(:not(.readme--docs)) :deep(h3) { margin: 1.4em 0 0.5em; padding-bottom: 0.3em; font-size: 20px; box-shadow: 0 1px 0 var(--line); }
.readme:where(:not(.readme--docs)) :deep(h4) { margin: 1.2em 0 0.4em; font-size: 17px; }
.readme:where(:not(.readme--docs)) :deep(h5), .readme:where(:not(.readme--docs)) :deep(h6) { margin: 1em 0 0.3em; font-size: 15px; }
.readme:where(:not(.readme--docs)) :deep(ul), .readme:where(:not(.readme--docs)) :deep(ol) { margin: 0.5em 0; padding-left: 1.4em; }
.readme:where(:not(.readme--docs)) :deep(a) { color: var(--accent-text); text-decoration: underline; text-underline-offset: 3px; }
.readme:where(:not(.readme--docs)) :deep(img) { max-width: 100%; height: auto; border-radius: var(--r-md); }
/*
 * 還沒載好的圖先佔一塊 3:4（介紹圖多半是直式長圖）。延遲載入看的是圖離視窗多遠，
 * 高 0 的圖全擠在一起就全部算「快看到了」；佔了位，捲不到的才真的延後（100257：九張 → 五張）。
 */
.readme:where(:not(.readme--docs)) :deep(img[data-pending]) { display: block; width: 100%; aspect-ratio: 3 / 4; background: var(--surface-2); }
.readme:where(:not(.readme--docs)) :deep(blockquote) { margin: 1em 0; padding: 0.2em 1em; border-left: 3px solid var(--accent); border-radius: 0 var(--r-sm) var(--r-sm) 0; background: var(--surface-2); color: var(--text-2); }
.readme:where(:not(.readme--docs)) :deep(code) { padding: 1px 6px; border-radius: 4px; background: var(--surface-2); font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 0.88em; }
.readme:where(:not(.readme--docs)) :deep(pre) { overflow-x: auto; padding: var(--s-3) var(--s-4); border-radius: var(--r-md); background: var(--surface-2); }
.readme:where(:not(.readme--docs)) :deep(pre code) { padding: 0; background: none; }
.readme:where(:not(.readme--docs)) :deep(hr) { height: 1px; margin: 1.5em 0; border: 0; background: var(--line); }
.readme:where(:not(.readme--docs)) :deep(.readme__table) { margin: 1em 0; overflow-x: auto; }
.readme:where(:not(.readme--docs)) :deep(table) { width: 100%; border-collapse: collapse; font-size: 14px; }
.readme:where(:not(.readme--docs)) :deep(th), .readme:where(:not(.readme--docs)) :deep(td) { padding: 8px 12px; text-align: left; box-shadow: inset 0 -1px 0 var(--line); }
.readme:where(:not(.readme--docs)) :deep(th) { color: var(--text-2); font-weight: 600; }

/* ===== 程式文件（組件頁、源頁）：ui.md 附錄；外框面板由頁面給（.cp-readme／.spage__readme） ===== */
/* 中日韓字形不會跟著 lang 改順序：字型清單的順序就是選用順序，所以各語言各寫一份（預設＝繁中） */
.readme--docs:lang(zh-Hans) { --font-mono: var(--mono-latin), "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", monospace; }
.readme--docs:lang(ja) { --font-mono: var(--mono-latin), "Hiragino Sans", "Yu Gothic", "Meiryo", "Noto Sans CJK JP", monospace; }
.readme--docs:lang(ko) { --font-mono: var(--mono-latin), "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR", monospace; }

.readme--docs { font-size: 14px; line-height: 1.75; overflow-wrap: anywhere; color: var(--text); }
.readme--docs:lang(ko) { word-break: keep-all; }
.readme--docs:lang(ja) { word-break: auto-phrase; }
.readme--docs :deep(> :first-child) { margin-top: 0; }
.readme--docs :deep(> :last-child) { margin-bottom: 0; }
.readme--docs :deep(> :where(p, ul, ol, blockquote)) { max-width: 48em; }
.readme--docs :deep(> p:has(> .readme__zoom, > .readme__fail)) { max-width: none; }
.readme--docs :deep(p) { margin: 0.7em 0; }

/* 標題：# 與 ## 降兩級後是 h3／h4。h4 是章節，上緣一條髮絲線分段 */
.readme--docs :deep(h3) { margin: 1.6em 0 0.6em; font-size: 18px; font-weight: 700; line-height: 1.4; }
.readme--docs :deep(h4) { margin: 2em 0 0.6em; padding-top: 1.1em; border-top: 1px solid var(--line); font-size: 16px; font-weight: 600; line-height: 1.4; }
.readme--docs :deep(hr + h4) { margin-top: 1.4em; padding-top: 0; border-top: 0; }
.readme--docs :deep(> h4:first-child) { padding-top: 0; border-top: 0; }
.readme--docs :deep(> h3:first-child + h4) { margin-top: 1.4em; }
.readme--docs :deep(h5), .readme--docs :deep(h6) { margin: 1.4em 0 0.4em; font-size: 14px; font-weight: 600; line-height: 1.5; }
.readme--docs :deep(:is(h3, h4, h5) code) { font-size: 0.88em; }
.readme--docs :deep(a) { color: var(--accent-text); text-decoration: underline; text-underline-offset: 3px; }
.readme--docs :deep(hr) { height: 1px; margin: 1.8em 0; border: 0; background: var(--line); }

/* 清單 */
.readme--docs :deep(ul), .readme--docs :deep(ol) { margin: 0.6em 0; padding-left: 1.5em; }
.readme--docs :deep(li) { margin: 0.3em 0; padding-left: 0.2em; }
.readme--docs :deep(li::marker) { color: var(--text-3); }
.readme--docs :deep(li > ul), .readme--docs :deep(li > ol) { margin: 0.3em 0; }
.readme--docs :deep(ul ul) { list-style: circle; }
.readme--docs :deep(ol > li::marker) { font-variant-numeric: tabular-nums; }

/* 引用 */
.readme--docs :deep(blockquote) { margin: 1em 0; padding: 0.3em 1em; border-left: 3px solid var(--accent); border-radius: 0 var(--r-sm) var(--r-sm) 0; background: var(--surface-2); color: var(--text-2); }

/* 行內程式碼 */
.readme--docs :deep(:not(pre) > code) { padding: 0.1em 0.4em; border-radius: 6px; background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--line); font: 0.9em/1.4 var(--font-mono); color: var(--text); overflow-wrap: anywhere; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
.readme--docs :deep(:is(td, th) code) { overflow-wrap: normal; }

/* 程式碼區塊 */
.readme--docs :deep(.code) { margin: 1em 0; border-radius: var(--r-sm); background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--line); overflow: hidden; }
.readme--docs :deep(.code__bar) { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); min-height: 34px; padding: 2px 4px 2px var(--s-3); border-bottom: 1px solid var(--line); }
.readme--docs :deep(.code__lang) { font-size: 12px; font-weight: 500; color: var(--text-3); letter-spacing: 0.02em; }
.readme--docs :deep(.code__tools) { display: flex; align-items: center; gap: 2px; }
.readme--docs :deep(.code__wrap[aria-pressed="true"]) { background: var(--accent-tint); color: var(--accent-text); }
.readme--docs :deep(.code__wrap svg) { width: 16px; height: 16px; }
.readme--docs :deep(.code[data-wrap] pre) { white-space: pre-wrap; overflow-wrap: anywhere; background: none; }
.readme--docs :deep(.code__copy) { display: inline-grid; align-items: center; justify-items: center; gap: 0; }
.readme--docs :deep(.code__copy > span) { grid-area: 1 / 1; display: inline-flex; align-items: center; gap: 6px; }
.readme--docs :deep(.code__copy svg) { width: 14px; height: 14px; }
.readme--docs :deep(.code__copy .is-done) { visibility: hidden; color: var(--success); }
.readme--docs :deep(.code__copy .is-fail) { visibility: hidden; color: var(--danger); }
.readme--docs :deep(.code__copy[data-state="done"] .is-idle), .readme--docs :deep(.code__copy[data-state="fail"] .is-idle) { visibility: hidden; }
.readme--docs :deep(.code__copy[data-state="done"] .is-done), .readme--docs :deep(.code__copy[data-state="fail"] .is-fail) { visibility: visible; }
.readme--docs :deep(.code pre) {
  margin: 0; padding: 12px var(--s-4); overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: thin;
  font: 13px/1.65 var(--font-mono); tab-size: 2; white-space: pre; overflow-wrap: normal; word-break: normal; color: var(--text);
  /* 左右邊緣的捲動暗示：內容還沒捲到頭才看得到 */
  background:
    linear-gradient(to right, var(--surface-2) 30%, transparent) left center / 24px 100% no-repeat local,
    linear-gradient(to left, var(--surface-2) 30%, transparent) right center / 24px 100% no-repeat local,
    linear-gradient(to right, var(--line-strong), transparent) left center / 10px 100% no-repeat scroll,
    linear-gradient(to left, var(--line-strong), transparent) right center / 10px 100% no-repeat scroll;
}
.readme--docs :deep(.code pre:focus-visible) { outline-offset: -2px; }
.readme--docs :deep(.code pre code) { padding: 0; background: none; box-shadow: none; font: inherit; color: inherit; }
.readme--docs :deep(.t-k) { color: var(--code-kw); }
.readme--docs :deep(.t-s) { color: var(--code-str); }
.readme--docs :deep(.t-n) { color: var(--code-num); }
.readme--docs :deep(.t-f) { color: var(--code-fn); }
.readme--docs :deep(.t-c) { color: var(--code-cmt); }
/* 墨：單色主題，語法用明度與字重分，不用色相 */
:root[data-theme="ink"] .readme--docs :deep(:is(.t-k, .t-f)) { font-weight: 600; }

/* 表格 */
.readme--docs :deep(.readme__table) {
  margin: 1em 0; overflow-x: auto; overscroll-behavior-x: contain; border-radius: var(--r-sm); box-shadow: inset 0 0 0 1px var(--line);
  background:
    linear-gradient(to right, var(--surface) 30%, transparent) left center / 24px 100% no-repeat local,
    linear-gradient(to left, var(--surface) 30%, transparent) right center / 24px 100% no-repeat local,
    linear-gradient(to right, var(--line-strong), transparent) left center / 10px 100% no-repeat scroll,
    linear-gradient(to left, var(--line-strong), transparent) right center / 10px 100% no-repeat scroll;
}
.readme--docs :deep(table) { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; line-height: 1.6; }
/* 儲存格只在單字放不下時才拆：anywhere 會讓最小欄寬算成一個字，「いいえ」被拆兩行 */
.readme--docs :deep(:is(th, td)) { overflow-wrap: break-word; }
.readme--docs :deep(th), .readme--docs :deep(td) { padding: 8px var(--s-3); text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); }
.readme--docs :deep(th) { background: var(--surface-2); font-weight: 600; white-space: nowrap; }
.readme--docs :deep(tbody tr:last-child td) { border-bottom: 0; }
/* 最後一欄（多半是說明）保底寬；4 欄以上的表非首欄各保底；短欄（必填、型別）照內容寬，不撐開 */
.readme--docs :deep(:is(td, th):last-child:not(:first-child)) { min-width: 10em; }
.readme--docs :deep(tr:has(> :nth-child(4)) > :not(:first-child)) { min-width: 10em; }

/* 圖片 */
.readme--docs :deep(.readme__zoom) { position: relative; display: block; width: fit-content; max-width: 100%; margin: 1em 0; padding: 0; border: 0; border-radius: var(--r-md); background: none; color: inherit; font: inherit; cursor: zoom-in; }
.readme--docs :deep(.readme__zoom:has(img[data-pending])) { width: 100%; cursor: default; }
.readme--docs :deep(.readme__zoom[data-zoomable="no"]) { cursor: default; }
.readme--docs :deep(img) { display: block; max-width: 100%; max-height: min(70vh, 640px); width: auto; height: auto; object-fit: contain; border-radius: var(--r-md); outline: 1px solid var(--line); outline-offset: -1px; }
.readme--docs :deep(a img) { display: inline-block; }
.readme--docs :deep(img:not([data-pending])) { background: var(--media-pad); }
/* 載入中：16:9 佔位，不露出替代文字（字色透明）；載入失敗會整張換成失敗框，所以不會露出破圖示 */
.readme--docs :deep(img[data-pending]) { width: 100%; aspect-ratio: 16 / 9; background: var(--surface-2); color: transparent; font-size: 0; }
.readme--docs :deep(.readme__chip) { position: absolute; right: 8px; bottom: 8px; display: flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: var(--r-pill); background: color-mix(in srgb, var(--surface) 88%, transparent); color: var(--text-2); box-shadow: var(--shadow-sm), inset 0 0 0 1px var(--line); opacity: 0; transition: opacity var(--dur) var(--ease); pointer-events: none; }
.readme--docs :deep(.readme__chip svg) { width: 14px; height: 14px; }
.readme--docs :deep(.readme__zoom[data-zoomable="yes"]:is(:hover, :focus-visible) .readme__chip) { opacity: 1; }
@media (hover: none) { .readme--docs :deep(.readme__zoom[data-zoomable="yes"] .readme__chip) { opacity: 1; } }
.readme--docs :deep(.readme__zoom:not([data-zoomable="yes"]) .readme__chip) { display: none; }
.readme--docs :deep(.readme__fail) { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--s-2); width: 100%; min-height: 140px; aspect-ratio: 16 / 9; max-height: 280px; margin: 1em 0; padding: var(--s-4); border-radius: var(--r-md); background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--line); color: var(--text-2); font-size: 13px; text-align: center; }
.readme--docs :deep(a .readme__fail) { display: inline-flex; }
.readme--docs :deep(.readme__fail-text) { max-width: 32em; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }

/* 圖片檢視層（Teleport 到 body；z 105 與遮罩沿用彈層） */
.viewer { position: fixed; inset: 0; z-index: 105; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--s-3); padding: calc(var(--s-4) + env(safe-area-inset-top)) var(--s-4) calc(var(--s-4) + env(safe-area-inset-bottom)); background: var(--modal-scrim); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); touch-action: pinch-zoom; }
.viewer img { max-width: 100%; max-height: calc(100dvh - 2 * var(--s-4) - 56px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); width: auto; height: auto; object-fit: contain; border-radius: var(--r-md); box-shadow: var(--shadow-md); background: var(--media-pad); }
.viewer__close { position: absolute; top: calc(var(--s-3) + env(safe-area-inset-top)); right: var(--s-3); width: var(--h-lg); height: var(--h-lg); }
.viewer__close svg { width: 20px; height: 20px; }
.viewer__cap { max-width: min(90vw, 40em); margin: 0; padding: 6px var(--s-3); border-radius: var(--r-md); background: var(--surface); color: var(--text); font-size: 13px; line-height: 1.5; box-shadow: var(--shadow-md); text-align: center; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
:lang(ko) .viewer__cap, :lang(ko) .readme--docs :deep(.readme__fail-text) { word-break: keep-all; }
:lang(ja) .viewer__cap, :lang(ja) .readme--docs :deep(.readme__fail-text) { word-break: auto-phrase; }
</style>
