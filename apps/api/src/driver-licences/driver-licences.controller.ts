import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { DriverLicencesService } from './driver-licences.service';

/* =============================================================================
 * DRIVER LICENCES AND PHOTO IDENTITY CARDS, STAFF ROUTES (build 18b). Part of
 * Utilities, Registry & Enterprises: view to read; edit to record tests, issue,
 * renew, add classes, record demerit points and print cards; register (the
 * permission that changes a legal status) to suspend or cancel; config for the
 * fees and rules.
 * ===========================================================================*/
@Controller('api/driver-licences')
@PermModule('councilsvc')
export class DriverLicencesController {
  constructor(private readonly svc: DriverLicencesService) {}
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('fees') fees(@Council() c: string) { return this.svc.fees(c); }
  @RequirePermission('councilsvc.config') @Put('fees/:code') saveFee(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveFee(c, u || null, code, b); }
  @RequirePermission('councilsvc.config') @Post('fees/:code/confirm') confirmFee(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmFee(c, u || null, code); }
  @Get('tests') tests(@Council() c: string, @Query('customerId') customerId: string) { return this.svc.tests(c, customerId); }
  @Post('tests') recordTest(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.recordTest(c, u || null, b); }
  @Post('run') run(@Council() c: string, @ActingUser() u: string | null) { return this.svc.runSuspensions(c, u || null); }
  @Get('photo-cards') cards(@Council() c: string) { return this.svc.listCards(c); }
  @Get('photo-cards/:id') card(@Council() c: string, @Param('id') id: string) { return this.svc.getCard(c, id); }
  @Post('photo-cards') issueCard(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.issueCard(c, u || null, b); }
  @Post('photo-cards/:id/replace') replaceCard(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.replaceCard(c, u || null, id, b); }
  @Post('photo-cards/:id/cancel') cancelCard(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancelCard(c, u || null, id, b); }
  @Get('licences') licences(@Council() c: string, @Query('status') status?: string) { return this.svc.listLicences(c, status); }
  @Get('licences/:id') licence(@Council() c: string, @Param('id') id: string) { return this.svc.getLicence(c, id); }
  @Get('licences/:id/quote') quote(@Council() c: string, @Param('id') id: string, @Query('years') years?: string) { return this.svc.quoteRenewal(c, id, Number(years) || 5); }
  @Post('licences') issue(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.issue(c, u || null, b); }
  @Post('licences/:id/classes') addClass(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addClass(c, u || null, id, b); }
  @Post('licences/:id/renew') renew(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.renew(c, u || null, id, b); }
  @Post('licences/:id/demerits') demerit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addDemerit(c, u || null, id, b); }
  @RequirePermission('councilsvc.register') @Post('licences/:id/suspend') suspend(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.suspend(c, u || null, id, b); }
  @RequirePermission('councilsvc.register') @Post('licences/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancel(c, u || null, id, b); }
  @Post('licences/:id/card') printCard(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.printCard(c, u || null, id, b); }
}
