import { comparePartIdentity, partIdentity, partIdentityName } from '../domain/part-identity.mjs';
const SVG_NS = 'http://www.w3.org/2000/svg';
const CHART_COLORS = Object.freeze(['rose', 'plum', 'peach', 'berry', 'lilac', 'coral', 'teal', 'blue', 'olive', 'indigo', 'cocoa', 'slate']);
const STATUS_LABELS = Object.freeze({
  attended: '已參加', unattended: '未參加', partial: '部分參加', unknown: '參加狀態未記錄',
});
const SOURCE_LABELS = Object.freeze({
  official_shop_mail: '官店抽選郵件',
  official_shop_details: '官店応募詳細',
  withlive_physical: 'WithLIVE 實體券',
  withlive_online: 'WithLIVE 線上券',
  legacy_v1: '舊版資料',
});

function element(name, className = '', text = '') {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text !== '') node.textContent = String(text);
  return node;
}

function svgElement(name, attrs = {}, text = '') {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== '') node.textContent = String(text);
  return node;
}

function filterControl(labelText, field, value, options, type = 'select') {
  const label = element('label', 'filter-field statistics-filter-field');
  label.append(element('span', '', labelText));
  let input;
  if (type === 'date') {
    input = element('input');
    input.type = 'date';
    input.value = value || '';
  } else {
    input = element('select');
    for (const option of options) {
      const item = element('option', '', option.label);
      item.value = option.value;
      input.append(item);
    }
    input.value = value || '';
  }
  input.dataset.statisticsFilter = field;
  label.append(input);
  return label;
}

function summaryCard(label, value, hint = '') {
  const card = element('article', 'statistics-card');
  card.append(element('span', 'statistics-card-label', label));
  card.append(element('strong', 'statistics-card-value', Number(value || 0).toLocaleString('zh-Hant-TW')));
  if (hint) card.append(element('small', 'statistics-card-hint', hint));
  return card;
}

function summarySection(title) {
  const section = element('section', 'statistics-section');
  section.append(element('h3', 'statistics-section-title', title));
  return section;
}

function chartForSeries(series, measure, chartWidth = 760) {
  const chart = document.createElementNS(SVG_NS, 'svg');
  const width = Math.max(320, Math.round(chartWidth));
  chart.setAttribute('viewBox', `0 0 ${width} 286`);
  chart.setAttribute('role', 'img');
  chart.setAttribute('aria-label', `${measure === 'cumulative' ? '累積' : '單日'}實際持券數，多成員比較折線圖`);
  chart.setAttribute('class', 'statistics-chart-svg');
  chart.append(svgElement('title', {}, `${measure === 'cumulative' ? '累積' : '單日'}實際持券數，依活動日期比較`));
  const left = 52;
  const right = width - 18;
  const top = 18;
  const bottom = 230;
  const dates = series[0]?.points.map(point => point.date) || [];
  const field = measure === 'cumulative' ? 'cumulativeQuantity' : 'dailyQuantity';
  const values = series.flatMap(row => row.points.map(point => point[field]));
  const highest = values.reduce((max, value) => Math.max(max, value), 1);
  const step = Math.max(1, Math.ceil(highest / 4));
  const maximum = step * 4;

  for (let tick = 0; tick <= 4; tick += 1) {
    const y = bottom - ((bottom - top) * tick) / 4;
    const value = Math.round((maximum * tick) / 4);
    chart.append(svgElement('line', { x1: left, y1: y, x2: right, y2: y, class: 'statistics-grid-line' }));
    chart.append(svgElement('text', { x: left - 8, y: y + 4, class: 'statistics-axis-label', 'text-anchor': 'end' }, value));
  }
  chart.append(svgElement('line', { x1: left, y1: top, x2: left, y2: bottom, class: 'statistics-axis-line' }));
  chart.append(svgElement('line', { x1: left, y1: bottom, x2: right, y2: bottom, class: 'statistics-axis-line' }));

  if (!series.length || !dates.length) {
    chart.append(svgElement('text', { x: (left + right) / 2, y: 128, class: 'statistics-empty-chart', 'text-anchor': 'middle' }, '選取成員後即可比較持券變化'));
    return chart;
  }

  const xFor = index => dates.length === 1 ? (left + right) / 2 : left + ((right - left) * index) / (dates.length - 1);
  series.forEach((member, memberIndex) => {
    const points = member.points.map((point, index) => {
      const value = point[field];
      const y = bottom - ((bottom - top) * value) / maximum;
      return { x: xFor(index), y, value, date: point.date };
    });
    const pathData = points.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ');
    chart.append(svgElement('path', { d: pathData, class: `statistics-chart-line statistics-line-${CHART_COLORS[memberIndex % CHART_COLORS.length]}` }));
    const markerStep = Math.max(1, Math.ceil(points.length / 48));
    for (const [pointIndex, point] of points.entries()) {
      if (pointIndex % markerStep && pointIndex !== points.length - 1) continue;
      const label = `${member.name} · ${point.date}：${point.value.toLocaleString('zh-Hant-TW')} 張`;
      const circle = svgElement('circle', {
        cx: point.x, cy: point.y, r: 3,
        'data-member-id': member.memberId,
        class: `statistics-chart-point statistics-point-${CHART_COLORS[memberIndex % CHART_COLORS.length]}`,
        tabindex: '0', role: 'button', 'aria-label': label,
      });
      circle.dataset.chartReadout = label;
      circle.append(svgElement('title', {}, label));
      chart.append(circle);
    }
  });

  const labelIndexes = [...new Set([0, Math.floor((dates.length - 1) / 2), dates.length - 1])];
  for (const index of labelIndexes) {
    const date = dates[index];
    chart.append(svgElement('text', {
      x: xFor(index), y: bottom + 25, class: 'statistics-axis-label',
      'text-anchor': index === 0 ? 'start' : index === dates.length - 1 ? 'end' : 'middle',
    }, date));
  }
  return chart;
}

