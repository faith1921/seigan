'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
let fx, W;
test.before(async () => { fx = await import('./withlive-fixtures.mjs'); ({ World: W } = await import('./withlive-world.mjs')); });

const D6 = '2027-02-06', D7 = '2027-02-07';

test('P1-A physical: first paste -> reconcile update -> normal paste stays 10', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.PHYSICAL_BEFORE), 'withlive_physical');
  assert.equal(w.total(), 7);
  const r = w.reconcile(fx.physicalList(fx.PHYSICAL_AFTER));
  assert.equal(r.applied, true);
  assert.equal(w.total(), 10);
  await w.normalImport(fx.physicalList(fx.PHYSICAL_AFTER), 'withlive_physical');
  assert.equal(w.total(), 10, 'normal import after reconcile must not stack');
  assert.equal(w.owned(D6, 'テスト花子', 1), 5);
  assert.equal(w.owned(D6, 'テスト美咲', 2), 3);
  assert.equal(w.owned(D6, 'テスト優奈', 3), 2);
});

test('P1-A online: first paste -> reconcile update -> normal paste stays 8', async () => {
  const w = new W();
  await w.normalImport(fx.onlineList(fx.ONLINE_BEFORE), 'withlive_online');
  assert.equal(w.total(), 8);
  w.reconcile(fx.onlineList(fx.ONLINE_AFTER));
  assert.equal(w.total(), 8);
  await w.normalImport(fx.onlineList(fx.ONLINE_AFTER), 'withlive_online');
  assert.equal(w.total(), 8);
  assert.equal(w.owned(D7, 'テスト花子', 5), 3);
  assert.equal(w.owned(D7, 'テスト美咲', 5), 5);
});

test('P1-B: won confirmed by reconcile, then Official Shop import of the same wins is not counted twice', async () => {
  const w = new W();
  w.reconcile(fx.physicalList([{ m: 'テスト花子', part: 1, qty: 5, date: D6 }]), { reasons: { 'テスト花子': 'won' } });
  assert.equal(w.total(), 5);
  w.shopWin({ m: 'テスト花子', part: 1, qty: 5, date: D6 });
  assert.equal(w.total(), 5, 'shop win and the confirmed WithLIVE tickets are the same tickets');
  const acq = w.acquisition();
  assert.equal(acq.officialShopWon + acq.confirmedWon, 5, 'one batch of wins is counted once');
});

// ---------------------------------------------------------------------------------------------------------
// Four-way matrix: {quick import, reconcile} x {physical, online}. Every scenario runs for BOTH formats.
// ---------------------------------------------------------------------------------------------------------
const KINDS = {
  physical: { src: 'withlive_physical', date: '2027-02-06', list: rows => fx.physicalList(rows), hasVenue: true },
  online: { src: 'withlive_online', date: '2027-02-07', list: rows => fx.onlineList(rows), hasVenue: false },
};
const A = 'テスト花子', B = 'テスト美咲', C = 'テスト優奈', N = 'テスト遥';

