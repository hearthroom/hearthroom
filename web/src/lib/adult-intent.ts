const KEY = "hr-adult-login-intent";
const MAX_AGE = 15 * 60_000;
const pathAndQuery = (path: string) => path.split("#", 1)[0];

export function rememberAdultIntent(path: string, now = Date.now()): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ path: pathAndQuery(path), at: now })); } catch { /* The login link still works. */ }
}

export function forgetAdultIntent(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* Storage is unavailable. */ }
}

export function adultIntentAt(
  path: string,
  now = Date.now(),
  flow: { loginReturn?: string; callback?: boolean } = {},
): "return" | "in-flight" | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const intent = JSON.parse(raw);
    if (typeof intent?.at === "number" && now >= intent.at && now - intent.at <= MAX_AGE) {
      if (intent.path === pathAndQuery(path)) return "return";
      if (flow.callback || (flow.loginReturn && intent.path === pathAndQuery(flow.loginReturn))) return "in-flight";
    }
  } catch { /* An unreadable intent cannot be resumed. */ }
  forgetAdultIntent();
  return null;
}