/** Build only the selected member's modal; ranking, graphs and monthly cards stay mounted. */
export function createMemberDetailDialog(selected, ticketRows = [], initialWinsBySlot = new Map(), inline = false) {
    const dialog = element(inline ? 'div' : 'dialog', 'statistics-member-detail statistics-member-dialog' + (inline ? ' statistics-member-inline' : ''));
    dialog.dataset[inline ? 'statisticsMemberInline' : 'statisticsMemberDialog'] = String(selected.memberId);
    dialog.setAttribute('aria-label', selected.name + ' 的券紀錄');
    const heading = element('div', 'statistics-dialog-heading');
    const title = element('h3', '', selected.name + ' · 累積 ' + selected.ownedQuantity.toLocaleString('zh-Hant-TW') + ' 張');
    const close = element('button', 'statistics-dialog-close', '關閉 ✕');
    close.type = 'button';
    close.dataset.statisticsCloseDetail = 'true';
    heading.append(title, close);
    const help = element('p', 'statistics-dialog-help', '展開日期可修改單筆持券張數，或將指定舊券移至回收桶；不影響同成員其他券。刪除後可在「資料設定」復原。');
    const feedback = element('p', 'statistics-ticket-feedback', '');
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    const days = element('div', 'statistics-member-days');
    const dayViews = new Map();
    const byDate = new Map();
    for (const session of selected.sessions) {
      const date = session.eventDate || '日期待確認';
      if (!byDate.has(date)) byDate.set(date, { sessions: [], tickets: [] });
      byDate.get(date).sessions.push(session);
    }
    // Display the original, independently editable source lots. Never turn
    // an aggregated Shop/WithLIVE view row into a destructive edit target.
    for (const ticket of ticketRows) {
      if (String(ticket.memberId) !== String(selected.memberId) || ticket.deletedAt
        || ticket.paymentStatus === 'cancelled') continue;
      const date = ticket.eventDate || ticket.event?.date || '日期待確認';
      if (!byDate.has(date)) byDate.set(date, { sessions: [], tickets: [] });
      byDate.get(date).tickets.push(ticket);
    }
    // Summaries are lightweight; ticket forms are mounted only when a specific part opens.
    // Native <details> preserves open state, scroll and unsaved values across toggles.
    let winsBySlot = initialWinsBySlot;
    const slotKey = (date, part) => date + '|' + part;
    const totalFor = rows => rows.reduce((sum, row) =>
      sum + (Number.isSafeInteger(row.ownedQuantity) ? row.ownedQuantity : 0), 0);
    const showWins = (header, quantity) => {
      const existing = header.querySelector('.statistics-member-win');
      if (quantity > 0) {
        if (existing) existing.textContent = '中選 ' + quantity + ' 張';
        else header.querySelector('.statistics-member-total')?.after(element('span', 'statistics-member-win', '中選 ' + quantity + ' 張'));
      } else existing?.remove();
    };
    // Bound the first open to 24 dates, regardless of a member's total history.
    // Existing per-date and per-part lazy rendering remains unchanged.
    const orderedDates = [...byDate].sort(([a], [b]) => b.localeCompare(a));
    const DATE_BATCH_SIZE = 24;
    const winsForDates = () => {
      const totals = new Map();
      for (const [key, quantity] of winsBySlot) {
        const date = key.slice(0, key.indexOf('|'));
        totals.set(date, (totals.get(date) || 0) + quantity);
      }
      return totals;
    };
    let dateWins = winsForDates();
    const moreDates = element('button', 'sub-button statistics-member-more', '');
    moreDates.type = 'button';
    let nextDayIndex = 0;
    const renderNextDays = () => {
      const end = Math.min(nextDayIndex + DATE_BATCH_SIZE, orderedDates.length);
      const fragment = document.createDocumentFragment();
      for (; nextDayIndex < end; nextDayIndex++) {
        const [date, group] = orderedDates[nextDayIndex];
        const day = element('details', 'statistics-member-day');
        const dateHeader = element('summary', 'statistics-member-day-summary');
        const count = totalFor(group.sessions.length ? group.sessions : group.tickets);
        const countNode = element('span', 'statistics-member-total', count + ' 張');
        dateHeader.append(element('strong', '', date), countNode, element('span', 'statistics-month-chevron'));
        day.append(dateHeader);
        const dayWins = dateWins.get(date) || 0;
        showWins(dateHeader, dayWins);
        const partViews = new Map();
        const partTotals = () => {
          const entries = new Map();
          const ensure = part => {
            if (!entries.has(part)) entries.set(part, { sessions: [], tickets: [] });
            return entries.get(part);
          };
          for (const session of group.sessions) {
            const part = partIdentity(session);
            ensure(part).sessions.push(session);
          }
          for (const ticket of group.tickets) {
            const part = partIdentity(ticket);
            ensure(part).tickets.push(ticket);
          }
          return entries;
        };
        const buildPartList = () => {
          const partList = element('div', 'statistics-member-part-list');
          for (const [part, values] of [...partTotals()].sort(([a], [b]) => comparePartIdentity(a, b))) {
            const partDetails = element('details', 'statistics-member-part');
            const partView = { partDetails, values };
            partDetails.dataset.statisticsPart = String(part);
            const partHeader = element('summary', 'statistics-member-part-summary');
            const name = partIdentityName(part);
            const sum = totalFor(values.sessions.length ? values.sessions : values.tickets);
            const totalNode = element('strong', 'statistics-member-total', sum + ' 張');
            const lotsNode = element('span', 'statistics-part-lots', lotCountText(values.tickets.length));
            lotsNode.hidden = values.tickets.length < 2;
            partHeader.title = lotsNode.hidden ? '' : lotsNode.textContent;
            partHeader.append(element('span', '', name), totalNode, element('span', 'statistics-month-chevron'));
            showWins(partHeader, winsBySlot.get(slotKey(date, part)) || 0);
            partDetails.append(partHeader);
            Object.assign(partView, { header: partHeader, totalNode, lotsNode });
            const renderPart = () => {
              if (partDetails.querySelector('.statistics-member-part-content')) return;
              const content = element('div', 'statistics-member-part-content');
              content.append(lotsNode);
              // One visual slot summarizes several admission batches, but every source lot
              // remains separately editable. Never combine persisted ticket IDs.
              for (const ticket of [...values.tickets].sort((a, b) =>
                String(a.benefit || '').localeCompare(String(b.benefit || ''), 'ja'))) {
                const record = element('form', 'statistics-ticket-record');
                record.dataset.statisticsTicketForm = String(ticket.id);
                const recordTitle = element('div', 'statistics-ticket-title');
                const titleNode = element('strong', '', ticket.benefit || ticket.event?.name || '券紀錄');
                titleNode.title = titleNode.textContent;
                recordTitle.append(titleNode);
                const qtyLabel = element('label', 'statistics-ticket-quantity-label');
                qtyLabel.append(element('span', '', '持券張數'));
                const qty = element('input', 'statistics-ticket-quantity');
                qty.type = 'number'; qty.min = '0'; qty.max = '100000'; qty.step = '1';
                qty.required = true;
                qty.value = Number.isSafeInteger(ticket.ownedQuantity) ? String(ticket.ownedQuantity) : '';
                qty.placeholder = '未記錄';
                qty.dataset.statisticsTicketQuantity = String(ticket.id);
                qty.setAttribute('aria-label', (ticket.benefit || '這筆券') + ' 持券張數');
                qtyLabel.append(qty);
                const actions = element('div', 'statistics-ticket-actions');
                const save = element('button', 'sub-button statistics-ticket-save', '儲存');
                save.type = 'submit';
                const remove = element('button', 'danger-button statistics-ticket-delete', '移至回收桶');
                remove.type = 'button'; remove.dataset.statisticsDeleteId = String(ticket.id);
                actions.append(save, remove);
                record.append(recordTitle, qtyLabel, actions);
                const line = element('div', 'statistics-member-part-edit');
                line.append(record);
                content.append(line);
              }
              if (!values.tickets.length) content.append(element('p', 'statistics-ticket-empty',
                '這個部別沒有可獨立修改的原始券紀錄。'));
              partDetails.append(content);
            };
            partDetails.addEventListener('toggle', () => { if (partDetails.open) renderPart(); });
            partViews.set(part, partView);
            partList.append(partDetails);
          }
          return partList;
        };
        dayViews.set(date, { group, countNode, day, dateHeader, partViews, buildPartList });
        day.addEventListener('toggle', () => {
          if (day.open && !day.querySelector(':scope > .statistics-member-part-list')) day.append(buildPartList());
        });
        fragment.append(day);
      }
      days.append(fragment);
      const remaining = orderedDates.length - nextDayIndex;
      moreDates.hidden = remaining === 0;
      moreDates.textContent = '顯示更多日期（剩餘 ' + remaining + ' 天）';
    };
    moreDates.addEventListener('click', renderNextDays);
    renderNextDays();
    if (inline) dialog.append(feedback, days, moreDates);
    else dialog.append(heading, help, feedback, days, moreDates);
    // Keep lazily rebuilt day rows in sync with successful writes, including
    // collapsing and reopening a date without creating an outdated ticket form.
    dialog.patchTicketRow = (ticketId, patch) => {
      // Update loaded and not-yet-mounted dates so later batches show fresh data.
      for (const group of byDate.values()) {
        if (patch.deletedAt) {
          group.tickets = group.tickets.filter(ticket => String(ticket.id) !== String(ticketId));
        } else {
          group.tickets = group.tickets.map(ticket =>
            String(ticket.id) === String(ticketId) ? { ...ticket, ...patch } : ticket);
        }
      }
    };
    /** Re-read the member's recalculated totals after a single-ticket edit or delete, without rebuilding the dialog. */
    dialog.refreshMemberTotals = (foundMember, refreshedWins = winsBySlot) => {
      winsBySlot = refreshedWins;
      dateWins = winsForDates();
      // A member whose last ticket was deleted or set to 0 drops out of the ranking; show an explicit zero state.
      const member = foundMember || { name: selected.name, ownedQuantity: 0, sessions: [] };
      title.textContent = member.name + ' · 累積 ' + member.ownedQuantity.toLocaleString('zh-Hant-TW') + ' 張';
      const fresh = new Map();
      for (const session of member.sessions) {
        const key = session.eventDate || '日期待確認';
        if (!fresh.has(key)) fresh.set(key, []);
        fresh.get(key).push(session);
      }
      for (const [date, group] of byDate) group.sessions = fresh.get(date) || [];
      for (const [date, view] of dayViews) {
        // Same rule as the first render: ticket totals stand in when a date or part has no sessions.
        view.countNode.textContent = totalFor(view.group.sessions.length ? view.group.sessions : view.group.tickets) + ' 張';
        showWins(view.dateHeader, dateWins.get(date) || 0);
        for (const [part, partView] of view.partViews) {
          const partSessions = view.group.sessions.filter(row => partIdentity(row) === part);
          const partTickets = view.group.tickets.filter(row => partIdentity(row) === part);
          partView.totalNode.textContent = totalFor(partSessions.length ? partSessions : partTickets) + ' 張';
          showWins(partView.header, winsBySlot.get(slotKey(date, part)) || 0);
          const lots = view.group.tickets.filter(ticket =>
            partIdentity(ticket) === part).length;
          partView.lotsNode.textContent = lotCountText(lots);
          partView.lotsNode.hidden = lots < 2;
          partView.header.title = lots < 2 ? '' : partView.lotsNode.textContent;
        }
      }
    };
    return dialog;
}

