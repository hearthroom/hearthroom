import type { Context } from 'hono';
import { COSMETICS, expiredCosmetics } from '../../shared/cosmetics';
import { XMAS_2026, XMAS_2026_BADGES, xmas2026Mode } from '../../shared/xmas-2026';
import { bearerOf } from '../staff';
import { UA, upstream } from '../upstream';
import { providerOf, requireMember, type Member } from '../members';
import { openApiBaseOf } from '../providers';
import { bumpOp } from '../ops-metrics';
import { snapshot } from '../snapshot-cache';
import { HttpError, type Env } from '../types';

/**
 * Christmas pass on hearthroom: a mirror of the pass cosmetics Harbor granted, so other people keep
 * seeing a player's appearance while Harbor is unreachable. Harbor stays the authority: a sync
 * follows Harbor's reward items for levels and the current paid tier for tier gifts. Items hearthroom
 * grants itself (member_cosmetics) are never touched here.
 */
type Ctx = Context<{ Bindings: Env }>;
type Pass = Record<string, unknown> & { tier: 'free' | 'basic' | 'plus'; level: number };
const PASS_ITEMS = COSMETICS.filter(c => c.series === XMAS_2026.pass && c.source.kind === 'pass');
const PASS_KEYS = PASS_ITEMS.map(c => c.key);
/** Tier gifts stay independent of level, even if an older rewards table still lists them. */
const WITH_PASS = PASS_ITEMS.filter(c => !c.source.level);
const BADGE_SOURCE = 'xmas2026_pass';

/** XMAS2026 off → 404 before any identity or Harbor call; preview → app admins and internal test accounts only. */
export async function requirePassAccess(c: Ctx): Promise<Member> {
  const mode = xmas2026Mode(c.env.XMAS2026);
  if (mode === 'off') throw new HttpError(404, 'not_found');
  const member = await requireMember(c);
  if (mode === 'preview' && !(await previewAccess(c, member))) throw new HttpError(404, 'not_found');
  return member;
}
/** Who sees the XMAS2026 preview: app admins, internal test accounts and Harbor's preview list. */
export async function previewAccess(c: Ctx, member: Member): Promise<boolean> {
  if (member.accountClass === 'test') return true;
  const s = await previewStatus(c);
  return s.admin || s.listed;
}
/** One Harbor read: app admin, and on Harbor's preview list (the only accounts Harbor serves the pass and year report early). */
export async function previewStatus(c: Ctx): Promise<{ admin: boolean; listed: boolean }> {
  const bearer = bearerOf(c);
  const s = bearer ? await upstream.fetchCommunityStatus(c.env, bearer, providerOf(c)).catch(() => null) : null;
  return { admin: s?.admin === true, listed: s?.preview === true };
}

/**
 * Owned = Harbor mirror ∪ hearthroom grants; both are primary-key prefix reads. `member` is `?` or a correlated column.
 * Limited items drop out here the moment their time is up, so every reader (own view, public profiles) agrees.
 */
export const ownedSql = (member: string) => {
  const gone = expiredCosmetics();
  const live = gone.length ? ` AND item_key NOT IN (${gone.map(k => `'${k}'`).join(',')})` : '';
  return `SELECT item_key FROM community_cosmetic_grants WHERE member_id=${member}${live} UNION SELECT item_key FROM member_cosmetics WHERE member_id=${member}`;
};
export async function ownedCosmetics(db: D1Database, member: string): Promise<string[]> {
  const rows = await db.prepare(ownedSql('?')).bind(member, member).all<{ item_key: string }>();
  return rows.results.map(r => r.item_key);
}

