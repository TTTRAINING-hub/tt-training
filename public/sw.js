// TT Training — service worker: deixa o app instalável e abre mais rápido.
// Estratégia: o app em si (HTML/JS/CSS) SEMPRE vem da rede quando há internet,
// para ninguém ficar preso numa versão velha; só imagens e ícones usam cache.
// API sempre vai à rede (dados frescos), sem cache.
const CACHE = 'tt-training-v22';
const ASSETS = [
  '/',
  '/index.html',
  '/styles.css?v=22',
  '/tt-offline.js?v=22',
  '/app.js?v=22',
  '/logo.webp',
  '/icon-192.png',
  '/icon-512.png',
  '/manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE && k !== 'tt-videos-v1').map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

function isAppShell(url) {
  return url.pathname === '/' ||
    url.pathname === '/index.html' ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css');
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  // API: sempre rede (dados frescos), sem cache.
  if (url.pathname.startsWith('/api/')) return;
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    isAppShell(url)
      ? fetch(event.request).then((resp) => {
          if (resp && resp.status === 200) {
            const copy = resp.clone();
            caches.open(CACHE).then((cache) => cache.put(event.request, copy));
          }
          return resp;
        }).catch(() => caches.match(event.request).then((hit) => hit || caches.match('/index.html')))
      : caches.match(event.request).then((cached) => {
          const network = fetch(event.request).then((resp) => {
            if (resp && resp.status === 200) {
              const copy = resp.clone();
              caches.open(CACHE).then((cache) => cache.put(event.request, copy));
            }
            return resp;
          }).catch(() => cached);
          return cached || network;
        })
  );
});
