// Lets parts of the page that are NOT the sync engine (the notification center) ask "who is signed in?" without racing the
// SDK: the 600 KB Firebase SDK loads lazily and restores the session asynchronously, so "no user yet" is not "signed out".
//   settle()            - called once the first auth state is known (user or none), or when it will never come
//   setUser(user|null)  - every auth change; notifies subscribers
//   getIdToken({forceRefresh}) - waits (bounded) for the restore, then returns an ID token (re-issued when forceRefresh) or null
export function createAuthGate({ timeoutMs = 6000 } = {}) {
  let user = null;
  let settled = false;
  let release;
  const restored = new Promise(resolve => { release = resolve; });
  const listeners = new Set();
  const settle = () => { settled = true; release(); };
  return {
    settle,
    isSettled: () => settled,
    setUser(next) {
      user = next || null;
      settle();
      for (const listener of [...listeners]) { try { listener(user ? { uid: user.uid, email: user.email || '' } : null); } catch { /* a bad subscriber must not break sign-in */ } }
    },
    current: () => (user ? { uid: user.uid, email: user.email || '' } : null),
    async getIdToken({ forceRefresh = false } = {}) {
      if (!settled) await Promise.race([restored, new Promise(resolve => setTimeout(resolve, timeoutMs))]);
      if (!user) return null;
      try { return await user.getIdToken(forceRefresh === true); } catch { return null; }
    },
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
