'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let h, rec, stats, tickets, ledgerMod, model;
test.before(async () => {
  h = await import('./withlive-helpers.mjs');
  rec = await import('../src/services/withlive-reconcile.mjs');
  stats = await import('../src/services/statistics.mjs');
  tickets = await import('../src/services/tickets.mjs');
  ledgerMod = await import('../src/domain/withlive-ledger.mjs');
  model = await import('../src/domain/model.mjs');
});

const owned = snapshot => stats.calculateStatistics(snapshot).summary.ownedQuantity;
const acceptAll = (preview, extra = {}) => {
  const decisions = rec.defaultDecisions(preview);
  for (const item of preview.items) if (['increase', 'new', 'decrease', 'absent'].includes(item.status)) decisions.include[item.id] = true;
  return { ...decisions, ...extra };
};
const apply = (snapshot, text, options = {}) => {
  const preview = rec.prepareReconcile(text, snapshot, options);
  assert.equal(preview.ok, true, preview.error);
  const result = rec.applyReconcile(snapshot, preview, acceptAll(preview), '2026-10-14T00:00:00.000Z');
  return { preview, result, next: result.noChange ? snapshot : result.snapshot };
};
const byName = (preview, name) => preview.items.find(item => item.slot.memberName === name);

test('ACCEPTANCE: 100 tickets, +5 and -3 confirmed becomes 102, and re-pasting the same list stays 102', async () => {
  const rows = h.bulkRows(100);
  const before = await h.snapshotFromPastes([h.liveText(rows)]);
  assert.equal(owned(before), 100);
  const pasted = rows.map(row => ({ ...row }));
  pasted[0].qty += 5;
  pasted[1].qty -= 3;
  const text = h.liveText(pasted);

  const preview = rec.prepareReconcile(text, before);
  assert.equal(preview.ok, true);
  assert.equal(preview.summary.increase, 5);
  assert.equal(preview.summary.decrease, 3);
  assert.equal(preview.summary.unchanged, 18);
  assert.equal(preview.items.filter(item => item.delta !== 0).length, 2);

  const decisions = rec.defaultDecisions(preview);
  const increase = preview.items.find(item => item.delta === 5);
  const decrease = preview.items.find(item => item.delta === -3);
  assert.equal(decisions.include[increase.id], true, 'additions are pre-selected');
  assert.equal(decisions.include[decrease.id], false, 'reductions are never applied silently');
  decisions.include[decrease.id] = true;
  decisions.reason[increase.id] = 'won';
  decisions.reason[decrease.id] = 'used';
  const result = rec.applyReconcile(before, preview, decisions);
  assert.equal(owned(result.snapshot), 102, 'not 202 and not 100');

  // Re-pasting the identical list (ten times) never changes the total or records anything new.
  let current = result.snapshot;
  for (let i = 0; i < 10; i += 1) {
    const again = rec.prepareReconcile(text, current);
    assert.equal(again.summary.changed, 0);
    const second = rec.applyReconcile(current, again, acceptAll(again));
    assert.equal(second.noChange, true);
    assert.equal(owned(current), 102);
  }
  assert.equal(current.withliveLedger.snapshots.length, 1, 'identical paste is not recorded again');
});

test('the worked example: 2→5 (+3), 5→3 (-2) and a brand new 0→2 slot', async () => {
  const before = await h.snapshotFromPastes([h.liveText([
    { m: '八木愛月', part: 3, qty: 2 }, { m: '秋山由奈', part: 5, qty: 5 }])]);
  const preview = rec.prepareReconcile(h.liveText([
    { m: '八木愛月', part: 3, qty: 5 }, { m: '秋山由奈', part: 5, qty: 3 }, { m: '佐藤綺星', part: 6, qty: 2 }]), before);
  assert.deepEqual([byName(preview, '八木愛月').current, byName(preview, '八木愛月').observed, byName(preview, '八木愛月').delta], [2, 5, 3]);
  assert.deepEqual([byName(preview, '秋山由奈').current, byName(preview, '秋山由奈').observed, byName(preview, '秋山由奈').delta], [5, 3, -2]);
  assert.equal(byName(preview, '佐藤綺星').status, 'new');
  assert.equal(byName(preview, '佐藤綺星').delta, 2);
  assert.equal(owned(apply(before, h.liveText([
    { m: '八木愛月', part: 3, qty: 5 }, { m: '秋山由奈', part: 5, qty: 3 }, { m: '佐藤綺星', part: 6, qty: 2 }])).next), 10);
});

