// P1-B: which account owns the data in this browser. Emulator + real rules; two accounts share one fake IndexedDB.
// A leak here is invisible to the rules (the upload is made with the other account's perfectly valid credentials), so the
// only defence is the client: the owner marker must be committed WITH the data, and an unclear owner must fail closed.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chooseAdoption, clearState, createMirror, loadLastUid, loadState, runAdoption, saveLastUid, LAST_UID_KEY } from '../../src/cloud/mirror.mjs';
import { stopAll, fs, makeEnv, makeDevice, lot, put, getAll, serverDocs, waitFor, settled, join, sleep, now } from './helpers.mjs';

let env;
before(async () => { env = await makeEnv('demo-account-isolation'); });
after(async () => { await env?.cleanup(); });
afterEach(() => stopAll());
beforeEach(async () => { await env.clearFirestore(); });

const liveLots = async dev => (await serverDocs(dev)).filter(d => d.data().ns === 'ticketLots' && d.data().del !== true).map(d => JSON.parse(d.data().j).id).sort();
const localLots = async dev => (await getAll(dev, 'ticketLots')).map(r => r.id).sort();
/** What the controller does for a sign-in on a device that has no agreement with this account yet. */
async function signIn(browser, uid) {
  const firestore = env.authenticatedContext(uid, { auth_time: now() }).firestore();
  const mirror = createMirror({ db: browser.db, fs, firestore, uid });
  const view = { db: browser.db, firestore, uid, mirror };
  const plan = await mirror.inspect();
  const saved = await loadState(browser.db);
  const choice = chooseAdoption({ plan, lastUid: await loadLastUid(browser.db), savedUid: saved?.uid ?? null, uid });
  return { view, plan, choice };
}

async function twoAccountBrowser() {
  // alice (A1) uploads; bob has his own cloud data (B1)
  const browser = await makeDevice(env, 'alice');
  await put(browser, 'ticketLots', [lot('A1')]);
  await join(browser, 'upload'); await settled(browser);
  const bobCloud = await makeDevice(env, 'bob');
  await put(bobCloud, 'ticketLots', [lot('B1')]);
  await join(bobCloud, 'upload'); await settled(bobCloud); bobCloud.mirror.stop();
  return browser;
}

test('P1-B: adopting an account commits the data, the sync state and the owner marker together', async () => {
  const browser = await twoAccountBrowser();
  await saveLastUid(browser.db, 'alice'); browser.mirror.stop(); await clearState(browser.db, 'alice');   // alice signs out of this device
  const { view, plan, choice } = await signIn(browser, 'bob');
  assert.equal(choice, 'replace-local');
  await view.mirror.adopt(choice, plan);                                    // NOTHING else is called: the process may die right here
  assert.equal(await loadLastUid(browser.db), 'bob', 'the data is bob\'s but the marker still says alice');
  assert.equal((await loadState(browser.db)).uid, 'bob');
  assert.deepEqual(await localLots(browser), ['B1']);
});

test('P1-B: crash right after bob took over — alice signing in again never merges bob\'s tickets into her cloud', async () => {
  const browser = await twoAccountBrowser();
  await saveLastUid(browser.db, 'alice'); browser.mirror.stop(); await clearState(browser.db, 'alice');
  const asBob = await signIn(browser, 'bob');
  await asBob.view.mirror.adopt(asBob.choice, asBob.plan);                  // bob adopted; the page died before anything else ran
  const asAlice = await signIn(browser, 'alice');
  assert.equal(asAlice.choice, 'replace-local', `alice would ${asAlice.choice} bob's local data into her account`);
  await asAlice.view.mirror.adopt(asAlice.choice, asAlice.plan); await asAlice.view.mirror.start(); await settled(asAlice.view);
  assert.deepEqual(await localLots(browser), ['A1']);
  assert.deepEqual(await liveLots({ firestore: asAlice.view.firestore, uid: 'alice' }), ['A1'], 'bob\'s ticket reached alice\'s cloud');
  assert.deepEqual(await liveLots({ firestore: env.authenticatedContext('bob', { auth_time: now() }).firestore(), uid: 'bob' }), ['B1'], 'alice\'s ticket reached bob\'s cloud');
  asAlice.view.mirror.stop();
});