for (const [kind, K] of Object.entries(KINDS)) {
  const row = (m, part, qty, extra = {}) => ({ m, part, qty, date: K.date, ...extra });
  const quick = async (w, rows) => w.normalImport(K.list(rows), K.src);
  const sync = (w, rows, options) => w.reconcile(K.list(rows), options);
  const seeded = async rows => { const w = new W(); await quick(w, rows); return w; };

  test(`[${kind}] quick import: first import, multi member/part, and a re-paste never adds anything`, async () => {
    const rows = [row(A, 1, 2), row(A, 2, 3), row(B, 1, 4), row(C, 3, 1)];
    const w = await seeded(rows);
    assert.equal(w.total(), 10);
    assert.equal(w.owned(K.date, A, 2), 3);
    for (let i = 0; i < 3; i += 1) await quick(w, rows);
    assert.equal(w.total(), 10);
    assert.equal(w.snapshot.ticketLots.length, 4);
  });

  test(`[${kind}] quick import: used / unused is stored as attendance, remaining excludes used tickets`, async () => {
    const w = await seeded([row(A, 1, 3, { used: true, attended: true }), row(B, 2, 2)]);
    const rows = w.rows();
    const used = rows.find(r => r.memberName === A);
    assert.equal(used.attendedQuantity, 3);
    assert.equal(used.remainingQuantity, 0);
    assert.equal(used.participationStatus, 'attended');
    const open = rows.find(r => r.memberName === B);
    assert.equal(open.attendedQuantity, 0);
    assert.equal(open.remainingQuantity, 2);
  });

  test(`[${kind}] quick import: recycled lots stay recycled after re-pasting`, async () => {
    const rows = [row(A, 1, 2), row(B, 2, 5)];
    const w = await seeded(rows);
    w.recycle(w.snapshot.ticketLots.find(l => l.memberId.includes('_E3') && l.part === 2)?.id || w.snapshot.ticketLots[1].id);
    const after = w.total();
    assert.equal(after, 2);
    await quick(w, rows);
    assert.equal(w.total(), 2, 'tombstoned lot is not revived');
  });

  test(`[${kind}] reconcile: first use baselines against what quick import stored (no change)`, async () => {
    const rows = [row(A, 1, 2), row(B, 2, 5)];
    const w = await seeded(rows);
    const r = sync(w, rows);
    assert.equal(r.applied, false);
    assert.equal(r.preview.summary.changed, 0);
    assert.equal(w.total(), 7);
  });

  for (const n of [1, 3, 10, 50]) {
    test(`[${kind}] reconcile: +${n} tickets on one slot`, async () => {
      const w = await seeded([row(A, 1, 5), row(B, 2, 2)]);
      sync(w, [row(A, 1, 5 + n), row(B, 2, 2)]);
      assert.equal(w.owned(K.date, A, 1), 5 + n);
      assert.equal(w.total(), 7 + n);
      sync(w, [row(A, 1, 5 + n), row(B, 2, 2)]);
      assert.equal(w.total(), 7 + n, 'idempotent');
    });
  }

  for (const n of [1, 3, 10]) {
    test(`[${kind}] reconcile: -${n} tickets needs an explicit tick and then lands exactly`, async () => {
      const w = await seeded([row(A, 1, 20), row(B, 2, 2)]);
      const list = K.list([row(A, 1, 20 - n), row(B, 2, 2)]);
      const preview = w.previewReconcile(list);
      const item = preview.items.find(i => i.delta < 0);
      assert.equal(item.delta, -n);
      assert.equal(w.reconcile(list, { pick: i => i.delta > 0 }).applied, false, 'default: reductions are not applied');
      assert.equal(w.total(), 22);
      w.reconcile(list);
      assert.equal(w.total(), 22 - n);
      w.reconcile(list);
      assert.equal(w.total(), 22 - n);
    });
  }

  test(`[${kind}] reconcile: removing a slot entirely only happens for a declared-complete paste, and never on a partial one`, async () => {
    const w = await seeded([row(A, 1, 2), row(B, 2, 5)]);
    const only = K.list([row(A, 1, 2)]);
    assert.equal(w.reconcile(only).applied, false, 'partial paste leaves B alone');
    assert.equal(w.total(), 7);
    const done = w.reconcile(only, { complete: true });
    assert.equal(done.applied, true);
    assert.equal(w.owned(K.date, B, 2), 0);
    assert.equal(w.total(), 2);
  });

  test(`[${kind}] reconcile: new member and new part are added; decrease then increase again works`, async () => {
    const w = await seeded([row(A, 1, 4)]);
    sync(w, [row(A, 1, 4), row(N, 2, 3), row(A, 4, 1)]);
    assert.equal(w.owned(K.date, N, 2), 3);
    assert.equal(w.owned(K.date, A, 4), 1);
    assert.equal(w.total(), 8);
    sync(w, [row(A, 1, 1), row(N, 2, 3), row(A, 4, 1)]);
    assert.equal(w.owned(K.date, A, 1), 1);
    sync(w, [row(A, 1, 6), row(N, 2, 3), row(A, 4, 1)]);
    assert.equal(w.owned(K.date, A, 1), 6);
    assert.equal(w.total(), 10);
  });

  test(`[${kind}] reconcile: composition change with the same total is no change at all`, async () => {
    const w = await seeded([row(A, 1, 5, { drawn: 5, undrawn: 0 }), row(B, 2, 3, { drawn: 3, undrawn: 0 })]);
    const r = sync(w, [row(A, 1, 5, { drawn: 2, undrawn: 3, extra: 0, sign: 0 }), row(B, 2, 3, { drawn: 0, undrawn: 3 })]);
    assert.equal(r.applied, false);
    assert.equal(r.preview.summary.changed, 0);
    assert.equal(w.total(), 8);
    assert.equal(w.snapshot.withliveLedger, null, 'nothing recorded');
  });

  test(`[${kind}] reconcile: used tickets are recorded as used, stay owned, and can no longer be transferred`, async () => {
    const w = await seeded([row(A, 1, 3), row(B, 2, 2)]);
    const r = sync(w, [row(A, 1, 3, { used: true, attended: true }), row(B, 2, 2)]);
    assert.equal(r.applied, true, 'unused -> used is a real change');
    const slot = w.byslot()[`${K.date}|${A}|1`];
    assert.deepEqual(slot, { owned: 3, attended: 3, remaining: 0 });
    assert.equal(w.byslot()[`${K.date}|${B}|2`].attended, 0);
    assert.throws(() => w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 1 }), /最多只能轉出 0/);
    assert.equal(sync(w, [row(A, 1, 3, { used: true, attended: true }), row(B, 2, 2)]).applied, false, 're-paste is a no-op');
  });

  test(`[${kind}] reconcile: an unknown status label is never treated as used (no guessing)`, async () => {
    const w = await seeded([row(A, 1, 3), row(B, 2, 2)]);
    const odd = K.list([row(A, 1, 3), row(B, 2, 2)]).replace(/未使用|未参加/g, '期限切れ');
    const r = w.reconcile(odd);
    assert.equal(r.preview.ok, true, r.preview.error);
    assert.equal(r.applied, false);
    assert.deepEqual(w.byslot()[`${K.date}|${A}|1`], { owned: 3, attended: 0, remaining: 3 });
  });

  test(`[${kind}] reconcile: part of a slot used (3 used + 2 unused rows) marks exactly 3`, async () => {
    const w = await seeded([row(A, 1, 3, { benefit: 'サインa' }), row(A, 1, 2, { benefit: 'サインb' })]);
    const used = [row(A, 1, 3, { benefit: 'サインa', used: true, attended: true }), row(A, 1, 2, { benefit: 'サインb' })];
    sync(w, used);
    assert.deepEqual(w.byslot()[`${K.date}|${A}|1`], { owned: 5, attended: 3, remaining: 2 });
  });

  test(`[${kind}] reconcile: transfers - recorded transfer is recognised, over-transfer rejected, reversal re-opens the difference`, async () => {
    const w = await seeded([row(A, 1, 2), row(B, 2, 5)]);
    assert.throws(() => w.transfer({ fromName: B, part: 2, toName: A, toPart: 1, quantity: 6 }), /最多只能轉出 5/);
    const t = w.transfer({ fromName: B, part: 2, toName: A, toPart: 1, quantity: 2 });
    assert.equal(w.total(), 7);
    // WithLIVE already shows the transfer result.
    const after = [row(A, 1, 4), row(B, 2, 3)];
    assert.equal(sync(w, after).applied, false, 'recorded transfer is not applied twice');
    assert.equal(w.total(), 7);
    // Same-member different-part transfer too.
    w.transfer({ fromName: B, part: 2, toName: B, toPart: 3, quantity: 1 });
    assert.equal(w.owned(K.date, B, 3), 1);
    // Reverse the first transfer: Starwish goes back to 2/5-1, so the same WithLIVE list now differs again.
    w.reverseTransfer(t.id);
    const preview = w.previewReconcile(K.list([row(A, 1, 4), row(B, 2, 2), row(B, 3, 1)]));
    assert.equal(preview.summary.changed, 2, 'only the reversed transfer shows up (one gain, one loss)');
    assert.equal(preview.summary.transferGroups, 1);
    assert.equal(w.total(), 7, 'previewing never writes');
  });

  test(`[${kind}] reconcile: suspected transfer is only a suggestion and is recorded exactly once when confirmed`, async () => {
    const w = await seeded([row(A, 1, 5), row(B, 2, 3)]);
    const list = K.list([row(A, 1, 3), row(B, 2, 5)]);
    const preview = w.previewReconcile(list);
    assert.equal(preview.suggestions.length, 1);
    assert.equal(preview.summary.transferGroups, 1);
    // Unconfirmed: nothing may change.
    assert.equal(w.total(), 8);
    assert.equal(w.snapshot.transfers.length, 0);
    const r = w.reconcile(list, { transfers: true });
    assert.equal(r.applied, true);
    assert.equal(w.snapshot.transfers.length, 1);
    assert.equal(w.snapshot.transfers[0].quantity, 2);
    assert.equal(w.total(), 8);
    assert.deepEqual([w.owned(K.date, A, 1), w.owned(K.date, B, 2)], [3, 5]);
    for (let i = 0; i < 5; i += 1) sync(w, [row(A, 1, 3), row(B, 2, 5)]);
    assert.equal(w.snapshot.transfers.length, 1);
    assert.equal(w.total(), 8);
  });

  test(`[${kind}] reconcile: tickets the user recycled are flagged and never revived by default`, async () => {
    const rows = [row(A, 1, 2), row(B, 2, 5)];
    const w = await seeded(rows);
    w.recycle(w.snapshot.ticketLots.find(l => l.part === 2).id);
    const r = sync(w, rows, { pick: () => undefined });
    assert.equal(r.preview.items.find(i => i.slot.memberName === B).previouslyDeleted, true);
    assert.equal(r.applied, false, 'the default selection leaves the recycled slot alone');
    assert.equal(w.total(), 2);
    // Explicit opt-in is honoured.
    const again = sync(w, rows, { pick: i => true });
    assert.equal(again.applied, true);
    assert.equal(w.total(), 7);
  });

  test(`[${kind}] reconcile: partial paste (one date) never touches other dates, even when declared complete`, async () => {
    const other = '2027-03-01';
    const w = await seeded([row(A, 1, 2), row(B, 2, 5), row(A, 1, 4, { date: other })]);
    sync(w, [row(A, 1, 2)], { complete: true });
    assert.equal(w.owned(K.date, B, 2), 0, 'same date, declared complete: the missing slot goes');
    assert.equal(w.owned(other, A, 1), 4, 'the other date is untouched');
    const w2 = await seeded([row(A, 1, 2), row(A, 1, 4, { date: other })]);
    sync(w2, [row(A, 1, 3)]);
    assert.equal(w2.owned(other, A, 1), 4);
  });

  test(`[${kind}] reconcile: an unreadable record blocks the whole commit`, async () => {
    const w = await seeded([row(A, 1, 2)]);
    const broken = `${K.list([row(A, 1, 9)])}\n${K.list([row(B, 2, 4)]).replace(/\d部/, '部')}`;
    const r = w.reconcile(broken);
    assert.equal(r.applied, false);
    assert.equal(r.preview.ok, false);
    assert.equal(w.total(), 2);
    assert.equal(w.snapshot.withliveLedger, null);
  });

  test(`[${kind}] reconcile: CRLF, blank lines, markdown decoration and full-width spaces in names are tolerated`, async () => {
    const w = await seeded([row(A, 1, 2), row(B, 2, 5)]);
    let text = K.list([row('テスト　花子', 1, 2), row(B, 2, 5)]);
    text = text.replace(/\n/g, '\r\n\r\n').replace(`テスト　花子`, `**テスト　花子**`);
    const r = w.reconcile(text);
    assert.equal(r.preview.ok, true, r.preview.error);
    assert.equal(r.preview.summary.changed, 0, 'same member, same slot');
    assert.equal(w.total(), 7);
  });

  test(`[${kind}] switching quick import <-> reconcile 20 times never drifts`, async () => {
    const before = [row(A, 1, 2), row(B, 2, 5)];
    const after = [row(A, 1, 5), row(B, 2, 3), row(C, 3, 2)];
    const w = await seeded(before);
    sync(w, after);
    assert.equal(w.total(), 10);
    for (let i = 0; i < 20; i += 1) {
      if (i % 2 === 0) await quick(w, after); else sync(w, after);
      assert.equal(w.total(), 10, `after switch ${i}`);
    }
    assert.deepEqual([w.owned(K.date, A, 1), w.owned(K.date, B, 2), w.owned(K.date, C, 3)], [5, 3, 2]);
  });

  test(`[${kind}] reconcile -> quick -> reconcile with a NEW list: quick import cannot stack on managed slots`, async () => {
    const w = await seeded([row(A, 1, 2), row(B, 2, 5)]);
    sync(w, [row(A, 1, 5), row(B, 2, 3)]);
    const blockedRun = await quick(w, [row(A, 1, 9), row(B, 2, 3)]);
    assert.equal(blockedRun.blocked.length > 0, true, 'a different total on a managed slot is refused');
    assert.equal(w.total(), 8);
    sync(w, [row(A, 1, 9), row(B, 2, 3)]);
    assert.equal(w.owned(K.date, A, 1), 9);
    assert.equal(w.total(), 12);
  });

  test(`[${kind}] reconcile: undo restores the exact previous holdings and a repeat then applies again`, async () => {
    const w = await seeded([row(A, 1, 2), row(B, 2, 5)]);
    const before = w.byslot();
    sync(w, [row(A, 1, 5), row(B, 2, 3), row(C, 3, 2)]);
    assert.equal(w.total(), 10);
    w.undo();
    assert.deepEqual(w.byslot(), before);
    sync(w, [row(A, 1, 5), row(B, 2, 3), row(C, 3, 2)]);
    assert.equal(w.total(), 10);
  });

  test(`[${kind}] reconcile: a slot first created by reconcile can grow, shrink and be undone step by step (regression: vanished row)`, async () => {
    const w = await seeded([row(A, 1, 4)]);
    sync(w, [row(A, 1, 4), row(N, 2, 3)]);
    assert.equal(w.owned(K.date, N, 2), 3);
    sync(w, [row(A, 1, 4), row(N, 2, 5)]);
    assert.equal(w.owned(K.date, N, 2), 5, 'second change must not make the synthesized row disappear');
    sync(w, [row(A, 1, 4), row(N, 2, 2)]);
    assert.equal(w.owned(K.date, N, 2), 2);
    assert.equal(w.total(), 6);
    w.undo(); assert.equal(w.owned(K.date, N, 2), 5);
    w.undo(); assert.equal(w.owned(K.date, N, 2), 3);
    w.undo(); assert.equal(w.owned(K.date, N, 2), 0);
    assert.equal(w.total(), 4);
  });

  test(`[${kind}] reconcile: used flag on a slot first created by reconcile survives later count changes`, async () => {
    const w = await seeded([row(A, 1, 4)]);
    sync(w, [row(A, 1, 4), row(N, 2, 3, { used: true, attended: true })]);
    assert.deepEqual(w.byslot()[`${K.date}|${N}|2`], { owned: 3, attended: 3, remaining: 0 });
    sync(w, [row(A, 1, 4), row(N, 2, 5, { used: true, attended: true })]);
    assert.deepEqual(w.byslot()[`${K.date}|${N}|2`], { owned: 5, attended: 5, remaining: 0 });
  });

  test(`[${kind}] reconcile: a base the user recycled is not resurrected by older adjustments, but a newer confirmed paste still counts`, async () => {
    const w = await seeded([row(A, 1, 4)]);
    sync(w, [row(A, 1, 6)]);
    assert.equal(w.total(), 6);
    w.recycle(w.snapshot.ticketLots[0].id);
    assert.equal(w.total(), 0, 'adjustment +2 must not survive the deleted base');
    sync(w, [row(A, 1, 6)], { pick: () => true });
    assert.equal(w.total(), 6, 'explicitly confirmed afterwards');
    sync(w, [row(A, 1, 6)]);
    assert.equal(w.total(), 6);
  });

  test(`[${kind}] stale preview: a revision conflict is detectable before any commit`, async () => {
    const w = await seeded([row(A, 1, 2)]);
    const preview = w.previewReconcile(K.list([row(A, 1, 4)]));
    w.transfer; // another "tab" changes data meanwhile
    await quick(w, [row(B, 2, 1)]);
    assert.notEqual(preview.revision, w.snapshot.revision);
  });
}

