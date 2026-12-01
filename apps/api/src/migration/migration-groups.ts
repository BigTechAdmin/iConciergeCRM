/* =============================================================================
 * THE ORDER OF SET UP YOUR COUNCIL (build 50, Changes v13)
 *
 * "Regroup and order the steps by data relationships and import order."
 *
 * The steps are grouped by what they describe, in the order a council's data
 * hangs together: the ledger's code structure first (everything after it is
 * coded to it), then the land, then the people and who owns what, then the rate
 * roll that hangs off both, then the money, the assets, the works, the
 * organisation and its budgets, and the registers and services last.
 *
 * Within that, the order is a DEPENDENCY order and not a list kept by hand:
 * every step comes after every step it depends on (its loader's dependsOn),
 * whatever group either is in. So adding a loader, or a dependency, can never
 * put a step before the data it needs. db/mlr50test.js checks it for every step.
 * ===========================================================================*/
import type { LoaderDefinition } from './loader.types';

export type MigrationGroup = { key: string; label: string; keys?: string[]; modules?: string[] };

export const MIGRATION_GROUPS: MigrationGroup[] = [
  { key: 'ledger', label: 'The ledger: accounts, cost centres and projects', keys: ['accounts', 'cost_centres', 'gl_projects', 'gl_sub_projects', 'trialbalance', 'gl_history'] },
  { key: 'land', label: 'The land: suburbs, streets, properties and parcels', keys: ['suburbs', 'streets', 'property', 'parcels', 'property_parcel_links', 'valuations', 'property_attributes'] },
  { key: 'people', label: 'Customers, and who owns what', keys: ['customer', 'customer_contacts', 'ownership', 'parcel_owners'] },
  { key: 'rates', label: 'Rates and water', keys: ['direct_debits'], modules: ['rates', 'water'] },
  { key: 'money', label: 'Debtors, creditors, purchasing and fees', keys: ['debtors', 'ar_invoices', 'trust_holdings', 'creditors', 'ap_invoices', 'fees'], modules: ['procurement'] },
  { key: 'assets', label: 'Assets, reserves, investments, loans and grants', keys: ['reserves', 'investments', 'borrowings', 'grants'], modules: ['assets'] },
  { key: 'works', label: 'Works, plant and the store', modules: ['jobs', 'plant', 'stores'] },
  { key: 'organisation', label: 'The council, the Org Structure, staff and payroll', modules: ['governance', 'people'] },
  { key: 'budgets', label: 'Budgets', keys: ['budget', 'budget_amendments'] },
  { key: 'community', label: 'Venues, contributions, community grants and contracts', modules: ['venue', 'planning', 'community', 'contracts'] },
  { key: 'registers', label: 'Cemeteries, leases and the legal register', modules: ['registers'] },
  { key: 'service', label: 'Customer service: requests, knowledge, letters and appointments', modules: ['requests', 'kb', 'appointments', 'messaging'] },
  { key: 'regulatory', label: 'Permits, parking, waste, health, pools and fire safety', modules: ['permits', 'parking', 'waste', 'health', 'poolfire'] },
  { key: 'paper', label: 'Documents, and the old system\'s archive', keys: ['documents', 'legacy_archive'] },
];
export const OTHER_GROUP: MigrationGroup = { key: 'other', label: 'Everything else' };

export function groupOf(d: Pick<LoaderDefinition, 'key' | 'module'>): MigrationGroup {
  return MIGRATION_GROUPS.find((g) => g.keys?.includes(d.key))
    || MIGRATION_GROUPS.find((g) => !!d.module && g.modules?.includes(d.module))
    || OTHER_GROUP;
}

/** The steps in load order: by group, then by their own order, and never
 *  before anything they depend on. */
export function loadOrder<T extends Pick<LoaderDefinition, 'key' | 'module' | 'order' | 'dependsOn'>>(defs: T[]): Array<T & { group: string; groupLabel: string }> {
  const rank = (d: T) => { const g = groupOf(d); const i = MIGRATION_GROUPS.indexOf(g); return i < 0 ? MIGRATION_GROUPS.length : i; };
  const present = new Set(defs.map((d) => d.key));
  const placed = new Set<string>();
  const out: Array<T & { group: string; groupLabel: string }> = [];
  const pending = [...defs].sort((a, b) => rank(a) - rank(b) || a.order - b.order || a.key.localeCompare(b.key));
  while (pending.length) {
    const i = pending.findIndex((d) => (d.dependsOn ?? []).every((k) => !present.has(k) || placed.has(k)));
    const d = pending.splice(i < 0 ? 0 : i, 1)[0];       // a cycle cannot happen; if it ever did, the order still completes
    placed.add(d.key);
    const g = groupOf(d);
    out.push({ ...d, group: g.key, groupLabel: g.label });
  }
  return out;
}