test('P1-B: a marker that disagrees with the sync state fails closed — the committed sync state names the owner', async () => {
  const browser = await twoAccountBrowser();
  browser.mirror.stop();                                                    // state.uid = alice
  await saveLastUid(browser.db, 'bob');                                     // a half-written / legacy marker
  const plan = { local: 1, remote: 1 };
  assert.equal(chooseAdoption({ plan, lastUid: 'bob', savedUid: 'alice', uid: 'alice' }), 'merge', 'the data really is alice\'s');
  assert.equal(chooseAdoption({ plan, lastUid: 'bob', savedUid: 'alice', uid: 'bob' }), 'replace-local', 'bob must never inherit data that the sync state says is alice\'s');
  assert.equal(chooseAdoption({ plan, lastUid: 'alice', savedUid: 'bob', uid: 'alice' }), 'replace-local');
  assert.equal(chooseAdoption({ plan: { local: 0, remote: 3 }, lastUid: null, savedUid: null, uid: 'bob' }), 'replace-local');
  assert.equal(chooseAdoption({ plan: { local: 2, remote: 0 }, lastUid: null, savedUid: null, uid: 'bob' }), 'upload', 'a brand-new device still uploads (owner decision)');
});

test('P1-B: adopt() itself refuses to upload or merge data owned by another account', async () => {
  const browser = await twoAccountBrowser();
  browser.mirror.stop();                                                    // the data in this browser belongs to alice
  const asBob = { firestore: env.authenticatedContext('bob', { auth_time: now() }).firestore() };
  const mirror = createMirror({ db: browser.db, fs, firestore: asBob.firestore, uid: 'bob' });
  const plan = await mirror.inspect();
  for (const choice of ['upload', 'merge']) {
    await assert.rejects(() => mirror.adopt(choice, plan), e => e.code === 'OWNER_MISMATCH', `${choice} of alice's data into bob's account was allowed`);
  }
  assert.deepEqual(await localLots(browser), ['A1'], 'refusing must not wipe the local data either');
  assert.deepEqual(await liveLots({ firestore: asBob.firestore, uid: 'bob' }), ['B1']);
});

test('P1-B: a mirror that keeps running while another account takes over the browser stops uploading', async () => {
  const browser = await twoAccountBrowser();                                // alice's mirror is running here
  const other = await signIn({ db: browser.db }, 'bob');                    // a different tab/process adopts bob into the same IndexedDB
  await other.view.mirror.adopt('replace-local', other.plan);
  await put(browser, 'ticketLots', [lot('A2')]);                            // any commit makes alice's mirror flush
  await sleep(2500);
  assert.deepEqual(await liveLots(browser), ['A1'], 'bob\'s local data was uploaded into alice\'s cloud');
  assert.notEqual(browser.mirror.status().phase, 'synced');
  browser.mirror.stop();
});

test('P1-B: if the owner marker cannot be written, nothing about the adoption is committed', async () => {
  const browser = await twoAccountBrowser();
  await saveLastUid(browser.db, 'alice'); browser.mirror.stop(); await clearState(browser.db, 'alice');
  // the disk "fails" exactly when the owner marker is written (patched on the real database object: the fake keys its locks by identity)
  const realTransaction = browser.db.transaction;
  browser.db.transaction = function patched(...args) {
    const tx = realTransaction.apply(this, args);
    const objectStore = tx.objectStore.bind(tx);
    tx.objectStore = name => {
      const store = objectStore(name);
      const put = store.put.bind(store);
      store.put = (value, key) => { if (value?.key === LAST_UID_KEY) throw new Error('disk full'); return put(value, key); };
      return store;
    };
    return tx;
  };
  const firestore = env.authenticatedContext('bob', { auth_time: now() }).firestore();
  const mirror = createMirror({ db: browser.db, fs, firestore, uid: 'bob' });
  const plan = await mirror.inspect();
  await assert.rejects(() => mirror.adopt('replace-local', plan), /disk full/);
  browser.db.transaction = realTransaction;
  assert.deepEqual(await localLots(browser), ['A1'], 'a half-done adoption replaced the local data');
  assert.equal(await loadState(browser.db), null, 'a half-done adoption left a sync state behind');
  assert.equal(await loadLastUid(browser.db), 'alice');
  // retrying with a working database completes normally
  const retry = createMirror({ db: browser.db, fs, firestore, uid: 'bob' });
  await retry.adopt('replace-local', await retry.inspect());
  assert.deepEqual(await localLots(browser), ['B1']);
  assert.equal(await loadLastUid(browser.db), 'bob');
});

test('P1-B: sign-out records the account and detaches in one step; a normal alice → bob → alice round trip keeps both clouds intact', async () => {
  const browser = await twoAccountBrowser();
  browser.mirror.stop();
  await clearState(browser.db, 'alice');
  assert.equal(await loadLastUid(browser.db), 'alice');
  assert.equal(await loadState(browser.db), null);
  const asBob = await signIn(browser, 'bob');
  await asBob.view.mirror.adopt(asBob.choice, asBob.plan); await asBob.view.mirror.start(); await settled(asBob.view);
  assert.deepEqual(await localLots(browser), ['B1']);
  asBob.view.mirror.stop(); await clearState(browser.db, 'bob');
  const asAlice = await signIn(browser, 'alice');
  assert.equal(asAlice.choice, 'replace-local');
  await asAlice.view.mirror.adopt(asAlice.choice, asAlice.plan); await asAlice.view.mirror.start(); await settled(asAlice.view);
  assert.deepEqual(await localLots(browser), ['A1']);
  assert.deepEqual(await liveLots({ firestore: asAlice.view.firestore, uid: 'alice' }), ['A1']);
  assert.deepEqual(await liveLots({ firestore: asBob.view.firestore, uid: 'bob' }), ['B1']);
  asAlice.view.mirror.stop();
});

