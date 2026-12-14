'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fixtures = path.join(__dirname, 'fixtures');
const goldens = path.join(__dirname, 'goldens');
const read = name => fs.readFileSync(path.join(fixtures, name), 'utf8');
const readGolden = name => JSON.parse(fs.readFileSync(path.join(goldens, name), 'utf8'));

let parser = {};
let model = {};
test.before(async () => {
  [parser, model] = await Promise.all([
    import('../src/import/pipeline.mjs').catch(() => ({})),
    import('../src/domain/model.mjs').catch(() => ({})),
  ]);
});

const withLiveSignature = row => ({
  eventDate: row.eventDate,
  memberName: row.memberName,
  part: row.part,
  quantity: row.totalQuantity,
  format: row.format,
  activityType: row.activityType,
  participationStatus: row.participationStatus,
  ticketComposition: row.ticketComposition,
});

const shopSignature = row => ({
  eventDateText: row.eventDateText,
  eventDate: row.eventDate,
  venue: row.venue,
  memberName: row.memberName,
  part: row.part,
  benefit: row.benefit,
  appliedQuantity: row.appliedQuantity,
  wonQuantity: row.wonQuantity,
  unitPrice: row.unitPrice,
  amount: row.amount,
  activityType: row.activityType,
  participationStatus: row.participationStatus,
});

test('detects every supplied Japanese, mixed-language, and Markdown source', () => {
  assert.equal(typeof parser.detectImportSource, 'function', 'source detector must be available');
  const expected = [
    ['withlive-physical-ja.txt', 'withlive_physical'],
    ['withlive-physical-mixed-en.md', 'withlive_physical'],
    ['withlive-online-ja.txt', 'withlive_online'],
    ['withlive-online-mixed-en.txt', 'withlive_online'],
    ['official-shop-application.txt', 'official_shop_details'],
    ['official-shop-application-markdown.md', 'official_shop_details'],
  ];
  for (const [name, source] of expected) assert.equal(parser.detectImportSource(read(name)).source, source, name);
});

test('WithLIVE physical fixtures match every row in the golden record', () => {
  assert.equal(typeof parser.parseSource, 'function', 'source parser must be available');
  const expected = readGolden('withlive-physical.json');
  for (const name of ['withlive-physical-ja.txt', 'withlive-physical-mixed-en.md']) {
    const result = parser.parseSource(read(name));
    assert.equal(result.records.length, 99, `${name} card count`);
    assert.equal(result.records.reduce((sum, row) => sum + row.totalQuantity, 0), 311, `${name} ticket total`);
    assert.deepEqual(result.records.map(withLiveSignature), expected, `${name} row-by-row signature`);
  }
});

test('WithLIVE online fixtures match every row, including the 2020 history', () => {
  assert.equal(typeof parser.parseSource, 'function', 'source parser must be available');
  const expected = readGolden('withlive-online.json');
  for (const name of ['withlive-online-ja.txt', 'withlive-online-mixed-en.txt']) {
    const result = parser.parseSource(read(name));
    assert.equal(result.records.length, 49, `${name} card count`);
    assert.equal(result.records.reduce((sum, row) => sum + row.totalQuantity, 0), 183, `${name} ticket total`);
    assert.deepEqual(result.records.map(withLiveSignature), expected, `${name} row-by-row signature`);
    assert.ok(result.records.some(row => row.eventDate === '2020-09-13'), `${name} retains the 2020 event date`);
  }
  const hktHistory = parser.parseSource(read('withlive-online-ja.txt')).records
    .filter(row => row.eventDate.startsWith('2020-'));
  for (const memberName of ['運上弘菜', '地頭江音々', '松岡菜摘', '豊永阿紀']) {
    assert.ok(hktHistory.some(row => row.memberName === memberName), `2020 history retains ${memberName}`);
  }
});

test('Official Shop detail fixtures match all eight rows and the summary totals', () => {
  assert.equal(typeof parser.parseSource, 'function', 'source parser must be available');
  const expected = readGolden('official-shop.json');
  for (const name of ['official-shop-application.txt', 'official-shop-application-markdown.md']) {
    const result = parser.parseSource(read(name));
    assert.deepEqual({
      appliedQuantity: result.summary.appliedQuantity,
      wonQuantity: result.summary.wonQuantity,
      totalAmount: result.summary.totalAmount,
      detailCount: result.records.length,
    }, expected.summary, `${name} application summary`);
    assert.deepEqual(result.records.map(shopSignature), expected.records, `${name} row-by-row signature`);
  }
});

test('Shop summary mismatches are reported without discarding detail rows', () => {
  assert.equal(typeof parser.parseSource, 'function', 'source parser must be available');
  const text = read('official-shop-application.txt').replace('合計金額： 14,400円', '合計金額： 14,401円');
  const result = parser.parseSource(text);
  assert.equal(result.records.length, 8);
  assert.equal(result.summary.totalAmount, 14401);
  assert.ok(result.warnings.some(warning => warning.includes('總金額標示 14401')));
});

