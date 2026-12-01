import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RatesService } from './rates.service';

import { round2 } from '../common/money';
/* =============================================================================
 * WHAT THE LOCKHART DEMONSTRATION ASKED FOR, ON THE RATES SIDE (12 November).
 *
 *   INTEREST HOLDS. "There are certain reasons I need to turn interest off on
 *   individual rate cards ... every fortnight I get a supplementary list from
 *   the Valuer General, where I most often split properties ... I need to turn
 *   interest off and allow another 30 days for payment." A hold switches
 *   interest off on one assessment (or every assessment) between two dates, for
 *   a reason that is kept. The interest run leaves those days out.
 *
 *   SPLITTING AN ASSESSMENT. "If you've got four parcels under one assessment
 *   and I want to put it into two." The parcels chosen move to a new property
 *   and a new assessment, with its share of the rateable value; the owners come
 *   across; the balance already raised stays where it was raised. Both can be
 *   given an interest hold in the same step.
 *
 *   LINKED ASSESSMENTS. Farmers with four to eight assessments in different
 *   names (a partner, a company, a super fund) "can make one payment and it
 *   gets divvied up to each specific individual assessment". A group holds the
 *   assessments; one payment against the group becomes one receipt on each.
 *
 *   PART OF THE LAND EXEMPT. "Conservation agreements ... automatically reduce
 *   the rates." The share of the land under the agreement is recorded on the
 *   assessment, and the levy charges the ad valorem rate on the rest. The law
 *   that applies is the council's to confirm: the product records the share,
 *   it does not decide it.
 * ===========================================================================*/
const isDate = (v: any) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

