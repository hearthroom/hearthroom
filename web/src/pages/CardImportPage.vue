<script setup lang="ts">
/**
 * 匯入歷史對話（/cards/:id/import）：
 * 獨立窄頁（.page.page--narrow，petAway: true），涵蓋選檔與本機預檢、4 MiB 分塊可續傳上傳、
 * 伺服器背景解析、唯讀預覽與標準價估價確認、寫入進度、背景記憶重建與斷點重試。
 */
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { contentLang, pageTitle } from "@/lib/i18n";
import { displayName } from "@/lib/display-name";
import { hueFrom } from "@/lib/format";
import { DEFAULT_PROVIDER } from "@/lib/provider";
import { fetchCard } from "@/lib/api";
import { ensurePlayAuthorization } from "@/lib/play-authorization";
import { resolvePlayCard } from "@/lib/play-card";
import { deleteConversations, previewConversationDeletion, recordConversation } from "@/lib/library";
import { confirmDialog } from "@/lib/confirm";
import {
  cancelImportJob,
  commitImportJob,
  createImportJob,
  deleteImportedConversation,
  extractApiCode,
  formatBytes,
  formatRebuildDuration,
  getImportJob,
  importCommitDialogHandlers,
  isImportPaused,
  importProgressLabel,
  waitingForRebuildRetry,
  isMemoryImport,
  isUnlinkedImport,
  markImportUnlinked,
  isQuoteChanged,
  importBalanceShortfall,
  importSettlement,
  isRetryableFailedJob,
  listImportJobs,
  isMarkdownFile,
  mapImportErrorMessage,
  messageProgress,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_MB,
  PRE_CONVERSATION_ACTIVE_STATUSES,
  PROGRESS_POLL_DEADLINE_MS,
  rebuildHoldView,
  rebuildWait,
  commitConfirmBody,
  slowNote,
  stoppedSentences,
  retryImportJob,
  uploadFileResumable,
  type BranchPolicy,
  type ImportJob,
} from "@/lib/conv-import";
import { IMPORTS_CLOSED } from "@/lib/import-closed";
import CoverImg from "@/components/CoverImg.vue";
import AccountIcon from "@/components/AccountIcon.vue";

const { t } = useI18n();
const { locale, lp } = useLocalePath();
const route = useRoute();
const router = useRouter();
const session = useSession();

const routeId = computed(() => String(route.params.id || ""));
const queryJobId = computed(() => (typeof route.query.job === "string" ? route.query.job : ""));

const loading = ref(true);
const loadError = ref("");
const detailReadFailed = ref(false);
const cardRoleId = ref("");
const cardNumber = ref("");
const cardName = ref("");
const cardAvatar = ref("");

const job = ref<ImportJob | null>(null);
const activeJobs = ref<ImportJob[]>([]);
const localFile = ref<File | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const reselectInput = ref<HTMLInputElement | null>(null);
const dragging = ref(false);

const localError = ref("");
const actionError = ref("");
const toastMessage = ref("");
const creating = ref(false);
const uploading = ref(false);
const uploadInterrupted = ref(false);
const uploadDoneParts = ref(0);
const uploadTotalParts = ref(0);
const rechecking = ref(false);
const committing = ref(false);
const retrying = ref(false);
const cancelling = ref(false);
const deletingConv = ref(false);
const openingChat = ref(false);

const saveTitle = ref("");
/** 按「繼續」後伺服器說積分不夠：停住的匯入沒有餘額資料，只能這樣知道 */
const resumeShort = ref(false);
const branchPolicy = ref<BranchPolicy>("last_complete");

let uploadAbort: AbortController | null = null;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let pollRequest: AbortController | undefined;
let recordedConvId = "";
let loadSeq = 0;

const KNOWN_DIAG_KEYS = new Set([
  "duplicate_exact_message",
  "consecutive_same_role",
  "repeated_round",
  "meta_note_line",
  "missing_state_block",
  "malformed_state_block",
]);

const cardBackHref = computed(() =>
  cardNumber.value || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(routeId.value)
    ? lp(`/cards/${encodeURIComponent(cardNumber.value || routeId.value)}`)
    : { path: lp("/library"), query: { tab: "conversations" } },
);
const displayCardName = computed(() =>
  cardName.value || job.value?.preview?.characterName || (cardNumber.value ? `#${cardNumber.value}` : ""),
);
const playTargetId = computed(() => cardNumber.value || routeId.value || cardRoleId.value);
const playResumeHref = computed(() => {
  const convId = job.value?.conversationId;
  if (!convId) return lp(`/play/${encodeURIComponent(playTargetId.value)}`);
  return lp(`/play/${encodeURIComponent(playTargetId.value)}?resume=${encodeURIComponent(convId)}`);
});
const recentChatsHref = computed(() => ({ path: lp("/library"), query: { tab: "conversations" } }));
const walletHref = computed(() => lp("/wallet"));

const preview = computed(() => job.value?.preview ?? null);
const canReloadDetail = computed(() => detailReadFailed.value || (job.value?.status === "ready_for_preview" && !preview.value));
const isLongConversation = computed(() => (preview.value?.estimatedChapters ?? 0) > 0);
const insufficientBalance = computed(() => isLongConversation.value && preview.value?.sufficientBalance === false);
const balanceShortfall = computed(() => (preview.value ? importBalanceShortfall(preview.value) : 0));
const quoteCap = computed(() => preview.value?.maxCredits || preview.value?.estimatedCredits || 0);
const holdView = computed(() => (job.value ? rebuildHoldView(job.value) : { kind: "legacy" as const }));
const settlement = computed(() => (job.value ? importSettlement(job.value) : { kind: "none" as const }));

const detectedEntities = computed(() => preview.value?.entities ?? []);
const visibleEntities = computed(() => detectedEntities.value.slice(0, 5));
const hasMoreEntities = computed(() => detectedEntities.value.length > 5);

const diagnosticItems = computed(() => {
  const counts = preview.value?.diagnosticCounts ?? {};
  const list: { key: string; label: string; count: number }[] = [];
  let other = 0;
  for (const [k, v] of Object.entries(counts)) {
    if (!v || v <= 0) continue;
    if (KNOWN_DIAG_KEYS.has(k)) {
      list.push({ key: k, label: t(`importChat.diag.${k}`), count: v });
    } else {
      other += v;
    }
  }
  if (other > 0) {
    list.push({ key: "other", label: t("importChat.diag.other"), count: other });
  }
  return list;
});

const hasDuplicateRounds = computed(() => {
  const c = preview.value?.diagnosticCounts ?? {};
  return (c.repeated_round ?? 0) > 0 || (c.consecutive_same_role ?? 0) > 0;
});

const uploadPercent = computed(() => {
  if (!job.value) return 0;
  const total = Math.max(1, job.value.expectedParts || uploadTotalParts.value || 1);
  const done = Math.max(job.value.uploadedParts?.length ?? 0, uploadDoneParts.value);
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
});

const commitPercent = computed(() => {
  if (!job.value || !job.value.totalMessages) return 0;
  return Math.max(0, Math.min(100, Math.round((job.value.committedMessages / job.value.totalMessages) * 100)));
});

// The total is re-estimated on resume and as notes merge. Only completed steps are durable.
const retryWait = computed(() => !!job.value && waitingForRebuildRetry(job.value));
const merging = computed(() => !retryWait.value && job.value?.status === "memory_running" && job.value.memoryStage === "merging");
/** How full the bar is; undefined keeps it indeterminate (queued, nothing organised yet, or no counts). */
const barRatio = computed(() => (job.value?.status === "memory_running" && messageProgress(job.value)?.ratio) || undefined);
const progressText = computed(() => {
  const progress = job.value && messageProgress(job.value);
  // A resumed import keeps its count while it queues; a new one has nothing to report yet.
  if (!progress || (job.value?.status === "memory_pending" && !progress.done)) return "";
  return t("importChat.rebuild.progressChip", { done: fmtNum(progress.done), total: fmtNum(progress.total) }, progress.total);
});
const rebuildNote = computed(() => {
  if (retryWait.value) return t("importChat.rebuild.retryWaitNote");
  const slow = job.value?.status === "memory_running" && slowNote(job.value);
  if (slow) return t(slow);
  if (merging.value) return t("importChat.rebuild.mergingSub");
  if (job.value?.status !== "memory_pending") return "";
  const wait = rebuildWait(job.value);
  if (wait.kind === "queue") return wait.ahead ? t("importChat.rebuild.queueAhead", { n: fmtNum(wait.ahead) }, wait.ahead) : t("importChat.rebuild.queueNext");
  return t(wait.kind === "starting" ? "importChat.rebuild.startingSub" : wait.kind === "own" ? "importChat.rebuild.waitOwn" : "importChat.rebuild.pendingSub");
});
const rebuildTitle = computed(() => {
  if (retryWait.value) return t("importChat.chip.retryWait");
  if (job.value?.status !== "memory_pending") return t("importChat.rebuild.runningTitle");
  return t(rebuildWait(job.value).kind === "starting" ? "importChat.rebuild.startingTitle" : "importChat.rebuild.pendingTitle");
});

