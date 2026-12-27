import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { upsertCard } from '../src/cards';
import { hostGateway } from '../src/hosting';
import { HttpError } from '../src/types';
import { restoreWorkshopUpstream, workshopUpstream, type WorkshopStateItem } from '../src/workshop-gateway';
import { bearer, identities, makeMember, resetDb, restoreUpstream, role } from './helpers';

const OWNER = 74201;
const OTHER = 74202;
const PRIVATE_ROLE = '6f1b6a52-6c1e-4f43-9f43-2b7c1a000001';
const UNREG_ROLE = '6f1b6a52-6c1e-4f43-9f43-2b7c1a000002';
const up = workshopUpstream as any;
const origHostRead = hostGateway.read;

function stateDlc(
  workshopId: string,
  roleId: string,
  over: Partial<WorkshopStateItem> & {
    name?: string;
    summary?: string;
    readme?: string;
    rating?: string;
    defaultAttach?: boolean;
    updateNote?: string;
  } = {},
): WorkshopStateItem {
  const authorPublicNo = over.authorPublicNo ?? OWNER;
  const cardOwnerPublicNo = over.cardOwnerPublicNo ?? OWNER;
  const rating = over.rating ?? 'G';
  const name = over.name ?? '私人卡作者擴充包';
  const summary = over.summary ?? '僅作者本人於未過審卡可見的 DLC';
  const readme = over.readme ?? '## 說明\n\n作者私密測試內容。';
  const defaultAttach = over.defaultAttach ?? false;
  const updateNote = over.updateNote ?? '初版';
  const version = over.version ?? 1;
  const publishedAt = over.updatedAt ?? Date.now();
  return {
    workshopId,
    workId: roleId,
    sourceRoleId: roleId,
    authorPublicNo,
    cardOwnerPublicNo,
    version,
    moderationState: over.moderationState ?? 'approved',
    ownerState: over.ownerState ?? 'visible',
    ownerReason: over.ownerReason ?? null,
    ownerGeneration: over.ownerGeneration ?? 0,
    joinCount: over.joinCount ?? 1,
    viewerJoined: over.viewerJoined ?? false,
    viewerAccessible: over.viewerAccessible ?? true,
    residentChars: over.residentChars ?? 42,
    kinds: over.kinds ?? ['lore', 'opening'],
    contents: over.contents ?? { loreCount: 2, ruleCount: 0, openingCount: 1 },
    updatedAt: publishedAt,
    sealed: {
      name,
      summary,
      readme,
      coverUrl: '',
      rating,
      defaultAttach,
      updateNote,
    },
    publication: over.moderationState === 'draft' ? null : {
      workshopId,
      releaseId: crypto.randomUUID(),
      workId: roleId,
      sourceRoleId: roleId,
      kind: authorPublicNo === cardOwnerPublicNo ? 'dlc' : 'lorebook',
      status: 'published',
      version,
      draftRevision: 2,
      publishedAt,
      contentHash: 'synthetic-hash',
      authorPublicNo,
      cardOwnerPublicNo,
      ownerState: over.ownerState ?? 'visible',
      ownerGeneration: over.ownerGeneration ?? 0,
      residentChars: over.residentChars ?? 42,
      policyVersion: 2,
      publicationRevision: 1,
      sealed: {
        name,
        summary,
        readme,
        coverUrl: '',
        rating,
        defaultAttach,
        updateNote,
      },
    },
  };
}

beforeEach(async () => {
  await resetDb();
  identities({ owner: OWNER, other: OTHER });
  await makeMember(OWNER);
  await makeMember(OTHER);
  await env.DB.prepare("UPDATE members SET country_region='TW', show_nsfw=1, age_verified_at=?, adult_consent_version=1 WHERE id IN ('member-74201','member-74202')")
    .bind(Date.now())
    .run();
});

afterEach(() => {
  restoreWorkshopUpstream();
  restoreUpstream();
  hostGateway.read = origHostRead;
});

