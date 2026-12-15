import {createExecutionContext, createScheduledController, env, waitOnExecutionContext} from 'cloudflare:test';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import worker from '../src/index';
import {opsMetrics} from '../src/ops-metrics';
import {workPolicyGateway} from '../src/work-policy';
import {makeMember, resetDb} from './helpers';

const events = vi.fn();
beforeEach(async () => {
  await resetDb();
  events.mockClear();
  vi.spyOn(workPolicyGateway, 'operation').mockResolvedValue(null);
  vi.spyOn(workPolicyGateway, 'change').mockImplementation(async (_env, _provider, source, c) => ({
    workId:c.workId, operationId:c.operationId, sourceRoleId:source, epoch:c.expectedEpoch + 1,
    restriction:c.restriction!, access:'private', state:'complete', replayed:false,
  }));
});
afterEach(() => vi.restoreAllMocks());

async function seed(n:number) {
  const member = await makeMember(12001);
  for (let i = 0; i < n; i++) {
    const work = 'synthetic-' + i;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES(?,?,'arkolink',?,1)").bind(work,member,work),
      env.DB.prepare(`INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,moderation_revision,reconcile_at)
        VALUES(?,'arkolink',?,'private',1,'suspended',1,?)`).bind(work,work,i),
    ]);
  }
}

async function tick(cron='8 * * * *', DB=env.DB) {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({cron,scheduledTime:Date.now()}),
    {...env, DB, HOSTING_SERVICE_KEY:'fixture', METRICS_FLUSH_MS:'10000', EVENTS:{writeDataPoint:events}},ctx);
  await waitOnExecutionContext(ctx);
}
const done = () => env.DB.prepare(`SELECT count(*) AS n FROM managed_work_access
  WHERE sync_state='complete' AND sync_operation_id IS NULL AND restriction='none' AND epoch=2
    AND confirmed_moderation_revision=1`).first<number>('n');
const signals = () => events.mock.calls.map(([p]) => p).filter(p => p.blobs[0]==='work_reconcile');

it('isolates recovery from hourly maintenance and resumes after ten real projections', async () => {
  await seed(12);
  await tick('17 * * * *');
  expect(await done()).toBe(0);
  expect(events.mock.calls.some(([p]) => p.blobs[0]==='sync')).toBe(true);
  events.mockClear();
  await tick();
  expect(await done()).toBe(10);
  expect(events.mock.calls.some(([p]) => p.blobs[0]==='sync')).toBe(false);
  expect(signals().map(p => p.blobs[11])).toEqual(['started','ok']);
  expect(signals()[1].doubles.slice(1,4)).toEqual([10,2,0]);
  await tick();
  expect(await done()).toBe(12);
  expect(workPolicyGateway.change).toHaveBeenCalledTimes(12);
  expect(await opsMetrics(env.DB)).toContain('hearthroom_visibility_pending_operations 0');
});

it('retains a failed first fence, advances later rows, and retries with the same key', async () => {
  await seed(4);
  vi.mocked(workPolicyGateway.change).mockRejectedValueOnce(new Error('private-diagnostic'));
  await tick();
  expect(await done()).toBe(3);
  const metrics = await opsMetrics(env.DB);
  expect(metrics).toContain('hearthroom_work_reconcile_rows_total{operation="reconcile",outcome="success"} 3');
  expect(metrics).toContain('hearthroom_work_reconcile_rows_total{operation="reconcile",outcome="failed"} 1');
  expect(metrics).toContain('hearthroom_visibility_pending_operations 1');
  expect(signals()[1].doubles.slice(1,4)).toEqual([4,1,1]);
  await tick();
  expect(await done()).toBe(4);
  const changes = vi.mocked(workPolicyGateway.change).mock.calls;
  expect(changes[4][3]).toEqual(changes[0][3]);
  expect(JSON.stringify(events.mock.calls)).not.toMatch(/synthetic-|private-diagnostic/);
});

