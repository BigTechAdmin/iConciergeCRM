import { BadRequestException } from '@nestjs/common';

/* =============================================================================
 * TRACKING CATEGORIES (build 52, Changes v15; migration 0513)
 *
 * Line-level tags on journal, bill, invoice, order, requisition and payroll
 * lines (Fund, Grant, Asset, Ward, Work type, Fleet, and any a council adds),
 * beside the four-part account number and without changing it.
 *
 *   Rules        each natural account says, per category, whether the tag is
 *                hidden, optional or required, and may give a default.
 *   Validation   a line posted without a required tag, with a value that is
 *                switched off, or dated outside the value's validity, is refused.
 *   Funds        the FUND values that are the ledger's own funds set the line's
 *                fund, so the existing interfund balancing keeps each fund in
 *                balance; any other value of a category that balances per value
 *                (Developer Contributions, say) must balance within the journal.
 *   Flow-through tags are copied from an order to its bill, and from a bill,
 *                an invoice and a pay run to the ledger.
 *
 * Functions take a database client so each runs inside its caller's transaction.
 * ========================================================================== */
export type LineType = 'GL' | 'AP' | 'AR' | 'PO' | 'REQ' | 'PAYROLL';
/** A line's tags as sent: { FUND: 'WATER', GRANT: '<uuid>' } or [{ category, value }]. */
export type TrackingInput = Record<string, string | null | undefined> | Array<{ category: string; value: string | null }> | null | undefined;
/** Resolved: category id to value id. */
export type TrackingMap = Map<string, string>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The FUND values that are the ledger's own funds. */
const CORE_FUND: Record<string, string> = { GENERAL: 'general', WATER: 'water', SEWER: 'sewer', DWM: 'dwm' };

interface Cat { id: string; code: string; name: string; is_active: boolean; balance_per_value: boolean }
interface Val { id: string; category_id: string; code: string; description: string; valid_from: string | null; valid_to: string | null; is_active: boolean; source: string | null }

async function cats(c: any): Promise<Cat[]> {
  return (await c.query(`SELECT id::text, code, name, is_active, balance_per_value FROM property.tracking_category`).catch(() => ({ rows: [] }))).rows;
}

/** Normalises what a caller sent into category id to value id, refusing what cannot be found. */
export async function resolveTracking(c: any, raw: TrackingInput, label = 'A line'): Promise<TrackingMap> {
  const out: TrackingMap = new Map();
  if (!raw) return out;
  const pairs: Array<[string, string]> = Array.isArray(raw)
    ? raw.filter((p) => p && p.value).map((p) => [String(p.category), String(p.value)])
    : Object.entries(raw).filter(([, v]) => v != null && String(v).trim() !== '').map(([k, v]) => [k, String(v)]);
  if (!pairs.length) return out;
  const all = await cats(c);
  for (const [catKey, valKey] of pairs) {
    const cat = all.find((x) => x.id === catKey || x.code === catKey.toUpperCase());
    if (!cat) throw new BadRequestException(`${label}: there is no tracking category ${catKey}.`);
    const v = (await c.query(`SELECT id::text FROM property.tracking_value WHERE category_id=$1 AND (${UUID.test(valKey) ? 'id=$2::uuid' : 'upper(code)=upper($2)'})`, [cat.id, valKey])).rows[0];
    if (!v) throw new BadRequestException(`${label}: ${cat.name} has no value ${valKey}.`);
    out.set(cat.id, v.id);
  }
  return out;
}

/** The rules for a set of natural accounts. */
export async function rulesFor(c: any, accountIds: string[]) {
  const ids = [...new Set(accountIds.filter(Boolean))];
  if (!ids.length) return new Map<string, Array<{ categoryId: string; requirement: string; defaultValueId: string | null }>>();
  const rows = (await c.query(
    `SELECT r.natural_account_id::text AS a, r.category_id::text AS cat, r.requirement, r.default_value_id::text AS d
       FROM property.account_tracking_rule r JOIN property.tracking_category k ON k.id=r.category_id
      WHERE k.is_active AND r.natural_account_id = ANY($1::uuid[])`, [ids]).catch(() => ({ rows: [] }))).rows;
  const m = new Map<string, Array<{ categoryId: string; requirement: string; defaultValueId: string | null }>>();
  for (const r of rows) { const l = m.get(r.a) || []; l.push({ categoryId: r.cat, requirement: r.requirement, defaultValueId: r.d }); m.set(r.a, l); }
  return m;
}

