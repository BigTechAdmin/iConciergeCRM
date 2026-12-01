import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { PropertiesService } from './properties.service';
import { DynamicQueryService, GridRequest } from '../query/dynamic-query.service';
import { EntityWriterService } from '../write/entity-writer.service';
import { AddressService } from './address.service';

@PermModule('property')
@Controller('api/properties')
export class PropertiesController {
  constructor(
    private readonly properties: PropertiesService,
    private readonly grid: DynamicQueryService,
    private readonly writer: EntityWriterService,
    private readonly address: AddressService,
  ) {}

  @RequirePermission('property.edit') @Post()
  async create(@Council() council: string, @ActingUser() user: string | null, @Body() body: Record<string, any>) {
    const { address, ...rest } = body;
    const res: any = await this.writer.create(council, user || null, 'property', 'property', 'property', rest);
    if (address) await this.address.save(council, user || null, res.id, address);
    return res;
  }

  @RequirePermission('property.edit') @Patch(':id')
  async update(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Body() body: Record<string, any>) {
    const { address, ...rest } = body;
    const res = await this.writer.update(council, user || null, 'property', 'property', 'property', id, rest);
    if (address) await this.address.save(council, user || null, id, address);
    return res;
  }

  /**
   * Powers the "All Properties" filter-header grid. Filters arrive as
   * ?f_<code>=value pairs; paging/sort as query params. Returns column
   * metadata + rows + the cog-menu row actions.
   */
  @Get()
  async list(
    @Council() council: string,
    @Query() query: Record<string, string>,
  ) {
    const filters: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) {
      if (k.startsWith('f_')) filters[k.slice(2)] = v;
    }
    const req: GridRequest = {
      filters,
      page: Math.max(1, Number(query.page) || 1),
      pageSize: query.pageSize ? Math.max(1, Math.min(Number(query.pageSize) || 0, 500)) || undefined : undefined,
      sort: query.sort,
      sortDir: query.sortDir === 'desc' ? 'desc' : 'asc',
    };
    const gridCode = query.view || 'ALL_PROPERTIES';
    return this.grid.getGrid(council, gridCode, req);
  }

  // Resolve assessment ↔ property ↔ customer links from any one of them (declared
  // before the :id catch-all).
  @Get('links')
  resolveLinks(@Council() council: string, @Query('assessmentId') assessmentId?: string, @Query('propertyId') propertyId?: string, @Query('customerId') customerId?: string) {
    return this.properties.resolveLinks(council, { assessmentId, propertyId, customerId });
  }

  @Get(':id')
  getOne(@Council() council: string, @Param('id') id: string) {
    return this.properties.getOne(council, id);
  }

  @RequirePermission('property.edit') @Patch(':id/retire')
  retire(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string) {
    return this.properties.retire(council, user || null, id);
  }

  @RequirePermission('property.edit') @Patch(':id/cancel')
  cancel(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string) {
    return this.properties.cancel(council, user || null, id);
  }

  @RequirePermission('property.edit') @Patch(':id/restore')
  restore(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string) {
    return this.properties.restore(council, user || null, id);
  }

  @RequirePermission('property.delete') @Delete(':id')
  remove(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string, @Query('force') force?: string) {
    return this.properties.remove(council, user || null, id, force === '1' || force === 'true');
  }
}