const lotCountText = count => '共 ' + count + ' 筆';

/** Native inline detail for the winning member accordion. Dates and parts
 * remain lazy-mounted, with no modal, no scroll-to-top and no duplicate data. */
export function createMemberDetailInline(selected, ticketRows = [], winsBySlot = new Map()) {
  return createMemberDetailDialog(selected, ticketRows, winsBySlot, true);
}

function renderOverviewRanking(members, compareMemberIds = [], detailMemberId = '', ticketRows = [], specialSummary = null) {
  const section = element('section', 'statistics-section statistics-overview-ranking');
  const header = element('div', 'statistics-section-heading');
  header.append(element('h3', 'statistics-section-title', '成員累積券數排行'));
  section.append(header);
  if (!members.length) {
    section.append(element('p', 'statistics-empty', '目前篩選條件下沒有已確認持券資料。'));
    return section;
  }
  const list = element('ol', 'statistics-ranking-list');
  list.setAttribute('aria-label', '依實際持券數由高至低排列的成員');
  members.forEach((row, index) => {
    const item = element('li', 'statistics-rank-row');
    item.setAttribute('aria-label', `${row.name}，${row.ownedQuantity} 張`);
    item.tabIndex = 0;
    item.dataset.statisticsCardMember = row.memberId;
    item.setAttribute('aria-description', '點選檢視或修改此成員的單筆券紀錄');
    const memberButton = element('button', 'statistics-member-button', row.name);
    memberButton.type = 'button';
    memberButton.dataset.statisticsDetailMember = row.memberId;
    memberButton.setAttribute('aria-expanded', String(String(detailMemberId) === String(row.memberId)));
    const heading = element('div', 'statistics-rank-heading');
    heading.append(memberButton);
    const wins = specialSummary?.byMember?.get(String(row.memberId)) || 0;
    if (wins > 0) heading.append(element('span', 'statistics-rank-win', '中選 ' + wins.toLocaleString('zh-Hant-TW') + ' 張'));
    const count = element('strong', 'statistics-rank-count', '共 ' + row.ownedQuantity.toLocaleString('zh-Hant-TW') + ' 張');
    const pending = specialSummary?.pendingByMember?.get(String(row.memberId));
    const footer = element('div', 'statistics-rank-footer');
    const compareLabel = element('label', 'statistics-compare-choice');
    const compare = element('input');
    compare.type = 'checkbox';
    compare.disabled = !row.sessions.some(session => session.eventDate);
    if (compare.disabled) compare.title = '補上完整活動日期後即可比較';
    compare.value = row.memberId;
    compare.checked = compareMemberIds.includes(String(row.memberId));
    compare.dataset.statisticsCompareMember = row.memberId;
    compare.setAttribute('aria-label', `比較${row.name}的折線`);
    compareLabel.append(compare, element('span', '', '加入比較'));
    footer.append(compareLabel);
    if (pending !== undefined) footer.append(element('span', 'statistics-rank-unused', '未抽選 ' + pending.toLocaleString('zh-Hant-TW') + ' 張'));
    item.append(heading, count, footer);
    list.append(item);
  });
  section.append(list);

  if (detailMemberId) {
    const selected = members.find(row => String(row.memberId) === String(detailMemberId));
    if (selected) section.append(createMemberDetailDialog(selected, ticketRows));
  }
  return section;
}



