import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { AuspostService } from './auspost.service';

import { PermModule } from '../auth/auth.decorators';

@PermModule('property')
@Controller('api/auspost')
export class AuspostController {
  constructor(private readonly svc: AuspostService) {}

  /** Current Australia Post connection settings. */
  @Get('settings')
  settings(@Council() c: string) { return this.svc.getConfig(c); }

  /** Save the Australia Post connection settings (provider / URL / key / on-off). */
  @Patch('settings')
  update(@Council() c: string, @Body() body: any) { return this.svc.updateConfig(c, body); }

  /** Ad-hoc validation of a free-text address (used by the settings test box). */
  @Post('validate')
  validate(@Council() c: string, @Body() body: any) { return this.svc.validateAddress(c, String(body?.address || '')); }

  /** Validate a customer's postal address and store the DPID + barcode. */
  @Post('customers/:id/validate-postal')
  validateCustomer(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.validateCustomerPostal(c, u || null, id);
  }
}