it.each(['unlisted', 'private', 'unshared', 'pending', 'draft'] as const)(
  'allows only the card owner to list own published DLCs on a %s card',
  async (status) => {
    const { id: cardId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER }), 1);
    await env.DB.prepare("UPDATE cards SET status=?, rating='G' WHERE id=?").bind(status, cardId).run();

    const ownDlcId = crypto.randomUUID();
    const playerExtId = crypto.randomUUID();
    const draftDlcId = crypto.randomUUID();
    const revokedDlcId = crypto.randomUUID();
    up.state = async (_env: unknown, query: { sourceRoleId?: string }, token?: string | null) => {
      expect(query.sourceRoleId).toBe(PRIVATE_ROLE);
      expect(token).toBe('owner');
      return {
        workId: PRIVATE_ROLE,
        allowNew: true,
        revision: 2,
        policyRevision: 2,
        items: [
          stateDlc(ownDlcId, PRIVATE_ROLE, { viewerJoined: true }),
          stateDlc(playerExtId, PRIVATE_ROLE, { authorPublicNo: OTHER, name: '他人擴充' }),
          stateDlc(draftDlcId, PRIVATE_ROLE, { moderationState: 'draft', version: 0, name: '未發布草稿' }),
          stateDlc(revokedDlcId, PRIVATE_ROLE, { moderationState: 'revoked', name: '已撤下 DLC' }),
        ],
      };
    };

    const ownerRes = await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`, { headers: bearer('owner') });
    expect(ownerRes.status).toBe(200);
    const body = (await ownerRes.json()) as any;
    expect(body).toMatchObject({ tabVisible: true, allowNew: true, viewerIsOwner: true, total: 1 });
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      id: ownDlcId,
      cardId: String(cardId),
      kind: 'dlc',
      byCardAuthor: true,
      joined: true,
      name: '私人卡作者擴充包',
    });

    // Non-owner and anonymous must get 404.
    expect((await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`, { headers: bearer('other') })).status).toBe(404);
    expect((await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`)).status).toBe(404);

    // Public projection tables stay untouched.
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM workshops').first<{ n: number }>())!.n).toBe(0);
  },
);

it('returns 404 even for the owner when the private card is public_blocked or has a disallowed status', async () => {
  const { id: cardId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER }), 1);
  let stateCalls = 0;
  up.state = async () => {
    stateCalls++;
    return { workId: PRIVATE_ROLE, allowNew: true, revision: 2, policyRevision: 2, items: [stateDlc(crypto.randomUUID(), PRIVATE_ROLE)] };
  };

  await env.DB.prepare("UPDATE cards SET status='private', public_blocked=1, rating='G' WHERE id=?").bind(cardId).run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`, { headers: bearer('owner') })).status).toBe(404);

  await env.DB.prepare("UPDATE cards SET status='rejected', public_blocked=0, rating='G' WHERE id=?").bind(cardId).run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`, { headers: bearer('owner') })).status).toBe(404);
  expect(stateCalls).toBe(0);
});

it('preserves adult and CN region gates on private cards without leaking existence to non-owners', async () => {
  const { id: cardId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', rating='R' WHERE id=?").bind(cardId).run();

  const dlcId = crypto.randomUUID();
  up.state = async () => ({
    workId: PRIVATE_ROLE,
    allowNew: true,
    revision: 2,
    policyRevision: 2,
    items: [stateDlc(dlcId, PRIVATE_ROLE, { rating: 'R' })],
  });

  // Non-owner without adult access still gets 404, never 403.
  await env.DB.prepare("UPDATE members SET show_nsfw=0 WHERE id='member-74202'").run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`, { headers: bearer('other') })).status).toBe(404);

  // Owner in TW without adult enabled gets 403 adult_content.
  await env.DB.prepare("UPDATE members SET show_nsfw=0, country_region='TW' WHERE id='member-74201'").run();
  const gated = await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`, { headers: bearer('owner') });
  expect(gated.status).toBe(403);
  expect(await gated.json()).toMatchObject({ error: 'adult_content' });

  // Owner in CN gets 404 even when show_nsfw=1.
  await env.DB.prepare("UPDATE members SET show_nsfw=1, country_region='CN' WHERE id='member-74201'").run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`, { headers: bearer('owner') })).status).toBe(404);

  // Owner in TW with adult enabled gets 200.
  await env.DB.prepare("UPDATE members SET show_nsfw=1, country_region='TW' WHERE id='member-74201'").run();
  const ok = await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`, { headers: bearer('owner') });
  expect(ok.status).toBe(200);
  expect(((await ok.json()) as any).items).toHaveLength(1);

  // Non-adult private card with an R-rated DLC hides that DLC when adult is off or region is CN.
  await env.DB.prepare("UPDATE cards SET rating='G' WHERE id=?").bind(cardId).run();
  await env.DB.prepare("UPDATE members SET show_nsfw=0, country_region='TW' WHERE id='member-74201'").run();
  const filtered = (await (await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`, { headers: bearer('owner') })).json()) as any;
  expect(filtered).toMatchObject({ tabVisible: true, total: 0, items: [] });
});

