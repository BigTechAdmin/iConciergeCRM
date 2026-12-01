import { Module } from '@nestjs/common';
import { SmsModule } from '../sms/sms.module';
import { DuplicateCustomersService } from './duplicate-customers.service';
import { CustomersService } from './customers.service';
import { CustomersController } from './customers.controller';
import { PropertyLinksService } from './property-links.service';
import { ConcessionClaimsService } from './concession-claims.service';
import { EntityWriterService } from '../write/entity-writer.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { PasswordLinkModule } from '../portal-password/password-link.module';
import { EmailModule } from '../email/email.module';

// NotificationsModule so a resident hears the outcome of the "add a property"
// request they lodged in the app. Staff resolving a claim used to write a note on
// the customer file and nothing else, which left the resident with a screen that
// said "pending" and no way of knowing anyone had ever looked at it.
@Module({ imports: [NotificationsModule, SmsModule, PasswordLinkModule, EmailModule], providers: [CustomersService, PropertyLinksService, ConcessionClaimsService, EntityWriterService, DuplicateCustomersService], controllers: [CustomersController], exports: [CustomersService, PropertyLinksService, ConcessionClaimsService] })
export class CustomersModule {}
