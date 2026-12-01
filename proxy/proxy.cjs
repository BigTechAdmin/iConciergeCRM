/* =============================================================================
 * LGERP — the TLS front door.
 *
 * One process. Node standard library only (node:https, node:http, node:tls,
 * node:crypto, node:fs). Nothing to install; it runs straight out of the
 * delivered zip, like the two static servers it sits in front of.
 *
 *   node proxy/proxy.cjs
 *
 * WHAT IT IS FOR
 * --------------
 * Without it, a council install is three plain-HTTP servers on three ports,
 * bound to every network card on the machine. Staff sign-in tokens and resident
 * passwords cross the council LAN in the clear, and — because a browser only
 * runs a service worker in a SECURE CONTEXT — the resident app gets no offline
 * support and Android never offers to install it. This process is what turns
 * both of those around.
 *
 * -----------------------------------------------------------------------------
 * THE LAYOUT, AND WHY IT IS TWO HOSTNAMES RATHER THAN TWO PATHS
 * -----------------------------------------------------------------------------
 * The obvious design — one hostname, staff under /staff, residents under / —
 * cannot be built out of these two apps, and would be wrong even if it could.
 * Three independent reasons, any one of them sufficient:
 *
 *  1. BOTH APPS ARE BUILT FOR THE ROOT OF AN ORIGIN. The staff bundle asks for
 *     `/assets/index-*.js`; the resident bundle asks for `/_expo/static/js/...`;
 *     the resident manifest declares `"start_url": "/"` and `"scope": "/"` and
 *     its icons at `/pwa/...`. Those are absolute paths baked into built
 *     artefacts. Moving either app under a prefix means re-exporting it with a
 *     different base — a toolchain the council does not have and, per the
 *     product's own rule, must never need.
 *
 *  2. THERE CAN ONLY BE ONE `/sw.js`. Both apps register a service worker at the
 *     root, and a worker's scope is capped at the directory it was served from.
 *     Serving the resident worker at `/resident/sw.js` would scope it to
 *     `/resident/` — i.e. to nothing, since the resident app lives at the root.
 *     Two apps that each need root scope cannot share an origin, full stop.
 *
 *  3. ONE ORIGIN MEANS ONE STORAGE JAR. localStorage, IndexedDB and Cache
 *     Storage are per-origin. The staff session token is kept in
 *     `localStorage['lgerp.token']`. Put the resident app on the same origin and
 *     resident-facing code shares a jar with a staff bearer token — collapsing
 *     the one boundary this product cares about most. The privacy model is
 *     "a resident only ever sees their own information"; handing the resident
 *     origin read access to staff credentials is the opposite of that.
 *
 * And a fourth reason that is about the council rather than the code: staff and
 * residents are different audiences. A council that later publishes the resident
 * app to the internet, or reverse-publishes it through their own gateway, must
 * be able to expose ONE of these and not the other. That is a DNS name and a
 * firewall rule when they are separate hostnames; it is a fragile path rule in
 * somebody else's appliance when they are not.
 *
 * So: NAME-BASED VIRTUAL HOSTING. One listener, two sites, chosen by the Host
 * header (and by SNI for certificate selection):
 *
 *     https://my.council.nsw.gov.au/          -> resident app   (127.0.0.1:8081)
 *     https://my.council.nsw.gov.au/api/**    -> API            (127.0.0.1:3000)
 *     https://my.council.nsw.gov.au/health    -> API
 *
 *     https://staff.council.nsw.gov.au/       -> staff app      (127.0.0.1:5173)
 *     https://staff.council.nsw.gov.au/api/** -> API
 *     https://staff.council.nsw.gov.au/health, /ready, /metrics -> API
 *
 * The API is served from BOTH origins, at `/api` on each. That is not
 * duplication for its own sake: both front ends resolve the API's address at run
 * time and, when the page is on port 443, they assume the API shares the page's
 * origin (see apps/mobile/src/apiBase.ts and the same logic in
 * apps/web/src/api.ts). Serving `/api` under each hostname satisfies that
 * assumption exactly, and has the pleasant side effect that CORS never engages
 * at all — every request the apps make is same-origin.
 *
 * `/metrics` is served on the STAFF site only. Route labels and queue depths are
 * reconnaissance, residents have no business with them, and the resident host is
 * the one a council might publish to the internet.
 *
 * THE ONE-HOSTNAME FALLBACK
 * -------------------------
 * Some councils will only get one name issued. An origin is scheme + host +
 * PORT, so two ports on one name are still two origins with separate storage and
 * separate worker scopes — and one certificate covers both. In that mode the
 * resident app takes 443 (residents are the many, and the clean name is what
 * gets printed on a rates notice) and staff move to 8443. Configure-Network.bat
 * sets this up and explains it.
 *
 * -----------------------------------------------------------------------------
 * X-FORWARDED-*, AND THE TRAP THIS PROXY EXISTS TO CLOSE
 * -----------------------------------------------------------------------------
 * The API only believes `X-Forwarded-For` when `TRUST_PROXY` is set, and its
 * rate limiting keys on the client IP. Set `TRUST_PROXY` with nothing actually
 * in front and any client can put whatever it likes in that header and walk
 * straight through every rate limit, including the sign-in limiter.
 *
 * Two things here make that combination unreachable by accident:
 *
 *   * Nothing writes `TRUST_PROXY` into the saved settings. It is set by
 *     start-secure-windows.ps1, in the API child process only, in the same
 *     breath as `HOST=127.0.0.1` — so the API that trusts the header is also an
 *     API that cannot be reached except through this process. Plain Start.bat
 *     never sets either.
 *
 *   * This proxy OVERWRITES the forwarding headers rather than appending to
 *     them. Whatever a client sent is discarded and replaced with what the
 *     socket actually says. Even a mis-set `TRUST_PROXY` therefore cannot be
 *     fed a forged address through this path.
 * ===========================================================================*/
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const { loadTlsMaterial, inspectServedCertificate, runtimePort, nameMatches } = require('./tls-material.cjs');
const pages = require('./pages.cjs');

