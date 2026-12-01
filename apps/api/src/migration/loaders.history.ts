/* =============================================================================
 * HISTORY FROM THE OLD SYSTEM (M21 WP19.01, WP19.02, WP19.03).
 *
 * The rest of the wizard brings across what a council is working NOW: the roll,
 * the balances, the registers, the opening trial balance. A council cannot
 * delete its records, so what it ran before has to come with it too. These four
 * loaders carry that history.
 *
 *   1.12  gl_history         property.gl_history_line     the prior-year ledger
 *   1.16  budget_amendments  property.budget_adjustment   amendments and revotes
 *   6.35  payroll_history    property.payroll_history     pay history, payslip by payslip
 *   6.74  program_registrations  property.venue_program_registration  places in programs (BR-18)
 *   9.50  legacy_archive     property.legacy_archive_record  everything else, read-only
 *
 * ---- WHY THE LEDGER HISTORY IS NOT POSTED ----------------------------------
 *
 * The opening trial balance already carries the cumulative effect of every
 * prior year. Posting those years again as journals would double every balance
 * sheet figure. So the history is kept BESIDE the live ledger, line by line with
 * its legacy journal reference, and read for prior-year comparatives and for
 * enquiry. Every legacy journal in the file must balance before any of it loads.
 *
 * ---- WHY PAY HISTORY IS NOT A PAY RUN --------------------------------------
 *
 * A payslip from 2019 loaded as a pay run would be counted in this year's
 * year-to-date figures, in Single Touch Payroll and in the payroll reports. So
 * it sits beside the live pay runs, keyed by the old system's reference.
 * ========================================================================== */
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { LoaderContext, LoaderDefinition, MappedRow, ApplyOutcome } from './loader.types';
import { LoadRefusedError } from './loader.types';
import { dateCell, moneyCell, numberCell } from './loaders';
import { toNumber } from './csv';

import { round2 } from '../common/money';
const money = (n: any) => Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The Australian financial year a date falls in, as '2019/20'. */
export function financialYearOf(iso: string): string {
  const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7));
  const start = m >= 7 ? y : y - 1;
  return `${start}/${String((start + 1) % 100).padStart(2, '0')}`;
}
/** The period of the financial year (July is 1). */
export function periodOf(iso: string): number {
  const m = Number(iso.slice(5, 7));
  return m >= 7 ? m - 6 : m + 6;
}

export function historyLoaders(): LoaderDefinition[] {
  return [glHistory(), budgetAmendments(), payrollHistory(), programRegistrations(), legacyArchive()];
}

