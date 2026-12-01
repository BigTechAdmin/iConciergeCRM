import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { SECRET, secrets } from '../identity/secret-store';
import { ApnsClient, type ApnsConfig } from './apns';
import { FcmClient, FCM_DEFAULT_TOKEN_URI, normalisePem, type FcmConfig } from './fcm';
import type { NativeSendOutcome, PushPayload } from './native-payload';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';

/* =============================================================================
 * The two native transports, and the council's credentials for them.
 *
 * WHAT THIS OWNS
 * -----------------------------------------------------------------------------
 * Exactly three things: where a council's Apple and Google credentials live, how
 * they are turned into a usable client, and what happened last time one was
 * used. It knows nothing about consent, delivery rows, categories or the job
 * queue — that is all the notification module's, and it does not get its own
 * copy. `PushService` is still the only thing that decides who to send to.
 *
 * "NOT CONFIGURED" IS AN ANSWER, NOT AN ERROR
 * -----------------------------------------------------------------------------
 * This cannot be tested against Apple or Google — there are no credentials, no
 * devices and no route to either. So the design rule is the one the Content
 * Manager adapter already follows in this codebase: report `available: false`
 * WITH A REASON, and never pretend. Every state below is named and reachable:
 *
 *   * no credential at all      → `available: false`, "not configured". The
 *                                 council keeps working exactly as it does
 *                                 today, because the de-duplication view will
 *                                 not return a native target it cannot reach.
 *   * a credential that is there but unreadable (a lost keyring)
 *                               → `available: false`, and the reason says so.
 *   * a credential Apple or Google rejects
 *                               → `available: true`, `lastError` says what they
 *                                 said, and the delivery row carries it too.
 *
 * The staff screen reads that; nobody has to infer it from silence.
 *
 * WHY THE SECRET NEVER REACHES A BROWSER
 * -----------------------------------------------------------------------------
 * `settingsForUi` returns everything EXCEPT the credential, plus `hasCredential`.
 * That is the shape `GET /api/email/settings` was rewritten into after it was
 * found returning the council's mailbox password to every staff member who
 * opened the screen, and it is the same convention the AI intake key and the
 * Planning Portal key already use. Writes are "blank means leave it alone", so a
 * screen that cannot read a secret back also cannot wipe one by saving the form.
 * ========================================================================== */

export type NativeTransport = 'apns' | 'fcm';

/** What the staff screen is allowed to see. Never the credential. */
export type NativeTransportStatus = {
  transport: NativeTransport;
  /** Is a credential stored at all? */
  hasCredential: boolean;
  /** Has the council switched this transport off without deleting it? */
  isActive: boolean;
  /** Can this server actually send on it right now? */
  available: boolean;
  /** Why not, in a sentence a council officer can act on. Null when available. */
  reason: string | null;
  /* --- the identifying half: printed in Apple's and Google's own consoles --- */
  apnsKeyId: string | null;
  apnsTeamId: string | null;
  apnsTopic: string | null;
  apnsEnvironment: 'sandbox' | 'production' | null;
  fcmProjectId: string | null;
  fcmClientEmail: string | null;
  fcmTokenUri: string | null;
  /* --- the operational half ------------------------------------------------ */
  lastOkAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  /** How many devices are registered on this transport. A count, never a token. */
  devices: number;
};

type CredentialRow = {
  transport: NativeTransport;
  isActive: boolean;
  apnsKeyId: string | null; apnsTeamId: string | null; apnsTopic: string | null;
  apnsEnvironment: 'sandbox' | 'production' | null;
  fcmProjectId: string | null; fcmClientEmail: string | null; fcmTokenUri: string | null;
  credential: string | null;
  lastOkAt: string | null; lastError: string | null; lastErrorAt: string | null;
  updatedAt: string | null;
};

/** A resolved, usable transport, or the reason there is not one. */
type Resolved =
  | { ok: true; client: ApnsClient | FcmClient }
  | { ok: false; reason: string };

