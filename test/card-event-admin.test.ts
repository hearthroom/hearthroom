import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DAY_MS, EVENT_DEFAULTS, releaseSchedule } from "../shared/card-events";
import { XMAS_2026 } from "../shared/xmas-2026";
import { assignGroups, eventEntries, saveEvent, type EventInput } from "../src/card-events";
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
/** 兩個都帶現在的版本，跟剛讀完畫面就按下去一樣。 */
const setState = async (id: string, state: string, token = "admin", operationId = op()) =>
  call(`/v1/review/card-events/${id}/state`, { method: "POST", token, body: { state, operationId, expectedRevision: (await read(id))?.revision ?? 0 } });
const assign = async (id: string, items: unknown, token = "admin", operationId = op()) =>
  call(`/v1/review/card-events/${id}/groups`, { method: "PUT", token, body: { items, operationId, expectedRevision: (await read(id))?.revision ?? 0 } });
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
      { signupUntil: t.signupFrom }, { signupFrom: t.signupUntil + 1 }, { contentUntil: t.signupUntil - 1 }, { signupUntil: first + 1, contentUntil: first + 1 },
    ]) {
      const got = await save({ ...t, ...bad });
      expect({ bad, status: got.status, error: got.json.error }).toEqual({ bad, status: 400, error: "event_times_invalid" });
    }
    expect(await count("SELECT COUNT(*) AS n FROM card_events WHERE id='trial-1'")).toBe(0);
  });

  it("can schedule the content deadline after release", async () => {
    const t = input();
    expect((await save({ ...t, contentUntil: t.groups[0]!.releaseAt + DAY_MS })).json.contentUntil).toBe(t.groups[0]!.releaseAt + DAY_MS);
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
  it("opens for signup for five business days and reserves four hours before release and resumes updates after Christmas", async () => {
    const start = Date.parse("2026-12-25T08:00:00+08:00");
    expect(Date.parse(XMAS_2026.pick.publish.start)).toBe(start);
    expect(await read("xmas-2026")).toMatchObject({ signupFrom: Date.parse(XMAS_2026.pick.signupFrom), signupUntil: start - 4 * 3600000, contentUntil: start, contentResumeAt: Date.parse(XMAS_2026.pick.publish.end), perAuthor: 1, groups: [{ no: 1, releaseAt: start }] });
  });

  it("is read-only", async () => {
    const seen = await read("xmas-2026");
    expect(seen).toMatchObject({ entryMode: "signup", rehearsal: false });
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
    await expect(assignGroups(racing, "trial-1", [{ roleId: "card-a", group: 4 }], `member-${ADMIN}`, op(), now(), (await read("trial-1")).revision)).rejects.toMatchObject({ message: "event_revision_conflict" });
    expect(await env.DB.prepare("SELECT group_no FROM card_event_entries WHERE source_role_id='card-a'").first("group_no")).toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action='assign_groups'")).toBe(0);
  });

  async function resetEvent() {
    await env.DB.batch(["card_event_entries", "card_event_groups"].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE event_id<>'xmas-2026'`)).concat(env.DB.prepare("DELETE FROM card_events WHERE id<>'xmas-2026'"), env.DB.prepare("DELETE FROM audit_log")));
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
    for (let i = 0; i < 2; i++) expect((await setState("trial-1", "open", "admin", stateOp)).status).toBe(200);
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
    expect((await setState("trial-1", "open", "admin", operationId)).json.error).toBe("event_operation_repeated");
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

describe("one event with its entries", () => {
  const one = (token = "admin", id = "trial-1") => call(`/v1/review/card-events/${id}`, { token });
  let n = 0;
  /** 站上有卡片列的卡；status 是最新一張審核單的狀態。 */
  async function card(roleId: string, over: { rating?: string; status?: string; submissionRating?: string } = {}) {
    const id = String(900000 + ++n);
    await env.DB.prepare(`INSERT INTO cards(id,source_role_id,author_num_id,author_name,names,summaries,tags,registered_at,last_synced_at,status,provider,rating)
      VALUES(?,?,?,'Synthetic author',?,'{}','[]',0,0,'pending','arkolink',?)`).bind(id, roleId, AUTHOR, JSON.stringify({ zh: `名稱 ${roleId}`, en: `Name ${roleId}` }), over.rating ?? null).run();
    if (over.status) await env.DB.prepare("INSERT INTO review_submissions(id,card_id,source_role_id,provider,kind,status,content_hash,submitted_at,rating) VALUES(?,?,?,'arkolink','first',?,'h',1,?)").bind(`s-${roleId}`, id, roleId, over.status, over.submissionRating ?? null).run();
    return id;
  }
  const deleted = (roleId: string, id: string, state: string) => env.DB.prepare(`INSERT INTO reviewer_card_deletions(removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at)
    VALUES (?,?,'arkolink',?,'r','Synthetic',0,?,1)`).bind(`del-${roleId}`, id, roleId, state).run();

  it("lists names, authors, review results and groups for reviewers", async () => {
    await save(input());
    const approvedId = await card("approved-card", { status: "approved" });
    await card("pending-card", { status: "pending" });
    await card("rejected-card", { status: "rejected" });
    for (const [id, group] of [["approved-card", 2], ["pending-card", null], ["rejected-card", 1], ["never-sent", null]] as const) await enter(id, group);
    await enter("gone-card");
    await env.DB.prepare("UPDATE card_event_entries SET state='withdrawn' WHERE source_role_id='gone-card'").run();
    const got = await one("mod");
    expect(got.status).toBe(200);
    expect(got.json).toMatchObject({ canEdit: false, event: { id: "trial-1", revision: 1 } });
    const by = Object.fromEntries(got.json.entries.map((e: any) => [e.roleId, e]));
    expect(Object.keys(by).sort()).toEqual(["approved-card", "never-sent", "pending-card", "rejected-card"]);
    expect(by["approved-card"]).toEqual({ roleId: "approved-card", cardId: approvedId, name: "名稱 approved-card", author: "Synthetic author", adult: false, review: "approved", group: 2, state: "entered" });
    expect([by["pending-card"].review, by["rejected-card"].review, by["rejected-card"].group]).toEqual(["pending", "rejected", 1]);
    expect(by["never-sent"]).toMatchObject({ name: null, review: "none", group: null });
    expect((await one("admin")).json.canEdit).toBe(true);
    expect((await call("/v1/review/card-events/trial-1?lang=en", { token: "mod" })).json.entries.find((e: any) => e.roleId === "approved-card").name).toBe("Name approved-card");
  });

  it("names the author of a card that was never submitted", async () => {
    await save(input());
    await env.DB.prepare("UPDATE members SET display_name='Synthetic member' WHERE id=?").bind(`member-${AUTHOR}`).run();
    await enter("never-sent");
    await env.DB.prepare("UPDATE card_event_entries SET member_id=?").bind(`member-${AUTHOR}`).run();
    expect((await one()).json.entries[0].author).toBe("Synthetic member");
  });

  it("marks adult cards, and withholds the name until the reviewer has verified their age", async () => {
    await save(input());
    // 還沒過審的卡，分級只在審核單上
    await card("adult-new", { status: "pending", submissionRating: "R" });
    await card("adult-old", { rating: "R" });
    await enter("adult-new");
    await enter("adult-old");
    const before = (await one("mod")).json.entries;
    expect(before.map((e: any) => [e.adult, e.name, e.adultHidden])).toEqual([[true, null, true], [true, null, true]]);
    await env.DB.prepare("UPDATE members SET age_verified_at=1 WHERE id=?").bind(`member-${MOD}`).run();
    const after = (await one("mod")).json.entries;
    expect(after.map((e: any) => [e.adult, e.name])).toEqual([[true, "名稱 adult-new"], [true, "名稱 adult-old"]]);
    expect(after[0]).not.toHaveProperty("adultHidden");
  });

  it("marks cards that staff hid or purged, that the author deleted, and that were removed", async () => {
    await save(input());
    for (const [roleId, state] of [["hidden-card", "hidden"], ["purged-card", "purged"], ["restored-card", "restored"]] as const) {
      const id = await card(roleId, { status: "approved" });
      await enter(roleId);
      await deleted(roleId, id, state);
    }
    await card("deleted-card", { status: "approved" });
    await enter("deleted-card");
    await env.DB.batch([
      env.DB.prepare("UPDATE card_event_entries SET member_id=?1 WHERE source_role_id='deleted-card'").bind(`member-${AUTHOR}`),
      env.DB.prepare("INSERT INTO author_card_deletions(member_id,source_role_id,recovery_credits,state,updated_at) VALUES(?,'deleted-card',0,'complete',1)").bind(`member-${AUTHOR}`),
    ]);
    await card("removed-card", { status: "approved" });
    await enter("removed-card");
    await env.DB.prepare("UPDATE card_event_entries SET state='removed' WHERE source_role_id='removed-card'").run();
    const got = Object.fromEntries((await one()).json.entries.map((e: any) => [e.roleId, [e.state, e.name]]));
    expect(got).toEqual({
      "hidden-card": ["hidden", "名稱 hidden-card"], "purged-card": ["purged", null], "restored-card": ["entered", "名稱 restored-card"],
      "deleted-card": ["deleted", null], "removed-card": ["removed", "名稱 removed-card"],
    });
  });

  it("is closed to everyone who is not staff in the preview, and never cached", async () => {
    await save(input());
    await enter("card-a");
    const fetchRaw = (token: string | null, id = "trial-1") => worker.fetch(new Request(`https://e.test/v1/review/card-events/${id}`, { headers: token ? bearer(token) : {} }), env, createExecutionContext());
    expect((await fetchRaw("admin")).headers.get("Cache-Control")).toBe("private, no-store");
    expect((await fetchRaw("admin", "nowhere")).status).toBe(404);
    // 在預覽裡但不是審核人
    identities({ admin: ADMIN, mod: MOD, agent: AGENT, author: AUTHOR });
    await eventsGate("group", ADMIN, MOD, AGENT, AUTHOR);
    const member = await fetchRaw("author");
    expect(member.status).toBe(403);
    expect(await member.text()).not.toContain("card-a");
    // 審核人但不在預覽裡：跟撤下的介面一模一樣，存在的屆次也一樣
    await eventsGate("group", ADMIN);
    for (const id of ["trial-1", "nowhere"]) {
      const outside = await fetchRaw("mod", id);
      expect([outside.status, await outside.text(), outside.headers.get("Cache-Control")]).toEqual([404, '{"error":"not_found"}', "private, no-store"]);
    }
    expect((await fetchRaw(null)).status).toBe(404);
  });

  it("reads each entry once, without scanning cards", async () => {
    await save(input());
    const reads: number[] = [];
    const seed = (from: number, to: number) => env.DB.batch(["INSERT INTO cards(id,source_role_id,author_num_id,author_name,names,summaries,tags,registered_at,last_synced_at,status,provider) SELECT CAST(500000+n AS TEXT),'bulk-'||n,1,'A','{\"zh\":\"N\"}','{}','[]',0,0,'pending','arkolink' FROM seq",
      "INSERT INTO review_submissions(id,card_id,source_role_id,provider,kind,status,content_hash,submitted_at) SELECT 'bulk-'||n,CAST(500000+n AS TEXT),'bulk-'||n,'arkolink','first','pending','h',1 FROM seq",
      "INSERT INTO card_event_entries(event_id,provider,source_role_id,member_id,state,entered_at,updated_at) SELECT 'trial-1','arkolink','bulk-'||n,'m','entered',0,0 FROM seq"]
      .map((sql) => env.DB.prepare(`WITH RECURSIVE seq(n) AS (SELECT ${from} UNION ALL SELECT n+1 FROM seq WHERE n<${to}) ` + sql)));
    for (const [from, to] of [[1, 100], [101, 1000]] as const) {
      await seed(from, to);
      let sql = "";
      const db = new Proxy(env.DB, { get(t, p) {
        if (p === "prepare") return (q: string) => { sql = q; return t.prepare(q); };
        const v = Reflect.get(t, p);
        return typeof v === "function" ? v.bind(t) : v;
      } });
      expect(await eventEntries(db, "trial-1", "zh", true)).toHaveLength(to);
      reads.push((await env.DB.prepare(sql).bind("trial-1").all()).meta.rows_read);
      if (to === 1000) {
        const plan = (await env.DB.prepare("EXPLAIN QUERY PLAN " + sql).bind("trial-1").all<{ detail: string }>()).results.map((r) => r.detail);
        expect(plan.join("\n")).not.toMatch(/SCAN (?!CONSTANT)/);
      }
    }
    expect(reads[0]!).toBeLessThanOrEqual(100 * 10);
    expect(reads[1]!).toBeLessThanOrEqual(1000 * 10);
  });
});

