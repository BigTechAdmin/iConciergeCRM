import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { Perms } from '../common/perms.decorator';
import { DrillService } from './drill.service';

/**
 * Drill-down from a summary figure to its transactions (WP18.01, WP18.06).
 *
 * No @PermModule: one route serves every module, so the service checks each
 * measure's own permission and module switch. Every route still needs a
 * signed-in staff user, as the guard requires of anything not @Public.
 */
@Controller('api/drill')
export class DrillController {
  constructor(private readonly svc: DrillService) {}

  @Get() catalogue(@Council() c: string, @Perms() p: string[]) { return this.svc.catalogue(c, p); }

  @Get(':measure/csv') async csv(@Council() c: string, @Perms() p: string[], @Param('measure') m: string, @Query() q: any, @Res() res: Response) {
    const out = await this.svc.csv(c, p, m, q);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${out.name.replace(/[^A-Za-z0-9._-]/g, '')}"`);
    res.send(out.body);
  }

  @Get(':measure') drill(@Council() c: string, @Perms() p: string[], @Param('measure') m: string, @Query() q: any) {
    return this.svc.drill(c, p, m, q);
  }
}
