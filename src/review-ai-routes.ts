import { moderationV2Enabled } from "./moderation-v2";
import { reviewerNames } from "./reviewer-name";
import { Hono, type Context } from "hono";
import { note, type Pending } from "./analytics";
import { requireReviewer, reviewerRole } from "./members";
import { bumpOp } from "./ops-metrics";
import { NOT_DECIDED, PUBLIC_REOPEN_SOURCE, getSubmission, type SubmissionRow } from "./review";
import { aiPausedFor, NEW_CARD_PAUSED, newCardPausedError, pendingAiPaused } from "./review-ai-pause";
import { currentCriteria, setCurrentCriteria, AI_FLAGS, AI_HANDOFF_CAUSES, AI_HANDOFF_REASONS, AI_REASONS, AI_VERDICTS, aiCardInput, aiOpeningText, aiPhaseOf, aiReadPhase, aiReport, aiSubmissionMeta, AI_BACKFILL_WINDOW_MS, canReveal, parseSuggestion, saveSuggestion, suggestionsOf, UNSURE_REASON_ERROR } from "./review-ai";
import { loadSnapshot } from "./review-snapshot";
import { originalityReport } from "./originality";
import { diffView } from "./review-diff-store";
import { AI_NOTE_TYPES, aiInaccurateOf, setAiInaccurate } from "./review-two-stage";
import { aiNotes, arbitrate, arbitrationStats, disagreementSides, listDisagreements, myPersuasion, persuade, persuasionStats, persuasionWindow, referenceCandidates, type Direction } from "./review-ai-arbitration";
import { weekStart } from "./review-stats";
import { reviewAgentByKey } from "./review-agent-key";
import { operationOf } from "./moderation";
import { HttpError, type Env } from "./types";
import type { ProviderId } from "./providers";
import { upstream } from "./upstream";
import { fastTrackStats, tryFastTrack } from "./review-fast-track";
import { queuePush } from "./community/push";
import { agentAuthorCardList, agentAuthorProfile, agentLiveCard, agentOriginality, getAuthorNote, putAuthorNote } from "./review-ai-evidence";
import { reviewAuthorHistory, reviewPrecedents } from "./review-ai-history";
import { isReviewReason } from "../shared/review-reasons";
import { MAX_OPENING_MARKUP, openingMarkup } from "./review-opening";
import { d1ReadFailure } from "./work-read-failures";

/**
 * AI 審卡影子模式的路由。審卡員（AI 審核帳號）用 /v1/review-ai/*；審核員看揭曉、寫覆核用 /v1/review/:id/ai*。
 * 規則與雙盲說明在 review-ai.ts。
 */
type ReviewAiEnv = { Bindings: Env; Variables: { ev: Pending } };
export const reviewAiRoutes = new Hono<ReviewAiEnv>();
type Ctx = Context<ReviewAiEnv>;
const NO_STORE = { "Cache-Control": "private, no-store" };

// The pause query must be the first query on a fresh primary session. The
// automated reviewer does not receive the bookmark for an operations write.
function reviewAiPrimary(env: Env): D1Database | D1DatabaseSession {
  const raw = env.proofShadowDb ?? env.DB;
  return typeof raw.withSession === "function" ? raw.withSession("first-primary") : raw;
}

/**
 * 審卡員只認固定金鑰對應的專用身分（REVIEW_AGENT_CONFIG）。其他 AI 審核帳號（例如留言審核）不能讀卡片私有設定。
 * 沒帶金鑰：已登入的審核員回 403，未登入回 401。
 */
async function requireAgent(c: Ctx): Promise<{ id: string }> {
  const key = c.req.header("X-Review-Agent-Key");
  if (key !== undefined) return { id: await reviewAgentByKey(c.env, key, c.req.header("Origin")) };
  await requireReviewer(c, { allowAgent: true });
  throw new HttpError(403, "review_agent_only");
}

async function requireHuman(c: Ctx) {
  const member = await requireReviewer(c);
  return { member, role: await reviewerRole(c.env.DB, member.id) };
}

type Op = "queue" | "read" | "suggest" | "tag" | "reveal" | "inaccurate" | "report" | "arbitration_list" | "arbitration_read" | "arbitrate" | "references" | "notes"
  | "originality" | "author" | "author_cards" | "card" | "author_note_read" | "author_note_write" | "persuade"
  | "opening" | "precedents" | "author_history" | "update_diff";

class ReviewSuggestionOverloaded extends Error {}

