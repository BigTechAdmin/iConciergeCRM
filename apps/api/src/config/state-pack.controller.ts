import { Controller, Get, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { StatePackService } from './state-pack.service';

/** A state's configuration in one step (CRM-08). Administrators only: it
 *  changes the council's state, its holidays and its catalogues. */
@Controller('api/config/state-packs')
export class StatePackController {
  constructor(private readonly packs: StatePackService) {}
  @RequirePermission('admin.config') @Get() list(@Council() c: string) { return this.packs.history(c).then((history) => ({ available: this.packs.available(), history })); }
  @RequirePermission('admin.config') @Post(':state/load') load(@Council() c: string, @ActingUser() u: string | null, @Param('state') s: string) { return this.packs.load(c, u || null, s); }
}
