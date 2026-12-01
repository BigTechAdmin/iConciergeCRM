import { Module } from '@nestjs/common';
import { RatesService } from './rates.service';
import { RatesController } from './rates.controller';
import { AssessmentExtrasController } from './assessment-extras.controller';
import { AssessmentExtrasService } from './assessment-extras.service';
import { EntityWriterService } from '../write/entity-writer.service';
// PaymentsModule is imported for the card GATEWAY only. A rates receipt does not
// go through the fee/AR payments register: rates revenue is recognised when the
// levy is raised, so the money posts to the rates ledger and the rates GL run
// journals it. Posting it through the payments register as well would recognise
// the revenue twice.
import { PaymentsModule } from '../payments/payments.module';
// NotificationsModule for the ratepayer's service-update inbox. It imports only
// EmailModule (which imports CommunicationsModule), and neither of those imports
// rates, so bringing it in here cannot create a circular dependency.
import { NotificationsModule } from '../notifications/notifications.module';
import { RecoveryScheduleService } from './recovery-schedule.service';
import { RecoveryScheduleController } from './recovery-schedule.controller';
import { WaRebatesService } from './wa-rebates.service';
import { RefundRequestsService } from './refund-requests.service';
import { LandChargesService } from './land-charges.service';
import { RatesReportsService } from './rates-reports.service';
import { SettlementStatementService } from './settlement-statement.service';
import { SmallBalancesService } from './small-balances.service';
import { RecoveryLettersService } from './recovery-letters.service';
import { RecoveryLettersController } from './recovery-letters.controller';
import { SmallBalancesController } from './small-balances.controller';
import { SettlementStatementController } from './settlement-statement.controller';
import { RatesReportsController } from './rates-reports.controller';
import { LandChargesController } from './land-charges.controller';
import { RefundRequestsController } from './refund-requests.controller';
import { ApModule } from '../ap/ap.module';
import { WaRebatesController } from './wa-rebates.controller';
import { WaDefermentsService } from './wa-deferments.service';
import { RatingScenariosService } from './rating-scenarios.service';
import { RatingScenariosController } from './rating-scenarios.controller';
import { EslService } from './esl.service';
import { EslController } from './esl.controller';
import { ValuationRollService } from './valuation-roll.service';
import { ValuationRollController } from './valuation-roll.controller';

@Module({ imports: [PaymentsModule, NotificationsModule, ApModule], providers: [RatesService, AssessmentExtrasService, EntityWriterService, RecoveryScheduleService, WaRebatesService, WaDefermentsService, RatingScenariosService, EslService, ValuationRollService, RefundRequestsService, LandChargesService, RatesReportsService, SettlementStatementService, SmallBalancesService, RecoveryLettersService], controllers: [RatesController, AssessmentExtrasController, RecoveryScheduleController, WaRebatesController, RatingScenariosController, EslController, ValuationRollController, RefundRequestsController, LandChargesController, RatesReportsController, SettlementStatementController, SmallBalancesController, RecoveryLettersController], exports: [RatesService] })
export class RatesModule {}
