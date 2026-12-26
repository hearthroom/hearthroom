import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS, releaseSchedule } from "../shared/card-events";
import { writeAuthorRatingDraft } from "../src/author-rating";
import { queueEntryReviews } from "../src/card-event-review";
import { rankMaintenance } from "../src/rank-maintenance";
import { releaseEventCards } from "../src/work-reconcile";
import { getCard, listed } from "../src/cards";
import { leaseReviewDelivery, pendingReviewDeliveries } from "../src/community/review-notifications";
import { assertEntryEditable, enterEvent, eventEntries, getEvent, removeEntry, retireCancelledEntries } from "../src/card-events";
import { submitHosted } from "../src/hosting";
import worker from "../src/index";
import { opsMetrics } from "../src/ops-metrics";
import { claim, listQueue, queueCounts, stamp } from "../src/review";
import { groupSubmissionIds } from "../src/review-drop";
import { startFlip } from "../src/review-flip";
import { STATS_SQL } from "../src/review-stats";
import { reconcileUnfencedPublications, reconcileWorkAccess } from "../src/work-reconcile";
import { HttpError } from "../src/types";
import { workPolicyGateway } from "../src/work-policy";
import { readOwnerVisibility } from "../src/work-sharing";
import { ADULT_RATING, appAdmins, bearer, eventsGate, GENERAL_RATING, identities, makeAgent, makeMember, makeReviewer, ratingBody, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, role, rolesOnMainSite } from "./helpers";
import { legacyPolicyFixture, restoreLegacyPolicyFixture, savedContent } from "./work-policy-fixture";

// 參賽卡在預覽期間絕對不能公開：過審後壓住、補發也不放行、其他能公開的入口一律上鎖。
// 只看報名列是不是 entered，不看這一屆的狀態、功能開關或時鐘。
const AUTHOR = 11001, FAN = 11002, ADMIN = 20001, MOD = 20002, AGENT = 20003;
const A = "hold-card-a", B = "hold-card-b", PLAIN = "hold-card-plain";
const MANY = [1, 2, 3, 4, 5, 6, 7].map((n) => `hold-card-${n}`);
const HOUR = 3_600_000;
let author: string;
let manager: string;
let mod: string;
let agent: string;

beforeEach(async () => {
  await resetDb();
  identities({ author: AUTHOR, fan: FAN, admin: ADMIN, mod: MOD, agent: AGENT });
  rolesOnMainSite(...[A, B, PLAIN, ...MANY].map((roleId) => ({ roleId, authorNumId: AUTHOR })));
  reviewUpstream();
  reviewOn();
  legacyPolicyFixture();
  (env as { WORK_SHARING_ENABLED?: string }).WORK_SHARING_ENABLED = "true";
  appAdmins("admin");
  author = await makeMember(AUTHOR);
  manager = await makeReviewer(ADMIN);
  await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id=?").bind(manager).run();
  mod = await makeReviewer(MOD);
  agent = await makeAgent(AGENT);
  await eventsGate("on");
  await event("cup");
});
afterEach(async () => {
  // 榜單只看卡片列上的待放出旗標；每個情境結束時它都要和放榜佇列完全一致。
  const held = await env.DB.prepare(`SELECT (SELECT json_group_array(id) FROM (SELECT id FROM cards WHERE event_release_held=1 ORDER BY id)) AS flagged,
    (SELECT json_group_array(card_id) FROM (SELECT card_id FROM card_event_release_queue ORDER BY card_id)) AS queued`).first<{ flagged: string; queued: string }>();
  expect(held!.flagged).toBe(held!.queued);
  delete (env as { WORK_SHARING_ENABLED?: string }).WORK_SHARING_ENABLED;
  vi.restoreAllMocks();
  restoreUpstream();
  reviewOff();
  restoreLegacyPolicyFixture();
});

/** 報名中的一屆：昨天開始、明天截止，後天鎖內容。 */
async function event(id: string, perAuthor = 10) {
  const t = Date.now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO card_events (id, kind, entry_mode, state, rehearsal, title, signup_from, signup_until, content_until, per_author, score_days, created_at, updated_at)
      VALUES (?, 'contest', 'signup', 'open', 1, '{"en":"Cup"}', ?, ?, ?, ?, 28, 0, 0)`).bind(id, t - DAY_MS, t + DAY_MS, t + 2 * DAY_MS, perAuthor),
    ...releaseSchedule(t + 3 * DAY_MS, 7, 4).map((at, i) => env.DB.prepare("INSERT INTO card_event_groups (event_id, no, release_at) VALUES (?, ?, ?)").bind(id, i + 1, at)),
  ]);
}
const setEvent = (state: string, id = "cup") => env.DB.prepare("UPDATE card_events SET state=? WHERE id=?").bind(state, id).run();
/** 內容截止（locked）：報名與內容的截止都過了，第一組還沒放出。 */
const lockContent = () => env.DB.prepare("UPDATE card_events SET signup_until=?1-2, content_until=?1-1 WHERE id='cup'").bind(Date.now()).run();

async function call(method: string, path: string, body?: unknown, token = "author") {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://e.test" + path, {
    method, headers: { ...bearer(token), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }), env, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}
const refused = async (p: ReturnType<typeof call>, status: number, error: string) => { const r = await p; expect([r.status, r.json?.error]).toEqual([status, error]); };
async function enter(...cards: string[]) {
  for (const roleId of cards) expect((await call("PUT", "/v1/me/card-events/cup/entry", { roleId })).status).toBe(200);
}
/** 略過報名的檢查，直接寫一列 entered。 */
const force = (card: string) => env.DB.prepare("INSERT INTO card_event_entries (event_id, provider, source_role_id, member_id, state, entered_at, updated_at) VALUES ('cup', 'arkolink', ?, ?, 'entered', 1, 1)").bind(card, author).run();
const withdraw = (card: string) => call("DELETE", `/v1/me/card-events/cup/entry/${card}`);

/** 照網頁的流程送審；managed=false 是沒有進入託管的舊路徑。 */
async function submit(source: string, managed = true) {
  const view = (await readOwnerVisibility(env, source, "author", await getCard(env.DB, source, "arkolink"))).workVisibility;
  // 現在每次送審都會納管；managed=false 造的是先前留下、沒有公開權限紀錄的待審卡
  const { versionId } = await submitHosted(managed ? env : { ...env, WORK_SHARING_ENABLED: "false" }, {
    memberId: author, account: AUTHOR, role: role({ roleId: source, authorNumId: AUTHOR }), token: "author", rating: GENERAL_RATING, operationId: crypto.randomUUID(), now: Date.now(),
    ...(managed ? { expectedVisibility: { policyRevision: view.policyRevision, approvalRevision: view.approvalRevision } } : {}),
  });
  // 每週登記額度不是這裡要測的：登記算在上上週
  await env.DB.prepare("UPDATE card_registrations SET registered_at=registered_at-?").bind(14 * DAY_MS).run();
  return { version: versionId, id: (await env.DB.prepare("SELECT submission_id FROM hosting_versions WHERE version_id=?").bind(versionId).first<string>("submission_id"))! };
}
async function decide(id: string, verdict: "approve" | "reject" = "approve", reviewer = "reviewer-a") {
  await claim(env.DB, id, reviewer, Date.now());
  return stamp(env.DB, { submissionId: id, memberId: reviewer, verdict, note: verdict === "reject" ? "Needs work" : "", now: Date.now() }, env);
}
/** 報名、送審、過審：卡現在是壓住的。 */
async function hold(source: string) {
  await enter(source);
  const s = await submit(source);
  const result = await decide(s.id);
  return { ...s, result };
}
/** 核准已記下、上架還沒開始就中斷：等補發的普通卡。 */
async function approveUnpublished(source: string) {
  const s = await submit(source);
  await claim(env.DB, s.id, "reviewer-a", Date.now());
  await expect(stamp(env.DB, { submissionId: s.id, memberId: "reviewer-a", verdict: "approve", note: "", now: Date.now() })).rejects.toThrow("visibility_sync_pending");
  return s;
}
async function recover(ahead = HOUR) {
  await reconcileUnfencedPublications(env, Date.now() + ahead);
  await reconcileWorkAccess(env);
}

/** 審核員刪卡的紀錄走到某個狀態（觸發器照常跑）；清除時連內容一起清掉。 */
async function staffDelete(source: string, state: string) {
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO reviewer_card_deletions(removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at)
      SELECT 'del-'||source_role_id,id,provider,source_role_id,'reviewer-a','Synthetic',public_blocked,'hiding',1 FROM cards WHERE source_role_id=?`).bind(source),
    ...(state === "purged" ? [env.DB.prepare("UPDATE reviewer_card_deletions SET state='purging',content_cleared_at=1 WHERE source_role_id=?").bind(source)] : []),
    env.DB.prepare("UPDATE reviewer_card_deletions SET state=? WHERE source_role_id=?").bind(state, source),
  ]);
}

/** 備好符合 write 的寫入之後、整批送出之前先做一件事，重現「檢查之後、寫入之前」被別人搶先。請求內的 D1 session 也算。 */
function racing(write: RegExp, act: () => Promise<unknown>): typeof env {
  let armed = false, done = false;
  const wrap = <T extends object>(db: T): T => new Proxy(db, { get(t, p) {
    const v: any = Reflect.get(t, p);
    if (p === "withSession") return (...a: unknown[]) => wrap(v.apply(t, a));
    if (p === "prepare") return (sql: string) => { armed ||= write.test(sql); return v.call(t, sql); };
    if (p === "batch") return async (list: D1PreparedStatement[]) => { if (armed && !done) { done = true; await act(); } return v.call(t, list); };
    return typeof v === "function" ? v.bind(t) : v;
  } });
  return { ...env, DB: wrap(env.DB) };
}

const first = <T>(sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b).first<T>();
const entryState = async (card: string) => (await first<{ state: string }>("SELECT state FROM card_event_entries WHERE source_role_id=?", card))?.state;
const entryStates = async () => (await env.DB.prepare("SELECT state, COUNT(*) AS n FROM card_event_entries GROUP BY state ORDER BY state").all<{ state: string; n: number }>()).results;
const reviewState = async (id: string) => (await first<{ status: string }>("SELECT status FROM review_submissions WHERE id=?", id))!.status;
const permit = (version: string) => first<{ state: string; recovery_activity_at: number | null }>("SELECT state, recovery_activity_at FROM work_publication_permits WHERE version_id=?", version);
const card = (source: string) => first<{ status: string; approved_version_id: string | null; approved_hosted_role_id: string | null; registered_at: number }>(
  "SELECT status, approved_version_id, approved_hosted_role_id, registered_at FROM cards WHERE source_role_id=?", source);
const access = (source: string) => first<{ access: string; sync_state: string; sync_operation_id: string | null }>("SELECT access, sync_state, sync_operation_id FROM managed_work_access WHERE source_role_id=?", source);
/** 站上與 Harbor 兩邊都沒有公開過這張卡。 */
async function expectPrivate(source: string) {
  const c = await card(source);
  if (c) expect(c).toMatchObject({ approved_version_id: null, approved_hosted_role_id: null });
  expect(["approved", "unlisted"]).not.toContain(c?.status);
  expect((await workPolicyGateway.state(env, "arkolink", source))?.access ?? "private").toBe("private");
  expect((await access(source))?.access ?? "private").toBe("private");
}
const metric = async (operation: string, outcome: string) =>
  Number((await opsMetrics(env.DB)).match(new RegExp(`hearthroom_card_event_total\\{operation="${operation}",outcome="${outcome}"\\} (\\d+)`))?.[1] ?? 0);

const rateCards = async () => {
  for (const source of [A, B, PLAIN]) await writeAuthorRatingDraft(env.DB, author, "arkolink", source, GENERAL_RATING, Date.now());
};
const manage = (source: string, state: string, operationId = crypto.randomUUID(), token = "admin") =>
  call("POST", "/v1/review/card-events/xmas-2026/entries/" + source + "/state", { state, operationId }, token);

