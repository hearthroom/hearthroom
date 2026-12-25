/** 房間服務的公開入口只有一個：帶一次性入場券的 WebSocket。其他一律 404。 */
import type { Env } from "./room";
export { Room } from "./room";

export default {
  async fetch(request, env) {
    const code = /^\/r\/([A-HJ-NP-Z2-9]{10})$/.exec(new URL(request.url).pathname)?.[1];
    if (!code || request.headers.get("Upgrade") !== "websocket") return new Response(null, { status: 404 });
    return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
  },
} satisfies ExportedHandler<Env>;
