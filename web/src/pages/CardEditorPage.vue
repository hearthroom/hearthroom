<script setup lang="ts">
import { clearEditorDraft, readEditorDraft, writeEditorDraft } from "../lib/editor-draft-storage";
import CoverSensitiveField from "@/components/editor/CoverSensitiveField.vue";
import CoverAlternateField from "@/components/editor/CoverAlternateField.vue";
/**
 * 角色卡編輯器。建立與編輯共用同一頁——兩者的差別只有「有沒有 roleId」。
 *
 * 為什麼建立時也是整份表單而不是分步精靈：作者手上多半已經有一張想搬過來的卡（自己寫的
 * 草稿、或一張酒館卡），分步會逼他按我們的順序重走一遍。整份表單加上分區導覽，
 * 想從哪裡填就從哪裡填，匯入也才能一次把每一區都填好。
 *
 * 版面是三欄：左邊是分區導覽（哪一區缺必填、哪一區已經有內容一眼看得到），中間是表單，
 * 右邊是這張卡在榜單上會長的樣子與儲存動作。寬螢幕上表單只佔中間一欄，因為多行文字
 * 超過七十幾個字元一行就難讀；空出來的右邊拿來放預覽，作者邊填邊看，不必存了再去榜單找。
 * 窄螢幕退成一欄：導覽變成頂部一排，預覽收掉，動作落到底部黏著的那條。
 *
 * 儲存是一次動作、多個請求：建卡 → 寫欄位 → 寫開場白 → 寫世界書。順序不能換，
 * 後面每一步都需要前一步產生的 id。任何一步失敗就停下並保留草稿，不做局部回滾——
 * 上游沒有跨資源的交易，硬回滾只會在失敗之上再疊一次失敗。
 */
import { downloadBlob, safeFileName } from "@/lib/save-file";
import { bookSnapshot, mergeRevertedBookEdits as mergeBookEdits, type BookSnapshot } from '@/lib/reverted-book-entries';
import {retentionText} from '@/lib/reward-retention';
import {hasPublicationOperation} from '@/lib/publication-operation';
import {fetchWorkVisibility} from '@/lib/work-visibility';
import { currentProvider, DEFAULT_PROVIDER, providerName, setProvider, type ProviderId } from "@/lib/provider";
import { useProviderUpstream, UPSTREAM_API } from "@/lib/config";
import { restorePersisted } from "@/lib/oauth";
import { accountToken, connectAccount } from "@/lib/connections";
import { useImageGeneration } from "@/lib/use-image-generation";
import { platformPath } from "@/lib/distribution";
import { suki } from "@/pet/events";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from "vue";
import { RouterLink, onBeforeRouteLeave, useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  provisionRole,
  completeRoleProvision,
  adoptCardImage,
  fetchApprovedDraft,
  saveApprovedDraft,
  type ApprovedDraft,
  type AuthorAsset,
  type GameDeclaration,
  type GameDeclarationWrite,
  type OwnGameReview,
  fetchOwnGameReview,
  fetchEditorCardReference,
  fetchFandomLookup,
  registerCardIdentity,
  fetchAlternateCover,
  saveAlternateCover,
  fetchAuthorCover,
  deleteRole,
  fetchCardDeletion,
  fetchAuthorAsset,
  fetchOpeningPage,
  fetchRoleDetail,
  fetchRoleValidation,
  patchRoleDocument,
  patchRoleWelcome,
  putRoleWorld,
  deleteRoleWorld,
  putRoleState,
  deleteRoleState,
  saveAuthorAsset,
  ApiError,
  registerCard,
  fetchDraftState,
  type DraftState,
  fetchRatingDraft,
  saveRatingDraft,
  beginCardEdit,
  unregisterCard,
  uploadImage,
  type WorldbookSummary,
} from "@/lib/api";
import { isConnectionFailure } from "@/lib/connection-failure";
import { emptyRuleSet, ruleSetFromAuthorAsset, ruleSetFromImport, ruleSetToAuthorAsset, ruleSetToExport, ruleSetWarnings, validateRuleSet, utf8Bytes, type RegexRuleSet, chatPageOf, type ChatPageChoice, openingModeOf, type OpeningMode, usesMicrophone, withMicrophone } from "@/lib/regex-rules";
import { isAbortError, OPENING_PAGE_FILENAME, openingPageMaxBytes, pageLimitMB } from "@/lib/opening-page";
import { useOpeningFile, type OpeningSavePlan } from "@/lib/opening-file";
import OpeningEditor from "@/components/editor/OpeningEditor.vue";
import ReplyDefaultsEditor from "@/components/editor/ReplyDefaultsEditor.vue";
import RegexRulesEditor from "@/components/editor/RegexRulesEditor.vue";
import RegexIssueList from "@/components/editor/RegexIssueList.vue";
import { can } from "@/lib/provider";
import { eventsOpen, gamesOpen, microphoneOpen } from "@/lib/features";
import EventEnrollment from "@/components/editor/EventEnrollment.vue";
import GameSubmitSection from "@/components/editor/GameSubmitSection.vue";
import { promoImagesWrite, WEB_GAME_ENGINE } from "@/lib/game-submit";
import { adultTagsVisible } from "@/lib/adult-consent";
import { useWorldbookDraft, type WorldbookDraft } from "@/lib/worldbook-draft";
import ChatTestPanel from "@/components/editor/ChatTestPanel.vue";
import ResourcePanel from "@/components/editor/ResourcePanel.vue";
import {useWorkVisibilityCapability} from '@/lib/work-visibility-capability';
import {legacyAuthorStateKey} from '@/lib/legacy-author-state';
import AuthorVisibility from "@/components/AuthorVisibility.vue";
import AuthorResources from "@/components/AuthorResources.vue";
import QuotaDeviceHelp from "@/components/QuotaDeviceHelp.vue";
import SharedStatePanel from "@/components/SharedStatePanel.vue";
import OwnerWorkshopBlock from "@/components/workshop/OwnerWorkshopBlock.vue";
import type { WorkVisibility } from "@/lib/work-visibility";
import { visibilityStateKey } from "@/lib/visibility-presentation";
import {
  LANGUAGES,
  scriptChoices,
  cloneDraft,
  documentPatch,
  draftFromRoleDetail,
  formatTags,
  hasAnyField,
  makeDraft,
  missingRequired,
  playerSpeaksFirst,
  requiredKeys,
  NICKNAME_MAX,
  parseTags,
  resolveLimits,
  welcomeChanged,
  WORLD_LIMITS,
  WORLD_STRICTNESS,
  makeWorld,
  makeWorldCharacter,
  worldChanged,
  worldPayload,
  worldProblem,
  type FieldLimits,
  type RoleDraft,
  type WorldCharacterDraft,
  type WorldbookEntryDraft,
} from "@/lib/role-draft";
import { imageToPng } from "@/lib/export-image";
import { useWorldbookCounts } from "@/lib/worldbook-counts";
import { formatReviewLength } from "@/lib/review-length";
import { combineReviewLength, personaReviewCount } from "@/lib/draft-review-length";
import { useOwnReviewLengthExemption } from '@/lib/own-review-length-exemption';
import { draftToTavern, entryContentMax, embedIntoPng, imageFetchUrl, worldbookToExport, type ImportResult } from "@/lib/tavern";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import { confirmDialog, confirmForm, confirmPublication } from "@/lib/confirm";
import { wrapTab } from "@/lib/focus-trap";
import { askEvent, eventSubmission } from "@/lib/card-events";
import { askRating, rate, ratingLocale, ratingName, usable, withFloor } from "@/lib/rating";
import RatingMark from "@/components/RatingMark.vue";
import { isRating, isRatingLock, R18_LOCK_ERROR, R18_LOCK_MESSAGES, type Rating, type RatingAnswers, type RatingLock } from "../../../shared/content-rating";
import { track } from "@/lib/track";
import FieldText from "@/components/editor/FieldText.vue";
import ListEditor from "@/components/editor/ListEditor.vue";
import ImageField from "@/components/editor/ImageField.vue";
import GenerateImageDialog from "@/components/GenerateImageDialog.vue";
import ImportPanel from "@/components/editor/ImportPanel.vue";
import WorldbookEditor from "@/components/editor/WorldbookEditor.vue";
import type { EntryDialogSaveResult } from "@/components/editor/WorldbookEntriesDialog.vue";
import CardStateEditor from "@/components/editor/CardStateEditor.vue";
import CardStyleEditor from "@/components/editor/CardStyleEditor.vue";
import DevicePermissions from "@/components/editor/DevicePermissions.vue";
import { CARD_CSS_MAX_BYTES } from "@/lib/card-appearance";
import { stateChanged, stateEmpty, stateLimitParams, statePayload, stateProblem } from "@/lib/card-state";
import { readStateTable } from "@/lib/card-state-table";
import TagPicker from "@/components/editor/TagPicker.vue";
import { allowsCoverControls, countPresetTags } from "../../../shared/tag-catalog";
import ShowcaseGuide from "@/components/editor/ShowcaseGuide.vue";
import ReadmeView from "@/components/ReadmeView.vue";

const route = useRoute();
const router = useRouter();
const session = useSession();
const { lp, locale } = useLocalePath();
const { t } = useI18n();

/** 有 roleId 就是編輯既有的卡；沒有就是建立。 */
const editorProvider=ref(currentProvider());
const roleId = ref<string>((route.params.roleId as string) ?? "");
const cardNumber = ref<number>();
/** 這張卡目前在榜上的原作：再送審時先填好，不必重打；對到 Wikidata 的連編號一起帶 */
const cardFandom = ref("");
const cardFandomId = ref("");
/**
 * 分級問卷（owner 2026-10-10）：每次送審都要附。可以提前填好，存在本站當草稿；
 * 改卡時伺服器帶回上一版的答案，存完自動重送審就用它。
 */
const ratingAnswers = ref<RatingAnswers | null>(null);
// 分級下限：管理員更正過分級的卡才有，載入時由評測草稿帶回、存檔時由改卡通知更新；送審的分級＝問卷結果與下限取高者
const ratingFloor = ref<Rating | null>(null);
const ratingLock = ref<RatingLock | null>(null);
const ratingSaveError = ref("");
const ratingResult = computed(() => {
  const r = ratingAnswers.value ? rate(ratingAnswers.value) : null;
  return r ? { ...r, rating: withFloor(r.rating, ratingFloor.value) } : null;
});
const savedRating = computed(() => ratingLock.value ? "R" : ratingResult.value?.rating ?? null);
/** 存完要重送審，但上一版沒有可沿用的分級問卷（問卷上線前送的）：作者得先補 */
const ratingNeeded = ref(false);
const creationPending = ref(!roleId.value);
const isNew = computed(() => creationPending.value);
const newCardVisibility = ref<"private" | "unlisted">("unlisted");
// 已建立的中文卡可以在繁簡之間互換；以載入時的語言決定給不給選，選了之後選單不會消失。
const scriptOptions = computed(() => scriptChoices(pristine.value.language));
/**
 * 網址還停在 /create。跟 isNew 不同：建卡成功、內容沒存進去時卡已經有編號（isNew 變 false），
 * 但作者還在建卡頁——本機草稿要繼續存、要記住那個編號，重開頁面再存才是同一張卡。
 * 2026-09-11 一位作者存了七八次、上游多了七八張只有名字的空卡，就是每次都重新建的。
 */
const onCreatePage = computed(() => route.path.endsWith("/create"));

// 預設跟介面語言：看英文介面的人，第一張卡多半也是英文的
const draft = ref<RoleDraft>(makeDraft(locale.value));
const replyDefaultsEditor = ref<InstanceType<typeof ReplyDefaultsEditor>|null>(null);
/**
 * 上次成功寫入的樣子。null＝還沒存過，於是 documentPatch 會把所有欄位都送出去。
 *
 * 「有沒有改過」不能拿它當基準：新卡的 original 是 null，那樣一進頁面就算「改過了」，
 * 離開時會彈一個文不對題的「放棄修改？」。所以髒判定另外對照一份原始空草稿。
 */
const original = ref<RoleDraft | null>(null);
const pristine = ref<RoleDraft>(makeDraft(locale.value));
const tagsText = ref("");
// V3 的署名與版本住在 cardMeta 裡；空字串＝拿掉那個鍵，草稿比對時才不會把「沒填」當成改動
const metaField = (key: "creator" | "characterVersion") =>
  computed({
    get: () => draft.value.cardMeta[key] ?? "",
    set: (value: string) => {
      const next = { ...draft.value.cardMeta };
      if (value.trim()) next[key] = value.trim();
      else delete next[key];
      draft.value.cardMeta = next;
    },
  });
const cardCreator = metaField("creator");
const cardVersion = metaField("characterVersion");
const TAGS_MAX = 10;
/**
 * 一句話簡介的建議長度：卡片頁標題下露出三行，首頁卡片露出兩行，再長就被截掉。
 * 中日韓一個字佔一格，英文按字母算，所以英文放寬。只提醒、不擋（上限照伺服器的 500／2500）。
 */
const SUMMARY_ADVISE = computed(() => (draft.value.language.toLowerCase().startsWith("en") ? 150 : 80));
/** 「顯示在哪裡？」參考圖 */
const guideOpen = ref(false);
/** 介紹：撰寫或預覽（預覽跟卡片頁同一個元件畫） */
const readmeTab = ref<"write" | "preview">("write");


/** 卡綁的那本世界書（世界卡上就是世界級世界書）。角色的私有書各自一份實例，見 memberBook。 */
const wb = useWorldbookDraft({
  untitled: () => t("wb.entry.untitled"),
  nameTaken: (name) => t("wb.name.taken", { name }),
  fallbackName: () => draft.value.roleName || "",
  language: () => draft.value.language,
  onProgress: (p) => { saveProgress.value = p; },
});
/**
 * 角色的私有世界書：跟卡綁的那本同一套流程（新建／匯入／挑既有／改條目／存檔），只差不綁卡，
 * 存完把書的 id 記進成員設定。以成員物件為鍵：成員被移除，它的實例就跟著沒人引用。
 */
const memberBooks = new WeakMap<object, WorldbookDraft>();
function memberBook(c: WorldCharacterDraft): WorldbookDraft {
  const key = toRaw(c) as object;
  let book = memberBooks.get(key);
  if (!book) {
    book = useWorldbookDraft({
      untitled: () => t("wb.entry.untitled"),
      nameTaken: (name) => t("wb.name.taken", { name }),
      fallbackName: () => c.name || draft.value.roleName || "",
      language: () => draft.value.language,
      onProgress: (p) => { saveProgress.value = p; },
    });
    if (c.lorebookId) book.id = c.lorebookId;
    memberBooks.set(key, book);
  }
  return book;
}
function memberBooksDirty(): boolean {
  return Boolean(draft.value.world?.characters.some((c) => memberBook(c).dirty()));
}
const approvedRecoveryBlocked=ref(false);
const booksUnavailable = computed(() => approvedRecoveryBlocked.value || wb.loading || wb.loadFailed || Boolean(draft.value.world?.characters.some((c) => {
  const book = memberBook(c);
  return book.loading || book.loadFailed;
})));
async function retryBook(book: WorldbookDraft) {
  const token = await session.accessToken().catch(() => null);
  if (!token) { error.value = t("auth.expired"); return; }
  await book.retryLoad(token);
  if (!booksUnavailable.value && error.value === t("state.loadFailed")) error.value = "";
}
/** 頁面層的三個動作要用到登入、確認框與下載，composable 不碰這些。 */
async function pickBook(book: WorldbookDraft, summary: WorldbookSummary) {
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    await book.pick(summary, token);
    error.value = "";
  } catch {
    error.value = t("wb.reuse.failed");
  }
}
/** 匯入世界書檔：整本覆蓋；還沒有書而作者已經有同名且未綁他卡的一本，就覆蓋那一本；共用書選另建時替本卡另起新書。 */
async function importBook(book: WorldbookDraft, payload: { name: string; entries: WorldbookEntryDraft[]; format?: "tavern"; mode?: "replace" | "new" }) {
  const token = await session.accessToken().catch(() => null);
  if (payload.mode === "new") {
    await book.importAsNew(payload, token);
  } else {
    await book.importReplacing(payload, token);
  }
}
async function releaseBook(book: WorldbookDraft) {
  if (!(await confirmDialog({ message: t("wb.switch.confirm"), confirmText: t("wb.switch") }))) return;
  book.release();
}
function exportBook(book: WorldbookDraft, fallback: string) {
  const file = worldbookToExport(book.name.trim() || fallback || draft.value.roleName, book.entries);
  download(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }), `${safeName()}-worldbook.json`);
  track("card_export", { detail: "worldbook" });
}

/** 正則規則：整份存、整份換。version 是上游的樂觀鎖，沒規則時是 0。 */
const regexSet = ref<RegexRuleSet>(emptyRuleSet());
const regexOriginal = ref<RegexRuleSet>(emptyRuleSet());
/**
 * 聊天頁：沙箱（預設）或傳統。跟規則存在同一份（上游的 pageMode），所以掛在規則集上；
 * 新卡預設沙箱——規則集一開始就標上，跟原本那份不同就會隨第一次儲存寫上去。
 * 既有的卡照伺服器存的來，不替作者改。
 */
const chatPage = computed<ChatPageChoice>({
  get: () => chatPageOf(regexSet.value),
  set: (v) => { regexSet.value.pageMode = v === "sandbox" ? "sandbox" : "classic"; },
});
/** 這張卡要不要用麥克風。跟規則存在同一份；換規則檔、匯入整張卡都不會動它，要作者自己開關。 */
const cardMicrophone = computed<boolean>({
  get: () => usesMicrophone(regexSet.value),
  set: (on) => { regexSet.value.permissions = withMicrophone(regexSet.value, on); },
});
function defaultChatPageForNew() {
  if (isNew.value && !regexSet.value.pageMode) regexSet.value.pageMode = "sandbox";
}
const regexVersion = ref(0);
const regexOpen = ref(false);
// 舊版 partial-create 草稿沒有作者資產：讀回前不能把空白預設當成作者要覆寫的內容。
const pendingRegexRead = ref(false);
const pendingRegexWrite = ref<{ set: RegexRuleSet; version: number } | null>(null);
let pendingOpeningWrite: { roleId: string; page: Blob; version: number; text?: string } | null = null;

/** 右欄那塊面板：對話測試或我的資源，收起來把版面讓回表單。 */
type Panel = "test" | "res";
const PANEL_KEY = "hearthroom.editor.panel";
const panel = ref<Panel>("test");
/** 分頁列上的重載鈕要按到面板裡的 iframe。 */
const testPanel = ref<InstanceType<typeof ChatTestPanel> | null>(null);
const panelOpen = ref(true);
/** 右欄寬度（寬螢幕）：作者用把手拉過就記住；null＝用預設的 clamp。 */
const RAIL_W_KEY = "hearthroom.editor.railWidth";
const railWidth = ref<number | null>((() => { try { const v = Number(localStorage.getItem(RAIL_W_KEY)); return v >= 320 ? v : null; } catch { return null; } })());
const layoutStyle = computed(() => (panelOpen.value && railWidth.value ? { "--rail-w": `${railWidth.value}px` } : undefined));
watch(railWidth, (v) => { try { if (v) localStorage.setItem(RAIL_W_KEY, String(Math.round(v))); else localStorage.removeItem(RAIL_W_KEY); } catch { /* 存不了就下次再拉 */ } });
function onGripDown(e: PointerEvent) {
  const grip = e.currentTarget as HTMLElement;
  const rail = grip.parentElement as HTMLElement;
  const startX = e.clientX;
  const startW = rail.getBoundingClientRect().width;
  const max = Math.max(320, Math.min(960, window.innerWidth - 520));
  grip.setPointerCapture(e.pointerId);
  e.preventDefault();
  const move = (ev: PointerEvent) => { railWidth.value = Math.min(max, Math.max(320, Math.round(startW + (startX - ev.clientX)))); };
  const up = () => { grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", up); grip.removeEventListener("pointercancel", up); };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", up);
  grip.addEventListener("pointercancel", up);
}
try {
  const saved = localStorage.getItem(PANEL_KEY);
  if (saved === "closed") panelOpen.value = false;
  else if (saved === "test" || saved === "res") panel.value = saved;
} catch { /* 隱私模式讀不到：用預設，功能照常 */ }
/** 窄螢幕上右欄整條收起來，這兩塊改成鋪滿視窗的浮層，從底部動作列打開。 */
// Match the rail's CSS breakpoint so a hidden test panel cannot start the stage.
const toolsInSheet = ref(window.innerWidth <= 1100);
const sheetOpen = ref(false);
const sheetRail = ref<HTMLElement | null>(null);
let sheetOpener: HTMLElement | null = null;
let sheetBackground: HTMLElement | null = null;
let backgroundWasInert = false;
const sheetDocuments = new Set<Document>();
const SHEET_FOCUSABLE = 'button:not(:disabled), a[href], input:not([type="file"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), iframe, [tabindex="0"]:not([data-sheet-guard])';
function openSheet(next: Panel, event: MouseEvent) {
  sheetOpener = event.currentTarget as HTMLElement;
  panel.value = next;
  sheetOpen.value = true;
}
function closeSheet() { sheetOpen.value = false; }
function focusSheetEdge(last = false) {
  const items = [...sheetRail.value?.querySelectorAll<HTMLElement>(SHEET_FOCUSABLE) ?? []]
    .filter(el => el.getClientRects().length && !el.closest('[hidden], [inert]'));
  (last ? items.at(-1) : items[0])?.focus();
}
function sheetKey(event: KeyboardEvent) {
  if (!sheetOpen.value || event.defaultPrevented) return;
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSheet(); }
  else wrapTab(event, sheetRail.value, SHEET_FOCUSABLE);
}
function sheetFrameKey(event: KeyboardEvent) {
  // 同源試聊先處理自己的選單／彈層，再讓未消費的 Escape 關閉工具面板。
  if (event.key === 'Escape') setTimeout(() => {
    if (sheetOpen.value && !event.defaultPrevented) closeSheet();
  }, 0);
}
function sheetFrameLoad(event: Event) {
  if ((event.target as Element | null)?.tagName === 'IFRAME') {
    connectSheetFrame(event.target as HTMLIFrameElement);
    scheduleReclaimRailFrameFocus();
  }
}
function connectSheetFrame(frame: HTMLIFrameElement) {
  if (!sheetOpen.value) return;
  try {
    const doc = frame.contentDocument;
    if (!doc || sheetDocuments.has(doc)) return;
    sheetDocuments.add(doc);
    doc.addEventListener('keydown', sheetFrameKey);
    doc.addEventListener('load', sheetFrameLoad, true);
    doc.querySelectorAll('iframe').forEach(connectSheetFrame);
  } catch { /* 作者自己的跨來源沙箱不讀取其文件。 */ }
}
function releaseSheetBackground() {
  for (const doc of sheetDocuments) {
    doc.removeEventListener('keydown', sheetFrameKey);
    doc.removeEventListener('load', sheetFrameLoad, true);
  }
  sheetDocuments.clear();
  if (sheetBackground) sheetBackground.inert = backgroundWasInert;
  sheetBackground = null;
}
watch(sheetOpen, async open => {
  if (!open) {
    releaseSheetBackground();
    if (sheetOpener?.isConnected) {
      sheetOpener.focus();
      // 跨桌機斷點時原手機按鈕已隱藏，回到同一工具的桌機分頁。
      if (document.activeElement !== sheetOpener) sheetRail.value?.querySelector<HTMLElement>(`[data-editor-tool="${panel.value}"]`)?.focus();
    }
    return;
  }
  // 面板 Teleport 到 body 後才隔離 #app，避免把面板本身一起設成 inert。
  sheetBackground = document.getElementById('app');
  backgroundWasInert = sheetBackground?.inert === true;
  if (sheetBackground) sheetBackground.inert = true;
  await nextTick();
  if (!sheetOpen.value) return;
  sheetRail.value?.querySelector<HTMLElement>('[data-sheet-close]')?.focus();
  sheetRail.value?.querySelectorAll('iframe').forEach(connectSheetFrame);
}, { flush: 'post' });
function fitSheetToViewport() {
  toolsInSheet.value = window.innerWidth <= 1100;
  if (!toolsInSheet.value && sheetOpen.value) closeSheet();
}
function openPanel(next: Panel) {
  if (panelOpen.value && panel.value === next) return;
  panel.value = next;
  panelOpen.value = true;
}
watch([panel, panelOpen], () => {
  try { localStorage.setItem(PANEL_KEY, panelOpen.value ? panel.value : "closed"); } catch { /* 同上 */ }
});
const regexFile = ref<HTMLInputElement | null>(null);
/**
 * 規則與功能欄整份比對；開場網頁單獨用 === 比（每按一鍵都會算這裡，網頁可能有幾 MB，
 * 跟著整份序列化兩次是打字卡頓的主因）。
 */
const regexDirty = computed(() => {
  const { openingPage: page, ...rest } = regexSet.value;
  const { openingPage: savedPage, ...savedRest } = regexOriginal.value;
  return (page ?? "") !== (savedPage ?? "") || JSON.stringify(rest) !== JSON.stringify(savedRest);
});
const cardCssText = computed({
  get: () => regexSet.value.cardCss ?? "",
  set: (value: string) => { regexSet.value.cardCss = value; },
});
const cardCssUsed = computed(() => !!cardCssText.value.trim());
const cardCssOver = computed(() => utf8Bytes(cardCssText.value) > CARD_CSS_MAX_BYTES);
const cardStyleEditor = ref<InstanceType<typeof CardStyleEditor>>();
const openingEditor = ref<InstanceType<typeof OpeningEditor>>();
function removeCardCss() { regexSet.value.cardCss = ""; delete regexSet.value.cardCssDialect; }
/** 首屏網頁的編輯框：存在作者資產（regexSet.openingPage），空字串就是沒有。 */
const openingPageText = computed({
  get: () => regexSet.value.openingPage ?? "",
  set: (v: string) => {
    // 有沒有字用 /\S/ 判斷：trim() 在頁尾有換行時會整份複製一次
    if (/\S/.test(v)) regexSet.value.openingPage = v;
    else delete regexSet.value.openingPage;
  },
});
/**
 * 超過編輯門檻的開場網頁（上游存著的、上傳的、一次貼上的、匯入的）不放進文字框，留在這裡當檔案；
 * 存檔時超過 512 KB 的頁面先走原始上傳。
 */
const openingFile = useOpeningFile({
  text: () => regexSet.value.openingPage ?? "",
  setText: (value, baseline) => {
    if (baseline !== "baselineOnly") {
      if (value) regexSet.value.openingPage = value;
      else delete regexSet.value.openingPage;
    }
    if (!baseline) return;
    if (value) regexOriginal.value.openingPage = value;
    else delete regexOriginal.value.openingPage;
  },
  token: () => session.accessToken(),
  confirmClear: () => confirmDialog({
    title: t("editor.openingPage.clearTitle"), message: t("editor.openingPage.clearBody"),
    confirmText: t("editor.openingPage.clearOk"), cancelText: t("editor.openingPage.clearKeep"), danger: true,
  }),
  confirmReplace: () => confirmDialog({
    title: t("editor.openingPage.replaceTitle"), message: t("editor.openingPage.replaceBody"),
    confirmText: t("editor.openingPage.replaceOk"), cancelText: t("editor.openingPage.clearKeep"),
  }),
  maxBytes: openingPageMaxBytes,
});
/**
 * 遊戲投稿（作者資產的 game 欄，2026-12-16 game-definition-and-intake）：有宣告就是投稿了，
 * 是不是遊戲由審核員確認。任何卡都能投稿，傳統頁與沙箱都一樣；入口只看專區有沒有對這個人開放
 * （顯示規則那項能力每個上游都有，跟投稿無關）。
 * - 有宣告：試玩步驟、遊戲類型、宣傳圖順序跟著頁面儲存走；引擎原樣送回。gameBase 是上次讀到或存下的那份。
 * - 沒宣告：投稿區的欄位只有按「投稿」才存（gameIntent），頁面儲存不帶走；網頁投稿的引擎一律 none。
 * - 撤回：送 game: null 拿掉宣告。
 */