describe("live event release", () => {
  beforeEach(rateCards);
  const cutoff = Date.parse("2026-12-25T04:00:00+08:00"), start = cutoff + 4 * HOUR;
  const path = "/v1/me/card-events/xmas-2026/entry";
  const visible = () => env.DB.prepare(`SELECT COUNT(*) AS n FROM cards c WHERE ${listed(true)}`).first("n");
  it("shows a stable card number and title to staff before and after review submission", async () => {
    vi.spyOn(Date, "now").mockReturnValue(cutoff - HOUR);
    expect((await call("PUT", path, { roleId: A })).status).toBe(200);
    const entries = () => eventEntries(env.DB, "xmas-2026", "zh", false);
    const [draft] = await entries();
    expect(draft).toMatchObject({ cardId: expect.stringMatching(/^\d+$/), name: "夜行偵探", review: "none" });
    await submit(A);
    expect(await entries()).toMatchObject([{ cardId: draft!.cardId, review: "pending" }]);
    expect(await env.DB.prepare("SELECT id FROM cards WHERE source_role_id=?").bind(A).first("id")).toBe(Number(draft!.cardId));
  });

  it("keeps unsubmitted adult titles hidden without age verification and clears the snapshot on withdrawal", async () => {
    vi.spyOn(Date, "now").mockReturnValue(cutoff - HOUR);
    await writeAuthorRatingDraft(env.DB, author, "arkolink", A, ADULT_RATING, Date.now());
    expect((await call("PUT", path, { roleId: A })).status).toBe(200);
    const [hidden] = await eventEntries(env.DB, "xmas-2026", "zh", false);
    expect(hidden).toMatchObject({ name: null, adultHidden: true, cardId: expect.stringMatching(/^\d+$/) });
    expect(await eventEntries(env.DB, "xmas-2026", "zh", true)).toMatchObject([{ name: "夜行偵探", cardId: hidden!.cardId }]);
    expect((await call("DELETE", path + "/" + A)).status).toBe(200);
    expect(await first("SELECT signup_preview FROM card_event_entries WHERE source_role_id=?", A)).toEqual({ signup_preview: null });
  });

  it("accepts one explicit signup, including swaps, and closes all three actions four hours before release", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff - 5*DAY_MS - 1);
    await refused(call("PUT", path, { roleId: A }), 409, "event_signup_not_open");
    clock.mockReturnValue(cutoff - 5*DAY_MS);
    expect((await call("PUT", path, { roleId: A })).json.entries).toMatchObject([{ roleId: A, group: 1 }]);
    await refused(call("PUT", path, { roleId: B }), 409, "event_entry_limit");
    const old = await submit(A);
    await decide(old.id);
    clock.mockReturnValue(cutoff - 1);
    expect((await call("PUT", path, { roleId: B, replaceRoleId: A })).json.entries).toMatchObject([{ roleId: B, group: 1 }]);
    expect(await first("SELECT 1 FROM card_event_release_queue")).toBeNull();
    clock.mockReturnValue(cutoff);
    await refused(call("PUT", path, { roleId: PLAIN }), 409, "event_signup_closed");
    await refused(call("PUT", path, { roleId: A, replaceRoleId: B }), 409, "event_signup_closed");
    await refused(call("DELETE", path + "/" + B), 409, "event_signup_closed");
    await assertEntryEditable(env.DB, "arkolink", B, start - 1, author);
    await expect(assertEntryEditable(env.DB, "arkolink", B, start, author)).rejects.toThrow("event_content_locked");
    expect((await manage(B, "grant_update")).status).toBe(200);
    clock.mockReturnValue(start + HOUR);
    const late = await submit(B);
    await decide(late.id);
    await releaseEventCards(env, Date.now());
    await expectPrivate(A);
    expect(await card(B)).toMatchObject({ status: "approved", registered_at: start + HOUR });
    clock.mockReturnValue(start + 2*HOUR);
    expect((await manage(B, "grant_update")).status).toBe(200);
    const update = await submit(B);
    await decide(update.id);
    expect(await card(B)).toMatchObject({ status: "approved", approved_version_id: update.version, registered_at: start + HOUR });
    await refused(call("PUT", path, { roleId: PLAIN }), 409, "event_signup_closed");
  });

  it("publishes ordinary updates after the pause, including after settlement", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff - HOUR);
    expect((await call("PUT", path, { roleId: A })).status).toBe(200);
    const initial = await submit(A);
    await decide(initial.id);
    clock.mockReturnValue(cutoff);
    await queueEntryReviews(env, cutoff);
    expect(await first("SELECT 1 FROM hosting_seal_jobs")).toBeNull();
    clock.mockReturnValue(start);
    await releaseEventCards(env, start);
    const resume = Date.parse("2026-12-31T04:00:00+08:00");
    await expect(assertEntryEditable(env.DB, "arkolink", A, resume - 1)).rejects.toThrow("event_content_locked");
    try {
      for (const at of [resume, resume + 10 * DAY_MS]) {
        clock.mockReturnValue(at);
        if (at > resume) await setEvent("settled", "xmas-2026");
        await assertEntryEditable(env.DB, "arkolink", A, at);
        const update = await submit(A);
        await decide(update.id);
        expect(await card(A)).toMatchObject({ status: "approved", approved_version_id: update.version, registered_at: start });
      }
    } finally {
      await setEvent("open", "xmas-2026");
    }
  });

  it("queues an unsubmitted private entry exactly once at signup close without an author token", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff - HOUR);
    expect((await call("PUT", path, { roleId: A })).status).toBe(200);
    const jobs = () => first("SELECT state,expected_epoch FROM hosting_seal_jobs");
    await queueEntryReviews(env, cutoff - 1);
    expect(await jobs()).toBeNull();
    clock.mockReturnValue(cutoff);
    await queueEntryReviews(env, cutoff);
    await queueEntryReviews(env, cutoff);
    expect(await jobs()).toMatchObject({ state: "queued", expected_epoch: 1 });
    expect(await first("SELECT count(*) AS n FROM hosting_seal_jobs")).toEqual({n:1});
  });

  it("keeps an entry for the next run when signup-close queueing hits a transient D1 error", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff - HOUR);
    expect((await call("PUT", path, { roleId: A })).status).toBe(200);
    clock.mockReturnValue(cutoff);
    const flaky = { ...env, DB: new Proxy(env.DB, { get(t, p) {
      const v: any = Reflect.get(t, p);
      if (p === "batch") return async () => { throw new Error("D1_ERROR: Network connection lost."); };
      return typeof v === "function" ? v.bind(t) : v;
    } }) };
    await queueEntryReviews(flaky, cutoff);
    expect(await first("SELECT auto_status FROM card_event_entries WHERE source_role_id=?", A)).toEqual({ auto_status: "ready" });
    await queueEntryReviews(env, cutoff + 60_000);
    expect(await first("SELECT state FROM hosting_seal_jobs")).toEqual({ state: "queued" });
  });

  it("stops retrying a transient failure 30 minutes after signup close so it cannot block later entries", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff - HOUR);
    expect((await call("PUT", path, { roleId: A })).status).toBe(200);
    clock.mockReturnValue(cutoff + 30 * 60_000);
    const flaky = { ...env, DB: new Proxy(env.DB, { get(t, p) {
      const v: any = Reflect.get(t, p);
      if (p === "batch") return async () => { throw new Error("D1_ERROR: Network connection lost."); };
      return typeof v === "function" ? v.bind(t) : v;
    } }) };
    await queueEntryReviews(flaky, cutoff + 30 * 60_000);
    expect(await first("SELECT auto_status FROM card_event_entries WHERE source_role_id=?", A)).toEqual({ auto_status: "failed" });
  });

  it("marks an entry failed when signup-close queueing hits a deterministic D1 error", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff - HOUR);
    expect((await call("PUT", path, { roleId: A })).status).toBe(200);
    clock.mockReturnValue(cutoff);
    const broken = { ...env, DB: new Proxy(env.DB, { get(t, p) {
      const v: any = Reflect.get(t, p);
      if (p === "batch") return async () => { throw new Error("D1_ERROR: CHECK constraint failed: synthetic: SQLITE_CONSTRAINT"); };
      return typeof v === "function" ? v.bind(t) : v;
    } }) };
    await queueEntryReviews(broken, cutoff);
    expect(await first("SELECT auto_status FROM card_event_entries WHERE source_role_id=?", A)).toEqual({ auto_status: "failed" });
  });

  describe("an entry short of quota at signup close", () => {
    const entry = (source = A) => first<{ auto_status: string | null; auto_consent: string | null; auto_version: string | null; device_hash: string | null }>(
      "SELECT auto_status,auto_consent,auto_version,device_hash FROM card_event_entries WHERE source_role_id=?", source);
    const jobs = async () => (await env.DB.prepare("SELECT source_role_id AS role,state,pack_id AS pack FROM hosting_seal_jobs ORDER BY created_at,source_role_id").all()).results;
    const grant = (id = "pack-1", member = author) => env.DB.prepare("INSERT INTO registration_packs(id,member_id,granted,reason,granted_by,operation_id,created_at) VALUES(?,?,1,'Synthetic',?,?,?)")
      .bind(id, member, manager, "op-" + id, Date.now()).run();
    // 屆次是遷移建的，resetDb 不會重建：改過的時間與張數要自己還原
    afterEach(() => env.DB.prepare("UPDATE card_events SET signup_until=?, content_until=?, per_author=1 WHERE id='xmas-2026'").bind(cutoff, start).run());
    /** 這週三次免費額度都用完，時鐘停在報名截止。 */
    async function short() {
      const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff - HOUR);
      expect((await call("PUT", path, { roleId: A })).status).toBe(200);
      await env.DB.batch([1, 2, 3].map((n) => env.DB.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at) VALUES ('arkolink',?,?,?)")
        .bind(AUTHOR, "used-" + n, cutoff - 2 * HOUR)));
      clock.mockReturnValue(cutoff);
      return async (at: number) => { clock.mockReturnValue(at); await queueEntryReviews(env, at); };
    }

    it("waits with the signup consent, then sends exactly once after a pack arrives", async () => {
      const run = await short();
      await run(cutoff);
      expect(await entry()).toMatchObject({ auto_status: "waiting", auto_consent: expect.any(String) });
      await run(cutoff + 2 * HOUR);
      expect([await jobs(), (await entry())!.auto_status]).toEqual([[], "waiting"]);
      await grant();
      await run(cutoff + 2 * HOUR + 60_000);
      await run(cutoff + 2 * HOUR + 120_000);
      expect(await jobs()).toEqual([{ role: A, state: "queued", pack: "pack-1" }]);
      expect(await entry()).toMatchObject({ auto_status: "queued", auto_consent: null, device_hash: null });
    });

    it("shows the author and staff that it is waiting, and until when", async () => {
      const run = await short();
      await run(cutoff);
      const mine = (await call("GET", "/v1/me/card-events/xmas-2026")).json;
      expect(mine.entries).toMatchObject([{ roleId: A, review: "none", autoStatus: "waiting", waitsUntil: start }]);
      expect(await eventEntries(env.DB, "xmas-2026", "zh", false)).toMatchObject([{ autoStatus: "waiting" }]);
    });

    it("fails at content close, after one last look at the quota", async () => {
      const run = await short();
      await run(cutoff);
      await run(start - 1);
      expect((await entry())!.auto_status).toBe("waiting");
      await run(start);
      expect(await entry()).toMatchObject({ auto_status: "failed", auto_consent: null, device_hash: null });
      expect(await jobs()).toEqual([]);
    });

    it("still sends a pack that arrived in the last minute", async () => {
      const run = await short();
      await run(cutoff);
      await grant();
      await run(start);
      expect(await jobs()).toMatchObject([{ role: A, pack: "pack-1" }]);
    });

    it("goes back to waiting when another card took the quota while this one was being sealed", async () => {
      const run = await short();
      await run(cutoff);
      await grant();
      await run(cutoff + 60_000);
      const sealFails = (error: string) => env.DB.batch([
        env.DB.prepare("UPDATE hosting_seal_jobs SET state='failed', last_error=? WHERE state='queued'").bind(error),
        env.DB.prepare("UPDATE hosting_versions SET state='failed' WHERE state='preparing'"),
      ]);
      await env.DB.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at,pack_id) VALUES ('arkolink',?,'other-card',?,'pack-1')").bind(AUTHOR, cutoff + 60_000).run();
      await sealFails("403:weekly_quota_exceeded");
      expect((await entry())!.auto_status).toBe("failed");
      await run(cutoff + 120_000);
      expect(await entry()).toMatchObject({ auto_status: "waiting", auto_consent: expect.any(String) });
      await grant("pack-2");
      await run(cutoff + 180_000);
      expect(await jobs()).toEqual([{ role: A, state: "failed", pack: "pack-1" }, { role: A, state: "queued", pack: "pack-2" }]);
      // 名額以外的原因、或期限已經過了，都照樣是未成功
      await sealFails("403:content_rejected");
      await run(cutoff + 240_000);
      expect((await entry())!.auto_status).toBe("failed");
      await env.DB.prepare("UPDATE hosting_seal_jobs SET last_error='403:weekly_quota_exceeded'").run();
      await run(start);
      expect((await entry())!.auto_status).toBe("failed");
    });

    it("is not held up by refused entries of an event whose quota week is over", async () => {
      const run = await short();
      await run(cutoff);
      await grant();
      await run(cutoff + 60_000);
      await env.DB.prepare("UPDATE registration_packs SET member_id=?").bind(manager).run();
      await env.DB.batch([
        env.DB.prepare("UPDATE hosting_seal_jobs SET state='failed', last_error='403:weekly_quota_exceeded'"),
        env.DB.prepare("UPDATE hosting_versions SET state='failed'"),
      ]);
      const refused = (role: string) => [
        env.DB.prepare("INSERT INTO works VALUES (?,?,'arkolink',?,0)").bind("w-" + role, author, role),
        env.DB.prepare("INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,rating,rating_answers,created_at,state,visibility_consent) VALUES (?,?,?,?,?,'arkolink','PG','[]',0,'failed','{}')").bind("v-" + role, "w-" + role, author, "v-" + role, role),
        env.DB.prepare(`INSERT INTO hosting_seal_jobs(version_id,work_id,member_id,provider,source_role_id,account_num_id,expected_epoch,rating_json,draft_role_json,state,last_error,next_attempt_at,created_at,updated_at)
          VALUES (?,?,?,'arkolink',?,?,1,'{}','{}','failed','403:weekly_quota_exceeded',0,0,0)`).bind("v-" + role, "w-" + role, author, role, AUTHOR),
        env.DB.prepare("INSERT INTO card_event_entries(event_id,provider,source_role_id,member_id,state,entered_at,updated_at,auto_status,auto_version) VALUES (?,'arkolink',?,?,'entered',1,1,'failed',?)").bind("aaa-older", role, author, "v-" + role),
      ];
      await env.DB.prepare(`INSERT INTO card_events(id,kind,entry_mode,state,rehearsal,title,signup_from,signup_until,content_until,per_author,created_at,updated_at)
        SELECT 'aaa-older',kind,entry_mode,state,rehearsal,title,signup_from,?,?,1,created_at,updated_at FROM card_events WHERE id='xmas-2026'`).bind(cutoff - 7 * DAY_MS, start + DAY_MS).run();
      try {
        await env.DB.batch(Array.from({ length: 10 }, (_, i) => refused("old-" + i)).flat());
        expect((await entry())!.auto_status).toBe("failed");
        await run(cutoff + 120_000);
        expect((await entry())!.auto_status).toBe("waiting");
      } finally {
        await env.DB.prepare("DELETE FROM card_event_entries WHERE event_id='aaa-older'").run();
        await env.DB.prepare("DELETE FROM card_events WHERE id='aaa-older'").run();
      }
    });

    it("stops sending a card that sealing keeps refusing for quota", async () => {
      const run = await short();
      await env.DB.prepare("DELETE FROM card_registrations").run();
      for (let minute = 0; minute < 6; minute++) {
        await run(cutoff + minute * 60_000);
        await env.DB.batch([
          env.DB.prepare("UPDATE hosting_seal_jobs SET state='failed', last_error='403:weekly_quota_exceeded' WHERE state='queued'"),
          env.DB.prepare("UPDATE hosting_versions SET state='failed' WHERE state='preparing'"),
        ]);
      }
      expect([(await jobs()).length, (await entry())!.auto_status]).toEqual([3, "failed"]);
    });

    it("keeps waiting when staff move the dates while the old ones are being applied", async () => {
      const run = await short();
      await run(cutoff);
      const real = env.DB;
      const DB = new Proxy(real, { get(db, key) {
        if (key !== "prepare") { const v = Reflect.get(db, key); return typeof v === "function" ? v.bind(db) : v; }
        return (sql: string) => {
          const statement = db.prepare(sql);
          if (!sql.startsWith("UPDATE card_event_entries SET auto_status=?, auto_consent=NULL")) return statement;
          return { bind: (...values: unknown[]) => ({ run: async () => {
            await db.prepare("UPDATE card_events SET signup_until=signup_until+3600000, revision=revision+1 WHERE id='xmas-2026'").run();
            return statement.bind(...values).run();
          } }) };
        };
      } });
      vi.spyOn(Date, "now").mockReturnValue(start);
      await queueEntryReviews({ ...env, DB } as typeof env, start);
      expect(await entry()).toMatchObject({ auto_status: "waiting", auto_consent: expect.any(String) });
      expect((await first<{ n: number }>("SELECT COALESCE(SUM(value),0) AS n FROM ops_metrics WHERE operation='quota_wait' AND outcome='expired'"))!.n).toBe(0);
    });

    it("does not spend the next week's quota", async () => {
      const run = await short();
      const week = Date.parse("2026-12-28T08:00:00+08:00");
      await env.DB.prepare("UPDATE card_events SET content_until=? WHERE id='xmas-2026'").bind(week + DAY_MS).run();
      await run(cutoff);
      expect((await call("GET", "/v1/me/card-events/xmas-2026")).json.entries).toMatchObject([{ waitsUntil: week }]);
      await run(week - 1);
      expect((await entry())!.auto_status).toBe("waiting");
      await run(week);
      expect([(await entry())!.auto_status, await jobs()]).toEqual(["failed", []]);
    });

    it("stops waiting once the author changes the card", async () => {
      const run = await short();
      await run(cutoff);
      savedContent(A);
      await grant();
      await run(cutoff + HOUR);
      expect([(await entry())!.auto_status, await jobs()]).toEqual(["edited", []]);
      expect((await call("GET", "/v1/me/card-events/xmas-2026")).json.entries).toMatchObject([{ autoStatus: "edited" }]);
    });

    it("sends nothing after the author submits the card", async () => {
      const run = await short();
      await run(cutoff);
      vi.spyOn(Date, "now").mockReturnValue(cutoff + HOUR);
      await env.DB.prepare("DELETE FROM card_registrations WHERE source_role_id LIKE 'used-%'").run();
      const own = await submit(A);
      await run(cutoff + HOUR + 60_000);
      expect([(await entry())!.auto_status, await jobs()]).toEqual(["skipped", []]);
      expect(await reviewState(own.id)).toBe("pending");
    });

    it("drops the wait when staff withdraw the entry", async () => {
      const run = await short();
      await run(cutoff);
      await grant();
      await removeEntry(env, { eventId: "xmas-2026", provider: "arkolink", roleId: A, reason: "Synthetic", actor: manager, operationId: crypto.randomUUID(), now: Date.now() });
      await run(cutoff + HOUR);
      expect([await entry(), await jobs()]).toMatchObject([{ auto_status: null, auto_consent: null }, []]);
    });

    it("keeps waiting through a transient failure long after signup close", async () => {
      const run = await short();
      await run(cutoff);
      await grant();
      const at = cutoff + 2 * HOUR;
      vi.spyOn(Date, "now").mockReturnValue(at);
      const flaky = { ...env, DB: new Proxy(env.DB, { get(t, p) {
        const v: any = Reflect.get(t, p);
        if (p === "batch") return async () => { throw new Error("D1_ERROR: Network connection lost."); };
        return typeof v === "function" ? v.bind(t) : v;
      } }) };
      await queueEntryReviews(flaky, at);
      expect((await entry())!.auto_status).toBe("waiting");
      await run(at + 60_000);
      expect(await jobs()).toMatchObject([{ role: A }]);
    });

    it("an unrelated seal in progress does not count against an entry that cannot wait", async () => {
      const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff - HOUR);
      expect((await call("PUT", path, { roleId: A })).status).toBe(200);
      await env.DB.batch([1, 2].map((n) => env.DB.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at) VALUES ('arkolink',?,?,?)").bind(AUTHOR, "used-" + n, cutoff - 2 * HOUR)));
      await env.DB.batch([
        env.DB.prepare("UPDATE card_events SET content_until=signup_until WHERE id='xmas-2026'"),
        env.DB.prepare("INSERT INTO works VALUES ('busy-work',?,'arkolink','busy',0)").bind(author),
        env.DB.prepare("INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,rating,rating_answers,created_at) VALUES ('busy-v','busy-work',?,'busy-v','busy','arkolink','PG','[]',0)").bind(author),
        env.DB.prepare(`INSERT INTO hosting_seal_jobs(version_id,work_id,member_id,provider,source_role_id,account_num_id,expected_epoch,rating_json,draft_role_json,next_attempt_at,created_at,updated_at)
          VALUES ('busy-v','busy-work',?,'arkolink','busy',?,1,'{}','{}',0,0,0)`).bind(author, AUTHOR),
      ]);
      clock.mockReturnValue(cutoff);
      await queueEntryReviews(env, cutoff);
      expect((await entry())!.auto_status).toBe("queued");
    });

    it("fails at once when the event has no later content close", async () => {
      const run = await short();
      await env.DB.prepare("UPDATE card_events SET content_until=signup_until WHERE id='xmas-2026'").run();
      await run(cutoff);
      expect((await entry())!.auto_status).toBe("failed");
    });

    it("does not let waiting entries take the places of sendable ones", async () => {
      vi.spyOn(Date, "now").mockReturnValue(cutoff - HOUR);
      expect((await call("PUT", path, { roleId: A })).status).toBe(200);
      const { auto_consent } = (await entry())!;
      await env.DB.batch(Array.from({ length: 12 }, (_, i) => env.DB.prepare(`INSERT INTO card_event_entries(event_id,provider,source_role_id,member_id,state,group_no,entered_at,updated_at,auto_status,auto_consent)
        VALUES ('xmas-2026','arkolink',?,?,'entered',1,?,?,'waiting',?)`).bind("wait-" + i, author, i + 1, i + 1, auto_consent)));
      vi.spyOn(Date, "now").mockReturnValue(cutoff);
      await queueEntryReviews(env, cutoff);
      expect(await jobs()).toMatchObject([{ role: A, state: "queued" }]);
    });

    it("looks at every waiting entry in turn when there are more than ten", async () => {
      const run = await short();
      await run(cutoff);
      await env.DB.batch(Array.from({ length: 12 }, (_, i) => env.DB.prepare(`INSERT INTO card_event_entries(event_id,provider,source_role_id,member_id,state,group_no,entered_at,updated_at,auto_status,auto_consent)
        VALUES ('xmas-2026','arkolink',?,?,'entered',1,?,?,'waiting','{}')`).bind("wait-" + i, author, i + 1, i + 1)));
      // 沒有託管資料、但還在同步中的卡會一直留著等，用來佔住前面的位置
      const real = await first<Record<string, unknown>>("SELECT * FROM managed_work_access WHERE source_role_id=?", A);
      await env.DB.batch(Array.from({ length: 12 }, (_, i) => env.DB.prepare("INSERT INTO works VALUES (?,?,'arkolink',?,0)").bind("wait-work-" + i, author, "wait-" + i)));
      await env.DB.batch(Array.from({ length: 12 }, (_, i) => {
        const row = { ...real!, work_id: "wait-work-" + i, source_role_id: "wait-" + i, sync_state: "changing", sync_operation_id: "wait-op-" + i };
        return env.DB.prepare(`INSERT INTO managed_work_access(${Object.keys(row).join()}) VALUES (${Object.keys(row).map(() => "?").join()})`).bind(...Object.values(row));
      }));
      await grant();
      await run(cutoff + 60_000);
      await run(cutoff + 120_000);
      expect(await jobs()).toMatchObject([{ role: A, pack: "pack-1" }]);
    });

    it("gives one free use to one of the author's two entries and keeps the other waiting", async () => {
      await env.DB.prepare("UPDATE card_events SET per_author=2 WHERE id='xmas-2026'").run();
      const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff - 2 * HOUR);
      expect((await call("PUT", path, { roleId: A })).status).toBe(200);
      clock.mockReturnValue(cutoff - HOUR);
      expect((await call("PUT", path, { roleId: B })).status).toBe(200);
      await env.DB.batch([1, 2].map((n) => env.DB.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at) VALUES ('arkolink',?,?,?)").bind(AUTHOR, "used-" + n, cutoff - 2 * HOUR)));
      const run = async (at: number) => { clock.mockReturnValue(at); await queueEntryReviews(env, at); };
      await run(cutoff);
      expect(await jobs()).toEqual([{ role: A, state: "queued", pack: null }]);
      expect((await entry(B))!.auto_status).toBe("waiting");
      await grant();
      await run(cutoff + 60_000);
      expect((await jobs()).length).toBe(1);
      // 前一張封存完成、扣掉最後一次免費名額，後一張才用補充包
      await env.DB.batch([
        env.DB.prepare("UPDATE hosting_seal_jobs SET state='done' WHERE source_role_id=?").bind(A),
        env.DB.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at) VALUES ('arkolink',?,?,?)").bind(AUTHOR, A, cutoff + 60_000),
      ]);
      await run(cutoff + 120_000);
      expect(await jobs()).toMatchObject([{ role: A }, { role: B, state: "queued", pack: "pack-1" }]);
    });
  });

  async function liveCup() {
    await env.DB.batch([
      env.DB.prepare("UPDATE card_events SET rehearsal=0 WHERE id='cup'"),
      env.DB.prepare("DELETE FROM card_event_groups WHERE event_id='cup' AND no>1"),
      env.DB.prepare("UPDATE card_event_groups SET release_at=? WHERE event_id='cup'").bind(start),
      env.DB.prepare("UPDATE card_events SET signup_from=?,signup_until=?,content_until=? WHERE id='cup'").bind(start-3*DAY_MS,start,start),
    ]);
  }

  it("a queued card adds no per-card reads to the public board", async () => {
    vi.spyOn(Date, "now").mockReturnValue(start - 2*DAY_MS);
    await liveCup();
    await env.DB.batch(Array.from({ length: 200 }, (_, i) => env.DB.prepare(
      "INSERT INTO cards(id,source_role_id,author_num_id,author_name,names,summaries,tags,registered_at,last_synced_at,status,provider) VALUES (?,?,1,'A','{}','{}','[]',0,0,'approved','arkolink')",
    ).bind(700_000 + i, "board-" + i)));
    const reads = async () => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM cards c WHERE ${listed(true)}`).all()).meta.rows_read;
    const empty = await reads();
    await hold(A);
    expect(await first("SELECT 1 FROM card_event_release_queue")).not.toBeNull();
    expect(await visible()).toBe(200);
    // 卡片多了 A 這一列；其餘不應隨候選卡數成長。
    expect((await reads()) - empty).toBeLessThan(20);
  });

  it("a draft-transfer hold on one queued card does not keep the rest of its group off the board", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(start - 2*DAY_MS);
    await liveCup();
    await hold(A);
    await hold(B);
    const num = await first<{ num: number }>("SELECT num FROM card_numbers WHERE source_role_id=?", A);
    await env.DB.prepare(`INSERT INTO draft_transfer_gate_events(request_id,scope,provider,source_role_id,card_num,operation,generation,phase,baseline_digest,receipt_hash,evidence_hash,payload,created_at)
      VALUES('request-hold','test-db','arkolink',?,?,'operation',1,'held','','','','hold',0)`).bind(A, num!.num).run();
    clock.mockReturnValue(start);
    await releaseEventCards(env, start);
    clock.mockReturnValue(start + 6*60000);
    await reconcileUnfencedPublications(env, Date.now()).catch(() => {});
    await releaseEventCards(env, Date.now());
    expect(await card(B)).toMatchObject({ status: "approved", registered_at: start });
    expect(await visible()).toBe(1);
    expect(await first("SELECT 1 FROM card_event_release_queue WHERE card_id=(SELECT id FROM cards WHERE source_role_id=?)", A)).not.toBeNull();
    // 解鎖後下一輪照常處理，佇列清空。
    const gate = (phase: string, receipt = "") => env.DB.prepare(`INSERT INTO draft_transfer_gate_events(request_id,scope,provider,source_role_id,card_num,operation,generation,phase,baseline_digest,receipt_hash,evidence_hash,payload,created_at)
      VALUES(?,'test-db','arkolink',?,?,'operation',1,?,?,?,?,'{}',1)`).bind("request-" + phase, A, num!.num, phase, "d".repeat(64), receipt, receipt).run();
    await gate("prepared");
    await gate("released", "a".repeat(64));
    clock.mockReturnValue(start + 12*60000);
    await reconcileUnfencedPublications(env, Date.now());
    await releaseEventCards(env, Date.now());
    expect(await first("SELECT 1 FROM card_event_release_queue")).toBeNull();
    // 它自己照補發節奏上榜，上榜時間仍是開賽時間。
    clock.mockReturnValue(start + 30*60000);
    await recover(0);
    expect(await visible()).toBe(2);
    expect(await card(A)).toMatchObject({ status: "approved", registered_at: start });
  });

  it("hidden entries stay private without blocking their group when a retry is due", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(start - 2*DAY_MS);
    await liveCup();
    await hold(A);
    await hold(B);
    await staffDelete(A, "hidden");
    await enter(PLAIN);
    const late = await submit(PLAIN);
    clock.mockReturnValue(start);
    await releaseEventCards(env, start);
    await expectPrivate(A);
    await decide(late.id);
    expect(await visible()).toBe(0);
    expect((await call("GET", "/v1/card-events")).json.nextAt).toBe(start + 30000);
    clock.mockReturnValue(start + 6*60000);
    await reconcileUnfencedPublications(env, Date.now());
    await releaseEventCards(env, Date.now());
    await expectPrivate(A);
    expect(await visible()).toBe(2);
    expect(await card(B)).toMatchObject({ status: "approved", registered_at: start });
  });

  it("two approvals at different times stay off all boards until the same release, then share the ranking clock", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(start - 2*DAY_MS);
    await liveCup();
    await hold(A);
    clock.mockReturnValue(start - HOUR);
    await hold(B);
    await releaseEventCards(env, start);
    await rankMaintenance(env, Date.now(), 0);
    await expectPrivate(A);
    await expectPrivate(B);
    expect(await visible()).toBe(0);
    expect(await first("SELECT 1 FROM rank_publications")).toBeNull();
    clock.mockReturnValue(start);
    const commit = workPolicyGateway.commit;
    const seen: unknown[] = [];
    vi.spyOn(workPolicyGateway, "commit").mockImplementation(async (...args) => {
      seen.push(await visible());
      return commit(...args);
    });
    await releaseEventCards(env, start);
    await releaseEventCards(env, start + 60000);
    expect(seen).toEqual([0, 0]);
    expect(await visible()).toBe(2);
    expect([(await card(A))?.registered_at, (await card(B))?.registered_at]).toEqual([start, start]);
    expect((await env.DB.prepare("SELECT published_at FROM hosting_versions").all()).results).toEqual([{published_at:start}, {published_at:start}]);
    await rankMaintenance(env, start, 0);
    expect((await env.DB.prepare("SELECT published_at FROM rank_publications").all()).results).toEqual([{published_at:start}, {published_at:start}]);
  });

  describe("bringing a released card back", () => {
    /** 替身後端預設不比對內容；這裡讓核准過、沒有存過新內容的卡回報「跟核准版相同」。 */
    let edited: Set<string>;
    beforeEach(() => {
      edited = new Set();
      const owner = workPolicyGateway.owner;
      vi.spyOn(workPolicyGateway, "owner").mockImplementation(async (...args) => {
        const view = await owner(...args);
        if (!view.approvedRoleId) return view;
        return edited.has(args[2]) ? { ...view, restorable: false, revisionState: "changed", restoreReason: "content_changed" }
          : { ...view, restorable: view.restriction === "none", revisionState: "same", restoreReason: "none" };
      });
    });
    async function setAccess(source: string, targetAccess: string, on: typeof env = env) {
      const { json } = await call("GET", `/v1/me/cards/${source}/visibility`);
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(`https://e.test/v1/me/cards/${source}/visibility`, {
        method: "POST", headers: { ...bearer("author"), "Content-Type": "application/json" },
        body: JSON.stringify({ operationId: crypto.randomUUID(), targetAccess, expectedPolicyRevision: json.workVisibility.policyRevision, expectedApprovalRevision: json.workVisibility.approvalRevision }),
      }), on, ctx);
      await waitOnExecutionContext(ctx);
      return { status: res.status, json: (await res.json().catch(() => null)) as any };
    }
    const row = () => first("SELECT group_no,entered_at,update_credits,state FROM card_event_entries WHERE source_role_id=?", A);
    /** 隨賽事放出，然後作者改成僅自己。 */
    async function releasedThenPrivate() {
      const clock = vi.spyOn(Date, "now").mockReturnValue(start - 2 * DAY_MS);
      await liveCup();
      await hold(A);
      clock.mockReturnValue(start + HOUR);
      await env.DB.prepare("UPDATE card_events SET content_resume_at=? WHERE id='cup'").bind(start + 5 * DAY_MS).run();
      await releaseEventCards(env, start + HOUR);
      await releaseEventCards(env, start + HOUR);
      expect(await visible()).toBe(1);
      expect((await setAccess(A, "private")).status).toBe(200);
      expect(await visible()).toBe(0);
      return clock;
    }

    it("goes back to public by itself when nothing changed, during the pause and after the event", async () => {
      const clock = await releasedThenPrivate();
      const before = [await row(), (await card(A))!.registered_at];
      expect((await setAccess(A, "public")).json).toMatchObject({ workVisibility: { access: "public" } });
      expect(await visible()).toBe(1);
      expect([await row(), (await card(A))!.registered_at]).toEqual(before);
      clock.mockReturnValue(start + 60 * DAY_MS);
      await setEvent("settled");
      expect((await setAccess(A, "private")).status).toBe(200);
      expect((await setAccess(A, "public")).status).toBe(200);
    });

    it("still needs a review for changed content, and stays closed to link holders", async () => {
      await releasedThenPrivate();
      await refused(setAccess(A, "unlisted"), 409, "event_entry_locked");
      edited.add(A);
      await refused(setAccess(A, "public"), 409, "review_required");
      expect(await visible()).toBe(0);
      edited.delete(A); // 改回核准過的內容
      expect((await setAccess(A, "public")).status).toBe(200);
    });

    it("does not undo a moderation restriction", async () => {
      await releasedThenPrivate();
      await env.DB.prepare("UPDATE cards SET public_blocked=1 WHERE source_role_id=?").bind(A).run();
      expect((await setAccess(A, "public")).status).toBe(409);
      expect(await visible()).toBe(0);
    });

    it.each([
      ["a rehearsal", "UPDATE card_events SET rehearsal=1 WHERE id='cup'"],
      ["a group whose time has not come", `UPDATE card_event_groups SET release_at=${start + DAY_MS} WHERE event_id='cup'`],
      ["a card that never went public", "UPDATE cards SET last_public_version_id=NULL"],
    ])("stays locked for %s", async (_name, change) => {
      await releasedThenPrivate();
      await env.DB.prepare(change).run();
      await refused(setAccess(A, "public"), 409, "event_entry_locked");
      expect(await visible()).toBe(0);
    });

    it("is refused when the release stops counting between the check and the write", async () => {
      await releasedThenPrivate();
      const late = racing(/INSERT OR IGNORE INTO author_visibility_operations/, () => env.DB.prepare("UPDATE card_events SET rehearsal=1 WHERE id='cup'").run());
      expect((await setAccess(A, "public", late)).status).toBe(409);
      expect(await visible()).toBe(0);
    });
  });

  it("labels entered cards in the review queue and detail, keeping regular submissions separate", async () => {
    await env.DB.prepare("UPDATE card_events SET intro=? WHERE id='cup'")
      .bind(JSON.stringify({ en: "Submit an original story.", "zh-Hant": "請繳交原創故事。" })).run();
    await enter(A);
    const s = await submit(A);
    await submit(PLAIN);
    const queue = await call("GET", "/v1/review/queue?tab=entries&lang=en", undefined, "mod");
    expect(queue.json.counts).toMatchObject({ entries: 1, new: 1 });
    expect(queue.json.items).toMatchObject([{ id: s.id, event: { id: "cup", title: "Cup" } }]);
    expect((await call("GET", "/v1/review/queue?tab=new", undefined, "mod")).json.items).toHaveLength(1);
    await claim(env.DB, s.id, mod, Date.now());
    expect((await call("GET", `/v1/review/${s.id}/detail?lang=en`, undefined, "mod")).json.submission.event).toEqual({ id: "cup", title: "Cup", intro: "Submit an original story." });
    expect((await call("GET", `/v1/review/${s.id}/detail?lang=zh-Hant`, undefined, "mod")).json.submission.event.intro).toBe("請繳交原創故事。");
    await eventsGate("off");
    expect((await call("GET", `/v1/review/${s.id}/detail`, undefined, "mod")).json.submission).not.toHaveProperty("event");
    expect((await call("GET", "/v1/review/queue?tab=entries", undefined, "mod")).status).toBe(404);
    const plain = (await call("GET", "/v1/review/queue?tab=new", undefined, "mod")).json;
    expect(plain.items).toHaveLength(2);
    expect(plain.items[0]).not.toHaveProperty("event");
    expect(plain.counts).not.toHaveProperty("entries");
  });
});

