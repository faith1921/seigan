// Verifies Firebase Auth ID tokens (RS256) on the server with WebCrypto. Only Google's PUBLIC signing keys are fetched:
// no Firebase Admin credential, no Firestore access. Identity is the only thing the push system takes from Firebase.
import { base64urlDecode } from './webpush.mjs';

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const decoder = new TextDecoder();
const cache = { keys: new Map(), expires: 0 };

const parts = token => {
  const pieces = String(token || '').split('.');
  if (pieces.length !== 3 || pieces.some(piece => !/^[A-Za-z0-9_-]+$/.test(piece))) throw new Error('malformed-token');
  return pieces;
};
const decodeJson = text => JSON.parse(decoder.decode(base64urlDecode(text)));

async function loadKeys(fetchImpl, now, force) {
  if (!force && cache.expires > now && cache.keys.size) return cache.keys;
  const response = await fetchImpl(JWKS_URL, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('jwks-unavailable');
  const body = await response.json();
  const maxAge = /max-age=(\d+)/.exec(response.headers.get('cache-control') || '')?.[1];
  cache.keys = new Map((body.keys || []).filter(key => key.kty === 'RSA' && key.kid).map(key => [key.kid, key]));
  cache.expires = now + Math.min(Number(maxAge) || 3600, 6 * 3600) * 1000;
  return cache.keys;
}

export function resetAuthCacheForTests() { cache.keys = new Map(); cache.expires = 0; }

/** Returns the verified claims, or throws. `now` is milliseconds. */
export async function verifyFirebaseIdToken(token, { projectId, fetchImpl = fetch, now = Date.now() }) {
  const [head, body, signature] = parts(token);
  const header = decodeJson(head);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error('bad-algorithm');
  let jwk = (await loadKeys(fetchImpl, now, false)).get(header.kid);
  if (!jwk) jwk = (await loadKeys(fetchImpl, now, true)).get(header.kid);
  if (!jwk) throw new Error('unknown-key');
  const key = await crypto.subtle.importKey('jwk', { ...jwk, ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, base64urlDecode(signature), new TextEncoder().encode(head + '.' + body));
  if (!valid) throw new Error('bad-signature');
  const claims = decodeJson(body);
  const seconds = Math.floor(now / 1000);
  if (claims.iss !== `https://securetoken.google.com/${projectId}` || claims.aud !== projectId) throw new Error('wrong-project');
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128) throw new Error('bad-subject');
  if (!Number.isFinite(claims.exp) || claims.exp <= seconds) throw new Error('expired');
  if (!Number.isFinite(claims.iat) || claims.iat > seconds + 60) throw new Error('issued-in-future');
  if (Number.isFinite(claims.auth_time) && claims.auth_time > seconds + 60) throw new Error('auth-in-future');
  return claims;
}
