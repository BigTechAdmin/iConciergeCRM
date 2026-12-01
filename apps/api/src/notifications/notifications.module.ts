import { Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { EmailModule } from '../email/email.module';
import { MessagingModule } from '../messaging/messaging.module';
import { PushModule } from '../push/push.module';
import { SmsModule } from '../sms/sms.module';

/**
 * Notifications. Exported because the feature modules raise service updates
 * through `NotificationsService.notifyCustomer` — a service request moving
 * status, a booking being approved — rather than writing to the tables
 * themselves, so the consent rules live in exactly one place.
 */
@Module({
  // EmailModule for the email channel, PushModule for Web Push; the job queue is
  // global (JobsModule). PushModule imports nothing, which is what keeps this
  // edge one-way — see push-portal.module.ts for the other half of that story.
  imports: [EmailModule, PushModule, MessagingModule, SmsModule],
  providers: [NotificationsService],
  controllers: [NotificationsController],
  exports: [NotificationsService],
})
export class NotificationsModule {}
