'use strict';
// Acquisition statistics lifecycle: first import, legacy data without a ledger (the 494-ticket case), reconcile,
// transfers, usage, undo, Official Shop overlap, backup restore, physical vs online. Synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');
let fx, W, backup, ledgerMod, stats;
test.before(async () => {
  fx = await import('./withlive-fixtures.mjs');
  ({ World: W } = await import('./withlive-world.mjs'));
  backup = await import('../src/services/backup.mjs');
  ledgerMod = await import('../src/domain/withlive-ledger.mjs');
  stats = await import('../src/services/withlive-stats.mjs');
});

const D = '2027-02-06', DO = '2027-02-07';
const A = 'テスト花子', B = 'テスト美咲';
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const plain = value => JSON.parse(JSON.stringify(value));
/** Everything that must be identical across restore/replay (no timestamps or ids of history rows). */
const figures = acq => plain({
  officialShopWon: acq.officialShopWon, currentHoldings: acq.currentHoldings, historicalBase: acq.historicalBase, shopBacked: acq.shopBacked,
  withliveAcquired: acq.withliveAcquired, withliveEstimatedOriginal: acq.withliveEstimatedOriginal,
  withlivePushTickets: acq.withlivePushTickets, specialWins: acq.specialWins, specialDrawPending: acq.specialDrawPending, specialDrawCompleted: acq.specialDrawCompleted,
  baselineTotal: acq.baselineTotal, usedQuantity: acq.usedQuantity, remainingQuantity: acq.remainingQuantity, unknownAttendance: acq.unknownAttendance,
  confirmedWon: acq.confirmedWon, sameDayExtra: acq.sameDayExtra, transferIn: acq.transferIn, transferOut: acq.transferOut, used: acq.used,
  unclassifiedIn: acq.unclassifiedIn, unclassifiedOut: acq.unclassifiedOut, otherIn: acq.otherIn, otherOut: acq.otherOut, adjustmentNet: acq.adjustmentNet,
  unexplained: acq.unexplained, byFormat: acq.byFormat, slots: acq.slots, byMember: acq.byMember, byDate: acq.byDate,
  movements: acq.movements.map(({ createdAt, snapshotId, id, ...rest }) => rest),
});
const assertConsistent = (acq, label = '') => {
  assert.equal(acq.unexplained, 0, `${label} nothing falls outside baseline + confirmed changes`);
  assert.equal(acq.baselineTotal + acq.adjustmentNet, acq.currentHoldings, `${label} total = baseline + confirmed net`);
  assert.equal(sum(acq.slots, 'owned'), acq.currentHoldings, `${label} per-slot table adds up`);
  assert.equal(sum(acq.byMember, 'owned'), acq.currentHoldings, `${label} per-member table adds up`);
  assert.equal(sum(acq.byDate, 'owned'), acq.currentHoldings, `${label} per-date table adds up`);
  assert.equal(acq.usedQuantity + acq.remainingQuantity + acq.unknownAttendance, acq.currentHoldings, `${label} used + remaining (+unknown) = total`);
};

async function legacy494() {
  // What the previous version stored: tickets only, no WithLIVE ledger, no transfers.
  const w = new W();
  await w.normalImport(fx.physicalList(fx.manyRows(494)), 'withlive_physical');
  assert.equal(w.snapshot.withliveLedger, null);
  return w;
}

test('E1 legacy 494 tickets with no ledger: statistics exist immediately and the total stays 494', async () => {
  const w = await legacy494();
  const before = plain(w.snapshot);
  const acq = w.acquisition();
  assert.equal(w.total(), 494);
  assert.equal(acq.currentHoldings, 494);
  assert.equal(acq.historicalBase, 494, 'every imported ticket is a history baseline, reason unconfirmed');
  assert.equal(acq.withliveAcquired, 494, 'initial WithLIVE import immediately contributes to acquisition statistics');
  assert.equal(acq.withliveEstimatedOriginal, 494, 'no known 推し増し means up to 494 inferred original acquisitions');
  assert.equal(acq.specialWins, 0, 'historical ticket totals must never become unproven special wins');
  assert.equal(acq.shopBacked, 0);
  assert.equal(acq.officialShopWon, 0);
  assert.equal(acq.confirmedWon, 0, 'imported holdings are never auto-labelled as wins');
  assert.equal(acq.adjustmentNet, 0);
  assert.equal(acq.movements.length, 0, 'history is not a new-ticket event');
  assert.equal(acq.slots.length, 20);
  assert.equal(sum(acq.slots, 'historicalBase'), 494);
  assertConsistent(acq);
  assert.deepEqual(plain(w.snapshot), before, 'deriving statistics writes nothing: no lots changed, no ledger created');
  assert.equal(w.snapshot.ticketLots.length, 20);
});

test('E1b the derivation is idempotent: repeated calculation, reload and a second "backfill" give identical figures', async () => {
  const w = await legacy494();
  const first = figures(w.acquisition());
  for (let i = 0; i < 5; i += 1) assert.deepEqual(figures(w.acquisition()), first);
  const reloaded = new W();
  reloaded.restore(plain(w.snapshot));
  assert.deepEqual(figures(reloaded.acquisition()), first);
});

