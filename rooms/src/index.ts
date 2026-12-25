/** 房間服務的公開入口只有一個：帶一次性入場券的 WebSocket。其他一律 404。 */
import { ticketOf, type Env } from "./room";
import { checkTicket } from "./ticket";
export { Room } from "./room";

export default {
  async fetch(request, env) {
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
