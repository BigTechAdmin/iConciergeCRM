import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CacheService, CACHE_NS } from '../common/cache.service';
import { secrets } from '../identity/secret-store';

/* =============================================================================
 * council-identity.service.ts — whose council is this, and what does it print?
 *
 * WHY THIS FILE EXISTS
 * -----------------------------------------------------------------------------
 * The go-live checklist's loudest failure was "this council is still called
 * Demo Regional Council", and there was NO WAY TO FIX IT. `platform.council.name`
 * was read-only through the API; Administration → Council Details edits the
 * default LOCATION fields of a new property, which is a different thing wearing
 * a similar name. So the one item that stops a council issuing a single rate
 * notice was the one item with no screen behind it.
 *
 * THE TWO FIELDS ARE NOT THE SAME KIND OF THING, and that is the whole design.
 *
 * -----------------------------------------------------------------------------
 * `name` — DISPLAY TEXT. Safe to change, at any time, as often as you like.
 * -----------------------------------------------------------------------------
 * It is read at render time by everything that prints: the rates notice, the
 * apportionment certificate, section certificates, official receipts, the
 * contributions statement, the ABA payment file's user name, notification email
 * and SMS, push notification titles, document-template merge (`{{councilName}}`)
 * and the authenticator issuer at MFA enrolment. Nothing stores a copy, so a
 * correction takes effect on the next document and never has to be back-filled.
 *
 * The fields that TRAVEL WITH IT are here for the same reason, and the list is
 * not a guess — it is what the generators actually interpolate:
 *
 *   rates.service.ts  renderNotice()   abn, correspondence[], phone, website,
 *                                      payUrl, cardPhone, bpayBillerCode,
 *                                      changeAddressUrl, customerServiceUrl
 *                     apportionment()  abn
 *   certificates, receipts, statements  the council NAME alone
 *
 * Every one of those lived in `settings.rates.notice`, was written ONCE by seed
 * 0053 with a demonstration ABN, a demonstration GPO box and a demonstration
 * phone number, and had no editor anywhere in the product. A council going live
 * would therefore have issued rate notices carrying somebody else's ABN. They
 * are written back to the SAME keys, so the notice generator picks them up with
 * no new plumbing and no second source of truth.
 *
 * -----------------------------------------------------------------------------
 * `code` — THE TENANT KEY. Not a rename. See below.
 * -----------------------------------------------------------------------------
 * The code is bound into five things, only ONE of which is this column:
 *
 *   1. `TENANT_REGISTRY` / `DEFAULT_COUNCIL` — which database a request reaches.
 *      Environment, written by Setup into local-config.ps1. Not in the database.
 *   2. The `X-Council-Code` header every staff and resident client sends, and
 *      `LGERP_COUNCIL` in the resident app's runtime configuration.
 *   3. The AES-GCM additional authenticated data on every stored secret:
 *          lgs1|<COUNCIL>|<table>|<column>|<row key>
 *      — the outgoing-mail password, the single sign-on client secret, the AI
 *      provider key, the Web Push private key and EVERY staff second-factor
 *      seed. The AAD is recomputed from the REQUEST's council code, never
 *      stored, so a changed tenant key means the tag no longer verifies and the
 *      values cannot be decrypted. Not corrupted — unreadable, permanently.
 *   4. Signed tickets: RSVP links already in people's inboxes, and the
 *      short-lived photo tickets, carry the code inside the signature.
 *   5. This column, which a dozen queries use as `WHERE code = $1` against the
 *      code the REQUEST arrived with — the rate-notice configuration, the
 *      payment methods, the council name on a notification, event management.
 *
 * Which produces the two failure modes this file exists to prevent:
 *
 *   • Change the COLUMN and not the deployment → every `WHERE code=$1` above
 *     matches nothing. The rates notice silently loses its ABN, its postal
 *     address and its BPAY biller code; notifications go out signed "LGERP".
 *     Nothing errors.
 *   • Change the DEPLOYMENT and not re-seal → every stored secret is gone.
 *     Email stops sending, single sign-on fails at the token endpoint, and —
 *     the sharp one — every staff second-factor seed is unreadable, which fails
 *     closed and locks out everybody with MFA enabled.
 *
 * So re-keying is a DEPLOYMENT operation, not a database edit, and a button
 * that did half of it would be a button that quietly breaks decryption. The
 * rule this file enforces:
 *
 *     The code may be set only while NOTHING IS BOUND TO IT YET — no stored
 *     secret has been sealed under it, and the registers are still empty. That
 *     is the install window, which is when a council actually wants to set it.
 *     After that the endpoint REFUSES and explains what re-keying involves,
 *     rather than offering a button that would strand them.
 *
 * And because even the permitted change leaves the running deployment addressed
 * by the OLD code until local-config.ps1 is edited and the server restarted, the
 * readiness checklist gained `identity.codeMatch`: it compares the code in this
 * row with the code the request arrived under and reports the mismatch as a
 * FAILURE with the three files that have to agree. The window is loud, not
 * silent, and nothing is lost inside it.
 * ===========================================================================*/