test('singular English tickets, numbered Japanese tickets, and no-number labels stay distinct', () => {
  assert.equal(typeof parser.parseSource, 'function', 'source parser must be available');
  const japanese = parser.parseSource(read('withlive-online-ja.txt')).records;
  const mixed = parser.parseSource(read('withlive-online-mixed-en.txt')).records;
  assert.equal(japanese[0].totalQuantity, 5);
  assert.equal(mixed.filter(row => row.totalQuantity === 1).length, 2);
  const noNumberSign = japanese.find(row => row.eventDate === '2026-08-16' && row.memberName === '長友彩海' && row.part === 3);
  assert.equal(noNumberSign.totalQuantity, 7);
  assert.ok(noNumberSign.ticketComposition.some(item => item.type === 'サインA' && item.quantity === null));
  const exactSignLabel = mixed.find(row => row.eventDate === '2026-07-19' && row.memberName === '渡邉葵心' && row.part === 4);
  assert.equal(exactSignLabel.totalQuantity, 7);
  assert.deepEqual(exactSignLabel.ticketComposition, [{ type: 'サインA', quantity: null }]);
  const normalizedSignLabel = model.normalizeImportedRecord(exactSignLabel, {
    kind: 'withlive_online', batchId: 'sign-a-regression', sourceRecordId: 'watanabe-aoi-2026-07-19-part-4',
  });
  assert.equal(normalizedSignLabel.ticketLot.ownedQuantity, 7);
  assert.deepEqual(normalizedSignLabel.warnings, []);
});

test('status, composition, and serial-code counts do not inflate ticket totals or leak placeholders', () => {
  assert.equal(typeof parser.parseSource, 'function', 'source parser must be available');
  const parsed = parser.parseSource(read('withlive-online-ja.txt'));
  assert.equal(parsed.records.filter(row => row.participationStatus === 'attended').length, 46);
  assert.equal(parsed.records.filter(row => row.participationStatus === 'unknown').length, 3);
  const normalized = parsed.records.map((row, index) => model.normalizeImportedRecord(row, {
    kind: 'withlive_online', sourceRecordId: `golden-online-${index}`,
  }));
  assert.equal(model.summarizeTicketLots(normalized.map(row => row.ticketLot), []).ownedQuantity, 183);
  assert.doesNotMatch(JSON.stringify(parsed), /SAMPLE_SERIAL|SAMPLE_NICKNAME|シリアルコード\s+\d+件/);
});

test('Shop application rows with no winning tickets remain in history without ticket lots', () => {
  assert.equal(typeof parser.parseSource, 'function', 'source parser must be available');
  const result = parser.parseSource(read('official-shop-application.txt'));
  const zeroWin = result.records.find(row => row.memberName === '佐藤 綺星' && row.part === 1);
  assert.equal(zeroWin.appliedQuantity, 2);
  assert.equal(zeroWin.wonQuantity, 0);
  assert.equal(zeroWin.eventDate, null, 'month/day without a year must remain unconfirmed');
});

test('repeated imports produce stable source IDs and classify exact repeats as duplicates', async () => {
  assert.equal(typeof parser.prepareImport, 'function', 'import preparation must be available');
  const text = read('withlive-online-ja.txt');
  const first = await parser.prepareImport(text);
  const second = await parser.prepareImport(text, { existingRecords: first.records });
  assert.equal(first.records.length, 49);
  assert.deepEqual(second.records.map(row => row.ticketLot.source.sourceRecordId),
    first.records.map(row => row.ticketLot.source.sourceRecordId));
  assert.equal(second.duplicates.length, 49);
  assert.equal(second.records.length, 49, 'preview preserves all parsed rows for user review');
  assert.doesNotMatch(JSON.stringify(first), /SAMPLE_SERIAL|SAMPLE_NICKNAME/);
});

test('Official Shop detail identity distinguishes application numbers without retaining them', async () => {
  assert.equal(typeof parser.prepareImport, 'function', 'import preparation must be available');
  const text = read('official-shop-application.txt');
  const original = await parser.prepareImport(text);
  const repeated = await parser.prepareImport(text, { existingRecords: original.records });
  const secondApplication = await parser.prepareImport(
    text.replace('000000-0000000', '000000-0000001'),
    { existingRecords: original.records },
  );
  assert.equal(original.records.length, 8);
  assert.equal(repeated.duplicates.length, 8, 'the same application remains an exact reimport');
  assert.equal(secondApplication.duplicates.length, 0, 'a different application is a distinct purchase');
  assert.notDeepEqual(secondApplication.records.map(row => row.sourceRecordId),
    original.records.map(row => row.sourceRecordId));
  assert.doesNotMatch(JSON.stringify(secondApplication), /000000-0000001/);
});

