import { Body, Controller, ForbiddenException, Get, Header, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, hasPermission } from '../auth/auth.decorators';
import { ImportsService } from './imports.service';

/**
 * ImportsController — generic import/export for ANY module. Because a single
 * endpoint can touch any entity, it can't use one fixed @PermModule; instead
 * every entity-scoped call resolves the permission module that governs the
 * TARGET entity (from metadata) and requires `<module>.view` (export/schema) or
 * `<module>.edit` (import). This stops, e.g., a property-only user exporting or
 * overwriting customers or rate assessments through the import API.
 */
@Controller('api/imports')
export class ImportsController {
  constructor(private readonly svc: ImportsService) {}

  private async assert(council: string, user: any, entity: string, write: boolean) {
    const mod = await this.svc.permModule(council, entity);
    const required = `${mod}.${write ? 'edit' : 'view'}`;
    if (!hasPermission(user?.permissions, required)) {
      throw new ForbiddenException(`You don't have permission to do this (${required} required)`);
    }
  }

  @Get('formats')       formats(@Council() c: string) { return this.svc.getFormats(c); }

  /** Import batches (and their raw rows) come from title-particulars imports,
   *  which land on the property/parcel register — so reading them requires
   *  property.view, matching the gate on the import that created them. Without
   *  this, a user with no property access could read raw imported owner data. */
  @Get('batches')
  async batches(@Council() c: string, @CurrentUser() user: any) {
    await this.assert(c, user, 'property', false);
    return this.svc.listBatches(c);
  }
  @Get('batches/:id')
  async rows(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string) {
    await this.assert(c, user, 'property', false);
    return this.svc.getBatchRows(c, id);
  }

  @Post('title-particulars')
  async run(@Council() c: string, @CurrentUser() user: any, @ActingUser() u: string | null, @Body() b: any) {
    await this.assert(c, user, 'property', true);   // title particulars land on the property/parcel register
    return this.svc.importTitleParticulars(c, u || null, b);
  }

  /** Importable target fields for a module (drives the wizard's column mapping). */
  @Get('schema/:entity')
  async schema(@Council() c: string, @CurrentUser() user: any, @Param('entity') entity: string) {
    await this.assert(c, user, entity, false);
    return this.svc.getImportSchema(c, entity);
  }

  /** A downloadable CSV template (header + a worked example row) for a module. */
  @Get('template/:entity')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async template(@Council() c: string, @CurrentUser() user: any, @Param('entity') entity: string) {
    await this.assert(c, user, entity, false);
    return (await this.svc.template(c, entity)).content;
  }

  /** Export every record with the SAME columns as the import template (incl. custom
   *  fields), so export → edit → import round-trips cleanly. */
  @Get('export/:entity')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async export(@Council() c: string, @CurrentUser() user: any, @Param('entity') entity: string) {
    await this.assert(c, user, entity, false);
    return (await this.svc.exportRecords(c, entity)).content;
  }

  /** Generic record import for any module (used by the Import/Export wizard). */
  @Post('records')
  async records(@Council() c: string, @CurrentUser() user: any, @ActingUser() u: string | null, @Body() b: any) {
    await this.assert(c, user, b?.entity || 'property', true);
    return this.svc.importRecords(c, u || null, b);
  }
}
