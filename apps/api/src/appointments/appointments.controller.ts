import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { AppointmentsService } from './appointments.service';

/**
 * Customer Appointments API. Gated `@PermModule('appointments')`: reads need
 * appointments.view, writes appointments.edit (derived automatically).
 */
@PermModule('appointments')
@Controller('api/appointments')
export class AppointmentsController {
  constructor(private readonly svc: AppointmentsService) {}

  // Hosts
  @Get('hosts') hosts(@Council() c: string, @Query('activeOnly') a?: string) { return this.svc.listHosts(c, { activeOnly: a === '1' || a === 'true' }); }
  @Post('hosts') saveHost(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveHost(c, u || null, b); }
  @Delete('hosts/:id') deleteHost(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteHost(c, u || null, id); }
  // The times a host can actually be seen on a date — the same answer the resident
  // app is given, so the counter and the app work from one diary, not two.
  @Get('hosts/:id/times') hostTimes(@Council() c: string, @Param('id') id: string, @Query('date') date: string, @Query('duration') duration?: string) { return this.svc.availableTimes(c, id, date, Number(duration) || undefined); }

  // Appointments
  @Get() list(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string, @Query('customerId') customerId?: string, @Query('hostId') hostId?: string, @Query('status') status?: string, @Query('q') q?: string) {
    return this.svc.list(c, { from, to, customerId, hostId, status, q });
  }
  /* How many appointments the same filters really match. The register above
     returns 1,000 ordered by start date descending and the grid filters THOSE in
     the browser, so a counter booking twenty a day passed the cap inside three
     months and an officer checking last year's meeting was shown next month's
     diary. Separate endpoint, called once per screen open, so the hot register
     read is unchanged; see common/register-cap.ts.
     DECLARED BEFORE ':id', which would otherwise swallow "count" as an id and
     answer this with a 404 about an appointment nobody asked for. */
  @Get('count') listCount(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string, @Query('customerId') customerId?: string, @Query('hostId') hostId?: string, @Query('status') status?: string, @Query('q') q?: string) {
    return this.svc.listCount(c, { from, to, customerId, hostId, status, q });
  }
  @Get(':id') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b); }
  @Post(':id/status') setStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setStatus(c, u || null, id, b?.status, b?.reason); }
  @Post(':id/confirm') confirm(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.setStatus(c, u || null, id, 'confirmed'); }
  @Post(':id/checkin') checkin(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.setStatus(c, u || null, id, 'checked_in'); }
  @Post(':id/checkout') checkout(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.setStatus(c, u || null, id, 'checked_out'); }
  @Post(':id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setStatus(c, u || null, id, 'cancelled', b?.reason); }
}
