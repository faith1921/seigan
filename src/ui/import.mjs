import { calculateStatistics } from '../services/statistics.mjs';
import { detectImportSource, prepareImport, confirmImport } from '../import/pipeline.mjs';
import { BACKUP_FORMAT, prepareBackupImport, restoreJsonBackup } from '../services/backup.mjs';
import { representedApplicationSourceIds } from '../services/tickets.mjs';
import { createReconcilePanel } from './withlive-reconcile.mjs';
import { guardNormalImport } from '../services/withlive-import-guard.mjs';

const SOURCE_LABELS = Object.freeze({
  official_shop_mail: 'Official Shop 抽選郵件',
  official_shop_details: 'Official Shop 応募詳細',
  withlive_physical: 'WithLIVE 實體電子券',
  withlive_online: 'WithLIVE 線上電子券',
});

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function button(text, action, className = 'sub-button') {
  const node = element('button', className, text);
  node.type = 'button';
  node.dataset.importAction = action;
  return node;
}

function currentRows(snapshot) {
  const events = new Map((snapshot?.events || []).map(row => [row.id, row]));
  const members = new Map((snapshot?.members || []).map(row => [row.id, row]));
  const ticketLots = (snapshot?.ticketLots || []).map(ticketLot => ({
    ...ticketLot,
    event: events.get(ticketLot.eventId) || null,
    member: members.get(ticketLot.memberId) || null,
  }));
  const represented = representedApplicationSourceIds(snapshot);
  const applicationRows = (snapshot?.applications || [])
    .filter(application => !application.source?.sourceRecordId || !represented.has(application.source.sourceRecordId))
    .map(application => ({ ...application, source: application.source || null }));
  return [...ticketLots.filter(row => !row.deletedAt), ...applicationRows];
}

