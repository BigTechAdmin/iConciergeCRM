import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CustomersService } from './customers.service';

/* =============================================================================
 * POSSIBLE DUPLICATE CUSTOMERS, AND MERGING THEM (14 November 2026, Changes
 * for Claude v4: "a report showing potential duplicated customers and allow for
 * merging of customers with keeping a customer of choice and merging other
 * related customer records to the customer being kept", with selections "to
 * enable selection of all records to merge or excluding certain records").
 *
 * THE REPORT finds groups of active customer records that look like the same
 * person or organisation. A pair is joined when they share:
 *
 *   an email address                      (strong)
 *   a mobile number, by its last nine digits (strong)
 *   a business name                       (strong)
 *   a name AND a property                 (medium: two John Smiths are not one
 *                                          person, two John Smiths on the same
 *                                          property very probably are)
 *
 * Pairs join into groups transitively (A shares an email with B, B a mobile
 * with C: one group of three), and each group carries the reasons it was found
 * and a score built from the same weights the merge screen's match rating
 * uses, so the report and the screen never disagree about how alike two
 * records are.
 *
 * A pair an officer has said is NOT a duplicate is never joined again
 * (property.customer_not_duplicate). That is how "excluding certain records"
 * outlasts the visit: a father and son at one address with one shared email
 * stay two customers, and stop being reported.
 *
 * THE MERGE is the one the merge screen already uses (CustomersService.merge),
 * group by group, so every related record (properties, requests, bookings,
 * payments, communications, everything that refers to a customer) moves to the
 * record being kept by the same catalogue-driven mover, with the same
 * councillor-register guard. A group that cannot be merged says why and the
 * other groups still go ahead: one refusal does not undo the rest.
 * ===========================================================================*/

type Row = {
  id: string; customerNumber: string | null; name: string; firstName: string | null; lastName: string | null;
  businessName: string | null; email: string | null; mobile: string | null; phone: string | null; kind: string; createdAt: string;
};

@Injectable()
export class DuplicateCustomersService {
  constructor(private readonly tenant: TenantService, private readonly customers: CustomersService) {}

  private static readonly WEIGHTS = { email: 35, mobile: 35, business: 20, nameProperty: 30 } as const;
  private static readonly LABELS: Record<string, string> = {
    email: 'Same email address', mobile: 'Same mobile number', business: 'Same business name', nameProperty: 'Same name on the same property',
  };

  async report(council: string, opts: { minScore?: number; limit?: number } = {}) {
    const minScore = Math.max(0, Math.min(100, Number(opts.minScore) || 0));
    const limit = Math.max(1, Math.min(500, Number(opts.limit) || 300));
    // Each kind of shared detail, as the groups of customer ids that share it.
    const shared = await this.tenant.query<any>(council, `
      WITH c AS (
        SELECT id, lower(btrim(email::text)) AS em,
               right(regexp_replace(COALESCE(mobile, ''), '[^0-9]', '', 'g'), 9) AS mob,
               lower(regexp_replace(btrim(COALESCE(business_name, '')), '\\s+', ' ', 'g')) AS biz,
               lower(regexp_replace(btrim(full_name), '\\s+', ' ', 'g')) AS nm
          FROM property.customer WHERE is_active
      )
      SELECT 'email' AS why, array_agg(id ORDER BY id) AS ids FROM c WHERE em IS NOT NULL AND em <> '' GROUP BY em HAVING count(*) BETWEEN 2 AND 25
      UNION ALL
      SELECT 'mobile', array_agg(id ORDER BY id) FROM c WHERE length(mob) = 9 GROUP BY mob HAVING count(*) BETWEEN 2 AND 25
      UNION ALL
      SELECT 'business', array_agg(id ORDER BY id) FROM c WHERE biz <> '' GROUP BY biz HAVING count(*) BETWEEN 2 AND 25
      UNION ALL
      SELECT 'nameProperty', array_agg(DISTINCT c.id) FROM c JOIN property.property_role r ON r.customer_id = c.id AND r.is_current
       GROUP BY c.nm, r.property_id HAVING count(DISTINCT c.id) BETWEEN 2 AND 25`);
    const excluded = new Set((await this.tenant.query<any>(council,
      `SELECT first_id AS a, second_id AS b FROM property.customer_not_duplicate`)).map((r: any) => `${r.a}|${r.b}`));
    const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

    // Union-find over every pair that is not excluded, remembering why each pair joined.
    const parent = new Map<string, string>();
    const find = (x: string): string => { let p = parent.get(x) ?? x; if (p !== x) { p = find(p); parent.set(x, p); } return p; };
    const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    const reasons = new Map<string, Set<string>>();   // pair key -> reasons
    for (const s of shared) {
      const ids: string[] = s.ids || [];
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const k = pairKey(ids[i], ids[j]);
        if (excluded.has(k)) continue;
        if (!parent.has(ids[i])) parent.set(ids[i], ids[i]);
        if (!parent.has(ids[j])) parent.set(ids[j], ids[j]);
        union(ids[i], ids[j]);
        if (!reasons.has(k)) reasons.set(k, new Set());
        reasons.get(k)!.add(s.why);
      }
    }
    const members = new Map<string, string[]>();
    for (const id of parent.keys()) { const r = find(id); if (!members.has(r)) members.set(r, []); members.get(r)!.push(id); }
    const allIds = Array.from(parent.keys());
    if (!allIds.length) return { groups: [], total: 0, generatedAt: new Date().toISOString() };