const gamesEditable = computed(() => gamesOpen.value);
const gameBase = ref<GameDeclaration | null>(null);
const gameContract = ref<number | undefined>(undefined);
const gameTags = ref<number[]>([]);
const gameImages = ref<string[]>([]);
/** 撤回後站台保留的宣傳圖：再投稿時畫面沿用，沒動就不送（省略＝沿用） */
const gameDraftImages = ref<string[]>([]);
const gameTagsAlert = ref(false);
const gameBadImage = ref<{ src: string; message: string } | null>(null);
/** 投稿區按了「投稿」或確認撤回：這次存檔要帶上它；存完（成功或失敗）都清掉 */
const gameIntent = ref<"submit" | "withdraw" | null>(null);
const gameSubmitFailed = ref(false);
const gameCard = computed(() => gamesEditable.value && !!gameBase.value);
const gameDirty = computed(() => gameIntent.value !== null || (gameCard.value && (
  gameTags.value.join(",") !== (gameBase.value?.tags ?? []).join(",") ||
  gameImages.value.join("\n") !== (gameBase.value?.promoImages ?? []).join("\n"))));
function adoptGame(asset: AuthorAsset, keepEdits = false) {
  gameBase.value = asset.game ?? null;
  gameContract.value = asset.gameContractVersion;
  gameDraftImages.value = asset.game ? [] : [...(asset.gameDraft?.promoImages ?? [])];
  if (keepEdits) return;
  gameTags.value = [...(asset.game?.tags ?? [])];
  gameImages.value = [...(asset.game?.promoImages ?? gameDraftImages.value)];
  gameBadImage.value = null;
}
type GameWrite = { game: GameDeclarationWrite | null; gameContractVersion?: 2 };
/**
 * 要一起存的遊戲宣告（第 2 版契約，遊戲類型必填）。有宣告的卡沒動遊戲區也一樣擋（"invalid"）。
 * 空的宣傳圖不送（省略＝保留）。試玩步驟依 owner 12/16 裁定拿掉，不送這欄。
 */
function gameWrite(): GameWrite | "invalid" | null {
  if (!gamesEditable.value) return null;
  if (gameIntent.value === "withdraw") return { game: null };
  const declared = gameIntent.value === "submit" ? { engine: WEB_GAME_ENGINE } : gameBase.value;
  if (!declared) return null;
  if (!gameTags.value.length) return "invalid";
  if (!gameDirty.value) return null;
  return { game: { engine: declared.engine, ...gamePromoWrite(), tags: [...gameTags.value] }, gameContractVersion: 2 };
}
/** 宣傳圖怎麼送（規則見 lib/game-submit 的 promoImagesWrite） */
function gamePromoWrite() {
  return promoImagesWrite(gameImages.value, gameDraftImages.value, gameIntent.value === "submit");
}
/** 作者看到的投稿狀態（站台的最新送審版本）。新卡沒有；草稿、私密卡站台回 404＝none */
const gameReview = ref<OwnGameReview | null>(null);
const gameReviewState = ref<"loading" | "ready" | "error">("loading");
let gameReviewSeq = 0;
// 遊戲功能的判斷（/me/features）可能比編輯器載完還晚到：到了再讀投稿狀態，不然區塊會一直停在載入中
watch(gamesEditable, (on) => { if (on) void loadGameReview(); });
async function loadGameReview() {
  if (!gamesEditable.value || isNew.value || !roleId.value) return;
  const seq = ++gameReviewSeq, source = roleId.value, provider = editorProvider.value;
  gameReviewState.value = gameReview.value ? gameReviewState.value : "loading";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    const result = await fetchOwnGameReview(source, token, provider);
    if (seq !== gameReviewSeq) return;
    gameReview.value = result;
    gameReviewState.value = "ready";
  } catch {
    if (seq === gameReviewSeq) gameReviewState.value = "error";
  }
}
const gamePublished = computed(() => workVisibility.value?.access === "public");
/** 投稿區的「投稿」：驗過遊戲類型（元件裡），走編輯頁同一條存檔（連同其他沒存的修改） */
async function submitGame(input: { tags: number[] }) {
  if (saving.value) return;
  gameTags.value = input.tags;
  gameIntent.value = "submit";
  gameSubmitFailed.value = false;
  const outcome = await save();
  gameIntent.value = null;
  if (outcome === "saved") {
    flash(t("games.submit.done.submit"));
    void loadGameReview();
  } else if (typeof outcome === "object" && !gameSubmitRejectedElsewhere()) gameSubmitFailed.value = true;
}
/** 存檔失敗的原因在卡片其他欄位（頂端錯誤已經說了），投稿區就不再說「投稿沒有存成功」 */
function gameSubmitRejectedElsewhere() {
  return section.value !== "publish";
}
async function withdrawGame() {
  if (saving.value || !gameBase.value) return;
  const ok = await confirmDialog({ title: t("games.submit.withdraw.title"), message: t("games.submit.withdraw.body"),
    confirmText: t("games.submit.withdraw.ok"), cancelText: t("games.submit.withdraw.cancel"), focusCancel: true });
  if (!ok) return;
  gameIntent.value = "withdraw";
  const outcome = await save();
  gameIntent.value = null;
  if (outcome === "saved") {
    flash(t("games.submit.done.withdraw"));
    void loadGameReview();
  }
}
function cancelGameForm() {
  gameTags.value = [];
  gameTagsAlert.value = false;
  gameSubmitFailed.value = false;
}
/** 作者資產有沒有沒存的改動：規則與文字框比對，加上檔案卡的（換了檔案、清除），以及遊戲宣告。 */
const presentationDirty = computed(() => regexDirty.value || openingFile.dirty() || gameDirty.value);
/** 「有沒有開場網頁」：檔案卡也算，必填與誰先說話的判斷要看得到它。 */
const openingPagePresence = (text: string | undefined) => (openingFile.file.value || (text && /\S/.test(text)) ? OPENING_PAGE_FILENAME : "");
/**
 * 開局呈現（開場白／開場網頁）也存在作者資產。savedOpening 是上次存下來（或剛匯入）的那一種：
 * 現在選的跟它不同就是「切換了」，另一種專屬的內容在儲存時移除，存之前切回來就都還在（ui.md §3.3）。
 */
const openingMode = computed<OpeningMode>({
  get: () => openingModeOf(regexSet.value),
  set: (v) => { regexSet.value.openingMode = v; },
});
const savedOpening = ref<OpeningMode>("greeting");
const regexWarnings = computed(() => can("regex") ? ruleSetWarnings(regexSet.value) : []);
const openingRuleTimeouts = ref<string[]>([]);
const regexSaveIssues = ref<ReturnType<typeof validateRuleSet>>([]);

const saveLabel = computed(() => {
  if (!saving.value) return isNew.value ? t("editor.saveDraft") : t("edit.save");
  return saveProgress.value ? t("edit.savingProgress", saveProgress.value) : t("edit.saving");
});
/** 上游回的上限；還沒回來（新卡沒有 roleId）就照選的語區用預設表 */
const remoteLimits = ref<FieldLimits | null>(null);
const limits = computed(() => resolveLimits(remoteLimits.value, draft.value.language));
const blockers = ref<string[]>([]);
const loading = ref(true);
const initializationFailed = ref(false);
const saving = ref(false);
/** 世界書分段送出時的進度；沒在送就是 null。 */
const saveProgress = ref<{ done: number; total: number } | null>(null);
const error = ref("");
const quotaDeviceBlocked = ref(false);
watch(error, (val) => { if (val !== t("mine.quota.exceededDevice")) quotaDeviceBlocked.value = false; });
const deletionError = ref("");
const deletionErrorNotice = ref<HTMLElement | null>(null);
const saved = ref(false);
const reviewRetry = ref(false);
const unfinishedPublication=computed(()=>hasPublicationOperation(editorProvider.value,roleId.value));
const reviewResubmitted = ref(false);
/** 卡已經刪掉：離開時不再問「放棄修改？」，也不攔關分頁 */
const deleted = ref(false);
/** 右下角那一條「已儲存」。說完就走，不佔版面。 */
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function flash(message: string) {
  toast.value = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.value = ""; }, 2600);
}

// 照寫卡的順序（ui.md §2）：基本資料 → 角色設定 →（多角色舊卡）→ 開局 → 世界書 → 顯示 → 進階 → 發布
const SECTIONS = ["basic", "persona", "world", "opening", "worldbook", "display", "advanced", "publish"] as const;
type Section = (typeof SECTIONS)[number];
const section = ref<Section>("basic");
/**
 * 世界模式還在實驗、效果沒調好，先不讓新卡看到（owner，2026-10-09）。
 * 只有打開時本來就是世界卡的才顯示這一區；開啟時記一次，作者在這頁關掉再存也不會讓它消失。
 */
const worldShown = ref(false);
// 卡片樣式所有卡都能用；卡片變數只給單卡。
// 多角色的入口先藏起來（owner 2026-11-10），已經是世界卡的照舊顯示它那一區。
const sections = computed(() => SECTIONS.filter((key) =>
  key === "world" ? can("world") && worldShown.value
  : key === "worldbook" ? can("worldbook")
  : true));
/** 卡片變數那一塊：預設收起（多數卡用不到），按「加入」或存檔被擋在變數上時才打開。 */
const stateOpen = ref(false);
/** 存檔被擋在卡片變數上：進階亮紅點，直到作者再改變數或存成功（ui.md §2）。 */
const stateBlocked = ref(false);
const replyBlocked = ref(false);
watch(() => draft.value.responseDefaults, () => { replyBlocked.value = false; }, { deep: true });
watch(() => draft.value.state, () => { stateBlocked.value = false; }, { deep: true });
const body = ref<HTMLElement | null>(null);
const scrollBody = ref<HTMLElement | null>(null);

/**
 * 七個分區排成一整頁（使用者回饋，2026-09-13）：導覽是錨點，點了捲到那一區；
 * 捲動時由下面的 spy 反過來點亮目前所在的分區。程式捲動期間 spy 暫停，
 * 不然平滑捲動一路經過的每一區都會閃一下。
 */
let spyHoldUntil = 0;
function paneOf(key: Section): HTMLElement | null {
  return body.value?.querySelector<HTMLElement>(`[data-section="${key}"]`) ?? null;
}
function goto(next: Section) {
  section.value = next;
  const el = paneOf(next);
  if (!el) return;
  spyHoldUntil = Date.now() + 1200;
  el.scrollIntoView({ block: "start", behavior: "smooth" });
}
/** 以表單錨點的實際到位位置判定，與 scrollIntoView 的 padding／margin 一致。 */
let spyFrame = 0;
function spy() {
  spyFrame = 0;
  const viewport = scrollBody.value;
  if (Date.now() < spyHoldUntil || !body.value || !viewport) return;
  const anchorTop = viewport.getBoundingClientRect().top + (parseFloat(getComputedStyle(viewport).scrollPaddingTop) || 0);
  let current: Section = SECTIONS[0];
  for (const key of sections.value) {
    const el = paneOf(key);
    // 捲動座標可含小數；容許一個 CSS px 的原生捲動取整誤差。
    if (el && el.getBoundingClientRect().top <= anchorTop + (parseFloat(getComputedStyle(el).scrollMarginTop) || 0) + 1) current = key;
  }
  // 捲到頁底時最後一區未必過得了線（它可能比一屏短），到底就算它
  if (viewport && viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2) current = sections.value[sections.value.length - 1];
  if (section.value !== current) section.value = current;
}
function onScroll() {
  if (!spyFrame) spyFrame = requestAnimationFrame(spy);
}

const otherEdits = computed(
  () =>
    Boolean(pendingRevert.value) ||
    JSON.stringify({ ...draft.value, coverSensitive: undefined, coverAlternate: undefined }) !== JSON.stringify({ ...(original.value ?? pristine.value), coverSensitive: undefined, coverAlternate: undefined }) ||
    wb.dirty() ||
    memberBooksDirty() ||
    presentationDirty.value,
);


const coverFlagLoaded = ref(true);
const reviewerCoverMark = ref(false);
const coverEligible = computed(() => allowsCoverControls(draft.value.roleTag));
const pendingAlternate = ref<File | null>();
const alternatePreview = ref('');
const savedAlternateHasImage = ref(false);
const coverImageDirty = computed(() => pendingAlternate.value !== undefined && (coverEligible.value || pendingAlternate.value === null));
const coverFlagDirty = computed(() => {
  const saved = original.value ?? pristine.value;
  return coverImageDirty.value || draft.value.coverSensitive !== saved?.coverSensitive
    || !!draft.value.coverAlternate !== !!saved?.coverAlternate;
});
const dirty = computed(() => otherEdits.value || coverFlagDirty.value);

function showAlternatePreview(blob?: Blob) {
  if (alternatePreview.value) URL.revokeObjectURL(alternatePreview.value);
  alternatePreview.value = blob ? URL.createObjectURL(blob) : '';
}
onBeforeUnmount(() => showAlternatePreview());

function chooseAlternateCover(file: File) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024 || !file.size) {
    error.value = t('coverAlternate.invalid');
    return;
  }
  error.value = '';
  pendingAlternate.value = file;
  showAlternatePreview(file);
}

function setCoverSensitive(value: boolean) {
  draft.value.coverSensitive = value;
  if (value && draft.value.coverAlternate) {
    draft.value.coverAlternate = false;
    coverModeNotice.value = t('coverAlternate.switchedToBlur');
  }
}
function setCoverAlternate(value: boolean) {
  draft.value.coverAlternate = value;
  if (value && draft.value.coverSensitive) {
    draft.value.coverSensitive = false;
    coverModeNotice.value = t('coverAlternate.switchedToAlternate');
  }
}
const coverModeNotice = ref('');
watch(coverEligible, (eligible) => {
  if (eligible || loading.value || (!draft.value.coverSensitive && !draft.value.coverAlternate)) return;
  draft.value.coverSensitive = false;
  draft.value.coverAlternate = false;
  flash(t('coverAlternate.labelsRemoved'));
});

const coverAlerted = ref(false);
const serverCoverRejected = ref(false);
const missing = computed<string[]>(() => missingRequired(draft.value, { openingMode: openingMode.value, openingPage: openingPagePresence(openingPageText.value) }));
/** 底部列與「還缺什麼」的三項：開局那一項跟著呈現換（開場白／第一句選項）。 */
const required = computed(() => requiredKeys(openingMode.value));
const canPublish = computed(() => !isNew.value && !missing.value.length && !serverCoverRejected.value && !dirty.value);

/** 有字數上限的欄位：欄位、標籤文案鍵、所在分區。存檔前逐一對上限，超過就點名。 */
const FIELD_LIMIT_KEYS: Array<["roleDesc" | "roleReadme" | "roleDetailDesc" | "roleWelcome" | "roleOutputContract" | "jailbreak", string, Section]> = [
  ["roleDesc", "editor.summary", "basic"],
  ["roleReadme", "editor.readme", "basic"],
  ["roleDetailDesc", "editor.detail", "persona"],
  ["roleWelcome", "editor.welcome", "opening"],
  ["roleOutputContract", "editor.contract", "persona"],
  ["jailbreak", "editor.jailbreak", "persona"],
];

/**
 * 送審字數：角色設定加卡綁世界書的已啟用常駐條目，跟送審檢查同一份算法（shared/review-length）。
 * 上面欄位的「N / 上限」是原始字元數，兩個數字本來就不同；作者只看得到前者時，會以為送審算錯了。
 * 世界書還沒載好或載不到時，常駐條目會是假的 0，這時不顯示。
 */
const reviewPersona = computed(() => personaReviewCount(draft.value.roleDetailDesc));
const lengthExempt=useOwnReviewLengthExemption(roleId);
const wbCounts = useWorldbookCounts(() => wb.entries, () => wb.reviewEntries(), () => !wb.loading && !wb.loadFailed);
const reviewConstant = computed(() => wbCounts.value?.reviewConstant ?? null);
const wbTotalChars = computed(() => (wbCounts.value ? wbCounts.value.total.toLocaleString(String(locale.value)) : null));
const reviewCount = computed(() => {
  // 空白新卡不顯示送審字數（ui.md §5）：還沒寫任何設定，「還差 3001 字」只是嚇人
  if (isNew.value && !draft.value.roleDetailDesc.trim() && !wb.entries.some((e) => e.content.trim())) return null;
  const length = combineReviewLength(reviewPersona.value, reviewConstant.value);
  return length && { eligible: length.eligible, n: formatReviewLength(length, String(locale.value)) };
});

/** 各分區缺哪幾個必填。導覽上的紅點與發布前的清單都看這個。 */
const REQUIRED_OF = computed<Partial<Record<Section, readonly string[]>>>(() => ({
  basic: ["roleName", "roleBackground", "presetTag"],
  persona: ["roleDetailDesc"],
  opening: [openingMode.value === "page" ? "prologue" : "roleWelcome"],
}));
const lacks = (key: Section) => (key === "advanced" && (stateBlocked.value || replyBlocked.value || cardCssOver.value)) || Boolean(REQUIRED_OF.value[key]?.some((k) => missing.value.includes(k)));
// 桌寵嚮導：打開一張還缺必填的舊卡，她點名缺哪幾格（新卡一開始全空，不提醒）
const FIELD_LABEL: Record<string, string> = { roleName: "editor.name", roleBackground: "editor.background", roleDetailDesc: "editor.detail", roleWelcome: "editor.welcome", prologue: "editor.opening.choices" };
watch(loading, (now, before) => {
  if (!before || now || isNew.value || !missing.value.length) return;
  const names = missing.value.map((f) => FIELD_LABEL[f] ? t(FIELD_LABEL[f]) : "").filter(Boolean).join(t("mascot.pet.listSep"));
  if (names) suki({ type: "hint", text: t("mascot.pet.editorMissing", { fields: names }) });
});

// ── 世界模式 ──────────────────────────────────────────────────────────
// 成員清單住在 draft.world；世界觀是 roleDetailDesc、世界級世界書是綁卡那本，都走原本的路。
// 私有世界書的下拉從「我的世界書」撈；撈不到就只有「無」——作者仍能存，只是先綁不了書。
function enableWorld() {
  if (!draft.value.world) draft.value.world = makeWorld();
}
function disableWorld() {
  draft.value.world = null;
}
function addWorldCharacter() {
  if (!draft.value.world || draft.value.world.characters.length >= WORLD_LIMITS.characters) return;
  draft.value.world.characters.push(makeWorldCharacter());
}
function removeWorldCharacter(index: number) {
  if (!draft.value.world) return;
  draft.value.world.characters.splice(index, 1);
  if (!draft.value.world.characters.length) draft.value.world = null;
}
// ── 卡片變數 ──────────────────────────────────────────────────────────
// 骨架、規則、皮膚住在 draft.state；null＝沒有。移除只是把它設成 null，存檔時才真的拿掉。
function enableState() {
  if (!draft.value.state) draft.value.state = { convention: "mvu", dataText: "", rulesText: "", template: "" };
  stateOpen.value = true;
}
function disableState() {
  draft.value.state = null;
}
/** 這一區已經有東西了。給導覽畫一個勾，作者才知道自己走到哪。 */
const filled = computed<Record<Section, boolean>>(() => ({
  basic: !lacks("basic"),
  persona: Boolean(draft.value.roleDetailDesc.trim()),
  world: Boolean(draft.value.world),
  opening: !lacks("opening"),
  worldbook: wb.entries.some((e) => e.content.trim()),
  display: false,
  advanced: false,
  publish: false,
}));
const stateUsed = computed(() => !stateEmpty(draft.value.state));
/** 進階那塊的狀態字：沒用、幾個數值、有沒有面板。 */
const stateSummary = computed(() => {
  const state = draft.value.state;
  if (stateEmpty(state)) return t("editor.state.unused");
  // 數法跟表格一樣：最外層與群組裡的每一項算一個，清單整份算一個，規則不算
  const read = readStateTable(state!);
  let n = 0;
  if (read.ok) n = read.rows.reduce((sum, row) => sum + (row.kind === "group" ? row.children.length : 1), 0);
  else try { n = Object.keys(JSON.parse(state!.dataText || "{}")).filter((k) => !k.startsWith("$")).length; } catch { /* 解不開時不數 */ }
  return state!.template.trim() ? t("editor.state.summaryPanel", { n }) : t("editor.state.summary", { n });
});

/**
 * 收起來的幾列（ui.md §2）：有內容時打開，沒有就收著。只在載入、匯入、還原草稿時定一次，
 * 作者自己開關之後不再替他改。
 */
const mediaMoreOpen = ref(false);
const personaMoreOpen = ref(false);
const tagsOpen = ref(true);
const tagsPrompted = ref(false);
const serverTagsRejected = ref(false);
const tagsDisclosureBtn = ref<HTMLButtonElement | null>(null);
const tagPickerWrap = ref<HTMLElement | null>(null);
const tagPickerRef = ref<InstanceType<typeof TagPicker> | null>(null);
function settleDisclosures() {
  mediaMoreOpen.value = Boolean(draft.value.roleBackgroundLandscape || draft.value.roleShareImage);
  personaMoreOpen.value = Boolean(draft.value.roleOutputContract.trim() || draft.value.jailbreak.trim());
  tagsOpen.value = true;
}
/** 分類與玩法亮起幾個：與伺服器送審／公開判定共用同一函式（shared/tag-catalog）。 */
const catalogPicked = computed(() => countPresetTags(draft.value.roleTag));
const tagsAlerted = computed(() => tagsPrompted.value && (!catalogPicked.value || serverTagsRejected.value));
watch(() => draft.value.roleTag, () => {
  serverTagsRejected.value = false;
  if (catalogPicked.value > 0) tagsPrompted.value = false;
});
function focusCustomTagsInput() {
  const input = document.querySelector<HTMLInputElement>("#f-tags");
  input?.scrollIntoView({ block: "center", behavior: "smooth" });
  input?.focus();
}
let guardedFocusEl: HTMLElement | null = null;
let guardedFocusUntil = 0;
let guardedFocusTimer: ReturnType<typeof setTimeout> | undefined;
function clearGuardedFocus() {
  guardedFocusEl = null;
  guardedFocusUntil = 0;
  clearTimeout(guardedFocusTimer);
}
watch(
  tagsOpen,
  (open) => {
    if (open) return;
    clearGuardedFocus();
    const active = document.activeElement;
    if (active instanceof HTMLElement && tagPickerWrap.value?.contains(active)) {
      tagsDisclosureBtn.value?.focus({ preventScroll: true });
    }
  },
  { flush: "sync" },
);
function reclaimRailFrameFocus() {
  if (!guardedFocusEl || Date.now() >= guardedFocusUntil || sheetOpen.value) return;
  if (!guardedFocusEl.isConnected || (!tagsOpen.value && tagPickerWrap.value?.contains(guardedFocusEl))) {
    clearGuardedFocus();
    return;
  }
  const active = document.activeElement;
  if (active && active.tagName === "IFRAME" && sheetRail.value?.contains(active)) {
    window.focus?.();
    guardedFocusEl.focus({ preventScroll: true });
  }
}
function scheduleReclaimRailFrameFocus() {
  reclaimRailFrameFocus();
  if (!guardedFocusEl || Date.now() >= guardedFocusUntil) return;
  clearTimeout(guardedFocusTimer);
  guardedFocusTimer = setTimeout(reclaimRailFrameFocus, 0);
}
async function focusPresetTags(opts: { prompt?: boolean; serverRejected?: boolean } = {}) {
  goto("basic");
  tagsOpen.value = true;
  if (opts.serverRejected) serverTagsRejected.value = true;
  if (opts.prompt !== false && (!catalogPicked.value || opts.serverRejected)) tagsPrompted.value = true;
  await nextTick();
  document.querySelector<HTMLElement>("[aria-controls='tag-picker']")?.scrollIntoView({ block: "center", behavior: "smooth" });
  tagPickerRef.value?.focusFirst();
  guardedFocusEl = document.activeElement instanceof HTMLElement && body.value?.contains(document.activeElement) ? document.activeElement : null;
  guardedFocusUntil = guardedFocusEl ? Date.now() + 8000 : 0;
}
const mediaMoreSet = computed(() => Boolean(draft.value.roleBackgroundLandscape || draft.value.roleShareImage));
const personaMoreSet = computed(() => Boolean(draft.value.roleOutputContract.trim() || draft.value.jailbreak.trim()));

/** 手機（760 以下）：標題與送審字數跟著表單捲走，只有分區籤黏著（ui.md §2.1）。 */
const PHONE = "(max-width: 760px)";
const phone = ref(typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(PHONE).matches : false);
let phoneQuery: MediaQueryList | null = null;
const onPhoneChange = (e: MediaQueryListEvent) => { phone.value = e.matches; };
onMounted(() => {
  if (typeof window.matchMedia !== "function") return;
  phoneQuery = window.matchMedia(PHONE);
  phone.value = phoneQuery.matches;
  phoneQuery.addEventListener?.("change", onPhoneChange);
});
onBeforeUnmount(() => phoneQuery?.removeEventListener?.("change", onPhoneChange));

watch(tagsText, (raw) => {
  draft.value.roleTag = parseTags(raw);
});

/**
 * 新卡的草稿存在本機。
 *
 * 建卡多半要寫上千字，中途關掉分頁、瀏覽器當掉、或不小心點到別處，全部重來是最傷人的事。
 * 存的是整份草稿加世界書條目，回來時原樣還原並說一聲；作者不要就按「清空重來」。
 * 只給新卡：既有的卡有上游那份當底，而且兩張卡的草稿混在一個鍵底下會互相覆蓋。
 * 存成功之後就刪——那份已經在上游了。
 */
