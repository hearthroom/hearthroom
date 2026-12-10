import { Hono } from 'hono';
import { metric, rewrapCredential, type Credential } from './account-auth';
import { MAINTENANCE_KEY, PROVIDER_CUTOVER_KEY, providerWritersPaused, readMaintenance } from './maintenance';
import { DEFAULT_PROVIDER } from './providers';
import { PREVIOUS_PROVIDER_ID } from './provider-alias';
import { HttpError, type Env } from './types';

export const PROVIDER_ENVELOPE_PATH = '/internal/auth/provider-envelope';
const BATCH_SIZE = 100;
const NONCE = /^[a-f0-9]{64}$/;
const LEGACY_ENVELOPE = "provider=? AND json_extract(payload,'$.v') IS NOT 2";
type Control = {run_id: string; token_hash: string; direction: 'forward' | 'rollback'; expires_at: number};
type Restore = {external_id: string; generation: string; prior_payload: string; applied_payload: string};

async function checkControl(db: D1Database, authorization: string): Promise<Control> {
  const nonce = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!NONCE.test(nonce)) throw new HttpError(403, 'credential_envelope_denied');
  const control = await db.withSession('first-primary').prepare('SELECT * FROM provider_envelope_control WHERE singleton=1').first<Control>();
  if (!control || !NONCE.test(control.token_hash) || control.expires_at <= Date.now()) {
    throw new HttpError(403, 'credential_envelope_denied');
  }
  const expected = Uint8Array.from(control.token_hash.match(/../g)!, byte => Number.parseInt(byte,16));
  const actual = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce));
  if (!crypto.subtle.timingSafeEqual(actual, expected)) throw new HttpError(403, 'credential_envelope_denied');
  if (!(await readMaintenance(db)).enabled || !(await providerWritersPaused(db))) throw new HttpError(409, 'credential_envelope_maintenance_required');
  return control;
}

function beginBatch(db: D1Database, batch: string, control: Control, count: number) {
  // Recheck both operator gates at commit time because the window can close during encryption.
  return db.prepare(`INSERT INTO provider_envelope_batches(batch_id,run_id,direction,row_count,created_at)
    VALUES (?,?,?,
      CASE WHEN EXISTS(SELECT 1 FROM provider_envelope_control WHERE singleton=1 AND run_id=? AND token_hash=?
        AND direction=? AND expires_at=? AND expires_at > CAST(unixepoch('subsec')*1000 AS INTEGER))
      AND EXISTS(SELECT 1 FROM community_settings WHERE key=? AND json_extract(value,'$.enabled')=1)
      AND EXISTS(SELECT 1 FROM community_settings WHERE key=? AND value='true')
      THEN ? ELSE 0 END,?)`)
    .bind(batch,control.run_id,control.direction,control.run_id,control.token_hash,control.direction,control.expires_at,MAINTENANCE_KEY,PROVIDER_CUTOVER_KEY,count,Date.now());
}

async function forward(env: Env, control: Control): Promise<number> {
  const {DB: db} = env;
  const {results} = await db.withSession('first-primary')
    .prepare(`SELECT * FROM account_credentials WHERE ${LEGACY_ENVELOPE} ORDER BY external_id LIMIT ?`)
    .bind(PREVIOUS_PROVIDER_ID,BATCH_SIZE).all<Credential>();
  if (!results.length) return 0;
  const batch = crypto.randomUUID();
  const statements = await Promise.all(results.map(async row => {
    const next = await rewrapCredential(env,row);
    return [
      // If the live row diverged, the prior_payload NOT NULL constraint aborts the entire D1 batch.
      db.prepare(`INSERT INTO provider_envelope_ledger(run_id,external_id,generation,prior_payload,applied_payload,applied_batch)
        VALUES (?,?,?,(SELECT payload FROM account_credentials WHERE provider=? AND external_id=? AND generation=?
          AND payload=? AND state=? AND expires_at=? AND refresh_started IS ? AND updated_at=? AND audience=?),?,?)`)
        .bind(control.run_id,row.external_id,row.generation,row.provider,row.external_id,row.generation,
          row.payload,row.state,row.expires_at,row.refresh_started,row.updated_at,row.audience,next,batch),
      db.prepare('UPDATE account_credentials SET payload=? WHERE provider=? AND external_id=? AND generation=?')
        .bind(next,row.provider,row.external_id,row.generation),
    ];
  }));
  await db.batch([beginBatch(db,batch,control,results.length),...statements.flat()]);
  return results.length;
}

