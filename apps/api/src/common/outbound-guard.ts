import { Logger } from '@nestjs/common';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { environment } from '../config/environment';

/* =============================================================================
 * outbound-guard.ts — NOTHING REACHES A REAL PERSON FROM A TEST ENVIRONMENT.
 *
 * =============================================================================
 * THE FAILURE THIS FILE EXISTS TO PREVENT
 * =============================================================================
 * A test environment is only useful with real data in it, so a council refreshes
 * test from a production backup. The test database then holds four thousand
 * residents' email addresses, four thousand mobile numbers, and every push
 * subscription those residents have granted.
 *
 * Then somebody exercises the thing they came to test — an overdue-rates
 * reminder run, a waste-collection change broadcast, a service-request status
 * update — and FOUR THOUSAND RESIDENTS RECEIVE A TEST NOTIFICATION. Some of
 * them are being told their rates are overdue when they are not. Some of them
 * get it at 2am because the run was scheduled. All of them now know the council
 * emails people by mistake.
 *
 * That is the single most likely way this feature hurts somebody, and it is why
 * the block lives HERE — under every sender — rather than in each sender's own
 * good intentions or in a checkbox on a settings screen.
 *
 * =============================================================================
 * TWO INDEPENDENT LAYERS, BECAUSE ONE LAYER IS A SINGLE POINT OF FAILURE
 * =============================================================================
 *
 * LAYER 1 — THE DECLARED CHANNEL GATE (`outboundGate` / `outboundGateFor`).
 *   Every sender in the product asks this before it sends. It answers from a
 *   CLOSED list of channels that are permitted outside production, and that list
 *   is EMPTY. So the answer for `email` is no; the answer for `sms` is no; and
 *   the answer for a channel invented in 2027 and passed here for the first time
 *   is ALSO no, without anybody having to remember to add it. That is what
 *   "fails closed" means and it is tested explicitly (db/environmenttest.js
 *   registers a fictitious `carrier-pigeon` channel and proves it is refused).
 *
 * LAYER 2 — THE SOCKET BACKSTOP (`installOutboundGuard`).
 *   Layer 1 only protects code that asks. A future contributor who calls
 *   `fetch()` directly, or a dependency that opens its own connection, has not
 *   asked. So in a non-production environment this process also refuses to open
 *   a TCP or TLS connection to anything that is not loopback, private-network,
 *   or explicitly allow-listed — and refuses any `fetch()` to such a host.
 *   `nodemailer` reaching an SMTP server, a push library reaching APNs, an HTTP
 *   client reaching a payment gateway: all of them go through `net.connect`, and
 *   all of them stop here even if nobody told them to.
 *
 *   The database is reached through the same call, so the connection strings this
 *   process was given are parsed and their hosts allowed — otherwise the guard
 *   would take the API down instead of protecting it. `LGERP_TEST_ALLOW_HOSTS`
 *   lets a council deliberately re-open one host (their own GIS tile server, say).
 *   It CANNOT be used to let email out: Layer 1 refuses `email` whatever host it
 *   would have used. The escape hatch only ever weakens the outer layer.
 *
 * IN PRODUCTION THIS FILE DOES ALMOST NOTHING. `installOutboundGuard()` returns
 * immediately without patching anything, and `outboundGate()` answers "allowed"
 * from one boolean. A guard that could break production is a worse trade than
 * the problem it solves, so production keeps the unmodified Node networking
 * stack, byte for byte.
 *
 * =============================================================================
 * A SILENT BLOCK IS WORSE THAN NO BLOCK
 * =============================================================================
 * If a test run just quietly does nothing, the council learns that the
 * notification feature "works" — having never exercised it — and finds out
 * otherwise in production. So every refusal is:
 *
 *   • RETURNED to the caller as a decision object carrying a sentence a person
 *     can read: "Withheld: the Test environment does not send email. This would
 *     have been sent to gloria@example.com."
 *   • COUNTED in this process, and readable at GET /api/environment/withheld —
 *     which is how "it would have sent 4,000 emails and did not" gets said out
 *     loud, with the number in it.
 *   • RECORDED against the council's database (platform.outbound_withheld) so
 *     the evidence survives a restart and can be shown to whoever asks whether
 *     the test run actually did anything.
 *   • LOGGED at warn level, once per send.
 * ===========================================================================*/

