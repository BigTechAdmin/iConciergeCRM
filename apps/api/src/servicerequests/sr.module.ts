import { SrRelatedService } from './sr-related.service';
import { GisModule } from '../gis/gis.module';
import { SurveyService } from './survey.service';
import { SurveyController, PublicSurveyController } from './survey.controller';
import { Module } from '@nestjs/common';
import { SrService } from './sr.service';
import { ReferralService } from './referral.service';
import { SrController } from './sr.controller';
import { SlaService } from './sla.service';
import { SlaController } from './sla.controller';
import { TriageService } from './triage.service';
import { TriageController } from './triage.controller';
import { FeesModule } from '../fees/fees.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { EmailModule } from '../email/email.module';
import { PushModule } from '../push/push.module';
import { SrWorkflowEngine } from './sr-workflow-engine.service';
import { SrAssignmentService } from './sr-assignment.service';
import { SrFieldServiceService } from './sr-field-service.service';
import { SrFieldServiceController, SrFieldServiceInboundController } from './sr-field-service.controller';

@Module({
  /* EmailModule is here so a request can be SENT ON to another authority through
     the one door every email in this product leaves through. That door is where
     the outbound gate lives: a test environment is a restored copy of
     production, and a referral exercised there must never reach a real water
     authority. No cycle: EmailModule imports only CommunicationsModule, and
     NotificationsModule beside it already imports EmailModule. */
  imports: [FeesModule, NotificationsModule, EmailModule, PushModule, GisModule],
  providers: [SrService, ReferralService, SlaService, TriageService, SurveyService, SrWorkflowEngine, SrAssignmentService, SrRelatedService, SrFieldServiceService],
  controllers: [SrController, SlaController, TriageController, SurveyController, PublicSurveyController, SrFieldServiceController, SrFieldServiceInboundController],
  /* ReferralService is exported because the PORTAL needs it: a resident shown a
     type the council does not take has to be told who does, and the one place
     that answer is composed is the resident projection inside ReferralService.
     The alternative — the portal building its own query — is how two answers to
     the same question drift apart, and here one of them would be the one with
     the internal notes in it. */
  exports: [SrService, ReferralService, SlaService, TriageService, SrWorkflowEngine, SrAssignmentService, SrRelatedService],
})
export class SrModule {}
