'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

let calendar;
test.before(async () => { calendar = await import('../src/services/calendar-export.mjs'); });

function fixture() {
  return {
    events: [
      { id: 'two-shot', name: 'AKB48 合照會', date: '2026-11-21', dateConfidence: 'confirmed', venue: '幕張メッセ' },
      { id: 'other', name: '未確認時間的活動', date: '2026-11-28', dateConfidence: 'confirmed', venue: '東京' },
      { id: 'online', name: '線上お話し会', date: '2026-12-26', dateConfidence: 'confirmed', venue: '線上' },
    ],
    members: [
      { id: 'm1', name: '小栗有以' }, { id: 'm2', name: '千葉恵里' },
    ],
    ticketLots: [
      { id: 't1', eventId: 'two-shot', memberId: 'm1', eventDate: '2026-11-21', part: 1, benefit: '私物サイン', format: 'physical', ownedQuantity: 2, remainingQuantity: 2, attendedQuantity: 0, participationStatus: 'unattended' },
      { id: 't2', eventId: 'two-shot', memberId: 'm2', eventDate: '2026-11-21', part: 1, benefit: '追加抽選企画:色紙サイン', format: 'physical', ownedQuantity: 3, remainingQuantity: 3, attendedQuantity: 0, participationStatus: 'unattended' },
      { id: 't3', eventId: 'two-shot', memberId: 'm1', eventDate: '2026-11-21', part: 2, benefit: '私物サイン', format: 'physical', ownedQuantity: 1, remainingQuantity: 1, attendedQuantity: 0, participationStatus: 'unattended' },
      { id: 't4', eventId: 'other', memberId: 'm2', eventDate: '2026-11-28', part: 3, benefit: '特典;A,B\\改行\\n測試', format: 'physical', ownedQuantity: 1, remainingQuantity: 1, attendedQuantity: 0, participationStatus: 'unattended' },
      { id: 't5', eventId: 'online', memberId: 'm1', eventDate: '2026-12-26', part: 1, benefit: 'サイン会', format: 'online', ownedQuantity: 1, remainingQuantity: 1, attendedQuantity: 0, participationStatus: 'unattended' },
      { id: 't6', eventId: 'two-shot', memberId: 'm1', eventDate: '2026-11-21', part: 7, benefit: '已使用', format: 'physical', ownedQuantity: 1, remainingQuantity: 0, attendedQuantity: 1, participationStatus: 'attended' },
      { id: 't7', eventId: 'two-shot', memberId: 'm1', eventDate: '2026-11-21', part: 5, benefit: '取消', format: 'physical', ownedQuantity: 1, remainingQuantity: 1, attendedQuantity: 0, participationStatus: 'unattended', paymentStatus: 'cancelled' },
      { id: 't8', eventId: 'two-shot', memberId: 'm1', eventDate: '2026-11-21', part: 6, benefit: '回收桶', format: 'physical', ownedQuantity: 1, remainingQuantity: 1, attendedQuantity: 0, participationStatus: 'unattended', deletedAt: '2026-10-01T00:00:00.000Z' },
      { id: 't9', eventId: 'two-shot', memberId: 'm1', eventDate: '2026-11-21', part: 3, benefit: '過去', format: 'physical', ownedQuantity: 1, remainingQuantity: 1, attendedQuantity: 0, participationStatus: 'unattended' },
    ],
    deletedRecords: [{originalId:'t8'}],
  };
}

test('calendar groups the same event/part into one event without dropping member quantities', () => {
  const rows = [
    { date:'2026-11-21', eventName:'AKB48', venue:'幕張メッセ', kind:'現地', part:1, sessionTime:'10:00–11:15', member:'小栗有以', perk:'私物サイン', won:2 },
    { date:'2026-11-21', eventName:'AKB48', venue:'幕張メッセ', kind:'現地', part:1, sessionTime:'10:00–11:15', member:'千葉恵里', perk:'色紙サイン', won:3 },
    { date:'2026-11-21', eventName:'AKB48', venue:'幕張メッセ', kind:'現地', part:2, sessionTime:'11:30–12:45', member:'小栗有以', perk:'私物サイン', won:1 },
  ];
  const result=calendar.groupCalendarScheduleRows(rows);
  assert.equal(result.length, 3);
  assert.deepEqual(result.map(r=>r.tickets),[2,3,1]);
  assert.deepEqual(result.map(r=>r.member),['小栗有以','千葉恵里','小栗有以']);
  assert.deepEqual(result.map(r=>r.time),[[10,0,11,15],[10,0,11,15],[11,30,12,45]]);
});

