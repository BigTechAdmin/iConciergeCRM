import { Body, Controller, Get, Param, Post, Patch, Delete, Query, Header } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { FinanceService } from './finance.service';

@PermModule('finance')
@Controller('api/finance')
export class FinanceController {
  constructor(private readonly svc: FinanceService) {}

  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }

  // chart of accounts
  @Get('accounts') accounts(@Council() c: string) { return this.svc.listAccounts(c); }
  /* The chart of accounts is finance.coa, not finance.edit (WP04.01): every
     accounts officer holds finance.edit, and an account is what every posting
     in the council lands on. */
  @Post('accounts') @RequirePermission('finance.coa') saveAccount(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveAccount(c, u || null, b); }
  @Delete('accounts/:id') @RequirePermission('finance.coa') delAccount(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteAccount(c, u || null, id); }
  @Get('accounts/:id/transactions') accountTx(@Council() c: string, @Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.accountTransactions(c, id, { from, to }); }

  // cost centres / functions
  @Get('cost-centres') costCentres(@Council() c: string) { return this.svc.listCostCentres(c); }
  @Get('coding-segments') codingSegments(@Council() c: string) { return this.svc.codingSegments(c); }
  @Get('account-string/check') checkAccountString(@Council() c: string, @Query('text') t: string) { return this.svc.checkAccountString(c, t || ''); }
  @Get('projects') projects(@Council() c: string) { return this.svc.listProjects(c); }
  @Post('projects') @RequirePermission('finance.coa') saveProject(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveProject(c, u || null, b || {}); }
  @Post('projects/:id/sub-projects') @RequirePermission('finance.coa') saveSubProject(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveSubProject(c, u || null, id, b || {}); }
  @Post('cost-centres') @RequirePermission('finance.coa') saveCostCentre(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCostCentre(c, u || null, b); }
  @Delete('cost-centres/:id') @RequirePermission('finance.coa') delCostCentre(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteCostCentre(c, u || null, id); }
  @Get('by-function') byFunction(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.byFunction(c, yearId); }

  // BAS / GST worksheet
  @Get('gst') gst(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.gstReport(c, from, to); }

  // periods
  @Get('periods') periods(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.listPeriods(c, yearId); }
  /* Finance administration (WP04.03): opening and closing a period and the
     year-end close change what every report in the year says, so they are
     finance.admin, which no role is given by upgrade. */
  @Patch('periods/:id/status') @RequirePermission('finance.admin') periodStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setPeriodStatus(c, u || null, id, b?.status); }

  // journals
  @Get('journals') journals(@Council() c: string, @Query('yearId') yearId?: string, @Query('source') source?: string) { return this.svc.listJournals(c, { yearId, source }); }
  @Get('journals/:id/confirmation') @Header('Content-Type', 'text/html; charset=utf-8') journalConfirmation(@Council() c: string, @Param('id') id: string) { return this.svc.journalConfirmationHtml(c, id); }
  @Get('journal-categories') journalCategories(@Council() c: string) { return this.svc.journalCategories(c); }
  @Get('journals/:id') journal(@Council() c: string, @Param('id') id: string) { return this.svc.getJournal(c, id); }
  @Post('journals') createJournal(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createJournal(c, u || null, b); }
  /* A journal waiting for approval can be withdrawn by the person who
     prepared it (or anybody with finance.admin), which declines its request. */
  @Post('journals/:id/withdraw') withdrawJournal(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any) { return this.svc.withdrawJournal(c, u || null, id, b?.reason, p); }

  // ---- finance controls: journal approval (WP04.04, WP04.18) ----
  @Get('controls') controls(@Council() c: string, @ActingUser() u: string | null) { return this.svc.controls(c, u || null); }
  @Patch('controls') @RequirePermission('finance.admin') saveControls(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveControls(c, u || null, b); }
  @Post('journals/:id/reverse') reverse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.reverseJournal(c, u || null, id); }

  // statements
  @Get('trial-balance') trial(@Council() c: string, @Query('fund') fund?: string) { return this.svc.trialBalance(c, fund); }
  @Get('funds') funds(@Council() c: string) { return this.svc.fundsSummary(c); }
  /* Interfund accounts (the Lockhart demonstration, 12 November). */
  @Get('interfund') interfund(@Council() c: string) { return this.svc.interfund(c); }
  @Post('interfund') @RequirePermission('finance.coa') saveInterfund(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveInterfund(c, u || null, b || {}); }
  @Get('income-statement') income(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.incomeStatement(c, yearId); }
  @Get('balance-sheet') balance(@Council() c: string, @Query('asAt') asAt?: string) { return this.svc.balanceSheet(c, asAt); }

  // budget
  @Get('budget') budget(@Council() c: string, @Query('yearId') yearId: string) { return this.svc.budgetVsActual(c, yearId); }
  @Post('budget') setBudget(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.setBudget(c, u || null, b); }
  @Get('budget/entry') budgetEntry(@Council() c: string, @Query('yearId') yearId: string) { return this.svc.listBudgets(c, yearId); }
  @Post('budget/bulk') saveBudgets(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveBudgets(c, u || null, b); }
  @Get('budget/variance') budgetVariance(@Council() c: string, @Query('yearId') yearId: string, @Query('amount') amount?: string, @Query('pct') pct?: string) { return this.svc.budgetVariance(c, yearId, Number(amount) || 0, Number(pct) || 0); }
  // Quarterly Budget Review Statement (QBRS) + budget adjustments / revotes
  @Get('qbrs') qbrs(@Council() c: string, @Query('yearId') yearId: string, @Query('quarter') quarter?: string) { return this.svc.qbrs(c, yearId, Number(quarter) || 1); }
  @Post('budget/adjust') adjustBudget(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.adjustBudget(c, u || null, b); }
  @Post('budget/review') saveBudgetReview(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveBudgetReview(c, u || null, b); }

  // ledger integrity + configurable cost-code format
  @Get('integrity') integrity(@Council() c: string) { return this.svc.ledgerIntegrity(c); }
  @Get('code-format') codeFormat(@Council() c: string) { return this.svc.codeFormat(c); }
  @Post('code-format') @RequirePermission('finance.coa') saveCodeFormat(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCodeFormat(c, u || null, b); }

  // batch import
  @Post('journals/batch') batch(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importBatch(c, u || null, b?.rows || [], b?.preview !== false); }

  // year-end close
  @Post('close-year') @RequirePermission('finance.admin') closeYear(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.closeYear(c, u || null, b?.financialYearId, b?.appropriations || []); }

  // standing / recurring journals
  @Get('standing') standing(@Council() c: string) { return this.svc.listStandingJournals(c); }
  @Post('standing') saveStanding(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveStandingJournal(c, u || null, b); }
  @Delete('standing/:id') delStanding(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteStandingJournal(c, u || null, id); }
  @Post('standing/:id/post') postStanding(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.postStandingJournal(c, u || null, id, b?.date); }
  @Post('standing/run-due') runDue(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.runDueStandingJournals(c, u || null, b?.asAt); }

  // commitments (budget encumbrances)
  @Get('commitments') commitments(@Council() c: string, @Query('status') status?: string) { return this.svc.listCommitments(c, status); }
  @Post('commitments') saveCommitment(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCommitment(c, u || null, b); }
  @Patch('commitments/:id/status') commitStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setCommitmentStatus(c, u || null, id, b?.status); }

  // bank reconciliation
  @Get('bank-accounts') bankAccounts(@Council() c: string) { return this.svc.listBankAccounts(c); }
  @Get('bank-rec') bankRecs(@Council() c: string, @Query('accountId') accountId?: string) { return this.svc.listReconciliations(c, accountId); }
  @Get('bank-rec/:id') bankRec(@Council() c: string, @Param('id') id: string) { return this.svc.getReconciliation(c, id); }
  @Post('bank-rec') createBankRec(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createReconciliation(c, u || null, b); }
  @Post('bank-rec/:id/import') importLines(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.importStatementLines(c, u || null, id, b?.rows || []); }
  @Post('bank-rec/:id/auto-match') autoMatch(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.autoMatch(c, u || null, id); }
  @Post('bank-rec/lines/:lineId/match') matchLine(@Council() c: string, @ActingUser() u: string | null, @Param('lineId') lineId: string, @Body() b: any) { return this.svc.matchLine(c, u || null, lineId, b?.entryId); }
  @Post('bank-rec/lines/:lineId/unmatch') unmatchLine(@Council() c: string, @ActingUser() u: string | null, @Param('lineId') lineId: string) { return this.svc.unmatchLine(c, u || null, lineId); }
  @Post('bank-rec/:id/complete') completeBankRec(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.completeReconciliation(c, u || null, id); }

  // printable standard reports
  @Get('reports/chart-of-accounts') @Header('Content-Type', 'text/html; charset=utf-8') coaReport(@Council() c: string) { return this.svc.chartOfAccountsHtml(c); }
  @Get('reports/trial-balance') @Header('Content-Type', 'text/html; charset=utf-8') tbReport(@Council() c: string) { return this.svc.trialBalanceHtml(c); }
  @Get('reports/general-ledger') @Header('Content-Type', 'text/html; charset=utf-8') glReport(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.generalLedgerHtml(c, yearId); }
  @Get('reports/by-function') @Header('Content-Type', 'text/html; charset=utf-8') byFunctionReport(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.byFunctionHtml(c, yearId); }
  @Get('reports/gst') @Header('Content-Type', 'text/html; charset=utf-8') gstReportHtml(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.gstReportHtml(c, from, to); }

  // Excel/CSV export of the same standard reports (opens natively in Excel)
  @Get('reports/chart-of-accounts.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="chart-of-accounts.csv"') coaCsv(@Council() c: string) { return this.svc.chartOfAccountsCsv(c); }
  @Get('reports/trial-balance.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="trial-balance.csv"') tbCsv(@Council() c: string, @Query('fund') fund?: string) { return this.svc.trialBalanceCsv(c, fund); }
  @Get('reports/general-ledger.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="general-ledger.csv"') glCsv(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.generalLedgerCsv(c, yearId); }
  @Get('reports/by-function.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="by-function.csv"') byFnCsv(@Council() c: string, @Query('yearId') yearId?: string) { return this.svc.byFunctionCsv(c, yearId); }

  // Full BAS (GST + PAYG) + TPAR / no-ABN withholding
  @Get('bas') bas(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.basWorksheet(c, from, to); }
  @Get('bas/period') basPeriod(@Council() c: string, @Query('from') from: string, @Query('to') to: string) { return this.svc.getBasPeriod(c, from, to); }
  @Post('bas/period') saveBasPeriod(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveBasPeriod(c, u || null, b); }
  @Get('reports/bas') @Header('Content-Type', 'text/html; charset=utf-8') basHtml(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.basWorksheetHtml(c, from, to); }
  @Get('withholding') withholding(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.noAbnWithholding(c, from, to); }
  @Get('withholding/balance') withholdingBalance(@Council() c: string) { return this.svc.withholdingBalance(c); }
  @Post('withholding/remit') remitWithholding(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.remitWithholding(c, u || null, b || {}); }
  @Get('tpar') tpar(@Council() c: string, @Query('year') year?: string) { return this.svc.tparReport(c, year); }
  @Get('reports/tpar') @Header('Content-Type', 'text/html; charset=utf-8') tparHtml(@Council() c: string, @Query('year') year?: string) { return this.svc.tparHtml(c, year); }
  @Get('reports/tpar.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="tpar.csv"') tparCsv(@Council() c: string, @Query('year') year?: string) { return this.svc.tparCsv(c, year); }
}
