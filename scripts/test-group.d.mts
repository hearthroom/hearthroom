export const NO_CHANGE: string;
export type Plan =
  | { error: string; read?: undefined; write?: undefined; require?: undefined }
  | { read: string; format(value: unknown): string; error?: undefined; write?: undefined; require?: undefined }
  | { write: string[]; done: string; require?: { sql: string; error: string }; error?: undefined; read?: undefined };
export function plan(argv: string[], context: { provider: string; now: number; op: string; id(): string }): Plan;
