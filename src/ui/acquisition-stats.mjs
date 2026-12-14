import { acquisitionFor as calculateAcquisitionStats } from '../services/withlive-stats.mjs';
import { REASON_LABELS } from '../domain/withlive-ledger.mjs';
import { comparePartIdentity, partIdentity, partIdentityName } from '../domain/part-identity.mjs';
import { getScheduleSessionTime } from './schedule.mjs';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function card(label, value, hint) {
  const node = element('article', 'statistics-card');
  node.append(element('span', 'statistics-card-label', label), element('strong', 'statistics-card-value', Number(value || 0).toLocaleString('zh-Hant-TW')));
  if (hint) node.append(element('small', 'statistics-card-hint', hint));
  return node;
}

function filter(label, field, value, options) {
  const wrap = element('label', 'filter-field statistics-filter-field');
  wrap.append(element('span', '', label));
  const select = element('select');
  for (const option of options) {
    const item = element('option', '', option.label);
    item.value = option.value;
    select.append(item);
  }
  select.value = value || '';
  select.dataset.acquisitionFilter = field;
  wrap.append(select);
  return wrap;
}

const FORMAT_OPTIONS = [{ value: '', label: '全部形式' }, { value: 'physical', label: '實體' }, { value: 'online', label: '線上' }];

const FORMAT_LABELS = { physical: '實體', online: '線上', unknown: '形式未記錄' };
const countCells = row => [row.owned, row.specialWins];
const COUNT_HEADERS = ['總券數', '中選'];
const TABLES = Object.freeze({
  members: { title: '各成員張數', headers: ['成員', ...COUNT_HEADERS], rows: result => (result.byMember || []).map(row => [row.memberName || '成員待確認', ...countCells(row)]) },
  dates: { title: '各日期張數', headers: ['日期', ...COUNT_HEADERS], rows: result => (result.byDate || []).map(row => [row.date || '日期未記錄', ...countCells(row)]) },
  slots: { title: '各成員／日期／部別明細', headers: ['日期', '成員', '部別', '形式', ...COUNT_HEADERS],
    rows: result => (result.slots || []).map(row => [row.date || '日期未記錄', row.memberName || '成員待確認', row.part ? `第 ${row.part} 部` : row.partLabel === '振替部' ? '振替部' : '部別未記錄', FORMAT_LABELS[row.format] || row.format, ...countCells(row)]) },
});

/** A collapsed disclosure carries its rows only once it is opened: nothing here is visible before then, so the
 *  first render does not pay for hundreds of hidden table cells. */
function detailTable(key, result, limit = 400) {
  const { title, headers, rows } = TABLES[key];
  const details = element('details', 'acquisition-details');
  details.dataset.acquisitionDetail = key;
  details.append(element('summary', '', title));
  const wrap = element('div', 'acquisition-table-wrap');
  const grid = element('table', 'acquisition-table');
  const head = element('tr');
  for (const header of headers) head.append(element('th', '', header));
  const thead = element('thead');
  thead.append(head);
  const body = element('tbody');
  grid.append(thead, body);
  wrap.append(grid);
  details.append(wrap);
  let filled = false;
  const fill = () => {
    if (filled) return;
    filled = true;
    const all = rows(result);
    for (const cells of all.slice(0, limit)) {
      const tr = element('tr');
      for (const cell of cells) tr.append(element('td', '', cell));
      body.append(tr);
    }
    if (!all.length) { const tr = element('tr'); const td = element('td', '', '沒有符合條件的資料。'); td.colSpan = headers.length; tr.append(td); body.append(tr); }
    if (all.length > limit) details.append(element('p', 'acquisition-note', `僅顯示前 ${limit} 筆，共 ${all.length} 筆；請用上方篩選縮小範圍。`));
  };
  details.addEventListener('toggle', () => { if (details.open) fill(); });
  if (details.open) fill();
  return details;
}

