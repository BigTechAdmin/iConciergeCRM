import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { PrivacyService } from './privacy.service';

/**
 * Privacy — resident erasure and de-identification.
 *
 * WHY THE PERMISSIONS ARE SPLIT THE WAY THEY ARE
 *
 * `@PermModule('privacy')` gives every route a default of privacy.view for
 * reads and privacy.edit for writes, which is right for recording a request and
 * looking at the register. The three steps that are NOT ordinary work each carry
 * their own permission:
 *
 *   privacy.assess   — verify an identity, assess against the rules, decide.
 *                      Deciding to destroy council records at the request of a
 *                      member of the public is a delegation, not a task.
 *   privacy.execute  — actually run it. Held by a DIFFERENT person: the service
 *                      refuses an execution by the officer who approved it.
 *   privacy.hold     — record or lift a legal hold. It stops an erasure the
 *                      privacy officer would otherwise be entitled to run, so
 *                      the privacy officer is not the right person to lift it.
 *
 * Nothing here is reachable by a resident. There is no portal route: a person
 * asks the council, a human verifies who they are, and a human decides. An API
 * that let an unverified session trigger an irreversible erasure of somebody's
 * records would be a better attack than a data breach.
 */
@PermModule('privacy')
@Controller('api/privacy')
export class PrivacyController {
  constructor(private readonly svc: PrivacyService) {}

  // ---- Reference: the rules themselves, so the screen can explain a refusal --
  @Get('rules')          rules() {
    return {
      rules: this.svc.rules(),
      exemptions: this.svc.exemptions(),
      // The personal data register: the places that hold information about a
      // person but have no key back to the resident register, and what the
      // council decided about each — kept, de-identified, swept on a retention,
      // or not personal at all. A "keep" is only a decision if it is readable.
      personalDataRegister: this.svc.register(),
    };
  }

  // ---- The register --------------------------------------------------------
  @Get('erasure-requests') list(@Council() c: string, @Query('status') status?: string) { return this.svc.list(c, { status }); }
  /* How many erasure requests the same filter really matches, and how many are still
     open. The register above returns 500 with live work sorted first, so the executed
     history is what fell off - and that is the half somebody comes here for, whether
     a resident asking what happened to an earlier request or an officer assembling
     the annual privacy return. The open figure is counted over the whole set because
     it is what says whether anything is sitting past its statutory clock. Separate
     endpoint, called once per screen open; see common/register-cap.ts.
     DECLARED BEFORE 'erasure-requests/:id', which would otherwise swallow "count" as
     an id and answer this with a 404 about a request nobody asked for. */
  @Get('erasure-requests/count') listCount(@Council() c: string, @Query('status') status?: string) { return this.svc.listCount(c, { status }); }

  // Two-segment paths before /:id so they cannot be mistaken for one.
  @Get('retention/candidates') retention(@Council() c: string, @Query('years') y?: string, @Query('limit') l?: string) {
    return this.svc.retentionCandidates(c, { years: Number(y) || undefined, limit: Number(l) || undefined });
  }
  /** What an erasure of this customer WOULD do. Reads only; changes nothing. */
  @Get('preview/:customerId') preview(@Council() c: string, @Param('customerId') id: string) { return this.svc.preview(c, id); }

  @Get('erasure-requests/:id') getOne(@Council() c: string, @Param('id') id: string) { return this.svc.getOne(c, id); }
  @Get('erasure-requests/:id/certificate') cert(@Council() c: string, @Param('id') id: string) { return this.svc.certificate(c, id); }

  @Post('erasure-requests') create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.create(c, u || null, b || {}); }

  @RequirePermission('privacy.assess') @Post('erasure-requests/:id/verify')
  verify(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.verify(c, u || null, id, b || {}); }

  @RequirePermission('privacy.assess') @Post('erasure-requests/:id/assess')
  assess(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.assess(c, u || null, id, b || {}); }

  @RequirePermission('privacy.assess') @Post('erasure-requests/:id/decide')
  decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decide(c, u || null, id, b || {}); }

  @Post('erasure-requests/:id/withdraw')
  withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.withdraw(c, u || null, id, b || {}); }

  // Rate-limited as well as permissioned. There is no legitimate reason for one
  // officer to launch erasures faster than they can read a preview, and this is
  // the one action in the product with no undo.
  @RequirePermission('privacy.execute') @RateLimit({ limit: 10, scope: 'user' })
  @Post('erasure-requests/:id/execute')
  execute(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.execute(c, u || null, id); }

  @RequirePermission('privacy.hold') @Patch('legal-hold/:customerId')
  hold(@Council() c: string, @ActingUser() u: string | null, @Param('customerId') id: string, @Body() b: any) { return this.svc.setLegalHold(c, u || null, id, b || {}); }
}
