import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { DisposalAuthorityService } from './authority.service';
import { AuthorityFileLoadService } from './authority-load.service';
import { SentencingService } from './sentencing.service';
import { SentenceBackfillService } from './sentence-backfill.service';
import { ResentenceService } from './resentence.service';

/* =============================================================================
 * Administration → Disposal Authorities.
 *
 * ---- Permission ------------------------------------------------------------
 * `admin.config`, reads included, and deliberately NOT a new permission — the
 * same call RecordsController makes and for the same reason. This screen decides
 * how long the council keeps every record it holds and when it may destroy them,
 * which is the same weight as the classification map, the field designer and the
 * numbering formats, all of which `admin.config` already carries. A new
 * `disposal.config` would have had to be seeded into exactly the roles that hold
 * `admin.config` (db/securitytest.js checks that), and would have bought a
 * council one more box to tick and nothing else.
 *
 * The DISPOSAL RUN — propose, authorise, execute — is a different question and
 * is not here. Two people are required for a destruction and the second of them
 * is exercising a different authority from "may configure the system"; that
 * lives with the run.
 *
 * ---- Nothing here is resident-facing ---------------------------------------
 * A sentence carries the record's title, which carries a property address by
 * design. No portal route reads disposal.record_sentence and none should. A
 * resident's own request being "due for destruction in 2031" is not something
 * the portal has any reason to say, and a record title is a new way around the
 * de-identification the portal does everywhere else.
 * ===========================================================================*/
@Controller('api/disposal')
export class DisposalController {
  constructor(
    private readonly authorities: DisposalAuthorityService,
    private readonly sentencing: SentencingService,
    private readonly backfill: SentenceBackfillService,
    private readonly resentencing: ResentenceService,
    private readonly authorityFiles: AuthorityFileLoadService,
  ) {}

  /** Everything the screen draws, in one call. */
  @Get('position') @RequirePermission('admin.config')
  async position(@Council() c: string) {
    const [position, remaining, unmapped] = await Promise.all([
      this.authorities.position(c),
      this.backfill.remaining(c),
      this.backfill.unmapped(c),
    ]);
    return { ...position, sentencing: { remaining, unmapped } };
  }

  // ---- authorities --------------------------------------------------------
  @Get('authorities') @RequirePermission('admin.config')
  listAuthorities(@Council() c: string) { return this.authorities.listAuthorities(c); }

  @Post('authorities') @RequirePermission('admin.config')
  saveAuthority(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.authorities.saveAuthority(c, u || null, b);
  }

  @Delete('authorities/:id') @RequirePermission('admin.config')
  deleteAuthority(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.authorities.deleteAuthority(c, u || null, id);
  }

  // ---- classes ------------------------------------------------------------
  @Get('classes') @RequirePermission('admin.config')
  listClasses(@Council() c: string, @Query('authorityId') a?: string, @Query('limit') limit?: string) {
    return this.authorities.listClasses(c, a || null, { limit: Number(limit) || undefined });
  }

  @Post('classes') @RequirePermission('admin.config')
  saveClass(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.authorities.saveClass(c, u || null, b);
  }

  @Delete('classes/:id') @RequirePermission('admin.config')
  deleteClass(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.authorities.deleteClass(c, u || null, id);
  }

  /**
   * The rule a class being edited would carry, as the sentence it will be shown
   * as once saved. Writes nothing. It exists so the editor does not compose a
   * retention sentence of its own — see DisposalAuthorityService.describeClass.
   */
  @Post('classes/describe') @RequirePermission('admin.config')
  describeClass(@Council() c: string, @Body() b: any) { return this.authorities.describeClass(c, b || {}); }

  @Get('triggers') @RequirePermission('admin.config')
  triggers(@Council() c: string) { return this.authorities.listTriggers(c); }

  // ---- loading a published authority --------------------------------------
  /**
   * WHAT THIS FILE WOULD DO, AND THEN DOING IT.
   *
   * Two routes, one implementation, and the preview really is the load: it runs
   * every statement and rolls the transaction back. See
   * AuthorityFileLoadService. A preview cannot create the authority, cannot
   * write a class and cannot unblock disposal, because nothing it did survives.
   *
   * `admin.config`, the same permission the batch loader's disposal datasets
   * declare. Loading an authority decides how long this council keeps every
   * record it holds and when it may destroy them; it is not ordinary editing,
   * and it is not a cutover officer's `migration.run` either.
   */
  @Post('authority-file/preview') @RequirePermission('admin.config')
  previewAuthorityFile(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.authorityFiles.run(c, u || null, { ...b, commit: false });
  }

