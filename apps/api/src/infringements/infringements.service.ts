import { PROFILES } from '../config/jurisdiction-profiles';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AgencyExchangeService } from '../exchange/agency-exchange.service';
import { hostedFrom } from '../payments/hosted';
import { TenantService } from '../database/tenant.service';
import { FeesService } from '../fees/fees.service';
import { GatewayService } from '../payments/gateway.service';
import { PaymentsService } from '../payments/payments.service';

/* =============================================================================
 * PENALTY NOTICES.
 *
 * The rules in this file are the reason the module exists. A table of notices
 * is a week's work; what takes the time is that a penalty notice is a legal
 * instrument with dates that run from its service, a statutory right of review,
 * an amount set by somebody else, and an enforcement path this product does not
 * walk. Each of those is a refusal somewhere below, with the reason in the
 * sentence the officer is shown.
 *
 * ---- THE ONES WORTH READING BEFORE CHANGING ANYTHING ----------------------
 *
 *   THE AMOUNT IS FROM THE OFFENCE DATE. Not today. A notice written in July
 *   for a June offence carries June's penalty, because that is the law and
 *   because the alternative is a notice that cannot be enforced.
 *
 *   SERVICE STARTS THE CLOCK. The due date is computed from the service date
 *   and not from the issue date, so a notice written on Friday and posted on
 *   Monday gives the person the days the Act gives them.
 *
 *   WITHDRAWAL IS NOT DELETION, and a paid notice cannot simply be withdrawn:
 *   the money has to go back, and the refusal says so rather than leaving a
 *   council holding a penalty it has withdrawn.
 *
 *   A REVIEW STOPS THE CLOCK. While a review is undecided nothing is referred
 *   for enforcement and no reminder goes out. A council that reminds somebody
 *   to pay a notice they have asked it to review has told them their request
 *   went nowhere.
 *
 *   NOTHING HERE ENFORCES. A referral is prepared and recorded. This product
 *   does not transmit to Revenue NSW, the same honest seam as Single Touch
 *   Payroll, and every screen that touches it says so.
 * ===========================================================================*/

const norm = (p?: string | null) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The Australian financial year a date falls in, as this product counts them. */
function financialYearOf(when: Date): { start: string; end: string; label: string } {
  const y = when.getUTCMonth() >= 6 ? when.getUTCFullYear() : when.getUTCFullYear() - 1;
  return { start: `${y}-07-01`, end: `${y + 1}-06-30`, label: `${y}/${String(y + 1).slice(2)}` };
}

