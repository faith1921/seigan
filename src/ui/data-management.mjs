import { askConfirm } from './sync-dialog.mjs';
import { exportJsonBackup, serializeJsonBackup } from '../services/backup.mjs';
import { joinTicketRows, joinDeletedRows, loadTicketSnapshot } from '../services/tickets.mjs';
import { mapUnattendedScheduleRows } from '../services/schedule-export.mjs';
import { buildScheduleCalendar } from '../services/calendar-export.mjs';
import { createBackupImportView } from './import.mjs';
import { clearAllTicketlyData } from '../services/reset.mjs';
import { inspectRecycleBin, repairRecycleBin } from '../services/recycle-bin.mjs';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeButton(text, action, className = 'sub-button') {
  const node = element('button', className, text);
  node.type = 'button';
  node.dataset.dataAction = action;
  return node;
}

function dataSection(title, open = false) {
  const details = element('details', 'data-section');
  details.open = open;
  const summary = element('summary', 'data-section-summary');
  summary.append(element('span', '', title), element('span', 'data-section-chevron', '⌄'));
  const content = element('div', 'data-section-content');
  details.append(summary, content);
  return { details, content };
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function eventDate(ticket) {
  const confirmed = ticket.event?.dateConfidence === 'confirmed' ? ticket.event.date : '';
  return confirmed || ticket.eventDate || ticket.event?.date || '日期待確認';
}

/** Local calendar day for file names (toISOString() is UTC: before 08:00 in Taiwan it names yesterday). */
const localDay = () => new Date().toLocaleDateString('en-CA');

export function createDataManagementView(root, { getDb, liveDb, getSnapshot, onSaved = async () => {}, beforeDestructive = async () => true, afterClear = async () => {} }) {
  const shell = element('div', 'data-management');

  const exportSection = dataSection('匯出與備份');
  const exportHelp = element('div', 'export-help');
  for (const [label, description] of [
    ['Excel', '未參加券日程，包含已確認的日本時間。'],
    ['Google 日曆', '依成員及部別建立事件，帶入活動名稱、時間與地點。'],
    ['JSON 備份', '保留完整券紀錄、歷史與回收桶。'],
  ]) {
    const row = element('p', 'export-help-row');
    row.append(element('strong', '', label), element('span', '', description));
    exportHelp.append(row);
  }
  exportSection.content.append(exportHelp);
  const exportActions = element('div', 'data-actions');
  const scheduleButton = makeButton('匯出未參加券日程（Excel）', 'export-xlsx', 'sub-button export-soft-button');
  const calendarButton = makeButton('匯出 Google 日曆（.ics）', 'export-ics', 'sub-button export-soft-button');
  const jsonButton = makeButton('下載完整 JSON 備份', 'export-json', 'sub-button export-soft-button');
  exportActions.append(scheduleButton, calendarButton, jsonButton);
  const exportStatus = element('p', 'data-status', '所有匯出檔案都在此瀏覽器產生，不會上傳至伺服器。');
  exportStatus.setAttribute('role', 'status');
  exportStatus.setAttribute('aria-live', 'polite');
  exportSection.content.append(exportActions, exportStatus);

  const restoreSection = dataSection('完整備份還原');
  const backupRoot = element('div', '');
  restoreSection.content.append(backupRoot);
  const backupImportView = createBackupImportView(backupRoot, { getDb, liveDb, getSnapshot, onSaved });

  const recycleSection = dataSection('回收桶與轉券紀錄');
  const recycleList = element('div', 'data-recycle-list');
  const repairBox = element('div', 'data-recycle-repair');
  repairBox.hidden = true;
  const repairText = element('p', 'data-note', '');
  const repairButton = makeButton('修復回收桶一致性', 'repair-recycle');
  const repairStatus = element('p', 'data-status', '');
  repairStatus.setAttribute('role', 'status');
  repairStatus.setAttribute('aria-live', 'polite');
  repairBox.append(repairText, repairButton, repairStatus);
  recycleSection.content.append(repairBox, recycleList);
  const resetSection = dataSection('全部清空');
  resetSection.details.classList.add('data-danger-section');
  resetSection.content.append(element('p', 'data-note', '永久清除這個網址在本瀏覽器保存的所有券紀錄、申請、抽選草稿、回收桶及舊版資料。無法復原。請先下載完整 JSON 備份。其他網址的資料不受影響。'));
  const resetButton = makeButton('清空全部本機資料', 'clear-all-data', 'danger-button');
  const resetStatus = element('p', 'data-status', '');
  resetStatus.setAttribute('role', 'status');
  resetStatus.setAttribute('aria-live', 'polite');
  resetSection.content.append(resetButton, resetStatus);
  shell.append(exportSection.details, restoreSection.details, recycleSection.details, resetSection.details);
  root.replaceChildren(shell);

  function renderRecovery() {
    recycleList.replaceChildren();
    const snapshot = getSnapshot() || {};
    const issues = inspectRecycleBin(snapshot);
    repairBox.hidden = issues.count === 0;
    if (issues.count) {
      repairText.textContent = `偵測到 ${issues.count} 筆回收桶狀態不一致（已標記刪除但沒有回收桶紀錄 ${issues.missingTombstone.length} 筆；回收桶紀錄指向未刪除的券 ${issues.strayActive.length} 筆）。在修復前無法下載 JSON 備份。修復只會補齊或標記回收桶紀錄，不會刪除任何券。`;
    }
    const members = new Map((snapshot.members || []).map(member => [String(member.id), member.name]));
    const deleted = joinDeletedRows(snapshot);
    for (const entry of deleted) {
      const card = element('div', 'data-recovery-row');
      const record = entry.ticket;
      card.append(element('span', '', `${eventDate(record)} · ${record.member?.name || '成員'} · 第${record.part || '?'}部`));
      const restore = element('button', 'sub-button', '復原');
      restore.type = 'button'; restore.dataset.action = 'restore'; restore.dataset.deletionId = entry.id;
      card.append(restore);
      recycleList.append(card);
    }
    for (const transfer of (snapshot.transfers || []).filter(row => !row.reversedAt).reverse()) {
      const card = element('div', 'data-recovery-row');
      card.append(element('span', '', `${transfer.eventDate} · ${members.get(String(transfer.fromMemberId)) || '原成員'} → ${members.get(String(transfer.toMemberId)) || '目的成員'} · 第${transfer.toPart}部 · ${transfer.quantity}張`));
      recycleList.append(card);
    }
    if (!recycleList.childElementCount) recycleList.append(element('p', 'data-note', '目前沒有待復原或轉券紀錄。'));
  }

  async function exportXlsx() {
    const rows = mapUnattendedScheduleRows(getSnapshot());
    if (!rows.length) { exportStatus.textContent = '目前沒有符合條件的未參加券可以匯出。'; return; }
    const exporter = globalThis.TicketlyTools?.exportSchedule;
    if (typeof exporter !== 'function') { exportStatus.textContent = 'Excel 匯出器尚未載入；請重新整理頁面後再試。'; return; }
    const blob = exporter(rows);
    downloadBlob(blob, `星願_未參加券日程_${localDay()}.xlsx`);
    exportStatus.textContent = `已匯出 ${rows.length} 筆未參加券日程；沒有加入歷史紀錄或私人識別碼。`;
  }

  async function exportIcs() {
    const result = buildScheduleCalendar(getSnapshot());
    if (!result.count) {
      exportStatus.textContent = '目前沒有符合條件的未參加未來活動可匯出至 Google 日曆。';
      return;
    }
    downloadBlob(new Blob([result.text], { type: 'text/calendar;charset=utf-8' }),
      `星願_未來日程_${localDay()}.ics`);
    exportStatus.textContent = `已產生 ${result.count} 個 Google 日曆事件${result.allDayCount ? `；其中 ${result.allDayCount} 個時段待確認，以全天事件標示` : ''}。下載後可至 Google 日曆的匯入功能加入。`;
  }

  async function exportJson() {
    const db = getDb();
    const archive = await exportJsonBackup(db);
    const serialized = serializeJsonBackup(archive);
    downloadBlob(new Blob([serialized], { type: 'application/json;charset=utf-8' }),
      `星願_完整備份_${localDay()}.json`);
    exportStatus.textContent = '完整 JSON 備份已在此瀏覽器產生，可於「完整備份還原」選擇檔案。';
  }

  async function repairRecycle() {
    const shown = getSnapshot();
    const issues = inspectRecycleBin(shown);
    if (!issues.count) { repairStatus.textContent = '回收桶已一致，不需要修復。'; return; }
    if (!window.confirm(`將補齊 ${issues.missingTombstone.length} 筆缺少的回收桶紀錄，並把 ${issues.strayActive.length} 筆指向未刪除券的紀錄標為已復原。不會刪除任何券。要繼續嗎？`)) {
      repairStatus.textContent = '已取消，資料沒有變動。';
      return;
    }
    const result = await repairRecycleBin(getDb(), shown, shown.revision);
    repairStatus.textContent = `已修復 ${result.repaired} 筆回收桶紀錄。`;
    await onSaved();
  }

  let clearedAll = false; // after a successful wipe the button stays disabled until the page reloads
  async function resetAllData() {
    // Signed in: the sync layer shows the one combined confirmation and detaches the device. Otherwise ask here.
    // One dialog either way: the sync layer asks when signed in, otherwise the same dialog is shown here.
    let gate = await beforeDestructive('reset');
    if (gate === true) gate = await askConfirm({ title: '清空全部資料', confirmLabel: '清空全部資料', lines: ['無法復原。'] });
    if (gate === false) {
      resetStatus.textContent = '已取消清空，資料沒有變動。';
      return;
    }
    const shownRevision = getSnapshot()?.revision;
    const current = await loadTicketSnapshot(getDb());
    if (current.revision !== shownRevision) {
      const error = new Error('資料已由其他分頁更新。請重新整理頁面再清空，以免誤刪。');
      error.code = 'REVISION_CONFLICT';
      throw error;
    }
    // The transaction itself re-checks the revision the user was looking at, closing the read-to-write window.
    await clearAllTicketlyData(getDb(), shownRevision, window.localStorage);
    clearedAll = true;
    if (gate === 'synced-clear') await afterClear();
    // The data is already gone: a failed screen refresh must still lead to the reload, not to a "clear failed" message.
    try { await onSaved(); } catch { /* the reload below rebuilds the screen */ }
    resetStatus.textContent = '本機資料已全部清空，即將重新載入。';
    window.setTimeout(() => window.location.reload(), 1800);
  }

  shell.addEventListener('click', async event => {
    const target = event.target.closest('button[data-data-action]');
    if (!target) return;
    target.disabled = true;
    try {
      if (target.dataset.dataAction === 'export-xlsx') await exportXlsx();
      if (target.dataset.dataAction === 'export-ics') await exportIcs();
      if (target.dataset.dataAction === 'export-json') await exportJson();
      if (target.dataset.dataAction === 'repair-recycle') await repairRecycle();
      if (target.dataset.dataAction === 'clear-all-data') await resetAllData();
    } catch (error) {
      if (['export-ics', 'export-xlsx', 'export-json'].includes(target.dataset.dataAction)) {
        const failedExport = { 'export-ics': '無法產生日曆檔（.ics）。', 'export-xlsx': '無法產生 Excel 檔。', 'export-json': '無法產生 JSON 備份。' };
        exportStatus.textContent = error?.message || failedExport[target.dataset.dataAction];
      } else if (target.dataset.dataAction === 'repair-recycle') {
        repairStatus.textContent = error?.code === 'REVISION_CONFLICT'
          ? '資料已由其他分頁更新；請重新整理後再修復。' : (error?.message || '修復失敗，資料沒有變動。');
      } else if (target.dataset.dataAction === 'clear-all-data') {
        resetStatus.textContent = error?.message || '清空失敗，請重新整理並檢查資料。';
      } else exportStatus.textContent = error?.message || '無法完成這項資料管理操作。';
    } finally {
      if (target.isConnected && !(clearedAll && target.dataset.dataAction === 'clear-all-data')) target.disabled = false;
    }
  });

  return {
    backupImportView,
    refresh: () => { renderRecovery(); },
  };
}
