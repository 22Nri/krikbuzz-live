// Network first, cache as fallback: always fresh online, still opens offline.
const CACHE = 'krikbuzz-v1';
const SHELL = ['/', '/style.css', '/app.js', '/icon.svg', '/manifest.webmanifest'];

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))));
self.addEventListener('fetch', (e) => {
  const { pathname } = new URL(e.request.url);
  const cacheable = SHELL.includes(pathname) || /^\/api\/matches\/demo(\/leaderboard)?$/.test(pathname);
  if (e.request.method !== 'GET' || !cacheable) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request)));
});
