import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { ProcessService } from './process.service';
import { ProcessAnalysisService } from './process.analysis.service';
import { ProcessRunService } from './process.run.service';
import { ProcessAiService } from './process.ai.service';
import { ProcessExportService } from './process.export.service';
import { XLSX_CONTENT_TYPE } from '../common/xlsx';

/**
 * A download filename, made safe for an HTTP header.
 *
 * The name is built from the process CODE, which is free text a staff member
 * types. Node refuses to set a header containing a character outside Latin-1 and
 * throws ERR_INVALID_CHAR, so an em dash or a non-breaking space pasted out of
 * Word into a process code made EVERY Excel and BPMN download of that process
 * return a 500, with nothing on the screen to say why. A double quote did not
 * throw: it closed the quoted string early and the browser saved the file under
 * the truncated name instead.
 *
 * Both halves are emitted. `filename` is the plain ASCII fallback every client
 * understands; `filename*` carries the real name, percent-encoded as RFC 5987,
 * for the ones that read it - so "Rates — notices.xlsx" downloads under its own
 * name where it can and under a readable one where it cannot.
 */
function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '') || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * Process mapping - the staff API.
 *
 * Gated `@PermModule('process')`, so a GET needs process.view and an ordinary
 * write needs process.edit. Four things are not ordinary and carry their own:
 *
 *   process.publish  make a draft the version the council reads. The gate, and
 *                    deliberately not held by the Business Improvement Officer
 *                    who draws the map. Drawing what happens and deciding that
 *                    it is now what should happen are two different acts.
 *   process.review   record findings and decisions on a service review.
 *   process.run      start, advance and cancel a live run.
 *   process.admin    retire a process, and attach one to a register. Attaching
 *                    is here rather than under edit because auto_start on a
 *                    link is the one setting in this module that can begin
 *                    creating work nobody asked for.
 *
 * Validation is readable without publishing: a council should be able to see
 * what is wrong with a map before it decides whether to fix it, and putting
 * that behind the publish permission would mean the person who can fix it
 * cannot see it.
 */
@PermModule('process')
@Controller('api/process')
export class ProcessController {
  constructor(
    private readonly svc: ProcessService,
    private readonly analysis: ProcessAnalysisService,
    private readonly runs: ProcessRunService,
    private readonly ai: ProcessAiService,
    private readonly exports: ProcessExportService,
  ) {}

  /* ---------------------------------------------------------------- EXPORTS
   *
   * All `process.view`, and that is the decision worth stating: exporting is
   * READING. A council that lets somebody see the register has already let
   * them see everything in these files, and an export permission would only
   * mean the officer who has to hand the map to an auditor cannot, while still
   * being able to read it off the screen and retype it.
   *
   * The picture (SVG, and the printed page a PDF is made from) is NOT here. It
   * is produced in the browser from the diagram already on the screen, so that
   * this product has one layout rather than two that drift. See the header of
   * process.export.service.ts.
   */

