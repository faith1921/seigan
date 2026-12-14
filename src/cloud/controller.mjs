// Glue between Firebase Auth (official SDK), the mirror and the header/account UI.
// All sign-in, token, session and offline-cache behaviour is the official SDK's; this file only sequences it.
import { loadFirebaseConfig, configProblem, isStandaloneApp, authConfigFor } from './config.mjs';
import { createMirror, loadState, clearState, saveLastUid, runAdoption, isDrainOk } from './mirror.mjs';
import { createDraftBackup } from './draft-backup.mjs';
import { createAccountMenu } from '../ui/account-menu.mjs';
import { createAuthGate } from './auth-gate.mjs';
import { askConfirm } from '../ui/sync-dialog.mjs';
import { onLocalCommit } from '../storage/indexeddb.mjs';

// Firebase Auth loads Google's api.js (with an onload callback name), which in turn loads further scripts from the same
// Google static host. Only those two shapes are allowed under Trusted Types.
const GAPI = /^https:\/\/apis\.google\.com\/(?:js\/api\.js\?onload=__iframefcb\d+|_\/scs\/abc-static\/_\/js\/[A-Za-z0-9_\/.,=%-]+)(?:\?[A-Za-z0-9_=&.,%-]*)?$/;
const LEADER_LOCK = 'seigan48-cloud-mirror';
const CHANNEL = 'seigan48-cloud';
const LEADER_PING_MS = 3000;   // a live lock holder answers within milliseconds; silence this long means a frozen page
const REDIRECT_FLAG = 'seigan48-auth-redirect';   // set just before leaving for Google, so the next load finishes the sign-in
const flagStore = {
  get() { try { return globalThis.localStorage?.getItem(REDIRECT_FLAG) === '1'; } catch { return false; } },
  set(on) { try { on ? globalThis.localStorage?.setItem(REDIRECT_FLAG, '1') : globalThis.localStorage?.removeItem(REDIRECT_FLAG); } catch { /* storage unavailable */ } },
};


let googleAuthBusy = false;     // true only while a sign-in / re-authentication popup is open
const UNSAFE_HTML = /<\s*(script|object|embed|link|meta|base|style|svg|math|form)\b|\bon[a-z]+\s*=|javascript:|data:text\/html|srcdoc\s*=/i;

/** Firebase Auth's popup flow loads Google's own helper (gapi), which builds its iframes with innerHTML. Under Trusted Types
 *  the page needs a `default` policy for that; keep it as narrow as possible: the script URL must be Google's exact helper,
 *  and HTML is accepted only while a sign-in popup is open, short, and free of scripts/handlers/forms. Anything else throws. */
function allowGoogleAuthHelper() {
  const tt = globalThis.trustedTypes;
  if (!tt || tt.defaultPolicy) return;
  try {
    tt.createPolicy('default', {
      createScriptURL: url => { if (GAPI.test(String(url))) return url; throw new TypeError('script URL not allowed'); },
      createHTML: html => {
        const text = String(html);
        if (googleAuthBusy && text.length <= 4096 && !UNSAFE_HTML.test(text)) return text;
        throw new TypeError('HTML not allowed');
      },
    });
  } catch { /* policy names are restricted by CSP; sign-in will report the failure */ }
}

