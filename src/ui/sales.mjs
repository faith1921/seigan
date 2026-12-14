import { SALES_EVENTS } from '../sales/config.mjs';
import { getSalesSnapshot, mapSalesRows, readCachedSalesSnapshot } from '../sales/adapter.mjs';
import { buildSalesGroups, buildSalesMemberGroups, getSalesFilterOptions, classifySalesPart, summarizeSelectedMemberParts, buildSalesBrowseSummaries } from './sales-model.mjs';

const STATUS_LABELS = Object.freeze({ available: '可申請', remaining_few: '剩餘少量', sold_out: '完售', unknown: '未知' });
const STATUS_ORDER = Object.freeze(['available', 'remaining_few', 'sold_out', 'unknown']);
const MEMBER_BATCH_SIZE = 24;
const PART_BATCH_SIZE = 50;
const PRODUCT_ITEM_BATCH_SIZE = 12;
const MEMBER_PREF_PREFIX = 'ticketly:sales:selected-members:';
const SORT_OPTIONS = Object.freeze([
  ['date-asc', '日期升冪'], ['date-desc', '日期降冪'], ['member', '成員名稱'],
  ['available', '可申請優先'], ['remaining_few', '少量優先'], ['sold_out', '完售優先'], ['section', '部別順序'],
]);

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function button(label, className = 'sub-button', action = '') {
  const node = element('button', className, label);
  node.type = 'button';
  if (action) node.dataset.salesAction = action;
  return node;
}

function makeLabel(labelText, control) {
  const label = element('label', 'filter-field');
  label.append(element('span', '', labelText), control);
  return label;
}

function makeSelect(label, options) {
  const select = document.createElement('select');
  select.setAttribute('aria-label', label);
  for (const [value, labelText] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = labelText;
    select.append(option);
  }
  return select;
}

function dateLabel(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date || '日期待確認';
  const [year, month, day] = date.split('-');
  const parsed = new Date(`${date}T00:00:00`);
  const weekday = Number.isNaN(parsed.getTime()) ? '' : `（${'日一二三四五六'[parsed.getDay()]}）`;
  return `${year}/${month}/${day}${weekday}`;
}

function makeStatusBadge(status) {
  const safeStatus = STATUS_LABELS[status] ? status : 'unknown';
  return element('span', `sales-badge sales-badge-${safeStatus}`, STATUS_LABELS[safeStatus]);
}

function appendMetric(parent, label, count, status = '') {
  const metric = element('span', `sales-metric${status ? ` sales-metric-${status}` : ''}`);
  metric.append(element('span', 'sales-metric-label', label), element('strong', '', count));
  parent.append(metric);
}