const ROOT = path.join(__dirname, '..');
const env = process.env;

/* ---------------------------------------------------------------------------
 * Settings.
 *
 * Everything is read from the environment, which start-secure-windows.ps1 fills
 * in from local-network.ps1 (written by Configure-Network.bat). Defaults are
 * chosen so that `node proxy/proxy.cjs` with a certificate and nothing else
 * still does something sensible on one machine.
 * ------------------------------------------------------------------------- */
const num = (v, d) => (/^\d+$/.test(String(v || '').trim()) ? Number(v) : d);
const lower = (v) => String(v || '').trim().toLowerCase();

const CONFIG = {
  bind: (env.LGERP_PROXY_BIND || '0.0.0.0').trim(),
  residentHost: lower(env.LGERP_RESIDENT_HOST) || 'localhost',
  residentPort: num(env.LGERP_RESIDENT_PORT, 443),
  staffHost: lower(env.LGERP_STAFF_HOST) || lower(env.LGERP_RESIDENT_HOST) || 'localhost',
  // Staff default to 443 when they have a name of their own, and to 8443 when
  // they are sharing the resident app's name — because two apps on one name and
  // one port is the one arrangement that cannot work (see the header comment),
  // and the default should never be the arrangement that refuses to start.
  staffPort: num(env.LGERP_STAFF_PORT,
    (lower(env.LGERP_STAFF_HOST) && lower(env.LGERP_STAFF_HOST) !== lower(env.LGERP_RESIDENT_HOST)) ? 443 : 8443),
  staffEnabled: lower(env.LGERP_STAFF_SITE) !== 'off',
  // Where the three real servers are. Localhost by default and on purpose: the
  // whole point of the front door is that nothing else is reachable.
  apiTarget: { host: (env.LGERP_API_HOST || '127.0.0.1').trim(), port: num(env.LGERP_API_PORT_INTERNAL, 3000) },
  staffTarget: { host: '127.0.0.1', port: num(env.LGERP_STAFF_TARGET_PORT, runtimePort(path.join(ROOT, 'apps', 'web'), 5173)) },
  residentTarget: { host: '127.0.0.1', port: num(env.LGERP_RESIDENT_TARGET_PORT, runtimePort(path.join(ROOT, 'apps', 'mobile'), 8081)) },
  // Plain HTTP, purely to bounce people to the secure address. `off` disables it
  // for a council whose own gateway already owns port 80.
  redirectPort: lower(env.LGERP_HTTP_REDIRECT_PORT) === 'off' ? null : num(env.LGERP_HTTP_REDIRECT_PORT, 80),
  // How long a backend may take. Generous, because a resident submission can
  // carry several megabytes of base64 photographs over a phone connection.
  upstreamIdleMs: num(env.LGERP_PROXY_UPSTREAM_TIMEOUT_MS, 120000),
  hstsMaxAge: num(env.LGERP_HSTS_MAX_AGE, 86400),
  hstsRequested: lower(env.LGERP_HSTS) !== 'off',
};