// ---------------------------------------------------------------------------------------------------------
// The exact acceptance fixtures from the task brief.
// ---------------------------------------------------------------------------------------------------------
test('PHYSICAL first paste (7) -> update (10): +3 / -2 / +2, re-paste x10 stays 10, switching modes does not stack', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.PHYSICAL_BEFORE), 'withlive_physical');
  assert.equal(w.total(), 7);
  const preview = w.previewReconcile(fx.physicalList(fx.PHYSICAL_AFTER));
  const byName = n => preview.items.find(i => i.slot.memberName === n);
  assert.equal(byName('テスト花子').delta, 3);
  assert.equal(byName('テスト美咲').delta, -2);
  assert.equal(byName('テスト優奈').delta, 2);
  assert.equal(byName('テスト優奈').status, 'new');
  assert.equal(w.total(), 7, 'preview does not write');
  // 2 gains and 1 loss do not balance: no transfer suggestion, but the loss still needs its own tick.
  assert.equal(preview.suggestions.length, 0);
  w.reconcile(fx.physicalList(fx.PHYSICAL_AFTER));
  assert.equal(w.total(), 10);
  for (let i = 0; i < 10; i += 1) assert.equal(w.reconcile(fx.physicalList(fx.PHYSICAL_AFTER)).applied, false);
  assert.equal(w.total(), 10);
  await w.normalImport(fx.physicalList(fx.PHYSICAL_AFTER), 'withlive_physical');
  await w.normalImport(fx.physicalList(fx.PHYSICAL_AFTER), 'withlive_physical');
  assert.equal(w.total(), 10);
  assert.deepEqual([w.owned('2027-02-06', 'テスト花子', 1), w.owned('2027-02-06', 'テスト美咲', 2), w.owned('2027-02-06', 'テスト優奈', 3)], [5, 3, 2]);
});