it('supports unregistered private cards (card_numbers only) for owner only, respecting moderation_state.public_blocked', async () => {
  await env.DB.prepare("INSERT INTO card_numbers(provider,source_role_id) VALUES('arkolink',?)").bind(UNREG_ROLE).run();
  const num = (await env.DB.prepare('SELECT num FROM card_numbers WHERE source_role_id=?').bind(UNREG_ROLE).first<{ num: number }>())!.num;

  const dlcId = crypto.randomUUID();
  let policyAllow = true;
  let upstreamCalls = 0;
  up.policyGet = async (_env: unknown, token: string, roleId: string) => {
    upstreamCalls++;
    if (token !== 'owner' || roleId !== UNREG_ROLE) throw new HttpError(404, 'not_found');
    return { workId: UNREG_ROLE, sourceRoleId: UNREG_ROLE, allowNew: policyAllow, revision: 2, items: [] };
  };
  up.state = async (_env: unknown, query: { sourceRoleId?: string }, token?: string | null) => {
    expect(query.sourceRoleId).toBe(UNREG_ROLE);
    expect(token).toBe('owner');
    return {
      workId: UNREG_ROLE,
      allowNew: policyAllow,
      revision: 2,
      policyRevision: 2,
      items: [stateDlc(dlcId, UNREG_ROLE)],
    };
  };

  // Owner by card number gets 200 with own DLC.
  const ownerRes = await SELF.fetch(`https://c.test/v1/cards/${num}/workshop`, { headers: bearer('owner') });
  expect(ownerRes.status).toBe(200);
  expect(await ownerRes.json()).toMatchObject({
    tabVisible: true,
    allowNew: true,
    viewerIsOwner: true,
    total: 1,
    items: [expect.objectContaining({ id: dlcId, cardId: String(num), kind: 'dlc', byCardAuthor: true })],
  });

  // Non-owner and anonymous get 404.
  expect((await SELF.fetch(`https://c.test/v1/cards/${num}/workshop`, { headers: bearer('other') })).status).toBe(404);
  expect((await SELF.fetch(`https://c.test/v1/cards/${num}/workshop`)).status).toBe(404);

  // Unknown number stops before Provider.
  const callsBefore = upstreamCalls;
  expect((await SELF.fetch(`https://c.test/v1/cards/${num + 999}/workshop`, { headers: bearer('owner') })).status).toBe(404);
  expect(upstreamCalls).toBe(callsBefore);

  // Closed policy returns tabVisible: false.
  policyAllow = false;
  const closed = await SELF.fetch(`https://c.test/v1/cards/${num}/workshop`, { headers: bearer('owner') });
  expect(closed.status).toBe(200);
  expect(await closed.json()).toMatchObject({ tabVisible: false, allowNew: false, viewerIsOwner: true, items: [] });

  // Blocked in moderation_state returns 404 even for owner.
  policyAllow = true;
  await env.DB.prepare("INSERT INTO moderation_state(provider,source_role_id,public_blocked) VALUES('arkolink',?,1)").bind(UNREG_ROLE).run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${num}/workshop`, { headers: bearer('owner') })).status).toBe(404);
});

it('allows only the card owner to view own private-card DLC in batch, detail, and versions', async () => {
  const { id: cardId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER, name: '私密主卡' }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', rating='G', approved_hosted_role_id='stale-hosted-role' WHERE id=?").bind(cardId).run();

  const dlcId = crypto.randomUUID();
  let policyOpen = true;
  up.policyGet = async (_env: unknown, token: string, roleId: string) => {
    if (token !== 'owner' || roleId !== PRIVATE_ROLE) throw new HttpError(404, 'not_found');
    return { workId: PRIVATE_ROLE, sourceRoleId: PRIVATE_ROLE, allowNew: policyOpen, revision: 2, items: [] };
  };
  up.state = async (_env: unknown, query: { workshopIds?: string[]; sourceRoleId?: string }, token?: string | null) => {
    if (query.workshopIds?.includes(dlcId)) {
      return {
        items: [stateDlc(dlcId, PRIVATE_ROLE, { viewerJoined: token === 'owner', updateNote: '修正開頭劇情' })],
      };
    }
    return { workId: PRIVATE_ROLE, allowNew: policyOpen, revision: 2, policyRevision: 2, items: [] };
  };
  up.playerDisplay = async () => ({ displayedIds: [], items: [] });

  // Batch (used by 「已加入」 tab): owner gets the DLC, other/anon get empty list.
  const batchOwner = await SELF.fetch(`https://c.test/v1/workshops?ids=${dlcId}`, { headers: bearer('owner') });
  expect(batchOwner.status).toBe(200);
  expect(await batchOwner.json()).toMatchObject({
    items: [expect.objectContaining({ id: dlcId, cardId: String(cardId), kind: 'dlc', joined: true })],
  });
  expect(await (await SELF.fetch(`https://c.test/v1/workshops?ids=${dlcId}`, { headers: bearer('other') })).json()).toEqual({ items: [] });
  expect(await (await SELF.fetch(`https://c.test/v1/workshops?ids=${dlcId}`)).json()).toEqual({ items: [] });

  // Detail: owner gets 200 with source_role_id (not stale approved_hosted_role_id), others get 404.
  const detailOwner = await SELF.fetch(`https://c.test/v1/workshops/${dlcId}`, { headers: bearer('owner') });
  expect(detailOwner.status).toBe(200);
  expect(await detailOwner.json()).toMatchObject({
    id: dlcId,
    kind: 'dlc',
    availability: 'open',
    joined: true,
    readme: '## 說明\n\n作者私密測試內容。',
    card: expect.objectContaining({ id: String(cardId), num: Number(cardId), roleId: PRIVATE_ROLE }),
  });
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}`, { headers: bearer('other') })).status).toBe(404);
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}`)).status).toBe(404);

  // Versions: owner gets 200 with version entry, others get 404.
  const versionsOwner = await SELF.fetch(`https://c.test/v1/workshops/${dlcId}/versions`, { headers: bearer('owner') });
  expect(versionsOwner.status).toBe(200);
  expect(await versionsOwner.json()).toMatchObject({
    items: [expect.objectContaining({ version: 1, note: '修正開頭劇情' })],
    hasMore: false,
  });
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}/versions`, { headers: bearer('other') })).status).toBe(404);

  // Comments stay 404 on unapproved cards.
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}/comments`, { headers: bearer('owner') })).status).toBe(404);

  // Closing policy hides detail, versions, and batch even for owner.
  policyOpen = false;
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}`, { headers: bearer('owner') })).status).toBe(404);
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}/versions`, { headers: bearer('owner') })).status).toBe(404);
  expect(await (await SELF.fetch(`https://c.test/v1/workshops?ids=${dlcId}`, { headers: bearer('owner') })).json()).toEqual({ items: [] });

  // public_blocked hides detail and batch even if policy is open.
  policyOpen = true;
  await env.DB.prepare('UPDATE cards SET public_blocked=1 WHERE id=?').bind(cardId).run();
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}`, { headers: bearer('owner') })).status).toBe(404);
  expect(await (await SELF.fetch(`https://c.test/v1/workshops?ids=${dlcId}`, { headers: bearer('owner') })).json()).toEqual({ items: [] });
});

