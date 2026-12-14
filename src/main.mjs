import { partIdentity, resolveSessionTimes } from './domain/part-identity.mjs';
import { openTicketlyDb, isDbOpen } from './storage/indexeddb.mjs';
import { say as reviewWording } from './services/year-review/wording.mjs';
import { effectiveTicketLot } from './domain/holdings.mjs';
import {
  joinTicketRows,
  loadTicketSnapshot,
  selectScheduleLots,
  softDeleteTicket,
  softDeleteTickets,
  updateTicket,
  applyTicketPatch,
  restoreTicket,
  reverseTransfer,
} from './services/tickets.mjs';
import { getDeleteConfirmationText, renderSchedule } from './ui/schedule.mjs';
import { renderStatistics, updateStatisticsChart, updateStatisticsOverview, createMemberDetailDialog, createMemberDetailInline } from './ui/statistics.mjs';
import { statisticsFor, memoizeForSnapshot } from './services/projection-cache.mjs';
import { createSalesView } from './ui/sales.mjs';
import { createLotteryPlannerView } from './ui/lottery-planner.mjs';
import { createNavDrawer } from './ui/nav-drawer.mjs';
import { createPullToRefresh } from './ui/pull-refresh.mjs';
import { createDataManagementView } from './ui/data-management.mjs';
import { createImportView } from './ui/import.mjs';
import { openTransferDialog } from './ui/transfer-dialog.mjs';
import { transferSourceLotId } from './services/tickets.mjs';
import { initCloud } from './cloud/controller.mjs';
import { loadState } from './cloud/mirror.mjs';
import { loadFirebaseConfig, isStandaloneApp } from './cloud/config.mjs';
import { calculateSpecialWinsForRows, acquisitionFor } from './services/withlive-stats.mjs';
import { specialDrawingForRow } from './domain/withlive-ledger.mjs';
import { renderWinningDetailSection, updateWinningDetailResults, refreshWinningDetailMetrics } from './ui/acquisition-stats.mjs';
import { createPushClient, notificationIntentFromLocation, listenForNotificationClicks } from './push/client.mjs';
import { createNotificationCenter } from './ui/notification-center.mjs';
import { createNotifyPage } from './ui/notify-page.mjs';
import { createAdmin } from './ui/notify-admin.mjs';
import { createPushAccess } from './ui/push-access.mjs';
import { askConfirm } from './ui/sync-dialog.mjs';
import { undoLatestWithLiveUpdate } from './services/withlive-reconcile.mjs';

const mark = name => { try { performance.mark('ticketly:' + name); } catch { /* marks are diagnostics only */ } };
mark('module-start');
const records = document.querySelector('#records-app');
const message = document.querySelector('#app-message');
const scheduleList = document.querySelector('#schedule-list');
const statisticsRoot = document.querySelector('#statistics-root');
const salesRoot = document.querySelector('#sales-root');
const lotteryRoot = document.querySelector('#lottery-root');
const dataRoot = document.querySelector('#data-management-root');
const importRoot = document.querySelector('#import-root');
const tabs = [...document.querySelectorAll('.app-tabs [data-app-tab]')];
const panels = [...document.querySelectorAll('[data-app-panel]')];
const salesView = createSalesView(salesRoot);
const lotteryView = createLotteryPlannerView(lotteryRoot, {
  getDb: () => app.db,
  getSnapshot: () => app.snapshot,
  getHoldings: () => app.holdings?.rows || [],
  onSaved: () => reload(),
  getDraftBackup: () => app.cloud?.draftBackup || null,
});
const importView = createImportView(importRoot, {
  getDb: () => app.db,
  getSnapshot: () => app.snapshot,
  onSaved: () => reload(),
  // signed in: a WithLIVE reconcile that moves tickets between members follows the same transfer checks as a manual transfer
  preflightTransfers: sourceIds => (app.cloud ? app.cloud.assertTransfersSafe(sourceIds) : Promise.resolve()),
});

const app = {
  db: null,
  snapshot: null,
  holdings: null,
  winningFilters: { order: 'member', dates: [], memberIds: [], formats: [] },
  statisticsFilters: { year: '', month: '', eventId: '', memberId: '', format: '', source: '', status: '', from: '', to: '', chartFrom: '', chartTo: '', measure: 'cumulative', advancedOpen: false },
  statisticsDetailMemberId: '',
  statisticsCompareMemberIds: [],
};

// Web Push: the bell (top right) opens the 通知中心; the card stays hidden unless /api/push/config says this deployment enabled push.
const pushClient = createPushClient({
  getToken: options => (app.cloud?.getIdToken ? app.cloud.getIdToken(options) : Promise.resolve(null)),
  getUid: () => app.cloud?.currentUser?.()?.uid || null,
});
// Check an installed worker when the PWA resumes, so a long-suspended iPhone does not keep routing clicks with an old worker.
void pushClient.refreshWorker().catch(() => {});
const watchAuth = listener => (app.cloud?.onAuthChange ? app.cloud.onAuthChange(listener) : (app.pendingAuthListeners ||= []).push(listener));
const notificationCenter = createNotificationCenter({   // 右上鈴鐺: history of what was sent
  bell: document.querySelector('#notify-bell'), client: pushClient,
  onNavigate: () => goHome(),
  signIn: () => app.cloud?.signIn?.(),
  onAuthChange: watchAuth,
  beforeOpen: () => navDrawer.close({ restoreFocus: false }),
  canOpen: () => pushAccess.canUse(),
  background: [document.querySelector('.app-layout')],   // the panel lives inside the header, so only the page below is made inert
});
const notifyPage = createNotifyPage(document.querySelector('#notify-settings-root'), {   // 左側「通知中心」: settings and (admin) official schedules
  client: pushClient, signIn: () => app.cloud?.signIn?.(), onAuthChange: watchAuth, createAdmin,
});
// Notification features exist only for accounts whose VERIFIED Firebase claims say Pro (Admin includes Pro). Until the server says so
// the bell, the 通知中心 menu entry and its page are hidden and inert; Free / unknown / signed-out / error users see nothing at all.
const pushAccess = createPushAccess({
  client: pushClient,
  targets: [document.querySelector('#notify-bell'), document.querySelector('#notify-tab')],
  panels: [document.querySelector('#notifications-panel')],
  onAuthChange: watchAuth,
  onChange: access => {
    notificationCenter.close({ restoreFocus: false });
    notifyPage.setAdminVisible(access.admin);
    if (!access.pro) {
      notifyPage.discardUnsaved();
      if (records.dataset.activeTab === 'notifications') activateTab('schedule');
    }
  },
});
const pushClientEnabled = () => pushAccess.canUse();
const pushConfigReady = pushAccess.refresh({ force: true }).catch(() => {});