function renderLegend(series) {
  const legend = element('div', 'statistics-chart-legend');
  series.forEach((row, index) => {
    const item = element('span', `statistics-legend-item statistics-legend-${CHART_COLORS[index % CHART_COLORS.length]}`);
    item.append(element('span', 'statistics-legend-swatch'), element('span', '', row.name));
    legend.append(item);
  });
  return legend;
}

/** The timeline is a viewport over existing points, never a fresh cumulative sum. */
function renderChart(result, filters, compareMemberIds, onReadout, width) {
  const section = element('section', 'statistics-section statistics-chart-section');
  const heading = element('div', 'statistics-section-heading');
  heading.append(element('h3', 'statistics-section-title', '多成員持券比較'));
  heading.append(filterControl('圖表模式', 'measure', filters.measure || 'cumulative', [
    { value: 'cumulative', label: '累積券數' }, { value: 'daily', label: '單日券數' },
  ]));
  section.append(heading);
  const series = (result.memberSeries || [])
    .filter(row => compareMemberIds.includes(String(row.memberId)));
  const allDates = (result.memberSeries || [])[0]?.points.map(point => point.date)
    || (result.daily || []).map(row => row.date);
  const earliest = allDates[0] || '';
  const latest = allDates[allDates.length - 1] || '';
  // The picker only offers real event dates, so a stale value is clamped here too: the label and the plotted range must agree.
  const from = allDates.includes(filters.chartFrom) ? filters.chartFrom : earliest;
  const to = allDates.includes(filters.chartTo) ? filters.chartTo : latest;
  const controls = element('div', 'statistics-chart-navigator');
  for (const [label, field, value] of [
    ['起始日期', 'chartFrom', from], ['結束日期', 'chartTo', to],
  ]) {
    const wrap = element('div', 'statistics-chart-date-field');
    const picker = element('details', 'statistics-chart-date-picker');
    picker.dataset.statisticsChartPicker = field;
    const selected = allDates.includes(value) ? value : (field === 'chartFrom' ? earliest : latest);
    const summary = element('summary', 'statistics-chart-date-summary', selected || '無活動日期');
    summary.dataset.statisticsChartDate = field;
    summary.dataset.statisticsChartValue = selected;
    summary.setAttribute('aria-label', label + '：' + (selected || '無活動日期'));
    if (!allDates.length) {
      picker.classList.add('is-disabled');
      summary.setAttribute('aria-disabled', 'true');
    }
    const options = element('div', 'statistics-chart-date-options');
    options.setAttribute('aria-label', label + '可選活動日期');
    for (const date of allDates) {
      const option = element('button', 'statistics-chart-date-option' + (date === selected ? ' is-selected' : ''), date);
      option.type = 'button';
      option.dataset.statisticsChartDateOption = field;
      option.dataset.statisticsChartDateValue = date;
      option.setAttribute('aria-pressed', String(date === selected));
      options.append(option);
    }
    picker.append(summary, options);
    wrap.append(element('span', '', label), picker);
    controls.append(wrap);
  }
  const zoom = element('div', 'statistics-chart-zoom');
  for (const [action, label, title] of [
    ['left', '←', '向前移動日期範圍'],
    ['zoom-in', '＋', '放大日期範圍'],
    ['zoom-out', '－', '縮小日期範圍'],
    ['right', '→', '向後移動日期範圍'],
    ['reset', '全部期間', '顯示所有活動日期'],
  ]) {
    const button = element('button', 'sub-button statistics-chart-zoom-button', label);
    button.type = 'button';
    button.title = title;
    button.setAttribute('aria-label', title);
    button.dataset.statisticsChartAction = action;
    button.disabled = allDates.length < 2;
    zoom.append(button);
  }
  controls.append(zoom);
  section.append(controls);
  // Filter by date without subtracting past holdings. Cumulative values retain their
  // pre-window history, including when the selected starting date has no event.
  const visible = series.map(row => ({
    ...row,
    points: row.points.filter(point => point.date >= from && point.date <= to),
  }));
  const measure = filters.measure === 'daily' ? 'daily' : 'cumulative';
  section.append(chartForSeries(visible, measure, width));
  section.append(renderLegend(series));
  const readout = element('p', 'statistics-chart-readout', !series.length
    ? '在上方成員卡片勾選「加入比較」，即可檢視券數變化。'
    : !visible[0]?.points.length
      ? '這個日期區間沒有活動紀錄，請調整起訖日期。'
      : '移動滑鼠或點擊折線查看日期與券數，可使用日期、＋／－與左右按鈕縮放移動');
  readout.dataset.statisticsReadout = 'true';
  readout.setAttribute('aria-live', 'polite');
  section.append(readout);
  const hoverField = measure === 'daily' ? 'dailyQuantity' : 'cumulativeQuantity';
  const highest = visible.reduce((max, row) =>
    row.points.reduce((value, point) => Math.max(value, point[hoverField]), max), 1);
  const hoverMaximum = Math.max(4, Math.ceil(highest / 4) * 4);
  section.addEventListener('pointermove', event => {
    const chart = section.querySelector('svg');
    if (!chart || !visible.length || !visible[0].points.length || !chart.contains(event.target)) return;
    const rect = chart.getBoundingClientRect();
    const chartWidth = chart.viewBox.baseVal.width;
    const x = (event.clientX - rect.left) / rect.width * chartWidth;
    const y = (event.clientY - rect.top) / rect.height * 286;
    const index = Math.max(0, Math.min(visible[0].points.length - 1,
      Math.round((x - 52) / (chartWidth - 70) * (visible[0].points.length - 1))));
    const closest = visible.reduce((best, row) => {
      const distance = Math.abs(y - (230 - 212 * row.points[index][hoverField] / hoverMaximum));
      return !best || distance < best.distance ? { row, distance } : best;
    }, null).row;
    const point = closest.points[index];
    readout.textContent = `${closest.name} · ${point.date}：${point[hoverField].toLocaleString('zh-Hant-TW')} 張`;
  });
  for (const kind of ['pointerover', 'focusin', 'pointerdown']) {
    section.addEventListener(kind, event => {
      const point = event.target.closest('[data-chart-readout]');
      if (point) readout.textContent = point.dataset.chartReadout;
    });
  }
  return section;
}

