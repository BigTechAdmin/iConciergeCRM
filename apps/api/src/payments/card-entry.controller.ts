import { Controller, Get } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { GatewayService } from './gateway.service';

/**
 * Where a card is typed, for every staff screen that takes one (BR-14). No
 * @PermModule: a permits officer and a venue officer both take cards, and
 * whether the council's gateway uses the bank's page is not a secret. Signed-in
 * staff only, as the guard requires of anything not @Public.
 */
@Controller('api/payments/card-entry')
export class CardEntryController {
  constructor(private readonly gateway: GatewayService) {}
  @Get() get(@Council() c: string) { return this.gateway.cardEntry(c); }
}
