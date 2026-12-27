import { clearExpiredSaves } from './lib/save-replay';
import "./lib/community-return";
import { currentProvider, providerFromAlias, setProvider } from "./lib/provider";
import { useProviderUpstream } from "./lib/config";
import { createPinia } from "pinia";
import { createApp } from "vue";
import { watch } from "vue";
import MaintenanceNotice from "./components/MaintenanceNotice.vue";
import { createMaintenanceMonitor, maintenanceLocale } from "./lib/maintenance";
import { applyLocale, detectLocale } from "./lib/i18n";
import { isPlayOnlyHost } from "./lib/site";
import { useAppearance } from "./lib/appearance";
import { i18n } from "./lib/i18n";
import { loadLanding } from "./lib/landing-module";

import { installChunkReload } from "./lib/chunk-reload";
// 要在任何 await 之前 import：beforeinstallprompt 發得很早，監聽器在模組頂層
import { managedAuth } from "./lib/managed-auth";
import { startEarlyPlayCard } from "./lib/play-early";
import { registerServiceWorker, startInstallPrompt } from "./lib/pwa";
import { startTracking } from "./lib/track";
import { flushEarlyLandingTap } from "./lib/landing-early";
import { startGa4, decorateGa4Checkout } from "./lib/ga4";
import { resolveUpstream } from "./lib/config";
import "./styles/base.css";
import "./styles/play-mod-window.css";
import "./styles/workshop.css";


// 先問清楚該打哪個上游再掛頁面：第一個上游請求（登入態、卡片）不能打到被擋的網域
// 部署後舊分頁的懶載入區塊會 404：整頁重載一次到目標頁，別讓按鈕沒反應
// The community login is stable. Play URLs choose a service inside PlayPage.
// Existing authoring routes still carry their asset's issuer for the editor.
const authoring = /\/cards\/[^/]+\/edit\/?$/.test(location.pathname);
const selectedProvider = authoring ? new URLSearchParams(location.search).get('provider') : null;
useProviderUpstream();

registerServiceWorker();
async function startSite() {
  if (started) return;
  started = true;
  if (document.querySelector('meta[name="hearthroom-maintenance-shell"][content="sandbox"]')) { location.reload(); return; }
  // 根網址的訪客版：伺服器已畫好介紹頁首屏（src/landing-ssr.ts）。介紹頁區塊先載好再掛載，掛載那一刻直接換成同樣的首屏，
  // 不會有一格只剩頁首、首屏消失的畫面（RootPage 直接拿已載入的元件，lib/landing-module.ts）
  const landingFirst = document.documentElement.dataset.landing === 'root' && !document.documentElement.hasAttribute('data-ssr-off');
  const [{ default: App }, { router }] = await Promise.all([import('./App.vue'), import('./router'), landingFirst ? loadLanding() : null]);
  installChunkReload(router);
  await Promise.all([
    resolveUpstream(),
    managedAuth().then(() => setProvider(providerFromAlias(selectedProvider) ?? currentProvider())).catch(() => {}),
  ]);
  void startGa4();
  // 在第一次換頁之前補送：記在「進到榜單」那筆頁面瀏覽之前，漏斗的順序才對
  flushEarlyLandingTap();
  document.addEventListener("click", decorateGa4Checkout, true);
  document.addEventListener("auxclick", decorateGa4Checkout, true);
  const app = createApp(App, { maintenance: maintenance.state, maintenanceAtEntry }).use(createPinia()).use(i18n).use(router);
  // 介紹頁訪客版等第一次導航走完再掛載：不然掛載那一刻路由區是空的，伺服器畫好的首屏會先消失一下（其他頁照舊先掛殼）
  if (landingFirst) await router.isReady().catch(() => {});
  app.mount("#app");
  startTracking();
  startInstallPrompt();

}
let started = false;
const maintenance = createMaintenanceMonitor(fetch, !!document.querySelector('meta[name="hearthroom-maintenance-shell"]'));
let maintenanceAtEntry = maintenance.state.value.enabled;
const noticeRoot = document.createElement('div');
noticeRoot.id = 'maintenance-root';
document.body.append(noticeRoot);
useAppearance().init();
const initialLocale = maintenanceLocale(location.pathname, location.search, isPlayOnlyHost(), detectLocale());
// 登入設定與對話頁的讀卡跟維護狀態同時問，不等語言包與維護狀態回來；維護中或問不到，startSite 會照舊再問
void managedAuth().catch(() => {});
startEarlyPlayCard(initialLocale);
void applyLocale(initialLocale).then(async () => {
  createApp(MaintenanceNotice, { monitor: maintenance }).use(i18n).mount(noticeRoot);
  await maintenance.check();
  maintenanceAtEntry ||= maintenance.state.value.enabled;
  // A failed status request does not block an otherwise healthy site. Once the
  // switch is observed on, failed checks keep the notice closed to interaction.
  if (!maintenance.state.value.enabled) void startSite();
  watch(() => maintenance.state.value.enabled, enabled => { if (!enabled) void startSite(); });
  maintenance.start();
});
// 不靠任何一張卡或開關：打開網站哪一頁都清掉過期的
try { clearExpiredSaves(localStorage); } catch { /* 瀏覽器不給用儲存 */ }
window.addEventListener('pagehide', () => maintenance.stop());
window.addEventListener('pageshow', () => maintenance.start());