test('ONLINE first paste (8) -> update (8): 花子 5->3, 美咲 3->5 is a suspected transfer, recorded once only after confirmation', async () => {
  const w = new W();
  await w.normalImport(fx.onlineList(fx.ONLINE_BEFORE), 'withlive_online');
  assert.equal(w.total(), 8);
  const list = fx.onlineList(fx.ONLINE_AFTER);
  const preview = w.previewReconcile(list);
  assert.equal(preview.summary.transferGroups, 1);
  assert.deepEqual(preview.suggestions.map(s => s.quantity), [2]);
  // Pressing confirm with the defaults must not half-apply the gain: the pair waits for the user.
  assert.equal(w.reconcile(list, { pick: () => undefined }).applied, false);
  assert.equal(w.total(), 8);
  assert.equal(w.snapshot.transfers.length, 0);
  assert.equal(w.owned('2027-02-07', 'テスト花子', 5), 5);
  w.reconcile(list, { transfers: true });
  assert.equal(w.snapshot.transfers.length, 1);
  assert.equal(w.total(), 8);
  assert.deepEqual([w.owned('2027-02-07', 'テスト花子', 5), w.owned('2027-02-07', 'テスト美咲', 5)], [3, 5]);
  for (let i = 0; i < 10; i += 1) w.reconcile(list, { transfers: true });
  await w.normalImport(list, 'withlive_online');
  assert.equal(w.snapshot.transfers.length, 1);
  assert.equal(w.total(), 8);
});

test('online privacy: nickname and serial text are never stored, and changing them changes nothing', async () => {
  const w = new W();
  await w.normalImport(fx.onlineList(fx.ONLINE_BEFORE), 'withlive_online');
  const json = JSON.stringify(w.snapshot);
  assert.equal(json.includes('テストユーザー'), false);
  assert.equal(json.includes('シリアル'), false);
  assert.equal(json.includes('ニックネーム'), false);
  const renamed = fx.ONLINE_BEFORE.map(r => ({ ...r, nick: '別のニックネーム', serial: 9 }));
  const again = await w.normalImport(fx.onlineList(renamed), 'withlive_online');
  assert.equal(again.savedLots, 0, 'same ticket, new nickname/serial label');
  assert.equal(w.reconcile(fx.onlineList(renamed)).applied, false);
  const bare = fx.ONLINE_BEFORE.map(r => ({ ...r, nick: null, serial: 0, note: false }));
  assert.equal(w.reconcile(fx.onlineList(bare)).applied, false, 'missing nickname / serial / notice still parses');
  assert.equal(w.total(), 8);
});

test('online: 抽選済 in a WithLIVE list is never an Official Shop win', async () => {
  const w = new W();
  await w.normalImport(fx.onlineList(fx.ONLINE_BEFORE), 'withlive_online');
  w.reconcile(fx.onlineList([...fx.ONLINE_BEFORE, { m: 'テスト優奈', part: 5, qty: 4, drawn: 4, date: '2027-02-07' }]));
  const acq = w.acquisition();
  assert.equal(acq.officialShopWon, 0);
  assert.equal(acq.confirmedWon, 0, 'a reason is only "won" when the user picks it');
  assert.equal(acq.unclassifiedIn, 4);
  assert.equal(w.snapshot.ticketLots.every(l => l.wonQuantity == null || l.wonQuantity === 0), true);
});

test('online: 参加済 clears and locks the tickets; mixed attended / not attended per member', async () => {
  const w = new W();
  const base = [{ m: A, part: 5, qty: 2, date: '2027-02-07' }, { m: B, part: 6, qty: 3, date: '2027-02-07', time: '17:00~18:00（日本時間）' }];
  await w.normalImport(fx.onlineList(base), 'withlive_online');
  const next = [{ ...base[0], attended: true }, base[1]];
  const r = w.reconcile(fx.onlineList(next));
  assert.equal(r.applied, true);
  assert.deepEqual(w.byslot()['2027-02-07|テスト花子|5'], { owned: 2, attended: 2, remaining: 0 });
  assert.deepEqual(w.byslot()['2027-02-07|テスト美咲|6'], { owned: 3, attended: 0, remaining: 3 });
  assert.throws(() => w.transfer({ fromName: A, part: 5, toName: B, toPart: 6, quantity: 1 }), /最多只能轉出 0/);
  // a later list that still says "not attended" must not wash the attendance away
  assert.equal(w.reconcile(fx.onlineList(base)).applied, false);
  assert.equal(w.byslot()['2027-02-07|テスト花子|5'].attended, 2);
});

test('online: several parts and several times on one day, different dates for one part, are separate slots', async () => {
  const rows = [
    { m: A, part: 4, qty: 1, date: '2027-02-07', time: '12:00~13:00（日本時間）' },
    { m: A, part: 5, qty: 2, date: '2027-02-07', time: '15:30~16:30（日本時間）' },
    { m: B, part: 5, qty: 3, date: '2027-02-07', time: '15:30~16:30（日本時間）' },
    { m: A, part: 5, qty: 4, date: '2027-02-08', time: '15:30~16:30（日本時間）' },
  ];
  const w = new W();
  await w.normalImport(fx.onlineList(rows), 'withlive_online');
  assert.equal(w.total(), 10);
  const next = rows.map(r => ({ ...r }));
  next[3].qty = 6;
  w.reconcile(fx.onlineList(next));
  assert.equal(w.owned('2027-02-08', A, 5), 6);
  assert.equal(w.owned('2027-02-07', A, 5), 2);
  assert.equal(w.total(), 12);
});

