import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { PlantRecordsService } from './plant-records.service';

/** Service history, registration, inspection, certification and insurance
 *  (WP10.14, WP10.21, WP10.23; migration 0408). Under Plant: plant.view to read,
 *  plant.edit to record. */
@PermModule('plant')
@Controller('api/plant/records')
export class PlantRecordsController {
  constructor(private readonly svc: PlantRecordsService) {}
  @Get('service-history/:plantId') history(@Council() c: string, @Param('plantId') id: string) { return this.svc.serviceHistory(c, id); }
  @Post('service-history/:plantId') addService(@Council() c: string, @ActingUser() u: string | null, @Param('plantId') id: string, @Body() b: any) { return this.svc.recordAdHocService(c, u, id, b || {}); }
  @Get('compliance') compliance(@Council() c: string, @Query() q: any) { return this.svc.compliance(c, q || {}); }
  @Post('compliance') saveCompliance(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCompliance(c, u, b || {}); }
  @Post('compliance/:id/renew') renew(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.renewCompliance(c, u, id, b || {}); }
  @Get('insurance-schedule') insurance(@Council() c: string) { return this.svc.insuranceSchedule(c); }
}

/** The attractive items register (WP10.17): tracked, not capitalised. Under
 *  Assets: assets.view to read, assets.edit to record. */
@PermModule('assets')
@Controller('api/assets/attractive')
export class AttractiveItemsController {
  constructor(private readonly svc: PlantRecordsService) {}
  @Get() items(@Council() c: string, @Query() q: any) { return this.svc.items(c, q || {}); }
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveItem(c, u, b || {}); }
  @Get(':id') item(@Council() c: string, @Param('id') id: string) { return this.svc.item(c, id); }
  @Post(':id/events') event(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.itemEvent(c, u, id, b || {}); }
}
