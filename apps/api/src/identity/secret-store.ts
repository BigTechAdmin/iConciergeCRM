import { Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { TenantService } from '../database/tenant.service';
import { SecretRef, SecretUnavailableError, SecretVault, vault } from './secret-vault';

/* =============================================================================
 * The five stored secrets, and the one-way door they go through on upgrade.
 *
 * secret-vault.ts is pure cryptography and knows nothing about this database.
 * This file is the other half: WHICH values are secrets, WHERE each one lives,
 * and how an existing council's plaintext becomes ciphertext exactly once.
 *
 * WHY THIS IS A PLAIN SINGLETON AND NOT A NEST PROVIDER
 * -----------------------------------------------------------------------------
 * Five modules need it — auth/identity, email, push, service requests and the
 * administration screen — and three of them sit at different depths of a module
 * graph that is already carefully arranged to stay acyclic (PortalModule →
 * NotificationsModule → PushModule; see push-portal.module.ts for the full
 * story). Injecting a new provider into all five means either a @Global module
 * or a forwardRef, and a forwardRef added for a cross-cutting helper is the sort
 * of cleverness that reads as an accident later. This holds no per-request
 * state, needs no lifecycle and takes the TenantService as an argument, so a
 * module-level singleton is honestly the right shape rather than a shortcut.
 *
 * THE MIGRATION, AND WHY THERE IS NO AMBIGUOUS WINDOW
 * -----------------------------------------------------------------------------
 * A SQL migration cannot do this: the encryption key is deliberately not in the
 * database, so `0195` can only create the marker table. The conversion has to
 * happen in the application, and the requirement is that no read ever sees a
 * database where some of these five are sealed and some are not.
 *
 * So the sweep is not a boot-time job — a boot job cannot enumerate councils on
 * a template-mode install, and it would race a request that arrives while it
 * runs. Instead, EVERY read and EVERY write of any of the five calls
 * `ensureMigrated` first. The first one to arrive for a given council takes a
 * PostgreSQL advisory lock, converts all five inside ONE transaction, stamps
 * `platform.secret_state.migrated_at`, and commits. Everything else — in this
 * process or another instance — blocks on that lock and then finds the work
 * done. There is no moment at which a caller can observe a half-converted
 * database, because the only way to observe one is through this file.
 *
 * Afterwards the reader is STRICT: a value that is not in envelope form is an
 * error, not a fallback. That is what makes the door one-way. A "if it doesn't
 * look encrypted, use it as-is" fallback would have been three lines and would
 * have meant a single stray `UPDATE … SET api_key='sk-...'` silently reverting a
 * council to plaintext forever, with nothing to notice it.
 * ===========================================================================*/

const log = new Logger('SecretStore');

/** The advisory-lock key for the conversion. A fixed 64-bit constant so every
 *  instance takes the same lock; the value itself is arbitrary. */
const MIGRATE_LOCK = 8_314_552_190_012_001n;

/**
 * One protected value. `select` yields every row that has one; `update` writes
 * one back. Both take a transaction client, because the whole sweep is one
 * transaction.
 *
 * `column` is part of the AAD, so it is a STABLE IDENTITY, not a database
 * column name that may be refactored. `email.pass` and `email.clientSecret` are
 * two keys inside one JSONB blob and are named accordingly.
 */
interface SecretSlot {
  key: string;
  label: string;
  table: string;
  column: string;
  select(c: PoolClient): Promise<Array<{ rowKey: string; value: string | null }>>;
  update(c: PoolClient, rowKey: string, value: string): Promise<void>;
}

/**
 * A JSONB key inside `platform.council.settings->'email'`.
 *
 * The email credentials are not columns — they are two keys in a settings blob
 * that half the product reads. Writing them needs `jsonb_set` on exactly that
 * key so nothing else in the blob is touched, which is the same rule
 * EmailService.updateConfig already follows for a different reason.
 */
function emailSlot(key: 'pass' | 'clientSecret', label: string): SecretSlot {
  return {
    key: `email.${key}`,
    label,
    table: 'platform.council',
    column: `email.${key}`,
    async select(c) {
      const r = await c.query(`SELECT id::text AS "rowKey", settings->'email'->>'${key}' AS value FROM platform.council`);
      return r.rows.filter((x: any) => x.value != null && x.value !== '');
    },
    async update(c, rowKey, value) {
      await c.query(
        `UPDATE platform.council
            SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{email,${key}}', to_jsonb($2::text), true)
          WHERE id = $1::uuid`, [rowKey, value]);
    },
  };
}

/**
 * The payment gateway credential, keyed by the gateway's own code.
 *
 * Not `keyedSlot` below, for one reason that matters: `code` is a `citext`, so
 * 'PayWay' and 'PAYWAY' are the same row but are NOT the same string, and the
 * row key goes into the AAD. A credential sealed under 'PayWay' and looked up
 * under 'PAYWAY' would fail to open and a council's card payments would stop
 * with a decryption error. So the key is normalised to upper case on both sides
 * — here and in `SECRET.paymentGatewaySecret` — and the two must stay in step.
 *
 * Binding the gateway's code into the AAD also means a credential copied from
 * the BPOINT row into the PayWay row fails to open rather than quietly
 * presenting one bank's credential to another.
 */
function gatewaySecretSlot(): SecretSlot {
  return {
    key: 'payments.gatewaySecret',
    label: 'payment gateway credential',
    table: 'property.payment_gateway',
    column: 'api_secret',
    async select(c) {
      const r = await c.query(
        `SELECT upper(code::text) AS "rowKey", api_secret AS value
           FROM property.payment_gateway
          WHERE api_secret IS NOT NULL AND api_secret <> ''`);
      return r.rows;
    },
    async update(c, rowKey, value) {
      await c.query(
        `UPDATE property.payment_gateway SET api_secret = $2 WHERE upper(code::text) = $1`,
        [rowKey, value]);
    },
  };
}

function singletonSlot(key: string, label: string, table: string, column: string): SecretSlot {
  return {
    key, label, table, column,
    async select(c) {
      const r = await c.query(`SELECT id::text AS "rowKey", ${column} AS value FROM ${table} WHERE id = 1`);
      return r.rows.filter((x: any) => x.value != null && x.value !== '');
    },
    async update(c, rowKey, value) {
      await c.query(`UPDATE ${table} SET ${column} = $2 WHERE id = $1::int`, [Number(rowKey), value]);
    },
  };
}

/**
 * A table whose rows are identified by something other than `id = 1`.
 *
 * `platform.push_credential` holds one row per transport ('apns', 'fcm') and the
 * transport name IS the row key — so the AAD binds Apple's key to the Apple row.
 * Moving a ciphertext from the FCM row into the APNs row fails to open rather
 * than silently authenticating this council as somebody else.
 */
function keyedSlot(key: string, label: string, table: string, column: string, keyColumn: string): SecretSlot {
  return {
    key, label, table, column,
    async select(c) {
      const r = await c.query(`SELECT ${keyColumn}::text AS "rowKey", ${column} AS value FROM ${table}`);
      return r.rows.filter((x: any) => x.value != null && x.value !== '');
    },
    async update(c, rowKey, value) {
      await c.query(`UPDATE ${table} SET ${column} = $2 WHERE ${keyColumn} = $1`, [rowKey, value]);
    },
  };
}

/** The resident equivalent of `userSlot`. Same shape, different table: a
 *  resident's second-factor seed lives on `property.portal_account`, because a
 *  resident is not a staff user and never becomes one. */
function portalSlot(key: string, label: string, column: string): SecretSlot {
  return {
    key, label, table: 'property.portal_account', column,
    async select(c) {
      const r = await c.query(`SELECT id::text AS "rowKey", ${column} AS value FROM property.portal_account WHERE ${column} IS NOT NULL AND ${column} <> ''`);
      return r.rows;
    },
    async update(c, rowKey, value) {
      await c.query(`UPDATE property.portal_account SET ${column} = $2 WHERE id = $1::uuid`, [rowKey, value]);
    },
  };
}

function userSlot(key: string, label: string, column: string): SecretSlot {
  return {
    key, label, table: 'platform.app_user', column,
    async select(c) {
      // Scoped to rows that actually hold one, so a council with no MFA at all
      // writes nothing and files no audit rows.
      const r = await c.query(`SELECT id::text AS "rowKey", ${column} AS value FROM platform.app_user WHERE ${column} IS NOT NULL AND ${column} <> ''`);
      return r.rows;
    },
    async update(c, rowKey, value) {
      await c.query(`UPDATE platform.app_user SET ${column} = $2 WHERE id = $1::uuid`, [rowKey, value]);
    },
  };
}

/**
 * Every protected value in the system, in one list.
 *
 * The list is the point: the migration, the rotation and the health report all
 * iterate it, so a sixth secret added later is protected by all three the moment
 * it is added here. The alternative — three hand-kept lists — is how the fifth
 * one gets missed.
 */
export const SECRET_SLOTS: SecretSlot[] = [
  singletonSlot('sso.clientSecret', 'single sign-on client secret', 'platform.sso_config', 'client_secret'),
  singletonSlot('push.privateKey', 'Web Push (VAPID) private key', 'platform.push_config', 'private_key'),
  // The Apple .p8 and the Google service-account key, one row each, sealed the
  // same way and reported by the same administration screen. A council that has
  // configured neither has two rows holding nothing, which `select` filters out,
  // so the report says "not stored" rather than "unreadable".
  keyedSlot('push.nativeCredential', 'Apple/Google push credential', 'platform.push_credential', 'credential', 'transport'),
  singletonSlot('ai.apiKey', 'AI provider key', 'property.sr_ai_config', 'api_key'),
  /* The identity provider's credential. Sealed like the rest: a council that
     has bought DVS access through a reseller is holding a key that lets the
     holder ask Transport for NSW about a named person. */
  singletonSlot('parking.identitySecret', 'identity provider credential', 'property.parking_identity_config', 'api_secret'),
  /* The Australian Business Register's GUID (0464). It reads public data, but
     every lookup made with it is made in the council's name. */
  singletonSlot('abr.guid', 'ABN Lookup GUID', 'property.abr_config', 'guid'),
  userSlot('mfa.secret', 'staff second-factor seed', 'mfa_secret'),
  userSlot('mfa.pendingSecret', 'second-factor seed part-way through enrolment', 'mfa_pending_secret'),
  portalSlot('portalMfa.secret', 'resident second-factor seed', 'mfa_secret'),
  portalSlot('portalMfa.pendingSecret', 'resident second-factor seed part-way through enrolment', 'mfa_pending_secret'),
  emailSlot('pass', 'outgoing mail password'),
  emailSlot('clientSecret', 'Microsoft Graph client secret'),
  /* The worst one to lose, and the last one to be protected. Until migration
     0307 the payment gateway's credential sat as plaintext in a jsonb column —
     the only major secret in this product that a stolen database backup handed
     over intact, and the only one that lets whoever has it take money from
     residents' cards through the council's own merchant facility. */
  gatewaySecretSlot(),
  /* The council's own web server's key for starting an embedded payment. It
     cannot read anything and cannot take money by itself, but it can create a
     payment request in the council's name, which is enough to put a convincing
     payment frame on a page. Migration 0308. */
  singletonSlot('payments.embedApiKey', 'embedded payment API key', 'property.payment_embed_config', 'api_key'),
  /* The secret Payble signs its webhooks with (0333). Whoever has it can post
     payments onto rates accounts that were never made. */
  singletonSlot('payments.paybleWebhookSecret', 'Payble webhook secret', 'property.payble_config', 'webhook_secret'),
  /* The contact centre (CRM-01): the platform API client's secret, and the
     secret its call events are signed with. */
  singletonSlot('cc.clientSecret', 'contact centre API client secret', 'property.cc_config', 'client_secret'),
  singletonSlot('cc.webhookSecret', 'contact centre event signing secret', 'property.cc_config', 'webhook_secret'),
  singletonSlot('cm.secret', 'Content Manager Service API credential', 'platform.cm_connector_config', 'secret'),
  keyedSlot('webhook.secret', 'outbound webhook signing secret', 'property.webhook_subscription', 'secret', 'id'),
  /* Bing Mail, EftSure and Credit Sense API keys (0501), one row each. Bing's
     lets the holder send post in the council's name; the other two read bank
     account verifications. */
  keyedSlot('vendor.apiKey', 'Bing Mail, EftSure or Credit Sense API key', 'property.vendor_integration', 'api_key', 'code'),
];

/** The four stable identities used at the call sites, so a typo in a table or
 *  column name cannot silently produce an AAD that will never verify again. */
export const SECRET = {
  ssoClientSecret: (council: string): SecretRef => ({ council, table: 'platform.sso_config', column: 'client_secret', rowKey: '1' }),
  pushPrivateKey: (council: string): SecretRef => ({ council, table: 'platform.push_config', column: 'private_key', rowKey: '1' }),
  /** `transport` is 'apns' or 'fcm', and it is the row key — see keyedSlot. */
  pushNativeCredential: (council: string, transport: string): SecretRef => ({ council, table: 'platform.push_credential', column: 'credential', rowKey: transport }),
  aiApiKey: (council: string): SecretRef => ({ council, table: 'property.sr_ai_config', column: 'api_key', rowKey: '1' }),
  /* The council's identity provider credential. It cannot take money, but it
     can ask an issuing authority about a named person, which is the other
     thing in this product worth stealing. */
  parkingIdentitySecret: (council: string): SecretRef => ({ council, table: 'property.parking_identity_config', column: 'api_secret', rowKey: '1' }),
  abrGuid: (council: string): SecretRef => ({ council, table: 'property.abr_config', column: 'guid', rowKey: '1' }),
  /** `code` is bingmail, eftsure or creditsense, and it is the row key. */
  vendorApiKey: (council: string, code: string): SecretRef => ({ council, table: 'property.vendor_integration', column: 'api_key', rowKey: String(code || '').toLowerCase() }),
  mfaSecret: (council: string, userId: string): SecretRef => ({ council, table: 'platform.app_user', column: 'mfa_secret', rowKey: userId }),
  mfaPendingSecret: (council: string, userId: string): SecretRef => ({ council, table: 'platform.app_user', column: 'mfa_pending_secret', rowKey: userId }),
  /* The resident pair. A DIFFERENT table in the AAD, which is the point of the
     reference carrying one: a seed moved from a staff row into a resident row,
     or the other way, fails to open rather than quietly authenticating the
     wrong person. */
  portalMfaSecret: (council: string, accountId: string): SecretRef => ({ council, table: 'property.portal_account', column: 'mfa_secret', rowKey: accountId }),
  portalMfaPendingSecret: (council: string, accountId: string): SecretRef => ({ council, table: 'property.portal_account', column: 'mfa_pending_secret', rowKey: accountId }),
  emailPassword: (council: string, councilRowId: string): SecretRef => ({ council, table: 'platform.council', column: 'email.pass', rowKey: councilRowId }),
  emailClientSecret: (council: string, councilRowId: string): SecretRef => ({ council, table: 'platform.council', column: 'email.clientSecret', rowKey: councilRowId }),
  /** `code` is the row key, UPPER CASED — see gatewaySecretSlot for why that
   *  normalisation is load-bearing rather than tidiness. */
  paymentGatewaySecret: (council: string, code: string): SecretRef => ({
    council, table: 'property.payment_gateway', column: 'api_secret',
    rowKey: String(code || '').toUpperCase(),
  }),
  paymentEmbedApiKey: (council: string): SecretRef => ({
    council, table: 'property.payment_embed_config', column: 'api_key', rowKey: '1',
  }),
  paybleWebhookSecret: (council: string): SecretRef => ({
    council, table: 'property.payble_config', column: 'webhook_secret', rowKey: '1',
  }),
};

export class SecretStore {
  /**
   * Councils whose conversion is known to be done, or in flight.
   *
   * The PROMISE is memoised rather than a boolean, so a hundred concurrent
   * first requests await one sweep instead of a hundred racing to take the same
   * advisory lock. A rejected promise is dropped so the next caller retries — a
   * transient database error must not poison the process for its lifetime.
   */
  private readonly migrated = new Map<string, Promise<'done' | 'legacy'>>();

  constructor(private readonly v: SecretVault = vault) {}

  private key(council: string) { return String(council || '').toUpperCase(); }

  /**
   * Run (or wait for) the one-time conversion for this council.
   *
   * Returns 'legacy' when the database has not run migration 0195 yet. That is
   * NOT the same as an ambiguous window: it is a whole database on the previous
   * schema, where every one of the five is plaintext and none is sealed, and the
   * product must still sign people in — an upgrade that stalls between migrate
   * and start must not lock a council out of their own system. It is logged once
   * and clears itself the moment migrations are run.
   */
  async ensureMigrated(tenant: TenantService, council: string): Promise<'done' | 'legacy'> {
    const k = this.key(council);
    const existing = this.migrated.get(k);
    if (existing) return existing;
    const run = this.runMigration(tenant, council)
      // 'legacy' is deliberately NOT memoised. It means "migration 0195 has not
      // been run here yet", which is a state that ends the moment somebody runs
      // it — and remembering it for the life of the process would leave a
      // council in plaintext until the next restart, for no reason.
      .then((r) => { if (r === 'legacy') this.migrated.delete(k); return r; })
      .catch((e) => { this.migrated.delete(k); throw e; });
    this.migrated.set(k, run);
    return run;
  }

  /** So the "you have not migrated" warning is said once per council per
   *  process rather than once per secret read. */
  private readonly warnedLegacy = new Set<string>();

  private async runMigration(tenant: TenantService, council: string): Promise<'done' | 'legacy'> {
    // Is the marker table there at all?
    const present = await tenant.query<any>(council,
      `SELECT to_regclass('platform.secret_state') IS NOT NULL AS present`).catch(() => [{ present: false }]);
    if (!present[0]?.present) {
      if (!this.warnedLegacy.has(this.key(council))) {
        this.warnedLegacy.add(this.key(council));
        log.warn(`${council}: migration 0195 has not been run, so the mail password, single sign-on secret, AI key, push key and second-factor seeds are still stored in clear text. Run "node db/run.js migrate".`);
      }
      return 'legacy';
    }
    this.warnedLegacy.delete(this.key(council));

    return tenant.withUser<'done' | 'legacy'>(council, null, async (c) => {
      // One writer at a time, across every instance. Held for the transaction
      // only; a crash releases it with the connection.
      await c.query('SELECT pg_advisory_xact_lock($1)', [MIGRATE_LOCK.toString()]);
      const state = (await c.query(`SELECT migrated_at, key_id FROM platform.secret_state WHERE id=1 FOR UPDATE`)).rows[0];
      if (state?.migrated_at) return 'done';

      let converted = 0;
      for (const slot of SECRET_SLOTS) {
        let rows: Array<{ rowKey: string; value: string | null }>;
        try {
          rows = await slot.select(c);
        } catch (e: any) {
          // A table this council's schema does not have (an old database, or a
          // module never installed). Skip it — there is nothing to protect.
          log.debug?.(`${council}: no ${slot.table} to convert (${e?.message || e}).`);
          continue;
        }
        for (const row of rows) {
          if (!row.value || SecretVault.isSealed(row.value)) continue;
          const ref: SecretRef = { council, table: slot.table, column: slot.column, rowKey: row.rowKey };
          await slot.update(c, row.rowKey, this.v.seal(row.value, ref));
          converted++;
        }
      }
      await c.query(`UPDATE platform.secret_state SET migrated_at=now(), key_id=$1 WHERE id=1`, [this.v.activeKeyId()]);
      if (converted) {
        log.log(`${council}: ${converted} stored secret${converted === 1 ? '' : 's'} encrypted at rest under key ${this.v.activeKeyId()}.`);
      }
      return 'done';
    });
  }

  // ---- The call-site API -----------------------------------------------------

  /**
   * Turn a stored column value into its plaintext.
   *
   * Returns null for "there isn't one", and THROWS SecretUnavailableError for
   * "there is one and it cannot be read". Callers must not conflate the two —
   * see `readOrNull` for the ones whose right answer really is "then behave as
   * if it were not configured", and note that MfaService deliberately does not
   * use it.
   */
  async read(tenant: TenantService, council: string, ref: SecretRef, stored: string | null | undefined): Promise<string | null> {
    if (stored == null || stored === '') return null;
    const mode = await this.ensureMigrated(tenant, council);
    // Pre-0195 database: the value is plaintext because nothing has converted it
    // yet, and refusing to read it would break sign-in on a half-finished
    // upgrade. Once the marker exists this branch is unreachable.
    if (mode === 'legacy') return stored;
    return this.v.open(stored, ref);
  }

  /** `read`, but an unreadable secret is reported as absent. Only for the values
   *  whose absence is a designed, safe state (mail, SSO secret, AI key). */
  async readOrNull(tenant: TenantService, council: string, ref: SecretRef, stored: string | null | undefined): Promise<string | null> {
    try {
      return await this.read(tenant, council, ref, stored);
    } catch (e) {
      if (e instanceof SecretUnavailableError) {
        /* ONE DATABASE, TWO COUNCIL CODES (9 November). A server whose
           TENANT_REGISTRY names two codes for the SAME database (the live
           server carries BTC and DEMO) serves one council under two names. A
           value sealed while a staff member was signed in under one code could
           not be opened by the background sender running under the other, so
           the test email went and every queued notice was refused with "Email
           isn't set up yet" while the settings screen said it was. The binding
           exists to stop a ciphertext moving between councils' databases; two
           codes on one database are one council, so the other names are tried
           before the value is called unreadable. A code on a DIFFERENT database
           is never tried. */
        const aliases = typeof (tenant as any)?.aliasesOf === 'function' ? (tenant as any).aliasesOf(council) as string[] : [];
        for (const alias of aliases) {
          try {
            return await this.read(tenant, alias, { ...ref, council: alias }, stored);
          } catch (e2) {
            if (!(e2 instanceof SecretUnavailableError)) throw e2;
          }
        }
        log.error(`${council}: ${ref.table}.${ref.column} could not be decrypted — ${e.detail}. Treating it as not configured; re-enter it, or restore the keyring file.`);
        return null;
      }
      throw e;
    }
  }

  /** Encrypt a plaintext ready to be written to its row. */
  async seal(tenant: TenantService, council: string, ref: SecretRef, plaintext: string): Promise<string> {
    const mode = await this.ensureMigrated(tenant, council);
    if (mode === 'legacy') return plaintext;
    return this.v.seal(plaintext, ref);
  }

  // ---- Administration --------------------------------------------------------

  /**
   * What the administration screen reports: for each of the five, is one stored,
   * and can this server read it?
   *
   * This is the screen somebody opens after restoring a backup onto a new
   * machine, and it answers the question they actually have — "what do I have to
   * re-enter?" — rather than leaving them to discover it one broken feature at a
   * time over the following fortnight. Never returns a plaintext.
   */
  async health(tenant: TenantService, council: string) {
    const mode = await this.ensureMigrated(tenant, council).catch(() => 'legacy' as const);
    const items: Array<{ key: string; label: string; stored: boolean; readable: boolean; detail: string | null }> = [];
    await tenant.withUser(council, null, async (c) => {
      for (const slot of SECRET_SLOTS) {
        let rows: Array<{ rowKey: string; value: string | null }> = [];
        try { rows = await slot.select(c); } catch { continue; }
        if (!rows.length) { items.push({ key: slot.key, label: slot.label, stored: false, readable: true, detail: null }); continue; }
        let readable = true; let detail: string | null = null;
        for (const row of rows) {
          if (mode === 'legacy') { readable = false; detail = 'stored in clear text — migration 0195 has not been run'; break; }
          try { this.v.open(String(row.value), { council, table: slot.table, column: slot.column, rowKey: row.rowKey }); }
          catch (e: any) { readable = false; detail = e?.detail || e?.message || 'unreadable'; break; }
        }
        items.push({ key: slot.key, label: slot.label, stored: true, readable, detail });
      }
    });
    return { mode, key: this.v.status(), secrets: items };
  }

  /**
   * Rotate: mint a new key and re-seal every stored secret under it.
   *
   * Done in one transaction under the same advisory lock as the migration, so a
   * rotation cannot interleave with a first-boot conversion or with another
   * rotation. The OLD key stays in the keyring — nothing is made unreadable at
   * the moment of rotation, which is what makes this safe to press. Pruning the
   * retired keys is a separate, deliberate act (edit the keyring file), because
   * a "rotate and delete the old key" button is a button that destroys data
   * whenever anything at all was missed.
   */
  async rotate(tenant: TenantService, council: string): Promise<{ keyId: string; previous: string | null; resealed: number; failed: number }> {
    const mode = await this.ensureMigrated(tenant, council);
    if (mode === 'legacy') {
      throw new Error('This database has not run migration 0195 yet, so there is nothing encrypted to rotate.');
    }
    const { keyId, previous } = this.v.rotateKey();
    let resealed = 0, failed = 0;
    await tenant.withUser(council, null, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock($1)', [MIGRATE_LOCK.toString()]);
      for (const slot of SECRET_SLOTS) {
        let rows: Array<{ rowKey: string; value: string | null }> = [];
        try { rows = await slot.select(c); } catch { continue; }
        for (const row of rows) {
          const ref: SecretRef = { council, table: slot.table, column: slot.column, rowKey: row.rowKey };
          try {
            await slot.update(c, row.rowKey, this.v.reseal(String(row.value), ref));
            resealed++;
          } catch {
            // A value that was already unreadable stays unreadable; rotation is
            // not the place to discover it and certainly not the place to throw
            // away the rest of the work. It is counted and reported.
            failed++;
          }
        }
      }
      await c.query(`UPDATE platform.secret_state SET key_id=$1, rotated_at=now() WHERE id=1`, [keyId]);
    });
    log.warn(`${council}: encryption key rotated to ${keyId}; ${resealed} secret(s) re-sealed, ${failed} unreadable and left alone. The previous key (${previous ?? 'none'}) is still in the keyring — keep it until you are satisfied nothing is broken.`);
    return { keyId, previous, resealed, failed };
  }
}

/** The process-wide store. */
export const secrets = new SecretStore();