const log = new Logger('OutboundGuard');

/* ---------------------------------------------------------------------------
 * The channels, and what each one reaches.
 *
 * This map is documentation, not control flow — `outboundGate` does not consult
 * it to decide anything. It exists so a refusal can name what it stopped in
 * words a council officer understands, and so the list of things that can leave
 * this machine is written down in one place.
 * ------------------------------------------------------------------------- */
export const OUTBOUND_CHANNELS: Record<string, string> = {
  email: 'an email to a resident or a member of staff',
  sms: 'a text message to a mobile number',
  push: 'a push alert to a resident’s browser',
  'push-native': 'a push alert to a resident’s phone (Apple or Google)',
  'payment-gateway': 'a card authorisation with the payment gateway',
  m365: 'an appointment to an Outlook calendar or a document to SharePoint',
  'itsm-provision': 'a software installation request to Microsoft Configuration Manager or Intune',
  'key-cabinet': 'a key authorisation to the electronic key cabinet service',
  'library': 'a member check with the library management system',
  'signing': 'a document to a signing service (DocuSign or Adobe Acrobat Sign)',
  'email-check': 'a DNS lookup of the council\'s sending domain',
};

/**
 * The channels permitted OUTSIDE production.
 *
 * It is empty, and it is a `Set` rather than an `if` so that the emptiness is
 * the visible fact. Adding anything here is a decision to let a test system
 * reach the outside world, and it should look like one in a diff.
 *
 * The consequence — the whole point — is that `isAllowedOutsideProduction`
 * returns false for a channel name it has never seen. A sender added next year
 * that passes `'whatsapp'` is blocked on the day it is written, by code written
 * today that has never heard of it.
 */
const ALLOWED_OUTSIDE_PRODUCTION = new Set<string>();

function isAllowedOutsideProduction(channel: string): boolean {
  return ALLOWED_OUTSIDE_PRODUCTION.has(String(channel || '').toLowerCase());
}

/** What a sender gets back. Never a bare boolean: the sentence is the feature. */
export type OutboundDecision = {
  allowed: boolean;
  /** 'production', 'test', 'training', … — the environment that decided. */
  environment: string;
  /** Empty when allowed. A complete sentence when not. */
  reason: string;
  /** The channel that was asked about, echoed for logging and for the ledger. */
  channel: string;
};

const ALLOW: (channel: string, env: string) => OutboundDecision =
  (channel, environmentName) => ({ allowed: true, environment: environmentName, reason: '', channel });

/**
 * LAYER 1, the process half: may this channel leave the machine at all?
 *
 * Synchronous and allocation-cheap, because it is on the send path of every
 * message. `outboundGateFor` below adds the per-council database check.
 */
export function outboundGate(channel: string, target?: string | null): OutboundDecision {
  const env = environment();
  if (env.isProduction) return ALLOW(channel, env.name);
  if (isAllowedOutsideProduction(channel)) return ALLOW(channel, env.name);
  const what = OUTBOUND_CHANNELS[String(channel || '').toLowerCase()]
    // An unrecognised channel is refused and SAYS it was unrecognised, so the
    // person reading the log learns that the guard is working rather than that
    // something is broken.
    || `an outbound message on the unrecognised channel “${channel}”`;
  return {
    allowed: false,
    environment: env.name,
    channel,
    reason:
      `Withheld: the ${env.label} environment does not send ${what}. `
      + (target ? `This would have gone to ${redactTarget(target)}. ` : '')
      + 'Nothing left this machine. Outbound sending is blocked for every channel outside production, '
      + 'so that a test run cannot reach real residents.',
  };
}

/**
 * LAYER 1, the full check: the process environment AND the database's own stamp.
 *
 * A database carries a stamp of the environment it belongs to (migration 0237).
 * Both have to say production before anything is sent, which closes the two
 * mismatches that a single source cannot see:
 *
 *   • A production install accidentally pointed at the TEST database — the
 *     process says production, the stamp says test. Blocked by the stamp.
 *   • A test install serving a database that was restored from production an
 *     hour ago and still carries production's stamp — the process says test.
 *     Blocked by the process.
 *
 * The stamp is a second opinion that can only ever make the system safer: it can
 * turn "send" into "do not send" and never the other way round.
 *
 * A stamp that cannot be READ does not block anything. That is deliberate and it
 * is the one place this file does not fail closed: an install upgrading from a
 * build before 0237 has no stamp table at all, and taking every council's email
 * away on upgrade day would be the same disaster in the other direction. The
 * absence is logged, and the readiness answer reports it.
 */
