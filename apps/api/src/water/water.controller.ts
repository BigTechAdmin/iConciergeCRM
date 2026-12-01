import { Body, Controller, Get, Header, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { WaterService } from './water.service';

/* =============================================================================
 * THE WATER BILLING ROUTES.
 *
 * @PermModule('water') does two things, and the second is the one that matters:
 * it derives water.view / water.edit / water.delete for every route that does
 * not name its own permission, AND it tells the guard which module switch this
 * controller belongs to, so a council that has not switched water on has no
 * reachable water endpoint rather than a hidden menu entry.
 *
 * Four routes name a permission of their own, and they are the four where the
 * tier the module derives would be wrong:
 *
 *   water.bill      the billing run and its reversal, and posting a run to the
 *                   general ledger. Raising a quarter's charges across every
 *                   account in a scheme is not an edit, in the same way a rates
 *                   levy is not: `rates.levy` exists for exactly this reason and
 *                   this is its water equivalent.
 *   water.receipt   taking money against a water account. A council separates
 *                   the officer who bills from the officer who receipts, because
 *                   somebody who can do both can write off what they have taken.
 *   water.recovery  escalating an unpaid account, and deciding an escalation.
 *                   `decideRecovery` ALSO refuses a requester who tries to
 *                   approve their own escalation, in the service, because a
 *                   permission cannot express "not this person".
 *
 * Everything else is view and edit. A meter reader holds water.view and
 * water.edit and can do the whole day's work: record readings, resolve
 * exceptions, maintain meters.
 * ===========================================================================*/

@PermModule('water')
@Controller('api/water')
export class WaterController {
  constructor(private readonly svc: WaterService) {}

  // ---- Dashboard & settings -------------------------------------------------
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('settings')  settings(@Council() c: string) { return this.svc.settings(c); }
  @Post('settings') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b); }

  /* The two reference lists the tariff screen needs. Served here rather than
     borrowed from /api/rates, which would have made setting a water tariff
     depend on holding a rates permission; see WaterService.financialYears. */
  @Get('financial-years') years(@Council() c: string) { return this.svc.financialYears(c); }
  @Get('revenue-accounts') revenueAccounts(@Council() c: string) { return this.svc.revenueAccounts(c); }

  // ---- Schemes --------------------------------------------------------------
  @Get('schemes')  schemes(@Council() c: string) { return this.svc.listSchemes(c); }
  @Post('schemes') saveScheme(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveScheme(c, u || null, b); }

  // ---- Tariffs --------------------------------------------------------------
  /* The confirmation is a POST of its own rather than a field on the tariff,
     because F504 is an act by an officer and not a value: saveTariff takes the
     confirmation back off whenever a figure changes, so the two cannot be done
     in one call without the save silently un-doing the confirm. */
  @Get('tariffs')  tariffs(@Council() c: string, @Query('financialYearId') fy?: string) { return this.svc.listTariffs(c, fy); }
  @Post('tariffs') saveTariff(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveTariff(c, u || null, b); }
  @Post('tariffs/:id/confirm') confirmTariff(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.confirmTariff(c, u || null, id); }

  // ---- Accounts & meters ----------------------------------------------------
  /* 'accounts/count' is declared BEFORE 'accounts/:id', which would otherwise
     take "count" for an account id and answer this with a 404 about an account
     nobody asked for. The register returns the most recent 500 and the grid
     filters those in the browser, so the count is what lets the screen say so;
     see common/register-cap.ts. */
  @Get('accounts') accounts(@Council() c: string, @Query('q') q?: string, @Query('schemeId') schemeId?: string,
                            @Query('status') status?: string, @Query('overdueOnly') overdueOnly?: string) {
    return this.svc.listAccounts(c, { q, schemeId, status, overdueOnly: overdueOnly === 'true' || overdueOnly === '1' });
  }
  @Get('accounts/count') accountsCount(@Council() c: string, @Query('schemeId') schemeId?: string, @Query('status') status?: string) {
    return this.svc.accountsCount(c, { schemeId, status });
  }
  @Get('accounts/:id') account(@Council() c: string, @Param('id') id: string) { return this.svc.getAccount(c, id); }
  @Post('accounts')   saveAccount(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveAccount(c, u || null, b); }

  @Post('meters') saveMeter(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveMeter(c, u || null, b); }
  /* A replacement is not an edit of the meter's number. The meter that comes off
     the wall keeps its history and takes a final reading, and the new one starts
     from its own; see WaterService.replaceMeter. */
  @Post('meters/:id/replace') replaceMeter(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.replaceMeter(c, u || null, id, b);
  }

  // ---- Readings -------------------------------------------------------------
  @Get('readings') readings(@Council() c: string, @Query('meterId') meterId?: string, @Query('accountId') accountId?: string,
                            @Query('status') status?: string, @Query('batch') batch?: string) {
    return this.svc.listReadings(c, { meterId, accountId, status, batch });
  }
  @Post('readings') addReading(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.addReading(c, u || null, b); }
  @Post('readings/import') importReadings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importReadings(c, u || null, b); }
  @Patch('readings/:id/resolve') resolveReading(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.resolveReading(c, u || null, id, b);
  }

  // ---- Billing runs ---------------------------------------------------------
  /* Two doors onto the same engine, and the preview is the one an officer should
     use first: it computes every bill in the period and writes nothing, so the
     refusals (an unconfirmed tariff, an open exception) are discovered before a
     council's quarter is raised rather than after. */
  @RequirePermission('water.bill') @Post('bill-run/preview') billPreview(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.billPeriod(c, u || null, b, true);
  }
  @RequirePermission('water.bill') @Post('bill-run') billRun(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.billPeriod(c, u || null, b, false);
  }
  @RequirePermission('water.bill') @Post('bill-runs/:id/post-gl') postRunToGl(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.postRunToGl(c, u || null, id);
  }
  @Get('bill-runs')     runs(@Council() c: string) { return this.svc.listRuns(c); }
  @Get('bill-runs/:id') run(@Council() c: string, @Param('id') id: string) { return this.svc.getRun(c, id); }

  // ---- Bills ----------------------------------------------------------------
  @Get('bills') bills(@Council() c: string, @Query('accountId') accountId?: string, @Query('status') status?: string,
                      @Query('overdueOnly') overdueOnly?: string) {
    return this.svc.listBills(c, { accountId, status, overdueOnly: overdueOnly === 'true' || overdueOnly === '1' });
  }
  @Get('bills/:id') bill(@Council() c: string, @Param('id') id: string) { return this.svc.getBill(c, id); }
  /* Cancelling a bill reverses the charge off the account. It is water.bill
     rather than water.edit for the same reason raising one is. */
  @RequirePermission('water.bill') @Post('bills/:id/cancel') cancelBill(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.cancelBill(c, u || null, id, b);
  }
  /* HTML, and a PDF through ?format=pdf, which arrives from the global
     PdfInterceptor rather than from anything written here; see common/pdf.interceptor.ts. */
  @Get('bills/:id/print') @Header('Content-Type', 'text/html; charset=utf-8') billPrint(@Council() c: string, @Param('id') id: string) {
    return this.svc.billPrintHtml(c, id);
  }

  // ---- Money on the account -------------------------------------------------
  @RequirePermission('water.receipt') @Post('transactions') postTransaction(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.postTransaction(c, u || null, b);
  }

  // ---- Consumption alerts ---------------------------------------------------
  @Get('alerts') alerts(@Council() c: string) { return this.svc.listAlerts(c); }
  @Post('alerts/run') runAlerts(@Council() c: string, @Body() b: any) { return this.svc.runAlerts(c, { sinceDays: b?.sinceDays != null ? Number(b.sinceDays) : undefined }); }

  // ---- Arrears & recovery ---------------------------------------------------
  @Get('aged') aged(@Council() c: string, @Query('schemeId') schemeId?: string) { return this.svc.aged(c, { schemeId }); }
  @RequirePermission('water.recovery') @Get('recovery/candidates') recoveryCandidates(@Council() c: string) { return this.svc.recoveryCandidates(c); }
  @RequirePermission('water.recovery') @Post('recovery') recordRecovery(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.recordRecovery(c, u || null, b);
  }
  @RequirePermission('water.recovery') @Patch('recovery/:id/decide') decideRecovery(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.decideRecovery(c, u || null, id, b);
  }

  // ---- The state's return ---------------------------------------------------
  /* The NSW Water Supply and Sewerage Performance Monitoring return (SWIM). A
     council files it annually and the figures come off the readings, so this is
     a download rather than a screen; see WaterService.swimExtract. */
  @Get('swim.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="swim-return.csv"')
  swim(@Council() c: string, @Query('financialYearId') fy?: string) { return this.svc.swimExtract(c, fy); }
}