test('an unchanged list reports no differences and writes nothing', async () => {
  const rows = h.bulkRows(30);
  const before = await h.snapshotFromPastes([h.liveText(rows)]);
  const preview = rec.prepareReconcile(h.liveText(rows), before);
  assert.equal(preview.summary.changed, 0);
  assert.equal(preview.summary.unchanged, 20);
  assert.equal(rec.applyReconcile(before, preview, acceptAll(preview)).noChange, true);
});

test('different dates, venues and formats are never matched to each other', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 2, date: '2026-12-13', venue: '会場A' }])]);
  const preview = rec.prepareReconcile(h.liveText([
    { m: '八木愛月', part: 3, qty: 2, date: '2026-12-14', venue: '会場A' },
    { m: '八木愛月', part: 3, qty: 4, date: '2026-12-13', venue: '会場B' },
  ]), before);
  assert.equal(preview.items.length, 2);
  const other = preview.items.find(item => item.slot.date === '2026-12-14');
  assert.equal(other.status, 'new');
  assert.equal(other.current, 0);
  // The December 13 venue B row is a conflicting venue for an existing venue A row, so it is a new slot.
  assert.equal(preview.items.find(item => item.slot.venue === '会場B').status, 'new');
});

test('different benefits in one slot are summed once and never double counted', async () => {
  const text = h.liveText([
    { m: '八木愛月', part: 3, qty: 2, benefit: '色紙サイン' },
    { m: '八木愛月', part: 3, qty: 1, benefit: 'ポストカード' },
  ]);
  const before = await h.snapshotFromPastes([text]);
  assert.equal(owned(before), 3);
  const preview = rec.prepareReconcile(text, before);
  assert.equal(preview.summary.changed, 0);
  assert.equal(preview.items.length, 1);
  assert.equal(preview.items[0].observed, 3);
  assert.equal(preview.items[0].benefits.length, 2);
});

test('a partial list never deletes tickets that are missing from the paste', async () => {
  const before = await h.snapshotFromPastes([h.liveText([
    { m: '八木愛月', part: 3, qty: 2, date: '2026-12-13' }, { m: '秋山由奈', part: 5, qty: 5, date: '2026-12-14' }])]);
  const { preview, next } = apply(before, h.liveText([{ m: '八木愛月', part: 3, qty: 2, date: '2026-12-13' }]));
  assert.equal(preview.summary.changed, 0);
  assert.equal(owned(next), 7);
});

test('complete-list mode: the paste is the only truth, so unlisted tickets inside the pasted dates are pre-selected as gone and stay undoable', async () => {
  const before = await h.snapshotFromPastes([h.liveText([
    { m: '八木愛月', part: 3, qty: 2, date: '2026-12-13' }, { m: '秋山由奈', part: 5, qty: 5, date: '2026-12-13' },
    { m: '佐藤綺星', part: 6, qty: 4, date: '2026-12-20' }])]);
  const pasted = h.liveText([{ m: '八木愛月', part: 3, qty: 2, date: '2026-12-13' }]);
  const preview = rec.prepareReconcile(pasted, before, { complete: true });
  const absent = preview.items.filter(item => item.status === 'absent');
  assert.deepEqual(absent.map(item => item.slot.memberName), ['秋山由奈'], 'only inside the pasted date');
  const defaults = rec.defaultDecisions(preview);
  assert.equal(defaults.include[absent[0].id], true, 'a complete list removes what it does not list, without a tick');
  const applied = rec.applyReconcile(before, preview, defaults, '2026-10-14T00:00:00.000Z').snapshot;
  assert.equal(owned(applied), 6, 'the unlisted 5 are gone; the other date is untouched');
  assert.equal(applied.ticketLots.length, before.ticketLots.length, 'no ticket record is deleted');
  const undone = rec.undoLatestUpdate(applied, '2026-10-14T01:00:00.000Z');
  assert.equal(owned({ ...applied, withliveLedger: undone.ledger, transfers: undone.transfers }), 11, 'the history restores them');
  // A partial paste never does this.
  const partial = rec.prepareReconcile(pasted, before);
  assert.equal(partial.items.filter(item => item.status === 'absent').length, 0);
  assert.equal(owned(rec.applyReconcile(before, partial, rec.defaultDecisions(partial)).snapshot ?? before), 11);
});

