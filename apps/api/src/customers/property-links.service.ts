import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CacheService, CACHE_NS } from '../common/cache.service';

/* =============================================================================
 * RESIDENT PROPERTY LINKS: the property straight away, the rates account on proof.
 *
 * Migration 0325 sets out why the two are separate. In short:
 *
 *   * A resident links a property THEMSELVES and has the non-private parts of it
 *     at once: bin days, zoning, requests and bookings against it.
 *   * The rates account (balance, ledger, notices, paying, direct debit,
 *     hardship) opens only when an owner or managing agent proves they hold the
 *     rates notice. A tenant or occupier never gets it.
 *   * A self-declared link is NOT the council's record. It is never written into
 *     property_role; an officer promotes one deliberately.
 *
 * This service is shared by the resident portal (wrapped in the module switch
 * there) and by the staff Customers screens.
 * ========================================================================== */

export type RatesProof = 'assessment_and_notice' | 'assessment_only' | 'staff';
export interface LinkSettings { selfLink: boolean; ratesProof: RatesProof; maxAttempts: number; lockHours: number }
export const DEFAULT_LINK_SETTINGS: LinkSettings = { selfLink: true, ratesProof: 'assessment_and_notice', maxAttempts: 5, lockHours: 24 };

/** What the resident can say they are. 'ratepayer' and 'other' are the old claim
 *  form's words and are folded into the two this table keeps. */
const REL_MAP: Record<string, 'owner' | 'agent' | 'tenant' | 'occupier'> = {
  owner: 'owner', ratepayer: 'owner', agent: 'agent', tenant: 'tenant', renter: 'tenant', occupier: 'occupier', other: 'occupier',
};
const RATES_RELATIONSHIPS = ['owner', 'agent'];
/** The property_role a promoted link becomes. */
const ROLE_FOR: Record<string, string> = { owner: 'owner', agent: 'agent', tenant: 'tenant', occupier: 'occupier' };

export function normaliseRelationship(v: any): 'owner' | 'agent' | 'tenant' | 'occupier' | null {
  return REL_MAP[String(v || '').trim().toLowerCase()] || null;
}
/** Assessment numbers are printed with spaces, dashes and slashes in different
 *  places on different notices; compared with all of that taken out. */
export function normaliseAssessment(v: any): string {
  return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
/** "$1,234.56", "1234.56", "1 234,56" is not supported: a comma is a thousands
 *  separator on an Australian notice. Returns null for anything that is not money. */
export function parseMoney(v: any): number | null {
  if (v == null) return null;
  const s = String(v).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100) / 100;
}

const FAIL_SENTENCE = 'Those details do not match the rates record for this property.';

@Injectable()
export class PropertyLinksService {
  constructor(
    private readonly tenant: TenantService,
    private readonly notifications: NotificationsService,
    private readonly cache: CacheService,
  ) {}

  // ---- The council's setting ----------------------------------------------
  async settings(council: string): Promise<LinkSettings> {
    const rows = await this.tenant.query<any>(council,
      `SELECT settings->'residentApp'->'propertyLinking' AS s FROM platform.council LIMIT 1`);
    const s = rows[0]?.s || {};
    return {
      selfLink: s.selfLink === undefined ? DEFAULT_LINK_SETTINGS.selfLink : s.selfLink !== false,
      ratesProof: ['assessment_and_notice', 'assessment_only', 'staff'].includes(s.ratesProof) ? s.ratesProof : DEFAULT_LINK_SETTINGS.ratesProof,
      maxAttempts: Number.isInteger(s.maxAttempts) && s.maxAttempts >= 1 && s.maxAttempts <= 20 ? s.maxAttempts : DEFAULT_LINK_SETTINGS.maxAttempts,
      lockHours: Number.isInteger(s.lockHours) && s.lockHours >= 1 && s.lockHours <= 168 ? s.lockHours : DEFAULT_LINK_SETTINGS.lockHours,
    };
  }