it('stops admitting work at the time budget, leaving unattempted rows due', async () => {
  await seed(3);
  const now = Date.now();
  vi.mocked(workPolicyGateway.operation).mockImplementationOnce(async () => {
    vi.spyOn(Date,'now').mockReturnValue(now+12*60_000);
    return null;
  });
  await tick();
  expect(await done()).toBe(1);
  expect(await env.DB.prepare('SELECT count(*) AS n FROM managed_work_access WHERE reconcile_at IN (1,2)').first('n')).toBe(2);
  expect(signals()[1].blobs[11]).toBe('timeout');
  expect(signals()[1].doubles.slice(1,4)).toEqual([1,2,0]);
  expect(await opsMetrics(env.DB)).toContain('hearthroom_work_reconcile_runs_total{operation="run",outcome="timeout"} 1');
});

function faultDb(beforePrepare:(sql:string)=>void) {
  return new Proxy(env.DB,{get(target,key) {
    if(key==='prepare')return (sql:string)=>{
      beforePrepare(sql);
      return target.prepare(sql);
    };
    const value=Reflect.get(target,key);
    return typeof value==='function'?value.bind(target):value;
  }});
}

it('classifies a failed selection without exposing the D1 message', async () => {
  const warn = vi.spyOn(console,'warn').mockImplementation(() => {});
  const db=faultDb(sql=>{
    if(sql.includes('AS prepare_only'))throw new Error('D1_ERROR: D1 DB is overloaded (7429) private-diagnostic');
  });
  await tick('8 * * * *',db);
  expect(signals().map(p => [p.blobs[11],p.blobs[13]])).toEqual([['started',''],['error','d1_overloaded']]);
  expect(signals()[1].doubles[2]).toBe(-1);
  expect(JSON.stringify([warn.mock.calls,events.mock.calls])).not.toContain('private-diagnostic');
});

it('distinguishes failure after the first timestamp from a one-row selection', async () => {
  await seed(4);
  let attempts=0;
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const db=faultDb(sql=>{
    const firstStamp=sql.includes('SET reconcile_at=') && ++attempts===1;
    if(attempts && !firstStamp && !sql.includes('ops_metrics'))throw new Error('D1_ERROR: D1 DB is overloaded (7429) private-diagnostic');
  });
  await tick('8 * * * *',db);
  expect(attempts).toBe(4);
  expect(await env.DB.prepare('SELECT count(*) AS n FROM managed_work_access WHERE reconcile_at>3').first('n')).toBe(1);
  expect(signals()[1].doubles.slice(1,4)).toEqual([4,-1,4]);
  expect(warn).toHaveBeenCalledWith('Work access recovery unavailable','refresh','d1_overloaded');
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private-diagnostic');
  await tick();
  expect(await done()).toBe(4);
});

it('classifies concurrent maintenance failures without logging exception text', async () => {
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const db=faultDb(sql=>{
    if(sql.includes('UPDATE community_awards SET expiry_notified'))throw new Error('Too many API requests by single worker invocation private-diagnostic');
  });
  await tick('17 * * * *',db);
  expect(warn).toHaveBeenCalledWith('Community maintenance unavailable','subrequest_limit');
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private-diagnostic');
  expect(signals()).toEqual([]);
});

it('holds recovery and reports failure when the maintenance switch cannot be read', async () => {
  await seed(2);
  const db = new Proxy(env.DB,{get(target,key) {
    if(key==='withSession')return ()=>{throw new Error('D1_ERROR: D1 DB is overloaded (7429) private-diagnostic');};
    const value=Reflect.get(target,key);
    return typeof value==='function'?value.bind(target):value;
  }});
  await tick('8 * * * *',db);
  expect(workPolicyGateway.change).not.toHaveBeenCalled();
  expect(await done()).toBe(0);
  expect(signals().map(p=>p.blobs[11])).toEqual(['started','error']);
  expect(events.mock.calls.some(([p])=>p.blobs[0]==='work_reconcile_failure' && p.blobs[13]==='maintenance' && p.blobs[11]==='d1_overloaded')).toBe(true);
  expect(JSON.stringify(events.mock.calls)).not.toContain('private-diagnostic');
});

