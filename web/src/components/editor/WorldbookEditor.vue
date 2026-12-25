<script setup lang="ts">
/**
 * 世界書條目編輯。
 *
 * 世界書在上游是獨立實體、可以跨卡複用，所以這裡編的是「這張卡綁著的那一本」，
 * 不是卡的一個欄位。沒綁書時只給一顆建立鈕；建立與綁定都在整份表單儲存時一起做，
 * 因為建立中的卡還沒有 id，綁不上去。
 *
 * 條目預設收合，只露名字、關鍵詞摘要與命中次數：一本六十條的世界書全部攤開是兩萬多像素高，
 * 找一條要捲半天。新加的與匯入後還沒填內容的條目自動展開，作者一眼看到該填什麼。
 *
 * 條目怎麼觸發：關鍵詞命中就把內容送進上下文；寫了次要關鍵詞就要兩邊都出現（AND）；
 * 勾了「常駐」就每輪都送，不看關鍵詞。這三個是上游真的會執行的語意，其餘（插入位置、
 * 掃描深度）上游沒有對應機制，匯入時會列在報告裡而不是偷偷塞進某個欄位。
 *
 * 匹配選項（大小寫、整詞、次要關鍵詞邏輯）只對酒館格式的條目出現。上游看到條目帶
 * matchOptions 就把它切成字面比對，原生條目走的是語意召回——給原生條目開這組選項等於
 * 靜靜換掉它的召回方式，所以這裡只讓已經有這組值的條目改，不提供「轉成酒館匹配」。
 */
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, deleteWorldbook, fetchMyWorldbooks, type WorldbookSummary } from "@/lib/api";
import { confirmChoice, confirmDialog } from "@/lib/confirm";
import { useSession } from "@/lib/session";
import { worldbookReviewCount } from "@/lib/draft-review-length";
import type { WorldbookEntryDraft } from "@/lib/role-draft";
import { parseWorldbookFile, type DropNote } from "@/lib/tavern";
import type { LorePackDraft } from "@/lib/workshop";
import WorldbookEntriesDialog, { type EntryDialogSaveResult } from "./WorldbookEntriesDialog.vue";

const props = defineProps<{
  modelValue: WorldbookEntryDraft[];
  /** 已經綁了哪一本。空的代表還沒有，儲存時才會建。 */
  bookName: string;
  bookDesc: string;
  bound: boolean;
  /** 除了這張卡以外，還有幾張卡正在共用這本世界書（>0 時顯示提示行，匯入開三選一確認框）。 */
  otherCards?: number;
  /** 上游那份元資訊讀不到：書名與描述看得到、改不動。改了也送不出去，不讓人白填。 */
  metaLocked: boolean;
  loading?: boolean;
  loadFailed?: boolean;
  /** 這張卡的語區：條目內容上限與匯入時長條目怎麼拆都跟著它走。 */
  language: string;
  entryContentMax?: number;
  /** 整本已啟用條目的有效字數（格式化後的數字字串；未傳時自己照 modelValue 算）。 */
  totalChars?: string | null;
  lorePacks?: LorePackDraft[];
  saveCard?: (done: boolean) => Promise<EntryDialogSaveResult>;
}>();

const emit = defineEmits<{
  "update:modelValue": [WorldbookEntryDraft[]];
  "update:lorePacks": [LorePackDraft[]];
  "update:bookName": [string];
  "update:bookDesc": [string];
  create: [];
  /** 從酒館世界書檔（或一張卡）匯入了幾條。沒綁書時由外面順手把書建起來；mode="new" 替這張卡另建新書。 */
  imported: [{ name: string; entries: WorldbookEntryDraft[]; mode?: "replace" | "new" }];
  /** 挑了自己已經有的一本。條目與綁定由外面處理——條目住在頁面上。 */
  pick: [WorldbookSummary];
  /** 放掉手上這本，回到空狀態重挑。存檔時綁上新的那本，舊的從卡上解綁。 */
  release: [];
  /** 把這本存成檔案。下載那一步在頁面上，跟角色卡與正則規則共用同一支。 */
  exportBook: [];
  retry: [];
}>();

const { t, locale } = useI18n();
const session = useSession();

