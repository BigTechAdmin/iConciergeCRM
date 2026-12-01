import { Module } from '@nestjs/common';
import { CommunityService } from './community.service';
import { EventManagementService } from './event-management.service';
import { CommunityController } from './community.controller';
import { EmailModule } from '../email/email.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SubBrandsModule } from '../subbrands/sub-brands.module';
import { CampaignDeliveryService } from './campaign-delivery.service';
import { MarketingService } from './marketing.service';
import { MarketingController, PublicMailController } from './marketing.controller';

/**
 * Community & Stakeholder Engagement.
 *
 * EmailModule is here for the live-gateway send on an event invitation, and
 * NotificationsModule because an attendee who is a RESIDENT gets the in-app copy
 * through the existing notification system rather than a second one built beside
 * it — consent, the delivery record and the resident's channel choices all keep
 * meaning the same thing wherever the message came from. The job queue needs no
 * import: JobsModule is global.
 *
 * The arrow only points one way. NotificationsModule imports EmailModule and
 * PushModule and nothing else, so nothing it depends on can end up depending
 * back on this.
 */
@Module({
  imports: [EmailModule, NotificationsModule, SubBrandsModule],
  providers: [CommunityService, EventManagementService, CampaignDeliveryService, MarketingService],
  controllers: [CommunityController, MarketingController, PublicMailController],
  exports: [CommunityService, EventManagementService, MarketingService],
})
export class CommunityModule {}
