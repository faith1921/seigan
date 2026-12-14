'use strict';
// seigan48 Service Worker: Web Push only. It deliberately has NO fetch handler and no cache, so it can never serve a stale
// app shell or alter how the existing PWA loads, stores or syncs data.
const ICON = './icons/icon-192.png';

self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()); });

function parse(event) {
  try {
    const data = event.data ? event.data.json() : null;
    if (data && data.v === 1 && typeof data.title === 'string') return data;
  } catch { /* fall through to the generic notice */ }
  return { v: 1, kind: 'generic', title: '星願 通知', body: '有新的通知，請開啟 App 查看。', eventKey: '' };
}

self.addEventListener('push', event => {
  const data = parse(event);
  // Safari/iOS requires every push to show a notification, so always show one (never silently drop).
  event.waitUntil(self.registration.showNotification(String(data.title).slice(0, 80), {
    body: String(data.body || '').slice(0, 240),
    icon: ICON,
    badge: ICON,
    tag: data.eventKey ? String(data.eventKey).slice(0, 120) : undefined,   // same event shown once even if delivered twice
    lang: 'zh-Hant',
    data: { kind: String(data.kind || ''), eventKey: String(data.eventKey || ''), test: data.test === true },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const scope = new URL(self.registration.scope);
  // The URL is the durable fallback if iOS drops postMessage while restoring an existing standalone window.
  const clickId = crypto.randomUUID();
  const destination = new URL('./', scope);
  destination.searchParams.set('notify', clickId);
  const home = destination.href;
  event.waitUntil((async () => {
    const windows = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(client => new URL(client.url).origin === scope.origin);
    // Reuse an existing app window (never open a second one): the focused one, else a visible one, else the first.
    const target = windows.find(client => client.focused) || windows.find(client => client.visibilityState === 'visible') || windows[0];
    if (target) {
      // Use the same URL intent that makes cold start reliable. iOS can focus an already-running standalone app
      // while dropping or delaying its ServiceWorker message, so a message-first route is not sufficient here.
      try {
        const current = new URL(target.url);
        if (current.href !== home && typeof target.navigate === 'function') {
          const navigated = await target.navigate(home);
          if (navigated) { try { await target.focus(); } catch { /* navigate already targets this app window */ } return; }
        }
      } catch { /* use the in-document route below if navigation is unavailable */ }
      try { await target.focus(); } catch { /* message can still route the page */ }
      try {
        target.postMessage({ type: 'seigan48-notification-click', clickId, home: true });
      } catch { /* no route transport is available; keep the existing app window */ }
      return;
    }
    await self.clients.openWindow(home);   // app was closed: cold start straight on the home page
  })());
});
