// Tiene l'app disponibile anche senza rete.
const V = 'venezia-10';
const BASE = ['/', '/app.js', '/stile.css', '/mappe/geo.json', '/img/logo-ges.svg', '/img/icona.png', ...['a', 'b', 'c', 'm', 'u', 'lag'].map(x => `/mappe/${x}.svg`), ...['cover', 'tolentini', 'canal', 'basilica', 'burano', 'rialto'].map(x => `/img/${x}.jpg`), ...['alegreya-400', 'alegreya-700', 'alegreya-800', 'stardos-700'].map(x => `/font/${x}.woff2`)];
addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(BASE)).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => clients.claim())));
addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const foto = /^\/api\/(foto|mini)\//.test(u.pathname);
  if (u.pathname.startsWith('/api/') && !foto) return;
  const chiave = e.request.mode === 'navigate' ? '/' : u.pathname;
  e.respondWith(caches.open(V).then(async c => {
    const vecchio = await c.match(chiave);
    if (foto && vecchio) return vecchio;
    const nuovo = fetch(e.request).then(r => { if (r.ok) c.put(chiave, r.clone()); return r; });
    if (vecchio) { e.waitUntil(nuovo.catch(() => {})); return vecchio; }
    return nuovo;
  }));
});