const previewExpiresText = computed(() => {
  if (!job.value?.expiresAt) return "";
  const d = new Date(job.value.expiresAt);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(locale.value, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
});

/** 匯入暫停時確認被拒：這次沒有送出也沒有扣點，預覽照原本的期限保留。 */
function pausedCommitMessage() {
  return previewExpiresText.value
    ? t("importChat.paused.previewKept", { time: previewExpiresText.value })
    : t("importChat.paused.notCommitted");
}

const fmtNum = (n: number | undefined) => new Intl.NumberFormat(locale.value).format(Math.max(0, Math.round(Number(n) || 0)));

const entityRoleLabel = (role: string) => {
  if (role === "user") return t("importChat.preview.roleUser");
  if (role === "assistant") return t("importChat.preview.roleAssistant");
  return t("importChat.preview.roleCast");
};

const activeJobActionLabel = (item: ImportJob) => {
  if (IMPORTS_CLOSED && item.status !== "ready_for_preview") return t("importChat.activeJobs.viewProgress");
  if (item.status === "uploading") return t("importChat.upload.continue");
  if (item.status === "ready_for_preview") return t("importChat.activeJobs.viewPreview");
  if (item.status === "failed") return t(isRetryableFailedJob(item) ? "importChat.activeJobs.retry" : "importChat.error.reselectFile");
  return t("importChat.activeJobs.viewProgress");
};

const failedJobMessage = computed(() => {
  if (!job.value) return "";
  return mapImportErrorMessage(job.value.errorCode, job.value.errorLine, isRetryableFailedJob(job.value), t);
});

const memoryFailedTitle = computed(() =>
  t(resumeShort.value ? "importChat.failed.balanceTitle" : "importChat.failed.otherTitle"));

const memoryFailedBody = computed(() => {
  if (!job.value) return "";
  if (IMPORTS_CLOSED) return t("importChat.closed.stopped");
  const params = {
    done: fmtNum(job.value.memoryCompletedMessages),
    total: fmtNum(job.value.memoryTotalMessages),
  };
  // 每句都完整；中日文句子之間不空格
  return stoppedSentences(job.value).map(key => t(key, params)).join(/^(zh|ja)/.test(locale.value) ? "" : " ");
});
const canResume = computed(() => !IMPORTS_CLOSED && job.value?.memoryResumable === true);
/** 停住的對話能在這一頁讀紀錄、刪除；其他情況到最近對話處理 */
const canManageStopped = computed(() => (IMPORTS_CLOSED || canResume.value) && !!job.value?.conversationId);


function showToast(msg: string) {
  toastMessage.value = msg;
  setTimeout(() => {
    if (toastMessage.value === msg) toastMessage.value = "";
  }, 4000);
}

async function ensureConversationRecorded(j: ImportJob | null) {
  if (!j?.conversationId || recordedConvId === j.conversationId) return;
  const roleId = j.roleId || cardRoleId.value;
  if (!roleId) return;
  try {
    const token = await session.accessToken();
    if (!token) return;
    await recordConversation(token, DEFAULT_PROVIDER, roleId, j.conversationId);
    recordedConvId = j.conversationId;
    markImportUnlinked(j.importId, false);
  } catch {
    // Non-fatal: PlayPage also records the conversation upon visit.
  }
}

function hydratePreviewDefaults(j: ImportJob) {
  if (j.status === "ready_for_preview" && !saveTitle.value) {
    const pv = j.preview;
    const baseName = (j.filename || "").replace(/\.[^.]+$/, "");
    saveTitle.value = (pv?.title || pv?.characterName || baseName).slice(0, 100);
  }
}

function openListedJob(item: ImportJob) {
  // Only the job detail has a fresh quote and checks whether memory work can resume.
  if (item.status === "ready_for_preview" || isMemoryImport(item.status)) {
    void router.push({ query: { ...route.query, job: item.importId } });
  } else {
    setActiveJob(item);
  }
}

function setActiveJob(next: ImportJob | null, syncQuery = true) {
  if (next?.importId !== job.value?.importId || next?.status !== job.value?.status) resumeShort.value = false;
  if (next?.status === "cancelled") actionError.value = "";
  job.value = next;
  if (next) {
    if (next.status === "committing" || next.status === "importing" || isMemoryImport(next.status)) {
      if (!next.conversationId || recordedConvId !== next.conversationId) markImportUnlinked(next.importId, true);
    }
    hydratePreviewDefaults(next);
    void ensureConversationRecorded(next);
    if (syncQuery && route.query.job !== next.importId) {
      void router.replace({ query: { ...route.query, job: next.importId } });
    }
  } else if (syncQuery && route.query.job) {
    const q = { ...route.query };
    delete q.job;
    void router.replace({ query: q });
  }
  schedulePoll();
}

function clearPoll() {
  pollRequest?.abort();
  pollRequest = undefined;
  if (pollTimer !== undefined) {
    clearTimeout(pollTimer);
    pollTimer = undefined;
  }
}

function shouldPollStatus(s?: string): boolean {
  return s === "queued" || s === "parsing" || s === "committing" || s === "importing" || s === "memory_pending" || s === "memory_running";
}

function pollIntervalMs(s?: string): number {
  const hidden = typeof document !== "undefined" && document.hidden;
  if (hidden) return 15_000;
  if (s === "queued" || s === "parsing" || s === "committing" || s === "importing") return 2500;
  return 6000;
}

function schedulePoll() {
  clearPoll();
  const cur = job.value;
  if (!cur || !shouldPollStatus(cur.status)) return;
  pollTimer = setTimeout(() => {
    void pollOnce();
  }, pollIntervalMs(cur.status));
}

async function pollOnce() {
  const cur = job.value;
  if (loading.value || !cur || !shouldPollStatus(cur.status)) return;
  // A visibility refresh replaces the previous timer or in-flight status read.
  clearPoll();
  pollRequest = new AbortController();
  const { signal } = pollRequest;
  // Bound the wait even if the transport never settles. Only retry the status GET.
  pollTimer = setTimeout(schedulePoll, PROGRESS_POLL_DEADLINE_MS);
  let latest: ImportJob | undefined;
  try {
    const token = await session.accessToken();
    if (token && !signal.aborted) latest = await getImportJob(token, cur.importId, signal);
  } catch {
    // Keep the last confirmed progress through transient failures.
  }
  if (signal.aborted) return;
  pollRequest = undefined;
  if (job.value === cur && latest?.importId === cur.importId) setActiveJob(latest, false);
  else schedulePoll();
}

function onVisibilityChange() {
  if (!document.hidden && job.value && shouldPollStatus(job.value.status)) {
    void pollOnce();
  }
}

async function loadInitial() {
  const seq = ++loadSeq;
  clearPoll();
  loading.value = true;
  loadError.value = "";
  detailReadFailed.value = false;
  quoteChanged.value = false;
  saveTitle.value = "";
  actionError.value = "";
  localError.value = "";
  document.title = pageTitle(t("importChat.title"));
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("unauthorized");
    const authorized = await ensurePlayAuthorization(token, route.fullPath, DEFAULT_PROVIDER);
    if (!authorized || seq !== loadSeq) return;

    // Resolve card metadata: try published playable first, then author source (draft/private),
    // then fetchCard metadata, and finally allow raw UUID roleId fallback.
    let resolvedOK = false;
    for (const asSource of [false, true]) {
      try {
        const resolved = await resolvePlayCard(routeId.value, DEFAULT_PROVIDER, contentLang(locale.value), asSource);
        if (seq !== loadSeq) return;
        cardRoleId.value = resolved.roleId;
        cardNumber.value = resolved.number;
        cardName.value = resolved.card ? displayName(resolved.card.name, locale.value) : resolved.title || "";
        cardAvatar.value = resolved.card?.avatarUrl || "";
        resolvedOK = true;
        break;
      } catch {
        // Fall through to next resolution path.
      }
    }
    if (!resolvedOK) {
      try {
        const card = await fetchCard(routeId.value, contentLang(locale.value), { quiet: true });
        if (seq !== loadSeq) return;
        cardRoleId.value = card.roleId;
        cardNumber.value = String(card.num ?? card.id);
        cardName.value = displayName(card.name, locale.value);
        cardAvatar.value = card.avatarUrl || "";
        resolvedOK = true;
      } catch {
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(routeId.value)) {
          cardRoleId.value = routeId.value;
          resolvedOK = true;
        }
      }
    }
    if (!resolvedOK) {
      if (seq === loadSeq) loadError.value = t("importChat.error.roleUnavailable");
      return;
    }

    if (queryJobId.value) {
      try {
        const fetched = await getImportJob(token, queryJobId.value);
        if (seq !== loadSeq) return;
        setActiveJob(fetched, false);
      } catch (err) {
        if (seq !== loadSeq) return;
        const { status, code } = extractApiCode(err);
        detailReadFailed.value = !status || status === 408 || status === 429 || status >= 500;
        if (!detailReadFailed.value) loadError.value = mapImportErrorMessage(code || "not_found", undefined, false, t);
        setActiveJob(null, false);
      }
    } else {
      setActiveJob(null, false);
      const list = await listImportJobs(token, { roleId: cardRoleId.value, limit: 10 });
      if (seq !== loadSeq) return;
      activeJobs.value = list.filter((item) => PRE_CONVERSATION_ACTIVE_STATUSES.has(item.status) || isMemoryImport(item.status) || isUnlinkedImport(item));
    }
  } catch (err) {
    if (seq !== loadSeq) return;
    const { code } = extractApiCode(err);
    loadError.value = mapImportErrorMessage(code || "import_unavailable", undefined, true, t);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

function openPicker() {
  fileInput.value?.click();
}

function openReselectPicker() {
  reselectInput.value?.click();
}

function onDrop(e: DragEvent) {
  dragging.value = false;
  const picked = e.dataTransfer?.files?.[0];
  if (picked) void handleNewFile(picked);
}

function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const picked = input.files?.[0];
  input.value = "";
  if (picked) void handleNewFile(picked);
}

function onReselectChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const picked = input.files?.[0];
  input.value = "";
  if (!picked || !job.value) return;
  localError.value = "";
  actionError.value = "";
  if (job.value.declaredBytes > 0 && picked.size !== job.value.declaredBytes) {
    localError.value = t("importChat.upload.reselectMismatch");
    return;
  }
  localFile.value = picked;
  void runUpload(job.value, picked);
}

async function handleNewFile(picked: File) {
  if (IMPORTS_CLOSED) return;
  localError.value = "";
  actionError.value = "";
  if (isMarkdownFile(picked)) {
    localError.value = t("importChat.error.unsupportedFormat");
    return;
  }
  if (picked.size === 0) {
    localError.value = t("importChat.error.empty");
    return;
  }
  if (picked.size > MAX_IMPORT_BYTES) {
    localError.value = t("importChat.error.fileTooLarge", { limitMb: MAX_IMPORT_MB });
    return;
  }
  if (creating.value || !cardRoleId.value) return;
  creating.value = true;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("unauthorized");
    const created = await createImportJob(token, {
      roleId: cardRoleId.value,
      filename: picked.name || "import.txt",
      byteSize: picked.size,
    });
    localFile.value = picked;
    saveTitle.value = "";
    setActiveJob(created);
    await runUpload(created, picked);
  } catch (err) {
    const { status, code } = extractApiCode(err);
    localError.value = isImportPaused(err)
      ? t("importChat.paused.notSent")
      : mapImportErrorMessage(code || (status === 413 ? "file_too_large" : "import_unavailable"), undefined, true, t);
  } finally {
    creating.value = false;
  }
}

async function runUpload(target: ImportJob, file: File) {
  if (IMPORTS_CLOSED || uploading.value) return;
  uploading.value = true;
  uploadInterrupted.value = false;
  actionError.value = "";
  uploadDoneParts.value = target.uploadedParts?.length ?? 0;
  uploadTotalParts.value = Math.max(1, target.expectedParts || 1);
  uploadAbort = new AbortController();
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("unauthorized");
    const completed = await uploadFileResumable(
      token,
      target,
      file,
      (updated, done, total) => {
        job.value = updated;
        uploadDoneParts.value = done;
        uploadTotalParts.value = total;
      },
      uploadAbort.signal,
    );
    setActiveJob(completed);
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") return;
    uploadInterrupted.value = true;
    const { code } = extractApiCode(err);
    if (code === "import_state_conflict") {
      actionError.value = t("importChat.error.stateConflict");
      void refreshCurrentJob();
    } else if (code) {
      actionError.value = mapImportErrorMessage(code, undefined, true, t);
    }
  } finally {
    uploading.value = false;
    uploadAbort = null;
  }
}

function continueUpload() {
  if (!job.value) return;
  if (localFile.value) {
    void runUpload(job.value, localFile.value);
  } else {
    openReselectPicker();
  }
}

async function refreshCurrentJob() {
  if (!job.value) return;
  const target = job.value;
  const seq = loadSeq;
  rechecking.value = true;
  actionError.value = "";
  try {
    const token = await session.accessToken();
    if (!token) return;
    const latest = await getImportJob(token, target.importId);
    if (seq === loadSeq && job.value === target) setActiveJob(latest, false);
  } catch (err) {
    if (seq !== loadSeq || job.value !== target) return;
    const { code } = extractApiCode(err);
    actionError.value = mapImportErrorMessage(code || "import_unavailable", undefined, true, t);
  } finally {
    rechecking.value = false;
  }
}

async function cancelCurrentJob() {
  if (!job.value || cancelling.value) return;
  const ok = await confirmDialog({
    title: t("importChat.cancel.confirmTitle"),
    message: t("importChat.cancel.confirmBody"),
    confirmText: t("importChat.cancel.confirmAction"),
    cancelText: t("importChat.cancel.keepAction"),
    danger: true,
    focusCancel: true,
    phraseWrap: true,
  });
  if (!ok) return;
  cancelling.value = true;
  actionError.value = "";
  uploadAbort?.abort();
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("unauthorized");
    const cancelled = await cancelImportJob(token, job.value.importId);
    localFile.value = null;
    setActiveJob(cancelled);
  } catch (err) {
    const { code } = extractApiCode(err);
    actionError.value = mapImportErrorMessage(code || "import_unavailable", undefined, true, t);
    if (code === "import_state_conflict" || code === "import_already_committed") {
      void refreshCurrentJob();
    }
  } finally {
    cancelling.value = false;
  }
}

/** 上限變高而沒有開始：在報價旁說明，玩家再按一次就收起。 */
const quoteChanged = ref(false);

async function onSubmitCommit() {
  if (IMPORTS_CLOSED || !job.value || !preview.value || committing.value || insufficientBalance.value || preview.value.tooLong) return;
  actionError.value = "";
  quoteChanged.value = false;

  // Bind confirmation to what was shown, even if a refresh or navigation races it.
  const target = job.value;
  const seq = loadSeq;
  const valid = () => seq === loadSeq && job.value === target;
  const opts = {
    title: saveTitle.value.trim(),
    branchPolicy: branchPolicy.value,
    rebuildMemory: isLongConversation.value,
    maxCredits: target.memoryWaived ? 0 : quoteCap.value,
  };
  async function executeCommit() {
    if (!valid()) return;
    const token = await session.accessToken();
    if (!valid()) return;
    if (!token) throw new Error("unauthorized");
    let committed: ImportJob;
    try {
      committed = await commitImportJob(token, target.importId, opts);
    } catch (err) {
      if (!valid()) return;
      if (!isQuoteChanged(err)) throw err;
      await refreshCurrentJob();
      if (seq === loadSeq && job.value?.importId === target.importId) quoteChanged.value = !actionError.value;
      return;
    }
    if (!valid()) {
      // The request may have succeeded after the player left this page.
      if (committed.importId === target.importId) markImportUnlinked(committed.importId, true);
      return;
    }
    if (committed.importId !== target.importId) showToast(t("importChat.commit.dedupedToast"));
    setActiveJob(committed);
  }

  if (!opts.rebuildMemory) {
    committing.value = true;
    try {
      await executeCommit();
    } catch (err) {
      const { code } = extractApiCode(err);
      actionError.value = isImportPaused(err)
        ? pausedCommitMessage()
        : mapImportErrorMessage(code || "import_unavailable", undefined, true, t);
    } finally {
      committing.value = false;
    }
    return;
  }

  const pv = preview.value;
  const ok = await confirmDialog({
    title: t("importChat.confirm.title"),
    message: t(commitConfirmBody(job.value), {
      messages: fmtNum(pv.messageCount),
      cardName: cardName.value || pv.characterName || routeId.value,
      credits: fmtNum(pv.estimatedCredits),
      maxCredits: fmtNum(pv.maxCredits || pv.estimatedCredits),
    }),
    confirmText: t("importChat.confirm.submit"),
    cancelText: t("importChat.confirm.back"),
    pendingConfirmText: t("importChat.confirm.checkStatus"),
    focusCancel: true,
    phraseWrap: true,
    valid,
    ...importCommitDialogHandlers(t, executeCommit, async () => { if (valid()) await refreshCurrentJob(); }, pausedCommitMessage),
  });
  void ok;
}

