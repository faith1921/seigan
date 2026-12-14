// Standards-based Web Push for Cloudflare Workers / Pages Functions (WebCrypto only, no dependencies):
//   RFC 8291 message encryption (aes128gcm, RFC 8188) + RFC 8292 VAPID.
// The VAPID private key must only ever be supplied from a server-side secret.
const encoder = new TextEncoder();

export function base64urlEncode(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function base64urlDecode(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) throw new TypeError('invalid base64url');
  const padded = text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - text.length % 4) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
};

async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

const MAX_PLAINTEXT = 3993; // 4096 record size - 86 header bytes - 17 (delimiter + tag)

/** RFC 8291 §3.4 / RFC 8188: one record, aes128gcm. `ephemeral` and `salt` are injectable for the RFC test vector only. */
export async function encryptPayload({ p256dh, auth }, plaintext, { ephemeral, salt } = {}) {
  const uaPublic = base64urlDecode(p256dh);
  const authSecret = base64urlDecode(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16) throw new TypeError('invalid subscription keys');
  if (plaintext.length > MAX_PLAINTEXT) throw new RangeError('payload too large');
  const pair = ephemeral || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, pair.privateKey, 256));
  const recordSalt = salt || crypto.getRandomValues(new Uint8Array(16));
  const prk = await hkdf(authSecret, shared, concat(encoder.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(recordSalt, prk, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(recordSalt, prk, encoder.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const record = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(plaintext, Uint8Array.of(2)));
  const header = new Uint8Array(21);
  header.set(recordSalt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = 65;
  return concat(header, asPublic, new Uint8Array(record));
}

async function vapidSigningKey({ publicKey, privateKey }) {
  const pub = base64urlDecode(publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new TypeError('invalid VAPID public key');
  return crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', x: base64urlEncode(pub.slice(1, 33)), y: base64urlEncode(pub.slice(33)), d: privateKey, ext: true,
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

export async function vapidAuthorization(endpoint, vapid, nowMs = Date.now()) {
  const url = new URL(endpoint);
  const part = value => base64urlEncode(encoder.encode(JSON.stringify(value)));
  const unsigned = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({
    aud: url.origin, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: vapid.subject,
  });
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await vapidSigningKey(vapid), encoder.encode(unsigned)));
  return `vapid t=${unsigned}.${base64urlEncode(signature)}, k=${vapid.publicKey}`;
}

/** Push services this app may talk to. Subscription endpoints are user supplied, so they are an SSRF surface. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^updates-autopush\.(?:stage\.)?mozaws\.net$/,
  /^[a-z0-9.-]+\.push\.apple\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];
export function isAllowedPushEndpoint(endpoint) {
  let url;
  try { url = new URL(endpoint); } catch { return false; }
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && endpoint.length <= 1024
    && PUSH_HOSTS.some(pattern => pattern.test(url.hostname));
}

/** Result classes: ok | gone (subscription is dead, delete it) | retry (transient) | fatal (do not retry, configuration/payload fault). */
export function classifyPushStatus(status) {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 404 || status === 410) return 'gone';
  if (status === 408 || status === 429 || status >= 500) return 'retry';
  return 'fatal';
}

export async function sendWebPush({ subscription, payload, vapid, ttl = 3600, urgency = 'normal', topic, fetchImpl = fetch, now = Date.now() }) {
  if (!isAllowedPushEndpoint(subscription.endpoint)) return { status: 0, class: 'gone', error: 'endpoint-not-allowed' };
  let status = 0;
  try {
    const body = await encryptPayload(subscription, encoder.encode(typeof payload === 'string' ? payload : JSON.stringify(payload)));
    const headers = {
      Authorization: await vapidAuthorization(subscription.endpoint, vapid, now),
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      TTL: String(Math.max(0, Math.floor(ttl))), Urgency: urgency,
    };
    if (topic) headers.Topic = topic;
    const response = await fetchImpl(subscription.endpoint, { method: 'POST', headers, body, redirect: 'manual', credentials: 'omit' });
    status = response.status;
    try { await response.body?.cancel?.(); } catch { /* body is irrelevant */ }
    return { status, class: classifyPushStatus(status), retryAfter: Number(response.headers?.get?.('retry-after')) || 0 };
  } catch (error) {
    // Never include the endpoint (a bearer-like capability) in the error text.
    return { status, class: error instanceof RangeError || error instanceof TypeError ? 'fatal' : 'retry', error: error?.name || 'send-failed' };
  }
}