/** A write may be retried after an explicit queue rejection, before SQL ran. */
function rejectedInD1Queue(error: unknown): boolean {
  if (d1ReadFailure(error) !== "d1_overloaded") return false;
  let cause = error;
  for (let depth = 0; depth < 4 && cause instanceof Error; depth++, cause = cause.cause) {
    if (/\bD1 DB is overloaded[.:]\s*(?:Requests queued for too long|Too many requests queued)\b/i.test(cause.message)) return true;
  }
  return false;
}

async function counted(c: Ctx, op: Op, run: () => Promise<Response>): Promise<Response> {
  try {
    const out = await run();
    await bumpOp(c.env.DB, "review_ai", op, "success");
    return out;
  } catch (error) {
    const queueOverloaded = op === "queue" && d1ReadFailure(error) === "d1_overloaded";
    const suggestionOverloaded = op === "suggest" && error instanceof ReviewSuggestionOverloaded;
    if (queueOverloaded || suggestionOverloaded) {
      const subject = queueOverloaded ? "queue" : "suggestion";
      note(c, { outcome: "unavailable", detail: `review_${subject}_d1_overloaded` });
      await bumpOp(c.env.DB, "review_ai", op, "unavailable");
      return c.json({ error: `review_${subject}_unavailable` }, 503, { ...NO_STORE, "Retry-After": "2" });
    }
    const status = error instanceof HttpError ? error.status : 500;
    if (error instanceof HttpError && error.message === NEW_CARD_PAUSED) {
      const write = op === "suggest" || op === "tag" || op === "author_note_write";
      await bumpOp(c.env.DB, "review_ai_new_card_pause", write ? "write" : "read", "blocked");
    }
    if (op === "suggest" && error instanceof HttpError && error.message === UNSURE_REASON_ERROR) {
      await bumpOp(c.env.DB, "review_ai_unsure", "suggest", "invalid_reason");
    }
    await bumpOp(c.env.DB, "review_ai", op, status === 401 || status === 403 ? "denied" : status === 502 || status === 503 ? "unavailable" : status < 500 ? "rejected" : "error");
    throw error;
  }
}

/**
 * 審卡員的佇列：待審（pending）或近 7 天送審、還在待審或已定案的（recent，試跑用）。
 * 只回單號與送審資訊，不回狀態、審核章、不受理；unshadowed=1 只列這個審卡員還沒下結論的（可指定判準版本）。
 */
reviewAiRoutes.get("/v1/review-ai/queue", (c) => counted(c, "queue", async () => {
  const agent = await requireAgent(c);
  const scope = c.req.query("scope") ?? "pending";
  if (scope !== "pending" && scope !== "recent") throw new HttpError(400, "invalid_arguments", undefined, { field: "scope" });
  const criteria = c.req.query("criteria") ?? null;
  if (criteria !== null && !/^v\d{1,4}$/.test(criteria)) throw new HttpError(400, "invalid_arguments", undefined, { field: "criteria" });
  const unshadowed = c.req.query("unshadowed") === "1" || c.req.query("unshadowed") === "true";
  const limit = Math.min(Math.max(Math.floor(Number(c.req.query("limit") ?? 50)) || 50, 1), 200);
  const now = Date.now();
  const where = `FROM review_submissions s
    WHERE ((s.status='pending' AND (?1='recent' OR ${NOT_DECIDED})) OR (?1='recent' AND s.status IN ('approved','rejected'))) AND s.flip_of IS NULL AND s.reopen_of IS NOT '${PUBLIC_REOPEN_SOURCE}'
      AND (?1='pending' OR s.submitted_at>=?2) AND NOT ${aiPausedFor("s")}
      AND (?3=0 OR NOT EXISTS (SELECT 1 FROM review_ai_suggestions a WHERE a.submission_id=s.id AND a.agent_member_id=?4 AND a.verdict IS NOT NULL AND (?5 IS NULL OR a.criteria_version=?5)))`;
  const args = [scope, now - AI_BACKFILL_WINDOW_MS, unshadowed ? 1 : 0, agent.id, criteria];
  const db = reviewAiPrimary(c.env);
  if (c.req.query("count") === "1" || c.req.query("count") === "true") {
    const row = await db.prepare(`SELECT COUNT(*) AS n ${where}`).bind(...args).first<{ n: number }>();
    return c.json({ count: row?.n ?? 0 }, 200, NO_STORE);
  }
  const rows = await db.prepare(`SELECT s.id, s.card_id, s.kind, s.reopen_of, s.submitted_at, s.rating ${where} ORDER BY s.submitted_at ASC LIMIT ${limit}`)
    .bind(...args).all<{ id: string; card_id: number; kind: string; reopen_of: string | null; submitted_at: number; rating: string | null }>();
  return c.json({
    items: rows.results.map((r) => ({ id: r.id, cardId: String(r.card_id), kind: r.kind, reopen: !!r.reopen_of, submittedAt: r.submitted_at, rating: r.rating })),
  }, 200, NO_STORE);
}));

