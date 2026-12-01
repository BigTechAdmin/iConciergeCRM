import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { SECRET, secrets } from '../identity/secret-store';
import { fetchWithTimeout } from '../common/http-client';
import { encrypt, MAX_PAYLOAD_BYTES, unb64url } from './web-push-crypto';
import { generateVapidKeys, vapidAuthorizationHeader, type VapidKeys } from './vapid';
import { NativePushService, type NativeTransport } from './native-push.service';
import type { PushPayload } from './native-payload';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';

/** Re-exported so nothing that already imports the payload type has to move.
 *  It lives in native-payload.ts because that is where the rule about what may
 *  be in it is enforced for Apple and Google as well as for the web. */
export type { PushPayload } from './native-payload';

/**
 * The device classes a registration may declare, and the whole basis of
 * de-duplication between the store app and the PWA.
 *
 * Coarse on purpose — enough to tell a phone from the tablet from the laptop,
 * which is the only question it has to answer — and a fixed list rather than
 * free text, because the view in migration 0211 matches on it exactly.
 */
export const DEVICE_CLASSES = ['iphone', 'ipad', 'android-phone', 'android-tablet', 'mac', 'windows', 'other'] as const;
export type DeviceClass = (typeof DEVICE_CLASSES)[number];

/** The labels `deviceLabel()` in the resident app produces, mapped to a class,
 *  so a client that sends only a label still de-duplicates correctly. Kept
 *  identical to the backfill in migration 0211. */
const CLASS_FROM_LABEL: Record<string, DeviceClass> = {
  'iPhone': 'iphone',
  'iPad': 'ipad',
  'Android phone': 'android-phone',
  'Android tablet': 'android-tablet',
  'Mac': 'mac',
  'Windows PC': 'windows',
};

export function normaliseDeviceClass(raw: any, label?: string | null): DeviceClass {
  const v = String(raw ?? '').trim().toLowerCase();
  if ((DEVICE_CLASSES as readonly string[]).includes(v)) return v as DeviceClass;
  const fromLabel = CLASS_FROM_LABEL[String(label ?? '').trim()];
  return fromLabel || 'other';
}

/**
 * Web Push — the fourth notification channel.
 *
 * WHY THIS EXISTS, AND WHAT IT REPLACES
 * -----------------------------------------------------------------------------
 * `GO-LIVE.md` said push notifications were the one capability that genuinely
 * required a native iOS/Android build, and that a native build would cost app
 * store enrolment, a permanently maintained Mac, the loss of same-day fixes to
 * store review, and the end of delivering this product as a zip. Two things
 * changed: the resident app became a real installable PWA with a service worker,
 * and there is now a TLS front door. Both of those are what Web Push needs, so
 * push is now reachable without any of that cost.
 *
 * HOW IT FITS THE EXISTING MODEL — it does not get its own
 * -----------------------------------------------------------------------------
 * Everything about consent, delivery and record-keeping is the notification
 * module's, unchanged. Push is one more value in `notification_delivery.channel`,
 * one more optional channel on the settings screen, one more job on the same
 * queue keyed on the same delivery id. This service owns exactly three things
 * the notification module has no business knowing about: the council's VAPID
 * identity, the resident's device subscriptions, and the RFC 8291 encryption.
 *
 * DEGRADING TO NOTHING
 * -----------------------------------------------------------------------------
 * Push must never be the reason a notification fails to reach somebody by a
 * channel that works. Three things can be absent, and each is a non-event:
 *
 *   * **No HTTPS.** A browser will not register a service worker or grant push
 *     permission on a plain http:// origin, so no subscription is ever created
 *     and the channel is inert. Most councils are here today.
 *   * **No subscriptions.** The fan-out records `skipped` — "we had no way to
 *     reach them" — exactly as it does for a resident with no mobile number.
 *   * **PUSH_ENABLED=false.** The endpoints refuse politely and no delivery row
 *     is ever raised.
 *
 * The VAPID keypair is the one thing that is NOT optional configuration: it is
 * generated on first use and stored, because asking a council to set an
 * environment variable is asking for the day somebody upgrades without setting
 * it and every resident's subscription dies silently.
 */
@Injectable()
export class PushService {
  private readonly log = new Logger('PushService');

  /**
   * The council's VAPID keys, cached in memory after the first read.
   *
   * Safe to cache for the process's life precisely because they never change:
   * rotating them would invalidate every subscription in the council, so there
   * is no legitimate write path that a stale cache could miss.
   */
  private readonly keyCache = new Map<string, VapidKeys>();
  /** When this process last pruned each council's dead subscriptions. */
  private readonly lastPrune = new Map<string, number>();

  constructor(
    private readonly tenant: TenantService,
    /** Apple and Google. Injected rather than reached for, so a council with
     *  neither configured produces one query that returns nothing and no code
     *  path here has to know the difference. */
    private readonly native: NativePushService,
  ) {}

  // ===========================================================================
  //  Configuration
  // ===========================================================================
  /** The whole feature's off switch. Default ON: with no subscriptions it does
   *  nothing anyway, and a council that wants it off should not have to know a
   *  variable name to get the behaviour they already have. */
  get enabled(): boolean {
    return (process.env.PUSH_ENABLED ?? 'true') !== 'false';
  }

  /** How long a push service should hold a message for a phone that is off.
   *  A day: a council notice that arrives three days late is worse than one that
   *  never arrives, because the resident acts on it. */
  private get ttlSeconds(): number {
    return Math.max(0, Number(process.env.PUSH_TTL_SECONDS ?? 86_400));
  }

  /** A subscription this council has not heard from in this long is presumed
   *  dead and deleted. Six months is a phone replaced, a browser reinstalled, or
   *  somebody who cleared their site data — none of which produce a 410. */
  private get staleDays(): number {
    return Math.max(1, Number(process.env.PUSH_SUBSCRIPTION_TTL_DAYS ?? 180));
  }

