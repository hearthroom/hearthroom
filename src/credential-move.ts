import { metric, moveCredentialAudience, type Credential, type MoveOutcome } from './account-auth';
import type { Env } from './types';

/**
 * 批次換發（品牌遷移 3c）：把還在 Harbor audience 的登入，提早換到 Arkolink。自然續期也會換
 * （CREDENTIAL_AUDIENCE_TARGET=arkolink），批次只是不等玩家回來。
 *
 * 只挑存取權杖已過期的列：權杖還有效的人正在用，認領期間他來拿權杖會收到 503（換發中）；
 * 這些人下一次自然續期就會換過去。
 *
 * 開關與速率由運營寫在 community_settings 的 credential_audience_batch（JSON），預設不存在＝關：
 *   {"enabled":true,"perRun":50,"concurrency":1,"budget":50}
 * budget 是累計上限：做到這麼多筆就停，要放大就把它改大。暫停就是把 enabled 改成 false，不用部署。
 * 進度（游標、累計筆數、暫停原因）由這裡寫在 credential_audience_batch_state。
 *
 * 自動暫停（把 enabled 改成 false，原因寫進 state，並記 audience_batch_paused 指標）：
 * - 任何一筆 ambiguous（沒拿到回應、5xx 或回應內容不對：refresh token 可能已被用掉）；
 * - 一輪的失敗率超過 2%（不含搶不到鎖、非固定客戶端）；
 * - 跟這次打開時相比：已換到 Arkolink 的 uncertain 變多、卡住超過 30 秒的認領變多
 *   （有一輪在換發途中被中止）、或自然續期的 denied 變多（有人被登出）。
 * 每兩分鐘一輪；每輪最多跑 RUN_DEADLINE_MS 就不再取新列，留時間寫回進度；每輪的上限受單次執行的子請求額度限制。
 * Provider 端 refresh 失敗率由讀回盯，Worker 讀不到。
 */
// 奇數分鐘各一輪，自己一支排程（wrangler.toml）。改這個字串要注意：Cloudflare 換排程要等幾分鐘
// 才生效，這段時間舊字串還會觸發；scheduled() 認不得的字串會掉進最後那支每小時的維護。
// 2026-12-05 由 '*/1' 改成這個時，每小時的維護因此每分鐘跑了約 15 分鐘（都是到期佇列，沒有副作用）。
// 下次改字串，先讓新舊兩個字串都走這裡，生效後再拿掉舊的。
export const CREDENTIAL_MOVE_CRON = '1-59/2 * * * *';
const CONFIG_KEY = 'credential_audience_batch';
const STATE_KEY = 'credential_audience_batch_state';
/** 剛更新過的列先不碰：玩家可能正在用、或自然續期剛做完。 */
const QUIET_MS = 5 * 60_000;
/**
 * Provider 的 refresh token 從上次續期起算 30 天有效。超過的列一定被拒（invalid_grant），挑了只會
 * 拉高失敗率讓批次停下；留一天緩衝，只挑 29 天內續期過的。過期的列等玩家回來時重新登入。
 */
const REFRESH_LIFETIME_MS = 29 * 86_400_000;
// 一列約 3 次 D1 加 1 次供應商請求；D1 每次執行上限 1000 次查詢，100 列約 300 次，留足餘裕。
const MAX_PER_RUN = 100;
const RUN_DEADLINE_MS = 20_000;
/** 認領超過這麼久還沒放掉，就是換發途中被中止的（與自然續期的 REFRESH_CLAIM_MS 相同）。 */
const STALE_CLAIM_MS = 30_000;
const MAX_CONCURRENCY = 8;
const MAX_FAILURE_RATE = 0.02;

interface Config { enabled: boolean; perRun: number; concurrency: number; budget: number }
interface Baseline { denied: number; movedUncertain: number; staleClaims: number }
interface State { cursor: { updatedAt: number; generation: string }; processed: number; base: Baseline; paused?: string; pausedAt?: number }
const FAILURES: ReadonlySet<MoveOutcome> = new Set(['invalid_grant', 'client_error', 'ambiguous', 'lost']);

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return Number.isInteger(value) ? Math.min(max, Math.max(min, value as number)) : fallback;
}
async function readJson<T>(env: Env, key: string): Promise<T | null> {
  const row = await env.DB.prepare('SELECT value FROM community_settings WHERE key=?').bind(key).first<{ value: string }>();
  if (!row) return null;
  try { return JSON.parse(row.value) as T; } catch { return null; }
}
async function readConfig(env: Env): Promise<Config | null> {
  const raw = await readJson<Partial<Config>>(env, CONFIG_KEY);
  if (!raw || raw.enabled !== true) return null;
  return {
    enabled: true,
    perRun: clampInt(raw.perRun, 1, MAX_PER_RUN, 50),
    concurrency: clampInt(raw.concurrency, 1, MAX_CONCURRENCY, 1),
    budget: clampInt(raw.budget, 0, Number.MAX_SAFE_INTEGER, 0),
  };
}
async function writeJson(env: Env, key: string, value: unknown, now: number) {
  await env.DB.prepare("INSERT INTO community_settings (key, value, updated_by, updated_at) VALUES (?, ?, 'credential-move', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_by=excluded.updated_by, updated_at=excluded.updated_at")
    .bind(key, JSON.stringify(value), now).run();
}
async function baseline(env: Env, now: number): Promise<Baseline> {
  const [denied, counts] = await Promise.all([
    env.DB.prepare("SELECT value FROM account_auth_metrics WHERE operation='refresh' AND provider='harbor' AND outcome='denied'").first<{ value: number }>(),
    env.DB.prepare(`SELECT sum(audience='arkolink' AND state='uncertain') AS uncertain, sum(refresh_started IS NOT NULL AND refresh_started<?) AS stale
      FROM account_credentials WHERE provider='harbor'`).bind(now - STALE_CLAIM_MS).first<{ uncertain: number | null; stale: number | null }>(),
  ]);
  return { denied: denied?.value ?? 0, movedUncertain: counts?.uncertain ?? 0, staleClaims: counts?.stale ?? 0 };
}
async function pause(env: Env, state: State, reason: string, now: number) {
  // 只關開關，其餘設定原樣留著，讀回與重開都看得到上次用的速率。
  await env.DB.prepare("UPDATE community_settings SET value=json_set(value,'$.enabled',json('false')), updated_by='credential-move', updated_at=? WHERE key=?").bind(now, CONFIG_KEY).run();
  await writeJson(env, STATE_KEY, { ...state, paused: reason, pausedAt: now }, now);
  await metric(env, 'audience_batch_paused', 'harbor', reason);
}

