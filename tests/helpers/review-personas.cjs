'use strict';
// Synthetic review personas: the year review is not only for one heavy user. Names are used only so some members
// match a bundled photo; every ticket is invented.
const OFFICIAL = ['佐藤綺星', '長友彩海', '秋山由奈', '小栗有以', '山内瑞葵', '千葉恵里', '伊藤百花', '八木愛月', '下尾みう', '川村結衣'];

function builder() {
  const members = [];
  const events = new Map();
  const ticketLots = [];
  const importBatches = [];
  const member = name => {
    let found = members.find(item => item.name === name);
    if (!found) { found = { id: `m:${members.length}`, name, group: '', aliases: [] }; members.push(found); }
    return found.id;
  };
  const add = (date, part, name, quantity, extra = {}) => {
    const { format = 'physical', venue = '幕張メッセ', wins = 0, winType } = extra;
    // Most personas collect some signature types; the light, rookie and broken ones have none.
    const benefit = extra.benefit ?? (quantity >= 5 ? ['私物サイン', '色紙サイン', 'お話し会'][ticketLots.length % 3] : '');
    const eventId = `ev:${date}:${format}`;
    if (date && !events.has(eventId)) events.set(eventId, { id: eventId, name: '合成お話し会', date, venue: format === 'online' ? '' : venue, format });
    ticketLots.push({
      id: `ticket:${ticketLots.length}`, eventId, eventDate: date, memberId: member(name), part, format, activityType: 'talk',
      ownedQuantity: quantity, attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown', paymentStatus: 'unknown', benefit,
      ticketComposition: wins ? [{ type: winType || (/私物|色紙/.test(benefit) ? '当選' : 'サインA'), quantity: wins }] : [], source: { kind: format === 'online' ? 'withlive_online' : 'withlive_physical', ...(extra.batchId ? { batchId: extra.batchId } : {}) },
      deletedAt: null, userEdits: {},
    });
  };
  const done = () => ({ members, events: [...events.values()], ticketLots, importBatches, applications: [], deletedRecords: [], sourceLinks: [], transfers: [], withliveLedger: null });
  return { add, done, member, importBatches };
}
const day = n => `2026-${String(1 + Math.floor(n / 4)).padStart(2, '0')}-${String(3 + (n % 4) * 7).padStart(2, '0')}`;
function make(fill) { const b = builder(); fill(b); return b.done(); }

/** `total` tickets for one person spread over `days` days of up to `parts` parts. */
function spread(add, name, total, days, parts, extra) {
  const slots = days * parts;
  for (let i = 0; i < slots; i += 1) {
    const quantity = Math.floor(total / slots) + (i < total % slots ? 1 : 0);
    if (quantity) add(day(Math.floor(i / parts)), 1 + (i % parts), name, quantity, extra);
  }
}

