/* =============================================================================
 * WHERE THE BRAND COMES FROM — the precedence, written down once.
 *
 * ---- THE PROBLEM THIS FILE EXISTS TO CLOSE ----------------------------------
 * There were two independent sources of truth for one council's brand.
 *
 *   The two static servers read `brand.json` from the folder beside them.
 *   The API read `platform.council.settings->'brand'` from the database.
 *
 * Nothing joined them, and nothing in the product could write either one. So a
 * council who edited brand.json got a branded staff app and a branded resident
 * app — and rate notices, s10.7 certificates, receipts and every automated email
 * still in the supplier's teal. Silently. They would not have found out until
 * something came off a printer, and by then it would have been posted.
 *
 * The fix is not to make the API read the file (it is on the wrong machine in
 * any real deployment, and there is no file to read behind a reverse proxy). It
 * is to give the brand ONE home that a screen can write — the database — and to
 * have the static servers ask for it.
 *
 * ---- THE PRECEDENCE, IN ORDER ------------------------------------------------
 *   1. The API's answer to GET /api/brand — that is, what the Brand tab of
 *      Administration → Council Identity has stored. This wins because it is the
 *      only one of the three that a council officer can change from inside the
 *      product, and the only one all three trees read.
 *   2. brand.json beside this server, then the LGERP_BRAND_* / LGERP_COUNCIL_*
 *      environment variables. Unchanged, and deliberately still here: it is what
 *      brands the apps when the API has not started yet, when it is down, when a
 *      council is running the front ends against a server on another machine
 *      that is unreachable this morning, and during the install before there is
 *      a council row at all.
 *   3. The product's own teal and the product's own name.
 *
 * Applied KEY BY KEY, not as a whole object. The API knows a colour, a name, a
 * short name and an uploaded logo; brand.json also knows a logo FILE sitting in
 * this install's own folder. A council that has uploaded no logo but dropped
 * logo.png beside the server must keep the logo — so an unset key on the winner
 * falls through to the next source rather than blanking what a lower one said.
 *
 * ---- WHY AN UNSET COLOUR IS NOT A COLOUR -------------------------------------
 * `GET /api/brand` always answers with a colour, because a council with no brand
 * is served the shipped teal — that is right for a rate notice, which must print
 * in something. It is wrong as an override. If "the API answered #0b5e56" beat
 * brand.json, then turning the database into the source of truth would have
 * silently UN-BRANDED every council that had been using the file. So the
 * endpoint also returns `set`, which is true only when a colour has actually
 * been chosen, and only a set colour outranks the file.
 *
 * The same trap in the other key: the endpoint answers `councilName: "Council"`
 * for a council that has not named itself. That is a placeholder, not a name,
 * and it does not outrank anything either.
 *
 * ---- WHY THE FETCH DOES NOT BLOCK LISTENING ---------------------------------
 * It would be simpler to await the API before `server.listen()`, and it would be
 * wrong. The API is the slowest thing in this product to start: it boots Nest,
 * connects to Postgres and runs its readiness checks, and `start-windows.ps1`
 * polls `/health` for up to SIXTY SECONDS before it will open a browser,
 * precisely because the static servers are up long before it is. Blocking here
 * would mean the resident app's port is not even open during that window — a
 * council double-clicks Start-Resident-App.bat and gets "connection refused",
 * which reads as a broken product. Serving the previous colour for a few seconds
 * does not.
 *
 * So: listen immediately, serve from brand.json (or the default), and let the
 * first successful API answer replace it. A brand can safely be wrong for ten
 * seconds; a server that is not listening cannot be anything.
 *
 * ---- HOW A BRAND CHANGE REACHES A RUNNING APP -------------------------------
 * Three things, none of which is an API call on the page's critical path:
 *
 *   • A boot ladder. Every 2 seconds until the first success, for 60 seconds —
 *     the same budget start-windows.ps1 gives the API to come up. This is the
 *     one that matters in practice, because the ordinary morning is "both
 *     windows started, the API was 6 seconds behind".
 *   • A background poll every 30 seconds thereafter. One cached read of one row.
 *   • An opportunistic refresh whenever /lgerp-config.js is requested and the
 *     cached answer is more than 10 seconds old. FIRE AND FORGET — the request
 *     is answered from the cache immediately and never waits on the network, so
 *     there is no round trip in front of any page load. What it buys is that a
 *     council officer who saves a new colour and presses Ctrl-R twice sees it,
 *     instead of waiting out the poll.
 *
 * No restart is required for any of it. The startup banner says which source
 * won, and says so again the first time the API answer changes the brand, so a
 * council who edits brand.json and sees no change can find out why in the server
 * window rather than by guessing.
 *
 * ---- THIS FILE IS COPIED, DELIBERATELY --------------------------------------
 * Same reasoning as brand.ts, one directory over: the staff site and the
 * resident app are separate trees, built and packaged separately, and each ships
 * with a serve.cjs that must run under a bare `node` with no npm install. The
 * copy at apps/mobile/brand-source.cjs is BYTE-IDENTICAL to this one, and
 * db/residentmoduletest.js fails the build if they ever stop being. Copying is
 * only dangerous when nothing notices drift.
 *
 * Dependency-free, and http/https rather than global fetch: this has to run on
 * whatever Node a council's IT installed, and a raw request is also the only way
 * to get a hard socket timeout that cannot leave a handle open holding the
 * process alive.
 * ===========================================================================*/
