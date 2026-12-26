/** 跟計費伺服器互相呼叫的簽章：`t=<秒>,v1=<HMAC-SHA256(密鑰, "<秒>.<原文>")>`。主站與房間服務共用。 */
const encoder = new TextEncoder();
const keyOf = (secret: string, use: "sign" | "verify") => crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [use]);
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const HEADER = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;
export const SIGNATURE = "Harbor-Signature";
/** 兩邊時鐘最多差幾秒。 */
const SKEW_SECONDS = 300;

export async function signBody(secret: string, raw: string, now: number): Promise<string> {
  const t = Math.floor(now / 1000);
  return `t=${t},v1=${hex(new Uint8Array(await crypto.subtle.sign("HMAC", await keyOf(secret, "sign"), encoder.encode(`${t}.${raw}`))))}`;
}
/** secrets：逗號隔開，換密鑰時新舊並存。沒設就一律不收。 */
export async function checkBody(secrets: string | undefined, header: string | null, raw: string, now: number): Promise<boolean> {
  const [, t, v1] = HEADER.exec(header ?? "") ?? [];
  if (!v1 || Math.abs(Math.floor(now / 1000) - Number(t)) > SKEW_SECONDS) return false;
  const signature = Uint8Array.from(v1.match(/../g)!, (b) => parseInt(b, 16));
  for (const secret of (secrets ?? "").split(",").map((s) => s.trim()).filter(Boolean)) if (await crypto.subtle.verify("HMAC", await keyOf(secret, "verify"), signature, encoder.encode(`${t}.${raw}`))) return true;
  return false;
}
