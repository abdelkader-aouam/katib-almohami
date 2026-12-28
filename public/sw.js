const CACHE = 'katib-v2';
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(['/', '/style.css', '/app.js', '/courts.js', '/icon.svg']))); self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.pathname.startsWith('/api/')) return; // البيانات ديما من السيرفر
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
