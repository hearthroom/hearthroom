import { servingRootOf, SANDBOX_HOST_RE } from '../shared/site-hosts';

export interface EdgeBindings {
  CN_EDGE_SOURCE_IP?: string;
  CN_EDGE_SECRET?: string;
}

export function clientIp(request: Request): string | null {
  return request.headers.get('CF-Connecting-IP');
}

function validAddress(value: string): boolean {
  if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value)) {
    return value.split('.').every(part => Number(part) <= 255);
  }
  if (!/^[a-fA-F0-9:]{2,39}$/.test(value)) return false;
  try { return new URL('https://[' + value + ']/').hostname.startsWith('['); }
  catch { return false; }
}

// Run once at ingress, before maintenance, ASSETS or the API proxy. Never trust a caller's XFF chain.
export async function edgeRequest(input: Request, env: EdgeBindings) {
  const peer = !!env.CN_EDGE_SOURCE_IP && clientIp(input) === env.CN_EDGE_SOURCE_IP;
  const fields = ['X-Edge-Signature', 'X-Edge-Time', 'X-Edge-Country', 'X-Edge-Client-IP', 'X-Edge-Key'];
  if (!fields.some(name => input.headers.has(name))) return { request: input, peer, verified: false };
  const [signature, time, country, address] = fields.map(name => input.headers.get(name));
  const host = new URL(input.url).hostname;
  const site = servingRootOf(host) ?? (host !== 'cli.qimengchat1.com' && SANDBOX_HOST_RE.exec(host)?.[2]);
  const secret = env.CN_EDGE_SECRET;
  let verified = false;
  if (peer && site === 'qimengchat1.com' && secret && /^[a-f0-9]{64}$/.test(secret)
      && address && validAddress(address) && country && /^[A-Z]{2}$/.test(country)
      && time && /^\d{10}$/.test(time) && Math.abs(Date.now() / 1000 - Number(time)) <= 90
      && signature && /^[a-zA-Z0-9+/]{43}=$/.test(signature)) {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    verified = await crypto.subtle.verify('HMAC', key, Uint8Array.from(atob(signature), c => c.charCodeAt(0)),
      encoder.encode([host, address, country, time].join('\n')));
  }
  // Preserve the original CF fields for direct requests, failed verification. A signed XX must stay unknown.
  const useCountry = verified && country;
  const request = new Request(input, useCountry ? { cf: { ...input.cf, country } } : {});
  for (const name of fields) request.headers.delete(name);
  if (verified && address) request.headers.set('CF-Connecting-IP', address);
  if (useCountry) request.headers.set('CF-IPCountry', country);
  return { request, peer, verified };
}
