// 通知中心 › 通知設定: what I want to receive. (History of what was received lives in the bell panel.)
// The whole interface is always on screen: status, enable/disable, the four kinds, test notification and guidance, whatever state
// the user is in (signed out, not installed on the iPhone Home Screen, permission denied, nothing subscribed yet).
//
// Preference changes are automatically saved after a short debounce. While a save is in flight the user may keep editing; the response
// only moves the "saved" baseline to what was SENT, so an old response can never overwrite a newer choice. Before subscription the
// draft is auto-saved on this device and enabling applies it.
import { KINDS, KIND_LABELS, SUPPORT_TEXT } from '../push/client.mjs';
import { el, button, errorText, unavailableText, PERMISSION_TEXT } from './notify-shared.mjs';
import { askConfirm } from './sync-dialog.mjs';

/** Pure: what to show for the current situation. `status` is client.status(), `support` client.support(), `cfg` the capability probe. */
export function describeSettingsState({ cfg, support, permission, status }) {
  const permissionLine = `通知權限：${PERMISSION_TEXT[permission] || PERMISSION_TEXT.default}`;
  const base = { permissionLine, actions: [], device: null, canTest: false };
  if (!cfg?.enabled) return { ...base, kind: 'unavailable', badge: '服務暫時無法連線', tone: 'warn', note: unavailableText(cfg?.reason), actions: ['recheck'] };
  if (support.state === 'ios-install-required') return { ...base, kind: 'ios-install', badge: 'iPhone 尚未加入主畫面', tone: 'warn', note: SUPPORT_TEXT[support.reason] };
  if (support.state === 'unsupported') return { ...base, kind: 'unsupported', badge: '此裝置不支援', tone: 'warn', note: SUPPORT_TEXT[support.reason] };
  if (support.state === 'denied') return { ...base, kind: 'denied', badge: '通知權限被封鎖', tone: 'bad', note: SUPPORT_TEXT[support.reason], actions: ['recheck'] };
  if (!status?.signedIn) return { ...base, kind: 'signed-out', badge: '尚未登入', tone: 'warn', note: '請先登入 Google 帳號。通知會綁定在你的帳號與這台裝置上。', actions: ['login'] };
  if (status.allowed === false) return { ...base, kind: 'not-allowlisted', badge: '目前無法使用', tone: 'bad', note: '通知功能目前尚未開放給這個帳號。' };
  if (status.unavailable) return { ...base, kind: 'unavailable', badge: '服務暫時無法連線', tone: 'warn', note: unavailableText(status.unavailable), actions: ['recheck'] };
  if (status.device) return { ...base, kind: 'enabled', badge: '已啟用通知', tone: 'good', note: '這台裝置會收到下方勾選並已儲存的通知。', actions: ['disable'], device: status.device, canTest: true };   // Pro (and Admin): a test goes to the caller's OWN devices only
  return {
    ...base, kind: 'disabled', badge: '尚未啟用', tone: 'neutral', actions: ['enable'],
    note: status.orphaned ? '這台裝置的通知訂閱已被系統取消，請重新啟用。按下「啟用通知」後，瀏覽器會詢問是否允許通知。' : '按下「啟用通知」後，瀏覽器會詢問是否允許通知。',
  };
}

const boolMap = prefs => Object.fromEntries(KINDS.map(kind => [kind, prefs?.[kind] === true || prefs?.[kind] === 1]));
const sameMap = (a, b) => KINDS.every(kind => a[kind] === b[kind]);