/**
 * Prepares the lines of a journal: resolves each line's tags, adds the account's
 * defaults, drops hidden ones, and, when `enforce` is set, refuses a missing
 * required tag. A value switched off, or dated outside its validity on the
 * journal's date, is always refused. A FUND value that is one of the ledger's
 * funds sets the line's fund. Each line gets `_tracking` (a TrackingMap).
 */
export async function prepareLines(c: any, lines: any[], date: string, enforce: boolean) {
  const anyTracking = lines.some((l) => l.tracking && (Array.isArray(l.tracking) ? l.tracking.length : Object.keys(l.tracking).length));
  const rules = await rulesFor(c, lines.map((l) => String(l.accountId || '')));
  if (!anyTracking && !rules.size) return;
  const all = await cats(c);
  const byId = new Map(all.map((k) => [k.id, k]));
  const vals = new Map<string, Val>();
  const val = async (id: string) => {
    if (!vals.has(id)) vals.set(id, (await c.query(`SELECT id::text, category_id::text, code, description, valid_from::text, valid_to::text, is_active, source FROM property.tracking_value WHERE id=$1`, [id])).rows[0]);
    return vals.get(id)!;
  };
  const acctName = new Map<string, string>();
  if (rules.size) for (const r of (await c.query(`SELECT id::text, code, name FROM property.gl_account WHERE id = ANY($1::uuid[])`, [[...rules.keys()]])).rows) acctName.set(r.id, `${r.code} ${r.name}`);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const label = l.narration ? `"${l.narration}"` : `Line ${i + 1}`;
    const map = l._tracking instanceof Map ? l._tracking as TrackingMap : await resolveTracking(c, l.tracking, label);
    const rs = rules.get(String(l.accountId || '')) || [];
    for (const r of rs) {
      if (r.requirement === 'HIDDEN') { map.delete(r.categoryId); continue; }
      if (!map.has(r.categoryId) && r.defaultValueId) map.set(r.categoryId, r.defaultValueId);
      if (enforce && r.requirement === 'REQUIRED' && !map.has(r.categoryId)) {
        throw new BadRequestException(`${label}: ${acctName.get(String(l.accountId)) || 'its account'} needs a ${byId.get(r.categoryId)?.name || 'tracking'} tag.`);
      }
    }
    for (const [catId, valueId] of map) {
      const v = await val(valueId);
      const cat = byId.get(catId);
      if (!v || v.category_id !== catId) throw new BadRequestException(`${label}: a ${cat?.name || 'tracking'} value does not belong to that category.`);
      if (!v.is_active) throw new BadRequestException(`${label}: ${cat?.name} ${v.code} (${v.description}) is switched off and cannot be used.`);
      if ((v.valid_from && date < v.valid_from) || (v.valid_to && date > v.valid_to)) {
        throw new BadRequestException(`${label}: ${cat?.name} ${v.code} (${v.description}) is valid ${v.valid_from || 'from the start'} to ${v.valid_to || 'no end'}, and this is dated ${date}.`);
      }
      if (cat?.code === 'FUND' && CORE_FUND[v.code.toUpperCase()] && !l.fund) l.fund = CORE_FUND[v.code.toUpperCase()];
    }
    l._tracking = map;
  }
}

