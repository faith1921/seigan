// Pull-to-refresh for the home-screen app (iOS standalone has none). It only reuses the app's own refresh routine (onRefresh); it never
// reloads the page, so IndexedDB data, open forms and unsaved edits are untouched. The gesture starts ONLY when:
//   - the page is scrolled to the very top and no scrollable container under the finger is scrolled,
//   - no overlay is open (drawer, notification panel, dialog) and nothing is being edited,
//   - the movement is mostly vertical and downward.
const THRESHOLD = 64;        // px of (damped) pull that arms the refresh
const MAX_PULL = 96;
const SLOP = 10;             // px before a touch counts as a pull (a light swipe is just a swipe)

const el = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text !== undefined) n.textContent = text; return n; };

/** Pure: the damped distance the indicator travels for a raw finger distance. */
export const dampen = raw => Math.min(MAX_PULL, raw * 0.5);

function scrollableAncestorAboveTop(target, root) {
  for (let node = target; node && node !== root && node !== document.documentElement; node = node.parentElement) {
    if (!(node instanceof Element)) continue;
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight && node.scrollTop > 0) return true;
  }
  return false;
}

/**
 * options: { enabled(): bool, blocked(): string|null  (reason an overlay/edit blocks the gesture), onRefresh(): Promise<{ok, message?}>,
 *            isOnline(), scrollTop(), doc, win }
 */
export function createPullToRefresh({ enabled, blocked = () => null, onRefresh, isOnline = () => navigator.onLine !== false, scrollTop = () => (document.scrollingElement?.scrollTop ?? window.scrollY), doc = document }) {
  const indicator = el('div', 'ptr'); indicator.setAttribute('aria-hidden', 'true'); indicator.hidden = true;
  const spinner = el('div', 'ptr-spinner'); const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  arrow.setAttribute('viewBox', '0 0 24 24'); arrow.setAttribute('class', 'ptr-arrow');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', 'M12 5v12M7 12l5 5 5-5'); arrow.append(path);
  spinner.append(arrow);
  const label = el('span', 'ptr-label');
  indicator.append(spinner, label);
  const live = el('div', 'ptr-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  doc.body.append(indicator, live);

  let state = 'idle';     // idle | tracking | pulling | refreshing
  let startX = 0, startY = 0, pull = 0, hideTimer = 0, running = false;

  const show = (distance, text) => {
    indicator.hidden = false;
    indicator.style.setProperty('--ptr-y', `${distance}px`);
    indicator.style.setProperty('--ptr-turn', `${Math.min(1, distance / THRESHOLD) * 180}deg`);
    indicator.dataset.armed = String(distance >= THRESHOLD);
    label.textContent = text ?? '';
  };
  const hide = () => { clearTimeout(hideTimer); indicator.dataset.state = ''; indicator.style.setProperty('--ptr-y', '0px'); hideTimer = setTimeout(() => { indicator.hidden = true; label.textContent = ''; }, 220); };
  const toast = (text, bad = false, ms = 2200) => {
    clearTimeout(hideTimer);
    indicator.hidden = false; indicator.dataset.state = bad ? 'error' : 'done'; show(THRESHOLD * 0.8, text); live.textContent = text;
    hideTimer = setTimeout(hide, ms);
  };

  async function run() {
    if (running) return;                       // never two refreshes at once, however fast the user pulls
    running = true; state = 'refreshing';
    indicator.dataset.state = 'loading'; show(THRESHOLD * 0.8, '更新中…'); live.textContent = '更新中';
    try {
      const result = await onRefresh();
      if (result?.quiet === true) { live.textContent = ''; hide(); }
      else if (result?.ok === false) toast(result.message || '更新失敗，請稍後再試。', true, 3200);
      else toast(result?.message || '已更新');
    } catch { toast('更新失敗，請稍後再試。', true, 3200); }
    finally { running = false; state = 'idle'; }
  }

  function start(event) {
    if (state !== 'idle' || running || !enabled() || event.touches.length !== 1) return;
    if (scrollTop() > 0 || blocked() === 'overlay' || scrollableAncestorAboveTop(event.target, doc.body)) return;
    const target = event.target;
    if (target instanceof Element && target.closest('input,textarea,select,[contenteditable="true"],dialog,[role="dialog"],.notify-panel,.nav-drawer,canvas,svg[data-no-ptr]')) return;
    startX = event.touches[0].clientX; startY = event.touches[0].clientY; pull = 0; state = 'tracking';
  }

  function move(event) {
    if (state !== 'tracking' && state !== 'pulling') return;
    const touch = event.touches[0];
    const dx = touch.clientX - startX, dy = touch.clientY - startY;
    if (state === 'tracking') {
      if (Math.abs(dx) > Math.abs(dy) || dy < -SLOP) { state = 'idle'; return; }     // a sideways or upward swipe is not a pull
      if (dy < SLOP) return;
      if (scrollTop() > 0) { state = 'idle'; return; }
      state = 'pulling'; clearTimeout(hideTimer);
    }
    pull = dampen(dy);
    if (dy <= 0) { show(0); return; }
    if (event.cancelable) event.preventDefault();      // stop the iOS rubber band while OUR indicator is following the finger
    indicator.dataset.state = '';
    show(pull, pull >= THRESHOLD ? '放開即可更新' : '下拉更新');
  }

  async function end() {
    if (state === 'tracking') { state = 'idle'; return; }
    if (state !== 'pulling') return;
    const armed = pull >= THRESHOLD;
    state = 'idle';
    if (!armed) { hide(); return; }
    const reason = blocked();
    if (reason && reason !== 'overlay') { toast(reason, true, 3200); return; }       // e.g. unsaved changes: say so instead of silently doing nothing
    if (!isOnline()) { toast('目前離線，無法更新。連線後再試一次。', true, 3200); return; }   // clear message, no endless spinner
    await run();
  }
  const cancel = () => { if (state === 'tracking' || state === 'pulling') { state = 'idle'; hide(); } };

  doc.addEventListener('touchstart', start, { passive: true });
  doc.addEventListener('touchmove', move, { passive: false });
  doc.addEventListener('touchend', end, { passive: true });
  doc.addEventListener('touchcancel', cancel, { passive: true });
  return { isRefreshing: () => running, state: () => state };
}
