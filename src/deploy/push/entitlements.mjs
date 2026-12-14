// Who may use Web Push: Firebase Authentication custom claims, set only by the Owner tool (tools/firebase-claims.mjs).
//   Free  { seiganPro: false, seiganAdmin: false }   Pro { seiganPro: true, seiganAdmin: false }   Admin { seiganPro: true, seiganAdmin: true }
// A claim counts ONLY when it is the boolean `true`. A missing claim, a string "true", 1, null ... grants nothing, and Admin requires Pro.
//
// Revocation (what "revoked" means for delivery, and how long it takes):
//   1. Every API call carries a signed ID token; its claims are read on the server. A call made with a token that no longer says Pro
//      revokes the stored record at once (and a Free account can use none of the API).
//   2. The dispatcher only delivers to accounts whose stored record says Pro AND was verified within the TTL. Nothing is verified remotely
//      per notification: it is one indexed read of a few records per run.
//   3. Revocation does not depend on the user opening the site again IF the server sweep is configured
//      (FIREBASE_SERVICE_ACCOUNT_JSON): at most once per sweep interval one batched Identity Toolkit lookup re-reads the claims of every
//      subscribed account and rewrites the records (a deleted or disabled account is revoked too).
//   Maximum delay until a revoked account stops receiving notifications:
//      with the sweep   <= sweep interval + one Cron interval (defaults: 60 + 5 minutes); if the sweep itself fails, <= the TTL (3 h);
//      without it       Preview only: <= the TTL since the account last used the site (default 72 h).
//   An ID token issued before the revocation stays cryptographically valid for up to 1 hour, so for up to 1 hour after a revocation a copy
//   of the old token can still call the API; it cannot make the dispatcher deliver to a record the sweep has already revoked.
import { base64urlEncode, base64urlDecode } from './webpush.mjs';

export const CLAIM_PRO = 'seiganPro';
export const CLAIM_ADMIN = 'seiganAdmin';
export const TOUCH_INTERVAL_MS = 10 * 60_000;
export const DEFAULT_SWEEP_INTERVAL_MS = 60 * 60_000;
export const SWEEP_TTL_MS = 3 * 3600_000;
export const NO_SWEEP_TTL_MS = 72 * 3600_000;

export function entitlementFromClaims(claims) {
  const pro = claims?.[CLAIM_PRO] === true;
  return { pro, admin: pro && claims?.[CLAIM_ADMIN] === true };
}

/** `customAttributes` is the JSON string Firebase stores; anything malformed is "no claims". */
export function entitlementFromCustomAttributes(text, { disabled = false } = {}) {
  if (disabled) return { pro: false, admin: false };
  try { return entitlementFromClaims(JSON.parse(text || '{}')); } catch { return { pro: false, admin: false }; }
}

/** Keeps the stored record current without a write per request: written when it changed or is older than TOUCH_INTERVAL_MS. */
export async function recordEntitlement(store, uid, entitlement, now, issuedAt = now) {
  const stored = await store.getEntitlement(uid);
  const unchanged = stored && stored.pro === entitlement.pro && stored.admin === entitlement.admin;
  if (entitlement.pro) {
    // A token issued before an authoritative sweep/revocation must not restore a
    // Pro record just because its signed custom claim remains valid until exp.
    if (stored && !stored.pro && Number.isFinite(stored.verifiedAt) && issuedAt <= stored.verifiedAt) return stored;
    if (!unchanged || now - stored.verifiedAt >= TOUCH_INTERVAL_MS) {
      await store.setEntitlement(uid, entitlement, now);
      return { ...entitlement, verifiedAt: now };
    }
    return stored;
  } else if (stored && (stored.pro || stored.admin)) {
    await store.setEntitlement(uid, { pro: false, admin: false }, now);   // revoked: stop deliveries immediately
    return { pro: false, admin: false, verifiedAt: now };
  }
  return stored || { pro: false, admin: false, verifiedAt: now };
}

export function serviceAccountFrom(env, projectId) {
  if (!env?.FIREBASE_SERVICE_ACCOUNT_JSON) return null;
  try {
    const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (typeof sa.client_email !== 'string' || typeof sa.private_key !== 'string' || sa.project_id !== projectId) return null;
    return { clientEmail: sa.client_email, privateKey: sa.private_key, tokenUri: 'https://oauth2.googleapis.com/token' };
  } catch { return null; }
}

async function accessToken(sa, fetchImpl, now) {
  const part = value => base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));
  const seconds = Math.floor(now / 1000);
  const unsigned = part({ alg: 'RS256', typ: 'JWT' }) + '.' + part({ iss: sa.clientEmail, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: sa.tokenUri, iat: seconds, exp: seconds + 3000 });
  const pem = sa.privateKey.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const key = await crypto.subtle.importKey('pkcs8', base64urlDecode(pem.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const response = await fetchImpl(sa.tokenUri, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${base64urlEncode(signature)}` }).toString() });
  if (!response.ok) throw new Error('sweep-token-' + response.status);
  const body = await response.json();
  if (typeof body.access_token !== 'string') throw new Error('sweep-token-missing');
  return body.access_token;
}

/**
 * Re-reads the claims of every subscribed account (one token request + one lookup per 100 accounts) and rewrites their records.
 * Runs at most once per `intervalMs` (an atomic counter in D1 decides which dispatcher runs it). Throws on a Firebase failure -
 * the records then simply age toward the TTL, which stops deliveries (fail closed).
 */
export async function runSweep({ store, env, projectId, fetchImpl, now, intervalMs = DEFAULT_SWEEP_INTERVAL_MS }) {
  const sa = serviceAccountFrom(env, projectId);
  if (!sa) return { skipped: 'not-configured' };
  if (await store.hit('entitlement-sweep', intervalMs, now) > 1) return { skipped: 'not-due' };
  const uids = await store.entitlementUids();
  if (!uids.length) return { checked: 0 };
  const token = await accessToken(sa, fetchImpl, now);
  const records = [];
  for (let i = 0; i < uids.length; i += 100) {
    const part = uids.slice(i, i + 100);
    const response = await fetchImpl(`https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:lookup`, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ localId: part }),
    });
    if (!response.ok) throw new Error('sweep-lookup-' + response.status);
    const found = new Map(((await response.json()).users || []).map(user => [user.localId, user]));
    for (const uid of part) {
      const user = found.get(uid);
      records.push([uid, user ? entitlementFromCustomAttributes(user.customAttributes, { disabled: user.disabled === true }) : { pro: false, admin: false }]);
    }
  }
  await store.setEntitlements(records, now);
  return { checked: records.length, revoked: records.filter(([, entitlement]) => !entitlement.pro).length };
}
