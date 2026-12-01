/* =============================================================================
 * WATER BILLING, AT CUTOVER.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * Water was built on 16 October and the wizard could not load a single row of
 * it. A council with six thousand water accounts, six thousand meters and
 * twenty years of quarterly readings was invited to key them on a screen.
 *
 * The readings are the part that makes this non-negotiable. A water bill is the
 * DIFFERENCE between two numbers somebody read off a dial, so the first bill
 * after go-live needs the reading BEFORE it: without the previous reading the
 * first quarter is either unbillable or billed from zero, and billed from zero
 * means a resident gets an invoice for every litre that has gone through their
 * meter since it was installed. A council cannot start water billing without
 * its history, and no amount of screen time substitutes for it.
 *
 * ---- WHAT IS HERE -----------------------------------------------------------
 *
 *   2.50  water_schemes    property.water_scheme
 *   2.52  water_tariffs    property.water_tariff        needs schemes
 *   2.55  water_accounts   property.water_account       needs schemes, assessments
 *   2.57  water_meters     property.water_meter         needs accounts
 *   2.59  water_readings   property.water_reading       needs meters
 *
 * They sit in the rate roll band because that is what a water account hangs
 * off: `water_account.assessment_id` is NOT NULL, the payer is kept in step
 * with the assessment's ratepayer by trigger, and an account therefore cannot
 * be loaded before the roll.
 *
 * ---- THE FOUR REFUSALS WORTH KNOWING ABOUT ---------------------------------
 *
 * A READING THAT GOES BACKWARDS is loaded, flagged and not billed. A dial does
 * not run down, so a reading below its predecessor is either a transposed
 * figure or a new meter nobody recorded, and consumption computed from it is
 * negative: the bill is a credit the council did not mean to give. Refusing it
 * would strand a council whose twenty years of history contain one, so the row
 * loads with an exception against it, the Readings screen lists it, and a
 * billing run leaves it until somebody says which it was.
 *
 * A READING WITH NO DATE cannot be ordered, and consumption is the difference
 * between consecutive readings. One undated reading in a meter's history makes
 * every bill after it arguable.
 *
 * AN ACCOUNT ON AN ASSESSMENT THAT IS NOT IN THE ROLL is refused by name
 * rather than created against nothing, because the alternative is six thousand
 * accounts nobody can bill and no way to tell which.
 *
 * A TARIFF IS NOT CONFIRMED BY LOADING IT. The file brings the figures; the
 * confirmation is a person pressing the button on the screen, because
 * confirming a tariff is what lets a billing run charge a resident and that is
 * not something a spreadsheet should be able to do on its own.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ApplyOutcome, LoaderContext, LoaderDefinition, MappedRow, PrepareResult,
} from './loader.types';
import { dateCell, moneyCell, numberCell } from './loaders';
import { boolCell, codeOrMint, fixedIndex, oneOf, optionalRef, resolveRef } from './loaders.shared';

/* =============================================================================
 * THE VOCABULARIES, COPIED FROM THE REGISTERS THEY ARE WRITTEN INTO.
 *
 * Every one of these matches a CHECK constraint on the table it writes to,
 * exactly, and that is not tidiness. A loader whose vocabulary is a NEAR miss
 * does not reject a row: the value passes `oneOf`, reaches the INSERT, and the
 * constraint fails the whole CHUNK. A thousand good rows are lost to one column
 * whose wording nobody checked, and the operator is shown a constraint name.
 *
 * So the rule is that the register owns the vocabulary and a loader copies it.
 * If one of these lists and its CHECK constraint ever disagree again,
 * db/onboardingmodulestest.js loads a real file through every one of them and
 * finds it — which is how this comment came to be written.
 * ===========================================================================*/
const CYCLES = ['monthly', 'quarterly', 'four_monthly', 'half_yearly', 'annual'] as const;
const FUNDS = ['general', 'water', 'sewer', 'dwm'] as const;
const SUPPLY_KINDS = ['residential', 'commercial', 'industrial', 'rural',
  'standpipe', 'bulk', 'council', 'other'] as const;
const ACCOUNT_STATES = ['active', 'inactive', 'disconnected', 'closed'] as const;
const METER_KINDS = ['manual', 'smart'] as const;
const METER_STATES = ['active', 'removed', 'faulty', 'suspended'] as const;
const READING_SOURCES = ['manual', 'smart', 'import', 'estimate', 'final'] as const;

export function waterLoaders(): LoaderDefinition[] {
  return [waterSchemes(), waterTariffs(), waterAccounts(), waterMeters(), waterReadings()];
}