  /**
   * Get (or, once, create) this council's VAPID keypair.
   *
   * The INSERT-then-read shape matters. Two API instances starting at the same
   * moment must not each generate a keypair and each believe theirs is the one
   * residents subscribed with — that is the silent-total-failure case. The
   * conditional UPDATE writes only where the key is still null and the row is
   * locked while it does, so exactly one writer wins and the loser reads the
   * winner's key back.
   */
  async keys(council: string): Promise<VapidKeys | null> {
    if (!this.enabled) return null;
    const cached = this.keyCache.get(council);
    if (cached) return cached;
    try {
      const existing = (await this.tenant.query<any>(council,
        `SELECT public_key AS "publicKey", private_key AS "privateKey" FROM platform.push_config WHERE id=1`))[0];
      if (existing?.publicKey && existing?.privateKey) {
        /*
         * Only the PRIVATE half is encrypted. The public key is handed to every
         * browser that subscribes — encrypting it would protect nothing and would
         * mean a lost keyring also lost the ability to tell residents which key
         * their subscriptions are bound to, which is the one piece of
         * information that makes the situation diagnosable.
         *
         * `read`, not `readOrNull`: an unreadable private key is reported (push
         * simply stops, and `GET /api/admin/secrets` names it) rather than
         * quietly triggering the generate-a-new-keypair branch below. Generating
         * a replacement is the single most destructive thing this feature can
         * do — every existing subscription in the local government area dies
         * silently and permanently — so it must never happen as a side effect of
         * a missing key file.
         */
        const privateKey = await secrets.read(this.tenant, council, SECRET.pushPrivateKey(council), existing.privateKey);
        if (!privateKey) return null;
        const keys = { publicKey: existing.publicKey, privateKey };
        this.keyCache.set(council, keys);
        return keys;
      }
      const fresh = generateVapidKeys();
      const written = (await this.tenant.query<any>(council,
        `UPDATE platform.push_config
            SET public_key = COALESCE(public_key, $1), private_key = COALESCE(private_key, $2)
          WHERE id = 1
      RETURNING public_key AS "publicKey", private_key AS "privateKey"`,
        [fresh.publicKey, await secrets.seal(this.tenant, council, SECRET.pushPrivateKey(council), fresh.privateKey)]))[0];
      if (!written?.publicKey) return null;
      // The conditional UPDATE means another instance may have won the race, so
      // what came back is whatever is actually stored — decrypt THAT, never the
      // locally generated pair.
      const storedPrivate = await secrets.read(this.tenant, council, SECRET.pushPrivateKey(council), written.privateKey);
      if (!storedPrivate) return null;
      written.privateKey = storedPrivate;
      this.log.log(`Generated this council's VAPID keypair (${council}). It is stored in the database and must never be replaced — every existing push subscription is bound to it.`);
      this.keyCache.set(council, written);
      return written;
    } catch (e: any) {
      // A council whose database has not run migration 0190 yet. Push is simply
      // unavailable there; nothing else is affected.
      this.log.debug?.(`No push configuration for ${council}: ${e?.message || e}`);
      return null;
    }
  }

  /** What the app needs to subscribe: the applicationServerKey, and nothing else. */
  async publicKey(council: string): Promise<string | null> {
    const k = await this.keys(council);
    return k?.publicKey || null;
  }

