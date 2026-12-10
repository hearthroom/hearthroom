import { ref, watch } from "vue";

/**
 * 被遮的敏感封面上，「敏感內容／顯示」提示框要用哪一種玻璃（規格：docs studio/tasks/2026-12-01-sensitive-cover-mask/ui.md「定稿規格」）。
 * - dark：框後夠暗，深色玻璃＋白字；
 * - light：框後夠亮，淺色玻璃＋深字；
 * - null：一半黑一半白這類混合圖，或讀不到像素，用加深玻璃＋白字（在純白底上也有約 4.7:1）。
 *
 * 不另存資料、不加請求：拿列表上已經載入的那張模糊靜態縮圖，在瀏覽器裡縮到 64 寬取樣。
 * 縮圖沒有 CORS 標頭，所以只有在主網域（和縮圖同源）讀得到像素；其他網域、本機開發一律 null。
 * 千萬別為了取樣在顯示用的 <img> 加 crossorigin：沒有 CORS 標頭時整張封面會載不出來。
 */
export type CoverTone = "light" | "dark" | null;

/** 框後亮度上限（白字在深色玻璃後仍有 4.5:1 的是 0.66，留餘裕）與下限（深字在淺色玻璃後仍有 4.5:1 的是 0.03） */
const DARK_MAX = 0.45;
const LIGHT_MIN = 0.1;
/** 取樣寬度：與畫面上的模糊一致，模糊半徑取寬度的 3.5% */
const SAMPLE_WIDTH = 64;
const BLUR = 0.035;

const linear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** 一維 box blur，三次近似高斯；邊界取最近的像素 */
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return src;
  let a: Float32Array = src, b: Float32Array = new Float32Array(src.length);
  const pass = (from: Float32Array, to: Float32Array, horizontal: boolean) => {
    const n = horizontal ? w : h, lines = horizontal ? h : w;
    for (let line = 0; line < lines; line++) for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) {
        const j = Math.min(n - 1, Math.max(0, i + k));
        sum += from[horizontal ? line * w + j : j * w + line];
      }
      to[horizontal ? line * w + i : i * w + line] = sum / (2 * r + 1);
    }
  };
  for (let round = 0; round < 3; round++) {
    pass(a, b, true); [a, b] = [b, a];
    pass(a, b, false); [a, b] = [b, a];
  }
  return a;
}

/**
 * 封面可見部分（已照 object-fit: cover 裁好）縮成 w×h 的 RGBA，回傳提示框該用的玻璃。
 * 只看提示框壓著的中央 70% 寬 × 30% 高，取相對亮度的第 5、第 95 百分位。
 */
export function toneFromPixels(data: Uint8ClampedArray, w: number, h: number): CoverTone {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < lum.length; i++) {
    lum[i] = 0.2126 * linear(data[i * 4]) + 0.7152 * linear(data[i * 4 + 1]) + 0.0722 * linear(data[i * 4 + 2]);
  }
  const sigma = BLUR * w;
  const blurred = boxBlur(lum, w, h, Math.round((Math.sqrt((12 * sigma * sigma) / 3 + 1) - 1) / 2));
  const x0 = Math.floor(w * 0.15), x1 = Math.ceil(w * 0.85), y0 = Math.floor(h * 0.35), y1 = Math.ceil(h * 0.65);
  const band: number[] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) band.push(blurred[y * w + x]);
  if (!band.length) return null;
  band.sort((p, q) => p - q);
  const p5 = band[Math.floor(0.05 * (band.length - 1))], p95 = band[Math.ceil(0.95 * (band.length - 1))];
  if (p95 <= DARK_MAX) return "dark";
  if (p5 >= LIGHT_MIN) return "light";
  return null;
}

/** 原圖 nw×nh 以 object-fit: cover 放進 boxW:boxH 的框時，看得到的那一塊 */
export function coverCrop(nw: number, nh: number, boxW: number, boxH: number) {
  const scale = Math.max(boxW / nw, boxH / nh);
  const sw = Math.round(boxW / scale), sh = Math.round(boxH / scale);
  return { sx: Math.round((nw - sw) / 2), sy: Math.round((nh - sh) / 2), sw, sh };
}

/** 讀得到像素就回傳三態；讀不到（跨網域、沒有 canvas）回 undefined，不記住 */
function sampleImage(img: HTMLImageElement): CoverTone | undefined {
  const nw = img.naturalWidth, nh = img.naturalHeight;
  if (!nw || !nh) return undefined;
  const boxW = img.clientWidth || 3, boxH = img.clientHeight || 4;
  const crop = coverCrop(nw, nh, boxW, boxH);
  const w = Math.max(1, Math.min(SAMPLE_WIDTH, crop.sw)), h = Math.max(1, Math.round((w * boxH) / boxW));
  try {
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return undefined;
    ctx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, w, h);
    return toneFromPixels(ctx.getImageData(0, 0, w, h).data, w, h);
  } catch {
    // 跨網域讀不到像素：這個網域上每張封面都一樣，之後不再白畫
    pixelsBlocked = true;
    return undefined;
  }
}
let pixelsBlocked = false;

/** 以封面網址為鍵記在 localStorage：下次進站不用先閃一下加深玻璃再換。換圖網址就變，自然重算 */
const STORE_KEY = "hearthroom:cover-tone";
const STORE_MAX = 400;
const STORED = { light: "light", dark: "dark", mixed: null } as const;
let memory: Map<string, keyof typeof STORED> | undefined;

function load(): Map<string, keyof typeof STORED> {
  if (memory) return memory;
  memory = new Map();
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, string>;
    for (const [url, value] of Object.entries(raw)) if (value in STORED) memory.set(url, value as keyof typeof STORED);
  } catch { /* 讀不到就當沒記過 */ }
  return memory;
}

/** 記過的結果；null＝記過、是混合圖；undefined＝沒記過 */
export function rememberedTone(url: string): CoverTone | undefined {
  const value = load().get(url);
  return value ? STORED[value] : undefined;
}

export function rememberTone(url: string, tone: CoverTone) {
  const map = load();
  map.delete(url);
  map.set(url, tone ?? "mixed");
  while (map.size > STORE_MAX) map.delete(map.keys().next().value!);
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(map)));
  } catch { /* 存不了下次再算 */ }
}

/** 測試用：清掉記憶體裡的快取，讓下一次從 localStorage 重讀 */
export function forgetToneCache() {
  memory = undefined;
}

const idle = (fn: () => void) =>
  typeof requestIdleCallback === "function" ? requestIdleCallback(fn, { timeout: 500 }) : setTimeout(fn, 50);

/**
 * 給有遮罩的封面用：tone 一開始是記過的結果或 null（加深玻璃），
 * 封面 <img> 載入後在瀏覽器空閒時取樣一次，算出來就換玻璃，不加動畫。
 */
export function useCoverTone(src: () => string) {
  const tone = ref<CoverTone>(rememberedTone(src()) ?? null);
  watch(src, (url) => { tone.value = rememberedTone(url) ?? null; });
  function sample(event: Event) {
    const img = event.currentTarget as HTMLImageElement | null;
    const url = src();
    if (!img || !url || pixelsBlocked) return;
    // 同一張封面另一張卡已經算好了：直接用，兩張卡的玻璃才會一致
    const known = rememberedTone(url);
    if (known !== undefined) { tone.value = known; return; }
    idle(() => {
      if (src() !== url || !img.isConnected) return;
      const result = sampleImage(img);
      if (result === undefined) return;
      rememberTone(url, result);
      tone.value = result;
    });
  }
  return { tone, sample };
}