export interface MoveRun { outcomes: Partial<Record<MoveOutcome, number>>; paused?: string }

export async function runCredentialMove(env: Env, now = Date.now(), deadlineMs = RUN_DEADLINE_MS): Promise<MoveRun | null> {
  const started = Date.now();
  const config = await readConfig(env);
  if (!config) return null;
  // 網站續期還停在 Harbor 時換過去，下一次自然續期又會換回來：不做。
  if (env.CREDENTIAL_AUDIENCE_TARGET !== 'arkolink') { await metric(env, 'audience_batch', 'harbor', 'held'); return { outcomes: {} }; }
  const current = await baseline(env, now);
  const saved = await readJson<State>(env, STATE_KEY);
  // 每次重新打開都以這一刻為基準（暫停原因清掉）；游標與累計筆數保留。
  const state: State = saved?.base && !saved.paused
    ? saved
    : { cursor: saved?.cursor ?? { updatedAt: 0, generation: '' }, processed: saved?.processed ?? 0, base: current };
  const reasonBefore = current.movedUncertain > state.base.movedUncertain ? 'moved_uncertain'
    : current.staleClaims > state.base.staleClaims ? 'stale_claim'
    : current.denied > state.base.denied ? 'refresh_denied' : undefined;
  if (reasonBefore) { await pause(env, state, reasonBefore, now); return { outcomes: {}, paused: reasonBefore }; }

  const limit = Math.min(config.perRun, config.budget - state.processed);
  if (limit <= 0) { await writeJson(env, STATE_KEY, state, now); return { outcomes: {} }; }
  const { cursor } = state;
  const rows = (await env.DB.prepare(`SELECT * FROM account_credentials
    WHERE provider='harbor' AND state='active' AND audience='harbor' AND refresh_started IS NULL AND updated_at<? AND updated_at>=? AND expires_at<=?
      AND (updated_at>? OR (updated_at=? AND generation>?))
    ORDER BY updated_at, generation LIMIT ?`).bind(now - QUIET_MS, now - REFRESH_LIFETIME_MS, now, cursor.updatedAt, cursor.updatedAt, cursor.generation, limit).all<Credential>()).results;

  const outcomes: Partial<Record<MoveOutcome, number>> = {};
  let next = 0;
  let stop = false;
  const worker = async () => {
    while (!stop && next < rows.length && Date.now() - started < deadlineMs) {
      const row = rows[next++];
      const outcome = await moveCredentialAudience(env, row).catch((): MoveOutcome => 'ambiguous');
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
      await metric(env, 'audience_batch', 'harbor', outcome);
      if (outcome === 'ambiguous') stop = true;
    }
  };
  await Promise.all(Array.from({ length: Math.min(config.concurrency, rows.length) }, worker));
  // 游標停在依序取到的最後一列（每條取到的都已做完）；並發時完成順序不等於取用順序。
  if (next > 0) state.cursor = { updatedAt: rows[next - 1].updated_at, generation: rows[next - 1].generation };
  // 走到表尾就從頭再走一遍：被跳過的（鎖被佔用、剛更新、失敗）下一輪還有機會。
  if (rows.length < limit && next === rows.length && !stop) state.cursor = { updatedAt: 0, generation: '' };
  const attempted = Object.entries(outcomes).filter(([k]) => k !== 'busy' && k !== 'other_client').reduce((n, [, v]) => n + v, 0);
  const failed = Object.entries(outcomes).filter(([k]) => FAILURES.has(k as MoveOutcome)).reduce((n, [, v]) => n + v, 0);
  state.processed += attempted;

  const reason = outcomes.ambiguous ? 'ambiguous' : attempted > 0 && failed / attempted > MAX_FAILURE_RATE ? 'failure_rate' : undefined;
  if (reason) { await pause(env, state, reason, now); return { outcomes, paused: reason }; }
  await writeJson(env, STATE_KEY, state, now);
  return { outcomes };
}