const DRAFT_KEY = "hearthroom.draft.create";
const PROVISION_RECEIPT = "hearthroomDraftProvision";
const restoredDraft = ref(false);
interface PendingCreate { roleId?: string; operationId?: string; provider?: string; actor?: string; roleName?: string; language?: string; completionAttempted?: boolean }
const pendingCreate = ref<PendingCreate | null>(null);
interface ProvisionReceipt { intent: PendingCreate; visibility: "private" | "unlisted" }
interface StoredDraft {
  draft: RoleDraft;
  tagsText: string;
  worldbook: { name: string; format?: "tavern"; entries: WorldbookEntryDraft[] } | null;
  savedAt: number;
  owner?: string;
  pendingCreate?: PendingCreate;
  visibility?: "private" | "unlisted";
  authorAsset?: {
    set: RegexRuleSet;
    original: RegexRuleSet;
    originalRulesMatchDraft?: boolean;
    version: number;
    savedOpening: OpeningMode;
    pendingRead?: boolean;
    pendingWrite?: { set: RegexRuleSet; version: number } | null;
    pendingRulesMatchDraft?: boolean;
  };
}
function provisionCompletionKey() {
  return `hearthroom.draft.provision.${editorProvider.value}.${visibilityActor.value}.${roleId.value}`;
}
const provisionImageFields = ["roleBackground", "roleBackgroundLandscape", "roleShareImage"] as const;
type ProvisionImages = Pick<RoleDraft, typeof provisionImageFields[number]>;
interface ProvisionSnapshot {
  savedAt?: number;
  completionAttempted?: boolean;
  images?: ProvisionImages;
  authorAsset?: StoredDraft["authorAsset"];
}
function matchesPendingCard(pending?: PendingCreate) {
  return pending?.roleId === roleId.value && pending.provider === editorProvider.value && pending.actor === visibilityActor.value;
}
function createDraftOwner() {
  return `${editorProvider.value}.${session.me?.accountNumId ?? ""}`;
}
function createDraftStorage() {
  const owner = createDraftOwner();
  return { overflowKey: `${DRAFT_KEY}.${owner}`, matches: (stored: StoredDraft) => !stored.owner || stored.owner === owner };
}
function clearCreateDraft() {
  return clearEditorDraft(DRAFT_KEY, createDraftStorage());
}
function setProvisionReceipt(intent: PendingCreate | null) {
  // Keep the small idempotency receipt in this history entry even when neither
  // browser store can hold the full draft. Never put card content in the URL.
  if (!intent && !window.history.state?.[PROVISION_RECEIPT]) return;
  const receipt: ProvisionReceipt | null = intent?.actor && intent.operationId
    ? { intent: { ...intent }, visibility: newCardVisibility.value }
    : null;
  try { window.history.replaceState({ ...window.history.state, [PROVISION_RECEIPT]: receipt }, ""); }
  catch { /* The current editor still has the exact intent for retry. */ }
}
function readProvisionReceipt(): ProvisionReceipt | null {
  const receipt = window.history.state?.[PROVISION_RECEIPT] as ProvisionReceipt | null;
  return receipt?.intent?.operationId && receipt.intent.provider === editorProvider.value &&
    receipt.intent.actor === visibilityActor.value ? receipt : null;
}
function clearProvisionCompletion() {
  const target = { roleId: roleId.value, provider: editorProvider.value, actor: visibilityActor.value };
  return Promise.all([
    clearEditorDraft(provisionCompletionKey()),
    clearEditorDraft<StoredDraft>(DRAFT_KEY, {
      ...createDraftStorage(),
      matches: ({ pendingCreate }) => pendingCreate?.roleId === target.roleId &&
        pendingCreate.provider === target.provider && pendingCreate.actor === target.actor,
    }),
  ]);
}
function authorAssetDraft(): NonNullable<StoredDraft["authorAsset"]> {
  const set = regexSet.value;
  const original = regexOriginal.value;
  const pending = pendingRegexWrite.value;
  const rules = JSON.stringify(set.rules);
  const matches = (snapshot: RegexRuleSet) => snapshot.rules.length > 0 && JSON.stringify(snapshot.rules) === rules;
  const originalRulesMatchDraft = matches(original);
  const pendingRulesMatchDraft = pending ? matches(pending.set) : false;
  // Keep the current rules readable by older editors. They drop these markers
  // when they rewrite a draft, so a later upgrade still sees their edits.
  return {
    set, original: originalRulesMatchDraft ? { ...original, rules: [] } : original,
    originalRulesMatchDraft, version: regexVersion.value, savedOpening: savedOpening.value,
    pendingRead: pendingRegexRead.value, pendingRulesMatchDraft,
    pendingWrite: pending && { version: pending.version, set: pendingRulesMatchDraft ? { ...pending.set, rules: [] } : pending.set },
  };
}
function restoreAuthorAssetDraft(asset: StoredDraft["authorAsset"]) {
  const pending = asset?.pendingWrite;
  if (!asset || !Array.isArray(asset.set?.rules) || !Array.isArray(asset.original?.rules)
    || !Number.isFinite(asset.version) || (pending && !Array.isArray(pending.set?.rules))) return false;
  regexSet.value = asset.set;
  regexOriginal.value = asset.originalRulesMatchDraft ? { ...asset.original, rules: copied(asset.set.rules) } : asset.original;
  regexVersion.value = asset.version;
  savedOpening.value = asset.savedOpening; pendingRegexRead.value = asset.pendingRead === true;
  pendingRegexWrite.value = pending && asset.pendingRulesMatchDraft
    ? { version: pending.version, set: { ...pending.set, rules: copied(asset.set.rules) } }
    : pending ?? null;
  return true;
}
async function resumeProvisionCompletion(createSnapshot?: StoredDraft) {
  const local = await readEditorDraft<ProvisionSnapshot>(provisionCompletionKey());
  const intent = matchesPendingCard(pendingCreate.value ?? undefined) ? pendingCreate.value : null;
  pendingCreate.value = { ...intent, roleId: roleId.value, provider: editorProvider.value, actor: visibilityActor.value, completionAttempted: local?.completionAttempted === true || intent?.completionAttempted === true };
  let images = local?.images;
  let asset = local?.authorAsset;
  if (!images || !asset) {
    // Existing create-page drafts predate the per-card image snapshot.
    const stored = createSnapshot ?? await readEditorDraft(DRAFT_KEY, createDraftStorage());
    if (matchesPendingCard(stored?.pendingCreate)) { images ??= stored?.draft; asset ??= stored?.authorAsset; }
  }
  if (images && provisionImageFields.every(field => typeof images[field] === "string")) {
    for (const field of provisionImageFields) draft.value[field] = images[field];
  }
  restoreAuthorAssetDraft(asset);
}
async function storeDraft() {
  storeApprovedLocalDraft();
  // After a successful create, the router can still report /create.
  if (loading.value || original.value) return;
  if (pendingCreate.value?.provider && (pendingCreate.value.provider !== editorProvider.value || pendingCreate.value.actor !== visibilityActor.value)) return;
  const savedAt = Date.now();
  const authorAsset = authorAssetDraft();
  const writes: Promise<void>[] = [];
  // An unfinished card reopened through My Cards needs its own images and rule version.
  if (creationPending.value && roleId.value && pendingCreate.value) {
    const images = Object.fromEntries(provisionImageFields.map(field => [field, draft.value[field]]));
    writes.push(writeEditorDraft(provisionCompletionKey(), { savedAt, completionAttempted: pendingCreate.value.completionAttempted === true, images, authorAsset }));
  }
  if (onCreatePage.value) {
    const defaultsOnly = !roleId.value && !pendingRegexRead.value && !pendingRegexWrite.value &&
      newCardVisibility.value === "unlisted" &&
      JSON.stringify(draft.value) === JSON.stringify(makeDraft(locale.value)) &&
      !wb.dirty() && !memberBooksDirty() &&
      regexWriteKey(regexSet.value) === regexWriteKey({ ...emptyRuleSet(), pageMode: "sandbox" });
    if (!pendingCreate.value && (!dirty.value || defaultsOnly)) {
      writes.push(clearCreateDraft());
    } else {
      const stored: StoredDraft = {
        draft: draft.value,
        visibility: newCardVisibility.value,
        tagsText: tagsText.value,
        worldbook: wb.stored(),
        authorAsset,
        savedAt,
        owner: createDraftOwner(),
        // Build retries must use the same operation and target.
        ...(pendingCreate.value ? { pendingCreate: { ...pendingCreate.value, ...(roleId.value ? { roleId: roleId.value } : {}) } } : {}),
      };
      writes.push(writeEditorDraft(DRAFT_KEY, stored, createDraftStorage().overflowKey));
    }
  }
  await Promise.all(writes);
}
async function restoreDraft(receipt: ProvisionReceipt | null) {
  if (!onCreatePage.value) return;
  const stored = await readEditorDraft(DRAFT_KEY, createDraftStorage());
  if (!stored?.draft || (receipt && stored.pendingCreate?.operationId !== receipt.intent.operationId)) return;
  const pending = stored.pendingCreate;
  if (pending?.provider && (pending.provider !== editorProvider.value || pending.actor !== visibilityActor.value)) return;
  if (!pending && !stored.draft.roleName && !stored.draft.roleDetailDesc && !stored.draft.roleWelcome &&
    !stored.authorAsset?.set.rules.length && !stored.authorAsset?.set.openingPage && !stored.authorAsset?.set.statusbar &&
    !stored.authorAsset?.set.cardCss && !stored.worldbook?.entries.length) return;
  draft.value = { ...makeDraft(stored.draft.language || locale.value), ...stored.draft };
  tagsText.value = stored.tagsText ?? formatTags(draft.value.roleTag);
  newCardVisibility.value = stored.visibility === "private" ? "private" : "unlisted";
  // Legacy drafts with only a top-level roleId restore content, never the target.
  if (pending) {
    const intent = receipt?.intent ?? pending;
    pendingCreate.value = intent;
    if (typeof intent.roleId === "string") {
      roleId.value = intent.roleId;
      if (!intent.operationId) creationPending.value = false;
    }
  }
  if (!restoreAuthorAssetDraft(stored.authorAsset)) pendingRegexRead.value = Boolean(roleId.value);
  if (creationPending.value && matchesPendingCard(pendingCreate.value ?? undefined)) await resumeProvisionCompletion(stored);
  wb.restore(stored.worldbook);
  worldShown.value = Boolean(draft.value.world);
  settleDisclosures();
  restoredDraft.value = true;
}
// A committed completion may lose its HTTP reply. Read the authoritative
// state before another completion or a destructive unfinished-draft action.
async function reconcileCompletedProvision(token: string, beforeDiscard = false) {
  if (!creationPending.value || !roleId.value) return false;
  const raw = await fetchRoleDetail(roleId.value, token, draft.value.language, editorProvider.value);
  if (raw.provisioning !== false) {
    if (beforeDiscard && raw.provisioning !== true) throw new Error(t("editor.image.pageOutdated"));
    return false;
  }
  const remote = draftFromRoleDetail(raw, locale.value);
  original.value = cloneDraft(remote);
  creationPending.value = false;
  await clearProvisionCompletion();
  pendingCreate.value = null;
  if (onCreatePage.value) await clearCreateDraft();
  // The first completed save fixed the original language. Keep all local text.
  if (draft.value.language !== remote.language && !(["zh-Hant", "zh-Hans"].includes(draft.value.language) && ["zh-Hant", "zh-Hans"].includes(remote.language))) {
    draft.value.language = remote.language;
    throw new Error(t("editor.image.pageOutdated"));
  }
  return true;
}
async function discardDraft() {
  if (saving.value || imageUploadsBusy.value.size) return;
  if(recoveredRevert.value && pendingRevert.value && !pendingRevert.value.saveAttempted){
    applyEditorSnapshot(pendingRevert.value.before);
    if (pendingRevert.value.openingBefore) openingFile.restore(pendingRevert.value.openingBefore);
    pendingRevert.value=null;recoveredRevert.value=false;restoredDraft.value=false;
    storeApprovedLocalDraft();
    return;
  }
  if (creationPending.value && (roleId.value || pendingCreate.value?.operationId)) {
    if (!await confirmDialog({ title: t("editor.image.clearDraftTitle"), message: t("editor.image.clearDraftBody"), confirmText: t("editor.image.clearDraftConfirm"), danger: true })) return;
    try {
      const token = await session.accessToken();
      if (!token) throw new Error(t("auth.expired"));
      const source = roleId.value || await ensureCardDraft(token);
      if (await reconcileCompletedProvision(token, true)) {
        error.value = t("editor.image.pageOutdated");
        return;
      }
      await deleteRole(source, token);
    } catch (err) { error.value = err instanceof Error ? err.message : t("state.actionFailed"); return; }
  }
  clearTimeout(draftTimer);
  await clearProvisionCompletion();
  pendingCreate.value = null;
  setProvisionReceipt(null);
  importedPortrait.value = null;
  imageEpoch.value++;
  pendingImages.value = new Set();
  creationPending.value = true;
  newCardVisibility.value = "unlisted";
  // 本機草稿可能帶著上次建好、尚未存完的卡號；清空必須連儲存目標一起放掉。
  roleId.value = "";
  ratingFloor.value = null;
  ratingLock.value = null;
  ratingSaveError.value = "";
  regexSet.value = emptyRuleSet();
  regexOriginal.value = emptyRuleSet();
  regexVersion.value = 0;
  savedOpening.value = "greeting";
  pendingRegexRead.value = false;
  pendingRegexWrite.value = null;
  pendingOpeningWrite = null;
  defaultChatPageForNew();
  draft.value = makeDraft(locale.value);
  tagsText.value = "";
  tagsPrompted.value = false;
  serverTagsRejected.value = false;
  wb.reset();
  worldShown.value = false;
  restoredDraft.value = false;
  if (onCreatePage.value) await clearCreateDraft();
  if (!onCreatePage.value) {
    pristine.value = cloneDraft(draft.value);
    await router.replace(platformPath(lp("/create"), editorProvider.value));
  }
}
// Existing cards do not use local drafts; do not deep-traverse their entire worldbook.
let draftTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => (onCreatePage.value || creationPending.value) && !original.value ? [draft.value, wb, newCardVisibility.value, regexSet.value, regexOriginal.value, regexVersion.value] : null, () => {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(storeDraft, 400);
}, { deep: true });


/** 從分類詞表點一個標籤：加進去或拿掉，走同一條標籤文字，計數與 chip 預覽都跟著動。 */
function toggleTag(name: string) {
  const tags = draft.value.roleTag.includes(name)
    ? draft.value.roleTag.filter((tag) => tag !== name)
    : [...draft.value.roleTag, name];
  tagsText.value = formatTags(tags);
}

/** 剛從 PNG 卡帶進來、還在上傳的立繪。預覽先用本機那份，上傳完換成正式網址。 */


async function loadValidation() {
  // 這一家沒有校驗端點：用保守預設，不去打
  if (!can('validation')) return;
  try {
    const token = await session.accessToken();
    if (!token || !roleId.value || isNew.value) return;
    const report = await fetchRoleValidation(roleId.value, token);
    remoteLimits.value = report.tokenBudget?.limits ?? null;
    blockers.value = report.blockers ?? [];
  } catch {
    // 上限拿不到就沿用 Provider 的預設表，供字數提示與存檔前檢查使用。
  }
}


async function applyRouteDeepLink() {
  const sec = typeof route.query.section === "string" ? route.query.section : "";
  if (sec && (SECTIONS as readonly string[]).includes(sec) && sections.value.includes(sec as Section)) {
    await nextTick();
    goto(sec as Section);
  }
  if (route.query.focus === "cover") await focusCover();
  if (route.query.focus === "tags") {
    await nextTick();
    await focusPresetTags({ prompt: true });
  }
}

onMounted(async () => {
  if (!roleId.value) {
    const receipt = readProvisionReceipt();
    try {
      await restoreDraft(receipt);
      if (!restoredDraft.value && receipt) {
        pendingCreate.value = receipt.intent;
        newCardVisibility.value = receipt.visibility;
        if (receipt.intent.roleId) roleId.value = receipt.intent.roleId;
        else {
          draft.value.roleName = receipt.intent.roleName ?? "";
          draft.value.language = receipt.intent.language ?? locale.value;
        }
      }
      if (pendingRegexRead.value || pendingRegexWrite.value) {
        const token = await session.accessToken();
        if (!token || (pendingRegexRead.value && !(await recoverPendingRegex(token))) ||
          (pendingRegexWrite.value && !(await reconcilePendingRegexWrite(token)))) error.value = t("state.loadFailed");
      }
    } catch {
      error.value = t("state.loadFailed");
    }
    // If browser storage kept only the receipt, load the known card and any
    // content already written to it instead of saving defaults over it.
    if (!roleId.value || restoredDraft.value) {
      loading.value = false;
      defaultChatPageForNew();
      await applyRouteDeepLink();
      return;
    }
  }
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t('auth.expired'));
    if(await resumeDeletion(token))return;
    if (/^[1-9]\d*$/.test(roleId.value)) {
      const card = await fetchEditorCardReference(roleId.value, token, editorProvider.value);
      if (card.provider !== editorProvider.value) throw new Error(t('state.loadFailed'));
      cardNumber.value = card.num;
      cardFandom.value = card.fandom ?? "";
      cardFandomId.value = card.fandomKey?.startsWith("wd:") ? card.fandomKey.slice(3) : "";
      roleId.value = card.sourceRoleId;
    }
    const [raw,coverFlags] = await Promise.all([
      fetchRoleDetail(roleId.value, token),
      fetchAuthorCover(roleId.value,token,editorProvider.value).catch(() => null),
    ]);
    coverFlagLoaded.value = !!coverFlags;
    reviewerCoverMark.value = coverFlags?.coverReviewSensitive === true;
    roleVisibility.value = String((raw as { roleVisibility?: unknown }).roleVisibility ?? "");
    draft.value = draftFromRoleDetail(raw, locale.value);
    draft.value.coverSensitive = coverFlags?.coverAuthorSensitive === true;
    draft.value.coverAlternate = coverFlags?.coverAlternateEnabled === true;
    savedAlternateHasImage.value = coverFlags?.coverAlternateHasImage === true;
    pendingAlternate.value = undefined;
    showAlternatePreview();
    if (savedAlternateHasImage.value) {
      const source = roleId.value;
      void fetchAlternateCover(source,token,editorProvider.value).then(blob => {
        if (roleId.value === source && pendingAlternate.value === undefined) showAlternatePreview(blob);
      }).catch(() => {});
    }
    tagsText.value = formatTags(draft.value.roleTag);
    creationPending.value = (raw as { provisioning?: boolean }).provisioning === true;
    if (!creationPending.value) await clearProvisionCompletion();
    original.value = creationPending.value ? null : cloneDraft(draft.value);
    pristine.value = cloneDraft(draft.value);
    worldShown.value = Boolean(draft.value.world);
    settleDisclosures();
    if (token) {
      // 提前做好的評測：讀不到不擋編輯，送審時再填
      // 分級下限也從這裡來：載入時就讓作者看到，存檔時改卡通知帶回的值再更新它
      if (!isNew.value) fetchRatingDraft(roleId.value, token, editorProvider.value).then((d) => { ratingAnswers.value = usable(d.answers); ratingFloor.value = d.ratingFloor; ratingLock.value = d.ratingLock; }).catch(() => {});
      await wb.loadBound(token, roleId.value);
      for (const c of draft.value.world?.characters ?? []) {
        if (c.lorebookId) await memberBook(c).load(token, c.lorebookId).catch(() => {});
      }
      const assetsReady=await loadRegexRules(token);
      restoreApprovedLocalDraft(assetsReady);
      void loadGameReview();
    }
    if (creationPending.value) { await resumeProvisionCompletion(); settleDisclosures(); }
    void loadValidation();
    void visibilityControl.value?.reload();
    void refreshLegacyState();
  } catch (err) {
    initializationFailed.value = true;
    error.value = err instanceof Error ? err.message : t("state.loadFailed");
  } finally {
    loading.value = false;
  }
  if (!initializationFailed.value && !deleted.value) await applyRouteDeepLink();
});

/* 改到一半離開要問一聲：站內換頁與關分頁都攔。儲存中不放行——鍵盤也走得到返回連結，
   那時彈「放棄修改？」文不對題。 */
onBeforeRouteLeave(
  async () =>
    deleted.value ||
    (saving.value === false &&
      (!dirty.value || (await confirmDialog({ message: t("edit.discard"), confirmText: t("dialog.leave"), danger: true })))),
);
const guard = (e: BeforeUnloadEvent) => {
  storeDraft();
  if (dirty.value && !deleted.value) e.preventDefault();
};
/* Ctrl/⌘+S 存檔：寫長文的人手已經在鍵盤上，不該為了存一次去找按鈕。攔下瀏覽器的「另存網頁」。 */
const onKey = (e: KeyboardEvent) => {
  if (sheetOpen.value || e.defaultPrevented) return;
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void save();
  }
};
onMounted(() => {
  window.addEventListener("beforeunload", guard);
  window.addEventListener("keydown", onKey);
  window.addEventListener('resize', fitSheetToViewport);
  window.addEventListener("pointerdown", clearGuardedFocus, true);
  window.addEventListener("keydown", clearGuardedFocus, true);
  window.addEventListener("blur", scheduleReclaimRailFrameFocus);
  document.addEventListener("focusin", scheduleReclaimRailFrameFocus, true);
  document.addEventListener("focusout", scheduleReclaimRailFrameFocus, true);
});
onBeforeUnmount(() => {
  window.removeEventListener("beforeunload", guard);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener('resize', fitSheetToViewport);
  window.removeEventListener("pointerdown", clearGuardedFocus, true);
  window.removeEventListener("keydown", clearGuardedFocus, true);
  window.removeEventListener("blur", scheduleReclaimRailFrameFocus);
  document.removeEventListener("focusin", scheduleReclaimRailFrameFocus, true);
  document.removeEventListener("focusout", scheduleReclaimRailFrameFocus, true);
  clearGuardedFocus();
  releaseSheetBackground();
  if (spyFrame) cancelAnimationFrame(spyFrame);
  clearTimeout(toastTimer);
  clearTimeout(draftTimer);
  clearTimeout(approvedDraftTimer);
  storeDraft();
});

/** 錯誤訊息放在表單頂端。作者多半在某一區的深處按下儲存，訊息要自己走到他眼前。 */
watch(error, async (message) => {
  if (!message) return;
  await nextTick();
  body.value?.querySelector<HTMLElement>("[role=alert]")?.scrollIntoView({ block: "center", behavior: "smooth" });
});

// ── 圖片 ──────────────────────────────────────────────────────────

type ImageFailure = "retry" | "gone" | "stale" | "invalid";
const nameNeeded = ref(false);
const importedPortrait = ref<File | null>(null);
const pendingImages = ref(new Set<string>());
const imageUploadsBusy = ref(new Set<string>());
const imageEpoch = ref(0);
function imageBusy(field: string, busy: boolean) { const next = new Set(imageUploadsBusy.value); if (busy) next.add(field); else next.delete(field); imageUploadsBusy.value = next; }
function imagePending(field: string, pending: boolean) {
  const next = new Set(pendingImages.value); if (pending) next.add(field); else next.delete(field); pendingImages.value = next;
}
function requireImageName() {
  nameNeeded.value = true;
  const input = document.querySelector<HTMLInputElement>("#f-name");
  input?.scrollIntoView({ block: "center" }); input?.focus();
}
watch(() => draft.value.roleName, name => { if (name.trim()) nameNeeded.value = false; });
let provisionInFlight: Promise<string> | null = null;
async function ensureCardDraft(token: string): Promise<string> {
  const actor = visibilityActor.value;
  const intent = pendingCreate.value;
  if (intent?.provider && (intent.provider !== editorProvider.value || intent.actor !== actor)) throw new Error(t("editor.image.cardUnavailable"));
  if (roleId.value) return roleId.value;
  if (provisionInFlight) return provisionInFlight;
  if (!intent && !draft.value.roleName.trim()) { requireImageName(); throw new Error(t("editor.image.generateNeedsName")); }
  pendingCreate.value ??= { operationId: crypto.randomUUID(), provider: editorProvider.value, actor, roleName: draft.value.roleName.trim(), language: draft.value.language };
  const request = pendingCreate.value;
  provisionInFlight = (async () => {
    setProvisionReceipt(request);
    // Preserve the immutable operation for recovery where possible. If the
    // browser denies storage, explicit saves still use the same in-memory intent.
    await storeDraft();
    const created = await provisionRole({ operationId: request.operationId!, roleName: request.roleName!, language: request.language! }, token);
    if (!created.roleId) throw new Error(t("state.createFailed"));
    roleId.value = created.roleId;
    pendingCreate.value = {
      ...request,
      roleId: created.roleId,
      ...(created.provisioning === false ? { completionAttempted: true } : {}),
    };
    setProvisionReceipt(pendingCreate.value);
    storeDraft();
    return created.roleId;
  })();
  try { return await provisionInFlight; } finally { provisionInFlight = null; }
}
function imageFailure(err: unknown): [string, ImageFailure] {
  if (err instanceof ApiError) {
    if ([401,403,404].includes(err.status)) return [t("editor.image.cardUnavailable"), "gone"];
    if (err.code === "page_outdated" || err.status === 426) return [t("editor.image.pageOutdated"), "stale"];
    if ([400,413,415,422].includes(err.status)) return [err.message, "invalid"];
  }
  return [err instanceof Error && !(err instanceof TypeError) ? err.message : t("editor.image.retryUpload"), "retry"];
}
async function onPickImage(file: File, ok: (url: string) => void, fail: (message: string, kind?: ImageFailure) => void) {
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    const source = await ensureCardDraft(token);
    ok(await uploadImage(file, token, source));
    storeDraft();
  } catch (err) { fail(...imageFailure(err)); }
}
async function onAdoptImage(imageId: string, ok: (url: string) => void, fail: (message: string, kind?: ImageFailure) => void) {
  try {
    const token = await session.accessToken(); if (!token) throw new Error(t("auth.expired"));
    const source = await ensureCardDraft(token);
    ok(await adoptCardImage(source, imageId, token)); storeDraft();
  } catch (err) { fail(...imageFailure(err)); }
}

// ── 生成圖片 ──────────────────────────────────────────────────────
// 直式背景（立繪）與橫式背景旁的「生成」：登入身分、只扣購買點數、權限與內容規則都跟資源頁同一套。
// 生成好先給作者挑，挑中的那張才存進這張卡的資源庫資料夾——卡名，跟 CLI 推卡時 media.folder 的預設一樣——並填進那一欄。

type GenField = "roleBackground" | "roleBackgroundLandscape";
const { imageGen, generator, probeGeneration, markReauthorizing } = useImageGeneration(() => editorProvider.value);
onMounted(() => { void probeGeneration(); });
// 本站 identity 在背景載入；mounted 的早期探測失敗後，身分到達時再探測。
watch(() => session.profile?.identities?.find(i => i.provider === editorProvider.value)?.externalId, identity => {
  if (identity) void probeGeneration();
});
const genField = ref<GenField | null>(null);
const genOpen = ref(false);
const genRunning = ref(false);
const generationCopyWarning = ref("");
function generationLibraryFailed(error: unknown) {
  const why = error instanceof ApiError && error.status === 507
    ? t("studio.save.storageFull")
    : error instanceof Error ? error.message : "";
  generationCopyWarning.value = t("editor.image.libraryCopyFailed", { why });
}
// 卡名當路徑用：斜線會多出一層資料夾
const genFolder = computed(() => draft.value.roleName.trim().replaceAll("/", "-"));
const genPrompt = computed(() =>
  genField.value
    ? t(genField.value === "roleBackground" ? "editor.image.promptTall" : "editor.image.promptWide", {
        name: draft.value.roleName.trim(),
        desc: draft.value.roleDesc.trim(),
      }).trim()
    : "",
);
const genLabel = (field: GenField) =>
  imageGen.value ? t(genRunning.value && genField.value === field ? "editor.image.generating" : "editor.image.generate") : undefined;
