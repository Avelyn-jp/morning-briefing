const CACHE_NAME = 'mb-shell-v5';
const SHELL_ASSETS = [
  './',
  './index.html',
  './briefing.json',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function withCacheFlag(response) {
  const headers = new Headers(response.headers);
  headers.set('X-MB-Cache', '1');
  const body = await response.arrayBuffer();
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigation: instant cache-first shell (ignores ?v= query so ntfy taps open immediately),
  // while refreshing index.html in the background.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = (await cache.match('./index.html')) || (await cache.match('./'));
      const revalidate = fetch('./index.html', { cache: 'no-store' })
        .then(async (res) => {
          if (res.ok) await cache.put('./index.html', res.clone());
          return res;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(revalidate);
        return cached;
      }
      return (await revalidate) || new Response('Offline', { status: 503 });
    })());
    return;
  }

  // briefing.json: network-first (tiny ~2.5KB gzipped); fall back to cached copy on error or non-200
  if (url.pathname.endsWith('/briefing.json') || url.pathname === '/briefing.json') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const fresh = await fetch(request, { cache: 'no-store' });
        if (fresh.ok) {
          event.waitUntil(cache.put('./briefing.json', fresh.clone()));
          return fresh;
        }
      } catch {}
      const cached = await cache.match('./briefing.json');
      if (cached) return withCacheFlag(cached);
      return new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } });
    })());
    return;
  }

  // Static PWA assets (icons, manifest): cache-first with background refresh
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request, { ignoreSearch: true });
    const net = fetch(request)
      .then(async (res) => {
        if (res.ok) await cache.put(request, res.clone());
        return res;
      })
      .catch(() => null);
    if (cached) {
      event.waitUntil(net);
      return cached;
    }
    return (await net) || new Response('', { status: 404 });
  })());
});
