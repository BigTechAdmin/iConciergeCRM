/* =============================================================================
 * WHAT A COUNCIL OWES, HOLDS AND PAYS ON THE DAY IT GOES LIVE.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * setup-coverage.ts asks whether every MODULE has a loader or a written reason.
 * It could not ask whether every DATASET a council brings across has one, and
 * on 2 November an audit of every table against every loader found eight that
 * a council certainly holds in its old system and could only key by hand:
 *
 *   3.50  trust_holdings       property.trust_holding       money held for others
 *   5.05  asset_components     property.asset_component     needs assets
 *   6.31  employee_pay         property.employee (update)   needs employee
 *   6.32  leave_balances       property.leave_balance       needs employee
 *   6.33  employee_allowances  property.employee_allowance  needs employee
 *   6.34  employee_deductions  property.employee_deduction  needs employee
 *   6.45  risks                property.risk                needs org_unit, logins
 *   6.83  contract_securities  property.contract_security   needs contracts
 *
 * Four of them are money the council owes or holds: bonds and deposits, bank
 * guarantees and retentions, leave owed, and the deductions it pays on to a
 * union, a fund or the Child Support Registrar. The first pay run cannot be
 * right without the employee's tax, bank and super details, and the payroll
 * module already refuses a run on an incomplete record where the council has
 * asked it to, so without employee_pay that refusal fired for every employee.
 *
 * ---- THE DECISION THAT SHAPES THE MONEY LOADERS ----------------------------
 *
 * NOTHING HERE POSTS TO THE LEDGER. The opening trial balance (1.1) already
 * carries the trust liability, the retention held and the leave provision as
 * balances. A bond loaded with a receipt journal would put the same money into
 * the ledger twice. So a trust holding loads as `is_historical` with source
 * `historical` and no receipt journal, a security loads with no journal, and
 * each report compares what was loaded with the account the trial balance
 * holds it in, which is the number an auditor will ask about.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ApplyOutcome, IndexQuery, LoaderCheck, LoaderDefinition, LookupIndex,
} from './loader.types';
import { dateCell, lookupIndex, moneyCell, numberCell, resolveLookup, viaClient } from './loaders';
import { oneOf, optionalRef, resolveRef } from './loaders.shared';

const fixed = (values: readonly string[], source: string): LookupIndex =>
  lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);

const TRUST_KINDS = ['bond', 'deposit', 'retention', 'security', 'unclaimed', 'other'] as const;
const SECURITY_KINDS = ['retention', 'bank_guarantee', 'security_deposit', 'insurance_bond', 'cash_bond'] as const;
const PAY_BASES = ['timesheet', 'salary'] as const;
const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'casual', 'fixed_term', 'trainee'] as const;
const GENDERS = ['female', 'male', 'non_binary', 'not_stated'] as const;
const RISK_CATEGORIES = ['strategic', 'operational', 'financial', 'compliance', 'reputational', 'whs',
  'environmental', 'technology', 'project', 'service_delivery'] as const;
const RISK_LEVELS = ['organisational', 'operational'] as const;
const CONTROL_EFFECTIVENESS = ['effective', 'partly_effective', 'ineffective'] as const;
/** The ATO's PAYG withholding scales the pay engine knows (Schedule 1). */
const TAX_SCALES = [1, 2, 3, 4, 5, 6];

const EMPLOYEE_SQL = `SELECT id FROM property.employee WHERE lower(employee_number)=$1 LIMIT 1`;

const codeIndex = async (q: IndexQuery, table: string, source: string, active = 'is_active'): Promise<LookupIndex> =>
  lookupIndex(await q(`SELECT id, code, name AS label FROM property.${table} ${active ? `WHERE ${active}` : ''} ORDER BY code`), source);

export function goLiveLoaders(): LoaderDefinition[] {
  return [
    trustHoldings(), assetComponents(), employeePay(), leaveBalances(),
    employeeAllowances(), employeeDeductions(), risks(), contractSecurities(),
  ];
}

