const test = require('node:test');
const assert = require('node:assert/strict');
const shop = (id, extra = {}) => ({ id, eventId: 'shop-event', eventDate: '2027-04-11', dateConfidence: 'confirmed', memberId: 'm', memberName: '渡邉葵心', part: 5, format: 'online', activityType: 'talk', wonQuantity: 7, ownedQuantity: null, attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown', paymentStatus: 'unknown', source: { kind: 'official_shop_details' }, ...extra });
const live = (id, extra = {}) => shop(id, { eventId: 'live-event', wonQuantity: null, ownedQuantity: 7, source: { kind: 'withlive_online' }, ...extra });
const snapshot = lots => ({ ticketLots: lots, members: [{id:'m',name:'渡邉葵心'}], events: [], sourceLinks: [], deletedRecords: [] });
test('new Official Shop wins default to owned without assuming attendance or payment', async () => {
 const {normalizeImportedRecord} = await import('../src/domain/model.mjs');
 const {ticketLot} = normalizeImportedRecord({memberName:'渡邉葵心',wonQuantity:7,eventDate:'2027-04-11',eventDateConfidence:'confirmed',part:5}, {kind:'official_shop_details',sourceRecordId:'new'});
 assert.equal(ticketLot.ownedQuantity,7); assert.equal(ticketLot.attendedQuantity,null); assert.equal(ticketLot.participationStatus,'unknown'); assert.equal(ticketLot.paymentStatus,'unknown');
});
test('existing Shop wins count in rankings and charts without rewriting original records', async () => {
 const {calculateStatistics} = await import('../src/services/statistics.mjs');
 const data = snapshot([shop('old')]), original = structuredClone(data);
 const result = calculateStatistics(data);
 assert.equal(result.summary.ownedQuantity,7); assert.equal(result.summary.attendedQuantity,0); assert.equal(result.summary.pendingConfirmationQuantity,0);
 assert.equal(result.rankedMembers[0].ownedQuantity,7); assert.equal(result.memberSeries[0].points[0].cumulativeQuantity,7); assert.deepEqual(data,original);
});
test('matching Shop and WithLIVE quantities are counted once in either import order', async () => {
 const {calculateStatistics} = await import('../src/services/statistics.mjs');
 for (const lots of [[shop('shop'),live('live')],[live('live'),shop('shop')]]) {
  const result = calculateStatistics(snapshot(lots)); assert.equal(result.summary.ownedQuantity,7); assert.equal(result.summary.wonQuantity,7); assert.equal(result.summary.lots,1);
 }
});
test('multiple Shop purchases covered by one WithLIVE total are counted once', async () => {
 const {calculateStatistics} = await import('../src/services/statistics.mjs');
 const result = calculateStatistics(snapshot([shop('a',{wonQuantity:3}),shop('b',{wonQuantity:4}),live('live')]));
 assert.equal(result.summary.ownedQuantity,7); assert.equal(result.summary.wonQuantity,7); assert.equal(result.summary.lots,1);
});
test('manual quantities, deleted tickets and cancellations remain authoritative across sources', async () => {
 const {calculateStatistics} = await import('../src/services/statistics.mjs');
 const edited=shop('a',{ownedQuantity:2,userEdits:{ownedQuantity:{value:2,editedAt:'2026-10-14'}}});
 assert.equal(calculateStatistics(snapshot([edited,live('b')])).summary.ownedQuantity,2);
 for(const extra of [{deletedAt:'2026-10-14'},{paymentStatus:'cancelled'}]) assert.equal(calculateStatistics(snapshot([shop('a',extra),live('b')])).summary.ownedQuantity,0);
 const tombstoned=snapshot([shop('a'),live('b')]); tombstoned.deletedRecords=[{originalId:'a',status:'active'}];
 assert.equal(calculateStatistics(tombstoned).summary.ownedQuantity,0);
});
test('different dates, parts, formats and products are not merged', async () => {
 const {calculateStatistics} = await import('../src/services/statistics.mjs');
 for(const extra of [{eventDate:'2027-04-12'},{part:3},{format:'physical'},{benefit:'サインB'}]) {
  assert.equal(calculateStatistics(snapshot([shop('a',{benefit:'サインA'}),live('b',extra)])).summary.ownedQuantity,14);
 }
 assert.equal(calculateStatistics(snapshot([shop('a'),shop('b'),live('c')])).summary.ownedQuantity,14);
});
test('upcoming known and unknown quantities appear even when attendance is unknown', async () => {
 const {selectScheduleLots} = await import('../src/services/tickets.mjs');
 const rows = [shop('win'),shop('application',{wonQuantity:null}),shop('past',{eventDate:'2020-01-01'}),shop('cancelled',{paymentStatus:'cancelled'})];
 assert.deepEqual(selectScheduleLots(rows,{today:'2026-10-14'}).map(row=>row.id),['win','application']);
});
test('partial electronic coverage and extra electronic tickets never add the same wins twice', async () => {
 const {calculateStatistics} = await import('../src/services/statistics.mjs');
 for(const quantity of [4,9]) {
  const result=calculateStatistics(snapshot([shop('shop'),live('live',{ownedQuantity:quantity})]));
  assert.equal(result.summary.ownedQuantity,Math.max(7,quantity));
 }
});
test('edits and deletions within multiple purchases affect only their own quantity', async () => {
 const {calculateStatistics} = await import('../src/services/statistics.mjs');
 const edited=shop('a',{wonQuantity:3,ownedQuantity:1,userEdits:{ownedQuantity:{value:1,editedAt:'2026-10-14'}}});
 assert.equal(calculateStatistics(snapshot([edited,shop('b',{wonQuantity:4}),live('live')])).summary.ownedQuantity,5);
 assert.equal(calculateStatistics(snapshot([shop('a',{wonQuantity:3,deletedAt:'2026-10-14'}),shop('b',{wonQuantity:4}),live('live')])).summary.ownedQuantity,4);
});
