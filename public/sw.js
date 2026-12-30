const CACHE = 'dalil-v29';
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(['/', '/style.css', '/app.js', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest', '/scales.webp', '/logo-baron-law.png'])));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.pathname.startsWith('/api/')) return; // البيانات ديما من السيرفر
  if (e.request.method !== 'GET') return;
  // network-first: الجديد أولا، والكاش غير إلا تقطع الاتصال
  e.respondWith(
    fetch(e.request)
      .then(res => {
        if (res.ok && u.origin === self.location.origin) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then(hit => hit || caches.match('/')))
  );
});
