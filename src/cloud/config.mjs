// Loads the public Firebase web config. Fails closed: anything missing or malformed means "cloud sync is off".
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

export function parseFirebaseConfig(value) {
  if (!value || value.enabled !== true || !value.firebase) return null;
  const { apiKey, authDomain, projectId, appId } = value.firebase;
  if (![apiKey, authDomain, projectId, appId].every(item => typeof item === 'string' && item.length > 0 && item.length < 200)) return null;
  if (!HOST.test(authDomain) || !/^[a-z0-9-]+$/.test(projectId)) return null;
  return { apiKey, authDomain, projectId, appId };
}

/** True inside an iOS/Android home-screen app (display-mode: standalone). Popups and cross-site auth storage are unreliable there. */
export function isStandaloneApp(w = globalThis) {
  try { return w.navigator?.standalone === true || w.matchMedia?.('(display-mode: standalone)')?.matches === true; }
  catch { return false; }
}

/** Standalone apps (iOS especially) partition storage per site, so Firebase's default `<project>.firebaseapp.com` auth domain
 *  cannot hand the sign-in result back. Using this site's own host as authDomain makes the flow same-origin; the Pages Function
 *  at /__/auth/* proxies the Firebase handler. Anywhere else (normal tabs, localhost, emulators) the configured domain is kept. */
export function authConfigFor(config, w = globalThis) {
  const loc = w.location;
  if (!config || !loc || loc.protocol !== 'https:' || !HOST.test(loc.hostname) || !isStandaloneApp(w)) return config;
  return { ...config, authDomain: loc.host };
}

/** Why the last load returned null (shown only with ?cloud-debug, to diagnose a deployment without opening DevTools). */
export let configProblem = '';

export async function loadFirebaseConfig(fetchImpl = globalThis.fetch) {
  configProblem = '';
  try {
    const response = await fetchImpl('./firebase-config.json', { cache: 'no-cache', credentials: 'same-origin' });
    if (!response.ok) { configProblem = `firebase-config.json HTTP ${response.status}`; return null; }
    const parsed = parseFirebaseConfig(await response.json());
    if (!parsed) configProblem = 'firebase-config.json 內容無效或 enabled 不是 true';
    return parsed;
  } catch (error) {
    configProblem = `firebase-config.json 讀取失敗：${error?.message || error}`;
    return null;
  }
}