/* ---- 2.50  The supply schemes -------------------------------------------- */
function waterSchemes(): LoaderDefinition {
  return {
    key: 'water_schemes', module: 'water', label: 'Water Supply Schemes', order: 2.5,
    table: 'property.water_scheme',
    naturalKey: {
      field: 'code', label: 'Scheme Code',
      describe: 'Your own code for the scheme. Every tariff and every account points at it, so a code that changes between files is a scheme that loads twice and accounts split across both.',
    },
    guidance: 'The supply schemes the council bills water under. Most councils have between one and five: a town supply, a village or two, and a bulk scheme.\n\n'
      + 'A WATER ACCOUNT HAS TO BELONG TO ONE, so this file comes before the accounts. A scheme is also a BILLING CYCLE and a FUND: the cycle decides when a quarter closes, and the fund is where the billing run posts its journal.\n\n'
      + 'Mark a bulk scheme as bulk. A bulk scheme is billed without an allocation, so the excess rate applies from the first kilolitre, and getting that wrong under-bills a water authority rather than a household.',
    fields: [
      { code: 'code', label: 'Scheme Code', hint: 'Yours, kept. Made from the name if you leave it blank.' },
      { code: 'name', label: 'Scheme Name', required: true },
      { code: 'cycle', label: 'Billing Cycle', kind: 'lookup', aliases: ['billingCycle'],
        hint: 'quarterly, monthly, half_yearly or annual', accepts: async () => fixedIndex(CYCLES, 'the billing cycles a scheme can be billed on') },
      { code: 'isBulk', label: 'Bulk Scheme', kind: 'boolean', hint: 'Y for a scheme billed with no allocation' },
      { code: 'fund', label: 'Fund', kind: 'lookup',
        hint: 'general, water, sewer or dwm. Where the billing run posts.',
        accepts: async () => fixedIndex(FUNDS, 'the funds a scheme can post to') },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['TOWN', 'Elizabeth Hills Town Supply', 'quarterly', 'N', 'water', ''],

    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Scheme Name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'water scheme');
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name,
          cycle: oneOf(ctx.cell(row, 'cycle'), CYCLES, 'Billing Cycle', 'quarterly'),
          isBulk: boolCell(ctx, row, 'isBulk'),
          fund: oneOf(ctx.cell(row, 'fund'), FUNDS, 'Fund', 'water'),
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, s.id FROM unnest($1::text[]) AS u(key)
           JOIN property.water_scheme s ON lower(s.code) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.water_scheme
                SET name=$2, billing_cycle=$3, is_bulk=$4, fund=COALESCE($5, fund),
                    notes=COALESCE($6, notes), is_active=true, updated_at=now()
              WHERE id=$1`, [id, d.name, d.cycle, d.isBulk, d.fund, d.notes]);
          ctx.record('property.water_scheme', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.water_scheme (id, code, name, billing_cycle, is_bulk, fund, notes, is_active)
           VALUES ($1,$2,$3,$4,$5,COALESCE($6,'Water'),$7,true)`,
          [newId, d.code, d.name, d.cycle, d.isBulk, d.fund, d.notes]);
        ctx.record('property.water_scheme', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE NOT EXISTS (
                  SELECT 1 FROM property.water_tariff t
                    JOIN property.financial_year fy ON fy.id = t.financial_year_id
                   WHERE t.scheme_id = s.id AND fy.is_current AND t.confirmed_at IS NOT NULL))::int AS untariffed
           FROM property.water_scheme s WHERE s.is_active`)).rows[0];
      return {
        checks: [{
          key: 'water.tariffs', label: 'Schemes that can actually be billed',
          state: Number(r.untariffed) > 0 ? 'warn' : 'ok',
          count: Number(r.untariffed),
          detail: Number(r.untariffed) > 0
            ? `${r.untariffed} of ${r.n} scheme(s) have no CONFIRMED tariff for the current year, so a billing run on them refuses rather than bills. Load the tariffs next, then confirm each one in Water Billing, Schemes and Tariffs: loading the figures is not confirming them, because confirming is what lets a run charge a resident.`
            : `All ${r.n} scheme(s) have a confirmed tariff for the current year, so a billing run has something to bill on.`,
        }],
      };
    },
  };
}

/* ---- 2.52  The tariff for each scheme, each year ------------------------- */
function waterTariffs(): LoaderDefinition {
  return {
    key: 'water_tariffs', module: 'water', label: 'Water Tariffs', order: 2.52,
    table: 'property.water_tariff', dependsOn: ['water_schemes'],
    naturalKey: {
      field: 'schemeCode', label: 'Scheme + Year',
      describe: 'One tariff for one scheme in one financial year. Those two together are the row, so a corrected file changes the year rather than adding a second one.',
    },
    guidance: 'The access charge, the allocation and the excess rate, for one scheme, for one year. Load the years you still bill or adjust against, not just the current one: a supplementary bill raised next March is raised on the year it belongs to.\n\n'
      + 'LOADING A TARIFF DOES NOT CONFIRM IT. The figures come in from the file and a person confirms them on the screen, because a confirmed tariff is what lets a billing run charge a resident and that is not a decision a spreadsheet should be able to make.\n\n'
      + 'The ALLOCATION is the kilolitres included in the access charge. On a bulk scheme leave it blank or zero: a bulk scheme is billed from the first kilolitre, and an allocation loaded onto one under-bills a water authority.',
    fields: [
      { code: 'schemeCode', label: 'Scheme Code', required: true, hint: 'Must already be loaded' },
      { code: 'year', label: 'Financial Year', required: true, hint: 'The year as your rating year is labelled, for example 2026/2027' },
      { code: 'accessCharge', label: 'Access Charge', kind: 'money' },
      { code: 'allocationKl', label: 'Allocation (kL)', kind: 'number', aliases: ['allocation'] },
      { code: 'excessRate', label: 'Excess Rate per kL', kind: 'money', aliases: ['excess'] },
      { code: 'revenueAccount', label: 'Revenue Account Code', hint: 'Where the consumption charge posts' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['TOWN', '2026/2027', '248.00', '150', '2.35', '4210', ''],

    prepare: async () => ({ schemes: new Map<string, string>(), years: new Map<string, string>(), accounts: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const schemeId = await resolveRef(ctx, prep.schemes,
        `SELECT id FROM property.water_scheme WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'schemeCode'), 'water scheme', 'Water Supply Schemes');
      /* THE YEAR IS MATCHED, NEVER CREATED. A financial year is the council's
         own calendar and the rest of the product posts into it; a typo that
         minted "2062/2063" would put a tariff on a year no billing run will
         ever reach, and nothing would say so. */
      const yearRaw = ctx.cell(row, 'year');
      if (!yearRaw) throw new BadRequestException('Financial Year is required');
      const yKey = yearRaw.trim().toLowerCase();
      let yearId = prep.years.get(yKey) ?? null;
      if (!yearId) {
        const r = (await ctx.c.query(
          `SELECT id FROM property.financial_year
            WHERE lower(label) = $1 OR lower(replace(label, ' Rating Year', '')) = $1
               OR lower(label) LIKE $1 || '%' LIMIT 1`, [yKey])).rows[0];
        if (!r) {
          const have = (await ctx.c.query(
            `SELECT label FROM property.financial_year ORDER BY label`)).rows.map((x: any) => x.label);
          throw new BadRequestException(
            `"${yearRaw}" is not one of this council's financial years. The years set up are: ${have.join(', ') || 'none yet'}. `
            + 'A year is matched rather than created, because a tariff on a year no billing run reaches is a tariff nothing says is missing.');
        }
        yearId = r.id as string;
        prep.years.set(yKey, yearId);
      }
      const excess = moneyCell(ctx, row, 'excessRate', 'Excess Rate per kL');
      if (excess !== null && excess < 0) throw new BadRequestException('An excess rate cannot be negative');
      const alloc = numberCell(ctx, row, 'allocationKl', 'Allocation (kL)');
      if (alloc !== null && alloc < 0) throw new BadRequestException('An allocation cannot be negative');
      return {
        line: row.line, naturalKey: `${schemeId}|${yearId}`,
        data: {
          schemeId, yearId,
          access: moneyCell(ctx, row, 'accessCharge', 'Access Charge'),
          alloc, excess,
          revenueAccount: ctx.cell(row, 'revenueAccount') || null,
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, t.id FROM unnest($1::text[]) AS u(key)
           JOIN property.water_tariff t ON t.scheme_id::text || '|' || t.financial_year_id::text = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, prep, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        let accountId: string | null = null;
        if (d.revenueAccount) {
          accountId = await optionalRef(ctx, prep.accounts,
            `SELECT id FROM property.gl_account WHERE lower(code)=$1 LIMIT 1`,
            d.revenueAccount, 'general ledger account', 'the Chart of Accounts');
        }
        const id = existing.get(r.naturalKey!);
        if (id) {
          /* THE CONFIRMATION IS NOT TOUCHED. A tariff already confirmed on the
             screen stays confirmed; one that is not stays unconfirmed. A load
             that confirmed a tariff would let a spreadsheet authorise a charge
             to a resident, and a load that UNconfirmed one would silently stop
             a billing run a council had already set up. */
          await ctx.c.query(
            `UPDATE property.water_tariff
                SET access_charge=COALESCE($2, access_charge), allocation_kl=COALESCE($3, allocation_kl),
                    excess_rate=COALESCE($4, excess_rate),
                    revenue_account_id=COALESCE($5, revenue_account_id),
                    notes=COALESCE($6, notes), updated_at=now()
              WHERE id=$1`, [id, d.access, d.alloc, d.excess, accountId, d.notes]);
          ctx.record('property.water_tariff', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.water_tariff
             (id, scheme_id, financial_year_id, access_charge, allocation_kl, excess_rate, revenue_account_id, notes)
           VALUES ($1,$2,$3,COALESCE($4::numeric,0),COALESCE($5::numeric,0),COALESCE($6::numeric,0),$7,$8)`,
          [newId, d.schemeId, d.yearId, d.access, d.alloc, d.excess, accountId, d.notes]);
        ctx.record('property.water_tariff', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n, count(*) FILTER (WHERE confirmed_at IS NULL)::int AS unconfirmed
           FROM property.water_tariff`)).rows[0];
      return {
        checks: [{
          key: 'water.tariffConfirm', label: 'Tariffs waiting to be confirmed',
          state: Number(r.unconfirmed) > 0 ? 'warn' : 'ok',
          count: Number(r.unconfirmed),
          detail: Number(r.unconfirmed) > 0
            ? `${r.unconfirmed} of ${r.n} tariff(s) are loaded and not confirmed. A billing run refuses on an unconfirmed tariff, which is deliberate: the figures came from a file and a person has to stand behind them before a resident is charged. Confirm them in Water Billing, Schemes and Tariffs.`
            : `All ${r.n} tariff(s) are confirmed.`,
        }],
      };
    },
  };
}