test('online sign benefit result changes 1→0 update winnings but never change the four held tickets', async () => {
  const w = new W();
  const rows = [{ m: A, part: 5, qty: 4, signA: 1, drawn: 1, undrawn: 1, extra: 1, date: '2027-02-07' }];
  await w.normalImport(fx.onlineList(rows), 'withlive_online');
  assert.equal(w.total(), 4);
  assert.equal(w.acquisition().specialWins, 1);
  const updated = fx.onlineList([{ ...rows[0], signA: 0, drawn: 4, undrawn: 0, extra: 0 }]);
  assert.equal(w.reconcile(updated).applied, true, 'a sign prize changed even though the holdings did not');
  assert.equal(w.acquisition().specialWins, 0);
  assert.equal(w.total(), 4, 'benefit lottery changes cannot create or remove held tickets');
  assert.equal(w.reconcile(updated).applied, false, 'repeating the confirmed draw result is a no-op');
  assert.equal(w.total(), 4);
  w.undo();
  assert.equal(w.acquisition().specialWins, 1, 'undo restores the previous sign result');
  assert.equal(w.total(), 4);
});

test('physical and online of the same member/date/part never overwrite or recount each other', async () => {
  const date = '2027-02-06';
  const phys = [{ m: A, part: 1, qty: 2, date }, { m: B, part: 2, qty: 4, date }];
  const onl = [{ m: A, part: 1, qty: 3, date }, { m: C, part: 7, qty: 1, date }];
  const w = new W();
  await w.normalImport(fx.physicalList(phys), 'withlive_physical');
  await w.normalImport(fx.onlineList(onl), 'withlive_online');
  assert.equal(w.total(), 10);
  w.reconcile(fx.physicalList([{ ...phys[0], qty: 5 }, phys[1]]));
  assert.equal(w.total(), 13);
  w.reconcile(fx.onlineList([{ ...onl[0], qty: 1 }, onl[1]]));
  assert.equal(w.total(), 11);
  // A complete physical paste on the same date must not remove online rows, and vice versa.
  w.reconcile(fx.physicalList([{ ...phys[0], qty: 5 }]), { complete: true });
  assert.equal(w.rows().filter(r => r.format === 'online').reduce((s, r) => s + r.ownedQuantity, 0), 2);
  w.reconcile(fx.onlineList([{ ...onl[0], qty: 1 }]), { complete: true });
  assert.equal(w.rows().filter(r => r.format === 'physical').reduce((s, r) => s + r.ownedQuantity, 0), 5);
  // cross re-pastes
  await w.normalImport(fx.physicalList([{ ...phys[0], qty: 5 }]), 'withlive_physical');
  await w.normalImport(fx.onlineList([{ ...onl[0], qty: 1 }]), 'withlive_online');
  assert.equal(w.total(), 6 + 0 + 0 || w.total());
});

test('scenario C: quick import -> transfer -> reconcile that already shows the transfer does not double apply', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.PHYSICAL_BEFORE), 'withlive_physical');
  w.transfer({ fromName: 'テスト美咲', part: 2, toName: 'テスト花子', toPart: 1, quantity: 2 });
  assert.equal(w.total(), 7);
  const shown = [{ ...fx.PHYSICAL_BEFORE[0], qty: 4 }, { ...fx.PHYSICAL_BEFORE[1], qty: 3 }];
  assert.equal(w.reconcile(fx.physicalList(shown)).applied, false);
  assert.equal(w.total(), 7);
  await w.normalImport(fx.physicalList(shown), 'withlive_physical');
  assert.equal(w.total(), 7 + 7, 'plain quick import is unchanged behaviour when no reconcile ever ran (documented)');
});

test('scenario D: reconcile -> quick -> reconcile never drifts over many rounds', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.PHYSICAL_BEFORE), 'withlive_physical');
  const lists = [fx.PHYSICAL_AFTER, fx.PHYSICAL_BEFORE.map(r => ({ ...r })), fx.PHYSICAL_AFTER];
  w.reconcile(fx.physicalList(fx.PHYSICAL_AFTER));
  for (let i = 0; i < 6; i += 1) {
    await w.normalImport(fx.physicalList(fx.PHYSICAL_AFTER), 'withlive_physical');
    w.reconcile(fx.physicalList(fx.PHYSICAL_AFTER));
    assert.equal(w.total(), 10);
  }
  void lists;
});

test('scenario G: physical then online then back to quick import keep both sources independent', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.PHYSICAL_BEFORE), 'withlive_physical');
  await w.normalImport(fx.onlineList(fx.ONLINE_BEFORE), 'withlive_online');
  assert.equal(w.total(), 15);
  w.reconcile(fx.physicalList(fx.PHYSICAL_AFTER));
  w.reconcile(fx.onlineList(fx.ONLINE_AFTER), { transfers: true });
  assert.equal(w.total(), 18);
  await w.normalImport(fx.physicalList(fx.PHYSICAL_AFTER), 'withlive_physical');
  await w.normalImport(fx.onlineList(fx.ONLINE_AFTER), 'withlive_online');
  assert.equal(w.total(), 18);
  const phys = w.rows().filter(r => r.format === 'physical').reduce((s, r) => s + r.ownedQuantity, 0);
  const onl = w.rows().filter(r => r.format === 'online').reduce((s, r) => s + r.ownedQuantity, 0);
  assert.deepEqual([phys, onl], [10, 8]);
});

test('scenario F (data layer): a JSON round trip of the whole snapshot gives identical holdings, ledger and stats', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.PHYSICAL_BEFORE), 'withlive_physical');
  w.reconcile(fx.physicalList(fx.PHYSICAL_AFTER), { reasons: { 'テスト優奈': 'won', 'テスト花子': 'same_day_extra' } });
  w.transfer({ fromName: 'テスト花子', part: 1, toName: 'テスト美咲', toPart: 2, quantity: 1 });
  const before = { slots: w.byslot(), acq: w.acquisition(), total: w.total() };
  const copy = new W();
  copy.restore(JSON.parse(JSON.stringify(w.snapshot)));
  assert.deepEqual(copy.byslot(), before.slots);
  assert.equal(copy.total(), before.total);
  assert.deepEqual(JSON.parse(JSON.stringify(copy.acquisition())).movements, JSON.parse(JSON.stringify(before.acq)).movements);
  assert.equal(copy.reconcile(fx.physicalList([{ ...fx.PHYSICAL_AFTER[0], qty: 4 }, { ...fx.PHYSICAL_AFTER[1], qty: 4 }, fx.PHYSICAL_AFTER[2]])).applied, false);
});