describe("holding an approved entry", () => {
  it("approval does not publish an entered card", async () => {
    await enter(A);
    const s = await submit(A);
    const before = await card(A);
    const result = await decide(s.id);
    expect(result).toMatchObject({ cardStatus: "pending", approvals: 1, required: 1 });
    expect(result.submission.status).toBe("pending");
    // 送審時就有登記時間；核准沒有把它改成上榜時間
    expect(await card(A)).toEqual(before);
    expect(before!.status).toBe("pending");
    expect(await permit(s.version)).toEqual({ state: "prepared", recovery_activity_at: null });
    expect(await access(A)).toEqual({ access: "private", sync_state: "complete", sync_operation_id: null });
    expect(await first("SELECT 1 AS ok FROM work_review_decisions WHERE submission_id=?", s.id)).toEqual({ ok: 1 });
    expect(await entryState(A)).toBe("entered");
    await expectPrivate(A);
    const mine = await call("GET", "/v1/me/card-events/cup");
    expect(mine.json.entries).toMatchObject([{ roleId: A, review: "approved" }]);
  });

  // 遊戲投稿跟卡片同一次決定（0227）：收錄要等送審單真的通過，壓住期間遊戲也不能先上
  it.each([["with the game", undefined, "pending"], ["without the game", "Not a game", "denied"]] as const)("approving %s still holds the card", async (_, gameSkipReason, game) => {
    await enter(A);
    const s = await submit(A);
    await env.DB.prepare(`INSERT INTO card_game_reviews(version_id,card_id,engine,how_to_play,status,generation,created_at,author_tags,promo_images)
      SELECT ?,card_id,'none','','pending','g1',1,'[]','[]' FROM review_submissions WHERE id=?`).bind(s.version, s.id).run();
    await claim(env.DB, s.id, "reviewer-a", Date.now());
    const result = await stamp(env.DB, { submissionId: s.id, memberId: "reviewer-a", verdict: "approve", note: "", now: Date.now(), ...(gameSkipReason ? { gameSkipReason } : {}) }, env);
    expect(result).toMatchObject({ cardStatus: "pending", submission: { status: "pending" } });
    await recover();
    expect(await first("SELECT status FROM card_game_reviews WHERE version_id=?", s.version)).toEqual({ status: game });
    expect(await first("SELECT is_game FROM cards WHERE source_role_id=?", A)).toEqual({ is_game: 0 });
    expect(await permit(s.version)).toEqual({ state: "prepared", recovery_activity_at: null });
    await expectPrivate(A);
  });

  it("neither recovery path publishes it", async () => {
    const s = await hold(A);
    // 就算補發時間又被寫回來，補發也只會再壓住一次
    await env.DB.prepare("UPDATE work_publication_permits SET recovery_activity_at=1 WHERE version_id=?").bind(s.version).run();
    await recover();
    expect(await permit(s.version)).toEqual({ state: "prepared", recovery_activity_at: null });
    // 每小時那一輪從「同步中」的作品接手：照樣不放行
    await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing', sync_operation_id=(SELECT operation_id FROM work_publication_permits WHERE version_id=?) WHERE source_role_id=?").bind(s.version, A).run();
    await reconcileWorkAccess(env);
    expect((await card(A))!.status).toBe("pending");
    await expectPrivate(A);
  });

  it.each(["draft", "cancelled", "settled"])("still holds when the event is %s and the feature is off", async (state) => {
    await enter(A);
    const s = await submit(A);
    await setEvent(state);
    await eventsGate("off");
    await decide(s.id);
    await recover(400 * DAY_MS);
    expect((await card(A))!.status).toBe("pending");
    await expectPrivate(A);
  });

  it("held cards do not starve ordinary ones", async () => {
    for (const c of MANY.slice(0, 5)) await hold(c);
    const plain = await approveUnpublished(PLAIN);
    expect((await card(PLAIN))!.status).toBe("pending");
    await reconcileUnfencedPublications(env, Date.now() + HOUR);
    expect((await card(PLAIN))!.status).toBe("approved");
    expect((await permit(plain.version))!.state).toBe("published");
    for (const c of MANY.slice(0, 5)) await expectPrivate(c);
  });

  it("leaves no trace of publication", async () => {
    await makeMember(FAN);
    const fan = (await first<{ id: string }>("SELECT member_id AS id FROM identities WHERE external_id=?", String(FAN)).catch(() => null))?.id ?? `member-${FAN}`;
    await env.DB.prepare("INSERT INTO member_follows VALUES (?,?,?)").bind(fan, author, Date.now()).run();
    const s = await hold(A);
    await recover();
    const counts = await first(`SELECT (SELECT COUNT(*) FROM community_notifications) AS notices, (SELECT COUNT(*) FROM rank_publications) AS ranked,
      (SELECT COUNT(*) FROM audit_log WHERE subject_kind='card_reward') AS rewarded, (SELECT COUNT(*) FROM card_update_events) AS updates,
      (SELECT COUNT(*) FROM hosting_versions WHERE published_at IS NOT NULL OR state='approved') AS published`);
    expect(counts).toEqual({ notices: 0, ranked: 0, rewarded: 0, updates: 0, published: 0 });
    expect(await reviewState(s.id)).toBe("pending");

    // 對照組：同一個作者沒報名的卡，追蹤者照樣收到
    await decide((await submit(PLAIN)).id);
    expect(await first("SELECT COUNT(*) AS n FROM community_notifications WHERE kind='followed_work' AND member_id=?", fan)).toEqual({ n: 1 });
  });

  it("a repeated stamp stays held and reports the real card state", async () => {
    const s = await hold(A);
    const again = await stamp(env.DB, { submissionId: s.id, memberId: "reviewer-a", verdict: "approve", note: "", now: Date.now() }, env);
    expect(again).toMatchObject({ cardStatus: "pending", approvals: 1 });
    expect(again.submission.status).toBe("pending");
    await expectPrivate(A);
    expect(await permit(s.version)).toEqual({ state: "prepared", recovery_activity_at: null });
  });

  it("the review page is told the card is not live", async () => {
    await enter(A);
    const s = await submit(A);
    const { json } = await call("POST", `/v1/review/${s.id}/claim`, {}, "mod");
    const res = await call("POST", `/v1/review/${s.id}/stamp`, { verdict: "approve", generation: json.generation }, "mod");
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: "pending", cardStatus: "pending", stamps: { approve: 1, required: 1 }, reward: null });
  });

  it("a re-judged rejection is held too", async () => {
    await enter(A);
    const s = await submit(A);
    await decide(s.id, "reject");
    const flip = await startFlip(env, { id: s.id, memberId: manager, operationId: crypto.randomUUID(), reason: "Wrong call", now: Date.now() });
    await stamp(env.DB, { submissionId: flip.id, memberId: manager, verdict: "approve", note: "", now: Date.now() }, env);
    await recover();
    await expectPrivate(A);
    expect((await withdraw(A)).status).toBe(200);
    await recover();
    await expectPrivate(A);
  });

  it("a failure while holding is recorded like the other publication steps", async () => {
    await enter(A);
    const s = await submit(A);
    await claim(env.DB, s.id, "reviewer-a", Date.now());
    const broken = (sql: RegExp) => ({ ...env, DB: new Proxy(env.DB, { get(t, p) {
      const v: any = Reflect.get(t, p);
      if (p === "prepare") return (q: string) => { if (sql.test(q)) throw new Error("D1_ERROR: synthetic"); return t.prepare(q); };
      return typeof v === "function" ? v.bind(t) : v;
    } }) });
    const failures = async () => (await opsMetrics(env.DB)).split("\n").find((l) => l.startsWith('hearthroom_work_publication_failures_total{stage="hold",outcome="d1_other"}'))?.split(" ")[1];
    const press = (e: typeof env) => stamp(env.DB, { submissionId: s.id, memberId: "reviewer-a", verdict: "approve", note: "", now: Date.now() }, e);
    await expect(press(broken(/recovery_activity_at=NULL/))).rejects.toThrow("synthetic");
    expect(await failures()).toBe("1");
    await expect(press(broken(/FROM card_event_entries/))).rejects.toThrow("synthetic");
    expect(await failures()).toBe("2");
    await press(env);
    await expectPrivate(A);
  });

  it("is counted in /metrics", async () => {
    await hold(A);
    const ctx = createExecutionContext();
    const text = await (await worker.fetch(new Request("https://e.test/metrics"), env, ctx)).text();
    await waitOnExecutionContext(ctx);
    expect(text).toContain("# TYPE hearthroom_card_event_total counter");
    expect(text).toContain('hearthroom_card_event_total{operation="hold",outcome="held"} 1');
    expect(text).not.toMatch(new RegExp(`card_event.*(${A}|cup)`));
  });

  it("withdrawing leaves the card private", async () => {
    const s = await hold(A);
    expect((await withdraw(A)).status).toBe(200);
    await recover(10 * 60_000);
    expect((await permit(s.version))!.state).toBe("cancelled");
    await expectPrivate(A);
  });

  it("ordinary cards publish as before", async () => {
    const result = await decide((await submit(PLAIN)).id);
    expect(result).toMatchObject({ cardStatus: "approved", submission: { status: "approved" } });
    expect((await card(PLAIN))!.status).toBe("approved");
    expect(await metric("hold", "held")).toBe(0);
  });
});

