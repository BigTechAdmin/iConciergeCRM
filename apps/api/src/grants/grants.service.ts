import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { ArService } from '../ar/ar.service';
import { ApService } from '../ap/ap.service';
import { buildXlsx } from '../common/xlsx';

import { round2 } from '../common/money';
const STATUSES = ['application', 'submitted', 'approved', 'declined', 'active', 'completed', 'acquitted', 'cancelled'];
const STATUS_DATE: Record<string, string> = { submitted: 'submitted_date', approved: 'approved_date', declined: 'declined_date', acquitted: 'acquitted_date' };
const fyOf = (d: string) => { const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)); const s = m >= 7 ? y : y - 1; return { code: `${s}/${String((s + 1) % 100).padStart(2, '0')}`, from: `${s}-07-01`, to: `${s + 1}-06-30` }; };

const num = (v: any) => (v == null || v === '' ? 0 : Number(v));

/**
 * Grants register (operating & capital). Tracks each grant's funder, agreement,
 * type, purpose and conditions; recognises money received in the general ledger
 * (Dr Cash at Bank / Cr the grant income account); records expenditure against
 * the grant for acquittal; and reports UNSPENT grants (received − spent) which a
 * council discloses as externally restricted.
 */
@Injectable()
export class GrantsService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService, private readonly ar: ArService, private readonly ap: ApService) {}

  list(council: string, status?: string) {
    const where = status ? `WHERE g.status=$1` : '';
    return this.tenant.query(council,
      `SELECT g.id, g.reference, g.title, g.funder, g.program, g.grant_type AS "grantType", g.amount, g.direction, g.project_code AS "projectCode", g.budget_year AS "budgetYear",
              g.fund, g.status, g.start_date AS "startDate", g.end_date AS "endDate",
              COALESCE((SELECT sum(amount) FILTER (WHERE txn_type='receipt') FROM property.grant_transaction t WHERE t.grant_id=g.id),0) AS received,
              COALESCE((SELECT sum(amount) FILTER (WHERE txn_type='expenditure') FROM property.grant_transaction t WHERE t.grant_id=g.id),0) AS spent
         FROM property.grant_award g ${where} ORDER BY g.status, g.title`,
      status ? [status] : []).then((rows: any[]) => rows.map((r) => {
        const received = round2(num(r.received)), spent = round2(num(r.spent));
        return { id: r.id, reference: r.reference, title: r.title, funder: r.funder, program: r.program, grantType: r.grantType, amount: round2(num(r.amount)), fund: r.fund, status: r.status, startDate: r.startDate, endDate: r.endDate, received, spent, unspent: round2(received - spent), direction: r.direction, projectCode: r.projectCode, budgetYear: r.budgetYear };
      }));
  }

  async get(council: string, id: string) {
    const g = (await this.tenant.query<any>(council,
      `SELECT id, reference, title, funder, program, grant_type AS "grantType", agreement_reference AS "agreementReference",
              amount, purpose, conditions, start_date AS "startDate", end_date AS "endDate", fund, income_account_code AS "incomeAccountCode", status, notes,
              funder_id AS "funderId", direction, recipient_customer_id AS "recipientCustomerId", recipient_creditor_id AS "recipientCreditorId",
              responsible_officer_id AS "responsibleOfficerId", project_code AS "projectCode", asset_id AS "assetId", council_contribution AS "councilContribution",
              budget_year AS "budgetYear", expense_account_code AS "expenseAccountCode", application_date AS "applicationDate", submitted_date AS "submittedDate",
              approved_date AS "approvedDate", declined_date AS "declinedDate", acquittal_due_date AS "acquittalDueDate", acquitted_date AS "acquittedDate",
              aasb1058_capital AS "aasb1058Capital", liability_account_code AS "liabilityAccountCode"
         FROM property.grant_award WHERE id=$1`, [id]))[0];
    if (!g) throw new NotFoundException('Grant not found');
    const txns = await this.tenant.query(council,
      `SELECT id, txn_type AS "txnType", amount, txn_date AS "txnDate", description, journal_id AS "journalId"
         FROM property.grant_transaction WHERE grant_id=$1 ORDER BY txn_date, created_at`, [id]);
    const received = round2((txns as any[]).filter((t) => t.txnType === 'receipt').reduce((s, t) => s + num(t.amount), 0));
    const spent = round2((txns as any[]).filter((t) => t.txnType === 'expenditure').reduce((s, t) => s + num(t.amount), 0));
    const recognised = round2((txns as any[]).filter((t) => t.txnType === 'recognition').reduce((s, t) => s + num(t.amount), 0));
    return { ...g, amount: round2(num(g.amount)), transactions: txns, received, spent, unspent: round2(received - spent),
      ...(g.aasb1058Capital ? { recognised, deferred: round2(received - recognised) } : {}) };
  }

  async save(council: string, user: string | null, dto: any) {
    if (!dto.title) throw new BadRequestException('Enter the grant title');
    return this.tenant.withUser(council, user, async (c) => {
      const f: Record<string, any> = {
        title: dto.title, funder: dto.funder || null, program: dto.program || null,
        grant_type: dto.grantType === 'capital' ? 'capital' : 'operating', agreement_reference: dto.agreementReference || null,
        amount: round2(dto.amount), purpose: dto.purpose || null, conditions: dto.conditions || null,
        start_date: dto.startDate || null, end_date: dto.endDate || null, fund: dto.fund || 'general',
        income_account_code: dto.incomeAccountCode || '4500', notes: dto.notes || null,
        funder_id: dto.funderId || null, direction: dto.direction === 'provided' ? 'provided' : 'received',
        recipient_customer_id: dto.recipientCustomerId || null, recipient_creditor_id: dto.recipientCreditorId || null,
        responsible_officer_id: dto.responsibleOfficerId || null, project_code: dto.projectCode || null, asset_id: dto.assetId || null,
        council_contribution: round2(dto.councilContribution || 0), budget_year: dto.budgetYear || null,
        /* ML-07, AASB 1058: a capital grant to build or buy an asset the council
           will control is held as a liability until it is spent on the asset. */
        aasb1058_capital: dto.grantType === 'capital' && dto.aasb1058Capital === true,
        liability_account_code: String(dto.liabilityAccountCode || '2460'),
        expense_account_code: dto.expenseAccountCode || '5600', application_date: dto.applicationDate || null, acquittal_due_date: dto.acquittalDueDate || null,
      };
      if (f.funder_id && !f.funder) f.funder = (await c.query(`SELECT name FROM property.grant_funder WHERE id=$1`, [f.funder_id])).rows[0]?.name || null;
      if (dto.status && STATUSES.includes(dto.status) && !dto.id) (f as any).status = dto.status;
      if (dto.id) {
        const keys = Object.keys(f);
        await c.query(`UPDATE property.grant_award SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1`, [dto.id, ...keys.map((k) => f[k])]);
        return { id: dto.id };
      }
      const ref = dto.reference || (await c.query(`SELECT meta.next_sequence_value('GRANT_NUMBER') AS n`)).rows[0].n;
      const keys = Object.keys(f);
      const cols = ['reference', 'created_by', ...keys];
      const vals = [ref, user, ...keys.map((k) => f[k])];
      const ins = await c.query(`INSERT INTO property.grant_award (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`, vals);
      return { id: ins.rows[0].id, reference: ref };
    });
  }

  /** Record grant money received; posts Dr Cash at Bank / Cr the grant income account. */
  async receiveFunds(council: string, user: string | null, id: string, dto: { amount: number; date?: string; description?: string; postToGl?: boolean }) {
    const amount = round2(dto.amount);
    if (amount <= 0) throw new BadRequestException('Enter the amount received');
    return this.tenant.withUser(council, user, async (c) => {
      const g = (await c.query(`SELECT g.reference, g.title, g.fund, g.income_account_code, g.direction, g.aasb1058_capital, g.liability_account_code, f.receipt_method, f.name AS funder FROM property.grant_award g LEFT JOIN property.grant_funder f ON f.id=g.funder_id WHERE g.id=$1`, [id])).rows[0];
      if (!g) throw new NotFoundException('Grant not found');
      if (g.direction === 'provided') throw new BadRequestException('This is a grant the council provides. Pay it to the recipient instead.');
      if (g.receipt_method === 'invoice') throw new BadRequestException(`${g.funder} is invoiced for its grants. Raise a claim, and the money is recorded as received when the invoice is paid.`);
      let journalId: string | null = null;
      if (dto.postToGl !== false) {
        const jr = await this.finance.postSubledgerJournal(c, user, {
          date: dto.date || undefined,
          narration: `Grant received — ${g.reference} ${g.title}`.slice(0, 200),
          source: 'grants', fund: g.fund || 'general',
          lines: [
            { accountCode: '1100', debit: amount, credit: 0 },
            /* AASB 1058: a capital grant's money is a liability until it is spent. */
            { accountCode: g.aasb1058_capital ? await this.liabilityAccount(c, g.liability_account_code) : (g.income_account_code || '4500'), debit: 0, credit: amount },
          ],
        });
        journalId = jr?.id || null;
      }
      await c.query(`INSERT INTO property.grant_transaction (grant_id, txn_type, amount, txn_date, description, journal_id, created_by) VALUES ($1,'receipt',$2,COALESCE($3::date,current_date),$4,$5,$6)`,
        [id, amount, dto.date || null, dto.description || 'Grant funds received', journalId, user]);
      return { id, received: amount, journalId };
    });
  }

  /** Record expenditure against the grant (for acquittal). The operating expense
   *  itself is posted via AP; this draws the grant down and reduces the unspent
   *  (restricted) balance. */
  async recordExpenditure(council: string, user: string | null, id: string, dto: { amount: number; date?: string; description?: string; jobId?: string }) {
    const amount = round2(dto.amount);
    if (amount <= 0) throw new BadRequestException('Enter the expenditure amount');
    return this.tenant.withUser(council, user, async (c) => {
      const g = (await c.query(`SELECT id, reference, title, fund, income_account_code, aasb1058_capital, liability_account_code FROM property.grant_award WHERE id=$1`, [id])).rows[0];
      if (!g) throw new NotFoundException('Grant not found');
      await c.query(`INSERT INTO property.grant_transaction (grant_id, txn_type, amount, txn_date, description, created_by, job_id) VALUES ($1,'expenditure',$2,COALESCE($3::date,current_date),$4,$5,$6)`,
        [id, amount, dto.date || null, dto.description || 'Grant expenditure', user, dto.jobId || null]);
      /* AASB 1058: spending on the asset is what satisfies the obligation, so
         that much of the liability becomes income, never more than was
         received and is still held. */
      let recognised = 0, journalId: string | null = null;
      if (g.aasb1058_capital) {
        const held = Number((await c.query(
          `SELECT COALESCE(sum(amount) FILTER (WHERE txn_type='receipt'),0) - COALESCE(sum(amount) FILTER (WHERE txn_type='recognition'),0) AS v FROM property.grant_transaction WHERE grant_id=$1`, [id])).rows[0].v);
        recognised = round2(Math.max(0, Math.min(amount, held)));
        if (recognised > 0) {
          const jr = await this.finance.postSubledgerJournal(c, user, {
            date: dto.date || undefined, narration: `AASB 1058 income recognised as spent, ${g.reference} ${g.title}`.slice(0, 200), source: 'grants', fund: g.fund || 'general',
            lines: [
              { accountCode: await this.liabilityAccount(c, g.liability_account_code), debit: recognised, credit: 0 },
              { accountCode: g.income_account_code || '4500', debit: 0, credit: recognised },
            ],
          });
          journalId = jr?.id || null;
          await c.query(`INSERT INTO property.grant_transaction (grant_id, txn_type, amount, txn_date, description, journal_id, created_by) VALUES ($1,'recognition',$2,COALESCE($3::date,current_date),$4,$5,$6)`,
            [id, recognised, dto.date || null, 'Income recognised as the grant was spent on the asset (AASB 1058)', journalId, user]);
        }
      }
      return { id, spent: amount, ...(g.aasb1058_capital ? { recognised, recognitionJournalId: journalId } : {}) };
    });
  }

  /** The lifecycle: application, submitted, approved or declined, active,
   *  completed, acquitted (or cancelled), each step stamped with its date. */
  async setStatus(council: string, user: string | null, id: string, status: string, date?: string) {
    if (!STATUSES.includes(status)) throw new BadRequestException('Invalid status');
    const NEXT: Record<string, string[]> = { application: ['submitted', 'cancelled'], submitted: ['approved', 'declined', 'cancelled'], approved: ['active', 'cancelled'], declined: [], active: ['completed', 'cancelled'], completed: ['acquitted', 'active'], acquitted: [], cancelled: [] };
    return this.tenant.withUser(council, user, async (c) => {
      const g = (await c.query(`SELECT status FROM property.grant_award WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!g) throw new NotFoundException('Grant not found');
      if (!(NEXT[g.status] || []).includes(status)) throw new BadRequestException(`A grant that is ${g.status} cannot become ${status}.`);
      const col = STATUS_DATE[status];
      await c.query(`UPDATE property.grant_award SET status=$2${col ? `, ${col}=COALESCE($3::date,current_date)` : ''} WHERE id=$1`, col ? [id, status, date || null] : [id, status]);
      return { id, status };
    });
  }

  /* ---- Funders (WP02.03) ------------------------------------------------------ */
  funders(council: string) {
    return this.tenant.query(council,
      `SELECT f.id, f.name, f.abn, f.receipt_method AS "receiptMethod", f.ar_debtor_id AS "arDebtorId", d.name AS "debtorName", f.report_format AS "reportFormat", f.is_active AS "isActive",
              (SELECT count(*) FROM property.grant_award g WHERE g.funder_id=f.id)::int AS grants
         FROM property.grant_funder f LEFT JOIN property.ar_debtor d ON d.id=f.ar_debtor_id ORDER BY f.name`);
  }

  async saveFunder(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('Enter the funder\'s name.');
    const method = dto.receiptMethod === 'invoice' ? 'invoice' : 'direct';
    if (method === 'invoice' && !dto.arDebtorId) throw new BadRequestException('A funder that is invoiced needs its debtor record in accounts receivable.');
    const format = ['standard', 'r2r', 'lrci', 'mrwa', 'dlgsci', 'environment', 'grants_commission'].includes(dto.reportFormat) ? dto.reportFormat : 'standard';
    return this.tenant.withUser(council, user, async (c) => {
      const vals = [name, dto.abn || null, method, dto.arDebtorId || null, format, dto.notes || null, dto.isActive !== false];
      if (dto.id) {
        const r = await c.query(`UPDATE property.grant_funder SET name=$2, abn=$3, receipt_method=$4, ar_debtor_id=$5, report_format=$6, notes=$7, is_active=$8 WHERE id=$1 RETURNING id`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('There is no such funder.');
        await c.query(`UPDATE property.grant_award SET funder=$2 WHERE funder_id=$1`, [dto.id, name]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.grant_funder (name, abn, receipt_method, ar_debtor_id, report_format, notes, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (name) DO NOTHING RETURNING id`, vals);
      if (!r.rowCount) throw new BadRequestException(`There is already a funder called ${name}.`);
      return { id: r.rows[0].id };
    });
  }

  /** The liability account a capital grant is held in, refused in a sentence when it is missing. */
  private async liabilityAccount(c: any, code: string | null): Promise<string> {
    const k = String(code || '2460');
    /* The default account is made the first time it is needed: a chart of
       accounts loaded after migration 0469 would not otherwise have it. */
    if (k === '2460') {
      await c.query(`INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, sort_order, parent_code)
                     SELECT '2460', 'Unspent Capital Grants (AASB 1058)', 'liability', 'credit', false, 87, (SELECT code FROM property.gl_account WHERE code='2000')
                      WHERE NOT EXISTS (SELECT 1 FROM property.gl_account WHERE code='2460')`);
    }
    const a = (await c.query(`SELECT code, account_type FROM property.gl_account WHERE code=$1`, [k])).rows[0];
    if (!a) throw new BadRequestException(`This is a capital grant under AASB 1058, so its money is held in a liability account until it is spent, and account ${k} is not in the chart of accounts. Add it, or choose another liability account on the grant.`);
    if (a.account_type !== 'liability') throw new BadRequestException(`Account ${k} is not a liability account, so a capital grant under AASB 1058 cannot be held in it.`);
    return a.code;
  }

  /** ML-07: capital grants under AASB 1058, as at a date: what was received,
   *  what has been recognised as income as it was spent, and what is still
   *  held as a liability (for the note on unspent capital grants). */
  async aasb1058(council: string, asAt?: string) {
    const at = /^\d{4}-\d{2}-\d{2}$/.test(String(asAt || '')) ? asAt : new Date().toISOString().slice(0, 10);
    const rows = await this.tenant.query<any>(council,
      `SELECT g.id, g.reference, g.title, g.funder, g.amount, g.liability_account_code AS "liabilityAccountCode", g.asset_id AS "assetId",
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_type='receipt' AND t.txn_date <= $1::date),0) AS received,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_type='expenditure' AND t.txn_date <= $1::date),0) AS spent,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_type='recognition' AND t.txn_date <= $1::date),0) AS recognised
         FROM property.grant_award g LEFT JOIN property.grant_transaction t ON t.grant_id = g.id
        WHERE g.aasb1058_capital GROUP BY g.id ORDER BY g.reference`, [at]);
    const out = rows.map((r) => ({ ...r, amount: round2(num(r.amount)), received: round2(num(r.received)), spent: round2(num(r.spent)), recognised: round2(num(r.recognised)), heldAsLiability: round2(num(r.received) - num(r.recognised)) }));
    const tot = (k: string) => round2(out.reduce((s: number, r: any) => s + Number(r[k]), 0));
    return { asAt: at, grants: out, totals: { received: tot('received'), recognised: tot('recognised'), heldAsLiability: tot('heldAsLiability') },
      basis: 'AASB 1058 Income of Not-for-Profit Entities, paragraphs 15 to 17: a transfer to acquire or construct a recognisable non-financial asset the council will control is recognised as a liability when received and as income as the council satisfies its obligations, measured here by expenditure on the asset.' };
  }

  /** A claim on an invoiced funder: an AR invoice to the funder's debtor record,
   *  crediting the grant's income account. The grant records the money as
   *  received when the invoice is paid (trigger, migration 0373). */
  async raiseClaim(council: string, user: string | null, id: string, dto: any) {
    const amount = round2(dto.amount);
    if (!(amount > 0)) throw new BadRequestException('Enter the amount to claim.');
    return this.tenant.withUser(council, user, async (c) => {
      const g = (await c.query(`SELECT g.*, f.receipt_method, f.ar_debtor_id, f.name AS funder_name FROM property.grant_award g LEFT JOIN property.grant_funder f ON f.id=g.funder_id WHERE g.id=$1`, [id])).rows[0];
      if (!g) throw new NotFoundException('Grant not found');
      if (g.receipt_method !== 'invoice' || !g.ar_debtor_id) throw new BadRequestException('This grant\'s funder pays directly. Record the money received instead.');
      if (!['approved', 'active', 'completed'].includes(g.status)) throw new BadRequestException('A claim is raised on an approved or active grant.');
      const claimed = Number((await c.query(`SELECT COALESCE(sum(amount),0) AS v FROM property.grant_claim WHERE grant_id=$1 AND status<>'cancelled'`, [id])).rows[0].v);
      const direct = Number((await c.query(`SELECT COALESCE(sum(amount),0) AS v FROM property.grant_transaction WHERE grant_id=$1 AND txn_type='receipt' AND ar_invoice_id IS NULL`, [id])).rows[0].v);
      if (claimed + direct + amount > Number(g.amount) + 0.001) throw new BadRequestException(`That would claim more than the ${round2(g.amount).toFixed(2)} awarded; ${round2(claimed + direct).toFixed(2)} is already claimed.`);
      const inv = await this.ar.createInvoiceTx(c, user, { debtorId: g.ar_debtor_id, description: `Grant claim, ${g.reference} ${g.title}`.slice(0, 200),
        lines: [{ description: dto.description || `Claim on ${g.program || g.title}`, quantity: 1, unitPrice: amount, taxable: dto.taxable === true,
          revenueAccountCode: g.aasb1058_capital ? await this.liabilityAccount(c, g.liability_account_code) : (g.income_account_code || '4500') }] });
      await c.query(`INSERT INTO property.grant_claim (grant_id, amount, description, ar_invoice_id, invoice_number, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [id, amount, dto.description || null, inv.id, inv.invoiceNumber, user]);
      return { id, invoiceNumber: inv.invoiceNumber, amount };
    });
  }

  claims(council: string, id: string) {
    return this.tenant.query(council, `SELECT id, amount, description, invoice_number AS "invoiceNumber", status, created_at AS "createdAt" FROM property.grant_claim WHERE grant_id=$1 ORDER BY created_at`, [id]);
  }

  /** A grant the council provides is paid as an AP bill to the recipient
   *  (WP02.19), debiting the grant's expense account. */
  async payProvided(council: string, user: string | null, id: string, dto: any) {
    const amount = round2(dto.amount);
    if (!(amount > 0)) throw new BadRequestException('Enter the amount to pay.');
    return this.tenant.withUser(council, user, async (c) => {
      const g = (await c.query(`SELECT * FROM property.grant_award WHERE id=$1`, [id])).rows[0];
      if (!g) throw new NotFoundException('Grant not found');
      if (g.direction !== 'provided') throw new BadRequestException('Only a grant the council provides is paid out.');
      if (!g.recipient_creditor_id) throw new BadRequestException('Link the recipient\'s creditor record first; a grant is paid only to a creditor.');
      if (!['approved', 'active'].includes(g.status)) throw new BadRequestException('A grant is paid once it is approved.');
      const paid = Number((await c.query(`SELECT COALESCE(sum(amount),0) AS v FROM property.grant_transaction WHERE grant_id=$1 AND txn_type='expenditure'`, [id])).rows[0].v);
      if (paid + amount > Number(g.amount) + 0.001) throw new BadRequestException(`That would pay more than the ${round2(g.amount).toFixed(2)} granted.`);
      const bill = await this.ap.createInvoiceTx(c, user, { creditorId: g.recipient_creditor_id, supplierRef: g.reference, description: `Grant payment, ${g.reference} ${g.title}`.slice(0, 200),
        lines: [{ description: dto.description || `Grant: ${g.title}`, amount, taxable: false, expenseAccountCode: g.expense_account_code || '5600' }] });
      await c.query(`INSERT INTO property.grant_transaction (grant_id, txn_type, amount, txn_date, description, ap_invoice_id, created_by) VALUES ($1,'expenditure',$2,current_date,$3,$4,$5)`,
        [id, amount, `Paid on bill ${bill.billNumber}`, bill.id, user]);
      return { id, billNumber: bill.billNumber, amount };
    });
  }

  /* ---- Reports ------------------------------------------------------------------ */
  /** Expenditure on the jobs linked to a grant, from the ledger, by job, for a date range. */
  private async jobSpend(council: string, grantIds: string[], from: string, to: string) {
    if (!grantIds.length) return [];
    return this.tenant.query<any>(council,
      `SELECT j.grant_id, j.id AS job_id, j.job_number, COALESCE(j.code, j.job_number) AS project_code, j.name AS job_name, a.name AS asset,
              COALESCE(sum(e.debit - e.credit) FILTER (WHERE ac.account_type='expense' AND jr.journal_date BETWEEN $2::date AND $3::date),0) AS spent_period,
              COALESCE(sum(e.debit - e.credit) FILTER (WHERE ac.account_type='expense' AND jr.journal_date <= $3::date),0) AS spent_to_date
         FROM property.job j LEFT JOIN property.asset a ON a.id=j.asset_id
         LEFT JOIN property.gl_entry e ON e.job_id=j.id
         LEFT JOIN property.gl_journal jr ON jr.id=e.journal_id AND jr.status<>'draft'
         LEFT JOIN property.gl_account ac ON ac.id=e.account_id
        WHERE j.grant_id = ANY($1::uuid[])
        GROUP BY j.grant_id, j.id, j.job_number, j.code, j.name, a.name ORDER BY j.job_number`, [grantIds, from, to]);
  }

  /** The acquittal of one grant (WP02.08): money received, the expenditure on
   *  each project (its linked jobs, from the ledger) and recorded against the
   *  grant, the council's contribution, and what is unspent. */
  async acquittal(council: string, id: string, q: { from?: string; to?: string } = {}) {
    const g = await this.get(council, id);
    const from = q.from || (g.startDate ? String(g.startDate instanceof Date ? g.startDate.toISOString() : g.startDate).slice(0, 10) : '1900-01-01');
    const to = q.to || new Date().toISOString().slice(0, 10);
    const jobs = await this.jobSpend(council, [id], from, to);
    const [fmt] = await this.tenant.query<any>(council, `SELECT f.report_format AS fmt, f.name FROM property.grant_award g LEFT JOIN property.grant_funder f ON f.id=g.funder_id WHERE g.id=$1`, [id]);
    const jobTotal = round2(jobs.reduce((t, j) => t + num(j.spent_period), 0));
    return {
      grant: { reference: g.reference, title: g.title, funder: g.funder, program: g.program, projectCode: g.projectCode ?? null, amount: g.amount, status: g.status },
      reportFormat: fmt?.fmt || 'standard', from, to,
      received: g.received, recordedExpenditure: g.spent,
      projects: jobs.map((j) => ({ projectCode: j.project_code, job: j.job_number, name: j.job_name, asset: j.asset, spentInPeriod: round2(j.spent_period), spentToDate: round2(j.spent_to_date) })),
      projectExpenditure: jobTotal,
      unspent: round2(num(g.received) - Math.max(num(g.spent), jobTotal)),
    };
  }

  /** Grants of one funder report format, by project, for a financial year: R2R,
   *  LRCI, DLGSCI, environment (WP02.01, WP02.08). Layout proposed for the
   *  funder to confirm. */
  async programReport(council: string, format: string, asAt?: string) {
    const fy = fyOf(asAt || new Date().toISOString().slice(0, 10));
    const grants = await this.tenant.query<any>(council,
      `SELECT g.id, g.reference, g.title, g.project_code, g.amount, g.council_contribution, f.name AS funder,
              COALESCE((SELECT sum(amount) FROM property.grant_transaction t WHERE t.grant_id=g.id AND t.txn_type='receipt' AND t.txn_date BETWEEN $2::date AND $3::date),0) AS received_year,
              COALESCE((SELECT sum(amount) FROM property.grant_transaction t WHERE t.grant_id=g.id AND t.txn_type='receipt' AND t.txn_date <= $3::date),0) AS received_to_date
         FROM property.grant_award g JOIN property.grant_funder f ON f.id=g.funder_id
        WHERE f.report_format=$1 AND g.direction='received' AND g.status NOT IN ('application','submitted','declined','cancelled') ORDER BY g.reference`, [format, fy.from, fy.to]);
    const jobs = await this.jobSpend(council, grants.map((g) => g.id), fy.from, fy.to);
    const rows = grants.flatMap((g) => {
      const js = jobs.filter((j) => j.grant_id === g.id);
      if (!js.length) return [{ grant: g.reference, title: g.title, projectCode: g.project_code || '', job: '', asset: '', spentYear: 0, spentToDate: 0, receivedYear: round2(g.received_year), receivedToDate: round2(g.received_to_date), allocation: round2(g.amount) }];
      return js.map((j, i) => ({ grant: g.reference, title: g.title, projectCode: j.project_code || g.project_code || '', job: j.job_number, asset: j.asset || '', spentYear: round2(j.spent_period), spentToDate: round2(j.spent_to_date), receivedYear: i === 0 ? round2(g.received_year) : 0, receivedToDate: i === 0 ? round2(g.received_to_date) : 0, allocation: i === 0 ? round2(g.amount) : 0 }));
    });
    const t = (k: string) => round2(rows.reduce((s2, r: any) => s2 + num(r[k]), 0));
    return { format, year: fy.code, rows, totals: { allocation: t('allocation'), receivedYear: t('receivedYear'), receivedToDate: t('receivedToDate'), spentYear: t('spentYear'), spentToDate: t('spentToDate') } };
  }

  /** Road expenditure for a financial year (WP02.02): every job on a road
   *  asset, its funding (the grant's funder, or own source) and what was spent. */
  async roadExpenditure(council: string, asAt?: string) {
    const fy = fyOf(asAt || new Date().toISOString().slice(0, 10));
    const rows = await this.tenant.query<any>(council,
      `SELECT a.asset_number, a.name AS road, j.job_number, COALESCE(j.code, '') AS project_code, j.name AS job, COALESCE(f.name, g.funder, 'Own source') AS funding, f.report_format AS fmt,
              COALESCE(sum(e.debit - e.credit) FILTER (WHERE ac.account_type='expense'),0) AS spent
         FROM property.job j JOIN property.asset a ON a.id=j.asset_id JOIN property.asset_class cl ON cl.id=a.class_id
         LEFT JOIN property.grant_award g ON g.id=j.grant_id LEFT JOIN property.grant_funder f ON f.id=g.funder_id
         LEFT JOIN property.gl_entry e ON e.job_id=j.id
         LEFT JOIN property.gl_journal jr ON jr.id=e.journal_id AND jr.status<>'draft' AND jr.journal_date BETWEEN $1::date AND $2::date
         LEFT JOIN property.gl_account ac ON ac.id=e.account_id AND jr.id IS NOT NULL
        WHERE cl.code IN ('ROADS','FOOTPATH') OR cl.name ILIKE '%road%'
        GROUP BY a.asset_number, a.name, j.job_number, j.code, j.name, f.name, g.funder, f.report_format ORDER BY a.name, j.job_number`, [fy.from, fy.to]);
    const out = rows.map((r) => ({ assetNumber: r.asset_number, road: r.road, job: r.job_number, projectCode: r.project_code, description: r.job, funding: r.funding, spent: round2(r.spent) }));
    const byFunding = new Map<string, number>();
    for (const r of out) byFunding.set(r.funding, round2((byFunding.get(r.funding) || 0) + r.spent));
    return { year: fy.code, rows: out, byFunding: [...byFunding.entries()].map(([funding, spent]) => ({ funding, spent })), total: round2(out.reduce((t, r) => t + r.spent, 0)) };
  }

  /** The WA Local Government Grants Commission information return (WP02.13):
   *  operating revenue and expenditure by function for a financial year, from
   *  the ledger's cost centres, with grants received by type. Layout proposed
   *  for the Commission's return to be confirmed. */
  async grantsCommission(council: string, asAt?: string) {
    const fy = fyOf(asAt || new Date().toISOString().slice(0, 10));
    const rows = await this.tenant.query<any>(council,
      `SELECT COALESCE(cc.code, 'NONE') AS code, COALESCE(cc.name, 'No function') AS fn,
              COALESCE(sum(e.credit - e.debit) FILTER (WHERE a.account_type='income'),0) AS revenue,
              COALESCE(sum(e.debit - e.credit) FILTER (WHERE a.account_type='expense'),0) AS expenditure
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' AND j.journal_date BETWEEN $1::date AND $2::date
         JOIN property.gl_account a ON a.id=e.account_id LEFT JOIN property.gl_cost_centre cc ON cc.id=e.cost_centre_id
        WHERE a.account_type IN ('income','expense') GROUP BY cc.code, cc.name, cc.sort_order ORDER BY cc.sort_order NULLS LAST, cc.code`, [fy.from, fy.to]);
    const grants = await this.tenant.query<any>(council,
      `SELECT g.grant_type AS type, COALESCE(sum(t.amount),0) AS received FROM property.grant_transaction t JOIN property.grant_award g ON g.id=t.grant_id
        WHERE t.txn_type='receipt' AND g.direction='received' AND t.txn_date BETWEEN $1::date AND $2::date GROUP BY g.grant_type`, [fy.from, fy.to]);
    const out = rows.map((r) => ({ code: r.code, function: r.fn, revenue: round2(r.revenue), expenditure: round2(r.expenditure), net: round2(num(r.expenditure) - num(r.revenue)) }));
    return { year: fy.code, functions: out, totals: { revenue: round2(out.reduce((t, r) => t + r.revenue, 0)), expenditure: round2(out.reduce((t, r) => t + r.expenditure, 0)) }, grantsReceived: grants.map((x) => ({ type: x.type, received: round2(x.received) })) };
  }

  /** The register grouped by funder, program, financial year, project,
   *  responsible officer or funding type (WP02.20). */
  async registerReport(council: string, by: string) {
    const KEY: Record<string, string> = { funder: `COALESCE(f.name, g.funder, 'No funder')`, program: `COALESCE(g.program, 'No program')`, year: `COALESCE(g.budget_year, 'No year')`, project: `COALESCE(g.project_code, 'No project')`, officer: `COALESCE(u.display_name, 'No officer')`, type: `g.grant_type` };
    if (!KEY[by]) throw new BadRequestException('Group by funder, program, year, project, officer or type.');
    const rows = await this.tenant.query<any>(council,
      `SELECT ${KEY[by]} AS grp, count(*)::int AS grants, COALESCE(sum(g.amount),0) AS awarded, COALESCE(sum(g.council_contribution),0) AS contribution,
              COALESCE(sum((SELECT COALESCE(sum(amount),0) FROM property.grant_transaction t WHERE t.grant_id=g.id AND t.txn_type='receipt')),0) AS received,
              COALESCE(sum((SELECT COALESCE(sum(amount),0) FROM property.grant_transaction t WHERE t.grant_id=g.id AND t.txn_type='expenditure')),0) AS spent
         FROM property.grant_award g LEFT JOIN property.grant_funder f ON f.id=g.funder_id LEFT JOIN platform.app_user u ON u.id=g.responsible_officer_id
        WHERE g.status NOT IN ('declined','cancelled') AND g.direction='received' GROUP BY 1 ORDER BY 1`);
    return { by, rows: rows.map((r) => ({ group: r.grp, grants: r.grants, awarded: round2(r.awarded), contribution: round2(r.contribution), received: round2(r.received), spent: round2(r.spent), unspent: round2(num(r.received) - num(r.spent)) })) };
  }

  /** What grants commit the council to for a budget year (WP02.20): income
   *  still to come, the council's contribution, and money received but unspent
   *  that has to be spent, for grants approved or active in that year. */
  async budgetCommitments(council: string, year?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT g.reference, g.title, g.budget_year AS year, g.status, g.amount, g.council_contribution,
              COALESCE((SELECT sum(amount) FROM property.grant_transaction t WHERE t.grant_id=g.id AND t.txn_type='receipt'),0) AS received,
              COALESCE((SELECT sum(amount) FROM property.grant_transaction t WHERE t.grant_id=g.id AND t.txn_type='expenditure'),0) AS spent
         FROM property.grant_award g WHERE g.status IN ('submitted','approved','active') AND ($1::text IS NULL OR g.budget_year=$1) ORDER BY g.budget_year, g.reference`, [year || null]);
    const out = rows.map((r) => ({ reference: r.reference, title: r.title, year: r.year, status: r.status, incomeToCome: round2(Math.max(0, num(r.amount) - num(r.received))), councilContribution: round2(r.council_contribution), unspentToSpend: round2(Math.max(0, num(r.received) - num(r.spent))), likely: r.status !== 'submitted' }));
    return { year: year || null, rows: out, totals: { incomeToCome: round2(out.filter((r) => r.likely).reduce((t, r) => t + r.incomeToCome, 0)), councilContribution: round2(out.filter((r) => r.likely).reduce((t, r) => t + r.councilContribution, 0)), unspentToSpend: round2(out.reduce((t, r) => t + r.unspentToSpend, 0)), pendingApplications: round2(out.filter((r) => !r.likely).reduce((t, r) => t + r.incomeToCome, 0)) } };
  }

  async reportXlsx(council: string, kind: string, q: any) {
    if (kind === 'road') { const r = await this.roadExpenditure(council, q.asAt); return buildXlsx([{ name: `Road expenditure ${r.year}`.slice(0, 31), columns: ['Asset', 'Road', 'Job', 'Project code', 'Description', 'Funding', 'Expenditure'].map((header) => ({ header })), rows: [...r.rows.map((x) => [x.assetNumber, x.road, x.job, x.projectCode, x.description, x.funding, x.spent]), [], ['Total', null, null, null, null, null, r.total]] }]); }
    if (kind === 'commission') { const r = await this.grantsCommission(council, q.asAt); return buildXlsx([{ name: `Grants Commission ${r.year}`.slice(0, 31), columns: ['Code', 'Function', 'Operating revenue', 'Operating expenditure', 'Net cost'].map((header) => ({ header })), rows: [...r.functions.map((x) => [x.code, x.function, x.revenue, x.expenditure, x.net]), [], ['Total', null, r.totals.revenue, r.totals.expenditure, null]] }]); }
    const r = await this.programReport(council, kind, q.asAt);
    return buildXlsx([{ name: `${kind.toUpperCase()} ${r.year}`.replace('/', '-').slice(0, 31), columns: ['Grant', 'Title', 'Project code', 'Job', 'Asset', 'Allocation', 'Received this year', 'Received to date', 'Spent this year', 'Spent to date'].map((header) => ({ header })),
      rows: [...r.rows.map((x: any) => [x.grant, x.title, x.projectCode, x.job, x.asset, x.allocation, x.receivedYear, x.receivedToDate, x.spentYear, x.spentToDate]), [], ['Total', null, null, null, null, r.totals.allocation, r.totals.receivedYear, r.totals.receivedToDate, r.totals.spentYear, r.totals.spentToDate]] }]);
  }

  /** Register totals + the unspent-grants position (externally restricted). */
  async dashboard(council: string) {
    const g = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(amount),0) AS awarded, count(*) AS n FROM property.grant_award WHERE status<>'cancelled'`))[0];
    const t = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(tr.amount) FILTER (WHERE tr.txn_type='receipt'),0) AS received,
              COALESCE(sum(tr.amount) FILTER (WHERE tr.txn_type='expenditure'),0) AS spent
         FROM property.grant_transaction tr JOIN property.grant_award ga ON ga.id=tr.grant_id WHERE ga.status<>'cancelled'`))[0];
    const byType = await this.tenant.query<any>(council,
      `SELECT grant_type AS "grantType", COALESCE(sum(amount),0) AS awarded FROM property.grant_award WHERE status<>'cancelled' GROUP BY grant_type`);
    const received = round2(num(t.received)), spent = round2(num(t.spent));
    return {
      grants: Number(g.n), totalAwarded: round2(num(g.awarded)),
      totalReceived: received, totalSpent: spent, unspentRestricted: round2(received - spent),
      byType: byType.map((r) => ({ grantType: r.grantType, awarded: round2(num(r.awarded)) })),
    };
  }
}
