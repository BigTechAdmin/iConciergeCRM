/* =============================================================================
 * loaders.health.ts — THE REGULATED PREMISES REGISTER.
 *
 * ---- WHY THERE IS A LOADER HERE AT ALL -------------------------------------
 *
 * setup-coverage.ts exists because a module with no loader used to look exactly
 * like a module that needs no file, and this is the clearest case in the product
 * of a module that needs one. A council of any size holds between two hundred
 * and a thousand regulated premises: every food shop, every hairdresser, every
 * skin penetration parlour, every public pool, every cooling tower, every
 * caravan park. It is the council's OWN register — unlike the companion animal
 * register, which belongs to the Office of Local Government and is a download
 * away from the people who own it — and it exists today as a spreadsheet or a
 * table in whatever product the environmental health team used before. Asking a
 * council to key four hundred food shops into a screen one at a time would be
 * asking for the fortnight nobody has in the fortnight before go-live.
 *
 * ---- WHAT IS DELIBERATELY NOT LOADED, AND THE ONE THING THAT IS ------------
 *
 * THE INSPECTION HISTORY IS NOT LOADED. An inspection asserts that a named
 * officer walked into a named kitchen on a named day and found a specific list
 * of things, that a score followed from that list, and that a report was handed
 * to a named person. A loaded inspection is all of that asserted on somebody
 * else's evidence, and the scores are the part that makes it worse than usual:
 * a score is DERIVED here, from findings with points against them, and a history
 * imported as totals would produce certificates in windows that this product
 * cannot explain and that no review could ever examine. What a council does at
 * cutover is keep the old system readable and inspect forward.
 *
 * THE ONE THING THAT IS LOADED FROM THAT HISTORY IS ITS LAST DATE, and it is
 * the single most important column in the file. A premises becomes due a number
 * of months after it was last inspected. Load four hundred premises with no last
 * inspection date and every one of them is due on the day the council goes live:
 * the worklist opens with four hundred overdue rows, the dashboard is red, and
 * the officers conclude within a week that the program is wrong rather than that
 * the data was. Load the date and the program picks up exactly where the old one
 * left off — this month's thirty, next month's twenty-five. One date per row
 * carries no assertion about what anybody found; it only says when somebody
 * last went.
 *
 * THE RATINGS ARE NOT LOADED either, for the same reason and one more: a
 * certificate in a shop window has no expiry date and stands until the next
 * rating, so a loaded rating is a rating this product would keep showing, and
 * keep publishing, with no inspection behind it that anybody could produce.
 *
 * ---- THE RISK CLASSES ARE REFERENCE DATA AND NOT A FILE --------------------
 *
 * Four of them ship, one deliberately without a frequency. A council changes the
 * months on a screen, which is four decisions made once, and the loader resolves
 * each premises against the codes rather than inventing classes from the file:
 * a class invented by a CSV heading is a class with no frequency behind it, and
 * a premises in it never becomes due at all.
 *
 *   7.85  Regulated Premises     property.premises
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ApplyOutcome, IndexQuery, LoaderCheck, LoaderContext, LoaderDefinition, LookupIndex,
  MappedRow, PrepareResult,
} from './loader.types';
import { dateCell, lookupIndex, numberCell, viaClient } from './loaders';
import { boolCell, oneOf, optionalRef } from './loaders.shared';

const PREMISES_KINDS = ['food_retail', 'food_temporary', 'mobile_food', 'food_home', 'skin_penetration',
  'hairdresser_beauty', 'public_pool', 'cooling_tower', 'mortuary', 'caravan_park',
  'boarding_house', 'other'] as const;
const PREMISES_STATUSES = ['active', 'not_trading', 'closed', 'seasonal'] as const;

const fixed = (values: readonly string[], source: string): LookupIndex =>
  lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);

const HEALTH_REF = {
  riskClasses: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.premises_risk_class
              WHERE is_active ORDER BY seq, code`),
    'the risk classes on Food & Health Inspections, then Risk Classes'),
};

/* ---- WHEN THIS PREMISES IS NEXT DUE, which is the whole reason the last
 * inspection date is in the file.
 *
 * Done in SQL, after the row exists, and through the SAME FUNCTION the rest of
 * the module uses: `property.premises_effective_months` decides the override /
 * class / no-cycle / unclassified question in one place (migration 0321 has the
 * reasoning), and this only has to say what the date is counted FROM. A copy of
 * the months rule here would be the copy that drifted, and the way it drifts is
 * a register that silently stops producing work.
 *
 * WHY THE FUNCTION CANNOT DO ALL OF IT. The last inspection date is in the file
 * and is deliberately NOT stored as an inspection, so nothing in the database
 * can see it. That is the one piece this has to supply.
 *
 * THREE CASES, in order: a date the old system worked out is kept as given; a
 * last inspection date gives that date plus the frequency; and a premises never
 * inspected is due from the day it opened, which is the same answer the module
 * gives a premises added at the counter. A closed premises and a premises in a
 * class with no cycle both get NULL, which is the function's own answer. */
