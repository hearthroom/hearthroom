import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DAY_MS, EVENT_DEFAULTS, releaseSchedule } from "../shared/card-events";
import { XMAS_2026 } from "../shared/xmas-2026";
import { assignGroups, saveEvent, type EventInput } from "../src/card-events";
import worker from "../src/index";
import { appAdmins, bearer, eventsGate, identities, makeAgent, makeMember, makeReviewer, resetDb, restoreUpstream } from "./helpers";

// 卡片賽事後台：審核人可讀、應用管理員可寫、AI 帳號不能寫；時間與分組的規則由伺服器守。
const ADMIN = 71001, MOD = 71002, AGENT = 71003, AUTHOR = 71004;
const op = () => crypto.randomUUID();
const now = () => Date.now();

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = init.token ? bearer(init.token) : {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://e.test" + path, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }), env, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

const TITLE = { "zh-Hant": "試辦賽", "zh-Hans": "试办赛", en: "Trial contest", ja: "試験大会", ko: "시범 대회" };
/** 預設是報名還沒開始的草稿：報名 +1 天到 +3 天，內容截止 +4 天，第一組 +5 天，之後每週一組。 */
function input(over: Partial<EventInput> = {}): EventInput {
  const t = now();
  return {
    id: "trial-1", kind: "contest", title: TITLE, intro: {}, bannerKey: null,
    signupFrom: t + DAY_MS, signupUntil: t + 3 * DAY_MS, contentUntil: t + 4 * DAY_MS, perAuthor: EVENT_DEFAULTS.perAuthor, scoreDays: EVENT_DEFAULTS.scoreDays,
    groups: releaseSchedule(t + 5 * DAY_MS, EVENT_DEFAULTS.intervalDays, EVENT_DEFAULTS.groups).map((releaseAt, i) => ({ no: i + 1, releaseAt })),
    ...over,
  };
}
const save = (body: object, token = "admin") => call("/v1/review/card-events", { method: "POST", token, body: { operationId: op(), ...body } });
const setState = (id: string, state: string, token = "admin") => call(`/v1/review/card-events/${id}/state`, { method: "POST", token, body: { state, operationId: op() } });
const assign = (id: string, items: unknown, token = "admin", operationId = op()) => call(`/v1/review/card-events/${id}/groups`, { method: "PUT", token, body: { items, operationId } });
const read = async (id: string) => (await call("/v1/review/card-events", { token: "admin" })).json.items.find((e: { id: string }) => e.id === id);
const count = async (sql: string, ...b: unknown[]) => (await env.DB.prepare(sql).bind(...b).first<{ n: number }>())!.n;

/** 建立並開啟一屆，再把時間搬到想要的位置（階段由時鐘決定，測試直接改列）。 */
async function openAt(first: number, times: { from: number; until: number; content: number }, id = "trial-1") {
  await save(input({ id }));
  await setState(id, "open");
  await env.DB.batch([
    env.DB.prepare("UPDATE card_events SET signup_from=?, signup_until=?, content_until=? WHERE id=?").bind(times.from, times.until, times.content, id),
    env.DB.prepare("DELETE FROM card_event_groups WHERE event_id=?").bind(id),
    ...releaseSchedule(first, 7, 4).map((at, i) => env.DB.prepare("INSERT INTO card_event_groups (event_id, no, release_at) VALUES (?, ?, ?)").bind(id, i + 1, at)),
  ]);
  return read(id);
}
const enter = (roleId: string, group: number | null = null, id = "trial-1") =>
  env.DB.prepare("INSERT INTO card_event_entries (event_id, provider, source_role_id, member_id, state, group_no, entered_at, updated_at) VALUES (?, 'arkolink', ?, 'm', 'entered', ?, 0, 0)").bind(id, roleId, group).run();
/** 把已存的時間原樣送回去，只改指定欄位。 */
const resend = (e: any, over: Record<string, unknown> = {}) => ({
  id: e.id, expectedRevision: e.revision, kind: e.kind, title: e.title, intro: e.intro, bannerKey: e.bannerKey, signupFrom: e.signupFrom, signupUntil: e.signupUntil,
  contentUntil: e.contentUntil, perAuthor: e.perAuthor, scoreDays: e.scoreDays, groups: e.groups, ...over,
});

beforeEach(async () => {
  await resetDb();
  identities({ admin: ADMIN, mod: MOD, agent: AGENT });
  appAdmins("admin");
  await makeReviewer(ADMIN);
  await makeReviewer(MOD);
  await makeAgent(AGENT);
  await makeMember(AUTHOR);
  await eventsGate("group", ADMIN, MOD, AGENT);
});
afterEach(() => restoreUpstream());

describe("permissions", () => {
  it("reviewer reads but cannot write", async () => {
    const got = await call("/v1/review/card-events", { token: "mod" });
    expect(got.status).toBe(200);
    expect(got.json.canEdit).toBe(false);
    const wrote = await save(input(), "mod");
    expect(wrote.status).toBe(403);
    expect(wrote.json.error).toBe("community_admin_required");
    expect((await call("/v1/review/card-events", { token: "admin" })).json.canEdit).toBe(true);
  });

  it("keeps AI accounts read-only", async () => {
    expect((await save(input(), "agent")).json.error).toBe("agent_not_allowed");
    expect((await assign("trial-1", [], "agent")).json.error).toBe("agent_not_allowed");
  });
});

describe("saving", () => {
  it("saves the default four weekly groups", async () => {
    const saved = await save(input());
    expect(saved.status).toBe(200);
    const e = await read("trial-1");
    expect(e.groups).toHaveLength(4);
    expect(e.groups.map((g: any, i: number) => (i ? g.releaseAt - e.groups[i - 1].releaseAt : 7 * DAY_MS))).toEqual([7, 7, 7, 7].map((d) => d * DAY_MS));
    expect(e).toMatchObject({ scoreDays: 28, perAuthor: 1, rehearsal: true, state: "draft", entryMode: "signup", revision: 1, releases: e.groups.map((g: any) => g.releaseAt) });
  });

  it("ungrouped event has one release", async () => {
    const one = input().groups.slice(0, 1);
    expect((await save(input({ groups: one }))).status).toBe(200);
    expect((await read("trial-1")).groups).toHaveLength(1);
  });

  it("always stores a rehearsal, whatever the request says", async () => {
    await save({ ...input(), rehearsal: false });
    expect((await read("trial-1")).rehearsal).toBe(true);
  });

  it("rejects times out of order", async () => {
    const t = input();
    const first = t.groups[0]!.releaseAt;
    for (const bad of [
      { signupUntil: t.signupFrom }, { signupFrom: t.signupUntil + 1 }, { contentUntil: t.signupUntil - 1 }, { contentUntil: first + 1 },
    ]) {
      const got = await save({ ...t, ...bad });
      expect({ bad, status: got.status, error: got.json.error }).toEqual({ bad, status: 400, error: "event_times_invalid" });
    }
    expect(await count("SELECT COUNT(*) AS n FROM card_events WHERE id='trial-1'")).toBe(0);
  });

  it("rejects scoring over 30 days", async () => {
    for (const scoreDays of [31, 0]) {
      const got = await save({ ...input(), scoreDays });
      expect([got.status, got.json.error]).toEqual([400, "event_score_days_invalid"]);
    }
    expect((await save({ ...input(), scoreDays: 30 })).status).toBe(200);
  });

  it("validates every field with a stable code", async () => {
    const t = input();
    const cases: [string, Record<string, unknown>][] = [
      ["id", { id: "Bad ID" }], ["kind", { kind: "game" }], ["title", { title: { ...TITLE, ko: "" } }], ["bannerKey", { bannerKey: "../x" }],
      ["signupFrom", { signupFrom: 1.5 }], ["perAuthor", { perAuthor: 21 }], ["perAuthor", { perAuthor: 0 }], ["groups", { groups: [] }],
      ["groups", { groups: [{ no: 2, releaseAt: t.groups[0]!.releaseAt }] }], ["groups", { groups: [t.groups[1], t.groups[0]] }],
      ["groups", { groups: Array.from({ length: 21 }, (_, i) => ({ no: i + 1, releaseAt: t.groups[0]!.releaseAt + i })) }],
    ];
    for (const [field, over] of cases) {
      const got = await save({ ...t, ...over });
      expect({ field, status: got.status, error: got.json.error, f: got.json.field }).toEqual({ field, status: 400, error: "event_invalid", f: field });
    }
    expect((await save({ ...t, operationId: "short" })).status).toBe(400);
  });

  it("refuses an id that already exists", async () => {
    await save(input());
    expect((await save(input())).json.error).toBe("event_exists");
  });

  it("answers 404 not_found for an unknown event", async () => {
    expect((await save({ ...input({ id: "nowhere" }), expectedRevision: 1 })).json.error).toBe("not_found");
    expect((await setState("nowhere", "open")).json.error).toBe("not_found");
    expect((await assign("nowhere", [])).json.error).toBe("not_found");
  });

  it("stale revision loses and changes nothing", async () => {
    await save(input());
    const e = await read("trial-1");
    expect((await save(resend(e, { title: { ...TITLE, en: "Changed" } }))).status).toBe(200);
    const stale = await save(resend(e, { title: { ...TITLE, en: "Stale" }, groups: e.groups.slice(0, 2) }));
    expect([stale.status, stale.json.error]).toEqual([409, "event_revision_conflict"]);
    const now2 = await read("trial-1");
    expect(now2.title.en).toBe("Changed");
    expect(now2.groups).toHaveLength(4);
    expect(now2.revision).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='card_event'")).toBe(2);
  });

  it("a revision race leaves the groups and the audit of the loser untouched", async () => {
    await save(input());
    const e = await read("trial-1");
    const one = (groups: unknown, title: string) => saveEvent(env.DB, resend(e, { groups, title: { ...TITLE, en: title } }) as EventInput, `member-${ADMIN}`, op(), now()).then(() => "won", (x) => x.message);
    const outcomes = await Promise.all([one(e.groups.slice(0, 1), "A"), one(e.groups.slice(0, 2), "B")]);
    expect(outcomes.sort()).toEqual(["event_revision_conflict", "won"]);
    const after = await read("trial-1");
    expect(after.groups).toHaveLength(after.title.en === "A" ? 1 : 2);
    expect(after.revision).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='card_event'")).toBe(2);
  });
});

describe("rules once an event is open", () => {
  const signupNow = () => { const t = now(); return { from: t - DAY_MS, until: t + 2 * DAY_MS, content: t + 3 * DAY_MS }; };

  it("deadlines only move later once signup has started", async () => {
    const t = signupNow();
    const e = await openAt(t.content + DAY_MS, t);
    for (const over of [{ signupUntil: e.signupUntil - 1000 }, { contentUntil: e.contentUntil - 1000 }]) {
      const got = await save(resend(e, over));
      expect([got.status, got.json.error]).toEqual([409, "event_deadline_earlier"]);
    }
    expect((await save(resend(e, { signupFrom: e.signupFrom + 1000 }))).json.error).toBe("event_signup_started");
    expect((await save(resend(e, { signupUntil: e.signupUntil + 1000 }))).status).toBe(200);
  });

  it("lets every time move before signup starts", async () => {
    await save(input());
    await setState("trial-1", "open");
    const e = await read("trial-1");
    expect((await save(resend(e, { signupFrom: e.signupFrom - 1000, signupUntil: e.signupUntil - 1000 }))).status).toBe(200);
  });

  it("a released group cannot move", async () => {
    const t = now();
    const e = await openAt(t - DAY_MS, { from: t - 4 * DAY_MS, until: t - 3 * DAY_MS, content: t - 2 * DAY_MS });
    const moved = e.groups.map((g: any) => (g.no === 1 ? { ...g, releaseAt: g.releaseAt + 1000 } : g));
    const got = await save(resend(e, { groups: moved }));
    expect([got.status, got.json.error]).toEqual([409, "event_group_released"]);
    const only3 = e.groups.map((g: any) => (g.no === 3 ? { ...g, releaseAt: g.releaseAt + 1000 } : g));
    expect((await save(resend(e, { groups: only3 }))).status).toBe(200);
    expect((await read("trial-1")).groups[2].releaseAt).toBe(e.groups[2].releaseAt + 1000);
  });

  it("cannot drop a group that has cards", async () => {
    await save(input());
    await setState("trial-1", "open");
    await enter("card-a", 4);
    const e = await read("trial-1");
    const got = await save(resend(e, { groups: e.groups.slice(0, 3) }));
    expect([got.status, got.json.error]).toEqual([409, "event_group_in_use"]);
    expect((await read("trial-1")).groups).toHaveLength(4);
    await env.DB.prepare("UPDATE card_event_entries SET state='withdrawn'").run();
    expect((await save(resend(e, { groups: e.groups.slice(0, 3) }))).status).toBe(200);
  });
});

describe("the Christmas event", () => {
  it("is seeded with the same window as XMAS_2026", async () => {
    const row = await env.DB.prepare("SELECT window_from, window_until FROM card_events WHERE id='xmas-2026'").first<{ window_from: number; window_until: number }>();
    expect(row).toEqual({ window_from: Date.parse(XMAS_2026.pick.publish.start), window_until: Date.parse(XMAS_2026.pick.publish.end) });
  });

  it("is read-only", async () => {
    const seen = await read("xmas-2026");
    expect(seen).toMatchObject({ entryMode: "window", rehearsal: false });
    expect((await save({ ...input({ id: "xmas-2026" }), expectedRevision: seen.revision })).json.error).toBe("event_read_only");
    expect((await setState("xmas-2026", "cancelled")).json.error).toBe("event_read_only");
    expect((await assign("xmas-2026", [])).json.error).toBe("event_read_only");
    expect((await read("xmas-2026")).state).toBe("open");
  });
});

describe("state", () => {
  it("opens only from draft; cancels from draft or open; a cancelled event is closed to edits", async () => {
    await save(input());
    const opened = await setState("trial-1", "open");
    expect([opened.status, opened.json.state, opened.json.revision]).toEqual([200, "open", 2]);
    expect((await setState("trial-1", "cancelled")).json.state).toBe("cancelled");
    expect((await setState("trial-1", "open")).json.error).toBe("event_phase_conflict");
    expect((await save(resend(await read("trial-1")))).json.error).toBe("event_phase_conflict");
    await save(input({ id: "trial-2" }));
    expect((await setState("trial-2", "cancelled")).json.state).toBe("cancelled");
  });

  it("cancels after the last scoring window has ended", async () => {
    const t = now();
    await openAt(t - 100 * DAY_MS, { from: t - 120 * DAY_MS, until: t - 110 * DAY_MS, content: t - 105 * DAY_MS });
    expect((await setState("trial-1", "cancelled")).status).toBe(200);
  });
});

describe("assigning groups", () => {
  const at = (kind: "signup" | "closed" | "locked" | "running") => {
    const t = now();
    return {
      signup: [t + 10 * DAY_MS, { from: t - DAY_MS, until: t + DAY_MS, content: t + 2 * DAY_MS }],
      closed: [t + 10 * DAY_MS, { from: t - 3 * DAY_MS, until: t - DAY_MS, content: t + 2 * DAY_MS }],
      locked: [t + 10 * DAY_MS, { from: t - 3 * DAY_MS, until: t - 2 * DAY_MS, content: t - DAY_MS }],
      running: [t - DAY_MS, { from: t - 4 * DAY_MS, until: t - 3 * DAY_MS, content: t - 2 * DAY_MS }],
    }[kind] as [number, { from: number; until: number; content: number }];
  };

  it("groups are assigned only between signup close and the first release", async () => {
    for (const [kind, ok] of [["signup", false], ["closed", true], ["locked", true], ["running", false]] as const) {
      await resetEvent();
      const [first, times] = at(kind);
      await openAt(first, times);
      await enter("card-a");
      const got = await assign("trial-1", [{ roleId: "card-a", group: 2 }]);
      expect({ kind, status: got.status, error: got.json?.error }).toEqual(ok ? { kind, status: 200, error: undefined } : { kind, status: 409, error: "event_phase_conflict" });
      expect(await env.DB.prepare("SELECT group_no FROM card_event_entries WHERE source_role_id='card-a'").first("group_no")).toBe(ok ? 2 : null);
    }
  });

  it("refuses unknown groups and cards that are not entered, writing nothing", async () => {
    const [first, times] = at("closed");
    await openAt(first, times);
    await enter("card-a");
    await enter("card-b");
    await env.DB.prepare("UPDATE card_event_entries SET state='withdrawn' WHERE source_role_id='card-b'").run();
    for (const items of [
      [{ roleId: "card-a", group: 1 }, { roleId: "card-a", group: 5 }], [{ roleId: "card-a", group: 1 }, { roleId: "card-b", group: 1 }],
      [{ roleId: "card-a", group: 1 }, { roleId: "nobody", group: 1 }], [{ roleId: "card-a", group: 1 }, { roleId: "card-a", group: 2 }], [],
    ]) {
      const got = await assign("trial-1", items);
      expect({ items, status: got.status, error: got.json.error }).toEqual({ items, status: 400, error: "event_group_invalid" });
    }
    expect(await count("SELECT COUNT(*) AS n FROM card_event_entries WHERE group_no IS NOT NULL")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action='assign_groups'")).toBe(0);
    expect((await assign("trial-1", [{ roleId: "card-a", group: 3 }])).status).toBe(200);
    expect((await assign("trial-1", [{ roleId: "card-a", group: null }])).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM card_event_entries WHERE group_no IS NOT NULL")).toBe(0);
  });

  it("an assignment bumps the revision, so a save holding the old one loses and nothing moves", async () => {
    const [first, times] = at("closed");
    await openAt(first, times);
    await enter("card-a");
    const e = await read("trial-1");
    const got = await assign("trial-1", [{ roleId: "card-a", group: 4 }]);
    expect([got.status, got.json.revision]).toEqual([200, e.revision + 1]);
    const lost = await save(resend(e, { groups: e.groups.slice(0, 3) }));
    expect([lost.status, lost.json.error]).toEqual([409, "event_revision_conflict"]);
    expect((await read("trial-1")).groups).toHaveLength(4);
    expect(await env.DB.prepare("SELECT group_no FROM card_event_entries WHERE source_role_id='card-a'").first("group_no")).toBe(4);
  });

  it("an assignment whose event changed between its read and its write writes neither entries nor audit", async () => {
    const [first, times] = at("closed");
    await openAt(first, times);
    await enter("card-a");
    // 讀完屆次之後、寫入之前有人改了這一屆：在真正的 batch 前插入一次版本變動
    const racing = { prepare: env.DB.prepare.bind(env.DB), batch: async (s: D1PreparedStatement[]) => {
      if (s.length > 2) await env.DB.prepare("UPDATE card_events SET revision = revision + 1 WHERE id='trial-1'").run();
      return env.DB.batch(s);
    } } as unknown as D1Database;
    await expect(assignGroups(racing, "trial-1", [{ roleId: "card-a", group: 4 }], `member-${ADMIN}`, op(), now())).rejects.toMatchObject({ message: "event_revision_conflict" });
    expect(await env.DB.prepare("SELECT group_no FROM card_event_entries WHERE source_role_id='card-a'").first("group_no")).toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action='assign_groups'")).toBe(0);
  });

  async function resetEvent() {
    await env.DB.batch(["card_event_entries", "card_event_groups"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)).concat(env.DB.prepare("DELETE FROM card_events WHERE id<>'xmas-2026'"), env.DB.prepare("DELETE FROM audit_log")));
  }
});

describe("audit and replay", () => {
  it("every write leaves one audit row, a replay none", async () => {
    const operationId = op();
    const first = await save({ ...input(), operationId });
    const again = await save({ ...input(), operationId });
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(again.json).toEqual(first.json);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='card_event'")).toBe(1);

    const e = await read("trial-1");
    const edit = { ...resend(e, { perAuthor: 3 }), operationId: op() };
    const w1 = await call("/v1/review/card-events", { method: "POST", token: "admin", body: edit });
    const w2 = await call("/v1/review/card-events", { method: "POST", token: "admin", body: edit });
    expect([w1.status, w2.status, w2.json.revision]).toEqual([200, 200, 2]);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='card_event'")).toBe(2);

    const stateOp = op();
    for (let i = 0; i < 2; i++) await call("/v1/review/card-events/trial-1/state", { method: "POST", token: "admin", body: { state: "open", operationId: stateOp } });
    expect((await read("trial-1")).revision).toBe(3);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='card_event'")).toBe(3);

    const t = now();
    await env.DB.prepare("UPDATE card_events SET signup_from=?, signup_until=?, content_until=? WHERE id='trial-1'").bind(t - 3 * DAY_MS, t - DAY_MS, t + DAY_MS).run();
    await enter("card-a");
    const assignOp = op();
    for (let i = 0; i < 2; i++) expect((await assign("trial-1", [{ roleId: "card-a", group: 1 }], "admin", assignOp)).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='card_event'")).toBe(4);
  });

  it("refuses an operation id that was used for something else", async () => {
    const operationId = op();
    await save({ ...input(), operationId });
    expect((await call("/v1/review/card-events/trial-1/state", { method: "POST", token: "admin", body: { state: "open", operationId } })).json.error).toBe("event_operation_repeated");
  });

  it("records the schedule before and after, never card names", async () => {
    await save(input());
    const e = await read("trial-1");
    await save(resend(e, { signupUntil: e.signupUntil + 1000 }));
    const row = await env.DB.prepare("SELECT before_json, after_json, actor_kind, actor_member_id FROM audit_log WHERE action='update'").first<any>();
    expect(JSON.parse(row.before_json).signupUntil).toBe(e.signupUntil);
    expect(JSON.parse(row.after_json).signupUntil).toBe(e.signupUntil + 1000);
    expect([row.actor_kind, row.actor_member_id]).toEqual(["human", `member-${ADMIN}`]);
    expect(row.after_json).not.toContain("Trial contest");
  });
});

describe("listing", () => {
  it("lists the newest start first", async () => {
    await save(input({ id: "later", signupFrom: now() + 2 * DAY_MS }) as any);
    await save(input({ id: "sooner", signupFrom: now() + DAY_MS / 2 }) as any);
    const ids = (await call("/v1/review/card-events", { token: "admin" })).json.items.map((e: any) => e.id);
    expect(ids.indexOf("later")).toBeLessThan(ids.indexOf("sooner"));
  });
});
