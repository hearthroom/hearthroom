<script setup lang="ts">
/**
 * 擴充編輯器（docs studio/tasks/2026-11-15-workshop-v2-dlc-and-lorebook/ui.md §3.4）。骨架照卡片編輯頁：
 * 分區導覽（桌機在左、手機在頂端一排）、表單、底部黏著的工具列「試玩｜儲存」。
 * 作者 DLC 五個分區（基本資料、世界書、正規表示式、開局、發布）；玩家擴充只有三個（基本資料、世界書、發布）：
 * 正則與開局不顯示也不停用，存檔時也不送這兩個欄位（伺服器拒收玩家的正則與開場）。哪一層由伺服器判定（draft.kind）。
 *
 * 跟卡片編輯頁不同的地方與理由：
 * - 一次只顯示一個分區，分區記在網址 ?section=：連結要能直達「發布」，
 *   而「發布分區時儲存降為次要」也要有一個明確的「現在在哪一區」。
 * - 整份草稿一次存（Provider 一支 draft/save），帶 expectedRevision 與 idempotencyKey：
 *   別處改過就回 draft_stale，這時保留畫面上的修改、停掉儲存，只在作者按「重新載入」時才換成伺服器那份，
 *   不覆蓋別處的修改。逾時後重送同一份內容沿用同一把 key，存進去了的那次不會被誤判成 draft_stale。
 * - 不提供原卡內容的檢視：原卡設定是原作者的資產（ui.md §3.6）。
 *
 * 寫卡頁的元件原樣沿用（世界書、正規表示式、開局、橫式背景圖），不 fork。
 */
import { vBottomBar } from "@/lib/bottom-bar";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { ApiError, uploadImage } from "@/lib/api";
import {
  constantChars, workshopResidentLimit, discardWorkshopChanges, fetchDraft, fetchMyWorkshops, publishChecklist,
  publishState, publishWorkshop, saveDraft, setPlayerShareConsent, unpublishWorkshop,
  type DraftWrite, type MineItem, type MineStatus, type OwnerState, type WorkshopDraft,
} from "@/lib/workshop";
import { emptyRuleSet, ruleSetFromImport, ruleSetToExport, type OpeningMode } from "@/lib/regex-rules";
import { fallbackLimits, type WorldbookEntryDraft } from "@/lib/role-draft";
import { worldbookToExport } from "@/lib/tavern";
import { downloadBlob, safeFileName } from "@/lib/save-file";
import { askRating, rate, usable } from "@/lib/rating";
import { isRating, RATINGS, type RatingAnswers } from "../../../../../shared/content-rating";
import { confirmDialog } from "@/lib/confirm";
import { useWorkshopDelete } from "@/lib/workshop-delete";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import FieldText from "@/components/editor/FieldText.vue";
import ImageField from "@/components/editor/ImageField.vue";
import WorldbookEditor from "@/components/editor/WorldbookEditor.vue";
import WorkshopPacksEditor from "./WorkshopPacksEditor.vue";
import RegexRulesEditor from "@/components/editor/RegexRulesEditor.vue";
import OpeningEditor from "@/components/editor/OpeningEditor.vue";
import ReadmeView from "@/components/ReadmeView.vue";
import RatingMark from "@/components/RatingMark.vue";
import WorkshopIcon from "../WorkshopIcon.vue";
import PublishPane from "./PublishPane.vue";
import TrialPanel, { type TrialOption } from "./TrialPanel.vue";
import { workshopOpeningPageMaxBytes } from "@/lib/opening-page";
import { DEFAULT_PROVIDER } from '@/lib/provider';


const props = defineProps<{ workshopId: string }>();
const route = useRoute();
const router = useRouter();
const session = useSession();
const { lp, locale } = useLocalePath();
const { t } = useI18n();

/** 擴充名稱上限（ui.md §7：格子上兩行放得下） */
const NAME_MAX = 16;

const ALL_SECTIONS = ["basic", "world", "regex", "opening", "publish"] as const;
type Section = (typeof ALL_SECTIONS)[number];
const LORE_SECTIONS: readonly Section[] = ["basic", "world", "publish"];
const SECTION_LABEL: Record<Section, string> = {
  basic: "workshop.editor.section.basic",
  world: "editor.section.worldbook",
  regex: "workshop.editor.section.regex",
  opening: "editor.section.opening",
  publish: "editor.section.publish",
};
const section = computed<Section>(() => {
  const q = route.query.section;
  return typeof q === "string" && (SECTIONS.value as readonly string[]).includes(q) ? (q as Section) : "basic";
});
const formTop = ref<HTMLElement | null>(null);
async function go(next: Section) {
  if (next === section.value) return;
  await router.replace({ query: { ...route.query, section: next } });
  // 換區後回到表單頂：上一區捲到很深時，新的一區不該從半路開始
  formTop.value?.scrollIntoView?.({ block: "start" });
}

// ── 草稿 ──────────────────────────────────────────────────────────

const loading = ref(true);
const loadError = ref("");
const draft = ref<WorkshopDraft | null>(null);
const revision = ref(0);
/** 上次存進去（或載入）的可寫欄位；「有沒有改過」對照它 */
const baseline = ref("");
/** 開局呈現在載入時的樣子：OpeningEditor 拿它判斷「切換了」並提示另一邊會被移除 */
const savedOpening = ref<OpeningMode>("greeting");
const status = ref<MineStatus>("draft");
const ownerState = ref<OwnerState>("visible");
const workshopClosed = ref(false);
/** 本站卡號（card_numbers.num），來自 /v1/me/workshops；Provider 草稿的 card.num 是 role.public_no，不可用於站內連結 */
const communityCardNum = ref(0);
/** 作者 DLC 或玩家擴充；載入前當玩家擴充（較少的分區），不先畫出正則與開局 */
const isDlc = computed(() => draft.value?.kind === "dlc");
const SECTIONS = computed<readonly Section[]>(() => (isDlc.value ? ALL_SECTIONS : LORE_SECTIONS));

const saving = ref(false);
const busy = ref(false);
/** 別處改過：停掉儲存，等作者自己按重新載入 */
const stale = ref(false);
const deleted = ref(false);
const error = ref("");
const regexOpen = ref(false);
const trialOpen = ref(false);
const readmeTab = ref<"write" | "preview">("write");