test('first sync decisions are unchanged: empty cloud uploads, empty device downloads, both merge (cloud wins)', () => {
  assert.equal(chooseAdoption({ plan: { local: 3, remote: 0 }, lastUid: null, savedUid: null, uid: 'a' }), 'upload');
  assert.equal(chooseAdoption({ plan: { local: 0, remote: 3 }, lastUid: null, savedUid: null, uid: 'a' }), 'replace-local');
  assert.equal(chooseAdoption({ plan: { local: 2, remote: 3 }, lastUid: 'a', savedUid: null, uid: 'a' }), 'merge');
  assert.equal(chooseAdoption({ plan: { local: 2, remote: 3 }, lastUid: 'a', savedUid: 'a', uid: 'a' }), 'merge');
});

// ---- overlapping adoptions (the previous account's run is still adopting when the next account's run starts) ----
async function unownedBrowserWithCloudData() {
  // alice's cloud holds A1; bob's cloud is empty; this browser has never synced and holds an unowned local ticket L0
  const aliceDevice = await makeDevice(env, 'alice');
  await put(aliceDevice, 'ticketLots', [lot('A1')]); await join(aliceDevice, 'upload'); await settled(aliceDevice); aliceDevice.mirror.stop();
  const browser = await makeDevice(env, 'nobody');
  await put(browser, 'ticketLots', [lot('L0')]); browser.mirror.stop();
  const as = uid => createMirror({ db: browser.db, fs, firestore: env.authenticatedContext(uid, { auth_time: now() }).firestore(), uid });
  return { browser, as };
}

test('B.2: bob\'s adoption passes the owner pre-check, then alice\'s adoption commits before bob reads the local data — the COMMIT refuses', async () => {
  const { browser, as } = await unownedBrowserWithCloudData();
  const alice = as('alice');
  let aliceCommitted; const gate = new Promise(resolve => { aliceCommitted = resolve; });
  // adopt() without a plan reads the cloud after its owner pre-check: hold that read until alice has committed
  const bob = createMirror({ db: browser.db, fs: { ...fs, getDocs: async (...args) => { await gate; return fs.getDocs(...args); } },
    firestore: env.authenticatedContext('bob', { auth_time: now() }).firestore(), uid: 'bob' });
  const bobAdopt = bob.adopt('upload').then(() => 'adopted', error => error.code);
  await sleep(400);                                                          // bob is now past the pre-check, waiting for the cloud read
  await alice.adopt('replace-local', await alice.inspect()); aliceCommitted();
  assert.equal(await bobAdopt, 'OWNER_MISMATCH', 'bob uploaded alice\'s data into his account');
  assert.deepEqual(await localLots(browser), ['A1'], 'the refusal must not touch the local data either');
  assert.deepEqual(await liveLots({ firestore: env.authenticatedContext('bob', { auth_time: now() }).firestore(), uid: 'bob' }), [], 'alice\'s ticket reached bob\'s cloud');
  assert.equal((await loadState(browser.db)).uid, 'alice');
});

test('B.2: the same overlap through runAdoption — bob decides again and ends up replacing the local data, never uploading it', async () => {
  const { browser, as } = await unownedBrowserWithCloudData();
  const alice = as('alice');
  let aliceCommitted; const gate = new Promise(resolve => { aliceCommitted = resolve; });
  let gating = false; let firstAttempt = true;
  const bobFs = { ...fs, getDocs: async (...args) => { if (gating) await gate; return fs.getDocs(...args); } };
  const bob = createMirror({ db: browser.db, fs: bobFs, firestore: env.authenticatedContext('bob', { auth_time: now() }).firestore(), uid: 'bob' });
  // first attempt: bob decided 'upload' on the unowned device; inside adopt() (past the pre-check) it waits for the cloud read while alice commits
  const bobRun = { ...bob, adopt: (choice, plan, options) => {
    if (!firstAttempt) return bob.adopt(choice, plan, options);
    firstAttempt = false; gating = true;
    return bob.adopt(choice, undefined, options).finally(() => { gating = false; });
  } };
  const pending = runAdoption({ mirror: bobRun, db: browser.db, uid: 'bob' });
  await sleep(400);
  await alice.adopt('replace-local', await alice.inspect()); aliceCommitted();
  assert.equal(await pending, 'replace-local', 'the retry must decide again with the new owner');
  assert.deepEqual(await localLots(browser), [], 'bob\'s cloud is empty: the device takes it');
  assert.deepEqual(await liveLots({ firestore: env.authenticatedContext('bob', { auth_time: now() }).firestore(), uid: 'bob' }), [], 'alice\'s ticket reached bob\'s cloud');
  assert.deepEqual(await liveLots({ firestore: env.authenticatedContext('alice', { auth_time: now() }).firestore(), uid: 'alice' }), ['A1'], 'alice\'s cloud was changed');
  assert.equal((await loadState(browser.db)).uid, 'bob');
  assert.equal(await loadLastUid(browser.db), 'bob');
});

