import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";
import { clamp01 } from "./landing-timeline";

/** 區塊頂端捲過視窗頂端多少（0–1）：區塊高減一個視窗高是全程 */
export function sceneProgress(top: number, height: number, viewport: number): number {
  const run = height - viewport;
  return run <= 1 ? 1 : clamp01(-top / run);
}

/**
 * 釘住區塊與相鄰區塊的接縫（ui.md v9 §5.1）：區塊頂端還在視窗裡＝正在進場，上緣要漸顯；
 * 區塊底端已進到視窗裡＝正在離場，下緣要漸隱。完全釘住時兩邊都不遮。
 */
export function sceneEdges(top: number, bottom: number, viewport: number): { top: boolean; bottom: boolean } {
  return { top: top > 0, bottom: bottom < viewport };
}

/** 接縫的遮罩：要漸隱的那一邊留 130px 漸層，其餘不遮（降低動態時兩邊都遮，遮罩不是動態） */
export function edgeMask(e: { top: boolean; bottom: boolean }): Record<string, string> {
  if (!e.top && !e.bottom) return {};
  const stops = [e.top ? "transparent, #000 130px" : "#000", e.bottom ? "#000 calc(100% - 130px), transparent" : "#000"].join(", ");
  const image = `linear-gradient(${stops})`;
  return { maskImage: image, WebkitMaskImage: image };
}

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * 釘住捲動場景的進度（ui.md §4.4 機制）。原生捲動驅動、不攔截滾輪；
 * 只在區塊與視窗相交時掛捲動監聽（IntersectionObserver 開關），每個畫格讀一次、寫一次。
 * 降低動態時 still 為 true，元件直接畫終態、不釘住。
 */
let yielding = 0;
/**
 * 釘住的場景在視窗內時，看板娘桌寵讓位（ui.md §9：吉祥物不蓋住使用者正在讀的內容）。兩段場景各拿一個開關，
 * 任一段在畫面上就在 <html> 標 data-pet-yield，淡出的樣式在 LandingPage.vue（只有手機寬）。
 */
export function petYield() {
  let on = false;
  return (next: boolean) => {
    if (next === on || typeof document === "undefined") return;
    on = next;
    yielding += next ? 1 : -1;
    document.documentElement.toggleAttribute("data-pet-yield", yielding > 0);
  };
}

export function useSceneProgress(el: Ref<HTMLElement | null>) {
  const pet = petYield();
  const progress = ref(0);
  const active = ref(false);
  /** 場景離視窗不到一個半視窗高時變 true（之後不再變回）：素材從這時才開始載入 */
  const near = ref(false);
  const edges = ref({ top: true, bottom: false });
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
    const next = sceneEdges(r.top, r.bottom, window.innerHeight);
    if (next.top !== edges.value.top || next.bottom !== edges.value.bottom) edges.value = next;
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  const listen = (on: boolean) => {
    if (on === active.value) return;
    active.value = on;
    pet(on && !still.value);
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
    pet(active.value && !still.value);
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
    io = new IntersectionObserver((entries) => listen(entries[entries.length - 1].isIntersecting), { rootMargin: "20% 0px" });
    farIo = new IntersectionObserver((entries) => {
      if (!entries[entries.length - 1].isIntersecting) return;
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

  return { progress, active, still, near, edges };
}