async function openGenerate(field: GenField) {
  if (!genFolder.value) return requireImageName();
  try { const token = await session.accessToken(); if (!token) throw new Error(t("auth.expired")); await ensureCardDraft(token); }
  catch (err) { error.value = imageFailure(err)[0]; return; }
  // 還在生成的那張沒存好之前，打開的都是它：一次只生一張，存好才知道要填哪一欄
  if (!genRunning.value) genField.value = field;
  genOpen.value = true;
}
function closeGenerate() {
  genOpen.value = false;
  if (!genRunning.value) genField.value = null;
}
function generated(url: string, folder: string) {
  const field = genField.value;
  genOpen.value = false;
  genRunning.value = false;
  genField.value = null;
  if (field && url) {
    draft.value[field] = url;
    flash(t("editor.image.generated", { field: t(field === "roleBackground" ? "editor.background" : "editor.backgroundLandscape") }));
    storeDraft();
  } else flash(t("editor.image.generatedSaved", { folder }));
}
/** 一張都沒挑：圖片留在生圖頁的快取區。 */
function generationKept() {
  genOpen.value = false;
  genRunning.value = false;
  genField.value = null;
  flash(t("editor.image.kept"));
}
function reauthorizeGeneration() {
  markReauthorizing();
  connectAccount(editorProvider.value, route.fullPath).catch((err) => {
    error.value = err instanceof Error ? err.message : t("state.actionFailed");
  });
}

// ── 正則規則 ──────────────────────────────────────────────────────

// 上游把「正則規則 + 功能欄」叫作者資產（author asset）；本站只是換個說法，存的是同一份。
async function loadRegexRules(token: string) {
  try {
    const asset = await fetchAuthorAsset(roleId.value, token);
    regexSet.value = ruleSetFromAuthorAsset(asset);
    regexOriginal.value = JSON.parse(JSON.stringify(regexSet.value));
    regexVersion.value = asset.version;
    savedOpening.value = openingModeOf(regexSet.value);
    openingFile.adopt(asset);
    adoptGame(asset);
    return true;
  } catch {
    // Existing author assets are an unknown baseline, not empty data.
    initializationFailed.value = true;
    error.value = t("state.loadFailed");
    return false;
  }
}

async function recoverPendingRegex(token: string) {
  // 離線時仍可匯入／修規則。補讀只建立遠端基準，不丟掉讀取失敗後的新輸入。
  try {
    const asset = await fetchAuthorAsset(roleId.value, token);
    const local = regexDirty.value ? copied(regexSet.value) : null;
    regexOriginal.value = ruleSetFromAuthorAsset(asset);
    regexVersion.value = asset.version;
    savedOpening.value = openingModeOf(regexOriginal.value);
    if (local) { local.pageMode ??= regexOriginal.value.pageMode; local.permissions ??= regexOriginal.value.permissions; }
    regexSet.value = local ?? copied(regexOriginal.value);
    if (local || openingFile.dirty()) openingFile.adoptServer(asset);
    else openingFile.adopt(asset);
    adoptGame(asset, gameDirty.value);
    pendingRegexRead.value = false;
    return true;
  } catch { return false; }
}

function regexWriteKey(set: RegexRuleSet) {
  const asset = ruleSetToAuthorAsset(set, 0);
  asset.pageMode ||= "classic";
  asset.openingMode ??= openingModeOf(set);
  asset.permissions ??= [];
  return JSON.stringify(asset);
}

async function reconcilePendingRegexWrite(token: string) {
  const pending = pendingRegexWrite.value;
  if (!pending) return true;
  try {
    const asset = await fetchAuthorAsset(roleId.value, token);
    // 只採認「那次送出的整包內容」且恰好進一版的結果；不同版本仍交給 CAS 拒絕，不能強蓋。
    if (asset.version === pending.version + 1 && regexWriteKey(ruleSetFromAuthorAsset(asset)) === regexWriteKey(pending.set)) {
      regexVersion.value = asset.version;
      regexOriginal.value = pending.set;
    }
    pendingRegexWrite.value = null;
    storeDraft();
    return true;
  } catch { return false; }
}

async function reconcilePendingOpeningWrite(token: string) {
  const pending = pendingOpeningWrite;
  if (!pending || pending.roleId !== roleId.value) return;

  const asset = await fetchAuthorAsset(pending.roleId, token);
  if (asset.version === pending.version) {
    pendingOpeningWrite = null;
    return;
  }

  // 只採認原始上傳寫入的那一版。規則或頁面有出入時保留本機編輯並交由作者處理。
  const previous = { ...regexOriginal.value, openingPage: undefined };
  const actual = { ...ruleSetFromAuthorAsset(asset), openingPage: undefined };
  if (asset.version !== pending.version + 1 || asset.openingPageBytes !== pending.page.size ||
      !asset.openingPageUrl || regexWriteKey(actual) !== regexWriteKey(previous)) {
    throw new Error(t("editor.image.pageOutdated"));
  }
  const downloaded = await fetchOpeningPage(asset.openingPageUrl, token, { total: pending.page.size });
  if (downloaded.size !== pending.page.size) throw new Error(t("editor.image.pageOutdated"));
  const chunkSize = 1024 * 1024;
  for (let start = 0; start < downloaded.size; start += chunkSize) {
    const end = start + chunkSize;
    const local = new Uint8Array(await pending.page.slice(start, end).arrayBuffer());
    const remote = new Uint8Array(await downloaded.slice(start, end).arrayBuffer());
    if (local.some((byte, index) => byte !== remote[index])) throw new Error(t("editor.image.pageOutdated"));
  }

  regexVersion.value = asset.version;
  regexOriginal.value = { ...regexOriginal.value, openingPage: pending.text };
  openingFile.confirmUpload(asset, pending.page);
  pendingOpeningWrite = null;
}

/**
 * 卡片存完才存規則：新卡要先有 roleId。沒改就不送。
 * savedAs 是存完要記成「上次存的」那份（大頁面送出時 openingPage 是空字串，記下來的要是真的內容）；
 * clear 時帶 openingPageClear，上游才會清掉存著的大頁面。
 */
async function saveRegex(token: string, targetRoleId: string, snapshot: RegexRuleSet | null, version: number, opts: { savedAs?: RegexRuleSet; clear?: boolean; game?: GameWrite | null } = {}) {
  if (!snapshot) return;
  pendingRegexWrite.value = { set: snapshot, version };
  storeDraft();
  let saved;
  try {
    saved = await saveAuthorAsset(targetRoleId, { ...ruleSetToAuthorAsset(snapshot, version), ...(opts.game ?? {}), ...(opts.clear ? { openingPageClear: true as const } : {}) }, token);
  } catch (err) {
    if (err instanceof ApiError && err.status >= 400 && err.status < 500) pendingRegexWrite.value = null;
    throw err;
  }
  regexVersion.value = saved.version;
  regexOriginal.value = opts.savedAs ?? snapshot;
  openingFile.saved(saved, { clear: !!opts.clear });
  // 上游可能把宣傳圖換成卡片自己的不可變網址：畫面還是送出的那份就整份採用回傳；
  // 存檔期間又改了順序或類型，基準換成剛存的、畫面上的改動留著，下次存得到。
  if (gamesEditable.value) {
    // 這次沒帶 game：比對的對象是存檔前的基準（上游沒動它）；畫面跟它不同就是存檔期間改的
    const sent = opts.game ? opts.game.game : gameBase.value;
    const unchanged = gameTags.value.join(",") === (sent?.tags ?? []).join(",") &&
      // 宣傳圖沒送（省略＝保留或沿用撤回前那組）：以回傳的為準
      (sent?.promoImages === undefined && !!opts.game || gameImages.value.join("\n") === (sent?.promoImages ?? []).join("\n"));
    // 撤回（game: null）：宣告拿掉，表單照回應重來（宣傳圖由站台保留在 gameDraft，再投稿時沿用）
    adoptGame(saved, opts.game?.game !== null && !unchanged);
  }
  pendingRegexWrite.value = null;
  storeDraft();
}

function onRegexFile(event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = "";
  if (!file) return;
  void (async () => {
    try {
      const imported = ruleSetFromImport(JSON.parse(await file.text()));
      if (!imported) throw new Error("regex_invalid");
      const skipped = imported.skippedPromptOnly ? t("import.drop.promptOnlyRules", { n: imported.skippedPromptOnly }) : "";
      if (!imported.set.rules.length && skipped && typeof imported.set.cardCss !== "string") { error.value = skipped; return; }
      // 舊格式檔沒有聊天頁模式；新卡首次匯入無 chatVersion 的舊檔預設傳統頁（B120），已存卡更新美化時沿用作者目前選擇。
      imported.set.pageMode ??= isNew.value ? "classic" : regexSet.value.pageMode;
      // 規則檔不帶首屏網頁與卡片格式：換規則不能順手把它們洗掉（存檔是整份覆寫）
      if (regexSet.value.openingPage && imported.set.openingPage == null) imported.set.openingPage = regexSet.value.openingPage;
      if (imported.set.cardCss == null && regexSet.value.cardCss != null) {
        imported.set.cardCss = regexSet.value.cardCss;
        imported.set.cardCssDialect = regexSet.value.cardCssDialect;
      }
      if (regexSet.value.format === "fengyue" && !imported.set.format) imported.set.format = "fengyue";
      // 開局呈現也不是規則檔的事：照作者現在選的
      imported.set.openingMode = openingMode.value;
      imported.set.permissions = regexSet.value.permissions;
      regexSet.value = imported.set;
      defaultChatPageForNew();
      // 魅魔島的檔帶著「第一句話」：開場白還是空的才幫他填，不蓋掉已經寫好的
      if (imported.welcome && !draft.value.roleWelcome.trim()) draft.value.roleWelcome = imported.welcome;
      // 整份太大這種掛在整份上的問題，匯入當下就講清楚多大、上限多少；
      // 不然要等到存檔失敗才知道，而且不知道差多少（2026-09-11 一份 1.18 MB 的檔）。
      const whole = validateRuleSet(imported.set).find((i) => !i.ruleId);
      if (cardCssOver.value) error.value = t("editor.cardCss.tooLong", { max: CARD_CSS_MAX_BYTES / 1024 });
      else if (whole) error.value = t("regex.importedButInvalid", { n: imported.set.rules.length, why: t(whole.key, whole.params ?? {}) });
      else if (skipped) error.value = t("regex.imported", { n: imported.set.rules.length }) + " " + skipped;
      else flash(t("regex.imported", { n: imported.set.rules.length }));
      track("card_import", { detail: "regex" });
    } catch {
      error.value = t("regex.importFailed");
    }
  })();
}

function exportRegex() {
  const file = ruleSetToExport(regexSet.value, draft.value.roleWelcome);
  download(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }), `${safeName()}-regex.json`);
  track("card_export", { detail: "regex" });
}

// ── 世界書 ────────────────────────────────────────────────────────


// ── 儲存 ──────────────────────────────────────────────────────────

const roleVisibility = ref("");
const legacyDraft=ref<DraftState|null>(null);
const legacyState=computed(()=>legacyAuthorStateKey(legacyDraft.value,roleVisibility.value));
async function refreshLegacyState(){if(visibilityEnabled.value||!roleId.value||isNew.value)return;try{const token=await session.accessToken();if(token)legacyDraft.value=await fetchDraftState(roleId.value,token,editorProvider.value);}catch{/* Status cannot grant visibility actions. */}}

const visibilityEnabled=useWorkVisibilityCapability();
const enrollment = ref<InstanceType<typeof EventEnrollment> | null>(null);
const eventLocked = computed(() => !!enrollment.value?.entered?.contentLocked);
async function createPrivateEntry() {
  newCardVisibility.value = "private";
  if (await save() !== "saved") return null;
  await nextTick();
  return roleId.value;
}
const visibilityControl = ref<InstanceType<typeof AuthorVisibility>|null>(null);
const workVisibility = ref<WorkVisibility|null>(null);
const visibilityBusy = ref(false);
const enrolling = ref(false);
const visibilityActor = computed(()=>String(session.profile?.identities.find(i=>i.provider===editorProvider.value)?.externalId??session.me?.accountNumId??''));
const editorVisibilityNotice = computed(()=>{const v=workVisibility.value;if(!v)return '';if(v.syncState!=='complete')return t(v.syncState==='unavailable'?'visibility.operation.unknown':'visibility.operation.updating');if(v.review==='pending'&&v.restriction==='none'&&enrollment.value?.entered?.heldApproval)return t(enrollment.value.entered.rehearsal?'events.mine.approved.trial':'events.mine.approved');if(!v.requiresReview&&v.access==='private'&&v.review==='none'&&v.restriction==='none')return v.everPublic&&!v.restorable?t(v.revisionState==='changed'?'visibility.state.reviewChanged':'visibility.state.reviewUnknown'):'';return t(visibilityStateKey(v,true),{note:v.reviewNote??'',reason:v.restrictionNote??''});});
const visibilityToken=()=>session.accessToken();
function visibilityChanged(value:WorkVisibility){workVisibility.value=value;}
async function focusCover(alert = true, serverRejected = false) {
  goto("basic");
  if (alert) coverAlerted.value = true;
  if (serverRejected) serverCoverRejected.value = true;
  await nextTick();
  const frame = document.querySelector<HTMLButtonElement>("[data-cover-field] .frame");
  frame?.scrollIntoView({block:"center",behavior:"smooth"});
  frame?.focus({preventScroll:true});
}
watch(() => draft.value.roleBackground, () => { coverAlerted.value = false; serverCoverRejected.value = false; });
const previewImagesMissing = computed(() => ![draft.value.roleBackground,draft.value.roleBackgroundLandscape,draft.value.roleShareImage].some(v=>v.trim()));
const publicationMissing = computed(() => [...new Set([...missing.value,...(serverCoverRejected.value ? ['roleBackground'] : []),...(serverTagsRejected.value ? ['presetTag'] : [])])]);
function jumpToMissing(target?: string) {
  const key = target ?? (missing.value.includes("roleName") ? "roleName" : (missing.value.includes("roleBackground") || serverCoverRejected.value) ? "roleBackground" : (missing.value.includes("presetTag") || serverTagsRejected.value) ? "presetTag" : missing.value.includes("roleDetailDesc") ? "roleDetailDesc" : "opening");
  if (key === "roleName") {
    goto("basic");
    void nextTick(() => {
      const input = document.querySelector<HTMLInputElement>("#f-name");
      input?.scrollIntoView({ block: "center", behavior: "smooth" });
      input?.focus();
    });
    return;
  }
  if (key === "roleBackground") { void focusCover(); return; }
  if (key === "presetTag") {
    void focusPresetTags({ prompt: true, ...(serverTagsRejected.value ? { serverRejected: true } : {}) });
    return;
  }
  if (key === "roleDetailDesc") {
    goto("persona");
    return;
  }
  goto("opening");
}
function visibilityMissing(reason?: "presetTag" | "roleBackground") {
  if (reason === "roleBackground") { void focusCover(true,true); return; }
  if (reason === "presetTag") {
    void focusPresetTags({ prompt: true, serverRejected: true });
    return;
  }
  jumpToMissing();
}


// A revert is a local edit until Save. Keep both the untouched editor snapshot
// and the approved baseline so later edits can be applied after the atomic save.
const copied = <T,>(value:T):T => JSON.parse(JSON.stringify(value));
function editorSnapshot(){return {draft:cloneDraft(draft.value),tags:tagsText.value,worldShown:worldShown.value,book:bookSnapshot(wb),members:(draft.value.world?.characters??[]).map(c=>bookSnapshot(memberBook(c))),rules:copied(regexSet.value)};}
type EditorSnapshot = ReturnType<typeof editorSnapshot>;
function applyEditorSnapshot(state:EditorSnapshot){
 draft.value=cloneDraft(state.draft);tagsText.value=state.tags;worldShown.value=state.worldShown;
 Object.assign(wb,{format:undefined},copied(state.book));regexSet.value=copied(state.rules);
 for(const [i,c] of (draft.value.world?.characters??[]).entries()) if(state.members[i])Object.assign(memberBook(c),{format:undefined},copied(state.members[i]));
 settleDisclosures();
}
// revision：上架版的開場網頁（大頁面只有大小與網址），預覽與重新整理後還原都靠它顯示上架版那一份；
// openingBefore：還原前的開場網頁檔案狀態，「復原」時放回去（不進本機草稿，重新整理後照上游讀）。
type RevisionOpening = Pick<AuthorAsset, "openingPage" | "openingPageBytes" | "openingPageUrl" | "openingPageExpired">;
const pendingRevert=ref<{version:ApprovedDraft;before:EditorSnapshot;preview:EditorSnapshot;committed:boolean;saveAttempted:boolean;revision?:RevisionOpening;openingBefore?:ReturnType<typeof openingFile.snapshot>}|null>(null);
const revisionOpening=(asset:AuthorAsset):RevisionOpening=>({openingPage:asset.openingPage,openingPageBytes:asset.openingPageBytes,openingPageUrl:asset.openingPageUrl,openingPageExpired:asset.openingPageExpired});
const recoveredRevert=ref(false);
let approvedDraftTimer:ReturnType<typeof setTimeout>|undefined;
function approvedLocalDraftKey(){
 return roleId.value&&visibilityActor.value&&!onCreatePage.value
  ? `hearthroom.draft.approved.${editorProvider.value}.${visibilityActor.value}.${roleId.value}` : null;
}
function storeApprovedLocalDraft(){
 if(loading.value||approvedRecoveryBlocked.value)return;
 const key=approvedLocalDraftKey();if(!key)return;
 try{
  const pending=pendingRevert.value;
  // Once a save starts, reload must read server truth rather than replay an
  // unconfirmed operation or stage frozen dependencies as an ordinary draft.
  if(!pending||pending.saveAttempted){localStorage.removeItem(key);return;}
  localStorage.setItem(key,JSON.stringify({version:pending.version,preview:pending.preview,state:editorSnapshot(),revision:pending.revision?{...pending.revision,openingPage:undefined}:undefined}));
 }catch{/* Match the existing draft cache when browser storage is unavailable. */}
}
function restoreApprovedLocalDraft(assetsReady:boolean){
 const key=approvedLocalDraftKey();if(!key)return;
 try{
  const raw=localStorage.getItem(key);if(!raw)return;
  const stored=JSON.parse(raw) as {version:ApprovedDraft;preview:EditorSnapshot;state:EditorSnapshot;revision?:RevisionOpening};
  if(!stored.version?.operationId||!stored.preview?.draft||!stored.state?.draft)throw new Error('Invalid draft cache');
  // Do not let cached success flags erase a failed source baseline. Preserve
  // the record for a full reload once the source and its dependencies recover.
  if(booksUnavailable.value||!assetsReady){approvedRecoveryBlocked.value=true;error.value=t('state.loadFailed');return;}
  const before=editorSnapshot();
  const openingBefore=openingFile.snapshot();
  applyEditorSnapshot(stored.state);
  pendingRevert.value={version:stored.version,before,preview:stored.preview,committed:false,saveAttempted:false,revision:stored.revision,openingBefore};
  // 上架版的大頁面不在本機草稿裡：照記下的大小與網址再顯示一次（門檻內的已經在文字框裡）
  if(stored.revision?.openingPageBytes&&!stored.state.rules.openingPage)void openingFile.showRevision(stored.revision);
  recoveredRevert.value=true;restoredDraft.value=true;
 }catch{try{localStorage.removeItem(key);}catch{/* Browser storage may be disabled. */}}
}
watch(()=>pendingRevert.value&&!pendingRevert.value.saveAttempted?editorSnapshot():null,()=>{
 clearTimeout(approvedDraftTimer);approvedDraftTimer=setTimeout(storeApprovedLocalDraft,400);
},{deep:true});
const restoreButton=ref<HTMLButtonElement|null>(null);
const undoButton=ref<HTMLButtonElement|null>(null);
const mayRevert=computed(()=>visibilityEnabled.value&&workVisibility.value?.syncState==='complete'&&workVisibility.value?.restriction==='none'&&workVisibility.value?.revisionState==='changed'&&workVisibility.value?.review!=='pending'&&workVisibility.value?.update!=='pending');
async function readEditorSnapshot(source:string,token:string){
 const book=useWorldbookDraft({untitled:()=>t('wb.entry.untitled'),fallbackName:()=>'',language:()=>draft.value.language});
 const [raw,asset]=await Promise.all([fetchRoleDetail(source,token),fetchAuthorAsset(source,token),book.loadBound(token,source)]);
 if(book.loadFailed)throw new Error(t('state.loadFailed'));
 const next=draftFromRoleDetail(raw,locale.value);
 next.coverSensitive=original.value?.coverSensitive ?? draft.value.coverSensitive;
 next.coverAlternate=original.value?.coverAlternate ?? draft.value.coverAlternate;
 const members=await Promise.all((next.world?.characters??[]).map(async c=>{
  const member=useWorldbookDraft({untitled:()=>t('wb.entry.untitled'),fallbackName:()=>c.name,language:()=>next.language});
  if(c.lorebookId)await member.load(token,c.lorebookId);
  if(member.loadFailed)throw new Error(t('state.loadFailed'));
  return bookSnapshot(member);
 }));
 return {state:{draft:next,tags:formatTags(next.roleTag),worldShown:Boolean(next.world),book:bookSnapshot(book),members,rules:ruleSetFromAuthorAsset(asset)} satisfies EditorSnapshot,assetVersion:asset.version,asset};
}
function revertReadError(err:unknown){
 const status=err instanceof ApiError?err.status:0;
 return t(status===401?'editor.revertSignIn':status===403?'editor.revertForbidden':status===409?'editor.revertChanged':status===503?'editor.revertUnavailable':'editor.revertFailed');
}
async function revertPublished(){
 if(!mayRevert.value||saving.value||loading.value||visibilityBusy.value||booksUnavailable.value)return;
 const ok=await confirmDialog({phraseWrap:true,title:t('editor.revertTitle'),message:t('editor.revertBody')+'\n\n'+t('editor.revertLibraryNote'),confirmText:t('editor.revertConfirm'),cancelText:t('editor.revertCancel'),focusCancel:true,onConfirm:async()=>{
  visibilityBusy.value=true;
  try{
   const token=await session.accessToken();if(!token)throw new ApiError(401,'');
   const version=await fetchApprovedDraft(roleId.value,token);
   const next=await readEditorSnapshot(version.approvedRoleId,token);
   const latest=await fetchApprovedDraft(roleId.value,token);
   if(latest.approvalRevision!==version.approvalRevision||latest.policyRevision!==version.policyRevision)throw new ApiError(409,'');
   const before=editorSnapshot();
   const openingBefore=openingFile.snapshot();
   applyEditorSnapshot(next.state);
   // 上架版的開場網頁照它自己的大小顯示（大的是檔案卡，門檻內沒內嵌的讀進文字框），不是留著草稿那份
   try{await openingFile.showRevision(next.asset);}catch(err){applyEditorSnapshot(before);openingFile.restore(openingBefore);throw err;}
   pendingRevert.value={version,before,preview:editorSnapshot(),committed:false,saveAttempted:false,revision:revisionOpening(next.asset),openingBefore};saved.value=false;
   recoveredRevert.value=false;storeApprovedLocalDraft();
  }catch(err){throw new Error(revertReadError(err));}finally{visibilityBusy.value=false;}
 }});
 if(ok){await nextTick();undoButton.value?.focus();}
}
async function undoPublished(){
 const pending=pendingRevert.value;if(!pending||recoveredRevert.value||pending.saveAttempted||saving.value)return;
 if((openingFile.dirty()||JSON.stringify(editorSnapshot())!==JSON.stringify(pending.preview))&&!(await confirmDialog({phraseWrap:true,title:t('editor.revertUndoTitle'),message:t('editor.revertUndoBody'),confirmText:t('editor.revertUndoConfirm'),cancelText:t('editor.revertUndoCancel'),focusCancel:true})))return;
 applyEditorSnapshot(pending.before);if(pending.openingBefore)openingFile.restore(pending.openingBefore);pendingRevert.value=null;
 storeApprovedLocalDraft();
 await nextTick();restoreButton.value?.focus();
}
async function commitPendingRevert(token:string){
 const pending=pendingRevert.value;if(!pending)return;
 if(!pending.committed){
  pending.saveAttempted=true;
  storeApprovedLocalDraft();
  try{await saveApprovedDraft(roleId.value,pending.version,token);pending.committed=true;}
  catch(err){if(err instanceof ApiError&&err.status>=400&&err.status<500){pending.saveAttempted=false;throw err;}throw new Error(t('editor.revertSaveUnknown'));}
 }
 const baseline=await readEditorSnapshot(roleId.value,token).catch(()=>{throw new Error(t('editor.revertSaveUnknown'));});
 const edited=editorSnapshot();
 const openingEdited=openingFile.dirty()||edited.rules.openingPage!==pending.preview.rules.openingPage;
 applyEditorSnapshot(baseline.state);original.value=cloneDraft(draft.value);regexOriginal.value=copied(regexSet.value);regexVersion.value=baseline.assetVersion;savedOpening.value=openingModeOf(regexSet.value);
 // 讀回還原後的上游版本，同時保留作者在預覽還原之後做的開場網頁改動。
 if(openingEdited)openingFile.adoptServer(baseline.asset);
 else openingFile.adopt(baseline.asset);
 for(const key of Object.keys(edited.draft) as (keyof RoleDraft)[]){
  if(JSON.stringify(edited.draft[key])!==JSON.stringify(pending.preview.draft[key]))Object.assign(draft.value,{[key]:copied(edited.draft[key])});
 }
 tagsText.value=edited.tags;worldShown.value=Boolean(draft.value.world);
 if(JSON.stringify(edited.rules)!==JSON.stringify(pending.preview.rules))regexSet.value=copied(edited.rules);
 mergeBookEdits(wb,pending.preview.book,edited.book);
 for(const c of draft.value.world?.characters??[]){
  const beforeIndex=pending.preview.draft.world?.characters.findIndex(member=>member.id===c.id)??-1;
  const editedIndex=edited.draft.world?.characters.findIndex(member=>member.id===c.id)??-1;
  const baselineIndex=baseline.state.draft.world?.characters.findIndex(member=>member.id===c.id)??-1;
  const was=pending.preview.members[beforeIndex],now=edited.members[editedIndex],base=baseline.state.members[baselineIndex];
  const book=memberBook(c);
  if(base)Object.assign(book,{format:undefined},copied(base));
  if(was&&now)mergeBookEdits(book,was,now);
  else if(now)Object.assign(book,{format:undefined},copied(now));
 }
 pendingRevert.value=null;
 recoveredRevert.value=false;restoredDraft.value=false;storeApprovedLocalDraft();
}

async function focusPresentation(section: "opening" | "display" | "advanced", keepFocus = false) {
  goto(section);
  if (keepFocus) return;
  await nextTick();
  if (section === "opening") await openingEditor.value?.focusPage();
  else if (section === "advanced") await cardStyleEditor.value?.focusCustom();
  else paneOf("display")?.querySelector<HTMLButtonElement>("[data-edit-display-rules]")?.focus();
}

function presentationSection(reason: string): "opening" | "display" | "advanced" | undefined {
  switch (reason) {
    case "openingPage":
    case "openingMode":
      return "opening";
    case "cardCss":
    case "cardCssDialect":
      return "advanced";
    case "emptyFind":
    case "ruleReplace":
    case "rulesTotal":
    case "ruleTargets":
    case "ruleCssDialect":
    case "cardFormat":
    case "mountLayer":
    case "pageMode":
      return "display";
    case "permissions":
      return "advanced";
  }
}

