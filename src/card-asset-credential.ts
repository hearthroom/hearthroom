import type { Env } from './types';

/**
 * 卡片的顯示資產（規則、樣式、開場網頁）由本站代讀：Worker 帶一把只存在兩端伺服器的憑證。
 * 瀏覽器看不到憑證，使用者的 token 也不能代替它。
 * 沒設憑證的站（自架、本機、測試）完全不帶這兩個標頭，行為跟以前一樣。
 */
const CARD_ASSET_PATH = /^\/open\/v1\/role\/author-asset\/(?:serve|opening)$/;

export const isCardAssetRead = (path: string): boolean => CARD_ASSET_PATH.test(path);

/**
 * 只供上游記數，不影響給不給：server 是本站後端自己要讀；browser 是瀏覽器在本站頁面上發的；
 * 其餘是 other（程式，或不送 Sec-Fetch-Site 的舊瀏覽器）。這個標頭可以偽造，不能當授權。
 */
export const readerKind = (request: Request): 'browser' | 'other' =>
  request.headers.get('Sec-Fetch-Site') === 'same-origin' ? 'browser' : 'other';

export function cardAssetHeaders(env: Env, reader: 'browser' | 'other' | 'server'): Record<string, string> {
  return env.ARKOLINK_CARD_ASSET_KEY
    ? { 'X-Arkolink-Card-Asset-Key': env.ARKOLINK_CARD_ASSET_KEY, 'X-Arkolink-Card-Asset-Reader': reader } : {};
}
