import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { AssistantService } from './assistant.service';

/** The assistant's staff side (CRM-15): conversations a resident asked to
 *  hand to a person, and a customer summary. Casework, under Service Requests. */
@PermModule('requests')
@Controller('api/sr/assistant')
export class AssistantStaffController {
  constructor(private readonly svc: AssistantService) {}
  @Get('handoffs') handoffs(@Council() c: string, @Query() q: any) { return this.svc.handoffs(c, q); }
  @RequirePermission('requests.edit') @Post('handoffs/:id/handled') handled(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.handled(c, u || null, id, b?.note); }
  @Get('customers/:id/summary') summary(@Council() c: string, @Param('id') id: string) { return this.svc.customerSummary(c, id); }
}
