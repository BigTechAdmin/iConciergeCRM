import { Body, Controller, ForbiddenException, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, RequirePermission, hasPermission } from '../auth/auth.decorators';
import { OutcomeSentencingService } from './outcome-sentencing.service';
import { outcomeEntity } from './outcome-facts';

/* =============================================================================
 * OUTCOME SENTENCING — the rules, the explanation, and the review queue.
 *
 * ---- Permissions, and why they are not `admin.config` -----------------------
 *
 * db/seed/0097 says it plainly: "Neither role gets `admin.config`. Sentencing is
 * not configuration, and a records officer should not need the keys to the
 * machine to do their job." Answering "is this a significant application?" and
 * confirming that a seventeen-year-old file may start its retention are
 * SENTENCING decisions — the records officer's own work, the same person who
 * works the due list — so they are `disposal.propose`, which the shipped Records
 * Manager role already holds.
 *
 * CHANGING THE RULES is the other thing entirely. What a whole register is
 * sentenced as by outcome is the same weight of decision as the classification
 * map and the record-type mapping, and those are `admin.config`. So reordering
 * rules — which silently changes the class every future application gets, with
 * no error if it is wrong — is `admin.config`.
 *
 * READS follow RecordDisposalController exactly: `disposal.view`, or the view
 * permission of the module the register belongs to, because "this DA is kept for
 * twenty years because it was an approved subdivision" is a fact about the
 * record already on a planning officer's screen.
 *
 * ---- Nothing here is resident-facing ---------------------------------------
 * Every response carries an application reference and a status, which carry an
 * applicant's name and a property address. No portal route reaches this
 * controller and none should.
 * ===========================================================================*/
@Controller('api/disposal/outcome')
export class OutcomeController {
  constructor(private readonly svc: OutcomeSentencingService) {}

  /** `disposal.view`, or the register's own module view. The same shape
   *  RecordDisposalController uses, for the same reason. */
  private authoriseRead(user: any, entityCode: string) {
    if (hasPermission(user?.permissions, 'disposal.view')) return;
    const mod = outcomeEntity(entityCode)?.permissionModule ?? null;
    if (mod && hasPermission(user?.permissions, `${mod}.view`)) return;
    throw new ForbiddenException(
      'You don’t have permission to see how this record is sentenced by its outcome '
      + `(disposal.view${mod ? ` or ${mod}.view` : ''} required).`);
  }

  /** The registers that can be sentenced by outcome at all. */
  @Get('entities') @RequirePermission('disposal.view')
  entities() { return this.svc.entities(); }

  /** The facts this register can answer — the vocabulary a rule is built from. */
  @Get('facts/:entity') @RequirePermission('disposal.view')
  facts(@Council() c: string, @Param('entity') entity: string) { return this.svc.facts(c, entity); }

  /** The rules, in the order they are evaluated, with their problems named. */
  @Get('rules/:entity') @RequirePermission('disposal.view')
  rules(@Council() c: string, @Param('entity') entity: string) { return this.svc.rules(c, entity); }

  /**
   * WHY IS THIS FILE KEPT FOR TWENTY YEARS?
   *
   * Every rule in order, whether it matched and why, and the one that decided.
   * This is the endpoint that makes the feature answerable rather than merely
   * correct — a records officer who cannot get an answer to that question cannot
   * defend the retention, and a retention nobody can defend is one a council
   * ends up ignoring.
   */
  @Get('explain/:entity/:recordId')
  explain(@Council() c: string, @CurrentUser() user: any,
          @Param('entity') entity: string, @Param('recordId') recordId: string) {
    this.authoriseRead(user, entity);
    return this.svc.explain(c, entity, recordId);
  }

  /** What is recorded against one record, for the panel on the record itself. */
  @Get('record/:entity/:recordId')
  record(@Council() c: string, @CurrentUser() user: any,
         @Param('entity') entity: string, @Param('recordId') recordId: string) {
    this.authoriseRead(user, entity);
    return this.svc.recorded(c, entity, recordId);
  }

  /**
   * Re-run the rules over one record.
   *
   * Idempotent, and normally unnecessary — determining, withdrawing or lapsing an
   * application does this by itself. It exists for the two cases where nothing
   * else would: a council that has just written its first rules and wants them
   * applied to an application already determined, and a file whose documents
   * arrived after the determination.
   */
  @Post('apply/:entity/:recordId') @RequirePermission('disposal.propose')
  apply(@Council() c: string, @ActingUser() u: string | null,
        @Param('entity') entity: string, @Param('recordId') recordId: string, @Body() b: any) {
    return this.svc.apply(c, u || null, entity, recordId, { note: b?.note ?? null });
  }