async function onRetryJob() {
  if (IMPORTS_CLOSED || !job.value || retrying.value) return;
  retrying.value = true;
  actionError.value = "";
  resumeShort.value = false;
  try {
    const token = await session.accessToken();
    if (!token) return;
    const retried = await retryImportJob(token, job.value.importId);
    setActiveJob(retried);
  } catch (err) {
    const { status, code } = extractApiCode(err);
    if (status === 402 || code === "insufficient_balance" || code === "insufficient_credits") {
      resumeShort.value = true;
      actionError.value = t("importChat.failed.balanceTitle");
    } else {
      actionError.value = mapImportErrorMessage(code || "import_unavailable", undefined, true, t);
    }
  } finally {
    retrying.value = false;
  }
}

async function onDeleteImportedConversation() {
  const targetJob = job.value;
  const convId = targetJob?.conversationId;
  if (!targetJob || !convId || deletingConv.value) return;
  const roleId = targetJob.roleId || cardRoleId.value;
  const isPending = targetJob.status === "memory_pending";
  const waiting = waitingForRebuildRetry(targetJob);
  if (!isPending && !waiting && targetJob.status !== "memory_failed") return;
  const ok = await confirmDialog({
    title: t("library.recent.confirmTitle"),
    message: waiting ? t("importChat.rebuild.retryDeleteWarning") : isPending
      ? t(IMPORTS_CLOSED ? "importChat.closed.deletePendingBody" : "importChat.deleteEscape.pendingBody")
      : t(IMPORTS_CLOSED ? "importChat.closed.deleteBody" : "importChat.deleteEscape.failedBody", { actualCredits: fmtNum(targetJob.memoryActualCredits) }),
    confirmText: t("importChat.deleteEscape.button"),
    cancelText: t("dialog.cancel"),
    danger: true,
    focusCancel: true,
    phraseWrap: true,
  });
  // Polling may have resumed the rebuild during the dialog or the preview.
  const stillDeletable = () => job.value?.importId === targetJob.importId && job.value.conversationId === convId &&
    job.value.status === targetJob.status && (!waiting || retryWait.value);
  if (!ok || deletingConv.value || !stillDeletable()) return;
  // A poll may confirm cancellation before the delete response (or a timeout) arrives.
  const deletionSettled = () => job.value?.importId !== targetJob.importId || job.value.status === "cancelled";
  deletingConv.value = true;
  actionError.value = "";
  let submitted = false;
  try {
    const token = await session.accessToken();
    if (!token || !stillDeletable()) return;
    let selectionToken: string | undefined;
    try {
      const preview = await previewConversationDeletion(token, [{
        provider: DEFAULT_PROVIDER,
        conversationId: convId,
        conversationRoleId: roleId,
        conversationTitle: null,
        roleName: cardName.value,
        roleAvatar: cardAvatar.value,
      }], "current");
      if (!preview.selectionToken) {
        actionError.value = t("library.recent.deleteFailed");
        return;
      }
      selectionToken = preview.selectionToken;
    } catch (err) {
      // Only a missing Recents pointer permits direct deletion. Never retry
      // a Worker write through the provider after an error or lost response.
      const { status, code } = extractApiCode(err);
      if (status !== 404 || code !== "not_found") throw err;
    }
    if (!stillDeletable()) return;
    submitted = true;
    if (selectionToken) {
      const res = await deleteConversations(token, selectionToken);
      if (deletionSettled()) return;
      const outcome = res.results.find((r) => r.conversationId === convId);
      if (outcome?.status === "busy") {
        await refreshCurrentJob();
        if (stillDeletable()) actionError.value = t("importChat.rebuild.runningNoDelete");
        return;
      }
      if (outcome?.status !== "deleted") {
        actionError.value = t("library.recent.resultPending");
        return;
      }
    } else {
      await deleteImportedConversation(token, convId);
    }
    if (deletionSettled()) return;
    localFile.value = null;
    setActiveJob(null);
    await loadInitial();
  } catch (err) {
    if (deletionSettled()) return;
    const { status, code } = extractApiCode(err);
    if (code === "conversation_memory_rebuilding") {
      await refreshCurrentJob();
      if (stillDeletable()) actionError.value = t("importChat.rebuild.runningNoDelete");
    } else {
      const uncertain = submitted && (!status || status === 408 || status >= 500);
      actionError.value = t(uncertain ? "library.recent.resultPending" : "library.recent.deleteFailed");
    }
  } finally {
    deletingConv.value = false;
  }
}

async function openImportedChat() {
  if (openingChat.value) return;
  openingChat.value = true;
  try {
    await ensureConversationRecorded(job.value);
    await router.push(playResumeHref.value);
  } finally {
    openingChat.value = false;
  }
}

function resetToFilePicker() {
  uploadAbort?.abort();
  localFile.value = null;
  localError.value = "";
  actionError.value = "";
  saveTitle.value = "";
  setActiveJob(null);
}

watch(routeId, () => {
  void loadInitial();
});
watch(queryJobId, (next) => {
  if (!loading.value && !detailReadFailed.value && next === (job.value?.importId ?? "")) return;
  void loadInitial();
});

onMounted(() => {
  document.addEventListener("visibilitychange", onVisibilityChange);
  void loadInitial();
});

onBeforeUnmount(() => {
  loadSeq++;
  document.removeEventListener("visibilitychange", onVisibilityChange);
  clearPoll();
  uploadAbort?.abort();
});
</script>