export async function outboundGateFor(council: string, channel: string, target?: string | null): Promise<OutboundDecision> {
  const first = outboundGate(channel, target);
  if (!first.allowed) return first;

  const stamped = await readStamp(council);
  if (!stamped || stamped.toLowerCase() === 'production') return first;

  return {
    allowed: false,
    environment: stamped,
    channel,
    reason:
      `Withheld: this API is configured as production, but the database it is connected to is stamped as the `
      + `“${stamped}” environment — so it is a copy, and the people in it must not be contacted. `
      + (target ? `This would have gone to ${redactTarget(target)}. ` : '')
      + 'Nothing left this machine. Check LGERP_ENVIRONMENT in local-config.ps1 and which database it points at: '
      + 'one of the two is wrong, and until you know which, sending is the answer that cannot be undone.',
  };
}

/* ---------------------------------------------------------------------------
 * Reading the database stamp without dragging Nest dependency injection into
 * every sender.
 *
 * `EnvironmentService` registers itself here at start-up. Nothing else may, and
 * nothing here ever throws into a send path — a probe that fails answers `null`,
 * which means "no opinion" (see the note above).
 * ------------------------------------------------------------------------- */
type StampProbe = (council: string) => Promise<string | null>;
let stampProbe: StampProbe | null = null;

export function registerStampProbe(fn: StampProbe): void {
  stampProbe = fn;
}

async function readStamp(council: string): Promise<string | null> {
  if (!stampProbe) return null;
  try { return await stampProbe(council); } catch { return null; }
}

/* ---------------------------------------------------------------------------
 * The ledger: what was withheld, so the block is visible.
 * ------------------------------------------------------------------------- */
export type WithheldEntry = {
  at: string;
  council: string;
  channel: string;
  /** Partly masked. See `redactTarget`. */
  target: string;
  /** The subject line / notice title, so staff can tell which run it was. */
  summary: string;
  environment: string;
};

/** In-memory tally, per council and channel, since this process started. Kept
 *  even when the database write fails, because the number is the point: "this
 *  run would have sent 4,000 emails and sent none". */
const tally = new Map<string, number>();
const recent: WithheldEntry[] = [];
const RECENT_MAX = 200;

type Recorder = (council: string, entry: WithheldEntry) => Promise<void>;
let recorder: Recorder | null = null;

export function registerWithheldRecorder(fn: Recorder): void {
  recorder = fn;
}

/**
 * A recipient's address, masked.
 *
 * The withheld ledger is readable by staff and is written to a table that lives
 * as long as the database. It exists to prove nothing was sent — it does not
 * need to be a second copy of the resident contact register, and a test system
 * is the last place to build one. So enough is kept to recognise a recipient
 * ("g****a@example.com", "04•• ••• 321") and not enough to contact them.
 */
export function redactTarget(raw: string): string {
  const v = String(raw ?? '').trim();
  if (!v) return '(no address)';
  const at = v.indexOf('@');
  if (at > 0) {
    const user = v.slice(0, at), domain = v.slice(at + 1);
    const head = user.slice(0, 1);
    const tail = user.length > 2 ? user.slice(-1) : '';
    return `${head}${'*'.repeat(Math.max(1, user.length - head.length - tail.length))}${tail}@${domain}`;
  }
  const digits = v.replace(/\D/g, '');
  if (digits.length >= 6) return `${digits.slice(0, 2)}•• ••• ${digits.slice(-3)}`;
  // A push endpoint or anything else: keep the host, drop the rest — a Web Push
  // endpoint path IS the credential that addresses somebody's device.
  try { return `${new URL(v).host}/…`; } catch { return `${v.slice(0, 6)}…`; }
}

/**
 * Record a refusal: count it, remember it, write it down, say it.
 *
 * Never throws. It is called from inside a send that has already been stopped,
 * and the send's own error handling must not be replaced by an error from the
 * bookkeeping about it.
 */
