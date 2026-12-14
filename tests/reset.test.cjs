'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('full reset only targets owned storage keys, leaving unrelated site data', async () => {
  const { resetLocalStorageKeys } = await import('../src/services/reset.mjs');
  const keys = [
    'ticketly-lite-v1', 'ticketly-lite-v1-before-v05-reconcile',
    'ticketly:sales:selected-members:akb48-69th',
    'ticketly:sales:selected-members:another-event',
    'ticketly:lottery-planner:members:akb48-69th',
    'ticketly:lottery-planner:dates:akb48-69th',
    'unrelated:application', 'another-business:key',
  ];
  const storage = {
    length: keys.length,
    key(index) { return keys[index] ?? null; },
    removeItem() {},
  };
  assert.deepEqual(resetLocalStorageKeys(storage).sort(), keys.slice(0, 6).sort());
  assert.throws(() => resetLocalStorageKeys(null), /已停止清空/);
});
