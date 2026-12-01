import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { HrFormsService } from './hrforms.service';

@PermModule('people')
@Controller('api/hrforms')
export class HrFormsController {
  constructor(private readonly svc: HrFormsService) {}

  @Get('types') types(@Council() c: string) { return this.svc.types(c); }
  @Post('types') saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, b); }
  @Delete('types/:id') deleteType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteType(c, u || null, id); }
  @Get('submissions') submissions(@Council() c: string, @ActingUser() u: string | null, @Query('scope') scope?: string) {
    return this.svc.submissions(c, u || null, { scope });
  }
  @Get('submissions/:id') submission(@Council() c: string, @Param('id') id: string) { return this.svc.submission(c, id); }
  @Post('submissions') submit(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.submit(c, u || null, b);
  }
}