/**
 * 讀卡：送審時封存的那一版（不領取、不影響審核員）。附判斷用的統計數字與可用代碼。
 * 已定案超過 7 天的單也讀得到（phase=closed，查作者的其他卡用）；寫建議仍限 7 天內。
 */
reviewAiRoutes.get("/v1/review-ai/submissions/:id", (c) => counted(c, "read", async () => {
  await requireAgent(c);
  const now = Date.now();
  const s = await agentSubmission(c.env, c.req.param("id"));
  const phase = aiReadPhase(s, now);
  const expandedEvidence = c.req.query("evidence") === "1";
  const settings = await readContent(c.env, s);
  const { submission, author, meta } = await aiSubmissionMeta(c.env.DB, s, now);
  return c.json({
    submission: { ...submission, phase },
    author,
    ...aiCardInput(settings, meta, { applyRules: true, includeObservations: expandedEvidence }),
    update: await aiUpdateDiff(c.env, s, !expandedEvidence),
    originality: await aiOriginality(c.env.DB, s, settings),
    allowed: { verdicts: AI_VERDICTS, reasons: AI_REASONS, flags: AI_FLAGS, handoffCauses: AI_HANDOFF_CAUSES, handoffReasons: AI_HANDOFF_REASONS },
  }, 200, NO_STORE);
}));

/**
 * 設定查重（owner 2026-11-24：AI 看不到查重，83% 重複的卡被放過）。跟審核頁同一份計算，只給數字：
 * 整體重複率、比這張早的卡裡最高的重複率、重複來源張數。不帶其他卡的編號或名稱；作者自己的其他卡不算。
 */
async function aiOriginality(db: D1Database, s: SubmissionRow, settings: Record<string, unknown>) {
  const report = await originalityReport(db, s, settings as Record<string, any>, "zh-Hant").catch(() => null);
  if (!report || !report.available) return { available: false };
  const earlier = report.sources.filter((x) => x.earlier);
  return {
    available: true,
    similarity: Math.round(report.similarity * 100) / 100,
    earlierMax: earlier.length ? Math.round(Math.max(...earlier.map((x) => x.similarity)) * 100) / 100 : 0,
    sources: report.sources.length,
  };
}

/**
 * 更新與重送：跟審核頁同一份差異（基準＝上次過審版，重送時是上次被駁回版）。給 AI 的只取欄位前後各 1,500 字。
 * 新卡、沒有基準、讀不到都照實回狀態，不擋讀卡。
 */
async function aiUpdateDiff(env: Env, s: SubmissionRow, cacheSummary = true) {
  // 新卡被駁回後重送也有差異（基準＝上次被駁回版），所以不看 kind，照差異表有沒有這張單
  const view = await diffView(env, s.id, { cacheSummary }).catch(() => ({ state: "unreadable" as const }));
  if (view.state === "missing") return null;
  if (view.state !== "ready") return { state: view.state };
  const clipText = (t: string) => (t.length > 1500 ? `${t.slice(0, 1500)}…[截斷]` : t);
  return {
    state: view.state, baseKind: view.baseKind, summary: view.diff.summary,
    fields: view.diff.fields.map((f) => ({ key: f.key, before: clipText(f.before), after: clipText(f.after) })),
    lorebook: { added: view.diff.worldbook.added.length, removed: view.diff.worldbook.removed.length, modified: view.diff.worldbook.modified.length },
  };
}

async function readContent(env: Env, s: SubmissionRow): Promise<Record<string, unknown>> {
  if (s.reopen_of === PUBLIC_REOPEN_SOURCE) throw new HttpError(404, "content_unavailable");
  if (s.status === "pending") {
    const snap = await loadSnapshot(env.DB, s.id);
    if (snap && !snap.slim && !snap.partial) return snap;
  }
  try {
    return await upstream.readSealedForReview(env, s.source_role_id, s.provider as ProviderId);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) throw new HttpError(404, "content_unavailable");
    throw error;
  }
}