function appendDetailTables(section, result, keys) {
  for (const key of keys) section.append(detailTable(key, result));
  return section;
}

/** "中選與券數變動": a separate section, so the existing cumulative statistics and charts are untouched. */
export function renderAcquisitionStats(snapshot, filters = {}, precomputed = null, { detailKeys = null } = {}) {
  const result = precomputed || calculateAcquisitionStats(snapshot, filters);
  const section = element('section', 'statistics-section acquisition-section');
  section.dataset.acquisitionSection = 'true';
  if (detailKeys) return appendDetailTables(section, result, detailKeys);
  section.append(element('h3', 'statistics-section-title', '中選與券數變動'));
  section.append(element('p', 'acquisition-note', '實體サイン会、線上サインA／B 的「×數量」統一計算中選張數；不分 A／B。全部匯入紀錄視為已抽選，沒有標出中選數量就是中選 0 張。「枚」是持券張數，抽選済み及推し増し不是中選。更新比對也會同步修正中選結果。'));

  const bar = element('div', 'acquisition-filters');
  bar.append(
    filter('活動', 'eventId', result.filters.eventId, [{ value: '', label: '全部活動' }, ...result.options.events]),
    filter('月份', 'month', result.filters.month, [{ value: '', label: '全部月份' }, ...result.options.months.map(value => ({ value, label: value }))]),
    filter('成員', 'memberId', result.filters.memberId, [{ value: '', label: '全部成員' }, ...result.options.members.map(row => ({ value: row.memberId, label: row.name }))]),
    filter('形式', 'format', result.filters.format, FORMAT_OPTIONS),
    filter('變動原因', 'reason', result.filters.reason, [{ value: '', label: '全部原因' }, ...Object.entries(REASON_LABELS).map(([value, label]) => ({ value, label }))]),
  );
  section.append(bar);

  const grid = element('div', 'acquisition-grid');
  grid.dataset.acquisitionCards = 'true';
  grid.append(
    card('持有張數', result.currentHoldings, '包含已參加的歷史持券'),
    card('中選張數', result.specialWins, '實體與線上合計，不分 A／B'),
    card('持券成員', result.holdingMemberCount, '有持券紀錄的不同成員'),
    card('已參加', result.usedQuantity, '由參加狀態計算的張數'),
  );
  section.append(grid);
  if (result.used) section.append(element('p', 'acquisition-note', `比對時以「已使用」原因減少的券：${result.used} 張。`));
  if (result.unexplained) section.append(element('p', 'acquisition-note acquisition-warning', `另有 ${result.unexplained > 0 ? '+' : ''}${result.unexplained} 張無法歸入上述分類（例如已回收票券造成的調整），保留供你核對。`));
  appendDetailTables(section, result, ['members', 'dates', 'slots']);

  section.append(element('h4', 'statistics-section-title', '歷次 WithLIVE 更新紀錄'));
  const history = element('ul', 'acquisition-list');
  if (!result.history.length) history.append(element('li', '', '尚未使用 WithLIVE 更新比對。'));
  for (const entry of result.history) {
    const item = element('li', entry.revertedAt ? 'is-reverted' : '');
    item.dataset.snapshotId = entry.id;
    const when = new Date(entry.createdAt);
    const label = `${Number.isNaN(when.getTime()) ? entry.createdAt : when.toLocaleString('zh-Hant-TW', { hour12: false })} · ${entry.format === 'online' ? '線上' : '實體'}`;
    item.append(element('span', '', `${label}${entry.revertedAt ? ' · 已撤銷' : ''}`),
      element('span', '', `新增 ${entry.increase} · 減少 ${entry.decrease} · 轉券 ${entry.transferred}`));
    if (entry.id === result.latestUndoableId) {
      const undo = element('button', 'sub-button', '撤銷此次更新');
      undo.type = 'button';
      undo.dataset.acquisitionUndo = entry.id;
      item.append(undo);
    }
    history.append(item);
  }
  section.append(history);

  section.append(element('h4', 'statistics-section-title', '券數異動明細'));
  const list = element('ul', 'acquisition-list');
  if (!result.movements.length) list.append(element('li', '', '沒有符合條件的異動。'));
  for (const move of result.movements.slice(0, 200)) {
    const item = element('li');
    item.append(element('span', '', `${move.date || '日期未記錄'} · ${move.memberName || '成員'}${move.part ? ` 第 ${move.part} 部` : ''}`),
      element('span', '', `${move.delta > 0 ? '+' : ''}${move.delta} 張 · ${move.reasonLabel}`));
    list.append(item);
  }
  section.append(list);
  return section;
}