it.each(['refresh_read','refresh_row'])('reports swallowed %s failures separately from queued work', async phase => {
  await seed(1);
  await env.DB.prepare("UPDATE managed_work_access SET moderation_revision=0, restriction='none'").run();
  await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,names,summaries,registered_at,last_synced_at,status,provider) VALUES(100001,'synthetic-0',12001,'{}','{}',1,1,'unshared','arkolink')").run();
  const read=vi.spyOn(globalThis,'fetch').mockImplementation(async (_url,init)=>{
    if(phase==='refresh_read')return new Response(null,{status:403});
    const {items}=JSON.parse(String(init?.body));
    return Response.json({items:[{...items[0],managed:true,epoch:1,access:'private',restriction:'none',targetReadable:false,listed:false,shareRoleId:'',approvedRoleId:''}]});
  });
  const db=faultDb(sql=>{
    if(sql.includes('UPDATE managed_work_access SET access='))throw new Error('D1_ERROR: D1 DB is overloaded (7429) private-diagnostic');
  });
  await tick('8 * * * *',db);
  expect(read).toHaveBeenCalledTimes(1);
  expect(signals()[1].doubles.slice(1,4)).toEqual([1,0,1]);
  const reason=phase==='refresh_read'?'unavailable':'d1_overloaded';
  expect(events.mock.calls.some(([p])=>p.blobs[0]==='work_reconcile_failure' && p.blobs[13]===phase && p.blobs[11]===reason)).toBe(true);
  expect(JSON.stringify(events.mock.calls)).not.toContain('private-diagnostic');
});

it('leaves queued work untouched while maintenance is enabled', async () => {
  await seed(2);
  await env.DB.prepare("INSERT OR REPLACE INTO community_settings(key,value,updated_at) VALUES('site_maintenance',?,1)").bind(JSON.stringify({enabled:true})).run();
  await tick();
  expect(workPolicyGateway.change).not.toHaveBeenCalled();
  expect(await env.DB.prepare('SELECT max(reconcile_at) FROM managed_work_access').first('max(reconcile_at)')).toBe(1);
});

it('ignores an unknown cron during trigger propagation instead of launching hourly jobs', async () => {
  await seed(2);
  await tick('19 * * * *');
  expect(events.mock.calls.some(([p])=>p.blobs[0]==='sync')).toBe(false);
  expect(signals()).toEqual([]);
  expect(workPolicyGateway.change).not.toHaveBeenCalled();
  expect(await done()).toBe(0);
});

it('leaves moderation-owned work out of both recovery and remaining counts while other rows retry', async () => {
  await seed(4);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO moderation_operations
      (operation_id, provider, source_role_id, work_id, card_id, action, state, intent_hash, created_at, updated_at)
      VALUES ('moderation-job','arkolink','synthetic-0','synthetic-0',1,'make_private','applying','fixture',1,1)`),
    env.DB.prepare(`UPDATE managed_work_access SET sync_state='changing', sync_operation_id='moderation-job'
      WHERE work_id='synthetic-0'`),
  ]);
  vi.mocked(workPolicyGateway.change).mockRejectedValueOnce(new Error('synthetic network failure'));
  await tick();
  expect(signals()[1].doubles.slice(1,4)).toEqual([3,1,1]);
  expect(await done()).toBe(2);
  await tick();
  expect(signals()[3].doubles.slice(1,4)).toEqual([1,0,0]);
  expect(await done()).toBe(3);
  expect(vi.mocked(workPolicyGateway.change).mock.calls.map(call=>call[3].workId))
    .toEqual(['synthetic-1','synthetic-2','synthetic-3','synthetic-1']);
  expect(await env.DB.prepare(`SELECT sync_operation_id,reconcile_at,restriction FROM managed_work_access
    WHERE work_id='synthetic-0'`).first()).toEqual({sync_operation_id:'moderation-job',reconcile_at:0,restriction:'suspended'});
});
