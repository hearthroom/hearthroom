/** 伺服器明確標記可重試的 503（帶 Retry-After 秒數）；真正的 404/403/500 不屬此類。 */
export function isRetryableServerError(err: unknown): err is Error & { status: 503; retryAfter: number } {
  if (!(err instanceof Error)) return false;
  const candidate = err as { status?: unknown; retryAfter?: unknown };
  return candidate.status === 503 && typeof candidate.retryAfter === "number" && Number.isFinite(candidate.retryAfter);
}

const AUTO_RETRY_MAX_DELAY_MS = 1500;
/** 依伺服器 Retry-After 短暫等待（上限 1.5 秒），避免立即重打過載的 D1。 */
export async function waitRetryableDelay(err: { retryAfter: number }, delayMs?: number): Promise<void> {
  const waitMs = delayMs ?? Math.min(Math.max(err.retryAfter * 1000, 0), AUTO_RETRY_MAX_DELAY_MS);
  if (waitMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
}

/** 收到可重試 503 時先短暫等待並自動重試一次；已取消或第二次仍失敗才把錯交回畫面。 */
export function retryOnceOnRetryable503<T>(
  run: () => Promise<T>,
  opts: { cancelled?: () => boolean; delayMs?: number } = {},
): Promise<T> {
  return run().catch(async (err) => {
    if (!isRetryableServerError(err) || opts.cancelled?.()) throw err;
    await waitRetryableDelay(err, opts.delayMs);
    if (opts.cancelled?.()) throw err;
    return run();
  });
}
