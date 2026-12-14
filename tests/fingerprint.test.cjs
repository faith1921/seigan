'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let fingerprint = {};
test.before(async () => {
  fingerprint = await import('../src/utils/fingerprint.mjs').catch(() => ({}));
});

test('stable FNV-1a fingerprint uses UTF-8 and fixed 64-bit vectors', () => {
  assert.equal(typeof fingerprint.hashText, 'function', 'shared fingerprint helper must be available');
  assert.equal(fingerprint.hashText(''), 'cbf29ce484222325');
  assert.equal(fingerprint.hashText('hello'), 'a430d84680aabd0b');
  assert.equal(fingerprint.hashText('秋山由奈'), '565f4d607de770b9');
});
