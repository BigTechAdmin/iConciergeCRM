import { BadRequestException, Controller, ForbiddenException, Get, Header, Param, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, hasPermission } from '../auth/auth.decorators';
import { DynamicQueryService, GridRequest } from '../query/dynamic-query.service';

/** Generic grid endpoint — renders any metadata-defined grid view (Property,
 *  Streets, Suburbs, and any future module). Also serves CSV export.
 *
 *  Because it can render ANY view, it can't use the controller-level @PermModule
 *  gate (which is a single fixed module). Instead each request resolves the
 *  permission module that governs the requested view (from the view's entity) and
 *  requires `<module>.view`, so grid reads and CSV exports respect the same
 *  per-module permissions as the rest of the system. */
@Controller('api/grid')
export class GridController {
  constructor(private readonly grid: DynamicQueryService) {}

  /** Require the signed-in user to hold `<module>.view` for the view's module. */
  private async assertViewAccess(council: string, user: any, viewCode: string) {
    const mod = await this.grid.viewPermissionModule(council, viewCode);
    const required = `${mod}.view`;
    if (!hasPermission(user?.permissions, required)) {
      throw new ForbiddenException(`You don't have permission to do this (${required} required)`);
    }
  }

  private toReq(query: Record<string, string>): GridRequest {
    const filters: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) if (k.startsWith('f_')) filters[k.slice(2)] = v;
    return {
      filters,
      page: Math.max(1, Number(query.page) || 1),
      pageSize: query.pageSize ? Math.max(1, Math.min(Number(query.pageSize) || 0, 500)) || undefined : undefined,
      sort: query.sort,
      sortDir: query.sortDir === 'desc' ? 'desc' : 'asc',
    };
  }

  @Get(':viewCode')
  async get(@Council() council: string, @CurrentUser() user: any, @Param('viewCode') viewCode: string, @Query() query: Record<string, string>) {
    await this.assertViewAccess(council, user, viewCode);
    return this.grid.getGrid(council, viewCode, this.toReq(query));
  }

  @Get(':viewCode/export.csv')
  @Header('Content-Type', 'text/csv')
  @Header('Content-Disposition', 'attachment; filename="export.csv"')
  async exportCsv(@Council() council: string, @CurrentUser() user: any, @Param('viewCode') viewCode: string, @Query() query: Record<string, string>) {
    await this.assertViewAccess(council, user, viewCode);
    const req = this.toReq(query);
    // Export the whole filtered set, up to a bound. The bound matters twice: the
    // rows are assembled in memory before anything is sent, so an unbounded
    // export of a 100k-row register is an out-of-memory risk on a shared app
    // tier — and the previous code asked for 10,000 rows while the query layer
    // silently clamped it to 200, so exporting "all customers" produced a file
    // of the first 200 with nothing to indicate the rest were missing. Silently
    // wrong data is worse than a refusal, so past the bound we refuse and say
    // what to do instead.
    const exportMax = Number(process.env.GRID_EXPORT_MAX ?? 10_000);
    req.page = 1; req.pageSize = exportMax;
    const data = await this.grid.getGrid(council, viewCode, req, { maxPageSize: exportMax });
    if (data.total > exportMax) {
      throw new BadRequestException(
        `This export would contain ${data.total.toLocaleString()} rows, which is more than the ${exportMax.toLocaleString()} a single file can hold. ` +
        `Narrow the filter — by suburb or date range, for example — and export again.`);
    }
    const esc = (v: any) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const head = data.columns.map((c) => esc(c.label)).join(',');
    const lines = data.rows.map((r) => data.columns.map((c) => esc(r[c.code])).join(','));
    return [head, ...lines].join('\n');
  }
}
