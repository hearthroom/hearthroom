import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MinuteCounters } from "../src/metrics-collector";
import { resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => { vi.useRealTimers(); });

function windowFor(db: D1Database) {
  const tasks: Promise<unknown>[] = [];
  const counters = new MinuteCounters(db, { waitUntil(task) { tasks.push(task); } });
  return { counters, tasks };
}
const entry = { table: "ops", metric: "visibility_read", operation: "list", outcome: "allow", delta: 100 } as const;
const total = () => env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='visibility_read'").first<number>("value");

it("merges multiple deliveries into one minute without resetting the deadline, then starts a new window", async () => {
  const { counters, tasks } = windowFor(env.DB);
  counters.collect([entry]);
  await vi.advanceTimersByTimeAsync(59_999);
  counters.collect([{ ...entry, delta: 2 }, {table:"library",operation:"list",outcome:"ok",delta:1}]);
  expect(await total()).toBeNull();
  expect(tasks).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  await tasks[0];
  expect(await total()).toBe(102);
  expect(await env.DB.prepare("SELECT value FROM library_metrics WHERE operation='list'").first("value")).toBe(1);
  counters.collect([entry]);
  await vi.advanceTimersByTimeAsync(60_000);
  await tasks[1];
  expect(await total()).toBe(202);
  expect(vi.getTimerCount()).toBe(0);
});

it("retries only an uncommitted chunk and does not retry D1 overload", async () => {
  const sizes: number[] = [];
  const db = { prepare: env.DB.prepare.bind(env.DB), batch: async (chunk: D1PreparedStatement[]) => {
    sizes.push(chunk.length);
    if (sizes.length === 2) throw new Error("transient");
    if (sizes.length === 4) throw new Error("D1 DB is overloaded (7429)");
  }} as unknown as D1Database;
  const { counters, tasks } = windowFor(db);
  counters.collect(Array.from({length: 81}, (_, i) => ({ ...entry, operation: String(i) })));
  await vi.advanceTimersByTimeAsync(65_000);
  await tasks[0];
  expect(sizes).toEqual([80, 1, 1]);
  counters.collect([entry]);
  await vi.advanceTimersByTimeAsync(65_000);
  await tasks[1];
  expect(sizes).toEqual([80, 1, 1, 1]);
});
