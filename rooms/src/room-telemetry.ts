/**
 * 房間端（Durable Object）對主站的內部遙測回報器（選項 B）。
 *
 * 設計契約（D-20261225 / alerts-and-drill-plan.md）：
 * - 只透過具名 WorkerEntrypoint Service Binding（SITE_TELEMETRY.recordRoomSignals）回報，不走公開 HTTP。
 * - 只送固定白名單內的事件名、結果名與正整數計數；絕不送房間碼、成員編號、帳號或任何對話內容。
 * - 同一間房內、每一組 `(event, outcome)` 每分鐘最多送出一次（領先邊立即送第一筆，視窗內累算於記憶體，
 *   不設 setTimeout / setInterval / DO alarm，絕不叫醒休眠中的房間）。
 * - 完全盡力回報（best-effort）：綁定缺失、主站仍是舊版沒有該方法、或呼叫同步／非同步丟錯，一律吞掉，絕不影響房間。
 * - 雙向部署相容：首班房間先部署時沒有 SITE_TELEMETRY 綁定，照常執行；主站上完 RoomTelemetryEntrypoint 後，
 *   房間第二班加上綁定即開始回報。
 */

/** 與 `rooms/src/room.ts` 的 `mark(event, outcome)` 完全對齊。 */
export type RoomMarkEvent = "enter" | "next" | "resume" | "message" | "lead" | "text" | "ai" | "roster";

/** 只有這三類需要回報主站供 Prometheus 告警；enter／next 由主站 room_entry 計數，text、ai、roster 僅留 AE。 */
export type RoomTelemetryEvent = "resume" | "message" | "lead";

export interface RoomTelemetrySignal {
  event: RoomTelemetryEvent;
  outcome: string;
  count: number;
}

export interface SiteTelemetryBinding {
  recordRoomSignals?: (events: RoomTelemetrySignal[]) => Promise<unknown> | unknown;
  /** 主站的 room_ai 開關對這幾位（站內成員編號）是不是都開著。 */
  roomAiOpen?: (people: string[]) => Promise<unknown> | unknown;
}

export interface RoomTelemetryOptions {
  /** 同一間房、同一組 (event, outcome) 的最短回報間隔，預設 60_000 ms（1 分鐘）。 */
  throttleMs?: number;
  /** 可選的 ctx.waitUntil，確保回報不阻塞房間事件處理。 */
  waitUntil?: (promise: Promise<unknown>) => void;
  /** 時鐘來源（測試注入用），預設 Date.now。 */
  now?: () => number;
}

export interface RoomTelemetryReporter {
  /**
   * 供 `Room.mark(event, outcome)` 單行呼叫。
   * 回傳 true 表示本次觸發了對主站的內部 RPC；回傳 false 表示無需回報、已限流或綁定不可用。
   */
  record(event: RoomMarkEvent, outcome: string): boolean;
  /** 檢視尚未送出的記憶體暫存數量（僅供測試驗證限流與不洩漏）。 */
  pendingCount(event: RoomTelemetryEvent, outcome: string): number;
}

const ALLOWED_OUTCOMES: Readonly<Record<RoomTelemetryEvent, readonly string[]>> = {
  resume: ["ok", "refused"],
  message: ["room_unhealthy", "room_message_failed"],
  lead: ["paused"],
};

const DEFAULT_THROTTLE_MS = 60_000;
const MAX_SIGNAL_COUNT = 10_000;

export function isForwardedRoomTelemetrySignal(
  event: string,
  outcome: string,
): event is RoomTelemetryEvent {
  if (!Object.hasOwn(ALLOWED_OUTCOMES, event)) return false;
  return ALLOWED_OUTCOMES[event as RoomTelemetryEvent].includes(outcome);
}

/**
 * 為單一房間建立記憶體內限流的遙測回報器。
 * 房間休眠醒來後重新建立即可；不寫入 SQLite、不排任何計時器或鬧鐘。
 */
export function createRoomTelemetryReporter(
  binding: SiteTelemetryBinding | undefined | null,
  options: RoomTelemetryOptions = {},
): RoomTelemetryReporter {
  const throttleMs =
    typeof options.throttleMs === "number" && Number.isFinite(options.throttleMs) && options.throttleMs >= 0
      ? options.throttleMs
      : DEFAULT_THROTTLE_MS;
  const now = options.now ?? Date.now;
  const waitUntil = options.waitUntil;

  const lastSentAt = new Map<string, number>();
  const pending = new Map<string, { event: RoomTelemetryEvent; outcome: string; count: number }>();

  const keyOf = (event: RoomTelemetryEvent, outcome: string) => `${event}:${outcome}`;

  return {
    record(event: RoomMarkEvent, outcome: string): boolean {
      if (!isForwardedRoomTelemetrySignal(event, outcome)) return false;
      if (!binding || typeof binding.recordRoomSignals !== "function") return false;

      const t = now();
      const key = keyOf(event, outcome);
      const prevAt = lastSentAt.get(key);
      if (prevAt !== undefined && t - prevAt < throttleMs) {
        const cur = pending.get(key);
        if (cur) cur.count = Math.min(MAX_SIGNAL_COUNT, cur.count + 1);
        else pending.set(key, { event, outcome, count: 1 });
        return false;
      }

      const cur = pending.get(key);
      const batch: RoomTelemetrySignal[] = [
        { event, outcome, count: Math.min(MAX_SIGNAL_COUNT, (cur?.count ?? 0) + 1) },
      ];
      pending.delete(key);
      lastSentAt.set(key, t);

      // 順便帶上其他已經超過 1 分鐘冷卻窗的待送事件，仍嚴格遵守每個 (event, outcome) 每分鐘最多送一次。
      for (const [otherKey, item] of pending) {
        const otherPrev = lastSentAt.get(otherKey);
        if (otherPrev === undefined || t - otherPrev >= throttleMs) {
          batch.push({ event: item.event, outcome: item.outcome, count: Math.min(MAX_SIGNAL_COUNT, item.count) });
          pending.delete(otherKey);
          lastSentAt.set(otherKey, t);
        }
      }

      try {
        const result = binding.recordRoomSignals(batch);
        const settled = Promise.resolve(result).catch(() => undefined);
        if (waitUntil) {
          try {
            waitUntil(settled);
          } catch {
            // 絕不影響房間
          }
        }
      } catch {
        // 同步丟錯同樣吞掉，絕不影響房間
      }
      return true;
    },

    pendingCount(event: RoomTelemetryEvent, outcome: string): number {
      return pending.get(keyOf(event, outcome))?.count ?? 0;
    },
  };
}
