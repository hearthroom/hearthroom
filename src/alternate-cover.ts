import { bumpOp } from './ops-metrics';
import { HttpError, type Env } from './types';

const PREFIX = 'alternate-covers/';
const FORMATS = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const ALTERNATE_COVER_MAX_BYTES = 5 * 1024 * 1024;
export const ALTERNATE_COVER_KEY = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const objectKey = (id: string, variant: 'original' | 'list' | 'share') => `${PREFIX}${id}/${variant}`;

export async function hasAlternateCoverShare(env: Env, id: string) {
  return ALTERNATE_COVER_KEY.test(id) && !!await env.AVATARS?.head(objectKey(id,'share')).catch(() => null);
}

export async function reviewAlternateCoverKey(db: D1Database, submission: { id: string; flip_of?: string | null; reopen_of?: string | null }) {
  return db.prepare(`SELECT cover_alternate_key FROM hosting_versions WHERE submission_id IN (?1,?2,?3)
    AND cover_alternate_key IS NOT NULL ORDER BY (submission_id=?1) DESC LIMIT 1`)
    .bind(submission.id,submission.flip_of ?? null,submission.reopen_of ?? null).first<string>('cover_alternate_key');
}

export async function uploadAlternateCover(env: Env, card: number, expected: string | null, request: Request) {
  if (!env.AVATARS || !env.IMAGES) throw new HttpError(503, 'cover_alternate_unavailable');
  const type = request.headers.get('Content-Type') ?? '';
  if (!FORMATS.has(type)) throw new HttpError(400, 'cover_alternate_invalid');
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > ALTERNATE_COVER_MAX_BYTES) throw new HttpError(400, 'cover_alternate_invalid');
  const info = await env.IMAGES.info(new Blob([bytes]).stream()).catch(() => null);
  if (!info || info.format !== type || !('width' in info) || info.width < 1 || info.height <= info.width || info.width * info.height > 16_000_000) {
    throw new HttpError(400, 'cover_alternate_invalid');
  }
  const id = crypto.randomUUID();
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
  // Register before writing the object. A conflict or interrupted upload is
  // collectable, while either a draft or a sealed version keeps its bytes.
  await env.DB.prepare('INSERT INTO avatar_cleanup(key,delete_after) VALUES (?,?)')
    .bind(idToCleanupKey(id),Date.now()+3600000).run();
  try {
    await env.AVATARS.put(objectKey(id,'original'),bytes,{
      httpMetadata:{contentType:type},
      customMetadata:{width:String(info.width),height:String(info.height)},
    });
  } catch {
    await bumpOp(env.DB,'cover_alternate','upload','error');
    throw new HttpError(503, 'cover_alternate_unavailable');
  }
  const written = await env.DB.prepare('UPDATE card_numbers SET cover_alternate_key=?,cover_alternate_digest=? WHERE num=? AND cover_alternate_key IS ?')
    .bind(id,digest,card,expected).run();
  if (!written.meta.changes) throw new HttpError(409, 'cover_alternate_changed');
  await bumpOp(env.DB,'cover_alternate','upload','success');
}

const idToCleanupKey = (id: string) => `${PREFIX}${id}`;

export function deleteAlternateCoverObjects(bucket: R2Bucket, key: string) {
  const id = key.slice(PREFIX.length);
  return bucket.delete([objectKey(id,'original'),objectKey(id,'list'),objectKey(id,'share')]);
}

export async function alternateCoverImage(env: Env, id: string | null | undefined, variant: 'original' | 'list' | 'share') {
  if (!id || !ALTERNATE_COVER_KEY.test(id)) return null;
  const object = await env.AVATARS?.get(objectKey(id,variant));
  if (!object) return null;
  return new Response(object.body,{
    headers:{
      'Content-Type':variant === 'original' ? object.httpMetadata?.contentType ?? 'application/octet-stream' : 'image/jpeg',
      'Cache-Control':'private, no-store',
      'X-Content-Type-Options':'nosniff',
    },
  });
}

export async function composeApprovedAlternateCover(env: Env, id: string) {
  const bucket = env.AVATARS;
  const images = env.IMAGES;
  if (!bucket || !images || !ALTERNATE_COVER_KEY.test(id)) return;
  try {
    if (await bucket.head(objectKey(id,'share'))) return;
    const original = await bucket.get(objectKey(id,'original'));
    if (!original) throw new Error('missing original');
    const width = Number(original.customMetadata?.width);
    const height = Number(original.customMetadata?.height);
    const insetWidth = Math.round(630 * width / height);
    if (!Number.isInteger(insetWidth) || insetWidth < 1 || insetWidth > 630) throw new Error('invalid dimensions');
    const bytes = await original.arrayBuffer();
    const source = () => new Blob([bytes]).stream();
    const preview = await images.input(source()).transform({width:1200,height:630,fit:'cover',blur:24,brightness:0.75})
      .draw(images.input(source()).transform({width:insetWidth,height:630,fit:'contain'}),
        {left:Math.floor((1200-insetWidth)/2),top:0})
      .output({format:'image/jpeg',quality:84,anim:false});
    const list = await images.input(source()).transform({width:384,height:512,fit:'cover'})
      .output({format:'image/jpeg',quality:86,anim:false});
    // Images responds with a stream whose length may be unknown to R2.
    const [listBytes,shareBytes] = await Promise.all([list.response().arrayBuffer(),preview.response().arrayBuffer()]);
    const httpMetadata = {contentType:'image/jpeg'};
    await bucket.put(objectKey(id,'list'),listBytes,{httpMetadata});
    await bucket.put(objectKey(id,'share'),shareBytes,{httpMetadata});
    await bumpOp(env.DB,'cover_alternate','compose','success');
  } catch {
    // A failed derivative cannot leak the author's draft or change a review verdict.
    await bumpOp(env.DB,'cover_alternate','compose','error');
  }
}