  @Post('authority-file/load') @RequirePermission('admin.config')
  loadAuthorityFile(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.authorityFiles.run(c, u || null, { ...b, commit: true });
  }

  // ---- sentencing ---------------------------------------------------------
  /**
   * Sentence everything already described, from the classification map, on the
   * queue. Batched — a job per document would take a day and a half and crowd
   * out every notification while it did.
   */
  @Post('sentence/bulk') @RequirePermission('admin.config')
  startBulk(@Council() c: string, @ActingUser() u: string | null) { return this.backfill.start(c, u || null); }

  /**
   * Run ONE sentencing pass synchronously. For a council whose queue worker is
   * not running (a single-machine install where somebody stopped it), and for
   * the self-test, which has to be able to prove a pass is idempotent without
   * racing a background worker. Exactly the reason POST /api/records/backfill/pass
   * exists.
   */
  @Post('sentence/pass') @RequirePermission('admin.config')
  bulkPass(@Council() c: string, @Query('limit') limit?: string) {
    return this.backfill.runPass(c, Math.min(Math.max(Number(limit) || 500, 1), 5000));
  }

  /** Recompute due dates. Normally the maintenance tick's job; here for a
   *  council that wants to see the effect of a correction immediately. */
  @Post('recompute') @RequirePermission('admin.config')
  async recompute(@Council() c: string) {
    return { recomputed: await this.backfill.recomputeAll(c) };
  }

  /**
   * ONE RECORD'S SENTENCE, AT `disposal.view` RATHER THAN `admin.config`.
   *
   * Everything else on this controller decides how long the council keeps its
   * records, which is why it is all `admin.config`. This decides nothing: it
   * reads one sentence, with its class, its whole trigger set and which legs are
   * still undated. A records officer cannot record a trigger date without it (on
   * a two-leg class the screen has to name the legs before they can say which
   * event happened), and `disposal.view` is already the permission that lists
   * every sentenced record the council holds, with its title, on the due list.
   * Gating this one read higher would have meant the person whose job it is
   * could write the date and not read the class it belongs to.
   */
  @Get('sentence/:table/:column/:rowId') @RequirePermission('disposal.view')
  getSentence(@Council() c: string, @Param('table') t: string, @Param('column') col: string, @Param('rowId') id: string) {
    return this.sentencing.get(c, { blobTable: t, blobColumn: col, rowId: id });
  }

  /** A records officer sentencing one record against the map. */
  @Post('sentence/:table/:column/:rowId') @RequirePermission('admin.config')
  sentence(@Council() c: string, @ActingUser() u: string | null,
           @Param('table') t: string, @Param('column') col: string, @Param('rowId') id: string, @Body() b: any) {
    return this.sentencing.sentenceRecord(c, u || null, { blobTable: t, blobColumn: col, rowId: id }, b || {});
  }

  /**
   * The triggering event happened. See SentencingService.setTriggerDate.
   *
   * `seq` says WHICH trigger of the class this date belongs to and may be left
   * out only where the class has one. On a two-trigger class the service refuses
   * a date with no leg named rather than assuming the first: 25 years after a
   * date of birth and 7 years after a termination date are not interchangeable,
   * and putting one in the other's place is a due date eighteen years early.
   *
   * ---- `disposal.edit`, AND WHY IT MOVED OFF `admin.config` ------------------
   * This is the single most ordinary act in the module: an event happened and a
   * records officer is writing down when. 900 of the shipped destroy classes are
   * active, 420 of them can only ever fall due because a person records a date,
   * and db/seed/0097_disposal_roles.sql says in terms that neither disposal role
   * gets `admin.config`: "a records officer should not need the keys to the
   * machine to do their job". At `admin.config` the person whose job this is
   * could not do it, through this endpoint or any other, so a council with no
   * EDRMS could never dispose of a planning document, a rates notice, a property
   * file or a personnel file.
   *
   * `disposal.edit` is the module's own write permission, and migration 0244
   * grants it to the shipped Records Manager role. It gates exactly this route
   * and the review decision below: every other write under `@PermModule
   * ('disposal')` carries its own explicit, narrower permission.
   */
  @Post('trigger-date/:table/:column/:rowId') @RequirePermission('disposal.edit')
  triggerDate(@Council() c: string, @ActingUser() u: string | null,
              @Param('table') t: string, @Param('column') col: string, @Param('rowId') id: string, @Body() b: any) {
    return this.sentencing.setTriggerDate(c, u || null, { blobTable: t, blobColumn: col, rowId: id },
      b?.triggerDate ?? null, b?.note ?? null, b?.seq ?? b?.triggerSeq ?? null);
  }

