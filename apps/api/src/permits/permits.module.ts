import { Module } from '@nestjs/common';
import { PermitsService } from './permits.service';
import { PermitsController } from './permits.controller';
import { FinanceModule } from '../finance/finance.module';
// NotificationsModule for the applicant's service-update inbox. It imports only
// EmailModule (which imports CommunicationsModule), and neither of those imports
// permits, so bringing it in here cannot create a circular dependency.
import { NotificationsModule } from '../notifications/notifications.module';
/* For OutcomeSentencingService — a permit's status change re-sentences its file
 * where a council has written outcome rules for the permit register. Disposal
 * imports only MigrationModule, which imports only FinanceModule, so this cannot
 * create a cycle. */
import { DisposalModule } from '../disposal/disposal.module';
/* For GatewayService — a resident paying a permit fee by card authorises through
 * the same gateway as rates and venue hire, so a council configures one. Payments
 * imports Finance, Fees and AR, none of which import permits, so no cycle. */
import { PaymentsModule } from '../payments/payments.module';

@Module({ imports: [FinanceModule, NotificationsModule, DisposalModule, PaymentsModule], providers: [PermitsService], controllers: [PermitsController], exports: [PermitsService] })
export class PermitsModule {}
