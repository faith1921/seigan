import { createTicketCard } from './schedule.mjs';

function element(name, className, text) {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function emptyState(message) {
  const empty = element('div', 'empty-state');
  empty.append(element('span', 'empty-flower', '✿'), element('p', '', message));
  return empty;
}

function recycleCard(row) {
  const card = element('article', 'recycle-card');
  const ticket = row.ticket;
  const member = ticket.member?.name || '成員待確認';
  const confirmedEventDate = ticket.event?.dateConfidence === 'confirmed' ? ticket.event.date : null;
  const date = confirmedEventDate || ticket.eventDate || ticket.event?.date || '日期待確認';
  const part = Number.isSafeInteger(ticket.part) && ticket.part > 0 ? `第 ${ticket.part} 部` : ticket.partLabel === '振替部' ? '振替部' : '部別待確認';
  card.append(
    element('h3', '', `${member} · ${date} · ${part}`),
    element('p', 'small', '已移至回收桶，可復原到歷史履歷。'),
  );
  const restore = element('button', 'sub-button', '復原這筆券');
  restore.type = 'button';
  restore.dataset.action = 'restore';
  restore.dataset.deletionId = String(row.id || '');
  card.append(restore);
  return card;
}

function applicationCard(row) {
  const card = element('article', 'ticket-card application-history-card history-ticket-card');
  card.dataset.applicationId = String(row.id || '');
  const member = row.member?.name || '成員待確認';
  const part = Number.isSafeInteger(row.part) && row.part > 0 ? `第 ${row.part} 部` : row.partLabel === '振替部' ? '振替部' : '';
  const header = element('div', 'ticket-card-header');
  header.append(element('h3', 'ticket-card-title', [member, part].filter(Boolean).join(' · ')));
  header.append(element('strong', 'ticket-card-count', Number.isSafeInteger(row.wonQuantity) ? `${row.wonQuantity}張` : '券數待確認'));
  card.append(header);
  return card;
}

function eventDate(row) {
  return row.eventDate || row.event?.date || row.event?.dateText || '日期待確認';
}

function historyDateGroup(date, rows) {
  const group = element('details', 'history-date-group');
  group.open = true;
  const summary = element('summary', 'history-date-summary');
  const knownTickets = rows.filter(row => row.recordType !== 'application' && Number.isSafeInteger(row.ownedQuantity));
  const quantity = knownTickets.reduce((sum, row) => sum + row.ownedQuantity, 0);
  const knownText = knownTickets.length ? `${quantity.toLocaleString('zh-Hant-TW')}張` : '券數待確認';
  summary.append(
    element('strong', '', date),
    element('span', '', `${rows.length}筆 · ${knownText}`),
    element('span', 'history-date-chevron', '⌄'),
  );
  const list = element('div', 'ticket-list history-date-list');
  for (const row of rows) list.append(row.recordType === 'application' ? applicationCard(row) : createTicketCard(row, { history: true }));
  group.append(summary, list);
  return group;
}

export function renderHistory(container, rows = [], recycleBin = []) {
  container.replaceChildren();
  // Unsuccessful applications are kept in IndexedDB, but do not belong in the participation overview.
  rows = rows.filter(row => row.recordType !== 'application' || (row.wonQuantity ?? 0) > 0);
  if (rows.length === 0) container.append(emptyState('沒有符合條件的持券紀錄。'));
  else {
    const groups = new Map();
    for (const row of rows) {
      const date = eventDate(row);
      if (!groups.has(date)) groups.set(date, []);
      groups.get(date).push(row);
    }
    const list = element('div', 'history-date-list-root');
    for (const [date, dateRows] of groups) list.append(historyDateGroup(date, dateRows));
    container.append(list);
  }

  const recycleSection = element('section', 'recycle-section');
  recycleSection.setAttribute('aria-labelledby', 'recycle-heading');
  const heading = element('div', 'recycle-heading');
  heading.append(
    element('h2', '', '回收桶'),
    element('span', 'small', `${recycleBin.length} 筆可復原`),
  );
  heading.firstElementChild.id = 'recycle-heading';
  recycleSection.append(heading);
  if (recycleBin.length === 0) recycleSection.append(emptyState('目前沒有待復原的券紀錄。'));
  else {
    const list = element('div', 'recycle-list');
    for (const row of recycleBin) list.append(recycleCard(row));
    recycleSection.append(list);
  }
  container.append(recycleSection);
}
