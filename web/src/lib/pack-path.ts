/*
 * 「回哪一頁」放在 # 裡要經過 vue-router：它會把 # 解碼再原樣放回，%26 變回 &，查詢字串就被切斷。
 * 所以用 base64url 包起來（只含 [A-Za-z0-9_-]，怎麼解碼都不變）。
 */
export const packPath = (path: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(path))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export function unpackPath(raw: string | null): string | null {
  if (!raw) return null;
  try { return new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))); }
  catch { return null; }
}
