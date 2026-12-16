import { reactive } from "vue";
import type { UpdateIntent } from "../../../shared/card-update";
export interface ConfirmValues { text:string; id?:string; date?:string; update:UpdateIntent }
export const publicationDrafts=new Map<string,UpdateIntent & {pending?:boolean}>();

/**
 * 站台自己的確認彈窗。
 *
 * 瀏覽器原生的 confirm／prompt 長得跟站台無關——不跟深淺色、不跟主題、不跟字體，
 * 一跳出來就是另一個世界。所以全站不用它們；要問使用者「確定嗎」，一律走這裡。
 * （關分頁前的 beforeunload 是瀏覽器強制的原生框，換不掉，那一個例外。）
 *
 * 用法跟 window.confirm 一樣簡單：`if (!(await confirmDialog({ message }))) return;`
 * 畫面由 components/ConfirmDialog.vue 負責，掛在 App.vue，一次只會有一個。
 */
export interface ConfirmChoice<T extends string = string> {
  value: T;
  label: string;
  tone?: "primary" | "subdued" | "default";
}

export interface ConfirmOptions {
  publication?: {key:string; nextMajorUpdateAt?:number; updateCooldownExempt?:boolean; reloadEligibility?:()=>Promise<{nextMajorUpdateAt:number;updateCooldownExempt?:boolean}>};
  onConfirm?:(values:ConfirmValues)=>Promise<void>;
  valid?:()=>boolean;
  title?: string;
  message: string;
  /** Destructive selection preview; plain text names and optional cover thumbnails. link: a site path, opened in a new tab so nothing unsaved here is lost. */
  items?: { name: string; image?: string; note?: string; link?: { to: string; text: string } }[];
  moreText?: string;
  busyText?: string;
  subject?: string;
  consequences?: string[];
  /** Shown before the message, for a fact the reader needs before the consequences. */
  lead?: string;
  warning?: string;
  hint?: string;
  failureText?: string;
  pendingText?: string;
  retryText?: string;
  pendingConfirmText?: string;
  /** A read-only result check after an uncertain write, when resubmission is inappropriate. */
  onPending?: () => Promise<void>;
  /** 一段要讓人複製的文字（例如網址），畫成可全選的方塊 */
  detail?: string;
  confirmText?: string;
  cancelText?: string;
  /** 破壞性動作：確認鍵用警示色，焦點先落在取消鍵 */
  danger?: boolean;
  /**
   * 只配 danger 用：低權重的危險確認（確認鍵是透明底、警示色字與細框，不是實心紅；手機上取消在上）。
   * 給編輯頁「歸零／清空數字」這類常在管理區裡出現、又不該變成畫面上最醒目按鈕的操作。沒給就照舊。
   */
  dangerAppearance?: "subdued";
  /** 焦點先落在取消鍵（不是危險操作，但預設應該留在原處，例如「直接簽到」會讓連續天數退回） */
  focusCancel?: boolean;
  /** Keep the title/actions visible while a full review reason scrolls. */
  scrollMessage?:boolean;
  /** Keep Korean words and Japanese phrases together in localized product copy. */
  phraseWrap?:boolean;
  /** 只有一顆「知道了」，沒有取消 */
  single?: boolean;
  /** 多選一直排按鈕：點任一顆回傳該選項 value；取消或 Esc 回 null。預設焦點不落在 subdued 破壞動作。 */
  choices?: ConfirmChoice[];
  /** 確認鍵不用主色：這個彈層只是告知，按下去沒有做任何事（配 single 用） */
  plain?: boolean;
  /** A definitive denial leaves only the cancel action. */
  cancelOnly?: boolean;
  /**
   * 要使用者照著打一遍才能按確認的字（例如角色名稱）。給「刪掉就回不來」的動作用：
   * 多一道手工，按錯的機率就小得多。比對前後空白忽略，其餘要一字不差。
   */
  requireText?: string;
  /** 打字框的提示；沒給就用 requireText 本身 */
  placeholder?: string;
  /** 一格選填的文字（例如原作）：有 initial 就先填好；suggestions 給瀏覽器的建議清單 */
  field?: {
    label: string; placeholder?: string; hint?: string; maxlength?: number; initial?: string;
    required?:boolean; multiline?:boolean;
    /** 有 lookup 就是「打字找候選」的一格：候選帶編號，選了回 id；initialId 是先填好的那個編號 */
    initialId?: string;
    lookup?: (q: string) => Promise<{ id: string; label: string; description?: string }[]>;
  };
  /** 一格必填的日期（YYYY-MM-DD），排在文字欄位上面 */
  date?: { label: string; hint?: string; initial: string };
  /** 一個勾選框（例如「同時登出其他線路」）：initial 是預設勾不勾，hint 是下面一行小字 */
  check?: { label: string; hint?: string; initial: boolean };
}

