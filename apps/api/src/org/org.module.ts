import { Module } from '@nestjs/common';
import { PushModule } from '../push/push.module';
import { OrgService } from './org.service';
import { ApprovalsService } from './approvals.service';
import { LeaveService } from './leave.service';
import { EstablishmentService } from './establishment.service';
import { StructuresService } from './structures.service';
import { ApprovalAuthorityService } from './approval-authority.service';
import { StaffAuthorityService } from '../governance/staff-authority.service';
import { EmailModule } from '../email/email.module';
import { OrgController } from './org.controller';
import { ApprovalsController } from './approvals.controller';
import { LeaveController } from './leave.controller';
import { StructuresController } from './structures.controller';
import { AccessReviewService } from './access-review.service';
import { AccessReviewController } from './access-review.controller';
import { OrgRestructureService } from './org-restructure.service';

/* StaffAuthorityService is provided here as well as in governance: it reads
 * only the organisation chart, through TenantService, so a second instance
 * holds nothing and importing GovernanceModule would pull in all of it. */
@Module({
  imports: [EmailModule, PushModule],
  providers: [OrgService, ApprovalsService, ApprovalAuthorityService, StaffAuthorityService, LeaveService, EstablishmentService, StructuresService, AccessReviewService, OrgRestructureService],
  controllers: [OrgController, ApprovalsController, LeaveController, StructuresController, AccessReviewController],
  exports: [LeaveService, EstablishmentService, ApprovalsService, ApprovalAuthorityService],
})
export class OrgModule {}
