import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";
import { clamp01 } from "./landing-timeline";

/** 區塊頂端捲過視窗頂端多少（0–1）：區塊高減一個視窗高是全程 */
export function sceneProgress(top: number, height: number, viewport: number): number {
  const run = height - viewport;
  return run <= 1 ? 1 : clamp01(-top / run);
}

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * 釘住捲動場景的進度（ui.md §4.4 機制）。原生捲動驅動、不攔截滾輪；
 * 只在區塊與視窗相交時掛捲動監聽（IntersectionObserver 開關），每個畫格讀一次、寫一次。
 * 降低動態時 still 為 true，元件直接畫終態、不釘住。
 */
export function useSceneProgress(el: Ref<HTMLElement | null>) {
  const progress = ref(0);
  const active = ref(false);
  /** 場景離視窗不到一個半視窗高時變 true（之後不再變回）：素材從這時才開始載入 */
  const near = ref(false);
  const still = ref(reducedMotion());
  let frame = 0;
  let io: IntersectionObserver | null = null;
  let farIo: IntersectionObserver | null = null;
  let mq: MediaQueryList | null = null;

  const measure = () => {
    frame = 0;
    const node = el.value;
    if (!node) return;
    const r = node.getBoundingClientRect();
    progress.value = sceneProgress(r.top, r.height, window.innerHeight);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  const listen = (on: boolean) => {
    if (on === active.value) return;
    active.value = on;
    if (on) {
      window.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("resize", schedule, { passive: true });
      schedule();
    } else {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      // 離開視窗時把進度定在離開的那一端，回來時不會從中間閃一下
      measure();
    }
  };
  const onMotion = () => {
    still.value = reducedMotion();
  };

  onMounted(() => {
    if (typeof matchMedia === "function") {
      mq = matchMedia("(prefers-reduced-motion: reduce)");
      mq.addEventListener?.("change", onMotion);
    }
    measure();
    if (typeof IntersectionObserver !== "function") {
      near.value = true;
      listen(true);
      return;
    }
    io = new IntersectionObserver(([entry]) => listen(entry.isIntersecting), { rootMargin: "20% 0px" });
    farIo = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      near.value = true;
      farIo?.disconnect();
    }, { rootMargin: "150% 0px" });
    if (el.value) {
      io.observe(el.value);
      farIo.observe(el.value);
    }
  });
  onBeforeUnmount(() => {
    io?.disconnect();
    farIo?.disconnect();
    mq?.removeEventListener?.("change", onMotion);
    listen(false);
    if (frame) cancelAnimationFrame(frame);
  });

  return { progress, active, still, near };
}