test('E1c every historical ticket is counted per member, per date and per part even with no ledger entry at all', async () => {
  const w = await legacy494();
  const acq = w.acquisition();
  const slot = acq.slots.find(row => row.memberName === 'テスト遥' || row.memberName === 'テストあ子') || acq.slots[0];
  assert.ok(slot.part >= 1 && slot.date === D);
  const bySlot = Object.fromEntries(acq.slots.map(row => [`${row.memberName}|${row.part}`, row.owned]));
  for (const row of w.rows()) assert.equal(bySlot[`${row.memberName}|${row.part}`], row.ownedQuantity);
  const filtered = w.acquisition({ memberId: acq.byMember[0].memberId });
  assert.equal(filtered.currentHoldings, acq.byMember[0].owned);
  assert.equal(filtered.historicalBase, acq.byMember[0].owned);
});

test('E2 pasting the same data 10 more times changes neither holdings nor statistics', async () => {
  const w = await legacy494();
  const first = figures(w.acquisition());
  for (let i = 0; i < 10; i += 1) await w.normalImport(fx.physicalList(fx.manyRows(494)), 'withlive_physical');
  assert.equal(w.total(), 494);
  assert.deepEqual(figures(w.acquisition()), first);
  for (let i = 0; i < 3; i += 1) {
    const r = w.reconcile(fx.physicalList(fx.manyRows(494)));
    assert.equal(r.applied, false, 'an identical list reconciles to nothing');
  }
  assert.deepEqual(figures(w.acquisition()), first);
});

test('E3/E4 initial 100 -> reconcile 102 gives +2 and 102; the same 102 again adds nothing', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.manyRows(100)), 'withlive_physical');
  const base = w.acquisition();
  assert.equal(base.historicalBase, 100);
  const rows = fx.manyRows(100);
  rows[0] = { ...rows[0], qty: rows[0].qty + 2 };
  const first = w.reconcile(fx.physicalList(rows), { reasons: {} });
  assert.equal(first.applied, true);
  const acq = w.acquisition();
  assert.equal(w.total(), 102);
  assert.equal(acq.currentHoldings, 102);
  assert.equal(acq.historicalBase, 100, 'the history baseline does not move');
  assert.equal(acq.withliveAcquired, 100);
  assert.equal(acq.specialWins, 0, 'unclassified change cannot become a guessed special win');
  assert.equal(acq.adjustmentNet, 2);
  assert.equal(acq.unclassifiedIn, 2, 'no reason given: kept as unconfirmed, never guessed');
  assert.equal(acq.confirmedWon, 0);
  assertConsistent(acq);
  const again = w.reconcile(fx.physicalList(rows));
  assert.equal(again.applied, false);
  const after = w.acquisition();
  assert.equal(after.movements.length, acq.movements.length);
  assert.equal(w.total(), 102);
  assert.deepEqual(figures(after), figures(acq));
});

test('E5 a confirmed win of +5 after the reconcile raises confirmed wins by exactly 5 and nothing else', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.manyRows(100)), 'withlive_physical');
  const rows = fx.manyRows(100);
  rows[1] = { ...rows[1], qty: rows[1].qty + 5 };
  const memberName = rows[1].m;
  assert.equal(w.reconcile(fx.physicalList(rows), { reasons: { [memberName]: 'won' } }).applied, true);
  const acq = w.acquisition();
  assert.equal(acq.confirmedWon, 5);
  assert.equal(acq.specialWins, 0, 'confirming new tickets does not itself award a sign prize');
  assert.equal(acq.currentHoldings, 105);
  assert.equal(acq.historicalBase, 100);
  assert.equal(acq.officialShopWon, 0, 'a WithLIVE-confirmed win is not an Official Shop win');
  assertConsistent(acq);
  const won = w.acquisition({ reason: 'won' });
  assert.equal(won.confirmedWon, 5);
});

test('E6 transferring 3 tickets records 3 out and 3 in, adds no win and keeps the total', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 10, date: D }, { m: B, part: 2, qty: 4, date: D }]), 'withlive_physical');
  const before = w.acquisition();
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 3 });
  const acq = w.acquisition();
  assert.equal(acq.transferIn, 3);
  assert.equal(acq.transferOut, 3);
  assert.equal(acq.confirmedWon, before.confirmedWon);
  assert.equal(acq.currentHoldings, before.currentHoldings);
  assert.equal(acq.specialWins, before.specialWins, 'transfer does not generate another sign prize');
  assert.equal(acq.historicalBase, before.historicalBase, 'transferred tickets stay in the origin baseline, never create a new baseline');
  assert.equal(acq.adjustmentNet, 0);
  assertConsistent(acq, 'after transfer');
  assert.equal(w.owned(D, A, 1), 7);
  assert.equal(w.owned(D, B, 2), 7);
  const memberIn = acq.movements.filter(row => row.reason === 'transfer_in');
  assert.equal(sum(memberIn, 'delta'), 3);
});

test('E6b reversing the transfer removes both sides again', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 10, date: D }, { m: B, part: 2, qty: 4, date: D }]), 'withlive_physical');
  const base = figures(w.acquisition());
  const entry = w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 3 });
  w.reverseTransfer(entry.id);
  assert.deepEqual(figures(w.acquisition()), base);
});

test('E7 attended events keep their history and count as used; remaining is the rest', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([
    { m: A, part: 1, qty: 6, date: D, used: true },
    { m: B, part: 2, qty: 4, date: D },
  ]), 'withlive_physical');
  const acq = w.acquisition();
  assert.equal(acq.currentHoldings, 10, 'attended tickets stay in the historical total');
  assert.equal(acq.usedQuantity, 6);
  assert.equal(acq.remainingQuantity, 4, '"remaining" never includes attended tickets');
  assert.equal(acq.historicalBase, 10);
  assertConsistent(acq);
  const a = acq.slots.find(row => row.memberName === A);
  assert.equal(a.owned, 6); assert.equal(a.attended, 6); assert.equal(a.remaining, 0);
});

