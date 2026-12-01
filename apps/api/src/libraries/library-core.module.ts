import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { LibrariesService } from './libraries.service';

/* The library service on its own, so the resident booking path (PortalModule) can
   use the member check without the library controllers importing it back. */
@Module({ imports: [NotificationsModule], providers: [LibrariesService], exports: [LibrariesService] })
export class LibraryCoreModule {}