const PERSONAS = [
  { id: '01-light', label: '輕量玩家：12 張、3 天、2 人', data: () => make(({ add }) => {
    add('2026-03-07', 1, OFFICIAL[0], 4); add('2026-06-13', 2, OFFICIAL[1], 3); add('2026-06-13', 3, OFFICIAL[0], 3); add('2026-09-20', 1, OFFICIAL[1], 2);
  }) },
  { id: '02-solo', label: '單推：200 張全是同一人', data: () => make(({ add }) => spread(add, OFFICIAL[0], 200, 10, 4)) },
  { id: '03-gap', label: '雙推大差距：150 vs 20', data: () => make(({ add }) => { spread(add, OFFICIAL[0], 150, 10, 3); spread(add, OFFICIAL[1], 20, 8, 1); }) },
  { id: '04-dd', label: 'DD 全員：40 人、每人 5–15 張', data: () => make(({ add }) => {
    for (let m = 0; m < 40; m += 1) {
      const name = OFFICIAL[m] || `合成成員${String(m).padStart(2, '0')}号`;
      const total = 5 + ((m * 7) % 11);
      add(day(m % 12), 1 + (m % 5), name, Math.ceil(total / 2), { wins: m % 6 === 0 ? 1 : 0 });
      add(day((m + 5) % 12), 1 + ((m + 2) % 5), name, Math.floor(total / 2));
    }
  }) },
  { id: '05-online', label: '純線上：沒有場地', data: () => make(({ add }) => {
    for (let n = 0; n < 8; n += 1) for (let p = 1; p <= 3; p += 1) add(day(n), p, OFFICIAL[(n + p) % 3], 2 + (p % 3), { format: 'online', wins: p === 1 ? 1 : 0 });
  }) },
  { id: '06-broken', label: '資料破損：缺部別、缺日期、名字對不上、畢業生', data: () => make(({ add, importBatches }) => {
    importBatches.push({ id: 'batch:x', createdAt: '2026-05-05T03:00:00Z' });
    add('2026-02-07', null, '卒業した先輩', 9); add('2026-02-07', null, 'ニックネームだけ', 4); add('2026-04-11', 2, OFFICIAL[2], 6);
    add(null, null, '卒業した先輩', 7, { batchId: 'batch:x' }); add(null, 3, OFFICIAL[2], 2);   // second one has no date and no import record
    add('2026-08-22', null, '山﨑 空', 5); add('2026-10-03', 1, 'とても長い名前のメンバーさんテスト用', 8, { venue: '' });
  }) },
  { id: '07-rookie', label: '新手第一年：1 天 5 張', data: () => make(({ add }) => add('2026-11-07', 2, OFFICIAL[3], 5)) },
  { id: '08-heavy', label: '超重度：1200 張、單日 200 張', data: () => make(({ add }) => {
    for (let p = 1; p <= 8; p += 1) for (let m = 0; m < 5; m += 1) add('2026-05-03', p, OFFICIAL[m], 5, { wins: m === 0 ? 2 : 0 });
    for (let n = 0; n < 20; n += 1) for (let p = 1; p <= 5; p += 1) add(day(n + 1 === 17 ? 40 : n), p, OFFICIAL[(n + p) % 6], 10, { wins: p === 2 ? 1 : 0 });
  }) },
  { id: '09-tie', label: '完全平手：前兩名同張數', data: () => make(({ add }) => {
    spread(add, OFFICIAL[0], 60, 6, 2); spread(add, OFFICIAL[1], 60, 6, 2); spread(add, OFFICIAL[2], 20, 5, 1);
  }) },
  { id: '10-empty', label: '空年份：2026 一張都沒有', data: () => make(({ add }) => add('2025-07-12', 1, OFFICIAL[0], 30)) },
  { id: '11-solo95', label: '95% 單推', data: () => make(({ add }) => { spread(add, OFFICIAL[0], 190, 10, 4); add('2026-04-03', 5, OFFICIAL[1], 6); add('2026-08-03', 5, OFFICIAL[2], 4); }) },
  { id: '13-near', label: '差一點歐皇：中選 9 次', data: () => make(({ add }) => {
    spread(add, OFFICIAL[0], 108, 12, 3); spread(add, OFFICIAL[1], 93, 12, 3); spread(add, OFFICIAL[2], 88, 9, 3);
    for (let i = 0; i < 9; i += 1) add(day(i), 4, OFFICIAL[i % 3], 3, { benefit: ['私物サイン', '色紙サイン', 'お話し会'][i % 3], wins: 1 });
  }) },
  { id: '12-solo5', label: '5 張單推（不該觸發至高無上）', data: () => make(({ add }) => { add('2026-03-07', 1, OFFICIAL[1], 2); add('2026-07-11', 1, OFFICIAL[1], 3); }) },
  { id: '14-zeroWin', label: '0 中選：20 個抽選部', data: () => make(({ add }) => {
    for (let d = 0; d < 5; d += 1) for (let part = 1; part <= 4; part += 1) add(day(d), part, OFFICIAL[(d + part) % 2], 3);
  }) },
  { id: '15-longText', label: '長場地名與同部三組並列', data: () => make(({ add }) => {
    const venue = '幕張メッセ 国際展示場 イベントホール 正面入口側 A棟';
    for (const name of [OFFICIAL[5], OFFICIAL[0], OFFICIAL[1]]) {
      add('2026-11-22', 1, name, 2, { venue });
      add('2026-11-22', 2, name, 2, { venue });
    }
    add('2026-11-23', 1, OFFICIAL[2], 1, { venue });
  }) },
  { id: '16-long-signs', label: '長種類、兩位數月日、合併十二個中選', data: () => make(({ add }) => {
    const kind = '長種類合成測試用サイン';
    add('2026-10-31', 9, OFFICIAL[5], 5, { wins: 6, winType: '当選', benefit: kind });
    add('2026-10-31', 9, OFFICIAL[5], 5, { wins: 6, winType: '当選', benefit: kind });
    for (let i = 0; i < 11; i += 1) add('2026-11-22', 1, OFFICIAL[i] || `合成成員${i}`, 5, { wins: 1, winType: '当選', benefit: '私物サイン' });
  }) },
  { id: '17-lone-glamour', label: '輕量：單人 S 級華麗度剛好 10', data: () => make(({ add }) => {
    add('2026-03-01', 1, OFFICIAL[3], 1);
    add('2026-03-08', 1, OFFICIAL[5], 1);
  }) },
  { id: '18-free', label: '自由型：無路標句', data: () => make(({ add }) => {
    add('2026-05-03', 1, OFFICIAL[0], 10);
    add('2026-05-03', 3, OFFICIAL[0], 10);
    add('2026-05-03', 5, OFFICIAL[0], 10);
  }) },
  { id: '19-dry-span', label: '同日中選前後的槓龜部別', data: () => make(({ add }) => {
    add('2026-10-31', 1, OFFICIAL[0], 5, { wins: 1 });
    add('2026-10-31', 2, OFFICIAL[1], 3);
    add('2026-11-01', 1, OFFICIAL[0], 3);
    add('2026-11-01', 2, OFFICIAL[1], 5, { wins: 1 });
  }) },
  { id: '20-medium', label: '中度：約 95 張、5 人、有前一年紀錄與兩個簽名', data: () => make(({ add }) => {
    add('2025-06-14', 1, OFFICIAL[0], 3); add('2025-09-06', 1, OFFICIAL[1], 2); add('2025-11-15', 1, OFFICIAL[2], 2);
    spread(add, OFFICIAL[0], 44, 8, 2, { wins: 0 });
    spread(add, OFFICIAL[1], 24, 6, 2);
    spread(add, OFFICIAL[2], 12, 4, 1);
    add('2026-08-08', 2, OFFICIAL[3], 7, { wins: 1, benefit: '私物サイン' }); add('2026-09-12', 3, OFFICIAL[3], 3);
    add('2026-10-10', 1, OFFICIAL[4], 3, { wins: 1, benefit: '色紙サイン' }); add('2026-10-10', 2, OFFICIAL[4], 2);
  }) },
];

module.exports = { PERSONAS };
