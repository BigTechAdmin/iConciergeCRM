import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { LowcodeQueryService } from './lowcode.query.service';

/** Extract user-entered runtime search values (query params prefixed `p_`). */
function runtimeParams(q: Record<string, any> = {}): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(q)) if (k.startsWith('p_')) out[k.slice(2)] = v;
  return out;
}

/**
 * Query BUILDER API (admin, `lowcode` permission).
 *
 * @PermModule('lowcode') derives `lowcode.view` for a read and `lowcode.edit`
 * for a write, and that is ONLY the first half of the gate. The second half is
 * the permission of the DATA a definition names, which the guard cannot see at
 * routing time because it is in the request body. So `_catalogue`, `validate`,
 * `preview` and the draft save all pass the signed-in user's permission set into
 * the service, which applies dataPermissionForSource — the same test the
 * published-query runtime applies. See the long comment on
 * LowcodeQueryService.assertMaySee: `preview` did not apply it, and a role
 * holding `lowcode.edit` and no governance permission read the closed session
 * through it.
 */
@PermModule('lowcode')
@Controller('api/meta/queries')
export class LowcodeQueryController {
  constructor(private readonly svc: LowcodeQueryService) {}

  @Get('_catalogue') catalogue(@Council() c: string, @CurrentUser() u: any) { return this.svc.catalogue(c, u?.permissions || []); }
  @Get() list(@Council() c: string, @CurrentUser() u: any) { return this.svc.list(c, u?.permissions || []); }
  @Post('validate') validate(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.validate(c, u?.permissions || [], b?.definition); }
  @Post('preview') preview(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.runDefinition(c, u?.permissions || [], b?.definition, b?.params || {}); }
  @Get(':key') get(@Council() c: string, @CurrentUser() u: any, @Param('key') key: string) { return this.svc.get(c, key, u?.permissions || []); }
  @Get(':key/history') history(@Council() c: string, @Param('key') key: string) { return this.svc.history(c, key); }
  @Post() saveDraft(@Council() c: string, @CurrentUser() cu: any, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveDraft(c, u || null, cu?.permissions || [], b); }
  @Post(':key/publish') publish(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string, @Body() b: any) { return this.svc.publish(c, u || null, key, b?.notes); }
  @Post(':key/unpublish') unpublish(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string) { return this.svc.unpublish(c, u || null, key); }
  @Post(':key/rollback') rollback(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string, @Body() b: any) { return this.svc.rollback(c, u || null, key, Number(b?.toVersion)); }
  @Delete(':key') remove(@Council() c: string, @ActingUser() u: string | null, @Param('key') key: string) { return this.svc.remove(c, u || null, key); }
}

/**
 * Query RUNTIME — published lists + their rows.
 *
 * This controller had NO permission gate at all. Because a published query can
 * be a SELECT over almost any business table, that made it a way around every
 * other module permission in the system: a role with zero permissions was
 * refused by /api/customers/search/find and answered, with names, emails and
 * mobile numbers, by /api/meta/runtime/queries/<key>.
 *
 * The gate is in two parts, and they are different questions:
 *
 *   • `lowcode.run` (here) — may this person use the published low-code runtime
 *     at all? A baseline, held by the ordinary staff roles, that an
 *     administrator can withhold from a role entirely.
 *   • The permission of the DATA (inside the service, see
 *     dataPermissionForSource) — a query over the customer register needs
 *     `customers.view`, over rate assessments `rates.view`, and so on. Only the
 *     stored definition knows which table the query reads, so that half cannot
 *     live on the decorator.
 *
 * A single blanket permission would not have been enough: it would have been
 * either so tight that no ordinary officer could open a configurable list, or
 * loose enough to re-open exactly the hole being closed.
 */
@RequirePermission('lowcode.run')
@Controller('api/meta/runtime/queries')
export class LowcodeQueryRuntimeController {
  constructor(private readonly svc: LowcodeQueryService) {}
  @Get() list(@Council() c: string, @CurrentUser() u: any) { return this.svc.publishedList(c, u?.permissions || []); }
  @Get(':key') run(@Council() c: string, @CurrentUser() u: any, @Param('key') key: string, @Query() q: Record<string, any>) {
    return this.svc.run(c, key, u?.permissions || [], runtimeParams(q));
  }
}
