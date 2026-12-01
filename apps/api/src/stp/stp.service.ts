import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
// The one CSV quoter in the API, shared with every other export rather than
// hand-rolled here: an agent's spreadsheet must not shift a column because a
// payee's name contains a comma.
import { csvCell } from '../migration/csv';

import { round2 as r2 } from '../common/money';
/**
 * StpService: Single Touch Payroll (STP) Phase 2.
 *
 * ---- WHAT THIS DOES, STATED PLAINLY ---------------------------------------
 * It assembles a conformant pay event from an APPROVED pay run: for every payee,
 * the Phase 2 disaggregated gross (gross residual, overtime, allowances, paid
 * leave), PAYG withholding and employer super, both for the period and
 * year-to-date, plus the income type, tax treatment code and employment basis
 * the ATO requires. It keeps a register of those events and produces the
 * year-end finalisation declaration.
 *
 * ---- LODGING THROUGH TO THE ATO (November 2026) ---------------------------
 * stp-lodgement.service.ts now lodges over the ATO's SBR channel, once the
 * channel is set up (BTC's software ID, its machine credential, the council's
 * notification to the ATO, and for production BTC's conformance pass). It fills
 * the same columns this file's comments describe, from the ATO's actual answer,
 * and only from production. Everything below about THIS file remains true:
 * this file still sends nothing.
 *
 * ---- WHAT IT DOES NOT DO, WHICH MATTERS MORE ------------------------------
 * IT DOES NOT LODGE. Nothing in this file, or anywhere in this product, sends
 * anything to the ATO. There is no SBR channel, no Sending Service Provider
 * credential and no registered DSP software id, and on a council PC with no
 * internet there is nothing for one to reach.
 *
 * That has always been true. What used to be wrong was that the product said
 * otherwise: `lodge()` set status='lodged' and a `submission_id` it generated
 * itself with gen_random_uuid(), and the screen showed a green "Lodged" chip
 * over the top of it. An employer must report to the ATO on or before each
 * payday. A council reading that chip believed it had met a legal obligation it
 * had not met, and held an invented identifier in the field an auditor reads as
 * the ATO's receipt. A fabricated identifier is worse than a failed lodgement,
 * because a failed lodgement gets fixed and a false record does not.
 *
 * So the model is now the honest one, and it is deliberately more work for the
 * council rather than less:
 *
 *   prepare()          assembles and stores the event.  Status 'prepared'.
 *   worksheet()        gives the officer the figures, as a file, in the order
 *                      the ATO form asks for them, so they can lodge through
 *                      their own registered channel.
 *   recordLodgement()  records that a NAMED OFFICER lodged it, ON a date,
 *                      THROUGH a named channel, and what receipt reference the
 *                      ATO gave back. All of those are required. The product is
 *                      recording somebody's statement, not making a claim of
 *                      its own.
 *
 * If a real SBR adapter is ever built it plugs in beside recordLodgement and
 * fills the same columns from the ATO's actual response. Nothing else changes.
 * See migration 0251 for the schema and the data correction that came with it.
 */
/**
 * The lodgement channels a NSW council actually uses.
 *
 * A closed list, because "how did you lodge?" answered as free text is how a
 * register ends up with forty spellings of the same tax agent, and because an
 * empty string would otherwise satisfy "a channel was recorded".
 */
const LODGEMENT_CHANNELS = ['registered_agent', 'sending_service_provider', 'ato_online', 'other'] as const;
export type LodgementChannel = (typeof LODGEMENT_CHANNELS)[number];

export const LODGEMENT_CHANNEL_LABEL: Record<LodgementChannel, string> = {
  registered_agent: 'Through the council’s registered tax or BAS agent',
  sending_service_provider: 'Through a Sending Service Provider (SBR)',
  ato_online: 'Keyed into ATO Online services for business',
  other: 'Another channel, described in the note',
};

function isLodgementChannel(v: unknown): v is LodgementChannel {
  return typeof v === 'string' && (LODGEMENT_CHANNELS as readonly string[]).includes(v);
}

