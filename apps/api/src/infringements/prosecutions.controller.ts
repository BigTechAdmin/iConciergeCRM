import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { ProsecutionsService } from './prosecutions.service';

/** Adjustments on approval and prosecutions (WP13.10 to WP13.12; migration
 *  0410). Any infringements officer asks for an adjustment and prepares a
 *  matter; deciding an adjustment and recording the court's decision, which
 *  raises an invoice, need infringements.decide. */
@PermModule('infringements')
@Controller('api/infringements')
export class ProsecutionsController {
  constructor(private readonly svc: ProsecutionsService) {}
  @Get('adjustments') adjustments(@Council() c: string, @Query() q: any) { return this.svc.adjustments(c, q || {}); }
  @Post(':id/adjustments') request(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.requestAdjustment(c, u, id, b || {}); }
  @Post('adjustments/:id/decision') @RequirePermission('infringements.decide') decide(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() cu: any, @Param('id') id: string, @Body() b: any) { return this.svc.decideAdjustment(c, u, cu?.displayName || null, id, b || {}); }

  @Get('prosecutions') list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q || {}); }
  @Post('prosecutions') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u, b || {}); }
  @Get('prosecutions/:id') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @Get('prosecutions/:id/documents/:kind') @Header('Content-Type', 'text/html; charset=utf-8') doc(@Council() c: string, @Param('id') id: string, @Param('kind') kind: string) { return this.svc.document(c, id, kind); }
  @Post('prosecutions/:id/outcome') @RequirePermission('infringements.decide') outcome(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.recordOutcome(c, u, id, b || {}); }
}
