import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { VenueProgramsService } from './venue-programs.service';

/** Programs, registrations, waitlists, attendance and conversion (M18
 *  BR-13; migration 0399). */
@PermModule('venue')
@Controller('api/venue/programs')
export class VenueProgramsController {
  constructor(private readonly svc: VenueProgramsService) {}
  @Get() programs(@Council() c: string, @Query() q: any) { return this.svc.programs(c, q); }
  @Post() @RequirePermission('admin.config') saveProgram(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveProgram(c, u, b || {}); }
  @Get('reports/conversion') conversion(@Council() c: string, @Query() q: any) { return this.svc.conversionReport(c, q); }
  @Post('offers/sweep') sweep(@Council() c: string) { return this.svc.sweepOffers(c); }
  @Get(':id') getProgram(@Council() c: string, @Param('id') id: string) { return this.svc.getProgram(c, id); }
  @Post('registrations') register(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.register(c, { customerId: b?.customerId, userId: u }, b || {}); }
  @Post('registrations/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancel(c, { userId: u }, id); }
  @Put('sessions/:id/attendance') attendance(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.markAttendance(c, u, id, b?.marks || []); }
  @Get('participants/:customerId') participants(@Council() c: string, @Param('customerId') id: string) { return this.svc.participants(c, id); }
  @Post('participants/:customerId') saveParticipant(@Council() c: string, @Param('customerId') id: string, @Body() b: any) { return this.svc.saveParticipant(c, id, b || {}); }
}