test('E8 undoing a reconcile restores every figure exactly', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.manyRows(100)), 'withlive_physical');
  const before = figures(w.acquisition());
  const rows = fx.manyRows(100);
  rows[0] = { ...rows[0], qty: rows[0].qty + 2 };
  rows[2] = { ...rows[2], qty: rows[2].qty + 5 };
  assert.equal(w.reconcile(fx.physicalList(rows), { reasons: { [rows[2].m]: 'won' } }).applied, true);
  assert.equal(w.total(), 107);
  w.undo();
  assert.equal(w.total(), 100);
  assert.deepEqual(figures(w.acquisition()), before);
});

test('shop email before WithLIVE draw counts as unused and pending, never falsely zero/unlucky', async () => {
  const w = new W();
  w.shopWin({ m: A, part: 1, qty: 5, date: D });
  let acq = w.acquisition();
  assert.equal(acq.currentHoldings, 5);
  assert.equal(acq.usedQuantity, 0);
  assert.equal(acq.remainingQuantity, 5, 'shop mail not yet reflected on WithLIVE is unused');
  assert.equal(acq.unknownAttendance, 0);
  assert.equal(acq.specialWins, 0);
  assert.equal(acq.specialDrawPending, 5, 'a mail receipt does not mean drawing already lost');
  assert.equal(acq.byMember.find(row => row.memberName === A).specialDrawPending, 5);
  assertConsistent(acq);
  // Importing the actual WithLIVE ticket list confirms drawing has happened.
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 5, date: D }]), 'withlive_physical');
  acq = w.acquisition();
  assert.equal(acq.currentHoldings, 5, 'shop and WithLIVE never count the same ticket twice');
  assert.equal(acq.specialDrawPending, 0, 'the draw is no longer pending');
  assert.equal(acq.specialWins, 0, 'drawn without sign winning is actually zero');
  assert.equal(acq.usedQuantity, 0);
  assert.equal(acq.remainingQuantity, 5);
  assertConsistent(acq);
});

test('E9 importing the Official Shop wins that WithLIVE already shows does not count the tickets twice', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 5, date: D }]), 'withlive_physical');
  const before = w.acquisition();
  assert.equal(before.historicalBase, 5);
  await w.shopImport(fx.shopDetails([{ m: A, part: 1, won: 5, date: '2027年2月6日' }]));
  const acq = w.acquisition();
  assert.equal(w.total(), 5);
  assert.equal(acq.currentHoldings, 5, 'historical acquisition stays 5');
  assert.equal(acq.officialShopWon, 5);
  assert.equal(acq.shopBacked, 5, 'the same tickets are now attributed to the confirmed shop win');
  assert.equal(acq.historicalBase, 0, 'and leave the unconfirmed baseline, so shop + baseline never exceeds the total');
  assert.equal(acq.withliveAcquired, 0, 'same tickets attributed to the shop instead of an unverified acquisition');
  assert.equal(acq.specialWins, 0, 'a shop purchase result is not a WithLIVE sign prize');
  assertConsistent(acq);
});

test('E9b a win confirmed through reconcile and then imported from the Official Shop is also counted once', async () => {
  const w = new W();
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date: D }]), { reasons: { [A]: 'won' } });
  w.shopWin({ m: A, part: 1, qty: 5, date: D });
  const acq = w.acquisition();
  assert.equal(w.total(), 5);
  assert.equal(acq.officialShopWon + acq.confirmedWon, 5);
  assertConsistent(acq);
});

test('E10 backups: a legacy backup (no ledger / transfers keys) and a current backup restore to identical statistics', async () => {
  const w = await legacy494();
  const live = new W();
  await live.normalImport(fx.physicalList(fx.manyRows(100)), 'withlive_physical');
  const rows = fx.manyRows(100);
  rows[0] = { ...rows[0], qty: rows[0].qty + 2 };
  live.reconcile(fx.physicalList(rows), { reasons: { [rows[0].m]: 'won' } });
  live.transfer({ fromName: rows[1].m, part: rows[1].part, toName: rows[3].m, toPart: rows[3].part, quantity: 1 });

  for (const [label, world, withSettings] of [['legacy (no ledger)', w, false], ['current (ledger + transfers)', live, true]]) {
    const snapshot = plain(world.snapshot);
    const settings = withSettings ? [
      { key: ledgerMod.WITHLIVE_LEDGER_KEY, value: snapshot.withliveLedger },
      { key: 'ticketly-transfers-v1', value: snapshot.transfers },
    ] : [];
    const document = backup.buildJsonBackup({
      applications: snapshot.applications, deletedRecords: snapshot.deletedRecords, events: snapshot.events, importBatches: [],
      members: snapshot.members, participation: [], settings, sourceLinks: snapshot.sourceLinks, ticketLots: snapshot.ticketLots,
    }, '2026-10-15T00:00:00.000Z');
    const prepared = await backup.prepareBackupImport(JSON.stringify(document));
    const restored = new W();
    const pick = key => prepared.data.settings.find(row => row.key === key)?.value;
    restored.restore({
      events: prepared.data.events, members: prepared.data.members, applications: prepared.data.applications, ticketLots: prepared.data.ticketLots,
      deletedRecords: prepared.data.deletedRecords, sourceLinks: prepared.data.sourceLinks,
      transfers: Array.isArray(pick('ticketly-transfers-v1')) ? pick('ticketly-transfers-v1') : [],
      withliveLedger: ledgerMod.normalizeLedger(pick(ledgerMod.WITHLIVE_LEDGER_KEY)), revision: 1,
    });
    assert.deepEqual(figures(restored.acquisition()), figures(world.acquisition()), `${label}: figures identical after restore`);
    assertConsistent(restored.acquisition(), label);
  }
  assert.equal(w.acquisition().historicalBase, 494, 'a legacy backup is rebuilt automatically');
});

