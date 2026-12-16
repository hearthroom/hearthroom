export const source = '192.0.2.5';
export const secret = 'a'.repeat(64);
export const visitor = '203.0.113.9';
export const origin = 'https://qimengchat1.com';
export const bindings = { CN_EDGE_SOURCE_IP: source, CN_EDGE_SECRET: secret };

export async function signed(peer = source, key = secret, address = visitor, country = 'JP',
  host = 'qimengchat1.com', time = Math.floor(Date.now() / 1000)) {
  const enc = new TextEncoder();
  const hmac = await crypto.subtle.importKey('raw', enc.encode(key || 'missing'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = await crypto.subtle.sign('HMAC', hmac, enc.encode([host,address,country,time].join('\n')));
  return { 'CF-Connecting-IP': peer, 'X-Edge-Signature': key ? btoa(String.fromCharCode(...new Uint8Array(bytes))) : '',
    'X-Edge-Time': String(time), 'X-Edge-Country': country, 'X-Edge-Client-IP': address, 'X-Forwarded-For': '192.0.2.99' };
}
