import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import ActionToast from '../src/components/ActionToast.vue';
import { dismissStageNotice, pushStageNotice, stageNotices } from '../src/lib/stage-host';

let app: App | undefined, el: HTMLDivElement | undefined;
afterEach(() => { app?.unmount(); el?.remove(); stageNotices.list = []; vi.useRealTimers(); });

it('stays until the stage closes it or the player dismisses it', async () => {
  vi.useFakeTimers();
  const close = pushStageNotice({ text: 'Not updated', action: { label: 'Reload', run: async () => {} } });
  const dismissed = vi.fn();
  pushStageNotice({ text: 'Second', onDismiss: dismissed });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(stageNotices.list.map((n) => [n.text, n.actionLabel])).toEqual([['Not updated', 'Reload'], ['Second', undefined]]);
  close();
  expect(dismissed).not.toHaveBeenCalled();
  dismissStageNotice(stageNotices.list[0]!.id);
  expect(dismissed).toHaveBeenCalledOnce();
  expect(stageNotices.list).toEqual([]);
});

it('disables the action while it runs and keeps the notice when it did not help', async () => {
  let finish = () => {};
  const onAction = vi.fn(() => new Promise<void>((done) => { finish = done; }));
  pushStageNotice({ text: 'Not updated', action: { label: 'Reload', run: onAction } });
  const notice = stageNotices.list[0]!;
  const running = notice.run();
  void notice.run();
  expect(notice.busy).toBe(true);
  finish();
  await running;
  expect(onAction).toHaveBeenCalledTimes(1);
  expect(notice.busy).toBe(false);
  expect(stageNotices.list).toHaveLength(1);
});

it('a toast that stays never expires by itself', async () => {
  vi.useFakeTimers();
  const dismiss = vi.fn();
  el = document.createElement('div'); document.body.append(el);
  app = createApp({ render: () => h(ActionToast, { message: 'Not updated', actionLabel: 'Refresh', closeLabel: 'Close', stay: true, onDismiss: dismiss }) });
  app.mount(el); await nextTick();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(dismiss).not.toHaveBeenCalled();
  const button = el.querySelector<HTMLButtonElement>('[data-toast-close]')!;
  expect(button.getAttribute('aria-label')).toBe('Close');
  button.click();
  expect(dismiss).toHaveBeenCalledOnce();
});

it('a toast with a close button still leaves after six seconds, counted only while the page is visible', async () => {
  vi.useFakeTimers();
  const dismiss = vi.fn();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  el = document.createElement('div'); document.body.append(el);
  app = createApp({ render: () => h(ActionToast, { message: 'Added', closeLabel: 'Close', onDismiss: dismiss }) });
  app.mount(el); await nextTick();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(dismiss).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(5_900);
  expect(dismiss).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(dismiss).toHaveBeenCalledOnce();
  hidden.mockRestore();
});
