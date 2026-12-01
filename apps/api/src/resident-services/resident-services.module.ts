import { Module } from '@nestjs/common';
import { AnimalsModule } from '../animals/animals.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ResidentServicesService } from './resident-services.service';
import { AnimalRequestsController, AssistedBinsController } from './resident-services.controller';

@Module({ imports: [AnimalsModule, NotificationsModule], controllers: [AnimalRequestsController, AssistedBinsController], providers: [ResidentServicesService], exports: [ResidentServicesService] })
export class ResidentServicesModule {}