it('includes own private/draft cards in /v1/me/workshop-cards for owner only, without leaking to others', async () => {
  const { id: privateId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER, name: '我的私人卡' }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', rating='G', approved_hosted_role_id='stale-hosted' WHERE id=?").bind(privateId).run();
  await env.DB.prepare("INSERT INTO workshop_policies(provider,work_id,card_id,allow_new,revision,consent_version,updated_at) VALUES('arkolink',?,?,1,2,2,?)")
    .bind(PRIVATE_ROLE, privateId, Date.now())
    .run();

  const { id: blockedId } = await upsertCard(env.DB, role({ roleId: UNREG_ROLE, authorNumId: OWNER, name: '被封鎖私人卡' }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', public_blocked=1, rating='G' WHERE id=?").bind(blockedId).run();

  const ownerRes = await SELF.fetch('https://c.test/v1/me/workshop-cards', { headers: bearer('owner') });
  expect(ownerRes.status).toBe(200);
  const ownerItems = ((await ownerRes.json()) as any).items as any[];
  expect(ownerItems.map((i) => i.cardId)).toEqual([String(privateId)]);
  expect(ownerItems[0]).toMatchObject({
    cardId: String(privateId),
    roleId: PRIVATE_ROLE,
    allowNew: true,
    viewerIsOwner: true,
  });

  // Other user must NOT see OWNER's private card.
  const otherRes = await SELF.fetch('https://c.test/v1/me/workshop-cards', { headers: bearer('other') });
  expect(otherRes.status).toBe(200);
  expect(((await otherRes.json()) as any).items).toEqual([]);
});

it('uses idx_cards_author with bounded D1 reads for owner private cards in /v1/me/workshop-cards', async () => {
  const { id: seedId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER, name: '作者私卡' }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', rating='G' WHERE id=?").bind(seedId).run();

  // Pad catalog with 500 other-author cards so a table scan would read >=500 rows.
  const columns = (await env.DB.prepare('PRAGMA table_info(cards)').all<{
    name: string; pk: number; notnull: number; dflt_value: unknown;
  }>()).results
    .filter((c) => !c.pk && c.notnull && c.dflt_value === null && c.name !== 'provider' && c.name !== 'source_role_id' && c.name !== 'author_num_id')
    .map((c) => c.name);
  await env.DB.prepare(
    `WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<500)
     INSERT INTO cards(provider, source_role_id, author_num_id, ${columns.join(',')})
     SELECT 'arkolink', 'pad-role-'||seq.n, 900000+seq.n, ${columns.map((c) => 'cards.' + c).join(',')}
     FROM seq, cards WHERE cards.id=?`,
  ).bind(seedId).run();

  const sql = `SELECT c.*,
              COALESCE(
                (SELECT IIF(p.consent_version=2,p.allow_new,0) FROM workshop_policies p WHERE p.card_id = c.id ORDER BY p.updated_at DESC LIMIT 1),
                0
              ) AS allow_new,
              COALESCE(
                (SELECT mc.owner_member_id FROM member_connections mc WHERE mc.provider = c.provider AND mc.external_id = CAST(c.author_num_id AS TEXT)),
                (SELECT mi.member_id FROM member_identities mi WHERE mi.provider = c.provider AND mi.external_id = CAST(c.author_num_id AS TEXT))
              ) AS owner_member_id
       FROM cards c
       WHERE c.author_num_id = ?1 AND c.provider = ?2
         AND c.status IN ('unlisted', 'private', 'unshared', 'pending', 'draft')
         AND c.public_blocked = 0
         AND (?3 IS NULL OR c.names LIKE ?3 OR CAST(c.id AS TEXT) = ?4)
       ORDER BY c.registered_at DESC
       LIMIT 30`;
  const plan = (await env.DB.prepare('EXPLAIN QUERY PLAN ' + sql).bind(OWNER, 'arkolink', null, '').all<{ detail: string }>()).results
    .map((r) => r.detail)
    .join('\n');
  const res = await env.DB.prepare(sql).bind(OWNER, 'arkolink', null, '').all();
  expect(plan).toMatch(/SEARCH c USING INDEX idx_cards_author \(author_num_id=\?\)/);
  expect(plan).not.toMatch(/SCAN c\b/);
  expect(res.results).toHaveLength(1);
  expect(res.meta.rows_read).toBeLessThanOrEqual(10);
});

it('allows only the card owner to view own DLC detail, batch, and versions for an unregistered private card', async () => {
  await env.DB.prepare("INSERT INTO card_numbers(provider,source_role_id) VALUES('arkolink',?)").bind(UNREG_ROLE).run();
  const num = (await env.DB.prepare('SELECT num FROM card_numbers WHERE source_role_id=?').bind(UNREG_ROLE).first<{ num: number }>())!.num;

  const dlcId = crypto.randomUUID();
  up.policyGet = async (_env: unknown, token: string, roleId: string) => {
    if (token !== 'owner' || roleId !== UNREG_ROLE) throw new HttpError(404, 'not_found');
    return { workId: UNREG_ROLE, sourceRoleId: UNREG_ROLE, allowNew: true, revision: 2, items: [] };
  };
  up.state = async (_env: unknown, query: { workshopIds?: string[] }, token?: string | null) => {
    if (query.workshopIds?.includes(dlcId)) {
      return { items: [stateDlc(dlcId, UNREG_ROLE, { viewerJoined: token === 'owner', updateNote: '未登記卡首版' })] };
    }
    return { items: [] };
  };
  up.playerDisplay = async () => ({ displayedIds: [], items: [] });
  hostGateway.read = async () => ({
    roleId: UNREG_ROLE,
    authorNumId: OWNER,
    names: { zh: '草稿私密卡', en: '', ja: '', ko: '' },
    summaries: {},
    tags: [],
    zone: 'zh',
    backgroundUrl: '',
    avatarUrl: '',
    slug: null,
    authorName: '作者',
    authorAvatar: '',
    talkNum: 0,
    followNum: 0,
  } as any);

  const detail = await SELF.fetch(`https://c.test/v1/workshops/${dlcId}`, { headers: bearer('owner') });
  expect(detail.status).toBe(200);
  expect(await detail.json()).toMatchObject({
    id: dlcId,
    kind: 'dlc',
    availability: 'open',
    card: expect.objectContaining({ id: String(num), num, name: '草稿私密卡', roleId: UNREG_ROLE }),
  });

  const batch = await SELF.fetch(`https://c.test/v1/workshops?ids=${dlcId}`, { headers: bearer('owner') });
  expect(batch.status).toBe(200);
  expect(await batch.json()).toMatchObject({
    items: [expect.objectContaining({ id: dlcId, cardId: String(num), kind: 'dlc' })],
  });

  const versions = await SELF.fetch(`https://c.test/v1/workshops/${dlcId}/versions`, { headers: bearer('owner') });
  expect(versions.status).toBe(200);
  expect(await versions.json()).toMatchObject({
    items: [expect.objectContaining({ version: 1, note: '未登記卡首版' })],
    hasMore: false,
  });

  // Non-owner gets 404 / empty.
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}`, { headers: bearer('other') })).status).toBe(404);
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}/versions`, { headers: bearer('other') })).status).toBe(404);
  expect(await (await SELF.fetch(`https://c.test/v1/workshops?ids=${dlcId}`, { headers: bearer('other') })).json()).toEqual({ items: [] });
});

