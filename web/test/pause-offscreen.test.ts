import { describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, withDirectives } from "vue";

describe("v-pause-offscreen", () => {
  it("只觀察會動的元素；捲出畫面加 is-offscreen，回來拿掉，不動了就停止觀察", async () => {
    let cb: IntersectionObserverCallback = () => undefined;
    const observe = vi.fn(), unobserve = vi.fn();
    vi.stubGlobal("IntersectionObserver", class { constructor(c: IntersectionObserverCallback) { cb = c; } observe = observe; unobserve = unobserve; disconnect() {} });
    vi.resetModules();
    const { vPauseOffscreen } = await import("@/lib/pause-offscreen");
    const moves = ref(false);
    const root = document.createElement("div");
    const app = createApp({ setup: () => () => withDirectives(h("span", { class: "n" }), [[vPauseOffscreen, moves.value]]) });
    app.mount(root);
    const el = root.querySelector(".n")!;
    expect(observe).not.toHaveBeenCalled();
    moves.value = true; await nextTick();
    expect(observe).toHaveBeenCalledWith(el);
    cb([{ target: el, isIntersecting: false } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
    expect(el.classList.contains("is-offscreen")).toBe(true);
    cb([{ target: el, isIntersecting: true } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
    expect(el.classList.contains("is-offscreen")).toBe(false);
    cb([{ target: el, isIntersecting: false } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
    moves.value = false; await nextTick();
    expect(unobserve).toHaveBeenCalledWith(el);
    expect(el.classList.contains("is-offscreen")).toBe(false);
    app.unmount(); vi.unstubAllGlobals();
  });
});