function validatePresentationBeforeSave(snapshot: RegexRuleSet | null, keepFocus: boolean): boolean {
  if (snapshot) {
    const clearPage = openingModeOf(snapshot) === "greeting" && savedOpening.value !== "greeting";
    // 只擋改過的頁面：上游存著、沒動的那份照樣可以跟其他欄位一起存。
    const pageChanged = openingFile.dirty() || (snapshot.openingPage ?? "") !== (regexOriginal.value.openingPage ?? "");
    if (!clearPage && pageChanged && openingFile.bytes() > openingPageMaxBytes()) {
      error.value = t("editor.openingPage.tooLong", { max: pageLimitMB(openingPageMaxBytes(), String(locale.value)) });
      void focusPresentation("opening", keepFocus);
      return false;
    }
    const issues = validateRuleSet(snapshot);
    if (issues.length) {
      regexSaveIssues.value = issues;
      error.value = t("editor.regex.invalid");
      void focusPresentation("display", keepFocus);
      return false;
    }
  }
  if (cardCssOver.value) {
    error.value = t("editor.cardCss.tooLong", { max: CARD_CSS_MAX_BYTES / 1024 });
    void focusPresentation("advanced", keepFocus);
    return false;
  }
  return true;
}

async function commitCoverSettings(source: string, token: string, sent: RoleDraft, file: File | null | undefined) {
  const provider = editorProvider.value;
  if (file !== undefined && (file === null || allowsCoverControls(sent.roleTag))) {
    try {
      await saveAlternateCover(source,token,provider,file);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'cover_alternate_invalid') throw new Error(t('coverAlternate.invalid'));
      throw new Error(t('coverAlternate.uploadFailed'));
    }
    savedAlternateHasImage.value = !!file;
    if (pendingAlternate.value === file) pendingAlternate.value = undefined;
  }
  const changed = coverFlagLoaded.value && (sent.coverSensitive !== (original.value?.coverSensitive ?? false)
    || !!sent.coverAlternate !== !!original.value?.coverAlternate);
  const saved = await registerCardIdentity(source,token,provider,changed ? sent.coverSensitive : undefined,changed ? !!sent.coverAlternate : undefined);
  if (draft.value.coverSensitive === sent.coverSensitive) draft.value.coverSensitive = saved.coverAuthorSensitive;
  if (draft.value.coverAlternate === sent.coverAlternate) draft.value.coverAlternate = saved.coverAlternateEnabled === true;
  sent.coverSensitive = saved.coverAuthorSensitive;
  sent.coverAlternate = saved.coverAlternateEnabled === true;
  coverFlagLoaded.value = typeof saved.coverAuthorSensitive === 'boolean';
  savedAlternateHasImage.value = saved.coverAlternateHasImage === true;
  return saved;
}

type SaveOutcome = "saved" | "invalid" | "entry-invalid" | "cancelled" | { failure: unknown };

async function saveCoverFlagOnly(): Promise<SaveOutcome> {
  const source = roleId.value;
  const originalDraft = original.value;
  if (!source || !originalDraft) return "cancelled";
  const sent = cloneDraft(draft.value);
  saving.value = true;
  error.value = "";
  saved.value = false;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    const result = await commitCoverSettings(source,token,sent,pendingAlternate.value);
    if (original.value !== originalDraft || roleId.value !== source) return "cancelled";
    cardNumber.value = result.num;
    reviewerCoverMark.value = result.coverReviewSensitive;
    original.value = { ...originalDraft, coverSensitive: sent.coverSensitive, coverAlternate: sent.coverAlternate };
    saved.value = true;
    flash(t("edit.saved"));
    return "saved";
  } catch (err) {
    error.value = err instanceof Error ? err.message : t('state.saveFailed');
    return { failure: err };
  } finally {
    saving.value = false;
  }
}

async function saveFromEntries(done: boolean): Promise<EntryDialogSaveResult> {
  if (pendingImages.value.size > 0) {
    return { phase: "failed", message: t("editor.image.pending"), returnToForm: true };
  }
  if (saving.value || loading.value || visibilityBusy.value) {
    return { phase: "failed", message: t(saving.value ? "edit.saving" : "state.loading") };
  }
  if (done && !dirty.value) return { phase: "saved" };
  // Keep the form's validation and writes shared with the page's Save button.
  const outcome = await save(true);
  if (outcome === "saved" || outcome === "cancelled") return { phase: outcome };
  const failure = typeof outcome === "object" ? outcome.failure : undefined;
  const suffix = failure instanceof ApiError && failure.code ? ` (${failure.code})` : "";
  const message = suffix && error.value.endsWith(suffix) ? error.value.slice(0, -suffix.length) : error.value;
  return {
    phase: "failed",
    message: message || t("editor.revertSaveUnknown"),
    retryable: typeof outcome === "object" && !!message,
    returnToForm: outcome === "invalid",
  };
}

async function save(keepFocus = false): Promise<SaveOutcome> {
  if (eventLocked.value) { error.value = t("events.error.event_content_locked"); return "invalid"; }
  if (pendingImages.value.size > 0) return "cancelled";
  if (saving.value || loading.value || visibilityBusy.value) return "cancelled";
  if (initializationFailed.value) { error.value = t("state.loadFailed"); return "invalid"; }
  if (!isNew.value && coverFlagDirty.value && !otherEdits.value && original.value) {
    return saveCoverFlagOnly();
  }
  if (booksUnavailable.value) { error.value = t("state.loadFailed"); return "invalid"; }
  if (replyDefaultsEditor.value && !replyDefaultsEditor.value.validate()) {
    error.value = replyDefaultsEditor.value.errorMessage();
    replyBlocked.value = true;
    goto("advanced");
    return "invalid";
  }
  replyBlocked.value = false;
  regexSaveIssues.value = [];
  // 文件、開場與版面資產分開保存。先攔下已知的問題，避免留下未完成的卡。
  let regexSnapshot = can("regex") && presentationDirty.value ? copied(regexSet.value) : null;
  let regexSnapshotVersion = regexVersion.value;
  if (!validatePresentationBeforeSave(regexSnapshot, keepFocus)) return "invalid";
  gameBadImage.value = null;
  const gameCheck = gameWrite();
  gameTagsAlert.value = gameCheck === "invalid";
  if (gameTagsAlert.value) {
    section.value = "publish";
    error.value = t("games.tags.genre.err");
    if (!keepFocus) void nextTick(() => paneOf("publish")?.querySelector<HTMLElement>("[data-game-genres] button.btn")?.focus());
    return "invalid";
  }
  if (!draft.value.roleName.trim()) {
    section.value = "basic";
    error.value = t("editor.needName");
    return "invalid";
  }
  // 條目超長在送出前就攔下並點名：計數器只是變紅、不擋輸入，上游會整段拒收，
  // 而拒收訊息是英文散句，作者看不懂就重新整理——那條沒存過的條目就這樣「蒸發」了。
  const entryMax = entryContentMax(draft.value.language);
  const oversize = wb.entries.find((e) => [...e.content].length > entryMax);
  if (oversize) {
    section.value = "worldbook";
    error.value = t("editor.worldbook.entryTooLong", { name: oversize.name.trim() || oversize.keywords[0] || t("wb.entry.untitled"), max: entryMax });
    return "entry-invalid";
  }
  // 欄位超過語區上限也一樣先攔：計數器變紅不擋輸入，上游會拒收，而且之前拒收訊息是
  // 「服務暫時無法回應 (jailbreak_too_long)」——作者以為伺服器壞了（2026-09-11）。
  // 切到開場網頁時開場白存檔就移除，不擋它的長度（欄位也藏起來了，點名它作者找不到）
  const welcomeGoes = openingMode.value === "page" && savedOpening.value !== "page";
  const overLimit = FIELD_LIMIT_KEYS.find(([field]) => !(field === "roleWelcome" && welcomeGoes) && [...draft.value[field]].length > limits.value[field]);
  if (overLimit) {
    section.value = overLimit[2];
    error.value = t("editor.fieldTooLong", { label: t(overLimit[1]), n: [...draft.value[overLimit[0]]].length, max: limits.value[overLimit[0]] });
    return "invalid";
  }
  const worldIssue = worldProblem(draft.value.world);
  if (worldIssue) {
    section.value = "world";
    const n = worldIssue.index + 1;
    error.value = worldIssue.reason === "name" ? t("editor.world.needName", { n })
      : worldIssue.reason === "tooMany" ? t("editor.world.tooMany", { max: WORLD_LIMITS.characters })
      : t("editor.world.tooLong", { n, field: t(worldIssue.reason === "profile" ? "editor.world.char.profile" : "editor.world.char.description") });
    return "invalid";
  }
  // 變數骨架解不開、或超過上限：上游會整份拒收，先在本地點名（只看改過的，沒動的照上游存的那份）
  const stateIssue = !draft.value.world && stateChanged(draft.value, original.value) ? stateProblem(draft.value.state) : null;
  if (stateIssue) {
    section.value = "advanced";
    stateOpen.value = true;
    stateBlocked.value = true;
    error.value = t(`editor.state.reject.${stateIssue}`, stateLimitParams());
    return "invalid";
  }
  let wasNew = isNew.value;
  let documentSaved = false;
  let presentationRejection: ApiError | undefined;
  saving.value = true;
  error.value = "";
  saved.value = false;
  try {
    const token = await session.accessToken();
    if (!token) {
      if (!keepFocus) throw new Error(t("auth.expired"));
      error.value = t("auth.expired");
      return "invalid";
    }

    if (pendingRegexRead.value) {
      if (!(await recoverPendingRegex(token))) throw new Error(t("state.loadFailed"));
    }
    if (pendingRegexWrite.value && !(await reconcilePendingRegexWrite(token))) throw new Error(t("state.loadFailed"));
    await reconcilePendingOpeningWrite(token);
    await reconcileCompletedProvision(token);
    wasNew = isNew.value;
    let targetRoleId = roleId.value;
    const review = targetRoleId && !wasNew
      ? await beginCardEdit(targetRoleId, token, editorProvider.value)
      : {resubmit:false};
    await commitPendingRevert(token);
    regexSnapshot=can("regex")&&presentationDirty.value?copied(regexSet.value):null;
    const gameSent = gameWrite();
    if (gameSent === "invalid") throw new Error(t("games.tags.genre.err"));
    regexSnapshotVersion=regexVersion.value;
    if (!validatePresentationBeforeSave(regexSnapshot, keepFocus)) return "invalid";
    const mode = regexSnapshot ? openingModeOf(regexSnapshot) : openingMode.value;
    const clearGreeting = mode === "page" && savedOpening.value !== "page";
    const clearPage = mode === "greeting" && savedOpening.value !== "greeting";
    const pageBeforeClearing = regexSnapshot?.openingPage;
    if (clearPage && regexSnapshot) delete regexSnapshot.openingPage;
    reviewRetry.value = false;
    ratingNeeded.value = false;
    if (review.ratingAnswers && !ratingAnswers.value) ratingAnswers.value = usable(review.ratingAnswers);
    if (!wasNew) {
      ratingFloor.value = "ratingFloor" in review && isRating(review.ratingFloor) ? review.ratingFloor : null;
      ratingLock.value = "ratingLock" in review && isRatingLock(review.ratingLock) ? review.ratingLock : null;
    }
    reviewResubmitted.value = !!review.resubmit;
    if (!targetRoleId) {
      targetRoleId = await ensureCardDraft(token);
      if (pendingCreate.value?.completionAttempted) throw new Error(t("editor.image.pageOutdated"));
      track("card_create", { subject: targetRoleId });
    }

    // 開場網頁超過 512 KB 先用原始上傳送出（卡內顯示進度、可取消；失敗原本的頁面不變），
    // 拿到新版本再送其餘的作者資產，那份 JSON 裡的 openingPage 是空字串＝不變。
    let assetSent: RegexRuleSet | null = regexSnapshot;
    let openingPlan: OpeningSavePlan | null = null;
    if (regexSnapshot) {
      openingPlan = await openingFile.planSave({ text: regexSnapshot.openingPage ?? "", original: regexOriginal.value.openingPage ?? "", dropPage: clearPage });
      if (openingPlan.upload) {
        pendingOpeningWrite = { roleId: targetRoleId, page: openingPlan.upload, version: regexSnapshotVersion, text: regexSnapshot.openingPage };
        try {
          const uploaded = await openingFile.upload(targetRoleId, openingPlan.upload, regexSnapshotVersion, token);
          regexVersion.value = uploaded.version;
          regexSnapshotVersion = uploaded.version;
          pendingOpeningWrite = null;
        } catch (err) {
          if (err instanceof ApiError && err.status >= 400 && err.status < 500) pendingOpeningWrite = null;
          throw err;
        }
        // 頁面已經存上去：後面失敗重試時不要再傳一次
        if (regexSnapshot.openingPage) regexOriginal.value = { ...regexOriginal.value, openingPage: regexSnapshot.openingPage };
      }
      assetSent = { ...regexSnapshot };
      if (openingPlan.json) assetSent.openingPage = openingPlan.json;
      else delete assetSent.openingPage;
    }

    // 送出的是此刻的快照。存檔期間草稿還可能在變（匯入的立繪要先上傳、傳完才填進頭像那格），
    // 存完拿快照當「上次存的內容」，中途進來的改動才會留在未儲存狀態、下次存得到；
    // 用當下的草稿當基準，那張頭像就會靜默消失（2026-09-15 匯入 V3 範例卡時發生）。
    const sent = cloneDraft(draft.value);
    const alternateFile = pendingAlternate.value;
    // 用預檢時的開局模式；等待建卡期間切換的模式留給下次儲存。
    const welcomeBeforeClearing = sent.roleWelcome;
    const alternatesBeforeClearing = JSON.stringify(sent.alternates);
    if (clearGreeting) { sent.roleWelcome = ""; sent.alternates = []; }
    const fields = documentPatch(sent, original.value);
    if (wasNew) fields.language = sent.language;
    if (hasAnyField(fields)) {
      await patchRoleDocument(targetRoleId, fields, token);
      documentSaved = true;
      for (const axis of ["style", "perspective"] as const) {
        const sentValue = sent.responseDefaults[axis];
        const savedValue = fields.responseDefaults?.[axis];
        if (!savedValue || savedValue === sentValue) continue;
        sent.responseDefaults[axis] = savedValue;
        // Preserve any different choice made while the document was saving.
        if (draft.value.responseDefaults[axis] === sentValue) draft.value.responseDefaults[axis] = savedValue;
      }
    }

    // 作者資產（含開局呈現與網頁內容）先存：開場白留空時，上游要先看到開場網頁、首屏網頁或開場選項才收。
    try {
      await saveRegex(token, targetRoleId, assetSent, regexSnapshotVersion, { savedAs: regexSnapshot ?? undefined, clear: openingPlan?.clear, game: gameSent });
    } catch (err) {
      if (err instanceof ApiError && err.code === "validate_reject") presentationRejection = err;
      const badSrc = err instanceof ApiError && err.reason.startsWith("promoImage") && err.index !== undefined && gameSent ? gameSent.game?.promoImages?.[err.index] : undefined;
      if (badSrc) gameBadImage.value = { src: badSrc, message: err instanceof Error ? err.message : "" };
      if (err instanceof ApiError && (err.reason === "gameTags" || err.reason === "gameTagsRequired")) gameTagsAlert.value = true;
      throw err;
    }

    if (welcomeChanged(sent, original.value) && (sent.roleWelcome.trim() || playerSpeaksFirst(sent, { openingPage: openingPagePresence((regexSnapshot ?? regexSet.value).openingPage), openingMode: mode }))) {
      await patchRoleWelcome(
        targetRoleId,
        {
          roleWelcome: sent.roleWelcome,
          alternates: sent.alternates.filter((a) => a.trim()),
          prologue: sent.prologue.filter((p) => p.trim()),
        },
        token,
      );
    }

    if (can("worldbook")) await wb.save(token, { bindRoleId: targetRoleId });
    // 角色的私有世界書先存，拿到 id 才寫進成員；再整包寫入或移除成員。
    // 注意：sent 是快照，書的 id 要同時寫回快照與現行草稿，兩邊才對得上。
    if (draft.value.world && sent.world) {
      for (const [i, c] of draft.value.world.characters.entries()) {
        const id = await memberBook(c).save(token);
        c.lorebookId = id || memberBook(c).id;
        if (sent.world.characters[i]) sent.world.characters[i].lorebookId = c.lorebookId;
      }
    }
    if (worldChanged(sent, original.value)) {
      if (sent.world) await putRoleWorld(targetRoleId, worldPayload(sent.world), token);
      else if (original.value?.world) await deleteRoleWorld(targetRoleId, token);
    }
    // 卡片變數整包寫入或移除；被拒時把導覽帶到這一區，錯誤句子由 putRoleState 依原因翻好
    if (!sent.world && stateChanged(sent, original.value)) {
      try {
        if (!stateEmpty(sent.state)) await putRoleState(targetRoleId, statePayload(sent.state!), token);
        else if (original.value?.state) await deleteRoleState(targetRoleId, token);
      } catch (err) {
        section.value = "advanced";
        stateOpen.value = true;
        stateBlocked.value = true;
        throw err;
      }
    }

    // Editing cancels this submission. Only the explicit public flow may submit again.
    if (review.resubmit) { reviewRetry.value=false; reviewResubmitted.value=true; }

    if (wasNew) {
      if (!pendingCreate.value) throw new Error(t("editor.image.pageOutdated"));
      pendingCreate.value.completionAttempted = true;
      setProvisionReceipt(pendingCreate.value);
      await storeDraft();
      await completeRoleProvision(targetRoleId, { roleName: sent.roleName.trim(), language: sent.language, visibility: newCardVisibility.value }, token);
    }
    const registered = await commitCoverSettings(targetRoleId,token,sent,alternateFile);
    cardNumber.value = registered.num;
    reviewerCoverMark.value = registered.coverReviewSensitive === true;
    if (openingMode.value === mode) {
      if (clearGreeting && draft.value.roleWelcome === welcomeBeforeClearing) draft.value.roleWelcome = "";
      if (clearGreeting && JSON.stringify(draft.value.alternates) === alternatesBeforeClearing) draft.value.alternates = [];
      if (clearPage && regexSnapshot && regexSet.value.openingPage === pageBeforeClearing) delete regexSet.value.openingPage;
      if (clearPage) openingFile.reset();
    }
    savedOpening.value = mode;
    creationPending.value = false;
    original.value = sent;
    await clearProvisionCompletion();
    pendingCreate.value = null;
    saved.value = true;
    restoredDraft.value = false;
    setProvisionReceipt(null);
    if (onCreatePage.value) await clearCreateDraft();
    flash(t("edit.saved"));
    track("card_edit", { subject: targetRoleId });
    void loadValidation();
    void visibilityControl.value?.reload();
    void refreshLegacyState();

    // 建立完成後把網址換成編輯頁：重新整理不該回到一張空表單。
    //
    // 只改網址、不走 router.replace：換路由會把這個元件整個重掛，畫面閃一下骨架、剛出現的
    // 「已儲存」也跟著消失，還要再向上游讀一次剛寫進去的東西。而且 replace 在 saving 期間
    // 會被上面那個離開守衛擋掉（它在儲存中一律不放行），等於什麼都沒發生——之前就是這樣。
    //
    // 判斷用「網址還停在 /create」而不是 wasNew：上一次儲存若在建卡之後、寫世界書時失敗，roleId 已經有了，
    // 重試時 wasNew 是 false，網址卻還是 /create，不換的話重新整理照樣回到空表單。
    if (cardNumber.value) {
      window.history.replaceState(window.history.state, "", platformPath(lp(`/cards/${cardNumber.value}/edit`),editorProvider.value));
    }
    return "saved";
  } catch (err) {
    // 作者取消了開場網頁的上傳：不是失敗，不顯示錯誤；建好的新卡照樣記進本機草稿。
    if (isAbortError(err)) {
      if (wasNew && roleId.value) storeDraft();
      return "cancelled";
    }
    track(wasNew ? "card_create" : "card_edit", { ok: false });
    const why = err instanceof Error ? err.message : t("state.saveFailed");
    // 連線中斷時瀏覽器只給英文原文（2026-12-20 作者建卡看到「Failed to fetch」），換成看得懂、知道下一步的句子。
    const dropped = isConnectionFailure(err);
    if (wasNew && roleId.value) {
      // 卡建好了、內容沒存進去：講清楚，並把卡的編號記進本機草稿，重開頁面再存也是同一張。
      storeDraft();
      error.value = dropped ? t("editor.createdButConnectionLost")
        : t(presentationRejection && documentSaved ? "editor.createdButPresentationRejected" : "editor.createdButNotSaved", { why });
    } else if (dropped) error.value = t("editor.saveConnectionLost");
    else error.value = pendingRevert.value?.saveAttempted && why === t('editor.revertSaveUnknown') ? '' : why;
    const rejectedSection = presentationRejection && presentationSection(presentationRejection.reason);
    if (rejectedSection) void focusPresentation(rejectedSection, keepFocus);
    // 宣傳圖被拒：回到發布分區的投稿區，那張圖已標紅；焦點放在它的排序鈕上
    else if (gameBadImage.value !== null || gameTagsAlert.value) {
      goto("publish");
      if (!keepFocus) void nextTick(() => paneOf("publish")?.querySelector<HTMLElement>(gameTagsAlert.value ? "[data-game-genres] button.btn" : "[data-game-promo] .pt--bad button:not(:disabled)")?.focus());
    }
    return { failure: err };
  } finally {
    saving.value = false;
  }
}

// ── 刪除 ──────────────────────────────────────────────────────────

/**
 * 刪掉這張卡。不可逆，所以要作者把角色名稱照打一遍才准按。
 * 刪除前重讀公開期限與收回金額；Provider 確認刪除與全額收回後，Worker 才撤下榜單。
 */
async function finishDeletion(source:string,credits:number,token:string){
 await deleteRole(source,token,credits);track('card_delete',{subject:source});deleted.value=true;saving.value=false;
 await router.push({path:lp('/mine'),query:{fresh:'1'}});
}
async function resumeDeletion(token:string):Promise<boolean>{
 const {deletion}=await fetchCardDeletion(String(route.params.roleId??roleId.value),token);
 if(!deletion)return false;await finishDeletion(deletion.sourceRoleId,deletion.rewardRecoveryCredits,token);return true;
}
async function remove() {
 if(isNew.value||saving.value)return;
 saving.value=true;error.value='';deletionError.value='';
 try{
  const token=await session.accessToken();if(!token)throw new Error(t('auth.expired'));
  if(await resumeDeletion(token))return;
  const latest=await fetchWorkVisibility(roleId.value,token,editorProvider.value);
  if(!latest.workVisibility)throw new Error(t('visibility.loadFailed'));
  workVisibility.value=latest.workVisibility;
  const reward=latest.workVisibility.rewardRetention;
  const name=draft.value.roleName.trim()||roleId.value;
  const ok=await confirmDialog({title:t(reward?'rewardRetention.delete.title':'editor.delete.confirmTitle',{name}),
   message:t('editor.delete.confirmMessage')+(reward?'\n\n'+retentionText('delete.reward',reward)+'\n'+retentionText('delete.later',reward):''),
   requireText:name,confirmText:t(reward?'rewardRetention.delete.confirm':'editor.delete.confirm'),
   ...(reward?{cancelText:t('rewardRetention.delete.keep')}:{}),danger:true});
  if(!ok)return;
  await finishDeletion(roleId.value,reward?.recoveryCredits??0,token);
 }catch(err){
  deletionError.value=err instanceof Error?err.message:t('state.actionFailed');
  await nextTick();
  // Keep the failure beside its action, after the confirmation has restored focus.
  // Immediate scrolling also works when a long editor or reduced motion is in use.
  deletionErrorNotice.value?.focus({preventScroll:true});
  deletionErrorNotice.value?.scrollIntoView({block:'center',behavior:'instant'});
 }
 finally{saving.value=false;}
}

// ── 送審 ──────────────────────────────────────────────────────────

/** 填或改分級問卷；已建立的卡順手存成草稿，下次送審直接帶出來。 */
async function editRating(): Promise<RatingAnswers | null> {
  const source = roleId.value;
  const provider = editorProvider.value;
  const actor = session.me?.accountNumId;
  const valid = () => roleId.value === source && editorProvider.value === provider && session.me?.accountNumId === actor;
  ratingSaveError.value = "";
  const answers = await askRating(ratingAnswers.value, ratingFloor.value, ratingLock.value);
  if (!answers || !valid()) return null;
  try {
    const token = await session.accessToken();
    if (!valid()) return null;
    if (!token) throw new Error(t("auth.expired"));
    const stored = await saveRatingDraft(source, answers, token, provider);
    if (!valid()) return null;
    ratingAnswers.value = usable(stored.answers);
    ratingFloor.value = stored.ratingFloor;
    ratingLock.value = stored.ratingLock;
    return answers;
  } catch (err) {
    if (!valid()) return null;
    if (err instanceof ApiError && err.code === R18_LOCK_ERROR && isRatingLock(err.reason)) ratingLock.value = err.reason;
    ratingSaveError.value = err instanceof Error ? err.message : t("state.actionFailed");
    return null;
  }
}

async function publish(expected:WorkVisibility) {
  if (!canPublish.value || saving.value || !expected.actions.some(a=>a==='submit_review'||a==='submit_update')) return;
  const source=roleId.value,provider=editorProvider.value,actor=session.me?.accountNumId;
  const valid=()=>roleId.value===source&&editorProvider.value===provider&&session.me?.accountNumId===actor;
  const rated=await editRating();if(!rated||!valid())return;
  // 公開過的卡不能參賽，不問；不必問時這一步沒有畫面也沒有請求
  const choice=expected.everPublic?{eventId:null}:await askEvent(source,{provider,access:expected.access,waiting:on=>{saving.value=on;}});if(!choice||!valid())return;
  const entry=eventSubmission(choice,source,expected);
  const options = {
    title: t("mine.consent.title"), message: t("workspace.reviewConsent"),
    confirmText: t("mine.consent.confirm"),
    // 打作品名去 Wikidata 找候選，點了就對上編號；找不到照打，當自由文字
    field: { label: t("editor.fandom.label"), placeholder: t("editor.fandom.placeholder"), hint: t("editor.fandom.hint"), maxlength: 60, initial: cardFandom.value, initialId: cardFandomId.value || undefined, lookup: (q:string) => fetchFandomLookup(q) },
    ...entry.confirm,
  };
  let missingPresetTag=false,missingCover=false;
  const send=async(answer:{text:string;id?:string;update?:import('../../../shared/card-update').UpdateIntent})=>{
    if(!valid())return;saving.value=true;error.value='';quotaDeviceBlocked.value=false;
    try{
      const token=await session.accessToken();if(!valid())return;
      if(!token)throw new Error(t('auth.expired'));
      if(expected.everPublic)await registerCard(source,token,rated,[],provider,answer.text,answer.id,expected,answer.update);
      else await entry.send(token,bound=>registerCard(source,token,rated,[],provider,answer.text,answer.id,bound??expected));
    }catch(e){
      if(valid()&&e instanceof ApiError&&e.code==='cover_required'){missingCover=true;return;}
      if(valid()&&e instanceof ApiError&&e.code==='preset_tag_required'){missingPresetTag=true;return;}
      if(valid()&&e instanceof ApiError&&e.code==='review_length_insufficient')error.value=e.message;
      if(valid()&&e instanceof ApiError&&e.code===R18_LOCK_ERROR&&isRatingLock(e.reason))ratingLock.value=e.reason;
      throw e;
    }finally{if(valid())saving.value=false;}
  };
  try{
    if(expected.everPublic){
      const ok=await confirmPublication({...options,confirmText:t('cardUpdate.update.submit'),cancelText:t('cardUpdate.update.back'),valid,
        publication:{key:`${provider}:${actor}:${source}:${expected.approvalRevision}`,nextMajorUpdateAt:expected.nextMajorUpdateAt,updateCooldownExempt:expected.updateCooldownExempt,
          reloadEligibility:async()=>{const token=await session.accessToken();if(!token||!valid())throw new Error(t('auth.expired'));const state=await fetchWorkVisibility(source,token,provider);if(!valid()||typeof state.workVisibility?.nextMajorUpdateAt!=='number')throw new Error(t('state.actionFailed'));return {nextMajorUpdateAt:state.workVisibility.nextMajorUpdateAt,updateCooldownExempt:state.workVisibility.updateCooldownExempt};}},onConfirm:send});
      if(missingCover){if(valid())await focusCover(true,true);return;}
      if(missingPresetTag){if(valid())await focusPresetTags({prompt:true,serverRejected:true});return;}
      if(!ok||!valid())return;
    }else{
      const answer=await confirmForm({...options,cancelText:t('cardUpdate.update.back'),valid,onConfirm:send});
      if(entry.unfinished&&valid()){error.value=entry.message(error.value);await visibilityControl.value?.reload();}
      if(missingCover){if(valid())await focusCover(true,true);return;}
      if(missingPresetTag){if(valid())await focusPresetTags({prompt:true,serverRejected:true});return;}
      if(!answer||!valid())return;
    }
    if(valid())await router.push(lp('/mine?fresh=1'));
  }catch(err){
    if(!valid())return;
    const deviceBlocked=err instanceof ApiError&&err.code==='weekly_quota_exceeded'&&err.reason==='device_shared';
    quotaDeviceBlocked.value=deviceBlocked;
    error.value=deviceBlocked?t('mine.quota.exceededDevice')
      :err instanceof ApiError&&err.code==='weekly_quota_exceeded'?t('mine.quota.exceeded')
      :err instanceof ApiError&&(err.code==='fandom_lookup_failed'||err.code==='fandom_not_found')?t('mine.fandomLookupFailed')
      :err instanceof ApiError&&err.code==='card_too_large_for_review'?t('mine.tooLargeForReview')
      :err instanceof ApiError&&err.code==='rating_version_outdated'?t('error.ratingOutdated')
      :err instanceof Error?err.message:t('state.saveFailed');
  }
}

