import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { SalaryService } from './salary.service';

@PermModule('people')
@Controller('api/salary')
export class SalaryController {
  constructor(private readonly svc: SalaryService) {}

  @Get('rounds') rounds(@Council() c: string) { return this.svc.rounds(c); }
  @Post('rounds') createRound(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createRound(c, u || null, b); }
  @Get('rounds/:id') round(@Council() c: string, @Param('id') id: string) { return this.svc.round(c, id); }
  @Post('rounds/:id/lines/:lineId') saveLine(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('lineId') lineId: string, @Body() b: any) {
    return this.svc.saveLine(c, u || null, id, lineId, b);
  }
  // Submitting a salary round commits pay changes — gated by its own permission
  // so editing HR records alone (people.edit) cannot authorise it.
  @RequirePermission('salary.submit')
  @Post('rounds/:id/submit') submit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.submit(c, u || null, id);
  }
}
