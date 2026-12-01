import { Controller, Get, Module } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, hasPermission } from '../auth/auth.decorators';
import { TenantService } from '../database/tenant.service';
import { ModulesService } from '../config/modules.service';

/* =============================================================================
 * THE OVERVIEW ON HOME (build 61, the design brief's "start of day" surface).
 *
 * A few figures an officer can act on, a status count, a six-month trend, and
 * what they themselves changed most recently. Every part is computed only for
 * an officer who holds the permission its own register asks for: an officer
 * without rates.view gets no rates figure at all, not a zero. Recent activity is
 * the officer's OWN changes, so it shows nobody else's work and no record data,
 * only which kind of record and when.
 * ========================================================================== */
type Card = { key: string; label: string; value: number; money: boolean; sub: string | null; open: { nav: string; tab?: string }; perm: string };

@Controller('api/overview')
export class OverviewController {
  constructor(private readonly tenant: TenantService, private readonly modules: ModulesService) {}

  @Get()
  async get(@Council() council: string, @CurrentUser() user: any) {
    const perms: string[] = user?.permissions || [];
    /* The permission, and that the council runs the module: a module switched off shows nothing here. */
    const allowed = (p: string) => perms.includes('*') || hasPermission(perms, p);
    const on = async (mod: string) => { try { return await this.modules.staffOn(council, mod); } catch { return false; } };
    const canRates = allowed('rates.view') && await on('rates');
    const canRequests = allowed('requests.view') && await on('requests');
    const canAr = allowed('receivables.view') && await on('finance');
    const can = (p: string) => (p === 'rates.view' ? canRates : p === 'requests.view' ? canRequests : p === 'receivables.view' ? canAr : false);
    const one = async (sql: string, params: any[] = []) => (await this.tenant.query<any>(council, sql, params).catch(() => [] as any[]))[0] || {};
    const cards: Card[] = [];
    let trend: { label: string; months: Array<{ month: string; amount: number }> } | null = null;
    let requestsByStatus: Array<{ status: string; count: number; color: string | null; open: boolean }> | null = null;

    if (can('rates.view')) {
      const r = await one(`SELECT COALESCE(sum(balance) FILTER (WHERE balance > 0), 0)::float AS owed, count(*) FILTER (WHERE balance > 0)::int AS n
                             FROM property.rate_assessment WHERE is_active`);
      cards.push({ key: 'rates', label: 'Outstanding rates', value: Number(r.owed || 0), money: true, sub: `${r.n || 0} assessment${r.n === 1 ? '' : 's'} owing`, open: { nav: 'rates' }, perm: 'rates.view' });
      const m = await one(`SELECT COALESCE(sum(amount), 0)::float AS amt FROM property.rate_receipt
                            WHERE receipt_date >= date_trunc('month', current_date) AND COALESCE(status, '') NOT IN ('reversed', 'cancelled', 'declined')`);
      cards.push({ key: 'collected', label: 'Rates collected this month', value: Number(m.amt || 0), money: true, sub: null, open: { nav: 'rates' }, perm: 'rates.view' });
      const rows = await this.tenant.query<any>(council,
        `SELECT to_char(g.m, 'YYYY-MM') AS month, COALESCE(sum(r.amount), 0)::float AS amount
           FROM generate_series(date_trunc('month', current_date) - interval '5 months', date_trunc('month', current_date), interval '1 month') g(m)
           LEFT JOIN property.rate_receipt r ON date_trunc('month', r.receipt_date) = g.m AND COALESCE(r.status, '') NOT IN ('reversed', 'cancelled', 'declined')
          GROUP BY g.m ORDER BY g.m`).catch(() => [] as any[]);
      trend = { label: 'Rates collected by month', months: rows.map((x: any) => ({ month: x.month, amount: Number(x.amount) })) };
    }
    if (can('requests.view')) {
      const s = await one(`SELECT count(*) FILTER (WHERE st.is_open)::int AS open,
                                  count(*) FILTER (WHERE st.is_open AND r.due_date < now())::int AS overdue
                             FROM property.service_request r JOIN property.sr_status st ON st.id = r.status_id
                            WHERE r.deleted_at IS NULL AND NOT r.is_draft`);
      cards.push({ key: 'requests', label: 'Open service requests', value: Number(s.open || 0), money: false, sub: `${s.overdue || 0} overdue`, open: { nav: 'servicerequests', tab: 'search' }, perm: 'requests.view' });
      requestsByStatus = (await this.tenant.query<any>(council,
        `SELECT st.name AS status, st.color, st.is_open AS open, count(r.id)::int AS count
           FROM property.sr_status st LEFT JOIN property.service_request r ON r.status_id = st.id AND r.deleted_at IS NULL AND NOT r.is_draft
          WHERE st.is_active GROUP BY st.id ORDER BY st.sort_order, st.name`).catch(() => [] as any[]))
        .map((x: any) => ({ status: x.status, color: x.color || null, open: !!x.open, count: Number(x.count) }));
    }
    if (can('receivables.view')) {
      const a = await one(`SELECT COALESCE(sum(balance), 0)::float AS owed, count(*) FILTER (WHERE due_date < current_date)::int AS overdue
                             FROM property.ar_invoice WHERE balance > 0.005 AND status NOT IN ('cancelled', 'paid')`);
      cards.push({ key: 'receivables', label: 'Debtors outstanding', value: Number(a.owed || 0), money: true, sub: `${a.overdue || 0} invoice${a.overdue === 1 ? '' : 's'} overdue`, open: { nav: 'ar', tab: 'dashboard' }, perm: 'receivables.view' });
    }

    /* The officer's own most recent changes: the kind of record and when, nothing more. */
    const uid = /^[0-9a-f-]{36}$/i.test(String(user?.id || '')) ? user.id : null;
    const recent = uid ? (await this.tenant.query<any>(council,
      `SELECT entity_table AS "table", action, changed_at AS at FROM audit.audit_log
        WHERE changed_by = $1 AND entity_table NOT IN ('session', 'app_session', 'user_session', 'login_attempt')
        ORDER BY changed_at DESC LIMIT 8`, [uid]).catch(() => [] as any[])).map((x: any) => ({
          what: humanTable(String(x.table)), action: String(x.action || '').toLowerCase(), at: x.at })) : [];

    return { cards, trend, requestsByStatus, recent, generatedAt: new Date().toISOString() };
  }
}

/** "rate_assessment" as "Rate assessment", for the recent list. */
export function humanTable(t: string): string {
  const s = t.replace(/^(sr_|ar_|ap_|gl_)/, (m) => ({ 'sr_': 'Service request ', 'ar_': 'Receivables ', 'ap_': 'Payables ', 'gl_': 'Ledger ' } as any)[m]).replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

@Module({ controllers: [OverviewController] })
export class OverviewModule {}
