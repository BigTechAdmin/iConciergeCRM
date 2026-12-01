import { Module } from '@nestjs/common';
import { PushModule } from './push.module';
import { PushController } from './push.controller';
import { PortalModule } from '../portal/portal.module';

/**
 * The resident-facing push routes, as their own module.
 *
 * This looks like one module too many, so the reason is worth stating: it is the
 * only shape that keeps the module graph acyclic.
 *
 *   PortalModule  →  NotificationsModule  →  PushModule
 *
 * NotificationsService sends the push, so Notifications must be able to see
 * Push. PortalModule already imports Notifications (it hands the resident's
 * inbox and preferences straight through). And PushController needs
 * PortalAuthGuard, which lives in PortalModule. Putting that controller inside
 * PushModule would close the loop — Push → Portal → Notifications → Push — and
 * Nest would need forwardRef in two places to start at all, which is a piece of
 * cleverness that reads as an accident six months later.
 *
 * A leaf module that nothing imports closes nothing. It is registered directly
 * in AppModule.
 */
@Module({
  imports: [PushModule, PortalModule],
  controllers: [PushController],
})
export class PushPortalModule {}