const navDrawer = createNavDrawer({
  trigger: document.querySelector('#nav-trigger'), drawer: document.querySelector('#nav-drawer'), backdrop: document.querySelector('#nav-backdrop'),
  closeButton: document.querySelector('#nav-close'), nav: document.querySelector('.app-tabs'),
  background: [document.querySelector('header'), document.querySelector('#records-app')],
  beforeOpen: () => notificationCenter.close({ restoreFocus: false }),   // the drawer and the notification panel never stack
});

/** Leaving 通知中心 with unsaved notification preferences asks first; every route out (menu, keyboard, notification tap, history row) goes through here. */
async function navigateTo(name) {
  if (name !== 'notifications' && records.dataset.activeTab === 'notifications' && notifyPage.hasUnsaved()) {
    const ok = await askConfirm({ title: '尚有未儲存的通知設定', confirmLabel: '離開並捨棄變更', lines: ['你修改了通知設定但還沒按「儲存設定」。離開後這些變更會被捨棄。'] });
    if (!ok) return false;
    notifyPage.discardUnsaved();
  }
  activateTab(name);
  return true;
}
/** Every system notification (and every history row) lands on the home page 我的日程, with any open panel or drawer closed. */
function goHome() {
  notificationCenter.close({ restoreFocus: false });
  navDrawer.close({ restoreFocus: false });
  return navigateTo('schedule');
}
// Install before start() awaits IndexedDB: iOS can dispatch the SW message as soon as its standalone window resumes.
// URL and message delivery use the same click id, so either path is enough and a double delivery routes only once.
const consumedNotificationClicks = new Set();
const pendingNotificationClicks = new Map();
function handleNotificationClick(clickId = null) {
  if (clickId && consumedNotificationClicks.has(clickId)) return Promise.resolve(true);
  if (clickId && pendingNotificationClicks.has(clickId)) return pendingNotificationClicks.get(clickId);
  const operation = Promise.resolve().then(goHome).then(routed => {
    if (routed && clickId) consumedNotificationClicks.add(clickId);
    return routed;
  }).finally(() => {
    if (clickId && pendingNotificationClicks.get(clickId) === operation) pendingNotificationClicks.delete(clickId);
  });
  if (clickId) pendingNotificationClicks.set(clickId, operation);
  return operation;
}
listenForNotificationClicks(handleNotificationClick);
// An old page or an iOS-dropped message can take the Service Worker's URL fallback; never let that reload silently erase edits.
window.addEventListener('beforeunload', event => {
  if (records.dataset.activeTab === 'notifications' && notifyPage.hasUnsaved()) {
    event.preventDefault();
    event.returnValue = '';
  }
});
function consumeLocationNotificationIntent() {
  const intent = notificationIntentFromLocation();
  if (!intent) return false;
  try {
    const url = new URL(location.href);
    url.searchParams.delete('notify');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch { /* the click id is still consumed in memory */ }
  handleNotificationClick(intent.id);
  return true;
}
// A page restored from BFCache can keep its old module instance; only a push-token URL can trigger routing here.
window.addEventListener('pageshow', consumeLocationNotificationIntent);

const dataManagementView = createDataManagementView(dataRoot, {
  getDb: () => app.db,
  liveDb: () => liveDb(),
  getSnapshot: () => app.snapshot,
  onSaved: () => reload(),
  beforeDestructive: kind => (app.cloud ? app.cloud.beforeDestructive(kind) : Promise.resolve(true)),
  afterClear: () => (app.cloud ? app.cloud.afterClear() : Promise.resolve()),
});

function showMessage(text, kind = '') {
  message.textContent = text;
  message.className = `app-message ${kind}`.trim();
}

function scheduleOrder(left, right) {
  const byDate = String(left.eventDate || left.event?.date || '').localeCompare(String(right.eventDate || right.event?.date || ''));
  return byDate || (left.part || 0) - (right.part || 0)
    || String(left.member?.name || '').localeCompare(String(right.member?.name || ''), 'zh-Hant');
}

let scheduleStale = false;
function renderSchedulePanel() {
  scheduleStale = false;
  renderSchedule(scheduleList, selectScheduleLots(app.holdings.rows).sort(scheduleOrder), app.snapshot.members);
}

/** Only the visible panel is rebuilt; hidden panels refresh when they are next opened. */
function render() {
  const active = document.querySelector('#records-app').dataset.activeTab;
  if (active === 'schedule') renderSchedulePanel(); else scheduleStale = true;
  if (active === 'statistics') renderAnalytics();
  if (active === 'data') dataManagementView.refresh();
  lotteryView.updateFromSnapshot();
}

let statisticsResult = null;
let statisticsChartFrame = 0;
let statisticsDetailNeedsRefresh = false;
function refreshComparison() {
  cancelAnimationFrame(statisticsChartFrame);
  statisticsChartFrame = requestAnimationFrame(() => updateStatisticsChart(statisticsRoot, statisticsResult, app.statisticsFilters, app.statisticsCompareMemberIds));
}

function hasActiveStatisticsFilters() {
  return ['eventId', 'year', 'month', 'memberId', 'format', 'source', 'status', 'from', 'to'].some(key => app.statisticsFilters[key]);
}

/** Bumped whenever app.snapshot is replaced or edited in place; everything derived from it is valid for one value only. */
let dataGeneration = 0;
let statisticsRenderedGeneration = -1;
let statisticsRenderedChartWidth = 0;

const statisticsFilterKey = () => ({ ...app.statisticsFilters, chartFrom: '', chartTo: '', measure: '', advancedOpen: false });
function statisticsResultFor(filters) {
  const active = ['eventId', 'year', 'month', 'memberId', 'format', 'source', 'status', 'from', 'to'].some(key => filters[key]);
  return active ? statisticsFor(app.snapshot, filters) : app.holdings;
}
function specialSummaryFor(result) {
  return memoizeForSnapshot('special', app.snapshot, statisticsFilterKey(), () => calculateSpecialWinsForRows(app.snapshot, result.rows || []));
}

/** The width the statistics panel will have once it is shown; a hidden panel has no layout width of its own. */
function estimatedChartWidth() {
  const visiblePanel = panels.find(panel => !panel.hidden) || panels[0];
  return Math.max(240, (visiblePanel?.clientWidth || 800) - 36);
}

function renderAnalytics(preserveScroll = false) {
  if (!app.snapshot) return;
  const oldY = preserveScroll ? window.scrollY : null;
  statisticsResult = statisticsResultFor(app.statisticsFilters);
  const overviewSpecialSummary = specialSummaryFor(statisticsResult);
  const chartWidth = statisticsRoot.clientWidth ? 0 : estimatedChartWidth();
  renderStatistics(statisticsRoot, statisticsResult, app.statisticsFilters, {
    compareMemberIds: app.statisticsCompareMemberIds,
    specialSummary: overviewSpecialSummary,
    winningSection: renderWinningDetailSection(app.snapshot, app.winningFilters),
    chartWidth,
  });
  statisticsRenderedGeneration = dataGeneration;
  statisticsRenderedChartWidth = statisticsRoot.clientWidth ? statisticsRoot.clientWidth - 36 : chartWidth;
  if (oldY !== null) window.scrollTo(window.scrollX, oldY);
}

/** True when the statistics DOM already shows this data (and, once it is laid out, at the width it is displayed at):
 *  opening the tab then costs nothing. A hidden panel has no width, so only the data version is compared then. */
function statisticsIsCurrent() {
  if (statisticsRenderedGeneration !== dataGeneration || !statisticsRoot.firstElementChild) return false;
  return !statisticsRoot.clientWidth || Math.abs((statisticsRoot.clientWidth - 36) - statisticsRenderedChartWidth) < 2;
}

const whenIdle = (task, timeout = 2000) => {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(task, { timeout });
  else window.setTimeout(task, 60);
};

/**
 * Get the statistics page ready while the visitor is looking at the schedule: the numbers first, then the DOM, each step in
 * its own idle slice so no single task blocks input. Nothing runs before the first screen is revealed, and the work is
 * abandoned as soon as the data changes or the page is already open.
 */
let revealed = false;
function prepareStatistics(step = 0) {
  const generation = dataGeneration;
  const steps = [
    () => specialSummaryFor(statisticsResultFor(app.statisticsFilters)),
    () => acquisitionFor(app.snapshot, {}),
    () => acquisitionFor(app.snapshot, app.winningFilters),
    () => { mark('statistics-render-start'); renderAnalytics(); mark('statistics-ready'); },
  ];
  whenIdle(() => {
    if (!revealed || generation !== dataGeneration || !app.snapshot || statisticsIsCurrent()) return;
    if (records.dataset.activeTab === 'statistics') return;
    steps[step]();
    if (step + 1 < steps.length) prepareStatistics(step + 1);
  });
}

function memberSlotWins(memberId) {
  const lots = new Map((app.snapshot?.ticketLots || []).map(lot => [String(lot.id), lot]));
  const wins = new Map();
  for (const row of statisticsFor(app.snapshot).rows) {
    if (String(row.memberId) !== String(memberId)) continue;
    const quantity = specialDrawingForRow(row, lots, app.snapshot.withliveLedger).wins || 0;
    if (!quantity) continue;
    const key = (row.eventDate || '日期待確認') + '|' + partIdentity(row);
    wins.set(key, (wins.get(key) || 0) + quantity);
  }
  return wins;
}

function openMemberDetail(memberId) {
  if (!app.snapshot) return;
  const member = (statisticsResult?.rankedMembers || []).find(row => String(row.memberId) === String(memberId))
    || (app.holdings?.rankedMembers || []).find(row => String(row.memberId) === String(memberId));
  if (!member) return;
  const oldDialog = statisticsRoot.querySelector('dialog[data-statistics-member-dialog]');
  if (oldDialog) { oldDialog.close(); oldDialog.remove(); }
  const sourceLots = (app.snapshot.ticketLots || []).filter(row => String(row.memberId) === String(memberId));
  const memberRows = resolveSessionTimes(joinTicketRows({ ...app.snapshot, ticketLots: sourceLots }));
  const dialog = createMemberDetailDialog(member, memberRows, memberSlotWins(memberId));
  statisticsRoot.append(dialog);
  app.statisticsDetailMemberId = String(memberId);
  dialog.addEventListener('close', () => {
    dialog.remove();
    app.statisticsDetailMemberId = '';
    if (statisticsDetailNeedsRefresh) {
      statisticsDetailNeedsRefresh = false;
      // Give the browser one frame to dismiss the modal before rebuilding charts.
      requestAnimationFrame(() => { void reload().catch(error => showMessage(error?.message || '重新載入資料失敗', 'error')); });
    }
  }, { once: true });
  dialog.showModal();
}

/** Lazily load the member's grouped dates under the clicked summary, not a modal.
 * The outer native details preserves its own position and nested open state. */
statisticsRoot.addEventListener('toggle', event => {
  const disclosure = event.target;
  if (!disclosure.matches?.('details.winning-member-details')) return;
  if (!disclosure.open) {
    if (statisticsDetailNeedsRefresh) {
      statisticsDetailNeedsRefresh = false;
      const y = window.scrollY;
      void reload().then(() => window.scrollTo(window.scrollX, y))
        .catch(error => showMessage(error?.message || '重新載入資料失敗', 'error'));
    }
    return;
  }
  if (disclosure.querySelector('.statistics-member-inline') || !app.snapshot) return;
  const id = disclosure.dataset.winningMemberId;
  const member = (app.holdings?.rankedMembers || []).find(row => String(row.memberId) === String(id));
  if (!member) return;
  const sourceLots = (app.snapshot.ticketLots || []).filter(row => String(row.memberId) === String(id));
  const rows = resolveSessionTimes(joinTicketRows({ ...app.snapshot, ticketLots: sourceLots }));
  disclosure.append(createMemberDetailInline(member, rows, memberSlotWins(id)));
}, true);

/** A new action must never leave the previous action's success text on screen next to its own error. */
function clearActionFeedback() {
  showMessage('', '');
  const feedback = statisticsRoot.querySelector('.statistics-ticket-feedback');
  if (feedback) feedback.textContent = '';
}

function markDetailMutation(revision, id, patch) {
  app.snapshot.revision = revision;
  app.snapshot.ticketLots = app.snapshot.ticketLots.map(row => String(row.id) === String(id) ? { ...row, ...patch } : row);
  statisticsDetailNeedsRefresh = true;
  scheduleStale = true;
  // Recompute the same projection used by the main statistics renderer. Do
  // not call renderAnalytics(): it would collapse every open nested detail.
  dataGeneration += 1;
  app.holdings = statisticsFor(app.snapshot);
  statisticsResult = statisticsResultFor(app.statisticsFilters);
  const special = specialSummaryFor(statisticsResult);
  updateStatisticsOverview(statisticsRoot, statisticsResult, special, app.statisticsCompareMemberIds);
  refreshWinningDetailMetrics(statisticsRoot, app.snapshot, app.winningFilters);
  for (const detail of statisticsRoot.querySelectorAll('[data-statistics-member-dialog], [data-statistics-member-inline]')) {
    detail.patchTicketRow?.(id, patch);
  }
  refreshOpenMemberDetail();
  // The open page was patched in place to match this edit, so it is current again (not "stale, rebuild on next open").
  if (statisticsRoot.firstElementChild) statisticsRenderedGeneration = dataGeneration;
}

/** Keep the open member dialog's totals in step with the IndexedDB write that just committed. */
function refreshOpenMemberDetail() {
  const details = [...statisticsRoot.querySelectorAll('[data-statistics-member-dialog], [data-statistics-member-inline]')];
  if (!details.length) return;
  const global = app.holdings;
  const filtered = statisticsResultFor(app.statisticsFilters);
  for (const detail of details) {
    if (!detail.refreshMemberTotals) continue;
    const id = detail.dataset.statisticsMemberDialog || detail.dataset.statisticsMemberInline;
    const member = (filtered.rankedMembers || []).find(row => String(row.memberId) === String(id))
      || (global.rankedMembers || []).find(row => String(row.memberId) === String(id));
    detail.refreshMemberTotals(member || null, memberSlotWins(id));
  }
}

/** The derived fields updateTicket just persisted, computed with the same validator so the cached snapshot matches IndexedDB. */
function persistedTicketFields(id, patch) {
  const current = app.snapshot.ticketLots.find(row => String(row.id) === String(id));
  const next = applyTicketPatch(effectiveTicketLot(current), patch);
  const { ownedQuantity, attendedQuantity, remainingQuantity, participationStatus, notes, userEdits, modifiedAt } = next;
  return { ownedQuantity, attendedQuantity, remainingQuantity, participationStatus, notes, userEdits, modifiedAt };
}

let connecting = null;
/** Open (or reopen) the one database connection the app shares. Concurrent callers share the same attempt. */
function connectDb() {
  connecting ||= openTicketlyDb(globalThis.indexedDB, {
    // The data may have changed with the connection (e.g. wiped), so reread it too: otherwise the next write is
    // checked against a revision that no longer exists and is refused as "changed in another tab".
    onClosed: () => { setTimeout(() => { void liveDb().then(() => reload()).catch(() => {}); }, 0); },
  }).then(db => { app.db = db; return db; }).finally(() => { connecting = null; });
  return connecting;
}
/** The shared connection, reopened first if something closed it. */
async function liveDb() {
  return app.db && isDbOpen(app.db) ? app.db : connectDb();
}

async function reload() {
  await liveDb();
  app.snapshot = await loadTicketSnapshot(app.db);
  mark('snapshot-loaded');
  dataGeneration += 1;
  app.holdings = statisticsFor(app.snapshot);
  mark('statistics-computed');
  render();
  updateReviewEntry();
  if (records.dataset.activeTab !== 'statistics') prepareStatistics();
}

/** The 2026 回顧 block offers "generate" until a version has been saved on this device, then "watch again". */
function updateReviewEntry() {
  const open = document.querySelector('[data-review-open]');
  const months = document.querySelector('[data-review-months]');
  const regenerate = document.querySelector('[data-review-regenerate]');
  const hint = document.querySelector('[data-review-hint]');
  if (hint) hint.textContent = reviewWording('entry.shareHint');
  if (!app.db || !open || !regenerate) return;
  const request = app.db.transaction('settings').objectStore('settings').get('reviewSaved:2026');
  request.onsuccess = () => {
    const saved = request.result?.value?.version === 5;   // SAVED_VERSION in ui/year-review/shell.mjs
    // An empty year never produces an empty review: the button is blocked until there is something to look back on.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const anything = (app.holdings?.rows || []).some(row => (!row.eventDate || (row.eventDate >= '2026-01-01' && row.eventDate <= today))
      && (row.attendedQuantity ?? row.ownedQuantity ?? 0) > 0);
    open.disabled = !saved && !anything;
    if (months) months.disabled = !saved && !anything;
    open.textContent = reviewWording(saved ? 'entry.replay' : anything ? 'entry.generate' : 'entry.empty');
    regenerate.hidden = !saved;
  };
}