const totalCharsText = computed(() => {
  if (props.totalChars !== undefined) return props.totalChars;
  if (props.loading || props.loadFailed) return null;
  const n = worldbookReviewCount(props.modelValue);
  return n === null ? null : n.toLocaleString(locale.value);
});

/** 條目編輯在彈窗裡：一本書幾十條，攤在表單中欄裡找一條要捲半天。 */
const open = ref(false);
const entriesButton = ref<HTMLButtonElement | null>(null);
function closeEntries() {
  open.value = false;
  if (props.saveCard) entriesButton.value?.focus({ preventScroll: true });
}

/**
 * 匯入酒館的世界書檔：整本覆蓋手上這本（跟正則規則的匯入一樣）。作者改完檔再匯入，要的是
 * 「照檔案來」；併進去的話同一條會出現兩次，幾百條也不可能逐條確認。丟掉的欄位跟卡片匯入一樣列出來。
 */
const fileInput = ref<HTMLInputElement | null>(null);
const importError = ref("");
const importReport = ref<DropNote[]>([]);
const importedCount = ref(0);
const importedAsNew = ref(false);
const IMPORT_ERRORS: Record<string, string> = {
  tavern_invalid: "import.error.invalid",
  tavern_no_metadata: "import.error.noMetadata",
  worldbook_invalid: "wb.import.error",
};
async function onImportFile(event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = "";
  if (!file) return;
  importError.value = "";
  importReport.value = [];
  importedCount.value = 0;
  importedAsNew.value = false;
  try {
    const parsed = await parseWorldbookFile(file, props.language, props.entryContentMax);
    if (!parsed.entries.length) throw new Error("worldbook_invalid");
    const others = props.otherCards ?? 0;
    let mode: "replace" | "new" | undefined;
    if (props.bound && others > 0) {
      const choice = await confirmChoice<"new" | "replace">({
        title: t("wb.import.shared.title"),
        message: t("wb.import.shared.message", { name: props.bookName.trim() || parsed.name || t("wb.name"), n: others }, others),
        choices: [
          { value: "new", label: t("wb.import.shared.createNew"), tone: "primary" },
          { value: "replace", label: t("wb.import.shared.replaceAll", { total: others + 1 }), tone: "subdued" },
        ],
      });
      if (!choice) return;
      mode = choice;
    }
    emit("imported", { name: parsed.name, entries: parsed.entries, ...(mode ? { mode } : {}) });
    importedAsNew.value = mode === "new";
    importedCount.value = parsed.entries.length;
    importReport.value = parsed.dropped;
  } catch (err) {
    const code = err instanceof Error ? err.message : "";
    importError.value = t(IMPORT_ERRORS[code] ?? "wb.import.error");
  }
}

/**
 * 作者自己已經有的世界書。一本書可以綁給好幾張卡，重建一本一樣的等於之後每張卡各改一次。
 * 拿不到（沒登入、舊版上游）就整塊不出現，不擋建卡。
 */
const mine = ref<WorldbookSummary[]>([]);
const reuseId = ref("");
async function loadMine() {
  reuseId.value = "";
  try {
    const token = await session.accessToken();
    if (!token) return;
    mine.value = await fetchMyWorldbooks(token);
  } catch {
    mine.value = [];
  }
}
// 掛載時抓一次，放掉手上那本之後再抓一次——中間可能在別的地方多了幾本
watch(() => props.bound, (bound) => {
  if (!bound) {
    importedCount.value = 0;
    importedAsNew.value = false;
    importReport.value = [];
    importError.value = "";
    void loadMine();
  }
}, { immediate: true });

/**
 * 刪掉選中的那本。社群站沒有另外的世界書管理頁，作者累積的舊書就在這個清單裡清。
 * 還綁在卡上的不給刪（上游也會拒絕）：刪了那些卡會靜靜少一份設定。
 */
const selected = computed(() => mine.value.find((b) => b.worldbookId === reuseId.value) ?? null);
const deleteError = ref("");
async function removeSelected() {
  const book = selected.value;
  if (!book || book.usedByCards) return;
  deleteError.value = "";
  const ok = await confirmDialog({
    title: t("wb.delete.confirmTitle", { name: book.name }),
    message: t("wb.delete.confirmMessage", { n: book.entryCount }),
    confirmText: t("wb.delete"),
    danger: true,
  });
  if (!ok) return;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    await deleteWorldbook(book.worldbookId, token);
    await loadMine();
  } catch (err) {
    deleteError.value = err instanceof ApiError && err.code === "asset_in_use" ? t("wb.delete.inUse") : t("wb.delete.failed");
  }
}
function pickExisting() {
  const book = mine.value.find((b) => b.worldbookId === reuseId.value);
  if (book) emit("pick", book);
}