/* ---- 1.12  The prior-year ledger ------------------------------------------ */
function glHistory(): LoaderDefinition {
  return {
    key: 'gl_history', module: 'finance', label: 'General Ledger History (prior years)', order: 1.12,
    table: 'property.gl_history_line', dependsOn: ['accounts'],
    naturalKey: {
      field: 'journalRef', label: 'Journal Reference + Line',
      describe: 'One line of a journal in the old system. The journal reference and line number are kept, so a corrected file updates the lines it loaded before rather than adding a second copy.',
    },
    guidance: 'Every journal line from the years before go-live, as many years as the council has agreed to bring. '
      + 'This history is kept BESIDE the live ledger and is never posted to it, because the opening trial balance already carries those years: posting them again would double every balance.\n\n'
      + 'EACH JOURNAL MUST BALANCE. The whole file is refused, and the unbalanced journals named, if any journal\'s debits and credits differ.\n\n'
      + 'THE ACCOUNT is matched to the new chart of accounts by its code, or by the New Account Code column where the old code is different. A line whose account cannot be matched still loads, under its old code, and is listed for somebody to map.',
    fields: [
      { code: 'journalRef', label: 'Journal Reference', required: true, aliases: ['journal', 'journalNumber', 'batch'] },
      { code: 'lineNo', label: 'Line', kind: 'number', hint: 'The line within the journal. Blank numbers the lines in the order of the file.' },
      { code: 'date', label: 'Date', kind: 'date', required: true },
      { code: 'accountCode', label: 'Account Code (old)', required: true, aliases: ['account', 'glCode'] },
      { code: 'newAccountCode', label: 'New Account Code', hint: 'Where the old code is not the code in the new chart' },
      { code: 'costCentreCode', label: 'Cost Centre' },
      { code: 'debit', label: 'Debit', kind: 'money' },
      { code: 'credit', label: 'Credit', kind: 'money' },
      { code: 'narration', label: 'Narration' },
      { code: 'sourceModule', label: 'Source (rates, payables, payroll...)' },
      { code: 'sourceSystem', label: 'Source System', hint: 'Civica Authority, for example. Blank is "legacy".' },
    ],
    sample: ['GJ-2019-00412', '1', '2019-09-30', '1100', '', '', '1250.00', '', 'Rates receipts September', 'rates', 'Authority'],

    gate: async (_ctx, rows) => {
      const sums = new Map<string, { dr: number; cr: number }>();
      for (const row of rows) {
        const ref = String(row.cells.journalRef ?? '').trim();
        if (!ref) continue;
        const d = toNumber(String(row.cells.debit ?? '').trim() || '0') ?? 0;
        const c = toNumber(String(row.cells.credit ?? '').trim() || '0') ?? 0;
        const s = sums.get(ref) || { dr: 0, cr: 0 };
        s.dr += d; s.cr += c; sums.set(ref, s);
      }
      const bad = [...sums.entries()].filter(([, s]) => Math.abs(round2(s.dr) - round2(s.cr)) >= 0.005);
      if (bad.length) {
        throw new LoadRefusedError(
          `${bad.length} journal(s) in this file do not balance, so nothing has been loaded: `
          + bad.slice(0, 10).map(([r, s]) => `${r} (debits ${round2(s.dr).toFixed(2)}, credits ${round2(s.cr).toFixed(2)})`).join('; ')
          + `${bad.length > 10 ? '; and more' : ''}. A journal is only history when all of it is there. Check for lines left out of the extract, or a line with its sign the wrong way round.`);
      }
      if (!sums.size) throw new LoadRefusedError('There are no journal lines in this file.');
    },

    prepare: async (ctx) => ({
      accounts: new Map((await ctx.c.query(`SELECT id, code FROM property.gl_account`)).rows.map((a: any) => [String(a.code), a.id])),
      /* Build 50: a cost centre's letters code from before it was numbered is still read. */
        centres: new Map((await ctx.c.query(`SELECT id, code, legacy_code FROM property.gl_cost_centre`)).rows.flatMap((a: any) => [[String(a.code).toUpperCase(), a.id], ...(a.legacy_code ? [[String(a.legacy_code).toUpperCase(), a.id]] : [])] as Array<[string, string]>)),
      lineNos: new Map<string, number>(),
    }),

    validate: async (ctx, row, prep) => {
      const ref = ctx.cell(row, 'journalRef');
      if (!ref) throw new BadRequestException('Journal Reference is required');
      const date = dateCell(ctx, row, 'date', 'Date');
      if (!date) throw new BadRequestException('Date is required');
      const oldCode = ctx.cell(row, 'accountCode');
      if (!oldCode) throw new BadRequestException('Account Code is required');
      const newCode = ctx.cell(row, 'newAccountCode');
      if (newCode && !prep.accounts.has(newCode)) throw new BadRequestException(`New Account Code ${newCode} is not in the chart of accounts. Add it in Finance, Chart of Accounts, or correct the column.`);
      const accountId = prep.accounts.get(newCode || oldCode) || null;
      const cc = ctx.cell(row, 'costCentreCode');
      const debit = moneyCell(ctx, row, 'debit', 'Debit') ?? 0;
      const credit = moneyCell(ctx, row, 'credit', 'Credit') ?? 0;
      if (debit < 0 || credit < 0) throw new BadRequestException('A journal line is a debit OR a credit, both positive. A negative debit is a credit: put it in the other column.');
      const given = numberCell(ctx, row, 'lineNo', 'Line');
      const lineNo: number = given ?? ((prep.lineNos.get(ref) || 0) + 1);
      prep.lineNos.set(ref, Math.max(lineNo, prep.lineNos.get(ref) || 0));
      return {
        line: row.line, naturalKey: `${ref.toLowerCase()}|${lineNo}`,
        facts: { __unmapped: !accountId },
        data: {
          ref, lineNo, date, fy: financialYearOf(date), period: periodOf(date), oldCode, accountId,
          costCentreId: cc ? (prep.centres.get(cc.toUpperCase()) || null) : null,
          debit: round2(debit), credit: round2(credit), narration: ctx.cell(row, 'narration') || null,
          sourceModule: ctx.cell(row, 'sourceModule') || null, sourceSystem: ctx.cell(row, 'sourceSystem') || 'legacy',
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT lower(journal_ref)||'|'||line_no AS k, id FROM property.gl_history_line WHERE lower(journal_ref)||'|'||line_no = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT txn_date, financial_year, period_no, legacy_account, account_id, cost_centre_id, debit, credit, narration, source_module, source_system FROM property.gl_history_line WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(
            `UPDATE property.gl_history_line SET txn_date=$2::date, financial_year=$3, period_no=$4, legacy_account=$5, account_id=$6, cost_centre_id=$7, debit=$8, credit=$9, narration=$10, source_module=$11, source_system=$12 WHERE id=$1`,
            [id, d.date, d.fy, d.period, d.oldCode, d.accountId, d.costCentreId, d.debit, d.credit, d.narration, d.sourceModule, d.sourceSystem]);
          ctx.record('property.gl_history_line', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.gl_history_line (id, source_system, journal_ref, line_no, txn_date, financial_year, period_no, legacy_account, account_id, cost_centre_id, debit, credit, narration, source_module)
           VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [newId, d.sourceSystem, d.ref, d.lineNo, d.date, d.fy, d.period, d.oldCode, d.accountId, d.costCentreId, d.debit, d.credit, d.narration, d.sourceModule]);
        ctx.record('property.gl_history_line', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const years = (await ctx.c.query(
        `SELECT financial_year AS fy, count(*)::int AS n, count(DISTINCT journal_ref)::int AS journals, sum(debit) AS dr, sum(credit) AS cr
           FROM property.gl_history_line GROUP BY financial_year ORDER BY financial_year`)).rows as any[];
      const unbalanced = (await ctx.c.query(
        `SELECT journal_ref FROM property.gl_history_line GROUP BY journal_ref HAVING abs(sum(debit)-sum(credit)) >= 0.005 ORDER BY 1 LIMIT 20`)).rows as any[];
      const unmapped = (await ctx.c.query(
        `SELECT legacy_account, count(*)::int AS n FROM property.gl_history_line WHERE account_id IS NULL GROUP BY legacy_account ORDER BY legacy_account LIMIT 50`)).rows as any[];
      return {
        checks: [
          { key: 'gl_history.years', label: 'The history by financial year, to compare with the old system\'s trial balances', state: 'ok',
            detail: years.length ? years.map((y) => `${y.fy}: ${y.journals} journal(s), ${y.n} line(s), debits ${money(y.dr)}, credits ${money(y.cr)}`).join('; ') : 'No history has been loaded.' },
          { key: 'gl_history.balanced', label: 'Journals that do not balance', state: unbalanced.length ? 'warn' : 'ok',
            detail: unbalanced.length ? `${unbalanced.map((u) => u.journal_ref).join(', ')}: a line of each was rejected. Correct it and load the file again.` : 'Every journal loaded balances.' },
          { key: 'gl_history.unmapped', label: 'Old account codes with no account in the new chart', state: unmapped.length ? 'warn' : 'ok',
            detail: unmapped.length ? `${unmapped.map((u) => `${u.legacy_account} (${u.n} line(s))`).join('; ')}. Give each a New Account Code and load the file again, so prior-year comparatives include them.` : 'Every line is mapped to an account in the new chart.' },
        ],
      };
    },
  };
}

/* ---- 1.16  Budget amendments and revotes ---------------------------------- */
function budgetAmendments(): LoaderDefinition {
  return {
    key: 'budget_amendments', module: 'finance', label: 'Budget Amendments (current and prior years)', order: 1.16,
    table: 'property.budget_adjustment', dependsOn: ['budget'],
    naturalKey: {
      field: 'legacyRef', label: 'Amendment Reference',
      describe: 'The amendment\'s reference in the old system (or the council resolution number). It is kept, so a corrected file updates the amendment rather than adding it twice.',
    },
    guidance: 'Every change the council made to an adopted budget, for this year and the prior years agreed with the council: the quarterly reviews, the revotes, the amendments by resolution. '
      + 'Load the Adopted Budget first. Each amendment is kept as its own record beside the adopted figure, so the adopted budget, every change to it and the revised budget all stay visible.\n\n'
      + 'THE AMOUNT is the change, signed: an increase is positive and a reduction negative. THE QUARTER can be given, or is worked out from the date of the amendment.',
    fields: [
      { code: 'legacyRef', label: 'Amendment Reference', required: true, aliases: ['reference', 'amendmentNumber'] },
      { code: 'accountCode', label: 'Account Code', required: true, aliases: ['account', 'glCode'] },
      { code: 'financialYear', label: 'Financial Year', required: true, aliases: ['year'], hint: 'e.g. 2024/25. The year must exist in Finance.' },
      { code: 'amount', label: 'Change', kind: 'money', required: true, aliases: ['amendment', 'adjustment'] },
      { code: 'quarter', label: 'Quarter', kind: 'number', hint: '1 to 4. Blank is worked out from the date.' },
      { code: 'date', label: 'Date', kind: 'date' },
      { code: 'reason', label: 'Reason' },
      { code: 'resolution', label: 'Council Resolution' },
    ],
    sample: ['BA-2024-07', '5300', '2024/25', '-25000.00', '2', '2024-11-26', 'Mid-year review: fuel savings', 'OCM 26/11/2024 item 12.3'],

    prepare: async (ctx) => ({
      accounts: new Map((await ctx.c.query(`SELECT id, code FROM property.gl_account`)).rows.map((a: any) => [String(a.code), a.id])),
      years: new Map((await ctx.c.query(`SELECT id, code, start_date FROM property.financial_year`)).rows.map((y: any) => [String(y.code).replace(/\s/g, ''), y])),
    }),

    validate: async (ctx, row, prep) => {
      const ref = ctx.cell(row, 'legacyRef');
      if (!ref) throw new BadRequestException('Amendment Reference is required');
      const code = ctx.cell(row, 'accountCode');
      const accountId = prep.accounts.get(code);
      if (!accountId) throw new BadRequestException(`Account ${code} is not in the chart of accounts. Load the Chart of Accounts first, or correct the code.`);
      const fyRaw = (ctx.cell(row, 'financialYear') || '').replace(/\s/g, '').replace('-', '/');
      const year = prep.years.get(fyRaw) || [...prep.years.values()].find((y: any) => String(y.code).startsWith(fyRaw.slice(0, 4)));
      if (!year) throw new BadRequestException(`There is no financial year "${ctx.cell(row, 'financialYear')}" in Finance. Add the year (and load its adopted budget) first.`);
      const amount = moneyCell(ctx, row, 'amount', 'Change');
      if (amount === null || amount === 0) throw new BadRequestException('Change is required, and an amendment of nothing changes nothing');
      const date = dateCell(ctx, row, 'date', 'Date');
      let quarter = numberCell(ctx, row, 'quarter', 'Quarter');
      if (quarter === null && date) quarter = Math.ceil(periodOf(date) / 3);
      if (quarter === null) throw new BadRequestException('Give the Quarter, or the Date of the amendment so the quarter can be worked out');
      if (!(quarter >= 1 && quarter <= 4) || Math.round(quarter) !== quarter) throw new BadRequestException(`A quarter of "${ctx.cell(row, 'quarter')}" is not 1 to 4`);
      return {
        line: row.line, naturalKey: ref.toLowerCase(),
        data: { ref, accountId, yearId: year.id, amount: round2(amount), quarter, date, reason: ctx.cell(row, 'reason') || null, resolution: ctx.cell(row, 'resolution') || null },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT lower(legacy_ref) AS k, id FROM property.budget_adjustment WHERE lower(legacy_ref) = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        let rowId: string;
        if (id) {
          const before = (await ctx.c.query(`SELECT account_id, financial_year_id, quarter, amount, reason, resolution, adjusted_on FROM property.budget_adjustment WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.budget_adjustment SET account_id=$2, financial_year_id=$3, quarter=$4, amount=$5, reason=$6, resolution=$7, adjusted_on=$8::date WHERE id=$1`,
            [id, d.accountId, d.yearId, d.quarter, d.amount, d.reason, d.resolution, d.date]);
          ctx.record('property.budget_adjustment', id, 'update', before);
          rowId = id;
          out.push({ line: r.line, action: 'update', id });
          if (before.account_id !== d.accountId || before.financial_year_id !== d.yearId) await revise(ctx, before.account_id, before.financial_year_id);
        } else {
          rowId = randomUUID();
          await ctx.c.query(`INSERT INTO property.budget_adjustment (id, financial_year_id, account_id, quarter, amount, reason, resolution, adjusted_on, legacy_ref, adjusted_by)
                             VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10)`,
            [rowId, d.yearId, d.accountId, d.quarter, d.amount, d.reason, d.resolution, d.date, d.ref, ctx.userId]);
          ctx.record('property.budget_adjustment', rowId, 'insert');
          out.push({ line: r.line, action: 'insert', id: rowId, naturalKey: r.naturalKey! });
        }
        await revise(ctx, d.accountId, d.yearId);
      }
      return out;
    },

    report: async (ctx) => {
      const years = (await ctx.c.query(
        `SELECT fy.code, count(*)::int AS n, sum(a.amount) AS change,
                (SELECT COALESCE(sum(COALESCE(b.original_amount, b.amount)),0) FROM property.gl_budget b WHERE b.financial_year_id=fy.id AND b.period_no IS NULL) AS adopted,
                (SELECT COALESCE(sum(b.amount),0) FROM property.gl_budget b WHERE b.financial_year_id=fy.id AND b.period_no IS NULL) AS revised
           FROM property.budget_adjustment a JOIN property.financial_year fy ON fy.id=a.financial_year_id
          WHERE a.legacy_ref IS NOT NULL GROUP BY fy.id, fy.code ORDER BY fy.code`)).rows as any[];
      return {
        checks: [{
          key: 'budget_amendments.years', label: 'Adopted, amended and revised budget by year, to compare with the old system', state: 'ok',
          detail: years.length ? years.map((y) => `${y.code}: ${y.n} amendment(s) totalling ${money(y.change)}; adopted ${money(y.adopted)}, revised ${money(y.revised)}`).join('; ') : 'No amendments have been loaded.',
        }],
      };
    },
  };
}

/** Revised budget = adopted + every amendment, written to the annual row the
 *  variance reports read, exactly as an amendment made in Finance does. The
 *  annual row's value before is recorded, so reverting the load restores it. */
async function revise(ctx: LoaderContext, accountId: string, yearId: string) {
  const row = (await ctx.c.query(`SELECT id, amount, original_amount FROM property.gl_budget WHERE account_id=$1 AND financial_year_id=$2 AND period_no IS NULL`, [accountId, yearId])).rows[0];
  const adj = Number((await ctx.c.query(`SELECT COALESCE(sum(amount),0) AS s FROM property.budget_adjustment WHERE account_id=$1 AND financial_year_id=$2`, [accountId, yearId])).rows[0].s);
  if (row) {
    const orig = Number(row.original_amount ?? row.amount ?? 0);
    ctx.record('property.gl_budget', row.id, 'update', { amount: row.amount, original_amount: row.original_amount });
    await ctx.c.query(`UPDATE property.gl_budget SET amount=$2, original_amount=COALESCE(original_amount, $3) WHERE id=$1`, [row.id, round2(orig + adj), round2(orig)]);
  } else {
    const id = randomUUID();
    await ctx.c.query(`INSERT INTO property.gl_budget (id, account_id, financial_year_id, period_no, amount, original_amount) VALUES ($1,$2,$3,NULL,$4,0)`, [id, accountId, yearId, round2(adj)]);
    ctx.record('property.gl_budget', id, 'insert');
  }
}

/* ---- 6.35  Pay history ---------------------------------------------------- */
function payrollHistory(): LoaderDefinition {
  return {
    key: 'payroll_history', module: 'people', label: 'Payroll History (payslips from the old system)', order: 6.35,
    table: 'property.payroll_history', dependsOn: ['employee'], permission: 'payroll.approve',
    naturalKey: {
      field: 'legacyRef', label: 'Payslip Reference (old system)',
      describe: 'The payslip\'s reference in the old system. It is kept, so a corrected file updates the payslip rather than adding a second.',
    },
    guidance: 'One row per payslip from the years before go-live. Pay history is kept BESIDE the live pay runs, so it is never counted in this year\'s year-to-date figures, in Single Touch Payroll or in the payroll reports.\n\n'
      + 'THE EMPLOYEE is matched by employee number. A former employee who is not in the employee register still has their history kept, under their number, and is listed so it can be checked.\n\n'
      + 'THE LINES of the payslip can be given as "Ordinary hours=2150.40; Overtime=310.00; Union fees=-12.50", and are kept as they were.',
    fields: [
      { code: 'legacyRef', label: 'Payslip Reference', required: true, aliases: ['payslip', 'payslipNumber'] },
      { code: 'employeeNumber', label: 'Employee Number', required: true, aliases: ['employee', 'empNo'] },
      { code: 'payDate', label: 'Pay Date', kind: 'date', required: true },
      { code: 'periodStart', label: 'Period Start', kind: 'date' },
      { code: 'periodEnd', label: 'Period End', kind: 'date' },
      { code: 'gross', label: 'Gross', kind: 'money', required: true },
      { code: 'tax', label: 'Tax (PAYG)', kind: 'money' },
      { code: 'super', label: 'Superannuation', kind: 'money' },
      { code: 'deductions', label: 'Other Deductions', kind: 'money' },
      { code: 'net', label: 'Net Pay', kind: 'money' },
      { code: 'hours', label: 'Hours', kind: 'number' },
      { code: 'lines', label: 'Payslip Lines' },
    ],
    sample: ['PS-2019-0412-0007', 'E0007', '2019-09-12', '2019-08-29', '2019-09-11', '2460.40', '412.00', '233.74', '12.50', '2035.90', '76', 'Ordinary hours=2150.40; Overtime=310.00; Union fees=-12.50'],

    prepare: async (ctx) => ({
      employees: new Map((await ctx.c.query(`SELECT id, employee_number FROM property.employee WHERE employee_number IS NOT NULL`)).rows.map((e: any) => [String(e.employee_number).toLowerCase(), e.id])),
    }),

    validate: async (ctx, row, prep) => {
      const ref = ctx.cell(row, 'legacyRef');
      if (!ref) throw new BadRequestException('Payslip Reference is required');
      const emp = ctx.cell(row, 'employeeNumber');
      if (!emp) throw new BadRequestException('Employee Number is required');
      const payDate = dateCell(ctx, row, 'payDate', 'Pay Date');
      if (!payDate) throw new BadRequestException('Pay Date is required');
      const gross = moneyCell(ctx, row, 'gross', 'Gross');
      if (gross === null) throw new BadRequestException('Gross is required');
      const tax = moneyCell(ctx, row, 'tax', 'Tax (PAYG)') ?? 0;
      const ded = moneyCell(ctx, row, 'deductions', 'Other Deductions') ?? 0;
      let net = moneyCell(ctx, row, 'net', 'Net Pay');
      if (net === null) net = round2(gross - tax - ded);
      else if (Math.abs(round2(gross - tax - ded) - net) >= 0.01) {
        throw new BadRequestException(`Net Pay ${net.toFixed(2)} is not the gross ${gross.toFixed(2)} less tax ${tax.toFixed(2)} and deductions ${ded.toFixed(2)} (${round2(gross - tax - ded).toFixed(2)}). Check the columns are mapped to the right figures.`);
      }
      const lines: any[] = [];
      for (const part of (ctx.cell(row, 'lines') || '').split(';')) {
        const m = part.match(/^\s*([^=]+?)\s*=\s*(-?[\d.,]+)\s*$/);
        if (m) lines.push({ description: m[1], amount: round2(Number(m[2].replace(/,/g, ''))) });
        else if (part.trim()) throw new BadRequestException(`"${part.trim()}" is not a payslip line. Write each as Description=Amount, separated by semicolons.`);
      }
      return {
        line: row.line, naturalKey: ref.toLowerCase(),
        facts: { __unmatched: !prep.employees.get(emp.toLowerCase()) },
        data: {
          ref, emp, employeeId: prep.employees.get(emp.toLowerCase()) || null, payDate,
          periodStart: dateCell(ctx, row, 'periodStart', 'Period Start'), periodEnd: dateCell(ctx, row, 'periodEnd', 'Period End'),
          gross: round2(gross), tax: round2(tax), sup: round2(moneyCell(ctx, row, 'super', 'Superannuation') ?? 0), ded: round2(ded), net: round2(net),
          hours: numberCell(ctx, row, 'hours', 'Hours'), lines,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT lower(legacy_ref) AS k, id FROM property.payroll_history WHERE lower(legacy_ref) = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        const vals = [d.employeeId, d.emp, d.payDate, d.periodStart, d.periodEnd, d.gross, d.tax, d.sup, d.ded, d.net, d.hours, JSON.stringify(d.lines)];
        if (id) {
          const before = (await ctx.c.query(`SELECT employee_id, employee_number, pay_date, period_start, period_end, gross, tax, super_amount, deductions, net, hours, lines FROM property.payroll_history WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.payroll_history SET employee_id=$2, employee_number=$3, pay_date=$4::date, period_start=$5::date, period_end=$6::date, gross=$7, tax=$8, super_amount=$9, deductions=$10, net=$11, hours=$12, lines=$13::jsonb WHERE id=$1`, [id, ...vals]);
          ctx.record('property.payroll_history', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(`INSERT INTO property.payroll_history (id, legacy_ref, employee_id, employee_number, pay_date, period_start, period_end, gross, tax, super_amount, deductions, net, hours, lines)
                           VALUES ($1,$2,$3,$4,$5::date,$6::date,$7::date,$8,$9,$10,$11,$12,$13,$14::jsonb)`, [newId, d.ref, ...vals]);
        ctx.record('property.payroll_history', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const rows = (await ctx.c.query(`SELECT pay_date::text AS d, gross, tax, super_amount, net FROM property.payroll_history`)).rows as any[];
      const byYear = new Map<string, { n: number; gross: number; tax: number; sup: number; net: number }>();
      for (const r of rows) {
        const fy = financialYearOf(String(r.d).slice(0, 10));
        const s = byYear.get(fy) || { n: 0, gross: 0, tax: 0, sup: 0, net: 0 };
        s.n++; s.gross += Number(r.gross); s.tax += Number(r.tax); s.sup += Number(r.super_amount); s.net += Number(r.net);
        byYear.set(fy, s);
      }
      const unmatched = (await ctx.c.query(`SELECT employee_number, count(*)::int AS n FROM property.payroll_history WHERE employee_id IS NULL GROUP BY employee_number ORDER BY 1 LIMIT 30`)).rows as any[];
      return {
        checks: [
          { key: 'payroll_history.years', label: 'Pay history by financial year, to compare with the old system\'s payment summaries', state: 'ok',
            detail: byYear.size ? [...byYear.entries()].sort().map(([fy, s]) => `${fy}: ${s.n} payslip(s), gross ${money(s.gross)}, tax ${money(s.tax)}, super ${money(s.sup)}, net ${money(s.net)}`).join('; ') : 'No pay history has been loaded.' },
          { key: 'payroll_history.unmatched', label: 'Employee numbers not in the employee register', state: unmatched.length ? 'warn' : 'ok',
            detail: unmatched.length ? `${unmatched.map((u) => `${u.employee_number} (${u.n})`).join('; ')}. Their history is kept under the number. Usually these are people who left before go-live.` : 'Every payslip is linked to an employee.' },
        ],
      };
    },
  };
}

/* ---- 6.74  Program registrations from the incumbent system (BR-18) ---------
 * The children and adults registered in programs, with whether they had a
 * place or were waiting, from the system the council ran before. The child is
 * added as a participant on the parent's account if they are not there yet.
 * No invoice is raised: what was owed comes across in the opening balances,
 * and raising it again would charge the family twice. */
function programRegistrations(): LoaderDefinition {
  const STATUSES = ['registered', 'waitlisted', 'cancelled'];
  return {
    key: 'program_registrations', module: 'venue', label: 'Program Registrations', order: 6.74,
    table: 'property.venue_program_registration', dependsOn: ['customer'],
    naturalKey: {
      field: 'legacyRef', label: 'Registration Reference (old system)',
      describe: 'The registration\'s reference in the old system. It is kept, so a corrected file updates the registration rather than registering the person twice.',
    },
    guidance: 'Every registration in a program the council is still running, and past ones as history. Set the programs up first (Venues, Programs & Public View), and load the parents as customers.\n\n'
      + 'THE PARTICIPANT is found on the parent\'s account by name and date of birth, or added to it. THE MONEY is not raised again: the amount paid is recorded on the registration for staff to see.',
    fields: [
      { code: 'legacyRef', label: 'Registration Reference', required: true },
      { code: 'programCode', label: 'Program Code', required: true, hint: 'The code of a program set up in LGERP' },
      { code: 'customer', label: 'Parent Customer Number', required: true, aliases: ['customerNumber'] },
      { code: 'firstName', label: 'Participant First Name', required: true },
      { code: 'lastName', label: 'Participant Last Name', required: true },
      { code: 'dateOfBirth', label: 'Participant Date of Birth', kind: 'date', required: true },
      { code: 'status', label: 'Status', hint: 'registered, waitlisted or cancelled. Blank is registered.' },
      { code: 'registeredAt', label: 'Registered On', kind: 'date' },
      { code: 'paid', label: 'Amount Paid', kind: 'money' },
    ],
    sample: ['TS-88120', 'CODE-JR', 'C000123', 'Ava', 'Smith', '2016-05-04', 'registered', '2026-12-01', '120.00'],

    validate: async (ctx, row) => {
      const ref = ctx.cell(row, 'legacyRef');
      if (!ref) throw new BadRequestException('Registration Reference is required');
      const prog = (await ctx.c.query(`SELECT id FROM property.venue_program WHERE lower(code)=lower($1)`, [ctx.cell(row, 'programCode')])).rows[0];
      if (!prog) throw new BadRequestException(`No program carries the code "${ctx.cell(row, 'programCode')}". Set the program up first, or correct the code.`);
      const cust = (await ctx.c.query(`SELECT id FROM property.customer WHERE lower(customer_number)=lower($1) OR lower(legacy_ref)=lower($1) LIMIT 1`, [ctx.cell(row, 'customer')])).rows[0];
      if (!cust) throw new BadRequestException(`No customer carries the number or reference "${ctx.cell(row, 'customer')}". Load the customers first, or correct the column.`);
      const first = ctx.cell(row, 'firstName'), last = ctx.cell(row, 'lastName');
      const dob = dateCell(ctx, row, 'dateOfBirth', 'Participant Date of Birth');
      if (!first || !last || !dob) throw new BadRequestException('The participant\'s first name, last name and date of birth are required');
      const status = (ctx.cell(row, 'status') || 'registered').toLowerCase();
      if (!STATUSES.includes(status)) throw new BadRequestException(`"${ctx.cell(row, 'status')}" is not a status. Use registered, waitlisted or cancelled.`);
      return { line: row.line, naturalKey: ref.toLowerCase(), data: {
        ref, programId: prog.id, customerId: cust.id, first, last, dob, status,
        at: dateCell(ctx, row, 'registeredAt', 'Registered On'), paid: moneyCell(ctx, row, 'paid', 'Amount Paid'),
      } };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT lower(legacy_ref) AS k, id FROM property.venue_program_registration WHERE lower(legacy_ref) = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        let part = (await ctx.c.query(`SELECT id FROM property.venue_participant WHERE customer_id=$1 AND lower(first_name)=lower($2) AND lower(last_name)=lower($3) AND date_of_birth=$4::date LIMIT 1`, [d.customerId, d.first, d.last, d.dob])).rows[0]?.id;
        if (!part) {
          part = randomUUID();
          await ctx.c.query(`INSERT INTO property.venue_participant (id, customer_id, first_name, last_name, date_of_birth) VALUES ($1,$2,$3,$4,$5::date)`, [part, d.customerId, d.first, d.last, d.dob]);
          ctx.record('property.venue_participant', part, 'insert');
        }
        const at = d.at ? `${d.at} 09:00:00` : null;
        const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT program_id, participant_id, customer_id, status, waitlisted_at, cancelled_at, legacy_paid FROM property.venue_program_registration WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.venue_program_registration SET program_id=$2, participant_id=$3, customer_id=$4, status=$5,
                                    waitlisted_at=CASE WHEN $5='waitlisted' THEN COALESCE(waitlisted_at, $6::timestamp, now()) ELSE waitlisted_at END,
                                    cancelled_at=CASE WHEN $5='cancelled' THEN COALESCE(cancelled_at, now()) ELSE NULL END, legacy_paid=$7::numeric WHERE id=$1`,
            [id, d.programId, part, d.customerId, d.status, at, d.paid]);
          ctx.record('property.venue_program_registration', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(`INSERT INTO property.venue_program_registration (id, program_id, participant_id, customer_id, status, waitlisted_at, cancelled_at, was_waitlisted, legacy_ref, legacy_paid, created_at)
                           VALUES ($1,$2,$3,$4,$5, CASE WHEN $5='waitlisted' THEN COALESCE($6::timestamp, now()) END, CASE WHEN $5='cancelled' THEN now() END, $5='waitlisted', $7, $8::numeric, COALESCE($6::timestamp, now()))`,
          [newId, d.programId, part, d.customerId, d.status, at, d.ref, d.paid]);
        ctx.record('property.venue_program_registration', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const rows = (await ctx.c.query(
        `SELECT p.code, p.name, p.capacity, count(*) FILTER (WHERE r.status='registered')::int AS registered, count(*) FILTER (WHERE r.status='waitlisted')::int AS waitlisted,
                COALESCE(sum(r.legacy_paid),0) AS paid
           FROM property.venue_program_registration r JOIN property.venue_program p ON p.id=r.program_id
          WHERE r.legacy_ref IS NOT NULL GROUP BY p.id ORDER BY p.code`)).rows as any[];
      const over = rows.filter((x) => x.registered > x.capacity);
      return {
        checks: [
          { key: 'program_registrations.totals', label: 'Registrations by program, to compare with the old system', state: 'ok',
            detail: rows.length ? rows.map((x) => `${x.code}: ${x.registered} registered, ${x.waitlisted} waiting, paid ${money(x.paid)}`).join('; ') : 'No registrations have been loaded.' },
          { key: 'program_registrations.over', label: 'Programs with more registered than places', state: over.length ? 'warn' : 'ok',
            detail: over.length ? `${over.map((x) => `${x.code} (${x.registered} registered for ${x.capacity} places)`).join('; ')}. Increase the places or move people to the waitlist before go-live.` : 'No program has more registered than places.' },
        ],
      };
    },
  };
}

/* ---- 9.50  The archive ---------------------------------------------------- */
function legacyArchive(): LoaderDefinition {
  return {
    key: 'legacy_archive', label: 'Legacy Archive (any other history)', order: 9.5,
    table: 'property.legacy_archive_record',
    naturalKey: {
      field: 'legacyRef', label: 'Module + Record Type + Reference',
      describe: 'A record from the old system, identified by the module it came from, its type and its reference there. A corrected file updates the record rather than adding it twice.',
    },
    guidance: 'Anything else the old system knew that the council must keep: a rates notice history, an old licence register, a correspondence register, the history of a module LGERP does not run. '
      + 'Each row becomes a read-only archive record. EVERY column of the file is kept with it, under its own heading, so nothing is lost in mapping: map only the columns below and the rest come too.\n\n'
      + 'THE MODULE decides who may see a record: staff who may see that module in LGERP (rates, property, customers, finance, people and so on). '
      + 'A property or customer number links the record to that property or customer, so it can be found from their record.',
    fields: [
      { code: 'module', label: 'Module', required: true, hint: 'rates, property, customers, finance, people, requests, planning, health, animals, waste, water, venue...' },
      { code: 'recordType', label: 'Record Type', required: true, hint: 'Rates notice, Dog registration, Correspondence...' },
      { code: 'legacyRef', label: 'Reference', required: true },
      { code: 'title', label: 'Title', required: true, aliases: ['description', 'subject'] },
      { code: 'recordDate', label: 'Date', kind: 'date' },
      { code: 'propertyNumber', label: 'Property Number' },
      { code: 'customerNumber', label: 'Customer Number' },
      { code: 'sourceSystem', label: 'Source System', hint: 'Civica Authority, for example. Blank is "legacy".' },
    ],
    sample: ['rates', 'Rates notice', 'RN-2018-104455', 'Rates notice 2018/19', '2018-07-20', 'P100001', 'C000123', 'Authority'],

    validate: async (ctx, row: MappedRow) => {
      const mod = (ctx.cell(row, 'module') || '').toLowerCase().trim();
      const type = ctx.cell(row, 'recordType');
      const ref = ctx.cell(row, 'legacyRef');
      const title = ctx.cell(row, 'title');
      if (!mod || !type || !ref || !title) throw new BadRequestException('Module, Record Type, Reference and Title are all required');
      const pn = ctx.cell(row, 'propertyNumber'), cn = ctx.cell(row, 'customerNumber');
      const prop = pn ? (await ctx.c.query(`SELECT id FROM property.property WHERE lower(property_number)=lower($1) LIMIT 1`, [pn])).rows[0] : null;
      const cust = cn ? (await ctx.c.query(`SELECT id FROM property.customer WHERE lower(customer_number)=lower($1) OR lower(legacy_ref)=lower($1) LIMIT 1`, [cn])).rows[0] : null;
      const source = ctx.cell(row, 'sourceSystem') || 'legacy';
      const data: Record<string, string> = {};
      for (const [k, v] of Object.entries(row.raw || {})) if (String(v ?? '').trim() !== '') data[k] = String(v);
      return {
        line: row.line, naturalKey: `${source.toLowerCase()}|${mod}|${type.toLowerCase()}|${ref.toLowerCase()}`,
        facts: { __unlinked: (!!pn && !prop) || (!!cn && !cust) },
        data: {
          source, mod, type, ref, title, date: dateCell(ctx, row, 'recordDate', 'Date'),
          propertyId: prop?.id || null, customerId: cust?.id || null, pn: pn || null, cn: cn || null, data,
          search: [title, ref, type, pn, cn, ...Object.values(data)].filter(Boolean).join(' ').slice(0, 4000),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT lower(source_system)||'|'||module||'|'||lower(record_type)||'|'||lower(legacy_ref) AS k, id FROM property.legacy_archive_record
          WHERE lower(source_system)||'|'||module||'|'||lower(record_type)||'|'||lower(legacy_ref) = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT title, record_date, property_id, customer_id, property_ref, customer_ref, data, search_text FROM property.legacy_archive_record WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.legacy_archive_record SET title=$2, record_date=$3::date, property_id=$4, customer_id=$5, property_ref=$6, customer_ref=$7, data=$8::jsonb, search_text=$9 WHERE id=$1`,
            [id, d.title, d.date, d.propertyId, d.customerId, d.pn, d.cn, JSON.stringify(d.data), d.search]);
          ctx.record('property.legacy_archive_record', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.legacy_archive_record (id, source_system, module, record_type, legacy_ref, title, record_date, property_id, customer_id, property_ref, customer_ref, data, search_text)
           VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11,$12::jsonb,$13)`,
          [newId, d.source, d.mod, d.type, d.ref, d.title, d.date, d.propertyId, d.customerId, d.pn, d.cn, JSON.stringify(d.data), d.search]);
        ctx.record('property.legacy_archive_record', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const mods = (await ctx.c.query(`SELECT module, record_type, count(*)::int AS n FROM property.legacy_archive_record GROUP BY 1,2 ORDER BY 1,2`)).rows as any[];
      const unlinked = (await ctx.c.query(
        `SELECT count(*) FILTER (WHERE property_ref IS NOT NULL AND property_id IS NULL)::int AS p, count(*) FILTER (WHERE customer_ref IS NOT NULL AND customer_id IS NULL)::int AS c FROM property.legacy_archive_record`)).rows[0];
      return {
        checks: [
          { key: 'legacy_archive.counts', label: 'What the archive holds, to compare with the old system', state: 'ok',
            detail: mods.length ? mods.map((m) => `${m.module}, ${m.record_type}: ${m.n}`).join('; ') : 'Nothing has been archived.' },
          { key: 'legacy_archive.unlinked', label: 'Records naming a property or customer that is not in LGERP', state: (unlinked.p || unlinked.c) ? 'warn' : 'ok',
            detail: (unlinked.p || unlinked.c) ? `${unlinked.p} record(s) name a property number and ${unlinked.c} a customer number that matched nothing. They are kept, and found by searching for the number.` : 'Every property and customer named was found.' },
        ],
      };
    },
  };
}