describe("reviewer lists", () => {
  const DEVICE = "v1:shared-device";
  const gameReview = (s: { version: string; id: string }) => env.DB.prepare(`INSERT INTO card_game_reviews(version_id,card_id,engine,how_to_play,status,generation,created_at,author_tags,promo_images)
    SELECT ?,card_id,'none','','pending','g1',1,'[]','[]' FROM review_submissions WHERE id=?`).bind(s.version, s.id).run();
  const sameDevice = (id: string) => env.DB.prepare("INSERT INTO review_submission_devices(submission_id,device_hash,created_at) VALUES(?,?,0)").bind(id, DEVICE).run();
  /** 兩段審的卡：已有一章通過、還差一章，所以還沒有定案列。 */
  async function halfStamped(source: string) {
    const s = await submit(source);
    await env.DB.prepare("INSERT INTO review_stamps(submission_id,member_id,verdict,note,created_at,claim_generation) VALUES(?,'reviewer-z','approve','',?,'')").bind(s.id, Date.now()).run();
    return s;
  }
  /** 兩天後的早上十點（台北），兩張單都等滿一天。 */
  const digestAt = () => (Math.ceil(Date.now() / DAY_MS) + 1) * DAY_MS + 2 * HOUR;
  const digest = async () => {
    const at = digestAt();
    await pendingReviewDeliveries(env.DB, at);
    const { digest: d } = await leaseReviewDelivery(env.DB, "digest:" + new Date(at).toISOString().slice(0, 10), "223456789012345678", "en", at);
    return { total: d!.total, claimed: d!.claimed, second: d!.second, items: d!.items.map((i) => i.path) };
  };
  const agentQueue = async () => {
    const key = "a".repeat(64), digestOf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    const keySha256 = [...new Uint8Array(digestOf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://e.test/v1/review-ai/queue", { headers: { "X-Review-Agent-Key": key } }), { ...env, REVIEW_AGENT_CONFIG: JSON.stringify({ memberId: agent, keySha256 }) }, ctx);
    await waitOnExecutionContext(ctx);
    return ((await res.json()) as any).items.map((i: any) => i.id);
  };
  const LISTS: [string, (id: string) => Promise<unknown>, (id: string) => unknown][] = [
    ["the default queue", async () => (await listQueue(env.DB, mod, Date.now(), "en")).map((i) => i.id), (id) => [id]],
    ["the new-card tab", async () => (await listQueue(env.DB, mod, Date.now(), "en", "new")).map((i) => i.id), (id) => [id]],
    ["the tab counts", () => queueCounts(env.DB, Date.now(), true), () => ({ new: 1, manual: 0, updates: 0, dropped: 0 })],
    ["the moderation count", async () => (await call("GET", "/v1/moderation/summary", undefined, "mod")).json.reviews, () => 1],
    ["the daily digest", digest, (id) => ({ total: 1, claimed: 0, second: 1, items: ["/review/" + id] })],
    ["the same-author group", (id) => groupSubmissionIds(env.DB, id, "author"), (id) => [id]],
    ["the same-device group", (id) => groupSubmissionIds(env.DB, id, "device"), (id) => [id]],
    ["the AI reviewer's queue", agentQueue, (id) => [id]],
    ["the backlog statistics", async () => (await env.DB.prepare(STATS_SQL.pending).all()).results.length, () => 1],
    // 遊戲投稿跟卡片一起審：佇列上帶遊戲標記的只有還待審的那張
    ["the game mark in the card queue", async () => (await listQueue(env.DB, mod, Date.now(), "en")).filter((i) => i.game).map((i) => i.id), (id) => [id]],
  ];
  it.each(LISTS)("%s leaves out a held card and keeps one that needs its second stamp", async (_, read, expected) => {
    const second = await halfStamped(PLAIN), held = await hold(A);
    for (const s of [second, held]) { await gameReview(s); await sameDevice(s.id); }
    expect(await read(second.id)).toEqual(expected(second.id));
  });

  it("a held card alone sends no digest", async () => {
    await hold(A);
    await pendingReviewDeliveries(env.DB, digestAt());
    expect(await first("SELECT id FROM review_deliveries WHERE kind='digest'")).toBeNull();
  });

  it("the batch hint does not count held cards", async () => {
    // 這個安裝看起來像批量：一天內三個帳號登記了六張卡
    await env.DB.batch(MANY.slice(0, 6).map((c, i) => env.DB.prepare("INSERT INTO card_registrations(author_num_id,source_role_id,registered_at,provider,device_hash) VALUES(?,?,?,'arkolink',?)").bind(500 + i % 3, c + "-other", Date.now() + 14 * DAY_MS, DEVICE)));
    const open = [await submit(PLAIN), await submit(B)], held = await hold(A);
    await env.DB.prepare("UPDATE card_registrations SET registered_at=? WHERE device_hash=?").bind(Date.now(), DEVICE).run();
    for (const s of [...open, held]) await sameDevice(s.id);
    expect((await call("GET", "/v1/review/queue", undefined, "admin")).json.batchGroups).toEqual([{ scope: "device", anchorId: open.map((s) => s.id).sort()[0], count: 2 }]);
  });

  it("the review channel shows a held card as approved, not as waiting", async () => {
    const second = await halfStamped(PLAIN), held = await hold(A);
    const status = async (id: string) => (await leaseReviewDelivery(env.DB, "review:" + id, "223456789012345678", "en", Date.now())).projection!.status;
    expect([await status(second.id), await status(held.id)]).toEqual(["pending", "approved"]);
  });

  it("a held card cannot be claimed", async () => {
    const s = await hold(A);
    await refused(call("POST", `/v1/review/${s.id}/claim`, {}, "mod"), 409, "submission already decided");
    for (const who of ["reviewer-b", "reviewer-a"]) await expect(claim(env.DB, s.id, who, Date.now())).rejects.toMatchObject({ status: 409, message: "submission already decided" });
    expect(await first("SELECT claimed_by, claim_generation FROM review_submissions WHERE id=?", s.id)).toEqual({ claimed_by: null, claim_generation: "" });
    const second = await halfStamped(PLAIN);
    expect((await claim(env.DB, second.id, "reviewer-b", Date.now())).claimed_by).toBe("reviewer-b");
  });

  it("a decision that lands between the check and the claim still wins", async () => {
    const s = await submit(PLAIN);
    const db = new Proxy(env.DB, { get(t, p) {
      const v: any = Reflect.get(t, p);
      if (p !== "prepare") return typeof v === "function" ? v.bind(t) : v;
      return (sql: string) => !sql.startsWith("UPDATE review_submissions AS s SET claimed_by") ? t.prepare(sql) : { bind: (...b: unknown[]) => ({ first: async () => {
        await t.prepare("INSERT INTO work_review_decisions(submission_id,decided_at) VALUES(?,?)").bind(s.id, Date.now()).run();
        return t.prepare(sql).bind(...b).first();
      } }) };
    } });
    await expect(claim(db, s.id, "reviewer-b", Date.now())).rejects.toMatchObject({ status: 409, message: "submission already decided" });
    expect(await first("SELECT claimed_by FROM review_submissions WHERE id=?", s.id)).toEqual({ claimed_by: null });
  });

  it("an ordinary approval whose publication failed leaves the queue and recovers by itself", async () => {
    const s = await approveUnpublished(PLAIN);
    expect(await listQueue(env.DB, mod, Date.now(), "en")).toEqual([]);
    await expect(claim(env.DB, s.id, "reviewer-b", Date.now())).rejects.toThrow("submission already decided");
    await reconcileUnfencedPublications(env, Date.now() + HOUR);
    expect(await reviewState(s.id)).toBe("approved");
    // 原審核員在審核頁重按通過不必重新領取，照樣接得上
    const again = await approveUnpublished(B);
    await stamp(env.DB, { submissionId: again.id, memberId: "reviewer-a", verdict: "approve", note: "", now: Date.now() }, env);
    expect(await reviewState(again.id)).toBe("approved");
  });
});

describe("the unmanaged path", () => {
  it("an unmanaged entered card is not listed", async () => {
    const s = await submit(A, false);
    await force(A);
    await expect(decide(s.id)).rejects.toMatchObject({ status: 409, message: "event_entry_unmanaged" });
    expect((await card(A))!.status).toBe("pending");
    expect(await reviewState(s.id)).toBe("pending");
    expect(await first("SELECT COUNT(*) AS n FROM review_stamps")).toEqual({ n: 0 });
    // 駁回不會公開任何東西，照常
    await decide(s.id, "reject");
    expect(await reviewState(s.id)).toBe("rejected");
  });

  it("names the event only to a reviewer in the preview", async () => {
    const s = await submit(A, false);
    await force(A);
    const { json } = await call("POST", `/v1/review/${s.id}/claim`, {}, "mod");
    const approve = () => call("POST", `/v1/review/${s.id}/stamp`, { verdict: "approve", generation: json.generation }, "mod");
    await refused(approve(), 409, "event_entry_unmanaged");
    await eventsGate("group", ADMIN);
    const outside = await approve();
    expect([outside.status, outside.json]).toEqual([409, { error: "review_approval_unavailable" }]);
    expect(await reviewState(s.id)).toBe("pending");
  });

  it("an entry that lands between the check and the write still wins", async () => {
    const s = await submit(A, false);
    await claim(env.DB, s.id, "reviewer-a", Date.now());
    const raced = racing(/INSERT INTO review_stamps/, () => force(A));
    await expect(stamp(raced.DB, { submissionId: s.id, memberId: "reviewer-a", verdict: "approve", note: "", now: Date.now() }, raced)).rejects.toMatchObject({ status: 409, message: "event_entry_unmanaged" });
    expect((await card(A))!.status).toBe("pending");
    expect(await reviewState(s.id)).toBe("pending");
  });

  it("an unmanaged card outside an event is listed as before", async () => {
    expect((await decide((await submit(PLAIN, false)).id)).cardStatus).toBe("approved");
  });
});

describe("visibility", () => {
  async function setAccess(source: string, targetAccess: string, token = "author") {
    const { json } = await call("GET", `/v1/me/cards/${source}/visibility`);
    return call("POST", `/v1/me/cards/${source}/visibility`, {
      operationId: crypto.randomUUID(), targetAccess, expectedPolicyRevision: json.workVisibility.policyRevision, expectedApprovalRevision: json.workVisibility.approvalRevision,
    }, token);
  }

  it("an entered card cannot be shared or restored", async () => {
    // 還沒送審（未進入託管）、審核中、壓住：三種時候都一樣
    await enter(A);
    for (const to of ["unlisted", "public"]) await refused(setAccess(A, to), 409, "event_entry_locked");
    const s = await submit(A);
    for (const to of ["unlisted", "public"]) await refused(setAccess(A, to), 409, "event_entry_locked");
    await decide(s.id);
    for (const to of ["unlisted", "public"]) await refused(setAccess(A, to), 409, "event_entry_locked");
    await expectPrivate(A);
    expect(await permit(s.version)).toMatchObject({ state: "prepared" });
    await refused(setAccess(A, "unlisted", "fan"), 403, "not_the_author");
    // 沒報名的卡照常
    expect((await setAccess(PLAIN, "unlisted")).status).toBe(200);
  });

  it("going private while held cancels the approval and needs a new review", async () => {
    const s = await hold(A);
    expect((await setAccess(A, "private")).status).toBe(200);
    expect(await permit(s.version)).toMatchObject({ state: "cancelled" });
    expect(await reviewState(s.id)).toBe("superseded");
    expect(await entryState(A)).toBe("entered");
    await recover();
    await expectPrivate(A);
    // 重新送審、再過審：照樣壓住
    const again = await submit(A);
    expect((await decide(again.id)).cardStatus).toBe("pending");
    await recover();
    await expectPrivate(A);
  });

  it.each([true, false])("sharing and entering at the same moment cannot both win (managed: %s)", async (managed) => {
    if (managed) expect((await setAccess(A, "private")).status).toBe(200);
    // 分享請求已通過檢查，寫入前卡片報了名
    const { json } = await call("GET", `/v1/me/cards/${A}/visibility`);
    const raced = racing(/INTO author_visibility_operations/, () => force(A));
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`https://e.test/v1/me/cards/${A}/visibility`, { method: "POST", headers: { ...bearer("author"), "Content-Type": "application/json" },
      body: JSON.stringify({ operationId: crypto.randomUUID(), targetAccess: "unlisted", expectedPolicyRevision: json.workVisibility.policyRevision, expectedApprovalRevision: json.workVisibility.approvalRevision }) }), raced, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(409);
    expect(await entryState(A)).toBe("entered");
    await recover();
    await expectPrivate(A);
  });

  it("a share that started before the entry is written keeps the card out", async () => {
    const raced = racing(/INSERT INTO card_event_entries/, async () => expect((await setAccess(A, "unlisted")).status).toBe(200));
    await expect(enterEvent(raced, { event: (await getEvent(env.DB, "cup"))!, memberId: author, provider: "arkolink", roleId: A, token: "author", now: Date.now() }))
      .rejects.toMatchObject({ status: 409, message: "event_card_shared" });
    expect(await entryState(A)).toBeUndefined();

    // 分享還沒同步完：先請作者稍後再試
    await setAccess(B, "private");
    const pending = racing(/INSERT INTO card_event_entries/, () => env.DB.prepare("UPDATE managed_work_access SET sync_state='changing' WHERE source_role_id=?").bind(B).run());
    await expect(enterEvent(pending, { event: (await getEvent(env.DB, "cup"))!, memberId: author, provider: "arkolink", roleId: B, token: "author", now: Date.now() }))
      .rejects.toMatchObject({ status: 503, message: "visibility_sync_pending" });
    expect(await entryState(B)).toBeUndefined();
  });
});

describe("content lock", () => {
  it("blocks only during the Christmas window, with a credit used once on submission", async () => {
    await rateCards();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-24T04:00:00+08:00"));
    const path = "/v1/me/card-events/xmas-2026/entry";
    expect((await call("PUT", path, { roleId: A })).status).toBe(200);
    const deadline = Date.parse("2026-12-25T08:00:00+08:00");
    clock.mockReturnValue(deadline - 1);
    expect((await edit(A)).status).toBe(200);
    clock.mockReturnValue(deadline);
    await refused(edit(A), 409, "event_content_locked");
    await refused(register(A), 409, "event_content_locked");
    await refused(call("PUT", `/v1/me/cards/${A}/cover-alternate`, {}), 409, "event_content_locked");
    await refused(call("DELETE", `/v1/me/cards/${A}/cover-alternate`), 409, "event_content_locked");
    await refused(call("POST", "/v1/me/card-identities", { roleId: A, coverAlternate: false }), 409, "event_content_locked");
    expect((await call("POST", "/v1/me/card-identities", { roleId: A })).status).toBe(200);
    await refused(manage(A, "grant_update", crypto.randomUUID(), "mod"), 403, "community_admin_required");
    const op = crypto.randomUUID();
    for (let i = 0; i < 2; i++) expect((await manage(A, "grant_update", op)).json.updateCredits).toBe(1);
    expect((await manage(A, "grant_update")).json.updateCredits).toBe(2);
    expect((await manage(A, "revoke_update")).json.updateCredits).toBe(1);
    for (let i = 0; i < 2; i++) expect((await edit(A)).status).toBe(200);
    await submit(A);
    await refused(edit(A), 409, "event_content_locked");
    clock.mockReturnValue(Date.parse("2026-12-31T04:00:00+08:00"));
    expect((await edit(A)).status).toBe(200);
  });

  const edit = (c: string, token = "author") => call("POST", `/v1/cards/${c}/edit`, {}, token);
  const register = (c: string, token = "author") => call("POST", "/v1/cards", { roleId: c, ...ratingBody(false), operationId: crypto.randomUUID() }, token);

  it("content lock stops edits and submissions", async () => {
    await enter(A, B);
    expect((await edit(A)).status).toBe(200);
    expect([200, 201]).toContain((await register(A)).status);
    const held = await submit(B);
    await decide(held.id);
    await lockContent();
    for (const c of [A, B]) {
      await refused(edit(c), 409, "event_content_locked");
      await refused(register(c), 409, "event_content_locked");
    }
    // 壓住的核准沒有被編輯請求作廢
    expect(await permit(held.version)).toMatchObject({ state: "prepared" });
    // 別人的卡照原本的拒絕，不透露它在參賽；沒報名的卡不受影響
    expect((await edit(A, "fan")).json?.error).not.toBe("event_content_locked");
    expect((await register(A, "fan")).status).toBe(403);
    expect((await edit(PLAIN)).status).toBe(200);
    expect([200, 201]).toContain((await register(PLAIN)).status);
  });

  it("stays locked while the event runs and after it ends", async () => {
    await enter(A);
    await lockContent();
    for (const at of [Date.now() - 1, Date.now() - 100 * DAY_MS]) {
      await env.DB.prepare("UPDATE card_event_groups SET release_at=? + no WHERE event_id='cup'").bind(at - 10).run();
      await refused(edit(A), 409, "event_content_locked");
      await refused(register(A), 409, "event_content_locked");
    }
  });

  it("a cancelled event does not lock edits, but the card is still held", async () => {
    await enter(A);
    await lockContent();
    await setEvent("cancelled");
    expect((await edit(A)).status).toBe(200);
    await decide((await submit(A)).id);
    await expectPrivate(A);
  });
});

describe("cancelled events", () => {
  it("cancelling retires every entry without publishing", async () => {
    for (const c of MANY.slice(0, 4)) await hold(c);
    await enter(...MANY.slice(4));
    const pending = await submit(MANY[4]!);
    await setEvent("cancelled");
    await retireCancelledEntries(env, Date.now());
    expect(await entryStates()).toEqual([{ state: "entered", n: 2 }, { state: "withdrawn", n: 5 }]);
    await retireCancelledEntries(env, Date.now());
    expect(await entryStates()).toEqual([{ state: "withdrawn", n: 7 }]);
    expect(await metric("retire", "success")).toBe(7);
    expect(await reviewState(pending.id)).toBe("superseded");
    await recover();
    for (const c of MANY) await expectPrivate(c);
  });

  it("one entry that keeps failing does not block the others", async () => {
    await enter(...MANY);
    await submit(MANY[0]!);
    await env.DB.prepare("UPDATE card_event_entries SET updated_at=CAST(substr(source_role_id,-1) AS INTEGER)").run();
    await setEvent("cancelled");
    vi.spyOn(workPolicyGateway, "change").mockRejectedValue(new Error("Synthetic Provider unavailable"));
    const t = Date.now();
    await retireCancelledEntries(env, t);
    await retireCancelledEntries(env, t + 60_000);
    expect(await entryStates()).toEqual([{ state: "entered", n: 1 }, { state: "withdrawn", n: 6 }]);
    expect(await entryState(MANY[0]!)).toBe("entered");
    expect(await metric("retire", "error")).toBe(2);
    expect(await metric("retire", "success")).toBe(6);
    // 一直失敗也不會公開；恢復後自然收掉
    await expectPrivate(MANY[0]!);
    vi.restoreAllMocks();
    await retireCancelledEntries(env, t + 120_000);
    expect(await entryState(MANY[0]!)).toBe("withdrawn");
  });

  it("a whole batch of failing entries lets the next ones through", async () => {
    await enter(...MANY);
    for (const c of MANY.slice(0, 5)) await submit(c);
    await env.DB.prepare("UPDATE card_event_entries SET updated_at=CAST(substr(source_role_id,-1) AS INTEGER)").run();
    await setEvent("cancelled");
    vi.spyOn(workPolicyGateway, "change").mockRejectedValue(new Error("Synthetic Provider unavailable"));
    const t = Date.now();
    await retireCancelledEntries(env, t);
    expect(await entryStates()).toEqual([{ state: "entered", n: 7 }]);
    await retireCancelledEntries(env, t + 60_000);
    expect([await entryState(MANY[5]!), await entryState(MANY[6]!)]).toEqual(["withdrawn", "withdrawn"]);
  });

  it("deleted cards go straight out", async () => {
    const s = await hold(A);
    await env.DB.prepare("INSERT INTO author_card_deletions VALUES (?,?,0,'complete',0)").bind(author, A).run();
    await setEvent("cancelled");
    const change = vi.spyOn(workPolicyGateway, "change").mockRejectedValue(new Error("gone"));
    await retireCancelledEntries(env, Date.now());
    expect(change).not.toHaveBeenCalled();
    expect(await entryState(A)).toBe("withdrawn");
    expect(await reviewState(s.id)).toBe("pending");
  });

  it("a card hidden by staff waits until the deletion settles", async () => {
    const s = await hold(A);
    await setEvent("cancelled");
    const change = vi.spyOn(workPolicyGateway, "change");
    const before = await first("SELECT * FROM card_event_entries WHERE source_role_id=?", A);
    for (const state of ["hiding", "hidden", "restoring", "purging"]) {
      await staffDelete(A, state);
      await retireCancelledEntries(env, Date.now());
      expect(await first("SELECT * FROM card_event_entries WHERE source_role_id=?", A)).toEqual(before);
    }
    expect(change).not.toHaveBeenCalled();
    expect([await metric("retire", "success"), await metric("retire", "error")]).toEqual([0, 0]);
    expect(await reviewState(s.id)).toBe("pending");
    await staffDelete(A, "restoring");
    await staffDelete(A, "restored");
    await retireCancelledEntries(env, Date.now());
    expect(await entryState(A)).toBe("withdrawn");
    expect([await reviewState(s.id), (await permit(s.version))!.state]).toEqual(["superseded", "cancelled"]);
    expect([await metric("retire", "success"), await metric("retire", "error")]).toEqual([1, 0]);
    await recover();
    await expectPrivate(A);
  });

  it("hidden cards do not take the places of others", async () => {
    await enter(...MANY);
    for (const c of MANY.slice(0, 5)) { await submit(c); await staffDelete(c, "hiding"); }
    await env.DB.prepare("UPDATE card_event_entries SET updated_at=CAST(substr(source_role_id,-1) AS INTEGER)").run();
    await setEvent("cancelled");
    await retireCancelledEntries(env, Date.now());
    expect(await entryStates()).toEqual([{ state: "entered", n: 5 }, { state: "withdrawn", n: 2 }]);
  });

  it("a card purged by staff goes straight out", async () => {
    await hold(A);
    await staffDelete(A, "purged");
    await setEvent("cancelled");
    const change = vi.spyOn(workPolicyGateway, "change");
    await retireCancelledEntries(env, Date.now());
    expect(change).not.toHaveBeenCalled();
    expect(await entryState(A)).toBe("withdrawn");
    expect([await metric("retire", "success"), await metric("retire", "error")]).toEqual([1, 0]);
  });

  it("overlapping runs do not count an entry the other one finished as an error", async () => {
    await hold(A);
    await setEvent("cancelled");
    const real = workPolicyGateway.change.bind(workPolicyGateway);
    let nested = false;
    vi.spyOn(workPolicyGateway, "change").mockImplementation(async (...a) => {
      if (!nested) { nested = true; await retireCancelledEntries(env, Date.now()); }
      return real(...a);
    });
    await retireCancelledEntries(env, Date.now());
    expect(nested).toBe(true);
    expect(await entryState(A)).toBe("withdrawn");
    expect([await metric("retire", "success"), await metric("retire", "error")]).toEqual([1, 0]);
  });

  it("a card that staff hide during the sweep is not counted as an error", async () => {
    await hold(A);
    await setEvent("cancelled");
    vi.spyOn(workPolicyGateway, "change").mockImplementation(async () => { await staffDelete(A, "hiding"); throw new HttpError(404, "card_not_found"); });
    await retireCancelledEntries(env, Date.now());
    expect(await entryState(A)).toBe("entered");
    expect([await metric("retire", "success"), await metric("retire", "error")]).toEqual([0, 0]);
  });

  it("a failure is logged by kind only", async () => {
    await hold(A);
    await setEvent("cancelled");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const logged = () => warn.mock.calls.filter((c) => String(c[0]).startsWith("Card event"));
    const retire = vi.spyOn(workPolicyGateway, "change").mockRejectedValue(new HttpError(503, "private upstream text"));
    await retireCancelledEntries(env, Date.now());
    expect(logged()).toEqual([["Card event retire failed", 503]]);
    retire.mockRestore();
    const db = new Proxy(env.DB, { get(t, p) {
      const v: any = Reflect.get(t, p);
      if (p === "prepare") return (q: string) => { if (q.includes("author_card_deletions")) throw new Error(`private ${A}`); return t.prepare(q); };
      return typeof v === "function" ? v.bind(t) : v;
    } });
    await retireCancelledEntries({ ...env, DB: db }, Date.now());
    expect(logged()[1]).toEqual(["Card event retire failed", "internal"]);
  });

  it("the minute job picks up entries of a cancelled event, and stays silent otherwise", async () => {
    const run = async () => {
      const ctx = createExecutionContext();
      await worker.scheduled(createScheduledController({ cron: "* * * * *", scheduledTime: Date.now() }), env, ctx);
      await waitOnExecutionContext(ctx);
    };
    await hold(A);
    // 同一拍的其他工作（工坊同步等）不連網路
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ events: [] }));
    await run();
    expect(await entryState(A)).toBe("entered");
    expect([await metric("retire", "success"), await metric("retire", "error")]).toEqual([0, 0]);
    await setEvent("cancelled");
    await run();
    expect(await entryState(A)).toBe("withdrawn");
    expect(await metric("retire", "success")).toBe(1);
  });

  it("an empty run is one indexed lookup", async () => {
    await enter(A);
    const seen: string[] = [];
    const db = new Proxy(env.DB, { get(t, p) {
      if (p === "prepare") return (sql: string) => { seen.push(sql); return t.prepare(sql); };
      const v = Reflect.get(t, p);
      return typeof v === "function" ? v.bind(t) : v;
    } });
    await retireCancelledEntries({ ...env, DB: db }, Date.now());
    expect(seen).toHaveLength(1);
    const plan = (await env.DB.prepare("EXPLAIN QUERY PLAN " + seen[0]).all<{ detail: string }>()).results.map((r) => r.detail);
    expect(plan[0]).toContain("card_event_cancelled");
    expect(plan.join("\n")).toContain("card_event_entered");
    expect(plan.join("\n")).toContain("reviewer_card_deletion_source (provider=? AND source_role_id=?)");
    expect(plan.join("\n")).not.toMatch(/SCAN [ed]\b(?! USING)/);
  });
});