function writable(d: WorkshopDraft): DraftWrite {
  const base: DraftWrite = {
    name: d.name, summary: d.summary, readme: d.readme, coverUrl: d.coverUrl, rating: d.rating, ratingAnswers: d.ratingAnswers,
    worldbook: d.worldbook, updateNote: d.updateNote,
  };
  return d.kind === "dlc" ? { ...base, rules: d.rules, opening: d.opening, lorePacks: d.lorePacks ?? [], scriptCanSwitchPacks: d.scriptCanSwitchPacks ?? false, defaultAttach: d.defaultAttach ?? false } : base;
}
const dirty = computed(() => Boolean(draft.value) && JSON.stringify(writable(draft.value!)) !== baseline.value);

function apply(d: WorkshopDraft) {
  // 伺服器沒給的欄位補成空的：元件都假設陣列與字串存在
  const next: WorkshopDraft = {
    ...d,
    name: d.name ?? "", summary: d.summary ?? "", readme: d.readme ?? "", coverUrl: d.coverUrl ?? "", updateNote: d.updateNote ?? "",
    worldbook: (d.worldbook ?? []).map(entry => ({
      ...entry,
      keywords: entry.keywords ?? [],
      secondaryKeywords: entry.secondaryKeywords ?? [],
    })),
    lorePacks: (d.lorePacks ?? []).map(pack => ({ ...pack, defaultEnabled: pack.defaultEnabled !== false })),
    scriptCanSwitchPacks: d.scriptCanSwitchPacks ?? false,
    defaultAttach: d.defaultAttach ?? false,
    rules: d.rules ?? emptyRuleSet(),
    opening: {
      mode: d.opening?.mode ?? "greeting", welcome: d.opening?.welcome ?? "", alternates: d.opening?.alternates ?? [],
      prologue: d.opening?.prologue ?? [], openingPage: d.opening?.openingPage ?? "",
    },
  };
  draft.value = JSON.parse(JSON.stringify(next)) as WorkshopDraft;
  revision.value = d.revision;
  baseline.value = JSON.stringify(writable(draft.value));
  savedOpening.value = draft.value.opening.mode;
  pendingSave = null;
  stale.value = false;
}

function applyItem(item: MineItem | undefined) {
  if (!item) return;
  status.value = item.status;
  ownerState.value = item.ownerState ?? "visible";
  workshopClosed.value = !!item.workshopClosed;
  if (item.card.num > 0) communityCardNum.value = item.card.num;
  if (draft.value && !draft.value.card.name && item.card.name) draft.value.card.name = item.card.name;
}
/** 狀態只住在「我的擴充」：存檔會讓已發布變成「有修改」，存完都要重讀 */
async function refreshItem(token: string) {
  try {
    const mine = await fetchMyWorkshops(token);
    applyItem(mine.items.find((i) => i.id === props.workshopId));
  } catch { /* 讀不到就維持畫面上的狀態，不擋編輯 */ }
}

async function token(): Promise<string> {
  const value = await session.accessToken();
  if (!value) throw new Error(t("auth.expired"));
  return value;
}
const message = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : t(fallback));

async function load() {
  loading.value = true;
  loadError.value = "";
  error.value = "";
  communityCardNum.value = 0;
  try {
    const tk = await token();
    const [d, mine] = await Promise.all([fetchDraft(props.workshopId, tk), fetchMyWorkshops(tk).catch(() => null)]);
    apply(d);
    // 剛建立的擴充可能還不在清單裡：當草稿看，不擋編輯
    if (!mine?.items.some((i) => i.id === props.workshopId)) status.value = d.published ? (d.changedSincePublish ? "live_changed" : "live") : "draft";
    applyItem(mine?.items.find((i) => i.id === props.workshopId));
  } catch (err) {
    loadError.value = message(err, "state.loadFailed");
  } finally {
    loading.value = false;
  }
}
onMounted(load);

let pendingSave: { payload: string; key: string } | null = null;
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

/** 存整份草稿。成功（就算 errors 非空，例如常駐超過上限，也是存進去了）回 true。 */
async function save(): Promise<boolean> {
  const d = draft.value;
  if (!d || saving.value || stale.value) return false;
  if (!dirty.value) return true;
  const payload = JSON.stringify(writable(d));
  const key = pendingSave?.payload === payload ? pendingSave.key : newKey();
  pendingSave = { payload, key };
  const wasLive = status.value === "live";
  saving.value = true;
  error.value = "";
  try {
    const tk = await token();
    const res = await saveDraft(props.workshopId, revision.value, key, JSON.parse(payload) as DraftWrite, tk);
    revision.value = res.revision;
    // 超過常駐上限也照存（errors 帶 constant_char_limit），畫面上的字數條已經標紅，送審時再擋
    // 基準是送出去的那份，不是現在的畫面：存檔途中又打的字仍算未存
    baseline.value = payload;
    pendingSave = null;
    flash(t("workshop.editor.toast.saved"));
    await refreshItem(tk);
    // 草稿存在 Provider、狀態清單在本站：清單還沒跟上時，已發布又存了修改就是「有未發布的修改」，
    // 不然存完 dirty 歸零，「發布更新」會消失，存下的修改發布不出去
    if (isDlc.value && wasLive && status.value === "live") status.value = "live_changed";
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.code === "draft_stale") stale.value = true;
    else error.value = message(err, "state.saveFailed");
    return false;
  } finally {
    saving.value = false;
  }
}

const shareChecks = computed(() => ({
  name: !!draft.value?.name.trim(),
  summary: !!draft.value?.summary.trim(),
  entries: !!draft.value?.worldbook.some((entry) => entry.isEnabled && entry.content.trim()),
}));
const shareReady = computed(() => Object.values(shareChecks.value).every(Boolean));
const shareQualified = computed(() => shareReady.value && !!draft.value?.rating);
const shareStatus = computed(() => {
  switch (draft.value?.playerShare?.state) {
    case "displayed": return "showing";
    case "pending": return "waitingAuthor";
    case "unlisted": return "notShownByAuthor";
    default: return "private";
  }
});
const shareDescription = computed(() => {
  const share = draft.value?.playerShare;
  if (share?.state === "displayed") return "showing";
  if (share?.state === "pending") return "waitingAuthor";
  if (share?.state === "unlisted") return "notShownByAuthor";
  return share?.everAllowed ? "withdrawn" : "private";
});