const SELECT_ROWS = `
  SELECT transport,
         is_active        AS "isActive",
         apns_key_id      AS "apnsKeyId",
         apns_team_id     AS "apnsTeamId",
         apns_topic       AS "apnsTopic",
         apns_environment AS "apnsEnvironment",
         fcm_project_id   AS "fcmProjectId",
         fcm_client_email AS "fcmClientEmail",
         fcm_token_uri    AS "fcmTokenUri",
         credential,
         last_ok_at       AS "lastOkAt",
         last_error       AS "lastError",
         last_error_at    AS "lastErrorAt",
         updated_at       AS "updatedAt"
    FROM platform.push_credential`;

@Injectable()
export class NativePushService {
  private readonly log = new Logger('NativePushService');

  /**
   * One live client per council per transport.
   *
   * This cache is not an optimisation, it is the requirement. An APNs client
   * holds the long-lived HTTP/2 session and the provider token, and both of
   * those are things Apple penalises you for churning — a new session per
   * message is treated as abuse, and a new provider token more than once every
   * twenty minutes is refused outright. Keyed on the credential row's
   * `updated_at`, so an administrator changing the settings gets a new client on
   * the next send rather than the next restart.
   */
  private readonly clients = new Map<string, { stamp: string; client: ApnsClient | FcmClient }>();
  /** The credential rows, briefly. Short enough that a settings change is picked
   *  up while somebody is still looking at the screen. */
  private readonly configCache = new Map<string, { at: number; rows: CredentialRow[] }>();
  private static readonly CONFIG_TTL_MS = 30_000;

  constructor(private readonly tenant: TenantService) {}

  // ===========================================================================
  //  Reading the council's configuration
  // ===========================================================================
  private async rows(council: string, fresh = false): Promise<CredentialRow[]> {
    const key = council.toUpperCase();
    const cached = this.configCache.get(key);
    if (!fresh && cached && Date.now() - cached.at < NativePushService.CONFIG_TTL_MS) return cached.rows;
    let rows: CredentialRow[] = [];
    try {
      rows = await this.tenant.query<CredentialRow>(council, SELECT_ROWS);
    } catch (e: any) {
      // A council whose database has not run migration 0211. Native push simply
      // does not exist there, and nothing else about a notification changes.
      this.log.debug?.(`No native push configuration for ${council}: ${e?.message || e}`);
      rows = [];
    }
    this.configCache.set(key, { at: Date.now(), rows });
    return rows;
  }

  private forget(council: string) {
    const key = council.toUpperCase();
    this.configCache.delete(key);
    for (const t of ['apns', 'fcm'] as const) {
      const c = this.clients.get(`${key}:${t}`);
      if (c && c.client instanceof ApnsClient) c.client.close();
      this.clients.delete(`${key}:${t}`);
    }
  }

  /** Is this transport configured enough to be worth trying? Pure, so it can be
   *  asserted directly rather than inferred from a send that cannot run here. */
  static missingFields(row: CredentialRow | undefined): string[] {
    if (!row) return ['the whole credential'];
    if (row.transport === 'apns') {
      return ([
        [row.apnsKeyId, 'the key id'],
        [row.apnsTeamId, 'the Apple team id'],
        [row.apnsTopic, 'the bundle identifier (apns-topic)'],
        [row.credential, 'the .p8 key'],
      ] as Array<[string | null, string]>).filter(([v]) => !String(v || '').trim()).map(([, n]) => n);
    }
    return ([
      [row.fcmProjectId, 'the Firebase project id'],
      [row.fcmClientEmail, 'the service-account address'],
      [row.credential, 'the service-account private key'],
    ] as Array<[string | null, string]>).filter(([v]) => !String(v || '').trim()).map(([, n]) => n);
  }