function activateTab(name) {
  if (name === 'notifications' && !pushAccess.canUse()) name = 'schedule';   // a hidden feature cannot be reached by keyboard, URL or code
  notificationCenter.close({ restoreFocus: false });
  navDrawer.close();   // every route into a page (menu, keyboard, tapped notification) leaves the drawer closed
  document.querySelector('#records-app').dataset.activeTab = name;
  for (const tab of tabs) {
    const active = tab.dataset.appTab === name;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  for (const panel of panels) panel.hidden = panel.dataset.appPanel !== name;
  if (name === 'schedule' && scheduleStale && app.snapshot) renderSchedulePanel();
  if (name === 'statistics') {
    // Other short tabs cannot scroll horizontally; statistics has wide chart controls.
    // Reset only the horizontal offset so its left edge aligns with every other tab.
    window.scrollTo(0, window.scrollY);
    if (!statisticsIsCurrent()) renderAnalytics();
  }
  if (name !== 'sales') salesView.deactivate();
  if (name === 'sales') salesView.ensureLoaded();
  if (name === 'lottery') lotteryView.ensureLoaded();
  if (name === 'data') dataManagementView.refresh();
  if (name === 'notifications') notifyPage.refresh();
}

// Installed PWA only. Reload data in-place, then return to 我的日程 without
// reloading the document (which could interrupt sync or discard unsaved state).
async function refreshPwaToSchedule() {
  if (!app.db || !app.snapshot) return { ok: false, message: '資料尚未就緒，請稍後再試。' };
  if (navigator.onLine === false) return { ok: false, message: '目前離線，無法更新。連線後再試一次。' };
  try {
    await reload(); // Re-read committed local ticket data; never clear the database.
  } catch {
    return { ok: false, message: '日程讀取失敗，請稍後再試。' };
  }
  // Official publications may be temporarily unavailable. Keep the last good
  // cached snapshot and report the partial failure without discarding drafts.
  const results = await Promise.allSettled([salesView.revalidate(), lotteryView.revalidate()]);
  const salesStatus = salesView.getSnapshot()?.status;
  const officialUnavailable = results.some(r => r.status === 'rejected')
    || salesStatus === 'stale' || salesStatus === 'unavailable';
  activateTab('schedule');
  window.scrollTo(0, 0);
  document.dispatchEvent(new CustomEvent('seigan48:refreshed', {
    detail: { destination: 'schedule', officialUnavailable },
  }));
  return officialUnavailable
    ? { ok: false, message: '日程已更新，官方販售資料暫時無法更新。' }
    : { ok: true, message: '已更新，返回我的日程' };
}

function pullRefreshBlocker() {
  const root = document.documentElement;
  if (root.classList.contains('nav-open') || root.classList.contains('notify-open') || document.querySelector('dialog[open]')) return 'overlay';
  if (notifyPage.hasUnsaved()) return '通知設定仍在儲存，請稍後再更新。';
  const active = document.activeElement;
  if (active?.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=button]),textarea,select,[contenteditable="true"]')) return 'overlay';
  if ([...document.querySelectorAll('.import-textarea')].some(area => area.value.trim())) {
    return '匯入欄位有尚未送出的內容，請先完成再更新。';
  }
  return null;
}
const pullEnabled = () => isStandaloneApp() && (navigator.maxTouchPoints > 0 || 'ontouchstart' in window);
if (pullEnabled()) document.documentElement.classList.add('ptr-enabled');
createPullToRefresh({ enabled: pullEnabled, blocked: pullRefreshBlocker, onRefresh: refreshPwaToSchedule });