describe("assigning from an older page", () => {
  const put = (body: object) => call("/v1/review/card-events/trial-1/groups", { method: "PUT", token: "admin", body });
  it("is refused instead of overwriting the newer assignment, and a replay still answers", async () => {
    const e = await openAt(now() + DAY_MS, { from: now() - 3 * DAY_MS, until: now() - 2 * DAY_MS, content: now() - DAY_MS });
    await enter("card-a");
    const operationId = op(), first = { items: [{ roleId: "card-a", group: 2 }], operationId, expectedRevision: e.revision };
    expect((await put(first)).json.revision).toBe(e.revision + 1);
    expect(await put({ items: [{ roleId: "card-a", group: 3 }], operationId: op(), expectedRevision: e.revision })).toMatchObject({ status: 409, json: { error: "event_revision_conflict", revision: e.revision + 1 } });
    expect(await count("SELECT group_no AS n FROM card_event_entries WHERE source_role_id='card-a'")).toBe(2);
    expect((await put(first)).status).toBe(200);
    for (const expectedRevision of ["2", undefined]) expect(await put({ ...first, operationId: op(), expectedRevision })).toMatchObject({ status: 400, json: { error: "event_invalid", field: "expectedRevision" } });
  });
  it("applies to opening and cancelling too: a stale or missing revision changes nothing, a replay still answers", async () => {
    const state = (body: object) => call("/v1/review/card-events/trial-1/state", { method: "POST", token: "admin", body });
    const seen = (await save(input())).json.revision, openIt = { state: "open", operationId: op() };
    expect(await state(openIt)).toMatchObject({ status: 400, json: { error: "event_invalid", field: "expectedRevision" } });
    await save(resend(await read("trial-1"), { perAuthor: 3 }));
    expect(await state({ ...openIt, expectedRevision: seen })).toMatchObject({ status: 409, json: { error: "event_revision_conflict", revision: seen + 1 } });
    expect(await read("trial-1")).toMatchObject({ state: "draft", revision: seen + 1 });
    expect(await state({ ...openIt, expectedRevision: seen + 1 })).toMatchObject({ status: 200, json: { state: "open", revision: seen + 2 } });
    expect(await state({ ...openIt, expectedRevision: seen + 1 })).toMatchObject({ status: 200, json: { state: "open", revision: seen + 2 } });
    expect(await state({ state: "cancelled", operationId: op(), expectedRevision: seen + 1 })).toMatchObject({ status: 409, json: { error: "event_revision_conflict" } });
    expect((await read("trial-1")).state).toBe("open");
  });
});

