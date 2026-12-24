/**
 * 歷史對話匯入客戶端：直連 Harbor Open API（/open/v1/conversation/imports*），
 * 支援 4 MiB 分塊可續傳上傳、預覽估價即時讀回、背景記憶重建與斷點重試。
 * 不經 Cloudflare Worker 緩存整份 50 MB 原始檔。
 */
import { UPSTREAM_API } from "./config";
import { ApiError, authHeaders, json as upstreamJson } from "./api";
import { settleConfirm, type ConfirmOptions } from "./confirm";
import type { ConversationSummary } from "./library";

export const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
export const MAX_IMPORT_MB = 50;
export const MAX_MESSAGE_MB = 2;
export const MAX_IMPORT_MESSAGES = 200_000;
export const SAVE_LIMIT = 20;
export const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024;

export type ImportStatus =
  | "uploading"
  | "queued"
  | "parsing"
  | "ready_for_preview"
  | "committing"
  | "importing"
  | "memory_pending"
  | "memory_running"
  | "memory_failed"
  | "ready"
  | "failed"
  | "cancelled"
  | "expired";

export type BranchPolicy = "last_complete" | "first_complete" | "keep_all";

export interface ImportEntity {
  id: string;
  role: "user" | "assistant" | "cast" | string;
  name: string;
}

export interface ImportPreview {
  vendor: string;
  format: string;
  title?: string;
  characterName?: string;
  messageCount: number;
  userCount: number;
  assistantCount: number;
  stateSnapshotCount: number;
  stateFieldNames?: string[];
  entities?: ImportEntity[];
  diagnosticCounts?: Record<string, number>;
  totalDiagnostics: number;
  estimatedChapters: number;
  estimatedTokens: number;
  memoryModel?: string;
  estimatedCredits: number;
  maxCredits: number;
  estimatedSeconds: number;
  availableCredits?: number;
  sufficientBalance?: boolean;
  /** The chat cannot be organised at all; committing it is refused. */
  tooLong?: boolean;
}