/* ---- 3.50  Bonds, deposits and other money held for somebody else --------- */
function trustHoldings(): LoaderDefinition {
  return {
    key: 'trust_holdings', module: 'finance', label: 'Bonds and Deposits Held', order: 3.5,
    table: 'property.trust_holding', keyColumn: 'reference',
    dependsOn: ['trialbalance', 'customer'],
    naturalKey: {
      field: 'reference', label: 'Reference',
      describe: 'The old system\'s reference for the bond or deposit, kept. It is what the person quotes when they ask for it back, and loading the file again matches on it. A blank reference is issued the next TR number.',
    },
    guidance: 'Every bond, deposit, retention or security the council is still holding for somebody else on the day it goes live: footpath and kerb damage deposits, hall hire bonds, tree bonds, unclaimed money.\n\n'
      + 'ONLY WHAT IS STILL HELD. A bond that was refunded last year is history and belongs in the Legacy Archive. This file is the list of money somebody can still ask for, and its total should equal the trust liability in the opening trial balance. The load compares the two, account by account.\n\n'
      + 'NOTHING IS RECEIPTED AGAIN. The money is already in the opening trial balance, so each holding comes in marked as historical, with no receipt journal. Refunding one later posts normally.\n\n'
      + 'WHO IT BELONGS TO. A customer number links the holding to the person, so it shows on their record and they can be refunded by the usual route. Where the old system only has a name, give the name: a holding needs one or the other.',
    fields: [
      { code: 'reference', label: 'Reference', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'kind', label: 'Kind', kind: 'lookup', required: true,
        hint: 'bond, deposit, retention, security, unclaimed or other',
        accepts: async () => fixed(TRUST_KINDS, 'the kinds of money held in trust') },
      { code: 'categoryCode', label: 'Trust Category', kind: 'lookup',
        hint: 'Which category, and so which liability account, it is held in',
        accepts: (o) => codeIndex(o.query, 'trust_category', 'the trust categories (Finance, Trust)', 'NOT archived') },
      { code: 'typeCode', label: 'Trust Type', kind: 'lookup',
        accepts: (o) => codeIndex(o.query, 'trust_type', 'the trust types (Finance, Trust)', 'NOT archived') },
      { code: 'customerNumber', label: 'Customer Number' },
      { code: 'holderName', label: 'Held For', hint: 'The name, where there is no customer number' },
      { code: 'propertyNumber', label: 'Property Number', hint: 'Where the bond is for work at a property' },
      { code: 'description', label: 'Description', required: true },
      { code: 'amount', label: 'Amount Held', kind: 'money', required: true },
      { code: 'interestAmount', label: 'Interest Accrued', kind: 'money' },
      { code: 'receivedDate', label: 'Received', kind: 'date', required: true },
      { code: 'receiptReference', label: 'Original Receipt' },
      { code: 'glReference', label: 'Old Ledger Reference' },
    ],
    sample: ['BD-004211', 'bond', '', '', 'C-000412', '', '', 'Footpath and kerb damage deposit, 14 Smith Street',
      '2500.00', '', '03/03/2026', 'R-0091822', ''],

    prepare: async (ctx) => ({
      categories: await codeIndex(viaClient(ctx), 'trust_category', 'the trust categories (Finance, Trust)', 'NOT archived'),
      types: await codeIndex(viaClient(ctx), 'trust_type', 'the trust types (Finance, Trust)', 'NOT archived'),
      customers: new Map<string, string>(), properties: new Map<string, string>(),
    }),

    validate: async (ctx, row, prep) => {
      const description = ctx.cell(row, 'description');
      if (!description) throw new BadRequestException('Description is required: it is what the bond is for, and the person asking for it back will describe it that way.');
      const amount = moneyCell(ctx, row, 'amount', 'Amount Held');
      if (amount === null || amount <= 0) {
        throw new BadRequestException('Amount Held must be more than nothing. A bond that has been refunded in full is not held any more and belongs in the Legacy Archive, not in this file.');
      }
      const interest = moneyCell(ctx, row, 'interestAmount', 'Interest Accrued') ?? 0;
      if (interest < 0) throw new BadRequestException('Interest Accrued cannot be negative.');
      const received = dateCell(ctx, row, 'receivedDate', 'Received');
      if (!received) throw new BadRequestException('Received is required: how long a bond has been held decides when it can be treated as unclaimed money.');
      const customerId = await optionalRef(ctx, prep.customers,
        `SELECT id FROM property.customer WHERE lower(customer_number)=$1 LIMIT 1`,
        ctx.cell(row, 'customerNumber'), 'customer', 'Customers');
      const holderName = ctx.cell(row, 'holderName') || null;
      if (!customerId && !holderName) {
        throw new BadRequestException('Give a Customer Number or a Held For name. Money held for nobody in particular cannot be refunded to anybody.');
      }
      const propertyId = await optionalRef(ctx, prep.properties,
        `SELECT id FROM property.property WHERE lower(property_number)=$1 LIMIT 1`,
        ctx.cell(row, 'propertyNumber'), 'property', 'Properties');
      const reference = ctx.cell(row, 'reference') || null;
      return {
        line: row.line,
        naturalKey: reference ? reference.trim().toLowerCase() : null,
        data: {
          reference, description, amount, interest, received, customerId, holderName, propertyId,
          kind: oneOf(ctx.cell(row, 'kind'), TRUST_KINDS, 'Kind'),
          categoryId: resolveLookup(prep.categories, ctx.cell(row, 'categoryCode'), 'Trust Category'),
          typeId: resolveLookup(prep.types, ctx.cell(row, 'typeCode'), 'Trust Type'),
          receiptReference: ctx.cell(row, 'receiptReference') || null,
          glReference: ctx.cell(row, 'glReference') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT lower(reference) AS k, id FROM property.trust_holding WHERE lower(reference) = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k, x.id]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = r.naturalKey ? existing.get(r.naturalKey) : undefined;
        if (id) {
          const before = (await ctx.c.query(
            `SELECT kind, category_id, type_id, customer_id, holder_name, property_id, description, amount, interest_amount,
                    received_date, receipt_reference, gl_reference, status FROM property.trust_holding WHERE id=$1`, [id])).rows[0];
          if (before.status !== 'held') {
            throw new BadRequestException(`Bond ${d.reference} has already been ${before.status} in LGERP since it was loaded, so the file cannot change it. Take it out of the file.`);
          }
          await ctx.c.query(
            `UPDATE property.trust_holding SET kind=$2, category_id=COALESCE($3, category_id), type_id=COALESCE($4, type_id),
                    customer_id=COALESCE($5, customer_id), holder_name=COALESCE($6, holder_name), property_id=COALESCE($7, property_id),
                    description=$8, amount=$9, interest_amount=$10, received_date=$11,
                    receipt_reference=COALESCE($12, receipt_reference), gl_reference=COALESCE($13, gl_reference), updated_at=now()
              WHERE id=$1`,
            [id, d.kind, d.categoryId, d.typeId, d.customerId, d.holderName, d.propertyId, d.description, d.amount, d.interest,
              d.received, d.receiptReference, d.glReference]);
          ctx.record('property.trust_holding', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const reference = d.reference
          || (await ctx.c.query(`SELECT 'TR' || lpad(nextval('property.trust_holding_seq')::text, 6, '0') AS r`)).rows[0].r;
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.trust_holding
             (id, reference, kind, category_id, type_id, customer_id, holder_name, property_id, source, description,
              amount, interest_amount, received_date, status, receipt_reference, gl_reference, is_historical, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'historical',$9,$10,$11,$12,'held',$13,$14,true,$15)`,
          [newId, reference, d.kind, d.categoryId, d.typeId, d.customerId, d.holderName, d.propertyId, d.description,
            d.amount, d.interest, d.received, d.receiptReference, d.glReference, ctx.userId]);
        ctx.record('property.trust_holding', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: reference.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const held = (await ctx.c.query(
        `SELECT count(*)::int AS n, COALESCE(sum(amount + interest_amount - refunded_amount),0)::numeric AS total,
                count(*) FILTER (WHERE category_id IS NULL)::int AS uncategorised
           FROM property.trust_holding WHERE status='held'`)).rows[0];
      /* THE TIE. Each category names its liability account, and the trial
         balance holds that account's opening balance. Liabilities are credits,
         so the balance is credit minus debit. */
      /* THE TIE, by liability account rather than by category, because
         several categories commonly share one account (bonds and deposits both
         in 2500) and comparing each to the whole account would always disagree.
         Liabilities are credits, so the balance is credit minus debit. */
      const ties = (await ctx.c.query(
        `WITH acct AS (
           SELECT tc.liability_account_code AS account, string_agg(tc.code, ', ' ORDER BY tc.code) AS cats,
                  COALESCE(sum((SELECT sum(h.amount + h.interest_amount - h.refunded_amount) FROM property.trust_holding h
                                 WHERE h.category_id = tc.id AND h.status='held')),0)::numeric AS held
             FROM property.trust_category tc
            WHERE NOT tc.archived AND NOT COALESCE(tc.held_outside_trust, false) AND tc.liability_account_code IS NOT NULL
            GROUP BY tc.liability_account_code)
         SELECT a.account, a.cats, a.held,
                COALESCE((SELECT sum(l.credit - l.debit) FROM property.gl_entry l
                            JOIN property.gl_journal j ON j.id = l.journal_id AND j.status = 'posted'
                            JOIN property.gl_account g ON g.id = l.account_id
                           WHERE g.code = a.account),0)::numeric AS ledger
           FROM acct a`)).rows;
      const off = ties.filter((t: any) => Math.abs(Number(t.held) - Number(t.ledger)) >= 0.01);
      const checks: LoaderCheck[] = [{
        key: 'trust.loaded', label: 'Money held for others, as loaded', state: 'ok', count: Number(held.n),
        detail: `${held.n} holding(s) still held, $${Number(held.total).toFixed(2)} in all including interest. None of it was receipted again: the money is already in the opening trial balance.`,
      }];
      checks.push({
        key: 'trust.ties', label: 'What is held against each trust liability account',
        state: off.length ? 'warn' : 'ok', count: off.length,
        detail: off.length
          ? `${off.length} liability account(s) do not agree with what is held: ${off.slice(0, 5).map((t: any) => `account ${t.account} (${t.cats}) has $${Number(t.ledger).toFixed(2)} in the ledger against $${Number(t.held).toFixed(2)} held`).join('; ')}. Either a bond is missing from the file or the opening balance is wrong, and it is better answered now than at the audit.`
          : 'Every trust liability account agrees to the cent with what is held in it.',
      });
      if (Number(held.uncategorised) > 0) {
        checks.push({
          key: 'trust.uncategorised', label: 'Holdings with no trust category', state: 'warn', count: Number(held.uncategorised),
          detail: `${held.uncategorised} holding(s) have no category, so they cannot be tied to a liability account. Map the Trust Category column and load the file again; it matches on the reference.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 5.05  The components of an asset ------------------------------------- */
function assetComponents(): LoaderDefinition {
  return {
    key: 'asset_components', module: 'assets', label: 'Asset Components', order: 5.05,
    table: 'property.asset_component', dependsOn: ['assets'],
    naturalKey: {
      field: 'name', label: 'Asset Number + Component',
      describe: 'One component is one asset and one component name: the pavement and the seal of the same road segment are two rows. Loading the file again updates the component of that name.',
    },
    guidance: 'Roads, buildings and pipes are depreciated by component, because a seal lasts fifteen years and the pavement under it eighty. Load the asset register first, then this file with one row for each component.\n\n'
      + 'THE COMPONENTS SHOULD ADD UP TO THE ASSET. The load reports any asset whose components cost more or less than the asset\'s fair value (or its cost, where it has never been revalued), which is the first thing a revaluation will trip over.',
    fields: [
      { code: 'assetNumber', label: 'Asset Number', required: true, hint: 'Must already be loaded' },
      { code: 'name', label: 'Component', required: true, hint: 'Seal, pavement, formation, roof, structure, services' },
      { code: 'cost', label: 'Cost or Fair Value', kind: 'money', required: true },
      { code: 'accumulatedDepreciation', label: 'Accumulated Depreciation', kind: 'money' },
      { code: 'residualValue', label: 'Residual Value', kind: 'money' },
      { code: 'usefulLifeYears', label: 'Useful Life (years)', kind: 'number' },
      { code: 'condition', label: 'Condition', kind: 'number', hint: '1 (excellent) to 5 (very poor)' },
      { code: 'depreciatedTo', label: 'Depreciated To', kind: 'date', hint: 'The date depreciation has been charged up to' },
      { code: 'sortOrder', label: 'Order', kind: 'number' },
    ],
    sample: ['RD-00102', 'Seal', '84000', '42000', '0', '15', '3', '30/06/2026', '1'],

    prepare: async () => ({ assets: new Map<string, string>() }),

    validate: async (ctx, row, prep) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Component is required.');
      const assetId = await resolveRef(ctx, prep.assets,
        `SELECT id FROM property.asset WHERE lower(asset_number)=$1 LIMIT 1`,
        ctx.cell(row, 'assetNumber'), 'asset', 'the Fixed-Asset Register');
      const cost = moneyCell(ctx, row, 'cost', 'Cost or Fair Value');
      if (cost === null || cost < 0) throw new BadRequestException('Cost or Fair Value is required and cannot be negative.');
      const acc = moneyCell(ctx, row, 'accumulatedDepreciation', 'Accumulated Depreciation') ?? 0;
      const residual = moneyCell(ctx, row, 'residualValue', 'Residual Value') ?? 0;
      if (acc < 0 || residual < 0) throw new BadRequestException('Accumulated depreciation and residual value cannot be negative.');
      if (acc > cost) throw new BadRequestException(`This component has been depreciated by ${acc}, more than it cost (${cost}). A component cannot be worth less than nothing.`);
      const life = numberCell(ctx, row, 'usefulLifeYears', 'Useful Life (years)');
      if (life !== null && (life <= 0 || !Number.isInteger(life))) throw new BadRequestException('Useful Life is a whole number of years, more than nought.');
      const condition = numberCell(ctx, row, 'condition', 'Condition');
      if (condition !== null && (condition < 1 || condition > 5 || !Number.isInteger(condition))) throw new BadRequestException('Condition is a whole number from 1 (excellent) to 5 (very poor).');
      return {
        line: row.line,
        naturalKey: `${ctx.cell(row, 'assetNumber').trim().toLowerCase()}|${name.trim().toLowerCase()}`,
        data: {
          assetId, name, cost, acc, residual, life, condition,
          depreciatedTo: dateCell(ctx, row, 'depreciatedTo', 'Depreciated To'),
          sortOrder: numberCell(ctx, row, 'sortOrder', 'Order'),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT lower(a.asset_number)||'|'||lower(c.name) AS k, c.id FROM property.asset_component c
           JOIN property.asset a ON a.id=c.asset_id WHERE lower(a.asset_number)||'|'||lower(c.name) = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k, x.id]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT cost, accumulated_depreciation, residual_value, useful_life_years, condition, depreciated_to, sort_order FROM property.asset_component WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(
            `UPDATE property.asset_component SET cost=$2, accumulated_depreciation=$3, residual_value=$4,
                    useful_life_years=COALESCE($5, useful_life_years), condition=COALESCE($6, condition),
                    depreciated_to=COALESCE($7, depreciated_to), sort_order=COALESCE($8, sort_order), updated_at=now() WHERE id=$1`,
            [id, d.cost, d.acc, d.residual, d.life, d.condition, d.depreciatedTo, d.sortOrder]);
          ctx.record('property.asset_component', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.asset_component (id, asset_id, name, cost, accumulated_depreciation, residual_value,
                  useful_life_years, condition, depreciated_to, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9, (SELECT depreciated_to FROM property.asset WHERE id=$2)),COALESCE($10,1))`,
          [newId, d.assetId, d.name, d.cost, d.acc, d.residual, d.life, d.condition, d.depreciatedTo, d.sortOrder]);
        ctx.record('property.asset_component', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n, (array_agg(asset_number ORDER BY asset_number))[1:5] AS examples FROM (
           SELECT a.asset_number FROM property.asset a JOIN property.asset_component c ON c.asset_id=a.id
            GROUP BY a.id, a.asset_number, a.fair_value, a.acquisition_cost HAVING abs(sum(c.cost) - COALESCE(a.fair_value, a.acquisition_cost, 0)) >= 1) x`)).rows[0];
      const total = (await ctx.c.query(`SELECT count(*)::int AS n, count(DISTINCT asset_id)::int AS assets FROM property.asset_component`)).rows[0];
      const checks: LoaderCheck[] = [{
        key: 'components.loaded', label: 'Components held', state: 'ok', count: Number(total.n),
        detail: `${total.n} component(s) across ${total.assets} asset(s).`,
      }, {
        key: 'components.sum', label: 'Assets whose components do not add up to the asset',
        state: Number(r.n) ? 'warn' : 'ok', count: Number(r.n),
        detail: Number(r.n)
          ? `${r.n} asset(s) have components costing more or less than the asset itself${(r.examples || []).length ? `, including ${(r.examples as string[]).join(', ')}` : ''}. A component is missing from the file, or the asset's own cost is stale.`
          : 'Every componentised asset\'s components add up to the asset.',
      }];
      return { checks };
    },
  };
}

/* ---- 6.31  What the first pay run needs to know about each employee ------- */
function employeePay(): LoaderDefinition {
  const COLS = ['pay_group_id', 'pay_basis', 'employment_type', 'annual_salary', 'ordinary_weekly_hours', 'tax_scale', 'tfn',
    'bank_bsb', 'bank_account_number', 'bank_account_name', 'super_fund_name', 'super_fund_abn', 'super_fund_usi',
    'super_member_number', 'employer_super_extra_pct', 'cost_centre_code', 'work_location', 'date_of_birth', 'gender',
    'lg_commencement_date', 'lsl_prior_service_years', 'lsl_prior_employer', 'home_address_line1', 'home_address_line2',
    'home_suburb', 'home_state', 'home_postcode'];
  return {
    key: 'employee_pay', module: 'people', label: 'Employee Pay, Tax and Super Details', order: 6.31,
    table: 'property.employee', dependsOn: ['employee'],
    naturalKey: {
      field: 'employeeNumber', label: 'Employee Number',
      describe: 'Adds the pay details to an employee already loaded. It never creates an employee, and loading it again overwrites the details with the newer file.',
    },
    guidance: 'The details the first pay run cannot be made without: pay group, how they are paid, tax scale and TFN, bank account, super fund, cost centre and work location. Load the Employees file first; this one adds to it.\n\n'
      + 'THE PAY RUN CHECKS THE SAME THINGS. Where the council has asked for incomplete records to be blocked, a pay run refuses anybody missing a pay group, bank account, tax scale, employment type, cost centre, work location or start date, or a salary when they are salaried. The load reports exactly those employees, so the list is worked through before the first run rather than during it.\n\n'
      + 'THIS FILE HOLDS TAX FILE NUMBERS AND BANK ACCOUNTS. Move it the way the council moves payroll files. The migration ledger is cleared after thirty days, and the employee record shows a TFN only to payroll officers.',
    fields: [
      { code: 'employeeNumber', label: 'Employee Number', required: true },
      { code: 'payGroupCode', label: 'Pay Group', kind: 'lookup',
        accepts: (o) => codeIndex(o.query, 'pay_group', 'the pay groups (Payroll, Pay groups)') },
      { code: 'payBasis', label: 'Paid By', kind: 'lookup', hint: 'timesheet or salary',
        accepts: async () => fixed(PAY_BASES, 'the ways an employee is paid') },
      { code: 'employmentType', label: 'Employment Type', kind: 'lookup',
        hint: 'full_time, part_time, casual, fixed_term or trainee',
        accepts: async () => fixed(EMPLOYMENT_TYPES, 'the employment types') },
      { code: 'annualSalary', label: 'Annual Salary', kind: 'money' },
      { code: 'ordinaryWeeklyHours', label: 'Ordinary Weekly Hours', kind: 'number' },
      { code: 'taxScale', label: 'Tax Scale', kind: 'number', hint: 'ATO scale 1 to 6; 2 claims the tax-free threshold' },
      { code: 'tfn', label: 'Tax File Number' },
      { code: 'bankBsb', label: 'BSB' },
      { code: 'bankAccountNumber', label: 'Account Number' },
      { code: 'bankAccountName', label: 'Account Name' },
      { code: 'superFundName', label: 'Super Fund' },
      { code: 'superFundAbn', label: 'Super Fund ABN' },
      { code: 'superFundUsi', label: 'Super Fund USI' },
      { code: 'superMemberNumber', label: 'Member Number' },
      { code: 'employerSuperExtraPct', label: 'Extra Employer Super %', kind: 'number' },
      { code: 'costCentreCode', label: 'Cost Centre' },
      { code: 'workLocation', label: 'Work Location' },
      { code: 'dateOfBirth', label: 'Date of Birth', kind: 'date' },
      { code: 'gender', label: 'Gender', kind: 'lookup', hint: 'female, male, non_binary or not_stated',
        accepts: async () => fixed(GENDERS, 'the values Single Touch Payroll accepts') },
      { code: 'lgCommencementDate', label: 'Local Government Service From', kind: 'date' },
      { code: 'lslPriorServiceYears', label: 'Prior LSL Service (years)', kind: 'number' },
      { code: 'lslPriorEmployer', label: 'Prior LSL Employer' },
      { code: 'homeAddressLine1', label: 'Home Address' },
      { code: 'homeAddressLine2', label: 'Home Address Line 2' },
      { code: 'homeSuburb', label: 'Home Suburb' },
      { code: 'homeState', label: 'Home State' },
      { code: 'homePostcode', label: 'Home Postcode' },
    ],
    sample: ['E-00042', '', 'salary', 'full_time', '96500', '35', '2', '123456782', '062000', '12345678', 'J Citizen',
      'Active Super', '65127917725', 'LGS0001AU', '000123456', '', 'CC-210', 'Works Depot', '14/02/1984', 'female',
      '03/07/2012', '', '', '12 Example Street', '', 'Testville', 'NSW', '2000'],

    prepare: async (ctx) => ({
      payGroups: await codeIndex(viaClient(ctx), 'pay_group', 'the pay groups (Payroll, Pay groups)'),
      employees: new Map<string, string>(),
    }),

    validate: async (ctx, row, prep) => {
      const employeeId = await resolveRef(ctx, prep.employees, EMPLOYEE_SQL,
        ctx.cell(row, 'employeeNumber'), 'employee', 'Employees');
      const opt = (f: string, allowed: readonly string[], label: string) => (ctx.cell(row, f) ? oneOf(ctx.cell(row, f), allowed, label) : null);
      const taxScale = numberCell(ctx, row, 'taxScale', 'Tax Scale');
      if (taxScale !== null && !TAX_SCALES.includes(taxScale)) throw new BadRequestException(`Tax Scale "${taxScale}" is not one of the ATO's scales 1 to 6.`);
      const digits = (f: string) => ctx.cell(row, f).replace(/[\s-]/g, '');
      const tfn = digits('tfn') || null;
      if (tfn && !validTfn(tfn)) throw new BadRequestException('That Tax File Number fails the ATO check digit. It has been mistyped or a digit dropped in the export.');
      const bsb = digits('bankBsb') || null;
      if (bsb && !/^\d{6}$/.test(bsb)) throw new BadRequestException(`BSB "${ctx.cell(row, 'bankBsb')}" is not six digits.`);
      const account = digits('bankAccountNumber') || null;
      if (account && !/^\d{5,9}$/.test(account)) throw new BadRequestException('Account Number must be five to nine digits.');
      const salary = moneyCell(ctx, row, 'annualSalary', 'Annual Salary');
      if (salary !== null && salary < 0) throw new BadRequestException('Annual Salary cannot be negative.');
      const hours = numberCell(ctx, row, 'ordinaryWeeklyHours', 'Ordinary Weekly Hours');
      if (hours !== null && (hours <= 0 || hours > 80)) throw new BadRequestException('Ordinary Weekly Hours must be more than nought and no more than 80.');
      const extra = numberCell(ctx, row, 'employerSuperExtraPct', 'Extra Employer Super %');
      if (extra !== null && (extra < 0 || extra > 20)) throw new BadRequestException('Extra Employer Super % is between 0 and 20.');
      const usi = ctx.cell(row, 'superFundUsi') || null;
      const t = (f: string) => ctx.cell(row, f) || null;
      return {
        line: row.line,
        naturalKey: ctx.cell(row, 'employeeNumber').trim().toLowerCase(),
        data: {
          employeeId, vals: [
            resolveLookup(prep.payGroups, ctx.cell(row, 'payGroupCode'), 'Pay Group'),
            opt('payBasis', PAY_BASES, 'Paid By'), opt('employmentType', EMPLOYMENT_TYPES, 'Employment Type'),
            salary, hours, taxScale, tfn, bsb, account, t('bankAccountName'), t('superFundName'),
            digits('superFundAbn') || null, usi, t('superMemberNumber'), extra, t('costCentreCode'), t('workLocation'),
            dateCell(ctx, row, 'dateOfBirth', 'Date of Birth'), opt('gender', GENDERS, 'Gender'),
            dateCell(ctx, row, 'lgCommencementDate', 'Local Government Service From'),
            numberCell(ctx, row, 'lslPriorServiceYears', 'Prior LSL Service (years)'), t('lslPriorEmployer'),
            t('homeAddressLine1'), t('homeAddressLine2'), t('homeSuburb'), t('homeState'), t('homePostcode'),
          ],
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT lower(employee_number) AS k, id FROM property.employee WHERE lower(employee_number) = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k, x.id]));
    },

    apply: async (ctx, rows) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const id = r.data.employeeId;
        const before = (await ctx.c.query(`SELECT ${COLS.join(', ')} FROM property.employee WHERE id=$1`, [id])).rows[0];
        /* A blank cell leaves what is there. An export that omits the super
           fund column must not wipe the super fund somebody keyed last week. */
        const sets = COLS.map((c, i) => `${c}=COALESCE($${i + 2}, ${c})`).join(', ');
        await ctx.c.query(`UPDATE property.employee SET ${sets}, updated_at=now() WHERE id=$1`, [id, ...r.data.vals]);
        ctx.record('property.employee', id, 'update', before);
        out.push({ line: r.line, action: 'update', id });
      }
      return out;
    },

    report: async (ctx) => {
      const inc = (await ctx.c.query(
        `SELECT count(*)::int AS n, (array_agg(employee_number ORDER BY employee_number))[1:8] AS examples
           FROM property.employee e WHERE e.status <> 'terminated'
            AND (e.pay_group_id IS NULL OR e.bank_bsb IS NULL OR e.bank_account_number IS NULL OR e.tax_scale IS NULL OR e.employment_type IS NULL
                 OR e.cost_centre_code IS NULL OR e.work_location IS NULL OR e.start_date IS NULL OR (e.pay_basis='salary' AND COALESCE(e.annual_salary,0) <= 0))`)).rows[0];
      const sup = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.employee WHERE status <> 'terminated' AND (super_fund_usi IS NULL OR super_member_number IS NULL)`)).rows[0];
      return {
        checks: [{
          key: 'pay.incomplete', label: 'Employees the first pay run would refuse',
          state: Number(inc.n) ? 'warn' : 'ok', count: Number(inc.n),
          detail: Number(inc.n)
            ? `${inc.n} current employee(s) are missing something the pay run checks${(inc.examples || []).length ? `, including ${(inc.examples as string[]).join(', ')}` : ''}: a pay group, bank account, tax scale, employment type, cost centre, work location, start date, or a salary when salaried. Each employee's record says which.`
            : 'Every current employee has everything the pay run checks.',
        }, {
          key: 'pay.super', label: 'Employees with no super fund USI or member number',
          state: Number(sup.n) ? 'warn' : 'ok', count: Number(sup.n),
          detail: Number(sup.n)
            ? `${sup.n} current employee(s) cannot be included in a super contribution file until their fund's USI and their member number are recorded.`
            : 'Every current employee can be included in a super contribution file.',
        }],
      };
    },
  };
}