// ── 匯入 / 匯出 ────────────────────────────────────────────────────

/** 匯入主背景；沒有主背景的 PNG 卡使用內嵌圖片。 */
function adoptImage(image: Blob) {
  const ext = image.type === "image/jpeg" ? "jpg" : image.type === "image/webp" ? "webp" : image.type === "image/gif" ? "gif" : "png";
  importedPortrait.value = new File([image], `card.${ext}`, { type: image.type || "image/png" });
}

function applyImport(result: ImportResult) {
  const mmd = result.spec === "mmd";
  if (mmd) {
    const { roleName, roleDetailDesc, roleWelcome } = result.draft;
    if (roleName) draft.value.roleName = roleName;
    if (draft.value.roleName.trim() && error.value === t("editor.needName")) error.value = "";
    if (roleDetailDesc) draft.value.roleDetailDesc = roleDetailDesc;
    if (roleWelcome.trim()) draft.value.roleWelcome = roleWelcome;
  } else {
    draft.value = { ...result.draft, language: draft.value.language };
    tagsText.value = formatTags(draft.value.roleTag);
  }
  track("card_import", {
    detail: result.spec === "mmd" || result.spec === "fengyue" || result.spec === "rili" ? result.spec : result.image ? "png" : "json",
  });
  if (result.worldbook) void importBook(wb, { name: result.worldbook.name || draft.value.roleName, entries: result.worldbook.entries, format: result.worldbook.format });
  const portrait = result.background ?? result.image;
  if (portrait) void adoptImage(portrait);
  const keepOpeningPage = mmd && !result.regex?.openingPage?.trim();
  if (!keepOpeningPage) openingFile.reset();
  if (result.regex) {
    // 匯入的卡帶著超過編輯門檻的開場網頁：收成待存的檔案，不放進文字框。
    // 拿掉的是副本上的：匯入面板還留著原本那份，再按一次套用照樣有開場網頁。
    const regex = { ...result.regex };
    if (mmd) {
      if (!regex.rules.length) {
        regex.rules = regexSet.value.rules;
        regex.pageMode ??= regexSet.value.pageMode;
        regex.format ??= regexSet.value.format;
      }
      if (!regex.cardCss?.trim()) {
        regex.cardCss = regexSet.value.cardCss;
        regex.cardCssDialect = regexSet.value.cardCssDialect;
      }
      if (!regex.statusbar.trim()) regex.statusbar = regexSet.value.statusbar;
      if (!result.mmd?.mountDepthProvided) {
        regex.lowered = regexSet.value.lowered;
        regex.mountLayer = regexSet.value.mountLayer;
      }
    }
    regex.pageMode ??= "classic";
    regex.permissions = regexSet.value.permissions;
    if (keepOpeningPage) {
      regex.openingPage = regexSet.value.openingPage;
      regex.openingMode = openingMode.value;
    }
    if (!keepOpeningPage && regex.openingPage && openingFile.importText(regex.openingPage)) delete regex.openingPage;
    regexSet.value = regex;
  } else if (result.spec === "fengyue" || result.spec === "rili") {
    // 風月與日里卡都是新的網頁玩法，沒有舊版聊天頁要相容；同時清掉上一份草稿殘留的規則、首屏與樣式
    regexSet.value = {
      ...emptyRuleSet(),
      pageMode: "sandbox",
      format: "fengyue",
      permissions: regexSet.value.permissions,
    };
  } else if (!mmd) {
    // 酒館未帶規則時沿用編輯器既有的顯示規則與樣式，只把聊天頁切回傳統頁
    regexSet.value.pageMode = "classic";
  }
  // 風月與日里卡以開場網頁開局：歸開場網頁；其他照開場白（owner 2026-11-10）
  if (!keepOpeningPage) {
    regexSet.value.openingMode =
      result.spec === "fengyue" || result.spec === "rili" || regexSet.value.format === "fengyue" ? "page" : "greeting";
    savedOpening.value = openingMode.value;
  }
  tagsPrompted.value = false;
  serverTagsRejected.value = false;
  defaultChatPageForNew();
  settleDisclosures();
  goto("basic");
}

const download = downloadBlob;
const safeName = () => safeFileName(draft.value.roleName, "card");

/**
 * 匯出成酒館卡。
 *
 * 優先走 PNG：那是這個生態的通用載體，拖進任何客戶端都認得。直圖取不到（作者根本沒設、
 * 或代抓失敗）就退回 JSON，而不是報錯——作者要的是那份設定，不是那張圖。
 */
async function exportCard(format: "png" | "json") {
  error.value = "";
  const card = draftToTavern(draft.value, wb.entries.filter((e) => e.content.trim()), { regex: regexSet.value });
  if (format === "json") {
    download(new Blob([JSON.stringify(card, null, 2)], { type: "application/json" }), `${safeName()}.json`);
    track("card_export", { detail: "json" });
    return;
  }
  try {
    if (!draft.value.roleBackground) throw new Error("no_portrait");
    // 直圖在上游的圖片主機上、沒開 CORS：經本站代抓，不然這裡永遠退回 JSON
    const res = await fetch(imageFetchUrl(draft.value.roleBackground, window.location.origin));
    if (!res.ok) throw new Error("fetch_failed");
    const png = embedIntoPng(await imageToPng(new Uint8Array(await res.arrayBuffer())), card);
    // slice() 是為了拿到一塊剛好這麼大、型別上也確定是 ArrayBuffer 的緩衝區：
    // 直接餵 .buffer 會依賴「輸出永遠不是 subarray」這個外部不變式，卡片大小的一次複製不值得賭。
    download(new Blob([png.slice().buffer], { type: "image/png" }), `${safeName()}.png`);
    track("card_export", { detail: "png" });
  } catch {
    download(new Blob([JSON.stringify(card, null, 2)], { type: "application/json" }), `${safeName()}.json`);
    error.value = t("export.pngFallback");
    track("card_export", { detail: "png", ok: false });
  }
}
</script>