test('B.2: an adoption cancelled after it has read everything commits nothing (the check runs inside the transaction)', async () => {
  const { browser, as } = await unownedBrowserWithCloudData();
  const alice = as('alice'); const plan = await alice.inspect();
  let cancelled = false;
  const realTransaction = browser.db.transaction;
  browser.db.transaction = function patched(names, mode, ...rest) { if (mode === 'readwrite') cancelled = true; return realTransaction.call(this, names, mode, ...rest); };   // the account changes exactly when the commit starts
  await assert.rejects(() => alice.adopt('replace-local', plan, { shouldAbort: () => cancelled }), e => e.code === 'ADOPT_ABORTED');
  browser.db.transaction = realTransaction;
  assert.deepEqual(await localLots(browser), ['L0'], 'an aborted adoption must leave the local data alone');
  assert.equal(await loadState(browser.db), null);
  assert.equal(await loadLastUid(browser.db), null);
  assert.equal(await runAdoption({ mirror: alice, db: browser.db, uid: 'alice', shouldAbort: () => true }), null, 'a cancelled run adopts nothing');
});

test('B.2: a mirror that was stopped while its start() waited for the network stays stopped', async () => {
  const { browser, as } = await unownedBrowserWithCloudData();
  const prepared = as('alice'); await prepared.adopt('replace-local', await prepared.inspect());
  let open; const gate = new Promise(resolve => { open = resolve; });
  const alice = createMirror({ db: browser.db, fs: { ...fs, getDoc: async (...args) => { await gate; return fs.getDoc(...args); } },
    firestore: env.authenticatedContext('alice', { auth_time: now() }).firestore(), uid: 'alice' });
  const starting = alice.start();
  await sleep(300);                                                          // past the local read, waiting for the security document
  alice.stop();                                                              // the account changed meanwhile
  open(); await starting;
  await sleep(500);
  await put(browser, 'ticketLots', [lot('A2')]); await sleep(1500);
  assert.deepEqual(await liveLots({ firestore: env.authenticatedContext('alice', { auth_time: now() }).firestore(), uid: 'alice' }), ['A1'], 'a stopped mirror kept uploading');
  assert.equal(alice.status().phase, 'off');
});

test('receipt-check settings cannot survive alice → bob replacement; alice restores from own cloud', async () => {
  const browser = await makeDevice(env, 'alice');
  const key = 'ticketly:lottery-planner:receipt-checks:v1:akb48-69th';
  const receipt = (id,name) => ({id:'lottery-receipt-'+id,eventSlug:'akb48-69th',round:'第1販売 第5次',
    rows:[{date:'2027-01-31',venue:'online',memberName:name,part:1,privilege:'サイン',quantity:2}],total:2});
  const aliceReceipt=receipt('a'.repeat(16),'Alice only');
  await put(browser, 'settings', [{key,value:[aliceReceipt]}]);
  await join(browser,'upload'); await settled(browser);
  assert.ok((await serverDocs(browser)).some(d => d.data().ns==='lotteryReceipts'),'Alice receipts not uploaded');
  browser.mirror.stop();
  await clearState(browser.db,'alice');
  const asBob=await signIn(browser,'bob');
  assert.equal(asBob.choice,'replace-local');
  await asBob.view.mirror.adopt(asBob.choice,asBob.plan);
  assert.deepEqual((await getAll(browser,'settings')).find(row=>row.key===key)?.value,[], 'Bob inherited Alice receipts');
  assert.ok(!(await serverDocs(asBob.view)).some(d=>d.data().ns==='lotteryReceipts'),'Alice receipt reached Bob');
  asBob.view.mirror.stop();
  await clearState(browser.db,'bob');
  const asAlice=await signIn(browser,'alice');
  await asAlice.view.mirror.adopt(asAlice.choice,asAlice.plan);
  const restored=(await getAll(browser,'settings')).find(row=>row.key===key)?.value;
  assert.deepEqual(restored,[aliceReceipt], 'Alice receipts were not restored from Alice cloud');
  asAlice.view.mirror.stop();
});
