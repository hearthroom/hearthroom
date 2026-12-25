/**
 * 一本世界書在編輯器裡的完整生命週期：從「還沒有」到建立、挑既有的、匯入、改條目、改書名、
 * 存檔（分段送、失敗可重試不重建）、讀回。原本住在建卡頁裡，只服務那張卡綁的那一本；
 * 世界卡的每個角色也各有一本私有世界書，走的是一模一樣的流程，所以搬出來共用——
 * 一本書一個實例，頁面只負責把實例接到 WorldbookEditor 上。
 *
 * 綁定是可選的：卡綁的那本存檔時順手綁到卡上（binding），角色的私有書不綁卡，
 * 只把 worldbookId 記進成員設定。
 */
import { computed, reactive, type ComputedRef } from "vue";
import {
  createWorldbook,
  fetchMyWorldbooks,
  fetchRoleWorldbooks,
  fetchWorldbookEntries,
  findWorldbookByName,
  unbindWorldbook,
  patchWorldbookDocument,
  reorderWorldbookEntries,
  type WorldbookDocumentEntry,
  type WorldbookMetadataPatch,
  type WorldbookSummary,
} from "./api";
import type { WorldbookEntryDraft } from "./role-draft";

export interface WorldbookDraftDeps {
  /** 未命名條目的預設名。 */
  untitled: () => string;
  /** 建新書時的預設書名（通常是角色名）。 */
  fallbackName: () => string;
  /** 建新書的語區。 */
  language: () => string;
  /** 書名撞到作者另一本書時的錯誤訊息。 */
  nameTaken?: (name: string) => string;
  /** 分段送出時的進度（null＝結束）。 */
  onProgress?: (progress: { done: number; total: number } | null) => void;
}

/** 一個要送出去的操作，連同它對應的本地條目（delete 沒有），送成功後拿來對齊本地狀態。 */
interface WorldbookOp { op: WorldbookDocumentEntry; entry?: WorldbookEntryDraft }

// Unsaved rows have no server ID. Preserve their identity across the dialog's
// row copies so a create receipt still reaches the row the author is editing.
const localEntryKey = Symbol("worldbookEntry");
type WorkingEntry = WorldbookEntryDraft & { [localEntryKey]?: symbol };

/**
 * 一次送多少個操作。幾百條的匯入切成幾段送：每段幾秒內完成，不會撞到反向代理的逾時；
 * 每段成功就把本地狀態對齊伺服器，中途斷線再按一次儲存只會送剩下的，不會重建已經建好的條目。
 */
const OPS_PER_REQUEST = 100;

/** 編輯器書名欄位的字數上限（WorldbookEditor.vue #wb-name maxlength="60"；上游上限為 120 runes）。 */
const WORLDBOOK_NAME_MAX_UNITS = 60;

/**
 * 替撞名且已綁在其他卡（或查不到綁定狀態）的世界書產生可分辨的新書名（如「原名 (2)」）。
 * 依 UTF-16 長度貼合 <input maxlength="60">，並按碼點切分避免把 emoji 拆成孤立代理項。
 */
function formatSuffixedWorldbookName(base: string, n: number): string {
  const trimmed = base.trim();
  if (!trimmed) return "";
  const suffix = ` (${n})`;
  const maxBaseUnits = Math.max(0, WORLDBOOK_NAME_MAX_UNITS - suffix.length);
  let head = "";
  let units = 0;
  for (const ch of trimmed) {
    if (units + ch.length > maxBaseUnits) break;
    head += ch;
    units += ch.length;
  }
  head = head.trimEnd();
  return head ? `${head}${suffix}` : suffix.trim();
}

async function nextAvailableWorldbookName(token: string, base: string, existingName: string): Promise<string> {
  const queryPrefix = formatSuffixedWorldbookName(base, 99).replace(/ \(99\)$/, "").trim() || base.trim();
  const existing = await fetchMyWorldbooks(token, queryPrefix).catch(() => []);
  const taken = new Set<string>([base.trim(), existingName.trim()]);
  for (const item of existing) {
    const name = item.name.trim();
    if (name) taken.add(name);
  }
  let n = 2;
  let candidate = formatSuffixedWorldbookName(base, n);
  while (taken.has(candidate)) {
    n += 1;
    candidate = formatSuffixedWorldbookName(base, n);
  }
  return candidate;
}

