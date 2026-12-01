import { Module } from '@nestjs/common';
import { AnimalsController } from './animals.controller';
import { AnimalsService } from './animals.service';
import { CompanionAnimalsController } from './companion.controller';
import { CompanionAnimalsService } from './companion.service';
/* FeesModule because a registration, an annual permit and a pound release are
   money: raising them as fee charges is what gives them receipting, part
   payment, a receipt number and the owner's own payment screen instead of a
   second ledger for finance to reconcile. */
import { FeesModule } from '../fees/fees.module';

/**
 * TWO CONTROLLERS, ONE REGISTER, and the split is worth a sentence.
 *
 * `AnimalsController` is the property action menu: "Add a dangerous dog",
 * "View dangerous dog", reached from a property file and gated on the property
 * module, as it has been since migration 0173. It is kept because that is where
 * an officer looking at a house expects to find it, and from this delivery it
 * reads and writes the real register rather than a table of its own.
 *
 * `CompanionAnimalsController` is the module: the animals, their registrations,
 * the declarations as the process the Act makes them, the incidents, the pound
 * and the annual return. Its own permission module, because a council staffs
 * its ranger service separately from its property team and because seizing an
 * animal is not the same authority as keeping a property file tidy.
 */
@Module({
  imports: [FeesModule],
  controllers: [AnimalsController, CompanionAnimalsController],
  providers: [AnimalsService, CompanionAnimalsService],
  exports: [CompanionAnimalsService],
})
export class AnimalsModule {}