/** One action: detect, validate, deduplicate, and save locally without an import preview. */
export function createImportView(root, { getDb, getSnapshot, onSaved = async () => {}, preflightTransfers }) {
  let inFlight = false;
  const shell = element('div', 'import-view import-one-step');
  const paste = document.createElement('textarea');
  paste.className = 'import-textarea';
  paste.maxLength = 1_000_000;
  paste.autocomplete = 'off';
  paste.spellcheck = false;
  paste.placeholder = '貼上 Official Shop 抽選郵件／応募詳細，或 WithLIVE 實體／線上電子券完整內容…';
  paste.setAttribute('aria-label', '貼上要新增的完整資料');
  const submit = button('匯入資料', 'submit', 'primary-button');
  submit.classList.add('import-submit');
  const status = element('p', 'import-status', '');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const warning = element('p', 'import-warning import-partial-warning');
  warning.hidden = true;
  warning.setAttribute('role', 'alert');

  // Keep the uncommon reconciliation tool tucked away until explicitly expanded.
  const modeBox = element('details', 'reconcile-mode reconcile-disclosure');
  const modeSummary = element('summary', 'reconcile-disclosure-summary', '進階 · WithLIVE 券數更動');
  const modeOptions = element('div', 'reconcile-disclosure-options');
  const modeNote = element('p', 'reconcile-mode-note',
    '更新中選或原本的 WithLIVE 券數有增減時使用。貼上新的 WithLIVE 券清單，系統會先比對增減；確認後才更新持券。一般第一次新增券請直接使用「匯入資料」。');
  const modeLabel = element('label', 'reconcile-mode-toggle');
  const modeCheckbox = document.createElement('input');
  modeCheckbox.type = 'checkbox';
  modeCheckbox.dataset.reconcileMode = 'true';
  modeLabel.append(modeCheckbox, element('span', '', '啟用 WithLIVE 更新比對'));
  const completeLabel = element('label', 'reconcile-complete-toggle');
  const completeCheckbox = document.createElement('input');
  completeCheckbox.type = 'checkbox';
  completeCheckbox.dataset.reconcileComplete = 'true';
  completeLabel.append(completeCheckbox, element('span', '', '這是完整清單（我貼的是這幾天全部的券）'));
  completeLabel.hidden = true;
  const completeHelp = element('div', 'reconcile-complete-help');
  completeHelp.hidden = true;
  for (const line of [
    '勾選：以你貼上的內容為準。貼上內容有的日期，清單沒列出的 WithLIVE 券會視為已不存在，張數變少的券位也會視為減少；兩者預設都已勾選，可逐項取消。',
    '不勾選：只比對清單裡有的券，沒出現的券一律不動。只貼部分券時請不要勾選。',
    '不受影響：沒有出現在貼上內容的日期、另一種格式（線上／實體）、還沒對到 WithLIVE 的官店中選券。',
    '按「確認並套用變動」前只是預覽。套用後不會刪除任何券紀錄，用「撤銷最近一次更新」可以完整還原。',
  ]) completeHelp.append(element('p', '', line));
  modeOptions.append(modeNote, modeLabel, completeLabel, completeHelp);
  modeBox.append(modeSummary, modeOptions);
  shell.append(paste, submit, modeBox, status, warning);
  const reconcile = createReconcilePanel(shell, { getDb, getSnapshot, onSaved, preflightTransfers });
  root.replaceChildren(shell);

  function applyMode() {
    const on = modeCheckbox.checked;
    submit.textContent = on ? '比對 WithLIVE 券數' : '匯入資料';
    completeLabel.hidden = !on;
    completeHelp.hidden = !on;
    shell.classList.toggle('is-reconcile-mode', on);
    if (!on) reconcile.close();
    status.textContent = '';
    warning.hidden = true;
  }
  modeCheckbox.addEventListener('change', applyMode);
  modeBox.addEventListener('toggle', () => {
    // Collapsing the advanced tool returns to the normal import, but never discards a pending comparison.
    if (modeBox.open || !modeCheckbox.checked || reconcile.active) return;
    modeCheckbox.checked = false;
    completeCheckbox.checked = false;
    applyMode();
  });

  function compareWithLive() {
    const raw = paste.value;
    if (!raw.trim()) { status.textContent = '請先貼上 WithLIVE 券清單。'; paste.focus(); return; }
    if (!getDb()) { status.textContent = '本機資料庫尚未準備好，原始內容已保留。'; return; }
    status.textContent = '';
    reconcile.compare(raw, { complete: completeCheckbox.checked }, (text, meta) => {
      status.textContent = text;
      if (meta?.done) paste.value = '';
    });
  }

  async function importPasted() {
    if (inFlight) return;
    if (modeCheckbox.checked) { compareWithLive(); return; }
    const raw = paste.value;
    if (!raw.trim()) {
      status.textContent = '請先貼上完整資料。';
      paste.focus();
      return;
    }
    const db = getDb();
    if (!db) {
      status.textContent = '本機資料庫尚未準備好，原始內容已保留。';
      return;
    }
    inFlight = true;
    submit.disabled = true;
    warning.hidden = true;
    try {
      const snapshot = getSnapshot();
      const beforeQuantity = calculateStatistics(snapshot).summary.ownedQuantity;
      const detected = detectImportSource(raw);
      const prepared = await prepareImport(raw, {
        existingRecords: currentRows(snapshot),
        legacyParser: globalThis.TicketlyTools?.parseOfficialMail,
      });
      const invalid = prepared.records.filter(record => !record.valid);
      const hasUnprocessed = invalid.length > 0 || prepared.warnings.length > 0 || prepared.records.length === 0;
      if (!prepared.records.length) {
        status.textContent = prepared.warnings[0] || `無法辨識資料來源（${detected.confidence === 'none' ? '未辨識' : '格式有誤'}）；原始內容已保留。`;
        return;
      }

      const validRecords = prepared.records.filter(record => record.valid);

      // Slots that WithLIVE reconcile already manages must not be counted a second time by the quick import.
      const verdict = guardNormalImport(prepared, snapshot);
      const skipped = new Set([...verdict.reflected, ...verdict.blocked].map(record => record.sourceRecordId));
      const wanted = validRecords.filter(record => !skipped.has(record.sourceRecordId));
      if (!wanted.length && skipped.size) {
        status.textContent = verdict.blocked.length ? '未寫入：這些券位已由「WithLIVE 更新比對」管理。' : '未寫入：內容已由更新比對反映。';
        warning.textContent = verdict.messages.join(' ');
        warning.hidden = false;
        if (!verdict.blocked.length) paste.value = '';
        return;
      }
      const result = await confirmImport(db, prepared, skipped.size ? { recordIds: wanted.map(record => record.sourceRecordId) } : {}, snapshot.revision);
      // The import is committed: a failed screen refresh must not be reported as a failed import.
      try { await onSaved(); } catch {
        status.textContent = '匯入已寫入，但畫面更新失敗。請重新整理頁面確認結果，不要重複貼上。';
        paste.value = '';
        return;
      }

      const addedQuantity = Math.max(0, calculateStatistics(getSnapshot()).summary.ownedQuantity - beforeQuantity);
      const refreshed = (result.updatedLots || 0) + (result.updatedApplications || 0);
      if (addedQuantity > 0) status.textContent = `已新增 ${addedQuantity.toLocaleString('zh-Hant-TW')} 張券` + (refreshed ? `；另更新 ${refreshed} 筆既有資料` : '');
      else if (result.savedApplications > 0) status.textContent = prepared.records.some(record => record.application?.wonQuantity == null)
        ? '申請資料已保存，券數待確認。' : '申請結果已保存，沒有新增券。';
      else if (refreshed > 0) status.textContent = `已更新 ${refreshed} 筆既有資料，沒有新增券。`;
      else if (result.skippedDeleted > 0) status.textContent = '這些券已在回收桶，未寫入；請先到資料管理復原。';
      else status.textContent = '沒有新增券資料；原始內容已保留。';

      if (verdict.messages.length) {
        warning.textContent = verdict.messages.join(' ');
        warning.hidden = false;
      }
      if (hasUnprocessed || verdict.blocked.length) {
        warning.textContent = [verdict.messages.join(' '), hasUnprocessed ? '部分內容未處理；原始貼上內容已保留。請核對內容後再操作，已儲存的券會以這次貼上的內容更新。' : '']
          .filter(Boolean).join(' ');
        warning.hidden = false;
      } else if (!hasUnprocessed && (result.saved > 0 || skipped.size)) paste.value = '';
    } catch (error) {
      if (error?.code === 'REVISION_CONFLICT') {
        await onSaved();
        status.textContent = '資料已在其他分頁更新；原始內容已保留，請再按一次「匯入資料」。';
        return;
      }
      status.textContent = error?.message || '無法完成匯入；原始內容已保留，請稍後再試。';
    } finally {
      inFlight = false;
      submit.disabled = false;
    }
  }

  submit.addEventListener('click', importPasted);
  return { import: importPasted, getText: () => paste.value };
}

