import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { MotorVehiclesService } from './motor-vehicles.service';
import { MotorVehiclesController } from './motor-vehicles.controller';

@Module({ imports: [ArModule], controllers: [MotorVehiclesController], providers: [MotorVehiclesService], exports: [MotorVehiclesService] })
export class MotorVehiclesModule {}
