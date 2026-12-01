import { ResidentApplicationsModule } from '../resident-applications/resident-applications.module';
import { LibraryCoreModule } from '../libraries/library-core.module';
import { LandTitlesModule } from '../land-titles/land-titles.module';
import { MotorVehiclesModule } from '../motor-vehicles/motor-vehicles.module';
import { DriverLicencesModule } from '../driver-licences/driver-licences.module';
import { RegistersBlModule } from '../registers-bl/registers-bl.module';
import { WorkersCompModule } from '../workers-comp/workers-comp.module';
import { EnterpriseSalesModule } from '../enterprise-sales/enterprise-sales.module';
import { EnterpriseServicesModule } from '../enterprise-services/enterprise-services.module';
import { PermitReviewsModule } from '../permit-reviews/permit-reviews.module';
import { PropertyInfoModule } from '../property-info/property-info.module';
import { ResidentDealingsModule } from '../resident-dealings/resident-dealings.module';
import { ResidentServicesModule } from '../resident-services/resident-services.module';
import { CouncilFormsModule } from '../council-forms/council-forms.module';
import { I18nModule } from '../i18n/i18n.module';
import { AssistantService } from './assistant.service';
import { AssistantStaffController } from './assistant.controller';
import { PrivacyModule } from '../privacy/privacy.module';
import { KbModule } from '../kb/kb.module';
import { ComplaintsModule } from '../complaints/complaints.module';
import { PasswordLinkModule } from '../portal-password/password-link.module';
import { PublicVenuesController } from './public-venues.controller';
import { Module } from '@nestjs/common';
import { NoticeProductionModule } from '../rates/notice-production.module';
import { PortalService } from './portal.service';
import { PortalIdentityService } from './portal-identity.service';
import { PortalController } from './portal.controller';
import { PortalFormsController } from './portal-forms.controller';
import { PortalAuthGuard } from './portal.guard';
import { SrModule } from '../servicerequests/sr.module';
import { LowcodeModule } from '../lowcode/lowcode.module';
import { MetadataModule } from '../metadata/metadata.module';
import { EntityWriterService } from '../write/entity-writer.service';
import { VenueModule } from '../venue/venue.module';
import { CommunityModule } from '../community/community.module';
import { AppointmentsModule } from '../appointments/appointments.module';
import { RatesModule } from '../rates/rates.module';
import { CustomersModule } from '../customers/customers.module';
import { PermitsModule } from '../permits/permits.module';
import { ParkingModule } from '../parking/parking.module';
import { InfringementsModule } from '../infringements/infringements.module';
import { AnimalsModule } from '../animals/animals.module';
import { HealthModule } from '../health/health.module';
import { PoolFireModule } from '../poolfire/poolfire.module';
import { ArModule } from '../ar/ar.module';
import { ContributionsModule } from '../contributions/contributions.module';
import { PaymentsModule } from '../payments/payments.module';
import { WasteModule } from '../waste/waste.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PlanningModule } from '../planning/planning.module';
import { EmailModule } from '../email/email.module';
import { MessagingModule } from '../messaging/messaging.module';

/**
 * The resident self-service portal — a separate authentication surface from
 * staff, sitting on top of the existing Customer / Property / Service Request
 * data. Imports SrModule to reuse the (already customer-scoped, de-identifying)
 * Service Request listing + lodgement logic, and LowcodeModule so it can render
 * published metadata-driven screens at runtime.
 */
import { TicketingModule } from '../ticketing/ticketing.module';
import { CouncilServicesModule } from '../council-services/council-services.module';

@Module({
  imports: [LibraryCoreModule, CouncilServicesModule, ResidentApplicationsModule, LandTitlesModule, MotorVehiclesModule, DriverLicencesModule, RegistersBlModule, WorkersCompModule, EnterpriseSalesModule, EnterpriseServicesModule, PermitReviewsModule, PropertyInfoModule, ResidentDealingsModule, ResidentServicesModule, CouncilFormsModule, I18nModule, PrivacyModule, KbModule, ComplaintsModule, PasswordLinkModule, TicketingModule, SrModule, LowcodeModule, MetadataModule, VenueModule, CommunityModule, AppointmentsModule, RatesModule, CustomersModule, PermitsModule, ParkingModule, InfringementsModule, AnimalsModule, HealthModule, PoolFireModule, ArModule, ContributionsModule, PaymentsModule, WasteModule, NotificationsModule, PlanningModule, EmailModule, MessagingModule, NoticeProductionModule],
  providers: [PortalService, PortalIdentityService, PortalAuthGuard, EntityWriterService, AssistantService],
  controllers: [PortalController, PublicVenuesController, AssistantStaffController, PortalFormsController],
  exports: [PortalService, PortalIdentityService],
})
export class PortalModule {}
