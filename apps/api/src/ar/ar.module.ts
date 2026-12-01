import { OrgModule } from '../org/org.module';
import { Module } from '@nestjs/common';
import { ArService } from './ar.service';
import { ArController } from './ar.controller';
import { CollectionsService } from './collections.service';
import { CollectionsController } from './collections.controller';
import { DebtorDirectDebitService } from './debtor-direct-debit.service';
import { DebtorDirectDebitController } from './debtor-direct-debit.controller';
import { FeesModule } from '../fees/fees.module';
import { FinanceModule } from '../finance/finance.module';
import { EmailModule } from '../email/email.module';
import { MessagingModule } from '../messaging/messaging.module';
import { NotificationsModule } from '../notifications/notifications.module';

/* MessagingModule so a council can write the covering note on a statement, an
 * invoice and an overdue-account notice. The DOCUMENT is still rendered by this
 * service and attached; the template governs the words above it, which is the
 * same split kb.article_sent uses.
 *
 * NotificationsModule so the overdue run reaches a debtor the way every other
 * message in this product reaches somebody: through the one fan-out, which
 * writes the in-app copy and puts the notice on the customer's file. It imports
 * only Email, Push and Messaging, so there is no cycle back to here.
 *
 * FeesModule so a step of the recovery ladder that charges an administration
 * fee raises it where every other charge in this product is raised, against the
 * council's adopted figure for the year. A number typed on the step would be a
 * second copy of a fee that changes every July. */
@Module({
  imports: [FinanceModule, EmailModule, MessagingModule, NotificationsModule, FeesModule, OrgModule],
  providers: [ArService, CollectionsService, DebtorDirectDebitService],
  controllers: [ArController, CollectionsController, DebtorDirectDebitController],
  exports: [ArService, CollectionsService],
})
export class ArModule {}