async function changeShare() {
  const current = draft.value;
  const share = current?.playerShare;
  if (!current || !share || busy.value || saving.value || stale.value) return;
  const enabled = !share.allowed;
  if (enabled && (!shareQualified.value || workshopClosed.value)) return;
  busy.value = true;
  error.value = "";
  try {
    if (enabled && !share.everAllowed && !(await confirmDialog({
      title: t("workshop.share.confirm.title"), message: t("workshop.share.confirm.body"),
      confirmText: t("workshop.share.confirm.confirm"), cancelText: t("dialog.cancel"), focusCancel: true,
    }))) return;
    if (enabled && dirty.value && !(await save())) return;
    current.playerShare = await setPlayerShareConsent(current.workshopId, revision.value, share.generation, enabled, await token());
  } catch (err) {
    if (err instanceof ApiError && err.code === "draft_stale") stale.value = true;
    else error.value = t("workshop.managePage.error.actionFailed");
  } finally {
    busy.value = false;
  }
}

let playerSaveTimer: ReturnType<typeof setTimeout> | undefined;
function queuePlayerSave() {
  clearTimeout(playerSaveTimer);
  playerSaveTimer = setTimeout(() => {
    if (!dirty.value || stale.value) return;
    if (saving.value || busy.value) queuePlayerSave();
    else void save();
  }, 550);
}
watch(() => draft.value && !isDlc.value && JSON.stringify(writable(draft.value)), (next) => {
  if (next) queuePlayerSave();
});

/** 重新載入伺服器那份（只在別處改過之後、作者自己按的時候） */
function reload() { void load(); }

// ── 發布 ──────────────────────────────────────────────────────────

const effectiveStatus = computed<MineStatus>(() =>
  // 已發布而畫面上有未存的修改：當成「有未發布的修改」，主按鈕直接是「發布更新」（送出前會先存）
  status.value === "live" && dirty.value ? "live_changed" : status.value);
const pubState = computed(() => publishState(effectiveStatus.value));
/** 名稱上限只有這一頁知道（共用的檢查清單不看長度）：超過就讓「名稱與簡介」不打勾、發布不出去 */
const checklist = computed(() => {
  const d = draft.value;
  if (!d) return [];
  const nameOk = Array.from(d.name.trim()).length <= NAME_MAX;
  return publishChecklist(d).map((c) => (c.key === "basics" ? { ...c, ok: c.ok && nameOk } : c));
});
const residentUsed = computed(() => (draft.value ? constantChars(draft.value.worldbook) : 0));
// 跟伺服器同口徑（啟用＋常駐條目的字元數），存檔回的 constant_char_limit 不另外記：改少之後要立刻轉綠
const residentMax = computed(() => workshopResidentLimit(draft.value?.kind ?? "lorebook"));
const residentOver = computed(() => residentUsed.value > residentMax.value);
const ratedAboveCard = computed(() => {
  const base = draft.value?.card.rating;
  const rating = draft.value?.rating;
  return isRating(base) && isRating(rating) && RATINGS.indexOf(rating) > RATINGS.indexOf(base);
});
const defaultPackSummary = computed(() => {
  const packs = draft.value?.lorePacks ?? [];
  return { enabled: packs.filter(pack => pack.defaultEnabled !== false).length, total: packs.length };
});
const defaultResidentChars = computed(() => {
  const off = new Set((draft.value?.lorePacks ?? []).filter(pack => pack.defaultEnabled === false).map(pack => pack.id));
  return constantChars((draft.value?.worldbook ?? []).filter(entry => !entry.packId || !off.has(entry.packId)));
});


function publishError(err: unknown): string {
  const code = err instanceof ApiError ? err.code : "";
  switch (code) {
    case "default_attach_limit": {
      const detail = err instanceof ApiError ? err.limitDetail : undefined;
      if (!detail) return t("workshop.defaultAttach.limit");
      const entries = detail.unit === "entries";
      const excess = detail.actual - detail.max;
      return t(entries ? "workshop.defaultAttach.limitEntries" : "workshop.defaultAttach.limitBytes", {
        amount: numberFmt.value.format(entries ? excess : Math.ceil(excess / 1024)),
        max: numberFmt.value.format(entries ? detail.max : Math.round(detail.max / 1024)),
      });
    }
    case "rating_required": return t("workshop.editor.error.rating");
    case "content_required": return t(isDlc.value ? "workshop.editor.error.content" : "workshop.editor.error.contentLore");
    case "constant_char_limit": return t("workshop.editor.resident.over", { max: numberFmt.value.format(residentMax.value) });
    case "workshop_closed": workshopClosed.value = true; return t("workshop.editor.error.workshopClosed");
  }
  return message(err, "state.actionFailed");
}
/** 同一個意圖（同一份草稿版本、同一個動作）重試沿用同一個 operationId；換了版本或動作就換新的 */
let pendingOp: { action: string; revision: number; id: string } | null = null;
function operationId(action: string): string {
  if (!pendingOp || pendingOp.action !== action || pendingOp.revision !== revision.value) pendingOp = { action, revision: revision.value, id: newKey() };
  return pendingOp.id;
}
async function act(action: "publish" | "unpublish" | "discard", run: (tk: string, body: { expectedRevision: number; operationId: string }) => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const tk = await token();
    await run(tk, { expectedRevision: revision.value, operationId: operationId(action) });
    pendingOp = null;
    await refreshItem(tk);
  } catch (err) {
    if (err instanceof ApiError && (err.code === "draft_stale" || err.code === "publish_stale")) stale.value = true;
    else error.value = publishError(err);
  } finally {
    busy.value = false;
  }
}

async function publish() {
  const d = draft.value;
  if (!d || busy.value) return;
  if (dirty.value && !(await save())) return;
  // 畫面上的按鈕已經依檢查清單鎖住；這裡再擋一次，鍵盤或連點也送不出不完整的版本
  if (checklist.value.some((c) => !c.ok)) return;
  const update = Boolean(d.published);
  const publishedDefaultAttach = d.defaultAttach;
  await act("publish", async (tk, body) => {
    const res = await publishWorkshop(props.workshopId, body, tk);
    status.value = "live";
    if (draft.value) {
      draft.value.published = { version: res.version, defaultAttach: publishedDefaultAttach };
      draft.value.updateNote = "";
      baseline.value = JSON.stringify(writable(draft.value));
    }
    flash(t(update ? "workshop.publish.toast.updated" : "workshop.publish.toast.published"));
  });
}

