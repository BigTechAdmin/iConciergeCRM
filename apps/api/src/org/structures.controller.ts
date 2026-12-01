import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { StructuresService } from './structures.service';

/* The organisation structures a council runs at once. Reading them is
 * people.view, like the org chart; creating one or moving somebody between
 * units of one is people.edit. Nothing here can touch the operational
 * structure's shape, which the service refuses by name — that is what the
 * Positions screen is for, and it is where approvals and payroll route. */
@PermModule('people')
@Controller('api/org/structures')
export class StructuresController {
  constructor(private readonly svc: StructuresService) {}

  @Get() list(@Council() c: string) { return this.svc.list(c); }
  /** Build 53: which structure each workflow follows. */
  @Get('usage') usage(@Council() c: string) { return this.svc.usage(c); }
  @RequirePermission('people.edit')
  @Post('usage') saveUsage(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveUsage(c, u || null, b || {}); }
  @Get(':id/tree') tree(@Council() c: string, @Param('id') id: string) { return this.svc.tree(c, id); }
  @Get(':id/placements') placements(@Council() c: string, @Param('id') id: string) { return this.svc.placements(c, id); }

  @RequirePermission('people.edit')
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b); }

  @RequirePermission('people.edit')
  @Post('placements') place(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.place(c, u || null, b); }

  @RequirePermission('people.edit')
  @Delete('placements/:id') unplace(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.unplace(c, u || null, id);
  }
}
