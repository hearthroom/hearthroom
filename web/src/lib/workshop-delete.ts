import { onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import { confirmDialog, confirmState, settleConfirm, type ConfirmOptions } from "./confirm";
import { deleteUniversalMod, deleteWorkshop, fetchDraft, getUniversalMod, type WorkshopDraft } from "./workshop";
import type { UniversalMod } from "./workshop-mods";

type Item = WorkshopDraft | UniversalMod;
type Failure = { status?: number; code?: string };
// API-created names may contain line breaks, which a single-line input strips.
const confirmationName = (item: Item) => item.name.trim().replace(/[\r\n]+/g, " ");
const gone = (e: Failure) => e.status === 404 && e.code === "not_found";

// Consumed by the destination after an editor redirects to the list.
let result: { text: string; until: number } | undefined;
export function takeWorkshopDeleteNotice() {
  const notice = result;
  result = undefined;
  return notice && notice.until > Date.now() ? notice.text : "";
}

export function useWorkshopDelete(token: () => Promise<string>) {
  const { t } = useI18n();
  const tr = (key: string) => t("workshop.delete." + key);
  const checking = ref("");
  const active = ref(false);
  let mounted = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onBeforeUnmount(() => { mounted = false; clearTimeout(timer); });

  function options(item: Item, dirty: boolean): Partial<ConfirmOptions> {
    if ("id" in item) return { message: tr("msg.universal"), consequences: [tr("c.univKeep"), tr("c.univNoAuto")] };
    const dlc = item.kind === "dlc";
    const share = item.playerShare;
    if (!item.published && !share?.everAllowed) return { message: tr("msg.private") };
    const count = share?.joinCount ?? item.published?.joinCount;
    if (count === undefined || !Number.isSafeInteger(count) || count < 0) throw new Error("missing count");
    const changed = dlc && (item.changedSincePublish || dirty);
    return {
      message: count ? t(dlc ? "workshop.delete.msg.publishedJoined" : "workshop.delete.msg.sharedJoined", { count }, count)
        : tr(dlc ? "msg.published" : "msg.shared"),
      consequences: [
        ...(changed ? [tr("c.unpublishedEdits")] : []), tr("c.offShelf"),
        ...(count || item.published?.defaultAttach ? [tr("c.keepUse"), tr("c.noRejoin")] : []),
        tr(dlc ? "c.noEdit" : "c.noEditShared"),
      ],
      hint: dlc ? (changed ? undefined : tr("hint.unpublish")) : share?.allowed ? tr("hint.stopShowing") : undefined,
      requireText: count ? confirmationName(item) || tr("button") : undefined,
    };
  }

  async function remove(id: string, universal: boolean, dirty = false) {
    if (active.value) return false;
    active.value = true;
    const read = async () => universal ? getUniversalMod(id, await token()) : fetchDraft(id, await token());
    const done = (text: string) => {
      result = { text, until: Date.now() + 10000 };
      return true;
    };
    let changed = false;
    try {
      while (mounted) {
        timer = setTimeout(() => { checking.value = id; }, 200);
        let item: Item;
        try {
          item = await read();
        } catch (error) {
          if (gone(error as Failure)) return done(tr("toast.gone"));
          throw error;
        } finally {
          clearTimeout(timer);
          checking.value = "";
        }
        if (!mounted || ("id" in item ? item.id : item.workshopId) !== id) return false;
        const name = confirmationName(item) || t("kind" in item && item.kind === "dlc" ? "workshop.mine.row.untitledDlc" : "workshop.mine.row.untitled");
        let reopen = false;
        let missing = false;
        // A pending request is checked with a GET only. Never repeat an uncertain write.
        const onPending = async () => {
          try {
            await read();
          } catch (error) {
            if (!gone(error as Failure)) throw new TypeError("unknown result");
            if (confirmState.current?.onPending === onPending) {
              missing = true;
              settleConfirm(false);
            }
            return;
          }
          if (confirmState.current?.onPending === onPending) confirmState.current.failureText = tr("err.stillThere");
          throw new Error("still present");
        };
        const ok = await confirmDialog({
          title: t("workshop.delete.title", { name }), message: "", ...options(item, dirty),
          warning: changed ? tr("warn.changed") : undefined,
          danger: true, dangerAppearance: "subdued", focusCancel: true, phraseWrap: true,
          confirmText: tr("confirm"), cancelText: t("dialog.cancel"), busyText: tr("busy"),
          pendingText: tr("err.unknown"), pendingConfirmText: tr("checkResult"), failureText: t("workshop.window.error.actionFailed"),
          onPending, valid: () => mounted,
          onConfirm: async () => {
            const cur = confirmState.current;
            if (!cur || cur.onPending !== onPending) return;
            cur.failureText = t("workshop.window.error.actionFailed");
            const access = await token();
            try {
              if ("id" in item) {
                await deleteUniversalMod(id, item.revision, access);
              } else {
                await deleteWorkshop(id, {
                  confirmDelete: true, expectedRevision: item.revision,
                  expectedPublishedVersion: item.published?.version ?? 0,
                  expectedJoinCount: item.playerShare?.joinCount ?? item.published?.joinCount,
                  expectedShareGeneration: item.playerShare?.generation,
                }, access);
              }
            } catch (error) {
              if (confirmState.current !== cur) return;
              const e = error as Failure;
              if (gone(e)) { missing = true; return; }
              if (e.status === 409 && (e.code === "draft_stale" || e.code === "workshop_capacity_conflict")) {
                reopen = true;
                settleConfirm(false);
                return;
              }
              if (e.status === 403) {
                cur.failureText = tr("err.notOwner");
                cur.cancelOnly = true;
              }
              if (error instanceof SyntaxError || e.status === 0) throw new TypeError("unknown result");
              throw error;
            }
          },
        });
        if (!mounted) return false;
        if (missing) return done(tr("toast.gone"));
        if (ok) return done(t("workshop.delete.toast.done", { name }));
        if (!reopen) return false;
        changed = true;
      }
      return false;
    } finally {
      active.value = false;
    }
  }
  return { remove, checking, active };
}