test('E12 physical and online WithLIVE are each counted correctly and separately', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 7, date: D }]), 'withlive_physical');
  await w.normalImport(fx.onlineList([{ m: B, part: 5, qty: 3, date: DO, attended: true }]), 'withlive_online');
  const acq = w.acquisition();
  assert.equal(acq.currentHoldings, 10);
  assert.equal(acq.byFormat.physical.owned, 7);
  assert.equal(acq.byFormat.online.owned, 3);
  assert.equal(acq.byFormat.online.attended, 3);
  assert.equal(acq.byFormat.physical.historicalBase, 7);
  assertConsistent(acq);
  const phys = w.acquisition({ format: 'physical' });
  const onl = w.acquisition({ format: 'online' });
  assert.equal(phys.currentHoldings, 7); assert.equal(phys.historicalBase, 7);
  assert.equal(onl.currentHoldings, 3); assert.equal(onl.historicalBase, 3);
});

test('legacy ledger present but without a baseline: reconcile entries connect to the derived baseline', async () => {
  // A database from before the stats work: tickets + a ledger written by reconcile, never a baseline record.
  const w = await legacy494();
  const rows = fx.manyRows(494);
  rows[0] = { ...rows[0], qty: rows[0].qty + 3 };
  w.reconcile(fx.physicalList(rows), { reasons: { [rows[0].m]: 'same_day_extra' } });
  const acq = w.acquisition();
  assert.equal(acq.currentHoldings, 497);
  assert.equal(acq.historicalBase, 494);
  assert.equal(acq.sameDayExtra, 3);
  assertConsistent(acq);
  w.undo();
  assert.equal(w.acquisition().currentHoldings, 494);
  assert.equal(w.acquisition().historicalBase, 494);
});

