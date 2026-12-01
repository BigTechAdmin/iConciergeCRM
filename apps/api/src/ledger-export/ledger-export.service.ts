import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * EXPORTS FOR ANOTHER FINANCE SYSTEM (BR-E04; migration 0353)
 *
 * The general ledger, the debtor master and the receipts, in a layout the
 * council's other system imports. A profile names each column's heading, the
 * LGERP field in it and its format; the fields each kind offers are a fixed
 * list, so a profile can never reach a column it should not.
 * ========================================================================== */
const FIELDS: Record<string, Record<string, string>> = {
  gl: {
    journal_number: 'j.journal_number', journal_date: 'j.journal_date', period_code: 'j.period_code', period_no: 'j.period_no',
    account_code: 'a.code', account_name: 'a.name', cost_centre_code: 'cc.code', job_number: 'jb.job_number',
    debit: 'e.debit', credit: 'e.credit', amount: '(e.debit - e.credit)', narration: "COALESCE(e.narration, j.narration)",
    source: 'j.source', fund: 'j.fund', category: 'j.category_code',
  },
  debtors: {
    debtor_number: 'd.debtor_number', name: 'd.name', abn: 'd.abn', email: 'd.email', phone: 'd.phone',
    postal_line1: 'd.postal_line1', postal_line2: 'd.postal_line2', postal_suburb: 'd.postal_suburb', postal_state: 'd.postal_state',
    postal_postcode: 'd.postal_postcode', terms_days: 'd.terms_days', balance: 'd.balance', customer_number: 'c.customer_number',
  },
  receipts: {
    council_receipt: 't.council_receipt', processed_on: 'COALESCE(t.processed_on, t.created_at)', amount: 't.amount', gst_amount: 't.gst_amount',
    surcharge_amount: 't.surcharge_amount', method: 't.method', customer_number: 'c.customer_number', module_code: 't.module_code',
    regarding: 't.regarding', payment_for: 't.payment_for', bank_receipt: 't.bank_receipt', journal_number: 'j.journal_number', action: 't.action',
  },
};
const AMOUNT: Record<string, string> = { gl: 'amount', debtors: 'balance', receipts: 'amount' };
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

@Injectable()
export class LedgerExportService {
  constructor(private readonly tenant: TenantService) {}

