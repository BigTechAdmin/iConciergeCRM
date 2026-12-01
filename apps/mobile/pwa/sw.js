/* =============================================================================
 * LGERP Resident — service worker.
 *
 * Hand-written, no Workbox, no build plugin. That is deliberate: this file is
 * shipped verbatim inside LGERP.zip and served as-is by serve.cjs, so what a
 * council runs is exactly what is reviewed here. A generated worker would be a
 * minified blob nobody in the delivery chain could read, for a file whose whole
 * job is deciding what is and is not allowed to be kept on a resident's phone.
 *
 * WHERE THIS FILE LIVES AND WHY: apps/mobile/pwa/, NOT apps/mobile/dist/.
 * `npx expo export --output-dir dist` deletes and rewrites dist on every export.
 * Anything the PWA needs that lives in dist is one export away from silently
 * vanishing, and the failure would not show up until a resident tried to open
 * the app on a train. serve.cjs serves this file at the ROOT path `/sw.js` —
 * root scope is required, a worker served from `/pwa/sw.js` could only control
 * pages under `/pwa/`, i.e. nothing.
 *
 * -----------------------------------------------------------------------------
 * CACHE VERSION
 * -----------------------------------------------------------------------------
 * Bump CACHE_VERSION whenever the LOGIC in this file changes. It is not tied to
 * the app build: a new `expo export` does not need a new worker, because the app
 * bundle is content-hashed and picked up by the runtime rules below. Bumping it
 * on every export would throw away every resident's offline copy for nothing.
 * ========================================================================== */

const CACHE_VERSION = 'lgerp-resident-v2';   // v2: added push + notificationclick

/* The app shell: the few files that must be present for the app to open with no
 * network at all. Note what is NOT here — the JS bundle. Its filename contains a
 * content hash that changes on every export, so a hand-maintained precache list
 * would be wrong the moment anybody rebuilt. It is cached at runtime instead;
 * see "the stale bundle problem" below. */
const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/pwa/icon-192.png',
  '/pwa/icon-512.png',
  '/pwa/icon-maskable-192.png',
  '/pwa/icon-maskable-512.png',
  '/pwa/apple-touch-icon-180.png',
  '/favicon.ico',
];

/* -----------------------------------------------------------------------------
 * THE PRIVACY RULE — /api IS NEVER CACHED. NOT EVER.
 * -----------------------------------------------------------------------------
 * This is the first thing the fetch handler does, before any other decision,
 * and it is not a caching preference — it is the product's privacy model
 * expressed in code.
 *
 * LGERP's guarantee is that a resident sees ONLY their own, CURRENT information.
 * A cached API response breaks both halves of that:
 *
 *   * A cached resident record, rates balance, or list of service requests is a
 *     copy of someone's personal data sitting in a shared browser profile,
 *     readable after they sign out and readable by the next person to open the
 *     app on a family tablet or a library PC.
 *   * A cached response is by definition STALE. Serving yesterday's list of
 *     requests as though it were today's is how a resident concludes their
 *     report was never lodged — or worse, sees a record that has since been
 *     corrected or withdrawn.
 *
 * Cached ERRORS are excluded for the same reason: a 401 or a 500 kept and
 * replayed would keep telling a resident they are signed out after they have
 * signed back in.
 *
 * `/health` is on the list too. It is the API's own liveness probe, it is what
 * the app uses to tell "you are offline" from "the server has not finished
 * starting", and a cached answer would make that test lie in both directions.
 *
 * The paths are matched regardless of origin, because the API may be on its own
 * port (http://host:3000/api/...) or behind a reverse proxy sharing this page's
 * origin (https://council.nsw.gov.au/api/...). Both shapes must be excluded.
 * The cross-origin case is also caught by the same-origin check further down;
 * this rule is stated separately and FIRST so it cannot be weakened by an edit
 * to the origin logic.
 *
 * db/residentmoduletest.js and db/releasecheck.js both fail the build if this
 * check stops being the first thing in the fetch handler.
 * -------------------------------------------------------------------------- */
function isNeverCacheable(url) {
  const p = url.pathname;
  if (p === '/api' || p.startsWith('/api/')) return true;   // resident data — never
  if (p === '/health' || p === '/api/health') return true;  // liveness must be live
  // The runtime config script tells the page where the API is. serve.cjs already
  // serves it `no-store`, for the reason written there: a stale copy points the
  // app at yesterday's API address for days. A service worker cache is exactly
  // that danger with a longer memory, so it is excluded here as well.
  if (p === '/lgerp-config.js') return true;
  // This worker and its registration script. A cached copy of either is how an
  // app becomes impossible to update.
  if (p === '/sw.js' || p === '/lgerp-pwa.js') return true;
  return false;
}