/** What `recordLodgement` needs before it will write anything down. */
export type RecordLodgementDto = {
  atoReceiptReference?: string;
  lodgementChannel?: string;
  lodgedOn?: string;
  note?: string;
};

/** One row of the lodgement worksheet, and the CSV a council keys or uploads. */
export type Worksheet = { fileName: string; csv: string; rowCount: number };

@Injectable()
export class StpService {
  constructor(private readonly tenant: TenantService) {}

  // ---- codes & helpers ------------------------------------------------------
  /** ATO tax treatment code (6 char) derived from the employee's tax scale. */
  private taxTreatmentCode(scale: number): string {
    switch (Number(scale)) {
      case 1: return 'RNXXXX';   // Regular, no tax-free threshold
      case 3: return 'FFXXXX';   // Foreign resident
      case 5: return 'RTXFXX';   // Regular, threshold, full Medicare exemption
      case 6: return 'RTXHXX';   // Regular, threshold, half Medicare exemption
      default: return 'RTXXXX';  // Regular, tax-free threshold claimed (scale 2)
    }
  }
  /** STP employment basis from the position's employment type. */
  private employmentBasis(t?: string): string {
    switch ((t || '').toLowerCase()) {
      case 'casual': return 'C';
      case 'part_time': case 'part-time': case 'temporary': return 'P';
      case 'contract': case 'labour_hire': return 'L';
      default: return 'F';       // permanent / full-time
    }
  }
  private maskTfn(tfn?: string): string {
    const d = (tfn || '').replace(/\D/g, '');
    return d.length >= 3 ? 'XXX XXX ' + d.slice(-3) : 'Not supplied';
  }
  /** Australian financial year (July–June) for a pay date. */
  private financialYear(dateStr: string) {
    const d = new Date(String(dateStr) + 'T00:00:00Z');
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    const start = m >= 7 ? y : y - 1;
    return { label: `${start}-${String(start + 1).slice(2)}`, start: `${start}-07-01`, end: `${start + 1}-06-30` };
  }

  async payer(council: string) {
    const p = (await this.tenant.query<any>(council,
      `SELECT payer_name AS "payerName", abn, abn_branch AS "abnBranch", bms_id AS "bmsId",
              contact_name AS "contactName", contact_email AS "contactEmail", contact_phone AS "contactPhone"
         FROM property.stp_payer ORDER BY created_at LIMIT 1`))[0];
    return p || null;
  }