<template>
  <div class="page page--narrow ci">
    <nav class="ci__crumb">
      <RouterLink class="link" :to="cardBackHref">← {{ t("importChat.backToCard") }}</RouterLink>
    </nav>

    <header class="ci__head">
      <h1 class="display">{{ t("importChat.title") }}</h1>
      <p class="muted">{{ t("importChat.subtitle") }}</p>
    </header>

    <!-- Loading skeleton -->
    <template v-if="loading">
      <div class="ghost ci__ghost-card" aria-hidden="true" />
      <div class="ghost ci__ghost-main" aria-hidden="true" />
    </template>

    <!-- Initial load error -->
    <div v-else-if="loadError || canReloadDetail" class="panel ci__panel" role="alert">
      <div class="notice notice--error">{{ loadError || t("state.loadFailed") }}</div>
      <div v-if="canReloadDetail" class="ci__actions">
        <button type="button" class="btn btn--primary btn--lg" @click="loadInitial">{{ t("state.refresh") }}</button>
        <RouterLink class="btn" :to="{ query: { ...route.query, job: undefined } }" replace>{{ t("importChat.confirm.back") }}</RouterLink>
      </div>
      <div v-else class="ci__actions">
        <button v-if="queryJobId && cardRoleId && !IMPORTS_CLOSED" type="button" class="btn btn--primary btn--lg" @click="resetToFilePicker">{{ t("importChat.error.reselectFile") }}</button>
        <RouterLink class="btn" :to="cardBackHref">{{ t("importChat.backToCard") }}</RouterLink>
      </div>
    </div>

    <template v-else>
      <!-- Target card bar -->
      <section v-if="displayCardName" class="panel ci__target">
        <CoverImg v-if="cardAvatar" class="ci__thumb" :src="cardAvatar" loading="eager" />
        <span v-else class="ci__thumb mono" :style="{ '--h': hueFrom(cardName || routeId) }">
          <AccountIcon name="cards" />
        </span>
        <div class="ci__target-body">
          <span class="eyebrow">{{ t("importChat.targetCard") }}</span>
          <strong class="ci__target-name">{{ displayCardName }}</strong>
        </div>
        <span class="chip">MMD .txt</span>
      </section>

      <div v-if="toastMessage" class="notice ci__toast" role="status">{{ toastMessage }}</div>
      <div v-if="actionError" class="notice notice--error ci__alert" role="alert">{{ actionError }}</div>

      <!-- Stage A: File picker (when no active job selected) -->
      <template v-if="!job">
        <section v-if="activeJobs.length" class="panel ci__panel">
          <h2 class="ci__section-title">{{ activeJobs.some(j => j.status === "ready") ? t("importChat.title") : t("importChat.activeJobs.title", { n: activeJobs.length }, activeJobs.length) }}</h2>
          <ul class="ci__job-list">
            <li v-for="item in activeJobs" :key="item.importId" class="ci__job-row">
              <div class="ci__job-info">
                <strong class="ci__filename">{{ item.filename }}</strong>
                <span class="subtle">{{ formatBytes(item.declaredBytes) }}</span>
                <span v-if="importProgressLabel(item)">{{ t(importProgressLabel(item)) }}</span>
              </div>
              <button type="button" class="btn btn--sm btn--primary" @click="openListedJob(item)">
                {{ activeJobActionLabel(item) }}
              </button>
            </li>
          </ul>
        </section>

        <section v-if="IMPORTS_CLOSED" class="panel ci__panel" data-import-closed>
          <div class="notice" role="status">{{ t("importChat.closed.notice") }}</div>
          <div class="ci__actions">
            <RouterLink class="btn" :to="cardBackHref">{{ t("importChat.backToCard") }}</RouterLink>
          </div>
        </section>
        <section v-else class="panel ci__panel">
          <div
            class="ci__drop"
            :class="{ 'ci__drop--over': dragging }"
            @dragover.prevent="dragging = true"
            @dragleave.prevent="dragging = false"
            @drop.prevent="onDrop"
          >
            <p class="ci__drop-title ci__drop-title--desktop">{{ t("importChat.pick.dropTitle") }}</p>
            <p class="ci__drop-title ci__drop-title--mobile">{{ t("importChat.pick.mobileTitle") }}</p>
            <p class="subtle">{{ t("importChat.pick.formatRule", { limitMb: MAX_IMPORT_MB }) }}</p>
            <button type="button" class="btn btn--primary btn--lg ci__pick-btn" :disabled="creating" @click="openPicker">
              <AccountIcon v-if="creating" name="refresh" class="ci__spin" />
              <span>{{ t("importChat.pick.button") }}</span>
            </button>
            <input ref="fileInput" class="sr-only" type="file" accept=".txt,text/plain" @change="onFileChange" />
          </div>
          <div v-if="localError" class="notice notice--error ci__local-err" role="alert">{{ localError }}</div>
        </section>
      </template>

      <!-- Stage B: Chunked resumable upload -->
      <section v-else-if="job.status === 'uploading'" class="panel ci__panel">
        <div class="ci__row-head">
          <div>
            <h2 class="ci__section-title">{{ t("importChat.upload.title") }}</h2>
            <p class="ci__filename muted">{{ job.filename }}</p>
          </div>
          <span class="ci__num muted">{{ uploadPercent }}% · {{ formatBytes(job.uploadedBytes) }} / {{ formatBytes(job.declaredBytes) }}</span>
        </div>

        <div class="meter" role="progressbar" :aria-valuenow="uploadPercent" aria-valuemin="0" aria-valuemax="100">
          <i :style="{ '--v': uploadPercent / 100 }" />
        </div>

        <div v-if="IMPORTS_CLOSED" class="notice" role="status">{{ t("importChat.closed.notice") }}</div>
        <div v-else-if="uploadInterrupted" class="notice notice--error" role="alert">
          <strong>{{ t("importChat.upload.interruptedTitle", { done: job.uploadedParts?.length ?? 0, total: job.expectedParts }) }}</strong>
          <p>{{ t("importChat.upload.interruptedBody") }}</p>
        </div>
        <p v-else-if="!localFile && !uploading" class="muted">
          {{ t("importChat.upload.reselectHint", { filename: job.filename }) }}
        </p>
        <p v-else class="muted">
          {{ t("importChat.upload.stayHint", { done: Math.min(job.expectedParts, (job.uploadedParts?.length ?? 0) + (uploading ? 1 : 0)), total: job.expectedParts }) }}
        </p>

        <div v-if="localError" class="notice notice--error" role="alert">{{ localError }}</div>
        <input ref="reselectInput" class="sr-only" type="file" accept=".txt,text/plain" @change="onReselectChange" />

        <div class="ci__actions">
          <button v-if="!uploading && !IMPORTS_CLOSED" type="button" class="btn btn--primary btn--lg" @click="continueUpload">
            {{ localFile ? t("importChat.upload.continue") : t("importChat.upload.reselectButton") }}
          </button>
          <button type="button" class="btn btn--ghost btn--danger" :disabled="cancelling" @click="cancelCurrentJob">
            {{ t("importChat.cancel.button") }}
          </button>
        </div>
      </section>

      <!-- Stage C: Server parsing -->
      <section v-else-if="job.status === 'queued' || job.status === 'parsing'" class="panel ci__panel">
        <div class="ci__row-head">
          <div>
            <h2 class="ci__section-title">{{ t("importChat.parse.title") }}</h2>
            <p class="ci__filename muted">{{ job.filename }} · {{ formatBytes(job.declaredBytes) }}</p>
          </div>
          <span class="chip">{{ job.status === "queued" ? t("importChat.parse.queuedChip") : t("importChat.parse.runningChip") }}</span>
        </div>

        <div class="meter meter--indet" role="progressbar" :aria-valuetext="job.status === 'queued' ? t('importChat.parse.queuedChip') : t('importChat.parse.runningChip')"><i /></div>
        <p class="muted">{{ t("importChat.parse.body") }}</p>

        <div class="ci__actions">
          <RouterLink class="btn" :to="cardBackHref">{{ t("importChat.backToCard") }}</RouterLink>
          <button type="button" class="btn btn--ghost btn--danger" :disabled="cancelling" @click="cancelCurrentJob">
            {{ t("importChat.cancel.button") }}
          </button>
        </div>
      </section>

      <!-- Stage D: Preview, options & credit quote -->
      <template v-else-if="job.status === 'ready_for_preview' && preview">
        <!-- Panel 1: Read-only summary & entities -->
        <section class="panel ci__panel">
          <div class="ci__row-head">
            <div class="ci__file-meta">
              <span class="chip">MMD</span>
              <strong class="ci__filename">{{ job.filename }}</strong>
            </div>
            <span v-if="previewExpiresText" class="subtle">{{ t("importChat.preview.expiresAt", { time: previewExpiresText }) }}</span>
          </div>
          <p class="subtle ci__note">{{ t("importChat.preview.fileDeleted") }}</p>

          <dl class="ci__stats">
            <div class="ci__stat">
              <dt>{{ t("importChat.preview.statTotal") }}</dt>
              <dd>{{ fmtNum(preview.messageCount) }}</dd>
            </div>
            <div class="ci__stat">
              <dt>{{ t("importChat.preview.statUser") }}</dt>
              <dd>{{ fmtNum(preview.userCount) }}</dd>
            </div>
            <div class="ci__stat">
              <dt>{{ t("importChat.preview.statAssistant") }}</dt>
              <dd>{{ fmtNum(preview.assistantCount) }}</dd>
            </div>
            <div class="ci__stat">
              <dt>{{ t("importChat.preview.statState") }}</dt>
              <dd>{{ fmtNum(preview.stateSnapshotCount) }}</dd>
            </div>
          </dl>

          <div v-if="detectedEntities.length" class="ci__roster">
            <h3 class="ci__sub-title">{{ t("importChat.preview.rosterTitle", { n: detectedEntities.length }, detectedEntities.length) }}</h3>
            <div class="ci__chips">
              <span
                v-for="ent in visibleEntities"
                :key="ent.id"
                class="chip"
                :class="{ 'ci__chip--user': ent.role === 'user' }"
              >
                <span class="ci__chip-role">{{ entityRoleLabel(ent.role) }}</span>
                <span>{{ ent.name }}</span>
              </span>
            </div>
            <details v-if="hasMoreEntities" class="ci__details">
              <summary>{{ t("importChat.preview.rosterExpand", { n: detectedEntities.length }) }}</summary>
              <div class="ci__chips ci__chips--full">
                <span
                  v-for="ent in detectedEntities"
                  :key="ent.id"
                  class="chip"
                  :class="{ 'ci__chip--user': ent.role === 'user' }"
                >
                  <span class="ci__chip-role">{{ entityRoleLabel(ent.role) }}</span>
                  <span>{{ ent.name }}</span>
                </span>
              </div>
            </details>
            <p class="subtle">{{ t("importChat.preview.rosterHint", { cardName: cardName || preview.characterName || routeId }) }}</p>
          </div>

          <details v-if="preview.totalDiagnostics > 0 && diagnosticItems.length" class="ci__details">
            <summary>{{ t("importChat.diag.summary", { n: preview.totalDiagnostics }, preview.totalDiagnostics) }}</summary>
            <dl class="ci__kv">
              <template v-for="item in diagnosticItems" :key="item.key">
                <dt>{{ item.label }}</dt>
                <dd class="ci__num">{{ fmtNum(item.count) }}</dd>
              </template>
            </dl>
          </details>
        </section>

        <!-- Too long to organise: nothing to quote or start -->
        <section v-if="preview.tooLong" class="panel ci__panel">
          <h2 class="ci__section-title">{{ t("importChat.tooLong.title") }}</h2>
          <div v-if="IMPORTS_CLOSED" class="notice ci__note" role="status">{{ t("importChat.closed.notice") }}</div>
          <div v-else class="notice notice--error ci__note" role="alert">{{ t("importChat.tooLong.body") }}</div>
          <div class="ci__actions ci__actions--primary">
            <button v-if="!IMPORTS_CLOSED" type="button" class="btn btn--lg" @click="resetToFilePicker">{{ t("importChat.error.reselectFile") }}</button>
            <button type="button" class="btn btn--ghost btn--danger" :disabled="cancelling" @click="cancelCurrentJob">
              {{ t("importChat.cancel.button") }}
            </button>
          </div>
        </section>

        <!-- Panel 2: Settings, quote & confirm -->
        <section v-else class="panel ci__panel">
          <div class="field">
            <label for="ci-save-title">{{ t("importChat.settings.saveNameLabel") }}</label>
            <input
              id="ci-save-title"
              v-model="saveTitle"
              class="input"
              type="text"
              maxlength="100"
              :placeholder="t('importChat.settings.saveNamePlaceholder')"
            />
          </div>

          <div v-if="!isLongConversation" class="notice" role="status">
            {{ t("importChat.memory.shortConversationNote") }}
          </div>

          <div v-else class="ci__quote">
            <h2 class="ci__section-title">{{ t("importChat.memory.title") }}</h2>
            <div v-if="quoteChanged" class="notice notice--error ci__note" role="alert">{{ t("importChat.quote.changed") }}</div>

            <dl class="ci__kv ci__kv--box">
              <dt>{{ t("importChat.quote.timeLabel") }}</dt>
              <dd class="ci__num">{{ formatRebuildDuration(preview.estimatedSeconds, t) }}</dd>
              <template v-if="job?.memoryWaived === true">
                <dt>{{ t("importChat.rebuild.waivedLabel") }}</dt>
                <dd class="ci__num ci__num--success">{{ t("importChat.rebuild.waivedValue") }}</dd>
              </template>
              <template v-else>
                <dt>{{ t("importChat.quote.creditsLabel") }}</dt>
                <dd class="ci__num ci__num--accent">{{ t("importChat.quote.creditsValue", { credits: fmtNum(preview.estimatedCredits) }, preview.estimatedCredits) }}</dd>
                <dt>{{ t("importChat.quote.capLabel") }}</dt>
                <dd class="ci__num ci__num--strong">{{ t("importChat.quote.capValue", { maxCredits: fmtNum(quoteCap) }, quoteCap) }}</dd>
              </template>
            </dl>
            <p class="subtle">{{ job?.memoryWaived === true ? t("importChat.rebuild.waivedNote") : t("importChat.quote.pricingNote") }}</p>

            <div v-if="insufficientBalance && !IMPORTS_CLOSED" class="notice notice--error ci__shortfall" role="alert">
              <p>{{ t("importChat.quote.insufficientBody", { balance: fmtNum(preview.availableCredits), shortfall: fmtNum(balanceShortfall) }) }}</p>
              <div class="ci__inline-actions">
                <a class="btn btn--sm btn--primary" :href="walletHref" target="_blank" rel="noopener">{{ t("importChat.quote.topUp") }}</a>
                <button type="button" class="btn btn--sm" :disabled="rechecking" @click="refreshCurrentJob">
                  <AccountIcon v-if="rechecking" name="refresh" class="ci__spin" />
                  <span>{{ t("importChat.quote.recheckBalance") }}</span>
                </button>
              </div>
            </div>

            <details class="ci__details">
              <summary class="ci__adv-summary">
                <span>{{ t("importChat.advanced.summary") }}</span>
                <span v-if="hasDuplicateRounds" class="chip">{{ t("importChat.advanced.dupDetectedChip") }}</span>
              </summary>
              <fieldset class="ci__radios">
                <legend class="sr-only">{{ t("importChat.advanced.branchLabel") }}</legend>
                <p class="subtle">{{ t("importChat.advanced.branchHint") }}</p>
                <label class="ci__radio">
                  <input v-model="branchPolicy" type="radio" value="last_complete" />
                  <span>{{ t("importChat.advanced.lastComplete") }}</span>
                </label>
                <label class="ci__radio">
                  <input v-model="branchPolicy" type="radio" value="first_complete" />
                  <span>{{ t("importChat.advanced.firstComplete") }}</span>
                </label>
                <label class="ci__radio">
                  <input v-model="branchPolicy" type="radio" value="keep_all" />
                  <span>{{ t("importChat.advanced.keepAll") }}</span>
                </label>
              </fieldset>
            </details>
          </div>

          <div v-if="IMPORTS_CLOSED" class="notice" role="status">{{ t("importChat.closed.notice") }}</div>
          <div class="ci__actions ci__actions--primary">
            <button
              type="button"
              class="btn btn--primary btn--lg"
              :disabled="IMPORTS_CLOSED || committing || insufficientBalance"
              @click="onSubmitCommit"
            >
              {{ isLongConversation ? t("importChat.commit.withMemory") : t("importChat.commit.onlyHistory") }}
            </button>
            <button type="button" class="btn btn--ghost btn--danger" :disabled="cancelling || committing" @click="cancelCurrentJob">
              {{ t("importChat.cancel.button") }}
            </button>
          </div>
        </section>
      </template>

      <!-- Stage E: Writing messages -->
      <section v-else-if="job.status === 'committing' || job.status === 'importing'" class="panel ci__panel">
        <div class="ci__row-head">
          <h2 class="ci__section-title">{{ t("importChat.writing.title") }}</h2>
          <span v-if="job.totalMessages > 0" class="ci__num muted">
            {{ t("importChat.writing.progress", { committed: fmtNum(job.committedMessages), total: fmtNum(job.totalMessages) }) }}
          </span>
        </div>

        <div
          class="meter"
          :class="{ 'meter--indet': !job.totalMessages }"
          role="progressbar"
          :aria-valuenow="job.totalMessages ? commitPercent : undefined"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <i :style="job.totalMessages ? { '--v': commitPercent / 100 } : undefined" />
        </div>
        <p class="muted">{{ t("importChat.writing.body") }}</p>

        <div class="ci__actions">
          <RouterLink class="btn" :to="cardBackHref">{{ t("importChat.backToCard") }}</RouterLink>
          <RouterLink class="btn btn--ghost" :to="recentChatsHref">{{ t("importChat.rebuild.goRecentChats") }}</RouterLink>
        </div>
      </section>

      <!-- Stage F: Background memory rebuild -->
      <section v-else-if="job.status === 'memory_pending' || job.status === 'memory_running'" class="panel ci__panel">
        <div class="ci__row-head">
          <h2 class="ci__section-title">{{ rebuildTitle }}</h2>
          <span v-if="progressText" class="chip ci__chip--accent" role="status">{{ progressText }}</span>
        </div>

        <div class="meter" :class="{ 'meter--indet': !barRatio, 'meter--busy': barRatio && merging }" role="progressbar" :aria-label="rebuildTitle"
          :aria-valuemin="barRatio && 0" :aria-valuemax="barRatio && 100" :aria-valuenow="barRatio && Math.floor(barRatio * 100)">
          <i :style="barRatio ? { '--v': barRatio } : undefined" />
        </div>
        <p v-if="rebuildNote" class="muted ci__note">{{ rebuildNote }}</p>

        <dl class="ci__kv ci__kv--box" :data-hold="holdView.kind">
          <template v-if="holdView.kind === 'pending'">
            <dt>{{ t("importChat.quote.creditsLabel") }}</dt>
            <dd class="ci__num">{{ t("importChat.quote.creditsValue", { credits: fmtNum(job.memoryEstimatedCredits) }, job.memoryEstimatedCredits) }}</dd>
            <dt>{{ t("importChat.quote.capLabel") }}</dt>
            <dd class="ci__num ci__num--strong">{{ t("importChat.quote.capValue", { maxCredits: fmtNum(holdView.maxCredits) }, holdView.maxCredits) }}</dd>
          </template>
          <template v-else-if="holdView.kind === 'waived'">
            <dt>{{ t("importChat.rebuild.waivedLabel") }}</dt>
            <dd class="ci__num ci__num--success">{{ t("importChat.rebuild.waivedValue") }}</dd>
          </template>
          <template v-else>
            <dt>{{ t("importChat.rebuild.spentLabel") }}</dt>
            <dd class="ci__num ci__num--strong">{{ t("importChat.done.actualValue", { credits: fmtNum(job.memoryActualCredits) }, job.memoryActualCredits) }}</dd>
            <dt>{{ t("importChat.quote.creditsLabel") }}</dt>
            <dd class="ci__num">{{ t("importChat.quote.creditsValue", { credits: fmtNum(job.memoryEstimatedCredits) }, job.memoryEstimatedCredits) }}</dd>
          </template>
        </dl>
        <p v-if="holdView.kind === 'pending'" class="subtle">{{ t("importChat.rebuild.pendingHoldNote", { maxCredits: fmtNum(holdView.maxCredits) }) }}</p>
        <p v-else-if="holdView.kind === 'held'" class="subtle">{{ t("importChat.rebuild.holdNote", { held: fmtNum(holdView.held) }) }}</p>
        <p v-else-if="holdView.kind === 'atCap'" class="subtle">{{ t("importChat.rebuild.atCapNote") }}</p>
        <p v-else-if="holdView.kind === 'waived'" class="subtle">{{ t("importChat.rebuild.waivedNote") }}</p>

        <p v-if="!retryWait" class="muted">{{ t("importChat.rebuild.leaveHint") }}</p>
        <p v-if="job.rawDeleted" class="subtle">{{ t("importChat.rebuild.rawDeletedNote") }}</p>

        <div class="ci__actions ci__actions--primary">
          <button type="button" class="btn btn--primary btn--lg" :disabled="openingChat" @click="openImportedChat">{{ t("importChat.rebuild.readHistory") }}</button>
          <RouterLink class="btn" :to="recentChatsHref">{{ t("importChat.rebuild.goRecentChats") }}</RouterLink>
        </div>

        <div class="ci__escape">
          <button
            v-if="(job.status === 'memory_pending' || retryWait) && job.conversationId"
            type="button"
            class="btn btn--sm btn--ghost btn--danger"
            :disabled="deletingConv"
            @click="onDeleteImportedConversation"
          >
            {{ t("importChat.deleteEscape.button") }}
          </button>
          <p v-else-if="job.status === 'memory_running' && !retryWait" class="subtle">{{ t("importChat.rebuild.runningNoDelete") }}</p>
        </div>
      </section>

      <!-- Stage G: Completed -->
      <section v-else-if="job.status === 'ready'" class="panel ci__panel">
        <div class="ci__row-head">
          <h2 class="ci__section-title">
            {{ job.memoryTotalSegments > 0 ? t("importChat.done.titleWithMemory") : t("importChat.done.titleHistoryOnly") }}
          </h2>
          <span class="chip ci__chip--success">✓</span>
        </div>

        <p class="muted">
          {{
            job.memoryTotalSegments > 0
              ? t("importChat.done.summaryWithMemory", { messages: fmtNum(job.totalMessages) })
              : t("importChat.done.bodyHistoryOnly", { messages: fmtNum(job.totalMessages) }, job.totalMessages)
          }}
        </p>
        <p v-if="job.memoryPartSkipped" class="muted ci__note">{{ t("importChat.done.partSkipped") }}</p>
        <dl v-if="settlement.kind !== 'none'" class="ci__kv ci__kv--box" :data-settlement="settlement.kind">
          <template v-if="settlement.kind === 'refund' || settlement.kind === 'atCap'">
            <dt>{{ t("importChat.quote.capLabel") }}</dt>
            <dd class="ci__num">{{ t("importChat.quote.capValue", { maxCredits: fmtNum(settlement.maxCredits) }, settlement.maxCredits) }}</dd>
            <dt>{{ t("importChat.done.actualLabel") }}</dt>
            <dd class="ci__num" :class="{ 'ci__num--strong': settlement.kind === 'atCap' }">{{ t("importChat.done.actualValue", { credits: fmtNum(settlement.actual) }, settlement.actual) }}</dd>
            <template v-if="settlement.kind === 'refund'">
              <dt class="ci__kv-sep">{{ t("importChat.done.refundLabel") }}</dt>
              <dd class="ci__num ci__num--success ci__num--bold ci__kv-sep">{{ t("importChat.done.refundValue", { refunded: fmtNum(settlement.refunded) }, settlement.refunded) }}</dd>
            </template>
            <template v-else>
              <dt class="ci__kv-sep">{{ t("importChat.done.capSettleLabel") }}</dt>
              <dd class="ci__num ci__num--success ci__num--wrap ci__kv-sep">{{ t("importChat.done.capSettleValue") }}</dd>
            </template>
          </template>
          <template v-else-if="settlement.kind === 'waived'">
            <dt>{{ t("importChat.rebuild.waivedLabel") }}</dt>
            <dd class="ci__num ci__num--success">{{ t("importChat.rebuild.waivedValue") }}</dd>
          </template>
          <template v-else>
            <dt>{{ t("importChat.done.actualLabel") }}</dt>
            <dd class="ci__num">{{ t("importChat.done.actualValue", { credits: fmtNum(settlement.actual) }, settlement.actual) }}</dd>
          </template>
        </dl>
        <p v-if="job.rawDeleted" class="subtle">{{ t("importChat.rebuild.rawDeletedNote") }}</p>

        <div class="ci__actions ci__actions--primary">
          <button type="button" class="btn btn--primary btn--lg" :disabled="openingChat" @click="openImportedChat">{{ t("importChat.done.openChat") }}</button>
          <RouterLink class="btn" :to="cardBackHref">{{ t("importChat.backToCard") }}</RouterLink>
        </div>
      </section>

      <!-- Stage H1: Memory rebuild failed -->
      <section v-else-if="job.status === 'memory_failed'" class="panel ci__panel">
        <div class="ci__row-head">
          <h2 class="ci__section-title">{{ memoryFailedTitle }}</h2>
          <span class="chip ci__chip--danger">{{ t("importChat.chip.failed") }}</span>
        </div>

        <div class="notice ci__note" :class="{ 'notice--error': !IMPORTS_CLOSED }" :role="IMPORTS_CLOSED ? 'status' : 'alert'">{{ memoryFailedBody }}</div>
        <p v-if="canResume && !resumeShort && job.memoryRemainingCap && job.memoryWaived !== true" class="muted ci__note">{{ t("importChat.failed.holdNote", { remainingCap: fmtNum(job.memoryRemainingCap) }) }}</p>

        <div class="ci__actions ci__actions--primary">
          <button
            v-if="canResume"
            type="button"
            class="btn btn--primary btn--lg"
            :disabled="retrying"
            @click="onRetryJob"
          >
            <AccountIcon v-if="retrying" name="refresh" class="ci__spin" />
            <span>{{ t(retrying ? "importChat.failed.resuming" : "importChat.failed.resume") }}</span>
          </button>
          <a
            v-if="canResume && resumeShort"
            class="btn btn--lg"
            :href="walletHref"
            target="_blank"
            rel="noopener"
          >
            {{ t("importChat.quote.topUp") }}
          </a>
          <button v-if="canManageStopped" type="button" class="btn" :disabled="openingChat" @click="openImportedChat">{{ t("importChat.rebuild.readHistory") }}</button>
          <RouterLink v-if="!canResume && !canManageStopped" class="btn btn--primary btn--lg" :to="recentChatsHref">{{ t("importChat.rebuild.goRecentChats") }}</RouterLink>
        </div>

        <div v-if="canManageStopped" class="ci__escape">
          <button type="button" class="btn btn--sm btn--ghost btn--danger" :disabled="deletingConv" @click="onDeleteImportedConversation">
            {{ t("importChat.deleteEscape.button") }}
          </button>
        </div>
      </section>

      <!-- Stage H2: Parse / commit failed -->
      <section v-else-if="job.status === 'failed'" class="panel ci__panel">
        <div v-if="IMPORTS_CLOSED" class="notice" role="status">{{ t("importChat.closed.notice") }}</div>
        <div v-else class="notice notice--error" role="alert">{{ failedJobMessage }}</div>
        <div class="ci__actions ci__actions--primary">
          <template v-if="IMPORTS_CLOSED">
            <RouterLink class="btn" :to="cardBackHref">{{ t("importChat.backToCard") }}</RouterLink>
          </template>
          <template v-else-if="job.errorCode === 'conversation_limit_reached'">
            <RouterLink class="btn btn--primary btn--lg" :to="lp(`/play/${encodeURIComponent(playTargetId)}`)">{{ t("importChat.error.manageSaves") }}</RouterLink>
            <button v-if="isRetryableFailedJob(job)" type="button" class="btn" :disabled="retrying" @click="onRetryJob">{{ t("importChat.error.retryWrite") }}</button>
          </template>
          <template v-else-if="isRetryableFailedJob(job)">
            <button type="button" class="btn btn--primary btn--lg" :disabled="retrying" @click="onRetryJob">{{ t("importChat.activeJobs.retry") }}</button>
          </template>
          <template v-else-if="job.errorCode === 'role_unavailable'">
            <RouterLink class="btn btn--primary btn--lg" :to="recentChatsHref">{{ t("importChat.rebuild.goRecentChats") }}</RouterLink>
          </template>
          <template v-else>
            <button type="button" class="btn btn--primary btn--lg" @click="resetToFilePicker">{{ t("importChat.error.reselectFile") }}</button>
            <RouterLink class="btn" :to="cardBackHref">{{ t("importChat.backToCard") }}</RouterLink>
          </template>
          <!-- 每一種失敗都要能取消，不然會一直留在「未完成的匯入」 -->
          <button type="button" class="btn btn--ghost btn--danger" :disabled="cancelling" @click="cancelCurrentJob">{{ t("importChat.cancel.button") }}</button>
        </div>
      </section>

      <!-- Stage H3: Cancelled or expired -->
      <section v-else class="panel ci__panel">
        <div v-if="IMPORTS_CLOSED" class="notice" role="status">{{ t("importChat.closed.notice") }}</div>
        <div v-if="!IMPORTS_CLOSED || job.status === 'cancelled'" class="notice" role="status">
          {{ job.status === "cancelled" ? t("importChat.status.cancelled") : t("importChat.status.expired") }}
        </div>
        <div class="ci__actions ci__actions--primary">
          <button v-if="!IMPORTS_CLOSED" type="button" class="btn btn--primary btn--lg" @click="resetToFilePicker">{{ t("importChat.error.reselectFile") }}</button>
          <RouterLink class="btn" :to="cardBackHref">{{ t("importChat.backToCard") }}</RouterLink>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.ci { display: grid; gap: var(--s-4); padding-block: var(--s-5) var(--s-7); }
