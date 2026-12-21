// Gaveplan service worker: offline shell, push notifications, app badge.
const CACHE = 'gaveplan-v1';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'tasks.js', 'config.js', 'supabase.js', 'manifest.webmanifest', 'icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// network first for our own files, so updates show up; cache as fallback offline
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))));
});

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data.json(); } catch { data = { title: 'Gaveplan', body: e.data?.text() || '' }; }
  const badge = typeof data.badge === 'number' ? data.badge : null;
  const setBadge = badge === null ? Promise.resolve()
    : (badge > 0 ? self.navigator.setAppBadge?.(badge) : self.navigator.clearAppBadge?.()) || Promise.resolve();
  // iOS requires every push to show a notification, so "badge only" pushes still show a quiet one if anything is due
  if (data.badgeOnly) {
    e.waitUntil(setBadge.catch(() => {}).then(() => badge > 0
      ? self.registration.showNotification('Gaveplan', { body: `${badge} gaveting haster`, tag: 'gaveplan-badge', silent: true, icon: 'icons/icon-192.png' })
      : undefined));
    return;
  }
  e.waitUntil(Promise.all([
    setBadge.catch(() => {}),
    self.registration.showNotification(data.title || 'Gaveplan', {
      body: data.body || '', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png',
      tag: data.key || undefined, data: { url: data.url || './' },
    }),
  ]));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { if ('focus' in c) { c.navigate(target); return c.focus(); } }
    return self.clients.openWindow(target);
  }));
});
