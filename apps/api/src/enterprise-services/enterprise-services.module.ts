import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { EnterpriseServicesService } from './enterprise-services.service';
import { EnterpriseServicesController } from './enterprise-services.controller';

@Module({ imports: [ArModule], controllers: [EnterpriseServicesController], providers: [EnterpriseServicesService], exports: [EnterpriseServicesService] })
export class EnterpriseServicesModule {}