test('statistics UI has exactly four primary metrics and leaves detail tables available', async () => {
  const fs = require('node:fs');
  const ui = fs.readFileSync(require('node:path').join(__dirname, '../src/ui/acquisition-stats.mjs'), 'utf8');
  for (const label of ['持有張數', '中選張數', '持券成員', '已參加']) {
    assert.ok(ui.includes(`card('${label}'`), `headline metric "${label}" exists`);
  }
  assert.equal((ui.match(/\bcard\('/g) || []).length, 4, 'no extra headline cards');
  assert.doesNotMatch(ui, /card\('特典尚未抽選券'/, 'no pending-draw KPI');
  const main = fs.readFileSync(require('node:path').join(__dirname, '../src/main.mjs'), 'utf8');
  assert.doesNotMatch(main, /renderAcquisitionStats|renderAcquisition\(/, 'duplicate acquisition section is not mounted');
  assert.match(main, /calculateSpecialWinsForRows/, 'same filtered rows supply the special-draw metric');
});


test('WithLIVE first paste counts acquired tickets and excludes known 推し増し from inferred original wins', async () => {
  const w = new W();
  const paste = fx.onlineList([
    { m: A, part: 5, qty: 9, drawn: 5, undrawn: 0, extra: 4, date: DO, attended: true },
    { m: B, part: 4, qty: 7, drawn: 7, undrawn: 0, extra: 0, date: DO },
  ]);
  await w.normalImport(paste, 'withlive_online');
  const acq = w.acquisition();
  assert.equal(w.total(), 16);
  assert.equal(acq.withliveAcquired, 16);
  assert.equal(acq.withlivePushTickets, 4);
  assert.equal(acq.withliveEstimatedOriginal, 12);
  assert.equal(acq.specialWins, 0, '5 drawn talk tickets and 4 推し増し are not sign wins');
  assert.equal(acq.officialShopWon, 0);
  assert.equal(acq.confirmedWon, 0, 'source estimation never fakes confirmed wins');
  const member = acq.byMember.find(row => row.memberName === A);
  assert.equal(member.withliveAcquired, 9);
  assert.equal(member.withlivePushTickets, 4);
  assert.equal(member.withliveEstimatedOriginal, 5);
  assertConsistent(acq);
  const previous = figures(acq);
  await w.normalImport(paste, 'withlive_online');
  assert.deepEqual(figures(w.acquisition()), previous, 'reimport must not duplicate statistics');
});

test('synthetic 183-ticket WithLIVE history is immediately shown as acquisition evidence without a ledger', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.manyRows(183)), 'withlive_physical');
  const acq = w.acquisition();
  assert.equal(acq.withliveAcquired, 183);
  assert.equal(acq.specialWins, 0, '183 held tickets are not automatically special wins');
  assert.equal(acq.currentHoldings, 183);
  assert.equal(acq.officialShopWon, 0);
  assertConsistent(acq);
});


test('WithLIVE sign examples: 5 tickets with サインA×1 means ONE win, plain サインA means zero, 9 tickets with ×0 means zero', async () => {
  const w = new W();
  const lines = fx.onlineList([
    { m: 'テスト秋山', part: 3, qty: 5, signA: 1, drawn: 4, undrawn: 0, extra: 0, date: '2026-08-15', attended: true },
    { m: 'テスト千葉', part: 3, qty: 4, signA: 0, drawn: 0, undrawn: 0, extra: 0, date: '2026-07-20', attended: true },
    { m: 'テスト長友', part: 6, qty: 9, signA: 0, drawn: 5, undrawn: 0, extra: 4, date: '2026-07-19', attended: true },
  ]).replace('サインA× 0\n抽選済（お話し会） × 0', 'サインA\n抽選済（お話し会） × 0');
  await w.normalImport(lines, 'withlive_online');
  const figures = w.acquisition();
  assert.equal(figures.currentHoldings, 18);
  assert.equal(figures.specialWins, 1, 'only sign A ×1 is a win');
  assert.equal(figures.specialDrawPending, 0, 'all imported slots are treated as already drawn');
  assert.equal(figures.withlivePushTickets, 4, 'oshi-mashi is held ticket breakdown, not winnings');
  assert.equal(figures.officialShopWon, 0, 'Shop purchase evidence remains separately unimported');
  const byName = name => figures.byMember.find(row => row.memberName === name);
  assert.equal(byName('テスト秋山').specialWins, 1);
  assert.equal(byName('テスト千葉').specialWins, 0);
  assert.equal(byName('テスト千葉').specialDrawPending, 0);
  assert.equal(byName('テスト長友').specialWins, 0);
  assert.equal(byName('テスト長友').specialDrawPending, 0);
  assertConsistent(figures);
});

test('reconcile updates only sign draw result without changing ticket quantity, re-paste no-op and undo restores the result', async () => {
  const w = new W();
  const beforePaste = fx.onlineList([{ m: A, part: 3, qty: 5, signA: 0, drawn: 4, date: DO }])
    .replace('サインA× 0', 'サインA');
  await w.normalImport(beforePaste, 'withlive_online');
  assert.equal(w.acquisition().specialWins, 0);
  assert.equal(w.acquisition().specialDrawPending, 0);
  const afterPaste = fx.onlineList([{ m: A, part: 3, qty: 5, signA: 1, drawn: 4, date: DO }]);
  const preview = w.previewReconcile(afterPaste);
  assert.equal(preview.summary.changed, 1, 'pure sign-result change must appear in preview');
  assert.equal(preview.items.find(row => row.status === 'special')?.specialAfter.wins, 1);
  assert.equal(w.acquisition().specialWins, 0, 'preview cannot mutate stored statistics');
  assert.equal(w.reconcile(afterPaste).applied, true, 'confirmation stores the new sign-result evidence');
  assert.equal(w.total(), 5, 'the ticket quantity must remain five');
  assert.equal(w.acquisition().specialWins, 1);
  assert.equal(w.acquisition().specialDrawPending, 0);
  assert.equal(w.reconcile(afterPaste).applied, false, 'repeating same results should be a no-op');
  w.undo();
  assert.equal(w.acquisition().specialWins, 0, 'undo reverts sign result');
  assert.equal(w.acquisition().specialDrawPending, 0, 'undo does not introduce a pending state');
});


test('physical sign and online A/B wins merge into a single winning-ticket statistic', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, date: D, part: 2, qty: 2, sign: 1, drawn: 1, used: true }]), 'withlive_physical');
  const online = fx.onlineList([
    { m: B, date: DO, part: 3, qty: 5, signA: 2, drawn: 3, extra: 0 },
    { m: 'テスト優奈', date: DO, part: 4, qty: 3, signA: 0, drawn: 3 },
  ]).replace('サインA× 2', 'サインB× 2');
  await w.normalImport(online, 'withlive_online');
  const totals = w.acquisition();
  assert.equal(totals.currentHoldings, 10);
  assert.equal(totals.specialWins, 3, 'physical ×1 and online B ×2 become three combined wins');
  assert.equal(totals.specialDrawPending, 0);
  assert.equal(totals.holdingMemberCount, 3);
  assert.equal(totals.usedQuantity, 2);
  assert.equal(totals.byMember.find(r => r.memberName === A).specialWins, 1);
  assert.equal(totals.byMember.find(r => r.memberName === B).specialWins, 2);
  assertConsistent(totals);
});

test('four summary metrics handle 645 held, 21 members, 480 attended without conflating draws and holdings', async () => {
  const w = new W();
  const rows = fx.manyRows(645, { members: 21 });
  rows.forEach((row, i) => { row.used = i < 16; if (i === 0) row.sign = 1; });
  await w.normalImport(fx.physicalList(rows), 'withlive_physical');
  const totals = w.acquisition();
  assert.equal(totals.currentHoldings, 645);
  assert.equal(totals.holdingMemberCount, 21);
  assert.equal(totals.usedQuantity, 480);
  assert.equal(totals.specialWins, 1, 'only sign wins are counted');
  assert.equal(totals.specialDrawPending, 0);
  assertConsistent(totals);
});


test('unified special-win summaries use exactly the already-filtered statistics rows', async () => {
  const w = new W();
  const list = fx.onlineList([
    { m: A, date: DO, part: 3, qty: 5, signA: 1, drawn: 4 },
    { m: B, date: DO, part: 4, qty: 10, signA: 2, drawn: 8 },
  ]);
  await w.normalImport(list, 'withlive_online');
  const full = stats.calculateSpecialWinsForRows(w.snapshot, w.stats().rows);
  assert.equal(full.total, 3);
  const forA = stats.calculateSpecialWinsForRows(w.snapshot, w.stats({ memberId: w.acquisition().byMember.find(r => r.memberName === A).memberId }).rows);
  assert.equal(forA.total, 1, 'member filter applies to numerator and denominator equally');
  assert.equal(forA.byMember.size, 1);
});