test('ICS includes JST as accurate UTC times, unknown time as all day, excludes used/cancelled/deleted', () => {
  const {text,count,allDayCount}=calendar.buildScheduleCalendar(fixture(),{today:'2026-10-15',now:new Date('2026-10-15T00:00:00Z')});
  assert.equal(count,6);
  assert.equal(allDayCount,1);
  assert.equal((text.match(/BEGIN:VEVENT/g)||[]).length,6);
  assert.match(text,/DTSTART:20261121T010000Z/);
  assert.match(text,/DTEND:20261121T021500Z/);
  assert.match(text,/DTSTART:20261121T023000Z/);
  assert.match(text,/DTSTART:20261226T013000Z/);
  assert.match(text,/DTSTART;VALUE=DATE:20261128/);
  assert.match(text,/DTEND;VALUE=DATE:20261129/);
  const unfolded=text.replace(/\r\n /g,'');
  assert.match(unfolded,/SUMMARY:小栗有以 × 2 張 2S合照會/);
  assert.match(unfolded,/SUMMARY:千葉恵里 × 3 張 2S合照會/);
  assert.match(unfolded,/SUMMARY:小栗有以 × 1 張 線上對話會/);
  assert.doesNotMatch(unfolded,/DESCRIPTION:/);
  assert.doesNotMatch(unfolded,/已使用|取消|回收桶/);
  assert.match(unfolded,/LOCATION:幕張メッセ/);
  assert.match(unfolded,/SUMMARY:千葉恵里 × 1 張 未確認時間的活動/);
  assert.ok(text.endsWith('\r\n'));
  for(const line of text.split('\r\n')) {
    assert.ok(new TextEncoder().encode(line).length <= 75,'every folded line must have <=75 octets');
  }
});

test('calendar title sums the same member and part, uses actual venue, and keeps JST session time', () => {
  const snapshot=fixture();
  snapshot.events[0].name='AKB48 Official Shop盤 個別握手会';
  snapshot.ticketLots.push({
    id:'t10',eventId:'two-shot',memberId:'m1',eventDate:'2026-11-21',part:1,
    benefit:'別種特典',format:'physical',ownedQuantity:1,remainingQuantity:1,
    attendedQuantity:0,participationStatus:'unattended',
  });
  const result=calendar.buildScheduleCalendar(snapshot,{today:'2026-10-15',now:new Date('2026-10-15T00:00:00Z')});
  const unfolded=result.text.replace(/\r\n /g,'');
  assert.match(unfolded,/SUMMARY:小栗有以 × 3 張 個別握手會/);
  assert.match(unfolded,/LOCATION:幕張メッセ/);
  assert.match(unfolded,/DTSTART:20261121T010000Z/);
  assert.equal((unfolded.match(/SUMMARY:小栗有以 × 3 張 個別握手會/g)||[]).length,1);
  assert.doesNotMatch(unfolded,/DESCRIPTION:/);
});

