import { Module } from '@nestjs/common';
import { InfringementsService } from './infringements.service';
import { InfringementsController } from './infringements.controller';
// FeesModule because a penalty notice's money is a fee charge: that is what
// gives it receipting, part payment, a receipt number and the resident's own
// payment screen, instead of a second ledger for finance to reconcile.
import { FeesModule } from '../fees/fees.module';
/* PaymentsModule because a resident pays their own notice by card in the app,
   and the authorisation and the ledger posting are the ones every other card
   payment in this council goes through. The module takes the card, hands the
   bank's answer to PaymentsService and keeps no card number. */
import { PaymentsModule } from '../payments/payments.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { InfringementStagesService } from './infringement-stages.service';
import { InfringementStagesController } from './infringement-stages.controller';
import { ProsecutionsService } from './prosecutions.service';
import { ProsecutionsController } from './prosecutions.controller';
import { ArModule } from '../ar/ar.module';

@Module({
  imports: [FeesModule, PaymentsModule, NotificationsModule, ArModule],
  providers: [InfringementsService, InfringementStagesService, ProsecutionsService],
  controllers: [InfringementStagesController, ProsecutionsController, InfringementsController],
  exports: [InfringementsService],
})
export class InfringementsModule {}