async function rollback(db: D1Database, control: Control): Promise<number> {
  const {results} = await db.withSession('first-primary').prepare(`SELECT external_id,generation,prior_payload,applied_payload
    FROM provider_envelope_ledger WHERE run_id=? AND restored_batch IS NULL ORDER BY external_id LIMIT ?`)
    .bind(control.run_id,BATCH_SIZE).all<Restore>();
  if (!results.length) return 0;
  const batch = crypto.randomUUID();
  const statements = results.flatMap(row => [
    db.prepare(`UPDATE provider_envelope_batches SET row_count=CASE WHEN
      EXISTS(SELECT 1 FROM account_credentials WHERE provider=? AND external_id=? AND generation=? AND payload=?)
      AND EXISTS(SELECT 1 FROM provider_envelope_ledger WHERE run_id=? AND external_id=? AND generation=? AND restored_batch IS NULL)
      THEN row_count ELSE 0 END WHERE batch_id=?`)
      .bind(PREVIOUS_PROVIDER_ID,row.external_id,row.generation,row.applied_payload,control.run_id,row.external_id,row.generation,batch),
    db.prepare('UPDATE account_credentials SET payload=? WHERE provider=? AND external_id=? AND generation=?')
      .bind(row.prior_payload,PREVIOUS_PROVIDER_ID,row.external_id,row.generation),
    db.prepare('UPDATE provider_envelope_ledger SET restored_batch=? WHERE run_id=? AND external_id=? AND generation=?')
      .bind(batch,control.run_id,row.external_id,row.generation),
  ]);
  await db.batch([beginBatch(db,batch,control,results.length),...statements]);
  return results.length;
}

async function remaining(db: D1Database, control: Control): Promise<number> {
  const primary = db.withSession('first-primary');
  const statement = control.direction==='forward'
    ? primary.prepare(`SELECT count(*) AS n FROM account_credentials WHERE ${LEGACY_ENVELOPE}`).bind(PREVIOUS_PROVIDER_ID)
    : primary.prepare('SELECT count(*) AS n FROM provider_envelope_ledger WHERE run_id=? AND restored_batch IS NULL').bind(control.run_id);
  return (await statement.first<number>('n'))!;
}

export const providerEnvelopeRoutes = new Hono<{Bindings: Env}>();
providerEnvelopeRoutes.post(PROVIDER_ENVELOPE_PATH, async c => {
  c.header('Cache-Control','private, no-store');
  const {DB: db} = c.env;
  let control: Control | undefined;
  let outcome = 'unavailable';
  try {
    control = await checkControl(db,c.req.header('Authorization') ?? '');
    if (!PREVIOUS_PROVIDER_ID) throw new HttpError(503,'credential_envelope_unavailable');
    const processed = control.direction==='forward' ? await forward(c.env,control) : await rollback(db,control);
    const pending = await remaining(db,control);
    outcome = processed ? 'committed' : 'drained';
    return c.json({processed,remaining:pending});
  } catch (err) {
    if (err instanceof HttpError) return c.json({error:err.message},err.status);
    if (String(err).includes('provider_envelope_ledger.prior_payload') || String(err).includes('CHECK constraint failed: row_count > 0')) {
      outcome = 'cas_conflict';
      return c.json({error:'credential_envelope_conflict'},409);
    }
    return c.json({error:'credential_envelope_unavailable'},503);
  } finally {
    if (control) await metric(c.env,`credential_envelope_${control.direction}`,'site',outcome).catch(()=>{});
  }
});
