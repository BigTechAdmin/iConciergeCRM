import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { ArService } from '../ar/ar.service';

import { round2 } from '../common/money';
/* =============================================================================
 * THE THREE REGISTERS: CEMETERY, LEASES AND LICENCES, LEGAL DOCUMENTS.
 *
 * They are one module because of what they share rather than what they are
 * about: a unified search across all three, a dashboard each, documents against
 * any record, and access control strict enough that the legal register is
 * readable only by the people a council chooses.
 *
 * ---- 1. THE INTERMENT REGISTER IS KEPT FOR EVER --------------------------
 *
 * Under the Cemeteries and Crematoria Act 2013 (NSW) an interment authority
 * must keep a register of interments, and in NSW a burial register is retained
 * as a State archive. A resident's right to erasure does not reach it. That is
 * the same answer this product already gives for a rate assessment, and the
 * erasure plan says so in those words rather than quietly failing to erase.
 *
 * `cause_of_death` is the most sensitive column in this product. It is here
 * because the requirement asks for it and because an interment authority is
 * given it on the certificate of disposal. It is never in a list response, only
 * in the detail of one interment, and the privacy classification names it.
 *
 * ---- 2. A LEASE'S RENT IS A SCHEDULE, NOT A FIELD ------------------------
 *
 * The charge rows carry the amount, the frequency and the period they have been
 * invoiced to. So "what is due to be invoiced" is a question with one answer,
 * running the generator twice cannot charge a tenant twice (the unique index in
 * migration 0305 refuses it in the database rather than in this file), and a
 * rent review produces a NEW charge row instead of editing the old one, so what
 * the tenant was charged last year is still readable after the review.
 *
 * ---- 3. A LEGAL DOCUMENT IS SUPERSEDED, NEVER OVERWRITTEN ----------------
 *
 * A deed of variation does not replace the deed, it follows it. The register is
 * a chain: each document can name the one it supersedes, the version number is
 * maintained from the chain, and "what was the agreement in March" has an
 * answer.
 *
 * ---- WHAT IS DELIBERATELY NOT HERE --------------------------------------
 *
 * NO PLOT STATUS IS WRITTEN FROM THIS FILE. The plot's status, interment count
 * and right count are maintained by the trigger in migration 0305, recomputed
 * from the rights and the interments. "Available" on an occupied grave is the
 * one error in this register that cannot be apologised for, and a status two
 * officers can each set by hand is that error waiting to happen.
 *
 * NO CPI FEED. A CPI review reads the two index numbers an officer enters,
 * because the Australian Bureau of Statistics series a lease names is the
 * lease's own term, and a product that guessed the series would be wrong
 * quietly. What the module does instead is keep the two numbers and the series
 * name, so the tenant can be shown the working.
 * ===========================================================================*/

const num = (v: any) => (v == null || v === '' ? 0 : Number(v));
const txt = (v: any) => (v == null ? null : String(v).trim() || null);
const CAP = 500;

/** The interval each charge frequency covers, for the invoice generator. */
const FREQ_INTERVAL: Record<string, string> = {
  weekly: '7 days', fortnightly: '14 days', monthly: '1 month',
  quarterly: '3 months', half_yearly: '6 months', annual: '1 year',
};

/** How many times a frequency falls in a year, for an annualised figure. */
const FREQ_PER_YEAR: Record<string, number> = {
  weekly: 52, fortnightly: 26, monthly: 12, quarterly: 4,
  half_yearly: 2, annual: 1, one_off: 0,
};

const esc = (s: any) =>
  String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

@Injectable()
export class RegistersService {
  private readonly log = new Logger('RegistersService');

  constructor(
    private readonly tenant: TenantService,
    private readonly email: EmailService,
    private readonly ar: ArService,
  ) {}

  /* =========================================================================
   * 0. SETTINGS
   * ===================================================================== */

  private readonly SETTINGS_COLS = `
      cemetery_revenue_account_id AS "cemeteryRevenueAccountId",
      lease_revenue_account_id AS "leaseRevenueAccountId",
      cemetery_right_notice_days AS "cemeteryRightNoticeDays",
      lease_end_notice_days AS "leaseEndNoticeDays",
      lease_obligation_notice_days AS "leaseObligationNoticeDays",
      legal_action_notice_days AS "legalActionNoticeDays",
      records_notify_email AS "recordsNotifyEmail",
      cpi_series_note AS "cpiSeriesNote",
      updated_at AS "updatedAt"`;

