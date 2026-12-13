/* Munshi service worker: the app opens even on a dropped connection.
 * Network first, so a fresh deploy always wins; the cache is only the fallback.
 * /api/ calls and other origins are never touched. */
const CACHE = 'munshi-shell-v37';
const SHELL = ['/', '/styles.css', '/i18n.js', '/vad.js', '/core.js', '/card.js', '/ear-vosk.js', '/ear-sarvam.js', '/handsfree.js', '/upi.js', '/upi-scanner.js', '/upi-setup.js', '/app.js', '/bahi.js', '/bahi.css',
  '/onboarding.js', '/manifest.webmanifest', '/icon.svg',
  '/proof', '/proof/proof.css', '/proof/bench.js', '/proof/proof.js', '/proof/sentences.json'];

self.addEventListener('install', (event) => {
  // One by one, so a missing file never fails the install.
  event.waitUntil(caches.open(CACHE).then((cache) => Promise.all(SHELL.map((url) =>
    fetch(url).then((res) => (res.ok ? cache.put(url, res) : null)).catch(() => null)))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('munshi-shell-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // /models/: the offline ear keeps its own copy (IndexedDB); a second 44 MB one here is waste.
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')
    || url.pathname.startsWith('/models/')) return;
  event.respondWith(fetch(req).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
    }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true })
    .then((hit) => hit || (req.mode === 'navigate' ? caches.match('/') : undefined))
    .then((hit) => hit || Response.error())));
});
