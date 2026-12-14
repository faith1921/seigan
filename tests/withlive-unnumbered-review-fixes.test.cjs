'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// Synthetic data only. Covers review findings for unnumbered 振替部 slots and headerless cards.
const sessionCard = time => ['テスト有紀', 'サイン会', '2024-06-15', '振替部', `${time}（日本時間）`, '1枚'].join('\n');

test('a headerless physical photo card with a nickname field stays physical', async () => {
  const { detectImportSource } = await import('../src/import/pipeline.mjs');
  const physical = ['テスト成員', '2ショット写真会', '2025-05-17', '1部', '10:30~11:15', '2枚', 'ニックネーム:'].join('\n');
  assert.equal(detectImportSource(physical).source, 'withlive_physical');
});

test('part lines: numbered part wins and unrelated trailing text is not read as a title', async () => {
  const { parseWithLive } = await import('../src/import/withlive.mjs');
  const numberedLater = ['テスト有紀', 'サイン会', '2024-06-15', '振替部', '2部 サイン会', '11:30~12:15', '3枚'].join('\n');
  assert.equal(parseWithLive(numberedLater, 'withlive_online').records[0].part, 2);
  const unrelated = ['テスト有紀', 'サイン会', '2024-06-15', '2部 メモ', '11:30~12:15', '3枚'].join('\n');
  assert.equal(parseWithLive(unrelated, 'withlive_online').records[0].part, null);
});

test('schedule keeps an upcoming unnumbered 振替部 lot', async () => {
  const { selectScheduleLots } = await import('../src/services/tickets.mjs');
  const lot = { id: 'a', eventDate: '2099-01-01', memberName: 'テスト有紀', part: null, partLabel: '振替部', ownedQuantity: 1, remainingQuantity: 1, participationStatus: 'unattended' };
  assert.equal(selectScheduleLots([lot], { today: '2098-12-31' }).length, 1);
  assert.equal(selectScheduleLots([{ ...lot, partLabel: '' }], { today: '2098-12-31' }).length, 0);
});

test('statistics keep two 振替部 sessions of one day as separate participations', async () => {
  const { calculateStatistics } = await import('../src/services/statistics.mjs');
  const lot = (id, time) => ({
    id, eventId: 'event-x', eventDate: '2024-06-15', memberId: 'member-a', part: null, partLabel: '振替部', sessionTime: time,
    format: 'online', activityType: 'talk', source: { kind: 'withlive_online' }, wonQuantity: null,
    ownedQuantity: 1, attendedQuantity: 1, remainingQuantity: 0, participationStatus: 'attended',
  });
  const result = calculateStatistics({
    members: [{ id: 'member-a', name: 'テスト有紀' }], events: [], applications: [], sourceLinks: [], deletedRecords: [], transfers: [],
    ticketLots: [lot('s1', '16:00–17:15'), lot('s2', '18:00–19:15')],
  });
  assert.equal(result.summary.participationParts, 2);
});

test('reconcile: unnumbered slots keep their label, and different sessions are not a venue mismatch', async () => {
  const { parseSource } = await import('../src/import/pipeline.mjs');
  const { observeWithLive, diffHoldings } = await import('../src/domain/withlive-ledger.mjs');
  const observedRecords = parseSource(sessionCard('16:00~17:15'), 'withlive_online').records
    .map(record => ({ ...record, venue: '会場B' }));
  const observed = observeWithLive(observedRecords);
  const held = {
    id: 'held', eventDate: '2024-06-15', memberName: 'テスト有紀', part: null, partLabel: '振替部', sessionTime: '18:00–19:15',
    ownedQuantity: 1, attendedQuantity: 0, format: 'online', activityType: 'talk', venue: '会場A', sources: ['withlive_online'],
  };
  const items = diffHoldings(observed, [held], { complete: true });
  const fresh = items.find(item => item.status === 'new');
  assert.ok(fresh, JSON.stringify(items.map(item => item.status)));
  assert.equal(fresh.venueMismatch, false);
  const absent = items.find(item => item.status === 'absent');
  assert.equal(absent.slot.partLabel, '振替部');
  assert.equal(absent.slot.sessionTime, '18:00–19:15');
});

