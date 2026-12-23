/** 刪素材的三種結果：公開或審核中的卡還在用→擋；只剩自己或玩過的人用得到→列出來問；沒人用→照常問一次。 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfirmOptions } from "../src/lib/confirm";
import type { LibraryDeleteReport, LibraryFileUse, LibraryUseReason } from "../src/lib/library-delete";

const dialog = vi.hoisted(() => ({ asked: [] as ConfirmOptions[], answers: [] as boolean[] }));
vi.mock("../src/lib/confirm", () => ({ confirmDialog: async (o: ConfirmOptions) => { dialog.asked.push(o); return dialog.answers.shift() ?? true; } }));
const { deleteLibraryFiles } = await import("../src/lib/library-delete");

const report = (over: Partial<LibraryDeleteReport> = {}): LibraryDeleteReport => ({ deleted: [], deletable: [], missing: [], failed: [], blocked: [], needsConfirm: [], confirm: "", ...over });
const use = (imageId: string, reason: LibraryUseReason, name = "卡"): LibraryFileUse => ({ imageId, reason, cards: reason === "unlinked" ? [] : [{ roleId: "r", name, reason }] });
const t = (key: string, v?: Record<string, unknown>) => (v ? `${key}${JSON.stringify(v)}` : key);
const files = (...ids: string[]) => ids.map((id) => ({ id, name: `${id}.png` }));
const ask = { title: "問", message: "後果" };
beforeEach(() => { dialog.asked = []; dialog.answers = []; });

describe("刪素材", () => {
  it("沒人用：問一次就刪", async () => {
    const send = vi.fn(async (ids: string[], o: { dryRun?: boolean }) => report(o.dryRun ? { deletable: ids } : { deleted: ids }));
    expect(await deleteLibraryFiles(files("a", "b"), ask, send, t)).toEqual({ cancelled: false, deleted: 2, failed: 0 });
    expect(dialog.asked).toHaveLength(1);
    expect(dialog.asked[0]).toMatchObject({ title: "問", message: "後果", danger: true });
    expect(send.mock.calls).toEqual([[["a", "b"], { dryRun: true }], [["a", "b"], {}]]);
  });

  it("全被擋：只講是哪張卡、怎麼處理，不會送出刪除", async () => {
    const send = vi.fn(async () => report({ blocked: [use("a", "public", "燈塔")] }));
    expect(await deleteLibraryFiles(files("a"), ask, send, t)).toEqual({ cancelled: true, deleted: 0, failed: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(dialog.asked).toEqual([expect.objectContaining({ message: "resource.blockedHint", single: true, items: [{ name: "燈塔", note: "resource.use.public" }] })]);
  });

  it("有的擋、有的要問：先問能刪的，帶回清單的確認碼；刪完再列被擋的", async () => {
    const plan = report({ deletable: ["c"], blocked: [use("a", "in_review")], needsConfirm: [use("b", "played", "舊卡")], confirm: "tok" });
    const send = vi.fn(async (ids: string[], o: { dryRun?: boolean }) => (o.dryRun ? plan : report({ deleted: ids })));
    expect(await deleteLibraryFiles(files("a", "b", "c"), ask, send, t)).toEqual({ cancelled: false, deleted: 2, failed: 0 });
    expect(send.mock.calls[1]).toEqual([["b", "c"], { confirm: "tok" }]);
    expect(dialog.asked[0]).toMatchObject({ title: 'resource.deleteSomeTitle{"n":2}', message: "resource.usedHint", lead: 'resource.blockedLater{"n":1}' });
    expect(dialog.asked[0].items?.[0]).toMatchObject({ name: "舊卡" });
    expect(dialog.asked[1]).toMatchObject({ title: 'resource.blockedTitle{"n":1}', single: true });
  });

  it("作者按取消：什麼都不刪", async () => {
    dialog.answers = [false];
    const send = vi.fn(async () => report({ needsConfirm: [use("a", "draft")], confirm: "tok" }));
    expect(await deleteLibraryFiles(files("a"), ask, send, t)).toMatchObject({ cancelled: true });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("看清單的時候又多了一張卡：伺服器不刪，用新清單再問一次", async () => {
    let round = 0;
    const send = vi.fn(async (ids: string[], o: { dryRun?: boolean; confirm?: string }) => {
      if (o.dryRun) return report({ needsConfirm: [use("a", "draft", round ? "第二張" : "第一張")], confirm: `tok${round}` });
      return round++ ? report({ deleted: ids }) : report({ needsConfirm: [use("a", "draft")], confirm: "tok1" });
    });
    expect(await deleteLibraryFiles(files("a"), ask, send, t)).toEqual({ cancelled: false, deleted: 1, failed: 0 });
    expect(dialog.asked.map((o) => o.items?.[0].name)).toEqual(["第一張", "第二張"]);
    expect(send.mock.calls.at(-1)).toEqual([["a"], { confirm: "tok1" }]);
  });

  it("超過一百個分批送；清單只列前八行", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `f${i}`);
    const send = vi.fn(async (batch: string[], o: { dryRun?: boolean }) => (o.dryRun ? report({ needsConfirm: batch.map((id) => use(id, "older")), confirm: `tok-${batch[0]}` }) : report({ deleted: batch.slice(1), failed: batch.slice(0, 1) })));
    expect(await deleteLibraryFiles(files(...ids), ask, send, t)).toEqual({ cancelled: false, deleted: 118, failed: 2 });
    expect(send.mock.calls.map((c) => c[0].length)).toEqual([100, 20, 100, 20]);
    expect(send.mock.calls[3][1]).toEqual({ confirm: "tok-f100" });
    expect(dialog.asked[0].items).toHaveLength(8);
    expect(dialog.asked[0].moreText).toBe('resource.use.more{"n":112}');
  });
});