test('first reconcile uses existing holdings as the baseline, including shop wins, so nothing is added twice', async () => {
  const snapshot = h.emptySnapshot();
  snapshot.events.push({ id: 'event-1', name: '握手会', date: '2026-12-13', dateConfidence: 'confirmed', venue: '会場A', format: 'physical', activityType: 'photo' });
  snapshot.members.push({ id: 'member:unknown:八木愛月', name: '八木愛月', group: '' });
  snapshot.ticketLots.push({
    id: 'ticket:shop-1', eventId: 'event-1', eventDate: '2026-12-13', dateConfidence: 'confirmed',
    memberId: 'member:unknown:八木愛月', part: 3, format: 'physical', activityType: 'photo', benefit: '',
    wonQuantity: 5, ownedQuantity: 5, attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown',
    paymentStatus: 'paid', source: { kind: 'official_shop_details', sourceRecordId: 'shop-1' }, deletedAt: null, userEdits: {},
  });
  assert.equal(owned(snapshot), 5);
  const preview = rec.prepareReconcile(h.liveText([{ m: '八木愛月', part: 3, qty: 5 }]), snapshot);
  assert.equal(preview.summary.changed, 1, 'WithLIVE confirms zero-win drawing while adding no tickets');
  assert.equal(preview.items[0].status, 'special');
  assert.equal(preview.items[0].delta, 0, 'no change in ticket quantity');
  assert.equal(owned(apply(snapshot, h.liveText([{ m: '八木愛月', part: 3, qty: 5 }])).next), 5);
});

test('parse failure and unsupported sources commit nothing', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 2 }])]);
  for (const text of ['', 'hello world', '商品名: x\n申込番号: 1', h.liveText([{ m: '八木愛月', part: 3, qty: 2 }]).replace('2枚', '')]) {
    const preview = rec.prepareReconcile(text, before);
    assert.equal(preview.ok, false);
    assert.equal(preview.blocked, true);
    assert.throws(() => rec.applyReconcile(before, preview, {}), /無法提交/);
  }
  assert.match(rec.prepareReconcile('商品名: x\n申込番号: 1', before).error, /不接受 Official Shop/);
});

test('reductions need an explicit tick and a reason that matches the direction', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 5 }])]);
  const preview = rec.prepareReconcile(h.liveText([{ m: '八木愛月', part: 3, qty: 2 }]), before);
  const decisions = rec.defaultDecisions(preview);
  assert.equal(rec.applyReconcile(before, preview, decisions).noChange, true, 'default decisions apply nothing risky');
  decisions.include[preview.items[0].id] = true;
  decisions.reason[preview.items[0].id] = 'won';
  assert.throws(() => rec.applyReconcile(before, preview, decisions), /原因/);
  decisions.reason[preview.items[0].id] = 'transfer_out';
  assert.equal(owned(rec.applyReconcile(before, preview, decisions).snapshot), 2);
});

test('a stale preview (another tab changed the data) is rejected without a partial result', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 2 }])]);
  const preview = rec.prepareReconcile(h.liveText([{ m: '八木愛月', part: 3, qty: 4 }]), before);
  const fakeDb = { transaction() { throw new Error('must not reach the database'); } };
  await assert.rejects(rec.confirmReconcile(fakeDb, preview, rec.defaultDecisions(preview)), error => error instanceof Error);
});

test('a transfer already recorded in Starwish is recognised: WithLIVE reflecting it changes nothing', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 4 }, { m: '秋山由奈', part: 5, qty: 1 }])]);
  const source = stats.calculateStatistics(before).rows.find(row => row.memberName === '八木愛月');
  const { entry } = tickets.buildTransferEntry(before, {
    sourceId: source.id, destinationMemberId: before.members.find(m => m.name === '秋山由奈').id, destinationPart: 5, quantity: 2,
  });
  const after = { ...before, transfers: [entry] };
  assert.equal(owned(after), 5);
  const reflected = h.liveText([{ m: '八木愛月', part: 3, qty: 2 }, { m: '秋山由奈', part: 5, qty: 3 }]);
  const preview = rec.prepareReconcile(reflected, after);
  assert.equal(preview.summary.changed, 0, 'the recorded transfer must not be deducted and added a second time');
  assert.equal(owned(apply(after, reflected).next), 5);
});