function renderMonthCards(monthly, rows = []) {
  const section = summarySection('每月活動統計');
  if (!monthly.length) {
    section.append(element('p', 'statistics-empty', '目前沒有符合條件的月份資料。'));
    return section;
  }
  const months = element('div', 'statistics-month-cards');
  for (const month of [...monthly].reverse()) {
    const card = element('details', 'statistics-month-card');
    const head = element('summary', 'statistics-month-summary');
    head.append(
      element('strong', '', month.month.replace('-', ' 年 ') + ' 月'),
      element('span', '', `持券 ${month.ownedQuantity}張 · 已參加 ${month.attendedQuantity}張`),
      element('span', 'statistics-month-chevron'),
    );
    const contents = element('div', 'statistics-month-days');
    const dates = new Map();
    for (const row of rows) {
      const date = row.eventDate || row.event?.date || '';
      if (!date.startsWith(month.month + '-')) continue;
      if (!dates.has(date)) dates.set(date, []);
      dates.get(date).push(row);
    }
    for (const [date, dayRows] of [...dates].sort(([a], [b]) => b.localeCompare(a))) {
      const day = element('details', 'statistics-month-day');
      const dayHead = element('summary', 'statistics-month-day-summary');
      const count = dayRows.reduce((sum, row) => sum + (Number.isSafeInteger(row.ownedQuantity) ? row.ownedQuantity : 0), 0);
      dayHead.append(element('strong', '', date), element('span', '', `${count}張`), element('span', 'statistics-month-chevron'));
      day.append(dayHead);
      const parts = new Map();
      for (const row of dayRows) {
        const key = partIdentity(row);
        if (!parts.has(key)) parts.set(key, []);
        parts.get(key).push(row);
      }
      const partList = element('div', 'statistics-month-part-list');
      for (const [part, members] of [...parts].sort(([a], [b]) => comparePartIdentity(a, b))) {
        const partCard = element('div', 'statistics-month-part');
        partCard.append(element('strong', 'statistics-month-part-heading', partIdentityName(part)));
        const names = element('div', 'statistics-month-part-members');
        const byMember = new Map();
        for (const member of members) {
          const key = String(member.memberId || member.memberName || member.id);
          if (!byMember.has(key)) byMember.set(key, {
            name: member.memberName || member.member?.name || '成員未記錄', count: 0, unknown: false,
          });
          const value = byMember.get(key);
          if (!Number.isSafeInteger(member.ownedQuantity)) value.unknown = true;
          else value.count += member.ownedQuantity;
        }
        for (const value of byMember.values()) {
          const name = element('div', 'statistics-month-person');
          name.append(element('span', '', value.name),
            element('strong', '', value.unknown ? '券數待確認' : `${value.count}張`));
          names.append(name);
        }
        partCard.append(names);
        partList.append(partCard);
      }
      day.append(partList);
      contents.append(day);
    }
    card.append(head, contents);
    months.append(card);
  }
  section.append(months);
  return section;
}