async function removeTicket(button) {
  const row = (app.holdings?.rows || []).find(ticket => String(ticket.id) === button.dataset.ticketId);
  if (!row || !window.confirm(getDeleteConfirmationText(row))) return;
  // A displayed holding can span multiple Shop sales and/or one WithLIVE issue.
  // Recycle the WHOLE pooled holding instead of silently removing only its canonical source.
  const ids = [...new Set(row.sourceLotIds || [row.id])].filter(id =>
    app.snapshot.ticketLots.some(lot => String(lot.id) === String(id) && !lot.deletedAt));
  if (!ids.length) throw new Error('找不到這批券的原始紀錄，請重新整理後再試。');
  await softDeleteTickets(app.db, ids, app.snapshot.revision);
  await reload();
  showMessage('券紀錄已移至回收桶，可從資料設定復原。', 'success');
}

async function restoreDeletedTicket(button) {
  await restoreTicket(app.db, button.dataset.deletionId, app.snapshot.revision);
  await reload();
  showMessage('券紀錄已復原券紀錄。', 'success');
}

const navItems = tabs;
for (const item of navItems) {
  item.addEventListener('click', () => navigateTo(item.dataset.appTab));
  item.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const visible = navItems.filter(node => !node.hidden);   // Free accounts skip unavailable notification navigation.
    const index = visible.indexOf(item);
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? visible.length - 1
        : (index + (forward ? 1 : visible.length - 1)) % visible.length;
    visible[next].focus();
    // In the drawer arrows only move focus; on desktop they activate the page.
    if (!navDrawer.isOpen()) navigateTo(visible[next].dataset.appTab);
  });
}

