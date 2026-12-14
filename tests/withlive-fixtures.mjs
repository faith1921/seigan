// Fully synthetic WithLIVE pastes in the exact shapes of the real pages. No real names, tickets or serials.
export const PHYSICAL_BEFORE = [
  { m: 'テスト花子', part: 1, time: '10:30~', qty: 2, date: '2027-02-06' },
  { m: 'テスト美咲', part: 2, time: '12:00~', qty: 5, date: '2027-02-06' },
];
export const PHYSICAL_AFTER = [
  { m: 'テスト花子', part: 1, time: '10:30~', qty: 5, date: '2027-02-06' },
  { m: 'テスト美咲', part: 2, time: '12:00~', qty: 3, date: '2027-02-06' },
  { m: 'テスト優奈', part: 3, time: '13:30~', qty: 2, date: '2027-02-06' },
];
export const ONLINE_BEFORE = [
  { m: 'テスト花子', part: 5, qty: 5, drawn: 5, undrawn: 0, serial: 3, date: '2027-02-07' },
  { m: 'テスト美咲', part: 5, qty: 3, drawn: 0, undrawn: 3, serial: 0, date: '2027-02-07' },
];
export const ONLINE_AFTER = [
  { m: 'テスト花子', part: 5, qty: 3, drawn: 3, undrawn: 0, date: '2027-02-07' },
  { m: 'テスト美咲', part: 5, qty: 5, drawn: 2, undrawn: 3, date: '2027-02-07' },
];

/** WithLIVE 電子チケット一覧 (physical). Row keys: m, part, qty, date, time, venue, benefit, used, drawn, undrawn, extra, sign. */
export function physicalList(rows) {
  const lines = ['電子チケット一覧', '開催前/開催中', '過去分'];
  for (const r of rows) {
    lines.push(
      r.m, `${r.title ?? '2ショット写真会'}（${r.venue ?? 'テスト会場'}/${r.benefit ?? '色紙サイン'}）`,
      `サイン会 × ${r.sign ?? 0}`, `抽選済み× ${r.drawn ?? r.qty}`, `未抽選× ${r.undrawn ?? 0}`, `推し増し × ${r.extra ?? 0}`,
      r.date ?? '2027-02-06', `${r.part}部`, r.time ?? '10:30~', `${r.qty}枚`, r.used ? '利用済み' : '未使用');
  }
  return lines.join('\n');
}

/** WithLIVE 予約済みイベント一覧 (online お話し会). Keys: m, part, qty, date, time, drawn, undrawn, extra, signA, status, nick, serial. */
export function onlineList(rows) {
  const lines = ['予約済みイベント一覧'];
  for (const r of rows) {
    lines.push(
      r.attended ? '参加済' : '未参加', r.m, ...(r.title ? [r.title] : []),
      `サインA× ${r.signA ?? 0}`, `抽選済（お話し会） × ${r.drawn ?? r.qty}`, `未抽選（お話し会） × ${r.undrawn ?? 0}`, `推し増し × ${r.extra ?? 0}`,
      r.date ?? '2027-02-07', `${r.part}部`, r.time ?? '15:30~16:30（日本時間）', `${r.qty}枚`);
    if (r.note !== false) lines.push('※終了時間の10分前までしか入室できません。ご注意ください。');
    if (r.nick !== null) lines.push(`ニックネーム: ${r.nick ?? 'テストユーザー'}`);
    if (r.serial) lines.push(`シリアルコード ${r.serial}件`);
  }
  return lines.join('\n');
}

/** Many members for volume scenarios, summing to exactly `total`. */
export function manyRows(total, { members = 20, date = '2027-02-06', venue = 'テスト会場', online = false } = {}) {
  const rows = [];
  let left = total;
  for (let i = 0; i < members; i += 1) {
    const qty = i === members - 1 ? left : Math.floor(total / members);
    left -= qty;
    rows.push({ m: `テスト${String.fromCharCode(0x3042 + i)}子`, part: (i % 6) + 1, qty, date, venue });
  }
  return rows;
}

/** Synthetic Official Shop 応募詳細 (never a real application number). */
export function shopDetails(rows, { number = 'TEST-0000001' } = {}) {
  const total = rows.reduce((sum, r) => sum + r.won, 0);
  const lines = ['応募詳細', '----', 'イベント名： 【テスト】AKB48 テストOfficial Shop盤', `申込番号： ${number}`, '抽選状況： 抽選済み', '抽選結果： 当選',
    `申込数： ${total}`, `当選数： ${total}`, `合計金額： ${(total * 1200).toLocaleString('en-US')}円`, '支払期日： 2026/10/15 18:00 ～ 2026/10/18 22:59', ''];
  for (const r of rows) {
    lines.push(`【${r.date ?? '2027年2月6日'} ${r.venue ?? 'テスト会場'}】${r.m} 第${r.part}部 【${r.benefit ?? '色紙サイン'}】`,
      '- 単価:1,200円', `- 申込数:${r.won}`, `- 当選数:${r.won}`, `小計:${(r.won * 1200).toLocaleString('en-US')}円`, '');
  }
  return lines.join('\n');
}
