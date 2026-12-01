import { Body, Controller, ForbiddenException, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, hasPermission } from '../auth/auth.decorators';
import { EdrmsDropService } from './edrms-drop.service';
import { EdrmsDropWriterService } from './drop-writer.service';
import { EdrmsReturnReaderService } from './return-reader.service';

/* =============================================================================
 * THE EDRMS DROP FOLDER API.
 *
 *   GET  /api/edrms/drop                    configuration, roots, claim, counts
 *   PUT  /api/edrms/drop/config             save part of the configuration
 *   GET  /api/edrms/drop/preview            what one pass WOULD write — writes nothing
 *   POST /api/edrms/drop/run                write one pass
 *   POST /api/edrms/drop/enqueue            put already-described documents on the queue
 *   POST /api/edrms/drop/returns            read whatever is in return/
 *   GET  /api/edrms/drop/queue              the queue, filtered, keyset-paginated
 *   GET  /api/edrms/drop/stale              written a fortnight ago, never answered for
 *   POST /api/edrms/drop/requeue            failed or rejected -> pending
 *   POST /api/edrms/drop/skip               off the queue, with a reason
 *   GET  /api/edrms/drop/batches            every pass, refusals included
 *   GET  /api/edrms/drop/returns/history    every return file read
 *   GET  /api/edrms/drop/returns/:id/lines  every line of one, matched or not
 *   GET  /api/edrms/drop/document           what happened to ONE document
 *
 * -----------------------------------------------------------------------------
 * THE PERMISSIONS, AND WHY THE READS AND THE WRITES ARE DIFFERENT PAIRS
 * -----------------------------------------------------------------------------
 * READS OPEN ON `disposal.view` OR `admin.config`.
 *
 * This is the records officer's screen. It is the list that answers "where is
 * that document" — the question rule 4 of 0238 exists for, and the question a
 * council is asked at audit — and a records officer holds `disposal.view` and
 * deliberately NOT `admin.config` (see db/seed/0097_disposal_roles.sql: "a
 * records officer should not need the keys to the machine to do their job"). A
 * read gated on `admin.config` alone would put the one work list that matters
 * behind the one permission the person who has to work it does not have, which
 * is exactly the mistake `record-file.controller.ts` documents.
 *
 * `admin.config` opens the reads AS WELL, never instead: the configuration
 * administrator setting this up has to be able to see whether it is working
 * before they hand it over.
 *
 * The checks are methods rather than decorators because `@RequirePermission`
 * takes one permission, and making it take two would change a decorator forty
 * other controllers rely on — the same reason RecordsExportController does it
 * this way.
 *
 * EVERYTHING THAT CHANGES SOMETHING NEEDS `admin.config` AND `migration.run`,
 * the pair RecordsExport already requires, for the reason its header gives at
 * length. It applies here with more force rather than less: this moves a
 * council's WHOLE DOCUMENT CORPUS into another system, unattended, on a
 * schedule, and once custody has passed LGERP stops proposing those records for
 * disposal at all. Switching it on is a decision about where the council's
 * records live, which is not a cutover officer's decision to make alone.
 *
 * No new permission is introduced. Both halves of the pair, and `disposal.view`,
 * are already in the catalogue and are already admitted by the staff app's
 * Administration nav group (apps/web/src/App.tsx), so a menu item for this screen
 * gated on them cannot be a permission that grants nothing reachable.
 *
 * -----------------------------------------------------------------------------
 * THE TWO LONG ONES ARE SAFE TO PRESS TWICE
 * -----------------------------------------------------------------------------
 * `POST /run` and `POST /returns` take as long as they take, and a person whose
 * browser appears to have stalled presses the button again. Neither doubles up,
 * and neither relies on this controller to prevent it:
 *
 *   • the writer selects its work `FOR UPDATE SKIP LOCKED`, so a second pass
 *     running at the same time picks up different rows and never the same
 *     document twice;
 *   • the reader hashes each return file and claims it by INSERTing
 *     `platform.edrms_return_file`, where `uq_edrms_return_sha` decides — the
 *     loser of that race applies nothing and reports the file as ignored.
 *
 * Both defences are in the database rather than in a lock held in this process,
 * because two API instances behind a load balancer share a database and share no
 * memory.
 * ===========================================================================*/
@Controller('api/edrms/drop')
export class EdrmsController {
  constructor(
    private readonly svc: EdrmsDropService,
    private readonly writer: EdrmsDropWriterService,
    private readonly reader: EdrmsReturnReaderService,
  ) {}

  /** A records officer or a configuration administrator. Called first by every
   *  read below; there is no @PermModule on this class on purpose, so this
   *  method IS the gate rather than a refinement of one. */
  private requireRead(user: any): void {
    const perms: string[] = user?.permissions || [];
    if (perms.includes('*') || hasPermission(perms, 'disposal.view') || hasPermission(perms, 'admin.config')) return;
    throw new ForbiddenException(
      'You don\'t have permission to see how the council\'s documents are being sent to its records system '
      + '(disposal.view or admin.config required). A records officer holds disposal.view.');
  }

  /** Both halves of the pair, for anything that changes something. */
  private requireWrite(user: any): void {
    const perms: string[] = user?.permissions || [];
    if (perms.includes('*')) return;
    const missing = ['admin.config', 'migration.run'].filter((p) => !hasPermission(perms, p));
    if (!missing.length) return;
    throw new ForbiddenException(
      `This needs the ${missing.join(' and ')} permission${missing.length === 1 ? '' : 's'}. Feeding the council's records system `
      + 'moves its whole document corpus into another product, unattended and on a schedule, and once a record number comes back '
      + 'LGERP stands back from that record entirely — it stops proposing it for disposal and reports an erasure against it rather '
      + 'than carrying one out. So it asks for the permission that means "trusted with the configuration of this machine" as well as '
      + 'the one that means "may move data in and out", which is the same pair Export for EDRMS requires.');
  }

