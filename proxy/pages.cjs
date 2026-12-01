/* =============================================================================
 * LGERP TLS front door — the pages a person sees when something is not running.
 *
 * These exist because the alternative is what a bare Node proxy does by default:
 * an aborted connection, or a stack trace. Neither tells a resident anything,
 * and neither tells the council's IT person which of the four processes is the
 * one that stopped.
 *
 * House rule, applied literally: say WHAT TO DO, not what went wrong. "The
 * council's system is not running — on the server computer, double-click
 * Start-Secure.bat" is actionable by the person most likely to be reading it.
 * "ECONNREFUSED 127.0.0.1:3000" is not.
 *
 * The pages are self-contained: no fonts, no images, no scripts, no links out.
 * They are shown precisely when the network is unhappy, so anything that needed
 * to be fetched would be a blank rectangle at best. They also carry
 * `Cache-Control: no-store` (set by the caller) so a browser never keeps an
 * outage page and shows it after the system is back.
 * ===========================================================================*/
'use strict';

/** Minimal HTML escaping — these strings are ours, but they name file paths. */
function esc(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The shared shell.
 *
 * Brand teal (#0b5e56 — colors.brand in apps/mobile/src/theme.ts) so the page
 * reads as part of the council system rather than as a browser error, but with
 * no dependency on the apps themselves, which are by definition unreachable at
 * this moment.
 */
function shell(title, heading, bodyHtml) {
  return `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         background: #f4f6f6; color: #16211f;
         font-family: "Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif; }
  main { max-width: 34rem; margin: 2rem; background: #fff; border-radius: 12px;
         box-shadow: 0 1px 3px rgba(0,0,0,.10), 0 8px 24px rgba(0,0,0,.06); overflow: hidden; }
  header { background: #0b5e56; color: #fff; padding: 1.1rem 1.6rem; font-weight: 600; font-size: 1.05rem; }
  .body { padding: 1.4rem 1.6rem 1.7rem; line-height: 1.55; }
  h1 { font-size: 1.25rem; margin: 0 0 .8rem; }
  ol, ul { padding-left: 1.25rem; }
  li { margin: .35rem 0; }
  code { font-family: Consolas, "SF Mono", Menlo, monospace; background: #eef1f1;
         padding: .1rem .35rem; border-radius: 4px; font-size: .92em; word-break: break-all; }
  .muted { color: #5b6a67; font-size: .88rem; margin-top: 1.2rem; }
  @media (prefers-color-scheme: dark) {
    body { background: #101615; color: #e6ecea; }
    main { background: #18211f; box-shadow: none; border: 1px solid #26332f; }
    code { background: #23302d; }
    .muted { color: #93a6a2; }
  }
</style>
</head>
<body>
  <main>
    <header>Council services</header>
    <div class="body">
      <h1>${esc(heading)}</h1>
      ${bodyHtml}
    </div>
  </main>
</body>
</html>
`;
}

/**
 * A part of the system is not answering.
 *
 * Deliberately names WHICH part, because the recovery differs: the API not
 * running is nearly always a database problem worth reading the server window
 * for, while a static app not running is nearly always a window somebody
 * closed. Both instructions are safe for a non-developer to follow.
 */
function backendDownPage(part) {
  const what = {
    api: {
      heading: 'The council system is starting up, or is not running',
      lead: 'The part of the system that holds the council’s information is not answering yet.',
      steps: [
        'If the system has just been started, wait about thirty seconds and refresh this page — it takes a moment to connect to the database.',
        'Otherwise, on the server computer, close every LGERP window, then double-click <code>Start-Secure.bat</code>.',
        'If it still does not come back, read the messages in the window titled <strong>LGERP — SERVER</strong>. It says which database it could not reach.',
      ],
    },
    staff: {
      heading: 'The staff site is not running',
      lead: 'The staff website is not being served at the moment.',
      steps: [
        'On the server computer, close every LGERP window, then double-click <code>Start-Secure.bat</code>.',
        'Wait until all four windows say they are running, then refresh this page.',
      ],
    },
    resident: {
      heading: 'The council app is not available right now',
      lead: 'We could not load the app. This is a problem at the council’s end, not with your phone or your connection.',
      steps: [
        'Please try again in a few minutes.',
        'If you need to report something urgent, phone the council directly.',
      ],
    },
  }[part] || {
    heading: 'That part of the system is not running',
    lead: 'The system could not be reached.',
    steps: ['On the server computer, close every LGERP window, then double-click <code>Start-Secure.bat</code>.'],
  };

  return shell('Council services — unavailable', what.heading,
    `<p>${what.lead}</p><ol>${what.steps.map((s) => '<li>' + s + '</li>').join('')}</ol>` +
    '<p class="muted">Nothing has been lost. Anything already saved is safe in the database.</p>');
}

/** A backend accepted the connection but then stopped answering. */
function timeoutPage(part) {
  return shell('Council services — taking too long', 'That took longer than expected',
    '<p>The council system started answering and then stopped part-way through.</p>' +
    '<ol>' +
    '<li>Please try again — a single slow request is usually a one-off.</li>' +
    '<li>If it keeps happening, on the server computer close every LGERP window and double-click <code>Start-Secure.bat</code>.</li>' +
    '</ol>' +
    `<p class="muted">Part: ${esc(part)}.</p>`);
}

/**
 * Somebody arrived on a name this front door does not serve — nearly always the
 * machine's IP address rather than the hostname on the certificate.
 *
 * The addresses are listed because that is the whole answer: an IT person
 * testing from a desk types the IP out of habit, gets a certificate warning and
 * concludes TLS is broken, when in fact everything is correct and they simply
 * used the wrong name.
 */
function unknownHostPage(requested, sites) {
  const list = sites.map((s) => `<li><strong>${esc(s.label)}</strong> — <code>${esc(s.url)}</code></li>`).join('');
  return shell('Council services', 'Use the council’s address for this system',
    `<p>This server does not publish anything at <code>${esc(requested || 'that address')}</code>.</p>` +
    '<p>The addresses it does serve are:</p>' +
    `<ul>${list}</ul>` +
    '<p class="muted">Typing the server’s IP address instead of one of these names will also make the browser ' +
    'warn about the certificate, because a certificate is issued for a name, not for an address.</p>');
}

/** The redirect page is never seen (a 301 has no body) but some clients show one. */
function redirectPage(target) {
  return shell('Council services', 'Taking you to the secure address',
    `<p>This system is only available over a secure (https) connection.</p><p><code>${esc(target)}</code></p>`);
}

module.exports = { backendDownPage, timeoutPage, unknownHostPage, redirectPage, shell, esc };
