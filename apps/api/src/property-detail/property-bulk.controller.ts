import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule } from '../auth/auth.decorators';
import { PropertyBulkService } from './property-bulk.service';

/** Build 36: bulk update of property data, and the kerbside panel on the property form. */
@PermModule('property')
@Controller('api')
export class PropertyBulkController {
  constructor(private readonly svc: PropertyBulkService) {}

  @Post('property-bulk/count') @HttpCode(200) count(@Council() c: string, @Body() b: any) { return this.svc.count(c, b?.selection || b || {}); }
  @Post('property-bulk/apply') @HttpCode(200) apply(@Council() c: string, @CurrentUser() user: any, @ActingUser() u: string | null, @Body() b: any) { return this.svc.apply(c, user, u || null, b || {}); }
  @Get('property-bulk/places') places(@Council() c: string, @Query('kind') kind?: string, @Query('q') q?: string) { return this.svc.places(c, kind || 'street', q || ''); }
  @Get('property-collection-options') options(@Council() c: string) { return this.svc.collectionOptions(c); }
  @Get('properties/:id/collection') collection(@Council() c: string, @Param('id') id: string) { return this.svc.propertyCollection(c, id); }
  @Post('properties/:id/collection') @HttpCode(200) saveCollection(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveCollection(c, u || null, id, b || {}); }
}
