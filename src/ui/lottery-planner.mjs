import { SALES_EVENTS } from '../sales/config.mjs';
import { getSalesSnapshot, mapSalesRows, readCachedSalesSnapshot } from '../sales/adapter.mjs';
import {
  isPlannable, lotterySlotKey, normalizeMemberName, normalizeReceiptPrivilege,
  parseOfficialReceipt, compareOfficialReceipts,
} from '../services/lottery-planner.mjs';
import {
  loadLotteryDrafts, saveLotteryDrafts,
  loadLotteryReceiptChecks, saveLotteryReceiptChecks, loadLotteryPlannerState, removeOldPreviewSample,
  parseLotteryReceiptRounds, clearInvalidLotteryReceipts,
} from '../services/lottery-planner-store.mjs';
import { groupLotteryDays, countHeldTickets, memberIdentity, summarizeHeldTickets, formatPartTiming } from './lottery-layout-model.mjs';

const PREF_PREFIX = 'ticketly:lottery-planner:members:';
const DATE_PREF_PREFIX = 'ticketly:lottery-planner:dates:';
const STATUS_TEXT = Object.freeze({
  available: '可申請', remaining_few: '剩餘少量', sold_out: '完售', unknown: '未知',
});
const MAX_MEMBER_OPTIONS = 80;
const MAX_SALES_PER_PART = 45;
const DESKTOP_PART_BATCH = 8;
const MOBILE_BREAKPOINT = 767;

