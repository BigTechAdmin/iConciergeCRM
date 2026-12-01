/* =============================================================================
 * CONTRACT MANAGEMENT, AT CUTOVER.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * Contract management was built on 19 October and the wizard could not load a
 * row of it. A council holding two hundred live contracts, four hundred
 * variations against them and a filing cabinet of contractor insurance
 * certificates was invited to key them on a screen.
 *
 * The certificates are the part that makes this non-negotiable. The whole point
 * of the compliance register is that MISSING is computable: a contractor who
 * has never supplied a public liability certificate has nothing expired, so a
 * report over the documents held shows them as perfectly in order. "Missing"
 * only means anything once the documents that DO exist are in, which means
 * loading them. A council that starts with an empty compliance register is told
 * that every one of its contractors is non-compliant, learns within a week that
 * the warning is always wrong, and stops reading it.
 *
 * ---- WHAT IS HERE -----------------------------------------------------------
 *
 *   6.80  contracts               property.procurement_contract
 *   6.81  contract_variations     property.contract_variation      needs contracts
 *   6.82  contractor_compliance   property.contractor_compliance_doc  needs creditors
 *
 * ---- THE DECISION THAT SHAPES THE WHOLE FILE -------------------------------
 *
 * A CONTRACT LOADS AT THE VALUE IT WAS AWARDED AT, AND NOTHING ELSE.
 *
 * `procurement_contract.current_value` is not a column a person fills in. It is
 * a calculation — the award value plus the sum of the APPROVED variations —
 * maintained by `property.contract_recalc_value()` on the variation table and
 * seeded by `property.contract_seed_current_value()` on the contract itself.
 * That is the design of the module: a contract that has grown by $380,000 can
 * say which variations it grew by and who approved each one.
 *
 * A loader that wrote the council's revised figure straight into `value` would
 * destroy exactly that. The contract would show the right total on the day of
 * go-live and would never again be able to explain it: the award value would be
 * gone, the variations would add on top of a figure that already contained them,
 * and the first approved variation after cutover would double-count itself.
 *
 * So the file's revised value is loaded as a CHECK and not as the value. It is
 * kept on the migration ledger as a fact, and the variations load reports on
 * whether the variations brought the contract back to it. A difference is then
 * a sentence an operator can act on — a variation that was not extracted, or
 * one still sitting unapproved — rather than a number nobody can question.
 *
 * ---- AND THE REFUSALS WORTH KNOWING ABOUT ----------------------------------
 *
 * A CONTRACT THAT IS LIVE AND ABANDONED AT ONCE is refused. `status` is what
 * the registers and the expiry report read; `procurement_status` is where the
 * contract is in its own lifecycle. A row saying active and abandoned together
 * appears on the live list and on the abandoned list, and the two screens then
 * disagree about the same contract for ever.
 *
 * A DEFECTS DATE BEFORE PRACTICAL COMPLETION is refused. The defects liability
 * period runs FROM practical completion, so a date before it means the retention
 * is releasable before the work was finished, which is money out the door.
 *
 * A COST VARIATION THAT CHANGES NO MONEY is refused, and so is a time variation
 * that changes no time. `Number('')` is 0 and 0 is a perfectly valid value
 * change, so a blank column in a four-hundred-row variation file would load four
 * hundred variations that explain nothing and move nothing. This is a presence
 * check on the column, not a range check on the number.
 *
 * A CERTIFICATE WITH NO EXPIRY DATE is refused in the same words the screen
 * uses, because it is the same decision: without an expiry the product cannot
 * tell a council the cover has lapsed, which is the only reason to hold the
 * record at all.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ApplyOutcome, IndexQuery, LoaderCheck, LoaderContext, LoaderDefinition, LookupIndex,
  MappedRow, PrepareResult,
} from './loader.types';
import { dateCell, lookupIndex, moneyCell, numberCell, resolveLookup, viaClient } from './loaders';
import { boolCell, oneOf, optionalRef, resolveRef } from './loaders.shared';

/** What `status` means to the registers, the expiry report and the GIPA list. */
const CONTRACT_STATES = ['active', 'completed', 'closed', 'cancelled', 'draft'] as const;
/** Where the contract is in its own lifecycle. Constrained by the register. */
const PROCUREMENT_STATES = [
  'draft', 'planning', 'out_to_market', 'evaluating', 'awarded', 'executed',
  'in_delivery', 'practical_completion', 'closed', 'abandoned',
] as const;
const VARIATION_KINDS = ['scope', 'cost', 'time', 'milestone', 'omission', 'other'] as const;
const VARIATION_STATES = ['draft', 'submitted', 'approved', 'declined', 'withdrawn'] as const;

/**
 * The GIPA threshold. A contract at or above it belongs on the government
 * contracts register under s.27 of the Government Information (Public Access)
 * Act 2009, and whether a contract is publishable is therefore not a styling
 * choice. It is a warning and not a refusal because the Act has exclusions a
 * spreadsheet cannot express, and because a cutover must not be stranded by one.
 */
const GIPA_THRESHOLD = 150000;

/** How far a contract may grow by variation before an auditor asks about it. */
const GROWTH_WARN_PERCENT = 20;

const contractTypes = async (q: IndexQuery): Promise<LookupIndex> =>
  lookupIndex(await q(
    `SELECT id, code, name AS label FROM property.contract_type
      WHERE is_active ORDER BY sort_order, code`),
  'the contract type register (Contracts, Configuration)');

const complianceRequirements = async (q: IndexQuery): Promise<LookupIndex> =>
  lookupIndex(await q(
    `SELECT id, code, name AS label FROM property.compliance_requirement
      WHERE is_active ORDER BY sort_order, code`),
  'the council\'s own compliance requirement list (Contracts, Configuration)');

export function contractLoaders(): LoaderDefinition[] {
  return [contracts(), contractVariations(), contractorCompliance()];
}