  async updateSettings(council: string, userId: string | null, body: any): Promise<LinkSettings> {
    const patch: any = {};
    if (body?.selfLink !== undefined) patch.selfLink = body.selfLink === true;
    if (body?.ratesProof !== undefined) {
      if (!['assessment_and_notice', 'assessment_only', 'staff'].includes(body.ratesProof)) {
        throw new BadRequestException('Choose how a resident proves their rates account: the assessment number and the latest notice amount, the assessment number only, or a staff check.');
      }
      patch.ratesProof = body.ratesProof;
    }
    if (body?.maxAttempts !== undefined) {
      const n = Number(body.maxAttempts);
      if (!Number.isInteger(n) || n < 1 || n > 20) throw new BadRequestException('Attempts before the rates check locks must be a whole number from 1 to 20.');
      patch.maxAttempts = n;
    }
    if (body?.lockHours !== undefined) {
      const n = Number(body.lockHours);
      if (!Number.isInteger(n) || n < 1 || n > 168) throw new BadRequestException('The lock must last a whole number of hours from 1 to 168.');
      patch.lockHours = n;
    }
    // Under the officer's name, so the audit trail says who changed how residents prove their rates.
    await this.tenant.withUser(council, userId, (c) => c.query(
      `UPDATE platform.council
          SET settings = jsonb_set(
                jsonb_set(COALESCE(settings,'{}'::jsonb), '{residentApp}', COALESCE(settings->'residentApp','{}'::jsonb), true),
                '{residentApp,propertyLinking}',
                COALESCE(settings->'residentApp'->'propertyLinking','{}'::jsonb) || $1::jsonb, true)`,
      [JSON.stringify(patch)]));
    await this.cache.bump(council, CACHE_NS.COUNCIL);
    return this.settings(council);
  }

  // ---- Finding the property -----------------------------------------------
  /** The one active property whose formatted address is exactly what was picked
   *  from the address search. Anything looser would let "2 Worth St" land on
   *  "12 Worth St"; an address that does not match goes to the officer as a claim. */
  async resolveAddress(council: string, addressText: string): Promise<{ id: string; address: string } | null> {
    // Exactly as picked from the typeahead first; then the forgiving key (0325),
    // still exact, still only when it names one property.
    const exact = await this.tenant.query<any>(council,
      `SELECT id, formatted_address AS address FROM property.property
        WHERE status = 'active' AND lower(btrim(formatted_address)) = lower(btrim($1))
        LIMIT 2`, [addressText]);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return null;
    const keyed = await this.tenant.query<any>(council,
      `SELECT id, formatted_address AS address FROM property.property
        WHERE status = 'active' AND property.address_key(formatted_address) = property.address_key($1)
          AND property.address_key($1) ~ '^[0-9]'
        LIMIT 2`, [addressText]);
    return keyed.length === 1 ? keyed[0] : null;
  }

  // ---- The resident's side ------------------------------------------------
  /** The resident's own self-declared links. */
  async myLinks(council: string, customerId: string) {
    const s = await this.settings(council);
    const rows = await this.tenant.query<any>(council,
      `SELECT l.id, l.property_id AS "propertyId", pp.formatted_address AS address, l.relationship,
              l.rates_status AS "ratesStatus", l.failed_attempts AS "failedAttempts",
              l.locked_until AS "lockedUntil", l.created_at AS "createdAt"
         FROM property.portal_property_link l
         JOIN property.property pp ON pp.id = l.property_id
        WHERE l.customer_id = $1 AND l.status = 'active'
        ORDER BY pp.formatted_address`, [customerId]);
    return rows.map((r) => ({ ...r, attemptsLeft: Math.max(0, s.maxAttempts - Number(r.failedAttempts || 0)), ratesProof: s.ratesProof }));
  }