test('unrecognized or truncated source text reports an actionable warning', () => {
  assert.equal(typeof parser.parseSource, 'function', 'source parser must be available');
  const result = parser.parseSource('這不是完整的券資料');
  assert.equal(result.records.length, 0);
  assert.ok(result.warnings.length > 0);
});

test('legacy Official Shop mail uses the parser adapter and omits order identifiers', () => {
  assert.equal(typeof parser.parseSource, 'function', 'source parser must be available');
  const input = '申込番号: 123456-7890123\n商品名: 【4月11日 東京ビッグサイト】秋山由奈 第1部';
  const result = parser.parseSource(input, undefined, {
    legacyParser: () => ({
      items: [{
        id: '123456-7890123|2025-04-11|東京ビッグサイト|秋山由奈|1',
        order: '123456-7890123', date: '2025-04-11', venue: '東京ビッグサイト',
        member: '秋山由奈', part: 1, perk: '色紙サイン', kind: '現地',
        event: 'AKB48 Official Shop盤', round: '第1販売 第4次',
        applied: 2, won: 1, lost: 1, price: 1200, amount: 1200,
      }],
      check: { orders: 1, parsed: 1, applied: 2, won: 1, amount: 1200, issues: [] },
    }),
  });
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].eventDateConfidence, 'inferred');
  assert.equal(result.records[0].memberName, '秋山由奈');
  assert.doesNotMatch(JSON.stringify(result), /123456-7890123/);
});

test('rows from another source never remove or flag preview rows', async () => {
  assert.equal(typeof parser.prepareImport, 'function', 'import preparation must be available');
  const incoming = await parser.prepareImport(read('withlive-online-ja.txt'), {
    existingRecords: [{
      event: { date: '2026-08-16' },
      member: { name: '山内瑞葵' },
      ticketLot: {
        id: 'shop-lot', eventDate: '2026-08-16', part: 5, ownedQuantity: 5,
        source: { kind: 'official_shop_details' },
      },
    }],
  });
  assert.equal(incoming.records.length, 49);
  assert.equal(incoming.duplicates.length, 0);
  assert.equal(incoming.candidates, undefined, 'suspected cross-source matching is retired');
});

test('a Shop win can be compared to a WithLIVE holding without marking either one as owned', async () => {
  const incoming = await parser.prepareImport(read('withlive-online-ja.txt'), {
    existingRecords: [{
      id: 'shop-ticket', eventDate: '2026-08-16', member: { name: '山内瑞葵' }, part: 5,
      source: { kind: 'official_shop_details' }, ownedQuantity: null, wonQuantity: 5,
    }],
  });
  assert.equal(incoming.duplicates.length, 0);
  const row = incoming.records.find(record => record.ticketLot?.part === 5 && record.memberName === '山内瑞葵');
  assert.equal(row.ticketLot.ownedQuantity, 5);
});

test('an incomplete card stays in preview with a row warning', () => {
  assert.equal(typeof parser.parseSource, 'function', 'source parser must be available');
  const input = read('withlive-physical-ja.txt').replace('2025-12-13\n1部\n', '2025-12-13\n部別不明\n');
  const result = parser.parseSource(input);
  assert.equal(result.records.length, 99);
  assert.equal(result.records[0].part, null);
  assert.ok(result.warnings.some(warning => warning.includes('無法辨識部別')));
});

test('performance regression: whitespace-only / blank-line pastes parse in linear time (no ReDoS)', async () => {
  const { parseOfficialDetails } = await import('../src/import/official-details.mjs');
  const { parseWithLive } = await import('../src/import/withlive.mjs');
  const inputs = {
    blankLines: '   \n'.repeat(200_000),
    crlfBlank: '  \r\n'.repeat(150_000),
    dashRuns: ' - \n'.repeat(200_000),
    quoteRuns: ' > \n'.repeat(200_000),
    spaces: ' '.repeat(900_000),
    tabsNl: '\t\n'.repeat(400_000),
  };
  for (const [name, text] of Object.entries(inputs)) {
    for (const [label, parse] of [['official', parseOfficialDetails], ['withlive', parseWithLive]]) {
      const started = performance.now();
      try { parse(text); } catch { /* rejecting is fine; hanging is not */ }
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 1500, `${label} parser on ${name} took ${Math.round(elapsed)}ms (quadratic regression?)`);
    }
  }
});