describe("staff removal", () => {
  const remove = (c: string, body: Record<string, unknown> = {}, token = "admin", id = "cup") =>
    call("POST", `/v1/review/card-events/${id}/entries/${c}/state`, { state: "removed", ban: true, reason: "Copied card", operationId: crypto.randomUUID(), ...body }, token);
  const audits = async () => (await env.DB.prepare("SELECT subject_id, actor_member_id, action, reason, after_json FROM audit_log WHERE subject_kind='card_event'").all()).results;

  it("a normal return allows re-entry but a ban must be lifted first", async () => {
    await enter(A);
    expect((await remove(A, { ban: false })).json.state).toBe("withdrawn");
    await enter(A);
    expect((await remove(A)).json.state).toBe("removed");
    await refused(call("PUT", "/v1/me/card-events/cup/entry", { roleId: A }), 409, "event_entry_removed");
    const path = "/v1/review/card-events/cup/entries/" + A + "/state";
    const b = { state: "unban_entry", operationId: crypto.randomUUID() };
    expect((await call("POST", path, b, "mod")).status).toBe(403);
    expect((await call("POST", path, b, "admin")).status).toBe(200);
    expect(await entryState(A)).toBe("withdrawn");
    await enter(A);
    expect((await call("POST", path, b, "admin")).status).toBe(200);
    expect(await entryState(A)).toBe("entered");
  });

  it("a removed entry still cannot slip out", async () => {
    const s = await hold(A);
    const res = await remove(A);
    expect([res.status, res.json]).toEqual([200, { roleId: A, state: "removed" }]);
    expect(await permit(s.version)).toMatchObject({ state: "cancelled" });
    expect(await reviewState(s.id)).toBe("superseded");
    expect(await entryState(A)).toBe("removed");
    await recover();
    await expectPrivate(A);
    expect(await audits()).toEqual([{ subject_id: "cup", actor_member_id: manager, action: "remove_entry", reason: "Copied card", after_json: JSON.stringify({ roleId: A, state: "removed" }) }]);
  });

  it("stays entered when the review cannot be ended", async () => {
    await hold(A);
    const change = vi.spyOn(workPolicyGateway, "change").mockRejectedValue(new Error("Synthetic Provider unavailable"));
    expect((await remove(A)).status).toBe(503);
    expect(await entryState(A)).toBe("entered");
    expect(await audits()).toEqual([]);
    change.mockRestore();
    expect((await remove(A)).status).toBe(200);
  });

  it("stays entered when the card is submitted again meanwhile", async () => {
    await hold(A);
    const input = { eventId: "cup", provider: "arkolink" as const, roleId: A, ban: true, reason: "Copied card", actor: manager, now: Date.now() };
    await expect(removeEntry(racing(/UPDATE card_event_entries/, () => submit(A)), { ...input, operationId: crypto.randomUUID() })).rejects.toMatchObject({ status: 409, message: "visibility_operation_conflict" });
    expect(await entryState(A)).toBe("entered");
    expect(await audits()).toEqual([]);
    await removeEntry(env, { ...input, operationId: crypto.randomUUID() });
    expect(await entryState(A)).toBe("removed");
  });

  it("a card hidden by staff stays entered until the deletion settles", async () => {
    const s = await hold(A);
    for (const state of ["hiding", "hidden", "restoring", "purging"]) {
      await staffDelete(A, state);
      await refused(remove(A), 409, "event_entry_hidden");
    }
    expect(await entryState(A)).toBe("entered");
    expect([await reviewState(s.id), (await permit(s.version))!.state]).toEqual(["pending", "prepared"]);
    expect(await audits()).toEqual([]);
    await staffDelete(A, "restoring");
    await staffDelete(A, "restored");
    expect((await remove(A)).status).toBe(200);
    expect((await permit(s.version))!.state).toBe("cancelled");
    await hold(B);
    await staffDelete(B, "purged");
    const change = vi.spyOn(workPolicyGateway, "change");
    expect((await remove(B)).status).toBe(200);
    expect(change).not.toHaveBeenCalled();
    expect(await entryState(B)).toBe("removed");
  });

  it("removing twice changes nothing more", async () => {
    await enter(A, B);
    const operationId = crypto.randomUUID();
    expect((await remove(A, { operationId })).status).toBe(200);
    expect((await remove(A, { operationId })).status).toBe(200);
    expect((await remove(A)).status).toBe(200);
    expect(await audits()).toHaveLength(1);
    // 同一個操作編號不能拿去移出另一張卡
    await refused(remove(B, { operationId }), 409, "event_operation_repeated");
    expect(await entryState(B)).toBe("entered");
  });

  it("works in every phase of a sign-up event, and never in a window event", async () => {
    await enter(...MANY.slice(0, 4));
    expect((await remove(MANY[0]!)).status).toBe(200);
    await lockContent();
    expect((await remove(MANY[1]!)).status).toBe(200);
    await env.DB.prepare("UPDATE card_event_groups SET release_at=1+no WHERE event_id='cup'").run();
    expect((await remove(MANY[2]!)).status).toBe(200);
    await setEvent("cancelled");
    expect((await remove(MANY[3]!)).status).toBe(200);
    await env.DB.prepare("INSERT INTO card_events (id,kind,entry_mode,state,rehearsal,title,window_from,window_until,score_days,created_at,updated_at) VALUES ('archive','activity','window','open',0,'{}',1,2,7,1,1)").run();
    await refused(remove(A, {}, "admin", "archive"), 409, "event_read_only");
  });

  it("lets admins return a live Christmas card without unpublishing the released version", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-21T04:00:00+08:00"));
    const event = "xmas-2026";
    await rateCards();
    expect((await call("PUT", "/v1/me/card-events/xmas-2026/entry", { roleId: A })).status).toBe(200);
    const approved = await submit(A);
    await decide(approved.id);
    clock.mockReturnValue(Date.parse("2026-12-25T08:00:00+08:00"));
    expect((await manage(A, "grant_update")).status).toBe(200);
    await releaseEventCards(env, Date.now());
    const pending = await submit(A);
    const roster = async () => (await call("GET", "/v1/card-events/xmas-2026/cards")).json.total;
    expect(await roster()).toBe(1);
    await refused(remove(A, {}, "mod", event), 403, "community_admin_required");
    expect((await remove(A, {}, "admin", event)).status).toBe(200);
    expect(await roster()).toBe(0);
    expect(await reviewState(pending.id)).toBe("superseded");
    expect(await card(A)).toMatchObject({ status: "approved", approved_version_id: approved.version });
    expect((await audits()).map(a => a.action).sort()).toEqual(["grant_update", "remove_entry"]);
  });

  it("only application admins may remove, with a reason", async () => {
    await enter(A);
    await refused(remove(A, {}, "mod"), 403, "community_admin_required");
    await refused(remove(A, {}, "agent"), 403, "agent_not_allowed");
    for (const reason of [undefined, "", "   ", 5, "x".repeat(301)]) expect(await remove(A, { reason })).toMatchObject({ status: 400, json: { error: "event_invalid", field: "reason" } });
    for (const state of [undefined, "entered", "withdrawn"]) expect(await remove(A, { state })).toMatchObject({ status: 400, json: { error: "event_invalid", field: "state" } });
    expect((await remove(A, { operationId: "nope" })).status).toBe(400);
    expect(await entryState(A)).toBe("entered");
  });

  it("an unknown or withdrawn entry is not found", async () => {
    await refused(remove(A), 404, "not_found");
    await refused(remove(A, {}, "admin", "nowhere"), 404, "not_found");
    await enter(A);
    await withdraw(A);
    await refused(remove(A), 404, "not_found");
    expect(await audits()).toEqual([]);
  });
});