  async profiles(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT code, name, target, kind, columns, delimiter, header_row AS "headerRow", confirmed, notes, updated_at AS "updatedAt",
              (SELECT max(run_at) FROM property.ledger_export_run r WHERE r.profile=p.code) AS "lastRunAt"
         FROM property.ledger_export_profile p ORDER BY kind, name`);
    return { profiles: rows, fields: Object.fromEntries(Object.entries(FIELDS).map(([k, v]) => [k, Object.keys(v)])) };
  }

  async saveProfile(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim();
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(code)) throw new BadRequestException('A profile code is lower-case letters, numbers and underscores.');
    const kind = String(dto.kind || '');
    if (!FIELDS[kind]) throw new BadRequestException('A profile exports the general ledger, debtors or receipts.');
    const cols = Array.isArray(dto.columns) ? dto.columns : [];
    if (!cols.length || cols.length > 60) throw new BadRequestException('A profile has between 1 and 60 columns.');
    for (const c of cols) {
      const f = String(c?.field || '');
      if (!String(c?.header ?? '').length && dto.headerRow !== false) throw new BadRequestException('Every column needs a heading.');
      if (!f.startsWith('const:') && !FIELDS[kind][f]) throw new BadRequestException(`"${f}" is not a field a ${kind} export offers.`);
      if (c.format && !['dd/mm/yyyy', 'yyyy-mm-dd', 'yyyymmdd', 'cents'].includes(c.format)) throw new BadRequestException(`"${c.format}" is not a format LGERP writes.`);
    }
    const delim = dto.delimiter === '\t' || dto.delimiter === '|' ? dto.delimiter : ',';
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.ledger_export_profile (code, name, target, kind, columns, delimiter, header_row, confirmed, notes)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)
         ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, target=EXCLUDED.target, kind=EXCLUDED.kind, columns=EXCLUDED.columns,
           delimiter=EXCLUDED.delimiter, header_row=EXCLUDED.header_row, confirmed=EXCLUDED.confirmed, notes=EXCLUDED.notes, updated_at=now()`,
        [code, String(dto.name || code).slice(0, 120), String(dto.target || 'technologyone').slice(0, 40), kind,
         JSON.stringify(cols.map((x: any) => ({ header: String(x.header ?? ''), field: String(x.field), ...(x.format ? { format: x.format } : {}) }))),
         delim, dto.headerRow !== false, dto.confirmed === true, dto.notes || null]);
      return { code };
    });
  }

  private fmt(v: any, format?: string) {
    if (v == null) return '';
    if (v instanceof Date || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && format)) {
      const d = new Date(v); const iso = isNaN(d.getTime()) ? String(v).slice(0, 10) : d.toISOString().slice(0, 10);
      if (format === 'dd/mm/yyyy') return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
      if (format === 'yyyymmdd') return iso.replace(/-/g, '');
      return iso;
    }
    if (format === 'cents') return String(Math.round(Number(v) * 100));
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return String(v);
  }

  /** Run a profile over a date range. Returns the file and logs the run. */
  async run(council: string, user: string | null, code: string, q: { from?: string; to?: string }) {
    const [p] = await this.tenant.query<any>(council, `SELECT * FROM property.ledger_export_profile WHERE code=$1`, [code]);
    if (!p) throw new NotFoundException('That export profile does not exist.');
    const from = isDate(q.from) ? q.from! : null, to = isDate(q.to) ? q.to! : null;
    if (p.kind !== 'debtors' && (!from || !to)) throw new BadRequestException('Give the date range to export, from and to.');
    const F = FIELDS[p.kind];
    const cols: any[] = p.columns;
    const sel = Object.entries(F).map(([k, sql]) => `${sql} AS "${k}"`).join(', ');
    let rows: any[];
    if (p.kind === 'gl') {
      rows = await this.tenant.query<any>(council,
        `SELECT ${sel} FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
           LEFT JOIN property.gl_cost_centre cc ON cc.id=e.cost_centre_id LEFT JOIN property.job jb ON jb.id=e.job_id
          WHERE j.status<>'draft' AND j.journal_date BETWEEN $1 AND $2 ORDER BY j.journal_date, j.journal_number, e.debit DESC`, [from, to]);
    } else if (p.kind === 'debtors') {
      rows = await this.tenant.query<any>(council,
        `SELECT ${sel} FROM property.ar_debtor d LEFT JOIN property.customer c ON c.id=d.customer_id WHERE d.is_active ORDER BY d.debtor_number`);
    } else {
      rows = await this.tenant.query<any>(council,
        `SELECT ${sel} FROM property.payment_transaction t LEFT JOIN property.customer c ON c.id=t.customer_id LEFT JOIN property.gl_journal j ON j.id=t.gl_journal_id
          WHERE t.status='approved' AND COALESCE(t.processed_on, t.created_at)::date BETWEEN $1 AND $2 ORDER BY COALESCE(t.processed_on, t.created_at), t.council_receipt`, [from, to]);
    }
    const d = p.delimiter;
    const cell = (v: string) => (v.includes(d) || /["\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines: string[] = [];
    if (p.header_row) lines.push(cols.map((c) => cell(String(c.header))).join(d));
    for (const r of rows) lines.push(cols.map((c) => cell(String(c.field).startsWith('const:') ? String(c.field).slice(6) : this.fmt(r[c.field], c.format))).join(d));
    const body = lines.join('\r\n') + '\r\n';
    const sha = createHash('sha256').update(body).digest('hex');
    const total = Math.round(rows.reduce((t, r) => t + Number(r[AMOUNT[p.kind]] || 0), 0) * 100) / 100;
    const prior = (await this.tenant.query<any>(council, `SELECT run_at FROM property.ledger_export_run WHERE profile=$1 AND sha256=$2 ORDER BY run_at DESC LIMIT 1`, [code, sha]))[0];
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.ledger_export_run (profile, date_from, date_to, rows, total, sha256, run_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [code, from, to, rows.length, total, sha, user && /^[0-9a-f-]{36}$/i.test(user) ? user : null]));
    const ext = d === '\t' ? 'txt' : 'csv';
    return { name: `${code}-${from || 'all'}-${to || 'all'}.${ext}`, body, rows: rows.length, total, sha256: sha, sameAsEarlier: prior ? prior.run_at : null, confirmed: p.confirmed };
  }

  runs(council: string, code: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.date_from AS "from", r.date_to AS "to", r.rows, r.total, r.sha256, r.run_at AS "runAt",
              (SELECT display_name FROM platform.app_user u WHERE u.id=r.run_by) AS "runBy"
         FROM property.ledger_export_run r WHERE r.profile=$1 ORDER BY r.run_at DESC LIMIT 100`, [code]);
  }
}
