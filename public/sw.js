const CACHE = 'dalil-v37';
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(['/', '/style.css', '/app.js', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest', '/scales.webp', '/logo-baron-law.png', '/qrcode.min.js'])));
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

/* Web Push: التنبيه كيوصل حتى والتطبيق مسدود (متصفح/PWA).
   الـAPK (WebView) ما فيهش Web Push — عندو تنبيهات محلية،
   والدفع من السيرفر ليه خاصو FCM من بعد. */
self.addEventListener('push', e => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { body: e.data ? e.data.text() : '' }; }
  const title = data.title || 'تنبيه أجل — Baron Avocat';
  e.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    dir: 'rtl', lang: 'ar',
    tag: data.tag || 'deadline-alert',
    renotify: true,
    data: { url: data.url || '/?tab=deadlines' },
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/?tab=deadlines';
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const client of list) {
      if ('focus' in client) { client.navigate(url); return client.focus(); }
    }
    return clients.openWindow(url);
  }));
});
self.addEventListener('pushsubscriptionchange', e => {
  // الاشتراك تبدل من المتصفح: كنعاودو الاشتراك بنفس المفتاح،
  // والتطبيق كيسجلو في السيرفر ملي يتحل (زر تفعيل الإشعارات).
  e.waitUntil((async () => {
    try {
      const old = e.oldSubscription;
      if (!old) return;
      await self.registration.pushManager.subscribe(old.options);
    } catch { /* يتعاود من التطبيق */ }
  })());
});
