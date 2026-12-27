/** 告訴這個網址的其他分頁：剛才登出（或斷開某個連結）了。接的人在 lib/managed-auth。 */
export const AUTH_CHANGE_KEY = "hearthroom.auth.change";
export function noteAuthChange(action: "logout" | "disconnect", provider?: string): void {
  try { localStorage.setItem(AUTH_CHANGE_KEY, JSON.stringify({ action, provider, nonce: crypto.randomUUID() })); } catch { /* Storage-disabled browsers keep the server-side fence. */ }
}
export const noteSignOut = (): void => noteAuthChange("logout");