/** The ATO's TFN check: weights 1,4,3,7,5,8,6,9,10 and the sum divisible by 11. */
function validTfn(tfn: string): boolean {
  if (!/^\d{8,9}$/.test(tfn)) return false;
  const w = tfn.length === 9 ? [1, 4, 3, 7, 5, 8, 6, 9, 10] : [10, 7, 8, 4, 6, 3, 5, 1];
  const sum = tfn.split('').reduce((s, d, i) => s + Number(d) * w[i], 0);
  return sum % 11 === 0;
}

/* ---- 6.32  Leave owed ----------------------------------------------------- */
function leaveBalances(): LoaderDefinition {
  return {
    key: 'leave_balances', module: 'people', label: 'Leave Balances', order: 6.32,
    table: 'property.leave_balance', dependsOn: ['employee'],
    naturalKey: {
      field: 'leaveTypeCode', label: 'Employee Number + Leave Type',
      describe: 'One balance per employee per kind of leave. Loading the file again replaces the balance, so a final file from the last pay run in the old system can be loaded over a rehearsal.',
    },
    guidance: 'Every employee\'s leave balance as at the last pay run in the old system: annual, personal, long service and any other leave the council keeps a balance for.\n\n'
      + 'THIS IS MONEY OWED. Annual and long service leave are a provision in the balance sheet, and the load totals the hours of each kind so they can be checked against the old system\'s leave liability report.\n\n'
      + 'GIVE THE DATE THE BALANCES ARE AS AT. Leave accrues from that date in LGERP, so a balance dated a fortnight early is a fortnight of leave counted twice.',
    fields: [
      { code: 'employeeNumber', label: 'Employee Number', required: true },
      { code: 'leaveTypeCode', label: 'Leave Type', kind: 'lookup', required: true,
        accepts: (o) => codeIndex(o.query, 'leave_type', 'the leave types (Payroll, Leave types)') },
      { code: 'balanceHours', label: 'Balance (hours)', kind: 'number', required: true },
      { code: 'accruedHours', label: 'Accrued (hours)', kind: 'number' },
      { code: 'takenHours', label: 'Taken (hours)', kind: 'number' },
      { code: 'asAt', label: 'As At', kind: 'date', required: true },
    ],
    sample: ['E-00042', 'ANNUAL', '152.5', '', '', '30/06/2026'],

    prepare: async (ctx) => ({
      types: await codeIndex(viaClient(ctx), 'leave_type', 'the leave types (Payroll, Leave types)'),
      negOk: new Set(((await ctx.c.query(`SELECT id FROM property.leave_type WHERE allow_negative`)).rows as any[]).map((x) => x.id)),
      employees: new Map<string, string>(),
    }),

    validate: async (ctx, row, prep) => {
      const employeeId = await resolveRef(ctx, prep.employees, EMPLOYEE_SQL, ctx.cell(row, 'employeeNumber'), 'employee', 'Employees');
      const typeId = resolveLookup(prep.types, ctx.cell(row, 'leaveTypeCode'), 'Leave Type', { required: true })!;
      const balance = numberCell(ctx, row, 'balanceHours', 'Balance (hours)');
      if (balance === null) throw new BadRequestException('Balance (hours) is required. A nil balance is written as 0.');
      if (balance < 0 && !prep.negOk.has(typeId)) {
        throw new BadRequestException(`A balance of ${balance} hours is negative and this leave type does not allow leave in advance. Either the balance is wrong or the leave type should allow it (Payroll, Leave types).`);
      }
      const asAt = dateCell(ctx, row, 'asAt', 'As At');
      if (!asAt) throw new BadRequestException('As At is required: leave accrues from that date, so without it a balance can be counted twice.');
      const accrued = numberCell(ctx, row, 'accruedHours', 'Accrued (hours)');
      const taken = numberCell(ctx, row, 'takenHours', 'Taken (hours)');
      return {
        line: row.line,
        naturalKey: `${ctx.cell(row, 'employeeNumber').trim().toLowerCase()}|${typeId}`,
        data: { employeeId, typeId, balance, accrued: accrued ?? Math.max(balance, 0), taken: taken ?? 0, asAt },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT lower(e.employee_number)||'|'||b.leave_type_id AS k, b.id FROM property.leave_balance b
           JOIN property.employee e ON e.id=b.employee_id WHERE lower(e.employee_number)||'|'||b.leave_type_id = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k, x.id]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT accrued_hours, taken_hours, balance_hours, as_at FROM property.leave_balance WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.leave_balance SET accrued_hours=$2, taken_hours=$3, balance_hours=$4, as_at=$5, updated_at=now() WHERE id=$1`,
            [id, d.accrued, d.taken, d.balance, d.asAt]);
          ctx.record('property.leave_balance', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.leave_balance (id, employee_id, leave_type_id, accrued_hours, taken_hours, balance_hours, as_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`, [newId, d.employeeId, d.typeId, d.accrued, d.taken, d.balance, d.asAt]);
        ctx.record('property.leave_balance', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const byType = (await ctx.c.query(
        `SELECT t.code, count(*)::int AS n, sum(b.balance_hours)::numeric AS hours FROM property.leave_balance b
           JOIN property.leave_type t ON t.id=b.leave_type_id GROUP BY t.code, t.sort_order ORDER BY t.sort_order, t.code`)).rows;
      const dates = (await ctx.c.query(`SELECT count(DISTINCT as_at)::int AS n FROM property.leave_balance`)).rows[0];
      const checks: LoaderCheck[] = [{
        key: 'leave.totals', label: 'Hours owed by leave type, to compare with the old system\'s leave liability report',
        state: 'ok', count: byType.reduce((s: number, x: any) => s + Number(x.n), 0),
        detail: byType.map((x: any) => `${x.code}: ${Number(x.hours).toFixed(2)} hours over ${x.n} employee(s)`).join('; ') || 'No balances held.',
      }];
      if (Number(dates.n) > 1) {
        checks.push({
          key: 'leave.dates', label: 'Balances as at more than one date', state: 'warn', count: Number(dates.n),
          detail: `The balances are as at ${dates.n} different dates. A cutover normally takes every balance from the same final pay run; a mix usually means part of an earlier rehearsal file is still loaded.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 6.33  Allowances paid every pay -------------------------------------- */
function employeeAllowances(): LoaderDefinition {
  return {
    key: 'employee_allowances', module: 'people', label: 'Standing Allowances', order: 6.33,
    table: 'property.employee_allowance', dependsOn: ['employee'],
    naturalKey: {
      field: 'allowanceTypeCode', label: 'Employee Number + Allowance + Start',
      describe: 'One allowance for one employee from one date. Loading the file again updates the end date.',
    },
    guidance: 'The allowances each employee is paid every pay without claiming them: a tool allowance, a licence allowance, a first aid allowance. Allowances claimed on a timesheet are not loaded here, because they are claimed again.',
    fields: [
      { code: 'employeeNumber', label: 'Employee Number', required: true },
      { code: 'allowanceTypeCode', label: 'Allowance', kind: 'lookup', required: true,
        accepts: (o) => codeIndex(o.query, 'allowance_type', 'the allowance types (Payroll, Allowances)') },
      { code: 'startDate', label: 'From', kind: 'date', required: true },
      { code: 'endDate', label: 'To', kind: 'date' },
    ],
    sample: ['E-00042', 'TOOL', '01/07/2025', ''],

    prepare: async (ctx) => ({
      types: await codeIndex(viaClient(ctx), 'allowance_type', 'the allowance types (Payroll, Allowances)'),
      employees: new Map<string, string>(),
    }),

    validate: async (ctx, row, prep) => {
      const employeeId = await resolveRef(ctx, prep.employees, EMPLOYEE_SQL, ctx.cell(row, 'employeeNumber'), 'employee', 'Employees');
      const typeId = resolveLookup(prep.types, ctx.cell(row, 'allowanceTypeCode'), 'Allowance', { required: true })!;
      const start = dateCell(ctx, row, 'startDate', 'From');
      if (!start) throw new BadRequestException('From is required.');
      const end = dateCell(ctx, row, 'endDate', 'To');
      if (end && end < start) throw new BadRequestException(`This allowance ends (${end}) before it starts (${start}).`);
      return { line: row.line, naturalKey: `${employeeId}|${typeId}|${start}`, data: { employeeId, typeId, start, end } };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT employee_id||'|'||allowance_type_id||'|'||start_date AS k, id FROM property.employee_allowance
                                    WHERE employee_id||'|'||allowance_type_id||'|'||start_date = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k, x.id]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT end_date FROM property.employee_allowance WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.employee_allowance SET end_date=$2 WHERE id=$1`, [id, d.end]);
          ctx.record('property.employee_allowance', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(`INSERT INTO property.employee_allowance (id, employee_id, allowance_type_id, start_date, end_date, created_by)
                           VALUES ($1,$2,$3,$4,$5,$6)`, [newId, d.employeeId, d.typeId, d.start, d.end, ctx.userId]);
        ctx.record('property.employee_allowance', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(`SELECT count(*)::int AS n, count(DISTINCT employee_id)::int AS e FROM property.employee_allowance WHERE end_date IS NULL OR end_date >= current_date`)).rows[0];
      return { checks: [{ key: 'allowances.current', label: 'Allowances being paid', state: 'ok', count: Number(r.n),
        detail: `${r.n} current allowance(s) across ${r.e} employee(s).` }] };
    },
  };
}

/* ---- 6.34  Deductions taken every pay ------------------------------------- */
function employeeDeductions(): LoaderDefinition {
  return {
    key: 'employee_deductions', module: 'people', label: 'Standing Deductions', order: 6.34,
    table: 'property.employee_deduction', dependsOn: ['employee'],
    naturalKey: {
      field: 'deductionTypeCode', label: 'Employee Number + Deduction + Start',
      describe: 'One deduction for one employee from one date. Loading the file again updates the amount and the end date.',
    },
    guidance: 'Everything taken from an employee\'s pay every pay and paid on to somebody: salary sacrifice to super, novated leases, union fees, the social club, child support garnishees, extra tax.\n\n'
      + 'CHILD SUPPORT IS A LEGAL ORDER. A garnishee that does not come across is a deduction the council is required by law to make and is not making, so give the Registrar\'s reference for every one.\n\n'
      + 'AN AMOUNT OR A PERCENTAGE, NOT BOTH. A deduction is a fixed amount each pay or a percentage of gross pay.',
    fields: [
      { code: 'employeeNumber', label: 'Employee Number', required: true },
      { code: 'deductionTypeCode', label: 'Deduction', kind: 'lookup', required: true,
        accepts: (o) => codeIndex(o.query, 'payroll_deduction_type', 'the deduction types (Payroll, Deductions)') },
      { code: 'amountPerPay', label: 'Amount Each Pay', kind: 'money' },
      { code: 'percentOfGross', label: 'Percent of Gross', kind: 'number' },
      { code: 'startDate', label: 'From', kind: 'date', required: true },
      { code: 'endDate', label: 'To', kind: 'date' },
      { code: 'reference', label: 'Reference', hint: 'The fund member number, lease number or Registrar reference' },
      { code: 'note', label: 'Note' },
    ],
    sample: ['E-00042', 'UNION', '18.40', '', '01/07/2025', '', 'USU-118822', ''],

    prepare: async (ctx) => ({
      types: await codeIndex(viaClient(ctx), 'payroll_deduction_type', 'the deduction types (Payroll, Deductions)'),
      childSupport: new Set(((await ctx.c.query(`SELECT id FROM property.payroll_deduction_type WHERE code='CHILD_SUPPORT'`)).rows as any[]).map((x) => x.id)),
      employees: new Map<string, string>(),
    }),

    validate: async (ctx, row, prep) => {
      const employeeId = await resolveRef(ctx, prep.employees, EMPLOYEE_SQL, ctx.cell(row, 'employeeNumber'), 'employee', 'Employees');
      const typeId = resolveLookup(prep.types, ctx.cell(row, 'deductionTypeCode'), 'Deduction', { required: true })!;
      const amount = moneyCell(ctx, row, 'amountPerPay', 'Amount Each Pay');
      const pct = numberCell(ctx, row, 'percentOfGross', 'Percent of Gross');
      if ((amount === null) === (pct === null)) {
        throw new BadRequestException('Give an Amount Each Pay or a Percent of Gross, and only one of them.');
      }
      if (amount !== null && amount <= 0) throw new BadRequestException('Amount Each Pay must be more than nothing.');
      if (pct !== null && (pct <= 0 || pct > 100)) throw new BadRequestException('Percent of Gross is more than 0 and no more than 100.');
      const start = dateCell(ctx, row, 'startDate', 'From');
      if (!start) throw new BadRequestException('From is required.');
      const end = dateCell(ctx, row, 'endDate', 'To');
      if (end && end < start) throw new BadRequestException(`This deduction ends (${end}) before it starts (${start}).`);
      const reference = ctx.cell(row, 'reference') || null;
      if (prep.childSupport.has(typeId) && !reference) {
        throw new BadRequestException('A child support deduction needs the Registrar\'s reference. It is a legal order, and the payment to the Registrar is matched on it.');
      }
      return {
        line: row.line, naturalKey: `${employeeId}|${typeId}|${start}`,
        data: { employeeId, typeId, amount, pct, start, end, reference, note: ctx.cell(row, 'note') || null },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT employee_id||'|'||deduction_type_id||'|'||start_date AS k, id FROM property.employee_deduction
                                    WHERE employee_id||'|'||deduction_type_id||'|'||start_date = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k, x.id]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT amount_per_pay, percent_of_gross, end_date, reference, note FROM property.employee_deduction WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.employee_deduction SET amount_per_pay=$2, percent_of_gross=$3, end_date=$4,
                                    reference=COALESCE($5, reference), note=COALESCE($6, note) WHERE id=$1`,
            [id, d.amount, d.pct, d.end, d.reference, d.note]);
          ctx.record('property.employee_deduction', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.employee_deduction (id, employee_id, deduction_type_id, amount_per_pay, percent_of_gross, start_date, end_date, reference, note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [newId, d.employeeId, d.typeId, d.amount, d.pct, d.start, d.end, d.reference, d.note, ctx.userId]);
        ctx.record('property.employee_deduction', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT t.code, count(*)::int AS n FROM property.employee_deduction d JOIN property.payroll_deduction_type t ON t.id=d.deduction_type_id
          WHERE d.end_date IS NULL OR d.end_date >= current_date GROUP BY t.code ORDER BY t.code`)).rows;
      return { checks: [{ key: 'deductions.current', label: 'Deductions being taken, by kind', state: 'ok',
        count: r.reduce((s: number, x: any) => s + Number(x.n), 0),
        detail: r.map((x: any) => `${x.code}: ${x.n}`).join('; ') || 'None.' }] };
    },
  };
}

/* ---- 6.45  The risk register ---------------------------------------------- */
function risks(): LoaderDefinition {
  return {
    key: 'risks', module: 'people', label: 'Risk Register', order: 6.45,
    table: 'property.risk', keyColumn: 'risk_number', dependsOn: ['org_unit'],
    naturalKey: {
      field: 'riskNumber', label: 'Risk Number',
      describe: 'Your own risk number, kept. The Audit, Risk and Improvement Committee knows each risk by it.',
      sequence: 'RISK_NUMBER',
    },
    guidance: 'The council\'s risk register, which almost every council holds today as a spreadsheet reported to its Audit, Risk and Improvement Committee.\n\n'
      + 'LIKELIHOOD AND CONSEQUENCE ARE 1 TO 5, on the council\'s own matrix. The inherent rating is before controls and the residual rating after them, and both are required, because a risk with no rating cannot be placed on the matrix or reported.\n\n'
      + 'THE OWNER IS A PERSON WHO SIGNS IN. Load Staff Sign-ins first and give the owner\'s login name or email, so the review reminders reach them.',
    fields: [
      { code: 'riskNumber', label: 'Risk Number', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'title', label: 'Risk', required: true },
      { code: 'description', label: 'Description' },
      { code: 'riskDrivers', label: 'Causes', hint: 'What could bring the risk about' },
      { code: 'consequences', label: 'Consequences' },
      { code: 'category', label: 'Category', kind: 'lookup', required: true,
        hint: RISK_CATEGORIES.join(', '), accepts: async () => fixed(RISK_CATEGORIES, 'the risk categories') },
      { code: 'riskLevel', label: 'Level', kind: 'lookup', hint: 'organisational or operational',
        accepts: async () => fixed(RISK_LEVELS, 'the levels a risk is held at') },
      { code: 'orgUnitCode', label: 'Organisation Unit' },
      { code: 'owner', label: 'Owner', hint: 'Login name or email' },
      { code: 'inherentLikelihood', label: 'Inherent Likelihood', kind: 'number', required: true },
      { code: 'inherentConsequence', label: 'Inherent Consequence', kind: 'number', required: true },
      { code: 'existingControls', label: 'Existing Controls' },
      { code: 'controlEffectiveness', label: 'Control Effectiveness', kind: 'lookup',
        hint: 'effective, partly_effective or ineffective', accepts: async () => fixed(CONTROL_EFFECTIVENESS, 'how well the controls work') },
      { code: 'residualLikelihood', label: 'Residual Likelihood', kind: 'number', required: true },
      { code: 'residualConsequence', label: 'Residual Consequence', kind: 'number', required: true },
      { code: 'targetLikelihood', label: 'Target Likelihood', kind: 'number' },
      { code: 'targetConsequence', label: 'Target Consequence', kind: 'number' },
      { code: 'reviewMonths', label: 'Review Every (months)', kind: 'number' },
      { code: 'nextReviewOn', label: 'Next Review', kind: 'date' },
    ],
    sample: ['R-012', 'Failure of a major stormwater asset', 'Collapse of an ageing trunk drain under a road',
      'Asset age; deferred renewals', 'Road closure; property flooding', 'service_delivery', 'operational', '', '',
      '3', '4', 'CCTV inspection program; renewal budget', 'partly_effective', '2', '4', '', '', '6', '31/03/2027'],

    prepare: async () => ({ units: new Map<string, string>(), users: new Map<string, string>() }),

    validate: async (ctx, row, prep) => {
      const title = ctx.cell(row, 'title');
      if (!title) throw new BadRequestException('Risk is required: it is the risk\'s name on the register and the matrix.');
      const score = (f: string, label: string, required: boolean) => {
        const v = numberCell(ctx, row, f, label);
        if (v === null) { if (required) throw new BadRequestException(`${label} is required, from 1 to 5 on the council's matrix.`); return null; }
        if (!Number.isInteger(v) || v < 1 || v > 5) throw new BadRequestException(`${label} is a whole number from 1 to 5.`);
        return v;
      };
      const il = score('inherentLikelihood', 'Inherent Likelihood', true);
      const ic = score('inherentConsequence', 'Inherent Consequence', true);
      const rl = score('residualLikelihood', 'Residual Likelihood', true);
      const rc = score('residualConsequence', 'Residual Consequence', true);
      const tl = score('targetLikelihood', 'Target Likelihood', false);
      const tc = score('targetConsequence', 'Target Consequence', false);
      if ((tl === null) !== (tc === null)) throw new BadRequestException('Give both a Target Likelihood and a Target Consequence, or neither.');
      const reviewMonths = numberCell(ctx, row, 'reviewMonths', 'Review Every (months)');
      if (reviewMonths !== null && (reviewMonths < 1 || reviewMonths > 36)) throw new BadRequestException('Review Every is between 1 and 36 months.');
      const orgUnitId = await optionalRef(ctx, prep.units, `SELECT id FROM property.org_unit WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'orgUnitCode'), 'organisation unit', 'Organisation Units');
      const ownerId = await optionalRef(ctx, prep.users,
        `SELECT id FROM platform.app_user WHERE lower(username)=$1 OR lower(email)=$1 LIMIT 1`,
        ctx.cell(row, 'owner'), 'staff sign-in', 'Staff Sign-ins');
      const riskNumber = ctx.cell(row, 'riskNumber') || null;
      if (riskNumber) ctx.claimSequence('RISK_NUMBER', riskNumber);
      const ce = ctx.cell(row, 'controlEffectiveness');
      return {
        line: row.line,
        naturalKey: riskNumber ? riskNumber.trim().toLowerCase() : null,
        data: {
          riskNumber, title, il, ic, rl, rc, tl, tc, orgUnitId, ownerId,
          reviewMonths: reviewMonths ?? 6,
          description: ctx.cell(row, 'description') || null, causes: ctx.cell(row, 'riskDrivers') || null,
          consequences: ctx.cell(row, 'consequences') || null, controls: ctx.cell(row, 'existingControls') || null,
          category: oneOf(ctx.cell(row, 'category'), RISK_CATEGORIES, 'Category'),
          level: oneOf(ctx.cell(row, 'riskLevel'), RISK_LEVELS, 'Level', 'operational'),
          effectiveness: ce ? oneOf(ce, CONTROL_EFFECTIVENESS, 'Control Effectiveness') : null,
          nextReview: dateCell(ctx, row, 'nextReviewOn', 'Next Review'),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT lower(risk_number) AS k, id FROM property.risk WHERE lower(risk_number) = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k, x.id]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      const COLS = 'title, description, causes, consequences, category, risk_level, org_unit_id, owner_user_id, inherent_likelihood, inherent_consequence, existing_controls, control_effectiveness, residual_likelihood, residual_consequence, target_likelihood, target_consequence, review_months, next_review_on';
      for (const r of rows) {
        const d = r.data;
        const vals = [d.title, d.description, d.causes, d.consequences, d.category, d.level, d.orgUnitId, d.ownerId,
          d.il, d.ic, d.controls, d.effectiveness, d.rl, d.rc, d.tl, d.tc, d.reviewMonths, d.nextReview];
        const id = r.naturalKey ? existing.get(r.naturalKey) : undefined;
        if (id) {
          const before = (await ctx.c.query(`SELECT ${COLS} FROM property.risk WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(
            `UPDATE property.risk SET title=$2, description=$3, causes=$4, consequences=$5, category=$6, risk_level=$7,
                    org_unit_id=COALESCE($8, org_unit_id), owner_user_id=COALESCE($9, owner_user_id),
                    inherent_likelihood=$10, inherent_consequence=$11, existing_controls=$12, control_effectiveness=$13,
                    residual_likelihood=$14, residual_consequence=$15, target_likelihood=$16, target_consequence=$17,
                    review_months=$18, next_review_on=COALESCE($19, next_review_on), updated_by=$20, updated_at=now() WHERE id=$1`,
            [id, ...vals, ctx.userId]);
          ctx.record('property.risk', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const riskNumber = d.riskNumber || await ctx.seq('RISK_NUMBER');
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.risk (id, risk_number, ${COLS}, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$21)`,
          [newId, riskNumber, ...vals, ctx.userId]);
        ctx.record('property.risk', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: riskNumber.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n, count(*) FILTER (WHERE owner_user_id IS NULL)::int AS unowned,
                count(*) FILTER (WHERE next_review_on IS NULL OR next_review_on < current_date)::int AS overdue
           FROM property.risk WHERE status='open'`)).rows[0];
      const checks: LoaderCheck[] = [{ key: 'risks.loaded', label: 'Open risks on the register', state: 'ok', count: Number(r.n),
        detail: `${r.n} open risk(s).` }];
      if (Number(r.unowned)) checks.push({ key: 'risks.unowned', label: 'Risks with no owner', state: 'warn', count: Number(r.unowned),
        detail: `${r.unowned} risk(s) have no owner, so no review reminder reaches anybody. Give the owner's login name and load the file again.` });
      if (Number(r.overdue)) checks.push({ key: 'risks.overdue', label: 'Risks with no review date or one already past', state: 'warn', count: Number(r.overdue),
        detail: `${r.overdue} risk(s) are already due for review or have no review date, and will show as overdue to the committee from go-live.` });
      return { checks };
    },
  };
}

/* ---- 6.83  Bank guarantees, retentions and other contract securities ------ */
function contractSecurities(): LoaderDefinition {
  return {
    key: 'contract_securities', module: 'contracts', label: 'Contract Securities and Retentions', order: 6.83,
    table: 'property.contract_security', dependsOn: ['contracts'],
    naturalKey: {
      field: 'reference', label: 'Contract Number + Kind + Reference',
      describe: 'One security is one contract, one kind and one reference: the guarantee number, or the date it was taken where there is none. Loading the file again updates it.',
    },
    guidance: 'Every bank guarantee, retention, security deposit and bond the council is holding against a live contract.\n\n'
      + 'A GUARANTEE THAT EXPIRES UNNOTICED IS SECURITY THE COUNCIL NO LONGER HAS. Give the expiry date of every bank guarantee and the date each retention falls due for release; the contract record warns before either.\n\n'
      + 'NOTHING IS POSTED. Cash retentions held are already in the opening trial balance. Give the account they are held in and the load totals what was loaded against it.',
    fields: [
      { code: 'contractNumber', label: 'Contract Number', required: true, hint: 'Must already be loaded' },
      { code: 'kind', label: 'Kind', kind: 'lookup', required: true,
        hint: SECURITY_KINDS.join(', '), accepts: async () => fixed(SECURITY_KINDS, 'the kinds of contract security') },
      { code: 'reference', label: 'Guarantee or Reference Number' },
      { code: 'institution', label: 'Issued By', hint: 'The bank or insurer' },
      { code: 'amount', label: 'Amount', kind: 'money', required: true },
      { code: 'heldFrom', label: 'Held From', kind: 'date' },
      { code: 'releaseDue', label: 'Release Due', kind: 'date' },
      { code: 'expiryDate', label: 'Expires', kind: 'date' },
      { code: 'heldAccountCode', label: 'Held In Account', hint: 'For cash retentions and deposits' },
      { code: 'note', label: 'Note' },
    ],
    sample: ['CT-2025-014', 'bank_guarantee', 'BG-77120931', 'Westpac', '125000', '01/09/2025', '01/09/2027', '30/09/2027', '', ''],

    prepare: async () => ({ contracts: new Map<string, string>(), accounts: new Set<string>() }),

    validate: async (ctx, row, prep) => {
      const contractId = await resolveRef(ctx, prep.contracts,
        `SELECT id FROM property.procurement_contract WHERE lower(contract_number)=$1 LIMIT 1`,
        ctx.cell(row, 'contractNumber'), 'contract', 'Contracts');
      const kind = oneOf(ctx.cell(row, 'kind'), SECURITY_KINDS, 'Kind');
      const amount = moneyCell(ctx, row, 'amount', 'Amount');
      if (amount === null || amount <= 0) throw new BadRequestException('Amount is required and must be more than nothing.');
      const heldFrom = dateCell(ctx, row, 'heldFrom', 'Held From');
      const expiry = dateCell(ctx, row, 'expiryDate', 'Expires');
      if (kind === 'bank_guarantee' && !expiry && !ctx.cell(row, 'note')) {
        throw new BadRequestException('A bank guarantee needs its expiry date, or a note saying it is unconditional and does not expire. A guarantee that lapses unnoticed is security the council no longer holds.');
      }
      const releaseDue = dateCell(ctx, row, 'releaseDue', 'Release Due');
      if (heldFrom && expiry && expiry < heldFrom) throw new BadRequestException(`This security expires (${expiry}) before it was taken (${heldFrom}).`);
      const account = ctx.cell(row, 'heldAccountCode') || null;
      if (account && !prep.accounts.has(account.toLowerCase())) {
        const ok = (await ctx.c.query(`SELECT 1 FROM property.gl_account WHERE lower(code)=$1`, [account.toLowerCase()])).rows.length;
        if (!ok) throw new BadRequestException(`Held In Account "${account}" is not in the chart of accounts.`);
        prep.accounts.add(account.toLowerCase());
      }
      const reference = ctx.cell(row, 'reference') || null;
      return {
        line: row.line,
        naturalKey: [ctx.cell(row, 'contractNumber').trim().toLowerCase(), kind, (reference || heldFrom || String(amount)).toLowerCase()].join('|'),
        data: { contractId, kind, reference, amount, heldFrom, releaseDue, expiry, account,
          institution: ctx.cell(row, 'institution') || null, note: ctx.cell(row, 'note') || null },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, s.id FROM unnest($1::text[]) AS u(key)
           JOIN (SELECT s.id, lower(c.contract_number)||'|'||s.kind||'|'||lower(COALESCE(NULLIF(s.reference,''), to_char(s.held_from,'YYYY-MM-DD'), s.amount::text)) AS nk
                   FROM property.contract_security s JOIN property.procurement_contract c ON c.id=s.contract_id) s ON s.nk=u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k, x.id]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT institution, amount, held_from, release_due, expiry_date, held_account_code, note, released_at FROM property.contract_security WHERE id=$1`, [id])).rows[0];
          if (before.released_at) throw new BadRequestException(`Security ${d.reference || ''} has already been released in LGERP, so the file cannot change it.`);
          await ctx.c.query(
            `UPDATE property.contract_security SET institution=COALESCE($2, institution), amount=$3, held_from=COALESCE($4, held_from),
                    release_due=COALESCE($5, release_due), expiry_date=COALESCE($6, expiry_date), held_account_code=COALESCE($7, held_account_code),
                    note=COALESCE($8, note), updated_by=$9, updated_at=now() WHERE id=$1`,
            [id, d.institution, d.amount, d.heldFrom, d.releaseDue, d.expiry, d.account, d.note, ctx.userId]);
          ctx.record('property.contract_security', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.contract_security (id, contract_id, kind, reference, institution, amount, held_from, release_due, expiry_date,
                  held_account_code, note, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)`,
          [newId, d.contractId, d.kind, d.reference, d.institution, d.amount, d.heldFrom, d.releaseDue, d.expiry, d.account, d.note, ctx.userId]);
        ctx.record('property.contract_security', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n, COALESCE(sum(amount),0)::numeric AS total,
                count(*) FILTER (WHERE expiry_date IS NOT NULL AND expiry_date < current_date + 90)::int AS expiring
           FROM property.contract_security WHERE released_at IS NULL`)).rows[0];
      const checks: LoaderCheck[] = [{ key: 'securities.loaded', label: 'Securities held against contracts', state: 'ok', count: Number(r.n),
        detail: `${r.n} security(ies) held, $${Number(r.total).toFixed(2)} in all.` }];
      if (Number(r.expiring)) checks.push({ key: 'securities.expiring', label: 'Guarantees expired or expiring within 90 days', state: 'warn', count: Number(r.expiring),
        detail: `${r.expiring} security(ies) have expired or expire within 90 days. Each one needs a replacement from the contractor, or a release if the work is finished.` });
      return { checks };
    },
  };
}