  /**
   * Link a property to the resident. Returns null when the address is not one the
   * register can place, so the caller can lodge a claim for an officer instead.
   */
  async link(council: string, p: { customerId: string; accountId: string; name: string }, dto: any) {
    const s = await this.settings(council);
    if (!s.selfLink) return null;
    const address = String(dto?.addressText || '').trim();
    if (!address && !dto?.propertyId) throw new BadRequestException('Enter the address of the property');
    const rel = normaliseRelationship(dto?.relationship);
    if (!rel) throw new BadRequestException('Tell us whether you own, rent or manage the property');
    const prop = dto?.propertyId
      ? (await this.tenant.query<any>(council, `SELECT id, formatted_address AS address FROM property.property WHERE id = $1 AND status = 'active'`, [dto.propertyId]))[0] || null
      : await this.resolveAddress(council, address);
    if (!prop) return null;

    const already = (await this.tenant.query<any>(council,
      `SELECT source FROM property.resident_property_access WHERE customer_id = $1 AND property_id = $2 LIMIT 1`,
      [p.customerId, prop.id]))[0];
    if (already) throw new BadRequestException('That property is already linked to your account. You can see it under My Properties.');

    const linkId = await this.tenant.withUser(council, null, async (c) => {
      // Reuse an ended self link rather than keep a trail of them: the history is in the events.
      const ended = (await c.query(
        `SELECT id FROM property.portal_property_link WHERE customer_id=$1 AND property_id=$2 AND status='ended'
          ORDER BY ended_at DESC LIMIT 1`, [p.customerId, prop.id])).rows[0];
      const ratesStatus = RATES_RELATIONSHIPS.includes(rel) ? 'unverified' : 'not_applicable';
      let id: string;
      if (ended) {
        await c.query(
          `UPDATE property.portal_property_link
              SET status='active', relationship=$2, rates_status=$3, rates_assessment_id=NULL, rates_verified_at=NULL,
                  rates_verified_method=NULL, failed_attempts=0, locked_until=NULL, name_matches=NULL,
                  staff_check='unchecked', staff_checked_by=NULL, staff_checked_at=NULL, staff_note=NULL,
                  ended_at=NULL, ended_by=NULL, end_reason=NULL, account_id=$4
            WHERE id=$1`, [ended.id, rel, ratesStatus, p.accountId]);
        id = ended.id;
      } else {
        id = (await c.query(
          `INSERT INTO property.portal_property_link (customer_id, account_id, property_id, relationship, rates_status)
           VALUES ($1,$2,$3,$4,$5) RETURNING id`, [p.customerId, p.accountId, prop.id, rel, ratesStatus])).rows[0].id;
      }
      await c.query(`INSERT INTO property.portal_property_link_event (link_id, event, detail) VALUES ($1,'linked',$2)`,
        [id, `Linked in the app as ${rel}.`]);
      // A request lodged earlier for the same place is overtaken, not left pending beside it.
      await c.query(
        `UPDATE property.portal_property_claim
            SET status='superseded', property_id=$2, reviewed_at=now(),
                review_note='You linked this property yourself, so the request was closed.'
          WHERE customer_id=$1 AND status='pending' AND lower(btrim(address_text))=lower(btrim($3))`,
        [p.customerId, prop.id, prop.address]);
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
         VALUES ('customer',$1,'note','inbound',$2,$3,NULL)`,
        [p.customerId, 'Property linked in the resident app',
         `${p.name} linked ${prop.address} to their app account as ${rel}. This is the resident's own statement, not the council's record. `
         + (ratesStatus === 'not_applicable'
           ? 'As a tenant or occupier they do not see the rates account.'
           : 'They see the rates account only once they prove the rates notice.')]);
      return id;
    });

    let rates: any = null;
    if (RATES_RELATIONSHIPS.includes(rel) && (dto?.assessmentNumber || dto?.noticeAmount)) {
      try { rates = await this.verifyRates(council, p.customerId, prop.id, dto); }
      catch (e: any) { rates = { ok: false, message: e?.message || String(e) }; }
    }
    return { linked: true, id: linkId, propertyId: prop.id, address: prop.address, relationship: rel, rates };
  }

  private async activeLink(council: string, customerId: string, propertyId: string) {
    const l = (await this.tenant.query<any>(council,
      `SELECT * FROM property.portal_property_link WHERE customer_id=$1 AND property_id=$2 AND status='active'`,
      [customerId, propertyId]))[0];
    if (!l) {
      const council_held = (await this.tenant.query<any>(council,
        `SELECT 1 FROM property.property_role WHERE customer_id=$1 AND property_id=$2 AND is_current LIMIT 1`, [customerId, propertyId]))[0];
      if (council_held) throw new BadRequestException('This property is held on the council’s own records, so only the council can change it. Contact them if something is wrong.');
      throw new NotFoundException('That property is not linked to your account');
    }
    return l;
  }

  /**
   * The resident proves they hold the rates notice. Deliberately does not say
   * WHICH half was wrong: "assessment number right, amount wrong" would confirm
   * an assessment number to somebody guessing them.
   */
  async verifyRates(council: string, customerId: string, propertyId: string, dto: any) {
    const s = await this.settings(council);
    const l = await this.activeLink(council, customerId, propertyId);
    if (!RATES_RELATIONSHIPS.includes(l.relationship)) {
      throw new BadRequestException('The rates account is only available to the owner or the managing agent. If you have become the owner, change how you are connected to the property first.');
    }
    if (l.rates_status === 'verified') return { ok: true, ratesStatus: 'verified' };
    if (l.locked_until && new Date(l.locked_until) > new Date()) {
      throw new BadRequestException(`Too many attempts. You can try again after ${new Date(l.locked_until).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}, or contact the council.`);
    }
    if (s.ratesProof === 'staff') return this.toStaffCheck(council, l.id, 'The council checks rates access itself.');

    const number = normaliseAssessment(dto?.assessmentNumber);
    if (!number) throw new BadRequestException('Enter the assessment number from your rates notice');
    const amount = s.ratesProof === 'assessment_and_notice' ? parseMoney(dto?.noticeAmount) : null;
    if (s.ratesProof === 'assessment_and_notice' && amount == null) {
      throw new BadRequestException('Enter the total amount shown on your most recent rates notice, for example 1234.56');
    }

    // The assessment must be this property's: by its own property, or as one lot of a multi-property assessment.
    const asmt = (await this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number AS number
         FROM property.rate_assessment ra
        WHERE ra.is_active
          AND upper(regexp_replace(ra.assessment_number, '[^A-Za-z0-9]', '', 'g')) = $1
          AND (ra.property_id = $2 OR EXISTS (SELECT 1 FROM property.rate_assessment_property rap
                                              WHERE rap.assessment_id = ra.id AND rap.property_id = $2))
        LIMIT 1`, [number, propertyId]))[0];

    let matched = !!asmt;
    if (matched && s.ratesProof === 'assessment_and_notice') {
      const notice = (await this.tenant.query<any>(council,
        `SELECT amount::numeric AS amount FROM property.rate_notice
          WHERE assessment_id = $1 AND status IN ('issued','sent')
          ORDER BY issued_date DESC, created_at DESC LIMIT 1`, [asmt.id]))[0];
      if (!notice) {
        // Nothing has been sent that the resident could be holding. Not their fault, and not a failed attempt.
        return this.toStaffCheck(council, l.id, 'The assessment number matched, but no rates notice has been issued for it yet, so it cannot be confirmed online.');
      }
      matched = Math.abs(Number(notice.amount) - (amount as number)) < 0.005;
    }

    if (!matched) {
      const attempts = Number(l.failed_attempts || 0) + 1;
      const lock = attempts >= s.maxAttempts;
      await this.tenant.withUser(council, null, async (c) => {
        await c.query(
          `UPDATE property.portal_property_link
              SET failed_attempts=$2, rates_status=CASE WHEN $3::boolean THEN 'locked' ELSE rates_status END,
                  locked_until=CASE WHEN $3::boolean THEN now() + make_interval(hours => $4::int) ELSE locked_until END
            WHERE id=$1`, [l.id, attempts, lock, s.lockHours]);
        await c.query(`INSERT INTO property.portal_property_link_event (link_id, event, detail) VALUES ($1,$2,$3)`,
          [l.id, lock ? 'rates_locked' : 'rates_failed', lock ? `Locked after ${attempts} attempts that did not match.` : `Attempt ${attempts} did not match.`]);
      });
      const left = Math.max(0, s.maxAttempts - attempts);
      throw new BadRequestException(lock
        ? `${FAIL_SENTENCE} For your security the check is now locked for ${s.lockHours} hours. Contact the council if you need access sooner.`
        : `${FAIL_SENTENCE} Check them against your latest rates notice. ${left} attempt${left === 1 ? '' : 's'} left.`);
    }

    const nameMatches = await this.nameMatchesOwner(council, customerId, propertyId, asmt.id);
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(
        `UPDATE property.portal_property_link
            SET rates_status='verified', rates_assessment_id=$2, rates_verified_at=now(), rates_verified_method=$3,
                failed_attempts=0, locked_until=NULL, name_matches=$4
          WHERE id=$1`, [l.id, asmt.id, s.ratesProof, nameMatches]);
      await c.query(`INSERT INTO property.portal_property_link_event (link_id, event, detail) VALUES ($1,'rates_verified',$2)`,
        [l.id, `Rates notice proved (${s.ratesProof === 'assessment_only' ? 'assessment number' : 'assessment number and notice amount'})`
          + (nameMatches === false ? '. The resident’s surname is not on the owner or ratepayer record.' : '.')]);
    });
    return { ok: true, ratesStatus: 'verified', nameMatches };
  }

  private async toStaffCheck(council: string, linkId: string, why: string) {
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.portal_property_link SET rates_status='staff_check' WHERE id=$1 AND rates_status <> 'verified'`, [linkId]);
      await c.query(`INSERT INTO property.portal_property_link_event (link_id, event, detail) VALUES ($1,'rates_staff_check',$2)`, [linkId, why]);
    });
    return { ok: false, ratesStatus: 'staff_check', message: 'We could not confirm your rates account online, so the council will check it and let you know. Everything else for this property is available now.' };
  }

  /** Is the resident's surname on the owner/ratepayer record? NULL when the
   *  council holds no name to compare, which is shown to the officer as "no record". */
  private async nameMatchesOwner(council: string, customerId: string, propertyId: string, assessmentId: string): Promise<boolean | null> {
    const r = (await this.tenant.query<any>(council,
      `WITH me AS (SELECT lower(btrim(COALESCE(last_name, ''))) AS surname FROM property.customer WHERE id = $1),
            owners AS (
              SELECT c.last_name, c.full_name FROM property.property_role pr JOIN property.customer c ON c.id = pr.customer_id
               WHERE pr.property_id = $2 AND pr.is_current AND pr.role IN ('owner','ratepayer')
              UNION ALL
              SELECT c.last_name, c.full_name FROM property.rate_assessment ra JOIN property.customer c ON c.id = ra.ratepayer_customer_id
               WHERE ra.id = $3)
       SELECT (SELECT count(*) FROM owners)::int AS n,
              EXISTS (SELECT 1 FROM owners, me
                       WHERE me.surname <> ''
                         AND (lower(btrim(COALESCE(owners.last_name,''))) = me.surname
                              OR (' ' || lower(COALESCE(owners.full_name,'')) || ' ') LIKE ('% ' || me.surname || ' %'))) AS hit`,
      [customerId, propertyId, assessmentId]))[0];
    if (!r || r.n === 0) return null;
    return !!r.hit;
  }

  /** The resident changes how they are connected (a tenant who has bought the place, say). */
  async changeRelationship(council: string, customerId: string, propertyId: string, relationship: any) {
    const rel = normaliseRelationship(relationship);
    if (!rel) throw new BadRequestException('Tell us whether you own, rent or manage the property');
    const l = await this.activeLink(council, customerId, propertyId);
    if (l.relationship === rel) return { relationship: rel, ratesStatus: l.rates_status };
    const toRates = RATES_RELATIONSHIPS.includes(rel);
    const fromRates = RATES_RELATIONSHIPS.includes(l.relationship);
    // owner <-> agent keeps a proved notice: both are entitled to the account. Anything else starts again.
    const keep = toRates && fromRates;
    const ratesStatus = keep ? l.rates_status : (toRates ? 'unverified' : 'not_applicable');
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(
        `UPDATE property.portal_property_link
            SET relationship=$2, rates_status=$3,
                rates_assessment_id = CASE WHEN $4::boolean THEN rates_assessment_id END,
                rates_verified_at   = CASE WHEN $4::boolean THEN rates_verified_at END,
                rates_verified_method = CASE WHEN $4::boolean THEN rates_verified_method END,
                name_matches = CASE WHEN $4::boolean THEN name_matches END,
                failed_attempts = CASE WHEN $4::boolean THEN failed_attempts ELSE 0 END,
                locked_until = CASE WHEN $4::boolean THEN locked_until END,
                staff_check='unchecked'
          WHERE id=$1`, [l.id, rel, ratesStatus, keep]);
      await c.query(`INSERT INTO property.portal_property_link_event (link_id, event, detail) VALUES ($1,'relationship_changed',$2)`,
        [l.id, `Changed from ${l.relationship} to ${rel} in the app.`]);
    });
    return { relationship: rel, ratesStatus };
  }

  /** The resident removes a property they linked themselves. */
  async unlink(council: string, customerId: string, propertyId: string) {
    const l = await this.activeLink(council, customerId, propertyId);
    await this.end(council, l.id, 'resident', 'Removed by the resident in the app.', null);
    return { ok: true };
  }

  private async end(council: string, linkId: string, by: 'resident' | 'staff' | 'system', reason: string, userId: string | null) {
    await this.tenant.withUser(council, userId, async (c) => {
      await c.query(
        `UPDATE property.portal_property_link SET status='ended', ended_at=now(), ended_by=$2, end_reason=$3 WHERE id=$1 AND status='active'`,
        [linkId, by, reason]);
      await c.query(`INSERT INTO property.portal_property_link_event (link_id, event, detail, staff_user) VALUES ($1,$2,$3,$4)`,
        [linkId, `ended_by_${by}`, reason, userId]);
    });
  }

  // ---- The staff side -----------------------------------------------------
  /**
   * The links residents made themselves, for an officer to look at AFTER the fact.
   * `queue=check` is what needs a person: never looked at, a rates check the app
   * could not do, a locked check, or a surname that is not on the owner record.
   */
  async staffList(council: string, opts: { queue?: string } = {}) {
    const where: string[] = [`l.status = 'active'`];
    if (opts.queue === 'check') {
      where.push(`(l.staff_check = 'unchecked' OR l.rates_status IN ('staff_check','locked') OR l.name_matches = false)`);
      where.push(`l.staff_check NOT IN ('confirmed','recorded') OR l.rates_status IN ('staff_check','locked')`);
    } else if (opts.queue === 'rates') {
      where.push(`l.rates_status IN ('staff_check','locked')`);
    } else if (opts.queue === 'ended') {
      where[0] = `l.status = 'ended'`;
    }
    return this.tenant.query(council,
      `SELECT l.id, l.property_id AS "propertyId", pp.formatted_address AS address, pp.property_number AS "propertyNumber",
              l.customer_id AS "customerId", cu.full_name AS customer, cu.customer_number AS "customerNumber",
              cu.email::text AS "customerEmail",
              l.relationship, l.rates_status AS "ratesStatus", l.rates_verified_at AS "ratesVerifiedAt",
              l.rates_verified_method AS "ratesVerifiedMethod", ra.assessment_number AS "assessmentNumber",
              l.name_matches AS "nameMatches", l.failed_attempts AS "failedAttempts", l.locked_until AS "lockedUntil",
              l.staff_check AS "staffCheck", l.staff_note AS "staffNote", l.staff_checked_at AS "staffCheckedAt",
              l.status, l.end_reason AS "endReason", l.ended_at AS "endedAt", l.created_at AS "createdAt",
              (SELECT string_agg(DISTINCT oc.full_name, ', ')
                 FROM property.property_role opr JOIN property.customer oc ON oc.id = opr.customer_id
                WHERE opr.property_id = l.property_id AND opr.is_current AND opr.role IN ('owner','ratepayer')) AS "ownersOfRecord"
         FROM property.portal_property_link l
         JOIN property.property pp ON pp.id = l.property_id
         LEFT JOIN property.customer cu ON cu.id = l.customer_id
         LEFT JOIN property.rate_assessment ra ON ra.id = l.rates_assessment_id
        WHERE ${where.map((w) => `(${w})`).join(' AND ')}
        ORDER BY (l.rates_status IN ('staff_check','locked')) DESC, (l.name_matches = false) DESC, l.created_at DESC`);
  }

  async staffEvents(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT e.event, e.detail, e.created_at AS "createdAt", u.display_name AS "staffName"
         FROM property.portal_property_link_event e
         LEFT JOIN platform.app_user u ON u.id = e.staff_user
        WHERE e.link_id = $1 ORDER BY e.created_at, e.id`, [id]);
  }

  /** Who the council's own records name for a property, for the officer checking a link or a claim. */
  async ownersOfRecord(council: string, propertyId: string) {
    const [owners, assessments] = await Promise.all([
      this.tenant.query(council,
        `SELECT c.full_name AS name, c.customer_number AS "customerNumber", pr.role
           FROM property.property_role pr JOIN property.customer c ON c.id = pr.customer_id
          WHERE pr.property_id = $1 AND pr.is_current
          ORDER BY (pr.role IN ('owner','ratepayer')) DESC, c.full_name`, [propertyId]),
      this.tenant.query(council,
        `SELECT ra.id, ra.assessment_number AS "assessmentNumber", rc.full_name AS ratepayer
           FROM property.rate_assessment ra LEFT JOIN property.customer rc ON rc.id = ra.ratepayer_customer_id
          WHERE ra.is_active AND (ra.property_id = $1 OR EXISTS (SELECT 1 FROM property.rate_assessment_property rap
                                                                 WHERE rap.assessment_id = ra.id AND rap.property_id = $1))
          ORDER BY ra.assessment_number`, [propertyId]),
    ]);
    return { owners, assessments };
  }

  async staffAct(council: string, userId: string | null, id: string, dto: any) {
    const action = String(dto?.action || '');
    const note = dto?.note ? String(dto.note).trim().slice(0, 1000) : null;
    const l = (await this.tenant.query<any>(council,
      `SELECT l.*, pp.formatted_address AS address FROM property.portal_property_link l JOIN property.property pp ON pp.id = l.property_id WHERE l.id = $1`, [id]))[0];
    if (!l) throw new NotFoundException('That link no longer exists');
    if (l.status !== 'active') throw new BadRequestException('This link has already ended');

    const event = async (c: any, ev: string, detail: string) =>
      c.query(`INSERT INTO property.portal_property_link_event (link_id, event, detail, staff_user) VALUES ($1,$2,$3,$4)`, [id, ev, detail, userId]);

    switch (action) {
      case 'confirm':
        await this.tenant.withUser(council, userId, async (c) => {
          await c.query(`UPDATE property.portal_property_link SET staff_check='confirmed', staff_checked_by=$2, staff_checked_at=now(), staff_note=$3 WHERE id=$1`, [id, userId, note]);
          await event(c, 'staff_confirmed', note || 'Checked and confirmed.');
        });
        return { id, staffCheck: 'confirmed' };
      case 'query':
        if (!note) throw new BadRequestException('Say what needs following up, so the next officer knows');
        await this.tenant.withUser(council, userId, async (c) => {
          await c.query(`UPDATE property.portal_property_link SET staff_check='queried', staff_checked_by=$2, staff_checked_at=now(), staff_note=$3 WHERE id=$1`, [id, userId, note]);
          await event(c, 'staff_queried', note);
        });
        return { id, staffCheck: 'queried' };
      case 'grant_rates': {
        if (!RATES_RELATIONSHIPS.includes(l.relationship)) throw new BadRequestException('A tenant or occupier cannot be given the rates account. Change the relationship first if they own or manage the property.');
        const asmtId = dto?.assessmentId || (await this.tenant.query<any>(council,
          `SELECT ra.id FROM property.rate_assessment ra WHERE ra.is_active AND (ra.property_id=$1 OR EXISTS (SELECT 1 FROM property.rate_assessment_property rap WHERE rap.assessment_id=ra.id AND rap.property_id=$1)) ORDER BY ra.assessment_number LIMIT 2`,
          [l.property_id])).map((r: any) => r.id).reduce((acc: any, v: any, _i: number, arr: any[]) => (arr.length === 1 ? v : acc), null);
        if (!asmtId) throw new BadRequestException('Choose which rates assessment this resident should see');
        const ok = (await this.tenant.query<any>(council,
          `SELECT 1 FROM property.rate_assessment ra WHERE ra.id=$1 AND ra.is_active AND (ra.property_id=$2 OR EXISTS (SELECT 1 FROM property.rate_assessment_property rap WHERE rap.assessment_id=ra.id AND rap.property_id=$2))`,
          [asmtId, l.property_id]))[0];
        if (!ok) throw new BadRequestException('That assessment is not for this property');
        if (!note) throw new BadRequestException('Record how you confirmed the resident is entitled to the rates account');
        await this.tenant.withUser(council, userId, async (c) => {
          await c.query(
            `UPDATE property.portal_property_link
                SET rates_status='verified', rates_assessment_id=$2, rates_verified_at=now(), rates_verified_method='staff',
                    failed_attempts=0, locked_until=NULL, staff_check='confirmed', staff_checked_by=$3, staff_checked_at=now(), staff_note=$4
              WHERE id=$1`, [id, asmtId, userId, note]);
          await event(c, 'staff_rates_granted', note);
        });
        await this.notify(council, l.customer_id, 'Your rates account is now in the app',
          `The council has confirmed your rates account for ${l.address}. You can now see the balance and pay through the app.`, 'Properties', id);
        return { id, ratesStatus: 'verified' };
      }
      case 'remove_rates':
        if (!note) throw new BadRequestException('Record why the rates account is being removed');
        await this.tenant.withUser(council, userId, async (c) => {
          await c.query(
            `UPDATE property.portal_property_link
                SET rates_status = CASE WHEN relationship IN ('owner','agent') THEN 'unverified' ELSE 'not_applicable' END,
                    rates_assessment_id=NULL, rates_verified_at=NULL, rates_verified_method=NULL, name_matches=NULL,
                    staff_check='queried', staff_checked_by=$2, staff_checked_at=now(), staff_note=$3
              WHERE id=$1`, [id, userId, note]);
          await event(c, 'staff_rates_removed', note);
        });
        return { id, ratesStatus: 'unverified' };
      case 'unlock':
        await this.tenant.withUser(council, userId, async (c) => {
          await c.query(
            `UPDATE property.portal_property_link SET failed_attempts=0, locked_until=NULL,
                    rates_status = CASE WHEN rates_status IN ('locked','staff_check') THEN 'unverified' ELSE rates_status END
              WHERE id=$1`, [id]);
          await event(c, 'staff_confirmed', note || 'Rates check unlocked by an officer.');
        });
        return { id, ratesStatus: 'unverified' };
      case 'record': {
        // Promote into the council's own register. The officer has satisfied themselves; this is their act.
        const role = ROLE_FOR[l.relationship];
        if (!note) throw new BadRequestException('Record what you checked before adding this person to the property record');
        await this.tenant.withUser(council, userId, async (c) => {
          const existing = (await c.query(`SELECT id, is_current FROM property.property_role WHERE customer_id=$1 AND property_id=$2 ORDER BY is_current DESC LIMIT 1`, [l.customer_id, l.property_id])).rows[0];
          if (!existing) {
            await c.query(`INSERT INTO property.property_role (property_id, customer_id, role) VALUES ($1,$2,$3)`, [l.property_id, l.customer_id, role]);
          } else if (!existing.is_current) {
            await c.query(`UPDATE property.property_role SET is_current=true, end_date=NULL, role=$2 WHERE id=$1`, [existing.id, role]);
          }
          await c.query(
            `UPDATE property.portal_property_link SET staff_check='recorded', staff_checked_by=$2, staff_checked_at=now(), staff_note=$3,
                    status='ended', ended_at=now(), ended_by='staff', end_reason='Added to the council''s property record.'
              WHERE id=$1`, [id, userId, note]);
          await event(c, 'staff_recorded', `${note} (recorded as ${role})`);
        });
        return { id, staffCheck: 'recorded', role };
      }
      case 'end':
        if (!note) throw new BadRequestException('Record why the link is being removed. The resident is told the property was removed, not this note.');
        await this.end(council, id, 'staff', note, userId);
        await this.notify(council, l.customer_id, 'A property was removed from your account',
          `The council has removed ${l.address} from your app account. Contact the council if you think this is a mistake.`, 'Properties', id);
        return { id, status: 'ended' };
      default:
        throw new BadRequestException('Choose confirm, query, grant_rates, remove_rates, unlock, record or end');
    }
  }

  private async notify(council: string, customerId: string, title: string, body: string, screen: string, id: string) {
    try {
      await this.notifications.notifyCustomer(council, {
        customerId, categoryCode: 'service_updates', topicCode: 'rates', title, body,
        linkScreen: screen, linkParams: {}, moduleCode: 'customers', sourceRecordId: id, eventKey: 'property_link.reviewed',
      });
    } catch { /* the act stands; the notice is best effort, as with property claims */ }
  }

  /** Refuse a resident write on a link that is not theirs. Thin, but named, so it reads at the call site. */
  assertOwn(l: any, customerId: string) { if (!l || l.customer_id !== customerId) throw new ForbiddenException('That property is not linked to your account'); }
}
