/* =============================================================================
 * THE REGISTERS A COUNCIL DESIGNS, IN BULK.
 *
 * WHAT MAKES THESE DIFFERENT FROM EVERY OTHER STEP IN THE WIZARD.
 *
 * The rest of the wizard loads what a council BRINGS: the ledger, the roll, the
 * customers, the request history. These eight load what a council BUILDS — its
 * halls, its committees, its elected members, its contributions plans. Every
 * one of them already has a staff screen made for exactly that job, and for a
 * council with four halls and five committees those screens are the right
 * answer and this file is not needed.
 *
 * It is needed by the councils that have a lot of them, and they are not rare:
 * a regional council with amalgamated boundaries can hire out eighty halls,
 * sportsgrounds, meeting rooms and park kiosks, each with seven days of opening
 * hours and a dozen fee lines against the financial year. That is nine hundred
 * cells, keyed one at a time, in the week before go-live, by somebody who
 * already has the spreadsheet open.
 *
 * So the staff screen stays the primary way to do this, the templates are an
 * alternative for the councils with a spreadsheet, and both write the same
 * rows through the same refusals.
 *
 * ---- WHAT IS HERE -----------------------------------------------------------
 *
 *   6.05  committees          property.committee
 *   6.06  councillors         property.councillor
 *   6.70  venues              property.venue
 *   6.71  venue_hours         property.venue_hours        needs venues
 *   6.72  venue_fees          property.venue_fee_value    needs venues
 *   6.73  venue_bookings      property.venue_booking      needs venues, customers
 *   6.75  contribution_plans  property.contribution_plan
 *   6.76  contribution_rates  property.contribution_rate  needs plans
 *   6.77  contribution_works  property.contribution_work  needs plans
 *
 * ---- THE TWO REFUSALS WORTH KNOWING ABOUT -----------------------------------
 *
 * A VENUE WITH NO HOURS CANNOT BE BOOKED AT ALL. The availability search has
 * nothing to offer, so every date a resident tries comes back refused and the
 * venue reads as a council that will not take their booking. The hours file is
 * therefore a step of its own rather than four more columns on the venue, and
 * the go-live checklist counts venues that have none.
 *
 * A COUNCIL HAS ONE MAYOR. Two rows flagged as mayor is not a preference, it is
 * an extract that has brought across a previous term, and it decides who is an
 * ex officio member of every committee and therefore who may read a
 * confidential business paper. The second one is refused by name.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ApplyOutcome, LoaderContext, LoaderDefinition, MappedRow, PrepareResult,
} from './loader.types';
import { dateCell, lookupIndex, moneyCell, numberCell, resolveLookup, viaClient } from './loaders';

const PLAN_TYPES = ['s7.11', 's7.12', 'planning_agreement'] as const;
const RATE_BASES = ['per_dwelling', 'per_lot', 'per_m2', 'percent_cost', 'fixed'] as const;
const COMMITTEE_KINDS = ['committee', 's355', 'advisory'] as const;
const COMPOSITIONS = ['unrecorded', 'councillors_only', 'includes_non_councillors'] as const;
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

const fixedIndex = (values: readonly string[], source: string) =>
  lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);

function oneOf(raw: string, allowed: readonly string[], label: string, fallback?: string): string {
  if (!raw) {
    if (fallback !== undefined) return fallback;
    throw new BadRequestException(`${label} is required. The values it takes are: ${allowed.join(', ')}.`);
  }
  const v = raw.trim().toLowerCase().replace(/\s+/g, '_');
  const hit = allowed.find((a) => a === v);
  if (!hit) throw new BadRequestException(`"${raw}" is not one of the values ${label} takes. The list is: ${allowed.join(', ')}.`);
  return hit;
}

/** A code a council supplied, kept as they wrote it bar whitespace, or minted
 *  from the name. Every other file in a family points at it, so it has to be
 *  stable and it has to be theirs. */
