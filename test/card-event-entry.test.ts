import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS, releaseSchedule } from "../shared/card-events";
import { writeAuthorRatingDraft } from "../src/author-rating";
import { queueEntryReviews } from "../src/card-event-review";
import { REVIEW_ERA_START } from "../src/card-reward";
import { getCard } from "../src/cards";
import { getEvent, withdrawEntry, enterEvent, eventEntries, myEntries } from "../src/card-events";
import { hostGateway, submitHosted } from "../src/hosting";
import { drainSealJobs, processSealJob } from "../src/hosting-seal-queue";
import worker from "../src/index";
import { claim, stamp } from "../src/review";
import { correctReview } from "../src/review-correction";
import { startFlip } from "../src/review-flip";
import { reconcileUnfencedPublications, reconcileWorkAccess } from "../src/work-reconcile";
import { enrollWorkAccess, workPolicyGateway } from "../src/work-policy";
import { readOwnerVisibility } from "../src/work-sharing";
import { bearer, eventsGate, GENERAL_RATING, identities, makeMember, makeReviewer, resetDb, restoreUpstream, role, rolesOnMainSite } from "./helpers";
import { legacyPolicyFixture } from "./work-policy-fixture";

// 作者報名、換卡、退出：名額與資格由寫入語句自己守；退出前一定先把舊審核單與上架許可作廢，
// 否則退出的卡會變回一般作品，被後來的核准公開。
const AUTHOR = 11001, OTHER = 11002;
const A = "entry-card-a", B = "entry-card-b", C = "entry-card-c", THEIRS = "entry-card-theirs";
let author: string;
let manager: string;

beforeEach(async () => {
  await resetDb();
  identities({ author: AUTHOR, other: OTHER });
  rolesOnMainSite(...[A, B, C].map((roleId) => ({ roleId, authorNumId: AUTHOR })), { roleId: THEIRS, authorNumId: OTHER });
  legacyPolicyFixture();
  author = await makeMember(AUTHOR);
  await makeMember(OTHER);
  manager = await makeReviewer(20001);
  await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id=?").bind(manager).run();
  await eventsGate("on");
  await event("cup-a");
  await event("cup-b");
});
afterEach(() => {
  (env as { ASYNC_SEAL_ENABLED?: string }).ASYNC_SEAL_ENABLED = "false";
  vi.restoreAllMocks();
  restoreUpstream();
});

