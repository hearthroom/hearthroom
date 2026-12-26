/**
 * 房間裡的名字與頭像。房間會把這兩樣送給其他人與卡片，所以不能從中查到是站上的誰：
 * 站上頭像的網址帶著個人代稱，沒取過名字的人暱稱就是代稱。
 */
import { publicAvatar } from "./community-profile";
import { HttpError, type Env } from "./types";

const encoder = new TextEncoder();
const PREFIX = "/v1/room-avatars/";
const KEY = /^([a-z]{8})\/([-a-f0-9]{36}\.(?:webp|gif|png))$/;
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const derive = async (secret: string, use: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(`${use}\n${secret}`)));
const cipher = async (secret: string) => crypto.subtle.importKey("raw", await derive(secret, "room-avatar-key"), "AES-GCM", false, ["encrypt", "decrypt"]);

/** 同一間房裡固定，不同房間不一樣；沒有密鑰的人算不出來。 */
async function mark(secret: string, use: string, roomId: string, of: string): Promise<Uint8Array> {
  const mac = await crypto.subtle.importKey("raw", await derive(secret, use), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", mac, encoder.encode(`${roomId}\n${of}`)));
}
/** 沒取過名字的人：加上四位數字，一間房裡有好幾位時才分得出誰是誰。 */
async function guest(secret: string | undefined, roomId: string, memberId: string): Promise<string> {
  if (!secret) return "Player";
  const [a, b] = await mark(secret, "room-guest-name", roomId, memberId);
  return `Player ${1000 + ((a! << 8) | b!) % 9000}`;
}

/**
 * 同一個人在同一間房永遠是同一個網址：每次進房都換的話，重新整理會被當成換了頭像而通知大家，等於說他剛回來。
 * 不同房間不一樣，不能拿來認出是同一個人。
 */
async function seal(secret: string, roomId: string, avatarKey: string): Promise<string> {
  const iv = (await mark(secret, "room-avatar-iv", roomId, avatarKey)).slice(0, 12);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await cipher(secret), encoder.encode(avatarKey)));
  return b64(new Uint8Array([...iv, ...sealed]));
}

/** 沒設密鑰、或頭像不是存在本站的：不給頭像，不把原本的網址送出去。 */
export async function roomFace(env: Env, memberId: string, roomId: string): Promise<{ name: string; avatarUrl: string }> {
  const row = await env.DB.prepare("SELECT handle, display_name, avatar_key FROM members WHERE id = ?").bind(memberId).first<{ handle: string; display_name: string | null; avatar_key: string }>();
  const name = row?.display_name?.trim();
  return {
    name: name && name !== row!.handle ? name : await guest(env.ROOM_AVATAR_SECRET, roomId, memberId),
    avatarUrl: env.ROOM_AVATAR_SECRET && row && KEY.test(row.avatar_key) ? PREFIX + await seal(env.ROOM_AVATAR_SECRET, roomId, row.avatar_key) : "",
  };
}

export async function roomAvatar(env: Env, ctx: Pick<ExecutionContext, "waitUntil">, url: string, token: string): Promise<Response> {
  let key: RegExpExecArray | null = null;
  if (env.ROOM_AVATAR_SECRET && /^[A-Za-z0-9_-]{40,200}$/.test(token)) try {
    const bytes = Uint8Array.from(atob(token.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    key = KEY.exec(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, await cipher(env.ROOM_AVATAR_SECRET), bytes.slice(12))));
  } catch { /* 不是我們發的 */ }
  if (!key) throw new HttpError(404, "avatar not found");
  return publicAvatar(env, ctx, url, key[1], key[2]);
}