/* The one file whose name changes on every export. Only ever one of these is
 * current, so caching a new one is also the signal to delete the old. */
const BUNDLE_PREFIX = '/_expo/static/js/web/';

/**
 * Find the current app bundle by READING index.html, rather than by being told.
 *
 * This is the piece that lets the precache list stay honest without anybody
 * maintaining it. `expo export` names the bundle with a content hash, so its
 * filename is different after every export and any list written down here would
 * be wrong by the next build. index.html always names the right one, so we ask
 * it.
 *
 * It exists because of a real gap on the FIRST visit. A worker does not control
 * the page that registered it until it has installed, activated and claimed —
 * by which time that page has already fetched its bundle, straight past the
 * worker and into nothing but the browser's own HTTP cache. A resident who
 * opened the app once and then lost signal had an installed service worker, a
 * cached shell, and no bundle to run: the app would open to a blank page, which
 * is a worse outcome than the browser's offline error, because it looks like the
 * council's app is broken rather than like the phone has no signal.
 *
 * Failure is deliberately silent and non-fatal: if index.html cannot be read or
 * has changed shape, the bundle is simply cached the ordinary way on the next
 * controlled load. A parsing quirk must not cost the resident the whole feature.
 */
async function discoverBundle() {
  try {
    const res = await fetch('/index.html', { cache: 'reload' });
    if (!res || !res.ok) return [];
    const html = await res.text();
    const m = html.match(/["'](\/_expo\/static\/js\/web\/[^"']+\.js)["']/);
    return m ? [m[1]] : [];
  } catch {
    return [];
  }
}

/* -----------------------------------------------------------------------------
 * install — cache the shell, then take over immediately.
 * -------------------------------------------------------------------------- */
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    // The shell, plus whichever content-hashed bundle index.html currently names.
    const files = SHELL.concat(await discoverBundle());
    // Added one at a time rather than with addAll(), because addAll() is
    // all-or-nothing: one 404 on one icon and the ENTIRE install fails, leaving
    // the resident with no offline support and no error anybody would see. A
    // missing icon should cost the icon, not the feature.
    await Promise.all(files.map((url) =>
      cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
    ));

    /* --------------------------------------------------------------------
     * skipWaiting: YES, deliberately.
     *
     * The default is for a new worker to sit in "waiting" until every tab
     * running the old one is closed. The usual argument for leaving it that
     * way is that skipWaiting can swap the worker under a page that is still
     * running the previous build's JavaScript, and if that page later
     * lazy-loads a code chunk the new worker no longer has, it breaks.
     *
     * That argument does not apply here, and the cost of the default does.
     *
     *   * It does not apply because the Expo web export is a SINGLE bundle with
     *     no runtime code splitting. Everything the running page needs was
     *     fetched before first paint. There is no later chunk request to fail.
     *   * The cost of the default is severe for this product specifically. An
     *     installed PWA in standalone mode is not a tab anybody closes; it is
     *     an icon on a home screen that gets resumed for months. "Waiting until
     *     all tabs close" means, in practice, never — so a fix shipped to a
     *     council would never reach the residents who installed it, and there
     *     is no support path for "please clear your service worker" that a
     *     council can walk a resident through over the phone.
     *
     * The named failure this is supposed to prevent — two versions running in
     * different tabs — is prevented instead by pairing this with clients.claim()
     * below, so exactly ONE worker controls every open page from the moment it
     * activates. What differs between tabs after an update is only which bundle
     * each already has in memory, and that resolves on the next refresh.
     *
     * What we deliberately do NOT do is force that refresh. Auto-reloading on
     * controllerchange is the other common pattern, and in this app it would
     * mean a resident half-way through a service-request wizard watching the
     * page reload under them. The new bundle is picked up on the next
     * navigation, which happens on its own soon enough.
     * ------------------------------------------------------------------ */
    await self.skipWaiting();
  })());
});