export async function recordWithheld(
  council: string,
  decision: OutboundDecision,
  detail: { target?: string | null; summary?: string | null } = {},
): Promise<WithheldEntry> {
  const entry: WithheldEntry = {
    at: new Date().toISOString(),
    council: String(council || '').toUpperCase(),
    channel: decision.channel,
    target: redactTarget(String(detail.target ?? '')),
    summary: String(detail.summary ?? '').slice(0, 200),
    environment: decision.environment,
  };
  const key = `${entry.council}|${entry.channel}`;
  tally.set(key, (tally.get(key) ?? 0) + 1);
  recent.push(entry);
  if (recent.length > RECENT_MAX) recent.splice(0, recent.length - RECENT_MAX);
  log.warn(`${decision.reason} [council=${entry.council} channel=${entry.channel} to=${entry.target}]`);
  if (recorder) { try { await recorder(council, entry); } catch { /* the tally above is the durable-enough record */ } }
  return entry;
}

/** Everything withheld since this process started, for GET /api/environment/withheld. */
export function withheldSummary(): {
  environment: string;
  isProduction: boolean;
  totals: Array<{ council: string; channel: string; withheld: number }>;
  recent: WithheldEntry[];
} {
  const env = environment();
  return {
    environment: env.name,
    isProduction: env.isProduction,
    totals: [...tally.entries()].map(([k, n]) => {
      const [council, channel] = k.split('|');
      return { council, channel, withheld: n };
    }).sort((a, b) => b.withheld - a.withheld),
    recent: [...recent].reverse().slice(0, 50),
  };
}

/** Tests only. */
export function resetWithheldForTests(): void {
  tally.clear();
  recent.length = 0;
}

/* =============================================================================
 * LAYER 2 — THE SOCKET BACKSTOP
 * ===========================================================================*/

/** Hosts that are always reachable from a non-production environment: this
 *  machine and the private network it sits on. A council's test API talks to a
 *  test database, and both are inside the building. */
function isLocalOrPrivateHost(host: string): boolean {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;                                       // a unix socket path / no host
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '::' || h.startsWith('fe80') || h.startsWith('fc') || h.startsWith('fd')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  // A council LAN name that is not a public DNS name. `.local`, `.internal`,
  // `.lan` and a bare single-label hostname are all "the machine next to this
  // one" and none of them can be a mail provider or a push service.
  if (/\.(local|internal|lan|localdomain|home\.arpa)$/.test(h)) return true;
  if (!h.includes('.') && !net.isIP(h)) return true;
  return false;
}

/** Hosts pulled out of the connection strings this process was given, plus
 *  anything the operator named in LGERP_TEST_ALLOW_HOSTS. */
function allowedHosts(env: NodeJS.ProcessEnv): Set<string> {
  const out = new Set<string>();
  const add = (h?: string | null) => { if (h) out.add(String(h).toLowerCase().replace(/^\[|\]$/g, '')); };

  // The database. Blocking this would take the API down rather than protect it.
  for (const raw of [env.DATABASE_URL, env.DATABASE_URL_TEMPLATE]) {
    if (!raw) continue;
    try { add(new URL(raw.replace('{council}', 'x')).hostname); } catch { /* not a URL: nothing to allow */ }
  }
  if (env.TENANT_REGISTRY) {
    try {
      for (const t of JSON.parse(env.TENANT_REGISTRY) as Array<{ connectionString?: string }>) {
        if (t?.connectionString) { try { add(new URL(t.connectionString).hostname); } catch { /* ignore */ } }
      }
    } catch { /* a malformed registry is TenantService's problem to report, not ours */ }
  }
  // The deliberate escape hatch. Only ever widens LAYER 2; layer 1 still refuses
  // email, SMS, push and the payment gateway whatever host they would have used.
  for (const h of String(env.LGERP_TEST_ALLOW_HOSTS || '').split(',')) add(h.trim() || null);
  return out;
}

let installed = false;
let blockedConnections = 0;

/** How many outbound connections layer 2 has refused. Reported by /ready, so a
 *  non-zero count is discoverable rather than only visible in the log. */
export function blockedConnectionCount(): number { return blockedConnections; }

/**
 * Install the socket backstop. Called once from `main.ts`, before anything can
 * send. A no-op in production — see the header.
 */
