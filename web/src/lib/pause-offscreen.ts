import type { Directive } from "vue";

/**
 * v-pause-offscreen="會動嗎"：會動的名字、頭像框、橫幅捲出畫面就加 .is-offscreen 暫停動畫（base.css）。
 * 流光字、背景位移這類動畫交不給合成器，畫面外也每格重算；整頁幾十個名字時是低階手機的主要負擔。
 */
let io: IntersectionObserver | null = null;
function observer() {
  if (!io && typeof IntersectionObserver === "function") {
    io = new IntersectionObserver((es) => { for (const e of es) e.target.classList.toggle("is-offscreen", !e.isIntersecting); }, { rootMargin: "120px" });
  }
  return io;
}
function sync(el: HTMLElement, on: unknown) {
  if (on) observer()?.observe(el);
  else { io?.unobserve(el); el.classList.remove("is-offscreen"); }
}
export const vPauseOffscreen: Directive<HTMLElement, unknown> = {
  mounted: (el, b) => sync(el, b.value),
  updated: (el, b) => { if (!!b.value !== !!b.oldValue) sync(el, b.value); },
  beforeUnmount: (el) => io?.unobserve(el),
};
