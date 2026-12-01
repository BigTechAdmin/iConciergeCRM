/* =============================================================================
 * LGERP TLS front door — loading and CHECKING the certificate.
 *
 * Node standard library only (node:fs, node:tls, node:crypto). Nothing here is
 * installed; this file runs straight out of the delivered zip.
 *
 * Two jobs:
 *
 *   1. Turn whatever the council actually has — a PEM pair from a public CA, or
 *      a .pfx exported from their own Windows CA — into the options object
 *      `https.createServer` wants.
 *
 *   2. Afterwards, TELL THE OPERATOR THE TRUTH ABOUT IT. This is the part that
 *      earns its keep. A reverse proxy that starts successfully with a
 *      certificate for the wrong hostname, or one that expired last week, looks
 *      exactly like a working install right up until the first person opens a
 *      browser — and then it looks like the product is broken. So after the
 *      listener is up we make one TLS connection to ourselves, read back the
 *      certificate the way a browser would, and print what a browser is going
 *      to make of it.
 *
 * WHY A LOOPBACK SELF-CHECK RATHER THAN PARSING THE FILE
 * -----------------------------------------------------
 * A PEM file can be parsed with crypto.X509Certificate. A .pfx cannot — it is an
 * encrypted PKCS#12 bag, and Node gives no supported way to enumerate what is
 * inside one. Since a Windows CA hands out .pfx and that is the MOST likely case
 * for a NSW council, a checker that only understood PEM would be silent in the
 * situation it is most needed.
 *
 * Connecting to ourselves works for both, uses only node:tls, and has the
 * further advantage that it inspects the certificate the SERVER ACTUALLY CHOSE
 * for that hostname — the same selection a browser triggers — rather than a
 * certificate we merely read off disk and hoped was the one in play.
 * ===========================================================================*/
'use strict';

const fs = require('fs');
const tls = require('tls');
const path = require('path');

/**
 * Read the certificate and key from wherever the council put them.
 *
 * PFX wins when both are configured, because a .pfx is what the Windows CA
 * workflow produces and a leftover PEM path in the config is more likely to be
 * a stale line from an earlier attempt than a deliberate override.
 *
 * Failures are returned, not thrown. The caller turns them into a message that
 * says which file it could not read and what to do about it; an exception here
 * would surface as a Node stack trace in a double-clicked window, which tells a
 * council IT person nothing.
 *
 * @returns {{ ok: true, options: object, kind: 'pfx'|'pem', source: string }
 *          | { ok: false, problem: string, remedy: string }}
 */
function loadTlsMaterial(env) {
  const pfxPath = (env.LGERP_TLS_PFX || '').trim();
  const certPath = (env.LGERP_TLS_CERT || '').trim();
  const keyPath = (env.LGERP_TLS_KEY || '').trim();

  if (pfxPath) {
    if (!fs.existsSync(pfxPath)) {
      return {
        ok: false,
        problem: 'The certificate file named in the settings is not there:\n    ' + pfxPath,
        remedy: 'Run Configure-Network.bat again and point it at the certificate, or restore the file to that path.',
      };
    }
    let pfx;
    try {
      pfx = fs.readFileSync(pfxPath);
    } catch (e) {
      return {
        ok: false,
        problem: 'The certificate file could not be read:\n    ' + pfxPath + '\n    (' + e.message + ')',
        remedy: 'Check that the account running LGERP is allowed to read that file, then start again.',
      };
    }
    const options = { pfx };
    // An empty passphrase is legitimate (some CAs export with no password), so
    // the variable being present-but-empty must not be confused with absent.
    if (env.LGERP_TLS_PFX_PASSWORD !== undefined) options.passphrase = env.LGERP_TLS_PFX_PASSWORD;
    return { ok: true, options, kind: 'pfx', source: pfxPath };
  }

  if (certPath && keyPath) {
    for (const [label, p] of [['certificate', certPath], ['private key', keyPath]]) {
      if (!fs.existsSync(p)) {
        return {
          ok: false,
          problem: 'The ' + label + ' file named in the settings is not there:\n    ' + p,
          remedy: 'Run Configure-Network.bat again and point it at the certificate, or restore the file to that path.',
        };
      }
    }
    let cert, key;
    try {
      cert = fs.readFileSync(certPath);
      key = fs.readFileSync(keyPath);
    } catch (e) {
      return {
        ok: false,
        problem: 'The certificate or private key could not be read (' + e.message + ').',
        remedy: 'Check that the account running LGERP is allowed to read those files, then start again.',
      };
    }
    const options = { cert, key };
    if (env.LGERP_TLS_KEY_PASSWORD) options.passphrase = env.LGERP_TLS_KEY_PASSWORD;
    return { ok: true, options, kind: 'pem', source: certPath };
  }

  return {
    ok: false,
    problem: 'No certificate has been configured yet.',
    remedy: 'Double-click Configure-Network.bat. It will find your council certificate, or make one for you.',
  };
}

/** A distinguished name as a comparable string, tolerant of key ordering. */
function dnString(dn) {
  if (!dn) return '';
  if (typeof dn === 'string') return dn.trim();
  return Object.keys(dn)
    .sort()
    .map((k) => k + '=' + dn[k])
    .join(',');
}

