import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, RequirePermission } from './auth.decorators';
import { AccessGrantsService } from './access-grants.service';

/**
 * Temporary access: a role lent to somebody for a date range, with a reason
 * (WP04.05). Administered with the users, on admin.users.
 *
 *   GET  /api/access-grants                 active and upcoming (?scope=all for every one)
 *   GET  /api/users/:id/access-grants       one person's, newest first
 *   POST /api/users/:id/access-grants       lend a role
 *   POST /api/access-grants/:id/revoke      end it early, with a reason
 */
@Controller('api')
export class AccessGrantsController {
  constructor(private readonly grants: AccessGrantsService) {}

  @Get('access-grants') @RequirePermission('admin.users')
  list(@Council() c: string, @Query('scope') scope?: string) { return this.grants.list(c, scope); }

  @Get('users/:id/access-grants') @RequirePermission('admin.users')
  forUser(@Council() c: string, @Param('id') id: string) { return this.grants.forUser(c, id); }

  @Post('users/:id/access-grants') @RequirePermission('admin.users')
  grant(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.grants.grant(c, u?.id || null, id, b); }

  @Post('access-grants/:id/revoke') @RequirePermission('admin.users')
  revoke(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.grants.revoke(c, u?.id || null, id, b); }
}