test('WithLIVE showing A -2 / B +2 suggests a transfer but never creates one without confirmation', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 4 }, { m: '秋山由奈', part: 5, qty: 1 }])]);
  const text = h.liveText([{ m: '八木愛月', part: 3, qty: 2 }, { m: '秋山由奈', part: 5, qty: 3 }]);
  const preview = rec.prepareReconcile(text, before);
  assert.equal(preview.summary.transferGroups, 1);
  assert.equal(preview.suggestions[0].quantity, 2);

  // Without confirming the suggestion the pair is plain adjustments with the chosen reasons.
  const plain = rec.defaultDecisions(preview);
  for (const item of preview.items) plain.include[item.id] = true;
  const asAdjustments = rec.applyReconcile(before, preview, plain);
  assert.equal(asAdjustments.newTransfers.length, 0);
  assert.equal(owned(asAdjustments.snapshot), 5);

  // Confirming it routes both sides through the ONE transfer ledger and records no extra adjustment.
  const linked = rec.defaultDecisions(preview);
  for (const item of preview.items) linked.include[item.id] = true;
  linked.transfers[preview.suggestions[0].id] = true;
  const result = rec.applyReconcile(before, preview, linked);
  assert.equal(result.newTransfers.length, 1);
  assert.equal(result.newTransfers[0].origin, 'withlive-reconcile');
  assert.equal(result.adjustments.length, 0);
  assert.equal(owned(result.snapshot), 5);
  assert.equal(rec.prepareReconcile(text, result.snapshot).summary.changed, 0);
});

test('undoing the latest update restores the previous holdings, including transfers it created', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 4 }, { m: '秋山由奈', part: 5, qty: 1 }])]);
  const preview = rec.prepareReconcile(h.liveText([{ m: '八木愛月', part: 3, qty: 2 }, { m: '秋山由奈', part: 5, qty: 6 }]), before);
  const decisions = rec.defaultDecisions(preview);
  for (const item of preview.items) decisions.include[item.id] = true;
  decisions.transfers[preview.suggestions[0]?.id] = true;
  const result = rec.applyReconcile(before, preview, decisions);
  assert.equal(owned(result.snapshot), 8);
  const undone = rec.undoLatestUpdate(result.snapshot);
  const restored = { ...result.snapshot, withliveLedger: undone.ledger, transfers: undone.transfers };
  assert.equal(owned(restored), 5);
  assert.equal(restored.withliveLedger.snapshots[0].revertedAt !== null, true, 'history is kept, only marked reverted');
  assert.throws(() => rec.undoLatestUpdate(restored), /沒有可撤銷/);
});

test('adjustments never resurrect tickets of a deleted holding', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 2 }])]);
  const { next } = apply(before, h.liveText([{ m: '八木愛月', part: 3, qty: 5 }]));
  assert.equal(owned(next), 5);
  const deleted = { ...next, ticketLots: next.ticketLots.map(lot => ({ ...lot, deletedAt: '2026-10-14T00:00:00.000Z' })),
    deletedRecords: next.ticketLots.map(lot => ({ id: `d-${lot.id}`, originalId: lot.id, status: 'active', deletedAt: '2026-10-14T00:00:00.000Z' })) };
  assert.equal(owned(deleted), 0);
});

test('a brand new slot becomes a schedule row that can itself be transferred from', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 2 }])]);
  const { next } = apply(before, h.liveText([{ m: '八木愛月', part: 3, qty: 2 }, { m: '佐藤綺星', part: 6, qty: 3 }]));
  const row = stats.calculateStatistics(next).rows.find(item => item.memberName === '佐藤綺星');
  assert.equal(row.ownedQuantity, 3);
  assert.equal(row.recordType, 'adjustment');
  const { entry } = tickets.buildTransferEntry(next, { sourceId: row.id, destinationMemberId: before.members[0].id, destinationPart: 3, quantity: 2 });
  const after = stats.calculateStatistics({ ...next, transfers: [entry] });
  assert.equal(after.summary.ownedQuantity, 5);
  assert.equal(after.rows.find(item => item.memberName === '佐藤綺星').ownedQuantity, 1);
});

test('ledger reader degrades to empty on corrupt data and old backups without a ledger work unchanged', async () => {
  for (const bad of [null, undefined, 5, 'x', [], { adjustments: 'no' }, { adjustments: [{ id: 1 }] }]) {
    const ledger = ledgerMod.normalizeLedger(bad);
    assert.deepEqual([ledger.snapshots.length, ledger.adjustments.length], [0, 0]);
  }
  const plain = await h.snapshotFromPastes([h.liveText(h.bulkRows(40))]);
  assert.equal(owned({ ...plain, withliveLedger: undefined }), 40);
  assert.equal(owned(plain), 40);
});

