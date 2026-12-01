import { Injectable, BadRequestException, NotFoundException, Optional } from '@nestjs/common';
import { SubBrandsService } from '../subbrands/sub-brands.service';
import { EmailService } from '../email/email.service';
import { JobService } from '../jobs/job.service';
import { TenantService } from '../database/tenant.service';
import { RegisterCount } from '../common/register-cap';
// The ONE password implementation. See registerParticipant for why this store —
// the third one in the product — was the one with no rules at all.
import { passwords } from '../identity/password-store';

import { round2 } from '../common/money';
/* =============================================================================
 * CommunityService — Community & Stakeholder Engagement CRM.
 *
 * A central, secure contact database for the Customer Experience team: the
 * organisations Council engages with (charities, schools, consulates, resident
 * groups, clubs, committees), the people who represent them, and the segments
 * (the old spreadsheet's tag columns) used to filter and target them.
 *
 * On top of the register it provides the things the team asked for:
 *   • mail-out + SMS campaigns to a chosen segment, with a per-recipient log;
 *   • event / deadline reminders;
 *   • a periodic "please confirm your details" prompt that flags stale contacts.
 *
 * Messaging runs in SIMULATOR mode by default (nothing actually leaves the
 * building): a send resolves the audience, writes a per-recipient row and logs
 * an outbound entry on each contact's communications timeline. Flipping the
 * gateway to 'live' is where a real email/SMS provider would be wired in.
 * ===========================================================================*/


/** How many free-text answers the project report carries inline per question.
 *  The rest are reachable through questionResponses() and the export — see the
 *  note at the free-text branch of projectReport. */
const TEXT_ANSWER_PAGE = 50;

/**
 * THE THREE CEILINGS IN THIS MODULE, NAMED ONCE EACH.
 *
 * Each is paired with a count endpoint over the same predicate, so the register
 * can say how many rows it is NOT showing. See common/register-cap.ts for why the
 * count is a separate call and why the total always comes from the database
 * rather than from a reduce over the rows that came back.
 *
 * `contactsCap` takes the caller's own limit into account, because the contacts
 * register lets a caller ask for more (up to 2,000) and a cap the screen reports
 * has to be the cap that was actually applied - a notice quoting 500 over a page
 * of 2,000 is a new wrong number in place of the old one.
 */
const CONTACTS_CAP = 500;
const CONTACTS_CAP_MAX = 2000;
const contactsCap = (filter: any) => Math.max(1, Math.min(Number(filter?.limit) || CONTACTS_CAP, CONTACTS_CAP_MAX));
/** The Have Your Say membership register. */
const PARTICIPANTS_CAP = 2000;
/** The comment moderation queue, across every consultation. */
const COMMENTS_CAP = 500;

/* -----------------------------------------------------------------------------
 * WHAT IS IN THE WAY OF A DELETE, COUNTED.
 *
 * The three delete methods below all ask the same question before they act: what
 * refers to this record, and how much of it. The counts are typed rather than
 * read off an untyped row because they are the numbers the refusal message
 * quotes back to the officer, and a count that silently became a string would
 * turn "23 contacts are tagged with it" into a sentence nobody can act on.
 * -------------------------------------------------------------------------- */

interface SegmentDependants {
  name: string;
  isActive: boolean;
  /** Every membership row, including tags held by inactive contacts. */
  contacts: number;
  /** Campaigns whose saved audience names this segment by id or by code. */
  campaigns: number;
  reminders: number;
}

interface OrganisationDependants {
  name: string;
  isActive: boolean;
  contacts: number;
  grants: number;
  events: number;
  attendees: number;
}

interface CampaignDependants {
  name: string;
  status: string;
  /** True once a send has stamped the campaign, whatever `status` says. */
  hasSentAt: boolean;
  isActive: boolean;
  recipients: number;
}

/**
 * What refers to one CONTACT, counted. The fourth delete in this family and the
 * only one that was ever reachable from a screen.
 *
 * The four numbers are the four things that outlive the person in the register:
 * public money paid to them, seats they held at council events, messages
 * addressed to them, and correspondence filed against their name. Anything above
 * zero is a refusal, and the number is quoted back so the officer can go and
 * look at what is in the way.
 */
interface ContactDependants {
  name: string;
  isActive: boolean;
  /** Grants applied for or awarded to this person by name. */
  grantCount: number;
  /** Seats held at council events, which are also the attendance headcounts. */
  attendanceCount: number;
  /** Rows in the per-recipient send log, each carrying the address used. */
  messageCount: number;
  /** Emails, SMS and notes filed against this contact's own timeline. */
  timelineCount: number;
}

/**
 * The dependant counts as SQL, written once and read by three callers: the
 * register list (so the grid can warn before the click), the contact detail (so
 * the drawer can), and the delete itself (so the refusal is counted against the
 * database rather than against whatever the screen last loaded).
 *
 * One fragment rather than three copies, because these numbers decide whether a
 * person's grant history survives, and three copies is how one of them quietly
 * stops counting something the other two still do.
 *
 * `property.communication` is polymorphic and has no foreign key to the contact,
 * so no constraint can ever see it. It is counted here for the reason 0245
 * counted a campaign's jsonb audience: the guard has to cover what refers to the
 * record, not only what the database is able to refuse on its own.
 *
 * The names carry a `Count` suffix because the contact DETAIL already returns a
 * `grants` array (the grant history tab reads it) and a `communications` array,
 * and a number quietly overwriting a list is how a screen starts rendering "3"
 * where a table of grants used to be.
 */
const contactDependantCounts = (alias: string) => `
  (SELECT count(*)::int FROM property.community_grant_history x WHERE x.contact_id=${alias}.id) AS "grantCount",
  (SELECT count(*)::int FROM property.community_event_attendee x WHERE x.contact_id=${alias}.id) AS "attendanceCount",
  (SELECT count(*)::int FROM property.community_campaign_recipient x WHERE x.contact_id=${alias}.id) AS "messageCount",
  (SELECT count(*)::int FROM property.communication x
     WHERE x.entity_code='community_contact' AND x.record_id=${alias}.id) AS "timelineCount"`;

/** A delete that removed the record. */
export interface SegmentDeleteResult { ok: true; deleted: true }
/** A delete that removed the record. */
export interface OrganisationDeleteResult { ok: true; deleted: true }
/** A delete that removed the record. */
export interface ContactDeleteResult { ok: true; deleted: true }
/**
 * What actually happened to a campaign: `deleted` for a draft that never went
 * anywhere, `archived` for one that did. The screen says which, so an officer is
 * never left guessing whether the send log is still there.
 */
export interface CampaignDeleteResult {
  ok: true;
  deleted: boolean;
  archived: boolean;
  /** Recipient rows preserved by the archive. Zero on a deleted draft. */
  recipients: number;
  name: string;
}

@Injectable()
export class CommunityService {
  constructor(
    private readonly tenant: TenantService,
    /* Build 44 (SRV-06, MKT-06): sub-brands scope who sees which segments and
       mail-outs, and a live email mail-out goes out in its brand's livery. */
    @Optional() private readonly brands?: SubBrandsService,
    @Optional() private readonly email?: EmailService,
    @Optional() private readonly jobs?: JobService,
  ) {}

  private scopeOf(council: string, user: string | null | undefined) { return this.brands && user ? this.brands.scope(council, user) : Promise.resolve(null); }

  /** A scoped officer's audience must name segments, every one of them in their brand. */
  private async assertAudience(council: string, user: string | null | undefined, audience: any) {
    const scope = await this.scopeOf(council, user);
    if (!scope) return;
    const ids: string[] = Array.isArray(audience?.segmentIds) ? audience.segmentIds.map(String) : [];
    const codes: string[] = Array.isArray(audience?.segmentCodes) ? audience.segmentCodes.map(String) : [];
    if (!ids.length && !codes.length) throw new BadRequestException('Choose one of your brand\'s lists. You manage one brand, so a mail-out goes to its lists and not to the whole register.');
    const segs = await this.tenant.query<any>(council, `SELECT id, sub_brand_id FROM property.community_segment WHERE id::text = ANY($1::text[]) OR code::text = ANY($2::text[])`, [ids, codes]);
    if (segs.length < new Set([...ids, ...codes]).size || segs.some((g: any) => !g.sub_brand_id || !scope.includes(g.sub_brand_id))) throw new NotFoundException('One of those lists was not found.');
  }

