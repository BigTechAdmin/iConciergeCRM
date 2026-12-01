/* =============================================================================
 * loaders.poolfire.ts — THE POOL REGISTER, THE FIRE SAFETY REGISTER, AND THE
 * SCHEDULES.
 *
 * ---- WHY THERE ARE LOADERS HERE ------------------------------------------
 *
 * Both of these are the COUNCIL'S OWN registers and both already exist as
 * spreadsheets. A council of any size has between one and several thousand
 * swimming pools in its area and several hundred buildings with a fire safety
 * schedule, and the environmental health and building teams keep both in Excel
 * today whatever product they are on. Keying either by hand is the fortnight
 * nobody has.
 *
 * ---- WHAT IS DELIBERATELY NOT LOADED -------------------------------------
 *
 * THE INSPECTIONS AND THE CERTIFICATES. A pool inspection asserts that a named
 * officer or certifier stood at a named barrier on a named day and found that a
 * child could not get through it, and a certificate of compliance is the
 * instrument that follows. Minting either out of a spreadsheet cell would have
 * the register asserting something nobody did, and a purchaser could be shown
 * it.
 *
 * THE FIRE SAFETY STATEMENTS, for the same reason and a sharper one. A statement
 * carries an accredited practitioner's assessment of each measure against the
 * standard the schedule specifies, and three different people's names. A loaded
 * statement would be a council certifying a building on evidence it has never
 * seen.
 *
 * ---- AND THE TWO DATES THAT ARE LOADED, WHICH ARE THE POINT ---------------
 *
 * A pool register's spreadsheet has a CERTIFICATE EXPIRY DATE in a column, and
 * that date is the difference between a programme that picks up where the old
 * one left off and a worklist that opens with two thousand overdue rows on
 * go-live day. So it is carried, into two columns called
 * `legacy_certificate_expires_on` and `legacy_last_inspected_on`, whose names
 * say exactly what they are: hearsay from the previous system. The due-date rule
 * reads them as a FALLBACK and nothing else treats them as a certificate — the
 * sale check reports them as what the old system said and states that the
 * council does not hold the document, and the first real inspection supersedes
 * them for ever.
 *
 * A fire safety building's spreadsheet has the DATE OF THE LAST STATEMENT, and
 * the same argument applies in reverse: load the buildings without it and every
 * one of them is overdue on day one. There the date goes into `schedule_dated`
 * only where no schedule date is known, because the due-date rule already counts
 * twelve months from the schedule for a building that has never lodged. A
 * council that has the last statement's date should enter the statement itself
 * on the screen, one building at a time, which is the honest way to get a
 * lodgement onto a register.
 *
 *   7.86  Swimming Pools                property.pool
 *   7.87  Fire Safety Buildings         property.fire_safety_building
 *   7.88  Fire Safety Schedules         property.fire_safety_measure
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ApplyOutcome, IndexQuery, LoaderCheck, LoaderContext, LoaderDefinition, LookupIndex,
  MappedRow, PrepareResult,
} from './loader.types';
import { dateCell, lookupIndex, numberCell, viaClient } from './loaders';
import { boolCell, oneOf, optionalRef } from './loaders.shared';

const POOL_KINDS = ['in_ground', 'above_ground', 'indoor', 'spa_pool', 'swim_spa',
  'portable', 'other'] as const;
const POOL_STATUSES = ['active', 'filled_in', 'removed', 'not_a_pool', 'demolished'] as const;
const SCHEDULE_SOURCES = ['development_consent', 'cdc', 'construction_certificate',
  'fire_safety_order', 'undertaking', 'legacy'] as const;
const BUILDING_STATUSES = ['active', 'demolished', 'no_schedule', 'closed'] as const;

const fixed = (values: readonly string[], source: string): LookupIndex =>
  lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);

const REF = {
  poolClasses: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.pool_class WHERE is_active ORDER BY seq, code`),
    'the pool classes on Pool & Fire Safety, then Pool Classes'),
};

/* ---- WHEN A POOL IS NEXT DUE, after the row exists.
 *
 * Through `property.pool_next_due()`, which is the one rule the rest of the
 * module uses and which already reads the two legacy columns this loader
 * fills. So there is nothing to compute here at all: fill the columns, call the
 * function, and the loader cannot drift from the service. */
async function setDue(ctx: LoaderContext, id: string): Promise<void> {
  await ctx.c.query(
    `UPDATE property.pool SET next_due_on = property.pool_next_due(id), updated_at = now()
      WHERE id = $1`, [id]);
}

/* =========================================================================
 *  7.86  EVERY POOL IN THE AREA
 * ====================================================================== */