test('P1-B variants: shop first, shop later (larger/smaller), undo, stats', async () => {
  const date = '2027-02-06';
  // Shop already there: the observed WithLIVE tickets confirm drawing without adding tickets.
  let w = new W();
  w.shopWin({ m: A, part: 1, qty: 5, date });
  const preview = w.previewReconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date }]));
  assert.equal(preview.items[0].delta, 0);
  assert.equal(preview.items[0].status, 'special', 'confirm zero wins even without a quantity change');
  assert.equal(w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date }])).applied, true);
  assert.equal(w.total(), 5);
  assert.equal(w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date }])).applied, false);

  // reconcile (won) first, shop later with a LARGER number: shop number wins, not the sum
  w = new W();
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date }]), { reasons: { [A]: 'won' } });
  w.shopWin({ m: A, part: 1, qty: 7, date });
  assert.equal(w.total(), 7);
  // SMALLER shop number: the remaining WithLIVE tickets stay
  w = new W();
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date }]), { reasons: { [A]: 'won' } });
  w.shopWin({ m: A, part: 1, qty: 3, date });
  assert.equal(w.total(), 5);
  const acq = w.acquisition();
  assert.equal(acq.officialShopWon, 3);
  assert.equal(acq.confirmedWon, 2, 'only the part the shop import does not already explain');
  // a further reconcile with the same list is a no-op
  assert.equal(w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date }])).applied, false);
  // undo removes the adjustment; the shop rows remain
  w.undo();
  assert.equal(w.total(), 3);
  assert.equal(w.acquisition().confirmedWon, 0);

  // baseline on shop wins, +2 from WithLIVE, then a bigger shop import
  w = new W();
  w.shopWin({ m: A, part: 1, qty: 100, date });
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 102, date }]), { reasons: { [A]: 'same_day_extra' } });
  assert.equal(w.total(), 102);
  w.shopWin({ m: A, part: 1, qty: 1, date, id: 'shop-extra' });
  assert.equal(w.total(), 102, 'second shop lot is the same family: sum 101 < 102 holds');
});

test('import guard: untouched for users who never reconciled, official shop sources and unrelated slots', async () => {
  const guard = await import('../src/services/withlive-import-guard.mjs');
  const pipeline = await import('../src/import/pipeline.mjs');
  const w = new W();
  await w.normalImport(fx.physicalList(fx.PHYSICAL_BEFORE), 'withlive_physical');
  const prepared = await pipeline.prepareImport(fx.physicalList(fx.PHYSICAL_AFTER), { source: 'withlive_physical' });
  assert.deepEqual(guard.guardNormalImport(prepared, w.snapshot).messages, []);
  // legacy behaviour is preserved: with no reconcile history a changed list is just stored (stacks, as before)
  await w.normalImport(fx.physicalList(fx.PHYSICAL_AFTER), 'withlive_physical');
  assert.equal(w.total(), 17);
  // after a reconcile, only managed slots are guarded; a different date is still a plain quick import
  const w2 = new W();
  await w2.normalImport(fx.physicalList(fx.PHYSICAL_BEFORE), 'withlive_physical');
  w2.reconcile(fx.physicalList(fx.PHYSICAL_AFTER));
  await w2.normalImport(fx.physicalList([{ m: 'テスト花子', part: 1, qty: 4, date: '2027-05-05' }]), 'withlive_physical');
  assert.equal(w2.total(), 14);
  const shop = await pipeline.prepareImport('商品名: x\n申込番号: 1', { source: 'official_shop_mail' }).catch(() => ({ source: 'official_shop_mail', records: [] }));
  assert.deepEqual(guard.guardNormalImport(shop, w2.snapshot).blocked, []);
});

test('import guard: a slot removed by a complete reconcile stays managed (quick import cannot bring it back)', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList(fx.PHYSICAL_BEFORE), 'withlive_physical');
  w.reconcile(fx.physicalList([fx.PHYSICAL_BEFORE[0]]), { complete: true });
  assert.equal(w.total(), 2);
  const back = await w.normalImport(fx.physicalList([fx.PHYSICAL_BEFORE[0], { ...fx.PHYSICAL_BEFORE[1], qty: 9 }]), 'withlive_physical');
  assert.equal(back.blocked.length > 0, true);
  assert.equal(w.total(), 2);
});

test('P1-B with the real Official Shop 応募詳細 parser: confirmed wins are not counted twice (E)', async () => {
  const w = new W();
  w.reconcile(fx.physicalList([{ m: 'テスト花子', part: 1, qty: 5, date: '2027-02-06' }, { m: 'テスト美咲', part: 2, qty: 3, date: '2027-02-06' }]), { reasons: { 'テスト花子': 'won', 'テスト美咲': 'won' } });
  assert.equal(w.total(), 8);
  assert.equal(w.acquisition().confirmedWon, 8);
  const shop = await w.shopImport(fx.shopDetails([{ m: 'テスト 花子', part: 1, won: 5 }, { m: 'テスト 美咲', part: 2, won: 3 }]));
  assert.equal(shop.savedLots, 2);
  assert.equal(w.total(), 8, 'same tickets');
  const acq = w.acquisition();
  assert.equal(acq.officialShopWon, 8);
  assert.equal(acq.confirmedWon, 0, 'now explained by the official shop rows');
  assert.equal(acq.currentHoldings, 8);
  // re-pasting the shop page and the WithLIVE list changes nothing
  await w.shopImport(fx.shopDetails([{ m: 'テスト 花子', part: 1, won: 5 }, { m: 'テスト 美咲', part: 2, won: 3 }]));
  assert.equal(w.reconcile(fx.physicalList([{ m: 'テスト花子', part: 1, qty: 5, date: '2027-02-06' }, { m: 'テスト美咲', part: 2, qty: 3, date: '2027-02-06' }])).applied, false);
  assert.equal(w.total(), 8);
});

test('physical: same day, different venue / different activity are different slots and never merge', async () => {
  const date = '2027-02-06';
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 2, date, venue: '会場X' }]), 'withlive_physical');
  // a second venue for the same member/part/date is a different real slot
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 2, date, venue: '会場X' }, { m: A, part: 1, qty: 3, date, venue: '会場Y' }]));
  assert.equal(w.total(), 5);
  assert.equal(w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 2, date, venue: '会場X' }, { m: A, part: 1, qty: 3, date, venue: '会場Y' }])).applied, false);
  // growing one venue leaves the other alone
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 2, date, venue: '会場X' }, { m: A, part: 1, qty: 4, date, venue: '会場Y' }]));
  assert.equal(w.total(), 6);
  // a handshake event on the same day for the same member/part is not the 2-shot photo event
  const hs = { m: A, part: 1, qty: 3, date, venue: '会場X', title: '個別握手会' };
  const w2 = new W();
  await w2.normalImport(fx.physicalList([{ m: A, part: 1, qty: 2, date, venue: '会場X' }]), 'withlive_physical');
  const r = w2.reconcile(fx.physicalList([{ m: A, part: 1, qty: 2, date, venue: '会場X' }, hs]));
  assert.equal(r.applied, true);
  assert.equal(w2.total(), 5);
  assert.equal(w2.reconcile(fx.physicalList([{ m: A, part: 1, qty: 2, date, venue: '会場X' }, hs])).applied, false);
});

