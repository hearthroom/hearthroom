import { describe, expect, it } from "vitest";
import { sceneEdges, sceneProgress } from "../src/lib/use-scene-progress";

describe("pinned scene measurement", () => {
  it("runs from 0 when the scene reaches the top to 1 when its end reaches the bottom", () => {
    expect(sceneProgress(200, 5000, 800)).toBe(0);
    expect(sceneProgress(-2100, 5000, 800)).toBe(0.5);
    expect(sceneProgress(-9000, 5000, 800)).toBe(1);
  });

  it("treats a scene no taller than the window as finished instead of dividing by zero", () => {
    expect(sceneProgress(0, 800, 800)).toBe(1);
    expect(sceneProgress(-10, 700, 800)).toBe(1);
  });

  it("fades the top edge while entering, the bottom edge while leaving, neither while pinned", () => {
    expect(sceneEdges(300, 5300, 800)).toEqual({ top: true, bottom: false });
    expect(sceneEdges(-1000, 4000, 800)).toEqual({ top: false, bottom: false });
    expect(sceneEdges(-4500, 500, 800)).toEqual({ top: false, bottom: true });
  });
});
