'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// Synthetic data only. Regression tests for the pre-login hardening pass.

test('complete reconcile never proposes an ambiguously matched holding as absent', async () => {
  const { parseSource } = await import('../src/import/pipeline.mjs');
  const { observeWithLive, diffHoldings } = await import('../src/domain/withlive-ledger.mjs');
  const card = venue => ['テスト成員', `2ショット写真会（${venue}/色紙）`, 'サイン会 × 0', '2025-12-13', '1部', '10:30~', '2枚'].join('\n');
  const records = parseSource('電子チケット一覧\n' + card('会場X') + '\n' + card('会場Y'), 'withlive_physical').records;
  const held = { id: 'held', eventDate: '2025-12-13', memberName: 'テスト成員', part: 1, ownedQuantity: 2, attendedQuantity: 0,
    format: 'physical', activityType: 'photo', venue: '', sources: ['withlive_physical'] };
  const items = diffHoldings(observeWithLive(records), [held], { complete: true });
  assert.ok(items.length >= 2 && items.every(item => item.status === 'ambiguous'), JSON.stringify(items.map(item => item.status)));
  assert.equal(items.some(item => item.status === 'absent'), false, 'a holding that is in the paste is never offered for removal');
});

test('imported counts are parsed strictly (no hex, exponent or blank-to-zero coercion)', async () => {
  const { normalizeImportedRecord } = await import('../src/domain/model.mjs');
  const base = { eventName: 'サイン会', eventDate: '2025-05-17', memberName: 'テスト', part: 1, format: 'online', totalQuantity: 3 };
  const warningsFor = value => {
    try { return normalizeImportedRecord({ ...base, ownedQuantity: value }, { kind: 'withlive_online', sourceRecordId: 's' }).warnings || []; }
    catch (error) { return [error.message]; }
  };
  for (const bad of ['0x10', '1e3', '   ', '-1', '1.5']) {
    const parsed = (() => { try { return normalizeImportedRecord({ ...base, ownedQuantity: bad }, { kind: 'withlive_online', sourceRecordId: 's' }); } catch { return null; } })();
    const owned = parsed?.ticketLot?.ownedQuantity;
    assert.ok(parsed === null || owned === null || owned === undefined || owned === 3, `${JSON.stringify(bad)} must not become a count (got ${owned})`);
    assert.notEqual(owned, 16, 'hex');
    assert.notEqual(owned, 1000, 'exponent');
  }
  assert.ok(warningsFor('0x10') !== undefined);
});

test('statistics survive an edited lot without a source (restored backups may omit it)', async () => {
  const { calculateStatistics } = await import('../src/services/statistics.mjs');
  const shop = { id: 's', eventId: 'e', eventDate: '2025-05-17', memberId: 'm', part: 1, format: 'online', activityType: 'talk',
    source: { kind: 'official_shop_details' }, wonQuantity: 2, ownedQuantity: 2, attendedQuantity: 0, remainingQuantity: 2, participationStatus: 'unattended' };
  const live = { id: 'l', eventId: 'e', eventDate: '2025-05-17', memberId: 'm', part: 1, format: 'online', activityType: 'talk',
    source: { kind: 'withlive_online' }, wonQuantity: null, ownedQuantity: 2, attendedQuantity: 0, remainingQuantity: 2, participationStatus: 'unattended' };
  const sourceless = { ...live, id: 'x', source: undefined, userEdits: { ownedQuantity: { previous: 2, value: 3, editedAt: '2026-01-01T00:00:00Z' } }, ownedQuantity: 3 };
  assert.doesNotThrow(() => calculateStatistics({ members: [{ id: 'm', name: 'テスト' }], events: [], applications: [], deletedRecords: [], transfers: [],
    sourceLinks: [{ id: 'k', status: 'confirmed', leftId: 'x', rightId: 'l', canonicalId: 'l' }],
    ticketLots: [shop, live, sourceless] }));
});

test('filter options include a member that exists only through a transfer', async () => {
  const { calculateStatistics } = await import('../src/services/statistics.mjs');
  const { buildTransferEntry } = await import('../src/services/tickets.mjs');
  const snapshot = {
    members: [{ id: 'a', name: '甲' }], events: [], applications: [], sourceLinks: [], deletedRecords: [], transfers: [],
    ticketLots: [{ id: 'l1', eventId: 'e', eventDate: '2025-05-17', memberId: 'a', memberName: '甲', part: 1, format: 'online', activityType: 'talk',
      source: { kind: 'withlive_online' }, ownedQuantity: 3, attendedQuantity: 0, remainingQuantity: 3, participationStatus: 'unattended' }],
  };
  const sourceRow = calculateStatistics(snapshot).rows.find(row => row.memberId === 'a');
  const { entry, createdMember } = buildTransferEntry(snapshot, {
    sourceId: sourceRow.id, destinationMemberId: '__new__', destinationPart: 2, quantity: 1, destinationMemberName: '乙' });
  const withTransfer = { ...snapshot, members: [...snapshot.members, createdMember], transfers: [entry] };
  const options = calculateStatistics(withTransfer).options.members.map(member => member.memberId);
  assert.ok(options.includes(createdMember.id), 'a member who only received tickets by transfer can be selected: ' + JSON.stringify(options));
  assert.ok(options.includes('a'));
});

test('pasted text keeps in-word underscores', async () => {
  const { parseWithLive } = await import('../src/import/withlive.mjs');
  const card = ['テスト彩海', '個別握手会（会場_A_B/特典_X）', '2025-03-22 4部 13:30~ 6枚'].join('\n');
  const record = parseWithLive(card, 'withlive_physical').records[0];
  assert.match(record.eventName, /会場_A_B/, 'underscores inside a word are text');
});

test('a malformed 申込数 count is not coerced into a number', async () => {
  const { parseOfficialDetails } = await import('../src/import/official-details.mjs');
  const detail = count => ['応募詳細', '【2026年12月26日 幕張】八木愛月 第1部【通常】', `申込数：${count}`, '当選数：1', '単価：1200', '小計：1200'].join('\n');
  const good = parseOfficialDetails(detail('3'));
  assert.equal(good.records.length, 1);
  assert.equal(good.records[0].appliedQuantity, 3, 'the fixture is a parsable detail row');
  for (const value of ['1,2,3', '1e3', '12abc', '0x10', '1.5', '']) {
    const malformed = parseOfficialDetails(detail(value));
    assert.equal(malformed.records.length, 1);
    assert.equal(malformed.records[0].appliedQuantity, null, `${JSON.stringify(value)} must not parse as a numeric prefix`);
    assert.ok((malformed.records[0].validationErrors || []).length > 0, 'malformed count must be reported');
  }
  assert.equal(parseOfficialDetails(detail('1,200枚')).records[0].appliedQuantity, 1200, 'legitimate unit suffix is supported');
});

test('the first edit keeps the original quantity as "previous" across later edits', async () => {
  const { applyTicketPatch } = await import('../src/services/tickets.mjs');
  const lot = { id: 'l', ownedQuantity: 6, attendedQuantity: 0, remainingQuantity: 6, participationStatus: 'unattended', source: { kind: 'withlive_online' } };
  const once = applyTicketPatch(lot, { ownedQuantity: 4 }, '2026-01-01T00:00:00Z');
  const twice = applyTicketPatch(once, { ownedQuantity: 3 }, '2026-01-02T00:00:00Z');
  assert.equal(once.userEdits.ownedQuantity.previous, 6);
  assert.equal(twice.userEdits.ownedQuantity.previous, 6, 'still the original imported total');
  assert.equal(twice.userEdits.ownedQuantity.value, 3);
});