async function unpublish() {
  const d = draft.value;
  if (!d || busy.value) return;
  const ok = await confirmDialog({
    title: t("workshop.unpublish.title", { name: d.name.trim() || untitled.value }), message: t("workshop.unpublish.body"),
    confirmText: t("workshop.unpublish.confirm"), cancelText: t("dialog.cancel"), focusCancel: true, phraseWrap: true,
  });
  if (!ok) return;
  await act("unpublish", async (tk, body) => {
    const res = await unpublishWorkshop(props.workshopId, body, tk);
    status.value = "draft";
    if (typeof res.draftRevision === "number") revision.value = res.draftRevision;
    flash(t("workshop.publish.toast.unpublished"));
  });
}

async function discard() {
  if (!draft.value || busy.value) return;
  const ok = await confirmDialog({
    title: t("workshop.discard.title"), message: t("workshop.discard.body"),
    confirmText: t("workshop.discard.confirm"), cancelText: t("dialog.cancel"), danger: true, phraseWrap: true,
  });
  if (!ok) return;
  await act("discard", async (tk, body) => {
    apply(await discardWorkshopChanges(props.workshopId, body, tk));
    status.value = "live";
    flash(t("workshop.publish.toast.discarded"));
  });
}

const untitled = computed(() => t(isDlc.value ? "workshop.mine.row.untitledDlc" : "workshop.mine.row.untitled"));
const { remove: requestDelete, checking } = useWorkshopDelete(token);
async function remove(event: MouseEvent) {
  const trigger = event.currentTarget as HTMLElement | null;
  if (!draft.value || busy.value || saving.value) return;
  busy.value = true;
  try {
    if (!await requestDelete(props.workshopId, false, dirty.value)) return;
    deleted.value = true;
    clearTimeout(playerSaveTimer);
    await router.push(lp("/mine?tab=workshops"));
  } catch {
    flash(t("workshop.delete.err.precheck"));
  } finally {
    busy.value = false;
    await nextTick();
    if (trigger?.isConnected) trigger.focus();
  }
}

// ── 基本資料 ──────────────────────────────────────────────────────

async function onPickImage(file: File, ok: (url: string) => void, fail: (message: string) => void) {
  try {
    // 不帶原卡的 roleId：擴充作者通常不是原卡作者，圖放在他自己的資源庫
    ok(await uploadImage(file, await token()));
  } catch (err) {
    fail(message(err, "state.uploadFailed"));
  }
}
function onAdoptImage(_imageId: string, ok: (url: string) => void, fail: (message: string) => void, url?: string) {
  if (url) ok(url);
  else fail(t("state.uploadFailed"));
}

const ratingShown = computed(() => {
  const d = draft.value;
  if (!d) return null;
  const answers = usable(d.ratingAnswers as RatingAnswers | null);
  const result = answers ? rate(answers) : null;
  if (result) return { rating: result.rating, descriptors: result.descriptors };
  return isRating(d.rating) ? { rating: d.rating, descriptors: [] } : null;
});
/** 分級沿用卡片的分級問卷：答案跟著草稿存，送審時伺服器用同一份重算 */
async function editRating() {
  const d = draft.value;
  if (!d) return;
  const answers = await askRating(usable(d.ratingAnswers as RatingAnswers | null));
  if (!answers || draft.value !== d) return;
  d.ratingAnswers = answers as unknown as Record<string, unknown>;
  d.rating = rate(answers)?.rating ?? null;
}

// ── 世界書 ────────────────────────────────────────────────────────

const numberFmt = computed(() => new Intl.NumberFormat(String(locale.value)));
function removeLorePack(packId: string) {
  if (draft.value) draft.value.worldbook = draft.value.worldbook.map(entry => entry.packId === packId ? { ...entry, packId: undefined } : entry);
}
function updateBook(entries: WorldbookEntryDraft[]) {
  const current = draft.value;
  if (!current) return;
  current.worldbook = current.kind === "dlc"
    ? entries.map(entry => entry.id || entry.entryId ? entry : { ...entry, id: crypto.randomUUID() })
    : entries;
}
function onBookImported(payload: { entries: WorldbookEntryDraft[] }) {
  updateBook(payload.entries);
}
const fileName = () => safeFileName(draft.value?.name ?? "", "extension");
function exportBook() {
  const d = draft.value;
  if (!d) return;
  downloadBlob(new Blob([JSON.stringify(worldbookToExport(d.name || fileName(), d.worldbook), null, 2)], { type: "application/json" }), `${fileName()}-worldbook.json`);
}

// ── 正規表示式 ────────────────────────────────────────────────────

const regexFile = ref<HTMLInputElement | null>(null);
function onRegexFile(event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = "";
  if (!file || !draft.value) return;
  void (async () => {
    try {
      const imported = ruleSetFromImport(JSON.parse(await file.text()));
      if (!imported) throw new Error("regex_invalid");
      const skipped = imported.skippedPromptOnly ? t("import.drop.promptOnlyRules", { n: imported.skippedPromptOnly }) : "";
      if (!imported.set.rules.length && skipped) { error.value = skipped; return; }
      // 擴充的開局住在 opening 裡，不跟規則檔走；規則檔帶的首屏與開局設定一律不採用
      draft.value!.rules = { ...imported.set, openingMode: draft.value!.rules.openingMode, openingPage: draft.value!.rules.openingPage };
      if (skipped) error.value = `${t("regex.imported", { n: imported.set.rules.length })} ${skipped}`;
      else flash(t("regex.imported", { n: imported.set.rules.length }));
    } catch {
      error.value = t("regex.importFailed");
    }
  })();
}
function exportRegex() {
  const d = draft.value;
  if (!d) return;
  downloadBlob(new Blob([JSON.stringify(ruleSetToExport(d.rules, d.opening.welcome), null, 2)], { type: "application/json" }), `${fileName()}-regex.json`);
}

// ── 開局 ──────────────────────────────────────────────────────────

const welcomeMax = computed(() => fallbackLimits(String(locale.value)).roleWelcome);
const openingCount = computed(() => {
  const o = draft.value?.opening;
  if (!o) return 0;
  return o.mode === "page" ? (o.openingPage.trim() ? 1 : 0) : (o.welcome.trim() ? 1 : 0) + o.alternates.filter((a) => a.trim()).length;
});