/** What a council can set about itself. Kept in one place because the screen,
 *  the validator and the audit record must agree about what "identity" means. */
export type CouncilIdentity = {
  /** platform.council columns. */
  name: string;
  jurisdiction: string;
  timezone: string;
  /** settings.rates.notice — what the rate notice and the certificates print. */
  abn: string;
  correspondence: string[];
  phone: string;
  email: string;
  website: string;
  /** settings.rates.notice — how a ratepayer is told to pay. */
  payUrl: string;
  cardPhone: string;
  bpayBillerCode: string;
  changeAddressUrl: string;
  customerServiceUrl: string;
};

/** The `settings.rates.notice` keys this screen owns. Everything else in that
 *  object (`options`, and anything a later release adds) is left untouched. */
const NOTICE_KEYS = [
  'abn', 'phone', 'email', 'website',
  'payUrl', 'cardPhone', 'bpayBillerCode', 'changeAddressUrl', 'customerServiceUrl',
] as const;

/**
 * The registers whose emptiness decides whether the tenant key is still free to
 * set. Deliberately the DATA a council brings, not the reference lists it was
 * shipped with: a fresh install has 400 lookup values and 0 properties, and it
 * is the properties that mean somebody has started.
 */
const OCCUPANCY = [
  ['properties', 'property.property'],
  ['customers', 'property.customer'],
  ['rate assessments', 'property.rate_assessment'],
  ['sundry debtors', 'property.ar_debtor'],
  ['creditors', 'property.ap_creditor'],
  ['assets', 'property.asset'],
  ['employees', 'property.employee'],
  ['service requests', 'property.service_request'],
  ['general-ledger entries', 'property.gl_entry'],
] as const;

const str = (v: any, max = 200) => String(v ?? '').trim().slice(0, max);

@Injectable()
export class CouncilIdentityService {
  constructor(
    private readonly tenant: TenantService,
    private readonly cache: CacheService,
  ) {}

  /**
   * Drop the cached council row after any write to `platform.council`.
   *
   * BrandService caches that row under CACHE_NS.COUNCIL — the name, the code and
   * the brand come from one SELECT — and it is what answers `GET /api/brand`,
   * which is where BOTH front ends get the council's name for the sign-in panel,
   * the browser tab and the installable app's manifest.
   *
   * This service was the only other writer of that row and it bumped nothing, so
   * renaming a council took effect on printed documents immediately (they read
   * the row per render) and did NOT reach either app until the TTL expired. The
   * half-renamed state is the confusing one: the notice in your hand says
   * Riverina Shire Council and the screen you printed it from still says Demo
   * Regional Council, which reads as the rename not having worked.
   *
   * `bump` also raises `platform.cache_signal`, so other instances drop it too.
   * It is never allowed to fail the write it follows — a stale cache clears on
   * its own within the TTL; a save that reports failure after having succeeded
   * gets retried by a person, and this one is audited.
   */
  private async forgetCachedCouncil(council: string) {
    try { await this.cache.bump(council, CACHE_NS.COUNCIL); }
    catch { /* best effort — see above */ }
  }

  // ---- Read ----------------------------------------------------------------
  async get(council: string): Promise<{ identity: CouncilIdentity; code: string }> {
    const row = (await this.tenant.query<any>(council,
      `SELECT code::text AS code, name, jurisdiction, timezone, settings #> '{rates,notice}' AS notice
         FROM platform.council ORDER BY created_at LIMIT 1`))[0];
    if (!row) throw new ConflictException('There is no council record in this database at all.');
    const n = row.notice || {};
    return {
      code: row.code,
      identity: {
        name: row.name ?? '',
        jurisdiction: row.jurisdiction ?? 'NSW',
        timezone: row.timezone ?? 'Australia/Sydney',
        correspondence: Array.isArray(n.correspondence) ? n.correspondence.map((l: any) => String(l ?? '')) : [],
        ...Object.fromEntries(NOTICE_KEYS.map((k) => [k, String(n[k] ?? '')])),
      } as CouncilIdentity,
    };
  }