/* ---- 6.80  The contracts themselves -------------------------------------- */
function contracts(): LoaderDefinition {
  return {
    key: 'contracts', module: 'contracts', label: 'Contracts', order: 6.8,
    table: 'property.procurement_contract',
    naturalKey: {
      field: 'contractNumber', label: 'Contract Number',
      describe: 'Your own contract number, kept. It is on the executed deed, on every progress claim and in the council\'s minutes, so a minted one is a contract nobody can find.',
      sequence: 'CONTRACT_NUMBER',
    },
    guidance: 'Every contract the council holds: the live ones first, and the recently closed ones if you want the history.\n\n'
      + 'LOAD THE VALUE THE CONTRACT WAS AWARDED AT, not what it has grown to. The current value in this product is a CALCULATION — the award value plus the approved variations — so a revised figure loaded as the award value would be counted twice the first time somebody approves a variation after go-live, and the contract would never be able to say what it was awarded at.\n\n'
      + 'If your extract carries only the revised figure, put it in the Revised Value column as well. Nothing is written from that column: it is kept as a check, and the variations load reports whether the variations you load bring the contract back to it.\n\n'
      + 'THE CONTRACTOR SHOULD BE A CREDITOR. Give the creditor number and the contract links to the supplier the council actually pays, which is what makes the compliance check and the committed-spend figure work. A name on its own loads, and is reported as a contract that cannot be paid or compliance-checked.\n\n'
      + 'MARK THE PUBLISHABLE ONES. A contract of $150,000 or more belongs on the government contracts register under the GIPA Act, and the load reports the ones at or above that figure that are not marked.',
    fields: [
      { code: 'contractNumber', label: 'Contract Number', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'title', label: 'Title', required: true },
      { code: 'typeCode', label: 'Contract Type', kind: 'lookup', aliases: ['type'],
        hint: 'Must already be set up in Contracts, Configuration',
        accepts: (o) => contractTypes(o.query) },
      { code: 'category', label: 'Category', hint: 'Construction, services, goods, consultancy' },
      { code: 'contractorNumber', label: 'Contractor Creditor Number', aliases: ['creditorNumber', 'supplierNumber'],
        hint: 'The creditor number of the contractor. Load Creditors first.' },
      { code: 'contractorName', label: 'Contractor Name' },
      { code: 'value', label: 'Awarded Value', kind: 'money', aliases: ['contractValue', 'awardValue'],
        hint: 'What it was AWARDED at, before any variation' },
      { code: 'revisedValue', label: 'Revised Value (as a check)', kind: 'money', aliases: ['currentValue'],
        hint: 'Nothing is written from this. It is kept as a check for the variations load.' },
      { code: 'estimatedValue', label: 'Estimated Value', kind: 'money' },
      { code: 'awardedDate', label: 'Awarded', kind: 'date' },
      { code: 'startDate', label: 'Start Date', kind: 'date' },
      { code: 'endDate', label: 'End Date', kind: 'date', aliases: ['expiryDate'] },
      { code: 'noticeDays', label: 'Notice Days', kind: 'number',
        hint: 'How long before the end date the council has to give notice' },
      { code: 'status', label: 'Status', kind: 'lookup', hint: 'active, completed, closed, cancelled or draft',
        accepts: async () => fixed(CONTRACT_STATES, 'the states a contract is reported under') },
      { code: 'procurementStatus', label: 'Procurement Stage', kind: 'lookup',
        hint: 'Where the contract is in its own lifecycle',
        accepts: async () => fixed(PROCUREMENT_STATES, 'the stages of the procurement lifecycle') },
      { code: 'practicalCompletionDate', label: 'Practical Completion', kind: 'date' },
      { code: 'defectsUntil', label: 'Defects Liability Until', kind: 'date' },
      { code: 'finalCompletionDate', label: 'Final Completion', kind: 'date' },
      { code: 'gipaPublishable', label: 'On the GIPA Contracts Register', kind: 'boolean',
        aliases: ['publishable', 'gipa'] },
      { code: 'ownerName', label: 'Contract Manager', aliases: ['owner', 'superintendent'] },
      { code: 'ownerEmail', label: 'Contract Manager Email' },
      { code: 'jobNumber', label: 'Job Number', hint: 'Where the work is costed, if it is a works contract' },
      { code: 'projectCode', label: 'Project Code' },
      { code: 'description', label: 'Description' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['C-2024-118', 'Elizabeth Hills Road reconstruction, stage 2', 'CONST', 'construction',
      'CR-00412', 'Hunter Civil Pty Ltd', '2480000', '2860000', '2500000', '14/03/2024', '01/04/2024',
      '30/06/2026', '90', 'active', 'in_delivery', '', '', '', 'Y', 'Dana Whitfield',
      'dana.whitfield@example.nsw.gov.au', 'J-00241', 'RR-118', '', ''],

    prepare: async (ctx: LoaderContext) => ({
      types: await contractTypes(viaClient(ctx)),
      creditors: new Map<string, string>(),
      jobs: new Map<string, string>(),
    }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const title = ctx.cell(row, 'title');
      if (!title) throw new BadRequestException('Title is required: it is what the contract is called on every list in the product.');

      const start = dateCell(ctx, row, 'startDate', 'Start Date');
      const end = dateCell(ctx, row, 'endDate', 'End Date');
      if (start && end && end < start) {
        throw new BadRequestException(
          `This contract ends (${end}) before it starts (${start}). One of the two columns is the wrong way round, or the file's date format on the mapping screen is reading them as day-month when they are month-day.`);
      }

      const value = moneyCell(ctx, row, 'value', 'Awarded Value');
      if (value !== null && value < 0) {
        throw new BadRequestException(
          'A contract cannot be awarded at a negative value. A credit or an omission is a VARIATION against the contract, which is the next file, and loading it as the award value would hide it.');
      }

      const status = oneOf(ctx.cell(row, 'status'), CONTRACT_STATES, 'Status', 'active');
      const stage = oneOf(ctx.cell(row, 'procurementStatus'), PROCUREMENT_STATES, 'Procurement Stage',
        status === 'active' ? 'in_delivery'
          : status === 'draft' ? 'draft'
            : status === 'cancelled' ? 'abandoned' : 'closed');
      /* LIVE AND ABANDONED AT ONCE. The two columns answer different questions
         and a council's extract often has only one of them, which is why the
         default above is derived from the other. A row that supplies BOTH and
         contradicts itself appears on the live list and the abandoned list. */
      if (status === 'active' && (stage === 'abandoned' || stage === 'closed')) {
        throw new BadRequestException(
          `This contract is marked active and its procurement stage is "${stage}". It would appear on the live contracts list and on the finished one at the same time, and the two screens would disagree about it for ever. Set the status to completed or closed, or set the stage to where the contract really is.`);
      }

      const practical = dateCell(ctx, row, 'practicalCompletionDate', 'Practical Completion');
      const defects = dateCell(ctx, row, 'defectsUntil', 'Defects Liability Until');
      /* THE DEFECTS PERIOD RUNS FROM PRACTICAL COMPLETION. A date before it
         makes the retention releasable before the work was finished. */
      if (practical && defects && defects < practical) {
        throw new BadRequestException(
          `The defects liability period ends (${defects}) before practical completion (${practical}). The period runs FROM practical completion, so as loaded the retention would be releasable before the work was finished.`);
      }
      const final = dateCell(ctx, row, 'finalCompletionDate', 'Final Completion');
      if (practical && final && final < practical) {
        throw new BadRequestException(
          `Final completion (${final}) is before practical completion (${practical}). Final completion is the end of the defects period, not the start of it.`);
      }

      const creditorId = await optionalRef(ctx, prep.creditors,
        `SELECT id FROM property.ap_creditor WHERE lower(creditor_number)=$1 LIMIT 1`,
        ctx.cell(row, 'contractorNumber'), 'creditor', 'Creditors (AP)');
      const jobId = await optionalRef(ctx, prep.jobs,
        `SELECT id FROM property.job WHERE lower(job_number)=$1 LIMIT 1`,
        ctx.cell(row, 'jobNumber'), 'job', 'Jobs');

      const notice = numberCell(ctx, row, 'noticeDays', 'Notice Days');
      if (notice !== null && notice < 0) {
        throw new BadRequestException('Notice days is how long before the end date notice has to be given, so it cannot be negative.');
      }

      const revised = moneyCell(ctx, row, 'revisedValue', 'Revised Value (as a check)');
      const supplied = ctx.cell(row, 'contractNumber').trim();
      return {
        line: row.line, naturalKey: (supplied || `line:${row.line}`).toLowerCase(),
        /* The council's own revised figure, kept on the ledger and NOT written.
           The variations load reads it back from here. See the header. */
        facts: revised === null ? undefined : { __revised: revised },
        data: {
          supplied, title, status, stage, value, start, end, practical, defects, final,
          creditorId, jobId, notice,
          typeId: resolveLookup(prep.types, ctx.cell(row, 'typeCode'), 'Contract Type'),
          category: ctx.cell(row, 'category') || null,
          contractorName: ctx.cell(row, 'contractorName') || null,
          estimated: moneyCell(ctx, row, 'estimatedValue', 'Estimated Value'),
          awarded: dateCell(ctx, row, 'awardedDate', 'Awarded'),
          gipa: boolCell(ctx, row, 'gipaPublishable', (value ?? 0) >= GIPA_THRESHOLD),
          ownerName: ctx.cell(row, 'ownerName') || null,
          ownerEmail: ctx.cell(row, 'ownerEmail') || null,
          projectCode: ctx.cell(row, 'projectCode') || null,
          description: ctx.cell(row, 'description') || null,
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, c.id FROM unnest($1::text[]) AS u(key)
           JOIN property.procurement_contract c ON lower(c.contract_number) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          /* `current_value` is NEVER in this statement. It is maintained by
             trigger from `value` and the approved variations, and a load that
             set it would be overwritten by the next variation anyway — after
             having told an operator a figure that was never going to hold. */
          await ctx.c.query(
            `UPDATE property.procurement_contract
                SET title=$2, contract_type_id=COALESCE($3, contract_type_id),
                    category=COALESCE($4, category),
                    contractor_creditor_id=COALESCE($5, contractor_creditor_id),
                    contractor_name=COALESCE($6, contractor_name),
                    value=COALESCE($7, value), estimated_value=COALESCE($8, estimated_value),
                    awarded_date=COALESCE($9, awarded_date), start_date=COALESCE($10, start_date),
                    end_date=COALESCE($11, end_date), notice_days=COALESCE($12, notice_days),
                    status=$13, procurement_status=$14,
                    practical_completion_date=COALESCE($15, practical_completion_date),
                    defects_until=COALESCE($16, defects_until),
                    final_completion_date=COALESCE($17, final_completion_date),
                    gipa_publishable=$18, owner_name=COALESCE($19, owner_name),
                    owner_email=COALESCE($20, owner_email), job_id=COALESCE($21, job_id),
                    project_code=COALESCE($22, project_code),
                    description=COALESCE($23, description), notes=COALESCE($24, notes),
                    updated_at=now()
              WHERE id=$1`,
            [id, d.title, d.typeId, d.category, d.creditorId, d.contractorName, d.value,
              d.estimated, d.awarded, d.start, d.end, d.notice, d.status, d.stage,
              d.practical, d.defects, d.final, d.gipa, d.ownerName, d.ownerEmail, d.jobId,
              d.projectCode, d.description, d.notes]);
          ctx.record('property.procurement_contract', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const number = d.supplied || await ctx.seq('CONTRACT_NUMBER');
        if (d.supplied) ctx.claimSequence('CONTRACT_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.procurement_contract
             (id, contract_number, title, contract_type_id, category, contractor_creditor_id,
              contractor_name, value, estimated_value, awarded_date, start_date, end_date,
              notice_days, status, procurement_status, practical_completion_date, defects_until,
              final_completion_date, gipa_publishable, owner_name, owner_email, job_id,
              project_code, description, notes, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::numeric,0),$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
                   $19,$20,$21,$22,$23,$24,$25,$26)`,
          [newId, number, d.title, d.typeId, d.category, d.creditorId, d.contractorName,
            d.value, d.estimated, d.awarded, d.start, d.end, d.notice, d.status, d.stage,
            d.practical, d.defects, d.final, d.gipa, d.ownerName, d.ownerEmail, d.jobId,
            d.projectCode, d.description, d.notes, ctx.userId]);
        ctx.record('property.procurement_contract', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE status='active')::int AS live,
                count(*) FILTER (WHERE COALESCE(value,0) >= $1 AND NOT gipa_publishable)::int AS unpublished,
                count(*) FILTER (WHERE status='active' AND end_date IS NOT NULL
                                   AND end_date < current_date)::int AS expired,
                count(*) FILTER (WHERE contractor_creditor_id IS NULL
                                   AND COALESCE(contractor_name,'') <> '')::int AS unlinked,
                count(*) FILTER (WHERE status='active' AND COALESCE(value,0) = 0)::int AS novalue
           FROM property.procurement_contract`, [GIPA_THRESHOLD])).rows[0];
      /* The council's own revised figures, read back off the ledger. Nothing
         has been loaded against them yet — the variations are the next file —
         so this half of the check is the SIZE of what the variations have to
         explain, and the variations load says whether they explained it. */
      const rev = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                COALESCE(SUM(ABS((r.mapped->>'__revised')::numeric - COALESCE(c.current_value, c.value, 0))), 0) AS gap
           FROM imports.import_row r
           JOIN property.procurement_contract c ON lower(c.contract_number) = r.natural_key
          WHERE r.batch_id = $1 AND r.mapped ? '__revised'
            AND ABS((r.mapped->>'__revised')::numeric - COALESCE(c.current_value, c.value, 0)) > 0.005`,
        [ctx.batchId])).rows[0];

      const checks: LoaderCheck[] = [{
        key: 'contracts.loaded', label: 'The contracts this load brings across',
        state: 'ok', count: Number(r.n),
        detail: `${r.n} contract(s) in the register, ${r.live} of them live. Each one is at the value it was awarded at: what it has grown to is the award value plus its approved variations, which is the next file.`,
      }];
      if (Number(rev.n) > 0) {
        checks.push({
          key: 'contracts.revised', label: 'Revised values still to be explained',
          state: 'warn', count: Number(rev.n),
          detail: `${rev.n} contract(s) carry a revised value in the file that differs from their award value, by $${Number(rev.gap).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} in total. That difference is what the variations file has to account for. Load Contract Variations next and this check runs again there: if the difference goes to nil, every change of value is explained by a variation somebody approved.`,
        });
      }
      checks.push({
        key: 'contracts.gipa', label: 'Contracts the GIPA register expects',
        state: Number(r.unpublished) > 0 ? 'warn' : 'ok', count: Number(r.unpublished),
        detail: Number(r.unpublished) > 0
          ? `${r.unpublished} contract(s) are at or above $${GIPA_THRESHOLD.toLocaleString('en-AU')} and are not marked for the government contracts register. Section 27 of the GIPA Act expects them there. The Act has exclusions a spreadsheet cannot express, so this is a list to check rather than a refusal: mark them on the contract record, or satisfy yourself that an exclusion applies.`
          : `Every contract at or above $${GIPA_THRESHOLD.toLocaleString('en-AU')} is marked for the government contracts register.`,
      });
      if (Number(r.expired) > 0) {
        checks.push({
          key: 'contracts.expired', label: 'Live contracts already past their end date',
          state: 'warn', count: Number(r.expired),
          detail: `${r.expired} contract(s) are marked active and ended before today. This is almost always real and almost always news: an expired contract still being ordered against is the thing a cutover finds. Either close them, or extend them by variation so the extension is a decision with a date on it.`,
        });
      }
      if (Number(r.unlinked) > 0) {
        checks.push({
          key: 'contracts.contractor', label: 'Contracts with a contractor name and no creditor',
          state: 'warn', count: Number(r.unlinked),
          detail: `${r.unlinked} contract(s) name a contractor that is not linked to a creditor. The name is enough to read, and not enough to work with: without the creditor the contract has no committed spend against invoices, and the contractor's insurance and licences cannot be checked before an order is raised. Add the creditor number to the file and load it again, which matches on the contract number rather than adding a second contract.`,
        });
      }
      if (Number(r.novalue) > 0) {
        checks.push({
          key: 'contracts.value', label: 'Live contracts loaded at no value',
          state: 'warn', count: Number(r.novalue),
          detail: `${r.novalue} live contract(s) have no value. A schedule-of-rates contract legitimately has none, and for anything else it means the column was not mapped: a contract at zero cannot be measured against its variations and will not appear on the GIPA list however large it really is.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 6.81  The variations against them ----------------------------------- */
function contractVariations(): LoaderDefinition {
  return {
    key: 'contract_variations', module: 'contracts', label: 'Contract Variations', order: 6.81,
    table: 'property.contract_variation', dependsOn: ['contracts'],
    naturalKey: {
      field: 'variationNumber', label: 'Variation Number',
      describe: 'Your own variation number, kept, and unique across the council rather than within one contract. A corrected file changes the variation rather than adding a second one.',
      sequence: 'CONTRACT_VARIATION_NUMBER',
    },
    guidance: 'The variations against the contracts you have just loaded: what changed, what it cost, how much time it added, and whether it was approved.\n\n'
      + 'ONLY AN APPROVED VARIATION MOVES THE CONTRACT\'S VALUE. That is the whole point of loading them rather than loading a revised figure: a contract that has grown by $380,000 can say which variations it grew by. Load the declined and withdrawn ones too if you have them, in their own state; they are the record of what the council decided not to do.\n\n'
      + 'THE STATE IS KEPT AS THE FILE GIVES IT. Loading a variation does not approve it. An approved variation loaded as approved carries no approval record, because the approval happened in the old system and inventing one here would be a lie with a name on it; the decision date and note are what carry the history.\n\n'
      + 'A COST VARIATION HAS TO CHANGE SOME MONEY and a time variation has to change some time. A blank column reads as zero, and four hundred variations that move nothing explain nothing.',
    fields: [
      { code: 'variationNumber', label: 'Variation Number', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'contractNumber', label: 'Contract Number', required: true, hint: 'Must already be loaded' },
      { code: 'title', label: 'Title', required: true },
      { code: 'kind', label: 'Kind', kind: 'lookup', hint: 'scope, cost, time, milestone, omission or other',
        accepts: async () => fixed(VARIATION_KINDS, 'the kinds of variation') },
      { code: 'valueChange', label: 'Value Change', kind: 'money',
        hint: 'The change, not the new total. Negative for an omission.' },
      { code: 'timeChangeDays', label: 'Time Change (days)', kind: 'number' },
      { code: 'revisedEndDate', label: 'Revised End Date', kind: 'date' },
      { code: 'state', label: 'State', kind: 'lookup', hint: 'draft, submitted, approved, declined or withdrawn',
        accepts: async () => fixed(VARIATION_STATES, 'the states a variation can be in') },
      { code: 'reason', label: 'Reason' },
      { code: 'decidedDate', label: 'Decided', kind: 'date' },
      { code: 'decisionNote', label: 'Decision Note' },
      { code: 'description', label: 'Description' },
    ],
    sample: ['V-118-04', 'C-2024-118', 'Additional subgrade stabilisation, ch 1.2 to 1.9',
      'cost', '184000', '21', '21/07/2026', 'approved', 'Unforeseen ground conditions',
      '12/11/2025', 'Approved by the General Manager under delegation', ''],

    prepare: async () => ({ contracts: new Map<string, any>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const title = ctx.cell(row, 'title');
      if (!title) throw new BadRequestException('Title is required: it is what the variation is called on the contract record and in the approvals inbox.');
      const contract = await contractRow(ctx, prep.contracts, ctx.cell(row, 'contractNumber'));

      const kind = oneOf(ctx.cell(row, 'kind'), VARIATION_KINDS, 'Kind', 'scope');
      const state = oneOf(ctx.cell(row, 'state'), VARIATION_STATES, 'State', 'approved');
      const valueChange = moneyCell(ctx, row, 'valueChange', 'Value Change') ?? 0;
      const timeChange = numberCell(ctx, row, 'timeChangeDays', 'Time Change (days)') ?? 0;

      /* PRESENCE CHECKS ON THE COLUMNS, NOT RANGE CHECKS ON THE NUMBERS. A
         blank cell reads as zero and zero is a lawful value change, so without
         these a file whose value column was never mapped loads every variation
         it has and moves not one dollar of any contract. */
      if (kind === 'cost' && valueChange === 0) {
        throw new BadRequestException(
          'A cost variation that changes no money is not a cost variation. Either the Value Change column is not mapped, or this row is a scope or a time variation. The change goes in as the CHANGE, not as the new contract total, and an omission goes in negative.');
      }
      if (kind === 'time' && timeChange === 0) {
        throw new BadRequestException(
          'A time variation that changes no time is not a time variation. Either the Time Change column is not mapped, or this row is a scope or a cost variation.');
      }
      if (kind === 'omission' && valueChange > 0) {
        throw new BadRequestException(
          `An omission takes work out of the contract, so its value change is negative or nil. This row adds $${valueChange.toLocaleString('en-AU')}, which would grow the contract on a row the council recorded as taking something out of it.`);
      }

      /* AN APPROVED OMISSION BIGGER THAN THE CONTRACT would take the contract's
         value below nothing, and the current value is a trigger-maintained sum
         that would quietly go negative. Caught here against the row. */
      if (state === 'approved' && valueChange < 0 && Math.abs(valueChange) > Number(contract.value || 0)) {
        throw new BadRequestException(
          `This approved omission takes $${Math.abs(valueChange).toLocaleString('en-AU')} out of a contract awarded at $${Number(contract.value || 0).toLocaleString('en-AU')}, so the contract would be worth less than nothing. The value change is the CHANGE and not the revised total, and a sign may be the wrong way round.`);
      }

      const revisedEnd = dateCell(ctx, row, 'revisedEndDate', 'Revised End Date');
      if (revisedEnd && contract.start_date && revisedEnd < contract.start_date) {
        throw new BadRequestException(
          `The revised end date (${revisedEnd}) is before the contract started (${contract.start_date}). A variation moves the end of the contract, so a date before its start is either the wrong column or a date format reading day-month as month-day.`);
      }

      const supplied = ctx.cell(row, 'variationNumber').trim();
      return {
        line: row.line, naturalKey: (supplied || `line:${row.line}`).toLowerCase(),
        data: {
          supplied, title, kind, state, valueChange, timeChange, revisedEnd,
          contractId: contract.id,
          reason: ctx.cell(row, 'reason') || null,
          decided: dateCell(ctx, row, 'decidedDate', 'Decided'),
          decisionNote: ctx.cell(row, 'decisionNote') || null,
          description: ctx.cell(row, 'description') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, v.id FROM unnest($1::text[]) AS u(key)
           JOIN property.contract_variation v ON lower(v.variation_number) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        /* `decided_at` is a timestamp and the file gives a date. A variation
           decided on a day is decided at the start of it rather than at the
           moment the load ran, which is what makes "what was approved before
           30 June" answerable afterwards. */
        if (id) {
          await ctx.c.query(
            `UPDATE property.contract_variation
                SET contract_id=$2, title=$3, kind=$4, state=$5, value_change=$6,
                    time_change_days=$7, revised_end_date=COALESCE($8, revised_end_date),
                    reason=COALESCE($9, reason), description=COALESCE($10, description),
                    decided_at=COALESCE($11::date, decided_at),
                    decision_note=COALESCE($12, decision_note), updated_at=now()
              WHERE id=$1`,
            [id, d.contractId, d.title, d.kind, d.state, d.valueChange, d.timeChange,
              d.revisedEnd, d.reason, d.description, d.decided, d.decisionNote]);
          ctx.record('property.contract_variation', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const number = d.supplied || await ctx.seq('CONTRACT_VARIATION_NUMBER');
        if (d.supplied) ctx.claimSequence('CONTRACT_VARIATION_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.contract_variation
             (id, contract_id, variation_number, kind, title, description, reason, value_change,
              time_change_days, revised_end_date, state, requested_at, decided_at, decision_note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13::date,$14,$15)`,
          [newId, d.contractId, number, d.kind, d.title, d.description, d.reason, d.valueChange,
            d.timeChange, d.revisedEnd, d.state, d.decided, d.decided, d.decisionNote, ctx.userId]);
        ctx.record('property.contract_variation', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      /* THE CHECK THE CONTRACTS LOAD SET UP. The council's own revised value,
         read off the ledger of the contracts batches, against what the contract
         is worth now that the approved variations are in.

         Scoped to batches whose ledger has not been redacted: the migration
         ledger is cleared after thirty days precisely so it does not become a
         second copy of the register, and a check that silently read nothing
         would report a clean reconciliation of no contracts at all. */
      const rev = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                COALESCE(SUM(ABS(d.revised - d.now)), 0) AS gap,
                (array_agg(d.num ORDER BY ABS(d.revised - d.now) DESC))[1:5] AS examples
           FROM (
             SELECT c.contract_number AS num,
                    (r.mapped->>'__revised')::numeric AS revised,
                    COALESCE(c.current_value, c.value, 0) AS now
               FROM imports.import_row r
               JOIN imports.import_batch b ON b.id = r.batch_id
               JOIN property.procurement_contract c ON lower(c.contract_number) = r.natural_key
              WHERE b.target_entity = 'contracts' AND b.reverted_at IS NULL
                AND b.ledger_redacted_at IS NULL AND r.mapped ? '__revised'
           ) d
          WHERE ABS(d.revised - d.now) > 0.005`)).rows[0];
      const checked = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM imports.import_row r
           JOIN imports.import_batch b ON b.id = r.batch_id
          WHERE b.target_entity='contracts' AND b.reverted_at IS NULL
            AND b.ledger_redacted_at IS NULL AND r.mapped ? '__revised'`)).rows[0];

      const money = (v: any) => `$${Number(v).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const checks: LoaderCheck[] = [];
      if (Number(checked.n) > 0) {
        checks.push(Number(rev.n) === 0 ? {
          key: 'contracts.revised', label: 'Every revised value explained by a variation',
          state: 'ok', count: Number(checked.n),
          detail: `All ${checked.n} contract(s) that carried a revised value in the contracts file are now worth exactly that, and every dollar of the difference is a variation with a state and a decision on it. This is the one day that reconciliation is easy to check.`,
        } : {
          key: 'contracts.revised', label: 'Revised values the variations do not explain',
          state: 'warn', count: Number(rev.n),
          detail: `${rev.n} of ${checked.n} contract(s) are not worth what the contracts file said they were revised to. The difference is ${money(rev.gap)} in total${(rev.examples || []).length ? `, largest on ${(rev.examples as string[]).filter(Boolean).join(', ')}` : ''}. It is one of two things and worth knowing which: a variation that was not in the extract, or a variation that is here in draft or submitted state and so is not in the value yet. Nothing is wrong with the register either way, which is why this is a warning: the contract is worth the sum of what it can explain.`,
        });
      }

      const v = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE state='approved')::int AS approved,
                count(*) FILTER (WHERE state IN ('draft','submitted'))::int AS pending,
                COALESCE(SUM(value_change) FILTER (WHERE state IN ('draft','submitted')), 0) AS pendingvalue
           FROM property.contract_variation`)).rows[0];
      checks.push({
        key: 'contracts.variations', label: 'The variations this load brings across',
        state: 'ok', count: Number(v.n),
        detail: `${v.n} variation(s), ${v.approved} of them approved and therefore in their contract's value. The rest are the record of what was asked for.`,
      });
      if (Number(v.pending) > 0) {
        checks.push({
          key: 'contracts.unapproved', label: 'Variations loaded without an approval',
          state: 'warn', count: Number(v.pending),
          detail: `${v.pending} variation(s) came in as draft or submitted, carrying ${money(v.pendingvalue)} between them that is NOT in any contract's value. That is correct: an unapproved variation has not changed the contract. They are now in the approvals inbox, so somebody has to decide them, and until they do the contracts are worth less than the council may think.`,
        });
      }

      const growth = (await ctx.c.query(
        `SELECT count(*)::int AS n, (array_agg(c.contract_number ORDER BY
                  (COALESCE(c.current_value,0) - c.value) / NULLIF(c.value,0) DESC))[1:5] AS examples
           FROM property.procurement_contract c
          WHERE c.value > 0 AND c.variation_count > 0
            AND (COALESCE(c.current_value, c.value) - c.value) / c.value > $1`,
        [GROWTH_WARN_PERCENT / 100])).rows[0];
      if (Number(growth.n) > 0) {
        checks.push({
          key: 'contracts.growth', label: 'Contracts that have grown by more than a fifth',
          state: 'warn', count: Number(growth.n),
          detail: `${growth.n} contract(s) are now worth more than ${GROWTH_WARN_PERCENT}% above what they were awarded at: ${(growth.examples as string[]).filter(Boolean).join(', ')}. Nothing is wrong with the data. It is the question an auditor asks first, and it is better to know the answer on the day of go-live than to be asked it cold.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 6.82  The contractors' insurance and licences ----------------------- */
function contractorCompliance(): LoaderDefinition {
  return {
    key: 'contractor_compliance', module: 'contracts', label: 'Contractor Insurance and Licences', order: 6.82,
    table: 'property.contractor_compliance_doc', dependsOn: ['creditors'],
    naturalKey: {
      field: 'reference', label: 'Contractor + Document + Reference',
      describe: 'One certificate is one contractor, one document name and one reference — the policy or licence number. Those three together are the row, so loading a renewal adds the renewal rather than overwriting the certificate that was current last year.',
    },
    guidance: 'The certificates of currency, licences and accreditations the council holds for its contractors: public liability, workers compensation, professional indemnity, a builder\'s licence, an SWMS.\n\n'
      + 'THIS IS WHAT MAKES "MISSING" COMPUTABLE. A contractor who has never supplied a public liability certificate has nothing expired, so a report over the documents held shows them as perfectly in order. Until the documents that DO exist are loaded, the product has to tell the council that every contractor is non-compliant, and a warning that is always wrong is a warning people stop reading.\n\n'
      + 'LINK EACH ONE TO A REQUIREMENT. The requirement list is the council\'s own, set up in Contracts, Configuration. A certificate with no requirement behind it is a document the council holds and not an answer to anything: the contractor still shows as missing public liability, because nothing says that is what this is.\n\n'
      + 'EVERY CERTIFICATE NEEDS ITS EXPIRY DATE. Without one the product cannot tell a council the cover has lapsed, which is the only reason to hold the record at all. A document that genuinely never expires is recorded with a far future date and a note saying why. That is the same rule the screen applies, deliberately.\n\n'
      + 'LOAD THE HISTORY IF YOU HAVE IT. Several years of certificates for one requirement load as several rows, and the load points the superseded ones at the current one. "Were they covered in March" is a question asked after an incident, and it needs the certificate that was current in March.',
    fields: [
      { code: 'creditorNumber', label: 'Contractor Creditor Number', required: true,
        aliases: ['supplierNumber', 'contractorNumber'], hint: 'Must already be loaded' },
      { code: 'requirementCode', label: 'Requirement', kind: 'lookup',
        hint: 'Which of the council\'s requirements this certificate answers',
        accepts: (o) => complianceRequirements(o.query) },
      { code: 'name', label: 'Document', required: true, hint: 'Public liability certificate of currency' },
      { code: 'reference', label: 'Policy or Licence Number', aliases: ['policyNumber', 'licenceNumber'] },
      { code: 'issuer', label: 'Issued By', hint: 'The insurer or the licensing authority' },
      { code: 'issuedDate', label: 'Issued', kind: 'date' },
      { code: 'expiryDate', label: 'Expires', kind: 'date', required: true },
      { code: 'coverAmount', label: 'Cover Amount', kind: 'money' },
      { code: 'contractNumber', label: 'Contract Number',
        hint: 'Only where the certificate is specific to one contract' },
      { code: 'note', label: 'Note' },
    ],
    sample: ['CR-00412', 'PLI', 'Public liability certificate of currency', 'PL-884120-23',
      'CGU Insurance', '01/07/2026', '30/06/2027', '20000000', '', ''],

    prepare: async (ctx: LoaderContext) => ({
      requirements: await complianceRequirements(viaClient(ctx)),
      creditors: new Map<string, string>(),
      contracts: new Map<string, string>(),
    }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Document is required: it is what the certificate is called on the contractor record.');
      const creditorId = await resolveRef(ctx, prep.creditors,
        `SELECT id FROM property.ap_creditor WHERE lower(creditor_number)=$1 LIMIT 1`,
        ctx.cell(row, 'creditorNumber'), 'creditor', 'Creditors (AP)');

      const expiry = dateCell(ctx, row, 'expiryDate', 'Expires');
      /* THE SAME REFUSAL THE SCREEN GIVES, IN THE SAME WORDS. A certificate with
         no expiry never appears on the expiring list, and the expiring list is
         the only reason the register exists. */
      if (!expiry) {
        throw new BadRequestException(
          'A compliance document needs its expiry date. Without one the product cannot tell a council the cover has lapsed, which is the only reason to hold the record at all. A document that genuinely never expires is recorded with a far future date and a note saying why.');
      }
      const issued = dateCell(ctx, row, 'issuedDate', 'Issued');
      if (issued && expiry < issued) {
        throw new BadRequestException(
          `This certificate expires (${expiry}) before it was issued (${issued}). One of the two columns is the wrong way round, or the file's date format is reading them as day-month when they are month-day.`);
      }
      const cover = moneyCell(ctx, row, 'coverAmount', 'Cover Amount');
      if (cover !== null && cover < 0) {
        throw new BadRequestException('A cover amount is what the policy insures for, so it cannot be negative.');
      }

      const contractId = await optionalRef(ctx, prep.contracts,
        `SELECT id FROM property.procurement_contract WHERE lower(contract_number)=$1 LIMIT 1`,
        ctx.cell(row, 'contractNumber'), 'contract', 'Contracts');
      const reference = ctx.cell(row, 'reference') || null;

      return {
        line: row.line,
        /* The three things that make a certificate itself. The expiry stands in
           for a missing policy number, so two years of the same unnumbered
           certificate are two rows and not one overwritten twice. */
        naturalKey: [
          ctx.cell(row, 'creditorNumber').trim().toLowerCase(),
          name.trim().toLowerCase(),
          (reference || expiry).toLowerCase(),
        ].join('|'),
        data: {
          creditorId, name, reference, expiry, issued, cover, contractId,
          requirementId: resolveLookup(prep.requirements, ctx.cell(row, 'requirementCode'), 'Requirement'),
          issuer: ctx.cell(row, 'issuer') || null,
          note: ctx.cell(row, 'note') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, k.id
           FROM unnest($1::text[]) AS u(key)
           JOIN (
             SELECT d.id,
                    lower(cr.creditor_number) || '|' || lower(d.name) || '|'
                    || lower(COALESCE(NULLIF(d.reference, ''),
                                      to_char(d.expiry_date, 'YYYY-MM-DD'), '')) AS nk
               FROM property.contractor_compliance_doc d
               JOIN property.ap_creditor cr ON cr.id = d.creditor_id
           ) k ON k.nk = u.key`,
        [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.contractor_compliance_doc
                SET requirement_id=COALESCE($2, requirement_id), contract_id=COALESCE($3, contract_id),
                    name=$4, reference=COALESCE($5, reference), issuer=COALESCE($6, issuer),
                    issued_date=COALESCE($7, issued_date), expiry_date=$8,
                    cover_amount=COALESCE($9, cover_amount), note=COALESCE($10, note),
                    updated_at=now()
              WHERE id=$1`,
            [id, d.requirementId, d.contractId, d.name, d.reference, d.issuer,
              d.issued, d.expiry, d.cover, d.note]);
          ctx.record('property.contractor_compliance_doc', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.contractor_compliance_doc
             (id, creditor_id, requirement_id, contract_id, name, reference, issuer,
              issued_date, expiry_date, cover_amount, note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [newId, d.creditorId, d.requirementId, d.contractId, d.name, d.reference, d.issuer,
            d.issued, d.expiry, d.cover, d.note, ctx.userId]);
        ctx.record('property.contractor_compliance_doc', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    /**
     * A RENEWAL SUPERSEDES THE ONE IT REPLACES, exactly as it does on the screen.
     *
     * Done once over the batch rather than per row, because a file carrying four
     * years of one contractor's public liability has no order to it: the row that
     * ends up current is the one with the latest expiry, and that is only knowable
     * once they are all in. A NULL expiry sorts first because the register treats
     * it as a document that does not lapse — though this load refuses to create
     * one, so a NULL here came from the screen.
     *
     * Nothing is recorded against the batch for the pointer itself, and it does
     * not need to be: `superseded_by` is ON DELETE SET NULL, so reverting this
     * load deletes the certificates it created and the pointer on whatever came
     * before clears itself.
     */
    finalize: async (ctx, stats) => {
      const ids = stats.touched.get('property.contractor_compliance_doc') ?? [];
      if (!ids.length) return { superseded: 0 };
      const r = await ctx.c.query(`
        WITH touched AS (
          SELECT DISTINCT creditor_id FROM property.contractor_compliance_doc WHERE id = ANY($1::uuid[])
        ), current AS (
          SELECT DISTINCT ON (d.creditor_id, d.requirement_id, COALESCE(d.contract_id::text,''))
                 d.id, d.creditor_id, d.requirement_id,
                 COALESCE(d.contract_id::text,'') AS ck
            FROM property.contractor_compliance_doc d
            JOIN touched t ON t.creditor_id = d.creditor_id
           WHERE d.requirement_id IS NOT NULL
           ORDER BY d.creditor_id, d.requirement_id, COALESCE(d.contract_id::text,''),
                    d.expiry_date DESC NULLS FIRST, d.created_at DESC
        )
        UPDATE property.contractor_compliance_doc d
           SET superseded_by = cur.id, updated_at = now()
          FROM current cur
         WHERE d.creditor_id = cur.creditor_id
           AND d.requirement_id = cur.requirement_id
           AND COALESCE(d.contract_id::text,'') = cur.ck
           AND d.id <> cur.id
           AND d.superseded_by IS DISTINCT FROM cur.id
        RETURNING d.id`, [ids]);
      return { superseded: r.rowCount ?? 0 };
    },

    report: async (ctx) => {
      const held = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE superseded_by IS NULL)::int AS current,
                count(*) FILTER (WHERE superseded_by IS NULL AND expiry_date < current_date)::int AS expired,
                count(*) FILTER (WHERE requirement_id IS NULL)::int AS unlinked
           FROM property.contractor_compliance_doc`)).rows[0];

      /* THE PAYOFF. Every contractor on a live contract, against every mandatory
         requirement that applies to that contract's category, counting the ones
         with nothing current. This is the same definition `complianceFor` uses,
         so the number here is the number the contract record will show. */
      const missing = (await ctx.c.query(
        `SELECT count(DISTINCT c.contractor_creditor_id)::int AS contractors,
                count(*)::int AS gaps,
                (array_agg(DISTINCT cr.name))[1:5] AS examples
           FROM property.procurement_contract c
           JOIN property.ap_creditor cr ON cr.id = c.contractor_creditor_id
           JOIN property.compliance_requirement r ON r.is_active AND r.is_mandatory
            AND (r.applies_to_category IS NULL
                 OR lower(r.applies_to_category) = lower(COALESCE(c.category, '')))
          WHERE c.status = 'active'
            AND NOT EXISTS (
              SELECT 1 FROM property.contractor_compliance_doc d
               WHERE d.creditor_id = c.contractor_creditor_id
                 AND d.requirement_id = r.id AND d.superseded_by IS NULL
                 AND (d.expiry_date IS NULL OR d.expiry_date >= current_date))`)).rows[0];

      const checks: LoaderCheck[] = [{
        key: 'compliance.loaded', label: 'The certificates this load brings across',
        state: 'ok', count: Number(held.current),
        detail: `${held.n} certificate(s) loaded, ${held.current} of them current and the rest superseded by a renewal. A superseded certificate is kept on purpose: "were they covered in March" is asked after an incident and needs the certificate that was current in March.`,
      }];
      if (Number(held.expired) > 0) {
        checks.push({
          key: 'compliance.expired', label: 'Current certificates that have already lapsed',
          state: 'warn', count: Number(held.expired),
          detail: `${held.expired} certificate(s) are the most recent the council holds and expired before today. These are the contractors who cannot be engaged or paid from go-live until a renewal is supplied, and whether that blocks an order or only warns is the council's own setting in Contracts, Configuration.`,
        });
      }
      checks.push({
        key: 'compliance.missing', label: 'What is missing, now that it can be computed',
        state: Number(missing.gaps) > 0 ? 'warn' : 'ok', count: Number(missing.gaps),
        detail: Number(missing.gaps) > 0
          ? `${missing.contractors} contractor(s) on live contracts have no current certificate for ${missing.gaps} mandatory requirement(s) between them${(missing.examples || []).length ? `, including ${(missing.examples as string[]).filter(Boolean).join(', ')}` : ''}. This number is the point of the load: before the certificates were in, nothing was expired and every contractor looked compliant. Each gap is either a certificate still in the filing cabinet or a contractor who genuinely has not supplied one, and the contract record now says which requirement is missing by name.`
          : 'Every contractor on a live contract holds a current certificate for every mandatory requirement that applies to it. That is a sentence a council could not have said before these were loaded.',
      });
      if (Number(held.unlinked) > 0) {
        checks.push({
          key: 'compliance.requirements', label: 'Certificates not linked to a requirement',
          state: 'warn', count: Number(held.unlinked),
          detail: `${held.unlinked} certificate(s) came in with no requirement behind them. The council holds them and they expire on the right date, but they do not answer anything: the contractor still shows as missing public liability, because nothing says that is what this document is. Map the Requirement column and load the file again, which matches on the contractor, the document and the policy number rather than adding a second copy.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- the two helpers this file needs ------------------------------------- */

/** A fixed set of values as a lookup index. Local wrapper so the long
 *  `fixedIndex` call does not appear twenty times in the field lists. */
const fixed = (values: readonly string[], source: string): LookupIndex =>
  lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);

/**
 * One contract, by number, with the columns a variation has to be checked
 * against. `resolveRef` returns an id and a variation needs the award value and
 * the start date as well, so this is its own resolver with its own cache.
 */
async function contractRow(ctx: LoaderContext, cache: Map<string, any>, raw: string): Promise<any> {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!key) throw new BadRequestException('Contract Number is required: a variation is a change to one contract.');
  const hit = cache.get(key);
  if (hit) return hit;
  const r = (await ctx.c.query(
    `SELECT id, value, to_char(start_date,'YYYY-MM-DD') AS start_date
       FROM property.procurement_contract WHERE lower(contract_number)=$1 LIMIT 1`, [key])).rows[0];
  if (!r) {
    throw new BadRequestException(
      `No contract carries the number "${raw}". Load Contracts before this file, or correct the column: a contract number that is simply spelled differently reads exactly like a register that was never loaded.`);
  }
  cache.set(key, r);
  return r;
}
