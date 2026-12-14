'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

test('first-sync choice: cloud empty uploads, device empty downloads, both merge; another account never inherits this device', async () => {
  const { chooseAdoption } = await import('../src/cloud/mirror.mjs');
  assert.equal(chooseAdoption({ plan: { local: 3, remote: 0 }, lastUid: null, uid: 'b' }), 'upload');
  assert.equal(chooseAdoption({ plan: { local: 0, remote: 5 }, lastUid: null, uid: 'b' }), 'replace-local');
  assert.equal(chooseAdoption({ plan: { local: 3, remote: 5 }, lastUid: 'b', uid: 'b' }), 'merge');
  for (const plan of [{ local: 3, remote: 0 }, { local: 3, remote: 5 }, { local: 0, remote: 0 }]) {
    assert.equal(chooseAdoption({ plan, lastUid: 'a', uid: 'b' }), 'replace-local', JSON.stringify(plan));
  }
});

test('sha256Hex matches node:crypto for ASCII, Japanese and block-boundary lengths', async () => {
  const { sha256Hex } = await import('../src/cloud/codec.mjs');
  for (const text of ['', 'abc', '幕張メッセ展示ホール1', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'あ'.repeat(500), 'event:' + '長い名前'.repeat(40)]) {
    assert.equal(sha256Hex(text), crypto.createHash('sha256').update(text).digest('hex'), text.slice(0, 20));
  }
});

test('long Japanese ids get a hashed document id, short ones stay readable, lone surrogates are unsyncable', async () => {
  const { docIdFor, encodedKeyFor } = await import('../src/cloud/mirror.mjs');
  const long = 'event:AKB48 69th Single:2026-11-21:' + '幕張メッセ展示ホール'.repeat(4);
  assert.ok(encodeURIComponent(long).length > 300);
  const id = docIdFor('events', long);
  assert.match(id, /^events:h~[0-9a-f]{64}$/);
  assert.equal(id, docIdFor('events', long), 'stable');
  assert.notEqual(id, docIdFor('events', long + 'x'));
  assert.equal(docIdFor('events', 'event:a:2026-11-21:x'), 'events:event%3Aa%3A2026-11-21%3Ax');
  assert.equal(encodedKeyFor('\ud800'), null);
});

test('receipt checks sync as per-order records and replace-local clears another account in the same settings transaction', async () => {
  const { explode, implode, recordId, validateRemotePayload, LOTTERY_RECEIPTS_PREFIX } = await import('../src/cloud/codec.mjs');
  const key = LOTTERY_RECEIPTS_PREFIX + 'akb48-69th';
  const r = (id, qty) => ({ id:'lottery-receipt-'+id, eventSlug:'akb48-69th', round:'第1販売 第5次',
    total:qty, rows:[{ date:'2027-01-31',venue:'online',memberName:'成員甲',part:1,privilege:'サイン',quantity:qty }] });
  const a=r('a'.repeat(16),2), b=r('b'.repeat(16),3);
  const alice={settings:[{key,value:[a]}, {key:'databaseRevision',value:1}]};
  const records=explode(alice);
  assert.equal(records.get(recordId('lotteryReceipts',a.id)).payload.total,2);
  assert.equal(validateRemotePayload('lotteryReceipts',a.id,a),null);
  assert.equal(validateRemotePayload('lotteryReceipts',a.id,{...a,id:b.id}),'key-mismatch');
  const replaced=implode(alice,new Map());
  assert.deepEqual(replaced.puts.settings.find(row=>row.key===key).value,[], 'A receipts must be cleared when B owns the empty cloud');
  const updated=implode(alice,new Map([[recordId('lotteryReceipts',b.id),{ns:'lotteryReceipts',key:b.id,payload:b}]]));
  assert.deepEqual(updated.puts.settings.find(row=>row.key===key).value,[b]);
  const roundTrip=explode({settings:[{key,value:[b]}]});
  assert.equal(roundTrip.get(recordId('lotteryReceipts',b.id)).payload.total,3);
});
