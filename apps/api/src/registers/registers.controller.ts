import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { RegistersService } from './registers.service';

/* =============================================================================
 * THE REGISTER ROUTES.
 *
 * @PermModule('registers') gives every route a default of registers.view for a
 * read and registers.edit for a write, and names the module switch.
 *
 * FOUR ROUTE GROUPS NAME A PERMISSION OF THEIR OWN:
 *
 *   registers.legal      THE LEGAL DOCUMENT REGISTER, both reading and writing.
 *                        A deed under negotiation and a court order are not
 *                        material every officer who can look up a grave should
 *                        read, and the unified search leaves legal documents
 *                        OUT rather than marking them hidden: a result saying
 *                        "one legal document matched, you may not see it" tells
 *                        the user most of what they wanted to know.
 *   registers.sensitive  the cause of death on an interment. The service
 *                        strips it from the response rather than relying on a
 *                        screen not to draw it, which is the same decision the
 *                        contract module makes about a performance comment.
 *   registers.invoice    raising a fee or a rent. It moves money and it is not
 *                        the same authority as keeping the register right.
 *   registers.config     the cemeteries, their sections, the plot ranges and
 *                        the settings. These are the shape of the register
 *                        rather than what is in it.
 *
 * Everything else is view and edit, which is a registers officer's day: find a
 * grave, grant a right, record an interment, open a lease, tick an obligation.
 * ===========================================================================*/

@PermModule('registers')
@Controller('api/registers')
export class RegistersController {
  constructor(private readonly svc: RegistersService) {}