/** 查重與同作者相似度要的設定原文：本站留的查重快照（只有設定與名字）優先，沒有了再讀 Harbor 封存版 */
async function originalityInput(env: Env, s: SubmissionRow): Promise<Record<string, unknown>> {
  const snap = await loadSnapshot(env.DB, s.id);
  if (snap && snap.document && !snap.partial) return snap;
  return readContent(env, s);
}

async function agentSubmission(env: Env, id: string): Promise<SubmissionRow> {
  const row = await reviewAiPrimary(env).prepare(`SELECT s.*, ${aiPausedFor("s")} AS ai_paused FROM review_submissions s WHERE s.id=?`)
    .bind(id).first<SubmissionRow & { ai_paused: number }>();
  if (!row) throw new HttpError(404, "submission not found");
  if (row.ai_paused) throw newCardPausedError();
  return row;
}

/** 審卡員看得到的那幾張單（跟讀卡同一道門）：待審、已定案；被取代、撤回的不給 */
async function readableSubmission(c: Ctx) {
  await requireAgent(c);
  const s = await agentSubmission(c.env, c.req.param("id")!);
  aiReadPhase(s, Date.now());
  return s;
}

function evidenceBefore(c: Ctx): number | null {
  const value = c.req.query("before");
  if (value === undefined) return null;
  const before = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(before) || before < 1) throw new HttpError(400, "invalid_arguments", undefined, { field: "before" });
  return before;
}

reviewAiRoutes.get("/v1/review-ai/submissions/:id/opening", (c) => counted(c, "opening", async () => {
  const s = await readableSubmission(c);
  const surface = c.req.query("surface") ?? "primary";
  if (!/^(primary|page|welcome|alternate-[1-9]\d?)$/.test(surface)) throw new HttpError(400, "invalid_arguments", undefined, { field: "surface" });
  const rawOffset = c.req.query("offset") ?? "0";
  const offset = Number(rawOffset);
  if (!/^\d+$/.test(rawOffset) || offset > MAX_OPENING_MARKUP + 10) throw new HttpError(400, "invalid_arguments", undefined, { field: "offset" });
  const format = c.req.query("format") ?? "text";
  if (format !== "text" && format !== "preview") throw new HttpError(400, "invalid_arguments", undefined, { field: "format" });
  return c.json(aiOpeningText(await readContent(c.env, s), surface, offset, format === "preview"), 200, NO_STORE);
}));

reviewAiRoutes.get("/v1/review-ai/submissions/:id/precedents", (c) => counted(c, "precedents", async () => {
  const s = await readableSubmission(c);
  const reason = c.req.query("reason")?.trim() || null;
  const type = c.req.query("type")?.trim() || null;
  if (reason !== null && !isReviewReason(reason)) throw new HttpError(400, "invalid_arguments", undefined, { field: "reason" });
  if ((type === null && reason === null) || (type !== null && type.length > 80)) throw new HttpError(400, "invalid_arguments", undefined, { field: "type" });
  return c.json(await reviewPrecedents(c.env.DB, s, evidenceBefore(c) ?? s.submitted_at, reason, type), 200, NO_STORE);
}));

reviewAiRoutes.get("/v1/review-ai/submissions/:id/author-history", (c) => counted(c, "author_history", async () => {
  const s = await readableSubmission(c);
  return c.json(await reviewAuthorHistory(c.env.DB, s, evidenceBefore(c), Date.now()), 200, NO_STORE);
}));

/** Center each pair on its first difference so edits at the end of long fields remain visible. */
function changedExcerpt(before: string, after: string) {
  let same = 0;
  while (same < before.length && same < after.length && before[same] === after[same]) same++;
  const start = Math.max(0, same - 180);
  const limit = start + 2_000;
  const excerpt = (value: string) => (start ? "[前段略]…" : "") + value.slice(start, limit) + (limit < value.length ? "…[後段略]" : "");
  return { before: excerpt(before), after: excerpt(after) };
}

