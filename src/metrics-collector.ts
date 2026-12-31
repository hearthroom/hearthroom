import { DurableObject } from "cloudflare:workers";
import { keyOf, MAX_BATCH_STATEMENTS, prepareEntry, type MetricEntry } from "./metrics-buffer";
import { d1ReadFailure } from "./work-read-failures";

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** One in-memory window per object. A restart can lose uncommitted deltas.
 * No storage, recurring alarms, scrape-triggered writes or persisted baselines. */
export class MinuteCounters {
  private pending = new Map<string, MetricEntry>();

  constructor(private db: D1Database, private ctx: Pick<DurableObjectState, "waitUntil">) {}

  collect(entries: MetricEntry[]): void {
    if (!entries.length) return;
    if (!this.pending.size) this.ctx.waitUntil(this.drainAfterMinute());
    for (const entry of entries) {
      const key = keyOf(entry);
      const current = this.pending.get(key);
      if (current) current.delta += entry.delta;
      else this.pending.set(key, { ...entry });
    }
  }

  private async drainAfterMinute(): Promise<void> {
    await sleep(60_000);
    // Detach before I/O. New arrivals start their own timer even during retries.
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (let i = 0; i < entries.length; i += MAX_BATCH_STATEMENTS) {
      const chunk = entries.slice(i, i + MAX_BATCH_STATEMENTS);
      for (let attempt = 0; ; attempt++) {
        try {
          await this.db.batch(chunk.map(entry => prepareEntry(this.db, entry)));
          break;
        } catch (error) {
          if (d1ReadFailure(error, true) === "d1_overloaded" || attempt === 2) {
            console.warn("Telemetry collector dropped uncommitted counters");
            return;
          }
          await sleep(500 * 2 ** attempt);
        }
      }
    }
  }
}

/** Binding-only RPC. All callers use the same named object. */
export class MetricsCollector extends DurableObject<{ DB: D1Database }> {
  private counters = new MinuteCounters(this.env.DB, this.ctx);

  async collect(entries: MetricEntry[]): Promise<void> {
    this.counters.collect(entries);
  }
}