/** Compact multi-select controls: zero selections mean all, allowing multiple dates,
 * members and formats without replacing the dropdown while it is open. */
function multiChoice(label, field, options, values = []) {
  const details = element('details', 'winning-filter-choice');
  details.dataset.winningFilter = field;
  const summary = element('summary', '', label + (values.length ? ' · 已選 ' + values.length : ' · 全部'));
  const list = element('div', 'winning-filter-options');
  for (const option of options) {
    const choice = element('label', 'winning-filter-option');
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.value = option.value;
    checkbox.checked = values.includes(option.value);
    checkbox.dataset.acquisitionMultiFilter = field;
    choice.append(checkbox, element('span', '', option.label));
    list.append(choice);
  }
  if (!options.length) list.append(element('p', 'acquisition-note', '沒有可選資料。'));
  const clear = element('button', 'winning-filter-clear', '全部顯示');
  clear.type = 'button';
  clear.dataset.winningClearField = field;
  const popover = element('div', 'winning-filter-popover');
  popover.append(list, clear);
  details.append(summary, popover);
  return details;
}

function winningMetric(label, value, highlighted = false) {
  const cell = element('span', 'winning-line-metric' + (highlighted ? ' is-winning' : ''));
  cell.append(element('small', '', label), element('strong', '', String(value)));
  return cell;
}

/** Group existing filtered, projected slots by activity date > part > member. No writes or new projections. */
export function groupWinningSlotsByDate(slots = []) {
  const dates = new Map();
  for (const slot of slots) {
    if (!Number.isFinite(slot.owned) || slot.owned <= 0) continue;
    const date = slot.date || '日期待確認';
    if (!dates.has(date)) dates.set(date, { date, owned: 0, specialWins: 0, parts: new Map() });
    const day = dates.get(date);
    day.owned += slot.owned;
    day.specialWins += slot.specialWins || 0;
    const partId = partIdentity(slot);
    if (!day.parts.has(partId)) day.parts.set(partId, {
      id: partId, owned: 0, specialWins: 0, members: new Map(),
      time: getScheduleSessionTime({ ...slot, eventDate: slot.date }),
    });
    const part = day.parts.get(partId);
    part.owned += slot.owned;
    part.specialWins += slot.specialWins || 0;
    const key = String(slot.memberId || slot.memberName || '成員待確認');
    if (!part.members.has(key)) part.members.set(key, {
      memberId: slot.memberId, memberName: slot.memberName || '成員待確認',
      owned: 0, specialWins: 0, specialDrawPending: 0, specialDrawCompleted: 0,
    });
    const member = part.members.get(key);
    for (const field of ['owned', 'specialWins', 'specialDrawPending', 'specialDrawCompleted']) {
      member[field] += slot[field] || 0;
    }
  }
  return [...dates.values()].sort((a, b) => {
    if (a.date === '日期待確認') return 1;
    if (b.date === '日期待確認') return -1;
    return b.date.localeCompare(a.date);
  }).map(day => ({
    date: day.date, owned: day.owned, specialWins: day.specialWins,
    parts: [...day.parts.values()].sort((a, b) => comparePartIdentity(a.id, b.id))
      .map(part => ({
        id: part.id, owned: part.owned, specialWins: part.specialWins, time: part.time,
        members: [...part.members.values()].sort((a, b) =>
          a.memberName.localeCompare(b.memberName, 'ja')),
      })),
  }));
}