// ── 試玩 ──────────────────────────────────────────────────────────

/** 開場還沒有 id（stage 的開場 id 由伺服器發），試玩用位置代號：主開場 welcome、備選 alt-<第幾個，從 1 起> */
const excerpt = (text: string) => {
  const line = text.replace(/<[^>]*>/g, " ").split("\n").map((s) => s.trim()).find(Boolean) ?? "";
  return Array.from(line).length > 20 ? `${Array.from(line).slice(0, 20).join("")}…` : line;
};
const trialOptions = computed<TrialOption[]>(() => {
  const d = draft.value;
  const list: TrialOption[] = [{ key: "base", label: t("workshop.test.baseOpening") }];
  if (!d || d.kind !== "dlc") return list;
  const o = d.opening;
  if (o.mode === "page") {
    if (o.openingPage.trim()) list.push({ key: "welcome", label: t("workshop.test.thisOpening", { name: d.name.trim() || untitled.value }) });
  } else {
    if (o.welcome.trim()) list.push({ key: "welcome", label: t("workshop.test.thisOpening", { name: excerpt(o.welcome) }) });
    o.alternates.forEach((a, i) => { if (a.trim()) list.push({ key: `alt-${i + 1}`, label: t("workshop.test.thisOpening", { name: excerpt(a) }) }); });
  }
  return list;
});
function trialHref(key: string) {
  const d = draft.value;
  const ownerTrial = d?.kind === "dlc" && d.card.ownerIsMe;
  // Provider 的 draft.card.num 是角色流水號（public_no），不是本站卡號（card_numbers.num）；
  // 玩家擴充優先用 /v1/me/workshops 解析出的本站卡號，尚未取得時回落原卡 source roleId，由 /play 解析並轉為正式卡號。
  const card = ownerTrial ? d.card.roleId : (communityCardNum.value || d?.card.roleId);
  return router.resolve({
    path: lp(`/play/${card ?? ""}`),
    query: { ...(ownerTrial ? { mode: "source", provider: DEFAULT_PROVIDER } : {}), wsTrial: props.workshopId, wsOpening: key },
  }).href;
}
function trialStarted() {
  trialOpen.value = false;
  flash(t("workshop.test.toast"));
}

// ── 提示、離開 ────────────────────────────────────────────────────

const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function flash(text: string) {
  toast.value = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.value = ""; }, 3200);
}

/* 改到一半離開要問一聲：站內換頁與關分頁都攔；換分區只換 query，不算離開 */
const leaveOk = async () => deleted.value || !dirty.value || (await confirmDialog({ message: t("edit.discard"), confirmText: t("dialog.leave"), danger: true }));
onBeforeRouteLeave(leaveOk);
// 從一個擴充的編輯頁直接換到另一個（例如點了鈴鐺裡的通知）是同一條路由，換的是 :id，也要問
onBeforeRouteUpdate(async (to, from) => (to.params.id === from.params.id ? true : await leaveOk()));
const guard = (e: BeforeUnloadEvent) => { if (dirty.value && !deleted.value) e.preventDefault(); };
/* Ctrl/⌘+S 存檔，跟卡片編輯頁一樣 */
const onKey = (e: KeyboardEvent) => {
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void save();
  }
};
onMounted(() => { window.addEventListener("beforeunload", guard); window.addEventListener("keydown", onKey); });
onBeforeUnmount(() => { window.removeEventListener("beforeunload", guard); window.removeEventListener("keydown", onKey); clearTimeout(toastTimer); clearTimeout(playerSaveTimer); });

/** 錯誤放在表單頂端：作者多半在某一區的深處按下按鈕，訊息要自己走到他眼前 */
watch(error, async (text) => {
  if (!text) return;
  await nextTick();
  formTop.value?.querySelector<HTMLElement>("[role=alert]")?.scrollIntoView?.({ block: "center", behavior: "smooth" });
});
</script>

