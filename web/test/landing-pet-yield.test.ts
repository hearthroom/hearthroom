import { afterEach, describe, expect, it } from "vitest";
import { petYield } from "../src/lib/use-scene-progress";

const marked = () => document.documentElement.hasAttribute("data-pet-yield");
afterEach(() => document.documentElement.removeAttribute("data-pet-yield"));

describe("desk pet gives way while a pinned scene is on screen (ui.md §9)", () => {
  it("marks the page while either scene is showing and clears once both have left", () => {
    const play = petYield();
    const make = petYield();
    play(true);
    expect(marked()).toBe(true);
    make(true);
    play(false);
    expect(marked()).toBe(true);
    make(false);
    expect(marked()).toBe(false);
  });

  it("counts each scene once however often it reports", () => {
    const play = petYield();
    play(true);
    play(true);
    play(false);
    expect(marked()).toBe(false);
    play(false);
    expect(marked()).toBe(false);
  });
});

describe("desk pet gives way under reduced motion too (PM 12/14: she must not cover scene text or buttons)", () => {
  it("marks the page while an unpinned, reduced-motion scene is on screen", async () => {
    const { createApp, defineComponent, h, nextTick, ref } = await import("vue");
    const { useSceneProgress } = await import("../src/lib/use-scene-progress");
    const { vi } = await import("vitest");
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    // 沒有 IntersectionObserver 時場景直接當作在畫面上
    vi.stubGlobal("IntersectionObserver", undefined);
    const Scene = defineComponent({ setup() { const el = ref<HTMLElement | null>(null); const s = useSceneProgress(el); return () => h("section", { ref: el }, String(s.still.value)); } });
    const host = document.createElement("div");
    document.body.append(host);
    const app = createApp(Scene);
    app.mount(host);
    await nextTick();
    expect(host.textContent).toBe("true");
    expect(marked()).toBe(true);
    app.unmount();
    host.remove();
    expect(marked()).toBe(false);
    vi.unstubAllGlobals();
  });
});