test('calendar honors 2S, online talk and actual unknown event names rather than calling everything handshake', () => {
  const make=(eventName,kind='現地',activityType='unknown') => calendar.groupCalendarScheduleRows([{
    date:'2026-11-21',eventName,venue:'幕張メッセ 展示ホール1',kind,activityType,
    part:1,sessionTime:'10:00–11:15',member:'佐藤綺星',won:3,
  }]);
  const fixtureSnapshot = fixture();
  fixtureSnapshot.events[0].name = '69thシングル 2S撮影・個別握手会';
  fixtureSnapshot.events[0].venue = '幕張メッセ 展示ホール1';
  fixtureSnapshot.members[0].name = '佐藤綺星';
  const result = calendar.buildScheduleCalendar(fixtureSnapshot,{today:'2026-10-15',now:new Date('2026-10-15T00:00:00Z')});
  const unfolded=result.text.replace(/\r\n /g,'');
  assert.match(unfolded,/SUMMARY:佐藤綺星 × 2 張 2S合照會/);
  assert.match(unfolded,/LOCATION:幕張メッセ 展示ホール1/);
  assert.equal(make('AKB48')[0].eventName,'AKB48');
  const specific=calendar.groupCalendarScheduleRows([
    { date:'2026-11-21',eventName:'AKB48',venue:'幕張',kind:'現地',activityType:'photo',part:1,sessionTime:'10:00–11:15',member:'佐藤綺星',won:1 },
    { date:'2026-11-21',eventName:'AKB48',venue:'幕張',kind:'現地',activityType:'handshake',part:1,sessionTime:'10:00–11:15',member:'佐藤綺星',won:2 },
  ]);
  assert.equal(specific.length,2,'distinct activity types must not be merged into a misleading title');
});

test('calendar export is stable for same inputs and does not contain private source IDs', () => {
  const x=calendar.buildScheduleCalendar(fixture(),{today:'2026-10-15',now:new Date('2026-10-15T00:00:00Z')});
  const y=calendar.buildScheduleCalendar(fixture(),{today:'2026-10-15',now:new Date('2026-10-15T00:00:00Z')});
  assert.deepEqual(x,y);
  assert.doesNotMatch(x.text,/PRIVATE-SOURCE|t1|t2/);
  assert.match(x.text,/METHOD:PUBLISH/);
});

test('empty future schedule produces valid calendar with zero events',()=>{
  const r=calendar.buildScheduleCalendar({events:[],members:[],ticketLots:[]},{today:'2030-01-01'});
  assert.equal(r.count,0);
  assert.equal(r.allDayCount,0);
  assert.match(r.text,/BEGIN:VCALENDAR/);
  assert.doesNotMatch(r.text,/BEGIN:VEVENT/);
});

test('unnumbered 振替部 lots export as timed events marked （振替）, numbered UIDs stay stable', () => {
  const snapshot = {
    events: [{ id: 'resched', name: 'サイン会', date: '2026-12-01', dateConfidence: 'confirmed', venue: '線上' }],
    members: [{ id: 'm1', name: '小栗有以' }],
    ticketLots: [
      { id: 'r1', eventId: 'resched', memberId: 'm1', eventDate: '2026-12-01', part: null, partLabel: '振替部', sessionTime: '16:00–17:15', format: 'online', ownedQuantity: 1, remainingQuantity: 1, attendedQuantity: 0, participationStatus: 'unattended' },
      { id: 'r2', eventId: 'resched', memberId: 'm1', eventDate: '2026-12-01', part: null, partLabel: '振替部', sessionTime: '18:00–19:15', format: 'online', ownedQuantity: 2, remainingQuantity: 2, attendedQuantity: 0, participationStatus: 'unattended' },
      { id: 'r3', eventId: 'resched', memberId: 'm1', eventDate: '2026-12-01', part: null, format: 'online', ownedQuantity: 1, remainingQuantity: 1, attendedQuantity: 0, participationStatus: 'unattended' },
    ],
    deletedRecords: [],
  };
  const { text, count } = calendar.buildScheduleCalendar(snapshot, { today: '2026-10-15', now: new Date('2026-10-15T00:00:00Z') });
  assert.equal(count, 2, 'two separate 振替部 sessions; a lot with no part at all is still excluded');
  assert.match(text, /DTSTART:20261201T070000Z/);
  assert.match(text, /DTSTART:20261201T090000Z/);
  const unfolded = text.replace(/\r\n /g, '');
  assert.match(unfolded, /SUMMARY:小栗有以 × 1 張 .*（振替）/);
  assert.match(unfolded, /SUMMARY:小栗有以 × 2 張 .*（振替）/);
  const numbered = calendar.groupCalendarScheduleRows([{ date: '2026-11-21', eventName: 'AKB48', venue: 'X', kind: '現地', part: 1, sessionTime: '10:00–11:15', member: 'A', won: 1 }]);
  assert.equal(numbered[0].uid, 'session-22a21741@seigan-akb48.local', 'numbered-part UID is unchanged from before 振替部 support');
});
