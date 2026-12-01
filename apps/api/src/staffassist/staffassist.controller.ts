import { Body, Controller, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { RateLimit } from '../common/rate-limit.guard';
import { StaffAssistService } from './staffassist.service';

/** Ask iConcierge (staff). Signed in only, and no module permission, because it
 *  reads no records: it answers with a plan and suggested values, and the
 *  officer's own screen and permissions do everything else. */
@Controller('api/assistant/staff')
export class StaffAssistController {
  constructor(private readonly svc: StaffAssistService) {}
  @RateLimit({ limit: 60, windowMs: 60_000 }) @Post('plan') plan(@Council() c: string, @Body() b: any) { return this.svc.plan(c, b); }
  @RateLimit({ limit: 60, windowMs: 60_000 }) @Post('fill') fill(@Council() c: string, @Body() b: any) { return this.svc.fill(c, b); }
}
