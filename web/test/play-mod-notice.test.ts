import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api';

const api = vi.hoisted(() => ({ fetchConversationMods: vi.fn(), applyConversationMod: vi.fn() }));
vi.mock('@/lib/workshop', () => api);
import { dismissPlayModNotice, managePlayModNotice, playModNotice, showPlayModNotice } from '../src/lib/play-mod-notice';
import { hasSeenDefaultNotice, openPlayModWindow, playModWindow, setPlayModScope } from '../src/lib/play-mod-window';

const token = async () => 'tok';
const view = (id: string, version = 'v1') => ({ version, workshopClosed: false, items: [], autoAttached: { id, count: 1, name: '狀態欄', residentChars: 0 } });
let chat = 0;
let id = '';
beforeEach(() => {
  id = `chat-${++chat}`;
  playModWindow.open = false;
  setPlayModScope(id);
  api.fetchConversationMods.mockReset().mockImplementation(async () => view('n1'));
  api.applyConversationMod.mockReset().mockResolvedValue({});
});

it('shows a short note without opening the window, and counts as seen only once it is closed', async () => {
  await showPlayModNotice(id, 'n1', token);
  expect(playModNotice.value).toMatchObject({ id: 'n1', count: 1, name: '狀態欄' });
  expect(playModWindow.open).toBe(false);
  expect(api.applyConversationMod).not.toHaveBeenCalled();
  expect(hasSeenDefaultNotice(id, 'n1')).toBe(false);
  await dismissPlayModNotice();
  expect(playModNotice.value).toBeUndefined();
  expect(api.applyConversationMod).toHaveBeenCalledWith(id, 'v1', { action: 'ack_default_attach', noticeId: 'n1' }, 'tok');
  await showPlayModNotice(id, 'n1', token);
  expect(playModNotice.value).toBeUndefined();
});

it('hands over to the window without marking it as seen', async () => {
  await showPlayModNotice(id, 'n1', token);
  managePlayModNotice();
  expect(playModNotice.value).toBeUndefined();
  expect(playModWindow).toMatchObject({ open: true, conversationId: id });
  expect(api.applyConversationMod).not.toHaveBeenCalled();
  expect(hasSeenDefaultNotice(id, 'n1')).toBe(false);
});

it('goes away when the player opens the window or changes conversation', async () => {
  await showPlayModNotice(id, 'n1', token);
  openPlayModWindow(id);
  expect(playModNotice.value).toBeUndefined();
  playModWindow.open = false;
  let answer = (_: unknown) => {};
  api.fetchConversationMods.mockImplementation(() => new Promise((done) => { answer = done; }));
  const late = showPlayModNotice(id, 'n1', token);
  await Promise.resolve();
  setPlayModScope(`${id}-other`);
  answer(view('n1'));
  await late;
  expect(playModNotice.value).toBeUndefined();
  expect(hasSeenDefaultNotice(id, 'n1')).toBe(false);
});

it('retries once on the latest version when the settings moved meanwhile', async () => {
  await showPlayModNotice(id, 'n1', token);
  api.applyConversationMod.mockRejectedValueOnce(new ApiError(409, 'stale', 'selection_stale'));
  api.fetchConversationMods.mockImplementation(async () => view('n1', 'v2'));
  await dismissPlayModNotice();
  expect(api.applyConversationMod.mock.calls.map((call) => call[1])).toEqual(['v1', 'v2']);
});

it('shows again on the next visit when closing it could not be recorded', async () => {
  await showPlayModNotice(id, 'n1', token);
  api.applyConversationMod.mockRejectedValueOnce(new Error('offline'));
  await dismissPlayModNotice();
  expect(hasSeenDefaultNotice(id, 'n1')).toBe(false);
  await showPlayModNotice(id, 'n1', token);
  expect(playModNotice.value).toMatchObject({ id: 'n1' });
});

it('says nothing when there is nothing new or it cannot be read', async () => {
  api.fetchConversationMods.mockImplementation(async () => ({ ...view('n1'), autoAttached: undefined }));
  await showPlayModNotice(id, 'n1', token);
  expect(playModNotice.value).toBeUndefined();
  api.fetchConversationMods.mockRejectedValue(new Error('offline'));
  await showPlayModNotice(id, 'n1', token);
  expect(playModNotice.value).toBeUndefined();
});
