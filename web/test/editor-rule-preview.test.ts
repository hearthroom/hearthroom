import { afterEach, describe, expect, it, vi } from "vitest";
import { runEditorRulePreview, type PreviewMessage, type PreviewRequest } from "@/lib/editor-rule-preview";

const rules = [
  { id: "slow", name: "Slow", enabled: true, find: "start", replace: "slow" },
  { id: "good", name: "Good", enabled: true, find: "start", replace: "saved" },
];
const request: PreviewRequest = { kind: "test", text: "start", rules };

afterEach(() => vi.useRealTimers());

describe("editor rule isolation", () => {
  it("starts the execution deadline after the cold worker has loaded", async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker();
    const pending = runEditorRulePreview(request, { createWorker: () => worker });
    await vi.advanceTimersByTimeAsync(1_700);
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.message({ kind: "ready" });
    worker.message({ kind: "rule", index: 1 });
    worker.message({ kind: "done", html: "saved", hits: 0 });
    await expect(pending).resolves.toMatchObject({ html: "saved", incomplete: false });
  });

  it("terminates a stalled rule, retries with that index skipped, and keeps good output", async () => {
    vi.useFakeTimers();
    const workers: FakeWorker[] = [];
    const pending = runEditorRulePreview(request, {
      createWorker: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
    });
    workers[0].message({ kind: "rule", index: 0 });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(workers[1].postMessage).toHaveBeenCalledWith({ ...request, skip: [0] });
    workers[1].message({ kind: "done", html: "saved", hits: 0 });
    await expect(pending).resolves.toMatchObject({ html: "saved", timedOutIds: ["slow"], incomplete: false });
  });

  it("returns the input when a worker is blocked and never runs the rules inline", async () => {
    const pending = runEditorRulePreview(request, { createWorker: () => { throw new Error("blocked"); } });
    await expect(pending).resolves.toMatchObject({ html: "start", timedOutIds: [], incomplete: true });
  });

  it("terminates the superseded worker and ignores its late reply", async () => {
    const controller = new AbortController();
    const worker = new FakeWorker();
    const pending = runEditorRulePreview(request, { signal: controller.signal, createWorker: () => worker });
    controller.abort();
    worker.message({ kind: "done", html: "stale", hits: 0 });
    await expect(pending).resolves.toBeNull();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
});

class FakeWorker {
  onmessage: ((event: { data: PreviewMessage }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();

  message(data: PreviewMessage) {
    this.onmessage?.({ data });
  }
}
