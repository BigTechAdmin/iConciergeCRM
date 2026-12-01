import { Module } from '@nestjs/common';
import { PlantModule } from '../plant/plant.module';
import { EmailModule } from '../email/email.module';
import { FleetService } from './fleet.service';
import { FleetController } from './fleet.controller';

@Module({ imports: [PlantModule, EmailModule], providers: [FleetService], controllers: [FleetController], exports: [FleetService] })
export class FleetModule {}
