import { Module } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { GatewayService } from './gateway.service';
import { GatewayRegistry } from './gateway.registry';
import { PaymentsController } from './payments.controller';
import { GatewayCallbackController } from './gateway-callback.controller';
import { EmbedService } from './embed.service';
import { CardEntryController } from './card-entry.controller';
import { EmbedController } from './embed.controller';
import { FinanceModule } from '../finance/finance.module';
import { FeesModule } from '../fees/fees.module';
import { ArModule } from '../ar/ar.module';

@Module({
  imports: [FinanceModule, FeesModule, ArModule],
  providers: [PaymentsService, GatewayService, GatewayRegistry, EmbedService],
  /* The callback controller is listed second and lives in its own file because
     it is the only unauthenticated surface in this module: NAB Transact posts
     the result of a payment to it, from NAB's own servers, with no credential
     and no council header. See the file for what it will and will not do. */
  controllers: [PaymentsController, GatewayCallbackController, EmbedController, CardEntryController],
  /* GatewayRegistry is exported alongside GatewayService because five other
     modules (rates, permits, venue, planning and the embedded payment surface)
     inject the service, and Nest needs the registry resolvable wherever the
     service is. */
  exports: [PaymentsService, GatewayService, GatewayRegistry],
})
export class PaymentsModule {}
