// Header account control (top-right). Pure DOM, no innerHTML. Hidden entirely when cloud sync is not configured.
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
};

export function statusText(status) {
  if (!status) return '尚未同步';
  const base = {
    off: '尚未同步', follower: '由另一個分頁同步', syncing: '同步中…', synced: '已同步',
    offline: '離線中，變更會在連線後同步', blocked: '此裝置的登入已失效，請重新登入', error: '同步發生問題，稍後會重試',
  };
  if (status.phase === 'pending') return `${status.pending} 筆變更待同步`;
  return base[status.phase] || base.off;
}

const TRANSIENT_PHASES = new Set(['off', 'syncing', 'pending']);
const TRANSIENT_DOT_MS = 900;

export function createAccountMenu(slot, { onSignIn, onSignOut, onSignOutAll }) {
  // Retain the inert star prepared before first paint. It is only a visual placeholder, never an authenticated user.
  const provisional = slot.querySelector('[data-account-provisional]');
  slot.textContent = '';
  const login = el('button', 'account-login', '登入');
  login.type = 'button';
  login.setAttribute('aria-label', '使用 Google 登入');
  login.dataset.accountLogin = 'true';
  login.prepend(el('span', 'account-login-g', 'G'));

  const userBox = el('div', 'account-user');
  userBox.hidden = true;
  const avatarButton = el('button', 'account-avatar');
  avatarButton.type = 'button';
  avatarButton.setAttribute('aria-haspopup', 'menu');
  avatarButton.setAttribute('aria-expanded', 'false');
  avatarButton.dataset.accountAvatar = 'true';
  const avatarFace = el('span', 'account-avatar-face', '');
  const dot = el('span', 'account-dot');
  dot.dataset.syncPhase = 'off';
  avatarButton.append(avatarFace, dot);

  const menu = el('div', 'account-menu');
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  const email = el('p', 'account-email');
  const statusLine = el('p', 'account-status');
  statusLine.setAttribute('role', 'status');
  const notice = el('p', 'account-notice');
  notice.hidden = true;
  const signOut = el('button', 'account-item', '登出此裝置');
  signOut.type = 'button'; signOut.setAttribute('role', 'menuitem'); signOut.dataset.accountSignOut = 'true';
  const signOutAll = el('button', 'account-item account-item-danger', '登出所有裝置');
  signOutAll.type = 'button'; signOutAll.setAttribute('role', 'menuitem'); signOutAll.dataset.accountSignOutAll = 'true';
  menu.append(email, statusLine, notice, signOut, signOutAll);
  userBox.append(avatarButton, menu);
  if (provisional) slot.append(provisional);
  slot.append(login, userBox);

  let signedIn = false;
  let dotTimer = null;
  const setOpen = open => {
    menu.hidden = !open;
    avatarButton.setAttribute('aria-expanded', String(open));
  };
  avatarButton.addEventListener('click', () => setOpen(menu.hidden));
  document.addEventListener('click', event => { if (!userBox.contains(event.target)) setOpen(false); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !menu.hidden) { setOpen(false); avatarButton.focus(); } });
  login.addEventListener('click', async () => { login.disabled = true; try { await onSignIn(); } finally { login.disabled = false; } });
  signOut.addEventListener('click', async () => { setOpen(false); await onSignOut(); });
  signOutAll.addEventListener('click', async () => { setOpen(false); await onSignOutAll(); });

  return {
    setUser(user) {
      login.hidden = Boolean(user);
      userBox.hidden = !user;
      signedIn = Boolean(user);
      clearTimeout(dotTimer);
      dot.hidden = signedIn;          // the dot appears with the first settled status, not with the avatar
      setOpen(false);
      avatarFace.textContent = '';
      if (!user) return;
      // Only the email is shown; the Google name and photo are never used.
      email.textContent = user.email || '';
      const image = el('img', 'account-avatar-image');
      image.src = './icons/login-key.webp';
      image.alt = '';
      avatarFace.append(image);
      avatarButton.setAttribute('aria-label', `帳號選單：${user.email || ''}`);
    },
    setStatus(status) {
      const phase = status?.phase || 'off';
      statusLine.textContent = statusText(status);
      clearTimeout(dotTimer);
      const show = () => { dot.dataset.syncPhase = phase; dot.hidden = false; };
      // Passing through "not yet / syncing" on the way to "synced" must not flash three colours: a transient phase is only
      // drawn if it lasts; final phases (synced, offline, blocked, error, follower) are drawn at once.
      if (signedIn && TRANSIENT_PHASES.has(phase)) dotTimer = setTimeout(show, TRANSIENT_DOT_MS);
      else show();
    },
    setNotice(text) { notice.textContent = text || ''; notice.hidden = !text; },
  };
}
