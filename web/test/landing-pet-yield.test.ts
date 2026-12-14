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
