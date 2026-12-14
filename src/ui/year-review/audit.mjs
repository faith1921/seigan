import { buildYearReview } from '../../services/year-review/build.mjs';
import { calculateStatistics } from '../../services/statistics.mjs';
import { signCollection } from '../../services/year-review/picks.mjs';
import { say } from '../../services/year-review/wording.mjs';
import { glamourRanking } from '../../services/year-review/records.mjs';
import { officialPhotoPath } from './photos.mjs';
import { showdownOf, supremeOf, verdict } from '../../services/year-review/showdown.mjs';

/**
 * #review/2026?audit — Owner-only verification page for the year-review data layer (WP1).
 * Read-only: it reads IndexedDB and renders numbers; it never writes, uploads or logs data.
 */

export const REVIEW_STYLE_KEY = 'reviewMemberStyle';
const STYLE_RULES = '打法判定（符合多種取最上面）：只在全年活動日 4 天以上、該成員 20 以上時判。一路領先型＝每個活動日都單獨第一；逆轉型＝曾落後某人 ≥10 且 ≥自己總數 10%，最後反超；爆發型＝單日最高 ≥10 且 ≥自己總數 25%；全勤型＝每個活動日都有紀錄；安定型＝出現天數 ≥ 活動日 85% 且未滿 100%；都不符合不貼標籤。';
const RECORD_NAMES = { biggest: '最大的一場', mostPeople: '一日最多人', mostParts: '一日最多部', busiest: '趕場王', longestCombo: '同部單人最多', mostPartsOnePerson: '同人最多部', mostPeopleInPart: '同部最多人', glamour: '最華麗的一部' };
const recordName = (key, value) => key === 'busiest' && value < 6 ? '部內換隊列' : RECORD_NAMES[key];
const fmt = value => Number(value || 0).toLocaleString('ja-JP');
const pct = value => `${Math.round(value * 1000) / 10}%`;
const drySlotLabel = (date, part) => `${date} ${Number.isSafeInteger(part) && part > 0
  ? say('common.partNumber', { 部: part }) : say('common.partUnknown')}`;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function readExtras(db) {
  return new Promise(resolve => {
    try {
      const transaction = db.transaction(['importBatches', 'settings'], 'readonly');
      const batches = transaction.objectStore('importBatches').getAll();
      const style = transaction.objectStore('settings').get(REVIEW_STYLE_KEY);
      transaction.oncomplete = () => resolve({ importBatches: batches.result || [], memberStyles: style.result?.value || {} });
      transaction.onerror = () => resolve({ importBatches: [], memberStyles: {} });
    } catch { resolve({ importBatches: [], memberStyles: {} }); }
  });
}

function table(headers, rows) {
  const node = element('table', 'review-audit-table');
  const head = node.createTHead().insertRow();
  for (const label of headers) head.append(element('th', '', label));
  const body = node.createTBody();
  for (const cells of rows) {
    const row = body.insertRow();
    for (const cell of cells) row.append(element('td', '', cell));
  }
  return node;
}

function stat(label, value, note) {
  const box = element('div', 'review-audit-stat');
  box.append(element('strong', '', value), element('span', '', label));
  if (note) box.append(element('small', '', note));
  return box;
}

function section(title, ...children) {
  const node = element('section', 'review-audit-section');
  node.append(element('h2', '', title), ...children);
  return node;
}

