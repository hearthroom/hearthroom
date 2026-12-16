import { CARD_NUMBER, ensureCardNumber, getCard, readAccessCard, previewCard } from './cards';
import { DEFAULT_PROVIDER, configuredProviders, type ProviderId } from './providers';
import { upstream } from './upstream';
import { HttpError, type Env } from './types';

/** Resolve a work independently of the account used to visit it. No credentials
 * are forwarded while discovering hosts; providers remain the access authority. */
export async function cardLink(env: Env, id: string, preferred: ProviderId) {
  const link = await resolveLink(env,id,preferred);
  if (link.row?.public_blocked) throw new HttpError(404, 'card not found');
  return link;
}

/** Only the author entry points and neutral HTML shells may handle a blocked
 * link. Never pass it on to a public preview, registration or metadata read. */
export async function cardEntry(env: Env, id: string, preferred: ProviderId) {
  const link = await resolveLink(env,id,preferred);
  if (!link.row?.public_blocked) return {blocked:false as const, link};
  return {blocked:true as const, row:link.row};
}

export async function accessLink(env: Env,id:string,preferred:ProviderId) {
  const link=await resolveLink(env,id,preferred,false);
  if(link.row?.public_blocked)throw new HttpError(404,'card not found');
  return link;
}

async function resolveLink<Full extends boolean = true>(env: Env, id: string, preferred: ProviderId, full:Full=true as Full) {
  const {row,policy}=await readAccessCard(env.DB,id,preferred,full,true);
  // The card already joined its own number. A missing or conflicting
  // assignment still needs the historical number and provider checks.
  if(row && (!CARD_NUMBER.test(id) || row.num===Number(id))) {
    if(row.provider!==DEFAULT_PROVIDER)throw new HttpError(404,'card not found');
    return {row,policy,source:{provider:DEFAULT_PROVIDER,roleId:row.source_role_id}} as const;
  }
  const numbered = CARD_NUMBER.test(id)
    ? await env.DB.prepare('SELECT num,provider,source_role_id FROM card_numbers WHERE num=?').bind(Number(id)).first<{num:number;provider:ProviderId;source_role_id:string}>()
    : null;
  if (CARD_NUMBER.test(id) && !numbered) return {row:null,policy:undefined,source:null};
  const lookupId = numbered?.source_role_id ?? id;
  const lookupProvider = numbered?.provider ?? preferred;
  type Work = {id:string;source_provider:ProviderId;source_role_id:string};
  // A registered global ID/number is authoritative, even if an unrelated work
  // happens to use the same string. Only look up that card's own work.
  const work = row || numbered
    ? await env.DB.prepare('SELECT id,source_provider,source_role_id FROM works WHERE source_provider=? AND source_role_id=?')
      .bind(row?.provider ?? numbered!.provider,row?.source_role_id ?? numbered!.source_role_id).first<Work>()
    : await env.DB.prepare(`SELECT id,source_provider,source_role_id FROM works
      WHERE id=? OR (source_provider=? AND source_role_id=?) OR id IN
        (SELECT work_id FROM work_copies WHERE provider=? AND role_id=?)
      ORDER BY (id=?) DESC LIMIT 1`).bind(lookupId,lookupProvider,lookupId,lookupProvider,lookupId,lookupId).first<Work>();
  // Copy links can arrive without a provider hint too.
  const neutralWork = work ?? (row || numbered ? null : await env.DB.prepare(`SELECT id,source_provider,source_role_id FROM works
    WHERE source_role_id=? OR id IN (SELECT work_id FROM work_copies WHERE role_id=?)
    ORDER BY id LIMIT 2`).bind(id,id).all<Work>()
    .then(r => r.results.length === 1 ? r.results[0] : null));
  const found = row ?? (neutralWork ? await getCard(env.DB, neutralWork.source_role_id, neutralWork.source_provider) : null);
  if ((found && found.provider!==DEFAULT_PROVIDER) || (numbered && numbered.provider!==DEFAULT_PROVIDER) || (neutralWork && neutralWork.source_provider!==DEFAULT_PROVIDER)) throw new HttpError(404, 'card not found');
  return {
    row:found,policy,
    source: found ? {provider:found.provider as ProviderId,roleId:found.source_role_id}
      : neutralWork ? {provider:neutralWork.source_provider,roleId:neutralWork.source_role_id}
      : numbered ? {provider:numbered.provider,roleId:numbered.source_role_id} : null,
  };
}

export async function linkPreview(env:Env,id:string,link:Awaited<ReturnType<typeof cardLink>>,lang:string) {
  if (!link.source && CARD_NUMBER.test(id)) return null;
  const candidates = link.source ? [link.source] : configuredProviders(env).map(provider=>({provider,roleId:id}));
  const results = await Promise.all(candidates.map(async source => {
    try { return {source,role:await upstream.fetchRole(env,source.roleId,source.provider)}; }
    catch (error) {
      if (error instanceof HttpError && error.status < 500) return null;
      return {error};
    }
  }));
  const found=results.filter((r): r is NonNullable<typeof r> & {source:typeof candidates[number];role:Awaited<ReturnType<typeof upstream.fetchRole>>} => !!r && 'role' in r);
  if (found.length > 1) throw new HttpError(409,'card_provider_ambiguous');
  if (!found.length) {
    if (results.some(r=>r && 'error' in r)) throw new HttpError(502,'card_host_unavailable');
    return null;
  }
  const {source,role}=found[0];
  // A withdrawn card has no cards row, but its moderation decision persists.
  const blocked = !link.row && await env.DB.prepare('SELECT public_blocked FROM moderation_state WHERE provider=? AND source_role_id=?')
    .bind(source.provider,source.roleId).first<{public_blocked:number}>();
  if (blocked && blocked.public_blocked) throw new HttpError(404,'card not found');
  const num = link.row?.num ?? await ensureCardNumber(env.DB,source.provider,source.roleId);
  const author=await env.DB.prepare(`SELECT handle,is_official,display_name,
    CASE WHEN display_name IS NOT NULL THEN avatar_url END AS community_avatar FROM members WHERE id=COALESCE(
    (SELECT owner_member_id FROM member_connections WHERE provider=? AND external_id=?),
    (SELECT member_id FROM member_identities WHERE provider=? AND external_id=?))`)
    .bind(source.provider,String(role.authorNumId),source.provider,String(role.authorNumId)).first<{handle:string;is_official:number;display_name:string|null;community_avatar:string|null}>();
  const preview=previewCard(role,lang,source.provider,num);
  return {
    ...preview,
    author:{...preview.author,handle:author?.handle??null,official:author?.is_official===1,
      name:author?.display_name??preview.author.name,avatar:author?.community_avatar??preview.author.avatar},
    sourceRoleId:source.roleId,
    ...(link.row ? {num:link.row.num,status:link.row.status,rating:link.row.status==='unlisted'?null:link.row.rating??null} : {}),
  };
}