reviewAiRoutes.get("/v1/review-ai/submissions/:id/diff", (c) => counted(c, "update_diff", async () => {
  const s = await readableSubmission(c);
  const view = await diffView(c.env, s.id, { cacheSummary: false });
  if (view.state !== "ready") return c.json(view, 200, NO_STORE);
  return c.json({ state: "ready", baseKind: view.baseKind, summary: view.diff.summary,
    fields: view.diff.fields.map(({ key, before, after }) => {
      if (key === "asset.cardCss") return { key, before: null, after: null };
      if (key === "asset.openingPage") return { key, ...changedExcerpt(openingMarkup(before, MAX_OPENING_MARKUP).text, openingMarkup(after, MAX_OPENING_MARKUP).text) };
      return { key, ...changedExcerpt(before, after) };
    }),
    rules: view.diff.rules.items.slice(0, 20),
  }, 200, NO_STORE);
}));

/** 完整查重（跟審核頁同一份）：每張相似卡的卡號、名稱、相似度、早晚、狀態，與這張卡設定裡跟它重疊的原文（共 4,000 字內） */
reviewAiRoutes.get("/v1/review-ai/submissions/:id/originality", (c) => counted(c, "originality", async () => {
  const s = await readableSubmission(c);
  return c.json(await agentOriginality(c.env.DB, s, await originalityInput(c.env, s)), 200, NO_STORE);
}));

/** 作者側寫：只回數量、標記與審核員的標記說明，不回任何帳號、裝置或審核員身分 */
reviewAiRoutes.get("/v1/review-ai/submissions/:id/author", (c) => counted(c, "author", async () => {
  const s = await readableSubmission(c);
  return c.json(await agentAuthorProfile(c.env.DB, s, Date.now()), 200, NO_STORE);
}));

/** 作者的其他卡（不含這張）與同作者設定重複率；讀不到這張的設定時重複率是 null，清單照給 */
reviewAiRoutes.get("/v1/review-ai/submissions/:id/author-cards", (c) => counted(c, "author_cards", async () => {
  const s = await readableSubmission(c);
  const detail = await originalityInput(c.env, s).catch((error) => { if (error instanceof HttpError && error.status < 500) return null; throw error; });
  return c.json(await agentAuthorCardList(c.env.DB, s, detail), 200, NO_STORE);
}));

/** 一張卡目前上架的那一版；沒上架 404 card_not_live */
reviewAiRoutes.get("/v1/review-ai/cards/:cardId", (c) => counted(c, "card", async () => {
  await requireAgent(c);
  const cardId = c.req.param("cardId");
  if (!/^\d{1,12}$/.test(cardId)) throw new HttpError(404, "card_not_found");
  return c.json(await agentLiveCard(c.env, cardId), 200, NO_STORE);
}));

/** 審卡員自己的作者筆記（一位作者一份）。只在這組路由讀寫，作者看不到 */
reviewAiRoutes.get("/v1/review-ai/submissions/:id/author-note", (c) => counted(c, "author_note_read", async () => {
  const s = await readableSubmission(c);
  return c.json(await getAuthorNote(c.env.DB, s.id), 200, NO_STORE);
}));
reviewAiRoutes.put("/v1/review-ai/submissions/:id/author-note", (c) => counted(c, "author_note_write", async () => {
  const agent = await requireAgent(c);
  const s = await agentSubmission(c.env, c.req.param("id"));
  aiReadPhase(s, Date.now());
  const body = (await c.req.json().catch(() => null)) as { note?: unknown } | null;
  return c.json(await putAuthorNote(c.env.DB, s.id, body?.note, agent.id, Date.now()), 200, NO_STORE);
}));

/** 寫建議（覆蓋同版本的上一筆）。建議本身不改送審狀態；已上架卡的更新符合快速通道時由系統核准（review-fast-track.ts）。 */
reviewAiRoutes.put("/v1/review-ai/submissions/:id/suggestion", (c) => counted(c, "suggest", async () => write(c, false)));
/** 只打審核標記（不下結論）；已下的結論保留。 */
reviewAiRoutes.put("/v1/review-ai/submissions/:id/tags", (c) => counted(c, "tag", async () => write(c, true)));

