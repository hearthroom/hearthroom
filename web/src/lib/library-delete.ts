/**
 * 刪素材：先問伺服器哪些還在用，再請作者決定。素材庫頁與編輯頁側欄共用這一份。
 *
 * 陌生人打得開或審核中的卡還在用的檔不能刪；只剩作者自己或玩過的人用得到的，列出卡片、
 * 作者同意後才刪；其餘照一般刪除問一次。伺服器在真正刪除時會重新檢查，同意只對看到的那份清單有效。
 */
import { confirmDialog } from "./confirm";

export type LibraryUseReason = "public" | "image" | "in_review" | "played" | "older" | "removed" | "draft" | "dynamic" | "unlinked";
export interface LibraryFileUse {
  imageId: string;
  reason: LibraryUseReason;
  cards: { roleId: string; name: string; reason: LibraryUseReason }[];
}
export interface LibraryDeleteReport {
  deleted: string[];
  deletable: string[];
  missing: string[];
  failed: string[];
  blocked: LibraryFileUse[];
  needsConfirm: LibraryFileUse[];
  confirm: string;
}
export type LibraryDeleteOptions = { dryRun?: boolean; confirm?: string };
type Send = (ids: string[], options: LibraryDeleteOptions) => Promise<LibraryDeleteReport>;
type Translate = (key: string, values?: Record<string, unknown>) => string;

/** 伺服器一次收這麼多。 */
const BATCH = 100;
/** 清單太長就只列前面幾行，手機上按鈕才不會被推到很下面。 */
const LIST_MAX = 8;

const REASON_KEY: Record<LibraryUseReason, string> = {
  public: "resource.use.public", image: "resource.use.image", in_review: "resource.use.inReview", played: "resource.use.played",
  older: "resource.use.older", removed: "resource.use.removed", draft: "resource.use.draft", dynamic: "resource.use.dynamic", unlinked: "resource.use.unlinked",
};

export const libraryUseReason = (r: LibraryUseReason, t: Translate) => t(REASON_KEY[r] ?? REASON_KEY.draft);

export function shortList(rows: { name: string; note?: string }[], t: Translate) {
  return { items: rows.slice(0, LIST_MAX), moreText: rows.length > LIST_MAX ? t("resource.use.more", { n: rows.length - LIST_MAX }) : undefined };
}

export interface LibraryDeleteOutcome { cancelled: boolean; deleted: number; failed: number }

export async function deleteLibraryFiles(files: { id: string | number; name: string }[], ask: { title: string; message: string }, send: Send, t: Translate): Promise<LibraryDeleteOutcome> {
  const out: LibraryDeleteOutcome = { cancelled: false, deleted: 0, failed: 0 };
  const names = new Map(files.map((f) => [String(f.id), f.name]));
  const reason = (r: LibraryUseReason) => libraryUseReason(r, t);
  // 每行一個「檔案 × 卡片」：先看是哪張卡，再看為什麼；只刪一個檔時不重複檔名。
  const list = (uses: LibraryFileUse[]) => {
    const rows = uses.flatMap((u) => {
      const file = names.get(u.imageId) ?? t("resource.unnamed");
      if (!u.cards.length) return [{ name: file, note: reason(u.reason) }];
      return u.cards.map((c) => ({ name: c.name || t("resource.unnamedCard"), note: files.length > 1 ? t("resource.use.fileLine", { reason: reason(c.reason), file }) : reason(c.reason) }));
    });
    return shortList(rows, t);
  };
  const showBlocked = (blocked: LibraryFileUse[]) => confirmDialog({
    title: t("resource.blockedTitle", { n: blocked.length }), message: t("resource.blockedHint"), ...list(blocked), single: true, phraseWrap: true,
  });

  let ids = [...names.keys()];
  // 清單在作者看的時候變了，就用新的清單再問一次。
  while (ids.length) {
    const checks: { ids: string[]; report: LibraryDeleteReport }[] = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      const batch = ids.slice(i, i + BATCH);
      checks.push({ ids: batch, report: await send(batch, { dryRun: true }) });
    }
    const blocked = checks.flatMap((c) => c.report.blocked);
    const confirm = checks.flatMap((c) => c.report.needsConfirm);
    const going = ids.length - blocked.length;
    if (!going) {
      await showBlocked(blocked);
      return { ...out, cancelled: out.deleted === 0 };
    }
    const agreed = await confirmDialog({
      title: blocked.length ? t("resource.deleteSomeTitle", { n: going }) : ask.title,
      message: confirm.length ? t("resource.usedHint") : ask.message,
      ...(confirm.length ? list(confirm) : {}),
      ...(blocked.length ? { lead: t("resource.blockedLater", { n: blocked.length }) } : {}),
      confirmText: t("dialog.delete"), danger: true, phraseWrap: true,
    });
    if (!agreed) return { ...out, cancelled: out.deleted === 0 };
    const again: string[] = [];
    const refused: LibraryFileUse[] = [];
    for (const { ids: batch, report } of checks) {
      const skip = new Set(report.blocked.map((b) => b.imageId));
      const target = batch.filter((id) => !skip.has(id));
      if (!target.length) continue;
      const done = await send(target, report.confirm ? { confirm: report.confirm } : {});
      // 已經不在的，對作者來說就是刪掉了
      out.deleted += done.deleted.length + done.missing.length;
      out.failed += done.failed.length;
      again.push(...done.needsConfirm.map((u) => u.imageId));
      refused.push(...done.blocked);
    }
    if (blocked.length || refused.length) await showBlocked([...blocked, ...refused]);
    ids = again;
  }
  return out;
}
