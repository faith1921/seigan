import { comparePartIdentity, partIdentity } from '../domain/part-identity.mjs';

/** Tickets still usable: remaining if known, else owned minus attended (never the full owned count). */
const availableOf = row => Number.isSafeInteger(row.remainingQuantity) ? row.remainingQuantity
  : Number.isSafeInteger(row.ownedQuantity) ? Math.max(0, row.ownedQuantity - (Number.isSafeInteger(row.attendedQuantity) ? row.attendedQuantity : 0)) : 0;
const PARTICIPATION_LABELS = Object.freeze({
  attended: '已參加',
  unattended: '未參加',
  partial: '部分參加',
  unknown: '參加狀態未記錄',
});

const SOURCE_LABELS = Object.freeze({
  official_shop_mail: '官店郵件',
  official_shop_details: '官店応募詳細',
  withlive_physical: 'WithLIVE 實體',
  withlive_online: 'WithLIVE 線上',
  manual: '手動紀錄',
});

function element(name, className, text) {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

// Official session windows, scoped to specific release dates and formats.
// Do not reuse times by part across unrelated releases:
// 2026/11 2-shot album: https://www.universal-music.co.jp/akb48/news/2026-09-12-2/
// 2026/12–2027/03 69th online: https://www.akb48.co.jp/news/detailpage/486379499
// 2027/01–04 69th offline: https://www.akb48.co.jp/news/detailpage/486379500
const TWO_SHOT_DATES = new Set(['2026-11-21', '2026-11-22']);
const TWO_SHOT_OSAKA_DATES = new Set(['2026-12-19']);
const ONLINE_69TH_DATES = new Set(['2026-12-26', '2026-12-27', '2027-01-30', '2027-01-31', '2027-03-20', '2027-03-21']);
const OFFLINE_69TH_DATES = new Set(['2027-01-09', '2027-01-10', '2027-01-23', '2027-01-24', '2027-02-06', '2027-02-07', '2027-03-07', '2027-04-10', '2027-04-11', '2027-04-25']);
const TWO_SHOT_TIMES = Object.freeze([
  '', '10:00–11:15', '11:30–12:45', '13:00–14:15', '14:30–15:45',
  '16:00–17:15', '17:30–18:45', '19:00–20:15',
]);
const TWO_SHOT_OSAKA_TIMES = Object.freeze([
  '', '09:45–11:00', '11:15–12:30', '12:45–14:00', '14:15–15:30',
  '15:45–17:00', '17:15–18:30', '18:45–20:00',
]);
const ONLINE_69TH_TIMES = Object.freeze([
  '', '10:30–11:30', '11:45–12:45', '13:00–14:00', '14:15–15:15',
  '15:30–16:30', '16:45–17:45', '18:00–19:00',
]);
const OFFLINE_69TH_TIMES = Object.freeze([
  '', '10:30–11:45', '12:00–13:15', '13:30–14:45', '15:00–16:15',
  '16:30–17:45', '18:00–19:15',
]);

/** Return a documented Japanese-local session window, or '' if unknown.
 * Explicit WithLIVE times take priority because individual sessions can vary.
 * Never guess a time merely from a part number on unrelated dates. */
export function getScheduleSessionTime(row) {
  const direct = String(row?.sessionTime || row?.event?.sessionTime || '').trim();
  if (/^(?:[01]\d|2[0-3]):[0-5]\d(?:[–-](?:[01]\d|2[0-3]):[0-5]\d)?$/.test(direct)) return direct;
  const date = row?.eventDate || row?.event?.date || '';
  const part = Number(row?.part);
  if (!Number.isSafeInteger(part) || part < 1) return '';
  const format = row?.format || row?.event?.format || 'unknown';
  if (TWO_SHOT_DATES.has(date) && format !== 'online') return TWO_SHOT_TIMES[part] || '';
  if (TWO_SHOT_OSAKA_DATES.has(date) && format !== 'online') return TWO_SHOT_OSAKA_TIMES[part] || '';
  if (ONLINE_69TH_DATES.has(date) && format === 'online') return ONLINE_69TH_TIMES[part] || '';
  if (OFFLINE_69TH_DATES.has(date) && format !== 'online') return OFFLINE_69TH_TIMES[part] || '';
  return '';
}

function dateLabel(row) {
  return row.eventDate || row.event?.date || row.eventDateText || '日期待確認';
}

export function getDateConfidenceLabel(row) {
  const confidence = row.dateConfidence || row.event?.dateConfidence || 'unknown';
  if (confidence === 'confirmed') return '日期已確認';
  if (confidence === 'inferred') return '日期推定';
  return '日期待確認';
}

export function getSourceLabel(row) {
  const kind = row.source?.kind || row.source || 'unknown';
  return SOURCE_LABELS[kind] || '來源待確認';
}

export function getActivityLabel(row) {
  const activity = row.activityType || row.event?.activityType || 'unknown';
  if (activity === 'handshake') return '實體握手會';
  if (activity === 'photo') return '2ショット写真会';
  if (activity === 'talk') return row.format === 'online' ? '線上お話し會' : 'お話し會';
  if (activity === 'unknown') return '活動類型待確認';
  return activity;
}

/** Official Shop's "追加抽選企画" is a sales/drawing prefix, not a benefit.
 * Omit it from the upcoming schedule only; preserve raw ticket data and source. */
export function displayScheduleBenefit(value) {
  return String(value || '').replace(/^追加抽選企画\s*[:：]\s*/u, '').trim();
}

export function getDeleteConfirmationText(row) {
  const member = row.member?.name || row.memberName || '這筆券紀錄';
  const part = Number.isSafeInteger(row.part) && row.part > 0 ? `第 ${row.part} 部` : row.partLabel === '振替部' ? '振替部' : '部別待確認';
  return `確定將「${member}」${dateLabel(row)} ${part}移至回收桶嗎？之後可在「資料設定」中復原。`;
}

/** Record removal and transfer controls. In-place ticket edits stay unavailable here; transfers go through
 * the transfer dialog, which validates against the same projected holdings the schedule shows. */
export function createTicketCard(row, { history = false, grouped = false, showSession = true } = {}) {
  const card = element('article', `ticket-card${history ? ' history-ticket-card' : ''}`);
  card.dataset.ticketId = String(row.id || '');
  const member = row.member?.name || row.memberName || '成員待確認';
  const part = Number.isSafeInteger(row.part) && row.part > 0 ? `第 ${row.part} 部` : row.partLabel === '振替部' ? '振替部' : '部別待確認';

  const header = element('div', 'ticket-card-header');
  const identity = element('span', grouped ? 'ticket-card-identity ticket-card-identity-grouped' : 'ticket-card-identity');
  identity.append(element('h3', 'ticket-card-title', grouped ? member : `${member} · ${part}`));
  if (grouped) {
    const benefit = displayScheduleBenefit(row.benefit);
    if (benefit) identity.append(element('span', 'ticket-grouped-benefit', benefit));
  }
  header.append(identity);
  const quantity = history
    ? Number.isSafeInteger(row.ownedQuantity) ? `${row.ownedQuantity}張` : '券數待確認'
    : Number.isSafeInteger(row.remainingQuantity) ? `${row.remainingQuantity}張` : Number.isSafeInteger(row.ownedQuantity) ? `${availableOf(row)}張` : '券數待確認';
  header.append(element('strong', 'ticket-card-count', quantity));
  card.append(header);

  const benefit = history ? (row.benefit || '') : displayScheduleBenefit(row.benefit);
  const subtitle = history ? benefit : grouped ? '' : `${dateLabel(row)}${benefit ? ` · ${benefit}` : ''}`;
  const session = history || !showSession ? '' : getScheduleSessionTime(row);
  if (subtitle || session) {
    const line = element('div', 'ticket-card-date' + (session ? ' ticket-card-date-timed' : ''));
    if (subtitle) line.append(element('span', 'ticket-card-meta-text', subtitle));
    if (session) line.append(element('span', 'ticket-card-session-time', `⏰ ${session}（日本時間）`));
    card.append(line);
  }
  if (!history && row.ownedQuantity == null) card.append(element('span', 'ticket-badge', '券數待確認'));

  // A transferred lot is an ordinary available balance for onward transfers.
  // It is projected from the ledger, so keep its lineage but offer no undo button.
  if (row.recordType === 'application') return card;

  const details = element('details', grouped && !history ? 'ticket-details ticket-row-details' : 'ticket-details');
  const actionToggle = element('summary', 'ticket-action-toggle');
  if (grouped && !history) {
    // The whole member row is a native, keyboard-accessible disclosure.
    // Move its existing name, ticket count and benefit into the summary.
    actionToggle.setAttribute('aria-label', member + '，點選展開或收合券操作');
    actionToggle.append(...Array.from(card.childNodes));
  } else {
    actionToggle.textContent = '操作';
    details.addEventListener('toggle', () => {
      actionToggle.textContent = details.open ? '收起' : '操作';
    });
  }
  details.append(actionToggle);
  const actions = grouped && !history ? element('div', 'ticket-action-row') : details;
  if (row.recordType === 'adjustment') {
    details.append(element('p', 'ticket-transfer-note', '由 WithLIVE 更新比對新增；如需撤銷，請至統計中心的「中選與券數變動」。'));
  }
  const available = availableOf(row);
  if (available > 0 && row.eventDate && Number.isSafeInteger(row.part)) {
    const transfer = element('button', 'sub-button ticket-transfer-button', '轉券');
    transfer.type = 'button';
    transfer.dataset.action = 'transfer';
    transfer.dataset.ticketId = String(row.id || '');
    actions.append(transfer);
  }
  if (row.recordType === 'adjustment' || row.transferId) {
    // Synthetic rows have no standalone persisted ticketLot to soft-delete.
    // They can still be sent onward without reversing the previous transfer.
    if (actions !== details && actions.hasChildNodes()) details.append(actions);
    card.append(details);
    return card;
  }
  if (row.hasActiveTransfers) {
    details.append(element('p', 'ticket-transfer-note', '此券已有轉券紀錄，需先撤銷既有轉券才能移至回收桶。'));
  } else {
    const remove = element('button', 'danger-button ticket-remove-button', '移至回收桶');
    remove.type = 'button';
    remove.dataset.action = 'delete';
    remove.dataset.ticketId = String(row.id || '');
    actions.append(remove);
  }
  if (actions !== details && actions.hasChildNodes()) details.append(actions);
  card.append(details);
  return card;
}

function emptyState(message) {
  const empty = element('div', 'empty-state');
  empty.append(element('span', 'empty-flower', '✿'), element('p', '', message));
  return empty;
}

export const LAZY_SCHEDULE_ROWS = 300;

export function renderSchedule(container, rows = [], members = []) {
  // A transfer refreshes the projected holdings. Preserve the user's expanded
  // day(s) instead of collapsing every accordion on each successful transfer.
  const openDays = new Set([...container.querySelectorAll('.schedule-day[open]')]
    .map(day => day.dataset.scheduleKey || JSON.stringify([day.dataset.scheduleDate, '']))
    .filter(Boolean));
  // Each part is open by default. Preserve only the parts the visitor explicitly
  // collapsed when transfers or edits refresh the schedule.
  const closedParts = new Set([...container.querySelectorAll('.schedule-part:not([open])')]
    .map(part => part.dataset.schedulePartKey).filter(Boolean));
  container.replaceChildren();
  const remaining = rows.reduce((sum, row) => sum + availableOf(row), 0);
  const intro = element('p', 'page-summary', `未來日程${remaining ? ` · ${remaining.toLocaleString('zh-Hant-TW')}張` : ''}${rows.some(row => row.ownedQuantity == null) ? ' · 含券數待確認' : ''}`);
  container.append(intro);
  if (rows.length === 0) {
    container.append(emptyState('目前沒有未來活動。新增資料後，日程會出現在這裡。'));
    return;
  }
  const groups = new Map();
  for (const row of rows) {
    const date = dateLabel(row);
    const venue = row.event?.venue || row.venue || '場地待確認';
    const key = JSON.stringify([date, venue]);
    if (!groups.has(key)) groups.set(key, { date, venue, rows: [] });
    groups.get(key).rows.push(row);
  }
  // Large collections build a day's ticket cards only when that (initially collapsed) day is opened.
  const lazyDays = rows.length > LAZY_SCHEDULE_ROWS;
  const list = element('div', 'schedule-days');
  for (const group of groups.values()) {
    const day = element('details', 'schedule-day');
    // First visit starts collapsed; subsequent renders retain open date + venue.
    const key = JSON.stringify([group.date, group.venue]);
    day.dataset.scheduleKey = key;
    day.open = openDays.has(key);
    day.dataset.scheduleDate = group.date;
    const heading = element('summary', 'schedule-day-summary');
    const title = element('span', 'schedule-day-title');
    title.append(element('strong', '', group.date), element('small', '', group.venue));
    const quantity = group.rows.reduce((sum, row) => sum + availableOf(row), 0);
    heading.append(title, element('span', 'schedule-day-count', `${quantity.toLocaleString('zh-Hant-TW')}張`), element('span', 'schedule-chevron', '⌄'));
    const tickets = element('div', 'schedule-day-tickets');
    const fill = () => {
      if (tickets.hasChildNodes()) return;
      const parts = new Map();
      for (const row of group.rows) {
        const id = partIdentity(row) || 'unknown';
        const part = Number.isSafeInteger(row.part) && row.part > 0 ? row.part : null;
        const partLabel = part === null && row.partLabel === '振替部' ? '振替部' : '';
        if (!parts.has(id)) parts.set(id, { id, part, partLabel, rows: [] });
        parts.get(id).rows.push(row);
      }
      const ordered = [...parts.values()].sort((a, b) => comparePartIdentity(a.id === 'unknown' ? '' : a.id, b.id === 'unknown' ? '' : b.id));
      for (const section of ordered) {
        const part = element('details', 'schedule-part');
        const partKey = JSON.stringify([group.date, group.venue, section.part ?? section.id]);
        part.dataset.schedulePartKey = partKey;
        part.open = !closedParts.has(partKey);
        const total = section.rows.reduce((sum, row) =>
          sum + availableOf(row), 0);
        const windows = [...new Set(section.rows.map(getScheduleSessionTime))];
        const time = windows.length === 1 ? windows[0] : '';
        const title = element('span', 'schedule-part-label', section.part === null ? (section.partLabel || '部別待確認') : `第 ${section.part} 部`);
        const summary = element('summary', 'schedule-part-summary');
        const left = element('span', 'schedule-part-heading');
        left.append(title);
        if (time) {
          const timeText = element('span', 'schedule-part-time', time);
          timeText.title = '日本時間';
          timeText.setAttribute('aria-label', time + '（日本時間）');
          left.append(timeText);
        }
        summary.append(left, element('span', 'schedule-part-count', `${total.toLocaleString('zh-Hant-TW')}張`));
        const body = element('div', 'ticket-list schedule-part-tickets');
        for (const row of section.rows) body.append(createTicketCard(row, {
          members, grouped: true, showSession: !time,
        }));
        part.append(summary, body);
        tickets.append(part);
      }
    };
    if (lazyDays) {
      day.addEventListener('toggle', () => { if (day.open) fill(); });
      if (day.open) fill();
    } else fill();
    day.append(heading, tickets);
    list.append(day);
  }
  container.append(list);
}
