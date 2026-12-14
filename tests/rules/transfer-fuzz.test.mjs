// Adversarial check of the transfer invariants: two devices, seeded random create / reverse / network toggles / delays, with and
// without the UI preflight (a preflight that passed and was then overtaken is the dangerous window). Real emulator rules.
// Invariants once both devices are online and drained:
//   1. both devices and the server hold exactly the same transfers (nothing lost on one side, nothing accepted only on the server)
//   2. the unreversed quantity never exceeds what the source holds (no two exclusive transfers both accepted)
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { transact } from '../../src/storage/indexeddb.mjs';
import { stopAll, fs, makeEnv, makeDevice, lot, xfer, put, localTransfers, serverTransfers, settled, join, sleep } from './helpers.mjs';

const SOURCE_QTY = 3;
let env;
before(async () => { env = await makeEnv('demo-transfer-fuzz'); });
after(async () => { await env?.cleanup(); });
afterEach(() => stopAll());
beforeEach(async () => { await env.clearFirestore(); });

function rng(seed) { let x = seed >>> 0; return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; }; }
const revisionOf = dev => new Promise(resolve => { const r = dev.db.transaction(['settings']).objectStore('settings').get('databaseRevision'); r.onsuccess = () => resolve(r.result?.value ?? 0); });
const unreversed = list => list.filter(t => !t.reversedAt).reduce((sum, t) => sum + t.quantity, 0);

/** What the transfer dialog does: validate against the CURRENT local holdings, commit with the revision it validated against. */
async function createTransfer(dev, id) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const revision = await revisionOf(dev);
    const list = await localTransfers(dev);
    if (unreversed(list) >= SOURCE_QTY) return false;
    try {
      await transact(dev.db, ['settings'], revision, tx => { tx.objectStore('settings').put({ key: 'ticketly-transfers-v1', value: [...list, xfer(id, 'l1', 1)] }); });
      return true;
    } catch (error) { if (error?.code !== 'REVISION_CONFLICT') throw error; }
  }
  return false;
}
async function reverseOne(dev, rand) {
  const list = await localTransfers(dev);
  const open = list.filter(t => !t.reversedAt);
  if (!open.length) return;
  const pick = open[Math.floor(rand() * open.length)];
  await transact(dev.db, ['settings'], null, tx => { tx.objectStore('settings').put({ key: 'ticketly-transfers-v1', value: list.map(t => (t.id === pick.id ? { ...t, reversedAt: new Date().toISOString() } : t)) }); });
}

for (const seed of [11, 202, 3033]) {
  test(`fuzz seed ${seed}: two devices, random races — both converge, nothing oversold, nothing accepted only on the server`, { timeout: 180000 }, async () => {
    const rand = rng(seed);
    const devices = [await makeDevice(env), await makeDevice(env)];
    await put(devices[0], 'ticketLots', [lot('l1', SOURCE_QTY)]);
    await join(devices[0], 'upload'); await settled(devices[0]); await join(devices[1], 'replace-local');
    const online = [true, true];
    let counter = 0;
    for (let step = 0; step < 40; step += 1) {
      const i = rand() < 0.5 ? 0 : 1; const dev = devices[i];
      const roll = rand();
      if (roll < 0.5) {
        // 60 %: the UI preflight (blocks offline / stale); 40 %: a preflight that passed earlier and was overtaken since
        if (rand() < 0.6) { try { await dev.mirror.assertTransferSafe('l1'); } catch { continue; } }
        await createTransfer(dev, `t${++counter}`);
      } else if (roll < 0.65) await reverseOne(dev, rand);
      else if (roll < 0.8) { online[i] = !online[i]; await (online[i] ? fs.enableNetwork(dev.firestore) : fs.disableNetwork(dev.firestore)); }
      await sleep(Math.floor(rand() * 250));
    }
    for (const [i, dev] of devices.entries()) if (!online[i]) await fs.enableNetwork(dev.firestore);
    // converge: drain both until neither has anything left to send and the server view stops changing
    let ok = false;
    for (let round = 0; round < 8 && !ok; round += 1) {
      await sleep(1200);
      const results = await Promise.all(devices.map(dev => dev.mirror.drain(15000)));
      await sleep(800);
      const [a, b, server] = [await localTransfers(devices[0]), await localTransfers(devices[1]), await serverTransfers(devices[0])];
      const key = list => JSON.stringify(list.map(t => [t.id, Boolean(t.reversedAt)]).sort());
      ok = results.every(r => r.ok) && key(a) === key(b) && key(a) === key(server);
    }
    const [a, b, server] = [await localTransfers(devices[0]), await localTransfers(devices[1]), await serverTransfers(devices[0])];
    console.log(`# FUZZ seed ${seed}: created=${counter} dropped(A,B)=${devices.map(d => d.dropped.length)} server=${server.length}`);
    const view = list => list.map(t => `${t.id}${t.reversedAt ? '~' : ''}`).sort().join();
    assert.equal(view(a), view(server), `device A and the server differ: A=${view(a)} server=${view(server)}`);
    assert.equal(view(b), view(server), `device B and the server differ: B=${view(b)} server=${view(server)}`);
    assert.ok(unreversed(server) <= SOURCE_QTY, `oversold: ${unreversed(server)} of ${SOURCE_QTY} accepted (${view(server)})`);
  });
}
