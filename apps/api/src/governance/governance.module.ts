import { Module } from '@nestjs/common';
import { GovernanceController } from './governance.controller';
import { GovernancePortalController, CouncillorPackAttachmentController } from './governance-portal.controller';
import { ComplianceService } from './compliance.service';
import { StaffAuthorityService } from './staff-authority.service';
import { ReportService } from './report.service';
import { MeetingService } from './meeting.service';
import { ConductService } from './conduct.service';
import { MinutesService } from './minutes.service';
import { PublishingService } from './publishing.service';
import { CouncillorService } from './councillor.service';
import { CommitteeService } from './committee.service';
import { ElectionsService } from './elections.service';
import { ElectionsController } from './elections.controller';
import { SrModule } from '../servicerequests/sr.module';
import { PortalModule } from '../portal/portal.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PortalAuthGuard } from '../portal/portal.guard';
import { PackAttachmentGuard } from './pack-attachment.guard';

/**
 * Council Meeting Management (the governance module).
 *
 * WHAT IT IMPORTS, AND WHY EACH ONE IS A REUSE RATHER THAN A NEW THING:
 *
 *   SrModule            for SrService.llmComplete — the council's ALREADY
 *                       configured language model (property.sr_ai_config), with
 *                       the shared circuit breaker and concurrency cap. §8.1's
 *                       minute drafting goes through the same integration the AI
 *                       intake uses; a second one would mean a second key, a
 *                       second outage to discover and a second bill.
 *
 *   NotificationsModule so councillors are notified through the existing
 *                       consent-checked delivery path (§7). A councillor is a
 *                       person in the customer register; notifying them is the
 *                       same act as notifying a resident about their service
 *                       request, and it uses the same code.
 *
 *   PortalModule        for PortalAuthGuard, so the public and councillor routes
 *                       sit on the resident portal's own session rules rather
 *                       than a second authentication surface. The guard is
 *                       listed as a provider here because PortalModule does not
 *                       export it; it needs only Reflector and PortalService,
 *                       and PortalService IS exported. PackAttachmentGuard, the
 *                       governance module's own, needs the same service for the
 *                       bearer half of its two ways in.
 *
 *   BrandService and the job queue arrive without an import — BrandModule and
 *   JobsModule are @Global. That is deliberate on their part: every printed
 *   artefact in the product takes its colour from one place, and every piece of
 *   background work runs on one queue.
 *
 * The arrows only point outward. Nothing this module imports imports it back, so
 * the graph stays acyclic.
 */
@Module({
  imports: [SrModule, PortalModule, NotificationsModule],
  controllers: [GovernanceController, GovernancePortalController, CouncillorPackAttachmentController, ElectionsController],
  providers: [
    ComplianceService, StaffAuthorityService, ReportService, MeetingService,
    ConductService, MinutesService, PublishingService, CouncillorService, CommitteeService,
    PortalAuthGuard, PackAttachmentGuard, ElectionsService,
  ],
  exports: [ComplianceService, ReportService, MeetingService, ConductService, PublishingService, CommitteeService],
})
export class GovernanceModule {}
