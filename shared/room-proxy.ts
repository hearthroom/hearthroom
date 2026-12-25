import { API_PROXY_PREFIX } from "./api-proxy";

export const ROOM_CODE_RE = /^[A-HJ-NP-Z2-9]{10}$/;

/** 傳入 10 碼房間邀請碼，回傳該房專用的 API 代理前綴（`/arkolink-api/rooms/<CODE>`）；格式不符回 null。 */
export function roomApiProxyBase(roomCode: string): string | null {
  const code = roomCode.trim().toUpperCase();
  return ROOM_CODE_RE.test(code) ? `${API_PROXY_PREFIX}/rooms/${code}` : null;
}
