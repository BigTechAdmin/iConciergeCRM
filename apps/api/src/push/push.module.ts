import { Module } from '@nestjs/common';
import { PushService } from './push.service';
import { NativePushService } from './native-push.service';
import { PushAdminController } from './push-admin.controller';
import { StaffPushController } from './staff-push.controller';

/**
 * Push — the service half, plus the one staff screen that configures it.
 *
 * Deliberately IMPORTS NOTHING. That is what lets NotificationsModule import it
 * without dragging anything else in, and it is what keeps the module graph
 * acyclic: PortalModule already imports NotificationsModule, so anything
 * importing PortalModule cannot sit upstream of Notifications. The RESIDENT
 * controller therefore lives in its own module — see push-portal.module.ts,
 * which explains the same thing from the other end.
 *
 * `PushAdminController` is fine here where `PushController` is not, and the
 * difference is not arbitrary: the staff one is guarded by the global staff
 * guard and a `@PermModule`, so it needs nothing from PortalModule. The resident
 * one needs `PortalAuthGuard`, and importing PortalModule to get it would close
 * the loop Push → Portal → Notifications → Push.
 *
 * TenantService and the job queue are global (DatabaseModule / JobsModule), so
 * there is nothing to import for them.
 */
@Module({
  providers: [PushService, NativePushService],
  controllers: [PushAdminController, StaffPushController],
  exports: [PushService, NativePushService],
})
export class PushModule {}