/** Separate full-backup restore flow; it never appears on the paste-import page. */
export function createBackupImportView(root, { getDb, getSnapshot, onSaved = async () => {}, liveDb = async () => getDb() }) {
  let preview = null;
  let previewRevision = null;
  const shell = element('div', 'import-view backup-import-view');
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = '.json';
  picker.hidden = true;
  picker.setAttribute('aria-label', '選擇備份檔');
  const choose = button('選擇備份檔', 'pick-backup');
  const status = element('p', 'import-status', '');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const previewRoot = element('div', 'import-preview');
  shell.append(choose, picker, status, previewRoot);
  root.replaceChildren(shell);

  function renderPreview() {
    previewRoot.replaceChildren();
    if (!preview) return;
    const heading = element('div', 'import-preview-heading');
    const count = preview.summary?.recordCount ?? 0;
    heading.append(element('h3', '', '完整備份預覽'));
    heading.append(element('p', '', `${count.toLocaleString('zh-Hant-TW')} 筆資料`));
    previewRoot.append(heading);
    for (const message of preview.warnings || []) previewRoot.append(element('p', 'import-warning', message));
    previewRoot.append(element('p', 'import-summary', '還原會取代目前全部紀錄。'));
    previewRoot.append(button('確認完整還原', 'restore', 'danger-button'));
  }

  async function prepareBackup(file) {
    try {
      const snapshot = getSnapshot();
      previewRevision = Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null;
      preview = await prepareBackupImport(file);
      status.textContent = '備份已驗證，確認後將取代本機現有紀錄。';
      renderPreview();
    } catch (error) {
      preview = null;
      renderPreview();
      status.textContent = error?.message || '備份檔無法驗證。';
    }
  }

  async function restoreBackup() {
    if (preview?.kind !== BACKUP_FORMAT) return;
    // One press of 確認完整還原 is the confirmation (owner decision); when signed in, the result syncs to the cloud.
    if (!Number.isSafeInteger(previewRevision)) throw new Error('請重新預覽備份後再還原。');
    await restoreJsonBackup(await liveDb(), preview, previewRevision);
    preview = null;
    previewRevision = null;
    renderPreview();
    status.textContent = '完整備份已還原。';
    // The restore is committed: a failed screen refresh must not be reported as a failed restore.
    try { await onSaved(); } catch { status.textContent += ' 但畫面更新失敗，請重新整理頁面。'; }
  }

  shell.addEventListener('click', async event => {
    const action = event.target.closest('button[data-import-action]')?.dataset.importAction;
    if (!action) return;
    try {
      if (action === 'pick-backup') picker.click();
      if (action === 'cancel') { preview = null; previewRevision = null; renderPreview(); status.textContent = '已取消，沒有寫入資料。'; }
      if (action === 'restore') await restoreBackup();
    } catch (error) {
      status.textContent = error?.code === 'REVISION_CONFLICT'
        ? '資料已在其他分頁更新；請重新選擇備份後再試。'
        : error?.message || '無法完成備份還原。';
    }
  });
  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (file) await prepareBackup(file);
  });
  return { getPreview: () => preview };
}
