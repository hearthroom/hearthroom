import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import MaintenanceNotice from '../src/components/MaintenanceNotice.vue';
import { i18n } from '../src/lib/i18n';
import { createMaintenanceMonitor } from '../src/lib/maintenance';

let app: App, root: HTMLElement, enabledNow = false;
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
  root = document.body.appendChild(document.createElement('div'));
});
afterEach(() => { app.unmount(); root.remove(); });

const mount = (enabled: boolean) => {
  const monitor = createMaintenanceMonitor(async () => Response.json({ enabled: enabledNow, endsAt: null, messages: {} }), enabled);
  app = createApp(MaintenanceNotice, { monitor }).use(i18n);
  app.mount(root);
  return monitor;
};
const set = async (monitor: ReturnType<typeof mount>, enabled: boolean) => {
  enabledNow = enabled;
  await monitor.check();
  await vi.waitFor(() => expect(root.querySelector('dialog')!.open).toBe(enabled));
};

// 關著的 dialog 畫面上看不到，但讀網頁內容的工具會照念成「維護中」
it('leaves no maintenance text in the page unless maintenance is on', async () => {
  const monitor = mount(false);
  await nextTick();
  expect(root.textContent!.trim()).toBe('');
  expect(root.querySelector('img')).toBeNull();
  await set(monitor, true);
  expect(root.querySelector('#maintenance-title')?.textContent).toBe(i18n.global.t('maintenance.title'));
  expect(root.querySelector('button')).not.toBeNull();
  await set(monitor, false);
  expect(root.textContent!.trim()).toBe('');
});

it('opens with its content when the page starts under maintenance', async () => {
  mount(true);
  await nextTick();
  expect(root.querySelector('dialog')!.open).toBe(true);
  expect(root.querySelector('#maintenance-body')?.textContent).toBe(i18n.global.t('maintenance.body'));
});
