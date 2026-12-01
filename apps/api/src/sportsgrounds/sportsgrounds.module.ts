import { Module } from '@nestjs/common';
import { VenueModule } from '../venue/venue.module';
import { PortalModule } from '../portal/portal.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SportsgroundsService } from './sportsgrounds.service';
import { SportsgroundsController, PortalSportsgroundsController } from './sportsgrounds.controller';

@Module({ imports: [VenueModule, PortalModule, AttachmentsModule, NotificationsModule], providers: [SportsgroundsService], controllers: [SportsgroundsController, PortalSportsgroundsController], exports: [SportsgroundsService] })
export class SportsgroundsModule {}