export function swimmingPools(): LoaderDefinition {
  return {
    key: 'pools', module: 'poolfire', label: 'Swimming Pools', order: 7.86,
    table: 'property.pool',
    dependsOn: ['property'],
    chunkSize: 500,
    naturalKey: {
      field: 'poolNumber', label: 'Pool Number',
      describe: 'Your own reference for the pool, kept. Most councils number them against the property rather than separately, and either works: what matters is that re-loading a corrected file updates the same pools instead of adding a second register beside the first. Issued only where the column is blank.',
      sequence: 'POOL_NUMBER',
    },
    guidance: 'Every swimming pool, spa pool and swim spa in the area, as your register has them.\n\n'
      + 'THE CERTIFICATE EXPIRY DATE IS THE COLUMN THAT MATTERS MOST. Load the pools without it and every one of them falls due on the day you go live: the worklist opens with thousands of overdue rows and the team concludes the programme is broken rather than the data. With it, the programme picks up where the old one left off.\n\n'
      + 'WHAT THAT DATE IS NOT: a certificate. It comes across as a date and nothing else, deliberately, because minting a certificate of compliance out of a spreadsheet cell would have this register asserting that an officer stood at that gate and found it self-latching. It keeps the pool off the programme until it runs out, the sale check says plainly that the council does not hold the document, and the first real inspection replaces it for ever.\n\n'
      + 'THE STATE REGISTRATION NUMBER is worth bringing if your register has it, because a certificate of compliance cannot be issued for a pool that is not registered, and the report below counts the ones that are not.\n\n'
      + 'THE INSPECTIONS AND CERTIFICATES THEMSELVES ARE NOT LOADED. Keep the old system readable for the documents and inspect forward from here.\n\n'
      + 'THE CLASSES have to exist before this will load, and they are confirmed on the screen: a class decides which pools the council must visit and how often, and the two the Act requires are the two your own adopted programme has to be read against.',
    fields: [
      { code: 'poolNumber', label: 'Pool Number', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'propertyNumber', label: 'Property Number', aliases: ['assessmentNumber'],
        hint: 'The council property the pool is at, as loaded at step 1.5. Links the pool to the property file.' },
      { code: 'addressText', label: 'Address', aliases: ['address'],
        hint: 'Where it is. Required if there is no property number: a pool on a caravan park site is still a pool.' },
      { code: 'ownerName', label: 'Owner', aliases: ['owner', 'proprietor'],
        hint: 'Who the certificate is issued to and who a direction is given to.' },
      { code: 'customerNumber', label: 'Owner Customer Number',
        hint: 'Links the owner to the customer register, so they can be charged and can see the pool in the resident app.' },
      { code: 'stateRegisterRef', label: 'State Register Number', aliases: ['registrationNumber', 'spr'],
        hint: 'From the owner’s certificate of registration. A certificate of compliance cannot be issued without one.' },
      { code: 'registeredOn', label: 'Registered On', kind: 'date' },
      { code: 'poolKind', label: 'Kind', kind: 'lookup',
        hint: 'in_ground, above_ground, indoor, spa_pool, swim_spa, portable or other',
        accepts: async () => fixed(POOL_KINDS, 'the kinds of pool') },
      { code: 'barrierDetail', label: 'Barrier', aliases: ['fence', 'fencing'],
        hint: 'What the barrier is, in your own words. Free text: "boundary fence to the east plus a child-resistant door from the laundry" is the answer.' },
      { code: 'poolClassCode', label: 'Pool Class', kind: 'lookup', aliases: ['class', 'premisesClass'],
        hint: 'The class code, as set up on Pool & Fire Safety, then Pool Classes',
        accepts: (o) => REF.poolClasses(o.query) },
      { code: 'status', label: 'Status', kind: 'lookup',
        hint: 'active, filled_in, removed, not_a_pool or demolished. Blank is active.',
        accepts: async () => fixed(POOL_STATUSES, 'the states a pool can be in') },
      { code: 'ceasedOn', label: 'Filled In Or Removed On', kind: 'date',
        hint: 'Required if the status is anything but active, and only then. It is what the whole file’s retention runs from.' },
      { code: 'certificateExpiresOn', label: 'Certificate Expires', kind: 'date',
        aliases: ['certificateExpiry', 'complianceExpiry'],
        hint: 'READ THE GUIDANCE. What your old system recorded. It keeps the pool off the programme and is NOT a certificate.' },
      { code: 'lastInspectedOn', label: 'Last Inspected', kind: 'date',
        hint: 'Used only where there is no certificate expiry date. The pool falls due this many months later.' },
      { code: 'inspectionMonthsOverride', label: 'Own Frequency In Months', kind: 'number',
        hint: 'Overrides the class for this pool alone. Blank uses the class.' },
      { code: 'exemptionGrounds', label: 'Exemption Grounds',
        hint: 'Only where the council has already exempted this pool from the barrier requirements. Loading grounds also records the exemption.' },
      { code: 'exemptBy', label: 'Exemption Granted By',
        hint: 'Who granted it. Required if grounds are given: an exemption with nobody’s name on it is not one.' },
      { code: 'exemptionReviewOn', label: 'Exemption Review On', kind: 'date',
        hint: 'When the exemption is next to be looked at. An exempt pool stays on the register with a review date.' },
      { code: 'notes', label: 'Notes', hint: 'For officers. e.g. access through the side gate, dog on site' },
    ],
    sample: ['POOL-00412', 'P100482', '12 Dangar Street, Elizabeth Hills NSW 2765', 'A Nguyen', '',
      'SPR-2016-204488', '14/03/2016', 'in_ground',
      'Aluminium pool fence to three sides and the laundry wall to the fourth, one self-closing gate',
      'MULTI_DWELLING', 'active', '', '20/08/2027', '20/08/2024', '', '', '', '',
      'Access through the side gate'],

    prepare: async (ctx) => ({
      classes: await REF.poolClasses(viaClient(ctx)),
      properties: new Map<string, string>(),
      customers: new Map<string, string>(),
    }),

    async validate(ctx: LoaderContext, row: MappedRow, prep: PrepareResult) {
      const kind = oneOf(ctx.cell(row, 'poolKind'), POOL_KINDS, 'Kind', 'in_ground');
      const status = oneOf(ctx.cell(row, 'status'), POOL_STATUSES, 'Status', 'active');
      const ceased = dateCell(ctx, row, 'ceasedOn', 'Filled In Or Removed On');
      const expires = dateCell(ctx, row, 'certificateExpiresOn', 'Certificate Expires');
      const last = dateCell(ctx, row, 'lastInspectedOn', 'Last Inspected');
      const review = dateCell(ctx, row, 'exemptionReviewOn', 'Exemption Review On');

      const propertyId = await optionalRef(ctx, prep.properties,
        `SELECT id FROM property.property WHERE lower(property_number)=$1 LIMIT 1`,
        ctx.cell(row, 'propertyNumber'), 'property', 'Properties');
      const addressText = ctx.cell(row, 'addressText').trim() || null;
      const label = ctx.cell(row, 'poolNumber').trim() || addressText || 'this row';

      /* ---- THE FIRST REFUSAL: A POOL NOBODY CAN BE SENT TO. The database
         allows both to be null because a pool can be created at the counter
         before its address is resolved; a file of two thousand has no such
         excuse, and a pool with no address is one the programme will skip for
         ever. */
      if (!propertyId && !addressText) {
        throw new BadRequestException(
          `${label} has neither a property number nor an address, so nobody could be sent to inspect it. Give the `
          + 'council property number where the pool is at a rateable address, or write the address in the Address '
          + 'column: a pool on a caravan park site or on land the council has not rated still needs one.');
      }

      /* ---- THE PAIR THE DATABASE WOULD ANSWER WITH ITS OWN NAME. */
      if (status !== 'active' && !ceased) {
        throw new BadRequestException(
          `${label} is marked ${status.replace('_', ' ')} with no date. That date is what the whole file's retention `
          + 'runs from, because unlike a food premises a pool genuinely ends, so a pool taken off the register '
          + 'without one would be kept for ever or destroyed early. Put the date in, or set the status to active.');
      }
      if (status === 'active' && ceased) {
        throw new BadRequestException(
          `${label} has a date in the "filled in or removed" column and a status of active, which says the pool both `
          + 'went and did not. Set the status, or clear the date.');
      }

      /* ---- THE EXEMPTION, WHICH IS A DECISION AND NEEDS A NAME ON IT. */
      const grounds = ctx.cell(row, 'exemptionGrounds').trim() || null;
      const exemptBy = ctx.cell(row, 'exemptBy').trim() || null;
      if (grounds && !exemptBy) {
        throw new BadRequestException(
          `${label} is being loaded with exemption grounds and nobody's name against them. An exemption says a pool `
          + 'may lawfully stay as it is, it is the record read after a drowning, and "exempt, granted by nobody" is '
          + 'not an answer anybody can give. Bring the name across, or leave the grounds out and record the '
          + 'exemption on the screen where a person has to sign for it.');
      }
      if (exemptBy && !grounds) {
        throw new BadRequestException(
          `${label} names somebody as having granted an exemption and gives no grounds. The grounds are the whole of `
          + 'the record: without them there is nothing to defend.');
      }
      if (grounds && !review) {
        throw new BadRequestException(
          `${label} is being loaded as exempt with no review date. An exempt pool stays on the register with a date `
          + 'to look at it again rather than dropping off it, because the circumstances that made a barrier '
          + 'unreasonable change and the pool does not. If your register has no review dates, pick one.');
      }
      if (grounds && status !== 'active') {
        throw new BadRequestException(
          `${label} is exempt and is also recorded as ${status.replace('_', ' ')}. A pool that has gone needs no `
          + 'exemption.');
      }

      /* ---- AND THE ONE THAT IS ABOUT A DATE IN THE WRONG DECADE. An expiry
         date a long way in the past is usually a genuine lapse, which is the
         thing this register exists to find, so it is NOT refused. An expiry a
         long way in the FUTURE is a date nothing in the Act could produce and is
         almost always a day-month swap. */
      if (expires) {
        const [{ far }] = (await ctx.c.query(
          `SELECT ($1::date > current_date + interval '10 years') AS far`, [expires])).rows;
        if (far) {
          throw new BadRequestException(
            `${label} has a certificate expiring on ${expires}, which is more than ten years away. No certificate of `
            + 'compliance runs that long, so this is almost certainly the file’s dates being read as day-month '
            + 'when they are month-day. Check the column before loading, because a date like that would keep this '
            + 'pool off the programme for a decade.');
        }
      }
      if (expires && last) {
        const [{ wrong }] = (await ctx.c.query(`SELECT ($1::date < $2::date) AS wrong`, [expires, last])).rows;
        if (wrong) {
          throw new BadRequestException(
            `${label} has a certificate expiring on ${expires} and a last inspection on ${last}, which is after it. `
            + 'A certificate cannot have expired before the inspection that produced it, so one of the two columns '
            + 'is the wrong way round.');
        }
      }

      const months = numberCell(ctx, row, 'inspectionMonthsOverride', 'Own Frequency In Months');
      if (months !== null && (months < 1 || months > 240)) {
        throw new BadRequestException(
          `${label} has its own frequency of ${months} months. A frequency is between 1 month and 20 years; leave `
          + 'the column blank to use the class.');
      }

      /* A class named in the file that does not exist is REFUSED rather than
         created: a class invented from a CSV heading has no frequency behind it
         and no provision, so a pool in it would never become due and would
         count toward no figure in the annual report. */
      const classRaw = ctx.cell(row, 'poolClassCode').trim();
      let poolClassId: string | null = null;
      if (classRaw) {
        const hit = prep.classes.byKey.get(classRaw.toLowerCase());
        if (!hit) {
          throw new BadRequestException(
            `"${classRaw}" is not one of this council's pool classes. The classes are set up on Pool & Fire Safety, `
            + 'then Pool Classes, and each one carries how often a pool in it is inspected and the provision the '
            + 'council’s adopted programme relies on, which is why this file cannot create one. The classes that '
            + `exist are: ${[...prep.classes.byKey.keys()].join(', ') || 'none yet'}.`);
        }
        poolClassId = hit;
      }

      return {
        line: row.line,
        naturalKey: (ctx.cell(row, 'poolNumber').trim() || `line:${row.line}`).toLowerCase(),
        data: {
          supplied: ctx.cell(row, 'poolNumber').trim(),
          kind, status, ceased, expires, last, review, grounds, exemptBy,
          propertyId, addressText, poolClassId, months,
          ownerName: ctx.cell(row, 'ownerName').trim() || null,
          stateRegisterRef: ctx.cell(row, 'stateRegisterRef').trim() || null,
          registeredOn: dateCell(ctx, row, 'registeredOn', 'Registered On'),
          barrierDetail: ctx.cell(row, 'barrierDetail') || null,
          notes: ctx.cell(row, 'notes') || null,
          customerId: await optionalRef(ctx, prep.customers,
            `SELECT id FROM property.customer WHERE lower(customer_number)=$1 LIMIT 1`,
            ctx.cell(row, 'customerNumber'), 'customer', 'Customers'),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, p.id FROM unnest($1::text[]) AS u(key)
           JOIN property.pool p ON lower(p.pool_number) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.pool
                SET property_id=COALESCE($2, property_id),
                    address_text=COALESCE($3, address_text),
                    customer_id=COALESCE($4, customer_id),
                    owner_name=COALESCE($5, owner_name),
                    state_register_ref=COALESCE($6, state_register_ref),
                    registered_on=COALESCE($7, registered_on),
                    pool_kind=$8,
                    barrier_detail=COALESCE($9, barrier_detail),
                    pool_class_id=COALESCE($10, pool_class_id),
                    status=$11, ceased_on=$12,
                    inspection_months_override=COALESCE($13, inspection_months_override),
                    legacy_certificate_expires_on=COALESCE($14, legacy_certificate_expires_on),
                    legacy_last_inspected_on=COALESCE($15, legacy_last_inspected_on),
                    notes=COALESCE($16, notes),
                    updated_at=now()
              WHERE id=$1`,
            [id, d.propertyId, d.addressText, d.customerId, d.ownerName, d.stateRegisterRef,
              d.registeredOn, d.kind, d.barrierDetail, d.poolClassId, d.status, d.ceased,
              d.months, d.expires, d.last, d.notes]);
          if (d.grounds) await applyExemption(ctx, id, d);
          await setDue(ctx, id);
          ctx.record('property.pool', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const number = d.supplied || await ctx.seq('POOL_NUMBER');
        if (d.supplied) ctx.claimSequence('POOL_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.pool
             (id, pool_number, property_id, address_text, customer_id, owner_name,
              state_register_ref, registered_on, pool_kind, barrier_detail, pool_class_id,
              status, ceased_on, inspection_months_override,
              legacy_certificate_expires_on, legacy_last_inspected_on, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [newId, number, d.propertyId, d.addressText, d.customerId, d.ownerName,
            d.stateRegisterRef, d.registeredOn, d.kind, d.barrierDetail, d.poolClassId,
            d.status, d.ceased, d.months, d.expires, d.last, d.notes]);
        if (d.grounds) await applyExemption(ctx, newId, d);
        await setDue(ctx, newId);
        ctx.record('property.pool', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE status = 'active')::int AS active,
                count(*) FILTER (WHERE status = 'active' AND exempt_at IS NOT NULL)::int AS exempt
           FROM property.pool`)).rows[0];
      const due = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.pool
          WHERE status = 'active' AND exempt_at IS NULL
            AND next_due_on IS NOT NULL AND next_due_on <= current_date + 14`)).rows[0].n;
      const unregistered = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.pool
          WHERE status = 'active' AND COALESCE(btrim(state_register_ref), '') = ''`)).rows[0].n;
      const noOwner = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.pool
          WHERE status = 'active' AND COALESCE(btrim(owner_name), '') = '' AND customer_id IS NULL`)).rows[0].n;
      const neverDue = (await ctx.c.query(
        `SELECT p.pool_number AS name FROM property.pool p
           LEFT JOIN property.pool_class pc ON pc.id = p.pool_class_id
          WHERE p.status = 'active' AND p.exempt_at IS NULL
            AND p.inspection_months_override IS NULL AND pc.inspection_months IS NULL
          ORDER BY p.pool_number LIMIT 5`)).rows.map((x: any) => x.name);
      const neverDueCount = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.pool p
           LEFT JOIN property.pool_class pc ON pc.id = p.pool_class_id
          WHERE p.status = 'active' AND p.exempt_at IS NULL
            AND p.inspection_months_override IS NULL AND pc.inspection_months IS NULL`)).rows[0].n;
      const legacy = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.pool
          WHERE status = 'active' AND legacy_certificate_expires_on IS NOT NULL`)).rows[0].n;

      const dueBudget = Math.max(20, Math.round(r.active * 0.4));
      const checks: LoaderCheck[] = [
        {
          key: 'pools', label: 'Swimming pools on the register',
          state: 'ok', count: r.n,
          detail: `${r.n} pool(s), ${r.active} of them still in the ground`
            + `${r.exempt ? `, ${r.exempt} exempt from the barrier requirements` : ''}`
            + `${legacy ? `, and ${legacy} carrying a certificate expiry date brought across from a previous system` : ''}`
            + '. The inspections and the certificates themselves are deliberately not loaded: a certificate of '
            + 'compliance says a child cannot get into that pool, and it can only follow somebody standing at the '
            + 'barrier and finding that they could not.',
        },
        {
          key: 'pools_due_now', label: 'Pools already due, or due within a fortnight',
          state: due > dueBudget ? 'warn' : 'ok',
          count: due,
          detail: due > dueBudget
            ? `${due} of ${r.active} pools are due now or inside the next fortnight, which is almost certainly the `
              + 'Certificate Expires column being empty rather than a real backlog: with no expiry date and no last '
              + 'inspection date, a pool is treated as never inspected and falls due immediately. Put the dates in '
              + 'and load the file again, which matches on the pool number and will correct them rather than adding '
              + 'a second register. Leaving it produces a worklist the team stops reading in the first week.'
            : `${due} pool(s) are due now or inside the next fortnight, which is a normal month's work rather than a `
              + 'register that fell due all at once.',
        },
        {
          key: 'pools_unregistered', label: 'Pools with no state registration number',
          state: unregistered ? 'warn' : 'ok',
          count: unregistered,
          detail: unregistered
            ? `${unregistered} pool(s) have no number from the NSW Swimming Pool Register. Registration is the `
              + 'OWNER’S duty and the council neither registers a pool nor reads that register, so a blank here '
              + 'may mean the owner has not registered or may mean nobody told the council the number. Either way it '
              + 'blocks the council’s own work: a certificate of compliance CANNOT be issued for a pool with no '
              + 'registration reference, so an officer can inspect one of these, find it perfect, and still not be '
              + 'able to certify it.'
            : 'Every pool carries a registration number from the state register.',
        },
        {
          key: 'pools_no_owner', label: 'Pools with nobody named on them',
          state: noOwner ? 'warn' : 'ok',
          count: noOwner,
          detail: noOwner
            ? `${noOwner} pool(s) have no owner named and no link to the customer register. A certificate of `
              + 'compliance is issued TO somebody and a direction about a barrier is given to somebody, so these '
              + 'will stop an officer at the point it matters most. The name alone is enough to start with; the '
              + 'customer number is what lets them be charged and lets them see the pool in the app.'
            : 'Every pool on the register has an owner named on it.',
        },
        {
          key: 'pools_never_due', label: 'Pools that will never become due',
          state: neverDueCount ? 'warn' : 'ok',
          count: neverDueCount,
          detail: neverDueCount
            ? `${neverDueCount} pool(s) are in no class, or in a class with no frequency set, so they will never come `
              + 'up on the worklist and will never be overdue either. Most of a pool programme genuinely is "on '
              + 'request or on complaint", so a large number here can be correct; what it must not be is an '
              + 'accident. Check the classes on Pool & Fire Safety, and give a pool its own frequency where the '
              + 'council has decided on one.'
            : 'Every pool will become due on its own frequency.',
          examples: neverDue,
        },
      ];
      return { checks };
    },
  };
}