<template>

  <div class="page editor layout" :style="layoutStyle">
    <header v-if="!phone || loading" class="head">
      <div class="head__text">
        <p class="eyebrow">{{ $t("mine.eyebrow") }}</p>
        <h1 class="display">{{ isNew ? $t("editor.title.new") : $t("editor.title.edit") }}</h1>
        <p v-if="isNew||workVisibility?.access==='public'" class="muted lede">{{ isNew?$t('editor.lede.new'):$t('workspace.editHint') }}</p>
      </div>
      <AuthorResources v-if="!loading" where="editor" class="head__res" />
    </header>

    <div v-if="loading" class="ghosts" aria-hidden="true">
      <div class="ghost" style="height: 40px" />
      <div class="ghost" style="height: 120px" />
      <div class="ghost" style="height: 260px" />
    </div>

    <template v-else>
      <!-- 手機：分區籤搬進表單捲動區、排在標題與送審字數下面，黏在頂端；標題捲走後只剩它（ui.md §2.1） -->
      <Teleport to="#editor-phone-nav" :disabled="!phone" defer>
      <div class="topbar">
        <!-- 左：分區導覽。紅點＝缺必填；勾＝已經有內容 -->
        <nav class="side" :aria-label="$t('editor.sections')">
          <button
            v-for="key in sections"
            :key="key"
            type="button"
            class="side__item"
            :class="{ 'side__item--on': section === key }"
            :aria-current="section === key ? 'true' : undefined"
            @click="goto(key)"
          >
            <span class="side__label">{{ $t(`editor.section.${key}`) }}</span>
            <span v-if="key === 'world'" class="exp-tag">{{ $t("editor.experimental") }}</span>
            <!-- 世界書條目數：一本六十條跟一本三條在導覽上就看得出來 -->
            <span v-if="key === 'worldbook' && wb.entries.length" class="side__n">{{ wb.entries.length }}</span>
            <!-- 進階：開了卡片變數時標一個小字，作者知道裡面有東西 -->
            <span v-if="key === 'advanced' && (stateUsed || cardCssUsed)" class="side__tag">{{ stateUsed && cardCssUsed ? $t('editor.cardCss.navBoth') : cardCssUsed ? $t('editor.cardCss.navTag') : $t('editor.state.navTag') }}</span>
            <span v-if="lacks(key)" class="side__dot" role="img" :aria-label="$t('editor.section.missing')" />
            <svg v-else-if="filled[key]" class="side__check" viewBox="0 0 16 16" role="img"
                 :aria-label="$t('editor.section.filled')" fill="none" stroke="currentColor" stroke-width="1.8"
                 stroke-linecap="round" stroke-linejoin="round">
              <path d="M3.5 8.5l3 3 6-7" />
            </svg>
          </button>
        </nav>
        <div v-if="!phone && (reviewCount || lengthExempt)" class="topbar__count" :class="{ 'is-met': Boolean(lengthExempt || reviewCount?.eligible) }" data-card-constant-count>
          <span v-if="reviewCount" class="topbar__total">{{ $t("reviewLength.constantTotal", reviewCount.n) }}</span>
          <template v-if="lengthExempt">
            <span v-if="reviewCount" class="topbar__sep" aria-hidden="true">·</span>
            <span class="topbar__state is-met">{{ $t("lengthExemption.enabled") }}</span>
          </template>
          <template v-else-if="reviewCount">
            <span class="topbar__sep" aria-hidden="true">·</span>
            <span class="topbar__threshold">{{ $t("reviewLength.threshold", reviewCount.n) }}</span>
            <span class="topbar__sep" aria-hidden="true">·</span>
            <span class="topbar__state" :class="{ 'is-met': reviewCount.eligible }">
              <span v-if="reviewCount.eligible" class="review-count__check" aria-hidden="true">✓</span>
              {{ reviewCount.eligible ? $t("reviewLength.eligible") : $t("reviewLength.remaining", reviewCount.n) }}
            </span>
          </template>
        </div>
      </div>
      </Teleport>

      <!-- 中：表單 -->
      <form ref="body" class="body" @submit.prevent="save()">
        <p v-if="eventLocked" class="notice" role="status">{{ t("events.error.event_content_locked") }}</p>
        <div ref="scrollBody" class="body__scroll" @scroll.passive="onScroll">
        <!-- 手機：標題與送審字數放進表單裡，跟著捲走，上方只留分區籤（ui.md §2.1） -->
        <template v-if="phone">
          <header class="head head--inline">
            <div class="head__text">
              <p class="eyebrow">{{ $t("mine.eyebrow") }}</p>
              <h1 class="display">{{ isNew ? $t("editor.title.new") : $t("editor.title.edit") }}</h1>
              <p v-if="isNew||workVisibility?.access==='public'" class="muted lede">{{ isNew?$t('editor.lede.new'):$t('workspace.editHint') }}</p>
            </div>
            <AuthorResources where="editor" class="head__res" />
          </header>
          <div v-if="reviewCount || lengthExempt" class="topbar__count topbar__count--inline" :class="{ 'is-met': Boolean(lengthExempt || reviewCount?.eligible) }" data-card-constant-count>
            <span v-if="reviewCount" class="topbar__total">{{ $t("reviewLength.constantTotal", reviewCount.n) }}</span>
            <template v-if="lengthExempt">
              <span v-if="reviewCount" class="topbar__sep" aria-hidden="true">·</span>
              <span class="topbar__state is-met">{{ $t("lengthExemption.enabled") }}</span>
            </template>
            <template v-else-if="reviewCount">
              <span class="topbar__sep" aria-hidden="true">·</span>
              <span class="topbar__threshold">{{ $t("reviewLength.threshold", reviewCount.n) }}</span>
              <span class="topbar__sep" aria-hidden="true">·</span>
              <span class="topbar__state" :class="{ 'is-met': reviewCount.eligible }">
                <span v-if="reviewCount.eligible" class="review-count__check" aria-hidden="true">✓</span>
                {{ reviewCount.eligible ? $t("reviewLength.eligible") : $t("reviewLength.remaining", reviewCount.n) }}
              </span>
            </template>
          </div>
        </template>
        <div id="editor-phone-nav" class="phone-nav" />
        <p v-if="!visibilityEnabled&&legacyState" class="notice" role="status">{{ $t(legacyState) }}</p>
        <p v-if="visibilityEnabled&&editorVisibilityNotice" class="notice" role="status">{{ editorVisibilityNotice }} <button type="button" class="link visibility-notice-action" @click="visibilityControl?.open()">{{ $t('visibility.adjust') }}</button></p>
        <p v-if="pendingRevert&&(!recoveredRevert||pendingRevert.saveAttempted)" class="notice restored" role="status">
          <span>{{ $t(saving?'edit.saving':pendingRevert.saveAttempted?'editor.revertSaveUnknown':'editor.revertedNotice') }}</span>
          <button v-if="!pendingRevert.saveAttempted" ref="undoButton" data-approved-undo type="button" class="btn btn--sm btn--ghost" :disabled="saving||visibilityBusy" @click="undoPublished">{{ $t('editor.revertUndo') }}</button>
        </p>
        <p v-else-if="!recoveredRevert&&mayRevert" class="notice restored" role="status">
          <span>{{ $t('editor.revertNotice') }}</span>
          <button ref="restoreButton" data-approved-restore type="button" class="btn btn--sm btn--ghost" :disabled="saving||loading||visibilityBusy||booksUnavailable" @click="revertPublished">{{ $t('editor.revertAction') }}</button>
        </p>
        <p v-if="reviewResubmitted" class="notice" role="status">{{ $t("visibility.review.cancelled") }}</p>
        <p v-if="ratingNeeded && !saving" class="notice" role="status">{{ $t("workspace.reviewNeedsRating") }}</p>
        <p v-else-if="reviewRetry && !saving" class="notice" role="status">{{ $t("workspace.reviewSaveRetry") }}</p>
        <div v-if="error" class="notice notice--error" :class="{ 'notice--stack': quotaDeviceBlocked }" role="alert">
          <span>{{ error }}</span>
          <QuotaDeviceHelp v-if="quotaDeviceBlocked" />
          <button v-if="replyBlocked" type="button" class="btn btn--sm btn--ghost" @click="goto('advanced'); replyDefaultsEditor?.validate()">{{ $t("editor.reply.title") }}</button>
          <RegexIssueList v-if="regexSaveIssues.length" :set="regexSet" :issues="regexSaveIssues" />
        </div>
        <p v-if="(restoredDraft || pendingCreate)&&(!error||recoveredRevert)&&!pendingRevert?.saveAttempted" class="notice restored" role="status">
          <span>{{ $t(restoredDraft ? "editor.draftRestored" : "editor.unsaved") }}</span>
          <button type="button" class="btn btn--sm btn--ghost" :disabled="saving || imageUploadsBusy.size > 0" @click="discardDraft">{{ $t("editor.draftDiscard") }}</button>
        </p>

        <div v-if="regexWarnings.length" class="notice regex-warning" role="status">
          {{ $t("regex.warning.largeNotice") }}
          <RegexIssueList :set="regexSet" :issues="regexWarnings" />
        </div>

        <!-- 基本資料 -->
        <section data-section="basic" class="pane">
          <h2 class="pane__title">{{ $t("editor.section.basic") }}</h2>
          <!-- 匯入放最前面：要直接匯入的作者不必看底下這些（owner 2026-11-10） -->
          <ImportPanel v-if="isNew" :language="draft.language" :detail-max="limits.roleDetailDesc" @apply="applyImport" />

          <div class="row2">
            <FieldText id="f-name" v-model="draft.roleName" :label="$t('editor.name')" required :max="60"
                       :placeholder="$t('create.name.placeholder')"><template #hint><span v-if="nameNeeded" role="status">{{ $t("editor.image.generateNeedsName") }}</span></template></FieldText>
            <FieldText id="f-nickname" v-model="draft.nickname" :label="$t('editor.nickname')" :max="NICKNAME_MAX"
                       :hint="$t('editor.nickname.hint')" />
          </div>

          <div v-if="isNew" class="field">
            <label for="f-lang">{{ $t("create.language") }}</label>
            <select id="f-lang" v-model="draft.language" class="input">
              <option v-for="l in LANGUAGES" :key="l.value" :value="l.value">{{ l.label }}</option>
            </select>
            <span class="subtle">{{ $t("editor.language.hint") }}</span>
          </div>
          <div v-else-if="scriptOptions.length" class="field">
            <label for="f-lang">{{ $t("create.language") }}</label>
            <select id="f-lang" v-model="draft.language" class="input">
              <option v-for="l in scriptOptions" :key="l.value" :value="l.value">{{ l.label }}</option>
            </select>
            <span class="subtle">{{ $t("editor.language.scriptHint") }}</span>
          </div>

          <!-- 形象緊接在名稱後面：寫卡最先有的是名字跟圖，簡介之後才寫（社群管理員 2026-09-14） -->
          <div class="group">
            <h3 class="group__title">{{ $t("editor.section.media") }}</h3>
            <p class="subtle group__lede">{{ $t("editor.media.lede") }}</p>
            <!-- 直式背景是基準（9:16），橫式選填；舞台依螢幕方向選圖，兩張都用 cover 裁邊，
                 所以框上畫出中央 75% 安全區：重要元素放裡面，任何比例的螢幕都不會被裁掉。 -->
            <p v-if="generationCopyWarning" class="notice notice--error" role="alert">{{ generationCopyWarning }} <button type="button" class="btn btn--sm btn--ghost" @click="generationCopyWarning = ''">{{ $t("newcomer.tour.gotIt") }}</button></p>
            <ImageField data-cover-field :required-label="$t('editor.cover.required')" :required-hint="$t('editor.cover.hint')" :alert="coverAlerted" :key="'portrait-' + imageEpoch" v-model="draft.roleBackground" :label="$t('editor.background')"
                        :hint="$t('editor.background.hint')" :pick-label="$t('editor.image.pick')"
                        :clear-label="$t('editor.image.clear')" :library-label="$t('editor.image.library')"
                        :uploading="$t('editor.image.uploading')" ratio="tall" safe-zone :imported-file="importedPortrait" @pending="imagePending('roleBackground', $event)" @busy="imageBusy('roleBackground', $event)" @pick="onPickImage" @adopt="onAdoptImage" :ready="!!draft.roleName.trim()" @needs-name="requireImageName"
                        :generate-label="genLabel('roleBackground')" @generate="openGenerate('roleBackground')" />
            <div v-if="coverEligible">
              <CoverSensitiveField :model-value="draft.coverSensitive" :cover="draft.roleBackground"
                :reviewed="reviewerCoverMark" :disabled="saving || !coverFlagLoaded" @update:model-value="setCoverSensitive" />
              <CoverAlternateField :model-value="draft.coverAlternate" :preview="alternatePreview"
                :has-image="pendingAlternate === undefined ? savedAlternateHasImage : !!pendingAlternate"
                :disabled="saving || !coverFlagLoaded" @update:model-value="setCoverAlternate"
                @choose="chooseAlternateCover" @remove="pendingAlternate = null; showAlternatePreview()" />
            </div>
            <span class="sr-only" role="status">{{ coverModeNotice }}</span>
            <button type="button" class="disclosure" :aria-expanded="mediaMoreOpen" aria-controls="media-more" @click="mediaMoreOpen = !mediaMoreOpen">
              <svg class="disclosure__chev" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4" /></svg>
              <span class="disclosure__label">{{ $t("editor.media.more") }}</span>
              <span v-if="mediaMoreSet" class="disclosure__state">{{ $t("editor.disclosure.set") }}</span>
            </button>
            <div v-show="mediaMoreOpen" id="media-more" class="group__more">
              <ImageField :key="'landscape-' + imageEpoch" v-model="draft.roleBackgroundLandscape" :label="$t('editor.backgroundLandscape')"
                          :hint="$t('editor.backgroundLandscape.hint')" :pick-label="$t('editor.image.pick')"
                          :clear-label="$t('editor.image.clear')" :library-label="$t('editor.image.library')"
                          :uploading="$t('editor.image.uploading')" ratio="wide" safe-zone @pending="imagePending('roleBackgroundLandscape', $event)" @busy="imageBusy('roleBackgroundLandscape', $event)" @pick="onPickImage" @adopt="onAdoptImage" :ready="!!draft.roleName.trim()" @needs-name="requireImageName"
                          :generate-label="genLabel('roleBackgroundLandscape')" @generate="openGenerate('roleBackgroundLandscape')" />
              <!-- 分享圖（選填）：連結預覽的大圖，1.91:1。沒有就用橫式背景，再沒有就用直式背景（src/index.ts 卡片頁 og:image）。 -->
              <ImageField :key="'share-' + imageEpoch" v-model="draft.roleShareImage" :label="$t('editor.shareImage')"
                          :hint="$t('editor.shareImage.hint')" :pick-label="$t('editor.image.pick')"
                          :clear-label="$t('editor.image.clear')" :library-label="$t('editor.image.library')"
                          :uploading="$t('editor.image.uploading')" ratio="share" @pending="imagePending('roleShareImage', $event)" @busy="imageBusy('roleShareImage', $event)" @pick="onPickImage" @adopt="onAdoptImage" :ready="!!draft.roleName.trim()" @needs-name="requireImageName" />
            </div>
          </div>

          <!-- 卡片展示（owner 2026-10-11）：玩家開始對話前看到的三樣東西放在一起，旁邊說清楚各自出現在哪裡 -->
          <div class="showcase" role="group" aria-labelledby="showcase-title">
            <div class="showcase__head">
              <h3 id="showcase-title" class="showcase__title">{{ $t("editor.showcase.title") }}</h3>
              <button type="button" class="showcase__where" @click="guideOpen = true">
                <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4" /><path d="M6.4 6.3a1.7 1.7 0 0 1 3.2.6c0 1.1-1.6 1.4-1.6 2.4M8 11.2v.1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>
                {{ $t("editor.showcase.where") }}
              </button>
            </div>
            <p class="subtle showcase__lede">{{ $t("editor.showcase.lede") }}</p>

            <FieldText id="f-desc" v-model="draft.roleDesc" :label="$t('editor.summary')" :rows="2"
                       :max="limits.roleDesc" :hint="$t('edit.summary.hint')"
                       :advise="SUMMARY_ADVISE" :advise-text="$t('editor.summary.advise', { n: SUMMARY_ADVISE })" />

            <!-- 介紹：卡片頁上的 README。只給訪客看，不送進對話；預覽跟卡片頁同一個元件 -->
            <div class="field">
              <div class="readme-head">
                <label for="f-readme">{{ $t("editor.readme") }}</label>
                <div class="seg seg--sm" role="tablist" :aria-label="$t('editor.readme')">
                  <button type="button" class="seg__item" :class="{ 'seg__item--on': readmeTab === 'write' }" role="tab" :aria-selected="readmeTab === 'write'" @click="readmeTab = 'write'">{{ $t("editor.readme.write") }}</button>
                  <button type="button" class="seg__item" :class="{ 'seg__item--on': readmeTab === 'preview' }" role="tab" :aria-selected="readmeTab === 'preview'" @click="readmeTab = 'preview'">{{ $t("editor.readme.preview") }}</button>
                </div>
              </div>
              <FieldText v-show="readmeTab === 'write'" id="f-readme" v-model="draft.roleReadme" label="" :rows="10"
                         :max="limits.roleReadme" :hint="$t('editor.readme.hint')" :placeholder="$t('editor.readme.placeholder')" />
              <div v-if="readmeTab === 'preview'" class="readme-preview">
                <ReadmeView v-if="draft.roleReadme.trim()" :source="draft.roleReadme" />
                <p v-else class="subtle">{{ $t("editor.readme.empty") }}</p>
              </div>
            </div>

            <div class="field">
              <label for="f-tags">{{ gameCard ? $t("games.tags.theme.label") : $t("edit.tags") }}</label>
              <input id="f-tags" v-model="tagsText" class="input" :placeholder="$t('edit.tags.placeholder')" />
              <span class="field__foot">
                <span class="subtle">{{ $t("edit.tags.hint") }}</span>
                <span class="subtle count" :class="{ over: draft.roleTag.length > TAGS_MAX }">
                  {{ draft.roleTag.length }} / {{ TAGS_MAX }}
                </span>
              </span>
              <!-- 拆好的標籤：作者一眼確認分隔符有沒有被認出來 -->
              <ul v-if="draft.roleTag.length" class="tags" aria-hidden="true">
                <li v-for="(tag, i) in draft.roleTag" :key="i" class="chip" :class="{ 'chip--over': i >= TAGS_MAX }">{{ tag }}</li>
              </ul>
              <!-- 站內榜單認得的分類：預設展開（必選項不藏起來）；點了就加進標籤，跟手打的是同一條 -->
              <button ref="tagsDisclosureBtn" type="button" class="disclosure" :aria-expanded="tagsOpen" aria-controls="tag-picker" @click="tagsOpen = !tagsOpen">
                <svg class="disclosure__chev" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4" /></svg>
                <span class="disclosure__head"><span class="disclosure__label">{{ $t("editor.tags.pick") }}</span><span class="req" aria-hidden="true">*</span></span>
                <span class="disclosure__state" :class="{ 'is-alert': tagsAlerted }">{{ catalogPicked ? $t("editor.tags.picked", { n: catalogPicked }) : $t("editor.tags.pickNeed") }}</span>
              </button>
              <div ref="tagPickerWrap" v-show="tagsOpen" id="tag-picker" :inert="!tagsOpen">
                <TagPicker ref="tagPickerRef" :selected="draft.roleTag" :language="draft.language" :max="TAGS_MAX" required :prompted="tagsPrompted" :force-alert="serverTagsRejected" @toggle="toggleTag" @edit-custom="focusCustomTagsInput" />
              </div>
            </div>
          </div>
          <ShowcaseGuide :open="guideOpen" :name="draft.roleName" :summary="draft.roleDesc" :tags="draft.roleTag"
                         :cover="draft.roleBackground" :cover-sensitive="draft.coverSensitive || reviewerCoverMark" :banner="draft.roleBackgroundLandscape" :advise="SUMMARY_ADVISE"
                         @close="guideOpen = false" />
        </section>

        <!-- 角色設定 -->
        <section data-section="persona" class="pane">
          <h2 class="pane__title">{{ $t("editor.section.persona") }}</h2>
          <div class="persona-detail">
            <FieldText id="f-detail" v-model="draft.roleDetailDesc" :label="$t('editor.detail')" required :rows="16"
                       :max="limits.roleDetailDesc" :hint="$t('editor.detail.hint')" />
            <!-- 送審字數的完整說明在頂列；這裡只留一行，貼在角色設定下面 -->
            <p v-if="reviewCount||lengthExempt" class="review-line" :class="{ 'is-met': Boolean(lengthExempt || reviewCount?.eligible) }" data-review-count>
              <template v-if="lengthExempt"><span data-author-exemption>{{ $t('lengthExemption.author') }}</span></template>
              <template v-else-if="reviewCount">
                <span>{{ $t("reviewLength.constantTotal", reviewCount.n) }}</span>
                <span aria-hidden="true">·</span>
                <span class="review-line__state">
                  <span v-if="reviewCount.eligible" class="review-count__check" aria-hidden="true">✓</span>
                  {{ reviewCount.eligible ? $t("reviewLength.eligible") : $t("reviewLength.remaining", reviewCount.n) }}
                </span>
              </template>
            </p>
          </div>

          <div class="field">
            <label>{{ $t("editor.talkExample") }}</label>
            <p class="subtle hint">{{ $t("editor.talkExample.hint") }}</p>
            <ul class="turns">
              <li v-for="(turn, i) in draft.talkExample" :key="i" class="turn">
                <select v-model="turn.roleType" class="input input--who" :aria-label="$t('editor.talkExample.who')">
                  <option value="user">{{ $t("editor.talkExample.user") }}</option>
                  <option value="ai">{{ $t("editor.talkExample.ai") }}</option>
                </select>
                <textarea autocomplete="off" v-model="turn.content" class="input turn__text" rows="1"
                          :aria-label="$t('editor.talkExample.content')" />
                <button type="button" class="btn btn--icon btn--sm btn--danger" :aria-label="$t('list.remove')"
                        :title="$t('list.remove')" @click="draft.talkExample.splice(i, 1)">
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"
                       stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M5 7h14M10 11v6M14 11v6M6 7l1 12h10l1-12M9 7V4h6v3" />
                  </svg>
                </button>
              </li>
            </ul>
            <div class="acts">
              <button type="button" class="btn btn--sm"
                      @click="draft.talkExample.push({ roleType: 'user', content: '' })">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                {{ $t("editor.talkExample.addUser") }}
              </button>
              <button type="button" class="btn btn--sm"
                      @click="draft.talkExample.push({ roleType: 'ai', content: '' })">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                {{ $t("editor.talkExample.addAi") }}
              </button>
            </div>
          </div>


          <!-- 多數卡留空的兩欄收在一列裡；任一有內容就打開，列尾寫「已填寫」 -->
          <div class="group">
            <button type="button" class="disclosure" :aria-expanded="personaMoreOpen" aria-controls="persona-more" @click="personaMoreOpen = !personaMoreOpen">
              <svg class="disclosure__chev" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4" /></svg>
              <span class="disclosure__label">{{ $t("editor.persona.more") }}</span>
              <span v-if="personaMoreSet" class="disclosure__state">{{ $t("editor.disclosure.filled") }}</span>
            </button>
            <div v-show="personaMoreOpen" id="persona-more" class="group__more">
              <FieldText id="f-contract" v-model="draft.roleOutputContract" :label="$t('editor.contract')" :rows="6"
                         :max="limits.roleOutputContract" :hint="$t('editor.contract.hint')" />
              <FieldText id="f-jb" v-model="draft.jailbreak" :label="$t('editor.jailbreak')" :rows="6"
                         :max="limits.jailbreak" :hint="$t('editor.jailbreak.hint')" />
            </div>
          </div>
        </section>

        <!-- 世界模式：一張卡多個角色 -->
        <section v-if="sections.includes('world')" data-section="world" class="pane">
          <h2 class="pane__title">{{ $t("editor.section.world") }}<span class="exp-tag">{{ $t("editor.experimental") }}</span></h2>
          <!-- 世界模式還沒做完：先講清楚只適合試玩，免得作者拿它寫正式卡 -->
          <p class="notice">{{ $t("editor.world.experimental") }}</p>
          <p class="muted">{{ $t("editor.world.lede") }}</p>
          <div v-if="!draft.world" class="rxbar__acts">
            <button type="button" class="btn btn--sm btn--primary" @click="enableWorld">{{ $t("editor.world.enable") }}</button>
          </div>
          <template v-else>
            <div class="field">
              <label for="f-world-speakers">{{ $t("editor.world.maxSpeakers") }}</label>
              <select id="f-world-speakers" v-model.number="draft.world.maxSpeakers" class="input">
                <option v-for="n in WORLD_LIMITS.maxSpeakers" :key="n" :value="n">{{ n }}</option>
              </select>
            </div>
            <div class="field">
              <label for="f-world-strictness">{{ $t("editor.world.strictness") }}</label>
              <select id="f-world-strictness" v-model="draft.world.strictness" class="input">
                <option v-for="s in WORLD_STRICTNESS" :key="s" :value="s">{{ $t(`editor.world.strictness.${s}`) }}</option>
              </select>
            </div>
            <h3 class="pane__sub">{{ $t("editor.world.characters") }} ({{ draft.world.characters.length }}/{{ WORLD_LIMITS.characters }})</h3>
            <div v-for="(c, i) in draft.world.characters" :key="i" class="world-char">
              <div class="world-char__row">
                <FieldText :id="`f-wc-name-${i}`" v-model="c.name" :label="$t('editor.world.char.name')" required :max="WORLD_LIMITS.name" />
                <FieldText :id="`f-wc-id-${i}`" v-model="c.id" :label="$t('editor.world.char.id')" :hint="$t('editor.world.char.id.hint')" :placeholder="'auto'" />
              </div>
              <FieldText :id="`f-wc-avatar-${i}`" v-model="c.avatar" :label="$t('editor.world.char.avatar')" placeholder="https://" />
              <FieldText :id="`f-wc-profile-${i}`" v-model="c.profile" :label="$t('editor.world.char.profile')" :rows="2"
                         :max="WORLD_LIMITS.profile" :hint="$t('editor.world.char.profile.hint')" />
              <FieldText :id="`f-wc-desc-${i}`" v-model="c.description" :label="$t('editor.world.char.description')" :rows="10"
                         :max="WORLD_LIMITS.description" :hint="$t('editor.world.char.description.hint')" />
              <div class="world-char__book">
                <h4 class="world-char__sub">{{ $t("editor.world.char.lorebook") }}</h4>
                <p class="hint">{{ $t("editor.world.char.lorebook.hint") }}</p>
                <WorldbookEditor v-model="memberBook(c).entries" v-model:book-name="memberBook(c).name"
                                 v-model:book-desc="memberBook(c).desc" :save-card="saveFromEntries"
                                 :loading="memberBook(c).loading" :load-failed="memberBook(c).loadFailed" @retry="retryBook(memberBook(c))"
                                 :meta-locked="Boolean(memberBook(c).id) && !memberBook(c).meta?.visibility" :language="draft.language"
                                 :bound="Boolean(memberBook(c).id) || memberBook(c).pending" :other-cards="memberBook(c).otherCards()" @create="memberBook(c).createDraft()"
                                 @imported="importBook(memberBook(c), $event)" @pick="pickBook(memberBook(c), $event)"
                                 @release="releaseBook(memberBook(c))" @export-book="exportBook(memberBook(c), c.name)" />
              </div>
              <div class="rxbar__acts">
                <button type="button" class="btn btn--sm" @click="removeWorldCharacter(i)">{{ $t("editor.world.removeCharacter") }}</button>
              </div>
            </div>
            <div class="rxbar__acts">
              <button type="button" class="btn btn--sm btn--primary" :disabled="draft.world.characters.length >= WORLD_LIMITS.characters" @click="addWorldCharacter">{{ $t("editor.world.addCharacter") }}</button>
              <button type="button" class="btn btn--sm" @click="disableWorld">{{ $t("editor.world.disable") }}</button>
            </div>
          </template>
        </section>

        <!-- 開局：開場白或開場網頁，作者二選一（ui.md §3） -->
        <section data-section="opening" class="pane">
          <h2 class="pane__title">{{ $t("editor.section.opening") }}</h2>
          <p class="muted pane__lede">{{ $t("editor.opening.lede") }}</p>
          <OpeningEditor ref="openingEditor" v-model:mode="openingMode" v-model:welcome="draft.roleWelcome" v-model:alternates="draft.alternates"
                         v-model:prologue="draft.prologue" v-model:opening-page="openingPageText"
                         :saved-mode="savedOpening" :page-available="can('regex')" :rules="regexSet.rules"
                         :card-format="regexSet.format" :role-name="draft.roleName" :welcome-max="limits.roleWelcome"
                         :missing="lacks('opening')" :max-bytes="openingPageMaxBytes()" :file-control="can('regex') ? openingFile : undefined"
                         @edit-rules="goto('display')" @rule-timeouts="openingRuleTimeouts = $event" />
        </section>

        <!-- 世界書 -->
        <section v-if="can('worldbook')" data-section="worldbook" class="pane">
          <h2 class="pane__title">{{ $t("editor.section.worldbook") }}</h2>
          <p class="muted">{{ $t("wb.lede") }}</p>
          <WorldbookEditor v-model="wb.entries" v-model:book-name="wb.name"
                           v-model:book-desc="wb.desc" :save-card="saveFromEntries"
                           :loading="wb.loading" :load-failed="wb.loadFailed" @retry="retryBook(wb)"
                           :meta-locked="Boolean(wb.id) && !wb.meta?.visibility" :language="draft.language" :total-chars="wbTotalChars"
                           :bound="Boolean(wb.id) || wb.pending" :other-cards="wb.otherCards()" @create="wb.createDraft()"
                           @imported="importBook(wb, $event)" @pick="pickBook(wb, $event)"
                           @release="releaseBook(wb)" @export-book="exportBook(wb, draft.roleName)" />
        </section>

        <!-- 顯示：聊天頁與顯示規則 -->
        <section data-section="display" class="pane">
          <h2 class="pane__title">{{ $t("editor.section.display") }}</h2>
          <p class="muted pane__lede">{{ $t("editor.display.lede") }}</p>
          <div class="field">
            <label>{{ $t("editor.chatPage") }}</label>
            <div class="seg chatpage" role="radiogroup" :aria-label="$t('editor.chatPage')">
              <button type="button" class="seg__item" :class="{ 'seg__item--on': chatPage === 'sandbox' }" role="radio"
                      :aria-checked="chatPage === 'sandbox'" @click="chatPage = 'sandbox'">{{ $t("editor.chatPage.sandbox") }}</button>
              <button type="button" class="seg__item" :class="{ 'seg__item--on': chatPage === 'classic' }" role="radio"
                      :aria-checked="chatPage === 'classic'" @click="chatPage = 'classic'">{{ $t("editor.chatPage.classic") }}</button>
            </div>
            <span class="subtle">{{ $t("editor.chatPage.hint") }} <RouterLink class="link chatpage-guide" :to="`${lp('/guide')}?way=web`">{{ $t("editor.chatPage.doc") }}</RouterLink></span>
          </div>

          <div class="field">
            <label>{{ $t("editor.rules") }}</label>
            <div class="rxbar">
              <p class="rxbar__hint">{{ $t("regex.bar.hint") }}</p>
              <div class="rxbar__acts">
                <button v-if="can('regex')" data-edit-display-rules type="button" class="btn btn--sm btn--primary" @click="regexOpen = true">
                  {{ $t("regex.open") }}
                  <span v-if="regexSet.rules.length" class="chip">{{ regexSet.rules.length }}</span>
                </button>
                <button type="button" class="btn btn--sm" @click="regexFile?.click()">{{ $t("regex.import") }}</button>
                <button type="button" class="btn btn--sm" :disabled="!regexSet.rules.length" @click="exportRegex">{{ $t("regex.export") }}</button>
                <input ref="regexFile" type="file" accept=".json,application/json" class="sr-only" @change="onRegexFile" />
              </div>
            </div>
          </div>
        </section>

        <!-- 進階：卡片樣式與單卡變數，兩者預設收起。 -->
        <section v-if="sections.includes('advanced')" data-section="advanced" class="pane">
          <h2 class="pane__title">{{ $t("editor.section.advanced") }}</h2>
          <p class="muted pane__lede">{{ $t("editor.advanced.lede") }}</p>
          <CardStyleEditor v-if="can('regex')" ref="cardStyleEditor" v-model="cardCssText" :css-dialect="regexSet.cardCssDialect" :invalid="cardCssOver" @remove="removeCardCss" />
          <DevicePermissions v-if="can('regex') && microphoneOpen" v-model="cardMicrophone" :classic="chatPage !== 'sandbox'" :disabled="saving" />
          <div v-if="can('state') && !draft.world" class="panel state-panel" data-state-panel>
            <div class="state-panel__head">
              <div class="state-panel__title">
                <h3>{{ $t("editor.section.state") }}</h3>
                <span class="chip state-panel__chip">{{ stateSummary }}</span>
              </div>
              <button v-if="!draft.state" type="button" class="btn btn--sm" @click="enableState">{{ $t("editor.state.enable") }}</button>
              <button v-else type="button" class="btn btn--sm" :aria-expanded="stateOpen" aria-controls="state-body" @click="stateOpen = !stateOpen">
                {{ stateOpen ? $t("editor.state.collapse") : $t("editor.state.expand") }}
              </button>
            </div>
            <p class="muted">{{ $t("editor.state.lede") }}</p>
            <div v-if="draft.state" v-show="stateOpen" id="state-body" class="state-panel__body">
              <CardStateEditor :model-value="draft.state" :language="draft.language" @update:model-value="draft.state = $event" />
              <div class="rxbar__acts">
                <button type="button" class="btn btn--sm btn--danger" @click="disableState">{{ $t("editor.state.disable") }}</button>
              </div>
            </div>
          </div>
          <ReplyDefaultsEditor ref="replyDefaultsEditor" v-model="draft.responseDefaults" :disabled="saving" :language="draft.language" />
        </section>

        <!-- 發布 -->
        <section data-section="publish" class="pane">
          <h2 class="pane__title">{{ $t("editor.section.publish") }}</h2>
          <div v-if="isNew" class="field">
            <label for="new-card-visibility">{{ $t('visibility.title') }}</label>
            <select id="new-card-visibility" v-model="newCardVisibility" class="input" :disabled="saving" aria-describedby="new-card-visibility-description">
              <option value="unlisted">{{ $t('visibility.option.unlisted') }}</option>
              <option value="private">{{ $t('visibility.option.private') }}</option>
            </select>
            <p id="new-card-visibility-description" class="subtle">{{ $t(`visibility.description.${newCardVisibility}`) }}</p>
            <p v-if="newCardVisibility === 'unlisted' && previewImagesMissing" class="subtle" data-cover-reminder><span aria-hidden="true">ⓘ </span>{{ $t('visibility.cover.previewHint') }} <button type="button" class="link cover-upload" @click="focusCover(false)">{{ $t('editor.cover.upload') }}</button></p>
          </div>
          <EventEnrollment v-if="eventsOpen && visibilityEnabled && editorProvider === DEFAULT_PROVIDER" ref="enrollment"
            :role-id="isNew ? '' : roleId" :name="draft.roleName" :visibility="workVisibility" :create-private="createPrivateEntry" :actor="visibilityActor"
            :busy="saving || loading || visibilityBusy || pendingImages.size > 0" @changed="visibilityControl?.reload()" @busy="enrolling = $event" />
          <AuthorVisibility v-if="visibilityEnabled&&!isNew" ref="visibilityControl" :editor-event="enrollment?.entered" :editor-event-pending="enrollment?.pending" @reload-events="enrollment?.load()" class="panel" :id="roleId" :card-id="String(cardNumber||roleId)" :provider="editorProvider" :actor="visibilityActor" :name="draft.roleName" :token="visibilityToken" inline editor :dirty="dirty" :missing="publicationMissing.map(k=>$t(`editor.required.${k}`)).join($t('mascot.pet.listSep'))" :preview-missing="previewImagesMissing" @cover="focusCover(false)" :disabled="saving || enrolling" @changed="visibilityChanged" @submit="publish" @missing="visibilityMissing" @busy="visibilityBusy=$event" />
          <!-- 投稿為遊戲：任何卡都有入口（專區對這個人開放時）；遊戲類型與宣傳圖也在這一塊，一張卡的遊戲設定只在一處 -->
          <GameSubmitSection v-if="gamesEditable" :is-new="isNew" :declared="gameCard" :published="gamePublished"
                             :review="gameReview" :review-state="isNew ? 'ready' : gameReviewState" :busy="saving || loading || visibilityBusy || pendingImages.size > 0" :save-failed="gameSubmitFailed"
                             v-model:tags="gameTags" v-model:images="gameImages" :adult="adultTagsVisible(session)"
                             :tags-alert="gameTagsAlert && !gameTags.length" :bad-image="gameBadImage"
                             @submit="submitGame" @cancel="cancelGameForm" @withdraw="withdrawGame" @reload="loadGameReview" />
          <!-- 玩家投票與計數：立即生效，跟內容儲存分開；沒宣告或平台沒開時整塊不顯示（元件自己判斷） -->
          <SharedStatePanel v-if="!isNew && roleId" :role-id="roleId" :provider="editorProvider" :card-name="draft.roleName" :token="visibilityToken" />
          <OwnerWorkshopBlock v-if="!isNew && roleId" :role-id="roleId" :card-id="cardNumber ? String(cardNumber) : undefined" />
          <!-- 還缺什麼：只列缺的；都填好了換成一行 -->
          <div class="panel checklist" data-checklist>
            <h2>{{ $t("editor.checklist") }}</h2>
            <ul v-if="missing.length">
              <li v-for="key in required.filter((k) => missing.includes(k))" :key="key">
                <button type="button" class="checklist__jump" :class="{ 'is-alert': (key === 'presetTag' && tagsAlerted) || (key === 'roleBackground' && coverAlerted && !pendingImages.has('roleBackground')) }" @click="jumpToMissing(key)">
                  <span aria-hidden="true">○</span>
                  {{ $t(`editor.required.${key}`) }}
                </button>
              </li>
            </ul>
            <p v-else class="checklist__done">{{ $t("editor.checklist.done") }}</p>
            <p v-if="blockers.length" class="subtle">{{ $t("editor.blockers", { n: blockers.length }) }}</p>
          </div>

          <!-- 分級：可以提前填，送審時會再給作者確認一次 -->
          <div class="panel rating-panel" data-rating-panel>
            <h2>{{ $t("rating.title") }}</h2>
            <p class="muted">{{ $t("editor.rating.hint") }}</p>
            <div v-if="savedRating || ratingFloor" class="rating-panel__current">
              <RatingMark v-if="savedRating" :rating="savedRating" :descriptors="ratingResult?.descriptors" />
              <span v-if="ratingFloor && !ratingLock" class="chip" data-rating-floor>{{ $t("rating.floor", { name: ratingName(ratingFloor, String(locale)) }) }}</span>
            </div>
            <p v-if="!ratingResult && isNew" class="subtle">{{ $t("editor.rating.saveFirst") }}</p>
            <p v-else-if="!savedRating" class="subtle">{{ $t("editor.rating.empty") }}</p>
            <p v-if="ratingSaveError" class="notice notice--error" role="alert">{{ ratingSaveError }}</p>
            <p v-else-if="ratingLock" class="subtle" data-rating-lock>{{ R18_LOCK_MESSAGES[ratingLock][ratingLocale(String(locale))] }}</p>
            <button type="button" class="btn" :disabled="isNew || saving" @click="editRating">
              {{ savedRating ? $t("editor.rating.change") : $t("editor.rating.start") }}
            </button>
          </div>

          <!-- 匯出：角色卡 V3 的署名與版本只進匯出檔，跟匯出放在一起；匯入的卡帶什麼就留什麼 -->
          <div class="panel">
            <h2>{{ $t("export.title") }}</h2>
            <p class="muted">{{ $t("export.hint") }}</p>
            <div class="row2">
              <div class="field">
                <label for="f-creator">{{ $t("editor.creator") }}</label>
                <input id="f-creator" v-model="cardCreator" class="input" :maxlength="120" :placeholder="$t('editor.creator.placeholder')" />
              </div>
              <div class="field">
                <label for="f-version">{{ $t("editor.version") }}</label>
                <input id="f-version" v-model="cardVersion" class="input" :maxlength="40" :placeholder="$t('editor.version.placeholder')" />
              </div>
            </div>
            <span class="subtle">{{ $t("editor.creator.hint") }}</span>
            <div class="acts">
              <button type="button" class="btn btn--sm" @click="exportCard('png')">{{ $t("export.png") }}</button>
              <button type="button" class="btn btn--sm" @click="exportCard('json')">{{ $t("export.json") }}</button>
            </div>
          </div>

          <!-- 刪卡：放在最後、跟其他動作隔開，紅色只用在這一顆 -->
          <div v-if="!isNew" class="panel panel--danger">
            <h2>{{ $t("editor.delete") }}</h2>
            <p class="muted">{{ $t("editor.delete.hint") }}</p>
            <p v-if="deletionError" ref="deletionErrorNotice" class="notice notice--error" role="alert" tabindex="-1">{{ deletionError }}</p>
            <button type="button" class="btn btn--danger" :disabled="saving" @click="remove">
              {{ $t("editor.delete.button") }}
            </button>
          </div>
        </section>

        </div>

        <!--
          動作列與表單可視區分列：五語換行、安全區改變列高時，grid 會重分剩餘空間；
          可捲內容不再延伸到儲存鈕底下，桌機右欄保留完整高度。
        -->
        <div class="toast editor-status" role="status" :hidden="!toast">{{ toast }}</div>
        <GenerateImageDialog
          v-if="genField && imageGen"
          :open="genOpen"
          :access="imageGen.access"
          :models="imageGen.models"
          :client="generator"
          :target="{ roleId, field: genField === 'roleBackground' ? 'background' : 'backgroundLandscape' }"
          :field-label="$t(genField === 'roleBackground' ? 'editor.background' : 'editor.backgroundLandscape')"
          :folder="genFolder"
          :shape="genField === 'roleBackground' ? 'tall' : 'wide'"
          :initial-prompt="genPrompt"
          @close="closeGenerate"
          @reauth="reauthorizeGeneration"
          @running="genRunning = $event"
          @saved="generated"
          @library-copy-failed="generationLibraryFailed"
          @kept="generationKept"
        />
        <div class="bar">
          <button class="btn btn--primary" type="submit" :disabled="eventLocked || loading || initializationFailed || booksUnavailable || saving || visibilityBusy || pendingImages.size > 0 || (!dirty && !isNew && !reviewRetry && !unfinishedPublication)">
            {{ saveLabel }}
          </button>
          <button v-if="!isNew&&visibilityEnabled" type="button" class="btn" :disabled="saving" :aria-label="$t('visibility.title')" @click="visibilityControl?.open()">
            {{ workVisibility?.syncState!=='complete'?$t('visibility.title'):workVisibility?.review==='pending'?$t(enrollment?.entered?.heldApproval?'events.editor.pre':'mine.badge.pending'):workVisibility?.requiresReview&&!workVisibility.restoredPrivate?$t('visibility.badge.madePrivate'):workVisibility?$t(`visibility.short.${workVisibility.access}`):$t('visibility.title') }}
          </button>
          <button v-if="can('chatTest')" type="button" class="btn bar__panel" @click="openSheet('test', $event)">{{ $t("editor.test.title") }}</button>
          <button v-if="can('library')" type="button" class="btn bar__panel" @click="openSheet('res', $event)">{{ $t("editor.panel.resources") }}</button>
          <RouterLink class="btn btn--ghost" :class="{ 'is-off': saving }" :aria-disabled="saving || undefined"
                      :to="{ path: lp('/mine'), query: { fresh: '1' } }">
            {{ $t("edit.back") }}
          </RouterLink>
          <ul class="bar__check">
            <li v-for="key in required" :key="key"
                :class="{ ok: !missing.includes(key), 'is-alert': (key === 'presetTag' && tagsAlerted) || (key === 'roleBackground' && coverAlerted && !pendingImages.has('roleBackground')) }">
              <button v-if="missing.includes(key)" type="button" class="bar__jump" @click="jumpToMissing(key)">
                <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"
                     stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="8" cy="8" r="5.5" />
                </svg>
                {{ $t(`editor.required.${key}`) }}
              </button>
              <template v-else>
                <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"
                     stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3.5 8.5l3 3 6-7" />
                </svg>
                {{ $t(`editor.required.${key}`) }}
              </template>
            </li>
          </ul>
          <span v-if="dirty" class="subtle">{{ $t("editor.unsaved") }}</span>
        </div>
      </form>

      <!-- 右：預覽與動作 -->
      <Teleport to="body" :disabled="!sheetOpen">
      <aside v-if="can('chatTest') || can('library')" ref="sheetRail" class="rail" :class="{ 'rail--wide': panelOpen, 'rail--sheet': sheetOpen }"
             :role="sheetOpen ? 'dialog' : undefined" :aria-modal="sheetOpen ? true : undefined" :aria-label="sheetOpen ? $t(panel === 'test' ? 'editor.test.title' : 'editor.panel.resources') : undefined"
             :tabindex="sheetOpen ? -1 : undefined" @keydown="sheetKey" @load.capture="sheetFrameLoad">
        <span v-if="sheetOpen" class="sr-only" tabindex="0" data-sheet-guard @focus="focusSheetEdge(true)" />
        <!-- 拖曳把手：寬螢幕上右欄的寬度由作者自己拉，看卡在不同寬度下長什麼樣（站台管理者 2026-09-14） -->
        <div v-if="panelOpen && !sheetOpen" class="rail__grip" role="separator" aria-orientation="vertical"
             :aria-label="$t('editor.panel.resize')" :title="$t('editor.panel.resize')" @pointerdown="onGripDown" @dblclick="railWidth = null" />
        <!--
          先前這裡是一張卡片預覽。它既不是對話測試也不是發布，作者盯著它也判斷不了
          「這張卡聊起來對不對」（owner 2026-09-08）。換成真的用得上的兩件事：
          在旁邊直接聊這張卡，以及寫卡時要傳圖、要找上次那張圖。
        -->
        <div class="rail__tabs">
          <div class="seg" role="tablist" :aria-label="$t('editor.panel.tabs')">
            <button v-if="can('chatTest')" type="button" class="seg__item" :class="{ 'seg__item--on': panelOpen && panel === 'test' }"
                    role="tab" data-editor-tool="test" :aria-selected="panelOpen && panel === 'test'" @click="openPanel('test')">
              {{ $t("editor.test.title") }}
            </button>
            <button v-if="can('library')" type="button" class="seg__item" :class="{ 'seg__item--on': panelOpen && panel === 'res' }"
                    role="tab" data-editor-tool="res" :aria-selected="panelOpen && panel === 'res'" @click="openPanel('res')">
              {{ $t("editor.panel.resources") }}
            </button>
          </div>
          <template v-if="(panelOpen || sheetOpen) && panel === 'test' && roleId">
            <button type="button" class="btn btn--icon btn--sm btn--ghost" :title="$t('editor.test.reload')"
                    :aria-label="$t('editor.test.reload')" @click="testPanel?.reload()">
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M13.5 8a5.5 5.5 0 1 1-1.61-3.89" />
                <path d="M13.9 2.2v3.2h-3.2" />
              </svg>
            </button>
            <a class="btn btn--icon btn--sm btn--ghost" :href="platformPath(lp(`/play/${cardNumber ?? roleId}?mode=source`),editorProvider)" target="_blank" rel="noopener"
               :title="$t('editor.test.newTab')" :aria-label="$t('editor.test.newTab')">
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M6.5 3H3.5A1.5 1.5 0 0 0 2 4.5v8A1.5 1.5 0 0 0 3.5 14h8a1.5 1.5 0 0 0 1.5-1.5v-3" />
                <path d="M9.5 2.5h4v4M13.5 2.5l-6 6" />
              </svg>
            </a>
          </template>
          <button v-if="sheetOpen" type="button" class="btn btn--sm btn--ghost" data-sheet-close @click="closeSheet">
            {{ $t("dialog.close") }}
          </button>
          <button v-else type="button" class="btn btn--icon btn--sm btn--ghost" :aria-expanded="panelOpen"
                  :aria-label="panelOpen ? $t('editor.panel.collapse') : $t('editor.panel.expand')"
                  :title="panelOpen ? $t('editor.panel.collapse') : $t('editor.panel.expand')"
                  @click="panelOpen = !panelOpen">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"
                 stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
                 :style="panelOpen ? undefined : { transform: 'scaleX(-1)' }">
              <path d="M9 3l-4 5 4 5M13 3l-4 5 4 5" />
            </svg>
          </button>
        </div>

        <div v-if="panelOpen || sheetOpen" class="rail__panel">
          <ChatTestPanel v-if="panel === 'test' && (!toolsInSheet || sheetOpen)" ref="testPanel" :role-id="isNew ? '' : roleId" :card-number="cardNumber" :provider="editorProvider" :dirty="dirty" :microphone="microphoneOpen && cardMicrophone && chatPage === 'sandbox'" :saving="saving" @save="save" />
          <ResourcePanel v-else-if="panel === 'res'" />
        </div>
        <span v-if="sheetOpen" class="sr-only" tabindex="0" data-sheet-guard @focus="focusSheetEdge()" />
      </aside>
      </Teleport>
    </template>

    <RegexRulesEditor v-if="regexOpen" v-model="regexSet" :opening-timeouts="openingRuleTimeouts" @close="regexOpen = false" />
  </div>