describe("assigning a large event", () => {
  it("saves a thousand cards in one request, reading each entry a few times", async () => {
    await openAt(now() + DAY_MS, { from: now() - 3 * DAY_MS, until: now() - 2 * DAY_MS, content: now() - DAY_MS });
    const ids = Array.from({ length: 1000 }, () => crypto.randomUUID());
    await env.DB.prepare(`INSERT INTO card_event_entries(event_id,provider,source_role_id,member_id,state,entered_at,updated_at)
      SELECT 'trial-1','arkolink',value,'m','entered',0,0 FROM json_each(?)`).bind(JSON.stringify(ids)).run();
    const items = ids.map((roleId, i) => ({ roleId, group: 1 + (i % 4) }));
    let statements = 0, rows = 0;
    const db = new Proxy(env.DB, { get(t, p) {
      if (p === "batch") return async (list: D1PreparedStatement[]) => { const r = await t.batch(list); statements += list.length; for (const x of r) rows += x.meta.rows_read; return r; };
      const v = Reflect.get(t, p);
      return typeof v === "function" ? v.bind(t) : v;
    } });
    await assignGroups(db, "trial-1", items, `member-${ADMIN}`, op(), now(), (await read("trial-1")).revision);
    expect(await count("SELECT COUNT(*) AS n FROM card_event_entries WHERE group_no=2")).toBe(250);
    expect(statements).toBeLessThan(20);
    expect(rows).toBeLessThan(10_000);
    // 整包也過得了路由的大小上限
    expect((await assign("trial-1", items.map((i) => ({ ...i, group: null })))).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM card_event_entries WHERE group_no IS NULL")).toBe(1000);
  });
});
