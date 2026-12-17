import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { getCard, upsertCard } from '../src/cards';
import { hostGateway } from '../src/hosting';
import { workshopUpstream } from '../src/workshop-gateway';
import { identitiesFor, makeMember, resetDb, restoreUpstream, role } from './helpers';

beforeEach(resetDb);
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

const clockRevision = async () =>
  Number(await env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision'));

async function request(path: string, token = 'owner', body?: unknown) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request('https://c.test' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { ...env, HOSTING_SERVICE_KEY: 'fixture-issuer', WORK_SHARING_ENABLED: 'true', PUBLIC_AGGREGATE_PROOF_INTERVAL_MINUTES: '0' },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

async function authorFixture(options: { unmanaged?: boolean; access?: 'private' | 'unlisted' | 'public'; status?: 'approved' | 'unshared' } = {}) {
  const source = crypto.randomUUID();
  const work = crypto.randomUUID();
  const approved = crypto.randomUUID();
  const member = await makeMember(11);
  identitiesFor({ arkolink: { owner: 11 } });
  const current = {
    sourceRoleId: source,
    workId: options.unmanaged ? '00000000-0000-0000-0000-000000000000' : work,
    managed: !options.unmanaged,
    access: options.access ?? 'private',
    epoch: options.unmanaged ? 0 : 2,
    restriction: 'none' as 'none' | 'delisted' | 'suspended',
    state: 'complete',
    replayed: false,
    revisionState: options.unmanaged ? 'unknown' : 'same',
    restorable: !options.unmanaged && options.status === 'approved',
    restoreReason: options.unmanaged ? 'not_approved' : 'same',
    approvalRevision: 'approved-opaque-revision',
    policyRevision: 'policy-opaque-revision',
    providerRestriction: 'none',
    approvedRoleId: options.status === 'approved' ? approved : '',
  };
  vi.spyOn(hostGateway, 'read').mockImplementation(async (_e, _t, id) => role({ roleId: id, authorNumId: 11, name: 'Fixture draft' }));
  vi.spyOn(workshopUpstream, 'state').mockResolvedValue({ workId: work, allowNew: false, revision: 1, items: [] });

  let cardId: string | null = null;
  if (!options.unmanaged) {
    const status = options.status ?? 'unshared';
    await upsertCard(env.DB, role({ roleId: source, authorNumId: 11 }), Date.now(), { status });
    const card = (await getCard(env.DB, source))!;
    cardId = card.id;
    if (status === 'approved') {
      await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=?,approved_version_id=? WHERE id=?')
        .bind(approved, crypto.randomUUID(), card.id).run();
    }
    await env.DB.prepare('INSERT INTO works VALUES(?,?,?,?,?)').bind(work, member, 'arkolink', source, Date.now()).run();
    await env.DB.prepare(
      "INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id) VALUES(?,'arkolink',?,?,2,'none',?)",
    ).bind(work, source, current.access, status === 'approved' ? approved : null).run();
  }

  const receipts = new Map<string, Record<string, unknown>>();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === '/open/v1/hosting/work-access/batch') {
      const { items } = JSON.parse(String(init?.body)) as { items: { sourceRoleId: string; workId: string; targetRoleId: string }[] };
      return Response.json({
        items: items.map(item => ({
          ...current,
          ...item,
          shareRoleId: current.access === 'public' ? current.approvedRoleId : current.access === 'unlisted' ? source : '',
          targetReadable: current.access !== 'private' && current.restriction !== 'suspended',
          listed: current.access === 'public' && current.restriction === 'none',
        })),
      });
    }
    if (path.startsWith(`/open/v1/hosting/work-access/${source}/operations/`)) {
      const receipt = receipts.get(path.split('/').at(-1)!);
      return receipt ? Response.json(receipt) : Response.json({ error: 'not_found' }, { status: 404 });
    }
    if (path !== `/open/v1/hosting/work-access/${source}`) throw new Error('Unexpected fetch in moderation-clock test: ' + path);
    if ((init?.method ?? 'GET') === 'POST') {
      const command = JSON.parse(String(init!.body)) as { operationId: string; workId: string; action: string; access?: 'private' | 'unlisted' | 'public'; versionRoleId?: string };
      current.epoch++;
      current.policyRevision = 'policy-opaque-revision-' + current.epoch;
      if (command.action === 'bind') {
        current.managed = true;
        current.workId = command.workId;
        current.access = command.access!;
        current.approvedRoleId = command.versionRoleId ?? '';
      } else {
        current.access = command.action === 'private' ? 'private' : command.action === 'unlisted' ? 'unlisted' : 'public';
      }
      const receipt = {
        sourceRoleId: source,
        workId: current.workId,
        operationId: command.operationId,
        access: current.access,
        epoch: current.epoch,
        restriction: current.restriction,
        state: 'complete',
        replayed: false,
      };
      receipts.set(command.operationId, receipt);
      return Response.json(receipt);
    }
    return Response.json(current);
  });

  return { source, work, member, cardId, approved, current };
}