/* ---------------------------------------------------------------------------
 * Which paths belong to the API.
 *
 * Taken from what the API actually mounts, not from a guess: every controller is
 * `@Controller('api/...')`, plus `/health` (app.module.ts) and `/ready`,
 * `/metrics`, `/metrics.json` (common/ops.controller.ts). Anything not on this
 * list goes to the site's static server, which is what makes the single-page
 * fallback work.
 * ------------------------------------------------------------------------- */
const API_EXACT = new Set(['/api', '/health', '/ready']);
const METRICS_EXACT = new Set(['/metrics', '/metrics.json']);

function routeFor(site, pathname) {
  if (pathname === '/api' || pathname.startsWith('/api/')) return 'api';
  if (API_EXACT.has(pathname)) return 'api';
  if (METRICS_EXACT.has(pathname)) return site.metrics ? 'api' : 'blocked';
  return 'app';
}

/* ---------------------------------------------------------------------------
 * Security headers.
 *
 * Applied to everything this front door serves, and deliberately narrow. A full
 * Content-Security-Policy is NOT imposed here: the staff app loads its typeface
 * from fonts.googleapis.com and carries inline <style>, the resident bundle is
 * generated by Expo, and a policy written blind against two apps this file is
 * not allowed to modify would break them in ways nobody would connect back to
 * the proxy. `frame-ancestors 'none'` is the one CSP directive that cannot
 * break rendering, so that is the one that is set.
 *
 * `Permissions-Policy` is likewise chosen not to break anything real. The
 * resident app attaches photos through a file input (which is not gated by this
 * header at all), so the capabilities that are switched off are the ones nothing
 * in LGERP uses and which are worth denying to any code that finds its way onto
 * the page.
 * ------------------------------------------------------------------------- */
const FRAMEABLE_PAYMENT_PAGE = /^\/api\/payments\/(bpoint-result|hosted-sim)\/[^/?]+\/LG[0-9A-F]{18}(\?|$)/;
const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'microphone=(), payment=(), usb=(), serial=(), bluetooth=(), midi=(), display-capture=()',
};

/* -----------------------------------------------------------------------------
 * HSTS, and the risk of turning it on.
 *
 * `Strict-Transport-Security` tells a browser to refuse plain HTTP to this
 * hostname for the next N seconds, and — the part that bites — to refuse to let
 * the user click through a certificate warning on it either. That is exactly
 * what you want on the public internet and exactly what can strand a council:
 *
 *   * With a SELF-SIGNED certificate, every browser warns, and the user's only
 *     way in is the "proceed anyway" link. HSTS removes that link. Turning HSTS
 *     on alongside a self-signed certificate would make the system unreachable
 *     from every machine that had ever loaded it. So the self-check below
 *     switches HSTS OFF whenever the certificate turns out to be self-signed,
 *     regardless of configuration.
 *
 *   * `includeSubDomains` on a name like `council.nsw.gov.au` would apply to
 *     every OTHER service on that domain, including ones this council did not
 *     put behind TLS. It is never sent. Nor is `preload`, which is close to
 *     irreversible.
 *
 *   * The max-age default is ONE DAY, not the customary year. On a LAN name with
 *     an internal CA, a certificate that expires or is replaced with one the
 *     machines do not trust is a real Tuesday-morning event, and a one-day
 *     memory means the mistake ages out over lunch instead of over a year.
 *     A council with a public certificate and a mature renewal process should
 *     raise it; RUNBOOK.md says so.
 *
 * Default is OFF until the self-check proves the certificate is not self-signed.
 * Failing safe here means failing towards "reachable".
 * -------------------------------------------------------------------------- */
let hstsHeaderValue = null;

function isIpLiteral(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

/* ---------------------------------------------------------------------------
 * Hop-by-hop headers, which by definition must not be forwarded.
 *
 * Copying `connection` or `transfer-encoding` through a proxy is the classic way
 * to produce request smuggling and mangled chunked bodies. `host` is dropped
 * because we set our own for the backend.
 * ------------------------------------------------------------------------- */
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

function scrubbedRequestHeaders(req, targetHostHeader, clientIp, forwardedHost) {
  const out = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const key = k.toLowerCase();
    if (HOP_BY_HOP.has(key)) continue;
    if (key === 'host') continue;
    // OVERWRITTEN, NEVER APPENDED. Whatever the client claimed about its own
    // address is discarded here — see the header comment. Appending would leave
    // a forged value in the chain for the API to pick the wrong entry out of.
    if (key === 'x-forwarded-for' || key === 'x-forwarded-proto' ||
        key === 'x-forwarded-host' || key === 'x-forwarded-port' ||
        key === 'x-real-ip' || key === 'forwarded') continue;
    out[k] = v;
  }
  out.host = targetHostHeader;
  out['x-forwarded-for'] = clientIp;
  out['x-forwarded-proto'] = 'https';
  out['x-forwarded-host'] = forwardedHost;
  out['x-real-ip'] = clientIp;
  return out;
}

