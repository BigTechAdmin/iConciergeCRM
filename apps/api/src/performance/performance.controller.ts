import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { PerformanceService } from './performance.service';

@PermModule('people')
@Controller('api/performance')
export class PerformanceController {
  constructor(private readonly svc: PerformanceService) {}

  @Get('cycles') cycles(@Council() c: string) { return this.svc.cycles(c); }
  @Post('cycles') createCycle(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createCycle(c, u || null, b); }
  @Get('reviews') reviews(@Council() c: string) { return this.svc.reviews(c); }
  @Post('reviews') createReview(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createReview(c, u || null, b); }
  @Get('reviews/:id') review(@Council() c: string, @Param('id') id: string) { return this.svc.review(c, id); }
  @Post('reviews/:id/capabilities') capability(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.saveCapability(c, u || null, id, b);
  }
  @Post('reviews/:id') save(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.saveReview(c, u || null, id, b);
  }
  @Post('reviews/:id/goals') goal(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.saveGoal(c, u || null, id, b);
  }
  @Post('reviews/:id/sign') sign(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.sign(c, u || null, id, b);
  }
}
