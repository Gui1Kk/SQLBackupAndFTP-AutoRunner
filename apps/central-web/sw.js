// Precaches the Central Web shell on the first visit so later visits start instantly.
// API, GraphQL, downloads and sockets are never cached: they always go to the network.
const VERSION = 'central-web-18';
const CACHE = `autorunner-${VERSION}`;
const SHELL = ['/', `/app.js?v=${VERSION}`, `/app.css?v=${VERSION}`, `/docs-theme.js?v=${VERSION}`, '/assets/AutoRunner.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('autorunner-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && url.pathname === '/') {
    // Stale-while-revalidate: the cached page opens at once and the fresh copy is kept for the next visit.
    event.respondWith(caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match('/');
      const fresh = fetch(request).then((response) => {
        if (response.ok) cache.put('/', response.clone());
        return response;
      });
      if (cached) {
        event.waitUntil(fresh.catch(() => {}));
        return cached;
      }
      return fresh;
    }));
    return;
  }
  if (SHELL.includes(url.pathname + url.search)) {
    event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
  }
});