/** Same two fixed columns on every date and part row: 中選 first, then 張數, so counts line up.
 * The 中選 cell stays as an empty placeholder when there is no win. */
function winningSummaryCounts(owned, specialWins) {
  const counts = element('span', 'winning-summary-counts');
  const won = element('span', 'winning-summary-won',
    specialWins > 0 ? '中選 ' + specialWins.toLocaleString('zh-Hant-TW') : '');
  if (!(specialWins > 0)) won.setAttribute('aria-hidden', 'true');
  counts.append(won,
    element('span', 'winning-summary-owned', owned.toLocaleString('zh-Hant-TW') + ' 張'));
  return counts;
}

function winningDateLines(slots) {
  const list = element('div', 'winning-date-list');
  list.setAttribute('aria-label', '依日期排列的持券詳細');
  const groups = groupWinningSlotsByDate(slots);
  const batchSize = 24;
  let loaded = 0;
  const more = element('button', 'sub-button winning-date-more', '');
  more.type = 'button';
  const showMore = () => {
    const fragment = document.createDocumentFragment();
    for (const day of groups.slice(loaded, loaded + batchSize)) {
      const date = element('details', 'winning-date-details');
      date.dataset.winningDate = day.date;
      const heading = element('summary', 'winning-line winning-date-summary');
      heading.append(element('strong', 'winning-line-name', day.date),
        winningSummaryCounts(day.owned, day.specialWins),
        element('span', 'winning-member-chevron', '⌄'));
      date.append(heading);
      // Only build the day's part sections if the visitor opens it.
      date.addEventListener('toggle', () => {
        if (!date.open || date.querySelector('.winning-date-parts')) return;
        const parts = element('div', 'winning-date-parts');
        for (const group of day.parts) {
          const part = element('details', 'winning-part-details');
          part.dataset.winningPart = group.id;
          const title = element('summary', 'winning-line winning-part-summary');
          const label = partIdentityName(group.id) +
            (/^\d+$/.test(group.id) && group.time ? '  ' + group.time : '');
          title.append(element('strong', 'winning-line-name', label),
            winningSummaryCounts(group.owned, group.specialWins),
            element('span', 'winning-member-chevron', '⌄'));
          part.append(title);
          // Member metrics are mounted only for the opened part.
          part.addEventListener('toggle', () => {
            if (!part.open || part.querySelector('.winning-part-members')) return;
            const members = element('div', 'winning-part-members');
            for (const row of group.members) {
              const line = element('div', 'winning-line winning-date-member');
              const name = element(row.memberId ? 'button' : 'span', 'winning-line-name', row.memberName);
              if (row.memberId) {
                name.type = 'button';
                name.dataset.statisticsDetailMember = String(row.memberId);
                name.title = '開啟此成員的完整持券紀錄';
              }
              const values = element('div', 'winning-line-values');
              values.append(
                winningMetric('總券數', row.owned.toLocaleString('zh-Hant-TW')),
                winningMetric('中選', row.specialWins.toLocaleString('zh-Hant-TW'), row.specialWins > 0),
                winningMetric('待抽選', row.specialDrawPending.toLocaleString('zh-Hant-TW')),
                winningMetric('已抽選', row.specialDrawCompleted.toLocaleString('zh-Hant-TW')),
              );
              line.append(name, values);
              members.append(line);
            }
            part.append(members);
          });
          parts.append(part);
        }
        date.append(parts);
      });
      fragment.append(date);
    }
    loaded = Math.min(groups.length, loaded + batchSize);
    list.insertBefore(fragment, more);
    more.hidden = loaded >= groups.length;
    more.textContent = '顯示更多日期（剩餘 ' + (groups.length - loaded) + ' 天）';
  };
  more.addEventListener('click', showMore);
  list.append(more);
  showMore();
  if (!groups.length) list.append(element('p', 'statistics-empty', '目前篩選條件下沒有持券資料。'));
  return list;
}