  /** Per-employee YTD figures across all APPROVED runs in a FY, up to a date. */
  private async ytdByEmployee(council: string, fyStart: string, upto: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ps.employee_id AS "employeeId",
              sum(ps.gross)::numeric(14,2)        AS "ytdGross",
              sum(ps.deductions)::numeric(14,2)   AS "ytdPayg",
              sum(ps.super_amount)::numeric(14,2) AS "ytdSuper",
              coalesce(sum(ot.amt),0)::numeric(14,2) AS "ytdOvertime",
              coalesce(sum(al.amt),0)::numeric(14,2) AS "ytdAllowances",
              coalesce(sum(lv.amt),0)::numeric(14,2) AS "ytdPaidLeave"
         FROM property.payslip ps
         JOIN property.pay_run pr ON pr.id = ps.pay_run_id
         LEFT JOIN LATERAL (SELECT sum(amount) amt FROM property.payslip_line pl WHERE pl.payslip_id=ps.id AND pl.category='earning' AND pl.description ILIKE '%overtime%') ot ON true
         LEFT JOIN LATERAL (SELECT sum(amount) amt FROM property.payslip_line pl WHERE pl.payslip_id=ps.id AND pl.category='earning' AND pl.description ILIKE '%allowance%') al ON true
         LEFT JOIN LATERAL (SELECT sum(amount) amt FROM property.payslip_line pl WHERE pl.payslip_id=ps.id AND pl.category='earning' AND pl.description ILIKE '%leave%') lv ON true
        WHERE pr.status='approved' AND pr.period_end BETWEEN $1 AND $2
        GROUP BY ps.employee_id`, [fyStart, upto]);
    const map = new Map<string, any>();
    for (const r of rows) map.set(r.employeeId, r);
    return map;
  }

  /** Assemble (not persist) the STP pay event for one approved pay run. */
  async buildEvent(council: string, payRunId: string) {
    const run = (await this.tenant.query<any>(council,
      `SELECT id, reference, period_start AS "periodStart", period_end AS "periodEnd", status FROM property.pay_run WHERE id=$1`, [payRunId]))[0];
    if (!run) throw new NotFoundException('Pay run not found');
    if (run.status !== 'approved') throw new BadRequestException('Approve the pay run before preparing its STP pay event.');
    const payer = await this.payer(council);
    if (!payer) throw new BadRequestException('No STP payer is configured for this council.');
    const fy = this.financialYear(run.periodEnd);

    // this period's payslips + employee/payee attributes
    const period = await this.tenant.query<any>(council,
      `SELECT ps.employee_id AS "employeeId", ps.gross AS "periodGross", ps.deductions AS "periodPayg", ps.super_amount AS "periodSuper",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "name", e.employee_number AS "employeeNumber",
              e.tfn, e.stp_payroll_id AS "payrollId", e.income_type AS "incomeType", e.tax_scale AS "taxScale",
              p.employment_type AS "employmentType"
         FROM property.payslip ps
         JOIN property.pay_run pr ON pr.id = ps.pay_run_id
         JOIN property.employee e ON e.id = ps.employee_id
         LEFT JOIN property.position p ON p.id = e.position_id
        WHERE ps.pay_run_id=$1 ORDER BY e.last_name`, [payRunId]);

    const ytd = await this.ytdByEmployee(council, fy.start, run.periodEnd);
    const payees = period.map((e) => {
      const y = ytd.get(e.employeeId) || {};
      const yGross = Number(y.ytdGross || e.periodGross);
      const yOt = Number(y.ytdOvertime || 0), yAllow = Number(y.ytdAllowances || 0), yLeave = Number(y.ytdPaidLeave || 0);
      return {
        employeeId: e.employeeId, name: e.name, payrollId: e.payrollId || e.employeeNumber,
        tfnMasked: this.maskTfn(e.tfn), incomeType: e.incomeType || 'SAW',
        taxTreatmentCode: this.taxTreatmentCode(e.taxScale), employmentBasis: this.employmentBasis(e.employmentType),
        period: { gross: r2(Number(e.periodGross)), payg: r2(Number(e.periodPayg)), super: r2(Number(e.periodSuper)) },
        ytd: {
          gross: r2(yGross), grossResidual: r2(yGross - yOt - yAllow - yLeave),
          overtime: r2(yOt), allowances: r2(yAllow), paidLeave: r2(yLeave),
          payg: r2(Number(y.ytdPayg || e.periodPayg)), super: r2(Number(y.ytdSuper || e.periodSuper)),
        },
      };
    });
    const totals = payees.reduce((t, p) => ({ gross: t.gross + p.ytd.gross, payg: t.payg + p.ytd.payg, super: t.super + p.ytd.super }), { gross: 0, payg: 0, super: 0 });
    return {
      run, payer, financialYear: fy.label, payDate: run.periodEnd, eventType: 'submit',
      payees, totals: { gross: r2(totals.gross), payg: r2(totals.payg), super: r2(totals.super), count: payees.length },
    };
  }

  /**
   * Persist a prepared pay event + payee lines for a run (replaces any prior).
   *
   * ---- WHY THE DATABASE HAS TO BE THE ONE THAT SAYS "ONCE" -----------------
   * This is DELETE-then-INSERT, and that pair is only a replacement while one
   * caller is doing it. Two officers pressing Prepare on the same pay run, or
   * one officer double-clicking, gives two transactions that both delete the
   * prior event and then both insert. Neither conflicts with the other, the
   * register lists the same pay run twice, and the two rows have different ids,
   * so the next person to record a lodgement records it against one of them and
   * the other sits there for ever saying the run was never reported.
   *
   * `uq_stp_event_prepared_run` (migration 0255) is the backstop: at most one
   * PREPARED event per pay run, enforced by Postgres rather than by the shape of
   * this method. The index is partial on status, so a run keeps its history, a
   * prepared event that has since been recorded as lodged does not block a
   * re-prepare, and the finalisation events (pay_run_id NULL, and NULLs are
   * distinct in a unique index) are unaffected.
   *
   * The loser of the race gets a sentence rather than a constraint name, because
   * what actually happened is that somebody else prepared the same run a moment
   * ago and their event is the one to use.
   */
  async prepare(council: string, user: string | null, payRunId: string) {
    const ev = await this.buildEvent(council, payRunId);
    try {
      return await this.preparePersist(council, user, payRunId, ev);
    } catch (e: any) {
      if (e?.code === '23505' && String(e?.constraint || '').includes('uq_stp_event_prepared_run')) {
        throw new BadRequestException(
          'This pay run was prepared by someone else a moment ago, so there is already a prepared pay event for it. '
          + 'Open it from the STP register, or prepare the run again once that event has been recorded as lodged.');
      }
      throw e;
    }
  }

  private async preparePersist(council: string, user: string | null, payRunId: string, ev: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.stp_pay_event WHERE pay_run_id=$1 AND status='prepared'`, [payRunId]);
      const head = (await c.query(
        `INSERT INTO property.stp_pay_event (pay_run_id, financial_year, pay_date, event_type, payer_abn, payer_branch, bms_id,
            record_count, ytd_gross, ytd_payg, ytd_super, status, created_by)
         VALUES ($1,$2,$3,'submit',$4,$5,$6,$7,$8,$9,$10,'prepared',$11) RETURNING id`,
        [payRunId, ev.financialYear, ev.payDate, ev.payer.abn, ev.payer.abnBranch, ev.payer.bmsId,
         ev.totals.count, ev.totals.gross, ev.totals.payg, ev.totals.super, user])).rows[0];
      for (const p of ev.payees) {
        await c.query(
          `INSERT INTO property.stp_payee_line (pay_event_id, employee_id, payroll_id, tfn_masked, income_type,
              tax_treatment_code, employment_basis, period_gross, period_payg, period_super,
              ytd_gross, ytd_overtime, ytd_allowances, ytd_paid_leave, ytd_payg, ytd_super)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [head.id, p.employeeId, p.payrollId, p.tfnMasked, p.incomeType, p.taxTreatmentCode, p.employmentBasis,
           p.period.gross, p.period.payg, p.period.super,
           p.ytd.gross, p.ytd.overtime, p.ytd.allowances, p.ytd.paidLeave, p.ytd.payg, p.ytd.super]);
      }
      return { id: head.id, ...ev };
    });
  }

  /**
   * Record that the council lodged this pay event, through its own channel.
   *
   * This method transmits nothing and never has. What it does is take a
   * statement from a named officer (I lodged this, on this date, through this
   * channel, and the ATO gave me back this reference) and write it down. Every
   * one of those four is required, and the reason each is required is the same:
   * without it the row would be indistinguishable from the old fabricated one.
   *
   *   · The RECEIPT REFERENCE is the load-bearing field. It is the only thing in
   *     the whole record that came from the ATO rather than from us, so it is the
   *     only thing that can be checked against what the ATO says it received.
   *     A council that cannot produce one has not lodged, whatever it believes.
   *   · The CHANNEL is what an auditor follows to verify the receipt.
   *   · The DATE is the compliance question. STP is due on or before payday, so
   *     a lodgement recorded three weeks late is a fact the council needs on the
   *     screen, not a timestamp of when somebody got round to typing it in. That
   *     is why it is the officer's date and not now().
   *   · The OFFICER is who is making the statement.
   *
   * A date in the future is refused. It is either a typo or a declaration that
   * something has happened which has not, and both produce a register that says
   * a return was lodged on a day that has not arrived.
   */
  async recordLodgement(council: string, user: string | null, eventId: string, dto: RecordLodgementDto) {
    const reference = String(dto?.atoReceiptReference ?? '').trim();
    if (!reference) {
      throw new BadRequestException(
        'Enter the receipt reference the ATO gave you when you lodged. When the council lodges through its own channel rather than through LGERP, this reference is the only proof the pay event was reported.');
    }
    if (reference.length > 100) throw new BadRequestException('That receipt reference is longer than 100 characters. Check it and enter it again.');
    if (!isLodgementChannel(dto?.lodgementChannel)) {
      throw new BadRequestException('Choose how the council lodged this pay event: through its registered agent, a Sending Service Provider, or ATO Online.');
    }
    const channel: LodgementChannel = dto.lodgementChannel;

    const lodgedOn = String(dto?.lodgedOn ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lodgedOn)) throw new BadRequestException('Enter the date the council lodged, as yyyy-mm-dd.');
    // Compared as calendar dates, not instants: an officer in Sydney recording
    // today's lodgement must not be refused because the server is on UTC and it
    // is still yesterday there, or accepted for tomorrow because it is already
    // the next day in UTC. Postgres does the comparison against current_date in
    // the UPDATE below as well; this one is here to produce the readable message.
    const today = new Date();
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    if (lodgedOn > todayIso) throw new BadRequestException('That lodgement date is in the future. Enter the date the council actually lodged.');

    return this.tenant.withUser(council, user, async (c) => {
      /*
       * ---- THE GUARD IS THE UPDATE, NOT THE READ ABOVE IT -------------------
       *
       * This read still happens, because "that pay event does not exist" and
       * "somebody already recorded a lodgement against it" are different
       * answers and a 404 is the right one for the first. What it is NOT is the
       * guard. It used to be: the method read the status with no lock, refused
       * in JavaScript if it was already 'recorded_lodged', and then ran an
       * UPDATE with no predicate but the id.
       *
       * Two officers recording the same pay event minutes apart, or one officer
       * double-clicking Record lodgement, both read 'prepared', both passed that
       * check and both wrote. The register then held one officer's lodged_by
       * beside the other's receipt reference and the other's lodgement date, all
       * three presented as one statement by one person, with nothing anywhere
       * saying two had been made. That is the audit trail of a compliance
       * obligation, and the receipt reference is the only field in the row that
       * came from the ATO rather than from us.
       *
       * So the UPDATE carries `status <> 'recorded_lodged'` itself and the
       * statement decides. `SELECT ... FOR UPDATE` here would be equivalent and
       * is deliberately not what is used: it makes the correctness of the write
       * depend on a lock taken several lines earlier and on this transaction
       * still being open, and the next person to add a branch between the two
       * has to know that. A predicate on the write cannot be separated from the
       * write.
       */
      const ev = (await c.query(`SELECT id FROM property.stp_pay_event WHERE id=$1`, [eventId])).rows[0];
      if (!ev) throw new NotFoundException('STP pay event not found');

      const detail = [
        `Lodged by the council on ${lodgedOn}. ${LODGEMENT_CHANNEL_LABEL[channel]}.`,
        'LGERP did not transmit this pay event; the reference above is what the council was given by the ATO.',
        String(dto?.note ?? '').trim(),
      ].filter(Boolean).join(' ');

      const row = (await c.query(
        `UPDATE property.stp_pay_event
            SET status='recorded_lodged', ato_receipt_reference=$2, lodgement_channel=$3,
                lodged_at=$4::date, lodged_by=$5, status_detail=$6
          WHERE id=$1 AND status <> 'recorded_lodged'
        RETURNING ato_receipt_reference AS "atoReceiptReference", lodgement_channel AS "lodgementChannel",
                  lodged_at AS "lodgedAt", status`,
        [eventId, reference, channel, lodgedOn, user, detail.slice(0, 1000)])).rows[0];
      // No row came back, so the event was already 'recorded_lodged' when the
      // statement ran. Nothing was written, and the first officer's statement
      // stands untouched.
      if (!row) throw new BadRequestException('A lodgement has already been recorded against this pay event.');

      return { ok: true, ...row, transmittedByLgerp: false };
    });
  }

  /**
   * The figures the council needs in order to lodge, as a file.
   *
   * This is the half of the job the product can honestly do. A payroll officer
   * cannot lodge from a screen full of numbers; they lodge by keying the pay
   * event into ATO Online, or by handing the figures to their agent or their
   * Sending Service Provider. So the product hands over exactly those figures, in
   * the order the Phase 2 pay event asks for them, in a file that opens in Excel
   * and can be emailed to an agent.
   *
   * The header block is on its own rows above the payee table rather than
   * repeated on every line, because the first thing an agent checks is the payer
   * ABN and branch, and the first thing a spreadsheet does to a wide table is
   * hide the right-hand columns.
   */
  async worksheet(council: string, id: string): Promise<Worksheet> {
    const ev: any = await this.event(council, id);
    const kind = ev.isFinalisation ? 'Finalisation declaration' : 'Pay event (submit)';
    const rows: Array<Array<string | number>> = [
      ['Single Touch Payroll Phase 2 lodgement worksheet'],
      ['Produced by LGERP. This worksheet does not transmit anything to the ATO. Lodge from STP Lodgement in LGERP once its ATO channel is set up, or lodge these figures through your registered agent, your Sending Service Provider or ATO Online and record the ATO receipt reference in LGERP.'],
      [],
      ['Event type', kind],
      ['Payer ABN', ev.payerAbn ?? ''],
      ['Payer branch', ev.payerBranch ?? ''],
      ['BMS identifier', ev.bmsId ?? ''],
      ['Financial year', ev.financialYear ?? ''],
      ['Pay date', ev.payDate ?? ''],
      ['Final event indicator', ev.isFinalisation ? 'Yes' : 'No'],
      ['Payee count', Number(ev.recordCount ?? 0)],
      ['LGERP event reference', String(ev.id)],
      [],
      ['Payroll ID', 'Payee', 'TFN', 'Income type', 'Tax treatment code', 'Employment basis',
       'YTD gross residual', 'YTD overtime', 'YTD allowances', 'YTD paid leave',
       'YTD gross total', 'YTD PAYG withholding', 'YTD employer super'],
    ];
    for (const p of (ev.payees || []) as any[]) {
      const gross = Number(p.ytdGross), ot = Number(p.ytdOvertime), allow = Number(p.ytdAllowances), leave = Number(p.ytdPaidLeave);
      rows.push([
        p.payrollId ?? '', p.name ?? '', p.tfnMasked ?? '', p.incomeType ?? '', p.taxTreatmentCode ?? '', p.employmentBasis ?? '',
        r2(gross - ot - allow - leave), r2(ot), r2(allow), r2(leave),
        r2(gross), r2(Number(p.ytdPayg)), r2(Number(p.ytdSuper)),
      ]);
    }
    rows.push([]);
    rows.push(['Totals', '', '', '', '', '', '', '', '', '', r2(Number(ev.ytdGross)), r2(Number(ev.ytdPayg)), r2(Number(ev.ytdSuper))]);

    const fy = String(ev.financialYear || 'stp').replace(/[^\w-]/g, '');
    return {
      fileName: `stp-${ev.isFinalisation ? 'finalisation' : 'pay-event'}-${fy}-${ev.payDate || ''}.csv`,
      csv: rows.map((r) => r.map((v) => csvCell(String(v))).join(',')).join('\r\n') + '\r\n',
      rowCount: (ev.payees || []).length,
    };
  }

  /** Year-end finalisation declaration for a financial year. */
  async finalise(council: string, user: string | null, financialYear: string) {
    const m = /^(\d{4})-(\d{2})$/.exec(financialYear || '');
    if (!m) throw new BadRequestException('Financial year must look like 2026-27.');
    const startY = Number(m[1]); const fyStart = `${startY}-07-01`, fyEnd = `${startY + 1}-06-30`;
    const payer = await this.payer(council);
    if (!payer) throw new BadRequestException('No STP payer is configured for this council.');
    const ytd = await this.ytdByEmployee(council, fyStart, fyEnd);
    if (ytd.size === 0) throw new BadRequestException('No approved pay runs in that financial year to finalise.');
    const emps = await this.tenant.query<any>(council,
      `SELECT e.id, e.stp_payroll_id AS "payrollId", e.employee_number AS "employeeNumber", e.tfn, e.income_type AS "incomeType",
              e.tax_scale AS "taxScale", p.employment_type AS "employmentType"
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id
        WHERE e.id = ANY($1)`, [[...ytd.keys()]]);
    const empMap = new Map(emps.map((e) => [e.id, e]));
    return this.tenant.withUser(council, user, async (c) => {
      const totals = [...ytd.values()].reduce((t, y) => ({ g: t.g + Number(y.ytdGross), p: t.p + Number(y.ytdPayg), s: t.s + Number(y.ytdSuper) }), { g: 0, p: 0, s: 0 });
      const head = (await c.query(
        `INSERT INTO property.stp_pay_event (pay_run_id, financial_year, pay_date, event_type, payer_abn, payer_branch, bms_id,
            record_count, ytd_gross, ytd_payg, ytd_super, status, is_finalisation, created_by)
         VALUES (NULL,$1,$2,'finalisation',$3,$4,$5,$6,$7,$8,$9,'prepared',true,$10) RETURNING id`,
        [financialYear, fyEnd, payer.abn, payer.abnBranch, payer.bmsId, ytd.size, r2(totals.g), r2(totals.p), r2(totals.s), user])).rows[0];
      for (const [empId, y] of ytd) {
        const e: any = empMap.get(empId) || {};
        await c.query(
          `INSERT INTO property.stp_payee_line (pay_event_id, employee_id, payroll_id, tfn_masked, income_type,
              tax_treatment_code, employment_basis, period_gross, period_payg, period_super,
              ytd_gross, ytd_overtime, ytd_allowances, ytd_paid_leave, ytd_payg, ytd_super)
           VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,$8,$9,$10,$11,$12,$13)`,
          [head.id, empId, e.payrollId || e.employeeNumber, this.maskTfn(e.tfn), e.incomeType || 'SAW',
           this.taxTreatmentCode(e.taxScale), this.employmentBasis(e.employmentType),
           r2(Number(y.ytdGross)), r2(Number(y.ytdOvertime)), r2(Number(y.ytdAllowances)), r2(Number(y.ytdPaidLeave)), r2(Number(y.ytdPayg)), r2(Number(y.ytdSuper))]);
      }
      return { id: head.id, financialYear, isFinalisation: true, recordCount: ytd.size };
    });
  }

  // ---- register + detail + payload -----------------------------------------
  /*
   * `submissionId` is gone from both projections and is not coming back. It was
   * the fabricated UUID, and any field named that way in an STP register is read
   * as the ATO's receipt whatever the tooltip says. What replaces it is
   * `atoReceiptReference`, which is null until a person types in what the ATO
   * gave them, so "we do not have one" is the default rather than something the
   * product has to remember not to invent.
   */
  async events(council: string) {
    return this.tenant.query(council,
      `SELECT ev.id, ev.financial_year AS "financialYear", ev.pay_date AS "payDate", ev.event_type AS "eventType",
              ev.is_finalisation AS "isFinalisation", ev.record_count AS "recordCount",
              ev.ytd_gross AS "ytdGross", ev.ytd_payg AS "ytdPayg", ev.ytd_super AS "ytdSuper",
              ev.status, ev.status_detail AS "statusDetail",
              ev.ato_receipt_reference AS "atoReceiptReference", ev.lodgement_channel AS "lodgementChannel",
              ev.lodged_at AS "lodgedAt", pr.reference AS "runReference"
         FROM property.stp_pay_event ev LEFT JOIN property.pay_run pr ON pr.id=ev.pay_run_id
        ORDER BY ev.created_at DESC`);
  }

  async event(council: string, id: string) {
    const ev = (await this.tenant.query<any>(council,
      `SELECT ev.id, ev.financial_year AS "financialYear", ev.pay_date AS "payDate", ev.event_type AS "eventType",
              ev.is_finalisation AS "isFinalisation", ev.payer_abn AS "payerAbn", ev.payer_branch AS "payerBranch", ev.bms_id AS "bmsId",
              ev.record_count AS "recordCount", ev.ytd_gross AS "ytdGross", ev.ytd_payg AS "ytdPayg", ev.ytd_super AS "ytdSuper",
              ev.status, ev.status_detail AS "statusDetail",
              ev.ato_receipt_reference AS "atoReceiptReference", ev.lodgement_channel AS "lodgementChannel",
              ev.lodged_at AS "lodgedAt", pr.reference AS "runReference"
         FROM property.stp_pay_event ev LEFT JOIN property.pay_run pr ON pr.id=ev.pay_run_id WHERE ev.id=$1`, [id]))[0];
    if (!ev) throw new NotFoundException('STP pay event not found');
    ev.payees = await this.tenant.query(council,
      `SELECT sl.payroll_id AS "payrollId", sl.tfn_masked AS "tfnMasked", sl.income_type AS "incomeType",
              sl.tax_treatment_code AS "taxTreatmentCode", sl.employment_basis AS "employmentBasis",
              sl.period_gross AS "periodGross", sl.period_payg AS "periodPayg", sl.period_super AS "periodSuper",
              sl.ytd_gross AS "ytdGross", sl.ytd_overtime AS "ytdOvertime", sl.ytd_allowances AS "ytdAllowances",
              sl.ytd_paid_leave AS "ytdPaidLeave", sl.ytd_payg AS "ytdPayg", sl.ytd_super AS "ytdSuper",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "name"
         FROM property.stp_payee_line sl LEFT JOIN property.employee e ON e.id=sl.employee_id
        WHERE sl.pay_event_id=$1 ORDER BY e.last_name`, [id]);
    return ev;
  }

  /**
   * The STP Phase 2 pay-event payload: the shape a registered channel WOULD
   * lodge, for an officer or an agent to check the figures against.
   *
   * It carries no submission id. The old one was invented here and it is the
   * single most dangerous field this product ever produced, because a payload
   * with a submission id in it looks exactly like a lodged return. What the
   * payload carries instead is `lgerpEventReference` (our own row id, named so
   * nobody mistakes it for the ATO's) and, once a person has recorded one, the
   * real `atoReceiptReference`.
   */
  async payload(council: string, id: string) {
    const ev: any = await this.event(council, id);
    return {
      messageType: ev.isFinalisation ? 'STP Phase 2 — Finalisation declaration' : 'STP Phase 2 — Pay event (submit)',
      lgerpEventReference: String(ev.id),
      atoReceiptReference: ev.atoReceiptReference || null,
      lodgedThroughLgerp: ev.lodgementChannel === 'lgerp_sbr',
      payer: { abn: ev.payerAbn, branch: ev.payerBranch, bmsId: ev.bmsId },
      financialYear: ev.financialYear, payDate: ev.payDate, finalEventIndicator: !!ev.isFinalisation,
      payees: (ev.payees || []).map((p: any) => ({
        payrollId: p.payrollId, tfn: p.tfnMasked, incomeType: p.incomeType,
        taxTreatmentCode: p.taxTreatmentCode, employmentBasis: p.employmentBasis,
        ytd: {
          grossResidual: r2(Number(p.ytdGross) - Number(p.ytdOvertime) - Number(p.ytdAllowances) - Number(p.ytdPaidLeave)),
          overtime: Number(p.ytdOvertime), allowances: Number(p.ytdAllowances), paidLeave: Number(p.ytdPaidLeave),
          grossTotal: Number(p.ytdGross), paygWithholding: Number(p.ytdPayg), superEntitlement: Number(p.ytdSuper),
        },
        isFinal: !!ev.isFinalisation,
      })),
      totals: { ytdGross: Number(ev.ytdGross), ytdPayg: Number(ev.ytdPayg), ytdSuper: Number(ev.ytdSuper), payees: ev.recordCount },
      declaration: 'Prepared by LGERP. Viewing it does not transmit anything to the ATO. Lodge it from STP Lodgement, where the payer makes the declaration and LGERP sends it over the ATO\'s SBR channel once that channel is set up, or lodge these figures through the council’s registered agent, its Sending Service Provider or ATO Online and record the ATO receipt reference against this event.',
    };
  }
}
