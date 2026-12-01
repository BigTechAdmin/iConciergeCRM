import { Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { AuditTrailService, AuditFilter } from './audit-trail.service';

/** Query-string filter, as the enquiry screen and the exports send it. */
function filterOf(q: any): AuditFilter {
  const tables = q.tables ? String(q.tables).split(',').map((t) => t.trim()).filter(Boolean) : undefined;
  return { tables, recordId: q.recordId || undefined, userId: q.userId || undefined, action: q.action || undefined, from: q.from || undefined, to: q.to || undefined, q: q.q || undefined };
}

/**
 * The audit trail (migration 0326). Reading it is `audit.view`, held by
 * administrators and by the seeded read-only Auditor role. Sealing on demand is
 * `audit.admin`. Every route here is a read except the seal, so the module's
 * own verb rule would let `audit.edit` seal; it is named explicitly instead.
 */
@PermModule('audit')
@Controller('api/audit-trail')
export class AuditTrailController {
  constructor(private readonly svc: AuditTrailService) {}

  @Get('entries') entries(@Council() c: string, @Query() q: any) { return this.svc.enquiry(c, filterOf(q), q.limit, q.offset); }
  @Get('entries.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="audit-trail.csv"')
  entriesCsv(@Council() c: string, @ActingUser() u: string | null, @Query() q: any) { return this.svc.exportCsv(c, u || null, filterOf(q)); }
  @Get('history/:table/:recordId') history(@Council() c: string, @Param('table') t: string, @Param('recordId') r: string) { return this.svc.recordHistory(c, t, r); }
  @Get('tables') tables(@Council() c: string) { return this.svc.tables(c); }
  @Get('users') users(@Council() c: string) { return this.svc.users(c); }
  @Get('reports') reports() { return this.svc.listReports(); }
  @Get('reports/:key') report(@Council() c: string, @Param('key') k: string, @Query() q: any) { return this.svc.report(c, k, { from: q.from, to: q.to, userId: q.userId }, q.limit); }
  @Get('reports/:key/csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="audit-report.csv"')
  reportCsv(@Council() c: string, @ActingUser() u: string | null, @Param('key') k: string, @Query() q: any) { return this.svc.reportCsv(c, u || null, k, { from: q.from, to: q.to, userId: q.userId }); }
  @Get('sign-ins.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="sign-in-events.csv"')
  signInsCsv(@Council() c: string, @ActingUser() u: string | null, @Query() q: any) { return this.svc.signInsCsv(c, u || null, { from: q.from, to: q.to, q: q.q, privileged: q.privileged === '1' || q.privileged === 'true' }); }
  @Get('integrity') integrity(@Council() c: string, @ActingUser() u: string | null) { return this.svc.integrity(c, u || null); }
  @Get('access-log') accessLog(@Council() c: string) { return this.svc.accessLog(c); }
  @RequirePermission('audit.admin') @Post('seal') seal(@Council() c: string, @ActingUser() u: string | null) { return this.svc.sealNow(c, u || null); }
}
