// 左側「通知中心」page shell: a tab bar over the notification tools. All tabs share one Web Push client, one login state and one backend.
//   通知設定 (everyone) | 官方排程 (administrators only - the tab is not even rendered for others)
import { el } from './notify-shared.mjs';
import { createNotificationSettings } from './notification-settings.mjs';

export const NOTIFY_TABS = Object.freeze([
  { id: 'settings', label: '通知設定' },
  { id: 'admin', label: '官方排程', adminOnly: true },
]);

export function createNotifyPage(root, { client, signIn = null, onAuthChange = null, createAdmin = null }) {
  const bar = el('div', 'notify-tabs'); bar.setAttribute('role', 'tablist'); bar.setAttribute('aria-label', '通知中心');
  const panes = {}, buttons = {};
  let current = 'settings', adminVisible = false, unsaved = false;

  const settingsPane = el('div', 'notify-pane'); settingsPane.id = 'notify-pane-settings';
  const adminPane = el('div', 'notify-pane'); adminPane.id = 'notify-pane-admin';
  Object.assign(panes, { settings: settingsPane, admin: adminPane });

  for (const tab of NOTIFY_TABS) {
    const b = el('button', 'notify-tab'); b.type = 'button'; b.id = `notify-tab-${tab.id}`; b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', `notify-pane-${tab.id}`); b.dataset.notifyTab = tab.id;
    b.append(el('span', 'notify-tab-label', tab.label));
    if (tab.adminOnly) b.hidden = true;
    b.addEventListener('click', () => select(tab.id));
    b.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const visible = NOTIFY_TABS.filter(item => !buttons[item.id].hidden).map(item => item.id);
      const index = visible.indexOf(tab.id);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : visible.length - 1)) % visible.length;
      select(visible[next]); buttons[visible[next]].focus();
    });
    buttons[tab.id] = b; bar.append(b);
    const pane = panes[tab.id]; pane.setAttribute('role', 'tabpanel'); pane.setAttribute('aria-labelledby', b.id);
  }
  root.append(bar, settingsPane, adminPane);

  const settings = createNotificationSettings(settingsPane, {
    client, signIn, onAuthChange,
    onDirtyChange: dirty => { unsaved = dirty; buttons.settings.dataset.unsaved = String(dirty); buttons.settings.querySelector('.notify-tab-label').textContent = dirty ? '通知設定 ●' : '通知設定'; },
  });
  const admin = createAdmin ? createAdmin(adminPane, { client, signIn, onAuthChange }) : null;

  function select(id) {
    if (id === 'admin' && !adminVisible) id = 'settings';
    if (id === 'settings') client.status().then(status => setAdminVisible(status.admin === true)).catch(() => {});   // the SERVER says who is an administrator
    current = id;
    for (const tab of NOTIFY_TABS) {
      const active = tab.id === id;
      buttons[tab.id].setAttribute('aria-selected', String(active));
      buttons[tab.id].tabIndex = active ? 0 : -1;
      panes[tab.id].hidden = !active;
    }
    if (id === 'settings') settings.refresh(); else admin?.refresh?.();
  }
  panes.admin.hidden = true;
  select('settings');

  function setAdminVisible(visible) { adminVisible = !!visible; buttons.admin.hidden = !adminVisible; if (!adminVisible && current === 'admin') select('settings'); }

  return {
    refresh: () => select(current),
    hasUnsaved: () => unsaved && settings.hasUnsaved(),
    discardUnsaved: () => settings.discardUnsaved(),
    /** Called once the server confirmed (from the verified Firebase UID) that this user may manage official schedules. */
    setAdminVisible,
    select,
    current: () => current,
  };
}
