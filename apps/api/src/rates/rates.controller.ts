import { Body, Controller, Get, Param, Post, Patch, Delete, Query, Header, Put } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule, CurrentUser } from '../auth/auth.decorators';
import { DEFAULT_NOTICE_TEMPLATE, NOTICE_MERGE_FIELDS, cleanNoticeTemplate } from './notice-template';
import { RatesService } from './rates.service';
import { assertMayReadHardshipCircumstances } from './hardship-access';

@PermModule('rates')
@Controller('api/rates')
export class RatesController {
  constructor(private readonly svc: RatesService) {}

  @Get('years')           years(@Council() c: string) { return this.svc.listYears(c); }
  @Post('years')          saveYear(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveYear(c, u || null, b); }
  @Delete('years/:id')    delYear(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteYear(c, u || null, id); }
  @Get('categories')      cats(@Council() c: string) { return this.svc.listCategories(c); }
  @Post('categories')     saveCat(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCategory(c, u || null, b); }
  @Delete('categories/:id') delCat(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteCategory(c, u || null, id); }
  @Get('zones')           zones(@Council() c: string) { return this.svc.listZones(c); }
  @Post('zones')          saveZone(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveZone(c, u || null, b); }
  @Delete('zones/:id')    delZone(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteZone(c, u || null, id); }
  @Get('charges')         charges(@Council() c: string) { return this.svc.listCharges(c); }
  @Post('charges')        saveCharge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCharge(c, u || null, b); }
  @Delete('charges/:id')  delCharge(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteCharge(c, u || null, id); }
  @Get('config')          config(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.listConfig(c, yearId); }
  @Post('config')         saveConfig(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveConfig(c, u || null, b); }
  @Delete('config/:id')   delConfig(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteConfig(c, u || null, id); }
  @Get('rebates')         rebates(@Council() c: string) { return this.svc.listRebates(c); }
  @Post('rebates')        saveRebate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveRebate(c, u || null, b); }
  @Delete('rebates/:id')  delRebate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteRebate(c, u || null, id); }
  @Get('instalment-plans')        instPlans(@Council() c: string) { return this.svc.listInstalmentPlans(c); }
  @Post('instalment-plans')       saveInstPlan(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveInstalmentPlan(c, u || null, b); }
  @Delete('instalment-plans/:id') delInstPlan(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteInstalmentPlan(c, u || null, id); }
  @Get('settings')   settings(@Council() c: string) { return this.svc.getSettings(c); }
  @Post('settings')  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b); }
  @Post('interest-run') interestRun(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.runInterest(c, u || null, { asAt: b?.asAt, preview: b?.preview }); }

  // Assessments
  @Get('assessments')     list(@Council() c: string, @Query() q: Record<string, string>) {
    const page = Math.max(1, Number(q.page) || 1); const { page: _p, ...filters } = q as any;
    return this.svc.listAssessments(c, filters, page);
  }
  @Get('assessments/by-property/:pid') byProperty(@Council() c: string, @ActingUser() u: string | null, @Param('pid') pid: string) { return this.svc.assessmentForProperty(c, u || null, pid); }
  @Get('assessments/:id') get(@Council() c: string, @Param('id') id: string) { return this.svc.getAssessment(c, id); }
  @Post('assessments')    create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createAssessment(c, u || null, b); }
  @Patch('assessments/:id') update(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.updateAssessment(c, u || null, id, b); }
  @Post('assessments/:id/raise') raise(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.raiseCharges(c, u || null, id, b?.financialYearId); }

  // Assessment ↔ properties (a holding can carry several properties)
  @Get('property-search') propSearch(@Council() c: string, @Query('q') q: string) { return this.svc.searchLinkProperties(c, q || ''); }
  @Get('assessments/:id/properties') assessmentProps(@Council() c: string, @Param('id') id: string) { return this.svc.assessmentProperties(c, id); }
  @Get('assessments/:id/valuation-sum') valSum(@Council() c: string, @Param('id') id: string) { return this.svc.valuationSum(c, id); }
  @Post('assessments/:id/properties') linkProp(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.linkProperty(c, u || null, id, b?.propertyId, !!b?.makePrimary); }
  @Patch('assessments/:id/properties/:pid/primary') primaryProp(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('pid') pid: string) { return this.svc.setPrimaryProperty(c, u || null, id, pid); }
  @Delete('assessments/:id/properties/:pid') unlinkProp(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('pid') pid: string) { return this.svc.unlinkProperty(c, u || null, id, pid); }

  // Functions
  @Get('counts')     counts(@Council() c: string) { return this.svc.counts(c); }
  @Get('arrears')    arrears(@Council() c: string) { return this.svc.arrears(c); }
  /* THE LEVY, THROUGH TWO DOORS. `levy-run` drives the run to completion in the
   * request and answers with the totals, which is the contract the staff app and
   * five self-test suites already depend on. `levy-run/start` enqueues the same
   * engine and answers immediately with a run id to poll, which is what a
   * council with a hundred thousand assessments should use. Both write the same
   * property.levy_run register; see RatesService.levyRun. */
  @RequirePermission('rates.levy') @Post('levy-run')  levyRun(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.levyRun(c, u || null, b?.financialYearId); }
  @RequirePermission('rates.levy') @Post('levy-run/start') startLevyRun(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.startLevyRun(c, u || null, b?.financialYearId); }
  @RequirePermission('rates.levy') @Get('levy-runs') levyRuns(@Council() c: string) { return this.svc.listLevyRuns(c); }
  @RequirePermission('rates.levy') @Get('levy-runs/:id') levyRunStatus(@Council() c: string, @Param('id') id: string) { return this.svc.levyRunStatus(c, id); }
  @RequirePermission('rates.levy') @Post('reverse-levy') reverseLevy(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.reverseLevy(c, u || null, b?.financialYearId); }
  @Get('reports')    reports(@Council() c: string, @Query('yearId') yearId: string) { return this.svc.reportSummary(c, yearId); }

  // Ledger / write-offs / payments / adjustments
  @Get('assessments/:id/ledger') ledger(@Council() c: string, @Param('id') id: string) { return this.svc.ledger(c, id); }
  @RequirePermission('rates.writeoff') @Post('assessments/:id/transactions') txn(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.postTransaction(c, u || null, id, b); }

  // Classifications
  @Post('classify') classify(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.classify(c, u || null, b?.assessmentIds || [], b?.ratingCategoryId); }

  // Disputes
  @Get('disputes')  disputes(@Council() c: string, @Query('status') status?: string) { return this.svc.listDisputes(c, status); }
  @Post('disputes') saveDispute(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveDispute(c, u || null, b); }

  // Supplementary
  /* The WA instalment administration fee and interest for the year (M06 WP01.10). */
  @RequirePermission('rates.levy') @Post('instalment-charges') instalmentCharges(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.raiseInstalmentCharges(c, u || null, b || {}); }
  /* An interim rate from a change in valuation or category, back-rated where the date is in an earlier year (M06 WP01.09). */
  @RequirePermission('rates.config') @Post('assessments/:id/interim') interim(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.interimRate(c, u || null, id, b || {}); }
  @Post('supplementary') supp(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.raiseSupplementary(c, u || null, b); }

  // Payment methods
  @Get('payment-methods')  getPm(@Council() c: string) { return this.svc.getPaymentMethods(c); }
  @Post('payment-methods') setPm(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.setPaymentMethods(c, u || null, b); }

  // Direct debit / payment arrangements
  @Get('arrangements') arrangements(@Council() c: string, @Query('status') status?: string, @Query('assessmentId') assessmentId?: string) { return this.svc.listArrangements(c, { status, assessmentId }); }
  @RequirePermission('rates.receipt') @Post('arrangements') saveArrangement(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveArrangement(c, u || null, b); }
  @RequirePermission('rates.receipt') @Patch('arrangements/:id/status') arrStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setArrangementStatus(c, u || null, id, b?.status); }
  @RequirePermission('rates.receipt') @Post('arrangements/:id/pay') arrPay(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.recordArrangementPayment(c, u || null, id, b?.amount != null ? Number(b.amount) : undefined); }
  @Post('arrangements/review-defaults') arrDefaults(@Council() c: string, @ActingUser() u: string | null) { return this.svc.reviewArrangementDefaults(c, u || null); }

  // Modelling
  @Post('modelling') model(@Council() c: string, @Body() b: any) { return this.svc.model(c, b?.yearId, b?.overrides || {}); }

  // Section 721
  @Get('section721') s721(@Council() c: string, @Query('years') years?: string) { return this.svc.section721(c, years ? Number(years) : 5); }

  // Sale of land for unpaid rates (s713)
  @Get('sale-of-land/eligible') saleEligible(@Council() c: string, @Query('years') years?: string) { return this.svc.section721(c, years ? Number(years) : 5); }
  @Get('sale-of-land') saleCases(@Council() c: string, @Query('status') status?: string) { return this.svc.listSaleCases(c, status); }
  /* How many sale cases the same filter really matches, and the arrears, recovery
     costs and surplus across all of them. A council opens a handful of these a year,
     so the 500 cap will rarely bite on the row count - the money is why this endpoint
     exists. Arrears recovered, costs and the surplus held for a dispossessed former
     owner are financial-statement figures, and a total summed over whatever 500 cases
     were most recent would look perfectly plausible and be wrong. Separate endpoint,
     called once per screen open; see common/register-cap.ts.
     DECLARED BEFORE 'sale-of-land/:id', which would otherwise swallow "count" as an
     id and answer this with a 404 about a case nobody asked for. */
  @Get('sale-of-land/count') saleCasesCount(@Council() c: string, @Query('status') status?: string) { return this.svc.saleCasesCount(c, status); }
  @Get('sale-of-land/:id') saleCase(@Council() c: string, @Param('id') id: string) { return this.svc.getSaleCase(c, id); }
  @RequirePermission('rates.writeoff') @Post('sale-of-land/open') openSale(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.openSaleCase(c, u || null, b?.assessmentId, { years: b?.years, override: !!b?.override }); }
  @RequirePermission('rates.writeoff') @Post('sale-of-land/:id/advance') advanceSale(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.advanceSaleCase(c, u || null, id, b); }
  @RequirePermission('rates.writeoff') @Post('sale-of-land/:id/complete') completeSale(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.completeSale(c, u || null, id, b); }
  @RequirePermission('rates.writeoff') @Post('sale-of-land/:id/withdraw') withdrawSale(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.withdrawSaleCase(c, u || null, id, b); }

  // EOFY
  @RequirePermission('rates.levy') @Post('eofy') eofy(@Council() c: string, @ActingUser() u: string | null) { return this.svc.eofy(c, u || null); }

  // Notices
  @Get('notices')  notices(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.listNotices(c, yearId); }
  /* The register above returns the most recent 500 and the grid pages and filters
     THOSE rows in the browser. This is what lets the screen say so rather than
     present a capped page as the whole notice run. It is a separate call, issued
     once when the screen opens, so the list read stays exactly as cheap as it
     was; see common/register-cap.ts. */
  @Get('notices/count') noticesCount(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.noticesCount(c, yearId); }
  @Post('notices/generate') genNotices(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.generateNotices(c, u || null, b?.financialYearId, b?.noticeType || 'annual', b?.instalmentSeq); }
  @Post('assessments/:id/notice') noticeForAsmt(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.noticeForAssessment(c, u || null, id, b?.noticeType || 'annual', b?.instalmentSeq); }
  @Get('assessments/:id/instalments') instalments(@Council() c: string, @Param('id') id: string, @Query('yearId') yearId?: string) { return this.svc.instalmentPosition(c, id, yearId); }
  @Get('assessments/:id/apportionment') apportion(@Council() c: string, @Param('id') id: string, @Query('settlementDate') settlementDate?: string) { return this.svc.apportionment(c, id, settlementDate); }
  @Get('assessments/:id/apportionment/print') @Header('Content-Type', 'text/html; charset=utf-8') apportionPrint(@Council() c: string, @Param('id') id: string, @Query('settlementDate') settlementDate?: string) { return this.svc.apportionmentPrintHtml(c, id, settlementDate); }
  @Get('notices/:id/print') @Header('Content-Type', 'text/html; charset=utf-8') printNotice(@Council() c: string, @Param('id') id: string) { return this.svc.noticePrintHtml(c, id); }
  /* The council's wording on the rate notice (12 November). Reading it is rates.view;
     changing it is rates.config, like the rest of the rates set-up. */
  @Get('notice-template') noticeTemplate(@Council() c: string) {
    return this.svc.noticeTemplate(c).then((t) => ({ template: t, defaults: DEFAULT_NOTICE_TEMPLATE, mergeFields: NOTICE_MERGE_FIELDS }));
  }
  @RequirePermission('rates.config') @Put('notice-template') saveNoticeTemplate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveNoticeTemplate(c, u || null, b || {}); }
  /** A real notice drawn with the wording being edited, before it is saved. */
  @Post('notice-template/preview') @Header('Content-Type', 'text/html; charset=utf-8')
  async previewNoticeTemplate(@Council() c: string, @Body() b: any) {
    const id = b?.noticeId || await this.svc.latestNoticeId(c);
    if (!id) return '<!doctype html><html><body style="font-family:Arial,sans-serif;padding:24px"><p>There are no rate notices yet to preview the wording on. Run a levy or issue a notice first, then come back to see your wording on a real notice.</p></body></html>';
    return this.svc.noticePrintHtml(c, String(id), cleanNoticeTemplate(b?.template || {}));
  }

  // Imports
  @RequirePermission('rates.receipt') @Post('import/payments')   impPay(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importPayments(c, u || null, b?.rows || []); }
  @Post('import/valuations') impVal(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importValuations(c, u || null, b?.rows || []); }

  // S603
  @Get('assessments/:id/s603') s603(@Council() c: string, @Param('id') id: string) { return this.svc.s603(c, id); }

  // Receipting
  @Get('receipts')  receipts(@Council() c: string, @Query('assessmentId') assessmentId?: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.listReceipts(c, { assessmentId, from, to }); }
  /* How many receipts the same date range really holds. The register shows 500,
     which on a council that banks tens of thousands a year is about a fortnight. */
  @Get('receipts/count') receiptsCount(@Council() c: string, @Query('assessmentId') assessmentId?: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.receiptsCount(c, { assessmentId, from, to }); }
  @RequirePermission('rates.receipt') @Post('receipts') createReceipt(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createReceipt(c, u || null, b); }
  @RequirePermission('rates.receipt') @Post('receipts/:id/reverse') reverseReceipt(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.reverseReceipt(c, u || null, id); }
  @Get('receipts/:id/print') @Header('Content-Type', 'text/html; charset=utf-8') printReceipt(@Council() c: string, @Param('id') id: string) { return this.svc.receiptPrintHtml(c, id); }

  // Direct debit run + ABA file
  @Get('dd-runs') ddRuns(@Council() c: string) { return this.svc.listDirectDebitRuns(c); }
  @RequirePermission('rates.receipt') @Post('dd-run') ddRun(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.directDebitRun(c, u || null, { asAt: b?.asAt, preview: b?.preview }); }
  @Get('dd-run/aba') @Header('Content-Type', 'text/plain; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="direct-debit.aba"') ddAba(@Council() c: string, @Query('asAt') asAt?: string, @Query('runId') runId?: string) { return this.svc.directDebitAbaFile(c, { asAt, runId }); }

  // Pensioner subsidy claim
  @Get('subsidy-claim') subsidyClaim(@Council() c: string, @Query('yearId') yearId: string) { return this.svc.subsidyClaim(c, yearId); }

  // Debt recovery
  @Get('recovery') recovery(@Council() c: string, @Query('minBalance') minBalance?: string) { return this.svc.recoveryRegister(c, { minBalance: minBalance != null ? Number(minBalance) : undefined }); }
  /* How many assessments are really in recovery and what they owe between them.
     The register is ordered by arrears outstanding, so its cap always falls on
     the smallest debts and the screen looks complete when it is not. */
  @Get('recovery/count') recoveryCount(@Council() c: string, @Query('minBalance') minBalance?: string) { return this.svc.recoveryCount(c, { minBalance: minBalance != null ? Number(minBalance) : undefined }); }
  @Get('recovery/:aid/actions') recoveryActions(@Council() c: string, @Param('aid') aid: string) { return this.svc.listRecoveryActions(c, aid); }
  @RequirePermission('rates.writeoff') @Post('recovery/action') recoveryAction(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.recordRecoveryAction(c, u || null, b); }
  @RequirePermission('rates.writeoff') @Post('recovery/run-stage') recoveryRunStage(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.runRecoveryStage(c, u || null, b); }

  // Exemptions / non-rateable land
  @Get('exemptions') exemptions(@Council() c: string) { return this.svc.listExemptions(c); }
  @RequirePermission('rates.config') @Post('assessments/:id/exemption') setExemption(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setExemption(c, u || null, id, b); }

  // Postponed / deferred rates
  @Get('postponements') postponements(@Council() c: string) { return this.svc.listPostponements(c); }
  @RequirePermission('rates.config') @Post('assessments/:id/postponement') setPostponement(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setPostponement(c, u || null, id, b); }
  @RequirePermission('rates.config') @Post('postponements/write-off') writeOffPostponements(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.writeOffPostponements(c, u || null, b?.years != null ? Number(b.years) : 5); }

  // Refunds & credit management
  @Get('credits') credits(@Council() c: string) { return this.svc.listCredits(c); }
  @RequirePermission('rates.refund') @Post('assessments/:id/refund') refund(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.refundCredit(c, u || null, id, b); }
  @RequirePermission('rates.refund') @Post('credit-transfer') creditTransfer(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.transferCredit(c, u || null, b); }

  /* ---- HARDSHIP APPLICATIONS ------------------------------------------------
   * TWO TIERS, NOT ONE GATE, and rates/hardship-access.ts is where the whole
   * argument for them is written down, including what `rates.view` alone used to
   * reach and which shipped role reached it.
   *
   * THE REGISTER stays on `rates.view`, because knowing that an arrangement is in
   * place is what stops a rates officer starting recovery against somebody the
   * council has already agreed terms with. It comes back REDACTED to the officer
   * who may not read circumstances: the assessment, the address, the applicant,
   * the relief sought, the stage, the amount and the dates, and not the reason,
   * the hardship category or the means test. The redaction is an allow-list in
   * `redactHardshipRow`, so a column added to `listHardship` tomorrow is hidden
   * until somebody decides otherwise.
   *
   * THE APPLICATION ITSELF needs `rates.hardship_read` on top, checked here
   * rather than through @RequirePermission so the refusal can be the sentence in
   * hardship-access.ts instead of AuthGuard's "(x required)". That is the same
   * shape governance.confidential and the records export's admin.config use, for
   * the same reason: an officer who is told only the permission name concludes the
   * product is broken. `rates.view` is still enforced by the guard underneath,
   * from the @PermModule('rates') above.
   *
   * WRITING IS NOT READING and stays exactly as it was: `rates.hardship`, which is
   * a money authority as well as a privacy one (approving an interest remission or
   * a write-off posts a credit to the ledger). It is deliberately NOT made to
   * imply the read permission in code. A council that grants one without the other
   * has said something, and the officer gets a sentence rather than a silently
   * widened permission; db/seed/0125 grants the read permission to every role that
   * already holds this one, which is the population that needs it.
   * ------------------------------------------------------------------------- */
  @Get('hardship') hardship(@Council() c: string, @CurrentUser() u: any, @Query('status') status?: string) { return this.svc.listHardship(c, status, u?.permissions); }
  @Get('hardship/:id') hardshipGet(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) {
    assertMayReadHardshipCircumstances(u?.permissions);
    return this.svc.getHardship(c, id);
  }
  @RequirePermission('rates.hardship') @Post('hardship') saveHardship(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveHardship(c, u || null, b); }
  @RequirePermission('rates.hardship') @Post('hardship/:id/clone') cloneHardship(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cloneHardship(c, u || null, id); }
  @RequirePermission('rates.hardship') @Patch('hardship/:id/decision') decideHardship(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideHardship(c, u || null, id, b); }

  // Statutory rating statement
  @Get('rating-statement') ratingStatement(@Council() c: string, @Query('yearId') yearId: string) { return this.svc.ratingStatement(c, yearId); }

  // Subdivision / consolidation reconciliation
  @Get('reconcile') reconcile(@Council() c: string) { return this.svc.reconcileAssessments(c); }
  @RequirePermission('rates.config') @Post('reconcile/apply') reconcileApply(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.applyReconcile(c, u || null, b); }

  // General Ledger
  @Get('gl/accounts')  glAccounts(@Council() c: string) { return this.svc.listGlAccounts(c); }
  @Post('gl/accounts') saveGlAccount(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveGlAccount(c, u || null, b); }
  @Delete('gl/accounts/:id') delGlAccount(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteGlAccount(c, u || null, id); }
  @Get('gl/rules')     glRules(@Council() c: string) { return this.svc.listPostingRules(c); }
  @Post('gl/rules')    saveGlRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePostingRule(c, u || null, b); }
  @RequirePermission('rates.gl') @Post('gl/post')     glPost(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.postToGl(c, u || null, b?.financialYearId, !!b?.preview); }
  @Get('gl/trial-balance') glTrial(@Council() c: string) { return this.svc.trialBalance(c); }
  @Get('gl/reconciliation') glRecon(@Council() c: string) { return this.svc.glReconciliation(c); }
}