/* -----------------------------------------------------------------------------
 * activate — drop every cache that is not this version, then claim the clients.
 * -------------------------------------------------------------------------- */
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.map((n) => (n === CACHE_VERSION ? null : caches.delete(n))));
    // Control pages that were already open, including the very first load after
    // registration. Without this, a resident who installs the app and
    // immediately loses signal has a worker that is active but controls nothing,
    // and gets the browser error page anyway — offline support that only starts
    // working on the second visit is the kind of thing that tests fine and
    // fails in the field.
    await self.clients.claim();
  })());
});

/* -----------------------------------------------------------------------------
 * fetch
 * -------------------------------------------------------------------------- */
self.addEventListener('fetch', (event) => {
  const req = event.request;

  let url;
  try { url = new URL(req.url); } catch { return; }

  // ===== PRIVACY RULE — FIRST, BEFORE ANY OTHER DECISION =====================
  // Not read from cache, not written to cache, not touched. Returning without
  // calling respondWith() hands the request straight back to the browser, so it
  // goes to the network exactly as if this worker did not exist.
  if (isNeverCacheable(url)) return;
  // ===========================================================================

  // Only GET is ever cacheable. A POST/PATCH/DELETE is a resident submitting
  // something; it must reach the server or fail visibly, never be answered from
  // a store. (Queuing writes for later is a real feature, and a real decision —
  // it is NOT something to slip in behind a cache layer.)
  if (req.method !== 'GET') return;

  // Anything on another origin is not ours. The API is the main case and is
  // already excluded above; this also covers fonts or maps a council might add.
  if (url.origin !== self.location.origin) return;

  /* --- Navigations: network first, cached shell as the fallback -------------
   * This is the half of the answer to the stale-bundle problem.
   *
   * index.html is the file that names the content-hashed bundle. If it were
   * served from cache first, a resident would keep loading the OLD index.html,
   * which names the OLD bundle, which is in cache — and they would be pinned to
   * that build forever, with no way for the council to push them off it. That
   * failure is worse than having no service worker at all, because it is
   * invisible and permanent.
   *
   * So: whenever there is a network, the resident gets the live index.html and
   * therefore the live bundle name. The cached copy is refreshed on every
   * successful load, so the offline fallback is always the last build that
   * actually worked for them. */
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          const cache = await caches.open(CACHE_VERSION);
          // Store under '/index.html' rather than under the requested URL: this
          // is a single-page app, every route resolves to the same document, and
          // caching one entry per visited route would fill the cache with copies.
          cache.put('/index.html', fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch {
        const cache = await caches.open(CACHE_VERSION);
        const shell = (await cache.match('/index.html')) || (await cache.match('/'));
        return shell || offlinePage();
      }
    })());
    return;
  }

  /* --- Everything else same-origin: cache first ----------------------------
   * The bundle, the fonts, the icons, the images. All of them are
   * content-hashed by the exporter, so a cached copy can never be stale: if the
   * content changed, the URL changed, and a changed URL is a cache MISS that
   * goes to the network. That is the other half of the stale-bundle answer, and
   * it is why cache-first is safe here while it would be a disaster for
   * index.html.
   *
   * A miss is fetched and then cached, so the resident's SECOND visit works
   * offline whether or not the file was in the install list. */
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const hit = await cache.match(req);
    if (hit) return hit;
    try {
      const fresh = await fetch(req);
      // Only 200s. An opaque or partial response cached here would be served
      // back forever as though it were the real file.
      if (fresh && fresh.status === 200 && fresh.type === 'basic') {
        await putAndPrune(cache, req, fresh.clone(), url);
      }
      return fresh;
    } catch {
      // No network and nothing cached. Let the request fail the way it would
      // without a worker — the app's own offline handling shows the bar.
      return Response.error();
    }
  })());
});

/**
 * Store a response, and — if it is the app bundle — delete the previous one.
 *
 * Without this, every export a resident ever loads leaves its bundle behind
 * forever: several megabytes each, in a quota the browser will eventually
 * evict WHOLESALE, taking the working offline copy with it. There is only ever
 * one current app bundle, so caching a new one is exactly the moment to drop
 * the old. Deliberately limited to the bundle directory: the hashed fonts and
 * images are small, are shared between builds, and pruning them by prefix would
 * throw away assets the current build still uses.
 */
async function putAndPrune(cache, req, res, url) {
  if (url.pathname.startsWith(BUNDLE_PREFIX)) {
    const keys = await cache.keys();
    await Promise.all(keys.map((k) => {
      const p = new URL(k.url).pathname;
      return p.startsWith(BUNDLE_PREFIX) && p !== url.pathname ? cache.delete(k) : null;
    }));
  }
  await cache.put(req, res).catch(() => {});
}