</template>

<style scoped>
.visibility-notice-action{background:transparent;border:0;color:var(--accent-text);font:inherit;min-height:var(--h-sm);padding:0;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
.cover-upload{border:0;background:none;padding:0;color:var(--accent-text);font:inherit;cursor:pointer;min-height:var(--h-sm)}
/*
   並排欄位對齊（owner 2026-11-10，ui.md §2.0）：同一列的欄位上緣對齊、不被較高的那欄拉伸；
   標籤固定一行；單行輸入框與下拉一律 --h-md；說明、字數、錯誤都在輸入框下方，不補空白佔位。
*/
.row2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-3); align-items: start; }
.row2 > :deep(.field), .row2 > .field { align-content: start; margin: 0; }
.row2 :deep(.field > label), .row2 .field > label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 13px; font-weight: 600; line-height: 1.3; }
.row2 :deep(input.input), .row2 :deep(select.input), .row2 input.input, .row2 select.input { height: var(--h-md); min-height: 0; }
/*
   這一頁比別頁寬得多。1200 是給榜單的，卡片網格在那個寬度剛好；編輯器是工作區，
   表單與對話測試並排，2026-09 使用者回饋 2000px 的螢幕兩側各空三百多像素、表單只剩
   688px。上限放到 1720：夠寬的螢幕表單能過千像素，超寬螢幕（3440）不至於把輸入框
   拉成兩千多像素的一行。分區導覽改成頂部一列（跟手機一樣），不再佔一整欄。
*/
/* 作者工作區填滿實際頁首下方的可視高度，只有表單內容捲動。 */
.editor { max-width: 1720px; width: 100%; height: 100%; min-height: 0; padding-bottom: 0; overflow: hidden; }
/* 頁首只佔表單那一欄：右欄要從頁面最上緣開始，不然手機框整條被壓到標題底下 */
.head {
  grid-column: 1; display: flex; flex-wrap: wrap; align-items: flex-start; min-width: 0;
  justify-content: space-between; gap: var(--s-2) var(--s-4);
  container: author-head / inline-size;
}
.head__text { flex: 1 1 280px; min-width: 0; }
/* 作者資源：頁首夠寬時一列、靠右靠下；不夠寬（手機、右欄拉很寬）時換到標題下面並排各半 */
.head__res { flex: 1 1 100%; }
@container author-head (min-width: 640px) { .head__res { flex: none; align-self: flex-end; } }
h1 { margin: 0 0 var(--s-1); font-size: 22px; }
.lede { margin: 0; max-width: 52ch; }
.ghosts { grid-column: 1 / -1; display: grid; gap: var(--s-4); }

/* 兩欄：表單（頁首、分區導覽、表單三列）＋右欄 */
.layout {
  display: grid; grid-template-columns: minmax(0, 1fr) var(--rail-w, 240px);
  grid-template-rows: auto auto minmax(0, 1fr);
  gap: var(--s-4) var(--s-5); align-items: start;
}
/* 表單內容與動作列分佔兩行；列高由內容決定，不用預猜72px。 */
.body { align-self: stretch; display: grid; grid-template-rows: minmax(0, 1fr) auto auto; min-height: 0; overflow: hidden; }
.editor-status { position: static; justify-self: center; max-width: 100%; margin: var(--s-2); transform: none; animation: none; }
.body__scroll { position: relative; min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; padding: var(--s-2) var(--s-2) var(--s-4) 0; scroll-padding-block: var(--s-2); }

/* ---- 分區導覽：工作區內獨立一列 ---------------------------------------------- */
/*
   出血到頁面兩側（負邊距＝頁面的左右內距）；
   分區多到放不下就橫向捲，右緣淡出提示後面還有。
*/
.topbar {
  grid-column: 1;
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: var(--s-2) var(--s-3); min-width: 0;
}
.side {
  flex: 1 1 auto; min-width: 0;
  position: relative; z-index: 5;
  display: flex; gap: 2px; overflow-x: auto; scrollbar-width: none;
  margin: 0 0 0 calc(var(--s-5) * -1); padding: var(--s-2) 0 var(--s-2) var(--s-5);
  background: color-mix(in srgb, var(--hr-page-bg) 88%, transparent);
  backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
  mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
}
.topbar__count {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px var(--s-2);
  font-size: 13px; line-height: 1.4; color: var(--text-2); font-variant-numeric: tabular-nums;
}
.topbar__total { color: var(--text); font-weight: 600; }
.topbar__sep { color: var(--text-3); }
.topbar__state { color: var(--warning-text); font-weight: 600; }
.topbar__state.is-met { color: var(--text); }
:lang(ko) .topbar__count { word-break: keep-all; }
:lang(ja) .topbar__count { word-break: auto-phrase; }
.side::-webkit-scrollbar { display: none; }
.side__item {
  flex: none; display: flex; align-items: center; gap: var(--s-2);
  height: 34px; padding: 0 var(--s-3);
  border: 0; border-radius: var(--r-pill);
  background: transparent; color: var(--text-2);
  font-size: 14px; font-weight: 500; text-align: left; cursor: pointer;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.side__item:hover { background: var(--surface-2); color: var(--text); }
.side__item--on { background: var(--surface); color: var(--text); box-shadow: 0 0 0 1px var(--line), var(--shadow-sm); }
.side__label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side__n { font-size: 12px; color: var(--text-3); font-variant-numeric: tabular-nums; }
.side__dot { width: 6px; height: 6px; border-radius: 50%; background: var(--danger); flex: none; }
.side__check { width: 14px; height: 14px; color: var(--success); flex: none; }

/* ---- 中欄 ---------------------------------------------------------------- */
.body { min-width: 0; }
.body__scroll > [role="alert"], .body__scroll > .restored { margin-bottom: var(--s-4); }
.restored { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-3); }
.restored > span { flex: 1 1 220px; min-width: 0; overflow-wrap: anywhere; }
.restored > .btn { position: relative; }
.restored > .btn::after { content: ""; position: absolute; inset: -8px 0; }
:lang(ko) .restored > span { word-break: keep-all; }
:lang(ja) .restored > span { word-break: auto-phrase; }
/* 欄位之間只留 pane 的 gap：.field 自己還有 24px 下邊距，兩個疊起來就是 48px 的空洞 */
/*
   分區一整頁排下來：每區一個標題；錨點捲動要留出站台頁首與黏住的導覽列的高度，
   不然標題會被導覽列蓋掉。區與區之間拉開一段，比欄位間距大，眼睛才分得出段落。
*/
.pane { display: grid; gap: var(--s-4); scroll-margin-top: var(--s-2); }
.pane + .pane { margin-top: var(--s-7); }
.pane__title { margin: 0; padding-bottom: var(--s-2); font-size: 17px; border-bottom: 1px solid var(--line); }
.pane__lede { margin: calc(-1 * var(--s-2)) 0 0; }
/* 一組欄位（形象、回覆格式與額外指示）：小標＋說明，收起來的部分放在展開列底下 */
.group { display: grid; gap: var(--s-3); min-width: 0; }
.group__title { margin: 0; font-size: 15px; font-weight: 600; }
.group__lede { margin: calc(-1 * var(--s-2)) 0 0; }
.group__more { display: grid; gap: var(--s-4); }
/* 展開列：整列都是按鈕，箭頭轉向表示開合，列尾寫狀態（已設定／已填寫／已選 N 個） */
.disclosure {
  display: flex; align-items: center; gap: var(--s-2); width: 100%; min-height: var(--h-md);
  padding: 0 var(--s-3); border: 0; border-radius: var(--r-sm); background: var(--surface-2);
  color: var(--text); font: inherit; font-size: 14px; font-weight: 500; text-align: left; cursor: pointer;
}
.disclosure:hover { background: color-mix(in srgb, var(--surface-2) 80%, var(--text) 6%); }
.disclosure:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.disclosure__chev { width: 14px; height: 14px; flex: none; color: var(--text-3); transition: transform var(--dur) var(--ease); }
.disclosure[aria-expanded="true"] .disclosure__chev { transform: rotate(90deg); }
.disclosure__label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.disclosure__head { flex: 1 1 auto; min-width: 0; display: flex; align-items: baseline; }
.disclosure__head > .disclosure__label { flex: 0 1 auto; }
.req { flex: none; color: var(--danger); margin-left: 2px; }
/* 分類選單收在展開列裡，展開列本身就是標題：選單自帶的小標不再重複一次 */
#tag-picker :deep(.picker > .eyebrow) { display: none; }
.disclosure__state { flex: none; font-size: 13px; color: var(--text-2); font-weight: 400; }
.disclosure__state.is-alert { color: var(--danger); font-weight: 600; }
/* 送審字數一行：貼在角色設定欄下面 */
.persona-detail { display: grid; gap: var(--s-2); }
.review-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px var(--s-2); margin: 0; font-size: 13px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.review-line__state { color: var(--warning-text); font-weight: 600; }
.review-line.is-met .review-line__state { color: var(--text); }
/* 進階：卡片變數一塊，預設收起 */
.state-panel { gap: var(--s-3); }
.state-panel__head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); flex-wrap: wrap; }
.state-panel__title { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; min-width: 0; }
.state-panel__title h3 { margin: 0; font-size: 15px; }
.state-panel__chip { font-variant-numeric: tabular-nums; }
.state-panel__body { display: grid; gap: var(--s-4); padding-top: var(--s-2); border-top: 1px solid var(--line); }
.checklist__done { margin: 0; color: var(--text-2); font-size: 14px; }
.rating-panel__current { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s-2) var(--s-3); }
.side__tag { font-size: 11px; color: var(--text-3); }
.pane > .field, .pane :deep(.field) { margin-bottom: 0; }
/*
 * 多行欄位跟著內容長高（原生 field-sizing，不用 JS 量高）：寫上千字的人設不該在一個小框裡捲。
 * rows 在 field-sizing: content 下不算數，所以最小高度由各欄位自己用 min-height 給；
 * 最高七成螢幕，再長就框內捲，不然頁面會被一段兩萬字的人設撐到找不到儲存鈕。
 */
.pane :deep(textarea.input) { field-sizing: content; max-height: 70vh; }
.pane textarea.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; line-height: 1.5; }
.pane :deep(.field) { gap: 6px; }
.pane :deep(.field > label) { line-height: 1.3; }
.pane :deep(.field__foot) { margin-top: -2px; }
.hint { margin: 0 0 var(--s-2); }
.count { font-variant-numeric: tabular-nums; }
/* 送審字數：貼在角色設定欄下面，算是那一欄的延伸，所以往上收、不另起一個面板 */
.review-count { display: grid; gap: 2px; margin-top: calc(-1 * var(--s-2)); padding: var(--s-2) var(--s-3); border-radius: var(--r-sm); background: var(--surface-2); font-size: 13px; line-height: 1.5; }
.review-count p { margin: 0; }
.review-count__head, .review-count__parts { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: var(--s-3); }
.review-count__title { font-weight: 600; }
.review-count__total, .review-count__parts { font-variant-numeric: tabular-nums; }
.review-count__state { color: var(--warning-text); font-weight: 600; }
/* 達標用正文色：--success 在淺色的 --surface-2 上只有 3.07:1，不夠文字用 */
.review-count__state.is-met { color: var(--text); }
.review-count__check { margin-right: 4px; color: var(--success); }
.review-count__parts, .review-count__hint { color: var(--text-2); }
.review-count__hint { font-size: 12px; overflow-wrap: anywhere; }
:lang(ko) .review-count { word-break: keep-all; }
:lang(ja) .review-count { word-break: auto-phrase; }
.over { color: var(--danger); }
.tags { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.chip { cursor: default; }
.chip--over { color: var(--danger); box-shadow: inset 0 0 0 1px var(--danger); }
.turns { list-style: none; margin: 0 0 var(--s-2); padding: 0; display: grid; gap: var(--s-2); }
.turn { display: flex; gap: var(--s-2); align-items: flex-start; }
.turn .input { flex: 1; resize: vertical; }
/* 「誰說的」固定寬，內容框吃剩下的；內容框起始高度跟下拉一樣，長高往下長（ui.md §2.0、§2.1） */
.turn .input--who { flex: none; width: 92px; height: var(--h-md); }
.pane textarea.turn__text { min-height: var(--h-md); padding-block: 6px; line-height: 1.6; }
.acts { display: flex; gap: var(--s-2); flex-wrap: wrap; }
/* 正則是這頁最容易被漏看的功能，給它一塊自己的底色撐住 */
.rxbar {
  display: grid; gap: var(--s-2);
  padding: var(--s-3) var(--s-4);
  background: var(--surface-2); border-radius: var(--r-md);
  box-shadow: inset 0 0 0 1px var(--line);
}
.rxbar__hint { margin: 0; font-size: 13px; color: var(--text-3); }
.rxbar__acts { display: flex; gap: var(--s-2); align-items: center; flex-wrap: wrap; }
.pane__sub { margin: var(--s-4) 0 var(--s-2); font-size: 1rem; }
/* 還沒做完的分區：導覽和標題上掛一個小標籤 */
.exp-tag {
  flex: none; display: inline-flex; align-items: center; vertical-align: middle;
  height: 18px; padding: 0 6px; margin-left: var(--s-2);
  border: 1px solid currentColor; border-radius: 4px;
  color: var(--text-3); font-size: 11px; font-weight: 600; line-height: 1;
}
.side__item .exp-tag { margin-left: 0; }
.world-char { border: 1px solid var(--line, rgba(127, 127, 127, 0.25)); border-radius: var(--r, 12px); padding: var(--s-3); margin: 0 0 var(--s-3); }
.world-char__row { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); }
.world-char__book { margin-top: var(--s-3); padding-top: var(--s-3); border-top: 1px solid var(--line, rgba(127, 127, 127, 0.25)); }
.world-char__sub { margin: 0 0 var(--s-1); font-size: 0.95rem; }
@media (max-width: 640px) { .world-char__row { grid-template-columns: 1fr; } }
.rxbar .chip { margin-left: 4px; height: 20px; padding: 0 7px; font-variant-numeric: tabular-nums; }
.panel { padding: var(--s-4); display: grid; gap: var(--s-2); }
.panel h2 { margin: 0; font-size: 15px; }
.panel .muted { margin: 0; }
.panel .btn { justify-self: start; }
.checklist ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; font-size: 14px; color: var(--text-3); }
.checklist li.ok { color: var(--text-2); }
.checklist__jump, .bar__jump {
  display: inline-flex; align-items: center; gap: 6px; min-height: var(--h-sm);
  padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer;
}
.checklist__jump:hover, .bar__jump:hover { color: var(--text); }
.checklist__jump.is-alert, .bar__check li.is-alert, .bar__check li.is-alert .bar__jump:hover { color: var(--danger); font-weight: 600; }
/*
   動作列在表單可視區外：儲存、送審、檢查清單、未存提示都在這裡，不佔右欄高度。
   z-index 壓過表單內容但低於浮層分層（§3.2 的 10–19 那一階）。
*/
.bar {
  position: relative; z-index: 12;
  display: flex; gap: var(--s-3); align-items: center; flex-wrap: wrap;
  /* 右邊留跟表單捲動區同樣的內距：最右的「有未儲存的修改」不貼邊被裁 */
  margin: 0; padding: var(--s-3) var(--s-2) calc(var(--s-3) + env(safe-area-inset-bottom, 0px)) 0;
  border-top: 1px solid var(--line); background: var(--hr-page-bg);
}
/* 檢查清單推到最右邊：左邊是要按的，右邊是要看的 */
.bar__check {
  list-style: none; margin: 0 0 0 auto; padding: 0;
  display: flex; flex-wrap: wrap; gap: 4px var(--s-3); font-size: 13px; color: var(--text-3);
}
.bar__check li { display: flex; align-items: center; gap: 6px; }
.bar__check li.ok { color: var(--text-2); }
.bar__check li.ok svg { color: var(--success); }
.bar__check svg { width: 14px; height: 14px; flex: none; }
/* 開浮層的兩顆只有窄螢幕要：寬螢幕的面板就在旁邊 */
.bar__panel { display: none; }
.body { padding-bottom: 0; }
.is-off { pointer-events: none; opacity: 0.45; }

/* ---- 右欄 ---------------------------------------------------------------- */
/*
   右欄要有確定的高度，面板裡的 iframe 才長得起來：沒有高度時 minmax(0,1fr)
   解成內容高，對話畫布只剩自己的 min-height（實測 420px，裡面的訊息區塞成 150px）。
   高度一路吃到視窗底，除了分頁列以外不放別的東西——多放一行，框就矮一行。
*/
.chatpage { width: fit-content; }
.chatpage-guide { color: var(--accent-text); }
/* 拖曳把手貼在右欄左緣：一條細桿，滑上去變粗；只在寬螢幕、面板展開時有 */
.rail__grip {
  position: absolute; left: calc(var(--s-5) * -0.5 - 7px); top: 0; bottom: 0; width: 14px;
  cursor: col-resize; touch-action: none; z-index: 6;
}
.rail__grip::before {
  content: ""; position: absolute; left: 5px; top: 50%; width: 4px; height: 48px; margin-top: -24px;
  border-radius: 2px; background: var(--line); transition: background .15s, height .15s;
}
.rail__grip:hover::before, .rail__grip:active::before { background: var(--muted); height: 96px; margin-top: -48px; }
.rail {
  grid-column: 2; grid-row: 1 / span 3;
  position: relative; min-height: 0;
  height: 100%;
  display: grid; grid-template-rows: auto minmax(0, 1fr); gap: var(--s-3);
}
/* 面板收起來時沒有東西要撐開，讓右欄縮回內容高，底下不留一長條空白 */
.rail:not(.rail--wide) { height: auto; grid-template-rows: auto; }
/*
   右欄的預設寬度照手機比例算，不是一個寫死的數字。對話測試的框填滿右欄，所以
   右欄多寬框就多寬；預設要讓它看起來像一支手機，就把面板的可用高乘上 9:19.5：
   可用高 = 100vh − 60(頁首) − 24(上緣留白) − 48(分頁列與它下面那道間距)，
   乘 9/19.5 得 46vh − 61px，再多給幾像素讓框不要貼著邊。上下限擋住極端視窗。
   使用者拖過把手之後，layoutStyle 會用 inline 的 --rail-w 蓋掉這條，框跟著變寬。
*/
.layout:has(.rail--wide) { --rail-w: clamp(320px, calc(46vh - 54px), 640px); }
/*
   右欄整個不存在時（供應方沒有試聊也沒有圖庫），網格要收成一列。不收的話兩列還在，
   表單靠自動放置會落到第 1 行第 2 列——寬螢幕上整張表單擠進 240px 的右欄。
*/
.layout:not(:has(.rail)) { grid-template-columns: minmax(0, 1fr); }
.rail__tabs { display: flex; gap: var(--s-2); align-items: center; }
.rail__tabs .seg { min-width: 0; overflow-x: auto; }
/* 收合鈕永遠靠右，中間那幾顆工具鈕貼著分頁籤 */
.rail__tabs > :last-child { margin-left: auto; }
/* 明寫一條 1fr：隱式的 auto 行會讓面板縮成內容高，裡面靠 height:100% 的東西
   （對話測試那個照手機比例的框）就失去基準，反被自己的比例撐開。 */
.rail__panel { min-height: 0; display: grid; grid-template-rows: minmax(0, 1fr); }

/* ---- 窄一點：右欄收掉，動作回到底部黏著的那條 ---------------------------------- */
@media (max-width: 1100px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
  /*
     右欄在窄螢幕整條收起來，但對話測試與我的資源不能跟著消失——站上其他功能都適配
     手機，這兩個也要有（owner 2026-09-08）。改成鋪滿整個視窗的浮層：從底部那條
     動作列打開，關掉就回表單。
  */
  .rail { display: none; }
  .rail--sheet {
    display: grid; position: fixed; inset: 0; z-index: 100;
    height: auto; grid-template-rows: auto minmax(0, 1fr);
    padding: calc(var(--s-3) + env(safe-area-inset-top, 0px)) calc(var(--s-3) + env(safe-area-inset-right, 0px)) calc(var(--s-3) + env(safe-area-inset-bottom, 0px)) calc(var(--s-3) + env(safe-area-inset-left, 0px)); gap: var(--s-3);
    background: var(--hr-page-bg);
  }
  .body { padding-bottom: 0; }
  .bar__panel { display: inline-flex; }
  /* 窄螢幕的動作條已經三顆鈕，清單再擠上去會折行蓋住表單尾端 */
  .bar__check { display: none; }
}

/* ---- 再窄：手機 -------------------------------------------------------------- */
@media (max-width: 760px) {
  .layout { gap: var(--s-4); }
  .row2 { grid-template-columns: minmax(0, 1fr); }
  /* 標題與送審字數放進表單後，分區籤是唯一黏在上面的東西 */
  .head--inline { margin-bottom: var(--s-3); }
  .topbar__count--inline { margin-bottom: var(--s-4); }
  .side__item { height: var(--h-sm); font-size: 13px; }
  /* 手機動作列保留三個工作操作，按鈕可換行增高，由grid自動縮短表單可視區。
     「回到我的卡片」與「尚未儲存」讓位——頭像選單有我的卡片、分區籤上有未存的紅點。 */
  .bar { flex-wrap: nowrap; gap: var(--s-2); }
  .bar > .btn { flex: 1 1 min-content; min-width: min-content; padding-inline: var(--s-2); white-space: normal; min-height:var(--h-lg); height:auto; align-self:stretch; line-height:1.25; overflow-wrap:normal; word-break:normal; }
  .bar > a.btn, .bar > .subtle { display: none; }
}
/* 640 以下頁面左右內距縮成 s-4（base.css），導覽的出血邊距跟著縮，不然兩邊各差 8px 露一條底 */
@media (max-width: 640px) {
  .side { margin: 0 0 0 calc(var(--s-4) * -1); padding: var(--s-2) 0 var(--s-2) var(--s-4); }
}
/*
   手機：分區籤在表單捲動區裡、標題下面，捲動時黏在頂端。捲動區會裁掉負邊距，所以兩邊都不出血：
   底色跟表單同寬。捲動區右邊有 s-2 內距，這裡補回去才左右對稱。
*/
@media (max-width: 760px) {
  .phone-nav:empty { display: none; }
  .phone-nav { position: sticky; top: calc(-1 * var(--s-2)); z-index: 5; margin: 0 calc(-1 * var(--s-2)) var(--s-3) 0; background: var(--hr-page-bg); }
  .phone-nav .side { margin: 0; padding: var(--s-2) 0; mask-image: none; -webkit-mask-image: none; background: transparent; backdrop-filter: none; -webkit-backdrop-filter: none; }
  .pane { scroll-margin-top: 52px; }
}
.panel--danger { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--danger) 40%, transparent); }
.notice--stack { display: grid; justify-items: start; gap: 2px; }
/* 卡片展示：一組有外框的欄位，標題列右邊是「顯示在哪裡？」 */
.showcase { display: grid; gap: var(--s-4); padding: var(--s-4) var(--s-5) var(--s-5); border-radius: var(--r-lg); box-shadow: 0 0 0 1px var(--line); min-width: 0; }
.showcase__head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); flex-wrap: wrap; }
.showcase__title { margin: 0; font-size: 15px; font-weight: 600; }
.showcase__where { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border: 0; border-radius: var(--r-pill); background: var(--accent-soft); color: var(--accent-text); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; }
.showcase__where svg { width: 15px; height: 15px; }
.showcase__where:hover { background: color-mix(in srgb, var(--accent) 20%, transparent); }
.showcase__lede { margin: 0; }
.readme-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); }
.readme-head label { font-size: 13px; font-weight: 600; }
.readme-head .seg__item { height: 28px; padding: 0 12px; font-size: 12.5px; }
.showcase :deep(.field) { margin: 0; }
.readme-preview { min-height: 180px; padding: var(--s-4); border-radius: var(--r-md); background: var(--surface); box-shadow: inset 0 0 0 1px var(--line); overflow: auto; }
/* 手機鍵盤或橫向短視窗：保留導覽與操作，標題不再佔用表單的閱讀高度。 */
@media (max-height: 500px) {
  .editor { padding-top: var(--s-2); }
  .layout { grid-template-rows: auto minmax(0, 1fr); row-gap: var(--s-2); }
  .head { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .topbar { grid-row: 1; }
  .body { grid-row: 2; }
  .rail { grid-row: 1 / span 2; }
}
</style>