  // ===========================================================================
  //  Settings
  // ===========================================================================
  async getSettings(council: string) {
    const rows = await this.tenant.query(council,
      `SELECT email_from_name AS "emailFromName", email_from_address AS "emailFromAddress",
              sms_sender_id AS "smsSenderId", gateway_mode AS "gatewayMode",
              update_prompt_months AS "updatePromptMonths"
         FROM property.community_settings WHERE id=1`);
    return rows[0] || null;
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.community_settings SET
           email_from_name=COALESCE($1, email_from_name),
           email_from_address=COALESCE($2, email_from_address),
           sms_sender_id=COALESCE($3, sms_sender_id),
           gateway_mode=COALESCE($4, gateway_mode),
           update_prompt_months=COALESCE($5, update_prompt_months)
         WHERE id=1`,
        [dto.emailFromName ?? null, dto.emailFromAddress ?? null, dto.smsSenderId ?? null,
         ['simulator', 'live'].includes(dto.gatewayMode) ? dto.gatewayMode : null,
         dto.updatePromptMonths != null && dto.updatePromptMonths !== '' ? Math.max(1, Math.min(60, Math.round(Number(dto.updatePromptMonths)))) : null]);
      return this.getSettings(council);
    });
  }

  // ===========================================================================
  //  Segments (the spreadsheet's tag columns)
  // ===========================================================================
  async listSegments(council: string, user?: string | null) {
    const scope = await this.scopeOf(council, user);
    return this.tenant.query(council,
      `SELECT s.id, s.code, s.name, s.grouping, s.description, s.sort_order AS "sortOrder", s.is_active AS "isActive",
              s.sub_brand_id AS "subBrandId", b.name AS "brand",
              (SELECT count(*)::int FROM property.community_contact_segment cs
                 JOIN property.community_contact c ON c.id=cs.contact_id AND c.is_active
                WHERE cs.segment_id=s.id) AS "contactCount"
         FROM property.community_segment s LEFT JOIN property.sub_brand b ON b.id=s.sub_brand_id
        ${scope ? 'WHERE s.sub_brand_id = ANY($1::uuid[])' : ''}
        ORDER BY s.sort_order, s.name`, scope ? [scope] : []);
  }
  async saveSegment(council: string, user: string | null, dto: any) {
    if (!dto.name) throw new BadRequestException('A segment needs a name');
    const scope = await this.scopeOf(council, user);
    let brand: string | null = null;
    if (dto.id) {
      const [cur] = await this.tenant.query<any>(council, `SELECT sub_brand_id FROM property.community_segment WHERE id=$1`, [dto.id]);
      if (!cur) throw new NotFoundException('Segment not found');
      this.brands?.assertMay(scope, cur.sub_brand_id, 'that segment');
      brand = dto.subBrandId === undefined ? cur.sub_brand_id : (this.brands ? this.brands.brandFor(scope, dto.subBrandId) : null);
    } else brand = this.brands ? this.brands.brandFor(scope, dto.subBrandId) : null;
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(
          `UPDATE property.community_segment SET name=$2, grouping=$3, description=$4, sort_order=$5, is_active=$6, sub_brand_id=$7 WHERE id=$1`,
          [dto.id, dto.name, dto.grouping || null, dto.description || null, dto.sortOrder ?? 100, dto.isActive === false ? false : true, brand]);
        return { id: dto.id };
      }
      const code = dto.code || ('SEG_' + String(dto.name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40));
      const r = await c.query(
        `INSERT INTO property.community_segment (code, name, grouping, description, sort_order, is_active, sub_brand_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [code, dto.name, dto.grouping || null, dto.description || null, dto.sortOrder ?? 100, dto.isActive === false ? false : true, brand]);
      return { id: r.rows[0].id, code };
    });
  }
  /**
   * Delete a segment that nothing is using, and refuse one that something is.
   *
   * THE FAILURE THIS PREVENTS. `community_contact_segment` used to cascade off
   * the segment, so deleting "Resident Groups" quietly took the tag off all
   * eleven hundred contacts who carried it. Nothing said so, nothing could be
   * put back, and the loss only showed up the next time somebody tried to send
   * to that list and reached nobody.
   *
   * WHY A REFUSAL AND NOT A SOFT DELETE. The segment editor has offered an
   * Active tick box since the module shipped, and unticking it is already the
   * right answer: the segment stops being offered on new mail-outs and reminders
   * and every contact keeps its tag. Adding a second retirement mechanism beside
   * that one would mean two ways to put a segment out of use that behave
   * differently, which is how a team ends up unsure which of them is the real
   * one. So the delete is kept for the case it is honestly for, a code somebody
   * mistyped last week that nothing has ever used, and everything else is
   * refused and pointed at the control that already exists.
   *
   * THE CAMPAIGN AND REMINDER COUNTS. An audience is stored as a jsonb filter
   * naming segment ids or codes, which is not a foreign key and so is not caught
   * by the constraint. A SENT campaign's audience is the record of who the
   * council chose to write to; deleting the segment it names leaves that record
   * pointing at nothing, which is a quieter version of the same loss.
   */
  async deleteSegment(council: string, user: string | null, id: string) {
    const scope = await this.scopeOf(council, user);
    if (scope) {
      const [cur] = await this.tenant.query<any>(council, `SELECT sub_brand_id FROM property.community_segment WHERE id=$1`, [id]);
      this.brands?.assertMay(scope, cur?.sub_brand_id, 'that segment');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const seg = (await c.query(
        `SELECT s.name, s.is_active AS "isActive",
                -- Every membership row, not just the active contacts the segment
                -- list counts: an inactive contact's tag is destroyed by the
                -- cascade exactly the same way, and it is how the team finds that
                -- person again if they come back.
                (SELECT count(*)::int FROM property.community_contact_segment cs WHERE cs.segment_id=s.id) AS "contacts",
                (SELECT count(*)::int FROM property.community_campaign m
                   WHERE m.audience->'segmentIds' @> to_jsonb(s.id::text)
                      OR m.audience->'segmentCodes' @> to_jsonb(s.code::text)) AS "campaigns",
                (SELECT count(*)::int FROM property.community_reminder m
                   WHERE m.audience->'segmentIds' @> to_jsonb(s.id::text)
                      OR m.audience->'segmentCodes' @> to_jsonb(s.code::text)) AS "reminders"
           FROM property.community_segment s WHERE s.id=$1`, [id])).rows[0] as SegmentDependants | undefined;
      if (!seg) throw new NotFoundException('Segment not found');

      const blocking: string[] = [];
      if (seg.contacts > 0) blocking.push(`${seg.contacts} contact${seg.contacts === 1 ? ' is' : 's are'} tagged with it`);
      if (seg.campaigns > 0) blocking.push(`${seg.campaigns} mail-out${seg.campaigns === 1 ? '' : 's'} targeted it`);
      if (seg.reminders > 0) blocking.push(`${seg.reminders} reminder${seg.reminders === 1 ? '' : 's'} send${seg.reminders === 1 ? 's' : ''} to it`);
      if (blocking.length) {
        throw new BadRequestException(
          `“${seg.name}” is in use and cannot be deleted: ${blocking.join(', ')}. `
          + 'Untick Active on the segment instead. It stops being offered on new mail-outs and reminders, '
          + 'and everyone keeps their tag.');
      }
      await c.query(`DELETE FROM property.community_segment WHERE id=$1`, [id]);
      return { ok: true, deleted: true } as SegmentDeleteResult;
    });
  }

  // ===========================================================================
  //  Organisations
  // ===========================================================================
  listOrganisations(council: string, opts: { q?: string; orgType?: string; inLga?: boolean } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (opts.q) { params.push(`%${opts.q}%`); where.push(`(o.name ILIKE $${params.length} OR o.industry ILIKE $${params.length} OR o.suburb ILIKE $${params.length})`); }
    if (opts.orgType) { params.push(opts.orgType); where.push(`o.org_type=$${params.length}`); }
    if (opts.inLga != null) { params.push(opts.inLga); where.push(`o.in_lga=$${params.length}`); }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    return this.tenant.query(council,
      `SELECT o.id, o.name, o.org_type AS "orgType", o.industry, o.website, o.email, o.phone,
              o.suburb, o.state, o.postcode, o.in_lga AS "inLga", o.is_active AS "isActive",
              (SELECT count(*)::int FROM property.community_contact c WHERE c.organisation_id=o.id AND c.is_active) AS "contactCount"
         FROM property.community_organisation o ${w}
        ORDER BY o.name`, params);
  }
  async getOrganisation(council: string, id: string) {
    const org = (await this.tenant.query(council,
      `SELECT id, name, org_type AS "orgType", industry, website, email, phone,
              address_line1 AS "addressLine1", address_line2 AS "addressLine2", suburb, state, postcode,
              in_lga AS "inLga", source, notes, is_active AS "isActive"
         FROM property.community_organisation WHERE id=$1`, [id]))[0];
    if (!org) throw new NotFoundException('Organisation not found');
    org.contacts = await this.tenant.query(council,
      `SELECT id, title, first_name AS "firstName", surname, position, email, mobile
         FROM property.community_contact WHERE organisation_id=$1 AND is_active ORDER BY surname, first_name`, [id]);
    org.grants = await this.listGrantsFor(council, { organisationId: id });
    return org;
  }
  async saveOrganisation(council: string, user: string | null, dto: any) {
    if (!dto.name) throw new BadRequestException('An organisation needs a name');
    const f = [dto.name, dto.orgType || null, dto.industry || null, dto.website || null, dto.email || null, dto.phone || null,
      dto.addressLine1 || null, dto.addressLine2 || null, dto.suburb || null, dto.state || 'NSW', dto.postcode || null,
      dto.inLga == null ? null : dto.inLga === true, dto.source || null, dto.notes || null, dto.isActive === false ? false : true];
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(
          `UPDATE property.community_organisation SET name=$2, org_type=$3, industry=$4, website=$5, email=$6, phone=$7,
             address_line1=$8, address_line2=$9, suburb=$10, state=$11, postcode=$12, in_lga=$13, source=$14, notes=$15, is_active=$16
           WHERE id=$1`, [dto.id, ...f]);
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.community_organisation
           (name, org_type, industry, website, email, phone, address_line1, address_line2, suburb, state, postcode, in_lga, source, notes, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`, f);
      return { id: r.rows[0].id };
    });
  }
  /**
   * Delete an organisation nothing refers to, and refuse one that is referred to.
   *
   * THE FAILURE THIS PREVENTS. Deleting a hall-hiring club used to destroy its
   * grant history outright, because `community_grant_history.organisation_id`
   * cascaded: the program, the financial year, the amount and the decision date
   * for every grant the council ever awarded it. That is public money, and the
   * grant register is what a GIPA request is answered from. Its people, its
   * events and its seats at other people's events were merely detached, which is
   * its own loss, quieter and just as unrecoverable: the event that says the club
   * hired the hall stops saying who hired it.
   *
   * WHY A REFUSAL AND NOT A SOFT DELETE, THE SAME ANSWER AS SEGMENTS. The
   * organisation already has `is_active`, which the register lists on and which
   * the organisation drawer now exposes, and it already has the verify workflow
   * and the stale register that chase an organisation whose details have gone
   * quiet. Retiring one is a thing the module does; a second way to do it that
   * hides the record instead would sit beside the first and mean the same thing.
   * So an organisation somebody created twice, or typed wrong, and which nothing
   * has attached itself to, can still go. One with a history is refused, told
   * what is holding it, and pointed at the Active tick box.
   */
  async deleteOrganisation(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const org = (await c.query(
        `SELECT o.name, o.is_active AS "isActive",
                (SELECT count(*)::int FROM property.community_contact x WHERE x.organisation_id=o.id) AS "contacts",
                (SELECT count(*)::int FROM property.community_grant_history x WHERE x.organisation_id=o.id) AS "grants",
                (SELECT count(*)::int FROM property.community_event x WHERE x.organisation_id=o.id) AS "events",
                (SELECT count(*)::int FROM property.community_event_attendee x WHERE x.organisation_id=o.id) AS "attendees"
           FROM property.community_organisation o WHERE o.id=$1`, [id])).rows[0] as OrganisationDependants | undefined;
      if (!org) throw new NotFoundException('Organisation not found');

      const blocking: string[] = [];
      if (org.contacts > 0) blocking.push(`${org.contacts} contact${org.contacts === 1 ? '' : 's'}`);
      if (org.grants > 0) blocking.push(`${org.grants} grant record${org.grants === 1 ? '' : 's'}`);
      if (org.events > 0) blocking.push(`${org.events} event${org.events === 1 ? '' : 's'}`);
      if (org.attendees > 0) blocking.push(`${org.attendees} attendee record${org.attendees === 1 ? '' : 's'}`);
      if (blocking.length) {
        throw new BadRequestException(
          `“${org.name}” cannot be deleted: ${blocking.join(', ')} refer to it. `
          + 'Untick Active on the organisation instead. It drops out of the working register and off the '
          + 'reporting totals, and everything that names it keeps naming it.');
      }
      await c.query(`DELETE FROM property.community_organisation WHERE id=$1`, [id]);
      return { ok: true, deleted: true } as OrganisationDeleteResult;
    });
  }

  // ===========================================================================
  //  Contacts (with rich filtering)
  // ===========================================================================
  /** List/segment contacts. Filter by free text, segment(s), organisation type,
   *  in-LGA, suburb, consent, unsubscribe and "needs a details refresh". */

  /**
   * Hide a stakeholder's personal contact details from a caller who may see the
   * register but has not been granted `community.attendees`.
   *
   * WHY THE LIST STAYS AND ONLY THE DETAILS GO. The register is how a council
   * finds out who it already knows — which schools, which resident groups, who
   * the contact at the chamber of commerce is. That is useful to anybody working
   * on a project and it is not personal information. A named person's direct
   * email and mobile ARE, and until now every read-only community user could see
   * all of them for every stakeholder in the LGA. Removing the whole register to
   * fix that would take away the thing people actually use it for, so the names,
   * organisations, positions, suburbs and segments stay and the two fields that
   * are somebody's own contact route are masked.
   *
   * WHY THE ORGANISATION'S OWN EMAIL AND PHONE ARE NOT MASKED. A charity's
   * switchboard or a school's office address is business contact information a
   * council would print in a newsletter. Masking it would be security theatre
   * that annoys the people it is meant to protect nobody from. The line is drawn
   * at a NAMED INDIVIDUAL's own details.
   *
   * The domain survives (`j•••@council.nsw.gov.au`) for the same reason the log
   * scrubber keeps it: an officer needs to know whether the contact they are
   * looking at is the one at the council or the one at the school, and the
   * domain answers that without handing over the address. `hasEmail` / `hasPhone`
   * / `hasMobile` tell the screen a route EXISTS, so it can show "hidden" rather
   * than an empty cell that reads as "we don't have one".
   *
   * This is presentation only. It is not a security boundary on its own — the
   * send paths, the attendee register and the export all check the permission
   * themselves, because a mask applied in one reader is one endpoint away from
   * being bypassed.
   */
  private static maskEmail(v: string | null): string | null {
    if (!v) return v;
    const at = v.lastIndexOf('@');
    if (at < 1) return '•••';
    return `${v[0]}•••${v.slice(at)}`;
  }
  private static maskPhone(v: string | null): string | null {
    if (!v) return v;
    const s = String(v).replace(/\s+/g, '');
    return s.length <= 3 ? '•••' : `•••${s.slice(-3)}`;
  }
  /** Mask the personal contact fields on one row, in place, and return it. */
  private static maskPersonRow(row: any): any {
    if (!row) return row;
    row.hasEmail = !!row.email; row.hasPhone = !!row.phone; row.hasMobile = !!row.mobile;
    row.contactDetailsMasked = true;
    row.email = CommunityService.maskEmail(row.email ?? null);
    row.phone = CommunityService.maskPhone(row.phone ?? null);
    row.mobile = CommunityService.maskPhone(row.mobile ?? null);
    return row;
  }

  /**
   * ONE PREDICATE FOR THE CONTACTS REGISTER AND THE COUNT BESIDE IT.
   *
   * Extracted, rather than left inside `listContacts`, because the count has to
   * mean exactly what the rows mean. A count with its own copy of "which contacts
   * are on the register" would be a second bug waiting: the heading would be
   * describing a different register from the one underneath it, which is worse
   * than no heading at all because it looks like an answer.
   *
   * The organisation join stays in both, because three of the filters
   * (`orgType`, the `q` search over the organisation's name, and the segment
   * test's sibling) reach through it, and a count that joined conditionally would
   * be a third thing to keep in step for no measurable gain on a table of
   * community contacts.
   */
  private contactsWhere(filter: any = {}) {
    const params: any[] = []; const where: string[] = [];
    const push = (v: any) => { params.push(v); return `$${params.length}`; };

    /*
     * RETIRED CONTACTS ARE OFF THE REGISTER, NOT OUT OF REACH.
     *
     * Unticking Active is what the delete refusal below tells an officer to do
     * instead, and until this filter existed doing it made the contact vanish
     * from the only screen that lists them, with no way back. A retirement
     * nobody can reverse is a delete wearing a different label, which is the
     * failure this whole family of changes exists to prevent. So the register
     * still shows only working contacts by default, because that is what it is
     * for, and `includeInactive` brings the retired ones back into view with
     * `isActive` on every row so the grid can mark them.
     */
    if (filter.includeInactive !== true && filter.includeInactive !== 'true') where.push('c.is_active');

    /* ONE PREDICATE ON ONE TABLE. See migration 0273 for the measurements.
       This was five ILIKEs with leading wildcards ORed across two joined tables,
       which no index can serve - the same shape migration 0265 was written about
       for service requests, and it arrived here the moment this search moved from
       the browser to the server. On the 40,000-contact scale database the list was
       88 ms and the count over the same filter 119 ms, and both re-run on every
       settled keystroke because a count that does not match the filter counts
       nothing; with the concurrency this deployment expects, that is how 0265's
       failure happened the first time.
       `search_text` carries the first name, surname, email, position and the
       organisation's name on the contact row, maintained by trigger (including on a
       rename of the organisation), so the planner can use the trigram index for a
       selective term and the surname index for a broad one. Measured after: the
       list 0.8 ms and the count 1.0 ms for a typed name; a term matching nearly the
       whole directory still costs the count 36 ms, which is the cost of counting
       39,200 rows rather than a scan the planner was forced into, and the list
       beside it stays at 1.1 ms. */
    if (filter.q) { const p = push(`%${filter.q}%`); where.push(`c.search_text ILIKE ${p}`); }
    if (filter.organisationId) where.push(`c.organisation_id=${push(filter.organisationId)}`);
    if (filter.orgType) where.push(`o.org_type=${push(filter.orgType)}`);
    if (filter.inLga != null) where.push(`c.in_lga=${push(filter.inLga === true || filter.inLga === 'true')}`);
    if (filter.suburb) where.push(`c.suburb ILIKE ${push(`%${filter.suburb}%`)}`);
    if (filter.unsubscribed === true || filter.unsubscribed === 'true') where.push(`c.unsubscribed`);
    else if (filter.unsubscribed === false || filter.unsubscribed === 'false') where.push(`NOT c.unsubscribed`);

    // Segment filter — match ANY of the given segment ids/codes.
    const segIds: string[] = Array.isArray(filter.segmentIds) ? filter.segmentIds : [];
    const segCodes: string[] = Array.isArray(filter.segmentCodes) ? filter.segmentCodes : [];
    if (segIds.length || segCodes.length) {
      const conds: string[] = [];
      if (segIds.length) conds.push(`cs.segment_id = ANY(${push(segIds)}::uuid[])`);
      if (segCodes.length) conds.push(`s.code = ANY(${push(segCodes)}::citext[])`);
      where.push(`EXISTS (SELECT 1 FROM property.community_contact_segment cs
                            JOIN property.community_segment s ON s.id=cs.segment_id
                           WHERE cs.contact_id=c.id AND (${conds.join(' OR ')}))`);
    }
    // "Needs update": never verified, or verified longer ago than the configured window.
    if (filter.needsUpdate === true || filter.needsUpdate === 'true') {
      where.push(`(c.last_verified_at IS NULL OR c.last_verified_at <
                   now() - ((SELECT update_prompt_months FROM property.community_settings WHERE id=1) || ' months')::interval)`);
    }

    return { wsql: where.length ? where.join(' AND ') : 'true', params };
  }

  async listContacts(council: string, filter: any = {}, opts: { mask?: boolean } = {}) {
    const { wsql, params } = this.contactsWhere(filter);
    const rows = await this.tenant.query(council,
      `SELECT c.id, c.title, c.first_name AS "firstName", c.surname, c.position,
              c.email, c.phone, c.mobile, c.suburb, c.state, c.postcode, c.in_lga AS "inLga",
              c.preferred_channel AS "preferredChannel", c.consent_email AS "consentEmail", c.consent_sms AS "consentSms",
              c.unsubscribed, c.last_verified_at AS "lastVerifiedAt", c.date_entered AS "dateEntered",
              c.is_active AS "isActive",
              o.id AS "organisationId", o.name AS "organisation", o.org_type AS "orgType",
              (c.last_verified_at IS NULL OR c.last_verified_at <
                 now() - ((SELECT update_prompt_months FROM property.community_settings WHERE id=1) || ' months')::interval) AS "needsUpdate",
              (SELECT array_agg(s2.name ORDER BY s2.name) FROM property.community_contact_segment cs2
                 JOIN property.community_segment s2 ON s2.id=cs2.segment_id WHERE cs2.contact_id=c.id) AS "segments",
              ${contactDependantCounts('c')}
         FROM property.community_contact c
         LEFT JOIN property.community_organisation o ON o.id=c.organisation_id
        WHERE ${wsql}
        ORDER BY c.surname, c.first_name
        LIMIT ${contactsCap(filter)}`, params);
    return opts.mask ? rows.map((r: any) => CommunityService.maskPersonRow(r)) : rows;
  }

  /**
   * How many contacts the register's filters really match.
   *
   * The register returns 500 and the grid filtered, sorted and paged THOSE in the
   * browser. A council's community contact directory is every named person at
   * every school, sporting club, chamber of commerce, progress association,
   * church, service club, agency and business it deals with, plus the people who
   * have asked to be kept informed - it does not stay under five hundred, and it
   * is precisely the register somebody searches by name. So an officer looking up
   * the contact for a club in the far half of the alphabet typed the name into the
   * column filter and was told the council does not know them. It does.
   *
   * A bare count over the same predicate, on its own endpoint, called once when
   * the screen opens rather than on every keystroke. The free-text search now runs
   * on the SERVER for the same reason the count exists, so the register's one
   * search box reaches the whole directory rather than the page.
   */
  async contactsCount(council: string, filter: any = {}): Promise<RegisterCount> {
    const { wsql, params } = this.contactsWhere(filter);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.community_contact c
         LEFT JOIN property.community_organisation o ON o.id=c.organisation_id
        WHERE ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: contactsCap(filter) };
  }

  async getContact(council: string, id: string, opts: { mask?: boolean } = {}) {
    const c = (await this.tenant.query(council,
      `SELECT c.id, c.organisation_id AS "organisationId", o.name AS "organisation",
              c.title, c.first_name AS "firstName", c.surname, c.position, c.email, c.phone, c.mobile,
              c.address_line1 AS "addressLine1", c.address_line2 AS "addressLine2", c.suburb, c.state, c.postcode,
              c.in_lga AS "inLga", c.website, c.preferred_channel AS "preferredChannel",
              c.consent_email AS "consentEmail", c.consent_sms AS "consentSms", c.unsubscribed,
              c.source, c.notes, c.last_verified_at AS "lastVerifiedAt",
              c.date_entered AS "dateEntered", c.is_active AS "isActive",
              ${contactDependantCounts('c')}
         FROM property.community_contact c
         LEFT JOIN property.community_organisation o ON o.id=c.organisation_id
        WHERE c.id=$1`, [id]))[0];
    if (!c) throw new NotFoundException('Contact not found');
    c.segments = await this.tenant.query(council,
      `SELECT s.id, s.code, s.name, s.grouping FROM property.community_contact_segment cs
         JOIN property.community_segment s ON s.id=cs.segment_id
        WHERE cs.contact_id=$1 ORDER BY s.sort_order, s.name`, [id]);
    c.grants = await this.listGrantsFor(council, { contactId: id });
    c.communications = await this.tenant.query(council,
      `SELECT id, kind, direction, subject, body, occurred_at AS "occurredAt"
         FROM property.communication WHERE entity_code='community_contact' AND record_id=$1
        ORDER BY occurred_at DESC LIMIT 100`, [id]);
    if (opts.mask) {
      CommunityService.maskPersonRow(c);
      // The message BODIES go too, and that is the point rather than an extra.
      // A mask on the email field that leaves the same address quoted two lines
      // below in "Dear Jane, we'll write to you at jane@…" is not a mask, it is
      // a decoration. The subject, direction, kind and date stay, so an officer
      // can still see that the council has been in touch and when — which is
      // what the timeline is for at this permission level.
      c.communications = (c.communications || []).map((m: any) => ({ ...m, body: null, bodyHidden: true }));
      // Free-text notes about a person are written by officers and routinely
      // carry a phone number or "call her on the mobile, not the office line".
      c.notes = null;
      c.notesHidden = true;
    }
    return c;
  }

  async saveContact(council: string, user: string | null, dto: any) {
    if (!dto.firstName && !dto.surname) throw new BadRequestException('A contact needs a name');
    const f = [dto.organisationId || null, dto.title || null, dto.firstName || null, dto.surname || null, dto.position || null,
      dto.email || null, dto.phone || null, dto.mobile || null, dto.addressLine1 || null, dto.addressLine2 || null,
      dto.suburb || null, dto.state || 'NSW', dto.postcode || null, dto.inLga == null ? null : dto.inLga === true,
      dto.website || null, ['email', 'sms', 'post'].includes(dto.preferredChannel) ? dto.preferredChannel : 'email',
      // CONSENT IS PRESERVED, NOT ASSUMED, under exactly the rule is_active
      // below it already followed, and for a sharper reason. These two were
      // `dto.consentX === false ? false : true`, so a caller that said nothing
      // about consent RE-GRANTED it: a contact who had opted out of email was
      // put back in the audience by any save that did not mention the field,
      // including the verify-details flow and the bulk tagger, neither of which
      // knows these columns exist. Null means "the caller said nothing", and the
      // statements below COALESCE it so the person's own decision stands.
      dto.consentEmail == null ? null : dto.consentEmail === true,
      dto.consentSms == null ? null : dto.consentSms === true,
      // Preserved, not assumed, exactly like the two consent columns above it and
      // `is_active` below. `unsubscribed` is the hard stop on every send path, so
      // a save that did not mention it REVOKED the person's opt-out and the next
      // mail-out reached them. Same shape, same fix, same statement.
      dto.unsubscribed == null ? null : dto.unsubscribed === true,
      dto.source || null, dto.notes || null,
      // RETIREMENT IS PRESERVED, NOT ASSUMED. Null means "the caller said nothing
      // about it", and the update COALESCEs it so the stored value stands. The
      // importer, the bulk tagger and the verify-details flow all write contacts
      // without knowing this field exists, and any of them defaulting it to true
      // would quietly put a retired person back on the register and back in the
      // audience of the next mail-out.
      dto.isActive == null ? null : dto.isActive === true];
    return this.tenant.withUser(council, user, async (c) => {
      let id: string;
      if (dto.id) {
        await c.query(
          `UPDATE property.community_contact SET organisation_id=$2, title=$3, first_name=$4, surname=$5, position=$6,
             email=$7, phone=$8, mobile=$9, address_line1=$10, address_line2=$11, suburb=$12, state=$13, postcode=$14,
             in_lga=$15, website=$16, preferred_channel=$17,
             consent_email=COALESCE($18, consent_email), consent_sms=COALESCE($19, consent_sms), unsubscribed=COALESCE($20, unsubscribed),
             source=$21, notes=$22, is_active=COALESCE($23, is_active) WHERE id=$1`, [dto.id, ...f]);
        id = dto.id;
      } else {
        const r = await c.query(
          `INSERT INTO property.community_contact
             (organisation_id, title, first_name, surname, position, email, phone, mobile, address_line1, address_line2,
              suburb, state, postcode, in_lga, website, preferred_channel, consent_email, consent_sms, unsubscribed, source, notes,
              is_active)
           /* A NEW contact with nothing said about consent gets false, which is
              the column default since 0282 and is stated here so the two agree.
              An officer entering a contact at the counter ticks the boxes the
              person agreed to; silence is not agreement. */
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,COALESCE($17,false),COALESCE($18,false),COALESCE($19,false),$20,$21,COALESCE($22, true)) RETURNING id`, f);
        id = r.rows[0].id;
      }
      // Optional: replace the contact's segment set when the caller supplies one.
      if (Array.isArray(dto.segmentIds)) {
        await c.query(`DELETE FROM property.community_contact_segment WHERE contact_id=$1`, [id]);
        for (const sid of dto.segmentIds) {
          if (!sid) continue;
          await c.query(`INSERT INTO property.community_contact_segment (contact_id, segment_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, sid]);
        }
      }
      return { id };
    });
  }
  /**
   * Delete a contact, which is almost always the wrong answer, and which until
   * now was the only one of these four deletes an officer could actually reach.
   *
   * THE FAILURE THIS PREVENTS. The contacts register offers Delete twice, in the
   * grid's row actions and in the drawer's footer, and both went to an unguarded
   * DELETE. `community_grant_history.contact_id` cascaded, so removing a person
   * destroyed every grant the council had ever recorded against them: the
   * program, the year, the amount, the decision date. That is public money paid
   * to a named individual and it is what a GIPA request is answered from.
   * `community_event_attendee.contact_id` cascaded too, which nobody had noticed,
   * so the same click also changed the attendance of meetings already held and
   * already reported. 0249 closes both at the database, and this is the guard
   * that gets there first and can say why.
   *
   * THE MESSAGES ARE NOT SAFE EITHER, EVEN THOUGH THEY SURVIVED. The send log
   * hung off the contact with SET NULL, so a recipient row outlived the delete
   * detached, still carrying `to_address`, the address the message actually went
   * to. That reads like the safe option and is the opposite of one: the privacy
   * module's erasure plan finds those rows THROUGH the contact's email address,
   * which is the only link there is, so a detached row can never be found again.
   * Deleting the contact leaves the person's email address written down in the
   * send log permanently beyond the reach of the one code path with the
   * authority to remove it. A delete that puts personal information out of an
   * erasure request's reach is not a safe delete.
   *
   * WHY A REFUSAL, THE SAME ANSWER AS SEGMENTS AND ORGANISATIONS, PLUS ONE. The
   * contact has carried `is_active` since the module shipped and the register
   * has always listed on it; the drawer now shows the tick box and
   * `includeInactive` brings a retired contact back into view, so retiring one
   * is a thing the module does and can undo. The extra route, which the other
   * three did not have, is that a contact is a PERSON: when it is the person
   * themselves asking to be removed, the answer is the privacy module's erasure,
   * which de-identifies the contact row and clears the addresses in the send log
   * while keeping the counts a council reports on. Both of those preserve more
   * than this button ever could, so the refusal names them.
   *
   * WHAT STILL GOES. A contact nothing refers to at all: the duplicate somebody
   * created this morning, the row typed against the wrong organisation. Segment
   * tags go with them, and that is deliberate, see 0249: a membership row says
   * "this person is on this list" and says nothing once the person is gone.
   */
  async deleteContact(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const p = (await c.query(
        `SELECT trim(both ' ' from concat_ws(' ', c.first_name, c.surname)) AS name,
                c.is_active AS "isActive",
                ${contactDependantCounts('c')}
           FROM property.community_contact c WHERE c.id=$1`, [id])).rows[0] as ContactDependants | undefined;
      if (!p) throw new NotFoundException('Contact not found');

      const blocking: string[] = [];
      if (p.grantCount > 0) blocking.push(`${p.grantCount} grant record${p.grantCount === 1 ? '' : 's'}`);
      if (p.attendanceCount > 0) blocking.push(`${p.attendanceCount} event attendance${p.attendanceCount === 1 ? '' : 's'}`);
      if (p.messageCount > 0) blocking.push(`${p.messageCount} mail-out message${p.messageCount === 1 ? '' : 's'}`);
      if (p.timelineCount > 0) blocking.push(`${p.timelineCount} logged message${p.timelineCount === 1 ? '' : 's'}`);
      if (blocking.length) {
        throw new BadRequestException(
          `${p.name || 'This contact'} cannot be deleted: ${blocking.join(', ')} refer to them. `
          + 'Untick Active on the contact instead. They come off the register and out of every audience, '
          + 'and their grants, event attendance and message history keep naming them. '
          + 'If the person has asked to be removed, use a privacy erasure request, which takes their details '
          + 'out of the record without destroying what the council has to be able to report.');
      }
      await c.query(`DELETE FROM property.community_contact WHERE id=$1`, [id]);
      return { ok: true, deleted: true } as ContactDeleteResult;
    });
  }

  /** Confirm a contact's details are current (resets the "needs update" clock). */
  async markVerified(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.community_contact SET last_verified_at=now() WHERE id=$1 RETURNING id`, [id]);
      if (!r.rowCount) throw new NotFoundException('Contact not found');
      return { id, lastVerifiedAt: new Date().toISOString() };
    });
  }

  /** Add or remove one or more segments across many contacts at once. */
  async bulkTag(council: string, user: string | null, dto: { contactIds: string[]; segmentIds: string[]; mode?: 'add' | 'remove' }) {
    const ids = Array.isArray(dto.contactIds) ? dto.contactIds.filter(Boolean) : [];
    const segs = Array.isArray(dto.segmentIds) ? dto.segmentIds.filter(Boolean) : [];
    if (!ids.length || !segs.length) throw new BadRequestException('Choose at least one contact and one segment');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.mode === 'remove') {
        await c.query(`DELETE FROM property.community_contact_segment WHERE contact_id = ANY($1::uuid[]) AND segment_id = ANY($2::uuid[])`, [ids, segs]);
      } else {
        await c.query(
          `INSERT INTO property.community_contact_segment (contact_id, segment_id)
             SELECT ci, si FROM unnest($1::uuid[]) ci CROSS JOIN unnest($2::uuid[]) si
           ON CONFLICT DO NOTHING`, [ids, segs]);
      }
      return { ok: true, contacts: ids.length, segments: segs.length, mode: dto.mode === 'remove' ? 'remove' : 'add' };
    });
  }

  // ===========================================================================
  //  Grant history
  // ===========================================================================
  listGrantsFor(council: string, opts: { contactId?: string; organisationId?: string }) {
    const params: any[] = []; const where: string[] = [];
    if (opts.contactId) { params.push(opts.contactId); where.push(`(g.contact_id=$${params.length} OR g.organisation_id=(SELECT organisation_id FROM property.community_contact WHERE id=$${params.length}))`); }
    if (opts.organisationId) { params.push(opts.organisationId); where.push(`g.organisation_id=$${params.length}`); }
    const w = where.length ? 'WHERE ' + where.join(' OR ') : '';
    return this.tenant.query(council,
      `SELECT g.id, g.contact_id AS "contactId", g.organisation_id AS "organisationId", g.grant_name AS "grantName",
              g.program, g.financial_year AS "financialYear", g.amount, g.status, g.decision_date AS "decisionDate", g.notes
         FROM property.community_grant_history g ${w} ORDER BY g.financial_year DESC NULLS LAST, g.grant_name`, params);
  }
  async saveGrant(council: string, user: string | null, dto: any) {
    if (!dto.grantName) throw new BadRequestException('A grant needs a name');
    const f = [dto.contactId || null, dto.organisationId || null, dto.grantName, dto.program || null, dto.financialYear || null,
      dto.amount != null && dto.amount !== '' ? round2(Number(dto.amount)) : null,
      ['applied', 'awarded', 'declined', 'acquitted'].includes(dto.status) ? dto.status : 'applied',
      dto.decisionDate || null, dto.notes || null];
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(
          `UPDATE property.community_grant_history SET contact_id=$2, organisation_id=$3, grant_name=$4, program=$5,
             financial_year=$6, amount=$7, status=$8, decision_date=$9, notes=$10 WHERE id=$1`, [dto.id, ...f]);
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.community_grant_history
           (contact_id, organisation_id, grant_name, program, financial_year, amount, status, decision_date, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, f);
      return { id: r.rows[0].id };
    });
  }
  /* =========================================================================
   * SIX MORE WRITES THAT REPORTED SUCCESS FOR A ROW THAT WAS NOT THERE
   *
   * The community and engagement module's six DELETEs all ran their statement,
   * ignored how many rows it touched, and answered `{ ok: true }`. Same shape
   * as the five in the Driving Range and the four in properties, and found the
   * same way: by covering the routes rather than by reading the code.
   *
   * One of the six is much more than that, and it is dealt with where it sits
   * below: deleting a SURVEY cascade-deletes every response residents ever
   * gave it.
   * ====================================================================== */
  async deleteGrant(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.community_grant_history WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('That grant history entry was not found');
      return { ok: true };
    });
  }

  // ===========================================================================
  //  Audience resolution (shared by campaigns + reminders)
  // ===========================================================================
  /** Resolve an audience filter to the contacts who would receive a message on a
   *  given channel — honouring consent + unsubscribe and requiring a usable
   *  address. Returns { eligible, skipped } with a reason on each skip. */
  private async resolveAudience(council: string, audience: any = {}, channel: string) {
    // Reuse the contact filter, then apply channel eligibility in JS so we can
    // explain why anyone is skipped.
    const rows: any[] = await this.listContacts(council, {
      segmentIds: audience.segmentIds, segmentCodes: audience.segmentCodes,
      orgType: audience.orgType, inLga: audience.inLga, suburb: audience.suburb,
      // Carried through so a "please review your details" prompt can be aimed at
      // the people whose details are ACTUALLY stale. Without it the prompt goes
      // to the whole register every time, including everyone who confirmed last
      // week — which is how a useful reminder turns into something people filter
      // to junk, and it is also what makes repeating it on a cycle safe.
      needsUpdate: audience.needsUpdate,
      limit: 2000,
    });
    const eligible: any[] = []; const skipped: any[] = [];
    for (const r of rows) {
      if (r.unsubscribed) { skipped.push({ ...r, reason: 'unsubscribed' }); continue; }
      if (channel === 'email') {
        if (audience.consentOnly !== false && r.consentEmail === false) { skipped.push({ ...r, reason: 'no email consent' }); continue; }
        if (!r.email) { skipped.push({ ...r, reason: 'no email address' }); continue; }
        eligible.push({ ...r, toAddress: r.email });
      } else if (channel === 'sms') {
        if (audience.consentOnly !== false && r.consentSms === false) { skipped.push({ ...r, reason: 'no SMS consent' }); continue; }
        if (!r.mobile) { skipped.push({ ...r, reason: 'no mobile number' }); continue; }
        eligible.push({ ...r, toAddress: r.mobile });
      } else { // post
        eligible.push({ ...r, toAddress: [r.suburb, r.postcode].filter(Boolean).join(' ') || null });
      }
    }
    /* Build 45 (MKT-04): an address that hard bounced, bounced too often,
       complained or unsubscribed by its link is not sent to, and says why. */
    if (channel === 'email' && eligible.length) {
      const sup = await this.tenant.query<any>(council, `SELECT address, reason FROM property.email_suppression WHERE suppressed AND address = ANY($1::text[])`,
        [eligible.map((e) => String(e.toAddress || '').toLowerCase())]).catch(() => [] as any[]);
      if (sup.length) {
        const why = new Map(sup.map((x: any) => [x.address, x.reason]));
        const label: Record<string, string> = { hard_bounce: 'suppressed: the address bounced', soft_bounce: 'suppressed: the address kept bouncing', complaint: 'suppressed: marked as spam', unsubscribe: 'suppressed: unsubscribed by link', manual: 'suppressed' };
        const keep: any[] = [];
        for (const e of eligible) { const r = why.get(String(e.toAddress || '').toLowerCase()); if (r) skipped.push({ ...e, reason: label[String(r)] || 'suppressed' }); else keep.push(e); }
        return { eligible: keep, skipped };
      }
    }
    return { eligible, skipped };
  }

  /** Preview who a campaign/reminder would reach (no send). */
  async previewAudience(council: string, audience: any, channel = 'email', user?: string | null) {
    await this.assertAudience(council, user, audience);
    const { eligible, skipped } = await this.resolveAudience(council, audience || {}, channel);
    return {
      channel, eligibleCount: eligible.length, skippedCount: skipped.length,
      eligible: eligible.slice(0, 100), skipped: skipped.slice(0, 100),
    };
  }

  // ===========================================================================
  //  Campaigns (mail-outs & SMS)
  // ===========================================================================
  async listCampaigns(council: string, user?: string | null) {
    const scope = await this.scopeOf(council, user);
    return this.tenant.query(council,
      // Archived mail-outs are returned rather than filtered out. They are the
      // record of who the council wrote to, so they stay reachable; the list
      // screen keeps them behind a "Show archived" tick box so they are out of
      // the way without being out of reach.
      `SELECT m.id, m.name, m.channel, m.kind, m.subject, m.status, m.scheduled_for AS "scheduledFor", m.sent_at AS "sentAt",
              m.recipient_count AS "recipientCount", m.sent_count AS "sentCount", m.failed_count AS "failedCount",
              m.delivered_count AS "deliveredCount", m.withheld_count AS "withheldCount",
              m.audience, m.is_active AS "isActive", m.created_at AS "createdAt", m.sub_brand_id AS "subBrandId", b.name AS "brand"
         FROM property.community_campaign m LEFT JOIN property.sub_brand b ON b.id=m.sub_brand_id
        ${scope ? 'WHERE m.sub_brand_id = ANY($1::uuid[])' : ''}
        ORDER BY COALESCE(m.sent_at, m.created_at) DESC`, scope ? [scope] : []);
  }
  async getCampaign(council: string, id: string, user?: string | null) {
    const camp = (await this.tenant.query(council,
      `SELECT id, name, channel, kind, subject, body, audience, status, scheduled_for AS "scheduledFor", sent_at AS "sentAt",
              recipient_count AS "recipientCount", sent_count AS "sentCount", failed_count AS "failedCount",
              delivered_count AS "deliveredCount", withheld_count AS "withheldCount", sub_brand_id AS "subBrandId",
              is_active AS "isActive", blocks, tracked, submitted_at AS "submittedAt", approved_at AS "approvedAt"
         FROM property.community_campaign WHERE id=$1`, [id]))[0];
    if (!camp) throw new NotFoundException('Campaign not found');
    this.brands?.assertMay(await this.scopeOf(council, user), camp.subBrandId, 'that campaign');
    camp.recipients = await this.tenant.query(council,
      `SELECT r.id, r.contact_id AS "contactId", r.channel, r.to_address AS "toAddress", r.status, r.error, r.sent_at AS "sentAt",
              c.first_name AS "firstName", c.surname
         FROM property.community_campaign_recipient r
         LEFT JOIN property.community_contact c ON c.id=r.contact_id
        WHERE r.campaign_id=$1 ORDER BY c.surname, c.first_name`, [id]);
    return camp;
  }
  async saveCampaign(council: string, user: string | null, dto: any) {
    // Putting an archived mail-out back on the working list is a save of the
    // campaign, not a different kind of act, so it comes through the campaign's
    // own save route rather than a route of its own. It is checked before the
    // name, because a restore carries an id and nothing else, and it is
    // deliberately the ONLY field a SENT campaign will accept: everything else
    // about a mail-out that has gone out is fixed for good.
    const scope = await this.scopeOf(council, user);
    if (dto.id && scope) {
      const [cur] = await this.tenant.query<any>(council, `SELECT sub_brand_id FROM property.community_campaign WHERE id=$1`, [dto.id]);
      this.brands?.assertMay(scope, cur?.sub_brand_id, 'that campaign');
    }
    if (dto.restore === true && dto.id) {
      return this.tenant.withUser(council, user, async (c) => {
        const r = await c.query(`UPDATE property.community_campaign SET is_active=true WHERE id=$1 RETURNING id`, [dto.id]);
        if (!r.rowCount) throw new NotFoundException('Campaign not found');
        return { id: dto.id as string, isActive: true };
      });
    }
    if (!dto.name) throw new BadRequestException('A campaign needs a name');
    const channel = ['email', 'sms', 'post'].includes(dto.channel) ? dto.channel : 'email';
    const audience = dto.audience && typeof dto.audience === 'object' ? dto.audience : {};
    await this.assertAudience(council, user, audience);
    const kind = dto.kind === 'newsletter' ? 'newsletter' : 'mailout';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const cur = (await c.query(`SELECT status, sub_brand_id FROM property.community_campaign WHERE id=$1`, [dto.id])).rows[0];
        if (cur?.status === 'sent') throw new BadRequestException('A sent campaign can no longer be edited');
        const brand = dto.subBrandId === undefined ? cur?.sub_brand_id ?? null : (this.brands ? this.brands.brandFor(scope, dto.subBrandId) : null);
        await c.query(
          `UPDATE property.community_campaign SET name=$2, channel=$3, subject=$4, body=$5, audience=$6::jsonb,
             scheduled_for=$7, kind=$8, sub_brand_id=$9,
             status=CASE WHEN status IN ('submitted','approved','scheduled','returned') AND (subject IS DISTINCT FROM $4 OR body IS DISTINCT FROM $5 OR audience IS DISTINCT FROM $6::jsonb) THEN 'draft' ELSE status END WHERE id=$1`,
          [dto.id, dto.name, channel, dto.subject || null, dto.body || null, JSON.stringify(audience), dto.scheduledFor || null, kind, brand]);
        return { id: dto.id };
      }
      const brand = this.brands ? this.brands.brandFor(scope, dto.subBrandId) : null;
      const r = await c.query(
        `INSERT INTO property.community_campaign (name, channel, subject, body, audience, status, scheduled_for, kind, sub_brand_id)
         VALUES ($1,$2,$3,$4,$5::jsonb,'draft',$6,$7,$8) RETURNING id`,
        [dto.name, channel, dto.subject || null, dto.body || null, JSON.stringify(audience), dto.scheduledFor || null, kind, brand]);
      return { id: r.rows[0].id };
    });
  }
  /**
   * Delete a mail-out that never went out, and ARCHIVE one that did.
   *
   * THE FAILURE THIS PREVENTS. `community_campaign_recipient` is the per-recipient
   * record of who a mail-out reached and at what address, captured at send time
   * (0145_community_crm.sql calls `to_address` a "snapshot of the email/mobile at
   * send time"). When a resident asks "did you write to me, and where did you
   * send it", that table is the only place the answer lives: the contact's
   * communications timeline records that something went out but not the address
   * it went to, and the campaign's own `sent_count` is a number, not a list. The
   * rows cascaded off the campaign and this method had no status guard of any
   * kind, so tidying an old mail-out off the list took the send log with it,
   * silently, for every one of its recipients.
   *
   * WHAT "HAS GONE ANYWHERE" MEANS. The status vocabulary is draft, scheduled and
   * sent (0145's CHECK constraint); only draft and sent are ever written today,
   * `scheduled` being reachable by a future scheduler and by nothing yet. So the
   * status alone is not the test. Recipient rows are counted as well, because
   * `sendCampaign` clears and rewrites them and a run that fell over partway
   * leaves rows behind on a campaign still marked draft. A row addressed to
   * somebody is evidence a message was addressed to them whatever the header
   * says, so any row at all, or any `sent_at`, makes the campaign a record.
   *
   * WHAT ARCHIVING IS. `is_active` is the module's own retirement switch, carried
   * by organisations, segments, contacts and reminders and added to the campaign
   * in 0245 because it was the one table without one. Archiving takes the mail-out
   * off the working list and changes nothing else: the recipient log, the counts
   * and the body all stay, readable, and the campaign can be put back.
   */
  async deleteCampaign(council: string, user: string | null, id: string) {
    const scope = await this.scopeOf(council, user);
    if (scope) {
      const [cur] = await this.tenant.query<any>(council, `SELECT sub_brand_id FROM property.community_campaign WHERE id=$1`, [id]);
      this.brands?.assertMay(scope, cur?.sub_brand_id, 'that campaign');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const camp = (await c.query(
        `SELECT name, status, sent_at IS NOT NULL AS "hasSentAt", is_active AS "isActive",
                (SELECT count(*)::int FROM property.community_campaign_recipient r WHERE r.campaign_id=$1) AS "recipients"
           FROM property.community_campaign WHERE id=$1`, [id])).rows[0] as CampaignDependants | undefined;
      if (!camp) throw new NotFoundException('Campaign not found');

      const wentOut = camp.status === 'sent' || camp.hasSentAt || camp.recipients > 0;
      if (!wentOut) {
        // A draft nobody ever sent. There is no record of anyone being contacted,
        // so there is nothing here that outlives the officer who abandoned it.
        await c.query(`DELETE FROM property.community_campaign WHERE id=$1`, [id]);
        return { ok: true, deleted: true, archived: false, recipients: 0, name: camp.name } as CampaignDeleteResult;
      }
      await c.query(`UPDATE property.community_campaign SET is_active=false WHERE id=$1`, [id]);
      return { ok: true, deleted: false, archived: true, recipients: camp.recipients, name: camp.name } as CampaignDeleteResult;
    });
  }

  /** Send a campaign (simulator): resolve the audience, write a per-recipient row,
   *  log an outbound entry on each contact's timeline, and stamp the counts. */
  /**
   * Send a mail-out.
   *
   * IN SIMULATOR MODE (the default, Community Engagement, Settings) nothing
   * leaves: every recipient is recorded as sent, as this always did, so a
   * council can rehearse a mail-out end to end.
   *
   * LIVE, BY EMAIL (build 44): one job per recipient on the queue
   * `community.campaign.send`, so a send of two thousand returns at once and a
   * failed address is a failed row rather than a failed mail-out. Each goes
   * through EmailService, the outbound gate and the archive like every other
   * email, in the sub-brand's livery and from its sender when the mail-out
   * belongs to one. Recipients wait as "queued" until their job records what
   * happened: sent, withheld (a test system, or email not set up) or failed.
   * SMS and post are still recorded as before.
   */
  async sendCampaign(council: string, user: string | null, id: string, opts: { scheduled?: boolean } = {}) {
    const scope = opts.scheduled ? null : await this.scopeOf(council, user);
    const [pre] = await this.tenant.query<any>(council, `SELECT sub_brand_id, audience FROM property.community_campaign WHERE id=$1`, [id]);
    if (pre && !opts.scheduled) { this.brands?.assertMay(scope, pre.sub_brand_id, 'that campaign'); await this.assertAudience(council, user, pre.audience || {}); }
    const [cfg] = await this.tenant.query<any>(council, `SELECT gateway_mode, approval_required, tracking_enabled FROM property.community_settings WHERE id=1`);
    const live = cfg?.gateway_mode === 'live';
    /* Build 45 (MKT-02): with approval required, only an approved (or scheduled) mail-out is sent. */
    const [stNow] = await this.tenant.query<any>(council, `SELECT status FROM property.community_campaign WHERE id=$1`, [id]);
    if (stNow?.status === 'submitted') throw new BadRequestException('This mail-out is waiting for approval, so it cannot be sent yet.');
    if (cfg?.approval_required && stNow && !['approved', 'scheduled'].includes(stNow.status) && stNow.status !== 'sent') throw new BadRequestException('Mail-outs need approval before they are sent. Submit it for approval first.');
    const queuedIds: string[] = [];
    const result = await this.tenant.withUser(council, user, async (c) => {
      const camp = (await c.query(`SELECT * FROM property.community_campaign WHERE id=$1`, [id])).rows[0];
      if (!camp) throw new NotFoundException('Campaign not found');
      if (camp.status === 'sent') throw new BadRequestException('This campaign has already been sent');
      const { eligible, skipped } = await this.resolveAudience(council, camp.audience || {}, camp.channel);
      if (!eligible.length) throw new BadRequestException('No eligible recipients — check the audience filter and consent settings.');
      const viaQueue = live && camp.channel === 'email' && !!this.jobs;
      /* Build 45 (MKT-05): tracking is fixed at send time, and the links a click may go to are the ones in the message. */
      const tracked = viaQueue && cfg?.tracking_enabled === true;
      const html = String(camp.html_body || camp.body || '');
      const links: Array<{ url: string; text: string }> = [];
      for (const m of html.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) if (!links.some((l) => l.url === m[1])) links.push({ url: m[1], text: m[2].replace(/<[^>]+>/g, '').trim().slice(0, 120) });
      for (const m of html.matchAll(/(^|[\s(])(https?:\/\/[^\s<>"')]+)/g)) if (!links.some((l) => l.url === m[2])) links.push({ url: m[2], text: m[2] });
      const audSegs: string[] = Array.isArray(camp.audience?.segmentIds) ? camp.audience.segmentIds.map(String) : [];
      const audCodes: string[] = Array.isArray(camp.audience?.segmentCodes) ? camp.audience.segmentCodes.map(String) : [];

      // clear any previous (draft) recipient rows
      await c.query(`DELETE FROM property.community_campaign_recipient WHERE campaign_id=$1`, [id]);
      let sent = 0;
      for (const e of eligible) {
        const r = await c.query(
          `INSERT INTO property.community_campaign_recipient (campaign_id, contact_id, channel, to_address, status, sent_at, segment_ids)
           VALUES ($1,$2,$3,$4,$5,CASE WHEN $5='sent' THEN now() END,
             COALESCE((SELECT array_agg(cs.segment_id) FROM property.community_contact_segment cs JOIN property.community_segment sg ON sg.id=cs.segment_id
                        WHERE cs.contact_id=$2 AND (sg.id::text = ANY($6::text[]) OR sg.code::text = ANY($7::text[]))), '{}')) RETURNING id`,
          [id, e.id, camp.channel, e.toAddress, viaQueue ? 'queued' : 'sent', audSegs, audCodes]);
        if (viaQueue) queuedIds.push(r.rows[0].id);
        // log on the contact's communications timeline
        if (camp.channel !== 'post') {
          await c.query(
            `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
             VALUES ('community_contact',$1,$2,'outbound',$3,$4,$5)`,
            [e.id, camp.channel, camp.subject || camp.name, camp.body || null, user]);
        }
        sent += 1;
      }
      for (const s of skipped) {
        await c.query(
          `INSERT INTO property.community_campaign_recipient (campaign_id, contact_id, channel, to_address, status, error)
           VALUES ($1,$2,$3,$4,'skipped',$5)`, [id, s.id, camp.channel, s.toAddress || null, s.reason]);
      }
      await c.query(
        `UPDATE property.community_campaign SET status='sent', sent_at=now(),
           recipient_count=$2, sent_count=$3, failed_count=0, delivered_count=0, withheld_count=0, tracked=$4, links=$5::jsonb WHERE id=$1`,
        [id, sent + skipped.length, sent, tracked, JSON.stringify(links)]);
      return { id, status: 'sent', sentCount: sent, skippedCount: skipped.length, queued: viaQueue ? sent : 0, live: viaQueue };
    });
    if (queuedIds.length && this.jobs) {
      await this.jobs.enqueueMany(council, 'community.campaign.send', queuedIds.map((rid) => ({ payload: { recipientId: rid }, dedupeKey: `camp:${rid}` })), { userId: user, maxAttempts: 1 });
    }
    return result;
  }

  // ===========================================================================
  //  Reminders (events / deadlines / periodic detail-refresh prompt)
  // ===========================================================================
  listReminders(council: string) {
    return this.tenant.query(council,
      `SELECT id, title, kind, due_date AS "dueDate", lead_days AS "leadDays", channel, audience, notes,
              is_active AS "isActive", last_run_at AS "lastRunAt",
              (is_active AND due_date IS NOT NULL AND (due_date - (lead_days || ' days')::interval)::date <= current_date
                 AND due_date >= current_date) AS "due"
         FROM property.community_reminder ORDER BY due_date NULLS LAST, title`);
  }
  async saveReminder(council: string, user: string | null, dto: any) {
    if (!dto.title) throw new BadRequestException('A reminder needs a title');
    const kind = ['event', 'deadline', 'activity', 'update_details'].includes(dto.kind) ? dto.kind : 'event';
    const channel = ['email', 'sms'].includes(dto.channel) ? dto.channel : 'email';
    const audience = dto.audience && typeof dto.audience === 'object' ? dto.audience : {};
    const f = [dto.title, kind, dto.dueDate || null, dto.leadDays ?? 7, channel, JSON.stringify(audience), dto.notes || null, dto.isActive === false ? false : true];
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(
          `UPDATE property.community_reminder SET title=$2, kind=$3, due_date=$4, lead_days=$5, channel=$6, audience=$7::jsonb,
             notes=$8, is_active=$9 WHERE id=$1`, [dto.id, ...f]);
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.community_reminder (title, kind, due_date, lead_days, channel, audience, notes, is_active)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING id`, f);
      return { id: r.rows[0].id };
    });
  }
  async deleteReminder(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.community_reminder WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Reminder not found');
      return { ok: true };
    });
  }
  /** Human-readable "when + where" line for an event, used in reminder messages. */
  private eventWhenWhere(ev: any): string {
    if (!ev) return '';
    const d = new Date(ev.start_at);
    const date = d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const time = ev.all_day ? 'All day' : d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
    const parts = [`${date}${ev.all_day ? '' : ', ' + time}`];
    if (ev.location) parts.push(`at ${ev.location}`);
    return parts.join(' ');
  }

  /** Run a reminder now (simulator): resolve its audience and log an outbound
   *  message on each contact. For an 'update_details' reminder the message is the
   *  "please confirm your details" prompt (carrying each contact's verify link).
   *  For an event reminder (event_id set) the message carries the event's date,
   *  time and location so recipients get a proper "save the date" note. */
  async runReminder(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const rem = (await c.query(`SELECT * FROM property.community_reminder WHERE id=$1`, [id])).rows[0];
      if (!rem) throw new NotFoundException('Reminder not found');
      const ev = rem.event_id ? (await c.query(`SELECT * FROM property.community_event WHERE id=$1`, [rem.event_id])).rows[0] : null;
      if (ev && ev.status === 'cancelled') throw new BadRequestException('This event is cancelled — reactivate it before sending a reminder.');
      // An event reminder targets the reminder's own audience if set, otherwise
      // falls back to the event's default audience (its community group/segment).
      let audience = (rem.audience && Object.keys(rem.audience).length) ? rem.audience : (ev?.audience || {});
      // A "please review your details" prompt is aimed at the people whose
      // details are actually STALE, always — whatever else the audience says.
      // Sending it to the whole register every cycle would pester everybody who
      // confirmed last week, and it is exactly this narrowing that makes the
      // prompt safe to repeat automatically: once somebody confirms, they drop
      // out of it.
      if (rem.kind === 'update_details') audience = { ...(audience || {}), needsUpdate: true };
      const { eligible } = await this.resolveAudience(council, audience || {}, rem.channel);
      const subject = rem.kind === 'update_details' ? 'Please confirm your contact details'
        : ev ? `Reminder: ${ev.title}` : rem.title;
      let sent = 0;
      // Each contact's own confirmation token, fetched once for the whole run.
      // The link used to carry the contact's PRIMARY KEY — a sequential-looking
      // identifier that anybody with one link could alter to reach somebody
      // else's details form. `verify_token` has existed on the row since 0145
      // for exactly this and was never used.
      const tokens = new Map<string, string>();
      if (rem.kind === 'update_details' && eligible.length) {
        for (const row of (await c.query(
          `SELECT id, verify_token FROM property.community_contact WHERE id = ANY($1::uuid[])`,
          [eligible.map((e: any) => e.id)])).rows) tokens.set(row.id, row.verify_token);
      }
      for (const e of eligible) {
        let body: string;
        if (rem.kind === 'update_details') {
          /* This used to end with a link to `/community/update/<token>`.
             No route has ever served that path - the only public community
             route is the RSVP one - so the council was asking a contact to
             click something that resolves to nothing, and the officer
             reading it back in the communications log could not tell.
             A self-service page for this is a feature with a real privacy
             question behind it (a token in an email that lets whoever holds
             it edit somebody's contact record), so it is not something to
             invent in passing. Until it exists the message asks for the one
             thing that does work, which is a reply. */
          body = `Hi ${e.firstName || ''}, we are checking that our contact details for you are current. `
            + `If anything has changed, please reply to this message and we will update our records.`;
        } else if (ev) {
          body = `Hi ${e.firstName || ''}, a reminder about ${ev.title} — ${this.eventWhenWhere(ev)}.`
            + (rem.notes ? `\n\n${rem.notes}` : (ev.description ? `\n\n${ev.description}` : ''));
        } else {
          body = rem.notes || rem.title;
        }
        await c.query(
          `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
           VALUES ('community_contact',$1,$2,'outbound',$3,$4,$5)`, [e.id, rem.channel, subject, body, user]);
        sent += 1;
      }

      /*
       * ORGANISATIONS, for the details prompt only.
       *
       * The owner asked for reminders to "individuals and organisations", and
       * until 0194 only community_contact carried a "when did they last confirm?"
       * clock — so the prompt could reach a school's principal and never the
       * school. An organisation's office address, its public email and who runs
       * it go stale faster than a person's.
       *
       * It is deliberately NOT routed through resolveAudience: that resolves
       * PEOPLE, with per-person consent and segment tags an organisation does not
       * have. The rule here is simpler and stated: an active organisation, with
       * an office email, that has not confirmed its details inside the council's
       * own window.
       */
      let orgsSent = 0;
      if (rem.kind === 'update_details') {
        const orgs = (await c.query(
          `SELECT id, name, email, verify_token FROM property.community_organisation
            WHERE is_active AND COALESCE(email,'') <> ''
              AND (last_verified_at IS NULL OR last_verified_at <
                   now() - ((SELECT update_prompt_months FROM property.community_settings WHERE id=1) || ' months')::interval)
            ORDER BY name LIMIT 2000`)).rows;
        for (const o of orgs) {
          await c.query(
            `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
             VALUES ('community_organisation',$1,$2,'outbound',$3,$4,$5)`,
            [o.id, rem.channel, subject,
             // Same dead link as the contact reminder above, same reason.
             `Hello ${o.name}, we are checking that our details for your organisation are current. `
             + `If anything has changed, please reply to this message and we will update our records.`,
             user]);
          orgsSent += 1;
        }
      }

      await c.query(`UPDATE property.community_reminder SET last_run_at=now() WHERE id=$1`, [id]);
      return { id, kind: rem.kind, eventId: rem.event_id || null, sentCount: sent, organisationsSent: orgsSent };
    });
  }

  // ===========================================================================
  //  Events calendar
  // ===========================================================================
  private static readonly EVENT_STATUSES = ['planned', 'published', 'cancelled', 'completed'];

  /**
   * Resolve an event's TYPE from whatever the caller sent.
   *
   * There is no hard-coded list any more: 0194 replaced the seven-value CHECK
   * constraint with property.community_event_type, a catalogue the council
   * administers. A caller may send `eventTypeId` (the app does) or the older
   * `category` code (the demo seed, and anything written before 0194), and both
   * still work — the database trigger keeps the two columns in agreement either
   * way. What this adds is a clear error instead of silently falling back to
   * "meeting", which is how an event ends up filed under something nobody chose.
   */
  private async resolveEventType(c: any, dto: any): Promise<{ typeId: string | null; code: string | null }> {
    if (dto.eventTypeId) {
      const t = (await c.query(`SELECT id, code::text AS code FROM property.community_event_type WHERE id=$1`, [dto.eventTypeId])).rows[0];
      if (!t) throw new BadRequestException('That event type no longer exists — choose one from the list.');
      return { typeId: t.id, code: t.code };
    }
    if (dto.category) {
      const t = (await c.query(`SELECT id, code::text AS code FROM property.community_event_type WHERE code=$1::citext`, [String(dto.category)])).rows[0];
      if (t) return { typeId: t.id, code: t.code };
      throw new BadRequestException(`“${dto.category}” is not one of this council's event types.`);
    }
    // Nothing chosen: the first active type, so an API caller that omits it gets
    // something real rather than a row with no type at all.
    const first = (await c.query(
      `SELECT id, code::text AS code FROM property.community_event_type WHERE is_active ORDER BY sort_order, name LIMIT 1`)).rows[0];
    if (!first) throw new BadRequestException('No event types are set up. Add one under Community Engagement → Event Types.');
    return { typeId: first.id, code: first.code };
  }

  /** Events for the calendar. Optional from/to (inclusive dates) window the list;
   *  category/status narrow it. Each row carries its reminder and RSVP counts. */
  async listEvents(council: string, opts: { from?: string; to?: string; category?: string; status?: string } = {}) {
    const where: string[] = []; const params: any[] = [];
    if (opts.from) { params.push(opts.from); where.push(`e.start_at >= $${params.length}::date`); }
    if (opts.to) { params.push(opts.to); where.push(`e.start_at < ($${params.length}::date + interval '1 day')`); }
    if (opts.category) { params.push(opts.category); where.push(`e.category = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`e.status = $${params.length}`); }
    return this.tenant.query(council,
      `SELECT e.id, e.title, e.category, e.event_type_id AS "eventTypeId",
              t.name AS "eventType", t.colour AS "eventTypeColour",
              e.start_at AS "startAt", e.end_at AS "endAt", e.all_day AS "allDay",
              e.location, e.description, e.organisation_id AS "organisationId", o.name AS "organisationName",
              e.audience, e.status, e.capacity, e.rsvp_required AS "rsvpRequired", e.rsvp_due_date AS "rsvpDueDate",
              (SELECT count(*)::int FROM property.community_reminder r WHERE r.event_id = e.id) AS "reminderCount",
              (SELECT count(*)::int FROM property.community_reminder r WHERE r.event_id = e.id AND r.last_run_at IS NOT NULL) AS "remindersSent",
              (SELECT count(*)::int FROM property.community_event_attendee a WHERE a.event_id = e.id) AS "attendeeCount",
              (SELECT count(*)::int FROM property.community_event_attendee a WHERE a.event_id = e.id AND a.rsvp_status='accepted') AS "acceptedCount"
         FROM property.community_event e
         LEFT JOIN property.community_event_type t ON t.id = e.event_type_id
         LEFT JOIN property.community_organisation o ON o.id = e.organisation_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY e.start_at`, params);
  }

  /** One event with its scheduled reminders and a live count of who its default
   *  audience would reach. */
  async getEvent(council: string, id: string) {
    const ev = (await this.tenant.query<any>(council,
      `SELECT e.id, e.title, e.category, e.event_type_id AS "eventTypeId",
              t.name AS "eventType", t.colour AS "eventTypeColour",
              e.start_at AS "startAt", e.end_at AS "endAt", e.all_day AS "allDay",
              e.location, e.description, e.organisation_id AS "organisationId", o.name AS "organisationName",
              e.audience, e.status, e.created_at AS "createdAt",
              e.capacity, e.rsvp_required AS "rsvpRequired", e.rsvp_due_date AS "rsvpDueDate",
              (SELECT count(*)::int FROM property.community_event_attendee a WHERE a.event_id = e.id) AS "attendeeCount",
              (SELECT count(*)::int FROM property.community_event_attendee a WHERE a.event_id = e.id AND a.rsvp_status='accepted') AS "acceptedCount"
         FROM property.community_event e
         LEFT JOIN property.community_event_type t ON t.id = e.event_type_id
         LEFT JOIN property.community_organisation o ON o.id = e.organisation_id
        WHERE e.id=$1`, [id]))[0];
    if (!ev) throw new NotFoundException('Event not found');
    ev.reminders = await this.tenant.query(council,
      `SELECT id, title, channel, lead_days AS "leadDays", audience, notes, is_active AS "isActive",
              last_run_at AS "lastRunAt",
              (due_date - (lead_days || ' days')::interval)::date AS "sendOn"
         FROM property.community_reminder WHERE event_id=$1 ORDER BY lead_days DESC`, [id]);
    const preview = await this.previewAudience(council, ev.audience || {}, 'email');
    ev.audienceReach = preview.eligibleCount;
    return ev;
  }

  async saveEvent(council: string, user: string | null, dto: any) {
    if (!dto.title) throw new BadRequestException('An event needs a title');
    if (!dto.startAt) throw new BadRequestException('An event needs a start date and time');
    const status = CommunityService.EVENT_STATUSES.includes(dto.status) ? dto.status : 'planned';
    const audience = dto.audience && typeof dto.audience === 'object' ? dto.audience : {};
    if (dto.endAt && new Date(dto.endAt) < new Date(dto.startAt)) throw new BadRequestException('The event end must be on or after the start.');
    // A capacity of zero would mean "nobody may come", which is not a thing
    // anybody schedules a room for; blank is how you say "no limit".
    const capacity = dto.capacity == null || dto.capacity === '' ? null : Math.max(1, Math.round(Number(dto.capacity)));
    if (capacity != null && !Number.isFinite(capacity)) throw new BadRequestException('Capacity must be a number.');
    return this.tenant.withUser(council, user, async (c) => {
      const type = await this.resolveEventType(c, dto);
      const f = [dto.title, type.code, type.typeId, dto.startAt, dto.endAt || null, dto.allDay === true, dto.location || null,
        dto.description || null, dto.organisationId || null, JSON.stringify(audience), status,
        capacity, dto.rsvpRequired === true, dto.rsvpDueDate || null];
      if (dto.id) {
        await c.query(
          `UPDATE property.community_event SET title=$2, category=$3, event_type_id=$4, start_at=$5, end_at=$6, all_day=$7,
             location=$8, description=$9, organisation_id=$10, audience=$11::jsonb, status=$12,
             capacity=$13, rsvp_required=$14, rsvp_due_date=$15::date WHERE id=$1`,
          [dto.id, ...f]);
        // keep linked reminders pointed at the (possibly new) event date
        await c.query(`UPDATE property.community_reminder SET due_date=$2::date WHERE event_id=$1`, [dto.id, dto.startAt]);
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.community_event
           (title, category, event_type_id, start_at, end_at, all_day, location, description, organisation_id, audience, status,
            capacity, rsvp_required, rsvp_due_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14::date) RETURNING id`, f);
      return { id: r.rows[0].id };
    });
  }

  async setEventStatus(council: string, user: string | null, id: string, status: string) {
    if (!CommunityService.EVENT_STATUSES.includes(status)) throw new BadRequestException('Unknown event status');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.community_event SET status=$2 WHERE id=$1 RETURNING id`, [id, status]);
      if (!r.rowCount) throw new NotFoundException('Event not found');
      return { id, status };
    });
  }

  async deleteEvent(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.community_event WHERE id=$1`, [id]);  // reminders cascade
      return { ok: true };
    });
  }

  /** Add or update a reminder scheduled against an event. The reminder inherits
   *  the event's date (its send-on point is that date minus leadDays) and, unless
   *  its own audience is chosen, the event's default community group/segment. */
  async saveEventReminder(council: string, user: string | null, eventId: string, dto: any) {
    const channel = ['email', 'sms'].includes(dto.channel) ? dto.channel : 'email';
    const leadDays = Number.isFinite(Number(dto.leadDays)) ? Math.max(0, Math.round(Number(dto.leadDays))) : 7;
    const audience = dto.audience && typeof dto.audience === 'object' ? dto.audience : {};
    return this.tenant.withUser(council, user, async (c) => {
      const ev = (await c.query(`SELECT id, title, start_at FROM property.community_event WHERE id=$1`, [eventId])).rows[0];
      if (!ev) throw new NotFoundException('Event not found');
      const title = dto.title || `Reminder — ${ev.title}`;
      const dueDate = new Date(ev.start_at).toISOString().slice(0, 10);
      if (dto.id) {
        await c.query(
          `UPDATE property.community_reminder SET title=$2, channel=$3, lead_days=$4, audience=$5::jsonb, notes=$6,
             is_active=$7, due_date=$8::date, kind='event', event_id=$9 WHERE id=$1`,
          [dto.id, title, channel, leadDays, JSON.stringify(audience), dto.notes || null, dto.isActive === false ? false : true, dueDate, eventId]);
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.community_reminder (title, kind, due_date, lead_days, channel, audience, notes, is_active, event_id)
         VALUES ($1,'event',$2::date,$3,$4,$5::jsonb,$6,$7,$8) RETURNING id`,
        [title, dueDate, leadDays, channel, JSON.stringify(audience), dto.notes || null, dto.isActive === false ? false : true, eventId]);
      return { id: r.rows[0].id };
    });
  }

  // ===========================================================================
  //  Dashboard
  // ===========================================================================
  async dashboard(council: string) {
    const one = async (sql: string, p: any[] = []) => (await this.tenant.query<any>(council, sql, p))[0];
    const totals = await one(
      `SELECT (SELECT count(*)::int FROM property.community_contact WHERE is_active) AS "contacts",
              (SELECT count(*)::int FROM property.community_organisation WHERE is_active) AS "organisations",
              (SELECT count(*)::int FROM property.community_segment WHERE is_active) AS "segments",
              (SELECT count(*)::int FROM property.community_contact c WHERE c.is_active AND
                 (c.last_verified_at IS NULL OR c.last_verified_at <
                    now() - ((SELECT update_prompt_months FROM property.community_settings WHERE id=1) || ' months')::interval)) AS "needsUpdate",
              (SELECT count(*)::int FROM property.community_campaign WHERE status='sent' AND sent_at > now() - interval '30 days') AS "campaignsSent30d",
              (SELECT COALESCE(sum(sent_count),0)::int FROM property.community_campaign WHERE status='sent' AND sent_at > now() - interval '30 days') AS "messagesSent30d"`);
    const bySegment = await this.tenant.query(council,
      `SELECT s.id, s.code, s.name, s.grouping, (SELECT count(*)::int FROM property.community_contact_segment cs
          JOIN property.community_contact c ON c.id=cs.contact_id AND c.is_active WHERE cs.segment_id=s.id) AS "count"
         FROM property.community_segment s WHERE s.is_active ORDER BY "count" DESC, s.name LIMIT 12`);
    const byType = await this.tenant.query(council,
      `SELECT COALESCE(org_type,'(unspecified)') AS "orgType", count(*)::int AS "count"
         FROM property.community_organisation WHERE is_active GROUP BY org_type ORDER BY "count" DESC`);
    const upcoming = await this.tenant.query(council,
      `SELECT id, title, kind, due_date AS "dueDate", channel FROM property.community_reminder
        WHERE is_active AND due_date IS NOT NULL AND due_date >= current_date
        ORDER BY due_date LIMIT 8`);
    // Consultations / engagement-hub headline stats.
    const consult = await one(
      `SELECT (SELECT count(*)::int FROM property.engagement_project
                 WHERE status='published' AND (closes_at IS NULL OR closes_at >= current_date)) AS "openConsultations",
              (SELECT count(*)::int FROM property.engagement_project WHERE status='published') AS "publishedConsultations",
              (SELECT count(*)::int FROM property.engagement_participant WHERE is_active) AS "participants",
              (SELECT count(*)::int FROM property.engagement_response) AS "responses",
              (SELECT count(*)::int FROM property.engagement_comment WHERE status='pending') AS "commentsToModerate"`);
    const liveConsultations = await this.tenant.query(council,
      `SELECT p.id, p.slug, p.title, p.category, p.closes_at AS "closesAt",
              (p.closes_at IS NOT NULL AND p.closes_at < current_date) AS "closed",
              (SELECT count(DISTINCT r.participant_id)::int FROM property.engagement_response r WHERE r.project_id=p.id) AS "participantCount",
              p.page_views AS "pageViews"
         FROM property.engagement_project p
        WHERE p.status='published'
        ORDER BY (p.closes_at IS NULL) , p.closes_at, p.title LIMIT 6`);
    // A 14-day page-view + response trend across the whole hub (for the dashboard chart).
    const pageviewsByDay = await this.tenant.query(council,
      `SELECT to_char(d.day,'DD Mon') AS "label", d.day AS "day",
              COALESCE(v.views,0)::int AS "views", COALESCE(rs.responses,0)::int AS "responses"
         FROM generate_series((current_date - 13), current_date, interval '1 day') AS d(day)
         LEFT JOIN (SELECT date_trunc('day', occurred_at) AS day, count(*) AS views FROM property.engagement_pageview GROUP BY 1) v ON v.day = d.day
         LEFT JOIN (SELECT date_trunc('day', submitted_at) AS day, count(*) AS responses FROM property.engagement_response GROUP BY 1) rs ON rs.day = d.day
        ORDER BY d.day`);
    return { totals, bySegment, byType, upcoming, consult, liveConsultations, pageviewsByDay };
  }

  // ===========================================================================
  //  Import (spreadsheet migration)
  // ===========================================================================
  /** Bulk import contacts from spreadsheet-style rows. Each row may carry an
   *  organisation name (created/matched), the person's fields, and a list of
   *  segment codes to tag. Idempotent-ish: matches an existing contact by email. */
  async importContacts(council: string, user: string | null, rows: any[]) {
    if (!Array.isArray(rows) || !rows.length) throw new BadRequestException('Nothing to import');
    return this.tenant.withUser(council, user, async (c) => {
      let orgs = 0, contacts = 0, tagged = 0, withoutConsent = 0;
      for (const row of rows) {
        let orgId: string | null = null;
        if (row.organisationName) {
          const ex = (await c.query(`SELECT id FROM property.community_organisation WHERE name=$1`, [row.organisationName])).rows[0];
          if (ex) orgId = ex.id;
          else {
            const r = await c.query(
              `INSERT INTO property.community_organisation (name, org_type, suburb, postcode, in_lga, source)
               VALUES ($1,$2,$3,$4,$5,'Import') RETURNING id`,
              [row.organisationName, row.orgType || null, row.suburb || null, row.postcode || null, row.inLga === true]);
            orgId = r.rows[0].id; orgs += 1;
          }
        }
        // match a contact by email, else insert
        let contactId: string | null = null;
        if (row.email) contactId = (await c.query(`SELECT id FROM property.community_contact WHERE lower(email)=lower($1)`, [row.email])).rows[0]?.id || null;
        if (contactId) {
          await c.query(`UPDATE property.community_contact SET organisation_id=COALESCE($2,organisation_id), title=COALESCE($3,title),
             first_name=COALESCE($4,first_name), surname=COALESCE($5,surname), position=COALESCE($6,position),
             phone=COALESCE($7,phone), mobile=COALESCE($8,mobile), suburb=COALESCE($9,suburb), postcode=COALESCE($10,postcode) WHERE id=$1`,
            [contactId, orgId, row.title || null, row.firstName || null, row.surname || null, row.position || null,
             row.phone || null, row.mobile || null, row.suburb || null, row.postcode || null]);
        } else {
          /* CONSENT IS CARRIED ACROSS OR RECORDED AS ABSENT, never defaulted.
             This INSERT used to omit both consent columns, which were created
             DEFAULT true, so every person on an imported spreadsheet was
             recorded as having agreed to email AND SMS mail-outs. Nobody asked
             them. The audience gate only excludes an explicit false, so those
             rows were fully eligible for the next send, with the register
             stating they had consented to it.
             A spreadsheet that HAS consent columns is honoured, because a
             council that already collected consent should not have to re-enter
             it. A spreadsheet that does not gets false, and the count comes back
             in the result so the council is TOLD rather than left to find out
             after a send. Migration 0282 flips the column default to false as
             well, so this is belt and braces rather than the only thing between
             an import and a send nobody agreed to. */
          const cEmail = row.consentEmail === true;
          const cSms = row.consentSms === true;
          if (!cEmail && !cSms) withoutConsent += 1;
          const r = await c.query(
            `INSERT INTO property.community_contact (organisation_id, title, first_name, surname, position, email, phone, mobile, suburb, postcode, in_lga, source, consent_email, consent_sms)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'Import',$12,$13) RETURNING id`,
            [orgId, row.title || null, row.firstName || null, row.surname || null, row.position || null, row.email || null,
             row.phone || null, row.mobile || null, row.suburb || null, row.postcode || null, row.inLga === true,
             cEmail, cSms]);
          contactId = r.rows[0].id; contacts += 1;
        }
        // tag segments by code
        if (Array.isArray(row.segmentCodes) && contactId) {
          for (const code of row.segmentCodes) {
            const seg = (await c.query(`SELECT id FROM property.community_segment WHERE code=$1`, [code])).rows[0];
            if (seg) { await c.query(`INSERT INTO property.community_contact_segment (contact_id, segment_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [contactId, seg.id]); tagged += 1; }
          }
        }
      }
      /* contactsWithoutConsent is reported, not buried. A council that imports
         four hundred stakeholders and is told "312 imported without consent to
         email or SMS" can go and get it; a council that is told nothing sends
         to all four hundred. */
      return { organisationsCreated: orgs, contactsCreated: contacts, tagsApplied: tagged, contactsWithoutConsent: withoutConsent };
    });
  }

  // ===========================================================================
  //  CONSULTATIONS / Online Community Engagement Hub
  //  Public engagement projects with content, key dates, a document/image
  //  library, editable surveys, registered participants, moderated comments,
  //  subscriptions and real-time reporting. Council-agnostic.
  // ===========================================================================

  private slugify(s: string) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'project';
  }

  /** List projects. `publicOnly` restricts to what a resident would see
   *  (published + archived; drafts/unpublished are staff-only). */
  listProjects(council: string, opts: { q?: string; status?: string; publicOnly?: boolean } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (opts.publicOnly) where.push(`p.status IN ('published','archived')`);
    if (opts.status) { params.push(opts.status); where.push(`p.status=$${params.length}`); }
    if (opts.q) { params.push(`%${opts.q}%`); where.push(`(p.title ILIKE $${params.length} OR p.summary ILIKE $${params.length} OR p.category ILIKE $${params.length})`); }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    return this.tenant.query(council,
      `SELECT p.id, p.slug, p.title, p.summary, p.category, p.status, p.stage, p.project_manager_email AS "projectManagerEmail",
              p.opens_at AS "opensAt", p.closes_at AS "closesAt", p.published_at AS "publishedAt", p.archive_at AS "archiveAt",
              p.archived_at AS "archivedAt", p.page_views AS "pageViews", p.sort_order AS "sortOrder",
              (p.closes_at IS NOT NULL AND p.closes_at < current_date) AS "closed",
              (SELECT count(*)::int FROM property.engagement_survey s WHERE s.project_id=p.id) AS "surveyCount",
              (SELECT count(DISTINCT r.participant_id)::int FROM property.engagement_response r WHERE r.project_id=p.id) AS "participantCount",
              (SELECT count(*)::int FROM property.engagement_comment c WHERE c.project_id=p.id AND c.status='pending') AS "pendingComments"
         FROM property.engagement_project p ${w}
        ORDER BY p.sort_order, p.title`, params);
  }

  async getProject(council: string, idOrSlug: string) {
    const byId = /^[0-9a-f-]{36}$/i.test(idOrSlug);
    const p = (await this.tenant.query(council,
      `SELECT id, slug, title, summary, body, banner_image_url AS "bannerImageUrl", category, status, stage,
              project_manager_email AS "projectManagerEmail", opens_at AS "opensAt", closes_at AS "closesAt",
              published_at AS "publishedAt", archive_at AS "archiveAt", archived_at AS "archivedAt",
              collect_demographics AS "collectDemographics", intro_message AS "introMessage", thanks_message AS "thanksMessage",
              preview_token AS "previewToken", page_views AS "pageViews", sort_order AS "sortOrder"
         FROM property.engagement_project WHERE ${byId ? 'id' : 'slug'}=$1`, [idOrSlug]))[0];
    if (!p) throw new NotFoundException('Consultation not found');
    p.keyDates = await this.tenant.query(council,
      `SELECT id, label, date, description, sort_order AS "sortOrder" FROM property.engagement_key_date WHERE project_id=$1 ORDER BY sort_order, date`, [p.id]);
    p.library = await this.tenant.query(council,
      `SELECT id, kind, title, url, description, sort_order AS "sortOrder" FROM property.engagement_library_item WHERE project_id=$1 ORDER BY sort_order, title`, [p.id]);
    p.surveys = await this.tenant.query(council,
      `SELECT s.id, s.name, s.intro_message AS "introMessage", s.thanks_message AS "thanksMessage", s.is_active AS "isActive", s.sort_order AS "sortOrder",
              (SELECT count(*)::int FROM property.engagement_response r WHERE r.survey_id=s.id) AS "responseCount"
         FROM property.engagement_survey s WHERE s.project_id=$1 ORDER BY s.sort_order, s.name`, [p.id]);
    for (const s of p.surveys) {
      s.questions = await this.tenant.query(council,
        `SELECT id, prompt, qtype, options, is_required AS "isRequired", help_text AS "helpText", sort_order AS "sortOrder"
           FROM property.engagement_survey_question WHERE survey_id=$1 ORDER BY sort_order`, [s.id]);
    }
    return p;
  }

  async saveProject(council: string, user: string | null, dto: any) {
    if (!dto.title) throw new BadRequestException('A consultation needs a title');
    const demo = dto.collectDemographics && typeof dto.collectDemographics === 'object' ? dto.collectDemographics : {};
    const f = [dto.title, dto.summary || null, dto.body || null, dto.bannerImageUrl || null, dto.category || null,
      dto.stage || null, dto.projectManagerEmail || null, dto.opensAt || null, dto.closesAt || null,
      dto.archiveAt || null, JSON.stringify(demo), dto.introMessage || null, dto.thanksMessage || null, dto.sortOrder ?? 100];
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(
          `UPDATE property.engagement_project SET title=$2, summary=$3, body=$4, banner_image_url=$5, category=$6, stage=$7,
             project_manager_email=$8, opens_at=$9, closes_at=$10, archive_at=$11, collect_demographics=$12::jsonb,
             intro_message=$13, thanks_message=$14, sort_order=$15 WHERE id=$1`, [dto.id, ...f]);
        return { id: dto.id };
      }
      // unique slug
      let slug = this.slugify(dto.slug || dto.title); let n = 1;
      while ((await c.query(`SELECT 1 FROM property.engagement_project WHERE slug=$1`, [slug])).rowCount) slug = `${this.slugify(dto.slug || dto.title)}-${++n}`;
      const r = await c.query(
        `INSERT INTO property.engagement_project (slug, title, summary, body, banner_image_url, category, stage,
           project_manager_email, opens_at, closes_at, archive_at, collect_demographics, intro_message, thanks_message, sort_order, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,'draft') RETURNING id`, [slug, ...f]);
      return { id: r.rows[0].id, slug };
    });
  }

  /** Lifecycle: publish / unpublish / archive (archived stays viewable). */
  async setProjectStatus(council: string, user: string | null, id: string, status: string) {
    if (!['draft', 'published', 'unpublished', 'archived'].includes(status)) throw new BadRequestException('Unknown status');
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT status, published_at FROM property.engagement_project WHERE id=$1`, [id])).rows[0];
      if (!cur) throw new NotFoundException('Consultation not found');
      const setPublished = status === 'published' && !cur.published_at ? ', published_at=now()' : '';
      const setArchived = status === 'archived' ? ', archived_at=now()' : '';
      await c.query(`UPDATE property.engagement_project SET status=$2${setPublished}${setArchived} WHERE id=$1`, [id, status]);
      return { id, status };
    });
  }
  async deleteProject(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => { await c.query(`DELETE FROM property.engagement_project WHERE id=$1`, [id]); return { ok: true }; });
  }

  /** Record a page view (used by the public hub) for visitation analytics. */
  async recordPageview(council: string, id: string) {
    return this.tenant.withUser(council, null, async (c) => {
      const r = await c.query(`UPDATE property.engagement_project SET page_views=page_views+1 WHERE id=$1 RETURNING id`, [id]);
      if (r.rowCount) await c.query(`INSERT INTO property.engagement_pageview (project_id) VALUES ($1)`, [id]);
      return { ok: (r.rowCount ?? 0) > 0 };
    });
  }

  // ---- Key dates / library ---------------------------------------------------
  async saveKeyDate(council: string, user: string | null, dto: any) {
    if (!dto.projectId || !dto.label) throw new BadRequestException('A key date needs a project and label');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) { await c.query(`UPDATE property.engagement_key_date SET label=$2, date=$3, description=$4, sort_order=$5 WHERE id=$1`, [dto.id, dto.label, dto.date || null, dto.description || null, dto.sortOrder ?? 100]); return { id: dto.id }; }
      const r = await c.query(`INSERT INTO property.engagement_key_date (project_id, label, date, description, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [dto.projectId, dto.label, dto.date || null, dto.description || null, dto.sortOrder ?? 100]);
      return { id: r.rows[0].id };
    });
  }
  async deleteKeyDate(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.engagement_key_date WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Key date not found');
      return { ok: true };
    });
  }
  async saveLibraryItem(council: string, user: string | null, dto: any) {
    if (!dto.projectId || !dto.title) throw new BadRequestException('A library item needs a project and title');
    const kind = ['document', 'image', 'link', 'embed', 'rss'].includes(dto.kind) ? dto.kind : 'document';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) { await c.query(`UPDATE property.engagement_library_item SET kind=$2, title=$3, url=$4, description=$5, sort_order=$6 WHERE id=$1`, [dto.id, kind, dto.title, dto.url || null, dto.description || null, dto.sortOrder ?? 100]); return { id: dto.id }; }
      const r = await c.query(`INSERT INTO property.engagement_library_item (project_id, kind, title, url, description, sort_order) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [dto.projectId, kind, dto.title, dto.url || null, dto.description || null, dto.sortOrder ?? 100]);
      return { id: r.rows[0].id };
    });
  }
  async deleteLibraryItem(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.engagement_library_item WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Library item not found');
      return { ok: true };
    });
  }

  // ---- Surveys + questions ---------------------------------------------------
  async saveSurvey(council: string, user: string | null, dto: any) {
    if (!dto.projectId || !dto.name) throw new BadRequestException('A survey needs a project and name');
    return this.tenant.withUser(council, user, async (c) => {
      let sid: string;
      if (dto.id) { await c.query(`UPDATE property.engagement_survey SET name=$2, intro_message=$3, thanks_message=$4, is_active=$5, sort_order=$6 WHERE id=$1`, [dto.id, dto.name, dto.introMessage || null, dto.thanksMessage || null, dto.isActive === false ? false : true, dto.sortOrder ?? 100]); sid = dto.id; }
      else { const r = await c.query(`INSERT INTO property.engagement_survey (project_id, name, intro_message, thanks_message, is_active, sort_order) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [dto.projectId, dto.name, dto.introMessage || null, dto.thanksMessage || null, dto.isActive === false ? false : true, dto.sortOrder ?? 100]); sid = r.rows[0].id; }
      // Rebuild questions when provided.
      if (Array.isArray(dto.questions)) {
        await c.query(`DELETE FROM property.engagement_survey_question WHERE survey_id=$1`, [sid]);
        let seq = 0;
        for (const q of dto.questions) {
          if (!q?.prompt?.trim()) continue;
          seq += 10;
          const qtype = ['text', 'textarea', 'single', 'multi', 'rating', 'number', 'email', 'boolean'].includes(q.qtype) ? q.qtype : 'text';
          const options = Array.isArray(q.options) ? JSON.stringify(q.options) : (typeof q.options === 'string' && q.options.trim() ? JSON.stringify(q.options.split(',').map((x: string) => x.trim()).filter(Boolean)) : null);
          await c.query(`INSERT INTO property.engagement_survey_question (survey_id, prompt, qtype, options, is_required, help_text, sort_order) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)`,
            [sid, q.prompt.trim(), qtype, options, q.isRequired === true, q.helpText || null, q.sortOrder ?? seq]);
        }
      }
      return { id: sid };
    });
  }
  /* ---- THE ONE THAT DESTROYED WHAT RESIDENTS SAID ------------------------
   *
   * `engagement_response.survey_id` is ON DELETE CASCADE, and
   * `engagement_answer.response_id` cascades from there. So deleting a survey
   * deleted every response ever given to it and every answer inside those
   * responses, in one statement, with no count, no warning and no way back.
   * The officer was told `{ ok: true }`.
   *
   * A consultation's responses are not working data. They are the record of
   * what the community said, which a council has to be able to produce: the
   * engagement report, the submissions summary that goes to the Council
   * meeting, and the answer to "you consulted on this, what did people tell
   * you?" asked a year later. The commonest moment somebody reaches for this
   * button is exactly the moment it does the most damage: the consultation has
   * closed, the screen looks cluttered, and the survey appears finished with.
   *
   * So it is refused while responses exist, with the count in the sentence,
   * and the answer offered is the one the officer actually wants: close the
   * survey so it stops accepting submissions and stays on the record. Same
   * shape as the Driving Range's `deleteBay`, which refuses while anything
   * refers to a bay and names what. A survey nobody answered deletes freely,
   * because that is a survey built by mistake. */
  async deleteSurvey(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const sv = (await c.query(`SELECT name FROM property.engagement_survey WHERE id=$1`, [id])).rows[0];
      if (!sv) throw new NotFoundException('Survey not found');
      const n = Number((await c.query(
        `SELECT count(*)::int AS n FROM property.engagement_response WHERE survey_id=$1`, [id])).rows[0].n);
      if (n > 0) {
        throw new BadRequestException(
          `"${sv.name}" has ${n} response${n === 1 ? '' : 's'} from the community and cannot be deleted: deleting it would `
          + `delete ${n === 1 ? 'that response' : 'those responses'} and every answer in ${n === 1 ? 'it' : 'them'}. `
          + `Close the survey instead, which stops it accepting submissions and keeps what people told you.`);
      }
      await c.query(`DELETE FROM property.engagement_survey WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  // ---- Participants (the public user database) -------------------------------
  /** One predicate for the membership register and the count beside it, so the
   *  heading cannot come to mean something different from the rows. */
  private participantsWhere(opts: { q?: string; subscribed?: boolean } = {}) {
    const params: any[] = []; const where: string[] = ['is_active'];
    if (opts.q) { params.push(`%${opts.q}%`); where.push(`(username ILIKE $${params.length} OR email ILIKE $${params.length} OR suburb ILIKE $${params.length} OR full_name ILIKE $${params.length})`); }
    if (opts.subscribed != null) { params.push(opts.subscribed); where.push(`subscribed=$${params.length}`); }
    return { wsql: where.join(' AND '), params };
  }

  listParticipants(council: string, opts: { q?: string; subscribed?: boolean } = {}) {
    const { wsql, params } = this.participantsWhere(opts);
    return this.tenant.query(council,
      `SELECT id, username, email, full_name AS "fullName", suburb, postcode, gender, age_band AS "ageBand",
              areas_of_interest AS "areasOfInterest", subscribed, created_at AS "createdAt"
         FROM property.engagement_participant WHERE ${wsql} ORDER BY created_at DESC LIMIT ${PARTICIPANTS_CAP}`, params);
  }

  /**
   * How many community members there really are.
   *
   * The register shows the newest 2,000 and the grid filters THOSE in the browser.
   * The screen did say something about it - "Showing the first 2,000 members" -
   * but it said it from `rows.length >= 2000`, which is an inference rather than a
   * fact (a register holding exactly 2,000 apologised for nothing), it could not
   * name the real number, and it was a second phrasing of an admission the rest of
   * the product now makes in one place and one wording. This is that place; see
   * CappedRegisterNotice.tsx.
   *
   * A council running consultations through Have Your Say for a few years passes
   * two thousand sign-ups, and the register is how an officer answers a member
   * asking to be removed - by name, typed into the column filter, over a register
   * that was quietly the newest 2,000 of them.
   */
  async participantsCount(council: string, opts: { q?: string; subscribed?: boolean } = {}): Promise<RegisterCount> {
    const { wsql, params } = this.participantsWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.engagement_participant WHERE ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: PARTICIPANTS_CAP };
  }
  /**
   * Register a community member (Have Your Say sign-up). Email = one entry.
   *
   * THE THIRD PASSWORD STORE, AND WHY IT HAD NO RULES
   * ---------------------------------------------------------------------------
   * `engagement_participant.password_hash` is a third identity in this product,
   * entirely separate from staff accounts (platform.app_user) and resident
   * portal accounts (property.portal_account). It arrived with the engagement
   * module, it hashes with the same bcrypt everything else uses — and it had NO
   * minimum length whatsoever. A one-character password was accepted.
   *
   * That is not a coincidence, it is what a third variant always produces: two
   * password rules were written and maintained, and the third store simply never
   * got one because nobody was looking at it when either of the other two was
   * tightened. So this does not add a rule here; it calls the SAME
   * implementation staff and residents go through (identity/password-store.ts,
   * over identity/password-policy.ts), which means the council's configured
   * minimum, the 900-odd-entry blocklist, the keyboard-walk and repeat checks
   * and the context check all apply, and all three stores move together the next
   * time any of them changes.
   *
   * WHAT IS DELIBERATELY NOT CHECKED HERE
   * ---------------------------------------------------------------------------
   * Reuse. `assertAcceptable` skips the history check when the subject has no id
   * (see below), and this store has no history table of its own — 0195 created
   * one for staff and one for residents, keyed to those tables. Adding a third
   * is a schema decision for whenever this identity grows a sign-in and a
   * change-password screen, which it does not have yet. `kind` is still required
   * by the shared type; 'resident' is the truthful audience for a member of the
   * public, and with `id: null` it never selects a table.
   */
  async registerParticipant(council: string, dto: any) {
    return this.tenant.withUser(council, null, (c) => this.registerParticipantOn(c, council, dto));
  }

  /* ON THE CALLER'S CLIENT, because the two submit paths call this from inside
   * their own transaction. It used to open its own `withUser`, which means a
   * second pooled connection and a second transaction that commits by itself.
   *
   * The availability cost is the one that would have been felt: every public
   * survey response and every consultation comment from a person who is not yet
   * registered held TWO connections out of the pool (20 by default, shared by
   * every module in the council), with the inner acquire waiting while the outer
   * sat idle in transaction. Twenty concurrent submissions deadlock the pool for
   * the whole council, and a contentious consultation closing at 5pm is exactly
   * the traffic that produces them.
   *
   * The correctness cost is quieter: the participant account committed on its
   * own, so a response that then failed left an orphan account behind.
   *
   * Same fix and same reason as range.redeemVoucherOn. */
  private async registerParticipantOn(c: any, council: string, dto: any) {
    const email = String(dto.email ?? '').trim();
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('A valid email address is required');
    {
      const existing = (await c.query(`SELECT id FROM property.engagement_participant WHERE email=$1`, [email])).rows[0];
      const username = (dto.username ? String(dto.username) : email.split('@')[0]).slice(0, 60);
      const pw = dto.password ? String(dto.password) : null;
      if (existing) {
        // update their details (opt-in registration is idempotent per person)
        /*
         * A password sent with a repeat registration is deliberately NOT applied,
         * and that is a security property rather than an oversight: this
         * endpoint is keyed on an email address alone, so writing the hash here
         * would make "register again with somebody else's address" an
         * unauthenticated password reset for their account. The caller is told
         * which happened — the reply carries `existing: true` — and a screen
         * that gets it should say "you already have an account", not "saved".
         * Changing a participant's password needs an authenticated path, which
         * this identity does not yet have; see the handover.
         */
        await c.query(`UPDATE property.engagement_participant SET username=COALESCE($2,username), full_name=COALESCE($3,full_name),
           suburb=COALESCE($4,suburb), postcode=COALESCE($5,postcode), gender=COALESCE($6,gender), age_band=COALESCE($7,age_band),
           areas_of_interest=COALESCE($8,areas_of_interest) WHERE id=$1`,
          [existing.id, dto.username || null, dto.fullName || null, dto.suburb || null, dto.postcode || null, dto.gender || null, dto.ageBand || null, dto.areasOfInterest || null]);
        return { id: existing.id, existing: true };
      }
      /*
       * The gate, at the only moment a verifier can apply one: when the password
       * is being SET. Existing participants keep the password they have — there
       * is nothing here but a bcrypt hash, so there is no way to know whether an
       * old one would pass, and refusing to let people take part until they
       * change a password they cannot be told is wrong is a help-desk outage
       * rather than a security improvement. Same transition 0195 chose for staff
       * and residents.
       *
       * The identifiers are what THIS person's account is known by, so the
       * context rule ("not your own name or sign-in details") has something to
       * work with. The council's own name is added by the store, from the
       * council row, and is TTL-cached — so in the normal case this costs no
       * query at all despite sitting inside the transaction.
       */
      if (pw) {
        await passwords.assertAcceptable(this.tenant, council,
          { kind: 'resident', id: null, identifiers: [username, email, dto.fullName] }, pw);
      }
      const r = await c.query(
        `INSERT INTO property.engagement_participant (username, email, password_hash, full_name, suburb, postcode, gender, age_band, areas_of_interest, source)
         VALUES ($1,$2, CASE WHEN $3::text IS NULL THEN NULL ELSE crypt($3, gen_salt('bf',10)) END, $4,$5,$6,$7,$8,$9,'Registration') RETURNING id`,
        [username, email, pw, dto.fullName || null, dto.suburb || null, dto.postcode || null, dto.gender || null, dto.ageBand || null, dto.areasOfInterest || null]);
      return { id: r.rows[0].id, existing: false };
    }
  }
  async saveParticipant(council: string, user: string | null, dto: any) {
    if (dto.id) {
      return this.tenant.withUser(council, user, async (c) => {
        await c.query(`UPDATE property.engagement_participant SET username=$2, full_name=$3, suburb=$4, postcode=$5, gender=$6, age_band=$7, areas_of_interest=$8, subscribed=$9, is_active=$10 WHERE id=$1`,
          [dto.id, dto.username, dto.fullName || null, dto.suburb || null, dto.postcode || null, dto.gender || null, dto.ageBand || null, dto.areasOfInterest || null, dto.subscribed !== false, dto.isActive !== false]);
        return { id: dto.id };
      });
    }
    return this.registerParticipant(council, dto);
  }
  /** Opt out of subscriptions (user right). */
  async setParticipantSubscription(council: string, user: string | null, id: string, subscribed: boolean) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.engagement_participant SET subscribed=$2 WHERE id=$1 RETURNING id`, [id, subscribed]);
      if (!r.rowCount) throw new NotFoundException('Participant not found');
      return { id, subscribed };
    });
  }
  /** Remove a participant's account (user right to be removed). */
  /* ---- AND THE ONE THAT IS DELIBERATELY A DELETE -------------------------
   *
   * A participant is a member of the public who registered on the engagement
   * site, so removing one is an ERASURE and must really remove them. It is
   * left as a delete for that reason, and the schema is already right about
   * what happens around it: their subscriptions go with them (CASCADE), and
   * their responses and comments survive with `participant_id` set to NULL, so
   * what the community said stays on the record while ceasing to be attributed
   * to a named person. That is the correct answer to both obligations at once
   * and it is asserted in `db/communitytest.js` rather than left to the
   * schema's good intentions.
   *
   * What it did not do was notice an id that was not there, which on an
   * erasure is the worst possible place to be told "done" by mistake: the
   * officer closes the request and the person's record is still live. */
  async deleteParticipant(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.engagement_participant WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('That participant was not found');
      return { ok: true };
    });
  }
  /** Export the user database (CSV rows the controller streams / caller renders). */
  async exportParticipants(council: string) {
    const rows = await this.listParticipants(council, {});
    return { columns: ['username', 'email', 'fullName', 'suburb', 'postcode', 'gender', 'ageBand', 'areasOfInterest', 'subscribed', 'createdAt'], rows };
  }

  /**
   * One question's written answers, a page at a time.
   *
   * The project report shows the newest few of these and says how many there
   * are; this is how somebody actually reads the rest. It exists because the
   * report used to cap free text at 50 per question with no total and no other
   * route to the data — so a consultation that drew 500 written submissions
   * showed 50 of them and there was no way, anywhere in the product, to see
   * what the other 450 people had said. For a public-consultation module that
   * is not a missing feature, it is the consultation not being read.
   *
   * Oldest-first is deliberate: this is for reading a body of submissions in
   * the order they came in, not for skimming the latest. `limit` is capped so
   * one request cannot ask for the whole set by accident — that is what the
   * export is for.
   */
  async questionResponses(council: string, questionId: string, opts: { limit?: number; offset?: number } = {}) {
    const q = (await this.tenant.query<any>(council,
      `SELECT sq.id, sq.prompt, sq.qtype, s.name AS "survey", s.project_id AS "projectId"
         FROM property.engagement_survey_question sq
         JOIN property.engagement_survey s ON s.id = sq.survey_id
        WHERE sq.id=$1`, [questionId]))[0];
    if (!q) throw new NotFoundException('Question not found');
    const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 500);
    const offset = Math.max(Number(opts.offset) || 0, 0);
    const total = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.engagement_answer a
         JOIN property.engagement_response r ON r.id = a.response_id
        WHERE a.question_id=$1`, [questionId]))[0].n;
    const rows = await this.tenant.query(council,
      `SELECT a.value AS "text", a.values, r.submitted_at AS "submittedAt",
              ep.username AS "participant", r.demographics->>'suburb' AS "suburb",
              r.demographics->>'age_band' AS "ageBand", r.demographics->>'gender' AS "gender"
         FROM property.engagement_answer a
         JOIN property.engagement_response r ON r.id = a.response_id
         LEFT JOIN property.engagement_participant ep ON ep.id = r.participant_id
        WHERE a.question_id=$1
        ORDER BY r.submitted_at ASC, a.id ASC
        LIMIT $2 OFFSET $3`, [questionId, limit, offset]);
    return {
      question: { id: q.id, prompt: q.prompt, qtype: q.qtype, survey: q.survey, projectId: q.projectId },
      total, limit, offset, hasMore: offset + rows.length < total, rows,
    };
  }

  /**
   * Every answer given to a consultation, as a flat table ready for a
   * spreadsheet — the export the module never had. `participants-export` sounds
   * like it and is a different thing entirely: it exports the people, not what
   * they said.
   *
   * LONG format (one row per ANSWER, not per response) on purpose. Questions
   * differ between the surveys on one consultation, so a column-per-question
   * grid would either be ragged or need a separate sheet per survey; long
   * format is one honest table that sorts, filters and pivots, and it is how
   * somebody reading 500 written submissions actually wants them.
   *
   * Identified by USERNAME only, plus the demographic snapshot taken at
   * submission. The participants export is where a name and an email address
   * live, gated on its own; a body of written feedback does not need to carry
   * contact details around with it to be read.
   */
  async exportResponses(council: string, projectId: string) {
    const project = await this.getProject(council, projectId);
    const rows = await this.tenant.query(council,
      `SELECT s.name AS "survey", sq.prompt AS "question", sq.qtype AS "questionType",
              COALESCE(a.value, (SELECT string_agg(x, '; ') FROM jsonb_array_elements_text(a.values) AS t(x))) AS "answer",
              r.submitted_at AS "submittedAt", ep.username AS "participant",
              r.demographics->>'suburb' AS "suburb", r.demographics->>'age_band' AS "ageBand",
              r.demographics->>'gender' AS "gender"
         FROM property.engagement_response r
         JOIN property.engagement_survey s ON s.id = r.survey_id
         JOIN property.engagement_answer a ON a.response_id = r.id
         JOIN property.engagement_survey_question sq ON sq.id = a.question_id
         LEFT JOIN property.engagement_participant ep ON ep.id = r.participant_id
        WHERE r.project_id = $1
        ORDER BY s.name, r.submitted_at, sq.sort_order, sq.prompt`, [projectId]);
    return {
      project: { id: project.id, title: project.title, slug: project.slug },
      columns: ['survey', 'question', 'questionType', 'answer', 'submittedAt', 'participant', 'suburb', 'ageBand', 'gender'],
      rows,
    };
  }

  // ---- Submitting feedback (public) ------------------------------------------
  /** Submit a survey response. Registers/links the participant, records one
   *  entry per person per survey, snapshots demographics, and stores answers. */
  async submitResponse(council: string, dto: any) {
    if (!dto.surveyId) throw new BadRequestException('A survey is required');
    return this.tenant.withUser(council, null, async (c) => {
      const survey = (await c.query(`SELECT id, project_id FROM property.engagement_survey WHERE id=$1`, [dto.surveyId])).rows[0];
      if (!survey) throw new NotFoundException('Survey not found');
      // resolve participant (register-to-participate)
      let participantId = dto.participantId || null;
      // On the caller's client: see registerParticipantOn.
      if (!participantId && dto.email) participantId = (await this.registerParticipantOn(c, council, dto)).id;
      if (!participantId) throw new BadRequestException('Registration is required to participate');
      // required-question validation
      const questions = (await c.query(`SELECT id, is_required, qtype FROM property.engagement_survey_question WHERE survey_id=$1`, [dto.surveyId])).rows;
      const answers: Record<string, any> = dto.answers || {};
      for (const q of questions) {
        if (q.is_required) {
          const a = answers[q.id];
          const empty = a == null || a === '' || (Array.isArray(a) && a.length === 0);
          if (empty) throw new BadRequestException('Please answer all required questions');
        }
      }
      // one entry per person: replace an existing response
      await c.query(`DELETE FROM property.engagement_response WHERE survey_id=$1 AND participant_id=$2`, [dto.surveyId, participantId]);
      const demo = dto.demographics && typeof dto.demographics === 'object' ? dto.demographics : {};
      const r = await c.query(`INSERT INTO property.engagement_response (survey_id, project_id, participant_id, demographics) VALUES ($1,$2,$3,$4::jsonb) RETURNING id`,
        [dto.surveyId, survey.project_id, participantId, JSON.stringify(demo)]);
      const rid = r.rows[0].id;
      for (const q of questions) {
        const a = answers[q.id];
        if (a == null || a === '' || (Array.isArray(a) && a.length === 0)) continue;
        if (Array.isArray(a)) await c.query(`INSERT INTO property.engagement_answer (response_id, question_id, values) VALUES ($1,$2,$3::jsonb)`, [rid, q.id, JSON.stringify(a)]);
        else await c.query(`INSERT INTO property.engagement_answer (response_id, question_id, value) VALUES ($1,$2,$3)`, [rid, q.id, String(a)]);
      }
      return { id: rid, participantId };
    });
  }

  // ---- Comments / moderation -------------------------------------------------
  /** One predicate for the moderation queue and the count beside it. */
  private commentsWhere(opts: { projectId?: string; status?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (opts.projectId) { params.push(opts.projectId); where.push(`c.project_id=$${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`c.status=$${params.length}`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  /**
   * How many comments the moderation queue really holds.
   *
   * Pending first, then newest - so at 500 rows the register was showing every
   * comment waiting for moderation and then as many recent decided ones as fitted,
   * which is the right order and the reason the cap went unnoticed. A single
   * contentious consultation (a development, a rate rise, a pool closing) draws
   * more than five hundred comments on its own, and at that point the queue stops
   * being able to show the older decided ones at all - and a moderator looking for
   * the comment a resident is complaining about was told it does not exist.
   */
  async commentsCount(council: string, opts: { projectId?: string; status?: string } = {}): Promise<RegisterCount & { pending: number }> {
    const { wsql, params } = this.commentsWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE c.status='pending')::int AS pending
         FROM property.engagement_comment c ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: COMMENTS_CAP, pending: Number(r?.pending || 0) };
  }

  listComments(council: string, opts: { projectId?: string; status?: string } = {}) {
    const { wsql: w, params } = this.commentsWhere(opts);
    return this.tenant.query(council,
      `SELECT c.id, c.project_id AS "projectId", p.title AS "project", c.body, c.status, c.created_at AS "createdAt",
              c.moderated_at AS "moderatedAt", ep.username AS "participant"
         FROM property.engagement_comment c
         JOIN property.engagement_project p ON p.id=c.project_id
         LEFT JOIN property.engagement_participant ep ON ep.id=c.participant_id
         ${w} ORDER BY (c.status='pending') DESC, c.created_at DESC LIMIT ${COMMENTS_CAP}`, params);
  }
  async submitComment(council: string, dto: any) {
    const text = String(dto.body ?? '').trim();
    if (!dto.projectId || !text) throw new BadRequestException('A comment needs a project and body');
    if (text.length > 5000) throw new BadRequestException('Comment is too long.');
    return this.tenant.withUser(council, null, async (c) => {
      /* THE PROJECT HAS TO EXIST, checked here rather than left to the foreign
         key. `projectId` was tested for truthiness only, so a well-formed id for
         a project that is not there fell through to a constraint violation and
         came back as a 500 — on a PUBLIC, unauthenticated endpoint, and against
         this suite's own rule that malformed input answers 400 and never 500. It
         also registered the participant first, so the failed comment left an
         account behind. Checked before anything is written. */
      const proj = (await c.query(`SELECT id FROM property.engagement_project WHERE id=$1`, [dto.projectId])).rows[0];
      if (!proj) throw new NotFoundException('That consultation is not open for comment.');
      let participantId = dto.participantId || null;
      // On the caller's client: see registerParticipantOn.
      if (!participantId && dto.email) participantId = (await this.registerParticipantOn(c, council, dto)).id;
      const r = await c.query(`INSERT INTO property.engagement_comment (project_id, participant_id, body, status) VALUES ($1,$2,$3,'pending') RETURNING id`,
        [dto.projectId, participantId, text]);
      return { id: r.rows[0].id, status: 'pending' };
    });
  }
  async moderateComment(council: string, user: string | null, id: string, status: string) {
    if (!['approved', 'rejected', 'pending'].includes(status)) throw new BadRequestException('Unknown status');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.engagement_comment SET status=$2, moderated_at=now() WHERE id=$1 RETURNING id`, [id, status]);
      if (!r.rowCount) throw new NotFoundException('Comment not found');
      return { id, status };
    });
  }

  // ---- Subscriptions + update emails -----------------------------------------
  async subscribe(council: string, dto: { projectId: string; participantId: string; subscribe?: boolean }) {
    if (!dto.projectId || !dto.participantId) throw new BadRequestException('A project and participant are required');
    return this.tenant.withUser(council, null, async (c) => {
      if (dto.subscribe === false) await c.query(`DELETE FROM property.engagement_subscription WHERE project_id=$1 AND participant_id=$2`, [dto.projectId, dto.participantId]);
      else await c.query(`INSERT INTO property.engagement_subscription (project_id, participant_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [dto.projectId, dto.participantId]);
      return { ok: true };
    });
  }
  /** Email an update to a project's subscribers (simulator) — logs one outbound
   *  message per subscriber. Satisfies "communicate with the user database about
   *  new consultations and related updates". */
  async sendProjectUpdate(council: string, user: string | null, id: string, dto: { subject: string; body: string }) {
    if (!dto.subject) throw new BadRequestException('A subject is required');
    return this.tenant.withUser(council, user, async (c) => {
      const subs = (await c.query(
        `SELECT ep.id, ep.email FROM property.engagement_subscription s
           JOIN property.engagement_participant ep ON ep.id=s.participant_id
          WHERE s.project_id=$1 AND ep.subscribed AND ep.is_active`, [id])).rows;
      for (const s of subs) {
        await c.query(`INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
          VALUES ('engagement_participant',$1,'email','outbound',$2,$3,$4)`, [s.id, dto.subject, dto.body || null, user]);
      }
      return { sentCount: subs.length };
    });
  }

  // ---- Reporting -------------------------------------------------------------
  /** Real-time report for a project over an optional date range: quantitative
   *  (page views, participants, responses, demographic breakdowns) + qualitative
   *  (comments, open-text answers) + per-question aggregation. */
  async projectReport(council: string, id: string, range: { from?: string; to?: string } = {}) {
    const project = await this.getProject(council, id);
    const rp: any[] = [id];
    const dateClause = (col: string) => {
      let cl = '';
      if (range.from) { rp.push(range.from); cl += ` AND ${col} >= $${rp.length}`; }
      if (range.to) { rp.push(range.to); cl += ` AND ${col} <= ($${rp.length}::date + 1)`; }
      return cl;
    };
    const pv = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.engagement_pageview WHERE project_id=$1${dateClause('occurred_at')}`, rp))[0].n;
    const rp2: any[] = [id]; const dc2 = (col: string) => { let cl = ''; if (range.from) { rp2.push(range.from); cl += ` AND ${col} >= $${rp2.length}`; } if (range.to) { rp2.push(range.to); cl += ` AND ${col} <= ($${rp2.length}::date + 1)`; } return cl; };
    const responses = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n, count(DISTINCT participant_id)::int AS people FROM property.engagement_response WHERE project_id=$1${dc2('submitted_at')}`, rp2))[0];
    // demographic breakdowns from response snapshots
    const demoBreak = async (key: string) => this.tenant.query(council,
      `SELECT COALESCE(demographics->>'${key}','(not given)') AS "label", count(*)::int AS "count"
         FROM property.engagement_response WHERE project_id=$1 GROUP BY 1 ORDER BY count(*) DESC`, [id]);
    const bySuburb = await demoBreak('suburb');
    const byAge = await demoBreak('age_band');
    const byGender = await demoBreak('gender');
    // per-question aggregation for choice/rating questions; sample text answers
    const questionStats: any[] = [];
    for (const s of project.surveys) {
      for (const q of s.questions) {
        if (['single', 'multi', 'boolean'].includes(q.qtype)) {
          const rows = await this.tenant.query<any>(council,
            `SELECT val AS "label", count(*)::int AS "count" FROM (
                SELECT a.value AS val FROM property.engagement_answer a WHERE a.question_id=$1 AND a.value IS NOT NULL AND a.value <> ''
                UNION ALL
                SELECT jsonb_array_elements_text(a.values) FROM property.engagement_answer a WHERE a.question_id=$1 AND a.values IS NOT NULL) t
              GROUP BY val ORDER BY count(*) DESC`, [q.id]);
          questionStats.push({ questionId: q.id, prompt: q.prompt, qtype: q.qtype, survey: s.name, breakdown: rows });
        } else if (q.qtype === 'rating' || q.qtype === 'number') {
          const agg = (await this.tenant.query<any>(council, `SELECT round(avg(value::numeric),2) AS "avg", count(*)::int AS "count" FROM property.engagement_answer WHERE question_id=$1 AND value ~ '^[0-9.]+$'`, [q.id]))[0];
          questionStats.push({ questionId: q.id, prompt: q.prompt, qtype: q.qtype, survey: s.name, average: agg.avg, count: agg.count });
        } else {
          // Free text. The report carries a FIRST PAGE only — a consultation
          // with 500 written submissions cannot be shown, and should not be
          // fetched, in one response. `total` is what makes the rest reachable:
          // without it the screen could not tell 50 responses from 500, so it
          // showed the newest fifty and gave no sign the other 450 existed. The
          // rest come from questionResponses() a page at a time, or from the
          // responses export in full.
          const texts = await this.tenant.query<any>(council,
            `SELECT value AS "text" FROM property.engagement_answer
              WHERE question_id=$1 AND value IS NOT NULL AND value<>'' ORDER BY id DESC LIMIT $2`, [q.id, TEXT_ANSWER_PAGE]);
          const total = (await this.tenant.query<any>(council,
            `SELECT count(*)::int AS n FROM property.engagement_answer WHERE question_id=$1 AND value IS NOT NULL AND value<>''`, [q.id]))[0].n;
          questionStats.push({
            questionId: q.id, prompt: q.prompt, qtype: q.qtype, survey: s.name,
            comments: texts.map((t) => t.text), total, hasMore: total > texts.length,
          });
        }
      }
    }
    const comments = await this.tenant.query(council,
      `SELECT c.body, c.status, c.created_at AS "createdAt", ep.username AS "participant"
         FROM property.engagement_comment c LEFT JOIN property.engagement_participant ep ON ep.id=c.participant_id
        WHERE c.project_id=$1 ORDER BY c.created_at DESC LIMIT 200`, [id]);
    const commentCounts = (await this.tenant.query<any>(council, `SELECT count(*) FILTER (WHERE status='approved')::int AS approved, count(*) FILTER (WHERE status='pending')::int AS pending, count(*)::int AS total FROM property.engagement_comment WHERE project_id=$1`, [id]))[0];
    return {
      project: { id: project.id, title: project.title, slug: project.slug, status: project.status, stage: project.stage, category: project.category },
      range,
      quantitative: { pageViews: pv, responses: responses.n, participants: responses.people, comments: commentCounts },
      demographics: { bySuburb, byAge, byGender },
      questionStats,
      comments,
    };
  }

  /** Hub-wide real-time report across ALL consultations for a date range:
   *  headline totals, a day-by-day activity trend, per-consultation metrics and
   *  a pooled demographic breakdown. Powers the module's Reporting screen. */
  async hubReport(council: string, range: { from?: string; to?: string } = {}) {
    // date filter helper for a timestamp column (rebuilds params per query)
    const withRange = (base: any[], col: string) => {
      const p = [...base]; let cl = '';
      if (range.from) { p.push(range.from); cl += ` AND ${col} >= $${p.length}`; }
      if (range.to) { p.push(range.to); cl += ` AND ${col} <= ($${p.length}::date + 1)`; }
      return { p, cl };
    };
    const pv = withRange([], 'occurred_at');
    const pageViews = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.engagement_pageview WHERE true${pv.cl}`, pv.p))[0].n;
    const rr = withRange([], 'submitted_at');
    const resp = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n, count(DISTINCT participant_id)::int AS people FROM property.engagement_response WHERE true${rr.cl}`, rr.p))[0];
    const totals = (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.engagement_project WHERE status IN ('published','archived')) AS "consultations",
              (SELECT count(*)::int FROM property.engagement_project WHERE status='published' AND (closes_at IS NULL OR closes_at >= current_date)) AS "open",
              (SELECT count(*)::int FROM property.engagement_participant WHERE is_active) AS "participants",
              (SELECT count(*) FILTER (WHERE status='approved')::int FROM property.engagement_comment) AS "commentsApproved",
              (SELECT count(*) FILTER (WHERE status='pending')::int FROM property.engagement_comment) AS "commentsPending"`))[0];
    // Determine the day window (default: last 30 days, else the given range).
    const spanDays = 30;
    const byDay = await this.tenant.query(council,
      `SELECT to_char(d.day,'DD Mon') AS "label", d.day AS "day",
              COALESCE(v.views,0)::int AS "views", COALESCE(rs.responses,0)::int AS "responses"
         FROM generate_series(
                COALESCE($1::date, current_date - ${spanDays - 1}),
                COALESCE($2::date, current_date), interval '1 day') AS d(day)
         LEFT JOIN (SELECT date_trunc('day', occurred_at) AS day, count(*) AS views FROM property.engagement_pageview GROUP BY 1) v ON v.day = d.day
         LEFT JOIN (SELECT date_trunc('day', submitted_at) AS day, count(*) AS responses FROM property.engagement_response GROUP BY 1) rs ON rs.day = d.day
        ORDER BY d.day`, [range.from || null, range.to || null]);
    const consultations = await this.tenant.query(council,
      `SELECT p.id, p.slug, p.title, p.category, p.status, p.stage, p.closes_at AS "closesAt",
              (p.closes_at IS NOT NULL AND p.closes_at < current_date) AS "closed",
              p.page_views AS "pageViews",
              (SELECT count(*)::int FROM property.engagement_response r WHERE r.project_id=p.id) AS "responses",
              (SELECT count(DISTINCT r.participant_id)::int FROM property.engagement_response r WHERE r.project_id=p.id) AS "participants",
              (SELECT count(*)::int FROM property.engagement_comment c WHERE c.project_id=p.id AND c.status='pending') AS "pendingComments"
         FROM property.engagement_project p
        WHERE p.status IN ('published','archived')
        ORDER BY p.status='published' DESC, p.page_views DESC, p.title`);
    const demoBreak = (key: string) => this.tenant.query(council,
      `SELECT COALESCE(demographics->>'${key}','(not given)') AS "label", count(*)::int AS "count"
         FROM property.engagement_response GROUP BY 1 ORDER BY count(*) DESC LIMIT 12`);
    const demographics = { bySuburb: await demoBreak('suburb'), byAge: await demoBreak('age_band'), byGender: await demoBreak('gender') };
    return {
      range,
      quantitative: { pageViews, responses: resp.n, participants: resp.people, respondents: resp.people,
        consultations: totals.consultations, open: totals.open, participantsTotal: totals.participants,
        commentsApproved: totals.commentsApproved, commentsPending: totals.commentsPending },
      byDay, consultations, demographics,
    };
  }
}
