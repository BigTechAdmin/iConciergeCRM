import { Controller, ForbiddenException, Get, Param, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, hasPermission } from '../auth/auth.decorators';
import { moduleForRegister } from '../disposal/type-registry';
import { TenantService } from '../database/tenant.service';
import { RecordFileService } from './record-file.service';
import { applyRegisterReadRule } from './register-record-rules';

/* =============================================================================
 * THE FILE, ON THE RECORD'S OWN SCREEN.
 *
 * ---- Permission, and why it is the MODULE's ---------------------------------
 * This is documents, not records administration. The person opening a
 * development application's file is the planning officer working the
 * application — the documents ARE the application — so it opens on
 * `planning.view`, exactly as `GET /api/attachments` opens on the owning
 * entity's module. `disposal.view` also opens it, because a records officer must
 * be able to see the file they are sentencing without holding every module's
 * permissions.
 *
 * There is deliberately NO `@PermModule` on the class: one route serves every
 * register, and a rate assessment's file and a WHS incident's file are not the
 * same person's business. A register with no module named (type-registry.ts
 * names them by hand, because guessing one out of a register code fails OPEN the
 * day the guess is wrong) opens on `disposal.view` alone — the safe direction.
 *
 * A PART is authorised as its FILE. Whoever may read a development application
 * may read its referral responses; nothing about a referral is a separate
 * clearance, and inventing one would put half a DA behind a permission no
 * council has ever granted.
 *
 * ---- AND FOR ONE REGISTER THE MODULE IS NOT THE WHOLE RULE ------------------
 * `gov_report` became a records register in this delivery, and governance is the
 * one module with a record-level read rule of its own: a report is readable by
 * its author, a contributor, an approver or a wide governance permission, and a
 * confidential one needs `governance.confidential`. So this route asks that rule
 * as well, for that register only, through the one table of those rules
 * (register-record-rules.ts) and the one SQL statement of the rule itself
 * (property.gov_report_may_read, migration 0275). Without it, making a report's
 * documents describable would have made the NAMES of a closed-session tender
 * paper's files readable on `governance.view` or on `disposal.view`, which is the
 * disclosure migration 0274 closed in the public business paper. The rule runs
 * AFTER the permission check below and can only narrow it.
 *
 * ---- Nothing here is resident-facing ---------------------------------------
 * A DA's file carries neighbour submissions, and a submission is very often from
 * a member of the public: their name, their address and their objection. No
 * portal route reads this, none should, and db/recordfiletest.js asserts a
 * resident session is refused outright rather than trusted to ask nicely.
 *
 * ---- Read-only, on purpose --------------------------------------------------
 * There is no upload here. Adding a document to a file — to the record or to one
 * of its parts — goes through `POST /api/attachments` with the part's entity
 * code, which is the ONE uploader in this product: it is what seals the bytes,
 * checksums the plaintext, refuses active content and describes the result as a
 * record. A second upload path on this controller would be a second chance to
 * skip one of those four.
 *
 * What it DOES answer is whether the person asking may use that uploader here —
 * `file.canFile` on the response, from the same permission map the uploader
 * enforces. Not a second gate: a fact the screen would otherwise have to guess,
 * and a screen guessing is how a rate assessment ended up able to show documents
 * and not receive them.
 * ===========================================================================*/
@Controller('api/records')
export class RecordFileController {
  constructor(private readonly svc: RecordFileService, private readonly tenant: TenantService) {}

  private authorise(user: any, registerRaw: string) {
    const entity = RecordFileService.fileEntityFor(registerRaw);
    if (hasPermission(user?.permissions, 'disposal.view')) return;
    const mod = entity ? moduleForRegister(RecordFileService.registerFor(entity)) : null;
    if (mod && hasPermission(user?.permissions, `${mod}.view`)) return;
    throw new ForbiddenException(
      'You don’t have permission to see the documents on this file '
      + `(disposal.view${mod ? ` or ${mod}.view` : ''} required).`);
  }

  /**
   * MAY THIS PERSON FILE A DOCUMENT HERE?
   *
   * The SAME question `AttachmentsController.authorise(…, 'edit')` answers, out
   * of the SAME map (`moduleForRegister`, disposal/type-registry.ts), so the
   * control a screen draws and the request it would send cannot disagree. That
   * agreement is the entire value: the alternative is each screen keeping its own
   * copy of the rule, which is how a rate assessment's file came to be rendered
   * with `canEdit={false}` written into the component — showing an officer with
   * `rates.edit` documents on an assessment and no way to add one, while the API
   * would have accepted the upload all along.
   *
   * `disposal.view` deliberately does NOT open it, even though it opens the READ
   * above. A records officer may read every file in the council in order to
   * sentence it; that is not a licence to put paper on a rate assessment. A
   * register with no module named opens on nothing — the same failure-closed
   * default the attachments controller uses, for the same reason: guessing a
   * module out of a register code fails OPEN the day the guess is wrong.
   */
  private mayFile(user: any, registerRaw: string): boolean {
    const entity = RecordFileService.fileEntityFor(registerRaw);
    const mod = entity ? moduleForRegister(RecordFileService.registerFor(entity)) : null;
    return !!mod && hasPermission(user?.permissions, `${mod}.edit`);
  }

  /**
   * Everything on this record's file: attached to the record itself, and to
   * anything raised under it, newest first.
   *
   * `part` narrows to one kind of thing that raised a document ('da_referral',
   * or 'file' for the record's own); `classId` to one disposal class; `q` is the
   * search WITHIN the file — the one thing a council without an EDRMS otherwise
   * has no way to do.
   */
  @Get('file/:register/:recordId')
  async file(@Council() c: string, @CurrentUser() user: any,
             @Param('register') register: string, @Param('recordId') recordId: string,
             @Query('part') part?: string, @Query('classId') classId?: string, @Query('q') q?: string) {
    this.authorise(user, register);
    /* THE RECORD-LEVEL RULE, where the register has one. Second, never instead,
     * so it can only narrow what the module permission allowed, and BEFORE the
     * service reads a single document — the refusal must not be composed out of
     * the file it is refusing. */
    await applyRegisterReadRule({ council: c, user, entityRaw: register, recordId, tenant: this.tenant });
    return this.svc.file(c, register, recordId, { part, classId, q, canFile: this.mayFile(user, register) });
  }
}