it('blocks works.id and alias hosted_revision_id UUIDs from bypassing public_blocked, status, or adult gates', async () => {
  const { id: cardId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER }), 1);
  const workUuid = crypto.randomUUID();
  const supersededHostedUuid = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES(?,'member-74201','arkolink',?,1)")
    .bind(workUuid, PRIVATE_ROLE)
    .run();

  let policyCalls = 0;
  up.policyGet = async (_env: unknown, token: string) => {
    policyCalls++;
    if (token !== 'owner') throw new HttpError(404, 'not_found');
    return { workId: workUuid, sourceRoleId: PRIVATE_ROLE, allowNew: true, revision: 2, items: [] };
  };
  up.state = async () => ({
    workId: workUuid,
    allowNew: true,
    revision: 2,
    policyRevision: 2,
    items: [stateDlc(crypto.randomUUID(), PRIVATE_ROLE)],
  });

  // 1. public_blocked card queried by works.id stops in ownerOnlyRoleId without calling Provider.
  await env.DB.prepare("UPDATE cards SET status='private', public_blocked=1, rating='G' WHERE id=?").bind(cardId).run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${workUuid}/workshop`, { headers: bearer('owner') })).status).toBe(404);
  expect(policyCalls).toBe(0);

  // 2. public_blocked card queried by a superseded hosted_revision_id alias re-checks canonical sourceRoleId -> 404.
  expect((await SELF.fetch(`https://c.test/v1/cards/${supersededHostedUuid}/workshop`, { headers: bearer('owner') })).status).toBe(404);

  // 3. Disallowed status ('rejected') queried by alias UUID -> 404.
  await env.DB.prepare("UPDATE cards SET status='rejected', public_blocked=0, rating='G' WHERE id=?").bind(cardId).run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${supersededHostedUuid}/workshop`, { headers: bearer('owner') })).status).toBe(404);

  // 4. R-rated private card queried by alias UUID enforces adult gate (403 when adult off, 404 in CN).
  await env.DB.prepare("UPDATE cards SET status='private', public_blocked=0, rating='R' WHERE id=?").bind(cardId).run();
  await env.DB.prepare("UPDATE members SET show_nsfw=0, country_region='TW' WHERE id='member-74201'").run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${supersededHostedUuid}/workshop`, { headers: bearer('owner') })).status).toBe(403);
  await env.DB.prepare("UPDATE members SET show_nsfw=1, country_region='CN' WHERE id='member-74201'").run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${supersededHostedUuid}/workshop`, { headers: bearer('owner') })).status).toBe(404);
});

it('prefers live Provider state over D1 tombstones or stale ratings on owner-only cards in detail/versions', async () => {
  const { id: cardId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER, name: '私密卡' }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', rating='G' WHERE id=?").bind(cardId).run();

  // Case A: D1 holds a 'draft' tombstone left by unpublish, while Provider now has republished v2.
  const republishedId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO workshops(id,card_id,provider,work_id,source_role_id,author_num_id,version_no,publication_revision,moderation_state,rating,created_at,updated_at)
     VALUES(?,?,'arkolink',?,?,?,1,2,'draft','G',1,1)`,
  )
    .bind(republishedId, cardId, PRIVATE_ROLE, PRIVATE_ROLE, OWNER)
    .run();

  // Case B: D1 holds stale 'approved' v1 (rating 'G'), while Provider now has v2 with rating 'R'.
  const upgradedRatingId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO workshops(id,card_id,provider,work_id,source_role_id,author_num_id,version_no,approved_release_id,publication_revision,moderation_state,rating,created_at,updated_at)
     VALUES(?,?,'arkolink',?,?,?,1,'rel-1',1,'approved','G',1,1)`,
  )
    .bind(upgradedRatingId, cardId, PRIVATE_ROLE, PRIVATE_ROLE, OWNER)
    .run();

  up.policyGet = async (_env: unknown, token: string) => {
    if (token !== 'owner') throw new HttpError(404, 'not_found');
    return { workId: PRIVATE_ROLE, sourceRoleId: PRIVATE_ROLE, allowNew: true, revision: 2, items: [] };
  };
  up.state = async (_env: unknown, query: { workshopIds?: string[] }) => {
    const id = query.workshopIds?.[0];
    if (id === republishedId) {
      return { items: [stateDlc(republishedId, PRIVATE_ROLE, { version: 2, name: '重新發布 v2', updateNote: 'v2 更新' })] };
    }
    if (id === upgradedRatingId) {
      return { items: [stateDlc(upgradedRatingId, PRIVATE_ROLE, { version: 2, rating: 'R', name: '升級分級 v2' })] };
    }
    return { items: [] };
  };

  const detailRepub = await SELF.fetch(`https://c.test/v1/workshops/${republishedId}`, { headers: bearer('owner') });
  expect(detailRepub.status).toBe(200);
  expect(await detailRepub.json()).toMatchObject({ id: republishedId, version: 2, name: '重新發布 v2', availability: 'open' });

  const versionsRepub = await SELF.fetch(`https://c.test/v1/workshops/${republishedId}/versions`, { headers: bearer('owner') });
  expect(versionsRepub.status).toBe(200);
  expect(await versionsRepub.json()).toMatchObject({ items: [expect.objectContaining({ version: 2, note: 'v2 更新' })] });

  // Stale D1 'G' must NOT bypass live Provider 'R' when owner has adult off or is in CN.
  await env.DB.prepare("UPDATE members SET show_nsfw=0, country_region='TW' WHERE id='member-74201'").run();
  expect((await SELF.fetch(`https://c.test/v1/workshops/${upgradedRatingId}`, { headers: bearer('owner') })).status).toBe(403);
  await env.DB.prepare("UPDATE members SET show_nsfw=1, country_region='CN' WHERE id='member-74201'").run();
  expect((await SELF.fetch(`https://c.test/v1/workshops/${upgradedRatingId}`, { headers: bearer('owner') })).status).toBe(404);
});

