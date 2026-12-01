import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RegistersService } from './registers.service';

import { PermModule } from '../auth/auth.decorators';

@PermModule('property')
@Controller('api/registers')
export class RegistersController {
  constructor(private readonly svc: RegistersService) {}

  @Get('street-types') streetTypes(@Council() c: string) { return this.svc.streetTypes(c); }
  @Get('level-types')  levelTypes(@Council() c: string) { return this.svc.levelTypes(c); }
  @Get('unit-types')   unitTypes(@Council() c: string) { return this.svc.unitTypes(c); }
  @Get('suburbs')      suburbs(@Council() c: string) { return this.svc.suburbs(c); }

  @Get('streets/:id')  getStreet(@Council() c: string, @Param('id') id: string) { return this.svc.getStreet(c, id); }
  @Post('streets')     createStreet(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createStreet(c, u || null, b); }
  @Patch('streets/:id') updateStreet(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.updateStreet(c, u || null, id, b); }
  @Delete('streets/:id') deleteStreet(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteStreet(c, u || null, id); }

  @Get('suburbs/:id')  getSuburb(@Council() c: string, @Param('id') id: string) { return this.svc.getSuburb(c, id); }
  @Post('suburbs')     createSuburb(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createSuburb(c, u || null, b); }
  @Patch('suburbs/:id') updateSuburb(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.updateSuburb(c, u || null, id, b); }
}