export function installOutboundGuard(env: NodeJS.ProcessEnv = process.env): { installed: boolean; environment: string } {
  const e = environment();
  if (e.isProduction) return { installed: false, environment: e.name };
  if (installed) return { installed: true, environment: e.name };
  installed = true;

  const allow = allowedHosts(env);
  const permitted = (host: string) => isLocalOrPrivateHost(host) || allow.has(String(host || '').toLowerCase());

  const refuse = (host: string, port: unknown): Error => {
    blockedConnections++;
    const msg =
      `Blocked: the ${e.label} environment may not open a connection to ${host}${port ? ':' + port : ''}. `
      + 'This is a copy of the council’s production data, so nothing it holds may reach the outside world — '
      + 'no mail server, no text-message gateway, no push service and no payment gateway. '
      + 'Nothing was sent. If this host is genuinely inside the council and safe to reach, add it to '
      + 'LGERP_TEST_ALLOW_HOSTS in local-config-test.ps1 — but note that email, SMS, push and card payments '
      + 'stay blocked whatever hosts are allowed.';
    log.error(msg);
    const err: any = new Error(msg);
    err.code = 'LGERP_OUTBOUND_BLOCKED';
    return err;
  };

  // ---- fetch ---------------------------------------------------------------
  // Wrapped as well as the sockets below because Node's fetch is implemented on
  // undici's own connection pool, which does NOT go through net.connect. Every
  // HTTPS integration in this product — Microsoft Graph, FCM, APNs, BPOINT, the
  // AI provider, AusPost, the GIS server — is a fetch.
  const realFetch = globalThis.fetch;
  if (typeof realFetch === 'function') {
    globalThis.fetch = (async (input: any, init?: any) => {
      let host = '';
      try {
        const url = typeof input === 'string' ? input : (input?.url ?? String(input));
        host = new URL(url).hostname;
      } catch { host = ''; }
      if (host && !permitted(host)) throw refuse(host, null);
      return realFetch(input, init);
    }) as typeof fetch;
  }

  // ---- raw TCP / TLS -------------------------------------------------------
  // This is what catches nodemailer talking SMTP, and anything a future
  // dependency does on its own. Both `net.connect` and `net.createConnection`
  // are the same function under two names; patch the one and re-point the other.
  //
  // `require`, not the ES-module namespace imported at the top of this file.
  // TypeScript compiles `import * as net` into a namespace object whose members
  // are GETTERS, so assigning to `net.connect` throws
  // "Cannot set property connect of #<Object> which has only a getter" — at
  // start-up, taking the whole test API down. The CommonJS exports object that
  // `require` returns is the real, writable one, and it is the same object every
  // other module in the process (nodemailer included) is holding.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const netModule: typeof net = require('node:net');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const tlsModule: typeof tls = require('node:tls');

  const realNetConnect = netModule.connect;
  const guardedConnect = function (this: any, ...args: any[]) {
    const opts = args[0];
    let host = '';
    if (opts && typeof opts === 'object') {
      // A unix socket (`path`) never leaves the machine.
      if (!opts.path) host = String(opts.host ?? opts.hostname ?? '');
    } else if (typeof args[1] === 'string') {
      host = args[1];
    }
    if (host && !permitted(host)) throw refuse(host, (opts && opts.port) ?? args[0]);
    return (realNetConnect as any).apply(this, args);
  };
  (netModule as any).connect = guardedConnect;
  (netModule as any).createConnection = guardedConnect;

  const realTlsConnect = tlsModule.connect;
  (tlsModule as any).connect = function (this: any, ...args: any[]) {
    const opts = args[0];
    // `{ socket }` means the TCP connection already exists and has already been
    // through the check above — re-checking here would double-count and could
    // refuse a connection that was legitimately allowed.
    if (opts && typeof opts === 'object' && !opts.socket) {
      const host = String(opts.host ?? opts.servername ?? '');
      if (host && !permitted(host)) throw refuse(host, opts.port);
    } else if (typeof args[1] === 'string') {
      if (!permitted(args[1])) throw refuse(args[1], args[0]);
    }
    return (realTlsConnect as any).apply(this, args);
  };

  log.warn(
    `This is the ${e.label} environment. Outbound sending is BLOCKED: no email, no text messages, no push alerts `
    + `and no payment-gateway calls will leave this machine, and connections to anything outside `
    + `${[...allow].join(', ') || 'this machine and its local network'} are refused. `
    + 'Everything withheld is counted and readable at GET /api/environment/withheld.');

  return { installed: true, environment: e.name };
}
