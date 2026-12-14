// 右上鈴鐺: notification HISTORY - what was already sent. (Choosing what to receive lives on the left 「通知中心」 page.)
// Desktop: a popover under the bell. Phones: a separate full-screen panel. Pure DOM, no innerHTML.
// There is deliberately NO unread count: the backend has no read/unread state, and a made-up number would be a lie.
import { KIND_LABELS } from '../push/client.mjs';
import { el, button, unavailableText, timeLabel } from './notify-shared.mjs';

const MOBILE_QUERY = '(max-width:767px)';
const svgIcon = path => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false'); svg.setAttribute('class', 'notify-icon');
  const shape = document.createElementNS(ns, 'path'); shape.setAttribute('d', path); svg.append(shape);
  return svg;
};
export const BELL_PATH = 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2ZM10 20.5a2 2 0 0 0 4 0';
const CLOSE_PATH = 'M6 6l12 12M18 6L6 18';

/**
 * options: { bell, client, onNavigate(tab), signIn(), onAuthChange(fn), beforeOpen(), canOpen(), background: [elements made inert on phones], matchMedia, root }
 */
export function createNotificationCenter({ bell, client, onNavigate = () => {}, signIn = null, onAuthChange = null, beforeOpen = () => {}, canOpen = () => true, background = [], matchMedia = globalThis.matchMedia?.bind(globalThis), root = document.documentElement }) {
  const mq = matchMedia ? matchMedia(MOBILE_QUERY) : { matches: false, addEventListener() {} };
  const anchor = bell.parentElement;

  const panel = el('div', 'notify-panel');
  panel.id = 'notify-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'notify-title');
  const head = el('div', 'notify-head');
  const title = el('h2', 'notify-title', '通知紀錄'); title.id = 'notify-title';
  const closeButton = button('', 'notify-icon-button'); closeButton.append(svgIcon(CLOSE_PATH)); closeButton.setAttribute('aria-label', '關閉通知紀錄'); closeButton.dataset.notifyClose = 'true';
  head.append(title, closeButton);
  const body = el('div', 'notify-body');
  body.setAttribute('aria-live', 'polite');
  panel.append(head, body);
  anchor.append(panel);

  let open = false, token = 0;
  const note = text => el('p', 'data-note', text);

  function signInRow() {
    const row = el('div', 'data-actions');
    if (signIn) {
      const login = button('使用 Google 登入', 'primary-button'); login.dataset.notifyLogin = 'true';
      login.addEventListener('click', () => { try { globalThis.localStorage?.setItem('seigan48-reopen-notify', '1'); } catch { /* optional */ } signIn(); });
      row.append(login);
    }
    return row;
  }
  const recheckRow = () => {
    const recheck = button('重新檢查', 'sub-button'); recheck.dataset.notifyRecheck = 'true';
    recheck.addEventListener('click', async () => { await client.recheck(); render(); });   // a real new request, never a stale answer
    const row = el('div', 'data-actions'); row.append(recheck);
    return row;
  };

  async function render() {
    const mine = ++token;
    const state = await client.status();
    if (mine !== token) return;
    if (!state.enabled) { body.replaceChildren(note(unavailableText(state.reason)), recheckRow()); return; }
    if (!state.signedIn) { body.replaceChildren(note('登入後即可查看已發送的通知紀錄。'), signInRow()); return; }
    if (state.allowed === false) { body.replaceChildren(note('通知紀錄目前無法使用。')); return; }
    if (state.unavailable) { body.replaceChildren(note(unavailableText(state.unavailable)), recheckRow()); return; }
    const result = await client.inbox();
    if (mine !== token) return;
    if (!result.ok) { body.replaceChildren(note(unavailableText(result.code === 'access-blocked' || result.code === 'unreachable' || result.code === 'bad-response' ? result.code : 'http-' + result.status)), recheckRow()); return; }
    const items = result.data.items || [];
    const box = el('div', 'notify-list');
    if (!state.device) box.append(note('這台裝置尚未開啟推播；到左側「通知中心」設定要接收的通知。'));
    if (!items.length) box.append(note('目前沒有通知紀錄。已發送的通知會顯示在這裡。'));
    for (const item of items) {
      const row = button('', 'notify-item');
      row.dataset.notifyTab = item.tab;
      const top = el('span', 'notify-item-top');
      top.append(el('span', 'notify-chip', KIND_LABELS[item.kind]?.[0] || '通知'));
      if (item.synthetic || item.test) top.append(el('span', 'notify-chip notify-chip-test', '測試'));
      const deliveryStatus = { sent: '推播服務已接受', pending: '派送中', failed: '派送失敗' }[item.status];
      if (deliveryStatus) top.append(el('span', 'notify-chip notify-chip-status', deliveryStatus));
      row.append(top, el('strong', 'notify-item-title', item.title), el('span', 'notify-item-body', item.body), el('span', 'notify-item-time', timeLabel(item.at)));
      row.addEventListener('click', () => { close({ restoreFocus: false }); onNavigate(item.tab); });
      box.append(row);
    }
    body.replaceChildren(box);
  }

  const setBackground = inert => { if (mq.matches) for (const node of background) node.toggleAttribute('inert', inert); };
  const syncMode = () => { panel.setAttribute('aria-modal', String(mq.matches)); bell.setAttribute('aria-expanded', String(open)); };

  function openPanel() {
    if (!canOpen()) return;   // a hidden feature cannot be opened by a programmatic click either
    if (open) return;
    beforeOpen();   // e.g. close the navigation drawer: the two never stack
    open = true;
    panel.hidden = false;
    root.classList.add('notify-open');
    setBackground(true);
    syncMode();
    render();
    closeButton.focus({ preventScroll: true });
    void panel.offsetWidth;
    root.classList.add('notify-open-visible');
  }

  function close({ restoreFocus = true } = {}) {
    if (!open) return;
    open = false;
    root.classList.remove('notify-open', 'notify-open-visible');
    panel.hidden = true;
    setBackground(false);
    syncMode();
    if (restoreFocus) bell.focus({ preventScroll: true });
  }

  bell.addEventListener('click', () => (open ? close() : openPanel()));
  closeButton.addEventListener('click', () => close());
  document.addEventListener('keydown', event => {
    if (!open) return;
    if (event.key === 'Escape') { event.preventDefault(); close(); return; }
    if (event.key === 'Tab' && mq.matches) {   // full-screen phone panel: keep focus inside
      const items = [...panel.querySelectorAll('button:not([disabled])')].filter(node => node.offsetParent !== null);
      if (!items.length) return;
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
  document.addEventListener('pointerdown', event => {   // desktop popover: click elsewhere dismisses
    if (open && !mq.matches && !anchor.contains(event.target)) close({ restoreFocus: false });
  });
  mq.addEventListener?.('change', () => { if (open) setBackground(mq.matches); syncMode(); });
  onAuthChange?.(() => { client.resetSession?.(); if (open) render(); });
  syncMode();

  return { open: openPanel, close, isOpen: () => open, refresh: render };
}
