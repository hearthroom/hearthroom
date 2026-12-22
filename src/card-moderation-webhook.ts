import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { PROVIDER_TAKEDOWN_REASONS } from '../shared/card-moderation-notice';
import { bumpOp } from './ops-metrics';
import { DEFAULT_PROVIDER } from './providers';
import { resetQueueCountsMemo } from './review';
import { HttpError, type Env } from './types';

const ROUTE = '/internal/provider/moderation-webhook';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EVENT_ID = /^evt_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const encoder = new TextEncoder();
type WebhookOutcome = 'accepted' | 'ignored' | 'denied' | 'invalid' | 'error';

async function verify(secret: string, header: string, body: ArrayBuffer) {
  const signed = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header);
  if (!signed || Math.abs(Date.now() - Number(signed[1]) * 1000) > 300_000) return false;
  const prefix = encoder.encode(signed[1] + '.');
  const input = new Uint8Array(prefix.byteLength + body.byteLength);
  input.set(prefix);
  input.set(new Uint8Array(body), prefix.byteLength);
  const signature = Uint8Array.from(signed[2].match(/../g)!, byte => Number.parseInt(byte,16));
  const key = await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  return crypto.subtle.verify('HMAC',key,signature,input);
}

export const providerModerationWebhook = new Hono<{Bindings: Env}>();
providerModerationWebhook.post(ROUTE,bodyLimit({maxSize:8192}),async c=>{
  c.header('Cache-Control','private, no-store');
  const secret = c.env.PROVIDER_MODERATION_WEBHOOK_SECRET;
  if (!secret) throw new HttpError(503,'moderation_webhook_unavailable');
  let outcome: WebhookOutcome = 'error';
  try {
    const body = await c.req.arrayBuffer();
    if (!await verify(secret,c.req.header('Harbor-Signature') ?? '',body)) {
      outcome = 'denied';
      throw new HttpError(401,'unauthorized');
    }
    let payload: {
      id?:unknown; type?:unknown; version?:unknown; createdAt?:unknown;
      data?: {roleId?:unknown; reason?:unknown};
    } | null;
    try { payload = JSON.parse(new TextDecoder().decode(body)); }
    catch { payload = null; }
    const id = payload?.id;
    const at = typeof payload?.createdAt === 'string' ? Date.parse(payload.createdAt) : NaN;
    if (!payload || typeof id !== 'string' || !EVENT_ID.test(id) || c.req.header('Harbor-Event-Id') !== id
        || payload.version !== 1 || !Number.isFinite(at) || at > Date.now()+300_000) {
      outcome = 'invalid';
      throw new HttpError(400,'moderation_webhook_invalid');
    }
    const takedown = payload.type === 'role.taken_down';
    if (!takedown && payload.type !== 'role.restored') {
      outcome = 'ignored'; // The tenant endpoint also carries review and verification events.
      return c.body(null,204);
    }
    const role = payload.data?.roleId;
    const reason = takedown ? payload.data?.reason : '';
    if (typeof role !== 'string' || !UUID.test(role) || typeof reason !== 'string'
        || (takedown && !(PROVIDER_TAKEDOWN_REASONS as readonly string[]).includes(reason))) {
      outcome = 'invalid';
      throw new HttpError(400,'moderation_webhook_invalid');
    }
    // A Provider UUID may be the source or the currently visible sealed revision.
    // Use the local card's author relation, never a recipient supplied by the event.
    const action = takedown ? 'provider_takedown' : 'provider_restore';
    const eventKey = 'card-moderation:provider:'+id;
    // The receipt trigger updates D1 discovery and invalidates prior proof in the same transaction.
    const inserted = await c.env.DB.prepare(`WITH matches(id) AS MATERIALIZED (
      SELECT id FROM cards WHERE provider=?6 AND source_role_id=?5
      UNION
      SELECT id FROM cards WHERE provider=?6 AND approved_hosted_role_id=?5
      UNION
      SELECT card_id FROM card_moderation_receipts
      WHERE provider_role_id=?5 AND action='provider_takedown' AND ?2='provider_restore'
    )
    INSERT OR IGNORE INTO card_moderation_receipts
      (event_key,card_id,action,reason,created_at,provider_role_id,notify_author)
      SELECT ?1,c.id,?2,?3,?4,?5,
        CASE WHEN c.status='approved' THEN COALESCE((SELECT r.action<>?2 OR r.reason<>?3 FROM card_moderation_receipts r
          WHERE r.provider_role_id=?5 ORDER BY r.created_at DESC,r.action DESC LIMIT 1),1) ELSE 0 END
      FROM matches JOIN cards c ON c.id=matches.id
      WHERE (SELECT count(*) FROM matches)=1 AND c.provider=?6 AND c.registered_at<=?4
        AND (c.status='approved' OR (?2='provider_restore' AND EXISTS(SELECT 1 FROM card_moderation_receipts r
          WHERE r.provider_role_id=?5 AND r.card_id=c.id AND r.action='provider_takedown')))
        AND NOT EXISTS(SELECT 1 FROM card_moderation_receipts r WHERE r.provider_role_id=?5 AND r.created_at>?4)
      RETURNING notify_author`)
      .bind(eventKey,action,reason,at,role,DEFAULT_PROVIDER).first<{notify_author:number}>();
    if (inserted) resetQueueCountsMemo();
    outcome = inserted?.notify_author ? 'accepted' : 'ignored';
    return c.body(null,204);
  } finally {
    await bumpOp(c.env.DB,'card_moderation_webhook','receive',outcome);
  }
});