  /** The review queue: what a rule ASKED, and what safety rule 1 is holding. */
  @Get('queue') @RequirePermission('disposal.view')
  queue(@Council() c: string, @Query('limit') limit?: string) {
    return this.svc.queue(c, { limit: limit ? Number(limit) : undefined });
  }

  /** Answer one question. 'yes' applies the class the rule names; 'no' is
   *  recorded so it is never asked again. */
  @Post('questions/:id/answer') @RequirePermission('disposal.propose')
  answer(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.answer(c, u || null, id, b ?? {});
  }

  /** Release a file held by safety rule 1 — record the date its period runs
   *  from, having looked at it. `confirm` is the whole control. */
  @Post('release/:entity/:recordId') @RequirePermission('disposal.propose')
  release(@Council() c: string, @ActingUser() u: string | null,
          @Param('entity') entity: string, @Param('recordId') recordId: string, @Body() b: any) {
    return this.svc.release(c, u || null, entity, recordId, b ?? {});
  }

  /** A records manager confirms a shipped rule is right for this council. It
   *  changes nothing about what the rule does — see the service. */
  @Post('rules/:id/confirm') @RequirePermission('admin.config')
  confirm(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.confirm(c, u || null, id);
  }

  /** Reorder the rules. Order is meaning, so this is a configuration decision. */
  @Post('rules/:entity/reorder') @RequirePermission('admin.config')
  reorder(@Council() c: string, @ActingUser() u: string | null,
          @Param('entity') entity: string, @Body() b: any) {
    return this.svc.reorder(c, u || null, entity, b?.ruleIds ?? []);
  }

  /* ---------------------------------------------------------------------------
   * THE EDITOR — the half of this feature that was missing.
   *
   * Before it there was `confirm` and `reorder`: a council could agree with
   * LGERP, and change its mind about the ORDER, and nothing else. `is_shipped =
   * false` — "created by this council" — was a provenance no council could
   * produce, and a council that disagreed with a shipped rule had no remedy but
   * SQL against the table that decides how long development files are kept.
   *
   * Everything below is `admin.config` for the reason at the top of this file:
   * what a whole register is sentenced as by outcome is the same weight of
   * decision as the classification map and the record-type mapping, and it
   * changes the class every future application gets with no error if it is
   * wrong. `disposal.propose` — the records officer's own permission — answers
   * questions and releases held files; it does not rewrite the rules.
   *
   * The paths carry a suffix (`/create`, `/update`, `/active`, `/delete`)
   * rather than relying on the shape of the parameter, because `rules/:entity`
   * and `rules/:id` are the same route to a router and whichever was declared
   * first would silently swallow the other.
   * ------------------------------------------------------------------------- */

  /** The facts, the tests and the two actions — what the editor form offers.
   *  One call, because which tests can be offered depends on the fact chosen and
   *  a form that fetched them separately would have a moment where it offered
   *  "is that or later" for a text fact. */
  @Get('editor/:entity') @RequirePermission('disposal.view')
  editor(@Council() c: string, @Param('entity') entity: string) {
    return this.svc.editorVocabulary(c, entity);
  }

  /** A council writes its own rule. It is placed above the catch-all, because a
   *  rule below the catch-all can never fire, and the response says where it
   *  went rather than leaving that to be discovered. */
  @Post('rules/:entity/create') @RequirePermission('admin.config')
  createRule(@Council() c: string, @ActingUser() u: string | null,
             @Param('entity') entity: string, @Body() b: any) {
    return this.svc.createRule(c, u || null, entity, b ?? {});
  }

  /** Change a rule — including a shipped one, which then has to be confirmed
   *  again: a confirmation is about the rule as it stood. */
  @Post('rules/:id/update') @RequirePermission('admin.config')
  updateRule(@Council() c: string, @ActingUser() u: string | null,
             @Param('id') id: string, @Body() b: any) {
    return this.svc.updateRule(c, u || null, id, b ?? {});
  }

  /** Switch a rule off, or back on. A shipped rule is switched off and never
   *  deleted, so what BTC shipped from FA450 stays legible beside what this
   *  council decided instead. */
  @Post('rules/:id/active') @RequirePermission('admin.config')
  setActive(@Council() c: string, @ActingUser() u: string | null,
            @Param('id') id: string, @Body() b: any) {
    return this.svc.setRuleActive(c, u || null, id, b?.active !== false);
  }

  /** Remove a rule this council created and that has never decided anything —
   *  the typo, five minutes old. Everything else is switched off. */
  @Post('rules/:id/delete') @RequirePermission('admin.config')
  deleteRule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.deleteRule(c, u || null, id);
  }
}