/* ---- 2.55  The accounts -------------------------------------------------- */
function waterAccounts(): LoaderDefinition {
  return {
    key: 'water_accounts', module: 'water', label: 'Water Accounts', order: 2.55,
    table: 'property.water_account', dependsOn: ['water_schemes', 'assessments'],
    naturalKey: {
      field: 'accountNumber', label: 'Water Account Number',
      describe: 'Your own account number, kept. It is printed on every water notice already in a letterbox, and every meter and every reading points at it.',
      sequence: 'WATER_ACCOUNT_NUMBER',
    },
    guidance: 'The water accounts. Each one hangs off a RATE ASSESSMENT, which is how the account follows the ratepayer when the land is sold: the payer is kept in step with the assessment by the register itself, not by this file.\n\n'
      + 'So the rate roll goes in first. An account naming an assessment that is not in the roll is refused by name rather than created against nothing, because six thousand accounts nobody can bill and no way to tell which is worse than a refusal.\n\n'
      + 'The BALANCE column is the account balance you are carrying across. Leave it blank if your opening balances come in through the trial balance instead, which is the usual answer: a balance here and a balance there is the same money counted twice.',
    fields: [
      { code: 'accountNumber', label: 'Water Account Number', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'assessmentNumber', label: 'Assessment Number', required: true, hint: 'The rate assessment this account belongs to' },
      { code: 'schemeCode', label: 'Scheme Code', required: true, hint: 'Must already be loaded' },
      { code: 'supplyKind', label: 'Supply Kind', kind: 'lookup',
        hint: 'residential, commercial, industrial, rural, standpipe, bulk, council or other',
        accepts: async () => fixedIndex(SUPPLY_KINDS, 'the kinds of supply an account can be on') },
      { code: 'status', label: 'Status', kind: 'lookup',
        accepts: async () => fixedIndex(ACCOUNT_STATES, 'the states a water account can be in') },
      { code: 'unitLabel', label: 'Unit Label', hint: 'For a multi-unit property: Unit 3, Shop 2' },
      { code: 'connectedDate', label: 'Connected', kind: 'date' },
      { code: 'disconnectedDate', label: 'Disconnected', kind: 'date' },
      { code: 'balance', label: 'Balance Carried Across', kind: 'money' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['W-004182', '10012345', 'TOWN', 'residential', 'active', '', '01/07/1998', '', '', ''],

    prepare: async () => ({ schemes: new Map<string, string>(), assessments: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const schemeId = await resolveRef(ctx, prep.schemes,
        `SELECT id FROM property.water_scheme WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'schemeCode'), 'water scheme', 'Water Supply Schemes');
      const assessmentId = await resolveRef(ctx, prep.assessments,
        `SELECT id FROM property.rate_assessment WHERE lower(assessment_number)=$1 LIMIT 1`,
        ctx.cell(row, 'assessmentNumber'), 'rate assessment', 'Rate Assessments and Balances');
      const supplied = ctx.cell(row, 'accountNumber');
      const status = oneOf(ctx.cell(row, 'status'), ACCOUNT_STATES, 'Status', 'active');
      const disconnected = dateCell(ctx, row, 'disconnectedDate', 'Disconnected');
      /* A DISCONNECTED DATE AND AN ACTIVE STATUS disagree, and the billing run
         reads the status. An account billed after it was disconnected is the
         complaint a council gets on the next cycle. */
      if (disconnected && status === 'active') {
        throw new BadRequestException(
          `This account carries a disconnection date (${disconnected}) and a status of active. The billing run reads the status, so it would be billed for a supply it no longer has. Set the status to disconnected, or clear the date.`);
      }
      return {
        line: row.line, naturalKey: (supplied || `line:${row.line}`).toLowerCase(),
        data: {
          supplied, schemeId, assessmentId, status,
          supplyKind: oneOf(ctx.cell(row, 'supplyKind'), SUPPLY_KINDS, 'Supply Kind', 'residential'),
          unitLabel: ctx.cell(row, 'unitLabel') || null,
          connected: dateCell(ctx, row, 'connectedDate', 'Connected'),
          disconnected,
          balance: moneyCell(ctx, row, 'balance', 'Balance Carried Across'),
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, a.id FROM unnest($1::text[]) AS u(key)
           JOIN property.water_account a ON lower(a.account_number) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.water_account
                SET assessment_id=$2, scheme_id=$3, supply_kind=$4, status=$5,
                    unit_label=COALESCE($6, unit_label), connected_date=COALESCE($7, connected_date),
                    disconnected_date=COALESCE($8, disconnected_date),
                    balance=COALESCE($9, balance), notes=COALESCE($10, notes), updated_at=now()
              WHERE id=$1`,
            [id, d.assessmentId, d.schemeId, d.supplyKind, d.status, d.unitLabel,
              d.connected, d.disconnected, d.balance, d.notes]);
          ctx.record('property.water_account', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const number = d.supplied || await ctx.seq('WATER_ACCOUNT_NUMBER');
        if (d.supplied) ctx.claimSequence('WATER_ACCOUNT_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.water_account
             (id, account_number, assessment_id, scheme_id, supply_kind, status, unit_label,
              connected_date, disconnected_date, balance, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10::numeric,0),$11)`,
          [newId, number, d.assessmentId, d.schemeId, d.supplyKind, d.status, d.unitLabel,
            d.connected, d.disconnected, d.balance, d.notes]);
        ctx.record('property.water_account', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                /* NOT "metered accounts": there is no such supply kind, and
                   assuming there was made this check count nil however many
                   meterless accounts a council had. The honest question is
                   which accounts a billing run has nothing to read on, and the
                   two kinds that are legitimately unmetered are named. */
                count(*) FILTER (WHERE status='active'
                  AND supply_kind NOT IN ('standpipe','bulk')
                  AND NOT EXISTS (SELECT 1 FROM property.water_meter m
                                   WHERE m.account_id = a.id AND m.status='active'))::int AS nometer,
                COALESCE(sum(balance),0) AS bal
           FROM property.water_account a`)).rows[0];
      return {
        checks: [{
          key: 'water.accountsNoMeter', label: 'Active accounts with no meter',
          state: Number(r.nometer) > 0 ? 'warn' : 'ok',
          count: Number(r.nometer),
          detail: Number(r.nometer) > 0
            ? `${r.nometer} of ${r.n} account(s) are active and have no active meter, so a billing run has nothing to read and bills the access charge alone. Load the Water Meters file next. A standpipe or a bulk account is legitimately unmetered and is not counted here.`
            : 'Every active account that should have a meter has one.',
        }, {
          key: 'water.balances', label: 'Water balances carried across',
          state: 'ok', count: Number(r.n),
          detail: `${r.n} account(s), carrying ${Number(r.bal).toFixed(2)} in total. If your opening balances also come in through the trial balance, this figure is the same money counted twice: leave the Balance column out of one of them.`,
        }],
      };
    },
  };
}

/* ---- 2.57  The meters --------------------------------------------------- */
function waterMeters(): LoaderDefinition {
  return {
    key: 'water_meters', module: 'water', label: 'Water Meters', order: 2.57,
    table: 'property.water_meter', dependsOn: ['water_accounts'],
    naturalKey: {
      field: 'meterNumber', label: 'Meter Number',
      describe: 'The number stamped on the meter. It is what a reader writes down and what every reading points at, so it is the identity and it is yours.',
    },
    guidance: 'One row per meter, including the ones that have been REMOVED. A removed meter still carries the readings taken off it, and the register needs it so a reading from 2014 has somewhere to belong.\n\n'
      + 'The MULTIPLIER matters more than it looks. A meter that reads in tens or hundreds has a multiplier, and a bill computed without it is out by that factor. If your extract has no multiplier column, leave it blank and it is treated as one.\n\n'
      + 'Where a meter REPLACED another, name the old one in Replaces Meter. That is what lets the register explain a reading that goes backwards, which is otherwise refused.',
    fields: [
      { code: 'meterNumber', label: 'Meter Number', required: true },
      { code: 'accountNumber', label: 'Water Account Number', required: true, hint: 'Must already be loaded' },
      { code: 'kind', label: 'Meter Kind', kind: 'lookup',
        hint: 'manual for a dial somebody reads, smart for one that reports itself',
        accepts: async () => fixedIndex(METER_KINDS, 'the kinds of meter') },
      { code: 'make', label: 'Make' },
      { code: 'model', label: 'Model' },
      { code: 'sizeMm', label: 'Size (mm)', kind: 'number' },
      { code: 'digits', label: 'Digits', kind: 'number', hint: 'How many digits the dial shows, which is what decides a rollover' },
      { code: 'multiplier', label: 'Multiplier', kind: 'number', hint: 'Blank is 1' },
      { code: 'installedDate', label: 'Installed', kind: 'date' },
      { code: 'removedDate', label: 'Removed', kind: 'date' },
      { code: 'removedReading', label: 'Reading When Removed', kind: 'number' },
      { code: 'replacesMeter', label: 'Replaces Meter', hint: 'The number of the meter this one replaced' },
      { code: 'status', label: 'Status', kind: 'lookup',
        accepts: async () => fixedIndex(METER_STATES, 'the states a meter can be in') },
      { code: 'locationNote', label: 'Where It Is', aliases: ['location'] },
      { code: 'externalRef', label: 'Telemetry Reference', hint: 'The id in a telemetry system, where there is one' },
    ],
    sample: ['M0084412', 'W-004182', 'manual', 'Elster', 'V100', '20', '5', '1', '14/03/2011', '', '', '', 'active', 'Front boundary, left of driveway', ''],

    prepare: async () => ({ accounts: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const number = ctx.cell(row, 'meterNumber');
      if (!number) throw new BadRequestException('Meter Number is required. It is what a reader writes down and what every reading points at.');
      const accountId = await resolveRef(ctx, prep.accounts,
        `SELECT id FROM property.water_account WHERE lower(account_number)=$1 LIMIT 1`,
        ctx.cell(row, 'accountNumber'), 'water account', 'Water Accounts');
      const multiplier = numberCell(ctx, row, 'multiplier', 'Multiplier');
      if (multiplier !== null && multiplier <= 0) {
        throw new BadRequestException('A multiplier of zero or less would make every bill on this meter nothing or a credit. Leave it blank for 1.');
      }
      const removed = dateCell(ctx, row, 'removedDate', 'Removed');
      const status = oneOf(ctx.cell(row, 'status'), METER_STATES, 'Status', removed ? 'removed' : 'active');
      if (removed && status === 'active') {
        throw new BadRequestException(
          `This meter carries a removal date (${removed}) and a status of active. A billing run would ask a reader to go and read a meter that is not there. Set the status to removed, or clear the date.`);
      }
      return {
        line: row.line, naturalKey: number.toLowerCase(),
        data: {
          number, accountId, status, removed, multiplier,
          kind: oneOf(ctx.cell(row, 'kind'), METER_KINDS, 'Meter Kind', 'manual'),
          make: ctx.cell(row, 'make') || null,
          model: ctx.cell(row, 'model') || null,
          sizeMm: numberCell(ctx, row, 'sizeMm', 'Size (mm)'),
          digits: numberCell(ctx, row, 'digits', 'Digits'),
          installed: dateCell(ctx, row, 'installedDate', 'Installed'),
          removedReading: numberCell(ctx, row, 'removedReading', 'Reading When Removed'),
          replaces: ctx.cell(row, 'replacesMeter') || null,
          locationNote: ctx.cell(row, 'locationNote') || null,
          externalRef: ctx.cell(row, 'externalRef') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, m.id FROM unnest($1::text[]) AS u(key)
           JOIN property.water_meter m ON lower(m.meter_number) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        /* THE REPLACED METER IS LINKED AFTER THE FACT, not refused when it is
           missing. An extract is in whatever order it is in, and the meter a
           row replaces may be three thousand lines further down. So the link is
           resolved here where it can be, and left null where it cannot: the
           finalize below walks the file once more and joins up the rest. */
        let replacesId: string | null = null;
        if (d.replaces) {
          const r0 = (await ctx.c.query(
            `SELECT id FROM property.water_meter WHERE lower(meter_number)=$1 LIMIT 1`,
            [d.replaces.toLowerCase()])).rows[0];
          replacesId = r0?.id ?? null;
        }
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.water_meter
                SET account_id=$2, kind=COALESCE($3, kind), make=COALESCE($4, make), model=COALESCE($5, model),
                    size_mm=COALESCE($6, size_mm), digits=COALESCE($7, digits), multiplier=COALESCE($8, multiplier),
                    installed_date=COALESCE($9, installed_date), removed_date=COALESCE($10, removed_date),
                    removed_reading=COALESCE($11, removed_reading),
                    replaces_meter_id=COALESCE($12, replaces_meter_id), status=$13,
                    location_note=COALESCE($14, location_note), external_ref=COALESCE($15, external_ref),
                    updated_at=now()
              WHERE id=$1`,
            [id, d.accountId, d.kind, d.make, d.model, d.sizeMm, d.digits, d.multiplier,
              d.installed, d.removed, d.removedReading, replacesId, d.status, d.locationNote, d.externalRef]);
          ctx.record('property.water_meter', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.water_meter
             (id, meter_number, account_id, kind, make, model, size_mm, digits, multiplier,
              installed_date, removed_date, removed_reading, replaces_meter_id, status,
              location_note, external_ref)
           VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::int,5),COALESCE($9::numeric,1),$10,$11,$12,$13,$14,$15,$16)`,
          [newId, d.number, d.accountId, d.kind, d.make, d.model, d.sizeMm, d.digits, d.multiplier,
            d.installed, d.removed, d.removedReading, replacesId, d.status, d.locationNote, d.externalRef]);
        ctx.record('property.water_meter', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    /* The second pass over the replacement chain. One statement, reading the
       ledger rather than memory, so it works the same for a resumed load. */
    finalize: async (ctx) => {
      const r = await ctx.c.query(
        `UPDATE property.water_meter m
            SET replaces_meter_id = prev.id
           FROM imports.import_row ir
           JOIN property.water_meter prev
             ON lower(prev.meter_number) = lower(ir.mapped->>'replacesMeter')
          WHERE ir.batch_id = $1
            AND lower(m.meter_number) = lower(ir.mapped->>'meterNumber')
            AND m.replaces_meter_id IS NULL
            AND NULLIF(ir.mapped->>'replacesMeter','') IS NOT NULL
            AND prev.id <> m.id`, [ctx.batchId]);
      return { replacementChainsJoined: r.rowCount ?? 0 };
    },
  };
}

/* ---- 2.59  The readings, which are the reason this file exists ----------- */
function waterReadings(): LoaderDefinition {
  return {
    key: 'water_readings', module: 'water', label: 'Water Meter Readings', order: 2.59,
    table: 'property.water_reading', dependsOn: ['water_meters'],
    chunkSize: 2000,
    naturalKey: {
      field: 'meterNumber', label: 'Meter + Reading Date',
      describe: 'One reading, off one meter, on one day. Those two together are the row, so re-loading a corrected file changes the reading rather than adding a second one on the same day, which would compute a consumption of nothing.',
    },
    guidance: 'The reading history. THIS IS THE FILE WATER BILLING CANNOT START WITHOUT.\n\n'
      + 'A water bill is the difference between two numbers somebody read off a dial, so the first bill after go-live needs the reading BEFORE it. Without that reading the first quarter is either unbillable or billed from zero, and billed from zero means a resident is invoiced for every litre that has gone through the meter since it was installed.\n\n'
      + 'Load as much history as you have, not just the last reading. Consumption on a notice is usually shown against the same quarter last year, and a council that loaded one reading per meter can show the figure and not the comparison.\n\n'
      + 'A READING THAT GOES BACKWARDS IS LOADED AND FLAGGED, not refused and not billed. A dial does not run down, so a drop is either a transposed figure or a meter nobody recorded replacing another. Refusing it would strand a council whose twenty years of history genuinely contain one; billing it would raise a credit the council did not mean to give. So it loads, it is marked as an exception, Water Billing lists it, and a billing run leaves it alone until somebody says which it was.',
    fields: [
      { code: 'meterNumber', label: 'Meter Number', required: true, hint: 'Must already be loaded' },
      { code: 'readingDate', label: 'Reading Date', required: true, kind: 'date' },
      { code: 'reading', label: 'Reading', required: true, kind: 'number', hint: 'The figure on the dial, not the consumption' },
      { code: 'source', label: 'Source', kind: 'lookup',
        hint: 'manual, smart, import, estimate or final',
        accepts: async () => fixedIndex(READING_SOURCES, 'the ways a reading can have been taken') },
      { code: 'readerName', label: 'Read By' },
      { code: 'isEstimate', label: 'Estimated', kind: 'boolean', hint: 'Y where the figure was estimated rather than read' },
      { code: 'note', label: 'Note', aliases: ['exceptionNote'] },
    ],
    sample: ['M0084412', '28/06/2026', '4821', 'manual', 'T. Oakes', 'N', ''],

    prepare: async () => ({ meters: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const meterId = await resolveRef(ctx, prep.meters,
        `SELECT id FROM property.water_meter WHERE lower(meter_number)=$1 LIMIT 1`,
        ctx.cell(row, 'meterNumber'), 'water meter', 'Water Meters');
      const date = dateCell(ctx, row, 'readingDate', 'Reading Date');
      if (!date) {
        throw new BadRequestException(
          'Reading Date is required. Consumption is the difference between consecutive readings, so a reading that cannot be ordered makes every bill after it arguable.');
      }
      const reading = numberCell(ctx, row, 'reading', 'Reading');
      if (reading === null) throw new BadRequestException('Reading is required. Enter the figure on the dial, not the consumption.');
      if (reading < 0) throw new BadRequestException('A meter reading cannot be negative. If this is a consumption figure rather than a dial reading, it belongs in a different column.');
      return {
        line: row.line, naturalKey: `${meterId}|${date}`,
        data: {
          meterId, date, reading,
          source: oneOf(ctx.cell(row, 'source'), READING_SOURCES, 'Source', 'import'),
          readerName: ctx.cell(row, 'readerName') || null,
          isEstimate: boolCell(ctx, row, 'isEstimate'),
          note: ctx.cell(row, 'note') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, w.id FROM unnest($1::text[]) AS u(key)
           JOIN property.water_reading w ON w.meter_id::text || '|' || w.reading_date::text = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.water_reading
                SET reading=$2, source=$3, reader_name=COALESCE($4, reader_name),
                    is_estimate=$5, exception_note=COALESCE($6, exception_note), updated_at=now()
              WHERE id=$1`, [id, d.reading, d.source, d.readerName, d.isEstimate, d.note]);
          ctx.record('property.water_reading', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.water_reading
             (id, meter_id, reading_date, reading, source, reader_name, is_estimate, exception_note, import_batch)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [newId, d.meterId, d.date, d.reading, d.source, d.readerName, d.isEstimate, d.note, ctx.batchId]);
        ctx.record('property.water_reading', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    /* The consumption and the ordering are computed ONCE over the whole meter's
       history, after the load, rather than per row. A reading's consumption is
       the difference from the one before it, and "the one before it" is not
       knowable while the file is still arriving: an extract is in whatever
       order it is in, and a 2014 reading three thousand lines after a 2026 one
       is ordinary. */
    finalize: async (ctx) => {
      const r = await ctx.c.query(`
        WITH touched AS (
          SELECT DISTINCT meter_id FROM property.water_reading WHERE import_batch = $1
        ), ordered AS (
          SELECT w.id, w.meter_id, w.reading, w.reading_date,
                 lag(w.id)      OVER (PARTITION BY w.meter_id ORDER BY w.reading_date, w.created_at) AS prev_id,
                 lag(w.reading) OVER (PARTITION BY w.meter_id ORDER BY w.reading_date, w.created_at) AS prev_reading,
                 lag(w.reading_date) OVER (PARTITION BY w.meter_id ORDER BY w.reading_date, w.created_at) AS prev_date
            FROM property.water_reading w
            JOIN touched t ON t.meter_id = w.meter_id
        )
        UPDATE property.water_reading w
           SET previous_reading_id = o.prev_id,
               days = CASE WHEN o.prev_date IS NULL THEN NULL ELSE (o.reading_date - o.prev_date) END,
               consumption_kl = CASE
                 WHEN o.prev_reading IS NULL THEN NULL
                 ELSE (o.reading - o.prev_reading) * COALESCE(m.multiplier, 1) END,
               /* A READING BELOW THE ONE BEFORE IT IS FLAGGED, NOT SILENTLY
                  BILLED. Where the meter records that it replaced another the
                  drop is explained and the row is clean; where it does not, the
                  reading is marked as an exception so the water screen lists it
                  and a billing run does not quietly raise a credit. */
               exception_code = CASE
                 WHEN o.prev_reading IS NOT NULL AND o.reading < o.prev_reading
                      AND m.replaces_meter_id IS NULL THEN 'went_backwards'
                 ELSE w.exception_code END,
               status = CASE
                 WHEN o.prev_reading IS NOT NULL AND o.reading < o.prev_reading
                      AND m.replaces_meter_id IS NULL THEN 'exception'
                 ELSE w.status END
          FROM ordered o
          JOIN property.water_meter m ON m.id = o.meter_id
         WHERE w.id = o.id`, [ctx.batchId]);
      const back = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.water_reading
          WHERE import_batch = $1 AND exception_code = 'went_backwards'`, [ctx.batchId])).rows[0];
      return {
        consumptionComputed: r.rowCount ?? 0,
        readingsThatWentBackwards: Number(back.n),
      };
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE exception_code = 'went_backwards')::int AS back,
                count(DISTINCT meter_id)::int AS meters,
                to_char(min(reading_date), 'YYYY-MM-DD') AS oldest,
                to_char(max(reading_date), 'YYYY-MM-DD') AS newest
           FROM property.water_reading WHERE import_batch = $1`, [ctx.batchId])).rows[0];
      const single = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM (
           SELECT m.id FROM property.water_meter m
            WHERE m.status = 'active'
            GROUP BY m.id
           HAVING (SELECT count(*) FROM property.water_reading w WHERE w.meter_id = m.id) < 2) x`)).rows[0];
      const checks: any[] = [{
        key: 'water.history', label: 'How far back this reading history goes',
        state: 'ok', count: Number(r.n),
        detail: Number(r.n) === 0
          ? 'No readings were loaded.'
          : `${r.n} reading(s) across ${r.meters} meter(s), from ${r.oldest} to ${r.newest}. The consumption and the days between readings are computed from the history rather than taken from the file, so they cannot disagree with the dial figures.`,
      }, {
        key: 'water.firstBill', label: 'Meters that can produce a first bill',
        state: Number(single.n) > 0 ? 'warn' : 'ok', count: Number(single.n),
        detail: Number(single.n) > 0
          ? `${single.n} active meter(s) have fewer than two readings, so the first billing run has no previous reading to subtract and will either refuse or bill from zero. Billing from zero invoices a resident for every litre since the meter was installed.`
          : 'Every active meter has at least two readings, so the first billing run has a previous reading to subtract.',
      }];
      if (Number(r.back) > 0) {
        checks.push({
          key: 'water.backwards', label: 'Readings lower than the one before them',
          state: 'warn', count: Number(r.back),
          detail: `${r.back} reading(s) are lower than the reading before them on the same meter, and the meter does not record that it replaced another. A dial does not run down, so each one is either a transposed figure or a new meter nobody recorded. They are loaded and marked as exceptions rather than billed, because the consumption from them is negative and that is a credit the council did not mean to give. Water Billing, Readings lists them.`,
        });
      }
      return { checks };
    },
  };
}