<template>
  <div class="ws-ed">
    <header class="ws-ed__head">
      <p class="eyebrow">{{ $t("mine.eyebrow") }}</p>
      <h1 class="display">{{ $t("workshop.mine.edit") }}</h1>
      <span v-if="draft" class="ws-ed__chips">
        <span class="chip ws-chip--on" data-layer-chip>{{ isDlc ? $t("workshop.layer.dlc") : $t("workshop.layer.extChip") }}</span>
        <span class="chip ws-ed__for" data-for-card><WorkshopIcon name="layers" />{{ $t("workshop.editor.forChip", { card: draft.card.name }) }}</span>
      </span>
    </header>

    <div v-if="loading" class="ws-ed__ghosts" aria-hidden="true">
      <div class="ghost" style="height: 40px" /><div class="ghost" style="height: 160px" /><div class="ghost" style="height: 260px" />
    </div>

    <div v-else-if="loadError || !draft" class="notice notice--error ws-ed__fail" role="alert">
      <span>{{ loadError || $t("state.loadFailed") }}</span>
      <button type="button" class="btn btn--sm" @click="load">{{ $t("library.retry") }}</button>
    </div>

    <template v-else>
      <div class="ws-ed__grid">
        <nav class="ws-ed__nav" :aria-label="$t('editor.sections')">
          <button v-for="key in SECTIONS" :key="key" type="button" class="ws-ed__tab" :class="{ 'ws-ed__tab--on': section === key }"
                  :aria-current="section === key ? 'true' : undefined" :data-section-tab="key" @click="go(key)">
            <span class="ws-ed__tab-label">{{ $t(key === "publish" && !isDlc ? "workshop.share.tab" : SECTION_LABEL[key]) }}</span>
            <span v-if="key === 'world' && residentOver" class="ws-ed__dot" role="img" :aria-label="$t('editor.section.missing')" />
            <span v-else-if="key === 'world' && draft.worldbook.length" class="ws-ed__n">{{ draft.worldbook.length }}</span>
            <span v-else-if="key === 'regex' && draft.rules.rules.length" class="ws-ed__n">{{ draft.rules.rules.length }}</span>
            <span v-else-if="key === 'opening' && openingCount" class="ws-ed__n">{{ openingCount }}</span>
          </button>
        </nav>

        <div ref="formTop" class="ws-ed__body">
          <div v-if="stale" class="notice notice--error ws-ed__stale" role="alert" data-stale>
            <span class="ws-text">{{ $t("workshop.editor.stale") }}</span>
            <button type="button" class="btn btn--sm" @click="reload">{{ $t("visibility.reload") }}</button>
          </div>
          <p v-if="error" class="notice notice--error ws-text" role="alert" data-error>{{ error }}</p>

          <!-- 基本資料 -->
          <section v-if="section === 'basic'" class="pane" data-section="basic">
            <h2 class="pane__title">{{ $t("workshop.editor.section.basic") }}</h2>
            <p class="notice ws-text">{{ $t("workshop.editor.forCard", { card: draft.card.name }) }}</p>
            <FieldText id="ws-name" v-model="draft.name" :label="$t('workshop.editor.name')" required :max="NAME_MAX"
                       :hint="$t('workshop.editor.name.hint', { max: NAME_MAX })" />
            <FieldText id="ws-summary" v-model="draft.summary" :label="$t('workshop.editor.summary')" required :rows="2" />
            <ImageField v-model="draft.coverUrl" :label="$t('workshop.editor.cover')" :hint="$t('workshop.editor.cover.hint')"
                        :pick-label="$t('editor.image.pick')" :clear-label="$t('editor.image.clear')" :library-label="$t('editor.image.library')"
                        :uploading="$t('editor.image.uploading')" ratio="wide" :library-copy="false" @pick="onPickImage" @adopt="onAdoptImage" />
            <div class="field ws-ed__rating" data-rating>
              <label>{{ $t("workshop.editor.rating") }}</label>
              <div class="ws-ed__rating-row">
                <RatingMark v-if="ratingShown" :rating="ratingShown.rating" :descriptors="ratingShown.descriptors" variant="chip" />
                <span v-else class="chip">{{ $t("editor.rating.empty") }}</span>
                <button type="button" class="btn btn--sm" @click="editRating">{{ $t("workshop.editor.rating.set") }}</button>
              </div>
              <span class="subtle ws-text">{{ $t("workshop.editor.rating.hint") }}</span>
            </div>
            <div class="field">
              <div class="readme-head">
                <label for="ws-readme">{{ $t("workshop.editor.intro") }}</label>
                <div class="seg seg--sm" role="tablist" :aria-label="$t('workshop.editor.intro')">
                  <button type="button" class="seg__item" :class="{ 'seg__item--on': readmeTab === 'write' }" role="tab" :aria-selected="readmeTab === 'write'" @click="readmeTab = 'write'">{{ $t("editor.readme.write") }}</button>
                  <button type="button" class="seg__item" :class="{ 'seg__item--on': readmeTab === 'preview' }" role="tab" :aria-selected="readmeTab === 'preview'" @click="readmeTab = 'preview'">{{ $t("editor.readme.preview") }}</button>
                </div>
              </div>
              <FieldText v-show="readmeTab === 'write'" id="ws-readme" v-model="draft.readme" label="" :rows="10" />
              <div v-if="readmeTab === 'preview'" class="readme-preview">
                <ReadmeView v-if="draft.readme.trim()" :source="draft.readme" />
                <p v-else class="subtle">{{ $t("editor.readme.empty") }}</p>
              </div>
            </div>
          </section>

          <!-- 世界書：頂部是常駐內容的字數條，下面是寫卡頁的世界書元件原樣 -->
          <section v-else-if="section === 'world'" class="pane" data-section="world">
            <h2 class="pane__title">{{ $t("editor.section.worldbook") }}</h2>
            <p class="muted pane__lede ws-text">{{ $t("workshop.editor.lore.hint") }}</p>
            <div class="panel ws-ed__resident" :class="{ 'is-over': residentOver }" data-resident>
              <div class="ws-ed__resident-row">
                <h3>{{ $t("workshop.editor.resident.title") }}</h3>
                <span class="ws-ed__resident-n" data-resident-count>{{ $t("workshop.editor.resident.meter", { used: numberFmt.format(residentUsed), max: numberFmt.format(residentMax) }) }}</span>
              </div>
              <div class="ws-ed__meter" role="meter" :aria-label="$t('workshop.editor.resident.title')" aria-valuemin="0"
                   :aria-valuemax="residentMax" :aria-valuenow="residentUsed">
                <span :style="{ width: `${Math.min(100, (residentUsed / residentMax) * 100)}%` }" />
              </div>
              <p class="subtle ws-text">{{ $t("workshop.editor.resident.hint", { max: numberFmt.format(residentMax) }) }}</p>
            </div>
            <p v-if="residentOver" class="notice notice--error ws-text" role="alert" data-resident-over>{{ $t("workshop.editor.resident.over") }}</p>
            <!-- 擴充的世界書是草稿內嵌的條目，沒有「綁一本書」這回事：以已綁定、書名鎖住的樣子沿用，只編條目 -->
            <WorkshopPacksEditor v-if="isDlc" :packs="draft.lorePacks ?? []" :script-can-switch="draft.scriptCanSwitchPacks ?? false"
              :entries="draft.worldbook" @update:packs="draft.lorePacks = $event" @update:script-can-switch="draft.scriptCanSwitchPacks = $event"
              @remove="removeLorePack" />
            <div class="ws-ed__wb">
              <WorldbookEditor :model-value="draft.worldbook" @update:model-value="updateBook" :book-name="draft.name" book-desc="" bound meta-locked :language="String(locale)"
                               :entry-content-max="isDlc ? draft.card.entryContentMax : undefined"
                               :lore-packs="isDlc ? (draft.lorePacks ?? []) : undefined"
                               @update:lore-packs="draft.lorePacks = $event" @imported="onBookImported" @export-book="exportBook" />
            </div>
          </section>

          <!-- 正規表示式：照寫卡頁「顯示」分區那一條，按下開整頁彈窗 -->
          <section v-else-if="section === 'regex' && isDlc" class="pane" data-section="regex">
            <h2 class="pane__title">{{ $t("workshop.editor.section.regex") }}</h2>
            <p class="notice ws-text">{{ $t("workshop.editor.regex.hint") }}</p>
            <div class="rxbar">
              <p class="rxbar__hint">{{ $t("regex.bar.hint") }}</p>
              <div class="rxbar__acts">
                <button type="button" class="btn btn--sm btn--primary" @click="regexOpen = true">
                  {{ $t("regex.open") }}
                  <span v-if="draft.rules.rules.length" class="chip">{{ draft.rules.rules.length }}</span>
                </button>
                <button type="button" class="btn btn--sm" @click="regexFile?.click()">{{ $t("regex.import") }}</button>
                <button type="button" class="btn btn--sm" :disabled="!draft.rules.rules.length" @click="exportRegex">{{ $t("regex.export") }}</button>
                <input ref="regexFile" type="file" accept=".json,application/json" class="sr-only" @change="onRegexFile" />
              </div>
            </div>
          </section>

          <!-- 開局：寫卡頁的開局元件原樣 -->
          <section v-else-if="section === 'opening' && isDlc" class="pane" data-section="opening">
            <h2 class="pane__title">{{ $t("editor.section.opening") }}</h2>
            <p class="muted pane__lede ws-text">{{ $t("workshop.editor.opening.hint") }}</p>
            <OpeningEditor v-model:mode="draft.opening.mode" v-model:welcome="draft.opening.welcome" v-model:alternates="draft.opening.alternates"
                           v-model:prologue="draft.opening.prologue" v-model:opening-page="draft.opening.openingPage"
                           :saved-mode="savedOpening" page-available :rules="draft.rules.rules" :card-format="draft.rules.format"
                           :role-name="draft.card.name" :welcome-max="welcomeMax" :missing="false" :max-bytes="workshopOpeningPageMaxBytes()" @edit-rules="go('regex')" />
          </section>

          <!-- 發布 -->
          <section v-else-if="isDlc" class="pane" data-section="publish">
            <h2 class="pane__title">{{ $t("editor.section.publish") }}</h2>
            <PublishPane :checking="!!checking" :state="pubState" :kind="draft.kind" :draft="draft" :checklist="checklist" :owner-state="ownerState"
                         :workshop-closed="workshopClosed" :busy="busy || saving || stale" v-model:note="draft.updateNote" :default-attach="draft.defaultAttach" :rated-above-card="ratedAboveCard"
                         :resident-chars="defaultResidentChars" :pack-summary="defaultPackSummary"
                         @update:default-attach="draft.defaultAttach = $event" @edit-world="go('world')"
                         @publish="publish" @unpublish="unpublish" @discard="discard" @delete="remove" />
          </section>
          <section v-else class="pane" data-section="share">
            <div class="pane__title ws-share__status">
              <h2>{{ $t("workshop.share.sectionTitle") }}</h2>
              <span class="chip">{{ $t(`workshop.status.${shareStatus}`) }}</span>
              <span v-if="workshopClosed" class="chip ws-chip--warn">{{ $t("workshop.status.cardWorkshopClosed") }}</span>
            </div>
            <div class="ws-share">
              <div class="ws-share__switch">
                <strong id="ws-share-label">{{ $t("workshop.share.switchLabel") }}</strong>
                <button type="button" class="ws-switch" role="switch" aria-labelledby="ws-share-label"
                        aria-describedby="ws-share-description" :aria-checked="draft.playerShare?.allowed ?? false"
                        :disabled="!draft.playerShare || busy || saving || stale || (!draft.playerShare.allowed && (!shareQualified || workshopClosed))"
                        @click="changeShare" />
              </div>
              <p id="ws-share-description" class="muted ws-text">{{ $t(`workshop.share.desc.${shareDescription}`, { joins: draft.playerShare?.joinCount ?? 0 }) }}</p>
              <div v-if="!shareQualified && !draft.playerShare?.allowed" class="notice">
                <strong>{{ $t("workshop.share.check.title") }}</strong>
                <ul class="ws-share__checks">
                  <li v-for="(ready, field) in shareChecks" :key="field"><span aria-hidden="true">{{ ready ? '✓' : '○' }}</span> {{ $t(`workshop.share.check.${field}`) }}</li>
                  <li><span aria-hidden="true">{{ draft.rating ? '✓' : '○' }}</span> {{ $t("workshop.publish.check.rating") }}</li>
                </ul>
                <p v-if="!shareReady" class="muted ws-text">{{ $t("workshop.share.check.missingHint") }}</p>
              </div>
            </div>
            <div class="panel ws-delete-panel">
              <h3>{{ $t("workshop.delete.panel.title") }}</h3>
              <p class="muted ws-text">{{ $t(draft.playerShare?.allowed ? "workshop.delete.panel.shared" : "workshop.delete.panel.sharedWithdrawn") }}</p>
              <button class="btn btn--danger ws-delete-action" type="button" data-pub-delete :disabled="busy || saving" :aria-busy="!!checking" @click="remove">{{ $t("workshop.delete.button") }}</button>
            </div>
          </section>
        </div>
      </div>

      <div class="ws-ed__bar" v-bottom-bar>
        <span v-if="dirty" class="subtle ws-ed__unsaved">{{ $t("editor.unsaved") }}</span>
        <button type="button" class="btn" data-trial-open @click="trialOpen = true">
          <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M5 3.5v9l7-4.5-7-4.5Z" /></svg>
          {{ $t("workshop.editor.toolbar.test") }}
        </button>
        <button type="button" class="btn" :class="{ 'btn--primary': section !== 'publish' }" data-save
                :disabled="saving || stale || !dirty" @click="save">
          {{ saving ? $t("edit.saving") : $t("workshop.editor.toolbar.save") }}
        </button>
      </div>
    </template>

    <div class="toast" role="status" :hidden="!toast">{{ toast }}</div>
    <RegexRulesEditor v-if="regexOpen && draft && isDlc" v-model="draft.rules" @close="regexOpen = false" />
    <TrialPanel v-if="trialOpen && draft" :options="trialOptions" :href="trialHref" :stale="dirty" @close="trialOpen = false" @started="trialStarted" />
  </div>
