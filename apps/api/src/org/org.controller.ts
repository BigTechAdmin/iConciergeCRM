import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { OrgService } from './org.service';
import { OrgRestructureService } from './org-restructure.service';
import { inertFileHeaders } from '../common/upload-types';
import { sendInertFileStream } from '../common/file-response';

@PermModule('people')
@Controller('api/org')
export class OrgController {
  constructor(private readonly svc: OrgService, private readonly rs: OrgRestructureService) {}

  /* Build 35: level names, the whole tree, history, drag and drop, restructures. */
  @Get('levels') levels(@Council() c: string, @Query('structureId') sid?: string) { return this.rs.levels(c, sid || null); }
  @RequirePermission('people.edit') @Post('levels') saveLevels(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.rs.saveLevels(c, u || null, b || {}); }
  @Get('nodes') nodes(@Council() c: string, @Query('structureId') sid?: string) { return this.rs.nodes(c, sid || null); }
  @Get('as-at') asAt(@Council() c: string, @Query('date') date: string, @Query('structureId') sid?: string) { return this.rs.asAt(c, date, sid || null); }
  @Get('units/:id/history') unitHistory(@Council() c: string, @Param('id') id: string) { return this.rs.unitHistory(c, id); }
  @RequirePermission('people.edit') @Post('units/:id/move') moveUnit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.rs.move(c, u || null, id, b || {}); }
  @Get('restructures') restructures(@Council() c: string) { return this.rs.list(c); }
  @RequirePermission('people.edit') @Post('restructures') saveRestructure(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.rs.save(c, u || null, b || {}); }
  @Get('restructures/:id') restructure(@Council() c: string, @Param('id') id: string) { return this.rs.get(c, id); }
  @Get('restructures/:id/preview') previewRestructure(@Council() c: string, @Param('id') id: string) { return this.rs.preview(c, id); }
  @RequirePermission('people.edit') @Post('restructures/:id/changes') addChange(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.rs.addChange(c, u || null, id, b || {}); }
  @RequirePermission('people.edit') @Post('restructures/:id/changes/:changeId/remove') removeChange(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('changeId') ch: string) { return this.rs.removeChange(c, u || null, id, ch); }
  @RequirePermission('people.edit') @Post('restructures/:id/schedule') schedule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.rs.schedule(c, u || null, id); }
  @RequirePermission('people.edit') @Post('restructures/:id/unschedule') unschedule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.rs.unschedule(c, u || null, id); }
  @RequirePermission('people.edit') @Post('restructures/:id/cancel') cancelRestructure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.rs.cancel(c, u || null, id); }
  @RequirePermission('people.edit') @Post('restructures/:id/apply') applyRestructure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.rs.apply(c, u || null, id); }

  @Get('tree') tree(@Council() c: string) { return this.svc.tree(c); }
  @Get('positions') positions(@Council() c: string, @Query('q') q?: string, @Query('unitId') unitId?: string) {
    return this.svc.positions(c, { q, unitId });
  }
  @Get('positions/:id') position(@Council() c: string, @Param('id') id: string) { return this.svc.position(c, id); }
  @Post('positions') savePosition(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.savePosition(c, u || null, b);
  }

  // ---- pickers for the editing drawers ----
  @Get('units') units(@Council() c: string) { return this.svc.units(c); }
  @Post('units') saveUnit(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveUnit(c, u || null, b); }
  @Delete('units/:id') deleteUnit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteUnit(c, u || null, id); }
  @Get('position-picker') positionPicker(@Council() c: string) { return this.svc.positionPicker(c); }
  @Get('people') people(@Council() c: string, @Query('q') q?: string) { return this.svc.people(c, q); }

  // ---- people / incumbents (authority required — people.edit) ----
  /**
   * One employee's record, and the only place the superannuation fund is ever
   * returned. The explicit permission is the whole point of the route: this
   * controller is @PermModule('people'), so a GET would otherwise derive
   * people.view, which read_only, finance_officer and three governance roles
   * hold purely so their staff pickers work. AuthGuard reads a method's
   * @RequirePermission first and only falls back to the module tag, so naming
   * people.edit here raises the bar rather than inheriting a lower one.
   *
   * It is the same authority that already writes the field, which is what keeps
   * this from widening anything: nobody can read a fund here who could not
   * already overwrite it through POST /employees.
   */
  @RequirePermission('people.edit')
  @Get('employees/:id') employee(@Council() c: string, @Param('id') id: string) { return this.svc.employee(c, id); }
  @Post('employees') saveEmployee(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveEmployee(c, u || null, b);
  }
  @Post('positions/:id/assign') assign(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.assignIncumbent(c, u || null, id, b);
  }
  @Post('positions/:id/vacate') vacate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any = {}) {
    return this.svc.vacatePosition(c, u || null, id, b);
  }

  // ---- offboarding ----
  @Get('offboarding') offboarding(@Council() c: string) { return this.svc.offboardingCases(c); }
  @Get('offboarding/:id') offboardingCase(@Council() c: string, @Param('id') id: string) { return this.svc.offboardingCase(c, id); }
  @Post('employees/:id/offboard') offboard(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any = {}) {
    return this.svc.offboard(c, u || null, id, b);
  }
  @Post('offboarding/tasks/:taskId') setOffboardTask(@Council() c: string, @ActingUser() u: string | null, @Param('taskId') taskId: string, @Body() b: any = {}) {
    return this.svc.setOffboardTask(c, u || null, taskId, b?.done);
  }

  // ---- documents on a position ----
  @Get('positions/:id/documents') posDocs(@Council() c: string, @Param('id') id: string) {
    return this.svc.listDocuments(c, 'position', id);
  }
  @Post('positions/:id/documents') addPosDoc(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.addDocument(c, u || null, 'position', id, b);
  }

  // ---- generic document download / delete ----
  @Get('documents/:id') async doc(@Council() c: string, @Param('id') id: string, @Res() res: Response) {
    const d = await this.svc.openDocument(c, id);
    const body = await d.body();
    /* Same treatment as every other stored file in this product, and for the same
       reason: this table holds employment contracts, medical certificates,
       disciplinary records and WHS incident reports, and it served them inline
       with the stored content type. The five headers are byte for byte the ones
       this route has always sent, on both branches, from the same definition. */
    if (body?.kind === 'stream') {
      await sendInertFileStream(res, d.contentType || 'application/octet-stream', d.filename,
        body.stream, `HR document ${id}`, body.size);
      return;
    }
    res.set(inertFileHeaders(d.contentType || 'application/octet-stream', d.filename));
    /* `null`, not an empty buffer, for a document row that has no file yet: express
       turns a null body into a zero-length one with `Content-Length: 0`, which is
       exactly what this route sent before and what the screen expects. */
    res.send(body ? body.data : null);
  }
  @Delete('documents/:id') delDoc(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.deleteDocument(c, u || null, id);
  }
}