@Injectable()
export class AssessmentExtrasService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService) {}

  private async assessment(council: string, id: string) {
    const a = (await this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number AS "assessmentNumber", ra.property_id AS "propertyId", ra.balance, ra.rateable_value AS "rateableValue",
              ra.ratepayer_customer_id AS "ratepayerCustomerId", ra.status
         FROM property.rate_assessment ra WHERE ra.id = $1`, [id]))[0];
    if (!a) throw new NotFoundException('That assessment does not exist.');
    return a;
  }

  // ---- Interest holds ----------------------------------------------------------
  /** The holds on one assessment, and the council-wide ones that also apply to it. */
  async holds(council: string, assessmentId?: string) {
    return this.tenant.query(council,
      `SELECT h.id, h.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber",
              h.from_date::text AS "fromDate", h.to_date::text AS "toDate", h.reason,
              h.created_at AS "createdAt", u.display_name AS "createdBy",
              h.cancelled_at AS "cancelledAt", (h.assessment_id IS NULL) AS "allAssessments",
              (h.cancelled_at IS NULL AND current_date BETWEEN h.from_date AND h.to_date) AS "inForce"
         FROM property.rate_interest_hold h
         LEFT JOIN property.rate_assessment ra ON ra.id = h.assessment_id
         LEFT JOIN platform.app_user u ON u.id = h.created_by
        WHERE ($1::uuid IS NULL AND h.assessment_id IS NULL) OR ($1::uuid IS NOT NULL AND (h.assessment_id = $1::uuid OR h.assessment_id IS NULL))
        ORDER BY h.cancelled_at NULLS FIRST, h.from_date DESC`, [assessmentId || null]);
  }

  async addHold(council: string, user: string | null, b: any) {
    const reason = String(b?.reason || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!reason) throw new BadRequestException('Say why interest is switched off, for example "Split from the Valuer General supplementary list".');
    let from = String(b?.fromDate || '').trim();
    let to = String(b?.toDate || '').trim();
    if (!isDate(from)) from = (await this.tenant.query<{ d: string }>(council, `SELECT current_date::text AS d`))[0].d;
    if (!isDate(to)) {
      const days = Math.round(Number(b?.days));
      if (!(days > 0 && days <= 3660)) throw new BadRequestException('Give the last day of the hold, or the number of days it lasts.');
      to = (await this.tenant.query<{ d: string }>(council, `SELECT ($1::date + ($2 - 1))::text AS d`, [from, days]))[0].d;
    }
    if (to < from) throw new BadRequestException('The hold cannot end before it starts.');
    const assessmentId = b?.allAssessments === true ? null : String(b?.assessmentId || '') || null;
    if (!assessmentId && b?.allAssessments !== true) throw new BadRequestException('Choose the assessment, or say the hold is for every assessment.');
    if (assessmentId) await this.assessment(council, assessmentId);
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.rate_interest_hold (assessment_id, from_date, to_date, reason, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [assessmentId, from, to, reason, user]));
    return { id: r.rows[0].id, fromDate: from, toDate: to };
  }

  async cancelHold(council: string, user: string | null, id: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.rate_interest_hold SET cancelled_at = now(), cancelled_by = $2 WHERE id = $1 AND cancelled_at IS NULL RETURNING id`, [id, user]));
    if (!r.rowCount) throw new NotFoundException('That hold does not exist or has already been cancelled.');
    return { ok: true };
  }

  // ---- Part of the land exempt ------------------------------------------------------
  async partExempt(council: string, assessmentId: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT part_exempt_percent AS "percent", part_exempt_basis AS "basis", part_exempt_area_ha AS "areaHa",
              part_exempt_total_area_ha AS "totalAreaHa", part_exempt_reference AS "reference", part_exempt_from::text AS "fromDate",
              rateable_value AS "rateableValue"
         FROM property.rate_assessment WHERE id = $1`, [assessmentId]))[0];
    if (!r) throw new NotFoundException('That assessment does not exist.');
    const pct = r.percent != null ? Number(r.percent) : null;
    return { ...r, percent: pct, valueRated: pct ? round2(Number(r.rateableValue || 0) * (1 - pct / 100)) : Number(r.rateableValue || 0) };
  }

  async setPartExempt(council: string, user: string | null, assessmentId: string, b: any) {
    await this.assessment(council, assessmentId);
    if (b?.clear === true) {
      await this.tenant.withUser(council, user, (c) => c.query(
        `UPDATE property.rate_assessment SET part_exempt_percent=NULL, part_exempt_basis=NULL, part_exempt_area_ha=NULL, part_exempt_total_area_ha=NULL,
                part_exempt_reference=NULL, part_exempt_from=NULL WHERE id=$1`, [assessmentId]));
      return this.partExempt(council, assessmentId);
    }
    const area = b?.areaHa != null && b.areaHa !== '' ? Number(b.areaHa) : null;
    const total = b?.totalAreaHa != null && b.totalAreaHa !== '' ? Number(b.totalAreaHa) : null;
    let pct = b?.percent != null && b.percent !== '' ? Number(b.percent) : null;
    if (pct == null && area != null && total != null && total > 0) pct = round2((area / total) * 100);
    if (pct == null || !(pct > 0 && pct < 100)) {
      throw new BadRequestException('Give the share of the land that is exempt as a percentage between 0 and 100, or the area exempt and the total area.');
    }
    if (area != null && total != null && area > total) throw new BadRequestException('The area exempt cannot be more than the whole area.');
    const basis = ['conservation_agreement', 'other'].includes(b?.basis) ? b.basis : 'conservation_agreement';
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.rate_assessment SET part_exempt_percent=$2, part_exempt_basis=$3, part_exempt_area_ha=$4, part_exempt_total_area_ha=$5,
              part_exempt_reference=$6, part_exempt_from=$7 WHERE id=$1`,
      [assessmentId, round2(pct), basis, area, total, String(b?.reference || '').trim().slice(0, 120) || null, isDate(b?.fromDate) ? b.fromDate : null]));
    return this.partExempt(council, assessmentId);
  }

  // ---- Linked assessments ------------------------------------------------------
  async groups(council: string) {
    return this.tenant.query(council,
      `SELECT g.id, g.name, g.note, g.allocation, count(m.assessment_id)::int AS "members",
              COALESCE(sum(ra.balance),0) AS "totalBalance"
         FROM property.rate_assessment_group g
         LEFT JOIN property.rate_assessment_group_member m ON m.group_id = g.id
         LEFT JOIN property.rate_assessment ra ON ra.id = m.assessment_id
        GROUP BY g.id ORDER BY g.name`);
  }

  async group(council: string, id: string) {
    const g = (await this.tenant.query<any>(council, `SELECT id, name, note, allocation FROM property.rate_assessment_group WHERE id = $1`, [id]))[0];
    if (!g) throw new NotFoundException('That group of linked assessments does not exist.');
    const members = await this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address", cust.full_name AS "ratepayer", ra.balance
         FROM property.rate_assessment_group_member m
         JOIN property.rate_assessment ra ON ra.id = m.assessment_id
         LEFT JOIN property.property p ON p.id = ra.property_id
         LEFT JOIN property.customer cust ON cust.id = ra.ratepayer_customer_id
        WHERE m.group_id = $1 ORDER BY ra.assessment_number`, [id]);
    return { ...g, members: members.map((m) => ({ ...m, balance: round2(Number(m.balance)) })), totalBalance: round2(members.reduce((t, m) => t + Number(m.balance), 0)) };
  }

  async groupFor(council: string, assessmentId: string) {
    const r = (await this.tenant.query<any>(council, `SELECT group_id AS id FROM property.rate_assessment_group_member WHERE assessment_id = $1`, [assessmentId]))[0];
    return r ? this.group(council, r.id) : null;
  }

  async saveGroup(council: string, user: string | null, b: any) {
    const name = String(b?.name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!name) throw new BadRequestException('Give the group a name, for example "Smith family farms".');
    const allocation = b?.allocation === 'oldest_first' ? 'oldest_first' : 'proportional';
    const ids: string[] = Array.isArray(b?.assessmentIds) ? [...new Set<string>(b.assessmentIds.map((x: any) => String(x)))] : [];
    return this.tenant.withUser(council, user, async (c) => {
      let id = b?.id ? String(b.id) : null;
      if (id) {
        const u = await c.query(`UPDATE property.rate_assessment_group SET name=$2, note=$3, allocation=$4, updated_at=now() WHERE id=$1`, [id, name, b?.note || null, allocation]);
        if (!u.rowCount) throw new NotFoundException('That group of linked assessments does not exist.');
      } else {
        id = (await c.query(`INSERT INTO property.rate_assessment_group (name, note, allocation, created_by) VALUES ($1,$2,$3,$4) RETURNING id`, [name, b?.note || null, allocation, user])).rows[0].id;
      }
      if (Array.isArray(b?.assessmentIds)) {
        if (ids.length < 2) throw new BadRequestException('A group links at least two assessments.');
        const elsewhere = (await c.query(
          `SELECT ra.assessment_number AS n, g.name FROM property.rate_assessment_group_member m
             JOIN property.rate_assessment ra ON ra.id = m.assessment_id JOIN property.rate_assessment_group g ON g.id = m.group_id
            WHERE m.assessment_id = ANY($1::uuid[]) AND m.group_id <> $2`, [ids, id])).rows;
        if (elsewhere.length) throw new BadRequestException(`Assessment ${elsewhere[0].n} is already linked in "${elsewhere[0].name}". An assessment can be in one group only.`);
        const found = (await c.query(`SELECT count(*)::int AS n FROM property.rate_assessment WHERE id = ANY($1::uuid[])`, [ids])).rows[0].n;
        if (found !== ids.length) throw new BadRequestException('One of those assessments does not exist.');
        await c.query(`DELETE FROM property.rate_assessment_group_member WHERE group_id = $1 AND NOT (assessment_id = ANY($2::uuid[]))`, [id, ids]);
        for (const a of ids) await c.query(`INSERT INTO property.rate_assessment_group_member (group_id, assessment_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, a]);
      }
      return { id };
    }).then((r) => this.group(council, r.id as string));
  }

  async deleteGroup(council: string, user: string | null, id: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.rate_assessment_group WHERE id = $1`, [id]));
    if (!r.rowCount) throw new NotFoundException('That group of linked assessments does not exist.');
    return { ok: true };
  }

  /** How one payment is shared across the group: the plan, before anything is receipted. */
  async planGroupPayment(council: string, id: string, amountIn: any) {
    const g = await this.group(council, id);
    const amount = round2(Number(amountIn));
    if (!(amount > 0)) throw new BadRequestException('Enter a payment amount greater than zero.');
    const owing = g.members.filter((m: any) => m.balance > 0);
    const total = round2(owing.reduce((t: number, m: any) => t + m.balance, 0));
    const shares = new Map<string, number>();
    if (total <= 0) {
      shares.set(g.members[0].id, amount);
    } else if (g.allocation === 'oldest_first') {
      // Oldest debt first: the assessment carrying the oldest unpaid instalment is paid first.
      const order = await this.tenant.query<any>(council,
        `SELECT ra.id FROM property.rate_assessment ra WHERE ra.id = ANY($1::uuid[])
          ORDER BY (SELECT min(ai.due_date) FROM property.assessment_instalment ai WHERE ai.assessment_id = ra.id) NULLS LAST, ra.assessment_number`,
        [owing.map((m: any) => m.id)]);
      let left = amount;
      for (const o of order) {
        const m = owing.find((x: any) => x.id === o.id); if (!m || left <= 0) continue;
        const take = round2(Math.min(left, m.balance)); shares.set(m.id, take); left = round2(left - take);
      }
      if (left > 0) shares.set(order[0].id, round2((shares.get(order[0].id) || 0) + left));
    } else {
      // In proportion to what each owes; the cent left by rounding goes to the largest balance.
      const pay = Math.min(amount, total);
      let given = 0;
      for (const m of owing) { const s = round2(pay * (m.balance / total)); shares.set(m.id, s); given = round2(given + s); }
      const biggest = [...owing].sort((a: any, b: any) => b.balance - a.balance)[0];
      shares.set(biggest.id, round2((shares.get(biggest.id) || 0) + round2(pay - given)));
      if (amount > total) shares.set(biggest.id, round2((shares.get(biggest.id) || 0) + round2(amount - total)));
    }
    const lines = g.members.map((m: any) => ({ assessmentId: m.id, assessmentNumber: m.assessmentNumber, ratepayer: m.ratepayer, balance: m.balance, amount: round2(shares.get(m.id) || 0) }))
      .filter((l: any) => l.amount > 0);
    return { groupId: g.id, name: g.name, allocation: g.allocation, amount, totalBalance: total, lines, overpaid: round2(Math.max(0, amount - total)) };
  }

  /** One payment shared across the group: one receipt on each assessment it pays. */
  async payGroup(council: string, user: string | null, id: string, b: any) {
    const plan = await this.planGroupPayment(council, id, b?.amount);
    const ref = String(b?.reference || '').trim().slice(0, 60) || `GROUP ${plan.name}`.slice(0, 60);
    const receipts: any[] = [];
    for (const l of plan.lines) {
      const r = await this.rates.createReceipt(council, user, {
        assessmentId: l.assessmentId, amount: l.amount, tenderType: b?.tenderType, reference: ref, receiptDate: b?.receiptDate,
        notes: `Part of one payment of $${plan.amount.toFixed(2)} shared across the linked assessments "${plan.name}".`,
        paidByCustomerId: b?.paidByCustomerId || null, channel: b?.channel,
      });
      receipts.push({ assessmentNumber: l.assessmentNumber, amount: l.amount, receiptNumber: r.receiptNumber, balanceAfter: r.balanceAfter });
    }
    return { ...plan, receipts };
  }

  // ---- Splitting an assessment ------------------------------------------------------
  async splitPreview(council: string, assessmentId: string) {
    const a = await this.assessment(council, assessmentId);
    const parcels = await this.tenant.query<any>(council,
      `SELECT pc.id, pc.parcel_number AS "parcelNumber", pc.title_fields->>'lot' AS lot, pc.title_fields->>'plan' AS plan,
              pc.land_area AS "landArea"
         FROM property.property_parcel pp JOIN property.parcel pc ON pc.id = pp.parcel_id
        WHERE pp.property_id = $1 AND pc.superseded_by_transaction_id IS NULL
        ORDER BY pc.parcel_number`, [a.propertyId]);
    return { assessment: a, parcels };
  }

  async split(council: string, user: string | null, assessmentId: string, b: any) {
    const a = await this.assessment(council, assessmentId);
    if (a.status !== 'active') throw new BadRequestException('Only an active assessment can be split.');
    const chosen: string[] = Array.isArray(b?.parcelIds) ? [...new Set<string>(b.parcelIds.map((x: any) => String(x)))] : [];
    if (!chosen.length) throw new BadRequestException('Choose the parcels that move to the new assessment.');
    const { parcels } = await this.splitPreview(council, assessmentId);
    if (chosen.some((id) => !parcels.find((p: any) => p.id === id))) throw new BadRequestException('Every parcel moved must be one of this assessment\'s parcels.');
    if (chosen.length >= parcels.length) throw new BadRequestException('Leave at least one parcel on this assessment. To move every parcel, change the property instead.');
    const oldValue = Number(a.rateableValue || 0);
    let newValue = b?.newRateableValue != null && b.newRateableValue !== '' ? round2(Number(b.newRateableValue)) : null;
    if (newValue == null) {
      // Shared by land area where every parcel has one, otherwise by the number of parcels.
      const area = (ids: string[]) => parcels.filter((p: any) => ids.includes(p.id)).reduce((t: number, p: any) => t + Number(p.landArea || 0), 0);
      const allHaveArea = parcels.every((p: any) => Number(p.landArea) > 0);
      const share = allHaveArea ? area(chosen) / area(parcels.map((p: any) => p.id)) : chosen.length / parcels.length;
      newValue = round2(oldValue * share);
    }
    if (!(newValue >= 0) || newValue > oldValue) throw new BadRequestException('The new assessment\'s rateable value must be between nothing and this assessment\'s whole value.');
    const holdDays = Math.round(Number(b?.holdInterestDays || 0));
    const reason = String(b?.reason || '').trim().slice(0, 300) || 'Assessment split';

    const res = await this.tenant.withUser(council, user, async (c) => {
      const old = (await c.query(`SELECT * FROM property.property WHERE id = $1`, [a.propertyId])).rows[0];
      if (!old) throw new BadRequestException('This assessment has no property to split.');
      const propertyNumber = (await c.query(`SELECT property.formatted_number('property', meta.next_sequence_value('PROPERTY_NUMBER')::text) AS v`)).rows[0].v;
      const address = String(b?.newAddress || '').trim().slice(0, 300)
        || `${old.formatted_address || 'Property'} (part, split from assessment ${a.assessmentNumber})`;
      const np = (await c.query(
        `INSERT INTO property.property (property_number, street_id, formatted_address, classification_id, house_number_from, house_number_to, house_number_suffix, property_name, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`,
        [propertyNumber, old.street_id, address, old.classification_id, b?.newAddress ? null : old.house_number_from, b?.newAddress ? null : old.house_number_to,
         b?.newAddress ? null : old.house_number_suffix, old.property_name, user])).rows[0].id;
      await c.query(`UPDATE property.property_parcel SET property_id = $1 WHERE property_id = $2 AND parcel_id = ANY($3::uuid[])`, [np, a.propertyId, chosen]);
      // The current owners and ratepayers come across.
      await c.query(
        `INSERT INTO property.property_role (property_id, customer_id, role, ownership_share, start_date, is_current, ownership_type, is_primary)
         SELECT $1, customer_id, role, ownership_share, current_date, true, ownership_type, is_primary
           FROM property.property_role WHERE property_id = $2 AND is_current`, [np, a.propertyId]);
      const src = (await c.query(`SELECT * FROM property.rate_assessment WHERE id = $1`, [assessmentId])).rows[0];
      const num = (await c.query(`SELECT property.formatted_number('assessment', meta.next_sequence_value('RATE_ASSESSMENT_NUMBER')::text) AS v`)).rows[0].v;
      const na = (await c.query(
        `INSERT INTO property.rate_assessment
           (assessment_number, property_id, ratepayer_customer_id, rating_category_id, rating_category, rating_zone_id, rateable_value, status, effective_date, balance, rateable, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'active',current_date,0,true,$8) RETURNING id`,
        [num, np, src.ratepayer_customer_id, src.rating_category_id, src.rating_category, src.rating_zone_id, newValue,
         `Split from assessment ${a.assessmentNumber}: ${reason}`])).rows[0].id;
      await c.query(`UPDATE property.rate_assessment SET rateable_value = $2 WHERE id = $1`, [assessmentId, round2(oldValue - newValue)]);
      if (holdDays > 0) {
        for (const id of [assessmentId, na]) {
          await c.query(
            `INSERT INTO property.rate_interest_hold (assessment_id, from_date, to_date, reason, created_by)
             VALUES ($1, current_date, current_date + ($2 - 1), $3, $4)`, [id, holdDays, `${reason} (split ${a.assessmentNumber})`, user]);
        }
      }
      return { newAssessmentId: na, newAssessmentNumber: num, newPropertyId: np, newPropertyNumber: propertyNumber };
    });
    return { ...res, oldAssessmentNumber: a.assessmentNumber, oldRateableValue: round2(oldValue - newValue), newRateableValue: newValue, parcelsMoved: chosen.length, interestHoldDays: holdDays };
  }

  /* ---- Build 46 (demo R1): the format of assessment and property numbers. ---- */
  async numberFormats(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT code, prefix, digits, check_digit AS "checkDigit", enforce, updated_at AS "updatedAt" FROM property.number_format ORDER BY code`);
    const out: any[] = [];
    for (const r of rows) {
      const [x] = await this.tenant.query<any>(council, `SELECT property.formatted_number($1, '123') AS sample`, [r.code]);
      out.push({ ...r, sample: r.enforce ? x.sample : null });
    }
    return out;
  }
  async saveNumberFormat(council: string, user: string | null, code: string, b: any) {
    if (!['assessment', 'property'].includes(code)) throw new BadRequestException('Formats are kept for assessment and property numbers.');
    const prefix = String(b?.prefix ?? '').trim();
    if (!/^[A-Za-z0-9\-\/]{0,6}$/.test(prefix)) throw new BadRequestException('A prefix is up to six letters, digits, hyphens or slashes.');
    const digits = Math.round(Number(b?.digits ?? 0));
    if (!(digits >= 0 && digits <= 15)) throw new BadRequestException('The length is between 0 (as many as needed) and 15 digits.');
    const check = String(b?.checkDigit || 'none');
    if (!['none', 'mod10', 'mod11'].includes(check)) throw new BadRequestException('The check digit is none, mod 10 (Luhn) or mod 11.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.number_format SET prefix=$2, digits=$3, check_digit=$4, enforce=$5, updated_at=now(), updated_by=$6 WHERE code=$1`, [code, prefix, digits, check, b?.enforce === true, user]));
    return this.numberFormats(council);
  }
  async checkNumber(council: string, code: string, value: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT property.number_valid($1, $2) AS ok`, [code, String(value || '')]);
    return { value, valid: !!r?.ok };
  }
}
