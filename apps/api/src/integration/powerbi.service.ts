import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * POWER BI AND THE DATA WAREHOUSE FEED (the Market Leadership Requirements,
 * ML-29)
 *
 * The reporting schema (reporting.*) is the semantic layer: one read-only view
 * per subject, catalogued in reporting.catalogue, readable by the
 * lgerp_reporting database role and nothing else. This adds the two things a
 * council's BI team asks for on day one:
 *
 *   1. powerQuery(): a Power Query (M) script with one query per view, ready
 *      to paste into Power BI Desktop's Advanced Editor (or save as a .pq
 *      file), connecting through the PostgreSQL connector as lgerp_reporting.
 *      The server and database are parameters, so the same script serves
 *      test and production.
 *   2. feed(): an incremental extract for a data warehouse: the rows of one
 *      view changed since a point in time, in pages, keyed on the view's
 *      updated_at (or created_at) column and its id, so a nightly job can pull
 *      only what changed and resume after a failure from the last key it saved.
 * ===========================================================================*/
const VIEW = /^[a-z][a-z0-9_]{1,62}$/;

@Injectable()
export class PowerBiService {
  constructor(private readonly tenant: TenantService) {}

  private async views(council: string) {
    return this.tenant.query<any>(council,
      `SELECT k.view_name AS name, k.description,
              (SELECT array_agg(a.attname::text ORDER BY a.attnum) FROM pg_attribute a
                WHERE a.attrelid = to_regclass('reporting.' || k.view_name) AND a.attnum > 0 AND NOT a.attisdropped) AS columns
         FROM reporting.catalogue k WHERE to_regclass('reporting.' || k.view_name) IS NOT NULL ORDER BY k.view_name`);
  }

  async powerQuery(council: string) {
    const v = await this.views(council);
    const q = (s: string) => `#"${s.replace(/"/g, '""')}"`;
    const lines: string[] = [
      '// iConciergeCRM reporting views for Power BI (Power Query M).',
      '// Connect as the lgerp_reporting database role (read only). Set ServerName and DatabaseName as parameters.',
      'section iConciergeCRM;',
      '',
      'shared ServerName = "your-database-server" meta [IsParameterQuery = true, Type = "Text", IsParameterQueryRequired = true];',
      'shared DatabaseName = "lgerp" meta [IsParameterQuery = true, Type = "Text", IsParameterQueryRequired = true];',
      'shared Source = PostgreSQL.Database(ServerName, DatabaseName);',
      '',
    ];
    for (const x of v) {
      lines.push(`// ${String(x.description || x.name).replace(/\r?\n/g, ' ')}`);
      lines.push(`shared ${q(x.name)} = Source{[Schema = "reporting", Item = "${x.name}"]}[Data];`);
      lines.push('');
    }
    return { fileName: 'iconciergecrm-reporting.pq', views: v.length, script: lines.join('\r\n') };
  }

  /** Rows of one reporting view changed since `since`, after the key `after`, in pages. */
  async feed(council: string, view: string, q: { since?: string; after?: string; limit?: string }) {
    if (!VIEW.test(String(view || ''))) throw new BadRequestException('That is not a reporting view name.');
    const v = (await this.views(council)).find((x) => x.name === view);
    if (!v) throw new NotFoundException(`There is no reporting view called ${view}. GET /api/integration/reporting lists them.`);
    const cols: string[] = v.columns || [];
    const stamp = cols.includes('updated_at') ? 'updated_at' : cols.includes('created_at') ? 'created_at' : null;
    if (!stamp || !cols.includes('id')) {
      throw new BadRequestException(`${view} has no id and updated_at (or created_at) column, so it is extracted whole: read it through the PostgreSQL connector instead.`);
    }
    const since = q.since && Number.isFinite(Date.parse(q.since)) ? new Date(q.since).toISOString() : '1970-01-01T00:00:00.000Z';
    const limit = Math.min(5000, Math.max(1, Number(q.limit) || 1000));
    let afterStamp: string | null = null, afterId: string | null = null;
    if (q.after) {
      const [s, i] = String(q.after).split('|');
      if (!Number.isFinite(Date.parse(s)) || !i) throw new BadRequestException('after is the nextAfter value from the previous page.');
      afterStamp = s; afterId = i; // kept as sent: it carries the microseconds a JavaScript date would drop
    }
    const rows = await this.tenant.query<any>(council,
      `SELECT *, to_char(${stamp} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "__key" FROM reporting.${view} WHERE ${stamp} >= $1::timestamptz
          AND ($2::timestamptz IS NULL OR (${stamp}, id::text) > ($2::timestamptz, $3::text))
        ORDER BY ${stamp}, id::text LIMIT ${limit}`, [since, afterStamp, afterId]);
    const last = rows[rows.length - 1];
    const nextAfter = rows.length === limit && last ? `${last.__key}|${last.id}` : null;
    for (const r of rows) delete r.__key;
    return { view, keyedOn: stamp, since, count: rows.length, more: rows.length === limit, nextAfter, rows };
  }
}