/** 直接寫一屆：from 是報名開始離現在幾天，報名固定開兩天。 */
async function event(id: string, from = -1, perAuthor = 1, state = "open") {
  const t = Date.now() + from * DAY_MS;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO card_events (id, kind, entry_mode, state, rehearsal, title, signup_from, signup_until, content_until, per_author, score_days, created_at, updated_at)
      VALUES (?, 'contest', 'signup', ?, 1, '{"en":"Cup"}', ?, ?, ?, ?, 28, 0, 0)`).bind(id, state, t, t + 2 * DAY_MS, t + 3 * DAY_MS, perAuthor),
    ...releaseSchedule(t + 4 * DAY_MS, 7, 4).map((at, i) => env.DB.prepare("INSERT INTO card_event_groups (event_id, no, release_at) VALUES (?, ?, ?)").bind(id, i + 1, at)),
  ]);
}

async function call(method: string, path: string, body?: unknown, token = "author", extra: Record<string, string> = {}) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://e.test/v1/me/card-events" + path, {
    method, headers: { ...bearer(token), "Content-Type": "application/json", ...extra }, body: body === undefined ? undefined : JSON.stringify(body),
  }), env, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, headers: res.headers, json: (await res.json().catch(() => null)) as any };
}
const enter = (roleId: string, id = "cup-a", replaceRoleId?: string, token = "author") => call("PUT", `/${id}/entry`, { roleId, replaceRoleId }, token);
const withdraw = (roleId: string, id = "cup-a", token = "author") => call("DELETE", `/${id}/entry/${roleId}`, undefined, token);
const mine = async (id = "cup-a") => (await call("GET", `/${id}`)).json.entries as { roleId: string; review: string; name: string | null; coverUrl: string | null; group: number | null; enteredAt: number }[];
const refused = async (p: ReturnType<typeof enter>, status: number, error: string) => { const r = await p; expect([r.status, r.json.error]).toEqual([status, error]); };

const rows = async (id = "cup-a") => (await env.DB.prepare("SELECT source_role_id AS card, state FROM card_event_entries WHERE event_id=? ORDER BY source_role_id").bind(id).all<{ card: string; state: string }>()).results;
const entryRow = (card: string, id = "cup-a") => env.DB.prepare("SELECT state, group_no, entered_at FROM card_event_entries WHERE event_id=? AND source_role_id=?").bind(id, card).first<{ state: string; group_no: number | null; entered_at: number }>();
const permitState = (version: string) => env.DB.prepare("SELECT state FROM work_publication_permits WHERE version_id=?").bind(version).first("state");
const reviewState = (id: string) => env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(id).first("status");
const cardState = (source: string) => env.DB.prepare("SELECT status FROM cards WHERE source_role_id=?").bind(source).first("status");

/** 作者照網頁的流程送審（帶可見性版本），作品因此進入託管、拿到上架許可。 */
async function send(source: string, sealed?: Partial<ReturnType<typeof role>>) {
  // 封存版的公開資料以上游回傳的為準，不是送出時手上的那份
  if (sealed) {
    const read = hostGateway.read;
    const spy = vi.spyOn(hostGateway, "read").mockImplementationOnce(async (...a) => { spy.mockRestore(); return { ...(await read.apply(hostGateway, a)), ...sealed }; });
  }
  const view = (await readOwnerVisibility(env, source, "author", await getCard(env.DB, source, "arkolink"))).workVisibility;
  return submitHosted(env, {
    memberId: author, account: AUTHOR, role: role({ roleId: source, authorNumId: AUTHOR }), token: "author", rating: GENERAL_RATING,
    operationId: crypto.randomUUID(), now: Date.now(), expectedVisibility: { policyRevision: view.policyRevision, approvalRevision: view.approvalRevision },
  });
}
async function submit(source: string, sealed?: Partial<ReturnType<typeof role>>) {
  const { versionId } = await send(source, sealed);
  const id = await env.DB.prepare("SELECT submission_id FROM hosting_versions WHERE version_id=?").bind(versionId).first<string>("submission_id");
  return { id: id!, version: versionId };
}
async function decide(id: string, verdict: "approve" | "reject", reviewer = "reviewer-a") {
  await claim(env.DB, id, reviewer, Date.now());
  return stamp(env.DB, { submissionId: id, memberId: reviewer, verdict, note: verdict === "reject" ? "Needs work" : "", now: Date.now() }, env);
}
/** 管理員把已經公開的核准改判為駁回：卡片下架回私人，送審不再是 approved。 */
const correct = (id: string) => correctReview(env, { id, member: manager, operationId: crypto.randomUUID(), note: "Approved by mistake", now: Date.now() });
/** 核准已記下，但 Harbor 還沒確認上架。 */
async function approveInFlight(id: string) {
  const commit = vi.spyOn(workPolicyGateway, "commit").mockRejectedValueOnce(new Error("Synthetic Provider unavailable"));
  await expect(decide(id, "approve")).rejects.toThrow("visibility_sync_pending");
  commit.mockRestore();
}
/** 在寫入報名表那一刻之前先做一件事，重現「檢查之後、寫入之前」被別人搶先。 */
function racing(before: () => Promise<unknown>): typeof env {
  let armed = false, done = false;
  const first = async () => { if (armed && !done) { done = true; await before(); } };
  const db = new Proxy(env.DB, { get(t, p) {
    if (p === "prepare") return (sql: string) => {
      const stmt = t.prepare(sql);
      if (!/^\s*(INSERT INTO|UPDATE) card_event_entries/.test(sql)) return stmt;
      armed = true;
      return { bind: (...v: unknown[]) => { const bound = stmt.bind(...v), run = bound.run.bind(bound); return Object.assign(bound, { run: async () => { await first(); return run(); } }); } };
    };
    if (p === "batch") return async (s: D1PreparedStatement[]) => { await first(); return t.batch(s); };
    const v = Reflect.get(t, p);
    return typeof v === "function" ? v.bind(t) : v;
  } });
  return { ...env, DB: db };
}
const args = async (roleId: string) => ({ event: (await getEvent(env.DB, "cup-a"))!, memberId: author, provider: "arkolink" as const, roleId, now: Date.now() });

describe("entering", () => {
  it("a private new card enters", async () => {
    const res = await enter(A);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const got = await call("GET", "/cup-a");
    expect(got.json).toEqual({ entries: [{ roleId: A, name: null, coverUrl: null, review: "none", group: null, enteredAt: expect.any(Number) }], limit: 1 });
    expect(res.json).toEqual(got.json);
    expect(await env.DB.prepare("SELECT revision FROM card_events WHERE id='cup-a'").first("revision")).toBe(1);
  });

  it("a card that was ever public is refused", async () => {
    await decide((await submit(A)).id, "approve");
    await refused(enter(A), 409, "event_card_public");
    expect(await rows()).toEqual([]);
  });

  it.each([true, false])("a public card whose approval was corrected is still refused (publication time recorded: %s)", async (recorded) => {
    const s = await submit(A);
    await decide(s.id, "approve");
    await correct(s.id);
    // 記錄上架時間之前就公開的版本沒有 published_at
    if (!recorded) await env.DB.prepare("UPDATE hosting_versions SET published_at=NULL").run();
    expect([await reviewState(s.id), await cardState(A)]).toEqual(["rejected", "rejected"]);
    expect((await workPolicyGateway.state(env, "arkolink", A))!.access).toBe("private");
    await refused(enter(A), 409, "event_card_public");
    expect(await rows()).toEqual([]);
  });

  it("a card published and corrected between the check and the write is refused", async () => {
    const s = await submit(A);
    await expect(enterEvent(racing(async () => { await decide(s.id, "approve"); await correct(s.id); }), { ...await args(A), token: "author" })).rejects.toMatchObject({ status: 409, message: "event_card_public" });
    expect(await rows()).toEqual([]);
  });

  it("a card listed before reviews existed is refused, even after it was taken down", async () => {
    const listed = (card: string, at: number) => env.DB.prepare("INSERT INTO card_registrations (provider, author_num_id, source_role_id, registered_at) VALUES ('arkolink', ?, ?, ?)").bind(AUTHOR, card, at).run();
    await listed(A, REVIEW_ERA_START - 1);
    await refused(enter(A), 409, "event_card_public");
    // 審核制度開始之後，登記只代表送過審
    await listed(B, REVIEW_ERA_START);
    expect((await enter(B)).status).toBe(200);
  });

  it("a card whose approval is still being published is refused", async () => {
    const s = await submit(A);
    await approveInFlight(s.id);
    expect(await reviewState(s.id)).toBe("pending");
    await refused(enter(A), 409, "event_card_public");
    expect(await rows()).toEqual([]);
  });

  it("an approval that lands between the check and the write still wins", async () => {
    const s = await submit(A);
    await expect(enterEvent(racing(() => approveInFlight(s.id)), { ...await args(A), token: "author" })).rejects.toMatchObject({ status: 409, message: "event_card_public" });
    expect(await rows()).toEqual([]);
  });

  it("a link-shared card must go private first", async () => {
    await env.DB.prepare("INSERT INTO works VALUES (?,?,?,?,?)").bind(crypto.randomUUID(), author, "arkolink", A, 0).run();
    await enrollWorkAccess(env, { memberId: author, roleId: A, operationId: crypto.randomUUID(), access: "unlisted", token: "author" });
    await refused(enter(A), 409, "event_card_shared");
  });

  it("the request's analytics point names why an entry was refused, from a fixed list", async () => {
    const writeDataPoint = vi.fn();
    const counted = async (roleId: string) => {
      const ctx = createExecutionContext();
      await worker.fetch(new Request("https://e.test/v1/me/card-events/cup-a/entry", { method: "PUT", headers: { ...bearer("author"), "Content-Type": "application/json" }, body: JSON.stringify({ roleId }) }), { ...env, EVENTS: { writeDataPoint } }, ctx);
      await waitOnExecutionContext(ctx);
      const point = writeDataPoint.mock.calls.at(-1)![0];
      return [point.blobs[2], point.doubles[3], point.blobs[13]];
    };
    await env.DB.prepare("INSERT INTO works VALUES (?,?,?,?,?)").bind(crypto.randomUUID(), author, "arkolink", A, 0).run();
    await enrollWorkAccess(env, { memberId: author, roleId: A, operationId: crypto.randomUUID(), access: "unlisted", token: "author" });
    expect(await counted(A)).toEqual(["/v1/me/card-events/:id/entry", 409, "card_shared"]);
    expect(await counted(THEIRS)).toEqual(["/v1/me/card-events/:id/entry", 403, "other"]);
    // 報名成功的那一筆沒有 detail，也不帶卡號或帳號
    const [, status, detail] = await counted(B);
    expect([status, detail]).toEqual([200, ""]);
    expect(writeDataPoint.mock.calls.flatMap(([p]) => p.blobs).some((b: string) => [A, B, THEIRS, author].includes(b))).toBe(false);
  });

  it("someone else's card is refused", async () => {
    await refused(enter(THEIRS), 403, "not_the_author");
    expect(await rows()).toEqual([]);
  });

  it("one card per author, even from two tabs", async () => {
    const got = await Promise.all([enter(A), enter(B)]);
    expect(got.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(got.find((r) => r.status === 409)!.json.error).toBe("event_entry_limit");
    expect(await rows()).toHaveLength(1);
  });

  it("a card joins one event at a time", async () => {
    expect((await enter(A)).status).toBe(200);
    await refused(enter(A, "cup-b"), 409, "event_card_taken");
    expect(await rows("cup-b")).toEqual([]);
  });

  it("the same author may enter another edition", async () => {
    await enter(A);
    expect((await enter(B, "cup-b")).status).toBe(200);
  });

  it("entering the same card again changes nothing", async () => {
    await enter(A);
    await env.DB.prepare("UPDATE card_event_entries SET entered_at=123, group_no=2").run();
    const again = await enter(A);
    expect(again.status).toBe(200);
    expect(await entryRow(A)).toEqual({ state: "entered", group_no: 2, entered_at: 123 });
  });

  it("a withdrawn card re-enters on its own row, still within the limit", async () => {
    await enter(A);
    expect((await withdraw(A)).json.entries).toEqual([]);
    await env.DB.prepare("UPDATE card_event_entries SET entered_at=123, group_no=2").run();
    expect((await enter(A)).status).toBe(200);
    expect(await rows()).toEqual([{ card: A, state: "entered" }]);
    const row = (await entryRow(A))!;
    expect(row.group_no).toBeNull();
    expect(row.entered_at).toBeGreaterThan(123);

    await withdraw(A);
    await enter(B);
    await refused(enter(A), 409, "event_entry_limit");
    expect(await rows()).toEqual([{ card: A, state: "withdrawn" }, { card: B, state: "entered" }]);
  });

  it("a card removed by staff stays on the author's list, marked, and frees its place", async () => {
    await enter(A);
    await env.DB.prepare("UPDATE card_event_entries SET state='removed'").run();
    expect(await mine()).toEqual([expect.objectContaining({ roleId: A, removed: true })]);
    expect((await enter(B)).status).toBe(200);
    expect((await mine()).map((e) => [e.roleId, (e as { removed?: true }).removed])).toEqual([[A, true], [B, undefined]]);
    // 自己退出的不留在清單上
    await withdraw(B);
    expect((await mine()).map((e) => e.roleId)).toEqual([A]);
  });

  it("a card removed by staff cannot come back", async () => {
    await enter(A);
    await env.DB.prepare("UPDATE card_event_entries SET state='removed'").run();
    await refused(enter(A), 409, "event_entry_removed");
    expect((await withdraw(A)).status).toBe(404);
    expect((await entryRow(A))!.state).toBe("removed");
  });

  it.each(["pending", "confirmed", "complete"])("a deleted card disappears (%s)", async (state) => {
    await enter(A);
    await env.DB.prepare("INSERT INTO author_card_deletions VALUES (?,?,0,?,0)").bind(author, A, state).run();
    expect(await mine()).toEqual([]);
    await refused(enter(A), 404, "card_not_found");
    expect((await enter(B)).status).toBe(200);
    expect((await mine()).map((e) => e.roleId)).toEqual([B]);
  });

  it("a deletion the platform rejected still holds the slot", async () => {
    await enter(A);
    await env.DB.prepare("INSERT INTO author_card_deletions VALUES (?,?,0,'rejected',0)").bind(author, A).run();
    expect(await mine()).toHaveLength(1);
    await refused(enter(B), 409, "event_entry_limit");
  });

  it("rejects a malformed body", async () => {
    for (const body of [{}, { roleId: 5 }, { roleId: "" }, { roleId: A, replaceRoleId: 5 }]) expect((await call("PUT", "/cup-a/entry", body)).status).toBe(400);
  });
});

describe("phases and accounts", () => {
  it("no change after signup closes", async () => {
    await enter(A);
    await env.DB.prepare("UPDATE card_events SET signup_until=? WHERE id='cup-a'").bind(Date.now() - 1).run();
    await refused(enter(B, "cup-a", A), 409, "event_signup_closed");
    await refused(withdraw(A), 409, "event_signup_closed");
    expect(await rows()).toEqual([{ card: A, state: "entered" }]);
    expect(await mine()).toHaveLength(1);
  });

  // 這一屆在檢查之後、寫入之前取消，或報名截止被提前
  describe.each([["cancelled", "UPDATE card_events SET state='cancelled' WHERE id='cup-a'"], ["closed early", "UPDATE card_events SET signup_until=1 WHERE id='cup-a'"]])("an event %s between the check and the write", (_, sql) => {
    const close = () => env.DB.prepare(sql).run();
    it("takes no entry", async () => {
      await expect(enterEvent(racing(close), { ...await args(A), token: "author" })).rejects.toMatchObject({ status: 409, message: "event_signup_closed" });
      expect(await rows()).toEqual([]);
    });
    it("swaps nothing", async () => {
      await enter(A);
      await expect(enterEvent(racing(close), { ...await args(B), token: "author", replaceRoleId: A })).rejects.toMatchObject({ status: 409, message: "event_signup_closed" });
      expect(await rows()).toEqual([{ card: A, state: "entered" }]);
    });
    it("lets no card out", async () => {
      await enter(A);
      await expect(withdrawEntry(racing(close), await args(A))).rejects.toMatchObject({ status: 409, message: "event_signup_closed" });
      expect(await rows()).toEqual([{ card: A, state: "entered" }]);
    });
  });

  it("no entry before signup opens, in a draft, or in a time-window event", async () => {
    await event("early", 1);
    await event("draft", -1, 1, "draft");
    await event("gone", -1, 1, "cancelled");
    await event("window");
    await env.DB.prepare("UPDATE card_events SET entry_mode='window' WHERE id='window'").run();
    for (const [id, status, error] of [["early", 409, "event_signup_not_open"], ["draft", 404, "not_found"], ["nowhere", 404, "not_found"], ["gone", 409, "event_signup_closed"], ["window", 409, "event_signup_closed"]] as const) {
      await refused(enter(A, id), status, error);
      await refused(withdraw(A, id), status, error);
    }
    expect((await call("GET", "/draft")).status).toBe(404);
    expect((await call("GET", "/xmas-2026")).json).toEqual({ entries: [], limit: 1 });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM card_event_entries").first("n"))).toBe(0);
  });

  it("needs a signed-in member of the default provider", async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://e.test/v1/me/card-events/cup-a"), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(401);
    // 目前只設定了一家供應商；別家的請求跟 /v1/me/cards/:id/visibility 得到同一個拒絕
    const same = async (path: string) => { const c = createExecutionContext(); const r = await worker.fetch(new Request("https://e.test" + path, { headers: { ...bearer("author"), "X-Provider": "elsewhere" } }), env, c); await waitOnExecutionContext(c); return [r.status, await r.json()]; };
    expect(await same("/v1/me/card-events/cup-a")).toEqual(await same(`/v1/me/cards/${A}/visibility`));
  });
});

describe("review state", () => {
  it("follows the newest submission and shows the registered card", async () => {
    await enter(A);
    const first = await submit(A);
    expect(await mine()).toMatchObject([{ review: "pending", name: "夜行偵探", coverUrl: "https://assets.arkolink.com/bg.png" }]);
    await decide(first.id, "reject");
    expect((await mine())[0]!.review).toBe("rejected");
    const second = await submit(A);
    expect((await mine())[0]!.review).toBe("pending");
    // 參賽卡核准後壓住，不送 Harbor（test/card-event-hold.test.ts）
    await decide(second.id, "approve");
    expect((await mine())[0]!.review).toBe("approved");
    // 已核准、壓住的卡重按報名：照樣是已報名
    expect((await enter(A)).status).toBe(200);
  });
});

describe("replacing", () => {
  it("replacing keeps the old card when the new one is not eligible", async () => {
    await decide((await submit(B)).id, "approve");
    await enter(A);
    const s = await submit(A);
    await refused(enter(B, "cup-a", A), 409, "event_card_public");
    expect(await rows()).toEqual([{ card: A, state: "entered" }]);
    expect(await reviewState(s.id)).toBe("pending");
    expect(await permitState(s.version)).toBe("prepared");
  });

  it("replacing keeps the old review when the new card is in another event", async () => {
    await enter(B, "cup-b");
    await enter(A);
    const s = await submit(A);
    await refused(enter(B, "cup-a", A), 409, "event_card_taken");
    expect(await rows()).toEqual([{ card: A, state: "entered" }]);
    expect(await reviewState(s.id)).toBe("pending");
  });

  it("replacing swaps in one write", async () => {
    await enter(A);
    const s = await submit(A);
    const res = await enter(B, "cup-a", A);
    expect(res.status).toBe(200);
    expect(res.json.entries.map((e: { roleId: string }) => e.roleId)).toEqual([B]);
    expect(await rows()).toEqual([{ card: A, state: "withdrawn" }, { card: B, state: "entered" }]);
    expect(await reviewState(s.id)).toBe("superseded");
    expect(await permitState(s.version)).toBe("cancelled");
    // 回應遺失後重送同一個請求
    expect((await enter(B, "cup-a", A)).status).toBe(200);
    expect(await rows()).toEqual([{ card: A, state: "withdrawn" }, { card: B, state: "entered" }]);
  });

  it("asking to replace with a card that is already in takes the old one out", async () => {
    await event("pair", -1, 2);
    await enter(A, "pair");
    await enter(B, "pair");
    expect((await enter(B, "pair", A)).status).toBe(200);
    expect(await rows("pair")).toEqual([{ card: A, state: "withdrawn" }, { card: B, state: "entered" }]);
    expect((await enter(C, "pair")).status).toBe(200);
  });

  it("a card that is already in still needs a valid card to replace", async () => {
    await enter(THEIRS, "cup-a", undefined, "other");
    await enter(C, "cup-b");
    await enter(B);
    // 別人的、沒報過名的、在別屆的、就是自己這張
    for (const old of [THEIRS, A, C, B]) await refused(enter(B, "cup-a", old), 409, "event_replace_invalid");
    expect(await rows()).toEqual([{ card: B, state: "entered" }, { card: THEIRS, state: "entered" }]);
  });

  it("only the caller's own entered card in this event can be replaced", async () => {
    await enter(THEIRS, "cup-a", undefined, "other");
    await refused(enter(B, "cup-a", THEIRS), 409, "event_replace_invalid");
    await refused(enter(B, "cup-a", C), 409, "event_replace_invalid");
    await refused(enter(B, "cup-a", B), 409, "event_replace_invalid");
    await enter(C, "cup-b");
    await refused(enter(B, "cup-a", C), 409, "event_replace_invalid");
    expect(await rows()).toEqual([{ card: THEIRS, state: "entered" }]);
  });

  it("keeps the old entry when the new card loses the final race", async () => {
    await enter(A);
    const s = await submit(A);
    await expect(enterEvent(racing(() => enter(B, "cup-b")), { ...await args(B), token: "author", replaceRoleId: A })).rejects.toMatchObject({ status: 409, message: "event_card_taken" });
    expect(await rows()).toEqual([{ card: A, state: "entered" }]);
    // 舊卡的審核單在換卡前就作廢了，作者重送即可
    expect(await reviewState(s.id)).toBe("superseded");
  });

  it("two replacements of the same card leave one winner", async () => {
    await enter(A);
    await expect(enterEvent(racing(() => enter(C, "cup-a", A)), { ...await args(B), token: "author", replaceRoleId: A })).rejects.toMatchObject({ status: 409, message: "event_replace_invalid" });
    expect(await rows()).toEqual([{ card: A, state: "withdrawn" }, { card: C, state: "entered" }]);
  });

  it("does not drop the old card while a new review of it is open", async () => {
    await enter(A);
    await expect(enterEvent(racing(() => submit(A)), { ...await args(B), token: "author", replaceRoleId: A })).rejects.toMatchObject({ status: 409, message: "visibility_operation_conflict" });
    expect(await rows()).toEqual([{ card: A, state: "entered" }]);
  });
});

describe("withdrawing", () => {
  it("ends the review first; a late approval cannot publish the card", async () => {
    await enter(A);
    const s = await submit(A);
    const res = await withdraw(A);
    expect([res.status, res.json]).toEqual([200, { entries: [], limit: 1 }]);
    expect(await rows()).toEqual([{ card: A, state: "withdrawn" }]);
    expect(await reviewState(s.id)).toBe("superseded");
    expect(await permitState(s.version)).toBe("cancelled");
    await expect(decide(s.id, "approve")).rejects.toThrow();
    expect((await workPolicyGateway.state(env, "arkolink", A))!.access).toBe("private");
    expect(await cardState(A)).not.toBe("approved");
    expect((await withdraw(A)).status).toBe(200);
  });

  it("ends an approval that is being held", async () => {
    await enter(A);
    const s = await submit(A);
    await decide(s.id, "approve");
    expect((await withdraw(A)).status).toBe(200);
    expect(await permitState(s.version)).toBe("cancelled");
    await reconcileUnfencedPublications(env, Date.now() + DAY_MS);
    await reconcileWorkAccess(env);
    expect(await reviewState(s.id)).toBe("superseded");
    expect((await workPolicyGateway.state(env, "arkolink", A))!.access).toBe("private");
    expect(await cardState(A)).not.toBe("approved");
  });

  it("stays entered when the review cannot be ended", async () => {
    await enter(A);
    const s = await submit(A);
    const change = vi.spyOn(workPolicyGateway, "change").mockRejectedValue(new Error("Synthetic Provider unavailable"));
    expect((await withdraw(A)).status).toBe(503);
    expect(await rows()).toEqual([{ card: A, state: "entered" }]);
    change.mockRestore();
    expect((await withdraw(A)).status).toBe(200);
    expect(await reviewState(s.id)).toBe("superseded");
  });

  it("stays entered when the card is submitted again meanwhile", async () => {
    await enter(A);
    await expect(withdrawEntry(racing(() => submit(A)), await args(A))).rejects.toMatchObject({ status: 409, message: "visibility_operation_conflict" });
    expect(await rows()).toEqual([{ card: A, state: "entered" }]);
    expect((await withdraw(A)).status).toBe(200);
  });

  it.each([true, false])("a rejected card cannot be re-judged into public (re-judgement already open: %s)", async (open) => {
    await enter(A);
    const s = await submit(A);
    await decide(s.id, "reject");
    const flip = () => startFlip(env, { id: s.id, memberId: manager, operationId: crypto.randomUUID(), reason: "Wrong call", now: Date.now() });
    const started = open ? await flip() : null;
    expect((await withdraw(A)).status).toBe(200);
    if (started) {
      expect(await reviewState(started.id)).toBe("superseded");
      await expect(stamp(env.DB, { submissionId: started.id, memberId: manager, verdict: "approve", note: "", now: Date.now() }, env)).rejects.toThrow();
    } else await expect(flip()).rejects.toMatchObject({ status: 409 });
    expect((await workPolicyGateway.state(env, "arkolink", A))!.access).toBe("private");
    expect(await cardState(A)).not.toBe("approved");
  });

  it("only the author's own entry can be withdrawn", async () => {
    await enter(A);
    await refused(withdraw(A, "cup-a", "other"), 404, "not_found");
    await refused(withdraw(B), 404, "not_found");
    expect(await rows()).toEqual([{ card: A, state: "entered" }]);
  });
});

describe("queued seals", () => {
  beforeEach(() => { (env as { ASYNC_SEAL_ENABLED?: string }).ASYNC_SEAL_ENABLED = "true"; });
  const submissions = () => env.DB.prepare("SELECT COUNT(*) AS n FROM review_submissions").first("n");
  const jobState = (version: string) => env.DB.prepare("SELECT state FROM hosting_seal_jobs WHERE version_id=?").bind(version).first("state");
  /** Harbor 封存成功，封存版也讀得回來。 */
  function sealing(during: () => Promise<unknown> = async () => {}) {
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const sealed = /\/hosting\/revisions\/([^/]+)\/review$/.exec(url.pathname)?.[1];
      if (!sealed) return real(input, init);
      return Response.json({ responses: {
        [`/role/detail?roleId=${sealed}`]: { characterRoleId: sealed, accountNumId: AUTHOR, authorName: "Author", roleName: "Sealed", userName: "Player", roleDesc: "Synthetic", roleDetailDesc: "Synthetic setting ".repeat(250),
          roleWelcome: "Welcome", roleAvatar: "https://cdn.test/a.png", roleBackground: "https://cdn.test/b.png", roleTag: ["Roleplay"], roleType: "original", language: "zh-Hant", creationMethod: "hearthroom" },
        [`/worldbook/bindings?roleId=${sealed}`]: { bindings: [] }, [`/role/author-asset?roleId=${sealed}`]: { rules: [] },
      } });
    });
    return vi.spyOn(hostGateway, "sealManaged").mockImplementation(async (_env, _role, workId, versionId) => {
      await during();
      return { workId, versionId, hostedRevisionId: "sealed-" + versionId };
    });
  }

  it("seals the saved card after signup and creates one real review, even across repeat sweeps", async () => {
    await env.DB.prepare("UPDATE card_events SET rehearsal=0 WHERE id='cup-a'").run();
    await refused(enter(A), 409, "event_rating_required");
    await writeAuthorRatingDraft(env.DB, author, "arkolink", A, GENERAL_RATING, Date.now());
    expect((await enter(A)).status).toBe(200);
    const seal = sealing();
    const now = Date.now() + 2 * DAY_MS;
    vi.spyOn(Date, "now").mockReturnValue(now);
    await queueEntryReviews(env, now);
    expect(await drainSealJobs(env, now)).toMatchObject({done: 1});
    await queueEntryReviews(env, now + 1);
    expect(await drainSealJobs(env, now + 1)).toMatchObject({scanned: 0});
    expect(seal).toHaveBeenCalledTimes(1);
    expect(await submissions()).toBe(1);
    expect((await mine())[0]!.review).toBe("pending");
  });

  it("an entry that waited for quota becomes one real review and uses the granted pack", async () => {
    await env.DB.prepare("UPDATE card_events SET rehearsal=0 WHERE id='cup-a'").run();
    await writeAuthorRatingDraft(env.DB, author, "arkolink", A, GENERAL_RATING, Date.now());
    expect((await enter(A)).status).toBe(200);
    const { signup_until: now } = (await env.DB.prepare("SELECT signup_until FROM card_events WHERE id='cup-a'").first<{ signup_until: number }>())!;
    vi.spyOn(Date, "now").mockReturnValue(now);
    await env.DB.batch([1, 2, 3].map((n) => env.DB.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at) VALUES ('arkolink',?,?,?)").bind(AUTHOR, "used-" + n, now - 1)));
    const seal = sealing();
    await queueEntryReviews(env, now);
    expect(await drainSealJobs(env, now)).toMatchObject({ scanned: 0 });
    expect((await mine())[0]).toMatchObject({ review: "none", autoStatus: "waiting" });
    await env.DB.prepare("INSERT INTO registration_packs(id,member_id,granted,reason,granted_by,operation_id,created_at) VALUES('pack-1',?,1,'Synthetic',?,'op-1',?)").bind(author, manager, now).run();
    for (const at of [now + 60_000, now + 120_000]) {
      vi.spyOn(Date, "now").mockReturnValue(at);
      await queueEntryReviews(env, at);
      await drainSealJobs(env, at);
    }
    expect(seal).toHaveBeenCalledTimes(1);
    expect(await submissions()).toBe(1);
    expect((await mine())[0]).toMatchObject({ review: "pending" });
    expect(await env.DB.prepare("SELECT pack_id FROM card_registrations WHERE source_role_id=?").bind(A).first("pack_id")).toBe("pack-1");
  });

  /** 報名截止時這週只剩一次名額；拒絕由資料庫的名額限制產生，不寫死失敗狀態。 */
  async function oneLeft() {
    await env.DB.prepare("UPDATE card_events SET rehearsal=0 WHERE id='cup-a'").run();
    await writeAuthorRatingDraft(env.DB, author, "arkolink", A, GENERAL_RATING, Date.now());
    expect((await enter(A)).status).toBe(200);
    const { signup_until: now } = (await env.DB.prepare("SELECT signup_until FROM card_events WHERE id='cup-a'").first<{ signup_until: number }>())!;
    vi.spyOn(Date, "now").mockReturnValue(now);
    await env.DB.batch([1, 2].map((n) => env.DB.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at) VALUES ('arkolink',?,?,?)").bind(AUTHOR, "used-" + n, now - 1)));
    return { now, queue: async (at: number) => { vi.spyOn(Date, "now").mockReturnValue(at); await queueEntryReviews(env, at); } };
  }
  const entryJobs = async () => (await env.DB.prepare("SELECT version_id AS version, state, last_error AS error FROM hosting_seal_jobs WHERE source_role_id=? ORDER BY created_at").bind(A).all<{ version: string; state: string; error: string | null }>()).results;

  it("an entry whose seal is refused because the author's other card took the last use waits, then goes out with a pack", async () => {
    const { now, queue } = await oneLeft();
    sealing();
    await queue(now);
    const [entryJob] = await entryJobs();
    expect(entryJob!.state).toBe("queued");
    const other = await send(B);
    expect(other.queued).toBe(true);
    expect(await processSealJob(env, other.versionId, now)).toBe("done");
    expect(await processSealJob(env, entryJob!.version, now)).toBe("failed");
    expect(await entryJobs()).toMatchObject([{ state: "failed", error: "403:weekly_quota_exceeded" }]);
    expect((await mine())[0]).toMatchObject({ review: "none", autoStatus: "failed" });
    await queue(now + 60_000);
    expect((await mine())[0]).toMatchObject({ review: "none", autoStatus: "waiting" });
    expect(await submissions()).toBe(1);
    await env.DB.prepare("INSERT INTO registration_packs(id,member_id,granted,reason,granted_by,operation_id,created_at) VALUES('pack-1',?,1,'Synthetic',?,'op-1',?)").bind(author, manager, now).run();
    await queue(now + 120_000);
    expect(await drainSealJobs(env, now + 120_000)).toMatchObject({ done: 1, failed: 0 });
    await queue(now + 180_000);
    expect(await submissions()).toBe(2);
    expect((await mine())[0]).toMatchObject({ review: "pending" });
    expect(await env.DB.prepare("SELECT pack_id FROM card_registrations WHERE source_role_id=?").bind(A).first("pack_id")).toBe("pack-1");
  });

  it("an entry whose seal is refused for quota three times is not sealed again", async () => {
    const { now, queue } = await oneLeft();
    // 每次封存進行中，最後一次名額都被別張卡用掉；下一輪之前又空出來
    const seal = sealing(() => env.DB.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at) VALUES ('arkolink',?,'taken',?)").bind(AUTHOR, now).run());
    const outcomes: number[] = [];
    for (let minute = 0; minute < 5; minute++) {
      const at = now + minute * 60_000;
      await env.DB.prepare("DELETE FROM card_registrations WHERE source_role_id='taken'").run();
      await queue(at);
      outcomes.push((await drainSealJobs(env, at)).failed);
    }
    expect(outcomes).toEqual([1, 1, 1, 0, 0]);
    expect(seal).toHaveBeenCalledTimes(3);
    expect((await entryJobs()).map((j) => j.error)).toEqual(Array(3).fill("403:weekly_quota_exceeded"));
    expect(await submissions()).toBe(0);
    expect((await mine())[0]).toMatchObject({ review: "none", autoStatus: "failed" });
  });

  it("shows a queued seal as pending", async () => {
    await enter(A);
    expect((await send(A)).queued).toBe(true);
    expect(await submissions()).toBe(0);
    expect((await mine())[0]!.review).toBe("pending");
  });

  it("a withdrawn card's queued seal never becomes a review", async () => {
    await enter(A);
    const { versionId } = await send(A);
    expect((await withdraw(A)).status).toBe(200);
    expect(await jobState(versionId)).toBe("superseded");
    const seal = sealing();
    await drainSealJobs(env, Date.now() + DAY_MS);
    expect(seal).not.toHaveBeenCalled();
    expect(await submissions()).toBe(0);
    expect(await rows()).toEqual([{ card: A, state: "withdrawn" }]);
  });

  it.each([true, false])("a seal already running when the card is withdrawn (%s) ends the same way", async (withdrawn) => {
    await enter(A);
    const { versionId } = await send(A);
    sealing(async () => { if (withdrawn) expect((await withdraw(A)).status).toBe(200); });
    // 沒有退出的那一輪照常成單，證明擋下來的是退出而不是假資料不合格
    expect(await processSealJob(env, versionId, Date.now())).toBe(withdrawn ? "superseded" : "done");
    expect(await submissions()).toBe(withdrawn ? 0 : 1);
    expect(await jobState(versionId)).toBe(withdrawn ? "superseded" : "done");
  });
});

// 首次公開前，站上那一列的名稱與封面是最初登記的舊資料；作者與站方要看到的是送審封存的那一份
describe("what a listed entry is called", () => {
  const face = (name: string, o: Partial<ReturnType<typeof role>> = {}) => ({ names: { zh: name, en: name + " EN", ja: "", ko: "" }, backgroundUrl: `https://assets.arkolink.com/${encodeURIComponent(name)}.png`, ...o });
  const shown = (name: string) => ({ name, coverUrl: `https://assets.arkolink.com/${encodeURIComponent(name)}.png` });
  const listedAs = async () => (await myEntries(env.DB, "cup-a", author))[0]!;
  const staffName = async () => (await eventEntries(env.DB, "cup-a", "zh", true))[0]!.name;
  /** 站上那一列停在最初登記的樣子 */
  const stale = () => env.DB.prepare(`UPDATE cards SET names='{"zh":"登記時的舊名"}', background_url=NULL WHERE source_role_id=?`).bind(A).run();
  const cancel = async (source: string) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`https://e.test/v1/me/cards/${source}/submissions/withdraw`, { method: "POST", headers: { ...bearer("author"), "Content-Type": "application/json" } }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
  };

  it("a card under review shows the name and cover that were submitted", async () => {
    await enter(A);
    await submit(A, face("送審的新名"));
    await stale();
    expect(await listedAs()).toMatchObject({ ...shown("送審的新名"), review: "pending" });
    expect(await staffName()).toBe("送審的新名");
  });

  it("a rejected, then resubmitted card shows the latest submission", async () => {
    await enter(A);
    await decide((await submit(A, face("第一次"))).id, "reject");
    await stale();
    expect(await listedAs()).toMatchObject({ ...shown("第一次"), review: "rejected" });
    await submit(A, face("第二次"));
    await stale();
    expect(await listedAs()).toMatchObject({ ...shown("第二次"), review: "pending" });
    expect(await staffName()).toBe("第二次");
  });

  it("a cancelled, then resubmitted card shows the latest submission", async () => {
    await enter(A);
    await submit(A, face("取消的那次"));
    await cancel(A);
    await submit(A, face("重送的那次"));
    await stale();
    expect(await listedAs()).toMatchObject({ ...shown("重送的那次"), review: "pending" });
    expect(await staffName()).toBe("重送的那次");
  });

  it("an approved card waiting for release shows what was approved", async () => {
    await enter(A);
    await decide((await submit(A, face("核准的那版"))).id, "approve");
    await stale();
    const row = await listedAs();
    expect(row).toMatchObject({ ...shown("核准的那版"), review: "approved" });
    expect(row.published).toBeUndefined();
    expect(await staffName()).toBe("核准的那版");
  });

  it("an overturned rejection shows the overturned version", async () => {
    await enter(A);
    const s = await submit(A, face("改判的那版"));
    await decide(s.id, "reject");
    const flip = await startFlip(env, { id: s.id, memberId: manager, operationId: crypto.randomUUID(), reason: "Wrong call", now: Date.now() });
    await stale();
    expect(await listedAs()).toMatchObject({ ...shown("改判的那版"), review: "rejected" });
    await stamp(env.DB, { submissionId: flip.id, memberId: manager, verdict: "approve", note: "", now: Date.now() }, env);
    await stale();
    expect(await listedAs()).toMatchObject({ ...shown("改判的那版"), review: "approved" });
  });

  it("a card without a submission keeps showing what the site already has", async () => {
    await enter(A);
    expect(await listedAs()).toMatchObject({ name: null, coverUrl: null, review: "none" });
  });

  it("after the first release a later revision under review does not replace the public name", async () => {
    await enter(A);
    await submit(A, face("還在審的更新"));
    await env.DB.prepare(`UPDATE cards SET names='{"zh":"公開中的名稱"}', background_url='https://assets.arkolink.com/live.png', last_public_version_id='live' WHERE source_role_id=?`).bind(A).run();
    expect(await listedAs()).toMatchObject({ name: "公開中的名稱", coverUrl: "https://assets.arkolink.com/live.png", published: true });
    expect(await staffName()).toBe("公開中的名稱");
  });

  it("a submission without a cover shows its avatar", async () => {
    await enter(A);
    await submit(A, face("只有頭像", { backgroundUrl: "", avatarUrl: "https://assets.arkolink.com/face.png" }));
    await stale();
    expect((await listedAs()).coverUrl).toBe("https://assets.arkolink.com/face.png");
  });

  it("myEntries picks the requested language", async () => {
    await enter(A);
    await submit(A, face("夜行偵探"));
    expect((await myEntries(env.DB, "cup-a", author, "en"))[0]!.name).toBe("夜行偵探 EN");
  });
});

// 截止時自動送審會跳過報名後被拒的卡；報名前就被拒的照樣會送，不能叫作者自己重送
describe("a rejected entry says whether it has to be resubmitted", () => {
  const listed = async () => (await myEntries(env.DB, "cup-a", author))[0]!;
  it("rejected after entering: yes, until it is resubmitted", async () => {
    await enter(A);
    const s = await submit(A);
    expect((await listed()).resubmit).toBeUndefined();
    await decide(s.id, "reject");
    expect(await listed()).toMatchObject({ review: "rejected", resubmit: true });
    await submit(A);
    expect(await listed()).toMatchObject({ review: "pending" });
    expect((await listed()).resubmit).toBeUndefined();
  });
  it("rejected before entering: no, the close of signup submits it", async () => {
    await decide((await submit(A)).id, "reject");
    await env.DB.prepare("UPDATE review_submissions SET submitted_at=submitted_at-1000").run();
    await enter(A);
    expect(await listed()).toMatchObject({ review: "rejected" });
    expect((await listed()).resubmit).toBeUndefined();
  });
});
