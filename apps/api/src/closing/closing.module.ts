import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { ApModule } from '../ap/ap.module';
import { AssetsModule } from '../assets/assets.module';
import { RatesModule } from '../rates/rates.module';
import { PaymentsModule } from '../payments/payments.module';
import { ReservesModule } from '../reserves/reserves.module';
import { PeriodControlService } from './period-control.service';
import { ReconciliationService } from './reconciliation.service';
import { ClosingController, TaxController } from './closing.controller';
import { TaxService } from './tax.service';

/** Period close module by module, reconciliations and module trial balances (M05). */
@Module({
  imports: [ArModule, ApModule, AssetsModule, RatesModule, PaymentsModule, ReservesModule],
  providers: [PeriodControlService, ReconciliationService, TaxService],
  controllers: [ClosingController, TaxController],
  exports: [PeriodControlService, ReconciliationService, TaxService],
})
export class ClosingModule {}
