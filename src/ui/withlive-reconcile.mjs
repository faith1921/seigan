import { prepareReconcile, defaultDecisions, confirmReconcile } from '../services/withlive-reconcile.mjs';
import { NEGATIVE_REASONS, POSITIVE_REASONS, REASON_LABELS } from '../domain/withlive-ledger.mjs';
import { calculateStatistics } from '../services/statistics.mjs';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

const STATUS_TEXT = Object.freeze({
  increase: '增加', new: '新增', usage: '使用狀態', special: '特典抽選結果更新', decrease: '減少', absent: '清單中未出現', unchanged: '無變動',
  pending: '現有券數未確認，暫不處理', ambiguous: '對應不明確，暫不處理',
});

const displayPart = slot => slot.partLabel === '振替部' ? `振替部${slot.sessionTime ? ' ' + slot.sessionTime : ''}` : `第 ${slot.part} 部`;

function quantityText(item) {
  if (item.status === 'special') {
    const confirmed = ['pending', 'inferred'].includes(item.specialBefore.state)
      ? ' · 抽選狀態 → 已抽選（確認）' : '';
    return `${item.current} 張持券不變${confirmed} · 特典中選 ${item.specialBefore.wins} → ${item.specialAfter.wins} 張`;
  }
  if (item.status === 'absent') return `${item.current} → 0 · 減少 ${-item.delta} 張（此次清單未出現）`;
  const used = item.usedDelta > 0 ? ` · 另有 ${item.usedDelta} 張標記為已使用` : '';
  if (item.delta === 0) return `${item.current} → ${item.observed} · 數量不變${used}`;
  const verb = item.delta > 0 ? `${item.status === 'new' ? '新增' : '增加'} ${item.delta} 張` : item.delta < 0 ? `減少 ${-item.delta} 張` : '無變動';
  return `${item.current} → ${item.observed} · ${verb}${used}`;
}

/**
 * Preview and confirmation UI for WithLIVE reconcile mode. It never writes while previewing; the single
 * confirm button commits everything in one revision-guarded transaction.
 */
/** Short name of the product within an event title, e.g. 「…（パシフィコ横浜/色紙サイン）」 -> 色紙サイン. */
function productLabel(item) {
  const name = String(item.slot.eventName || '');
  const match = name.match(/[／/]([^／/）)]+)[）)]\s*$/);
  return match ? match[1] : name;
}

function renderItemRow(item, defaults, reasonSelect) {
  const row = element('div', `reconcile-row reconcile-${item.status}`);
  row.dataset.reconcileItem = item.id;
  const label = element('label', 'reconcile-include');
  const box = element('input');
  box.type = 'checkbox';
  box.dataset.reconcileInclude = item.id;
  const selectable = ['increase', 'new', 'decrease', 'absent', 'usage', 'special'].includes(item.status);
  box.checked = selectable && defaults.include[item.id] === true;
  box.disabled = !selectable;
  box.setAttribute('aria-label', `納入此次更新：${item.slot.memberName} ${displayPart(item.slot)}`);
  const text = element('span', 'reconcile-text');
  text.append(element('strong', '', `${item.slot.memberName} · ${displayPart(item.slot)}`),
    element('small', '', selectable ? quantityText(item) : `${item.current} → ${item.observed} · ${STATUS_TEXT[item.status]}`));
  label.append(box, text);
  row.append(label);
  if (selectable) {
    if (item.status !== 'special') row.append(reasonSelect(item));
    if (item.venueMismatch) row.append(element('small', 'reconcile-risk', '同日同成員同部別已有券但場地名稱不同，可能是同一批券；確認後才勾選'));
    if (item.previouslyDeleted) row.append(element('small', 'reconcile-risk', '這筆券你曾移至回收桶；需要你勾選才會重新計入'));
  }
  return row;
}