test('date, member and format multi-select is an exact-date intersection with union inside each group', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([
    { m: A, date: DO, part: 1, qty: 4 },
    { m: B, date: D, part: 2, qty: 5 },
  ]), 'withlive_physical');
  await w.normalImport(fx.onlineList([
    { m: A, date: D, part: 3, qty: 2 },
    { m: B, date: DO, part: 4, qty: 3 },
  ]), 'withlive_online');
  const all = w.acquisition();
  assert.equal(all.currentHoldings, 14);
  assert.ok(all.options.dates.includes(D) && all.options.dates.includes(DO));
  const memberA = all.byMember.find(row => row.memberName === A).memberId;
  const memberB = all.byMember.find(row => row.memberName === B).memberId;
  const select = extra => stats.calculateAcquisitionStats(w.snapshot, extra);
  const d = select({ dates: [D], memberIds: [memberA, memberB], formats: ['physical', 'online'] });
  assert.equal(d.currentHoldings, 7, 'one exact day across multiple formats and people');
  assert.equal(d.byDate.length, 1, 'date filter must not behave like month filter');
  assertConsistent(d);
  const a = select({ dates: [D, DO], memberIds: [memberA], formats: ['physical', 'online'] });
  assert.equal(a.currentHoldings, 6);
  assertConsistent(a);
  const online = select({ dates: [D, DO], memberIds: [memberA, memberB], formats: ['online'] });
  assert.equal(online.currentHoldings, 5);
  assertConsistent(online);
  const both = select({ dates: [D, DO], memberIds: [memberA, memberB], formats: ['online', 'physical'] });
  assert.equal(both.currentHoldings, all.currentHoldings);
  assert.equal(select({ dates: [] }).currentHoldings, all.currentHoldings, 'empty selection means all');
  assert.deepEqual(select({ dates: ['2030-01-01'] }).byMember, [], 'unknown date yields no results');
});

test('overview, original ranking and five filters from pre-28a2 are three distinct sections', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const ui = fs.readFileSync(path.join(__dirname, '../src/ui/statistics.mjs'), 'utf8');
  const detail = fs.readFileSync(path.join(__dirname, '../src/ui/acquisition-stats.mjs'), 'utf8');
  const main = fs.readFileSync(path.join(__dirname, '../src/main.mjs'), 'utf8');
  for (const field of ['eventId', 'month', 'memberId', 'format', 'reason']) {
    assert.ok(detail.includes("'"+field+"'"), 'winning filter option exists: '+field);
  }
  for (const name of ['成員累積券數排行', 'renderOverviewRanking', 'options.winningSection'])
    assert.ok(ui.includes(name), name);
  assert.ok(main.includes('renderStatistics(statisticsRoot, statisticsResult'));
  assert.ok(main.includes('renderWinningDetailSection(app.snapshot, app.winningFilters)'));
  assert.ok(!ui.includes('container.append(renderMonthCards'));
});


test('draw status is independent of unused/used attendance for WithLIVE imports', async () => {
  const w = new W();
  w.shopWin({ m: A, part: 1, qty: 5, date: D });
  const before = w.acquisition();
  assert.equal(before.specialDrawPending, 5, 'Shop tickets await WithLIVE drawing evidence');
  assert.equal(before.specialDrawCompleted, 0);

  await w.normalImport(fx.physicalList([
    { m: A, part: 1, qty: 5, date: D },
    { m: B, part: 2, qty: 3, date: D, used: true },
  ]), 'withlive_physical');
  const after = w.acquisition();
  assert.equal(after.currentHoldings, 8, 'overlapping Shop + WithLIVE tickets are not doubled');
  assert.equal(after.specialDrawPending, 0);
  assert.equal(after.specialDrawCompleted, 8, 'unused and used WithLIVE tickets are both already drawn');
  assert.equal(after.usedQuantity, 3, 'attendance stays independent');
  assert.equal(after.remainingQuantity, 5, 'unused tickets are not pending drawings');
  assert.equal(after.specialWins, 0, 'drawn is not the same as winning a sign prize');
  assert.equal(after.byMember.find(row => row.memberName === A).specialDrawCompleted, 5);
  assert.equal(after.byMember.find(row => row.memberName === B).specialDrawCompleted, 3);
  assertConsistent(after);

  const fs = require('node:fs');
  const ui = fs.readFileSync(require('node:path').join(__dirname, '../src/ui/acquisition-stats.mjs'), 'utf8');
  assert.match(ui, /winningMetric\('待抽選'/);
  assert.match(ui, /winningMetric\('已抽選'/);
  assert.doesNotMatch(ui, /winningMetric\('未使用'/);
  assert.doesNotMatch(ui, /winningMetric\('已使用'/);
});

test('transferring pending Official Shop tickets keeps them pending, not drawn', async () => {
  const w = new W();
  w.shopWin({ m: A, part: 1, qty: 5, date: D });
  assert.equal(w.acquisition().specialDrawPending, 5);
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
  const after = w.acquisition();
  assert.equal(after.currentHoldings, 5, 'transfer does not change unique holdings');
  assert.equal(after.specialDrawPending, 5, 'all five Shop tickets remain pending');
  assert.equal(after.specialDrawCompleted, 0, 'no WithLIVE drawing evidence exists');
  assert.equal(after.byMember.find(row => row.memberName === B).specialDrawPending, 2);
  assertConsistent(after);
});

test('transferring already drawn WithLIVE tickets preserves drawn status', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 5, date: D }]), 'withlive_physical');
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
  const after = w.acquisition();
  assert.equal(after.currentHoldings, 5);
  assert.equal(after.specialDrawPending, 0);
  assert.equal(after.specialDrawCompleted, 5);
  assert.equal(after.byMember.find(row => row.memberName === B).specialDrawCompleted, 2);
  assertConsistent(after);
});

