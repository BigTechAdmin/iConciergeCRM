import { Body, Controller, Get, Header, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { InfringementStagesService } from './infringement-stages.service';

/** Statutory stages, notices, the lodgement file and the reports (M17;
 *  migration 0395). Setting the stages is configuration; moving notices on
 *  and sending notices is a decision about a notice; reading derives view. */
@Controller('api/infringements/stages')
@PermModule('infringements')
export class InfringementStagesController {
  constructor(private readonly svc: InfringementStagesService) {}

  @Get()
  settings(@Council() c: string) { return this.svc.settings(c); }
  @Put('settings') @RequirePermission('admin.config')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u, b); }
  @Post() @RequirePermission('admin.config')
  saveStage(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveStage(c, u, b); }

  @Post('progress') @RequirePermission('infringements.decide')
  progress(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.progress(c, u, b || {}); }
  @Post('mailout') @RequirePermission('infringements.decide')
  mailout(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.mailout(c, u, b || {}); }

  @Get('lodgement.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="fer-lodgement.csv"')
  lodgement(@Council() c: string) { return this.svc.lodgementFile(c); }
  @Get('reports/trial-balance')
  trialBalance(@Council() c: string, @Query() q: any) { return this.svc.trialBalance(c, q); }
  @Get('reports/listing')
  listing(@Council() c: string, @Query() q: any) { return this.svc.listing(c, q); }
  @Get('reports/listing.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="infringement-listing.csv"')
  listingCsv(@Council() c: string, @Query() q: any) { return this.svc.listingCsv(c, q); }

  @Get('notice/:id') @Header('Content-Type', 'text/html; charset=utf-8')
  notice(@Council() c: string, @Param('id') id: string, @Query('kind') kind: string) { return this.svc.noticeHtml(c, id, kind || 'infringement_notice'); }
}
