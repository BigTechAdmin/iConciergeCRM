import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RatesService } from '../rates/rates.service';
import { PlanningService } from '../planning/planning.service';
import { normaliseAssessment, parseMoney } from '../customers/property-links.service';
import { buildPdf } from '../common/pdf';
import { htmlToBlocks, htmlTitle } from '../common/html-print';

const MAX_ATTEMPTS = 5;
const LOCK_HOURS = 24;
const FAIL = 'Those details do not match a current rates notice.';

/**
 * THE COUNCIL'S OWN RESIDENT PORTAL, FOR A VERIFIED RATEPAYER (WP17.02,
 * WP17.10, WP17.14; migration 0332).
 *
 * The portal is an integration client with integration.citizen. It proves a
 * citizen holds the rates notice (assessment number and latest notice amount,
 * the proof LGERP's own app uses), and is given a link to that one assessment.
 * Everything after is read through the link:
 *
 *   - the assessment, its property and its balance;
 *   - its transactions and instalments;
 *   - its notices, and each notice as a PDF;
 *   - service requests lodged by the property's owners or ratepayers, as
 *     status only, never another person's name or report;
 *   - development applications on the property, which are public anyway.
 *
 * The refusal on a wrong proof never says which half was wrong, for the
 * reason property-links.service.ts gives. Every read is limited to the
 * link's assessment and the client that made the link.
 */