.ci:lang(ko) { word-break: keep-all; }
.ci:lang(ja) { word-break: auto-phrase; }
.ci__crumb { font-size: 13px; }
.ci__head h1 { font-size: 22px; margin-bottom: var(--s-2); }
.ci__head p { font-size: 14px; }
.ci__ghost-card { height: 76px; border-radius: var(--r-lg); }
.ci__ghost-main { height: 240px; border-radius: var(--r-lg); }

.ci__target { display: flex; align-items: center; gap: var(--s-3); padding: var(--s-3) var(--s-4); min-width: 0; }
.ci__thumb { width: 39px; height: 52px; border-radius: var(--r-sm); object-fit: cover; flex: none; display: grid; place-items: center; }
.ci__target-body { flex: 1; min-width: 0; display: grid; gap: 2px; }
.ci__target-name { font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.ci__panel { display: grid; gap: var(--s-4); padding: var(--s-5); min-width: 0; }
.ci__section-title { font-size: 16px; font-weight: 600; margin: 0; }
.ci__sub-title { font-size: 14px; font-weight: 600; margin: 0; }
.ci__row-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); flex-wrap: wrap; }
.ci__file-meta { display: flex; align-items: center; gap: var(--s-2); min-width: 0; }
.ci__filename { overflow-wrap: anywhere; word-break: break-word; }
.ci__num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.ci__num--accent { color: var(--accent-text); font-weight: 600; }
.ci__num--strong { color: var(--text); font-weight: 600; }
.ci__num--danger { color: var(--danger); font-weight: 600; }
.ci__num--success { color: var(--success); font-weight: 600; }
.ci__num--bold { font-weight: 700; }
.ci__num--wrap { white-space: normal; overflow-wrap: anywhere; text-wrap: balance; }

