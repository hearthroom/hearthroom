/** 房間共同 AI 的開關：遷移不動別的開關、房間服務來問時怎麼答、開局前先看。 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { everyoneHas, gateMode, resetFeatureGateCache } from "../src/feature-gates";
import { RoomTelemetryEntrypoint } from "../src/index";
import { makeMember, resetDb, roomAiGate } from "./helpers";

beforeEach(resetDb);
const ask = (people: unknown, DB: unknown = env.DB) => RoomTelemetryEntrypoint.prototype.roomAiOpen.call({ env: { ...env, DB } } as never, people);
const set = (mode: string) => env.DB.prepare("UPDATE feature_gates SET mode=? WHERE feature='room_ai'").bind(mode).run();

it("0245 只多一個關著的 room_ai：原有每個開關的值、名單、時間與觸發器都不變", async () => {
  const migration = env.TEST_MIGRATIONS.find((m) => m.name === "0245_room_ai_gate.sql")!;
  const trigger = () => env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='drop_ungated_game_before_approval'").first<{ sql: string }>();
  const gates = async () => (await env.DB.prepare("SELECT * FROM feature_gates WHERE feature<>'room_ai' ORDER BY feature").all()).results;
  const people = async () => (await env.DB.prepare("SELECT * FROM test_group_members ORDER BY group_id, member_id").all()).results;
  const before = (await trigger())!.sql;
  // 換回 0244 時的樣子，三個開關各放不同的值
  await env.DB.batch([
    "DROP TRIGGER drop_ungated_game_before_approval",
    "DROP TABLE feature_gates",
    `CREATE TABLE feature_gates (feature TEXT PRIMARY KEY CHECK(feature IN ('games','events','rooms')), mode TEXT NOT NULL CHECK(mode IN ('off','group','on')),
      group_id TEXT REFERENCES test_groups(id), updated_at INTEGER NOT NULL, CHECK((mode = 'group') = (group_id IS NOT NULL))) WITHOUT ROWID`,
    before,
    "INSERT OR IGNORE INTO test_groups(id, title, created_at) VALUES ('old-group', 'Old', 3)",
    "INSERT INTO feature_gates VALUES ('games','on',NULL,11), ('events','off',NULL,22), ('rooms','group','old-group',33)",
  ].map((sql) => env.DB.prepare(sql)));
  const member = await makeMember(5201);
  await env.DB.prepare("INSERT INTO test_group_members(group_id, member_id, added_at) VALUES ('old-group', ?, 44)").bind(member).run();
  const [was, who] = [await gates(), await people()];
  expect(was).toEqual([{ feature: "events", mode: "off", group_id: null, updated_at: 22 }, { feature: "games", mode: "on", group_id: null, updated_at: 11 }, { feature: "rooms", mode: "group", group_id: "old-group", updated_at: 33 }]);
  await expect(env.DB.prepare("INSERT INTO feature_gates VALUES ('room_ai','off',NULL,1)").run()).rejects.toThrow(/CHECK/);

  await env.DB.batch(migration.queries.map((sql) => env.DB.prepare(sql)));

  expect(await gates()).toEqual(was);
  expect(await people()).toEqual(who);
  expect(await env.DB.prepare("SELECT mode, group_id FROM feature_gates WHERE feature='room_ai'").first()).toEqual({ mode: "off", group_id: null });
  expect((await trigger())!.sql.replace(/\s+/g, " ")).toBe(before.replace(/\s+/g, " "));
  await expect(env.DB.prepare("INSERT INTO feature_gates VALUES ('else','off',NULL,1)").run()).rejects.toThrow(/CHECK/);
  await expect(env.DB.prepare("UPDATE feature_gates SET mode='group' WHERE feature='room_ai'").run()).rejects.toThrow(/CHECK/);
});

it("房間服務來問：全開、全關；分組時房裡每一位都要在，重複的不影響", async () => {
  const [a, b] = [await makeMember(5202), await makeMember(5203)];
  expect(await ask([a])).toBe(false);
  await roomAiGate("on");
  expect(await ask([a, b])).toBe(true);
  await roomAiGate("group", 5202);
  expect(await Promise.all([ask([a]), ask([a, a]), ask([a, b]), ask([b]), ask([])])).toEqual([true, true, false, false, false]);
});

it("格式不對就當關；查不到開關丟錯，由房間服務當關", async () => {
  await roomAiGate("on");
  expect(await Promise.all([ask(null), ask([1]), ask(Array(65).fill("m"))])).toEqual([false, false, false]);
  resetFeatureGateCache();
  await expect(ask(["m"], { prepare() { throw new Error("no such table: feature_gates"); } })).rejects.toThrow();
});

it("關掉之後最多 5 秒就答關，不等一般頁面用的快取", async () => {
  await roomAiGate("on");
  const now = Date.now();
  expect(await gateMode(env.DB, "room_ai", now)).toMatchObject({ mode: "on" });
  await set("off");
  expect(await gateMode(env.DB, "room_ai", now + 4_999, 5_000)).toMatchObject({ mode: "on" });
  expect(await gateMode(env.DB, "room_ai", now + 5_000, 5_000)).toMatchObject({ mode: "off" });
  expect(await everyoneHas(env.DB, "room_ai", ["m"], 0)).toBe(false);
});