    const details = new Map<string, any>((await this.tenant.query<any>(council, `
      SELECT c.id, c.customer_number AS "customerNumber", c.full_name AS name, c.first_name AS "firstName", c.last_name AS "lastName",
             c.business_name AS "businessName", c.email::text AS email, c.mobile, c.phone, c.kind, c.created_at AS "createdAt",
             (SELECT p.formatted_address FROM property.property_role r JOIN property.property p ON p.id = r.property_id
               WHERE r.customer_id = c.id AND r.is_current ORDER BY r.start_date DESC LIMIT 1) AS address,
             (SELECT count(*)::int FROM property.property_role r WHERE r.customer_id = c.id AND r.is_current) AS properties,
             (SELECT count(*)::int FROM property.service_request s WHERE s.customer_id = c.id) AS requests
        FROM property.customer c WHERE c.id = ANY($1::uuid[])`, [allIds])).map((r: any) => [r.id, r]));

    const groups: any[] = [];
    for (const ids of members.values()) {
      if (ids.length < 2) continue;
      const why = new Set<string>(); let best = 0;
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const rs = reasons.get(pairKey(ids[i], ids[j]));
        if (!rs) continue;
        let score = 0;
        for (const r of rs) { why.add(r); score += (DuplicateCustomersService.WEIGHTS as any)[r] || 0; }
        best = Math.max(best, Math.min(100, score));
      }
      if (best < minScore) continue;
      const rows = ids.map((id) => details.get(id)).filter(Boolean)
        // The suggested record to keep: the one with the most attached to it,
        // then the oldest. Only a suggestion: the officer chooses.
        .sort((a: any, b: any) => (b.properties + b.requests) - (a.properties + a.requests) || String(a.createdAt).localeCompare(String(b.createdAt)));
      groups.push({
        key: rows.map((r: any) => r.id).sort().join('.').slice(0, 80),
        score: best, level: best >= 60 ? 'High' : best >= 35 ? 'Medium' : 'Low',
        reasons: Array.from(why).map((w) => DuplicateCustomersService.LABELS[w] || w),
        suggestedKeepId: rows[0]?.id || null,
        customers: rows.map((r: any) => ({
          id: r.id, customerNumber: r.customerNumber, name: r.name, kind: r.kind, email: r.email, mobile: r.mobile || r.phone || null,
          address: r.address || null, properties: r.properties, requests: r.requests, createdAt: r.createdAt,
        })),
      });
    }
    groups.sort((a, b) => b.score - a.score || b.customers.length - a.customers.length);
    return { groups: groups.slice(0, limit), total: groups.length, generatedAt: new Date().toISOString() };
  }

  /** Merge the chosen groups: each one into the record the officer chose to keep. */
  async mergeGroups(council: string, userId: string | null, permissions: string[], body: any) {
    const groups: Array<{ survivorId?: string; sourceIds?: string[] }> = Array.isArray(body?.groups) ? body.groups : [];
    if (!groups.length) throw new BadRequestException('Tick at least one group of customers to merge.');
    if (groups.length > 200) throw new BadRequestException('Merge at most 200 groups at a time.');
    const results: any[] = [];
    for (const g of groups) {
      const survivorId = String(g?.survivorId || '');
      const sourceIds = Array.from(new Set((g?.sourceIds || []).map(String))).filter((x) => x && x !== survivorId);
      if (!survivorId || !sourceIds.length) { results.push({ survivorId, merged: 0, ok: false, error: 'Choose the record to keep and at least one other record to merge into it.' }); continue; }
      try {
        await this.customers.merge(council, userId, permissions, survivorId, sourceIds);
        results.push({ survivorId, merged: sourceIds.length, ok: true });
      } catch (e: any) {
        results.push({ survivorId, merged: 0, ok: false, error: String(e?.response?.message || e?.message || e) });
      }
    }
    return { results, mergedGroups: results.filter((r) => r.ok).length, mergedRecords: results.reduce((t, r) => t + (r.ok ? r.merged : 0), 0) };
  }

  /** Say that the records in a group are NOT one customer, so the pairs are never reported again. */
  async markNotDuplicates(council: string, userId: string | null, body: any) {
    const ids: string[] = Array.from(new Set<string>((Array.isArray(body?.ids) ? body.ids : []).map(String))).filter(Boolean);
    if (ids.length < 2) throw new BadRequestException('Choose at least two customers that are not the same person.');
    if (ids.length > 25) throw new BadRequestException('Choose at most 25 customers at a time.');
    const reason = body?.reason ? String(body.reason).slice(0, 500) : null;
    let n = 0;
    await this.tenant.withUser(council, userId, async (c) => {
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const [a, b] = ids[i] < ids[j] ? [ids[i], ids[j]] : [ids[j], ids[i]];
        const r = await c.query(
          `INSERT INTO property.customer_not_duplicate (first_id, second_id, reason, decided_by) VALUES ($1::uuid, $2::uuid, $3, $4)
           ON CONFLICT (first_id, second_id) DO NOTHING`, [a, b, reason, userId]);
        n += r.rowCount || 0;
      }
    });
    return { recorded: n };
  }
}
