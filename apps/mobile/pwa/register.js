/* =============================================================================
 * LGERP Resident — service worker registration.
 *
 * Served by serve.cjs at /lgerp-pwa.js and injected into <head> at serve time.
 * It is a separate file rather than an inline <script> so that it can be read,
 * reviewed and asserted on by db/residentmoduletest.js — and so that a council
 * or an auditor can fetch it and see exactly what the app registers.
 *
 * -----------------------------------------------------------------------------
 * THE WHOLE FILE IS DEFENSIVE, ON PURPOSE.
 * -----------------------------------------------------------------------------
 * A service worker requires a SECURE CONTEXT: https://, or a host that is
 * literally `localhost`. It is not available on http://192.168.1.5:8081 — and
 * that is precisely the address the resident app resolves to by default on a
 * council LAN. So the common case for a council today is: NO service worker.
 *
 * That has to be a non-event. The app is fully functional without one; the
 * worker only adds offline start-up. So every step here is wrapped, every
 * failure is swallowed, and nothing in the app's start-up path depends on any
 * of it having worked. A registration error must never be the reason a resident
 * cannot report a pothole.
 *
 * What we do NOT do is pretend. There is no fallback that "sort of" caches
 * things, and the console message says plainly which of the two situations the
 * page is in. A council that believes it has offline support when it does not
 * will find out at the worst possible moment; one that knows it does not can
 * ask their IT for the HTTPS front end that fixes it.
 * ========================================================================== */
(function () {
  'use strict';

  var TAG = '[LGERP]';

  // `isSecureContext` is the browser's own answer to the question the service
  // worker API will ask, and it already knows about the localhost exemption —
  // which is why we check it rather than sniffing location.protocol ourselves
  // and getting the http://localhost case wrong.
  var secure = typeof window !== 'undefined' && window.isSecureContext === true;
  var supported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;

  if (!secure || !supported) {
    // One quiet line. Not an error — this is an expected configuration, not a
    // fault, and an error in the console is how a working install gets reported
    // as broken.
    //
    // The INSECURE case is checked first, and that order is load-bearing. On an
    // insecure origin a browser does not merely refuse to register: it removes
    // `navigator.serviceWorker` altogether, so the support test comes back false
    // as well. Reporting that first would tell a council their browser is too
    // old, send them to update Chrome, and leave them no closer to the actual
    // answer — which is that the page needs to be served over https.
    try {
      console.info(
        TAG + ' Offline support is OFF. ' +
        (!secure
          ? 'A service worker needs https:// or http://localhost — this page was opened at ' +
            window.location.protocol + '//' + window.location.host + '. ' +
            'The app works normally; it just needs a connection to start, and ' +
            'Android will not offer to install it until the address is https.'
          : 'This browser does not support service workers.')
      );
    } catch (e) { /* a console that throws is not worth a crash */ }
    return;
  }

  // Register after load rather than during parse. The worker's install step
  // fetches and caches the whole app shell, and doing that while the page is
  // still fetching the bundle makes both slower on the connection that can
  // least afford it — a first visit on mobile data.
  var start = function () {
    try {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(
        function (reg) {
          try { console.info(TAG + ' Offline support is ON (service worker registered).'); } catch (e) {}
          // Ask the browser to re-check /sw.js now. Browsers check on their own
          // schedule (at most daily), and serve.cjs sends the worker `no-store`
          // so this check is real rather than answered from the HTTP cache.
          // Without it, a council that updates LGERP could wait a day before
          // any installed app noticed the worker had changed.
          try { reg.update(); } catch (e) {}
        },
        function (err) {
          try { console.info(TAG + ' Offline support is OFF (registration failed: ' + (err && err.message) + ').'); } catch (e) {}
        }
      );
    } catch (e) {
      // Some privacy modes throw synchronously rather than rejecting.
      try { console.info(TAG + ' Offline support is OFF (service workers are blocked here).'); } catch (e2) {}
    }
  };

  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start);
})();