it('rejects unpublished draft in detail with 404 before adult gate or host preview', async () => {
  const { id: cardId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', rating='R' WHERE id=?").bind(cardId).run();
  await env.DB.prepare("UPDATE members SET show_nsfw=0, country_region='TW' WHERE id='member-74201'").run();

  const draftId = crypto.randomUUID();
  let hostReads = 0;
  hostGateway.read = async () => {
    hostReads++;
    throw new Error('should not read preview for draft');
  };
  up.playerDisplay = async () => ({ displayedIds: [], items: [] });
  up.state = async () => ({
    items: [stateDlc(draftId, PRIVATE_ROLE, { moderationState: 'draft', version: 0, rating: 'R' })],
  });

  const res = await SELF.fetch(`https://c.test/v1/workshops/${draftId}`, { headers: bearer('owner') });
  expect(res.status).toBe(404);
  expect(hostReads).toBe(0);
});

it('uses independent index seeks with bounded D1 reads in resolveCardForWork on a padded catalog', async () => {
  const { id: seedId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', approved_hosted_role_id='hosted-seek-target', rating='G' WHERE id=?").bind(seedId).run();

  const columns = (await env.DB.prepare('PRAGMA table_info(cards)').all<{
    name: string; pk: number; notnull: number; dflt_value: unknown;
  }>()).results
    .filter((c) => !c.pk && c.notnull && c.dflt_value === null && c.name !== 'provider' && c.name !== 'source_role_id')
    .map((c) => c.name);
  await env.DB.prepare(
    `WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<500)
     INSERT INTO cards(provider, source_role_id, ${columns.join(',')})
     SELECT 'arkolink', 'pad-resolve-'||seq.n, ${columns.map((c) => 'cards.' + c).join(',')}
     FROM seq, cards WHERE cards.id=?`,
  ).bind(seedId).run();

  const sql = `SELECT c.id
         FROM (
           SELECT id FROM cards WHERE provider = ?1 AND source_role_id = ?2
           UNION
           SELECT id FROM cards WHERE approved_hosted_role_id = ?2
         ) matches
         CROSS JOIN cards c ON c.id = matches.id
         WHERE c.provider = ?1
         LIMIT 1`;
  for (const target of [PRIVATE_ROLE, 'hosted-seek-target']) {
    const plan = (await env.DB.prepare('EXPLAIN QUERY PLAN ' + sql).bind('arkolink', target).all<{ detail: string }>()).results
      .map((r) => r.detail)
      .join('\n');
    const res = await env.DB.prepare(sql).bind('arkolink', target).all<{ id: number }>();
    expect(plan).toMatch(/USING .*INDEX .*\(provider=\? AND source_role_id=\?\)/);
    expect(plan).toMatch(/idx_cards_approved_hosted_role/);
    expect(plan).not.toMatch(/idx_cards_provider_zone/);
    expect(plan).not.toMatch(/SCAN cards/);
    expect(res.results).toEqual([{ id: Number(seedId) }]);
    expect(res.meta.rows_read).toBeLessThanOrEqual(8);
  }
});

it('blocks provider_public_blocked cards across list, batch, detail, versions, and card picker', async () => {
  const { id: cardId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER }), 1);
  await env.DB.prepare("UPDATE cards SET status='approved', provider_public_blocked=1, rating='G' WHERE id=?").bind(cardId).run();
  await env.DB.prepare("INSERT INTO workshop_policies(provider,work_id,card_id,allow_new,revision,consent_version,updated_at) VALUES('arkolink',?,?,1,2,2,?)")
    .bind(PRIVATE_ROLE, cardId, Date.now())
    .run();
  const dlcId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO workshops(id,card_id,provider,work_id,source_role_id,author_num_id,version_no,approved_release_id,publication_revision,moderation_state,owner_state,rating,created_at,updated_at)
     VALUES(?,?,'arkolink',?,?,?,1,'rel-1',1,'approved','visible','G',1,1)`,
  )
    .bind(dlcId, cardId, PRIVATE_ROLE, PRIVATE_ROLE, OWNER)
    .run();

  expect((await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`)).status).toBe(404);
  expect((await SELF.fetch(`https://c.test/v1/cards/${cardId}/workshop`, { headers: bearer('owner') })).status).toBe(404);
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}`)).status).toBe(404);
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}/versions`)).status).toBe(404);
  expect(await (await SELF.fetch(`https://c.test/v1/workshops?ids=${dlcId}`)).json()).toEqual({ items: [] });
  expect(await (await SELF.fetch('https://c.test/v1/me/workshop-cards', { headers: bearer('owner') })).json()).toEqual({ items: [] });
});

