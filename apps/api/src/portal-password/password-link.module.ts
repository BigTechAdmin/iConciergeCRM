import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { MessagingModule } from '../messaging/messaging.module';
import { PasswordLinkService } from './password-link.service';

/* Its own module because two sides use it: the staff customer record sends
   the link (CustomersModule) and the resident app spends it (PortalModule),
   and PortalModule already imports CustomersModule. */
@Module({ imports: [EmailModule, MessagingModule], providers: [PasswordLinkService], exports: [PasswordLinkService] })
export class PasswordLinkModule {}
