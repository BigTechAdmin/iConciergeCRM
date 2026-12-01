import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PropertyDetailService } from './property-detail.service';

import { PermModule } from '../auth/auth.decorators';

@PermModule('property')
@Controller('api/properties')
export class PropertyDetailController {
  constructor(private readonly svc: PropertyDetailService) {}

  // two-segment path so it can never be mistaken for /:id
  @Get('search/address')
  suggest(@Council() c: string, @Query('q') q: string) { return this.svc.suggestAddress(c, q || ''); }

  @Get('search/address-full')
  quickFind(@Council() c: string, @Query('q') q: string) { return this.svc.quickFind(c, q || ''); }

  @Patch(':id/location')
  setLocation(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.setLocation(c, u || null, id, Number(b.lat), Number(b.lng));
  }

  @Get(':id/parcels')       parcels(@Council() c: string, @Param('id') id: string) { return this.svc.listParcels(c, id); }
  @Patch('parcels/:pid')    editParcel(@Council() c: string, @ActingUser() u: string | null, @Param('pid') pid: string, @Body() b: any) { return this.svc.updateParcel(c, u || null, pid, b); }
  @Post(':id/parcels')      addParcel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addParcel(c, u || null, id, b); }
  @Get(':id/audit')         audit(@Council() c: string, @Param('id') id: string) { return this.svc.auditHistory(c, id); }

  @Get('attribute-types')   attrTypes(@Council() c: string) { return this.svc.listAttributeTypes(c); }
  @Get('attribute-config/:code') attrCfg(@Council() c: string, @Param('code') code: string) { return this.svc.attributeConfig(c, code); }
  @Post('attribute-config/:code') saveAttrCfg(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveAttributeConfig(c, u || null, code, b); }
  @Get(':id/attributes')    attrs(@Council() c: string, @Param('id') id: string) { return this.svc.listAttributes(c, id); }
  @Post('attributes/bulk')  bulkAttr(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.bulkAddAttribute(c, u || null, b); }
  @Post(':id/attributes')   addAttr(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addAttribute(c, u || null, id, b); }
  @Delete('attributes/:aid') delAttr(@Council() c: string, @ActingUser() u: string | null, @Param('aid') aid: string) { return this.svc.deleteAttribute(c, u || null, aid); }

  @Get(':id/improvements')  imps(@Council() c: string, @Param('id') id: string) { return this.svc.listImprovements(c, id); }
  @Post(':id/improvements') addImp(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addImprovement(c, u || null, id, b); }
  @Delete('improvements/:iid') delImp(@Council() c: string, @ActingUser() u: string | null, @Param('iid') iid: string) { return this.svc.deleteImprovement(c, u || null, iid); }

  @Get(':id/roles')         roles(@Council() c: string, @Param('id') id: string) { return this.svc.listRoles(c, id); }
  @Post(':id/roles')        addRole(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addRole(c, u || null, id, b); }
  @Patch('roles/:rid/end')  endRole(@Council() c: string, @ActingUser() u: string | null, @Param('rid') rid: string) { return this.svc.endRole(c, u || null, rid); }
  @Patch('roles/:rid/primary') setPrimary(@Council() c: string, @ActingUser() u: string | null, @Param('rid') rid: string) { return this.svc.setPrimaryRole(c, u || null, rid); }
  @Post(':id/ownership/transfer') transfer(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.transferOwnership(c, u || null, id, b); }

  @Get(':id/valuations')    vals(@Council() c: string, @Param('id') id: string) { return this.svc.listValuations(c, id); }
  @Post(':id/valuations')   addVal(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addValuation(c, u || null, id, b); }
  @Delete('valuations/:vid') delVal(@Council() c: string, @ActingUser() u: string | null, @Param('vid') vid: string) { return this.svc.deleteValuation(c, u || null, vid); }

  @Get(':id/attachments')   atts(@Council() c: string, @Param('id') id: string) { return this.svc.listAttachments(c, id); }
  @Post(':id/attachments')  addAtt(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addAttachment(c, u || null, id, b); }
  @Delete('attachments/:aid') delAtt(@Council() c: string, @ActingUser() u: string | null, @Param('aid') aid: string) { return this.svc.deleteAttachment(c, u || null, aid); }
}

/* Build 38 (Changes for Claude version 8): the Land Parcels register. Ownership belongs to land
   parcels: a parcel is made on its own, its owners recorded against it, and a property created
   from one parcel or several. Property access governs it, as it does the parcels on a property. */
@PermModule('property')
@Controller('api/land-parcels')
export class LandParcelsController {
  constructor(private readonly svc: PropertyDetailService) {}
  @Get()                    list(@Council() c: string, @Query() q: any) { return this.svc.listLandParcels(c, q || {}); }
  @Post()                   create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createLandParcel(c, u || null, b || {}); }
  @Get(':id')               one(@Council() c: string, @Param('id') id: string) { return this.svc.landParcel(c, id); }
  @Patch(':id')             edit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.updateParcel(c, u || null, id, b || {}); }
  @Post(':id/owners')       addOwner(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addParcelOwner(c, u || null, id, b || {}); }
  @Post('link/:propertyId') link(@Council() c: string, @ActingUser() u: string | null, @Param('propertyId') pid: string, @Body() b: any) { return this.svc.linkParcels(c, u || null, pid, b || {}); }
}