</template>

<style scoped>
.ws-ed { display: grid; gap: var(--s-4); max-width: 1040px; width: 100%; margin: 0 auto; }
.ws-share { display: grid; gap: var(--s-3); justify-items: start; }
.ws-share p { margin: 0; }
.ws-share__switch { display: flex; align-items: center; justify-content: space-between; gap: var(--s-4); width: 100%; min-height: 44px; }
.ws-share__status { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); flex-wrap: wrap; }
.ws-share__status h2 { margin: 0; font: inherit; font-weight: 600; }
.ws-share__checks { display: grid; gap: var(--s-1); margin: var(--s-2) 0; padding: 0; list-style: none; }
.ws-ed__head { display: grid; gap: var(--s-1); justify-items: start; }
.ws-ed__head h1 { margin: 0; font-size: 22px; }
.ws-ed__head .eyebrow { margin: 0; }
.ws-ed__chips { display: flex; flex-wrap: wrap; gap: var(--s-2); max-width: 100%; min-width: 0; }
.ws-ed__for { gap: 6px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-ed__for svg { width: 14px; height: 14px; flex: none; }
.ws-ed__ghosts { display: grid; gap: var(--s-4); }
.ws-ed__fail, .ws-ed__stale { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-3); }
.ws-ed__fail > span, .ws-ed__stale > span { flex: 1 1 220px; min-width: 0; }

