import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { MetadataService } from './metadata.service';

import { PermModule, RequirePermission } from '../auth/auth.decorators';

@PermModule('property')
@Controller('api/metadata')
export class MetadataController {
  constructor(private readonly metadata: MetadataService) {}

  @Get('entities/:entity/fields')
  getFields(@Council() council: string, @Param('entity') entity: string, @Query('all') all?: string) {
    return this.metadata.getFields(council, entity, all === '1' || all === 'true');
  }

  @RequirePermission('admin.config')
  @Post('entities/:entity/fields')
  createField(@Council() council: string, @Param('entity') entity: string, @Body() body: any) {
    return this.metadata.createCustomField(council, entity, body);
  }

  @RequirePermission('admin.config')
  @Patch('entities/:entity/fields/:code')
  updateField(@Council() council: string, @Param('entity') entity: string, @Param('code') code: string, @Body() body: any) {
    return this.metadata.updateField(council, entity, code, body);
  }

  // Delete a custom field (admin only) — blocked by the service if it's in use.
  @RequirePermission('admin.config')
  @Delete('entities/:entity/fields/:code')
  deleteField(@Council() council: string, @Param('entity') entity: string, @Param('code') code: string) {
    return this.metadata.deleteField(council, entity, code);
  }

  @Get('lookups/:setCode')
  getLookup(@Council() council: string, @Param('setCode') setCode: string, @Query('all') all?: string) {
    return all ? this.metadata.listLookupValues(council, setCode) : this.metadata.getLookup(council, setCode);
  }

  @RequirePermission('admin.config')
  @Post('lookups/:setCode')
  addLookup(@Council() council: string, @Param('setCode') setCode: string, @Body() body: any) {
    return this.metadata.addLookupValue(council, setCode, body);
  }

  @RequirePermission('admin.config')
  @Patch('lookups/:setCode/:code')
  updateLookup(@Council() council: string, @Param('setCode') setCode: string, @Param('code') code: string, @Body() body: any) {
    return this.metadata.updateLookupValue(council, setCode, code, body);
  }

  @Get('sequences')
  getSequences(@Council() council: string) {
    return this.metadata.getSequences(council);
  }

  @RequirePermission('admin.config')
  @Patch('sequences/:code')
  updateSequence(@Council() council: string, @Param('code') code: string, @Body() body: any) {
    return this.metadata.updateSequence(council, code, body);
  }

  @Get('grid-views')
  getGridViews(@Council() council: string, @Query('entity') entity?: string) {
    return this.metadata.getGridViews(council, entity);
  }

  @Get('title-types')
  getTitleTypes(@Council() council: string) {
    return this.metadata.getTitleTypes(council);
  }

  @Get('grid-views/:code/columns')
  gridColumns(@Council() council: string, @Param('code') code: string) {
    return this.metadata.getGridColumnConfig(council, code);
  }

  @RequirePermission('admin.config')
  @Post('grid-views/:code/columns')
  addColumn(@Council() council: string, @Param('code') code: string, @Body() body: { fieldCode: string }) {
    return this.metadata.addGridColumn(council, code, body.fieldCode);
  }

  @RequirePermission('admin.config')
  @Delete('grid-views/:code/columns/:fieldCode')
  removeColumn(@Council() council: string, @Param('code') code: string, @Param('fieldCode') fieldCode: string) {
    return this.metadata.removeGridColumn(council, code, fieldCode);
  }
}
