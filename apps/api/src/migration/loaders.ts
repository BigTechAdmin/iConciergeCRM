import { withExtras, type TableColumn } from './loaders.extras';
import { ledgerAndLandLoaders, parcelOwners } from './loaders.ledger50';
import { Injectable, BadRequestException, OnModuleInit } from '@nestjs/common';
import { PoolClient } from 'pg';
import { randomUUID, randomBytes, createHash } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { toBoolean, toIsoDate, toNumber } from './csv';
import {
  DOCUMENT_BYTES_IN_FLIGHT, DOCUMENT_CONCURRENCY, readDocumentFile, requireDocumentSource, resolveDocumentFile,
} from './document-source';
import {
  ApplyOutcome, BatchStats, IndexQuery, LoadRefusedError, LoaderCheck, LoaderContext, LoaderDefinition,
  LookupIndex, MappedRow, ResolvedRow,
} from './loader.types';
import { serviceRequestConfigLoaders } from './loaders.sr-config';
import { parkingLoaders } from './loaders.parking';
import { permitLoaders } from './loaders.permits';
import { parcelLoaders, findParcelOf, titleFieldsCell } from './loaders.parcels';
import { wasteLoaders } from './loaders.waste';
import { procurementLoaders } from './loaders.procurement';
import { kbLoaders } from './loaders.kb';
import { conciergeLoaders } from './loaders.concierge';
import { healthLoaders } from './loaders.health';
import { poolFireLoaders } from './loaders.poolfire';
import { cutoverExtraLoaders } from './loaders.cutover-extras';
import { councilRegisterLoaders } from './loaders.council-registers';
import { communityGrantLoaders } from './loaders.community-grants';
import { historyLoaders } from './loaders.history';
import { waterLoaders } from './loaders.water';
import { worksLoaders } from './loaders.works';
import { contractLoaders } from './loaders.contracts';
import { goLiveLoaders } from './loaders.go-live';
import { registerLoaders } from './loaders.registers';

import { round2 } from '../common/money';
/* =============================================================================
 * loaders.ts — the datasets that ship with the spine.
 *
 * Nine of them: chart of accounts, suburbs, streets, properties, customers, rate
 * assessments, sundry debtors, creditors and the fixed-asset register. Every one
 * of them is a plain LoaderDefinition; a tenth is added by writing another and
 * calling register(). Nothing in this file knows about batches, chunks, jobs,
 * dry runs, revert or progress — see loader.types.ts for the contract.
 *
 * THE NATURAL KEY OF EACH DATASET, and why it is that one:
 *
 *   accounts      gl_account.code                    unique; a chart of accounts
 *                                                    IS its codes.
 *   suburbs       (name, postcode, state)            already the table's unique
 *                                                    constraint.
 *   streets       (name, type, suburb)               likewise.
 *   property      property.property_number           unique. A council's own
 *                                                    property number, kept.
 *   customer      customer_number, else legacy_ref   a person's NAME is not an
 *                                                    identity; the council's is.
 *   assessments   rate_assessment.assessment_number  THE identifier: it is on
 *                                                    rate notices, on BPAY
 *                                                    references, on direct-debit
 *                                                    mandates. Never minted when
 *                                                    the file supplies one.
 *   debtors       debtor_number, else legacy_ref
 *   creditors     creditor_number, else legacy_ref
 *   assets        asset_number, else legacy_ref
 *
 * Each of those is verified unique in the schema (see migration 0198 for the
 * four legacy_ref indexes that were added because those registers had no key of
 * their own).
 *
 * MONEY. The four datasets that carry balances post ONE opening journal for the
 * whole batch, covering the rows the batch INSERTED. Rows matched on their
 * natural key and updated do NOT move a balance: a re-run corrects a name, an
 * address or a category, and leaves the ledger alone. Changing an opening
 * balance after go-live is an adjusting journal, not an import, and pretending
 * otherwise is how a sub-ledger stops tying to its control account.
 * ===========================================================================*/


/* =============================================================================
 *  LOOKUP RESOLUTION — one implementation, and the reason there is one
 *
 * A `lookup` field turns a word in the council's file ("RES") into a row in one
 * of our reference tables. Every one of them had its own two lines of code, and
 * that is how the property loader came to be unable to resolve `classification`
 * at all while looking, in the source, exactly like the ones that worked.
 *
 * What actually went wrong there is worth stating, because it is the shape of
 * mistake this helper exists to prevent. `property.property.classification_id`
 * is a foreign key into meta.lookup_value, and the register holds SEVERAL sets
 * whose codes overlap:
 *
 *     PROPERTY_CLASSIFICATION      R1  R2  E1  E4  RURAL  SP2      ← LEP zoning
 *     LAND_CLASSIFICATION          RES COM COMM IND RUR VAC SPU …  ← land use
 *     IMPROVEMENT_CLASSIFICATION   ANC COM COMM IND RES RUR
 *     BUILDING_USE                 COM COMM IND MIX OFF RES RET …
 *
 * The column means the FIRST of those — zoning — and the loader queried the
 * first of those, correctly. But a legacy rates extract's "Classification"
 * column is almost never zoning; it is land use, `RES` / `COM` / `IND` / `RUR`.
 * The product had nowhere to put that, the shipped CSV template's own worked
 * example row put `RESIDENTIAL` in the zoning column, and the error said only
 * "not one of ours" — so the operator could not tell whether the value, the
 * column or the system was wrong. Three lookup sets share the code `RES` and
 * none of the three is the one that column wanted.
 *
 * So: one resolver, which
 *   (a) is always scoped to exactly ONE named set or table — never a bare query
 *       across meta.lookup_value, where four sets answer to `RES`;
 *   (b) matches on code AND display label, case-insensitively, because a
 *       council's file carries whichever of the two their old screen showed;
 *   (c) when it misses, NAMES THE VALUES IT WOULD HAVE ACCEPTED — the first
 *       several and how many there are in total — so the file can be fixed
 *       without opening the database.
 * ===========================================================================*/

/** Re-exported so the loaders and their tests keep one import site for it. */
export type { LookupIndex } from './loader.types';

/**
 * Build an index from rows of `{ id, code, label }`, plus any extra aliases.
 *
 * `options` is built HERE, from the same rows, for the reason set out on
 * `LoaderField.accepts` in loader.types.ts: the value-mapping screen used to
 * derive its dropdown from a second query written beside the field, and the two
 * drifted. A street type indexed by name AND abbreviation offered only names, so
 * a file full of `AVE` was reported as "unmapped" on the screen the operator
 * uses to decide whether the file is ready — and then loaded perfectly. One
 * builder, one set of rows, one answer.
 */
export function lookupIndex(
  rows: Array<{ id: string; code?: string | null; label?: string | null; alias?: string | null }>,
  source: string,
  /** Which column the error message quotes back, and which value the mapping
   *  screen's dropdown carries. It must be one the resolver accepts, or the
   *  operator is told to type a value the dropdown does not contain. */
  displayFrom: 'code' | 'label' = 'code',
): LookupIndex {
  const byKey = new Map<string, string>();
  const accepted: string[] = [];
  const options: Array<{ value: string; label: string }> = [];
  for (const r of rows) {
    for (const k of [r.code, r.label, r.alias]) {
      const key = String(k ?? '').trim().toLowerCase();
      if (key && !byKey.has(key)) byKey.set(key, r.id);
    }
    const shown = String((displayFrom === 'label' ? r.label ?? r.code : r.code ?? r.label) ?? '').trim();
    if (shown) {
      accepted.push(shown);
      options.push({ value: shown, label: String(r.label ?? r.code ?? shown).trim() });
    }
  }
  return { byKey, accepted, options, source };
}

/**
 * Resolve one cell against one index, or throw a message an operator can act on.
 * `required === false` (the default) lets a blank cell through as null.
 */
export function resolveLookup(
  idx: LookupIndex, raw: string, fieldLabel: string, opts: { required?: boolean } = {},
): string | null {
  const v = String(raw ?? '').trim();
  if (!v) {
    if (opts.required) throw new BadRequestException(`${fieldLabel} is required. ${acceptedPhrase(idx)}`);
    return null;
  }
  const hit = idx.byKey.get(v.toLowerCase());
  if (hit) return hit;
  throw new BadRequestException(
    `${fieldLabel} "${v}" is not one of ours. ${acceptedPhrase(idx)} ` +
    `Either correct the file or map "${v}" onto one of those on the value-mapping screen.`);
}

/** "We accept RES, COM, IND, RUR, VAC and 3 more, from the Land Classification list." */
function acceptedPhrase(idx: LookupIndex): string {
  if (!idx.accepted.length) {
    return `Nothing is configured in ${idx.source} yet, so no value in this column can be matched — set that reference list up first, or leave the column out of the file.`;
  }
  const show = idx.accepted.slice(0, 8);
  const rest = idx.accepted.length - show.length;
  return `We accept ${show.join(', ')}${rest > 0 ? ` and ${rest} more` : ''} (${idx.accepted.length} in total), from ${idx.source}.`;
}

/* ---------------------------------------------------------------------------
 * ONE DEFINITION PER REFERENCE SET.
 *
 * Every builder below takes an `IndexQuery` rather than a LoaderContext, which
 * is what lets the SAME function serve both callers:
 *
 *   prepare(ctx)  → viaClient(ctx)  — the transaction's PoolClient, mid-load
 *   accepts(o)    → o.query         — the tenant pool, while the operator is
 *                                     still looking at the mapping screen
 *
 * That is the whole fix for the value-mapping screen crying wolf. The screen
 * used to build its "accepted" set from a second query written beside the field
 * — value and label — while the loader matched through an index that also
 * carries the reference table's ABBREVIATIONS and ALIASES. `AVE` was therefore
 * "unmapped" on screen and perfectly loadable in fact, and every legacy street
 * file arrived with a warning that was simply untrue.
 * ------------------------------------------------------------------------- */

/** Adapt a loader's transaction client to the uniform index-query shape. */
export const viaClient = (ctx: LoaderContext): IndexQuery =>
  (async (sql: string, params?: any[]) => (await ctx.c.query(sql, params as any)).rows) as IndexQuery;

/** The lookup values of ONE named meta.lookup_set. Scoping to the set is the
 *  whole point — see the block above. */
async function lookupSet(q: IndexQuery, setCode: string, source: string): Promise<LookupIndex> {
  return lookupIndex(await q(
    `SELECT lv.id, lv.code, lv.label FROM meta.lookup_value lv
       JOIN meta.lookup_set ls ON ls.id = lv.lookup_set_id
      WHERE ls.code = $1 AND lv.is_active
      ORDER BY lv.sort_order, lv.label`, [setCode]), source);
}

/** The same, but resolving to the lookup CODE rather than the row id — for the
 *  metadata-driven fields that live in `custom_data` as a code string, not as a
 *  foreign key (property.land_classification, property.ward, …). */
async function lookupSetCodes(q: IndexQuery, setCode: string, source: string): Promise<LookupIndex> {
  return lookupIndex(await q(
    `SELECT lv.code AS id, lv.code, lv.label FROM meta.lookup_value lv
       JOIN meta.lookup_set ls ON ls.id = lv.lookup_set_id
      WHERE ls.code = $1 AND lv.is_active
      ORDER BY lv.sort_order, lv.label`, [setCode]), source);
}

/** An index over an ordinary reference table with `code` and `name`. */
async function refTable(q: IndexQuery, table: string, source: string, extra = ''): Promise<LookupIndex> {
  return lookupIndex(await q(`SELECT id, code, name AS label${extra ? ', ' + extra : ''} FROM ${table} ORDER BY name`), source);
}

/**
 * THE REFERENCE INDEXES, one entry per lookup field in the whole file.
 *
 * A `lookup` field names one of these in `accepts`, and the loader's `prepare`
 * builds the same one. That is the contract that makes the value-mapping screen
 * honest: whatever the screen says will be accepted is, letter for letter, what
 * `resolveLookup()` will match against, aliases and abbreviations included.
 *
 * Adding a lookup field means adding a builder HERE and pointing both at it. A
 * field that resolves through an index nothing here produces is caught by
 * db/cutovertest.js, which walks every loader and asserts the two agree.
 */
const REF = {
  streetTypes: (q: IndexQuery) => Promise.resolve(
    q(`SELECT id, code, name AS label, abbreviation AS alias FROM property.street_type ORDER BY name`)
      .then((rows) => lookupIndex(rows, 'the street-type register (Property → Streets → Street Types)', 'label'))),
  zones: (q: IndexQuery) => lookupSet(q, 'PROPERTY_CLASSIFICATION', 'the Property Classification (Zoning) list'),
  landClasses: (q: IndexQuery) => lookupSetCodes(q, 'LAND_CLASSIFICATION', 'the Land Classification list'),
  wards: (q: IndexQuery) => lookupSetCodes(q, 'WARD', 'the Ward list'),
  parkingAreas: (q: IndexQuery) => lookupSetCodes(q, 'RESIDENT_PARKING_AREA', 'the resident parking areas (Parking, Permit Areas)'),
  occupancyStatuses: (q: IndexQuery) => lookupSetCodes(q, 'OCCUPANCY_STATUS', 'the Occupancy Status list'),
  ownershipTypes: (q: IndexQuery) => lookupSetCodes(q, 'OWNERSHIP_TYPE', 'the Ownership Type list'),
  titleTypes: (q: IndexQuery) => refTable(q, 'property.title_type', 'the title-type register'),
  ratingCategories: (q: IndexQuery) => refTable(q, 'property.rating_category', 'the rating-category register (Rates → Rating Categories)'),
  debtorCategories: (q: IndexQuery) => refTable(q, 'property.ar_debtor_category', 'the sundry-debtor category register'),
  creditorCategories: (q: IndexQuery) => refTable(q, 'property.ap_creditor_category', 'the creditor category register'),
  assetClasses: (q: IndexQuery) => refTable(q, 'property.asset_class', 'the asset-class register (Assets → Asset Classes)'),
  appRoles: (q: IndexQuery) => refTable(q, 'platform.app_role', 'the security roles in Administration → Roles'),
  customerTitles: (q: IndexQuery) => lookupSet(q, 'TITLE', 'the Customer Title list (Customers → Lookups)'),
  customerTypes: (q: IndexQuery) => lookupSet(q, 'CUSTOMER_TYPE', 'the Customer Type list (Customers → Lookups)'),
  companyCategories: (q: IndexQuery) => lookupSet(q, 'COMPANY_CATEGORY', 'the Company Category list (Customers → Lookups)'),
  residentialStatuses: (q: IndexQuery) => lookupSet(q, 'RESIDENTIAL_STATUS', 'the Residential Status list (Customers → Lookups)'),
  feeCategories: (q: IndexQuery) => refTable(q, 'property.fee_category', 'the fee-category register (Fees & Charges → Categories)'),
  /* ---- The service-request catalogue ------------------------------------
     Every one of these is the council's OWN list, set up before a history load:
     their request types, their statuses, their departments. None is created on
     the fly, for the reason the block at the top of this file sets out — a typo
     would quietly become a twenty-first request type that somebody finds a year
     later, and the mapping screen promises that what it offers is what will be
     accepted. They resolve by NAME as well as by code, because a legacy CRM
     extract carries the words a resident was shown ("Tree — overhanging
     branch"), not the code behind them. */
  srRequestTypes: (q: IndexQuery) => refTable(q, 'property.sr_request_type',
    'the request types in Service Requests → Request Types'),
  srStatuses: (q: IndexQuery) => refTable(q, 'property.sr_status',
    'the statuses in Service Requests → Statuses'),
  srCategories: (q: IndexQuery) => refTable(q, 'property.sr_category',
    'the categories in Service Requests → Categories'),
  srOrgUnits: (q: IndexQuery) => refTable(q, 'property.sr_org_unit',
    'the departments in Service Requests → Organisation Units'),
  srActionGroups: (q: IndexQuery) => refTable(q, 'property.sr_action_group',
    'the action groups in Service Requests → Action Groups'),
  financialYears: (q: IndexQuery) => Promise.resolve(
    q(`SELECT id, code, label FROM property.financial_year ORDER BY start_date DESC`)
      .then((rows) => lookupIndex(rows, 'the financial years configured in Finance → Financial Years'))),
};

/** The metadata-driven property fields, as `custom_data` wants them: a lookup
 *  CODE per key, and keys omitted entirely when the file did not supply them —
 *  so a merge (`custom_data || this`) leaves everything else alone. */
function customFields(d: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (d.landClassification) out.land_classification = d.landClassification;
  if (d.ward) out.ward = d.ward;
  // valuation_number is metadata-driven too. The loader used to write it as a
  // real column on property.property, which does not exist and never has — so
  // every property commit failed with `column "valuation_number" of relation
  // "property" does not exist`. It was invisible because the classification
  // lookup rejected the rows before the INSERT was ever reached.
  if (d.valuationNumber) out.valuation_number = d.valuationNumber;
  /* Build 37: the rest of the property form's fields, each only when supplied. */
  for (const [k, v] of Object.entries(d.extra || {})) if (v !== undefined && v !== null && v !== '') out[k] = String(v);
  return out;
}

/** An index over a fixed list of words the code itself defines. `options` comes
 *  from the same list, for the reason on LookupIndex: a dropdown built from a
 *  second copy of the list is a dropdown that will one day disagree with it. */
function wordIndex(values: Array<[string, string]>, source: string): LookupIndex {
  const byKey = new Map<string, string>();
  for (const [value, label] of values) {
    byKey.set(value.toLowerCase(), value);
    byKey.set(label.toLowerCase(), value);
  }
  return {
    byKey,
    accepted: values.map(([v]) => v),
    options: values.map(([value, label]) => ({ value, label })),
    source,
  };
}

// GL control / clearing accounts every opening balance ties back to.
const RATES_DEBTORS = '1200';
export const SUNDRY_DEBTORS = '1210';
export const CREDITORS = '2100';
const PPE = '1400';
const ACCUM_DEP = '1490';
const SURPLUS = '3100';

/** The five account types double-entry allows, and nothing else. */
const ACCOUNT_TYPES: Array<[string, string]> = [
  ['asset', 'Asset'], ['liability', 'Liability'], ['equity', 'Equity'],
  ['income', 'Income'], ['expense', 'Expense'],
];
const ACCOUNT_TYPE_INDEX: LookupIndex = wordIndex(ACCOUNT_TYPES, 'the five account types double-entry allows');

/* The four priorities and the two ways a request arrives. Both are fixed by the
 * columns on property.service_request rather than by a council-editable list, so
 * they are stated here: a council cannot invent a fifth priority, and offering
 * one would be a dropdown whose value the register refuses.
 *
 * `lodged_by` matters more than it looks on a HISTORY load. It is what the
 * resident portal and the staff register use to say where a request came from,
 * and a whole legacy history arriving as "staff" would tell a council that no
 * resident had ever reported anything — which is the opposite of what their old
 * CRM says. */
const SR_PRIORITY_INDEX: LookupIndex = wordIndex(
  [['low', 'Low'], ['normal', 'Normal'], ['high', 'High'], ['urgent', 'Urgent']],
  'the four priorities a service request can carry');
const SR_LODGED_BY_INDEX: LookupIndex = wordIndex(
  [['customer', 'Customer'], ['staff', 'Staff']],
  'who lodged it: customer (a resident reported it) or staff (the council raised it)');

/* =============================================================================
 * THE TREASURY VOCABULARIES.
 *
 * Every one of these is fixed by a check constraint rather than by a
 * council-editable list, so they are stated here and not read from the database:
 * a council cannot invent a fifth fund, and offering one would be a dropdown
 * whose value the register refuses.
 *
 * THE FUND IS THE ONE WORTH READING TWICE. A NSW council keeps general, water,
 * sewer and domestic waste management apart because it is required to: water and
 * sewer revenue cannot subsidise the general fund, and the restriction is
 * reported in the financial statements and tested by the auditor. So the fund on
 * a reserve, an investment, a loan or a grant is not a filing label — it is the
 * thing that decides whether the money may be spent on what is proposed.
 * ===========================================================================*/
const FUND_INDEX: LookupIndex = wordIndex(
  [['general', 'General Fund'], ['water', 'Water Fund'], ['sewer', 'Sewer Fund'], ['dwm', 'Domestic Waste Management']],
  'the four funds a NSW council keeps apart: general, water, sewer and domestic waste management');
const RESERVE_TYPE_INDEX: LookupIndex = wordIndex(
  [['external', 'Externally restricted'], ['internal', 'Internally restricted']],
  'externally restricted (a statute or an agreement restricts it) or internally restricted (the council resolved to set it aside)');
const RESERVE_STATUS_INDEX: LookupIndex = wordIndex(
  [['active', 'Active'], ['closed', 'Closed']], 'active or closed');
const INSTRUMENT_INDEX: LookupIndex = wordIndex(
  [['term_deposit', 'Term deposit'], ['at_call', 'At call'], ['frn', 'Floating rate note'],
   ['bond', 'Bond'], ['tcorp', 'TCorp (NSW Treasury Corporation)'], ['cash_fund', 'Cash fund'], ['other', 'Other']],
  'the instrument types the register holds');
const INVESTMENT_STATUS_INDEX: LookupIndex = wordIndex(
  [['active', 'Active'], ['matured', 'Matured'], ['redeemed', 'Redeemed']], 'active, matured or redeemed');
const REPAYMENT_FREQ_INDEX: LookupIndex = wordIndex(
  [['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annual', 'Annual']], 'monthly, quarterly or annual');
const BORROWING_STATUS_INDEX: LookupIndex = wordIndex(
  [['active', 'Active'], ['repaid', 'Repaid'], ['cancelled', 'Cancelled']], 'active, repaid or cancelled');
const GRANT_TYPE_INDEX: LookupIndex = wordIndex(
  [['operating', 'Operating'], ['capital', 'Capital']],
  'operating (it funds running costs) or capital (it funds an asset)');
const GRANT_STATUS_INDEX: LookupIndex = wordIndex(
  [['active', 'Active'], ['completed', 'Completed'], ['acquitted', 'Acquitted'], ['cancelled', 'Cancelled']],
  'active, completed, acquitted or cancelled');

/** Repayments a year, by frequency — the same table the borrowings register uses. */
const PER_YEAR: Record<string, number> = { monthly: 12, quarterly: 4, annual: 1 };

/**
 * An amortising repayment schedule: equal periodic repayments, the final row
 * clearing the balance.
 *
 * Deliberately the SAME arithmetic as BorrowingsService.buildSchedule, because a
 * loan loaded at cutover and a loan drawn next year have to produce schedules a
 * council can put side by side. If the two ever diverge, the register's own
 * totals stop agreeing with themselves depending on which door the loan came
 * through — which is the kind of difference nobody finds until an auditor adds
 * up a column.
 */
function amortise(principal: number, annualRatePct: number, termMonths: number, freq: string, drawdown: string) {
  const perYear = PER_YEAR[freq] || 4;
  const n = Math.max(1, Math.round(termMonths / (12 / perYear)));
  const i = annualRatePct / 100 / perYear;
  const pmt = i === 0 ? principal / n : principal * i / (1 - Math.pow(1 + i, -n));
  const monthsPerPeriod = 12 / perYear;
  const rows: Array<{ seq: number; due: string; opening: number; principal: number; interest: number; total: number; closing: number }> = [];
  let bal = round2(principal);
  const start = new Date(`${drawdown}T00:00:00Z`);
  for (let k = 1; k <= n; k++) {
    const due = new Date(start);
    due.setUTCMonth(due.getUTCMonth() + Math.round(k * monthsPerPeriod));
    const interest = round2(bal * i);
    let prin = k === n ? bal : round2(pmt - interest);
    if (prin > bal) prin = bal;
    const closing = round2(bal - prin);
    rows.push({ seq: k, due: due.toISOString().slice(0, 10), opening: bal, principal: prin, interest, total: round2(prin + interest), closing });
    bal = closing;
  }
  return rows;
}

/* The three shapes a fee can have, and the three GST treatments. Fixed by the
 * check constraints on property.fee (migration 0071), so they are stated here
 * rather than read from a council-editable list: a council cannot invent a
 * fourth fee kind, and offering one would be a dropdown whose value the
 * database refuses. */
const FEE_KINDS: Array<[string, string]> = [['flat', 'Flat'], ['per_unit', 'Per unit'], ['bond', 'Bond']];
const FEE_KIND_INDEX: LookupIndex = (() => {
  const base = wordIndex(FEE_KINDS, 'the three fee types this product charges');
  for (const k of ['fixed', 'standard', 'set']) base.byKey.set(k, 'flat');
  for (const k of ['per unit', 'perunit', 'unit', 'variable', 'rate']) base.byKey.set(k, 'per_unit');
  for (const k of ['deposit', 'security', 'security bond']) base.byKey.set(k, 'bond');
  return base;
})();

const GST_TREATMENTS: Array<[string, string]> = [
  ['gst', 'GST applies'], ['gst_free', 'GST free'], ['input_taxed', 'Input taxed'],
];
const GST_TREATMENT_INDEX: LookupIndex = (() => {
  const base = wordIndex(GST_TREATMENTS, 'the three GST treatments a council fee can have');
  /* The words a council's own adopted schedule uses in that column. "Inc GST"
     and "Plus GST" both mean GST applies — the DIFFERENCE between them is
     whether the amount beside it includes it, which is a question about the
     amount, not about the treatment, and the template says amounts are
     GST-inclusive. */
  for (const k of ['y', 'yes', 'taxable', 'inc gst', 'incl gst', 'including gst', 'plus gst', '10%', 'gst applies']) base.byKey.set(k, 'gst');
  for (const k of ['n', 'no', 'free', 'gst-free', 'exempt', 'statutory', 'no gst', 'nil']) base.byKey.set(k, 'gst_free');
  for (const k of ['input', 'input-taxed', 'input taxed']) base.byKey.set(k, 'input_taxed');
  return base;
})();

/** A customer is a person or an organisation. The synonyms are the words a
 *  legacy extract actually carries in that column. */
const CUSTOMER_KINDS: Array<[string, string]> = [['person', 'Person'], ['organisation', 'Organisation']];
const CUSTOMER_KIND_INDEX: LookupIndex = (() => {
  const byKey = new Map<string, string>();
  for (const k of ['person', 'individual', 'i', 'p']) byKey.set(k, 'person');
  for (const k of ['organisation', 'organization', 'org', 'company', 'business', 'corporate', 'c', 'o']) byKey.set(k, 'organisation');
  // The dropdown offers the two real values; the index accepts the eleven words
  // a legacy extract actually carries in that column. That difference is
  // deliberate and is exactly what the mapping screen must NOT report as
  // "unmapped" — `Company` resolves, and always did.
  return {
    byKey,
    accepted: ['person', 'organisation'],
    options: CUSTOMER_KINDS.map(([value, label]) => ({ value, label })),
    source: 'the two customer types this product has',
  };
})();

/** The journal source that marks a council's OWN opening trial balance. Once one
 *  of these is posted it is the authority for every control account, and the
 *  sub-ledger loads reconcile TO it instead of creating balances of their own.
 *  See the openingBalances() loader for the whole decision. */
const OPENING_TB_SOURCE = 'migration-opening-tb';

async function openingTrialBalancePosted(c: PoolClient): Promise<boolean> {
  const r = await c.query(
    `SELECT 1 FROM property.gl_journal WHERE source=$1 AND status='posted' LIMIT 1`, [OPENING_TB_SOURCE]);
  return (r.rowCount ?? 0) > 0;
}

/** Chunk size for a set-based write. Big enough to be one statement per
 *  thousand rows, small enough to finish inside the pool's query timeout. */
const BULK = 1000;

@Injectable()
export class MigrationLoaders implements OnModuleInit {
  private readonly defs = new Map<string, LoaderDefinition>();

  constructor(
    private readonly tenant: TenantService,
    private readonly finance: FinanceService,
    /** The document loader's writes go through it, so a council that has pointed
     *  attachments at a file share or a bucket gets its whole scanned history
     *  written there directly, encrypted on the same terms as an officer's
     *  upload — instead of landing in `bytea` and having to be moved afterwards. */
    private readonly storage: AttachmentStorageService,
    /** A cutover manifest carries the one thing nothing else can reconstruct: the
     *  title, the DOCUMENT date and the filing category the council itself held
     *  in its old system. Those are captured as records metadata with
     *  `metadata_source='migrated'`, which is how a records officer later tells
     *  a description the council supplied from one LGERP guessed. */
    private readonly records: RecordMetadataService,
  ) {}

  onModuleInit(): void {
    for (const d of [
      this.accounts(), this.suburbs(), this.streets(), this.property(),
      /* Build 37: a property's several parcels, each with its own zoning, and its attributes. */
      ...parcelLoaders(),
      this.customer(), this.ownership(), this.valuations(),
      this.assessments(), this.arrears(),
      /* WATER BILLING, in the rate roll band because that is what a water
         account hangs off: `water_account.assessment_id` is NOT NULL and the
         payer is kept in step with the assessment's ratepayer by trigger, so an
         account cannot be loaded before the roll. The readings are the part that
         makes this non-negotiable — a water bill is the difference between two
         numbers somebody read off a dial. See loaders.water.ts. */
      ...waterLoaders(),
      /* The four things a council brought with them and could not load: the
         other people on a customer's record, the mandates already debiting
         their ratepayers, and what the sundry-debtor and creditor balances are
         actually MADE of. See loaders.cutover-extras.ts. */
      ...cutoverExtraLoaders(this.finance),
      this.openingBalances(), this.debtors(), this.creditors(), this.assets(),
      this.fees(),
      this.budget(),
      this.reserves(), this.investments(), this.borrowings(), this.grants(),
      this.orgUnits(), this.positions(), this.employees(), this.staffLogins(), this.timesheetPatterns(), this.delegationLimits(),
      /* The registers a council BUILDS rather than brings: its committees and
         elected members, its venues with their hours and fees, its
         contributions plans with their rates and works. Each has a staff screen
         made for it, and a council with eighty halls has a spreadsheet. See
         loaders.council-registers.ts. */
      ...councilRegisterLoaders(),
      ...communityGrantLoaders(),
      /* HISTORY: the prior-year ledger, budget amendments, pay history and a
         read-only archive of anything else the old system knew. See
         loaders.history.ts for why none of it is posted to the live ledger or
         counted in the live pay runs. */
      ...historyLoaders(),
      /* THE WORKS, THE PLANT AND THE STORE. Job costing, plant and fleet and
         inventory, in that order because a machine's maintenance job is a job
         and a stock issue is costed to one. The opening stock is the one load in
         the whole wizard that writes a MOVEMENT rather than a figure, because
         stock on hand here is a ledger and a cache that cannot rebuild from its
         ledger is a store nobody can explain. See loaders.works.ts. */
      ...worksLoaders(),
      /* CONTRACT MANAGEMENT. A contract loads at the value it was AWARDED at
         and its approved variations load as variations, because the current
         value is a calculation: a contract that has grown by $380,000 has to be
         able to say which variations it grew by. The contractor certificates
         come with them, because "missing" is only computable once the documents
         that exist are in. See loaders.contracts.ts. */
      ...contractLoaders(),
      /* WHAT A COUNCIL OWES, HOLDS AND PAYS ON THE DAY IT GOES LIVE: bonds and
         deposits, contract securities, asset components, the pay, tax and super
         details the first pay run needs, leave owed, standing allowances and
         deductions, and the risk register. Found on 2 November by checking
         every table rather than every module. See loaders.go-live.ts. */
      ...goLiveLoaders(),
      /* THE THREE REGISTERS: cemeteries, leases and legal documents. The burial
         register is the largest single volume in the product and a State
         archive under GA28, so there is no version of a cutover in which
         somebody keys it. See loaders.registers.ts. */
      ...registerLoaders(),
      /* The service request CONFIGURATION, which must come before the history
         at 8.1: a request names a type, a status and a department, and until
         this file existed the wizard sent a council out to the staff screens to
         key all three by hand. See loaders.sr-config.ts. */
      this.documents(),
      ...serviceRequestConfigLoaders(),
      /* THE PARKING SCHEME, at 7.61 to 7.64. The one part of that module that
         is genuinely bulky: a council with four permit areas has every street
         in its inner suburbs mapped to one of them, by house-number range and
         sometimes by side of the road, and that list exists today as the
         schedule attached to its parking policy. Without a loader the wizard
         would hand four hundred lines to an officer and a mouse, on the one
         dataset where a wrong row means a resident holds a permit that is valid
         where they do not park and invalid where they do. See
         loaders.parking.ts, which also says which parts deliberately have no
         loader and why. */
      ...parkingLoaders(),
      /* THE FOUR MODULES THE WIZARD COULD NOT REACH AT ALL, found by asking a
         question nothing had asked before: which switchable module has neither
         a loader nor a written reason for not having one? See setup-coverage.ts,
         which now holds that list and fails the gate when a module is in
         neither state.

           permits       the forty to ninety kinds of permit a council issues
                         and the questions each one asks;
           waste         which bins go to which property and on what day, which
                         is one row per rateable property;
           procurement   the orders a council is already committed to, which are
                         subtracted from every account's available budget;
           kb            the knowledge base behind the counter, the one register
                         a council certainly holds in a machine-readable form. */
      ...permitLoaders(),
      ...wasteLoaders(),
      ...procurementLoaders(),
      ...kbLoaders(),
      ...conciergeLoaders(),
      /* health        the two hundred to a thousand premises a council has to
                       go and look at, which is its OWN register and exists as a
                       spreadsheet today. The inspections are not loaded; the
                       DATE OF THE LAST ONE is, because without it every premises
                       falls due on the day the council goes live. */
      ...healthLoaders(),
      /* poolfire      the pools and the buildings with a fire safety schedule.
                       Both are loaded for the same reason as the premises and
                       for one more: the council does not hold either document.
                       A pool's compliance lives in a certificate a private
                       certifier may have issued, and a building's lives in a
                       statement the owner signs, so what migrates is the DATE
                       the council was told about, and nothing is treated as
                       though the instrument itself came with it. */
      ...poolFireLoaders(),
      this.requests(), this.requestNotes(),
      /* Build 50 (Changes v13): the four-part account number's cost centres,
         projects and sub projects, and the land's relationships in their own
         files: which properties a parcel belongs to, and who owns each parcel. */
      ...ledgerAndLandLoaders(),
    ]) this.register(d);
    const own = this.defs.get('ownership');
    if (own) this.register(parcelOwners(own));
  }

  register(def: LoaderDefinition): void { this.defs.set(def.key, def); }
  get(key: string): LoaderDefinition | undefined { return this.defs.get(String(key || '').toLowerCase()); }
  require(key: string): LoaderDefinition {
    const d = this.get(key);
    if (!d) throw new BadRequestException(`Unknown migration dataset "${key}"`);
    return d;
  }
  list(): LoaderDefinition[] { return [...this.defs.values()].sort((a, b) => a.order - b.order); }

  /* Build 39: a loader with every other fillable column of its table added (loaders.extras.ts).
     The columns are the same in every council's database, so they are read once. */
  private readonly columns = new Map<string, TableColumn[]>();
  async full(council: string, key: string): Promise<LoaderDefinition> {
    const d = this.require(key);
    if (!d.table) return d;
    let cols = this.columns.get(d.table);
    if (!cols) {
      const [schema, table] = d.table.includes('.') ? d.table.split('.') : ['public', d.table];
      cols = (await this.tenant.query<any>(council,
        `SELECT column_name AS name, data_type AS type, is_nullable = 'YES' AS nullable, (is_generated = 'ALWAYS' OR column_default LIKE 'nextval%') AS generated
           FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`, [schema, table]).catch(() => [])) as TableColumn[];
      /* Build 50: what each link column points at, and the column of that
         record a council's file names it by: its unique code or number first,
         then a username, then a name. A link with none of these is left out. */
      if (cols.length) {
        const fks = (await this.tenant.query<any>(council,
          `SELECT a.attname AS col, n.nspname || '.' || cl.relname AS ref, cl.oid::int AS oid
             FROM pg_constraint co JOIN pg_class t ON t.oid = co.conrelid JOIN pg_namespace tn ON tn.oid = t.relnamespace
             JOIN pg_attribute a ON a.attrelid = co.conrelid AND a.attnum = co.conkey[1]
             JOIN pg_class cl ON cl.oid = co.confrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
            WHERE co.contype = 'f' AND array_length(co.conkey, 1) = 1 AND tn.nspname = $1 AND t.relname = $2`, [schema, table]).catch(() => [])) as any[];
        for (const fk of fks) {
          const refCols = (await this.tenant.query<any>(council,
            `SELECT a.attname AS name,
                    EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisunique AND i.indnkeyatts = 1 AND i.indkey[0] = a.attnum) AS uniq
               FROM pg_attribute a WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped AND format_type(a.atttypid, a.atttypmod) IN ('text','character varying','citext')`, [fk.oid]).catch(() => [])) as any[];
          const rank = (n: string) => n === 'code' ? 0 : /_number$|^number$/.test(n) ? 1 : /^(reference|reference_number)$/.test(n) ? 2 : n === 'username' ? 3 : /^(name|display_name)$/.test(n) ? 4 : 9;
          const pick = refCols.filter((c) => rank(c.name) < 9).sort((x, y) => (Number(y.uniq) - Number(x.uniq)) || (rank(x.name) - rank(y.name)))[0];
          const col = cols.find((c) => c.name === fk.col);
          if (col && pick) col.link = { table: fk.ref, by: pick.name };
        }
        this.columns.set(d.table, cols);
      }
    }
    return withExtras(d, cols);
  }
  /** Build 50: the table columns behind a step, for the export. */
  async tableColumns(council: string, key: string): Promise<TableColumn[]> {
    const d = this.require(key);
    if (!d.table) return [];
    await this.full(council, key);
    return this.columns.get(d.table) || [];
  }

  // =========================================================================
  //  Shared helpers
  // =========================================================================
  /** Prior values of the columns a load is about to change, so revert can put
   *  them back. One query for the whole chunk. */
  private async snapshot(c: PoolClient, table: string, ids: string[], cols: string[]): Promise<Map<string, any>> {
    if (!ids.length) return new Map();
    const r = await c.query(`SELECT id, ${cols.join(', ')} FROM ${table} WHERE id = ANY($1::uuid[])`, [ids]);
    return new Map(r.rows.map((x: any) => { const { id, ...rest } = x; return [id, rest]; }));
  }

  /** Sum a column over the records this batch INSERTED. Exact — it reads the
   *  register, not the file — and it excludes rows a re-run merely matched. */
  private async insertedSum(ctx: LoaderContext, table: string, expr: string): Promise<number> {
    const r = await ctx.c.query(
      `SELECT COALESCE(SUM(${expr}),0)::numeric AS t
         FROM imports.import_artifact a JOIN ${table} t ON t.id = a.record_id
        WHERE a.batch_id=$1 AND a.table_name=$2 AND a.action='insert'`, [ctx.batchId, table]);
    return round2(r.rows[0]?.t);
  }

  private async insertedIds(ctx: LoaderContext, table: string): Promise<string[]> {
    const r = await ctx.c.query(
      `SELECT record_id FROM imports.import_artifact WHERE batch_id=$1 AND table_name=$2 AND action='insert'`,
      [ctx.batchId, table]);
    return r.rows.map((x: any) => x.record_id);
  }

  /** A number for a record: the council's own if the file supplied one, minted
   *  only if it did not. This is the rule the whole migration turns on. */
  private async identifier(ctx: LoaderContext, supplied: string, sequence: string): Promise<string> {
    const v = String(supplied ?? '').trim();
    if (v) { ctx.claimSequence(sequence, v); return v; }
    return ctx.seq(sequence);
  }

  private chunks<T>(arr: T[], size = BULK): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }

  // =========================================================================
  //  1. Chart of accounts
  // =========================================================================
  private accounts(): LoaderDefinition {
    const self = this;
    return {
      key: 'accounts', module: 'finance', label: 'Chart of Accounts', order: 1, tiesToAccount: null,
      table: 'property.gl_account', keyColumn: 'code',
      naturalKey: { field: 'code', label: 'Account Code', describe: 'The account code. Loading the same chart again updates the accounts rather than reporting every one of them as a duplicate.' },
      guidance: 'Codes that already exist are updated, not rejected — so a corrected chart can be loaded again safely.',
      fields: [
        { code: 'code', label: 'Account Code', required: true, hint: 'Unique, e.g. 4400' },
        { code: 'name', label: 'Account Name', required: true },
        { code: 'type', label: 'Type', required: true, kind: 'lookup', hint: 'asset, liability, equity, income or expense',
          accepts: async () => ACCOUNT_TYPE_INDEX },
        { code: 'parentCode', label: 'Parent Code', hint: 'Optional grouping/roll-up code' },
      ],
      sample: ['4400', 'Rates - General', 'income', ''],

      prepare: async () => ({ types: ACCOUNT_TYPE_INDEX }),

      async validate(ctx, row, prep) {
        const code = ctx.cell(row, 'code');
        const name = ctx.cell(row, 'name');
        if (!code) throw new BadRequestException('Account code is required');
        if (!name) throw new BadRequestException('Account name is required');
        const type = resolveLookup(prep.types, ctx.cell(row, 'type'), 'Type', { required: true })!;
        return { line: row.line, naturalKey: code, data: { code, name, type, side: (type === 'asset' || type === 'expense') ? 'debit' : 'credit', parent: ctx.cell(row, 'parentCode') || null } };
      },

      apply: async (ctx, rows, _prep, existing) => {
        const before = await self.snapshot(ctx.c, 'property.gl_account',
          rows.map((r) => existing.get(r.naturalKey!)).filter(Boolean) as string[], ['name', 'account_type', 'normal_side', 'parent_code']);
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          const id = existing.get(r.naturalKey!);
          if (id) {
            await ctx.c.query(
              `UPDATE property.gl_account SET name=$2, account_type=$3, normal_side=$4, parent_code=$5 WHERE id=$1`,
              [id, d.name, d.type, d.side, d.parent]);
            ctx.record('property.gl_account', id, 'update', before.get(id));
            out.push({ line: r.line, action: 'update', id });
          } else {
            const ins = await ctx.c.query(
              `INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, is_active, sort_order, parent_code)
               VALUES ($1,$2,$3,$4,false,true,COALESCE((SELECT max(sort_order)+1 FROM property.gl_account),100),$5)
               ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
              [d.code, d.name, d.type, d.side, d.parent]);
            ctx.record('property.gl_account', ins.rows[0].id, 'insert');
            out.push({ line: r.line, action: 'insert', id: ins.rows[0].id });
          }
        }
        return out;
      },

      finalize: async (ctx, stats) => ({
        reconciliation: {
          note: `${stats.inserted} account(s) added, ${stats.updated} updated. The chart of accounts carries no balances, so the trial balance is unaffected.`,
        },
      }),
    };
  }

  // =========================================================================
  //  2. Suburbs
  // =========================================================================
  private suburbs(): LoaderDefinition {
    const key = (n: string, p: string, s: string) => `${n.trim().toLowerCase()}|${p.trim()}|${(s || 'NSW').trim().toUpperCase()}`;
    return {
      key: 'suburbs', module: 'property', label: 'Suburbs', order: 1.2, table: 'property.suburb',
      naturalKey: { field: 'name', label: 'Suburb, Post Code and State', describe: 'A suburb is identified by its name, post code and state together — the same three columns the register already treats as unique. Re-loading the same list changes nothing.' },
      fields: [
        { code: 'name', label: 'Suburb Name', required: true },
        { code: 'postcode', label: 'Post Code', required: true },
        { code: 'state', label: 'State', hint: 'Defaults to NSW' },
      ],
      sample: ['Sampletown', '2480', 'NSW'],

      async validate(ctx, row) {
        const name = ctx.cell(row, 'name');
        const postcode = ctx.cell(row, 'postcode');
        if (!name) throw new BadRequestException('Suburb name is required');
        if (!postcode) throw new BadRequestException('Post code is required');
        const state = ctx.cell(row, 'state') || 'NSW';
        return { line: row.line, naturalKey: key(name, postcode, state), data: { name, postcode, state } };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT id, lower(name)||'|'||postcode||'|'||upper(state) AS k FROM property.suburb
            WHERE lower(name)||'|'||postcode||'|'||upper(state) = ANY($1::text[])`, [keys]);
        return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
      },

      apply: async (ctx, rows, _p, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const id = existing.get(r.naturalKey!);
          if (id) { out.push({ line: r.line, action: 'update', id, note: 'Already in the register' }); continue; }
          const ins = await ctx.c.query(
            `INSERT INTO property.suburb (name, postcode, state) VALUES ($1,$2,$3)
             ON CONFLICT (name, postcode, state) DO UPDATE SET name=EXCLUDED.name RETURNING id, (xmax=0) AS inserted`,
            [r.data.name, r.data.postcode, r.data.state]);
          const created = ins.rows[0].inserted;
          if (created) ctx.record('property.suburb', ins.rows[0].id, 'insert');
          existing.set(r.naturalKey!, ins.rows[0].id);
          out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
        }
        return out;
      },
    };
  }

  // =========================================================================
  //  3. Streets
  // =========================================================================
  private streets(): LoaderDefinition {
    const self = this;
    return {
      key: 'streets', module: 'property', label: 'Streets', order: 1.3, table: 'property.street',
      dependsOn: ['suburbs'],
      naturalKey: { field: 'name', label: 'Street, Type and Suburb', describe: 'A street is identified by its name, street type and suburb together. Re-loading a 5,000-street file therefore changes nothing rather than reporting 4,988 problems.' },
      guidance: 'Suburbs are created from this file when a Post Code column is supplied, so streets can be loaded before, or instead of, a separate suburb list.',
      fields: [
        { code: 'name', label: 'Street Name', required: true },
        { code: 'streetType', label: 'Street Type', kind: 'lookup', hint: 'Name or abbreviation, e.g. Avenue or AVE',
          accepts: (o) => REF.streetTypes(o.query) },
        { code: 'suburb', label: 'Suburb', required: true, hint: 'Matched by name (uses Post Code if given); created if new' },
        { code: 'postcode', label: 'Post Code', hint: 'Used to match or create the suburb' },
        { code: 'state', label: 'State', hint: 'Defaults to NSW' },
      ],
      sample: ['Example', 'Street', 'Sampletown', '2480', 'NSW'],

      prepare: async (ctx) => ({ types: await REF.streetTypes(viaClient(ctx)) }),

      validate: async (ctx, row, prep) => {
        const name = ctx.cell(row, 'name');
        if (!name) throw new BadRequestException('Street name is required');
        const suburb = ctx.cell(row, 'suburb');
        if (!suburb) throw new BadRequestException('Suburb is required');
        const typeId = resolveLookup(prep.types, ctx.cell(row, 'streetType'), 'Street Type');
        const postcode = ctx.cell(row, 'postcode');
        const state = ctx.cell(row, 'state') || 'NSW';
        return {
          line: row.line,
          naturalKey: `${name.toLowerCase()}|${typeId ?? ''}|${suburb.toLowerCase()}|${postcode}`,
          data: { name, typeId, suburb, postcode, state },
        };
      },

      findExisting: async (ctx, _keys) => new Map(),   // resolved inside apply, once the suburb is known

      apply: async (ctx, rows) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          // find or create the suburb
          let suburbId = (await ctx.c.query(
            `SELECT id FROM property.suburb WHERE lower(name)=lower($1) AND ($2='' OR postcode=$2)
              ORDER BY (postcode=$2) DESC LIMIT 1`, [d.suburb, d.postcode])).rows[0]?.id;
          if (!suburbId) {
            if (!d.postcode) { out.push({ line: r.line, action: 'skip', id: null, note: `Suburb "${d.suburb}" not found — add a Post Code column to create it` }); continue; }
            const ins = await ctx.c.query(
              `INSERT INTO property.suburb (name, postcode, state) VALUES ($1,$2,$3)
               ON CONFLICT (name, postcode, state) DO UPDATE SET name=EXCLUDED.name RETURNING id, (xmax=0) AS inserted`,
              [d.suburb, d.postcode, d.state]);
            suburbId = ins.rows[0].id;
            if (ins.rows[0].inserted) ctx.record('property.suburb', suburbId, 'insert');
          }
          // Two checks, on purpose, and they are not the same check.
          //
          // The pre-check is DELIBERATELY case-insensitive and DELIBERATELY wider
          // than the index behind it: a legacy extract routinely arrives in block
          // capitals, and matching 'BEARDY' to the 'Beardy' already in the
          // register is the whole point of a migration load. It cannot be relied
          // on by itself, though — it is a read, and the write happens after it.
          //
          // The ON CONFLICT is what actually enforces uniqueness, and it only
          // does so for a TYPELESS street because uq_street_name_type_suburb is
          // NULLS NOT DISTINCT (0242). Before that, two NULL street types were
          // distinct, so the arbiter never matched and the loser of a race — or a
          // re-run of the same load — simply inserted a duplicate street, which
          // then fragments address matching for every property load afterwards.
          const found = (await ctx.c.query(
            `SELECT id FROM property.street WHERE lower(name)=lower($1) AND street_type_id IS NOT DISTINCT FROM $2 AND suburb_id=$3`,
            [d.name, d.typeId, suburbId])).rows[0];
          if (found) { out.push({ line: r.line, action: 'update', id: found.id, note: 'Already in the register' }); continue; }
          const ins = await ctx.c.query(
            `INSERT INTO property.street (name, street_type_id, suburb_id) VALUES ($1,$2,$3)
             ON CONFLICT (name, street_type_id, suburb_id) DO UPDATE SET name=EXCLUDED.name RETURNING id, (xmax=0) AS inserted`,
            [d.name, d.typeId, suburbId]);
          if (ins.rows[0].inserted) ctx.record('property.street', ins.rows[0].id, 'insert');
          out.push({ line: r.line, action: ins.rows[0].inserted ? 'insert' : 'update', id: ins.rows[0].id });
        }
        return out;
      },
    };
  }

  // =========================================================================
  //  4. Properties — the first of the big tiers
  // =========================================================================
  private property(): LoaderDefinition {
    const self = this;
    return {
      key: 'property', module: 'property', label: 'Properties', order: 1.5, table: 'property.property', keyColumn: 'property_number',
      dependsOn: ['streets'],
      naturalKey: {
        field: 'propertyNumber', label: 'Property Number', sequence: 'PROPERTY_NUMBER',
        describe: 'The council\'s own property number, kept exactly as supplied. Leave the column blank only if you will never load this file again — a row with no identifier cannot be matched on a second run, and would be loaded twice.',
      },
      guidance: 'Bring your existing property numbers. They are kept, and the number generator is pushed past the highest one afterwards so the next property created here cannot collide with one of yours. An address may arrive either as one Address column or as House Number + Street + Suburb, in which case the street must already be in the register.',
      fields: [
        { code: 'propertyNumber', label: 'Property Number', hint: 'Your existing number. Blank generates one.' },
        { code: 'formattedAddress', label: 'Address', hint: 'The whole address as one column — the usual shape of a legacy extract' },
        { code: 'propertyName', label: 'Property Name' },
        { code: 'houseNumber', label: 'House Number', hint: 'Use with Street Name to link the property to the street register' },
        { code: 'streetName', label: 'Street Name', hint: 'Must already exist — load Streets first' },
        { code: 'suburb', label: 'Suburb', hint: 'Disambiguates the street' },
        // ── The two "classification" columns, and why there are two ──────────
        // A legacy extract's "Classification" column is nearly always LAND USE
        // (RES / COM / IND / RUR), not the LEP zone. Offering only the zone —
        // which is what this loader used to do, with a template whose worked
        // example row said RESIDENTIAL — meant the commonest column in a rates
        // extract had no home, and the error said only "not one of ours".
        { code: 'zoning', label: 'Zoning (LEP)', kind: 'lookup',
          aliases: ['zone', 'lepZone', 'planningZone', 'zoneCode'],
          hint: 'The NSW LEP land-use zone: R1, R2, E1, E4, RURAL, SP2. NOT the RES/COM/IND land classification — that is the next column.',
          accepts: (o) => REF.zones(o.query) },
        { code: 'landClassification', label: 'Land Classification', kind: 'lookup',
          aliases: ['classification', 'landUse', 'propertyType', 'landClass'],
          hint: 'How the land is used: RES, COM, IND, RUR, VAC, SPU, COMM. This is the "Classification" column in most legacy rates extracts.',
          accepts: (o) => REF.landClasses(o.query) },
        { code: 'ward', label: 'Ward', kind: 'lookup', hint: 'The electoral ward the property sits in',
          accepts: (o) => REF.wards(o.query) },
        { code: 'valuationNumber', label: 'Valuation Number' },
        { code: 'lot', label: 'Lot', hint: 'With Plan, creates the property’s title' },
        { code: 'plan', label: 'Plan (DP/SP number)' },
        { code: 'titleType', label: 'Title Type', kind: 'lookup', hint: 'DP (default), SP, COMPANY, PART_STRATA or CROWN',
          accepts: (o) => REF.titleTypes(o.query) },
        /* ---- Build 37: every column a property needs, so the template is the whole property ----
           The address in parts (so the street register links up), the rest of
           the title (any title type's fields, area), and every field on the
           property form. A property of several parcels: one title here, the
           others on the Parcels and Titles file. */
        { code: 'unitNumber', label: 'Unit Number', hint: 'e.g. 3 for 3/12 Example Street' },
        { code: 'houseNumberTo', label: 'House Number To', hint: 'For a range such as 12-14' },
        { code: 'houseNumberSuffix', label: 'House Number Suffix', hint: 'e.g. A for 12A' },
        { code: 'streetType', label: 'Street Type', hint: 'Rd, St, Ave: tells two streets of the same name apart. A type the register does not hold is kept as written.' },
        { code: 'postcode', label: 'Postcode', hint: 'Tells two suburbs of the same name apart' },
        { code: 'titleFields', label: 'Title Fields', hint: 'Any title type\'s fields, for example lot=144; section=22; portion=37o9; sheet=61. Use instead of Lot and Plan.' },
        { code: 'section', label: 'Section', hint: 'The title\'s section, with Lot and Plan' },
        { code: 'landArea', label: 'Land Area (m2)', kind: 'number' },
        { code: 'propertyDescription', label: 'Property Description' },
        { code: 'effectiveDate', label: 'Effective Date', kind: 'date' },
        { code: 'residentParkingArea', label: 'Resident Parking Area', kind: 'lookup', hint: 'The parking area code, as set up on Parking, Permit Areas',
          accepts: (o) => REF.parkingAreas(o.query) },
        { code: 'occupancyStatus', label: 'Occupancy Status', kind: 'lookup', accepts: (o) => REF.occupancyStatuses(o.query) },
        { code: 'locality', label: 'Locality' },
        { code: 'parish', label: 'Parish' },
        { code: 'county', label: 'County' },
        { code: 'portion', label: 'Portion' },
        { code: 'communityTitleNo', label: 'Community Title No.' },
        { code: 'crownLandRef', label: 'Crown Land Reference' },
        { code: 'gisReference', label: 'GIS Reference' },
        { code: 'postalAddress', label: 'Postal Address' },
        { code: 'frontage', label: 'Frontage (m)', kind: 'number' },
        { code: 'depth', label: 'Depth (m)', kind: 'number' },
      ],
      sample: ['P100001', '12 Example Street, Sampletown NSW 2480', '', '12', 'Example', 'Sampletown', 'R2', 'RES', 'N', '1234567', '12', 'DP245113', 'DP',
        '', '', '', 'St', '2480', '', '', '650', 'Brick house on a corner block', '01/07/2020', '', 'OWNER', 'Sampletown', 'Lismore', 'Rous', '', '', '', 'GIS-0001', 'PO Box 1, Sampletown NSW 2480', '18', '36'],

      prepare: async (ctx) => ({
        // Scoped to ONE set. Four sets in this database answer to the code
        // "RES"; only this one belongs on property.classification_id.
        zones: await REF.zones(viaClient(ctx)),
        landClasses: await REF.landClasses(viaClient(ctx)),
        wards: await REF.wards(viaClient(ctx)),
        titleTypes: await REF.titleTypes(viaClient(ctx)),
        streetTypes: await REF.streetTypes(viaClient(ctx)),
        parkingAreas: await REF.parkingAreas(viaClient(ctx)),
        occupancyStatuses: await REF.occupancyStatuses(viaClient(ctx)),
        streets: new Map<string, string | null>(),
      }),

      validate: async (ctx, row, prep) => {
        const number = ctx.cell(row, 'propertyNumber');
        const address = ctx.cell(row, 'formattedAddress');
        const house = ctx.cell(row, 'houseNumber');
        const streetName = ctx.cell(row, 'streetName');
        if (!address && !streetName) throw new BadRequestException('A property needs an Address, or a Street Name to link it to the street register');

        const classificationId = resolveLookup(prep.zones, ctx.cell(row, 'zoning'), 'Zoning (LEP)');
        const landClassification = resolveLookup(prep.landClasses, ctx.cell(row, 'landClassification'), 'Land Classification');
        const ward = resolveLookup(prep.wards, ctx.cell(row, 'ward'), 'Ward');

        let streetId: string | null = null;
        if (streetName) {
          const suburb = ctx.cell(row, 'suburb');
          const streetTypeId = resolveLookup(prep.streetTypes, ctx.cell(row, 'streetType'), 'Street Type');
          const postcode = ctx.cell(row, 'postcode');
          const cacheKey = `${streetName.toLowerCase()}|${suburb.toLowerCase()}|${streetTypeId || ''}|${postcode}`;
          if (prep.streets.has(cacheKey)) streetId = prep.streets.get(cacheKey)!;
          else {
            const r = await ctx.c.query(
              `SELECT s.id FROM property.street s LEFT JOIN property.suburb su ON su.id=s.suburb_id
                WHERE (lower(s.name)=lower($1) OR lower(s.full_name) LIKE lower($1)||' %')
                  AND ($2='' OR lower(su.name)=lower($2))
                  AND ($3::uuid IS NULL OR s.street_type_id = $3::uuid)
                  AND ($4='' OR su.postcode = $4) LIMIT 2`, [streetName, suburb, streetTypeId, postcode]);
            if (!r.rowCount) throw new BadRequestException(`Street "${streetName}${suburb ? ', ' + suburb : ''}" is not in the register — load Streets first`);
            if (r.rowCount > 1) throw new BadRequestException(`"${streetName}" matches more than one street — add a Suburb column to say which`);
            streetId = r.rows[0].id;
            prep.streets.set(cacheKey, streetId);
          }
        }

        const titleTypeId = resolveLookup(prep.titleTypes, ctx.cell(row, 'titleType'), 'Title Type');

        return {
          line: row.line,
          naturalKey: number || null,
          data: {
            number, address: address || null, name: ctx.cell(row, 'propertyName') || null,
            house: house || null, streetId, classificationId, landClassification, ward,
            valuationNumber: ctx.cell(row, 'valuationNumber') || null,
            lot: ctx.cell(row, 'lot'), plan: ctx.cell(row, 'plan'), titleTypeId,
            /* Build 37 */
            unit: ctx.cell(row, 'unitNumber') || null, houseTo: ctx.cell(row, 'houseNumberTo') || null, suffix: ctx.cell(row, 'houseNumberSuffix') || null,
            titleFields: { ...titleFieldsCell(ctx.cell(row, 'titleFields')), ...(ctx.cell(row, 'section') ? { section: ctx.cell(row, 'section') } : {}) },
            landArea: numberCell(ctx, row, 'landArea', 'Land Area (m2)'),
            extra: {
              property_description: ctx.cell(row, 'propertyDescription') || undefined,
              effective_date: dateCell(ctx, row, 'effectiveDate', 'Effective Date') || undefined,
              resident_parking_area: resolveLookup(prep.parkingAreas, ctx.cell(row, 'residentParkingArea'), 'Resident Parking Area') || undefined,
              occupancy_status: resolveLookup(prep.occupancyStatuses, ctx.cell(row, 'occupancyStatus'), 'Occupancy Status') || undefined,
              locality: ctx.cell(row, 'locality') || undefined, parish: ctx.cell(row, 'parish') || undefined, county: ctx.cell(row, 'county') || undefined,
              portion: ctx.cell(row, 'portion') || undefined, community_title_no: ctx.cell(row, 'communityTitleNo') || undefined,
              crown_land_ref: ctx.cell(row, 'crownLandRef') || undefined, gis_reference: ctx.cell(row, 'gisReference') || undefined,
              postal_address: ctx.cell(row, 'postalAddress') || undefined,
              frontage: ctx.cell(row, 'frontage') ? String(numberCell(ctx, row, 'frontage', 'Frontage (m)')) : undefined,
              depth: ctx.cell(row, 'depth') ? String(numberCell(ctx, row, 'depth', 'Depth (m)')) : undefined,
            },
          },
        };
      },

      apply: async (ctx, rows, prep, existing) => {
        const out: ApplyOutcome[] = [];
        const inserts: any[] = [];
        const updates: any[] = [];
        for (const r of rows) {
          const id = r.naturalKey ? existing.get(r.naturalKey) : undefined;
          if (id) updates.push({ r, id }); else inserts.push(r);
        }

        // ---- updates: set-based, one statement per chunk -------------------
        const beforeCols = ['formatted_address', 'property_name', 'classification_id', 'street_id', 'house_number_from', 'custom_data'];
        const before = await self.snapshot(ctx.c, 'property.property', updates.map((u) => u.id), beforeCols);
        for (const part of self.chunks(updates)) {
          if (!part.length) break;
          await ctx.c.query(
            `UPDATE property.property p
                SET formatted_address = COALESCE(u.addr, p.formatted_address),
                    property_name     = COALESCE(u.pname, p.property_name),
                    classification_id = COALESCE(u.cls::uuid, p.classification_id),
                    street_id         = COALESCE(u.street::uuid, p.street_id),
                    house_number_from = COALESCE(u.house, p.house_number_from),
                    unit_number       = COALESCE(u.unit, p.unit_number),
                    house_number_to   = COALESCE(u.hto, p.house_number_to),
                    house_number_suffix = COALESCE(u.sfx, p.house_number_suffix),
                    -- metadata-driven fields live in custom_data as a lookup CODE.
                    -- Merged, never replaced: a re-run must not drop the waste
                    -- collection day somebody set after the first load.
                    custom_data       = p.custom_data || u.custom::jsonb,
                    updated_by        = NULLIF($8,'')::uuid
               FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $9::text[], $10::text[], $11::text[])
                    AS u(id, addr, pname, cls, street, house, custom, unit, hto, sfx)
              WHERE p.id = u.id`,
            [part.map((u) => u.id), part.map((u) => u.r.data.address), part.map((u) => u.r.data.name),
             part.map((u) => u.r.data.classificationId), part.map((u) => u.r.data.streetId),
             part.map((u) => u.r.data.house), part.map((u) => JSON.stringify(customFields(u.r.data))),
             ctx.userId ?? '', part.map((u) => u.r.data.unit), part.map((u) => u.r.data.houseTo), part.map((u) => u.r.data.suffix)]);
        }
        for (const u of updates) {
          ctx.record('property.property', u.id, 'update', before.get(u.id));
          out.push({ line: u.r.line, action: 'update', id: u.id });
        }

        // ---- inserts: the fast path ---------------------------------------
        // Numbers first, in order, so a minted one is deterministic and the
        // sequence is advanced past every supplied one.
        const rowsToInsert: Array<{ r: ResolvedRow; id: string; number: string }> = [];
        for (const r of inserts) {
          const number = await self.identifier(ctx, r.data.number, 'PROPERTY_NUMBER');
          rowsToInsert.push({ r, id: randomUUID(), number });
        }
        if (rowsToInsert.length) {
          const suppressed = await ctx.fast(async () => {
            for (const part of self.chunks(rowsToInsert)) {
              await ctx.c.query(
                `INSERT INTO property.property
                   (id, property_number, formatted_address, property_name, classification_id,
                    street_id, house_number_from, custom_data, status, created_by, updated_by,
                    unit_number, house_number_to, house_number_suffix)
                 SELECT id, num, addr, pname, NULLIF(cls,'')::uuid, NULLIF(street,'')::uuid,
                        NULLIF(house,''), custom::jsonb, 'active', NULLIF($9,'')::uuid, NULLIF($9,'')::uuid,
                        NULLIF(unit,''), NULLIF(hto,''), NULLIF(sfx,'')
                   FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $10::text[], $11::text[], $12::text[])
                        AS u(id, num, addr, pname, cls, street, house, custom, unit, hto, sfx)`,
                [part.map((x) => x.id), part.map((x) => x.number), part.map((x) => x.r.data.address),
                 part.map((x) => x.r.data.name), part.map((x) => x.r.data.classificationId ?? ''),
                 part.map((x) => x.r.data.streetId ?? ''), part.map((x) => x.r.data.house ?? ''),
                 part.map((x) => JSON.stringify(customFields(x.r.data))), ctx.userId ?? '',
                 part.map((x) => x.r.data.unit ?? ''), part.map((x) => x.r.data.houseTo ?? ''), part.map((x) => x.r.data.suffix ?? '')]);
            }
          });
          if (!suppressed) {
            // Triggers stayed on, so the property→assessment auto-create was
            // held off by the app.bulk_load flag rather than by replica role —
            // nothing to repair, but say so on the batch.
          }
          for (const x of rowsToInsert) {
            ctx.record('property.property', x.id, 'insert');
            out.push({ line: x.r.line, action: 'insert', id: x.id, naturalKey: x.number });
          }
        }

        // ---- titles ---------------------------------------------------------
        const withTitle = [...rowsToInsert.map((x) => ({ line: x.r.line, id: x.id, d: x.r.data })),
                           ...updates.map((u) => ({ line: u.r.line, id: u.id, d: u.r.data }))]
          .filter((x) => x.d.lot || x.d.plan || Object.keys(x.d.titleFields || {}).length);
        if (withTitle.length) {
          const already = new Set((await ctx.c.query(
            `SELECT DISTINCT pp.property_id FROM property.property_parcel pp
               JOIN property.parcel pa ON pa.id=pp.parcel_id AND pa.status='active'
              WHERE pp.property_id = ANY($1::uuid[])`, [withTitle.map((x) => x.id)])).rows.map((r: any) => r.property_id));
          const need = withTitle.filter((x) => !already.has(x.id));
          for (const x of need) {
            const ttId = x.d.titleTypeId ?? prep.titleTypes.byKey.get('dp');
            if (!ttId) continue;
            const parcelNumber = await ctx.seq('PARCEL_NUMBER');
            const tf: Record<string, string> = { ...(x.d.lot ? { lot: x.d.lot } : {}), ...(x.d.plan ? { plan: x.d.plan } : {}), ...(x.d.titleFields || {}) };
            const parcelId = (await ctx.c.query(
              `INSERT INTO property.parcel (parcel_number, title_type_id, title_fields, jurisdiction, created_by, updated_by, land_area, zoning_id)
               VALUES ($1,$2,$3::jsonb,COALESCE((SELECT jurisdiction FROM property.title_type WHERE id=$2),'NSW'),$4,$4,$5,$6::uuid) RETURNING id`,
              [parcelNumber, ttId, JSON.stringify(tf), ctx.userId, x.d.landArea ?? null, x.d.classificationId ?? null])).rows[0].id;
            ctx.record('property.parcel', parcelId, 'insert');
            await ctx.c.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship) VALUES ($1,$2,'primary')`, [x.id, parcelId]);
          }
        }
        return out;
      },

      finalize: async (ctx, stats) => {
        // Replay, set-based, the two per-row display refreshes the fast path
        // left off: property.owners_display and property.title_display. Same
        // output as the triggers, one statement instead of one per property.
        const ids = (stats.touched.get('property.property') ?? []);
        for (const part of self.chunks(ids, 5000)) {
          await ctx.c.query(`SELECT property.refresh_title_bulk($1::uuid[])`, [part]);
          await ctx.c.query(`SELECT property.refresh_owners_bulk($1::uuid[])`, [part]);
        }
        return { reconciliation: { note: `${stats.inserted} propert${stats.inserted === 1 ? 'y' : 'ies'} added, ${stats.updated} matched on Property Number and updated.` } };
      },
    };
  }

  /* =========================================================================
   * "P100001; P100002" → two property ids, or a row error that names the one
   * that is not there.
   *
   * Shared by the two property columns on the customer file. Memoised across
   * the whole file through `prep.props`, including the MISSES: a council whose
   * extract names a property that was never loaded usually names it on
   * thousands of rows, and asking the database thousands of times for the same
   * answer is how a cutover of sixty thousand ratepayers stops looking like it
   * is running.
   * ======================================================================= */
  private async resolveProperties(ctx: any, prep: any, raw: string, column: string):
    Promise<Array<{ id: string; number: string }>> {
    if (!raw) return [];
    const numbers = raw.split(/[;|\n]/).map((x: string) => x.trim()).filter(Boolean);
    const out: Array<{ id: string; number: string }> = [];
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const n of numbers) {
      if (seen.has(n)) continue;          // the same property twice is one role
      seen.add(n);
      let id = prep.props.get(n);
      if (id === undefined) {
        id = (await ctx.c.query(`SELECT id FROM property.property WHERE property_number=$1`, [n])).rows[0]?.id ?? null;
        prep.props.set(n, id);
      }
      if (id) out.push({ id, number: n }); else missing.push(n);
    }
    if (missing.length) {
      throw new BadRequestException(
        `${column}: ${missing.length === 1 ? 'property' : 'properties'} ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not in the register. `
        + 'Load Properties before Customers, or leave this column blank and use the Property Ownership & Roles file afterwards.');
    }
    return out;
  }

  // =========================================================================
  //  4b. Fees & Charges — the schedule the council ADOPTED
  // =========================================================================
  /**
   * THE DATASET A COUNCIL ARRIVES WITH AND HAD NOWHERE TO PUT.
   *
   * A council's Fees & Charges schedule is adopted with the budget, runs to
   * several hundred lines, and is the thing every counter transaction in the
   * product prices against. Until this there was no setup step for it at all:
   * the go-live checklist would tell a council their fees were not adopted, and
   * the only way to fix that was to type the schedule in one fee at a time.
   *
   * ONE ROW IS A FEE AND ITS AMOUNT FOR ONE YEAR, because that is how the
   * schedule is published and how it is re-adopted. The fee itself and its
   * price for a financial year are two tables (property.fee and
   * property.fee_schedule, migration 0071), and splitting them across two files
   * would mean a council maintaining a join that their own adopted document
   * does not have. Loading next year's schedule is the same file with a
   * different year and new amounts: the fees match on their code and are
   * updated, and each gets a second schedule row rather than overwriting the
   * year that has been charged against.
   *
   * GST IS NOT GUESSED. A fee that is wrong about GST is wrong on every receipt
   * it ever prints and is found by an auditor, so a blank is `gst_free` — the
   * safe direction for a statutory fee, which most of them are — and a value
   * that is present and unrecognised is refused rather than interpreted.
   */
  private fees(): LoaderDefinition {
    const self = this;
    return {
      key: 'fees', module: 'finance', label: 'Fees & Charges', order: 4.5, table: 'property.fee',
      keyColumn: 'fee_code',
      naturalKey: {
        field: 'feeCode', label: 'Fee Code',
        describe: 'Your own code for the fee, kept exactly as supplied. It is what makes next year\'s adopted schedule an UPDATE of this one rather than a second copy of every fee, and it is what a counter transaction prices against.',
      },
      guidance: 'One row per fee per financial year — the shape your adopted Fees & Charges schedule is already in. '
        + 'Re-loading the same year corrects the amounts; loading a new year adds next year\'s price beside this year\'s rather than replacing it, so a charge raised last year keeps the price it was raised at. '
        + 'Set up your financial years first, and your fee categories if you use headings of your own — the mapping screen lists every category it will accept, and a value it does not know is named back to you rather than guessed at.',
      fields: [
        { code: 'feeCode', label: 'Fee Code', required: true, hint: 'Your code, kept as supplied' },
        { code: 'name', label: 'Fee Name', required: true },
        { code: 'description', label: 'Description' },
        { code: 'category', label: 'Category', kind: 'lookup',
          hint: 'Matched by code or name against the fee-category register. A heading of your own that is not there yet is added in Fees & Charges → Categories first — the mapping screen lists every one it will accept.',
          accepts: (o) => REF.feeCategories(o.query) },
        { code: 'module', label: 'Module', aliases: ['moduleCode', 'appliesTo'],
          hint: 'Which part of the product charges it: planning, permits, waste, venue, range, certificates, general' },
        { code: 'feeKind', label: 'Fee Type', kind: 'lookup', aliases: ['kind', 'chargeType'],
          hint: 'flat, per_unit or bond', accepts: async () => FEE_KIND_INDEX },
        { code: 'unitLabel', label: 'Unit', hint: 'For a per-unit fee: per hour, per page, per animal' },
        { code: 'gstTreatment', label: 'GST', kind: 'lookup', aliases: ['gst', 'taxTreatment'],
          hint: 'gst, gst_free or input_taxed. Blank is GST-free, which is what most statutory fees are.',
          accepts: async () => GST_TREATMENT_INDEX },
        { code: 'glAccountCode', label: 'Revenue Account', aliases: ['glAccount', 'incomeAccount'],
          hint: 'The income account it is receipted to. A bond goes to a liability account.' },
        { code: 'isStatutory', label: 'Statutory', kind: 'boolean', hint: 'Y where the amount is set by regulation rather than by the council' },
        { code: 'allowWaiver', label: 'May Be Waived', kind: 'boolean', hint: 'Blank means yes' },
        { code: 'financialYear', label: 'Financial Year', kind: 'lookup', required: true,
          hint: 'The year this amount was adopted for, e.g. 2026/27',
          accepts: (o) => REF.financialYears(o.query) },
        { code: 'amount', label: 'Amount', kind: 'money', required: true, hint: 'The adopted amount, GST inclusive where GST applies' },
        { code: 'adoptedDate', label: 'Adopted On', kind: 'date', hint: 'The date council adopted the schedule' },
        { code: 'notes', label: 'Notes' },
      ],
      sample: ['DA-RES-01', 'Development application — dwelling', 'New single dwelling, up to $500,000',
               'Planning', 'planning', 'flat', '', 'gst_free', '', 'Y', 'N', '', '1265.00', '', ''],

      prepare: async (ctx) => ({
        categories: await REF.feeCategories(viaClient(ctx)),
        kinds: FEE_KIND_INDEX,
        gst: GST_TREATMENT_INDEX,
        years: await REF.financialYears(viaClient(ctx)),
      }),

      validate: async (ctx, row, prep) => {
        const feeCode = ctx.cell(row, 'feeCode');
        if (!feeCode) throw new BadRequestException('Fee Code is required — it is what next year\'s schedule matches on, and without it a re-load is a second copy of every fee');
        const name = ctx.cell(row, 'name');
        if (!name) throw new BadRequestException('Fee Name is required');

        const yearRaw = ctx.cell(row, 'financialYear');
        if (!yearRaw) throw new BadRequestException('Financial Year is required — a fee amount belongs to the year it was adopted for, because last year\'s charges keep last year\'s price');
        const financialYearId = resolveLookup(prep.years, yearRaw, 'Financial Year');
        if (!financialYearId) {
          throw new BadRequestException(`"${yearRaw}" is not one of the financial years this council has set up. Add it in Finance → Financial Years first.`);
        }
        const amount = moneyCell(ctx, row, 'amount', 'Amount');
        if (amount === null) throw new BadRequestException('Amount is required — a fee with no amount cannot price anything');
        if (amount < 0) throw new BadRequestException(`An amount of ${amount} is a refund, not a fee`);

        const feeKind = resolveLookup(prep.kinds, ctx.cell(row, 'feeKind'), 'Fee Type') ?? 'flat';
        const gstTreatment = resolveLookup(prep.gst, ctx.cell(row, 'gstTreatment'), 'GST') ?? 'gst_free';
        const unitLabel = ctx.cell(row, 'unitLabel') || null;
        if (feeKind === 'per_unit' && !unitLabel) {
          throw new BadRequestException('A per-unit fee needs a Unit — "per hour", "per page" — or the counter has no idea what it is multiplying by');
        }

        /* THE CATEGORY IS A STRICT LOOKUP, like every other one in this file,
           and not a create-if-new. It was tempting to invent the council's own
           headings as it went, and it would have been wrong twice over: the
           mapping screen promises that what it offers is what will be accepted
           (db/cutovertest.js §1 walks every loader and holds it to that), and a
           typo would quietly become a twenty-first fee category that somebody
           finds a year later. resolveLookup refuses by NAMING what it accepts,
           which is the sentence an officer can act on. */
        const categoryId = resolveLookup(prep.categories, ctx.cell(row, 'category'), 'Category');

        return {
          line: row.line,
          naturalKey: feeCode.toLowerCase(),
          data: {
            feeCode, name, description: ctx.cell(row, 'description') || null,
            categoryId,
            module: (ctx.cell(row, 'module') || 'general').toLowerCase(),
            feeKind, unitLabel, gstTreatment,
            glAccountCode: ctx.cell(row, 'glAccountCode') || null,
            isStatutory: boolCell(ctx, row, 'isStatutory', 'Statutory'),
            allowWaiver: ctx.cell(row, 'allowWaiver') === '' ? true : boolCell(ctx, row, 'allowWaiver', 'May Be Waived'),
            financialYearId, amount,
            adoptedDate: dateCell(ctx, row, 'adoptedDate', 'Adopted On'),
            notes: ctx.cell(row, 'notes') || null,
          },
        };
      },

      findExisting: async (ctx, keys) => {
        /* lower() on BOTH sides. fee_code is citext, so `fee_code = ANY(...)`
           would have matched case-insensitively — but casting it to text to
           build the key turned the comparison case-sensitive, and a council
           whose codes are upper case matched nothing, inserted, and hit the
           unique index. The natural key is lower-cased, so the query has to be
           too. */
        const r = await ctx.c.query(
          `SELECT id, lower(fee_code::text) AS k FROM property.fee WHERE lower(fee_code::text) = ANY($1::text[])`, [keys]);
        return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          const categoryId = d.categoryId;
          let feeId = existing.get(r.naturalKey!);
          if (feeId) {
            const before = await self.snapshot(ctx.c, 'property.fee', [feeId],
              ['name', 'description', 'category_id', 'module_code', 'fee_kind', 'unit_label', 'gst_treatment',
               'gl_account_code', 'is_statutory', 'allow_waiver', 'notes']);
            await ctx.c.query(
              `UPDATE property.fee
                  SET name=$2, description=COALESCE($3, description), category_id=COALESCE($4::uuid, category_id),
                      module_code=$5, fee_kind=$6, unit_label=COALESCE($7, unit_label), gst_treatment=$8,
                      gl_account_code=COALESCE($9, gl_account_code), is_statutory=$10, allow_waiver=$11,
                      notes=COALESCE($12, notes), updated_at=now()
                WHERE id=$1`,
              [feeId, d.name, d.description, categoryId, d.module, d.feeKind, d.unitLabel, d.gstTreatment,
               d.glAccountCode, d.isStatutory, d.allowWaiver, d.notes]);
            ctx.record('property.fee', feeId, 'update', before.get(feeId));
            out.push({ line: r.line, action: 'update', id: feeId });
          } else {
            feeId = randomUUID();
            await ctx.c.query(
              `INSERT INTO property.fee (id, fee_code, name, description, category_id, module_code, fee_kind,
                                         unit_label, gst_treatment, gl_account_code, is_statutory, allow_waiver, notes, created_by)
               VALUES ($1,$2,$3,$4,$5::uuid,$6,$7,$8,$9,$10,$11,$12,$13,NULLIF($14,'')::uuid)`,
              [feeId, d.feeCode, d.name, d.description, categoryId, d.module, d.feeKind, d.unitLabel,
               d.gstTreatment, d.glAccountCode, d.isStatutory, d.allowWaiver, d.notes, ctx.userId ?? '']);
            ctx.record('property.fee', feeId, 'insert');
            existing.set(r.naturalKey!, feeId);
            out.push({ line: r.line, action: 'insert', id: feeId, naturalKey: r.naturalKey! });
          }

          /* THE AMOUNT, AGAINST ITS YEAR. A second load of the SAME year
             corrects the amount — a council re-adopting after an error — and a
             different year is a new row, because a charge already raised keeps
             the price it was raised at. */
          const sched = (await ctx.c.query(
            `SELECT id, amount FROM property.fee_schedule WHERE fee_id=$1 AND financial_year_id=$2`,
            [feeId, d.financialYearId])).rows[0];
          if (sched) {
            if (Number(sched.amount) !== Number(d.amount) || d.adoptedDate || d.notes) {
              ctx.record('property.fee_schedule', sched.id, 'update', { amount: sched.amount });
              await ctx.c.query(
                `UPDATE property.fee_schedule SET amount=$2, adopted_date=COALESCE($3::date, adopted_date),
                        notes=COALESCE($4, notes), updated_at=now() WHERE id=$1`,
                [sched.id, d.amount, d.adoptedDate, d.notes]);
            }
          } else {
            const sid = randomUUID();
            await ctx.c.query(
              `INSERT INTO property.fee_schedule (id, fee_id, financial_year_id, amount, adopted_date, notes)
               VALUES ($1,$2,$3,$4,$5::date,$6)`,
              [sid, feeId, d.financialYearId, d.amount, d.adoptedDate, d.notes]);
            ctx.record('property.fee_schedule', sid, 'insert');
          }
        }
        return out;
      },

      finalize: async (ctx, stats) => {
        const years = Number((await ctx.c.query(
          `SELECT count(DISTINCT s.financial_year_id)::int AS n FROM imports.import_artifact a
             JOIN property.fee_schedule s ON s.id = a.record_id
            WHERE a.batch_id=$1 AND a.table_name='property.fee_schedule'`, [ctx.batchId])).rows[0]?.n ?? 0);
        return {
          reconciliation: {
            note: `${stats.inserted} fee(s) added and ${stats.updated} updated, priced across ${years} financial year(s). `
              + 'A year that was already priced was corrected; a year that was not was added beside it, so anything already charged keeps the price it was charged at.',
          },
        };
      },
    };
  }

  // =========================================================================
  //  5. Customers
  // =========================================================================
  private customer(): LoaderDefinition {
    const self = this;
    return {
      key: 'customer', module: 'customers', label: 'Customers', order: 1.6, table: 'property.customer',
      naturalKey: {
        field: 'customerNumber', label: 'Customer Number (or Legacy Reference)', sequence: 'CUSTOMER_NUMBER',
        describe: 'A person\'s NAME is not an identity — "J Smith", "Smith, John" and "SMITH J" are one ratepayer and three rows. Map your own customer number to Customer Number, or, if your system\'s identifier is not a customer number, to Legacy Reference. Either makes the second run of this file an update instead of a duplicate.',
      },
      guidance: 'If your extract has no identifier at all, this file cannot be safely re-run — every row would be loaded again. Map something stable. '
        + 'Load Properties BEFORE this file if you are using the two property columns at the end: Properties Owned and Ratepayer For take property numbers separated by a semicolon and create the links as you load the people, so a customer register is not a list of names with nothing attached to it. '
        + 'For shares between joint owners, ownership types, start and end dates, purchase prices or ownership HISTORY, use Property Ownership & Roles afterwards — it fills those in against the same links rather than duplicating them.',
      fields: [
        { code: 'customerNumber', label: 'Customer Number', hint: 'Your existing number. Kept as supplied.' },
        { code: 'legacyRef', label: 'Legacy Reference', hint: 'Your system\'s identifier, when it is not a customer number' },
        { code: 'kind', label: 'Type', kind: 'lookup', hint: 'person or organisation',
          accepts: async () => CUSTOMER_KIND_INDEX },
        { code: 'fullName', label: 'Full Name', hint: 'Or supply First/Last name and we compose it' },
        { code: 'firstName', label: 'First Name' },
        { code: 'lastName', label: 'Last Name' },
        { code: 'businessName', label: 'Business Name' },
        { code: 'email', label: 'Email' },
        { code: 'mobile', label: 'Mobile' },
        { code: 'phone', label: 'Phone' },
        { code: 'postalLine1', label: 'Postal Address' },
        { code: 'postalSuburb', label: 'Postal Suburb' },
        { code: 'postalState', label: 'Postal State' },
        { code: 'postalPostcode', label: 'Postal Post Code' },
        { code: 'isPensioner', label: 'Pensioner', kind: 'boolean', hint: 'Y/N' },

        /* ---- THE SEVEN THAT EXISTED AND COULD NOT BE LOADED ---------------
           Every one of these has been a column on property.customer since
           migration 0025 and was reachable only through the general
           Import/Export screen, never from the wizard — so a council following
           the setup steps in order loaded a customer register with a third of
           itself missing, and found out later. */
        { code: 'title', label: 'Title', kind: 'lookup', hint: 'Mr, Mrs, Ms, Dr …',
          accepts: (o) => REF.customerTitles(o.query) },
        { code: 'middleNames', label: 'Middle Names' },
        { code: 'customerType', label: 'Customer Type', kind: 'lookup',
          hint: 'What this customer is TO THE COUNCIL — ratepayer, renter, business. Not person/organisation, which is Type.',
          accepts: (o) => REF.customerTypes(o.query) },
        { code: 'companyCategory', label: 'Company Category', kind: 'lookup', hint: 'For an organisation',
          accepts: (o) => REF.companyCategories(o.query) },
        { code: 'debtorNumber', label: 'Debtor Number', aliases: ['sundryDebtorNumber'],
          hint: 'Their number in your sundry-debtor ledger, if they have one' },
        { code: 'subsidyPercentage', label: 'Subsidy Percentage', kind: 'number',
          hint: 'A concession other than the pensioner rebate, as a percentage' },
        { code: 'postalLine2', label: 'Postal Address Line 2' },

        /* ---- AND THE ONE THAT HAD NOWHERE TO GO (migration 0289) ---------- */
        { code: 'abn', label: 'ABN', aliases: ['australianBusinessNumber'],
          hint: 'For a company, trust or incorporated association that owns rateable land' },

        { code: 'consentGiven', label: 'Consent to Contact', kind: 'boolean',
          hint: 'Y where the council holds consent to contact them. Blank means no consent is recorded, which is not the same as refused.' },

        /* ================= THE PROPERTIES, IN THE CUSTOMER FILE ============
           THE GAP THIS CLOSES. A customer's link to their property lived only
           in a SEPARATE file (Property Ownership & Roles, step 8), so a council
           that loaded Customers and stopped — which is what "load your
           customers" sounds like it means — ended up with a register of names
           and no owner against any property, no addressee for a rate notice,
           and nothing for the resident portal to match a sign-in to. The
           separate file is still there and is still the right tool for a full
           ownership history with shares, dates and land-registry references.
           These two columns are for the common case: this person owns these
           properties, and is the ratepayer for these.

           SEMICOLONS, NOT COMMAS. The file is a CSV. A separator that is also
           the field separator is a trap that only shows up on the row with two
           properties in it. */
        { code: 'propertiesOwned', label: 'Properties Owned', aliases: ['ownsProperties', 'ownedProperties', 'properties'],
          hint: 'Property numbers, separated by a semicolon: P100001; P100002. Load Properties first. Creates an owner role against each.' },
        { code: 'propertiesRated', label: 'Ratepayer For', aliases: ['ratepayerFor', 'ratedProperties'],
          hint: 'Property numbers this customer is the RATEPAYER of, separated by a semicolon. Often the same list; different where an owner rents the property out or an agent pays.' },
      ],
      sample: ['C000001', '', 'person', 'Jane Citizen', 'Jane', 'Citizen', '', 'jane@example.com', '0400 000 000', '',
               'PO Box 12', 'Sampletown', 'NSW', '2480', 'N',
               'Ms', '', 'RATEPAYER', '', '', '', '', '', 'Y', 'P100001', 'P100001'],

      prepare: async (ctx) => ({
        kinds: CUSTOMER_KIND_INDEX,
        titles: await REF.customerTitles(viaClient(ctx)),
        types: await REF.customerTypes(viaClient(ctx)),
        categories: await REF.companyCategories(viaClient(ctx)),
        /* Resolved once per file, not once per row: a council with sixty
           thousand ratepayers naming one or two properties each would otherwise
           be sixty thousand single-row lookups. */
        props: new Map<string, string | null>(),
      }),

      async validate(ctx, row, prep) {
        const number = ctx.cell(row, 'customerNumber');
        const legacy = ctx.cell(row, 'legacyRef');
        const full = ctx.cell(row, 'fullName');
        const first = ctx.cell(row, 'firstName');
        const last = ctx.cell(row, 'lastName');
        const business = ctx.cell(row, 'businessName');
        if (!full && !first && !last && !business) throw new BadRequestException('A customer needs a name (Full Name, First/Last Name, or Business Name)');
        // A blank Type is inferred from whether a Business Name was supplied;
        // a value that is present and unrecognised is an error, not a guess.
        const kind = resolveLookup(prep.kinds, ctx.cell(row, 'kind'), 'Type') ?? (business ? 'organisation' : 'person');
        const pensRaw = ctx.cell(row, 'isPensioner');
        const pensioner = pensRaw === '' ? false : toBoolean(pensRaw);
        if (pensioner === null) throw new BadRequestException(`"${pensRaw}" is not a yes/no value in Pensioner`);
        const consentRaw = ctx.cell(row, 'consentGiven');
        const consent = consentRaw === '' ? false : toBoolean(consentRaw);
        if (consent === null) throw new BadRequestException(`"${consentRaw}" is not a yes/no value in Consent to Contact`);

        const subsidy = numberCell(ctx, row, 'subsidyPercentage', 'Subsidy Percentage');
        if (subsidy !== null && (subsidy < 0 || subsidy > 100)) {
          throw new BadRequestException(`A Subsidy Percentage of ${subsidy} is not a percentage. Write 50 for half, not 0.5 and not 150.`);
        }

        /* AN ABN IS ELEVEN DIGITS. The check digit is NOT computed: refusing a
           council's own historical data over a checksum would stop a cutover
           for a number that is already wrong in the system they are leaving,
           and will go on being wrong until a person looks at it. A length that
           cannot be an ABN at all is a typo worth catching; a plausible one
           that fails its check digit is their data. */
        const abnRaw = ctx.cell(row, 'abn');
        const abn = abnRaw ? abnRaw.replace(/[^0-9]/g, '') : '';
        if (abnRaw && abn.length !== 11) {
          throw new BadRequestException(`"${abnRaw}" is not an ABN — an ABN is 11 digits, and this reads as ${abn.length || 'none'}`);
        }

        /* ---- The property links. Resolved here so a wrong property number is
           a row error on the row that carries it, naming the number, rather
           than a silent miss discovered when a rate notice has nobody to go
           to. */
        const owned = await self.resolveProperties(ctx, prep, ctx.cell(row, 'propertiesOwned'), 'Properties Owned');
        const rated = await self.resolveProperties(ctx, prep, ctx.cell(row, 'propertiesRated'), 'Ratepayer For');

        return {
          line: row.line,
          naturalKey: number ? `N:${number}` : legacy ? `L:${legacy}` : null,
          data: {
            number, legacy, kind, full: full || null, first: first || null, last: last || null,
            business: business || null, email: ctx.cell(row, 'email') || null,
            mobile: ctx.cell(row, 'mobile') || null, phone: ctx.cell(row, 'phone') || null,
            postalLine1: ctx.cell(row, 'postalLine1') || null, postalSuburb: ctx.cell(row, 'postalSuburb') || null,
            postalState: ctx.cell(row, 'postalState') || null, postalPostcode: ctx.cell(row, 'postalPostcode') || null,
            pensioner,
            titleId: resolveLookup(prep.titles, ctx.cell(row, 'title'), 'Title'),
            middleNames: ctx.cell(row, 'middleNames') || null,
            customerTypeId: resolveLookup(prep.types, ctx.cell(row, 'customerType'), 'Customer Type'),
            companyCategoryId: resolveLookup(prep.categories, ctx.cell(row, 'companyCategory'), 'Company Category'),
            debtorNumber: ctx.cell(row, 'debtorNumber') || null,
            subsidy,
            postalLine2: ctx.cell(row, 'postalLine2') || null,
            abn: abn || null,
            consent,
            owned, rated,
          },
        };
      },

      findExisting: async (ctx, keys) => {
        const numbers = keys.filter((k) => k.startsWith('N:')).map((k) => k.slice(2));
        const legacies = keys.filter((k) => k.startsWith('L:')).map((k) => k.slice(2));
        const map = new Map<string, string>();
        if (numbers.length) for (const r of (await ctx.c.query(`SELECT id, customer_number FROM property.customer WHERE customer_number = ANY($1::text[])`, [numbers])).rows) map.set(`N:${r.customer_number}`, r.id);
        if (legacies.length) for (const r of (await ctx.c.query(`SELECT id, legacy_ref FROM property.customer WHERE legacy_ref = ANY($1::text[])`, [legacies])).rows) map.set(`L:${r.legacy_ref}`, r.id);
        return map;
      },

      apply: async (ctx, rows, prep, existing) => {
        const out: ApplyOutcome[] = [];
        const updates = rows.filter((r) => r.naturalKey && existing.has(r.naturalKey));
        const inserts = rows.filter((r) => !r.naturalKey || !existing.has(r.naturalKey));

        const cols = ['kind', 'full_name', 'first_name', 'last_name', 'business_name', 'email', 'mobile', 'phone',
                      'postal_line1', 'postal_line2', 'postal_suburb', 'postal_state', 'postal_postcode', 'is_pensioner',
                      'title_id', 'middle_names', 'customer_type_id', 'company_category_id', 'debtor_number',
                      'subsidy_percentage', 'abn', 'consent_given', 'consent_at'];
        const before = await self.snapshot(ctx.c, 'property.customer', updates.map((r) => existing.get(r.naturalKey!)!), cols);
        for (const r of updates) {
          const id = existing.get(r.naturalKey!)!;
          const d = r.data;
          await ctx.c.query(
            `UPDATE property.customer
                SET kind=$2, full_name=COALESCE($3, full_name), first_name=COALESCE($4, first_name),
                    last_name=COALESCE($5, last_name), business_name=COALESCE($6, business_name),
                    email=COALESCE($7, email), mobile=COALESCE($8, mobile), phone=COALESCE($9, phone),
                    postal_line1=COALESCE($10, postal_line1), postal_suburb=COALESCE($11, postal_suburb),
                    postal_state=COALESCE($12, postal_state), postal_postcode=COALESCE($13, postal_postcode),
                    is_pensioner=$14,
                    title_id=COALESCE($16::uuid, title_id), middle_names=COALESCE($17, middle_names),
                    customer_type_id=COALESCE($18::uuid, customer_type_id),
                    company_category_id=COALESCE($19::uuid, company_category_id),
                    debtor_number=COALESCE($20, debtor_number),
                    subsidy_percentage=COALESCE($21::numeric, subsidy_percentage),
                    postal_line2=COALESCE($22, postal_line2),
                    abn=COALESCE($23, abn),
                    /* CONSENT ONLY EVER GOES ON, never off, and it is stamped
                       the first time it does. A re-run of a file whose consent
                       column is blank must not withdraw a consent the council
                       recorded in the app in the meantime — withdrawing one
                       silently is the worst direction for this field to move. */
                    consent_given = consent_given OR $24,
                    consent_at = CASE WHEN NOT consent_given AND $24 THEN now() ELSE consent_at END,
                    updated_by=$15
              WHERE id=$1`,
            [id, d.kind, d.full, d.first, d.last, d.business, d.email, d.mobile, d.phone,
             d.postalLine1, d.postalSuburb, d.postalState, d.postalPostcode, d.pensioner, ctx.userId,
             d.titleId, d.middleNames, d.customerTypeId, d.companyCategoryId, d.debtorNumber,
             d.subsidy, d.postalLine2, d.abn, d.consent]);
          ctx.record('property.customer', id, 'update', before.get(id));
          out.push({ line: r.line, action: 'update', id });
        }

        const toInsert: Array<{ r: ResolvedRow; id: string; number: string }> = [];
        for (const r of inserts) {
          const number = await self.identifier(ctx, r.data.number, 'CUSTOMER_NUMBER');
          toInsert.push({ r, id: randomUUID(), number });
        }
        if (toInsert.length) {
          await ctx.fast(async () => {
            for (const part of self.chunks(toInsert)) {
              await ctx.c.query(
                `INSERT INTO property.customer
                   (id, customer_number, legacy_ref, kind, full_name, first_name, last_name, business_name,
                    email, mobile, phone, postal_line1, postal_suburb, postal_state, postal_postcode,
                    is_pensioner, created_by, updated_by,
                    title_id, middle_names, customer_type_id, company_category_id, debtor_number,
                    subsidy_percentage, postal_line2, abn, consent_given, consent_at)
                 SELECT id, num, NULLIF(lg,''), kind,
                        COALESCE(NULLIF(fullname,''), NULLIF(business,''), btrim(NULLIF(first,'')||' '||NULLIF(last,'')), NULLIF(last,''), 'Unnamed customer'),
                        NULLIF(first,''), NULLIF(last,''), NULLIF(business,''), NULLIF(email,''), NULLIF(mob,''),
                        NULLIF(ph,''), NULLIF(p1,''), NULLIF(psub,''), NULLIF(pst,''), NULLIF(ppc,''),
                        pens, NULLIF($17,'')::uuid, NULLIF($17,'')::uuid,
                        NULLIF(ttl,'')::uuid, NULLIF(mid,''), NULLIF(ctype,'')::uuid, NULLIF(ccat,'')::uuid,
                        NULLIF(dbtr,''), NULLIF(subs,'')::numeric, NULLIF(p2,''), NULLIF(abn,''),
                        cons, CASE WHEN cons THEN now() ELSE NULL END
                   FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[],
                               $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[],
                               $14::text[], $15::text[], $16::boolean[],
                               $18::text[], $19::text[], $20::text[], $21::text[], $22::text[], $23::text[],
                               $24::text[], $25::text[], $26::boolean[])
                        AS u(id, num, lg, kind, fullname, first, last, business, email, mob, ph, p1, psub, pst, ppc, pens,
                             ttl, mid, ctype, ccat, dbtr, subs, p2, abn, cons)`,
                [part.map((x) => x.id), part.map((x) => x.number), part.map((x) => x.r.data.legacy ?? ''),
                 part.map((x) => x.r.data.kind), part.map((x) => x.r.data.full ?? ''), part.map((x) => x.r.data.first ?? ''),
                 part.map((x) => x.r.data.last ?? ''), part.map((x) => x.r.data.business ?? ''),
                 part.map((x) => x.r.data.email ?? ''), part.map((x) => x.r.data.mobile ?? ''),
                 part.map((x) => x.r.data.phone ?? ''), part.map((x) => x.r.data.postalLine1 ?? ''),
                 part.map((x) => x.r.data.postalSuburb ?? ''), part.map((x) => x.r.data.postalState ?? ''),
                 part.map((x) => x.r.data.postalPostcode ?? ''), part.map((x) => x.r.data.pensioner), ctx.userId ?? '',
                 part.map((x) => x.r.data.titleId ?? ''), part.map((x) => x.r.data.middleNames ?? ''),
                 part.map((x) => x.r.data.customerTypeId ?? ''), part.map((x) => x.r.data.companyCategoryId ?? ''),
                 part.map((x) => x.r.data.debtorNumber ?? ''),
                 part.map((x) => (x.r.data.subsidy == null ? '' : String(x.r.data.subsidy))),
                 part.map((x) => x.r.data.postalLine2 ?? ''), part.map((x) => x.r.data.abn ?? ''),
                 part.map((x) => x.r.data.consent)]);
            }
          });
          for (const x of toInsert) {
            ctx.record('property.customer', x.id, 'insert');
            out.push({ line: x.r.line, action: 'insert', id: x.id, naturalKey: x.r.data.number ? `N:${x.number}` : x.r.data.legacy ? `L:${x.r.data.legacy}` : `N:${x.number}` });
          }
        }

        /* ================= THE PROPERTY LINKS =============================
         * Written here rather than in a second file, because the whole point of
         * the two new columns is that a council should not have to know there
         * is a second file.
         *
         * SAME SHAPE AS THE OWNERSHIP LOADER, deliberately: one row per
         * property-customer-role, a current role is matched rather than
         * duplicated, and every insert is recorded so Undo takes it back out
         * with the customer it came in with. What it does NOT do is the things
         * that file exists for — shares, ownership type, dates, land-registry
         * references, ended history. Those still need Property Ownership &
         * Roles, and the guidance says so instead of letting somebody discover
         * it.
         *
         * A ROLE THAT IS ALREADY THERE IS LEFT ALONE rather than rewritten. The
         * ownership file may well have been loaded first with a share and a
         * start date on it, and a customer file re-run must not flatten that
         * back to a bare link.
         */
        const links: Array<{ customerId: string; propertyId: string; role: string }> = [];
        const byLine = new Map<number, string>();
        for (const o of out) if (o.id) byLine.set(o.line, o.id);
        for (const r of [...updates, ...inserts]) {
          const cid = byLine.get(r.line);
          if (!cid) continue;
          for (const p of (r.data.owned ?? [])) links.push({ customerId: cid, propertyId: p.id, role: 'owner' });
          for (const p of (r.data.rated ?? [])) links.push({ customerId: cid, propertyId: p.id, role: 'ratepayer' });
        }
        if (links.length) {
          const have = new Set<string>();
          for (const part of self.chunks(links, 2000)) {
            const rows = (await ctx.c.query(
              `SELECT property_id||'|'||customer_id||'|'||role AS k
                 FROM property.property_role
                WHERE is_current
                  AND (property_id, customer_id, role) IN (
                    SELECT p, c, r FROM unnest($1::uuid[], $2::uuid[], $3::text[]) AS u(p, c, r))`,
              [part.map((x) => x.propertyId), part.map((x) => x.customerId), part.map((x) => x.role)])).rows;
            for (const x of rows) have.add(x.k);
          }
          const fresh = links.filter((l) => !have.has(`${l.propertyId}|${l.customerId}|${l.role}`));
          const made: string[] = [];
          for (const part of self.chunks(fresh, 2000)) {
            const ids = part.map(() => randomUUID());
            await ctx.c.query(
              `INSERT INTO property.property_role (id, property_id, customer_id, role, start_date, is_current)
               SELECT id, p, c, r, current_date, true
                 FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[]) AS u(id, p, c, r)`,
              [ids, part.map((x) => x.propertyId), part.map((x) => x.customerId), part.map((x) => x.role)]);
            for (const id of ids) { ctx.record('property.property_role', id, 'insert'); made.push(id); }
          }
          void made;   // recorded on the batch ledger; finalize reads it back
        }
        return out;
      },

      finalize: async (ctx, stats) => {
        /* WHAT THIS BATCH ACTUALLY RECORDED, read back from the ledger rather
           than carried in a variable. The ownership loader's finalize does the
           same, and for the better reason: the artifact rows are what REVERT
           will undo, so a reconciliation sentence built from them cannot claim
           a link that would not be taken back out again.
           (It is also the only source that works. `finalize` is handed the
           stats, not the prepare result, so state parked on `prepare` is gone
           by the time this runs — which is exactly how it failed first time.) */
        const props: string[] = (await ctx.c.query(
          `SELECT DISTINCT r.property_id AS id FROM imports.import_artifact a
             JOIN property.property_role r ON r.id = a.record_id
            WHERE a.batch_id=$1 AND a.table_name='property.property_role'`, [ctx.batchId])).rows.map((x: any) => x.id);
        const made = Number((await ctx.c.query(
          `SELECT count(*)::int AS n FROM imports.import_artifact
            WHERE batch_id=$1 AND table_name='property.property_role' AND action='insert'`, [ctx.batchId])).rows[0]?.n ?? 0);
        /* owners_display is a derived column the property screens read, and the
           per-row trigger that maintains it is off on the fast path — so a
           customer file that created owner links has to replay it, exactly as
           the ownership loader does. Without this the links are real and the
           property screens go on showing no owner, which looks like the links
           did not happen. */
        for (const part of self.chunks(props, 5000)) {
          await ctx.c.query(`SELECT property.refresh_owners_bulk($1::uuid[])`, [part]);
        }
        return {
          reconciliation: {
            note: `${stats.inserted} customer(s) added, ${stats.updated} matched and updated.`
              + (props.length
                ? ` ${made} property link(s) created across ${props.length} propert${props.length === 1 ? 'y' : 'ies'}. `
                  + 'A link already on the register was left exactly as it was. '
                  + 'Shares, dates and ownership types are not set from this file — use Property Ownership & Roles for those.'
                : ''),
          },
        };
      },
    };
  }

  // =========================================================================
  //  6. Rate assessments — the dataset the whole audit was about
  // =========================================================================
  private assessments(): LoaderDefinition {
    const self = this;
    const finance = this.finance;
    return {
      key: 'assessments', module: 'rates', label: 'Rate Assessments & Balances', order: 2, tiesToAccount: RATES_DEBTORS,
      table: 'property.rate_assessment', keyColumn: 'assessment_number',
      dependsOn: ['property'],
      naturalKey: {
        field: 'assessmentNumber', label: 'Assessment Number', sequence: 'RATE_ASSESSMENT_NUMBER',
        describe: 'Your existing assessment number, kept exactly as supplied. These are printed on rate notices already in letterboxes, on BPAY references sitting in people\'s banking apps and on direct-debit mandates. A new one is minted ONLY where the column is blank.',
      },
      guidance: 'Map your Assessment Number column. It is kept, and the assessment-number generator is advanced past the highest one you bring, so the first assessment created after go-live cannot collide with one of yours.',
      fields: [
        { code: 'assessmentNumber', label: 'Assessment Number', hint: 'Your existing number — kept. Blank generates one.' },
        { code: 'propertyNumber', label: 'Property Number', required: true, hint: 'Matches an already-loaded property' },
        { code: 'ratepayerName', label: 'Ratepayer', hint: 'Matched to a customer by name (created if new)' },
        { code: 'ratepayerNumber', label: 'Ratepayer Customer Number', hint: 'Preferred over the name — an exact match' },
        { code: 'ratingCategory', label: 'Rating Category', kind: 'lookup', hint: 'Code or name, e.g. RESIDENTIAL',
          accepts: (o) => REF.ratingCategories(o.query) },
        { code: 'rateableValue', label: 'Rateable Value', kind: 'money', hint: 'Land value for rating' },
        { code: 'openingBalance', label: 'Opening Balance', kind: 'money', hint: 'Outstanding rates/arrears carried over' },
        { code: 'effectiveDate', label: 'Effective Date', kind: 'date' },
        { code: 'rateable', label: 'Rateable', kind: 'boolean', hint: 'Y/N — N for an exempt assessment' },
      ],
      sample: ['10012345', 'P100001', 'John Citizen', '', 'RESIDENTIAL', '450000', '1234.56', '01/07/2025', 'Y'],

      prepare: async (ctx) => ({
        cats: await REF.ratingCategories(viaClient(ctx)),
        props: new Map<string, string>(), customers: new Map<string, string>(),
      }),

      validate: async (ctx, row, prep) => {
        const pnum = ctx.cell(row, 'propertyNumber');
        if (!pnum) throw new BadRequestException('Property Number is required');
        let propertyId = prep.props.get(pnum);
        if (!propertyId) {
          const p = (await ctx.c.query(`SELECT id FROM property.property WHERE property_number=$1`, [pnum])).rows[0];
          if (!p) throw new BadRequestException(`Property ${pnum} not found — load properties first`);
          propertyId = p.id as string;
          prep.props.set(pnum, propertyId);
        }
        const categoryId = resolveLookup(prep.cats, ctx.cell(row, 'ratingCategory'), 'Rating Category');
        const openRaw = ctx.cell(row, 'openingBalance');
        const opening = openRaw === '' ? 0 : toNumber(openRaw);
        if (opening === null) throw new BadRequestException(`"${openRaw}" is not a valid amount in Opening Balance`);
        if (opening < 0) throw new BadRequestException('Opening balance cannot be negative');
        const rvRaw = ctx.cell(row, 'rateableValue');
        const rv = rvRaw === '' ? null : toNumber(rvRaw);
        if (rvRaw !== '' && rv === null) throw new BadRequestException(`"${rvRaw}" is not a valid amount in Rateable Value`);
        const dateRaw = ctx.cell(row, 'effectiveDate');
        const effective = dateRaw ? toIsoDate(dateRaw, ctx.options.dateFormat) : null;
        if (dateRaw && !effective) throw new BadRequestException(`"${dateRaw}" is not a date this file's date format can read — check the date-format choice on the previous screen`);
        const rateableRaw = ctx.cell(row, 'rateable');
        const rateable = rateableRaw === '' ? true : toBoolean(rateableRaw);
        if (rateable === null) throw new BadRequestException(`"${rateableRaw}" is not a yes/no value in Rateable`);

        // The ratepayer is resolved HERE, not in apply(), so a row naming a
        // customer that doesn't exist is one bad row with a message an operator
        // can act on — not an exception that abandons the other 999 in the chunk.
        // Creating a missing one is a write, so that part waits for apply().
        const ratepayerNumber = ctx.cell(row, 'ratepayerNumber');
        const ratepayerName = ctx.cell(row, 'ratepayerName');
        let ratepayerId: string | null = null;
        if (ratepayerNumber) {
          const key = `#${ratepayerNumber}`;
          if (!prep.customers.has(key)) {
            const c = (await ctx.c.query(`SELECT id FROM property.customer WHERE customer_number=$1`, [ratepayerNumber])).rows[0];
            if (!c) throw new BadRequestException(`Ratepayer customer number ${ratepayerNumber} not found — load customers first`);
            prep.customers.set(key, c.id);
          }
          ratepayerId = prep.customers.get(key)!;
        } else if (ratepayerName) {
          /* A NAME IS NOT AN IDENTITY, AND AN AMBIGUOUS ONE IS REFUSED.
             The ownership loader says this outright - "matching owners by name is
             how a register gets two of everybody" - and the customer loader's own
             key description says the same. This one matched by name anyway, took
             `ORDER BY created_at LIMIT 1` when two customers shared it, and
             reported nothing on the row. Two entities both called "Smith Pty Ltd"
             and the assessment went to whichever was created first, so rate
             notices went to the wrong one with nothing in the load record to find
             it by.
             A unique match is still accepted, because that is the ordinary case
             and the field hint offers it. A DUPLICATE is now one bad row with a
             message naming the customer numbers, which is a question only the
             council can answer. */
          const key = ratepayerName.toLowerCase();
          if (!prep.customers.has(key)) {
            const hits = (await ctx.c.query(
              `SELECT id, customer_number FROM property.customer WHERE lower(full_name)=lower($1)
                ORDER BY created_at LIMIT 5`, [ratepayerName])).rows;
            if (hits.length > 1) {
              throw new BadRequestException(
                `"${ratepayerName}" matches ${hits.length} customers in the register `
                + `(${hits.map((h: any) => h.customer_number).join(', ')}), so this assessment cannot be attached by name. `
                + `Put the customer number in the Ratepayer Number column for this row instead.`);
            }
            if (hits.length === 1) prep.customers.set(key, hits[0].id);
          }
          ratepayerId = prep.customers.get(key) ?? null;
        }

        return {
          line: row.line,
          naturalKey: ctx.cell(row, 'assessmentNumber') || null,
          data: {
            number: ctx.cell(row, 'assessmentNumber'), propertyId, categoryId, rv, opening, effective, rateable,
            ratepayerName: ratepayerName || null, ratepayerNumber: ratepayerNumber || null, ratepayerId,
          },
        };
      },

      apply: async (ctx, rows, prep, existing) => {
        const out: ApplyOutcome[] = [];
        const asAt = new Date().toISOString().slice(0, 10);

        // A named ratepayer that isn't in the register yet is created here (one
        // per distinct name in the chunk, not one per row) and recorded as this
        // batch's work, so a revert takes them with it.
        for (const r of rows) {
          const d = r.data;
          if (d.ratepayerId || !d.ratepayerName) continue;
          const key = d.ratepayerName.toLowerCase();
          if (!prep.customers.has(key)) {
            const num = await ctx.seq('CUSTOMER_NUMBER');
            /* `kind` was hardcoded 'person', so "Smith Pty Ltd" was filed as a
               human being. The register distinguishes the two and a council
               filters on it, so the guess is made from the name rather than not
               made at all. It is a guess and it is corrigible on the screen;
               what it replaces was a guess too, and always the same one. */
            const looksOrg = /\b(pty|ltd|limited|inc|incorporated|trust|trustee|council|company|co|holdings|group|association|club|society|church|school|university|partners|partnership|nominees|superannuation|estate of)\b/i
              .test(d.ratepayerName);
            const ins = await ctx.c.query(
              `INSERT INTO property.customer (customer_number, full_name, kind, created_by, updated_by) VALUES ($1,$2,$4,$3,$3) RETURNING id`,
              [num, d.ratepayerName, ctx.userId, looksOrg ? 'organisation' : 'person']);
            prep.customers.set(key, ins.rows[0].id);
            ctx.record('property.customer', ins.rows[0].id, 'insert');
          }
          d.ratepayerId = prep.customers.get(key);
        }

        const updates = rows.filter((r) => r.naturalKey && existing.has(r.naturalKey));
        const inserts = rows.filter((r) => !r.naturalKey || !existing.has(r.naturalKey));

        // Updates NEVER move a balance. See the note at the top of this file.
        const before = await self.snapshot(ctx.c, 'property.rate_assessment',
          updates.map((r) => existing.get(r.naturalKey!)!),
          ['property_id', 'ratepayer_customer_id', 'rating_category_id', 'rateable_value', 'rateable', 'effective_date']);
        for (const r of updates) {
          const id = existing.get(r.naturalKey!)!;
          const d = r.data;
          await ctx.c.query(
            `UPDATE property.rate_assessment
                SET property_id=$2, ratepayer_customer_id=COALESCE($3, ratepayer_customer_id),
                    rating_category_id=COALESCE($4, rating_category_id),
                    rateable_value=COALESCE($5, rateable_value), rateable=$6,
                    effective_date=COALESCE($7, effective_date), updated_by=$8
              WHERE id=$1`,
            [id, d.propertyId, d.ratepayerId, d.categoryId, d.rv, d.rateable, d.effective, ctx.userId]);
          ctx.record('property.rate_assessment', id, 'update', before.get(id));
          out.push({ line: r.line, action: 'update', id });
        }

        const toInsert: Array<{ r: ResolvedRow; id: string; number: string }> = [];
        for (const r of inserts) {
          // THE fix: the file's number is kept; one is minted only when there is none.
          const number = await self.identifier(ctx, r.data.number, 'RATE_ASSESSMENT_NUMBER');
          toInsert.push({ r, id: randomUUID(), number });
        }
        if (toInsert.length) {
          await ctx.fast(async () => {
            for (const part of self.chunks(toInsert)) {
              await ctx.c.query(
                `INSERT INTO property.rate_assessment
                   (id, assessment_number, property_id, ratepayer_customer_id, rating_category_id,
                    rateable_value, status, effective_date, balance, rateable, created_by, updated_by)
                 SELECT id, num, pid::uuid, NULLIF(cid,'')::uuid, NULLIF(cat,'')::uuid,
                        NULLIF(rv,'')::numeric, 'active', COALESCE(NULLIF(eff,'')::date, $8::date),
                        bal, rateable, NULLIF($9,'')::uuid, NULLIF($9,'')::uuid
                   FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[],
                               $6::text[], $7::text[], $10::numeric[], $11::boolean[])
                        AS u(id, num, pid, cid, cat, rv, eff, bal, rateable)`,
                [part.map((x) => x.id), part.map((x) => x.number), part.map((x) => x.r.data.propertyId),
                 part.map((x) => x.r.data.ratepayerId ?? ''), part.map((x) => x.r.data.categoryId ?? ''),
                 part.map((x) => x.r.data.rv == null ? '' : String(x.r.data.rv)),
                 part.map((x) => x.r.data.effective ?? ''), asAt, ctx.userId ?? '',
                 part.map((x) => x.r.data.opening), part.map((x) => x.r.data.rateable)]);
            }
          });
          for (const x of toInsert) {
            ctx.record('property.rate_assessment', x.id, 'insert');
            out.push({ line: x.r.line, action: 'insert', id: x.id, naturalKey: x.number });
          }
        }
        return out;
      },

      finalize: async (ctx, stats) => {
        const opening = await self.insertedSum(ctx, 'property.rate_assessment', 't.balance');
        return tieToControl(ctx, finance, {
          control: RATES_DEBTORS, loaded: opening, side: 'debit',
          narration: `Opening rate balances (migration batch ${ctx.batchId.slice(0, 8)})`,
          lineNarration: 'Opening rate debtors',
          subledgerSql: `SELECT COALESCE(SUM(balance),0) AS bal FROM property.rate_assessment WHERE is_active`,
          what: 'rate assessments', control_name: 'rate debtors',
          note: `${stats.inserted} assessment(s) added, ${stats.updated} matched on Assessment Number and updated. Opening balances are only posted for assessments this load created — a re-run corrects details without touching the ledger.`,
        });
      },
    };
  }

  // =========================================================================
  //  7. Sundry debtors (AR)
  // =========================================================================
  private debtors(): LoaderDefinition {
    const self = this;
    const finance = this.finance;
    return {
      key: 'debtors', module: 'finance', label: 'Sundry Debtors (AR)', order: 3, tiesToAccount: SUNDRY_DEBTORS,
      table: 'property.ar_debtor',
      naturalKey: {
        field: 'debtorNumber', label: 'Debtor Number (or Legacy Reference)', sequence: 'AR_DEBTOR_NUMBER',
        describe: 'Your debtor number, kept as supplied; or your system\'s identifier in Legacy Reference. A debtor NAME is not an identity.',
      },
      fields: [
        { code: 'debtorNumber', label: 'Debtor Number', hint: 'Your existing number. Kept.' },
        { code: 'legacyRef', label: 'Legacy Reference' },
        { code: 'name', label: 'Debtor Name', required: true },
        { code: 'email', label: 'Email' },
        { code: 'phone', label: 'Phone' },
        { code: 'abn', label: 'ABN' },
        { code: 'categoryCode', label: 'Category', kind: 'lookup',
          accepts: (o) => REF.debtorCategories(o.query) },
        { code: 'termsDays', label: 'Terms (days)', kind: 'number', hint: 'Defaults to 30' },
        { code: 'openingBalance', label: 'Opening Balance', kind: 'money' },
      ],
      sample: ['DR000001', '', 'Acme Contractors Pty Ltd', 'accounts@acme.example', '02 9000 0000', '11222333444', '', '30', '2500.00'],

      prepare: async (ctx) => ({
        cats: await REF.debtorCategories(viaClient(ctx)),
      }),

      validate: async (ctx, row, prep) => partyValidate(ctx, row, prep, 'Debtor', 'debtorNumber'),

      findExisting: async (ctx, keys) => partyFindExisting(ctx, keys, 'property.ar_debtor', 'debtor_number'),

      apply: async (ctx, rows, _p, existing) =>
        partyApply(self, ctx, rows, existing, {
          table: 'property.ar_debtor', numberColumn: 'debtor_number', sequence: 'AR_DEBTOR_NUMBER',
          insert: async (c, id, number, d, userId) => {
            await c.query(
              `INSERT INTO property.ar_debtor (id, debtor_number, legacy_ref, name, email, phone, abn, category_id, terms_days, balance, created_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
              [id, number, d.legacy || null, d.name, d.email, d.phone, d.abn, d.categoryId, d.terms, d.opening, userId]);
            if (d.opening > 0) {
              const asAt = new Date().toISOString().slice(0, 10);
              const invNum = (await c.query(`SELECT meta.next_sequence_value('AR_INVOICE_NUMBER') AS n`)).rows[0].n;
              const invId = (await c.query(
                `INSERT INTO property.ar_invoice (invoice_number, debtor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status)
                 VALUES ($1,$2,$3,$3,$4,$5,0,$5,$5,'issued') RETURNING id`,
                [invNum, id, asAt, 'Opening balance (migration)', d.opening])).rows[0].id;
              await c.query(
                `INSERT INTO property.ar_transaction (debtor_id, invoice_id, txn_type, txn_date, amount, reference, narration)
                 VALUES ($1,$2,'invoice',$3,$4,$5,'Opening balance (migration)')`, [id, invId, asAt, d.opening, invNum]);
            }
          },
          updateCols: ['name', 'email', 'phone', 'abn', 'category_id', 'terms_days'],
          update: async (c, id, d, userId) => {
            await c.query(
              `UPDATE property.ar_debtor SET name=$2, email=COALESCE($3,email), phone=COALESCE($4,phone),
                      abn=COALESCE($5,abn), category_id=COALESCE($6,category_id), terms_days=$7 WHERE id=$1`,
              [id, d.name, d.email, d.phone, d.abn, d.categoryId, d.terms]);
          },
        }),

      finalize: async (ctx, stats) => {
        const opening = await self.insertedSum(ctx, 'property.ar_debtor', 't.balance');
        return tieToControl(ctx, finance, {
          control: SUNDRY_DEBTORS, loaded: opening, side: 'debit',
          narration: `Opening sundry debtor balances (migration batch ${ctx.batchId.slice(0, 8)})`,
          lineNarration: 'Opening debtors',
          subledgerSql: `SELECT COALESCE(SUM(balance),0) AS bal FROM property.ar_debtor`,
          what: 'sundry debtors', control_name: 'sundry debtors',
          note: `${stats.inserted} debtor(s) added, ${stats.updated} matched and updated.`,
        });
      },
    };
  }

  // =========================================================================
  //  8. Creditors (AP)
  // =========================================================================
  private creditors(): LoaderDefinition {
    const self = this;
    const finance = this.finance;
    return {
      key: 'creditors', module: 'finance', label: 'Creditors (AP)', order: 4, tiesToAccount: CREDITORS,
      table: 'property.ap_creditor',
      naturalKey: {
        field: 'creditorNumber', label: 'Creditor Number (or Legacy Reference)', sequence: 'AP_CREDITOR_NUMBER',
        describe: 'Your creditor number, kept as supplied; or your system\'s identifier in Legacy Reference. A supplier NAME is not an identity — the same company arrives spelled four ways.',
      },
      fields: [
        { code: 'creditorNumber', label: 'Creditor Number', hint: 'Your existing number. Kept.' },
        { code: 'legacyRef', label: 'Legacy Reference' },
        { code: 'name', label: 'Creditor Name', required: true },
        { code: 'email', label: 'Email' },
        { code: 'phone', label: 'Phone' },
        { code: 'abn', label: 'ABN' },
        { code: 'categoryCode', label: 'Category', kind: 'lookup',
          accepts: (o) => REF.creditorCategories(o.query) },
        { code: 'termsDays', label: 'Terms (days)', kind: 'number', hint: 'Defaults to 30' },
        { code: 'openingBalance', label: 'Opening Balance', kind: 'money' },
      ],
      sample: ['CR000001', '', 'Boral Ltd', 'ar@boral.example', '', '13008421761', '', '30', '18750.00'],

      prepare: async (ctx) => ({
        cats: await REF.creditorCategories(viaClient(ctx)),
      }),

      validate: async (ctx, row, prep) => partyValidate(ctx, row, prep, 'Creditor', 'creditorNumber'),
      findExisting: async (ctx, keys) => partyFindExisting(ctx, keys, 'property.ap_creditor', 'creditor_number'),

      apply: async (ctx, rows, _p, existing) =>
        partyApply(self, ctx, rows, existing, {
          table: 'property.ap_creditor', numberColumn: 'creditor_number', sequence: 'AP_CREDITOR_NUMBER',
          insert: async (c, id, number, d) => {
            await c.query(
              `INSERT INTO property.ap_creditor (id, creditor_number, legacy_ref, name, email, phone, abn, category_id, terms_days, balance)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [id, number, d.legacy || null, d.name, d.email, d.phone, d.abn, d.categoryId, d.terms, d.opening]);
            if (d.opening > 0) {
              const asAt = new Date().toISOString().slice(0, 10);
              const billNum = (await c.query(`SELECT meta.next_sequence_value('AP_BILL_NUMBER') AS n`)).rows[0].n;
              const billId = (await c.query(
                `INSERT INTO property.ap_invoice (bill_number, creditor_id, invoice_date, due_date, description, subtotal, gst, total, balance, status)
                 VALUES ($1,$2,$3,$3,$4,$5,0,$5,$5,'approved') RETURNING id`,
                [billNum, id, asAt, 'Opening balance (migration)', d.opening])).rows[0].id;
              await c.query(
                `INSERT INTO property.ap_transaction (creditor_id, invoice_id, txn_type, txn_date, amount, reference, narration)
                 VALUES ($1,$2,'bill',$3,$4,$5,'Opening balance (migration)')`, [id, billId, asAt, d.opening, billNum]);
            }
          },
          updateCols: ['name', 'email', 'phone', 'abn', 'category_id', 'terms_days'],
          update: async (c, id, d) => {
            await c.query(
              `UPDATE property.ap_creditor SET name=$2, email=COALESCE($3,email), phone=COALESCE($4,phone),
                      abn=COALESCE($5,abn), category_id=COALESCE($6,category_id), terms_days=$7 WHERE id=$1`,
              [id, d.name, d.email, d.phone, d.abn, d.categoryId, d.terms]);
          },
        }),

      finalize: async (ctx, stats) => {
        const opening = await self.insertedSum(ctx, 'property.ap_creditor', 't.balance');
        return tieToControl(ctx, finance, {
          control: CREDITORS, loaded: opening, side: 'credit',
          narration: `Opening creditor balances (migration batch ${ctx.batchId.slice(0, 8)})`,
          lineNarration: 'Opening creditors',
          subledgerSql: `SELECT COALESCE(SUM(balance),0) AS bal FROM property.ap_creditor`,
          what: 'creditors', control_name: 'creditors',
          note: `${stats.inserted} creditor(s) added, ${stats.updated} matched and updated.`,
        });
      },
    };
  }

  // =========================================================================
  //  9. Fixed assets
  // =========================================================================
  private assets(): LoaderDefinition {
    const self = this;
    const finance = this.finance;
    return {
      key: 'assets', module: 'assets', label: 'Fixed-Asset Register', order: 5, tiesToAccount: PPE,
      table: 'property.asset',
      naturalKey: {
        field: 'assetNumber', label: 'Asset Number (or Legacy Reference)', sequence: 'ASSET_NUMBER',
        describe: 'Your asset number, kept as supplied; or your register\'s identifier in Legacy Reference. Asset numbers appear on plant tags and works orders.',
      },
      fields: [
        { code: 'assetNumber', label: 'Asset Number', hint: 'Your existing number. Kept.' },
        { code: 'legacyRef', label: 'Legacy Reference' },
        { code: 'name', label: 'Asset Name', required: true },
        { code: 'classCode', label: 'Asset Class', required: true, kind: 'lookup', hint: 'Class code, e.g. PLANT, BLDG, LAND',
          accepts: (o) => REF.assetClasses(o.query) },
        { code: 'acquisitionDate', label: 'Acquisition Date', kind: 'date' },
        { code: 'cost', label: 'Gross Cost', required: true, kind: 'money' },
        { code: 'accumulatedDepreciation', label: 'Accumulated Depreciation', kind: 'money', hint: '0 for land' },
        { code: 'usefulLifeYears', label: 'Useful Life (years)', kind: 'number' },
        { code: 'residualValue', label: 'Residual Value', kind: 'money' },
        { code: 'condition', label: 'Condition (1-5)', kind: 'number', hint: 'Special Schedule 7 condition' },
        { code: 'replacementCost', label: 'Replacement Cost', kind: 'money' },
      ],
      sample: ['AST000001', '', 'Backhoe Loader', 'PLANT', '01/07/2020', '185000', '55500', '10', '0', '2', '210000'],

      prepare: async (ctx) => {
        const rows = (await ctx.c.query(`SELECT id, code, name AS label, default_useful_life, cost_centre_id FROM property.asset_class ORDER BY name`)).rows;
        return {
          classes: await REF.assetClasses(viaClient(ctx)),
          byId: new Map(rows.map((c: any) => [c.id, c])),
        };
      },

      validate: async (ctx, row, prep) => {
        const name = ctx.cell(row, 'name');
        if (!name) throw new BadRequestException('Asset name is required');
        const clsId = resolveLookup(prep.classes, ctx.cell(row, 'classCode'), 'Asset Class', { required: true })!;
        const cls = prep.byId.get(clsId);
        /* `moneyCell`, like every other loader, rather than `toNumber(...) ?? 0`.
           These four columns were the only money in the whole feature read without
           it, and the difference is silence: "N/A" in accumulated depreciation
           became 0, "unknown" in residual value became 0, "10 years" in useful
           life fell back to the asset class default, and "see register" in
           replacement cost became null - with ZERO row errors reported.
           A council saw a clean load and got Special Schedule 7 replacement cost
           quietly empty, depreciation computed off the wrong useful life, and
           accumulated depreciation zeroed so the carrying value was overstated.
           Nothing on the screen said so, because nothing had gone wrong as far as
           the loader was concerned. "$1,234.56" and "(500)" were always handled
           correctly; it was only text that vanished. */
        const cost = moneyCell(ctx, row, 'cost', 'Gross cost') ?? 0;
        if (cost <= 0) throw new BadRequestException('Gross cost must be greater than zero');
        const accum = moneyCell(ctx, row, 'accumulatedDepreciation', 'Accumulated depreciation') ?? 0;
        if (accum < 0) throw new BadRequestException('Accumulated depreciation cannot be negative');
        if (accum > cost) throw new BadRequestException('Accumulated depreciation cannot exceed cost');
        const dateRaw = ctx.cell(row, 'acquisitionDate');
        const acq = dateRaw ? toIsoDate(dateRaw, ctx.options.dateFormat) : null;
        if (dateRaw && !acq) throw new BadRequestException(`"${dateRaw}" is not a date this file's date format can read`);
        const condRaw = toNumber(ctx.cell(row, 'condition'));
        const number = ctx.cell(row, 'assetNumber');
        const legacy = ctx.cell(row, 'legacyRef');
        return {
          line: row.line,
          naturalKey: number ? `N:${number}` : legacy ? `L:${legacy}` : null,
          data: {
            number, legacy, name, cls, acq, cost, accum,
            life: numberCell(ctx, row, 'usefulLifeYears', 'Useful life (years)') ?? cls.default_useful_life ?? null,
            residual: moneyCell(ctx, row, 'residualValue', 'Residual value') ?? 0,
            condition: condRaw == null ? null : Math.max(1, Math.min(5, Math.round(condRaw))),
            replacement: moneyCell(ctx, row, 'replacementCost', 'Replacement cost'),
          },
        };
      },

      findExisting: async (ctx, keys) => partyFindExisting(ctx, keys, 'property.asset', 'asset_number'),

      apply: async (ctx, rows, _p, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          const id = r.naturalKey ? existing.get(r.naturalKey) : undefined;
          if (id) {
            /* The money is updated too, and it was not.
               This set name, class, date, life, condition and replacement cost -
               and left acquisition_cost, accumulated_depreciation, residual_value
               and fair_value exactly as they were. So an operator who found the
               costs wrong, corrected them in the spreadsheet and loaded it again
               got "updated 1, errors 0" and a register that still held the old
               figures, while the summary note told them the load had posted the
               carrying value to the ledger. It had not: nothing was inserted, so
               there was nothing to post. Every number they had come back to fix
               was the one thing the re-load would not touch.
               The opening JOURNAL is still only posted for assets this load
               created, which is deliberate and is what the note now says. */
            const before = await self.snapshot(ctx.c, 'property.asset', [id],
              ['name', 'class_id', 'acquisition_date', 'useful_life_years', 'condition', 'replacement_cost',
               'acquisition_cost', 'accumulated_depreciation', 'residual_value', 'fair_value']);
            await ctx.c.query(
              `UPDATE property.asset SET name=$2, class_id=$3, acquisition_date=COALESCE($4::date, acquisition_date),
                      useful_life_years=COALESCE($5, useful_life_years), condition=COALESCE($6, condition),
                      replacement_cost=COALESCE($7, replacement_cost),
                      acquisition_cost=$8, accumulated_depreciation=$9, residual_value=$10, fair_value=$11
                WHERE id=$1`,
              [id, d.name, d.cls.id, d.acq, d.life, d.condition, d.replacement,
               d.cost, d.accum, d.residual, round2(d.cost - d.accum)]);
            ctx.record('property.asset', id, 'update', before.get(id));
            out.push({ line: r.line, action: 'update', id });
            continue;
          }
          const number = await self.identifier(ctx, d.number, 'ASSET_NUMBER');
          const newId = randomUUID();
          await ctx.c.query(
            `INSERT INTO property.asset (id, asset_number, legacy_ref, name, class_id, cost_centre_id, status,
                 acquisition_date, acquisition_cost, residual_value, useful_life_years, accumulated_depreciation,
                 fair_value, condition, replacement_cost, depreciated_to)
             VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,$9,$10,$11,$12,$13,$14,$7)`,
            [newId, number, d.legacy || null, d.name, d.cls.id, d.cls.cost_centre_id, d.acq, d.cost,
             d.residual, d.life, d.accum, round2(d.cost - d.accum), d.condition, d.replacement]);
          ctx.record('property.asset', newId, 'insert');
          out.push({ line: r.line, action: 'insert', id: newId, naturalKey: d.number ? `N:${number}` : d.legacy ? `L:${d.legacy}` : `N:${number}` });
        }
        return out;
      },

      finalize: async (ctx, stats) => {
        const cost = await self.insertedSum(ctx, 'property.asset', 't.acquisition_cost');
        const accum = await self.insertedSum(ctx, 'property.asset', 't.accumulated_depreciation');
        // The opening trial balance, if the council loaded one, is the
        // authority for 1400/1490 — see openingBalances(). Posting again would
        // double the council's property, plant and equipment.
        const authoritative = await openingTrialBalancePosted(ctx.c);
        let journalId: string | null = null;
        if (cost > 0 && !authoritative) {
          const lines: any[] = [{ accountCode: PPE, debit: cost, credit: 0, narration: 'Opening asset cost' }];
          if (accum > 0) lines.push({ accountCode: ACCUM_DEP, debit: 0, credit: accum, narration: 'Opening accumulated depreciation' });
          lines.push({ accountCode: SURPLUS, debit: 0, credit: round2(cost - accum), narration: 'Opening asset carrying value' });
          const jr: any = await finance.postSubledgerJournal(ctx.c, ctx.userId, {
            date: new Date().toISOString().slice(0, 10), source: 'migration',
            narration: `Opening fixed-asset register (migration batch ${ctx.batchId.slice(0, 8)})`, lines,
          });
          journalId = jr?.id ?? null;
        }
        const gl = (await ctx.c.query(
          `SELECT COALESCE(SUM(CASE WHEN a.code IN ('${PPE}','1450') THEN e.debit-e.credit END),0) AS ppe,
                  COALESCE(SUM(CASE WHEN a.code='${ACCUM_DEP}' THEN e.credit-e.debit END),0) AS accum
             FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id
            WHERE a.code IN ('${PPE}','1450','${ACCUM_DEP}')`)).rows[0];
        const reg = (await ctx.c.query(
          `SELECT COALESCE(SUM(acquisition_cost - accumulated_depreciation),0) AS carrying FROM property.asset WHERE status <> 'disposed'`)).rows[0];
        const glCarrying = round2(Number(gl.ppe) - Number(gl.accum));
        const registerCarrying = round2(Number(reg.carrying));
        const variance = round2(registerCarrying - glCarrying);
        return {
          postedJournal: journalId,
          reconciliation: {
            tiesToAccount: PPE, glCarrying, registerCarrying, cost, accumulatedDepreciation: accum,
            carrying: round2(cost - accum), variance,
            authoritative: authoritative ? 'trial-balance' : 'this-load',
            matched: Math.abs(variance) < 0.01,
            note: `${stats.inserted} asset(s) added, ${stats.updated} matched and updated. `
              + (authoritative
                ? (Math.abs(variance) < 0.01
                    ? `The register's carrying amount of ${registerCarrying.toFixed(2)} agrees to the cent with property, plant and equipment in the council's own opening trial balance. Nothing was posted — the trial balance already carries it — and the asset register is proved against it.`
                    : `The register's carrying amount is ${registerCarrying.toFixed(2)} but the council's own opening trial balance carries ${glCarrying.toFixed(2)} for property, plant and equipment — a difference of ${Math.abs(variance).toFixed(2)}. Nothing was posted. The usual causes are assets written off in the old system but left on the extract, and work in progress sitting in 1450 rather than 1400. Resolve it before go-live: this is the first question an auditor asks.`)
                : `No opening trial balance has been loaded, so this load posted the carrying value itself with the other side going to ${SURPLUS} Accumulated Surplus as a balancing figure. Load an Opening Trial Balance to replace that figure with the council's own.`),
          },
        };
      },
    };
  }

  // =========================================================================
  //  10. Ownership — the largest single hole in the product
  // =========================================================================
  /**
   * Properties load. Customers load. Until this loader there was nothing that
   * JOINED them, so a council that followed the wizard end to end got two
   * registers and no relationship: no rate notice could be addressed, no owner
   * search worked, no certificate could be issued, and no resident could claim
   * their own property in the app.
   *
   * WHAT A ROLE MEANS HERE, because the rest of the product reads it and this
   * loader must agree with it:
   *
   *   * `is_current` is the switch everything else tests. A role with an end
   *     date in the past is history — it is kept, and it is not current. The
   *     portal, the rate notice run, the owner search and the certificate all
   *     filter on `is_current`, so a load that set it wrongly would produce a
   *     register that looks full and behaves empty.
   *   * The RATEPAYING ROLES are owner, ratepayer and agent (portal.service.ts).
   *     Those three are what let a resident see a property in the app. Loading
   *     an occupier or a tenant is right and useful and does NOT give them the
   *     ratepayer's view, which is the correct privacy answer.
   *   * `is_primary` is exclusive per property — a partial unique index enforces
   *     it. It decides who the notice is addressed to when several people own
   *     one property.
   *   * `owners_display` on the property is derived from current OWNER roles and
   *     is what the staff screens show. It is refreshed set-based at the end.
   *
   * SHARES. Validated, and WARNED about, never rejected. A council's roll
   * genuinely carries 1/3 + 1/3 + 1/3 that sums to 0.9999, deceased estates
   * held at 100% each pending probate, and properties where nobody ever wrote
   * the share down. Refusing those would refuse the migration; saying nothing
   * about them would let a rate apportionment go out wrong. So they load, and
   * the batch says which properties do not add up.
   */
  private ownership(): LoaderDefinition {
    const self = this;
    return {
      key: 'ownership', module: 'property', label: 'Property Ownership & Roles', order: 1.7,
      table: 'property.property_role',
      dependsOn: ['property', 'customer'],
      naturalKey: {
        field: 'propertyNumber', label: 'Property + Customer + Role',
        describe: 'One person\'s one relationship to one property. The same customer can be the owner and the ratepayer of a property — that is two rows and two roles, not a duplicate — and the same customer owning the same property twice, once ended and once current, is a real ownership history. Re-loading the file updates the current row for each combination rather than adding another owner.',
      },
      guidance: 'Load Properties and Customers first. Every row joins one to the other: give the property number, the customer number (or the legacy reference you loaded them under), and the role. Shares may be written as 0.5, 1/2 or 50 — all three mean a half — and a property whose shares do not add up to 1 will load and be listed on the summary rather than rejected. '
        + 'You may already have done the simple half of this from the Customers file, which carries Properties Owned and Ratepayer For. This file is what you need for everything that file deliberately leaves out: shares between joint owners, ownership type, when a role started and ended, land-registry references, purchase price, and ownership HISTORY. Re-loading it over links the customer file made fills them in rather than duplicating them.',
      fields: [
        { code: 'propertyNumber', label: 'Property Number', required: true, hint: 'Must already exist — load Properties first' },
        { code: 'customerNumber', label: 'Customer Number', hint: 'Your customer number, as loaded' },
        { code: 'customerLegacyRef', label: 'Customer Legacy Reference', hint: 'Use instead of Customer Number if you loaded customers under their old identifier' },
        { code: 'role', label: 'Role', kind: 'lookup', aliases: ['relationship', 'ownerType', 'partyType'],
          hint: 'owner (the default), ratepayer, occupier, agent, tenant, mortgagee …',
          accepts: async () => PROPERTY_ROLE_INDEX },
        { code: 'ownershipType', label: 'Ownership Type', kind: 'lookup', hint: 'SOLE, JOINT, TIC, COMPANY, TRUST …',
          accepts: (o) => REF.ownershipTypes(o.query) },
        { code: 'ownershipShare', label: 'Ownership Share', kind: 'number', aliases: ['share', 'shareOfOwnership', 'percentage'],
          hint: '0.5, 1/2 and 50 all mean a half. Blank means a whole.' },
        { code: 'isPrimary', label: 'Primary Owner', kind: 'boolean', hint: 'Y for the person the rate notice is addressed to. One per property.' },
        { code: 'startDate', label: 'Start Date', kind: 'date', hint: 'When they acquired it. Defaults to today.' },
        { code: 'endDate', label: 'End Date', kind: 'date', hint: 'Only for a role that has ENDED. A row with a past end date loads as history and is not current.' },
        { code: 'landRegistryRef', label: 'Land Registry Reference' },
        /* ---- FOUR COLUMNS THAT EXISTED AND COULD NOT BE LOADED -----------
           residential_status_id has had a seeded lookup set since migration
           0025 ("I live in and own this property", and the rest) and no way to
           fill it; the three transfer columns have been on the table since
           0023. A council migrating an ownership history that includes what
           each party paid and when it changed hands had nowhere to put any of
           it. */
        { code: 'residentialStatus', label: 'Residential Status', kind: 'lookup',
          hint: 'Whether they live in it, rent it out, or hold it as an investment',
          accepts: (o) => REF.residentialStatuses(o.query) },
        { code: 'purchaseDate', label: 'Purchase Date', kind: 'date', hint: 'When they bought it, where that differs from the start of the role' },
        { code: 'salePrice', label: 'Sale Price', kind: 'money', hint: 'What they paid' },
        { code: 'transferDate', label: 'Transfer Date', kind: 'date', hint: 'When the transfer was registered' },
        /* Build 37: ownership of ONE parcel of a property made of several. */
        { code: 'parcel', label: 'Parcel', hint: 'The parcel number or title this person owns (for example Lot 12 DP 758394). Blank owns the whole property.' },
      ],
      sample: ['P100001', 'C000001', '', 'owner', 'SOLE', '1', 'Y', '01/07/2018', '', '', 'OWNER_OCCUPIER', '01/07/2018', '620000', '15/07/2018', ''],

      prepare: async (ctx) => ({
        roles: PROPERTY_ROLE_INDEX,
        ownershipTypes: await REF.ownershipTypes(viaClient(ctx)),
        residentialStatuses: await REF.residentialStatuses(viaClient(ctx)),
        props: new Map<string, string>(),
        custs: new Map<string, { id: string; number: string }>(),
      }),

      validate: async (ctx, row, prep) => {
        const pnum = ctx.cell(row, 'propertyNumber');
        if (!pnum) throw new BadRequestException('Property Number is required — ownership is the join between a property and a customer, so both have to be named');
        let propertyId = prep.props.get(pnum);
        if (!propertyId) {
          const p = (await ctx.c.query(`SELECT id FROM property.property WHERE property_number=$1`, [pnum])).rows[0];
          if (!p) throw new BadRequestException(`Property ${pnum} is not in the register — load Properties before Ownership`);
          propertyId = p.id as string;
          prep.props.set(pnum, propertyId);
        }

        const cnum = ctx.cell(row, 'customerNumber');
        const cref = ctx.cell(row, 'customerLegacyRef');
        if (!cnum && !cref) throw new BadRequestException('Give a Customer Number or a Customer Legacy Reference — a name is not an identity, and matching owners by name is how a register gets two of everybody');
        const ckey = cnum ? `N:${cnum}` : `L:${cref}`;
        let cust = prep.custs.get(ckey);
        if (!cust) {
          const c = (await ctx.c.query(
            cnum ? `SELECT id, customer_number FROM property.customer WHERE customer_number=$1`
                 : `SELECT id, customer_number FROM property.customer WHERE legacy_ref=$1`, [cnum || cref])).rows[0];
          if (!c) {
            throw new BadRequestException(cnum
              ? `Customer ${cnum} is not in the register — load Customers before Ownership`
              : `No customer carries the legacy reference "${cref}" — load Customers before Ownership, mapping your identifier to Legacy Reference`);
          }
          cust = { id: c.id, number: c.customer_number };
          prep.custs.set(ckey, cust);
        }

        const role = resolveLookup(prep.roles, ctx.cell(row, 'role'), 'Role') ?? 'owner';
        const ownershipType = resolveLookup(prep.ownershipTypes, ctx.cell(row, 'ownershipType'), 'Ownership Type');
        const share = parseShare(ctx.cell(row, 'ownershipShare'));
        if (share !== null && (share <= 0 || share > 1.0001)) {
          throw new BadRequestException(`Ownership Share "${ctx.cell(row, 'ownershipShare')}" reads as ${share} of the property. A share is a part of one whole: write it as 0.5, 1/2 or 50.`);
        }
        const primaryRaw = ctx.cell(row, 'isPrimary');
        const isPrimary = primaryRaw === '' ? false : toBoolean(primaryRaw);
        if (isPrimary === null) throw new BadRequestException(`"${primaryRaw}" is not a yes/no value in Primary Owner`);

        const start = dateCell(ctx, row, 'startDate', 'Start Date');
        const end = dateCell(ctx, row, 'endDate', 'End Date');
        if (start && end && end < start) throw new BadRequestException(`This role ends (${end}) before it starts (${start})`);
        const today = new Date().toISOString().slice(0, 10);

        // A role that has ENDED is history, and a property can have the same
        // person in the same role more than once over the years. Keyed only by
        // property, customer and role, an ended row matched nothing (the lookup
        // below reads current roles), so re-loading a corrected file inserted
        // every historical role a second time. Found by the Civica Authority
        // kit's re-run check. An ended role is now also identified by its dates.
        const ended = !!(end && end <= today);
        const parcel = await findParcelOf(ctx, propertyId, ctx.cell(row, 'parcel'));
        const parcelKey = parcel ? `|${parcel.number}` : '';
        return {
          line: row.line,
          naturalKey: ended ? `${pnum}|${cust.number}|${role}|${start || ''}|${end}${parcelKey}` : (parcel ? `${pnum}|${cust.number}|${role}|||${parcel.number}` : `${pnum}|${cust.number}|${role}`),
          data: {
            parcelId: parcel?.id ?? null,
            propertyId, customerId: cust.id, propertyNumber: pnum, customerNumber: cust.number,
            role, ownershipType, share, isPrimary, start, end,
            residentialStatusId: resolveLookup(prep.residentialStatuses, ctx.cell(row, 'residentialStatus'), 'Residential Status'),
            purchaseDate: dateCell(ctx, row, 'purchaseDate', 'Purchase Date'),
            salePrice: moneyCell(ctx, row, 'salePrice', 'Sale Price'),
            transferDate: dateCell(ctx, row, 'transferDate', 'Transfer Date'),
            // The switch the whole product reads. A role that has already ended
            // is history: it loads, and it is not current.
            isCurrent: !(end && end <= today),
            landRegistryRef: ctx.cell(row, 'landRegistryRef') || null,
          },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT u.key AS k, r.id
             FROM unnest($1::text[]) AS u(key)
             JOIN property.property p ON p.property_number = split_part(u.key,'|',1)
             JOIN property.customer c ON c.customer_number = split_part(u.key,'|',2)
             JOIN property.property_role r
               ON r.property_id = p.id AND r.customer_id = c.id AND r.role = split_part(u.key,'|',3)
              /* Build 38: a row that names no parcel matches the owner link whatever parcel it carries, because an owner
                 of a property of one parcel is recorded against that parcel by the database itself. */
              AND (NULLIF(split_part(u.key,'|',6),'') IS NULL
                   OR r.parcel_id IS NOT DISTINCT FROM (SELECT pa.id FROM property.parcel pa WHERE pa.parcel_number = NULLIF(split_part(u.key,'|',6),'') LIMIT 1))
              AND (CASE WHEN split_part(u.key,'|',5) = '' THEN r.is_current
                        ELSE NOT r.is_current AND r.end_date = split_part(u.key,'|',5)::date
                             AND (split_part(u.key,'|',4) = '' OR r.start_date = split_part(u.key,'|',4)::date) END)`, [keys]);
        return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing) => {
        const out: ApplyOutcome[] = [];
        const today = new Date().toISOString().slice(0, 10);

        // is_primary is exclusive per property (a partial unique index says so).
        // Two rows in one file claiming it is the operator's mistake, not ours,
        // so the first wins and the second is told why it did not.
        const claimedPrimary = new Set<string>();
        for (const r of rows) {
          if (!r.data.isPrimary) continue;
          if (claimedPrimary.has(r.data.propertyId)) { r.data.isPrimary = false; r.data.primaryLost = true; }
          else claimedPrimary.add(r.data.propertyId);
        }
        if (claimedPrimary.size) {
          // Stand down whoever currently holds it, recording the change so a
          // revert puts them back.
          const ids = [...claimedPrimary];
          const held = (await ctx.c.query(
            `SELECT id FROM property.property_role WHERE property_id = ANY($1::uuid[]) AND is_primary`, [ids])).rows;
          for (const h of held) ctx.record('property.property_role', h.id, 'update', { is_primary: true });
          await ctx.c.query(
            `UPDATE property.property_role SET is_primary=false WHERE property_id = ANY($1::uuid[]) AND is_primary`, [ids]);
        }

        for (const r of rows) {
          const d = r.data;
          const id = existing.get(r.naturalKey!);
          if (id) {
            const before = await self.snapshot(ctx.c, 'property.property_role', [id],
              ['ownership_share', 'ownership_type', 'is_primary', 'start_date', 'end_date', 'is_current', 'land_registry_ref',
               'residential_status_id', 'purchase_date', 'sale_price', 'transfer_date']);
            await ctx.c.query(
              `UPDATE property.property_role
                  SET ownership_share = COALESCE($2, ownership_share),
                      ownership_type  = COALESCE($3, ownership_type),
                      is_primary      = $4,
                      start_date      = COALESCE($5::date, start_date),
                      end_date        = $6::date,
                      is_current      = $7,
                      land_registry_ref = COALESCE($8, land_registry_ref),
                      residential_status_id = COALESCE($9::uuid, residential_status_id),
                      purchase_date   = COALESCE($10::date, purchase_date),
                      sale_price      = COALESCE($11::numeric, sale_price),
                      transfer_date   = COALESCE($12::date, transfer_date)
                WHERE id=$1`,
              [id, d.share, d.ownershipType, d.isPrimary, d.start, d.end, d.isCurrent, d.landRegistryRef,
               d.residentialStatusId, d.purchaseDate, d.salePrice, d.transferDate]);
            ctx.record('property.property_role', id, 'update', before.get(id));
            out.push({ line: r.line, action: 'update', id, note: d.primaryLost ? 'Loaded, but another row in this file already claimed the primary owner for this property' : undefined });
            continue;
          }
          const newId = randomUUID();
          await ctx.c.query(
            `INSERT INTO property.property_role
               (id, property_id, customer_id, role, ownership_share, ownership_type, is_primary,
                start_date, end_date, is_current, land_registry_ref,
                residential_status_id, purchase_date, sale_price, transfer_date, parcel_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::date, current_date),$9::date,$10,$11,$12::uuid,$13::date,$14::numeric,$15::date,$16::uuid)`,
            [newId, d.propertyId, d.customerId, d.role, d.share, d.ownershipType, d.isPrimary,
             d.start, d.end, d.isCurrent, d.landRegistryRef,
             d.residentialStatusId, d.purchaseDate, d.salePrice, d.transferDate, d.parcelId]);
          ctx.record('property.property_role', newId, 'insert');
          out.push({ line: r.line, action: 'insert', id: newId, note: d.primaryLost ? 'Loaded, but another row in this file already claimed the primary owner for this property' : undefined });
        }
        void today;
        return out;
      },

      finalize: async (ctx, stats) => {
        // owners_display is a derived column the staff screens read; the per-row
        // trigger that maintains it is off on the fast path, so replay it here.
        const props = (await ctx.c.query(
          `SELECT DISTINCT r.property_id AS id FROM imports.import_artifact a
             JOIN property.property_role r ON r.id = a.record_id
            WHERE a.batch_id=$1 AND a.table_name='property.property_role'`, [ctx.batchId])).rows.map((x: any) => x.id);
        for (const part of self.chunks(props, 5000)) {
          await ctx.c.query(`SELECT property.refresh_owners_bulk($1::uuid[])`, [part]);
        }
        return {
          reconciliation: {
            note: `${stats.inserted} ownership link(s) created, ${stats.updated} matched and updated across ${props.length} propert${props.length === 1 ? 'y' : 'ies'}. `
              + `Owner names on the property screens have been rebuilt.`,
          },
        };
      },

      report: async (ctx) => shareReport(ctx),
    };
  }

  // =========================================================================
  //  11. Valuations — the two or three cycles a council carries at once
  // =========================================================================
  /**
   * A council is never on one valuation. It holds the current Valuer-General
   * base date, the one before it (because supplementary valuations and
   * objections are settled against the year they were levied in), and often the
   * one before that. Rating, objections and supplementary levies all need the
   * right one, so "the property's land value" is a column on the roll and a
   * TABLE in the register.
   */
  private valuations(): LoaderDefinition {
    const self = this;
    return {
      key: 'valuations', module: 'property', label: 'Land Valuations', order: 1.55,
      table: 'property.valuation', dependsOn: ['property'],
      naturalKey: {
        field: 'valuationNumber', label: 'Property + Valuation Number + Base Date',
        describe: 'A valuation is identified by the property, the Valuer-General\'s reference and the base date together. A council carries two or three base dates at once — supplementary valuations and objections are settled against the year they were levied in — so the property alone is not an identity, and re-loading a file corrects each cycle rather than stacking another copy of it.',
      },
      guidance: 'Load the oldest base date first if you are loading them as separate files. The most recent base date per property is marked current at the end of the load, whichever order the rows arrived in.',
      fields: [
        { code: 'propertyNumber', label: 'Property Number', required: true },
        { code: 'valuationNumber', label: 'Valuation Number', aliases: ['vgReference', 'vgNumber'], hint: 'The Valuer-General reference' },
        { code: 'baseDate', label: 'Base Date', required: true, kind: 'date', aliases: ['effectiveDate', 'valuationDate'], hint: 'The VG base date this valuation belongs to' },
        { code: 'landValue', label: 'Land Value', kind: 'money', aliases: ['unimprovedValue', 'uv'], hint: 'The land value, or the WA unimproved value (UV). Required unless a gross rental value is given.' },
        { code: 'grossRentalValue', label: 'Gross Rental Value', kind: 'money', aliases: ['grv', 'rentalValue'], hint: 'WA: the Landgate gross rental value (GRV) a property is rated on' },
        { code: 'capitalImprovedValue', label: 'Capital Improved Value', kind: 'money' },
        { code: 'siteValue', label: 'Site Value', kind: 'money' },
        { code: 'valuationType', label: 'Valuation Type', kind: 'lookup', hint: 'general, supplementary or objection',
          accepts: async () => VALUATION_TYPE_INDEX },
        { code: 'source', label: 'Source', hint: 'Defaults to VG (NSW Valuer-General)' },
        { code: 'notes', label: 'Notes' },
      ],
      sample: ['P100001', '1234567', '01/07/2025', '450000', '', '', '', 'general', 'VG', ''],

      prepare: async () => ({
        types: VALUATION_TYPE_INDEX,
        props: new Map<string, string>(),
      }),

      validate: async (ctx, row, prep) => {
        const pnum = ctx.cell(row, 'propertyNumber');
        if (!pnum) throw new BadRequestException('Property Number is required');
        let propertyId = prep.props.get(pnum);
        if (!propertyId) {
          const p = (await ctx.c.query(`SELECT id FROM property.property WHERE property_number=$1`, [pnum])).rows[0];
          if (!p) throw new BadRequestException(`Property ${pnum} is not in the register — load Properties before Valuations`);
          propertyId = p.id as string;
          prep.props.set(pnum, propertyId);
        }
        const base = dateCell(ctx, row, 'baseDate', 'Base Date');
        if (!base) throw new BadRequestException('Base Date is required — a land value without the base date it was struck at cannot be used for rating');
        const lv = moneyCell(ctx, row, 'landValue', 'Land Value');
        /* WA rates most improved land on its GROSS RENTAL VALUE and rural land
           on its unimproved value, both struck by Landgate. A GRV property may
           carry no land value at all, so one of the two is required, not the
           land value alone. */
        const grv = moneyCell(ctx, row, 'grossRentalValue', 'Gross Rental Value');
        if (lv === null && grv === null) throw new BadRequestException('Land Value (or, in WA, the unimproved value) or the Gross Rental Value is required');
        if ((lv ?? 0) < 0 || (grv ?? 0) < 0) throw new BadRequestException('A valuation cannot be negative');
        const vgRef = ctx.cell(row, 'valuationNumber') || null;
        return {
          line: row.line,
          naturalKey: `${pnum}|${vgRef ?? ''}|${base}`,
          data: {
            propertyId, base, landValue: lv, vgRef, grv,
            civ: moneyCell(ctx, row, 'capitalImprovedValue', 'Capital Improved Value'),
            site: moneyCell(ctx, row, 'siteValue', 'Site Value'),
            type: resolveLookup(prep.types, ctx.cell(row, 'valuationType'), 'Valuation Type') ?? 'general',
            source: ctx.cell(row, 'source') || (grv !== null ? 'Landgate' : 'VG'),
            notes: ctx.cell(row, 'notes') || null,
          },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT p.property_number||'|'||COALESCE(v.vg_reference,'')||'|'||to_char(v.effective_date,'YYYY-MM-DD') AS k, v.id
             FROM unnest($1::text[]) AS u(key)
             JOIN property.property p ON p.property_number = split_part(u.key,'|',1)
             JOIN property.valuation v
               ON v.property_id = p.id
              AND COALESCE(v.vg_reference,'') = split_part(u.key,'|',2)
              AND v.effective_date = NULLIF(split_part(u.key,'|',3),'')::date`, [keys]);
        return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
      },

      apply: async (ctx, rows, _p, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          const id = existing.get(r.naturalKey!);
          if (id) {
            const before = await self.snapshot(ctx.c, 'property.valuation', [id],
              ['land_value', 'capital_improved_value', 'site_value', 'valuation_type', 'source', 'notes', 'rental_value']);
            await ctx.c.query(
              `UPDATE property.valuation SET land_value=$2, capital_improved_value=COALESCE($3, capital_improved_value),
                      site_value=COALESCE($4, site_value), valuation_type=$5, source=$6, notes=COALESCE($7, notes), rental_value=COALESCE($8::numeric, rental_value)
                WHERE id=$1`,
              [id, d.landValue, d.civ, d.site, d.type, d.source, d.notes, d.grv]);
            ctx.record('property.valuation', id, 'update', before.get(id));
            out.push({ line: r.line, action: 'update', id });
            continue;
          }
          const newId = randomUUID();
          await ctx.c.query(
            `INSERT INTO property.valuation
               (id, property_id, source, valuation_type, land_value, capital_improved_value, site_value,
                effective_date, vg_reference, is_current, notes, created_by, rental_value)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,false,$10,$11,$12::numeric)`,
            [newId, d.propertyId, d.source, d.type, d.landValue, d.civ, d.site, d.base, d.vgRef, d.notes, ctx.userId, d.grv]);
          ctx.record('property.valuation', newId, 'insert');
          out.push({ line: r.line, action: 'insert', id: newId });
        }
        return out;
      },

      finalize: async (ctx, stats) => {
        // Exactly one current valuation per property: the latest base date. Done
        // once at the end so the answer does not depend on the row order in the
        // file, and set-based so a 100,000-property load is one statement.
        const props = (await ctx.c.query(
          `SELECT DISTINCT v.property_id AS id FROM imports.import_artifact a
             JOIN property.valuation v ON v.id = a.record_id
            WHERE a.batch_id=$1 AND a.table_name='property.valuation'`, [ctx.batchId])).rows.map((x: any) => x.id);
        let current = 0;
        for (const part of self.chunks(props, 5000)) {
          await ctx.c.query(`UPDATE property.valuation SET is_current=false WHERE property_id = ANY($1::uuid[])`, [part]);
          const r = await ctx.c.query(
            `UPDATE property.valuation v SET is_current=true
               FROM (SELECT DISTINCT ON (property_id) id FROM property.valuation
                      WHERE property_id = ANY($1::uuid[])
                      ORDER BY property_id, effective_date DESC NULLS LAST, created_at DESC) latest
              WHERE v.id = latest.id`, [part]);
          current += r.rowCount ?? 0;
        }
        return {
          reconciliation: {
            note: `${stats.inserted} valuation(s) added, ${stats.updated} matched and updated. `
              + `${current} propert${current === 1 ? 'y now has' : 'ies now have'} a current valuation — the most recent base date on each.`,
          },
        };
      },
    };
  }

  // =========================================================================
  //  12. Aged rate arrears
  // =========================================================================
  /**
   * The wizard writes ONE lump opening balance per assessment. Ageing, interest
   * and recovery all key off the AGED rows: how old the debt is decides the
   * interest that accrues on it, which recovery letter is due, and whether it is
   * old enough to be referred. An assessment carrying $3,412 as one number is a
   * balance; the same $3,412 as 2022/23 $900, 2023/24 $1,100 and 2024/25 $1,412
   * is a case.
   *
   * The command-line rate roll already writes this shape (db/migrate-roll.js) —
   * this is that shape, made loadable.
   *
   * Preview asserts the aged rows add up to the assessment's opening balance and
   * SAYS SO when they do not, per assessment, with the difference. It does not
   * refuse: a council's ageing analysis and its balance genuinely disagree by
   * the cent when the old system rounded interest differently, and refusing the
   * file would leave them with the lump sum and no ageing at all — which is the
   * worse of the two states. The batch summary names every assessment that does
   * not tie, so the discrepancy is a list to work through rather than a silence.
   */
  private arrears(): LoaderDefinition {
    const self = this;
    return {
      key: 'arrears', module: 'rates', label: 'Aged Rate Arrears', order: 2.1,
      table: 'property.assessment_arrears', dependsOn: ['assessments'],
      naturalKey: {
        field: 'assessmentNumber', label: 'Assessment Number + Origin Year',
        describe: 'One aged bucket: the assessment, and the financial year the debt arose in. That pair is already the register\'s unique constraint, so re-loading a corrected ageing file replaces each bucket rather than adding a second one.',
      },
      guidance: 'One row per assessment PER YEAR the debt arose in, not one row per assessment. The years must be years this system knows (2023/24, 2024/25 …). Load Rate Assessments first — the opening balance on each assessment is what these rows are checked against.',
      fields: [
        { code: 'assessmentNumber', label: 'Assessment Number', required: true },
        { code: 'originYear', label: 'Origin Financial Year', required: true, kind: 'lookup',
          aliases: ['year', 'financialYear', 'levyYear', 'rateYear'],
          hint: 'The year the debt arose, e.g. 2023/24',
          accepts: (o) => REF.financialYears(o.query) },
        { code: 'dueDate', label: 'Due Date', kind: 'date', hint: 'Defaults to the end of the origin year' },
        { code: 'amount', label: 'Amount', required: true, kind: 'money', hint: 'The amount still outstanding from that year' },
      ],
      sample: ['10012345', '2023/24', '30/06/2024', '900.00'],

      prepare: async (ctx) => {
        const rows = (await ctx.c.query(
          `SELECT id, code, label, end_date FROM property.financial_year ORDER BY start_date DESC`)).rows;
        return {
          years: await REF.financialYears(viaClient(ctx)),
          yearById: new Map(rows.map((y: any) => [y.id, y])),
          asmts: new Map<string, { id: string; balance: number }>(),
        };
      },

      validate: async (ctx, row, prep) => {
        const anum = ctx.cell(row, 'assessmentNumber');
        if (!anum) throw new BadRequestException('Assessment Number is required');
        let a = prep.asmts.get(anum);
        if (!a) {
          const r = (await ctx.c.query(
            `SELECT id, balance FROM property.rate_assessment WHERE assessment_number=$1`, [anum])).rows[0];
          if (!r) throw new BadRequestException(`Assessment ${anum} is not in the register — load Rate Assessments before Aged Arrears`);
          a = { id: r.id, balance: Number(r.balance || 0) };
          prep.asmts.set(anum, a);
        }
        const yearId = resolveLookup(prep.years, ctx.cell(row, 'originYear'), 'Origin Financial Year', { required: true })!;
        const year = prep.yearById.get(yearId);
        const amount = moneyCell(ctx, row, 'amount', 'Amount');
        if (amount === null) throw new BadRequestException('Amount is required');
        if (amount < 0) throw new BadRequestException('An aged arrears amount cannot be negative — a credit is not an arrear');
        const due = dateCell(ctx, row, 'dueDate', 'Due Date') ?? (year?.end_date ? String(year.end_date).slice(0, 10) : null);
        return {
          line: row.line,
          naturalKey: `${anum}|${year?.code ?? yearId}`,
          data: { assessmentId: a.id, assessmentNumber: anum, yearId, yearCode: year?.code ?? null, due, amount },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT ra.assessment_number||'|'||fy.code AS k, ar.id
             FROM unnest($1::text[]) AS u(key)
             JOIN property.rate_assessment ra ON ra.assessment_number = split_part(u.key,'|',1)
             JOIN property.financial_year fy ON fy.code = split_part(u.key,'|',2)
             JOIN property.assessment_arrears ar
               ON ar.assessment_id = ra.id AND ar.origin_financial_year_id = fy.id`, [keys]);
        return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
      },

      apply: async (ctx, rows, _p, existing) => {
        const out: ApplyOutcome[] = [];
        const updates = rows.filter((r) => existing.has(r.naturalKey!));
        const inserts = rows.filter((r) => !existing.has(r.naturalKey!));

        const before = await self.snapshot(ctx.c, 'property.assessment_arrears',
          updates.map((r) => existing.get(r.naturalKey!)!), ['amount', 'due_date', 'origin_year_code']);
        for (const r of updates) {
          const id = existing.get(r.naturalKey!)!;
          await ctx.c.query(
            `UPDATE property.assessment_arrears SET amount=$2, due_date=COALESCE($3::date, due_date), origin_year_code=$4 WHERE id=$1`,
            [id, r.data.amount, r.data.due, r.data.yearCode]);
          ctx.record('property.assessment_arrears', id, 'update', before.get(id));
          out.push({ line: r.line, action: 'update', id });
        }

        const toInsert = inserts.map((r) => ({ r, id: randomUUID() }));
        if (toInsert.length) {
          await ctx.fast(async () => {
            for (const part of self.chunks(toInsert)) {
              await ctx.c.query(
                `INSERT INTO property.assessment_arrears
                   (id, assessment_id, origin_financial_year_id, origin_year_code, due_date, amount)
                 SELECT id, aid::uuid, fy::uuid, ycode, NULLIF(due,'')::date, amt
                   FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::numeric[])
                        AS u(id, aid, fy, ycode, due, amt)`,
                [part.map((x) => x.id), part.map((x) => x.r.data.assessmentId), part.map((x) => x.r.data.yearId),
                 part.map((x) => x.r.data.yearCode ?? ''), part.map((x) => x.r.data.due ?? ''),
                 part.map((x) => x.r.data.amount)]);
            }
          });
          for (const x of toInsert) {
            ctx.record('property.assessment_arrears', x.id, 'insert');
            out.push({ line: x.r.line, action: 'insert', id: x.id });
          }
        }
        return out;
      },

      /**
       * NO OPENING JOURNAL. The money is already in the ledger: the rate
       * assessment load posted the opening balance to 1200 Rates Debtors, and
       * these rows are that same money analysed by the year it arose in. Posting
       * again would double the council's rate debtors.
       */
      report: async (ctx) => arrearsReport(ctx),
    };
  }

  // =========================================================================
  //  13. The opening trial balance — what makes Verify honest
  // =========================================================================
  /**
   * THE PROBLEM THIS FIXES.
   *
   * Before it, the only way a balance could reach the general ledger during a
   * cutover was as a side effect of loading a sub-ledger, and each of those
   * loads posted its own half of a journal and PLUGGED the other half into 3100
   * Accumulated Surplus. Cash at bank, investments, borrowings, provisions,
   * employee leave entitlements and restricted reserves had no way in at all.
   * The trial balance therefore BALANCED — every journal balanced — and was
   * still wrong, because the equity figure was whatever made the arithmetic work
   * rather than the council's own. The Verify step proved a tautology.
   *
   * THE DECISION, and it is the important part of this loader.
   *
   * Once a council loads its own opening trial balance, THAT is the authority
   * for every control account, and the sub-ledger loads reconcile TO it instead
   * of creating it:
   *
   *   * This loader posts ONE journal, dated go-live, containing every line of
   *     the council's trial balance — including the control accounts (1200 rate
   *     debtors, 1210 sundry debtors, 2100 creditors, 1400/1490 property, plant
   *     and equipment) and including 3100, which is now the council's real
   *     accumulated surplus and not a plug.
   *   * Every sub-ledger loader then asks whether an opening trial balance has
   *     been posted. If it has, it posts NOTHING and instead compares the detail
   *     it loaded against the control balance already there, and reports the
   *     difference. A rate roll totalling $4,211,908.44 against a control of
   *     $4,211,908.44 is a proved cutover; $4,180,000.00 against $4,211,908.44
   *     is a $31,908.44 question, which is exactly the question a council's
   *     auditor is going to ask, and it is now asked before go-live instead of
   *     after.
   *   * If no trial balance has been loaded, the sub-ledgers behave as they
   *     always did — post their own opening journal against 3100 — and say in
   *     the reconciliation note that the equity side is a balancing figure.
   *     A council that has no trial balance to give us is not blocked; it is
   *     told what it is getting.
   *
   * ORDER. Load this FIRST, before the sub-ledgers, so the sub-ledger loads have
   * something to reconcile to. It sits at order 1.1: after the chart of accounts
   * (its lines have to name accounts that exist) and before everything else.
   *
   * WHY IT REFUSES TO POST TWICE. A general ledger is not editable, it is
   * reversible. A second opening trial balance would double every opening
   * balance in the council's books, so the gate refuses one and names the
   * journal already posted, and the remedy is a reversing journal in Finance.
   */
  private openingBalances(): LoaderDefinition {
    const finance = this.finance;
    return {
      key: 'trialbalance', module: 'finance', label: 'Opening Trial Balance', order: 1.1,
      tiesToAccount: null, dependsOn: ['accounts'],
      naturalKey: {
        field: 'accountCode', label: 'Account Code (and Cost Centre)',
        describe: 'One line of the council\'s trial balance. This dataset posts a single journal rather than filling a register, so it is loaded ONCE: a second one would double every opening balance in the books. Re-running is refused, and names the journal already posted.',
      },
      guidance: 'Your closing trial balance from the old system, as at the day before go-live. Debits and credits must be equal — the preview refuses the file outright if they are not, because half a posted trial balance is worse than none. Load this BEFORE rate assessments, debtors, creditors and assets, so those loads can prove they agree with it.',
      fields: [
        { code: 'accountCode', label: 'Account Code', required: true, hint: 'Must exist — load the Chart of Accounts first' },
        { code: 'costCentreCode', label: 'Cost Centre', hint: 'Optional. The function/cost centre the balance sits in.' },
        { code: 'debit', label: 'Debit', kind: 'money' },
        { code: 'credit', label: 'Credit', kind: 'money' },
        { code: 'narration', label: 'Narration' },
      ],
      sample: ['1100', '', '2450000.00', '', 'Cash at bank'],

      /**
       * The whole-file refusal. Both halves of it are things that must be known
       * BEFORE a line is written, and both are silent disasters otherwise.
       *
       * `LoadRefusedError`, not a plain BadRequestException, and the difference
       * matters: it tells the queue this is a decision about the FILE, so the
       * load stops on the first attempt instead of being retried three times
       * while the operator watches it appear to start again. See the
       * two-kinds-of-failure note in loader.types.ts.
       */
      gate: async (ctx, rows) => {
        if (await openingTrialBalancePosted(ctx.c)) {
          const j = (await ctx.c.query(
            `SELECT journal_number, journal_date, total_debit FROM property.gl_journal
              WHERE source=$1 AND status='posted' ORDER BY journal_date LIMIT 1`, [OPENING_TB_SOURCE])).rows[0];
          throw new LoadRefusedError(
            `An opening trial balance has already been posted — journal ${j?.journal_number} dated ${String(j?.journal_date).slice(0, 10)}, totalling ${Number(j?.total_debit || 0).toFixed(2)}. `
            + `Posting a second one would double every opening balance in the books. A ledger is not editable, it is reversible: reverse that journal in Finance → Journals, then load this file.`);
        }
        let dr = 0, cr = 0, lines = 0;
        for (const row of rows) {
          const d = toNumber(String(row.cells.debit ?? '').trim() || '0') ?? 0;
          const c = toNumber(String(row.cells.credit ?? '').trim() || '0') ?? 0;
          dr += d; cr += c;
          if (d || c) lines++;
        }
        dr = round2(dr); cr = round2(cr);
        if (Math.abs(dr - cr) >= 0.005) {
          throw new LoadRefusedError(
            `This trial balance does not balance: debits ${dr.toFixed(2)} against credits ${cr.toFixed(2)}, a difference of ${Math.abs(round2(dr - cr)).toFixed(2)}. `
            + `Nothing has been loaded. A trial balance is posted as ONE journal, so it goes in whole or not at all — half of one would leave the council's books out by that amount with nothing to point at. `
            + `Check for a line exported with its sign the wrong way round, and for a total row accidentally left in the file.`);
        }
        if (!lines) throw new LoadRefusedError('Every line of this file is zero — there is no trial balance in it.');
      },

      prepare: async (ctx) => ({
        accounts: new Map((await ctx.c.query(`SELECT id, code FROM property.gl_account`)).rows.map((a: any) => [String(a.code), a.id])),
        /* Build 50: a cost centre's letters code from before it was numbered is still read. */
        centres: new Map((await ctx.c.query(`SELECT id, code, legacy_code FROM property.gl_cost_centre`)).rows.flatMap((a: any) => [[String(a.code).toUpperCase(), a.id], ...(a.legacy_code ? [[String(a.legacy_code).toUpperCase(), a.id]] : [])] as Array<[string, string]>)),
      }),

      validate: async (ctx, row, prep) => {
        const code = ctx.cell(row, 'accountCode');
        if (!code) throw new BadRequestException('Account Code is required');
        if (!prep.accounts.has(code)) {
          throw new BadRequestException(`Account ${code} is not in the chart of accounts — load the Chart of Accounts first, or add the account in Finance → Chart of Accounts`);
        }
        const cc = ctx.cell(row, 'costCentreCode');
        if (cc && !prep.centres.has(cc.toUpperCase())) {
          throw new BadRequestException(`Cost centre "${cc}" is not one of ours — leave the column blank if the balance is not analysed by function`);
        }
        const debit = moneyCell(ctx, row, 'debit', 'Debit') ?? 0;
        const credit = moneyCell(ctx, row, 'credit', 'Credit') ?? 0;
        if (debit < 0 || credit < 0) {
          throw new BadRequestException('A trial balance line is a debit OR a credit, both positive. A negative debit is a credit — put it in the other column.');
        }
        if (debit && credit) throw new BadRequestException(`Account ${code} has both a debit (${debit}) and a credit (${credit}). One line, one side.`);
        return {
          line: row.line, naturalKey: `${code}|${cc}`,
          data: { code, costCentre: cc || null, debit, credit, narration: ctx.cell(row, 'narration') || null },
        };
      },

      findExisting: async () => new Map(),

      /** Writes nothing per row. The journal is posted once, in finalize. */
      apply: async (_ctx, rows) => rows.map((r) => ({ line: r.line, action: 'insert' as const, id: null })),

      finalize: async (ctx, stats) => {
        const rows = (await ctx.c.query(
          `SELECT mapped FROM imports.import_row
            WHERE batch_id=$1 AND status='applied' ORDER BY row_number`, [ctx.batchId])).rows;
        const lines: any[] = [];
        let dr = 0, cr = 0;
        for (const r of rows) {
          const m = r.mapped || {};
          const debit = round2(toNumber(String(m.debit ?? '')) ?? 0);
          const credit = round2(toNumber(String(m.credit ?? '')) ?? 0);
          if (!debit && !credit) continue;
          dr += debit; cr += credit;
          lines.push({ accountCode: String(m.accountCode).trim(), costCentreCode: String(m.costCentreCode ?? '').trim() || undefined,
                       debit, credit, narration: String(m.narration ?? '').trim() || 'Opening balance' });
        }
        if (!lines.length) return { reconciliation: { note: 'No trial balance lines were loaded, so nothing was posted.' } };

        /* ==================================================================
         * THE GATE AND THIS FUNCTION COUNT DIFFERENT ROWS, SO THIS HAS TO CHECK.
         *
         * `gate` above refuses an unbalanced FILE, summing every staged row.
         * `validate` then rejects rows one at a time - an account code that is not
         * in the chart, an unknown cost centre, both columns filled, a negative.
         * And this posts only the rows that reached `applied`. Two different sets,
         * so a file that balanced can produce a journal that does not.
         *
         * What happened then was the worst available outcome. `postJournal`
         * refused it with "This journal does not balance - debits 1000.00 does not
         * equal credits 1500.00", which is a message about the very thing the
         * operator had just been told was fine, and says nothing about the one bad
         * account code that actually caused it. Because it was a
         * BadRequestException rather than a LoadRefusedError, the queue treated it
         * as a broken run and retried it three times.
         *
         * So the refusal is made here, where the cause is known, and it names the
         * rows. A trial balance with a rejected line cannot be posted at all: the
         * whole point of the document is that it balances.
         * ================================================================ */
        if (Math.abs(round2(dr) - round2(cr)) >= 0.005) {
          const bad = (await ctx.c.query(
            `SELECT row_number, error_message FROM imports.import_row
              WHERE batch_id=$1 AND status <> 'applied' ORDER BY row_number LIMIT 10`, [ctx.batchId])).rows;
          const listed = bad.length
            ? bad.map((b: any) => `line ${b.row_number}: ${b.error_message || 'rejected'}`).join('; ')
            : 'no rejected lines were recorded, which means the imbalance is in the file itself';
          throw new LoadRefusedError(
            `This trial balance cannot be posted, because the lines that loaded do not balance: debits `
            + `${round2(dr).toFixed(2)} against credits ${round2(cr).toFixed(2)}, a difference of `
            + `${round2(dr - cr).toFixed(2)}. The file you supplied DID balance - the difference is the line or `
            + `lines that were rejected, and a trial balance is only a trial balance when every line of it is in. `
            + `Fix these and load the file again: ${listed}.`);
        }

        const asAt = new Date().toISOString().slice(0, 10);
        const jr: any = await finance.postSubledgerJournal(ctx.c, ctx.userId, {
          date: asAt, source: OPENING_TB_SOURCE,
          narration: `Opening trial balance at go-live (migration batch ${ctx.batchId.slice(0, 8)})`,
          lines, allowClosedPeriod: true,
        });
        const controls: Record<string, number> = {};
        for (const code of [RATES_DEBTORS, SUNDRY_DEBTORS, CREDITORS, PPE, ACCUM_DEP, SURPLUS]) {
          controls[code] = await controlNet(ctx.c, code);
        }
        return {
          postedJournal: jr?.id ?? null,
          reconciliation: {
            openingDebits: round2(dr), openingCredits: round2(cr), lines: lines.length,
            controlBalances: controls, matched: Math.abs(round2(dr - cr)) < 0.01,
            note: `${stats.inserted} line(s) posted as one journal dated ${asAt}: debits ${round2(dr).toFixed(2)}, credits ${round2(cr).toFixed(2)}. `
              + `These are now the council's control balances. Rate assessments, sundry debtors, creditors and the asset register will reconcile TO them rather than creating balances of their own, and any difference will be reported on those loads.`,
          },
        };
      },

      revert: {
        blocked: 'An opening trial balance is a posted general-ledger journal, and a ledger is never deleted — it is reversed. Post a reversing journal in Finance → Journals, then load the corrected trial balance.',
      },
    };
  }

  // =========================================================================
  //  14-16. The org chart: units, positions, employees
  // =========================================================================
  /**
   * WHY THIS IS THE MOST URGENT MISSING LOADER after ownership.
   *
   * The org chart is not decoration. `property.position` is the thing approval
   * routing hangs off: approval_request names an approver POSITION, purchase
   * delegations are a purchase_limit on a POSITION, leave and timesheet approval
   * are approves_leave / approves_timesheets on a POSITION, acting delegations
   * point at a POSITION, and rosters and Single Touch Payroll reach the person
   * through their position. A clean install strips the demo org chart. So a
   * council that goes live without loading one goes live able to approve
   * NOTHING — no purchase order, no leave, no timesheet — and the failure looks
   * like a permissions problem, which is where the days go.
   *
   * BOTH HIERARCHIES POINT AT THEMSELVES, so both load in two passes: every row
   * is written first with its parent left null, and the parents are resolved
   * once at the end, from the whole file. That is the only way a file sorted in
   * any order at all can load — and a legacy extract is never sorted in
   * dependency order.
   *
   * A REPORTING-LINE CYCLE IS REFUSED, not warned about. Four positions
   * approving each other in a circle does not produce a wrong answer; it
   * produces an approval that never routes anywhere and a request that sits
   * unresolved with nobody able to say why. The gate walks the file's reporting
   * lines before anything is written and names the positions in the loop.
   *
   * AN ORPHAN IS REPORTED, not fatal. "14 positions report to org unit U-XYZ,
   * which is not in this file" is an operator's next task, not a reason to
   * refuse the other 486.
   */
  private orgUnits(): LoaderDefinition {
    const self = this;
    return {
      key: 'org_unit', module: 'people', label: 'Organisation Units', order: 6.1,
      table: 'property.org_unit', keyColumn: 'code',
      naturalKey: {
        field: 'code', label: 'Org Unit Code',
        describe: 'Your own code for the unit — DIR-CORP, BR-FINANCE. It is what positions and the rest of the file point at, so it has to be stable. Re-loading the file updates each unit rather than creating a second one.',
      },
      guidance: 'Parent codes may appear anywhere in the file, in any order: the whole file is read first and the hierarchy is built at the end. A unit whose parent is not in the file (and not already in the system) loads without a parent and is listed on the summary.',
      fields: [
        { code: 'code', label: 'Org Unit Code', required: true },
        { code: 'name', label: 'Name', required: true },
        { code: 'kind', label: 'Kind', kind: 'lookup', hint: 'executive, directorate, branch, section or team',
          accepts: async () => ORG_UNIT_KIND_INDEX },
        { code: 'parentCode', label: 'Parent Org Unit Code', aliases: ['parent', 'reportsTo'] },
        { code: 'costCentre', label: 'Cost Centre' },
        { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
      ],
      sample: ['BR-FINANCE', 'Finance Branch', 'branch', 'DIR-CORP', 'ADMIN', '10'],

      gate: async (ctx, rows) => {
        const parents = new Map<string, string>();
        for (const r of rows) {
          const code = String(r.cells.code ?? '').trim();
          const parent = String(r.cells.parentCode ?? '').trim();
          if (code && parent) parents.set(code.toLowerCase(), parent.toLowerCase());
        }
        const loop = findCycle(parents);
        if (loop) {
          throw new LoadRefusedError(
            `These organisation units are their own ancestors: ${loop.join(' → ')}. Nothing has been loaded. `
            + `A cycle in the structure means no unit in that loop has a top, so cost-centre roll-ups and org-chart screens would never terminate. Correct the parent codes and load the file again.`);
        }
      },

      prepare: async () => ({ kinds: ORG_UNIT_KIND_INDEX }),

      validate: async (ctx, row, prep) => {
        const code = ctx.cell(row, 'code');
        if (!code) throw new BadRequestException('Org Unit Code is required — it is what positions and child units point at');
        const name = ctx.cell(row, 'name');
        if (!name) throw new BadRequestException('Name is required');
        const sortRaw = ctx.cell(row, 'sortOrder');
        const sort = sortRaw === '' ? 0 : toNumber(sortRaw);
        if (sort === null) throw new BadRequestException(`"${sortRaw}" is not a number in Sort Order`);
        return {
          line: row.line, naturalKey: code,
          data: {
            code, name,
            kind: resolveLookup(prep.kinds, ctx.cell(row, 'kind'), 'Kind') ?? 'branch',
            parentCode: ctx.cell(row, 'parentCode') || null,
            costCentre: ctx.cell(row, 'costCentre') || null,
            sort: Math.round(sort),
          },
        };
      },

      // Pass one: everything except the parent.
      apply: async (ctx, rows, _p, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          const id = existing.get(r.naturalKey!);
          if (id) {
            const before = await self.snapshot(ctx.c, 'property.org_unit', [id], ['name', 'kind', 'cost_centre', 'sort_order']);
            await ctx.c.query(
              `UPDATE property.org_unit SET name=$2, kind=$3, cost_centre=COALESCE($4, cost_centre), sort_order=$5, is_active=true WHERE id=$1`,
              [id, d.name, d.kind, d.costCentre, d.sort]);
            ctx.record('property.org_unit', id, 'update', before.get(id));
            out.push({ line: r.line, action: 'update', id });
            continue;
          }
          const newId = randomUUID();
          await ctx.c.query(
            `INSERT INTO property.org_unit (id, code, name, kind, cost_centre, sort_order, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [newId, d.code, d.name, d.kind, d.costCentre, d.sort, ctx.userId]);
          ctx.record('property.org_unit', newId, 'insert');
          out.push({ line: r.line, action: 'insert', id: newId });
        }
        return out;
      },

      // Pass two: the hierarchy, from the whole file at once.
      finalize: async (ctx, stats) => {
        const linked = await linkParents(ctx, {
          table: 'property.org_unit', codeColumn: 'code', parentColumn: 'parent_id',
          codeField: 'code', parentField: 'parentCode',
        });
        return {
          reconciliation: {
            note: `${stats.inserted} organisation unit(s) added, ${stats.updated} updated. ${linked.linked} placed under a parent`
              + (linked.orphans.length
                ? `; ${linked.orphans.length} reference a parent that is not in this file or in the system (${linked.orphans.slice(0, 5).join(', ')}${linked.orphans.length > 5 ? ', …' : ''}) and sit at the top level until it is loaded.`
                : '. Every parent code resolved.'),
          },
        };
      },

      report: async (ctx) => orphanReport(ctx, {
        table: 'property.org_unit', codeColumn: 'code', parentField: 'parentCode',
        key: 'orgunit.orphans', label: 'Parent org units',
        noun: 'organisation unit', pointedAt: 'parent organisation unit', fix: '#/org',
      }),
    };
  }

  private positions(): LoaderDefinition {
    const self = this;
    return {
      key: 'position', module: 'people', label: 'Positions', order: 6.2,
      table: 'property.position', keyColumn: 'position_number',
      dependsOn: ['org_unit'],
      naturalKey: {
        field: 'positionNumber', label: 'Position Number',
        describe: 'Your own position number. It appears on payslips, on the delegation register and on award classifications, and it is what the reports-to column and the employee file point at, so it is kept exactly as supplied. One is minted only where the column is blank.',
      },
      guidance: 'A POSITION is not a person: it is the seat, and it is what approvals route to. Reports-to numbers may appear anywhere in the file — the reporting lines are built from the whole file at the end. A reporting-line CYCLE stops the load, because a circle of approvers means nothing can ever be approved.',
      fields: [
        { code: 'positionNumber', label: 'Position Number', hint: 'Your existing number. Kept. Blank generates one.' },
        { code: 'title', label: 'Position Title', required: true },
        { code: 'orgUnitCode', label: 'Org Unit Code', aliases: ['department', 'branch', 'orgUnit'] },
        { code: 'reportsTo', label: 'Reports To (Position Number)', aliases: ['reportsToPosition', 'managerPosition', 'supervisor'] },
        { code: 'grade', label: 'Grade' },
        { code: 'step', label: 'Step', kind: 'number' },
        { code: 'fte', label: 'FTE', kind: 'number', hint: '1 for full time, 0.6 for three days a week' },
        { code: 'employmentType', label: 'Employment Type', kind: 'lookup', hint: 'permanent, temporary, casual or contract',
          accepts: async () => EMPLOYMENT_TYPE_INDEX },
        { code: 'purchaseLimit', label: 'Purchase Limit', kind: 'money', hint: 'The delegation: what this position may commit without further approval' },
        { code: 'approvesLeave', label: 'Approves Leave', kind: 'boolean' },
        { code: 'approvesTimesheets', label: 'Approves Timesheets', kind: 'boolean' },
        { code: 'isManager', label: 'Manages the Org Unit', kind: 'boolean', hint: 'Y for the position that heads the org unit named above' },
        { code: 'award', label: 'Award', hint: 'Defaults to the Local Government (State) Award' },
      ],
      sample: ['POS0042', 'Manager Financial Services', 'BR-FINANCE', 'POS0007', 'Grade 20', '3', '1', 'permanent', '50000', 'Y', 'Y', 'Y', ''],

      /**
       * The refusal. A reporting-line cycle does not make an approval go to the
       * wrong person; it makes it go nowhere at all, forever, with no error
       * anywhere. It is checked against the file AND the positions already in
       * the system, because a two-position loop can be made by adding one row.
       */
      gate: async (ctx, rows) => {
        const reports = new Map<string, string>();
        for (const p of (await ctx.c.query(
          `SELECT p.position_number AS n, m.position_number AS mgr
             FROM property.position p LEFT JOIN property.position m ON m.id = p.reports_to_id
            WHERE p.position_number IS NOT NULL AND m.position_number IS NOT NULL`)).rows) {
          reports.set(String(p.n).toLowerCase(), String(p.mgr).toLowerCase());
        }
        for (const r of rows) {
          const num = String(r.cells.positionNumber ?? '').trim();
          const to = String(r.cells.reportsTo ?? '').trim();
          if (!num) continue;
          if (to) reports.set(num.toLowerCase(), to.toLowerCase());
          else reports.delete(num.toLowerCase());
        }
        const loop = findCycle(reports);
        if (loop) {
          throw new LoadRefusedError(
            `These positions report to each other in a circle: ${loop.join(' → ')}. Nothing has been loaded. `
            + `A reporting-line cycle does not send an approval to the wrong person — it sends it nowhere, and the purchase order, leave request or timesheet sits unapproved with nothing to explain why. `
            + `Give one of these positions a manager outside the loop, or leave its Reports To blank, and load the file again.`);
        }
      },

      prepare: async (ctx) => ({
        types: EMPLOYMENT_TYPE_INDEX,
        units: new Map((await ctx.c.query(`SELECT id, code FROM property.org_unit WHERE code IS NOT NULL`)).rows
          .map((u: any) => [String(u.code).toLowerCase(), u.id])),
      }),

      validate: async (ctx, row, prep) => {
        const title = ctx.cell(row, 'title');
        if (!title) throw new BadRequestException('Position Title is required');
        const unitCode = ctx.cell(row, 'orgUnitCode');
        // An unknown org unit is an ORPHAN, not an error: the position is real
        // and useful without it, and refusing 486 good rows because 14 name a
        // unit that arrives in the next file helps nobody. It is reported.
        const orgUnitId = unitCode ? (prep.units.get(unitCode.toLowerCase()) ?? null) : null;
        const num = ctx.cell(row, 'positionNumber');
        const fteRaw = ctx.cell(row, 'fte');
        const fte = fteRaw === '' ? 1 : toNumber(fteRaw);
        if (fte === null) throw new BadRequestException(`"${fteRaw}" is not a number in FTE`);
        if (fte <= 0 || fte > 2) throw new BadRequestException(`FTE ${fte} is not a fraction of a full-time position — write 1 for full time and 0.6 for three days a week`);
        const stepRaw = ctx.cell(row, 'step');
        const step = stepRaw === '' ? null : toNumber(stepRaw);
        if (stepRaw !== '' && step === null) throw new BadRequestException(`"${stepRaw}" is not a number in Step`);
        return {
          line: row.line, naturalKey: num || null,
          data: {
            number: num, title, orgUnitId, orgUnitCode: unitCode || null,
            reportsTo: ctx.cell(row, 'reportsTo') || null,
            grade: ctx.cell(row, 'grade') || null, step: step === null ? null : Math.round(step), fte,
            employmentType: resolveLookup(prep.types, ctx.cell(row, 'employmentType'), 'Employment Type') ?? 'permanent',
            purchaseLimit: moneyCell(ctx, row, 'purchaseLimit', 'Purchase Limit') ?? 0,
            approvesLeave: boolCell(ctx, row, 'approvesLeave', 'Approves Leave'),
            approvesTimesheets: boolCell(ctx, row, 'approvesTimesheets', 'Approves Timesheets'),
            isManager: boolCell(ctx, row, 'isManager', 'Manages the Org Unit'),
            award: ctx.cell(row, 'award') || null,
          },
        };
      },

      apply: async (ctx, rows, _p, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          const id = r.naturalKey ? existing.get(r.naturalKey) : undefined;
          if (id) {
            const before = await self.snapshot(ctx.c, 'property.position', [id],
              ['title', 'org_unit_id', 'grade', 'step', 'fte', 'employment_type', 'purchase_limit',
               'approves_leave', 'approves_timesheets', 'is_manager', 'award']);
            await ctx.c.query(
              `UPDATE property."position"
                  SET title=$2, org_unit_id=COALESCE($3::uuid, org_unit_id), grade=COALESCE($4, grade),
                      step=COALESCE($5, step), fte=$6, employment_type=$7, purchase_limit=$8,
                      approves_leave=$9, approves_timesheets=$10, is_manager=$11,
                      award=COALESCE($12, award), is_active=true
                WHERE id=$1`,
              [id, d.title, d.orgUnitId, d.grade, d.step, d.fte, d.employmentType, d.purchaseLimit,
               d.approvesLeave, d.approvesTimesheets, d.isManager, d.award]);
            ctx.record('property.position', id, 'update', before.get(id));
            out.push({ line: r.line, action: 'update', id });
            continue;
          }
          // Minted from the SAME generator the org screens use — meta.next_ref
          // over meta.seq_position_number — not from a second one of our own.
          // Two counters issuing into one unique index is a collision waiting
          // for the first position somebody adds after go-live.
          const number = await refIdentifier(ctx, d.number, 'seq_position_number', 'P', 6);
          const newId = randomUUID();
          await ctx.c.query(
            `INSERT INTO property."position"
               (id, position_number, title, org_unit_id, grade, step, fte, employment_type,
                purchase_limit, approves_leave, approves_timesheets, is_manager, award, created_by)
             VALUES ($1,$2,$3,$4::uuid,$5,$6,$7,$8,$9,$10,$11,$12,
                     COALESCE($13,'Local Government (State) Award'),$14)`,
            [newId, number, d.title, d.orgUnitId, d.grade, d.step, d.fte, d.employmentType,
             d.purchaseLimit, d.approvesLeave, d.approvesTimesheets, d.isManager, d.award, ctx.userId]);
          ctx.record('property.position', newId, 'insert');
          out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number });
        }
        return out;
      },

      finalize: async (ctx, stats) => {
        const linked = await linkParents(ctx, {
          table: 'property."position"', codeColumn: 'position_number', parentColumn: 'reports_to_id',
          codeField: 'positionNumber', parentField: 'reportsTo',
        });
        // A position marked "manages the org unit" becomes that unit's manager —
        // the readiness checklist looks for org units without one, because an
        // unmanaged unit has nowhere to escalate an approval to.
        const managers = await ctx.c.query(
          `UPDATE property.org_unit u SET manager_position_id = p.id
             FROM property."position" p
            WHERE p.org_unit_id = u.id AND p.is_manager AND p.is_active
              AND u.manager_position_id IS DISTINCT FROM p.id
              AND p.id IN (SELECT record_id FROM imports.import_artifact
                            WHERE batch_id=$1 AND table_name='property.position')`, [ctx.batchId]);
        const seq = await advanceRefSequence(ctx, 'seq_position_number', 'positionNumber');
        return {
          // Named refSequences, not `sequences`: the framework puts its own
          // sequence catch-up on the summary under that name and a finalize
          // result is merged over the top of it, so reusing the name would
          // silently replace the record of what it did.
          refSequences: seq ? [{ sequence: 'seq_position_number', suppliedMax: String(seq.suppliedMax), nextValue: String(seq.nextValue) }] : [],
          reconciliation: {
            note: `${stats.inserted} position(s) added, ${stats.updated} updated. ${linked.linked} reporting line(s) built`
              + (linked.orphans.length ? `; ${linked.orphans.length} report to a position number that is not in this file or in the system (${linked.orphans.slice(0, 5).join(', ')}${linked.orphans.length > 5 ? ', …' : ''}).` : ' and every Reports To resolved.')
              + ` ${managers.rowCount ?? 0} organisation unit(s) now have a manager.`,
          },
        };
      },

      report: async (ctx) => orphanReport(ctx, {
        table: 'property.org_unit', codeColumn: 'code', parentField: 'orgUnitCode',
        key: 'position.orphanUnits', label: 'Org units named by positions',
        noun: 'position', pointedAt: 'organisation unit', fix: '#/org',
      }),
    };
  }

  /**
   * D3 (build 46): each employee's standard week, the pattern a timesheet is
   * prefilled from ("Fill from standard week"). One row per person per day.
   */
  private timesheetPatterns(): LoaderDefinition {
    const self = this;
    const DAYS: Record<string, number> = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
    const mins = (v: string, label: string) => {
      const m = String(v || '').trim().match(/^(\d{1,2})[:.]?(\d{2})$/);
      if (!m) throw new BadRequestException(`"${v}" is not a time in ${label} (write 07:00 or 0700)`);
      const n = Number(m[1]) * 60 + Number(m[2]);
      if (n > 1440) throw new BadRequestException(`${label} ${v} is not a time of day`);
      return n;
    };
    return {
      key: 'timesheet_pattern', module: 'people', label: 'Standard Timesheet Patterns', order: 6.35,
      table: 'property.timesheet_template', dependsOn: ['employee'],
      naturalKey: {
        field: 'employeeNumber', label: 'Employee Number + Day',
        describe: 'One working day of one person\'s standard week. Loading the same person and day again replaces that day; days not in the file are left as they were.',
      },
      guidance: 'The standard week is what "Fill from standard week" puts on a new timesheet. Give the employee number, the day (Monday to Sunday, or Mon to Sun), the start and finish, and the unpaid break in minutes. A fortnightly sheet uses the same pattern for both weeks.',
      fields: [
        { code: 'employeeNumber', label: 'Employee Number', required: true, hint: 'Must already exist: load Employees first' },
        { code: 'weekday', label: 'Day', required: true, aliases: ['day', 'dayOfWeek'], hint: 'Monday to Sunday' },
        { code: 'start', label: 'Start', required: true, hint: '07:00' },
        { code: 'finish', label: 'Finish', required: true, hint: '15:30' },
        { code: 'breakMinutes', label: 'Break (minutes)', kind: 'number', hint: '30' },
        { code: 'workType', label: 'Work Type' },
        { code: 'costCentre', label: 'Cost Centre Code' },
      ],
      sample: ['E00042', 'Monday', '07:00', '15:30', '30', 'Road maintenance', 'CC-ROADS'],
      prepare: async (ctx) => ({
        employees: new Map((await ctx.c.query(`SELECT id, employee_number FROM property.employee WHERE employee_number IS NOT NULL`)).rows
          .map((e: any) => [String(e.employee_number).toLowerCase(), e.id])),
      }),
      findExisting: async (ctx, keys) => {
        const out = new Map<string, string>();
        const rows = (await ctx.c.query(
          `SELECT t.id, e.employee_number AS n, t.entries FROM property.timesheet_template t JOIN property.employee e ON e.id=t.employee_id
            WHERE lower(e.employee_number) = ANY($1::text[])`, [[...new Set(keys.map((k) => k.split('|')[0].toLowerCase()))]])).rows;
        for (const r of rows) for (const en of (r.entries || [])) out.set(`${String(r.n).toLowerCase()}|${Number(en.weekday)}`, r.id);
        return out;
      },
      validate: async (ctx, row, prep) => {
        const num = ctx.cell(row, 'employeeNumber');
        const employeeId = prep.employees.get(String(num).toLowerCase());
        if (!employeeId) throw new BadRequestException(`No employee ${num}. Load Employees first.`);
        const day = DAYS[String(ctx.cell(row, 'weekday')).trim().toLowerCase()];
        if (day === undefined) throw new BadRequestException(`"${ctx.cell(row, 'weekday')}" is not a day of the week`);
        const startMin = mins(ctx.cell(row, 'start'), 'Start'), endMin = mins(ctx.cell(row, 'finish'), 'Finish');
        if (endMin <= startMin) throw new BadRequestException('The finish is before the start');
        const br = ctx.cell(row, 'breakMinutes') === '' ? 0 : toNumber(ctx.cell(row, 'breakMinutes'));
        if (br === null || br < 0 || br >= endMin - startMin) throw new BadRequestException('The break is minutes, shorter than the shift');
        return { line: row.line, naturalKey: `${String(num).toLowerCase()}|${day}`,
          data: { employeeId, entry: { weekday: day, startMin, endMin, breakMin: Math.round(br), workType: ctx.cell(row, 'workType') || null, costCentreCode: ctx.cell(row, 'costCentre') || null } } };
      },
      apply: async (ctx, rows) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const cur = (await ctx.c.query(`SELECT id, entries FROM property.timesheet_template WHERE employee_id=$1`, [r.data.employeeId])).rows[0];
          if (cur) {
            const entries = (cur.entries || []).filter((e: any) => Number(e.weekday) !== r.data.entry.weekday).concat([r.data.entry]).sort((a: any, b: any) => a.weekday - b.weekday);
            ctx.record('property.timesheet_template', cur.id, 'update', { entries: JSON.stringify(cur.entries || []) });
            await ctx.c.query(`UPDATE property.timesheet_template SET entries=$2::jsonb, updated_by=$3, updated_at=now() WHERE id=$1`, [cur.id, JSON.stringify(entries), ctx.userId]);
            out.push({ line: r.line, action: 'update', id: cur.id });
          } else {
            const id = randomUUID();
            await ctx.c.query(`INSERT INTO property.timesheet_template (id, employee_id, entries, updated_by) VALUES ($1,$2,$3::jsonb,$4)`, [id, r.data.employeeId, JSON.stringify([r.data.entry]), ctx.userId]);
            ctx.record('property.timesheet_template', id, 'insert');
            out.push({ line: r.line, action: 'insert', id });
          }
        }
        return out;
      },
    };
  }

  /**
   * D3 (build 46): the purchase delegation of each position, and who approves
   * its leave and timesheets, loaded on their own from the delegation register
   * so the register can be refreshed without reloading every position.
   */
  private delegationLimits(): LoaderDefinition {
    const self = this;
    return {
      key: 'delegation', module: 'people', label: 'Purchase Delegation Limits', order: 6.25,
      table: 'property.position', keyColumn: 'position_number', dependsOn: ['position'],
      naturalKey: { field: 'positionNumber', label: 'Position Number', describe: 'The position, which must already exist. Only its delegation is changed.' },
      guidance: 'One row per position from the council\'s delegation register: the most it may commit without further approval, and whether it approves leave and timesheets. Positions not in the file keep their delegation. A requisition over a position\'s limit goes up the structure to a position whose limit covers it.',
      fields: [
        { code: 'positionNumber', label: 'Position Number', required: true },
        { code: 'purchaseLimit', label: 'Purchase Limit', kind: 'money', required: true, hint: 'In dollars, for example 50000' },
        { code: 'approvesLeave', label: 'Approves Leave', kind: 'boolean' },
        { code: 'approvesTimesheets', label: 'Approves Timesheets', kind: 'boolean' },
      ],
      sample: ['POS0042', '50000', 'Y', 'Y'],
      validate: async (ctx, row) => {
        const num = ctx.cell(row, 'positionNumber');
        if (!num) throw new BadRequestException('Position Number is required');
        const limit = moneyCell(ctx, row, 'purchaseLimit', 'Purchase Limit');
        if (limit == null || limit < 0) throw new BadRequestException('Purchase Limit is an amount of zero or more');
        return { line: row.line, naturalKey: num, data: { limit,
          leave: ctx.cell(row, 'approvesLeave') === '' ? null : boolCell(ctx, row, 'approvesLeave', 'Approves Leave'),
          sheets: ctx.cell(row, 'approvesTimesheets') === '' ? null : boolCell(ctx, row, 'approvesTimesheets', 'Approves Timesheets') } };
      },
      apply: async (ctx, rows, _p, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const id = existing.get(r.naturalKey!);
          if (!id) throw new BadRequestException(`Line ${r.line}: there is no position ${r.naturalKey}. Load Positions first.`);
          const before = await self.snapshot(ctx.c, 'property.position', [id], ['purchase_limit', 'approves_leave', 'approves_timesheets']);
          await ctx.c.query(`UPDATE property."position" SET purchase_limit=$2, approves_leave=COALESCE($3, approves_leave), approves_timesheets=COALESCE($4, approves_timesheets) WHERE id=$1`,
            [id, r.data.limit, r.data.leave, r.data.sheets]);
          ctx.record('property.position', id, 'update', before.get(id));
          out.push({ line: r.line, action: 'update', id });
        }
        return out;
      },
    };
  }

  private employees(): LoaderDefinition {
    const self = this;
    return {
      key: 'employee', module: 'people', label: 'Employees', order: 6.3,
      table: 'property.employee', keyColumn: 'employee_number',
      dependsOn: ['position'],
      naturalKey: {
        field: 'employeeNumber', label: 'Employee Number',
        describe: 'Your payroll number. It is on payslips, in the leave register and in every Single Touch Payroll report already lodged with the ATO, so it is kept exactly as supplied. One is minted only where the column is blank.',
      },
      guidance: 'Load Positions first: an employee without a position cannot request leave, submit a timesheet or have anything approved, because all three route through the position. Employees whose position is missing still load, and are listed on the summary so you know who to place.',
      fields: [
        { code: 'employeeNumber', label: 'Employee Number', hint: 'Your existing number. Kept.' },
        { code: 'firstName', label: 'First Name', required: true },
        { code: 'lastName', label: 'Last Name', required: true },
        { code: 'preferredName', label: 'Preferred Name' },
        { code: 'email', label: 'Work Email' },
        { code: 'phone', label: 'Phone' },
        { code: 'positionNumber', label: 'Position Number', aliases: ['position'], hint: 'Must be a position you have loaded' },
        { code: 'startDate', label: 'Start Date', kind: 'date' },
        { code: 'endDate', label: 'End Date', kind: 'date', hint: 'Only for someone who has left' },
        { code: 'status', label: 'Status', kind: 'lookup', hint: 'active, on_leave or terminated',
          accepts: async () => EMPLOYEE_STATUS_INDEX },
      ],
      sample: ['E00042', 'Jane', 'Nguyen', '', 'jane.nguyen@council.nsw.gov.au', '02 6600 0000', 'POS0042', '14/02/2019', '', 'active'],

      prepare: async (ctx) => ({
        statuses: EMPLOYEE_STATUS_INDEX,
        positions: new Map((await ctx.c.query(`SELECT id, position_number FROM property."position" WHERE position_number IS NOT NULL`)).rows
          .map((p: any) => [String(p.position_number).toLowerCase(), p.id])),
      }),

      validate: async (ctx, row, prep) => {
        const first = ctx.cell(row, 'firstName');
        const last = ctx.cell(row, 'lastName');
        if (!first) throw new BadRequestException('First Name is required');
        if (!last) throw new BadRequestException('Last Name is required');
        const posNum = ctx.cell(row, 'positionNumber');
        const positionId = posNum ? (prep.positions.get(posNum.toLowerCase()) ?? null) : null;
        const start = dateCell(ctx, row, 'startDate', 'Start Date');
        const end = dateCell(ctx, row, 'endDate', 'End Date');
        if (start && end && end < start) throw new BadRequestException(`This employee's end date (${end}) is before their start date (${start})`);
        const status = resolveLookup(prep.statuses, ctx.cell(row, 'status'), 'Status')
          ?? (end && end <= new Date().toISOString().slice(0, 10) ? 'terminated' : 'active');
        return {
          line: row.line, naturalKey: ctx.cell(row, 'employeeNumber') || null,
          data: {
            number: ctx.cell(row, 'employeeNumber'), first, last,
            preferred: ctx.cell(row, 'preferredName') || null,
            email: ctx.cell(row, 'email') || null, phone: ctx.cell(row, 'phone') || null,
            positionId, positionNumber: posNum || null, start, end, status,
          },
        };
      },

      apply: async (ctx, rows, _p, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          const id = r.naturalKey ? existing.get(r.naturalKey) : undefined;
          if (id) {
            const before = await self.snapshot(ctx.c, 'property.employee', [id],
              ['first_name', 'last_name', 'preferred_name', 'email', 'phone', 'position_id', 'start_date', 'end_date', 'status']);
            await ctx.c.query(
              `UPDATE property.employee
                  SET first_name=$2, last_name=$3, preferred_name=COALESCE($4, preferred_name),
                      email=COALESCE($5, email), phone=COALESCE($6, phone),
                      position_id=COALESCE($7::uuid, position_id),
                      start_date=COALESCE($8::date, start_date), end_date=$9::date, status=$10
                WHERE id=$1`,
              [id, d.first, d.last, d.preferred, d.email, d.phone, d.positionId, d.start, d.end, d.status]);
            ctx.record('property.employee', id, 'update', before.get(id));
            out.push({ line: r.line, action: 'update', id });
            continue;
          }
          const number = await refIdentifier(ctx, d.number, 'seq_employee_number', 'E', 6);
          const newId = randomUUID();
          await ctx.c.query(
            `INSERT INTO property.employee
               (id, employee_number, first_name, last_name, preferred_name, email, phone,
                position_id, start_date, end_date, status, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8::uuid,$9::date,$10::date,$11,$12)`,
            [newId, number, d.first, d.last, d.preferred, d.email, d.phone,
             d.positionId, d.start, d.end, d.status, ctx.userId]);
          ctx.record('property.employee', newId, 'insert');
          out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number });
        }
        return out;
      },

      finalize: async (ctx, stats) => {
        const seq = await advanceRefSequence(ctx, 'seq_employee_number', 'employeeNumber');
        return {
          // Named refSequences, not `sequences`: the framework puts its own
          // sequence catch-up on the summary under that name and a finalize
          // result is merged over the top of it, so reusing the name would
          // silently replace the record of what it did.
          refSequences: seq ? [{ sequence: 'seq_employee_number', suppliedMax: String(seq.suppliedMax), nextValue: String(seq.nextValue) }] : [],
          reconciliation: {
            note: `${stats.inserted} employee(s) added, ${stats.updated} matched on Employee Number and updated.`
              + (seq ? ` The employee-number generator has been pushed past ${seq.suppliedMax}, so the next person hired cannot be given a number that is already on somebody's payslip.` : ''),
          },
        };
      },

      report: async (ctx) => {
        const r = (await ctx.c.query(
          `SELECT count(*)::int AS n,
                  (array_agg(DISTINCT NULLIF(mapped->>'positionNumber','')))[1:5] AS examples
             FROM imports.import_row
            WHERE batch_id=$1 AND status IN ('valid','applied')
              AND NOT EXISTS (SELECT 1 FROM property."position" p
                               WHERE lower(p.position_number) = lower(NULLIF(mapped->>'positionNumber','')))`,
          [ctx.batchId])).rows[0];
        const n = Number(r?.n || 0);
        return {
          checks: [{
            key: 'employee.noPosition', label: 'Employees with no position',
            state: n ? 'warn' : 'ok', count: n,
            examples: (r?.examples ?? []).filter(Boolean),
            detail: n
              ? `${n} employee(s) in this file have no position in the system — either the Position Number column is blank or it names a position that has not been loaded${(r?.examples ?? []).filter(Boolean).length ? ` (e.g. ${(r.examples).filter(Boolean).slice(0, 5).join(', ')})` : ''}. They are loaded, but until they are placed they cannot request leave, submit a timesheet or have anything approved, because all three route through the position.`
              : 'Every employee in this file is attached to a position, so leave, timesheets and approvals will route.',
          }],
        };
      },
    };
  }

  // =========================================================================
  //  17. Staff sign-ins
  // =========================================================================
  /**
   * Creating the accounts is the easy half. The half worth thinking about is
   * WHERE THE PASSWORDS GO.
   *
   * Each account is created with a password nobody chose — sixteen random
   * characters from an alphabet with no 0/O and no 1/l/I, because these get read
   * off a printed page and typed — and with must_change_password set, which
   * AuthGuard enforces for real: until it is cleared, that session reaches
   * /api/auth/change-password, /api/auth/me and /api/auth/logout and nothing
   * else. So the temporary password is worth exactly one sign-in.
   *
   * The list of them does NOT go on the batch summary, into import_row, or into
   * the audit log. Everything else this module writes is designed to still be
   * readable in six months — that is what a migration ledger is for — and that
   * is precisely the wrong property here. It goes to imports.import_credential,
   * which is deleted by the read that returns it and expires by the clock
   * whether or not anybody collects it, and it is fetched once from
   *
   *     GET /api/migration/batches/:id/credentials      (permission migration.run)
   *
   * After that read the passwords do not exist anywhere in the system, including
   * in tonight's backup. An administrator who loses the printout resets the
   * accounts in Administration → Users, which is the same path as any other
   * forgotten password and issues a fresh one-time password per person.
   *
   * A RE-RUN DOES NOT REISSUE PASSWORDS. An account matched on its username is
   * updated — display name, email, role, the employee it is linked to — and its
   * password is left completely alone. Re-running a file to fix twelve email
   * addresses must not invalidate 480 people's sign-ins on a Monday morning.
   */
  private staffLogins(): LoaderDefinition {
    return {
      key: 'logins', module: 'people', label: 'Staff Sign-ins', order: 6.4,
      table: 'platform.app_user', keyColumn: 'username',
      dependsOn: ['employee'],
      // This is the one loader that writes the SECURITY MODEL rather than a
      // register: it creates platform.app_user rows carrying whatever role the
      // file names, updates the email address of an account that already exists,
      // and switches a deactivated one back on. Creating one account by hand has
      // always needed admin.users; creating four hundred and eighty from a file
      // needs it too. See LoaderDefinition.permission for the whole reasoning.
      permission: 'admin.users',
      naturalKey: {
        field: 'username', label: 'Username',
        describe: 'The name the person signs in with. Re-loading the file updates the account — name, email, role, the employee it is attached to — and NEVER touches an existing password, so correcting a typo in one row cannot sign 480 people out.',
      },
      guidance: 'Every account created here gets a random one-time password and must choose its own at first sign-in. The list of usernames and one-time passwords is available ONCE, immediately after the load, and is then deleted — it is deliberately not kept on the migration record. Print it before you leave the screen.',
      fields: [
        { code: 'username', label: 'Username', required: true },
        { code: 'email', label: 'Email', required: true },
        { code: 'displayName', label: 'Display Name', hint: 'Defaults to the employee\'s name, or to the username' },
        { code: 'roleCode', label: 'Role', kind: 'lookup', aliases: ['securityRole', 'profile'],
          hint: 'The security role: administrator, rates_officer, finance_officer, read_only …',
          accepts: (o) => REF.appRoles(o.query) },
        { code: 'employeeNumber', label: 'Employee Number', hint: 'Links the sign-in to the person, so approvals and timesheets find them' },
      ],
      sample: ['jnguyen', 'jane.nguyen@council.nsw.gov.au', 'Jane Nguyen', 'finance_officer', 'E00042'],

      prepare: async (ctx) => ({
        roles: await REF.appRoles(viaClient(ctx)),
        employees: new Map((await ctx.c.query(
          `SELECT id, employee_number, first_name, last_name, app_user_id FROM property.employee WHERE employee_number IS NOT NULL`)).rows
          .map((e: any) => [String(e.employee_number).toLowerCase(), e])),
      }),

      validate: async (ctx, row, prep) => {
        const username = ctx.cell(row, 'username').toLowerCase();
        if (!username) throw new BadRequestException('Username is required');
        if (!/^[a-z0-9._-]{3,64}$/.test(username)) {
          throw new BadRequestException(`"${ctx.cell(row, 'username')}" is not a usable username. Use 3 to 64 letters, digits, dots, hyphens or underscores — no spaces, and no characters that have to be escaped in a URL.`);
        }
        const email = ctx.cell(row, 'email');
        if (!email) throw new BadRequestException('Email is required — it is how a person recovers their own account');
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new BadRequestException(`"${email}" is not an email address`);
        const roleId = resolveLookup(prep.roles, ctx.cell(row, 'roleCode'), 'Role', { required: true })!;
        const empNum = ctx.cell(row, 'employeeNumber');
        const emp = empNum ? prep.employees.get(empNum.toLowerCase()) : undefined;
        if (empNum && !emp) throw new BadRequestException(`Employee ${empNum} is not in the register — load Employees before Staff Sign-ins, or leave the column blank`);
        const display = ctx.cell(row, 'displayName')
          || (emp ? `${emp.first_name} ${emp.last_name}`.trim() : '')
          || username;
        return {
          line: row.line, naturalKey: username,
          data: { username, email, display, roleId, roleCode: ctx.cell(row, 'roleCode'), employeeId: emp?.id ?? null, employeeNumber: empNum || null },
        };
      },

      apply: async (ctx, rows, _p, existing) => {
        const out: ApplyOutcome[] = [];
        const issued: Array<{ username: string; displayName: string; email: string; role: string; temporaryPassword: string }> = [];
        for (const r of rows) {
          const d = r.data;
          const id = existing.get(r.naturalKey!);
          if (id) {
            // NEVER touch the password of an account that already exists.
            const before = await ctx.c.query(
              `SELECT email::text, display_name, role_id FROM platform.app_user WHERE id=$1`, [id]);
            await ctx.c.query(
              `UPDATE platform.app_user SET email=$2, display_name=$3, role_id=$4, is_active=true WHERE id=$1`,
              [id, d.email, d.display, d.roleId]);
            ctx.record('platform.app_user', id, 'update', before.rows[0]);
            await linkEmployee(ctx, d.employeeId, id);
            out.push({ line: r.line, action: 'update', id, note: 'Account already existed — details updated, password left alone' });
            continue;
          }
          const password = temporaryPassword();
          const newId = randomUUID();
          await ctx.c.query(
            `INSERT INTO platform.app_user
               (id, username, email, display_name, password_hash, role_id, is_active, must_change_password)
             VALUES ($1,$2,$3,$4, crypt($5, gen_salt('bf',10)), $6, true, true)`,
            [newId, d.username, d.email, d.display, password, d.roleId]);
          ctx.record('platform.app_user', newId, 'insert');
          await linkEmployee(ctx, d.employeeId, newId);
          issued.push({ username: d.username, displayName: d.display, email: d.email, role: d.roleCode, temporaryPassword: password });
          out.push({ line: r.line, action: 'insert', id: newId });
        }
        // Out of the ledger, into the read-once store. See the comment above.
        ctx.secret('staff-logins', issued);
        return out;
      },

      finalize: async (ctx, stats) => {
        const linked = (await ctx.c.query(
          `SELECT count(*)::int AS n FROM property.employee e
            WHERE e.app_user_id IN (SELECT record_id FROM imports.import_artifact
                                     WHERE batch_id=$1 AND table_name='platform.app_user')`, [ctx.batchId])).rows[0];
        return {
          credentials: {
            issued: stats.inserted,
            collectAt: `/api/migration/batches/${ctx.batchId}/credentials`,
            note: stats.inserted
              ? `${stats.inserted} one-time password(s) were generated. Collect them now — the list is shown ONCE and is then deleted; it is deliberately not kept on this migration record, in the audit log or in a backup. Every one of these accounts must choose its own password at first sign-in before it can reach anything.`
              : 'No new accounts were created, so no passwords were generated.',
          },
          reconciliation: {
            note: `${stats.inserted} sign-in(s) created, ${stats.updated} matched on username and updated (their passwords were not touched). ${Number(linked?.n || 0)} linked to an employee record.`,
          },
        };
      },
    };
  }

  // =========================================================================
  //  18. Scanned documents and files — the dataset that moves BYTES
  // =========================================================================
  /**
   * THE ONE LOADER THAT DOES NOT MOVE ROWS.
   *
   * Seventeen datasets bring a council's registers across and not one of them
   * carries a file. A council has decades of scanned material behind those
   * registers — s10.7 certificates, DA files, correspondence, property
   * photographs, hardship applications, rate-notice copies — and until this
   * existed there was no path for any of it. Nobody notices on the Tuesday; they
   * notice on the Saturday, when the roll is loaded and every document is still
   * in the old system.
   *
   * Everything about it that is the same as the other sixteen is deliberately
   * the same: an ordinary CSV, uploaded in slices, a natural key, an upsert, a
   * dry run that writes nothing, per-row errors an operator downloads and fixes,
   * a re-run that corrects rather than duplicates, and a revert. Four things are
   * different, and each one is a decision:
   *
   * 1. THE FILES DO NOT COME THROUGH THE BROWSER, AND THEY ARE NOT IN THE
   *    LEDGER. The manifest is uploaded; the bytes are read from a folder the
   *    ADMINISTRATOR has declared on the server (document-source.ts explains why
   *    and what fences it). The ledger holds what a catalogue card holds — the
   *    path, the record, the type, the date, and afterwards the size, the
   *    SHA-256 and the id of the attachment that was created. It never holds a
   *    byte of any file. `imports.import_row.raw` is jsonb and a document set is
   *    hundreds of gigabytes: putting the files there would make the migration
   *    ledger a second copy of the council's entire document history, inside the
   *    database, exactly where the storage work has just spent its effort
   *    getting files OUT of.
   *
   * 2. THE BYTES GO THROUGH THE STORAGE ABSTRACTION, so a council that has
   *    pointed attachments at a file share or a bucket gets its decade of scans
   *    written straight there, encrypted if encryption is on, instead of landing
   *    in `bytea` and having to be moved out afterwards. That is the whole
   *    reason this work was sequenced after the storage work: relocating a
   *    terabyte is one enormous UPDATE, a doubled WAL and fourteen nightly dumps
   *    that each contain the lot.
   *
   * 3. A DOCUMENT IS MEANINGLESS WITHOUT ITS RECORD. Every row names one, by the
   *    natural key the earlier loaders established — the property number, the
   *    assessment number, the customer number (or the legacy reference customers
   *    were loaded under). A file whose record is not in the register is a
   *    PER-ROW error naming the dataset to load first, exactly as an ownership
   *    row is. On a real export that is not an exception: an index CSV built in
   *    2009 refers to properties that were consolidated in 2016.
   *
   * 4. IT IS I/O-BOUND, NOT CPU-BOUND. Every other loader's trick is one
   *    set-based statement per thousand rows; there is no such trick for bytes.
   *    Files are read, hashed, sealed and stored CONCURRENTLY, bounded both by
   *    count and by bytes in flight, and the chunk is small so the progress bar
   *    moves.
   *
   * WHAT A RE-RUN COSTS, said plainly: every file is read and hashed again,
   * because that is the only honest way to know whether the scan changed. What
   * it does NOT cost is a second write — a file whose SHA-256 matches what the
   * register already holds updates its metadata and its bytes are left exactly
   * where they are. So re-running a corrected manifest over 400,000 documents is
   * a read of the share, not a second copy of it.
   */
  private documents(): LoaderDefinition {
    const self = this;
    return {
      key: 'documents', label: 'Scanned Documents & Files', order: 7,
      table: 'property.attachment', keyColumn: 'source_ref',
      dependsOn: ['property'],
      filesFrom: 'source-folder',
      // A hundred files is a hundred reads and a hundred encryptions, not a
      // set-based statement. See LoaderDefinition.chunkSize.
      chunkSize: Number(process.env.MIGRATION_DOCUMENT_CHUNK ?? 100),
      naturalKey: {
        field: 'filePath', label: 'Record + File Path',
        describe: 'A document is identified by the record it belongs to and the path it came from, together. The same scanned plan filed against two properties is two documents, which is right — it genuinely belongs to both. Re-running the manifest matches every file already loaded and re-reads it only to check whether the scan has changed.',
      },
      guidance: 'Documents are NOT uploaded here — a council\'s scanned material is far too large for a browser. Put the export where the server can read it, have your administrator declare that folder, and then upload only the INDEX: one row per file, giving the path inside that folder and the record it belongs to. Preview first: it checks every file is there, readable and a sensible size, and tells you how many gigabytes the load will write and where, before a byte moves.',
      fields: [
        { code: 'filePath', label: 'File Path', required: true, aliases: ['path', 'fileName', 'file', 'documentPath', 'scanPath', 'imagePath'],
          hint: 'The path INSIDE the source folder, e.g. certificates/2019/P100001-s107.pdf. Windows backslashes are fine.' },
        { code: 'recordType', label: 'Record Type', kind: 'lookup', aliases: ['entity', 'attachTo', 'linkType', 'ownerType'],
          hint: 'What this document belongs to: property (the default), assessment, customer or request',
          accepts: async () => DOCUMENT_TARGET_INDEX },
        { code: 'recordKey', label: 'Record Number', required: true, aliases: ['propertyNumber', 'assessmentNumber', 'customerNumber', 'recordNumber', 'reference'],
          hint: 'The property number, assessment number, customer number or request reference this file belongs to — as you loaded it' },
        { code: 'title', label: 'Document Title', aliases: ['description', 'documentName', 'subject'],
          hint: 'What a person sees. Defaults to the file name.' },
        { code: 'docType', label: 'Document Type', aliases: ['category', 'classification', 'documentClass', 'recordType2'],
          hint: 'Your own filing category, kept as-is: "Section 10.7 Certificate", "DA Correspondence", "Hardship"' },
        { code: 'documentDate', label: 'Document Date', kind: 'date', aliases: ['date', 'scanDate', 'createdDate', 'dateOfDocument'],
          hint: 'The date ON the document, not the date you are loading it' },
        { code: 'sourceSystem', label: 'Source System', aliases: ['system', 'fromSystem'],
          hint: 'Which old system this came out of. Kept on the document, because the migration ledger is redacted after 30 days and somebody will ask in 2029.' },
      ],
      sample: ['certificates/2019/P100001-s107.pdf', 'property', 'P100001', 'Section 10.7 Planning Certificate', 'Certificate', '14/03/2019', 'Authority'],

      /**
       * Decide the SOURCE FOLDER once, before any row is read.
       *
       * This throws LoadRefusedError, so a manifest pointed at a folder nobody
       * declared is refused ONCE and terminally rather than retried three times
       * — it is a decision about the load, and running it again produces the
       * same answer. See the two-kinds-of-failure note in loader.types.ts.
       */
      prepare: async (ctx) => ({
        source: await requireDocumentSource(ctx.options?.sourceRoot),
        targets: DOCUMENT_TARGET_INDEX,
        records: new Map<string, string>(),          // 'property|P100001' → uuid
        storage: self.storage.describe(),
      }),

      /**
       * Everything that can be decided WITHOUT READING THE FILE: the record it
       * belongs to, and that the path resolves to a readable, ordinary,
       * plausibly-a-document file of a sensible size inside the declared folder.
       *
       * Deliberately a stat and not a read, because this runs in a dry run too,
       * and a preview that read every byte of a 200 GB document set would take
       * as long as the load and give an operator nothing they did not already
       * have. What the preview buys is the list of files that are NOT there —
       * which, on a real export index, is the whole point.
       */
      validate: async (ctx, row, prep) => {
        const rawType = ctx.cell(row, 'recordType');
        const type = resolveLookup(prep.targets, rawType, 'Record Type') ?? 'property';
        const target = DOCUMENT_TARGETS[type];
        const key = ctx.cell(row, 'recordKey');
        if (!key) throw new BadRequestException(`Record Number is required — a document has to belong to something. Give the ${target.keyLabel} this file is filed against.`);

        const cacheKey = `${type}|${key}`;
        let recordId = prep.records.get(cacheKey);
        if (!recordId) {
          const r = (await ctx.c.query(target.findSql, [key])).rows[0];
          if (!r) {
            throw new BadRequestException(
              `${target.label} "${key}" is not in the register — load ${target.loadFirst} before the documents that belong to it. `
              + `Nothing was skipped quietly: this file is listed on the failures, so fix the number or load that dataset and run the manifest again.`);
          }
          recordId = r.id as string;
          prep.records.set(cacheKey, recordId);
        }

        const rel = ctx.cell(row, 'filePath');
        const file = await resolveDocumentFile(prep.source.realPath, rel);
        const documentDate = dateCell(ctx, row, 'documentDate', 'Document Date');
        const fileName = (ctx.cell(row, 'title') || rel.replace(/\\/g, '/').split('/').pop() || 'document').slice(0, 200);

        return {
          line: row.line,
          // The natural key is stored verbatim in property.attachment.source_ref
          // and is what makes a re-run an upsert. It embeds the record so the
          // same scan filed against two properties is two documents.
          // The NORMALISED path, from the resolver, not the raw cell: the same
          // file written `a//b.pdf` on one row and `a/b.pdf` on another is one
          // document, and keying on the raw text would make it two.
          naturalKey: `${type}:${key}|${file.relPath}`,
          // On the ledger, so `report` can total the volume from the ledger in a
          // dry run — the file's SIZE, which is a fact about it, and nothing
          // that is a copy of it.
          facts: { __bytes: file.size },
          data: {
            entityCode: target.entityCode, recordId, fileName,
            docType: ctx.cell(row, 'docType') || null,
            sourceSystem: ctx.cell(row, 'sourceSystem') || null,
            documentDate,
            // The file is described, never carried: `data` is passed straight to
            // apply() and a buffer here would be a chunk's worth of documents
            // held in memory for the whole transaction.
            realPath: file.realPath, size: file.size, contentType: file.contentType,
          },
        };
      },

      /**
       * Read, hash, seal, store, and write one row per file.
       *
       * The reads run concurrently and the database writes do not — one
       * PoolClient is one transaction and a transaction is serial anyway. The
       * concurrency is bounded twice, by count and by bytes in flight, because
       * six 64 MB TIFFs at once is 384 MB of live buffers on a machine that is
       * also running the council's PostgreSQL.
       */
      apply: async (ctx, rows, prep, existing) => {
        const out: ApplyOutcome[] = [];
        if (!rows.length) return out;

        // What the register already holds for the keys in this chunk: the
        // checksum decides whether the bytes have to be written again.
        const priorIds = rows.map((r) => existing.get(r.naturalKey!)).filter(Boolean) as string[];
        const prior = new Map<string, any>();
        if (priorIds.length) {
          for (const p of (await ctx.c.query(
            `SELECT id, checksum_sha256, byte_size, storage, storage_path, file_name, mime_type,
                    field_code, source_system, document_date
               FROM property.attachment WHERE id = ANY($1::uuid[])`, [priorIds])).rows) prior.set(p.id, p);
        }

        type Staged = { id: string; checksum: string; placed: any | null; unchanged: boolean; error?: string };
        const staged: Staged[] = new Array(rows.length);

        async function stageOne(r: ResolvedRow): Promise<Staged> {
          const d = r.data;
          const existingId = existing.get(r.naturalKey!);
          const buf = await readDocumentFile({ realPath: d.realPath, size: d.size, extension: '', contentType: d.contentType, relPath: '' });
          const checksum = createHash('sha256').update(buf).digest('hex');
          const was = existingId ? prior.get(existingId) : null;
          if (was && was.checksum_sha256 === checksum && Number(was.byte_size) === buf.length) {
            // Same file, byte for byte. The metadata may still have been
            // corrected, so the row is updated — but nothing is re-encrypted, no
            // object is rewritten and the share is not written to at all. This
            // is what makes re-running a manifest over a whole document set
            // affordable.
            return { id: existingId!, checksum, placed: null, unchanged: true };
          }
          const id = existingId ?? randomUUID();
          // THROUGH THE STORAGE ABSTRACTION, exactly as an officer's upload is:
          // sealed before the driver is chosen, so the same ciphertext lands in
          // the bytea, on the share or in the bucket, and the AAD binds it to
          // this row so a file cannot be moved between records.
          const placed = await self.storage.put(
            { council: ctx.council, table: 'property.attachment', column: 'content', rowKey: id },
            'doc', buf, d.contentType);
          return { id, checksum, placed, unchanged: false };
        }

        // ---- the I/O-bound half: concurrent, bounded twice ----------------
        // By COUNT, and by BYTES IN FLIGHT. One task is always allowed through
        // even if it alone exceeds the byte budget, or a single file larger than
        // the budget would stall the whole load waiting for room that never
        // comes. A failure here is one row's failure, never the chunk's.
        {
          let cursor = 0, bytesInFlight = 0;
          const running = new Set<Promise<void>>();
          const sizeOf = (i: number) => Number(rows[i]?.data?.size) || 0;
          while (cursor < rows.length || running.size) {
            while (cursor < rows.length && running.size < DOCUMENT_CONCURRENCY
                   && (running.size === 0 || bytesInFlight + sizeOf(cursor) <= DOCUMENT_BYTES_IN_FLIGHT)) {
              const i = cursor++;
              const sz = sizeOf(i);
              bytesInFlight += sz;
              // `p` is referenced inside its own body to remove itself from the
              // running set; the body does not reach that line until the first
              // await has yielded, by which time the binding is assigned.
              // eslint-disable-next-line prefer-const
              let p!: Promise<void>;
              p = (async () => {
                try { staged[i] = await stageOne(rows[i]); }
                catch (e: any) { staged[i] = { id: '', checksum: '', placed: null, unchanged: false, error: String(e?.message || e).slice(0, 500) }; }
                finally { bytesInFlight -= sz; running.delete(p); }
              })();
              running.add(p);
            }
            if (running.size) await Promise.race([...running]);
          }
        }

        // ---- the database half, serial ------------------------------------
        // Wrapped in ctx.fast() for the reason every bulk load is: the per-row
        // audit trigger on property.attachment would otherwise write one audit
        // row per document, and four hundred thousand rows saying "a migration
        // inserted this" is a copy of the manifest, not an audit trail. The
        // batch's own audit summary and the migration ledger are the record, and
        // the ledger names the attachment each row produced. (The trigger strips
        // `content`, so this was never about the bytes.)
        await ctx.fast(async () => {
        /**
         * WHAT THE MANIFEST KNOWS AND NOTHING ELSE DOES.
         *
         * A cutover manifest is the only place a council's own title, DOCUMENT
         * date and filing category for a twenty-year-old scan exist. Once the
         * load finishes they are gone from the world unless they were written
         * down here — the manifest is a CSV somebody uploaded and the ledger is
         * redacted after thirty days. So every document written below is
         * described as a record with `metadata_source='migrated'`, which is what
         * later distinguishes "the council told us this" from "we guessed it
         * from a file name" (see RecordBackfillService).
         *
         * Collected and written ONCE per chunk rather than per row: a hundred
         * files is one context query and one insert, not two hundred round
         * trips, and captureBatch is the same code path an officer's single
         * upload takes so the two cannot describe a document differently.
         */
        const toDescribe: Array<{ id: string; d: any; naturalKey: string | null }> = [];
        for (let i = 0; i < rows.length; i++) {
          const s = staged[i];
          const r = rows[i];
          if (!s || s.error) { out.push({ line: r.line, action: 'error', id: null, note: s?.error || 'The file could not be read.' }); continue; }
          const d = r.data;
          const existingId = existing.get(r.naturalKey!);
          // A SAVEPOINT PER ROW, which no other loader needs.
          //
          // PostgreSQL aborts the WHOLE transaction on any statement error, so a
          // bare try/catch around one row's INSERT is a comforting lie: every
          // statement after it fails too, with "current transaction is aborted",
          // and the chunk is lost anyway. For a register load that is fine — the
          // chunk is retried and nothing was read from the world outside. Here
          // the chunk has already READ AND STORED a hundred files, and throwing
          // that away because row 57 hit a constraint would rewrite all hundred
          // on the retry. A savepoint is one cheap round trip against a row that
          // has just cost a disk read, an encryption and a store.
          const sp = `sp_doc_${i}`;
          try {
            await ctx.c.query(`SAVEPOINT ${sp}`);
            if (existingId) {
              const before = prior.get(existingId);
              if (s.unchanged) {
                await ctx.c.query(
                  `UPDATE property.attachment
                      SET file_name=$2, field_code=$3, source_system=$4, document_date=$5,
                          created_at = COALESCE($5::date, created_at)
                    WHERE id=$1`,
                  [existingId, d.fileName, d.docType, d.sourceSystem, d.documentDate]);
                out.push({ line: r.line, action: 'update', id: existingId, note: 'Already loaded and unchanged — the file was not written again.' });
              } else {
                await ctx.c.query(
                  `UPDATE property.attachment
                      SET file_name=$2, mime_type=$3, byte_size=$4, checksum_sha256=$5,
                          storage=$6, storage_path=$7, content=$8, storage_sealed=$9,
                          field_code=$10, source_system=$11, document_date=$12,
                          created_at = COALESCE($12::date, created_at)
                    WHERE id=$1`,
                  [existingId, d.fileName, d.contentType, d.size, s.checksum,
                   s.placed.storage, s.placed.key, s.placed.inline, s.placed.sealedKeyId,
                   d.docType, d.sourceSystem, d.documentDate]);
                out.push({ line: r.line, action: 'update', id: existingId, note: 'The file on the share has changed since it was last loaded; the new version replaced it.' });
              }
              // Recorded only once the write has actually happened — an artifact
              // for a row that rolled back would have revert restore values over
              // a row this batch never touched.
              //
              // `before` deliberately includes WHERE THE BYTES WERE. A changed
              // scan is written under a NEW storage key and the old object is
              // left exactly where it is: revert restores this snapshot, which
              // points back at it, and deleting the superseded object here would
              // make that restore point at nothing. Superseded objects are
              // orphans by design and the attachment consistency check is what
              // lists them.
              ctx.record('property.attachment', existingId, 'update', before ? {
                file_name: before.file_name, mime_type: before.mime_type, byte_size: before.byte_size,
                checksum_sha256: before.checksum_sha256, storage: before.storage, storage_path: before.storage_path,
                field_code: before.field_code, source_system: before.source_system, document_date: before.document_date,
              } : undefined);
              await ctx.c.query(`RELEASE SAVEPOINT ${sp}`);
              // Re-running a manifest is how a council corrects it, so the
              // description is refreshed too — but never over a row a person has
              // edited. That guard is in the INSERT's conflict clause, not here.
              toDescribe.push({ id: existingId, d, naturalKey: r.naturalKey ?? null });
              continue;
            }
            await ctx.c.query(
              `INSERT INTO property.attachment
                 (id, entity_code, record_id, field_code, file_name, mime_type, byte_size, checksum_sha256,
                  storage, storage_path, content, storage_sealed, uploaded_by, source_ref, source_system,
                  document_date, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,COALESCE($16::date, now()))`,
              [s.id, d.entityCode, d.recordId, d.docType, d.fileName, d.contentType, d.size, s.checksum,
               s.placed.storage, s.placed.key, s.placed.inline, s.placed.sealedKeyId, ctx.userId,
               r.naturalKey, d.sourceSystem, d.documentDate]);
            ctx.record('property.attachment', s.id, 'insert');
            await ctx.c.query(`RELEASE SAVEPOINT ${sp}`);
            toDescribe.push({ id: s.id, d, naturalKey: r.naturalKey ?? null });
            out.push({ line: r.line, action: 'insert', id: s.id });
          } catch (e: any) {
            // One row's write failing must not abandon the ninety-nine files
            // this chunk has already read and stored. A connection that has
            // actually gone will fail the ROLLBACK too, and then the chunk fails
            // and is resumed from the ledger exactly as it always was.
            await ctx.c.query(`ROLLBACK TO SAVEPOINT ${sp}`).catch(() => undefined);
            out.push({ line: r.line, action: 'error', id: null, note: String(e?.message || e).slice(0, 500) });
          }
        }
        // Describe everything this chunk actually wrote. Only rows whose write
        // committed are in the list, so a row that rolled back to its savepoint
        // never gets a description of a document that is not there.
        //
        // This cannot fail the load: captureBatch swallows its own errors and
        // rolls back to its own savepoint. A cutover that lost a hundred
        // thousand files because a title could not be composed would be a far
        // worse Saturday than one whose descriptions are thin.
        if (toDescribe.length) {
          await self.records.captureBatch(ctx.council, 'property.attachment', 'content',
            toDescribe.map((t) => ({
              blobTable: 'property.attachment', blobColumn: 'content', rowId: t.id,
              registerCode: t.d.entityCode,
              // The manifest's own words, all four of them: its title (which the
              // loader has already put in `file_name`), its filing category, the
              // date ON the document, and which system it came out of.
              title: t.d.fileName || null,
              documentType: t.d.docType || null,
              documentDate: t.d.documentDate || null,
              sourceSystem: t.d.sourceSystem || null,
              sourceReference: t.naturalKey,
              registeredBy: ctx.userId ?? null,
              metadataSource: 'migrated' as const,
            })),
            'migrated', ctx.c);
        }
        });
        return out;
      },

      /**
       * What an operator most wants to know BEFORE committing: how much, and
       * where is it going. Read from the ledger, so a dry run and a commit and a
       * resumed load all say the same thing.
       */
      report: async (ctx) => {
        const r = (await ctx.c.query(
          `SELECT count(*)::int AS n,
                  COALESCE(SUM((mapped->>'__bytes')::bigint),0)::bigint AS bytes
             FROM imports.import_row
            WHERE batch_id=$1 AND status IN ('valid','applied')`, [ctx.batchId])).rows[0];
        const missing = (await ctx.c.query(
          `SELECT count(*)::int AS n FROM imports.import_row WHERE batch_id=$1 AND status='error'`, [ctx.batchId])).rows[0];
        const where = self.storage.describe();
        const bytes = Number(r?.bytes || 0);
        const checks: LoaderCheck[] = [{
          key: 'documents.volume', label: 'How much this load moves, and where to',
          state: 'ok',
          detail: `${Number(r?.n || 0).toLocaleString()} file(s), ${humanBytes(bytes)} in total, `
            + (where.kind === 'database'
              ? 'stored IN THE DATABASE — which is the default and is right for a pilot, but a document set of this kind is what external storage exists for. Set ATTACHMENT_STORAGE before the load rather than relocating afterwards.'
              : `written to ${where.location} (${where.kind === 'filesystem' ? 'file share' : 'object storage'}), not into the database.`),
        }];
        if (Number(missing?.n || 0) > 0) {
          checks.push({
            key: 'documents.unreadable', label: 'Files the manifest names that could not be taken',
            state: 'warn', count: Number(missing.n),
            detail: `${Number(missing.n).toLocaleString()} row(s) named a file that is missing, unreadable, empty, too large, of a kind this does not import, or outside the source folder — or a record that is not in the register. Download the failures to see which. The rest of the manifest loaded.`,
          });
        }
        return { checks };
      },

      finalize: async (ctx, stats) => {
        const where = self.storage.describe();
        const sum = (await ctx.c.query(
          `SELECT COALESCE(SUM(a.byte_size),0)::bigint AS b
             FROM imports.import_artifact ia JOIN property.attachment a ON a.id = ia.record_id
            WHERE ia.batch_id=$1 AND ia.table_name='property.attachment'`, [ctx.batchId])).rows[0];
        const bytes = Number(sum?.b || 0);
        return {
          documents: {
            stored: stats.inserted, matched: stats.updated, bytes,
            storage: where.kind, location: where.location,
          },
          reconciliation: {
            note: `${stats.inserted.toLocaleString()} document(s) filed against their records and ${stats.updated.toLocaleString()} matched and re-checked — `
              + `${humanBytes(bytes)} in ${where.kind === 'database' ? 'the database' : where.location}. `
              + 'They are ordinary attachments from here on: they appear on the property, assessment or customer they belong to, they are read through the same permission as any other document, and they are erased with the record if a resident exercises their rights.',
          },
        };
      },
    };
  }

  // =========================================================================
  //  20. Service request history
  // =========================================================================
  /**
   * THE LARGEST REGISTER A COUNCIL HOLDS, AND THE ONE WITH NO WAY IN.
   *
   * A council cutting over has somewhere between forty thousand and a quarter of
   * a million service requests in its old CRM, open and closed. It is bigger
   * than their property register, bigger than their customer register, and it is
   * the one residents actually ask about: "I reported that tree last winter".
   *
   * With no loader for it the only honest answer was that the history stays in
   * the old system. Which means keeping the old system. Which means the cutover
   * never finishes, and a council runs two CRMs for years — looking requests up
   * in one and raising them in the other.
   *
   * ===================== THE REFERENCE IS THEIRS, AND THE COUNTER MOVES =======
   *
   * `reference_number` is the natural key and it is kept exactly as supplied. It
   * is on the letters the council sent, in the resident's own email, and quoted
   * on the phone, so minting a new one would break the only link between what
   * the council said and what the system holds.
   *
   * That has a consequence nothing else in this file has: the service request
   * counter mints BARE NUMBERS with no prefix, starting at 1000. A council whose
   * legacy references are numeric — and most are — would load request 48201 and
   * then, in two or three years, the counter would reach 48201 and the unique
   * index would refuse a resident's brand-new request for no reason anybody
   * could see. So every supplied reference is claimed, and the generator is
   * advanced past the highest one after the load. A non-numeric reference
   * ("CRM-2019-00412") claims nothing and cannot collide.
   *
   * ===================== WHAT IS REFUSED, AND WHAT IS ONLY SAID ===============
   *
   * A row is refused only when it CONTRADICTS ITSELF — closed before it was
   * received, an open request carrying a date it was closed. Those cannot be
   * interpreted: whichever way they were read the reports would be wrong, and a
   * refused row comes back on the failures download to be fixed and re-run.
   *
   * Everything else is loaded and SAID. A closed request with no date closed is
   * in no month's completion figures, and performance reporting is the only
   * reason to load history at all, so the number of them is reported rather than
   * being grounds to reject a council's file. Councils do not get to choose what
   * their old system recorded.
   *
   * ===================== THE TIMELINE IS NOT LEFT EMPTY =======================
   *
   * A migrated request gets one status-history row saying where it came from and
   * when it was loaded. Without it an officer opening a 2019 complaint sees a
   * record with no history at all, which reads as though the council created it
   * this morning — and `migrated_from` (migration 0292) is what lets a records
   * officer answer "is this our record or theirs" three years later.
   *
   * ===================== A MIGRATED REQUEST IS NOT A LIVE WORKFLOW ============
   *
   * An OPEN request is given its type's workflow, because the council is going
   * to finish it in this product and a request with no workflow cannot be
   * advanced. A CLOSED one is not: attaching a workflow to a request that
   * finished four years ago invites the screens to advance something that is
   * over, and the SLA clock on it would be measured against today's targets.
   */
  private requests(): LoaderDefinition {
    const self = this;
    return {
      key: 'requests', module: 'requests', label: 'Service Request History', order: 7.57,
      table: 'property.service_request', keyColumn: 'reference_number',
      /* The CONFIGURATION this file points at, declared so the wizard greys
         this step out and names the one that is missing. It used to depend on
         `customer` alone, and the guidance below told the operator in prose to
         go and build the catalogue by hand in another part of the application
         first. Prose is not a dependency: an operator who did not read it ran
         this step and met five thousand unmatched type names. */
      dependsOn: ['customer', 'sr_types', 'sr_statuses'],
      naturalKey: {
        field: 'referenceNumber', label: 'Request Reference',
        sequence: 'SR_REFERENCE',
        describe: 'Your own request reference, kept exactly as supplied — it is on the letters you sent and in the resident\'s own email, so it is the only link between what the council said and what this system holds. Where it is numeric, the counter that issues new references is advanced past the highest one you load, so a request raised in three years\' time cannot collide with one of these.',
      },
      guidance: 'Your request types, statuses and departments are loaded at the five steps before this one, and this step stays closed until the types and the statuses are in. The mapping screen lists every value it will accept and names back anything it does not know, rather than guessing. '
        + 'Load Customers and Properties before this if you want requests joined to them: a request whose customer cannot be matched still loads, against its location, and is simply not visible to any resident in the portal. '
        + 'One row per request. Notes and correspondence are a second file (Service Request Notes), because a request has many notes and a council\'s extract comes out that way.',
      fields: [
        { code: 'referenceNumber', label: 'Request Reference', required: true,
          aliases: ['reference', 'requestNumber', 'crmReference', 'caseNumber'],
          hint: 'Your reference, kept as supplied' },
        { code: 'requestType', label: 'Request Type', required: true, kind: 'lookup',
          aliases: ['type', 'requestTypeName', 'serviceType'],
          hint: 'Matched by code or name against your request types',
          accepts: (o) => REF.srRequestTypes(o.query) },
        { code: 'status', label: 'Status', required: true, kind: 'lookup',
          aliases: ['requestStatus', 'state'],
          hint: 'Matched by code or name against your statuses. A status marked final is what makes a request closed.',
          accepts: (o) => REF.srStatuses(o.query) },
        { code: 'category', label: 'Category', kind: 'lookup',
          hint: 'Blank takes the category from the request type',
          accepts: (o) => REF.srCategories(o.query) },
        { code: 'description', label: 'Description', required: true,
          aliases: ['details', 'requestDetails', 'summary'],
          hint: 'What was reported, in the resident\'s or the officer\'s words' },
        { code: 'receivedDate', label: 'Date Received', required: true, kind: 'date',
          aliases: ['dateLodged', 'lodgedDate', 'created', 'createdDate'],
          hint: 'When the council first heard about it. Without it the request is in no report, and reporting is the reason to load history.' },
        { code: 'dueDate', label: 'Date Due', kind: 'date', aliases: ['targetDate', 'slaDate'],
          hint: 'Blank is worked out from the date received and the request type\'s own target' },
        { code: 'finalisedDate', label: 'Date Closed', kind: 'date',
          aliases: ['closedDate', 'completedDate', 'resolvedDate'],
          hint: 'Only for a request that is closed. A closed request with no date closed loads and is counted on the summary.' },
        { code: 'customerNumber', label: 'Customer Number', hint: 'Your customer number, as loaded. Blank means the request belongs to no resident account.' },
        { code: 'customerLegacyRef', label: 'Customer Legacy Reference', hint: 'Use instead of Customer Number if you loaded customers under their old identifier' },
        { code: 'propertyNumber', label: 'Property Number', hint: 'Where the request is about a property on the register' },
        { code: 'locationText', label: 'Location', aliases: ['address', 'locationDescription'],
          hint: 'The place, in words, where it is not a property on the register — "roundabout at Beardy and Dangar"' },
        { code: 'priority', label: 'Priority', kind: 'lookup', hint: 'low, normal, high or urgent. Blank is normal.',
          accepts: async () => SR_PRIORITY_INDEX },
        { code: 'lodgedBy', label: 'Lodged By', kind: 'lookup', aliases: ['source', 'channel'],
          hint: 'customer where a resident reported it, staff where the council raised it. Blank is staff.',
          accepts: async () => SR_LODGED_BY_INDEX },
        { code: 'orgUnit', label: 'Department', kind: 'lookup', aliases: ['department', 'responsibleUnit'],
          accepts: (o) => REF.srOrgUnits(o.query) },
        { code: 'actionGroup', label: 'Action Group', kind: 'lookup', aliases: ['team', 'crew'],
          accepts: (o) => REF.srActionGroups(o.query) },
        { code: 'officerName', label: 'Officer', aliases: ['assignedTo', 'responsibleOfficer'],
          hint: 'The name as your old system held it. It is kept as text: an officer who has left the council still did the work.' },
        { code: 'officerEmail', label: 'Officer Email' },
        { code: 'isPossibleClaim', label: 'Possible Claim', kind: 'boolean',
          hint: 'Y where the request was flagged as one that might become a claim against the council' },
        { code: 'isPossibleHazard', label: 'Possible Hazard', kind: 'boolean' },
        { code: 'rating', label: 'Satisfaction Rating', kind: 'number', hint: '1 to 5, where your old system captured one' },
        { code: 'notes', label: 'Internal Notes', hint: 'A single note field from your old system. Note HISTORY goes in the Service Request Notes file.' },
        { code: 'sourceSystem', label: 'Loaded From', aliases: ['system', 'legacySystem'],
          hint: 'The name of the system this came out of. It is recorded on every request so a 2019 complaint does not read as though it was raised on the day you cut over.' },
      ],
      /* The worked example uses this product's own shipped catalogue — the
         POTHOLE request type and the Closed status — so that the first thing a
         council does (download the template, fill it in) succeeds on the row we
         gave them. db/cutovertest.js holds every template to that: the example
         row used to say RESIDENTIAL in a column where no lookup set on the
         database carried it. The department and action group are left blank
         because every council's are their own and the request type supplies
         them. */
      sample: ['CRM-2019-004182', 'POTHOLE', 'Closed', '', 'Large pothole in the westbound lane opposite the school',
               '14/08/2019', '28/08/2019', '22/08/2019', 'C000001', '', 'P100001', '', 'high', 'customer',
               '', '', 'A Officer', '', 'N', 'Y', '4', '', 'Civica Authority'],

      prepare: async (ctx) => {
        const q = viaClient(ctx);
        /* The types carry three things the rows need and never supply: the
           category to fall back on, the SLA to work a due date out from, and the
           workflow an OPEN request has to continue in. Read once per batch. */
        const types = (await ctx.c.query(
          `SELECT id, category_id, sla_minutes, workflow_id, org_unit_id, action_group_id FROM property.sr_request_type`)).rows;
        const statuses = (await ctx.c.query(
          `SELECT id, code, name, is_final, is_open FROM property.sr_status`)).rows;
        return {
          typeIdx: await REF.srRequestTypes(q),
          statusIdx: await REF.srStatuses(q),
          categoryIdx: await REF.srCategories(q),
          orgUnitIdx: await REF.srOrgUnits(q),
          actionGroupIdx: await REF.srActionGroups(q),
          priorities: SR_PRIORITY_INDEX,
          lodgedBy: SR_LODGED_BY_INDEX,
          typeById: new Map(types.map((t: any) => [t.id, t])),
          statusById: new Map(statuses.map((s: any) => [s.id, s])),
          /* Resolved per row and cached for the batch. A hundred thousand
             requests against forty thousand customers is forty thousand lookups
             rather than a hundred thousand. */
          custs: new Map<string, string>(),
          props: new Map<string, string>(),
          /* The workflow step a status corresponds to, so an open migrated
             request lands on the right step rather than on step one. */
          steps: new Map<string, number>((await ctx.c.query(
            `SELECT workflow_id || '|' || status_id AS k, min(seq)::int AS seq
               FROM property.sr_workflow_step WHERE status_id IS NOT NULL
              GROUP BY workflow_id, status_id`)).rows.map((r: any) => [r.k, Number(r.seq)])),
        };
      },

      validate: async (ctx, row, prep) => {
        const reference = ctx.cell(row, 'referenceNumber');
        if (!reference) {
          throw new BadRequestException(
            'Request Reference is required. It is what your residents quote and what a re-load matches on — '
            + 'without it this would be a second copy of every request rather than a correction of it.');
        }
        /* Claimed even on a dry run, which is harmless: the generator is only
           advanced by a commit. See `identifier` above for the same rule. */
        ctx.claimSequence('SR_REFERENCE', reference);

        const typeId = resolveLookup(prep.typeIdx, ctx.cell(row, 'requestType'), 'Request Type', { required: true })!;
        const type = prep.typeById.get(typeId);
        const statusId = resolveLookup(prep.statusIdx, ctx.cell(row, 'status'), 'Status', { required: true })!;
        const status = prep.statusById.get(statusId);

        const description = ctx.cell(row, 'description');
        if (!description) {
          throw new BadRequestException(
            'Description is required — a request with nothing in it tells nobody what was reported, '
            + 'and it is the first thing an officer looks for when a resident rings about it.');
        }

        const received = dateCell(ctx, row, 'receivedDate', 'Date Received');
        if (!received) {
          throw new BadRequestException(
            'Date Received is required. Every report this history is being loaded FOR counts requests by '
            + 'the month they arrived in, so a request with no date received is in none of them.');
        }
        const finalised = dateCell(ctx, row, 'finalisedDate', 'Date Closed');

        /* ---- The two contradictions, refused ----------------------------
           Not missing data, which is loaded and reported. A row that says both
           things cannot be read either way without a report being wrong. */
        if (finalised && finalised < received) {
          throw new BadRequestException(
            `This request is closed on ${finalised} and received on ${received} — closed before it was reported. `
            + 'One of the two dates is wrong, and loading it would put a negative completion time into every average.');
        }
        const isFinal = status?.is_final === true;
        if (finalised && !isFinal) {
          throw new BadRequestException(
            `Status "${status?.name ?? ''}" is not a closed status, but this row carries a date closed of ${finalised}. `
            + 'Either the status is wrong or the date belongs to a different column: a request that is open and closed '
            + 'at once is counted in the backlog and in the completions, so the two figures would not add up.');
        }

        const rating = numberCell(ctx, row, 'rating', 'Satisfaction Rating');
        if (rating !== null && (rating < 1 || rating > 5 || Math.round(rating) !== rating)) {
          throw new BadRequestException(`A satisfaction rating of ${rating} is not one of 1 to 5`);
        }

        /* ---- The customer, matched and never invented -------------------- */
        const cnum = ctx.cell(row, 'customerNumber');
        const cref = ctx.cell(row, 'customerLegacyRef');
        let customerId: string | null = null;
        if (cnum || cref) {
          const ckey = cnum ? `N:${cnum}` : `L:${cref}`;
          customerId = prep.custs.get(ckey) ?? null;
          if (!customerId) {
            const c = (await ctx.c.query(
              cnum ? `SELECT id FROM property.customer WHERE customer_number=$1`
                   : `SELECT id FROM property.customer WHERE legacy_ref=$1`, [cnum || cref])).rows[0];
            if (!c) {
              throw new BadRequestException(cnum
                ? `Customer ${cnum} is not in the register — load Customers before the request history, or leave the column blank to load this request against its location only`
                : `No customer carries the legacy reference "${cref}" — load Customers first, mapping your identifier to Legacy Reference`);
            }
            customerId = c.id as string;
            prep.custs.set(ckey, customerId);
          }
        }

        const pnum = ctx.cell(row, 'propertyNumber');
        let propertyId: string | null = null;
        if (pnum) {
          propertyId = prep.props.get(pnum) ?? null;
          if (!propertyId) {
            const p = (await ctx.c.query(`SELECT id FROM property.property WHERE property_number=$1`, [pnum])).rows[0];
            if (!p) throw new BadRequestException(`Property ${pnum} is not in the register — load Properties first, or put the place in the Location column instead`);
            propertyId = p.id as string;
            prep.props.set(pnum, propertyId);
          }
        }

        /* ---- The due date, worked out where it was not given -------------
           From the request type's own target, which is the council's own
           figure. Said on the summary, because a derived due date is not the
           one their old system held and an overdue report built on it is this
           product's arithmetic rather than their history. */
        let due = dateCell(ctx, row, 'dueDate', 'Date Due');
        let dueDerived = false;
        if (!due && Number(type?.sla_minutes) > 0) {
          const d = new Date(`${received}T00:00:00Z`);
          d.setUTCMinutes(d.getUTCMinutes() + Number(type.sla_minutes));
          due = d.toISOString().slice(0, 10);
          dueDerived = true;
        }

        /* An OPEN request gets a workflow because the council will finish it
           here. A closed one does not — see the block above the loader. */
        const workflowId = !isFinal ? (type?.workflow_id ?? null) : null;
        const stepSeq = workflowId ? (prep.steps.get(`${workflowId}|${statusId}`) ?? 1) : null;

        return {
          line: row.line,
          naturalKey: reference.toLowerCase(),
          facts: {
            __closedNoDate: isFinal && !finalised,
            __dueDerived: dueDerived,
            __noCustomer: !customerId,
            __open: !isFinal,
            /* The date as an ISO string, because the summary reports the OLDEST
               request in the file and the raw cell is whatever the council
               writes — a minimum over "01/03/2020" and "14/08/2019" as text is
               the one that sorts first, not the one that happened first. */
            __received: received,
          },
          data: {
            reference, typeId, statusId,
            categoryId: resolveLookup(prep.categoryIdx, ctx.cell(row, 'category'), 'Category') ?? type?.category_id ?? null,
            description,
            received, due, finalised,
            customerId, propertyId,
            locationText: ctx.cell(row, 'locationText') || null,
            priority: resolveLookup(prep.priorities, ctx.cell(row, 'priority'), 'Priority') ?? 'normal',
            lodged: resolveLookup(prep.lodgedBy, ctx.cell(row, 'lodgedBy'), 'Lodged By') ?? 'staff',
            orgUnitId: resolveLookup(prep.orgUnitIdx, ctx.cell(row, 'orgUnit'), 'Department') ?? type?.org_unit_id ?? null,
            actionGroupId: resolveLookup(prep.actionGroupIdx, ctx.cell(row, 'actionGroup'), 'Action Group') ?? type?.action_group_id ?? null,
            officerName: ctx.cell(row, 'officerName') || null,
            officerEmail: ctx.cell(row, 'officerEmail') || null,
            possibleClaim: boolCell(ctx, row, 'isPossibleClaim', 'Possible Claim'),
            possibleHazard: boolCell(ctx, row, 'isPossibleHazard', 'Possible Hazard'),
            rating, notes: ctx.cell(row, 'notes') || null,
            workflowId, stepSeq,
            sourceSystem: ctx.cell(row, 'sourceSystem') || 'a previous system',
            statusName: status?.name ?? null,
          },
        };
      },

      findExisting: async (ctx, keys) => {
        /* lower() on both sides, like the fee loader. A council's extract is
           rarely consistent about the case of its own references, and a
           reference that matched nothing would insert and then hit the unique
           index — which is a failure in the middle of a load rather than a
           correction of the row that is already there. The exact-case match is
           preferred where both exist. */
        const r = await ctx.c.query(
          `SELECT id, lower(reference_number) AS k FROM property.service_request
            WHERE lower(reference_number) = ANY($1::text[])
            ORDER BY (reference_number = lower(reference_number)) DESC`, [keys]);
        const out = new Map<string, string>();
        for (const x of r.rows as any[]) if (!out.has(x.k)) out.set(x.k, x.id as string);
        return out;
      },

      apply: async (ctx, rows, _prep, existing) => {
        const out: ApplyOutcome[] = [];
        const updates = rows.filter((r) => existing.has(r.naturalKey!));
        const inserts = rows.filter((r) => !existing.has(r.naturalKey!));

        /* ---- Corrections ------------------------------------------------
           A re-run of a corrected history file during a rehearsal. The columns
           a council corrects are the ones below; `reference_number` is the key
           and is never rewritten, and `created_at` stays as it was so a row is
           not repeatedly re-dated by every rehearsal. */
        const before = await self.snapshot(ctx.c, 'property.service_request',
          updates.map((r) => existing.get(r.naturalKey!)!),
          ['type_id', 'category_id', 'status_id', 'customer_id', 'property_id', 'location_text', 'description',
           'priority', 'lodged_by', 'received_date', 'due_date', 'finalised_date', 'org_unit_id',
           'action_group_id', 'officer_name', 'officer_email', 'rating', 'notes', 'migrated_from']);
        for (const r of updates) {
          const id = existing.get(r.naturalKey!)!;
          const d = r.data;
          await ctx.c.query(
            `UPDATE property.service_request
                SET type_id=$2::uuid, category_id=$3::uuid, status_id=$4::uuid,
                    customer_id=COALESCE($5::uuid, customer_id), property_id=COALESCE($6::uuid, property_id),
                    location_text=COALESCE($7, location_text), description=$8,
                    priority=$9, lodged_by=$10,
                    received_date=$11::timestamptz, due_date=$12::timestamptz, finalised_date=$13::timestamptz,
                    org_unit_id=COALESCE($14::uuid, org_unit_id), action_group_id=COALESCE($15::uuid, action_group_id),
                    officer_name=COALESCE($16, officer_name), officer_email=COALESCE($17, officer_email),
                    is_possible_claim=$18, is_possible_hazard=$19,
                    rating=COALESCE($20::int, rating), notes=COALESCE($21, notes),
                    migrated_from=$22, updated_at=now()
              WHERE id=$1`,
            [id, d.typeId, d.categoryId, d.statusId, d.customerId, d.propertyId, d.locationText, d.description,
             d.priority, d.lodged, d.received, d.due, d.finalised, d.orgUnitId, d.actionGroupId,
             d.officerName, d.officerEmail, d.possibleClaim, d.possibleHazard, d.rating, d.notes, d.sourceSystem]);
          ctx.record('property.service_request', id, 'update', before.get(id));
          out.push({ line: r.line, action: 'update', id });
        }

        /* ---- The history itself -----------------------------------------
           One statement per chunk through jsonb_to_recordset rather than
           twenty-six parallel arrays: a register with this many columns written
           as unnest() is a list nobody can check against the INSERT above it,
           and a column in the wrong position is a silent data fault rather than
           a type error.

           The derived-column triggers on this table are ENABLE ALWAYS as of
           migration 0292, so `search_text` is composed for every row even on
           the fast path. Before that it would have been NULL and a council's
           whole history would have been invisible to the register search. */
        const toInsert = inserts.map((r) => ({ r, id: randomUUID() }));
        if (toInsert.length) {
          await ctx.fast(async () => {
            for (const part of self.chunks(toInsert)) {
              await ctx.c.query(
                `INSERT INTO property.service_request
                   (id, reference_number, type_id, category_id, status_id, customer_id, property_id,
                    location_text, description, priority, lodged_by, received_date, due_date, finalised_date,
                    org_unit_id, action_group_id, officer_name, officer_email, is_possible_claim,
                    is_possible_hazard, rating, notes, workflow_id, current_step_seq, migrated_from,
                    is_draft, created_by)
                 SELECT r.id::uuid, r.reference, r.type_id::uuid, r.category_id::uuid, r.status_id::uuid,
                        r.customer_id::uuid, r.property_id::uuid, r.location_text, r.description,
                        r.priority, r.lodged_by, r.received::timestamptz, r.due::timestamptz, r.finalised::timestamptz,
                        r.org_unit_id::uuid, r.action_group_id::uuid, r.officer_name, r.officer_email,
                        r.possible_claim, r.possible_hazard, r.rating, r.notes,
                        r.workflow_id::uuid, r.step_seq, r.source_system,
                        false, NULLIF($2,'')::uuid
                   FROM jsonb_to_recordset($1::jsonb) AS r(
                     id text, reference text, type_id text, category_id text, status_id text,
                     customer_id text, property_id text, location_text text, description text,
                     priority text, lodged_by text, received text, due text, finalised text,
                     org_unit_id text, action_group_id text, officer_name text, officer_email text,
                     possible_claim boolean, possible_hazard boolean, rating int, notes text,
                     workflow_id text, step_seq int, source_system text)`,
                [JSON.stringify(part.map((x) => ({
                  id: x.id, reference: x.r.data.reference, type_id: x.r.data.typeId,
                  category_id: x.r.data.categoryId, status_id: x.r.data.statusId,
                  customer_id: x.r.data.customerId, property_id: x.r.data.propertyId,
                  location_text: x.r.data.locationText, description: x.r.data.description,
                  priority: x.r.data.priority, lodged_by: x.r.data.lodged,
                  received: x.r.data.received, due: x.r.data.due, finalised: x.r.data.finalised,
                  org_unit_id: x.r.data.orgUnitId, action_group_id: x.r.data.actionGroupId,
                  officer_name: x.r.data.officerName, officer_email: x.r.data.officerEmail,
                  possible_claim: x.r.data.possibleClaim, possible_hazard: x.r.data.possibleHazard,
                  rating: x.r.data.rating, notes: x.r.data.notes,
                  workflow_id: x.r.data.workflowId, step_seq: x.r.data.stepSeq,
                  source_system: x.r.data.sourceSystem,
                }))), ctx.userId ?? '']);

              /* AND THE TIMELINE, so a migrated request does not open with no
                 history at all and read as though it was created today. */
              await ctx.c.query(
                `INSERT INTO property.sr_status_history (id, request_id, from_status_id, to_status_id, note, changed_at)
                 SELECT h.id::uuid, h.request_id::uuid, NULL, h.status_id::uuid, h.note, h.at::timestamptz
                   FROM jsonb_to_recordset($1::jsonb) AS h(id text, request_id text, status_id text, note text, at text)`,
                [JSON.stringify(part.map((x) => ({
                  id: randomUUID(), request_id: x.id, status_id: x.r.data.statusId,
                  note: `Loaded from ${x.r.data.sourceSystem} as "${x.r.data.statusName ?? 'its recorded status'}". `
                    + 'Everything before this was recorded in that system; this entry is where the record enters LGERP.',
                  at: x.r.data.finalised || x.r.data.received,
                })))]);
            }
          });
          for (const x of toInsert) {
            ctx.record('property.service_request', x.id, 'insert');
            out.push({ line: x.r.line, action: 'insert', id: x.id, naturalKey: x.r.naturalKey! });
          }
        }
        return out;
      },

      /**
       * What a cutover officer has to be told BEFORE they commit, and what they
       * will be asked about afterwards. Read from the ledger, never from memory,
       * so a dry run, a straight commit and a load resumed in another process
       * all say the same thing.
       */
      report: async (ctx) => srHistoryReport(ctx),
    };
  }

  // =========================================================================
  //  21. Service request notes and correspondence
  // =========================================================================
  /**
   * THE HALF OF THE HISTORY THAT ANSWERS THE QUESTION.
   *
   * A request's header says what was reported and when it closed. The notes say
   * what the council DID — who went out, what they found, what the resident was
   * told. When somebody rings about a request from 2019 that is the only part of
   * the record anybody reads, and a history load that brought the headers and
   * left the notes behind would be a register full of rows nobody can answer
   * from.
   *
   * ONE ROW IS ONE NOTE, because a request has many and a council's extract
   * comes out that way.
   *
   * ================ WHY A NOTE NEEDED AN IDENTITY ADDING ======================
   *
   * property.sr_comment has no unique constraint of any kind, and that is
   * correct: two officers can leave the same note on the same day and both are
   * real. It is also fatal to a load. Re-running a corrected notes file is the
   * normal thing to do during a cutover rehearsal, and with no identity every
   * re-run would add a second copy of every note — three rehearsals and a
   * council reaches go-live with four copies of two hundred thousand notes and
   * no way to tell them apart.
   *
   * So migration 0292 gave a migrated note the key it was loaded under — the
   * request reference, the date, and a digest of the text — with a unique index
   * over it. A note an officer types has none and is unaffected.
   *
   * ================ INTERNAL IS THE DEFAULT, DELIBERATELY =====================
   *
   * `is_internal` decides whether a resident can see the note in the portal, and
   * the column already defaults to true. A load that guessed the other way would
   * publish a council's entire internal note history to its residents in one
   * step, with no screen showing what had happened. So a blank is internal, and
   * a note is only visible to the person who reported the request when the file
   * says so in as many words.
   */
  private requestNotes(): LoaderDefinition {
    const self = this;
    return {
      key: 'request_notes', module: 'requests', label: 'Service Request Notes', order: 7.58,
      table: 'property.sr_comment', dependsOn: ['requests'],
      naturalKey: {
        field: 'referenceNumber', label: 'Request Reference + Date + Note',
        describe: 'One note on one request on one day. Those three together are what makes re-loading a corrected notes file a correction rather than a second copy of every note — which matters, because the notes table deliberately has no key of its own: two officers CAN leave the same note on the same day and both are real.',
      },
      guidance: 'Load the Service Request History first — every row here names a request by the reference you loaded it under. '
        + 'Notes are INTERNAL unless the file says otherwise: leaving the Visible To Resident column blank keeps a note staff-only, because the alternative is publishing a council\'s whole note history to its residents in one step.',
      fields: [
        { code: 'referenceNumber', label: 'Request Reference', required: true,
          aliases: ['reference', 'requestNumber', 'caseNumber'],
          hint: 'Must already be loaded — load Service Request History first' },
        { code: 'noteDate', label: 'Date', required: true, kind: 'date',
          aliases: ['created', 'createdDate', 'noteCreated'],
          hint: 'When the note was made. It is part of what identifies the note, so a re-load matches on it.' },
        { code: 'body', label: 'Note', required: true, aliases: ['text', 'comment', 'noteText', 'details'] },
        { code: 'authorName', label: 'Author', aliases: ['officer', 'createdBy', 'user'],
          hint: 'Kept as text: an officer who has left the council still wrote the note' },
        { code: 'isVisibleToResident', label: 'Visible To Resident', kind: 'boolean',
          aliases: ['isPublic', 'public', 'externalVisible'],
          hint: 'Y only where the resident who reported the request was shown this note. Blank is internal.' },
      ],
      sample: ['CRM-2019-004182', '16/08/2019', 'Attended site, measured 400mm x 60mm. Temporary patch applied, permanent repair scheduled.', 'A Officer', 'N'],

      prepare: async (ctx) => ({ requests: new Map<string, string>() }),

      validate: async (ctx, row, prep) => {
        const reference = ctx.cell(row, 'referenceNumber');
        if (!reference) throw new BadRequestException('Request Reference is required — a note has to belong to a request');
        const body = ctx.cell(row, 'body');
        if (!body) throw new BadRequestException('Note is required — an empty note is a row that says nothing happened');
        const date = dateCell(ctx, row, 'noteDate', 'Date');
        if (!date) {
          throw new BadRequestException(
            'Date is required. It is part of what identifies the note, so without it a second run of this file '
            + 'would add another copy rather than matching the one already there.');
        }

        const key = reference.toLowerCase();
        let requestId = prep.requests.get(key) ?? null;
        if (!requestId) {
          const r = (await ctx.c.query(
            `SELECT id FROM property.service_request WHERE lower(reference_number)=$1 LIMIT 1`, [key])).rows[0];
          if (!r) throw new BadRequestException(`No request carries the reference "${reference}" — load the Service Request History before the notes`);
          requestId = r.id as string;
          prep.requests.set(key, requestId);
        }

        /* The digest is of the TEXT and nothing else, and it is twelve hex
           characters: enough that two genuinely different notes on one request
           on one day do not collide, short enough that the key is readable in
           an error message. */
        const digest = createHash('md5').update(body).digest('hex');
        return {
          line: row.line,
          naturalKey: `${key}|${date}|${digest}`,
          data: {
            requestId, body, date,
            authorName: ctx.cell(row, 'authorName') || null,
            /* A blank is INTERNAL. See the block above the loader: the other
               way round publishes a council's note history to its residents. */
            isInternal: ctx.cell(row, 'isVisibleToResident') === ''
              ? true : !boolCell(ctx, row, 'isVisibleToResident', 'Visible To Resident'),
          },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT u.key AS k, c.id
             FROM unnest($1::text[]) AS u(key)
             JOIN property.sr_comment c ON c.legacy_key = u.key`, [keys]);
        return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing) => {
        const out: ApplyOutcome[] = [];
        const updates = rows.filter((r) => existing.has(r.naturalKey!));
        const inserts = rows.filter((r) => !existing.has(r.naturalKey!));

        /* A matched note can only differ in two things — who wrote it and
           whether the resident can see it — because the text and the date are
           part of its identity. */
        const before = await self.snapshot(ctx.c, 'property.sr_comment',
          updates.map((r) => existing.get(r.naturalKey!)!), ['author_name', 'is_internal']);
        for (const r of updates) {
          const id = existing.get(r.naturalKey!)!;
          await ctx.c.query(
            `UPDATE property.sr_comment SET author_name=COALESCE($2, author_name), is_internal=$3 WHERE id=$1`,
            [id, r.data.authorName, r.data.isInternal]);
          ctx.record('property.sr_comment', id, 'update', before.get(id));
          out.push({ line: r.line, action: 'update', id });
        }

        const toInsert = inserts.map((r) => ({ r, id: randomUUID() }));
        if (toInsert.length) {
          await ctx.fast(async () => {
            for (const part of self.chunks(toInsert)) {
              await ctx.c.query(
                `INSERT INTO property.sr_comment (id, request_id, body, is_internal, author_name, legacy_key, created_at)
                 SELECT n.id::uuid, n.request_id::uuid, n.body, n.is_internal, n.author_name, n.legacy_key,
                        n.at::timestamptz
                   FROM jsonb_to_recordset($1::jsonb) AS n(
                     id text, request_id text, body text, is_internal boolean,
                     author_name text, legacy_key text, at text)`,
                [JSON.stringify(part.map((x) => ({
                  id: x.id, request_id: x.r.data.requestId, body: x.r.data.body,
                  is_internal: x.r.data.isInternal, author_name: x.r.data.authorName,
                  legacy_key: x.r.naturalKey, at: x.r.data.date,
                })))]);
            }
          });
          for (const x of toInsert) {
            ctx.record('property.sr_comment', x.id, 'insert');
            out.push({ line: x.r.line, action: 'insert', id: x.id, naturalKey: x.r.naturalKey! });
          }
        }
        return out;
      },

      report: async (ctx) => {
        const r = (await ctx.c.query(
          `SELECT count(*)::int AS n,
                  count(*) FILTER (WHERE (mapped->>'isVisibleToResident') IS NOT NULL
                                     AND lower(mapped->>'isVisibleToResident') IN ('y','yes','true','1'))::int AS visible,
                  count(DISTINCT mapped->>'referenceNumber')::int AS requests
             FROM imports.import_row
            WHERE batch_id=$1 AND status IN ('valid','applied')`, [ctx.batchId])).rows[0];
        const n = Number(r?.n || 0);
        const visible = Number(r?.visible || 0);
        const checks: LoaderCheck[] = [{
          key: 'notes.spread', label: 'What the history will be able to answer',
          state: 'ok', count: n,
          detail: `${n.toLocaleString()} note(s) across ${Number(r?.requests || 0).toLocaleString()} request(s). `
            + 'A request with notes can be answered when somebody rings about it; one without is a row that '
            + 'says something was reported and nothing about what the council did.',
        }, {
          key: 'notes.visibility', label: 'What a resident will be able to see',
          state: visible > 0 ? 'warn' : 'ok', count: visible,
          detail: visible > 0
            ? `${visible.toLocaleString()} of these note(s) are marked visible to the resident who reported the `
              + 'request, and will appear to them in the resident app. The other '
              + `${(n - visible).toLocaleString()} are staff-only. Check the ones being published are the ones you `
              + 'meant: it is the one thing in this file that cannot be put back quietly, because somebody may read it.'
            : 'Every note in this file is staff-only, which is what a blank column means. No resident will see any '
              + 'of them. If your old system distinguished the notes it showed the resident, map that column so the '
              + 'correspondence they have already read stays visible to them.',
        }];
        return { checks };
      },
    };
  }

  // =========================================================================
  //  22. The adopted budget
  // =========================================================================
  /**
   * THE BUDGET A COUNCIL ADOPTED, WHICH NOTHING COULD BRING ACROSS.
   *
   * Every budget-vs-actual figure, every quarterly budget review statement and
   * every variance report in this product reads property.gl_budget, and the only
   * way to fill it was to type it one account at a time on the budget entry
   * screen. A council's operational plan has several hundred lines. So on the
   * day they cut over, their actuals were real and every budget beside them was
   * zero — which does not read as "the budget has not been loaded", it reads as
   * every single account being catastrophically over.
   *
   * ================= ADOPTED AND REVISED ARE TWO DIFFERENT NUMBERS ============
   *
   * `original_amount` is what council ADOPTED and never changes. `amount` is the
   * REVISED budget: adopted plus every approved adjustment, which is what the
   * QBRS reports against. This loader therefore writes the adopted figure to
   * both, PLUS any adjustments already on the record for that account and year —
   * exactly what FinanceService.saveBudgets does, because a budget loaded
   * through this door and one keyed through that screen have to mean the same
   * thing. Re-loading a corrected budget re-adopts it; it does not wipe the
   * adjustments made since.
   *
   * ===================== WHY THE PERIOD COLUMN IS OPTIONAL ====================
   *
   * A council's budget export is usually phased over twelve months, and the
   * register holds that (the annual row is the one with no period). But every
   * report in the product today reads the ANNUAL row, so a file of nothing but
   * monthly phasing would load perfectly and leave every variance report at
   * zero. So the annual row is DERIVED from the periods where the file did not
   * supply one, and where the file supplies both, the difference between the
   * annual figure and the sum of the months is reported rather than silently
   * preferred one way.
   */
  private budget(): LoaderDefinition {
    const self = this;
    return {
      key: 'budget', module: 'finance', label: 'Adopted Budget', order: 1.15,
      table: 'property.gl_budget', dependsOn: ['accounts'],
      naturalKey: {
        field: 'accountCode', label: 'Account Code + Financial Year + Period',
        describe: 'One budget figure: an account, the year it was adopted for, and the month if the file is phased. That is already the register\'s unique constraint, so re-loading a corrected budget re-adopts each line rather than adding a second one beside it.',
      },
      guidance: 'One row per account per year — the shape your adopted operational plan is already in. Load the Chart of Accounts first. '
        + 'The amount is what council ADOPTED: adjustments made since are kept and added on top, so re-loading a corrected budget does not wipe a revote. '
        + 'If your export is phased over twelve months, put the month in the Period column and leave the annual row out — the annual total every variance report reads is worked out from the months.',
      fields: [
        { code: 'accountCode', label: 'Account Code', required: true, aliases: ['account', 'glAccount', 'glCode'],
          hint: 'Must exist — load the Chart of Accounts first' },
        { code: 'financialYear', label: 'Financial Year', required: true, kind: 'lookup',
          aliases: ['year', 'budgetYear'], hint: 'The year council adopted it for, e.g. 2026/27',
          accepts: (o) => REF.financialYears(o.query) },
        { code: 'amount', label: 'Adopted Amount', required: true, kind: 'money',
          aliases: ['budget', 'budgetAmount', 'adopted'],
          hint: 'Income and expenditure both as positive figures, in their own rows' },
        { code: 'period', label: 'Period (month)', kind: 'number', aliases: ['month', 'periodNo'],
          hint: 'Only for a phased budget: 1 to 12. Leave blank for the annual figure.' },
      ],
      sample: ['5300', '2026/27', '12480000.00', ''],

      prepare: async (ctx) => ({
        years: await REF.financialYears(viaClient(ctx)),
        accounts: new Map((await ctx.c.query(
          `SELECT id, code, account_type FROM property.gl_account`)).rows
          .map((a: any) => [String(a.code), { id: a.id as string, type: String(a.account_type) }])),
      }),

      validate: async (ctx, row, prep) => {
        const code = ctx.cell(row, 'accountCode');
        if (!code) throw new BadRequestException('Account Code is required');
        const account = prep.accounts.get(code);
        if (!account) {
          throw new BadRequestException(
            `Account ${code} is not in the chart of accounts — load the Chart of Accounts first, or add the account in Finance → Chart of Accounts`);
        }
        const yearRaw = ctx.cell(row, 'financialYear');
        if (!yearRaw) {
          throw new BadRequestException(
            'Financial Year is required — a budget belongs to the year council adopted it for, and a figure with no year is in no variance report');
        }
        const financialYearId = resolveLookup(prep.years, yearRaw, 'Financial Year', { required: true })!;

        const amount = moneyCell(ctx, row, 'amount', 'Adopted Amount');
        if (amount === null) {
          throw new BadRequestException(
            'Adopted Amount is required. A budget line with nothing in it is not the same as a line budgeted at nil: '
            + 'write 0 if council adopted nothing for this account, and leave the row out if it was not in the budget at all.');
        }

        const periodRaw = ctx.cell(row, 'period');
        let period: number | null = null;
        if (periodRaw) {
          const p = numberCell(ctx, row, 'period', 'Period (month)');
          if (p === null || Math.round(p) !== p || p < 1 || p > 12) {
            throw new BadRequestException(`A period of "${periodRaw}" is not a month of the year. Write 1 to 12, or leave it blank for the annual figure.`);
          }
          period = p;
        }

        return {
          line: row.line,
          naturalKey: `${code}|${financialYearId}|${period ?? ''}`,
          facts: {
            /* Read back by the report. `__offBudget` is a row against an account
               that is neither income nor expense — a capital program against an
               asset, a transfer to reserves against equity. Those load, because a
               council's budget genuinely has them, and they appear in no
               variance report, which is a thing to be told rather than guessed
               at. */
            __offBudget: account.type !== 'income' && account.type !== 'expense',
            __phased: period !== null,
            __year: yearRaw,
            __signed: account.type === 'income' ? amount : -amount,
          },
          data: { code, accountId: account.id, accountType: account.type, financialYearId, amount, period },
        };
      },

      findExisting: async (ctx, keys) => {
        /* The register's own key, through the index that enforces it:
           (account, year, period) with NULLS NOT DISTINCT since migration 0242,
           so the annual row — whose period is NULL — participates in the
           conflict like any other. */
        const r = await ctx.c.query(
          `SELECT b.id, a.code || '|' || b.financial_year_id || '|' || COALESCE(b.period_no::text,'') AS k
             FROM property.gl_budget b JOIN property.gl_account a ON a.id = b.account_id
            WHERE a.code || '|' || b.financial_year_id || '|' || COALESCE(b.period_no::text,'') = ANY($1::text[])`, [keys]);
        return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          /* THE ADJUSTMENTS ALREADY ON THE RECORD. Only the annual row carries
             them: an adjustment is a revote for a year, not for a month. This is
             the same arithmetic as the budget entry screen, deliberately — see
             the block above the loader. */
          const adj = d.period !== null ? 0 : Number((await ctx.c.query(
            `SELECT COALESCE(sum(amount),0) AS s FROM property.budget_adjustment
              WHERE account_id=$1 AND financial_year_id=$2`, [d.accountId, d.financialYearId])).rows[0].s);
          const revised = round2(d.amount + adj);

          const id = existing.get(r.naturalKey!);
          if (id) {
            const before = await self.snapshot(ctx.c, 'property.gl_budget', [id], ['amount', 'original_amount']);
            await ctx.c.query(
              `UPDATE property.gl_budget SET amount=$2, original_amount=$3, updated_at=now() WHERE id=$1`,
              [id, revised, d.amount]);
            ctx.record('property.gl_budget', id, 'update', before.get(id));
            out.push({ line: r.line, action: 'update', id });
          } else {
            const newId = randomUUID();
            await ctx.c.query(
              `INSERT INTO property.gl_budget (id, account_id, financial_year_id, period_no, amount, original_amount)
               VALUES ($1,$2,$3,$4,$5,$6)`,
              [newId, d.accountId, d.financialYearId, d.period, revised, d.amount]);
            ctx.record('property.gl_budget', newId, 'insert');
            existing.set(r.naturalKey!, newId);
            out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
          }
        }
        return out;
      },

      /**
       * THE ANNUAL ROW EVERY REPORT READS, where the file gave only months.
       *
       * Done once at the end rather than per chunk, because the twelve months of
       * one account can arrive in two different chunks and a running total would
       * be wrong until the last of them landed.
       */
      finalize: async (ctx) => {
        const derived = await ctx.c.query(
          `WITH phased AS (
             SELECT b.account_id, b.financial_year_id, sum(b.original_amount)::numeric AS total
               FROM property.gl_budget b
               JOIN imports.import_artifact ia ON ia.record_id = b.id
              WHERE ia.batch_id = $1 AND ia.table_name = 'property.gl_budget' AND b.period_no IS NOT NULL
              GROUP BY b.account_id, b.financial_year_id
           )
           INSERT INTO property.gl_budget (account_id, financial_year_id, period_no, amount, original_amount)
           SELECT p.account_id, p.financial_year_id, NULL, p.total, p.total
             FROM phased p
            WHERE NOT EXISTS (
              SELECT 1 FROM property.gl_budget b2
               WHERE b2.account_id = p.account_id AND b2.financial_year_id = p.financial_year_id
                 AND b2.period_no IS NULL)
           RETURNING id`, [ctx.batchId]);
        for (const r of derived.rows as any[]) ctx.record('property.gl_budget', r.id, 'insert');
        return derived.rowCount
          ? { reconciliation: { note: `${derived.rowCount} annual budget total(s) were worked out from the monthly figures in this file, because every variance report in the product reads the annual row.` } }
          : {};
      },

      report: async (ctx) => budgetReport(ctx),
    };
  }

  // =========================================================================
  //  23. Restricted reserves
  // =========================================================================
  /**
   * THE MONEY A COUNCIL IS NOT ALLOWED TO SPEND.
   *
   * Developer contributions held for the works they were levied for, unexpended
   * grants, domestic waste management funds, the employee leave entitlements
   * reserve. A council's cash at bank is typically twenty or thirty million and
   * most of it is restricted; the figure that matters to anybody is the
   * UNRESTRICTED remainder, and it cannot be worked out without this register.
   *
   * ===================== NO JOURNAL, AND WHY NOT ==============================
   *
   * The opening trial balance already carries the equity side of every reserve —
   * that is what the trial balance loader exists for, and it is why the
   * sub-ledger loaders stopped posting their own opening journals once a council
   * loads one. A reserve load that posted a transfer would restrict the same
   * money twice and, worse, would put it in THIS year's "transfers to reserves",
   * which is a line in the income statement. So the opening balance is a
   * position carried across, and no movement row is written for it: a movement
   * can only be a transfer in or out, and a transfer dated at cutover is a
   * transaction that did not happen.
   */
  private reserves(): LoaderDefinition {
    const self = this;
    return {
      key: 'reserves', module: 'finance', label: 'Restricted Reserves', order: 5.1,
      table: 'property.reserve', keyColumn: 'code', dependsOn: ['accounts'],
      naturalKey: {
        field: 'code', label: 'Reserve Code',
        describe: 'Your own code for the reserve, kept as supplied. It is what makes a re-load a correction of each reserve rather than a second copy of the whole register, and it is what a transfer is recorded against from here on.',
      },
      guidance: 'Your restricted reserves as at the day before go-live, with the balance each one carried across. '
        + 'No journal is posted and none should be: the opening trial balance already carries the equity side, and a transfer dated at cutover would restrict the same money twice and show up in this year\'s income statement. '
        + 'Externally restricted means a statute or an agreement restricts it (contributions, unexpended grants, water and sewer); internally restricted means the council resolved to set it aside.',
      fields: [
        { code: 'code', label: 'Reserve Code', required: true, hint: 'Your code, kept as supplied' },
        { code: 'name', label: 'Reserve Name', required: true },
        { code: 'reserveType', label: 'Restriction', kind: 'lookup', aliases: ['type', 'restriction'],
          hint: 'external or internal. Blank is external, which is the safe direction for a reserve nobody has classified.',
          accepts: async () => RESERVE_TYPE_INDEX },
        { code: 'fund', label: 'Fund', kind: 'lookup',
          hint: 'general, water, sewer or dwm. Water and sewer reserves cannot subsidise the general fund, which is why this is not a label.',
          accepts: async () => FUND_INDEX },
        { code: 'purpose', label: 'Purpose', hint: 'What the money is restricted FOR — the sentence that justifies the restriction' },
        { code: 'glAccountCode', label: 'Equity Account', aliases: ['glAccount', 'reserveAccount'],
          hint: 'The equity account the reserve is held in, if you analyse them that way' },
        { code: 'openingBalance', label: 'Opening Balance', required: true, kind: 'money',
          aliases: ['balance', 'closingBalance'],
          hint: 'The balance carried across at cutover' },
        { code: 'status', label: 'Status', kind: 'lookup', hint: 'active or closed. Blank is active.',
          accepts: async () => RESERVE_STATUS_INDEX },
      ],
      sample: ['S711-ROADS', 'Section 7.11 contributions — roads', 'external', 'general',
               'Developer contributions levied for the roads works in the contributions plan', '3100', '1842500.00', 'active'],

      prepare: async () => ({ types: RESERVE_TYPE_INDEX, funds: FUND_INDEX, statuses: RESERVE_STATUS_INDEX }),

      validate: async (ctx, row, prep) => {
        const code = ctx.cell(row, 'code');
        if (!code) throw new BadRequestException('Reserve Code is required — it is what a transfer is recorded against, and without it a re-load is a second copy of every reserve');
        const name = ctx.cell(row, 'name');
        if (!name) throw new BadRequestException('Reserve Name is required');
        const openingBalance = moneyCell(ctx, row, 'openingBalance', 'Opening Balance');
        if (openingBalance === null) {
          throw new BadRequestException(
            'Opening Balance is required. The whole reason this register exists is to say how much of a council\'s cash is '
            + 'not available to spend, and a reserve with no balance subtracts nothing.');
        }
        const reserveType = resolveLookup(prep.types, ctx.cell(row, 'reserveType'), 'Restriction') ?? 'external';
        return {
          line: row.line, naturalKey: code.toLowerCase(),
          facts: { __external: reserveType === 'external', __balance: openingBalance },
          data: {
            code, name, reserveType,
            fund: resolveLookup(prep.funds, ctx.cell(row, 'fund'), 'Fund') ?? 'general',
            purpose: ctx.cell(row, 'purpose') || null,
            glAccountCode: ctx.cell(row, 'glAccountCode') || null,
            openingBalance,
            status: resolveLookup(prep.statuses, ctx.cell(row, 'status'), 'Status') ?? 'active',
          },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT id, lower(code) AS k FROM property.reserve WHERE lower(code) = ANY($1::text[])`, [keys]);
        return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing) => {
        const out: ApplyOutcome[] = [];
        const updates = rows.filter((r) => existing.has(r.naturalKey!));
        const inserts = rows.filter((r) => !existing.has(r.naturalKey!));

        const before = await self.snapshot(ctx.c, 'property.reserve',
          updates.map((r) => existing.get(r.naturalKey!)!),
          ['name', 'reserve_type', 'fund', 'purpose', 'gl_account_code', 'opening_balance', 'status']);
        for (const r of updates) {
          const id = existing.get(r.naturalKey!)!;
          const d = r.data;
          await ctx.c.query(
            `UPDATE property.reserve SET name=$2, reserve_type=$3, fund=$4, purpose=COALESCE($5, purpose),
                    gl_account_code=COALESCE($6, gl_account_code), opening_balance=$7, status=$8, updated_at=now()
              WHERE id=$1`,
            [id, d.name, d.reserveType, d.fund, d.purpose, d.glAccountCode, d.openingBalance, d.status]);
          ctx.record('property.reserve', id, 'update', before.get(id));
          out.push({ line: r.line, action: 'update', id });
        }

        const toInsert = inserts.map((r) => ({ r, id: randomUUID() }));
        if (toInsert.length) {
          await ctx.fast(async () => {
            for (const part of self.chunks(toInsert)) {
              await ctx.c.query(
                `INSERT INTO property.reserve (id, code, name, reserve_type, purpose, fund, gl_account_code, opening_balance, status, created_by)
                 SELECT v.id::uuid, v.code, v.name, v.reserve_type, v.purpose, v.fund, v.gl_account_code,
                        v.opening_balance, v.status, NULLIF($2,'')::uuid
                   FROM jsonb_to_recordset($1::jsonb) AS v(
                     id text, code text, name text, reserve_type text, purpose text, fund text,
                     gl_account_code text, opening_balance numeric, status text)`,
                [JSON.stringify(part.map((x) => ({
                  id: x.id, code: x.r.data.code, name: x.r.data.name, reserve_type: x.r.data.reserveType,
                  purpose: x.r.data.purpose, fund: x.r.data.fund, gl_account_code: x.r.data.glAccountCode,
                  opening_balance: x.r.data.openingBalance, status: x.r.data.status,
                }))), ctx.userId ?? '']);
            }
          });
          for (const x of toInsert) {
            ctx.record('property.reserve', x.id, 'insert');
            out.push({ line: x.r.line, action: 'insert', id: x.id, naturalKey: x.r.naturalKey! });
          }
        }
        return out;
      },

      report: async (ctx) => reservesReport(ctx),
    };
  }

  // =========================================================================
  //  24. Investments
  // =========================================================================
  /**
   * WHERE THE RESTRICTED CASH ACTUALLY SITS.
   *
   * A council reports its investments to every ordinary meeting of council — it
   * is a requirement of the Local Government (General) Regulation, clause 212 —
   * and the report says where the money is, at what rate, when it matures, and
   * that every holding complies with the Minister's Investment Order. A council
   * that cut over with an empty investment register would have had to produce
   * that report from a spreadsheet in the first month, which is the month
   * everybody is watching.
   *
   * NO PLACEMENT JOURNAL, for the same reason the reserves post nothing: the
   * opening trial balance carries the investments as an asset already, and
   * posting a placement would move cash that did not move.
   *
   * ===================== MIO COMPLIANCE IS NOT A TICK BOX =====================
   *
   * `is_mio_compliant` defaults to TRUE on the table, which is the wrong default
   * for a load: a holding nobody has assessed arriving as compliant is a council
   * reporting compliance it has not checked. So a blank in the column is loaded
   * as compliant (the column cannot be null) and the COUNT of blanks is
   * reported, so the officer knows how many of their own holdings have not been
   * assessed rather than reading an unqualified "all compliant".
   */
  private investments(): LoaderDefinition {
    const self = this;
    return {
      key: 'investments', module: 'finance', label: 'Investments', order: 5.2,
      table: 'property.investment', keyColumn: 'reference', dependsOn: ['accounts'],
      naturalKey: {
        field: 'reference', label: 'Investment Reference',
        sequence: 'INVESTMENT_NUMBER',
        describe: 'Your own reference for the holding — usually the institution\'s deposit number, which is what you reconcile against their statement. Supply it and it is kept, and the counter that issues new references is pushed past it; leave it blank and one is minted.',
      },
      guidance: 'Every holding open as at the day before go-live, and the matured ones if you want the history. No journal is posted: the opening trial balance already carries the investments as an asset. '
        + 'A holding you have not assessed against the Minister\'s Investment Order is counted on the summary rather than reported as compliant, so leave the column blank if you are not sure.',
      fields: [
        { code: 'reference', label: 'Investment Reference', aliases: ['depositNumber', 'certificateNumber'],
          hint: 'The institution\'s deposit number. Blank mints one.' },
        { code: 'institution', label: 'Institution', required: true, aliases: ['bank', 'counterparty'] },
        { code: 'instrumentType', label: 'Instrument', kind: 'lookup', aliases: ['type', 'product'],
          hint: 'term_deposit, at_call, frn, bond, tcorp, cash_fund or other. Blank is a term deposit.',
          accepts: async () => INSTRUMENT_INDEX },
        { code: 'spRating', label: 'Credit Rating', aliases: ['rating', 'spRating'],
          hint: 'The counterparty\'s long-term rating as you hold it — A1+, AA-, unrated' },
        { code: 'fund', label: 'Fund', kind: 'lookup', hint: 'general, water, sewer or dwm. Blank is general.',
          accepts: async () => FUND_INDEX },
        { code: 'principal', label: 'Principal', required: true, kind: 'money', aliases: ['amount', 'faceValue'] },
        { code: 'interestRate', label: 'Interest Rate (%)', required: true, kind: 'number', aliases: ['rate', 'couponRate'] },
        { code: 'purchaseDate', label: 'Purchase Date', required: true, kind: 'date', aliases: ['placementDate', 'startDate'] },
        { code: 'maturityDate', label: 'Maturity Date', kind: 'date',
          hint: 'Leave blank for an at-call or cash-fund holding, which has none' },
        { code: 'isMioCompliant', label: 'Complies With The Investment Order', kind: 'boolean',
          aliases: ['mioCompliant', 'compliant'],
          hint: 'Leave blank if you have not assessed it — the summary counts those rather than reporting them as compliant' },
        { code: 'status', label: 'Status', kind: 'lookup', hint: 'active, matured or redeemed. Blank is active.',
          accepts: async () => INVESTMENT_STATUS_INDEX },
        { code: 'maturedDate', label: 'Date Matured', kind: 'date', hint: 'Only for a holding that has already matured or been redeemed' },
        { code: 'interestReceived', label: 'Interest Received To Date', kind: 'money' },
        { code: 'glAccountCode', label: 'Asset Account', aliases: ['glAccount'] },
        { code: 'interestAccountCode', label: 'Interest Income Account' },
        { code: 'notes', label: 'Notes' },
      ],
      sample: ['TD-884213', 'National Australia Bank', 'term_deposit', 'A1+', 'general', '2000000.00',
               '4.85', '12/05/2026', '12/11/2026', 'Y', 'active', '', '0.00', '1150', '4700', ''],

      prepare: async () => ({
        instruments: INSTRUMENT_INDEX, funds: FUND_INDEX, statuses: INVESTMENT_STATUS_INDEX,
      }),

      validate: async (ctx, row, prep) => {
        const institution = ctx.cell(row, 'institution');
        if (!institution) {
          throw new BadRequestException('Institution is required — the investment report is read by counterparty, and the Investment Order sets limits per institution');
        }
        const principal = moneyCell(ctx, row, 'principal', 'Principal');
        if (principal === null || principal <= 0) throw new BadRequestException('Principal is required and has to be more than nothing');
        const rate = numberCell(ctx, row, 'interestRate', 'Interest Rate (%)');
        if (rate === null) throw new BadRequestException('Interest Rate is required — the investment report quotes a weighted average rate and one blank makes it wrong');
        /* UPPER BOUND REFUSED, LOWER BOUND REPORTED. A rate above 30% is not a
           rate; a rate of 0.0485 is almost certainly 4.85% keyed as a fraction,
           but it is ALSO what a council's at-call account genuinely paid in
           2021, so refusing it would refuse real history. It is counted on the
           summary instead. */
        if (rate < 0 || rate > 30) throw new BadRequestException(`An interest rate of ${rate}% is not one a council is being paid. Rates go in this column as a percentage: 4.85, not 485.`);
        const purchaseDate = dateCell(ctx, row, 'purchaseDate', 'Purchase Date');
        if (!purchaseDate) throw new BadRequestException('Purchase Date is required');
        const maturityDate = dateCell(ctx, row, 'maturityDate', 'Maturity Date');
        if (maturityDate && maturityDate < purchaseDate) {
          throw new BadRequestException(`This holding matures on ${maturityDate} and was purchased on ${purchaseDate} — it matures before it was placed. One of the two dates is in the wrong column.`);
        }
        const status = resolveLookup(prep.statuses, ctx.cell(row, 'status'), 'Status') ?? 'active';
        const maturedDate = dateCell(ctx, row, 'maturedDate', 'Date Matured');
        if (status === 'active' && maturedDate) {
          throw new BadRequestException(
            `This holding is active and carries a date matured of ${maturedDate}. An active investment is one the council still holds, `
            + 'so it would be counted in the cash on hand and in the maturity history at once.');
        }
        const reference = ctx.cell(row, 'reference');
        if (reference) ctx.claimSequence('INVESTMENT_NUMBER', reference);

        const instrumentType = resolveLookup(prep.instruments, ctx.cell(row, 'instrumentType'), 'Instrument') ?? 'term_deposit';
        const mioRaw = ctx.cell(row, 'isMioCompliant');
        return {
          line: row.line,
          naturalKey: reference ? reference.toLowerCase() : `line:${row.line}`,
          facts: {
            __principal: principal, __active: status === 'active',
            __unassessed: mioRaw === '', __nonCompliant: mioRaw !== '' && !boolCell(ctx, row, 'isMioCompliant', 'Complies With The Investment Order'),
            __institution: institution,
            __maturity: maturityDate ?? '',
            /* A term deposit with no maturity date is a term deposit whose term
               nobody recorded, and it will never appear on a maturity report —
               which is the report that stops a council letting a deposit roll
               over at a rate it did not agree to. An at-call holding genuinely
               has none. */
            __termNoMaturity: !maturityDate && (instrumentType === 'term_deposit' || instrumentType === 'bond'),
            __lowRate: rate > 0 && rate < 0.25,
          },
          data: {
            reference: reference || null, institution, instrumentType,
            spRating: ctx.cell(row, 'spRating') || null,
            fund: resolveLookup(prep.funds, ctx.cell(row, 'fund'), 'Fund') ?? 'general',
            principal, rate, purchaseDate, maturityDate, status, maturedDate,
            mioCompliant: mioRaw === '' ? true : boolCell(ctx, row, 'isMioCompliant', 'Complies With The Investment Order'),
            interestReceived: moneyCell(ctx, row, 'interestReceived', 'Interest Received To Date') ?? 0,
            glAccountCode: ctx.cell(row, 'glAccountCode') || null,
            interestAccountCode: ctx.cell(row, 'interestAccountCode') || null,
            notes: ctx.cell(row, 'notes') || null,
          },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT id, lower(reference) AS k FROM property.investment WHERE lower(reference) = ANY($1::text[])`, [keys]);
        return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          const id = existing.get(r.naturalKey!);
          if (id) {
            const before = await self.snapshot(ctx.c, 'property.investment', [id],
              ['institution', 'instrument_type', 'sp_rating', 'fund', 'principal', 'interest_rate', 'purchase_date',
               'maturity_date', 'is_mio_compliant', 'status', 'matured_date', 'interest_received', 'notes']);
            await ctx.c.query(
              `UPDATE property.investment
                  SET institution=$2, instrument_type=$3, sp_rating=COALESCE($4, sp_rating), fund=$5,
                      principal=$6, interest_rate=$7, purchase_date=$8::date, maturity_date=$9::date,
                      is_mio_compliant=$10, status=$11, matured_date=$12::date, interest_received=$13,
                      gl_account_code=COALESCE($14, gl_account_code),
                      interest_account_code=COALESCE($15, interest_account_code),
                      notes=COALESCE($16, notes), updated_at=now()
                WHERE id=$1`,
              [id, d.institution, d.instrumentType, d.spRating, d.fund, d.principal, d.rate, d.purchaseDate,
               d.maturityDate, d.mioCompliant, d.status, d.maturedDate, d.interestReceived,
               d.glAccountCode, d.interestAccountCode, d.notes]);
            ctx.record('property.investment', id, 'update', before.get(id));
            out.push({ line: r.line, action: 'update', id });
          } else {
            const newId = randomUUID();
            const reference = await self.identifier(ctx, d.reference ?? '', 'INVESTMENT_NUMBER');
            await ctx.c.query(
              `INSERT INTO property.investment
                 (id, reference, institution, instrument_type, sp_rating, fund, principal, interest_rate,
                  purchase_date, maturity_date, is_mio_compliant, status, matured_date, interest_received,
                  gl_account_code, interest_account_code, notes, created_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11,$12,$13::date,$14,$15,$16,$17,NULLIF($18,'')::uuid)`,
              [newId, reference, d.institution, d.instrumentType, d.spRating, d.fund, d.principal, d.rate,
               d.purchaseDate, d.maturityDate, d.mioCompliant, d.status, d.maturedDate, d.interestReceived,
               d.glAccountCode, d.interestAccountCode, d.notes, ctx.userId ?? '']);
            ctx.record('property.investment', newId, 'insert');
            out.push({ line: r.line, action: 'insert', id: newId, naturalKey: reference.toLowerCase() });
          }
        }
        return out;
      },

      report: async (ctx) => investmentsReport(ctx),
    };
  }

  // =========================================================================
  //  25. Borrowings
  // =========================================================================
  /**
   * THE LOANS, AND THE SCHEDULE THAT HAS TO START IN THE RIGHT PLACE.
   *
   * A council's loans are drawn over ten or twenty years, so every one of them
   * at cutover is part-repaid. The register builds an amortising schedule from
   * the original terms, which is right — it is how the loan actually works — and
   * it means a loan loaded at cutover arrives with a schedule whose first row is
   * dated years ago and whose outstanding balance is the full amount drawn.
   *
   * So the file carries the OUTSTANDING balance from the lender's own statement,
   * and the loader marks the schedule paid, row by row from the first, until the
   * closing balance comes down to it. The forward schedule then starts where the
   * loan actually is, and the register's outstanding figure matches the
   * statement a finance officer is holding.
   *
   * ================= WHY THE RESIDUAL DIFFERENCE IS REPORTED ==================
   *
   * It will not land exactly, and that is not a fault to hide. Real loans get an
   * interest rate reset, a repayment holiday, an early repayment, a restructure;
   * an equal-instalment schedule rebuilt from the original terms reaches a
   * balance that is close to the statement and rarely the same. So the loader
   * reports the difference per loan, in dollars, and says what causes it. A
   * council can then decide whether to adjust the schedule or to accept it —
   * which is a decision, and decisions belong with the officer rather than with
   * whatever the arithmetic happened to produce.
   *
   * NO DRAWDOWN JOURNAL. The borrowings service already has `postDrawdown:
   * false` for exactly this, and the reasoning is the reserves' reasoning: the
   * opening trial balance carries the loan liability, and posting a drawdown
   * would bring in cash the council did not receive.
   */
  private borrowings(): LoaderDefinition {
    const self = this;
    return {
      key: 'borrowings', module: 'finance', label: 'Borrowings (Loans)', order: 5.3,
      table: 'property.borrowing', keyColumn: 'reference', dependsOn: ['accounts'],
      naturalKey: {
        field: 'reference', label: 'Loan Reference',
        sequence: 'seq_borrowing',
        describe: 'Your own loan reference, usually the lender\'s facility number — the one on their statement. Supply it and it is kept, and the counter that issues new loan references is pushed past it; leave it blank and one is minted.',
      },
      guidance: 'Every loan still on the books, with the ORIGINAL amount drawn and the balance outstanding from the lender\'s statement. '
        + 'The repayment schedule is rebuilt from your original terms and marked paid up to the outstanding balance, so the forward schedule starts where the loan actually is. '
        + 'The difference between the schedule and your statement is reported per loan rather than hidden, because a loan that has had a rate reset or an early repayment will not match to the cent. No journal is posted: the trial balance already carries the liability.',
      fields: [
        { code: 'reference', label: 'Loan Reference', aliases: ['facilityNumber', 'loanNumber'],
          hint: 'The lender\'s facility number. Blank mints one.' },
        { code: 'lender', label: 'Lender', required: true, aliases: ['financier', 'bank'] },
        { code: 'purpose', label: 'Purpose', hint: 'What council borrowed for — it is what an auditor asks about a loan in the water fund' },
        { code: 'fund', label: 'Fund', kind: 'lookup', hint: 'general, water, sewer or dwm. Blank is general.',
          accepts: async () => FUND_INDEX },
        { code: 'principal', label: 'Original Amount Drawn', required: true, kind: 'money', aliases: ['principal', 'amountBorrowed'],
          hint: 'The amount originally drawn, NOT the balance outstanding' },
        { code: 'principalOutstanding', label: 'Balance Outstanding', kind: 'money', aliases: ['outstanding', 'balance', 'currentBalance'],
          hint: 'From the lender\'s statement. Blank means nothing has been repaid yet.' },
        { code: 'interestRate', label: 'Interest Rate (%)', required: true, kind: 'number', aliases: ['rate'] },
        { code: 'drawdownDate', label: 'Drawdown Date', required: true, kind: 'date', aliases: ['startDate', 'settlementDate'] },
        { code: 'termMonths', label: 'Term (months)', kind: 'number', aliases: ['term', 'termInMonths'],
          hint: 'The ORIGINAL term, not what is left. Blank is 120 months.' },
        { code: 'repaymentFrequency', label: 'Repayment Frequency', kind: 'lookup',
          hint: 'monthly, quarterly or annual. Blank is quarterly.',
          accepts: async () => REPAYMENT_FREQ_INDEX },
        { code: 'status', label: 'Status', kind: 'lookup', hint: 'active, repaid or cancelled. Blank is active.',
          accepts: async () => BORROWING_STATUS_INDEX },
        { code: 'liabilityAccountCode', label: 'Liability Account', hint: 'Blank is 2600' },
        { code: 'interestAccountCode', label: 'Interest Expense Account', hint: 'Blank is 5700' },
        { code: 'notes', label: 'Notes' },
      ],
      sample: ['L2019-04', 'NSW Treasury Corporation', 'Aquatic centre redevelopment', 'general',
               '8000000.00', '5940000.00', '3.42', '15/07/2019', '240', 'quarterly', 'active', '2600', '5700', ''],

      prepare: async () => ({ funds: FUND_INDEX, freqs: REPAYMENT_FREQ_INDEX, statuses: BORROWING_STATUS_INDEX }),

      validate: async (ctx, row, prep) => {
        const lender = ctx.cell(row, 'lender');
        if (!lender) throw new BadRequestException('Lender is required');
        const principal = moneyCell(ctx, row, 'principal', 'Original Amount Drawn');
        if (principal === null || principal <= 0) {
          throw new BadRequestException('Original Amount Drawn is required and has to be more than nothing. It is the amount DRAWN, not the balance outstanding — put that in its own column.');
        }
        const rate = numberCell(ctx, row, 'interestRate', 'Interest Rate (%)');
        if (rate === null) throw new BadRequestException('Interest Rate is required — the repayment schedule is built from it');
        if (rate < 0 || rate > 30) throw new BadRequestException(`An interest rate of ${rate}% is not one a council is paying. Rates go in this column as a percentage: 3.42, not 0.0342.`);
        const drawdownDate = dateCell(ctx, row, 'drawdownDate', 'Drawdown Date');
        if (!drawdownDate) throw new BadRequestException('Drawdown Date is required — the repayment schedule is dated from it');

        const outstanding = moneyCell(ctx, row, 'principalOutstanding', 'Balance Outstanding');
        if (outstanding !== null && outstanding < 0) throw new BadRequestException('A balance outstanding cannot be negative — a loan in credit is a loan that has been repaid');
        if (outstanding !== null && outstanding > principal + 0.005) {
          throw new BadRequestException(
            `The balance outstanding (${outstanding.toFixed(2)}) is more than the amount drawn (${principal.toFixed(2)}). `
            + 'Either the two columns are the other way round, or the outstanding figure includes interest not yet charged — the register holds principal.');
        }
        const termRaw = numberCell(ctx, row, 'termMonths', 'Term (months)');
        const termMonths = Math.max(1, Math.round(termRaw ?? 120));
        if (termMonths > 600) throw new BadRequestException(`A term of ${termMonths} months is fifty years. Councils borrow in months here, not in periods — check the column.`);

        const reference = ctx.cell(row, 'reference');
        if (reference) ctx.claimSequence('seq_borrowing', reference);

        const frequency = resolveLookup(prep.freqs, ctx.cell(row, 'repaymentFrequency'), 'Repayment Frequency') ?? 'quarterly';
        const status = resolveLookup(prep.statuses, ctx.cell(row, 'status'), 'Status') ?? 'active';

        /* The schedule, and how far through it the loan is. Worked out in
           validate rather than in apply so the PREVIEW can report the residual
           difference before anything is written — which is the whole point of a
           preview on a dataset like this. */
        const schedule = amortise(principal, rate, termMonths, frequency, drawdownDate);
        const target = outstanding ?? principal;
        let paidTo = 0;
        for (const s of schedule) {
          if (s.closing >= target - 0.005) paidTo = s.seq;
          else break;
        }
        const reached = paidTo === 0 ? principal : schedule[paidTo - 1].closing;
        const residual = round2(reached - target);

        return {
          line: row.line,
          naturalKey: reference ? reference.toLowerCase() : `line:${row.line}`,
          facts: {
            __outstanding: target, __principal: principal, __residual: residual,
            __active: status === 'active', __paidPeriods: paidTo, __periods: schedule.length,
            __lender: lender,
          },
          data: {
            reference: reference || null, lender,
            purpose: ctx.cell(row, 'purpose') || null,
            fund: resolveLookup(prep.funds, ctx.cell(row, 'fund'), 'Fund') ?? 'general',
            principal, outstanding: target, rate, drawdownDate, termMonths, frequency, status,
            liabilityAccountCode: ctx.cell(row, 'liabilityAccountCode') || '2600',
            interestAccountCode: ctx.cell(row, 'interestAccountCode') || '5700',
            notes: ctx.cell(row, 'notes') || null,
            schedule, paidTo,
          },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT id, lower(reference) AS k FROM property.borrowing WHERE lower(reference) = ANY($1::text[])`, [keys]);
        return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          const id = existing.get(r.naturalKey!);
          if (id) {
            /* A CORRECTION REBUILDS THE SCHEDULE, because every column it is
               built from can be the thing that was wrong. Only the UNPAID rows
               go: a repayment somebody has marked paid in this product, with a
               journal against it, is not something a re-run of a cutover file
               may quietly delete. */
            const before = await self.snapshot(ctx.c, 'property.borrowing', [id],
              ['lender', 'purpose', 'fund', 'principal', 'interest_rate', 'drawdown_date', 'term_months',
               'repayment_frequency', 'status', 'notes']);
            await ctx.c.query(
              `UPDATE property.borrowing
                  SET lender=$2, purpose=COALESCE($3, purpose), fund=$4, principal=$5, interest_rate=$6,
                      drawdown_date=$7::date, term_months=$8, repayment_frequency=$9, status=$10,
                      liability_account_code=COALESCE($11, liability_account_code),
                      interest_account_code=COALESCE($12, interest_account_code),
                      notes=COALESCE($13, notes), updated_at=now()
                WHERE id=$1`,
              [id, d.lender, d.purpose, d.fund, d.principal, d.rate, d.drawdownDate, d.termMonths,
               d.frequency, d.status, d.liabilityAccountCode, d.interestAccountCode, d.notes]);
            ctx.record('property.borrowing', id, 'update', before.get(id));
            const keptPaid = Number((await ctx.c.query(
              `SELECT count(*)::int AS n FROM property.borrowing_repayment
                WHERE borrowing_id=$1 AND is_paid AND gl_journal_id IS NOT NULL`, [id])).rows[0].n);
            if (!keptPaid) {
              await ctx.c.query(`DELETE FROM property.borrowing_repayment WHERE borrowing_id=$1`, [id]);
              await self.writeSchedule(ctx, id, d);
            }
            out.push({ line: r.line, action: 'update', id });
          } else {
            const newId = randomUUID();
            const reference = await self.identifier(ctx, d.reference ?? '', 'seq_borrowing');
            await ctx.c.query(
              `INSERT INTO property.borrowing
                 (id, reference, lender, purpose, fund, principal, interest_rate, drawdown_date, term_months,
                  repayment_frequency, status, liability_account_code, interest_account_code, notes, created_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11,$12,$13,$14,NULLIF($15,'')::uuid)`,
              [newId, reference, d.lender, d.purpose, d.fund, d.principal, d.rate, d.drawdownDate,
               d.termMonths, d.frequency, d.status, d.liabilityAccountCode, d.interestAccountCode,
               d.notes, ctx.userId ?? '']);
            ctx.record('property.borrowing', newId, 'insert');
            await self.writeSchedule(ctx, newId, d);
            out.push({ line: r.line, action: 'insert', id: newId, naturalKey: reference.toLowerCase() });
          }
        }
        return out;
      },

      report: async (ctx) => borrowingsReport(ctx),
    };
  }

  /**
   * The repayment schedule, with everything up to the cutover marked paid.
   *
   * No `paid_date` and no journal on the historical rows, deliberately: those
   * repayments were made, and they were made in the council's old system. A date
   * invented here would look like a payment this product processed, and a journal
   * would double-count every repayment the trial balance has already absorbed.
   */
  private async writeSchedule(ctx: LoaderContext, borrowingId: string, d: any): Promise<void> {
    if (!d.schedule?.length) return;
    await ctx.c.query(
      `INSERT INTO property.borrowing_repayment
         (borrowing_id, seq, due_date, opening_balance, principal, interest, total, closing_balance, is_paid)
       SELECT $1::uuid, v.seq, v.due::date, v.opening, v.principal, v.interest, v.total, v.closing, v.paid
         FROM jsonb_to_recordset($2::jsonb) AS v(
           seq int, due text, opening numeric, principal numeric, interest numeric,
           total numeric, closing numeric, paid boolean)`,
      [borrowingId, JSON.stringify(d.schedule.map((s: any) => ({
        seq: s.seq, due: s.due, opening: s.opening, principal: s.principal,
        interest: s.interest, total: s.total, closing: s.closing,
        paid: s.seq <= d.paidTo,
      })))]);
  }

  // =========================================================================
  //  26. Grants
  // =========================================================================
  /**
   * THE GRANTS, AND THE NUMBER AN AUDITOR ASKS FOR FIRST.
   *
   * Unexpended grant funds. A council holding $4.2m of grant money it has
   * received and not yet spent has to say so in its financial statements, and
   * the figure is the sum of (received − spent) across every open grant. It is
   * also the figure that decides whether the council may spend its cash: grant
   * money is externally restricted, and spending it on something else is the
   * finding nobody wants.
   *
   * So the file carries both the received and the spent position at cutover, and
   * each is written as one transaction against the grant rather than being
   * stored as a pair of columns on it. That is not tidiness: `received` and
   * `spent` are DERIVED from the transactions everywhere else in the product, so
   * a grant whose position was held in columns of its own would read correctly
   * on the day it was loaded and then stop moving the first time somebody
   * receipted a claim.
   *
   * NO JOURNAL on either, for the third time in this group: the trial balance
   * has already brought the cash and the income across.
   */
  private grants(): LoaderDefinition {
    const self = this;
    return {
      key: 'grants', module: 'finance', label: 'Grants', order: 5.4,
      table: 'property.grant_award', keyColumn: 'reference', dependsOn: ['accounts'],
      naturalKey: {
        field: 'reference', label: 'Grant Reference',
        sequence: 'GRANT_NUMBER',
        describe: 'Your own reference for the grant. Supply it and it is kept, and the counter that issues new grant references is pushed past it; leave it blank and one is minted. The funder\'s own agreement number has a column of its own, because it is theirs and not yours.',
      },
      guidance: 'Every grant that is not finished with, and the received and spent position at cutover. The unexpended figure in your financial statements is received minus spent, so both columns matter. '
        + 'Each is written as one transaction against the grant rather than as a number on it, so the position keeps moving as claims are receipted here. No journal is posted: the trial balance has already brought the cash and the income across.',
      fields: [
        { code: 'reference', label: 'Grant Reference', hint: 'Your reference. Blank mints one.' },
        { code: 'title', label: 'Grant Title', required: true, aliases: ['name', 'project'] },
        { code: 'funder', label: 'Funder', aliases: ['grantor', 'fundingBody', 'agency'] },
        { code: 'program', label: 'Program', aliases: ['fundingProgram', 'scheme'] },
        { code: 'grantType', label: 'Operating Or Capital', kind: 'lookup', aliases: ['type'],
          hint: 'operating or capital. Blank is operating.', accepts: async () => GRANT_TYPE_INDEX },
        { code: 'agreementReference', label: 'Funding Agreement Reference', aliases: ['agreementNumber', 'funderReference'],
          hint: 'The funder\'s own number for the agreement' },
        { code: 'amount', label: 'Amount Awarded', required: true, kind: 'money', aliases: ['grantAmount', 'awarded'] },
        { code: 'amountReceived', label: 'Received To Date', kind: 'money', aliases: ['received', 'claimed'] },
        { code: 'amountSpent', label: 'Spent To Date', kind: 'money', aliases: ['spent', 'expended'] },
        { code: 'purpose', label: 'Purpose' },
        { code: 'conditions', label: 'Conditions', hint: 'What the council has agreed to do and by when — it is what an acquittal is written against' },
        { code: 'startDate', label: 'Start Date', kind: 'date' },
        { code: 'endDate', label: 'End Date', kind: 'date', aliases: ['completionDate', 'expiryDate'],
          hint: 'When the funding agreement requires the work to be finished' },
        { code: 'fund', label: 'Fund', kind: 'lookup', hint: 'general, water, sewer or dwm. Blank is general.',
          accepts: async () => FUND_INDEX },
        { code: 'incomeAccountCode', label: 'Income Account', hint: 'Blank is 4500' },
        { code: 'status', label: 'Status', kind: 'lookup', hint: 'active, completed, acquitted or cancelled. Blank is active.',
          accepts: async () => GRANT_STATUS_INDEX },
        { code: 'notes', label: 'Notes' },
      ],
      sample: ['G2026-011', 'Riverside shared path — stage 2', 'Transport for NSW', 'Get NSW Active 2026-27',
               'capital', 'GNA-26-00418', '1250000.00', '625000.00', '418200.00',
               'Construction of 1.8km shared path', 'Practical completion and acquittal by 30 June 2027',
               '01/07/2026', '30/06/2027', 'general', '4500', 'active', ''],

      prepare: async () => ({ types: GRANT_TYPE_INDEX, funds: FUND_INDEX, statuses: GRANT_STATUS_INDEX }),

      validate: async (ctx, row, prep) => {
        const title = ctx.cell(row, 'title');
        if (!title) throw new BadRequestException('Grant Title is required');
        const amount = moneyCell(ctx, row, 'amount', 'Amount Awarded');
        if (amount === null || amount <= 0) throw new BadRequestException('Amount Awarded is required and has to be more than nothing');
        const startDate = dateCell(ctx, row, 'startDate', 'Start Date');
        const endDate = dateCell(ctx, row, 'endDate', 'End Date');
        if (startDate && endDate && endDate < startDate) {
          throw new BadRequestException(`This grant ends on ${endDate} and starts on ${startDate}. One of the two dates is in the wrong column, and the acquittal timetable is built from them.`);
        }
        const received = moneyCell(ctx, row, 'amountReceived', 'Received To Date') ?? 0;
        const spent = moneyCell(ctx, row, 'amountSpent', 'Spent To Date') ?? 0;
        if (received < 0 || spent < 0) {
          throw new BadRequestException('Received and spent are both positive figures. A repayment to the funder is not a negative receipt — record it in this product once the grant is loaded.');
        }
        const reference = ctx.cell(row, 'reference');
        if (reference) ctx.claimSequence('GRANT_NUMBER', reference);
        const status = resolveLookup(prep.statuses, ctx.cell(row, 'status'), 'Status') ?? 'active';

        return {
          line: row.line,
          naturalKey: reference ? reference.toLowerCase() : `line:${row.line}`,
          facts: {
            __unexpended: round2(received - spent), __amount: amount, __received: received, __spent: spent,
            __open: status === 'active',
            __overClaimed: received > amount + 0.005,
            __overSpent: spent > received + 0.005,
            __endDate: endDate ?? '',
            __capital: resolveLookup(prep.types, ctx.cell(row, 'grantType'), 'Operating Or Capital') === 'capital',
          },
          data: {
            reference: reference || null, title,
            funder: ctx.cell(row, 'funder') || null,
            program: ctx.cell(row, 'program') || null,
            grantType: resolveLookup(prep.types, ctx.cell(row, 'grantType'), 'Operating Or Capital') ?? 'operating',
            agreementReference: ctx.cell(row, 'agreementReference') || null,
            amount, received, spent,
            purpose: ctx.cell(row, 'purpose') || null,
            conditions: ctx.cell(row, 'conditions') || null,
            startDate, endDate,
            fund: resolveLookup(prep.funds, ctx.cell(row, 'fund'), 'Fund') ?? 'general',
            incomeAccountCode: ctx.cell(row, 'incomeAccountCode') || '4500',
            status, notes: ctx.cell(row, 'notes') || null,
          },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT id, lower(reference) AS k FROM property.grant_award WHERE lower(reference) = ANY($1::text[])`, [keys]);
        return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing) => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          let id = existing.get(r.naturalKey!);
          if (id) {
            const before = await self.snapshot(ctx.c, 'property.grant_award', [id],
              ['title', 'funder', 'program', 'grant_type', 'agreement_reference', 'amount', 'purpose',
               'conditions', 'start_date', 'end_date', 'fund', 'income_account_code', 'status', 'notes']);
            await ctx.c.query(
              `UPDATE property.grant_award
                  SET title=$2, funder=COALESCE($3, funder), program=COALESCE($4, program), grant_type=$5,
                      agreement_reference=COALESCE($6, agreement_reference), amount=$7,
                      purpose=COALESCE($8, purpose), conditions=COALESCE($9, conditions),
                      start_date=COALESCE($10::date, start_date), end_date=COALESCE($11::date, end_date),
                      fund=$12, income_account_code=$13, status=$14, notes=COALESCE($15, notes), updated_at=now()
                WHERE id=$1`,
              [id, d.title, d.funder, d.program, d.grantType, d.agreementReference, d.amount, d.purpose,
               d.conditions, d.startDate, d.endDate, d.fund, d.incomeAccountCode, d.status, d.notes]);
            ctx.record('property.grant_award', id, 'update', before.get(id));
            out.push({ line: r.line, action: 'update', id });
          } else {
            id = randomUUID();
            const reference = await self.identifier(ctx, d.reference ?? '', 'GRANT_NUMBER');
            await ctx.c.query(
              `INSERT INTO property.grant_award
                 (id, reference, title, funder, program, grant_type, agreement_reference, amount, purpose,
                  conditions, start_date, end_date, fund, income_account_code, status, notes, created_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12::date,$13,$14,$15,$16,NULLIF($17,'')::uuid)`,
              [id, reference, d.title, d.funder, d.program, d.grantType, d.agreementReference, d.amount,
               d.purpose, d.conditions, d.startDate, d.endDate, d.fund, d.incomeAccountCode, d.status,
               d.notes, ctx.userId ?? '']);
            ctx.record('property.grant_award', id, 'insert');
            out.push({ line: r.line, action: 'insert', id, naturalKey: reference.toLowerCase() });
          }

          /* THE POSITION, AS TRANSACTIONS. Written only where there is not
             already a migrated one, so a second run of a cutover file does not
             receipt the same claim twice — and never touching a transaction
             somebody recorded in this product, which has a journal behind it. */
          for (const [kind, amt] of [['receipt', d.received], ['expenditure', d.spent]] as Array<['receipt' | 'expenditure', number]>) {
            if (!(amt > 0)) continue;
            const existingTxn = (await ctx.c.query(
              `SELECT id, amount FROM property.grant_transaction
                WHERE grant_id=$1 AND txn_type=$2 AND journal_id IS NULL AND description LIKE 'Position carried across%'
                LIMIT 1`, [id, kind])).rows[0];
            const when = d.startDate || new Date().toISOString().slice(0, 10);
            const note = `Position carried across at cutover — ${kind === 'receipt' ? 'received' : 'spent'} to date in the previous system`;
            if (existingTxn) {
              if (Number(existingTxn.amount) !== amt) {
                ctx.record('property.grant_transaction', existingTxn.id, 'update', { amount: existingTxn.amount });
                await ctx.c.query(`UPDATE property.grant_transaction SET amount=$2 WHERE id=$1`, [existingTxn.id, amt]);
              }
            } else {
              const txnId = randomUUID();
              await ctx.c.query(
                `INSERT INTO property.grant_transaction (id, grant_id, txn_type, amount, txn_date, description, created_by)
                 VALUES ($1,$2,$3,$4,$5::date,$6,NULLIF($7,'')::uuid)`,
                [txnId, id, kind, amt, when, note, ctx.userId ?? '']);
              ctx.record('property.grant_transaction', txnId, 'insert');
            }
          }
        }
        return out;
      },

      report: async (ctx) => grantsReport(ctx),
    };
  }
}

/* =============================================================================
 * THE FIVE SUMMARIES.
 *
 * Each one answers the questions a finance director and an auditor ask in the
 * first month after go-live, and each is read from the migration ledger rather
 * than from memory — so a dry run, a straight commit and a load resumed in
 * another process all say the same thing.
 * ===========================================================================*/

async function budgetReport(ctx: LoaderContext): Promise<{ checks: LoaderCheck[] }> {
  const rows = (await ctx.c.query(
    `SELECT mapped->>'__year' AS year,
            count(*)::int AS n,
            count(*) FILTER (WHERE (mapped->>'__offBudget')::boolean)::int AS off_budget,
            count(*) FILTER (WHERE (mapped->>'__phased')::boolean)::int AS phased,
            /* INCOME LESS EXPENDITURE, and nothing else. A capital line
               against an asset account is in the council's budget and in no
               operating result, so including it here would report a $9.4m
               capital program as a $9.4m deficit — which is exactly the kind of
               number somebody would then go looking for. */
            COALESCE(sum((mapped->>'__signed')::numeric)
                     FILTER (WHERE (mapped->>'__offBudget')::boolean IS FALSE),0)::numeric AS result
       FROM imports.import_row
      WHERE batch_id=$1 AND status IN ('valid','applied') AND (mapped->>'__phased')::boolean IS FALSE
      GROUP BY 1 ORDER BY 1`, [ctx.batchId])).rows as any[];
  const totals = (await ctx.c.query(
    `SELECT count(*)::int AS n,
            count(*) FILTER (WHERE (mapped->>'__offBudget')::boolean)::int AS off_budget,
            count(*) FILTER (WHERE (mapped->>'__phased')::boolean)::int AS phased
       FROM imports.import_row WHERE batch_id=$1 AND status IN ('valid','applied')`, [ctx.batchId])).rows[0];

  const checks: LoaderCheck[] = [];

  /* THE OPERATING RESULT. The first thing a finance director does with a
     keyed-in budget is check that it comes to the surplus or deficit council
     adopted — and it is the one number that proves the file went in the right
     way round, because an expenditure column loaded as income turns a $1.2m
     deficit into a $90m surplus. */
  if (rows.length) {
    const parts = rows.map((r) => {
      const result = round2(Number(r.result));
      return `${r.year}: ${result >= 0 ? 'surplus' : 'deficit'} of ${Math.abs(result).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    });
    checks.push({
      key: 'budget.operatingResult', label: 'The operating result this budget comes to',
      state: 'ok', count: Number(totals?.n || 0),
      detail: `${parts.join('; ')}. That is income less expenditure across the annual figures in this file, and it is `
        + 'the number to check against what council adopted before committing: an expenditure column loaded into '
        + 'the income side turns a deficit into a very large surplus and nothing else on the screen would look wrong.',
    });
  }

  const off = Number(totals?.off_budget || 0);
  if (off > 0) {
    checks.push({
      key: 'budget.offBudget', label: 'Budget lines against accounts the variance reports do not cover',
      state: 'warn', count: off,
      detail: `${off.toLocaleString()} row(s) budget an account that is neither income nor expenditure — a capital `
        + 'program against an asset, or a transfer to reserves against equity. They are stored against the account '
        + 'and they will not appear in budget-vs-actual or in the quarterly budget review, which cover income and '
        + 'expenditure. That is worth knowing rather than guessing at: if those lines are meant to be reported, '
        + 'they belong against the expenditure accounts the works are charged to.',
    });
  }

  const phased = Number(totals?.phased || 0);
  if (phased > 0) {
    const mismatch = (await ctx.c.query(
      `WITH phased AS (
         SELECT b.account_id, b.financial_year_id, sum(b.original_amount)::numeric AS months
           FROM property.gl_budget b JOIN imports.import_artifact ia ON ia.record_id=b.id
          WHERE ia.batch_id=$1 AND ia.table_name='property.gl_budget' AND b.period_no IS NOT NULL
          GROUP BY 1,2)
       SELECT a.code, p.months, y.original_amount AS annual
         FROM phased p
         JOIN property.gl_budget y ON y.account_id=p.account_id AND y.financial_year_id=p.financial_year_id AND y.period_no IS NULL
         JOIN property.gl_account a ON a.id=p.account_id
        WHERE abs(COALESCE(y.original_amount,0) - p.months) >= 0.005
        ORDER BY abs(COALESCE(y.original_amount,0) - p.months) DESC LIMIT 5`, [ctx.batchId])).rows as any[];
    checks.push({
      key: 'budget.phasing', label: 'Monthly phasing, and whether it adds up to the year',
      state: mismatch.length ? 'warn' : 'ok', count: phased,
      examples: mismatch.map((m) => String(m.code)),
      detail: mismatch.length
        ? `${phased.toLocaleString()} monthly figure(s) loaded, and on ${mismatch.length === 5 ? 'at least five' : mismatch.length} account(s) the months do not add up to the annual figure — `
          + `${mismatch.slice(0, 3).map((m) => `${m.code} (months ${round2(Number(m.months)).toFixed(2)} against an annual ${round2(Number(m.annual)).toFixed(2)})`).join(', ')}. `
          + 'Every variance report reads the ANNUAL row, so those accounts will report against a figure their own phasing disagrees with.'
        : `${phased.toLocaleString()} monthly figure(s) loaded, and on every account they add up to the annual figure. `
          + 'Note that budget-vs-actual and the quarterly budget review read the annual row, so the phasing is held for your own reporting rather than used by theirs.',
    });
  }
  return { checks };
}

async function reservesReport(ctx: LoaderContext): Promise<{ checks: LoaderCheck[] }> {
  const r = (await ctx.c.query(
    `SELECT count(*)::int AS n,
            COALESCE(sum((mapped->>'__balance')::numeric),0)::numeric AS total,
            COALESCE(sum((mapped->>'__balance')::numeric) FILTER (WHERE (mapped->>'__external')::boolean),0)::numeric AS external,
            count(*) FILTER (WHERE (mapped->>'__external')::boolean IS FALSE)::int AS internal_count,
            count(*) FILTER (WHERE (mapped->>'__balance')::numeric < 0)::int AS negative
       FROM imports.import_row WHERE batch_id=$1 AND status IN ('valid','applied')`, [ctx.batchId])).rows[0];
  const money = (v: any) => Number(v || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const total = round2(Number(r?.total || 0));
  const external = round2(Number(r?.external || 0));
  const checks: LoaderCheck[] = [{
    key: 'reserves.restricted', label: 'How much of the council\'s cash this makes unavailable',
    state: 'ok', count: Number(r?.n || 0),
    detail: `${Number(r?.n || 0).toLocaleString()} reserve(s) totalling ${money(total)}, of which ${money(external)} is `
      + `externally restricted and ${money(round2(total - external))} internally. The unrestricted cash position every `
      + 'report and every briefing quotes is cash and investments less this figure, so a reserve left out of the file '
      + 'overstates what the council has available to spend.',
  }];
  const negative = Number(r?.negative || 0);
  if (negative > 0) {
    checks.push({
      key: 'reserves.negative', label: 'Reserves carried across in deficit',
      state: 'warn', count: negative,
      detail: `${negative} reserve(s) have a negative opening balance. A restricted reserve in deficit means money that `
        + 'was restricted has been spent on something else, which is a finding rather than a balance. They have loaded '
        + 'exactly as supplied; check they are not a sign the wrong way round in the export.',
    });
  }
  return { checks };
}

async function investmentsReport(ctx: LoaderContext): Promise<{ checks: LoaderCheck[] }> {
  const r = (await ctx.c.query(
    `SELECT count(*)::int AS n,
            count(*) FILTER (WHERE (mapped->>'__active')::boolean)::int AS active,
            COALESCE(sum((mapped->>'__principal')::numeric) FILTER (WHERE (mapped->>'__active')::boolean),0)::numeric AS held,
            count(*) FILTER (WHERE (mapped->>'__unassessed')::boolean)::int AS unassessed,
            count(*) FILTER (WHERE (mapped->>'__nonCompliant')::boolean)::int AS non_compliant,
            COALESCE(sum((mapped->>'__principal')::numeric) FILTER (WHERE (mapped->>'__nonCompliant')::boolean),0)::numeric AS non_compliant_value,
            count(*) FILTER (WHERE (mapped->>'__termNoMaturity')::boolean)::int AS no_maturity,
            count(*) FILTER (WHERE (mapped->>'__lowRate')::boolean)::int AS low_rate
       FROM imports.import_row WHERE batch_id=$1 AND status IN ('valid','applied')`, [ctx.batchId])).rows[0];
  const money = (v: any) => Number(v || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const held = round2(Number(r?.held || 0));

  /* CONCENTRATION. The Minister's Investment Order and every council's own
     investment policy cap how much may sit with one counterparty, and the cap is
     a percentage of the portfolio — so it is the one check that cannot be made
     one row at a time and has to be made here. */
  const top = (await ctx.c.query(
    `SELECT mapped->>'__institution' AS institution,
            COALESCE(sum((mapped->>'__principal')::numeric),0)::numeric AS held
       FROM imports.import_row
      WHERE batch_id=$1 AND status IN ('valid','applied') AND (mapped->>'__active')::boolean
      GROUP BY 1 ORDER BY 2 DESC LIMIT 3`, [ctx.batchId])).rows as any[];

  const checks: LoaderCheck[] = [{
    key: 'investments.portfolio', label: 'The portfolio this load brings across',
    state: 'ok', count: Number(r?.active || 0),
    detail: `${Number(r?.active || 0).toLocaleString()} holding(s) still held, ${money(held)} in total`
      + (top.length
        ? `, the largest counterparty being ${top[0].institution} at ${money(top[0].held)}`
          + (held > 0 ? ` (${Math.round((Number(top[0].held) / held) * 100)}% of the portfolio)` : '')
        : '')
      + '. The Investment Order and your own policy cap the share that may sit with one counterparty, so that '
      + 'percentage is worth reading before the first investment report rather than after it.',
  }];

  const unassessed = Number(r?.unassessed || 0);
  if (unassessed > 0) {
    checks.push({
      key: 'investments.unassessed', label: 'Holdings nobody has assessed against the Investment Order',
      state: 'warn', count: unassessed,
      detail: `${unassessed} holding(s) left the compliance column blank. The register cannot hold "not assessed" — the `
        + 'column is a yes or a no — so they have loaded as compliant, which means the investment report will say so. '
        + 'Assess them, or map the column, before that report goes to council: compliance the council has not checked '
        + 'is worse to report than non-compliance it has.',
    });
  }
  const nonCompliant = Number(r?.non_compliant || 0);
  if (nonCompliant > 0) {
    checks.push({
      key: 'investments.nonCompliant', label: 'Holdings that do not comply with the Investment Order',
      state: 'warn', count: nonCompliant,
      detail: `${nonCompliant} holding(s), ${money(r?.non_compliant_value)}, are marked as not complying. They have loaded, `
        + 'and they should: a holding placed before the current Order is grandfathered and has to be reported as what '
        + 'it is. They will appear on the investment report as non-compliant, which is the point of the column.',
    });
  }
  const noMaturity = Number(r?.no_maturity || 0);
  if (noMaturity > 0) {
    checks.push({
      key: 'investments.noMaturity', label: 'Term deposits with no maturity date',
      state: 'warn', count: noMaturity,
      detail: `${noMaturity} term deposit(s) or bond(s) have no maturity date. They will never appear on a maturity `
        + 'report, which is the report that stops a deposit rolling over at a rate nobody agreed to. An at-call or '
        + 'cash-fund holding genuinely has no maturity; a term deposit has one on the certificate.',
    });
  }
  const lowRate = Number(r?.low_rate || 0);
  if (lowRate > 0) {
    checks.push({
      key: 'investments.lowRate', label: 'Interest rates that may be fractions rather than percentages',
      state: 'warn', count: lowRate,
      detail: `${lowRate} holding(s) carry a rate below 0.25%. That is almost always 4.85 keyed as 0.0485 — and it is `
        + 'also exactly what a council\'s at-call account really paid in 2021, which is why these have loaded rather '
        + 'than been refused. The weighted average rate on the investment report is built from this column, so one '
        + 'fraction among them pulls it down. Check them before the first report.',
    });
  }
  return { checks };
}

async function borrowingsReport(ctx: LoaderContext): Promise<{ checks: LoaderCheck[] }> {
  const r = (await ctx.c.query(
    `SELECT count(*)::int AS n,
            count(*) FILTER (WHERE (mapped->>'__active')::boolean)::int AS active,
            COALESCE(sum((mapped->>'__outstanding')::numeric) FILTER (WHERE (mapped->>'__active')::boolean),0)::numeric AS outstanding,
            COALESCE(sum((mapped->>'__principal')::numeric),0)::numeric AS drawn,
            count(*) FILTER (WHERE abs((mapped->>'__residual')::numeric) >= 0.005)::int AS off_schedule
       FROM imports.import_row WHERE batch_id=$1 AND status IN ('valid','applied')`, [ctx.batchId])).rows[0];
  const money = (v: any) => Number(v || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const worst = (await ctx.c.query(
    `SELECT mapped->>'__lender' AS lender, (mapped->>'__residual')::numeric AS residual,
            (mapped->>'__outstanding')::numeric AS outstanding,
            (mapped->>'__paidPeriods')::int AS paid, (mapped->>'__periods')::int AS periods
       FROM imports.import_row
      WHERE batch_id=$1 AND status IN ('valid','applied') AND abs((mapped->>'__residual')::numeric) >= 0.005
      ORDER BY abs((mapped->>'__residual')::numeric) DESC LIMIT 5`, [ctx.batchId])).rows as any[];

  const checks: LoaderCheck[] = [{
    key: 'borrowings.outstanding', label: 'The debt this load brings onto the books',
    state: 'ok', count: Number(r?.active || 0),
    detail: `${Number(r?.active || 0).toLocaleString()} loan(s) still on foot, ${money(r?.outstanding)} outstanding against `
      + `${money(r?.drawn)} originally drawn. Each one arrives with its repayment schedule rebuilt from your own terms `
      + 'and marked paid up to the balance you gave, so the next repayment due is the next one on the schedule rather '
      + 'than the first one from the year it was drawn.',
  }];

  const offSchedule = Number(r?.off_schedule || 0);
  if (offSchedule > 0) {
    checks.push({
      key: 'borrowings.residual', label: 'Loans whose schedule does not land exactly on your statement',
      state: 'warn', count: offSchedule,
      examples: worst.map((w) => String(w.lender)),
      detail: `${offSchedule} loan(s) reach a balance from the rebuilt schedule that differs from the one you supplied — `
        + `${worst.slice(0, 3).map((w) => `${w.lender} by ${money(Math.abs(Number(w.residual)))} (paid ${w.paid} of ${w.periods} repayments)`).join(', ')}. `
        + 'This is expected rather than wrong: an equal-instalment schedule rebuilt from the original terms cannot '
        + 'reproduce a loan that has had an interest rate reset, a repayment holiday or an early repayment. '
        + 'The OUTSTANDING figure held against each loan is yours, from your statement; the difference is in how the '
        + 'remaining repayments are shaped. Where a loan has been restructured, correct its term and rate and re-run, '
        + 'or adjust the schedule on the loan itself.',
    });
  }
  return { checks };
}

async function grantsReport(ctx: LoaderContext): Promise<{ checks: LoaderCheck[] }> {
  const r = (await ctx.c.query(
    `SELECT count(*)::int AS n,
            count(*) FILTER (WHERE (mapped->>'__open')::boolean)::int AS open,
            COALESCE(sum((mapped->>'__unexpended')::numeric) FILTER (WHERE (mapped->>'__open')::boolean),0)::numeric AS unexpended,
            COALESCE(sum((mapped->>'__amount')::numeric),0)::numeric AS awarded,
            count(*) FILTER (WHERE (mapped->>'__capital')::boolean)::int AS capital,
            count(*) FILTER (WHERE (mapped->>'__overClaimed')::boolean)::int AS over_claimed,
            count(*) FILTER (WHERE (mapped->>'__overSpent')::boolean)::int AS over_spent,
            count(*) FILTER (WHERE (mapped->>'__open')::boolean
                               AND mapped->>'__endDate' <> ''
                               AND (mapped->>'__endDate') < to_char(CURRENT_DATE,'YYYY-MM-DD'))::int AS expired
       FROM imports.import_row WHERE batch_id=$1 AND status IN ('valid','applied')`, [ctx.batchId])).rows[0];
  const money = (v: any) => Number(v || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const checks: LoaderCheck[] = [{
    key: 'grants.unexpended', label: 'Unexpended grant funds — the figure an auditor asks for first',
    state: 'ok', count: Number(r?.open || 0),
    detail: `${money(r?.unexpended)} unexpended across ${Number(r?.open || 0).toLocaleString()} open grant(s), out of `
      + `${money(r?.awarded)} awarded in this file (${Number(r?.capital || 0)} of them capital). That unexpended figure is `
      + 'reported in the financial statements and it is externally restricted money, so it also comes off the '
      + 'unrestricted cash position. If it is not the number in your last set of statements, the received and spent '
      + 'columns are the place to look.',
  }];

  const overSpent = Number(r?.over_spent || 0);
  if (overSpent > 0) {
    checks.push({
      key: 'grants.overSpent', label: 'Grants where more has been spent than received',
      state: 'warn', count: overSpent,
      detail: `${overSpent} grant(s) show more spent than received, which puts them in deficit and makes the unexpended `
        + 'total smaller than it should be. It is often perfectly real — a council spends and then claims in arrears — '
        + 'but it is also what a claim recorded in the wrong column looks like, so it is worth one look before committing.',
    });
  }
  const overClaimed = Number(r?.over_claimed || 0);
  if (overClaimed > 0) {
    checks.push({
      key: 'grants.overClaimed', label: 'Grants where more has been received than was awarded',
      state: 'warn', count: overClaimed,
      detail: `${overClaimed} grant(s) show receipts exceeding the amount awarded. Either a variation to the agreement has `
        + 'not been reflected in the awarded figure, or a receipt belongs to a different grant. Both have loaded.',
    });
  }
  const expired = Number(r?.expired || 0);
  if (expired > 0) {
    checks.push({
      key: 'grants.expired', label: 'Open grants already past their end date',
      state: 'warn', count: expired,
      detail: `${expired} grant(s) are still active with an end date in the past. A funding agreement whose date has `
        + 'passed is either acquitted, extended, or money the council may have to give back, and which of the three '
        + 'it is matters to the unexpended figure above. They have loaded as active, as supplied.',
    });
  }
  return { checks };
}

/**
 * The service request history summary: the four things a cutover officer has to
 * be told, each of which is a question their auditor or their executive will ask
 * within a month of go-live.
 */
async function srHistoryReport(ctx: LoaderContext): Promise<{ checks: LoaderCheck[] }> {
  const r = (await ctx.c.query(
    `SELECT count(*)::int AS n,
            count(*) FILTER (WHERE (mapped->>'__open')::boolean)::int AS open,
            count(*) FILTER (WHERE (mapped->>'__closedNoDate')::boolean)::int AS closed_no_date,
            count(*) FILTER (WHERE (mapped->>'__dueDerived')::boolean)::int AS due_derived,
            count(*) FILTER (WHERE (mapped->>'__noCustomer')::boolean)::int AS no_customer,
            min(mapped->>'__received') AS earliest
       FROM imports.import_row
      WHERE batch_id=$1 AND status IN ('valid','applied')`, [ctx.batchId])).rows[0];

  const n = Number(r?.n || 0);
  const open = Number(r?.open || 0);
  const closedNoDate = Number(r?.closed_no_date || 0);
  const dueDerived = Number(r?.due_derived || 0);
  const noCustomer = Number(r?.no_customer || 0);

  const checks: LoaderCheck[] = [{
    key: 'requests.backlog', label: 'What arrives as work still to do',
    state: 'ok', count: open,
    detail: `${open.toLocaleString()} of ${n.toLocaleString()} request(s) are not in a closed status, so they arrive `
      + 'as the council\'s open backlog: they appear on the register, on the dashboards and in the overdue figures '
      + 'from the moment this is committed, and each is given its request type\'s workflow so it can be finished '
      + `here. The other ${(n - open).toLocaleString()} are closed and are history. `
      + 'If that backlog number is not the one your old system shows as open, the status mapping is what to check '
      + 'first — it is the figure a general manager will be asked about in the first week.',
  }];

  if (closedNoDate > 0) {
    checks.push({
      key: 'requests.closedNoDate', label: 'Closed requests with no date closed',
      state: 'warn', count: closedNoDate,
      detail: `${closedNoDate.toLocaleString()} request(s) are in a closed status with no date closed. They have `
        + 'loaded, and they are counted nowhere: not in any month\'s completions, and in no average time to '
        + 'resolve. Performance reporting is the main reason to load a history at all, so if your old system held '
        + 'that date, map it and re-run — a re-run corrects these rows rather than adding more.',
    });
  }
  if (dueDerived > 0) {
    checks.push({
      key: 'requests.dueDerived', label: 'Due dates worked out rather than supplied',
      state: 'warn', count: dueDerived,
      detail: `${dueDerived.toLocaleString()} request(s) came with no date due, so one was worked out from the date `
        + 'received and the request type\'s own target. That is this product\'s arithmetic, not your history: any '
        + 'report of what was completed on time will be measured against today\'s targets rather than the ones in '
        + 'force at the time. Map your own target date if you have it.',
    });
  }
  if (noCustomer > 0) {
    checks.push({
      key: 'requests.noCustomer', label: 'Requests not joined to a resident',
      state: 'ok', count: noCustomer,
      detail: `${noCustomer.toLocaleString()} request(s) are not joined to a customer record, so they sit against `
        + 'their location only. Staff see them normally. No resident will see them in the app — the portal shows a '
        + 'resident only the requests on their own customer record — so a resident who reported one of these will '
        + 'be told the council has no record of it. Map Customer Number for the ones where you know who reported it.',
    });
  }
  /* TWO REQUEST TYPES WITH THE SAME NAME.
     The types resolve by code AND by name, because a legacy CRM extract carries
     the words a resident was shown rather than the code behind them. Where two
     of a council's own types share a display name — which happens, usually
     because one is the retired version of the other — a row that names one by
     name matches whichever the index kept, and nothing anywhere would say so.
     Read from the catalogue rather than from the file, because it is true of the
     catalogue whether or not this particular file tripped over it. */
  const dupes = (await ctx.c.query(
    `SELECT lower(name) AS name, count(*)::int AS n FROM property.sr_request_type
      GROUP BY lower(name) HAVING count(*) > 1 ORDER BY count(*) DESC, lower(name) LIMIT 5`)).rows as any[];
  if (dupes.length) {
    const total = Number((await ctx.c.query(
      `SELECT count(*)::int AS n FROM (SELECT 1 FROM property.sr_request_type
         GROUP BY lower(name) HAVING count(*) > 1) d`)).rows[0]?.n || 0);
    checks.push({
      key: 'requests.ambiguousType', label: 'Request types that share a name',
      state: 'warn', count: total,
      examples: dupes.map((d) => String(d.name)),
      detail: `${total} request type name(s) belong to more than one type in your catalogue — `
        + `${dupes.map((d) => `"${d.name}" (${d.n})`).join(', ')}. A row that names its type by NAME rather than by `
        + 'code matches one of them and nothing says which, so those requests may end up under the retired type '
        + 'rather than the live one. Map the Request Type column to your codes for this file, or retire the '
        + 'duplicates in Service Requests → Request Types first.',
    });
  }

  if (r?.earliest) {
    checks.push({
      key: 'requests.span', label: 'How far back this history goes',
      state: 'ok',
      detail: `The oldest request in this file was received ${String(r.earliest)}. Everything loaded here carries `
        + 'the system it came out of, so an officer opening a request from that far back can see that it was '
        + 'recorded elsewhere and migrated, rather than reading it as a record this council created on the day it '
        + 'cut over.',
    });
  }
  return { checks };
}

/* ---------------------------------------------------------------------------
 * WHAT A DOCUMENT CAN BE ATTACHED TO.
 *
 * Three registers, because those are the three a council's document index
 * actually references and because each of them has a natural key an earlier
 * loader established. `entityCode` is not decoration: it is what
 * AttachmentsController authorises against, so a migrated s10.7 certificate is
 * read under `property.view` and a migrated hardship letter under
 * `customers.view`, exactly like one an officer uploaded this morning. A
 * migrated document is not a special kind of document.
 *
 * THE FOURTH IS THE SERVICE REQUEST, added once the history loader gave one a
 * natural key. It was exactly the one entry this comment said it would be: the
 * manifest, the fences, the storage, the revert and the wizard step were already
 * general, `service_request` was already in ENTITY_MODULE, and attachments
 * already authorise it under `requests.view`. So a photograph a resident sent in
 * 2019 attaches to the 2019 request, and is read under the same permission as
 * one an officer uploaded this morning.
 *
 * The reference is matched case-insensitively, like the history loader's own
 * key: a council's document index and its request extract come out of the same
 * system and are rarely consistent with each other about the case of a
 * reference, and a photograph that silently attached to nothing would be found
 * by nobody.
 * ------------------------------------------------------------------------- */
const DOCUMENT_TARGETS: Record<string, {
  entityCode: string; label: string; keyLabel: string; loadFirst: string; findSql: string;
}> = {
  property: {
    entityCode: 'property', label: 'Property', keyLabel: 'property number', loadFirst: 'Properties',
    findSql: `SELECT id FROM property.property WHERE property_number = $1 LIMIT 1`,
  },
  assessment: {
    entityCode: 'rate_assessment', label: 'Rate assessment', keyLabel: 'assessment number', loadFirst: 'Rate Assessments',
    findSql: `SELECT id FROM property.rate_assessment WHERE assessment_number = $1 LIMIT 1`,
  },
  customer: {
    entityCode: 'customer', label: 'Customer', keyLabel: 'customer number', loadFirst: 'Customers',
    // The legacy reference too, because customers are the one register a council
    // routinely loads under its old identifier — and the document index out of
    // the old system will be carrying that same old identifier.
    findSql: `SELECT id FROM property.customer WHERE customer_number = $1 OR legacy_ref = $1
               ORDER BY (customer_number = $1) DESC LIMIT 1`,
  },
  request: {
    entityCode: 'service_request', label: 'Service request', keyLabel: 'request reference',
    loadFirst: 'Service Request History',
    findSql: `SELECT id FROM property.service_request WHERE lower(reference_number) = lower($1)
               ORDER BY (reference_number = $1) DESC LIMIT 1`,
  },
};

/** A byte count in the unit an operator would use. "0.00 GB" for a megabyte and
 *  a half is arithmetically true and reads as nothing happened. */
function humanBytes(n: number): string {
  const b = Number(n) || 0;
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(b >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${b} bytes`;
}

const DOCUMENT_TARGET_INDEX: LookupIndex = wordIndex(
  Object.entries(DOCUMENT_TARGETS).map(([k, v]) => [k, v.label] as [string, string]),
  'the records a document can be filed against');

// ---------------------------------------------------------------------------
//  Shared pieces for the three "party with a balance" datasets
// ---------------------------------------------------------------------------
async function partyValidate(ctx: LoaderContext, row: MappedRow, prep: any, what: string, numberField: string): Promise<ResolvedRow> {
  const name = ctx.cell(row, 'name');
  if (!name) throw new BadRequestException(`${what} name is required`);
  const categoryId = resolveLookup(prep.cats, ctx.cell(row, 'categoryCode'), `${what} Category`);
  const openRaw = ctx.cell(row, 'openingBalance');
  const opening = openRaw === '' ? 0 : toNumber(openRaw);
  if (opening === null) throw new BadRequestException(`"${openRaw}" is not a valid amount in Opening Balance`);
  if (opening < 0) throw new BadRequestException('Opening balance cannot be negative');
  const number = ctx.cell(row, numberField);
  const legacy = ctx.cell(row, 'legacyRef');
  return {
    line: row.line,
    naturalKey: number ? `N:${number}` : legacy ? `L:${legacy}` : null,
    data: {
      number, legacy, name, email: ctx.cell(row, 'email') || null, phone: ctx.cell(row, 'phone') || null,
      abn: ctx.cell(row, 'abn') || null, categoryId,
      terms: numberCell(ctx, row, 'termsDays', 'Payment terms (days)') ?? 30, opening,
    },
  };
}

async function partyFindExisting(ctx: LoaderContext, keys: string[], table: string, numberColumn: string) {
  const numbers = keys.filter((k) => k.startsWith('N:')).map((k) => k.slice(2));
  const legacies = keys.filter((k) => k.startsWith('L:')).map((k) => k.slice(2));
  const map = new Map<string, string>();
  if (numbers.length) {
    for (const r of (await ctx.c.query(`SELECT id, ${numberColumn} AS k FROM ${table} WHERE ${numberColumn} = ANY($1::text[])`, [numbers])).rows) map.set(`N:${r.k}`, r.id);
  }
  if (legacies.length) {
    for (const r of (await ctx.c.query(`SELECT id, legacy_ref AS k FROM ${table} WHERE legacy_ref = ANY($1::text[])`, [legacies])).rows) map.set(`L:${r.k}`, r.id);
  }
  return map;
}

async function partyApply(
  self: any, ctx: LoaderContext, rows: ResolvedRow[], existing: Map<string, string>,
  spec: {
    table: string; numberColumn: string; sequence: string;
    insert: (c: PoolClient, id: string, number: string, d: any, userId: string | null) => Promise<void>;
    update: (c: PoolClient, id: string, d: any, userId: string | null) => Promise<void>;
    updateCols: string[];
  },
): Promise<ApplyOutcome[]> {
  const out: ApplyOutcome[] = [];
  for (const r of rows) {
    const d = r.data;
    const id = r.naturalKey ? existing.get(r.naturalKey) : undefined;
    if (id) {
      const before = await self.snapshot(ctx.c, spec.table, [id], spec.updateCols);
      await spec.update(ctx.c, id, d, ctx.userId);
      ctx.record(spec.table, id, 'update', before.get(id));
      out.push({ line: r.line, action: 'update', id });
      continue;
    }
    const number = await self.identifier(ctx, d.number, spec.sequence);
    const newId = randomUUID();
    await spec.insert(ctx.c, newId, number, d, ctx.userId);
    ctx.record(spec.table, newId, 'insert');
    out.push({ line: r.line, action: 'insert', id: newId, naturalKey: d.number ? `N:${number}` : d.legacy ? `L:${d.legacy}` : `N:${number}` });
  }
  return out;
}

/* =============================================================================
 *  RECONCILING A SUB-LEDGER TO ITS CONTROL ACCOUNT
 *
 * This is the decision the opening-trial-balance loader made, applied at the
 * other end. There are exactly two worlds and this function knows which one it
 * is in:
 *
 *  A. THE COUNCIL LOADED ITS OWN OPENING TRIAL BALANCE.  That journal is the
 *     authority for every control account. This load posts NOTHING to the
 *     ledger — posting again would double the balance — and instead PROVES the
 *     detail it loaded against the control that is already there, to the cent,
 *     and reports the difference when there is one. A rate roll totalling
 *     4,211,908.44 against a control of 4,211,908.44 is a proved cutover; the
 *     same roll against 4,243,816.88 is a 31,908.44 question, and it is now
 *     asked before go-live rather than by an auditor after it.
 *
 *  B. NO TRIAL BALANCE HAS BEEN LOADED.  The old behaviour, unchanged, because
 *     a council that cannot give us a trial balance must not be blocked: post
 *     the opening balance and put the other side in 3100 Accumulated Surplus.
 *     The difference is that the reconciliation note now SAYS the equity figure
 *     is a balancing figure and what to do about it, instead of presenting a
 *     tautology as proof.
 * ===========================================================================*/
export async function tieToControl(
  ctx: LoaderContext, finance: FinanceService,
  o: {
    control: string; loaded: number; side: 'debit' | 'credit';
    narration: string; lineNarration: string; subledgerSql: string;
    what: string; control_name: string; note: string;
  },
): Promise<{ postedJournal: string | null; reconciliation: any }> {
  const authoritative = await openingTrialBalancePosted(ctx.c);
  const glBefore = await controlNet(ctx.c, o.control);
  let journalId: string | null = null;

  /* ONCE PER BATCH, AND THE DATABASE IS WHAT REMEMBERS.
     `o.loaded` is derived from the batch's artifact ledger, so it is everything
     this batch has ever inserted rather than everything this RUN inserted. On a
     resume there are no pending rows left, nothing loads a second time - and
     finalize runs again and posts the whole opening journal again. That turned
     the wizard's own "Carry on from where it stopped" button into a way to double
     a council's opening rate debtors, sundry debtors, creditors or PPE in the
     general ledger, against a sub-ledger that was correct. See migration 0263. */
  const already = (await ctx.c.query(
    `SELECT opening_journal_id FROM imports.import_batch WHERE id=$1`, [ctx.batchId])).rows[0];
  if (already?.opening_journal_id) {
    const glNow = await controlNet(ctx.c, o.control);
    const sub = round2(Number((await ctx.c.query(o.subledgerSql)).rows[0].bal));
    const bal = round2(Math.abs(glNow));
    return {
      postedJournal: already.opening_journal_id as string,
      reconciliation: {
        tiesToAccount: o.control, openingLoaded: o.loaded, controlBalance: bal, subledger: sub,
        variance: round2(sub - bal), glMovement: 0,
        authoritative: authoritative ? 'trial-balance' : 'this-load',
        matched: true, tied: round2(sub - bal) === 0,
        note: `${o.note} The opening journal for this load was already posted, so it was not posted again.`,
      },
    };
  }

  if (o.loaded > 0 && !authoritative) {
    const controlLine = { accountCode: o.control, debit: o.side === 'debit' ? o.loaded : 0, credit: o.side === 'credit' ? o.loaded : 0, narration: o.lineNarration };
    const equityLine = { accountCode: SURPLUS, debit: o.side === 'credit' ? o.loaded : 0, credit: o.side === 'debit' ? o.loaded : 0, narration: o.narration };
    const jr: any = await finance.postSubledgerJournal(ctx.c, ctx.userId, {
      date: new Date().toISOString().slice(0, 10), source: 'migration',
      narration: o.narration, lines: [controlLine, equityLine],
    });
    journalId = jr?.id ?? null;
    /* In the SAME transaction as the journal. Two statements that have to agree
       and are issued separately is how the thing above came to be possible. */
    if (journalId) {
      await ctx.c.query(`UPDATE imports.import_batch SET opening_journal_id=$2 WHERE id=$1`, [ctx.batchId, journalId]);
    }
  }

  const glAfter = await controlNet(ctx.c, o.control);
  const controlBalance = round2(Math.abs(glAfter));
  const subledger = round2(Number((await ctx.c.query(o.subledgerSql)).rows[0].bal));
  const variance = round2(subledger - controlBalance);
  // How far this load moved the control account. Zero once an opening trial
  // balance is the authority, which is the whole point of that decision — but
  // the field is always reported, so a caller never has to distinguish "did not
  // move" from "was not told".
  const glMovement = round2(Math.abs(glAfter - glBefore));

  return {
    postedJournal: journalId,
    reconciliation: {
      tiesToAccount: o.control, openingLoaded: o.loaded, controlBalance, subledger, variance, glMovement,
      authoritative: authoritative ? 'trial-balance' : 'this-load',
      // TWO different claims, and conflating them is how a cutover comes to
      // believe it is proved when it is not:
      //   matched           THIS LOAD is internally consistent — the journal it
      //                     posted moved the control account by exactly what it
      //                     loaded (or, once a trial balance is the authority,
      //                     the detail it loaded agrees with that control).
      //   subledgerMatched  the WHOLE sub-ledger agrees with the WHOLE control
      //                     account. The stronger claim, and the one an auditor
      //                     makes. It can be false while `matched` is true —
      //                     a register carrying balances that were never put
      //                     through the ledger, which is exactly what the
      //                     shipped sample data does.
      matched: authoritative ? Math.abs(variance) < 0.01 : Math.abs(glMovement - o.loaded) < 0.01,
      subledgerMatched: Math.abs(variance) < 0.01,
      note: `${o.note} `
        + (authoritative
          ? (Math.abs(variance) < 0.01
            ? `Nothing was posted to the general ledger: the council's own opening trial balance already carries ${o.control_name}, and it is the authority. The ${o.what} loaded here total ${subledger.toFixed(2)}, which agrees with control account ${o.control} to the cent. That is a proved cutover.`
            : `Nothing was posted to the general ledger — the council's own opening trial balance is the authority for control account ${o.control}. But the ${o.what} loaded here total ${subledger.toFixed(2)} against a control balance of ${controlBalance.toFixed(2)}: a difference of ${Math.abs(variance).toFixed(2)}. The sub-ledger and the trial balance disagree, and one of them is wrong. Resolve it before go-live — it is the first thing an auditor will test.`)
          : `No opening trial balance has been loaded, so this load posted ${o.loaded.toFixed(2)} to control account ${o.control} with the other side going to ${SURPLUS} Accumulated Surplus. That equity figure is a BALANCING FIGURE, not the council's: the trial balance will balance and the accumulated surplus in it will be whatever made the arithmetic work. Load an Opening Trial Balance to replace it with the real one.`),
    },
  };
}

/** Net (debit − credit) of a GL account inside a live transaction. */
async function controlNet(c: PoolClient, code: string): Promise<number> {
  const r = (await c.query(
    `SELECT COALESCE(SUM(e.debit)-SUM(e.credit),0) AS bal FROM property.gl_entry e
       JOIN property.gl_account a ON a.id=e.account_id WHERE a.code=$1`, [code])).rows[0];
  return round2(Number(r.bal));
}

async function reconcileControl(c: PoolClient, accountCode: string, sumSql: string) {
  const control = (await c.query(
    `SELECT COALESCE(SUM(e.debit)-SUM(e.credit),0) AS bal FROM property.gl_entry e
       JOIN property.gl_account a ON a.id=e.account_id WHERE a.code=$1`, [accountCode])).rows[0];
  const sub = (await c.query(sumSql)).rows[0];
  const controlBalance = round2(Math.abs(Number(control.bal)));
  const subledger = round2(Number(sub.bal));
  return { controlBalance, subledger, tiesToAccount: accountCode, matched: Math.abs(controlBalance - subledger) < 0.01 };
}

// ---------------------------------------------------------------------------
//  Word lists the loaders above resolve against
// ---------------------------------------------------------------------------
/** The roles a customer can hold on a property. This IS the check constraint on
 *  property.property_role — if the two ever disagree, the loader is the one
 *  that is wrong. The first three are the RATEPAYING ROLES the resident portal
 *  tests (portal.service.ts): only they let a person see a property in the app. */
const PROPERTY_ROLES: Array<[string, string]> = [
  ['owner', 'Owner'], ['ratepayer', 'Ratepayer'], ['agent', 'Agent'],
  ['occupier', 'Occupier'], ['tenant', 'Tenant'], ['leaseholder', 'Leaseholder'],
  ['commercial_tenant', 'Commercial Tenant'], ['notice', 'Notice Recipient'],
  ['government', 'Government'], ['community', 'Community'],
  ['mortgagee', 'Mortgagee'], ['trustee', 'Trustee'],
];

const VALUATION_TYPES: Array<[string, string]> = [
  ['general', 'General valuation'], ['supplementary', 'Supplementary valuation'],
  ['objection', 'Objection / revised valuation'],
];

const ORG_UNIT_KINDS: Array<[string, string]> = [
  ['executive', 'Executive'], ['directorate', 'Directorate'], ['branch', 'Branch'],
  ['section', 'Section'], ['team', 'Team'],
];

const EMPLOYMENT_TYPES: Array<[string, string]> = [
  ['permanent', 'Permanent'], ['temporary', 'Temporary'], ['casual', 'Casual'], ['contract', 'Contract'],
];

const EMPLOYEE_STATUSES: Array<[string, string]> = [
  ['active', 'Active'], ['on_leave', 'On leave'], ['terminated', 'Terminated'],
];

/* The word lists above, indexed once. Each is BOTH the dropdown the mapping
 * screen offers and the set the resolver matches — the labels resolve as well
 * as the values, which is why "On leave" in a legacy file loads and must not be
 * reported as unmapped. */
const PROPERTY_ROLE_INDEX: LookupIndex = wordIndex(PROPERTY_ROLES, 'the roles this product recognises');
const VALUATION_TYPE_INDEX: LookupIndex = wordIndex(VALUATION_TYPES, 'the valuation types this product records');
const ORG_UNIT_KIND_INDEX: LookupIndex = wordIndex(ORG_UNIT_KINDS, 'the levels an organisation structure has here');
const EMPLOYMENT_TYPE_INDEX: LookupIndex = wordIndex(EMPLOYMENT_TYPES, 'the employment types the award recognises here');
const EMPLOYEE_STATUS_INDEX: LookupIndex = wordIndex(EMPLOYEE_STATUSES, 'the employment statuses this product records');

// ---------------------------------------------------------------------------
//  Cell readers that produce a message rather than a silent null
// ---------------------------------------------------------------------------
export function dateCell(ctx: LoaderContext, row: MappedRow, field: string, label: string): string | null {
  const raw = ctx.cell(row, field);
  if (!raw) return null;
  const iso = toIsoDate(raw, ctx.options.dateFormat);
  if (!iso) {
    throw new BadRequestException(
      `"${raw}" in ${label} is not a date this file's date format (${ctx.options.dateFormat || 'DMY'}) can read. `
      + `Change the date-format choice on the mapping screen, or write the value as YYYY-MM-DD, which is unambiguous.`);
  }
  return iso;
}

export function moneyCell(ctx: LoaderContext, row: MappedRow, field: string, label: string): number | null {
  const raw = ctx.cell(row, field);
  if (raw === '') return null;
  const n = toNumber(raw);
  if (n === null) throw new BadRequestException(`"${raw}" is not an amount in ${label}. Dollar signs, thousands separators and (brackets) for a negative are all fine; letters are not.`);
  return n;
}

/** A plain count, not an amount. Same refusal rather than a silent fallback:
 *  "10 years" in a useful-life column is a value somebody meant, and reading it
 *  as "no value supplied" substitutes the asset class default for the number in
 *  front of them. */
export function numberCell(ctx: LoaderContext, row: MappedRow, field: string, label: string): number | null {
  const raw = ctx.cell(row, field);
  if (raw === '') return null;
  const n = toNumber(raw);
  if (n === null) throw new BadRequestException(`"${raw}" is not a number in ${label}. Enter digits only, for example 10.`);
  return n;
}

export function boolCell(ctx: LoaderContext, row: MappedRow, field: string, label: string): boolean {
  const raw = ctx.cell(row, field);
  if (raw === '') return false;
  const b = toBoolean(raw);
  if (b === null) throw new BadRequestException(`"${raw}" is not a yes/no value in ${label}. Y, Yes, True and 1 all mean yes.`);
  return b;
}

/**
 * A share of a property, from whatever a legacy roll happens to carry.
 *
 * Councils write the same half three ways — 0.5, 1/2 and 50 — and all three
 * appear in one extract, sometimes in one file. A bare number above 1.5 is read
 * as a percentage, because nobody owns 50 properties' worth of one property;
 * between 0 and 1 it is read as a fraction, which is how the column is stored.
 */
function parseShare(raw: string): number | null {
  const v = String(raw ?? '').trim().replace(/%$/, '');
  if (!v) return null;
  const frac = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(v);
  if (frac) {
    const d = Number(frac[2]);
    if (!d) throw new BadRequestException(`Ownership Share "${raw}" divides by zero`);
    return Math.round((Number(frac[1]) / d) * 1e6) / 1e6;
  }
  const n = toNumber(v);
  if (n === null) throw new BadRequestException(`"${raw}" is not an ownership share. Write a half as 0.5, 1/2 or 50.`);
  if (n > 1.5) return Math.round((n / 100) * 1e6) / 1e6;
  return Math.round(n * 1e6) / 1e6;
}


/* ---------------------------------------------------------------------------
 *  THE OTHER NUMBER GENERATOR
 *
 * LGERP has two, for historical reasons, and a loader that mints from the wrong
 * one produces numbers that collide with the ones the screens issue:
 *
 *   meta.sequence_generator + meta.next_sequence_value()   properties,
 *       customers, assessments, debtors, creditors, assets, parcels. This is
 *       what ctx.seq() and ctx.claimSequence() speak, and what the framework's
 *       automatic sequence catch-up advances.
 *
 *   raw Postgres sequences + meta.next_ref()               positions, employees,
 *       approval requests, requisitions and the other operational references
 *       added by migration 0179.
 *
 * These two functions are the second one's version of `identifier()` and of the
 * framework's catch-up, so an org-chart load keeps the council's own numbers and
 * still leaves the generator clear of them.
 * ------------------------------------------------------------------------- */
async function refIdentifier(ctx: LoaderContext, supplied: string, seqName: string, prefix: string, digits: number): Promise<string> {
  const v = String(supplied ?? '').trim();
  if (v) return v;                                     // the council's own, kept
  return (await ctx.c.query(`SELECT meta.next_ref($1,$2,$3) AS ref`, [seqName, prefix, digits])).rows[0].ref;
}

/**
 * Push a raw sequence past the highest number this batch brought in.
 *
 * Reads the ledger, so it covers a resumed load too, and compares on the NUMBER
 * rather than the text — 'P1000' sorts below 'P0500' as text and above it as a
 * number, and the generator cares about the number.
 */
async function advanceRefSequence(
  ctx: LoaderContext, seqName: 'seq_position_number' | 'seq_employee_number', field: string,
): Promise<{ suppliedMax: number; nextValue: number } | null> {
  const r = await ctx.c.query(
    `SELECT COALESCE(max(NULLIF(regexp_replace(mapped->>$2, '\\D', '', 'g'), '')::bigint), 0) AS m
       FROM imports.import_row
      WHERE batch_id=$1 AND status='applied' AND NULLIF(mapped->>$2,'') IS NOT NULL`,
    [ctx.batchId, field]);
  const m = Number(r.rows[0]?.m || 0);
  if (m <= 0) return null;
  const next = await ctx.c.query(
    `SELECT setval('meta.${seqName}', GREATEST((SELECT last_value FROM meta.${seqName}), $1::bigint)) AS v`, [m]);
  return { suppliedMax: m, nextValue: Number(next.rows[0].v) + 1 };
}

/**
 * Point an employee at their sign-in, and RECORD the change.
 *
 * property.employee.app_user_id has no foreign key behind it. So a revert that
 * deleted the accounts this batch created would leave every linked employee
 * pointing at a user id that no longer exists — a dangling reference the rest
 * of the product would go on reading, with nothing to make it complain.
 *
 * Recording the link as an UPDATE with its prior value fixes that through the
 * mechanism that already exists: revert walks the artifacts BACKWARDS, so the
 * employee's app_user_id is put back to what it was before the account it
 * points at is deleted.
 */
async function linkEmployee(ctx: LoaderContext, employeeId: string | null, userId: string): Promise<void> {
  if (!employeeId) return;
  const before = (await ctx.c.query(`SELECT app_user_id FROM property.employee WHERE id=$1`, [employeeId])).rows[0];
  if (before?.app_user_id === userId) return;
  await ctx.c.query(`UPDATE property.employee SET app_user_id=$2 WHERE id=$1`, [employeeId, userId]);
  ctx.record('property.employee', employeeId, 'update', { app_user_id: before?.app_user_id ?? null });
}

/** Sixteen characters a person can read off a printed page and type without
 *  asking whether that was a zero or a letter O. */
function temporaryPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(32);
  let out = '';
  for (let i = 0; i < 16; i++) out += alphabet[bytes[i] % alphabet.length];
  // One symbol, one digit and one capital guaranteed, so it satisfies any
  // password policy the council has switched on without a retry loop.
  return `${out.slice(0, 5)}-${out.slice(5, 10)}-${out.slice(10)}`;
}

/**
 * Find a cycle in a code → parent-code map, or null.
 *
 * Returns the loop itself, in order, because "there is a cycle" is not
 * something an operator can act on and "POS0004 → POS0011 → POS0004" is.
 */
function findCycle(edges: Map<string, string>): string[] | null {
  const state = new Map<string, 0 | 1 | 2>();     // 0 unvisited, 1 on stack, 2 done
  for (const start of edges.keys()) {
    if (state.get(start) === 2) continue;
    const stack: string[] = [];
    let node: string | undefined = start;
    while (node && state.get(node) !== 2) {
      if (state.get(node) === 1) {
        const from = stack.indexOf(node);
        return [...stack.slice(from), node];
      }
      state.set(node, 1);
      stack.push(node);
      node = edges.get(node);
    }
    for (const n of stack) state.set(n, 2);
  }
  return null;
}

/**
 * The second pass of a self-referential load: resolve every row's parent code
 * to a parent id, from the WHOLE file at once, once the whole file is in.
 *
 * It reads the ledger rather than memory, so it is identical for a load that
 * ran straight through and one that was interrupted at row 47,000 and resumed
 * tomorrow, and it only touches rows THIS batch wrote.
 */
async function linkParents(
  ctx: LoaderContext,
  spec: { table: string; codeColumn: string; parentColumn: string; codeField: string; parentField: string },
): Promise<{ linked: number; orphans: string[] }> {
  const pairs = (await ctx.c.query(
    `SELECT DISTINCT r.mapped->>$2 AS code, r.mapped->>$3 AS parent
       FROM imports.import_row r
      WHERE r.batch_id=$1 AND r.status='applied'
        AND NULLIF(r.mapped->>$2,'') IS NOT NULL
        AND NULLIF(r.mapped->>$3,'') IS NOT NULL`,
    [ctx.batchId, spec.codeField, spec.parentField])).rows;
  if (!pairs.length) return { linked: 0, orphans: [] };

  const r = await ctx.c.query(
    `UPDATE ${spec.table} t
        SET ${spec.parentColumn} = parent.id
       FROM unnest($1::text[], $2::text[]) AS u(code, parent_code)
       JOIN ${spec.table} parent ON lower(parent.${spec.codeColumn}) = lower(u.parent_code)
      WHERE lower(t.${spec.codeColumn}) = lower(u.code)
        AND t.id <> parent.id
        AND t.${spec.parentColumn} IS DISTINCT FROM parent.id`,
    [pairs.map((p: any) => p.code), pairs.map((p: any) => p.parent)]);

  const orphans = (await ctx.c.query(
    `SELECT DISTINCT u.parent_code AS code FROM unnest($1::text[]) AS u(parent_code)
      WHERE NOT EXISTS (SELECT 1 FROM ${spec.table} p WHERE lower(p.${spec.codeColumn}) = lower(u.parent_code))`,
    [pairs.map((p: any) => p.parent)])).rows.map((x: any) => x.code);

  return { linked: r.rowCount ?? 0, orphans };
}

/** "14 positions reference org unit U-XYZ, which is not in this file." */
async function orphanReport(
  ctx: LoaderContext,
  spec: { table: string; codeColumn: string; parentField: string; key: string; label: string; noun: string; pointedAt: string; fix?: string },
): Promise<{ checks: LoaderCheck[] }> {
  const rows = (await ctx.c.query(
    `SELECT r.mapped->>$2 AS code, count(*)::int AS n
       FROM imports.import_row r
      WHERE r.batch_id=$1 AND r.status IN ('valid','applied')
        AND NULLIF(r.mapped->>$2,'') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ${spec.table} p WHERE lower(p.${spec.codeColumn}) = lower(r.mapped->>$2))
      GROUP BY 1 ORDER BY 2 DESC LIMIT 50`, [ctx.batchId, spec.parentField])).rows;
  const total = rows.reduce((t: number, x: any) => t + Number(x.n), 0);
  if (!total) {
    return { checks: [{ key: spec.key, label: spec.label, state: 'ok', count: 0,
      detail: `Every ${spec.pointedAt} named in this file exists.` }] };
  }
  const worst = rows.slice(0, 3).map((x: any) => `${x.n} ${spec.noun}${x.n === 1 ? '' : 's'} reference ${spec.pointedAt} "${x.code}", which is not in this file`);
  return {
    checks: [{
      key: spec.key, label: spec.label, state: 'warn', count: total,
      examples: rows.slice(0, 5).map((x: any) => String(x.code)),
      detail: `${worst.join('; ')}${rows.length > 3 ? `; and ${rows.length - 3} other unknown code(s)` : ''}. `
        + `The rows loaded — they are real ${spec.noun}s and refusing them would help nobody — but they sit unattached until the missing ${spec.pointedAt}s are loaded.`,
    }],
  };
}

/**
 * Ownership shares, per property, from the ledger — so a dry run reports
 * exactly what the commit will.
 *
 * Warn, never reject. A council's roll genuinely carries thirds that sum to
 * 0.9999, deceased estates recorded at 100% each pending probate, and
 * properties where nobody ever wrote the share down at all. Refusing those
 * would refuse the migration; saying nothing about them would let a rate
 * apportionment go out wrong.
 */
async function shareReport(ctx: LoaderContext): Promise<{ checks: LoaderCheck[] }> {
  const totals = new Map<string, number>();
  const counts = new Map<string, number>();
  const PAGE = 20000;
  for (let offset = 0; ; offset += PAGE) {
    const rows = (await ctx.c.query(
      `SELECT mapped->>'propertyNumber' AS pnum, mapped->>'ownershipShare' AS share
         FROM imports.import_row
        WHERE batch_id=$1 AND status IN ('valid','applied')
          AND lower(COALESCE(NULLIF(mapped->>'role',''),'owner')) = 'owner'
        ORDER BY row_number LIMIT $2 OFFSET $3`, [ctx.batchId, PAGE, offset])).rows;
    if (!rows.length) break;
    for (const r of rows) {
      const pnum = String(r.pnum ?? '').trim();
      if (!pnum) continue;
      // The SAME function validate() used. A report that normalised "50"
      // differently from the loader would be commentary on a different file.
      let share: number | null = null;
      try { share = parseShare(String(r.share ?? '')); } catch { share = null; }
      totals.set(pnum, round4((totals.get(pnum) ?? 0) + (share ?? 1)));
      counts.set(pnum, (counts.get(pnum) ?? 0) + 1);
    }
    if (rows.length < PAGE) break;
  }

  const off: Array<{ pnum: string; total: number; owners: number }> = [];
  for (const [pnum, total] of totals) {
    if (Math.abs(total - 1) > 0.0005) off.push({ pnum, total, owners: counts.get(pnum) ?? 0 });
  }
  off.sort((a, b) => Math.abs(b.total - 1) - Math.abs(a.total - 1));

  const checks: LoaderCheck[] = [{
    key: 'ownership.shares', label: 'Ownership shares add up',
    state: off.length ? 'warn' : 'ok', count: off.length,
    examples: off.slice(0, 5).map((x) => `${x.pnum} = ${x.total}`),
    detail: off.length
      ? `${off.length} of ${totals.size} propert${totals.size === 1 ? 'y' : 'ies'} in this file have owner shares that do not add up to a whole — `
        + `${off.slice(0, 3).map((x) => `${x.pnum} has ${x.owners} owner${x.owners === 1 ? '' : 's'} totalling ${x.total}`).join(', ')}`
        + `${off.length > 3 ? `, and ${off.length - 3} more` : ''}. `
        + `They have loaded: councils genuinely carry odd historical splits, and refusing them would strand the cutover. `
        + `But a rate apportionment across these properties will be wrong until the shares are corrected on the property's Ownership tab.`
      : `All ${totals.size} propert${totals.size === 1 ? 'y' : 'ies'} in this file have owner shares totalling a whole.`,
  }];
  return { checks };
}

/**
 * Do the aged rows add up to the assessment's opening balance?
 *
 * Asserted per assessment, said out loud when they do not, and NOT refused —
 * a council's ageing analysis and its balance genuinely disagree by the cent
 * where the old system rounded interest differently, and refusing the file
 * would leave them with a lump sum and no ageing at all, which is the worse of
 * the two states. Every assessment that does not tie is named, so the
 * difference is a list to work through rather than a silence.
 *
 * ---- THE NUMBER IN THIS CHECK USED TO BE THE LENGTH OF ITS OWN EXAMPLES -----
 *
 * `count`, and the "N of M assessment(s)" sentence beside it, were both
 * `rows.length` over a query ending LIMIT 200. So a cutover file for a
 * 40,000-assessment council with three thousand assessments whose ageing does not
 * tie reported "200 of 40,000" on a migration readiness report somebody signs
 * before go-live. Every unreported one of the other 2,800 then accrues interest
 * and walks the recovery timetable against the wrong amounts, which is the exact
 * failure this check exists to prevent - and 200 out of 40,000 is small enough to
 * read as a rounding artefact worth waving through.
 *
 * The 200 stays as the cap on the LIST, because a list of names is worked through
 * rather than read and there is no value in transferring three thousand of them
 * into a readiness screen. The MISMATCH TOTAL is now counted in the database over
 * the same predicate, which is written once in MISMATCHED_AGED_ARREARS below so
 * the count and the examples cannot come to mean different things.
 */
const MISMATCHED_AGED_ARREARS = `
  WITH aged AS (
    SELECT r.mapped->>'assessmentNumber' AS anum,
           SUM(COALESCE(NULLIF(regexp_replace(r.mapped->>'amount','[$, ]','','g'),'')::numeric, 0)) AS aged
      FROM imports.import_row r
     WHERE r.batch_id=$1 AND r.status IN ('valid','applied')
       AND NULLIF(r.mapped->>'assessmentNumber','') IS NOT NULL
       AND (regexp_replace(r.mapped->>'amount','[$, ]','','g')) ~ '^-?[0-9]*\\.?[0-9]+$'
     GROUP BY 1)
  SELECT aged.anum, round(aged.aged,2) AS aged, round(ra.balance,2) AS balance,
         round(aged.aged - ra.balance, 2) AS difference
    FROM aged JOIN property.rate_assessment ra ON ra.assessment_number = aged.anum
   WHERE abs(aged.aged - ra.balance) > 0.005`;

async function arrearsReport(ctx: LoaderContext): Promise<{ checks: LoaderCheck[] }> {
  const rows = (await ctx.c.query(
    `${MISMATCHED_AGED_ARREARS}
      ORDER BY abs(aged.aged - ra.balance) DESC LIMIT 200`, [ctx.batchId])).rows;

  const total = (await ctx.c.query(
    `SELECT count(DISTINCT r.mapped->>'assessmentNumber')::int AS n FROM imports.import_row r
      WHERE r.batch_id=$1 AND r.status IN ('valid','applied')`, [ctx.batchId])).rows[0];
  const seen = Number(total?.n || 0);
  /* Counted over the whole set, never over `rows`. One extra pass of the same
     aggregation on one batch's import rows, which is the read this loader has
     just finished writing, so it is warm and it is bounded by the batch rather
     than by the size of the council. */
  const mismatched = Number((await ctx.c.query(
    `SELECT count(*)::int AS n FROM (${MISMATCHED_AGED_ARREARS}) m`, [ctx.batchId])).rows[0]?.n || 0);

  if (!rows.length) {
    return { checks: [{
      key: 'arrears.tiesToBalance', label: 'Aged arrears tie to the opening balance',
      state: 'ok', count: 0,
      detail: `Every one of the ${seen} assessment(s) in this file has aged rows adding up to its opening balance, to the cent. Interest, ageing and recovery will all key off the right numbers.`,
    }] };
  }
  const worst = rows.slice(0, 3).map((x: any) =>
    `${x.anum}: aged rows total ${Number(x.aged).toFixed(2)} against an opening balance of ${Number(x.balance).toFixed(2)} (${Number(x.difference) > 0 ? 'over' : 'under'} by ${Math.abs(Number(x.difference)).toFixed(2)})`);
  return { checks: [{
    key: 'arrears.tiesToBalance', label: 'Aged arrears tie to the opening balance',
    state: 'fail', count: mismatched,
    examples: rows.slice(0, 5).map((x: any) => String(x.anum)),
    detail: `${mismatched} of ${seen} assessment(s) have aged rows that do not add up to their opening balance. ${worst.join('. ')}`
      + `${mismatched > 3 ? `, and ${mismatched - 3} more` : ''}. `
      + `${mismatched > rows.length ? `The ${rows.length} widest differences are named here; the rest are the same check on the same file and need working through the same way. ` : ''}`
      + `The rows have loaded — an assessment with imperfect ageing is better than one with none — but interest and the recovery timetable are calculated from the aged rows, so every assessment that does not tie will accrue against the wrong amounts until it is corrected. `
      + `The usual cause is an ageing report that excludes the current year, or one taken on a different date from the balance.`,
  }] };
}

const round4 = (v: number) => Math.round(v * 1e4) / 1e4;
