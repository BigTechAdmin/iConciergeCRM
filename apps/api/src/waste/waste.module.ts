import { Module } from '@nestjs/common';
import { WasteService } from './waste.service';
import { CollectionService } from './collection.service';
import { CollectionAdminService } from './collection-admin.service';
import { WasteController } from './waste.controller';
import { FinanceModule } from '../finance/finance.module';
import { ArModule } from '../ar/ar.module';
import { EmailModule } from '../email/email.module';
import { CommunicationsModule } from '../communications/communications.module';
// NotificationsModule for the resident's service-update inbox. It imports only
// EmailModule (which imports CommunicationsModule), and neither of those imports
// waste, so bringing it in here cannot create a circular dependency.
import { NotificationsModule } from '../notifications/notifications.module';

@Module({ imports: [FinanceModule, ArModule, EmailModule, CommunicationsModule, NotificationsModule], providers: [WasteService, CollectionService, CollectionAdminService], controllers: [WasteController], exports: [WasteService, CollectionService, CollectionAdminService] })
export class WasteModule {}
