import { Controller, Get, Param, Query } from '@nestjs/common';
import { ManualsService } from './manuals.service';

/**
 * User manuals and FAQs for signed-in staff (WP18.07). No @PermModule: every
 * officer may read how the product works, whatever their role, and a manual
 * holds no council data.
 */
@Controller('api/manuals')
export class ManualsController {
  constructor(private readonly svc: ManualsService) {}
  @Get() list() { return this.svc.list(); }
  @Get('search') search(@Query('q') q?: string) { return this.svc.search(q || ''); }
  @Get(':key') get(@Param('key') key: string) { return this.svc.get(key); }
}
