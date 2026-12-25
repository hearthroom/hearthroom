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