/** 條目摘要：不進彈窗也看得出這本書裡有什麼。 */
const preview = computed(() =>
  props.modelValue
    .map((entry) => entry.name.trim() || entry.keywords[0] || "")
    .filter(Boolean)
    .slice(0, 8),
);
</script>

<template>
  <section class="wb">
    <div v-if="loading || loadFailed" class="panel wb__load" :aria-busy="loading">
      <p v-if="loading" class="subtle" role="status">{{ $t("state.loading") }}</p>
      <template v-else>
        <p class="notice notice--error" role="alert">{{ $t("state.loadFailed") }}</p>
        <button type="button" class="btn" @click="emit('retry')">{{ $t("resource.retry") }}</button>
      </template>
    </div>
    <template v-else>
    <div v-if="!bound" class="empty panel">
      <div class="empty__copy">
        <p class="muted">{{ $t("wb.empty") }}</p>
        <p v-if="totalCharsText !== null" class="subtle wb__count" data-worldbook-total>
          {{ $t("wb.totalChars", { n: totalCharsText }) }}
        </p>
      </div>
      <div class="empty__acts">
        <button type="button" class="btn btn--sm" @click="emit('create')">{{ $t("wb.create") }}</button>
        <button type="button" class="btn btn--sm btn--ghost" @click="fileInput?.click()">{{ $t("wb.import") }}</button>
      </div>
    </div>

    <!-- 已經有的書直接綁過來：同一本可以給好幾張卡用，改一次全部跟著變 -->
    <div v-if="!bound && mine.length" class="field reuse">
      <label for="wb-reuse">{{ $t("wb.reuse") }}</label>
      <div class="reuse__row">
        <select id="wb-reuse" v-model="reuseId" class="input">
          <option value="">{{ $t("wb.reuse.none") }}</option>
          <option v-for="book in mine" :key="book.worldbookId" :value="book.worldbookId">
            {{ $t("wb.reuse.option", { name: book.name, n: book.entryCount }) }}
          </option>
        </select>
        <button type="button" class="btn btn--sm" :disabled="!reuseId" @click="pickExisting">{{ $t("wb.reuse.pick") }}</button>
        <button type="button" class="btn btn--sm btn--ghost" :disabled="!selected || Boolean(selected.usedByCards)" @click="removeSelected">{{ $t("wb.delete") }}</button>
      </div>
      <span v-if="selected?.usedByCards" class="subtle">{{ $t("wb.delete.inUse") }}</span>
      <span v-else class="subtle">{{ $t("wb.reuse.hint") }}</span>
      <p v-if="deleteError" class="notice notice--error" role="alert">{{ deleteError }}</p>
    </div>

    <template v-else-if="bound">
      <div class="field">
        <label for="wb-name">{{ $t("wb.name") }}</label>
        <div class="reuse__row">
          <input id="wb-name" class="input" :value="bookName" maxlength="60" :readonly="metaLocked"
                 :placeholder="$t('wb.name.placeholder')"
                 @input="emit('update:bookName', ($event.target as HTMLInputElement).value)" />
          <button type="button" class="btn btn--sm btn--ghost" @click="emit('release')">{{ $t("wb.switch") }}</button>
        </div>
        <p v-if="(otherCards ?? 0) > 0" class="wb__shared" data-wb-shared>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z" />
            <path d="m3 12 9 4.5 9-4.5" />
            <path d="m3 16.5 9 4.5 9-4.5" />
          </svg>
          <span>{{ $t("wb.shared.hint", { n: otherCards }, otherCards ?? 0) }}</span>
        </p>
        <span v-if="metaLocked" class="subtle">{{ $t("wb.meta.locked") }}</span>
      </div>

      <div v-if="!metaLocked" class="field">
        <label for="wb-desc">{{ $t("wb.desc") }}</label>
        <input id="wb-desc" class="input" :value="bookDesc" maxlength="200"
               :placeholder="$t('wb.desc.placeholder')"
               @input="emit('update:bookDesc', ($event.target as HTMLInputElement).value)" />
        <span class="subtle">{{ $t("wb.desc.hint") }}</span>
      </div>

      <!-- 條目本體在彈窗裡；這裡只留一眼看得完的摘要與入口 -->
      <div class="wb__entries panel">
        <div class="wb__entries-head">
          <span class="subtle wb__count">
            <span>{{ $t("wb.count", { n: modelValue.length }) }}</span>
            <template v-if="totalCharsText !== null">
              <span aria-hidden="true"> · </span>
              <span data-worldbook-total>{{ $t("wb.totalChars", { n: totalCharsText }) }}</span>
            </template>
          </span>
          <button type="button" class="btn btn--sm btn--primary" ref="entriesButton" @click="open = true">{{ $t("wb.entries.manage") }}</button>
        </div>
        <ul v-if="preview.length" class="wb__names" aria-hidden="true">
          <li v-for="(name, i) in preview" :key="i" class="chip">{{ name }}</li>
          <li v-if="modelValue.length > preview.length" class="subtle wb__more">
            {{ $t("wb.entries.more", { n: modelValue.length - preview.length }) }}
          </li>
        </ul>
        <p v-else class="subtle">{{ $t("wb.entries.empty") }}</p>
      </div>

      <div class="acts">
        <button type="button" class="btn btn--sm btn--ghost" @click="fileInput?.click()">{{ $t("wb.import") }}</button>
        <button type="button" class="btn btn--sm btn--ghost" :disabled="!modelValue.length" @click="emit('exportBook')">{{ $t("wb.export") }}</button>
      </div>
    </template>

    <input ref="fileInput" type="file" accept=".png,.json,image/png,application/json" class="sr-only" @change="onImportFile" />
    <p v-if="importError" class="notice notice--error" role="alert">{{ importError }}</p>
    <div v-else-if="importedCount" class="notice" role="status">
      {{ $t(importedAsNew ? "wb.import.doneNew" : "wb.import.done", { n: importedCount }) }}
      <ul v-if="importReport.length" class="report">
        <li v-for="(note, i) in importReport" :key="i">{{ $t(note.key, note.params ?? {}) }}</li>
      </ul>
    </div>

    <WorldbookEntriesDialog v-if="open" :model-value="modelValue" :language="language" :entry-content-max="entryContentMax" :total-chars="totalCharsText"
                            :lore-packs="lorePacks" :save-card="saveCard" @update:lore-packs="emit('update:lorePacks', $event)"
                            @update:model-value="emit('update:modelValue', $event)" @close="closeEntries" />
    </template>
  </section>
