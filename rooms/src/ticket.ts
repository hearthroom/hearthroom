/**
 * 入場券：`到期時間.亂數.簽章`。公開入口先驗簽章，假的、過期的、別間的在門口就擋掉，不會叫醒休眠中的房間；
 * 只能用一次由房間自己記。三段都只有字母、數字、「-」與「_」，才放得進連線的 protocol 標頭。
 */
const encoder = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const FORMAT = /^([0-9a-z]{1,11})\.([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/;
const keyOf = (secret: string) => crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const message = (code: string, exp: string, nonce: string) => encoder.encode(`room-ticket.${code}.${exp}.${nonce}`);

export async function signTicket(secret: string | undefined, code: string, expires: number): Promise<string> {
  if (!secret) throw new Error("ROOM_TICKET_SECRET is not set");
  const exp = expires.toString(36);
  const nonce = crypto.randomUUID().replaceAll("-", "");
  return `${exp}.${nonce}.${b64(new Uint8Array(await crypto.subtle.sign("HMAC", await keyOf(secret), message(code, exp, nonce))))}`;
}

/** 沒設密鑰就一律不放行。 */
export async function checkTicket(secret: string | undefined, code: string, ticket: string, now: number): Promise<boolean> {
  const [, exp, nonce, sig] = FORMAT.exec(ticket) ?? [];
  if (!secret || !sig || parseInt(exp, 36) < now) return false;
  const bytes = Uint8Array.from(atob(sig.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  return crypto.subtle.verify("HMAC", await keyOf(secret), bytes, message(code, exp, nonce));
}