/** Build the audit view as a detached element (testable without the app shell). */
export function renderAuditView(model, statistics) {
  const root = element('div', 'review-audit-body');
  const nameOf = new Map(model.members.map(member => [member.id, member.name]));

  root.append(element('p', 'review-audit-lead',
    `${model.year} 年・只算 ${model.todayJapan}（日本日期）以前已發生的場次。口徑：已參加張數有值用它，參加狀態未知用持有張數；取消、刪除不算；官店＋WithLIVE 重複紀錄先合併。`));

  const headline = element('div', 'review-audit-stats');
  headline.append(
    stat(`${model.year} 總張數`, fmt(model.totals.tickets)),
    stat('出勤天數', fmt(model.totals.days)),
    stat('成員數', fmt(model.totals.members)),
  );
  root.append(headline);

  root.append(section('前三名',
    table(['名次', '成員', '張數', '佔比'], model.members.slice(0, 3).map((member, index) => [index + 1, member.name, fmt(member.count), pct(member.share)])),
    model.members.length > 1 ? element('p', 'review-audit-note', `第 1 名比第 2 名多 ${fmt(model.members[0].count - model.members[1].count)} 張`) : '',
  ));

  const dedupe = element('div', 'review-audit-stats');
  dedupe.append(
    stat('原始券紀錄', `${fmt(model.audit.rawLotCount)} 筆`, `逐筆相加 ${fmt(model.audit.rawLotQuantity)} 張（未去重）`),
    stat('去重後', `${fmt(model.audit.projectedRowCount)} 筆`, `${fmt(model.totals.tickets)} 張`),
    stat('合併掉', `${fmt(model.audit.mergedGroups.length)} 組`, `原始 − 去重 = ${fmt(model.audit.rawLotQuantity - model.totals.tickets)} 張`),
  );
  root.append(section('去重', dedupe,
    element('p', 'review-audit-note', '「逐筆相加」是把每筆原始紀錄直接加總，同一場的官店當選和 WithLIVE 電子券會被算兩次；差額應該就是重複的部分（另含轉出、未參加）。'),
  ));

  if (statistics) {
    root.append(section('對照統計中心',
      table(['統計中心（篩 ' + model.year + '、迄今）', '張數'], [
        ['持有張數', fmt(statistics.summary.ownedQuantity)],
        ['已參加張數', fmt(statistics.summary.attendedQuantity)],
        ['回顧總張數（本頁）', fmt(model.totals.tickets)],
      ]),
      element('p', 'review-audit-note', '回顧總張數應落在「已參加」與「持有」之間：已參加的照算，未知的用持有補上，標記未參加的不算。'),
    ));
  }

  const basis = model.audit.basisTotals;
  root.append(section('張數口徑分布', table(['來源', '張數'], [
    ['已參加（attendedQuantity）', fmt(basis.attended)],
    ['參加狀態未知 → 用持有', fmt(basis.owned)],
    ['轉入券 → 用持有', fmt(basis['transfer-holding'])],
    ['標記未參加（不計）', fmt(basis.unattended)],
  ])));

  const coverage = model.coverage;
  root.append(section('資料涵蓋', table(['項目', '數量'], [
    ['日期用匯入日推定的張數', fmt(coverage.importedDateTickets)],
    ['無日期也無匯入紀錄（排除）', `${fmt(coverage.undatedExcludedRows)} 筆`],
    ['只有官店申請、未確認持有（排除）', `${fmt(coverage.unconfirmedRows)} 筆`],
    ['場地不明的張數', fmt(coverage.unknownVenueTickets)],
  ])));

  const range = item => (item.from === item.to ? item.from : `${item.from} – ${item.to}`);
  root.append(section('「場」的定義',
    element('p', 'review-audit-note', '連續日期合併為一場（例如 2/14、2/15 兩天算一場）。'),
    table(['場', '天數', '張數'], model.campaigns.map(item => [range(item), item.days, fmt(item.count)])),
  ));

  const signs = signCollection(model);
  root.append(section('簽名對帳',
    element('p', 'review-audit-note', `簽名收藏 ${signs.total} 個／額外抽選 ${model.draws.wins} 次中選／差額 ${model.draws.wins - signs.total}（= 非簽名的中選標記 ${model.signsOtherWinMarks || 0} 個，如サイン会、サインC 以上、單寫サイン）：${signs.total + (model.signsOtherWinMarks || 0) === model.draws.wins - (model.signsMismatchRows || []).reduce((sum, row) => sum + row.wins, 0) ? '對得上' : '對不上，請回報'}。只認狀態 drawn（有實證）的中選；推定（inferred）${model.inferredDraws?.rows || 0} 列、中選 ${model.inferredDraws?.wins || 0}，只在這裡標記、不進任何數字。有 ${model.signsUnrecordedRows} 筆沒有記錄，不算、也不猜。`),
    ...((model.signsMismatchRows || []).length ? [element('p', 'review-audit-note', `簽名組成對不上（整列不列入簽名清單）：${model.signsMismatchRows.map(row => `${row.date} ${nameOf.get(row.memberId) || row.memberId} 中選 ${row.wins}`).join('、')}`)] : []),
    table(['種類', '個數'], [...Object.entries(signs.byType).map(([type, count]) => [type, count]), ['合計', signs.total]]),
    table(['日期', '成員', '種類', '個數'], model.signs.map(sign => [sign.date, nameOf.get(sign.memberId) || sign.memberId, sign.type, sign.count])),
  ));

  root.append(section('抽選槓龜口徑',
    element('p', 'review-audit-note', `依 distinct 日期×部彙整抽選紀錄：同一部任一列中選，該部就算中選。最長槓龜是連續沒中的 distinct 部數，起訖保留日期與部號；0 中選頁面門檻為已抽選部 ≥20。`),
    table(['已抽選 distinct 部', '最長槓龜 distinct 部', '槓龜起訖部別'], [[
      fmt(model.draws.drawnSlots), fmt(model.draws.longestDrySlots),
      model.draws.drySpan ? `${drySlotLabel(model.draws.drySpan.from, model.draws.drySpan.fromPart)} – ${drySlotLabel(model.draws.drySpan.to, model.draws.drySpan.toPart)}` : '—',
    ]]),
  ));

  const { ratios, evidence, persona } = model.parts;
  const share = (part, whole, ratio) => `${fmt(part)} / ${fmt(whole)} 張 = ${pct(ratio)}`;
  root.append(section('部別人格比例',
    table(['判定（由上往下，先符合的算）', '門檻', '你的數字'], [
      [`全日程型（跑 4 部以上的 ${evidence.allDayDays} 天）`, '≥ 50%', share(evidence.allDayTickets, evidence.allTickets, ratios.allDayShare)],
      ['壓軸型（當日最大部號 ≥4）', '≥ 40%', share(evidence.finaleTickets, evidence.partedTickets, ratios.finaleShare)],
      ['早鳥型（第 1–2 部）', '≥ 40%', share(evidence.earlyTickets, evidence.partedTickets, ratios.earlyShare)],
    ]),
    element('p', 'review-audit-note', `判定結果：${({ allday: '全日程型', finale: '壓軸型', early: '早鳥型', free: '自由型' })[persona] || '資料不足'}；早鳥與壓軸都達門檻時，比例較高者優先，平手早鳥優先。`),
  ));

  const { records } = model;
  const who = ids => ids.map(id => nameOf.get(id) || id).join('、');
  const recordRows = [];
  const a = records.mostPeople;
  if (a) recordRows.push(['a 一日最多人', `${a.value} 人`, `${a.date}・${a.tickets} 張`, who(a.memberIds)]);
  const b = records.mostPeopleInPart;
  if (b) recordRows.push(['b 同部最多人', `${b.value} 人`, `${b.date} 第 ${b.part} 部・${b.tickets} 張`, who(b.memberIds)]);
  const c = records.mostPartsOnePerson;
  if (c) recordRows.push(['c 同一人一日最多部', `${c.value} 部（${c.tied} 組並列）`, c.holders.map(h => `${h.date} 第 ${h.parts.join('・')} 部 ${h.tickets} 張`).join('／'), c.holders.map(h => who([h.memberId])).join('／')]);
  const d = records.mostParts;
  if (d) recordRows.push(['d 一日最多部', `${d.value} 部`, `${d.date}・${d.tickets} 張`, '']);
  const e = records.longestCombo;
  if (e) recordRows.push(['e 同部單人最多', `${e.value} 張`, `${e.date} 第 ${e.part} 部`, who([e.memberId])]);
  const f = records.busiest;
  if (f) recordRows.push([`f ${recordName('busiest', f.value)}`, `${f.value} 次`, `${f.date}・${f.people} 人 ${f.tickets} 張`, '']);
  const egg = records.mostDays;
  if (egg) recordRows.push(['彩蛋 見面天數', `${egg.days} / ${egg.totalDays} 天`, '', who(egg.memberIds)]);
  const rec = model.audit?.reconcile;
  if (rec) {
    const names = (map) => Object.entries(map).sort((x, y) => y[1] - x[1]).map(([name, n]) => `${name} ${n}`).join('、') || '—';
    root.append(section('對帳：統計中心 vs 回顧（同一個 specialDrawingForRow、同一批列，只差年份範圍）',
      element('p', 'review-audit-note', `統計中心全期間中選 ${rec.statsCenterTotal}（${names(rec.statsCenterByMember)}）；回顧 ${model.year} 年 ${rec.reviewTotal}（${names(rec.reviewByMember)}）；被年份範圍排除 ${rec.excludedWins}；${rec.balanced ? '對得上（全期間 = 當年度 + 排除）' : '對不上，請回報'}。`),
      table(['日期', '成員', '中選', '類型', '排除原因'], rec.excluded.length
        ? rec.excluded.map(entry => [entry.date || '—', entry.member, entry.wins, Object.entries(entry.types).map(([type, n]) => `${type}×${n}`).join('、'), entry.reason])
        : [['—', '—', 0, '—', '沒有被排除的中選']])));
  }

  const day = model.biggestDay;
  root.append(section('最大的一場（不再是回顧頁；12 格短註候選與核對用）', day
    ? table(['日期', '場地', '張數', '部數', '成員（張數）'], [[day.date, day.venue || '—', day.count, day.partCount || '—',
      day.members.map(entry => `${nameOf.get(entry.id) || entry.id} ${entry.count}`).join('、')]])
    : element('p', 'review-audit-note', '沒有任何一天是用活動日期記錄的。')));

  root.append(section('跑步達人紀錄', table(['紀錄', '數字', '日期', '誰'], recordRows)));

  const ranking = glamourRanking(model);
  root.append(section('最華麗的一部（前三）',
    table(['日期・部', '場地', '華麗度', '名單（級別・張數）', '張數'], ranking.slice(0, 3).map(slot => [
      `${slot.date} 第 ${slot.part} 部`, slot.venue || '—', slot.score,
      slot.people.map(person => `${person.name} ${person.tier}・${person.count}`).join('、'), slot.tickets,
    ])),
    element('p', 'review-audit-note', 'S 10、A 6、B 3、C 1，以人計。內部算法，不進任何頁面或出口；平手比張數，再比日期早。'),
  ));

  const duel = showdownOf(model);
  if (duel) {
    const rows = [
      ['總張數', item => fmt(item.count)], ['出現天數', item => item.days], ['部次', item => item.partCount],
      ['單日最高', item => `${item.bestDay.count}（${item.bestDay.date}）`], ['單部最高', item => item.bestPart], ['每日勝場', item => item.wins],
      ['打法', item => `${item.style.label || '不貼標籤'}${item.style.evidence ? `：${item.style.evidence}` : ''}`],
    ];
    root.append(section('今年的修羅場',
      table(['', ...duel.contenders.map(item => item.name)], rows.map(([label, value]) => [label, ...duel.contenders.map(value)])),
      table(['關鍵時刻', '數字'], [...duel.moments.map(moment => [moment.title, moment.value]),
        ...(duel.closest ? [['最接近的一天（不上頁面）', `${duel.closest.date} 差 ${duel.closest.spread}（${duel.closest.values.join('-')}）`]] : [])]),
      table(['換人領先', '誰超車', '當時張數'], duel.changes.map(change => [change.date, nameOf.get(change.to), duel.contenders.map(item => change.values[item.id]).join('-')])),
      element('p', 'review-audit-note', `同部相遇 ${duel.meetings} 次。結語：${duel.verdict}`),
    element('p', 'review-audit-note', `${STYLE_RULES}每日勝場：三人中當天張數單獨最高的人得一天，並列不算。`),
    ));
  } else {
    const supreme = supremeOf(model);
    root.append(section('今年的修羅場', element('p', 'review-audit-note', supreme
      ? `觸發「至高無上的單推」：${supreme.member.name} 佔 ${supreme.purity}%（全年 30 張以上，且佔 90% 以上或只有一位成員）。其他：${supreme.others.map(other => `${other.name} ${other.count}`).join('、') || '無'}`
      : `不顯示（不足兩位成員或活動日不足兩天）。結語：${verdict(model)}`)));
  }

  const without = model.members.filter(member => !officialPhotoPath(member.name));
  root.append(section('官方頭像',
    element('p', 'review-audit-note', `${model.members.length} 人裡 ${model.members.length - without.length} 人有官方照片。${without.length ? `缺：${without.map(member => member.name).join('、')}（回顧裡顯示首字，可在設定自己上傳）` : '全部都有。'}`),
  ));

  root.append(section('完売級別表',
    table(['級別', '成員（今年見過的）'], ['S', 'A', 'B', 'C'].map(tier => [tier, model.members.filter(member => member.tier === tier).map(member => member.name).join('、') || '—'])),
    element('p', 'review-audit-note', '級別分數：S 10、A 6、B 3、C 1；程式內建（68th OS盤完売表＋站長的抽選紀錄校準），設定頁不提供編輯，也不進任何頁面或文案。'),
  ));

  const all = element('details', 'review-audit-details');
  all.append(element('summary', '', `全部成員排名（${model.members.length} 人）`),
    table(['名次', '成員', '張數', '上半年', '下半年', '首次'], model.members.map((member, index) => [index + 1, member.name, fmt(member.count), fmt(member.h1), fmt(member.h2), member.firstDate])));
  root.append(all);

  const merged = element('details', 'review-audit-details');
  merged.append(element('summary', '', `合併的紀錄群組（${model.audit.mergedGroups.length} 組）`),
    table(['日期', '成員', '部', '計入張數', '來源', '原始紀錄數'], model.audit.mergedGroups.map(group => [group.date, group.memberName, group.part ?? '—', fmt(group.count), group.sources.join(' + '), group.lotIds.length])));
  root.append(merged);

  if (model.audit.transferRows.length) {
    const transfers = element('details', 'review-audit-details');
    transfers.append(element('summary', '', `轉入券（${model.audit.transferRows.length} 筆）`),
      table(['日期', '成員', '部', '張數'], model.audit.transferRows.map(row => [row.date, row.memberName, row.part ?? '—', fmt(row.count)])));
    root.append(transfers);
  }

  const days = element('details', 'review-audit-details');
  days.append(element('summary', '', `每日明細（${model.days.length} 天）`),
    table(['日期', '張數', '場地', '部數', '日期來源', '成員'], model.days.map(day => [day.date, fmt(day.count), day.venue || '—', day.parts.length, day.dateBasis === 'event' ? '活動日' : '匯入日', day.members.map(m => `${nameOf.get(m.id) || m.id} ${m.count}`).join('、')])));
  root.append(days);
  return root;
}

