/**
 * Official serving domains. Keep routing, sandboxes and card apps in one family.
 * The first one is the primary: search-engine canonical, default card-app host, and the one zone
 * that converts card thumbnails for every domain (owner 2026-09-26: primary moves to sukisuki.ai;
 * the others keep serving, no cross-domain redirect, so nobody is signed out).
 */
import androidRouteManifest from '../android/routes.json';

export const SITE_HOSTS = ['sukisuki.ai', 'hearthroom.club', 'sukisuki.chat', 'sukisuki.pro', 'qimengchat.com', 'qimengchat1.com'] as const;
export const PRIMARY_HOST = SITE_HOSTS[0];
// Installed Android versions reject manifests that contain a host they do not know.
export const ANDROID_ROUTE_HOSTS = androidRouteManifest.routes.map(route => route.host);
export const isAndroidRouteHost = (host: string): boolean => ANDROID_ROUTE_HOSTS.includes(host);
// Order determines the route numbers. Serving domains and older Android routes are independent.
export const WEB_ROUTE_HOSTS = ['sukisuki.ai', 'qimengchat1.com', 'sukisuki.chat', 'sukisuki.pro', 'qimengchat.com'] as const satisfies readonly (typeof SITE_HOSTS[number])[];
export function siteRootOf(hostname: string): string | undefined {
  return SITE_HOSTS.find(root => [root, `www.${root}`, `play.${root}`].includes(hostname.toLowerCase()));
}
export const isCardAppHost = (hostname: string): boolean =>
  SITE_HOSTS.some(root => hostname.toLowerCase() === `play.${root}`);
export const SANDBOX_HOST_RE = new RegExp(
  `^c([a-z0-9-]+)\\.(${SITE_HOSTS.map(host => host.replaceAll('.', '\\.')).join('|')})$`, 'i',
);
export const SANDBOX_PARENT_ORIGINS = SITE_HOSTS.flatMap(root =>
  [root, `www.${root}`, `play.${root}`].map(host => `https://${host}`),
);