describe('moderation_clock trigger narrowing', () => {
  it('does not advance moderation_clock when binding a never-approved draft to private or unlisted, or on subsequent draft saves', async () => {
    const { source, current } = await authorFixture({ unmanaged: true });
    const beforeBind = await clockRevision();

    const getRes = await request(`/v1/me/cards/${source}/visibility`);
    expect(getRes.status).toBe(200);
    const { workVisibility } = await getRes.json<{ workVisibility: { policyRevision: string; approvalRevision: string } }>();

    const bindRes = await request(`/v1/me/cards/${source}/visibility`, 'owner', {
      operationId: crypto.randomUUID(),
      action: 'set_access',
      targetAccess: 'private',
      expectedPolicyRevision: workVisibility.policyRevision,
      expectedApprovalRevision: workVisibility.approvalRevision,
    });
    expect(bindRes.status).toBe(200);
    expect(await clockRevision()).toBe(beforeBind);

    // Simulate Harbor draft saves advancing epoch (2 -> 18) while remaining private, then reading visibility.
    current.epoch = 18;
    current.policyRevision = 'policy-opaque-revision-18';
    const afterSave = await request(`/v1/me/cards/${source}/visibility`);
    expect(afterSave.status).toBe(200);
    expect(await clockRevision()).toBe(beforeBind);
    const stored = await env.DB.prepare('SELECT epoch, access FROM managed_work_access WHERE source_role_id=?').bind(source).first<{ epoch: number; access: string }>();
    expect(stored).toEqual({ epoch: 18, access: 'private' });

    // Toggling private -> unlisted on a never-approved card also leaves public catalog unchanged.
    const { workVisibility: visAfterSave } = await afterSave.json<{ workVisibility: { policyRevision: string; approvalRevision: string } }>();
    const unlistedRes = await request(`/v1/me/cards/${source}/visibility`, 'owner', {
      operationId: crypto.randomUUID(),
      action: 'set_access',
      targetAccess: 'unlisted',
      expectedPolicyRevision: visAfterSave.policyRevision,
      expectedApprovalRevision: visAfterSave.approvalRevision,
    });
    expect(unlistedRes.status).toBe(200);
    expect(await clockRevision()).toBe(beforeBind);
  });

  it('does not advance moderation_clock on epoch-only draft saves of an already-public card', async () => {
    const { source, current } = await authorFixture({ access: 'public', status: 'approved' });
    const before = await clockRevision();

    // Author saves a draft edit on Harbor; published version & public access are unchanged.
    current.epoch = 12;
    current.policyRevision = 'policy-opaque-revision-12';
    const res = await request(`/v1/me/cards/${source}/visibility`);
    expect(res.status).toBe(200);
    expect(await clockRevision()).toBe(before);

    const stored = await env.DB.prepare('SELECT epoch, access FROM managed_work_access WHERE source_role_id=?').bind(source).first<{ epoch: number; access: string }>();
    expect(stored).toEqual({ epoch: 12, access: 'public' });
  });

  it('does not advance moderation_clock for non-approved card status/rating/game changes, non-approved deletes, or already-ineligible fence transitions', async () => {
    const { source, work, cardId } = await authorFixture({ access: 'private', status: 'unshared' });
    const before = await clockRevision();

    await env.DB.prepare("UPDATE cards SET status='pending', rating='R' WHERE id=?").bind(cardId).run();
    await env.DB.prepare("UPDATE cards SET status='rejected', is_game=1, game_engine='custom' WHERE id=?").bind(cardId).run();
    await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(cardId).run();
    expect(await clockRevision()).toBe(before);

    // Already-ineligible managed_work_access transitions (e.g. changing -> complete while private or suspended).
    await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing', sync_operation_id='op-1' WHERE work_id=?").bind(work).run();
    await env.DB.prepare("UPDATE managed_work_access SET restriction='suspended', sync_state='complete', sync_operation_id=NULL WHERE work_id=?").bind(work).run();
    expect(await clockRevision()).toBe(before);

    // Deleting a non-public managed row and non-approved card row.
    await env.DB.prepare('DELETE FROM managed_work_access WHERE work_id=?').bind(work).run();
    await env.DB.prepare('DELETE FROM cards WHERE id=?').bind(cardId).run();
    expect(await clockRevision()).toBe(before);
    expect(source).toBeTruthy();
  });

  it('still advances moderation_clock on every public-visibility-changing mutation across managed_work_access and cards', async () => {
    const member = await makeMember(21);
    const legacySource = crypto.randomUUID();
    const legacyWork = crypto.randomUUID();
    await upsertCard(env.DB, role({ roleId: legacySource, authorNumId: 21 }), Date.now(), { status: 'approved' });
    const legacyCard = (await getCard(env.DB, legacySource))!;
    await env.DB.prepare('INSERT INTO works VALUES(?,?,?,?,?)').bind(legacyWork, member, 'arkolink', legacySource, Date.now()).run();

    // 1. Legacy unmanaged approved card enrolled into managed_work_access (even as private/changing) must bump.
    let prev = await clockRevision();
    await env.DB.prepare(
      "INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,sync_state,sync_operation_id) VALUES(?,'arkolink',?,'private',0,'none','changing','op-bind')",
    ).bind(legacyWork, legacySource).run();
    expect(await clockRevision()).toBe(prev + 1);

    // 2. Rolling back that managed row on an approved card must bump (card returns to legacy unmanaged).
    prev = await clockRevision();
    await env.DB.prepare('DELETE FROM managed_work_access WHERE work_id=?').bind(legacyWork).run();
    expect(await clockRevision()).toBe(prev + 1);

    // 3. Direct insert of a public managed row must bump.
    prev = await clockRevision();
    await env.DB.prepare(
      "INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id) VALUES(?,'arkolink',?,'public',1,'none','rev-1')",
    ).bind(legacyWork, legacySource).run();
    expect(await clockRevision()).toBe(prev + 1);

    // 4. Eligible public -> changing fence must bump.
    prev = await clockRevision();
    await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing', sync_operation_id='op-2' WHERE work_id=?").bind(legacyWork).run();
    expect(await clockRevision()).toBe(prev + 1);

    // 5. Completing to private from changing (ineligible -> ineligible) does NOT double-bump.
    prev = await clockRevision();
    await env.DB.prepare("UPDATE managed_work_access SET access='private', sync_state='complete', sync_operation_id=NULL WHERE work_id=?").bind(legacyWork).run();
    expect(await clockRevision()).toBe(prev);

    // 6. Private -> public (ineligible -> eligible) must bump.
    prev = await clockRevision();
    await env.DB.prepare("UPDATE managed_work_access SET access='public', epoch=3 WHERE work_id=?").bind(legacyWork).run();
    expect(await clockRevision()).toBe(prev + 1);

    // 7. Eligible public -> approved_role_id updated (new approved version) must bump.
    prev = await clockRevision();
    await env.DB.prepare("UPDATE managed_work_access SET approved_role_id='rev-2', epoch=4 WHERE work_id=?").bind(legacyWork).run();
    expect(await clockRevision()).toBe(prev + 1);

    // 8. Eligible public -> moderation_revision mismatch (start of moderation suspend) must bump once.
    prev = await clockRevision();
    await env.DB.prepare('UPDATE managed_work_access SET moderation_revision=1 WHERE work_id=?').bind(legacyWork).run();
    expect(await clockRevision()).toBe(prev + 1);

    // 9. Subsequent fence & suspended confirmation while already ineligible do NOT double-bump.
    prev = await clockRevision();
    await env.DB.prepare("UPDATE managed_work_access SET sync_state='changing', sync_operation_id='op-mod' WHERE work_id=?").bind(legacyWork).run();
    await env.DB.prepare("UPDATE managed_work_access SET restriction='suspended', sync_state='complete', sync_operation_id=NULL, confirmed_moderation_revision=1 WHERE work_id=?").bind(legacyWork).run();
    expect(await clockRevision()).toBe(prev);

    // 10. Lifting restriction back to eligible public must bump.
    prev = await clockRevision();
    await env.DB.prepare("UPDATE managed_work_access SET restriction='none' WHERE work_id=?").bind(legacyWork).run();
    expect(await clockRevision()).toBe(prev + 1);

    // 11. Public -> unlisted must bump.
    prev = await clockRevision();
    await env.DB.prepare("UPDATE managed_work_access SET access='unlisted' WHERE work_id=?").bind(legacyWork).run();
    expect(await clockRevision()).toBe(prev + 1);

    // Restore public access and matching hosted role so cards.status -> 'approved' satisfies the DB publication guard.
    await env.DB.prepare("UPDATE managed_work_access SET access='public' WHERE work_id=?").bind(legacyWork).run();
    await env.DB.prepare("UPDATE cards SET approved_hosted_role_id='rev-2' WHERE id=?").bind(legacyCard.id).run();

    // 12. Cards table: rating, approved_version_id, is_game, status approved->unshared, unshared->approved, and delete on approved card all bump.
    prev = await clockRevision();
    await env.DB.prepare("UPDATE cards SET rating='R' WHERE id=?").bind(legacyCard.id).run();
    expect(await clockRevision()).toBe(prev + 1);

    prev = await clockRevision();
    await env.DB.prepare("UPDATE cards SET approved_version_id='ver-2' WHERE id=?").bind(legacyCard.id).run();
    expect(await clockRevision()).toBe(prev + 1);

    prev = await clockRevision();
    await env.DB.prepare("UPDATE cards SET is_game=1, game_engine='canvas' WHERE id=?").bind(legacyCard.id).run();
    expect(await clockRevision()).toBe(prev + 1);

    prev = await clockRevision();
    await env.DB.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(legacyCard.id).run();
    expect(await clockRevision()).toBe(prev + 1);

    prev = await clockRevision();
    await env.DB.prepare("UPDATE cards SET status='approved' WHERE id=?").bind(legacyCard.id).run();
    expect(await clockRevision()).toBe(prev + 1);

    prev = await clockRevision();
    await env.DB.prepare('DELETE FROM cards WHERE id=?').bind(legacyCard.id).run();
    expect(await clockRevision()).toBe(prev + 1);
  });
});