function makeDistribution(counts, total, label) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('sales-distribution');
  svg.setAttribute('viewBox', '0 0 100 5');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${label}；${STATUS_ORDER.map(status => `${STATUS_LABELS[status]} ${counts[status] || 0} 項`).join('、')}`);
  let x = 0;
  for (const status of STATUS_ORDER) {
    const count = counts[status] || 0;
    if (!count || total <= 0) continue;
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', String(x));
    rect.setAttribute('y', '0');
    rect.setAttribute('width', String((count / total) * 100));
    rect.setAttribute('height', '5');
    rect.setAttribute('rx', '2.5');
    rect.classList.add(`sales-distribution-${status}`);
    svg.append(rect);
    x += (count / total) * 100;
  }
  return svg;
}

function dateKey(group) { return JSON.stringify([group.date, group.venue, group.placeId]); }
function memberKey(group, member) { return JSON.stringify([group.date, group.venue, group.placeId, member.id]); }
function statusOf(row) { return STATUS_LABELS[row.status] ? row.status : 'unknown'; }

const dataSignature = data => JSON.stringify(data);
function sameData(left, right) { return left === right || dataSignature(left) === dataSignature(right); }

function loadMemberPreference(slug) {
  try {
    const value = localStorage.getItem(`${MEMBER_PREF_PREFIX}${slug}`);
    if (value === null) return null;
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : null;
  } catch { return null; }
}

function saveMemberPreference(slug, selected, allIds) {
  try {
    if (selected === null || allIds.every(id => selected.has(id))) {
      localStorage.removeItem(`${MEMBER_PREF_PREFIX}${slug}`);
      return;
    }
    localStorage.setItem(`${MEMBER_PREF_PREFIX}${slug}`, JSON.stringify([...selected]));
  } catch { /* Private browsing may disable localStorage; current selection still works. */ }
}

/**
 * Preview the next AKB48 69th round after the first second-sale application window
 * has closed. This is a display hint, never an invented official open round or date.
 * Once the public snapshot contains the actual new round, that record wins.
 */
export function formatSalesRound(current, slug, nowMs = Date.now()) {
  if (!current || typeof current.no !== 'string') return '';
  const deadline = current.entry_end_date;
  const deadlineMs = typeof deadline === 'string'
    && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(deadline)
    ? Date.parse(deadline.replace(' ', 'T') + '+09:00') : NaN;
  if (slug === 'akb48-69th' && current.no === '第2販売 第1次'
      && Number.isFinite(deadlineMs) && nowMs >= deadlineMs) {
    return '下一輪：第2販売 第2次 · 尚未開放';
  }
  return `目前販售：${current.no}${deadline ? ` · 應募截止 ${deadline}` : ''}`;
}

/** Official availability changes during a sale; an open tab re-checks at most this often (matches the adapter's browser gate). */
export const SALES_REVALIDATE_MS = 30 * 60 * 1000;

export function createSalesView(root, {
  loadSnapshot = getSalesSnapshot,
  // A custom loader (tests, other sources) has no cache of its own: only the default loader is paired with the shared cache.
  readCached = loadSnapshot === getSalesSnapshot ? readCachedSalesSnapshot : () => null,
  now = Date.now,
  setTimer = (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimer = handle => globalThis.clearTimeout(handle),
  isVisible = () => !globalThis.document?.hidden,
} = {}) {
  let slug = Object.keys(SALES_EVENTS)[0] || '';
  let snapshot = null;
  let loaded = false;
  let loading = false;
  let rerunRefresh = false; // the event changed while a load was in flight
  let loadingSlug = '';
  let lastCheckedAt = 0;
  let revalidateTimer = null;
  let sortMode = 'date-asc';
  let browseMode = 'date';
  let mappedRows = [];
  let memberOptionLimit = 80;
  let memberOptions = [];
  let selectedMembers = loadMemberPreference(slug);
  const filters = { date: '', venue: '', section: '', status: 'all' };
  const visibleParts = new Map();
  const visibleProductItems = new Map();
  const visibleMembers = new Map();
  let expandedState = { dates: new Set(), members: new Set() };

  const shell = element('div', 'sales-view');
  const hero = element('div', 'sales-hero');
  hero.append(element('span', 'sales-eyebrow', '星願 · OFFICIAL UPDATE'));
  const heroHeading = element('div', 'sales-hero-heading');
  heroHeading.append(element('h2', '', '販售情報'), element('span', 'sales-hero-flower', '✿'));
  hero.append(heroHeading, element('p', 'sales-hero-copy', '依日期、成員與部別查看官方販售狀態。'));

  const eventSelect = makeSelect('活動／單曲', Object.entries(SALES_EVENTS).map(([key, event]) => [key, event.name]));
  if (slug) eventSelect.value = slug;
  const refreshButton = button('重新整理', 'sales-refresh-button', 'retry');
  const catalogBar = element('div', 'sales-catalog-bar');
  catalogBar.append(makeLabel('活動／單曲', eventSelect), refreshButton);

  const lastUpdated = element('p', 'sales-last-updated', '尚未查詢官方販售資料。');
  const statusMessage = element('p', 'sales-status-message', '開啟販售情報時才會讀取官方公開資料。');
  statusMessage.setAttribute('role', 'status');
  statusMessage.setAttribute('aria-live', 'polite');
  lastUpdated.setAttribute('aria-live', 'polite');
  const round = element('p', 'sales-round');

  const summary = element('section', 'sales-summary sales-member-overview');
  summary.setAttribute('aria-label', '所選成員販售部別統計');
  summary.hidden = true;
  const summaryHeading = element('h3', 'sales-summary-title', '所選成員 · 部別狀態');
  const summaryGrid = element('div', 'sales-selected-member-grid');
  summary.append(summaryHeading, summaryGrid);

  // Classification, sorting, criteria and member choices belong to a single
  // uninterrupted toolbar, not two nested/side-by-side filter panels.
  const filtersPanel = element('div', 'sales-filter-panel');
  const filterFields = element('div', 'sales-filter-fields');
  const dateSelect = makeSelect('活動日期', [['', '全部日期']]);
  dateSelect.dataset.salesFilter = 'date';
  const venueSelect = makeSelect('場地', [['', '全部場地']]);
  venueSelect.dataset.salesFilter = 'place';
  const sectionSelect = makeSelect('部別', [['', '全部部別']]);
  sectionSelect.dataset.salesFilter = 'section';
  const statusSelect = makeSelect('販售狀態', [['all', '全部狀態'], ...Object.entries(STATUS_LABELS).map(([key, value]) => [key, value]), ['multi', '已複選狀態']]);
  statusSelect.querySelector('option[value="multi"]').disabled = true;
  statusSelect.dataset.salesFilter = 'status';
  filterFields.append(
    makeLabel('活動日期', dateSelect), makeLabel('場地', venueSelect),
    makeLabel('部別', sectionSelect), makeLabel('販售狀態', statusSelect),
  );
  const memberPicker = element('details', 'sales-member-picker');
  memberPicker.setAttribute('aria-label', '成員多選篩選');
  const pickerHeading = element('summary', 'sales-member-picker-heading');
  const pickerCount = element('strong', '', '成員載入後可選擇');
  const pickerActions = element('div', 'sales-member-picker-actions');
  const selectAll = button('全選', 'sales-picker-button', 'select-all-members');
  const selectNone = button('取消全選', 'sales-picker-button', 'clear-members');
  const showAll = button('顯示全部', 'sales-picker-button sales-picker-restore', 'restore-all-members');
  pickerActions.append(selectAll, selectNone, showAll);
  pickerHeading.append(element('span', 'sales-member-picker-label', '成員篩選'), pickerCount, element('span', 'sales-member-picker-chevron', '⌄'));
  const memberSearch = document.createElement('input');
  memberSearch.type = 'search';
  memberSearch.placeholder = '搜尋成員（選用）';
  memberSearch.setAttribute('aria-label', '搜尋成員清單');
  const memberList = element('div', 'sales-member-options');
  const pickerContent = element('div', 'sales-member-picker-content');
  pickerContent.append(pickerActions, memberSearch, memberList);
  memberPicker.append(pickerHeading, pickerContent);
  const quickFilters = element('div', 'sales-quick-filters');
  quickFilters.setAttribute('aria-label', '快速狀態篩選');
  for (const [value, label] of [['all', '全部狀態'], ['available', '可申請'], ['remaining_few', '剩餘少量'], ['sold_out', '完售']]) {
    const quick = button(label, 'sales-quick-filter');
    quick.dataset.salesQuickStatus = value;
    quick.setAttribute('aria-pressed', String(value === 'all'));
    quickFilters.append(quick);
  }
  filtersPanel.append(memberPicker, quickFilters);

  const chipsRoot = element('div', 'sales-filter-chips');
  chipsRoot.setAttribute('aria-label', '已選篩選條件');
  const tools = element('div', 'sales-tools');
  const sortSelect = makeSelect('排序方式', SORT_OPTIONS);
  sortSelect.value = sortMode;
  sortSelect.dataset.salesSort = 'true';
  const browseSelect = makeSelect('分類方式', [['date', '依日期'], ['member', '依成員']]);
  browseSelect.dataset.salesBrowse = 'true';
  tools.append(makeLabel('分類', browseSelect), makeLabel('排序', sortSelect), filterFields);
  const accordionActions = element('div', 'sales-accordion-actions');
  accordionActions.append(
    button('全部展開', 'sales-text-button', 'expand-all'),
    button('全部收合', 'sales-text-button', 'collapse-all'),
  );
  tools.append(accordionActions);

  const resultsHeading = element('p', 'sales-results-heading');
  resultsHeading.setAttribute('aria-live', 'polite');
  const rowsRoot = element('div', 'sales-results');
  const workspace = element('div', 'sales-workspace');
  // One full-width control section above the results. Classification and sorting
  // always come first; search and member filters follow in their own accordion.
  const controls = element('section', 'sales-control-section');
  controls.setAttribute('aria-label', '販售分類與搜尋篩選');
  controls.append(tools, filtersPanel, chipsRoot);
  workspace.append(resultsHeading, rowsRoot);
  shell.append(hero, catalogBar, statusMessage, round, summary, lastUpdated, controls, workspace);
  root.replaceChildren(shell);

  function allMemberIds() { return memberOptions.map(row => String(row.id)); }
  function effectiveMembers() { return selectedMembers === null ? new Set(allMemberIds()) : selectedMembers; }

  function renderMemberOptions() {
    memberList.replaceChildren();
    const allIds = allMemberIds();
    const selected = effectiveMembers();
    const visible = memberOptions.filter(row => row.name.toLocaleLowerCase().includes(memberSearch.value.trim().toLocaleLowerCase()));
    if (selected.size > 0 && selected.size < memberOptions.length) {
      visible.sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)));
    }
    pickerCount.textContent = `${selected.size} / ${allIds.length} 位成員已選擇`;
    for (const member of visible.slice(0, memberOptionLimit)) {
      const label = element('label', 'sales-member-option');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = String(member.id);
      checkbox.checked = selected.has(String(member.id));
      checkbox.dataset.salesMemberChoice = String(member.id);
      label.append(checkbox, element('span', '', member.name));
      memberList.append(label);
    }
    if (visible.length > memberOptionLimit) {
      const more = button(`更多成員（${visible.length - memberOptionLimit}）`, 'sales-picker-button', 'more-member-options');
      memberList.append(more);
    }
    if (!visible.length) memberList.append(element('p', 'sales-member-search-empty', '沒有符合的成員。'));
    if (allIds.length && selected.size === allIds.length) saveMemberPreference(slug, null, allIds);
  }

  function updateOptions(rows) {
    const options = getSalesFilterOptions(rows);
    memberOptions = options.members;
    const availableIds = new Set(memberOptions.map(row => row.id));
    // A transient empty/unavailable snapshot has no members: keep the saved selection rather than emptying it.
    if (selectedMembers !== null && availableIds.size) selectedMembers = new Set([...selectedMembers].filter(id => availableIds.has(id)));
    const replaceOptions = (select, first, values, current, format = value => value) => {
      select.replaceChildren();
      const all = document.createElement('option');
      all.value = '';
      all.textContent = first;
      select.append(all);
      for (const value of values) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = format(value);
        select.append(option);
      }
      select.value = values.includes(current) ? current : '';
    };
    replaceOptions(dateSelect, '全部日期', options.dates, filters.date, dateLabel);
    replaceOptions(venueSelect, '全部場地', options.venues, filters.venue);
    replaceOptions(sectionSelect, '全部部別', options.sections, filters.section);
    filters.date = dateSelect.value;
    filters.venue = venueSelect.value;
    filters.section = sectionSelect.value;
    renderMemberOptions();
  }

  function updateSummary(rows) {
    const selected = effectiveMembers();
    const isFocused = rows && selected.size > 0 && selected.size < memberOptions.length;
    summary.hidden = !isFocused;
    summaryGrid.replaceChildren();
    if (!isFocused) return;
    // Limit expensive per-member detailed aggregation to the twelve displayed cards.
    const visibleIds = new Set(memberOptions.filter(member => selected.has(String(member.id)))
      .slice(0, 12).map(member => String(member.id)));
    const statistics = summarizeSelectedMemberParts(rows, { ...filters, memberIds: visibleIds });
    for (const member of statistics) {
      const item = element('div', 'sales-selected-member');
      item.append(element('strong', 'sales-selected-name', member.name));
      const values = element('div', 'sales-selected-counts');
      for (const [status, label] of [['available', '正常販售'], ['remaining_few', '剩餘少量'], ['sold_out', '完售'], ['mixed', '混合狀態']]) {
        if (status === 'mixed' && !member.counts.mixed) continue;
        const pill = element('span', `sales-part-count sales-part-count-${status}`);
        pill.append(element('small', '', label), element('strong', '', `${member.counts[status]}部`));
        values.append(pill);
      }
      if (member.counts.unknown) values.append(element('span', 'sales-part-count', `未知 ${member.counts.unknown}部`));
      item.append(values);
      summaryGrid.append(item);
    }
    if (selected.size > 12) summaryGrid.append(element('p', 'sales-member-search-empty', `已選 ${selected.size} 位成員，其他成員可在下方清單瀏覽。`));
  }

  function renderChips() {
    chipsRoot.replaceChildren();
    const entries = [
      ['date', '日期', filters.date ? dateLabel(filters.date) : ''],
      ['venue', '場地', filters.venue],
      ['section', '部別', filters.section],
      ['status', '狀態', filters.status !== 'all'
        ? filters.status.split(',').map(status => STATUS_LABELS[status] || status).join('＋') : ''],
    ].filter(([, , value]) => value);
    for (const [field, label, value] of entries) {
      const chip = button('', 'sales-filter-chip');
      chip.dataset.salesClearFilter = field;
      chip.setAttribute('aria-label', `清除${label}篩選：${value}`);
      chip.append(element('span', '', `${label}：${value}`), element('span', 'sales-chip-close', '×'));
      chipsRoot.append(chip);
    }
    // Member selections remain in the picker; avoid a giant redundant filter chip.
    if (chipsRoot.childElementCount > 1) chipsRoot.append(button('清除日期／地點／部別／狀態', 'sales-clear-all', 'clear-filters'));
    chipsRoot.hidden = chipsRoot.childElementCount === 0;
  }

  function updateQuickFilters() {
    const chosen = filters.status === 'all' ? [] : filters.status.split(',');
    for (const quick of quickFilters.querySelectorAll('[data-sales-quick-status]')) {
      const value = quick.dataset.salesQuickStatus;
      quick.setAttribute('aria-pressed', String(value === 'all' ? chosen.length === 0 : chosen.includes(value)));
    }
    const custom = statusSelect.querySelector('option[value="multi"]');
    if (chosen.length > 1) {
      custom.textContent = '已選：' + chosen.map(status => STATUS_LABELS[status] || status).join('＋');
      statusSelect.value = 'multi';
    } else {
      statusSelect.value = chosen[0] || 'all';
    }
  }
  function toggleStatus(value) {
    if (value === 'all') { applyFilter('status', 'all'); return; }
    const chosen = new Set(filters.status === 'all' ? [] : filters.status.split(','));
    if (chosen.has(value)) chosen.delete(value);
    else chosen.add(value);
    const statuses = ['available', 'remaining_few', 'sold_out', 'unknown'].filter(status => chosen.has(status));
    applyFilter('status', statuses.join(',') || 'all');
  }

  function syncFilterControls() {
    dateSelect.value = filters.date;
    venueSelect.value = filters.venue;
    sectionSelect.value = filters.section;
    statusSelect.value = filters.status.includes(',') ? 'multi' : filters.status;
    pickerCount.textContent = `${effectiveMembers().size} / ${memberOptions.length} 位成員已選擇`;
  }

  function captureExpansion() {
    return {
      dates: new Set([...rowsRoot.querySelectorAll('.sales-date-accordion[open]')].map(node => node.dataset.salesKey)),
      members: new Set([...rowsRoot.querySelectorAll('.sales-member-accordion[open]')].map(node => node.dataset.salesKey)),
    };
  }

  function renderMemberParts(member, group, memberContent) {
    memberContent.replaceChildren();
    const key = memberKey(group, member);
    const visible = Math.min(member.parts.length, visibleParts.get(key) || PART_BATCH_SIZE);
    const list = element('div', 'sales-part-list');
    for (const part of member.parts.slice(0, visible)) {
      const partKey = `${key}|${part.sectionNumber}|${part.name}`;
      const visibleItems = Math.min(part.items.length, visibleProductItems.get(partKey) || PRODUCT_ITEM_BATCH_SIZE);
      const item = element('article', 'sales-part-row sales-part-card-' + classifySalesPart(part.items));
      const heading = element('div', 'sales-part-card-heading');
      heading.append(element('strong', 'sales-part-name', part.name));
      const times = [...new Set(part.items.flatMap(row => [row.startTime, row.endTime].filter(Boolean)))];
      if (times.length) heading.append(element('small', 'sales-part-time', times.length === 2 ? times.join('–') : times[0]));
      const products = element('div', 'sales-part-products');
      for (const row of part.items.slice(0, visibleItems)) {
        const product = element('span', `sales-product-status sales-product-${statusOf(row)}`);
        product.append(element('span', 'sales-product-name', row.productName || row.privilege || '販售項目待確認'), makeStatusBadge(statusOf(row)));
        products.append(product);
      }
      item.append(heading, products);
      list.append(item);
      if (part.items.length > visibleItems) {
        const moreItems = button(`顯示更多販售項目（尚有 ${part.items.length - visibleItems} 項）`, 'sales-more-parts');
        moreItems.dataset.remainingParts = String(part.items.length - visibleItems);
        moreItems.addEventListener('click', () => {
          visibleProductItems.set(partKey, Math.min(part.items.length, visibleItems + PRODUCT_ITEM_BATCH_SIZE));
          renderMemberParts(member, group, memberContent);
        });
        list.append(moreItems);
      }
    }
    memberContent.append(list);
    if (member.parts.length > visible) {
      const more = button(`顯示更多部別（尚有 ${member.parts.length - visible} 部）`, 'sales-more-parts');
      more.dataset.remainingParts = String(member.parts.length - visible);
      more.addEventListener('click', () => {
        visibleParts.set(key, Math.min(member.parts.length, visible + PART_BATCH_SIZE));
        renderMemberParts(member, group, memberContent);
      });
      memberContent.append(more);
    }
  }

  function renderDateContent(group, dateContent) {
    dateContent.replaceChildren();
    const key = dateKey(group);
    const visibleCount = Math.min(visibleMembers.get(key) || MEMBER_BATCH_SIZE, group.members.length);
    const memberListRoot = element('div', 'sales-member-list');
    for (const member of group.members.slice(0, visibleCount)) {
      const memberDetails = element('details', 'sales-member-accordion');
      const memberId = memberKey(group, member);
      memberDetails.dataset.memberName = member.name;
      memberDetails.dataset.salesKey = memberId;
      const memberSummary = element('summary', 'sales-member-summary');
      const identity = element('span', 'sales-member-identity');
      identity.append(element('strong', 'sales-member-name', member.name), element('small', 'sales-member-total', `${member.totalParts} 部`));
      const counts = element('span', 'sales-member-counts');
      const partCounts = { available: 0, remaining_few: 0, sold_out: 0, mixed: 0, unknown: 0 };
      for (const part of member.parts) partCounts[classifySalesPart(part.items)]++;
      for (const [status, label] of [['available', '販售'], ['remaining_few', '少量'], ['sold_out', '完售']]) if (partCounts[status]) appendMetric(counts, label, partCounts[status], status);
      if (partCounts.mixed) appendMetric(counts, '混合', partCounts.mixed);
      memberSummary.append(identity, counts, element('span', 'sales-chevron'));
      const distribution = makeDistribution(member.statusCounts, member.itemCount, `${member.name} 販售狀態分布`);
      const memberContent = element('div', 'sales-member-content');
      memberDetails.append(memberSummary, distribution, memberContent);
      const setOpen = value => {
        memberDetails.open = value;
        memberSummary.setAttribute('aria-expanded', String(value));
        if (value) {
          expandedState.members.add(memberId);
          renderMemberParts(member, group, memberContent);
        } else {
          expandedState.members.delete(memberId);
          memberContent.replaceChildren();
        }
      };
      memberSummary.addEventListener('click', event => { event.preventDefault(); setOpen(!memberDetails.open); });
      setOpen(expandedState.members.has(memberId));
      memberListRoot.append(memberDetails);
    }
    dateContent.append(memberListRoot);
    if (group.members.length > visibleCount) {
      const more = button(`顯示更多成員（尚有 ${group.members.length - visibleCount} 位）`, 'sales-more-members');
      more.dataset.remainingMembers = String(group.members.length - visibleCount);
      more.addEventListener('click', () => {
        visibleMembers.set(key, Math.min(group.members.length, visibleCount + MEMBER_BATCH_SIZE));
        renderDateContent(group, dateContent);
      });
      dateContent.append(more);
    }
  }

  function renderMemberDates(group, content) {
    content.replaceChildren();
    const list = element('div', 'sales-member-list');
    for (const date of group.dates) {
      const details = element('details', 'sales-member-accordion');
      const key = `member-date:${memberKey(date, date.member)}`;
      details.dataset.salesKey = key;
      const summary = element('summary', 'sales-member-summary');
      summary.append(element('strong', 'sales-member-name', `${dateLabel(date.date)} · ${date.venue}`),
        element('small', 'sales-member-total', `${date.member.totalParts} 部`), element('span', 'sales-chevron'));
      const parts = element('div', 'sales-member-content');
      details.append(summary, parts);
      const setOpen = value => {
        details.open = value;
        summary.setAttribute('aria-expanded', String(value));
        if (value) { expandedState.members.add(key); renderMemberParts(date.member, date, parts); }
        else { expandedState.members.delete(key); parts.replaceChildren(); }
      };
      summary.addEventListener('click', event => { event.preventDefault(); setOpen(!details.open); });
      setOpen(expandedState.members.has(key));
      list.append(details);
    }
    content.append(list);
  }

  /** Fill deferred accordions within a per-frame time budget; any newer render cancels the rest. */
  const EAGER_EXPANDED_DATES = 3;
  const FRAME_BUDGET_MS = 8;
  let renderGeneration = 0;
  let idleWaiters = [];
  let fillingDeferred = false;
  const nextFrame = callback => (typeof globalThis.requestAnimationFrame === 'function'
    ? globalThis.requestAnimationFrame(callback) : globalThis.setTimeout(callback, 16));
  const settleIdle = () => { fillingDeferred = false; const waiters = idleWaiters; idleWaiters = []; for (const resolve of waiters) resolve(); };
  function drainDeferredFills(queue, generation) {
    if (!queue.length) { if (generation === renderGeneration) settleIdle(); return; }
    const step = () => {
      if (generation !== renderGeneration) return; // superseded; the newer render settles waiters
      const started = performance.now();
      while (queue.length && performance.now() - started < FRAME_BUDGET_MS) queue.shift()();
      if (queue.length) nextFrame(step); else settleIdle();
    };
    fillingDeferred = true;
    nextFrame(step);
  }

  function renderRows({ preserveOpen = false, forceAllDates = false } = {}) {
    if (!snapshot?.data) {
      rowsRoot.replaceChildren();
      resultsHeading.textContent = '';
      updateSummary(null);
      return;
    }
    if (preserveOpen) expandedState = captureExpansion();
    else {
      expandedState = { dates: new Set(), members: new Set() };
      visibleMembers.clear();
      visibleParts.clear();
      visibleProductItems.clear();
    }
    const rows = mappedRows;
    updateSummary(rows);
    const selection = effectiveMembers();
    const groups = buildSalesBrowseSummaries(rows, { ...filters, memberIds: selection }, sortMode, browseMode);
    const resultParts = groups.reduce((sum, group) => sum + group.totalParts, 0);
    const resultMembers = groups.reduce((sum, group) => sum + (group.memberCount || 1), 0);
    resultsHeading.textContent = selection.size === 0 ? '' : browseMode === 'date' ? `${groups.length} 個日期 · ${resultParts} 個部別` : `${groups.length} 位成員 · ${resultParts} 個部別`;
    syncFilterControls();
    renderChips();
    updateQuickFilters();
    rowsRoot.replaceChildren();
    if (!groups.length) {
      if (selection.size === 0) {
        const empty = element('div', 'sales-empty sales-no-members');
        empty.append(element('strong', '', '尚未選擇成員'), element('p', '', '選擇想看的成員，或直接顯示全部。'));
        empty.append(button('顯示全部', 'sales-picker-button', 'restore-all-members'));
        rowsRoot.append(empty);
      } else rowsRoot.append(element('div', 'sales-empty', '沒有符合條件的販售時段，請調整篩選條件。'));
      return;
    }
    const fragment = document.createDocumentFragment();
    const generation = ++renderGeneration;
    const deferredFills = [];
    let builtNow = 0;
    for (const group of groups) {
      const key = browseMode === 'member' ? `member:${group.id}` : dateKey(group);
      const details = element('details', 'sales-date-accordion');
      if (browseMode === 'member') { details.classList.add('sales-member-group'); details.dataset.memberName = group.name; }
      details.dataset.salesDate = group.date || '';
      details.dataset.salesVenue = group.venue;
      details.dataset.salesKey = key;
      const summaryNode = element('summary', 'sales-date-summary');
      const main = element('span', 'sales-date-main');
      main.append(element('strong', 'sales-date-title', browseMode === 'member' ? group.name : `${dateLabel(group.date)} · ${group.venue}`));
      const metrics = element('span', 'sales-date-metrics');
      if (browseMode === 'member') appendMetric(metrics, '日期', group.dateCount);
      else appendMetric(metrics, '成員', group.memberCount);
      appendMetric(metrics, '部別', group.totalParts);
      summaryNode.append(main, metrics, element('span', 'sales-chevron'));
      const content = element('div', 'sales-date-content');
      details.append(summaryNode, content);
      // Materialize full part/product trees only when the accordion is opened.
      const materialize = () => {
        if (!details.open || content.hasChildNodes()) return;
        const expanded = browseMode === 'member'
          ? buildSalesMemberGroups(group.rows, {}, sortMode)[0]
          : buildSalesGroups(group.rows, {}, sortMode)[0];
        if (expanded) {
          if (browseMode === 'member') renderMemberDates(expanded, content);
          else renderDateContent(expanded, content);
        }
      };
      const setOpen = (value, { defer = false } = {}) => {
        details.open = value;
        summaryNode.setAttribute('aria-expanded', String(value));
        if (value) {
          expandedState.dates.add(key);
          // 「全部展開」marks every date open at once (state and counts stay exact) but builds the
          // heavy content in time slices after the first screenful, so the page never stalls.
          if (defer && builtNow >= EAGER_EXPANDED_DATES) deferredFills.push(materialize);
          else { builtNow += 1; materialize(); }
        } else {
          expandedState.dates.delete(key);
          for (const member of content.querySelectorAll('.sales-member-accordion[open]')) expandedState.members.delete(member.dataset.salesKey);
          content.replaceChildren();
        }
      };
      summaryNode.addEventListener('click', event => { event.preventDefault(); setOpen(!details.open); });
      setOpen(forceAllDates || expandedState.dates.has(key), { defer: forceAllDates });
      fragment.append(details);
    }
    rowsRoot.append(fragment);
    drainDeferredFills(deferredFills, generation);
  }

  function updateStatus() {
    if (loading) {
      statusMessage.className = 'sales-status-message';
      statusMessage.textContent = '正在讀取官方公開販售資料…';
      return;
    }
    if (!snapshot) return;
    statusMessage.className = `sales-status-message sales-state-${snapshot.status}`;
    if (snapshot.status === 'fresh') statusMessage.textContent = '已取得官方公開資料。販售狀態可能隨時變動，請以官方公告為準。';
    else statusMessage.textContent = snapshot.error || '目前無法取得官方販售資料。';
    if (snapshot.fetchedAt) {
      const date = new Date(snapshot.fetchedAt);
      lastUpdated.textContent = `最後更新：${Number.isNaN(date.getTime()) ? '時間未知' : date.toLocaleString('zh-TW', { dateStyle: 'medium', timeStyle: 'short' })}`;
    } else lastUpdated.textContent = '最後更新：尚無可用的官方資料時間。';
    refreshButton.hidden = false;
    refreshButton.disabled = false;
  }

  function updateRound() {
    const current = snapshot?.data?.entmasters?.[0];
    round.textContent = formatSalesRound(current, slug, now());
  }

  /**
   * `silent` revalidation keeps the user's filters, selected members, expansion and "show more" limits,
   * and never replaces good data with an error screen: if the official source is unreachable the previous
   * data stays visible, marked stale, with its original (accurate) fetch time.
   */
  async function refresh({ force = false, silent = false } = {}) {
    if (!slug) return;
    if (loading) { if (slug !== loadingSlug) rerunRefresh = true; return; }
    loading = true;
    const requestSlug = slug;
    loadingSlug = slug;
    let unchanged = false;
    refreshButton.disabled = true;
    refreshButton.hidden = false;
    if (!silent) updateStatus();
    try {
      let next = await loadSnapshot(slug, undefined, undefined, { force });
      if (requestSlug !== slug) return; // a response for the previous event must never render under the new one
      if (silent && snapshot?.data && (!next?.data || next.status === 'unavailable')) {
        next = { ...snapshot, status: 'stale', stale: true, error: '暫時無法更新官方資料，以下是先前取得的資料。' };
      }
      // A silent revalidation that returns the same data only refreshes the status line: the visible list is not rebuilt.
      unchanged = silent && Boolean(snapshot?.data) && Boolean(next?.data) && sameData(snapshot.data, next.data);
      snapshot = next;
      loaded = true;
      if (!silent) { visibleMembers.clear(); visibleParts.clear(); visibleProductItems.clear(); }
      if (!unchanged) {
        mappedRows = mapSalesRows(snapshot);
        updateOptions(mappedRows);
        updateRound();
      }
    } catch {
      if (requestSlug !== slug) return;
      if (silent && snapshot?.data) {
        snapshot = { ...snapshot, status: 'stale', stale: true, error: '暫時無法更新官方資料，以下是先前取得的資料。' };
      } else {
        snapshot = { status: 'unavailable', data: null, fetchedAt: null, error: '目前無法取得官方販售資料，請稍後再試。' };
      }
      loaded = true;
    } finally {
      loading = false;
      lastCheckedAt = now();
      refreshButton.disabled = false;
      updateStatus();
      if (!unchanged) {
        updateRound();
        renderRows(silent ? { preserveOpen: true } : undefined);
      }
      scheduleRevalidation();
      if (rerunRefresh) { rerunRefresh = false; refresh(); }
    }
  }

  const revalidationDue = () => loaded && now() - lastCheckedAt >= SALES_REVALIDATE_MS;
  const panelIsShown = () => root.isConnected && !root.closest('[hidden]');

  function cancelRevalidation() {
    if (revalidateTimer !== null) clearTimer(revalidateTimer);
    revalidateTimer = null;
  }

  /** One timer at a time, only while the tab is visible and the sales panel is shown: no polling in the background. */
  function scheduleRevalidation() {
    cancelRevalidation();
    if (!loaded || !isVisible() || !panelIsShown()) return;
    const wait = Math.max(1_000, SALES_REVALIDATE_MS - (now() - lastCheckedAt));
    revalidateTimer = setTimer(() => {
      revalidateTimer = null;
      if (isVisible() && panelIsShown()) revalidateIfDue();
      // Hidden: stay idle; becoming visible/shown again re-checks (see visibilitychange / ensureLoaded).
    }, wait);
  }

  function revalidateIfDue() {
    if (!revalidationDue()) { scheduleRevalidation(); return Promise.resolve(); }
    return refresh({ silent: true });
  }

  /**
   * The last good public snapshot (memory or the persistent public cache) is READ ahead of time (`preload`: no DOM, no
   * network) and DRAWN in one synchronous step (`applyCached`) - at idle while the tab is hidden, or inside the click that
   * opens it, before the next paint. So a cached tab never shows an empty or "loading" state first; a later silent
   * revalidation replaces it.
   */
  let cachedRead = null;
  let cachedResult = null;
  let cachedSlug = '';
  let cacheChecked = false;
  function preload() {
    if (!cachedRead) {
      const requestSlug = slug;
      cachedRead = (async () => {
        let cached = null;
        try { cached = await readCached(requestSlug); } catch { cached = null; }
        cachedResult = cached; cachedSlug = requestSlug; cacheChecked = true;
      })();
    }
    return cachedRead;
  }
  function applyCached() {
    const cached = cachedResult;
    cachedResult = null;
    // Anything that happened meanwhile (a live load, another event) wins over the cached copy.
    if (!cached?.data || loaded || loading || cachedSlug !== slug) return false;
    snapshot = cached;
    loaded = true;
    lastCheckedAt = Number.isFinite(cached.readAt) ? cached.readAt : now();
    mappedRows = mapSalesRows(snapshot);
    updateOptions(mappedRows);
    updateRound();
    updateStatus();
    renderRows();
    return true;
  }
  function ensureLoaded() {
    if (loaded) return revalidateIfDue();
    const open = () => (applyCached() ? revalidateIfDue() : refresh());
    return cacheChecked ? open() : preload().then(open);
  }
  globalThis.document?.addEventListener?.('visibilitychange', () => {
    if (isVisible() && panelIsShown()) revalidateIfDue(); else cancelRevalidation();
  });
  function clearExpansion() {
    expandedState = { dates: new Set(), members: new Set() };
    visibleMembers.clear(); visibleParts.clear(); visibleProductItems.clear();
  }
  function applyFilter(field, value) { filters[field] = value; clearExpansion(); renderRows(); }
  function updateSelectedMembers(next, { preservePicker = false } = {}) {
    selectedMembers = next;
    saveMemberPreference(slug, selectedMembers, allMemberIds());
    if (preservePicker) pickerCount.textContent = `${effectiveMembers().size} / ${memberOptions.length} 位成員已選擇`;
    else renderMemberOptions();
    clearExpansion();
    renderRows();
  }

  eventSelect.addEventListener('change', () => {
    slug = eventSelect.value;
    loaded = false;
    cacheChecked = false;
    cachedRead = null;
    cachedResult = null;
    snapshot = null;
    filters.date = '';
    filters.venue = '';
    filters.section = '';
    filters.status = 'all';
    selectedMembers = loadMemberPreference(slug);
    memberSearch.value = '';
    // Drop the previous event's rows right away; they would otherwise stay visible under the new event.
    mappedRows = [];
    renderRows();
    refresh();
  });
  refreshButton.addEventListener('click', () => refresh({ force: true }));
  dateSelect.addEventListener('change', () => applyFilter('date', dateSelect.value));
  venueSelect.addEventListener('change', () => applyFilter('venue', venueSelect.value));
  sectionSelect.addEventListener('change', () => applyFilter('section', sectionSelect.value));
  statusSelect.addEventListener('change', () => applyFilter('status', statusSelect.value));
  sortSelect.addEventListener('change', () => { sortMode = sortSelect.value; renderRows({ preserveOpen: true }); });
  browseSelect.addEventListener('change', () => { browseMode = browseSelect.value; clearExpansion(); renderRows(); });
  memberSearch.addEventListener('input', () => { memberOptionLimit = 80; renderMemberOptions(); });
  memberList.addEventListener('change', event => {
    const input = event.target.closest('[data-sales-member-choice]');
    if (!input) return;
    const selected = effectiveMembers();
    if (input.checked) selected.add(input.value);
    else selected.delete(input.value);
    updateSelectedMembers(selected.size === allMemberIds().length ? null : selected, { preservePicker: true });
  });
  quickFilters.addEventListener('click', event => {
    const quick = event.target.closest('[data-sales-quick-status]');
    if (quick) toggleStatus(quick.dataset.salesQuickStatus);
  });
  chipsRoot.addEventListener('click', event => {
    const clear = event.target.closest('[data-sales-clear-filter]');
    if (!clear) return;
    const field = clear.dataset.salesClearFilter;
    if (field === 'members') updateSelectedMembers(null);
    else applyFilter(field, field === 'status' ? 'all' : '');
  });
  shell.addEventListener('click', event => {
    const action = event.target.closest('[data-sales-action]')?.dataset.salesAction;
    if (action === 'more-member-options') { memberOptionLimit += 80; renderMemberOptions(); }
    if (action === 'collapse-all') { clearExpansion(); renderRows(); }
    if (action === 'expand-all') renderRows({ forceAllDates: true });
    if (action === 'clear-filters') {
      filters.date = ''; filters.venue = ''; filters.section = ''; filters.status = 'all';
      clearExpansion(); renderRows();
    }
    if (action === 'select-all-members') updateSelectedMembers(null);
    if (action === 'clear-members') updateSelectedMembers(new Set());
    if (action === 'restore-all-members') updateSelectedMembers(null);
  });

  renderMemberOptions();
  return { ensureLoaded, preload, prepare: () => preload().then(applyCached), refresh: () => refresh({ force: true }), revalidate: () => refresh({ force: true, silent: true }), getSnapshot: () => snapshot, deactivate: cancelRevalidation,
    /** Resolves when any time-sliced rendering (全部展開) has finished; used by tests and assistive tooling. */
    whenIdle: () => (fillingDeferred ? new Promise(resolve => idleWaiters.push(resolve)) : Promise.resolve()) };
}