async function write(c: Ctx, tagsOnly: boolean) {
  const onReadError = (error: unknown): never => {
    if (!tagsOnly && d1ReadFailure(error) === "d1_overloaded") throw new ReviewSuggestionOverloaded();
    throw error;
  };
  const agent = await requireAgent(c).catch(onReadError);
  const now = Date.now();
  const s = await agentSubmission(c.env, c.req.param("id")!).catch(onReadError);
  // 改判單（駁回改判為通過）是管理員對自己判斷的更正，不是一張新的送審：不給 AI 判、不進人機對照
  if (s.flip_of) throw new HttpError(409, "review_flip_not_for_ai");
  const phase = aiPhaseOf(s, now);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") throw new HttpError(400, "invalid_arguments");
  const input = parseSuggestion(body, { tagsOnly });
  const row = await saveSuggestion(c.env.DB, { ...input, submissionId: s.id, cardId: Number(s.card_id), agentId: agent.id, phase, now }, { tagsOnly })
    .catch((error: unknown) => {
      if (!tagsOnly && rejectedInD1Queue(error)) throw new ReviewSuggestionOverloaded();
      throw error;
    });
  if (!tagsOnly && input.verdict) await bumpOp(c.env.DB, "review_ai_verdict", input.verdict, phase);
  if (input.handoffCause === "unsure") await bumpOp(c.env.DB, "review_ai_unsure", "suggest", "saved");
  // AI 快速通道（review-fast-track.ts）：待審單寫下結論後判一次；不符合就留在人工佇列。結果不回給審卡員
  if (!tagsOnly && input.verdict && phase === "shadow") {
    if (await tryFastTrack(c.env, s.id, { suggestionId: row.id, at: row.updated_at }) === "approved") queuePush(c);
  }
  return c.json({ id: row.id, verdict: row.verdict, phase: row.phase, criteriaVersion: input.criteriaVersion }, 200, NO_STORE);
}

/**
 * AI 的建議（AI 為主）：待審單任何審核員都看得到；已定案的單給蓋過章的人、自己不受理中的人與管理員。
 * inaccurate：這張單定案時記下的「AI 判斷不準確」（定案後可以用下面的 PUT 改）。
 */
reviewAiRoutes.get("/v1/review/:id/ai", (c) => counted(c, "reveal", async () => {
  const { member, role } = await requireHuman(c);
  const s = await getSubmission(c.env.DB, c.req.param("id"));
  if (!(await canReveal(c.env.DB, s, member.id, role))) throw new HttpError(403, "ai_hidden_until_decided");
  if (s.status === "pending" && await pendingAiPaused(reviewAiPrimary(c.env), s.id)) {
    return c.json({ suggestions: [], current: null, inaccurate: false, paused: true }, 200, NO_STORE);
  }
  const [suggestions, current, inaccurate] = await Promise.all([suggestionsOf(c.env.DB, s.id), currentCriteria(c.env.DB), aiInaccurateOf(c.env.DB, s.id)]);
  // current：目前判準版本；畫面只拿這一版的建議（沒有就是 AI 尚未用目前判準審完）
  return c.json({ suggestions, current, inaccurate }, 200, NO_STORE);
}));

/** 定案後標或取消「AI 判斷不準確」：{ inaccurate: boolean }。定過這張單的審核員或管理員；同一個值重送不多寫。 */
reviewAiRoutes.put("/v1/review/:id/ai-inaccurate", (c) => counted(c, "inaccurate", async () => {
  const { member, role } = await requireHuman(c);
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  return c.json(await setAiInaccurate(c.env.DB, { submissionId: c.req.param("id"), memberId: member.id, role, value: body.inaccurate }), 200, NO_STORE);
}));

/** 人工 vs AI 對照報表（管理員）：預設近 7 天送審的單，依判準版本分組。 */
async function requireManager(c: Ctx) {
  const { member, role } = await requireHuman(c);
  if (role !== "manager" && role !== "owner") throw new HttpError(403, "review_manager_required");
  return member;
}

reviewAiRoutes.get("/v1/review-ai/report", (c) => counted(c, "report", async () => {
  await requireManager(c);
  const now = Date.now();
  const to = Number(c.req.query("to") ?? now);
  const from = Number(c.req.query("from") ?? to - 7 * 86_400_000);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || to - from > 120 * 86_400_000) throw new HttpError(400, "invalid_arguments", undefined, { field: "from" });
  const criteria = c.req.query("criteria") ?? null;
  if (criteria !== null && !/^v\d{1,4}$/.test(criteria)) throw new HttpError(400, "invalid_arguments", undefined, { field: "criteria" });
  const [versions, arbitration, persuasion, fastTrack] = await Promise.all([aiReport(c.env.DB, { from, to, criteria }), arbitrationStats(c.env.DB, { from, to, criteria }), persuasionStats(c.env.DB, { from, to, criteria }), fastTrackStats(c.env.DB, { from, to, criteria })]);
  // fastTrack：AI 快速通道核准件數、符合結構條件的件數（自動通過率的分母）、核准後被撤回的件數
  return c.json({ from, to, versions: versions.map((v) => ({ ...v, arbitration: arbitration[v.criteriaVersion] ?? null, persuasion: persuasion[v.criteriaVersion] ?? { convinced: 0, rated: 0 },
    fastTrack: fastTrack[v.criteriaVersion] ?? { approved: 0, eligible: 0, rate: null, revoked: 0 } })) }, 200, NO_STORE);
}));