function codeOrMint(given: string, name: string, what: string): string {
  const supplied = String(given || '').trim().toUpperCase().replace(/\s+/g, '_');
  if (supplied) return supplied.slice(0, 40);
  const minted = String(name || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  if (!minted) throw new BadRequestException(`A ${what} needs either a code or a name to make one from`);
  return minted;
}

/** "Monday", "mon", "1" — all of them, because an extract writes whichever. */
function weekday(raw: string, label: string): number {
  const v = String(raw || '').trim().toLowerCase();
  if (!v) throw new BadRequestException(`${label} is required — a line of opening hours has to say which day`);
  if (/^[0-6]$/.test(v)) return Number(v);
  const i = DAYS.findIndex((d) => d === v || d.slice(0, 3) === v.slice(0, 3));
  if (i < 0) {
    throw new BadRequestException(
      `"${raw}" is not a day in ${label}. Write the day's name (Monday), its first three letters (Mon), or a number where 0 is Sunday.`);
  }
  return i;
}

/** "9", "9am", "09:00", "9.00" — a time of day, or a refusal that says so. */
function timeOfDay(raw: string, label: string): string | null {
  const v = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!v) return null;
  const m = v.match(/^(\d{1,2})(?::|\.)?(\d{2})?(am|pm)?$/);
  if (!m) throw new BadRequestException(`"${raw}" is not a time in ${label}. Write it as 09:00, 9am or 17:30.`);
  let h = Number(m[1]);
  const mins = Number(m[2] ?? 0);
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  if (h > 23 || mins > 59) throw new BadRequestException(`"${raw}" is not a time of day in ${label}.`);
  return `${String(h).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

export function councilRegisterLoaders(): LoaderDefinition[] {
  return [
    venues(), venueHours(), venueFees(), venueBookings(),
    contributionPlans(), contributionRates(), contributionWorks(),
    committees(), councillors(),
  ];
}

/* ---- 4.60  The halls, fields and meeting rooms ---------------------------- */
function venues(): LoaderDefinition {
  return {
    key: 'venues', module: 'venue', label: 'Venues and Fields', order: 6.7, table: 'property.venue',
    naturalKey: {
      field: 'code', label: 'Venue Code',
      describe: 'Your own code for the hall or field, kept. Everything else about a venue — its hours, its fees — points at it, so a code that changes between files is a venue that loads twice.',
    },
    guidance: 'The halls, sportsgrounds, meeting rooms and kiosks the council hires out.\n\n'
      + 'A VENUE WITH NO OPENING HOURS CANNOT BE BOOKED. The availability search has nothing to offer, so every date a resident tries is refused and the venue reads as a council that will not take the booking. '
      + 'Load the hours file straight after this one, and the go-live checklist will tell you about any venue that still has none.\n\n'
      + 'Capacity is what the fire order says, not what will fit. It is shown to residents and it is what a hirer plans an event around.',
    fields: [
      { code: 'code', label: 'Venue Code', hint: 'Yours, kept. Made from the name if you leave it blank.' },
      { code: 'name', label: 'Venue Name', required: true },
      { code: 'description', label: 'Description', hint: 'What a resident is shown when they open it' },
      { code: 'location', label: 'Address', aliases: ['locationText', 'address'] },
      { code: 'capacity', label: 'Capacity', kind: 'number', hint: 'The number on the fire order' },
      { code: 'hourlyRate', label: 'Hourly Rate', kind: 'money', hint: 'Used where no fee schedule covers the booking' },
      { code: 'dailyRate', label: 'Daily Rate', kind: 'money' },
      { code: 'bond', label: 'Bond', kind: 'money', aliases: ['bondAmount'] },
      { code: 'minHours', label: 'Minimum Hours', kind: 'number' },
      { code: 'requiresApproval', label: 'Needs Approval', kind: 'boolean',
        hint: 'Y where a booking is a request the council considers rather than a confirmation' },
      { code: 'revenueAccount', label: 'Revenue Account Code', hint: 'The GL account the hire fee is taken to' },
    ],
    sample: ['HALL-EH', 'Elizabeth Hills Community Hall', 'Main hall with kitchen and stage', '14 Poplar Avenue, Elizabeth Hills', '120', '45.00', '320.00', '500.00', '2', 'Y', '4300'],

    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Venue Name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'venue');
      const capacity = numberCell(ctx, row, 'capacity', 'Capacity');
      if (capacity !== null && capacity < 0) throw new BadRequestException('Capacity cannot be negative');
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name,
          description: ctx.cell(row, 'description') || null,
          location: ctx.cell(row, 'location') || null,
          capacity,
          hourly: moneyCell(ctx, row, 'hourlyRate', 'Hourly Rate'),
          daily: moneyCell(ctx, row, 'dailyRate', 'Daily Rate'),
          bond: moneyCell(ctx, row, 'bond', 'Bond'),
          minHours: numberCell(ctx, row, 'minHours', 'Minimum Hours'),
          requiresApproval: ctx.cell(row, 'requiresApproval') === ''
            ? false : /^(y|yes|true|1)$/i.test(ctx.cell(row, 'requiresApproval')),
          revenueAccount: ctx.cell(row, 'revenueAccount') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, v.id FROM unnest($1::text[]) AS u(key)
           JOIN property.venue v ON lower(v.code) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.venue SET name=$2, description=COALESCE($3, description), location_text=COALESCE($4, location_text),
                    capacity=COALESCE($5, capacity), hourly_rate=COALESCE($6, hourly_rate), daily_rate=COALESCE($7, daily_rate),
                    bond_amount=COALESCE($8, bond_amount), min_hours=COALESCE($9, min_hours), requires_approval=$10,
                    revenue_account=COALESCE($11, revenue_account), is_active=true, updated_at=now()
              WHERE id=$1`,
            [id, d.name, d.description, d.location, d.capacity, d.hourly, d.daily, d.bond, d.minHours, d.requiresApproval, d.revenueAccount]);
          ctx.record('property.venue', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          /* COALESCE, not a bare parameter. Five of these columns are NOT NULL
             with a default — the rates, the bond, the minimum hours and the
             revenue account — so a blank cell in the file is "use the default"
             and a bare null is a constraint violation that fails the whole
             load. The first run of this loader did exactly that. */
          `INSERT INTO property.venue (id, code, name, description, location_text, capacity, hourly_rate, daily_rate,
                                       bond_amount, min_hours, requires_approval, revenue_account, is_active)
           VALUES ($1,$2,$3,$4,$5,$6, COALESCE($7,0), COALESCE($8,0), COALESCE($9,0), COALESCE($10,1), $11, COALESCE($12,'4400'), true)`,
          [newId, d.code, d.name, d.description, d.location, d.capacity, d.hourly, d.daily, d.bond, d.minHours, d.requiresApproval, d.revenueAccount]);
        ctx.record('property.venue', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM property.venue_hours h WHERE h.venue_id = v.id))::int AS noHours
           FROM property.venue v WHERE v.is_active`)).rows[0];
      return {
        checks: [{
          key: 'venues.hours', label: 'Venues that can actually be booked',
          state: Number(r.nohours) > 0 ? 'warn' : 'ok',
          detail: Number(r.nohours) > 0
            ? `${r.nohours} of ${r.n} venue(s) have no opening hours, so the availability search offers nothing and every date a resident tries is refused. Load the Venue Opening Hours file next.`
            : `All ${r.n} venue(s) have opening hours, so the availability search has something to offer for each of them.`,
        }],
      };
    },
  };
}

/* ---- 4.61  When each one is open ----------------------------------------- */
function venueHours(): LoaderDefinition {
  return {
    key: 'venue_hours', module: 'venue', label: 'Venue Opening Hours', order: 6.71,
    table: 'property.venue_hours', dependsOn: ['venues'],
    naturalKey: {
      field: 'venueCode', label: 'Venue + Day',
      describe: 'One line per venue per day of the week. Re-loading a corrected file changes the day rather than adding a second one, which is also what the register itself insists on.',
    },
    guidance: 'One row per day the venue is open. A day you leave out is a day with no hours, which the availability search reads as closed.\n\n'
      + 'For a venue that is closed on a day, either leave the row out or write Y in the Closed column — both say the same thing and the column is there because an extract usually carries the row.',
    fields: [
      { code: 'venueCode', label: 'Venue Code', required: true, hint: 'Must already be loaded' },
      { code: 'day', label: 'Day', required: true, hint: 'Monday, Mon, or a number where 0 is Sunday' },
      { code: 'openTime', label: 'Opens', hint: '09:00, 9am or 9' },
      { code: 'closeTime', label: 'Closes', hint: '22:00 or 10pm' },
      { code: 'closed', label: 'Closed', kind: 'boolean', hint: 'Y where the venue does not open on this day at all' },
    ],
    sample: ['HALL-EH', 'Monday', '08:00', '22:00', ''],

    prepare: async () => ({ venues: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const code = ctx.cell(row, 'venueCode');
      if (!code) throw new BadRequestException('Venue Code is required — a line of hours has to belong to a venue');
      const key = code.toLowerCase();
      let venueId = prep.venues.get(key) ?? null;
      if (!venueId) {
        const r = (await ctx.c.query(`SELECT id FROM property.venue WHERE lower(code)=$1 LIMIT 1`, [key])).rows[0];
        if (!r) throw new BadRequestException(`No venue carries the code "${code}" — load Venues and Fields before their hours`);
        venueId = r.id as string;
        prep.venues.set(key, venueId);
      }
      const dow = weekday(ctx.cell(row, 'day'), 'Day');
      const closed = /^(y|yes|true|1)$/i.test(ctx.cell(row, 'closed'));
      const open = timeOfDay(ctx.cell(row, 'openTime'), 'Opens');
      const close = timeOfDay(ctx.cell(row, 'closeTime'), 'Closes');
      if (!closed && (!open || !close)) {
        throw new BadRequestException(
          'A day that is not marked Closed needs both an opening and a closing time. '
          + 'A day with one of the two is a day the availability search cannot offer, and it looks open on the screen.');
      }
      if (!closed && open && close && close <= open) {
        throw new BadRequestException(
          `Closes (${close}) is not after Opens (${open}). A venue that closes before it opens can never be booked, and nothing downstream says so.`);
      }
      return {
        line: row.line, naturalKey: `${venueId}|${dow}`,
        data: { venueId, dow, open: closed ? null : open, close: closed ? null : close, closed },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, h.id FROM unnest($1::text[]) AS u(key)
           JOIN property.venue_hours h ON h.venue_id::text || '|' || h.day_of_week::text = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.venue_hours SET open_time=$2::time, close_time=$3::time, is_closed=$4 WHERE id=$1`,
            [id, d.open, d.close, d.closed]);
          ctx.record('property.venue_hours', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.venue_hours (id, venue_id, day_of_week, open_time, close_time, is_closed)
           VALUES ($1,$2,$3,$4::time,$5::time,$6)`,
          [newId, d.venueId, d.dow, d.open, d.close, d.closed]);
        ctx.record('property.venue_hours', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 4.62  What each one costs ------------------------------------------- */
function venueFees(): LoaderDefinition {
  return {
    key: 'venue_fees', module: 'venue', label: 'Venue Fee Schedules', order: 6.72,
    table: 'property.venue_fee_value', dependsOn: ['venues'],
    naturalKey: {
      field: 'venueCode', label: 'Venue + Year + Fee Line',
      describe: 'One amount, for one venue, for one fee line, in one financial year. Those four together are the cell on the fee schedule, so a corrected file overwrites the cell rather than adding a second one.',
    },
    guidance: 'The fee schedule, as a list of cells rather than a grid: one row per venue per fee line per year.\n\n'
      + 'The FEE LINES are the council\'s own, set up in Venues & Fields → Fee Schedules, and this file points at them by code. It does not create them, '
      + 'because a typo would otherwise become a twenty-first fee line that somebody finds the following July.\n\n'
      + 'The Amount After column is for the fee lines that split by hours — the first two hours at one rate and the rest at another. Leave it blank where the line does not split.',
    fields: [
      { code: 'venueCode', label: 'Venue Code', required: true, hint: 'Must already be loaded' },
      { code: 'year', label: 'Financial Year', required: true, kind: 'lookup',
        accepts: (o) => Promise.resolve(
          o.query(`SELECT id, code, label FROM property.financial_year ORDER BY start_date DESC`)
            .then((rows: any[]) => lookupIndex(rows, 'the financial years in Finance → Financial Years'))),
        hint: 'The year the fee was adopted for' },
      { code: 'componentCode', label: 'Fee Line', required: true, kind: 'lookup',
        accepts: (o) => Promise.resolve(
          o.query(`SELECT id, code, name AS label FROM property.venue_fee_component WHERE is_active ORDER BY code`)
            .then((rows: any[]) => lookupIndex(rows, 'the fee lines in Venues & Fields → Fee Schedules', 'label'))),
        hint: 'The council\'s own fee line, by its code' },
      { code: 'amount', label: 'Amount', kind: 'money', required: true },
      { code: 'amountAfter', label: 'Amount After The Split', kind: 'money',
        hint: 'Only for fee lines that charge one rate for the first hours and another after' },
    ],
    sample: ['HALL-EH', '2026/27', 'COMM-HOURLY', '45.00', '32.00'],

    prepare: async (ctx) => ({
      venues: new Map<string, string>(),
      years: await viaClient(ctx)(`SELECT id, code, label FROM property.financial_year ORDER BY start_date DESC`)
        .then((rows: any[]) => lookupIndex(rows, 'the financial years in Finance → Financial Years')),
      components: await viaClient(ctx)(`SELECT id, code, name AS label FROM property.venue_fee_component WHERE is_active ORDER BY code`)
        .then((rows: any[]) => lookupIndex(rows, 'the fee lines in Venues & Fields → Fee Schedules', 'label')),
    }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const code = ctx.cell(row, 'venueCode');
      if (!code) throw new BadRequestException('Venue Code is required');
      const key = code.toLowerCase();
      let venueId = prep.venues.get(key) ?? null;
      if (!venueId) {
        const r = (await ctx.c.query(`SELECT id FROM property.venue WHERE lower(code)=$1 LIMIT 1`, [key])).rows[0];
        if (!r) throw new BadRequestException(`No venue carries the code "${code}" — load Venues and Fields before their fees`);
        venueId = r.id as string;
        prep.venues.set(key, venueId);
      }
      const yearId = resolveLookup(prep.years, ctx.cell(row, "year"), "Financial Year", { required: true });
      const componentId = resolveLookup(prep.components, ctx.cell(row, "componentCode"), "Fee Line", { required: true });
      const amount = moneyCell(ctx, row, 'amount', 'Amount');
      if (amount === null) throw new BadRequestException('Amount is required — a fee line with no amount charges nothing and reads as free');
      if (Number(amount) < 0) throw new BadRequestException('A fee cannot be negative. A refund is a transaction, not a fee line.');
      return {
        line: row.line, naturalKey: `${venueId}|${yearId}|${componentId}`,
        data: { venueId, yearId, componentId, amount, after: moneyCell(ctx, row, 'amountAfter', 'Amount After The Split') },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, f.id FROM unnest($1::text[]) AS u(key)
           JOIN property.venue_fee_value f
             ON f.venue_id::text || '|' || f.financial_year_id::text || '|' || f.component_id::text = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(`UPDATE property.venue_fee_value SET amount=$2, amount_after=$3, updated_at=now() WHERE id=$1`,
            [id, d.amount, d.after]);
          ctx.record('property.venue_fee_value', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.venue_fee_value (id, venue_id, financial_year_id, component_id, amount, amount_after, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [newId, d.venueId, d.yearId, d.componentId, d.amount, d.after, ctx.userId]);
        ctx.record('property.venue_fee_value', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 4.70  The adopted contributions plans ------------------------------- */
function contributionPlans(): LoaderDefinition {
  return {
    key: 'contribution_plans', module: 'planning', label: 'Contributions Plans', order: 6.75,
    table: 'property.contribution_plan',
    naturalKey: {
      field: 'code', label: 'Plan Code',
      describe: 'The council\'s own code for the adopted plan, kept. The rates and the works schedule both point at it.',
    },
    guidance: 'The adopted s7.11 and s7.12 instruments, and any planning agreement the council holds money under.\n\n'
      + 'A plan is what makes a condition of consent collectable: without one there is no rate to calculate a contribution against and nothing to hold the money for. '
      + 'Load the plans first, then their rates, then the works the money is committed to.',
    fields: [
      { code: 'code', label: 'Plan Code', hint: 'Yours, kept. Made from the name if blank.' },
      { code: 'name', label: 'Plan Name', required: true },
      { code: 'planType', label: 'Type', kind: 'lookup',
        accepts: () => Promise.resolve(fixedIndex(PLAN_TYPES, 'the kinds of contributions instrument')),
        hint: 'Defaults to s7.11' },
      { code: 'adoptedDate', label: 'Adopted', kind: 'date' },
      { code: 'description', label: 'Description' },
      { code: 'incomeAccount', label: 'Income Account Code', hint: 'Where the contribution is taken to. Defaults to 4500.' },
    ],
    sample: ['CP2019', 'Armidale Regional s7.11 Contributions Plan', 's7.11', '01/07/2019', 'Open space, community facilities and roads', '4500'],

    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Plan Name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'contributions plan');
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name,
          planType: oneOf(ctx.cell(row, 'planType'), PLAN_TYPES, 'Type', 's7.11'),
          adopted: dateCell(ctx, row, 'adoptedDate', 'Adopted'),
          description: ctx.cell(row, 'description') || null,
          account: ctx.cell(row, 'incomeAccount') || '4500',
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, p.id FROM unnest($1::text[]) AS u(key)
           JOIN property.contribution_plan p ON lower(p.code) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.contribution_plan SET name=$2, plan_type=$3, adopted_date=COALESCE($4::date, adopted_date),
                    description=COALESCE($5, description), income_account_code=$6, is_active=true, updated_at=now()
              WHERE id=$1`,
            [id, d.name, d.planType, d.adopted, d.description, d.account]);
          ctx.record('property.contribution_plan', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.contribution_plan (id, code, name, plan_type, adopted_date, description, income_account_code, is_active, created_by)
           VALUES ($1,$2,$3,$4,$5::date,$6,$7,true,$8)`,
          [newId, d.code, d.name, d.planType, d.adopted, d.description, d.account, ctx.userId]);
        ctx.record('property.contribution_plan', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 4.71  What each plan charges ---------------------------------------- */
function contributionRates(): LoaderDefinition {
  return {
    key: 'contribution_rates', module: 'planning', label: 'Contributions Plan Rates', order: 6.76,
    table: 'property.contribution_rate', dependsOn: ['contribution_plans'],
    naturalKey: {
      field: 'planCode', label: 'Plan + Rate Code',
      describe: 'One rate within one plan. Re-loading a corrected file changes the rate rather than adding a second one with the same code.',
    },
    guidance: 'What a development contributes, and on what basis. Load the plans first.\n\n'
      + 'The BASIS is what the amount is multiplied by: per dwelling, per lot, per square metre, a percentage of cost, or a fixed sum. '
      + 'It decides the arithmetic on every consent condition raised against the plan, so a rate loaded on the wrong basis is wrong by a factor nobody notices until a developer disputes it.',
    fields: [
      { code: 'planCode', label: 'Plan Code', required: true, hint: 'Must already be loaded' },
      { code: 'code', label: 'Rate Code', required: true, hint: 'Yours, kept' },
      { code: 'description', label: 'Description', required: true },
      { code: 'basis', label: 'Basis', kind: 'lookup',
        accepts: () => Promise.resolve(fixedIndex(RATE_BASES, 'what the amount is charged against')),
        hint: 'Defaults to fixed' },
      { code: 'amount', label: 'Amount', kind: 'money', required: true },
      { code: 'unitLabel', label: 'Unit', hint: 'How it is said out loud: "per dwelling", "per 100m² of floor area"' },
    ],
    sample: ['CP2019', 'OS-RES', 'Open space — residential', 'per_dwelling', '4820.00', 'per dwelling'],

    prepare: async () => ({ plans: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const planCode = ctx.cell(row, 'planCode');
      if (!planCode) throw new BadRequestException('Plan Code is required — a rate belongs to a plan');
      const key = planCode.toLowerCase();
      let planId = prep.plans.get(key) ?? null;
      if (!planId) {
        const r = (await ctx.c.query(`SELECT id FROM property.contribution_plan WHERE lower(code)=$1 LIMIT 1`, [key])).rows[0];
        if (!r) throw new BadRequestException(`No contributions plan carries the code "${planCode}" — load the plans before their rates`);
        planId = r.id as string;
        prep.plans.set(key, planId);
      }
      const code = ctx.cell(row, 'code');
      if (!code) throw new BadRequestException('Rate Code is required');
      const description = ctx.cell(row, 'description');
      if (!description) throw new BadRequestException('Description is required — it is what appears on the consent condition');
      const amount = moneyCell(ctx, row, 'amount', 'Amount');
      if (amount === null || Number(amount) <= 0) {
        throw new BadRequestException(
          'Amount has to be more than nothing. A rate loaded at zero raises a condition for no money, which reads as a council that waived the contribution.');
      }
      return {
        line: row.line, naturalKey: `${planId}|${code.toLowerCase()}`,
        data: {
          planId, code, description,
          basis: oneOf(ctx.cell(row, 'basis'), RATE_BASES, 'Basis', 'fixed'),
          amount, unit: ctx.cell(row, 'unitLabel') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, r.id FROM unnest($1::text[]) AS u(key)
           JOIN property.contribution_rate r ON r.plan_id::text || '|' || lower(r.code) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.contribution_rate SET description=$2, basis=$3, amount=$4, unit_label=COALESCE($5, unit_label), is_active=true, updated_at=now() WHERE id=$1`,
            [id, d.description, d.basis, d.amount, d.unit]);
          ctx.record('property.contribution_rate', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.contribution_rate (id, plan_id, code, description, basis, amount, unit_label, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
          [newId, d.planId, d.code, d.description, d.basis, d.amount, d.unit]);
        ctx.record('property.contribution_rate', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 4.72  What the money is committed to -------------------------------- */
function contributionWorks(): LoaderDefinition {
  return {
    key: 'contribution_works', module: 'planning', label: 'Contributions Works Schedule', order: 6.77,
    table: 'property.contribution_work', dependsOn: ['contribution_plans'],
    naturalKey: {
      field: 'planCode', label: 'Plan + Work Reference',
      describe: 'One item of the works schedule within one plan, by the reference the plan itself uses.',
    },
    guidance: 'The works schedule: what the money collected under each plan is committed to.\n\n'
      + 'It is the half of a contributions plan that makes the money accountable. A council holding restricted contributions with no works schedule against them '
      + 'cannot answer the question it will certainly be asked, which is what the money is for and when it will be spent.',
    fields: [
      { code: 'planCode', label: 'Plan Code', required: true, hint: 'Must already be loaded' },
      { code: 'workRef', label: 'Work Reference', required: true, hint: 'The number the plan itself gives the item' },
      { code: 'description', label: 'Description', required: true },
      { code: 'category', label: 'Category', hint: 'Open space, roads, community facilities' },
      { code: 'estimatedCost', label: 'Estimated Cost', kind: 'money', required: true },
      { code: 'contributionFunded', label: 'Funded By Contributions', kind: 'money',
        hint: 'The part the plan pays for. Never more than the estimate.' },
      { code: 'otherFunding', label: 'Other Funding', kind: 'money' },
      { code: 'expectedYear', label: 'Expected Year', hint: 'The year the work is programmed for' },
    ],
    sample: ['CP2019', 'OS-04', 'Embellishment of Poplar Avenue reserve', 'Open space', '640000.00', '480000.00', '160000.00', '2027/28'],

    prepare: async () => ({ plans: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const planCode = ctx.cell(row, 'planCode');
      if (!planCode) throw new BadRequestException('Plan Code is required — a work belongs to a plan');
      const key = planCode.toLowerCase();
      let planId = prep.plans.get(key) ?? null;
      if (!planId) {
        const r = (await ctx.c.query(`SELECT id FROM property.contribution_plan WHERE lower(code)=$1 LIMIT 1`, [key])).rows[0];
        if (!r) throw new BadRequestException(`No contributions plan carries the code "${planCode}" — load the plans before their works`);
        planId = r.id as string;
        prep.plans.set(key, planId);
      }
      const workRef = ctx.cell(row, 'workRef');
      if (!workRef) throw new BadRequestException('Work Reference is required — it is how the plan itself names the item');
      const description = ctx.cell(row, 'description');
      if (!description) throw new BadRequestException('Description is required');
      const estimate = moneyCell(ctx, row, 'estimatedCost', 'Estimated Cost');
      if (estimate === null || Number(estimate) <= 0) throw new BadRequestException('Estimated Cost has to be more than nothing');
      const funded = moneyCell(ctx, row, 'contributionFunded', 'Funded By Contributions');
      if (funded !== null && Number(funded) > Number(estimate) + 0.004) {
        throw new BadRequestException(
          `Funded By Contributions (${funded}) is more than the Estimated Cost (${estimate}). `
          + 'A plan cannot commit more contributions to a work than the work costs, and a schedule that says it does overstates what the money is already spoken for.');
      }
      return {
        line: row.line, naturalKey: `${planId}|${workRef.toLowerCase()}`,
        data: {
          planId, workRef, description,
          category: ctx.cell(row, 'category') || null,
          estimate, funded,
          other: moneyCell(ctx, row, 'otherFunding', 'Other Funding'),
          year: ctx.cell(row, 'expectedYear') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, w.id FROM unnest($1::text[]) AS u(key)
           JOIN property.contribution_work w ON w.plan_id::text || '|' || lower(coalesce(w.work_ref,'')) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.contribution_work SET description=$2, category=COALESCE($3, category), estimated_cost=$4,
                    contribution_funded=COALESCE($5, contribution_funded), other_funding=COALESCE($6, other_funding),
                    expected_year=COALESCE($7, expected_year), updated_at=now() WHERE id=$1`,
            [id, d.description, d.category, d.estimate, d.funded, d.other, d.year]);
          ctx.record('property.contribution_work', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.contribution_work (id, plan_id, work_ref, description, category, estimated_cost,
                                                   contribution_funded, other_funding, expected_year, status, created_by)
           VALUES ($1,$2,$3,$4,$5,$6, COALESCE($7,0), COALESCE($8,0), $9,'planned',$10)`,
          [newId, d.planId, d.workRef, d.description, d.category, d.estimate, d.funded, d.other, d.year, ctx.userId]);
        ctx.record('property.contribution_work', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 6.05  The committees ------------------------------------------------ */
function committees(): LoaderDefinition {
  return {
    key: 'committees', module: 'governance', label: 'Committees', order: 6.05, table: 'property.committee',
    naturalKey: { field: 'code', label: 'Committee Code', describe: 'The council\'s own code for the committee, kept.' },
    guidance: 'The committees the council holds meetings of.\n\n'
      + 'WHO MAY READ A CONFIDENTIAL BUSINESS PAPER is decided by committee membership, so this register is not presentation. '
      + 'Until the committees exist, every meeting is a meeting of the whole council and that entitlement cannot be narrower than "every serving councillor".\n\n'
      + 'COMPOSITION decides how a report to the committee is sentenced for retention: a body of councillors only is kept under one class, '
      + 'one that includes community members under another. Leave it blank and it is recorded as unrecorded, which is honest and which the records screens will ask about.',
    fields: [
      { code: 'code', label: 'Committee Code', hint: 'Yours, kept. Made from the name if blank.' },
      { code: 'name', label: 'Committee Name', required: true },
      { code: 'kind', label: 'Kind', kind: 'lookup',
        accepts: () => Promise.resolve(fixedIndex(COMMITTEE_KINDS, 'the kinds of committee a council holds')),
        hint: 'committee, s355 or advisory. Defaults to committee.' },
      { code: 'composition', label: 'Composition', kind: 'lookup',
        accepts: () => Promise.resolve(fixedIndex(COMPOSITIONS, 'who sits on the committee')),
        hint: 'councillors_only, includes_non_councillors, or leave blank' },
      { code: 'mayorExOfficio', label: 'Mayor Is A Member', kind: 'boolean',
        hint: 'Y where the Mayor sits on it by virtue of office' },
      { code: 'terms', label: 'Terms Of Reference', aliases: ['termsOfReference'] },
    ],
    sample: ['WIC', 'Works and Infrastructure Committee', 'committee', 'councillors_only', 'Y', 'Oversees the capital works program'],

    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Committee Name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'committee');
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name,
          kind: oneOf(ctx.cell(row, 'kind'), COMMITTEE_KINDS, 'Kind', 'committee'),
          composition: oneOf(ctx.cell(row, 'composition'), COMPOSITIONS, 'Composition', 'unrecorded'),
          mayor: /^(y|yes|true|1)$/i.test(ctx.cell(row, 'mayorExOfficio')),
          terms: ctx.cell(row, 'terms') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, c.id FROM unnest($1::text[]) AS u(key)
           JOIN property.committee c ON lower(c.code) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.committee SET name=$2, kind=$3, composition=$4, mayor_ex_officio=$5,
                    terms_of_reference=COALESCE($6, terms_of_reference), is_active=true, updated_at=now() WHERE id=$1`,
            [id, d.name, d.kind, d.composition, d.mayor, d.terms]);
          ctx.record('property.committee', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.committee (id, code, name, kind, composition, mayor_ex_officio, terms_of_reference, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
          [newId, d.code, d.name, d.kind, d.composition, d.mayor, d.terms]);
        ctx.record('property.committee', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 6.06  The elected members ------------------------------------------- */
function councillors(): LoaderDefinition {
  return {
    key: 'councillors', module: 'governance', label: 'Elected Members', order: 6.06, table: 'property.councillor',
    naturalKey: {
      field: 'fullName', label: 'Councillor Name',
      describe: 'The elected member\'s name as the council publishes it. This register is a dozen rows and has no code of its own, so the name is what a corrected file matches on.',
    },
    guidance: 'The current council.\n\n'
      + 'A COUNCIL HAS ONE MAYOR. Two rows flagged as Mayor is an extract that has brought a previous term across with it, and the flag is not decoration: '
      + 'the Mayor is an ex officio member of every committee, which decides who may read a confidential business paper. The second one is refused.\n\n'
      + 'Linking an elected member to a CUSTOMER record is optional and is what gives them the Councillor Requests channel in the resident app. '
      + 'Leave it blank where they have no resident account.',
    fields: [
      { code: 'fullName', label: 'Full Name', required: true },
      { code: 'ward', label: 'Ward' },
      { code: 'party', label: 'Party or Group' },
      { code: 'email', label: 'Email' },
      { code: 'phone', label: 'Phone' },
      { code: 'isMayor', label: 'Mayor', kind: 'boolean' },
      { code: 'isDeputyMayor', label: 'Deputy Mayor', kind: 'boolean' },
      { code: 'termStart', label: 'Term Start', kind: 'date' },
      { code: 'termEnd', label: 'Term End', kind: 'date' },
      { code: 'customerNumber', label: 'Customer Number',
        hint: 'Optional. Links them to their own resident account for Councillor Requests.' },
    ],
    sample: ['Cr Jane Whitlam', 'North Ward', 'Independent', 'j.whitlam@council.nsw.gov.au', '02 9000 0000', 'Y', '', '14/09/2024', '13/09/2028', ''],

    prepare: async () => ({ mayorSeen: false }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const fullName = ctx.cell(row, 'fullName');
      if (!fullName) throw new BadRequestException('Full Name is required');
      const start = dateCell(ctx, row, 'termStart', 'Term Start');
      const end = dateCell(ctx, row, 'termEnd', 'Term End');
      if (start && end && end < start) {
        throw new BadRequestException(`Term End (${end}) is before Term Start (${start}).`);
      }
      const isMayor = /^(y|yes|true|1)$/i.test(ctx.cell(row, 'isMayor'));
      if (isMayor) {
        if (prep.mayorSeen) {
          throw new BadRequestException(
            `${fullName} is the second row in this file flagged as Mayor. A council has one, and the flag decides who is an ex officio member of every committee `
            + 'and therefore who may read a confidential business paper. Check whether a previous term has come across with the extract.');
        }
        const other = (await ctx.c.query(
          `SELECT full_name FROM property.councillor WHERE is_mayor AND is_active AND lower(full_name) <> $1 LIMIT 1`,
          [fullName.toLowerCase()])).rows[0];
        if (other) {
          throw new BadRequestException(
            `${other.full_name} is already recorded as Mayor in this council. Clear that first if the office has changed hands — two mayors decides committee entitlement wrongly.`);
        }
        prep.mayorSeen = true;
      }

      let customerId: string | null = null;
      const customerNumber = ctx.cell(row, 'customerNumber');
      if (customerNumber) {
        const r = (await ctx.c.query(
          `SELECT id FROM property.customer WHERE lower(customer_number)=$1 OR lower(legacy_ref)=$1 LIMIT 1`,
          [customerNumber.toLowerCase()])).rows[0];
        if (!r) throw new BadRequestException(`No customer carries the number "${customerNumber}" — leave the column blank, or load Customers first`);
        customerId = r.id as string;
      }

      return {
        line: row.line, naturalKey: fullName.toLowerCase(),
        data: {
          fullName, customerId,
          ward: ctx.cell(row, 'ward') || null,
          party: ctx.cell(row, 'party') || null,
          email: ctx.cell(row, 'email') || null,
          phone: ctx.cell(row, 'phone') || null,
          isMayor,
          isDeputy: /^(y|yes|true|1)$/i.test(ctx.cell(row, 'isDeputyMayor')),
          start, end,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, c.id FROM unnest($1::text[]) AS u(key)
           JOIN property.councillor c ON lower(c.full_name) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.councillor SET ward=COALESCE($2, ward), party=COALESCE($3, party), email=COALESCE($4, email),
                    phone=COALESCE($5, phone), is_mayor=$6, is_deputy_mayor=$7,
                    term_start=COALESCE($8::date, term_start), term_end=COALESCE($9::date, term_end),
                    customer_id=COALESCE($10, customer_id), is_active=true, updated_at=now() WHERE id=$1`,
            [id, d.ward, d.party, d.email, d.phone, d.isMayor, d.isDeputy, d.start, d.end, d.customerId]);
          ctx.record('property.councillor', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.councillor (id, customer_id, full_name, ward, party, email, phone, is_mayor, is_deputy_mayor, term_start, term_end, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11::date,true)`,
          [newId, d.customerId, d.fullName, d.ward, d.party, d.email, d.phone, d.isMayor, d.isDeputy, d.start, d.end]);
        ctx.record('property.councillor', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });

        /* The flag the resident app reads to offer Councillor Requests lives on
           the CUSTOMER, not here, because that is what a portal session
           resolves. Setting it is the whole point of supplying the column. */
        if (d.customerId) {
          await ctx.c.query(`UPDATE property.customer SET is_councillor=true, is_mayor=$2 WHERE id=$1`, [d.customerId, d.isMayor]);
        }
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n, count(*) FILTER (WHERE is_mayor)::int AS mayors,
                count(*) FILTER (WHERE customer_id IS NOT NULL)::int AS linked
           FROM property.councillor WHERE is_active`)).rows[0];
      return {
        checks: [{
          key: 'councillors.mayor', label: 'One mayor, and who can reach the app',
          state: Number(r.mayors) === 1 ? 'ok' : 'warn',
          detail: `${r.n} elected member(s) on the register, ${r.mayors} of them recorded as Mayor, and ${r.linked} linked to a customer record `
            + 'so they can use Councillor Requests in the app. Exactly one mayor is what committee entitlement is calculated from.',
        }],
      };
    },
  };
}

/* ---- 6.73  Bookings from the incumbent venue system (M18 BR-18) ------------
 * Future bookings with their fees, bonds and what has been paid, and past
 * bookings as history, from EventPro or whatever the council ran before. Each
 * keeps its reference there, so the second trial load and the final load
 * update the rows the first made rather than adding to them. No invoice is
 * raised and no bond is journalled: the money already sits in the opening
 * trial balance, and a booking loaded with an invoice would charge the hirer
 * twice. The reconciliation counts the bookings, values the future ones, adds
 * up the bonds held and the amounts paid, and names any hirer who appears to
 * be in the customer register twice, for somebody to decide which is real. */
function venueBookings(): LoaderDefinition {
  const STATUSES = ['requested', 'approved', 'confirmed', 'completed', 'cancelled', 'declined'] as const;
  return {
    key: 'venue_bookings', module: 'venue', label: 'Venue Bookings (future and history)', order: 6.73,
    table: 'property.venue_booking', dependsOn: ['venues'],
    naturalKey: {
      field: 'legacyRef', label: 'Booking Reference (old system)',
      describe: 'The booking number in the system you are leaving. It is kept on the booking, so a corrected file updates the booking it loaded before rather than adding a second one.',
    },
    guidance: 'Every booking you want to keep: the future ones the venue team is working, and the past ones as history.\n\n'
      + 'THE HIRER must already be in the customer register (load customers first) and is found by their customer number or the old system\'s reference. '
      + 'THE MONEY is not raised again. The hire fee, the bond and what has been paid are recorded on the booking so staff can see them, and the balances themselves come across in the opening trial balance.\n\n'
      + 'Run it as many times as you need: two trial loads into Test and the final load use the same mapping, and each run updates what the last one loaded.',
    fields: [
      { code: 'legacyRef', label: 'Booking Reference (old system)', required: true },
      { code: 'venueCode', label: 'Venue Code', required: true, hint: 'As loaded in Venues and Fields' },
      { code: 'customer', label: 'Hirer Customer Number', required: true, aliases: ['customerNumber', 'hirer'], hint: 'Customer number or the old system reference' },
      { code: 'date', label: 'Date', kind: 'date', required: true },
      { code: 'startTime', label: 'Start Time', required: true, hint: '09:00, 9am or 17:30' },
      { code: 'endTime', label: 'End Time', required: true, hint: 'An end before the start runs past midnight' },
      { code: 'status', label: 'Status', hint: 'requested, approved, confirmed, completed, cancelled or declined. Blank is confirmed.' },
      { code: 'eventName', label: 'Event' },
      { code: 'attendees', label: 'Attendees', kind: 'number' },
      { code: 'hireFee', label: 'Hire Fee', kind: 'money' },
      { code: 'bond', label: 'Bond', kind: 'money' },
      { code: 'bondHeld', label: 'Bond Held', kind: 'boolean', hint: 'Y where the council is holding the bond now' },
      { code: 'paid', label: 'Amount Paid', kind: 'money' },
    ],
    sample: ['EP-20419', 'HALL-EH', 'C000123', '2027-03-13', '18:00', '23:00', 'confirmed', '60th birthday', '80', '450.00', '500.00', 'Y', '450.00'],

    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const ref = ctx.cell(row, 'legacyRef');
      if (!ref) throw new BadRequestException('Booking Reference is required');
      const date = dateCell(ctx, row, 'date', 'Date');
      if (!date) throw new BadRequestException('Date is required');
      const st = timeOfDay(ctx.cell(row, 'startTime'), 'Start Time'), et = timeOfDay(ctx.cell(row, 'endTime'), 'End Time');
      if (!st || !et) throw new BadRequestException('Start Time and End Time are required');
      const status = (ctx.cell(row, 'status') || 'confirmed').toLowerCase();
      if (!(STATUSES as readonly string[]).includes(status)) throw new BadRequestException(`"${ctx.cell(row, 'status')}" is not a status. Use requested, approved, confirmed, completed, cancelled or declined.`);
      const venue = (await ctx.c.query(`SELECT id FROM property.venue WHERE lower(code)=lower($1)`, [ctx.cell(row, 'venueCode')])).rows[0];
      if (!venue) throw new BadRequestException(`Nothing in Venues and Fields carries the code "${ctx.cell(row, 'venueCode')}". Load the venues first, or correct the code.`);
      const cust = (await ctx.c.query(`SELECT id FROM property.customer WHERE lower(customer_number)=lower($1) OR lower(legacy_ref)=lower($1) LIMIT 1`, [ctx.cell(row, 'customer')])).rows[0];
      if (!cust) throw new BadRequestException(`No customer carries the number or reference "${ctx.cell(row, 'customer')}". Load the customers first, or correct the column.`);
      const endDate = et <= st ? new Date(new Date(date + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10) : date;
      return { line: row.line, naturalKey: ref.toLowerCase(), data: {
        ref, venueId: venue.id, customerId: cust.id, startAt: `${date} ${st}:00`, endAt: `${endDate} ${et}:00`, status,
        eventName: ctx.cell(row, 'eventName') || null, attendees: numberCell(ctx, row, 'attendees', 'Attendees'),
        hireFee: moneyCell(ctx, row, 'hireFee', 'Hire Fee'), bond: moneyCell(ctx, row, 'bond', 'Bond'),
        bondHeld: /^(y|yes|true|1)$/i.test(ctx.cell(row, 'bondHeld') || ''), paid: moneyCell(ctx, row, 'paid', 'Amount Paid'),
      } };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT lower(legacy_ref) AS k, id FROM property.venue_booking WHERE lower(legacy_ref) = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const bondStatus = Number(d.bond || 0) > 0 ? (d.bondHeld ? 'held' : (d.status === 'completed' ? 'refunded' : 'none')) : 'none';
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(`UPDATE property.venue_booking SET venue_id=$2, customer_id=$3, start_at=$4::timestamp, end_at=$5::timestamp, status=$6, event_name=$7, attendees=$8, hire_fee=COALESCE($9::numeric,0), bond_amount=COALESCE($10::numeric,0), bond_status=$11, legacy_paid=$12::numeric, updated_at=now() WHERE id=$1`,
            [id, d.venueId, d.customerId, d.startAt, d.endAt, d.status, d.eventName, d.attendees, d.hireFee, d.bond, bondStatus, d.paid]);
          ctx.record('property.venue_booking', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(`INSERT INTO property.venue_booking (id, booking_number, venue_id, customer_id, start_at, end_at, status, event_name, attendees, hire_fee, bond_amount, bond_status, legacy_ref, legacy_paid, rate_basis)
                           VALUES ($1,$2,$3,$4,$5::timestamp,$6::timestamp,$7,$8,$9,COALESCE($10::numeric,0),COALESCE($11::numeric,0),$12,$13,$14::numeric,'hourly')`,
          [newId, `MIG-${d.ref}`.slice(0, 40), d.venueId, d.customerId, d.startAt, d.endAt, d.status, d.eventName, d.attendees, d.hireFee, d.bond, bondStatus, d.ref, d.paid]);
        ctx.record('property.venue_booking', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const t = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE start_at >= now() AND status NOT IN ('cancelled','declined'))::int AS future,
                COALESCE(sum(hire_fee) FILTER (WHERE start_at >= now() AND status NOT IN ('cancelled','declined')),0) AS "futureValue",
                COALESCE(sum(bond_amount) FILTER (WHERE bond_status='held'),0) AS "bondsHeld",
                COALESCE(sum(legacy_paid),0) AS paid
           FROM property.venue_booking WHERE legacy_ref IS NOT NULL`)).rows[0];
      const dup = (await ctx.c.query(
        `SELECT lower(c.full_name) AS name, count(DISTINCT c.id)::int AS n, string_agg(DISTINCT COALESCE(c.customer_number, c.legacy_ref, c.id::text), ', ') AS refs
           FROM property.customer c
          WHERE c.id IN (SELECT customer_id FROM property.venue_booking WHERE legacy_ref IS NOT NULL)
             OR lower(c.full_name) IN (SELECT lower(c2.full_name) FROM property.customer c2 JOIN property.venue_booking b ON b.customer_id=c2.id WHERE b.legacy_ref IS NOT NULL)
          GROUP BY lower(c.full_name), lower(COALESCE(c.email,'')) HAVING count(DISTINCT c.id) > 1 ORDER BY 1 LIMIT 50`)).rows as any[];
      const money = (n: any) => Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return {
        checks: [
          { key: 'venue_bookings.totals', label: 'What was loaded, to compare with the old system\'s totals', state: 'ok',
            detail: `${t.n} booking(s) loaded, ${t.future} of them still to come worth ${money(t.futureValue)} in hire fees; bonds held ${money(t.bondsHeld)}; amounts paid ${money(t.paid)}.` },
          { key: 'venue_bookings.duplicates', label: 'Hirers who may be in the customer register twice', state: dup.length ? 'warn' : 'ok',
            detail: dup.length ? `${dup.length} name(s) appear on more than one customer record: ${dup.slice(0, 10).map((x) => `${x.name} (${x.refs})`).join('; ')}${dup.length > 10 ? '; and more' : ''}. Decide which record is real and merge the other before go-live.` : 'No hirer appears on more than one customer record.' },
        ],
      };
    },
  };
}