test('2020 legacy reserved online talk card without composition or attendance is imported as one ticket', async () => {
  // Entirely synthetic: no genuine serial codes, names, or nicknames in the repository.
  const paste = [
    '## 予約済みイベント一覧',
    '**シリアルコード TEST-NOT-REAL-001**',
    'テスト美咲',
    'オンライン個別お話し会',
    '2020-09-20',
    '4部',
    '13:00~13:50（日本時間）',
    '**1枚**',
    '※終了時間の10分前までしか入室できません。ご注意ください。',
    'ニックネーム: TEST-NICKNAME',
  ].join('\n');
  assert.equal(parser.detectImportSource(paste).source, 'withlive_online');
  const parsed = parser.parseSource(paste);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.records.length, 1);
  const row = parsed.records[0];
  assert.equal(row.memberName, 'テスト美咲');
  assert.equal(row.eventName, 'オンライン個別お話し会');
  assert.equal(row.eventDate, '2020-09-20');
  assert.equal(row.part, 4);
  assert.equal(row.totalQuantity, 1);
  assert.equal(row.format, 'online');
  assert.equal(row.participationStatus, 'unknown', 'reservation does not prove participation');
  assert.deepEqual(row.ticketComposition, [], 'no sign winning evidence is not an import error');
  const first = await parser.prepareImport(paste);
  assert.equal(first.records.length, 1);
  assert.equal(first.records[0].valid, true);
  assert.doesNotMatch(JSON.stringify(first), /TEST-NOT-REAL-001|TEST-NICKNAME/, 'serial and nickname never persist');
  const otherSerial = paste.replace('TEST-NOT-REAL-001', 'TEST-NOT-REAL-002').replace('TEST-NICKNAME', 'ANOTHER-TEST-NICKNAME');
  const repeated = await parser.prepareImport(otherSerial, { existingRecords: [first.records[0].ticketLot] });
  assert.equal(repeated.duplicates.length, 1, 'changing a serial or nickname cannot duplicate the ticket');
});


test('WithLIVE inline date, 振替 part and time+quantity import as ordinary online tickets', async () => {
  // Synthetic screenshot-shaped cards only. No actual private identifiers are retained.
  const text = [
    '予約済みイベント一覧',
    '参加済', 'テスト花子', 'サインA',
    '2025-02-02 5部', '16:00~16:45（日本時間） 3枚', 'ニックネーム: TEST-NICK',
    '参加済', 'テスト美咲', 'サイン会 × 1',
    '抽選済（お話し会） × 5', '未抽選（お話し会） × 0', '推し増し × 0',
    '2025-05-17 振替2部 サイン会', '11:30~12:15（日本時間） 6枚',
    'ニックネーム: TEST-NICK',
    '参加済', 'テスト美咲', '1S写真会',
    '2025-05-17 振替1部 1ショット写真会',
    '10:30~11:15（日本時間） 8枚',
  ].join('\n');
  assert.equal(parser.detectImportSource(text).source, 'withlive_online');
  const parsed = parser.parseSource(text);
  assert.deepEqual(parsed.warnings, []);
  assert.deepEqual(parsed.records.map(row => [
    row.memberName, row.eventDate, row.part, row.eventName, row.totalQuantity,
  ]), [
    ['テスト花子', '2025-02-02', 5, 'オンラインお話し会', 3],
    ['テスト美咲', '2025-05-17', 2, 'サイン会', 6],
    ['テスト美咲', '2025-05-17', 1, '1ショット写真会', 8],
  ]);
  assert.equal(parsed.records[0].participationStatus, 'attended');
  assert.deepEqual(parsed.records[0].ticketComposition, [{ type: 'サインA', quantity: null }]);
  assert.deepEqual(parsed.records[1].ticketComposition[0], { type: 'サイン会', quantity: 1 });
  assert.equal(parsed.records.reduce((sum, row) => sum + row.totalQuantity, 0), 17);
  const first = await parser.prepareImport(text);
  assert.equal(first.records.filter(row => row.valid).length, 3);
  assert.equal(first.records.reduce((n, row) => n + row.ticketLot.ownedQuantity, 0), 17);
  assert.doesNotMatch(JSON.stringify(first), /振替|TEST-NICK/);
  const canonical = text.replace('振替2部', '2部').replace('振替1部', '1部');
  const repeated = await parser.prepareImport(canonical, { existingRecords: first.records.map(row => row.ticketLot) });
  assert.equal(repeated.duplicates.length, 3, '振替 label does not change ticket identity or double-count');
});

test('inline WithLIVE date cannot turn an invalid date into a ticket with confirmed date', () => {
  const text = '予約済みイベント一覧\nテスト美咲\nサイン会\n2025-02-30 振替2部 サイン会\n11:30~12:15（日本時間） 6枚';
  assert.equal(parser.detectImportSource(text).source, 'withlive_online', 'Japanese reserved-event header is sufficient to classify an all-sign-event paste');
  const parsed = parser.parseSource(text);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].memberName, 'テスト美咲');
  assert.equal(parsed.records[0].eventDate, null);
  assert.ok(parsed.warnings.some(warning => warning.includes('活動日期無效')));
});
