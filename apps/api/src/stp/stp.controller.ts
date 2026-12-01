import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { RecordLodgementDto, StpService } from './stp.service';
import { StpLodgementService } from './stp-lodgement.service';

@PermModule('people')
@Controller('api/stp')
export class StpController {
  constructor(private readonly svc: StpService, private readonly sbr: StpLodgementService) {}

  /* Lodging through to the ATO over SBR (WP08.03). Reading the settings and the
     lodgements needs People; changing the channel and lodging need stp.lodge. */
  @Get('sbr/settings') sbrSettings(@Council() c: string) { return this.sbr.settings(c); }
  @RequirePermission('stp.lodge') @Post('sbr/settings') @HttpCode(200) saveSbr(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.sbr.saveSettings(c, u || null, b || {}); }
  @Get('events/:id/lodgements') lodgements(@Council() c: string, @Param('id') id: string) { return this.sbr.lodgements(c, id); }
  @Get('lodgements/:id/message') lodgementMessage(@Council() c: string, @Param('id') id: string) { return this.sbr.message(c, id); }
  @RequirePermission('stp.lodge') @Post('events/:id/lodge-to-ato') @HttpCode(200) lodge(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.sbr.lodge(c, u || null, id, b || {}); }
  @RequirePermission('stp.lodge') @Post('lodgements/:id/retry') @HttpCode(200) retry(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.sbr.retry(c, u || null, id); }

  @Get('payer') payer(@Council() c: string) { return this.svc.payer(c); }
  @Get('events') events(@Council() c: string) { return this.svc.events(c); }
  @Get('events/:id') event(@Council() c: string, @Param('id') id: string) { return this.svc.event(c, id); }
  @Get('events/:id/payload') payload(@Council() c: string, @Param('id') id: string) { return this.svc.payload(c, id); }

  /** The figures as a file, so the council can lodge through its own channel. */
  @Get('events/:id/worksheet') worksheet(@Council() c: string, @Param('id') id: string) { return this.svc.worksheet(c, id); }

  @Get('runs/:payRunId/preview') preview(@Council() c: string, @Param('payRunId') payRunId: string) { return this.svc.buildEvent(c, payRunId); }
  @Post('runs/:payRunId/prepare') prepare(@Council() c: string, @ActingUser() u: string | null, @Param('payRunId') payRunId: string) {
    return this.svc.prepare(c, u || null, payRunId);
  }

  /*
   * `stp.lodge` still gates this route, and the permission keeps its name.
   *
   * The route no longer lodges anything (LGERP cannot, see the header of
   * stp.service.ts) but recording a statutory lodgement against the council's
   * payroll register is exactly as consequential as the old route pretended to
   * be, and it is the same small group of people who should be doing it. Renaming
   * the permission would silently drop it from every role that has been granted
   * it, which is how an upgrade quietly widens or narrows who can touch an ATO
   * record. Preparing and previewing stay under ordinary people.edit.
   */
  @RequirePermission('stp.lodge')
  @Post('events/:id/record-lodgement')
  recordLodgement(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: RecordLodgementDto) {
    return this.svc.recordLodgement(c, u || null, id, b || {});
  }
  @RequirePermission('stp.lodge')
  @Post('finalise') finalise(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.finalise(c, u || null, b?.financialYear);
  }
}
