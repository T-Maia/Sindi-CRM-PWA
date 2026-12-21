// SindiCRM PWA service worker: caches the app shell for offline CRM use.
// The upstream proxy (/api/*) is always network-only: no PII or API response
// is ever stored in the Cache API.

const CACHE_VERSION = 'sindicrm-shell-v1';
const ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/temas.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/js/app.js',
  '/js/domain.js',
  '/js/crypto.js',
  '/js/idb.js',
  '/js/store.js',
  '/js/prefeitura.js',
  '/js/xlsx.js',
  '/js/local-api.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // proxy only, never cached
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/index.html'))
    );
    return;
  }
  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((resp) => {
        if (resp && resp.ok && /\.(?:js|css|html|webmanifest|png|svg)$/.test(url.pathname)) {
          const copy = resp.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
        }
        return resp;
      }).catch(() => caches.match('/index.html'));
    })
  );
});
