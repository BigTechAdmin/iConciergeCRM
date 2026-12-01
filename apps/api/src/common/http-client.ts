import { BadRequestException } from '@nestjs/common';
import { lookup } from 'dns/promises';
import { isIP } from 'net';

/**
 * Outbound HTTP helpers.
 *
 * Two problems these solve, both of which only show up under load or in a real
 * deployment:
 *
 *  1. **Every outbound call must have a ceiling.** A request handler that awaits
 *     an external service with no timeout holds a Node handle AND (usually) a
 *     database connection for as long as that service feels like taking. With a
 *     bounded pool, a few dozen of those is a full outage. `fetchWithTimeout`
 *     makes the ceiling explicit and always clears its timer.
 *
 *  2. **A staff-supplied URL must not become a probe into the private network.**
 *     Once the API runs on a server inside a council's network (rather than on
 *     one person's laptop), "fetch this URL and summarise it" can reach the cloud
 *     metadata endpoint, an internal admin console, or the database host.
 *     `assertPublicUrl` resolves the hostname and refuses anything that lands on
 *     a private, loopback, link-local or otherwise non-public address.
 */

/** fetch with a hard timeout. Always clears the timer, including on throw. */
export async function fetchWithTimeout(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 10_000, ...rest } = init;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...rest, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** True for addresses that must never be reachable from a user-supplied URL. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const p = ip.split('.').map(Number);
    if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;      // unparseable: refuse
    if (p[0] === 10) return true;                                            // 10.0.0.0/8
    if (p[0] === 127) return true;                                           // loopback
    if (p[0] === 0) return true;                                             // "this network"
    if (p[0] === 169 && p[1] === 254) return true;                           // link-local incl. 169.254.169.254 metadata
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;               // 172.16.0.0/12
    if (p[0] === 192 && p[1] === 168) return true;                           // 192.168.0.0/16
    if (p[0] === 192 && p[1] === 0 && p[2] === 0) return true;               // IETF protocol assignments
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;              // CGNAT 100.64.0.0/10
    if (p[0] >= 224) return true;                                            // multicast + reserved
    return false;
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    if (s === '::1' || s === '::') return true;                              // loopback / unspecified
    if (s.startsWith('fe80')) return true;                                   // link-local
    if (s.startsWith('fc') || s.startsWith('fd')) return true;               // unique local
    if (s.startsWith('ff')) return true;                                     // multicast
    // IPv4-mapped (::ffff:10.0.0.1) — check the embedded v4 address.
    const m = s.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return isPrivateAddress(m[1]);
    return false;
  }
  return true;                                                               // not an IP at all: refuse
}

/**
 * Validate a user-supplied URL before fetching it: http(s) only, no credentials,
 * and every address the hostname resolves to must be public.
 *
 * Note the residual TOCTOU: DNS could change between this check and the fetch.
 * Closing that completely needs a pinned-IP agent, which is more machinery than
 * this path warrants; the check removes the whole class of casual SSRF (direct
 * IPs, localhost, metadata endpoints, internal hostnames) which is what actually
 * gets exploited. If this ever guards something more sensitive, put an egress
 * allow-list in front of it at the network layer.
 */
export async function assertPublicUrl(raw: string): Promise<URL> {
  // Some councils legitimately want to pull from a page on their own network —
  // an intranet policy library, an internal wiki. That is a deliberate, informed
  // choice made by whoever runs the server, so it is an environment setting
  // rather than something a signed-in user can turn on, and it defaults to off.
  // (The automated tests also set it: their fixture pages are served from
  // 127.0.0.1.)
  const allowPrivate = process.env.ALLOW_PRIVATE_URL_FETCH === 'true';
  let u: URL;
  try { u = new URL(raw); } catch { throw new BadRequestException('That does not look like a valid web address.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new BadRequestException('Only http:// and https:// addresses can be fetched.');
  }
  if (u.username || u.password) {
    throw new BadRequestException('Web addresses with embedded credentials are not allowed.');
  }
  if (allowPrivate) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/\.(local|internal|localdomain|home\.arpa)$/i.test(host) || host.toLowerCase() === 'localhost') {
    throw new BadRequestException('That address points inside the local network, which is not allowed.');
  }
  let addresses: Array<{ address: string }>;
  if (isIP(host)) {
    addresses = [{ address: host }];
  } else {
    try {
      addresses = await lookup(host, { all: true });
    } catch {
      throw new BadRequestException('That web address could not be resolved.');
    }
  }
  if (!addresses.length) throw new BadRequestException('That web address could not be resolved.');
  for (const a of addresses) {
    if (isPrivateAddress(a.address)) {
      throw new BadRequestException('That address points inside the local network, which is not allowed.');
    }
  }
  return u;
}

