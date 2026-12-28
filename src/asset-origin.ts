import { LEGACY_ASSET_HOST } from './shortcut';

/**
 * 同一個素材儲存桶的兩個公開網域：舊素材網域與新網域（assets.arkolink.com）。
 * 只做精確 https:// 主機名前綴互換，不改動路徑、參數、片段或其他網域；
 * 專供指紋正規化與雙網域過渡期比對，不改寫儲存內容。
 */
export const LEGACY_ASSET_ORIGIN = `https://${LEGACY_ASSET_HOST}/`;
export const CANONICAL_ASSET_ORIGIN = 'https://assets.arkolink.com/';

export function canonicalAssetUrl(url: string): string {
  return url.startsWith(LEGACY_ASSET_ORIGIN)
    ? CANONICAL_ASSET_ORIGIN + url.slice(LEGACY_ASSET_ORIGIN.length)
    : url;
}

export function legacyAssetUrl(url: string): string {
  return url.startsWith(CANONICAL_ASSET_ORIGIN)
    ? LEGACY_ASSET_ORIGIN + url.slice(CANONICAL_ASSET_ORIGIN.length)
    : url;
}

export function hasBucketAssetOrigin(url: string): boolean {
  return url.startsWith(CANONICAL_ASSET_ORIGIN) || url.startsWith(LEGACY_ASSET_ORIGIN);
}
