import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FeesService } from '../fees/fees.service';

import { round2 } from '../common/money';
/* =============================================================================
 * SUNDRY-DEBTOR COLLECTIONS: the ladder, the arrangement, and the two things
 * that stop the clock.
 *
 * This service sits beside ar.service.ts rather than inside it, and the division
 * is not filing: AR is a LEDGER and collections is a WORKFLOW OVER IT. Nothing
 * in this file writes a journal, re-dates a debt or alters a balance. An
 * arrangement is a promise about money that has already been invoiced; a query
 * is a question about an invoice that stands until a credit note says otherwise;
 * a stage is a letter. The two places money moves are a receipt and a credit
 * note and both of them are in the ledger where they were.
 *
 * ========================= THE THREE RULES THAT MATTER ======================
 *
 * 1. A DEBTOR KEEPING TO AN ARRANGEMENT IS NOT CHASED, and the run says so on a
 *    row rather than leaving them out. "Did the run go to Mrs Nguyen?" has three
 *    answers — it went, it was deliberately skipped, or it failed — and a
 *    register that can only say the first two is a register an officer cannot
 *    use at the counter.
 *
 * 2. AN INVOICE UNDER QUERY DOES NOT AGE, and only that invoice. The debtor's
 *    other invoices carry on through the ladder, because a question about one
 *    hall booking is not a reason to stop collecting a different debt. That is
 *    `property.ar_chaseable`, which every read in this module goes through so
 *    the ladder, the register, the worklist and the debtor's own screen cannot
 *    answer differently.
 *
 * 3. NOTHING IS SENT UNTIL THE COUNCIL HAS WRITTEN WHAT IT SAYS. `may_send` is
 *    off until then and the refusal names the screen. The words in a demand for
 *    money are read out at the counter when somebody comes in upset, and a form
 *    of words this product invented would be a council demanding money in
 *    sentences nobody there approved.
 * ===========================================================================*/

/** A number, or null for anything that is not one. Used for every `CASE WHEN
 *  flag THEN value` pair, because both arguments are evaluated. */