/**
 * Fetch a text document from a configured or user-supplied URL, safely.
 *
 * Three things plain `fetch` will not do for you, each of which has been a real
 * defect in this product rather than a hypothetical one:
 *
 *  1. **`redirect: 'follow'` re-opens the hole `assertPublicUrl` closed.** The
 *     first address is checked; the third hop is not. A public host that answers
 *     302 with `Location: http://169.254.169.254/…` walks straight past the
 *     guard — and so does an allow-listed host that has simply been taken over.
 *     So redirects are followed HERE, by hand, with every hop put through the
 *     same check as the first one.
 *
 *  2. **A size cap applied after `arrayBuffer()` is not a size cap.** By the
 *     time `byteLength` can be compared, the whole response is already in this
 *     process's memory: a 10 GB answer to a 300 KB request is the API running
 *     out of memory, not a rejected download. So the body is read incrementally
 *     and abandoned the moment it passes the ceiling.
 *
 *  3. **A timeout has to cover the whole exchange**, not just the headers — and
 *     it has to survive a redirect chain, which is why the abort controller is
 *     created once and reused across hops.
 *
 * Returns the decoded text. Address problems raise BadRequestException (the
 * caller turns that into a sentence an officer can act on); everything else
 * raises a plain Error naming what went wrong.
 */
