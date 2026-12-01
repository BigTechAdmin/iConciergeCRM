import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { TypeMappingService } from './type-mapping.service';
import { RecordsCutoverService } from './records-cutover.service';

/* =============================================================================
 * Administration → Records Mapping, and the mapping panel on every type screen.
 *
 * ---- Permissions, and why they are split ------------------------------------
 *
 * READS are `disposal.view`. WRITES are `admin.config`.
 *
 * This is the one place in the disposal module where the two are not the same,
 * and it is deliberate. db/seed/0097_disposal_roles.sql says it plainly: "a
 * records officer should not need the keys to the machine to do their job", and
 * the shipped Records Manager role carries `disposal.view` and NOT
 * `admin.config`. The unmapped count on this screen is precisely that person's
 * work list — the number they work down to zero — and locking them out of even
 * SEEING it would be locking the records manager out of the records screen.
 *
 * Writing is the other half of the same sentence. Changing a mapping re-sentences
 * records already filed and decides how long the council keeps every record of
 * that type from now on; it is the same weight as the classification map, the
 * disposal authorities and the field designer, all of which `admin.config`
 * already carries. It is also embedded in the Service Request Type and
 * Application Type screens, which are `admin.config` throughout — a panel that
 * saved on looser terms than the form around it would be a way in through the
 * side door.
 *
 * A new `records.map` permission was rejected: it would have had to be seeded
 * into exactly the roles that already hold `admin.config` (db/securitytest.js
 * checks that kind of thing), and would have bought a council one more box to
 * tick and nothing else. The Administrator role holds '*' and so holds both
 * halves, so nothing that works today stops working.
 *
 * ---- Nothing here is resident-facing ---------------------------------------
 * A mapping names a record type and a class number. No portal route reads any of
 * this and none should: which classification a council files dumping reports
 * under is not a fact a resident's app has any reason to carry.
 * ===========================================================================*/
@Controller('api/disposal/mapping')
export class TypeMappingController {
  constructor(
    private readonly svc: TypeMappingService,
    private readonly cutover: RecordsCutoverService,
  ) {}

  /** Every record type in the system, its mapping, and what is not mapped yet. */
  @Get('overview') @RequirePermission('disposal.view')
  overview(@Council() c: string) { return this.svc.overview(c); }

  /**
   * THE RECORDS STEP OF "SET UP YOUR COUNCIL" — the same facts as `overview`,
   * plus the authorities the mapping depends on, plus what each unmapped type is
   * costing in documents nothing can sentence, ordered by weight.
   *
   * A READ, on `disposal.view` like every other read here, for the reason the
   * header above gives: the unmapped count is the records manager's work list
   * and the shipped Records Manager role does not hold `admin.config`. Writing a
   * mapping from the step is `POST /api/disposal/mapping` — the same route, the
   * same shortening gate, the same re-sentence pass — because a second mapping
   * path would be a second set of rules about shortening a retention.
   */
  @Get('cutover') @RequirePermission('disposal.view')
  cutoverStep(@Council() c: string) { return this.cutover.cutover(c); }

  /**
   * WHICH AUTHORITIES THERE ARE, WHICH ONE IS RELEVANT TO THIS KIND OF RECORD,
   * AND WHERE THE BROWSE OPENS.
   *
   * The first call the picker makes, before anything is typed — because browsing
   * is the picker's primary path and searching is its secondary one. Free-text
   * search over 1,472 classifications used to be the only way in, and it was
   * confidently wrong: "Abandoned Vehicles" on a service request type answered
   * with twelve GA 28 › FLEET MANAGEMENT classes, which are the council's own
   * utes. Migration 0229 carries the whole story.
   *
   * `entityCode` (a mapping's entity — 'service_request_type') or `register`
   * ('hr_employee') says what is being classified. Either is optional, and a
   * caller that gives neither gets the BASELINE ranking rather than an error:
   * this is a read, and a picker that 400s mid-search is worse than one that
   * ranks by the default.
   */
  @Get('scheme') @RequirePermission('disposal.view')
  scheme(@Council() c: string,
         @Query('entityCode') entityCode?: string,
         @Query('register') register?: string) {
    return this.svc.scheme(c, { entityCode: entityCode || null, register: register || null });
  }