statisticsRoot.addEventListener('change', event => {
  if (event.target.dataset.winningOrder === 'true') {
    const previous = app.winningFilters.order;
    const next = event.target.value === 'date' ? 'date' : 'member';
    if (previous !== next) {
      app.winningFilters.order = next;
      updateWinningDetailResults(statisticsRoot, app.snapshot, app.winningFilters);
    }
    return;
  }
  const chartDate = event.target.dataset.statisticsChartDate;
  if (chartDate === 'chartFrom' || chartDate === 'chartTo') {
    app.statisticsFilters[chartDate] = event.target.value || '';
    const { chartFrom, chartTo } = app.statisticsFilters;
    if (chartFrom && chartTo && chartFrom > chartTo) {
      if (chartDate === 'chartFrom') app.statisticsFilters.chartTo = chartFrom;
      else app.statisticsFilters.chartFrom = chartTo;
    }
    refreshComparison();
    return;
  }
  const winningField = event.target.dataset.acquisitionMultiFilter;
  if (winningField && ['dates', 'memberIds', 'formats'].includes(winningField)) {
    const selected = new Set(app.winningFilters[winningField] || []);
    if (event.target.checked) selected.add(event.target.value);
    else selected.delete(event.target.value);
    app.winningFilters[winningField] = [...selected];
    // Keep the checkboxes and native dropdown mounted, so repeated choices do not
    // collapse the menu, steal focus or reset the scroll position.
    const summary = event.target.closest('.winning-filter-choice')?.querySelector('summary');
    const labels = { dates: '活動日期', memberIds: '成員', formats: '形式' };
    if (summary) summary.textContent = labels[winningField] +
      (selected.size ? ' · 已選 ' + selected.size : ' · 全部');
    updateWinningDetailResults(statisticsRoot, app.snapshot, app.winningFilters);
    return;
  }
  const compareMemberId = event.target.dataset.statisticsCompareMember;
  if (compareMemberId) {
    const selected = new Set(app.statisticsCompareMemberIds);
    if (event.target.checked) selected.add(compareMemberId);
    else if (!event.target.checked) selected.delete(compareMemberId);
    app.statisticsCompareMemberIds = [...selected];
    refreshComparison();
    return;
  }
  const field = event.target.dataset.statisticsFilter;
  if (!field) return;
  app.statisticsFilters[field] = event.target.value;
  if (field === 'measure') { refreshComparison(); return; }
  app.statisticsFilters.advancedOpen = Boolean(statisticsRoot.querySelector('.statistics-advanced-filters')?.open);
  renderAnalytics(true);
});