  // ---- Write ---------------------------------------------------------------
  /**
   * Save the council's identity.
   *
   * One transaction, with the acting user set as `app.current_user_id`, so the
   * trigger added in migration 0200 attributes the column change to the person
   * who made it. The contact block lives in JSONB, which no trigger can
   * meaningfully diff, so this method writes its own audit row naming exactly
   * the fields that changed — see the note above the insert.
   */
  async update(council: string, userId: string | null, body: any) {
    const before = await this.get(council);
    const next = this.validate(body, before.identity);

    const changed = (Object.keys(next) as Array<keyof CouncilIdentity>)
      .filter((k) => JSON.stringify(next[k]) !== JSON.stringify(before.identity[k]));

    if (!changed.length) return { identity: next, code: before.code, changed: [] };
    let disposalNotes: string[] = [];

    await this.tenant.withUser(council, userId, async (c) => {
      const notice: Record<string, any> = { correspondence: next.correspondence };
      for (const k of NOTICE_KEYS) notice[k] = next[k];
      await c.query(
        `UPDATE platform.council
            SET name = $2, jurisdiction = $3, timezone = $4,
                settings = jsonb_set(
                  jsonb_set(COALESCE(settings,'{}'::jsonb), '{rates}', COALESCE(settings->'rates','{}'::jsonb), true),
                  '{rates,notice}',
                  COALESCE(settings #> '{rates,notice}', '{}'::jsonb) || $5::jsonb, true),
                updated_at = now()
          WHERE id = $1`,
        [await this.rowId(council, c), next.name, next.jurisdiction, next.timezone, JSON.stringify(notice)]);

      // The column change is audited by the trigger in 0200. The CONTACT BLOCK
      // is not: it lives inside `settings`, which that trigger redacts on
      // purpose — the same blob holds the sealed mail password and the Google
      // Maps key, and copying it into a table kept for years is how an audit
      // trail becomes a credential archive. So the fields this screen owns get
      // their own row, carrying only those fields and only their old and new
      // values, which is also far more readable than a jsonb diff of the blob.
      await c.query(
        `INSERT INTO audit.audit_log
           (entity_schema, entity_table, record_id, action, changed_by, old_data, new_data, changed_keys)
         VALUES ('platform','council_identity',$1,'update',$2,$3::jsonb,$4::jsonb,$5::text[])`,
        [
          await this.rowId(council, c), userId,
          JSON.stringify(Object.fromEntries(changed.map((k) => [k, before.identity[k]]))),
          JSON.stringify(Object.fromEntries(changed.map((k) => [k, next[k]]))),
          changed,
        ]);

      /* A council's state decides whose disposal authorities are in force
         (WP18.09, migration 0341): the WA local government authority for a WA
         council, the NSW State Archives authorities for a NSW one. In the same
         transaction, so the change of state and the change of authorities are
         one change. */
      if (changed.includes('jurisdiction' as any)) {
        const r = await c.query(`SELECT * FROM disposal.apply_jurisdiction()`);
        disposalNotes = r.rows.filter((x: any) => x.note).map((x: any) => `${x.number}: ${x.note}`);
        /* And which planning and building application types it offers
           (WP14.12, migration 0343). */
        await c.query(`SELECT property.apply_planning_jurisdiction($1)`, [(next as any).jurisdiction]);
      }
    });

    await this.forgetCachedCouncil(council);
    return { identity: next, code: before.code, changed, ...(disposalNotes.length ? { disposalNotes } : {}) };
  }

  private async rowId(council: string, c: { query: Function }): Promise<string> {
    const r = await c.query(`SELECT id::text AS id FROM platform.council ORDER BY created_at LIMIT 1`);
    return r.rows[0].id as string;
  }

