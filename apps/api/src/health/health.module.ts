import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { HealthPremisesService } from './health-premises.service';
/* FeesModule because a re-inspection and a rating review inspection are both
   money, and they go through the one ledger every other debt in this product
   goes through: the counter, the proprietor's card in the app, the debtors run
   and the same write-off delegation. A second ledger for health fees is how a
   council ends up chasing a debt nobody in finance can see. */
import { FeesModule } from '../fees/fees.module';

/**
 * Regulated premises and their inspections: the food premises, the hairdresser,
 * the skin penetration parlour, the public pool, the cooling tower and the
 * caravan park a council has to go and look at, the inspection program that
 * decides when, what the officer found when they got there, the score that
 * follows from the findings, and the certificate that goes in the window.
 *
 * ===========================================================================
 * THREE DECISIONS WORTH FINDING HERE RATHER THAN IN A COMMIT MESSAGE
 * ===========================================================================
 * 1. THE SCORE IS DERIVED, NEVER TYPED. Nothing in this module takes a star
 *    rating as input. An officer records findings, each with its own points,
 *    and the bands in the council's settings turn the total into a rating. A
 *    product that let somebody type "4 stars" would be a product where the
 *    certificate in the window and the inspection report behind it can say
 *    different things, and the review of a score would have nothing to review.
 *
 * 2. A CRITICAL FAILURE IS A FLOOR AND NOT A TOTAL. Any finding at or above
 *    the council's critical figure sends the rating to no grade whatever the
 *    arithmetic says. The demo data carries the case: a premises on ten points
 *    with one critical failure, which a points-only product would have put
 *    three stars on and a certificate in the window of.
 *
 * 3. THE ORDER IS NOT REIMPLEMENTED HERE. An improvement notice and a
 *    prohibition order are regulatory orders, given through Orders & Notices
 *    with their own catalogue, their own reasons and their own clock. An
 *    inspection keeps the LINK; the order keeps the document. A council that
 *    had two places to give a notice from would have two registers and one of
 *    them would be the one nobody checked.
 *
 * It needs CUSTOMERS, because a premises belongs to a proprietor who is charged
 * and who sees it in the app; PROPERTY, because it is at an address and is
 * reached from the property file; FINANCE, because the charges are in the one
 * ledger; and ORDERS, because enforcement leaves here and lands there.
 */
@Module({
  imports: [FeesModule],
  controllers: [HealthController],
  providers: [HealthPremisesService],
  exports: [HealthPremisesService],
})
export class HealthModule {}