@Injectable()
export class CitizenService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService, private readonly planning: PlanningService) {}

  private async clientOf(council: string, user: any): Promise<string> {
    const id = user?.integration?.clientId;
    if (!id) throw new ForbiddenException('Only an integration client can act for a citizen. Staff use the Rates screens.');
    return id;
  }

  async verify(council: string, user: any, dto: any) {
    const clientId = await this.clientOf(council, user);
    const key = normaliseAssessment(dto?.assessmentNumber);
    const amount = parseMoney(dto?.noticeAmount);
    if (!key) throw new BadRequestException('assessmentNumber is required.');
    if (amount == null) throw new BadRequestException('noticeAmount is required: the total on the most recent rates notice, for example 1234.56.');
    const att = (await this.tenant.query<any>(council,
      `SELECT failed, locked_until FROM property.citizen_link_attempt WHERE client_id=$1 AND assessment_key=$2`, [clientId, key]))[0];
    if (att?.locked_until && new Date(att.locked_until) > new Date()) {
      throw new BadRequestException(`Too many attempts for this assessment. Try again after ${new Date(att.locked_until).toISOString()}, or the citizen can contact the council.`);
    }
    const asmt = (await this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number AS number,
              (SELECT n.amount::numeric FROM property.rate_notice n
                WHERE n.assessment_id = ra.id AND n.status IN ('issued','sent')
                ORDER BY n.issued_date DESC, n.created_at DESC LIMIT 1) AS notice
         FROM property.rate_assessment ra
        WHERE ra.is_active AND upper(regexp_replace(ra.assessment_number, '[^A-Za-z0-9]', '', 'g')) = $1
        LIMIT 1`, [key]))[0];
    const matched = !!asmt && asmt.notice != null && Math.abs(Number(asmt.notice) - amount) < 0.005;
    if (!matched) {
      const failed = Number(att?.failed || 0) + 1;
      const lock = failed >= MAX_ATTEMPTS;
      await this.tenant.query(council,
        `INSERT INTO property.citizen_link_attempt (client_id, assessment_key, failed, locked_until, updated_at)
         VALUES ($1,$2,$3, CASE WHEN $4::boolean THEN now() + make_interval(hours => $5::int) END, now())
         ON CONFLICT (client_id, assessment_key) DO UPDATE SET failed = EXCLUDED.failed, locked_until = EXCLUDED.locked_until, updated_at = now()`,
        [clientId, key, lock ? 0 : failed, lock, LOCK_HOURS]);
      throw new BadRequestException(lock ? `${FAIL} The check for this assessment is now locked for ${LOCK_HOURS} hours.` : `${FAIL} ${MAX_ATTEMPTS - failed} attempt(s) left.`);
    }
    const link = await this.tenant.withUser(council, user?.id || null, async (c) => {
      await c.query(`DELETE FROM property.citizen_link_attempt WHERE client_id=$1 AND assessment_key=$2`, [clientId, key]);
      return (await c.query(
        `INSERT INTO property.citizen_link (client_id, external_ref, assessment_id) VALUES ($1,$2,$3) RETURNING id`,
        [clientId, dto?.externalRef ? String(dto.externalRef).slice(0, 200) : null, asmt.id])).rows[0].id;
    });
    return { linkId: link, ...(await this.summary(council, user, link)) };
  }

  /** The link, checked to be this client's and current. */
  private async link(council: string, user: any, linkId: string) {
    const clientId = await this.clientOf(council, user);
    const l = (await this.tenant.query<any>(council,
      `SELECT l.id, l.assessment_id FROM property.citizen_link l
        WHERE l.id::text=$1 AND l.client_id=$2 AND l.revoked_at IS NULL`, [linkId, clientId]))[0];
    if (!l) throw new NotFoundException('That citizen link does not exist, belongs to another client, or has been revoked.');
    await this.tenant.withUser(council, user?.id || null, (c) => c.query(`UPDATE property.citizen_link SET last_used_at=now() WHERE id=$1`, [l.id]));
    return l;
  }

  async summary(council: string, user: any, linkId: string) {
    const l = await this.link(council, user, linkId);
    const a = (await this.tenant.query<any>(council,
      `SELECT ra.assessment_number AS "assessmentNumber", ra.balance::float AS balance, p.formatted_address AS address,
              (SELECT json_build_object('dueDate', i.due_date, 'amount', i.amount::float) FROM property.assessment_instalment i
                WHERE i.assessment_id = ra.id AND i.due_date >= current_date ORDER BY i.due_date LIMIT 1) AS "nextInstalment"
         FROM property.rate_assessment ra LEFT JOIN property.property p ON p.id = ra.property_id WHERE ra.id=$1`, [l.assessment_id]))[0];
    return a;
  }

  async transactions(council: string, user: any, linkId: string, limit?: string, offset?: string) {
    const l = await this.link(council, user, linkId);
    const lim = Math.max(1, Math.min(Number(limit) || 100, 500)); const off = Math.max(0, Number(offset) || 0);
    const rows = await this.tenant.query<any>(council,
      `SELECT t.id, t.effective_date AS date, t.txn_type AS type, t.amount::float AS amount, t.method, t.reference
         FROM property.assessment_transaction t WHERE t.assessment_id=$1
        ORDER BY t.effective_date DESC, t.created_at DESC LIMIT $2 OFFSET $3`, [l.assessment_id, lim + 1, off]);
    return { items: rows.slice(0, lim), limit: lim, offset: off, more: rows.length > lim };
  }

  async instalments(council: string, user: any, linkId: string) {
    const l = await this.link(council, user, linkId);
    return this.tenant.query(council,
      `SELECT i.seq, i.due_date AS "dueDate", i.amount::float AS amount FROM property.assessment_instalment i
        WHERE i.assessment_id=$1 ORDER BY i.due_date DESC LIMIT 100`, [l.assessment_id]);
  }

  async notices(council: string, user: any, linkId: string) {
    const l = await this.link(council, user, linkId);
    return this.tenant.query(council,
      `SELECT n.id, n.notice_number AS "noticeNumber", n.notice_type AS type, n.issued_date AS "issuedDate", n.amount::float AS amount
         FROM property.rate_notice n WHERE n.assessment_id=$1 AND n.status IN ('issued','sent')
        ORDER BY n.issued_date DESC, n.created_at DESC LIMIT 200`, [l.assessment_id]);
  }

  /** One notice as a PDF, only if it is this link's assessment's and was issued. */
  async noticePdf(council: string, user: any, linkId: string, noticeId: string): Promise<{ pdf: Buffer; name: string }> {
    const l = await this.link(council, user, linkId);
    const n = (await this.tenant.query<any>(council,
      `SELECT id, notice_number FROM property.rate_notice WHERE id::text=$1 AND assessment_id=$2 AND status IN ('issued','sent')`, [noticeId, l.assessment_id]))[0];
    if (!n) throw new NotFoundException('That notice is not one of this assessment\'s issued notices.');
    const html = await this.rates.noticePrintHtml(council, n.id);
    const pdf = buildPdf(htmlToBlocks(html), { title: htmlTitle(html, `Rates notice ${n.notice_number || ''}`.trim()), author: 'LGERP', masthead: null, footer: null } as any);
    return { pdf, name: `rates-notice-${String(n.notice_number || n.id).replace(/[^A-Za-z0-9-]/g, '')}.pdf` };
  }

  /**
   * Requests lodged by the property's current owners or ratepayers: status
   * only. A request somebody else lodged about this property is not shown,
   * because that would tell an owner that a neighbour complained.
   */
  async requests(council: string, user: any, linkId: string) {
    const l = await this.link(council, user, linkId);
    return this.tenant.query(council,
      `SELECT sr.reference_number AS reference, t.name AS type, s.name AS status, s.is_final AS finished,
              sr.received_date AS "lodgedDate", sr.finalised_date AS "finishedDate"
         FROM property.service_request sr
         JOIN property.rate_assessment ra ON ra.id = $1
         LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
         LEFT JOIN property.sr_status s ON s.id = sr.status_id
        WHERE sr.is_draft IS NOT TRUE
          AND sr.customer_id IN (SELECT pr.customer_id FROM property.property_role pr
                                  WHERE pr.property_id = ra.property_id AND pr.is_current AND pr.role IN ('owner','ratepayer'))
        ORDER BY sr.received_date DESC NULLS LAST LIMIT 200`, [l.assessment_id]);
  }

  /** Development applications on the property: the public tracker's facts only. */
  async applications(council: string, user: any, linkId: string) {
    const l = await this.link(council, user, linkId);
    return this.tenant.query(council,
      `SELECT DISTINCT a.application_number AS reference, ty.name AS type, st.name AS status, a.lodged_date AS "lodgedDate",
              a.determination, a.determination_date AS "determinationDate"
         FROM property.da_application a
         JOIN property.rate_assessment ra ON ra.id = $1
         LEFT JOIN property.da_application_type ty ON ty.id = a.type_id
         LEFT JOIN property.da_status st ON st.id = a.status_id
        WHERE a.property_id = ra.property_id
           OR a.id IN (SELECT ap.application_id FROM property.da_application_property ap WHERE ap.property_id = ra.property_id)
        ORDER BY a.lodged_date DESC NULLS LAST LIMIT 100`, [l.assessment_id]);
  }

  /* ---- WP14.09 Lodging an application through the council's own portal ----
     The types a citizen can lodge are the council's active ones for its state.
     The application is lodged on the linked assessment's property and nowhere
     else, so a portal cannot lodge against a property its citizen did not
     prove they hold. The applicant is who the portal says is applying, held as
     a name on the application and its party list, and not matched to anybody
     on the register: an officer does that at acceptance. */
  async applicationTypes(council: string, user: any, linkId: string) {
    await this.link(council, user, linkId);
    return this.tenant.query(council,
      `SELECT t.code, t.name, t.category, t.statutory_days AS "statutoryDays", t.days_basis AS "daysBasis",
              t.advertised_days AS "advertisedDays", t.requires_owner_consent AS "requiresOwnerConsent",
              t.default_fee AS "lodgementFee", t.description, t.legislation
         FROM property.da_application_type t WHERE t.is_active ORDER BY t.sort_order, t.name`);
  }

  async lodgeApplication(council: string, user: any, linkId: string, dto: any) {
    const l = await this.link(council, user, linkId);
    const code = String(dto?.typeCode || '').trim().toUpperCase();
    if (!code) throw new BadRequestException('typeCode is required: one of the codes from the application types route.');
    const name = String(dto?.applicantName || '').trim();
    const email = String(dto?.applicantEmail || '').trim();
    const description = String(dto?.description || '').trim();
    if (name.length < 2) throw new BadRequestException('applicantName is required.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new BadRequestException('applicantEmail is required, so the council can write to the applicant.');
    if (description.length < 5) throw new BadRequestException('description is required: what is proposed.');
    const type = (await this.tenant.query<any>(council,
      `SELECT id, requires_owner_consent FROM property.da_application_type WHERE upper(code)=$1 AND is_active`, [code]))[0];
    if (!type) throw new BadRequestException('That application type is not one this council takes. Read the application types route for the current list.');
    if (type.requires_owner_consent && dto?.ownerConsent !== true) {
      throw new BadRequestException('This type of application needs the owner\'s consent. Send ownerConsent: true once the owner has given it.');
    }
    const num = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
    for (const [k, v] of [['estimatedCost', dto?.estimatedCost], ['numberOfDwellings', dto?.numberOfDwellings], ['numberOfLots', dto?.numberOfLots], ['numberOfStoreys', dto?.numberOfStoreys]] as const) {
      const n = num(v);
      if (n != null && (!Number.isFinite(n) || n < 0)) throw new BadRequestException(`${k} must be a number of zero or more.`);
    }
    const a = (await this.tenant.query<any>(council,
      `SELECT ra.property_id, ra.ratepayer_customer_id FROM property.rate_assessment ra WHERE ra.id=$1`, [l.assessment_id]))[0];
    if (!a?.property_id) throw new BadRequestException('The linked assessment has no property to lodge against. The citizen can contact the council.');
    const ref = dto?.portalReference ? String(dto.portalReference).slice(0, 120) : null;
    if (ref) {
      const dup = (await this.tenant.query<any>(council,
        `SELECT application_number FROM property.da_application WHERE portal_reference=$1 AND source='online'`, [ref]))[0];
      if (dup) return { reference: dup.application_number, duplicate: true };
    }
    const contact = [email, dto?.applicantPhone ? String(dto.applicantPhone).slice(0, 40) : null].filter(Boolean).join(', ');
    const res: any = await this.planning.lodge(council, user?.id || null, {
      typeId: type.id, source: 'online', portalReference: ref, propertyId: a.property_id,
      ownerCustomerId: a.ratepayer_customer_id || null, applicantName: name.slice(0, 200),
      ownerConsent: dto?.ownerConsent === true, description: description.slice(0, 4000),
      estimatedCost: num(dto?.estimatedCost) ?? 0, numberOfDwellings: num(dto?.numberOfDwellings),
      numberOfLots: num(dto?.numberOfLots), numberOfStoreys: num(dto?.numberOfStoreys),
      notes: `Lodged online. Applicant contact: ${contact}.`,
    });
    const id = res?.id || res?.application?.id;
    const out = (await this.tenant.query<any>(council,
      `SELECT a.application_number AS reference, t.name AS type, st.name AS status, a.lodged_date AS "lodgedDate",
              a.statutory_days AS "statutoryDays", a.days_basis AS "daysBasis", a.fee_total AS "feeTotal"
         FROM property.da_application a LEFT JOIN property.da_application_type t ON t.id=a.type_id
         LEFT JOIN property.da_status st ON st.id=a.status_id WHERE a.id=$1`, [id]))[0];
    return out;
  }

  async revoke(council: string, user: any, linkId: string, reason?: string) {
    const l = await this.link(council, user, linkId);
    await this.tenant.withUser(council, user?.id || null, (c) => c.query(
      `UPDATE property.citizen_link SET revoked_at=now(), revoked_reason=$2 WHERE id=$1`, [l.id, reason || 'Revoked by the portal']));
    return { ok: true };
  }
}