/**
 * Every name this certificate is valid for, lower-cased.
 *
 * Modern browsers ignore the Common Name entirely and use only the Subject
 * Alternative Name extension — a certificate whose CN is the hostname but which
 * has no matching SAN is rejected by Chrome, Edge and Safari alike. We read the
 * SAN list, and read the CN only so we can say something useful about the
 * "but the name IS in the certificate" case an operator will otherwise argue.
 */
function namesIn(peer) {
  const names = new Set();
  const san = peer && peer.subjectaltname ? String(peer.subjectaltname) : '';
  for (const part of san.split(',')) {
    const m = part.trim().match(/^(DNS|IP Address):(.+)$/i);
    if (m) names.add(m[2].trim().toLowerCase());
  }
  return { san: names, cn: peer && peer.subject && peer.subject.CN ? String(peer.subject.CN).toLowerCase() : '' };
}

/** Does `name` match `pattern`, honouring a single leading wildcard label? */
function nameMatches(pattern, name) {
  if (pattern === name) return true;
  if (!pattern.startsWith('*.')) return false;
  // A wildcard covers exactly one label: *.council.nsw.gov.au matches
  // staff.council.nsw.gov.au but NOT a.b.council.nsw.gov.au. Getting this wrong
  // in the permissive direction would make us report "covered" for a name the
  // browser is about to reject.
  const suffix = pattern.slice(1);
  if (!name.endsWith(suffix)) return false;
  return name.slice(0, name.length - suffix.length).indexOf('.') === -1;
}

/**
 * Ask our own listener for its certificate and work out what a browser will
 * think of it.
 *
 * `rejectUnauthorized: false` is correct and deliberate here: the whole point is
 * to LOOK at a certificate we may well not trust, so that we can say so. This is
 * a connection to 127.0.0.1, to a socket this same process is listening on;
 * there is nothing to be gained by anyone in the middle of it.
 *
 * @param {number} port      the HTTPS port to interrogate
 * @param {string[]} hostnames  the names people will actually type
 */
function inspectServedCertificate(port, hostnames, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const servername = hostnames[0];
    const done = (result) => { if (!settled) { settled = true; resolve(result); } };
    let settled = false;

    let socket;
    try {
      socket = tls.connect({
        host: '127.0.0.1',
        port,
        // SNI matters: a certificate is chosen per requested name, so asking
        // without one could hand back a different certificate than the browser
        // will be given. An IP literal is not a legal SNI value, so it is
        // omitted rather than sent and silently ignored.
        ...(servername && !/^[\d.]+$/.test(servername) && servername !== 'localhost' ? { servername } : {}),
        rejectUnauthorized: false,
        timeout: timeoutMs,
      });
    } catch (e) {
      return done({ ok: false, reason: e.message });
    }

    socket.once('secureConnect', () => {
      const peer = socket.getPeerCertificate(false) || {};
      socket.destroy();
      const { san, cn } = namesIn(peer);
      const selfSigned = !!peer.issuer && dnString(peer.issuer) === dnString(peer.subject);
      const notAfter = peer.valid_to ? new Date(peer.valid_to) : null;
      const daysLeft = notAfter && !isNaN(notAfter.getTime())
        ? Math.floor((notAfter.getTime() - Date.now()) / 86400000)
        : null;
      // The names people will type that this certificate does NOT cover. This
      // is the single most useful line the self-check prints: it is the exact
      // cause of "your connection is not private" in the case where the
      // certificate is otherwise perfectly good and trusted.
      const uncovered = hostnames.filter((h) => {
        const n = String(h).toLowerCase();
        for (const p of san) if (nameMatches(p, n)) return false;
        return true;
      });
      done({
        ok: true,
        selfSigned,
        subject: peer.subject && peer.subject.CN ? peer.subject.CN : dnString(peer.subject),
        issuer: peer.issuer && peer.issuer.CN ? peer.issuer.CN : dnString(peer.issuer),
        validFrom: peer.valid_from || null,
        validTo: peer.valid_to || null,
        daysLeft,
        expired: daysLeft !== null && daysLeft < 0,
        names: [...san],
        commonName: cn,
        uncovered,
      });
    });
    socket.once('timeout', () => { socket.destroy(); done({ ok: false, reason: 'the listener did not answer in time' }); });
    socket.once('error', (e) => { socket.destroy(); done({ ok: false, reason: e.message }); });
  });
}

/**
 * The port each static app really ended up on.
 *
 * `port-guard.cjs` moves a static server to the next free port when somebody
 * else's program already holds the default, and the server writes where it
 * landed to `.runtime-port`. A proxy that assumed 5173 would, in exactly that
 * case, put the council's front door in front of the OTHER program — which is
 * both a broken staff app and an accidental way to publish a stranger's dev
 * server over the council's own TLS name. Reading the file the servers already
 * write is the whole fix.
 */
function runtimePort(appDir, fallback) {
  try {
    const raw = fs.readFileSync(path.join(appDir, '.runtime-port'), 'utf8').trim();
    if (/^\d+$/.test(raw)) return Number(raw);
  } catch { /* not started yet, or a read-only folder — the default is fine */ }
  return fallback;
}

module.exports = { loadTlsMaterial, inspectServedCertificate, runtimePort, nameMatches };