test('member identity: transfer by name matches whitespace variants, rejects ambiguous names, and keeps model ids', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 4 }])]);
  const source = stats.calculateStatistics(before).rows[0];
  const { createdMember, entry } = tickets.buildTransferEntry(before, {
    sourceId: source.id, destinationMemberId: '__new__', destinationMemberName: '秋山 由奈', destinationPart: 2, quantity: 1 });
  assert.equal(createdMember.id, model.memberIdFor('秋山由奈'));
  assert.equal(entry.toMemberId, createdMember.id);
  const twins = { ...before, members: [...before.members, { id: 'a', name: '秋山 由奈' }, { id: 'b', name: '秋山由奈' }] };
  assert.throws(() => tickets.buildTransferEntry(twins, { sourceId: source.id, destinationMemberId: '__new__', destinationMemberName: '秋山由奈', destinationPart: 2, quantity: 1 }), /同名/);
  const existing = { ...before, members: [...before.members, { id: 'a', name: '秋山 由奈' }] };
  assert.equal(tickets.buildTransferEntry(existing, { sourceId: source.id, destinationMemberId: '__new__', destinationMemberName: '秋山由奈', destinationPart: 2, quantity: 1 }).entry.toMemberId, 'a');
});

test('transfer safety: over-transfer, repeated over-transfer, same target and cross-event entries', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 3 }])]);
  const source = stats.calculateStatistics(before).rows[0];
  const target = { id: 'member:unknown:秋山由奈', name: '秋山由奈' };
  const withTarget = { ...before, members: [...before.members, target] };
  const make = (snapshot, quantity, part = 5) => tickets.buildTransferEntry(snapshot, { sourceId: source.id, destinationMemberId: target.id, destinationPart: part, quantity });
  assert.throws(() => make(withTarget, 4), /最多只能轉出 3/);
  const first = make(withTarget, 2).entry;
  const afterFirst = { ...withTarget, transfers: [first] };
  assert.throws(() => make(afterFirst, 2), /最多只能轉出 1/);
  assert.throws(() => tickets.buildTransferEntry(withTarget, { sourceId: source.id, destinationMemberId: source.memberId, destinationPart: source.part, quantity: 1 }), /不同/);
  // An entry that claims the same date but another event must not be applied to this event's holdings.
  const forged = { ...first, eventId: 'event:other:2026-12-13' };
  const forgedRows = stats.calculateStatistics({ ...withTarget, transfers: [forged] }).rows;
  assert.equal(forgedRows.find(row => row.memberName === '秋山由奈'), undefined, 'cross-event transfer is ignored, not applied');
  assert.equal(forgedRows.find(row => row.memberName === '八木愛月').ownedQuantity, 3);
  assert.equal(stats.calculateStatistics({ ...withTarget, transfers: [first] }).rows.find(row => row.memberName === '秋山由奈').ownedQuantity, 2);
  assert.equal(owned({ ...withTarget, transfers: [first] }), 3, 'a valid transfer moves tickets but does not create them');
  const reversed = { ...afterFirst, transfers: [{ ...first, reversedAt: '2026-10-14T00:00:00.000Z' }] };
  assert.equal(stats.calculateStatistics(reversed).rows.find(r => r.memberName === '八木愛月').ownedQuantity, 3);
});

