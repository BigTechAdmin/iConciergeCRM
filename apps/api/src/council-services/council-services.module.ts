import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { CouncilServicesService } from './council-services.service';
import { CouncilServicesController } from './council-services.controller';

@Module({ imports: [ArModule], providers: [CouncilServicesService], controllers: [CouncilServicesController], exports: [CouncilServicesService] })
export class CouncilServicesModule {}
