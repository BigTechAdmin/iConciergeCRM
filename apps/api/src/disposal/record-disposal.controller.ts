import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, RequirePermission, hasPermission } from '../auth/auth.decorators';
import { RecordDisposalService } from './record-disposal.service';
import { TenantService } from '../database/tenant.service';
import { normaliseRegister } from '../records/record-registers';
import { applyRegisterReadRule } from '../records/register-record-rules';
import { routesForRegister } from './type-registry';

/* =============================================================================
 * WHAT THIS RECORD IS FILED AS — on the record's own screen.
 *
 * ---- Permission, and why it is not simply `disposal.view` -------------------
 *
 * The panel this serves sits on a service request and on a development
 * application, beside the photographs and the documents. The person reading it
 * is usually the officer handling the request, not the records manager: "this is
 * filed at 450.28.03 and destroyed 7 years after it is completed" is a fact
 * about the record already on their screen, and locking it behind the records
 * permissions would mean the answer to the user's original complaint — that
 * nothing on a record says what happens to it — was still invisible to almost
 * everybody who opens one.
 *
 * So a READ is allowed to somebody who holds EITHER `disposal.view` OR the view
 * permission of the module the register belongs to (type-registry.ts names it,
 * deliberately by hand — guessing a module out of a register code would fail
 * OPEN the day the guess was wrong). That is the same shape AttachmentsController
 * uses to authorise a file by its entity code, and for the same reason: one route
 * serves many registers and they are not all the same person's business.
 *
 * A register with no module named opens on `disposal.view` alone, which is the
 * safe direction.
 *
 * ---- ONE REGISTER NEEDS MORE THAN THAT -------------------------------------
 * `gov_report` became a records register in this delivery, so this panel can now
 * be asked about a report to Council, and governance is the one module with a
 * record-level read rule of its own. The panel names every document on the
 * report's file, and the file name of a closed-session tender paper is itself the
 * disclosure (migration 0274). So the read also applies the record-level rule for
 * registers that have one, from the one table of them
 * (records/register-record-rules.ts) asking the one statement of the rule
 * (property.gov_report_may_read, migration 0275). It runs after the permission
 * check and can only narrow it, and `disposal.view` does not bypass it — see that
 * file for why a records officer does not need the contents list of a confidential
 * report in order to sentence it, and for what is deliberately left untouched
 * (the sentencing pass, the disposal run, the register counts and the export all
 * read platform.record_metadata and are not gated by an officer's screen).
 *
 * WRITES — overriding one document onto a different class — are `admin.config`,
 * matching the mapping screen exactly. Changing where a document is filed decides
 * how long the council keeps it and when it may be destroyed; it is not a
 * property of the request the officer is working on.
 *
 * ---- Nothing here is resident-facing ---------------------------------------
 * A sentence carries the record's title, which carries a property address by
 * design. No portal route reads any of this and none should — a resident's own
 * request being "due for destruction in 2031" is not something the portal has
 * any reason to say.
 * ===========================================================================*/
@Controller('api/disposal')
export class RecordDisposalController {
  constructor(private readonly svc: RecordDisposalService, private readonly tenant: TenantService) {}

  /** See the header: `disposal.view`, or the register's own module view. */
  private authoriseRead(user: any, registerRaw: string) {
    const register = normaliseRegister(registerRaw, '');
    if (hasPermission(user?.permissions, 'disposal.view')) return;
    const mod = routesForRegister(register).map((r) => r.permissionModule).find(Boolean);
    if (mod && hasPermission(user?.permissions, `${mod}.view`)) return;
    throw new ForbiddenException(
      'You don’t have permission to see how this record is classified and how long it is kept '
      + `(disposal.view${mod ? ` or ${mod}.view` : ''} required).`);
  }

  /**
   * EVERY RECORDS REGISTER, ITS ROUTE TO A MAPPING, AND WHAT ITS DOCUMENTS ARE
   * DOING. The screen a records manager works down to zero, and the answer to
   * "which modules can I not map yet" — which is now none of them.
   */
  @Get('registers') @RequirePermission('disposal.view')
  registers(@Council() c: string) { return this.svc.registerCoverage(c); }

  /**
   * The panel on a business record: what it is filed as, in plain English, where
   * that came from, and what its documents inherit.
   */
  @Get('record/:register/:recordId')
  async record(@Council() c: string, @CurrentUser() user: any,
               @Param('register') register: string, @Param('recordId') recordId: string) {
    this.authoriseRead(user, register);
    // Second, never instead, and before the service reads a document: the refusal
    // must not be composed out of the documents it is refusing.
    await applyRegisterReadRule({ council: c, user, entityRaw: register, recordId, tenant: this.tenant });
    return this.svc.forRecord(c, register, recordId);
  }

  /**
   * File ONE document somewhere else, by hand.
   *
   * `confirmShorter` is the control that stops one click shortening a retention.
   * Without it, a change onto a class that keeps the document for less time — or
   * one that cannot be PROVED not to — is reported and nothing is written.
   */
  @Post('record-document/:table/:column/:rowId/override') @RequirePermission('admin.config')
  override(@Council() c: string, @ActingUser() u: string | null,
           @Param('table') t: string, @Param('column') col: string, @Param('rowId') id: string,
           @Body() b: any) {
    if (!b || (!b.classId && !b.classificationId)) {
      throw new BadRequestException('Choose the records classification, or the retention schedule class, this document belongs under.');
    }
    return this.svc.override(c, u || null, { blobTable: t, blobColumn: col, rowId: id }, b);
  }

  /** Put a document back to whatever its record's mapping says. */
  @Post('record-document/:table/:column/:rowId/inherit') @RequirePermission('admin.config')
  inherit(@Council() c: string, @ActingUser() u: string | null,
          @Param('table') t: string, @Param('column') col: string, @Param('rowId') id: string) {
    return this.svc.clearOverride(c, u || null, { blobTable: t, blobColumn: col, rowId: id });
  }
}