export interface StoredWorldbookDraft { name: string; format?: "tavern"; entries: WorldbookEntryDraft[] }

export function useWorldbookDraft(deps: WorldbookDraftDeps) {
  // Each row tracks its own nested edits. Repeated dirty checks must not stringify both
  // entire books (including thousands of unchanged contents) on every keystroke.
  const encoded = new WeakMap<WorldbookEntryDraft, ComputedRef<string>>();
  const snapshot = (entry: WorldbookEntryDraft) => {
    let value = encoded.get(entry);
    if (!value) { value = computed(() => JSON.stringify(entry)); encoded.set(entry, value); }
    return value.value;
  };
  let loadTarget: { roleId: string } | { bookId: string; name: string } | null = null;
  // 遞增代次：防止背景中的 importReplacing／importAsNew 查詢回來時蓋掉作者剛切換、建立或新匯入的書。
  let stateGen = 0;
  // importAsNew 已先同步脫離原書，背景查重名中；若作者立刻按存檔，saveBook 先等它定名再建書。
  let pendingNameResolve: Promise<void> | null = null;
  async function readBook(token: string, bookId: string, name: string) {
    const entries = await fetchWorldbookEntries(bookId, token);
    const query = name.trim();
    const meta = await fetchMyWorldbooks(token, query)
      .then((mine) => mine.find((b) => b.worldbookId === bookId) ?? null)
      .catch(() => null);
    // Commit a complete entry baseline only after the read succeeds. Metadata
    // may still be unavailable; that locks renaming without hiding the entries.
    book.id = bookId; book.name = meta?.name ?? name; book.desc = meta?.description ?? ""; book.meta = meta;
    book.entries = entries;
    book.original = JSON.parse(JSON.stringify(entries));
  }
  const book = reactive({
    id: "",
    name: "",
    desc: "",
    /**
     * 這本書在上游現在長什麼樣。改書名或描述時，其餘欄位要照這份原樣送回去——
     * 上游的更新是整份覆蓋。拿不到就不送 metadata：寧可改名沒生效，也不要把別處
     * （站內 App、寫卡助手）填好的圖示、標籤、可見性清成空的。
     */
    meta: null as WorldbookSummary | null,
    /** 匯入酒館／MMD 世界書時是 "tavern"：上游會讓這本書先走酒館自己的關鍵字規則。 */
    format: undefined as "tavern" | undefined,
    entries: [] as WorldbookEntryDraft[],
    original: [] as WorldbookEntryDraft[],
    /** 其餘已綁定書只供送審字數計算，不加入目前書的編輯／保存差分。 */
    otherBoundBooks: [] as { id: string; entries: WorldbookEntryDraft[] }[],
    reviewEntries(): WorldbookEntryDraft[] {
      // 換成本來就綁著的另一本時，使用它的即時草稿，避免重複計入快照。
      return [...book.otherBoundBooks.filter((b) => b.id !== book.id).flatMap((b) => b.entries), ...book.entries];
    },
    /** 剛匯入、還沒送出去的那本。儲存時要先建再寫。 */
    pending: false,
    /** 挑了作者已經有的一本：書已存在，缺的只有「綁到這張卡」那一步。 */
    bindPending: false,
    /**
     * 上游現在綁在卡上的那本。上游的綁定是追加的：換成別本時舊的要明確解綁，否則重新進編輯頁
     * 讀到的還是舊書，對話也兩本一起用（2026-09-27 作者回報）。放掉手上那本時這個值留著，存檔時才解。
     */
    boundId: "",
    loading: false,
    loadFailed: false,

    reset() {
      stateGen += 1;
      loadTarget = null; book.loading = false; book.loadFailed = false;
      book.id = ""; book.name = ""; book.desc = ""; book.meta = null; book.format = undefined;
      book.otherBoundBooks = [];
      book.entries = []; book.original = []; book.pending = false; book.bindPending = false; book.boundId = "";
    },
    /** 有沒有沒存的改動。 */
    dirty(): boolean {
      return book.entries.length !== book.original.length || book.entries.some((entry, index) => snapshot(entry) !== snapshot(book.original[index])) || book.pending || book.bindPending || book.metadataChanged()
        || (Boolean(book.boundId) && book.boundId !== book.id);
    },
    hasContent(): boolean {
      return book.entries.some((e) => e.content.trim());
    },
    /** 除了目前這張卡以外，還有幾張卡正在使用這本世界書。拿不到計數或尚未落庫時回 0。 */
    otherCards(): number {
      if (!book.id) return 0;
      const used = book.meta?.usedByCards;
      if (typeof used !== "number" || !Number.isFinite(used) || used <= 0) return 0;
      const alreadyBoundHere = !book.bindPending || book.boundId === book.id || book.otherBoundBooks.some((b) => b.id === book.id);
      return Math.max(0, alreadyBoundHere ? used - 1 : used);
    },
    /** 本機草稿要記的那份（只有還沒送出去的書才記）。 */
    stored(): StoredWorldbookDraft | null {
      return book.pending ? { name: book.name, format: book.format, entries: book.entries } : null;
    },
    restore(stored: StoredWorldbookDraft | null | undefined) {
      if (!stored?.entries?.length) return;
      stateGen += 1;
      book.pending = true;
      book.name = stored.name;
      book.format = stored.format;
      book.entries = stored.entries;
    },

    createDraft() {
      stateGen += 1;
      book.pending = true;
      book.name = book.name || deps.fallbackName();
      if (!book.entries.length) {
        book.entries = [{ name: "", content: "", keywords: [], secondaryKeywords: [], isEnabled: true, isConstant: false, semanticRecall: true, category: "custom" }];
      }
    },
    /**
     * 挑了作者已經有的一本：先把條目讀進來再認這本書。
     * 讀不出來就整個放掉，不留一個「已綁定但看起來是空的」狀態——作者會照著那個空清單重打一遍，
     * 存下去就在原本那本書裡多出一整份重複的條目。
     */
    async pick(bookSummary: WorldbookSummary, token: string) {
      stateGen += 1;
      const entries = await fetchWorldbookEntries(bookSummary.worldbookId, token);
      book.id = bookSummary.worldbookId;
      book.name = bookSummary.name;
      book.entries = entries;
      book.original = JSON.parse(JSON.stringify(entries));
      book.bindPending = true;
      book.format = undefined;
      book.meta = bookSummary;
      book.desc = bookSummary.description ?? "";
      loadTarget = { bookId: bookSummary.worldbookId, name: bookSummary.name };
    },
    /**
     * 放掉手上這本，回到空狀態重挑。original 一定要一起清空：留著的話，下一本書的差分會拿舊書的
     * 條目去算，送出去就是往新書裡刪一批根本不存在的條目。
     */
    release() {
      const bound = book.boundId;
      const others = book.otherBoundBooks;
      book.reset();
      book.boundId = bound;
      book.otherBoundBooks = others;
    },
    /**
     * 匯入一本世界書：整本覆蓋，不併入。手上有書就覆蓋手上這本；還沒有書、而作者已經有一本同名的，
     * 只有那本沒有綁在任何其他卡上才覆蓋那一本（2026-09-27 防重複書規則）；
     * 已綁在別張卡、或查不到綁定狀態時，不動那一本，替這張卡建新書並加可分辨字尾。
     * 作者要的是「照檔案來」，幾百條逐條確認不可能，所以不做合併。
     */
    async importReplacing(payload: { name: string; entries: WorldbookEntryDraft[]; format?: "tavern" }, token: string | null) {
      const gen = ++stateGen;
      let nextPayload = payload;
      if (!book.id && !book.pending && token) {
        const wanted = (payload.name || deps.fallbackName()).trim();
        if (wanted) {
          let lookupFailed = false;
          let same: WorldbookSummary | null = null;
          try {
            same = await findWorldbookByName(token, wanted);
          } catch {
            lookupFailed = true;
          }
          if (gen !== stateGen) return;
          if (lookupFailed) {
            const fallback = formatSuffixedWorldbookName(wanted, 2);
            nextPayload = { ...payload, name: fallback === wanted ? formatSuffixedWorldbookName(wanted, 3) : fallback };
          } else if (same) {
            const knownBindings = typeof same.usedByCards === "number" && Number.isFinite(same.usedByCards) && same.usedByCards >= 0
              ? same.usedByCards
              : null;
            const ownBinding = book.boundId === same.worldbookId || book.otherBoundBooks.some((b) => b.id === same.worldbookId) ? 1 : 0;
            if (knownBindings !== null && knownBindings <= ownBinding) {
              const pickGen = stateGen + 1;
              await book.pick(same, token);
              if (pickGen !== stateGen) return;
            } else {
              const uniqueName = await nextAvailableWorldbookName(token, wanted, same.name);
              if (gen !== stateGen) return;
              nextPayload = { ...payload, name: uniqueName };
            }
          }
        }
      }
      book.imported(nextPayload);
    },
    /**
     * 共用世界書匯入時選「替這張卡另建一本」：立即同步脫離原本共用的書（保留 boundId 以便存檔時解綁舊書），
     * 再於背景查詢作者既有書單避開撞名（如「原名 (2)」「原名 (3)」）。若作者在查詢回來前立刻按儲存，
     * saveBook 會先等定名完成再建書，絕不會寫回原本共用的書。
     */
    async importAsNew(payload: { name: string; entries: WorldbookEntryDraft[]; format?: "tavern" }, token: string | null) {
      const currentName = book.name.trim();
      const base = (payload.name || currentName || deps.fallbackName()).trim();
      const makeFallback = (raw: string) => {
        const cand = formatSuffixedWorldbookName(raw, 2);
        return cand === raw ? formatSuffixedWorldbookName(raw, 3) : cand;
      };
      const initialName = base && base === currentName ? makeFallback(base) : base;
      // 同步脫離原書並帶入新條目：不留任何空窗讓 Save 誤改舊書或讓共用提示殘留。
      book.release();
      book.imported({ ...payload, name: initialName });
      const gen = ++stateGen;
      if (!base || !token) return;
      const resolveTask = (async () => {
        let resolvedName = initialName;
        if (base === currentName) {
          resolvedName = await nextAvailableWorldbookName(token, base, currentName);
        } else {
          let lookupFailed = false;
          let same: WorldbookSummary | null = null;
          try {
            same = await findWorldbookByName(token, base);
          } catch {
            lookupFailed = true;
          }
          if (lookupFailed) {
            resolvedName = makeFallback(base);
          } else if (same) {
            resolvedName = await nextAvailableWorldbookName(token, base, same.name);
          }
        }
        if (gen !== stateGen) return;
        if (book.name === initialName) book.name = resolvedName;
      })();
      pendingNameResolve = resolveTask;
      try {
        await resolveTask;
      } finally {
        if (pendingNameResolve === resolveTask) pendingNameResolve = null;
      }
    },
    /** 從酒館世界書檔匯入的條目，取代手上的條目。還沒綁書就先把書建起來，名字用檔裡的、沒有就用預設名。 */
    imported(payload: { name: string; entries: WorldbookEntryDraft[]; format?: "tavern" }) {
      if (!book.id && !book.pending) {
        book.pending = true;
        book.name = payload.name || deps.fallbackName();
      }
      if (payload.format) book.format = payload.format;
      // 匯入的條目一律沒有 entryId：它們在上游還不存在，儲存時要走 create。
      book.entries = payload.entries.map((entry) => ({ ...entry, entryId: undefined }));
    },

    /**
     * 這張卡綁著的世界書。介面一次只編一本，而上游允許綁多本：取最後綁上的那本，
     * 那是作者最近一次選的（清單照綁定時間排）。
     */
    async loadBound(token: string, roleId: string) {
      stateGen += 1;
      loadTarget = { roleId };
      book.loading = true; book.loadFailed = false;
      try {
        const bound = await fetchRoleWorldbooks(roleId, token);
        const latest = bound[bound.length - 1];
        if (latest) {
          const others = await Promise.all(bound.slice(0, -1).map(async (b) => ({
            id: b.worldbookId, entries: await fetchWorldbookEntries(b.worldbookId, token),
          })));
          await readBook(token, latest.worldbookId, latest.name);
          book.boundId = latest.worldbookId;
          book.otherBoundBooks = others;
        } else {
          book.reset();
          loadTarget = { roleId };
        }
      } catch {
        book.loadFailed = true;
      } finally {
        book.loading = false;
      }
    },
    /** 用 id 讀一本。條目未知時保留上次基準並禁止保存；元資訊未知只鎖書名。 */
    async load(token: string, bookId: string, name = "") {
      stateGen += 1;
      loadTarget = { bookId, name };
      book.loading = true; book.loadFailed = false;
      try {
        await readBook(token, bookId, name);
      } catch {
        book.loadFailed = true;
      } finally {
        book.loading = false;
      }
    },
    async retryLoad(token: string) {
      if (book.loading || !loadTarget) return;
      if ("roleId" in loadTarget) await book.loadBound(token, loadTarget.roleId);
      else await book.load(token, loadTarget.bookId, loadTarget.name);
    },

    /** 書名不重複：作者另一本已經叫這個名字就不建、不改名，請作者換名或直接用那一本。查不到就放行。 */
    async assertNameFree(token: string, name: string) {
      const same = await findWorldbookByName(token, name).catch(() => null);
      if (same && same.worldbookId !== book.id) throw new Error(deps.nameTaken?.(name.trim()) ?? "worldbook_name_taken");
    },
    /** 條目順序跟上游存的不一樣。 */
    orderChanged(): boolean {
      const now = book.entries.map((entry) => entry.entryId).filter(Boolean).join(",");
      const before = book.original.map((entry) => entry.entryId).filter(Boolean).join(",");
      return now !== before;
    },
    /** 書名或描述跟上游現在的值不一樣。拿不到上游那份就一律當沒改——沒有基準就沒有差分。 */
    metadataChanged(): boolean {
      const meta = book.meta;
      if (!meta || !meta.visibility) return false;
      return book.name.trim() !== meta.name || book.desc !== meta.description;
    },
    /** 草稿與上次存下的樣子比對，算出要 create / update / delete 哪些條目。 */
    ops(): WorldbookOp[] {
      const ops: WorldbookOp[] = [];
      const keptIds = new Set(book.entries.map((e) => e.entryId).filter(Boolean) as string[]);
      for (const before of book.original) {
        if (before.entryId && !keptIds.has(before.entryId)) ops.push({ op: { op: "delete", entryId: before.entryId } });
      }
      for (const entry of book.entries) {
        // 空條目不送：作者按了「新增」又沒填，那不是一條要存的資料。
        if (!entry.entryId && !entry.content.trim()) continue;
        const payload = {
          name: entry.name.trim() || entry.keywords[0] || deps.untitled(),
          content: entry.content,
          keywords: entry.keywords,
          secondaryKeywords: entry.secondaryKeywords ?? [],
          ...(entry.matchOptions ? { matchOptions: entry.matchOptions } : {}),
          isEnabled: entry.isEnabled,
          isConstant: entry.isConstant,
          ...(entry.semanticRecall !== undefined ? { semanticRecall: entry.semanticRecall } : {}),
          ...(entry.category ? { category: entry.category } : {}),
          ...(entry.triggerRegion ? { triggerRegion: entry.triggerRegion } : {}),
        };
        if (!entry.entryId) ops.push({ op: { op: "create", ...payload }, entry });
        else if (JSON.stringify(entry) !== JSON.stringify(book.original.find((e) => e.entryId === entry.entryId))) {
          ops.push({ op: { op: "update", entryId: entry.entryId, ...payload }, entry });
        }
      }
      return ops;
    },

    /**
     * 存這本書。回傳書的 id（沒有東西可存、也沒有書時回空字串）。
     * bindRoleId：存檔時順手綁到這張卡（卡綁的那本才給；角色的私有書不給）。
     */
    async save(token: string, options: { bindRoleId?: string } = {}): Promise<string> {
      const id = await book.saveBook(token, options);
      // 先綁新的再解舊的：解綁失敗最多是多綁一本，下次存檔再解，不會讓卡一本都沒有
      if (options.bindRoleId && book.boundId && book.boundId !== id) {
        await unbindWorldbook(book.boundId, options.bindRoleId, token);
        book.boundId = "";
      }
      if (options.bindRoleId) {
        // 已保存的當前書不再是「其餘書」；之後再換書時它會被解綁，不能復活舊快照。
        book.otherBoundBooks = book.otherBoundBooks.filter((b) => b.id !== id);
        if (id) book.boundId = id;
      }
      return id;
    },
    async saveBook(token: string, options: { bindRoleId?: string }): Promise<string> {
      if (pendingNameResolve) await pendingNameResolve;
      if (book.loading || book.loadFailed) throw new Error("worldbook_not_loaded");
      const sentEntries = book.entries;
      const ops = book.ops();
      const needsBook = book.pending || Boolean(book.id);
      const metaDirty = book.metadataChanged();
      const orderDirty = book.orderChanged();
      if (!needsBook || (!ops.length && book.id && !book.bindPending && !metaDirty && !orderDirty)) return book.id;
      for (const { op, entry } of ops) {
        if (op.op === "create" && entry) (entry as WorkingEntry)[localEntryKey] ??= Symbol();
      }

      let bookId = book.id;
      let firstBind = book.bindPending && Boolean(options.bindRoleId);
      if (!bookId) {
        if (!ops.length) {
          // 按了「建一本」卻一條都沒填：不建空書。旗標與那幾條空條目要一起放掉，
          // 否則空條目跟（空的）原始清單永遠對不上，這張卡永遠算「有未儲存的修改」。
          book.pending = false;
          book.entries = [];
          book.original = [];
          return "";
        }
        const createdName = book.name.trim() || deps.fallbackName();
        await book.assertNameFree(token, createdName);
        bookId = await createWorldbook(
          {
            name: createdName,
            ...(book.desc.trim() ? { description: book.desc.trim() } : {}),
            language: deps.language(),
            ...(book.format ? { format: book.format } : {}),
          },
          token,
        );
        // 新建的書上游一律落成 private，尚未綁卡所以 usedByCards 先記 0；待下方綁定成功時由 markBoundMeta 遞增一次。
        book.meta = { worldbookId: bookId, name: createdName, description: book.desc.trim(), entryCount: 0, iconUrl: "", visibility: "private", tags: "", usedByCards: 0 };
        // 書建好就記住：之後任何一段失敗，重試都寫同一本，不會每按一次就多一本孤兒書。
        book.id = bookId;
        book.pending = false;
        firstBind = Boolean(options.bindRoleId);
        // If the first document write fails, retry the binding on the same book.
        book.bindPending = firstBind;
      }
      const binding = options.bindRoleId ? { binding: { roleId: options.bindRoleId } } : {};
      // 剛挑選的書在本卡首次落庫（卡級綁定或世界卡成員私有書存檔）後，本卡計入 usedByCards 並解除 bindPending。
      let pendingAttachment = book.bindPending && book.boundId !== bookId && !book.otherBoundBooks.some((b) => b.id === bookId);
      const markBoundMeta = () => {
        if (pendingAttachment && book.meta && typeof book.meta.usedByCards === "number") {
          book.meta = { ...book.meta, usedByCards: book.meta.usedByCards + 1 };
        }
        pendingAttachment = false;
      };
      // 挑了一本現成的、或只改了書名：條目一個字沒動也還是得送一次
      if (!ops.length) {
        const metadata = metaDirty ? book.metadataPatch() : undefined;
        if (metadata) await book.assertNameFree(token, metadata.name);
        if (firstBind || metadata) {
          await patchWorldbookDocument(bookId, { ...(metadata ? { metadata } : {}), ...(firstBind ? binding : {}) }, token);
          markBoundMeta();
          book.bindPending = false;
          if (metadata) book.acceptMetadata(metadata);
        } else if (pendingAttachment) {
          // 世界卡角色剛挑了一本既有的書且沒改條目：儲存成員設定後本卡即成為使用者，解除 bindPending 並對齊 usedByCards。
          markBoundMeta();
          book.bindPending = false;
        }
        await book.saveOrder(bookId, token, sentEntries);
        book.original = JSON.parse(JSON.stringify(sentEntries));
        return bookId;
      }
      const metadata = metaDirty ? book.metadataPatch() : undefined;
      if (metadata) await book.assertNameFree(token, metadata.name);
      deps.onProgress?.({ done: 0, total: ops.length });
      try {
        for (let i = 0; i < ops.length; i += OPS_PER_REQUEST) {
          const chunk = ops.slice(i, i + OPS_PER_REQUEST);
          // 綁定與書名跟第一段一起送；上游的綁定是覆蓋式的，重送也不會出事
          const result = await patchWorldbookDocument(
            bookId,
            { ...(i === 0 && metadata ? { metadata } : {}), entries: chunk.map((c) => c.op), ...(firstBind ? binding : {}) },
            token,
          );
          if (i === 0 && metadata) book.acceptMetadata(metadata);
          markBoundMeta();
          firstBind = false;
          book.bindPending = false;
          book.reconcileChunk(chunk, result?.createdEntryIds ?? [], sentEntries);
          deps.onProgress?.({ done: Math.min(i + chunk.length, ops.length), total: ops.length });
        }
      } finally {
        deps.onProgress?.(null);
      }
      await book.saveOrder(bookId, token, sentEntries);
      // Canonicalize untouched input. The dialog replaces the draft array on edit,
      // so a late edit still needs the readback as a baseline for the next save.
      const serverEntries = await fetchWorldbookEntries(bookId, token).catch(() => null);
      if (book.entries === sentEntries) {
        book.entries = serverEntries ?? sentEntries;
        book.original = JSON.parse(JSON.stringify(book.entries));
      } else if (serverEntries) {
        book.original = serverEntries;
      }
      return bookId;
    },

    /**
     * 條目順序。上游那邊常駐條目每輪有上限，擠不下時留的是排在前面的幾條——
     * 不送這一趟，順序在上游全是 0，實際留誰退到按條目 id 比大小。
     * 排在條目增刪改之後：剛建的條目要先拿到 id 才排得進去。順序沒動就不送。
     */
    async saveOrder(bookId: string, token: string, entries: WorldbookEntryDraft[]) {
      const ids = entries.map((entry) => entry.entryId).filter(Boolean) as string[];
      if (ids.length < 2) return;
      const before = book.original.map((entry) => entry.entryId).filter(Boolean) as string[];
      if (before.join(",") === ids.join(",")) return;
      await reorderWorldbookEntries(bookId, ids, token);
    },
    /** 一段送成功之後：刪掉的從原始清單移除、改過的更新原始清單、新建的拿到 id 並加進原始清單。 */
    reconcileChunk(chunk: WorldbookOp[], createdIds: string[], sentEntries: WorldbookEntryDraft[]) {
      const editedRows = book.entries === sentEntries ? null : new Map(
        book.entries.map(row => [(row as WorkingEntry)[localEntryKey], row]),
      );
      let k = 0;
      for (const { op, entry } of chunk) {
        if (op.op === "delete") {
          book.original = book.original.filter((e) => e.entryId !== op.entryId);
        } else if (op.op === "update" && entry) {
          book.original = book.original.map((e) => (e.entryId === entry.entryId ? JSON.parse(JSON.stringify(entry)) : e));
        } else if (op.op === "create" && entry) {
          const id = createdIds[k++];
          if (!id) continue;
          entry.entryId = id;
          const key = (entry as WorkingEntry)[localEntryKey];
          const current = key && editedRows?.get(key);
          if (current) current.entryId = id;
          book.original.push(JSON.parse(JSON.stringify(entry)));
        }
      }
    },
    /**
     * 改書名／描述要送的那一份。上游是整份覆蓋，所以圖示、標籤、可見性照上游現況原樣帶回去。
     * 可見性缺值時上游會把它正規化成 private——那等於偷偷把一本公開的書收起來，所以讀不到現況就不送。
     */
    metadataPatch(): WorldbookMetadataPatch | undefined {
      const base = book.meta;
      if (!base || !base.visibility) return undefined;
      return {
        name: book.name.trim() || base.name,
        description: book.desc,
        iconUrl: base.iconUrl ?? "",
        visibility: base.visibility,
        tags: (base.tags ?? "").split(",").map((tag) => tag.trim()).filter(Boolean),
      };
    },
    /** 送成功了：基準跟著往前走，同一份不會在下次儲存又送一遍。 */
    acceptMetadata(metadata: WorldbookMetadataPatch) {
      if (!book.meta) return;
      book.meta = { ...book.meta, name: metadata.name, description: metadata.description };
    },
  });
  return book;
}

export type WorldbookDraft = ReturnType<typeof useWorldbookDraft>;