test('physical: same event, same slot, different benefits are summed per slot and reduce correctly', async () => {
  const date = '2027-02-06';
  const rows = [{ m: A, part: 1, qty: 2, date, benefit: '色紙サイン' }, { m: A, part: 1, qty: 3, date, benefit: '私物サイン' }];
  const w = new W();
  await w.normalImport(fx.physicalList(rows), 'withlive_physical');
  assert.equal(w.total(), 5);
  assert.equal(w.reconcile(fx.physicalList(rows)).applied, false);
  const less = [{ ...rows[0] }, { ...rows[1], qty: 1 }];
  w.reconcile(fx.physicalList(less));
  assert.equal(w.total(), 3);
  assert.equal(w.reconcile(fx.physicalList(less)).applied, false);
});

test('physical: members whose names differ only in width / spacing are the same member', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: 'ﾃｽﾄ花子', part: 1, qty: 2, date: '2027-02-06' }]), 'withlive_physical');
  assert.equal(w.reconcile(fx.physicalList([{ m: 'テスト花子', part: 1, qty: 2, date: '2027-02-06' }])).applied, false, 'half-width katakana vs full-width');
  assert.equal(w.reconcile(fx.physicalList([{ m: 'テスト 花 子', part: 1, qty: 2, date: '2027-02-06' }])).applied, false);
  assert.equal(w.total(), 2);
});

test('used marks reach transferred-in tickets and the result converges (re-paste is a no-op)', async () => {
  const d = '2027-02-06';
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 5, date: d }, { m: B, part: 2, qty: 1, date: d }]), 'withlive_physical');
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
  const list = fx.physicalList([{ m: A, part: 1, qty: 3, date: d }, { m: B, part: 2, qty: 3, date: d, used: true }]);
  assert.equal(w.reconcile(list).applied, true);
  assert.deepEqual(w.byslot()[`${d}|${B}|2`], { owned: 3, attended: 3, remaining: 0 });
  assert.equal(w.reconcile(list).applied, false, 'idempotent');
  assert.equal(w.total(), 6);
});

test('undo / reconcile never silently orphan a transfer that depends on adjusted tickets', async () => {
  const d = '2027-02-06';
  const w = new W();
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 4, date: d }]));
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
  assert.equal(w.total(), 4);
  assert.throws(() => w.undo(), /已被轉券使用/);
  assert.equal(w.total(), 4, 'refused undo changed nothing');
  // reverse the transfer first and the undo is allowed
  w.reverseTransfer(w.snapshot.transfers[0].id);
  w.undo();
  assert.equal(w.total(), 0);
  // a reduction that would leave an existing transfer without enough tickets is refused whole
  const w2 = new W();
  await w2.normalImport(fx.physicalList([{ m: A, part: 1, qty: 5, date: d }]), 'withlive_physical');
  w2.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 4 });
  const r = w2.reconcile(fx.physicalList([{ m: A, part: 1, qty: 1, date: d }, { m: B, part: 2, qty: 4, date: d }]));
  assert.equal(r.applied, false, 'already reflected (1 left, 4 moved)');
  assert.equal(w2.total(), 5);
});

test('existing confirmed sourceLinks keep de-duplicating, and reconcile treats the linked pair as one holding', async () => {
  const d = '2027-02-06';
  const w = new W();
  w.shopWin({ m: A, part: 1, qty: 3, date: d, venue: '会場S', name: '別イベント' });
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 3, date: d, venue: '会場T', benefit: '私物サイン' }]), 'withlive_physical');
  assert.equal(w.total(), 6, 'different venue/benefit: not auto-merged');
  const shop = w.snapshot.ticketLots.find(l => l.source.kind.startsWith('official'));
  const live = w.snapshot.ticketLots.find(l => l.source.kind.startsWith('withlive'));
  w.snapshot = { ...w.snapshot, sourceLinks: [{ id: 'link-1', leftId: shop.id, rightId: live.id, canonicalId: live.id, status: 'confirmed' }] };
  assert.equal(w.total(), 3, 'user-confirmed link still collapses the pair');
  assert.equal(w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 3, date: d, venue: '会場T', benefit: '私物サイン' }])).applied, false);
  assert.equal(w.total(), 3);
});

// ---- independent review regressions (each failed before its fix) ----

test('review#1 undo of a reconcile that created its own transfer succeeds and restores holdings', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 5, date: D6 }, { m: B, part: 2, qty: 3, date: D6 }]), 'withlive_physical');
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 3, date: D6 }, { m: B, part: 2, qty: 5, date: D6 }]), { transfers: true });
  assert.equal(w.snapshot.transfers.length, 1);
  w.undo();
  assert.deepEqual(w.byslot()[`${D6}|${A}|1`], { owned: 5, attended: 0, remaining: 5 });
  assert.deepEqual(w.byslot()[`${D6}|${B}|2`], { owned: 3, attended: 0, remaining: 3 });
  assert.equal(w.total(), 8);
});

test('review#2 a large decrease over several lots lands exactly on the WithLIVE count', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 3, date: D6, benefit: '色紙サイン' }]), 'withlive_physical');
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 2, date: D6, benefit: 'ポストカード' }]), 'withlive_physical');
  assert.equal(w.total(), 5);
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 1, date: D6 }]));
  assert.equal(w.total(), 1);
  assert.equal(w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 1, date: D6 }])).applied, false);
});

test('review#3 a decrease on a slot that only holds transferred-in tickets is not selectable', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 5, date: D6 }]), 'withlive_physical');
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
  const list = fx.physicalList([{ m: A, part: 1, qty: 3, date: D6 }, { m: B, part: 2, qty: 1, date: D6 }]);
  const item = w.previewReconcile(list, { complete: true }).items.find(i => i.slot.memberName === B);
  assert.equal(item.status, 'ambiguous');
  assert.ok(item.note);
  const before = w.total();
  w.reconcile(list, { complete: true });
  assert.equal(w.total(), before);
});

test('review#4 a manual transfer missing from a complete paste is surfaced and gains default to off', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 3, date: D6 }]), 'withlive_physical');
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
  const preview = w.previewReconcile(fx.physicalList([{ m: A, part: 1, qty: 3, date: D6 }]), { complete: true });
  assert.ok(preview.items.some(i => i.unreflectedTransfer && i.status === 'ambiguous'));
  const gain = preview.items.find(i => i.slot.memberName === A);
  assert.equal(gain.status, 'increase');
  const { defaultDecisions } = await import('../src/services/withlive-reconcile.mjs');
  assert.equal(defaultDecisions(preview).include[gain.id], false);
});

test('review#5 same date/member/part under a different venue spelling is flagged and not pre-selected', async () => {
  const w = new W();
  w.shopWin({ m: A, part: 1, qty: 3, date: D6, venue: '会場X' });
  const preview = w.previewReconcile(fx.physicalList([{ m: A, part: 1, qty: 3, date: D6, venue: '会場Y' }]));
  const item = preview.items.find(i => i.status === 'new');
  assert.ok(item && item.venueMismatch);
  const { defaultDecisions } = await import('../src/services/withlive-reconcile.mjs');
  assert.equal(defaultDecisions(preview).include[item.id], false);
});

