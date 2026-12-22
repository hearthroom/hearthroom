import { ARKOLINK_OPEN_API } from './providers';
import type { Env } from './types';

/**
 * 卡片的顯示資產（規則、樣式、開場網頁）由本站代讀：Worker 帶一把只存在兩端伺服器的憑證。
 * 瀏覽器看不到憑證，使用者的 token 也不能代替它。
 * 沒設憑證的站（自架、本機、測試）完全不帶這兩個標頭，行為跟以前一樣。
 */
const CARD_ASSET_PATH = /^\/open\/v1\/role\/author-asset\/(?:serve|opening)$/;
export const CARD_ASSET_HEADERS = ['X-Arkolink-Card-Asset-Key', 'X-Arkolink-Card-Asset-Reader', 'X-Arkolink-Card-Asset-Site'] as const;

/** 上游照解碼後的路徑選端點，這裡也要一樣，否則編碼過的同一支端點會漏帶憑證。 */
export function isCardAssetRead(path: string): boolean {
  try { return CARD_ASSET_PATH.test(decodeURIComponent(path)); } catch { return false; }
}

/**
 * 只供上游記數，不影響給不給：server 是本站後端自己要讀；browser 是瀏覽器在本站頁面上發的；
 * 其餘是 other（程式，或不送 Sec-Fetch-Site 的舊瀏覽器）。這個標頭可以偽造，不能當授權。
 */
export const readerKind = (request: Request): 'browser' | 'other' =>
  request.headers.get('Sec-Fetch-Site') === 'same-origin' ? 'browser' : 'other';

/** 憑證只送往現行的正式上游；設定退回舊上游或別的位址時一律不帶。site 是哪個正式網域（本站後端自己讀時沒有），一樣只供記數。 */
export function cardAssetHeaders(env: Env, reader: 'browser' | 'other' | 'server', target: string, site?: string): Record<string, string> {
  return env.ARKOLINK_CARD_ASSET_KEY && new URL(target).origin === ARKOLINK_OPEN_API
    ? { [CARD_ASSET_HEADERS[0]]: env.ARKOLINK_CARD_ASSET_KEY, [CARD_ASSET_HEADERS[1]]: reader, ...(site ? { [CARD_ASSET_HEADERS[2]]: site } : {}) } : {};
}