  // ---- Settings and the unified search --------------------------------------
  @Get('settings') settings(@Council() c: string) { return this.svc.settingsFor(c); }
  @RequirePermission('registers.config') @Post('settings')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSettings(c, u || null, b);
  }
  @Get('search') search(@Council() c: string, @Query('q') q: string, @Perms() p: string[]) {
    return this.svc.search(c, q, p);
  }

  // ---- Pickers --------------------------------------------------------------
  @Get('pick/customers') pickCustomers(@Council() c: string, @Query('q') q?: string) {
    return this.svc.customers(c, q);
  }
  @Get('pick/debtors') pickDebtors(@Council() c: string) { return this.svc.debtors(c); }
  @Get('pick/properties') pickProperties(@Council() c: string, @Query('q') q?: string) {
    return this.svc.properties(c, q);
  }
  @Get('pick/accounts') pickAccounts(@Council() c: string) { return this.svc.revenueAccounts(c); }
  @Get('pick/creditors') pickCreditors(@Council() c: string) { return this.svc.creditors(c); }
  @Get('pick/contracts') pickContracts(@Council() c: string) { return this.svc.contractsPicker(c); }
  @Get('pick/leases') pickLeases(@Council() c: string) { return this.svc.leasePicker(c); }
  @Get('pick/plots') pickPlots(@Council() c: string, @Query('q') q?: string) {
    return this.svc.plotPicker(c, q);
  }

  /* ---- The cemetery ------------------------------------------------------ */
  @Get('cemetery/dashboard') cemeteryDashboard(@Council() c: string) {
    return this.svc.cemeteryDashboard(c);
  }
  @Get('cemeteries') cemeteries(@Council() c: string) { return this.svc.listCemeteries(c); }
  @RequirePermission('registers.config') @Post('cemeteries')
  saveCemetery(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveCemetery(c, u || null, b);
  }
  @Get('sections') sections(@Council() c: string, @Query('cemeteryId') id?: string) {
    return this.svc.listSections(c, id);
  }
  @RequirePermission('registers.config') @Post('sections')
  saveSection(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSection(c, u || null, b);
  }

  @Get('plots') plots(@Council() c: string, @Query() q: any) { return this.svc.listPlots(c, q); }
  @Get('plots/count') plotTally(@Council() c: string, @Query() q: any) {
    return this.svc.plotsCount(c, q);
  }
  @Get('plots/map') plotMap(@Council() c: string, @Query('cemeteryId') id?: string) {
    return this.svc.plotMap(c, id);
  }
  @Get('plot/:id') plot(@Council() c: string, @Param('id') id: string) {
    return this.svc.getPlot(c, id);
  }
  @Get('plot/:id/print') @Header('Content-Type', 'text/html; charset=utf-8')
  plotPrint(@Council() c: string, @Param('id') id: string) { return this.svc.plotPrint(c, id); }
  @Post('plots') savePlot(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.savePlot(c, u || null, b);
  }
  @RequirePermission('registers.config') @Post('plot-range')
  createPlotRange(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.createPlotRange(c, u || null, b);
  }

  // ---- Rights of burial -----------------------------------------------------
  @Get('rights') rights(@Council() c: string, @Query() q: any) { return this.svc.listRights(c, q); }
  @Get('rights/count') rightTally(@Council() c: string, @Query() q: any) {
    return this.svc.rightsCount(c, q);
  }
  @Post('rights') saveRight(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveRight(c, u || null, b);
  }
  @Post('right/:id/transfer')
  transferRight(@Council() c: string, @ActingUser() u: string | null,
                @Param('id') id: string, @Body() b: any) {
    return this.svc.transferRight(c, u || null, id, b);
  }
  @Post('right/:id/surrender')
  surrenderRight(@Council() c: string, @ActingUser() u: string | null,
                 @Param('id') id: string, @Body() b: any) {
    return this.svc.surrenderRight(c, u || null, id, b);
  }
  @RequirePermission('registers.invoice') @Post('right/:id/invoice')
  invoiceRight(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.invoiceRight(c, u || null, id);
  }

  // ---- Interments -----------------------------------------------------------
  @Get('interments') interments(@Council() c: string, @Query() q: any) {
    return this.svc.listInterments(c, q);
  }
  @Get('interments/count') intermentTally(@Council() c: string, @Query() q: any) {
    return this.svc.intermentsCount(c, q);
  }
  @Get('interments/export') @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="interment-register.csv"')
  intermentsCsv(@Council() c: string, @Query() q: any) {
    return this.svc.intermentRegisterCsv(c, q);
  }
  /** The cause of death is in this answer only for a caller who may read it. */
  @Get('interment/:id') interment(@Council() c: string, @Param('id') id: string, @Perms() p: string[]) {
    return this.svc.getInterment(c, id, p);
  }
  @Post('interments') saveInterment(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveInterment(c, u || null, b);
  }
  /* THE CAUSE OF DEATH, read-gated AND write-gated on the same permission.
   * It is the only field in this module with a route of its own, and the reason
   * is in the service: a field the ordinary save can set is a field the
   * ordinary save does set, and the officer who typed it would then not be
   * allowed to read it back. */
  @RequirePermission('registers.sensitive') @Post('interment/:id/cause')
  recordCause(@Council() c: string, @ActingUser() u: string | null,
              @Param('id') id: string, @Body() b: any) {
    return this.svc.recordCause(c, u || null, id, b);
  }
  @Post('interment/:id/exhumation')
  exhume(@Council() c: string, @ActingUser() u: string | null,
         @Param('id') id: string, @Body() b: any) {
    return this.svc.recordExhumation(c, u || null, id, b);
  }
  @RequirePermission('registers.invoice') @Post('interment/:id/invoice')
  invoiceInterment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.invoiceInterment(c, u || null, id);
  }

  // ---- Memorials ------------------------------------------------------------
  @Get('memorials') memorials(@Council() c: string, @Query() q: any) {
    return this.svc.listMemorials(c, q);
  }
  @Post('memorials') saveMemorial(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveMemorial(c, u || null, b);
  }
  @Post('memorial/:id/approve')
  approveMemorial(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.approveMemorial(c, u || null, id);
  }

  /* ---- Leases and licences ----------------------------------------------- */
  @Get('leases/dashboard') leaseDashboard(@Council() c: string) { return this.svc.leaseDashboard(c); }
  @Get('leases') leases(@Council() c: string, @Query() q: any) { return this.svc.listLeases(c, q); }
  @Get('leases/count') leaseTally(@Council() c: string, @Query() q: any) {
    return this.svc.leasesCount(c, q);
  }
  @Get('leases/export') @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="lease-register.csv"')
  leasesCsv(@Council() c: string) { return this.svc.leaseRegisterCsv(c); }
  @Get('leases/due') dueCharges(@Council() c: string, @Query('asAt') asAt?: string) {
    return this.svc.dueCharges(c, asAt);
  }
  @Get('lease/:id') lease(@Council() c: string, @Param('id') id: string) {
    return this.svc.getLease(c, id);
  }
  @Get('lease/:id/print') @Header('Content-Type', 'text/html; charset=utf-8')
  leasePrint(@Council() c: string, @Param('id') id: string) { return this.svc.leasePrint(c, id); }
  @Get('lease/:id/community-land')
  communityLand(@Council() c: string, @Param('id') id: string) {
    return this.svc.communityLandCheck(c, id);
  }
  @Post('leases') saveLease(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveLease(c, u || null, b);
  }
  @Post('lease/:id/activate')
  activateLease(@Council() c: string, @ActingUser() u: string | null,
                @Param('id') id: string, @Body() b: any) {
    return this.svc.activateLease(c, u || null, id, b);
  }
  @Post('lease/:id/terminate')
  terminateLease(@Council() c: string, @ActingUser() u: string | null,
                 @Param('id') id: string, @Body() b: any) {
    return this.svc.terminateLease(c, u || null, id, b);
  }
  @Post('lease-options') saveOption(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveOption(c, u || null, b);
  }
  @Post('lease-option/:id/decide')
  decideOption(@Council() c: string, @ActingUser() u: string | null,
               @Param('id') id: string, @Body() b: any) {
    return this.svc.decideOption(c, u || null, id, b);
  }
  @Post('lease-charges') saveCharge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveCharge(c, u || null, b);
  }
  @RequirePermission('registers.invoice') @Post('leases/generate-invoices')
  generateInvoices(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.generateInvoices(c, u || null, b);
  }
  @Post('lease-review/preview') previewReview(@Council() c: string, @Body() b: any) {
    return this.svc.previewReview(c, b);
  }
  @Post('lease-review/apply')
  applyReview(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.applyReview(c, u || null, b);
  }
  @Post('lease-obligations')
  saveObligation(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveObligation(c, u || null, b);
  }
  @Post('lease-obligation/:id/satisfy')
  satisfyObligation(@Council() c: string, @ActingUser() u: string | null,
                    @Param('id') id: string, @Body() b: any) {
    return this.svc.satisfyObligation(c, u || null, id, b);
  }

  /* ---- The legal document register ---------------------------------------
   * Every route here names registers.legal, the READ included. */
  @RequirePermission('registers.legal') @Get('legal/dashboard')
  legalDashboard(@Council() c: string) { return this.svc.legalDashboard(c); }
  @RequirePermission('registers.legal') @Get('legal')
  legal(@Council() c: string, @Query() q: any) { return this.svc.listLegal(c, q); }
  @RequirePermission('registers.legal') @Get('legal/count')
  legalTally(@Council() c: string, @Query() q: any) { return this.svc.legalCount(c, q); }
  @RequirePermission('registers.legal') @Get('legal/export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="legal-document-register.csv"')
  legalCsv(@Council() c: string) { return this.svc.legalRegisterCsv(c); }
  @RequirePermission('registers.legal') @Get('legal/archive-queue')
  archiveQueue(@Council() c: string) { return this.svc.archiveQueue(c); }
  @RequirePermission('registers.legal') @Get('legal/document/:id')
  legalDoc(@Council() c: string, @Param('id') id: string) { return this.svc.getLegal(c, id); }
  @RequirePermission('registers.legal') @Post('legal')
  saveLegal(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveLegal(c, u || null, b);
  }
  @RequirePermission('registers.legal') @Post('legal/document/:id/supersede')
  supersedeLegal(@Council() c: string, @ActingUser() u: string | null,
                 @Param('id') id: string, @Body() b: any) {
    return this.svc.supersedeLegal(c, u || null, id, b);
  }
  @RequirePermission('registers.legal') @Post('legal/document/:id/archive-ready')
  markArchiveReady(@Council() c: string, @ActingUser() u: string | null,
                   @Param('id') id: string, @Body() b: any) {
    return this.svc.markArchiveReady(c, u || null, id, b);
  }
  @RequirePermission('registers.legal') @Post('legal/notify-records')
  notifyRecords(@Council() c: string, @ActingUser() u: string | null) {
    return this.svc.notifyRecordsOfficer(c, u || null);
  }
}