/** Shift the chart's visible event-date indices, preserving the underlying point totals. */
function adjustChartViewport(action) {
  const dates = (statisticsResult?.memberSeries || [])[0]?.points.map(point => point.date)
    || (statisticsResult?.daily || []).map(row => row.date);
  if (!dates.length) return;
  if (action === 'reset') {
    app.statisticsFilters.chartFrom = '';
    app.statisticsFilters.chartTo = '';
    refreshComparison();
    return;
  }
  const from = app.statisticsFilters.chartFrom;
  const to = app.statisticsFilters.chartTo;
  let start = from ? dates.findIndex(date => date >= from) : 0;
  let end = to ? dates.findLastIndex(date => date <= to) : dates.length - 1;
  if (start < 0) start = dates.length - 1;
  if (end < start) end = start;
  let count = end - start + 1;
  const middle = Math.floor((start + end) / 2);
  if (action === 'zoom-in') {
    count = Math.max(2, Math.ceil(count * 0.6));
    if (count >= end - start + 1) return;
    start = middle - Math.floor((count - 1) / 2);
  } else if (action === 'zoom-out') {
    count = Math.min(dates.length, Math.max(count + 1, Math.ceil(count * 1.5)));
    start = middle - Math.floor((count - 1) / 2);
  } else if (action === 'left' || action === 'right') {
    const delta = Math.max(1, Math.floor(count / 2)) * (action === 'left' ? -1 : 1);
    start += delta;
  } else return;
  start = Math.max(0, Math.min(dates.length - count, start));
  end = start + count - 1;
  app.statisticsFilters.chartFrom = dates[start];
  app.statisticsFilters.chartTo = dates[end];
  refreshComparison();
}

statisticsRoot.addEventListener('click', async event => {
  const selectedDate = event.target.closest('[data-statistics-chart-date-option]');
  if (selectedDate) {
    const field = selectedDate.dataset.statisticsChartDateOption;
    if (field === 'chartFrom' || field === 'chartTo') {
      app.statisticsFilters[field] = selectedDate.dataset.statisticsChartDateValue;
      const { chartFrom, chartTo } = app.statisticsFilters;
      if (chartFrom && chartTo && chartFrom > chartTo) {
        if (field === 'chartFrom') app.statisticsFilters.chartTo = chartFrom;
        else app.statisticsFilters.chartFrom = chartTo;
      }
      refreshComparison();
    }
    return;
  }
  const chartButton = event.target.closest('[data-statistics-chart-action]');
  if (chartButton) {
    adjustChartViewport(chartButton.dataset.statisticsChartAction);
    return;
  }
  const clearField = event.target.closest('[data-winning-clear-field]');
  if (clearField) {
    const field = clearField.dataset.winningClearField;
    if (['dates', 'memberIds', 'formats'].includes(field)) {
      app.winningFilters[field] = [];
      const choice = clearField.closest('.winning-filter-choice');
      choice?.querySelectorAll('input[type=checkbox]').forEach(input => { input.checked = false; });
      const title = { dates: '活動日期', memberIds: '成員', formats: '形式' };
      const summary = choice?.querySelector('summary');
      if (summary) summary.textContent = title[field] + ' · 全部';
      updateWinningDetailResults(statisticsRoot, app.snapshot, app.winningFilters);
    }
    return;
  }
  if (event.target.closest('[data-winning-reset-filters]')) {
    app.winningFilters = { ...app.winningFilters, dates: [], memberIds: [], formats: [] };
    for (const field of ['dates', 'memberIds', 'formats']) {
      const choice = statisticsRoot.querySelector('.winning-filter-choice[data-winning-filter="' + field + '"]');
      choice?.querySelectorAll('input[type=checkbox]').forEach(input => { input.checked = false; });
      const summary = choice?.querySelector('summary');
      if (summary) summary.textContent = { dates: '活動日期', memberIds: '成員', formats: '形式' }[field] + ' · 全部';
    }
    updateWinningDetailResults(statisticsRoot, app.snapshot, app.winningFilters);
    return;
  }
  if (event.target.closest('button[data-statistics-reset-filters]')) {
    app.statisticsFilters = { ...app.statisticsFilters, eventId: '', year: '', month: '', memberId: '',
      format: '', source: '', status: '', from: '', to: '', advancedOpen: false };
    renderAnalytics();
    return;
  }
  const undo = event.target.closest('button[data-acquisition-undo]');
  if (undo) {
    if (!window.confirm('撤銷最近一次 WithLIVE 更新？這次新增或減少的券數、以及由它建立的轉券會一併還原。')) return;
    undo.disabled = true;
    try {
      await undoLatestWithLiveUpdate(app.db, app.snapshot.revision);
      await reload();
      showMessage('已撤銷最近一次 WithLIVE 更新。', 'success');
    } catch (error) {
      if (error?.code === 'REVISION_CONFLICT') { await reload(); showMessage('資料已在其他分頁更新，已重新載入。請再檢查一次。', 'warning'); }
      else showMessage(error?.message || '無法撤銷', 'error');
    } finally {
      if (undo.isConnected) undo.disabled = false; // let the user retry after a failure; a re-render replaces the button anyway
    }
    return;
  }
  const dateMember = event.target.closest('button[data-statistics-detail-member]');
  if (dateMember) {
    if (dateMember.dataset.statisticsDetailMember) openMemberDetail(dateMember.dataset.statisticsDetailMember);
    return;
  }
  const close = event.target.closest('[data-statistics-close-detail]');
  if (close) {
    close.closest('dialog')?.close();
    return;
  }
  const remove = event.target.closest('button[data-statistics-delete-id]');
  if (remove) {
    const ticket = joinTicketRows(app.snapshot).find(row => String(row.id) === remove.dataset.statisticsDeleteId);
    if (!ticket) return;
    if (!window.confirm('將「' + (ticket.member?.name || '成員') + '」' +
      (ticket.eventDate || ticket.event?.date || '日期未記錄') +
      ' 第 ' + (ticket.part || '?') + ' 部的這筆券移至回收桶？其他券不受影響。')) return;
    remove.disabled = true;
    clearActionFeedback();
    try {
      const revision = await softDeleteTicket(app.db, ticket.id, app.snapshot.revision);
      markDetailMutation(revision, ticket.id, { deletedAt: new Date().toISOString() });
      // The cached snapshot must also carry the new tombstone, or the recycle bin (and its repair tool)
      // would not know this deletion until the next reload.
      try { app.snapshot.deletedRecords = (await loadTicketSnapshot(app.db)).deletedRecords; } catch { /* next reload will sync it */ }
      const editRow = remove.closest('.statistics-member-part-edit');
      if (editRow) editRow.remove();
      else remove.closest('form[data-statistics-ticket-form]')?.remove();
      const feedback = statisticsRoot.querySelector('.statistics-ticket-feedback');
      if (feedback) feedback.textContent = '已將指定券移至回收桶，其他券保持不變。';
      showMessage('指定券已移至回收桶；其他券不受影響，可於資料設定復原。', 'success');
    } catch (error) {
      const feedback = statisticsRoot.querySelector('.statistics-ticket-feedback');
      if (feedback) feedback.textContent = error?.message || '無法刪除此筆券';
      if (error?.code === 'REVISION_CONFLICT') await reload();
    } finally {
      if (remove.isConnected) remove.disabled = false;
    }
    return;
  }
  if (event.target.closest('.statistics-compare-choice')) return;
  const card = event.target.closest('[data-statistics-card-member]');
  if (card) {
    const memberId = card.dataset.statisticsCardMember;
    openMemberDetail(memberId);
  }
});

