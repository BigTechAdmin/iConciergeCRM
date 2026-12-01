import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ResidentDealingsService } from './resident-dealings.service';
import { GovSpeakersController, CouncilClaimsController, VolunteeringController, PlaqueNominationsController, ImpoundedController } from './resident-dealings.controller';

@Module({ imports: [ArModule, NotificationsModule], controllers: [GovSpeakersController, CouncilClaimsController, VolunteeringController, PlaqueNominationsController, ImpoundedController], providers: [ResidentDealingsService], exports: [ResidentDealingsService] })
export class ResidentDealingsModule {}