export function renderStatistics(container, result, filters = {}, options = {}) {
  container.replaceChildren();
  const detailMemberId = options.detailMemberId || '';
  const compareMemberIds = (options.compareMemberIds || []).map(String);
  const header = element('div', 'panel-heading');
  const title = element('div');
  title.append(element('h2', '', '統計中心'));
  header.append(title);
  container.append(header);

  const available = result.options || { years: [], months: [], members: [], sources: [] };
  const filtersPanel = element('div', 'statistics-filters');
  filtersPanel.setAttribute('aria-label', '統計篩選');
  const primary = element('div', 'statistics-primary-filters');
  const memberOptions = [{ value: '', label: '全部成員' }, ...available.members.map(row => ({ value: row.memberId, label: row.name }))];
  primary.append(
    filterControl('成員', 'memberId', filters.memberId, memberOptions),
    filterControl('起始日期', 'from', filters.from, [], 'date'),
    filterControl('結束日期', 'to', filters.to, [], 'date'),
  );
  const advanced = element('details', 'statistics-advanced-filters');
  advanced.open = Boolean(filters.advancedOpen);
  advanced.append(element('summary', '', '進階篩選'));
  const advancedFields = element('div', 'statistics-advanced-fields');
  const yearOptions = [{ value: '', label: '全部年度' }, ...available.years.map(value => ({ value, label: `${value} 年` }))];
  const monthOptions = [{ value: '', label: '全部月份' }, ...available.months.map(value => ({ value, label: value.replace('-', ' 年 ') + ' 月' }))];
  const sourceOptions = [{ value: '', label: '全部來源' }, ...available.sources.map(value => ({ value, label: SOURCE_LABELS[value] || value }))];
  advancedFields.append(
    filterControl('年度', 'year', filters.year, yearOptions),
    filterControl('月份', 'month', filters.month, monthOptions),
    filterControl('形式', 'format', filters.format, [
      { value: '', label: '全部形式' }, { value: 'physical', label: '實體' }, { value: 'online', label: '線上' },
    ]),
    filterControl('資料來源', 'source', filters.source, sourceOptions),
    filterControl('參加狀態', 'status', filters.status, [
      { value: '', label: '全部狀態' }, ...Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label })),
    ]),
  );
  advanced.append(advancedFields);
  filtersPanel.append(primary, advanced);
  container.append(filtersPanel);

  const summary = result.summary;
  const summaryGrid = element('div', 'statistics-summary-grid');
  summaryGrid.append(
    summaryCard('持有張數', summary.ownedQuantity),
    summaryCard('未抽選張數', options.specialSummary?.pendingTotal || 0),
    summaryCard('中選張數', options.specialSummary?.total || 0),
    summaryCard('成員數', result.rankedMembers?.length || 0),
  );
  container.append(summaryGrid);
  container.append(renderOverviewRanking(result.rankedMembers || [], compareMemberIds, detailMemberId, options.ticketRows || [], options.specialSummary));
  container.append(renderChart(result, filters, compareMemberIds, null,
    container.clientWidth ? container.clientWidth - 36 : (options.chartWidth || 760)));
  if (options.winningSection) container.append(options.winningSection);
}

