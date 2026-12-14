import { transferTicket } from '../services/tickets.mjs';
import { buildOfficialTransferDirectory, loadOfficialRoster, searchMembers } from '../services/member-directory.mjs';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

export function transferAvailable(row) {
  if (Number.isSafeInteger(row.remainingQuantity)) return row.remainingQuantity;
  if (Number.isSafeInteger(row.ownedQuantity)) return Math.max(0, row.ownedQuantity - (row.attendedQuantity || 0));
  return 0;
}

/**
 * Transfer dialog: source summary, searchable destination member (official roster only), part, quantity,
 * and a live preview of the resulting change. Nothing is written until the user presses the confirm button.
 */
export function openTransferDialog({ row, getSnapshot, getDb, preflight = async () => {}, onDone = async () => {}, loadRoster = loadOfficialRoster, host = document.body }) {
  const available = transferAvailable(row);
  const dialog = element('dialog', 'transfer-dialog');
  dialog.setAttribute('aria-labelledby', 'transfer-dialog-title');
  const form = element('form', 'transfer-form');
  form.method = 'dialog';
  const title = element('h3', '', '轉券');
  title.id = 'transfer-dialog-title';
  const memberName = row.member?.name || row.memberName || '成員';
  const venue = row.event?.venue || row.venue || '';
  const source = element('p', 'transfer-source',
    `${memberName} · ${row.eventName || row.event?.name || '活動'} · ${row.eventDate || row.event?.date || '日期待確認'}${venue ? ` · ${venue}` : ''} · 第 ${row.part} 部 · 可轉 ${available} 張`);

  const searchLabel = element('label', 'transfer-field');
  searchLabel.append(element('span', '', '目的成員（輸入姓名搜尋）'));
  const search = element('input');
  search.type = 'search';
  search.autocomplete = 'off';
  search.placeholder = '例：秋山由奈';
  search.setAttribute('aria-label', '搜尋目的成員');
  searchLabel.append(search);
  const results = element('div', 'transfer-results');
  results.setAttribute('role', 'listbox');
  results.setAttribute('aria-label', '成員搜尋結果');
  const rosterNote = element('p', 'transfer-roster-note', '正在載入共用官方成員名單…');
  rosterNote.setAttribute('role', 'status');
  rosterNote.setAttribute('aria-live', 'polite');

  const partLabel = element('label', 'transfer-field');
  partLabel.append(element('span', '', '目的部別'));
  const part = element('input');
  part.dataset.transferPart = 'true';
  part.type = 'number'; part.min = '1'; part.max = '99'; part.step = '1'; part.inputMode = 'numeric';
  part.value = String(row.part);
  partLabel.append(part);

  const quantityLabel = element('label', 'transfer-field');
  quantityLabel.append(element('span', '', `轉券張數（最多 ${available} 張）`));
  const quantity = element('input');
  quantity.dataset.transferQuantity = 'true';
  quantity.type = 'number'; quantity.min = '1'; quantity.max = String(available); quantity.step = '1'; quantity.inputMode = 'numeric';
  quantity.value = available > 0 ? '1' : '0';
  quantityLabel.append(quantity);

  const preview = element('p', 'transfer-preview', '');
  preview.setAttribute('role', 'status');
  preview.setAttribute('aria-live', 'polite');
  const error = element('p', 'transfer-error', '');
  error.setAttribute('role', 'alert');
  const actions = element('div', 'transfer-actions');
  const cancel = element('button', 'sub-button', '取消');
  cancel.type = 'button';
  cancel.dataset.transferCancel = 'true';
  const confirm = element('button', 'primary-button', '確認轉券');
  confirm.type = 'submit';
  confirm.dataset.transferConfirm = 'true';
  confirm.disabled = true;
  actions.append(cancel, confirm);
  form.append(title, source, searchLabel, results, rosterNote, partLabel, quantityLabel, preview, error, actions);
  dialog.append(form);
  host.append(dialog);

  let directory = [];
  let chosen = null;
  let rosterLoading = true;
  let officialAvailable = false;

  function validate() {
    const count = Number(quantity.value);
    const partNumber = Number(part.value);
    let message = '';
    if (!officialAvailable) message = '官方名單無法取得，請稍後再試。';
    else if (!chosen) message = '請選擇目的成員。';
    else if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > 99) message = '部別必須是 1 到 99 的整數。';
    else if (!Number.isSafeInteger(count) || count < 1) message = '轉券張數必須是 1 以上的整數。';
    else if (count > available) message = `最多只能轉出 ${available} 張尚未使用的券。`;
    else if (chosen.existing && String(chosen.id) === String(row.memberId) && partNumber === Number(row.part)) message = '目的成員與部別不可與來源相同。';
    preview.textContent = chosen && !message
      ? `預計：${memberName} 第 ${row.part} 部 −${count} 張 → ${chosen.name} 第 ${partNumber} 部 +${count} 張（同一活動、同一日期、同場地）`
      : '';
    error.textContent = !rosterLoading && !officialAvailable ? message : chosen ? message : '';
    confirm.disabled = Boolean(message);
  }

  function renderResults() {
    results.replaceChildren();
    if (rosterLoading) {
      results.append(element('p', 'transfer-empty', '正在載入共用成員名單…'));
      return;
    }
    if (!officialAvailable) {
      results.append(element('p', 'transfer-empty', '官方成員名單載入失敗，無法選擇轉券對象。'));
      return;
    }
    const matches = searchMembers(directory, search.value, { limit: 80 });
    if (!matches.length) results.append(element('p', 'transfer-empty', '官方名單找不到這位成員。'));
    for (const entry of matches) {
      const option = element('button', `transfer-option${chosen?.id === entry.id ? ' is-selected' : ''}`);
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(chosen?.id === entry.id));
      option.dataset.memberId = entry.id;
      option.append(element('strong', '', entry.name));
      option.addEventListener('click', () => { chosen = entry; renderResults(); validate(); });
      results.append(option);
    }
  }

  search.addEventListener('input', () => { if (chosen && search.value !== chosen.name) chosen = null; renderResults(); validate(); });
  part.addEventListener('input', validate);
  quantity.addEventListener('input', validate);
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    validate();
    if (confirm.disabled) return;
    confirm.disabled = true;
    try {
      await preflight(row);   // cloud: must be online, synced and the source unchanged elsewhere
      const snapshot = getSnapshot();
      await transferTicket(getDb(), row.id, chosen.existing ? chosen.id : '__new__', Number(part.value), Number(quantity.value),
        snapshot.revision, chosen.name);
      dialog.close();
      // The transfer is saved. If refreshing the screen fails, say so: this dialog is gone, so its error line is not visible.
      try { await onDone(`已轉出 ${quantity.value} 張給 ${chosen.name}（第 ${part.value} 部）。`); }
      catch { window.alert('轉券已完成，但畫面更新失敗。請重新整理頁面確認結果，不要重複轉券。'); }
    } catch (failure) {
      error.textContent = failure?.code === 'REVISION_CONFLICT'
        ? '資料已在其他分頁更新，請關閉後重新操作。' : (failure?.message || '無法完成轉券');
      confirm.disabled = false;
    }
  });

  renderResults();
  validate();
  if (available <= 0) error.textContent = '這筆券目前沒有可轉出的張數。';
  dialog.showModal();
  search.focus();
  // No transient "local-only" list while official snapshot loads.
  Promise.resolve().then(() => loadRoster()).then(roster => {
    if (!dialog.isConnected) return;
    const members = Array.isArray(roster?.members) ? roster.members : [];
    officialAvailable = Boolean(roster?.available && members.length);
    directory = officialAvailable ? buildOfficialTransferDirectory(getSnapshot().members || [], members) : [];
    rosterLoading = false;
    rosterNote.textContent = officialAvailable ? '已載入官方名單 ' + members.length + ' 位'
      : '官方成員名單暫時無法取得，無法轉券。';
    renderResults();
    validate();
  }).catch(() => {
    if (!dialog.isConnected) return;
    rosterLoading = false;
    officialAvailable = false;
    directory = [];
    chosen = null;
    rosterNote.textContent = '官方成員名單暫時無法取得，無法轉券。';
    renderResults();
    validate();
  });
  return dialog;
}
