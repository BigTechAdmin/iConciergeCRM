import { Body, Controller, ForbiddenException, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { MigrationService } from './migration.service';
import { CivicaAuthorityService } from './civica-authority.service';

/**
 * The Civica Authority migration kit (CRM-14). Customers, not Financials: a
 * council running iConciergeCRM alone has its customer register and its request
 * history to bring across, and no ledger, so tying this to the Financials
 * switch as the general wizard is would have hidden it from exactly them.
 *
 * Every route is migration.run, the reads included, because the sample is
 * harmless but the transform and load routes take a council's whole Name and
 * Address Register in their body. Each module the kit writes into is checked
 * against its switch before anything is written, as the wizard does.
 */
@PermModule('customers')
@Controller('api/migration/civica-authority')
export class CivicaAuthorityController {
  constructor(private readonly svc: CivicaAuthorityService, private readonly migration: MigrationService) {}

  private async modulesOn(council: string) {
    for (const entity of ['customer', 'ownership', 'requests', 'request_notes']) {
      const a = await this.migration.datasetAvailable(council, entity);
      if (!a.ok) throw new ForbiddenException(`${a.label} is switched off for this council, so the Authority extract cannot be loaded. An administrator can switch it on under Administration, Modules.`);
    }
  }

  @RequirePermission('migration.run')
  @Get('spec') spec() { return this.svc.spec(); }

  @RequirePermission('migration.run')
  @Get('sample') sample() { return this.svc.sample(); }

  /** A blank file with the header row, or (?sample=1) the anonymised sample. */
  @RequirePermission('migration.run')
  @Get('files/:key') file(@Param('key') key: string, @Query('sample') sample: string | undefined, @Res() res: Response) {
    const f = this.svc.file(key, sample === '1' || sample === 'true');
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${f.name}"`, 'X-Content-Type-Options': 'nosniff' });
    res.send('﻿' + f.body);
  }

  @RequirePermission('migration.run')
  @Post('preview') async preview(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    await this.modulesOn(c);
    return this.svc.preview(c, u || null, b);
  }

  @RequirePermission('migration.run')
  @Post('load') async load(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    await this.modulesOn(c);
    return this.svc.load(c, u || null, b);
  }
}