'use strict';
const http = require('http');
const https = require('https');
const { URL } = require('url');

/** One attempt's budget.
 *
 *  start-windows.ps1 polls /health with -TimeoutSec 2 and retries; this is that
 *  number with a little headroom, because /api/brand is a cached read of one row
 *  and a healthy local API answers it in single-digit milliseconds. Long enough
 *  that a busy council PC mid-boot is not cut off, short enough that an attempt
 *  can never overlap the 30-second poll behind it. */
const TIMEOUT_MS = Number(process.env.LGERP_BRAND_TIMEOUT_MS || 2500);
/** While nothing has answered yet. 30 attempts x 2s = the 60 seconds
 *  start-windows.ps1 is willing to wait for the API to finish starting. */
const BOOT_INTERVAL_MS = 2000;
const BOOT_WINDOW_MS = 60000;
/** Once it has answered once. A cached one-row read; this is cheap. */
const POLL_INTERVAL_MS = Number(process.env.LGERP_BRAND_POLL_MS || 30000);
/** How stale the cached answer may be before a /lgerp-config.js request kicks a
 *  background refresh. Never awaited. */
const KICK_AFTER_MS = 10000;

/**
 * Where the API is, from THIS SERVER's point of view.
 *
 * The same two environment variables the browser's rule uses, in the same order
 * — LGERP_API_URL wins outright, LGERP_API_PORT moves the port — so an operator
 * who has configured one has configured both halves and there is no second knob
 * to discover. The third step is where it necessarily differs: the browser
 * borrows the host the PAGE was opened at, and a server has no page. What it has
 * instead is the fact that in every shipped shape (Start.bat, Start-Secure.bat,
 * the Windows service) the API is on this same machine, so loopback is the right
 * guess and 3000 is the port the rest of the product names.
 *
 * A council whose API is on another machine sets LGERP_API_URL, which is exactly
 * what they already have to do for the browser to reach it.
 */
function resolveApiBase(env) {
  const trim = (u) => String(u).replace(/\/+$/, '');
  if (env.LGERP_API_URL) return trim(env.LGERP_API_URL);
  const port = String(env.LGERP_API_PORT || 3000).replace(/\D/g, '') || '3000';
  return 'http://127.0.0.1:' + port;
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * One GET, with a hard timeout, returning parsed JSON or null.
 *
 * Every failure is null and nothing throws: an unreachable API, a refused
 * connection, a proxy returning HTML, a truncated body, a 500 from a server
 * mid-migration and a body that is not JSON at all are all the same event here —
 * "no answer this time" — and the answer to all of them is to keep serving what
 * we already have.
 */
function getJson(url, headers, cb) {
  let done = false;
  const finish = (v) => { if (!done) { done = true; cb(v); } };
  let req;
  try {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    req = mod.request(u, { method: 'GET', headers, timeout: TIMEOUT_MS }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return finish(null); }
      let body = '';
      let over = false;
      res.setEncoding('utf8');
      res.on('data', (d) => {
        body += d;
        // A branding document is a few hundred bytes. Anything approaching this
        // is not one, and reading it into memory is not something an unattended
        // server should do on our say-so.
        if (body.length > 65536 && !over) { over = true; res.destroy(); finish(null); }
      });
      res.on('end', () => {
        if (over) return;
        try { finish(JSON.parse(body)); } catch { finish(null); }
      });
      res.on('error', () => finish(null));
    });
    req.on('timeout', () => { try { req.destroy(); } catch { /* already gone */ } finish(null); });
    req.on('error', () => finish(null));
    req.end();
  } catch {
    finish(null);
  }
}