/**
 * The client's address, as the socket sees it.
 *
 * Node reports IPv4 connections on a dual-stack listener as `::ffff:192.0.2.7`.
 * Left as-is, every rate-limit bucket and every audit line carries that prefix,
 * which is correct but unreadable and does not match what an operator sees in
 * `netstat`. Normalising it costs one line.
 */
function clientAddress(req) {
  const raw = (req.socket && req.socket.remoteAddress) || '';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

/* ---------------------------------------------------------------------------
 * The staff service worker interlock.
 *
 * apps/web/public/sw.js caches every same-origin GET it sees, cache-first, with
 * no expiry — and it decides "same origin" by comparing origins, because until
 * now the API genuinely was a different origin (http://host:3000). Putting the
 * API on the staff app's OWN origin, which is precisely what this front door
 * does, brings every `/api/...` GET inside that rule. The consequences are not
 * subtle:
 *
 *   * the staff app freezes in time — a cached list of properties is served
 *     ahead of the network for as long as the browser keeps it, so edits appear
 *     not to save; and
 *   * resident personal information ends up in a persistent, shared Cache
 *     Storage jar on what may be a shared workstation.
 *
 * The permanent fix is three lines in apps/web/public/sw.js (skip `/api`,
 * `/health`, `/ready`, `/metrics`) — the resident worker has had exactly that
 * rule from the start. This file is not allowed to make that change, and it is
 * not allowed to ship the failure either.
 *
 * So: when the shipped staff worker does not exclude the API, the front door
 * serves a TOMBSTONE in its place — a worker that unregisters itself and empties
 * its caches. That costs the staff app its offline shell, which is a
 * convenience, and protects correctness and privacy, which are not. It also
 * heals a browser that already registered the unsafe worker, which nothing else
 * can do. When a fixed worker ships, the check passes and the real file is
 * served untouched.
 * ------------------------------------------------------------------------- */
const STAFF_SW_FILE = path.join(ROOT, 'apps', 'web', 'dist', 'sw.js');

function staffWorkerExcludesApi() {
  let src;
  try { src = fs.readFileSync(STAFF_SW_FILE, 'utf8'); } catch { return null; }  // no worker at all
  return /startsWith\(\s*['"]\/api/.test(src) || /pathname\s*===\s*['"]\/api['"]/.test(src);
}

const TOMBSTONE_SW = `/* LGERP — replacement service worker, served by the TLS front door.
 *
 * The staff service worker in this build caches every same-origin GET with no
 * expiry. Behind the front door the API shares the staff app's origin, so that
 * rule would cache council data permanently and serve it ahead of the network.
 * Rather than let that happen, this stands in its place: it removes itself and
 * everything the previous worker had stored.
 *
 * Effect: the staff app has no offline shell, and is otherwise completely
 * normal. Restore it by excluding /api, /health, /ready and /metrics from
 * caching in apps/web/public/sw.js and rebuilding. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key);
    await self.registration.unregister();
    for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url);
  })());
});
`;

/* ---------------------------------------------------------------------------
 * The proxying itself.
 *
 * Streamed in both directions — `req.pipe(upstream)` and `upstream.pipe(res)` —
 * never buffered. A resident's report can carry 30 MB of base64 photographs, and
 * buffering those would mean the front door holding every concurrent submission
 * in memory at once for no benefit whatsoever.
 * ------------------------------------------------------------------------- */
function proxy(req, res, target, part, site) {
  const clientIp = clientAddress(req);
  const forwardedHost = req.headers.host || site.host;
  const headers = scrubbedRequestHeaders(req, target.host + ':' + target.port, clientIp, forwardedHost);

  const upstream = http.request({
    host: target.host,
    port: target.port,
    method: req.method,
    path: req.url,
    headers,
    // No agent pooling by default: keep-alive to a backend that restarts (which
    // is the normal way a council fixes anything) leaves stale sockets that fail
    // the next request with a socket hang up. A fresh connection per request
    // costs nothing measurable over loopback.
    agent: false,
  });

  upstream.setTimeout(CONFIG.upstreamIdleMs, () => {
    upstream.destroy();
    sendPage(res, 504, pages.timeoutPage(part));
  });

  upstream.on('response', (up) => {
    const outHeaders = {};
    for (const [k, v] of Object.entries(up.headers)) {
      if (HOP_BY_HOP.has(k.toLowerCase())) continue;
      outHeaders[k] = v;
    }
    // Ours win. The API already sets nosniff/X-Frame-Options/Referrer-Policy for
    // itself; re-setting them here means the STATIC servers get them too, and
    // means one place decides what the origin's headers are.
    Object.assign(outHeaders, securityHeadersFor(site, req));
    /* THE TWO PAGES THAT ARE MEANT TO BE FRAMED (BR-14). The bank's payment
       page sends its frame back to LGERP's server, and that return page (and
       the test-mode stand-in for the bank's page) is shown INSIDE the staff
       app or the resident app. The API gives those pages their own policy,
       naming who may frame them, and removes X-Frame-Options; overriding that
       here with "frame-ancestors 'none'" would leave the payment frame blank
       just as the bank finished. Every other response keeps the front door's
       headers. */
    if (FRAMEABLE_PAYMENT_PAGE.test(String(req.url || '')) && up.headers['content-security-policy']) {
      outHeaders['Content-Security-Policy'] = up.headers['content-security-policy'];
      delete outHeaders['X-Frame-Options'];
    }
    res.writeHead(up.statusCode || 502, outHeaders);
    up.pipe(res);
  });

  upstream.on('error', (e) => {
    // The backend is not listening, or went away mid-request. Either way the
    // person on the other end needs an instruction, not an error code.
    if (res.headersSent) { res.destroy(); return; }
    const down = e && (e.code === 'ECONNREFUSED' || e.code === 'EHOSTUNREACH' || e.code === 'ENOTFOUND');
    sendPage(res, down ? 503 : 502, pages.backendDownPage(part), down ? { 'Retry-After': '15' } : {});
  });

  // If the browser gives up mid-upload, stop working on its behalf immediately.
  req.on('aborted', () => upstream.destroy());
  res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });

  req.pipe(upstream);
}