  /**
   * Validate what came in, field by field, and say what is wrong in a sentence.
   *
   * Absent keys keep their current value — a screen that saves one section must
   * not blank the others, and a future release that adds a field must not have
   * old clients erase it.
   */
  private validate(body: any, current: CouncilIdentity): CouncilIdentity {
    const pick = (k: keyof CouncilIdentity, max = 200) =>
      (body && Object.prototype.hasOwnProperty.call(body, k)) ? str(body[k], max) : String(current[k] ?? '');

    const name = pick('name');
    if (!name) {
      throw new BadRequestException(
        'The council\'s name is required — it is printed on every rate notice, certificate, invoice, letter and receipt this system produces.');
    }
    if (name.length < 3) throw new BadRequestException(`"${name}" is too short to be a council's name.`);

    const jurisdiction = pick('jurisdiction', 40) || 'NSW';
    if (!/^[A-Za-z ]{2,40}$/.test(jurisdiction)) {
      throw new BadRequestException(`"${jurisdiction}" is not a jurisdiction. It is the state or territory whose land-title system this council's parcels sit in — NSW for a New South Wales council.`);
    }

    const timezone = pick('timezone', 64) || 'Australia/Sydney';
    if (!/^[A-Za-z]+\/[A-Za-z_+-]+$/.test(timezone)) {
      throw new BadRequestException(`"${timezone}" is not a time zone name. Use the IANA form, e.g. Australia/Sydney.`);
    }

    // An ABN is eleven digits. It is printed on the rates notice and on the
    // apportionment certificate, both of which are tax invoices, so a wrong one
    // is a compliance problem rather than a cosmetic one — but a BLANK one is
    // legitimate (a council that has not supplied it yet simply prints nothing).
    const abn = pick('abn', 20);
    if (abn && !/^\d{11}$/.test(abn.replace(/[\s-]/g, ''))) {
      throw new BadRequestException(`"${abn}" is not an ABN. An ABN is eleven digits, usually written 11 222 333 444.`);
    }

    const email = pick('email', 120);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      throw new BadRequestException(`"${email}" is not an email address.`);
    }

    const correspondence = (Object.prototype.hasOwnProperty.call(body ?? {}, 'correspondence')
      ? (Array.isArray(body.correspondence) ? body.correspondence : String(body.correspondence ?? '').split(/\r?\n/))
      : current.correspondence)
      .map((l: any) => str(l, 120)).filter(Boolean).slice(0, 6);

