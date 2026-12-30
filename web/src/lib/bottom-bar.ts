/**
 * 貼在視窗底部的操作列（卡片頁的「開始對話」那一排這類）掛 `v-bottom-bar`，
 * 浮在畫面底部的東西（安裝提示）讀 `--bottom-bar` 往上讓。指令值給 false ＝這條列目前收著。
 * 量的是實際佔掉的高度：列會換行、會多出錯誤訊息、寬螢幕上不固定，寫死數字對不上。
 * 沒有任何列佔位時不設變數，浮層停在原本的位置。
 */
import type { Directive } from "vue";

const VAR = "--bottom-bar";
/** 安裝提示在原位最高大約佔到視窗底部往上這麼多；沒貼底的 sticky 列在這範圍以上就不會被蓋到 */
const REACH = 200;
const bars = new Map<HTMLElement, boolean>();
let watcher: ResizeObserver | null = null;
let frame = 0;

function inset(el: HTMLElement): number {
  const style = getComputedStyle(el);
  // fixed 量版面盒，不受收起時的 transform 影響；bottom 解出來已含安全區
  if (style.position === "fixed") return el.offsetHeight ? el.offsetHeight + (parseFloat(style.bottom) || 0) : 0;
  if (style.position !== "sticky") return 0;
  // 內容短的時候 sticky 列停在內容後面：會被提示蓋到才讓，否則提示留在原位
  const { top, bottom, height } = el.getBoundingClientRect();
  return height && top < innerHeight && bottom > innerHeight - REACH ? innerHeight - top : 0;
}

function apply(): void {
  frame = 0;
  let max = 0;
  for (const [el, active] of bars) if (active) max = Math.max(max, inset(el));
  const root = document.documentElement.style;
  const value = max > 0 ? `${Math.ceil(max)}px` : "";
  // 捲動時每一格都會進來，值沒變就不寫
  if (root.getPropertyValue(VAR) === value) return;
  if (value) root.setProperty(VAR, value);
  else root.removeProperty(VAR);
}

function schedule(): void {
  frame ||= requestAnimationFrame(apply);
}

function start(): void {
  addEventListener("resize", schedule, { passive: true });
  addEventListener("scroll", schedule, { passive: true });
  if (typeof ResizeObserver === "undefined") return;
  watcher = new ResizeObserver(schedule);
  // 內容變高會推動 sticky 列，列自己的尺寸不變
  watcher.observe(document.body);
}

function stop(): void {
  removeEventListener("resize", schedule);
  removeEventListener("scroll", schedule);
  watcher?.disconnect();
  watcher = null;
}

export const vBottomBar: Directive<HTMLElement, boolean | undefined> = {
  mounted(el, binding) {
    if (!bars.size) start();
    bars.set(el, binding.value !== false);
    watcher?.observe(el);
    apply();
  },
  updated(el, binding) {
    // 元件每次重繪都會進來；尺寸變化交給 ResizeObserver，這裡只管開關
    if (binding.value === binding.oldValue) return;
    bars.set(el, binding.value !== false);
    apply();
  },
  unmounted(el) {
    bars.delete(el);
    watcher?.unobserve(el);
    if (!bars.size) stop();
    apply();
  },
};
