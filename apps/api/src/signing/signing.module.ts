import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { PortalModule } from '../portal/portal.module';
import { SigningService } from './signing.service';
import { SigningController, MySigningController, PortalSigningController, PublicSignController } from './signing.controller';

/** Digital signatures (build 45). Exported so a letter can be sent for signature. */
@Module({
  imports: [EmailModule, NotificationsModule, AttachmentsModule, PortalModule],
  providers: [SigningService],
  controllers: [SigningController, MySigningController, PortalSigningController, PublicSignController],
  exports: [SigningService],
})
export class SigningModule {}