export interface ImportJob {
  importId: string;
  roleId: string;
  conversationId?: string;
  status: ImportStatus;
  vendor: string;
  format: string;
  filename: string;
  declaredBytes: number;
  uploadedBytes: number;
  chunkSize: number;
  expectedParts: number;
  uploadedParts: number[];
  totalMessages: number;
  committedMessages: number;
  memoryModel: string;
  memoryEstimatedCredits: number;
  memoryMaxCredits: number;
  memoryActualCredits: number;
  /** Part of the cap still held by a running rebuild; 0 when not running. Absent from servers without holds. */
  memoryHeldCredits?: number;
  /** Credits returned when a held rebuild settled. Only present for imports that went through a hold. */
  memoryRefundedCredits?: number;
  /** Present and true only for imports whose rebuild is free: nothing is held or charged. */
  memoryWaived?: boolean;
  memoryTotalSegments: number;
  memoryCompletedSegments: number;
  memoryFailedSegments: number;
  /** Messages already organised out of a fixed total. Absent from servers that only count sections. */
  memoryCompletedMessages?: number;
  memoryTotalMessages?: number;
  /** Only while running: `reading` or `merging`. Unknown values get the ordinary rebuilding copy. */
  memoryStage?: string;
  /** Only while running and only when true: past its estimate; no progress for hours, which wins over the first. */
  memoryDelayed?: boolean;
  memoryStalled?: boolean;
  /** A running rebuild only allows deletion while explicitly waiting for retry. */
  memoryWaitReason?: string;
  /** Only while queued: imports ahead of this one; 0 means it is next. */
  memoryQueueAhead?: number;
  /** Only on a stopped rebuild read by itself: true when the player may start it again. */
  memoryResumable?: boolean;
  /** 有一小段被內容限制擋下而略過，那段沒收點；只在完成後出現。 */
  memoryPartSkipped?: boolean;
  /** Only on a stopped rebuild: what going on would hold. Absent when the import is free. */
  memoryRemainingCap?: number;
  preview?: ImportPreview;
  errorCode?: string;
  errorLine?: number;
  rawDeleted: boolean;
  canonicalDeleted: boolean;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * How long one progress check may take, sign-in included, before the page gives up on it and asks again.
 * Without it a token or a GET that never settles freezes the page on old progress.
 */
export const PROGRESS_POLL_DEADLINE_MS = 15_000;

type MessageProgressSource = Pick<ImportJob, "memoryCompletedMessages" | "memoryTotalMessages">;

/**
 * Organised messages of an unfinished rebuild, or undefined when the server sent no usable counts.
 * Sections are never a substitute: their total is an estimate that grows during the rebuild.
 * The bar stops at 99% because only the finished status may look finished.
 */
export function messageProgress(source: MessageProgressSource): { done: number; total: number; ratio: number } | undefined {
  const { memoryCompletedMessages: done, memoryTotalMessages: total } = source;
  if (typeof done !== "number" || typeof total !== "number" || !(done >= 0) || !(total > 0)) return undefined;
  return { done, total, ratio: Math.min(0.99, done / total) };
}

export type RebuildWait = { kind: "starting" } | { kind: "own" } | { kind: "queue"; ahead: number } | { kind: "waiting" };

/**
 * Why a queued rebuild has not started. No reason means it starts right away, but only from a
 * server that reports message counts: older ones, and imports whose size is unknown, send neither.
 * A reason this build does not know says only that it waits.
 */
export function rebuildWait(source: MessageProgressSource & { memoryWaitReason?: string; memoryQueueAhead?: number }): RebuildWait {
  if (source.memoryWaitReason === "own_import") return { kind: "own" };
  if (source.memoryWaitReason === "capacity" && typeof source.memoryQueueAhead === "number") return { kind: "queue", ahead: source.memoryQueueAhead };
  return { kind: !source.memoryWaitReason && messageProgress(source) ? "starting" : "waiting" };
}

export interface CommitImportOptions {
  title?: string;
  branchPolicy?: BranchPolicy;
  rebuildMemory: boolean;
  /** The most the player was told this can cost; a higher one is refused with `quote_changed`. */
  maxCredits: number;
}

export const PRE_CONVERSATION_ACTIVE_STATUSES: ReadonlySet<ImportStatus> = new Set([
  "uploading",
  "queued",
  "parsing",
  "ready_for_preview",
  "committing",
  "importing",
  "failed",
]);

export function isMemoryImport(status: ImportStatus): boolean {
  return status === "memory_pending" || status === "memory_running" || status === "memory_failed";
}

export function waitingForRebuildRetry(source: ImportJob | ConversationSummary): boolean {
  return source.memoryWaitReason === "retry" &&
    ("status" in source ? source.status === "memory_running" : source.memoryRebuildStatus === "running");
}

/** Status shared by the import picker and the temporary link in Recents. */
export function importProgressLabel(job: ImportJob): string {
  switch (job.status) {
    case "memory_pending": return "importChat.chip.pending";
    case "memory_running": return waitingForRebuildRetry(job) ? "importChat.chip.retryWait" : "importChat.chip.rebuilding";
    case "memory_failed": return "importChat.chip.failed";
    case "ready": return job.memoryTotalSegments ? "importChat.done.titleWithMemory" : "importChat.done.titleHistoryOnly";
    default: return "";
  }
}

// The player may leave immediately after confirming, before a conversation
// exists to record in Recents. Keep a link only for jobs seen in that gap.
// Storage is a hint, never a source of rows: only show jobs returned by the API.
const linkKey = "hr.import.unlinked";
const unlinked = new Set<string>();
try {
  const saved = JSON.parse(sessionStorage.getItem(linkKey) || "[]");
  if (Array.isArray(saved)) for (const id of saved.slice(-20)) if (typeof id === "string") unlinked.add(id);
} catch { /* private browsing */ }

export function markImportUnlinked(id: string, pending: boolean) {
  if (unlinked.has(id) === pending) return;
  if (pending) unlinked.add(id);
  else unlinked.delete(id);
  if (unlinked.size > 20) unlinked.delete(unlinked.values().next().value!);
  try { sessionStorage.setItem(linkKey, JSON.stringify([...unlinked])); } catch { /* in-memory only */ }
}

export function isUnlinkedImport(job: ImportJob): boolean {
  return unlinked.has(job.importId) && (job.status === "ready" || isMemoryImport(job.status));
}

export const RETRYABLE_FAILED_CODES: ReadonlySet<string> = new Set([
  "storage_read_failed",
  "canonical_missing",
  "invalid_ndjson",
  "import_parse_failed",
  "conversation_limit_reached",
]);

export function isRetryableFailedJob(job: ImportJob): boolean {
  if (job.status === "memory_failed") {
    return job.errorCode !== "credit_cap_exceeded";
  }
  if (job.status !== "failed") return false;
  if (job.errorCode === "conversation_limit_reached") return !job.canonicalDeleted;
  if (!job.errorCode) return !job.rawDeleted;
  return RETRYABLE_FAILED_CODES.has(job.errorCode) && (!job.rawDeleted || !job.canonicalDeleted);
}

/** Starting needs the whole cap available, so the gap is measured to the cap. */
export function importBalanceShortfall(pv: Pick<ImportPreview, "estimatedCredits" | "maxCredits" | "availableCredits">): number {
  const cap = pv.maxCredits || pv.estimatedCredits || 0;
  return Math.max(1, cap - (pv.availableCredits ?? 0));
}

export type RebuildHoldView =
  | { kind: "legacy" }
  | { kind: "pending"; maxCredits: number }
  | { kind: "held"; held: number; actual: number; maxCredits: number }
  | { kind: "atCap"; maxCredits: number }
  | { kind: "waived" };

/**
 * What the rebuild page says about held credits, matched to the wallet balance.
 * Segment imports reserve the cap at confirmation. Older jobs can still queue without a hold.
 * A running job with no hold but some spend started before holds existed and keeps the old rows.
 */
export function rebuildHoldView(job: ImportJob): RebuildHoldView {
  if (job.status !== "memory_pending" && job.status !== "memory_running") return { kind: "legacy" };
  // Only the server knows a rebuild is free; nothing held and nothing spent also fits a rebuild
  // that started before holds existed and has not settled its first section yet.
  if (job.memoryWaived === true) return { kind: "waived" };
  if (typeof job.memoryHeldCredits !== "number") return { kind: "legacy" };
  const maxCredits = job.memoryMaxCredits || 0;
  const actual = job.memoryActualCredits || 0;
  if (job.memoryHeldCredits > 0) return { kind: "held", held: job.memoryHeldCredits, actual, maxCredits };
  // A resumed rebuild holds only what is left of the cap, so the queued note about holding the cap fits first runs only.
  if (job.status === "memory_pending") return maxCredits > 0 && actual === 0 ? { kind: "pending", maxCredits } : { kind: "legacy" };
  if (maxCredits > 0 && actual >= maxCredits) return { kind: "atCap", maxCredits };
  return { kind: "legacy" };
}

export type ImportSettlement =
  | { kind: "none" }
  | { kind: "refund"; maxCredits: number; actual: number; refunded: number }
  | { kind: "atCap"; maxCredits: number; actual: number }
  | { kind: "waived" }
  | { kind: "actualOnly"; actual: number };

/**
 * Settlement shown after a rebuild finishes. Only an import the server marks as held
 * (memoryRefundedCredits present) gets a returned amount: imports finished before holds
 * existed also carry a cap but never had anything held. The amount shown is the unused part
 * of the cap; the server's sum counts every resume's release and can exceed the cap.
 */
export function importSettlement(job: ImportJob): ImportSettlement {
  if (!(job.memoryTotalSegments > 0)) return { kind: "none" };
  const actual = job.memoryActualCredits || 0;
  const maxCredits = job.memoryMaxCredits || 0;
  if (job.memoryWaived === true) return { kind: "waived" };
  if (typeof job.memoryRefundedCredits === "number" && maxCredits > 0) {
    if (actual >= maxCredits) return { kind: "atCap", maxCredits, actual };
    return { kind: "refund", maxCredits, actual, refunded: maxCredits - actual };
  }
  return { kind: "actualOnly", actual };
}

/**
 * What a running rebuild says once it is late: past its estimate, or with no progress for hours.
 * It retries by itself either way, so there is nothing for the player to do.
 */
export function slowNote(job: { memoryDelayed?: boolean; memoryStalled?: boolean }): string {
  return job.memoryStalled ? "importChat.rebuild.stalled" : job.memoryDelayed ? "importChat.rebuild.delayed" : "";
}

/** What a stopped rebuild says, as whole sentences to join. Only one the server lets go on says what is kept. */
export function stoppedSentences(
  job: Pick<ImportJob, "memoryResumable" | "memoryRefundedCredits" | "memoryCompletedMessages" | "memoryTotalMessages">,
): string[] {
  if (job.memoryResumable !== true) return ["importChat.failed.cannotContinue"];
  return [
    messageProgress(job)?.done ? "importChat.failed.saved" : "importChat.failed.savedNone",
    ...((job.memoryRefundedCredits ?? 0) > 0 ? ["importChat.failed.refunded"] : []),
  ];
}

/** The commit confirmation copy: a waived import holds and charges nothing, so it gets its own wording. */
export function commitConfirmBody(job: Pick<ImportJob, "memoryWaived">): string {
  return job.memoryWaived === true ? "importChat.confirm.waivedBody" : "importChat.confirm.body";
}

/** Credits a recent-chat row reports as held: only while pending or running with an active hold. */
export function conversationHeldCredits(chat: Pick<ConversationSummary, "memoryRebuildStatus" | "memoryHeldCredits">): number {
  if (chat.memoryRebuildStatus !== "running" && chat.memoryRebuildStatus !== "pending") return 0;
  return Math.max(0, chat.memoryHeldCredits ?? 0);
}

const BASE = `${UPSTREAM_API}/open/v1/conversation/imports`;

export async function createImportJob(
  token: string,
  input: { roleId: string; filename: string; byteSize: number; expectedParts?: number },
): Promise<ImportJob> {
  const res = await fetch(BASE, {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return upstreamJson<ImportJob>(res);
}

export async function listImportJobs(
  token: string,
  opts: { roleId?: string; limit?: number; signal?: AbortSignal } = {},
): Promise<ImportJob[]> {
  const params = new URLSearchParams();
  if (opts.roleId) params.set("roleId", opts.roleId);
  if (opts.limit) params.set("limit", String(opts.limit));
  const qs = params.toString();
  const res = await fetch(qs ? `${BASE}?${qs}` : BASE, {
    headers: authHeaders(token),
    cache: "no-store",
    signal: opts.signal,
  });
  const data = await upstreamJson<{ imports?: ImportJob[] }>(res);
  return Array.isArray(data.imports) ? data.imports : [];
}

export async function getImportJob(token: string, importId: string, signal?: AbortSignal): Promise<ImportJob> {
  const res = await fetch(`${BASE}/${encodeURIComponent(importId)}`, {
    headers: authHeaders(token),
    cache: "no-store",
    signal,
  });
  return upstreamJson<ImportJob>(res);
}

export async function uploadImportPart(
  token: string,
  importId: string,
  partIndex: number,
  chunk: Blob,
  sha256Hex?: string,
  signal?: AbortSignal,
): Promise<ImportJob> {
  const headers: Record<string, string> = {
    ...authHeaders(token),
    "Content-Type": "application/octet-stream",
  };
  if (sha256Hex) headers["X-Part-SHA256"] = sha256Hex;
  const res = await fetch(`${BASE}/${encodeURIComponent(importId)}/parts/${partIndex}`, {
    method: "PUT",
    headers,
    body: chunk,
    signal,
  });
  return upstreamJson<ImportJob>(res);
}

export async function completeImportUpload(
  token: string,
  importId: string,
  sha256Hex?: string,
): Promise<ImportJob> {
  const res = await fetch(`${BASE}/${encodeURIComponent(importId)}/complete`, {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(sha256Hex ? { sha256: sha256Hex } : {}),
  });
  return upstreamJson<ImportJob>(res);
}

export async function commitImportJob(
  token: string,
  importId: string,
  opts: CommitImportOptions,
): Promise<ImportJob> {
  const res = await fetch(`${BASE}/${encodeURIComponent(importId)}/commit`, {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(opts),
  });
  return upstreamJson<ImportJob>(res);
}

export async function cancelImportJob(token: string, importId: string): Promise<ImportJob> {
  const res = await fetch(`${BASE}/${encodeURIComponent(importId)}/cancel`, {
    method: "POST",
    headers: authHeaders(token),
  });
  return upstreamJson<ImportJob>(res);
}

export async function retryImportJob(token: string, importId: string): Promise<ImportJob> {
  const res = await fetch(`${BASE}/${encodeURIComponent(importId)}/retry`, {
    method: "POST",
    headers: authHeaders(token),
  });
  return upstreamJson<ImportJob>(res);
}

export async function deleteImportedConversation(token: string, conversationId: string): Promise<void> {
  const res = await fetch(`${UPSTREAM_API}/open/v1/conversation/delete`, {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId }),
  });
  await upstreamJson<unknown>(res);
}

async function sha256OfBlob(blob: Blob): Promise<string | undefined> {
  if (typeof crypto === "undefined" || !crypto.subtle) return undefined;
  try {
    const buf = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

export async function uploadFileResumable(
  token: string,
  initialJob: ImportJob,
  file: File,
  onProgress: (job: ImportJob, currentPart: number, totalParts: number) => void,
  signal?: AbortSignal,
): Promise<ImportJob> {
  const chunkSize = initialJob.chunkSize > 0 ? initialJob.chunkSize : DEFAULT_CHUNK_SIZE;
  const totalParts = Math.max(1, initialJob.expectedParts || Math.ceil(file.size / chunkSize));
  const doneSet = new Set(initialJob.uploadedParts ?? []);
  let current = initialJob;

  for (let idx = 0; idx < totalParts; idx++) {
    if (doneSet.has(idx)) continue;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const start = idx * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const slice = file.slice(start, end);
    const hash = await sha256OfBlob(slice);
    current = await uploadImportPart(token, current.importId, idx, slice, hash, signal);
    doneSet.add(idx);
    onProgress(current, doneSet.size, totalParts);
  }

  return completeImportUpload(token, current.importId);
}

export function formatRebuildDuration(seconds: number | undefined, t: (k: string, p?: Record<string, unknown>) => string): string {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return t("importChat.quote.timeUnderMin");
  if (s < 3600) {
    const minutes = Math.max(1, Math.round(s / 60));
    return t("importChat.quote.timeMinutes", { minutes });
  }
  const hours = Math.floor(s / 3600);
  const minutes = Math.max(1, Math.round((s % 3600) / 60));
  return t("importChat.quote.timeHoursMinutes", { hours, minutes });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Markdown is what this site's own chat export writes; the import never accepts it, so it is refused before the upload. */
export function isMarkdownFile(file: Pick<File, "name" | "type">): boolean {
  return /\.(md|markdown)$/i.test(file.name.trim()) || file.type.split(";")[0] === "text/markdown";
}

export function mapImportErrorMessage(
  code: string | undefined,
  errorLine: number | undefined,
  retryable: boolean,
  t: (k: string, p?: Record<string, unknown>) => string,
): string {
  let base = "";
  switch (code) {
    case "empty_import":
      base = t("importChat.error.empty");
      break;
    case "file_too_large":
    case "import_file_too_large":
      base = t("importChat.error.fileTooLarge", { limitMb: MAX_IMPORT_MB });
      break;
    case "unsupported_format":
    case "import_unsupported_format":
      base = t("importChat.error.unsupportedFormat");
      break;
    case "invalid_utf8":
    case "invalid_control_byte":
      base = t("importChat.error.invalidEncoding");
      break;
    case "message_too_large":
      base = t("importChat.error.messageTooLarge", { maxMessageMb: MAX_MESSAGE_MB });
      break;
    case "too_many_messages":
      base = t("importChat.error.tooManyMessages", { maxMessages: MAX_IMPORT_MESSAGES.toLocaleString() });
      break;
    case "checksum_mismatch":
    case "import_upload_incomplete":
    case "upload_missing":
      base = t("importChat.error.uploadIncomplete");
      break;
    case "storage_read_failed":
    case "canonical_missing":
    case "invalid_ndjson":
    case "import_parse_failed":
      base = retryable ? t("importChat.error.transientRetryable") : t("importChat.error.failedReselect");
      break;
    case "max_attempts_exceeded":
      base = t("importChat.error.failedReselect");
      break;
    case "conversation_limit_reached":
      base = t("importChat.error.saveLimitReached", { limit: SAVE_LIMIT });
      break;
    case "role_unavailable":
    case "import_role_unavailable":
    case "not_found":
      base = t("importChat.error.roleUnavailable");
      break;
    case "import_already_committed":
      base = t("importChat.error.alreadyCommitted");
      break;
    case "import_state_conflict":
      base = t("importChat.error.stateConflict");
      break;
    case "conversation_memory_rebuilding":
      base = t("importChat.rebuild.runningNoDelete");
      break;
    case "import_unavailable":
      base = t("importChat.error.serviceUnavailable");
      break;
    default:
      base = retryable ? t("importChat.error.transientRetryable") : t("importChat.error.failedReselect");
      break;
  }
  if (errorLine && errorLine > 0) {
    return `${base} ${t("importChat.error.lineHint", { line: errorLine })}`;
  }
  return base;
}

export function extractApiCode(err: unknown): { status: number; code: string } {
  if (err instanceof ApiError) {
    return { status: err.status, code: err.code || "" };
  }
  return { status: 0, code: "" };
}

/**
 * 伺服器明確回了 import_unavailable：匯入暫停中。建立與確認匯入都在寫入、扣點之前就被拒，
 * 所以這次沒有送出也沒有扣點。網路錯誤、沒有錯誤碼的 5xx 不算，那些結果不明。
 */
export function isImportPaused(err: unknown): boolean {
  return err instanceof ApiError && err.code === "import_unavailable";
}

/** The cost went up after the page was read: nothing was started or charged. */
export function isQuoteChanged(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.code === "quote_changed";
}

/**
 * 長對話「開始匯入並扣點」確認框的送出與失敗處理，交給 ConfirmDialog。
 * ConfirmDialog 把任何帶 5xx 狀態或 TypeError 的錯誤當成結果不明、鎖住送出鍵改成查狀態，
 * 而沒給 pendingText 時會借用送審的「送審結果仍待確認」（2026-12-21 玩家因此以為匯入已送出）。
 * - 暫停：丟一般 Error（不帶 status），確認框顯示「沒有送出」並保留送出鍵，重新開放後可再按。
 * - 餘額不足：重讀匯入狀態，頁面會顯示餘額不足的畫面。
 * - 其他 5xx 與斷線：結果不明，用匯入自己的待確認字。
 */
export function importCommitDialogHandlers(
  t: (k: string, p?: Record<string, unknown>) => string,
  commit: () => Promise<void>,
  refreshStatus: () => Promise<void>,
  pausedMessage: () => string,
): Pick<ConfirmOptions, "onConfirm" | "onPending" | "pendingText"> {
  return {
    pendingText: t("importChat.confirm.resultPending"),
    onPending: async () => {
      await refreshStatus();
      settleConfirm(false);
    },
    onConfirm: async () => {
      try {
        await commit();
      } catch (err) {
        if (isImportPaused(err)) throw new Error(pausedMessage());
        const { status, code } = extractApiCode(err);
        if (status === 402 || code === "insufficient_balance" || code === "insufficient_credits") {
          await refreshStatus();
          return;
        }
        if (err instanceof TypeError || status >= 500) {
          throw new TypeError("uncertain_commit");
        }
        throw new Error(mapImportErrorMessage(code || "import_unavailable", undefined, true, t));
      }
    },
  };
}