/** The player's own token, 8 s budget. Token refused → 403; anything else unusable → null (unavailable). */
export async function harbor(c: Ctx, path: string, method = 'GET'): Promise<Record<string, unknown> | null> {
  let res: Response;
  try {
    res = await fetch(openApiBaseOf(c.env, providerOf(c)) + path, { method, headers: { Authorization: `Bearer ${bearerOf(c)}`, 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
  } catch { return null; }
  if (res.status === 401 || res.status === 403) throw new HttpError(403, 'pass_denied');
  if (!res.ok) return null;
  return res.json<Record<string, unknown>>().catch(() => null);
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** The page needs this season's key, tier, level, thresholds, rows and three offers. */
function validPass(body: Record<string, unknown> | null): Pass | null {
  const pass = body?.pass as Pass | undefined;
  // A different season cannot grant or revoke Christmas entitlements.
  if (!pass || pass.key !== XMAS_2026.pass) return null;
  if (!['free', 'basic', 'plus'].includes(pass.tier) || !Number.isSafeInteger(pass.level) || pass.level < 0) return null;
  const offers = pass.offers;
  if (!Array.isArray(pass.thresholds) || !isObject(pass.rows) || !isObject(offers) || !['basic', 'plus', 'upgrade'].every(k => isObject(offers[k]))) return null;
  return pass;
}

const unavailable = async (c: Ctx, member: string) => ({ pass: null, owned: await ownedCosmetics(c.env.DB, member), unavailable: true as const });

/** Read only: the pass page's numbers and the owned set (theme ownership reads this). */
export async function readPass(c: Ctx, member: string) {
  const pass = validPass(await harbor(c, '/open/v1/me/pass'));
  return pass ? { pass, owned: await ownedCosmetics(c.env.DB, member) } : unavailable(c, member);
}

export async function syncPass(c: Ctx, member: string) {
  try {
    const settled = await harbor(c, '/open/v1/me/pass/settle', 'POST');
    const pass = validPass(settled);
    const items = pass && (await harbor(c, '/open/v1/me/rewards/items'))?.items;
    if (!pass || !Array.isArray(items)) {
      await bumpOp(c.env.DB, 'campaign', 'pass_sync', 'unavailable');
      return unavailable(c, member);
    }
    const now = Date.now(), db = c.env.DB;
    const granted = new Map<string, number>();
    for (const it of items as { key?: unknown; grantedAt?: unknown }[])
      if (typeof it?.key === 'string' && PASS_KEYS.includes(it.key)) granted.set(it.key, Date.parse(String(it.grantedAt)) || now);
    const rows = { free: true, basic: pass.tier !== 'free', plus: pass.tier === 'plus' };
    for (const c of WITH_PASS) {
      if (!rows[c.source.row!]) granted.delete(c.key);
      else if (!granted.has(c.key)) granted.set(c.key, now);
    }
    for (const key of expiredCosmetics(now)) granted.delete(key);
    const badge = XMAS_2026_BADGES.filter(b => rows[b.row] && pass.level >= b.level).at(-1)?.badge;
    const removed = PASS_KEYS.filter(k => !granted.has(k));
    // One transaction; every statement is a no-op when nothing changed, so repeat syncs write no rows.
    await db.batch([
      ...[...granted].map(([key, at]) => db.prepare('INSERT OR IGNORE INTO community_cosmetic_grants(member_id,item_key,granted_at) VALUES(?,?,?)').bind(member, key, at)),
      db.prepare(`DELETE FROM community_cosmetic_grants WHERE member_id=? AND item_key IN (${removed.map(() => '?').join(',')})`).bind(member, ...removed),
      ...XMAS_2026_BADGES.map(b => b.badge === badge
        ? db.prepare('INSERT INTO community_awards(member_id,badge,source,created_at) VALUES(?,?,?,?) ON CONFLICT(member_id,badge) DO UPDATE SET revoked_at=NULL,created_at=excluded.created_at WHERE community_awards.source=excluded.source AND community_awards.revoked_at IS NOT NULL').bind(member, b.badge, BADGE_SOURCE, now)
        : db.prepare('UPDATE community_awards SET revoked_at=? WHERE member_id=? AND badge=? AND source=? AND revoked_at IS NULL').bind(now, member, b.badge, BADGE_SOURCE)),
      // Auto-public only for a player with no saved appearance: only the player's own save or this line creates the row,
      // so an existing row is the player's own choice (public off is the default) and stays as saved.
      ...(granted.size ? [db.prepare('INSERT INTO community_appearance_preferences(member_id,public_enabled,pass_public_applied) VALUES(?,1,1) ON CONFLICT(member_id) DO NOTHING').bind(member)] : []),
    ]);
    await bumpOp(db, 'campaign', 'pass_sync', 'success');
    return { pass, owned: await ownedCosmetics(db, member), ...(Array.isArray(settled?.granted) ? { granted: settled.granted } : {}) };
  } catch (error) {
    await bumpOp(c.env.DB, 'campaign', 'pass_sync', error instanceof HttpError && error.status === 403 ? 'denied' : 'error');
    throw error;
  }
}

/** Christmas star wall: holders of the plus row's level 10 item (max-level premium players). */
const TOP_ITEM = COSMETICS.find(c => c.source.kind === 'pass' && c.source.row === 'plus' && c.source.level === 10)!.key;
/**
 * Public, normal (not internal test or fenced) members with public appearance; only the public handle leaves the Worker.
 * Items granted before the sale opened are the admins' internal test grants (owner 12/20: keep admins off the wall).
 */
const WALL_FROM = `FROM community_cosmetic_grants g JOIN members m ON m.id=g.member_id
 JOIN community_appearance_preferences p ON p.member_id=g.member_id AND p.public_enabled=1
 WHERE m.account_class='normal' AND g.granted_at>=${Date.parse(XMAS_2026.sale.start)}
 AND NOT EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=m.id)`;
export type PassWall = { stars: { handle: string; name: string | null }[]; more: boolean; recent: { handle: string; name: string | null; item: string; at: number }[] };
/** The wall lists the first players to reach max level; more says it was cut. */
const WALL_MAX = 60;
/** Read only; one aggregate for everyone, cached 10 minutes at the edge and in KV. */
export async function passWall(c: Ctx): Promise<PassWall> {
  const db = c.env.DB;
  const { value } = await snapshot(c.env, ['xmas2026-pass-wall-v2'], 600, async () => {
    const [stars, recent] = await db.batch<Record<string, unknown>>([
      db.prepare(`SELECT m.handle, m.display_name AS name ${WALL_FROM} AND g.item_key=? ORDER BY g.granted_at LIMIT ${WALL_MAX + 1}`).bind(TOP_ITEM),
      db.prepare(`SELECT m.handle, m.display_name AS name, g.item_key AS item, g.granted_at AS at ${WALL_FROM} ORDER BY g.granted_at DESC LIMIT 8`),
    ]);
    return { stars: stars.results.slice(0, WALL_MAX), more: stars.results.length > WALL_MAX, recent: recent.results } as PassWall;
  }, c.executionCtx);
  return value;
}
