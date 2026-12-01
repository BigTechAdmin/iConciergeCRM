import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { PaymentsModule } from '../payments/payments.module';
import { VenueModule } from '../venue/venue.module';
import { TicketingService } from './ticketing.service';
import { TicketingController } from './ticketing.controller';

@Module({ imports: [ArModule, PaymentsModule, VenueModule], providers: [TicketingService], controllers: [TicketingController], exports: [TicketingService] })
export class TicketingModule {}
