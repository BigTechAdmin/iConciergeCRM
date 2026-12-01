import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { DueRemindersService } from './due-reminders.service';

/**
 * WHAT FALLS DUE, AND WHAT THE COUNCIL SENDS ABOUT IT.
 *
 * Held to `admin.config` — the role editor's "System configuration" — including
 * the reads, and for the same reason the public-holiday register is: the screen
 * is a configuration screen, and what it shows is a list of the decisions on it.
 * A new permission string would have had to be added to the role editor in
 * apps/web by hand, because `platform.app_role.permissions` is a text array with
 * no catalogue behind it, and a permission that exists in the API and not in the
 * editor is one nobody can grant. See migration 0299.
 *
 * NO `@PermModule`, deliberately: that decorator names a MODULE whose .view/.edit
 * tiers the role editor draws a row for, and "admin" is not one of those — the
 * administration permissions are individual strings with their own checkboxes.
 * Tagging it would have made the editor demand admin.view, admin.edit and
 * admin.delete, three permissions nothing enforces. db/staffnavtest.js asserts
 * exactly that correspondence, which is how this was caught. `@RequirePermission`
 * on every route is the whole gate, the same way the public-holiday register is
 * gated.
 *
 * `upcoming` deliberately answers for a watch that is switched OFF, so a council
 * can see what turning one on would have told people about before they turn it
 * on. It sends nothing.
 */
@Controller('api/reminders')
export class RemindersController {
  constructor(private readonly svc: DueRemindersService) {}

  @Get() @RequirePermission('admin.config')
  list(@Council() c: string) { return this.svc.list(c); }

  @Post() @RequirePermission('admin.config')
  save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b); }

  @Get('sent') @RequirePermission('admin.config')
  sent(@Council() c: string, @Query('watchKey') watchKey?: string, @Query('limit') limit?: string) {
    return this.svc.sent(c, { watchKey, limit: limit ? Number(limit) : undefined });
  }

  @Get('upcoming') @RequirePermission('admin.config')
  upcoming(@Council() c: string, @Query('watchKey') watchKey: string, @Query('leadDays') leadDays?: string) {
    return this.svc.upcoming(c, watchKey, leadDays ? Number(leadDays) : undefined);
  }

  /** Run the sweep now. What the overnight tick does, on demand, so a council
   *  can switch a reminder on and see it work rather than waiting a day. */
  @Post('run') @RequirePermission('admin.config')
  run(@Council() c: string) { return this.svc.runFor(c, { force: true }); }
}