test('acquisition stats merge a time-less 振替部 row into the only timed session of that day', async () => {
  const { calculateAcquisitionStats } = await import('../src/services/withlive-stats.mjs');
  const lot = (id, time) => ({
    id, eventId: 'event-x', eventDate: '2024-06-15', memberId: 'member-a', part: null, partLabel: '振替部', ...(time ? { sessionTime: time } : {}),
    format: 'online', activityType: 'talk', source: { kind: 'withlive_online' }, wonQuantity: null,
    ownedQuantity: 1, attendedQuantity: 0, remainingQuantity: 1, participationStatus: 'unattended',
  });
  const stats = calculateAcquisitionStats({
    members: [{ id: 'member-a', name: 'テスト有紀' }], events: [], applications: [], sourceLinks: [], deletedRecords: [], transfers: [],
    ticketLots: [lot('t1', '16:00–17:15'), lot('t2', '')],
  });
  const slots = stats.slots || [];
  assert.equal(slots.length, 1, JSON.stringify(slots.map(slot => [slot.partLabel, slot.owned])));
  assert.equal(slots[0].owned, 2);
});

test('a headerless physical 振替部 photo card stays physical', async () => {
  const { detectImportSource } = await import('../src/import/pipeline.mjs');
  const physical = ['テスト成員', '2ショット写真会', '2025-05-17', '振替部', '10:30~11:15', '2枚'].join('\n');
  assert.equal(detectImportSource(physical).source, 'withlive_physical');
});

test('transfer suggestions never target unnumbered 振替部 slots', async () => {
  const { suggestTransfers } = await import('../src/domain/withlive-ledger.mjs');
  const item = (id, delta, part, partLabel = '') => ({
    id, delta, status: delta > 0 ? 'increase' : 'decrease', available: 5,
    fields: { date: '2024-06-15', format: 'online', activity: 'talk', venue: '', part, partLabel },
  });
  assert.deepEqual(suggestTransfers([item('a', 1, null, '振替部'), item('b', -1, 2)]), []);
});

test('participation counts a time-less 振替部 lot with the only timed session of that day once', async () => {
  const { calculateStatistics } = await import('../src/services/statistics.mjs');
  const lot = (id, time) => ({
    id, eventId: 'event-x', eventDate: '2024-06-15', memberId: 'member-a', part: null, partLabel: '振替部', ...(time ? { sessionTime: time } : {}),
    format: 'online', activityType: 'talk', source: { kind: 'withlive_online' }, wonQuantity: null,
    ownedQuantity: 1, attendedQuantity: 1, remainingQuantity: 0, participationStatus: 'attended',
  });
  const result = calculateStatistics({
    members: [{ id: 'member-a', name: 'テスト有紀' }], events: [], applications: [], sourceLinks: [], deletedRecords: [], transfers: [],
    ticketLots: [lot('u1', '16:00–17:15'), lot('u2', '')],
  });
  assert.equal(result.summary.participationParts, 1);
});

test('ticket search finds 振替部 lots and the part count includes them', async () => {
  const { filterHistoryRows } = await import('../src/services/tickets.mjs');
  const { summarizeTicketLots } = await import('../src/domain/model.mjs');
  const row = { id: 'x', eventDate: '2024-06-15', memberName: 'テスト有紀', part: null, partLabel: '振替部', sessionTime: '16:00–17:15', ownedQuantity: 1 };
  assert.equal(filterHistoryRows([row], { query: '振替部' }).length, 1);
  assert.equal(summarizeTicketLots([{ ...row, eventId: 'e', memberId: 'm', attendedQuantity: 0 }]).participationParts, 1);
});

