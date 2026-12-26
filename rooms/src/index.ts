/** 房間服務的公開入口只有兩個：帶一次性入場券的 WebSocket，與計費伺服器簽過章的 POST /billing。其他一律 404。 */
import { checkBody, SIGNATURE } from "../../shared/harbor-signature";
import { record } from "./billing";
import { ticketOf, type Env } from "./room";
import { checkTicket } from "./ticket";
export { Room } from "./room";

/** 一份結果最多 256 KB，寫成 JSON 後最多變成六倍。 */
const BILLING_MAX = 2 * 1024 * 1024;
/** 邊讀邊算位元組數，超過就立刻停讀並回 null，避免沒有或偽造 Content-Length 的串流撐爆記憶體。 */
async function readLimited(request: Request, max: number): Promise<string | null> {
  if (Number(request.headers.get("Content-Length") ?? 0) > max) {
    await request.body?.cancel().catch(() => {});
    return null;
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      bytes += value.byteLength;
      if (bytes > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}
/** 驗過簽章才看內容、才叫醒房間。 */
async function billing(request: Request, env: Env): Promise<Response> {
  const raw = await readLimited(request, BILLING_MAX);
  if (raw === null) {
    env.ROOM_EVENTS?.writeDataPoint({ indexes: ["billing"], blobs: ["billing", "too_large"], doubles: [1] });
    return new Response(null, { status: 413 });
  }
  if (!(await checkBody(env.BILLING_INBOUND_SECRETS, request.headers.get(SIGNATURE), raw, Date.now()))) return new Response(null, { status: 401 });
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { /* 看不懂 */ }
  if (!record(body) || typeof body.roomId !== "string") return new Response(null, { status: 400 });
  let id: DurableObjectId;
  try { id = env.ROOMS.idFromString(body.roomId); } catch { return new Response(null, { status: 400 }); }
  const answer = await env.ROOMS.get(id).billing(body);
  return answer ? Response.json(answer) : new Response(null, { status: 400 });
}

export default {
  async fetch(request, env) {
    if (request.method === "POST" && env.BILLING_INBOUND_SECRETS && new URL(request.url).pathname === "/billing") return billing(request, env);
    const code = /^\/r\/([A-HJ-NP-Z2-9]{10})$/.exec(new URL(request.url).pathname)?.[1];
    const ticket = ticketOf(request);
    if (!code || !ticket || !(await checkTicket(env.ROOM_TICKET_SECRET, code, ticket, Date.now()))) return new Response(null, { status: 404 });
    if (env.ROOM_DIALS && !(await env.ROOM_DIALS.limit({ key: ticket })).success) {
      env.ROOM_EVENTS?.writeDataPoint({ indexes: ["dial"], blobs: ["dial", "limited"], doubles: [1] });
      return new Response(null, { status: 429 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
  },
} satisfies ExportedHandler<Env>;
