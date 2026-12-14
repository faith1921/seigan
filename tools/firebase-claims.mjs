#!/usr/bin/env node
// Owner tool: grant / revoke Seigan Pro and Admin by setting Firebase Auth custom claims (server-side, Firebase Admin SDK).
//
//   Free   { seiganPro: false, seiganAdmin: false }      Pro   { seiganPro: true, seiganAdmin: false }      Admin { seiganPro: true, seiganAdmin: true }
//
//   node tools/firebase-claims.mjs get           <uid>
//   node tools/firebase-claims.mjs grant-pro     <uid> --confirm <uid>
//   node tools/firebase-claims.mjs revoke-pro    <uid> --confirm <uid>     (also removes Admin: Admin requires Pro)
//   node tools/firebase-claims.mjs grant-admin   <uid> --confirm <uid>     (implies Pro)
//   node tools/firebase-claims.mjs revoke-admin  <uid> --confirm <uid>     (keeps Pro)
//   options: --project <id> (required outside the Auth Emulator)   --revoke-sessions (also invalidate refresh tokens: the user must sign in again)
//
// Other existing custom claims are preserved. Credentials come from Application Default Credentials (GOOGLE_APPLICATION_CREDENTIALS or
// `gcloud auth application-default login`) - this tool never reads, prints or stores a key. For local verification set
// FIREBASE_AUTH_EMULATOR_HOST (e.g. via `firebase emulators:exec --only auth`): nothing then leaves your machine and no credential is needed.
import { pathToFileURL } from 'node:url';

export const CLAIM_PRO = 'seiganPro';
export const CLAIM_ADMIN = 'seiganAdmin';
export const ACTIONS = Object.freeze(['get', 'grant-pro', 'revoke-pro', 'grant-admin', 'revoke-admin']);

/** Pure: the claims object to write for `action`, preserving every unrelated claim. Admin never exists without Pro. */
export function applyRole(existing, action) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? { ...existing } : {};
  const wasPro = base[CLAIM_PRO] === true, wasAdmin = wasPro && base[CLAIM_ADMIN] === true;
  const set = (pro, admin) => ({ ...base, [CLAIM_PRO]: pro, [CLAIM_ADMIN]: pro && admin });
  switch (action) {
    case 'grant-pro': return set(true, wasAdmin);
    case 'revoke-pro': return set(false, false);
    case 'grant-admin': return set(true, true);
    case 'revoke-admin': return set(wasPro, false);
    default: throw new Error('unknown action: ' + action);
  }
}

/** Pure: what the claims mean for Seigan (same rule the server applies: only the boolean `true` counts). */
export function roleOf(claims) {
  const pro = claims?.[CLAIM_PRO] === true;
  const admin = pro && claims?.[CLAIM_ADMIN] === true;
  return admin ? 'admin' : pro ? 'pro' : 'free';
}

const describe = (uid, claims) => ({ uid, role: roleOf(claims), [CLAIM_PRO]: claims?.[CLAIM_PRO] ?? null, [CLAIM_ADMIN]: claims?.[CLAIM_ADMIN] ?? null,
  otherClaimKeys: Object.keys(claims || {}).filter(key => key !== CLAIM_PRO && key !== CLAIM_ADMIN).sort() });

/** `auth` is a Firebase Admin `Auth` instance. Returns the before/after summary; writes only for non-`get` actions. */
export async function run(auth, { action, uid, revokeSessions = action === 'revoke-pro' || action === 'revoke-admin' }) {
  if (!ACTIONS.includes(action)) throw new Error('unknown action: ' + action);
  if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new Error('invalid uid');
  const user = await auth.getUser(uid);
  const before = user.customClaims || {};
  if (action === 'get') return { before: describe(uid, before) };
  const next = applyRole(before, action);
  await auth.setCustomUserClaims(uid, next);
  if (revokeSessions) await auth.revokeRefreshTokens(uid);
  return { before: describe(uid, before), after: describe(uid, (await auth.getUser(uid)).customClaims || {}), sessionsRevoked: !!revokeSessions };
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--revoke-sessions') out.revokeSessions = true;
    else if (arg === '--project' || arg === '--confirm') out[arg.slice(2)] = argv[++i];
    else if (arg.startsWith('--')) throw new Error('unknown option ' + arg);
    else out._.push(arg);
  }
  return out;
}

export async function main(argv, env = process.env) {
  const args = parseArgs(argv);
  const [action, uid] = args._;
  if (!ACTIONS.includes(action) || !uid) { console.error('usage: firebase-claims.mjs <' + ACTIONS.join('|') + '> <uid> [--confirm <uid>] [--project <id>] [--revoke-sessions]'); return 2; }
  const emulator = !!env.FIREBASE_AUTH_EMULATOR_HOST;
  // Writes against a real project need the uid typed twice: a guard against pasting the wrong one.
  if (action !== 'get' && !emulator && args.confirm !== uid) { console.error('refusing to change a real project without --confirm ' + uid); return 2; }
  const { initializeApp, applicationDefault } = await import('firebase-admin/app');
  const { getAuth } = await import('firebase-admin/auth');
  const projectId = args.project || env.GCLOUD_PROJECT || (emulator ? 'demo-seigan48' : null);
  if (!projectId) { console.error('refusing to choose a Firebase project implicitly; pass --project <id>'); return 2; }
  const app = initializeApp(emulator ? { projectId } : { projectId, credential: applicationDefault() });
  const result = await run(getAuth(app), { action, uid, revokeSessions: args.revokeSessions || action === 'revoke-pro' || action === 'revoke-admin' });
  console.log(JSON.stringify({ project: projectId, emulator, action, ...result }, null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { console.error('failed:', error?.code || error?.message || 'error'); process.exitCode = 1; });
}
