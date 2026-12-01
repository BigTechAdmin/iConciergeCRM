import { Body, Controller, Get, Header, Param, Put } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { RecoveryLettersService } from './recovery-letters.service';

/** Debt recovery letters from the council's templates (M06 WP01.30). */
@PermModule('rates')
@Controller('api/rates/recovery-letters')
export class RecoveryLettersController {
  constructor(private readonly svc: RecoveryLettersService) {}

  @Get('templates') templates(@Council() c: string) { return this.svc.templates(c); }
  @Put('templates') @RequirePermission('rates.config') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveTemplate(c, u || null, b || {}); }
  @Get('assessments/:id') forAssessment(@Council() c: string, @Param('id') id: string) { return this.svc.forAssessment(c, id); }
  @Get('actions/:id/print') @Header('Content-Type', 'text/html; charset=utf-8') letter(@Council() c: string, @Param('id') id: string) { return this.svc.letterHtml(c, id); }
  @Get('runs/:id/print') @Header('Content-Type', 'text/html; charset=utf-8') run(@Council() c: string, @Param('id') id: string) { return this.svc.runHtml(c, id); }
}