test('a re-pasted card is never skipped: the paste is the latest word, blanks erase nothing', async () => {
  const { prepareImport, refreshStoredLot } = await import('../src/import/pipeline.mjs');
  const card = status => [status, 'テスト有紀', 'サイン会', '2024-06-15', '振替部', '16:00~17:15（日本時間）', '1枚'].filter(Boolean).join('\n');
  const stored = (await prepareImport(card(''))).records[0].ticketLot;
  assert.equal(stored.attendedQuantity, null);
  const used = await prepareImport('予約済みイベント一覧\n' + card('参加済'), { existingRecords: [stored] });
  assert.equal(used.duplicates.length, 1, 'reported as already stored, but still imported');
  assert.equal(used.attendanceUpdates, undefined);
  const raised = refreshStoredLot(stored, used.records[0].ticketLot);
  assert.equal(raised.attendedQuantity, 1);
  assert.equal(raised.participationStatus, 'attended');
  // Latest wins in both directions: a later paste saying 未使用 lowers it again.
  const unused = (await prepareImport('予約済みイベント一覧\n' + card('未使用'), { existingRecords: [raised] })).records[0].ticketLot;
  assert.equal(refreshStoredLot(raised, unused).attendedQuantity, 0);
  // A paste that says nothing about attendance keeps what is stored; notes and confirmed dates are the user's.
  const silent = (await prepareImport(card(''), { existingRecords: [raised] })).records[0].ticketLot;
  const kept = refreshStoredLot({ ...raised, notes: '自己的備註' }, silent);
  assert.equal(kept.attendedQuantity, 1);
  assert.equal(kept.notes, '自己的備註');
  const confirmed = refreshStoredLot({ ...raised, eventDate: '2031-02-03', userEdits: { eventDate: { value: '2031-02-03' } } }, used.records[0].ticketLot);
  assert.equal(confirmed.eventDate, '2031-02-03');
});

test('part and 振替部 label are exclusive; two timed 振替部 sessions get distinct names', async () => {
  const { parseWithLive } = await import('../src/import/withlive.mjs');
  const { partIdentityName } = await import('../src/domain/part-identity.mjs');
  const both = ['テスト有紀', 'サイン会', '2024-06-15 振替部', '2部 サイン会', '11:30~12:15', '3枚'].join('\n');
  const record = parseWithLive(both, 'withlive_online').records[0];
  assert.equal(record.part, 2);
  assert.equal(record.partLabel, undefined, 'a numbered part never carries the 振替部 label');
  assert.equal(partIdentityName('振替部@10:00–11:00'), '振替部 10:00–11:00');
  assert.equal(partIdentityName('振替部@'), '振替部');
  assert.notEqual(partIdentityName('振替部@10:00–11:00'), partIdentityName('振替部@14:00–15:00'));
  assert.equal(partIdentityName('3'), '第 3 部');
});

test('copied WithLIVE screens with buttons import: one-line physical rows and undrawn online cards', async () => {
  const { prepareImport } = await import('../src/import/pipeline.mjs');
  const physical = ['電子チケット一覧', '開催前/開催中', '過去分',
    'テスト彩海', '個別握手会（幕張メッセ）', '2025-03-22 4部 13:30~ 6枚', 'QRコードを表示', '参加券の変更',
    'テスト小麟', '個別握手会（幕張メッセ）', '2025-03-22 5部 15:00~ 3枚', 'QRコードを表示', '参加券の変更'].join('\n');
  const one = await prepareImport(physical);
  assert.deepEqual(one.warnings, []);
  assert.deepEqual(one.records.map(r => [r.valid, r.memberName, r.eventName, r.part, r.totalQuantity, r.participationStatus]),
    [[true, 'テスト彩海', '個別握手会（幕張メッセ）', 4, 6, 'unknown'], [true, 'テスト小麟', '個別握手会（幕張メッセ）', 5, 3, 'unknown']]);
  const split = physical.replace('2025-03-22 4部 13:30~ 6枚', '2025-03-22 4部\n13:30~\n6枚');
  assert.deepEqual((await prepareImport(split)).records.map(r => [r.valid, r.eventName, r.part, r.totalQuantity]),
    [[true, '個別握手会（幕張メッセ）', 4, 6], [true, '個別握手会（幕張メッセ）', 5, 3]], 'multi-line layout still works');
  const online = ['予約済みイベント一覧', 'ニックネーム一括変更', '抽選する', 'テスト彩海', 'サイン会× 0', 'お話し会 × 0', '未抽選 × 3',
    '2025-03-30 7部', '17:00~18:00（日本時間） 3枚', '※終了時間の10分前までしか入室できません。ご注意ください。',
    'ニックネーム: テスト', '参加券の変更', 'ニックネーム変更'].join('\n');
  const undrawn = (await prepareImport(online)).records;
  assert.deepEqual(undrawn.map(r => [r.valid, r.memberName, r.part, r.totalQuantity, r.participationStatus]), [[true, 'テスト彩海', 7, 3, 'unknown']]);
});