    return {
      name, jurisdiction, timezone, abn, email, correspondence,
      phone: pick('phone', 40),
      website: pick('website', 200),
      payUrl: pick('payUrl', 200),
      cardPhone: pick('cardPhone', 40),
      bpayBillerCode: pick('bpayBillerCode', 20),
      changeAddressUrl: pick('changeAddressUrl', 200),
      customerServiceUrl: pick('customerServiceUrl', 200),
    };
  }

  // =========================================================================
  //  The tenant key
  // =========================================================================
  /**
   * Can this council's code still be set, and what is bound to it if not?
   *
   * Answering "no" is the normal, correct outcome, so the answer has to be
   * worth reading: it names what would break and what re-keying would actually
   * involve, rather than greying a button out.
   */
  async codeStatus(council: string) {
    const { code } = await this.get(council);

    // Fails CLOSED. If we cannot count what is in the registers we must not
    // conclude they are empty — "settable" is the answer that lets somebody
    // re-key a council, and it has to be earned rather than defaulted to.
    let counts: any = null;
    try {
      counts = (await this.tenant.query<any>(council,
        `SELECT ${OCCUPANCY.map(([, table], i) => `(SELECT count(*)::int FROM ${table}) AS c${i}`).join(', ')}`))[0] || {};
    } catch { counts = null; }
    const occupied = counts
      ? OCCUPANCY.map(([label], i) => ({ label, n: Number(counts[`c${i}`] ?? 0) })).filter((x) => x.n > 0)
      : [{ label: 'records (the registers could not be counted on this system, so they are assumed to hold data)', n: 1 }];

    // A sealed secret is the hard blocker: its AAD is the council code, so a
    // re-key makes it undecryptable and nothing can recover it but re-entering
    // the value. A second-factor seed cannot be re-entered at all — it is reset,
    // per person, by an administrator.
    let sealed: string[] = [];
    try {
      const health = await secrets.health(this.tenant, council);
      sealed = (health.secrets || []).filter((s: any) => s.stored).map((s: any) => s.label);
    } catch {
      // If we cannot tell, we must not claim the tenant is empty.
      sealed = ['(the stored-secret check could not be run)'];
    }

    const blockers: string[] = [];
    if (sealed.length) {
      blockers.push(
        `${sealed.length} stored secret(s) are sealed to the code ${code} — ${sealed.join(', ')}. `
        + 'Each one is encrypted with the council code as part of its authentication tag, so changing the code makes them permanently unreadable. '
        + 'A mail password or an AI key can be typed in again; a staff second-factor seed cannot, and every person using an authenticator would have to be reset by an administrator.');
    }
    if (occupied.length) {
      blockers.push(
        `This council already holds real data — ${occupied.map((o) => `${o.n.toLocaleString()} ${o.label}`).join(', ')}. `
        + 'The code is what a request names to reach this database, so re-keying is a change to the deployment and to every client at the same moment, not a rename inside it.');
    }

    return {
      code,
      settable: blockers.length === 0,
      blockers,
      /** Everything the code is bound into, so nobody has to discover one of
       *  them the week after go-live. */
      boundTo: [
        'TENANT_REGISTRY and DEFAULT_COUNCIL in local-config.ps1 — which database a request reaches.',
        'The X-Council-Code header sent by the staff app and the resident app (LGERP_COUNCIL).',
        'The encryption of every stored secret: the mail password, the single sign-on client secret, the AI key, the Web Push private key and every staff second-factor seed.',
        'RSVP links already sent to residents, which carry the code inside their signature.',
        'The council row itself, which the rates-notice configuration, the payment methods and the notification sender are all read from by code.',
      ],
      afterChange: [
        'Edit local-config.ps1: set DEFAULT_COUNCIL and the code inside TENANT_REGISTRY to the new value.',
        'Set LGERP_COUNCIL to the new value for the resident app (Start-Resident-App), or it keeps sending the old one.',
        'Close every iConciergeCRM window and start the system again. Until you do, this server is still addressed by the old code and the go-live checklist will say so.',
      ],
    };
  }

  /**
   * Set the tenant key — only while nothing is bound to it.
   *
   * Requires the CURRENT code to be typed back, for the same reason the key
   * rotation endpoint requires a word: this is not a field, it is an identity,
   * and it is next to fields.
   */
  async setCode(council: string, userId: string | null, body: any) {
    const status = await this.codeStatus(council);
    const wanted = str(body?.code, 64).toUpperCase();

    if (!/^[A-Z0-9_-]{2,32}$/.test(wanted)) {
      throw new BadRequestException(
        'A council code is 2 to 32 letters, digits, hyphens or underscores — no spaces and no punctuation. It becomes part of a database connection string and of every client\'s configuration, so it is deliberately narrow.');
    }
    if (wanted === status.code.toUpperCase()) {
      return { code: status.code, changed: false, message: `The council code is already ${status.code}.` };
    }
    if (String(body?.confirm ?? '').trim().toUpperCase() !== status.code.toUpperCase()) {
      throw new BadRequestException(
        `To change the council code, send the CURRENT code as "confirm" (it is ${status.code}). Changing the tenant key is not a rename, so it asks you to name what you are replacing.`);
    }
    if (!status.settable) {
      throw new ConflictException(
        'The council code cannot be changed on this system. ' + status.blockers.join(' ')
        + ' Re-keying an established council is a migration: re-seal every stored secret under the new code, reconfigure every client, and reset the second factor for everybody using one. '
        + 'If this is a brand-new install, the code can still be set — start again from a fresh database rather than re-keying this one.');
    }

    await this.tenant.withUser(council, userId, async (c) => {
      // The audit row for this comes from the trigger in migration 0200: `code`
      // is a column, the trigger fires on it, and doing it here as well would
      // file the same change twice.
      await c.query(`UPDATE platform.council SET code = $2, updated_at = now() WHERE id = $1`,
        [await this.rowId(council, c), wanted]);
    });

    await this.forgetCachedCouncil(council);

    return {
      code: wanted, changed: true, previous: status.code,
      /** Said in the response as well as on the screen, because this is the
       *  half-done state: the row says one thing and the running server says
       *  another until these are done. */
      nextSteps: status.afterChange,
      message: `The council code is now ${wanted}. This server is still being addressed as ${status.code}, so finish the three steps below before anyone uses the system.`,
    };
  }
}