  /** The register as a spreadsheet. Takes the same filters the list does, so
   *  what downloads is what is on the screen rather than everything. */
  @Get('export/register.csv')
  async registerCsv(@Council() council: string, @Query() q: any, @Res() res: Response) {
    const csv = await this.exports.registerCsv(council, {
      search: q.search, criticality: q.criticality, status: q.status,
      orgUnitId: q.orgUnitId, classification: q.classification,
      dueForReview: q.dueForReview === 'true', includeRetired: q.includeRetired === 'true',
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="process-register-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(csv);
  }

  @Get('export/register.xlsx')
  async registerXlsx(@Council() council: string, @Query() q: any, @Res() res: Response) {
    const bytes = await this.exports.registerXlsx(council, {
      search: q.search, criticality: q.criticality, status: q.status,
      orgUnitId: q.orgUnitId, classification: q.classification,
      dueForReview: q.dueForReview === 'true', includeRetired: q.includeRetired === 'true',
    });
    res.setHeader('Content-Type', XLSX_CONTENT_TYPE);
    res.setHeader('Content-Disposition', `attachment; filename="process-register-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    res.send(bytes);
  }

  /** One map as a workbook: the summary, the steps, the flow and the records. */
  @Get('versions/:id/export.xlsx')
  async versionXlsx(@Council() council: string, @Param('id') id: string, @Res() res: Response) {
    const { bytes, filename } = await this.exports.versionXlsx(council, id);
    res.setHeader('Content-Type', XLSX_CONTENT_TYPE);
    res.setHeader('Content-Disposition', contentDisposition(filename));
    res.send(bytes);
  }

  /** One map as BPMN 2.0, so a council can take its work somewhere else. */
  @Get('versions/:id/export.bpmn')
  async versionBpmn(@Council() council: string, @Param('id') id: string, @Res() res: Response) {
    const { xml, filename } = await this.exports.versionBpmn(council, id);
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition(filename));
    res.send(xml);
  }

  /* ------------------------------------------------------------------- AI
   *
   * Everything here is `process.edit`, and NOTHING here is `process.publish`.
   * That is the whole security story of this feature in one line: the model
   * may fill in a draft, which is what an officer with edit may do, and it may
   * not make a draft the council's procedure, which is what only publish does.
   *
   * There is no AI route that takes a published version. Each of these starts
   * from a draft somebody deliberately took, or (for the future state) creates
   * one, and the ordinary publish gate is still the only way anything reaches
   * the people who read the map.
   */

  /** Draft a map from a description, or from the text of an existing procedure. */
  @Post('versions/:id/ai/draft')
  aiDraft(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.ai.draftFromText(council, user, id, body || {});
  }

  /** What each step creates, and which class it belongs to. Returned for a
   *  records officer to accept one at a time, never written. */
  @Get('versions/:id/ai/records')
  aiRecords(@Council() council: string, @Param('id') id: string) {
    return this.ai.suggestRecords(council, id);
  }

  /** Draft the future state from what a review found. `process.review`,
   *  because the findings are the input and recording them is that grant. */
  @Post('processes/:id/ai/future-state')
  @RequirePermission('process.review')
  aiFutureState(@Council() council: string, @ActingUser() user: string | null,
                @Param('id') id: string, @Body() body: any) {
    return this.ai.futureState(council, user, id, body?.reviewId);
  }

  /* ----------------------------------------------------------- the register */

  @Get('processes')
  list(@Council() council: string, @Query() q: any) {
    return this.svc.list(council, {
      search: q.search, criticality: q.criticality, status: q.status,
      orgUnitId: q.orgUnitId, classification: q.classification,
      dueForReview: q.dueForReview === 'true',
      includeRetired: q.includeRetired === 'true',
    });
  }

  @Get('health')
  health(@Council() council: string) { return this.analysis.health(council); }

  @Get('continuity')
  continuity(@Council() council: string) { return this.analysis.continuity(council); }

  @Get('delegations')
  delegations(@Council() council: string) { return this.analysis.delegations(council); }

  @Get('records')
  records(@Council() council: string, @Query() q: any) {
    return this.analysis.recordsByClass(council, {
      classification: q.classification,
      publishedOnly: q.publishedOnly !== 'false',
    });
  }

  @Get('records/gaps')
  recordGaps(@Council() council: string, @Query('authorityId') authorityId?: string) {
    return this.analysis.classesWithoutProcess(council, authorityId);
  }

  /* How big the gap in the map really is. The list above returns 500 unmapped
     classes and says nothing about the rest, and a NSW functional retention
     authority runs to several thousand classes — so a council at the start of this
     work saw a wall of 500 out of three thousand and read the gap as five times
     smaller than it is, which is the direction that makes it look finishable.
     This list is the one place in the module where the NUMBER is the answer, so it
     comes from the database over the whole predicate; see common/register-cap.ts. */
  @Get('records/gaps/count')
  recordGapsCount(@Council() council: string, @Query('authorityId') authorityId?: string) {
    return this.analysis.classesWithoutProcessCount(council, authorityId);
  }

  /** Which published process governs a given register record. Called from other
   *  modules, which is why it is a query rather than a path segment: an entity
   *  code is free text and would otherwise need escaping. */
  @Get('for-entity')
  forEntity(@Council() council: string, @Query('entityCode') entityCode: string, @Query('typeKey') typeKey?: string) {
    return this.analysis.forEntity(council, entityCode, typeKey);
  }

  @Get('processes/:id')
  get(@Council() council: string, @Param('id') id: string) { return this.svc.get(council, id); }

  @Post('processes')
  create(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    return this.svc.create(council, user, body);
  }

  @Patch('processes/:id')
  update(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.update(council, user, id, body);
  }

  @Post('processes/:id/retire')
  @RequirePermission('process.admin')
  retire(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.retire(council, user, id, body?.reason);
  }

  /* ------------------------------------------------------------- versions */

  @Get('versions/:id')
  getVersion(@Council() council: string, @Param('id') id: string) { return this.svc.getVersion(council, id); }

  @Post('processes/:id/versions')
  newDraft(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.newDraft(council, user, id, body?.fromVersionId);
  }

  @Patch('versions/:id')
  updateVersion(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.updateVersion(council, user, id, body);
  }

  @Delete('versions/:id')
  discardDraft(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string) {
    return this.svc.discardDraft(council, user, id).then(() => ({ ok: true }));
  }

  @Get('versions/:id/validate')
  validate(@Council() council: string, @Param('id') id: string) {
    return this.svc.validate(council, id).then((findings) => ({
      findings,
      errorCount: findings.filter((f) => f.severity === 'error').length,
      findingCount: findings.filter((f) => f.severity === 'finding').length,
      canPublish: !findings.some((f) => f.severity === 'error'),
    }));
  }

  @Post('versions/:id/publish')
  @RequirePermission('process.publish')
  publish(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.publish(council, user, id, body?.changeNote);
  }

  @Get('compare')
  compare(@Council() council: string, @Query('baseline') baseline: string, @Query('target') target: string) {
    return this.analysis.compare(council, baseline, target);
  }

  /* -------------------------------------------------------------- builder */

  @Post('versions/:id/lanes')
  saveLane(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.saveLane(council, user, id, body);
  }

  @Delete('versions/:id/lanes/:laneId')
  deleteLane(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Param('laneId') laneId: string) {
    return this.svc.deleteLane(council, user, id, laneId).then(() => ({ ok: true }));
  }

  @Post('versions/:id/steps')
  saveStep(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.saveStep(council, user, id, body);
  }

  @Delete('versions/:id/steps/:stepId')
  deleteStep(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Param('stepId') stepId: string) {
    return this.svc.deleteStep(council, user, id, stepId).then(() => ({ ok: true }));
  }

  @Post('versions/:id/steps/:stepId/move')
  moveStep(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string,
           @Param('stepId') stepId: string, @Body() body: any) {
    return this.svc.moveStep(council, user, id, stepId, body?.direction === 'up' ? 'up' : 'down');
  }

  @Post('versions/:id/transitions')
  saveTransition(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.saveTransition(council, user, id, body);
  }

  @Delete('versions/:id/transitions/:transitionId')
  deleteTransition(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string,
                   @Param('transitionId') transitionId: string) {
    return this.svc.deleteTransition(council, user, id, transitionId).then(() => ({ ok: true }));
  }

  @Post('versions/:id/records')
  saveStepRecord(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.saveStepRecord(council, user, id, body);
  }

  @Delete('versions/:id/records/:recordId')
  deleteStepRecord(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string,
                   @Param('recordId') recordId: string) {
    return this.svc.deleteStepRecord(council, user, id, recordId).then(() => ({ ok: true }));
  }

  /* --------------------------------------------- dependencies, links, reviews */

  @Post('processes/:id/dependencies')
  saveDependency(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.saveDependency(council, user, id, body);
  }

  @Delete('processes/:id/dependencies/:depId')
  deleteDependency(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Param('depId') depId: string) {
    return this.svc.deleteDependency(council, user, id, depId).then(() => ({ ok: true }));
  }

  @Post('processes/:id/links')
  @RequirePermission('process.admin')
  saveLink(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.saveLink(council, user, id, body);
  }

  @Delete('processes/:id/links/:linkId')
  @RequirePermission('process.admin')
  deleteLink(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Param('linkId') linkId: string) {
    return this.svc.deleteLink(council, user, id, linkId).then(() => ({ ok: true }));
  }

  @Post('processes/:id/reviews')
  @RequirePermission('process.review')
  saveReview(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.saveReview(council, user, id, body);
  }

  /* ------------------------------------------------------------------ runs */

  @Get('runs')
  listRuns(@Council() council: string, @Query() q: any) {
    return this.runs.list(council, {
      processId: q.processId, status: q.status,
      subjectEntity: q.subjectEntity, subjectId: q.subjectId,
    });
  }

  /* How many runs the same filters really match, and how many are still running. The
     register above returns 500 ordered by start date DESC and the grid filters THOSE
     in the browser. A run is created BY the product rather than typed in, so this is
     the fastest register here to pass its cap, and what fell off was the FINISHED
     runs - which is the half the register exists for, because "was this process
     actually followed" is always asked afterwards. Separate endpoint, called once per
     screen open; see common/register-cap.ts.
     DECLARED BEFORE 'runs/:id', which would otherwise swallow "count" as an id and
     answer this with a 404 about a run nobody asked for. */
  @Get('runs/count')
  runsCount(@Council() council: string, @Query() q: any) {
    return this.runs.listCount(council, {
      processId: q.processId, status: q.status,
      subjectEntity: q.subjectEntity, subjectId: q.subjectId,
    });
  }

  @Get('runs/overdue')
  overdueRuns(@Council() council: string) { return this.runs.overdue(council); }

  @Get('runs/:id')
  getRun(@Council() council: string, @Param('id') id: string) { return this.runs.get(council, id); }

  @Post('processes/:id/runs')
  @RequirePermission('process.run')
  startRun(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.runs.start(council, user, id, body);
  }

  @Post('runs/:id/advance')
  @RequirePermission('process.run')
  advanceRun(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.runs.advance(council, user, id, body);
  }

  @Post('runs/:id/assign')
  @RequirePermission('process.run')
  assignRun(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.runs.assign(council, user, id, body);
  }

  @Post('runs/:id/cancel')
  @RequirePermission('process.run')
  cancelRun(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: any) {
    return this.runs.cancel(council, user, id, body?.reason);
  }
}