/** Record a loaded exemption, through the same columns the screen writes.
 *  Separate so both the insert and the update path use it, and so the one rule
 *  about an exemption needing a name and grounds lives in one place. */
async function applyExemption(ctx: LoaderContext, id: string, d: any): Promise<void> {
  await ctx.c.query(
    `UPDATE property.pool
        SET exempt_at = COALESCE(exempt_at, now()),
            exempt_by_name = $2,
            exemption_grounds = $3,
            exemption_review_on = $4::date,
            updated_at = now()
      WHERE id = $1`, [id, d.exemptBy, d.grounds, d.review]);
}

/* =========================================================================
 *  7.87  EVERY BUILDING WITH A FIRE SAFETY SCHEDULE
 * ====================================================================== */
export function fireSafetyBuildings(): LoaderDefinition {
  return {
    key: 'fire_safety_buildings', module: 'poolfire', label: 'Fire Safety Buildings', order: 7.87,
    table: 'property.fire_safety_building',
    dependsOn: ['property'],
    naturalKey: {
      field: 'buildingNumber', label: 'Building Number',
      describe: 'Your own reference for the building on the fire safety register, kept. Re-loading a corrected file updates the same buildings rather than adding a second register. Issued only where the column is blank.',
      sequence: 'FIRE_BUILDING_NUMBER',
    },
    guidance: 'Every building in the area that owes the council an annual fire safety statement.\n\n'
      + 'THE DATE OF THE SCHEDULE IS THE COLUMN THAT DECIDES EVERYTHING. The due date is counted twelve months from the last ACCEPTED statement, and for a building that has never lodged one it is counted from the date of the SCHEDULE. So a building whose schedule is dated 2022 and which has never lodged shows as three years overdue, which is the truth; a building with no schedule date shows as newly due, which is usually not. Bring the date.\n\n'
      + 'THE STATEMENTS THEMSELVES ARE NOT LOADED, and that is deliberate. A statement carries an accredited practitioner’s assessment of each measure against the standard the schedule specifies, and three different people’s names: the owner who signed it, the practitioner who assessed, and the council officer who received it. A loaded statement would be a council certifying a building on evidence it has never seen. Where your register has the date of the last statement, enter that statement on the screen for the buildings that matter, one at a time.\n\n'
      + 'THE SCHEDULE’S MEASURES ARE A SEPARATE FILE, loaded after this one. A statement certifies each measure against the standard the schedule specifies, so a building with no measures keyed cannot have a statement accepted at all: the council can receive one and nothing else. That is the single most likely thing to be missed at go-live, and the report below counts it.\n\n'
      + 'THE MANAGING AGENT is worth bringing. At a strata building the agent is who actually lodges, the reminder goes to them, and the obligation is still the owner’s.',
    fields: [
      { code: 'buildingNumber', label: 'Building Number', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'name', label: 'Building Name', required: true, aliases: ['building'],
        hint: 'What it is called. An address alone does not distinguish three buildings on one site.' },
      { code: 'propertyNumber', label: 'Property Number', aliases: ['assessmentNumber'] },
      { code: 'addressText', label: 'Address', aliases: ['address'],
        hint: 'Required if there is no property number.' },
      { code: 'buildingClass', label: 'BCA Class', aliases: ['class'],
        hint: '2, 5, 6, 9b, 1b. Free text: the classes are the Building Code’s and the Code changes.' },
      { code: 'ownerName', label: 'Owner', aliases: ['owner'],
        hint: 'Whose obligation the statement is, and who a fire safety order is served on.' },
      { code: 'customerNumber', label: 'Owner Customer Number' },
      { code: 'managingAgent', label: 'Managing Agent', aliases: ['agent', 'strataManager'],
        hint: 'Who actually lodges. At a strata building this is almost never the owner.' },
      { code: 'agentEmail', label: 'Agent Email', hint: 'Where the reminder goes.' },
      { code: 'scheduleSource', label: 'Schedule Created By', kind: 'lookup',
        hint: 'development_consent, cdc, construction_certificate, fire_safety_order, undertaking or legacy',
        accepts: async () => fixed(SCHEDULE_SOURCES, 'the documents that create a fire safety schedule') },
      { code: 'scheduleReference', label: 'Schedule Reference', aliases: ['consentNumber', 'daNumber'],
        hint: 'The consent, certificate or order number the schedule came with.' },
      { code: 'scheduleDated', label: 'Schedule Dated', kind: 'date',
        hint: 'READ THE GUIDANCE. This decides whether a building that has never lodged is overdue.' },
      { code: 'status', label: 'Status', kind: 'lookup',
        hint: 'active, demolished, no_schedule or closed. Blank is active.',
        accepts: async () => fixed(BUILDING_STATUSES, 'the states a building can be in') },
      { code: 'ceasedOn', label: 'Ceased On', kind: 'date',
        hint: 'Required if the status is anything but active, and only then.' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['FSB-00118', 'The Beardy Street Arcade', 'P100482',
      '98 Beardy Street, Armidale NSW 2350', '6', 'Beardy Street Arcade Pty Ltd', '',
      'Armidale Strata Management', 'fire@example.com', 'development_consent', 'DA-2019-0094',
      '16/09/2019', 'active', '', ''],

    prepare: async () => ({
      properties: new Map<string, string>(),
      customers: new Map<string, string>(),
    }),

    async validate(ctx: LoaderContext, row: MappedRow, prep: PrepareResult) {
      const name = ctx.cell(row, 'name').trim();
      if (!name) {
        throw new BadRequestException(
          'Building Name is required. It is what an officer, a strata manager and a practitioner all use to find the '
          + 'building, and an address alone does not distinguish three buildings on one site.');
      }
      const source = oneOf(ctx.cell(row, 'scheduleSource'), SCHEDULE_SOURCES,
        'Schedule Created By', 'development_consent');
      const status = oneOf(ctx.cell(row, 'status'), BUILDING_STATUSES, 'Status', 'active');
      const ceased = dateCell(ctx, row, 'ceasedOn', 'Ceased On');
      const dated = dateCell(ctx, row, 'scheduleDated', 'Schedule Dated');

      const propertyId = await optionalRef(ctx, prep.properties,
        `SELECT id FROM property.property WHERE lower(property_number)=$1 LIMIT 1`,
        ctx.cell(row, 'propertyNumber'), 'property', 'Properties');
      const addressText = ctx.cell(row, 'addressText').trim() || null;
      if (!propertyId && !addressText) {
        throw new BadRequestException(
          `"${name}" has neither a property number nor an address. A fire safety statement is about a building at a `
          + 'place, and a building nobody can find is one no reminder reaches.');
      }
      if (status !== 'active' && !ceased) {
        throw new BadRequestException(
          `"${name}" is marked ${status.replace(/_/g, ' ')} with no date. The whole file is disposed of from it, and `
          + 'on this register that date is the one retention question with no obvious answer: the chain of '
          + 'statements is the evidence a building has been maintained continuously since it was built, so it is '
          + 'kept until the building no longer has a schedule rather than seven years after each statement.');
      }
      if (status === 'active' && ceased) {
        throw new BadRequestException(
          `"${name}" has a ceased date and a status of active, which says the building both went and did not.`);
      }
      if (dated) {
        const [{ future }] = (await ctx.c.query(
          `SELECT ($1::date > current_date) AS future`, [dated])).rows;
        if (future) {
          throw new BadRequestException(
            `"${name}" has a schedule dated ${dated}, which has not happened yet. A schedule comes into existence `
            + 'with the consent, certificate or order that created it, so a future date is almost always the '
            + 'file’s dates being read as day-month when they are month-day. It matters here more than usual: '
            + 'the date decides whether this building is already overdue.');
        }
      }

      return {
        line: row.line,
        naturalKey: (ctx.cell(row, 'buildingNumber').trim() || `line:${row.line}`).toLowerCase(),
        data: {
          supplied: ctx.cell(row, 'buildingNumber').trim(),
          name, source, status, ceased, dated, propertyId, addressText,
          buildingClass: ctx.cell(row, 'buildingClass').trim() || null,
          ownerName: ctx.cell(row, 'ownerName').trim() || null,
          managingAgent: ctx.cell(row, 'managingAgent').trim() || null,
          agentEmail: ctx.cell(row, 'agentEmail').trim() || null,
          scheduleReference: ctx.cell(row, 'scheduleReference').trim() || null,
          notes: ctx.cell(row, 'notes') || null,
          customerId: await optionalRef(ctx, prep.customers,
            `SELECT id FROM property.customer WHERE lower(customer_number)=$1 LIMIT 1`,
            ctx.cell(row, 'customerNumber'), 'customer', 'Customers'),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, b.id FROM unnest($1::text[]) AS u(key)
           JOIN property.fire_safety_building b ON lower(b.building_number) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.fire_safety_building
                SET name=$2, property_id=COALESCE($3, property_id),
                    address_text=COALESCE($4, address_text),
                    customer_id=COALESCE($5, customer_id),
                    owner_name=COALESCE($6, owner_name),
                    managing_agent=COALESCE($7, managing_agent),
                    agent_email=COALESCE($8, agent_email),
                    building_class=COALESCE($9, building_class),
                    schedule_source=$10,
                    schedule_reference=COALESCE($11, schedule_reference),
                    schedule_dated=COALESCE($12, schedule_dated),
                    status=$13, ceased_on=$14,
                    notes=COALESCE($15, notes), updated_at=now()
              WHERE id=$1`,
            [id, d.name, d.propertyId, d.addressText, d.customerId, d.ownerName, d.managingAgent,
              d.agentEmail, d.buildingClass, d.source, d.scheduleReference, d.dated,
              d.status, d.ceased, d.notes]);
          await ctx.c.query(
            `UPDATE property.fire_safety_building
                SET statement_due_on = property.fire_safety_next_due(id) WHERE id = $1`, [id]);
          ctx.record('property.fire_safety_building', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const number = d.supplied || await ctx.seq('FIRE_BUILDING_NUMBER');
        if (d.supplied) ctx.claimSequence('FIRE_BUILDING_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.fire_safety_building
             (id, building_number, name, property_id, address_text, customer_id, owner_name,
              managing_agent, agent_email, building_class, schedule_source, schedule_reference,
              schedule_dated, status, ceased_on, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [newId, number, d.name, d.propertyId, d.addressText, d.customerId, d.ownerName,
            d.managingAgent, d.agentEmail, d.buildingClass, d.source, d.scheduleReference,
            d.dated, d.status, d.ceased, d.notes]);
        await ctx.c.query(
          `UPDATE property.fire_safety_building
              SET statement_due_on = property.fire_safety_next_due(id) WHERE id = $1`, [newId]);
        ctx.record('property.fire_safety_building', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'active')::int AS active
           FROM property.fire_safety_building`)).rows[0];
      const noSchedule = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.fire_safety_building b
          WHERE b.status = 'active'
            AND NOT EXISTS (SELECT 1 FROM property.fire_safety_measure m WHERE m.building_id = b.id)`)).rows[0].n;
      const noDate = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.fire_safety_building
          WHERE status = 'active' AND schedule_dated IS NULL`)).rows[0].n;
      const overdue = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.fire_safety_building
          WHERE status = 'active' AND statement_due_on < current_date`)).rows[0].n;
      const noContact = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.fire_safety_building
          WHERE status = 'active' AND COALESCE(btrim(owner_name), '') = ''
            AND COALESCE(btrim(managing_agent), '') = '' AND customer_id IS NULL`)).rows[0].n;

      const checks: LoaderCheck[] = [
        {
          key: 'fire_safety_buildings', label: 'Buildings on the fire safety register',
          state: 'ok', count: r.n,
          detail: `${r.n} building(s), ${r.active} of them still holding a schedule. The statements themselves are `
            + 'deliberately not loaded: a statement carries a practitioner’s assessment and three people’s '
            + 'names, and a loaded one would be the council certifying a building on evidence it has never seen.',
        },
        {
          key: 'fire_safety_schedules_keyed', label: 'Buildings with no schedule keyed',
          state: noSchedule ? 'warn' : 'ok',
          count: noSchedule,
          detail: noSchedule
            ? `${noSchedule} building(s) have no measures recorded, so NO STATEMENT FOR ANY OF THEM CAN BE ACCEPTED. `
              + 'A statement certifies that each measure performs to the standard the schedule specifies, and a '
              + 'building with no measures has nothing for one to be assessed against: the council can log what '
              + 'arrives and nothing more. Load Fire Safety Schedules next. This is the step most likely to be '
              + 'missed at go-live, because the buildings load easily and the schedules have to be read off the '
              + 'consent, the certificate or the order that created each one.'
            : 'Every building has its schedule keyed, so a statement for it can be assessed and accepted.',
        },
        {
          key: 'fire_safety_schedule_dates', label: 'Buildings with no schedule date',
          state: noDate ? 'warn' : 'ok',
          count: noDate,
          detail: noDate
            ? `${noDate} building(s) have no date against their schedule, so each one has been given a due date `
              + 'counted from today. For a building that has lodged statements for years that is simply wrong, and '
              + 'for one that has never lodged it hides the fact: a schedule dated 2022 with no statement against '
              + 'it should show as three years overdue, not as newly due. Bring the dates and load again, which '
              + 'matches on the building number.'
            : 'Every building has a date against its schedule, so the due dates mean something.',
        },
        {
          key: 'fire_safety_overdue', label: 'Buildings already overdue',
          state: 'ok', count: overdue,
          detail: `${overdue} building(s) are already past their statement date. THIS NUMBER IS USUALLY REAL. An `
            + 'overdue annual fire safety statement is the commonest building-compliance failure in the state, and a '
            + 'council that loads its register honestly and finds a third of it overdue has found the truth rather '
            + 'than a loading error. Check a handful against the old system, then start writing.',
        },
        {
          key: 'fire_safety_contact', label: 'Buildings with nobody to write to',
          state: noContact ? 'warn' : 'ok',
          count: noContact,
          detail: noContact
            ? `${noContact} building(s) have no owner, no managing agent and no customer record. The obligation to `
              + 'lodge is the owner’s and a fire safety order is served on a named person, so these are the '
              + 'buildings the council can neither remind nor enforce against. At a strata building the agent is who '
              + 'actually lodges, so the agent’s name and email are worth as much here as the owner’s.'
            : 'Every building has somebody the council can write to.',
        },
      ];
      return { checks };
    },
  };
}