export async function initCloud({ slot, getDb, reload, notify = () => {}, configPromise = null }) {
  const config = await (configPromise || loadFirebaseConfig());   // the caller may have started the (tiny, same-origin) config fetch earlier
  if (!config) {
    slot.hidden = true;
    slot.classList.remove('account-pending');
    if (/[?&]cloud-debug\b/.test(location.search)) {   // diagnostic only; normal visitors never see this
      slot.textContent = `雲端同步未啟用：${configProblem || '未知原因'}`;
      slot.hidden = false;
    }
    return null;
  }
  slot.hidden = false;
  // A device that is already signed in waits (invisible) for Firebase to restore the session, so a refresh never flashes
  // the login button before the account shows up.
  const attached = await loadState(getDb()).catch(() => null);
  // Never expose both the inert star and the login control during a slow (>6s) SDK restore.
  // The pending state ends only when Auth has actually determined the session.
  if (attached) slot.classList.add('account-pending');

  let sdk = null; let auth = null; let firestore = null;
  let mirror = null; let leaderRelease = null; let user = null; let lastStatus = null;
  let reloadTimer = null;
  const gate = createAuthGate();       // answers "who is signed in" for the notification center, after the session restore settled
  let chain = Promise.resolve();      // onUser runs strictly one at a time
  let generation = 0;                 // bumped on every auth change; stale runs abort
  let leader = false;
  let leaderTask = null;              // the run (adoption + start) of the current leader lock holder
  let epoch = 0;                      // bumped by every stopMirror(): a run that started before it must not write any more
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;

  const menu = createAccountMenu(slot, {
    onSignIn: () => signIn(),
    onSignOut: () => signOutDevice(),
    onSignOutAll: () => signOutEverywhere(),
  });

  async function ensureSdk() {
    if (sdk) return sdk;
    allowGoogleAuthHelper();
    sdk = await import('../../vendor/firebase.js');
    const app = sdk.initializeApp(authConfigFor(config));
    auth = sdk.getAuth(app);
    firestore = sdk.initializeFirestore(app, { localCache: sdk.persistentLocalCache({ tabManager: sdk.persistentMultipleTabManager() }) });
    sdk.onAuthStateChanged(auth, next => {
      user = next;
      gate.setUser(next);
      const mine = ++generation;
      chain = chain.then(() => onUser(next, mine)).catch(error => notify(error?.message || '登入狀態處理失敗', 'error'));
    });
    // A refreshed token after an error (e.g. network or expired session) must revive a dead listener.
    sdk.onIdTokenChanged(auth, next => { if (next && mirror && leader) mirror.restart(); });
    return sdk;
  }

  function googleSignInProvider() {
    const provider = new sdk.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    return provider;
  }

  async function signIn() {
    try {
      await ensureSdk();
      googleAuthBusy = true;
      if (isStandaloneApp()) {
        // Home-screen apps cannot reliably use a popup: leave for Google and finish in finishRedirect() on the next load.
        flagStore.set(true);
        await sdk.signInWithRedirect(auth, googleSignInProvider());
        return;
      }
      await sdk.signInWithPopup(auth, googleSignInProvider());
    } catch (error) {
      flagStore.set(false);
      if (error?.code === 'auth/popup-closed-by-user' || error?.code === 'auth/cancelled-popup-request') return;
      notify(error?.code === 'auth/popup-blocked' ? '瀏覽器擋住了登入視窗，請允許彈出視窗後再試。' : `登入失敗（${error?.code || error?.message || '未知錯誤'}）`, 'error');
    }
    finally { googleAuthBusy = false; }
  }

  /** Completes a redirect sign-in after the page came back from Google (home-screen app flow). */
  async function finishRedirect() {
    flagStore.set(false);
    try {
      const result = await sdk.getRedirectResult(auth);
      await auth.authStateReady?.();
      // Came back from Google but nothing signed in (e.g. the return trip lost the session, or a gateway in front of the site
      // answered instead of the auth handler): say so instead of silently showing the login button again.
      if (!result && !auth.currentUser) notify('登入沒有完成：從 Google 返回後沒有取得登入資訊。請再試一次；若一直發生，請回報（可在網址加上 ?cloud-debug 查看診斷）。', 'error');
    } catch (error) { notify(`登入失敗（${error?.code || error?.message || '未知錯誤'}）`, 'error'); }
  }

  function scheduleReload() {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => { reload().catch(() => {}); }, 300);
  }

  function onStatus(status) {
    lastStatus = status;
    menu.setStatus(status);
    if (status.phase === 'blocked') menu.setNotice('這個登入已被撤銷或失效，請重新登入。');
    else if (status.phase === 'error' && status.error === 'account-changed') menu.setNotice('這台裝置的資料已屬於另一個帳號，請重新整理頁面。');
    else if (status.phase === 'error' && status.rejected) menu.setNotice(`有 ${status.rejected} 筆資料被雲端拒絕，已保留在這台裝置，沒有刪除。`);
    else if (status.phase === 'error' && status.error) menu.setNotice(`同步問題：${status.error}`);
    else menu.setNotice('');
  }

  async function onUser(next, mine) {
    await stopMirror();
    menu.setUser(next);
    // Swap the inert star for the real authenticated control (or login) in one task, with no empty frame.
    slot.querySelector('[data-account-provisional]')?.setAttribute('hidden', '');
    slot.classList.remove('account-pending');
    if (!next) { menu.setStatus({ phase: 'off', conflicts: 0 }); return; }
    // Only the leader tab adopts, uploads and mirrors. Followers just show the account and refuse risky operations.
    await becomeLeader(next, mine);
  }

  const stale = mine => mine !== generation;

  /** Only one tab per browser runs the mirror (official Web Locks API), so tabs never double-flush or double-adopt. */
  async function becomeLeader(next, mine) {
    if (!navigator.locks) { await runAsLeader(next, mine, new Promise(() => {})); return; }
    let granted = false;
    const waiting = navigator.locks.request(LEADER_LOCK, { ifAvailable: true }, lock => {
      if (!lock) return undefined;
      granted = true;
      return new Promise(release => { leaderRelease = release; startLeaderRun(next, mine); });
    }).catch(error => { if (error?.name === 'AbortError') demoteStolenLeader(next, mine); });   // our lock was taken over by a tab that found us unresponsive
    await new Promise(resolve => setTimeout(resolve, 0));
    if (!granted && !stale(mine)) {
      menu.setStatus({ phase: 'follower', pending: 0, conflicts: 0 });
      menu.setNotice('另一個分頁正在負責同步；在這個分頁的修改會由它上傳。');
      reclaimIfLeaderGone(next, mine);
      queueTakeover(next, mine);
    }
    void waiting;   // resolves only when the lock is released: it must never be awaited by the auth queue
  }

  /** Take over automatically when the current leader goes away. The epoch check keeps a request that was queued BEFORE this page
   *  stopped its own mirror (sign-out, account switch) from starting a new run afterwards. */
  function queueTakeover(next, mine, options = {}) {
    const queuedEpoch = epoch;
    return navigator.locks.request(LEADER_LOCK, options, () => new Promise(release => {
      if (stale(mine) || epoch !== queuedEpoch) { release(); return; }
      leaderRelease = release;
      startLeaderRun(next, mine);
    })).catch(error => { if (error?.name === 'AbortError') demoteStolenLeader(next, mine); });
  }

  /** A page the OS froze (iOS home-screen apps after the Google redirect) can keep the lock forever while doing nothing. A live
   *  lock holder answers a ping at once, so a follower that hears nothing for a few seconds takes the lock over (Web Locks `steal`).
   *  If the old page ever wakes up, its lock request rejects and it stops syncing (demoteStolenLeader), so two leaders never run. */
  async function reclaimIfLeaderGone(next, mine) {
    if (!channel || !navigator.locks) return;
    const alive = await new Promise(resolve => {
      const done = value => { channel.removeEventListener('message', onMessage); clearTimeout(timer); resolve(value); };
      const onMessage = event => { if (event.data?.type === 'leader-alive') done(true); };
      const timer = setTimeout(() => done(false), LEADER_PING_MS);
      channel.addEventListener('message', onMessage);
      channel.postMessage({ type: 'leader-ping' });
    });
    if (alive || stale(mine) || leader || leaderRelease) return;
    queueTakeover(next, mine, { steal: true });
  }

  function demoteStolenLeader(next, mine) {
    leaderRelease = null;            // the lock is no longer ours; there is nothing to release
    epoch += 1;                      // cancels any run still in progress
    if (mirror) mirror.stop();
    mirror = null; leader = false;
    menu.setStatus({ phase: 'follower', pending: 0, conflicts: 0 });
    menu.setNotice('另一個分頁正在負責同步；在這個分頁的修改會由它上傳。');
    if (next && !stale(mine)) queueTakeover(next, mine);   // become leader again when the new leader goes away
  }

  function startLeaderRun(next, mine) {
    leaderTask = runAsLeader(next, mine).catch(error => onStatus({ phase: 'error', pending: 0, conflicts: 0, error: error?.message }));
    return leaderTask;
  }

  async function runAsLeader(next, mine) {
    const db = getDb();
    const startEpoch = epoch;
    // A run is cancelled when the auth state changed OR the mirror was stopped since it started (sign-out, account switch).
    const cancelled = () => stale(mine) || startEpoch !== epoch;
    const candidate = createMirror({
      db, fs: sdk, firestore, uid: next.uid, onStatus,
      onRemoteApplied: () => { scheduleReload(); channel?.postMessage('applied'); },
      onTransfersDropped: ids => notify(`有 ${ids.length} 筆轉券沒有生效：其他裝置已先轉出同一批券。請重新確認持券後再轉券。`, 'warning'),
    });
    if (cancelled()) return;
    if (await candidate.needsAdoption()) {            // re-checked inside the lock: a tab that lost the race sees it already adopted
      // No questions: empty cloud -> upload; empty device -> take the cloud copy; both have data -> merge.
      // Data that belongs to ANOTHER account (named by the committed sync state, else the last-account marker) is never donated
      // to this one: the device takes this account's cloud copy. The owner is re-checked inside the commit transaction, so an
      // overlapping adoption of another account makes this one decide again instead of uploading the other account's data.
      const choice = await runAdoption({ mirror: candidate, db, uid: next.uid, shouldAbort: cancelled });
      if (choice && choice !== 'upload') scheduleReload();   // uploading changes nothing locally: no screen rebuild
    } else {
      await saveLastUid(db, next.uid).catch(() => {});   // repairs a legacy marker only; the committed sync state already names the owner
    }
    if (cancelled()) return;
    mirror = candidate; leader = true;
    await candidate.start();
  }

  async function stopMirror() {
    epoch += 1;                      // any run that is still adopting is cancelled: it commits nothing from here on
    if (mirror) mirror.stop();
    mirror = null; leader = false;
    // Keep the Web Lock until that run has ended, so the next account's run cannot overlap it. The wait is bounded: even if the old
    // run is stuck on the network, its commit is already refused (cancelled flag inside the transaction + owner check).
    const task = leaderTask; leaderTask = null;
    if (task) await Promise.race([task, new Promise(resolve => setTimeout(resolve, 5000))]);
    if (leaderRelease) { leaderRelease(); leaderRelease = null; }
  }

  async function clearFirestoreCache() {
    // The official offline cache can hold the account's documents; remove it from this device on sign-out.
    try { await sdk.terminate(firestore); await sdk.clearIndexedDbPersistence(firestore); }
    catch (error) { notify(`無法清除這台裝置上的雲端快取（${error?.code || error?.message}）。請在瀏覽器設定中清除本站資料。`, 'error'); }
  }

  async function signOutDevice() {
    const pending = lastStatus?.pending || 0;
    const ok = await askConfirm({
      title: '登出此裝置', confirmLabel: '登出',
      lines: [pending ? `還有 ${pending} 筆變更尚未同步。` : '本機資料會保留。'],
    });
    if (!ok || !(await confirmSynced())) return;
    await detachDevice();
  }

  /** Leader: wait until IndexedDB and the cloud agree. {ok:false} means "could not confirm", never "probably fine". */
  async function drainLeader() {
    if (!mirror) return { ok: false, reason: 'no-mirror' };
    return mirror.drain(20_000);
  }

  /** Follower tab: its edits are uploaded by the leader tab, so ask the leader to drain. No answer = unknown = not ok. */
  function askLeaderToDrain() {
    if (!channel) return Promise.resolve({ ok: false, reason: 'no-channel' });
    return new Promise(resolve => {
      const id = Math.random().toString(36).slice(2);
      const done = result => { channel.removeEventListener('message', onMessage); clearTimeout(timer); resolve(result); };
      const onMessage = event => {
        if (event.data?.type !== 'drained' || event.data.id !== id) return;
        const result = event.data.result;   // only an object with ok === true counts; anything else is "cannot confirm"
        done(isDrainOk(result) ? { ok: true } : { ok: false, reason: 'bad-reply' });
      };
      const timer = setTimeout(() => done({ ok: false, reason: 'no-answer' }), 30_000);
      channel.addEventListener('message', onMessage);
      channel.postMessage({ type: 'drain', id });
    });
  }

  /** Make sure nothing is left to upload. True when confirmed. When it cannot be confirmed: sign-out-everywhere stops
   *  (`allowLoss` false); a plain sign-out asks once and proceeds only if the user accepts losing what is unconfirmed. */
  async function confirmSynced({ allowLoss = true } = {}) {
    if (!user) return true;
    const result = mirror ? await drainLeader() : await askLeaderToDrain();
    if (isDrainOk(result)) return true;
    if (!allowLoss) { notify('還有變更無法確認已上傳（離線、逾時或同步錯誤），沒有登出所有裝置。', 'error'); return false; }
    return askConfirm({ title: '無法確認變更已上傳', confirmLabel: '仍要登出', lines: ['可能有變更還沒上傳到雲端（離線或逾時），登出後會遺失。'] });
  }

  /** Detach this device after everything was confirmed uploaded: signing in again starts with a fresh first-time sync. */
  async function detachDevice() {
    await stopMirror();
    await clearState(getDb(), user?.uid ?? null);   // detaches the device and records whose data it holds, in one transaction
    await sdk.signOut(auth);
    await clearFirestoreCache();
    location.reload();   // Firestore was terminated; a clean page load re-creates it on the next sign-in
  }

  async function signOutEverywhere() {
    const ok = await askConfirm({
      title: '登出所有裝置', confirmLabel: '重新驗證並登出所有裝置',
      lines: ['其他裝置需要重新登入。'],
    });
    if (!ok || !user) return;
    if (!(await confirmSynced({ allowLoss: false }))) return;    // upload must be confirmed BEFORE the revocation (a revoked session can no longer write); otherwise stop
    try {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'timeout' })), 120_000));
      googleAuthBusy = true;
      await Promise.race([sdk.reauthenticateWithPopup(user, new sdk.GoogleAuthProvider()), timeout]);
      googleAuthBusy = false;
      const token = await sdk.getIdTokenResult(user, true);
      const authTime = Number(token.claims.auth_time);
      if (!Number.isSafeInteger(authTime)) throw new Error('missing auth_time');
      await sdk.updateDoc(sdk.doc(firestore, 'users', user.uid, 'meta', 'security'), { revokedBefore: authTime });
    } catch (error) {
      googleAuthBusy = false;
      notify(`無法登出所有裝置（${error?.code || error?.message}）。其他裝置的登入狀態沒有改變。`, 'error');
      return;
    }
    await detachDevice();
  }

  // Tabs that are not the leader tell it to push; the leader tells them to re-read IndexedDB after a remote apply.
  onLocalCommit(() => { if (!leader && user) channel?.postMessage('kick'); });
  if (channel) channel.onmessage = event => {
    if (event.data === 'kick' && leader && mirror) mirror.kick();
    else if (event.data === 'applied' && !leader) scheduleReload();
    else if (event.data?.type === 'leader-ping' && leaderRelease) channel.postMessage({ type: 'leader-alive' });   // the lock holder is running JS
    else if (event.data?.type === 'drain' && leader && mirror) drainLeader().then(result => channel.postMessage({ type: 'drained', id: event.data.id, result }));
  };

  // Returning users: restore the session without a click, but only load the 600 KB SDK if this device has synced before.
  const returningFromRedirect = flagStore.get();
  if (returningFromRedirect) googleAuthBusy = true;   // the SDK builds Google's helper iframe while it resumes the redirect
  loadState(getDb()).then(async state => {
    if (!state && !returningFromRedirect) { gate.settle(); return; }   // never synced here: signed out, nothing to wait for
    await ensureSdk();
    if (returningFromRedirect) await finishRedirect();
  }).catch(error => {
    gate.settle();
    // An import/init failure must never strand a returning user behind an inert star.
    slot.querySelector('[data-account-provisional]')?.setAttribute('hidden', '');
    slot.classList.remove('account-pending');
    menu.setUser(null);
    menu.setNotice('雲端登入元件載入失敗，請重試登入或重新整理頁面。');
    notify('雲端登入元件載入失敗：' + (error?.message || '未知錯誤'), 'error');
  }).finally(() => { if (returningFromRedirect) googleAuthBusy = false; });
  menu.setUser(null);
  menu.setStatus({ phase: 'off', conflicts: 0 });
  // A device that never synced has nothing to restore: its final state (the login button) is known now. A signed-in device
  // keeps the slot reserved and invisible until Firebase has restored (or refused) the session, so neither the login button
  // nor another account can flash first.
  if (!attached) slot.classList.remove('account-pending');

  return {
    assertTransferSafe: sourceLotId => {
      if (!user) return Promise.resolve();                                  // not signed in: nothing to protect
      if (!mirror || !leader) return Promise.reject(Object.assign(new Error('同步由另一個分頁負責或尚未就緒，請稍後或在負責同步的分頁進行轉券'), { code: 'TRANSFER_NOT_LEADER' }));
      return mirror.assertTransferSafe(sourceLotId);
    },
    /** Several sources at once (WithLIVE reconcile): one parallel round of server reads for the distinct sources. */
    assertTransfersSafe: sourceLotIds => {
      if (!user || !sourceLotIds?.length) return Promise.resolve();
      if (!mirror || !leader) return Promise.reject(Object.assign(new Error('同步由另一個分頁負責或尚未就緒，請稍後或在負責同步的分頁進行轉券'), { code: 'TRANSFER_NOT_LEADER' }));
      return mirror.assertTransfersSafe(sourceLotIds);
    },
    /** Fresh Firebase ID token for same-origin API calls (null when signed out). The push API verifies it server-side. */
    getIdToken: options => gate.getIdToken(options),
    onAuthChange: listener => gate.onChange(listener),
    currentUser: () => gate.current(),
    /** Starts the same Google sign-in as the header button (popup in a tab, redirect in a home-screen app). */
    signIn: () => signIn(),
    /** Ask for a sync pass now (pull-to-refresh): the leader tab pushes/pulls; other tabs ask the leader. Returns false when signed out. */
    syncNow() { if (!user) return false; if (leader && mirror) mirror.kick(); else channel?.postMessage('kick'); return true; },
    get active() { return Boolean(mirror); },
    /** Manual copy of the lottery drafts (they are not part of the live sync). Null while no account is signed in. */
    get draftBackup() {
      if (!user || !sdk || !firestore) return null;
      return createDraftBackup({ fs: sdk, firestore, uid: user.uid });
    },
    /** "Clear all data" while signed in: one confirmation, the device stays signed in and the clear syncs to the cloud and
     *  every device (owner decision). Returns false on cancel, 'synced-clear' after its own confirmation, true when not
     *  attached (the caller then shows the same in-page dialog itself). */
    async beforeDestructive() {
      // Attached = signed in, or this device still holds sync bookkeeping (e.g. the session is still being restored).
      if (!user && !(await loadState(getDb()))) return true;
      const ok = await askConfirm({ title: '清空全部資料（含雲端）', confirmLabel: '清空全部資料', lines: ['雲端與其他裝置也會一起清空，無法復原。'] });
      if (!ok) return false;
      return 'synced-clear';
    },
    /** After a confirmed synced clear: push the deletions before the page reloads. */
    async afterClear() {
      try { await mirror?.flush(); } catch { /* the next session resumes from the mirror state */ }
      // The manually saved draft copy is not part of the live sync: tombstone it too, so "含雲端" really clears it.
      if (!user || !sdk || !firestore) return;
      try { await createDraftBackup({ fs: sdk, firestore, uid: user.uid }).upload([]); }
      catch { notify('雲端的草稿備份沒有清除成功，請稍後在抽選規劃按「草稿存到雲端」清空後再試。', 'warning'); }
    },
    status: () => lastStatus,
  };
}