let open = null;

export function closeReviewAudit() {
  open?.remove();
  open = null;
}

/** Mount the overlay. `snapshot` is the app's loadTicketSnapshot() result. */
export async function openReviewAudit({ db, snapshot, year = 2026 }) {
  closeReviewAudit();
  const overlay = element('div', 'review-audit');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', `${year} 年度回顧資料核對`);
  const bar = element('div', 'review-audit-bar');
  const close = element('button', 'review-audit-close', '關閉');
  close.type = 'button';
  close.addEventListener('click', () => {
    closeReviewAudit();
    if (location.hash.startsWith('#review')) history.replaceState(null, '', location.pathname + location.search);
  });
  bar.append(element('h1', '', `${year} 年度回顧・資料核對`), close);
  const content = element('div', 'review-audit-content', '計算中⋯');
  overlay.append(bar, content);
  document.body.append(overlay);
  open = overlay;
  try {
    const extras = await readExtras(db);
    const model = buildYearReview({ ...snapshot, importBatches: extras.importBatches }, { year, memberStyles: extras.memberStyles });
    const statistics = calculateStatistics(snapshot, { year: String(year), to: model.todayJapan });
    content.textContent = '';
    content.append(renderAuditView(model, statistics));
  } catch (error) {
    content.textContent = `無法計算：${error?.message || error}`;
  }
  return overlay;
}

/** `#review/2026?audit` (or `#review/2026/audit`) -> year, else null. */
export function auditYearFromHash(hash) {
  const match = String(hash || '').match(/^#review\/(\d{4})(?:\?audit|\/audit)$/);
  return match ? Number(match[1]) : null;
}