  /**
   * The classification scheme — browsed as the tree it is, or searched.
   * `roots=1` starts the tree; `parent=450.12` walks it; `q=` searches it.
   *
   * `entityCode` / `register` rank the answer by which authority is relevant to
   * that kind of record (migration 0229). They are what stops a search for the
   * words on a request type returning the council's own fleet records, and a
   * caller that omits them gets the baseline ranking.
   */
  @Get('classifications') @RequirePermission('disposal.view')
  classifications(@Council() c: string,
                  @Query('q') q?: string,
                  @Query('parent') parent?: string,
                  @Query('authorityId') authorityId?: string,
                  @Query('roots') roots?: string,
                  @Query('limit') limit?: string,
                  @Query('entityCode') entityCode?: string,
                  @Query('register') register?: string) {
    return this.svc.listClassifications(c, {
      q: q || null, parent: parent || null, authorityId: authorityId || null,
      roots: roots === '1' || roots === 'true',
      limit: Number(limit) || undefined,
      entityCode: entityCode || null, register: register || null,
    });
  }

  /**
   * WHICH PLACES IN THE SCHEME FILE TO THIS SCHEDULE CLASS — the reverse of the
   * lookup above, and the thing that makes choosing EITHER field fill in the
   * other. `disposal.classification.class_id` (migration 0219) is the join.
   *
   * Deliberately returns the LIST rather than "the answer". Where several
   * classifications point at one schedule class, which of them a council files
   * this kind of record under is a filing decision, and LGERP picking the first
   * one alphabetically would put a classification on the mapping screen that
   * nobody chose and nobody can account for. The screen offers them instead.
   */
  @Get('classifications/for-class') @RequirePermission('disposal.view')
  forClass(@Council() c: string, @Query('classId') classId: string) {
    return this.svc.classificationsForClass(c, classId);
  }

  /**
   * The retention schedule, searched — for the council that sentences without a
   * classification scheme. Server-side for the same reason the classification
   * search is: 1,491 classes with their scope notes is not something to ship to
   * a browser so it can filter it.
   */
  @Get('schedule-classes') @RequirePermission('disposal.view')
  scheduleClasses(@Council() c: string, @Query('q') q?: string, @Query('limit') limit?: string) {
    return this.svc.searchScheduleClasses(c, q || null, Number(limit) || undefined);
  }

  /** Every mapping there is. */
  @Get() @RequirePermission('disposal.view')
  list(@Council() c: string, @Query('entity') entity?: string) {
    return this.svc.listMappings(c, entity || null);
  }

  /** One type's mapping — what the panel on the type's own screen draws. */
  @Get('type') @RequirePermission('disposal.view')
  forType(@Council() c: string, @Query('entity') entity: string, @Query('type') type?: string) {
    return this.svc.forType(c, entity, type || null);
  }

  /**
   * WHAT WOULD HAPPEN. Writes nothing to any record, and to any mapping.
   * A records manager is entitled to see how many already-filed documents a
   * change re-sentences, and whether any of them would be kept for less time,
   * BEFORE the change rather than in a message afterwards.
   */
  @Post('preview') @RequirePermission('admin.config')
  preview(@Council() c: string, @Body() b: any) { return this.svc.preview(c, b || {}); }

  /**
   * Save the mapping — one type, or the same mapping across many at once.
   *
   * `confirmShorter` is the control that stops a single click making years of a
   * council's records destroyable. Without it, a change that shortens a
   * retention (or that cannot be PROVED not to) is reported and nothing is
   * written at all — neither the mapping nor a single sentence.
   */
  @Post() @RequirePermission('admin.config')
  save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.save(c, u || null, b || {});
  }

  @Delete(':id') @RequirePermission('admin.config')
  remove(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.remove(c, u || null, id);
  }
}
