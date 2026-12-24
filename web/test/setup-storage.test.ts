import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, ref, type App } from "vue";
import { createMonotonicNow } from "./setup-storage";

describe("monotonic Date.now for Vue event delegation", () => {
  let app: App | undefined;
  let root: HTMLElement | undefined;

  afterEach(() => {
    app?.unmount();
    root?.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps advancing with performance.now even when wall clock steps backwards", () => {
    let wall = 1_700_000_000_000;
    let mono = 100;
    const now = createMonotonicNow(() => wall, () => mono);
    expect(now()).toBe(1_700_000_000_000);
    wall -= 500;
    mono += 15;
    expect(now()).toBe(1_700_000_000_015);
  });

  it("delivers child @click after ancestor @click.capture even when wall clock steps backwards", () => {
    let wall = 1_700_000_000_000;
    let mono = 100;
    const now = createMonotonicNow(() => wall, () => mono);
    vi.spyOn(Date, "now").mockImplementation(now);

    const captured = ref(0);
    const clicked = ref(0);
    root = document.createElement("div");
    document.body.appendChild(root);
    app = createApp({
      template: `<div @click.capture="onCapture"><button type="button" @click="onClick">go</button></div>`,
      setup: () => ({
        onCapture: () => { captured.value++; },
        onClick: () => { clicked.value++; },
      }),
    });
    app.mount(root);

    // Simulate a 200ms CLOCK_REALTIME backward step after 10ms of monotonic time.
    wall -= 200;
    mono += 10;
    root.querySelector("button")!.click();

    expect(captured.value).toBe(1);
    expect(clicked.value).toBe(1);
  });

  it("still lets vi.useFakeTimers and vi.setSystemTime control Date.now", () => {
    const fixed = Date.parse("2026-12-24T00:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(fixed);
    expect(Date.now()).toBe(fixed);
  });
});