test('overview undrawn count follows drawing evidence, not attendance, and survives filtering', async () => {
  const w = new W();
  w.shopWin({ m: A, part: 1, qty: 5, date: D });
  let result = stats.calculateSpecialWinsForRows(w.snapshot, w.rows());
  const id = String(w.rows()[0].memberId);
  assert.equal(result.pendingTotal, 5, 'Shop win without WithLIVE has five undrawn tickets');
  assert.equal(result.pendingByMember.get(id), 5);
  assert.equal(result.unusedTotal, 5, 'attendance is tracked separately');

  await w.normalImport(fx.physicalList([
    { m: A, part: 1, qty: 5, date: D },
    { m: B, part: 2, qty: 3, date: D, used: true },
  ]), 'withlive_physical');
  result = stats.calculateSpecialWinsForRows(w.snapshot, w.rows());
  assert.equal(result.pendingTotal, 0, 'WithLIVE imported tickets have been drawn even when unused');
  assert.equal(result.unusedTotal, 5, 'original unused count remains available but is not the undrawn KPI');
  assert.equal(result.pendingByMember.get(id), 0, 'member ranking uses the same undrawn metric');
  assert.equal(result.total, 0);
  const filtered = stats.calculateSpecialWinsForRows(w.snapshot, w.rows().filter(row => String(row.memberId) === id));
  assert.equal(filtered.pendingTotal, 0);
  assert.equal(filtered.unusedTotal, 5);
});

test('overview undrawn count moves with pending transfers but cannot become drawn', () => {
  const w = new W();
  w.shopWin({ m: A, part: 1, qty: 5, date: D });
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
  const result = stats.calculateSpecialWinsForRows(w.snapshot, w.rows());
  const destId = String(w.rows().find(row => row.memberName === B).memberId);
  assert.equal(result.pendingTotal, 5);
  assert.equal(result.pendingByMember.get(destId), 2);
  assert.equal(result.unusedTotal, 5);
});

test('legacy 2020 reserved online talk without sign composition is already drawn, not undrawn', async () => {
  const w = new W();
  const paste = [
    '予約済みイベント一覧',
    'シリアルコード TEST-NOT-REAL-001',
    'テスト美咲',
    'オンライン個別お話し会',
    '2020-09-20',
    '4部',
    '13:00~13:50（日本時間）',
    '1枚',
    '※終了時間の10分前までしか入室できません。ご注意ください。',
    'ニックネーム: TEST-NICKNAME',
  ].join('\n');
  const imported = await w.normalImport(paste, 'withlive_online');
  assert.equal(imported.savedLots, 1);
  const acq = w.acquisition();
  assert.equal(acq.currentHoldings, 1);
  assert.equal(acq.specialDrawPending, 0, 'reserved WithLIVE card is not waiting for drawing');
  assert.equal(acq.specialDrawCompleted, 1, 'reserved WithLIVE card is already drawn');
  assert.equal(acq.specialWins, 0, 'reservation is not a sign prize');
  assert.equal(acq.usedQuantity, 0, 'reservation does not imply attended');
  assert.equal(acq.unknownAttendance, 1, 'do not invent attendance state');
  const overview = stats.calculateSpecialWinsForRows(w.snapshot, w.rows());
  assert.equal(overview.pendingTotal, 0, 'overview 未抽選 must exclude this ticket');
  assert.equal(overview.total, 0);
  assertConsistent(acq);
});


const NOV21 = '2026-11-21';
const simulationShop = () => {
  const w = new W();
  w.shopWin({ m: A, part: 1, qty: 10, date: NOV21 });
  return w;
};
const simulationLive = wins => fx.physicalList([{ m: A, part: 1, qty: 10, date: NOV21, sign: wins, used: false }]);
const checkDraw = (w, todayJapan) => {
  const acq = stats.calculateAcquisitionStats(w.snapshot, {}, { todayJapan });
  const overview = stats.calculateSpecialWinsForRows(w.snapshot, w.rows(), { todayJapan });
  return { acq, overview };
};