function securityHeadersFor(site, req) {
  const h = Object.assign({}, BASE_SECURITY_HEADERS);
  if (hstsHeaderValue && !isIpLiteral(hostOnly(req.headers.host || ''))) {
    h['Strict-Transport-Security'] = hstsHeaderValue;
  }
  return h;
}

function sendPage(res, status, html, extra) {
  try {
    res.writeHead(status, Object.assign({
      'Content-Type': 'text/html; charset=utf-8',
      // An outage page must never be kept. A cached one would go on telling
      // people the system is down after it has come back.
      'Cache-Control': 'no-store',
    }, BASE_SECURITY_HEADERS, extra || {}));
    res.end(html);
  } catch { /* the client has already gone */ }
}

/** `host:port` header -> just the host, lower-cased. */
function hostOnly(hostHeader) {
  const h = String(hostHeader || '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);      // [::1]:443
  const i = h.lastIndexOf(':');
  return i === -1 ? h : h.slice(0, i);
}

/* ---------------------------------------------------------------------------
 * Sites, and the listeners that serve them.
 * ------------------------------------------------------------------------- */
function buildSites() {
  const sites = [{
    name: 'resident',
    label: 'Resident app',
    host: CONFIG.residentHost,
    port: CONFIG.residentPort,
    target: CONFIG.residentTarget,
    part: 'resident',
    metrics: false,
  }];
  if (CONFIG.staffEnabled) {
    sites.push({
      name: 'staff',
      label: 'Staff website',
      host: CONFIG.staffHost,
      port: CONFIG.staffPort,
      target: CONFIG.staffTarget,
      part: 'staff',
      metrics: true,
    });
  }
  return sites;
}

function siteUrl(site) {
  return 'https://' + site.host + (site.port === 443 ? '' : ':' + site.port) + '/';
}

/**
 * Pick the site for a request.
 *
 * Within one listener, the Host header decides. When both sites are on the same
 * hostname (the one-name fallback) they are on DIFFERENT ports, so the listener
 * itself has already made the choice and there is exactly one candidate.
 *
 * A request whose Host matches nothing — almost always somebody typing the
 * machine's IP address — gets the page that lists the right addresses, because
 * that is the actual answer to their problem.
 */
function siteForRequest(sitesOnPort, req) {
  if (sitesOnPort.length === 1) return sitesOnPort[0];
  const host = hostOnly(req.headers.host || '');
  return sitesOnPort.find((s) => s.host === host) || null;
}

function handle(sitesOnPort, allSites, req, res) {
  const site = siteForRequest(sitesOnPort, req);
  if (!site) {
    return sendPage(res, 404, pages.unknownHostPage(hostOnly(req.headers.host || ''),
      allSites.map((s) => ({ label: s.label, url: siteUrl(s) }))));
  }

  let pathname;
  try {
    pathname = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch {
    pathname = (req.url || '/').split('?')[0];   // malformed percent-encoding: route on the raw form
  }

  // The staff-worker interlock, before anything is proxied.
  if (site.name === 'staff' && pathname === '/sw.js' && staffWorkerExcludesApi() === false) {
    res.writeHead(200, Object.assign({
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
      'Service-Worker-Allowed': '/',
    }, securityHeadersFor(site, req)));
    return res.end(TOMBSTONE_SW);
  }

  const route = routeFor(site, pathname);
  if (route === 'blocked') {
    // Not an error page: a resident-facing 404 for an operational endpoint
    // should look like any other missing page, and say nothing about what does
    // exist elsewhere.
    return sendPage(res, 404, pages.shell('Not found', 'Page not found',
      '<p>There is nothing at this address.</p>'));
  }
  proxy(req, res, route === 'api' ? CONFIG.apiTarget : site.target,
    route === 'api' ? 'api' : site.part, site);
}

/**
 * Nothing in LGERP uses WebSockets or server-sent events.
 *
 * Checked rather than assumed: there is no `@WebSocketGateway`, no `socket.io`,
 * no `EventSource` and no `text/event-stream` anywhere in the API, the staff app
 * or the resident app. So upgrade support would be untested code guarding
 * against a case that cannot arise. What IS worth having is a clear refusal, so
 * that if a future feature adds a socket the failure names itself here instead
 * of appearing as a mysterious hang.
 */
function refuseUpgrade(req, socket) {
  try {
    socket.end('HTTP/1.1 501 Not Implemented\r\nConnection: close\r\n\r\n');
  } catch { /* already gone */ }
}

/* ---------------------------------------------------------------------------
 * Start-up.
 * ------------------------------------------------------------------------- */
function say(...args) { console.log(...args); }

/**
 * One HTTPS listener, serving the sites that share its port.
 *
 * Kept as its own function because building it is the moment OpenSSL first has
 * an opinion about the certificate files, and that opinion has to be caught and
 * translated rather than printed.
 */
function makeHttpsServer(material, sitesOnPort, allSites) {
  const server = https.createServer({
    ...material.options,
    // TLS 1.2 is the floor. 1.0 and 1.1 are withdrawn and would be flagged by
    // any scan a council's auditor runs; 1.2 rather than 1.3 because Windows
    // 10 machines and older Android handsets in the field do not all speak 1.3,
    // and locking those residents out of reporting a problem would be a worse
    // outcome than the marginal gain of a 1.3 floor.
    minVersion: 'TLSv1.2',
    honorCipherOrder: true,
  }, (req, res) => handle(sitesOnPort, allSites, req, res));

  // Slowloris hygiene: a client may not hold a connection open indefinitely
  // sending its headers one byte at a time.
  server.headersTimeout = 30000;
  // Long enough for a 30 MB resident submission over a poor mobile connection,
  // which is the largest legitimate request this system accepts.
  server.requestTimeout = 300000;
  server.keepAliveTimeout = 30000;
  server.on('upgrade', refuseUpgrade);
  server.on('clientError', (err, socket) => {
    // A malformed request must never take the process down, and the parser's
    // opinion of it must never be echoed back to whoever sent it.
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  return server;
}

async function main() {
  const sites = buildSites();

  // A hostname collision on the same port is a configuration that cannot work,
  // and it is far better to say so here than to serve one site's app under the
  // other's name and let a council discover it in production.
  const seen = new Map();
  for (const s of sites) {
    const key = s.host + ':' + s.port;
    if (seen.has(key)) {
      say('\n  LGERP secure front door could not start.\n');
      say('  The staff site and the resident app are both set to ' + key + '.');
      say('  They cannot share one address: each is a separate app that needs the whole site to itself.\n');
      say('  Run Configure-Network.bat again and either:');
      say('    * give staff their own name (ask IT for a DNS alias — it costs nothing), or');
      say('    * accept the offer to put staff on port 8443 on the same name.\n');
      process.exit(1);
    }
    seen.set(key, s);
  }

  const material = loadTlsMaterial(env);
  if (!material.ok) {
    say('\n  LGERP secure front door could not start.\n');
    say('  ' + material.problem.split('\n').join('\n  '));
    say('\n  ' + material.remedy + '\n');
    process.exit(1);
  }

  const byPort = new Map();
  for (const s of sites) {
    if (!byPort.has(s.port)) byPort.set(s.port, []);
    byPort.get(s.port).push(s);
  }

  const listeners = [];
  for (const [port, sitesOnPort] of byPort) {
    let server;
    try {
      server = makeHttpsServer(material, sitesOnPort, sites);
    } catch (e) {
      // Certificate problems surface HERE, when OpenSSL is first asked to make
      // sense of the files — not when they were read. The raw messages
      // ("mac verify failure", "bad decrypt") mean nothing to a council IT
      // person, so each of the three that actually happen is translated.
      say('\n  LGERP secure front door could not start.\n');
      const msg = String((e && e.message) || '');
      if (/mac verify failure|bad decrypt|wrong.*password/i.test(msg)) {
        say('  The certificate password is not correct for this certificate file.\n');
        say('  Run Configure-Network.bat again and re-enter the password that came with the');
        say('  certificate. If nobody has it, ask IT to export the certificate again.');
      } else if (/no start line|PEM|asn1|DECODER/i.test(msg)) {
        say('  That file is not a certificate this system can read, or the certificate');
        say('  and the private key are not a matching pair.\n');
        say('  Run Configure-Network.bat again. It accepts a .pfx from your own certificate');
        say('  authority, or a matching .pem certificate and key.');
      } else if (/key values mismatch|KEY_VALUES_MISMATCH/i.test(msg)) {
        say('  The certificate and the private key do not belong together.\n');
        say('  Run Configure-Network.bat again and supply the key that was created with');
        say('  this certificate request.');
      } else {
        say('  The certificate could not be loaded (' + msg + ').\n');
        say('  Run Configure-Network.bat again and supply the certificate.');
      }
      say('');
      process.exit(1);
    }

    // The listen error is handled separately from later runtime errors: a port
    // that cannot be opened is a setup problem with a specific instruction,
    // whereas an error after we are serving must never take the site down.
    await new Promise((resolve) => {
      const onListenError = (e) => failToListen(e, port);
      server.once('error', onListenError);
      server.listen(port, CONFIG.bind, () => {
        server.removeListener('error', onListenError);
        server.on('error', (e) => say('  Front door warning on port ' + port + ': ' + (e && e.message)));
        resolve();
      });
    });
    listeners.push({ port, server, sites: sitesOnPort });
  }

  /* The plain-HTTP bouncer. It never proxies anything — it only ever answers a
   * redirect, so there is no path by which a request reaches the council's data
   * unencrypted. It also does not care about the Host: whichever name was typed
   * is the name we send them back to, which keeps working when a council adds a
   * third name later. */
  let redirectServer = null;
  if (CONFIG.redirectPort) {
    redirectServer = http.createServer((req, res) => {
      const host = hostOnly(req.headers.host || '') || CONFIG.residentHost;
      // The port to send them to is the port that host is actually served on.
      const site = sites.find((s) => s.host === host);
      const port = site ? site.port : CONFIG.residentPort;
      const target = 'https://' + host + (port === 443 ? '' : ':' + port) + (req.url || '/');
      res.writeHead(301, {
        Location: target,
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        ...BASE_SECURITY_HEADERS,
      });
      res.end(pages.redirectPage(target));
    });
    redirectServer.headersTimeout = 15000;
    redirectServer.on('upgrade', refuseUpgrade);
    redirectServer.on('error', (e) => {
      // A council gateway or IIS already owning port 80 is common and is NOT a
      // reason to refuse to serve HTTPS. Say it and carry on.
      say('\n  Note: port ' + CONFIG.redirectPort + ' is not available (' + e.code + '),');
      say('  so typing the address without "https://" will not redirect automatically.');
      say('  Everything else works. Give people the full https:// address.\n');
    });
    redirectServer.listen(CONFIG.redirectPort, CONFIG.bind);
  }

  banner(sites, material);
  await selfCheck(listeners, sites);

  const shutdown = () => {
    for (const l of listeners) { try { l.server.close(); } catch {} }
    if (redirectServer) { try { redirectServer.close(); } catch {} }
    process.exit(0);
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    try { process.on(sig, shutdown); } catch { /* not every signal exists everywhere */ }
  }
}

function failToListen(e, port) {
  say('\n  LGERP secure front door could not start.\n');
  if (e.code === 'EACCES') {
    say('  Windows would not let this program use port ' + port + '.');
    say('  Ports below 1024 need administrator rights.\n');
    say('  Right-click Start-Secure.bat and choose "Run as administrator".');
  } else if (e.code === 'EADDRINUSE') {
    say('  Another program is already using port ' + port + ' on this computer.');
    say('  On a Windows Server this is usually IIS.\n');
    say('  Either stop that program, or run Configure-Network.bat and choose a different port.');
  } else {
    say('  Port ' + port + ' could not be opened (' + e.code + ').');
  }
  say('');
  process.exit(1);
}

function banner(sites, material) {
  say('');
  say('  ================================================================');
  say('   LGERP secure front door');
  say('  ================================================================');
  say('');
  for (const s of sites) say('   ' + s.label.padEnd(16) + siteUrl(s));
  say('');
  say('   Certificate:     ' + material.source + '  (' + material.kind.toUpperCase() + ')');
  say('   Sending traffic to:');
  say('     API            http://' + CONFIG.apiTarget.host + ':' + CONFIG.apiTarget.port);
  for (const s of sites) say('     ' + s.label.padEnd(14) + ' http://' + s.target.host + ':' + s.target.port);
  if (CONFIG.redirectPort) say('   Port ' + CONFIG.redirectPort + ' redirects to the secure address.');
  say('');
  say('   Keep this window open. Closing it stops the secure address.');
  say('');

  const swSafe = staffWorkerExcludesApi();
  if (sites.some((s) => s.name === 'staff') && swSafe === false) {
    say('  ----------------------------------------------------------------');
    say('   Note: the staff app\'s offline shell has been switched off.');
    say('   Behind a secure front door the staff app would otherwise keep a');
    say('   permanent copy of council data in the browser. Everything works');
    say('   normally; only working-while-disconnected is unavailable.');
    say('  ----------------------------------------------------------------');
    say('');
  }
}

/**
 * Say what a browser is going to make of this certificate.
 *
 * This runs after the listeners are up and reads the certificate back over a
 * real TLS handshake — see tls-material.cjs for why that beats parsing the file.
 * Everything it prints is phrased as what to do, because every one of these
 * findings has a specific, small fix.
 */
async function selfCheck(listeners, sites) {
  const first = listeners[0];
  const info = await inspectServedCertificate(first.port, first.sites.map((s) => s.host));
  if (!info.ok) {
    say('   Could not check the certificate (' + info.reason + '). The system is still running.');
    say('');
    return;
  }

  const allHosts = [...new Set(sites.map((s) => s.host))];
  const uncovered = allHosts.filter((h) => !info.names.some((n) => nameMatches(n, h)));

  say('   Certificate check');
  say('     Issued to        ' + (info.subject || '(no common name)'));
  say('     Issued by        ' + (info.issuer || '(unknown)'));
  say('     Valid until      ' + (info.validTo || 'unknown') +
      (info.daysLeft === null ? '' : '   (' + info.daysLeft + ' days)'));
  say('     Covers           ' + (info.names.length ? info.names.join(', ') : '(no names — browsers will reject it)'));
  say('');

  const notes = [];
  if (info.expired) {
    notes.push('This certificate has EXPIRED. Every browser will refuse it. Run Configure-Network.bat and\n' +
               '     supply a current certificate.');
  } else if (info.daysLeft !== null && info.daysLeft <= 30) {
    notes.push('This certificate expires in ' + info.daysLeft + ' days. Get the replacement now and run\n' +
               '     Configure-Network.bat again — renewing does not need any other change.');
  }
  if (uncovered.length) {
    notes.push('The certificate does not cover: ' + uncovered.join(', ') + '.\n' +
               '     Browsers will warn even though the certificate itself is fine. Ask for a certificate\n' +
               '     whose Subject Alternative Names include every address above.');
  }
  if (info.selfSigned) {
    notes.push('This certificate signed itself, so it encrypts the traffic but does not prove to anyone\n' +
               '     that this really is the council\'s server. Every browser will show a warning until IT\n' +
               '     deploys this certificate to staff and resident machines (Group Policy does this).\n' +
               '     RUNBOOK.md, "Certificate not trusted", has the steps.');
  }

  // HSTS is decided here, not from configuration alone. See the long note above.
  if (info.selfSigned) {
    hstsHeaderValue = null;
    notes.push('HTTPS-only enforcement (HSTS) is switched OFF while a self-signed certificate is in use.\n' +
               '     With it on, browsers would not offer the "continue anyway" link and nobody could get in.');
  } else if (!CONFIG.hstsRequested) {
    hstsHeaderValue = null;
  } else {
    hstsHeaderValue = 'max-age=' + CONFIG.hstsMaxAge;
  }

  if (notes.length) {
    say('   What to do');
    // Continuation lines are indented to line up under the bullet, so a note
    // that runs to three lines still reads as one instruction.
    for (const n of notes) say('     * ' + n.split('\n').map((l) => l.trim()).join('\n       '));
    say('');
  } else {
    say('   This certificate looks correct for every address above.');
    say('');
  }
}

main().catch((e) => {
  say('\n  LGERP secure front door stopped unexpectedly: ' + (e && e.message) + '\n');
  process.exit(1);
});
