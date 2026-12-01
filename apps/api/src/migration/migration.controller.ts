import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { buildXlsx, readXlsx, rowsToCsv, XLSX_CONTENT_TYPE } from '../common/xlsx';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission, hasPermission } from '../auth/auth.decorators';
import { MigrationLoaders } from './loaders';
import { MigrationService } from './migration.service';
import { MigrationBatchService } from './migration-batch.service';
import { MigrationReadinessService } from './migration.readiness';

/**
 * MigrationController — the "set up your council" onboarding API.
 *
 * TWO WAYS IN, ONE IMPLEMENTATION BEHIND THEM.
 *
 *  1. The BATCH path, which is what the wizard uses and what a real cutover
 *     needs. Open a batch, post the raw CSV in slices, start it, poll:
 *
 *        POST /api/migration/batches                { entity, fileName, mapping, options, mode }
 *        POST /api/migration/batches/:id/chunk      { seq, content }
 *        POST /api/migration/batches/:id/start
 *        GET  /api/migration/batches/:id            → progress
 *        GET  /api/migration/batches/:id/rows       → per-row verdicts
 *        POST /api/migration/batches/:id/resume     → pick up an interrupted load
 *        POST /api/migration/batches/:id/revert     → undo it
 *
 *     No request in that list is held open for the duration of a load.
 *
 *  2. The ROW path, kept because integrations and the older screens use it:
 *     POST /api/migration/<entity> { rows, preview }. Same loaders, same ledger,
 *     one transaction, a response when it is done. Right for a few thousand
 *     rows; the batch path is what a hundred thousand goes through.
 *
 * Reads are finance.view (the module permission); every WRITE is gated on
 * `migration.run`, a permission of its own — these routes overwrite opening
 * balances and register data, which is not the same risk as ordinary editing.
 *
 * TWO THINGS `migration.run` IS NOT, both learned the hard way.
 *
 *  1. It is not a permission to write EVERY table. Most loaders write a
 *     register; the staff sign-in loader writes the security model — it creates
 *     platform.app_user rows carrying the role named in the file, rewrites the
 *     email address of an account that already exists, and switches a
 *     deactivated one back on. One CSV line naming "System Administrator" minted
 *     an administrator, and `POST …/credentials` handed the caller its one-time
 *     password on the next request. So a loader may declare an ADDITIONAL
 *     permission (LoaderDefinition.permission) and every route that can run,
 *     resume, revert, read or collect from such a batch checks for it —
 *     `requireLoader` below is the single place that happens.
 *
 *  2. Its absence is not permission to READ a load. The batch reads used to
 *     derive `finance.view` from the module tag, and `GET …/batches/:id/rows`
 *     returns the RAW FILE: every cell of the customer extract, the employee
 *     extract, the staff-account extract. That is not a finance report. The
 *     batch reads therefore ask for `migration.run` like the writes do, while
 *     the catalogue (plan, schema, template) and the money-side status and
 *     readiness pages — which contain counts and reconciliations, not files —
 *     stay at `finance.view` where the wizard's landing page needs them.
 */
@PermModule('finance')
@Controller('api/migration')
export class MigrationController {
  constructor(
    private readonly svc: MigrationService,
    private readonly batches: MigrationBatchService,
    private readonly loaders: MigrationLoaders,
    private readonly readinessSvc: MigrationReadinessService,
  ) {}

  /**
   * The extra permission a dataset needs, if it declares one. Called by every
   * route that can act on a batch — including the reads, because the raw rows of
   * a staff-account file are a list of usernames, email addresses and roles.
   */
  private async requireLoader(council: string, user: any, entity: string | null | undefined): Promise<void> {
    if (!entity) return;                                  // not a dataset batch
    const loader = this.loaders.get(entity);

    /* ---- THE MODULE SWITCH, CHECKED FIRST ------------------------------
     * Before the permission, for the same reason the global guard checks it
     * first: an officer who is told they lack a permission will go and ask for
     * it, and gain nothing, because the module is off for everybody.
     *
     * This exists because the wizard fell through the guard. Its controller is
     * `@PermModule('finance')`, so the guard asks whether Financials is on and
     * nothing else, and a council that had switched Water Billing off could
     * still load six thousand water accounts into a register whose own screens
     * refuse to open. Loading a module's data is acting inside that module, so
     * it answers to that module's switch. */
    const off = await this.svc.datasetAvailable(council, entity);
    if (!off.ok) {
      throw new ForbiddenException(
        `${off.label} is switched off for this council, so “${loader?.label ?? entity}” cannot be loaded. `
        + 'An administrator can switch it back on under Administration, Modules, and the step returns to Set Up Your Council with nothing lost.');
    }

    const needed = loader?.permission;
    if (!needed) return;
    const perms: string[] = user?.permissions || [];
    if (perms.includes('*') || hasPermission(perms, needed)) return;
    throw new ForbiddenException(
      `Loading “${loader!.label}” also needs the ${needed} permission. `
      + 'This dataset writes sign-in accounts and the roles attached to them, not a register — '
      + 'so it asks for the same permission that creating one account by hand has always needed.');
  }