statisticsRoot.addEventListener('keydown', event => {
  const card = event.target.closest('[data-statistics-card-member]');
  if (!card || event.target !== card || !['Enter',' '].includes(event.key)) return;
  event.preventDefault();
  openMemberDetail(card.dataset.statisticsCardMember);
});

statisticsRoot.addEventListener('submit', async event => {
  const form = event.target.closest('form[data-statistics-ticket-form]');
  if (!form) return;
  event.preventDefault();
  const qty = form.querySelector('[data-statistics-ticket-quantity]');
  const feedback = statisticsRoot.querySelector('.statistics-ticket-feedback');
  if (!qty || !qty.checkValidity() || !/^\d+$/.test(qty.value.trim())) {
    if (feedback) feedback.textContent = '請輸入 0～100000 的有效整數張數。';
    return;
  }
  const ticketId = form.dataset.statisticsTicketForm;
  const updated = Number(qty.value);
  const current = joinTicketRows(app.snapshot).find(ticket => String(ticket.id) === ticketId);
  if (!current || current.ownedQuantity === updated) {
    if (feedback) feedback.textContent = '券數未變更。';
    return;
  }
  const save = form.querySelector('button[type=submit]');
  if (save) save.disabled = true;
  clearActionFeedback();
  try {
    const fields = persistedTicketFields(ticketId, { ownedQuantity: updated });
    const revision = await updateTicket(app.db, ticketId, { ownedQuantity: updated }, app.snapshot.revision);
    markDetailMutation(revision, ticketId, fields);
    const newFeedback = statisticsRoot.querySelector('.statistics-ticket-feedback');
    if (newFeedback) newFeedback.textContent = '已儲存這筆券的持券張數。';
    showMessage('指定券數已更新，其他券不受影響。', 'success');
  } catch (error) {
    const currentFeedback = statisticsRoot.querySelector('.statistics-ticket-feedback');
    if (currentFeedback) currentFeedback.textContent = error?.message || '儲存失敗';
    if (error?.code === 'REVISION_CONFLICT') await reload();
  } finally {
    if (save?.isConnected) save.disabled = false;
  }
});

let statisticsResizeFrame = 0;
let lastResizeWidth = window.innerWidth;
window.addEventListener('resize', () => {
  // Mobile browsers fire resize when the address bar hides/shows (height only): that must not rebuild the panel.
  if (window.innerWidth === lastResizeWidth) return;
  if (panels.some(panel => panel.dataset.appPanel === 'statistics' && !panel.hidden)) {
    // Record the width only when a render is actually scheduled: while a member dialog is open the render is
    // skipped, and the next resize event after it closes must still see a width change.
    if (statisticsRoot.querySelector('dialog[open][data-statistics-member-dialog]')) return;
    lastResizeWidth = window.innerWidth;
    window.cancelAnimationFrame(statisticsResizeFrame);
    statisticsResizeFrame = window.requestAnimationFrame(() => renderAnalytics(true));
  }
});

document.querySelector('#records-app').addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  button.disabled = true;
  showMessage('', '');
  try {
    if (button.dataset.action === 'delete') await removeTicket(button);
    if (button.dataset.action === 'restore') await restoreDeletedTicket(button);
    if (button.dataset.action === 'transfer') {
      const row = (app.holdings?.rows || []).find(item => String(item.id) === button.dataset.ticketId);
      if (!row) throw new Error('找不到這筆券，請重新整理後再試。');
      openTransferDialog({
        row, getSnapshot: () => app.snapshot, getDb: () => app.db,
        preflight: item => app.cloud?.assertTransferSafe(transferSourceLotId(app.snapshot, item)),
        onDone: async text => {
          const scrollY = window.scrollY;
          await reload();
          window.scrollTo(window.scrollX, scrollY);
          showMessage(text, 'success');
        },
      });
    }
    if (button.dataset.action === 'undo-transfer') {
      if (window.confirm('確認撤銷這筆同日轉券？張數會回到原成員。')) {
        const entry = (app.snapshot.transfers || []).find(item => String(item.id) === button.dataset.transferId);
        if (entry?.sourceLotId) await app.cloud?.assertTransferSafe(entry.sourceLotId);
        await reverseTransfer(app.db, button.dataset.transferId, app.snapshot.revision);
        await reload();
        showMessage('轉券已撤銷。', 'success');
      }
    }
  } catch (error) {
    if (error?.code === 'REVISION_CONFLICT') {
      await reload();
      showMessage('資料已在其他分頁更新，已重新載入。請再檢查一次。', 'warning');
      return;
    }
    showMessage(error.message || '無法完成這項券紀錄操作。', 'error');
  } finally {
    if (button.isConnected) button.disabled = false;
  }
});

