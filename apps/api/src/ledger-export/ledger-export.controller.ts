import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { LedgerExportService } from './ledger-export.service';

/**
 * Exports for another finance system (BR-E04). Under Financials: reading and
 * running an export is finance.view; changing a profile is finance.admin.
 */
@PermModule('finance')
@Controller('api/ledger-exports')
export class LedgerExportController {
  constructor(private readonly svc: LedgerExportService) {}

  @Get() profiles(@Council() c: string) { return this.svc.profiles(c); }
  @Post() @RequirePermission('finance.admin') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveProfile(c, u || null, b || {}); }
  @Get(':code/runs') runs(@Council() c: string, @Param('code') code: string) { return this.svc.runs(c, code); }
  @Get(':code/file') @RequirePermission('finance.view') async file(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Query() q: any, @Res() res: Response) {
    const out = await this.svc.run(c, u || null, code, q || {});
    res.setHeader('Content-Type', out.name.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${out.name}"`);
    res.setHeader('X-Export-Rows', String(out.rows));
    res.setHeader('X-Export-Total', String(out.total));
    res.setHeader('X-Export-Sha256', out.sha256);
    if (out.sameAsEarlier) res.setHeader('X-Export-Same-As', new Date(out.sameAsEarlier).toISOString());
    res.setHeader('X-Export-Confirmed', out.confirmed ? 'yes' : 'no');
    res.send(out.body);
  }
}