  /**
   * The one boolean per transport the RESIDENT app needs, and nothing else.
   *
   * Separate from `settingsForUi` because it is on a different kind of path:
   * `GET /api/portal/push/config` is called on every app start by every resident
   * who has the app, and `settingsForUi` does a device-count aggregate and
   * refuses the config cache in order to be right for somebody watching a
   * settings screen. Neither of those is worth paying for tens of thousands of
   * times a day to answer "may I offer this switch?".
   *
   * It also answers a narrower question, which is the point: a resident is told
   * whether push is available to them. WHY it is not — a missing key id, a team
   * id that does not match, a keyring that cannot be read — is the council's
   * diagnostic and stays on the staff screen.
   */
  async availability(council: string): Promise<{ apns: boolean; fcm: boolean }> {
    const out = { apns: false, fcm: false };
    const rows = await this.rows(council);
    for (const transport of ['apns', 'fcm'] as const) {
      const row = rows.find((r) => r.transport === transport);
      if (!row || !row.isActive || NativePushService.missingFields(row).length) continue;
      const plain = await secrets.readOrNull(this.tenant, council, SECRET.pushNativeCredential(council, transport), row.credential);
      out[transport] = !!plain;
    }
    return out;
  }

  /**
   * What the staff screen shows. Never the credential, and never a device token.
   */
  async settingsForUi(council: string): Promise<{ transports: NativeTransportStatus[] }> {
    const rows = await this.rows(council, true);
    const counts = new Map<string, number>();
    try {
      const r = await this.tenant.query<any>(council,
        `SELECT transport, count(*)::int AS n FROM platform.push_device GROUP BY transport`);
      for (const x of r) counts.set(String(x.transport), Number(x.n || 0));
    } catch { /* not migrated: zero devices, which is the honest answer */ }

    const out: NativeTransportStatus[] = [];
    for (const transport of ['apns', 'fcm'] as const) {
      const row = rows.find((x) => x.transport === transport);
      const missing = NativePushService.missingFields(row);
      let available = false;
      let reason: string | null = null;
      if (!row) {
        reason = 'This council’s database has not been migrated for native push yet.';
      } else if (missing.length) {
        reason = `Not configured yet — still needs ${missing.join(', ')}.`;
      } else if (!row.isActive) {
        reason = 'Switched off for this council.';
      } else {
        // The credential is present, but can this server still read it? A
        // restored backup on a new machine has the ciphertext and not the key,
        // and this is the screen somebody opens to find that out.
        const plain = await secrets.readOrNull(this.tenant, council, SECRET.pushNativeCredential(council, transport), row.credential);
        if (!plain) reason = 'The stored key cannot be decrypted on this server — re-enter it, or restore the keyring file.';
        else available = true;
      }
      out.push({
        transport,
        hasCredential: !!String(row?.credential || '').trim(),
        isActive: row ? !!row.isActive : false,
        available,
        reason,
        apnsKeyId: row?.apnsKeyId ?? null,
        apnsTeamId: row?.apnsTeamId ?? null,
        apnsTopic: row?.apnsTopic ?? null,
        apnsEnvironment: row?.apnsEnvironment ?? null,
        fcmProjectId: row?.fcmProjectId ?? null,
        fcmClientEmail: row?.fcmClientEmail ?? null,
        fcmTokenUri: row?.fcmTokenUri ?? null,
        lastOkAt: row?.lastOkAt ?? null,
        lastError: row?.lastError ?? null,
        lastErrorAt: row?.lastErrorAt ?? null,
        devices: counts.get(transport) || 0,
      });
    }
    return { transports: out };
  }

