/** 凍結分頁量測用的頁面：以主控者身分進房。freeze.mjs 開它。 */
import { createRoomApi, roomError } from "../../stage/src/common/room";
import { createRoomSocket } from "../../stage/src/common/room-socket";
const socket = createRoomSocket({
  pending: () => null, link: () => null, panel: () => false, next: async () => { throw new Error("not measured"); },
  async enter(request, resume) {
    const res = await fetch("/dev/enter", { method: "POST", body: JSON.stringify({ account: "chrome", name: "chrome", resume, ..."create" in request ? { create: request.create } : { code: request.join.code } }) }).catch(() => { throw roomError("NETWORK"); });
    const body = await res.json();
    if (!res.ok) throw roomError(body.code);
    return { ...body, url: body.url.replace(/^wss?:\/\/[^/]+/, (globalThis as unknown as { WS: string }).WS) };
  },
});
const log: unknown[] = [];
const room = createRoomApi(socket, (event, payload) => { log.push([Date.now(), event, (payload as { connection?: string }).connection ?? null]); });
Object.assign(globalThis, { room, socket, log });
