import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { DriverLicencesService } from './driver-licences.service';
import { DriverLicencesController } from './driver-licences.controller';

@Module({ imports: [ArModule], controllers: [DriverLicencesController], providers: [DriverLicencesService], exports: [DriverLicencesService] })
export class DriverLicencesModule {}