  // ===========================================================================
  //  Writing it
  // ===========================================================================
  /**
   * Save one transport's settings.
   *
   * The credential is WRITE-ONLY and blank means "leave it alone", for the reason
   * the mail password already works that way: the screen cannot read it back, so
   * it cannot send it back either, and a literal reading of the blank box would
   * mean an administrator correcting a typo in the bundle identifier silently
   * wiping the Apple key.
   */
  async updateSettings(council: string, transport: NativeTransport, body: any) {
    if (transport !== 'apns' && transport !== 'fcm') throw new BadRequestException('Unknown push transport');
    const patch: Record<string, any> = {};
    const text = (v: any) => String(v ?? '').trim();

    if (body?.isActive !== undefined) patch.is_active = !!body.isActive;
    if (transport === 'apns') {
      if (body?.keyId !== undefined) patch.apns_key_id = text(body.keyId) || null;
      if (body?.teamId !== undefined) patch.apns_team_id = text(body.teamId) || null;
      if (body?.topic !== undefined) patch.apns_topic = text(body.topic) || null;
      if (body?.environment !== undefined) {
        const env = text(body.environment);
        if (env && env !== 'sandbox' && env !== 'production') {
          throw new BadRequestException('The Apple push environment must be "sandbox" or "production". They are different services holding different device tokens; a token from one is rejected by the other as though the device were gone.');
        }
        patch.apns_environment = env || null;
      }
    } else {
      if (body?.projectId !== undefined) patch.fcm_project_id = text(body.projectId) || null;
      if (body?.clientEmail !== undefined) patch.fcm_client_email = text(body.clientEmail) || null;
      if (body?.tokenUri !== undefined) {
        // This is a staff-supplied URL that the council's own server will POST a
        // signed assertion to, from inside the council's network — so it is an
        // SSRF primitive handed to anybody holding the notifications permission
        // unless it is bounded. Google's is https and there is no legitimate
        // reason for anything else. The loopback exception exists only so the
        // test suite can stand in for Google's token endpoint; it defaults off
        // and must stay off anywhere real.
        const uri = text(body.tokenUri);
        if (uri && !isAllowedTokenUri(uri)) {
          throw new BadRequestException('The Google token address must be an https URL. It is what this server sends the service-account assertion to.');
        }
        patch.fcm_token_uri = uri || null;
      }
    }

    const credential = text(body?.credential);
    if (credential) {
      // Refuse a credential that is obviously the other transport's before it is
      // sealed. Sealing it would succeed, and the first anybody would know is a
      // 403 from Apple weeks later on a notice nobody was watching.
      const normalised = normalisePem(credential);
      if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(normalised)) {
        throw new BadRequestException('That does not look like a private key. Paste the whole file, including the "-----BEGIN PRIVATE KEY-----" line — for Google, the value of "private_key" out of the downloaded JSON.');
      }
      patch.credential = await secrets.seal(this.tenant, council, SECRET.pushNativeCredential(council, transport), normalised);
    }

