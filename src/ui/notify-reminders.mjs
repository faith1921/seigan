// 通知中心 › 我的自訂提醒: personal one-shot reminders. Everything is bound to the signed-in account on the server; a reminder is only ever
// pushed to MY enabled devices. One-shot for now (the stored model reserves a recurrence field).
import { el, button, REMINDER_ERRORS, errorText } from './notify-shared.mjs';
import { askConfirm } from './sync-dialog.mjs';

const STATUS = {
  scheduled: ['即將觸發', 'good'], paused: ['已停用', 'neutral'], sent: ['已發送（推播服務已接受）', 'good'],
  missed: ['未送出：當時沒有已啟用通知的裝置', 'warn'], expired: ['已過期（系統未能在時間內送出）', 'warn'], cancelled: ['已取消', 'neutral'],
};
const ZONE_LABEL = { 'Asia/Taipei': '台灣時間', 'Asia/Tokyo': '日本時間' };
const reasonText = result => REMINDER_ERRORS[result?.code] || errorText(result);

const field = (label, control) => { const wrap = el('label', 'notify-field'); wrap.append(el('span', 'notify-field-label', label), control); return wrap; };

export function createReminders(root, { client, signIn = null, onAuthChange = null }) {
  const page = el('div', 'notify-reminders');
  root.append(page);
  let draft = { title: '', body: '', date: '', time: '', timezone: 'Asia/Taipei', enabled: true };   // what is typed in the form survives every repaint
  let items = [], editing = null, token = 0, formMessage = '', formBad = false, saving = false, listMessage = '', gate = null;

  const resetDraft = () => { draft = { title: '', body: '', date: '', time: '', timezone: 'Asia/Taipei', enabled: true }; };
  const todayTaipei = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());

  function formCard() {
    const card = el('section', 'notify-card');
    card.append(el('h3', '', editing ? '編輯提醒' : '新增提醒'));
    const title = Object.assign(document.createElement('input'), { type: 'text', maxLength: 60, placeholder: '例如：開賣前確認帳號' }); title.dataset.reminderField = 'title';
    const body = Object.assign(document.createElement('textarea'), { maxLength: 200, rows: 2, placeholder: '提醒內容（選填）' }); body.dataset.reminderField = 'body';
    const date = Object.assign(document.createElement('input'), { type: 'date', min: todayTaipei() }); date.dataset.reminderField = 'date';
    const time = Object.assign(document.createElement('input'), { type: 'time', step: 60 }); time.dataset.reminderField = 'time';
    const zone = document.createElement('select'); zone.dataset.reminderField = 'timezone';
    for (const [value, label] of Object.entries(ZONE_LABEL)) zone.append(Object.assign(document.createElement('option'), { value, textContent: label }));
    const enabled = Object.assign(document.createElement('input'), { type: 'checkbox', checked: true }); enabled.dataset.reminderField = 'enabled';
    title.value = draft.title; body.value = draft.body; date.value = draft.date; time.value = draft.time; zone.value = draft.timezone; enabled.checked = draft.enabled;
    const remember = () => { draft = { title: title.value, body: body.value, date: date.value, time: time.value, timezone: zone.value, enabled: enabled.checked }; };
    for (const control of [title, body, date, time, zone, enabled]) { control.addEventListener('input', remember); control.addEventListener('change', remember); }
    const enabledRow = el('label', 'data-choice'); enabledRow.append(enabled, el('span', '', '啟用這則提醒'));
    const row = el('div', 'notify-field-row'); row.append(field('日期', date), field('時間', time), field('時區', zone));
    const message = el('p', 'data-status notify-message', formMessage); message.setAttribute('role', 'status'); message.dataset.kind = formBad ? 'error' : '';
    const submit = button(saving ? '儲存中…' : editing ? '更新提醒' : '新增提醒', 'primary-button'); submit.dataset.reminderAction = 'save'; submit.disabled = saving;
    const actions = el('div', 'data-actions'); actions.append(submit);
    if (editing) { const cancel = button('取消編輯', 'sub-button'); cancel.addEventListener('click', () => { editing = null; resetDraft(); formMessage = ''; paint(); }); actions.append(cancel); }
    submit.addEventListener('click', async () => {
      if (saving) return;
      saving = true; formMessage = ''; submit.disabled = true; submit.textContent = '儲存中…';
      const fields = { title: title.value, body: body.value, date: date.value, time: time.value, timezone: zone.value, enabled: enabled.checked };
      let result;
      try { result = editing ? await client.updateReminder(editing.id, fields) : await client.createReminder(fields); } catch { result = { ok: false, code: 'unreachable' }; }
      saving = false;
      if (result.ok) { editing = null; resetDraft(); formMessage = '提醒已儲存。'; formBad = false; await load(); } else { formMessage = reasonText(result); formBad = true; paint(); }
    });
    card.append(field('提醒標題', title), field('提醒內容', body), row, enabledRow, actions, message);
    return card;
  }

  function listCard(title, rows, emptyText) {
    const card = el('section', 'notify-card');
    card.append(el('h3', '', title));
    if (!rows.length) { card.append(el('p', 'data-note', emptyText)); return card; }
    for (const r of rows) {
      const [label, tone] = STATUS[r.status] || [r.status, 'neutral'];
      const row = el('div', 'notify-reminder'); row.dataset.reminderId = r.id;
      const head = el('div', 'notify-reminder-head');
      head.append(el('strong', '', r.title), el('span', `notify-badge notify-badge-${tone}`, label));
      row.append(head);
      if (r.body) row.append(el('p', 'data-note', r.body));
      row.append(el('p', 'data-status', `${r.date} ${r.time}（${ZONE_LABEL[r.timezone] || r.timezone}）`));
      const actions = el('div', 'data-actions notify-reminder-actions');
      const edit = button('編輯', 'sub-button'); edit.dataset.reminderAction = 'edit';
      edit.addEventListener('click', () => { editing = r; draft = { title: r.title, body: r.body, date: r.date, time: r.time, timezone: r.timezone, enabled: r.enabled }; formMessage = ''; paint(); root.scrollIntoView?.({ block: 'start' }); });
      const toggle = button(r.enabled ? '停用' : '啟用', 'sub-button'); toggle.dataset.reminderAction = 'toggle';
      toggle.addEventListener('click', async () => {
        toggle.disabled = true;
        const result = await client.updateReminder(r.id, { title: r.title, body: r.body, date: r.date, time: r.time, timezone: r.timezone, enabled: !r.enabled });
        listMessage = result.ok ? '' : reasonText(result); await load();
      });
      const del = button('刪除', 'sub-button'); del.dataset.reminderAction = 'delete';
      del.addEventListener('click', async () => {
        if (!(await askConfirm({ title: '刪除提醒', confirmLabel: '刪除', lines: [`確定刪除「${r.title}」嗎？`] }))) return;
        const result = await client.deleteReminder(r.id);
        listMessage = result.ok ? '' : reasonText(result); await load();
      });
      if (r.status === 'scheduled' || r.status === 'paused') actions.append(edit, toggle);
      else actions.append(edit);
      actions.append(del);
      row.append(actions);
      card.append(row);
    }
    return card;
  }

  function paint() {
    if (gate) { page.replaceChildren(gate); return; }
    const upcoming = items.filter(r => r.status === 'scheduled').sort((a, b) => a.fireAt - b.fireAt);
    const paused = items.filter(r => r.status === 'paused');
    const done = items.filter(r => !['scheduled', 'paused'].includes(r.status));
    const message = el('p', 'data-status notify-message', listMessage); message.dataset.kind = listMessage ? 'error' : '';
    page.replaceChildren(formCard(), listCard('即將觸發的提醒', upcoming, '目前沒有即將觸發的提醒。'), ...(paused.length ? [listCard('已停用', paused, '')] : []), listCard('已完成、已過期或已取消', done, '還沒有已完成的提醒。'), message);
  }

  async function load() {
    const mine = ++token;
    const status = await client.status();
    if (mine !== token) return;
    const note = text => { const card = el('section', 'notify-card'); card.append(el('h3', '', '我的自訂提醒'), el('p', 'data-note', text)); return card; };
    gate = null;
    if (!status.enabled) gate = note('此環境的通知服務目前無法使用，請到「通知設定」查看原因。');
    else if (!status.signedIn) {
      gate = note('請先登入 Google 帳號，提醒會綁定在你的帳號上。');
      if (signIn) { const login = button('使用 Google 登入', 'primary-button'); login.dataset.notifyAction = 'login'; login.addEventListener('click', () => { try { localStorage.setItem('seigan48-reopen-notify', '1'); } catch { /* optional */ } signIn(); }); gate.append(login); }
    } else if (status.allowed === false) gate = note('此預覽版僅開放給已登記的測試帳號。');
    else if (status.unavailable) gate = note('通知服務暫時無法連線，請稍後再試。');
    else {
      const result = await client.reminders();
      if (mine !== token) return;
      if (result.ok) items = result.data.reminders || []; else gate = note(reasonText(result));
    }
    paint();
  }

  onAuthChange?.(() => { client.resetSession?.(); editing = null; resetDraft(); items = []; load(); });
  return { refresh: load };
}
