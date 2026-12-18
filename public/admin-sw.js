// Service worker لأبلكيشن الأدمن (/admin): الإشعارات، ولو النت فاصل بيفتح آخر نسخة من اللوحة.
const SHELL = 'nawarona-admin-v1';
const FILES = ['/admin', '/assets/page.css', '/assets/admin.css', '/assets/admin.js', '/img/logo-mark.webp', '/img/logo-word.webp'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('nawarona-admin-') && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// النت الأول دايمًا (الطلبات لازم تبقى جديدة). الكاش للصفحة وملفاتها بس لو مفيش نت
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  if (!(e.request.mode === 'navigate' || FILES.includes(u.pathname))) return;
  e.respondWith(fetch(e.request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(SHELL).then(c => c.put(u.pathname, copy)); }
    return res;
  }).catch(() => caches.match(u.pathname).then(r => r || new Response('مفيش نت دلوقتي', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }))));
});

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data && e.data.text() }; }
  const jobs = [self.registration.showNotification(d.title || 'نورونا', {
    body: d.body || 'فيه جديد في الطلبات',
    tag: d.tag || 'nawarona', renotify: true,
    icon: '/img/admin-192.png', badge: '/img/admin-badge.png',
    lang: 'ar', dir: 'rtl', vibrate: [120, 60, 120],
    data: { url: d.url || '/admin' },
  })];
  if ('setAppBadge' in navigator && typeof d.badge === 'number') jobs.push((d.badge ? navigator.setAppBadge(d.badge) : navigator.clearAppBadge()).catch(() => {}));
  jobs.push(self.clients.matchAll({ type: 'window' }).then(cs => cs.forEach(c => c.postMessage({ type: 'refresh' }))));
  e.waitUntil(Promise.all(jobs));
});

// الدوسة على الإشعار: لو الأبلكيشن مفتوح بيروح للطلب، ولو مقفول بيفتحه عليه
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/admin', location.origin);
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.find(x => new URL(x.url).pathname === '/admin');
    if (c) { c.postMessage({ type: 'open', code: decodeURIComponent(url.hash.slice(1)) }); return c.focus(); }
    return self.clients.openWindow(url.href);
  }));
});

// لو المتصفح غيّر الاشتراك لوحده (نادر): بنسجّل الجديد
self.addEventListener('pushsubscriptionchange', e => {
  const sub = e.newSubscription;
  if (!sub) return;
  e.waitUntil(fetch('/api/admin/push/sub', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub.toJSON()) }).catch(() => {}));
});