@Injectable()
export class InfringementsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly fees: FeesService,
    private readonly gateway: GatewayService,
    private readonly payments: PaymentsService,
    private readonly exchange: AgencyExchangeService,
  ) {}

  /* ML-03: what the enforcement agency said about a referral sent to it. The
     agency's reference goes on the notice automatically when it accepts; a
     refusal is put on the notice's history with the agency's reason. */
  onModuleInit() {
    this.exchange.onOutcome('infringement', async (council, o) => {
      await this.tenant.withUser(council, null, async (c) => {
        if (o.status === 'accepted') {
          await c.query(`UPDATE property.infringement SET referral_reference = COALESCE($2, referral_reference), updated_at = now() WHERE id = $1`, [o.subjectId, o.reference]);
          await this.event(c, o.subjectId, 'note', `The enforcement agency accepted the referral${o.reference ? `, reference ${o.reference}` : ''}.`, null, null);
        } else {
          await this.event(c, o.subjectId, 'note', `The enforcement agency did not accept the referral: ${o.message || 'no reason given'}. It can be sent again from the notice, or under Administration, Integrations.`, null, null);
        }
      });
    });
  }

  // ===========================================================================
  // PAYING ONE BY CARD
  // ===========================================================================
  /**
   * Take a card payment on one notice.
   *
   * ---- NO SURCHARGE, AND THAT IS NOT AN OVERSIGHT ---------------------------
   * Every other card payment in this product can carry the council's card
   * surcharge. A penalty notice cannot. The amount payable is FIXED BY
   * REGULATION: a council that collected the penalty plus 0.6% has collected
   * more than the penalty, which it has no power to do, and the person has paid
   * a fine that is not the fine. So the amount authorised is the amount
   * outstanding, exactly, and there is no surcharge column to set.
   *
   * ---- PAID IN FULL, NOT IN PART -------------------------------------------
   * A part payment on a penalty notice is a council holding some of a fine and
   * still having to enforce the rest, and the resident has no way to know which.
   * The counter can take a part payment, because somebody is standing there and
   * can explain it. The app pays the whole thing.
   *
   * ---- THE DECLINE IS RECORDED -------------------------------------------
   * "My card was refused" is a thing a resident rings about, and an officer has
   * to be able to see that the attempt reached the bank. It is recorded as a
   * declined transaction and NOT posted to the ledger: no money moved. Both
   * outcomes go through PaymentsService, so there is one place that writes a
   * payment row and one place that posts a journal.
   */
  async takeCardPayment(council: string, userId: string | null, id: string, dto: any = {}) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT i.id, i.notice_number, i.status, i.customer_id, i.fee_charge_id,
              COALESCE(fc.balance, 0) AS balance, o.short_title
         FROM property.infringement i
         JOIN property.offence o ON o.id = i.offence_id
         LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
        WHERE i.id = $1`, [id]);
    if (!row) throw new NotFoundException('That penalty notice is not in the register.');
    if (['withdrawn', 'cautioned'].includes(row.status)) {
      throw new BadRequestException(`${row.notice_number} has been ${row.status === 'withdrawn' ? 'withdrawn' : 'dealt with by a caution'}, so there is nothing to pay.`);
    }
    if (row.status === 'court_elected') {
      throw new BadRequestException(`${row.notice_number} has been elected to a court, so it is no longer paid to the council.`);
    }
    const owing = Number(row.balance) || 0;
    if (!row.fee_charge_id || owing <= 0) throw new BadRequestException(`There is nothing left to pay on ${row.notice_number}.`);
    if (dto?.amount != null && dto.amount !== '' && Math.abs(Number(dto.amount) - owing) > 0.005) {
      throw new BadRequestException(`A penalty notice is paid in full. The amount outstanding is $${owing.toFixed(2)}.`);
    }
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');

    const auth = await this.gateway.authoriseCard(council, {
      gatewayCode: dto.gateway || dto.gatewayCode || undefined,
      amount: owing,
      cardNumber: pan, ...hosted, cvn: dto.cvn || dto.cardCvn,
      expiryMonth: dto.expiryMonth, expiryYear: dto.expiryYear,
      cardHolder: dto.cardHolder || null,
      crn: row.notice_number, reference: row.notice_number,
    });
    const common = {
      feeChargeId: row.fee_charge_id, amount: owing, method: 'card',
      customerId: dto.paidByCustomerId || row.customer_id || null,
      cardHolder: dto.cardHolder || null,
      moduleCode: 'infringements', sourceRecordId: row.id,
      regarding: `${row.notice_number} · ${row.short_title}`,
      paymentFor: `Penalty notice — ${row.notice_number}`,
      crn: row.notice_number,
      gatewayCode: auth.gatewayCode, cardType: auth.cardType, cardLast4: auth.cardLast4,
      responseCode: auth.responseCode, responseText: auth.responseText,
      notes: dto.notes || null,
    };
    if (!auth.approved) {
      await this.payments.takePayment(council, userId, { ...common, status: 'declined' });
      throw new BadRequestException(auth.responseText || 'The card was declined.');
    }
    const taken = await this.payments.takePayment(council, userId, {
      ...common, authCode: (auth as any).authCode || null, bankReceipt: (auth as any).bankReceipt || null,
    });
    /* The notice itself is NOT marked paid here. The charge is, and the database
       trigger `property.infringement_follows_charge` moves the notice with it —
       because a payment taken at the counter or by direct debit never comes
       through this method, and a notice that only knows it is paid when it was
       paid in the app is a notice the council goes on chasing. */
    return {
      ok: true, noticeNumber: row.notice_number, amount: owing,
      councilReceipt: (taken as any)?.councilReceipt || null,
      cardType: auth.cardType, cardLast4: auth.cardLast4,
    };
  }

  private trim(v: any): string | null {
    const t = String(v ?? '').trim();
    return t ? t : null;
  }

  // ===========================================================================
  // THE OFFENCE CATALOGUE
  // ===========================================================================
  async listOffences(council: string, q: { category?: string; activeOnly?: string } = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.category) { params.push(q.category); where.push(`o.category = $${params.length}`); }
    if (q.activeOnly === 'true') where.push('o.is_active');
    return this.tenant.query(council,
      `SELECT o.id, o.code, o.short_title AS "shortTitle", o.legislation, o.clause, o.category,
              o.demerit_points AS "demeritPoints", o.is_vehicle AS "isVehicle", o.guidance,
              o.is_active AS "isActive", o.seq,
              o.penalty_fee_id AS "penaltyFeeId", pf.name AS "penaltyFeeName",
              o.company_fee_id AS "companyFeeId", cf.name AS "companyFeeName"
         FROM property.offence o
         LEFT JOIN property.fee pf ON pf.id = o.penalty_fee_id
         LEFT JOIN property.fee cf ON cf.id = o.company_fee_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY o.seq, o.short_title`, params);
  }

  async saveOffence(council: string, userId: string | null, dto: any) {
    const code = this.trim(dto.code);
    const title = this.trim(dto.shortTitle);
    const legislation = this.trim(dto.legislation);
    if (!code) throw new BadRequestException('An offence needs a code. It goes on the notice and it is what the register is searched by.');
    if (!title) throw new BadRequestException('An offence needs a short title, which is the wording printed on the notice.');
    if (!legislation) throw new BadRequestException('Name the legislation. A penalty notice that does not say which Act it is issued under is not a valid notice.');
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `INSERT INTO property.offence
           (id, code, short_title, legislation, clause, category, penalty_fee_id, company_fee_id,
            demerit_points, is_vehicle, guidance, is_active, seq)
         VALUES (COALESCE($1, gen_random_uuid()), $2,$3,$4,$5,$6,$7,$8,$9,$10,$11,COALESCE($12,true),COALESCE($13,100))
         ON CONFLICT (id) DO UPDATE SET
           code=EXCLUDED.code, short_title=EXCLUDED.short_title, legislation=EXCLUDED.legislation,
           clause=EXCLUDED.clause, category=EXCLUDED.category, penalty_fee_id=EXCLUDED.penalty_fee_id,
           company_fee_id=EXCLUDED.company_fee_id, demerit_points=EXCLUDED.demerit_points,
           is_vehicle=EXCLUDED.is_vehicle, guidance=EXCLUDED.guidance, is_active=EXCLUDED.is_active,
           seq=EXCLUDED.seq, updated_at=now()
         RETURNING id`,
        [dto.id || null, code, title, legislation, this.trim(dto.clause), dto.category || 'other',
         dto.penaltyFeeId || null, dto.companyFeeId || null, Number(dto.demeritPoints) || 0,
         dto.isVehicle === true, this.trim(dto.guidance), dto.isActive, dto.seq]);
      return { id: r.rows[0].id };
    });
  }

  // ===========================================================================
  // WHAT A NOTICE WOULD COST, AND WHY THAT IS A QUESTION WITH A DATE IN IT
  // ===========================================================================
  /**
   * The penalty for one offence, for the financial year the OFFENCE happened
   * in, for a person or for a corporation.
   *
   * Quoted on its own because the officer is shown it before they commit, and
   * because an offence whose penalty has never been set must not quietly issue
   * a notice for nothing: a $0 penalty notice is unenforceable and nobody finds
   * out until it is challenged.
   */
  async quote(council: string, offenceId: string, offenceAt: string | Date, isCompany = false) {
    const [offence] = await this.tenant.query<any>(council,
      `SELECT o.id, o.code, o.short_title AS "shortTitle", o.is_vehicle AS "isVehicle",
              o.penalty_fee_id AS "penaltyFeeId", o.company_fee_id AS "companyFeeId"
         FROM property.offence o WHERE o.id = $1`, [offenceId]);
    if (!offence) throw new NotFoundException('That offence is not in this council’s catalogue.');
    const feeId = (isCompany && offence.companyFeeId) ? offence.companyFeeId : offence.penaltyFeeId;
    if (!feeId) {
      throw new BadRequestException(
        `"${offence.shortTitle}" has no penalty set against it, so a notice issued for it would be for $0 and could not be enforced. `
        + 'Set the penalty on the offence in Infringement Settings, from the current regulation, before issuing under it.');
    }
    const when = offenceAt instanceof Date ? offenceAt : new Date(offenceAt);
    if (isNaN(when.getTime())) throw new BadRequestException('Give the date and time of the offence.');
    const fy = financialYearOf(when);
    /* ---- THE OFFENCE'S OWN FINANCIAL YEAR, RESOLVED TO A ROW -------------
       Not today's. `property.fee_schedule` holds one row per fee per financial
       year, which is how this product already keeps "the figure that applies in
       this year", so the year is looked up from the date of the OFFENCE. A year
       the council has not opened is named rather than falling back to the
       nearest one: a penalty amount guessed from another year is the kind of
       error that is only ever found in court. */
    const [year] = await this.tenant.query<any>(council,
      `SELECT id, code, label FROM property.financial_year
        WHERE start_date <= $1::date AND end_date >= $1::date LIMIT 1`, [fy.start]);
    if (!year) {
      throw new BadRequestException(
        `This council has no financial year covering ${fy.label}, which is the year the offence falls in. `
        + 'A notice carries the amount that applied on the day of the offence, so that year has to exist in Fees and Charges before one can be issued for it.');
    }
    const [sched] = await this.tenant.query<any>(council,
      `SELECT fs.amount FROM property.fee_schedule fs
        WHERE fs.fee_id = $1 AND fs.financial_year_id = $2`, [feeId, year.id]);
    if (!sched || sched.amount == null) {
      throw new BadRequestException(
        `There is no penalty amount recorded for ${year.label} against "${offence.shortTitle}". `
        + 'A notice carries the amount that applied on the day of the offence, so the amount for that year has to be set before one can be issued for it.');
    }
    /* ---- AND THE FIGURE ITSELF COMES FROM THE FEES SERVICE ---------------
       `quoteFee` is what the charge will be raised from, so asking it here is
       what makes the amount ON THE NOTICE and the amount OF THE CHARGE one
       number out of one place. They were two: this method read
       `COALESCE(amount_inc_gst, amount)` off the schedule while `issue` raised
       the charge from `quoteFee`, which reads `amount` — and worse, `issue`
       passed the CURRENT financial year to both. So a notice written in July
       for a June offence said June's penalty on its face and asked the person
       for July's, which is the one defect this whole module exists to prevent,
       arriving by the back door. The smoke walk caught it: the drawer showed
       "$120.00 Penalty" above "$320.00 Outstanding". */
    const priced = await this.fees.quoteFee(council, feeId, 1, year.id);
    const amount = Number(priced.total) || 0;
    if (amount <= 0) {
      throw new BadRequestException(
        `The penalty recorded for ${year.label} against "${offence.shortTitle}" is $0. `
        + 'Set it from the current regulation before issuing a notice under it.');
    }
    return {
      offenceId: offence.id, code: offence.code, shortTitle: offence.shortTitle,
      isVehicle: offence.isVehicle, feeId, amount,
      financialYear: year.label, financialYearId: year.id, priced,
      isCompany: !!isCompany,
    };
  }

  // ===========================================================================
  // WRITING ONE DOWN
  // ===========================================================================
  /**
   * Create a notice in DRAFT.
   *
   * Draft is not ceremony. An officer at the kerb records what they saw and the
   * notice is not served on anybody until somebody says it is: that gap is
   * where a supervisor reads it, where a plate is matched to an owner, and
   * where a caution is issued instead. A product that issued on save would have
   * no room for any of it.
   */
  async create(council: string, userId: string | null, officerName: string | null, dto: any) {
    const offenceAt = this.trim(dto.offenceAt);
    if (!dto.offenceId) throw new BadRequestException('Choose the offence.');
    if (!offenceAt) throw new BadRequestException('Give the date and time of the offence. Every date on a penalty notice is counted from it.');
    const quote = await this.quote(council, dto.offenceId, offenceAt, dto.isCompany === true);
    const plate = this.trim(dto.plate);
    if (quote.isVehicle && !plate && !this.trim(dto.recipientName)) {
      throw new BadRequestException('A vehicle offence needs either the registration number or the person it is against.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('INFRINGEMENT_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.infringement
           (notice_number, offence_id, status, offence_at, location_text, property_id, street_id, parking_area_id,
            plate, plate_norm, plate_state, vehicle_make, vehicle_model,
            customer_id, recipient_name, recipient_address, is_company,
            officer_id, officer_name, parking_check_id, amount, notes)
         VALUES ($1,$2,'draft',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
         RETURNING id, notice_number AS "noticeNumber"`,
        [num, dto.offenceId, offenceAt, this.trim(dto.locationText), dto.propertyId || null,
         dto.streetId || null, dto.parkingAreaId || null,
         plate, plate ? norm(plate) : null, this.trim(dto.plateState), this.trim(dto.vehicleMake), this.trim(dto.vehicleModel),
         dto.customerId || null, this.trim(dto.recipientName), this.trim(dto.recipientAddress), dto.isCompany === true,
         userId, officerName, dto.parkingCheckId || null, quote.amount, this.trim(dto.notes)]);
      await this.event(c, r.rows[0].id, 'created',
        `Recorded by ${officerName || 'an officer'} for ${quote.shortTitle}, $${quote.amount.toFixed(2)} (${quote.financialYear}).`,
        userId, officerName);
      return { id: r.rows[0].id, noticeNumber: r.rows[0].noticeNumber, amount: quote.amount };
    });
  }

  /** Amend a notice that has not been served. */
  async amend(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(`SELECT * FROM property.infringement WHERE id=$1`, [id])).rows;
      if (!row) throw new NotFoundException('That penalty notice is not in the register.');
      if (row.status !== 'draft') {
        throw new ConflictException(
          `${row.notice_number} has already been issued, so its particulars cannot be edited. `
          + 'A notice served with the wrong particulars is withdrawn and a fresh one issued, which is what the register has to show.');
      }
      const plate = dto.plate !== undefined ? this.trim(dto.plate) : row.plate;
      await c.query(
        `UPDATE property.infringement SET
           offence_at = COALESCE($2, offence_at),
           location_text = COALESCE($3, location_text),
           plate = $4, plate_norm = $5, plate_state = COALESCE($6, plate_state),
           vehicle_make = COALESCE($7, vehicle_make), vehicle_model = COALESCE($8, vehicle_model),
           customer_id = COALESCE($9, customer_id),
           recipient_name = COALESCE($10, recipient_name),
           recipient_address = COALESCE($11, recipient_address),
           notes = COALESCE($12, notes), updated_at = now()
         WHERE id = $1`,
        [id, this.trim(dto.offenceAt), this.trim(dto.locationText), plate, plate ? norm(plate) : null,
         this.trim(dto.plateState), this.trim(dto.vehicleMake), this.trim(dto.vehicleModel),
         dto.customerId || null, this.trim(dto.recipientName), this.trim(dto.recipientAddress), this.trim(dto.notes)]);
      await this.event(c, id, 'amended', this.trim(dto.reason) || 'Particulars corrected before service.', userId, officerName);
      return { ok: true };
    });
  }

  // ===========================================================================
  // ISSUING AND SERVING
  // ===========================================================================
  /**
   * Issue the notice, and serve it in the same act when the officer served it
   * there and then (on the windscreen, or into the person's hand).
   *
   * THE MONEY IS RAISED HERE, as a fee charge against the offence's fee, which
   * is what gives a penalty notice receipting, part payment, a receipt number
   * and the resident's own payment screen without a second ledger for the
   * finance team to reconcile.
   */
  async issue(council: string, userId: string | null, officerName: string | null, id: string, dto: any = {}) {
    const method = this.trim(dto.serviceMethod);
    if (method && !['in_person', 'on_vehicle', 'post', 'email'].includes(method)) {
      throw new BadRequestException('Say how it was served: in person, on the vehicle, by post or by email.');
    }
    const settings = await this.settings(council);
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(
        `SELECT i.*, o.short_title, o.is_vehicle FROM property.infringement i
           JOIN property.offence o ON o.id = i.offence_id WHERE i.id=$1 FOR UPDATE`, [id])).rows;
      if (!row) throw new NotFoundException('That penalty notice is not in the register.');
      if (row.status !== 'draft') throw new ConflictException(`${row.notice_number} has already been issued.`);
      /* A NOTICE IS SERVED ON SOMEBODY. The one exception is a notice left on a
         vehicle, which is service under the Act and is why the method decides
         this rather than a blanket rule. */
      if (method !== 'on_vehicle' && !row.recipient_name && !row.customer_id) {
        throw new BadRequestException(
          'Name the person or company this notice is against before issuing it. '
          + 'A notice can be left on a vehicle without a name; any other service has to be on somebody.');
      }
      const quote = await this.quote(council, row.offence_id, row.offence_at, row.is_company);
      /* The charge carries the module and the notice id, so the money and the
         notice find each other from either end: the charges register shows what
         it was for, and the notice shows what has been paid. */
      /* THE OFFENCE'S YEAR AND THE OFFENCE'S QUOTE, both of them, and not
         today's. `currentYearId` and a fresh `quoteFee(feeId, 1)` were passed
         here, which raised the charge against the CURRENT year's figure while
         the notice carried the offence year's: the notice said one amount and
         the person was asked for another. Both now come off the single quote
         computed from the date of the offence. */
      const charge = await this.fees.raiseFeeOn(c, userId, {
        feeId: quote.feeId, quantity: 1, customerId: row.customer_id || undefined,
        moduleCode: 'infringements', sourceRecordId: id,
        regarding: `${row.notice_number} · ${row.short_title}`,
      }, quote.financialYearId, quote.priced);
      const servedAt = method ? (this.trim(dto.servedAt) || new Date().toISOString()) : null;
      const dueFrom = servedAt ? new Date(servedAt) : null;
      const due = dueFrom ? new Date(dueFrom.getTime() + settings.paymentDays * 86400000) : null;
      await c.query(
        `UPDATE property.infringement
            SET status = $2, issued_at = now(), served_at = $3, service_method = $4,
                due_date = $5, amount = $6, fee_charge_id = $7, updated_at = now()
          WHERE id = $1`,
        [id, servedAt ? 'served' : 'issued', servedAt, method, due ? due.toISOString().slice(0, 10) : null,
         quote.amount, charge.id]);
      await this.event(c, id, 'issued', `Issued for $${quote.amount.toFixed(2)}, charge ${charge.chargeNumber}.`, userId, officerName);
      if (servedAt) {
        await this.event(c, id, 'served',
          `Served ${this.serviceWords(method!)}. Payable by ${due!.toISOString().slice(0, 10)}.`, userId, officerName);
      }
      return {
        id, noticeNumber: row.notice_number, amount: quote.amount,
        chargeNumber: charge.chargeNumber, dueDate: due ? due.toISOString().slice(0, 10) : null,
      };
    });
  }

  private serviceWords(method: string): string {
    return method === 'on_vehicle' ? 'by attaching it to the vehicle'
      : method === 'in_person' ? 'in person'
      : method === 'post' ? 'by post' : 'by email';
  }

  /** Record service of a notice that was issued without it (printed and posted). */
  async serve(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const method = this.trim(dto.serviceMethod);
    if (!method || !['in_person', 'on_vehicle', 'post', 'email'].includes(method)) {
      throw new BadRequestException('Say how it was served: in person, on the vehicle, by post or by email.');
    }
    const settings = await this.settings(council);
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(`SELECT * FROM property.infringement WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!row) throw new NotFoundException('That penalty notice is not in the register.');
      if (row.status === 'draft') throw new ConflictException(`${row.notice_number} has not been issued yet.`);
      if (row.served_at) throw new ConflictException(`${row.notice_number} was already served on ${String(row.served_at).slice(0, 10)}.`);
      if (['withdrawn', 'cautioned', 'paid'].includes(row.status)) {
        throw new ConflictException(`${row.notice_number} is ${row.status} and is not served again.`);
      }
      const servedAt = this.trim(dto.servedAt) || new Date().toISOString();
      const due = new Date(new Date(servedAt).getTime() + settings.paymentDays * 86400000);
      await c.query(
        `UPDATE property.infringement SET status='served', served_at=$2, service_method=$3, due_date=$4, updated_at=now()
          WHERE id=$1`, [id, servedAt, method, due.toISOString().slice(0, 10)]);
      await this.event(c, id, 'served',
        `Served ${this.serviceWords(method)}. Payable by ${due.toISOString().slice(0, 10)}.`, userId, officerName);
      return { ok: true, dueDate: due.toISOString().slice(0, 10) };
    });
  }

  // ===========================================================================
  // THE WAYS IT ENDS
  // ===========================================================================
  /**
   * Withdraw it. The reason is required, and a paid notice is refused by name.
   *
   * Refusing the paid case is not pedantry: withdrawing a notice the council
   * has already banked leaves a person owed money by a council that no longer
   * has a record saying so. The refusal names the refund as the thing to do
   * first, which is the one path that ends with the person whole.
   */
  async withdraw(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const reason = this.trim(dto.reason);
    if (!reason) {
      throw new BadRequestException(
        'Say why it is being withdrawn. A withdrawal with no reason cannot be answered for, and the pattern of withdrawals is the first thing an auditor asks about.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(
        `SELECT i.*, COALESCE(fc.amount_paid,0) AS paid FROM property.infringement i
           LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
          WHERE i.id=$1 FOR UPDATE OF i`, [id])).rows;
      if (!row) throw new NotFoundException('That penalty notice is not in the register.');
      if (row.status === 'withdrawn') throw new ConflictException(`${row.notice_number} has already been withdrawn.`);
      if (Number(row.paid) > 0) {
        throw new ConflictException(
          `$${Number(row.paid).toFixed(2)} has been received on ${row.notice_number}. `
          + 'Refund it first, on the payment, and then withdraw the notice: withdrawing it now would leave the council holding money for a notice it says it never issued.');
      }
      await c.query(
        `UPDATE property.infringement
            SET status='withdrawn', withdrawn_at=now(), withdrawn_by=$2, withdrawal_reason=$3, updated_at=now()
          WHERE id=$1`, [id, userId, reason]);
      /* The charge goes with it. A withdrawn notice that leaves an outstanding
         charge behind is a debt the council is still chasing for a notice it
         has withdrawn, which is the same fault in the other direction. */
      if (row.fee_charge_id) {
        await c.query(
          `UPDATE property.fee_charge SET status='cancelled', balance=0, updated_at=now()
            WHERE id=$1 AND status <> 'paid'`, [row.fee_charge_id]);
      }
      await this.event(c, id, 'withdrawn', reason, userId, officerName);
      return { ok: true };
    });
  }

  /** A caution instead of a notice, where the council's policy allows one. */
  async caution(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const reason = this.trim(dto.reason);
    const settings = await this.settings(council);
    if (!settings.allowCaution) {
      throw new ConflictException('This council does not issue cautions in place of penalty notices. That is a setting in Infringement Settings.');
    }
    if (!reason) throw new BadRequestException('Say why a caution is being given instead. It is a decision the council has to be able to explain.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(
        `SELECT i.*, COALESCE(fc.amount_paid,0) AS paid FROM property.infringement i
           LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id WHERE i.id=$1 FOR UPDATE OF i`, [id])).rows;
      if (!row) throw new NotFoundException('That penalty notice is not in the register.');
      if (Number(row.paid) > 0) throw new ConflictException(`${row.notice_number} has been paid, so a caution would have to be a refund. Refund it and withdraw it instead.`);
      if (['withdrawn', 'cautioned'].includes(row.status)) throw new ConflictException(`${row.notice_number} is already ${row.status}.`);
      await c.query(`UPDATE property.infringement SET status='cautioned', cautioned_at=now(), updated_at=now() WHERE id=$1`, [id]);
      if (row.fee_charge_id) {
        await c.query(`UPDATE property.fee_charge SET status='cancelled', balance=0, updated_at=now() WHERE id=$1 AND status <> 'paid'`, [row.fee_charge_id]);
      }
      await this.event(c, id, 'cautioned', reason, userId, officerName);
      return { ok: true };
    });
  }

  /** The recipient has elected to have the matter dealt with by a court. */
  async electCourt(council: string, userId: string | null, officerName: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(`SELECT * FROM property.infringement WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!row) throw new NotFoundException('That penalty notice is not in the register.');
      if (['withdrawn', 'cautioned'].includes(row.status)) throw new ConflictException(`${row.notice_number} is ${row.status}.`);
      if (!row.served_at) throw new ConflictException(`${row.notice_number} has not been served, so there is nothing to elect against yet.`);
      await c.query(`UPDATE property.infringement SET status='court_elected', court_elected_at=now(), updated_at=now() WHERE id=$1`, [id]);
      await this.event(c, id, 'court_elected',
        this.trim(dto.detail) || 'The recipient elected to have the matter dealt with by a court.', userId, officerName);
      return { ok: true };
    });
  }

  // ===========================================================================
  // THE STATUTORY REVIEW
  // ===========================================================================
  async requestReview(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const ground = this.trim(dto.ground);
    const grounds = ['mistake_of_identity', 'offence_not_committed', 'exceptional_circumstances',
      'special_circumstances', 'notice_defective', 'caution_sought', 'other'];
    if (!ground || !grounds.includes(ground)) {
      throw new BadRequestException('Choose the ground the review is asked for on. They are the grounds the Fines Act names, and the council has to be able to count its decisions by them.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(`SELECT * FROM property.infringement WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!row) throw new NotFoundException('That penalty notice is not in the register.');
      if (['withdrawn', 'cautioned'].includes(row.status)) throw new ConflictException(`${row.notice_number} is ${row.status}, so there is nothing to review.`);
      const open = (await c.query(`SELECT id FROM property.infringement_review WHERE infringement_id=$1 AND decided_at IS NULL`, [id])).rows[0];
      if (open) throw new ConflictException(`A review of ${row.notice_number} is already open and undecided.`);
      const r = await c.query(
        `INSERT INTO property.infringement_review (infringement_id, requested_by, ground, submission)
         VALUES ($1,$2,$3,$4) RETURNING id`,
        [id, this.trim(dto.requestedBy) || row.recipient_name, ground, this.trim(dto.submission)]);
      /* THE CLOCK STOPS. While this is open nothing is referred and no reminder
         goes out, which is enforced where those two things are decided rather
         than by a screen remembering not to press a button. */
      await c.query(`UPDATE property.infringement SET status='under_review', updated_at=now() WHERE id=$1`, [id]);
      await this.event(c, id, 'review_requested', `Review requested on the ground of ${ground.replace(/_/g, ' ')}.`, userId, officerName);
      return { id: r.rows[0].id };
    });
  }

  async decideReview(council: string, userId: string | null, officerName: string | null, reviewId: string, dto: any) {
    const decision = this.trim(dto.decision);
    const reasons = this.trim(dto.reasons);
    if (!decision || !['confirmed', 'withdrawn', 'caution', 'extended'].includes(decision)) {
      throw new BadRequestException('Decide the review: confirm the notice, withdraw it, give a caution, or extend the time to pay.');
    }
    if (!reasons) {
      throw new BadRequestException('Give the reasons. They are sent to the person who asked, and a review decided without them is not a review.');
    }
    const settings = await this.settings(council);
    return this.tenant.withUser(council, userId, async (c) => {
      const [rev] = (await c.query(
        `SELECT r.*, i.notice_number, i.status AS notice_status, i.fee_charge_id, i.due_date,
                COALESCE(fc.amount_paid,0) AS paid
           FROM property.infringement_review r
           JOIN property.infringement i ON i.id = r.infringement_id
           LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
          WHERE r.id = $1 FOR UPDATE OF r`, [reviewId])).rows;
      if (!rev) throw new NotFoundException('That review is not in the register.');
      if (rev.decided_at) throw new ConflictException('That review has already been decided.');
      if (decision === 'withdrawn' && Number(rev.paid) > 0) {
        throw new ConflictException(
          `$${Number(rev.paid).toFixed(2)} has been received on ${rev.notice_number}. Refund it first, then decide the review as withdrawn.`);
      }
      await c.query(
        `UPDATE property.infringement_review SET decided_at=now(), decided_by=$2, decision=$3, reasons=$4, updated_at=now()
          WHERE id=$1`, [reviewId, userId, decision, reasons]);
      const id = rev.infringement_id;
      if (decision === 'withdrawn') {
        await c.query(
          `UPDATE property.infringement SET status='withdrawn', withdrawn_at=now(), withdrawn_by=$2,
                  withdrawal_reason=$3, updated_at=now() WHERE id=$1`,
          [id, userId, `Withdrawn on review: ${reasons}`]);
        if (rev.fee_charge_id) {
          await c.query(`UPDATE property.fee_charge SET status='cancelled', balance=0, updated_at=now() WHERE id=$1 AND status <> 'paid'`, [rev.fee_charge_id]);
        }
      } else if (decision === 'caution') {
        await c.query(`UPDATE property.infringement SET status='cautioned', cautioned_at=now(), updated_at=now() WHERE id=$1`, [id]);
        if (rev.fee_charge_id) {
          await c.query(`UPDATE property.fee_charge SET status='cancelled', balance=0, updated_at=now() WHERE id=$1 AND status <> 'paid'`, [rev.fee_charge_id]);
        }
      } else if (decision === 'extended') {
        /* An extension is a new due date, and the clock restarts from the
           decision rather than from the original service: the person has been
           waiting for this answer and the days they were given back are days
           from now. */
        const due = new Date(Date.now() + settings.paymentDays * 86400000).toISOString().slice(0, 10);
        await c.query(`UPDATE property.infringement SET status='served', due_date=$2, updated_at=now() WHERE id=$1`, [id, due]);
      } else {
        await c.query(`UPDATE property.infringement SET status = CASE WHEN served_at IS NULL THEN 'issued' ELSE 'served' END, updated_at=now() WHERE id=$1`, [id]);
      }
      await this.event(c, id, 'review_decided', `${decision}: ${reasons}`, userId, officerName);
      return { ok: true, decision };
    });
  }

  // ===========================================================================
  // NOMINATING THE DRIVER
  // ===========================================================================
  async nominate(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const name = this.trim(dto.nominatedName);
    if (!name) throw new BadRequestException('Name the person being nominated.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(`SELECT * FROM property.infringement WHERE id=$1`, [id])).rows;
      if (!row) throw new NotFoundException('That penalty notice is not in the register.');
      if (!row.plate) throw new ConflictException(`${row.notice_number} is not a vehicle offence, so there is no driver to nominate.`);
      const r = await c.query(
        `INSERT INTO property.infringement_nomination
           (infringement_id, nominated_name, nominated_address, licence_number, declaration_sighted)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [id, name, this.trim(dto.nominatedAddress), this.trim(dto.licenceNumber), dto.declarationSighted === true]);
      await this.event(c, id, 'nominated', `${name} nominated as the driver.`, userId, officerName);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Accept a nomination: withdraw this notice and issue a fresh one to the
   * person named, carrying the same offence and the same date, which is what
   * keeps the penalty the one that applied on the day.
   */
  async decideNomination(council: string, userId: string | null, officerName: string | null, nominationId: string, dto: any) {
    const outcome = this.trim(dto.outcome);
    if (!outcome || !['accepted', 'rejected'].includes(outcome)) throw new BadRequestException('Accept or reject the nomination.');
    const reason = this.trim(dto.reason);
    if (outcome === 'rejected' && !reason) throw new BadRequestException('Say why the nomination is rejected. The person is entitled to the reason.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [nom] = (await c.query(
        `SELECT n.*, i.notice_number, i.offence_id, i.offence_at, i.location_text, i.plate, i.plate_state,
                i.vehicle_make, i.vehicle_model, i.parking_area_id, i.property_id, i.street_id,
                COALESCE(fc.amount_paid,0) AS paid, i.fee_charge_id
           FROM property.infringement_nomination n
           JOIN property.infringement i ON i.id = n.infringement_id
           LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
          WHERE n.id=$1 FOR UPDATE OF n`, [nominationId])).rows;
      if (!nom) throw new NotFoundException('That nomination is not in the register.');
      if (nom.decided_at) throw new ConflictException('That nomination has already been decided.');
      await c.query(
        `UPDATE property.infringement_nomination SET outcome=$2, outcome_reason=$3, decided_at=now(), decided_by=$4, updated_at=now()
          WHERE id=$1`, [nominationId, outcome, reason, userId]);
      if (outcome === 'rejected') {
        await this.event(c, nom.infringement_id, 'note', `Nomination of ${nom.nominated_name} rejected: ${reason}`, userId, officerName);
        return { ok: true, outcome };
      }
      if (Number(nom.paid) > 0) {
        throw new ConflictException(
          `$${Number(nom.paid).toFixed(2)} has been received on ${nom.notice_number}. Refund it before accepting a nomination, because accepting one withdraws this notice.`);
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('INFRINGEMENT_NUMBER') AS v`)).rows[0].v;
      const fresh = await c.query(
        `INSERT INTO property.infringement
           (notice_number, offence_id, status, offence_at, location_text, property_id, street_id, parking_area_id,
            plate, plate_norm, plate_state, vehicle_make, vehicle_model,
            recipient_name, recipient_address, officer_id, officer_name, amount, notes)
         SELECT $1, i.offence_id, 'draft', i.offence_at, i.location_text, i.property_id, i.street_id, i.parking_area_id,
                i.plate, i.plate_norm, i.plate_state, i.vehicle_make, i.vehicle_model,
                $3, $4, $5, $6, i.amount, $7
           FROM property.infringement i WHERE i.id = $2
         RETURNING id, notice_number AS "noticeNumber"`,
        [num, nom.infringement_id, nom.nominated_name, nom.nominated_address, userId, officerName,
         `Issued following the nomination on ${nom.notice_number}.`]);
      await c.query(`UPDATE property.infringement_nomination SET replacement_id=$2 WHERE id=$1`, [nominationId, fresh.rows[0].id]);
      await c.query(
        `UPDATE property.infringement SET status='withdrawn', withdrawn_at=now(), withdrawn_by=$2,
                withdrawal_reason=$3, updated_at=now() WHERE id=$1`,
        [nom.infringement_id, userId, `Nomination accepted: ${nom.nominated_name} named as the driver on ${fresh.rows[0].noticeNumber}.`]);
      if (nom.fee_charge_id) {
        await c.query(`UPDATE property.fee_charge SET status='cancelled', balance=0, updated_at=now() WHERE id=$1 AND status <> 'paid'`, [nom.fee_charge_id]);
      }
      await this.event(c, nom.infringement_id, 'withdrawn', `Nomination accepted; ${fresh.rows[0].noticeNumber} issued to ${nom.nominated_name}.`, userId, officerName);
      await this.event(c, fresh.rows[0].id, 'created', `Raised from the nomination on ${nom.notice_number}.`, userId, officerName);
      return { ok: true, outcome, replacementId: fresh.rows[0].id, replacementNumber: fresh.rows[0].noticeNumber };
    });
  }

  // ===========================================================================
  // REMINDERS AND ENFORCEMENT
  // ===========================================================================
  /**
   * The notices that are overdue and have not been referred, with the reason
   * each one is or is not ready. Read-only: referring is a decision somebody
   * makes, one at a time or in a batch, and never a sweep that runs at night.
   */
  async enforcementDue(council: string) {
    const settings = await this.settings(council);
    return this.tenant.query(council,
      `SELECT i.id, i.notice_number AS "noticeNumber", i.status, i.due_date AS "dueDate",
              i.recipient_name AS "recipientName", i.plate, i.amount,
              COALESCE(fc.balance, i.amount) AS outstanding,
              o.short_title AS "offence",
              (current_date - i.due_date) AS "daysOverdue"
         FROM property.infringement i
         JOIN property.offence o ON o.id = i.offence_id
         LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
        WHERE i.status = 'served'
          AND i.due_date IS NOT NULL
          AND i.due_date < current_date - ($1::int)
          AND COALESCE(fc.balance, i.amount) > 0
        ORDER BY i.due_date`, [settings.referralDays]);
  }

  /**
   * Record that a notice has been referred for enforcement.
   *
   * THIS SENDS NOTHING. There is no connection from this product to Revenue
   * NSW: what is recorded is that a person referred it, with the reference the
   * agency gave back, so the council's own file says where the notice went. The
   * screen says the same thing in the same words.
   */
  async refer(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const reference = this.trim(dto.reference);
    const settings = await this.settings(council);
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(
        `SELECT i.*, COALESCE(fc.balance, i.amount) AS outstanding FROM property.infringement i
           LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id WHERE i.id=$1 FOR UPDATE OF i`, [id])).rows;
      if (!row) throw new NotFoundException('That penalty notice is not in the register.');
      if (row.status === 'under_review') {
        throw new ConflictException(`${row.notice_number} is under review. Nothing is referred while the council has been asked to look at it again.`);
      }
      if (row.status === 'court_elected') {
        throw new ConflictException(`${row.notice_number} has been elected to court, so enforcement is not the path it is on.`);
      }
      if (['withdrawn', 'cautioned', 'paid'].includes(row.status)) {
        throw new ConflictException(`${row.notice_number} is ${row.status} and is not referred.`);
      }
      if (!row.due_date) throw new ConflictException(`${row.notice_number} has not been served, so nothing is overdue on it yet.`);
      const overdueBy = Math.floor((Date.now() - new Date(row.due_date + 'T00:00:00').getTime()) / 86400000);
      if (overdueBy < settings.referralDays) {
        throw new ConflictException(
          `${row.notice_number} was due on ${row.due_date} and this council refers a notice ${settings.referralDays} day(s) after that. It is ${Math.max(0, overdueBy)} day(s) overdue.`);
      }
      if (Number(row.outstanding) <= 0) throw new ConflictException(`${row.notice_number} has been paid in full.`);
      /* ML-03: with the fines referral connection switched on, the referral
         is SENT, and the agency's reference arrives with its answer. Off, it is
         recorded as a person's act exactly as before, and says so. */
      const electronic = await this.exchange.isOn(council, 'fines_referral');
      await c.query(
        `UPDATE property.infringement SET status='referred', referred_at=now(), referral_reference=$2, updated_at=now()
          WHERE id=$1`, [id, reference]);
      await this.event(c, id, 'referred',
        electronic
          ? `Referred to ${settings.enforcementAgency} electronically${reference ? ` (${reference})` : ''}. The agency's reference is recorded here when it accepts.`
          : `Referred to ${settings.enforcementAgency}${reference ? ` (${reference})` : ''}. iConciergeCRM does not transmit: this records that a person made the referral.`,
        userId, officerName);
      return { ok: true, agency: settings.enforcementAgency, electronic, row };
    }).then(async (res: any) => {
      const row = res.row; delete res.row;
      if (!res.electronic) return res;
      const off = (await this.tenant.query<any>(council, `SELECT code, short_title, legislation, clause FROM property.offence WHERE id=$1`, [row.offence_id]))[0] || {};
      const q = await this.exchange.enqueue(council, userId, {
        channel: 'fines_referral', kind: 'referral', subjectType: 'infringement', subjectId: id, subjectLabel: row.notice_number, key: id,
        payload: {
          agency: settings.enforcementAgency, noticeNumber: row.notice_number,
          offence: { code: off.code || null, title: off.short_title || null, legislation: off.legislation || null, clause: off.clause || null },
          offenceAt: row.offence_at, location: row.location_text, issuedAt: row.issued_at, servedAt: row.served_at, serviceMethod: row.service_method,
          dueDate: row.due_date, penaltyAmount: Number(row.amount), outstanding: Number(row.outstanding),
          vehicle: row.plate ? { plate: row.plate, state: row.plate_state, make: row.vehicle_make, model: row.vehicle_model } : null,
          recipient: { name: row.recipient_name, address: row.recipient_address, isCompany: !!row.is_company },
          issuingOfficer: row.officer_name,
        },
      });
      return { ...res, messageId: q?.id || null };
    });
  }

  /**
   * The reminder sweep. Sends nothing itself: it returns who is due one and
   * marks them, so the reminder goes out through the one messaging path every
   * other notice in this product goes out through.
   */
  async remindersDue(council: string) {
    const settings = await this.settings(council);
    if (settings.reminderDays == null) return [];
    return this.tenant.query(council,
      `SELECT i.id, i.notice_number AS "noticeNumber", i.customer_id AS "customerId",
              i.recipient_name AS "recipientName", i.due_date AS "dueDate",
              COALESCE(fc.balance, i.amount) AS outstanding
         FROM property.infringement i
         LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
        WHERE i.status = 'served'
          AND i.reminder_sent_at IS NULL
          AND i.due_date IS NOT NULL
          AND i.due_date - ($1::int) <= current_date
          AND i.due_date >= current_date
          AND COALESCE(fc.balance, i.amount) > 0
        ORDER BY i.due_date`, [settings.reminderDays]);
  }

  async markReminded(council: string, userId: string | null, ids: string[]) {
    if (!ids?.length) return { sent: 0 };
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `UPDATE property.infringement SET reminder_sent_at = now(), updated_at = now()
          WHERE id = ANY($1::uuid[]) AND reminder_sent_at IS NULL AND status='served'
        RETURNING id`, [ids]);
      for (const row of r.rows) await this.event(c, row.id, 'reminded', 'A reminder was sent before the due date.', userId, null);
      return { sent: r.rowCount };
    });
  }

  // ===========================================================================
  // READING THE REGISTER
  // ===========================================================================
  async list(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.status) { params.push(q.status); where.push(`i.status = $${params.length}`); }
    if (q.category) { params.push(q.category); where.push(`o.category = $${params.length}`); }
    if (q.customerId) { params.push(q.customerId); where.push(`i.customer_id = $${params.length}`); }
    if (q.plate) { params.push(norm(q.plate)); where.push(`i.plate_norm = $${params.length}`); }
    if (q.q) {
      params.push(`%${String(q.q).trim()}%`);
      where.push(`(i.notice_number ILIKE $${params.length} OR i.recipient_name ILIKE $${params.length} OR i.location_text ILIKE $${params.length} OR i.plate ILIKE $${params.length})`);
    }
    if (q.overdue === 'true') where.push(`i.status='served' AND i.due_date < current_date AND COALESCE(fc.balance, i.amount) > 0`);
    return this.tenant.query(council,
      `SELECT i.id, i.notice_number AS "noticeNumber", i.status, i.offence_at AS "offenceAt",
              i.location_text AS "locationText", i.plate, i.plate_state AS "plateState",
              i.recipient_name AS "recipientName", i.is_company AS "isCompany",
              i.customer_id AS "customerId", i.amount, i.due_date AS "dueDate",
              i.served_at AS "servedAt", i.issued_at AS "issuedAt", i.officer_name AS "officerName",
              o.code AS "offenceCode", o.short_title AS "offence", o.category,
              COALESCE(fc.amount_paid, 0) AS paid,
              COALESCE(fc.balance, CASE WHEN i.status IN ('withdrawn','cautioned','draft') THEN 0 ELSE i.amount END) AS outstanding,
              fc.charge_number AS "chargeNumber"
         FROM property.infringement i
         JOIN property.offence o ON o.id = i.offence_id
         LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY i.offence_at DESC
        LIMIT 500`, params);
  }

  async get(council: string, id: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT i.*, o.code AS "offenceCode", o.short_title AS "offence", o.legislation, o.clause,
              o.category, o.demerit_points AS "demeritPoints",
              fc.charge_number AS "chargeNumber", COALESCE(fc.amount_paid,0) AS "amountPaid",
              COALESCE(fc.balance, CASE WHEN i.status IN ('withdrawn','cautioned','draft') THEN 0 ELSE i.amount END) AS outstanding,
              p.formatted_address AS "propertyAddress"
         FROM property.infringement i
         JOIN property.offence o ON o.id = i.offence_id
         LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
         LEFT JOIN property.property p ON p.id = i.property_id
        WHERE i.id = $1`, [id]);
    if (!row) throw new NotFoundException('That penalty notice is not in the register.');
    const events = await this.tenant.query(council,
      `SELECT kind, detail, happened_at AS "happenedAt", officer_name AS "officerName"
         FROM property.infringement_event WHERE infringement_id=$1 ORDER BY happened_at, created_at`, [id]);
    const reviews = await this.tenant.query(council,
      `SELECT id, requested_at AS "requestedAt", requested_by AS "requestedBy", ground, submission,
              decided_at AS "decidedAt", decision, reasons
         FROM property.infringement_review WHERE infringement_id=$1 ORDER BY requested_at`, [id]);
    const nominations = await this.tenant.query(council,
      `SELECT id, received_at AS "receivedAt", nominated_name AS "nominatedName",
              nominated_address AS "nominatedAddress", licence_number AS "licenceNumber",
              declaration_sighted AS "declarationSighted", outcome, outcome_reason AS "outcomeReason",
              replacement_id AS "replacementId"
         FROM property.infringement_nomination WHERE infringement_id=$1 ORDER BY received_at`, [id]);
    return {
      id: row.id, noticeNumber: row.notice_number, status: row.status,
      offenceId: row.offence_id, offenceCode: row.offenceCode, offence: row.offence,
      legislation: row.legislation, clause: row.clause, category: row.category,
      demeritPoints: row.demeritPoints,
      offenceAt: row.offence_at, locationText: row.location_text,
      propertyId: row.property_id, propertyAddress: row.propertyAddress,
      plate: row.plate, plateState: row.plate_state, vehicleMake: row.vehicle_make, vehicleModel: row.vehicle_model,
      customerId: row.customer_id, recipientName: row.recipient_name, recipientAddress: row.recipient_address,
      isCompany: row.is_company, officerName: row.officer_name,
      amount: Number(row.amount), amountPaid: Number(row.amountPaid), outstanding: Number(row.outstanding),
      chargeNumber: row.chargeNumber, feeChargeId: row.fee_charge_id,
      issuedAt: row.issued_at, servedAt: row.served_at, serviceMethod: row.service_method, dueDate: row.due_date,
      reminderSentAt: row.reminder_sent_at,
      withdrawnAt: row.withdrawn_at, withdrawalReason: row.withdrawal_reason,
      cautionedAt: row.cautioned_at, courtElectedAt: row.court_elected_at,
      referredAt: row.referred_at, referralReference: row.referral_reference,
      notes: row.notes, events, reviews, nominations,
    };
  }

  /** The dashboard: what is outstanding, what is overdue, what is waiting on us. */
  async summary(council: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT
         count(*) FILTER (WHERE i.status='draft')::int AS "draft",
         count(*) FILTER (WHERE i.status IN ('issued','served','final_demand','fer_registered'))::int AS "live",
         count(*) FILTER (WHERE i.status='under_review')::int AS "underReview",
         count(*) FILTER (WHERE i.status='court_elected')::int AS "courtElected",
         count(*) FILTER (WHERE i.status='referred')::int AS "referred",
         count(*) FILTER (WHERE i.status='withdrawn')::int AS "withdrawn",
         count(*) FILTER (WHERE i.status='served' AND i.due_date < current_date
                            AND COALESCE(fc.balance, i.amount) > 0)::int AS "overdue",
         COALESCE(sum(COALESCE(fc.balance,0)) FILTER (WHERE i.status IN ('issued','served','referred','final_demand','fer_registered')), 0) AS "outstanding",
         COALESCE(sum(COALESCE(fc.amount_paid,0)), 0) AS "received"
         FROM property.infringement i
         LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id`);
    const byCategory = await this.tenant.query(council,
      `SELECT o.category, count(*)::int AS n
         FROM property.infringement i JOIN property.offence o ON o.id=i.offence_id
        GROUP BY o.category ORDER BY n DESC`);
    /* THE WITHDRAWAL RATE IS ON THE DASHBOARD, deliberately. It is the figure a
       council is asked about and the one nobody volunteers. */
    const [rate] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status='withdrawn')::int AS w, count(*)::int AS n
         FROM property.infringement WHERE status <> 'draft'`);
    return {
      ...row,
      byCategory,
      withdrawalRate: rate.n ? Math.round((rate.w / rate.n) * 1000) / 10 : 0,
    };
  }

  // ===========================================================================
  // SETTINGS
  // ===========================================================================
  async settings(council: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT payment_days AS "paymentDays", reminder_days AS "reminderDays", referral_days AS "referralDays",
              enforcement_agency AS "enforcementAgency", review_wording AS "reviewWording",
              allow_caution AS "allowCaution"
         FROM property.infringement_settings WHERE id=1`);
    const out = row || { paymentDays: 28, reminderDays: 7, referralDays: 14, enforcementAgency: 'Revenue NSW', reviewWording: null, allowCaution: true };
    /* The state pack (13d): 'Revenue NSW' is the shipped default, so a council
       in another state that has not typed its own agency is given its state's,
       and told where it came from. One it typed itself is left alone. */
    if (out.enforcementAgency === 'Revenue NSW') {
      const [st] = await this.tenant.query<any>(council, `SELECT property.council_state_code() AS s`).catch(() => [] as any[]);
      const p = PROFILES[String(st?.s || '').toUpperCase()];
      if (p && p.state !== 'NSW' && p.hasCouncils) return { ...out, enforcementAgency: p.fines.agency, agencyFromStatePack: true };
    }
    return out;
  }

  async saveSettings(council: string, userId: string | null, dto: any) {
    const days = Number(dto.paymentDays);
    if (dto.paymentDays !== undefined && (!Number.isFinite(days) || days < 28)) {
      throw new BadRequestException(
        'The time to pay cannot be shorter than the 28 days the Fines Act gives. A council may give longer and may not give less.');
    }
    /* REMINDERS ARE THE ONE SETTING WHERE "NOT GIVEN" AND "SET TO NOTHING" ARE
       DIFFERENT ANSWERS, because NULL is itself a meaning here: it is how a
       council says it sends no reminder at all. COALESCE cannot express that,
       so the first version of this wrote `reminder_days = $2` outright — and a
       screen that saved any other field without sending this one turned the
       council's reminders off, silently, for every notice it had on issue.
       Whether the key was SENT is therefore a parameter of its own. */
    const touchReminder = dto.reminderDays !== undefined;
    const reminderDays = dto.reminderDays === null || dto.reminderDays === '' ? null : dto.reminderDays;
    return this.tenant.withUser(council, userId, async (c) => {
      /* RETURNING, AND NOT A SECOND READ. This ended `return this.settings(council)`,
         which opens its OWN connection — so it read the row from outside this
         transaction, before the commit, and the save answered with the values as
         they were a moment before it. The screen set "this council does not
         issue cautions", was handed back `allowCaution: true`, and drew the tick
         again; the setting had in fact saved, which is the worst version of this
         because the next person to look would have found it right. Read it back
         on the connection that wrote it. */
      const r = await c.query(
        `UPDATE property.infringement_settings SET
           payment_days = COALESCE($1, payment_days),
           reminder_days = CASE WHEN $7::boolean THEN $2::int ELSE reminder_days END,
           referral_days = COALESCE($3, referral_days),
           enforcement_agency = COALESCE($4, enforcement_agency),
           review_wording = COALESCE($5, review_wording),
           allow_caution = COALESCE($6, allow_caution),
           updated_at = now()
         WHERE id = 1
         RETURNING payment_days AS "paymentDays", reminder_days AS "reminderDays",
                   referral_days AS "referralDays", enforcement_agency AS "enforcementAgency",
                   review_wording AS "reviewWording", allow_caution AS "allowCaution"`,
        [dto.paymentDays ?? null, reminderDays,
         dto.referralDays ?? null, this.trim(dto.enforcementAgency), this.trim(dto.reviewWording),
         dto.allowCaution === undefined ? null : dto.allowCaution === true, touchReminder]);
      if (!r.rows[0]) throw new NotFoundException('This council has no infringement settings row to save against.');
      return r.rows[0];
    });
  }

  // ===========================================================================
  private async event(c: any, id: string, kind: string, detail: string | null, userId: string | null, officerName: string | null) {
    await c.query(
      `INSERT INTO property.infringement_event (infringement_id, kind, detail, officer_id, officer_name)
       VALUES ($1,$2,$3,$4,$5)`, [id, kind, detail, userId, officerName]);
  }
}