test('Shop-only 11/21: before 11/21 pending, on 11/21 inferred drawn, source/history unchanged', async () => {
  const { selectScheduleLots } = await import('../src/services/tickets.mjs');
  const w = simulationShop();
  const before = plain(w.snapshot);
  for (const day of ['2026-11-15', '2026-11-16', '2026-11-20']) {
    const { acq, overview } = checkDraw(w, day);
    assert.deepEqual([acq.currentHoldings,acq.specialDrawPending,acq.specialDrawCompleted,acq.specialWins,overview.pendingTotal], [10,10,0,0,10]);
  }
  for (const day of ['2026-11-21', '2026-11-22']) {
    const { acq, overview } = checkDraw(w, day);
    assert.deepEqual([acq.currentHoldings,acq.specialDrawPending,acq.specialDrawCompleted,acq.specialWins,overview.pendingTotal], [10,0,10,0,0]);
    assert.equal(acq.usedQuantity, 0);
    assert.equal(acq.remainingQuantity, 10);
    assert.equal(overview.total, 0, 'no prize evidence must not generate wins');
  }
  assert.equal(selectScheduleLots(w.rows(), { today: '2026-11-21' }).length, 1);
  assert.equal(selectScheduleLots(w.rows(), { today: '2026-11-22' }).length, 0);
  const projection = ledgerMod.specialDrawingForRow(w.rows()[0], new Map(w.snapshot.ticketLots.map(lot => [String(lot.id), lot])), w.snapshot.withliveLedger, { todayJapan: '2026-11-21' });
  assert.equal(projection.state, 'inferred', 'inferred state must be distinguishable from actual WithLIVE evidence');
  assert.deepEqual(w.snapshot, before, 'never writes back or fakes a confirmed observation');
});

test('Japan midnight is the cutoff, even while Taiwan is still on the previous day', () => {
  assert.equal(ledgerMod.japanCalendarDay(new Date('2026-11-20T14:59:59.000Z')), '2026-11-20');
  assert.equal(ledgerMod.japanCalendarDay(new Date('2026-11-20T15:00:00.000Z')), '2026-11-21');
  assert.equal(ledgerMod.japanCalendarDay(new Date('2026-11-21T14:59:59.000Z')), '2026-11-21');
  assert.equal(ledgerMod.japanCalendarDay(new Date('2026-11-21T15:00:00.000Z')), '2026-11-22');
});

for (const wins of [0, 2]) {
  test('11/16 Shop → WithLIVE reconcile ' + wins + ' wins changes status without changing ticket quantity', () => {
    const w = simulationShop();
    const paste = simulationLive(wins);
    const preview = w.previewReconcile(paste);
    assert.equal(preview.ok, true);
    assert.equal(preview.items.length, 1);
    assert.equal(preview.items[0].status, 'special', 'drawing evidence must be actionable even for 0 to 0 prize counts');
    assert.equal(preview.items[0].delta, 0);
    assert.equal(preview.items[0].specialBefore.state, 'pending');
    assert.equal(preview.items[0].specialAfter.state, 'drawn');
    const original = checkDraw(w, '2026-11-16');
    assert.deepEqual([original.acq.currentHoldings,original.acq.specialDrawPending,original.acq.specialDrawCompleted], [10,10,0]);
    const done = w.reconcile(paste);
    assert.equal(done.applied, true);
    const after = checkDraw(w, '2026-11-16');
    assert.deepEqual([after.acq.currentHoldings,after.acq.specialDrawPending,after.acq.specialDrawCompleted,after.acq.specialWins,after.overview.pendingTotal], [10,0,10,wins,0]);
    assert.equal(after.acq.remainingQuantity, 10, 'draw completion must not consume tickets');
    assert.equal(w.reconcile(paste).applied, false, 'same observation is idempotent');
    assert.equal(w.snapshot.ticketLots.length, 1, 'no second physical ticket lot created');
    w.undo();
    const undone = checkDraw(w, '2026-11-16');
    assert.deepEqual([undone.acq.currentHoldings,undone.acq.specialDrawPending,undone.acq.specialDrawCompleted,undone.acq.specialWins], [10,10,0,0]);
  });
}

test('11/21 inferred completion can later be confirmed by a 0-win WithLIVE observation', async () => {
  const { prepareReconcile, applyReconcile, defaultDecisions } = await import('../src/services/withlive-reconcile.mjs');
  const w = simulationShop();
  const before = checkDraw(w, '2026-11-21');
  assert.deepEqual([before.acq.specialDrawPending,before.acq.specialDrawCompleted,before.acq.specialWins], [0,10,0]);
  const row = w.rows()[0];
  const pendingSource = new Map(w.snapshot.ticketLots.map(lot => [String(lot.id), lot]));
  assert.equal(ledgerMod.specialDrawingForRow(row,pendingSource,null,{todayJapan:'2026-11-21'}).state,'inferred');
  const preview = prepareReconcile(simulationLive(0), w.snapshot, { todayJapan: '2026-11-21' });
  assert.equal(preview.ok, true);
  assert.equal(preview.items[0].status, 'special');
  assert.equal(preview.items[0].specialBefore.state, 'inferred');
  const applied = applyReconcile(w.snapshot, preview, defaultDecisions(preview), '2026-11-21T10:00:00.000Z');
  assert.equal(applied.noChange, false);
  w.snapshot = applied.snapshot;
  assert.equal(ledgerMod.specialDrawingForRow(w.rows()[0],pendingSource,w.snapshot.withliveLedger,{todayJapan:'2026-11-21'}).state,'drawn');
  const confirmed = checkDraw(w,'2026-11-21').acq;
  assert.deepEqual([confirmed.currentHoldings,confirmed.specialDrawCompleted,confirmed.specialWins,confirmed.remainingQuantity],[10,10,0,10]);
});

test('date inference propagates to transferred shop tickets without changing their owned quantity', () => {
  const w = simulationShop();
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
  const before = checkDraw(w,'2026-11-20').acq;
  const after = checkDraw(w,'2026-11-21').acq;
  assert.deepEqual([before.currentHoldings,before.specialDrawPending,before.specialDrawCompleted],[10,10,0]);
  assert.deepEqual([after.currentHoldings,after.specialDrawPending,after.specialDrawCompleted],[10,0,10]);
});