it('enforces saved R rating draft on unregistered private cards across list, detail, and batch', async () => {
  await env.DB.prepare("INSERT INTO card_numbers(provider,source_role_id) VALUES('arkolink',?)").bind(UNREG_ROLE).run();
  const num = (await env.DB.prepare('SELECT num FROM card_numbers WHERE source_role_id=?').bind(UNREG_ROLE).first<{ num: number }>())!.num;
  // Save an R-rated rating_draft (sex.explicit -> R).
  await env.DB.prepare(
    "INSERT INTO rating_drafts(member_id,provider,role_id,answers,updated_at) VALUES('member-74201','arkolink',?,?,?)",
  )
    .bind(UNREG_ROLE, JSON.stringify({ version: 1, topics: { sex: 'sex.explicit' }, other: 'other.none', rating: 'R' }), Date.now())
    .run();

  const dlcId = crypto.randomUUID();
  up.policyGet = async (_env: unknown, token: string) => {
    if (token !== 'owner') throw new HttpError(404, 'not_found');
    return { workId: UNREG_ROLE, sourceRoleId: UNREG_ROLE, allowNew: true, revision: 2, items: [] };
  };
  up.state = async () => ({
    workId: UNREG_ROLE,
    allowNew: true,
    revision: 2,
    policyRevision: 2,
    items: [stateDlc(dlcId, UNREG_ROLE, { rating: 'G' })],
  });
  up.playerDisplay = async () => ({ displayedIds: [], items: [] });

  // Owner with adult off gets 403 on list & detail, empty on batch.
  await env.DB.prepare("UPDATE members SET show_nsfw=0, country_region='TW' WHERE id='member-74201'").run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${num}/workshop`, { headers: bearer('owner') })).status).toBe(403);
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}`, { headers: bearer('owner') })).status).toBe(403);
  expect(await (await SELF.fetch(`https://c.test/v1/workshops?ids=${dlcId}`, { headers: bearer('owner') })).json()).toEqual({ items: [] });

  // Owner in CN gets 404 on list & detail, empty on batch.
  await env.DB.prepare("UPDATE members SET show_nsfw=1, country_region='CN' WHERE id='member-74201'").run();
  expect((await SELF.fetch(`https://c.test/v1/cards/${num}/workshop`, { headers: bearer('owner') })).status).toBe(404);
  expect((await SELF.fetch(`https://c.test/v1/workshops/${dlcId}`, { headers: bearer('owner') })).status).toBe(404);
  expect(await (await SELF.fetch(`https://c.test/v1/workshops?ids=${dlcId}`, { headers: bearer('owner') })).json()).toEqual({ items: [] });
});

