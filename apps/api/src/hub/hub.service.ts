import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ModulesService } from '../config/modules.service';
import { hasPermission } from '../auth/auth.decorators';

/* =============================================================================
 * THE PROPERTY AS THE HUB, AND ONE NAME AND ADDRESS REGISTER
 *
 * Requirements list v0.1, Release 1, M04.
 *
 *   WP14.01, WP14.05  A creditor and an employee are linked to the same person
 *                     or organisation on the name and address register
 *                     (property.customer) that debtors, owners, applicants and
 *                     animal owners already point at. One change of address is
 *                     then one change.
 *   WP14.02           One summary of everything the council holds about a
 *                     property: owners, rates, applications, permits, animals,
 *                     infringements, orders, pools, fire safety, food premises,
 *                     leases and bonds, water, debtors. Each section counts what
 *                     is there and opens the module it lives in.
 *   WP14.04           The land registry's address for each parcel, compared with
 *                     the property's street address, with every difference listed
 *                     for an officer to fix or accept.
 *   WP14.07           Rating reviews raised by planning, building, subdivision
 *                     and pool decisions (database triggers, migration 0342),
 *                     worked here by the rating team.
 *
 * WHO SEES WHAT. The summary is drawn per section, and a section is left out
 * entirely when the officer cannot open its module or the council has switched
 * the module off. Left out, not emptied: an empty section would tell an officer
 * without Animals access that the property has no dogs, which may not be true.
 * The response lists what was withheld by name only, so the screen can say so.
 * ========================================================================== */

type Sec = {
  key: string; label: string; module: string; perm: string; nav: string; tab?: string;
  count: string; rows: string; open?: string;
};

const RECENT = 10;

/* Each section is one count and one list over the same WHERE, keyed on $1 the
   property id. `open` is the condition for the "current" figure the summary
   leads with (an open application, an unpaid notice). */
