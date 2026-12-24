import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { ownedHistory } from '../src/owned-history';
import { bearer, makeMember, resetDb, restoreUpstream, whoAmI } from './helpers';

beforeEach(resetDb);
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

it('passes held credits and message progress of a rebuild through to the recent-chat list', async () => {
  whoAmI(21);
  const member = await makeMember(21);
  await env.DB.prepare(`INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at)
    VALUES (?,'arkolink','hold-role','hold-conversation',1,1)`).bind(member).run();
  vi.spyOn(ownedHistory, 'read').mockResolvedValue({
    conversationId: 'hold-conversation', roleId: 'hold-role', canGenerate: false,
    memoryRebuildStatus: 'running', memoryCompletedSegments: 3, memoryTotalSegments: 10,
    memoryActualCredits: 300, memoryEstimatedCredits: 580, memoryHeldCredits: 860,
    memoryCompletedMessages: 0, memoryTotalMessages: 1200, memoryStage: 'reading', memoryDelayed: true, memoryStalled: true, memoryWaitReason: 'capacity', memoryQueueAhead: 0,
  });
  const context = createExecutionContext();
  const response = await worker.fetch(new Request('https://c.test/v1/me/conversations?pageNum=1', { headers: bearer() }), env, context);
  await waitOnExecutionContext(context);
  expect(response.status).toBe(200);
  const body = await response.json() as { conversations: Record<string, unknown>[] };
  expect(body.conversations).toMatchObject([{ conversationId: 'hold-conversation', memoryRebuildStatus: 'running', memoryHeldCredits: 860,
    memoryCompletedMessages: 0, memoryTotalMessages: 1200, memoryStage: 'reading', memoryDelayed: true, memoryStalled: true, memoryWaitReason: 'capacity', memoryQueueAhead: 0 }]);
});
