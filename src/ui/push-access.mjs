// Who sees the notification features. The answer comes ONLY from the server (client.entitlement(): the verified Firebase custom claims),
// and everything is hidden until a positive answer arrives: Free, unknown, signed-out, errors, API down and logged-out users see no bell,
// no 通知中心 entry, no panel, no lock icon and no upgrade hint - the layout simply has no gap (`hidden` removes the elements).
// The one exception is the remembered last Pro answer of this device (see localAccessMemory), shown until the server answers again.
// Hiding is not the security boundary (the backend rejects Free callers); it is the product behaviour.
const NONE = Object.freeze({ pro: false, admin: false, uid: null });

// The last server-confirmed Pro answer for this device, so a returning Pro user sees the bell with the first frame instead of after the
// Firebase session restore and the /me round trip. It is a display hint only: uid + two booleans, no token. Any answer that is not Pro,
// a logout, an account switch or a 403 clears it, and the server is still asked on every launch.
const MEMORY_KEY = 'seigan48-push-access';
export const localAccessMemory = (storage = () => globalThis.localStorage) => ({
  read() {
    try {
      const value = JSON.parse(storage()?.getItem(MEMORY_KEY) || 'null');
      return value?.pro === true && typeof value.uid === 'string' && value.uid ? { pro: true, admin: value.admin === true, uid: value.uid } : null;
    } catch { return null; }
  },
  write(access) { try { storage()?.setItem(MEMORY_KEY, JSON.stringify({ uid: access.uid, pro: true, admin: access.admin === true })); } catch { /* optional convenience */ } },
  clear() { try { storage()?.removeItem(MEMORY_KEY); } catch { /* optional convenience */ } },
});

/**
 * options: { client, targets: [elements hidden unless Pro], onAuthChange(fn), onChange(access, previous), resume: [eventTarget...] }
 * `panels` are page panels whose own router decides when they show: they are only forced hidden + inert without access, and merely un-inerted with it.
 * `targets` are toggled with the `hidden` attribute AND `inert` (so Tab / arrow keys / assistive technology cannot reach them).
 */
export function createPushAccess({ client, targets = [], panels = [], onAuthChange = null, onChange = () => {}, minRefreshGapMs = 30_000, now = () => Date.now(), listen = globalThis.document, memory = localAccessMemory() } = {}) {
  let access = NONE;
  let generation = 0;
  let lastRefresh = 0;
  let inFlight = 0;

  const apply = (next, { notify = true } = {}) => {
    const previous = access;
    access = next;
    for (const node of targets) {
      if (!node) continue;
      node.hidden = !access.pro;
      node.toggleAttribute('inert', !access.pro);
      if (!access.pro) node.setAttribute('aria-hidden', 'true'); else node.removeAttribute('aria-hidden');
    }
    for (const node of panels) {
      if (!node) continue;
      node.toggleAttribute('inert', !access.pro);
      if (!access.pro) node.hidden = true;
    }
    if (notify && (previous.pro !== access.pro || previous.admin !== access.admin || previous.uid !== access.uid)) onChange(access, previous);
  };
  apply(NONE, { notify: false });   // hidden by default, before anything is known
  const remembered = memory?.read?.();
  if (remembered) apply(remembered);   // a returning Pro sees the bell with the first frame; the server answer below confirms or hides it
  const remember = next => { if (next.pro && next.uid) memory?.write?.(next); else memory?.clear?.(); };

  async function refresh({ force = false } = {}) {
    if (!force && now() - lastRefresh < minRefreshGapMs) return access;
    lastRefresh = now();
    const mine = ++generation;
    let result;
    inFlight++;
    try { result = await client.entitlement(); } catch { result = null; } finally { inFlight--; }
    if (mine !== generation) return access;   // a newer check (or an account switch) superseded this answer
    apply(result?.pro === true ? { pro: true, admin: result.admin === true, uid: result.uid || null } : NONE);
    remember(access);
    return access;
  }

  /** Immediately hides everything (account change, logout, a 403 from the server) without waiting for any network answer. */
  const revoke = () => { generation++; apply(NONE); memory?.clear?.(); };

  onAuthChange?.(user => {
    // The restored session of the remembered Pro account keeps the bell up while the server re-checks; anything else hides at once.
    if (!(user && access.pro && access.uid === user.uid)) revoke();
    client.resetSession?.();
    if (user) { lastRefresh = 0; refresh({ force: true }); }
  });
  // A rejected call (403 not-pro) hides everything at once. While an entitlement check is already running its answer decides instead:
  // a stale-token 403 from a side call must not cancel the forced-refresh retry that picks up a fresh grant.
  client.onAccessLost?.(() => { if (inFlight === 0) revoke(); });
  // Resuming the app (iPhone PWA) re-asks the server, so a revocation shows up without a manual reload; throttled to keep requests rare.
  listen?.addEventListener?.('visibilitychange', () => { if (listen.visibilityState === 'visible') refresh(); });
  globalThis.addEventListener?.('pageshow', () => refresh());

  return { refresh, revoke, current: () => access, canUse: () => access.pro === true, isAdmin: () => access.admin === true };
}
