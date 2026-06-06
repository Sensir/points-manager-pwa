// 积分管理中心 PWA — Service Worker
// 策略：静态资源 Cache First，API Network Only

const CACHE = 'points-pwa-v1';

self.addEventListener('install', (e) => {
  console.log('[SW] Install');
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  console.log('[SW] Activate');
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // API: network only
  if (url.pathname.startsWith('/api/')) return;

  // Static assets: cache first
  const isStatic = ['script', 'style', 'image', 'font', 'manifest'].includes(e.request.destination)
    || url.pathname.endsWith('.svg');

  if (isStatic) {
    e.respondWith(
      caches.match(e.request).then((cached) => {
        const fetched = fetch(e.request).then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, clone));
          }
          return res;
        });
        return cached || fetched;
      })
    );
    return;
  }

  // Navigation: network first, fallback to cache
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, clone));
          return res;
        })
        .catch(() => caches.match(e.request))
    );
  }
});