  async settingsFor(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT ${this.SETTINGS_COLS} FROM property.register_settings WHERE id=1`);
    return s || {};
  }

  private async settings(c: PoolClient) {
    const [s] = (await c.query<any>(
      `SELECT cemetery_revenue_account_id, lease_revenue_account_id,
              cemetery_right_notice_days, lease_end_notice_days,
              lease_obligation_notice_days, legal_action_notice_days,
              records_notify_email, cpi_series_note
         FROM property.register_settings WHERE id=1`)).rows;
    return s || {};
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const days = (v: any) => (v == null || v === '' ? null : Math.max(0, Number(v)));
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.register_settings
            SET cemetery_revenue_account_id = $1,
                lease_revenue_account_id = $2,
                cemetery_right_notice_days = COALESCE($3, cemetery_right_notice_days),
                lease_end_notice_days = COALESCE($4, lease_end_notice_days),
                lease_obligation_notice_days = COALESCE($5, lease_obligation_notice_days),
                legal_action_notice_days = COALESCE($6, legal_action_notice_days),
                records_notify_email = $7,
                cpi_series_note = $8,
                updated_by = $9
          WHERE id = 1`,
        [dto?.cemeteryRevenueAccountId || null, dto?.leaseRevenueAccountId || null,
          days(dto?.cemeteryRightNoticeDays), days(dto?.leaseEndNoticeDays),
          days(dto?.leaseObligationNoticeDays), days(dto?.legalActionNoticeDays),
          txt(dto?.recordsNotifyEmail), txt(dto?.cpiSeriesNote), user]);
      /* Read back on the transaction's own client. Going through the pool reads
         a different connection and answers with the row as it was BEFORE the
         save, to the one person who had just acted. */
      const [s] = (await c.query<any>(
        `SELECT ${this.SETTINGS_COLS} FROM property.register_settings WHERE id=1`)).rows;
      return s;
    });
  }

  /* =========================================================================
   * 1. THE CEMETERIES, THEIR SECTIONS AND THEIR PLOTS
   * ===================================================================== */

  async listCemeteries(council: string) {
    return this.tenant.query<any>(council,
      `SELECT cm.id, cm.code, cm.name, cm.address, cm.description,
              cm.historic_register_location AS "historicRegisterLocation",
              cm.is_active AS "isActive", cm.sort_order AS "sortOrder", cm.notes,
              (SELECT count(*) FROM property.cemetery_section s WHERE s.cemetery_id=cm.id) AS "sectionCount",
              (SELECT count(*) FROM property.cemetery_plot p WHERE p.cemetery_id=cm.id) AS "plotCount",
              (SELECT count(*) FROM property.cemetery_plot p
                WHERE p.cemetery_id=cm.id AND p.status='available') AS "availableCount",
              (SELECT count(*) FROM property.cemetery_plot p
                 JOIN property.cemetery_interment i ON i.plot_id=p.id
                WHERE p.cemetery_id=cm.id) AS "intermentCount"
         FROM property.cemetery cm
        ORDER BY cm.sort_order, cm.name`);
  }

  async saveCemetery(council: string, user: string | null, dto: any) {
    const code = txt(dto?.code);
    const name = txt(dto?.name);
    if (!code) throw new BadRequestException('A cemetery needs a code.');
    if (!name) throw new BadRequestException('A cemetery needs a name.');
    return this.tenant.withUser(council, user, async (c) => {
      const params = [code, name, txt(dto?.address), txt(dto?.description),
        txt(dto?.historicRegisterLocation), dto?.isActive !== false,
        dto?.sortOrder == null ? 100 : Number(dto.sortOrder), txt(dto?.notes), user];
      if (dto?.id) {
        await c.query(
          `UPDATE property.cemetery
              SET code=$1, name=$2, address=$3, description=$4,
                  historic_register_location=$5, is_active=$6, sort_order=$7,
                  notes=$8, updated_by=$9
            WHERE id=$10`, [...params, dto.id]);
        return { id: dto.id };
      }
      const [row] = (await c.query<any>(
        `INSERT INTO property.cemetery
           (code, name, address, description, historic_register_location,
            is_active, sort_order, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`, params)).rows;
      return { id: row.id };
    });
  }

  async listSections(council: string, cemeteryId?: string) {
    return this.tenant.query<any>(council,
      `SELECT s.id, s.cemetery_id AS "cemeteryId", cm.name AS "cemeteryName",
              s.code, s.name, s.kind, s.description, s.sort_order AS "sortOrder",
              (SELECT count(*) FROM property.cemetery_plot p WHERE p.section_id=s.id) AS "plotCount",
              (SELECT count(*) FROM property.cemetery_plot p
                WHERE p.section_id=s.id AND p.status='available') AS "availableCount"
         FROM property.cemetery_section s
         JOIN property.cemetery cm ON cm.id=s.cemetery_id
        WHERE ($1::uuid IS NULL OR s.cemetery_id=$1::uuid)
        ORDER BY cm.sort_order, cm.name, s.sort_order, s.code`, [cemeteryId || null]);
  }

  async saveSection(council: string, user: string | null, dto: any) {
    if (!dto?.cemeteryId) throw new BadRequestException('Choose the cemetery this section is in.');
    const code = txt(dto?.code);
    const name = txt(dto?.name);
    if (!code) throw new BadRequestException('A section needs a code.');
    if (!name) throw new BadRequestException('A section needs a name.');
    return this.tenant.withUser(council, user, async (c) => {
      const params = [dto.cemeteryId, code, name, txt(dto?.kind) || 'lawn',
        txt(dto?.description), dto?.sortOrder == null ? 100 : Number(dto.sortOrder), user];
      if (dto?.id) {
        await c.query(
          `UPDATE property.cemetery_section
              SET cemetery_id=$1, code=$2, name=$3, kind=$4, description=$5,
                  sort_order=$6, updated_by=$7
            WHERE id=$8`, [...params, dto.id]);
        return { id: dto.id };
      }
      const [row] = (await c.query<any>(
        `INSERT INTO property.cemetery_section
           (cemetery_id, code, name, kind, description, sort_order, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`, params)).rows;
      return { id: row.id };
    });
  }

  /** The plot register, which is also the "find me a grave" search. */
  async listPlots(council: string, q: any = {}) {
    const limit = Math.min(Number(q.limit) || 100, CAP);
    return this.tenant.query<any>(council,
      `SELECT p.id, p.cemetery_id AS "cemeteryId", cm.name AS "cemeteryName",
              p.section_id AS "sectionId", s.code AS "sectionCode", s.name AS "sectionName",
              s.kind AS "sectionKind",
              p.row_ref AS "rowRef", p.plot_number AS "plotNumber",
              p.plot_type AS "plotType", p.status, p.capacity,
              p.interment_count AS "intermentCount", p.right_count AS "rightCount",
              p.latitude, p.longitude, p.is_reservable AS "isReservable",
              p.unavailable_reason AS "unavailableReason", p.notes,
              /* The plot's own reference, built from how a council finds it. */
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "reference",
              (SELECT string_agg(i.deceased_name, ', ' ORDER BY i.date_of_interment)
                 FROM property.cemetery_interment i
                WHERE i.plot_id=p.id AND i.exhumed_at IS NULL) AS "interred",
              (SELECT string_agg(r.holder_name, ', ')
                 FROM property.cemetery_right r
                WHERE r.plot_id=p.id AND r.state IN ('current','exercised')) AS "holders"
         FROM property.cemetery_plot p
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
        WHERE ($1::uuid IS NULL OR p.cemetery_id=$1::uuid)
          AND ($2::uuid IS NULL OR p.section_id=$2::uuid)
          AND ($3::text IS NULL OR p.status=$3::text)
          AND ($4::text IS NULL OR p.plot_type=$4::text)
          AND ($5::text IS NULL OR concat_ws(' ', cm.code, s.code, p.row_ref, p.plot_number)
                                     ILIKE '%'||$5::text||'%')
        ORDER BY cm.sort_order, cm.name, s.sort_order NULLS LAST, s.code NULLS LAST,
                 p.row_ref NULLS FIRST, p.plot_number
        LIMIT ${limit}`,
      [q.cemeteryId || null, q.sectionId || null, txt(q.status), txt(q.plotType), txt(q.search)]);
  }

  async plotsCount(council: string, q: any = {}) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.cemetery_plot p
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
        WHERE ($1::uuid IS NULL OR p.cemetery_id=$1::uuid)
          AND ($2::uuid IS NULL OR p.section_id=$2::uuid)
          AND ($3::text IS NULL OR p.status=$3::text)
          AND ($4::text IS NULL OR p.plot_type=$4::text)
          AND ($5::text IS NULL OR concat_ws(' ', cm.code, s.code, p.row_ref, p.plot_number)
                                     ILIKE '%'||$5::text||'%')`,
      [q.cemeteryId || null, q.sectionId || null, txt(q.status), txt(q.plotType), txt(q.search)]);
    return { count: r?.n || 0 };
  }

  async savePlot(council: string, user: string | null, dto: any) {
    if (!dto?.cemeteryId) throw new BadRequestException('Choose the cemetery this plot is in.');
    const plotNumber = txt(dto?.plotNumber);
    if (!plotNumber) throw new BadRequestException('A plot needs a number.');
    const capacity = dto?.capacity == null ? 1 : Number(dto.capacity);
    if (!(capacity >= 1)) throw new BadRequestException('A plot takes at least one interment.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        /* The status, the interment count and the right count are NOT in this
           update. They are maintained by the trigger from the rights and the
           interments, and this screen cannot overrule them. What an officer CAN
           say is that the ground itself is not reservable, which the trigger
           reads. */
        const [existing] = (await c.query<any>(
          `SELECT interment_count FROM property.cemetery_plot WHERE id=$1`, [dto.id])).rows;
        if (!existing) throw new NotFoundException('Plot not found.');
        if (capacity < num(existing.interment_count)) {
          throw new BadRequestException(
            `This plot already holds ${existing.interment_count} interment(s), so its capacity cannot be set to ${capacity}.`);
        }
        /* A SAVE THAT DOES NOT MENTION THE COORDINATES LEAVES THEM ALONE.
         *
         * This is the draft preservation rule this product applies everywhere
         * else, and the surveyed position of a grave is the field it matters
         * most for: coordinates go onto a plot once, from a survey, and a
         * later save about something else entirely (marking the ground
         * unusable, correcting a row number) must not throw them away. The
         * suite found exactly that, by saving a plot without mentioning them.
         *
         * ABSENT is different from EMPTY, which is why this is a flag rather
         * than a COALESCE: sending the field empty CLEARS it, because a
         * coordinate entered against the wrong grave has to be removable, and
         * COALESCE alone cannot tell the two apart. */
        const saysLat = Object.prototype.hasOwnProperty.call(dto || {}, 'latitude');
        const saysLng = Object.prototype.hasOwnProperty.call(dto || {}, 'longitude');
        await c.query(
          `UPDATE property.cemetery_plot
              SET cemetery_id=$1, section_id=$2, row_ref=$3, plot_number=$4,
                  plot_type=$5, capacity=$6,
                  latitude  = CASE WHEN $13 THEN $7::numeric ELSE latitude END,
                  longitude = CASE WHEN $14 THEN $8::numeric ELSE longitude END,
                  is_reservable=$9, unavailable_reason=$10, notes=$11, updated_by=$12
            WHERE id=$15`,
          [dto.cemeteryId, dto.sectionId || null, txt(dto?.rowRef), plotNumber,
            txt(dto?.plotType) || 'single', capacity,
            dto?.latitude == null || dto.latitude === '' ? null : Number(dto.latitude),
            dto?.longitude == null || dto.longitude === '' ? null : Number(dto.longitude),
            dto?.isReservable !== false, txt(dto?.unavailableReason), txt(dto?.notes),
            user, saysLat, saysLng, dto.id]);
        /* The status is NOT written here, and there is no nudge either: the
           BEFORE trigger in migration 0305 settles it from `is_reservable` on
           the way in, so marking the ground unusable takes effect on this
           save rather than waiting for the next right to be granted. */
        return { id: dto.id };
      }
      const [row] = (await c.query<any>(
        `INSERT INTO property.cemetery_plot
           (cemetery_id, section_id, row_ref, plot_number, plot_type, capacity,
            latitude, longitude, is_reservable, unavailable_reason, notes,
            status, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'available',$12,$12)
         RETURNING id`,
        [dto.cemeteryId, dto.sectionId || null, txt(dto?.rowRef), plotNumber,
          txt(dto?.plotType) || 'single', capacity,
          dto?.latitude == null || dto.latitude === '' ? null : Number(dto.latitude),
          dto?.longitude == null || dto.longitude === '' ? null : Number(dto.longitude),
          dto?.isReservable !== false, txt(dto?.unavailableReason), txt(dto?.notes), user])).rows;
      return { id: row.id };
    });
  }

  /* A cemetery is laid out in rows of numbered plots, and a council setting one
   * up types the range rather than three hundred plots. Plots that already
   * exist are reported and skipped rather than failing the whole range, because
   * extending a row by ten is the ordinary use of this. */
  async createPlotRange(council: string, user: string | null, dto: any) {
    if (!dto?.cemeteryId) throw new BadRequestException('Choose the cemetery.');
    const from = Number(dto?.from), to = Number(dto?.to);
    if (!Number.isInteger(from) || !Number.isInteger(to)) {
      throw new BadRequestException('Give the first and last plot number as whole numbers.');
    }
    if (to < from) throw new BadRequestException('The last plot number is before the first.');
    if (to - from + 1 > 500) {
      throw new BadRequestException('That is more than 500 plots in one range. Do it a row at a time.');
    }
    const pad = Math.max(0, Number(dto?.pad) || 0);
    const capacity = dto?.capacity == null ? 1 : Math.max(1, Number(dto.capacity));
    return this.tenant.withUser(council, user, async (c) => {
      const created: string[] = [], skipped: string[] = [];
      for (let n = from; n <= to; n++) {
        const label = pad ? String(n).padStart(pad, '0') : String(n);
        const [dup] = (await c.query<any>(
          `SELECT id FROM property.cemetery_plot
            WHERE cemetery_id=$1 AND section_id IS NOT DISTINCT FROM $2::uuid
              AND row_ref IS NOT DISTINCT FROM $3 AND plot_number=$4`,
          [dto.cemeteryId, dto.sectionId || null, txt(dto?.rowRef), label])).rows;
        if (dup) { skipped.push(label); continue; }
        await c.query(
          `INSERT INTO property.cemetery_plot
             (cemetery_id, section_id, row_ref, plot_number, plot_type, capacity,
              is_reservable, status, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,true,'available',$7,$7)`,
          [dto.cemeteryId, dto.sectionId || null, txt(dto?.rowRef), label,
            txt(dto?.plotType) || 'single', capacity, user]);
        created.push(label);
      }
      return {
        created: created.length, skipped: skipped.length,
        skippedNumbers: skipped.slice(0, 20),
        message: skipped.length
          ? `${created.length} plot(s) created. ${skipped.length} already existed and were left alone.`
          : `${created.length} plot(s) created.`,
      };
    });
  }

  /** Everything about one plot: the rights, the interments and the memorials. */
  async getPlot(council: string, id: string) {
    const [plot] = await this.tenant.query<any>(council,
      `SELECT p.id, p.cemetery_id AS "cemeteryId", cm.name AS "cemeteryName", cm.code AS "cemeteryCode",
              cm.historic_register_location AS "historicRegisterLocation",
              p.section_id AS "sectionId", s.code AS "sectionCode", s.name AS "sectionName",
              s.kind AS "sectionKind", p.row_ref AS "rowRef", p.plot_number AS "plotNumber",
              p.plot_type AS "plotType", p.status, p.capacity,
              p.interment_count AS "intermentCount", p.right_count AS "rightCount",
              p.latitude, p.longitude, p.is_reservable AS "isReservable",
              p.unavailable_reason AS "unavailableReason", p.notes,
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "reference",
              p.created_at AS "createdAt", p.updated_at AS "updatedAt"
         FROM property.cemetery_plot p
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
        WHERE p.id=$1`, [id]);
    if (!plot) throw new NotFoundException('Plot not found.');
    const rights = await this.tenant.query<any>(council,
      `SELECT r.id, r.reference, r.holder_customer_id AS "holderCustomerId",
              r.holder_name AS "holderName", r.holder_contact AS "holderContact",
              r.holder_address AS "holderAddress", r.debtor_id AS "debtorId",
              d.name AS "debtorName", r.granted_date AS "grantedDate",
              r.term_years AS "termYears", r.expires_on AS "expiresOn", r.state,
              r.transferred_to_right_id AS "transferredToRightId",
              r.transferred_at AS "transferredAt", r.transfer_note AS "transferNote",
              r.surrendered_at AS "surrenderedAt", r.surrender_note AS "surrenderNote",
              r.fee_amount AS "feeAmount", r.ar_invoice_id AS "arInvoiceId",
              i.invoice_number AS "invoiceNumber", r.note
         FROM property.cemetery_right r
         LEFT JOIN property.ar_debtor d ON d.id=r.debtor_id
         LEFT JOIN property.ar_invoice i ON i.id=r.ar_invoice_id
        WHERE r.plot_id=$1
        ORDER BY r.granted_date NULLS LAST, r.created_at`, [id]);
    const interments = await this.tenant.query<any>(council,
      `SELECT i.id, i.reference, i.kind, i.deceased_name AS "deceasedName",
              i.date_of_death AS "dateOfDeath", i.age_at_death AS "ageAtDeath",
              i.date_of_interment AS "dateOfInterment", i.time_of_interment AS "timeOfInterment",
              i.depth_metres AS "depthMetres", i.funeral_director AS "funeralDirector",
              i.officiant, i.denomination, i.right_id AS "rightId",
              i.exhumed_at AS "exhumedAt", i.exhumed_to AS "exhumedTo",
              i.fee_amount AS "feeAmount", i.ar_invoice_id AS "arInvoiceId"
         FROM property.cemetery_interment i
        WHERE i.plot_id=$1
        ORDER BY i.date_of_interment NULLS LAST, i.created_at`, [id]);
    const memorials = await this.tenant.query<any>(council,
      `SELECT m.id, m.interment_id AS "intermentId", m.kind, m.inscription, m.material,
              m.mason, m.applied_date AS "appliedDate", m.approved_at AS "approvedAt",
              u.display_name AS "approvedByName", m.installed_date AS "installedDate",
              m.last_inspected AS "lastInspected", m.condition, m.note
         FROM property.cemetery_memorial m
         LEFT JOIN platform.app_user u ON u.id=m.approved_by
        WHERE m.plot_id=$1
        ORDER BY m.installed_date NULLS LAST, m.created_at`, [id]);
    /* THE ROOM LEFT. The question an officer is answering on the phone, and it
       is a calculation from the capacity and what is in the ground rather than
       anything stored. */
    const remaining = Math.max(0, num(plot.capacity) - num(plot.intermentCount));
    return {
      ...plot, rights, interments, memorials, remaining,
      canInter: remaining > 0 && plot.status !== 'unavailable' && plot.status !== 'reclaimed',
    };
  }

  /* =========================================================================
   * 2. THE RIGHT OF BURIAL
   *
   * The interest in the plot. A TRANSFER IS A NEW ROW: a right that changed
   * hands in 1998 and again in 2014 is three facts rather than one current
   * value, and the council needs all three to authorise the next interment.
   * ===================================================================== */

  async listRights(council: string, q: any = {}) {
    const limit = Math.min(Number(q.limit) || 100, CAP);
    return this.tenant.query<any>(council,
      `SELECT r.id, r.reference, r.plot_id AS "plotId",
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "plotReference",
              cm.name AS "cemeteryName", r.holder_customer_id AS "holderCustomerId",
              r.holder_name AS "holderName", r.holder_contact AS "holderContact",
              r.granted_date AS "grantedDate", r.term_years AS "termYears",
              r.expires_on AS "expiresOn", r.state, r.fee_amount AS "feeAmount",
              r.ar_invoice_id AS "arInvoiceId",
              (r.expires_on IS NOT NULL AND r.state='current'
                 AND r.expires_on <= current_date + ($5::int || ' days')::interval) AS "expiringSoon",
              (r.expires_on IS NOT NULL AND r.state='current' AND r.expires_on < current_date) AS "expired"
         FROM property.cemetery_right r
         JOIN property.cemetery_plot p ON p.id=r.plot_id
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
        WHERE ($1::uuid IS NULL OR p.cemetery_id=$1::uuid)
          AND ($2::text IS NULL OR r.state=$2::text)
          AND ($3::uuid IS NULL OR r.holder_customer_id=$3::uuid)
          AND ($4::text IS NULL OR r.holder_name ILIKE '%'||$4::text||'%'
                                OR r.reference ILIKE '%'||$4::text||'%')
        ORDER BY r.granted_date DESC NULLS LAST, r.reference DESC
        LIMIT ${limit}`,
      [q.cemeteryId || null, txt(q.state), q.holderCustomerId || null, txt(q.search),
        q.noticeDays == null ? 90 : Number(q.noticeDays)]);
  }

  async rightsCount(council: string, q: any = {}) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.cemetery_right r
         JOIN property.cemetery_plot p ON p.id=r.plot_id
        WHERE ($1::uuid IS NULL OR p.cemetery_id=$1::uuid)
          AND ($2::text IS NULL OR r.state=$2::text)
          AND ($3::uuid IS NULL OR r.holder_customer_id=$3::uuid)
          AND ($4::text IS NULL OR r.holder_name ILIKE '%'||$4::text||'%'
                                OR r.reference ILIKE '%'||$4::text||'%')`,
      [q.cemeteryId || null, txt(q.state), q.holderCustomerId || null, txt(q.search)]);
    return { count: r?.n || 0 };
  }

  /** Grant a right of burial over a plot, or correct one already granted. */
  async saveRight(council: string, user: string | null, dto: any) {
    const holderName = txt(dto?.holderName);
    if (!holderName) throw new BadRequestException('A right of burial needs the holder named.');
    const termYears = dto?.termYears == null || dto.termYears === '' ? null : Number(dto.termYears);
    if (termYears != null && !(termYears > 0)) {
      throw new BadRequestException('A term is a number of years, or leave it empty for a perpetual right.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const [ex] = (await c.query<any>(
          `SELECT state, ar_invoice_id FROM property.cemetery_right WHERE id=$1`, [dto.id])).rows;
        if (!ex) throw new NotFoundException('Right of burial not found.');
        /* A transferred or surrendered right is history. Correcting the holder
           of a right that has already gone to somebody else would rewrite who
           the plot belonged to, and the next interment is authorised on that. */
        if (ex.state === 'transferred' || ex.state === 'surrendered') {
          throw new BadRequestException(
            `This right has been ${ex.state} and is part of the plot's history. Open the right that holds the plot now.`);
        }
        await c.query(
          `UPDATE property.cemetery_right
              SET holder_customer_id=$1, holder_name=$2, holder_contact=$3, holder_address=$4,
                  debtor_id=$5, granted_date=$6, term_years=$7,
                  expires_on = CASE WHEN $8::date IS NOT NULL THEN $8::date
                                    WHEN $7::int IS NOT NULL AND $6::date IS NOT NULL
                                      THEN ($6::date + ($7::int || ' years')::interval)::date
                                    ELSE NULL END,
                  fee_amount=$9, note=$10, updated_by=$11
            WHERE id=$12`,
          [dto.holderCustomerId || null, holderName, txt(dto?.holderContact), txt(dto?.holderAddress),
            dto.debtorId || null, dto.grantedDate || null, termYears, dto.expiresOn || null,
            dto?.feeAmount == null || dto.feeAmount === '' ? null : round2(dto.feeAmount),
            txt(dto?.note), user, dto.id]);
        return { id: dto.id };
      }
      if (!dto?.plotId) throw new BadRequestException('Choose the plot the right is over.');
      const [plot] = (await c.query<any>(
        `SELECT capacity, interment_count, right_count, status, is_reservable
           FROM property.cemetery_plot WHERE id=$1`, [dto.plotId])).rows;
      if (!plot) throw new NotFoundException('Plot not found.');
      if (!plot.is_reservable) {
        throw new BadRequestException(
          'This plot is marked as not reservable, so a right of burial cannot be granted over it. Change the plot first and say why it was unavailable.');
      }
      /* THE REFUSAL THAT MATTERS: a plot cannot be sold twice over. Rights
         already held plus interments already made cannot exceed the capacity,
         because every right is an authority for a future interment. */
      const committed = num(plot.right_count) + num(plot.interment_count);
      if (committed >= num(plot.capacity)) {
        throw new BadRequestException(
          `This plot takes ${plot.capacity} interment(s) and already has ${plot.right_count} right(s) and ${plot.interment_count} interment(s) against it. A plot cannot be granted twice.`);
      }
      const reference = (await c.query<any>(
        `SELECT meta.next_sequence_value('CEMETERY_RIGHT_NUMBER') AS v`)).rows[0].v;
      const [row] = (await c.query<any>(
        `INSERT INTO property.cemetery_right
           (plot_id, reference, holder_customer_id, holder_name, holder_contact, holder_address,
            debtor_id, granted_date, term_years, expires_on, fee_amount, note, state,
            created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,
                 CASE WHEN $10::date IS NOT NULL THEN $10::date
                      WHEN $9::int IS NOT NULL AND $8::date IS NOT NULL
                        THEN ($8::date + ($9::int || ' years')::interval)::date
                      ELSE NULL END,
                 $11,$12,'current',$13,$13)
         RETURNING id, reference`,
        [dto.plotId, reference, dto.holderCustomerId || null, holderName,
          txt(dto?.holderContact), txt(dto?.holderAddress), dto.debtorId || null,
          dto.grantedDate || null, termYears, dto.expiresOn || null,
          dto?.feeAmount == null || dto.feeAmount === '' ? null : round2(dto.feeAmount),
          txt(dto?.note), user])).rows;
      return { id: row.id, reference: row.reference };
    });
  }

  /* A TRANSFER IS A NEW ROW. The old right is marked transferred and names the
   * one it went to, so the chain of who held the plot is readable. */
  async transferRight(council: string, user: string | null, id: string, dto: any) {
    const holderName = txt(dto?.holderName);
    if (!holderName) throw new BadRequestException('Name the person the right is transferring to.');
    return this.tenant.withUser(council, user, async (c) => {
      const [old] = (await c.query<any>(
        `SELECT id, plot_id, reference, state, term_years, expires_on
           FROM property.cemetery_right WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!old) throw new NotFoundException('Right of burial not found.');
      if (old.state !== 'current' && old.state !== 'exercised') {
        throw new BadRequestException(
          `This right is ${old.state} and cannot be transferred. Only a right somebody holds can change hands.`);
      }
      const reference = (await c.query<any>(
        `SELECT meta.next_sequence_value('CEMETERY_RIGHT_NUMBER') AS v`)).rows[0].v;
      const [created] = (await c.query<any>(
        `INSERT INTO property.cemetery_right
           (plot_id, reference, holder_customer_id, holder_name, holder_contact, holder_address,
            debtor_id, granted_date, term_years, expires_on, fee_amount, note, state,
            created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::date, current_date),$9,$10,$11,$12,$13,$14,$14)
         RETURNING id, reference`,
        [old.plot_id, reference, dto.holderCustomerId || null, holderName,
          txt(dto?.holderContact), txt(dto?.holderAddress), dto.debtorId || null,
          dto.transferDate || null,
          /* The term and the expiry FOLLOW THE RIGHT, not the holder. A
             renewable right transferred in its tenth year has ten years left,
             not a fresh term, and resetting it would quietly extend the
             council's obligation by a whole term. */
          old.term_years, old.expires_on,
          dto?.feeAmount == null || dto.feeAmount === '' ? null : round2(dto.feeAmount),
          txt(dto?.note), old.state, user])).rows;
      await c.query(
        `UPDATE property.cemetery_right
            SET state='transferred', transferred_to_right_id=$2,
                transferred_at=now(), transfer_note=$3, updated_by=$4
          WHERE id=$1`, [id, created.id, txt(dto?.transferNote), user]);
      return {
        id: created.id, reference: created.reference, fromReference: old.reference,
        message: `${old.reference} has been transferred to ${holderName} as ${created.reference}. The term and the expiry go with the right, not the holder.`,
      };
    });
  }

  async surrenderRight(council: string, user: string | null, id: string, dto: any) {
    const note = txt(dto?.note);
    if (!note) {
      throw new BadRequestException(
        'A surrender needs a note. The council is giving up a plot somebody paid for and the record is what explains it.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [r] = (await c.query<any>(
        `SELECT state, plot_id FROM property.cemetery_right WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!r) throw new NotFoundException('Right of burial not found.');
      if (r.state !== 'current') {
        throw new BadRequestException(`This right is ${r.state} and cannot be surrendered.`);
      }
      const [used] = (await c.query<any>(
        `SELECT count(*)::int AS n FROM property.cemetery_interment
          WHERE right_id=$1 AND exhumed_at IS NULL`, [id])).rows;
      if (num(used.n) > 0) {
        throw new BadRequestException(
          'This right has been exercised: there is an interment against it. A right already used cannot be surrendered.');
      }
      await c.query(
        `UPDATE property.cemetery_right
            SET state='surrendered', surrendered_at=now(), surrender_note=$2, updated_by=$3
          WHERE id=$1`, [id, note, user]);
      return { id, message: 'The right has been surrendered and the plot is back in the available count.' };
    });
  }

  /** Raise the right of burial fee as an accounts receivable invoice. */
  async invoiceRight(council: string, user: string | null, id: string) {
    const pre = await this.tenant.withUser(council, user, async (c) => {
      const [r] = (await c.query<any>(
        `SELECT r.id, r.reference, r.state, r.fee_amount, r.debtor_id, r.ar_invoice_id,
                r.holder_name,
                concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS plot_ref
           FROM property.cemetery_right r
           JOIN property.cemetery_plot p ON p.id=r.plot_id
           JOIN property.cemetery cm ON cm.id=p.cemetery_id
           LEFT JOIN property.cemetery_section s ON s.id=p.section_id
          WHERE r.id=$1`, [id])).rows;
      if (!r) throw new NotFoundException('Right of burial not found.');
      if (r.ar_invoice_id) {
        throw new BadRequestException('The fee for this right has already been invoiced.');
      }
      if (!r.debtor_id) {
        throw new BadRequestException('Choose who the fee is invoiced to before raising it. A right can be held by one person and paid for by another.');
      }
      if (!(num(r.fee_amount) > 0)) {
        throw new BadRequestException('Enter the fee before raising the invoice.');
      }
      const s = await this.settings(c);
      if (!s.cemetery_revenue_account_id) {
        throw new BadRequestException(
          'No cemetery revenue account has been chosen in the register settings, so there is nowhere for this fee to post. An administrator sets it under Registers, Settings.');
      }
      const [acct] = (await c.query<any>(
        `SELECT code FROM property.gl_account WHERE id=$1`, [s.cemetery_revenue_account_id])).rows;
      return { ...r, accountCode: acct?.code };
    });
    const inv = await this.ar.createInvoice(council, user, {
      debtorId: pre.debtor_id,
      description: `Right of burial ${pre.reference}, ${pre.plot_ref}`.slice(0, 200),
      lines: [{
        description: `Right of burial ${pre.reference}, ${pre.plot_ref}, ${pre.holder_name}`.slice(0, 200),
        quantity: 1, unitPrice: round2(pre.fee_amount), taxable: false,
        revenueAccountCode: pre.accountCode,
      }],
    });
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.cemetery_right SET ar_invoice_id=$2, updated_by=$3 WHERE id=$1`,
        [id, inv.id, user]);
    });
    return { id, invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, total: inv.total };
  }

  /* =========================================================================
   * 3. THE INTERMENT, WHICH IS THE STATUTORY REGISTER ENTRY
   * ===================================================================== */

  /** The list. `cause_of_death` is NOT here: see the detail read. */
  async listInterments(council: string, q: any = {}) {
    const limit = Math.min(Number(q.limit) || 100, CAP);
    return this.tenant.query<any>(council,
      `SELECT i.id, i.reference, i.kind, i.plot_id AS "plotId",
              i.deceased_name AS "deceasedName", i.date_of_death AS "dateOfDeath",
              i.age_at_death AS "ageAtDeath", i.date_of_interment AS "dateOfInterment",
              i.funeral_director AS "funeralDirector", i.denomination,
              i.exhumed_at AS "exhumedAt",
              i.fee_amount AS "feeAmount", i.ar_invoice_id AS "arInvoiceId",
              cm.name AS "cemeteryName",
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "plotReference"
         FROM property.cemetery_interment i
         JOIN property.cemetery_plot p ON p.id=i.plot_id
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
        WHERE ($1::uuid IS NULL OR p.cemetery_id=$1::uuid)
          AND ($2::text IS NULL OR i.deceased_name ILIKE '%'||$2::text||'%'
                                OR i.reference ILIKE '%'||$2::text||'%')
          AND ($3::date IS NULL OR i.date_of_interment >= $3::date)
          AND ($4::date IS NULL OR i.date_of_interment <= $4::date)
          AND ($5::text IS NULL OR i.kind=$5::text)
        ORDER BY i.date_of_interment DESC NULLS LAST, i.reference DESC
        LIMIT ${limit}`,
      [q.cemeteryId || null, txt(q.search), q.from || null, q.to || null, txt(q.kind)]);
  }

  async intermentsCount(council: string, q: any = {}) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.cemetery_interment i
         JOIN property.cemetery_plot p ON p.id=i.plot_id
        WHERE ($1::uuid IS NULL OR p.cemetery_id=$1::uuid)
          AND ($2::text IS NULL OR i.deceased_name ILIKE '%'||$2::text||'%'
                                OR i.reference ILIKE '%'||$2::text||'%')
          AND ($3::date IS NULL OR i.date_of_interment >= $3::date)
          AND ($4::date IS NULL OR i.date_of_interment <= $4::date)
          AND ($5::text IS NULL OR i.kind=$5::text)`,
      [q.cemeteryId || null, txt(q.search), q.from || null, q.to || null, txt(q.kind)]);
    return { count: r?.n || 0 };
  }

  /* THE DETAIL, AND THE ONE PERMISSION THAT GATES A READ.
   *
   * `cause_of_death` is health information about a deceased person and in many
   * families is not something the council should hand to whoever opens the
   * record. It is stripped from the response unless the caller holds
   * registers.sensitive, in the same way and for the same reason the contract
   * module strips a performance comment: a field a screen declines to draw is
   * still in the response body and still in the browser's network log.
   *
   * The response SAYS a cause is recorded and why it is not shown, so a
   * withheld cause does not read as no cause. */
  async getInterment(council: string, id: string, perms: string[] = []) {
    const may = perms.includes('*') || perms.includes('registers.*')
      || perms.includes('registers.sensitive');
    const [row] = await this.tenant.query<any>(council,
      `SELECT i.id, i.reference, i.kind, i.plot_id AS "plotId", i.right_id AS "rightId",
              r.reference AS "rightReference", r.holder_name AS "rightHolderName",
              i.deceased_name AS "deceasedName",
              i.deceased_date_of_birth AS "deceasedDateOfBirth",
              i.date_of_death AS "dateOfDeath", i.age_at_death AS "ageAtDeath",
              i.cause_of_death AS "causeOfDeath", i.place_of_death AS "placeOfDeath",
              i.last_address AS "lastAddress",
              i.date_of_interment AS "dateOfInterment", i.time_of_interment AS "timeOfInterment",
              i.depth_metres AS "depthMetres", i.funeral_director AS "funeralDirector",
              i.funeral_director_contact AS "funeralDirectorContact",
              i.officiant, i.denomination,
              i.applicant_customer_id AS "applicantCustomerId",
              i.applicant_name AS "applicantName", i.applicant_contact AS "applicantContact",
              i.bdm_reference AS "bdmReference",
              i.disposal_certificate_ref AS "disposalCertificateRef",
              i.debtor_id AS "debtorId", d.name AS "debtorName",
              i.fee_amount AS "feeAmount", i.ar_invoice_id AS "arInvoiceId",
              inv.invoice_number AS "invoiceNumber",
              i.exhumed_at AS "exhumedAt", i.exhumed_to AS "exhumedTo",
              i.exhumation_authority AS "exhumationAuthority", i.note,
              cm.name AS "cemeteryName", cm.code AS "cemeteryCode",
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "plotReference",
              i.created_at AS "createdAt", i.updated_at AS "updatedAt"
         FROM property.cemetery_interment i
         JOIN property.cemetery_plot p ON p.id=i.plot_id
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
         LEFT JOIN property.cemetery_right r ON r.id=i.right_id
         LEFT JOIN property.ar_debtor d ON d.id=i.debtor_id
         LEFT JOIN property.ar_invoice inv ON inv.id=i.ar_invoice_id
        WHERE i.id=$1`, [id]);
    if (!row) throw new NotFoundException('Interment not found.');
    if (!may) {
      const had = row.causeOfDeath != null && row.causeOfDeath !== '';
      row.causeOfDeath = null;
      row.causeWithheld = had;
      row.causeWithheldReason = had
        ? 'A cause of death is recorded. It is health information about a deceased person and is shown only to a user holding the registers.sensitive permission.'
        : null;
    }
    row.sensitiveVisible = may;
    return row;
  }

  async saveInterment(council: string, user: string | null, dto: any) {
    const deceasedName = txt(dto?.deceasedName);
    if (!deceasedName) throw new BadRequestException('An interment needs the deceased named. It is the register entry.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        /* The interment is a statutory record, so it is corrected rather than
           replaced, and the audit trail carries what changed. The plot is NOT
           editable here: an interment in the wrong grave is an exhumation and a
           new interment, which is what actually happened. */
        const [ex] = (await c.query<any>(
          `SELECT plot_id FROM property.cemetery_interment WHERE id=$1`, [dto.id])).rows;
        if (!ex) throw new NotFoundException('Interment not found.');
        if (dto.plotId && dto.plotId !== ex.plot_id) {
          throw new BadRequestException(
            'An interment cannot be moved to another plot by editing it. If the body was moved, record the exhumation against this entry and enter a new interment in the plot it went to.');
        }
        await c.query(
          `UPDATE property.cemetery_interment
              SET kind=$1, deceased_name=$2, deceased_date_of_birth=$3, date_of_death=$4,
                  age_at_death=$5,
                  /* THE CAUSE OF DEATH IS NOT IN THIS UPDATE. It is set through
                     a route of its own, gated on registers.sensitive, because
                     writing a cause of death is the same authority as reading
                     one: a field an ordinary save CAN set is a field an
                     ordinary save DOES set, and the officer who entered it
                     would then not be allowed to read it back. */
                  place_of_death=$6, last_address=$7,
                  date_of_interment=$8, time_of_interment=$9, depth_metres=$10,
                  funeral_director=$11, funeral_director_contact=$12, officiant=$13,
                  denomination=$14, applicant_customer_id=$15, applicant_name=$16,
                  applicant_contact=$17, bdm_reference=$18, disposal_certificate_ref=$19,
                  debtor_id=$20, fee_amount=$21, note=$22, right_id=$23, updated_by=$24
            WHERE id=$25`,
          [txt(dto?.kind) || 'burial', deceasedName, dto.deceasedDateOfBirth || null,
            dto.dateOfDeath || null, txt(dto?.ageAtDeath),
            txt(dto?.placeOfDeath), txt(dto?.lastAddress), dto.dateOfInterment || null,
            txt(dto?.timeOfInterment), dto?.depthMetres == null || dto.depthMetres === '' ? null : Number(dto.depthMetres),
            txt(dto?.funeralDirector), txt(dto?.funeralDirectorContact), txt(dto?.officiant),
            txt(dto?.denomination), dto.applicantCustomerId || null, txt(dto?.applicantName),
            txt(dto?.applicantContact), txt(dto?.bdmReference), txt(dto?.disposalCertificateRef),
            dto.debtorId || null,
            dto?.feeAmount == null || dto.feeAmount === '' ? null : round2(dto.feeAmount),
            txt(dto?.note), dto.rightId || null, user, dto.id]);
        return { id: dto.id };
      }
      if (!dto?.plotId) throw new BadRequestException('Choose the plot.');
      const [plot] = (await c.query<any>(
        `SELECT capacity, interment_count, status, is_reservable
           FROM property.cemetery_plot WHERE id=$1 FOR UPDATE`, [dto.plotId])).rows;
      if (!plot) throw new NotFoundException('Plot not found.');
      const kind = txt(dto?.kind) || 'burial';
      /* An ashes scattering takes no space in the ground, so it does not count
         against the capacity and the trigger excludes it from the count only
         where it is an exhumation. A scattering IS recorded against the plot,
         which is what a memorial garden register is. */
      const takesSpace = kind !== 'ashes_scattering';
      if (takesSpace && num(plot.interment_count) >= num(plot.capacity)) {
        throw new BadRequestException(
          `This plot takes ${plot.capacity} interment(s) and already holds ${plot.interment_count}. Choose another plot, or raise the plot's capacity if the ground genuinely takes more.`);
      }
      if (plot.status === 'unavailable' || plot.status === 'reclaimed') {
        throw new BadRequestException(
          `This plot is marked ${plot.status} and cannot take an interment until that is changed.`);
      }
      /* THE AUTHORITY. An interment is authorised by the right of burial, and
         where one is named it has to be over this plot and has to be a right
         somebody actually holds. */
      if (dto.rightId) {
        const [right] = (await c.query<any>(
          `SELECT plot_id, state, holder_name FROM property.cemetery_right WHERE id=$1`, [dto.rightId])).rows;
        if (!right) throw new NotFoundException('Right of burial not found.');
        if (right.plot_id !== dto.plotId) {
          throw new BadRequestException('That right of burial is over a different plot.');
        }
        if (right.state === 'surrendered' || right.state === 'cancelled') {
          throw new BadRequestException(
            `That right has been ${right.state}, so it is not an authority for an interment.`);
        }
      }
      const reference = (await c.query<any>(
        `SELECT meta.next_sequence_value('INTERMENT_NUMBER') AS v`)).rows[0].v;
      const [row] = (await c.query<any>(
        /* NO cause_of_death HERE EITHER. An interment is recorded by whoever
           takes the funeral director's paperwork; the cause goes on afterwards,
           through its own route, by somebody who may hold it. */
        `INSERT INTO property.cemetery_interment
           (plot_id, right_id, reference, kind, deceased_name, deceased_date_of_birth,
            date_of_death, age_at_death, place_of_death, last_address,
            date_of_interment, time_of_interment, depth_metres, funeral_director,
            funeral_director_contact, officiant, denomination, applicant_customer_id,
            applicant_name, applicant_contact, bdm_reference, disposal_certificate_ref,
            debtor_id, fee_amount, note, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
                 $19,$20,$21,$22,$23,$24,$25,$26,$26)
         RETURNING id, reference`,
        [dto.plotId, dto.rightId || null, reference, kind, deceasedName,
          dto.deceasedDateOfBirth || null, dto.dateOfDeath || null, txt(dto?.ageAtDeath),
          txt(dto?.placeOfDeath), txt(dto?.lastAddress),
          dto.dateOfInterment || null, txt(dto?.timeOfInterment),
          dto?.depthMetres == null || dto.depthMetres === '' ? null : Number(dto.depthMetres),
          txt(dto?.funeralDirector), txt(dto?.funeralDirectorContact), txt(dto?.officiant),
          txt(dto?.denomination), dto.applicantCustomerId || null, txt(dto?.applicantName),
          txt(dto?.applicantContact), txt(dto?.bdmReference), txt(dto?.disposalCertificateRef),
          dto.debtorId || null,
          dto?.feeAmount == null || dto.feeAmount === '' ? null : round2(dto.feeAmount),
          txt(dto?.note), user])).rows;
      /* The right the interment was made under has been exercised. It stays a
         right (the holder may have more than one interment on it) and the state
         records that it has been used. */
      if (dto.rightId) {
        await c.query(
          `UPDATE property.cemetery_right SET state='exercised', updated_by=$2
            WHERE id=$1 AND state='current'`, [dto.rightId, user]);
      }
      return { id: row.id, reference: row.reference };
    });
  }

  /* AN EXHUMATION IS RECORDED, NOT A DELETION. The register has to be able to
   * say that the body was there and is not, which a deleted row cannot. */
  async recordExhumation(council: string, user: string | null, id: string, dto: any) {
    const authority = txt(dto?.exhumationAuthority);
    if (!authority) {
      throw new BadRequestException(
        'An exhumation needs the authority for it recorded. In NSW that is an approval under the Public Health Regulation, and the register is what proves the council had it.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [i] = (await c.query<any>(
        `SELECT exhumed_at, reference FROM property.cemetery_interment WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!i) throw new NotFoundException('Interment not found.');
      if (i.exhumed_at) throw new BadRequestException('This interment has already been recorded as exhumed.');
      await c.query(
        `UPDATE property.cemetery_interment
            SET exhumed_at = COALESCE($2::date, current_date), exhumed_to=$3,
                exhumation_authority=$4, updated_by=$5
          WHERE id=$1`, [id, dto.exhumedAt || null, txt(dto?.exhumedTo), authority, user]);
      return {
        id,
        message: `${i.reference} is recorded as exhumed. The entry stays in the register, because the register has to be able to say the body was here and is not.`,
      };
    });
  }

  /* THE CAUSE OF DEATH, AS AN ACT OF ITS OWN.
   *
   * It is not on the interment form and is not in the interment save, because
   * writing a cause of death is the same authority as reading one. A field an
   * ordinary save CAN set is a field an ordinary save DOES set, and the officer
   * who typed it would then not be allowed to read it back, which is a product
   * telling somebody their own entry is none of their business.
   *
   * So this is the only way in, it is gated on registers.sensitive in the
   * controller, and it is an UPDATE of one column on a record that already
   * exists. Clearing it is allowed and is the same act: a cause recorded in
   * error is a cause to take out, and an officer who may read it may correct it.
   */
  async recordCause(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const [i] = (await c.query<any>(
        `SELECT reference, cause_of_death FROM property.cemetery_interment WHERE id=$1`, [id])).rows;
      if (!i) throw new NotFoundException('Interment not found.');
      const cause = txt(dto?.causeOfDeath);
      await c.query(
        `UPDATE property.cemetery_interment SET cause_of_death=$2, updated_by=$3 WHERE id=$1`,
        [id, cause, user]);
      return {
        id, recorded: cause != null,
        message: cause == null
          ? `The cause of death recorded against ${i.reference} has been removed.`
          : `The cause of death has been recorded against ${i.reference}. It is shown only to a user holding the registers.sensitive permission, and it is in neither the register list nor the download.`,
      };
    });
  }

  async invoiceInterment(council: string, user: string | null, id: string) {
    const pre = await this.tenant.withUser(council, user, async (c) => {
      const [i] = (await c.query<any>(
        `SELECT i.id, i.reference, i.fee_amount, i.debtor_id, i.ar_invoice_id,
                i.deceased_name, i.kind,
                concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS plot_ref
           FROM property.cemetery_interment i
           JOIN property.cemetery_plot p ON p.id=i.plot_id
           JOIN property.cemetery cm ON cm.id=p.cemetery_id
           LEFT JOIN property.cemetery_section s ON s.id=p.section_id
          WHERE i.id=$1`, [id])).rows;
      if (!i) throw new NotFoundException('Interment not found.');
      if (i.ar_invoice_id) throw new BadRequestException('The fee for this interment has already been invoiced.');
      if (!i.debtor_id) {
        throw new BadRequestException('Choose who the fee is invoiced to. For an interment that is usually the funeral director rather than the family.');
      }
      if (!(num(i.fee_amount) > 0)) throw new BadRequestException('Enter the fee before raising the invoice.');
      const s = await this.settings(c);
      if (!s.cemetery_revenue_account_id) {
        throw new BadRequestException(
          'No cemetery revenue account has been chosen in the register settings, so there is nowhere for this fee to post. An administrator sets it under Registers, Settings.');
      }
      const [acct] = (await c.query<any>(
        `SELECT code FROM property.gl_account WHERE id=$1`, [s.cemetery_revenue_account_id])).rows;
      return { ...i, accountCode: acct?.code };
    });
    const inv = await this.ar.createInvoice(council, user, {
      debtorId: pre.debtor_id,
      description: `Interment ${pre.reference}, ${pre.plot_ref}`.slice(0, 200),
      lines: [{
        /* The deceased's name is on the invoice because the funeral director
           paying it needs to know which funeral it is for, and because that is
           what a council's own fee notice has said for a century. */
        description: `Interment ${pre.reference}, ${pre.deceased_name}, ${pre.plot_ref}`.slice(0, 200),
        quantity: 1, unitPrice: round2(pre.fee_amount), taxable: false,
        revenueAccountCode: pre.accountCode,
      }],
    });
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.cemetery_interment SET ar_invoice_id=$2, updated_by=$3 WHERE id=$1`,
        [id, inv.id, user]);
    });
    return { id, invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, total: inv.total };
  }

  /* =========================================================================
   * 4. MEMORIALS
   * ===================================================================== */

  async listMemorials(council: string, q: any = {}) {
    const limit = Math.min(Number(q.limit) || 100, CAP);
    return this.tenant.query<any>(council,
      `SELECT m.id, m.plot_id AS "plotId", m.interment_id AS "intermentId",
              m.kind, m.inscription, m.material, m.mason,
              m.applied_date AS "appliedDate", m.approved_at AS "approvedAt",
              m.installed_date AS "installedDate", m.last_inspected AS "lastInspected",
              m.condition, m.note,
              cm.name AS "cemeteryName",
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "plotReference",
              i.deceased_name AS "deceasedName",
              (m.last_inspected IS NULL OR m.last_inspected < current_date - interval '3 years') AS "inspectionDue"
         FROM property.cemetery_memorial m
         JOIN property.cemetery_plot p ON p.id=m.plot_id
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
         LEFT JOIN property.cemetery_interment i ON i.id=m.interment_id
        WHERE ($1::uuid IS NULL OR p.cemetery_id=$1::uuid)
          AND ($2::uuid IS NULL OR m.plot_id=$2::uuid)
          AND ($3::boolean IS NOT TRUE
               OR m.last_inspected IS NULL
               OR m.last_inspected < current_date - interval '3 years')
        ORDER BY m.installed_date DESC NULLS LAST, m.created_at DESC
        LIMIT ${limit}`,
      [q.cemeteryId || null, q.plotId || null, q.inspectionDue === true || q.inspectionDue === 'true']);
  }

  async saveMemorial(council: string, user: string | null, dto: any) {
    if (!dto?.id && !dto?.plotId) throw new BadRequestException('Choose the plot the memorial is on.');
    return this.tenant.withUser(council, user, async (c) => {
      const params = [dto.intermentId || null, txt(dto?.kind) || 'headstone',
        txt(dto?.inscription), txt(dto?.material), txt(dto?.mason),
        dto.appliedDate || null, dto.installedDate || null, dto.lastInspected || null,
        txt(dto?.condition), txt(dto?.note), user];
      if (dto?.id) {
        await c.query(
          `UPDATE property.cemetery_memorial
              SET interment_id=$1, kind=$2, inscription=$3, material=$4, mason=$5,
                  applied_date=$6, installed_date=$7, last_inspected=$8,
                  condition=$9, note=$10, updated_by=$11
            WHERE id=$12`, [...params, dto.id]);
        return { id: dto.id };
      }
      const [row] = (await c.query<any>(
        `INSERT INTO property.cemetery_memorial
           (plot_id, interment_id, kind, inscription, material, mason, applied_date,
            installed_date, last_inspected, condition, note, created_by, updated_by)
         VALUES ($12,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
        [...params, dto.plotId])).rows;
      return { id: row.id };
    });
  }

  /** A memorial is approved before it is installed, and who approved it matters. */
  async approveMemorial(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const [m] = (await c.query<any>(
        `SELECT approved_at FROM property.cemetery_memorial WHERE id=$1`, [id])).rows;
      if (!m) throw new NotFoundException('Memorial not found.');
      if (m.approved_at) throw new BadRequestException('This memorial has already been approved.');
      await c.query(
        `UPDATE property.cemetery_memorial
            SET approved_at=now(), approved_by=$2::uuid, updated_by=$2::uuid WHERE id=$1`,
        [id, user]);
      return { id, approved: true };
    });
  }

  /* =========================================================================
   * 5. LEASES AND LICENCES
   * ===================================================================== */

  /* =============================================================================
   * THE NAMED VIEWS A DASHBOARD TILE OPENS.
   *
   * Every figure on the leases dashboard used to be a number an officer had to
   * go and find by hand: "6 ending soon" with no way to see WHICH six. The tile
   * is now a link, and the only way a link like that can be trusted is if the
   * list it opens is defined by the SAME predicate that produced the count.
   *
   * So the predicate lives here, once, named, and both `listLeases` and
   * `leasesCount` use it. A second copy written next to the grid would drift the
   * first time somebody changed the notice period, and a tile that says six and
   * opens five is worse than a tile that says six and opens nothing: it reads as
   * the register having lost a lease.
   *
   * The notice periods are read from the council's own settings for the same
   * reason, rather than taken from the caller: the dashboard reads them from
   * settings, so a list that honoured a number in the URL could be asked for a
   * window the tile never used.
   * ===========================================================================*/
  private async leaseViewSql(council: string, view: string | null): Promise<string> {
    if (!view) return '';
    const s = await this.settingsFor(council);
    const endNotice = num(s.leaseEndNoticeDays) || 180;
    const oblNotice = num(s.leaseObligationNoticeDays) || 30;
    switch (view) {
      case 'ending':
        return ` AND l.state IN ('current','holdover') AND l.end_date IS NOT NULL
                 AND l.end_date <= current_date + (${endNotice} || ' days')::interval`;
      case 'optionsDue':
        return ` AND EXISTS (SELECT 1 FROM property.lease_option o
                              WHERE o.lease_id=l.id AND o.state='available'
                                AND o.exercise_by IS NOT NULL
                                AND o.exercise_by <= current_date + (${endNotice} || ' days')::interval)`;
      case 'obligations':
        return ` AND l.state IN ('current','holdover') AND EXISTS (
                   SELECT 1 FROM property.lease_obligation o
                    WHERE o.lease_id=l.id AND o.satisfied_at IS NULL
                      AND (o.due_date IS NOT NULL
                           AND o.due_date <= current_date + (${oblNotice} || ' days')::interval
                        OR o.evidence_expiry IS NOT NULL
                           AND o.evidence_expiry <= current_date + (${oblNotice} || ' days')::interval))`;
      case 'arrears':
        return ` AND EXISTS (SELECT 1 FROM property.lease_invoice li
                              JOIN property.ar_invoice inv ON inv.id=li.ar_invoice_id
                             WHERE li.lease_id=l.id AND inv.balance > 0
                               AND inv.due_date < current_date)`;
      case 'reviewsDue':
        return ` AND l.state IN ('current','holdover') AND l.review_kind <> 'none'
                 AND l.next_review_date IS NOT NULL
                 AND l.next_review_date <= current_date + interval '60 days'`;
      default:
        /* An unknown view narrows to NOTHING rather than being ignored. A typo
           in a link that quietly returned the whole register would read as the
           filter having been applied and found everything. */
        throw new BadRequestException(
          `"${view}" is not one of the lease views. They are: ending, optionsDue, obligations, arrears, reviewsDue.`);
    }
  }

  async listLeases(council: string, q: any = {}) {
    const limit = Math.min(Number(q.limit) || 100, CAP);
    const notice = q.noticeDays == null ? 180 : Number(q.noticeDays);
    const view = await this.leaseViewSql(council, txt(q.view) || null);
    return this.tenant.query<any>(council,
      `SELECT l.id, l.reference, l.kind, l.title,
              l.lessee_customer_id AS "lesseeCustomerId", l.lessee_name AS "lesseeName",
              l.debtor_id AS "debtorId", l.property_id AS "propertyId", l.premises,
              l.permitted_use AS "permittedUse",
              l.is_community_land AS "isCommunityLand",
              l.start_date AS "startDate", l.end_date AS "endDate", l.state,
              l.notice_due_date AS "noticeDueDate",
              l.review_kind AS "reviewKind", l.next_review_date AS "nextReviewDate",
              l.bond_amount AS "bondAmount", l.bond_held AS "bondHeld",
              l.contract_id AS "contractId",
              /* THE ANNUAL RENT, computed from the charge schedule rather than
                 stored, so it cannot disagree with what is being invoiced. */
              COALESCE((SELECT sum(ch.amount * CASE ch.frequency
                          WHEN 'weekly' THEN 52 WHEN 'fortnightly' THEN 26
                          WHEN 'monthly' THEN 12 WHEN 'quarterly' THEN 4
                          WHEN 'half_yearly' THEN 2 WHEN 'annual' THEN 1 ELSE 0 END)
                         FROM property.lease_charge ch
                        WHERE ch.lease_id=l.id AND ch.is_active
                          AND ch.superseded_by IS NULL AND ch.charge_kind='rent'), 0) AS "annualRent",
              (l.end_date IS NOT NULL AND l.state IN ('current','holdover')
                 AND l.end_date <= current_date + ($5::int || ' days')::interval) AS "endingSoon",
              (SELECT count(*) FROM property.lease_obligation o
                WHERE o.lease_id=l.id AND o.satisfied_at IS NULL
                  AND o.due_date IS NOT NULL AND o.due_date < current_date) AS "overdueObligations"
         FROM property.lease_agreement l
        WHERE ($1::text IS NULL OR l.state=$1::text)
          AND ($2::text IS NULL OR l.kind=$2::text)
          AND ($3::uuid IS NULL OR l.lessee_customer_id=$3::uuid)
          AND ($4::text IS NULL OR l.reference ILIKE '%'||$4::text||'%'
                                OR l.title ILIKE '%'||$4::text||'%'
                                OR l.lessee_name ILIKE '%'||$4::text||'%'
                                OR l.premises ILIKE '%'||$4::text||'%')
          ${view}
        ORDER BY l.end_date NULLS LAST, l.reference
        LIMIT ${limit}`,
      [txt(q.state), txt(q.kind), q.lesseeCustomerId || null, txt(q.search), notice]);
  }

  async leasesCount(council: string, q: any = {}) {
    const view = await this.leaseViewSql(council, txt(q.view) || null);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.lease_agreement l
        WHERE ($1::text IS NULL OR l.state=$1::text)
          AND ($2::text IS NULL OR l.kind=$2::text)
          AND ($3::uuid IS NULL OR l.lessee_customer_id=$3::uuid)
          AND ($4::text IS NULL OR l.reference ILIKE '%'||$4::text||'%'
                                OR l.title ILIKE '%'||$4::text||'%'
                                OR l.lessee_name ILIKE '%'||$4::text||'%'
                                OR l.premises ILIKE '%'||$4::text||'%')
          ${view}`,
      [txt(q.state), txt(q.kind), q.lesseeCustomerId || null, txt(q.search)]);
    return { count: r?.n || 0 };
  }

  async getLease(council: string, id: string) {
    const [lease] = await this.tenant.query<any>(council,
      `SELECT l.id, l.reference, l.kind, l.title,
              l.lessee_customer_id AS "lesseeCustomerId", l.lessee_name AS "lesseeName",
              l.lessee_contact AS "lesseeContact", l.debtor_id AS "debtorId",
              d.name AS "debtorName", l.property_id AS "propertyId",
              pr.formatted_address AS "propertyAddress", l.premises,
              l.permitted_use AS "permittedUse", l.is_community_land AS "isCommunityLand",
              l.public_notice_date AS "publicNoticeDate",
              l.ministerial_consent_date AS "ministerialConsentDate",
              l.start_date AS "startDate", l.end_date AS "endDate", l.state,
              l.notice_days AS "noticeDays", l.notice_due_date AS "noticeDueDate",
              l.contract_id AS "contractId", ct.contract_number AS "contractNumber",
              l.review_kind AS "reviewKind", l.review_percent AS "reviewPercent",
              l.review_month AS "reviewMonth", l.next_review_date AS "nextReviewDate",
              l.bond_amount AS "bondAmount", l.bond_held AS "bondHeld",
              l.terminated_at AS "terminatedAt", l.termination_note AS "terminationNote",
              l.notes, l.created_at AS "createdAt", l.updated_at AS "updatedAt"
         FROM property.lease_agreement l
         LEFT JOIN property.ar_debtor d ON d.id=l.debtor_id
         LEFT JOIN property.property pr ON pr.id=l.property_id
         LEFT JOIN property.procurement_contract ct ON ct.id=l.contract_id
        WHERE l.id=$1`, [id]);
    if (!lease) throw new NotFoundException('Lease not found.');
    const options = await this.tenant.query<any>(council,
      `SELECT id, option_no AS "optionNo", years, exercise_by AS "exerciseBy",
              new_end_date AS "newEndDate", state, exercised_at AS "exercisedAt", note,
              (state='available' AND exercise_by IS NOT NULL AND exercise_by < current_date) AS "lapsedByDate"
         FROM property.lease_option WHERE lease_id=$1 ORDER BY option_no`, [id]);
    const charges = await this.tenant.query<any>(council,
      `SELECT ch.id, ch.charge_kind AS "chargeKind", ch.description, ch.amount,
              ch.frequency, ch.is_taxable AS "isTaxable",
              ch.revenue_account_id AS "revenueAccountId", a.code AS "revenueAccountCode",
              ch.effective_from AS "effectiveFrom", ch.effective_to AS "effectiveTo",
              ch.invoiced_to AS "invoicedTo", ch.is_active AS "isActive",
              ch.superseded_by AS "supersededBy", ch.note,
              (ch.amount * CASE ch.frequency
                 WHEN 'weekly' THEN 52 WHEN 'fortnightly' THEN 26 WHEN 'monthly' THEN 12
                 WHEN 'quarterly' THEN 4 WHEN 'half_yearly' THEN 2 WHEN 'annual' THEN 1
                 ELSE 0 END) AS "annualised"
         FROM property.lease_charge ch
         LEFT JOIN property.gl_account a ON a.id=ch.revenue_account_id
        WHERE ch.lease_id=$1
        ORDER BY ch.superseded_by NULLS FIRST, ch.effective_from DESC`, [id]);
    const obligations = await this.tenant.query<any>(council,
      `SELECT id, kind, name, detail, responsible, due_date AS "dueDate",
              recurs_months AS "recursMonths", notice_days AS "noticeDays",
              evidence_reference AS "evidenceReference", evidence_expiry AS "evidenceExpiry",
              satisfied_at AS "satisfiedAt", satisfied_note AS "satisfiedNote", note,
              (satisfied_at IS NULL AND due_date IS NOT NULL AND due_date < current_date) AS "overdue",
              (evidence_expiry IS NOT NULL AND evidence_expiry < current_date) AS "evidenceExpired"
         FROM property.lease_obligation WHERE lease_id=$1
        ORDER BY satisfied_at NULLS FIRST, due_date NULLS LAST`, [id]);
    const reviews = await this.tenant.query<any>(council,
      `SELECT r.id, r.review_date AS "reviewDate", r.kind, r.index_from AS "indexFrom",
              r.index_to AS "indexTo", r.index_series AS "indexSeries",
              r.percent_applied AS "percentApplied", r.old_amount AS "oldAmount",
              r.new_amount AS "newAmount", r.effective_from AS "effectiveFrom",
              r.applied_at AS "appliedAt", u.display_name AS "appliedByName", r.note
         FROM property.lease_review r
         LEFT JOIN platform.app_user u ON u.id=r.applied_by
        WHERE r.lease_id=$1 ORDER BY r.review_date DESC`, [id]);
    const invoices = await this.tenant.query<any>(council,
      `SELECT li.id, li.charge_id AS "chargeId", li.period_from AS "periodFrom",
              li.period_to AS "periodTo", li.amount, li.raised_at AS "raisedAt",
              li.ar_invoice_id AS "arInvoiceId", inv.invoice_number AS "invoiceNumber",
              inv.status AS "invoiceStatus", inv.balance,
              u.display_name AS "raisedByName"
         FROM property.lease_invoice li
         LEFT JOIN property.ar_invoice inv ON inv.id=li.ar_invoice_id
         LEFT JOIN platform.app_user u ON u.id=li.raised_by
        WHERE li.lease_id=$1 ORDER BY li.period_from DESC LIMIT 50`, [id]);
    const annualRent = charges
      .filter((ch: any) => ch.isActive && !ch.supersededBy && ch.chargeKind === 'rent')
      .reduce((t: number, ch: any) => round2(t + num(ch.annualised)), 0);
    return { ...lease, options, charges, obligations, reviews, invoices, annualRent };
  }

  async saveLease(council: string, user: string | null, dto: any) {
    const title = txt(dto?.title);
    const lesseeName = txt(dto?.lesseeName);
    const premises = txt(dto?.premises);
    if (!title) throw new BadRequestException('A lease needs a title.');
    if (!lesseeName) throw new BadRequestException('A lease needs the lessee named.');
    if (!premises) throw new BadRequestException('A lease needs the premises described.');
    if (dto?.startDate && dto?.endDate && String(dto.endDate) < String(dto.startDate)) {
      throw new BadRequestException('The lease ends before it starts.');
    }
    const noticeDays = dto?.noticeDays == null || dto.noticeDays === '' ? null : Math.max(0, Number(dto.noticeDays));
    return this.tenant.withUser(council, user, async (c) => {
      const params = [txt(dto?.kind) || 'lease', title, dto.lesseeCustomerId || null, lesseeName,
        txt(dto?.lesseeContact), dto.debtorId || null, dto.propertyId || null, premises,
        txt(dto?.permittedUse), dto?.isCommunityLand === true,
        dto.publicNoticeDate || null, dto.ministerialConsentDate || null,
        dto.startDate || null, dto.endDate || null, txt(dto?.state) || 'draft',
        noticeDays, dto.contractId || null, txt(dto?.reviewKind) || 'none',
        dto?.reviewPercent == null || dto.reviewPercent === '' ? null : Number(dto.reviewPercent),
        dto?.reviewMonth == null || dto.reviewMonth === '' ? null : Number(dto.reviewMonth),
        dto.nextReviewDate || null,
        dto?.bondAmount == null || dto.bondAmount === '' ? null : round2(dto.bondAmount),
        dto?.bondHeld === true, txt(dto?.notes), user];
      /* The notice due date is DERIVED from the end date and the notice period,
         because that is the date the council is actually held to and a date
         somebody types is a date somebody mistypes. A services lease requiring
         sixty days written notice either way extends itself by another term
         when nobody writes, and the council then cannot go to market. */
      const noticeSql = `CASE WHEN $14::date IS NOT NULL AND $16::int IS NOT NULL
                              THEN ($14::date - ($16::int || ' days')::interval)::date
                              ELSE NULL END`;
      if (dto?.id) {
        await c.query(
          `UPDATE property.lease_agreement
              SET kind=$1, title=$2, lessee_customer_id=$3, lessee_name=$4, lessee_contact=$5,
                  debtor_id=$6, property_id=$7, premises=$8, permitted_use=$9,
                  is_community_land=$10, public_notice_date=$11, ministerial_consent_date=$12,
                  start_date=$13, end_date=$14, state=$15, notice_days=$16,
                  notice_due_date=${noticeSql},
                  contract_id=$17, review_kind=$18, review_percent=$19, review_month=$20,
                  next_review_date=$21, bond_amount=$22, bond_held=$23, notes=$24, updated_by=$25
            WHERE id=$26`, [...params, dto.id]);
        return { id: dto.id };
      }
      const reference = txt(dto?.reference)
        || (await c.query<any>(`SELECT meta.next_sequence_value('LEASE_NUMBER') AS v`)).rows[0].v;
      const [row] = (await c.query<any>(
        `INSERT INTO property.lease_agreement
           (reference, kind, title, lessee_customer_id, lessee_name, lessee_contact,
            debtor_id, property_id, premises, permitted_use, is_community_land,
            public_notice_date, ministerial_consent_date, start_date, end_date, state,
            notice_days, notice_due_date, contract_id, review_kind, review_percent,
            review_month, next_review_date, bond_amount, bond_held, notes,
            created_by, updated_by)
         VALUES ($26,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
                 ${noticeSql},$17,$18,$19,$20,$21,$22,$23,$24,$25,$25)
         RETURNING id, reference`, [...params, reference])).rows;
      return { id: row.id, reference: row.reference };
    });
  }

  /* THE COMMUNITY LAND CHECK. Leasing or licensing community land under the
   * Local Government Act requires public notice, and a term over five years can
   * require the Minister's consent. The product cannot give the consent, so what
   * it does is refuse to let the lease be made current with the steps missing,
   * and name every one of them at once. */
  async communityLandCheck(council: string, id: string) {
    const [l] = await this.tenant.query<any>(council,
      `SELECT reference, is_community_land AS "isCommunityLand", state,
              public_notice_date AS "publicNoticeDate",
              ministerial_consent_date AS "ministerialConsentDate",
              start_date AS "startDate", end_date AS "endDate",
              CASE WHEN start_date IS NOT NULL AND end_date IS NOT NULL
                   THEN round((end_date - start_date) / 365.25, 2) ELSE NULL END AS "termYears"
         FROM property.lease_agreement WHERE id=$1`, [id]);
    if (!l) throw new NotFoundException('Lease not found.');
    const reasons: string[] = [];
    if (l.isCommunityLand) {
      if (!l.publicNoticeDate) {
        reasons.push('No public notice date is recorded. Leasing or licensing community land requires public notice under section 47 or 47A of the Local Government Act.');
      }
      if (num(l.termYears) > 5 && !l.ministerialConsentDate) {
        reasons.push(`The term is ${l.termYears} years, which is over five, and no date of the Minister's consent is recorded. Section 47(5) requires it.`);
      }
    }
    return {
      isCommunityLand: l.isCommunityLand === true, termYears: l.termYears,
      ok: reasons.length === 0, reasons,
      message: reasons.length === 0
        ? (l.isCommunityLand ? 'The community land steps are recorded.' : 'This is not community land, so the community land steps do not apply.')
        : reasons.join(' '),
    };
  }

  /** Make a lease current, which is the point the community land check bites. */
  async activateLease(council: string, user: string | null, id: string, dto: any = {}) {
    const check = await this.communityLandCheck(council, id);
    if (!check.ok && dto?.force !== true) {
      throw new BadRequestException(check.reasons.join(' '));
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [l] = (await c.query<any>(
        `SELECT state, reference FROM property.lease_agreement WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!l) throw new NotFoundException('Lease not found.');
      if (l.state !== 'draft') throw new BadRequestException(`This lease is already ${l.state}.`);
      await c.query(
        `UPDATE property.lease_agreement
            SET state='current',
                notes = CASE WHEN $2::text IS NULL THEN notes
                             ELSE concat_ws(E'\\n', notes, $2::text) END,
                updated_by=$3
          WHERE id=$1`,
        [id, check.ok ? null
          : `Made current on ${new Date().toISOString().slice(0, 10)} with the community land steps outstanding. Reason given: ${txt(dto?.reason) || 'none'}`,
          user]);
      return {
        id, state: 'current', forced: !check.ok,
        message: check.ok ? `${l.reference} is current.`
          : `${l.reference} is current, and the community land steps that were outstanding are recorded against it.`,
      };
    });
  }

  async terminateLease(council: string, user: string | null, id: string, dto: any) {
    const note = txt(dto?.note);
    if (!note) throw new BadRequestException('A termination needs a note saying what happened.');
    return this.tenant.withUser(council, user, async (c) => {
      const [l] = (await c.query<any>(
        `SELECT state, reference FROM property.lease_agreement WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!l) throw new NotFoundException('Lease not found.');
      if (l.state === 'terminated' || l.state === 'surrendered') {
        throw new BadRequestException(`This lease is already ${l.state}.`);
      }
      const [unpaid] = (await c.query<any>(
        `SELECT count(*)::int AS n, COALESCE(sum(inv.balance),0) AS bal
           FROM property.lease_invoice li
           JOIN property.ar_invoice inv ON inv.id=li.ar_invoice_id
          WHERE li.lease_id=$1 AND inv.balance > 0`, [id])).rows;
      await c.query(
        `UPDATE property.lease_agreement
            SET state=$2, terminated_at=COALESCE($3::date, current_date),
                termination_note=$4, updated_by=$5
          WHERE id=$1`,
        [id, txt(dto?.state) === 'surrendered' ? 'surrendered' : 'terminated',
          dto.terminatedAt || null, note, user]);
      /* The charges stop, because an active charge on a terminated lease is how
         a council invoices a tenant who left. */
      await c.query(
        `UPDATE property.lease_charge
            SET is_active=false, effective_to=COALESCE(effective_to, COALESCE($2::date, current_date)),
                updated_by=$3
          WHERE lease_id=$1 AND is_active`, [id, dto.terminatedAt || null, user]);
      return {
        id, chargesStopped: true,
        outstandingInvoices: num(unpaid.n), outstandingBalance: round2(unpaid.bal),
        message: num(unpaid.n) > 0
          ? `The lease is closed and its charges have stopped. ${unpaid.n} invoice(s) totalling ${round2(unpaid.bal)} are still unpaid and stay in accounts receivable, where they are collected.`
          : 'The lease is closed and its charges have stopped.',
      };
    });
  }

  // ---- Options --------------------------------------------------------------

  async saveOption(council: string, user: string | null, dto: any) {
    if (!dto?.id && !dto?.leaseId) throw new BadRequestException('Choose the lease.');
    return this.tenant.withUser(council, user, async (c) => {
      const params = [dto?.optionNo == null ? 1 : Number(dto.optionNo),
        dto?.years == null || dto.years === '' ? null : Number(dto.years),
        dto.exerciseBy || null, dto.newEndDate || null, txt(dto?.note), user];
      if (dto?.id) {
        await c.query(
          `UPDATE property.lease_option
              SET option_no=$1, years=$2, exercise_by=$3, new_end_date=$4, note=$5, updated_by=$6
            WHERE id=$7`, [...params, dto.id]);
        return { id: dto.id };
      }
      const [row] = (await c.query<any>(
        `INSERT INTO property.lease_option
           (lease_id, option_no, years, exercise_by, new_end_date, note, created_by, updated_by)
         VALUES ($7,$1,$2,$3,$4,$5,$6,$6) RETURNING id`, [...params, dto.leaseId])).rows;
      return { id: row.id };
    });
  }

  /* AN OPTION IS EXERCISED OR IT LAPSES, and both are facts with dates. Taking
   * one moves the lease's end date, which is the whole point of recording it. */
  async decideOption(council: string, user: string | null, id: string, dto: any) {
    const decision = txt(dto?.decision);
    if (!['exercised', 'lapsed', 'declined'].includes(String(decision))) {
      throw new BadRequestException('An option is exercised, lapsed or declined.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [o] = (await c.query<any>(
        `SELECT o.id, o.lease_id, o.state, o.option_no, o.years, o.new_end_date,
                l.end_date, l.notice_days, l.reference
           FROM property.lease_option o JOIN property.lease_agreement l ON l.id=o.lease_id
          WHERE o.id=$1 FOR UPDATE OF o`, [id])).rows;
      if (!o) throw new NotFoundException('Option not found.');
      if (o.state !== 'available') {
        throw new BadRequestException(`Option ${o.option_no} has already been ${o.state}.`);
      }
      await c.query(
        `UPDATE property.lease_option
            SET state=$2, exercised_at = CASE WHEN $2='exercised'
                  THEN COALESCE($3::date, current_date) ELSE NULL END,
                note = COALESCE($4, note), updated_by=$5
          WHERE id=$1`, [id, decision, dto.exercisedAt || null, txt(dto?.note), user]);
      let newEnd: string | null = null;
      if (decision === 'exercised') {
        /* The new end date is the one recorded on the option where there is
           one, and otherwise the old end plus the option's years, computed in
           the database so a leap year is not this file's problem. */
        const [r] = (await c.query<any>(
          `UPDATE property.lease_agreement
              SET end_date = COALESCE($2::date,
                    CASE WHEN end_date IS NOT NULL AND $3::numeric IS NOT NULL
                         THEN (end_date + ($3::numeric * 12 || ' months')::interval)::date
                         ELSE end_date END),
                  notice_due_date = CASE
                    WHEN notice_days IS NULL THEN notice_due_date
                    ELSE (COALESCE($2::date,
                           CASE WHEN end_date IS NOT NULL AND $3::numeric IS NOT NULL
                                THEN (end_date + ($3::numeric * 12 || ' months')::interval)::date
                                ELSE end_date END) - (notice_days || ' days')::interval)::date END,
                  state = CASE WHEN state='expired' THEN 'current' ELSE state END,
                  updated_by=$4
            WHERE id=$1 RETURNING end_date`,
          [o.lease_id, o.new_end_date || null, o.years, user])).rows;
        newEnd = r?.end_date || null;
      }
      return {
        id, decision, leaseId: o.lease_id, newEndDate: newEnd,
        message: decision === 'exercised'
          ? `Option ${o.option_no} on ${o.reference} has been exercised and the lease now ends ${newEnd || 'on the date recorded'}.`
          : `Option ${o.option_no} on ${o.reference} is recorded as ${decision}.`,
      };
    });
  }

  // ---- The rent schedule ----------------------------------------------------

  async saveCharge(council: string, user: string | null, dto: any) {
    if (!dto?.id && !dto?.leaseId) throw new BadRequestException('Choose the lease.');
    const amount = round2(dto?.amount);
    if (!(amount >= 0)) throw new BadRequestException('An amount cannot be negative.');
    const frequency = txt(dto?.frequency) || 'monthly';
    if (!FREQ_PER_YEAR.hasOwnProperty(frequency)) {
      throw new BadRequestException('Choose how often the charge falls due.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const [ex] = (await c.query<any>(
          `SELECT invoiced_to, superseded_by, amount FROM property.lease_charge WHERE id=$1`, [dto.id])).rows;
        if (!ex) throw new NotFoundException('Charge not found.');
        if (ex.superseded_by) {
          throw new BadRequestException(
            'This charge has been superseded by a rent review and is part of the history. Edit the charge that is in force.');
        }
        /* THE REFUSAL THAT PROTECTS THE TENANT. Changing the amount of a charge
           that has already been invoiced would silently restate what the tenant
           was billed. A new amount from a date is a rent review, and the review
           produces a new row. */
        if (ex.invoiced_to && round2(ex.amount) !== amount) {
          throw new BadRequestException(
            `This charge has been invoiced to ${ex.invoiced_to}, so its amount cannot be changed: that would restate what the tenant has already been billed. Record a rent review instead, which creates the new amount from a date and leaves the old one readable.`);
        }
        await c.query(
          `UPDATE property.lease_charge
              SET charge_kind=$1, description=$2, amount=$3, frequency=$4, is_taxable=$5,
                  revenue_account_id=$6, effective_from=$7, effective_to=$8,
                  is_active=$9, note=$10, updated_by=$11
            WHERE id=$12`,
          [txt(dto?.chargeKind) || 'rent', txt(dto?.description), amount, frequency,
            dto?.isTaxable !== false, dto.revenueAccountId || null,
            dto.effectiveFrom || new Date().toISOString().slice(0, 10),
            dto.effectiveTo || null, dto?.isActive !== false, txt(dto?.note), user, dto.id]);
        return { id: dto.id };
      }
      const [row] = (await c.query<any>(
        `INSERT INTO property.lease_charge
           (lease_id, charge_kind, description, amount, frequency, is_taxable,
            revenue_account_id, effective_from, effective_to, is_active, note,
            created_by, updated_by)
         VALUES ($12,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
        [txt(dto?.chargeKind) || 'rent', txt(dto?.description), amount, frequency,
          dto?.isTaxable !== false, dto.revenueAccountId || null,
          dto.effectiveFrom || new Date().toISOString().slice(0, 10),
          dto.effectiveTo || null, dto?.isActive !== false, txt(dto?.note), user,
          dto.leaseId])).rows;
      return { id: row.id };
    });
  }

  /* WHAT IS DUE TO BE INVOICED, as a question with one answer.
   *
   * `invoiced_to` is the last day already billed, so the next period starts the
   * day after. A charge with nothing invoiced starts at `effective_from`. The
   * period is trimmed to the charge's own end and to the lease's end, so a lease
   * that finished mid-quarter is not billed for the quarter.
   *
   * The NOT EXISTS is belt and braces beside the unique index in migration
   * 0305: the index is what makes a double run a database refusal, and this is
   * what stops the screen offering a period that would be refused. */
  async dueCharges(council: string, asAt?: string) {
    const date = asAt || new Date().toISOString().slice(0, 10);
    return this.tenant.query<any>(council,
      `WITH base AS (
         SELECT ch.id AS charge_id, ch.lease_id, ch.charge_kind, ch.description,
                ch.amount, ch.frequency, ch.is_taxable, ch.revenue_account_id,
                ch.effective_to, ch.invoiced_to,
                l.reference, l.title, l.lessee_name, l.debtor_id, l.end_date, l.state,
                GREATEST(COALESCE(ch.invoiced_to + 1, ch.effective_from), ch.effective_from) AS period_from
           FROM property.lease_charge ch
           JOIN property.lease_agreement l ON l.id = ch.lease_id
          WHERE ch.is_active AND ch.superseded_by IS NULL
            AND l.state IN ('current','holdover')
       ), sized AS (
         SELECT b.*, (b.period_from + CASE b.frequency
                   WHEN 'weekly' THEN interval '7 days'
                   WHEN 'fortnightly' THEN interval '14 days'
                   WHEN 'monthly' THEN interval '1 month'
                   WHEN 'quarterly' THEN interval '3 months'
                   WHEN 'half_yearly' THEN interval '6 months'
                   WHEN 'annual' THEN interval '1 year'
                   ELSE interval '1 day' END - interval '1 day')::date AS period_to_raw
           FROM base b
       )
       SELECT s.charge_id AS "chargeId", s.lease_id AS "leaseId", s.reference, s.title,
              s.lessee_name AS "lesseeName", s.debtor_id AS "debtorId",
              s.charge_kind AS "chargeKind", s.description, s.amount, s.frequency,
              s.is_taxable AS "isTaxable", s.revenue_account_id AS "revenueAccountId",
              a.code AS "revenueAccountCode",
              s.invoiced_to AS "invoicedTo", s.period_from AS "periodFrom",
              s.effective_to AS "effectiveTo", s.end_date AS "endDate",
              CASE WHEN s.frequency = 'one_off'
                   THEN COALESCE(s.effective_to, s.end_date, s.period_from)
                   ELSE LEAST(COALESCE(s.effective_to, 'infinity'::date),
                              COALESCE(s.end_date, 'infinity'::date), s.period_to_raw)
              END AS "periodTo",
              (s.debtor_id IS NULL) AS "noDebtor"
         FROM sized s
         LEFT JOIN property.gl_account a ON a.id = s.revenue_account_id
        WHERE s.period_from <= $1::date
          AND (s.effective_to IS NULL OR s.period_from <= s.effective_to)
          AND (s.end_date IS NULL OR s.period_from <= s.end_date)
          AND NOT EXISTS (SELECT 1 FROM property.lease_invoice li
                           WHERE li.charge_id = s.charge_id AND li.period_from = s.period_from)
        ORDER BY s.reference, s.charge_kind`, [date]);
  }

  /* RAISING THE INVOICES.
   *
   * The order here is the part worth reading. The periods are CLAIMED first, in
   * their own transaction, which is what makes the unique index do its job: a
   * second run racing the first is refused by the database before any invoice
   * exists. Then the accounts receivable invoice is raised, which is its own
   * transaction in the finance module and not this one's to nest inside. Then
   * the claim is linked to the invoice.
   *
   * If raising the invoice fails, the claim is RELEASED: the rows are deleted
   * and `invoiced_to` is put back where it was. The alternative order (invoice
   * first, claim after) leaves an invoice a tenant can see and the register
   * cannot explain, which is worse than nothing happening.
   */
  async generateInvoices(council: string, user: string | null, dto: any = {}) {
    const asAt = dto?.asAt || new Date().toISOString().slice(0, 10);
    const all = await this.dueCharges(council, asAt);
    const wanted: any[] = Array.isArray(dto?.chargeIds) && dto.chargeIds.length
      ? all.filter((d: any) => dto.chargeIds.includes(d.chargeId))
      : all;
    if (!wanted.length) {
      return { raised: 0, skipped: 0, invoices: [], problems: [], message: 'Nothing is due to be invoiced.' };
    }
    const problems: string[] = [];
    /* EVERY PERIOD DUE, NOT ONLY THE NEXT ONE. A charge billed to the end of
       September and run on 1 November owes October and November, both started
       by today. Taking only the next period meant a second run the same day
       billed again, and how much a first run billed depended on the date it
       was run. Each charge's later periods are added here, up to the run date,
       and they go on the same invoice as its first. */
    const ymd = (d: any) => new Date(d).toISOString().slice(0, 10);
    const step = (from: string, freq: string) => {
      const d = new Date(from + 'T00:00:00Z');
      const n = new Date(d);
      if (freq === 'weekly') n.setUTCDate(n.getUTCDate() + 7);
      else if (freq === 'fortnightly') n.setUTCDate(n.getUTCDate() + 14);
      else if (freq === 'monthly') n.setUTCMonth(n.getUTCMonth() + 1);
      else if (freq === 'quarterly') n.setUTCMonth(n.getUTCMonth() + 3);
      else if (freq === 'half_yearly') n.setUTCMonth(n.getUTCMonth() + 6);
      else if (freq === 'annual') n.setUTCFullYear(n.getUTCFullYear() + 1);
      else n.setUTCDate(n.getUTCDate() + 1);
      n.setUTCDate(n.getUTCDate() - 1);
      return ymd(n);
    };
    const expanded: any[] = [];
    for (const d of wanted) {
      expanded.push(d);
      if (d.frequency === 'one_off') continue;
      const limit = [d.effectiveTo, d.endDate].filter(Boolean).map(ymd).sort()[0] || null;
      let to = ymd(d.periodTo);
      for (let i = 0; i < 60; i++) {
        const from = ymd(new Date(Date.parse(to + 'T00:00:00Z') + 86400000));
        if (from > asAt || (limit && from > limit)) break;
        let pTo = step(from, d.frequency);
        if (limit && pTo > limit) pTo = limit;
        expanded.push({ ...d, periodFrom: from, periodTo: pTo });
        to = pTo;
      }
    }
    const byLease = new Map<string, any[]>();
    for (const d of expanded) {
      if (!d.debtorId) {
        if (!problems.some((p) => p.startsWith(`${d.reference} has no debtor`))) problems.push(`${d.reference} has no debtor, so there is nobody to invoice. Choose one on the lease.`);
        continue;
      }
      if (!byLease.has(d.leaseId)) byLease.set(d.leaseId, []);
      byLease.get(d.leaseId)!.push(d);
    }
    const [acctRow] = await this.tenant.query<any>(council,
      `SELECT a.code FROM property.register_settings s
         JOIN property.gl_account a ON a.id=s.lease_revenue_account_id WHERE s.id=1`);
    const fallbackAccount = acctRow?.code || null;
    const invoices: any[] = [];
    for (const [leaseId, lines] of byLease) {
      // --- 1. Claim the periods. The index refuses a second claim. ----------
      let claim: any;
      try {
        claim = await this.tenant.withUser(council, user, async (c) => {
          const claimed: any[] = [];
          for (const l of lines) {
            const [row] = (await c.query<any>(
              `INSERT INTO property.lease_invoice
                 (lease_id, charge_id, period_from, period_to, amount, raised_by, note, created_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$6) RETURNING id`,
              [leaseId, l.chargeId, l.periodFrom, l.periodTo, round2(l.amount), user,
                `${l.chargeKind} for ${l.periodFrom} to ${l.periodTo}`])).rows;
            claimed.push({ id: row.id, chargeId: l.chargeId, priorInvoicedTo: l.invoicedTo, periodTo: l.periodTo });
            await c.query(
              `UPDATE property.lease_charge SET invoiced_to=$2, updated_by=$3 WHERE id=$1`,
              [l.chargeId, l.periodTo, user]);
          }
          return claimed;
        });
      } catch (e: any) {
        /* The index did its job: somebody else has already invoiced this
           period. That is the generator being safe, not an error to report as
           a failure. */
        problems.push(`${lines[0].reference}: the period was already invoiced, so nothing was raised again.`);
        continue;
      }
      // --- 2. Raise the invoice. ------------------------------------------
      try {
        const inv = await this.ar.createInvoice(council, user, {
          debtorId: lines[0].debtorId,
          description: `${lines[0].reference} ${lines[0].title}`.slice(0, 200),
          lines: lines.map((l: any) => ({
            description: `${l.description || l.chargeKind}, ${l.periodFrom} to ${l.periodTo}`.slice(0, 200),
            quantity: 1, unitPrice: round2(l.amount), taxable: l.isTaxable !== false,
            revenueAccountCode: l.revenueAccountCode || fallbackAccount,
          })),
        });
        // --- 3. Link the claim to the invoice. ----------------------------
        await this.tenant.withUser(council, user, async (c) => {
          for (const cl of claim) {
            await c.query(`UPDATE property.lease_invoice SET ar_invoice_id=$2 WHERE id=$1`, [cl.id, inv.id]);
          }
        });
        invoices.push({
          leaseId, reference: lines[0].reference, invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber, total: inv.total, lines: lines.length,
        });
      } catch (e: any) {
        // --- Release the claim, so the period can be invoiced again. ------
        await this.tenant.withUser(council, user, async (c) => {
          for (const cl of claim) {
            await c.query(`DELETE FROM property.lease_invoice WHERE id=$1`, [cl.id]);
            await c.query(`UPDATE property.lease_charge SET invoiced_to=$2 WHERE id=$1`,
              [cl.chargeId, cl.priorInvoicedTo || null]);
          }
        });
        problems.push(`${lines[0].reference}: the invoice could not be raised, so the period has been left due. ${e?.message || e}`);
      }
    }
    const raised = invoices.length;
    return {
      raised, skipped: byLease.size - raised, invoices, problems,
      total: invoices.reduce((t, i) => round2(t + num(i.total)), 0),
      message: raised
        ? `${raised} invoice(s) raised${problems.length ? `, and ${problems.length} lease(s) were left for somebody to look at.` : '.'}`
        : 'No invoices were raised.',
    };
  }

  // ---- Rent reviews ---------------------------------------------------------

  /* THE WORKING, SHOWN. A CPI review is the two index numbers an officer read
   * off the Australian Bureau of Statistics release, and the percentage follows
   * from them. Nothing is applied by this call: it answers what WOULD happen,
   * which is what gets shown to the tenant before it does. */
  async previewReview(council: string, dto: any) {
    if (!dto?.leaseId) throw new BadRequestException('Choose the lease.');
    const [lease] = await this.tenant.query<any>(council,
      `SELECT reference, review_kind AS "reviewKind", review_percent AS "reviewPercent",
              state FROM property.lease_agreement WHERE id=$1`, [dto.leaseId]);
    if (!lease) throw new NotFoundException('Lease not found.');
    const [charge] = await this.tenant.query<any>(council,
      `SELECT id, amount, frequency, charge_kind AS "chargeKind", invoiced_to AS "invoicedTo",
              effective_from AS "effectiveFrom"
         FROM property.lease_charge
        WHERE id = COALESCE($2::uuid, (
                SELECT ch.id FROM property.lease_charge ch
                 WHERE ch.lease_id=$1 AND ch.is_active AND ch.superseded_by IS NULL
                   AND ch.charge_kind='rent'
                 ORDER BY ch.effective_from DESC LIMIT 1))`,
      [dto.leaseId, dto.chargeId || null]);
    if (!charge) {
      throw new BadRequestException('There is no rent charge on this lease to review. Add the rent first.');
    }
    const kind = txt(dto?.kind) || lease.reviewKind || 'cpi';
    let percent: number | null = null;
    const notes: string[] = [];
    if (kind === 'cpi') {
      const from = num(dto?.indexFrom), to = num(dto?.indexTo);
      if (!(from > 0) || !(to > 0)) {
        throw new BadRequestException(
          'A CPI review needs both index numbers: the one at the last review and the current one. The series a lease names is the lease’s own term, so the figures are entered rather than fetched.');
      }
      percent = Math.round(((to / from) - 1) * 10000) / 100;
      notes.push(`${to} divided by ${from} is a movement of ${percent}%.`);
    } else if (kind === 'fixed_percent') {
      const p = dto?.percent == null || dto.percent === '' ? lease.reviewPercent : dto.percent;
      if (p == null || p === '') {
        throw new BadRequestException('A fixed percentage review needs the percentage, either on the lease or on this review.');
      }
      percent = Math.round(num(p) * 100) / 100;
      notes.push(`A fixed review of ${percent}%.`);
    } else if (kind === 'market' || kind === 'as_agreed') {
      if (dto?.newAmount == null || dto.newAmount === '') {
        throw new BadRequestException(
          `A ${kind === 'market' ? 'market' : 'negotiated'} review is a new amount rather than a movement, so enter the new amount.`);
      }
      notes.push('A market or negotiated review is the amount agreed, so no percentage is computed.');
    }
    const oldAmount = round2(charge.amount);
    const newAmount = dto?.newAmount != null && dto.newAmount !== ''
      ? round2(dto.newAmount)
      : (percent == null ? oldAmount : round2(oldAmount * (1 + percent / 100)));
    const effectiveFrom = dto?.effectiveFrom || new Date().toISOString().slice(0, 10);
    /* THE REFUSAL. A review that takes effect inside a period already invoiced
       would restate what the tenant has been billed, and the register would
       then disagree with accounts receivable. */
    const tooEarly = charge.invoicedTo && String(effectiveFrom) <= String(charge.invoicedTo);
    return {
      leaseId: dto.leaseId, reference: lease.reference, chargeId: charge.id,
      kind, percent, oldAmount, newAmount, frequency: charge.frequency,
      change: round2(newAmount - oldAmount),
      annualisedChange: round2((newAmount - oldAmount) * (FREQ_PER_YEAR[charge.frequency] || 0)),
      effectiveFrom, invoicedTo: charge.invoicedTo,
      ok: !tooEarly,
      reasons: tooEarly
        ? [`This rent has been invoiced to ${charge.invoicedTo}. A review cannot take effect on or before that date without restating what the tenant has already been billed. Choose a date after ${charge.invoicedTo}.`]
        : [],
      working: notes.join(' '),
    };
  }

  /* APPLYING IT CREATES A NEW CHARGE ROW. The old row is closed the day before
   * the new one starts and points at its replacement, so what the tenant was
   * charged last year survives the review. */
  async applyReview(council: string, user: string | null, dto: any) {
    const pre = await this.previewReview(council, dto);
    if (!pre.ok) throw new BadRequestException(pre.reasons.join(' '));
    if (!(pre.newAmount >= 0)) throw new BadRequestException('A reviewed rent cannot be negative.');
    return this.tenant.withUser(council, user, async (c) => {
      const [old] = (await c.query<any>(
        `SELECT id, lease_id, charge_kind, description, frequency, is_taxable,
                revenue_account_id, invoiced_to, superseded_by
           FROM property.lease_charge WHERE id=$1 FOR UPDATE`, [pre.chargeId])).rows;
      if (!old) throw new NotFoundException('Charge not found.');
      if (old.superseded_by) {
        throw new BadRequestException('This charge has already been superseded by a review.');
      }
      const [created] = (await c.query<any>(
        `INSERT INTO property.lease_charge
           (lease_id, charge_kind, description, amount, frequency, is_taxable,
            revenue_account_id, effective_from, invoiced_to, is_active, note,
            created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,$11,$11)
         RETURNING id`,
        [old.lease_id, old.charge_kind, old.description, pre.newAmount, old.frequency,
          old.is_taxable, old.revenue_account_id, pre.effectiveFrom,
          /* The new row inherits what has been invoiced, so the generator does
             not go back and bill a period the old row already billed. */
          old.invoiced_to, `Rent review of ${pre.effectiveFrom}`, user])).rows;
      await c.query(
        `UPDATE property.lease_charge
            SET is_active=false, superseded_by=$2,
                effective_to = ($3::date - interval '1 day')::date, updated_by=$4
          WHERE id=$1`, [old.id, created.id, pre.effectiveFrom, user]);
      const [review] = (await c.query<any>(
        `INSERT INTO property.lease_review
           (lease_id, charge_id, review_date, kind, index_from, index_to, index_series,
            percent_applied, old_amount, new_amount, effective_from, applied_at, applied_by,
            note, created_by, updated_by)
         VALUES ($1,$2,COALESCE($3::date, current_date),$4,$5,$6,$7,$8,$9,$10,$11,
                 now(),$12::uuid,$13,$12::uuid,$12::uuid)
         RETURNING id`,
        [old.lease_id, created.id, dto.reviewDate || null, pre.kind,
          dto?.indexFrom == null || dto.indexFrom === '' ? null : Number(dto.indexFrom),
          dto?.indexTo == null || dto.indexTo === '' ? null : Number(dto.indexTo),
          txt(dto?.indexSeries), pre.percent, pre.oldAmount, pre.newAmount,
          pre.effectiveFrom, user, txt(dto?.note) || pre.working])).rows;
      /* The next review is a year on, which is what almost every lease says.
         A council whose lease says otherwise edits the date. */
      await c.query(
        `UPDATE property.lease_agreement
            SET next_review_date = ($2::date + interval '1 year')::date, updated_by=$3
          WHERE id=$1`, [old.lease_id, pre.effectiveFrom, user]);
      return {
        reviewId: review.id, newChargeId: created.id, supersededChargeId: old.id,
        oldAmount: pre.oldAmount, newAmount: pre.newAmount, percent: pre.percent,
        effectiveFrom: pre.effectiveFrom,
        message: `The rent moves from ${pre.oldAmount} to ${pre.newAmount} per ${old.frequency.replace('_', ' ')} from ${pre.effectiveFrom}. The old amount stays readable on the charge it superseded.`,
      };
    });
  }

  // ---- Obligations ----------------------------------------------------------

  async saveObligation(council: string, user: string | null, dto: any) {
    if (!dto?.id && !dto?.leaseId) throw new BadRequestException('Choose the lease.');
    const name = txt(dto?.name);
    if (!name) throw new BadRequestException('An obligation needs a name.');
    return this.tenant.withUser(council, user, async (c) => {
      const params = [txt(dto?.kind) || 'insurance', name, txt(dto?.detail),
        txt(dto?.responsible) || 'lessee', dto.dueDate || null,
        dto?.recursMonths == null || dto.recursMonths === '' ? null : Math.max(1, Number(dto.recursMonths)),
        dto?.noticeDays == null || dto.noticeDays === '' ? null : Math.max(0, Number(dto.noticeDays)),
        txt(dto?.evidenceReference), dto.evidenceExpiry || null, txt(dto?.note), user];
      if (dto?.id) {
        await c.query(
          `UPDATE property.lease_obligation
              SET kind=$1, name=$2, detail=$3, responsible=$4, due_date=$5,
                  recurs_months=$6, notice_days=$7, evidence_reference=$8,
                  evidence_expiry=$9, note=$10, updated_by=$11
            WHERE id=$12`, [...params, dto.id]);
        return { id: dto.id };
      }
      const [row] = (await c.query<any>(
        `INSERT INTO property.lease_obligation
           (lease_id, kind, name, detail, responsible, due_date, recurs_months,
            notice_days, evidence_reference, evidence_expiry, note, created_by, updated_by)
         VALUES ($12,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
        [...params, dto.leaseId])).rows;
      return { id: row.id };
    });
  }

  /* SATISFYING A RECURRING OBLIGATION SETS THE NEXT DUE DATE rather than ending
   * it. An annual certificate of currency produced this year is due again next
   * year, and an obligation that went quiet after the first certificate is how a
   * council finds out in year three that the tenant has been uninsured. */
  async satisfyObligation(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const [o] = (await c.query<any>(
        `SELECT id, name, recurs_months, due_date, satisfied_at
           FROM property.lease_obligation WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!o) throw new NotFoundException('Obligation not found.');
      if (o.recurs_months) {
        const [row] = (await c.query<any>(
          `UPDATE property.lease_obligation
              SET due_date = (COALESCE($2::date, due_date, current_date)
                               + ($3::int || ' months')::interval)::date,
                  evidence_reference = COALESCE($4, evidence_reference),
                  evidence_expiry = COALESCE($5::date, evidence_expiry),
                  satisfied_note = $6, satisfied_at = NULL, satisfied_by = NULL,
                  updated_by = $7::uuid
            WHERE id=$1 RETURNING due_date`,
          [id, dto.satisfiedOn || null, o.recurs_months, txt(dto?.evidenceReference),
            dto.evidenceExpiry || null, txt(dto?.note), user])).rows;
        return {
          id, recurring: true, nextDue: row.due_date,
          message: `${o.name} is recorded as met, and is due again on ${row.due_date}.`,
        };
      }
      await c.query(
        `UPDATE property.lease_obligation
            SET satisfied_at = now(), satisfied_by = $2::uuid,
                evidence_reference = COALESCE($3, evidence_reference),
                evidence_expiry = COALESCE($4::date, evidence_expiry),
                satisfied_note = $5, updated_by = $2::uuid
          WHERE id=$1`,
        [id, user, txt(dto?.evidenceReference), dto.evidenceExpiry || null, txt(dto?.note)]);
      return { id, recurring: false, message: `${o.name} is recorded as met.` };
    });
  }

  /* =========================================================================
   * 6. THE LEGAL DOCUMENT REGISTER
   *
   * Everything in here is gated by registers.legal, which is the second
   * permission in this product that decides whether there is an ANSWER rather
   * than whether a write is allowed. A deed under negotiation and a court order
   * are not material every officer who can look up a grave should be able to
   * read, and the unified search leaves them out for the same reason.
   * ===================================================================== */

  /** The named views a legal-register tile opens. Same reasoning as
   *  `leaseViewSql`: the predicate that produced the count is the predicate
   *  that opens the list, written once. */
  private async legalViewSql(council: string, view: string | null): Promise<string> {
    if (!view) return '';
    const s = await this.settingsFor(council);
    const notice = num(s.legalActionNoticeDays) || 30;
    switch (view) {
      case 'actionsDue':
        return ` AND d.state='current' AND d.action_date IS NOT NULL
                 AND d.action_date <= current_date + (${notice} || ' days')::interval`;
      case 'expiring':
        return ` AND d.state='current' AND d.expiry_date IS NOT NULL
                 AND d.expiry_date <= current_date + (${notice} || ' days')::interval`;
      case 'originalsUnlocated':
        return ` AND d.original_held AND d.physical_location IS NULL
                 AND d.state IN ('current','superseded')
                 AND d.category IN ('deed','land_title','court_order','covenant','easement')`;
      case 'archiveQueue':
        return ` AND d.archive_ready_at IS NOT NULL AND d.records_notified_at IS NULL`;
      case 'laterVersions':
        return ' AND d.version_no > 1';
      case 'confidential':
        return ' AND d.is_confidential';
      default:
        throw new BadRequestException(
          `"${view}" is not one of the legal document views. They are: actionsDue, expiring, originalsUnlocated, archiveQueue, laterVersions, confidential.`);
    }
  }

  async listLegal(council: string, q: any = {}) {
    const limit = Math.min(Number(q.limit) || 100, CAP);
    const notice = q.noticeDays == null ? 30 : Number(q.noticeDays);
    const view = await this.legalViewSql(council, txt(q.view) || null);
    return this.tenant.query<any>(council,
      `SELECT d.id, d.reference, d.category, d.title, d.description, d.parties,
              d.party_customer_id AS "partyCustomerId", d.party_creditor_id AS "partyCreditorId",
              d.property_id AS "propertyId", pr.formatted_address AS "propertyAddress",
              d.lease_id AS "leaseId", le.reference AS "leaseReference",
              d.contract_id AS "contractId", ct.contract_number AS "contractNumber",
              d.executed_date AS "executedDate", d.commenced_date AS "commencedDate",
              d.action_date AS "actionDate", d.action_detail AS "actionDetail",
              d.expiry_date AS "expiryDate", d.notice_days AS "noticeDays",
              d.original_held AS "originalHeld", d.physical_location AS "physicalLocation",
              d.custodian, d.version_no AS "versionNo",
              d.supersedes_id AS "supersedesId", d.superseded_by AS "supersededBy",
              d.state, d.is_confidential AS "isConfidential",
              d.archive_ready_at AS "archiveReadyAt", d.records_notified_at AS "recordsNotifiedAt",
              (d.action_date IS NOT NULL AND d.state='current'
                 AND d.action_date <= current_date + ($5::int || ' days')::interval) AS "actionDue",
              (d.expiry_date IS NOT NULL AND d.state='current'
                 AND d.expiry_date <= current_date + ($5::int || ' days')::interval) AS "expiringSoon"
         FROM property.legal_document d
         LEFT JOIN property.property pr ON pr.id=d.property_id
         LEFT JOIN property.lease_agreement le ON le.id=d.lease_id
         LEFT JOIN property.procurement_contract ct ON ct.id=d.contract_id
        WHERE ($1::text IS NULL OR d.category=$1::text)
          AND ($2::text IS NULL OR d.state=$2::text)
          AND ($3::boolean IS NOT TRUE OR d.superseded_by IS NULL)
          AND ($4::text IS NULL OR d.reference ILIKE '%'||$4::text||'%'
                                OR d.title ILIKE '%'||$4::text||'%'
                                OR d.parties ILIKE '%'||$4::text||'%'
                                OR d.description ILIKE '%'||$4::text||'%')
          ${view}
        ORDER BY COALESCE(d.action_date, d.expiry_date) NULLS LAST, d.reference
        LIMIT ${limit}`,
      [txt(q.category), txt(q.state),
        q.currentOnly === true || q.currentOnly === 'true', txt(q.search), notice]);
  }

  async legalCount(council: string, q: any = {}) {
    const view = await this.legalViewSql(council, txt(q.view) || null);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.legal_document d
        WHERE ($1::text IS NULL OR d.category=$1::text)
          AND ($2::text IS NULL OR d.state=$2::text)
          AND ($3::boolean IS NOT TRUE OR d.superseded_by IS NULL)
          AND ($4::text IS NULL OR d.reference ILIKE '%'||$4::text||'%'
                                OR d.title ILIKE '%'||$4::text||'%'
                                OR d.parties ILIKE '%'||$4::text||'%'
                                OR d.description ILIKE '%'||$4::text||'%')
          ${view}`,
      [txt(q.category), txt(q.state),
        q.currentOnly === true || q.currentOnly === 'true', txt(q.search)]);
    return { count: r?.n || 0 };
  }

  /* THE VERSION CHAIN, WALKED BOTH WAYS. "What was the agreement in March" is
   * answered by walking back from the current document, and the recursive query
   * is what makes the answer the whole chain rather than one hop. */
  async getLegal(council: string, id: string) {
    const [doc] = await this.tenant.query<any>(council,
      `SELECT d.id, d.reference, d.category, d.title, d.description, d.parties,
              d.party_customer_id AS "partyCustomerId", cu.full_name AS "partyCustomerName",
              d.party_creditor_id AS "partyCreditorId", cr.name AS "partyCreditorName",
              d.property_id AS "propertyId", pr.formatted_address AS "propertyAddress",
              d.parcel_id AS "parcelId",
              d.lease_id AS "leaseId", le.reference AS "leaseReference", le.title AS "leaseTitle",
              d.contract_id AS "contractId", ct.contract_number AS "contractNumber",
              ct.title AS "contractTitle",
              d.executed_date AS "executedDate", d.commenced_date AS "commencedDate",
              d.action_date AS "actionDate", d.action_detail AS "actionDetail",
              d.expiry_date AS "expiryDate", d.notice_days AS "noticeDays",
              d.original_held AS "originalHeld", d.physical_location AS "physicalLocation",
              d.custodian, d.version_no AS "versionNo",
              d.supersedes_id AS "supersedesId", d.superseded_by AS "supersededBy",
              d.state, d.is_confidential AS "isConfidential",
              d.archive_ready_at AS "archiveReadyAt", d.records_notified_at AS "recordsNotifiedAt",
              d.notes, d.created_at AS "createdAt", d.updated_at AS "updatedAt"
         FROM property.legal_document d
         LEFT JOIN property.customer cu ON cu.id=d.party_customer_id
         LEFT JOIN property.ap_creditor cr ON cr.id=d.party_creditor_id
         LEFT JOIN property.property pr ON pr.id=d.property_id
         LEFT JOIN property.lease_agreement le ON le.id=d.lease_id
         LEFT JOIN property.procurement_contract ct ON ct.id=d.contract_id
        WHERE d.id=$1`, [id]);
    if (!doc) throw new NotFoundException('Legal document not found.');
    const chain = await this.tenant.query<any>(council,
      `WITH RECURSIVE back AS (
         SELECT id, reference, title, version_no, state, executed_date, supersedes_id, superseded_by
           FROM property.legal_document WHERE id=$1
          UNION ALL
         SELECT d.id, d.reference, d.title, d.version_no, d.state, d.executed_date,
                d.supersedes_id, d.superseded_by
           FROM property.legal_document d JOIN back b ON d.id = b.supersedes_id
       ), fwd AS (
         SELECT id, reference, title, version_no, state, executed_date, supersedes_id, superseded_by
           FROM property.legal_document WHERE id=$1
          UNION ALL
         SELECT d.id, d.reference, d.title, d.version_no, d.state, d.executed_date,
                d.supersedes_id, d.superseded_by
           FROM property.legal_document d JOIN fwd f ON d.id = f.superseded_by
       )
       SELECT DISTINCT id, reference, title, version_no AS "versionNo", state,
              executed_date AS "executedDate", (id = $1) AS "isThis"
         FROM (SELECT * FROM back UNION SELECT * FROM fwd) all_rows
        ORDER BY "versionNo", reference`, [id]);
    return { ...doc, chain };
  }

  async saveLegal(council: string, user: string | null, dto: any) {
    const title = txt(dto?.title);
    if (!title) throw new BadRequestException('A legal document needs a title.');
    return this.tenant.withUser(council, user, async (c) => {
      const params = [txt(dto?.category) || 'agreement', title, txt(dto?.description),
        txt(dto?.parties), dto.partyCustomerId || null, dto.partyCreditorId || null,
        dto.propertyId || null, dto.parcelId || null, dto.leaseId || null,
        dto.contractId || null, dto.executedDate || null, dto.commencedDate || null,
        dto.actionDate || null, txt(dto?.actionDetail), dto.expiryDate || null,
        dto?.noticeDays == null || dto.noticeDays === '' ? null : Math.max(0, Number(dto.noticeDays)),
        dto?.originalHeld !== false, txt(dto?.physicalLocation), txt(dto?.custodian),
        txt(dto?.state) || 'current', dto?.isConfidential === true, txt(dto?.notes), user];
      if (dto?.id) {
        const [ex] = (await c.query<any>(
          `SELECT superseded_by, reference FROM property.legal_document WHERE id=$1`, [dto.id])).rows;
        if (!ex) throw new NotFoundException('Legal document not found.');
        if (ex.superseded_by) {
          throw new BadRequestException(
            `${ex.reference} has been superseded and is the historical version. Open the version that supersedes it: a superseded document is not edited, because somebody relied on it as it was.`);
        }
        /* THE ACTION DETAIL IS REQUIRED WHERE THERE IS AN ACTION DATE. A date
           with nothing beside it produces a reminder nobody can act on, which
           is the reminder a council turns off. */
        if (dto.actionDate && !txt(dto?.actionDetail)) {
          throw new BadRequestException(
            'An action date needs a note saying what has to be done, because a date on its own produces a reminder nobody can act on.');
        }
        await c.query(
          `UPDATE property.legal_document
              SET category=$1, title=$2, description=$3, parties=$4, party_customer_id=$5,
                  party_creditor_id=$6, property_id=$7, parcel_id=$8, lease_id=$9,
                  contract_id=$10, executed_date=$11, commenced_date=$12, action_date=$13,
                  action_detail=$14, expiry_date=$15, notice_days=$16, original_held=$17,
                  physical_location=$18, custodian=$19, state=$20, is_confidential=$21,
                  notes=$22, updated_by=$23
            WHERE id=$24`, [...params, dto.id]);
        return { id: dto.id };
      }
      if (dto.actionDate && !txt(dto?.actionDetail)) {
        throw new BadRequestException(
          'An action date needs a note saying what has to be done, because a date on its own produces a reminder nobody can act on.');
      }
      const reference = txt(dto?.reference)
        || (await c.query<any>(`SELECT meta.next_sequence_value('LEGAL_DOCUMENT_NUMBER') AS v`)).rows[0].v;
      const [row] = (await c.query<any>(
        `INSERT INTO property.legal_document
           (reference, category, title, description, parties, party_customer_id,
            party_creditor_id, property_id, parcel_id, lease_id, contract_id,
            executed_date, commenced_date, action_date, action_detail, expiry_date,
            notice_days, original_held, physical_location, custodian, state,
            is_confidential, notes, version_no, created_by, updated_by)
         VALUES ($24,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
                 $18,$19,$20,$21,$22,1,$23,$23)
         RETURNING id, reference`, [...params, reference])).rows;
      return { id: row.id, reference: row.reference };
    });
  }

  /* A DEED OF VARIATION DOES NOT REPLACE THE DEED, IT FOLLOWS IT. The new
   * document is created as the next version, the old one is marked superseded
   * and points at its replacement, and the chain is readable from either end. */
  async supersedeLegal(council: string, user: string | null, id: string, dto: any) {
    const title = txt(dto?.title);
    return this.tenant.withUser(council, user, async (c) => {
      const [old] = (await c.query<any>(
        `SELECT * FROM property.legal_document WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!old) throw new NotFoundException('Legal document not found.');
      if (old.superseded_by) {
        throw new BadRequestException(
          `${old.reference} has already been superseded. The chain has one head, and superseding a historical version twice would give it two.`);
      }
      const reference = txt(dto?.reference)
        || (await c.query<any>(`SELECT meta.next_sequence_value('LEGAL_DOCUMENT_NUMBER') AS v`)).rows[0].v;
      const [created] = (await c.query<any>(
        `INSERT INTO property.legal_document
           (reference, category, title, description, parties, party_customer_id,
            party_creditor_id, property_id, parcel_id, lease_id, contract_id,
            executed_date, commenced_date, action_date, action_detail, expiry_date,
            notice_days, original_held, physical_location, custodian, state,
            is_confidential, notes, version_no, supersedes_id, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
                 $19,$20,'current',$21,$22,$23,$24,$25,$25)
         RETURNING id, reference, version_no`,
        [reference, txt(dto?.category) || old.category, title || old.title,
          txt(dto?.description) || old.description, txt(dto?.parties) || old.parties,
          old.party_customer_id, old.party_creditor_id, old.property_id, old.parcel_id,
          old.lease_id, old.contract_id, dto.executedDate || null,
          dto.commencedDate || null, dto.actionDate || null, txt(dto?.actionDetail),
          dto.expiryDate || null, old.notice_days,
          dto?.originalHeld == null ? old.original_held : dto.originalHeld !== false,
          txt(dto?.physicalLocation) || old.physical_location,
          txt(dto?.custodian) || old.custodian, old.is_confidential,
          txt(dto?.notes), num(old.version_no) + 1, id, user])).rows;
      await c.query(
        `UPDATE property.legal_document
            SET state='superseded', superseded_by=$2, updated_by=$3 WHERE id=$1`,
        [id, created.id, user]);
      return {
        id: created.id, reference: created.reference, versionNo: created.version_no,
        supersededReference: old.reference,
        message: `${created.reference} is version ${created.version_no} and supersedes ${old.reference}. The old version stays in the register, because somebody relied on it as it was.`,
      };
    });
  }

  /* WHEN THE RECORDS OFFICER IS TOLD. The requirement asks the product to
   * notify when a document can be archived under the business classification
   * scheme. Marking it ready is a judgement an officer makes; telling the
   * records officer is the product's job, and it is one message naming every
   * document rather than one message per document. */
  async markArchiveReady(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [d] = (await c.query<any>(
        `SELECT reference, state, archive_ready_at FROM property.legal_document
          WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!d) throw new NotFoundException('Legal document not found.');
      if (d.state === 'current') {
        throw new BadRequestException(
          `${d.reference} is still current. A document that is still operating is not ready to be archived: supersede it, or record its expiry or termination first.`);
      }
      if (d.archive_ready_at) {
        throw new BadRequestException(`${d.reference} is already marked as ready to archive.`);
      }
      await c.query(
        `UPDATE property.legal_document
            SET archive_ready_at=now(), state='archived',
                notes = CASE WHEN $2::text IS NULL THEN notes
                             ELSE concat_ws(E'\\n', notes, $2::text) END,
                updated_by=$3
          WHERE id=$1`, [id, txt(dto?.note), user]);
      return {
        id, message: `${d.reference} is marked ready for the business classification scheme. The records officer is told on the next notice, or straight away from the register screen.`,
      };
    });
  }

  async archiveQueue(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, reference, category, title, parties, physical_location AS "physicalLocation",
              custodian, original_held AS "originalHeld",
              archive_ready_at AS "archiveReadyAt", records_notified_at AS "recordsNotifiedAt"
         FROM property.legal_document
        WHERE archive_ready_at IS NOT NULL AND records_notified_at IS NULL
        ORDER BY archive_ready_at`);
  }

  async notifyRecordsOfficer(council: string, user: string | null) {
    const queue = await this.archiveQueue(council);
    const s = await this.settingsFor(council);
    if (!queue.length) {
      return { sent: false, count: 0, message: 'No legal documents are waiting to be archived.' };
    }
    if (!s.recordsNotifyEmail) {
      return {
        sent: false, count: queue.length, documents: queue,
        message: `${queue.length} document(s) are ready for the business classification scheme and there is no records officer address in the register settings, so nobody has been told. The list is on this screen either way.`,
      };
    }
    const lines = queue.map((d: any) =>
      `${d.reference}  ${d.category}  ${d.title}${d.physicalLocation ? `  (original held: ${d.physicalLocation})` : ''}`);
    const body = [
      `${queue.length} legal document(s) in the register have been marked ready to archive.`,
      '',
      ...lines,
      '',
      'Where an original is held in a physical location, the location is named above so the paper can be moved with the record. A scanned deed under seal is not the instrument.',
    ].join('\n');
    /* A FAILED NOTICE MUST NOT LOSE THE QUEUE. The documents are only stamped
       as notified once the message has actually gone, so a mail server that is
       down means the notice can be sent again rather than a council believing
       the records officer was told. This is the same shape the contract
       module's archive notice has, and for the same reason. */
    try {
      await this.email.send(council, {
        to: s.recordsNotifyEmail,
        subject: `Legal documents ready for the business classification scheme (${queue.length})`,
        text: body,
        html: `<pre style="font-family:inherit;white-space:pre-wrap">${esc(body)}</pre>`,
      } as any);
    } catch (e: any) {
      this.log.warn(`Records officer notice could not be sent: ${e?.message || e}`);
      return {
        sent: false, count: queue.length, to: s.recordsNotifyEmail, documents: queue,
        message: `${queue.length} document(s) are ready for the business classification scheme and the notice to `
          + `${s.recordsNotifyEmail} could not be sent (${e?.message || e}). They are still queued, so the notice can `
          + 'be sent again; the list is on this screen either way.',
      };
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.legal_document
            SET records_notified_at=now(), updated_by=$1
          WHERE archive_ready_at IS NOT NULL AND records_notified_at IS NULL`, [user]);
    });
    return {
      sent: true, count: queue.length, to: s.recordsNotifyEmail,
      message: `The records officer has been told about ${queue.length} document(s).`,
    };
  }

  /* =========================================================================
   * 7. THE THREE DASHBOARDS
   * ===================================================================== */

  async cemeteryDashboard(council: string) {
    const s = await this.settingsFor(council);
    const notice = num(s.cemeteryRightNoticeDays) || 90;
    const [counts] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "plots",
              count(*) FILTER (WHERE status='available')::int AS "available",
              count(*) FILTER (WHERE status='reserved')::int AS "reserved",
              count(*) FILTER (WHERE status='occupied')::int AS "occupied",
              count(*) FILTER (WHERE status='full')::int AS "full",
              count(*) FILTER (WHERE status='unavailable')::int AS "unavailable",
              count(*) FILTER (WHERE latitude IS NOT NULL AND longitude IS NOT NULL)::int AS "mapped"
         FROM property.cemetery_plot`);
    const byCemetery = await this.tenant.query<any>(council,
      `SELECT cm.id, cm.name,
              count(p.id)::int AS "plots",
              count(p.id) FILTER (WHERE p.status='available')::int AS "available",
              COALESCE(sum(p.interment_count),0)::int AS "interments"
         FROM property.cemetery cm
         LEFT JOIN property.cemetery_plot p ON p.cemetery_id=cm.id
        WHERE cm.is_active
        GROUP BY cm.id, cm.name, cm.sort_order
        ORDER BY cm.sort_order, cm.name`);
    const [activity] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE date_of_interment >= date_trunc('year', current_date))::int AS "intermentsThisYear",
              count(*) FILTER (WHERE date_of_interment >= current_date - interval '30 days')::int AS "intermentsLast30",
              count(*) FILTER (WHERE exhumed_at IS NOT NULL)::int AS "exhumations",
              count(*) FILTER (WHERE ar_invoice_id IS NULL AND fee_amount > 0)::int AS "feesNotInvoiced"
         FROM property.cemetery_interment`);
    const rightsExpiring = await this.tenant.query<any>(council,
      `SELECT r.id, r.reference, r.holder_name AS "holderName", r.expires_on AS "expiresOn",
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "plotReference",
              (r.expires_on < current_date) AS "alreadyExpired"
         FROM property.cemetery_right r
         JOIN property.cemetery_plot p ON p.id=r.plot_id
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
        WHERE r.state='current' AND r.expires_on IS NOT NULL
          AND r.expires_on <= current_date + ($1::int || ' days')::interval
        ORDER BY r.expires_on LIMIT 50`, [notice]);
    const memorialsDue = await this.tenant.query<any>(council,
      `SELECT m.id, m.kind, m.condition, m.last_inspected AS "lastInspected",
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "plotReference"
         FROM property.cemetery_memorial m
         JOIN property.cemetery_plot p ON p.id=m.plot_id
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
        WHERE m.installed_date IS NOT NULL
          AND (m.last_inspected IS NULL OR m.last_inspected < current_date - interval '3 years')
        ORDER BY m.last_inspected NULLS FIRST LIMIT 50`);
    const unapproved = await this.tenant.query<any>(council,
      `SELECT m.id, m.kind, m.mason, m.applied_date AS "appliedDate",
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "plotReference"
         FROM property.cemetery_memorial m
         JOIN property.cemetery_plot p ON p.id=m.plot_id
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
        WHERE m.approved_at IS NULL AND m.applied_date IS NOT NULL
        ORDER BY m.applied_date LIMIT 50`);
    return {
      counts: counts || {}, byCemetery, activity: activity || {},
      noticeDays: notice, rightsExpiring, memorialsDue, memorialsUnapproved: unapproved,
      /* The figure a general manager asks for, and the only forecast here. It is
         a division rather than a trend, because three years of a small
         cemetery's interments is not enough data to trend and a product that
         drew a line through it would be inventing confidence. */
      yearsOfSpaceLeft: num(activity?.intermentsThisYear) > 0
        ? Math.round((num(counts?.available) / num(activity.intermentsThisYear)) * 10) / 10
        : null,
    };
  }

  async leaseDashboard(council: string) {
    const s = await this.settingsFor(council);
    const endNotice = num(s.leaseEndNoticeDays) || 180;
    const oblNotice = num(s.leaseObligationNoticeDays) || 30;
    const [counts] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "total",
              count(*) FILTER (WHERE state='draft')::int AS "draft",
              count(*) FILTER (WHERE state='current')::int AS "current",
              count(*) FILTER (WHERE state='holdover')::int AS "holdover",
              count(*) FILTER (WHERE state='expired')::int AS "expired",
              count(*) FILTER (WHERE kind='lease')::int AS "leases",
              count(*) FILTER (WHERE kind='licence')::int AS "licences",
              count(*) FILTER (WHERE is_community_land)::int AS "communityLand"
         FROM property.lease_agreement`);
    const [income] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(ch.amount * CASE ch.frequency
                WHEN 'weekly' THEN 52 WHEN 'fortnightly' THEN 26 WHEN 'monthly' THEN 12
                WHEN 'quarterly' THEN 4 WHEN 'half_yearly' THEN 2 WHEN 'annual' THEN 1
                ELSE 0 END), 0) AS "annualised"
         FROM property.lease_charge ch
         JOIN property.lease_agreement l ON l.id=ch.lease_id
        WHERE ch.is_active AND ch.superseded_by IS NULL AND l.state IN ('current','holdover')`);
    const ending = await this.tenant.query<any>(council,
      `SELECT id, reference, kind, title, lessee_name AS "lesseeName", premises,
              end_date AS "endDate", notice_due_date AS "noticeDueDate", state,
              (notice_due_date IS NOT NULL AND notice_due_date < current_date) AS "noticePassed"
         FROM property.lease_agreement
        WHERE state IN ('current','holdover') AND end_date IS NOT NULL
          AND end_date <= current_date + ($1::int || ' days')::interval
        ORDER BY end_date LIMIT 50`, [endNotice]);
    const optionsDue = await this.tenant.query<any>(council,
      `SELECT o.id, o.option_no AS "optionNo", o.years, o.exercise_by AS "exerciseBy",
              l.id AS "leaseId", l.reference, l.title, l.lessee_name AS "lesseeName",
              (o.exercise_by < current_date) AS "datePassed"
         FROM property.lease_option o JOIN property.lease_agreement l ON l.id=o.lease_id
        WHERE o.state='available' AND o.exercise_by IS NOT NULL
          AND o.exercise_by <= current_date + ($1::int || ' days')::interval
        ORDER BY o.exercise_by LIMIT 50`, [endNotice]);
    const obligations = await this.tenant.query<any>(council,
      `SELECT o.id, o.kind, o.name, o.responsible, o.due_date AS "dueDate",
              o.evidence_expiry AS "evidenceExpiry",
              l.id AS "leaseId", l.reference, l.lessee_name AS "lesseeName",
              (o.due_date < current_date) AS "overdue"
         FROM property.lease_obligation o JOIN property.lease_agreement l ON l.id=o.lease_id
        WHERE o.satisfied_at IS NULL AND l.state IN ('current','holdover')
          AND (o.due_date IS NOT NULL AND o.due_date <= current_date + ($1::int || ' days')::interval
               OR o.evidence_expiry IS NOT NULL
                  AND o.evidence_expiry <= current_date + ($1::int || ' days')::interval)
        ORDER BY LEAST(COALESCE(o.due_date,'infinity'::date),
                       COALESCE(o.evidence_expiry,'infinity'::date)) LIMIT 50`, [oblNotice]);
    const reviewsDue = await this.tenant.query<any>(council,
      `SELECT id, reference, title, lessee_name AS "lesseeName",
              review_kind AS "reviewKind", review_percent AS "reviewPercent",
              next_review_date AS "nextReviewDate"
         FROM property.lease_agreement
        WHERE state IN ('current','holdover') AND review_kind <> 'none'
          AND next_review_date IS NOT NULL
          AND next_review_date <= current_date + interval '60 days'
        ORDER BY next_review_date LIMIT 50`);
    const due = await this.dueCharges(council);
    const [arrears] = await this.tenant.query<any>(council,
      `SELECT count(DISTINCT li.lease_id)::int AS "leases",
              COALESCE(sum(inv.balance),0) AS "balance"
         FROM property.lease_invoice li
         JOIN property.ar_invoice inv ON inv.id=li.ar_invoice_id
        WHERE inv.balance > 0 AND inv.due_date < current_date`);
    return {
      counts: counts || {}, annualisedIncome: round2(income?.annualised),
      endNoticeDays: endNotice, obligationNoticeDays: oblNotice,
      ending, optionsDue, obligations, reviewsDue,
      dueToInvoice: due.length,
      dueToInvoiceValue: due.reduce((t: number, d: any) => round2(t + num(d.amount)), 0),
      dueWithNoDebtor: due.filter((d: any) => d.noDebtor).length,
      arrearsLeases: num(arrears?.leases), arrearsBalance: round2(arrears?.balance),
    };
  }

  async legalDashboard(council: string) {
    const s = await this.settingsFor(council);
    const notice = num(s.legalActionNoticeDays) || 30;
    const [counts] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "total",
              count(*) FILTER (WHERE state='current')::int AS "current",
              count(*) FILTER (WHERE state='superseded')::int AS "superseded",
              count(*) FILTER (WHERE state='archived')::int AS "archived",
              count(*) FILTER (WHERE is_confidential)::int AS "confidential",
              count(*) FILTER (WHERE NOT original_held)::int AS "originalNotHeld",
              count(*) FILTER (WHERE original_held AND physical_location IS NULL)::int AS "originalNoLocation",
              count(*) FILTER (WHERE version_no > 1)::int AS "laterVersions"
         FROM property.legal_document`);
    const byCategory = await this.tenant.query<any>(council,
      `SELECT category, count(*)::int AS "n",
              count(*) FILTER (WHERE state='current')::int AS "current"
         FROM property.legal_document GROUP BY category ORDER BY category`);
    const actionsDue = await this.tenant.query<any>(council,
      `SELECT id, reference, category, title, parties, action_date AS "actionDate",
              action_detail AS "actionDetail", (action_date < current_date) AS "passed"
         FROM property.legal_document
        WHERE state='current' AND action_date IS NOT NULL
          AND action_date <= current_date + ($1::int || ' days')::interval
        ORDER BY action_date LIMIT 50`, [notice]);
    const expiring = await this.tenant.query<any>(council,
      `SELECT id, reference, category, title, parties, expiry_date AS "expiryDate",
              notice_days AS "noticeDays", (expiry_date < current_date) AS "passed"
         FROM property.legal_document
        WHERE state='current' AND expiry_date IS NOT NULL
          AND expiry_date <= current_date + ($1::int || ' days')::interval
        ORDER BY expiry_date LIMIT 50`, [notice]);
    const archive = await this.archiveQueue(council);
    /* THE ONE A COUNCIL FINDS OUT ABOUT WHEN IT MATTERS: a deed under seal whose
       original the council says it holds and cannot say where. A scanned copy is
       not the instrument. */
    const originalsUnlocated = await this.tenant.query<any>(council,
      `SELECT id, reference, category, title, custodian
         FROM property.legal_document
        WHERE original_held AND physical_location IS NULL
          AND state IN ('current','superseded')
          AND category IN ('deed','land_title','court_order','covenant','easement')
        ORDER BY reference LIMIT 50`);
    return {
      counts: counts || {}, byCategory, noticeDays: notice,
      actionsDue, expiring, archiveQueue: archive, originalsUnlocated,
    };
  }

  /* =========================================================================
   * 8. THE UNIFIED SEARCH
   *
   * One box across all three registers, which is the requirement and is also
   * what an officer on the phone needs: somebody rings about "Hallinan" and the
   * officer does not know whether that is a grave, a tenant or a deed.
   *
   * THE LEGAL REGISTER IS LEFT OUT unless the caller holds registers.legal. Not
   * marked as hidden, LEFT OUT: a search result that says "1 legal document
   * matched, you may not see it" tells a user who may not read the register
   * that the council holds a document about a named person, which is most of
   * what they wanted to know.
   * ===================================================================== */
  async search(council: string, q: string, perms: string[] = []) {
    const term = txt(q);
    if (!term || term.length < 2) {
      throw new BadRequestException('Give at least two characters to search for.');
    }
    const mayLegal = perms.includes('*') || perms.includes('registers.*')
      || perms.includes('registers.legal');
    const rows = await this.tenant.query<any>(council,
      `SELECT * FROM (
         SELECT 'interment' AS register, i.id, i.reference,
                i.deceased_name AS title,
                concat_ws(', ', cm.name,
                  concat_ws(' ', s.code, NULLIF(p.row_ref,''), p.plot_number)) AS subtitle,
                to_char(i.date_of_interment, 'YYYY-MM-DD') AS "when",
                i.plot_id::text AS "parentId", NULL::text AS state
           FROM property.cemetery_interment i
           JOIN property.cemetery_plot p ON p.id=i.plot_id
           JOIN property.cemetery cm ON cm.id=p.cemetery_id
           LEFT JOIN property.cemetery_section s ON s.id=p.section_id
          WHERE i.deceased_name ILIKE '%'||$1||'%' OR i.reference ILIKE '%'||$1||'%'
             OR i.applicant_name ILIKE '%'||$1||'%'
         UNION ALL
         SELECT 'right', r.id, r.reference, r.holder_name,
                concat_ws(', ', cm.name,
                  concat_ws(' ', s.code, NULLIF(p.row_ref,''), p.plot_number)) AS subtitle,
                to_char(r.granted_date, 'YYYY-MM-DD'), r.plot_id::text, r.state
           FROM property.cemetery_right r
           JOIN property.cemetery_plot p ON p.id=r.plot_id
           JOIN property.cemetery cm ON cm.id=p.cemetery_id
           LEFT JOIN property.cemetery_section s ON s.id=p.section_id
          WHERE r.holder_name ILIKE '%'||$1||'%' OR r.reference ILIKE '%'||$1||'%'
         UNION ALL
         SELECT 'lease', l.id, l.reference, l.title,
                concat_ws(', ', l.lessee_name, l.premises),
                to_char(l.end_date, 'YYYY-MM-DD'), NULL::text, l.state
           FROM property.lease_agreement l
          WHERE l.reference ILIKE '%'||$1||'%' OR l.title ILIKE '%'||$1||'%'
             OR l.lessee_name ILIKE '%'||$1||'%' OR l.premises ILIKE '%'||$1||'%'
         UNION ALL
         SELECT 'legal', d.id, d.reference, d.title,
                concat_ws(', ', d.category, d.parties),
                to_char(COALESCE(d.executed_date, d.commenced_date), 'YYYY-MM-DD'),
                NULL::text, d.state
           FROM property.legal_document d
          WHERE $2::boolean
            AND (d.reference ILIKE '%'||$1||'%' OR d.title ILIKE '%'||$1||'%'
                 OR d.parties ILIKE '%'||$1||'%' OR d.description ILIKE '%'||$1||'%')
       ) hits
        ORDER BY register, "when" DESC NULLS LAST, reference
        LIMIT 200`, [term, mayLegal]);
    return {
      term, legalIncluded: mayLegal, count: rows.length,
      results: rows,
      byRegister: ['interment', 'right', 'lease', 'legal'].map((r) => ({
        register: r, count: rows.filter((x: any) => x.register === r).length,
      })).filter((x) => x.count > 0 || x.register !== 'legal'),
    };
  }

  /* =========================================================================
   * 9. THE PICKERS
   * ===================================================================== */

  async customers(council: string, q?: string) {
    return this.tenant.query<any>(council,
      `SELECT id, full_name AS "name", customer_number AS "number", email, phone
         FROM property.customer
        WHERE $1::text IS NULL OR full_name ILIKE '%'||$1::text||'%'
           OR customer_number ILIKE '%'||$1::text||'%'
        ORDER BY full_name LIMIT 100`, [txt(q)]);
  }

  async debtors(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, debtor_number AS "number", name, email
         FROM property.ar_debtor WHERE is_active ORDER BY name LIMIT 300`);
  }

  async properties(council: string, q?: string) {
    return this.tenant.query<any>(council,
      `SELECT id, property_number AS "number", formatted_address AS "address"
         FROM property.property
        WHERE status='active'
          AND ($1::text IS NULL OR formatted_address ILIKE '%'||$1::text||'%'
               OR property_number ILIKE '%'||$1::text||'%')
        ORDER BY formatted_address LIMIT 100`, [txt(q)]);
  }

  async revenueAccounts(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, code, name FROM property.gl_account
        WHERE is_active AND account_type='income' AND NOT is_control
        ORDER BY sort_order, code LIMIT 500`);
  }

  async creditors(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, creditor_number AS "number", name FROM property.ap_creditor
        WHERE is_active ORDER BY name LIMIT 300`);
  }

  async contractsPicker(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, contract_number AS "number", title FROM property.procurement_contract
        ORDER BY contract_number DESC LIMIT 200`);
  }

  async leasePicker(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, reference, title, lessee_name AS "lesseeName", state
         FROM property.lease_agreement ORDER BY reference LIMIT 300`);
  }

  async plotPicker(council: string, q?: string) {
    return this.tenant.query<any>(council,
      `SELECT p.id,
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "reference",
              p.status, p.capacity, p.interment_count AS "intermentCount", cm.name AS "cemeteryName"
         FROM property.cemetery_plot p
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
        WHERE $1::text IS NULL
           OR concat_ws(' ', cm.code, s.code, p.row_ref, p.plot_number) ILIKE '%'||$1::text||'%'
        ORDER BY cm.name, s.code NULLS LAST, p.row_ref NULLS FIRST, p.plot_number
        LIMIT 100`, [txt(q)]);
  }

  /** The plots with coordinates, which is what the GIS module draws. */
  async plotMap(council: string, cemeteryId?: string) {
    return this.tenant.query<any>(council,
      `SELECT p.id, p.latitude, p.longitude, p.status, p.plot_type AS "plotType",
              concat_ws(' ', cm.code, s.code, NULLIF(p.row_ref,''), p.plot_number) AS "reference",
              p.interment_count AS "intermentCount", p.capacity
         FROM property.cemetery_plot p
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
        WHERE p.latitude IS NOT NULL AND p.longitude IS NOT NULL
          AND ($1::uuid IS NULL OR p.cemetery_id=$1::uuid)
        ORDER BY p.plot_number LIMIT 5000`, [cemeteryId || null]);
  }

  /* =========================================================================
   * 10. THE EXPORTS AND THE PRINTABLE RECORD
   * ===================================================================== */

  private csv(headers: string[], rows: any[][]) {
    const cell = (v: any) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [headers.map(cell).join(','), ...rows.map((r) => r.map(cell).join(','))].join('\r\n') + '\r\n';
  }

  async intermentRegisterCsv(council: string, q: any = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT i.reference, cm.name AS cemetery, s.name AS section, p.row_ref, p.plot_number,
              i.kind, i.deceased_name, i.date_of_death, i.age_at_death,
              i.date_of_interment, i.funeral_director, i.denomination,
              i.bdm_reference, i.exhumed_at
         FROM property.cemetery_interment i
         JOIN property.cemetery_plot p ON p.id=i.plot_id
         JOIN property.cemetery cm ON cm.id=p.cemetery_id
         LEFT JOIN property.cemetery_section s ON s.id=p.section_id
        WHERE ($1::uuid IS NULL OR p.cemetery_id=$1::uuid)
        ORDER BY i.date_of_interment NULLS LAST, i.reference`, [q.cemeteryId || null]);
    /* THE CAUSE OF DEATH IS NOT IN THE EXPORT. A spreadsheet leaves the
       council's control the moment it is saved, and the register the Act
       requires does not need it to be a register. */
    return this.csv(
      ['Reference', 'Cemetery', 'Section', 'Row', 'Plot', 'Kind', 'Deceased',
        'Date of death', 'Age', 'Date of interment', 'Funeral director',
        'Denomination', 'BDM reference', 'Exhumed'],
      rows.map((r: any) => [r.reference, r.cemetery, r.section, r.row_ref, r.plot_number,
        r.kind, r.deceased_name, r.date_of_death, r.age_at_death, r.date_of_interment,
        r.funeral_director, r.denomination, r.bdm_reference, r.exhumed_at]));
  }

  async leaseRegisterCsv(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT l.reference, l.kind, l.title, l.lessee_name, l.premises, l.permitted_use,
              l.is_community_land, l.start_date, l.end_date, l.state,
              COALESCE((SELECT sum(ch.amount * CASE ch.frequency
                 WHEN 'weekly' THEN 52 WHEN 'fortnightly' THEN 26 WHEN 'monthly' THEN 12
                 WHEN 'quarterly' THEN 4 WHEN 'half_yearly' THEN 2 WHEN 'annual' THEN 1
                 ELSE 0 END) FROM property.lease_charge ch
                WHERE ch.lease_id=l.id AND ch.is_active AND ch.superseded_by IS NULL), 0) AS annual
         FROM property.lease_agreement l ORDER BY l.reference`);
    return this.csv(
      ['Reference', 'Kind', 'Title', 'Lessee', 'Premises', 'Permitted use',
        'Community land', 'Start', 'End', 'State', 'Annualised charges'],
      rows.map((r: any) => [r.reference, r.kind, r.title, r.lessee_name, r.premises,
        r.permitted_use, r.is_community_land ? 'Yes' : 'No', r.start_date, r.end_date,
        r.state, round2(r.annual)]));
  }

  async legalRegisterCsv(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT reference, category, title, parties, executed_date, action_date,
              action_detail, expiry_date, state, version_no, original_held,
              physical_location, custodian
         FROM property.legal_document ORDER BY reference`);
    return this.csv(
      ['Reference', 'Category', 'Title', 'Parties', 'Executed', 'Action date',
        'Action', 'Expiry', 'State', 'Version', 'Original held', 'Original location', 'Custodian'],
      rows.map((r: any) => [r.reference, r.category, r.title, r.parties, r.executed_date,
        r.action_date, r.action_detail, r.expiry_date, r.state, r.version_no,
        r.original_held ? 'Yes' : 'No', r.physical_location, r.custodian]));
  }

  /* THE PLOT RECORD, PRINTED. What an officer hands across the counter to a
   * family: where the grave is, who holds the right, who is in it and what is
   * on the memorial. The cause of death is not on it, for the same reason it is
   * not in the export. */
  async plotPrint(council: string, id: string) {
    const p = await this.getPlot(council, id);
    const row = (k: string, v: any) => v == null || v === ''
      ? '' : `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
    const rights = p.rights.length
      ? `<h2>Right of burial</h2><table class="g"><tr><th>Reference</th><th>Holder</th><th>Granted</th><th>Expires</th><th>State</th></tr>${
        p.rights.map((r: any) => `<tr><td>${esc(r.reference)}</td><td>${esc(r.holderName)}</td><td>${esc(r.grantedDate || '')}</td><td>${esc(r.expiresOn || '')}</td><td>${esc(r.state)}</td></tr>`).join('')
      }</table>`
      : '<h2>Right of burial</h2><p>No right of burial has been granted over this plot.</p>';
    const interments = p.interments.length
      ? `<h2>Interments</h2><table class="g"><tr><th>Reference</th><th>Name</th><th>Date of death</th><th>Date of interment</th><th>Funeral director</th></tr>${
        p.interments.map((i: any) => `<tr><td>${esc(i.reference)}</td><td>${esc(i.deceasedName)}${i.exhumedAt ? ' (exhumed)' : ''}</td><td>${esc(i.dateOfDeath || '')}</td><td>${esc(i.dateOfInterment || '')}</td><td>${esc(i.funeralDirector || '')}</td></tr>`).join('')
      }</table>`
      : '<h2>Interments</h2><p>Nothing has been interred in this plot.</p>';
    const memorials = p.memorials.length
      ? `<h2>Memorials</h2>${p.memorials.map((m: any) =>
        `<p><strong>${esc(m.kind)}</strong>${m.installedDate ? `, installed ${esc(m.installedDate)}` : ''}${m.mason ? `, by ${esc(m.mason)}` : ''}${m.inscription ? `<br/>Inscription: ${esc(m.inscription)}` : ''}</p>`).join('')}`
      : '';
    return `<!doctype html><html><head><meta charset="utf-8"/>
<title>Plot ${esc(p.reference)}</title>
<style>
 body{font-family:Georgia,'Times New Roman',serif;margin:28px;color:#1a1a1a;}
 h1{font-size:20px;margin:0 0 2px;} h2{font-size:14px;margin:18px 0 6px;border-bottom:1px solid #999;padding-bottom:2px;}
 .sub{color:#555;font-size:12px;margin:0 0 14px;}
 table{border-collapse:collapse;font-size:12px;width:100%;}
 th{text-align:left;padding:3px 10px 3px 0;vertical-align:top;white-space:nowrap;}
 td{padding:3px 0;}
 table.g th,table.g td{border-bottom:1px solid #ddd;padding:4px 8px 4px 0;}
 .f{margin-top:22px;font-size:11px;color:#555;border-top:1px solid #999;padding-top:6px;}
</style></head><body>
<h1>Plot ${esc(p.reference)}</h1>
<p class="sub">${esc(p.cemeteryName)}${p.sectionName ? `, ${esc(p.sectionName)}` : ''}</p>
<table>
${row('Status', p.status)}
${row('Type', p.plotType)}
${row('Capacity', `${p.capacity}, with ${p.remaining} place(s) left`)}
${row('Section', p.sectionName)}
${row('Row', p.rowRef)}
${row('Plot number', p.plotNumber)}
${row('Position', p.latitude != null && p.longitude != null ? `${p.latitude}, ${p.longitude}` : null)}
${row('Not reservable because', p.isReservable ? null : p.unavailableReason || 'no reason recorded')}
</table>
${rights}
${interments}
${memorials}
<p class="f">Printed from the council's cemetery register. The register of interments is kept under the
Cemeteries and Crematoria Act 2013. Any cause of death recorded against an interment is not shown on this
record.${p.historicRegisterLocation ? ` Entries made before this register was computerised are held at ${esc(p.historicRegisterLocation)}.` : ''}</p>
</body></html>`;
  }

  /** The lease record, printed: the agreement, the rent schedule and what is owed. */
  async leasePrint(council: string, id: string) {
    const l = await this.getLease(council, id);
    const row = (k: string, v: any) => v == null || v === ''
      ? '' : `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
    const charges = l.charges.filter((ch: any) => !ch.supersededBy);
    return `<!doctype html><html><head><meta charset="utf-8"/>
<title>${esc(l.reference)}</title>
<style>
 body{font-family:Georgia,'Times New Roman',serif;margin:28px;color:#1a1a1a;}
 h1{font-size:20px;margin:0 0 2px;} h2{font-size:14px;margin:18px 0 6px;border-bottom:1px solid #999;padding-bottom:2px;}
 .sub{color:#555;font-size:12px;margin:0 0 14px;}
 table{border-collapse:collapse;font-size:12px;width:100%;}
 th{text-align:left;padding:3px 10px 3px 0;vertical-align:top;white-space:nowrap;}
 td{padding:3px 0;}
 table.g th,table.g td{border-bottom:1px solid #ddd;padding:4px 8px 4px 0;}
 .r{text-align:right;}
 .f{margin-top:22px;font-size:11px;color:#555;border-top:1px solid #999;padding-top:6px;}
</style></head><body>
<h1>${esc(l.reference)} ${esc(l.title)}</h1>
<p class="sub">${esc(l.kind === 'licence' ? 'Licence' : l.kind === 'permissive_occupancy' ? 'Permissive occupancy' : 'Lease')}, ${esc(l.state)}</p>
<table>
${row('Lessee', l.lesseeName)}
${row('Premises', l.premises)}
${row('Property', l.propertyAddress)}
${row('Permitted use', l.permittedUse)}
${row('Community land', l.isCommunityLand ? 'Yes' : 'No')}
${row('Public notice given', l.publicNoticeDate)}
${row("Minister's consent", l.ministerialConsentDate)}
${row('Term', `${l.startDate || 'not recorded'} to ${l.endDate || 'not recorded'}`)}
${row('Notice required', l.noticeDays ? `${l.noticeDays} days, so notice is due by ${l.noticeDueDate || 'a date that follows from the end date'}` : null)}
${row('Rent review', l.reviewKind === 'none' ? null : `${l.reviewKind}${l.reviewPercent ? ` at ${l.reviewPercent}%` : ''}${l.nextReviewDate ? `, next due ${l.nextReviewDate}` : ''}`)}
${row('Bond', l.bondAmount ? `${l.bondAmount}${l.bondHeld ? ', held' : ', not held'}` : null)}
${row('Annualised charges', l.annualRent)}
</table>
<h2>The charges in force</h2>
${charges.length ? `<table class="g"><tr><th>Charge</th><th>Description</th><th class="r">Amount</th><th>Frequency</th><th>From</th><th>Invoiced to</th></tr>${
  charges.map((ch: any) => `<tr><td>${esc(ch.chargeKind)}</td><td>${esc(ch.description || '')}</td><td class="r">${esc(round2(ch.amount))}</td><td>${esc(String(ch.frequency).replace('_', ' '))}</td><td>${esc(ch.effectiveFrom || '')}</td><td>${esc(ch.invoicedTo || 'nothing yet')}</td></tr>`).join('')
}</table>` : '<p>No charges have been set up, so nothing is being invoiced.</p>'}
${l.options.length ? `<h2>Options</h2><table class="g"><tr><th>Option</th><th>Years</th><th>Exercise by</th><th>State</th></tr>${
  l.options.map((o: any) => `<tr><td>${esc(o.optionNo)}</td><td>${esc(o.years || '')}</td><td>${esc(o.exerciseBy || '')}</td><td>${esc(o.state)}</td></tr>`).join('')
}</table>` : ''}
${l.obligations.length ? `<h2>Obligations</h2><table class="g"><tr><th>Obligation</th><th>Who</th><th>Due</th><th>Evidence</th><th>State</th></tr>${
  l.obligations.map((o: any) => `<tr><td>${esc(o.name)}</td><td>${esc(o.responsible)}</td><td>${esc(o.dueDate || '')}</td><td>${esc(o.evidenceReference || '')}${o.evidenceExpiry ? ` (expires ${esc(o.evidenceExpiry)})` : ''}</td><td>${o.satisfiedAt ? 'met' : o.overdue ? 'overdue' : 'outstanding'}</td></tr>`).join('')
}</table>` : ''}
${l.reviews.length ? `<h2>Rent reviews</h2><table class="g"><tr><th>Date</th><th>Kind</th><th class="r">From</th><th class="r">To</th><th class="r">Movement</th><th>Effective</th></tr>${
  l.reviews.map((r: any) => `<tr><td>${esc(r.reviewDate)}</td><td>${esc(r.kind)}</td><td class="r">${esc(round2(r.oldAmount))}</td><td class="r">${esc(round2(r.newAmount))}</td><td class="r">${r.percentApplied == null ? '' : `${esc(r.percentApplied)}%`}</td><td>${esc(r.effectiveFrom || '')}</td></tr>`).join('')
}</table>` : ''}
<p class="f">Printed from the council's register of leases and licences. The annualised figure is computed from
the charges in force and is not a stored total, so it cannot disagree with what is being invoiced.</p>
</body></html>`;
  }
}
