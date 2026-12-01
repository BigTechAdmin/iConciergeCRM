import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { TriageService } from './triage.service';

/** Triage of new requests (CRM-07). Reading needs requests.view, deciding
 *  needs requests.edit (derived), the duplicate settings need requests.admin. */
@PermModule('requests')
@Controller('api/sr/triage')
export class TriageController {
  constructor(private readonly svc: TriageService) {}
  @Get() queue(@Council() c: string, @Query() q: any) { return this.svc.queue(c, q); }
  @Get('report') report(@Council() c: string) { return this.svc.report(c); }
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @RequirePermission('requests.admin') @Post('settings') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.forRequest(c, id); }
  @Post(':id/run') run(@Council() c: string, @Param('id') id: string) { return this.svc.triage(c, id); }
  @Post(':id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decide(c, u || null, id, b); }
}
