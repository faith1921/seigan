// Signs RS256 tokens shaped like Firebase ID tokens and serves the matching JWKS. Test keys only.
import { base64urlEncode } from '../../src/deploy/push/webpush.mjs';

export async function createFirebaseFake(projectId = 'test-project') {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const enc = value => base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));
  let jwksFetches = 0;
  // uid -> custom claims carried by that account's ID tokens; an account that is not listed carries none (= Free).
  const roles = new Map();
  const setRole = (uid, claims) => { if (claims) roles.set(uid, claims); else roles.delete(uid); };
  async function token(uid, { now = Date.now(), exp, aud = projectId, iss = `https://securetoken.google.com/${projectId}`, kid = 'k1', alg = 'RS256', key = pair.privateKey, sub = uid, claims } = {}) {
    const seconds = Math.floor(now / 1000);
    const unsigned = enc({ alg, kid, typ: 'JWT' }) + '.' + enc({ iss, aud, sub, iat: seconds - 5, auth_time: seconds - 5, exp: exp ?? seconds + 3600, ...(claims ?? roles.get(uid) ?? {}) });
    const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
    return unsigned + '.' + base64urlEncode(signature);
  }
  const fetchJwks = async () => { jwksFetches++; return new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'cache-control': 'public, max-age=21600' } }); };
  return { token, roles, setRole, fetchJwks, get jwksFetches() { return jwksFetches; }, otherKey: async () => (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign'])).privateKey };
}