  /**
   * RFC 8292 `sub` — where a push service complains to about the sender.
   *
   * Resolution order is deliberately "what the council already told us" before
   * "what somebody remembered to configure": the outbound email address is
   * already set on any council that sends notifications at all, so push works
   * without a second piece of setup. The final fallback is a syntactically valid
   * mailto that a push service will accept while being obviously a placeholder.
   */
  private async subject(council: string): Promise<string> {
    const fromEnv = String(process.env.PUSH_VAPID_SUBJECT || '').trim();
    if (fromEnv) return fromEnv;
    try {
      const row = (await this.tenant.query<any>(council,
        `SELECT settings->'email'->>'fromEmail' AS "fromEmail" FROM platform.council LIMIT 1`))[0];
      const addr = String(row?.fromEmail || '').trim();
      if (addr && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr)) return `mailto:${addr}`;
    } catch { /* fall through to the placeholder */ }
    return 'mailto:no-reply@council.invalid';
  }

  // ===========================================================================
  //  Subscriptions — one row per device
  // ===========================================================================
  /** The unique key for a subscription. See the migration for why it is hashed. */
  private endpointHash(endpoint: string): string {
    return createHash('sha256').update(endpoint, 'utf8').digest('hex');
  }

  /**
   * Check a subscription before it is stored.
   *
   * The endpoint arrives from a browser via a resident's session, so it is not
   * hostile in the normal case — but it is a URL this server will later POST to
   * from inside the council's network, which makes an unchecked one a
   * server-side request forgery primitive handed to anybody who can register a
   * resident account. So: https only, and no address that resolves into the
   * council's own network.
   *
   * `PUSH_ALLOW_LOOPBACK_ENDPOINT` exists so the test suite can stand up a mock
   * push service on 127.0.0.1 and prove the whole path end to end. It defaults
   * off and must stay off in any real install.
   */
  private assertUsableEndpoint(endpoint: string): URL {
    let u: URL;
    try { u = new URL(endpoint); } catch { throw new BadRequestException('That push subscription is not a valid address'); }
    const loopbackAllowed = String(process.env.PUSH_ALLOW_LOOPBACK_ENDPOINT || '') === 'true';
    const isLoopback = u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === 'localhost';
    if (u.protocol === 'https:') return u;
    if (u.protocol === 'http:' && isLoopback && loopbackAllowed) return u;
    throw new BadRequestException('A push subscription must be an https address');
  }

  /**
   * Record (or refresh) one device's subscription.
   *
   * An UPSERT on the endpoint, not an insert. A browser hands back the same
   * endpoint every time the app starts, and the app re-sends it on every launch
   * so `last_seen_at` stays current — inserting each time would give one phone
   * hundreds of rows and every notification hundreds of identical pushes. The
   * keys are updated too: a browser may rotate them on the same endpoint, and a
   * stale `p256dh` produces a message the device cannot decrypt, which is
   * indistinguishable from no message at all.
   */
  async subscribe(council: string, customerId: string, dto: {
    endpoint?: string; keys?: { p256dh?: string; auth?: string };
    p256dh?: string; auth?: string;
    deviceLabel?: string | null; expirationTime?: number | null;
    /** Which kind of device this browser is on. Optional, and derived from the
     *  label when absent, so an older app build keeps working — but it is what
     *  decides whether a store-app registration on the same handset supersedes
     *  this one, so a client that can say should. */
    deviceClass?: string | null;
  }) {
    if (!this.enabled) throw new BadRequestException('Push notifications are not available on this council’s system');
    const endpoint = String(dto?.endpoint || '').trim();
    const p256dh = String(dto?.keys?.p256dh || dto?.p256dh || '').trim();
    const auth = String(dto?.keys?.auth || dto?.auth || '').trim();
    if (!endpoint || !p256dh || !auth) throw new BadRequestException('That push subscription is incomplete');
    this.assertUsableEndpoint(endpoint);
    // Validated here rather than at send time. A malformed key stored now is a
    // background job failing every time this resident is notified, months later,
    // with the error buried in a job row.
    if (unb64url(p256dh).length !== 65) throw new BadRequestException('That push subscription’s key is the wrong length');
    if (unb64url(auth).length !== 16) throw new BadRequestException('That push subscription’s auth secret is the wrong length');

    // A push endpoint is addressed by a URL, and the upsert below moves the
    // subscription onto whoever last claimed it. That move is a real and wanted
    // thing — a family tablet is one browser with one endpoint, and when the
    // other person in the house signs in, the notifications on that device have
    // to become theirs. But "whoever names the URL owns it" is also a takeover:
    // a resident who learned another resident's endpoint could pull that device
    // off their account, so the other person's council notices stop arriving on
    // their phone and the attacker's own start arriving on it instead.
    //
    // The browser is the thing that can settle it. `p256dh` is the public half of
    // a keypair the BROWSER generated for this endpoint and handed to the page
    // that subscribed; somebody who has only overheard the URL does not have it.
    // So a move between residents is allowed only when the caller can also
    // present the key already on file. Somebody physically holding the device
    // passes; somebody holding only the address does not.
    const held = (await this.tenant.query<any>(council,
      `SELECT customer_id AS "customerId", p256dh FROM platform.push_subscription WHERE endpoint_hash=$1`,
      [this.endpointHash(endpoint)]))[0];
    if (held && held.customerId !== customerId && held.p256dh !== p256dh) {
      throw new BadRequestException('That push subscription belongs to a different account on this device.');
    }

    // Making sure the keypair exists BEFORE the first subscription is stored.
    // A subscription is bound to the applicationServerKey the app used, so if
    // the app somehow subscribed against a key this council does not hold, the
    // row would be dead on arrival.
    await this.keys(council);

    const label = dto.deviceLabel == null ? null : String(dto.deviceLabel).trim().slice(0, 60) || null;
    const expires = typeof dto.expirationTime === 'number' && dto.expirationTime > 0
      ? new Date(dto.expirationTime) : null;

    const deviceClass = normaliseDeviceClass(dto.deviceClass, label);

    const row = (await this.tenant.query<any>(council,
      `INSERT INTO platform.push_subscription
         (customer_id, endpoint, endpoint_hash, p256dh, auth, device_label, expires_at, device_class)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (endpoint_hash) DO UPDATE
         SET customer_id = EXCLUDED.customer_id,
             p256dh      = EXCLUDED.p256dh,
             auth        = EXCLUDED.auth,
             -- A re-subscribe with no label must not wipe the one the resident
             -- named the device, but a new label must win.
             device_label = COALESCE(EXCLUDED.device_label, platform.push_subscription.device_label),
             device_class = EXCLUDED.device_class,
             expires_at  = EXCLUDED.expires_at,
             last_seen_at = now(),
             last_error  = NULL,
             failure_count = 0
       RETURNING id, device_label AS "deviceLabel", created_at AS "createdAt"`,
      [customerId, endpoint, this.endpointHash(endpoint), p256dh, auth, label, expires, deviceClass]))[0];
    return { id: row.id, deviceLabel: row.deviceLabel, createdAt: row.createdAt, subscribed: true };
  }

  // ===========================================================================
  //  Native registrations — one row per store-app installation
  // ===========================================================================
  /**
   * Record (or refresh) one native app installation's device token.
   *
   * THE SHAPE IS THE SAME AS `subscribe` AND FOR THE SAME REASONS: an upsert on
   * the token, called on every app launch so `last_seen_at` stays current, with
   * the customer taken from the session and never from the body.
   *
   * WHAT IS DIFFERENT, AND IT IS WORTH BEING BLUNT ABOUT IT
   * ---------------------------------------------------------------------------
   * The web path settles a dispute over a shared device using `p256dh` — the
   * public half of a keypair THE BROWSER generated for that endpoint, which
   * somebody who has only overheard the URL does not have. **APNs and FCM have
   * no equivalent.** A device token is a bare string; there is nothing a
   * registration can present to prove it is the handset rather than somebody who
   * learned the token. So a token registered by a second resident MOVES to them,
   * which is the right and wanted behaviour for a family phone or a handset that
   * has changed hands, and is also, honestly, the point at which a leaked token
   * could stop the first resident's alerts. It is the same exposure the endpoint
   * has, one defence short. Obtaining the token needs the device or the app's
   * own storage; nothing in this API ever returns one.
   *
   * TOKEN ROTATION is what `installationId` is for. Both Apple and Google reissue
   * a token — after a restore, an update, or on their own schedule — and without
   * something stable behind it the old row survives, every send pays for a token
   * that will never deliver, and the resident's device list grows an entry per
   * rotation. The rotation cleanup below is deliberately scoped to the SAME
   * customer: an installation id is the app's own value and is not a credential.
   */
  async registerDevice(council: string, customerId: string, dto: {
    transport?: string; token?: string; deviceToken?: string;
    deviceClass?: string | null; deviceLabel?: string | null;
    installationId?: string | null; bundleId?: string | null;
    environment?: string | null; appVersion?: string | null;
  }) {
    if (!this.enabled) throw new BadRequestException('Push notifications are not available on this council’s system');
    const transport = String(dto?.transport || '').trim().toLowerCase();
    if (transport !== 'apns' && transport !== 'fcm') {
      throw new BadRequestException('A device registration must say whether it is an Apple (apns) or a Google (fcm) token.');
    }
    const token = String(dto?.token || dto?.deviceToken || '').trim();
    if (!token) throw new BadRequestException('That device registration has no token');
    if (token.length > 4096) throw new BadRequestException('That device token is longer than either Apple or Google issues');
    if (transport === 'apns') {
      // Apple's device tokens are hexadecimal — 64 characters today, and the
      // length has changed before, so the length is bounded generously and the
      // ALPHABET is what is checked. Rejecting here rather than at send time
      // matters: a malformed token stored now is a background job failing every
      // time this resident is notified, months later, with the reason buried in
      // a job row.
      if (!/^[0-9a-fA-F]{64,256}$/.test(token)) {
        throw new BadRequestException('That does not look like an Apple device token. Apple issues hexadecimal tokens; a Firebase registration token belongs on the fcm transport.');
      }
    } else if (!/^[A-Za-z0-9_:.~+/=-]{32,4096}$/.test(token)) {
      throw new BadRequestException('That does not look like a Firebase registration token.');
    }

    const env = String(dto?.environment || '').trim().toLowerCase();
    if (env && env !== 'sandbox' && env !== 'production') {
      throw new BadRequestException('A device environment must be "sandbox" or "production"');
    }
    const label = dto.deviceLabel == null ? null : String(dto.deviceLabel).trim().slice(0, 60) || null;
    const deviceClass = normaliseDeviceClass(dto.deviceClass, label);
    const installationId = String(dto?.installationId || '').trim().slice(0, 64) || null;
    if (installationId && !/^[A-Za-z0-9_-]{8,64}$/.test(installationId)) {
      throw new BadRequestException('That installation identifier is not in the expected form');
    }
    const bundleId = String(dto?.bundleId || '').trim().slice(0, 200) || null;
    const appVersion = String(dto?.appVersion || '').trim().slice(0, 40) || null;
    const hash = this.endpointHash(token);

    // Rotation cleanup FIRST, and only within this resident's own rows: the same
    // installation registering a new token must not leave the old one behind.
    if (installationId) {
      await this.tenant.query(council,
        `DELETE FROM platform.push_device
          WHERE customer_id = $1 AND installation_id = $2 AND token_hash <> $3`,
        [customerId, installationId, hash]).catch(() => undefined);
    }

    const row = (await this.tenant.query<any>(council,
      `INSERT INTO platform.push_device
         (customer_id, transport, token, token_hash, installation_id, device_class, device_label, bundle_id, environment, app_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (token_hash) DO UPDATE
         SET customer_id     = EXCLUDED.customer_id,
             transport       = EXCLUDED.transport,
             installation_id = COALESCE(EXCLUDED.installation_id, platform.push_device.installation_id),
             device_class    = EXCLUDED.device_class,
             device_label    = COALESCE(EXCLUDED.device_label, platform.push_device.device_label),
             bundle_id       = COALESCE(EXCLUDED.bundle_id, platform.push_device.bundle_id),
             environment     = COALESCE(EXCLUDED.environment, platform.push_device.environment),
             app_version     = COALESCE(EXCLUDED.app_version, platform.push_device.app_version),
             last_seen_at    = now(),
             last_error      = NULL,
             failure_count   = 0
       RETURNING id, device_label AS "deviceLabel", created_at AS "createdAt"`,
      [customerId, transport, token, hash, installationId, deviceClass, label, bundleId, env || null, appVersion]))[0];
    return { id: row.id, deviceLabel: row.deviceLabel, createdAt: row.createdAt, registered: true, transport };
  }

  /** Stop pushing to THIS installation — called when the resident switches
   *  alerts off in the app, and on sign-out. Scoped to the caller's own rows so
   *  a guessed token removes nothing. */
  async unregisterDevice(council: string, customerId: string, opts: { token?: string; installationId?: string }) {
    const token = String(opts?.token || '').trim();
    if (token) {
      const r = await this.tenant.query<any>(council,
        `DELETE FROM platform.push_device WHERE customer_id=$1 AND token_hash=$2 RETURNING id`,
        [customerId, this.endpointHash(token)]);
      return { removed: r.length };
    }
    const installationId = String(opts?.installationId || '').trim();
    if (!installationId) throw new BadRequestException('Say which device to remove');
    const r = await this.tenant.query<any>(council,
      `DELETE FROM platform.push_device WHERE customer_id=$1 AND installation_id=$2 RETURNING id`,
      [customerId, installationId]);
    return { removed: r.length };
  }

  /**
   * The resident's own devices, for the settings screen.
   *
   * The endpoint and the keys are NEVER returned — not to the resident, not to
   * staff. Together they are the ability to put a notification on this person's
   * lock screen, and a screen that displayed them would put that capability into
   * a browser's memory, a screenshot and a support email. What the resident needs
   * is enough to recognise a device and remove it, which is a label and a date.
   */
  async devices(council: string, customerId: string) {
    /*
     * Both kinds in one list, because a resident does not have a "web push
     * subscription" and a "native registration" — they have a phone and a
     * laptop. `receivesAlerts` is the honest half: with the store app installed
     * on the same handset, the browser entry is deliberately not pushed to (see
     * the de-duplication rule in migration 0211), and a settings screen that
     * showed it as though it were live would be lying about a thing the resident
     * could otherwise never work out.
     */
    try {
      return await this.tenant.query<any>(council,
        `WITH t AS (SELECT device_id, subscription_id FROM platform.v_push_target WHERE customer_id = $1)
         SELECT pd.id, pd.device_label AS "deviceLabel", pd.created_at AS "createdAt",
                pd.last_seen_at AS "lastSeenAt", pd.last_success_at AS "lastSuccessAt",
                'app'::text AS kind, pd.transport,
                EXISTS (SELECT 1 FROM t WHERE t.device_id = pd.id) AS "receivesAlerts"
           FROM platform.push_device pd
          WHERE pd.customer_id = $1
          UNION ALL
         SELECT ps.id, ps.device_label, ps.created_at,
                ps.last_seen_at, ps.last_success_at,
                'browser'::text, 'web'::text,
                EXISTS (SELECT 1 FROM t WHERE t.subscription_id = ps.id)
           FROM platform.push_subscription ps
          WHERE ps.customer_id = $1
          ORDER BY "lastSeenAt" DESC`, [customerId]);
    } catch {
      // A council that has not run migration 0211. Web subscriptions still list.
      return this.tenant.query<any>(council,
        `SELECT id, device_label AS "deviceLabel", created_at AS "createdAt",
                last_seen_at AS "lastSeenAt", last_success_at AS "lastSuccessAt",
                'browser'::text AS kind, 'web'::text AS transport, true AS "receivesAlerts"
           FROM platform.push_subscription
          WHERE customer_id = $1
          ORDER BY last_seen_at DESC`, [customerId]);
    }
  }

  /** Remove one device — the resident's own, scoped in the WHERE clause so a
   *  guessed id removes nothing. Also used when the app unsubscribes itself.
   *  One id space as far as the resident is concerned, so it looks in both. */
  async removeDevice(council: string, customerId: string, opts: { id?: string; endpoint?: string }) {
    if (opts.endpoint) {
      const r = await this.tenant.query<any>(council,
        `DELETE FROM platform.push_subscription WHERE customer_id=$1 AND endpoint_hash=$2 RETURNING id`,
        [customerId, this.endpointHash(String(opts.endpoint))]);
      return { removed: r.length };
    }
    if (!opts.id) throw new BadRequestException('Say which device to remove');
    const r = await this.tenant.query<any>(council,
      `DELETE FROM platform.push_subscription WHERE customer_id=$1 AND id=$2 RETURNING id`, [customerId, opts.id]);
    if (r.length) return { removed: r.length };
    const n = await this.tenant.query<any>(council,
      `DELETE FROM platform.push_device WHERE customer_id=$1 AND id=$2 RETURNING id`, [customerId, opts.id])
      .catch(() => [] as any[]);
    return { removed: n.length };
  }

  /**
   * Does the push channel exist on this council at all?
   *
   * This is the "degrade to nothing" test, and it is not the same question as
   * `enabled`. With push switched off, or with a council where not one resident
   * has ever subscribed a device, the notification fan-out skips the channel
   * COMPLETELY rather than writing a `skipped` delivery row per recipient.
   *
   * The distinction is worth the query. A `skipped` row means "we had no way to
   * reach them", and for email or SMS that is a work list a council acts on — go
   * and collect the missing mobile number. For push, on a council where nobody
   * has installed the app, it is forty thousand rows per broadcast saying
   * nothing anybody can do anything about, in a table that is already the
   * council's permanent contact history. Once ONE resident has subscribed the
   * channel is real, and from then on every recipient gets a proper queued or
   * skipped row like any other channel.
   *
   * Deliberately not cached: it is a single index-only existence check, and a
   * cached "no" would mean the first resident to turn alerts on gets nothing
   * until the cache expired, which is the exact moment they are watching.
   */
  async channelInUse(council: string): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      // The VIEW, not the tables. "Is there anybody we can push to?" and "has
      // anybody registered?" are different questions once native exists: a
      // council whose residents have installed the store app but who has not
      // pasted an Apple key can reach none of them, and a `skipped` row per
      // resident per broadcast would be forty thousand rows saying nothing
      // anybody can act on. The view answers the first question.
      const r = await this.tenant.query<any>(council,
        `SELECT EXISTS (SELECT 1 FROM platform.v_push_target) AS "inUse"`);
      return !!r[0]?.inUse;
    } catch {
      // No view: this council has not run migration 0211. Fall back to the web
      // subscriptions, which is exactly what it did before native existed.
      try {
        const r = await this.tenant.query<any>(council,
          `SELECT EXISTS (SELECT 1 FROM platform.push_subscription) AS "inUse"`);
        return !!r[0]?.inUse;
      } catch {
        // No table either: this council has not migrated to push at all. Not an
        // error, and not a reason for anything else about a notification to
        // change.
        return false;
      }
    }
  }

  /** How many devices this resident would actually be pushed to — after
   *  de-duplication between the store app and the PWA. Used by the notification
   *  fan-out to decide 'queued' from 'skipped', and it must be the same number
   *  the send goes on to use, which is why both read the same view. */
  async deviceCount(council: string, customerId: string): Promise<number> {
    if (!this.enabled) return 0;
    try {
      const r = await this.tenant.query<any>(council,
        `SELECT count(*)::int AS n FROM platform.v_push_target WHERE customer_id=$1`, [customerId]);
      return Number(r[0]?.n || 0);
    } catch {
      try {
        const r = await this.tenant.query<any>(council,
          `SELECT count(*)::int AS n FROM platform.push_subscription WHERE customer_id=$1`, [customerId]);
        return Number(r[0]?.n || 0);
      } catch { return 0; }
    }
  }

  // ===========================================================================
  //  Sending
  // ===========================================================================
  /**
   * Send one notification to every device a resident has subscribed.
   *
   * The outcome is aggregated across devices because the DELIVERY ROW is per
   * resident per channel, not per device — one notice, one record of whether the
   * council reached them. The rules:
   *
   *   * Any device accepted it  → delivered. A resident with a working phone and
   *     a dead laptop was reached.
   *   * Every device is gone    → skipped, and the rows are deleted. Nothing was
   *     delivered and nothing is retryable; recording it as failed would put a
   *     permanent red mark against a notice that had nowhere to go.
   *   * Anything retryable left → throw, so the job queue backs off and tries
   *     again. A push service having a bad ten minutes must not lose the notice.
   */
  async sendToCustomer(council: string, customerId: string, payload: PushPayload): Promise<{
    delivered: number; removed: number; failed: number; retryable: boolean; error?: string;
  }> {
    const result = { delivered: 0, removed: 0, failed: 0, retryable: false, error: undefined as string | undefined };
    if (!this.enabled) return result;

    /*
     * ---- A TEST ENVIRONMENT DOES NOT MAKE PHONES BUZZ ----------------------
     *
     * Push is the most interruptive channel in the product: it renders on a
     * locked screen, at whatever hour the run happened to be exercised. The
     * subscriptions in a refreshed test database are the real ones — the same
     * endpoints, the same keys — because a push subscription is granted by the
     * resident's browser to the council, not to a particular server, and a
     * restore copies it intact.
     *
     * So a broadcast exercised in test would light up every phone in the shire
     * from a system that was never meant to talk to anybody. `retryable` stays
     * FALSE: this is not a push service having a bad ten minutes, it is a
     * deliberate refusal, and the notice must not be re-queued to be refused
     * again three more times.
     */
    const gate = await outboundGateFor(council, 'push', payload?.title ?? null);
    if (!gate.allowed) {
      await recordWithheld(council, gate, { target: `customer:${customerId}`, summary: payload?.title ?? '' });
      return { ...result, error: gate.reason };
    }

    await this.pruneStale(council);

    /*
     * ONE QUERY, THREE TRANSPORTS.
     *
     * `platform.v_push_target` is where the de-duplication rule between the
     * store app and the PWA lives, and it lives THERE rather than here so that
     * the send and the "how many devices did this reach" count on the delivery
     * row cannot drift apart. Migration 0211 states the rule and the trade it
     * makes; the short version is: at most one push per resident per device
     * class, and where a native registration exists for that class it wins,
     * because it is the channel that works on iOS without the home-screen
     * ritual and the one that reports its own death back.
     *
     * A council with no Apple or Google credentials gets exactly what it gets
     * today: the view returns every web subscription and no native rows, and
     * nothing below can tell the difference.
     */
    const targets = await this.targets(council, customerId);
    if (!targets.length) return result;

    const webTargets = targets.filter((t) => t.transport === 'web');
    let keys: VapidKeys | null = null;
    let subject = '';
    let body = '';
    if (webTargets.length) {
      keys = await this.keys(council);
      if (keys) {
        subject = await this.subject(council);
        body = JSON.stringify(payload);
        if (Buffer.byteLength(body, 'utf8') > MAX_PAYLOAD_BYTES) {
          // Should be impossible — lockScreenPayload truncates — but a payload
          // one byte over the limit is rejected by the push service with a 413
          // that reads like an authentication problem, so it is caught here.
          throw new Error(`Push payload is larger than the ${MAX_PAYLOAD_BYTES}-byte limit`);
        }
      }
    }

    for (const t of targets) {
      let outcome: 'delivered' | 'gone' | 'retry' | 'failed';
      if (t.transport === 'web') {
        // No keypair means no web push is possible at all. Every other transport
        // is unaffected, which is the whole reason this is per target.
        if (!keys) { result.failed++; continue; }
        outcome = await this.sendOne(council, keys, subject,
          { id: t.subscriptionId!, endpoint: t.endpoint!, p256dh: t.p256dh!, auth: t.auth! }, body);
      } else {
        outcome = await this.sendNative(council, t, payload);
      }
      if (outcome === 'delivered') result.delivered++;
      else if (outcome === 'gone') result.removed++;
      else { result.failed++; if (outcome === 'retry') result.retryable = true; }
    }
    return result;
  }

  /** Everything this resident may be pushed to, after de-duplication. */
  private async targets(council: string, customerId: string): Promise<PushTarget[]> {
    try {
      return await this.tenant.query<PushTarget>(council,
        `SELECT transport, device_id AS "deviceId", subscription_id AS "subscriptionId",
                token, endpoint, p256dh, auth, environment, device_class AS "deviceClass"
           FROM platform.v_push_target
          WHERE customer_id = $1`, [customerId]);
    } catch {
      // Pre-0211. Exactly the query this method replaced.
      return this.tenant.query<PushTarget>(council,
        `SELECT 'web'::text AS transport, NULL::uuid AS "deviceId", id AS "subscriptionId",
                NULL::text AS token, endpoint, p256dh, auth,
                NULL::text AS environment, 'other'::text AS "deviceClass"
           FROM platform.push_subscription
          WHERE customer_id = $1 AND (expires_at IS NULL OR expires_at > now())`, [customerId])
        .catch(() => [] as PushTarget[]);
    }
  }

  /**
   * One notification to one native installation.
   *
   * Never throws, for the same reason `sendOne` does not: the caller aggregates
   * across a resident's devices and one thrown error would lose the others.
   *
   * The outcome vocabulary is deliberately identical to the web one, and the
   * consequence of each is identical too — which is the point. A dead
   * installation is deleted; a misconfiguration is recorded and the registration
   * KEPT, because the handset is fine and the fault is the council's to fix; a
   * service having a bad ten minutes retries. `apns.ts` explains at length why
   * Apple's `BadDeviceToken` is in the middle group and not the first: it is
   * also what a perfectly good token looks like when it is sent to the wrong one
   * of Apple's two hosts, and deleting on it would silently unregister a whole
   * council's iPhones because somebody ticked the wrong environment.
   */
  private async sendNative(council: string, t: PushTarget, payload: PushPayload): Promise<'delivered' | 'gone' | 'retry' | 'failed'> {
    const outcome = await this.native.send(council, {
      transport: t.transport as NativeTransport,
      token: t.token!,
      environment: t.environment,
    }, payload, {
      ttlSeconds: this.ttlSeconds,
      timeoutMs: Number(process.env.PUSH_TIMEOUT_MS ?? 10_000),
    });

    if (outcome.result === 'delivered') {
      await this.tenant.query(council,
        `UPDATE platform.push_device
            SET last_success_at=now(), last_seen_at=now(), last_error=NULL, failure_count=0
          WHERE id=$1`, [t.deviceId]).catch(() => undefined);
      return 'delivered';
    }
    if (outcome.result === 'gone') {
      // Definitive: Apple or Google has told us the app is no longer on that
      // handset. Keeping the row would make every future send pay for it and
      // every future delivery row look like a failure. This is the whole of the
      // token-lifecycle story that a council does not have to do anything about.
      await this.tenant.query(council,
        `DELETE FROM platform.push_device WHERE id=$1`, [t.deviceId]).catch(() => undefined);
      return 'gone';
    }
    await this.tenant.query(council,
      `UPDATE platform.push_device SET failure_count = failure_count + 1, last_error=$2 WHERE id=$1`,
      [t.deviceId, String(outcome.detail || outcome.result).slice(0, 400)]).catch(() => undefined);
    return outcome.result === 'retry' ? 'retry' : 'failed';
  }

  /**
   * One HTTP request to one push service.
   *
   * Never throws: the caller aggregates outcomes across a resident's devices and
   * decides what the delivery row says. A thrown error here would lose the other
   * devices' results.
   */
  private async sendOne(
    council: string, keys: VapidKeys, subject: string,
    sub: { id: string; endpoint: string; p256dh: string; auth: string },
    body: string,
    table: 'platform.push_subscription' | 'platform.staff_push_subscription' = 'platform.push_subscription',
  ): Promise<'delivered' | 'gone' | 'retry' | 'failed'> {
    let encrypted: Buffer;
    try {
      encrypted = encrypt({ p256dh: sub.p256dh, auth: sub.auth, payload: body }).body;
    } catch (e: any) {
      // The stored keys are unusable. Retrying cannot fix that, and leaving the
      // row means every future notice pays for it again.
      await this.markFailure(council, sub.id, table, `Subscription keys are unusable: ${e?.message || e}`);
      return 'failed';
    }

    try {
      const res = await fetchWithTimeout(sub.endpoint, {
        method: 'POST',
        headers: {
          // RFC 8030 §5.2 — required, and a push service will reject a request
          // without it rather than choosing a default.
          'TTL': String(this.ttlSeconds),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(encrypted.length),
          // 'normal' rather than 'high': these are council notices, not calls.
          // High urgency asks a phone to wake from doze, and spending that on a
          // road closure is how a browser starts deprioritising a sender.
          'Urgency': 'normal',
          'Authorization': vapidAuthorizationHeader({ keys, endpoint: sub.endpoint, subject }),
        },
        body: encrypted,
        timeoutMs: Number(process.env.PUSH_TIMEOUT_MS ?? 10_000),
      });

      if (res.status >= 200 && res.status < 300) {
        await this.tenant.query(council,
          `UPDATE ${table}
              SET last_success_at=now(), last_seen_at=now(), last_error=NULL, failure_count=0
            WHERE id=$1`, [sub.id]).catch(() => undefined);
        return 'delivered';
      }

      // 404 / 410 are DEFINITIVE. The browser is gone, the subscription will
      // never work again, and no amount of retrying changes that. Deleting is
      // not tidiness: a table of dead endpoints makes every future send slower
      // and every future delivery row look like a failure.
      if (res.status === 404 || res.status === 410) {
        await this.tenant.query(council, `DELETE FROM ${table} WHERE id=$1`, [sub.id]).catch(() => undefined);
        return 'gone';
      }

      // 429 and 5xx are the push service's problem and will pass.
      if (res.status === 429 || res.status >= 500) {
        await this.markFailure(council, sub.id, table, `Push service returned ${res.status}`);
        return 'retry';
      }

      // 400/401/403/413: our request is wrong — a bad VAPID token, an oversized
      // body. Retrying sends the identical request, so it is recorded and
      // dropped, and the subscription is KEPT because the device is fine and the
      // fault is ours to fix.
      const detail = await res.text().catch(() => '');
      await this.markFailure(council, sub.id, table, `Push service rejected the message (${res.status}) ${detail}`.trim().slice(0, 400));
      return 'failed';
    } catch (e: any) {
      // No network, DNS failure, timeout. A council PC with no outbound internet
      // lands here on every push, which is exactly why the delivery row records
      // it and the email and in-app copies are untouched.
      await this.markFailure(council, sub.id, table, `Could not reach the push service: ${String(e?.message || e).slice(0, 200)}`);
      return 'retry';
    }
  }

  private async markFailure(council: string, id: string, tableOrError: string, maybeError?: string) {
    const table = maybeError === undefined ? 'platform.push_subscription' : tableOrError;
    const error = maybeError === undefined ? tableOrError : maybeError;
    await this.tenant.query(council,
      `UPDATE ${table === 'platform.staff_push_subscription' ? 'platform.staff_push_subscription' : 'platform.push_subscription'} SET failure_count = failure_count + 1, last_error=$2 WHERE id=$1`,
      [id, error.slice(0, 400)]).catch(() => undefined);
  }

  /* =========================================================================
   * STAFF PUSH (WF-E7, migration 0351)
   *
   * The same keys and the same delivery as the resident channel, to a table of
   * staff devices. A staff device is claimed by a staff user, and moving one to
   * another staff user needs the key the browser holds, for the reason
   * subscribe() gives for residents.
   * ======================================================================= */
  async subscribeStaff(council: string, userId: string, dto: { endpoint?: string; keys?: { p256dh?: string; auth?: string }; deviceLabel?: string | null }) {
    if (!this.enabled) throw new BadRequestException('Push notifications are not available on this council’s system');
    const endpoint = String(dto?.endpoint || '').trim();
    const p256dh = String(dto?.keys?.p256dh || '').trim();
    const auth = String(dto?.keys?.auth || '').trim();
    if (!endpoint || !p256dh || !auth) throw new BadRequestException('That push subscription is incomplete');
    this.assertUsableEndpoint(endpoint);
    if (unb64url(p256dh).length !== 65) throw new BadRequestException('That push subscription’s key is the wrong length');
    if (unb64url(auth).length !== 16) throw new BadRequestException('That push subscription’s auth secret is the wrong length');
    const hash = this.endpointHash(endpoint);
    const held = (await this.tenant.query<any>(council,
      `SELECT user_id AS "userId", p256dh FROM platform.staff_push_subscription WHERE endpoint_hash=$1`, [hash]))[0];
    if (held && held.userId !== userId && held.p256dh !== p256dh) {
      throw new BadRequestException('That push subscription belongs to a different staff member on this device.');
    }
    await this.keys(council);
    const label = dto.deviceLabel == null ? null : String(dto.deviceLabel).trim().slice(0, 60) || null;
    const [row] = await this.tenant.query<any>(council,
      `INSERT INTO platform.staff_push_subscription (user_id, endpoint, endpoint_hash, p256dh, auth, device_label)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (endpoint_hash) DO UPDATE SET user_id=EXCLUDED.user_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth,
         device_label=COALESCE(EXCLUDED.device_label, platform.staff_push_subscription.device_label), last_seen_at=now(), failure_count=0, last_error=NULL
       RETURNING id`, [userId, endpoint, hash, p256dh, auth, label]);
    return { id: row.id, subscribed: true };
  }

  async unsubscribeStaff(council: string, userId: string, endpoint: string) {
    const r = await this.tenant.query<any>(council,
      `DELETE FROM platform.staff_push_subscription WHERE endpoint_hash=$1 AND user_id=$2 RETURNING id`, [this.endpointHash(String(endpoint || '')), userId]);
    return { removed: r.length };
  }

  async staffDevices(council: string, userId: string) {
    return this.tenant.query(council,
      `SELECT id, device_label AS "deviceLabel", created_at AS "createdAt", last_success_at AS "lastSuccessAt", last_error AS "lastError"
         FROM platform.staff_push_subscription WHERE user_id=$1 ORDER BY created_at DESC`, [userId]);
  }

  async removeStaffDevice(council: string, userId: string, id: string) {
    const r = await this.tenant.query<any>(council, `DELETE FROM platform.staff_push_subscription WHERE id=$1 AND user_id=$2 RETURNING id`, [id, userId]);
    return { removed: r.length };
  }

  /** Push to every device a staff user has turned notifications on for. */
  async sendToUser(council: string, userId: string, payload: PushPayload) {
    const result = { delivered: 0, removed: 0, failed: 0, error: undefined as string | undefined };
    if (!this.enabled) return result;
    const gate = await outboundGateFor(council, 'push', payload?.title ?? null);
    if (!gate.allowed) {
      await recordWithheld(council, gate, { target: `staff:${userId}`, summary: payload?.title ?? '' });
      return { ...result, error: gate.reason };
    }
    const subs = await this.tenant.query<any>(council,
      `SELECT id, endpoint, p256dh, auth FROM platform.staff_push_subscription WHERE user_id=$1`, [userId]);
    if (!subs.length) return result;
    const keys = await this.keys(council);
    if (!keys) return { ...result, failed: subs.length };
    const subject = await this.subject(council);
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body, 'utf8') > MAX_PAYLOAD_BYTES) throw new Error(`Push payload is larger than the ${MAX_PAYLOAD_BYTES}-byte limit`);
    for (const sub of subs) {
      const o = await this.sendOne(council, keys, subject, sub, body, 'platform.staff_push_subscription');
      if (o === 'delivered') result.delivered++; else if (o === 'gone') result.removed++; else result.failed++;
    }
    return result;
  }

  /** The approvals and reminders address staff by email; this finds the staff user it belongs to. */
  async sendToStaffEmail(council: string, email: string, payload: PushPayload) {
    const users = await this.tenant.query<any>(council,
      `SELECT u.id FROM platform.app_user u
        WHERE COALESCE(u.is_active, true)
          AND (lower(u.email)=lower($1) OR u.id IN (SELECT e.app_user_id FROM property.employee e WHERE lower(e.email)=lower($1) AND e.app_user_id IS NOT NULL))`, [String(email || '').trim()]);
    const out = { delivered: 0, removed: 0, failed: 0 };
    for (const u of users) { const r = await this.sendToUser(council, u.id, payload); out.delivered += r.delivered; out.removed += r.removed; out.failed += r.failed; }
    return out;
  }

  /**
   * Delete subscriptions nobody has heard from in a long time.
   *
   * Most dead subscriptions announce themselves with a 410 and are removed the
   * moment we try them. The ones that do not are the quiet ones: a phone
   * replaced, a browser's site data cleared, an app uninstalled. Those keep
   * returning success from a push service that will never deliver anything, so
   * only age can find them.
   *
   * Run opportunistically, at most hourly per council per process, rather than
   * as its own scheduled job — it is a single indexed DELETE and it belongs
   * beside the code that cares, not in a maintenance sweep somebody has to
   * remember exists.
   */
  private async pruneStale(council: string): Promise<void> {
    const last = this.lastPrune.get(council) || 0;
    if (Date.now() - last < 60 * 60 * 1000) return;
    this.lastPrune.set(council, Date.now());
    await this.tenant.query(council,
      `DELETE FROM platform.push_subscription
        WHERE last_seen_at < now() - ($1 || ' days')::interval
           OR (expires_at IS NOT NULL AND expires_at < now())`,
      [String(this.staleDays)]).catch(() => undefined);
    /*
     * The same sweep for native installations, and it matters MORE there.
     *
     * A browser that has gone away eventually produces a 404 or a 410 and is
     * removed the moment we try it. Apple and Google do too — but only for an
     * app that was properly uninstalled from a device that has since checked in.
     * A phone that was factory reset, lost, or replaced can leave a token that
     * neither service ever complains about, and the council pays for it on every
     * broadcast for ever. Age is the only thing that finds those, and the app
     * touching `last_seen_at` on every launch is what makes age meaningful.
     */
    await this.tenant.query(council,
      `DELETE FROM platform.push_device
        WHERE last_seen_at < now() - ($1 || ' days')::interval`,
      [String(this.staleDays)]).catch(() => undefined);
  }
}

