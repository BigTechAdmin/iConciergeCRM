import { Body, Controller, Delete, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { InventoryService } from './inventory.service';
import { FuelFeedService } from './fuel-feed.service';

/* =============================================================================
 * THE STORES AND INVENTORY ROUTES.
 *
 * @PermModule('stores') gives every route a default of stores.view for a read
 * and stores.edit for a write, and names the module switch this controller
 * belongs to, so a council that does not run a store has no reachable route at
 * all rather than a menu entry that 404s.
 *
 * FOUR ROUTE GROUPS NAME A PERMISSION OF THEIR OWN, which is F250's requirement
 * that a store be able to say who may do what:
 *
 *   stores.issue    issuing stock to a job and taking a return. This is the
 *                   permission the storeman has and the one that costs a job,
 *                   so it is separate from editing the catalogue.
 *   stores.receipt  receipting goods in and posting the receipt. A receipt
 *                   creates value on the balance sheet, which is not the same
 *                   act as handing a box over the counter.
 *   stores.adjust   a stocktake variance, a write-off, a value adjustment and
 *                   a reversal: every way the figures can change WITHOUT
 *                   anything physically arriving or leaving. A store where the
 *                   person who counts is the person who can adjust the count
 *                   has no stocktake, it has a formality.
 *   stores.config   the units, categories, locations, the conversions and the
 *                   module settings. These decide where every issue in the
 *                   council posts, so they are not a counter permission.
 *
 * Everything else is view and edit, which is a storeman's day: open an item,
 * look up what is on hand, start an issue, record a count, read the register.
 * ===========================================================================*/

@PermModule('stores')
@Controller('api/stores')
export class InventoryController {
  constructor(private readonly svc: InventoryService, private readonly feed: FuelFeedService) {}

  // ---- Dashboard, settings and pickers -------------------------------------
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('settings') settings(@Council() c: string) { return this.svc.settingsFor(c); }
  @RequirePermission('stores.config') @Post('settings')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSettings(c, u || null, b);
  }
  @Get('accounts') accounts(@Council() c: string) { return this.svc.accounts(c); }
  @Get('creditors') creditors(@Council() c: string) { return this.svc.creditors(c); }
  @Get('plant-list') plantForIssue(@Council() c: string) { return this.svc.plantForIssue(c); }
  /* The job picker is served here, not read from the job register's own route:
     a storeman has to code an issue and routinely holds no job costing
     permission, and a dropdown that 403s is stock nobody can issue. */
  @Get('jobs') jobsForIssue(@Council() c: string, @Query('q') q?: string) { return this.svc.jobsForIssue(c, { q }); }

  // ---- Reference data (F250, F251) -----------------------------------------
  @Get('units') units(@Council() c: string) { return this.svc.listUnits(c); }
  @RequirePermission('stores.config') @Post('units')
  saveUnit(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveUnit(c, u || null, b); }
  @Get('categories') categories(@Council() c: string) { return this.svc.listCategories(c); }
  @RequirePermission('stores.config') @Post('categories')
  saveCategory(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCategory(c, u || null, b); }
  @Get('locations') locations(@Council() c: string) { return this.svc.listLocations(c); }
  @RequirePermission('stores.config') @Post('locations')
  saveLocation(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveLocation(c, u || null, b); }
  @RequirePermission('stores.config') @Post('conversions')
  saveConversion(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveConversion(c, u || null, b); }

  /* ---- The catalogue ------------------------------------------------------
     THERE IS NO BARE ':id' ROUTE ANYWHERE IN THIS FILE, deliberately. Nest
     matches in declaration order, so a `@Get(':id')` at the top of a
     controller swallows every one-segment GET below it, and /issues,
     /receipts, /stocktakes, /movements and /valuation would all arrive here as
     a stock item id and answer "that stock item is not there": a 404 on six
     working screens that looks exactly like an empty store. That is a defect
     this product has already had once, in the plant register. Every id route
     in this module therefore sits under its own collection segment, as
     /items/:id does, which makes the ordering unable to go wrong rather than
     relying on the next person to add their route in the right place. */
  /* M15: inventory accounts and the stock trial balance. */
  @Get('account-rules') accountRules(@Council() c: string) { return this.svc.accountRules(c); }
  @Post('account-rules') @RequirePermission('stores.config') saveAccountRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveAccountRule(c, u || null, b || {}); }
  @Delete('account-rules/:id') @RequirePermission('stores.config') removeAccountRule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeAccountRule(c, u || null, id); }
  @Get('reports/trial-balance') trialBalance(@Council() c: string, @Query('asAt') asAt?: string) { return this.svc.trialBalance(c, asAt); }
  @Get('items') items(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.listItems(c, {
      q: q.q, categoryId: q.categoryId, locationId: q.locationId,
      includeArchived: q.includeArchived === 'true',
      lowOnly: q.lowOnly === 'true', belowSafeOnly: q.belowSafeOnly === 'true',
    });
  }
  @Get('items/count') itemsCount(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.itemsCount(c, { categoryId: q.categoryId, includeArchived: q.includeArchived === 'true' });
  }
  @Post('items') saveItem(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveItem(c, u || null, b);
  }
  @Get('items/:id') getItem(@Council() c: string, @Param('id') id: string) { return this.svc.getItem(c, id); }
  /** F252: a new item that is the one beside it with a different size, without retyping the bins. */
  @Post('items/:id/copy') copyItem(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.copyItem(c, u || null, id, b);
  }
  /** F253: an item leaves the catalogue by being archived, never by being deleted, because its movements are history. */
  @Post('items/:id/archive') archiveItem(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.archiveItem(c, u || null, id, b);
  }
  @Post('item-locations') saveItemLocation(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveItemLocation(c, u || null, b);
  }

  // ---- Receipts (F254, F264) ------------------------------------------------
  @Get('receipts') receipts(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.listReceipts(c, { state: q.state, locationId: q.locationId });
  }
  @Get('receipts/:id') getReceipt(@Council() c: string, @Param('id') id: string) { return this.svc.getReceipt(c, id); }
  @RequirePermission('stores.receipt') @Post('receipts')
  saveReceipt(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveReceipt(c, u || null, b); }
  @RequirePermission('stores.receipt') @Post('receipt-lines')
  saveReceiptLine(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveReceiptLine(c, u || null, b); }
  @RequirePermission('stores.receipt') @Delete('receipt-lines/:id')
  deleteReceiptLine(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.deleteReceiptLine(c, u || null, id);
  }
  @RequirePermission('stores.receipt') @Post('receipts/:id/post')
  postReceipt(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.postReceipt(c, u || null, id, b);
  }

  /* ---- Issues and returns (F256, F257, F258, F259) ------------------------
     An issue is a BATCH that is saved as it is typed, so a storeman at a
     counter never loses a line because the next person walked up. */
  @Get('issues') issues(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.listIssues(c, { state: q.state, locationId: q.locationId, jobId: q.jobId, heldOnly: q.heldOnly === 'true' });
  }
  /** F259: the issues taken but never signed for, which is the list that gets chased. */
  @Get('issues/held') heldIssues(@Council() c: string) { return this.svc.heldIssues(c); }
  @Get('issues/:id') getIssue(@Council() c: string, @Param('id') id: string) { return this.svc.getIssue(c, id); }
  @RequirePermission('stores.issue') @Post('issues')
  saveIssue(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveIssue(c, u || null, b); }
  @RequirePermission('stores.issue') @Post('issue-lines')
  saveIssueLine(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveIssueLine(c, u || null, b); }
  @RequirePermission('stores.issue') @Delete('issue-lines/:id')
  deleteIssueLine(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.deleteIssueLine(c, u || null, id);
  }
  @RequirePermission('stores.issue') @Post('issues/:id/post')
  postIssue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.postIssue(c, u || null, id, b);
  }
  @RequirePermission('stores.issue') @Post('issues/:id/cancel')
  cancelIssue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.cancelIssue(c, u || null, id, b);
  }
  @RequirePermission('stores.issue') @Post('issues/:id/release-hold')
  releaseHeldIssue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.releaseHeldIssue(c, u || null, id, b);
  }
  /* Reversing a POSTED issue is an adjustment, not an issue: it puts stock back
     and unwinds a journal that a job report has already been read from. */
  @RequirePermission('stores.adjust') @Post('issues/:id/reverse')
  reverseIssue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.reverseIssue(c, u || null, id, b);
  }

  // ---- Stocktakes (F260, F261, F262) ---------------------------------------
  @Get('stocktakes') stocktakes(@Council() c: string, @Query('state') state?: string) {
    return this.svc.listStocktakes(c, { state });
  }
  @Get('stocktakes/:id') getStocktake(@Council() c: string, @Param('id') id: string) { return this.svc.getStocktake(c, id); }
  @Post('stocktakes') createStocktake(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.createStocktake(c, u || null, b);
  }
  /* Recording a count is ordinary edit: the people who count a store are not the
     people who may post what the count found. */
  @Post('stocktake-counts') recordCount(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.recordCount(c, u || null, b);
  }
  @RequirePermission('stores.adjust') @Post('stocktakes/:id/post')
  postStocktake(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.postStocktake(c, u || null, id, b);
  }
  /** The count sheet, because a store is counted on paper in the aisles and typed in afterwards. */
  @Get('stocktakes/:id/sheet.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="stocktake-sheet.csv"')
  stocktakeCsv(@Council() c: string, @Param('id') id: string) { return this.svc.stocktakeCsv(c, id); }

  // ---- Transfers between locations -----------------------------------------
  @Get('transfers') transfers(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.listTransfers(c, { itemId: q.itemId, from: q.from, to: q.to });
  }
  @Post('transfers') transfer(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.transfer(c, u || null, b);
  }

  /* ---- The fuel import (F266) ---------------------------------------------
     Validating a file is a READ of what would happen, so it is the ordinary
     view permission and a council can look at a file before deciding. Posting
     it issues fuel to machines and writes a journal, so it is not. */
  @Get('fuel-imports') fuelImports(@Council() c: string) { return this.svc.listFuelImports(c); }
  @Get('fuel-imports/:id') getFuelImport(@Council() c: string, @Param('id') id: string) { return this.svc.getFuelImport(c, id); }
  @Post('fuel-imports/validate') validateFuelImport(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.validateFuelImport(c, u || null, b);
  }
  @Post('fuel-import-rows/:id/resolve') resolveFuelRow(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.resolveFuelRow(c, u || null, id, b);
  }
  @RequirePermission('stores.issue') @Post('fuel-imports/:id/post')
  postFuelImport(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.postFuelImport(c, u || null, id, b);
  }
  /* ---- The bowser feed (WP10.13): a folder the bowser system writes to, read every
     fifteen minutes. Settings and a manual "read the folder now" need stores.config. */
  @Get('fuel-feed') fuelFeed(@Council() c: string) { return this.feed.status(c); }
  @RequirePermission('stores.config') @Post('fuel-feed') saveFuelFeed(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.feed.saveSettings(c, u || null, b || {});
  }
  @RequirePermission('stores.config') @Post('fuel-feed/pick-up') pickUpFuel(@Council() c: string, @ActingUser() u: string | null) {
    return this.feed.pickUp(c, u || null);
  }
  /** The file the fleet system wants back: what was issued, to which machine, when. */
  @Get('fleet-export.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="stores-fleet-export.csv"')
  fleetExportCsv(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.fleetExportCsv(c, { from, to });
  }

  // ---- Valuation, the cost file and the registers --------------------------
  /** F263: the three figures that have to agree, and both differences named when they do not. */
  @Get('valuation') valuation(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.valuation(c, { locationId: q.locationId, categoryId: q.categoryId });
  }
  @Get('valuation.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="stock-valuation.csv"')
  valuationCsv(@Council() c: string) { return this.svc.valuationCsv(c); }
  /** F264: what was receipted at, what the invoice charged, and the gap. */
  @Get('cost-file') stockCostFile(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.stockCostFile(c, { from, to });
  }
  @RequirePermission('stores.receipt') @Post('cost-file/invoiced')
  recordInvoicedCost(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.recordInvoicedCost(c, u || null, b);
  }
  /** F265: the value is wrong and the quantity is right. Needs a reason, and it is an adjustment. */
  @RequirePermission('stores.adjust') @Post('revalue')
  revalue(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.revalue(c, u || null, b); }
  /** The movement ledger itself, which is the only thing this module ever writes. */
  @Get('movements') movements(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.listMovements(c, {
      itemId: q.itemId, locationId: q.locationId, jobId: q.jobId, kind: q.kind, from: q.from, to: q.to,
    });
  }
  /** F255: what is below a level, and what to order. */
  @Get('reorder') reorderReport(@Council() c: string) { return this.svc.reorderReport(c); }
}
