/**
 * 只給本機與量測用的入口（wrangler.dev.toml）：代替主站驗身分的那一步，正式部署不包含這支。
 * 身分直接相信請求裡寫的，所以絕對不能部署。
 */
import rooms from "./index";
import { newRoomCode, Room as BaseRoom, type EnterRequest, type Env } from "./room";

/** 量測：放在模組層，房間休眠再醒來也還在。woken 是物件被重新建立的次數，等於休眠過幾次加一。 */
const counters = new Map<string, { woken: number; requests: number; messages: number; alarms: number; rowsWritten: number; rowsRead: number; busyMs: number }>();
const blank = () => ({ woken: 0, requests: 0, messages: 0, alarms: 0, rowsWritten: 0, rowsRead: 0, busyMs: 0 });
export class Room extends BaseRoom {
  private get count() { const k = this.ctx.id.toString(); let c = counters.get(k); if (!c) counters.set(k, c = blank()); return c; }
  constructor(ctx: DurableObjectState, env: Env) { super(ctx, env); this.count.woken += 1; }
  protected exec<T extends Record<string, SqlStorageValue>>(query: string, ...args: SqlStorageValue[]): T[] {
    const cursor = this.ctx.storage.sql.exec<T>(query, ...args);
    const rows = cursor.toArray();
    this.count.rowsWritten += cursor.rowsWritten; this.count.rowsRead += cursor.rowsRead;
    return rows;
  }
  private async timed<T>(run: () => Promise<T>): Promise<T> { const from = performance.now(); try { return await run(); } finally { this.count.busyMs += performance.now() - from; } }
  async enter(...args: Parameters<BaseRoom["enter"]>) { this.count.requests += 1; return this.timed(() => super.enter(...args)); }
  async fetch(request: Request) { this.count.requests += 1; return this.timed(() => super.fetch(request)); }
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    this.count.messages += 1;
    if (message === "crash") throw new Error("crash on purpose");
    if (message === "reset") this.ctx.abort("reset on purpose");
    return this.timed(() => super.webSocketMessage(ws, message));
  }
  async alarm() { this.count.alarms += 1; return this.timed(() => super.alarm()); }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/dev/stats") return Response.json(counters.get(env.ROOMS.idFromName(url.searchParams.get("code") ?? "").toString()) ?? blank());
    if (url.pathname !== "/dev/enter" && url.pathname !== "/dev/next") return rooms.fetch(request as never, env);
    const body = await request.json<{ account: string; accountNumId?: number; name: string; version?: string; create?: unknown; keepDays?: number; code?: string; spectator?: boolean; resume?: number; mutes?: string[]; options?: unknown }>();
    if (url.pathname === "/dev/next") {
      const made = await env.ROOMS.get(env.ROOMS.idFromName(body.code ?? "")).next({ accountKey: body.account, name: body.name, avatarUrl: "", mutes: body.mutes }, body.options ?? null, { code: newRoomCode(), version: body.version ?? "1", ...(body.keepDays ? { keepDays: body.keepDays } : {}) });
      return Response.json(made, { status: made.ok ? 200 : 409 });
    }
    const code = body.create ? newRoomCode() : body.code ?? "";
    const enter: EnterRequest = body.create ? { create: body.create, ...(body.keepDays ? { keepDays: body.keepDays } : {}) } : { join: { spectator: !!body.spectator, resume: body.resume } };
    const result = await env.ROOMS.get(env.ROOMS.idFromName(code)).enter(code, body.version ?? "1", { accountKey: body.account, name: body.name, avatarUrl: "", mutes: body.mutes, accountNumId: body.accountNumId }, enter);
    return Response.json(result.ok ? { code, ticket: result.ticket, page: result.page, url: `${url.origin.replace(/^http/, "ws")}/r/${code}` } : result, { status: result.ok ? 200 : 409 });
  },
} satisfies ExportedHandler<Env>;