const SECTIONS: Sec[] = [
  {
    key: 'owners', label: 'Owners and occupiers', module: 'property', perm: 'property.view', nav: 'property',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE r.is_current) AS open FROM property.property_role r WHERE r.property_id=$1`,
    rows: `SELECT r.id, c.id AS "customerId", c.customer_number AS ref, c.full_name AS name, r.role, r.ownership_share AS share,
                  r.start_date AS "from", r.end_date AS "to", r.is_current AS current, r.is_primary AS primary
             FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id
            WHERE r.property_id=$1 ORDER BY r.is_current DESC, r.is_primary DESC NULLS LAST, r.start_date DESC NULLS LAST LIMIT ${RECENT}`,
  },
  {
    key: 'rates', label: 'Rates', module: 'rates', perm: 'rates.view', nav: 'rates',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE a.is_active) AS open, COALESCE(sum(a.balance) FILTER (WHERE a.is_active),0) AS amount
              FROM property.rate_assessment a WHERE a.property_id=$1`,
    rows: `SELECT a.id, a.assessment_number AS ref, a.rating_category AS category, a.rateable_value AS "rateableValue",
                  a.balance, a.status, a.is_active AS current
             FROM property.rate_assessment a WHERE a.property_id=$1 ORDER BY a.is_active DESC, a.created_at DESC LIMIT ${RECENT}`,
  },
  {
    key: 'planning', label: 'Development and building applications', module: 'planning', perm: 'planning.view', nav: 'planning',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE a.determination_date IS NULL) AS open
              FROM property.da_application a
             WHERE a.property_id=$1 OR a.id IN (SELECT application_id FROM property.da_application_property WHERE property_id=$1)`,
    rows: `SELECT a.id, a.application_number AS ref, t.code AS type, a.description, a.lodged_date AS lodged,
                  a.determination, a.determination_date AS determined, s.name AS status
             FROM property.da_application a LEFT JOIN property.da_application_type t ON t.id=a.type_id
             LEFT JOIN property.da_status s ON s.id=a.status_id
            WHERE a.property_id=$1 OR a.id IN (SELECT application_id FROM property.da_application_property WHERE property_id=$1)
            ORDER BY a.lodged_date DESC NULLS LAST, a.application_number DESC LIMIT ${RECENT}`,
  },
  {
    key: 'permits', label: 'Permits', module: 'permits', perm: 'permits.view', nav: 'permits',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE p.status NOT IN ('draft','refused','expired','cancelled')) AS open
              FROM property.permit p WHERE p.property_id=$1`,
    rows: `SELECT p.id, p.permit_number AS ref, pt.name AS type, p.status, p.applicant_name AS holder,
                  p.start_date AS "from", p.expiry_date AS "to"
             FROM property.permit p LEFT JOIN property.permit_type pt ON pt.id=p.permit_type_id
            WHERE p.property_id=$1 ORDER BY p.created_at DESC LIMIT ${RECENT}`,
  },
  {
    key: 'animals', label: 'Animals', module: 'animals', perm: 'animals.view', nav: 'animals',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE a.status='active') AS open FROM property.animal a WHERE a.property_id=$1`,
    rows: `SELECT a.id, a.animal_number AS ref, a.species, a.name, a.breed, a.status
             FROM property.animal a WHERE a.property_id=$1 ORDER BY (a.status='active') DESC, a.created_at DESC LIMIT ${RECENT}`,
  },
  {
    key: 'infringements', label: 'Infringement notices', module: 'infringements', perm: 'infringements.view', nav: 'infringements',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE i.paid_at IS NULL AND i.withdrawn_at IS NULL AND i.cautioned_at IS NULL) AS open,
                   COALESCE(sum(i.amount) FILTER (WHERE i.paid_at IS NULL AND i.withdrawn_at IS NULL AND i.cautioned_at IS NULL),0) AS amount
              FROM property.infringement i WHERE i.property_id=$1`,
    rows: `SELECT i.id, i.notice_number AS ref, i.status, i.offence_at AS "offenceAt", i.amount, i.due_date AS due
             FROM property.infringement i WHERE i.property_id=$1 ORDER BY i.offence_at DESC NULLS LAST LIMIT ${RECENT}`,
  },
  {
    key: 'orders', label: 'Orders and notices', module: 'orders', perm: 'orders.view', nav: 'orders',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE o.stage IN ('intention','given') AND COALESCE(o.compliance,'pending') NOT IN ('complied')) AS open
              FROM property.regulatory_order o WHERE o.property_id=$1`,
    rows: `SELECT o.id, o.order_number AS ref, o.stage, o.compliance, o.act, o.provision, o.requires_what AS requires
             FROM property.regulatory_order o WHERE o.property_id=$1 ORDER BY o.order_number DESC LIMIT ${RECENT}`,
  },
  {
    key: 'pools', label: 'Swimming pools', module: 'poolfire', perm: 'poolfire.view', nav: 'poolfire',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE p.status='active') AS open FROM property.pool p WHERE p.property_id=$1`,
    rows: `SELECT p.id, p.pool_number AS ref, p.pool_kind AS kind, p.status, p.next_due_on AS "nextDue", p.state_register_ref AS "stateRef"
             FROM property.pool p WHERE p.property_id=$1 ORDER BY (p.status='active') DESC, p.created_at DESC LIMIT ${RECENT}`,
  },
  {
    key: 'firesafety', label: 'Fire safety', module: 'poolfire', perm: 'poolfire.view', nav: 'firesafety',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE b.status='active') AS open FROM property.fire_safety_building b WHERE b.property_id=$1`,
    rows: `SELECT b.id, b.building_number AS ref, b.name, b.building_class AS class, b.status, b.statement_due_on AS "statementDue"
             FROM property.fire_safety_building b WHERE b.property_id=$1 ORDER BY b.created_at DESC LIMIT ${RECENT}`,
  },
  {
    key: 'premises', label: 'Food and health premises', module: 'health', perm: 'health.view', nav: 'health',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE p.status='active') AS open FROM property.premises p WHERE p.property_id=$1`,
    rows: `SELECT p.id, p.premises_number AS ref, p.trading_name AS name, p.premises_kind AS kind, p.status, p.next_due_on AS "nextDue"
             FROM property.premises p WHERE p.property_id=$1 ORDER BY p.created_at DESC LIMIT ${RECENT}`,
  },
  {
    key: 'leases', label: 'Leases, licences and bonds held', module: 'registers', perm: 'registers.view', nav: 'registers',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE l.state IN ('current','holdover')) AS open,
                   COALESCE(sum(l.bond_amount) FILTER (WHERE l.bond_held),0) AS amount
              FROM property.lease_agreement l WHERE l.property_id=$1`,
    rows: `SELECT l.id, l.reference AS ref, l.kind, l.title, l.lessee_name AS lessee, l.state, l.start_date AS "from",
                  l.end_date AS "to", l.bond_amount AS bond, l.bond_held AS "bondHeld"
             FROM property.lease_agreement l WHERE l.property_id=$1 ORDER BY l.start_date DESC NULLS LAST LIMIT ${RECENT}`,
  },
  {
    key: 'water', label: 'Water', module: 'water', perm: 'water.view', nav: 'water',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE w.status='active') AS open, COALESCE(sum(w.balance),0) AS amount
              FROM property.water_account w WHERE w.property_id=$1`,
    rows: `SELECT w.id, w.account_number AS ref, w.supply_kind AS kind, w.status, w.balance, w.connected_date AS connected
             FROM property.water_account w WHERE w.property_id=$1 ORDER BY w.created_at DESC LIMIT ${RECENT}`,
  },
  {
    /* Sundry debts of whoever owns the property now. Not debts "of the
       property" (there is no such thing in the ledger), so the label says whose. */
    key: 'debtors', label: 'Sundry debts of the current owners', module: 'finance', perm: 'receivables.view', nav: 'ar', tab: 'invoices',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE i.balance>0) AS open, COALESCE(sum(i.balance) FILTER (WHERE i.balance>0),0) AS amount
              FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id
             WHERE d.customer_id IN (SELECT customer_id FROM property.property_role WHERE property_id=$1 AND is_current)
               AND i.status<>'draft'`,
    rows: `SELECT i.id, i.invoice_number AS ref, d.name AS debtor, i.invoice_date AS date, i.description, i.total, i.balance, i.status
             FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id
            WHERE d.customer_id IN (SELECT customer_id FROM property.property_role WHERE property_id=$1 AND is_current)
              AND i.status<>'draft'
            ORDER BY (i.balance>0) DESC, i.invoice_date DESC LIMIT ${RECENT}`,
  },
  {
    /* Money held in trust (migration 0345): held against this property, or for
       whoever owns it now. Bonds taken through Fees and lease bonds are on the
       register by themselves. */
    key: 'trust', label: 'Money held in trust', module: 'finance', perm: 'receivables.view', nav: 'ar', tab: 'trust',
    count: `SELECT count(*) AS n, count(*) FILTER (WHERE t.status='held') AS open, COALESCE(sum(t.amount) FILTER (WHERE t.status='held'),0) AS amount
              FROM property.trust_holding t
             WHERE t.property_id=$1 OR t.customer_id IN (SELECT customer_id FROM property.property_role WHERE property_id=$1 AND is_current)`,
    rows: `SELECT t.id, t.reference AS ref, t.kind, t.description, t.amount, t.status, t.received_date AS date
             FROM property.trust_holding t
            WHERE t.property_id=$1 OR t.customer_id IN (SELECT customer_id FROM property.property_role WHERE property_id=$1 AND is_current)
            ORDER BY (t.status='held') DESC, t.received_date DESC LIMIT ${RECENT}`,
  },
];

/* ---- Address comparison ----------------------------------------------------- */

const WORDS: Record<string, string> = {
  ST: 'STREET', RD: 'ROAD', AVE: 'AVENUE', AV: 'AVENUE', DR: 'DRIVE', CT: 'COURT', CRT: 'COURT', PL: 'PLACE',
  CRES: 'CRESCENT', CR: 'CRESCENT', CL: 'CLOSE', LN: 'LANE', HWY: 'HIGHWAY', PDE: 'PARADE', TCE: 'TERRACE',
  BVD: 'BOULEVARD', BLVD: 'BOULEVARD', CCT: 'CIRCUIT', GR: 'GROVE', GRV: 'GROVE', WY: 'WAY', SQ: 'SQUARE',
  ESP: 'ESPLANADE', PKWY: 'PARKWAY', ACCS: 'ACCESS', MT: 'MOUNT', NTH: 'NORTH', STH: 'SOUTH', E: 'EAST', W: 'WEST',
  N: 'NORTH', S: 'SOUTH', U: 'UNIT', LVL: 'LEVEL', L: 'LEVEL', SHP: 'SHOP',
};
export function addressTokens(s: string | null | undefined): string[] {
  if (!s) return [];
  return s.toUpperCase().replace(/[.,]/g, ' ').replace(/\//g, ' / ').replace(/[^A-Z0-9/ -]/g, ' ')
    .split(/\s+/).filter(Boolean).map((t) => WORDS[t] || t);
}
/** What differs between two addresses, in words an officer can act on. Empty when
    they are the same address written two ways ("9 Poplar Ave" and "9 POPLAR AVENUE"). */
export function compareAddresses(street: string | null, registry: string | null): string[] {
  const a = addressTokens(street), b = addressTokens(registry);
  const out: string[] = [];
  const num = (t: string[]) => t.filter((x) => /\d/.test(x) && !/^\d{4}$/.test(x)).join(' ');
  const post = (t: string[]) => t.filter((x) => /^\d{4}$/.test(x)).pop() || '';
  if (num(a) !== num(b)) out.push(`Number: ${num(a) || 'none'} in the street address, ${num(b) || 'none'} in the land registry`);
  if (post(a) && post(b) && post(a) !== post(b)) out.push(`Postcode: ${post(a)} in the street address, ${post(b)} in the land registry`);
  const words = (t: string[]) => t.filter((x) => !/\d/.test(x) && x !== '/' && x !== '-' && !STATES.has(x));
  const wa = words(a), wb = words(b);
  const onlyA = wa.filter((x) => !wb.includes(x)), onlyB = wb.filter((x) => !wa.includes(x));
  if (onlyA.length || onlyB.length) {
    out.push(`Words: ${onlyA.length ? onlyA.join(' ') : 'nothing'} only in the street address, ${onlyB.length ? onlyB.join(' ') : 'nothing'} only in the land registry`);
  }
  return out;
}
const STATES = new Set(['NSW', 'VIC', 'QLD', 'WA', 'SA', 'TAS', 'ACT', 'NT']);

const REVIEW_STATUSES = ['changed', 'no_change'];

@Injectable()
export class HubService {
  constructor(private readonly tenant: TenantService, private readonly modules: ModulesService) {}

  private async visible(council: string, perms: string[]) {
    const out: Sec[] = []; const withheld: string[] = [];
    for (const s of SECTIONS) {
      if (hasPermission(perms, s.perm) && (await this.modules.staffOn(council, s.module))) out.push(s);
      else withheld.push(s.label);
    }
    return { out, withheld };
  }

  /* ---- WP14.02 The property summary --------------------------------------- */
  async summary(council: string, perms: string[], propertyId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(propertyId)) throw new BadRequestException('That is not a property.');
    const [p] = await this.tenant.query<any>(council,
      `SELECT p.id, p.property_number AS ref, p.formatted_address AS address, p.status, p.owners_display AS owners,
              p.title_display AS title, cl.label AS classification
         FROM property.property p LEFT JOIN meta.lookup_value cl ON cl.id=p.classification_id WHERE p.id=$1`, [propertyId]);
    if (!p) throw new NotFoundException('That property is not on this council’s register.');
    const { out, withheld } = await this.visible(council, perms);
    const sections: any[] = [];
    for (const s of out) {
      const [n] = await this.tenant.query<any>(council, s.count, [propertyId]);
      const rows = Number(n.n) ? await this.tenant.query<any>(council, s.rows, [propertyId]) : [];
      sections.push({
        key: s.key, label: s.label, nav: s.nav, tab: s.tab || null,
        total: Number(n.n), current: Number(n.open ?? 0), amount: n.amount == null ? null : Number(n.amount),
        rows, more: Math.max(0, Number(n.n) - rows.length),
      });
    }
    const [align] = hasPermission(perms, 'property.view')
      ? await this.tenant.query<any>(council, `SELECT state, differences, checked_at AS "checkedAt" FROM property.address_alignment WHERE property_id=$1`, [propertyId])
      : [];
    const reviews = hasPermission(perms, 'rates.view') && (await this.modules.staffOn(council, 'rates'))
      ? await this.tenant.query<any>(council,
          `SELECT id, source, source_ref AS ref, reason, raised_at AS "raisedAt" FROM property.rating_review
            WHERE property_id=$1 AND status='open' ORDER BY raised_at`, [propertyId])
      : [];
    return { property: p, sections, withheld, address: align || null, ratingReviews: reviews };
  }

  /* ---- WP14.01 / WP14.05 Creditors and employees on the register ---------- */
  private kind(k: string) {
    if (k === 'creditor') return { table: 'property.ap_creditor', perm: 'finance.edit', view: 'finance.view', name: `name`, ref: 'creditor_number', who: 'creditor' };
    if (k === 'employee') return { table: 'property.employee', perm: 'people.edit', view: 'people.view', name: `first_name || ' ' || last_name`, ref: 'employee_number', who: 'employee' };
    throw new BadRequestException('A link is for a creditor or an employee.');
  }

  /** Who on the register this creditor or employee might be. Never the creditor's
      bank details or the employee's tax file number: a match is on name, ABN and
      email only, and that is all it returns. */
  async matches(council: string, perms: string[], kind: string, id: string) {
    const k = this.kind(kind);
    if (!hasPermission(perms, k.view)) throw new ForbiddenException(`You cannot open this ${k.who}.`);
    const [r] = await this.tenant.query<any>(council,
      `SELECT id, ${k.ref} AS ref, ${k.name} AS name, email, ${kind === 'creditor' ? 'abn' : 'NULL::text AS abn'}, customer_id AS "customerId"
         FROM ${k.table} WHERE id=$1`, [id]);
    if (!r) throw new NotFoundException(`That ${k.who} does not exist.`);
    const abn = (r.abn || '').replace(/\D/g, '');
    const candidates = await this.tenant.query<any>(council,
      `SELECT c.id, c.customer_number AS ref, c.full_name AS name, c.kind, c.email, c.abn,
              concat_ws(', ', c.postal_line1, c.postal_suburb, c.postal_state, c.postal_postcode) AS postal,
              ARRAY_REMOVE(ARRAY[
                CASE WHEN $2<>'' AND regexp_replace(COALESCE(c.abn,''),'\\D','','g')=$2 THEN 'ABN' END,
                CASE WHEN $3<>'' AND lower(c.email)=lower($3) THEN 'email' END,
                CASE WHEN lower(c.full_name)=lower($1) THEN 'name' END], NULL) AS "matchedOn"
         FROM property.customer c
        WHERE c.is_active AND c.merged_into_id IS NULL AND c.erased_at IS NULL
          AND (($2<>'' AND regexp_replace(COALESCE(c.abn,''),'\\D','','g')=$2)
            OR ($3<>'' AND lower(c.email)=lower($3))
            OR lower(c.full_name)=lower($1))
        ORDER BY ($2<>'' AND regexp_replace(COALESCE(c.abn,''),'\\D','','g')=$2) DESC, (lower(c.email)=lower($3)) DESC, c.full_name
        LIMIT 20`, [String(r.name || '').trim(), abn, String(r.email || '').trim()]);
    const linked = r.customerId
      ? (await this.tenant.query<any>(council, `SELECT id, customer_number AS ref, full_name AS name, kind, email FROM property.customer WHERE id=$1`, [r.customerId]))[0] || null
      : null;
    return { record: { id: r.id, ref: r.ref, name: r.name, email: r.email, abn: r.abn }, linked, candidates };
  }

  async link(council: string, user: string | null, perms: string[], kind: string, id: string, customerId: string | null) {
    const k = this.kind(kind);
    if (!hasPermission(perms, k.perm)) throw new ForbiddenException(`Linking a ${k.who} to the register needs ${k.perm}.`);
    return this.tenant.withUser(council, user, async (c) => {
      if (customerId) {
        const [cu] = (await c.query(`SELECT id, is_active, merged_into_id, erased_at FROM property.customer WHERE id=$1`, [customerId])).rows;
        if (!cu) throw new NotFoundException('That person or organisation is not on the register.');
        if (cu.merged_into_id) throw new BadRequestException('That record was merged into another. Link to the one it was merged into.');
        if (!cu.is_active || cu.erased_at) throw new BadRequestException('That record is inactive or erased and cannot be linked.');
      }
      const r = await c.query(`UPDATE ${k.table} SET customer_id=$2, updated_at=now() WHERE id=$1 RETURNING id`, [id, customerId]);
      if (!r.rowCount) throw new NotFoundException(`That ${k.who} does not exist.`);
      return { id, customerId };
    });
  }

  /** Everywhere one person or organisation appears, for the modules this officer
      can open. The roles they hold, never the detail behind them. */
  async customerRoles(council: string, perms: string[], customerId: string) {
    const [cu] = await this.tenant.query<any>(council, `SELECT id, customer_number AS ref, full_name AS name, kind FROM property.customer WHERE id=$1`, [customerId]);
    if (!cu) throw new NotFoundException('That person or organisation is not on the register.');
    const roles: Array<{ key: string; label: string; nav: string; rows: any[] }> = [];
    const add = async (key: string, label: string, module: string, perm: string, nav: string, sql: string) => {
      if (!hasPermission(perms, perm) || !(await this.modules.staffOn(council, module))) return;
      const rows = await this.tenant.query<any>(council, sql, [customerId]);
      if (rows.length) roles.push({ key, label, nav, rows });
    };
    await add('owner', 'Owner or occupier', 'property', 'property.view', 'property',
      `SELECT p.id, p.property_number AS ref, p.formatted_address AS name, r.role AS detail
         FROM property.property_role r JOIN property.property p ON p.id=r.property_id WHERE r.customer_id=$1 AND r.is_current ORDER BY 2 LIMIT 50`);
    await add('ratepayer', 'Ratepayer', 'rates', 'rates.view', 'rates',
      `SELECT a.id, a.assessment_number AS ref, p.formatted_address AS name, NULL AS detail
         FROM property.rate_assessment a LEFT JOIN property.property p ON p.id=a.property_id WHERE a.ratepayer_customer_id=$1 AND a.is_active ORDER BY 2 LIMIT 50`);
    await add('debtor', 'Sundry debtor', 'finance', 'receivables.view', 'ar',
      `SELECT d.id, d.debtor_number AS ref, d.name, NULL AS detail FROM property.ar_debtor d WHERE d.customer_id=$1 ORDER BY 2 LIMIT 50`);
    await add('creditor', 'Creditor', 'finance', 'finance.view', 'ap',
      `SELECT cr.id, cr.creditor_number AS ref, cr.name, NULL AS detail FROM property.ap_creditor cr WHERE cr.customer_id=$1 ORDER BY 2 LIMIT 50`);
    await add('employee', 'Employee', 'people', 'people.view', 'people',
      `SELECT e.id, e.employee_number AS ref, e.first_name || ' ' || e.last_name AS name, e.status AS detail FROM property.employee e WHERE e.customer_id=$1 ORDER BY 2 LIMIT 50`);
    await add('applicant', 'Applicant', 'planning', 'planning.view', 'planning',
      `SELECT a.id, a.application_number AS ref, a.description AS name, a.determination AS detail
         FROM property.da_application a WHERE a.applicant_customer_id=$1 OR a.owner_customer_id=$1 ORDER BY a.lodged_date DESC NULLS LAST LIMIT 50`);
    await add('animal', 'Animal owner', 'animals', 'animals.view', 'animals',
      `SELECT a.id, a.animal_number AS ref, COALESCE(a.name, a.species) AS name, a.status AS detail FROM property.animal a WHERE a.customer_id=$1 ORDER BY 2 LIMIT 50`);
    await add('permit', 'Permit holder', 'permits', 'permits.view', 'permits',
      `SELECT p.id, p.permit_number AS ref, p.description AS name, p.status AS detail FROM property.permit p WHERE p.applicant_customer_id=$1 ORDER BY p.created_at DESC LIMIT 50`);
    await add('trust', 'Money held in trust for them', 'finance', 'receivables.view', 'ar',
      `SELECT t.id, t.reference AS ref, t.description AS name, t.status AS detail FROM property.trust_holding t WHERE t.customer_id=$1 ORDER BY t.received_date DESC LIMIT 50`);
    await add('lessee', 'Lessee or licensee', 'registers', 'registers.view', 'registers',
      `SELECT l.id, l.reference AS ref, l.title AS name, l.state AS detail FROM property.lease_agreement l WHERE l.lessee_customer_id=$1 ORDER BY 2 LIMIT 50`);
    return { customer: cu, roles };
  }

  /* ---- WP14.04 The land registry's address -------------------------------- */
  /** Record what the land registry calls each parcel. Rows name the parcel by its
      LPI lot id or by parcel number; a row naming no parcel is reported back. */
  async loadRegistry(council: string, user: string | null, rows: any[], source: string) {
    if (!Array.isArray(rows) || !rows.length) throw new BadRequestException('Send the rows to load: each a parcel and its registry address.');
    if (rows.length > 100000) throw new BadRequestException('Load at most 100,000 rows at a time.');
    const src = String(source || 'import').slice(0, 120);
    const unmatched: any[] = []; let loaded = 0;
    await this.tenant.withUser(council, user, async (c) => {
      for (const r of rows) {
        const addr = String(r.address || r.registryAddress || '').trim();
        const key = String(r.lpiLotId || r.parcelNumber || r.parcel || '').trim();
        if (!addr || !key) { unmatched.push({ ...r, why: 'A row needs a parcel and an address.' }); continue; }
        const u = await c.query(
          `UPDATE property.parcel SET registry_address=$2, registry_address_source=$3
            WHERE (lpi_lot_id=$1 OR parcel_number=$1 OR formatted_title=$1) AND superseded_by_transaction_id IS NULL`, [key, addr.slice(0, 400), src]);
        if (u.rowCount) loaded += u.rowCount; else unmatched.push({ ...r, why: 'No current parcel has that lot or parcel number.' });
      }
    });
    const checked = await this.checkAlignment(council, user);
    return { loaded, unmatched: unmatched.slice(0, 500), unmatchedCount: unmatched.length, ...checked };
  }

  /** Compare every property's street address with its parcels' registry address.
      A difference already accepted stays accepted while both addresses stay as
      they were; a change to either asks again. */
  async checkAlignment(council: string, user: string | null, propertyId?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.id, p.formatted_address AS street,
              (SELECT string_agg(DISTINCT pa.registry_address, ' | ') FROM property.property_parcel pp
                 JOIN property.parcel pa ON pa.id=pp.parcel_id
                WHERE pp.property_id=p.id AND pa.registry_address IS NOT NULL AND pa.superseded_by_transaction_id IS NULL) AS registry,
              al.state AS prior, al.street_address AS "priorStreet", al.registry_address AS "priorRegistry"
         FROM property.property p LEFT JOIN property.address_alignment al ON al.property_id=p.id
        WHERE ($1::uuid IS NULL OR p.id=$1) AND COALESCE(p.status,'active') = 'active'`, [propertyId || null]);
    const counts: Record<string, number> = { matched: 0, mismatch: 0, accepted: 0, no_registry_address: 0, no_street_address: 0 };
    await this.tenant.withUser(council, user, async (c) => {
      for (const r of rows) {
        let state: string; let diffs: string[] = [];
        if (!r.registry) state = 'no_registry_address';
        else if (!r.street) state = 'no_street_address';
        else {
          /* A property on several parcels matches if any one of them does. */
          const each = String(r.registry).split(' | ').map((x) => compareAddresses(r.street, x));
          diffs = each.find((d) => !d.length) ? [] : each[0];
          state = diffs.length ? 'mismatch' : 'matched';
        }
        if (state === 'mismatch' && r.prior === 'accepted' && r.priorStreet === r.street && r.priorRegistry === r.registry) state = 'accepted';
        counts[state]++;
        if (state === 'no_registry_address' && !r.prior) continue;
        await c.query(
          `INSERT INTO property.address_alignment (property_id, state, street_address, registry_address, differences, checked_at)
           VALUES ($1,$2,$3,$4,$5,now())
           ON CONFLICT (property_id) DO UPDATE SET state=EXCLUDED.state, street_address=EXCLUDED.street_address,
             registry_address=EXCLUDED.registry_address, differences=EXCLUDED.differences, checked_at=now(),
             accepted_by=CASE WHEN EXCLUDED.state='accepted' THEN property.address_alignment.accepted_by END,
             accepted_at=CASE WHEN EXCLUDED.state='accepted' THEN property.address_alignment.accepted_at END,
             accepted_reason=CASE WHEN EXCLUDED.state='accepted' THEN property.address_alignment.accepted_reason END`,
          [r.id, state, r.street, r.registry, diffs]);
      }
    });
    return { checked: rows.length, counts };
  }

  async alignmentList(council: string, state?: string) {
    const st = state && ['mismatch', 'accepted', 'matched', 'no_street_address'].includes(state) ? state : 'mismatch';
    const rows = await this.tenant.query<any>(council,
      `SELECT al.property_id AS "propertyId", p.property_number AS ref, al.street_address AS "streetAddress",
              al.registry_address AS "registryAddress", al.differences, al.checked_at AS "checkedAt",
              al.accepted_reason AS "acceptedReason", al.accepted_at AS "acceptedAt"
         FROM property.address_alignment al JOIN property.property p ON p.id=al.property_id
        WHERE al.state=$1 ORDER BY p.property_number LIMIT 5000`, [st]);
    const counts = await this.tenant.query<any>(council, `SELECT state, count(*)::int AS n FROM property.address_alignment GROUP BY state`);
    return { state: st, rows, counts: Object.fromEntries(counts.map((x: any) => [x.state, x.n])) };
  }

  /** Accept a difference that is right: a corner lot the registry names by its
      other street, a rural number the registry does not carry. Needs a reason. */
  async acceptAlignment(council: string, user: string | null, propertyId: string, reason: string) {
    const why = String(reason || '').trim();
    if (why.length < 5) throw new BadRequestException('Say why the difference is right, so the next officer does not fix it back.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.address_alignment SET state='accepted', accepted_by=$2, accepted_at=now(), accepted_reason=$3
          WHERE property_id=$1 AND state='mismatch' RETURNING property_id`, [propertyId, user, why.slice(0, 1000)]);
      if (!r.rowCount) throw new BadRequestException('That property has no address difference waiting.');
      return { propertyId, state: 'accepted' };
    });
  }

  /* ---- WP14.07 Rating reviews --------------------------------------------- */
  async reviews(council: string, status?: string) {
    const st = status && ['open', 'changed', 'no_change', 'all'].includes(status) ? status : 'open';
    return this.tenant.query<any>(council,
      `SELECT r.id, r.source, r.source_ref AS ref, r.reason, r.status, r.outcome, r.raised_at AS "raisedAt", r.resolved_at AS "resolvedAt",
              r.property_id AS "propertyId", p.property_number AS "propertyRef", p.formatted_address AS address,
              r.assessment_id AS "assessmentId", a.assessment_number AS assessment, a.rating_category AS category, a.rateable_value AS "rateableValue"
         FROM property.rating_review r LEFT JOIN property.property p ON p.id=r.property_id
         LEFT JOIN property.rate_assessment a ON a.id=r.assessment_id
        WHERE ($1='all' OR r.status=$1) ORDER BY r.raised_at DESC LIMIT 2000`, [st]);
  }

  /** When a review is raised: the cost threshold, and whether planning and pool
      decisions raise one at all. Kept on the rates settings row. */
  async reviewSettings(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT review_cost_threshold AS "costThreshold", review_on_planning AS "onPlanning", review_on_pools AS "onPools" FROM property.rates_settings WHERE id=1`);
    return s || { costThreshold: 100000, onPlanning: true, onPools: true };
  }
  async saveReviewSettings(council: string, user: string | null, dto: any) {
    const t = dto.costThreshold === undefined ? undefined : Number(dto.costThreshold);
    if (t !== undefined && (!Number.isFinite(t) || t < 0)) throw new BadRequestException('The cost threshold is an amount of zero or more.');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.rates_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
      await c.query(
        `UPDATE property.rates_settings SET review_cost_threshold=COALESCE($1, review_cost_threshold),
           review_on_planning=COALESCE($2, review_on_planning), review_on_pools=COALESCE($3, review_on_pools), updated_at=now() WHERE id=1`,
        [t ?? null, typeof dto.onPlanning === 'boolean' ? dto.onPlanning : null, typeof dto.onPools === 'boolean' ? dto.onPools : null]);
    });
    return this.reviewSettings(council);
  }

  async raiseReview(council: string, user: string | null, dto: any) {
    const reason = String(dto.reason || '').trim();
    if (!dto.propertyId) throw new BadRequestException('Name the property to review.');
    if (reason.length < 5) throw new BadRequestException('Say what may have changed.');
    return this.tenant.withUser(council, user, async (c) => {
      const [p] = (await c.query(`SELECT id FROM property.property WHERE id=$1`, [dto.propertyId])).rows;
      if (!p) throw new NotFoundException('That property is not on this council’s register.');
      const [r] = (await c.query(`SELECT property.raise_rating_review($1,'manual',NULL,NULL,$2) AS id`, [dto.propertyId, reason.slice(0, 1000)])).rows;
      return { id: r.id };
    });
  }

  async resolveReview(council: string, user: string | null, id: string, dto: any) {
    const status = String(dto.status || '');
    const outcome = String(dto.outcome || '').trim();
    if (!REVIEW_STATUSES.includes(status)) throw new BadRequestException('A review ends as changed or no change.');
    if (outcome.length < 3) throw new BadRequestException('Record what was decided, so the property file shows it.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.rating_review SET status=$2, outcome=$3, resolved_at=now(), resolved_by=$4
          WHERE id=$1 AND status='open' RETURNING id`, [id, status, outcome.slice(0, 2000), user]);
      if (!r.rowCount) throw new BadRequestException('That review is not open.');
      return { id, status };
    });
  }
}
