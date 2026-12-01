import { Module } from '@nestjs/common';
import { PoolsController } from './pools.controller';
import { PoolsService } from './pools.service';
import { FireSafetyController } from './firesafety.controller';
import { FireSafetyService } from './firesafety.service';
/* FeesModule because a pool inspection fee is capped by the Regulation and a
   fire safety lodgement fee is the council's own, and both go through the one
   ledger every other debt in this product goes through: the counter, the
   owner's card, the debtors run and the same write-off delegation. */
import { FeesModule } from '../fees/fees.module';

/**
 * POOL BARRIERS AND FIRE SAFETY STATEMENTS.
 *
 * ===========================================================================
 * WHY THESE TWO ARE ONE MODULE
 * ===========================================================================
 * Not because they are both "compliance". Because of this:
 *
 *   THE COUNCIL DID NOT WRITE EITHER DOCUMENT. A pool certificate of compliance
 *   can be issued by a private certifier. An annual fire safety statement is
 *   issued by the owner on the assessment of an accredited practitioner the
 *   council has never met. In both halves the register fills up with documents
 *   somebody else wrote, and the council's real powers are exactly two: THE
 *   CLOCK, and THE ORDER.
 *
 * So both halves are built around the clock and the signature. Every instrument
 * records who signed it, in what capacity and under what accreditation, as a
 * SNAPSHOT that is never refreshed, because "who told us this pool was safe" is
 * the first question asked after a drowning and "who told us these sprinklers
 * worked" is the first question asked after a fire. A foreign key to a
 * certifier's current record would answer those with today's accreditation
 * rather than the one in force on the day.
 *
 * ===========================================================================
 * AND WHY THEY ARE TWO REGISTERS INSIDE IT
 * ===========================================================================
 * They are the same shape at a distance and different work up close. A pool
 * certificate is PRODUCED BY AN INSPECTION, which the council often does itself.
 * A fire safety statement is RECEIVED, and the council never inspects anything.
 * One table with a "kind" column would give each half a screen full of fields
 * the other never fills in, which is how a register stops being used. They share
 * the property link, the module switch, the permissions, the settings row, the
 * fee ledger, the orders link and the resident surface, and that is the right
 * amount of sharing.
 *
 * ===========================================================================
 * NOTHING IN HERE ASSERTS A FIGURE
 * ===========================================================================
 * This is the strongest case in the product for the rule the orders module set,
 * and the research is why: five published NSW council pool programmes and a law
 * firm's commentary disagree with each other about the multi-dwelling threshold,
 * whether caravan parks are in the mandatory class, the pool depth definition,
 * the exemption categories and their dates, and when the sale requirement
 * started, and not one of them states the fee cap, the re-inspection deadline or
 * a penalty amount. On the fire safety side the only government page read says
 * the annual statement goes to Fire and Rescue NSW under the clause two
 * commercial guides read as sending it to the council, and published penalty
 * figures for an overdue statement differ by two orders of magnitude between two
 * councils.
 *
 * So every number here is a setting, the module prints no citation on anything,
 * and the one thing a council confirms is which of its pool classes the Act
 * requires it to inspect, because that figure goes into a statutory annual
 * report.
 *
 * It needs CUSTOMERS, because both documents belong to an owner who is charged
 * and who sees them in the app; PROPERTY, because both are about a place and are
 * reached from the property file; FINANCE, because the fees are in the one
 * ledger; PERMITS, because a pool barrier approval is one; PLANNING, because a
 * fire safety schedule is created by a consent; and ORDERS, because enforcement
 * leaves here and lands there.
 */
@Module({
  imports: [FeesModule],
  controllers: [PoolsController, FireSafetyController],
  providers: [PoolsService, FireSafetyService],
  exports: [PoolsService, FireSafetyService],
})
export class PoolFireModule {}
