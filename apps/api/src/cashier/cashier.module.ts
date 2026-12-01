import { Module } from '@nestjs/common';
import { RatesModule } from '../rates/rates.module';
import { ArModule } from '../ar/ar.module';
import { CashierService } from './cashier.service';
import { CashierController } from './cashier.controller';
import { EftposModule } from '../eftpos/eftpos.module';
import { FinanceModule } from '../finance/finance.module';
import { EmailModule } from '../email/email.module';
import { MessagingModule } from '../messaging/messaging.module';
import { PaymentsModule } from '../payments/payments.module';
import { CounterReceiptsService } from './counter-receipts.service';
import { CounterReceiptsController } from './counter-receipts.controller';

/** The one-step cashier (M08 WP07.06 to .08). */
/* Build 58: counter receipts by receipt type (Changes v18). */
@Module({ imports: [RatesModule, ArModule, EftposModule, FinanceModule, EmailModule, MessagingModule, PaymentsModule], providers: [CashierService, CounterReceiptsService], controllers: [CashierController, CounterReceiptsController] })
export class CashierModule {}
