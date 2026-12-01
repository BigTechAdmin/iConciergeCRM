import { Module } from '@nestjs/common';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
/* FeesModule because the cost of work a council carried out is recovered as a
   fee charge, through the one ledger every other debt in this product goes
   through: the counter, the resident's card, the debtors run and the same
   write-off delegation. A second ledger for enforcement recoveries is how a
   council ends up chasing a debt nobody in finance can see. */
import { FeesModule } from '../fees/fees.module';

/**
 * Regulatory orders and notices: the council-wide register of the orders a
 * council gives under the Local Government Act, the Environmental Planning and
 * Assessment Act and the half dozen other Acts that give it the power.
 *
 * It is deliberately NOT part of the planning module, even though planning
 * officers give the most of them. The health inspector ordering a food premises
 * to be cleaned, the ranger standing in front of an unfenced pool and the
 * building surveyor looking at a retaining wall are all giving orders, under
 * their own Acts, and a register that lived inside Building & Planning would be
 * a register three of the four could not reach. The orders that ARE about a
 * development keep a link to the application, which is also how their records
 * classification follows the application's.
 */
@Module({
  imports: [FeesModule],
  controllers: [OrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
