/**
 * 刪素材：先問伺服器哪些還在用，再請作者決定。素材庫頁與編輯頁側欄共用這一份。
 *
 * 陌生人打得開或審核中的卡片與工坊擴充還在用的檔不能刪；只剩作者自己或玩過的人用得到的，
 * 列出來、作者同意後才刪；其餘照一般刪除問一次。伺服器在真正刪除時會重新檢查，同意只對看到的那份清單有效。
 */
import { confirmDialog } from "./confirm";

export type LibraryUseReason = "public" | "image" | "in_review" | "played" | "older" | "removed" | "closed" | "draft" | "dynamic" | "unlinked";
/** 作者自己的工坊擴充。裝在別人卡上的不帶卡片：那張卡的事不歸作者看。 */
export interface LibraryExtensionUse { workshopId: string; name: string; reason: LibraryUseReason; roleId?: string; cardName?: string }
export interface LibraryFileUse {
  imageId: string;
  reason: LibraryUseReason;
  cards: { roleId: string; name: string; reason: LibraryUseReason }[];
  extensions?: LibraryExtensionUse[];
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
/** 這些原因不能刪。 */
const BLOCKS = new Set<LibraryUseReason>(["public", "image", "in_review"]);
/** 已加入的玩家或進行中的對話，現在就可能載入它。 */
const STILL_LOADED = new Set<LibraryUseReason>(["played", "older", "dynamic"]);

const REASON_KEY: Record<LibraryUseReason, string> = {
  public: "resource.use.public", image: "resource.use.image", in_review: "resource.use.inReview", played: "resource.use.played",
  older: "resource.use.older", removed: "resource.use.removed", closed: "resource.use.extClosed", draft: "resource.use.draft", dynamic: "resource.use.dynamic", unlinked: "resource.use.unlinked",
};

/** 同一個原因，用在擴充上時主角不同：加入的玩家，不是玩過卡片的人。 */
const EXTENSION_REASON_KEY: Partial<Record<LibraryUseReason, string>> = {
  in_review: "resource.use.extInReview", played: "resource.use.extPlayed", older: "resource.use.extOlder", dynamic: "resource.use.extDynamic",
};

export const libraryUseReason = (r: LibraryUseReason, t: Translate) => t(REASON_KEY[r] ?? REASON_KEY.draft);
/** 清單上的一個擴充：名稱，下面一行是裝在哪張卡、為什麼還在用。 */
export function extensionRow(x: LibraryExtensionUse, t: Translate) {
  const reason = t(EXTENSION_REASON_KEY[x.reason] ?? REASON_KEY[x.reason] ?? REASON_KEY.draft);
  return {
    name: x.name || t("workshop.mine.row.untitled"),
    note: x.roleId ? t("resource.use.extension", { card: x.cardName || t("resource.unnamedCard"), reason }) : t("resource.use.extensionElsewhere", { reason }),
  };
}

export function shortList(rows: { name: string; note?: string; link?: { to: string; text: string } }[], t: Translate) {
  return { items: rows.slice(0, LIST_MAX), moreText: rows.length > LIST_MAX ? t("resource.use.more", { n: rows.length - LIST_MAX }) : undefined };
}

export interface LibraryDeleteOutcome { cancelled: boolean; deleted: number; failed: number }

export async function deleteLibraryFiles(files: { id: string | number; name: string }[], ask: { title: string; message: string }, send: Send, t: Translate): Promise<LibraryDeleteOutcome> {
  const out: LibraryDeleteOutcome = { cancelled: false, deleted: 0, failed: 0 };
  const names = new Map(files.map((f) => [String(f.id), f.name]));
  const reason = (r: LibraryUseReason) => libraryUseReason(r, t);
  // 每行一個「檔案 × 卡片」：先看是哪張卡，再看為什麼；只刪一個檔時不重複檔名。
  // 被擋的擴充附一個更新的入口：那是作者解開它的主要辦法。
  const list = (uses: LibraryFileUse[], update = false) => {
    const rows = uses.flatMap((u) => {
      const file = names.get(u.imageId) ?? t("resource.unnamed");
      const extensions = u.extensions ?? [];
      if (!u.cards.length && !extensions.length) return [{ name: file, note: reason(u.reason) }];
      const line = (why: string) => (files.length > 1 ? t("resource.use.fileLine", { reason: why, file }) : why);
      return [
        ...u.cards.map((c) => ({ name: c.name || t("resource.unnamedCard"), note: line(reason(c.reason)) })),
        ...extensions.map((x) => {
          const row = extensionRow(x, t);
          return { ...row, note: line(row.note), ...(update && BLOCKS.has(x.reason) ? { link: { to: `/mine/workshops/${encodeURIComponent(x.workshopId)}/edit`, text: t("resource.updateExtension") } } : {}) };
        }),
      ];
    });
    return shortList(rows, t);
  };
  const extensionsIn = (uses: LibraryFileUse[], reasons: Set<LibraryUseReason>) => uses.some((u) => u.extensions?.some((x) => reasons.has(x.reason)));
  const showBlocked = (blocked: LibraryFileUse[]) => confirmDialog({
    title: t("resource.blockedTitle", { n: blocked.length }), message: t("resource.blockedHint"), ...list(blocked, true),
    ...(extensionsIn(blocked, BLOCKS) ? { hint: t("resource.blockedExtensionHint") } : {}), single: true, plain: true, confirmText: t("dialog.close"), phraseWrap: true,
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
      ...(extensionsIn(confirm, STILL_LOADED) ? { warning: t("resource.usedExtensionHint") } : {}),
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
