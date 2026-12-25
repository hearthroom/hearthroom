export interface DrillOptions {
  mode: "local" | "prod";
  site: string;
  card: string;
  hostToken: string;
  guestToken: string;
  confirmProd: boolean;
  propagationTimeoutMs: number;
  json: boolean;
}

export function parseDrillArgs(argv: string[]): {
  help?: boolean;
  error?: string;
  opts?: DrillOptions;
};

export function runDrill(
  opts: DrillOptions,
  hooks?: {
    readGate?: (target: { local: boolean; persistTo?: string }) => { mode: string; group: string | null };
    setGate?: (mode: string, group: string | null, target: { local: boolean; persistTo?: string }) => void;
    api?: (site: string, pathname: string, init?: { method?: string; token?: string; body?: unknown }) => Promise<{ status: number; data: Record<string, unknown> | null }>;
    connectWs?: (url: string, ticket: string, label: string) => Promise<{
      sendText(text: string): Promise<unknown>;
      waitMessage(text: string): Promise<unknown>;
      close(): void;
    }>;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<{
  ok: boolean;
  mode: string;
  totalMs: number;
  originalGate: { mode: string; group: string | null };
  steps: Array<{ name: string; ok: boolean; detail: string; ms: number }>;
}>;