async function setDue(ctx: LoaderContext, id: string, d: any): Promise<void> {
  await ctx.c.query(
    `UPDATE property.premises p
        SET next_due_on = CASE
              WHEN p.status = 'closed' THEN NULL
              WHEN property.premises_effective_months(p.id) IS NULL THEN NULL
              WHEN $2::date IS NOT NULL THEN $2::date
              WHEN $3::date IS NOT NULL
                THEN ($3::date + (property.premises_effective_months(p.id) * INTERVAL '1 month'))::date
              ELSE COALESCE(p.opened_on, current_date)
            END,
            updated_at = now()
      WHERE p.id = $1`, [id, d.due, d.last]);
}

/* =========================================================================
 *  7.85  THE PREMISES A COUNCIL HAS TO GO AND LOOK AT
 * ====================================================================== */
export function regulatedPremises(): LoaderDefinition {
  return {
    key: 'premises', module: 'health', label: 'Regulated Premises', order: 7.85,
    table: 'property.premises',
    dependsOn: ['property'],
    naturalKey: {
      field: 'premisesNumber', label: 'Premises Number',
      describe: 'Your own registration or premises number, kept. It is what an officer quotes on the phone and what is written on the inspection report, and a council that renumbered its whole food register at cutover would be a council whose old reports no longer match anything. Issued only where the column is blank.',
      sequence: 'PREMISES_NUMBER',
    },
    guidance: 'Every premises this council inspects: food shops, hairdressers and beauty salons, skin penetration premises, public pools and spas, cooling towers, mortuaries, caravan parks and boarding houses.\n\n'
      + 'LAST INSPECTED IS THE COLUMN THAT MATTERS MOST and it is the one most likely to be left out. A premises becomes due a number of months after it was last seen, so a file with no last inspection dates makes every premises in the register overdue on the day you go live: four hundred red rows, and a team that concludes the program is broken. With the dates, the program carries on from where the old one stopped.\n\n'
      + 'THE INSPECTIONS THEMSELVES ARE NOT LOADED, and that is deliberate. An inspection says an officer stood in a kitchen on a day and found a specific list of things, the score follows from that list, and the certificate in the window follows from the score. None of that can be imported honestly, so keep the old system readable for the history and inspect forward from here.\n\n'
      + 'THE RISK CLASS DECIDES THE FREQUENCY, and the classes are set up on the screen before this file loads: a council has four or five and each one carries a decision about how often rather than a value. A premises can override its class with its own months, which is what a new business or one with a history gets.\n\n'
      + 'ONE NUMBER IS WORTH CHECKING BEFORE YOU LOAD: whether the proprietor column is filled in. A premises with nobody named on it cannot be served an improvement notice and cannot be charged a re-inspection, and the report below counts them.',
    fields: [
      { code: 'premisesNumber', label: 'Premises Number', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'tradingName', label: 'Trading Name', required: true, aliases: ['name', 'businessName'],
        hint: 'What is over the door. It is how an officer finds the premises and how the register reads.' },
      { code: 'premisesKind', label: 'Kind', kind: 'lookup', aliases: ['type', 'category'],
        hint: 'food_retail, food_temporary, mobile_food, skin_penetration, hairdresser_beauty, public_pool, cooling_tower, mortuary, caravan_park, boarding_house or other',
        accepts: async () => fixed(PREMISES_KINDS, 'the kinds of regulated premises') },
      { code: 'propertyNumber', label: 'Property Number', aliases: ['assessmentNumber'],
        hint: 'The council property the premises occupies, as loaded at step 1.5. Links the premises to the property file.' },
      { code: 'addressText', label: 'Address', aliases: ['address', 'premisesAddress'],
        hint: 'Where it is, as the register has it. Required if there is no property number: a mobile food van has no property.' },
      { code: 'proprietorName', label: 'Proprietor', aliases: ['proprietor', 'licensee', 'operator'],
        hint: 'Who answers for the premises. This is who a notice is served on.' },
      { code: 'customerNumber', label: 'Proprietor Customer Number',
        hint: 'Links the proprietor to the customer register, so they can be charged a re-inspection and see the premises in the resident app.' },
      { code: 'abn', label: 'ABN' },
      { code: 'riskClassCode', label: 'Risk Class', kind: 'lookup', aliases: ['riskClass', 'priority'],
        hint: 'The class code, as set up on Food & Health Inspections, then Risk Classes',
        accepts: (o) => HEALTH_REF.riskClasses(o.query) },
      { code: 'status', label: 'Status', kind: 'lookup',
        hint: 'active, not_trading, closed or seasonal. Blank is active.',
        accepts: async () => fixed(PREMISES_STATUSES, 'the states a premises can be in') },
      { code: 'openedOn', label: 'Trading Since', kind: 'date' },
      { code: 'closedOn', label: 'Closed On', kind: 'date',
        hint: 'Required if the status is closed, and only then.' },
      { code: 'lastInspectedOn', label: 'Last Inspected', kind: 'date', aliases: ['lastInspection'],
        hint: 'When somebody last went. READ THE GUIDANCE: without this every premises is overdue on day one.' },
      { code: 'nextDueOn', label: 'Next Due', kind: 'date',
        hint: 'Only if your old system worked it out differently. Blank is worked out from Last Inspected and the frequency.' },
      { code: 'inRatingScheme', label: 'In The Rating Scheme', kind: 'boolean',
        hint: 'Whether this premises is scored and gets a certificate. Blank is no.' },
      { code: 'publishConsent', label: 'Agreed To Publication', kind: 'boolean',
        hint: 'Whether the proprietor has agreed the council may publish the rating. Blank is no, which is the only safe default.' },
      { code: 'inspectionMonthsOverride', label: 'Own Frequency In Months', kind: 'number',
        hint: 'Overrides the risk class for this premises alone. Blank uses the class.' },
      { code: 'notes', label: 'Notes', hint: 'For officers. e.g. access through the rear lane, dog on site' },
    ],
    sample: ['PR-00421', 'Dangar Street Charcoal Chicken', 'food_retail', 'P100482',
      '12 Dangar Street, Elizabeth Hills NSW 2765', 'A Nguyen', '', '34 567 890 123',
      'HIGH', 'active', '01/03/2017', '', '14/05/2026', '', 'Y', 'Y', '',
      'Access through the rear lane'],

    prepare: async (ctx) => ({
      riskClasses: await HEALTH_REF.riskClasses(viaClient(ctx)),
      properties: new Map<string, string>(),
      customers: new Map<string, string>(),
    }),

    async validate(ctx: LoaderContext, row: MappedRow, prep: PrepareResult) {
      const tradingName = ctx.cell(row, 'tradingName').trim();
      if (!tradingName) {
        throw new BadRequestException(
          'Trading Name is required. It is what is over the door, it is how an officer finds the premises on a list, and a register of unnamed premises cannot be worked from.');
      }
      const kind = oneOf(ctx.cell(row, 'premisesKind'), PREMISES_KINDS, 'Kind', 'food_retail');
      const status = oneOf(ctx.cell(row, 'status'), PREMISES_STATUSES, 'Status', 'active');
      const opened = dateCell(ctx, row, 'openedOn', 'Trading Since');
      const closed = dateCell(ctx, row, 'closedOn', 'Closed On');
      const last = dateCell(ctx, row, 'lastInspectedOn', 'Last Inspected');
      const due = dateCell(ctx, row, 'nextDueOn', 'Next Due');

      const propertyId = await optionalRef(ctx, prep.properties,
        `SELECT id FROM property.property WHERE lower(property_number)=$1 LIMIT 1`,
        ctx.cell(row, 'propertyNumber'), 'property', 'Properties');
      const addressText = ctx.cell(row, 'addressText').trim() || null;
      /* ---- THE FIRST REFUSAL: A PREMISES NOBODY CAN FIND -------------------
         An inspection program is a list of places an officer drives to, so a
         row with neither a property nor an address is a row that will sit on
         the worklist for ever being skipped. The database allows both to be
         null, deliberately, because a premises can be created at the counter
         before its address is resolved; a FILE of four hundred has no such
         excuse. */
      if (!propertyId && !addressText) {
        throw new BadRequestException(
          `"${tradingName}" has neither a property number nor an address, so nobody could be sent to inspect it. Give the council property number where the premises is at a rateable address, or write the address in the Address column — a mobile food van or a temporary stall has no property and needs the address.`);
      }

      /* ---- THE SECOND AND THIRD: THE TWO CONSTRAINTS THE DATABASE WOULD
         ANSWER WITH ITS OWN NAME. `(status='closed') = (closed_on IS NOT NULL)`
         and `status <> 'closed' OR publish_consent = false` are both real rules,
         and a load that hit either would stop on row 180 of 400 with a check
         constraint name in it. Said here, in a sentence, with the trading name
         so the operator can find the row in their own spreadsheet. */
      if (status === 'closed' && !closed) {
        throw new BadRequestException(
          `"${tradingName}" is marked closed with no closing date. The date is what the retention of the whole file runs from — seven years after a premises closes — so a closed premises without one would be kept for ever or destroyed early. Put the closing date in, or set the status to not_trading if the business has only stopped for a while.`);
      }
      if (status !== 'closed' && closed) {
        throw new BadRequestException(
          `"${tradingName}" has a closing date and a status of ${status}, which says the premises both closed and did not. If it has gone, set the status to closed; if it has only stopped trading for a season, clear the closing date and use not_trading or seasonal.`);
      }
      if (closed && opened && closed < opened) {
        throw new BadRequestException(
          `"${tradingName}" closed (${closed}) before it opened (${opened}). One of the two columns is the wrong way round, or the file's dates are being read as day-month when they are month-day.`);
      }
      const publishConsent = boolCell(ctx, row, 'publishConsent');
      if (publishConsent && status === 'closed') {
        throw new BadRequestException(
          `"${tradingName}" is closed and is marked as having agreed to publication. A council cannot publish a rating for a business that no longer trades: there is nothing for a resident to act on and the rating can no longer be corrected by an inspection. Clear the consent column for the closed rows.`);
      }

      const override = numberCell(ctx, row, 'inspectionMonthsOverride', 'Own Frequency In Months');
      if (override !== null && (override < 1 || override > 120)) {
        throw new BadRequestException(
          `"${tradingName}" has its own frequency of ${override} months. A frequency is between 1 month and 10 years; leave the column blank to use the risk class.`);
      }

      /* A risk class named in the file that does not exist is REFUSED rather
         than created, because a class invented from a CSV heading has no
         frequency behind it and a premises in it never becomes due. */
      const riskRaw = ctx.cell(row, 'riskClassCode').trim();
      let riskClassId: string | null = null;
      if (riskRaw) {
        const hit = prep.riskClasses.byKey.get(riskRaw.toLowerCase());
        if (!hit) {
          throw new BadRequestException(
            `"${riskRaw}" is not one of this council's risk classes. The classes are set up on Food & Health Inspections, then Risk Classes, and each one carries how many months apart a premises in it is inspected — which is a decision rather than a value, and is why this file cannot create one. The classes that exist are: ${[...prep.riskClasses.byKey.keys()].join(', ') || 'none yet'}.`);
        }
        riskClassId = hit;
      }

      return {
        line: row.line,
        naturalKey: (ctx.cell(row, 'premisesNumber').trim() || `line:${row.line}`).toLowerCase(),
        data: {
          supplied: ctx.cell(row, 'premisesNumber').trim(),
          tradingName, kind, status, opened, closed, last, due,
          propertyId, addressText, riskClassId, override, publishConsent,
          proprietorName: ctx.cell(row, 'proprietorName').trim() || null,
          abn: ctx.cell(row, 'abn').trim() || null,
          inRatingScheme: boolCell(ctx, row, 'inRatingScheme'),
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
           JOIN property.premises p ON lower(p.premises_number) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          /* COALESCE on everything optional, which is the rule every loader in
             this product follows for a re-run: a second pass over a corrected
             file fixes the column that was wrong and must not blank the three
             an officer has filled in on the screen since. */
          await ctx.c.query(
            `UPDATE property.premises
                SET trading_name=$2, premises_kind=$3, status=$4,
                    property_id=COALESCE($5, property_id),
                    address_text=COALESCE($6, address_text),
                    customer_id=COALESCE($7, customer_id),
                    proprietor_name=COALESCE($8, proprietor_name),
                    abn=COALESCE($9, abn),
                    risk_class_id=COALESCE($10, risk_class_id),
                    opened_on=COALESCE($11, opened_on),
                    closed_on=$12,
                    in_rating_scheme=$13,
                    publish_consent=$14,
                    inspection_months_override=COALESCE($15, inspection_months_override),
                    notes=COALESCE($16, notes),
                    updated_at=now()
              WHERE id=$1`,
            [id, d.tradingName, d.kind, d.status, d.propertyId, d.addressText, d.customerId,
              d.proprietorName, d.abn, d.riskClassId, d.opened, d.closed, d.inRatingScheme,
              d.publishConsent, d.override, d.notes]);
          await setDue(ctx, id, d);
          ctx.record('property.premises', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const number = d.supplied || await ctx.seq('PREMISES_NUMBER');
        if (d.supplied) ctx.claimSequence('PREMISES_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.premises
             (id, premises_number, trading_name, premises_kind, property_id, address_text,
              customer_id, proprietor_name, abn, risk_class_id, status, opened_on, closed_on,
              in_rating_scheme, publish_consent, inspection_months_override, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [newId, number, d.tradingName, d.kind, d.propertyId, d.addressText, d.customerId,
            d.proprietorName, d.abn, d.riskClassId, d.status, d.opened, d.closed,
            d.inRatingScheme, d.publishConsent, d.override, d.notes]);
        await setDue(ctx, newId, d);
        ctx.record('property.premises', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE status <> 'closed')::int AS open,
                count(*) FILTER (WHERE in_rating_scheme)::int AS scored,
                count(*) FILTER (WHERE in_rating_scheme AND publish_consent)::int AS publishable
           FROM property.premises`)).rows[0];

      /* ---- THE CHECK THIS LOADER WAS WRITTEN FOR -------------------------
         Premises already due, or due inside the next fortnight, on a register
         that has only just been loaded. A handful is a normal backlog. Four
         hundred is a file with no last inspection dates in it, and the number
         itself is the diagnosis. */
      const dueNow = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.premises
          WHERE status <> 'closed' AND next_due_on IS NOT NULL
            AND next_due_on <= current_date + 14`)).rows[0].n;

      /* Premises that will NEVER become due: no override, and a class with no
         frequency or no class at all. One class ships without a frequency on
         purpose, so a few of these are right; a register mostly in that state
         is a program that produces no work. The same question the readiness
         check on the Modules screen asks, asked here while the operator still
         has the file open. */
      const neverDue = (await ctx.c.query(
        `SELECT p.trading_name AS name FROM property.premises p
           LEFT JOIN property.premises_risk_class rc ON rc.id = p.risk_class_id
          WHERE p.status <> 'closed'
            AND p.inspection_months_override IS NULL
            AND rc.inspection_months IS NULL
          ORDER BY p.trading_name LIMIT 5`)).rows.map((x: any) => x.name);
      const neverDueCount = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.premises p
           LEFT JOIN property.premises_risk_class rc ON rc.id = p.risk_class_id
          WHERE p.status <> 'closed'
            AND p.inspection_months_override IS NULL
            AND rc.inspection_months IS NULL`)).rows[0].n;

      /* Premises nobody is named on. Not a refusal, because a council genuinely
         may not know who has taken over a shop, and loading the premises is
         still better than not loading it. It IS the number to read before the
         first improvement notice. */
      const noProprietor = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.premises
          WHERE status <> 'closed'
            AND COALESCE(btrim(proprietor_name), '') = '' AND customer_id IS NULL`)).rows[0].n;

      const checks: LoaderCheck[] = [
        {
          key: 'premises', label: 'Regulated premises on the register',
          state: 'ok', count: r.n,
          detail: `${r.n} premises, ${r.open} of them still trading, ${r.scored} in the rating scheme`
            + `${r.publishable ? ` and ${r.publishable} whose proprietor has agreed to publication` : ''}`
            + '. The inspections and the scores are deliberately not loaded: a score is derived from findings, and an imported total would put a certificate in a window that this product could not explain.',
        },
        {
          key: 'premises_due_now', label: 'Premises already due, or due within a fortnight',
          state: dueNow > Math.max(20, Math.round(r.open * 0.4)) ? 'warn' : 'ok',
          count: dueNow,
          detail: dueNow > Math.max(20, Math.round(r.open * 0.4))
            ? `${dueNow} of ${r.open} trading premises are due now or inside the next fortnight, which is almost certainly the Last Inspected column being empty rather than a real backlog: with no last inspection date, a premises is treated as never inspected and falls due immediately. Put the dates in and load the file again — it matches on the premises number and will correct the dates rather than adding a second register. Leaving it produces a worklist the team stops reading in the first week.`
            : `${dueNow} premises are due now or inside the next fortnight, which is a normal month's work rather than a register that fell due all at once.`,
        },
        {
          key: 'premises_never_due', label: 'Premises that will never become due',
          state: neverDueCount ? 'warn' : 'ok',
          count: neverDueCount,
          detail: neverDueCount
            ? `${neverDueCount} trading premises ${neverDueCount === 1 ? 'is' : 'are'} in no risk class, or in a class with no frequency set, so ${neverDueCount === 1 ? 'it' : 'they'} will never come up on the worklist and will never be overdue. One class ships without a frequency on purpose, for the premises a council looks at on request, so a few of these may be right. Set the months on Risk Classes, or give the premises its own frequency.`
            : 'Every trading premises will become due on its own frequency.',
          examples: neverDue,
        },
        {
          key: 'premises_no_proprietor', label: 'Trading premises with nobody named on them',
          state: noProprietor ? 'warn' : 'ok',
          count: noProprietor,
          detail: noProprietor
            ? `${noProprietor} trading premises ${noProprietor === 1 ? 'has' : 'have'} no proprietor named and no link to the customer register. The premises can still be inspected, but an improvement notice has to be given to somebody and a re-inspection fee has to be charged to somebody, so ${noProprietor === 1 ? 'this one' : 'these'} will stop an officer at the point it matters most. The name alone is enough to start with; the customer number is what lets them be charged and lets them see the premises in the app.`
            : 'Every trading premises has a proprietor named on it.',
        },
      ];
      return { checks };
    },
  };
}

export function healthLoaders(): LoaderDefinition[] {
  return [regulatedPremises()];
}