/** Each value of a category that balances per value, other than the ledger's own funds, must balance in the journal. */
export async function checkValueBalance(c: any, lines: any[], autoTag = false) {
  const all = await cats(c);
  const balancing = new Set(all.filter((k) => k.balance_per_value).map((k) => k.id));
  if (!balancing.size) return;
  /* A bill, an invoice or a pay run whose coded lines all carry one value: the
     other side (the creditor or debtor control, the bank, the payables) is in
     the same fund, so it takes the same tag. A journal a person keys is tagged
     by them, line by line. */
  if (autoTag) for (const catId of balancing) {
    const used = new Set<string>();
    for (const l of lines) { const v = (l._tracking as TrackingMap | undefined)?.get(catId); if (v) used.add(v); }
    if (used.size !== 1) continue;
    const only = [...used][0];
    const core = (await c.query(`SELECT code FROM property.tracking_value WHERE id=$1`, [only])).rows[0];
    if (core && CORE_FUND[String(core.code).toUpperCase()]) continue;
    for (const l of lines) { if (!l._tracking) l._tracking = new Map(); if (!(l._tracking as TrackingMap).has(catId)) (l._tracking as TrackingMap).set(catId, only); }
  }
  const net = new Map<string, number>();
  for (const l of lines) {
    const map: TrackingMap | undefined = l._tracking;
    if (!map) continue;
    for (const [catId, valueId] of map) {
      if (!balancing.has(catId)) continue;
      net.set(valueId, Math.round(((net.get(valueId) || 0) + Number(l.debit || 0) - Number(l.credit || 0)) * 100) / 100);
    }
  }
  for (const [valueId, n] of net) {
    if (Math.abs(n) < 0.005) continue;
    const v = (await c.query(`SELECT v.code, v.description, k.name FROM property.tracking_value v JOIN property.tracking_category k ON k.id=v.category_id WHERE v.id=$1`, [valueId])).rows[0];
    if (v && CORE_FUND[String(v.code).toUpperCase()]) continue;   // balanced by the interfund lines
    throw new BadRequestException(`The lines tagged ${v?.name || 'Fund'} ${v?.code} (${v?.description}) do not balance: debits and credits differ by ${Math.abs(n).toFixed(2)}. Tag the balancing line with the same value.`);
  }
}

/** Saves a line's tags, replacing any it had. */
export async function saveTracking(c: any, type: LineType, lineId: string, map: TrackingMap | null | undefined) {
  if (!lineId) return;
  await c.query(`DELETE FROM property.transaction_line_tracking WHERE line_type=$1 AND line_id=$2`, [type, lineId]);
  if (!map || !map.size) return;
  for (const [catId, valueId] of map) {
    await c.query(`INSERT INTO property.transaction_line_tracking (line_type, line_id, category_id, value_id) VALUES ($1,$2,$3,$4)`, [type, lineId, catId, valueId]);
  }
}

/** The tags on some lines, keyed by line id: { FUND: 'WATER', ... } (codes). */
export async function trackingOf(c: any, type: LineType, ids: string[]): Promise<Map<string, Record<string, string>>> {
  const out = new Map<string, Record<string, string>>();
  const list = ids.filter(Boolean);
  if (!list.length) return out;
  const rows = (await c.query(
    `SELECT t.line_id::text AS id, k.code AS cat, v.code AS val FROM property.transaction_line_tracking t
       JOIN property.tracking_category k ON k.id=t.category_id JOIN property.tracking_value v ON v.id=t.value_id
      WHERE t.line_type=$1 AND t.line_id = ANY($2::uuid[])`, [type, list]).catch(() => ({ rows: [] }))).rows;
  for (const r of rows) { const o = out.get(r.id) || {}; o[r.cat] = r.val; out.set(r.id, o); }
  return out;
}

/** Copies one line's tags to another (order to bill, bill to ledger). */
export async function copyTracking(c: any, fromType: LineType, fromId: string, toType: LineType, toId: string) {
  if (!fromId || !toId) return;
  await c.query(`INSERT INTO property.transaction_line_tracking (line_type, line_id, category_id, value_id)
                 SELECT $3, $4, category_id, value_id FROM property.transaction_line_tracking WHERE line_type=$1 AND line_id=$2
                 ON CONFLICT (line_type, line_id, category_id) DO NOTHING`, [fromType, fromId, toType, toId]);
}

/** Codes form of a TrackingMap, for grouping lines that share the same tags. */
export function trackingKey(t: TrackingInput): string {
  if (!t) return '';
  const pairs = Array.isArray(t) ? t.map((p) => [p.category, p.value]) : Object.entries(t);
  return pairs.filter(([, v]) => v).map(([k, v]) => `${String(k).toUpperCase()}=${v}`).sort().join(';');
}