/* =========================================================================
 *  7.88  THE MEASURES ON EACH SCHEDULE
 * ====================================================================== */
export function fireSafetyMeasures(): LoaderDefinition {
  return {
    key: 'fire_safety_measures', module: 'poolfire', label: 'Fire Safety Schedules', order: 7.88,
    table: 'property.fire_safety_measure',
    dependsOn: ['fire_safety_buildings'],
    chunkSize: 500,
    naturalKey: {
      field: 'buildingNumber', label: 'Building Number and Measure',
      describe: 'A measure is identified by the building it is on and the measure itself, because that is the pair a schedule is a list of. Re-loading the same file corrects the standard of performance against each measure rather than adding the schedule twice.',
    },
    guidance: 'The fire safety schedule for each building: one row per essential fire safety measure.\n\n'
      + 'BOTH COLUMNS ARE THE SCHEDULE. A statement certifies that each measure can perform to a standard NO LESS THAN the one the schedule specifies, so a measure with no standard beside it is half a schedule and a statement assessed against it is a statement assessed against nothing. "Fire hydrant system" is not a schedule row; "Fire hydrant system, AS 2419.1 at the flow and pressure in the consent" is.\n\n'
      + 'A CRITICAL MEASURE WITH AN INTERVAL SHORTER THAN A YEAR is what brings a SUPPLEMENTARY statement into existence. Put the months in the Supplementary Months column only where the schedule gives that measure a shorter interval: a building with one measure at six months owes two statements a year, and one of them covers one measure. A product that invented an interval would have the council chasing an owner for a document nobody has to give.\n\n'
      + 'WHERE THIS FILE COMES FROM: the development consent, the complying development certificate, the construction certificate or the fire safety order that created each schedule. It is the slowest part of loading this register and it is the part that makes it work, because until a building’s measures are keyed the council can receive a statement for it and cannot accept one.',
    fields: [
      { code: 'buildingNumber', label: 'Building Number', required: true, kind: 'lookup',
        hint: 'As loaded at step 7.87.',
        accepts: async (o) => lookupIndex(
          await o.query(`SELECT id, building_number AS code, name AS label
                           FROM property.fire_safety_building WHERE status = 'active'
                          ORDER BY building_number`),
          'the buildings loaded at step 7.87') },
      { code: 'measure', label: 'Measure', required: true,
        hint: 'As the schedule names it. "Automatic fire detection and alarm system".' },
      { code: 'standardOfPerformance', label: 'Standard Of Performance', required: true,
        hint: 'What it has to perform to. "AS 1670.1 as in force at the date of the consent."' },
      { code: 'isCritical', label: 'Critical Measure', kind: 'boolean', hint: 'Blank is no.' },
      { code: 'supplementaryMonths', label: 'Supplementary Months', kind: 'number',
        hint: '1 to 11, only where the schedule gives this measure an interval shorter than a year. Blank otherwise.' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number', hint: 'The order the schedule lists them in.' },
    ],
    sample: ['FSB-00118', 'Automatic fire detection and alarm system',
      'AS 1670.1 as in force at the date of the development consent', 'Y', '6', '10'],

    prepare: async (ctx) => ({
      buildings: await lookupIndex(
        await viaClient(ctx)(`SELECT id, building_number AS code, name AS label
                                FROM property.fire_safety_building ORDER BY building_number`),
        'the buildings loaded at step 7.87'),
    }),

    async validate(ctx: LoaderContext, row: MappedRow, prep: PrepareResult) {
      const key = ctx.cell(row, 'buildingNumber').trim();
      if (!key) throw new BadRequestException('Building Number is required: a measure belongs to one building’s schedule.');
      const buildingId = prep.buildings.byKey.get(key.toLowerCase());
      if (!buildingId) {
        throw new BadRequestException(
          `"${key}" is not a building on the fire safety register. Load Fire Safety Buildings first, at step 7.87: a `
          + 'schedule belongs to a building and a measure with no building is a row on nobody’s schedule.');
      }
      const measure = ctx.cell(row, 'measure').trim();
      const standard = ctx.cell(row, 'standardOfPerformance').trim();
      if (!measure) throw new BadRequestException('Measure is required. Name it as the schedule names it.');
      if (!standard) {
        throw new BadRequestException(
          `"${measure}" on ${key} has no standard of performance. A statement certifies that each measure can `
          + 'perform to a standard NO LESS THAN the one the schedule specifies, so a measure with no standard beside '
          + 'it is half a schedule and a statement assessed against it is a statement assessed against nothing. '
          + 'The standard is on the consent, the certificate or the order the schedule came with.');
      }
      const critical = boolCell(ctx, row, 'isCritical');
      const supp = numberCell(ctx, row, 'supplementaryMonths', 'Supplementary Months');
      if (supp !== null && (supp < 1 || supp > 11)) {
        throw new BadRequestException(
          `"${measure}" on ${key} has a supplementary interval of ${supp} months. A supplementary interval is `
          + 'SHORTER than a year, between 1 and 11: a measure assessed once a year is covered by the annual '
          + 'statement and needs no interval of its own. If the schedule says twelve months, leave this blank.');
      }
      if (supp !== null && !critical) {
        throw new BadRequestException(
          `"${measure}" on ${key} carries an interval shorter than a year and is not marked critical. An interval `
          + 'like that belongs to a CRITICAL measure: mark it, or leave the interval blank. A product that put one '
          + 'on an ordinary measure would have the council chasing an owner for a supplementary statement nobody '
          + 'has to give.');
      }
      return {
        line: row.line,
        naturalKey: `${key.toLowerCase()}|${measure.toLowerCase()}`,
        data: {
          buildingId, measure, standard, critical, supp,
          seq: numberCell(ctx, row, 'sortOrder', 'Sort Order'),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT lower(b.building_number) || '|' || lower(m.measure) AS k, m.id
           FROM property.fire_safety_measure m
           JOIN property.fire_safety_building b ON b.id = m.building_id
          WHERE lower(b.building_number) || '|' || lower(m.measure) = ANY($1::text[])`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.fire_safety_measure
                SET standard_of_performance=$2, is_critical=$3, supplementary_months=$4,
                    seq=COALESCE($5, seq), updated_at=now()
              WHERE id=$1`, [id, d.standard, d.critical, d.supp, d.seq]);
          ctx.record('property.fire_safety_measure', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.fire_safety_measure
             (id, building_id, measure, standard_of_performance, is_critical, supplementary_months, seq)
           VALUES ($1,$2,$3,$4,$5,$6, COALESCE($7, (SELECT COALESCE(max(seq), 0) + 10
                                                      FROM property.fire_safety_measure
                                                     WHERE building_id = $2)))`,
          [newId, d.buildingId, d.measure, d.standard, d.critical, d.supp, d.seq]);
        ctx.record('property.fire_safety_measure', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE is_critical)::int AS critical,
                count(*) FILTER (WHERE supplementary_months IS NOT NULL)::int AS supp,
                count(DISTINCT building_id)::int AS buildings
           FROM property.fire_safety_measure`)).rows[0];
      const stillNone = (await ctx.c.query(
        `SELECT b.name FROM property.fire_safety_building b
          WHERE b.status = 'active'
            AND NOT EXISTS (SELECT 1 FROM property.fire_safety_measure m WHERE m.building_id = b.id)
          ORDER BY b.name LIMIT 5`)).rows.map((x: any) => x.name);
      const stillNoneCount = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.fire_safety_building b
          WHERE b.status = 'active'
            AND NOT EXISTS (SELECT 1 FROM property.fire_safety_measure m WHERE m.building_id = b.id)`)).rows[0].n;
      const owingSupp = (await ctx.c.query(
        `SELECT count(DISTINCT building_id)::int AS n FROM property.fire_safety_measure
          WHERE supplementary_months IS NOT NULL`)).rows[0].n;

      const checks: LoaderCheck[] = [
        {
          key: 'fire_safety_measures', label: 'Measures on the schedules',
          state: 'ok', count: r.n,
          detail: `${r.n} measure(s) across ${r.buildings} building(s), ${r.critical} of them critical`
            + `${r.supp ? ` and ${r.supp} on an interval shorter than a year` : ''}`
            + '. Each one carries the standard of performance it has to meet, which is what every statement about '
            + 'that building is assessed against.',
        },
        {
          key: 'fire_safety_still_unkeyed', label: 'Buildings still with no schedule',
          state: stillNoneCount ? 'warn' : 'ok',
          count: stillNoneCount,
          detail: stillNoneCount
            ? `${stillNoneCount} building(s) on the register still have no measures, so no statement for them can be `
              + 'ACCEPTED: the council can log what arrives and nothing more. Each of those schedules has to be read '
              + 'off the consent, the certificate or the order that created it. Until then those buildings are a '
              + 'register that looks complete and signs nothing off.'
            : 'Every building on the register has its schedule keyed.',
          examples: stillNone,
        },
        {
          key: 'fire_safety_supplementary', label: 'Buildings that owe supplementary statements',
          state: 'ok', count: owingSupp,
          detail: owingSupp
            ? `${owingSupp} building(s) have at least one critical measure on an interval shorter than a year, so `
              + 'each of them owes SUPPLEMENTARY statements as well as the annual one. An annual statement does not '
              + 'stand in for them, and the worklist reports these buildings in a group of their own with the '
              + 'shortest interval on each.'
            : 'No measure carries an interval shorter than a year, so no building owes a supplementary statement. '
              + 'Worth a second look if your schedules include sprinkler or alarm systems, which commonly do.',
        },
      ];
      return { checks };
    },
  };
}

export function poolFireLoaders(): LoaderDefinition[] {
  return [swimmingPools(), fireSafetyBuildings(), fireSafetyMeasures()];
}