    if (Object.keys(patch).length) {
      const sets = Object.keys(patch).map((c, i) => `${c} = $${i + 2}`).join(', ');
      await this.tenant.query(council,
        `UPDATE platform.push_credential SET ${sets}, last_error = NULL, last_error_at = NULL WHERE transport = $1`,
        [transport, ...Object.values(patch)]);
    }
    this.forget(council);
    return this.settingsForUi(council);
  }

  /** Remove a stored credential. The counterpart to "blank means leave it alone". */
  async clearCredential(council: string, transport: NativeTransport) {
    if (transport !== 'apns' && transport !== 'fcm') throw new BadRequestException('Unknown push transport');
    await this.tenant.query(council,
      `UPDATE platform.push_credential SET credential = NULL, last_error = NULL, last_error_at = NULL WHERE transport = $1`,
      [transport]);
    this.forget(council);
    return this.settingsForUi(council);
  }

  // ===========================================================================
  //  Sending
  // ===========================================================================
  /**
   * Resolve a usable client, or say why there is not one.
   *
   * Every failure mode here is a `reason` string rather than a thrown error,
   * because all of them end up on a delivery row that staff read.
   */
  private async resolve(council: string, transport: NativeTransport): Promise<Resolved> {
    const rows = await this.rows(council);
    const row = rows.find((r) => r.transport === transport);
    if (!row) return { ok: false, reason: 'Native push is not set up on this council’s system' };
    if (!row.isActive) return { ok: false, reason: `${transport === 'apns' ? 'Apple' : 'Google'} push is switched off for this council` };
    const missing = NativePushService.missingFields(row);
    if (missing.length) return { ok: false, reason: `${transport === 'apns' ? 'Apple' : 'Google'} push is not configured — still needs ${missing.join(', ')}` };

    const key = `${council.toUpperCase()}:${transport}`;
    /*
     * The cache key is a FINGERPRINT OF THE CONFIGURATION, not the row's
     * `updated_at`.
     *
     * That distinction was a real defect, and an expensive one: `record()` below
     * writes the last-ok / last-error diagnostics back to this same row, which
     * moves `updated_at`, which invalidated the client — so every single
     * notification opened a new HTTP/2 connection to Apple and minted a new
     * provider token. Both of those are things Apple penalises a provider for,
     * and neither is visible in any assertion about one message. Fingerprinting
     * the values the client is actually BUILT from means a diagnostic write
     * cannot churn it and a genuine settings change still rebuilds it.
     */
    const stamp = createHash('sha256').update(JSON.stringify([
      row.isActive, row.apnsKeyId, row.apnsTeamId, row.apnsTopic, row.apnsEnvironment,
      row.fcmProjectId, row.fcmClientEmail, row.fcmTokenUri, row.credential,
    ])).digest('hex');
    const cached = this.clients.get(key);
    if (cached && cached.stamp === stamp) return { ok: true, client: cached.client };
    if (cached?.client instanceof ApnsClient) cached.client.close();

    const plain = await secrets.readOrNull(this.tenant, council, SECRET.pushNativeCredential(council, transport), row.credential);
    if (!plain) {
      return { ok: false, reason: `The stored ${transport === 'apns' ? 'Apple' : 'Google'} push key cannot be decrypted on this server. Re-enter it, or restore the keyring file.` };
    }

    let client: ApnsClient | FcmClient;
    try {
      if (transport === 'apns') {
        const cfg: ApnsConfig = {
          keyId: String(row.apnsKeyId),
          teamId: String(row.apnsTeamId),
          topic: String(row.apnsTopic),
          privateKeyPem: plain,
          environment: row.apnsEnvironment === 'sandbox' ? 'sandbox' : 'production',
        };
        client = new ApnsClient(cfg, hostOverride('PUSH_APNS_HOST'));
      } else {
        const cfg: FcmConfig = {
          projectId: String(row.fcmProjectId),
          clientEmail: String(row.fcmClientEmail),
          privateKeyPem: plain,
          tokenUri: String(row.fcmTokenUri || FCM_DEFAULT_TOKEN_URI),
        };
        client = new FcmClient(cfg, hostOverride('PUSH_FCM_BASE_URL'));
      }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e).slice(0, 300) };
    }
    this.clients.set(key, { stamp, client });
    return { ok: true, client };
  }

  /**
   * Send one already-sanitised payload to one device token.
   *
   * `payload` has been through `lockScreenPayload`; the transports read five
   * fields off it and can express nothing else. See native-payload.ts.
   */
  async send(council: string, target: {
    transport: NativeTransport; token: string; environment?: string | null;
  }, payload: PushPayload, opts: { ttlSeconds: number; timeoutMs?: number }): Promise<NativeSendOutcome> {
    /*
     * The native transports are the two that reach a phone in somebody's pocket
     * — Apple's APNs and Google's FCM — over the public internet, with a
     * credential the council configured. A device token restored from a
     * production backup addresses exactly the same phone it always did.
     *
     * This gate sits inside `PushService.sendToCustomer`'s gate, which sits
     * inside `deliverOne`'s. Three checks for one outcome looks like belt and
     * braces and is not: each has a caller the other two never see, and the
     * whole design is that a sender nobody remembered to guard is guarded
     * anyway. The channel is named separately from `push` so the withheld
     * ledger can say which transport was stopped.
     *
     * 'failed' rather than 'retry': there is nothing transient here, and a retry
     * would be refused again on a backoff, four times, per device.
     */
    const gate = await outboundGateFor(council, 'push-native', target.token);
    if (!gate.allowed) {
      await recordWithheld(council, gate, { target: target.token, summary: payload?.title ?? '' });
      return { result: 'failed', detail: gate.reason };
    }
    const resolved = await this.resolve(council, target.transport);
    if (!resolved.ok) {
      // Not "failed": there is nothing wrong with the message or the device. The
      // caller turns this into the same `skipped` a resident with no mobile
      // number gets — "we had no way to reach them" — with the reason recorded.
      return { result: 'failed', detail: resolved.reason };
    }
    let outcome: NativeSendOutcome;
    try {
      outcome = resolved.client instanceof ApnsClient
        ? await resolved.client.send(target.token, payload, {
            ttlSeconds: opts.ttlSeconds,
            timeoutMs: opts.timeoutMs,
            environment: target.environment === 'sandbox' ? 'sandbox' : 'production',
          })
        : await resolved.client.send(target.token, payload, { ttlSeconds: opts.ttlSeconds, timeoutMs: opts.timeoutMs });
    } catch (e: any) {
      // Neither client is supposed to throw. If one does, it is still not
      // allowed to lose the resident's other devices.
      outcome = { result: 'retry', detail: `Unexpected error sending to ${target.transport}: ${String(e?.message || e).slice(0, 200)}` };
    }
    await this.record(council, target.transport, outcome);
    return outcome;
  }

  /** Keep the council's own answer to "is this working?" current. Best effort:
   *  a failure to write the diagnostic must never fail the send. */
  private async record(council: string, transport: NativeTransport, outcome: NativeSendOutcome) {
    try {
      if (outcome.result === 'delivered') {
        // Rate-limited to one write every few minutes. A broadcast to a whole
        // local government area is tens of thousands of sends, and an
        // unconditional UPDATE here would be tens of thousands of writes
        // serialised on ONE row — a lock convoy in the middle of the send path,
        // to keep a timestamp that nobody reads to the second.
        await this.tenant.query(council,
          `UPDATE platform.push_credential
              SET last_ok_at = now(), last_error = NULL, last_error_at = NULL
            WHERE transport = $1
              AND (last_ok_at IS NULL OR last_ok_at < now() - interval '5 minutes'
                   OR last_error IS NOT NULL)`,
          [transport]);
      } else if (outcome.result !== 'gone') {
        // 'gone' is about the DEVICE, not the credential — recording it against
        // the council's configuration would make a working set-up look broken
        // every time somebody deletes the app.
        await this.tenant.query(council,
          `UPDATE platform.push_credential SET last_error = $2, last_error_at = now() WHERE transport = $1`,
          [transport, String(outcome.detail || outcome.result).slice(0, 400)]);
      }
    } catch { /* diagnostics are not the send */ }
  }

  /** Let the process exit cleanly, and let a test tear down. */
  onModuleDestroy() {
    for (const { client } of this.clients.values()) if (client instanceof ApnsClient) client.close();
    this.clients.clear();
  }
}