/**
 * THE PRECEDENCE, as one pure function.
 *
 * Separated out and exported so it can be ASSERTED rather than only described:
 * db/residentmoduletest.js drives it directly, with no network and no timing, on
 * the four cases that actually decide whether a council ends up with two brands.
 * Everything above and below this function is plumbing; this is the rule.
 *
 * `apiDoc` is the body of GET /api/brand, or null while the API has never
 * answered. `fallback` is what the calling server resolved for itself from
 * brand.json and the environment. `apiBase` is where the API is, needed only to
 * make an uploaded logo's URL absolute.
 *
 * Ranked KEY BY KEY. An unset key on the winner falls through rather than
 * blanking what a lower source said, because the two sources genuinely know
 * different things: the API knows an uploaded logo, brand.json knows a logo FILE
 * sitting in this install's own folder.
 *
 * `from` records which source won each key. It is not decoration — "I edited
 * brand.json and nothing changed" is the single most likely support call this
 * feature can generate, and the banner answers it from this.
 */
function rankBrand(apiDoc, fallback, apiBase) {
  const from = {};
  const file = fallback || {};
  const pick = (key, apiValue) => {
    if (apiValue) { from[key] = 'api'; return apiValue; }
    const f = str(file[key]);
    if (f) { from[key] = 'file'; return f; }
    from[key] = 'default';
    return null;
  };
  const a = apiDoc || null;
  // `set` is what separates "this council chose the teal" from "this council has
  // chosen nothing". GET /api/brand always answers with a colour, because a rate
  // notice has to print in something — so without this flag, making the database
  // the source of truth would have silently UN-BRANDED every council that had
  // been using brand.json. Only a colour somebody actually chose outranks a file.
  const apiColour = a && a.set === true ? str(a.colour) : '';
  // "Council" is what the endpoint answers for a council that has not named
  // itself. A placeholder is not a name and does not outrank one somebody typed.
  const apiName = a && str(a.councilName) && str(a.councilName) !== 'Council' ? str(a.councilName) : '';
  const apiShort = a ? str(a.shortName) : '';
  // An uploaded logo is served BY THE API, which is a different origin from this
  // server in the shipped shape, so the reference has to be absolute. `logoUrl`
  // already carries the ?v= that makes a replacement a new URL.
  const apiLogo = a && str(a.logoUrl) ? String(apiBase || '') + str(a.logoUrl) : '';
  return {
    colour: pick('colour', apiColour),
    councilName: pick('councilName', apiName),
    shortName: pick('shortName', apiShort),
    logo: pick('logo', apiLogo),
    from,
    apiBase,
  };
}

/**
 * Create the brand source for one static server.
 *
 * `fallback` is what this server resolved for itself from brand.json and the
 * environment — already validated in the tree's own terms (the web server checks
 * its logo exists in dist/, the resident server checks pwa/ and the extension),
 * because only that tree knows where its own files live. This module never reads
 * brand.json; it only ranks the answers.
 *
 * `onChange(brand, reason)` is called whenever the effective brand actually
 * changes, so the caller can rebuild whatever it had precomputed — the config
 * script and the web app manifest, both of which are already `no-store`.
 */