describe("reading a held card after the decision", () => {
  const detail = (id: string, token = "admin") => call("GET", `/v1/review/${id}/detail`, undefined, token);

  it("a manager reads a held card like any other finished review", async () => {
    const s = await hold(A);
    const got = await detail(s.id);
    expect(got.status).toBe(200);
    expect(got.json.submission).toMatchObject({ status: "pending", decided: true, inEvent: true, claimedByMe: false, stampedByMe: false, hold: null });
    expect(got.json.retainUntil).toBeGreaterThan(Date.now());
    // 只能看，跟其他已結束的單一樣：不給待審期間才有的東西，也不能改
    expect([got.json.authorProfile, got.json.manualReview, got.json.ratingCorrection, got.json.coverMark.canMark]).toEqual([null, null, null, false]);
    await refused(call("GET", `/v1/review/${s.id}/diff`, undefined, "admin"), 410, "review no longer active");
    await refused(call("POST", `/v1/review/${s.id}/tags`, { tags: ["x"] }, "admin"), 409, "claim this submission first");
    await refused(call("POST", `/v1/review/${s.id}/claim`, {}, "admin"), 409, "submission already decided");
  });

  it("the author's settings close with the same retention as other finished reviews", async () => {
    const s = await hold(A);
    await env.DB.prepare("UPDATE review_snapshot_retention SET expires_at=1 WHERE submission_id=?").bind(s.id).run();
    const got = await detail(s.id);
    expect([got.status, got.json.retainUntil, got.json.detail.closed]).toEqual([200, null, true]);
    await refused(call("GET", `/v1/review/${s.id}/cover-alternate`, undefined, "admin"), 404, "cover not found");
  });

  it("an undecided card and an ordinary reviewer still need a claim", async () => {
    const s = await hold(A);
    await refused(detail(s.id, "mod"), 409, "claim this submission first");
    await enter(B);
    const waiting = await submit(B);
    await refused(detail(waiting.id), 409, "claim this submission first");
  });

  it("says nothing about an event outside the preview, or for a card without an entry", async () => {
    const s = await hold(A);
    await eventsGate("group", MOD);
    const got = await detail(s.id);
    expect([got.status, got.json.submission.decided]).toEqual([200, true]);
    expect(got.json.submission).not.toHaveProperty("inEvent");
    await eventsGate("on");
    const plain = await approveUnpublished(PLAIN);
    const other = await detail(plain.id);
    expect([other.status, other.json.submission.decided]).toEqual([200, true]);
    expect(other.json.submission).not.toHaveProperty("inEvent");
  });
});
