import { afterEach, expect, it } from "vitest";
import { createApp, effectScope, nextTick } from "vue";
import { i18n } from "../src/lib/i18n";
import { coverCrop, rememberedTone, rememberTone, toneFromPixels, useCoverTone } from "../src/lib/cover-tone";
import CoverReveal from "../src/components/CoverReveal.vue";

/** w×h 的 RGBA 圖；fill(x, y) 回傳 sRGB 0–255 灰階 */
function image(w: number, h: number, fill: (x: number, y: number) => number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = fill(x, y), i = (y * w + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return data;
}
/** 相對亮度 L 對應的 sRGB 灰階值 */
const grey = (l: number) => Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055));

afterEach(() => localStorage.clear());

it("classifies the centre band of a covered image by its 5th and 95th luminance percentiles", () => {
  expect(toneFromPixels(image(48, 64, () => 20), 48, 64)).toBe("dark");
  expect(toneFromPixels(image(48, 64, () => 245), 48, 64)).toBe("light");
  // sRGB 128 ≈ 0.22 linear luminance: still dark enough for white text on the dark glass.
  expect(toneFromPixels(image(48, 64, () => 128), 48, 64)).toBe("dark");
  // Half black, half white across the caption band: neither glass alone is safe.
  expect(toneFromPixels(image(48, 64, (x) => (x < 24 ? 0 : 255)), 48, 64)).toBeNull();
});

it("uses the spec thresholds in linear light, not raw sRGB values", () => {
  expect(toneFromPixels(image(48, 64, () => grey(0.44)), 48, 64)).toBe("dark");
  expect(toneFromPixels(image(48, 64, () => grey(0.47)), 48, 64)).toBe("light");
  // Bright overall but a dark patch under the caption keeps p5 below 0.10.
  expect(toneFromPixels(image(48, 64, (x) => (x < 20 ? grey(0.02) : grey(0.8))), 48, 64)).toBeNull();
});

it("ignores pixels outside the caption band", () => {
  // Black top and bottom thirds, white middle band: the caption sits on white.
  expect(toneFromPixels(image(48, 64, (_, y) => (y > 18 && y < 46 ? 255 : 0)), 48, 64)).toBe("light");
});

it("crops the source the way object-fit: cover does before sampling", () => {
  expect(coverCrop(300, 400, 3, 4)).toEqual({ sx: 0, sy: 0, sw: 300, sh: 400 });
  expect(coverCrop(800, 400, 3, 4)).toEqual({ sx: 250, sy: 0, sw: 300, sh: 400 });
  expect(coverCrop(300, 800, 3, 4)).toEqual({ sx: 0, sy: 200, sw: 300, sh: 400 });
});

it("remembers the tone per cover address across visits", () => {
  expect(rememberedTone("https://fixture.test/a.webp")).toBeUndefined();
  rememberTone("https://fixture.test/a.webp", "light");
  rememberTone("https://fixture.test/b.webp", null);
  expect(rememberedTone("https://fixture.test/a.webp")).toBe("light");
  expect(rememberedTone("https://fixture.test/b.webp")).toBeNull();
});

it("picks up a tone another tile already sampled for the same cover", () => {
  const url = "https://fixture.test/shared.webp";
  const scope = effectScope();
  scope.run(() => {
    const first = useCoverTone(() => url);
    expect(first.tone.value).toBeNull();
    // Another tile with the same cover finished sampling first.
    rememberTone(url, "light");
    first.sample({ currentTarget: document.createElement("img") } as unknown as Event);
    expect(first.tone.value).toBe("light");
  });
  scope.stop();
});

it("switches the reveal caption glass by tone and defaults to the deeper glass", async () => {
  for (const [tone, cls] of [["light", "cover-reveal--light"], ["dark", "cover-reveal--dark"], [null, null]] as const) {
    const el = document.createElement("div");
    const app = createApp(CoverReveal, { tone }).use(i18n);
    app.mount(el);
    await nextTick();
    const button = el.querySelector(".cover-reveal")!;
    expect(button.classList.contains("cover-reveal--light")).toBe(cls === "cover-reveal--light");
    expect(button.classList.contains("cover-reveal--dark")).toBe(cls === "cover-reveal--dark");
    app.unmount();
  }
});
