/* =============================================================================
 * LGERP service worker — makes the app SHELL load with no network so the user
 * can keep working after losing connectivity. Data is handled separately by the
 * app's offline layer (IndexedDB cache + write outbox in offline.ts); this worker
 * only caches the static shell (HTML + hashed JS/CSS/assets).
 *
 * Strategy:
 *   - the API is NEVER cached, by path, whatever origin it is on;
 *   - navigations  → network-first, fall back to the cached index.html (so any
 *     in-app route opens offline);
 *   - same-origin static assets → cache-first, then network (and cache it).
 *
 * WHY THE API EXCLUSION IS BY PATH AND NOT BY ORIGIN.
 * This worker used to skip the API by testing `url.origin !== self.location.origin`,
 * which was safe only for as long as the API happened to live on a different port.
 * It no longer does: behind the secure front door (Start-Secure.bat) the API is
 * served at /api on the SAME origin as this app, and the origin test would then
 * have swept every API GET into a cache-first rule with no expiry. Two things
 * follow from that, and both are serious:
 *
 *   1. The app freezes in time. A cached list is served ahead of the network
 *      indefinitely, so a staff member's edits appear not to save.
 *   2. Resident personal information is written to a persistent Cache Storage
 *      jar on what may be a shared workstation, and stays readable after sign-out.
 *
 * The second is a privacy defect, not a caching preference — this product's whole
 * model is that a resident's information is seen only by someone entitled to it,
 * now. So the exclusion is the FIRST thing the fetch handler does, before the
 * method check and before the origin check, and it is matched on the path so it
 * holds in both deployment shapes. Do not move it, and do not narrow it.
 * ==========================================================================*/
// Bumped from v1: any browser still holding a v1 cache may have API responses in
// it from a single-origin deployment, and activate() deletes every cache that is
// not the current one. The rename is what actually cleans those up.
const CACHE = 'lgerp-shell-v2';

/**
 * Paths this worker must never store or serve from cache.
 *
 * /health and /ready are liveness probes — a cached probe lies in both
 * directions, reporting a dead server as alive and vice versa. /metrics is
 * operational data. /lgerp-config.js is how the page is told where the API is,
 * so a cached copy would pin the app to yesterday's address for days — and
 * /manifest.webmanifest is generated from the same brand.json and carries the
 * council's name and colour, so it is stale in exactly the same way. Both are
 * served with Cache-Control: no-store by serve.cjs; this is the half of that
 * the browser's own HTTP cache does not cover.
 */
function neverCache(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/')
    || pathname === '/health' || pathname === '/ready' || pathname === '/environment'
    || pathname === '/metrics' || pathname === '/metrics.json'
    || pathname === '/lgerp-config.js'
    || pathname === '/manifest.webmanifest';
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/index.html']).catch(() => undefined)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // FIRST, before anything else: the API and the probes go straight to the
  // network, untouched and unrecorded. See the note at the top of this file.
  const url = new URL(req.url);
  if (neverCache(url.pathname)) return;
  if (req.method !== 'GET') return;                       // never touch writes
  if (url.origin !== self.location.origin) return;        // fonts etc. pass through

  // App navigations: try the network, fall back to the cached shell.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const net = await fetch(req);
        const c = await caches.open(CACHE); c.put('/index.html', net.clone());
        return net;
      } catch {
        return (await caches.match('/index.html')) || (await caches.match('/')) || Response.error();
      }
    })());
    return;
  }

  // Static assets: serve from cache first, then fill the cache from the network.
  event.respondWith((async () => {
    const hit = await caches.match(req);
    if (hit) return hit;
    try {
      const net = await fetch(req);
      if (net && net.ok && (net.type === 'basic' || net.type === 'default')) {
        const c = await caches.open(CACHE); c.put(req, net.clone());
      }
      return net;
    } catch {
      return hit || Response.error();
    }
  })());
});

/* ---- Staff push notifications (WF-E7) ---------------------------------------
   An approval waiting, a request returned, a reminder. The payload carries a
   title, a line and the screen to open; tapping the notice brings an open
   LGERP window forward, or opens one. Nothing here is cached. */
self.addEventListener('push', (event) => {
  let p = {};
  try { p = event.data ? event.data.json() : {}; } catch { p = { title: 'LGERP', body: event.data ? event.data.text() : '' }; }
  const title = p.title || 'LGERP';
  event.waitUntil(self.registration.showNotification(title, {
    body: p.body || '', tag: p.tag || undefined, data: { screen: p.screen || null }, icon: '/favicon.svg',
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const screen = event.notification.data && event.notification.data.screen;
  const url = screen ? `/?open=${encodeURIComponent(screen)}` : '/';
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) { if ('focus' in w) { await w.focus(); if (screen) w.postMessage({ lgerpOpen: screen }); return; } }
    if (self.clients.openWindow) await self.clients.openWindow(url);
  })());
});