  /** The same check, for a route that names a batch rather than a dataset. */
  private async requireLoaderForBatch(council: string, user: any, batchId: string): Promise<void> {
    await this.requireLoader(council, user, await this.batches.entityOf(council, batchId));
  }

  @Get('plan') plan(@Council() c: string) { return this.svc.plan(c); }

  /**
   * The readiness checklist — "did we forget anything?", answered in sentences.
   *
   * Not another import: a page of green ticks and the handful of things that
   * are not. Every individual loader can succeed and a council can still not be
   * ready — because it is still called Demo Regional Council, because no
   * financial year covers today, because 12,004 properties have no owner. Each
   * item carries a `detail` an operator can act on and a `fixHref` for the
   * screen that fixes it. Safe to poll: it is a handful of indexed counts.
   *
   *   { groups: [ { key, label, items: [ { key, label, state, detail, count?, fixHref? } ] } ] }
   *
   * `state` is 'ok' | 'warn' | 'fail' | 'skip'. A module that is not in use
   * reports 'skip', never 'fail' — painting an unstarted org chart red is how
   * people learn to ignore red.
   */
  @Get('readiness') readiness(@Council() c: string) { return this.readinessSvc.readiness(c); }
  @Get('status') status(@Council() c: string) { return this.svc.status(c); }