/* =============================================================================
 * PUSH NOTIFICATIONS
 * =============================================================================
 * A service worker is the ONLY place a browser will deliver a push message, and
 * it runs with no page open and no session — which is exactly why the payload
 * arriving here carries everything needed to draw the notification and nothing
 * else. It cannot call the API to fetch the rest: there is no token here.
 *
 * The message is encrypted end-to-end between the council's server and this
 * browser (RFC 8291); the push service in the middle routes an opaque blob it
 * cannot read. `event.data` below is the decrypted plaintext, decrypted by the
 * browser itself before this handler is called.
 *
 * WHAT IS IN THE PAYLOAD, AND WHAT IS DELIBERATELY NOT
 * -----------------------------------------------------------------------------
 * This notification renders on a LOCKED SCREEN, in front of whoever is near the
 * phone. The server decides what may appear there — see `lockScreenPayload` in
 * apps/api/src/push/push.service.ts — and the rule is that a notice addressed to
 * ONE resident shows only the council's name and the category, never its title
 * and never its body, while a council-wide broadcast may show its title because
 * it is the same sentence sent to the whole LGA and cannot be about anybody.
 *
 * This file does not re-derive that rule and must not soften it: it renders what
 * it is given. The one thing it adds is a floor — a payload it cannot parse
 * still produces a notification, because a silent push is worse than a vague
 * one (the resident has already been told the app would tell them).
 *
 * NOTE THE PRIVACY RULE ABOVE STILL HOLDS. Nothing here touches the cache and
 * nothing here fetches /api. A push handler that "helpfully" pre-fetched the
 * message would put a resident's correspondence into a shared browser's cache,
 * which is the one thing this worker exists to prevent.
 * ========================================================================== */

/* Brand assets for the notification. Both are already in the app shell, so they
 * are present offline. `badge` is the monochrome silhouette Android shows in the
 * status bar; without one it draws a grey square.
 *
 * These are PATHS, not colours, and that is what makes them follow the council's
 * brand for free: serve.cjs re-renders /pwa/icon-192.png in the council's own
 * colour when one is configured (see the icon block there and pwa/icon-render.cjs),
 * so a notification from a council on navy carries a navy badge without this file
 * knowing anything about it. Naming a colour here instead would have been a
 * second place for the brand to live and a second place for it to be wrong. */
const NOTIFY_ICON = '/pwa/icon-192.png';
const NOTIFY_BADGE = '/pwa/icon-192.png';

self.addEventListener('push', (event) => {
  /* Parsing is wrapped twice over. `event.data` is null for a "tickle" — a push
   * with no payload, which some services and most debugging tools send — and it
   * may be text that is not our JSON if anything upstream changes shape. Either
   * way a notification MUST be shown: on Chrome and Firefox, a push that
   * resolves without calling showNotification() triggers the browser's own
   * "This site has been updated in the background" message, which looks like a
   * bug in the council's app to everybody who sees it. */
  let payload = null;
  try { payload = event.data ? event.data.json() : null; } catch (e) { payload = null; }

  var title = (payload && typeof payload.title === 'string' && payload.title.trim())
    ? payload.title.trim()
    : 'Your council';
  var body = (payload && typeof payload.body === 'string' && payload.body.trim())
    ? payload.body.trim()
    : 'You have a new message. Open the app to read it.';

  event.waitUntil(self.registration.showNotification(title, {
    body: body,
    icon: NOTIFY_ICON,
    badge: NOTIFY_BADGE,
    /* Collapse key. The server sets it per MESSAGE, so a redelivery of the same
     * notice replaces the one already showing instead of stacking a second
     * copy — a resident who was sent one thing should see one thing. */
    tag: (payload && payload.tag) || 'lgerp',
    /* renotify false with a tag: replacing a notification must not buzz the
     * phone a second time for the same notice. */
    renotify: false,
    /* Never true. requireInteraction pins the notification on screen until it is
     * dismissed by hand, which for council correspondence is somebody else's
     * lock screen holding "My Service updates" in front of them all afternoon. */
    requireInteraction: false,
    /* Everything the click handler needs, and nothing it does not. */
    data: {
      screen: (payload && payload.screen) || null,
      params: (payload && payload.params) || null,
    },
  }));
});