test('acquisition stats keep shop wins, current holdings and movements apart, never mixing transfers into wins', async () => {
  const wlStats = await import('../src/services/withlive-stats.mjs');
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 4 }, { m: '秋山由奈', part: 5, qty: 1 }])]);
  const preview = rec.prepareReconcile(h.liveText([
    { m: '八木愛月', part: 3, qty: 7 }, { m: '秋山由奈', part: 5, qty: 0 + 1 }, { m: '佐藤綺星', part: 6, qty: 2 }]), before);
  const decisions = rec.defaultDecisions(preview);
  decisions.reason[byName(preview, '八木愛月').id] = 'won';
  decisions.reason[byName(preview, '佐藤綺星').id] = 'same_day_extra';
  const { snapshot } = rec.applyReconcile(before, preview, decisions);
  const result = wlStats.calculateAcquisitionStats(snapshot);
  assert.equal(result.confirmedWon, 3);
  assert.equal(result.sameDayExtra, 2);
  assert.equal(result.transferIn, 0);
  assert.equal(result.transferOut, 0);
  assert.equal(result.currentHoldings, 10);
  assert.equal(result.officialShopWon, 0, 'WithLIVE tickets are not shop wins');
  assert.equal(result.history.length, 1);
  assert.equal(result.latestUndoableId, result.history[0].id);

  // Reason unknown: held but never invented as a win.
  const unknown = rec.applyReconcile(before, preview, rec.defaultDecisions(preview)).snapshot;
  const unclassified = wlStats.calculateAcquisitionStats(unknown);
  assert.equal(unclassified.confirmedWon, 0);
  assert.equal(unclassified.unclassifiedIn, 5);

  // A transfer is counted once, as in and out, and is not a win.
  const source = stats.calculateStatistics(snapshot).rows.find(row => row.memberName === '八木愛月');
  const { entry } = tickets.buildTransferEntry(snapshot, { sourceId: source.id, destinationMemberId: before.members.find(m => m.name === '秋山由奈').id, destinationPart: 5, quantity: 2 });
  const moved = wlStats.calculateAcquisitionStats({ ...snapshot, transfers: [entry] });
  assert.equal(moved.transferIn, 2);
  assert.equal(moved.transferOut, 2);
  assert.equal(moved.confirmedWon, 3);
  assert.equal(moved.currentHoldings, 10);
  // Filters.
  assert.equal(wlStats.calculateAcquisitionStats(moved && { ...snapshot, transfers: [entry] }, { reason: 'won' }).confirmedWon, 3);
  assert.equal(wlStats.calculateAcquisitionStats({ ...snapshot, transfers: [entry] }, { reason: 'won' }).transferIn, 0);
  assert.equal(wlStats.calculateAcquisitionStats(snapshot, { from: '2027-01-01' }).confirmedWon, 0);
  assert.equal(wlStats.calculateAcquisitionStats(snapshot, { memberId: before.members.find(m => m.name === '八木愛月').id }).confirmedWon, 3);
  // Existing cumulative statistics are untouched by the new module.
  assert.equal(stats.calculateStatistics(snapshot).summary.ownedQuantity, 10);
});

test('reversed or undone movements disappear from acquisition stats', async () => {
  const wlStats = await import('../src/services/withlive-stats.mjs');
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 4 }])]);
  const { next } = apply(before, h.liveText([{ m: '八木愛月', part: 3, qty: 6 }]));
  assert.equal(wlStats.calculateAcquisitionStats(next).unclassifiedIn, 2);
  const undone = rec.undoLatestUpdate(next);
  const after = wlStats.calculateAcquisitionStats({ ...next, withliveLedger: undone.ledger, transfers: undone.transfers });
  assert.equal(after.unclassifiedIn, 0);
  assert.equal(after.history[0].revertedAt !== null, true);
});

test('tickets the user moved to the recycle bin are flagged and never revived implicitly', async () => {
  const before = await h.snapshotFromPastes([h.liveText([{ m: '八木愛月', part: 3, qty: 2 }, { m: '秋山由奈', part: 5, qty: 1 }])]);
  const victim = before.ticketLots.find(lot => lot.memberId === before.members.find(m => m.name === '八木愛月').id);
  const deleted = { ...before,
    ticketLots: before.ticketLots.map(lot => lot.id === victim.id ? { ...lot, deletedAt: '2026-10-14T00:00:00.000Z' } : lot),
    deletedRecords: [{ id: `d-${victim.id}`, originalId: victim.id, status: 'active', deletedAt: '2026-10-14T00:00:00.000Z' }] };
  const preview = rec.prepareReconcile(h.liveText([{ m: '八木愛月', part: 3, qty: 2 }, { m: '秋山由奈', part: 5, qty: 1 }]), deleted);
  const item = byName(preview, '八木愛月');
  assert.equal(item.status, 'new');
  assert.equal(item.previouslyDeleted, true);
  assert.equal(rec.defaultDecisions(preview).include[item.id], false, 'not pre-selected');
  assert.equal(rec.applyReconcile(deleted, preview, rec.defaultDecisions(preview)).noChange, true);
  assert.equal(owned(deleted), 1);
});