</template>

<style scoped>
.wb { display: grid; gap: var(--s-4); min-width: 0; }
.wb__load { padding: var(--s-4); display: grid; gap: var(--s-3); justify-items: start; }
.wb__load p { margin: 0; }
.wb__load .btn { min-height: var(--h-lg); }
.empty { display: flex; gap: var(--s-3); align-items: center; justify-content: space-between; flex-wrap: wrap; padding: var(--s-4); }
.empty__copy { display: grid; gap: 2px; min-width: 0; }
.empty .muted, .empty .subtle { margin: 0; }
.empty__acts, .acts { display: flex; gap: var(--s-2); flex-wrap: wrap; }
.report { margin: var(--s-1) 0 0; padding-left: 1.1em; display: grid; gap: 2px; font-size: 12.5px; }
.reuse__row { display: flex; gap: var(--s-2); align-items: center; }
.reuse__row .input { flex: 1; min-width: 0; }
.wb__shared {
  display: flex; align-items: flex-start; gap: 6px;
  margin: 2px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--text-2);
}
.wb__shared svg { width: 14px; height: 14px; flex: none; margin-top: 2.5px; color: var(--text-3); }
.wb__shared:lang(ko) { word-break: keep-all; }
.wb__shared:lang(ja) { word-break: auto-phrase; }
.wb__entries { padding: var(--s-3); display: grid; gap: var(--s-2); }
.wb__entries-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--s-2) var(--s-3); }
.wb__count { font-variant-numeric: tabular-nums; }
.wb__names { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.wb__more { font-size: 12px; }
</style>