/**
 * A test-only override of Apple's or Google's address.
 *
 * The same shape, and the same rule, as `PUSH_ALLOW_LOOPBACK_ENDPOINT` in
 * push.service.ts: it defaults to unset, a non-loopback http address is refused
 * outright, and a loopback one is only honoured when the loopback flag is also
 * on. That is what lets `db/notificationtest.js` stand up an HTTP/2 server that
 * speaks enough APNs to exercise the real client — which is the only way to test
 * this at all — without leaving a way to redirect a council's push traffic.
 */
function isAllowedTokenUri(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol === 'https:') return true;
  const loopback = u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === 'localhost';
  return u.protocol === 'http:' && loopback && String(process.env.PUSH_ALLOW_LOOPBACK_ENDPOINT || '') === 'true';
}

function hostOverride(name: 'PUSH_APNS_HOST' | 'PUSH_FCM_BASE_URL'): string | undefined {
  const raw = String(process.env[name] || '').trim();
  if (!raw) return undefined;
  let u: URL;
  try { u = new URL(raw); } catch { return undefined; }
  if (u.protocol === 'https:') return raw;
  const loopback = u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === 'localhost';
  if (u.protocol === 'http:' && loopback && String(process.env.PUSH_ALLOW_LOOPBACK_ENDPOINT || '') === 'true') return raw;
  return undefined;
}