/** Only this results subtree is rebuilt on checkbox changes.
 * Focus, open dropdown and scroll position all remain in the original DOM. */
function winningResults(snapshot, filters) {
  const result = calculateAcquisitionStats(snapshot, filters);
  const resultArea = element('div', 'winning-detail-results');
  const members = result.byMember.filter(row => row.owned > 0);
  const total = members.reduce((sum, row) => sum + row.owned, 0);
  resultArea.append(element('p', 'statistics-filter-feedback',
    '顯示 ' + members.length + ' 位成員 · ' + total.toLocaleString('zh-Hant-TW') + ' 張券'));

  if (filters.order === 'date') {
    resultArea.append(winningDateLines(result.slots || []));
    return resultArea;
  }

  const lines = element('div', 'winning-line-list');
  lines.setAttribute('aria-label', '持券詳細');
  for (const row of members.slice(0, 500)) {
    const expandable = element('details', 'winning-member-details');
    expandable.dataset.winningMemberId = String(row.memberId);
    const line = element('summary', 'winning-line');
    const member = element('span', 'winning-line-name', row.memberName || '成員待確認');
    member.title = '展開此成員的日期、部別與券紀錄';
    const values = element('div', 'winning-line-values');
    const wins = row.specialWins || 0;
    const pending = row.specialDrawPending || 0;
    const drawn = row.specialDrawCompleted || 0;
    values.append(
      winningMetric('總券數', row.owned.toLocaleString('zh-Hant-TW')),
      winningMetric('中選', wins.toLocaleString('zh-Hant-TW'), wins > 0),
      winningMetric('待抽選', pending.toLocaleString('zh-Hant-TW')),
      winningMetric('已抽選', drawn.toLocaleString('zh-Hant-TW')),
    );
    line.append(member, values, element('span', 'winning-member-chevron', '⌄'));
    expandable.append(line);
    lines.append(expandable);
  }
  if (!members.length) lines.append(element('p', 'statistics-empty', '沒有符合條件的成員。'));
  resultArea.append(lines);
  if (members.length > 500) resultArea.append(element('p', 'acquisition-note',
    '僅顯示前 500 位成員，請選取日期或成員縮小範圍。'));

  // Keep pre-28a2 per-date / per-slot tables and WithLIVE audit tools available.
  // They are secondary disclosures, not duplicate four-KPI cards or a tall card wall.
  const legacy = renderAcquisitionStats(snapshot, filters, result, { detailKeys: ['dates', 'slots'] });
  for (const child of [...legacy.children]) {
    if (child.matches('.acquisition-details') && child.dataset.acquisitionDetail !== 'members') {
      resultArea.append(child);
    }
  }
  return resultArea;
}

/** Keep currently open member/date/part disclosures intact after a ticket edit.
 * The derived figures share the same filtered acquisition calculation as initial render. */