export async function fetchPublicText(
  raw: string,
  opts: { timeoutMs?: number; maxBytes?: number; maxRedirects?: number; accept?: string } = {},
): Promise<string> {
  const { timeoutMs = 15_000, maxBytes = 4 * 1024 * 1024, maxRedirects = 3 } = opts;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    let target = await assertPublicUrl(raw);
    for (let hop = 0; ; hop++) {
      const res = await fetch(target.toString(), {
        signal: ctl.signal,
        redirect: 'manual',
        headers: opts.accept ? { Accept: opts.accept } : undefined,
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        if (hop >= maxRedirects) throw new Error(`too many redirects (more than ${maxRedirects})`);
        // Resolve a relative Location against the hop we are on, then put the
        // NEW address through exactly the check the first one had.
        target = await assertPublicUrl(new URL(res.headers.get('location')!, target).toString());
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const declared = Number(res.headers.get('content-length') ?? NaN);
      if (Number.isFinite(declared) && declared > maxBytes) {
        throw new Error(`the file says it is ${Math.round(declared / 1024)} KB, which is far more than this expects`);
      }
      const body: any = (res as any).body;
      if (!body || typeof body.getReader !== 'function') {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength > maxBytes) throw new Error(`the file is ${Math.round(buf.byteLength / 1024)} KB, which is far more than this expects`);
        return buf.toString('utf8');
      }
      const reader = body.getReader();
      const parts: Buffer[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* stopping the read IS the point */ }
          throw new Error(`the file is larger than ${Math.round(maxBytes / 1024)} KB, which is far more than this expects`);
        }
        parts.push(Buffer.from(value));
      }
      return Buffer.concat(parts).toString('utf8');
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * THE URL OF A CONFIGURED INTEGRATION, WHICH IS A DIFFERENT PROBLEM FROM A URL
 * SOMEBODY PASTES ONCE.
 *
 * `assertPublicUrl` above guards "fetch this page and summarise it": a URL a
 * staff member types into a box for a single operation. Four integrations in this
 * product instead STORE a URL as configuration and then send the council's own
 * secrets to it, every time, for as long as it is set:
 *
 *   the payment gateway   the full card number, the CVV and the expiry, plus the
 *                         gateway's Basic credential
 *   the AI provider       the council's decrypted API key
 *   AusPost               the council's API key, in two headers
 *   the GIS service       nothing secret outbound, but the RESPONSE is handed
 *                         back to the caller, which turns it into a reader for
 *                         anything inside the network that answers with JSON
 *
 * None of the four validated it. Each was settable by an ordinary officer with
 * the module's edit permission, not by an administrator: a property officer could
 * point the address lookup at the cloud metadata endpoint and read the server's
 * own credentials out of an address search, and a finance officer could have
 * every resident's card number posted to a host of their choosing.
 *
 * So this is checked TWICE, and the second time is the one that matters. On save,
 * so the officer is told in a sentence rather than discovering it when a payment
 * fails. And again immediately before the request, because a stored value can
 * reach the column another way - a migration, a restore, a support script, a hand
 * edit - and the check that protects the secret has to be the one standing next
 * to the secret.
 *
 * `requireHttps` for anything carrying a secret or a card: plain http would put
 * the credential on the wire in clear even when the host is legitimate. It is not
 * imposed on GIS, because councils genuinely run internal map services on http
 * and nothing of the council's leaves the building on that call.
 */
/**
 * `when` distinguishes the two moments, and the distinction is not cosmetic.
 *
 *   'saving'  the officer is typing it into a settings screen. The shape is
 *             checked and an address that is plainly internal - a literal private
 *             IP, `localhost`, a `.local` or `.internal` name - is refused with a
 *             sentence they can act on. A hostname that does not RESOLVE is not
 *             refused, because a council legitimately configures an integration
 *             before its DNS is ready, or behind a resolver this server does not
 *             use, and refusing it would make the screen unusable for a reason the
 *             officer cannot see or fix.
 *   'sending' the secret is about to go out. Everything above, plus the hostname
 *             is resolved and every address it resolves to must be public. An
 *             unresolvable host here is a request that was going to fail anyway,
 *             so refusing it costs nothing and closes the gap where a name that
 *             looked fine on the settings screen now points at 127.0.0.1.
 *
 * Checking only at save time would be the weaker half of the pair, since the value
 * can reach the column without passing through the screen.
 */
export async function assertConfiguredUrl(
  raw: string,
  what: string,
  opts: { requireHttps?: boolean; when?: 'saving' | 'sending' } = {},
): Promise<URL> {
  const value = String(raw || '').trim();
  if (!value) throw new BadRequestException(`The ${what} address is required.`);
  let u: URL;
  try { u = new URL(value); } catch { throw new BadRequestException(`"${value}" is not a valid web address for ${what}.`); }
  /* The same escape hatch `assertPublicUrl` honours, and for the same reason: a
     deployment that has set ALLOW_PRIVATE_URL_FETCH has made a server-level,
     informed decision that internal endpoints are in scope - a council running its
     own language model, its own map service, or a test rig. On such a deployment
     an internal host on plain http is ordinary, and refusing it would refuse the
     very thing the flag was set to allow. It is an environment variable, so no
     signed-in user can reach it; the protection against a staff member pointing
     this at their own server is untouched on every normal install. */
  const internalAllowed = process.env.ALLOW_PRIVATE_URL_FETCH === 'true';
  if (opts.requireHttps && !internalAllowed && u.protocol !== 'https:') {
    throw new BadRequestException(
      `The ${what} address has to start with https://. This request carries credentials, and http:// would put them on the wire in clear.`);
  }
  if (u.username || u.password) {
    throw new BadRequestException(`The ${what} address cannot carry a username or a password in the address itself.`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new BadRequestException(`The ${what} address has to be an http:// or https:// address.`);
  }
  if (internalAllowed) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || /\.(local|internal|localdomain|home\.arpa)$/i.test(host)) {
    throw new BadRequestException(`The ${what} address points inside the local network, which is not allowed here.`);
  }
  if (isIP(host) && isPrivateAddress(host)) {
    throw new BadRequestException(`The ${what} address points inside the local network, which is not allowed here.`);
  }
  // And, when the secret is about to leave, the full resolution check - the same
  // function a pasted URL goes through, rather than a second copy that drifts.
  if (opts.when !== 'saving') await assertPublicUrl(u.toString());
  return u;
}
