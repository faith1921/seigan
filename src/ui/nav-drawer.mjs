// Mobile navigation drawer. It does not own any navigation: the existing tab buttons (and main.mjs' activateTab) stay the single
// source of truth, so adding a destination means adding one tab button to index.html - nothing here changes.
// Desktop keeps the sidebar; below the breakpoint the same <nav> is restyled by CSS into a left drawer opened from the logo.
export const MOBILE_QUERY = '(max-width:767px)';

export function createNavDrawer({ trigger, drawer, backdrop, closeButton, nav, background = [], beforeOpen = () => {}, matchMedia = globalThis.matchMedia?.bind(globalThis), root = document.documentElement }) {
  const mq = matchMedia ? matchMedia(MOBILE_QUERY) : { matches: false, addEventListener() {} };
  let open = false;

  const focusables = () => [...drawer.querySelectorAll('button:not([disabled])')].filter(node => node.tabIndex >= 0 || node === closeButton);

  function setBackground(inert) {
    for (const node of background) node.toggleAttribute('inert', inert);
  }

  function syncMode() {
    const mobile = mq.matches;
    trigger.setAttribute('aria-expanded', String(open && mobile));
    trigger.tabIndex = mobile ? 0 : -1;                       // on desktop the logo is only a logo
    if (mobile) trigger.removeAttribute('aria-hidden'); else trigger.setAttribute('aria-hidden', 'true');
    if (mobile) {
      drawer.setAttribute('role', 'dialog');
      drawer.setAttribute('aria-modal', 'true');
      drawer.setAttribute('aria-label', '主選單');
      drawer.toggleAttribute('inert', !open);
      nav.setAttribute('aria-orientation', 'vertical');
    } else {
      drawer.removeAttribute('role'); drawer.removeAttribute('aria-modal'); drawer.removeAttribute('aria-label');
      drawer.removeAttribute('inert'); nav.removeAttribute('aria-orientation');
    }
  }

  function show() {
    if (open || !mq.matches) return;
    beforeOpen();   // e.g. close the notification panel: the two never stack
    open = true;
    root.classList.add('nav-open');                           // background cannot scroll (CSS: overflow hidden)
    backdrop.hidden = false;
    setBackground(true);
    drawer.removeAttribute('inert');
    syncMode();
    void drawer.offsetWidth;   // commit the off-screen state so the slide-in transition runs (no rAF: it is paused in background tabs)
    root.classList.add('nav-open-visible');
    (nav.querySelector('[aria-selected="true"]') || closeButton).focus({ preventScroll: true });   // focusable only once visible
  }

  function hide({ restoreFocus = true } = {}) {
    if (!open) return;
    open = false;
    root.classList.remove('nav-open-visible', 'nav-open');
    if (mq.matches) { root.classList.add('nav-closing'); setTimeout(() => root.classList.remove('nav-closing'), 300); }   // slide-out only after a real close
    backdrop.hidden = true;
    setBackground(false);
    syncMode();
    if (restoreFocus && mq.matches) trigger.focus({ preventScroll: true });
  }

  trigger.addEventListener('click', () => (open ? hide() : show()));
  backdrop.addEventListener('click', () => hide());
  closeButton.addEventListener('click', () => hide());
  document.addEventListener('keydown', event => {
    if (!open) return;
    if (event.key === 'Escape') { event.preventDefault(); hide(); return; }
    if (event.key !== 'Tab') return;
    const items = focusables();
    if (!items.length) return;
    const first = items[0], last = items.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
  mq.addEventListener?.('change', () => { if (!mq.matches) hide({ restoreFocus: false }); syncMode(); });   // rotated/resized to desktop width
  syncMode();
  return { open: show, close: hide, isOpen: () => open };
}