/* 兩欄：左側分區導覽（黏著）＋表單 */
.ws-ed__grid { display: grid; grid-template-columns: 176px minmax(0, 1fr); gap: var(--s-6); align-items: start; }
.ws-ed__nav { position: sticky; top: 76px; display: grid; gap: 2px; }
.ws-ed__tab {
  display: flex; align-items: center; gap: var(--s-2); height: 38px; padding: 0 var(--s-3);
  border: 0; border-radius: var(--r-pill); background: transparent; color: var(--text-2);
  font: inherit; font-size: 14px; font-weight: 500; text-align: left; cursor: pointer;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.ws-ed__tab:hover { background: var(--surface-2); color: var(--text); }
.ws-ed__tab--on { background: var(--surface); color: var(--text); box-shadow: 0 0 0 1px var(--line), var(--shadow-sm); }
.ws-ed__tab-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-ed__n { font-size: 12px; color: var(--text-3); font-variant-numeric: tabular-nums; }
.ws-ed__dot { width: 6px; height: 6px; border-radius: 50%; background: var(--danger); flex: none; }

.ws-ed__body { display: grid; gap: var(--s-4); min-width: 0; scroll-margin-top: 76px; }
.ws-ed__body > .notice { margin: 0; }
.pane { display: grid; gap: var(--s-4); }
.pane__title { margin: 0; padding-bottom: var(--s-2); font-size: 17px; border-bottom: 1px solid var(--line); }
.pane__lede { margin: calc(-1 * var(--s-2)) 0 0; }
.pane > .notice { margin: 0; }
.pane :deep(.field) { margin-bottom: 0; gap: 6px; }
.pane :deep(textarea.input) { field-sizing: content; max-height: 70vh; }

.ws-ed__rating-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.ws-ed__rating > label { font-size: 13px; font-weight: 600; }
.readme-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); }
.readme-head label { font-size: 13px; font-weight: 600; }
.readme-head .seg__item { height: 28px; padding: 0 12px; font-size: 12.5px; }
.readme-preview { min-height: 180px; padding: var(--s-4); border-radius: var(--r-md); background: var(--surface); box-shadow: inset 0 0 0 1px var(--line); overflow: auto; }

/* 常駐內容：字數一條，超過變紅 */
.ws-ed__resident { padding: var(--s-4); display: grid; gap: var(--s-2); }
.ws-ed__resident h3 { margin: 0; font-size: 15px; }
.ws-ed__resident .subtle { margin: 0; }
.ws-ed__resident-row { display: flex; align-items: baseline; justify-content: space-between; gap: var(--s-3); }
.ws-ed__resident-n { font-size: 13px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.ws-ed__meter { height: 6px; border-radius: 3px; background: var(--surface-2); overflow: hidden; }
.ws-ed__meter > span { display: block; height: 100%; border-radius: inherit; background: var(--accent); transition: width var(--dur) var(--ease); }
.ws-ed__resident.is-over .ws-ed__resident-n { color: var(--danger); font-weight: 600; }
.ws-ed__resident.is-over .ws-ed__meter > span { background: var(--danger); }
/*
 * 世界書元件沿用寫卡頁的，但擴充沒有「綁哪一本書」：書名那一列（含「換一本」）在這裡沒有意義，先藏起來。
 * 元件之後若加「只編條目」的開關就拿掉這條（回報給共用層）。
 */
.ws-ed__wb :deep(.field:has(#wb-name)) { display: none; }

/* 正規表示式那一條：照寫卡頁「顯示」分區 */
.rxbar { display: grid; gap: var(--s-2); padding: var(--s-3) var(--s-4); background: var(--surface-2); border-radius: var(--r-md); box-shadow: inset 0 0 0 1px var(--line); }
.rxbar__hint { margin: 0; font-size: 13px; color: var(--text-3); }
.rxbar__acts { display: flex; gap: var(--s-2); align-items: center; flex-wrap: wrap; }
.rxbar .chip { margin-left: 4px; height: 20px; padding: 0 7px; font-variant-numeric: tabular-nums; }

/* 底部工具列：黏在視窗底，左邊是狀態、右邊是「試玩｜儲存」 */
.ws-ed__bar {
  position: sticky; bottom: 0; z-index: 12;
  display: flex; align-items: center; justify-content: flex-end; gap: var(--s-2);
  margin: 0 calc(-1 * var(--s-2)); padding: var(--s-3) var(--s-2) calc(var(--s-3) + env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--line); background: color-mix(in srgb, var(--hr-page-bg) 92%, transparent);
  backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
}
.ws-ed__unsaved { margin-right: auto; font-size: 13px; }
.ws-ed__bar svg { flex: none; }

@media (max-width: 760px) {
  .ws-ed__grid { grid-template-columns: minmax(0, 1fr); gap: var(--s-3); }
  /* 手機：分區變成頂端一排膠囊，橫向捲，黏在站台頁首下面 */
  .ws-ed__nav {
    top: 52px; z-index: 5; display: flex; overflow-x: auto; scrollbar-width: none;
    margin: 0 calc(-1 * var(--s-4)); padding: var(--s-2) var(--s-4); background: var(--hr-page-bg);
  }
  .ws-ed__nav::-webkit-scrollbar { display: none; }
  .ws-ed__tab { flex: none; height: var(--h-sm); font-size: 13px; }
  .ws-ed__body { scroll-margin-top: 104px; }
  .ws-ed__bar .btn { flex: 1 1 0; min-height: var(--h-lg); }
  .ws-ed__unsaved { display: none; }
}
</style>
