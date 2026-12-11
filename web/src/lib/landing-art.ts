/**
 * 介紹頁素材的網址（web/public/landing，由 scripts/landing-assets.mjs 產生）。
 * 每張圖有寬、窄兩份；CSS 以 --art（寬）與 --art-m（窄，容器寬 ≤ 760 時用）兩個變數取用。
 */
export const ART_WIDTHS = {
  "hero-play": [864, 540],
  "hero-create": [864, 540],
  "p-cover": [864, 540],
  "p-scene-1": [1344, 800],
  "p-scene-2": [1344, 800],
  "p-map": [960, 640],
  "p-roster": [768, 768],
  "world-1": [1344, 800],
  "world-2": [1344, 800],
  "world-3": [1344, 800],
  "world-4": [1344, 800],
  "world-5": [1344, 800],
  "world-6": [1344, 800],
} as const;

export type ArtName = keyof typeof ART_WIDTHS;

export const artUrl = (name: ArtName, narrow = false) => `/landing/${name}-${ART_WIDTHS[name][narrow ? 1 : 0]}.webp`;

/** 綁在元素 style 上：on 為 false（還沒靠近視窗）時不給網址，圖不會提早下載 */
export function artVars(name: ArtName, on = true): Record<string, string> {
  if (!on) return {};
  return { "--art": `url(${artUrl(name)})`, "--art-m": `url(${artUrl(name, true)})` };
}

/** 對話時的大立繪（去背單張） */
export const portraitUrl = (n: number) => `/landing/roster-${String(n).padStart(2, "0")}-432.webp`;