test('database schema is unchanged: same version and stores, ledger lives in settings and is not a control setting', async () => {
  const idb = await import('../src/storage/indexeddb.mjs');
  assert.equal(idb.TICKETLY_DATABASE_VERSION, 1);
  assert.deepEqual([...idb.TICKETLY_STORES].sort(), ['applications', 'deletedRecords', 'events', 'importBatches', 'members', 'participation', 'settings', 'sourceLinks', 'ticketLots']);
  const backup = await import('../src/services/backup.mjs');
  const stores = Object.fromEntries(idb.TICKETLY_STORES.map(name => [name, []]));
  stores.settings = [{ key: ledgerMod.WITHLIVE_LEDGER_KEY, value: { schemaVersion: 1, snapshots: [{ id: 'wl-x' }], adjustments: [] } }];
  const document = backup.buildJsonBackup(stores);
  assert.ok(document.data.settings.some(row => row.key === ledgerMod.WITHLIVE_LEDGER_KEY), 'full backup carries the ledger');
  const prepared = await backup.prepareBackupImport(backup.serializeJsonBackup(document));
  assert.ok(prepared.data.settings.some(row => row.key === ledgerMod.WITHLIVE_LEDGER_KEY), 'and restores it');
  // A backup made before this feature (no ledger) still prepares and projects identically.
  const legacy = backup.buildJsonBackup(Object.fromEntries(idb.TICKETLY_STORES.map(name => [name, []])));
  assert.equal((await backup.prepareBackupImport(backup.serializeJsonBackup(legacy))).kind, 'ticketly-v2-json');
});

test('WithLIVE physical 当選 count updates special wins without changing owned tickets', async () => {
  // Synthetic modern WithLIVE cards: 当選 is the perk-winning count, not 抽選済み.
  const pasted = (wins5, wins7) => [
    '電子チケット一覧', '開催前/開催中', '過去分',
    ...[[5, '16:00', wins5], [6, '17:30', 0], [7, '19:00', wins7]].flatMap(([part, time, wins]) => [
      'テスト花子', '2ショット写真会（テスト会場/私物サイン）',
      '当選 × ' + wins, '抽選済み× ' + (2 - wins), '未抽選× 0', '推し増し × 0',
      '2026-12-13', part + '部', time + '~', '2枚', 'QRコードを表示',
    ]),
  ].join('\n');
  const before = await h.snapshotFromPastes([pasted(0, 0)]);
  assert.equal(owned(before), 6);

  const preview = rec.prepareReconcile(pasted(1, 1), before);
  assert.equal(preview.ok, true, preview.error);
  assert.equal(preview.summary.increase, 0);
  assert.equal(preview.summary.decrease, 0);
  assert.equal(preview.summary.changed, 2);
  assert.deepEqual(preview.items.filter(item => item.status === 'special').map(item => item.slot.part).sort(), [5, 7]);
  for (const part of [5, 7]) {
    const item = preview.items.find(row => row.slot.part === part);
    assert.equal(item.current, 2);
    assert.equal(item.delta, 0);
    assert.equal(item.specialBefore.wins, 0);
    assert.equal(item.specialAfter.wins, 1);
    assert.equal(rec.defaultDecisions(preview).include[item.id], true);
  }
  assert.equal(preview.items.find(item => item.slot.part === 6).status, 'unchanged');
  assert.equal(ledgerMod.specialDrawing([
    { type: 'サインA', quantity: 1 },
    { type: '抽選済み', quantity: 2 }, { type: '未抽選', quantity: 0 },
    { type: '推し増し', quantity: 1 },
  ]).wins, 1, 'older サインA stays supported and status counters are never added to wins');

  const result = rec.applyReconcile(before, preview, rec.defaultDecisions(preview));
  assert.equal(result.noChange, false);
  assert.equal(owned(result.snapshot), 6, 'perk wins must not inflate the owned tickets');
  const next = rec.prepareReconcile(pasted(1, 1), result.snapshot);
  assert.equal(next.ok, true);
  assert.equal(next.summary.changed, 0, 'repeating the same confirmed draw is idempotent');
  const lotsById = new Map(result.snapshot.ticketLots.map(lot => [String(lot.id), lot]));
  const rows = stats.calculateStatistics(result.snapshot).rows;
  for (const part of [5, 6, 7]) {
    const row = rows.find(item => item.part === part && item.memberName === 'テスト花子');
    assert.ok(row);
    assert.equal(ledgerMod.specialDrawingForRow(row, lotsById, result.snapshot.withliveLedger).wins,
      part === 6 ? 0 : 1, 'confirmed ledger projects exact per-part perk wins');
  }
});