/** The most the first screen waits for the account slot to learn its state (a tiny same-origin config file + one IndexedDB read).
 *  On a slow link the page is revealed first and the slot, which is reserved and invisible meanwhile, appears alone. */
const ACCOUNT_SETTLE_MS = 80;

async function start() {
  try {
    // The config file is tiny and same-origin: fetch it while the database opens instead of after.
    const configPromise = loadFirebaseConfig();
    await connectDb();
    mark('db-open');
    activateTab('schedule');
    // Cold launch and a push navigation restored from BFCache consume the explicit token once.
    consumeLocationNotificationIntent();
    // Only the config file and the sync bookkeeping are read here; the 600 KB Firebase SDK (when this device is signed in)
    // loads in the background and never delays the first screen. The account slot stays reserved but invisible until it
    // knows its final state, so it appears together with the page instead of after it.
    const accountReady = initCloud({ slot: document.querySelector('#account-slot'), getDb: () => app.db, reload, notify: showMessage, configPromise })
      .then(cloud => {
        app.cloud = cloud;
        for (const listener of app.pendingAuthListeners || []) cloud.onAuthChange(listener);
        // returned from the Google redirect started in the notification center (home-screen app): reopen it
        let reopen = false;
        try { reopen = localStorage.getItem('seigan48-reopen-notify') === '1'; localStorage.removeItem('seigan48-reopen-notify'); } catch { /* optional */ }
        if (reopen) pushAccess.refresh({ force: true }).then(access => { if (access.pro) activateTab('notifications'); }).catch(() => {});
      })
      .catch(() => { document.querySelector('#account-slot')?.setAttribute('hidden', ''); });
    // Local reads only (IndexedDB): the cached sales snapshot and lottery drafts are read in parallel with the schedule, so a tab
    // opened the instant the page appears can draw its content at once.
    // The sync-owner marker is only a hint for showing an INERT star at first paint. It grants no access and
    // contains no authenticated session; Firebase still decides when the real account button becomes usable.
    const provisionalReady = loadState(app.db).then(state => {
      const star = document.querySelector('[data-account-provisional]');
      if (star && state && star.closest('#account-slot')?.classList.contains('account-pending')) star.hidden = false;
    }).catch(() => {});
    await Promise.all([reload(), salesView.preload(), lotteryView.preload(), provisionalReady]);
    // reload() may invalidate an in-flight lottery prefetch in the Promise.all.
    // Await the current generation before revealing the first frame, so an
    // immediate lottery click can paint the cached rows synchronously.
    await lotteryView.preload();
    mark('schedule-rendered');
    await Promise.race([Promise.all([accountReady, pushConfigReady]), new Promise(resolve => setTimeout(resolve, ACCOUNT_SETTLE_MS))]);   // bell and account control appear with the page, not after it
    mark('account-settled');
    showMessage('', '');
    // One reveal: the schedule, header and statistics inputs are all in place before any content becomes visible.
    document.documentElement.dataset.appReady = 'true';   // lifts `html:not([data-app-ready]) .app-layout{visibility:hidden}`
    revealed = true;
    mark('revealed');
    prepareStatistics();
    whenIdle(() => { void salesView.prepare(); void lotteryView.prepare(); }, 3000);
  } catch (error) {
    showMessage(error.message || '無法開啟本機資料庫。', 'error');
    document.documentElement.dataset.appReady = 'error';
  }
}

/** `#review/2026` plays the year review (reached from the 2026 回顧 block, never on launch);
 *  `#review/2026?audit` is its data check. Both load only on demand. */
const REVIEW_HASH = /^#review\/(2026)(\?audit|\/audit)?$/;
let reviewModules = null;
let regenerateReview = false;
let initialReviewPage = 'cover';
function openReview({ regenerate = false, initialPageId = 'cover' } = {}) {
  regenerateReview = regenerate;
  initialReviewPage = initialPageId;
  location.hash = '#review/2026';
}
document.querySelector('[data-review-open]')?.addEventListener('click', () => openReview());
document.querySelector('[data-review-regenerate]')?.addEventListener('click', () => openReview({ regenerate: true }));
document.querySelector('[data-review-months]')?.addEventListener('click', () => openReview({ initialPageId: 'months' }));
function leaveReview() {
  if (location.hash.startsWith('#review')) history.replaceState(null, '', location.pathname + location.search);
  void routeReview();
}
async function routeReview() {
  const requested = location.hash;
  if (!reviewModules && !REVIEW_HASH.test(requested)) return;
  reviewModules ||= Promise.all([import('./ui/year-review/shell.mjs'), import('./ui/year-review/audit.mjs')]);
  const [shell, audit] = await reviewModules;
  if (location.hash !== requested) return;   // a newer navigation owns the screen
  const match = requested.match(REVIEW_HASH);
  if (!match || match[2]) shell.closeYearReview();
  if (!match?.[2]) audit.closeReviewAudit();
  if (!match || !app.db || !app.snapshot) return;
  const year = Number(match[1]);
  if (match[2]) await audit.openReviewAudit({ db: app.db, snapshot: app.snapshot, year });
  else {
    const regenerate = regenerateReview;
    regenerateReview = false;
    const firstPageId = initialReviewPage;
    initialReviewPage = 'cover';
    await shell.openYearReview({ db: app.db, snapshot: app.snapshot, year, regenerate, initialPageId: firstPageId, onClose: leaveReview, onGenerated: updateReviewEntry });
  }
}
window.addEventListener('hashchange', () => { void routeReview().catch(() => showMessage(reviewWording('entry.error'), 'error')); });

window.ticketlyReady = start();
window.ticketlyReady.then(() => {
  // Opening the site always lands on the schedule: a leftover review address (reload, bookmark) is dropped.
  const match = location.hash.match(REVIEW_HASH);
  if (match && !match[2]) history.replaceState(null, '', location.pathname + location.search);
  return routeReview();
}).catch(() => {});