export function createReconcilePanel(root, { getDb, getSnapshot, onSaved = async () => {}, preflightTransfers }) {
  const panel = element('section', 'reconcile-panel');
  panel.hidden = true;
  panel.setAttribute('aria-label', 'WithLIVE 更新比對結果');
  root.append(panel);
  let preview = null;
  let inFlight = false;
  let notify = () => {};

  function close() { preview = null; panel.hidden = true; panel.replaceChildren(); }

  function chip(label, value) {
    const node = element('div', 'reconcile-chip');
    node.append(element('span', '', label), element('strong', '', value));
    return node;
  }

  function reasonSelect(item) {
    const select = element('select', 'reconcile-reason');
    select.dataset.reconcileReason = item.id;
    select.setAttribute('aria-label', `${item.slot.memberName} ${displayPart(item.slot)}的變動原因`);
    for (const reason of (item.delta > 0 ? POSITIVE_REASONS : NEGATIVE_REASONS).filter(value => value !== 'unconfirmed')) {
      const option = element('option', '', REASON_LABELS[reason]);
      option.value = reason;
      select.append(option);
    }
    select.value = 'other';
    return select;
  }

  function render(result) {
    panel.replaceChildren();
    panel.hidden = false;
    const modeBanner = element('p', 'reconcile-banner', 'WithLIVE 更新比對模式：以下只是預覽，按下「確認並套用變動」前不會修改任何資料。');
    panel.append(modeBanner);
    if (!result.ok) {
      panel.append(element('p', 'import-warning', result.error));
      for (const warning of result.warnings.slice(0, 8)) panel.append(element('p', 'reconcile-warning-line', warning));
      return;
    }
    const s = result.summary;
    const summary = element('div', 'reconcile-summary');
    summary.append(chip('新增券', `${s.increase} 張`), chip('減少券', `${s.decrease} 張`), chip('無變動', `${s.unchanged} 筆`),
      chip('疑似轉券', `${s.transferGroups} 組`), chip('待確認', `${s.pending} 筆`));
    if (s.usage) summary.append(chip('已使用', `${s.usage} 張`));
    if (result.items.some(item => item.status === 'special')) summary.append(chip('特典結果更新', `${result.items.filter(item => item.status === 'special').length} 筆`));
    panel.append(summary);
    if (!s.changed && !s.pending) {
      panel.append(element('p', 'reconcile-empty', '與目前記錄完全一致，沒有需要更新的券。'));
      const done = element('button', 'sub-button', '關閉');
      done.type = 'button';
      done.addEventListener('click', () => { close(); notify('比對完成，沒有變動。', { done: true }); });
      panel.append(done);
      return;
    }

    const itemsById = new Map(result.items.map(item => [item.id, item]));
    const defaults = defaultDecisions(result);
    const shown = result.items.filter(item => item.status !== 'unchanged');
    // One heading per date, rows in part order across every product of that day. When the day has more than
    // one product (e.g. different sign perks), each row carries a small product tag instead of its own block.
    const days = new Map();
    for (const item of shown) {
      if (!days.has(item.slot.date)) days.set(item.slot.date, []);
      days.get(item.slot.date).push(item);
    }
    const partOrder = item => item.slot.part ?? Infinity;
    const byPartThenName = (a, b) => (partOrder(a) - partOrder(b) || 0)
      || (a.slot.partLabel || '').localeCompare(b.slot.partLabel || '', 'ja')
      || (a.slot.sessionTime || '').localeCompare(b.slot.sessionTime || '')
      || a.slot.memberName.localeCompare(b.slot.memberName, 'ja');
    for (const date of [...days.keys()].sort()) {
      const rows = days.get(date).sort(byPartThenName);
      const products = new Set(rows.map(item => productLabel(item)));
      const day = element('details', 'reconcile-day');
      day.open = true;
      const head = element('summary', 'reconcile-day-head');
      head.append(element('strong', '', date));
      const venues = new Set(rows.map(item => [item.slot.eventName, item.slot.venue].filter(Boolean).join(' · ')));
      if (venues.size === 1) {
        const [label] = [...venues];
        if (label) head.append(element('small', '', label));
      }
      day.append(head);
      for (const item of rows) {
        const row = renderItemRow(item, defaults, reasonSelect);
        if (products.size > 1) row.querySelector('.reconcile-text strong')?.after(element('em', 'reconcile-product-tag', productLabel(item)));
        day.append(row);
      }
      panel.append(day);
    }

    const unchanged = result.items.filter(item => item.status === 'unchanged');
    if (unchanged.length) {
      const folded = element('details', 'reconcile-unchanged');
      folded.append(element('summary', '', `無變動的 ${unchanged.length} 筆`));
      for (const item of unchanged) folded.append(element('p', 'reconcile-unchanged-line', `${item.slot.date} · ${item.slot.memberName} ${displayPart(item.slot)} · ${item.observed} 張`));
      panel.append(folded);
    }

    if (result.suggestions.length) {
      const box = element('section', 'reconcile-transfers');
      box.append(element('h4', '', '疑似轉券'), element('p', 'reconcile-note', '同一天有人減少、有人增加且張數相符。確認後會記為轉券並與轉券紀錄連動，不會另外重複增減。'));
      // Transfer suggestions temporarily force both ends to be included. Preserve each user's
      // original choices until the LAST overlapping suggestion is deselected.
      const beforeTransferLock = new Map();
      const syncTransferLocks = () => {
        const locked = new Set();
        for (const other of panel.querySelectorAll('[data-reconcile-transfer]')) {
          if (!other.checked) continue;
          const used = result.suggestions.find(entry => entry.id === other.dataset.reconcileTransfer);
          if (used) { locked.add(used.fromId); locked.add(used.toId); }
        }
        for (const id of new Set(result.suggestions.flatMap(suggestion => [suggestion.fromId, suggestion.toId]))) {
          const include = panel.querySelector(`[data-reconcile-include="${CSS.escape(id)}"]`);
          const reason = panel.querySelector(`[data-reconcile-reason="${CSS.escape(id)}"]`);
          if (!include || !reason) continue;
          if (locked.has(id)) {
            if (!beforeTransferLock.has(id)) beforeTransferLock.set(id, { checked: include.checked, reason: reason.value });
            include.checked = true;
            include.disabled = true;
            reason.disabled = true;
          } else {
            const original = beforeTransferLock.get(id);
            if (original) {
              include.checked = original.checked;
              reason.value = original.reason;
              beforeTransferLock.delete(id);
            }
            include.disabled = false;
            reason.disabled = false;
          }
        }
      };
      for (const suggestion of result.suggestions) {
        const from = itemsById.get(suggestion.fromId);
        const to = itemsById.get(suggestion.toId);
        const label = element('label', 'reconcile-transfer');
        const box2 = element('input');
        box2.type = 'checkbox';
        box2.dataset.reconcileTransfer = suggestion.id;
        box2.addEventListener('change', syncTransferLocks);
        label.append(box2, element('span', '', `${from.slot.memberName} ${displayPart(from.slot)} → ${to.slot.memberName} ${displayPart(to.slot)} · ${suggestion.quantity} 張`));
        box.append(label);
      }
      panel.append(box);
    }

    const status = element('p', 'import-status reconcile-status', '');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const actions = element('div', 'reconcile-actions');
    const cancel = element('button', 'sub-button', '取消，不修改資料');
    cancel.type = 'button';
    cancel.dataset.reconcileCancel = 'true';
    const apply = element('button', 'primary-button', '確認並套用變動');
    apply.type = 'button';
    apply.dataset.reconcileApply = 'true';
    actions.append(cancel, apply);
    panel.append(status, actions);

    cancel.addEventListener('click', () => { close(); notify('已取消，沒有修改任何資料。'); });
    apply.addEventListener('click', async () => {
      if (inFlight) return;
      const decisions = defaultDecisions(result);
      for (const box3 of panel.querySelectorAll('[data-reconcile-include]')) decisions.include[box3.dataset.reconcileInclude] = box3.checked;
      for (const select of panel.querySelectorAll('[data-reconcile-reason]')) decisions.reason[select.dataset.reconcileReason] = select.value;
      for (const box3 of panel.querySelectorAll('[data-reconcile-transfer]')) decisions.transfers[box3.dataset.reconcileTransfer] = box3.checked;
      if (!Object.values(decisions.include).some(Boolean)) { status.textContent = '請至少勾選一項要套用的變動，或選擇取消。'; return; }
      inFlight = true;
      apply.disabled = true; cancel.disabled = true;
      let committed = false;
      try {
        const outcome = await confirmReconcile(getDb(), result, decisions, { preflight: preflightTransfers });
        committed = true; // from here on the data IS written, whatever the screen refresh does
        await onSaved();
        // Compute everything before close(): once the panel is emptied its status line is gone, so a late
        // failure would have nowhere to show its message.
        const total = calculateStatistics(getSnapshot()).summary.ownedQuantity;
        close();
        notify(outcome.noChange ? '沒有需要套用的變動。'
          : `已套用：新增 ${outcome.summary.increase} 張、減少 ${outcome.summary.decrease} 張、轉券 ${outcome.summary.transferred} 張。歷史取得／持券總量共 ${total.toLocaleString('zh-Hant-TW')} 張。`,
        outcome.noChange ? undefined : { done: true });
      } catch (error) {
        if (committed) {
          status.textContent = '變更已套用，但畫面更新失敗。請重新整理頁面確認結果，請勿重複套用。';
          return; // buttons stay disabled: applying the same comparison twice would double count
        }
        status.textContent = error?.code === 'REVISION_CONFLICT'
          ? '資料已在其他分頁更新，這次沒有修改任何資料。請重新按「比對 WithLIVE 券數」。'
          : (error?.message || '無法套用，資料沒有被修改。');
        apply.disabled = false; cancel.disabled = false;
      } finally { inFlight = false; }
    });
  }

  return {
    compare(text, options, onMessage) {
      notify = onMessage || (() => {});
      const result = prepareReconcile(text, getSnapshot(), options);
      preview = result;
      render(result);
      return result;
    },
    close,
    get active() { return Boolean(preview) && !panel.hidden; },
  };
}
