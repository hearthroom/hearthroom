/**
 * Official serving domains. Keep routing, sandboxes and card apps in one family.
 * The first one is the primary: search-engine canonical, default card-app host, and the one zone
 * that converts card thumbnails for every domain (owner 2026-09-26: primary moves to sukisuki.ai;
 * the others keep serving, no cross-domain redirect, so nobody is signed out).
 */
import androidRouteManifest from '../android/routes.json';

export const LEGACY_TWA_ROUTE_HOST = 'hearthroom.club';
export const SITE_HOSTS = ['sukisuki.ai', LEGACY_TWA_ROUTE_HOST, 'sukisuki.chat', 'sukisuki.pro', 'qimengchat.com', 'qimengchat1.com'] as const;
export const PRIMARY_HOST = SITE_HOSTS[0];
// Installed Android versions reject manifests that contain a host they do not know.
export const ANDROID_ROUTE_HOSTS = androidRouteManifest.routes.map(route => route.host);
export const isAndroidRouteHost = (host: string): boolean => ANDROID_ROUTE_HOSTS.includes(host);
// Order determines the route numbers. Serving domains and older Android routes are independent.
export const WEB_ROUTE_HOSTS = ['sukisuki.ai', 'qimengchat1.com', 'sukisuki.chat', 'sukisuki.pro', 'qimengchat.com'] as const satisfies readonly (typeof SITE_HOSTS[number])[];
// Installed TWAs still pick this exact host for a manual handoff. Existing route families can sign out together.
export const HANDOFF_ROUTE_ORIGINS = [...WEB_ROUTE_HOSTS, LEGACY_TWA_ROUTE_HOST].map(host => `https://${host}`);
/** 登入帶得過去的網址：各線路，加上每個站台自己的 device.。 */
export const DEVICE_ORIGINS = SITE_HOSTS.map(root => `https://device.${root}`);
export const isHandoffRouteOrigin = (origin: unknown): origin is string =>
  typeof origin === 'string' && (HANDOFF_ROUTE_ORIGINS.includes(origin) || DEVICE_ORIGINS.includes(origin));

export function siteRootOf(hostname: string): string | undefined {
  return SITE_HOSTS.find(root => [root, `www.${root}`, `play.${root}`].includes(hostname.toLowerCase()));
}
/**
 * device.<站台>：會用到裝置權限的卡在這裡玩（src/device-host.ts）。它自成一類，不算主站也不算卡片 App，
 * 要讓它走哪一段就在那一段明寫；也不在 Android 認得的網域裡（舊版 App 遇到不認得的網域會丟掉整份清單）。
 */
export function deviceRootOf(hostname: string): string | undefined {
  return SITE_HOSTS.find(root => hostname.toLowerCase() === `device.${root}`);
}
export const isDeviceHost = (hostname: string): boolean => !!deviceRootOf(hostname);
/** 同一個站台的另一半：主站對 device.，反過來也是。登入一起帶過去，登出也一起。 */
export function pairedOrigin(origin: string): string | undefined {
  const root = SITE_HOSTS.find(host => origin === `https://${host}` || origin === `https://device.${host}`);
  return root && (origin === `https://${root}` ? `https://device.${root}` : `https://${root}`);
}
/** 主站、卡片 App 與 device. 屬於哪個站台。 */
export const servingRootOf = (hostname: string): string | undefined => siteRootOf(hostname) ?? deviceRootOf(hostname);
export const isCardAppHost = (hostname: string): boolean =>
  SITE_HOSTS.some(root => hostname.toLowerCase() === `play.${root}`);
export const SANDBOX_HOST_RE = new RegExp(
  `^c([a-z0-9-]+)\\.(${SITE_HOSTS.map(host => host.replaceAll('.', '\\.')).join('|')})$`, 'i',
);
export const SANDBOX_PARENT_ORIGINS = SITE_HOSTS.flatMap(root =>
  [root, `www.${root}`, `play.${root}`, `device.${root}`].map(host => `https://${host}`),
);
