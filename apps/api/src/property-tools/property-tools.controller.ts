import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PropertyToolsService } from './property-tools.service';
import { PermModule } from '../auth/auth.decorators';

@PermModule('property')
@Controller('api/property-tools')
export class PropertyToolsController {
  constructor(private readonly svc: PropertyToolsService) {}

  @Get('search')
  search(@Council() c: string, @Query('q') q: string) { return this.svc.searchProperties(c, q || ''); }

  // --- Adjoining-owner notifications ---
  @Get('notify/recipients')
  recipients(@Council() c: string, @Query('ids') ids: string) {
    return this.svc.recipientsFor(c, (ids || '').split(',').map((s) => s.trim()).filter(Boolean));
  }

  @Post('notify')
  notify(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.notifyAdjoining(c, u || null, b);
  }

  // --- Legacy flat-file extracts (pipe-delimited) ---
  @Get('extract/:kind')
  async extract(@Council() c: string, @Param('kind') kind: string, @Res() res: Response) {
    const body = await this.svc.extract(c, kind);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${kind}-extract.txt"`);
    res.send(body);
  }
}
