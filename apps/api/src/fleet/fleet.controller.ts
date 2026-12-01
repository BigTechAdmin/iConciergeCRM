import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { FleetService } from './fleet.service';

/** The fleet officer's side of pool vehicles (build 43): drivers, vehicle key and
 *  mailbox details, keys and the connection settings. Under Plant and Fleet. */
@PermModule('plant')
@Controller('api/fleet')
export class FleetController {
  constructor(private readonly fleet: FleetService) {}
  @Get('settings') settings(@Council() c: string) { return this.fleet.publicSettings(c); }
  @RequirePermission('plant.rates') @Post('settings') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.fleet.saveSettings(c, u || null, b || {}); }
  @RequirePermission('plant.rates') @Post('settings/test') test(@Council() c: string) { return this.fleet.testCabinet(c); }
  @Get('drivers') drivers(@Council() c: string) { return this.fleet.drivers(c); }
  @Get('employees') employees(@Council() c: string) { return this.fleet.employees(c); }
  @Post('drivers') saveDriver(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.fleet.saveDriver(c, u || null, b || {}); }
  @Get('vehicles') vehicles(@Council() c: string) { return this.fleet.vehicles(c); }
  @Post('vehicles/:id') setVehicle(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.fleet.setVehicle(c, u || null, id, b || {}); }
  @Get('bookings/:id/keys') keys(@Council() c: string, @Param('id') id: string) { return this.fleet.keyLog(c, id); }
  @Post('bookings/:id/keys') manualKey(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.fleet.manualKey(c, u || null, id, String(b?.action || '')); }
  @RequirePermission('plant.rates') @Post('keys/poll') poll(@Council() c: string) { return this.fleet.pollKeys(c); }
  @RequirePermission('plant.rates') @Post('keys/late') late(@Council() c: string) { return this.fleet.flagLate(c).then((n) => ({ flagged: n })); }
}