.ci__job-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-2); }
.ci__job-row { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); padding: var(--s-3); border-radius: var(--r-sm); background: var(--surface-2); min-width: 0; }
.ci__job-info { overflow-wrap: anywhere; display: grid; gap: 2px; min-width: 0; }

.ci__drop { display: grid; justify-items: center; text-align: center; gap: var(--s-3); padding: var(--s-6) var(--s-4); border: 1.5px dashed var(--border-strong); border-radius: var(--r-md); transition: border-color var(--dur) var(--ease), background-color var(--dur) var(--ease); }
.ci__drop--over { border-color: var(--accent); background: var(--accent-soft); }
.ci__drop-title { font-size: 15px; font-weight: 600; margin: 0; }
.ci__drop-title--mobile { display: none; }
.ci__pick-btn { min-width: 180px; }
.ci__local-err { margin-top: var(--s-2); }

.ci__stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--s-2); margin: 0; }
.ci__stat { padding: var(--s-3); border-radius: var(--r-sm); background: var(--surface-2); display: grid; gap: var(--s-1); }
.ci__stat dt { font-size: 12px; color: var(--text-3); }
.ci__stat dd { margin: 0; font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }

.ci__roster { display: grid; gap: var(--s-2); }
.ci__chips { display: flex; flex-wrap: wrap; gap: var(--s-2); }
.ci__chips--full { margin-top: var(--s-2); }
.ci__chip-role { font-size: 12px; color: var(--text-3); margin-right: 4px; }
.ci__spin { animation: ci-spin var(--dur-slow) linear infinite; }
@keyframes ci-spin { to { transform: rotate(360deg); } }
.ci__chip--user { background: var(--accent-tint); color: var(--accent-text); }
.ci__chip--user .ci__chip-role { color: var(--accent-text); }
.ci__chip--accent { background: var(--accent-tint); color: var(--accent-text); font-variant-numeric: tabular-nums; }
.ci__chip--success { background: var(--success-soft); color: var(--success); }
.ci__chip--danger { background: color-mix(in srgb, var(--danger) 14%, transparent); color: var(--danger); }