it('prepends live current version ahead of D1 workshop_versions when v2 was published after card became private', async () => {
  const { id: cardId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', rating='G' WHERE id=?").bind(cardId).run();
  const dlcId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO workshops(id,card_id,provider,work_id,source_role_id,author_num_id,version_no,approved_release_id,publication_revision,moderation_state,rating,created_at,updated_at)
     VALUES(?,?,'arkolink',?,?,?,1,'rel-1',1,'approved','G',1,1)`,
  )
    .bind(dlcId, cardId, PRIVATE_ROLE, PRIVATE_ROLE, OWNER)
    .run();
  await env.DB.prepare(
    "INSERT INTO workshop_versions(workshop_id,version_no,release_id,submission_id,update_note,rating,published_at,created_at) VALUES(?,1,'rel-1',NULL,'舊公開版','G',1000,1000)",
  )
    .bind(dlcId)
    .run();

  up.policyGet = async () => ({ workId: PRIVATE_ROLE, sourceRoleId: PRIVATE_ROLE, allowNew: true, revision: 2, items: [] });
  up.state = async () => ({ items: [stateDlc(dlcId, PRIVATE_ROLE, { version: 2, updateNote: '私密新版 v2' })] });

  const res = await SELF.fetch(`https://c.test/v1/workshops/${dlcId}/versions`, { headers: bearer('owner') });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    items: [
      expect.objectContaining({ version: 2, note: '私密新版 v2' }),
      expect.objectContaining({ version: 1, note: '舊公開版' }),
    ],
    hasMore: false,
  });
});

it('filters R-rated private cards in SQL before LIMIT 30 in /v1/me/workshop-cards', async () => {
  const { id: olderGId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER, name: '舊的一般私卡' }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', rating='G', registered_at=100 WHERE id=?").bind(olderGId).run();
  for (let i = 0; i < 30; i++) {
    const { id } = await upsertCard(env.DB, role({ roleId: `r-private-${i}`, authorNumId: OWNER, name: `新成人私卡-${i}` }), 1);
    await env.DB.prepare("UPDATE cards SET status='private', rating='R', registered_at=? WHERE id=?").bind(200 + i, id).run();
  }
  await env.DB.prepare("UPDATE members SET show_nsfw=0, country_region='TW' WHERE id='member-74201'").run();

  const res = await SELF.fetch('https://c.test/v1/me/workshop-cards', { headers: bearer('owner') });
  expect(res.status).toBe(200);
  const items = ((await res.json()) as any).items as any[];
  expect(items.map((i) => i.cardId)).toContain(String(olderGId));
});

it('returns 404 for creator-deleted DLC on a private card while keeping revoked as removed', async () => {
  const { id: cardId } = await upsertCard(env.DB, role({ roleId: PRIVATE_ROLE, authorNumId: OWNER, name: '私密主卡' }), 1);
  await env.DB.prepare("UPDATE cards SET status='private', rating='G' WHERE id=?").bind(cardId).run();

  const deletedDlcId = crypto.randomUUID();
  const revokedDlcId = crypto.randomUUID();
  up.policyGet = async (_env: unknown, token: string, roleId: string) => {
    if (token !== 'owner' || roleId !== PRIVATE_ROLE) throw new HttpError(404, 'not_found');
    return { workId: PRIVATE_ROLE, sourceRoleId: PRIVATE_ROLE, allowNew: true, revision: 2, items: [] };
  };
  up.state = async (_env: unknown, query: { workshopIds?: string[]; sourceRoleId?: string }) => {
    if (query.workshopIds?.includes(deletedDlcId)) {
      return { items: [stateDlc(deletedDlcId, PRIVATE_ROLE, { moderationState: 'deleted', version: 1 })] };
    }
    if (query.workshopIds?.includes(revokedDlcId)) {
      return { items: [stateDlc(revokedDlcId, PRIVATE_ROLE, { moderationState: 'revoked', version: 1 })] };
    }
    return { workId: PRIVATE_ROLE, allowNew: true, revision: 2, policyRevision: 2, items: [] };
  };
  up.playerDisplay = async () => ({ displayedIds: [], items: [] });

  // Creator-deleted DLC on private card must 404 (not render staff-revoked removed UI).
  expect((await SELF.fetch(`https://c.test/v1/workshops/${deletedDlcId}`, { headers: bearer('owner') })).status).toBe(404);
  expect((await SELF.fetch(`https://c.test/v1/workshops/${deletedDlcId}/versions`, { headers: bearer('owner') })).status).toBe(404);
  expect(await (await SELF.fetch(`https://c.test/v1/workshops?ids=${deletedDlcId}`, { headers: bearer('owner') })).json()).toEqual({ items: [] });

  // Staff-revoked DLC on private card still returns 200 availability:"removed" on detail and 404 on versions.
  const revokedDetail = await SELF.fetch(`https://c.test/v1/workshops/${revokedDlcId}`, { headers: bearer('owner') });
  expect(revokedDetail.status).toBe(200);
  expect(await revokedDetail.json()).toMatchObject({ id: revokedDlcId, availability: 'removed' });
  expect((await SELF.fetch(`https://c.test/v1/workshops/${revokedDlcId}/versions`, { headers: bearer('owner') })).status).toBe(404);
});