  /**
   * The document source folders this server has been given.
   *
   * `migration.run`, deliberately not `finance.view` like the rest of the
   * catalogue. It is a read, but what it reads is the shape of the machine LGERP
   * runs on — the absolute paths of the folders an import can reach — and that
   * belongs to the officer running the cutover, not to everyone who can open the
   * wizard's landing page.
   *
   * It takes NO parameter. The caller cannot ask about a path; it can only be
   * told which folders the administrator declared in MIGRATION_DOCUMENT_ROOTS.
   * That is the difference between "an officer can import the scans the
   * administrator put on the share" and "an officer can read any file the API
   * user can read", and it is why this route has no input at all.
   */
  @RequirePermission('migration.run')
  @Get('document-sources') documentSources() { return this.svc.documentSources(); }
  /* The two per-dataset catalogue reads answer to the module switch as well.
     They give away nothing and write nothing, but a route that answers inside a
     module a council believes it has turned off is the thing the switch design
     set out to stop, and "it is only a CSV header" is the argument that leaves
     the next one unguarded. */
  @Get('schema/:entity') async schema(@Council() c: string, @CurrentUser() u: any, @Param('entity') e: string) {
    await this.requireLoader(c, u, e);
    return this.svc.getSchemaFull(c, e);
  }
  /* ---- Build 46 (demo D1, D2), widened in build 50 (Changes v13): a workbook for
     every group of steps and one with every dataset, each tab a dataset in load
     order with an example row, and a field guide. payroll, creditors and rates
     still work as they did. */
  @Get('workbooks') workbooks() { return this.svc.workbookAreas(); }
  @Get('workbooks/:area') async workbook(@Council() c: string, @Param('area') area: string, @Res() res: Response) {
    const wb = await this.svc.workbookDefs(c, String(area));
    if (!wb) throw new BadRequestException('There is no workbook by that name. The list is at /api/migration/workbooks.');
    const defs = wb.defs;
    const readme = [
      [`${wb.title}: data for iConciergeCRM`], [''],
      ['Each tab after this one is one dataset, in the order to load it. The first row is the column headings the migration wizard recognises; the second row is an example.'],
      ['The Field guide tab lists every column: what it means, whether it is required and what it accepts. A column that links to another dataset holds that record\'s own code or number, as it is in that dataset\'s file.'],
      ['Save each dataset tab as its own file, or give the wizard this workbook: it reads .xlsx as well as CSV, one tab at a time.'],
      ['Load into a test tenant first, check the results, accept the load or rewind it, then load into the live tenant.'], [''],
      ['Dataset', 'Loads into', 'Load after'],
      ...defs.map((d) => [d.label, String((d as any).table || d.module), (d.dependsOn || []).map((k) => this.loaders.get(k)?.label || k).join(', ')]),
    ];
    const used = new Set<string>();
    const tab = (n: string) => { let t = n.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31); let i = 2; while (used.has(t.toLowerCase())) t = `${n.slice(0, 27)} ${i++}`; used.add(t.toLowerCase()); return t; };
    const sheets: any[] = [{ name: tab('Read me'), columns: [{ header: 'Read me', width: 90 }, { header: '', width: 30 }, { header: '', width: 30 }], rows: readme }];
    for (const d of defs) sheets.push({ name: tab(d.label), columns: d.fields.map((f: any) => ({ header: f.label })), rows: [d.sample ? d.fields.map((_f: any, i: number) => (d.sample as any[])[i] ?? '') : d.fields.map(() => '')] });
    sheets.push({ name: tab('Field guide'), columns: [{ header: 'Dataset', width: 28 }, { header: 'Column', width: 30 }, { header: 'Required', width: 10 }, { header: 'Kind', width: 12 }, { header: 'What it is', width: 80 }],
      rows: defs.flatMap((d) => d.fields.map((f: any) => [d.label, f.label, f.required ? 'Yes' : '', f.kind || 'text', [f.hint, f.aliases?.length ? `Also read as: ${f.aliases.join(', ')}` : ''].filter(Boolean).join('. ')])) });
    res.setHeader('Content-Type', XLSX_CONTENT_TYPE);
    res.setHeader('Content-Disposition', `attachment; filename="iConciergeCRM ${wb.title.replace(/[^A-Za-z0-9 ,]+/g, ' ').replace(/\s+/g, ' ').trim()} data.xlsx"`);
    res.send(buildXlsx(sheets));
  }
  /** Build 50: what is already loaded for a step, in the step's own file layout.
   *  A read of the register, so it asks for migration.run like the batch reads. */
  @RequirePermission('migration.run')
  @Get('export/:entity') async exportCurrent(@Council() c: string, @CurrentUser() u: any, @Param('entity') e: string, @Res() res: Response) {
    await this.requireLoader(c, u, e);
    const out = await this.svc.exportCurrent(c, e);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${out.fileName.replace(/[^A-Za-z0-9 ().,&-]+/g, ' ')}"`);
    res.setHeader('X-Row-Count', String(out.rows));
    res.send(out.content);
  }
  /** Build 61 (Changes v21): every step's export in one zip, in load order, with a READ ME. */
  @RequirePermission('migration.run')
  @Get('export-package') async exportPackage(@Council() c: string, @Res() res: Response) {
    const out = await this.svc.exportPackage(c);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${out.fileName.replace(/[^A-Za-z0-9 ().,&-]+/g, ' ')}"`);
    res.setHeader('X-Step-Count', String(out.steps));
    res.setHeader('X-Row-Count', String(out.rows));
    res.setHeader('X-Problem-Count', String(out.problems.length));
    res.send(out.data);
  }
  @RequirePermission('migration.run')
  @Post('xlsx-to-csv') xlsxToCsv(@Body() b: any) {
    const buf = Buffer.from(String(b?.dataBase64 || ''), 'base64');
    if (!buf.length) throw new BadRequestException('Choose the workbook.');
    if (buf.length > 40 * 1024 * 1024) throw new BadRequestException('A workbook up to 40 MB can be read here.');
    let sheets: Array<{ name: string; rows: string[][] }>;
    try { sheets = readXlsx(buf); } catch (e: any) { throw new BadRequestException(String(e?.message || e)); }
    const names = sheets.map((x) => x.name);
    const pick = sheets.find((x) => x.name === b?.sheet) || sheets.find((x) => !/^(read me|field guide)$/i.test(x.name) && x.rows.length) || sheets[0];
    if (!pick) throw new BadRequestException('That workbook has no sheets.');
    return { sheets: names, sheet: pick.name, text: rowsToCsv(pick.rows), rows: pick.rows.length };
  }
  @Get('template/:entity') @Header('Content-Type', 'text/csv; charset=utf-8')
  async template(@Council() c: string, @CurrentUser() u: any, @Param('entity') e: string) {
    await this.requireLoader(c, u, e);
    return (await this.svc.template(e, c)).content;
  }

  /** Column mapping, value mapping and the date-format decision, computed from a
   *  sample of the file before a byte of it is loaded. */
  @RequirePermission('migration.run')
  @Post('analyse') async analyse(@Council() c: string, @CurrentUser() u: any, @Body() b: any) {
    await this.requireLoader(c, u, b?.entity);
    return this.svc.analyse(c, b);
  }

  // ---- batches ------------------------------------------------------------
  // Every route below is `migration.run`, READS INCLUDED — see the second note
  // at the top of this file. `batches/:id/rows` hands back the raw file.
  @RequirePermission('migration.run')
  @Get('batches') listBatches(@Council() c: string, @Query('entity') entity?: string) {
    return this.batches.listBatches(c, entity);
  }
  @RequirePermission('migration.run')
  @Get('batches/:id') async progress(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) {
    await this.requireLoaderForBatch(c, u, id);
    return this.batches.progress(c, id);
  }
  /**
   * The one-time passwords a staff-login load generated. Read ONCE: this call
   * deletes them as it returns them, and they expire by themselves whether or
   * not anybody collects them. They are deliberately not on the batch summary,
   * not in import_row and not in the audit log — see the note in loaders.ts.
   */
  @RequirePermission('migration.run')
  @Post('batches/:id/credentials') async credentials(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) {
    await this.requireLoaderForBatch(c, u, id);
    return this.batches.credentials(c, id);
  }

  @RequirePermission('migration.run')
  @Get('batches/:id/rows') async rows(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string,
                                      @Query('status') status?: string, @Query('limit') limit?: string, @Query('offset') offset?: string) {
    await this.requireLoaderForBatch(c, u, id);
    return this.batches.batchRows(c, id, { status, limit: Number(limit), offset: Number(offset) });
  }

  @RequirePermission('migration.run')
  @Post('batches') async create(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    await this.requireLoader(c, u, b?.entity);
    return this.batches.createBatch(c, uid || null, b);
  }
  @RequirePermission('migration.run')
  @Post('batches/:id/chunk') async chunk(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) {
    await this.requireLoaderForBatch(c, u, id);
    // `seq` used to default to 0 when it was absent, so a client that forgot the
    // field silently OVERWROTE the first slice of the upload instead of being
    // told. A slice with no sequence number is a bug in the caller, not slice 0.
    if (b?.seq === undefined || b?.seq === null) throw new BadRequestException('Each upload slice must say which slice it is (seq).');
    return this.batches.appendChunk(c, id, Number(b.seq), String(b?.content ?? ''));
  }
  @RequirePermission('migration.run')
  @Post('batches/:id/start') async start(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    await this.requireLoaderForBatch(c, u, id);
    return this.batches.startBatch(c, uid || null, id);
  }
  @RequirePermission('migration.run')
  @Post('batches/:id/resume') async resume(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    await this.requireLoaderForBatch(c, u, id);
    return this.batches.resumeBatch(c, uid || null, id);
  }
  /** Revert DELETES the rows the batch created, so it needs the loader's own
   *  permission too: undoing a staff-account load removes sign-in accounts, and
   *  "I can delete every account you just created" is the same authority as
   *  "I can create them", pointed the other way. */
  @RequirePermission('migration.run')
  @Post('batches/:id/revert') async revert(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    await this.requireLoaderForBatch(c, u, id);
    return this.batches.revertBatch(c, uid || null, id);
  }

  /** Build 50: keep a load once its results have been checked. An accepted load
   *  is part of the register: it is no longer rewound from the wizard. */
  @RequirePermission('migration.run')
  @Post('batches/:id/accept') async accept(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    await this.requireLoaderForBatch(c, u, id);
    return this.batches.acceptBatch(c, uid || null, id);
  }

  // ---- the row path -------------------------------------------------------
  // Same loaders, so the same rule: the entity is named in the URL here.
  @RequirePermission('migration.run')
  @Post('load/:entity') async load(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('entity') e: string, @Body() b: any) {
    await this.requireLoader(c, u, e);
    return this.svc.run(c, uid || null, e, b?.rows || [], b?.preview === true, b?.options || {});
  }
  @RequirePermission('migration.run')
  @Post('accounts') accounts(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.importAccounts(c, u || null, b?.rows || [], b?.preview === true);
  }
  @RequirePermission('migration.run')
  @Post('assessments') assessments(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.importAssessments(c, u || null, b?.rows || [], b?.preview === true);
  }
  @RequirePermission('migration.run')
  @Post('debtors') debtors(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.importDebtors(c, u || null, b?.rows || [], b?.preview === true);
  }
  @RequirePermission('migration.run')
  @Post('creditors') creditors(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.importCreditors(c, u || null, b?.rows || [], b?.preview === true);
  }
  @RequirePermission('migration.run')
  @Post('assets') assets(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.importAssets(c, u || null, b?.rows || [], b?.preview === true);
  }
}