.ci__details { border-top: 1px solid var(--line); padding-top: var(--s-3); }
.ci__details summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--text-2); list-style-position: inside; }
.ci__adv-summary { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); }

.ci__quote { display: grid; gap: var(--s-3); }
/* Labels stay on one line; a long value wraps in its own column. */
.ci__kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--s-2) var(--s-3); margin: var(--s-2) 0 0; font-size: 14px; }
.ci__kv dt { color: var(--text-2); }
.ci__kv dd { margin: 0; text-align: right; }
.ci__kv--box { padding: var(--s-3) var(--s-4); border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--surface); margin: 0; }
.ci__kv-sep { border-top: 1px solid var(--line); padding-top: var(--s-2); }
/* The rule runs across the column gap as one line. */
dt.ci__kv-sep { margin-right: calc(-1 * var(--s-3)); padding-right: var(--s-3); }

.ci__shortfall { display: grid; gap: var(--s-2); }
.ci__shortfall p { margin: 0; }
.ci__inline-actions { display: flex; flex-wrap: wrap; gap: var(--s-2); margin-top: var(--s-1); }

p.ci__note { text-wrap: balance; }
.ci__note:lang(ko) { word-break: keep-all; }
.ci__note:lang(ja) { word-break: auto-phrase; }

.ci__radios { border: 0; padding: var(--s-2) 0 0; margin: 0; display: grid; gap: var(--s-2); }
.ci__radio { display: flex; align-items: center; gap: var(--s-2); font-size: 14px; cursor: pointer; }

.ci__actions { display: flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; }
.ci__actions--primary { justify-content: space-between; }
.ci__escape { border-top: 1px solid var(--line); padding-top: var(--s-3); }
.ci__toast, .ci__alert { margin: 0; }

.meter--indet > i {
  width: 40%;
  transform: translateX(-100%);
  animation: ci-indet 1.4s var(--ease) infinite;
}
@keyframes ci-indet {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(350%); }
}
@media (prefers-reduced-motion: reduce) {
  .meter--indet > i { animation: none; width: 100%; transform: none; opacity: 0.6; }
  .ci__spin { animation: none; }
}

@media (max-width: 760px) {
  .ci__drop-title--desktop { display: none; }
  .ci__drop-title--mobile { display: block; }
  .ci__pick-btn { width: 100%; }
}
@media (max-width: 480px) {
  .ci__panel { padding: var(--s-4); }
  .ci__stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ci__actions, .ci__actions--primary { flex-direction: column; align-items: stretch; }
  .ci__actions > .btn, .ci__actions > a.btn { width: 100%; min-height: var(--h-lg); justify-content: center; }
}
</style>
