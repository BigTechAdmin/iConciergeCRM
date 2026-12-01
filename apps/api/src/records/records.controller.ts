import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { RecordMetadataService } from './record-metadata.service';
import { RecordBackfillService } from './record-backfill.service';
import { KNOWN_REGISTERS, registerLabel } from './record-registers';

/* =============================================================================
 * Administration → Records & Classification.
 *
 * ---- Permission ------------------------------------------------------------
 * `admin.config`, reads included, and deliberately NOT a new permission. The
 * classification map decides how long a council keeps a document and who may
 * see it, which is the same weight as the field designer, the numbering formats
 * and the lookup sets — all of which this permission already carries. Inventing
 * `records.config` would have meant seeding it into the same roles that already
 * hold `admin.config`, checked by db/securitytest.js, and would have bought a
 * council nothing except one more box to tick.
 *
 * ---- Nothing here is resident-facing ---------------------------------------
 * A record's title carries a property address or a service-request location, and
 * `external_container` carries a business reference. That is ordinary staff
 * information about the council's own records — but it must stay that way. No
 * portal route reads platform.record_metadata, and none should: a duplicate
 * service request is de-identified in both directions (portal.service.ts), and a
 * records title would be a new way around that.
 * ===========================================================================*/
@Controller('api/records')
export class RecordsController {
  constructor(
    private readonly meta: RecordMetadataService,
    private readonly backfill: RecordBackfillService,
  ) {}

  /** Everything the administration screen draws in one call. */
  @Get('position') @RequirePermission('admin.config')
  async position(@Council() c: string) {
    const [position, classMap, remaining, stale] = await Promise.all([
      this.meta.position(c),
      this.meta.listClassMap(c),
      this.backfill.remaining(c),
      this.backfill.stale(c),
    ]);
    return {
      ...position,
      remaining, stale,
      classMap,
      registers: KNOWN_REGISTERS.map((code) => ({ code, label: registerLabel(code) })),
      markings: ['public', 'council', 'confidential', 'closed_session'],
    };
  }

  @Get('class-map') @RequirePermission('admin.config')
  classMap(@Council() c: string) { return this.meta.listClassMap(c); }

  @Post('class-map') @RequirePermission('admin.config')
  async saveClass(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    try { return await this.meta.saveClassMap(c, u || null, b); }
    catch (e: any) { throw new BadRequestException(String(e?.message || e)); }
  }

  @Delete('class-map/:id') @RequirePermission('admin.config')
  deleteClass(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.meta.deleteClassMap(c, u || null, id);
  }

  /**
   * Re-apply the map to documents already filed. A correction to the map that
   * only ever reached documents arriving after it was made would leave a council
   * with two classification regimes and no way to tell them apart.
   */
  @Post('reclassify') @RequirePermission('admin.config')
  reclassify(@Council() c: string, @Body() b: any) {
    return this.meta.reclassify(c, { registerCode: b?.registerCode || null, limit: b?.limit });
  }

  /** Describe the documents stored before this existed. See RecordBackfillService. */
  @Post('backfill') @RequirePermission('admin.config')
  startBackfill(@Council() c: string, @ActingUser() u: string | null) {
    return this.backfill.start(c, u || null);
  }

  /**
   * Run one backfill pass synchronously. For a council whose queue worker is not
   * running (a single-machine install where somebody stopped it), and for the
   * self-test, which must be able to prove a pass is idempotent without racing a
   * background worker.
   */
  @Post('backfill/pass') @RequirePermission('admin.config')
  backfillPass(@Council() c: string, @Query('limit') limit?: string) {
    return this.backfill.runPass(c, Math.min(Math.max(Number(limit) || 500, 1), 5000));
  }

  @Get('metadata/:table/:column/:rowId') @RequirePermission('admin.config')
  get(@Council() c: string, @Param('table') t: string, @Param('column') col: string, @Param('rowId') id: string) {
    return this.meta.get(c, t, col, id);
  }

  /** A person correcting a record. From here on it is never re-derived. */
  @Patch('metadata/:table/:column/:rowId') @RequirePermission('admin.config')
  update(@Council() c: string, @ActingUser() u: string | null,
         @Param('table') t: string, @Param('column') col: string, @Param('rowId') id: string, @Body() b: any) {
    return this.meta.update(c, { blobTable: t, blobColumn: col, rowId: id }, b, u || null);
  }
}
