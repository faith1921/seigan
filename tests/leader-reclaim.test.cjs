'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const src = fs.readFileSync('src/cloud/controller.mjs', 'utf8');

test('a follower pings the lock holder and only steals the lock when nobody answers', () => {
  assert.match(src, /leader-ping/);
  assert.match(src, /leader-alive/);
  assert.match(src, /reclaimIfLeaderGone\(next, mine\)/);
  const reclaim = src.slice(src.indexOf('async function reclaimIfLeaderGone'), src.indexOf('function demoteStolenLeader'));
  assert.match(reclaim, /if \(alive \|\| stale\(mine\) \|\| leader \|\| leaderRelease\) return;/, 'never steals from a live leader or when already leading');
  assert.match(reclaim, /\{ steal: true \}/);
});

test('a leader that lost its lock stops syncing instead of running beside the new leader', () => {
  assert.match(src, /error\?\.name === 'AbortError'\) demoteStolenLeader\(next, mine\)/);
  const demote = src.slice(src.indexOf('function demoteStolenLeader'), src.indexOf('function startLeaderRun'));
  assert.match(demote, /mirror\.stop\(\)/);
  assert.match(demote, /epoch \+= 1/);
});

test('only a page that currently holds the lock answers pings', () => {
  assert.match(src, /'leader-ping' && leaderRelease\) channel\.postMessage\(\{ type: 'leader-alive' \}\)/);
});

test('a queued takeover never starts a run after this page stopped its own mirror, and a demoted page queues again', () => {
  const queue = src.slice(src.indexOf('function queueTakeover'), src.indexOf('async function reclaimIfLeaderGone'));
  assert.match(queue, /const queuedEpoch = epoch;/);
  assert.match(queue, /if \(stale\(mine\) \|\| epoch !== queuedEpoch\) \{ release\(\); return; \}/);
  const demote = src.slice(src.indexOf('function demoteStolenLeader'), src.indexOf('function startLeaderRun'));
  assert.match(demote, /queueTakeover\(next, mine\)/);
});