interface Pending extends ConfirmOptions { resolve: (ok: boolean, text: string, id?: string, checked?: boolean, update?:UpdateIntent) => void }

export const confirmState = reactive<{ current: Pending | null }>({ current: null });

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  // 前一個還沒回答就來了新的：舊的當取消，不讓兩個疊在一起
  confirmState.current?.resolve(false, "");
  return new Promise((resolve) => { confirmState.current = { ...opts, resolve: (ok) => resolve(ok) }; });
}

/** 直排多選確認：點選任一動作回傳其 value，取消／點遮罩／Esc 回 null。 */
export function confirmChoice<T extends string>(
  opts: Omit<ConfirmOptions, "choices" | "confirmText" | "single" | "danger" | "dangerAppearance"> & { choices: ConfirmChoice<T>[] },
): Promise<T | null> {
  confirmState.current?.resolve(false, "");
  return new Promise((resolve) => {
    confirmState.current = {
      ...opts,
      choices: opts.choices,
      resolve: (ok, chosen) => resolve(ok ? (chosen as T) : null),
    };
  });
}

/** 帶一格文字的確認：確認回填的字（有 lookup 時連對上的編號），取消回 null。 */
export function confirmForm(opts: ConfirmOptions & { field: NonNullable<ConfirmOptions["field"]> }): Promise<{ text: string; id?: string; checked?: boolean;update?:UpdateIntent } | null> {
  confirmState.current?.resolve(false, "");
  return new Promise((resolve) => { confirmState.current = { ...opts, resolve: (ok, text, id, checked,update) => resolve(ok ? { text, ...(checked !== undefined ? {checked} : {}), ...(id ? { id } : {}), ...(update?{update}:{}) } : null) }; });
}

/** 帶一個勾選框的確認：確認回勾選狀態，取消回 null。 */
export function confirmCheck(opts: ConfirmOptions & { check: NonNullable<ConfirmOptions["check"]> }): Promise<{ checked: boolean } | null> {
  confirmState.current?.resolve(false, "");
  return new Promise((resolve) => { confirmState.current = { ...opts, resolve: (ok, _text, _id, checked) => resolve(ok ? { checked: !!checked } : null) }; });
}

/** 要求照打的字有沒有打對。 */
export function confirmTextMatches(opts: Pick<ConfirmOptions, "requireText">, typed: string): boolean {
  if (!opts.requireText) return true;
  return typed.trim() === opts.requireText.trim();
}

/**
 * 由彈窗元件呼叫：把答案交回去並關掉。
 * 有 requireText 的彈窗，確認時要帶使用者打的字；沒打對就當沒按——彈窗留著。
 */
export function settleConfirm(ok: boolean, typed = "", text = "", id?: string, checked?: boolean, update?:UpdateIntent): void {
  const c = confirmState.current;
  if (!c) return;
  if (ok && !confirmTextMatches(c, typed)) return;
  if (ok && c.field?.required && !text.trim()) return;
  confirmState.current = null;
  c.resolve(ok, text.trim(), id, checked,update);
}

/** Publication requests remain in the existing confirmation form until their result is known. */
export function confirmPublication(opts:ConfirmOptions & {onConfirm:NonNullable<ConfirmOptions['onConfirm']>}):Promise<boolean>{
  return confirmDialog(opts);
}

export function clearPublicationDrafts(){
 publicationDrafts.clear();if(confirmState.current?.publication)settleConfirm(false);
}
