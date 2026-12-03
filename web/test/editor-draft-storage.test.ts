import { afterEach, expect, it, vi } from "vitest";
import { clearEditorDraft, readEditorDraft, writeEditorDraft } from "../src/lib/editor-draft-storage";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

it("keeps the local draft usable when opening IndexedDB does not respond", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("indexedDB", { open: () => ({}) });
  const draft = { savedAt: 1, text: "Synthetic draft" };
  const write = vi.fn();
  const read = vi.fn();
  writeEditorDraft("draft", draft).then(write);
  readEditorDraft("draft").then(read);

  await vi.advanceTimersByTimeAsync(2_000);
  expect(write).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledWith(draft);

  const cleared = vi.fn();
  clearEditorDraft("draft").then(cleared);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(cleared).toHaveBeenCalledOnce();
  expect(localStorage.getItem("draft")).toBeNull();
});