const criteriaOf = (c: Ctx) => {
  const v = c.req.query("criteria") ?? null;
  if (v !== null && !/^v\d{1,4}$/.test(v)) throw new HttpError(400, "invalid_arguments", undefined, { field: "criteria" });
  return v;
};

/**
 * 分歧清單（審核員都能用，owner 2026-11-24「能審卡的人都能給 AI 打標」）：只列人工與 AI 結論相反、已定案的單；
 * 不列自己寫的卡。預設待仲裁。報表與參考範例匯出仍限管理員。
 */
reviewAiRoutes.get("/v1/review-ai/disagreements", (c) => counted(c, "arbitration_list", async () => {
  const { member } = await requireHuman(c);
  const state = c.req.query("state") ?? "open";
  if (state !== "open" && state !== "done" && state !== "all") throw new HttpError(400, "invalid_arguments", undefined, { field: "state" });
  const direction = c.req.query("direction") ?? null;
  if (direction !== null && direction !== "ai_stricter" && direction !== "human_stricter") throw new HttpError(400, "invalid_arguments", undefined, { field: "direction" });
  const reason = c.req.query("reason") ?? null;
  if (reason !== null && !/^[a-z_]+(\.[a-z_]+)?$/.test(reason)) throw new HttpError(400, "invalid_arguments", undefined, { field: "reason" });
  const limit = Math.min(Math.max(Math.floor(Number(c.req.query("limit") ?? 20)) || 20, 1), 50);
  const offset = Math.max(Math.floor(Number(c.req.query("offset") ?? 0)) || 0, 0);
  // 沒指定判準版本就看目前版本；criteria=all 看全部
  const asked = c.req.query("criteria");
  const criteria = asked === "all" ? null : asked === undefined ? await currentCriteria(c.env.DB) : criteriaOf(c);
  // 本週被說服比例（UTC 週、按選擇時間）：全部分歧一起算，不跟著清單篩選
  const week = weekStart(Date.now());
  const [list, persuasion] = await Promise.all([
    listDisagreements(c.env.DB, { state, criteria, direction: direction as Direction | null, reason, limit, offset, viewer: member.id }),
    persuasionWindow(c.env.DB, week, week + 7 * 86_400_000),
  ]);
  return c.json({ ...list, criteria, persuasion: { weekStart: week, ...persuasion } }, 200, NO_STORE);
}));

/** 單筆分歧：卡片（與 AI 讀到的同一份封存內容；讀不到就說明）、人工、AI、歷次仲裁。審核員名字只給管理員。 */
reviewAiRoutes.get("/v1/review-ai/disagreements/:id", (c) => counted(c, "arbitration_read", async () => {
  const { member, role } = await requireHuman(c);
  const sides = await disagreementSides(c.env.DB, c.req.param("id"), { viewer: member.id, names: role === "manager" || role === "owner" }, moderationV2Enabled(c.env) && (role === "manager" || role === "owner") ? await reviewerNames(c.env.DB) : undefined);
  const mine = await myPersuasion(c.env.DB, sides.ai.suggestionId, member.id);
  const s = await getSubmission(c.env.DB, sides.submission.id);
  let card: ReturnType<typeof aiCardInput> | null = null;
  try {
    const { meta } = await aiSubmissionMeta(c.env.DB, s, Date.now());
    card = aiCardInput(await readContent(c.env, s), meta);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
  }
  return c.json({ ...sides, myPersuasion: mine, content: card ? { state: "ready", ...card } : { state: "unavailable" }, update: await aiUpdateDiff(c.env, s) }, 200, NO_STORE);
}));

/** 仲裁：人對／AI 對／都說得通／都不對，選填備註，可勾加入參考範例。不改原決定、不通知作者。 */
reviewAiRoutes.post("/v1/review-ai/disagreements/:id/arbitration", (c) => counted(c, "arbitrate", async () => {
  const { member } = await requireHuman(c);
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const operationId = operationOf(body.operationId);
  const out = await arbitrate(c.env.DB, { suggestionId: c.req.param("id"), memberId: member.id, value: body.value, addToReference: body.addToReference, note: body.note, noteTypes: body.noteTypes, operationId, now: Date.now() });
  return c.json(out, 200, NO_STORE);
}));