  /**
   * WHAT THAT DATE WOULD DO. Writes nothing.
   *
   * POST rather than GET because the body is the same body the save takes, and
   * because the two must be able to be read side by side: a preview that took
   * its arguments differently from the save is a preview of something else.
   * Recording a trigger date is the act that can make a record destroyable, so
   * the screen states the resulting due date before the officer commits, and it
   * gets that date from `disposal.preview_trigger_date` rather than working it
   * out for itself. There is one piece of due-date arithmetic in this product.
   */
  @Post('trigger-date/:table/:column/:rowId/preview') @RequirePermission('disposal.edit')
  triggerDatePreview(@Council() c: string,
                     @Param('table') t: string, @Param('column') col: string, @Param('rowId') id: string, @Body() b: any) {
    return this.sentencing.previewTriggerDate(c, { blobTable: t, blobColumn: col, rowId: id },
      b?.triggerDate ?? null, b?.seq ?? b?.triggerSeq ?? null);
  }

  /**
   * THE REVIEW DECISION, the only thing that makes a `requires_review` record
   * disposable, and until migration 0244 nothing in the product could record it.
   *
   * `disposal.edit` for the same reason the trigger date is: deciding that a
   * record's reference use has ceased is records work, not configuration. The
   * service refuses it on a class that is not a review class, on a class that is
   * never destroyed, without a reason, and (without `confirmShorter`) where
   * the decision lands before the class's own period would.
   *
   * `dueOn: null` withdraws the decision and is always allowed: it can only take
   * a due date away.
   */
  @Post('review-decision/:table/:column/:rowId') @RequirePermission('disposal.edit')
  reviewDecision(@Council() c: string, @ActingUser() u: string | null,
                 @Param('table') t: string, @Param('column') col: string, @Param('rowId') id: string, @Body() b: any) {
    return this.sentencing.setReviewDecision(c, u || null, { blobTable: t, blobColumn: col, rowId: id }, {
      dueOn: b?.dueOn ?? null,
      reason: b?.reason ?? null,
      confirmShorter: b?.confirmShorter === true,
    });
  }

  /**
   * The records a review class will never bring forward on its own.
   *
   * `disposal.view`, not `admin.config`: this is a WORK LIST, and the officer
   * who works it is the one who records the decision above. It was unreachable
   * to them while it sat behind the configuration permission, which is half of
   * why those records were never looked at again.
   */
  @Get('review') @RequirePermission('disposal.view')
  review(@Council() c: string, @Query('limit') limit?: string, @Query('offset') offset?: string) {
    return this.sentencing.reviewList(c, { limit: Number(limit) || undefined, offset: Number(offset) || undefined });
  }

  @Get('awaiting-trigger') @RequirePermission('admin.config')
  awaiting(@Council() c: string, @Query('limit') limit?: string) {
    return this.sentencing.awaitingTrigger(c, { limit: Number(limit) || undefined });
  }

  // ---- resentencing -------------------------------------------------------
  @Get('class-map') @RequirePermission('admin.config')
  classMap(@Council() c: string, @Query('from') from?: string) {
    return this.resentencing.listClassMap(c, { fromAuthority: from || null });
  }

  /** What would happen. Writes nothing to any record. */
  @Get('resentence/preview') @RequirePermission('admin.config')
  preview(@Council() c: string, @Query('from') from: string) {
    if (!from) throw new BadRequestException('Which authority are you resentencing from?');
    return this.resentencing.preview(c, from);
  }

  /**
   * Apply the mapping. `confirmShorter` is the control that stops a single click
   * making four years of a council's records destroyable — without it, only the
   * classes that keep records the same length or longer are moved.
   */
  @Post('resentence') @RequirePermission('admin.config')
  resentence(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    if (!b?.fromAuthority) throw new BadRequestException('Which authority are you resentencing from?');
    return this.resentencing.resentence(c, u || null, {
      fromAuthority: String(b.fromAuthority),
      confirmShorter: b?.confirmShorter === true,
      classIds: Array.isArray(b?.classIds) ? b.classIds.map(String) : undefined,
    });
  }
}