  // ---- Status and configuration --------------------------------------------

  @Get()
  status(@Council() c: string, @CurrentUser() u: any) {
    this.requireRead(u);
    return this.svc.status(c);
  }

  @Put('config')
  saveConfig(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    this.requireWrite(u);
    return this.svc.saveConfig(c, b || {}, uid);
  }

  // ---- Writing --------------------------------------------------------------

  /** The dry run. Writes nothing — not a file, not a claim, not a batch row. */
  @Get('preview')
  preview(@Council() c: string, @CurrentUser() u: any) {
    this.requireRead(u);
    return this.writer.preview(c);
  }

  /** One pass. Safe to call twice — see the header: the writer takes its work
   *  with FOR UPDATE SKIP LOCKED, so two passes divide the queue rather than
   *  writing the same document into the outbox twice. */
  @Post('run')
  run(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    this.requireWrite(u);
    return this.writer.runPass(c, { userId: uid, limit: numberOrNull(b?.limit) });
  }

  /**
   * The documents that were described BEFORE this was switched on.
   *
   * The trigger on `platform.record_metadata` queues everything described from
   * now on; nothing queues what is already there, and on a council with twenty
   * years of documents that is the entire corpus. Bounded and repeatable on
   * purpose — a backlog is worked off in passes.
   */
  @Post('enqueue')
  enqueue(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    this.requireWrite(u);
    /* The acting user is carried on the scope even though the writer does not
     * read it today. Every other mutating route here attributes its work, and a
     * backlog enqueue of four hundred thousand documents is the one somebody
     * will most want attributed — so it travels with the request rather than
     * having to be threaded back through the controller later. */
    const scope: Record<string, unknown> = {
      registers: Array.isArray(b?.registers) ? b.registers.map((r: any) => String(r ?? '').trim()).filter(Boolean) : undefined,
      from: b?.from ? String(b.from) : undefined,
      to: b?.to ? String(b.to) : undefined,
      limit: numberOrNull(b?.limit) ?? undefined,
      userId: uid,
    };
    return this.writer.enqueueBacklog(c, scope);
  }

  // ---- Reading what came back ----------------------------------------------

  /**
   * Read the return folder.
   *
   * A WRITE, despite reading files: this is where custody passes, which is the
   * single most consequential thing this module does. It also writes to the
   * council's file share (every file read is MOVED into return/processed — rule
   * 6, moved and never deleted), so it is gated with the rest of the writes.
   *
   * Safe to call twice: the sha256 of each file decides, in the database.
   */
  @Post('returns')
  readReturns(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null) {
    this.requireWrite(u);
    return this.reader.readReturns(c, { userId: uid });
  }

  // ---- The queue ------------------------------------------------------------

  /** `held=true` is rule 3's work list: waiting, and waiting on a security
   *  marking nobody has mapped. It is not a status — a held document is pending —
   *  so it travels as its own parameter and is answered by the same expression
   *  the summary view counts `held` through. */
  @Get('queue')
  queue(
    @Council() c: string, @CurrentUser() u: any,
    @Query('status') status?: string, @Query('register') register?: string,
    @Query('q') q?: string, @Query('limit') limit?: string, @Query('cursor') cursor?: string,
    @Query('held') held?: string,
  ) {
    this.requireRead(u);
    return this.svc.queue(c, { status, register, q, limit: numberOrNull(limit), cursor, held: booleanOrNull(held) });
  }

  @Get('stale')
  stale(@Council() c: string, @CurrentUser() u: any) {
    this.requireRead(u);
    return this.svc.stale(c);
  }

  @Post('requeue')
  requeue(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    this.requireWrite(u);
    return this.svc.requeue(c, b?.ids, uid);
  }

  @Post('skip')
  skip(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    this.requireWrite(u);
    return this.svc.skip(c, b?.ids, b?.reason, uid);
  }

  // ---- History --------------------------------------------------------------

  @Get('batches')
  batches(@Council() c: string, @CurrentUser() u: any, @Query('limit') limit?: string) {
    this.requireRead(u);
    return this.svc.batches(c, numberOrNull(limit));
  }

  /* `returns/history` rather than a GET on `returns`, because `POST /returns` is
   * the action that reads the folder and a GET on the same path would read as
   * its idempotent twin, which it is emphatically not. */
  @Get('returns/history')
  returnsHistory(@Council() c: string, @CurrentUser() u: any, @Query('limit') limit?: string) {
    this.requireRead(u);
    return this.svc.returns(c, numberOrNull(limit));
  }

  @Get('returns/:id/lines')
  returnLines(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) {
    this.requireRead(u);
    return this.svc.returnLines(c, id);
  }

  /** "What happened to this document", for the Records tab of a record. */
  @Get('document')
  forDocument(
    @Council() c: string, @CurrentUser() u: any,
    @Query('blobTable') blobTable: string, @Query('blobColumn') blobColumn: string, @Query('rowId') rowId: string,
  ) {
    this.requireRead(u);
    return this.svc.forDocument(c, blobTable, blobColumn, rowId);
  }
}

/** A query string or a JSON body field that may be absent, empty or nonsense.
 *  `Number('')` is 0, which would silently mean "no limit at all" or "a limit of
 *  none" depending on which side read it. */
function numberOrNull(v: any): number | null {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** A three-state flag off a query string. Absent means "do not filter on this at
 *  all", which is not the same answer as false — `held=false` is a real question
 *  ("waiting, and not held") and `Boolean('false')` would have made it
 *  unaskable. */
function booleanOrNull(v: any): boolean | null {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === '') return null;
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return null;
}
