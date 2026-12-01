import { Body, Controller, Delete, Get, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { TimesheetPaperService } from './timesheet-paper.service';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { TimeService } from './time.service';

@PermModule('people')
@Controller('api/time')
export class TimeController {
  constructor(private readonly svc: TimeService, private readonly paper: TimesheetPaperService) {}

  /* ---- Build 46 (demo P1 to P5): fortnightly sheets, verification, paper and scans. */
  @Get('paper-settings') paperSettings(@Council() c: string) { return this.paper.settings(c); }
  @Post('paper-settings') @RequirePermission('payroll.approve') savePaperSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.paper.saveSettings(c, u || null, b || {}); }
  @Get('print') async print(@Council() c: string, @Query('employeeIds') ids: string, @Query('date') date: string, @Query('prefilled') prefilled: string, @Res() res: Response) {
    const r = await this.paper.print(c, { employeeIds: String(ids || '').split(',').filter(Boolean), date, prefilled: prefilled !== '0' });
    res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', 'attachment; filename="Timesheets.pdf"'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.send(r.pdf);
  }
  @Post('scans') @RequirePermission('people.edit') scan(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.paper.scan(c, u || null, b || {}); }
  @Get('scans') scans(@Council() c: string, @Query('status') status?: string) { return this.paper.scans(c, status); }
  @Get('scans/:id') scanDetail(@Council() c: string, @Param('id') id: string) { return this.paper.scanDetail(c, id); }
  @Get('scans/:id/image') async scanImage(@Council() c: string, @Param('id') id: string, @Res() res: Response) {
    const r = await this.paper.scanImage(c, id);
    res.setHeader('Content-Type', r.mime); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Disposition', 'inline'); res.send(r.data);
  }
  @Post('scans/:id/file') @RequirePermission('people.edit') fileScan(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.paper.file(c, u || null, id, b || {}); }

  @Get('timesheets') timesheets(@Council() c: string, @ActingUser() u: string | null, @Query('scope') scope?: string) {
    return this.svc.timesheets(c, u || null, { scope });
  }
  @Post('crew-entries') crewEntry(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.crewEntry(c, u || null, b || {}); }
  @Get('crew-entries') crewEntries(@Council() c: string, @Query() q: any) { return this.svc.crewEntries(c, q || {}); }
  @Get('timesheets/:id') timesheet(@Council() c: string, @Param('id') id: string) {
    return this.svc.timesheet(c, id);
  }
  @Post('timesheets') create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.create(c, u || null, b);
  }
  @Post('timesheets/:id/entries') saveEntry(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.saveEntry(c, u || null, id, b);
  }
  @Delete('timesheets/:id/entries/:entryId') deleteEntry(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('entryId') entryId: string) {
    return this.svc.deleteEntry(c, u || null, id, entryId);
  }
  /* WF-C3, WF-C10: fill a draft timesheet from the roster, the previous one or the standard week. */
  @Post('timesheets/:id/prefill') prefill(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.prefill(c, u || null, id, b || {}); }
  @Post('timesheets/:id/save-template') saveTemplate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.saveTemplate(c, u || null, id); }
  @Post('timesheets/:id/submit') async submit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    const r: any = await this.svc.submit(c, u || null, id);
    const w = await this.svc.checks(c, id).catch(() => ({ warnings: [] as any[] }));
    return { ...(r || {}), warnings: w.warnings };
  }
  @Get('timesheets/:id/checks') checks(@Council() c: string, @Param('id') id: string) { return this.svc.checks(c, id); }
  @Get('checks') checksConfig(@Council() c: string) { return this.svc.checksConfig(c); }
  @Put('checks/:code') @RequirePermission('payroll.approve') saveCheck(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveCheck(c, u || null, code, b || {}); }

  // ---- documents on a timesheet (download via GET /api/org/documents/:id) ----
  @Get('timesheets/:id/documents') docs(@Council() c: string, @Param('id') id: string) {
    return this.svc.listDocuments(c, id);
  }
  @Post('timesheets/:id/documents') addDoc(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.addDocument(c, u || null, id, b);
  }
}
