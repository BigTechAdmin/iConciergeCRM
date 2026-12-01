import { Body, Controller, Get, Param, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { BreachService } from './breach.service';

/**
 * The information breach register (WP18.08).
 *
 * Reading it is privacy.view, as the rest of Privacy is. Recording, assessing
 * and closing a breach is privacy.breach: the council's privacy officer, or
 * whoever its breach policy names, and not every officer who can open the
 * erasure register.
 */
@PermModule('privacy')
@Controller('api/privacy/breaches')
export class BreachController {
  constructor(private readonly svc: BreachService) {}

  @Get('options') options(@Council() c: string) { return this.svc.options(c); }
  @Get() list(@Council() c: string) { return this.svc.list(c); }
  @Get(':id') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @Post() @RequirePermission('privacy.breach')
  create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.create(c, u || null, b); }
  @Patch(':id') @RequirePermission('privacy.breach')
  update(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.update(c, u || null, id, b); }
  @Get(':id/statement') async statement(@Council() c: string, @Param('id') id: string, @Res() res: Response) {
    const s = await this.svc.statement(c, id);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${s.name.replace(/[^A-Za-z0-9 ._-]/g, '')}"`);
    res.send(s.body);
  }
}
