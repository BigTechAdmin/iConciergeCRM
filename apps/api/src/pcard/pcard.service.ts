import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { ApprovalAuthorityService } from '../org/approval-authority.service';
import { hasPermission } from '../auth/auth.decorators';
import { parseDate, splitCsv } from '../finance/statement-parsers';

import { round2 } from '../common/money';
/* =============================================================================
 * PURCHASING CARDS (M10 WP06.01 to WP06.06; migration 0383)
 *
 *   cards         one per officer, with a single-transaction and a monthly
 *                 limit and the account spending defaults to
 *   statements    the bank's card statement imported from CSV; a line is
 *                 loaded once (card and bank reference), a line for a card the
 *                 council does not know is reported, not dropped silently
 *   coding        the cardholder codes each transaction (account, job, GST,
 *                 business purpose) and attaches the receipt (attachments,
 *                 entity pcard_txn)
 *   approval      the cardholder's supervisor, then Finance; never the same
 *                 person, never the cardholder. The supervisor is anybody who
 *                 can decide in the position the cardholder's position reports
 *                 to today: its holder, an acting officer, or a planned
 *                 delegation of kind 'pcard' whose ceiling covers the amount
 *   posting       Finance approval posts the expense and GST against 2160
 *                 Purchasing Card Liability; settling a statement pays 2160
 *                 from the bank
 *   reports       the reconciliation by statement, the monthly listing, and
 *                 what is unreconciled or unposted
 * ========================================================================== */
const LIABILITY = '2160', GST_PAID = '1300', BANK = '1100';

