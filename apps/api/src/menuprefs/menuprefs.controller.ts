import { Body, Controller, Get, Put } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { MenuPrefsService } from './menuprefs.service';

/** The officer's own favourites and the council's menu layout. Reading needs
 *  nothing more than being signed in: it is the officer's own data, and the
 *  layout only names headings every officer already sees. */
@Controller('api/me/menu')
export class MenuPrefsController {
  constructor(private readonly svc: MenuPrefsService) {}
  @Get() mine(@Council() c: string, @ActingUser() u: string | null) { return this.svc.mine(c, u || null); }
  @Put('favourites') favourites(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.setFavourites(c, u || null, b?.items); }
}

/** Changing the council's menu is configuration. */
@Controller('api/menu-layout')
export class MenuLayoutController {
  constructor(private readonly svc: MenuPrefsService) {}
  @Get() @RequirePermission('admin.config') get(@Council() c: string) { return this.svc.layout(c); }
  @Put() @RequirePermission('admin.config') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.setLayout(c, u || null, b || {}); }
}
