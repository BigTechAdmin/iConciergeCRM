import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { ActingUser } from '../common/acting-user.decorator';
import { Council } from '../common/council.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { PlantReportsService } from './plant-reports.service';

/** Plant and fleet reports (M14). Under Plant: plant.view. */
@PermModule('plant')
@Controller('api/plant/reports')
export class PlantReportsController {
  constructor(private readonly svc: PlantReportsService) {}

  @Get('register') register(@Council() c: string, @ActingUser() u: string | null, @Query() q: any) { return this.svc.register(c, q || {}, u); }
  /* WP10.08: an officer's own layouts of the fleet register, and the shared ones.
     Saving a layout changes nothing but the view, so plant.view is enough. */
  @Get('register/layouts') layouts(@Council() c: string, @ActingUser() u: string | null) { return this.svc.layouts(c, u); }
  @Post('register/layouts') @RequirePermission('plant.view') saveLayout(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveLayout(c, u, b || {}); }
  @Delete('register/layouts/:id') @RequirePermission('plant.view') deleteLayout(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteLayout(c, u, id); }
  @Get('cost-categories') costs(@Council() c: string, @Query() q: any) { return this.svc.costCategories(c, q || {}); }
  @Get('expenditure-income') expInc(@Council() c: string, @Query() q: any) { return this.svc.expenditureIncome(c, q || {}); }
}