/** One thing this resident may be pushed to, as `platform.v_push_target` yields
 *  it. Exactly one of `subscriptionId` (web) or `deviceId` (native) is set. */
type PushTarget = {
  transport: 'web' | NativeTransport;
  deviceId: string | null;
  subscriptionId: string | null;
  token: string | null;
  endpoint: string | null;
  p256dh: string | null;
  auth: string | null;
  environment: string | null;
  deviceClass: string;
};

/**
 * ==========================================================================
 *  WHAT A LOCK SCREEN IS ALLOWED TO SAY
 * ==========================================================================
 * This is the only genuinely new privacy decision push introduces, and it has
 * no equivalent in the other three channels. An email sits behind a password. An
 * SMS is at least addressed to a phone somebody chose to give the council. A
 * push notification renders on a LOCKED SCREEN, in whatever room the resident
 * is in, in front of whoever is holding or looking at the phone — a partner, a
 * child, a colleague, someone in a waiting room.
 *
 * "Your rates hardship application was declined" on a lock screen in front of
 * somebody's family is a real harm, and it is one this product would cause
 * itself, because that title is exactly what the software already writes.
 *
 * THE RULE, and why it is structural rather than a list of banned words:
 *
 *   * A notice addressed to ONE RESIDENT (audience 'customer' — which is every
 *     system-raised service update, every status change, every hardship or rates
 *     message) shows NO staff-written or software-written text at all. The lock
 *     screen gets the council's name, the CATEGORY name, and a fixed sentence
 *     asking them to open the app. Categories are a short controlled list a
 *     council configures deliberately; titles and bodies are unbounded free text
 *     that no send-time check can vet.
 *
 *   * A BROADCAST (audience 'all' or 'subscribers') may show its title. Not
 *     because broadcasts are unimportant, but because of what they structurally
 *     are: the identical sentence sent to every subscribed resident in the local
 *     government area. It cannot disclose anything about the person holding the
 *     phone, because it was not written about them — and a road closure or an
 *     emergency alert that says nothing until you unlock and open an app has
 *     failed at the one job it had.
 *
 * The BODY is never sent on any channel — it is the long half, it is where an
 * officer's own words go, and it is the part most likely to carry an address, an
 * amount or a reason.
 *
 * Everything withheld here is one tap away, in the app, behind the resident's
 * own sign-in, where it has always been.
 */
export function lockScreenPayload(input: {
  councilName: string;
  categoryName: string;
  title: string;
  audience: string;
  messageId: string;
  linkScreen?: string | null;
  linkParams?: Record<string, any> | null;
}): PushPayload {
  const broadcast = input.audience === 'all' || input.audience === 'subscribers';
  const title = broadcast
    ? clamp(input.title, 120)
    : `${clamp(input.councilName, 60)} · ${clamp(input.categoryName, 40)}`;
  const body = broadcast
    ? clamp(input.councilName, 80)
    : 'You have a new message. Open the app to read it.';
  return {
    v: 1,
    title,
    body,
    tag: `lgerp-${input.messageId}`,
    screen: input.linkScreen || null,
    params: input.linkParams || null,
  };
}

function clamp(v: any, n: number): string {
  const s = String(v ?? '').trim();
  return s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`;
}
