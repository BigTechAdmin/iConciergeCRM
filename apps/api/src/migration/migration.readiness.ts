import { Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { vault } from '../identity/secret-vault';
import { blobEncryptionOn } from '../storage/blob-crypto';

/* =============================================================================
 * migration.readiness.ts — "did we forget anything?"
 *
 * This is not another importer. It is the page that answers, in one screen and
 * in sentences, the question a council actually has the week before go-live:
 * *is this thing ready?* Every individual loader can succeed and the answer can
 * still be no — because the council is still called Demo Regional Council,
 * because no financial year covers today, because 12,004 properties have no
 * owner, because four positions report to each other in a circle, because the
 * shipped administrator account is still enabled with the password that is
 * printed in the README.
 *
 * THREE RULES THIS FILE KEEPS.
 *
 * 1. EVERY `detail` IS A SENTENCE SOMEBODY CAN ACT ON. Not "fk_violation: 12",
 *    not "orphan_count = 8441". "8,441 of 41,203 properties are not linked to a
 *    street, so they will not appear in an address search and a rate notice for
 *    them has no address to print." An operator should never have to open the
 *    database to find out what a line means.
 *
 * 2. IT IS FAST, because it will be opened over and over as things are fixed.
 *    Each item is one counting query against an indexed column; the groups run
 *    concurrently; nothing here scans a table twice and nothing loads rows into
 *    memory. On a 100,000-property council it is tens of milliseconds.
 *
 * 3. IT DEGRADES INTO `skip`, NEVER INTO `fail`. A council that has not started
 *    its org chart is not FAILING the org-chart checks — there is nothing to
 *    check yet, and painting that red teaches people to ignore red. A register
 *    that is empty, or a table this install does not have, reports `skip` with a
 *    sentence saying why, and one item per area says plainly that the area is
 *    empty. A check whose query errors also reports `skip`, with the error, so
 *    one broken item can never take the page down.
 *
 * `state` means:
 *    ok    nothing to do
 *    warn  it will work, and something is not right — usually a data quality
 *          problem a council can go live with and should not
 *    fail  something will not work. A council should not go live like this.
 *    skip  not applicable, not in use, or not checkable here
 * ===========================================================================*/

export type ReadinessState = 'ok' | 'warn' | 'fail' | 'skip';
export type ReadinessItem = {
  key: string; label: string; state: ReadinessState; detail: string;
  count?: number; fixHref?: string;
};
export type ReadinessGroup = { key: string; label: string; items: ReadinessItem[] };

/**
 * A GROUP OF CHECKS CONTRIBUTED BY ANOTHER MODULE.
 *
 * The checks written in this file count things that belong to the migration
 * module or to the spine — properties with no owner, a trial balance that does
 * not tie, positions reporting to each other in a circle. The RECORDKEEPING
 * checks do not: "which record types are not mapped" needs the mappable set
 * (disposal/type-registry.ts, which is DERIVED so that the register somebody
 * forgets cannot be the one filed nowhere), and "which authorities are not fully
 * loaded" needs the load-state vocabulary and the exact rule that decides what
 * blocks a disposal (disposal/disposal.vocabulary.ts). A copy of either over
 * here would be a second list that goes stale in silence.
 *
 * So this is the same seam `MigrationLoaders.register()` already is, pointing
 * the same way: the disposal module registers its own checks on init, and the
 * migration module goes on knowing nothing about disposal. A build without the
 * disposal module simply has no records group, rather than a group of checks
 * that error.
 *
 * A contributed group is wrapped in the same `group()` guard as the built-in
 * ones, so a contributor that throws degrades into `skip` and cannot take the
 * page down.
 */
export type ReadinessContribution = {
  /** Group key, unique. Registering the same key twice REPLACES it, so a module
   *  initialised twice does not put its group on the page twice. */
  key: string;
  label: string;
  /**
   * Where it sits among the other contributed groups. Lower is earlier;
   * everything defaults to 100 and ties keep registration order.
   *
   * It exists because the ORDER of this page is part of what it says. The
   * records group has always been last on purpose — sentencing is only
   * meaningful once the money and the org chart are in — and that was true
   * only for as long as it happened to be the one contributed group. A second
   * contributor registering a moment earlier or later would have moved it, on
   * nothing more than the order Nest happened to initialise two modules in.
   */
  order?: number;
  build: (council: string) => Promise<ReadinessItem[]>;
};

const n = (v: any) => Number(v ?? 0);
const num = (v: any) => n(v).toLocaleString();

/**
 * Which number generator belongs to which register.
 *
 * This is the "any sequence at or below the max value already in its table"
 * check, and it is here because it is the failure that is invisible until the
 * worst possible moment: a council keeps its own property, customer and
 * assessment numbers, the generators know nothing about the range those filled,
 * and the FIRST record anybody creates after go-live collides with one that is
 * already printed on a rate notice.
 */
const SEQUENCE_REGISTERS: Array<{ sequence: string; kind: 'generator' | 'raw'; table: string; column: string; what: string; prefix?: string }> = [
  // `generator` = a row in meta.sequence_generator, read through
  // meta.next_sequence_value(). `raw` = a plain Postgres sequence read through
  // meta.next_ref(). LGERP has both, for historical reasons, and a check that
  // knew about only one of them would report `skip` on half the registers and
  // look like it had passed.
  { sequence: 'PROPERTY_NUMBER', kind: 'generator', table: 'property.property', column: 'property_number', what: 'properties' },
  { sequence: 'CUSTOMER_NUMBER', kind: 'generator', table: 'property.customer', column: 'customer_number', what: 'customers' },
  { sequence: 'RATE_ASSESSMENT_NUMBER', kind: 'generator', table: 'property.rate_assessment', column: 'assessment_number', what: 'rate assessments' },
  { sequence: 'AR_DEBTOR_NUMBER', kind: 'generator', table: 'property.ar_debtor', column: 'debtor_number', what: 'sundry debtors' },
  { sequence: 'AP_CREDITOR_NUMBER', kind: 'generator', table: 'property.ap_creditor', column: 'creditor_number', what: 'creditors' },
  { sequence: 'ASSET_NUMBER', kind: 'generator', table: 'property.asset', column: 'asset_number', what: 'assets' },
  { sequence: 'PARCEL_NUMBER', kind: 'generator', table: 'property.parcel', column: 'parcel_number', what: 'title parcels' },
  { sequence: 'JOB_NUMBER', kind: 'generator', table: 'property.job', column: 'job_number', what: 'jobs and work orders' },
  { sequence: 'PLANT_NUMBER', kind: 'generator', table: 'property.plant', column: 'plant_number', what: 'plant and vehicles' },
  /* The stock catalogue, and deliberately NOT the five other stores counters.
     A council converting a store brings its item numbers with it, because a
     storeman knows a part by the number on the bin label and renumbering the
     catalogue at go-live is how a store stops being able to find anything.
     Nobody converts an issue docket, a receipt docket, a stocktake, a transfer
     or a fuel import load: those are documents this system creates from the day
     it starts, so a check on their counters would be a row on this page that
     can never have anything to say. */
  { sequence: 'STOCK_ITEM_NUMBER', kind: 'generator', table: 'property.stock_item', column: 'item_number', what: 'stock items' },
  /* The contracts register, which a council absolutely converts: a contract
     signed three years ago keeps the number that is on the deed, and renumbering
     it at go-live means the register no longer matches the paper. Its variations
     are not converted (a variation approved in the old system comes across as an
     approved variation on the contract rather than as a numbered document), so
     only this one counter can collide. */
  { sequence: 'CONTRACT_NUMBER', kind: 'generator', table: 'property.procurement_contract', column: 'contract_number', what: 'contracts' },
  /* THE THREE REGISTERS. A council's cemetery numbers come across from a bound
     book or a spreadsheet and are almost never in the counter's own shape, so
     the "none of these were issued by the counter" answer is the usual one
     here. The lease and legal document counters can collide, because a council
     that already numbers its leases L-00041 is loaded with those numbers. */
  { sequence: 'CEMETERY_RIGHT_NUMBER', kind: 'generator', table: 'property.cemetery_right', column: 'reference', what: 'rights of burial' },
  { sequence: 'INTERMENT_NUMBER', kind: 'generator', table: 'property.cemetery_interment', column: 'reference', what: 'interments' },
  { sequence: 'LEASE_NUMBER', kind: 'generator', table: 'property.lease_agreement', column: 'reference', what: 'leases and licences' },
  { sequence: 'LEGAL_DOCUMENT_NUMBER', kind: 'generator', table: 'property.legal_document', column: 'reference', what: 'legal documents' },
  { sequence: 'WATER_ACCOUNT_NUMBER', kind: 'generator', table: 'property.water_account', column: 'account_number', what: 'water accounts' },
  { sequence: 'WATER_BILL_NUMBER', kind: 'generator', table: 'property.water_bill', column: 'bill_number', what: 'water bills' },
  { sequence: 'seq_position_number', kind: 'raw', table: 'property."position"', column: 'position_number', what: 'positions', prefix: 'P' },
  { sequence: 'seq_employee_number', kind: 'raw', table: 'property.employee', column: 'employee_number', what: 'employees', prefix: 'E' },
];

@Injectable()
export class MigrationReadinessService {
  constructor(private readonly tenant: TenantService) {}

  private q<T = any>(council: string, sql: string, params: any[] = []) {
    return this.tenant.query<T>(council, sql, params);
  }

  /**
   * Groups another module has contributed. See `ReadinessContribution`.
   *
   * Held in a plain array on the singleton rather than in a Nest provider of its
   * own: it is the same shape as MigrationLoaders' registry, and a contributor
   * registers from its own `onModuleInit`, which runs before any request can
   * reach the controller.
   */
  private readonly contributed: ReadinessContribution[] = [];

  /** Register (or replace) a contributed group. Called from a module's init. */
  registerGroup(c: ReadinessContribution): void {
    const i = this.contributed.findIndex((x) => x.key === c.key);
    if (i >= 0) this.contributed[i] = c; else this.contributed.push(c);
    /* Sorted on every registration rather than on every read: this runs once
       per module at boot, and the page is read over and over. A stable sort, so
       two contributors sharing an order keep the order they registered in. */
    this.contributed.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  }

  /** Run one group, and turn any failure inside it into skips rather than a 500. */
  private async group(key: string, label: string, build: () => Promise<ReadinessItem[]>): Promise<ReadinessGroup> {
    try {
      return { key, label, items: await build() };
    } catch (e: any) {
      return {
        key, label,
        items: [{
          key: `${key}.unavailable`, label, state: 'skip',
          detail: `These checks could not be run on this system (${String(e?.message || e).slice(0, 200)}). That does not mean they passed — it means nothing was measured. Everything else on this page is unaffected.`,
        }],
      };
    }
  }

  // =========================================================================
  async readiness(council: string) {
    const groups = await Promise.all([
      this.group('identity', 'Council identity', () => this.identity(council)),
      this.group('calendar', 'Financial calendar', () => this.calendar(council)),
      this.group('security', 'Security and routing', () => this.security(council)),
      this.group('numbering', 'Number sequences', () => this.numbering(council)),
      this.group('property', 'Property and rates data', () => this.propertyData(council)),
      this.group('org', 'Organisation and approvals', () => this.org(council)),
      this.group('ledger', 'Opening balances', () => this.ledger(council)),
      /* The groups other modules own — recordkeeping today. Last, because they
       * are the last thing a council does: mapping is only meaningful once the
       * authorities are loaded, and sentencing only matters once documents
       * exist. Same guard, same shape, same `fixHref` contract. */
      ...this.contributed.map((c) => this.group(c.key, c.label, () => c.build(council))),
    ]);

    const items = groups.flatMap((g) => g.items);
    const tally = (s: ReadinessState) => items.filter((i) => i.state === s).length;
    return {
      groups,
      summary: {
        total: items.length, ok: tally('ok'), warn: tally('warn'), fail: tally('fail'), skip: tally('skip'),
        readyToGoLive: tally('fail') === 0,
        note: tally('fail') === 0
          ? (tally('warn')
            ? `Nothing here will stop the system working. ${tally('warn')} thing(s) are worth fixing before real work starts.`
            : 'Everything checked here is in order.')
          : `${tally('fail')} thing(s) will not work as they stand. Each one names the screen that fixes it.`,
      },
      checkedAt: new Date().toISOString(),
    };
  }

  // ---- 1. Is this still the demonstration council? -------------------------
  /**
   * `fixHref` here is `#/admin/council-identity` — Administration → Council
   * Identity, the screen these three items are actually fixed on.
   *
   * It used to be `#/settings`, which resolved to nothing in the staff app,
   * because until recently there WAS no screen: name and code were returned by
   * the config API and written by nothing at all, and the checklist's loudest
   * failure carried no button. A dead "Fix this" is worse than none, so the app
   * correctly showed nothing — which left the item true, unmissable, and
   * unactionable. The screen exists now; see config/council-identity.service.ts.
   */
  private async identity(council: string): Promise<ReadinessItem[]> {
    const FIX = '#/admin/council-identity';
    const c = (await this.q(council,
      `SELECT code::text AS code, name, jurisdiction, timezone FROM platform.council ORDER BY created_at LIMIT 1`))[0];
    const items: ReadinessItem[] = [];
    if (!c) {
      return [{ key: 'identity.council', label: 'Council identity', state: 'fail',
        detail: 'No council record exists at all. Nothing in this system knows whose data it is holding.', fixHref: FIX }];
    }
    const demoName = /demo|sample|test|example/i.test(c.name);
    const demoCode = String(c.code).toUpperCase() === 'DEMO';
    items.push({
      key: 'identity.name', label: 'Council name',
      state: demoName ? 'fail' : 'ok',
      detail: demoName
        ? `This council is still called "${c.name}". That name is printed on every rate notice, certificate, invoice, letter and receipt this system produces, so it has to be the council's own before anything is issued. Administration → Council Identity sets it, along with the ABN, postal address, phone and website the rates notice prints beside it.`
        : `The council is "${c.name}", which is what will appear on rate notices, certificates and letters.`,
      fixHref: FIX,
    });
    items.push({
      key: 'identity.code', label: 'Council code',
      state: demoCode ? 'warn' : 'ok',
      detail: demoCode
        ? `The council code is still DEMO. It is the tenant key, not a label: it selects this database in the registry, it is the X-Council-Code every client sends, it is inside the signature on RSVP links, and it is part of the encryption of every stored secret — the mail password, the single sign-on client secret and every staff second-factor seed. Set it NOW, while this system is still empty; once it holds data or a stored secret it can no longer be changed here, because a re-key that missed any of those would leave a value nothing can decrypt.`
        : `The council code is ${c.code}.`,
      fixHref: FIX,
    });

    /*
     * The half-done re-key, which is the one state that breaks things silently.
     *
     * `code` is a column AND the key a request arrives under. Change the column
     * without changing DEFAULT_COUNCIL / TENANT_REGISTRY / LGERP_COUNCIL and
     * nothing errors: it is a dozen queries of the form `WHERE code = $1`, run
     * with the code from the header, that quietly match no row. The rates notice
     * loses its ABN, its postal address and its BPAY biller code; the payment
     * methods fall back to defaults; notifications go out signed "LGERP". Every
     * one of those is a document a ratepayer receives.
     *
     * So it is checked, and it is a FAIL, and it names the three files.
     */
    const addressedAs = String(council || '').toUpperCase();
    const stored = String(c.code || '').toUpperCase();
    if (addressedAs && stored && addressedAs !== stored) {
      items.push({
        key: 'identity.codeMatch', label: 'The council code matches the running system', state: 'fail',
        detail: `This council's record says its code is ${stored}, but this server is being addressed as ${addressedAs}. `
          + `They must be the same word. Until they are, everything that reads the council row by code silently finds nothing: the rates notice prints without the council's ABN, postal address or BPAY biller code, the payment options fall back to the shipped defaults, and notification emails and text messages are signed "LGERP" instead of the council. `
          + `Set DEFAULT_COUNCIL and the code inside TENANT_REGISTRY in local-config.ps1 to ${stored}, set LGERP_COUNCIL to ${stored} for the resident app, then close every LGERP window and start the system again.`,
        fixHref: FIX,
      });
    }
    return items;
  }

  // ---- 2. Does a financial year cover today? -------------------------------
  private async calendar(council: string): Promise<ReadinessItem[]> {
    const items: ReadinessItem[] = [];
    const y = (await this.q(council,
      `SELECT
         (SELECT count(*)::int FROM property.financial_year WHERE current_date BETWEEN start_date AND end_date) AS covering,
         (SELECT code FROM property.financial_year WHERE current_date BETWEEN start_date AND end_date ORDER BY start_date LIMIT 1) AS covering_code,
         (SELECT code FROM property.financial_year WHERE is_current LIMIT 1) AS marked_current,
         (SELECT max(end_date) FROM property.financial_year) AS last_end`))[0];

    if (!n(y.covering)) {
      items.push({
        key: 'calendar.year', label: 'A financial year covers today', state: 'fail',
        // "nothing can be posted at all" was an overstatement, and a checkable
        // one: a journal dated today posts fine. FinanceService looks up the
        // gl_period covering the journal date and, finding none, writes the
        // journal with a NULL financial_year_id and period. So the posting
        // succeeds and the consequence is quieter and worse — the entry exists
        // but belongs to no year, so it is missing from the trial balance,
        // budget-vs-actual, every year-filtered report and the year-end close,
        // and nobody finds out until a balance does not add up.
        detail: `No financial year covers today. The last one configured ended on ${String(y.last_end ?? 'never').slice(0, 10)}. `
          + `Journals, rate levies, fee schedules, budgets and interest are all dated into a financial year and a period. Postings are not blocked — a journal dated today will still save — but it lands with no year and no period against it, which means it is absent from the trial balance, from budget-vs-actual, from every report filtered by year, and from the year-end close. It is a silent gap in the ledger rather than an error somebody sees.`,
        fixHref: '#/finance/years',
      });
    } else if (y.marked_current && y.marked_current !== y.covering_code) {
      items.push({
        key: 'calendar.year', label: 'A financial year covers today', state: 'warn',
        detail: `Today falls in ${y.covering_code}, but ${y.marked_current} is the one marked current. Screens that default to "the current year" will offer the wrong one.`,
        fixHref: '#/finance/years',
      });
    } else {
      items.push({
        key: 'calendar.year', label: 'A financial year covers today', state: 'ok',
        detail: `Today falls in ${y.covering_code}, which is the year marked current.`,
      });
    }

    // Fees adopted for this year
    const fees = (await this.q(council,
      `SELECT
         (SELECT count(*)::int FROM property.fee_schedule fs
           JOIN property.financial_year fy ON fy.id=fs.financial_year_id
          WHERE current_date BETWEEN fy.start_date AND fy.end_date) AS adopted,
         (SELECT count(*)::int FROM property.fee) AS fees`))[0];
    items.push(n(fees.fees) === 0
      ? { key: 'calendar.fees', label: 'Fees adopted for this year', state: 'skip', count: 0,
          detail: 'There is no fee catalogue on this system, so there is nothing to adopt amounts for.' }
      : n(fees.adopted) === 0
        ? { key: 'calendar.fees', label: 'Fees adopted for this year', state: 'fail', count: 0,
            detail: `None of the ${num(fees.fees)} fees in the catalogue has an adopted amount for the current year. In NSW, fees and charges are adopted with the Operational Plan and published in the Revenue Policy; the amounts this system shipped with are placeholders and are not this council's. Charging any of them would be charging an invented fee.`,
            fixHref: '#/fees' }
        : { key: 'calendar.fees', label: 'Fees adopted for this year', state: 'ok', count: n(fees.adopted),
            detail: `${num(fees.adopted)} of ${num(fees.fees)} fees have an adopted amount for the current year.` });

    // Rating structure for the categories actually in use
    const rates = (await this.q(council,
      `WITH used AS (
         SELECT DISTINCT rc.id, rc.code, rc.name
           FROM property.rate_assessment ra JOIN property.rating_category rc ON rc.id = ra.rating_category_id
          WHERE ra.is_active)
       SELECT (SELECT count(*)::int FROM used) AS used,
              (SELECT count(*)::int FROM used u
                WHERE NOT EXISTS (SELECT 1 FROM property.rate_config c
                                   JOIN property.financial_year fy ON fy.id=c.financial_year_id
                                  WHERE c.rating_category_id = u.id
                                    AND current_date BETWEEN fy.start_date AND fy.end_date)) AS unconfigured,
              (SELECT string_agg(u.code, ', ') FROM used u
                WHERE NOT EXISTS (SELECT 1 FROM property.rate_config c
                                   JOIN property.financial_year fy ON fy.id=c.financial_year_id
                                  WHERE c.rating_category_id = u.id
                                    AND current_date BETWEEN fy.start_date AND fy.end_date)) AS missing`))[0];
    items.push(n(rates.used) === 0
      ? { key: 'calendar.rateConfig', label: 'Rating structure for this year', state: 'skip', count: 0,
          detail: 'No rate assessments are using a rating category yet, so there is no rating structure to check. This becomes checkable once the rate roll is loaded.' }
      : n(rates.unconfigured) > 0
        ? { key: 'calendar.rateConfig', label: 'Rating structure for this year', state: 'fail', count: n(rates.unconfigured),
            detail: `${num(rates.unconfigured)} of ${num(rates.used)} rating categories in use on the roll have no adopted rate for the current year (${rates.missing}). A levy run will produce nothing for the assessments in those categories — not an error, just no rates — so the shortfall is discovered when the notices go out.`,
            fixHref: '#/rates/config' }
        : { key: 'calendar.rateConfig', label: 'Rating structure for this year', state: 'ok', count: n(rates.used),
            detail: `All ${num(rates.used)} rating categories in use on the roll have an adopted rate for the current year.` });

    // Public holidays — payroll, rosters and statutory clocks all read them
    // Counted for THIS council's jurisdiction only. Since migration 0202 the
    // register holds a state per row, so a bare count would happily report that
    // an Armidale council is ready on the strength of Victoria's Melbourne Cup.
    // And only the rows a pay run actually honours — a bank holiday and a
    // suppressed day are in the table but are not public holidays here.
    const hol = (await this.q(council,
      `SELECT count(*) FILTER (WHERE date_part('year', h.holiday_date) = date_part('year', current_date))::int AS this_year,
              count(*)::int AS total
         FROM property.public_holiday h
        WHERE h.jurisdiction = property.council_state_code()
          AND h.is_observed AND h.holiday_kind IN ('public','regional')`))[0];
    items.push(n(hol.this_year) === 0
      ? { key: 'calendar.holidays', label: 'Public holidays for this year', state: 'warn', count: 0,
          detail: `No public holidays are configured for ${new Date().getFullYear()} (there are ${num(hol.total)} in total, for other years). Rosters, timesheet penalty rates, leave accrual and every statutory "working days" clock — development applications, GIPA requests, service-request targets — count weekends and holidays out. Without them, those clocks run through the Christmas break.`,
          fixHref: '#/settings/holidays' }
      : { key: 'calendar.holidays', label: 'Public holidays for this year', state: 'ok', count: n(hol.this_year),
          detail: `${num(hol.this_year)} public holidays are configured for ${new Date().getFullYear()}.` });

    return items;
  }

  // ---- 3. Shipped credentials and shipped email addresses ------------------
  private async security(council: string): Promise<ReadinessItem[]> {
    const items: ReadinessItem[] = [];
    const admin = (await this.q(council,
      `SELECT u.username::text AS username, u.is_active,
              (u.password_hash IS NOT NULL AND u.password_hash = crypt('lgerp', u.password_hash)) AS shipped_password,
              (SELECT count(*)::int FROM platform.app_user x
                JOIN platform.app_role r ON r.id = x.role_id
               WHERE x.is_active AND r.code = 'administrator' AND x.username <> 'gloria') AS other_admins
         FROM platform.app_user u WHERE u.username = 'gloria'`))[0];
    if (!admin) {
      items.push({ key: 'security.defaultAdmin', label: 'The shipped administrator account', state: 'ok',
        detail: 'The shipped `gloria` administrator account is not on this system.' });
    } else if (admin.is_active && admin.shipped_password) {
      items.push({
        key: 'security.defaultAdmin', label: 'The shipped administrator account', state: 'fail',
        detail: `The shipped administrator account "gloria" is still enabled and still has the password published in this product's own README and installation guide. Anyone who can reach this server can sign in as a full administrator. `
          + (n(admin.other_admins) > 0
            ? `There ${n(admin.other_admins) === 1 ? 'is' : 'are'} ${num(admin.other_admins)} other administrator account(s), so this one can simply be deactivated.`
            : `There is no other administrator account yet, so create a named one first — deactivating this one now would lock everybody out.`),
        fixHref: '#/admin/users',
      });
    } else if (admin.is_active) {
      items.push({ key: 'security.defaultAdmin', label: 'The shipped administrator account', state: 'warn',
        detail: 'The shipped "gloria" administrator account is still enabled, but its password has been changed. Consider deactivating it in favour of named accounts, so that every administrative action has a person\'s name on it.',
        fixHref: '#/admin/users' });
    } else {
      items.push({ key: 'security.defaultAdmin', label: 'The shipped administrator account', state: 'ok',
        detail: 'The shipped "gloria" administrator account has been deactivated.' });
    }

    const users = (await this.q(council,
      `SELECT count(*) FILTER (WHERE is_active AND must_change_password)::int AS pending,
              count(*) FILTER (WHERE is_active)::int AS active
         FROM platform.app_user WHERE NOT is_service_account`))[0];
    items.push({
      key: 'security.pendingPasswords', label: 'Staff still on a temporary password',
      state: 'ok', count: n(users.pending),
      detail: n(users.pending)
        ? `${num(users.pending)} of ${num(users.active)} staff accounts have not yet chosen their own password. Until they do, each of them can reach only the change-password screen — which is correct, and is worth chasing before the first Monday.`
        : `All ${num(users.active)} staff accounts have chosen their own password.`,
      fixHref: '#/admin/users',
    });

    // Placeholder routing addresses. Safe — .example cannot deliver — which is
    // exactly why nobody notices that the notifications are going nowhere.
    const emails = (await this.q(council,
      `SELECT
         (SELECT count(*)::int FROM property.sr_action_group WHERE is_active AND email ILIKE '%@%.example') AS groups,
         (SELECT count(*)::int FROM property.sr_action_group WHERE is_active) AS groups_total,
         (SELECT count(*)::int FROM property.sr_vendor WHERE is_active AND email ILIKE '%@%.example') AS vendors,
         (SELECT count(*)::int FROM property.sr_vendor WHERE is_active) AS vendors_total`))[0];
    const bad = n(emails.groups) + n(emails.vendors);
    items.push({
      key: 'security.placeholderEmail', label: 'Service-request routing addresses',
      state: bad ? 'fail' : 'ok', count: bad,
      detail: bad
        ? `${num(emails.groups)} of ${num(emails.groups_total)} action groups and ${num(emails.vendors)} of ${num(emails.vendors_total)} contractors still carry a shipped ".example" email address. Those addresses cannot receive mail — that is the point of the .example domain — so every service request routed to them is assigned, appears assigned, and reaches nobody. It fails silently, which is why it is worth fixing before residents start reporting things.`
        : `All action groups and contractors have real email addresses.`,
      fixHref: '#/sr/settings',
    });

    items.push(await this.keyringOffsite(council));
    items.push(await this.encryptionAtRest(council));

    return items;
  }

  /**
   * Encryption at rest, layer by layer (WP18.03, WP18.10; BR-E01: AES-256 for
   * databases, files and backups, including non-production copies).
   *
   * Two of the layers LGERP can MEASURE: whether attachments are sealed with
   * AES-256-GCM as they are written, and whether the last nightly backup was
   * encrypted (backup-windows.ps1 records that on platform.backup_run). The
   * database files themselves cannot be encrypted by LGERP: PostgreSQL has no
   * built-in at-rest encryption, so the answer is the disk they live on
   * (BitLocker on Windows, LUKS on Linux, or the hosting provider's volume
   * encryption). That layer is an ATTESTATION in local-config.ps1, the same way
   * the keyring's off-machine copy is, and the detail says so.
   *
   * It FAILS until the disk is attested and the last backup was encrypted,
   * because a requirement written as MUST should not read green on a server
   * where either is unknown. With no backup taken yet it warns.
   */
  private async encryptionAtRest(council: string): Promise<ReadinessItem> {
    const FIX = '#/admin/encryption';
    const label = 'Encryption at rest: database, documents and backups';
    const disk = String(process.env.LGERP_DISK_ENCRYPTION ?? '').trim();
    let last: { note: string | null; finished_at: string } | undefined;
    try {
      last = (await this.q<any>(council, `SELECT note, finished_at FROM platform.backup_run WHERE status='success' ORDER BY finished_at DESC LIMIT 1`))[0];
    } catch { last = undefined; }
    const backupEncrypted = !!last && /encrypted \(AES-256-GCM\)/i.test(String(last.note || ''));
    const docs = blobEncryptionOn();
    const parts = [
      disk
        ? `Database files: on a disk recorded as encrypted ("${disk}"). That is this council's statement in LGERP_DISK_ENCRYPTION, not something LGERP has checked.`
        : 'Database files: nobody has recorded that the disk holding the database is encrypted. PostgreSQL does not encrypt its own files, so this is BitLocker, LUKS or the host\'s volume encryption. Turn it on for the database disk, the attachment folder and the backup folder, then record what you used in LGERP_DISK_ENCRYPTION in local-config.ps1 and restart.',
      docs
        ? 'Documents: each file is sealed with AES-256-GCM as it is written (ATTACHMENT_ENCRYPTION is on).'
        : (disk ? 'Documents: not sealed by LGERP (ATTACHMENT_ENCRYPTION is off), so they rely on the encrypted disk.' : 'Documents: not sealed by LGERP (ATTACHMENT_ENCRYPTION is off), and the disk is not recorded as encrypted, so nothing protects them at rest.'),
      !last
        ? 'Backups: no backup has been recorded yet.'
        : backupEncrypted
          ? 'Backups: the last backup was encrypted with AES-256-GCM.'
          : 'Backups: the last backup was NOT encrypted. A backup is the copy most likely to leave the server, so set $env:LGERP_BACKUP_ENCRYPT = \'1\' in local-config.ps1; Restore.bat and Restore-Test.bat open encrypted backups themselves.',
      'Test and training copies are made from those backups and masked; the server that holds them needs the same disk encryption.',
      'Stored passwords and keys are always sealed with AES-256-GCM.',
    ];
    const state: ReadinessItem['state'] = (!disk || (last && !backupEncrypted)) ? 'fail' : (!last ? 'warn' : 'ok');
    return { key: 'security.encryptionAtRest', label, state, detail: parts.join(' '), fixHref: FIX };
  }

  /**
   * Where the off-machine copy of the encryption keyring is.
   *
   * WHY THIS IS ON THE GO-LIVE PAGE AT ALL. Every other item here is about
   * something that will not work. This one is about something that will work
   * perfectly until the day the C: drive fails, and then be unrecoverable. The
   * keyring is one small file that lives OUTSIDE the database, on purpose, so
   * that a stolen dump is a file full of ciphertext, which means `pg_dump`
   * does not contain it and Backup.bat deliberately does not copy it. Restore
   * the database onto new hardware without it and every row is there and
   * nothing sealed can be opened.
   *
   * IT IS AN ATTESTATION, AND IT SAYS SO. LGERP cannot see a safe, a USB stick
   * or a network share it was never told about, so it cannot check that a copy
   * exists. Pretending otherwise would be worse than having no item: a green
   * tick that means "somebody typed a sentence" must not read as "we looked".
   * So the detail below says, in the item itself, that this is the council's
   * statement rather than a measurement.
   *
   * HOW A COUNCIL SATISFIES IT. By recording the location in
   * LGERP_KEYRING_BACKUP_LOCATION in local-config.ps1 and restarting, which is
   * how every other deployment setting in this product is set. Setup writes a
   * commented example of that line, and since the carry-forward in
   * setup-windows.ps1 a re-run of Setup keeps it rather than deleting it.
   *
   * WHY IT IS ALWAYS PRESENT AND THE SEVERITY IS WHAT VARIES. The tempting
   * design is to show it only where ATTACHMENT_ENCRYPTION is on. That would be
   * wrong, because the five stored credentials are sealed with this keyring on
   * EVERY install, whatever that setting says: losing it always costs the mail
   * password, the single sign-on client secret, the AI key, the Web Push key
   * and every staff second-factor seed. What changes with the setting is
   * whether the loss is recoverable. Credentials can be retyped and second
   * factors re-enrolled; a photograph cannot be either. So the item is
   * always here, and it FAILS only where documents are at stake, which is
   * asked of the sweep's own counter as well as the setting, because a council
   * that switched encryption on, sealed a year of documents and switched it off
   * again still has documents that only this keyring can open.
   */
  private async keyringOffsite(council: string): Promise<ReadinessItem> {
    const FIX = '#/admin/encryption';
    const recorded = String(process.env.LGERP_KEYRING_BACKUP_LOCATION ?? '').trim();
    const key = vault.status();

    let sealedTotal = 0;
    try {
      const row = (await this.q<{ sealed_total: string | number | null }>(council,
        `SELECT sealed_total FROM platform.attachment_encryption_state WHERE id = 1`))[0];
      sealedTotal = n(row?.sealed_total);
    } catch {
      // An install that has not run migration 0209 has no sweep counter, which
      // means nothing has ever been sealed on it. Zero is the truth, not a guess.
      sealedTotal = 0;
    }

    const documentsAtStake = blobEncryptionOn() || sealedTotal > 0;
    // `path` is null when the active key comes from LGERP_SECRET_KEY, in which
    // case the thing to copy is whatever holds that value, not a file.
    const where = key.path
      ? `The keyring on this server is ${key.path}`
      : 'The active key comes from LGERP_SECRET_KEY rather than from a keyring file, so what has to be kept safe is whatever holds that value';
    const fingerprint = key.activeKeyId
      ? `, and its active key fingerprint is ${key.activeKeyId}. That is the same twelve characters the nightly backup writes into last-backup.json and the Encryption & Storage screen prints, so a copy can be proved to be the right one before anybody relies on it`
      : '';

    if (recorded) {
      return {
        key: 'security.keyringOffsite', label: 'Where the off-machine copy of the encryption keyring is',
        state: 'ok',
        detail: `Recorded as "${recorded}". That is this council's own statement and nothing here has checked it: LGERP cannot see a safe, a USB stick or a share it was never told about, so it cannot confirm that the copy exists or that it is still current. Somebody should. ${where}${fingerprint}.`,
        fixHref: FIX,
      };
    }

    if (documentsAtStake) {
      return {
        key: 'security.keyringOffsite', label: 'Where the off-machine copy of the encryption keyring is',
        state: 'fail',
        detail: `Nobody has recorded where the off-machine copy of the encryption keyring is, and this system needs it to read its own documents. `
          + (blobEncryptionOn()
            ? 'Attachment encryption is on, so every file uploaded from now on is sealed with it. '
            : `Attachment encryption is off now, but ${num(sealedTotal)} file(s) were sealed while it was on and only this keyring can open them. `)
          + `The keyring is not in the database, not in a pg_dump and not in the backup folder, and that separation is deliberate, because it is what makes a stolen backup unreadable. The consequence is the other half of the same fact: restore the database onto a new machine without the keyring and those documents are gone, not locked. There is no recovery path and no reset. `
          + `${where}${fingerprint}. Copy that somewhere safe and separate from the database backups, then record where you put it: add LGERP_KEYRING_BACKUP_LOCATION to local-config.ps1 (Setup writes a commented example of the line) and restart LGERP. This item is an attestation rather than a check, because nothing here can see the copy.`,
        fixHref: FIX,
      };
    }

    return {
      key: 'security.keyringOffsite', label: 'Where the off-machine copy of the encryption keyring is',
      state: 'warn',
      detail: `Nobody has recorded where the off-machine copy of the encryption keyring is. Attachment encryption is off and nothing has been sealed, so no document is at risk. The keyring is still used on every install for the five stored credentials: the mail password, the single sign-on client secret, the AI provider key, the Web Push private key and every staff member's second-factor seed. Lose it and each of those has to be re-entered or re-enrolled, and the second factor fails closed until it is, so nobody with two-step sign-in can get in. All of that is recoverable in an afternoon, which is why this is worth doing and does not stop go-live. `
        + `${where}${fingerprint}. Copy it somewhere separate from the database backups, then record where by adding LGERP_KEYRING_BACKUP_LOCATION to local-config.ps1 and restarting. This item is an attestation rather than a check, because nothing here can see the copy.`,
      fixHref: FIX,
    };
  }

  // ---- 4. Will the next record collide with an imported one? ---------------
  private async numbering(council: string): Promise<ReadinessItem[]> {
    const items: ReadinessItem[] = [];
    for (const s of SEQUENCE_REGISTERS) {
      let row: any;
      try {
        // A raw sequence's "next" is last_value + 1 once it has been called;
        // an untouched one reports last_value 1 with is_called false, which is
        // also 1. Both readings are the number it is about to hand out.
        // ONLY values shaped like the ones this generator issues can collide
        // with the ones it is about to issue. `CUT-C6`, imported under a
        // council's own scheme, cannot collide with `3` — and counting it would
        // report a collision that can never happen, which is worse than no
        // check at all. This is the same comparability rule
        // meta.advance_sequence_past() applies before it moves a counter:
        // strip the generator's own prefix and suffix, and require what is left
        // to be nothing but digits.
        row = s.kind === 'generator'
          ? (await this.q(council,
              `SELECT g.next_value,
                      (SELECT max(NULLIF(regexp_replace(regexp_replace(t.${s.column},
                                    '^' || regexp_replace(g.prefix, '([\\W])', '\\\\\\1', 'g'), ''),
                                    regexp_replace(g.suffix, '([\\W])', '\\\\\\1', 'g') || '$', ''), '')::bigint)
                         FROM ${s.table} t
                        WHERE t.${s.column} ~ ('^' || regexp_replace(g.prefix, '([\\W])', '\\\\\\1', 'g')
                                             || '[0-9]+'
                                             || regexp_replace(g.suffix, '([\\W])', '\\\\\\1', 'g') || '$')) AS max_used,
                      (SELECT count(*)::int FROM ${s.table}) AS rows
                 FROM meta.sequence_generator g WHERE g.code = $1`, [s.sequence]))[0]
          : (await this.q(council,
              `SELECT (CASE WHEN q.is_called THEN q.last_value + 1 ELSE q.last_value END) AS next_value,
                      (SELECT max(substring(t.${s.column} from '^${s.prefix ?? ''}([0-9]+)$')::bigint)
                         FROM ${s.table} t WHERE t.${s.column} ~ '^${s.prefix ?? ''}[0-9]+$') AS max_used,
                      (SELECT count(*)::int FROM ${s.table}) AS rows
                 FROM meta.${s.sequence} q`))[0];
      } catch {
        items.push({ key: `numbering.${s.sequence}`, label: `${s.what} numbering`, state: 'skip',
          detail: `The ${s.what} register is not present on this system, so its numbering cannot be checked.` });
        continue;
      }
      if (!row) {
        items.push({ key: `numbering.${s.sequence}`, label: `${s.what} numbering`, state: 'skip',
          detail: `There is no ${s.sequence} generator on this system.` });
        continue;
      }
      if (!n(row.rows)) {
        items.push({ key: `numbering.${s.sequence}`, label: `${s.what} numbering`, state: 'skip', count: 0,
          detail: `No ${s.what} have been loaded, so nothing can collide yet.` });
        continue;
      }
      const maxUsed = row.max_used === null ? null : n(row.max_used);
      const next = n(row.next_value);
      if (maxUsed === null) {
        items.push({ key: `numbering.${s.sequence}`, label: `${s.what} numbering`, state: 'skip',
          detail: `No ${s.what.replace(/s$/, '')} number in this register was issued by the counter: every one of them was brought in under the council's own scheme, so none of them can collide with what the counter issues next.` });
        continue;
      }
      items.push(next <= maxUsed
        ? { key: `numbering.${s.sequence}`, label: `${s.what} numbering`, state: 'fail', count: maxUsed - next + 1,
            detail: `The ${s.what} number generator will next issue ${num(next)}, but numbers up to ${num(maxUsed)} are already in use in the register — so the next ${s.what.replace(/s$/, '')} created here would be handed a number that already exists, and the insert would fail on the unique index with nothing in the message to say it was a numbering problem. `
              + `A load that keeps a council's own numbers must push the generator past the highest of them; this one has not been, which normally means the register was populated by some route other than the migration wizard.`,
            fixHref: '#/admin/sequences' }
        : { key: `numbering.${s.sequence}`, label: `${s.what} numbering`, state: 'ok', count: next,
            detail: `The generator will next issue ${next}, which is clear of the highest number in use (${num(maxUsed)}).` });
    }
    return items;
  }

  // ---- 5. The property and rate registers ---------------------------------
  private async propertyData(council: string): Promise<ReadinessItem[]> {
    const items: ReadinessItem[] = [];
    const p = (await this.q(council,
      `SELECT
         (SELECT count(*)::int FROM property.property WHERE status='active') AS properties,
         (SELECT count(*)::int FROM property.property WHERE status='active' AND street_id IS NULL) AS no_street,
         (SELECT count(*)::int FROM property.property p WHERE p.status='active'
            AND NOT EXISTS (SELECT 1 FROM property.property_role r
                             WHERE r.property_id=p.id AND r.is_current AND r.role IN ('owner','ratepayer','agent'))) AS no_owner,
         (SELECT count(*)::int FROM property.rate_assessment WHERE is_active) AS assessments,
         (SELECT count(*)::int FROM property.rate_assessment WHERE is_active AND ratepayer_customer_id IS NULL) AS no_ratepayer,
         (SELECT count(*)::int FROM property.rate_assessment WHERE is_active AND rating_category_id IS NULL) AS no_category,
         (SELECT count(*)::int FROM property.customer WHERE is_active) AS customers`))[0];

    if (!n(p.properties)) {
      return [{ key: 'property.empty', label: 'Property register', state: 'skip', count: 0,
        detail: 'The property register is empty, so there is nothing to check yet. Load Suburbs, Streets and Properties from the setup wizard.',
        fixHref: '#/setup' }];
    }

    items.push(n(p.no_street)
      ? { key: 'property.noStreet', label: 'Properties with no street', state: 'warn', count: n(p.no_street),
          detail: `${num(p.no_street)} of ${num(p.properties)} properties are not linked to the street register. They still hold a written address, but they will not be found by a street search, they cannot be grouped by street for a works programme or a waste run, and any screen that offers "properties in this street" will not list them. Load Streets and re-run the property file — matched rows are updated, not duplicated.`,
          fixHref: '#/setup' }
      : { key: 'property.noStreet', label: 'Properties with no street', state: 'ok', count: 0,
          detail: `All ${num(p.properties)} properties are linked to the street register.` });

    items.push(n(p.no_owner)
      ? { key: 'property.noOwner', label: 'Properties with no current owner', state: n(p.no_owner) === n(p.properties) ? 'fail' : 'warn', count: n(p.no_owner),
          detail: `${num(p.no_owner)} of ${num(p.properties)} properties have nobody recorded as owner, ratepayer or agent. `
            + `A property with no owner has nobody to address a rate notice to, returns nothing from an owner search, cannot have a certificate issued against it, and cannot be claimed by a resident in the app. `
            + (n(p.no_owner) === n(p.properties)
              ? `That is every property in the register: the property and customer registers have both loaded and nothing joins them. Load the Property Ownership & Roles file.`
              : `Load the missing rows through Property Ownership & Roles.`),
          fixHref: '#/setup' }
      : { key: 'property.noOwner', label: 'Properties with no current owner', state: 'ok', count: 0,
          detail: `Every one of the ${num(p.properties)} properties has a current owner, ratepayer or agent.` });

    if (!n(p.assessments)) {
      items.push({ key: 'property.noAssessments', label: 'Rate assessments', state: 'skip', count: 0,
        detail: 'No rate assessments have been loaded, so the rate roll cannot be checked yet.', fixHref: '#/setup' });
    } else {
      // The consequence sentence used to end "and no ratepayer can see them in
      // the resident app". That is not true, and it is disprovable in thirty
      // seconds: the portal scopes My Rates on property.property_role — a
      // CURRENT owner/ratepayer link on the PROPERTY — and never reads
      // rate_assessment.ratepayer_customer_id, so a resident registers, claims
      // their property and sees the assessment and its balance perfectly well
      // while this item reports FAIL. An item a council can disprove is how the
      // whole checklist stops being read. What this column actually drives is
      // the staff side of the account: it is the customer every notice, dunning
      // letter, receipt and ledger line in rates.service is addressed to and
      // named on. The check reads the right column; only the words were wrong.
      items.push(n(p.no_ratepayer)
        ? { key: 'property.noRatepayer', label: 'Assessments with no ratepayer', state: 'fail', count: n(p.no_ratepayer),
            detail: `${num(p.no_ratepayer)} of ${num(p.assessments)} rate assessments name no ratepayer on the assessment itself. A rate notice, instalment reminder or overdue letter for those assessments has nobody to be addressed to and cannot be issued, and the ratepayer is blank everywhere the account appears to staff — the roll, the ledger, receipting and recovery. This does not stop residents seeing their own rates: the app scopes My Rates on the property's current owner/ratepayer roles, which is a separate link and is checked by "Properties with no current owner" above. Either the ratepayer column was not mapped when the roll was loaded, or the customers it named were not loaded first.`,
            fixHref: '#/setup' }
        : { key: 'property.noRatepayer', label: 'Assessments with no ratepayer', state: 'ok', count: 0,
            detail: `All ${num(p.assessments)} rate assessments name a ratepayer.` });

      items.push(n(p.no_category)
        ? { key: 'property.noCategory', label: 'Assessments with no rating category', state: 'fail', count: n(p.no_category),
            detail: `${num(p.no_category)} of ${num(p.assessments)} rate assessments have no rating category. Under the Local Government Act every parcel of rateable land must be categorised, and the levy is calculated from the category — so these assessments would be levied nothing at all.`,
            fixHref: '#/rates' }
        : { key: 'property.noCategory', label: 'Assessments with no rating category', state: 'ok', count: 0,
            detail: `Every rate assessment is categorised.` });
    }

    items.push({ key: 'property.customers', label: 'Customer register', state: n(p.customers) ? 'ok' : 'warn', count: n(p.customers),
      detail: n(p.customers)
        ? `${num(p.customers)} active customers — the people a rate notice is addressed to, a certificate is issued to and a resident account is claimed against.`
        : 'The customer register is empty. Nothing can own a property, be sent a notice or sign in to the resident app until customers are loaded.',
      fixHref: '#/setup' });

    return items;
  }

  // ---- 6. The org chart, which is what approvals hang off ------------------
  private async org(council: string): Promise<ReadinessItem[]> {
    const items: ReadinessItem[] = [];
    const o = (await this.q(council,
      `SELECT
         (SELECT count(*)::int FROM property.org_unit WHERE is_active) AS units,
         (SELECT count(*)::int FROM property."position" WHERE is_active) AS positions,
         (SELECT count(*)::int FROM property.employee WHERE status <> 'terminated') AS employees,
         (SELECT count(*)::int FROM property.org_unit u WHERE u.is_active AND u.manager_position_id IS NULL) AS unmanaged,
         (SELECT count(*)::int FROM property.employee e WHERE e.status <> 'terminated' AND e.position_id IS NULL) AS unplaced,
         (SELECT count(*)::int FROM property."position" WHERE is_active AND purchase_limit > 0) AS delegated,
         (SELECT count(*)::int FROM property."position" WHERE is_active AND approves_leave) AS leave_approvers`))[0];

    if (!n(o.positions)) {
      return [{
        key: 'org.empty', label: 'Organisation structure', state: 'fail', count: 0,
        detail: 'There are no positions in this system. Positions are what approvals route to: a purchase order goes to a position with a purchase limit, leave and timesheets go to a position that approves them, and acting delegations, rosters and payroll all reach a person through their position. With none, this council can approve nothing at all — and the failure looks like a permissions problem, which is where the days go. Load Organisation Units, then Positions, then Employees.',
        fixHref: '#/setup',
      }];
    }

    // A reporting-line cycle. Postgres finds it for us; the point of doing it
    // here as well as in the loader is that a cycle can be created by hand on a
    // screen afterwards, and it is just as fatal then.
    const cycle = (await this.q(council,
      `WITH RECURSIVE chain AS (
         SELECT p.id, p.reports_to_id, ARRAY[p.id] AS path, false AS looped
           FROM property."position" p WHERE p.is_active
         UNION ALL
         SELECT c.id, n.reports_to_id, c.path || n.id, n.id = ANY(c.path)
           FROM chain c JOIN property."position" n ON n.id = c.reports_to_id
          WHERE NOT c.looped AND array_length(c.path, 1) < 60)
       SELECT count(DISTINCT id)::int AS n,
              (SELECT string_agg(x.position_number, ' → ')
                 FROM (SELECT p2.position_number FROM chain c2
                        JOIN property."position" p2 ON p2.id = ANY(c2.path)
                        WHERE c2.looped LIMIT 6) x) AS example
         FROM chain WHERE looped`))[0];
    const looped = n(cycle?.n);
    items.push(looped
      ? { key: 'org.cycle', label: 'Reporting lines', state: 'fail', count: looped,
          detail: `${num(looped)} position(s) are their own manager, directly or through a chain${cycle.example ? ` (for example ${cycle.example})` : ''}. A reporting-line cycle does not send an approval to the wrong person — it sends it nowhere, forever, and the purchase order or leave request sits unapproved with no error to explain why. Give one position in each loop a manager outside it, or leave its Reports To blank.`,
          fixHref: '#/org' }
      : { key: 'org.cycle', label: 'Reporting lines', state: 'ok', count: 0,
          detail: `Every reporting line among the ${num(o.positions)} positions terminates. Approvals will route.` });

    items.push(n(o.unmanaged)
      ? { key: 'org.unmanaged', label: 'Org units with no manager', state: 'warn', count: n(o.unmanaged),
          detail: `${num(o.unmanaged)} of ${num(o.units)} organisation units have no manager position. Anything that escalates to "the manager of this unit" — an approval above a delegation limit, an unactioned service request, a leave request whose approver is themselves on leave — has nowhere to go from those units.`,
          fixHref: '#/org' }
      : { key: 'org.unmanaged', label: 'Org units with no manager', state: 'ok', count: 0,
          detail: `All ${num(o.units)} organisation units have a manager.` });

    items.push(n(o.unplaced)
      ? { key: 'org.unplaced', label: 'Employees with no position', state: 'warn', count: n(o.unplaced),
          detail: `${num(o.unplaced)} of ${num(o.employees)} current employees are not in a position. They cannot request leave, submit a timesheet or have anything approved, because all three route through the position rather than through the person.`,
          fixHref: '#/org' }
      : { key: 'org.unplaced', label: 'Employees with no position', state: 'ok', count: 0,
          detail: `All ${num(o.employees)} current employees are placed in a position.` });

    items.push(n(o.delegated)
      ? { key: 'org.delegations', label: 'Purchasing delegations', state: 'ok', count: n(o.delegated),
          detail: `${num(o.delegated)} position(s) carry a purchase limit, and ${num(o.leave_approvers)} can approve leave.` }
      : { key: 'org.delegations', label: 'Purchasing delegations', state: 'fail', count: 0,
          detail: `No position has a purchase limit. Every purchase order raised will need approval from somebody with a delegation, and nobody has one — so no purchase order can be approved. The limits come from the council's adopted delegations register.`,
          fixHref: '#/org' });

    return items;
  }

  // ---- 7. Do the opening balances tie? ------------------------------------
  private async ledger(council: string): Promise<ReadinessItem[]> {
    const items: ReadinessItem[] = [];
    const tb = (await this.q(council,
      `SELECT count(*)::int AS n, min(journal_number) AS journal, min(journal_date) AS dated,
              COALESCE(sum(total_debit),0) AS total
         FROM property.gl_journal WHERE source='migration-opening-tb' AND status='posted'`))[0];

    const bal = (await this.q(council,
      `WITH ctrl AS (
         SELECT a.code, COALESCE(SUM(e.debit) - SUM(e.credit), 0) AS net
           FROM property.gl_account a LEFT JOIN property.gl_entry e ON e.account_id = a.id
          WHERE a.code IN ('1200','1210','2100','1400','1450','1490')
          GROUP BY a.code)
       SELECT
         (SELECT round(net,2) FROM ctrl WHERE code='1200') AS gl_rates,
         (SELECT round(net,2) FROM ctrl WHERE code='1210') AS gl_ar,
         (SELECT round(abs(net),2) FROM ctrl WHERE code='2100') AS gl_ap,
         (SELECT round(COALESCE((SELECT net FROM ctrl WHERE code='1400'),0)
                     + COALESCE((SELECT net FROM ctrl WHERE code='1450'),0)
                     - COALESCE(-(SELECT net FROM ctrl WHERE code='1490'),0), 2)) AS gl_ppe,
         (SELECT round(COALESCE(SUM(balance),0),2) FROM property.rate_assessment WHERE is_active) AS sub_rates,
         (SELECT round(COALESCE(SUM(balance),0),2) FROM property.ar_debtor) AS sub_ar,
         (SELECT round(COALESCE(SUM(balance),0),2) FROM property.ap_creditor) AS sub_ap,
         (SELECT round(COALESCE(SUM(acquisition_cost - accumulated_depreciation),0),2) FROM property.asset WHERE status <> 'disposed') AS sub_ppe`))[0];

    if (!n(tb.n)) {
      items.push({
        key: 'ledger.trialBalance', label: 'Opening trial balance', state: 'warn', count: 0,
        detail: 'The council\'s own opening trial balance has not been loaded. The opening balances currently in the ledger were created as a side effect of the sub-ledger loads, each of which put its balancing figure into 3100 Accumulated Surplus — so the trial balance BALANCES and the equity in it is whatever made the arithmetic work, not the council\'s. Cash at bank, investments, borrowings, provisions, leave entitlements and restricted reserves are not in it at all. Load an Opening Trial Balance to replace that figure with the real one; the sub-ledgers will then be proved against it instead of creating it.',
        fixHref: '#/setup',
      });
    } else {
      items.push({
        key: 'ledger.trialBalance', label: 'Opening trial balance', state: 'ok', count: n(tb.n),
        detail: `The council's opening trial balance was posted as journal ${tb.journal} dated ${String(tb.dated).slice(0, 10)}, totalling ${n(tb.total).toFixed(2)}. It is the authority for every control account, and each sub-ledger is proved against it below rather than creating it.`,
        fixHref: '#/finance/journals',
      });
    }

    const compare = (key: string, label: string, gl: any, sub: any, what: string, fix: string): ReadinessItem => {
      const g = n(gl), s = n(sub);
      const diff = Math.round((s - g) * 100) / 100;
      if (!g && !s) {
        return { key, label, state: 'skip', count: 0,
          detail: `Nothing has been loaded into ${what} and the control account is empty, so there is nothing to tie.` };
      }
      return Math.abs(diff) < 0.01
        ? { key, label, state: 'ok', detail: `${what} total ${s.toFixed(2)} and the general ledger control account agrees to the cent.` }
        : { key, label, state: 'fail', count: Math.abs(diff),
            detail: `${what} total ${s.toFixed(2)} but the general ledger control account carries ${g.toFixed(2)} — out by ${Math.abs(diff).toFixed(2)}. `
              + `A sub-ledger that does not tie to its control account is the first thing an auditor tests, and the difference only grows once transactions start on top of it. `
              + `On a system that still holds the shipped sample data, part of this is sample balances that were never levied through the ledger; on a council's own data it is a real variance to find.`,
            fixHref: fix };
    };

    items.push(compare('ledger.rates', 'Rate debtors tie to the ledger', bal.gl_rates, bal.sub_rates, 'Rate assessment balances', '#/finance/journals'));
    items.push(compare('ledger.ar', 'Sundry debtors tie to the ledger', bal.gl_ar, bal.sub_ar, 'Sundry debtor balances', '#/finance/journals'));
    items.push(compare('ledger.ap', 'Creditors tie to the ledger', bal.gl_ap, bal.sub_ap, 'Creditor balances', '#/finance/journals'));
    items.push(compare('ledger.assets', 'Asset register ties to the ledger', bal.gl_ppe, bal.sub_ppe, 'Asset register carrying values', '#/finance/journals'));

    return items;
  }
}