/** Refresh the statistics overview after an individual ticket write, without replacing
 * the ranking list, chart or open member/date/part disclosures. */
export function updateStatisticsOverview(container, result, specialSummary, compareMemberIds = []) {
  const grid = container.querySelector('.statistics-summary-grid');
  const counts = [
    result.summary.ownedQuantity,
    specialSummary?.pendingTotal || 0,
    specialSummary?.total || 0,
    result.rankedMembers?.length || 0,
  ];
  grid?.querySelectorAll('.statistics-card-value').forEach((value, index) => {
    value.textContent = Number(counts[index] || 0).toLocaleString('zh-Hant-TW');
  });
  const list = container.querySelector('.statistics-ranking-list');
  if (!list) return;
  const oldRows = new Map([...list.querySelectorAll('.statistics-rank-row')]
    .map(item => [String(item.dataset.statisticsCardMember), item]));
  for (const member of result.rankedMembers || []) {
    const key = String(member.memberId);
    let item = oldRows.get(key);
    if (!item) {
      item = renderOverviewRanking([member], compareMemberIds, '', [], specialSummary)
        .querySelector('.statistics-rank-row');
    }
    const owned = Number(member.ownedQuantity || 0).toLocaleString('zh-Hant-TW');
    item.setAttribute('aria-label', member.name + '，' + owned + ' 張');
    const memberButton = item.querySelector('.statistics-member-button');
    if (memberButton) memberButton.textContent = member.name;
    const quantity = item.querySelector('.statistics-rank-count');
    if (quantity) quantity.textContent = '共 ' + owned + ' 張';
    const heading = item.querySelector('.statistics-rank-heading');
    const wins = specialSummary?.byMember?.get(key) || 0;
    let win = heading?.querySelector('.statistics-rank-win');
    if (wins > 0) {
      if (!win) {
        win = element('span', 'statistics-rank-win');
        heading?.append(win);
      }
      win.textContent = '中選 ' + wins.toLocaleString('zh-Hant-TW') + ' 張';
    } else win?.remove();
    // Same rule as the first render: only members that have pending-draw data get the label.
    const pending = specialSummary?.pendingByMember?.get(key);
    let unusedNode = item.querySelector('.statistics-rank-unused');
    if (pending === undefined) unusedNode?.remove();
    else {
      if (!unusedNode) {
        unusedNode = element('span', 'statistics-rank-unused');
        item.querySelector('.statistics-rank-footer')?.append(unusedNode);
      }
      unusedNode.textContent = '未抽選 ' + pending.toLocaleString('zh-Hant-TW') + ' 張';
    }
    const compare = item.querySelector('[data-statistics-compare-member]');
    if (compare) {
      compare.disabled = !member.sessions?.some(session => session.eventDate);
      compare.checked = compareMemberIds.includes(key);
    }
    // Moving an existing item preserves the checkbox and all event delegation.
    list.append(item);
    oldRows.delete(key);
  }
  for (const removed of oldRows.values()) removed.remove();
}

export function updateStatisticsChart(container, result, filters, compareMemberIds) {
  const current = container.querySelector('.statistics-chart-section');
  if (!current) return;
  current.replaceWith(renderChart(result, filters, compareMemberIds, null,
    container.clientWidth ? container.clientWidth - 36 : 760));
}
