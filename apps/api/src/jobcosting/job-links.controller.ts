import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { JobLinksService } from './job-links.service';

/** Jobs linked to requests, CAR systems and the field (M16). Under Jobs:
 *  jobs.view to read, jobs.edit to raise or record. An integration client
 *  given jobs.edit can raise a job for its CAR and read it back. */
@PermModule('jobs')
@Controller('api/jobs')
export class JobLinksController {
  constructor(private readonly svc: JobLinksService) {}

  @Put('jobs/:id/links') links(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveLinks(c, u || null, id, b || {}); }
  @Post('from-request/:requestId') @HttpCode(200) fromRequest(@Council() c: string, @ActingUser() u: string | null, @Param('requestId') id: string, @Body() b: any) { return this.svc.raiseFromRequest(c, u || null, id, b || {}); }
  @Get('for-request/:requestId') forRequest(@Council() c: string, @Param('requestId') id: string) { return this.svc.jobsForRequest(c, id); }
  @Get('coding-rules') codingRules(@Council() c: string) { return this.svc.codingRules(c); }
  @Post('coding-rules') @HttpCode(200) @RequirePermission('jobs.config') saveCodingRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCodingRule(c, u || null, b || {}); }
  @Get('coding-rules/suggest') suggest(@Council() c: string, @Query() q: any) { return this.svc.suggestCoding(c, q || {}); }
  @Get('reports/cost-by') costBy(@Council() c: string, @Query() q: any) { return this.svc.costReport(c, q || {}); }
  @Post('car') @HttpCode(200) car(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.carJob(c, u || null, b || {}); }
  @Get('car/:system/:ref') carStatus(@Council() c: string, @Param('system') s: string, @Param('ref') r: string) { return this.svc.carStatus(c, s, r); }
  @Get('field/jobs') fieldJobs(@Council() c: string) { return this.svc.fieldJobs(c); }
  @Get('jobs/:id/field-records') fieldRecords(@Council() c: string, @Param('id') id: string) { return this.svc.fieldRecords(c, id); }
  @Post('jobs/:id/field-records') @HttpCode(200) addField(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addFieldRecord(c, u || null, id, b || {}); }
}
