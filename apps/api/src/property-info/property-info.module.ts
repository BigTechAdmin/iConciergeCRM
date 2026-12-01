import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { CertificatesModule } from '../certificates/certificates.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PropertyInfoService } from './property-info.service';
import { CertificateOrdersController, AddressRequestsController, GipaController } from './property-info.controller';

@Module({ imports: [ArModule, CertificatesModule, NotificationsModule], controllers: [CertificateOrdersController, AddressRequestsController, GipaController], providers: [PropertyInfoService], exports: [PropertyInfoService] })
export class PropertyInfoModule {}