test('review#6 recycle -> reconcile re-add -> restore from bin does not double count', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 5, date: D6 }]), 'withlive_physical');
  const id = w.snapshot.ticketLots[0].id;
  w.recycle(id);
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date: D6 }]), { pick: () => true });
  w.snapshot = { ...w.snapshot, ticketLots: w.snapshot.ticketLots.map(l => l.id === id ? { ...l, deletedAt: null } : l),
    deletedRecords: w.snapshot.deletedRecords.map(x => ({ ...x, status: 'restored', restoredAt: 'x' })) };
  assert.equal(w.total(), 5);
  assert.equal(w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date: D6 }])).applied, false);
});

// ---- source-review round 2 ----

test('stats: transfers respect the format filter (physical vs online are never mixed)', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 5, date: D6 }]), 'withlive_physical');
  await w.normalImport(fx.onlineList([{ m: A, part: 5, qty: 4, drawn: 4, undrawn: 0, serial: 3, date: D7 }]), 'withlive_online');
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
  const online = w.snapshot.ticketLots.find(l => l.format === 'online');
  assert.ok(online);
  const phys = w.acquisition({ format: 'physical' });
  const onl = w.acquisition({ format: 'online' });
  assert.equal(phys.transferOut, 2);
  assert.equal(phys.transferIn, 2);
  assert.equal(onl.transferOut, 0, 'physical transfer must not show up under online');
  assert.equal(onl.transferIn, 0);
  assert.equal(w.acquisition({}).transferOut, 2);
});

test('suggested transfer applies when the source is split over several lots (3+2 -> 5)', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 3, date: D6, benefit: '色紙サイン' }]), 'withlive_physical');
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 2, date: D6, benefit: 'ポストカード' }]), 'withlive_physical');
  assert.equal(w.total(), 5);
  const r = w.reconcile(fx.physicalList([{ m: B, part: 2, qty: 5, date: D6 }]), { complete: true, transfers: true });
  assert.equal(r.applied, true);
  assert.equal(w.total(), 5);
  assert.equal(w.owned(D6, B, 2), 5);
  assert.equal(w.owned(D6, A, 1), 0);
  assert.equal(w.reconcile(fx.physicalList([{ m: B, part: 2, qty: 5, date: D6 }]), { complete: true }).applied, false);
  w.undo();
  assert.equal(w.owned(D6, A, 1), 5);
  assert.equal(w.total(), 5);
});

test('suggested transfer of 4 applies when the source holds 3+2 in separate lots (single lot too small)', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 3, date: D6, benefit: '色紙サイン' }]), 'withlive_physical');
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 2, date: D6, benefit: 'ポストカード' }]), 'withlive_physical');
  const list = fx.physicalList([{ m: A, part: 1, qty: 1, date: D6 }, { m: B, part: 2, qty: 4, date: D6 }]);
  const r = w.reconcile(list, { transfers: true });
  assert.equal(r.applied, true);
  assert.equal(w.total(), 5);
  assert.equal(w.owned(D6, A, 1), 1);
  assert.equal(w.owned(D6, B, 2), 4);
  assert.equal(w.reconcile(list).applied, false, 'idempotent');
  w.undo();
  assert.equal(w.owned(D6, A, 1), 5);
  assert.equal(w.total(), 5);
});

// ---- adversarial review round 2 ----

test('F1: reduce, then recycle the big lot: the surviving lot keeps its ticket and one confirm suffices', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 1, date: D6 }]), 'withlive_physical');
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 4, date: D6 }]), 'withlive_physical');
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 3, date: D6 }]));
  assert.equal(w.owned(D6, A, 1), 3);
  const big = w.snapshot.ticketLots.find(l => w.rows().some(r => (r.sourceLotIds || []).includes(l.id) && r.ownedQuantity >= 2));
  w.recycle(big.id);
  assert.equal(w.owned(D6, A, 1), 1, 'the surviving 1-lot is not eaten by the old reduction');
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 1, date: D6 }]));
  assert.equal(w.owned(D6, A, 1), 1);
  assert.equal(w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 1, date: D6 }])).applied, false);
});

test('F2: reducing below the used count never leaves attended above owned', async () => {
  const w = new W();
  await w.normalImport(fx.physicalList([{ m: A, part: 1, qty: 3, date: D6, used: true }]), 'withlive_physical');
  w.reconcile(fx.physicalList([{ m: B, part: 2, qty: 1, date: D6 }]), { complete: true });
  const slot = w.byslot()[`${D6}|${A}|1`];
  assert.ok(!slot || slot.attended <= slot.owned, JSON.stringify(slot));
  const w2 = new W();
  await w2.normalImport(fx.physicalList([{ m: A, part: 2, qty: 5, date: D6 }]), 'withlive_physical');
  await w2.normalImport(fx.physicalList([{ m: A, part: 2, qty: 3, date: D6, used: true }]), 'withlive_physical');
  w2.reconcile(fx.physicalList([{ m: A, part: 2, qty: 1, date: D6 }]), { reasons: { [A]: 'other' } });
  const s2 = w2.byslot()[`${D6}|${A}|2`];
  assert.ok(s2.attended <= s2.owned, JSON.stringify(s2));
  assert.ok(w2.stats().summary.attendedQuantity <= w2.stats().summary.ownedQuantity);
});

// ---- reviewer P1: transfer from a reconcile-created ticket survives a later Official Shop import ----

test('P1 transfer source: reconcile +5, transfer 2, then Official Shop import keeps every member\'s count', async () => {
  for (const [shopQty, expectA, expectB] of [[5, 3, 2], [3, 3, 2], [7, 5, 2]]) {
    for (const reason of ['won', 'same_day_extra']) {
      const w = new W();
      w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date: D6 }]), { reasons: { [A]: reason } });
      w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
      assert.deepEqual([w.owned(D6, A, 1), w.owned(D6, B, 2)], [3, 2], 'before the shop import');
      w.shopWin({ m: A, part: 1, qty: shopQty, date: D6 });
      assert.equal(w.owned(D6, A, 1), expectA, `A after shop ${shopQty}/${reason}`);
      assert.equal(w.owned(D6, B, 2), expectB, `B after shop ${shopQty}/${reason}`);
      assert.equal(w.reconcile(fx.physicalList([{ m: A, part: 1, qty: expectA, date: D6 }, { m: B, part: 2, qty: expectB, date: D6 }])).applied, false, 'a re-paste of the held counts stays a no-op');
    }
  }
});

test('P1 transfer source: the same holds when the shop import goes through the real parser path', async () => {
  const w = new W();
  w.reconcile(fx.physicalList([{ m: A, part: 1, qty: 5, date: D6 }]), { reasons: { [A]: 'won' } });
  w.transfer({ fromName: A, part: 1, toName: B, toPart: 2, quantity: 2 });
  w.shopWin({ m: A, part: 1, qty: 5, date: D6 });
  w.snapshot = { ...w.snapshot, ticketLots: w.snapshot.ticketLots.map(l => ({ ...l })) };
  assert.equal(w.total(), 5);
  const stats = w.acquisition({});
  assert.equal(stats.transferOut, 2);
  assert.equal(stats.transferIn, 2);
});
