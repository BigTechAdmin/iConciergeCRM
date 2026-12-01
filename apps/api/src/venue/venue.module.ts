import { Module } from '@nestjs/common';
import { VenueService } from './venue.service';
import { VenueController } from './venue.controller';
import { HirerDebtRulesService } from './hirer-debt-rules.service';
import { HirerDebtRulesController } from './hirer-debt-rules.controller';
import { FinanceModule } from '../finance/finance.module';
import { ArModule } from '../ar/ar.module';
import { FeesModule } from '../fees/fees.module';
import { PaymentsModule } from '../payments/payments.module';
import { EmailModule } from '../email/email.module';
import { CommunicationsModule } from '../communications/communications.module';
// NotificationsModule for the hirer's service-update inbox. It imports only
// EmailModule (which imports CommunicationsModule), and neither of those imports
// venue, so bringing it in here cannot create a circular dependency.
import { NotificationsModule } from '../notifications/notifications.module';

import { VenuePricingService } from './venue-pricing.service';
import { VenueExtrasService } from './venue-extras.service';
import { VenueExtrasController } from './venue-extras.controller';
import { VenueEventsService } from './venue-events.service';
import { VenueProgramsService } from './venue-programs.service';
import { VenueProgramsController } from './venue-programs.controller';
import { VenueEventsController, VenueProposalPublicController } from './venue-events.controller';

@Module({ imports: [FinanceModule, ArModule, FeesModule, PaymentsModule, EmailModule, CommunicationsModule, NotificationsModule], providers: [VenueService, HirerDebtRulesService, VenuePricingService, VenueExtrasService, VenueEventsService, VenueProgramsService], controllers: [VenueProgramsController, VenueEventsController, VenueProposalPublicController, VenueExtrasController, VenueController, HirerDebtRulesController], exports: [VenueService, VenueExtrasService, VenueProgramsService] })
export class VenueModule {}