function createBrandSource(opts) {
  const env = opts.env || process.env;
  const apiBase = resolveApiBase(env);
  const council = str(opts.council) || 'DEMO';
  const fallback = opts.fallback || {};
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : function () {};
  const log = typeof opts.log === 'function' ? opts.log : console.log.bind(console);

  /** The API's last good answer, or null while it has never answered. */
  let api = null;
  let apiEverAnswered = false;
  let lastAttemptAt = 0;
  let inFlight = false;
  let started = 0;
  let bootTimer = null;
  let pollTimer = null;
  let current = null;

  const resolve = () => Object.assign(rankBrand(api, fallback, apiBase), { apiEverAnswered });

  function same(a, b) {
    return a && b && a.colour === b.colour && a.councilName === b.councilName
      && a.shortName === b.shortName && a.logo === b.logo;
  }

  function apply(reason) {
    const next = resolve();
    if (same(current, next)) { current = next; return false; }
    const first = current === null;
    current = next;
    if (!first) onChange(current, reason);
    return !first;
  }

  function refresh() {
    if (inFlight) return;
    inFlight = true;
    lastAttemptAt = Date.now();
    getJson(apiBase + '/api/brand', { 'X-Council-Code': council, Accept: 'application/json' }, (json) => {
      inFlight = false;
      // A body that is not the shape we asked for is treated exactly like no
      // answer. A proxy's error page parses as JSON often enough to matter.
      if (!json || typeof json !== 'object' || typeof json.colour !== 'string') return;
      api = json;
      const wasFirst = !apiEverAnswered;
      apiEverAnswered = true;
      const changed = apply('the server');
      if (wasFirst) {
        stopBoot();
        if (changed) {
          log('  Brand: the server answered — now ' + describeLine(current) + '.');
        }
      } else if (changed) {
        log('  Brand: changed on the server — now ' + describeLine(current) + '.');
      }
    });
  }

  function stopBoot() {
    if (bootTimer) { clearInterval(bootTimer); bootTimer = null; }
  }

  /** Begin asking. Called AFTER server.listen(); nothing here blocks it. */
  function start() {
    started = Date.now();
    apply('start');
    refresh();
    bootTimer = setInterval(() => {
      if (apiEverAnswered || Date.now() - started > BOOT_WINDOW_MS) {
        stopBoot();
        if (!apiEverAnswered) {
          log('  Brand: the server has not answered in ' + Math.round(BOOT_WINDOW_MS / 1000)
            + 's, so the brand is coming from ' + (fallbackName()) + '. It will be picked up when the server starts.');
        }
        return;
      }
      refresh();
    }, BOOT_INTERVAL_MS);
    pollTimer = setInterval(refresh, POLL_INTERVAL_MS);
    // Neither timer is a reason to keep the process alive; the HTTP server is.
    if (bootTimer.unref) bootTimer.unref();
    if (pollTimer.unref) pollTimer.unref();
  }

  /** Called from the /lgerp-config.js handler. Never awaited, never blocking. */
  function kick() {
    if (Date.now() - lastAttemptAt > KICK_AFTER_MS) refresh();
  }

  function fallbackName() {
    return opts.brandFileExists ? 'brand.json' : 'the built-in default';
  }

  function describeLine(b) {
    const bits = [b.colour || 'the default colour (#0b5e56)'];
    if (b.councilName) bits.push(b.councilName);
    if (b.logo) bits.push('logo ' + b.logo);
    return bits.join(', ');
  }

  /**
   * The lines the startup banner prints.
   *
   * Says the brand AND says where each part of it came from, because those are
   * two different questions and only the second one explains a surprise.
   */
  function banner() {
    const b = current || resolve();
    const lines = ['  Brand: ' + describeLine(b)];
    const label = { api: 'the server', file: 'brand.json', default: 'the built-in default' };
    const parts = [];
    for (const k of ['colour', 'councilName', 'shortName', 'logo']) {
      if (b.from[k] !== 'default') parts.push(k + ' from ' + label[b.from[k]]);
    }
    lines.push('         ' + (parts.length ? parts.join(', ') : 'nothing configured — the product default')
      + '.  Order: the server first, then brand.json, then the default.');
    if (!b.apiEverAnswered) {
      lines.push('         The server at ' + apiBase + ' has not answered yet. If it is starting, its brand'
        + ' will replace this within a minute — no restart needed.');
    }
    return lines;
  }

  apply('start');
  return {
    start,
    kick,
    banner,
    /** The effective brand right now. Cheap, synchronous, never touches the
     *  network — this is what /lgerp-config.js is answered from. */
    get: () => current || resolve(),
    apiBase,
  };
}

module.exports = { createBrandSource, resolveApiBase, rankBrand };