export function createNotificationSettings(root, { client, signIn = null, onAuthChange = null, onDirtyChange = () => {} }) {
  const page = el('div', 'notify-settings');
  root.append(page);
  let busy = false, token = 0, message = '', messageBad = false;
  // preference state
  let working = client.unsavedPrefs?.() ?? null, baseline = null, saving = false, saveState = 'idle', saveMessage = '', saveTimer = null;
  let bar = null;     // { button, note }

  const dirty = () => !!working && !!baseline && !sameMap(working, baseline);
  const notifyDirty = () => onDirtyChange(dirty());

  const card = (title, ...children) => {
    const section = el('section', 'notify-card');
    section.append(el('h3', '', title), ...children);
    return section;
  };

  function updateBar() {
    if (!bar) return;
    // A push click may navigate/reload an iOS standalone page where beforeunload prompts are unreliable.
    // Keep the unsaved working copy locally so a confirmed or platform-forced reload never silently erases it.
    if (baseline) {
      client.setUnsavedPrefs?.(dirty() ? working : null);   // per account; the normal in-page confirmation still protects edits if storage is unavailable
    }
    const hasDevice = bar.hasDevice;
    let label = '已儲存', note = '', kind = '', enabled = false;
    if (saving) { label = '儲存中…'; note = '正在儲存…'; }
    else if (saveState === 'error') { label = '重試儲存'; note = saveMessage; kind = 'error'; enabled = true; }
    else if (dirty()) { label = '自動儲存中…'; note = hasDevice ? '變更會自動儲存。' : '變更會自動暫存在這台裝置。'; kind = 'dirty'; }
    else if (saveState === 'saved') { note = hasDevice ? '設定已儲存。' : '已暫存在這台裝置，啟用通知時會一併套用。'; kind = 'ok'; }
    else { note = hasDevice ? '設定已儲存。' : '尚未啟用推播：目前只是這台裝置上的暫存選擇。'; }
    bar.button.textContent = label;
    bar.button.disabled = !enabled || saving || (dirty() && saveState !== 'error');
    bar.button.classList.toggle('primary-button', enabled && !saving);
    bar.button.classList.toggle('sub-button', !enabled || saving);
    bar.button.dataset.saveState = saving ? 'saving' : saveState === 'error' ? 'error' : dirty() ? 'dirty' : 'clean';
    bar.note.textContent = note;
    bar.note.dataset.kind = kind;
    notifyDirty();
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; void save(); }, 350);
  }

  async function save() {
    if (saving || !(dirty() || saveState === 'error')) return;
    clearTimeout(saveTimer); saveTimer = null;
    saving = true; saveState = 'idle'; updateBar();
    const sent = { ...working };       // exactly what is being written; later edits are NOT part of it
    let result;
    try { result = bar.hasDevice ? await client.setPrefs(sent) : (client.setDraftPrefs(sent), { ok: true }); }
    catch { result = { ok: false, code: 'unreachable' }; }
    saving = false;
    if (result.ok) { baseline = sent; saveState = 'saved'; saveMessage = ''; }   // newer edits made meanwhile stay as unsaved changes
    else { saveState = 'error'; saveMessage = `儲存失敗：${errorText(result)} 你的勾選仍保留，可重試。`; }
    updateBar();
    if (result.ok && dirty()) scheduleSave();
  }

  function preferenceRows(hasDevice) {
    const list = el('div', 'notify-prefs');
    for (const kind of KINDS) {
      const [label, help] = KIND_LABELS[kind];
      const row = el('label', 'data-choice');
      const input = document.createElement('input');
      input.type = 'checkbox'; input.checked = working[kind]; input.dataset.notifyKind = kind;
      // Save the complete choice map after quick consecutive toggles settle.
      input.addEventListener('change', () => {
        working[kind] = input.checked;
        if (saveState === 'error' || saveState === 'saved') saveState = 'idle';
        updateBar();
        if (dirty()) scheduleSave(); else { clearTimeout(saveTimer); saveTimer = null; }
      });
      const text = el('span'); text.append(el('strong', '', label), document.createTextNode('　' + help));
      row.append(input, text); list.append(row);
    }
    return list;
  }

  async function run(task, scope) {
    if (busy) return;
    busy = true;
    scope.forEach(node => { node.disabled = true; });
    try { await task(); } catch { message = '發生問題，請稍後再試。'; messageBad = true; } finally { busy = false; await render(); }
  }
  const say = (text, bad = false) => { message = text; messageBad = bad; };

  function paint(view) {
    const badge = el('span', `notify-badge notify-badge-${view.tone}`, view.badge); badge.dataset.notifyState = view.kind;
    const head = el('div', 'notify-status-row'); head.append(el('span', 'notify-status-label', '目前狀態'), badge);
    const actions = el('div', 'data-actions');
    const deviceButtons = [];
    const add = (label, cls, key, handler) => { const b = button(label, cls); b.dataset.notifyAction = key; b.addEventListener('click', () => handler(b)); actions.append(b); deviceButtons.push(b); };
    if (view.actions.includes('enable')) add('啟用通知', 'primary-button', 'enable', async b => {
      // Enabling is explicit about WHICH preferences it uses: the ones on screen, confirmed by the user when they are unsaved.
      if (dirty()) {
        const ok = await askConfirm({ title: '以目前的選擇啟用通知', confirmLabel: '以這些設定啟用', lines: [
          '你有尚未儲存的變更。啟用通知會使用你目前畫面上的選擇：', ...KINDS.map(kind => `${working[kind] ? '✔' : '✖'} ${KIND_LABELS[kind][0]}`)] });
        if (!ok) return;
      }
      run(async () => {
        const chosen = { ...working };
        const r = await client.enable(chosen);
        if (r.ok) { client.setDraftPrefs(chosen); baseline = chosen; saveState = 'saved'; }
        say(r.ok ? '通知已啟用，已套用你目前的選擇。' : errorText(r), !r.ok);
      }, deviceButtons);
    });
    if (view.actions.includes('disable')) add('停用通知', 'sub-button', 'disable', b => run(async () => {
      const r = await client.disable();
      if (r.ok) { client.setDraftPrefs(baseline); }   // the last saved choices stay on this device for the next time
      say(r.ok ? '通知已停用。' : '無法連線停用，請稍後再試。', !r.ok);
    }, deviceButtons));
    if (view.actions.includes('login') && signIn) add('使用 Google 登入', 'primary-button', 'login', () => { try { globalThis.localStorage?.setItem('seigan48-reopen-notify', '1'); } catch { /* optional */ } signIn(); });
    if (view.actions.includes('recheck')) add('重新檢查', 'sub-button', 'recheck', () => run(async () => { await client.recheck(); say(''); }, deviceButtons));
    const status = el('p', 'data-status notify-message'); status.setAttribute('role', 'status'); status.textContent = message; status.dataset.kind = messageBad ? 'error' : '';
    const stateCard = card('推播通知', head, el('p', 'data-status', view.permissionLine), el('p', 'data-note notify-guidance', view.note), actions, status);

    const hasDevice = !!view.device;
    const saveButton = button('已儲存', 'sub-button'); saveButton.dataset.notifyAction = 'save';
    saveButton.addEventListener('click', () => save());
    const saveNote = el('p', 'data-status notify-save-note'); saveNote.setAttribute('role', 'status');
    const saveRow = el('div', 'notify-save-row'); saveRow.append(saveNote, saveButton);
    bar = { button: saveButton, note: saveNote, hasDevice };
    const kindsCard = card('通知內容',
      el('p', 'data-note', hasDevice ? '勾選後會自動儲存。抽選和付款截止提醒預設在截止前 3 小時發送。' : '勾選後會自動暫存在這台裝置，啟用通知時一併套用。抽選和付款截止提醒預設在截止前 3 小時發送。'),
      preferenceRows(hasDevice), saveRow);

    const kindSelect = el('select', 'notify-test-kind'); kindSelect.setAttribute('aria-label', '測試通知類型');
    for (const kind of KINDS) { const option = el('option', '', KIND_LABELS[kind][0]); option.value = kind; kindSelect.append(option); }
    const test = button('傳送測試通知', 'sub-button'); test.dataset.notifyAction = 'test';
    test.addEventListener('click', () => run(async () => {
      const r = await client.sendTest(kindSelect.value);
      say(r.ok ? '推播服務已接受測試通知，請查看手機。（這代表請求已送出，不代表手機已確認收到。）' : errorText(r), !r.ok);
    }, [test, kindSelect]));
    const testRow = el('div', 'data-actions'); testRow.append(kindSelect, test);
    if (!view.canTest) { kindSelect.disabled = true; test.disabled = true; }
    const cards = [stateCard, kindsCard];
    if (view.canTest) cards.push(card('測試通知', el('p', 'data-note', '此測試只檢查推播派送服務，不代表手機已確認收到。'), testRow));

    page.replaceChildren(...cards);
    updateBar();
  }

  async function render() {
    const mine = ++token;
    if (!page.children.length) {
      // first paint before the network answers; the toggles are already usable
      working ||= client.draftPrefs();
      paint({ kind: 'loading', badge: '檢查中…', tone: 'neutral', note: '正在檢查通知狀態…', permissionLine: '', actions: [], device: null, canTest: false });
    }
    const cfg = await client.loadConfig();
    if (mine !== token) return;
    const support = client.support();
    const permission = client.environment().permission;
    const status = cfg.enabled && support.state.startsWith('ready') ? await client.status() : {};
    if (mine !== token) return;
    const view = describeSettingsState({ cfg, support, permission, status });
    const serverBaseline = view.device ? boolMap(view.device.prefs) : client.draftPrefs();
    const pending = client.unsavedPrefs?.() ?? null;
    const wasDirty = dirty();
    baseline = serverBaseline;
    if (pending) working = pending;
    else if (!wasDirty) working = { ...baseline };    // unsaved edits are never replaced by a refresh
    paint(view);
  }

  onAuthChange?.(() => {
    // A different (or no) account: nothing of the previous one may stay on screen or in the working copy.
    clearTimeout(saveTimer); saveTimer = null;
    client.resetSession?.();
    working = null; baseline = null; saving = false; saveState = 'idle'; saveMessage = ''; message = ''; bar = null; token++;
    page.replaceChildren();
    notifyDirty();
    render();
  });
  window.addEventListener?.('beforeunload', event => { if (dirty()) { event.preventDefault(); event.returnValue = ''; } });
  return {
    render, refresh: render,
    hasUnsaved: () => dirty(),
    discardUnsaved() { clearTimeout(saveTimer); saveTimer = null; if (working && baseline) { working = { ...baseline }; saveState = 'idle'; updateBar(); } },
  };
}