/**
 * AI 說服你了嗎：評 AI 的理由說得好不好，和仲裁「誰對」無關。說服我了／沒說服，可改，每人每筆取最後一次。
 * 能打開這筆分歧的審核員都能評；不寫審核事件、不動仲裁。
 */
reviewAiRoutes.put("/v1/review-ai/disagreements/:id/persuasion", (c) => counted(c, "persuade", async () => {
  const { member } = await requireHuman(c);
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  return c.json(await persuade(c.env.DB, { suggestionId: c.req.param("id"), memberId: member.id, value: body.value, now: Date.now() }), 200, NO_STORE);
}));

/**
 * 參考範例草稿（管理員）：被勾進參考範例的分歧，組成下一版 references 的草稿形狀。
 * 節錄只取開場與設定前 600 字，不含帳號、卡號；why 留空給 PM 寫。讀不到內容的那幾筆照實列在 skipped。
 */
reviewAiRoutes.get("/v1/review-ai/reference-candidates", (c) => counted(c, "references", async () => {
  await requireManager(c);
  const limit = Math.min(Math.max(Math.floor(Number(c.req.query("limit") ?? 30)) || 30, 1), 30);
  const candidates = await referenceCandidates(c.env.DB, criteriaOf(c), limit);
  const items: unknown[] = [];
  let skipped = 0;
  for (const cand of candidates) {
    try {
      const s = await getSubmission(c.env.DB, cand.submissionId);
      const { meta } = await aiSubmissionMeta(c.env.DB, s, Date.now());
      const input = aiCardInput(await readContent(c.env, s), meta);
      const opening = input.card.openings.welcome || input.card.openings.alternates[0] || input.card.openings.page;
      items.push({
        id: `c${items.length + 1}`, verdict: cand.verdict, reasons: cand.reasons, flags: cand.flags, why: "",
        originalWork: !!input.card.originalWork, tags: input.card.tags,
        excerpt: { opening: opening.slice(0, 600), setting: input.card.setting.slice(0, 600) },
        source: { criteriaVersion: cand.criteriaVersion, arbitration: cand.arbitration },
      });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      skipped++;
    }
  }
  return c.json({ items, skipped }, 200, NO_STORE);
}));

/** 給 AI 的說明全文（管理員）：可依原因類型篩，預設近 30 天，最多 200 筆。判準調整用。 */
reviewAiRoutes.get("/v1/review-ai/notes", (c) => counted(c, "notes", async () => {
  await requireManager(c);
  const to = Number(c.req.query("to") ?? Date.now());
  const from = Number(c.req.query("from") ?? to - 30 * 86_400_000);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || to - from > 120 * 86_400_000) throw new HttpError(400, "invalid_arguments", undefined, { field: "from" });
  const type = c.req.query("type") ?? null;
  if (type !== null && !(AI_NOTE_TYPES as readonly string[]).includes(type)) throw new HttpError(400, "invalid_arguments", undefined, { field: "type" });
  const limit = Math.min(Math.max(Math.floor(Number(c.req.query("limit") ?? 100)) || 100, 1), 200);
  return c.json({ from, to, items: await aiNotes(c.env.DB, { from, to, type, limit }) }, 200, NO_STORE);
}));

/** 目前判準版本：審卡員換版時設（金鑰），管理員也能設。揭曉、兩段式定案、仲裁預設都只看這一版。 */
reviewAiRoutes.get("/v1/review-ai/criteria", async (c) => {
  const key = c.req.header("X-Review-Agent-Key");
  if (key !== undefined) await reviewAgentByKey(c.env, key, c.req.header("Origin")); else await requireHuman(c);
  return c.json({ current: await currentCriteria(c.env.DB) }, 200, NO_STORE);
});
reviewAiRoutes.put("/v1/review-ai/criteria", async (c) => {
  const key = c.req.header("X-Review-Agent-Key");
  const memberId = key !== undefined ? await reviewAgentByKey(c.env, key, c.req.header("Origin")) : (await requireManager(c)).id;
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { version?: unknown };
  if (typeof body.version !== "string") throw new HttpError(400, "invalid_arguments", undefined, { field: "version" });
  await setCurrentCriteria(c.env.DB, body.version, memberId, Date.now());
  return c.json({ current: body.version }, 200, NO_STORE);
});