/**
 * Tapping the notification.
 *
 * The order matters: focus a window that is ALREADY open before opening a new
 * one. A resident who has the app open and taps a notification should land in
 * their existing session, not get a second copy of the app in a second tab —
 * and on an installed PWA a second window is genuinely confusing, because the
 * home-screen icon only ever shows one.
 *
 * The destination is passed two different ways for two different situations,
 * because there is no single mechanism that covers both:
 *
 *   * A window is already open  → postMessage. The app is running and its
 *     navigator is live, so it can just navigate. `src/util/pushClient.ts`
 *     receives this.
 *   * Nothing is open           → openWindow with the target in the query
 *     string, and the app reads it once on start-up. A postMessage to a client
 *     that is still booting is delivered to nobody.
 *
 * The screen name is NOT trusted by either path — it was typed by staff into a
 * database and can name a screen this build does not have. The app checks it
 * against the navigator's own route list before using it.
 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.screen) || null;
  const params = (event.notification.data && event.notification.data.params) || null;

  event.waitUntil((async () => {
    const url = new URL('/', self.location.origin);
    if (target) {
      try {
        url.searchParams.set('lgerpPush', JSON.stringify({ screen: target, params: params }));
      } catch (e) { /* an un-stringifiable param is not worth losing the tap over */ }
    }

    let all = [];
    try {
      all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    } catch (e) { all = []; }

    for (const client of all) {
      // Same origin only — matchAll can return windows this worker does not own.
      let sameOrigin = false;
      try { sameOrigin = new URL(client.url).origin === self.location.origin; } catch (e) {}
      if (!sameOrigin) continue;
      try {
        client.postMessage({ type: 'lgerp-notification-click', screen: target, params: params });
      } catch (e) { /* a client that cannot receive is still worth focusing */ }
      try { await client.focus(); return; } catch (e) { /* fall through to openWindow */ }
    }

    try { await self.clients.openWindow(url.toString()); } catch (e) { /* nothing more to try */ }
  })());
});

/**
 * `pushsubscriptionchange` — the browser rotated or dropped the subscription.
 *
 * This handler deliberately does almost nothing, and the reason is worth writing
 * down rather than leaving as a gap. The obvious implementation is to
 * re-subscribe here and POST the new subscription to the API — but a service
 * worker holds NO session token, so that POST would be unauthenticated and the
 * server would have no way to know which resident the new subscription belongs
 * to. Making it possible would mean putting a long-lived credential somewhere
 * the worker can read, which is a much worse trade than the alternative.
 *
 * The alternative is what the app actually does: it re-subscribes and re-posts
 * on every start, so a rotated subscription repairs itself the next time the
 * resident opens the app. Until then the server's own send finds the old
 * endpoint returns 410 and deletes it, so nothing accumulates. The cost is that
 * a resident who never opens the app stops receiving pushes, which is the right
 * failure: they are not using it.
 */
self.addEventListener('pushsubscriptionchange', () => {
  /* Intentionally empty — see the comment above. */
});

/**
 * The last resort: offline, and even the shell is missing (install failed, or
 * storage was cleared). A plain page in the council's brand saying what has
 * happened is a better answer than the browser's error page, which reads as
 * "this app is broken" rather than "you have no signal".
 *
 * The two colours below are written out as literals ON PURPOSE, and serve.cjs
 * substitutes them on the way out (see brandWorker there). This file has to
 * remain a valid, standalone service worker that the release gate can read and
 * `node --check` can parse; a placeholder token would make it neither, to save a
 * two-line replace. `#0b5e56` is the default brand, and `#6b7280` is corrected
 * to the audited muted grey at the same time — it measures 4.0:1 here, on the
 * one screen a resident reaches when everything else has already failed.
 */
function offlinePage() {
  return new Response(
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>You are offline</title><style>' +
    'body{margin:0;height:100%;display:flex;align-items:center;justify-content:center;' +
    'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f6f6;color:#1f2430}' +
    'div{max-width:22rem;padding:2rem;text-align:center}h1{font-size:1.15rem;color:#0b5e56}' +
    'p{font-size:.95rem;line-height:1.5;color:#6b7280}</style></head><body><div>' +
    '<h1>You are offline</h1><p>The council app needs a connection to open for the ' +
    'first time. Reconnect and try again — after that it will open without one.</p>' +
    '</div></body></html>',
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}
