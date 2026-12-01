import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { LettersService } from './letters.service';

/**
 * Correspondence templates and letters from a record (CRM-05).
 *
 * Reading templates needs correspondence.view. Creating or changing one needs
 * correspondence.templates. Previewing and sending needs correspondence.view
 * here AND the edit permission of the record it is sent from (requests.edit,
 * complaints.edit, customers.edit), checked in the service, because sending a
 * letter is acting on that record.
 */
@PermModule('correspondence')
@Controller('api/letters')
export class LettersController {
  constructor(private readonly svc: LettersService) {}

  @Get('fields') fields(@Query('entity') e: string) { return this.svc.fields(e); }
  @Get('templates') list(@Council() c: string, @Query('entity') e: string) { return this.svc.list(c, e); }
  @Get('templates/:id/versions') versions(@Council() c: string, @Param('id') id: string) { return this.svc.versions(c, id); }
  @RequirePermission('correspondence.templates') @Post('templates') save(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.save(c, u?.id ?? null, b); }
  @RequirePermission('correspondence.view') @Post('preview') preview(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.preview(c, u, b); }
  @RequirePermission('correspondence.view') @Post('send') send(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.send(c, u, b); }
  @Get('sent') sent(@Council() c: string, @Query('entity') e: string, @Query('recordId') r: string) { return this.svc.sentFor(c, e, r); }
}