function node(tag, cls = '', value) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (value !== undefined) el.textContent = String(value);
  return el;
}
function button(label, action, cls = 'sub-button') {
  const el = node('button', cls, label);
  el.type = 'button';
  el.dataset.lotteryAction = action;
  return el;
}
function option(value, label) {
  const el = node('option', '', label);
  el.value = value;
  return el;
}
function field(label, control) {
  const el = node('label', 'filter-field');
  el.append(node('span', '', label), control);
  return el;
}
function formatDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const weekday = new Date(date + 'T12:00:00').getDay();
  return date.slice(5).replace('-', '/') + '（' + '日一二三四五六'[weekday] + '）';
}
function formatUpdate(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return '尚未更新';
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(value));
}
const BASKET_MODE_KEY = 'ticketly:lottery-planner:basket-mode';
function basketModeRead() {
  try { return localStorage.getItem(BASKET_MODE_KEY) === 'member' ? 'member' : 'date'; } catch { return 'date'; }
}
function basketModeSave(mode) {
  try { localStorage.setItem(BASKET_MODE_KEY, mode); } catch { /* a per-viewer convenience only */ }
}
function prefRead(slug) {
  try {
    const raw = localStorage.getItem(PREF_PREFIX + slug);
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter(x => typeof x === 'string').slice(0, 5_000)) : null;
  } catch { return null; }
}
function prefSave(slug, selection) {
  try { localStorage.setItem(PREF_PREFIX + slug, JSON.stringify([...selection])); } catch {}
}
function datePrefRead(slug) {
  try {
    const value = localStorage.getItem(DATE_PREF_PREFIX + slug);
    if (value === null) return null; // First visit: show all dates.
    const dates = JSON.parse(value);
    return Array.isArray(dates)
      ? new Set(dates.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 1000))
      : null;
  } catch { return null; }
}
function datePrefSave(slug, dates) {
  try { localStorage.setItem(DATE_PREF_PREFIX + slug, JSON.stringify([...dates])); } catch {}
}
function numberOf(row) {
  const n = row.remainingQuantity ?? row.ownedQuantity;
  return Number.isSafeInteger(n) ? String(n) + ' 張' : '張數待確認';
}
function sessionLabel(row) {
  const title = row.privilege || row.benefit || '';
  return title || '一般商品';
}
function scrollToElement(el) {
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** Desktop: three parallel columns under each date/part.
 * Mobile: one part at a time, existing tickets above sellable items, with +/-.
 */
export function createLotteryPlannerView(root, {
  getDb, getSnapshot, getHoldings, onSaved, getDraftBackup = () => null, loadSales = getSalesSnapshot, readCached = loadSales === getSalesSnapshot ? readCachedSalesSnapshot : () => null,
} = {}) {
  // Preview deployments are isolated origins; this branch's synthetic data is never a live sales claim.
  const isPreview = window.location.hostname.endsWith('.seigan.pages.dev');
  let slug = Object.keys(SALES_EVENTS)[0] || '';
  let selected = prefRead(slug);
  let members = [];
  let rows = [];
  let drafts = [];
  let receiptChecks = [];
  let allReceiptChecks = [];
  let selectedReceiptRound = null;
  let receiptError = null;
  let receiptsReady = false;
  let receiptsBusy = false;
  let receiptLoadVersion = 0;
  let lastSyncedRevision = null;
  let queuedSyncRevision = null;
  let loaded = false;
  let loading = false;
  let rerunRefresh = false; // the event changed while a load was in flight
  let draftsReady = false;
  let needsReload = false; // a save committed but the shared snapshot could not be refreshed: the revision is stale
  let loadingSlug = '';
  let saving = false;
  // Background re-read of drafts after a revision change: taps are queued instead of the buttons being disabled and rebuilt.
  let resyncing = false;
  let basketMode = basketModeRead(); // 'date' | 'member': how 本輪預計抽選 is grouped
  let cloudBusy = false; // a manual cloud copy of the drafts is running: local draft edits wait
  let onlyNew = false;
  let selectedDates = datePrefRead(slug);
  let allDates = [];
  let searchLimit = MAX_MEMBER_OPTIONS;
  let currentDays = [];
  const openedDays = new Set();
  const chosenParts = new Map();
  const expandedCounts = new Map();
  const partLimits = new Map();

  const shell = node('div', 'lottery-view');
  const hero = node('div', 'lottery-hero');
  hero.append(node('span', 'sales-eyebrow', '星願 · LOTTERY PLANNER'),
    node('h2', '', '✿ 抽選規劃'),
    node('p', '', '選日期與部別，直接對照販售、目前行程與這輪想抽的券。'));
  const tools = node('div', 'lottery-tools');
  const eventSelect = node('select');
  eventSelect.setAttribute('aria-label', '選擇活動');
  for (const [id, event] of Object.entries(SALES_EVENTS)) eventSelect.append(option(id, event.name));
  eventSelect.value = slug;
  const refreshButton = button('重新整理販售', 'refresh', 'sales-refresh-button');
  // Drafts live on this device only; these two buttons copy them to / from the signed-in account on demand.
  tools.append(field('活動／單曲', eventSelect), refreshButton);
  // The same three actions sit above the board and under the draft list, so they are close to wherever the user is.
  function makeDraftActions() {
    const bar = node('div', 'lottery-draft-actions');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', '抽選草稿操作');
    bar.append(button('草稿存到雲端', 'draft-cloud-upload', 'sub-button'),
      button('從雲端載入草稿', 'draft-cloud-download', 'sub-button'),
      button('清空草稿', 'clear-drafts', 'sub-button lottery-clear-drafts'));
    return bar;
  }
  const topDraftActions = makeDraftActions();
  const bottomDraftActions = makeDraftActions();
  const draftActionButtons = () => [...shell.querySelectorAll('.lottery-draft-actions button')];
  const status = node('p', 'lottery-status', '尚未讀取官方販售情報');

  // Select member names once, then keep the picker collapsed on mobile.
  const picker = node('details', 'lottery-box lottery-picker');
  // Keep member selection one tap away without pushing the first date offscreen.
  picker.open = false;
  const pickerSummary = node('summary', 'lottery-picker-summary');
  const pickerTitle = node('strong', '', '選擇想抽的成員');
  const pickerBadge = node('span', 'lottery-picker-badge', '尚未載入');
  pickerSummary.append(pickerTitle, pickerBadge);
  const pickerBody = node('div', 'lottery-picker-body');
  const memberSearch = node('input', 'lottery-search');
  memberSearch.type = 'search';
  memberSearch.placeholder = '搜尋成員姓名…';
  memberSearch.setAttribute('aria-label', '搜尋官方成員');
  const pickerActions = node('div', 'lottery-actions');
  pickerActions.append(
    button('全選', 'select-all'),
    button('取消全選', 'clear-all'),
    button('曾抽過', 'select-existing'),
    button('只看新成員', 'toggle-new'),
  );
  const memberList = node('div', 'lottery-members');
  const moreMembers = button('更多成員', 'more-members', 'sub-button');
  pickerBody.append(memberSearch, pickerActions, memberList, moreMembers);
  picker.append(pickerSummary, pickerBody);

  const workspace = node('section', 'lottery-board');
  const workspaceHeader = node('div', 'lottery-board-heading');
  workspaceHeader.append(node('h3', '', '日期與部別對照'));
  const boardHelp = node('p', 'lottery-help', '展開日期，查看各部別的三欄資訊。手機可直接切換部別。');
  const dateFilters = node('details', 'lottery-box lottery-picker lottery-date-picker');
  dateFilters.open = false;
  const dateSummary = node('summary', 'lottery-picker-summary');
  const dateBadge = node('span', 'lottery-picker-badge', '尚未載入');
  dateSummary.append(node('strong', '', '選擇日期'), dateBadge);
  const dateBody = node('div', 'lottery-picker-body');
  const dateActions = node('div', 'lottery-actions');
  dateActions.append(button('全選', 'select-all-dates'), button('取消全選', 'clear-all-dates'));
  const dateList = node('div', 'lottery-date-options');
  dateBody.append(dateActions, dateList);
  dateFilters.append(dateSummary, dateBody);
  const metrics = node('div', 'lottery-metrics');
  const rowList = node('div', 'lottery-days');
  workspace.append(workspaceHeader, boardHelp, dateFilters, metrics, rowList);

  const basket = node('section', 'lottery-box lottery-basket-section');
  basket.id = 'lottery-draft-summary';
  basket.append(node('h3', '', '本輪預計抽選'));
  const basketInfo = node('p', 'lottery-count');
  const basketSort = node('select', 'lottery-basket-sort');
  basketSort.setAttribute('aria-label', '本輪預計抽選排列方式');
  basketSort.dataset.lotteryBasketSort = 'true';
  for (const [value, label] of [['date', '排列方式 · 依日期'], ['member', '排列方式 · 依成員']]) basketSort.append(option(value, label));
  basketSort.value = basketMode;
  const basketList = node('div', 'lottery-basket');
  const receiptExtras = node('div', 'lottery-receipt-extras');
  const receiptPanel = node('details', 'lottery-receipt-panel');
  const receiptSummary = node('summary', '', '核對申込確認信');
  const receiptHelp = node('p', 'lottery-help',
    '從 Gmail 複製「申込受付のご連絡」整封郵件貼上，可分次加入同輪的多筆申込。僅核對送單，不代表當選。');
  const receiptInput = node('textarea', 'lottery-receipt-input');
  receiptInput.placeholder = '貼上官方申込受付確認信…';
  receiptInput.setAttribute('aria-label', '申込確認信內容');
  const receiptRoundSelect = node('select');
  receiptRoundSelect.setAttribute('aria-label', '切換申込核對輪次');
  const receiptRoundField = field('核對輪次', receiptRoundSelect);
  receiptRoundField.hidden = true;
  const receiptActions = node('div', 'lottery-actions lottery-receipt-actions');
  const receiptCheckButton = button('核對這封確認信', 'check-receipt', 'sub-button');
  const receiptClearButton = button('清除本輪核對', 'clear-receipts', 'sub-button');
  receiptActions.append(receiptCheckButton, receiptClearButton);
  const receiptMessage = node('p', 'lottery-receipt-message');
  receiptMessage.setAttribute('role', 'status');
  receiptPanel.append(receiptSummary, receiptHelp, receiptRoundField, receiptInput, receiptActions, receiptMessage);
  basket.append(basketInfo, basketSort, basketList, receiptExtras, receiptPanel, bottomDraftActions);
  const mobileFooter = node('div', 'lottery-mobile-footer');
  const mobileFooterCount = node('span', 'lottery-mobile-footer-count', '尚未規劃');
  const jumpToBasket = button('查看抽選草稿 ↑', 'show-basket', 'lottery-mobile-footer-button');
  mobileFooter.append(mobileFooterCount, jumpToBasket);
  shell.append(hero, tools, topDraftActions, status, picker, workspace, basket, mobileFooter);
  root.replaceChildren(shell);

  function flash(message, isError = false) {
    status.textContent = message;
    status.classList.toggle('lottery-error', isError);
  }

  // Keep all rounds in IDB/cloud; comparisons and edits only target the selected round.
  function adoptReceipts(all, preferred = selectedReceiptRound) {
    const { allReceipts, rounds, activeRound } = parseLotteryReceiptRounds(all, slug);
    allReceiptChecks = allReceipts;
    selectedReceiptRound = rounds.includes(preferred) ? preferred : activeRound;
    receiptChecks = allReceipts.filter(row => row.round === selectedReceiptRound);
    receiptError = null;
    receiptsReady = true;
    receiptRoundSelect.replaceChildren(...rounds.map(round => option(round, round)));
    receiptRoundField.hidden = rounds.length < 2;
    if (selectedReceiptRound) receiptRoundSelect.value = selectedReceiptRound;
  }
  function receiptLoadFailed(message) {
    receiptError = message || '核對紀錄損壞';
    receiptsReady = false;
    receiptPanel.open = true;
    receiptMessage.textContent = receiptError + '。抽選草稿仍可編輯；可先匯出備份，再按「清除核對」修復。';
  }

  function pastMemberNames() {
    const names = new Set();
    for (const lot of getHoldings?.() || []) {
      if (!lot.deletedAt) names.add(memberIdentity(lot));
    }
    return names;
  }
  function memberIds() {
    return [...(selected || [])];
  }
  function drawMembers() {
    const old = pastMemberNames();
    const query = normalizeMemberName(memberSearch.value).toLocaleLowerCase();
    const visible = members.filter(m => (!query || normalizeMemberName(m.name).toLocaleLowerCase().includes(query))
      && (!onlyNew || !old.has(normalizeMemberName(m.name))));
    pickerBadge.textContent = (selected?.size || 0) + ' / ' + members.length + ' 人';
    memberList.replaceChildren();
    for (const member of visible.slice(0, searchLimit)) {
      const label = node('label', 'lottery-member');
      const input = node('input');
      input.type = 'checkbox';
      input.checked = Boolean(selected?.has(member.id));
      input.value = member.id;
      input.dataset.lotteryMember = member.id;
      label.append(input, node('span', '', member.name),
        node('small', '', old.has(normalizeMemberName(member.name)) ? '曾抽過' : '新成員'));
      memberList.append(label);
    }
    moreMembers.hidden = visible.length <= searchLimit;
    pickerActions.querySelector('[data-lottery-action="toggle-new"]')
      .setAttribute('aria-pressed', String(onlyNew));
    if (!members.length) memberList.append(node('p', 'lottery-help', '官方名單尚未載入，請更新販售情報。'));
  }

  function renderBasket() {
    // Rows are kept (and updated in place) between renders: rebuilding the list on blur of the quantity box
    // replaced the 移除 button between mouse-down and click, so the first click was lost.
    const existingRows = new Map([...basketList.querySelectorAll('.lottery-basket-row')].map(row => [row.dataset.lotteryDraftId, row]));
    for (const child of [...basketList.children]) if (!child.classList.contains('lottery-basket-row')) child.remove();
    receiptExtras.replaceChildren();
    const byMember = basketMode === 'member';
    const current = drafts.filter(d => d.eventSlug === slug).slice()
      .sort(byMember
        ? (a, b) => a.memberName.localeCompare(b.memberName, 'ja') || a.date.localeCompare(b.date) || a.sectionNumber - b.sectionNumber
        : (a, b) => a.date.localeCompare(b.date) || a.sectionNumber - b.sectionNumber
          || a.memberName.localeCompare(b.memberName, 'ja'));
    const total = current.reduce((sum, d) => sum + d.quantity, 0);
    const comparison = compareOfficialReceipts(current, receiptChecks, slug);
    const checked = comparison.items.filter(r => r.status === 'matched').length;
    basketInfo.textContent = current.length + ' 個項目 · 預計 ' + total + ' 張'
      + (comparison.orders ? ' · 已核對 ' + comparison.orders + ' 筆申込／' + comparison.submitted + ' 張' : '');
    mobileFooterCount.textContent = '已規劃 ' + current.length + ' 項 · ' + total + ' 張';
    receiptSummary.textContent = '核對申込確認信'
      + (comparison.orders ? ' · ' + checked + '/' + current.length + ' 項符合' : '');
    syncClearButtons(current.length);
    receiptCheckButton.disabled = !receiptsReady || receiptsBusy || needsReload;
    receiptClearButton.disabled = receiptsBusy || needsReload || (!receiptError && (!receiptsReady || !receiptChecks.length));
    if (!current.length) {
      basketList.append(node('p', 'lottery-help', '從可申請的部別點 +，就會加入這輪抽選草稿。'));
    }
    const keep = new Set(current.map(draft => draft.id));
    for (const [id, row] of existingRows) if (!keep.has(id)) { row.remove(); existingRows.delete(id); }
    // Group headings (by date or by member) are plain text and rebuilt every time; the rows below them are reused.
    const groupKey = draft => (byMember ? draft.memberName : draft.date);
    const groupTotals = new Map();
    for (const draft of current) {
      const entry = groupTotals.get(groupKey(draft)) || { items: 0, tickets: 0 };
      entry.items += 1; entry.tickets += draft.quantity;
      groupTotals.set(groupKey(draft), entry);
    }
    let position = 0;
    let lastGroup = null;
    current.forEach(draft => {
      if (groupKey(draft) !== lastGroup) {
        lastGroup = groupKey(draft);
        const totals = groupTotals.get(lastGroup);
        const heading = node('h4', 'lottery-basket-group', (byMember ? lastGroup : formatDate(lastGroup)) + ' · ' + totals.items + ' 項 · ' + totals.tickets + ' 張');
        basketList.insertBefore(heading, basketList.children[position] || null);
        position += 1;
      }
      const index = position;
      position += 1;
      const reused = existingRows.get(draft.id);
      const item = reused || node('div', 'lottery-basket-row');
      const description = reused?.querySelector('.lottery-basket-description') || node('div', 'lottery-basket-description');
      const venueMismatch = comparison.unexpected.some(row =>
        row.date === draft.date && Number(row.part) === Number(draft.sectionNumber)
        && normalizeMemberName(row.memberName) === normalizeMemberName(draft.memberName)
        && normalizeReceiptPrivilege(row.privilege) === normalizeReceiptPrivilege(draft.privilege)
        && normalizeMemberName(row.venue) !== normalizeMemberName(draft.venue));
      // The group heading already names the date (or the member), so the row only carries the other half.
      const caption = node('span', '', (byMember ? formatDate(draft.date) + ' · 第' + draft.sectionNumber + '部' : '第' + draft.sectionNumber + '部 · ' + draft.memberName)
        + (draft.privilege ? ' · ' + draft.privilege : '')
        + (venueMismatch ? ' · ' + draft.venue : ''));
      const check = comparison.items.find(row => row.draftId === draft.id);
      const label = check?.status === 'unchecked'
        ? '尚未核對'
        : '已送 ' + check.submitted + ' / ' + check.planned + ' 張'
          + ' · 尚缺 ' + check.missing + ' 張'
          + (check.extra ? ' · 多送 ' + check.extra + ' 張' : '')
          + (check.submittedSplits ? ' · ' + check.submittedSplits + ' 筆申込' : '')
          + (check.status === 'matched' ? ' · 符合' : '');
      description.replaceChildren(caption, node('small', 'lottery-receipt-indicator lottery-receipt-' + (check?.status || 'unchecked'), label));
      if (reused) {
        const box = reused.querySelector('.lottery-quantity');
        if (box && document.activeElement !== box) box.value = String(draft.quantity);
      } else {
        const qty = node('input', 'lottery-quantity');
        qty.type = 'number';
        qty.min = '1';
        qty.max = '100000';
        qty.value = String(draft.quantity);
        qty.setAttribute('aria-label', draft.memberName + ' 預計申請張數');
        qty.dataset.lotteryDraftQuantity = draft.id;
        const remove = button('移除', 'remove-draft');
        remove.dataset.lotteryDraftId = draft.id;
        item.dataset.lotteryDraftId = draft.id;
        item.append(description, qty, remove);
      }
      if (basketList.children[index] !== item) basketList.insertBefore(item, basketList.children[index] || null);
    });
    if (comparison.unexpected.length) {
      receiptExtras.append(node('strong', '', '計畫外申込 · ' + comparison.unexpected.length + ' 項'));
      for (const row of comparison.unexpected) {
        receiptExtras.append(node('p', '', formatDate(row.date) + ' · 第' + row.part + '部 · '
          + row.memberName + (row.privilege ? ' · ' + row.privilege : '') + ' · ' + row.venue
          + ' · 已送 ' + row.quantity + ' 張'));
      }
    }
  }

  function buildDays() {
    const holdings = getHoldings?.() || [];
    // This planning page intentionally never reads pre-draw applications.
    return groupLotteryDays(rows, holdings, [], drafts, slug, memberIds());
  }
  function makeSaleItem(row) {
    const id = lotterySlotKey(row, slug);
    const draft = drafts.find(d => d.id === id);
    const qty = draft?.quantity || 0;
    const available = isPlannable(row);
    const card = node('div', 'lottery-row');
    card.dataset.lotterySlot = id;
    const info = node('div', 'lottery-sale-item-info');
    info.append(node('strong', '', row.memberName),
      node('small', '', sessionLabel(row)));
    const badge = node('span', 'sales-badge sales-badge-' + (STATUS_TEXT[row.status] ? row.status : 'unknown'),
      STATUS_TEXT[row.status] || '未知');
    const controls = node('div', 'lottery-qty-stepper');
    const minus = button('−', 'minus', 'lottery-step');
    minus.dataset.lotterySlot = id;
    minus.disabled = !draftsReady || !qty;
    minus.setAttribute('aria-label', row.memberName + ' 減少預計張數');
    const amount = node('span', 'lottery-step-number', String(qty));
    const plus = button('+', 'plus', 'lottery-step lottery-step-add');
    plus.dataset.lotterySlot = id;
    plus.disabled = !draftsReady || !available;
    plus.setAttribute('aria-label', row.memberName + ' 增加預計張數');
    controls.append(minus, amount, plus);
    card.append(info, badge, controls);
    return card;
  }
  function makeTicketItem(row) {
    const item = node('div', 'lottery-schedule-item');
    const name = node('strong', '', row.member?.name || row.memberName || '成員待確認');
    const detail = node('span', '', '已持券 · ' + numberOf(row));
    item.append(name, detail);
    if (row.benefitDetails?.length) item.append(node('small', '', row.benefitDetails.join(' · ')));
    else if (row.benefit) item.append(node('small', '', row.benefit));
    return item;
  }
  function makeDraftItem(row) {
    const item = node('div', 'lottery-plan-row');
    const name = node('div', 'lottery-plan-info');
    name.append(node('strong', '', row.memberName),
      node('small', '', sessionLabel(row)));
    const controls = node('div', 'lottery-qty-stepper');
    const minus = button('−', 'minus', 'lottery-step');
    minus.dataset.lotterySlot = row.id;
    minus.disabled = !draftsReady;
    const quantity = node('strong', 'lottery-step-number', String(row.quantity));
    const plus = button('+', 'plus', 'lottery-step lottery-step-add');
    plus.dataset.lotterySlot = row.id;
    const original = rows.find(r => lotterySlotKey(r, slug) === row.id);
    plus.disabled = !draftsReady || !isPlannable(original);
    controls.append(minus, quantity, plus);
    item.append(name, controls);
    return item;
  }
  function makePartPanel(part, shownSales = MAX_SALES_PER_PART) {
    const section = node('section', 'lottery-part-panel');
    section.dataset.lotteryPartKey = part.key;
    const heading = node('div', 'lottery-part-heading');
    heading.append(node('h4', '', '第 ' + part.part + ' 部'),
      node('span', '', [part.venue || '場地待確認', formatPartTiming(part.sales)].filter(Boolean).join(' · ')));
    section.append(heading);
    const trio = node('div', 'lottery-triptych');

    const sales = node('div', 'lottery-column lottery-col-sales');
    const saleHeading = node('div', 'lottery-column-heading');
    saleHeading.append(node('strong', '', '現在販售'),
      node('small', '', part.sales.filter(isPlannable).length + ' 項可抽'));
    sales.append(saleHeading);
    if (!part.sales.length) sales.append(node('p', 'lottery-column-empty', '所選成員在本部沒有販售項目'));
    for (const row of part.sales.slice(0, shownSales)) sales.append(makeSaleItem(row));
    if (part.sales.length > shownSales) {
      const more = button('顯示其餘 ' + (part.sales.length - shownSales) + ' 項', 'more-sales', 'sub-button');
      more.dataset.lotteryPartKey = part.key;
      sales.append(more);
    }

    const schedule = node('div', 'lottery-column lottery-col-schedule');
    const heldSummary = summarizeHeldTickets(part.held);
    const scheduleHeading = node('div', 'lottery-column-heading');
    scheduleHeading.append(node('strong', '', '目前行程'),
      node('small', '', heldSummary.length + ' 項'));
    schedule.append(scheduleHeading);
    if (!part.held.length) {
      schedule.append(node('p', 'lottery-column-empty', '這部目前尚未安排'));
    }
    for (const lot of heldSummary) schedule.append(makeTicketItem(lot));

    const planned = node('div', 'lottery-column lottery-col-plan');
    const planHeading = node('div', 'lottery-column-heading');
    planHeading.append(node('strong', '', '預計抽選'),
      node('small', '', part.drafts.reduce((sum, r) => sum + r.quantity, 0) + ' 張'));
    planned.append(planHeading);
    if (!part.drafts.length) planned.append(node('p', 'lottery-column-empty', '從販售欄按 + 開始安排'));
    for (const row of part.drafts) planned.append(makeDraftItem(row));
    trio.append(sales, schedule, planned);
    section.append(trio);
    return section;
  }

  function renderDayBody(day, body) {
    body.replaceChildren();
    const mobile = window.innerWidth <= MOBILE_BREAKPOINT;
    if (!day.parts.length) return;
    let selectedKey = chosenParts.get(day.date);
    if (!day.parts.some(p => p.key === selectedKey)) {
      selectedKey = day.parts[0].key;
      chosenParts.set(day.date, selectedKey);
    }

    const partNav = node('nav', 'lottery-mobile-parts');
    partNav.setAttribute('aria-label', formatDate(day.date) + ' 選擇部別');
    for (const part of day.parts) {
      const choice = button(String(part.part) + ' 部', 'choose-part', 'lottery-part-pill');
      choice.dataset.lotteryDate = day.date;
      choice.dataset.lotteryPartKey = part.key;
      choice.setAttribute('aria-pressed', String(part.key === selectedKey));
      if (part.drafts.length) choice.append(node('small', '', String(part.drafts.length)));
      partNav.append(choice);
    }
    body.append(partNav);

    if (!mobile) {
      const headers = node('div', 'lottery-desktop-column-headings');
      for (const title of ['現在販售情況', '目前行程', '預計抽選']) headers.append(node('strong', '', title));
      body.append(headers);
    }
    const limit = mobile ? 1 : (partLimits.get(day.date) || DESKTOP_PART_BATCH);
    const parts = mobile
      ? day.parts.filter(p => p.key === selectedKey)
      : day.parts.slice(0, limit);
    for (const part of parts) body.append(makePartPanel(part, expandedCounts.get(part.key) || MAX_SALES_PER_PART));
    if (!mobile && day.parts.length > limit) {
      const more = button('顯示另外 ' + (day.parts.length - limit) + ' 個部別', 'more-parts', 'sub-button lottery-more-parts');
      more.dataset.lotteryDate = day.date;
      body.append(more);
    }
  }
  function drawDateOptions() {
    allDates = [...new Set(rows.map(r => r.date).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)))].sort();
    // A failed or empty load has no dates: keep the previous (or still-unset) selection instead of emptying it.
    if (allDates.length) {
      if (selectedDates === null) selectedDates = new Set(allDates); // Default all without persisting a preference.
      else selectedDates = new Set([...selectedDates].filter(d => allDates.includes(d)));
    }
    dateBadge.textContent = (selectedDates ? selectedDates.size : 0) + ' / ' + allDates.length + ' 天';
    dateList.replaceChildren();
    // Small caption under each date: online talk event and/or an in-person venue.
    const kindsByDate = new Map();
    for (const row of rows) {
      if (!kindsByDate.has(row.date)) kindsByDate.set(row.date, new Set());
      const venue = String(row.venue || '').trim();
      // Online talk events share one label; in-person days show the real venue name.
      kindsByDate.get(row.date).add(/オンライン|online/i.test(venue) ? 'オンラインお話し会' : (venue || '会場'));
    }
    for (const date of allDates) {
      const label = node('label', 'lottery-member lottery-date-option');
      const check = node('input');
      check.type = 'checkbox';
      check.dataset.lotteryDateChoice = date;
      check.value = date;
      check.checked = selectedDates.has(date);
      const text = node('span', '', date.slice(0, 4) + '/' + formatDate(date));
      const kinds = [...(kindsByDate.get(date) || [])].sort((a, b) => (a === 'オンラインお話し会' ? -1 : 1) - (b === 'オンラインお話し会' ? -1 : 1));
      if (kinds.length) text.append(node('small', 'lottery-date-kind', kinds.join(' / ')));
      label.append(check, text);
      dateList.append(label);
    }
    if (!allDates.length) dateList.append(node('p', 'lottery-help', '沒有可選的官方活動日期。'));
  }
  function drawBoard() {
    const allDays = buildDays();
    currentDays = allDays.filter(day => selectedDates?.has(day.date));
    const visibleSales = rows.filter(r => selected?.has(String(r.memberId)) && selectedDates?.has(r.date));
    const available = visibleSales.filter(isPlannable).length;
    const totalPlanned = drafts.filter(d => d.eventSlug === slug && selectedDates?.has(d.date)).length;
    metrics.textContent = currentDays.length + ' 個日期 · ' + available + ' 個可申請商品 · ' + totalPlanned + ' 個草稿項目';
    rowList.replaceChildren();
    if (!rows.length) {
      rowList.append(node('p', 'lottery-column-empty', '尚無可用販售資料；原本的抽選草稿會保留。'));
      return;
    }
    if (!currentDays.length) {
      rowList.append(node('p', 'lottery-column-empty', !selectedDates?.size
        ? '尚未勾選日期。請展開「選擇日期」勾選想看的日期。'
        : !selected?.size
          ? '尚未勾選成員。可打開上方篩選器挑選想抽的人。'
          : '所選日期與成員目前沒有可顯示的部別。'));
      return;
    }
    for (const day of currentDays) {
      const details = node('details', 'lottery-day');
      details.dataset.lotteryDate = day.date;
      details.open = openedDays.has(day.date);
      const summary = node('summary', 'lottery-day-summary');
      const heading = node('span', 'lottery-day-title');
      heading.append(node('strong', '', formatDate(day.date)));
      if (day.venues.length) heading.append(node('span', 'lottery-day-venue', day.venues.join(' / ')));
      const counters = node('span', 'lottery-day-counts');
      counters.append(node('small', 'lottery-count-available', '可抽 ' + day.saleAvailable),
        node('small', '', '已排 ' + day.heldCount),
        node('small', 'lottery-count-draft', '草稿 ' + day.draftCount));
      summary.append(heading, counters);
      const body = node('div', 'lottery-day-body');
      if (details.open) renderDayBody(day, body);
      details.append(summary, body);
      rowList.append(details);
    }
  }
  function redraw() {
    drawMembers();
    drawBoard();
    renderBasket();
  }

  // Updating a draft must not destroy every expanded date and the stepper being clicked.
  // Full rebuilds are still used for actual sales/filter/revision changes.
  function refreshDraftBoard() {
    const days = buildDays();
    currentDays = days.filter(day => selectedDates?.has(day.date));
    const available = rows.filter(r => selected?.has(String(r.memberId)) && selectedDates?.has(r.date) && isPlannable(r)).length;
    const totalPlanned = drafts.filter(d => d.eventSlug === slug && selectedDates?.has(d.date)).length;
    metrics.textContent = currentDays.length + ' 個日期 · ' + available + ' 個可申請商品 · ' + totalPlanned + ' 個草稿項目';

    for (const day of currentDays) {
      const details = [...rowList.children].find(el => el.dataset.lotteryDate === day.date);
      if (!details) { drawBoard(); break; }
      const count = details.querySelector('.lottery-count-draft');
      if (count) count.textContent = '草稿 ' + day.draftCount;

      for (const pill of details.querySelectorAll('[data-lottery-action="choose-part"]')) {
        const part = day.parts.find(p => p.key === pill.dataset.lotteryPartKey);
        if (!part) continue;
        let badge = pill.querySelector('small');
        if (part.drafts.length) {
          if (!badge) { badge = node('small'); pill.append(badge); }
          badge.textContent = String(part.drafts.length);
        } else badge?.remove();
      }

      for (const panel of details.querySelectorAll('.lottery-part-panel')) {
        const part = day.parts.find(p => p.key === panel.dataset.lotteryPartKey);
        if (!part) { drawBoard(); break; }
        for (const card of panel.querySelectorAll('.lottery-row[data-lottery-slot]')) {
          const id = card.dataset.lotterySlot;
          const quantity = drafts.find(d => d.id === id)?.quantity || 0;
          const number = card.querySelector('.lottery-step-number');
          if (number) number.textContent = String(quantity);
          const minus = card.querySelector('[data-lottery-action="minus"]');
          if (minus) minus.disabled = !draftsReady || !quantity;
          const plus = card.querySelector('[data-lottery-action="plus"]');
          const sale = part.sales.find(row => lotterySlotKey(row, slug) === id);
          if (plus) plus.disabled = !draftsReady || !isPlannable(sale);
        }

        const planned = panel.querySelector('.lottery-col-plan');
        if (!planned) continue;
        const sum = planned.querySelector('.lottery-column-heading small');
        if (sum) sum.textContent = part.drafts.reduce((n, d) => n + d.quantity, 0) + ' 張';
        const previous = new Map([...planned.querySelectorAll('.lottery-plan-row')].map(el => [
          el.querySelector('[data-lottery-slot]')?.dataset.lotterySlot, el,
        ]));
        planned.querySelectorAll('.lottery-column-empty').forEach(el => el.remove());
        for (const draft of part.drafts) {
          let item = previous.get(draft.id);
          if (item) {
            previous.delete(draft.id);
            const number = item.querySelector('.lottery-step-number');
            if (number) number.textContent = String(draft.quantity);
            const plus = item.querySelector('[data-lottery-action="plus"]');
            const sale = rows.find(row => lotterySlotKey(row, slug) === draft.id);
            if (plus) plus.disabled = !draftsReady || !isPlannable(sale);
            const minus = item.querySelector('[data-lottery-action="minus"]');
            if (minus) minus.disabled = !draftsReady;
          } else item = makeDraftItem(draft);
          planned.append(item);
        }
        for (const stale of previous.values()) stale.remove();
        if (!part.drafts.length) planned.append(node('p', 'lottery-column-empty', '從販售欄按 + 開始安排'));
      }
    }
    renderBasket();
  }

  const queuedStepperClicks = [];
  // A queued click can become invalid (for example, three minuses from one ticket).
  // Skip invalid operations and continue draining instead of leaving stale clicks
  // to unexpectedly run after some unrelated future interaction.
  function replayQueuedStepperClick() {
    if (saving || resyncing || cloudBusy) return;
    if (!draftsReady || needsReload) { queuedStepperClicks.length = 0; return; }
    while (queuedStepperClicks.length) {
      const queued = queuedStepperClicks.shift();
      if (queued.slug !== slug) continue;
      if (queued.remove) {
        if (!drafts.some(d => d.id === queued.id)) continue;
        void persistDrafts(drafts.filter(d => d.id !== queued.id));
        return;
      }
      const current = drafts.find(d => d.id === queued.id);
      if (queued.amount < 0 && !current) continue;
      if (queued.amount > 0) {
        const sale = rows.find(r => lotterySlotKey(r, slug) === queued.id);
        if (!sale || !isPlannable(sale) || (current?.quantity || 0) >= 100_000) continue;
      }
      void modifySlot(queued.id, queued.amount, queued.retry || 0);
      return;
    }
  }
  async function persistDrafts(next, { retryConflict = false, previous = null, cloud = false } = {}) {
    // While a cloud copy runs, local edits wait (the upload/download works on one fixed list of drafts).
    if (saving || resyncing || (cloudBusy && !cloud)) return false;
    // Never write a list built on top of drafts that could not be read: it would replace everything stored.
    if (!draftsReady) { flash('草稿尚未成功讀取，為避免覆蓋已存草稿，請重新整理頁面後再操作。', true); return false; }
    if (needsReload) { flash('資料同步失敗，請重新整理頁面後再繼續編輯草稿。', true); return false; }
    saving = true;
    let savedRevision = null;
    let stored = false;
    let conflict = false;
    let benign = false;
    try {
      const saved = await saveLotteryDrafts(getDb(), next, getSnapshot().revision);
      savedRevision = saved.revision;
      drafts = next;
      stored = true;
      // The draft IS stored; a failed shared refresh must not be reported as a failed save.
      try { await onSaved?.(); } catch { needsReload = true; }
      flash(needsReload ? '草稿已儲存，但資料同步失敗；請重新整理頁面後再繼續編輯。' : '抽選草稿已儲存於本機。', needsReload);
      // The finally block redraws once after revision reconciliation.
      // Rebuilding the date/part controls twice can swallow a real pointer click.
    } catch (error) {
      if (error?.code === 'REVISION_CONFLICT') {
        // A backup restore can replace both drafts and receipt checks in the
        // same IndexedDB settings store. Never refresh only drafts and then
        // let a stale receipt list overwrite the restored checks.
        // Cloud sync also commits to IndexedDB, so this happens in normal use while signed in. The page keeps
        // working (writes stay blocked by `saving`/`resyncing`) and the caller may repeat its tap on the new revision.
        conflict = true;
        if (previous && drafts === next) drafts = previous;
        const before = JSON.stringify([drafts, allReceiptChecks]);   // the optimistic value is gone; the re-read below compares against what was stored
        try { await onSaved?.(); } catch { needsReload = true; }
        if (!needsReload && getSnapshot()?.revision != null) {
          const revision = getSnapshot().revision;
          lastSyncedRevision = revision;
          await synchronizePlannerState(revision);
        }
        // Only the revision moved (cloud sync): safe to repeat the tap. Real changes still ask the user to check.
        benign = !needsReload && draftsReady && JSON.stringify([drafts, allReceiptChecks]) === before;
      }
      if (!(benign && retryConflict)) {
        flash(conflict
          ? '其他分頁已修改資料，已重新載入草稿與申込核對紀錄，請檢查後再操作。'
          : error?.message || '無法儲存草稿。', true);
      }
    } finally {
      saving = false;
      await reconcileAfterSave(savedRevision);
      if ((savedRevision !== null || conflict) && !needsReload && draftsReady) refreshDraftBoard();
      else redraw();
      // Replay valid clicks one by one against the just-committed revision.
      replayQueuedStepperClick();
    }
    return stored ? true : (benign && retryConflict ? 'conflict' : false);
  }
  function syncClearButtons(count = drafts.filter(d => d.eventSlug === slug).length) {
    for (const el of shell.querySelectorAll('.lottery-clear-drafts')) el.disabled = cloudBusy || !count;
  }
  async function clearDrafts() {
    const count = drafts.filter(d => d.eventSlug === slug).length;
    if (!count) return;
    if (saving || resyncing) { flash('草稿正在儲存或同步，請稍後再按一次清空。', true); return; }
    if (!window.confirm('清空這個活動的全部 ' + count + ' 筆抽選草稿？此動作無法復原（已存到雲端的備份不受影響）。')) return;
    await persistDrafts(drafts.filter(d => d.eventSlug !== slug));
  }
  async function copyDraftsWithCloud(upload) {
    if (cloudBusy) return;
    const cloud = getDraftBackup();
    if (!cloud) { flash('請先登入帳號，才能把草稿存到雲端或從雲端載入。', true); return; }
    if (!draftsReady || needsReload || saving || resyncing) { flash('草稿正在儲存或同步，請稍後再試。', true); return; }
    if (!upload && !window.confirm('用雲端的草稿取代這台裝置目前的全部抽選草稿？')) return;
    cloudBusy = true;
    for (const el of draftActionButtons()) el.disabled = true;
    flash(upload ? '正在把草稿存到雲端…' : '正在從雲端載入草稿…');
    try {
      if (upload) {
        const sent = drafts;
        const result = await cloud.upload(sent);
        flash('草稿已存到雲端（' + sent.length + ' 筆' + (result.removed ? '，移除雲端 ' + result.removed + ' 筆舊草稿' : '') + '）。');
      } else {
        const { drafts: remote, skipped, exists } = await cloud.download();
        // Never saved: keep the local drafts. A saved empty backup is a real backup: it replaces them (the user confirmed that).
        if (!remote.length && !exists) { flash('雲端還沒有草稿備份，這台裝置的草稿沒有變動。', true); return; }
        if (!(await persistDrafts(remote, { cloud: true }))) { flash('無法儲存雲端草稿，這台裝置的草稿沒有變動。', true); return; }
        redraw();
        flash((remote.length ? '已從雲端載入 ' + remote.length + ' 筆草稿' : '雲端的草稿備份是空的，已清空這台裝置的草稿') + (skipped ? '（略過 ' + skipped + ' 筆無法使用的資料）' : '') + '。');
      }
    } catch (error) {
      flash((upload ? '存到雲端失敗：' : '從雲端載入失敗：') + (error?.message || '請稍後再試'), true);
    } finally {
      cloudBusy = false;
      for (const el of draftActionButtons()) el.disabled = false;
      syncClearButtons();
      replayQueuedStepperClick();   // taps made while the cloud copy ran
    }
  }
  async function modifySlot(id, amount, retry = 0) {
    const row = rows.find(r => lotterySlotKey(r, slug) === id);
    const current = drafts.find(d => d.id === id);
    if (amount > 0 && (!row || !isPlannable(row))) return;
    if (amount < 0 && !current) return;
    const nextQuantity = (current?.quantity || 0) + amount;
    if (nextQuantity > 100_000) { flash('單項申請張數已達上限。', true); return; }
    const next = drafts.filter(d => d.id !== id);
    if (nextQuantity > 0) next.push(current
      ? { ...current, quantity: nextQuantity }
      : {
        id, eventSlug: slug, date: row.date, venue: row.venue,
        placeId: row.placeId, memberId: row.memberId,
        memberName: row.memberName, sectionNumber: row.sectionNumber,
        privilege: row.privilege, quantity: 1,
      });
    // Show the new quantity at once; the save and shared reload can take a moment. Undone if nothing was stored.
    const previous = drafts;
    drafts = next;
    refreshDraftBoard();
    const stored = await persistDrafts(next, { retryConflict: retry < 2, previous });
    if (stored === 'conflict') {
      // The tap is repeated against the freshly read drafts instead of being lost behind a disabled button.
      queuedStepperClicks.unshift({ id, amount, slug, retry: retry + 1 });
      if (drafts === next) { drafts = previous; refreshDraftBoard(); }
      replayQueuedStepperClick();
    } else if (!stored && drafts === next) { drafts = previous; refreshDraftBoard(); }
  }
  /** Put a sales snapshot (live or cached) on screen. Returns true when the visible data actually changed. */
  function applySales(result) {
    const nextRows = mapSalesRows(result);
    const nextMembers = (result.data?.members || []).map(m => ({
      id: String(m.member_id), name: m.member_name,
    })).filter(m => m.name).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    const changed = JSON.stringify(nextRows) !== JSON.stringify(rows) || JSON.stringify(nextMembers) !== JSON.stringify(members);
    rows = nextRows;
    members = nextMembers;
    if (selected === null) selected = new Set(members.map(m => m.id));
    flash(result.status === 'fresh'
      ? '官方資料更新時間：' + formatUpdate(result.fetchedAt)
      : (result.error || '資料暫時無法更新') + ' · 更新時間：' + formatUpdate(result.fetchedAt),
    result.status === 'unavailable');
    return changed;
  }
  // `silent`: cached content is already on screen, so the update runs without a loading message and the board is only
  // redrawn if the official data really changed.
  async function refresh(force = false, { silent = false } = {}) {
    if (!slug) return;
    if (loading) { if (slug !== loadingSlug) rerunRefresh = true; return; }
    loading = true;
    const requestSlug = slug;
    loadingSlug = slug;
    refreshButton.disabled = true;
    if (!silent) flash('正在讀取官方販售資料…');
    try {
      const result = await loadSales(slug, undefined, undefined, { force });
      // All visitors, including Preview, read sales only via the same-origin
      // Pages Function backed by the deployed publication. Never fetch a
      // statically routed snapshot directly from the browser.
      if (requestSlug !== slug) return; // a response for the previous event must never render under the new one
      if (silent && rows.length && (!result?.data || result.status === 'unavailable')) {
        flash('暫時無法更新官方資料，以下是先前取得的資料。', false);
        return;
      }
      const changed = applySales(result);
      if (!silent || changed) { drawDateOptions(); redraw(); }
    } catch {
      if (requestSlug !== slug) return;
      if (silent && rows.length) { flash('暫時無法更新官方資料，以下是先前取得的資料。', false); return; }
      rows = []; members = [];
      drawDateOptions();
      flash('無法讀取官方販售資料。草稿保留，請稍後重試。', true);
      redraw();
    } finally {
      loading = false;
      refreshButton.disabled = false;
      if (rerunRefresh) { rerunRefresh = false; refresh(); }
    }
  }

  eventSelect.addEventListener('change', () => {
    slug = eventSelect.value;
    selected = prefRead(slug);
    selectedDates = datePrefRead(slug);
    // The previous event's sales must not stay clickable under the new event while its data loads
    // (a '+' would save a draft tagged with the new event but holding the old event's date/venue/member).
    rows = []; members = [];
    allDates = [];
    receiptChecks = [];
    allReceiptChecks = [];
    selectedReceiptRound = null;
    receiptError = null;
    receiptRoundField.hidden = true;
    receiptsReady = false;
    receiptInput.value = '';
    receiptMessage.textContent = '';
    if (!draftsReady) void synchronizePlannerState(getSnapshot()?.revision);
    else void loadReceiptsForEvent();
    openedDays.clear();
    chosenParts.clear();
    expandedCounts.clear();
    partLimits.clear();
    drawDateOptions();
    redraw();
    refresh();
  });
  refreshButton.addEventListener('click', () => refresh(true));
  dateList.addEventListener('change', event => {
    const checkbox = event.target.closest('[data-lottery-date-choice]');
    if (!checkbox) return;
    if (checkbox.checked) {
      selectedDates.add(checkbox.value);
      openedDays.add(checkbox.value);
    } else {
      selectedDates.delete(checkbox.value);
      openedDays.delete(checkbox.value);
    }
    datePrefSave(slug, selectedDates);
    drawDateOptions();
    drawBoard();
  });
  memberSearch.addEventListener('input', () => { searchLimit = MAX_MEMBER_OPTIONS; drawMembers(); });
  memberList.addEventListener('change', event => {
    const check = event.target.closest('[data-lottery-member]');
    if (!check) return;
    if (check.checked) selected.add(check.value);
    else selected.delete(check.value);
    prefSave(slug, selected);
    openedDays.clear();
    drawMembers();
    drawBoard();
  });
  rowList.addEventListener('toggle', event => {
    const details = event.target;
    if (!details.matches?.('details.lottery-day') || !details.isConnected) return;
    const body = details.querySelector('.lottery-day-body');
    if (details.open) {
      openedDays.add(details.dataset.lotteryDate);
      // Setting .open while rebuilding an expanded day queues a native toggle event.
      // The body was already rendered: replacing it again between pointerdown and
      // click discards the tapped +/- button, so the first tap appears ignored.
      if (body && !body.hasChildNodes()) {
        const day = currentDays.find(d => d.date === details.dataset.lotteryDate);
        if (day) renderDayBody(day, body);
      }
    } else {
      openedDays.delete(details.dataset.lotteryDate);
      if (body?.hasChildNodes()) body.replaceChildren();
    }
  }, true);
  basketSort.addEventListener('change', () => {
    basketMode = basketSort.value === 'member' ? 'member' : 'date';
    basketModeSave(basketMode);
    renderBasket();
  });
  basketList.addEventListener('change', async event => {
    const input = event.target.closest('[data-lottery-draft-quantity]');
    if (!input) return;
    if (cloudBusy) { flash('雲端作業進行中，請稍後再修改張數。', true); renderBasket(); return; }
    const quantity = Number(input.value);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100_000) {
      flash('張數只能輸入 1～100000 的整數。', true); renderBasket(); return;
    }
    await persistDrafts(drafts.map(d => d.id === input.dataset.lotteryDraftQuantity ? { ...d, quantity } : d));
  });
  shell.addEventListener('click', async event => {
    const clicked = event.target.closest('[data-lottery-action]');
    if (!clicked) return;
    const action = clicked.dataset.lotteryAction;
    if (action === 'refresh') return;
    if (action === 'show-basket') { scrollToElement(basket); return; }
    if (action === 'check-receipt') { await checkPastedReceipt(); return; }
    if (action === 'clear-receipts') {
      if (receiptsBusy || needsReload || (!receiptError && (!receiptsReady || !receiptChecks.length))) return;
      const message = receiptError
        ? '核對紀錄格式錯誤。確定清除目前活動的所有核對紀錄來修復？建議先匯出備份。草稿不受影響。'
        : '清除 ' + selectedReceiptRound + ' 的核對紀錄？其他輪次與抽選草稿會保留。';
      if (!window.confirm(message)) return;
      await persistReceiptChecks([], '已清除指定核對紀錄，預計抽選草稿未變動。');
      return;
    }
    if (action === 'select-all-dates' || action === 'clear-all-dates') {
      selectedDates = action === 'select-all-dates' ? new Set(allDates) : new Set();
      datePrefSave(slug, selectedDates);
      if (action === 'clear-all-dates') openedDays.clear();
      drawDateOptions();
      drawBoard();
      return;
    }
    if (action === 'more-members') { searchLimit += MAX_MEMBER_OPTIONS; drawMembers(); return; }
    if (action === 'toggle-new') onlyNew = !onlyNew;
    if (action === 'select-all') selected = new Set(members.map(m => m.id));
    if (action === 'clear-all') selected = new Set();
    if (action === 'select-existing') {
      const old = pastMemberNames();
      selected = new Set(members.filter(m => old.has(normalizeMemberName(m.name))).map(m => m.id));
    }
    if (['select-all', 'clear-all', 'select-existing', 'toggle-new'].includes(action)) {
      prefSave(slug, selected);
      openedDays.clear();
      redraw(); return;
    }
    if (action === 'choose-part') {
      const left = clicked.closest('.lottery-mobile-parts')?.scrollLeft || 0;
      chosenParts.set(clicked.dataset.lotteryDate, clicked.dataset.lotteryPartKey);
      const details = clicked.closest('.lottery-day');
      const day = currentDays.find(d => d.date === clicked.dataset.lotteryDate);
      if (details && day) {
        const body = details.querySelector('.lottery-day-body');
        renderDayBody(day, body);
        const nav = body.querySelector('.lottery-mobile-parts');
        if (nav) nav.scrollLeft = left;
      }
      return;
    }
    if (action === 'more-parts') {
      const date = clicked.dataset.lotteryDate;
      partLimits.set(date, (partLimits.get(date) || DESKTOP_PART_BATCH) + DESKTOP_PART_BATCH);
      const details = clicked.closest('.lottery-day');
      const day = currentDays.find(d => d.date === date);
      if (details && day) renderDayBody(day, details.querySelector('.lottery-day-body'));
      return;
    }
    if (action === 'more-sales') {
      const key = clicked.dataset.lotteryPartKey;
      expandedCounts.set(key, (expandedCounts.get(key) || MAX_SALES_PER_PART) + MAX_SALES_PER_PART);
      const details = clicked.closest('.lottery-day');
      const day = currentDays.find(d => d.date === details?.dataset.lotteryDate);
      if (details && day) renderDayBody(day, details.querySelector('.lottery-day-body'));
      return;
    }
    if (action === 'plus' || action === 'minus') {
      const id = clicked.dataset.lotterySlot;
      const amount = action === 'plus' ? 1 : -1;
      if (saving || resyncing || cloudBusy) {
        queuedStepperClicks.push({ id, amount, slug });
        // Visible feedback while the earlier save finishes; the redraw after that save shows the stored value.
        const number = clicked.closest('.lottery-qty-stepper')?.querySelector('.lottery-step-number');
        if (number) number.textContent = String(Math.max(0, (parseInt(number.textContent, 10) || 0) + amount));
      }
      else await modifySlot(id, amount);
      return;
    }
    if (action === 'clear-drafts') { await clearDrafts(); return; }
    if (action === 'draft-cloud-upload' || action === 'draft-cloud-download') { await copyDraftsWithCloud(action === 'draft-cloud-upload'); return; }
    if (action === 'remove-draft') {
      const id = clicked.dataset.lotteryDraftId;
      // A save that is still running (for example the quantity box that just lost focus) must not swallow this click.
      if (saving || resyncing || cloudBusy) queuedStepperClicks.push({ id, remove: true, slug });
      else await persistDrafts(drafts.filter(d => d.id !== id));
      return;
    }
  });

  let lastMobile = window.innerWidth <= MOBILE_BREAKPOINT;
  const resize = () => {
    if (!loaded) return;
    const mobile = window.innerWidth <= MOBILE_BREAKPOINT;
    if (mobile !== lastMobile) { lastMobile = mobile; drawBoard(); }
  };
  window.addEventListener('resize', resize);

  receiptRoundSelect.addEventListener('change', () => {
    if (!receiptsReady || receiptsBusy || needsReload) return;
    adoptReceipts(allReceiptChecks, receiptRoundSelect.value);
    receiptMessage.textContent = '';
    renderBasket();
  });

  async function loadReceiptsForEvent() {
    const requestSlug = slug;
    const version = ++receiptLoadVersion;
    receiptsReady = false;
    try {
      const state = await loadLotteryPlannerState(getDb(), requestSlug);
      if (version !== receiptLoadVersion || requestSlug !== slug) return;
      if (state.revision !== getSnapshot()?.revision) {
        // Never bless rows read at a different revision. The usual reload path will retry.
        await onSaved?.();
        if (version === receiptLoadVersion && requestSlug === slug) await synchronizePlannerState(getSnapshot()?.revision);
        return;
      }
      if (state.receiptError) receiptLoadFailed(state.receiptError);
      else { adoptReceipts(state.allReceipts); receiptMessage.textContent = ''; }
    } catch (error) {
      if (version !== receiptLoadVersion || requestSlug !== slug) return;
      receiptLoadFailed(error?.message || '無法讀取核對紀錄');
    }
    renderBasket();
  }

  async function persistReceiptChecks(next, feedback) {
    const recovering = !!receiptError && !receiptsReady && next.length === 0;
    if (receiptsBusy || (!receiptsReady && !recovering) || needsReload || !getSnapshot()) return;
    receiptsBusy = true;
    let savedRevision = null;
    receiptCheckButton.disabled = true;
    receiptClearButton.disabled = true;
    try {
      const round = selectedReceiptRound;
      const saved = recovering
        ? await clearInvalidLotteryReceipts(getDb(), slug, getSnapshot().revision)
        : await saveLotteryReceiptChecks(getDb(), slug, next, getSnapshot().revision, round);
      savedRevision = saved.revision;
      adoptReceipts(recovering ? [] : [...allReceiptChecks.filter(item => item.round !== round), ...next]);
      try { await onSaved?.(); } catch { needsReload = true; }
      receiptMessage.textContent = needsReload
        ? '核對紀錄已保存，但資料同步失敗；請重新整理後再操作。'
        : feedback;
      if (!needsReload) receiptInput.value = '';
    } catch (error) {
      if (error?.code === 'REVISION_CONFLICT') {
        // Another tab or a backup restore changed the data: block edits until
        // BOTH drafts and receipt checks are reloaded from the new revision.
        draftsReady = false;
        receiptsReady = false;
        try { await onSaved?.(); } catch { needsReload = true; }
        if (!needsReload && getSnapshot()?.revision != null) {
          const revision = getSnapshot().revision;
          lastSyncedRevision = revision;
          await synchronizePlannerState(revision);
        }
        if (receiptsReady && draftsReady) {
          receiptMessage.textContent = '其他分頁已修改資料，已重新載入草稿與申込核對紀錄，請重新檢查後重試。';
        } else if (needsReload) {
          receiptMessage.textContent = '其他分頁已修改資料，但資料同步失敗；請重新整理後再操作。';
        }
      } else {
        receiptMessage.textContent = error?.message || '無法儲存核對紀錄。';
      }
    } finally {
      receiptsBusy = false;
      await reconcileAfterSave(savedRevision);
      renderBasket();
    }
  }

  async function checkPastedReceipt() {
    if (!receiptsReady || needsReload || receiptsBusy) return;
    const parsed = parseOfficialReceipt(receiptInput.value, rows, slug);
    if (parsed.warnings.length) {
      receiptMessage.textContent = parsed.warnings.join('；');
      return;
    }
    const existingRound = receiptChecks[0]?.round;
    if (existingRound && parsed.receipts.some(receipt => receipt.round !== existingRound)) {
      receiptMessage.textContent = '這份是 ' + parsed.receipts[0].round + '，目前核對的是 ' + existingRound
        + '。請先完成本輪或清除舊核對，不會把不同輪次加在一起。';
      return;
    }
    const notice = parsed.notices?.length ? ' ' + parsed.notices.join(' ') : '';
    const byId = new Map(receiptChecks.map(receipt => [receipt.id, receipt]));
    let added = 0, duplicate = 0;
    for (const receipt of parsed.receipts) {
      const prior = byId.get(receipt.id);
      if (prior) {
        if (JSON.stringify(prior.rows) !== JSON.stringify(receipt.rows)) {
          receiptMessage.textContent = '同一申込番号出現不同明細，已停止核對，請人工確認。';
          return;
        }
        duplicate++;
      } else { byId.set(receipt.id, receipt); added++; }
    }
    if (!added) { receiptMessage.textContent = '這 ' + duplicate + ' 筆申込先前已核對，不會重複計算。' + notice; return; }
    await persistReceiptChecks([...byId.values()], '已新增 ' + added + ' 筆申込'
      + (duplicate ? '（略過重複 ' + duplicate + ' 筆）' : '') + '。差異已更新。' + notice);
  }

  // The read-ahead is revision-bound and reads drafts, receipts and version in ONE transaction.
  // Sales may be cached separately, but stale account data must never be used with a newer revision.
  let preloaded = null;
  let readResult = null;
  let hadCache = false;
  let ensured = false;
  let preloadGeneration = 0;
  let loadRequested = false;
  let loadInFlight = null;
  function preload() {
    if (!getDb()) return Promise.resolve();
    if (!preloaded) {
      const requestSlug = slug;
      const generation = ++preloadGeneration;
      preloaded = (async () => {
        const [stateResult, cached] = await Promise.all([
          loadLotteryPlannerState(getDb(), requestSlug).then(value => ({ value }), error => ({ error })),
          Promise.resolve().then(() => readCached(requestSlug)).catch(() => null),
        ]);
        if (generation === preloadGeneration) readResult = { stateResult, cached, requestSlug };
      })();
    }
    return preloaded;
  }
  function drawInitial() {
    if (loaded || !readResult) return;
    const { stateResult, cached, requestSlug } = readResult;
    // A backup, another tab or Firebase may have committed while the tab was not open.
    // Never accept the OLD data but the NEW revision as if they belonged together.
    if (requestSlug !== slug || (stateResult.value && stateResult.value.revision !== getSnapshot()?.revision)) {
      readResult = null;
      preloaded = null;
      return;
    }
    readResult = null;
    loaded = true;
    if (stateResult.error) {
      draftsReady = receiptsReady = false;
      flash((stateResult.error.message || '抽選資料讀取失敗') + '。已禁止覆寫，請重新整理。', true);
    } else {
      drafts = stateResult.value.drafts;
      draftsReady = true;
      if (stateResult.value.receiptError) receiptLoadFailed(stateResult.value.receiptError);
      else { adoptReceipts(stateResult.value.allReceipts); receiptMessage.textContent = ''; }
      lastSyncedRevision = stateResult.value.revision;
    }
    if (cached?.data && requestSlug === slug) {
      hadCache = true;
      applySales(cached);
      if (stateResult.error) flash((stateResult.error.message || '抽選資料讀取失敗') + '。已禁止覆寫，請重新整理。', true);
      drawDateOptions();
      redraw();
    } else renderBasket();
  }
  function ensureLoaded() {
    loadRequested = true;
    if (loadInFlight) return loadInFlight;
    loadInFlight = loadAfterRevision().finally(() => { loadInFlight = null; });
    return loadInFlight;
  }
  async function loadAfterRevision() {
    if (!getDb()) return;
    // A separate tab can commit before this tab's debounced shared snapshot reload.
    // Refresh the shared snapshot before accepting ANY IDB data, including on signed-out tabs.
    for (let attempt = 0; !loaded && attempt < 3; attempt++) {
      if (!readResult) await preload();
      const idbRevision = readResult?.stateResult?.value?.revision;
      const snapshotRevision = getSnapshot()?.revision;
      if (idbRevision != null && snapshotRevision != null && idbRevision > snapshotRevision) {
        try { await onSaved?.(); } catch { /* fail closed until the next snapshot update */ }
      }
      drawInitial();
      if (!loaded && attempt < 2) await new Promise(resolve => setTimeout(resolve, 75));
    }
    if (!loaded) { flash('資料正在其他分頁更新，等待資料版本同步；不會覆寫原資料。', true); return; }
    if (ensured) return;
    ensured = true;
    // Preview migration removes ONLY the fixed synthetic dataset, never user's edits.
    if (isPreview && draftsReady && receiptsReady) {
      try {
        if (await removeOldPreviewSample(getDb(), slug, getSnapshot().revision)) {
          drafts = []; adoptReceipts([]);
          selected = null; selectedDates = null;
          try {
            localStorage.removeItem(PREF_PREFIX + slug);
            localStorage.removeItem(DATE_PREF_PREFIX + slug);
            localStorage.removeItem('seigan:receipt-preview:seeded:v1');
          } catch {}
          try { await onSaved?.(); } catch { needsReload = true; }
          receiptMessage.textContent = '已清除舊版 Preview 自動建立的假資料，可以使用真實確認信核對。';
        }
      } catch (error) {
        receiptMessage.textContent = '無法自動清除舊版 Preview 假資料：' + (error?.message || '請重新整理');
      }
    }
    if (!needsReload && getSnapshot()?.revision !== lastSyncedRevision) {
      await synchronizePlannerState(getSnapshot()?.revision);
    }
    renderBasket();
    await refresh(false, { silent: hadCache });
  }

  // When onSaved / Firebase reload fires inside a write, defer the snapshot update until the write ends.
  // Do not bless a new snapshot revision with the old in-memory draft or receipt list.
  async function reconcileAfterSave(savedRevision) {
    const current = getSnapshot()?.revision;
    const skipped = queuedSyncRevision;
    queuedSyncRevision = null;
    if (needsReload || savedRevision === null) return;
    if (skipped !== null && skipped !== savedRevision || current !== savedRevision) {
      if (current == null) {
        draftsReady = receiptsReady = false;
        receiptMessage.textContent = '無法確認資料版本，已禁止繼續修改，請重新整理。';
      } else await synchronizePlannerState(current);
    } else lastSyncedRevision = current;
  }

  // An asynchronous stale read cannot re-enable writing. Every result must match the current
  // shared revision AND its own IDB revision, otherwise retry; after repeated races fail closed.
  async function synchronizePlannerState(expectedRevision) {
    const requestSlug = slug;
    const version = ++receiptLoadVersion;
    const quiet = draftsReady && receiptsReady && !needsReload;
    if (quiet) resyncing = true;
    else {
      draftsReady = receiptsReady = false;
      receiptMessage.textContent = '正在同步最新申込核對資料…';
      redraw();
    }
    try {
      await resyncPlannerState(expectedRevision, requestSlug, version, quiet);
    } finally {
      if (version === receiptLoadVersion) {
        resyncing = false;
        replayQueuedStepperClick();
      }
    }
  }
  async function resyncPlannerState(expectedRevision, requestSlug, version, quiet) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const state = await loadLotteryPlannerState(getDb(), requestSlug);
        if (version !== receiptLoadVersion || requestSlug !== slug) return;
        const current = getSnapshot()?.revision;
        if (current == null || state.revision !== current) continue;
        const unchanged = quiet && JSON.stringify(state.drafts) === JSON.stringify(drafts);
        drafts = state.drafts;
        draftsReady = true;
        if (state.receiptError) receiptLoadFailed(state.receiptError);
        else { adoptReceipts(state.allReceipts); receiptMessage.textContent = ''; }
        lastSyncedRevision = current;
        if (unchanged) refreshDraftBoard(); else redraw();
        return;
      } catch (error) {
        if (version !== receiptLoadVersion || requestSlug !== slug) return;
        draftsReady = receiptsReady = false;
        receiptMessage.textContent = '重新讀取抽選資料失敗，已禁止覆寫：' + (error?.message || '請重新整理頁面');
        if (quiet) redraw(); else renderBasket();
        return;
      }
    }
    draftsReady = receiptsReady = false;
    receiptMessage.textContent = '資料版本持續變動，已禁止覆寫；請重新整理頁面。';
    if (quiet) redraw(); else renderBasket();
  }
  function updateFromSnapshot() {
    const revision = getSnapshot()?.revision;
    if (!loaded) {
      // Cancel pending preload so it cannot reinstate records from before this commit.
      ++preloadGeneration;
      preloaded = readResult = null;
      // Rebuild the read-ahead against the just-committed snapshot, without blocking the visible home page.
      void preload().then(() => {
        // A previously attempted tab must recover when reload finally catches up.
        if (loadRequested && !loaded && !loadInFlight) void ensureLoaded();
      });
      return;
    }
    if (saving || receiptsBusy) {
      if (revision != null && revision !== lastSyncedRevision) queuedSyncRevision = revision;
      return;
    }
    if (revision != null && revision !== lastSyncedRevision) {
      void synchronizePlannerState(revision);
      return;
    }
    // Same data revision: a parent app render is not a reason to replace live buttons.
  }
  return { ensureLoaded, preload, prepare: () => preload().then(drawInitial), updateFromSnapshot, refresh: () => refresh(true), revalidate: () => loaded ? refresh(true, { silent: true }) : Promise.resolve() };
}
