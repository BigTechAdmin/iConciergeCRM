import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { PublicHolidaysService } from './public-holidays.service';
import { PublicHolidaySyncService } from './public-holiday-sync.service';

/**
 * System Configuration → Public Holidays.
 *
 * Everything here needs `admin.config`, including the reads: the register decides
 * what a pay run costs, so who may see it and who may change it are the same
 * question.
 */
@Controller('api/public-holidays')
export class PublicHolidaysController {
  constructor(
    private readonly svc: PublicHolidaysService,
    private readonly sync: PublicHolidaySyncService,
  ) {}

  /** The register for one year in one jurisdiction, plus what the screen needs. */
  @Get() @RequirePermission('admin.config')
  list(@Council() c: string, @Query('year') year?: string, @Query('jurisdiction') jurisdiction?: string) {
    return this.svc.list(c, { year, jurisdiction });
  }

  /** What the rules would produce — no database, no writes. Lets a council see
   *  what a recompute is about to do, and lets another state be looked at. */
  @Get('preview') @RequirePermission('admin.config')
  async preview(@Council() c: string, @Query('year') year?: string, @Query('jurisdiction') jurisdiction?: string) {
    const own = await this.svc.jurisdictionOf(c);
    return {
      jurisdiction: jurisdiction || own,
      year: Number(year) || new Date().getFullYear(),
      rows: this.svc.preview(jurisdiction, year, own),
    };
  }

  /** Generate and reconcile. Idempotent, and never touches a hand-edited row. */
  @Post('recompute') @RequirePermission('admin.config')
  recompute(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.recompute(c, u || null, {
      jurisdiction: b?.jurisdiction,
      years: Array.isArray(b?.years) ? b.years.map(Number) : undefined,
      reason: 'requested by an officer',
    });
  }

  @Post() @RequirePermission('admin.config')
  save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b); }

  /** Suppress or restore, keeping the row and its history. */
  @Post(':id/observed') @RequirePermission('admin.config')
  observed(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.setObserved(c, u || null, id, b?.isObserved !== false);
  }

  @Delete(':id') @RequirePermission('admin.config')
  remove(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.delete(c, u || null, id); }

  // ---- The optional import. Off by default; nothing above depends on it. ----
  @Get('sync/settings') @RequirePermission('admin.config')
  syncSettings(@Council() c: string) { return this.sync.settings(c); }

  @Post('sync/settings') @RequirePermission('admin.config')
  saveSyncSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.sync.saveSettings(c, u || null, b); }

  @Post('sync/run') @RequirePermission('admin.config')
  syncNow(@Council() c: string, @ActingUser() u: string | null) { return this.sync.syncNow(c, u || null); }

  /** Import a downloaded CSV — the path that works with no internet at all. */
  @Post('sync/import') @RequirePermission('admin.config')
  importCsv(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.sync.importCsv(c, u || null, String(b?.csv ?? ''));
  }
}
