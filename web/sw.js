/* Offline cache + notification clicks. CACHE is replaced with a build hash by scripts/build-web.js. */
const CACHE = 'emapt-__BUILD__';
const SHELL = __SHELL__;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return; // Firebase traffic is never cached here
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).catch(() => caches.match('./index.html')))
  );
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const action = e.action || 'open';
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (list.length) {
      const c = list.find((w) => w.visibilityState === 'visible') || list[0];
      c.postMessage({ type: 'notif-action', action, lectureId: e.notification.data && e.notification.data.lectureId });
      try { await c.focus(); } catch { /* ignore */ }
    } else {
      await self.clients.openWindow('./?action=' + encodeURIComponent(action));
    }
  })());
});
