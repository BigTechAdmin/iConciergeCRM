import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { RecordViewsService } from '../record-views/record-views.service';
import { ComplaintsService } from './complaints.service';

/**
 * Complaints and Feedback (CRM-02). complaints.view reads the register,
 * complaints.edit works a complaint, complaints.restricted reads and manages
 * the restricted ones (staff conduct, privacy), and complaints.admin sets up
 * the categories, stages, timeframes and external bodies.
 *
 * Every write passes the signed-in user, never a header, because the access
 * rule for a restricted complaint is about who the user IS.
 */
@PermModule('complaints')
@Controller('api/complaints')
export class ComplaintsController {
  constructor(private readonly svc: ComplaintsService, private readonly views: RecordViewsService) {}

  @Get('config') config(@Council() c: string) { return this.svc.config(c); }
  @Get('staff') staff(@Council() c: string) { return this.svc.staff(c); }
  @Get('report') report(@Council() c: string, @CurrentUser() u: any, @Query() q: any) { return this.svc.report(c, u, q); }
  @Get() list(@Council() c: string, @CurrentUser() u: any, @Query() q: any) { return this.svc.list(c, u, q); }
  @Get(':id') async get(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Req() req: any) {
    const out = await this.svc.get(c, u, id);
    void this.views.record(c, req, 'complaint', id);
    return out;
  }

  @Post() create(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.create(c, u, b, { lodgedBy: 'staff', channel: b?.channel }); }
  @Patch(':id') update(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.update(c, u, id, b); }
  @Post(':id/acknowledge') ack(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.canRead(c, u, id).then((ok) => { if (!ok) return this.svc.get(c, u, id); return this.svc.acknowledge(c, u, id); }); }
  @Post(':id/stage') stage(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.changeStage(c, u, id, b); }
  @Post(':id/outcome') outcome(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.recordOutcome(c, u, id, b); }
  @Post(':id/send-outcome') sendOutcome(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.sendOutcome(c, u, id); }
  @Post(':id/notes') note(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.addNote(c, u, id, b); }
  @Post(':id/actions') action(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.saveAction(c, u, id, b); }
  @Post(':id/review') review(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.startReview(c, u, id, b); }
  @Post(':id/refer') refer(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.refer(c, u, id, b); }
  @RequirePermission('complaints.restricted') @Post(':id/access') access(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.grantAccess(c, u, id, b?.userId, b?.grant !== false); }

  @RequirePermission('complaints.admin') @Post('config/categories') saveCategory(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.saveCategory(c, u?.id ?? null, b); }
  @RequirePermission('complaints.admin') @Post('config/stages/:code') saveStage(@Council() c: string, @CurrentUser() u: any, @Param('code') code: string, @Body() b: any) { return this.svc.saveStage(c, u?.id ?? null, code, b); }
  @RequirePermission('complaints.admin') @Post('config/bodies') saveBody(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.saveBody(c, u?.id ?? null, b); }
  @RequirePermission('complaints.admin') @Post('config/settings') saveSettings(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.saveSettings(c, u?.id ?? null, b); }
  @RequirePermission('complaints.admin') @Post('sweep') sweep(@Council() c: string) { return this.svc.sweep(c); }
}