export function refreshWinningDetailMetrics(root, snapshot, filters = {}) {
  const container = root.querySelector('.winning-detail-section .winning-detail-results');
  if (!container) return;
  // Date view consists of lightweight disclosures with no inline edit forms.
  // Rebuild only its results after an edit, restoring expanded dates/parts.
  if (filters.order === 'date') {
    const previous = container;
    const expanded = new Set([...previous.querySelectorAll('details[open][data-winning-date], details[open][data-winning-part]')]
      .map(row => row.dataset.winningDate !== undefined
        ? 'd:' + row.dataset.winningDate
        : 'p:' + row.closest('[data-winning-date]')?.dataset.winningDate + ':' + row.dataset.winningPart));
    const next = winningResults(snapshot, filters);
    for (const row of next.querySelectorAll('details[data-winning-date], details[data-winning-part]')) {
      const key = row.dataset.winningDate !== undefined
        ? 'd:' + row.dataset.winningDate
        : 'p:' + row.closest('[data-winning-date]')?.dataset.winningDate + ':' + row.dataset.winningPart;
      if (expanded.has(key)) row.open = true;
    }
    previous.replaceWith(next);
    return;
  }
  const result = calculateAcquisitionStats(snapshot, filters);
  const members = result.byMember.filter(row => row.owned > 0);
  const rows = new Map(result.byMember.map(row => [String(row.memberId), row]));
  const feedback = container.querySelector('.statistics-filter-feedback');
  if (feedback) {
    const total = members.reduce((sum, row) => sum + row.owned, 0);
    feedback.textContent = '顯示 ' + members.length + ' 位成員 · ' +
      total.toLocaleString('zh-Hant-TW') + ' 張券';
  }
  for (const member of container.querySelectorAll('.winning-member-details')) {
    const row = rows.get(String(member.dataset.winningMemberId));
    const wins = row?.specialWins || 0;
    const values = [
      row?.owned || 0,
      wins,
      row?.specialDrawPending || 0,
      row?.specialDrawCompleted || 0,
    ];
    member.querySelectorAll(':scope > .winning-line .winning-line-metric strong')
      .forEach((value, index) => {
        if (index < values.length) {
          value.textContent = typeof values[index] === 'number'
            ? values[index].toLocaleString('zh-Hant-TW') : values[index];
        }
      });
    const metrics = member.querySelectorAll(':scope > .winning-line .winning-line-metric');
    metrics[1]?.classList.toggle('is-winning', wins > 0);
  }
}

/** Reuse this after a checkbox changes, rather than rerendering the entire page. */
export function updateWinningDetailResults(root, snapshot, filters = {}) {
  const existing = root.querySelector('.winning-detail-section .winning-detail-results');
  if (existing) existing.replaceWith(winningResults(snapshot, filters));
}

export function renderWinningDetailSection(snapshot, filters = {}) {
  const full = calculateAcquisitionStats(snapshot);
  const section = element('section', 'statistics-section winning-detail-section');
  section.dataset.winningDetailSection = 'true';
  section.append(element('h3', 'statistics-section-title', '持券詳細'));
  const controls = element('div', 'winning-filter-bar');
  const dates = (full.options.dates || []).map(date => ({ value: date, label: date }));
  const orderLabel = element('label', 'filter-field statistics-filter-field winning-order-field');
  orderLabel.append(element('span', '', '排列方式'));
  const order = element('select');
  order.dataset.winningOrder = 'true';
  order.setAttribute('aria-label', '排列方式');
  for (const [value, label] of [['member', '排列方式 · 依成員'], ['date', '排列方式 · 依日期']]) {
    const option = element('option', '', label);
    option.value = value;
    order.append(option);
  }
  order.value = filters.order === 'date' ? 'date' : 'member';
  orderLabel.append(order);
  controls.append(
    orderLabel,
    multiChoice('活動日期', 'dates', dates, filters.dates || []),
    multiChoice('成員', 'memberIds', (full.options.members || []).map(row => ({ value: String(row.memberId), label: row.name })), filters.memberIds || []),
    multiChoice('形式', 'formats', [
      { value: 'physical', label: '實體' },
      { value: 'online', label: '線上' },
      { value: 'unknown', label: '形式未記錄' },
    ], filters.formats || []),
  );
  const reset = element('button', 'sub-button winning-reset', '清除篩選');
  reset.type = 'button';
  reset.dataset.winningResetFilters = 'true';
  controls.append(reset);
  // Keep a way to reverse a real update without restoring the unwanted audit lists.
  if (full.latestUndoableId) {
    const undo = element('button', 'sub-button winning-undo', '撤銷最近更新');
    undo.type = 'button';
    undo.dataset.acquisitionUndo = full.latestUndoableId;
    controls.append(undo);
  }
  section.append(controls, winningResults(snapshot, filters));
  return section;
}