const numOrNull = (v: any): number | null =>
  (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const FREQ_DAYS: Record<string, number> = { weekly: 7, fortnightly: 14, monthly: 30, quarterly: 91 };
const SOURCES = ['counter', 'phone', 'portal', 'letter', 'other'];
const HOW = ['counter', 'phone', 'email', 'portal', 'letter', 'other'];
const OUTCOMES = ['invoice_stands', 'credit_raised', 'invoice_cancelled', 'other'];

@Injectable()
export class CollectionsService {
  constructor(private readonly tenant: TenantService, private readonly fees: FeesService) {}

  private trim(v: any): string | null {
    const s = v === null || v === undefined ? '' : String(v).trim();
    return s === '' ? null : s;
  }

  private async event(c: any, arrangementId: string, kind: string, detail: string,
                      userId: string | null, officerName: string | null) {
    await c.query(
      `INSERT INTO property.ar_arrangement_event (arrangement_id, kind, detail, officer_id, officer_name)
       VALUES ($1,$2,$3,$4,$5)`, [arrangementId, kind, detail, userId, officerName]);
  }

  // ---- The settings and the ladder ---------------------------------------
  async settings(council: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT min_chase_amount AS "minChaseAmount", grace_days AS "graceDays",
              min_days_between_actions AS "minDaysBetweenActions",
              arrangement_grace_days AS "arrangementGraceDays",
              min_instalment AS "minInstalment", max_arrangement_months AS "maxArrangementMonths",
              query_answer_days AS "queryAnswerDays", may_send AS "maySend",
              portal_invoices AS "portalInvoices", portal_arrangements AS "portalArrangements",
              portal_queries AS "portalQueries",
              statement_wording AS "statementWording", arrangement_wording AS "arrangementWording"
         FROM property.ar_dunning_settings WHERE id = 1`);
    return row || {};
  }

  async saveSettings(council: string, userId: string | null, dto: any) {
    const num = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
    return this.tenant.withUser(council, userId, async (c) => {
      const [before] = (await c.query(
        `SELECT * FROM property.ar_dunning_settings WHERE id = 1 FOR UPDATE`)).rows;
      const maySend = dto.maySend === undefined ? before.may_send
        : (dto.maySend === true || dto.maySend === 'true');
      if (maySend && !before.may_send) {
        /* SWITCHING THE LADDER ON IS CHECKED AGAINST THE LADDER, because the
           whole point of the switch is that nothing goes out in words nobody
           approved, and a council that turned it on over four blank steps would
           have defeated it with one tick. */
        const [{ blank }] = (await c.query(
          `SELECT count(*)::int AS blank FROM property.ar_dunning_stage
            WHERE is_active AND NOT is_referral AND COALESCE(btrim(wording), '') = ''`)).rows;
        if (Number(blank) > 0) {
          throw new ConflictException(
            `${blank} step${Number(blank) === 1 ? '' : 's'} of the recovery ladder ${Number(blank) === 1 ? 'has' : 'have'} `
            + 'no wording yet, so turning sending on would have this product writing to your debtors in words nobody '
            + 'at the council has approved. Open Recovery Ladder, write what each step says, and then switch this on. '
            + 'A referral step needs no wording: it sends nothing.');
        }
      }
      const [row] = (await c.query(
        `UPDATE property.ar_dunning_settings SET
           min_chase_amount = COALESCE($1, min_chase_amount),
           grace_days = COALESCE($2, grace_days),
           min_days_between_actions = COALESCE($3, min_days_between_actions),
           arrangement_grace_days = COALESCE($4, arrangement_grace_days),
           min_instalment = COALESCE($5, min_instalment),
           max_arrangement_months = COALESCE($6, max_arrangement_months),
           query_answer_days = COALESCE($7, query_answer_days),
           may_send = $8,
           portal_invoices = COALESCE($9, portal_invoices),
           portal_arrangements = COALESCE($10, portal_arrangements),
           portal_queries = COALESCE($11, portal_queries),
           statement_wording = CASE WHEN $12::boolean THEN $13 ELSE statement_wording END,
           arrangement_wording = CASE WHEN $14::boolean THEN $15 ELSE arrangement_wording END,
           updated_at = now()
         WHERE id = 1 RETURNING id`,
        [num(dto.minChaseAmount), num(dto.graceDays), num(dto.minDaysBetweenActions),
         num(dto.arrangementGraceDays), num(dto.minInstalment), num(dto.maxArrangementMonths),
         num(dto.queryAnswerDays), maySend,
         dto.portalInvoices === undefined ? null : (dto.portalInvoices === true || dto.portalInvoices === 'true'),
         dto.portalArrangements === undefined ? null : (dto.portalArrangements === true || dto.portalArrangements === 'true'),
         dto.portalQueries === undefined ? null : (dto.portalQueries === true || dto.portalQueries === 'true'),
         dto.statementWording !== undefined, this.trim(dto.statementWording),
         dto.arrangementWording !== undefined, this.trim(dto.arrangementWording)])).rows;
      if (!row) throw new NotFoundException('The collections settings row is missing.');
      /* READ BACK ON THE TRANSACTION'S OWN CONNECTION. `settings()` goes to the
         pool, so inside an open transaction it reads the value as it stood
         BEFORE this save and the answer handed to the screen is the old one. A
         save that reports what it did not do is worse than one that reports
         nothing. */
      const [after] = (await c.query(
        `SELECT min_chase_amount AS "minChaseAmount", grace_days AS "graceDays",
                min_days_between_actions AS "minDaysBetweenActions",
                arrangement_grace_days AS "arrangementGraceDays",
                min_instalment AS "minInstalment", max_arrangement_months AS "maxArrangementMonths",
                query_answer_days AS "queryAnswerDays", may_send AS "maySend",
                portal_invoices AS "portalInvoices", portal_arrangements AS "portalArrangements",
                portal_queries AS "portalQueries",
                statement_wording AS "statementWording", arrangement_wording AS "arrangementWording"
           FROM property.ar_dunning_settings WHERE id = 1`)).rows;
      return {
        ...after,
        note: maySend && !before.may_send
          ? 'Sending is on. From here a recovery run writes to debtors in your council’s own words.'
          : (!maySend && before.may_send
            ? 'Sending is off. The ladder, the register and the worklist carry on exactly as they are; what stops is '
              + 'this product writing to anybody.'
            : 'Saved.'),
      };
    });
  }

  async stages(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT st.id, st.code, st.name, st.from_days AS "fromDays", st.allow_days AS "allowDays",
              st.min_amount AS "minAmount", st.applies_fee AS "appliesFee", st.fee_id AS "feeId",
              f.fee_code AS "feeCode", f.name AS "feeName",
              st.adds_interest AS "addsInterest", st.is_referral AS "isReferral",
              st.wording, st.is_active AS "isActive", st.seq,
              (SELECT count(*)::int FROM property.ar_dunning_action a WHERE a.stage_id = st.id) AS "timesUsed"
         FROM property.ar_dunning_stage st
         LEFT JOIN property.fee f ON f.id = st.fee_id
        ${q.active === 'all' ? '' : 'WHERE st.is_active'}
        ORDER BY st.from_days, st.seq`);
  }

  async saveStage(council: string, userId: string | null, dto: any) {
    const name = this.trim(dto.name);
    if (!dto.id && !name) throw new BadRequestException('Give the step a name, as your council’s policy names it.');
    const days = dto.fromDays === undefined ? undefined : Number(dto.fromDays);
    if (days !== undefined && !(days >= 0 && days <= 3650)) {
      throw new BadRequestException('The day the step starts at is between 0 and 3650 days past the due date.');
    }
    const referral = dto.isReferral === undefined ? undefined
      : (dto.isReferral === true || dto.isReferral === 'true');
    const appliesFee = dto.appliesFee === undefined ? undefined
      : (dto.appliesFee === true || dto.appliesFee === 'true');
    if (appliesFee === true && !dto.feeId) {
      throw new BadRequestException(
        'Choose the fee the step charges. A step marked as charging a fee with no fee behind it is a step that cannot '
        + 'do what it says, and the officer finds that out in the middle of a run of four hundred.');
    }
    if (referral === true && (appliesFee === true || dto.addsInterest === true)) {
      throw new BadRequestException(
        'The last step of the ladder hands the debt to somebody else, so it neither charges a fee nor adds interest: '
        + 'what the agent or the solicitor charges is a cost the council recovers separately, through the referral '
        + 'cost fee, and is not a step on the ladder.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      if (dto.id) {
        const [before] = (await c.query(
          `SELECT * FROM property.ar_dunning_stage WHERE id = $1 FOR UPDATE`, [dto.id])).rows;
        if (!before) throw new NotFoundException('That step is not on this council’s ladder.');
        /* THE PAIR RULES READ OFF THE ROW, not off the request, so a change to
           one half of a pair cannot leave the table's own constraint to answer
           an officer with its name. */
        const willCharge = appliesFee === undefined ? before.applies_fee : appliesFee;
        const willFee = dto.feeId === undefined ? before.fee_id : (dto.feeId || null);
        if (willCharge && !willFee) {
          throw new BadRequestException(
            'That step charges a fee, so it has to keep one. Clear the fee tick first if the council no longer '
            + 'charges at this step.');
        }
        await c.query(
          `UPDATE property.ar_dunning_stage SET
             name = COALESCE($2, name),
             from_days = COALESCE($3, from_days),
             allow_days = CASE WHEN $4::boolean THEN $5::int ELSE allow_days END,
             min_amount = CASE WHEN $6::boolean THEN $7::numeric ELSE min_amount END,
             applies_fee = COALESCE($8, applies_fee),
             fee_id = CASE WHEN $9::boolean THEN $10::uuid ELSE fee_id END,
             adds_interest = COALESCE($11, adds_interest),
             is_referral = COALESCE($12, is_referral),
             wording = CASE WHEN $13::boolean THEN $14 ELSE wording END,
             is_active = COALESCE($15, is_active),
             seq = COALESCE($16, seq)
           WHERE id = $1`,
          [dto.id, name, days ?? null,
           /* THE VALUE IS COMPUTED WHETHER OR NOT ITS FLAG IS SET, because both
              are arguments to one call, so `Number(undefined)` reached Postgres
              as the literal NaN and the whole save answered "that link does not
              point at anything". Every one of these pairs needs the undefined
              case handled in the VALUE as well as in the flag. */
           dto.allowDays !== undefined, numOrNull(dto.allowDays),
           dto.minAmount !== undefined, numOrNull(dto.minAmount),
           appliesFee === undefined ? null : appliesFee,
           dto.feeId !== undefined, dto.feeId || null,
           dto.addsInterest === undefined ? null : (dto.addsInterest === true || dto.addsInterest === 'true'),
           referral === undefined ? null : referral,
           dto.wording !== undefined, this.trim(dto.wording),
           dto.isActive === undefined ? null : (dto.isActive === true || dto.isActive === 'true'),
           numOrNull(dto.seq)]);
        /* CHANGING THE WORDING OF A STEP DOES NOT TURN SENDING OFF, and
           CLEARING it does. A council that empties a step's words has taken
           back what it approved, and leaving the switch on would have the next
           run send a notice with nothing in it. */
        const [after] = (await c.query(
          `SELECT COALESCE(btrim(wording), '') = '' AS blank, is_referral FROM property.ar_dunning_stage
            WHERE id = $1`, [dto.id])).rows;
        let switchedOff = false;
        if (after.blank && !after.is_referral) {
          /* One statement, and its own rowCount is the answer: it updates only
             where sending was actually on, so "did this switch it off" is a
             fact about the row rather than a second query's guess. */
          const r = await c.query(
            `UPDATE property.ar_dunning_settings SET may_send = false, updated_at = now()
              WHERE id = 1 AND may_send`);
          switchedOff = (r.rowCount || 0) > 0;
        }
        return {
          ok: true, id: dto.id,
          note: switchedOff
            ? 'Saved. This step now has no wording, so SENDING HAS BEEN SWITCHED OFF: a notice with nothing in it is '
              + 'worse than no notice. Write the step’s words and switch sending back on in Collections Settings.'
            : 'Saved.',
        };
      }
      const code = (this.trim(dto.code) || name!).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40);
      const [dup] = (await c.query(`SELECT name FROM property.ar_dunning_stage WHERE code = $1`, [code])).rows;
      if (dup) throw new ConflictException(`"${dup.name}" already uses the code ${code}. Give this one a code of its own.`);
      const [row] = (await c.query(
        `INSERT INTO property.ar_dunning_stage
           (code, name, from_days, allow_days, min_amount, applies_fee, fee_id, adds_interest,
            is_referral, wording, seq)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
                 COALESCE($11, (SELECT COALESCE(max(seq), 0) + 10 FROM property.ar_dunning_stage)))
         RETURNING id`,
        [code, name, days ?? 0,
         numOrNull(dto.allowDays), numOrNull(dto.minAmount),
         appliesFee === true, dto.feeId || null,
         dto.addsInterest === true || dto.addsInterest === 'true',
         referral === true, this.trim(dto.wording),
         numOrNull(dto.seq)])).rows;
      return { ok: true, id: row.id, note: 'Added to the ladder.' };
    });
  }

  async removeStage(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [{ used }] = (await c.query(
        `SELECT count(*)::int AS used FROM property.ar_dunning_action WHERE stage_id = $1`, [id])).rows;
      if (Number(used) > 0) {
        /* A step a notice went out under is kept and switched off, because the
           action rows say what a debtor was told and a step deleted out from
           under them would leave a register that cannot say what it sent. */
        await c.query(`UPDATE property.ar_dunning_stage SET is_active = false WHERE id = $1`, [id]);
        return {
          ok: true, retired: true,
          note: `This step has been used on ${used} recovery action${Number(used) === 1 ? '' : 's'}, so it has been `
            + 'switched off rather than deleted. The notices already sent under it still say which step they were.',
        };
      }
      const { rowCount } = await c.query(`DELETE FROM property.ar_dunning_stage WHERE id = $1`, [id]);
      if (!rowCount) throw new NotFoundException('That step is not on this council’s ladder.');
      return { ok: true, note: 'Removed from the ladder.' };
    });
  }

  // ---- The chase register -------------------------------------------------
  /**
   * Every debtor the ladder has an opinion about, with the step they are at and
   * THE REASON THEY WILL BE PASSED OVER where there is one.
   *
   * The reason is computed here and not in the run, so the screen an officer
   * reads before pressing the button says exactly what the button is going to
   * do. A preview that is produced by different code from the execution is a
   * preview that can be wrong, and this product has been bitten by that once
   * already in the erasure plan.
   */
  async register(council: string, q: any = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT d.id, d.debtor_number AS "debtorNumber", d.name, d.email, d.phone,
              d.customer_id AS "customerId", d.delivery, d.balance,
              d.hold_reason AS "holdReason", d.held_at AS "heldAt",
              d.held_by_name AS "heldByName", d.hold_review_on AS "holdReviewOn",
              d.referred_at AS "referredAt", d.referred_to AS "referredTo", d.referred_ref AS "referredRef",
              ch.overdue, ch.oldest_days AS "oldestDays", ch.invoices, ch.queried,
              st.id AS "stageId", st.code AS "stageCode", st.name AS "stageName",
              st.is_referral AS "stageIsReferral", st.applies_fee AS "stageAppliesFee",
              COALESCE(btrim(st.wording), '') = '' AS "stageWordingBlank",
              arr.id AS "arrangementId", arr.arrangement_number AS "arrangementNumber",
              arr.status AS "arrangementStatus", arr.next_due_on AS "arrangementNextDueOn",
              arr.instalment_amount AS "arrangementInstalment", arr.frequency AS "arrangementFrequency",
              last.action_date AS "lastActionDate", last.stage AS "lastStage", last.status AS "lastStatus",
              (current_date - last.action_date) AS "daysSinceLastAction"
         FROM property.ar_debtor d
         CROSS JOIN LATERAL property.ar_chaseable(d.id) ch
         LEFT JOIN property.ar_dunning_stage st ON st.id = property.ar_stage_for(ch.oldest_days, ch.overdue)
         LEFT JOIN LATERAL (
           SELECT a.* FROM property.ar_arrangement a
            WHERE a.debtor_id = d.id AND a.status IN ('proposed', 'active')
            ORDER BY a.created_at DESC LIMIT 1) arr ON true
         LEFT JOIN LATERAL (
           SELECT x.action_date, x.stage, x.status FROM property.ar_dunning_action x
            WHERE x.debtor_id = d.id AND x.status <> 'skipped'
            ORDER BY x.action_date DESC, x.created_at DESC LIMIT 1) last ON true
        /* A DEBTOR WHOSE EVERY OVERDUE INVOICE IS UNDER QUERY USED TO VANISH
           from this register, because the register asked only "do they owe
           anything the council would chase". That is a debtor the council has
           stopped collecting from and cannot see, which is the same hole a
           forgotten hold is. They are in, with nothing chaseable and the reason
           on the row. */
        WHERE d.is_active AND (ch.overdue > 0.005 OR ch.queried > 0)
        ORDER BY ch.oldest_days DESC, ch.overdue DESC`);
    const s: any = await this.settings(council);
    const minGap = Number(s.minDaysBetweenActions ?? 14);
    const graceDays = Number(s.arrangementGraceDays ?? 7);
    const today = new Date().toISOString().slice(0, 10);
    const debtors = rows.map((r: any) => {
      const skip = this.skipReason(r, { minGap, graceDays, today, maySend: s.maySend === true });
      return {
        id: r.id, debtorNumber: r.debtorNumber, name: r.name, email: r.email, phone: r.phone,
        customerId: r.customerId, delivery: r.delivery || (r.email ? 'email' : 'post'),
        overdue: round2(r.overdue), oldestDays: Number(r.oldestDays),
        invoices: Number(r.invoices), queried: Number(r.queried),
        stageId: r.stageId, stageCode: r.stageCode, stageName: r.stageName,
        stageIsReferral: r.stageIsReferral === true,
        stageAppliesFee: r.stageAppliesFee === true,
        arrangementId: r.arrangementId, arrangementNumber: r.arrangementNumber,
        arrangementStatus: r.arrangementStatus, arrangementNextDueOn: r.arrangementNextDueOn,
        held: !!r.heldAt, holdReason: r.holdReason, holdReviewOn: r.holdReviewOn,
        referredAt: r.referredAt, referredTo: r.referredTo, referredRef: r.referredRef,
        lastActionDate: r.lastActionDate, lastStage: r.lastStage,
        daysSinceLastAction: r.daysSinceLastAction === null ? null : Number(r.daysSinceLastAction),
        willChase: !skip, skipReason: skip,
      };
    });
    const filtered = q.chaseable === 'true' ? debtors.filter((d: any) => d.willChase) : debtors;
    return {
      debtors: filtered,
      totalOverdue: round2(debtors.reduce((t: number, d: any) => t + d.overdue, 0)),
      chaseable: debtors.filter((d: any) => d.willChase).length,
      skipped: debtors.filter((d: any) => !d.willChase).length,
      settings: s,
      /* WHAT THE SCREEN CANNOT WORK OUT FOR ITSELF, said once at the top rather
         than guessed at per row. */
      note: s.maySend === true
        ? null
        : 'SENDING IS OFF, so a recovery run will record what it would have done and post nothing. Write the words '
          + 'for each step of the ladder and switch sending on in Collections Settings.',
    };
  }

  /**
   * WHY A DEBTOR IS PASSED OVER, in the order the reasons actually rank.
   *
   * The order is the whole of the logic and it is deliberate. A hold outranks an
   * arrangement, because a hold is a decision about the person and an
   * arrangement is a promise about money; an arrangement outranks the gap
   * between letters; and the floor outranks everything, because the council
   * never wanted to know about it.
   */
  private skipReason(r: any, o: { minGap: number; graceDays: number; today: string; maySend: boolean }): string | null {
    if (!r.stageId && Number(r.queried) > 0 && Number(r.overdue) <= 0.005) {
      return `Everything the council would chase on this account is under query (${r.queried} invoice`
        + `${Number(r.queried) === 1 ? '' : 's'}). The debtor has asked a question and has not refused to pay, so `
        + 'nothing here is chased until the council has answered them.';
    }
    if (!r.stageId) {
      return 'Below the amount this council chases. The debt stays on the ledger and on the statement; what it does '
        + 'not get is a letter that costs more than itself.';
    }
    if (r.referredAt) {
      return `Already referred for recovery${r.referredTo ? ` to ${r.referredTo}` : ''}. The council has stopped `
        + 'writing and somebody else is acting, so a further notice from here would cut across them.';
    }
    if (r.heldAt) {
      return `On hold: ${r.holdReason}`;
    }
    if (r.arrangementStatus === 'proposed') {
      return `Arrangement ${r.arrangementNumber} has been asked for and not yet decided. Chasing somebody while their `
        + 'own proposal sits on a desk is the council answering it badly.';
    }
    if (r.arrangementStatus === 'active') {
      const due = r.arrangementNextDueOn ? String(r.arrangementNextDueOn).slice(0, 10) : null;
      if (!due) return `Paying under arrangement ${r.arrangementNumber}.`;
      const late = this.daysBetween(due, o.today);
      if (late > o.graceDays) {
        return null; /* Behind by more than the council's grace: chase them. */
      }
      return `Paying under arrangement ${r.arrangementNumber}: ${r.arrangementInstalment} `
        + `${r.arrangementFrequency}, next instalment ${due}. Keeping to it.`;
    }
    if (r.daysSinceLastAction !== null && Number(r.daysSinceLastAction) < o.minGap) {
      return `Written to ${r.daysSinceLastAction} day${Number(r.daysSinceLastAction) === 1 ? '' : 's'} ago and this `
        + `council allows ${o.minGap} days between letters. Two demands in one week at two different steps is how a `
        + 'debtor stops reading them.';
    }
    if (r.stageIsReferral) {
      return 'At the end of the ladder. A referral is an act somebody carries out rather than a letter this run '
        + 'sends, so it is recorded on the debtor with who it went to and their reference.';
    }
    return null;
  }

  private daysBetween(fromIso: string, toIso: string): number {
    const a = Date.parse(`${fromIso}T00:00:00Z`);
    const b = Date.parse(`${toIso}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
    return Math.round((b - a) / 86400000);
  }

  async summary(council: string) {
    const reg = await this.register(council);
    const [arr] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status = 'proposed')::int AS "arrangementsProposed",
              count(*) FILTER (WHERE status = 'active')::int AS "arrangementsActive",
              count(*) FILTER (WHERE status = 'broken')::int AS "arrangementsBroken",
              count(*) FILTER (WHERE status = 'completed')::int AS "arrangementsCompleted",
              COALESCE(sum(instalment_amount) FILTER (WHERE status = 'active'), 0) AS "instalmentsPerPeriod"
         FROM property.ar_arrangement`);
    const [qr] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE q.status = 'open')::int AS "queriesOpen",
              count(*) FILTER (WHERE q.status = 'answered')::int AS "queriesAnswered",
              COALESCE(sum(i.balance) FILTER (WHERE q.status = 'open'), 0) AS "queriedAmount"
         FROM property.ar_invoice_query q JOIN property.ar_invoice i ON i.id = q.invoice_id`);
    const [hold] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE held_at IS NOT NULL)::int AS "onHold",
              count(*) FILTER (WHERE referred_at IS NOT NULL)::int AS referred,
              COALESCE(sum(balance) FILTER (WHERE held_at IS NOT NULL), 0) AS "heldAmount"
         FROM property.ar_debtor WHERE is_active`);
    const [stages] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS steps,
              count(*) FILTER (WHERE COALESCE(btrim(wording), '') = '' AND NOT is_referral)::int AS "stepsWithoutWording"
         FROM property.ar_dunning_stage WHERE is_active`);
    const byStage = reg.debtors.reduce((m: Record<string, number>, d: any) => {
      const k = d.stageName || 'Below the floor';
      m[k] = (m[k] || 0) + 1; return m;
    }, {});
    return {
      totalOverdue: reg.totalOverdue, chaseable: reg.chaseable, skipped: reg.skipped,
      debtors: reg.debtors.length,
      ...arr, ...qr, ...hold, ...stages,
      maySend: (reg.settings as any).maySend === true,
      byStage: Object.entries(byStage).map(([stage, n]) => ({ stage, n })),
    };
  }

  async worklist(council: string) {
    const reg = await this.register(council);
    const s: any = reg.settings;
    const [arrangements, queries, holds] = await Promise.all([
      this.tenant.query(council,
        `SELECT a.id, a.arrangement_number AS "arrangementNumber", a.status,
                a.instalment_amount AS "instalmentAmount", a.frequency,
                a.next_due_on AS "nextDueOn", a.requested_at AS "requestedAt",
                a.total_at_start AS "totalAtStart", a.paid_since_start AS "paidSinceStart",
                a.source, a.requested_note AS "requestedNote",
                d.id AS "debtorId", d.debtor_number AS "debtorNumber", d.name
           FROM property.ar_arrangement a JOIN property.ar_debtor d ON d.id = a.debtor_id
          WHERE a.status IN ('proposed', 'active', 'broken')
          ORDER BY CASE a.status WHEN 'proposed' THEN 0 WHEN 'broken' THEN 1 ELSE 2 END,
                   a.next_due_on NULLS FIRST LIMIT 300`),
      this.tenant.query(council,
        `SELECT q.id, q.query_number AS "queryNumber", q.raised_at AS "raisedAt", q.raised_how AS "raisedHow",
                q.question, q.raised_by_name AS "raisedByName",
                (current_date - q.raised_at::date) AS "daysOpen",
                i.id AS "invoiceId", i.invoice_number AS "invoiceNumber", i.balance,
                d.id AS "debtorId", d.debtor_number AS "debtorNumber", d.name
           FROM property.ar_invoice_query q
           JOIN property.ar_invoice i ON i.id = q.invoice_id
           JOIN property.ar_debtor d ON d.id = q.debtor_id
          WHERE q.status = 'open' ORDER BY q.raised_at LIMIT 300`),
      this.tenant.query(council,
        `SELECT d.id, d.debtor_number AS "debtorNumber", d.name, d.balance,
                d.hold_reason AS "holdReason", d.held_at AS "heldAt",
                d.held_by_name AS "heldByName", d.hold_review_on AS "holdReviewOn"
           FROM property.ar_debtor d
          WHERE d.is_active AND d.held_at IS NOT NULL
          ORDER BY d.hold_review_on NULLS FIRST LIMIT 300`),
    ]);
    const answerDays = Number(s.queryAnswerDays ?? 14);
    return {
      settings: s,
      /* THE WORK, grouped by what somebody would actually do about it. */
      toChase: reg.debtors.filter((d: any) => d.willChase),
      arrangementsToDecide: (arrangements as any[]).filter((a) => a.status === 'proposed'),
      arrangementsBroken: (arrangements as any[]).filter((a) => a.status === 'broken'),
      arrangementsBehind: (arrangements as any[]).filter((a) => a.status === 'active' && a.nextDueOn
        && String(a.nextDueOn).slice(0, 10) < new Date().toISOString().slice(0, 10)),
      arrangementsKept: (arrangements as any[]).filter((a) => a.status === 'active' && !(a.nextDueOn
        && String(a.nextDueOn).slice(0, 10) < new Date().toISOString().slice(0, 10))),
      queriesToAnswer: (queries as any[]).filter((q) => Number(q.daysOpen) >= answerDays),
      queriesOpen: queries,
      holdsToReview: (holds as any[]).filter((h) => !h.holdReviewOn
        || String(h.holdReviewOn).slice(0, 10) <= new Date().toISOString().slice(0, 10)),
      holds,
      belowFloor: reg.debtors.filter((d: any) => !d.stageId),
      atReferral: reg.debtors.filter((d: any) => d.stageIsReferral && !d.referredAt && !d.held),
    };
  }

  // =========================================================================
  // THE ARRANGEMENT
  // =========================================================================
  async arrangements(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.status) { params.push(q.status); where.push(`a.status = $${params.length}`); }
    if (q.debtorId) { params.push(q.debtorId); where.push(`a.debtor_id = $${params.length}`); }
    if (q.live === 'true') where.push(`a.status IN ('proposed','active')`);
    return this.tenant.query(council,
      `SELECT a.id, a.arrangement_number AS "arrangementNumber", a.status, a.source,
              a.instalment_amount AS "instalmentAmount", a.frequency,
              a.first_due_on AS "firstDueOn", a.next_due_on AS "nextDueOn",
              a.total_at_start AS "totalAtStart", a.paid_since_start AS "paidSinceStart",
              a.requested_at AS "requestedAt", a.requested_note AS "requestedNote",
              a.approved_at AS "approvedAt", a.approved_by_name AS "approvedByName",
              a.declined_at AS "declinedAt", a.declined_reason AS "declinedReason",
              a.broken_at AS "brokenAt", a.broken_reason AS "brokenReason",
              a.completed_at AS "completedAt",
              a.cancelled_at AS "cancelledAt", a.cancelled_reason AS "cancelledReason",
              a.note,
              d.id AS "debtorId", d.debtor_number AS "debtorNumber", d.name, d.email
         FROM property.ar_arrangement a JOIN property.ar_debtor d ON d.id = a.debtor_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY a.requested_at DESC LIMIT 1000`, params);
  }

  async arrangement(council: string, id: string) {
    const [a] = await this.tenant.query<any>(council,
      `SELECT a.*, d.debtor_number, d.name AS debtor_name, d.email AS debtor_email,
              d.customer_id, d.balance AS debtor_balance
         FROM property.ar_arrangement a JOIN property.ar_debtor d ON d.id = a.debtor_id
        WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('That arrangement is not on this council’s register.');
    const [events, ch, s] = await Promise.all([
      this.tenant.query(council,
        `SELECT kind, detail, officer_name AS "officerName", created_at AS "at"
           FROM property.ar_arrangement_event WHERE arrangement_id = $1 ORDER BY created_at`, [id]),
      this.tenant.query<any>(council, `SELECT * FROM property.ar_chaseable($1)`, [a.debtor_id]),
      this.settings(council),
    ]);
    const settings: any = s;
    const today = new Date().toISOString().slice(0, 10);
    const due = a.next_due_on ? String(a.next_due_on).slice(0, 10) : null;
    const late = due ? this.daysBetween(due, today) : 0;
    return {
      id: a.id, arrangementNumber: a.arrangement_number, status: a.status, source: a.source,
      debtorId: a.debtor_id, debtorNumber: a.debtor_number, debtorName: a.debtor_name,
      debtorEmail: a.debtor_email, customerId: a.customer_id,
      instalmentAmount: a.instalment_amount, frequency: a.frequency,
      firstDueOn: a.first_due_on, nextDueOn: a.next_due_on,
      totalAtStart: a.total_at_start, paidSinceStart: a.paid_since_start,
      remaining: round2(Number(a.total_at_start) - Number(a.paid_since_start)),
      requestedAt: a.requested_at, requestedNote: a.requested_note,
      approvedAt: a.approved_at, approvedByName: a.approved_by_name,
      declinedAt: a.declined_at, declinedReason: a.declined_reason,
      brokenAt: a.broken_at, brokenReason: a.broken_reason,
      completedAt: a.completed_at, cancelledAt: a.cancelled_at, cancelledReason: a.cancelled_reason,
      note: a.note,
      /* THE LEDGER BALANCE BESIDE THE ARRANGEMENT, because the two are not the
         same figure and an officer deciding whether this is being kept to needs
         both. A debtor invoiced again halfway through owes more and has broken
         nothing. */
      chaseableNow: round2((ch as any[])[0]?.overdue ?? 0),
      daysLate: a.status === 'active' ? Math.max(0, late) : 0,
      graceDays: Number(settings.arrangementGraceDays ?? 7),
      behind: a.status === 'active' && late > Number(settings.arrangementGraceDays ?? 7),
      councilWording: settings.arrangementWording || null,
      events,
    };
  }

  /**
   * A debtor asks for an arrangement. RECORDING THE ASK IS ORDINARY WORK; it is
   * `decide` below that carries the permission, because agreeing to take fifty
   * dollars a fortnight on a four thousand dollar debt is a decision not to
   * collect it now.
   */
  async requestArrangement(council: string, userId: string | null, officerName: string | null,
                           debtorId: string, dto: any) {
    const amount = Number(dto.instalmentAmount);
    const freq = this.trim(dto.frequency) || 'fortnightly';
    const source = this.trim(dto.source) || 'counter';
    if (!SOURCES.includes(source)) {
      throw new BadRequestException('An arrangement is asked for at the counter, by telephone, in the app, by letter, or some other way worth naming.');
    }
    if (!FREQ_DAYS[freq]) {
      throw new BadRequestException('Instalments are weekly, fortnightly, monthly or quarterly.');
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Give the instalment amount the debtor has offered.');
    }
    const first = this.trim(dto.firstDueOn);
    if (!first) {
      throw new BadRequestException(
        'Give the date the first instalment falls due. It is what every date after it is counted from, and an '
        + 'arrangement with no first date is one nobody can be said to have broken.');
    }
    const s: any = await this.settings(council);
    if (amount < Number(s.minInstalment)) {
      throw new BadRequestException(
        `This council's smallest instalment is ${s.minInstalment}. An offer below it can still be accepted, and it `
        + 'is accepted by the council changing that figure in Collections Settings rather than by this screen '
        + 'quietly ignoring it.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(
        `SELECT id, debtor_number, name, is_active FROM property.ar_debtor WHERE id = $1 FOR UPDATE`, [debtorId])).rows;
      if (!d) throw new NotFoundException('That debtor is not on this council’s register.');
      if (!d.is_active) throw new ConflictException(`${d.debtor_number} is not an active debtor.`);
      const [live] = (await c.query(
        `SELECT arrangement_number, status FROM property.ar_arrangement
          WHERE debtor_id = $1 AND status IN ('proposed','active')`, [debtorId])).rows;
      if (live) {
        throw new ConflictException(
          `${d.debtor_number} already has arrangement ${live.arrangement_number} `
          + `${live.status === 'proposed' ? 'awaiting a decision' : 'in place'}. Two promises about one ledger is two `
          + 'different answers to "is this debtor paying", and the recovery run would read whichever it found '
          + 'first. Decide or cancel that one before taking another.');
      }
      const [ch] = (await c.query(`SELECT * FROM property.ar_chaseable($1)`, [debtorId])).rows;
      const owing = round2(Number(ch?.overdue ?? 0));
      /* WHAT THEY AGREED TO PAY OFF is the overdue balance as it stands now,
         kept as its own figure. Not the ledger balance, which moves every time
         a new invoice is raised, and not re-read later: an arrangement is a
         promise about a known amount. */
      const months = owing > 0 ? (owing / amount) * (FREQ_DAYS[freq] / 30.44) : 0;
      if (months > Number(s.maxArrangementMonths) + 0.5) {
        throw new BadRequestException(
          `At ${amount} ${freq} this debt would take about ${Math.round(months)} months to clear and this council's `
          + `limit is ${s.maxArrangementMonths}. Either the instalment has to be larger or the council has to decide `
          + 'to allow longer, and that decision belongs in Collections Settings where somebody can see it was made.');
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('AR_ARRANGEMENT_NUMBER') AS v`)).rows[0].v;
      const [row] = (await c.query(
        `INSERT INTO property.ar_arrangement
           (arrangement_number, debtor_id, source, instalment_amount, frequency, first_due_on,
            next_due_on, total_at_start, status, requested_note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6::date,$6::date,$7,'proposed',$8,$9)
         RETURNING id, arrangement_number AS "arrangementNumber", next_due_on AS "nextDueOn"`,
        [num, debtorId, source, amount, freq, first, owing, this.trim(dto.requestedNote), userId])).rows;
      await this.event(c, row.id, 'requested',
        `Arrangement asked for ${source === 'portal' ? 'in the app' : `at the ${source}`}: `
        + `${amount} ${freq} against ${owing} overdue.`
        + (this.trim(dto.requestedNote) ? ` They said: "${this.trim(dto.requestedNote)}"` : ''),
        userId, officerName);
      return {
        ...row, status: 'proposed', totalAtStart: owing,
        monthsToClear: Math.round(months),
        note: 'Recorded as asked for, and NOT yet agreed. The debtor is left out of the recovery run while it waits, '
          + 'because chasing somebody while their own proposal sits on a desk is the council answering it badly. '
          + 'Someone holding the arrangement permission decides it.',
      };
    });
  }

  /** Approve or decline. The permission is on the route. */
  async decideArrangement(council: string, userId: string | null, officerName: string | null,
                          id: string, dto: any) {
    const decision = this.trim(dto.decision);
    if (!['approve', 'decline'].includes(decision || '')) {
      throw new BadRequestException('An arrangement is approved or declined.');
    }
    if (decision === 'decline' && !this.trim(dto.reason)) {
      throw new BadRequestException(
        'Give the reason. The debtor is being told no and has to be able to do something about it, and a council '
        + 'that declined an offer to pay without saying why has turned a person who was trying into a person who '
        + 'was refused.');
    }
    if (!officerName) {
      throw new BadRequestException('An arrangement records who decided it, so your account needs a name on it.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [a] = (await c.query(
        `SELECT a.*, d.debtor_number FROM property.ar_arrangement a
           JOIN property.ar_debtor d ON d.id = a.debtor_id
          WHERE a.id = $1 FOR UPDATE OF a`, [id])).rows;
      if (!a) throw new NotFoundException('That arrangement is not on this council’s register.');
      if (a.status !== 'proposed') {
        throw new ConflictException(
          `${a.arrangement_number} is already ${a.status}. Only an arrangement still waiting for a decision can be `
          + 'decided.');
      }
      if (decision === 'decline') {
        await c.query(
          `UPDATE property.ar_arrangement
              SET status = 'declined', declined_at = now(), declined_reason = $2, updated_at = now()
            WHERE id = $1`, [id, this.trim(dto.reason)]);
        await this.event(c, id, 'declined', `Declined by ${officerName}: ${this.trim(dto.reason)}`, userId, officerName);
        return {
          ok: true, status: 'declined',
          note: 'Declined, with the reason on the file. The debtor goes back onto the recovery ladder at the step the '
            + 'debt has reached, which may be further along than when they asked.',
        };
      }
      await c.query(
        `UPDATE property.ar_arrangement
            SET status = 'active', approved_at = now(), approved_by = $2, approved_by_name = $3,
                note = COALESCE($4, note), updated_at = now()
          WHERE id = $1`, [id, userId, officerName, this.trim(dto.note)]);
      await this.event(c, id, 'approved',
        `Approved by ${officerName} at ${a.instalment_amount} ${a.frequency}, first instalment `
        + `${String(a.first_due_on).slice(0, 10)}. The debtor is out of the recovery run while the instalments are `
        + 'kept to, and back in it the moment they are not.', userId, officerName);
      const s: any = await this.settings(council);
      return {
        ok: true, status: 'active', nextDueOn: a.next_due_on,
        note: `Agreed. ${a.debtor_number} is out of the recovery run while the instalments arrive on time, and back `
          + `in it once an instalment is more than ${s.arrangementGraceDays} days late.`
          + (s.arrangementWording ? '' : ' Your council has not written the wording it sends when it agrees an '
            + 'arrangement; the letter is the one record the debtor keeps of what was agreed.'),
      };
    });
  }

  /**
   * A PAYMENT LANDED. Called from the receipt path in the AR ledger rather than
   * from a screen, because the thing that moves an arrangement forward is money
   * arriving and nothing else. An officer who had to remember to tick an
   * arrangement after taking a receipt is an officer who will not, and the
   * debtor then gets a final notice.
   */
  async applyReceipt(c: any, debtorId: string, amount: number,
                     userId: string | null, officerName: string | null) {
    const [a] = (await c.query(
      `SELECT * FROM property.ar_arrangement
        WHERE debtor_id = $1 AND status = 'active' FOR UPDATE`, [debtorId])).rows;
    if (!a) return null;
    const paid = round2(Number(a.paid_since_start) + Number(amount || 0));
    const total = round2(Number(a.total_at_start));
    if (paid >= total - 0.005) {
      await c.query(
        `UPDATE property.ar_arrangement
            SET paid_since_start = $2, status = 'completed', completed_at = now(),
                next_due_on = NULL, updated_at = now()
          WHERE id = $1`, [a.id, paid]);
      await this.event(c, a.id, 'completed',
        `The amount the arrangement was made over (${total}) has been paid. Completed. Anything invoiced since is `
        + 'ordinary debt on ordinary terms and the ladder treats it as such.', userId, officerName);
      return { arrangementId: a.id, status: 'completed', paid };
    }
    /* THE DATE MOVES BY WHOLE INSTALMENTS, and only as far as the money
       actually covers. A debtor who pays two instalments at once is ahead by
       two; a debtor who pays half of one has not met it and the date does not
       move, which is what keeps "are they keeping to it" answerable. */
    const per = Number(a.instalment_amount);
    const metBefore = Math.floor(Number(a.paid_since_start) / per);
    const metNow = Math.floor(paid / per);
    const steps = Math.max(0, metNow - metBefore);
    const [row] = (await c.query(
      `UPDATE property.ar_arrangement
          SET paid_since_start = $2,
              next_due_on = ($3::date + ($4::int * $5::int))::date,
              updated_at = now()
        WHERE id = $1 RETURNING next_due_on AS "nextDueOn"`,
      [a.id, paid, a.next_due_on, steps, FREQ_DAYS[a.frequency] || 14])).rows;
    if (steps > 0) {
      await this.event(c, a.id, 'payment',
        `${amount} received. ${steps} instalment${steps === 1 ? '' : 's'} met; the next one now falls due `
        + `${String(row.nextDueOn).slice(0, 10)}. ${round2(total - paid)} of the arranged amount remains.`,
        userId, officerName);
    } else {
      await this.event(c, a.id, 'part_payment',
        `${amount} received, which is less than one instalment of ${per}, so THE NEXT DUE DATE HAS NOT MOVED. `
        + 'A part payment is money the council has and is not an instalment met.', userId, officerName);
    }
    return { arrangementId: a.id, status: 'active', paid, nextDueOn: row.nextDueOn, instalmentsMet: steps };
  }

  async breakArrangement(council: string, userId: string | null, officerName: string | null,
                         id: string, dto: any) {
    const reason = this.trim(dto.reason);
    if (!reason) {
      throw new BadRequestException(
        'Say why the arrangement is treated as broken. It is the record the council relies on when the debtor says '
        + 'they were never told, and "broken, no reason recorded" is not an answer anybody can give.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [a] = (await c.query(
        `SELECT * FROM property.ar_arrangement WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!a) throw new NotFoundException('That arrangement is not on this council’s register.');
      if (a.status !== 'active') throw new ConflictException(`${a.arrangement_number} is ${a.status}, not active.`);
      await c.query(
        `UPDATE property.ar_arrangement
            SET status = 'broken', broken_at = now(), broken_reason = $2, next_due_on = NULL, updated_at = now()
          WHERE id = $1`, [id, reason]);
      await this.event(c, id, 'broken', `Treated as broken by ${officerName || 'the council'}: ${reason}`,
        userId, officerName);
      return {
        ok: true,
        note: 'The debtor is back on the recovery ladder at the step the debt has reached, which is further along '
          + 'than when the arrangement was made. The arrangement stays on the file with the reason: it is the '
          + 'evidence that the council offered and the debtor did not keep to it.',
      };
    });
  }

  async cancelArrangement(council: string, userId: string | null, officerName: string | null,
                          id: string, dto: any) {
    const reason = this.trim(dto.reason);
    if (!reason) throw new BadRequestException('Say why the arrangement is being cancelled.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [a] = (await c.query(
        `SELECT * FROM property.ar_arrangement WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!a) throw new NotFoundException('That arrangement is not on this council’s register.');
      if (!['proposed', 'active'].includes(a.status)) {
        throw new ConflictException(`${a.arrangement_number} is ${a.status} and is not live.`);
      }
      await c.query(
        `UPDATE property.ar_arrangement
            SET status = 'cancelled', cancelled_at = now(), cancelled_reason = $2,
                next_due_on = NULL, updated_at = now()
          WHERE id = $1`, [id, reason]);
      await this.event(c, id, 'cancelled', `Cancelled: ${reason}`, userId, officerName);
      return {
        ok: true,
        note: 'Cancelled rather than broken, which is a different record: broken means the debtor did not keep to '
          + 'it, cancelled means it was withdrawn or replaced. The debtor can be given another one.',
      };
    });
  }

  // =========================================================================
  // THE QUERY ON AN INVOICE
  // =========================================================================
  async queries(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.status) { params.push(q.status); where.push(`qq.status = $${params.length}`); }
    else where.push(`qq.status = 'open'`);
    if (q.debtorId) { params.push(q.debtorId); where.push(`qq.debtor_id = $${params.length}`); }
    if (q.invoiceId) { params.push(q.invoiceId); where.push(`qq.invoice_id = $${params.length}`); }
    return this.tenant.query(council,
      `SELECT qq.id, qq.query_number AS "queryNumber", qq.raised_at AS "raisedAt",
              qq.raised_how AS "raisedHow", qq.question, qq.raised_by_name AS "raisedByName",
              qq.status, qq.answered_at AS "answeredAt", qq.answered_by_name AS "answeredByName",
              qq.answer, qq.outcome, qq.withdrawn_at AS "withdrawnAt",
              (current_date - qq.raised_at::date) AS "daysOpen",
              i.id AS "invoiceId", i.invoice_number AS "invoiceNumber", i.total, i.balance,
              i.due_date AS "dueDate", i.description,
              d.id AS "debtorId", d.debtor_number AS "debtorNumber", d.name
         FROM property.ar_invoice_query qq
         JOIN property.ar_invoice i ON i.id = qq.invoice_id
         JOIN property.ar_debtor d ON d.id = qq.debtor_id
        WHERE ${where.join(' AND ')}
        ORDER BY qq.raised_at DESC LIMIT 1000`, params);
  }

  async raiseQuery(council: string, userId: string | null, officerName: string | null,
                   invoiceId: string, dto: any) {
    const question = this.trim(dto.question);
    const how = this.trim(dto.raisedHow) || 'counter';
    if (!question) {
      throw new BadRequestException(
        'Write down what the debtor actually asked, in their words. The council’s answer has to answer it, and a '
        + 'summary written by an officer is the council answering itself.');
    }
    if (!HOW.includes(how)) {
      throw new BadRequestException('A query arrives at the counter, by telephone, by email, in the app, by letter, or some other way worth naming.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT i.id, i.invoice_number, i.debtor_id, i.status, i.balance FROM property.ar_invoice i
          WHERE i.id = $1 FOR UPDATE`, [invoiceId])).rows;
      if (!i) throw new NotFoundException('That invoice is not on this council’s ledger.');
      if (i.status === 'cancelled') {
        throw new ConflictException(`${i.invoice_number} has been cancelled, so there is nothing to query.`);
      }
      const [open] = (await c.query(
        `SELECT query_number FROM property.ar_invoice_query WHERE invoice_id = $1 AND status = 'open'`,
        [invoiceId])).rows;
      if (open) {
        throw new ConflictException(
          `${open.query_number} is already open on ${i.invoice_number}. Answer that one: two open questions about one `
          + 'invoice is two clocks stopped by one fact.');
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('AR_QUERY_NUMBER') AS v`)).rows[0].v;
      const [row] = (await c.query(
        `INSERT INTO property.ar_invoice_query
           (query_number, invoice_id, debtor_id, raised_how, question, raised_by_name, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, query_number AS "queryNumber"`,
        [num, invoiceId, i.debtor_id, how, question,
         this.trim(dto.raisedByName) || officerName, userId])).rows;
      const s: any = await this.settings(council);
      return {
        ...row,
        note: `Recorded. ${i.invoice_number} STOPS AGEING while this is open, so the recovery ladder leaves it out `
          + 'of what it chases, and the debtor’s other invoices carry on as they were: a question about one invoice '
          + `is not a reason to stop collecting a different debt. The worklist starts asking after `
          + `${s.queryAnswerDays} days.`,
      };
    });
  }

  async answerQuery(council: string, userId: string | null, officerName: string | null,
                    id: string, dto: any) {
    const answer = this.trim(dto.answer);
    const outcome = this.trim(dto.outcome);
    if (!answer) {
      throw new BadRequestException(
        'Write the answer that is going to the debtor. It is what the council said, it is what the debtor will hold '
        + 'it to, and an invoice put back on the ladder with no recorded answer is a question nobody answered.');
    }
    if (!outcome || !OUTCOMES.includes(outcome)) {
      throw new BadRequestException(
        'Say what came of it: the invoice stands, a credit note was raised, the invoice was cancelled, or something '
        + 'else. NONE OF THESE MOVES ANY MONEY from here: if the council agrees the invoice was wrong, the money '
        + 'goes back through a credit note on the ledger, and this records that the question was answered and how.');
    }
    if (!officerName) throw new BadRequestException('An answer records who gave it, so your account needs a name on it.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [q] = (await c.query(
        `SELECT qq.*, i.invoice_number, i.balance FROM property.ar_invoice_query qq
           JOIN property.ar_invoice i ON i.id = qq.invoice_id
          WHERE qq.id = $1 FOR UPDATE OF qq`, [id])).rows;
      if (!q) throw new NotFoundException('That query is not on this council’s register.');
      if (q.status !== 'open') throw new ConflictException(`${q.query_number} is already ${q.status}.`);
      await c.query(
        `UPDATE property.ar_invoice_query
            SET status = 'answered', answered_at = now(), answered_by = $2, answered_by_name = $3,
                answer = $4, outcome = $5, updated_at = now()
          WHERE id = $1`, [id, userId, officerName, answer, outcome]);
      return {
        ok: true,
        note: outcome === 'invoice_stands'
          ? `${q.invoice_number} goes back onto the recovery ladder from today, at the step its age puts it at. The `
            + 'days it spent under query still count towards its age: the clock was stopped for chasing, not for '
            + 'the ledger.'
          : outcome === 'credit_raised'
            ? `Answered. Raise the credit note on the ledger if it has not been raised yet: this record does not move `
              + `money, and ${q.invoice_number} will go back on the ladder for whatever balance remains.`
            : `Answered. ${q.invoice_number} comes off the ladder with the invoice itself.`,
      };
    });
  }

  async withdrawQuery(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [q] = (await c.query(
        `SELECT qq.*, i.invoice_number FROM property.ar_invoice_query qq
           JOIN property.ar_invoice i ON i.id = qq.invoice_id WHERE qq.id = $1 FOR UPDATE OF qq`, [id])).rows;
      if (!q) throw new NotFoundException('That query is not on this council’s register.');
      if (q.status !== 'open') throw new ConflictException(`${q.query_number} is already ${q.status}.`);
      await c.query(
        `UPDATE property.ar_invoice_query
            SET status = 'withdrawn', withdrawn_at = now(), note = COALESCE($2, note), updated_at = now()
          WHERE id = $1`, [id, this.trim(dto.note)]);
      return {
        ok: true,
        note: `Withdrawn, so ${q.invoice_number} goes back onto the recovery ladder. Withdrawn is kept apart from `
          + 'answered on purpose: the debtor took the question back, and the council never gave an answer.',
      };
    });
  }

  // =========================================================================
  // THE HOLD, AND THE REFERRAL
  // =========================================================================
  async hold(council: string, userId: string | null, officerName: string | null, debtorId: string, dto: any) {
    const reason = this.trim(dto.reason);
    const review = this.trim(dto.reviewOn);
    if (!reason) {
      throw new BadRequestException(
        'Give the reason for the hold. A debtor the council has quietly stopped collecting from is a figure an '
        + 'auditor asks about, and the reason is the whole of the answer.');
    }
    if (!review) {
      throw new BadRequestException(
        'Give the date the hold is to be reviewed. A hold put on in March and forgotten is a debt the council has '
        + 'stopped collecting without deciding to, which is why the review date is required rather than offered.');
    }
    if (!officerName) throw new BadRequestException('A hold records who put it on, so your account needs a name on it.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(
        `SELECT id, debtor_number, held_at FROM property.ar_debtor WHERE id = $1 FOR UPDATE`, [debtorId])).rows;
      if (!d) throw new NotFoundException('That debtor is not on this council’s register.');
      if (d.held_at) throw new ConflictException(`${d.debtor_number} is already on hold.`);
      await c.query(
        `UPDATE property.ar_debtor
            SET hold_reason = $2, held_at = now(), held_by = $3, held_by_name = $4,
                hold_review_on = $5::date, updated_at = now()
          WHERE id = $1`, [debtorId, reason, userId, officerName, review]);
      return {
        ok: true,
        note: `${d.debtor_number} is out of the recovery run until ${review}. The debt stays on the ledger, on the `
          + 'statement and in the aged report: a hold stops the letters and nothing else. The worklist brings it '
          + 'back on the review date.',
      };
    });
  }

  async release(council: string, userId: string | null, officerName: string | null, debtorId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(
        `SELECT id, debtor_number, held_at, hold_reason FROM property.ar_debtor WHERE id = $1 FOR UPDATE`,
        [debtorId])).rows;
      if (!d) throw new NotFoundException('That debtor is not on this council’s register.');
      if (!d.held_at) throw new ConflictException(`${d.debtor_number} is not on hold.`);
      await c.query(
        `UPDATE property.ar_debtor
            SET hold_reason = NULL, held_at = NULL, held_by = NULL, held_by_name = NULL,
                hold_review_on = NULL,
                notes = CASE WHEN $2::text IS NULL THEN notes
                        ELSE COALESCE(notes || E'\n', '') || $2 END,
                updated_at = now()
          WHERE id = $1`,
        [debtorId, this.trim(dto.note)
          ? `Hold lifted ${new Date().toISOString().slice(0, 10)} by ${officerName || 'the council'}: ${this.trim(dto.note)}`
          : null]);
      return {
        ok: true,
        note: `${d.debtor_number} is back on the recovery ladder at the step the debt has reached, which will be `
          + 'further along than when the hold went on. The reason the hold was put on is kept in the file note.',
      };
    });
  }

  /**
   * THE END OF THE LADDER IS AN ACT SOMEBODY CARRIES OUT, not a letter this
   * module sends. A mercantile agent, the council's solicitors, a statement of
   * claim in the Local Court: the product cannot do any of those and does not
   * pretend to. What it does is record that it happened, to whom, and under
   * what reference, and then stop writing.
   */
  async refer(council: string, userId: string | null, officerName: string | null, debtorId: string, dto: any) {
    const to = this.trim(dto.referredTo);
    if (!to) {
      throw new BadRequestException(
        'Say who the debt has been referred to. "Referred for recovery" with nobody named is a debtor the council '
        + 'has stopped writing to and cannot say why, and the next officer rings the wrong agent.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(
        `SELECT d.id, d.debtor_number, d.referred_at FROM property.ar_debtor d WHERE d.id = $1 FOR UPDATE`,
        [debtorId])).rows;
      if (!d) throw new NotFoundException('That debtor is not on this council’s register.');
      if (d.referred_at) throw new ConflictException(`${d.debtor_number} has already been referred.`);
      const [ch] = (await c.query(`SELECT * FROM property.ar_chaseable($1)`, [debtorId])).rows;
      const [st] = (await c.query(
        `SELECT code, name, is_referral FROM property.ar_dunning_stage
          WHERE id = property.ar_stage_for($1, $2)`, [ch?.oldest_days ?? 0, ch?.overdue ?? 0])).rows;
      if (!st || st.is_referral !== true) {
        throw new ConflictException(
          'This debtor is not at the end of the council’s ladder yet'
          + (st ? `: they are at "${st.name}".` : ' and is below the amount this council chases.')
          + ' A debt referred before the policy says so is a cost the council has incurred against its own policy, '
          + 'which is the thing a referral has to be able to withstand. Change the ladder if the policy has changed.');
      }
      await c.query(
        `UPDATE property.ar_debtor
            SET referred_at = now(), referred_to = $2, referred_ref = $3, updated_at = now()
          WHERE id = $1`, [debtorId, to, this.trim(dto.referredRef)]);
      return {
        ok: true, overdue: round2(ch?.overdue ?? 0),
        note: `${d.debtor_number} is recorded as referred to ${to} and comes out of the recovery run: a further `
          + 'notice from the council would cut across whoever is now acting. Receipts, credit notes and the '
          + 'statement all carry on, and the referral cost is charged through Fees & Charges if the council '
          + 'recovers it.',
      };
    });
  }

  /** What one debtor's collections file holds, for the debtor drawer. */
  async forDebtor(council: string, debtorId: string) {
    const [reg, arrangements, queries] = await Promise.all([
      this.register(council),
      this.arrangements(council, { debtorId }),
      this.queries(council, { debtorId, status: 'all' } as any),
    ]);
    const row = (reg.debtors as any[]).find((d) => d.id === debtorId) || null;
    const allQueries = await this.tenant.query(council,
      `SELECT qq.id, qq.query_number AS "queryNumber", qq.status, qq.raised_at AS "raisedAt",
              qq.question, qq.answer, qq.outcome, qq.answered_by_name AS "answeredByName",
              i.invoice_number AS "invoiceNumber", i.balance
         FROM property.ar_invoice_query qq JOIN property.ar_invoice i ON i.id = qq.invoice_id
        WHERE qq.debtor_id = $1 ORDER BY qq.raised_at DESC`, [debtorId]);
    void queries;
    return { position: row, arrangements, queries: allQueries, settings: reg.settings };
  }

  /**
   * The administration fee a step charges, raised through Fees & Charges.
   *
   * It is a FEE and not a number on an action row, because a council's
   * administration charge sits in its adopted fees and charges with a GL account
   * behind it and a figure that changes every July. Raised against the debtor's
   * linked customer record: a debtor with none cannot be charged anything,
   * which is reported on the action row rather than failing a run of four
   * hundred.
   *
   * NO ADOPTED AMOUNT, NO CHARGE, AND THE NOTICE STILL GOES. A step that charges
   * a fee the council has not priced must not raise one for nothing, and must
   * not stop the demand either: the demand is the point and the fee is an
   * addition to it.
   */
  async raiseStageFee(c: any, userId: string | null,
                      d: { id: string; debtorNumber: string; stageId: string | null; stageLabel: string }):
                      Promise<string | null> {
    if (!d.stageId) return null;
    const [st] = (await c.query(
      `SELECT fee_id FROM property.ar_dunning_stage WHERE id = $1 AND applies_fee`, [d.stageId])).rows;
    if (!st?.fee_id) return null;
    const [dd] = (await c.query(
      `SELECT customer_id FROM property.ar_debtor WHERE id = $1`, [d.id])).rows;
    if (!dd?.customer_id) return null;
    const [fy] = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows;
    if (!fy?.id) return null;
    const [sched] = (await c.query(
      `SELECT COALESCE(amount_inc_gst, amount) AS amount FROM property.fee_schedule
        WHERE fee_id = $1 AND financial_year_id = $2`, [st.fee_id, fy.id])).rows;
    if (!sched || sched.amount === null || sched.amount === undefined) return null;
    const quote = {
      amount: Number(sched.amount), gst: 0, total: Number(sched.amount),
      quantity: 1, unitAmount: Number(sched.amount),
    } as any;
    const charge = await this.fees.raiseFeeOn(c, userId, {
      feeId: st.fee_id, customerId: dd.customer_id, moduleCode: 'ar', sourceRecordId: d.id,
      regarding: `${d.debtorNumber} · ${d.stageLabel} · debt recovery administration fee`,
    }, fy.id, quote);
    return charge.id;
  }
}
