import { REGEX_PREVIEW_MAX_CHARS, type RegexRule } from "./regex-rules";

interface PreviewInput {
  text: string;
  rules: RegexRule[];
}

export type PreviewRequest = PreviewInput & (
  | { kind: "opening"; char?: string; render: boolean }
  | { kind: "test" }
);
export type PreviewWork = PreviewRequest & { skip: number[] };
export type PreviewMessage =
  | { kind: "ready" }
  | { kind: "rule"; index: number }
  | { kind: "compose" }
  | { kind: "done"; html: string; hits: number; incomplete?: boolean };

interface PreviewResult {
  html: string;
  hits: number;
  timedOutIds: string[];
  incomplete: boolean;
}

interface PreviewWorker {
  onmessage: ((event: MessageEvent<PreviewMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(work: PreviewWork): void;
  terminate(): void;
}

interface PreviewOptions {
  signal?: AbortSignal;
  createWorker?: () => PreviewWorker;
  onTimeout?: () => void;
}

const WORKER_READY_MS = 3_000;
const RULE_IDLE_MS = 1_250;
const PREVIEW_MAX_MS = 6_000;

function createPreviewWorker(): PreviewWorker {
  return new Worker(new URL("./editor-rule-preview.worker.ts", import.meta.url), { type: "module" });
}

/** Latest preview only. A missing or stalled worker leaves the author in control of the editor. */
export function runEditorRulePreview(request: PreviewRequest, options: PreviewOptions = {}): Promise<PreviewResult | null> {
  const { signal, createWorker = createPreviewWorker, onTimeout } = options;
  if (signal?.aborted) return Promise.resolve(null);
  if (request.text.length > REGEX_PREVIEW_MAX_CHARS) {
    return Promise.resolve({ html: "", hits: 0, timedOutIds: [], incomplete: true });
  }
  const skipped = new Set<number>();
  return new Promise((resolve) => {
    let worker: PreviewWorker | undefined;
    let active: number | undefined;
    let idle: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const deadline = setTimeout(() => finishFallback(), PREVIEW_MAX_MS);
    const stopWorker = () => {
      clearTimeout(idle);
      worker?.terminate();
      worker = undefined;
    };
    const finish = (result: PreviewResult | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      stopWorker();
      signal?.removeEventListener("abort", abort);
      resolve(result);
    };
    const abort = () => finish(null);
    const ids = () => [...skipped].map(index => request.rules[index].id);
    const finishFallback = () => finish({ html: request.text, hits: 0, timedOutIds: ids(), incomplete: true });
    const start = () => {
      let current: PreviewWorker;
      try {
        current = createWorker();
        worker = current;
        const arm = (delay = RULE_IDLE_MS) => {
          clearTimeout(idle);
          idle = setTimeout(() => {
            if (active === undefined || skipped.has(active)) { finishFallback(); return; }
            skipped.add(active);
            stopWorker();
            onTimeout?.();
            active = undefined;
            start();
          }, delay);
        };
        current.onmessage = ({ data }) => {
          if (worker !== current || finished) return;
          if (data.kind === "ready") {
            if (active === undefined) arm();
            return;
          }
          if (data.kind === "done") {
            finish({ html: data.html, hits: data.hits, timedOutIds: ids(), incomplete: data.incomplete === true });
            return;
          }
          active = data.kind === "rule" ? data.index : undefined;
          arm();
        };
        current.onerror = current.onmessageerror = () => {
          if (worker === current) finishFallback();
        };
        // Props can hold Vue proxies. The worker protocol carries only a detached snapshot.
        arm(WORKER_READY_MS);
        current.postMessage({ ...request, rules: request.rules.map(rule => ({
          ...rule,
          ...(rule.targets ? { targets: [...rule.targets] } : {}),
        })), skip: [...skipped] });
      } catch {
        finishFallback();
      }
    };
    signal?.addEventListener("abort", abort, { once: true });
    start();
  });
}