@Injectable()
export class PcardService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService, private readonly authority: ApprovalAuthorityService) {}

  private isFinance(perms: string[]) { return hasPermission(perms, 'pcard.approve') || hasPermission(perms, 'finance.edit'); }

  /* ---- Cards ------------------------------------------------------------------ */
  cards(council: string, user: string | null, perms: string[]) {
    const all = this.isFinance(perms) || hasPermission(perms, 'pcard.manage');
    return this.tenant.query(council,
      `SELECT c.id, c.card_last4 AS "last4", c.holder_name AS "holderName", c.holder_user_id AS "holderUserId", c.single_limit AS "singleLimit", c.monthly_limit AS "monthlyLimit",
              c.default_account_code AS "defaultAccountCode", c.cost_centre_code AS "costCentreCode", c.status, c.status_reason AS "statusReason",
              COALESCE((SELECT sum(t.amount) FROM property.pcard_txn t WHERE t.card_id=c.id AND date_trunc('month', t.txn_date)=date_trunc('month', current_date)),0) AS "spentThisMonth"
         FROM property.pcard_card c WHERE ($1 OR c.holder_user_id=$2) ORDER BY c.holder_name`, [all, user]);
  }

  async saveCard(council: string, user: string | null, dto: any) {
    if (!/^\d{4}$/.test(String(dto.last4 || ''))) throw new BadRequestException('Give the last four digits of the card, and only those.');
    if (!dto.holderUserId) throw new BadRequestException('Choose the cardholder.');
    const single = round2(dto.singleLimit), monthly = round2(dto.monthlyLimit);
    if (!(single > 0) || !(monthly > 0) || single > monthly) throw new BadRequestException('Limits are above nothing, and the single-transaction limit is no more than the monthly limit.');
    if (dto.status && dto.status !== 'active' && !String(dto.statusReason || '').trim()) throw new BadRequestException('Say why the card is suspended or cancelled.');
    return this.tenant.withUser(council, user, async (c) => {
      const u = (await c.query(`SELECT u.display_name, property.gov_actor_employee_id(u.id) AS emp FROM platform.app_user u WHERE u.id=$1`, [dto.holderUserId])).rows[0];
      if (!u) throw new BadRequestException('That cardholder is not a user of this system.');
      if (dto.defaultAccountCode && !(await c.query(`SELECT 1 FROM property.gl_account WHERE code=$1`, [dto.defaultAccountCode])).rowCount) throw new BadRequestException('That default account is not in the chart of accounts.');
      const vals = [dto.last4, dto.holderUserId, u.emp || null, dto.holderName || u.display_name, single, monthly, dto.defaultAccountCode || null, dto.costCentreCode || null, dto.status || 'active', dto.status && dto.status !== 'active' ? dto.statusReason : null, dto.issuedOn || null];
      const id = dto.id
        ? (await c.query(`UPDATE property.pcard_card SET card_last4=$2, holder_user_id=$3, holder_employee_id=$4, holder_name=$5, single_limit=$6, monthly_limit=$7, default_account_code=$8, cost_centre_code=$9, status=$10, status_reason=$11, issued_on=$12 WHERE id=$1 RETURNING id`, [dto.id, ...vals])).rows[0]?.id
        : (await c.query(`INSERT INTO property.pcard_card (card_last4, holder_user_id, holder_employee_id, holder_name, single_limit, monthly_limit, default_account_code, cost_centre_code, status, status_reason, issued_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, vals)).rows[0].id;
      if (!id) throw new NotFoundException('There is no such card.');
      return { id };
    });
  }

  /* ---- Statements (WP06.03) ------------------------------------------------------- */
  /** The bank's card statement as CSV: a card number (or its last four digits),
   *  date, merchant, description, amount and the bank's reference. */
  async importStatement(council: string, user: string | null, dto: any) {
    const content = String(dto.content || '');
    const rows = content.split(/\r?\n/).filter((r) => r.trim());
    if (rows.length < 2) throw new BadRequestException('The statement needs a header row and at least one transaction.');
    const hash = createHash('sha256').update(content).digest('hex');
    const h = splitCsv(rows[0]).map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const col = (...n: string[]) => h.findIndex((x) => n.includes(x));
    const iCard = col('card', 'cardnumber', 'cardno', 'last4', 'cardlast4'), iDate = col('date', 'transactiondate', 'txndate', 'postingdate');
    const iMer = col('merchant', 'supplier', 'merchantname', 'payee'), iDesc = col('description', 'details', 'narrative'), iAmt = col('amount', 'amountaud', 'transactionamount');
    const iRef = col('reference', 'ref', 'transactionid', 'bankreference', 'id'), iGst = col('gst', 'gstamount', 'tax');
    if (iCard < 0 || iDate < 0 || iAmt < 0 || iMer < 0) throw new BadRequestException('The statement needs card, date, merchant and amount columns.');
    const periodEnd = /^\d{4}-\d{2}-\d{2}$/.test(String(dto.periodEnd || '')) ? dto.periodEnd : null;
    if (!periodEnd) throw new BadRequestException('Give the statement period end date.');
    return this.tenant.withUser(council, user, async (c) => {
      if ((await c.query(`SELECT 1 FROM property.pcard_statement WHERE file_hash=$1`, [hash])).rowCount) throw new BadRequestException('This statement file has already been imported.');
      const st = (await c.query(`INSERT INTO property.pcard_statement (statement_ref, period_end, file_name, file_hash, file_total, imported_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [dto.statementRef || `Card statement to ${periodEnd}`, periodEnd, dto.fileName || null, hash, dto.fileTotal == null || dto.fileTotal === '' ? null : round2(dto.fileTotal), user])).rows[0].id;
      const cards = (await c.query(`SELECT id, card_last4, single_limit, default_account_code, cost_centre_code, status FROM property.pcard_card`)).rows;
      const loaded: number[] = []; const problems: any[] = []; let total = 0;
      for (let r = 1; r < rows.length; r++) {
        const f = splitCsv(rows[r]);
        const last4 = String(f[iCard] || '').replace(/\D/g, '').slice(-4);
        const card = cards.find((x: any) => x.card_last4 === last4);
        const date = parseDate(f[iDate]); const amount = round2(String(f[iAmt]).replace(/[$,]/g, ''));
        if (!card) { problems.push({ line: r + 1, reason: `No card ending ${last4 || '?'} is set up` }); continue; }
        if (!date || !amount) { problems.push({ line: r + 1, reason: 'No readable date or amount' }); continue; }
        const ref = iRef >= 0 && f[iRef] ? f[iRef] : createHash('sha1').update(`${last4}|${f[iDate]}|${f[iMer]}|${f[iAmt]}|${r}`).digest('hex').slice(0, 16);
        const gst = iGst >= 0 && f[iGst] !== '' ? round2(String(f[iGst]).replace(/[$,]/g, '')) : 0;
        const ins = await c.query(`INSERT INTO property.pcard_txn (statement_id, card_id, bank_ref, txn_date, supplier, description, amount, gst, account_code, cost_centre_code, over_limit)
                                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (card_id, bank_ref) DO NOTHING RETURNING id`,
          [st, card.id, ref, date, f[iMer] || 'Unknown merchant', iDesc >= 0 ? f[iDesc] || null : null, amount, gst, card.default_account_code, card.cost_centre_code, amount > Number(card.single_limit)]);
        if (!ins.rowCount) { problems.push({ line: r + 1, reason: 'Already imported from an earlier statement' }); continue; }
        await c.query(`INSERT INTO property.pcard_txn_event (txn_id, kind, by_user) VALUES ($1,'imported',$2)`, [ins.rows[0].id, user]);
        loaded.push(r + 1); total = round2(total + amount);
      }
      await c.query(`UPDATE property.pcard_statement SET imported_total=$2, lines=$3 WHERE id=$1`, [st, total, loaded.length]);
      return { id: st, loaded: loaded.length, total, problems, agreesWithFile: dto.fileTotal == null || dto.fileTotal === '' ? null : Math.abs(round2(dto.fileTotal) - total) < 0.005 };
    });
  }

  statements(council: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.statement_ref AS "statementRef", s.period_end AS "periodEnd", s.file_total AS "fileTotal", s.imported_total AS "importedTotal", s.lines, s.status, s.settled_on AS "settledOn",
              count(t.*) FILTER (WHERE t.status='posted')::int AS posted, COALESCE(sum(t.amount) FILTER (WHERE t.status='posted'),0) AS "postedTotal"
         FROM property.pcard_statement s LEFT JOIN property.pcard_txn t ON t.statement_id=s.id GROUP BY s.id ORDER BY s.period_end DESC`);
  }

  /* ---- Transactions ----------------------------------------------------------------- */
  async txns(council: string, user: string | null, perms: string[], q: any) {
    const params: any[] = []; const where: string[] = [];
    const add = (sql: string, v: any) => { params.push(v); where.push(sql.replace('$$', `$${params.length}`)); };
    if (q.status) add(`t.status = $$`, q.status);
    if (q.cardId) add(`t.card_id = $$`, q.cardId);
    if (q.statementId) add(`t.statement_id = $$`, q.statementId);
    if (q.mine === 'true' || !(this.isFinance(perms) || hasPermission(perms, 'pcard.manage') || q.forApproval === 'true')) add(`c.holder_user_id = $$`, user);
    const rows = await this.tenant.query<any>(council,
      `SELECT t.id, t.txn_date AS "txnDate", t.supplier, t.description, t.amount, t.gst, t.account_code AS "accountCode", t.job_id AS "jobId", t.business_purpose AS "businessPurpose",
              t.status, t.returned_reason AS "returnedReason", t.over_limit AS "overLimit", c.holder_name AS cardholder, c.card_last4 AS last4, c.id AS "cardId", c.holder_user_id AS "holderUserId",
              (SELECT count(*)::int FROM property.attachment a WHERE a.entity_code='pcard_txn' AND a.record_id=t.id) AS receipts,
              su.display_name AS "supervisorApprover", fu.display_name AS "financeApprover"
         FROM property.pcard_txn t JOIN property.pcard_card c ON c.id=t.card_id
         LEFT JOIN platform.app_user su ON su.id=t.supervisor_by LEFT JOIN platform.app_user fu ON fu.id=t.finance_by
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.txn_date DESC, t.created_at DESC LIMIT 500`, params);
    if (q.forApproval !== 'true') return rows;
    /* For the approver: only the coded transactions they may decide as supervisor. */
    const out: any[] = [];
    await this.tenant.withUser(council, user, async (c) => {
      for (const r of rows.filter((x) => x.status === 'coded')) if (await this.supervisorRoute(c, user, r.cardId, Number(r.amount)).catch(() => null)) out.push(r);
    });
    return out;
  }

  private async event(c: any, id: string, kind: string, user: string | null, note: string | null = null) {
    await c.query(`INSERT INTO property.pcard_txn_event (txn_id, kind, note, by_user) VALUES ($1,$2,$3,$4)`, [id, kind, note, user]);
  }

  /** The cardholder codes a transaction. */
  async code(council: string, user: string | null, perms: string[], id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT t.*, c.holder_user_id FROM property.pcard_txn t JOIN property.pcard_card c ON c.id=t.card_id WHERE t.id=$1 FOR UPDATE OF t`, [id])).rows[0];
      if (!t) throw new NotFoundException('There is no such transaction.');
      if (t.holder_user_id !== user && !this.isFinance(perms)) throw new ForbiddenException('Only the cardholder codes their own transactions.');
      if (!['imported', 'returned', 'coded'].includes(t.status)) throw new BadRequestException('This transaction has been approved and can no longer be recoded.');
      const acct = String(dto.accountCode || t.account_code || '').trim();
      if (!acct || !(await c.query(`SELECT 1 FROM property.gl_account WHERE code=$1 AND is_active`, [acct])).rowCount) throw new BadRequestException('Choose the account the purchase belongs to.');
      if (!String(dto.businessPurpose || '').trim()) throw new BadRequestException('Say what the purchase was for.');
      const gst = Math.abs(dto.gst == null || dto.gst === '' ? Number(t.gst) : round2(dto.gst));
      if (gst < 0 || gst > round2(Math.abs(Number(t.amount)) / 11) + 0.01) throw new BadRequestException(`GST cannot be more than one eleventh of the amount (${(Math.abs(Number(t.amount)) / 11).toFixed(2)}).`);
      if (dto.requireReceipt !== false && !(await c.query(`SELECT 1 FROM property.attachment WHERE entity_code='pcard_txn' AND record_id=$1`, [id])).rowCount && !String(dto.noReceiptReason || '').trim())
        throw new BadRequestException('Attach the receipt, or say why there is none.');
      await c.query(`UPDATE property.pcard_txn SET account_code=$2, job_id=$3, gst=$4, business_purpose=$5, cost_centre_code=COALESCE($6, cost_centre_code), status='coded', returned_reason=NULL, coded_by=$7, coded_at=now() WHERE id=$1`,
        [id, acct, dto.jobId || null, Math.sign(Number(t.amount)) * Math.abs(gst), String(dto.businessPurpose).trim(), dto.costCentreCode || null, user]);
      await this.event(c, id, 'coded', user, dto.noReceiptReason ? `No receipt: ${dto.noReceiptReason}` : null);
      return { id, status: 'coded' };
    });
  }

  /** May this user approve as the cardholder's supervisor, and by what route? */
  private async supervisorRoute(c: any, user: string | null, cardId: string, amount: number): Promise<string> {
    const card = (await c.query(`SELECT c.holder_user_id, e.position_id, p.reports_to_id FROM property.pcard_card c LEFT JOIN property.employee e ON e.id=COALESCE(c.holder_employee_id, property.gov_actor_employee_id(c.holder_user_id)) LEFT JOIN property.position p ON p.id=e.position_id WHERE c.id=$1`, [cardId])).rows[0];
    if (!card) throw new NotFoundException('There is no such card.');
    if (card.holder_user_id === user) throw new ForbiddenException('A cardholder cannot approve their own transactions.');
    if (!card.reports_to_id) throw new BadRequestException('The cardholder has no position on the organisation chart with a supervisor above it, so nobody can approve as their supervisor.');
    const me = await this.authority.actorEmployee(c, user);
    if (!me.id) throw new ForbiddenException('You are not on the organisation chart, so you cannot approve as a supervisor.');
    const seats = await this.authority.positionsFor(c, me.id, 'pcard', amount);
    const seat = seats.find((s) => s.positionId === card.reports_to_id);
    if (!seat) throw new ForbiddenException('Only the cardholder\'s supervisor, or the officer acting in that position, can give the first approval.');
    if (seat.via === 'planned_delegation' && seat.limit < amount) throw new ForbiddenException(`Your delegation covers up to $${seat.limit.toFixed(2)}.`);
    return seat.via;
  }

  async supervisorApprove(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT * FROM property.pcard_txn WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!t) throw new NotFoundException('There is no such transaction.');
      if (t.status !== 'coded') throw new BadRequestException('Only a coded transaction waits for the supervisor.');
      const via = await this.supervisorRoute(c, user, t.card_id, Math.abs(Number(t.amount)));
      if (dto.decision === 'return') {
        if (!String(dto.note || '').trim()) throw new BadRequestException('Say what the cardholder needs to fix.');
        await c.query(`UPDATE property.pcard_txn SET status='returned', returned_reason=$2 WHERE id=$1`, [id, dto.note]);
        await this.event(c, id, 'returned by supervisor', user, dto.note);
        return { id, status: 'returned' };
      }
      await c.query(`UPDATE property.pcard_txn SET status='supervisor_approved', supervisor_by=$2, supervisor_at=now(), supervisor_via=$3 WHERE id=$1`, [id, user, via]);
      await this.event(c, id, 'supervisor approved', user, via === 'self' ? dto.note || null : `As ${via.replace(/_/g, ' ')}${dto.note ? `: ${dto.note}` : ''}`);
      return { id, status: 'supervisor_approved', via };
    });
  }

  /** Finance's approval posts the transaction. Neither the cardholder nor the
   *  supervisor who approved it may give it. */
  async financeApprove(council: string, user: string | null, perms: string[], id: string, dto: any) {
    if (!this.isFinance(perms)) throw new ForbiddenException('Finance approval needs pcard.approve.');
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT t.*, c.holder_user_id, c.card_last4, c.holder_name FROM property.pcard_txn t JOIN property.pcard_card c ON c.id=t.card_id WHERE t.id=$1 FOR UPDATE OF t`, [id])).rows[0];
      if (!t) throw new NotFoundException('There is no such transaction.');
      if (t.status !== 'supervisor_approved') throw new BadRequestException('Finance approves a transaction after the supervisor has.');
      if (t.holder_user_id === user || t.supervisor_by === user) throw new ForbiddenException('Finance approval is given by somebody other than the cardholder and the supervisor.');
      if (dto.decision === 'return') {
        if (!String(dto.note || '').trim()) throw new BadRequestException('Say what needs fixing.');
        await c.query(`UPDATE property.pcard_txn SET status='returned', returned_reason=$2, supervisor_by=NULL, supervisor_at=NULL WHERE id=$1`, [id, dto.note]);
        await this.event(c, id, 'returned by finance', user, dto.note);
        return { id, status: 'returned' };
      }
      const amt = round2(t.amount), gst = round2(t.gst), net = round2(amt - gst);
      const narr = `Card ${t.card_last4} ${t.holder_name}: ${t.supplier}`.slice(0, 200);
      const lines = amt >= 0
        ? [{ accountCode: t.account_code, debit: net, credit: 0, narration: narr, jobId: t.job_id, costCentreCode: t.cost_centre_code }, ...(gst ? [{ accountCode: GST_PAID, debit: gst, credit: 0, narration: `GST ${narr}` }] : []), { accountCode: LIABILITY, debit: 0, credit: amt, narration: narr }]
        : [{ accountCode: LIABILITY, debit: -amt, credit: 0, narration: narr }, { accountCode: t.account_code, debit: 0, credit: -net, narration: narr, jobId: t.job_id, costCentreCode: t.cost_centre_code }, ...(gst ? [{ accountCode: GST_PAID, debit: 0, credit: -gst, narration: `GST ${narr}` }] : [])];
      const jr = await this.finance.postSubledgerJournal(c, user, { date: String(t.txn_date instanceof Date ? t.txn_date.toISOString().slice(0, 10) : t.txn_date).slice(0, 10), narration: narr, source: 'pcard', lines });
      await c.query(`UPDATE property.pcard_txn SET status='posted', finance_by=$2, finance_at=now(), journal_id=$3 WHERE id=$1`, [id, user, jr.id]);
      await this.event(c, id, 'finance approved and posted', user, dto.note || null);
      return { id, status: 'posted', journalNumber: jr.journalNumber };
    });
  }

  history(council: string, id: string) {
    return this.tenant.query(council, `SELECT e.kind, e.note, e.at, u.display_name AS "by" FROM property.pcard_txn_event e LEFT JOIN platform.app_user u ON u.id=e.by_user WHERE e.txn_id=$1 ORDER BY e.at`, [id]);
  }

  /** Pay the statement: the bank settles the card liability. Only once every
   *  line on it is posted. */
  async settle(council: string, user: string | null, perms: string[], id: string, dto: any) {
    if (!this.isFinance(perms)) throw new ForbiddenException('Settling a statement needs pcard.approve.');
    return this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(`SELECT * FROM property.pcard_statement WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!s) throw new NotFoundException('There is no such statement.');
      if (s.status === 'settled') throw new BadRequestException('This statement has been settled.');
      const open = (await c.query(`SELECT count(*)::int AS n FROM property.pcard_txn WHERE statement_id=$1 AND status <> 'posted'`, [id])).rows[0].n;
      if (open) throw new BadRequestException(`${open} transaction(s) on this statement are not yet coded and approved by both the supervisor and Finance.`);
      const total = round2((await c.query(`SELECT COALESCE(sum(amount),0) AS v FROM property.pcard_txn WHERE statement_id=$1`, [id])).rows[0].v);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(dto.date || '')) ? dto.date : new Date().toISOString().slice(0, 10);
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `Purchasing card statement ${s.statement_ref}`, source: 'pcard', lines: [
        { accountCode: LIABILITY, debit: total, credit: 0 }, { accountCode: dto.bankAccountCode || BANK, debit: 0, credit: total }] });
      await c.query(`UPDATE property.pcard_statement SET status='settled', settled_on=$2, settle_journal_id=$3 WHERE id=$1`, [id, date, jr.id]);
      return { id, settled: total, journalNumber: jr.journalNumber };
    });
  }

  /* ---- Reports (WP06.04, WP06.05, WP06.06) ----------------------------------------- */
  async reconciliation(council: string, id: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT id, statement_ref AS "statementRef", period_end AS "periodEnd", file_total AS "fileTotal", imported_total AS "importedTotal", status, settled_on AS "settledOn" FROM property.pcard_statement WHERE id=$1`, [id]);
    if (!s) throw new NotFoundException('There is no such statement.');
    const byStatus = await this.tenant.query<any>(council, `SELECT status, count(*)::int AS n, COALESCE(sum(amount),0) AS total FROM property.pcard_txn WHERE statement_id=$1 GROUP BY status`, [id]);
    const byCard = await this.tenant.query<any>(council,
      `SELECT c.holder_name AS cardholder, c.card_last4 AS last4, count(*)::int AS n, sum(t.amount) AS total, count(*) FILTER (WHERE t.status='posted')::int AS posted,
              count(*) FILTER (WHERE t.over_limit)::int AS "overLimit", count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM property.attachment a WHERE a.entity_code='pcard_txn' AND a.record_id=t.id))::int AS "noReceipt"
         FROM property.pcard_txn t JOIN property.pcard_card c ON c.id=t.card_id WHERE t.statement_id=$1 GROUP BY c.id ORDER BY c.holder_name`, [id]);
    const posted = round2(byStatus.filter((b) => b.status === 'posted').reduce((t, b) => t + Number(b.total), 0));
    const [liab] = await this.tenant.query<any>(council, `SELECT COALESCE(sum(e.credit - e.debit),0) AS v FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' WHERE a.code=$1`, [LIABILITY]);
    return { ...s, fileTotal: s.fileTotal == null ? null : round2(s.fileTotal), importedTotal: round2(s.importedTotal), fileAgrees: s.fileTotal == null ? null : Math.abs(round2(s.fileTotal) - round2(s.importedTotal)) < 0.005,
      byStatus: byStatus.map((b) => ({ ...b, total: round2(b.total) })), byCard: byCard.map((b) => ({ ...b, total: round2(b.total) })), posted, unposted: round2(Number(s.importedTotal) - posted), liabilityBalance: round2(liab?.v) };
  }

  async monthly(council: string, q: any) {
    const month = /^\d{4}-\d{2}$/.test(String(q.month || '')) ? q.month : new Date().toISOString().slice(0, 7);
    const rows = await this.tenant.query<any>(council,
      `SELECT t.txn_date AS "txnDate", t.supplier, t.description, t.amount, t.gst, t.account_code AS "accountCode", c.holder_name AS cardholder, c.card_last4 AS last4, t.status, t.business_purpose AS "businessPurpose"
         FROM property.pcard_txn t JOIN property.pcard_card c ON c.id=t.card_id WHERE to_char(t.txn_date, 'YYYY-MM') = $1 ORDER BY t.txn_date, c.holder_name`, [month]);
    return { month, rows, total: round2(rows.reduce((t, r) => t + Number(r.amount), 0)) };
  }

  async unreconciled(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT t.txn_date AS "txnDate", t.supplier, t.amount, c.holder_name AS cardholder, c.card_last4 AS last4, t.status, s.statement_ref AS statement, (current_date - t.txn_date) AS "daysOld",
              CASE t.status WHEN 'imported' THEN 'Waiting for the cardholder to code it' WHEN 'returned' THEN 'Returned to the cardholder: ' || COALESCE(t.returned_reason,'') WHEN 'coded' THEN 'Waiting for the supervisor' WHEN 'supervisor_approved' THEN 'Waiting for Finance' END AS "waitingFor"
         FROM property.pcard_txn t JOIN property.pcard_card c ON c.id=t.card_id LEFT JOIN property.pcard_statement s ON s.id=t.statement_id
        WHERE t.status <> 'posted' ORDER BY t.txn_date`);
    return { rows, total: round2(rows.reduce((t, r) => t + Number(r.amount), 0)), byStatus: ['imported', 'returned', 'coded', 'supervisor_approved'].map((st) => ({ status: st, n: rows.filter((r) => r.status === st).length })) };
  }
}
