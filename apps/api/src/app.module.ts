import { InboundEmailModule } from './inbound-email/inbound-email.module';
import { OverviewModule } from './overview/overview.controller';
import { SocialChannelsModule } from './social-channels/social-channels.module';
import { ConfigTransferModule } from './config-transfer/config-transfer.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { AgencyExchangeModule } from './exchange/agency-exchange.module';
import { IprModule } from './ipr/ipr.module';
import { FieldModule } from './field/field.module';
import { ContactCentreModule } from './contact-centre/contact-centre.module';
import { SearchModule } from './search/search.module';
import { LettersModule } from './letters/letters.module';
import { ComplaintsModule } from './complaints/complaints.module';
import { RecordViewsModule } from './record-views/record-views.module';
import { RangerModule } from './ranger/ranger.module';
import { Module, Controller, Get } from '@nestjs/common';
import { AiModule } from './ai/ai.module';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { UploadScanInterceptor } from './common/upload-scan.interceptor';
import { ClassificationInterceptor } from './common/classification.interceptor';
import { IdempotencyInterceptor } from './common/idempotency.interceptor';
import { PdfInterceptor } from './common/pdf.interceptor';
import { AuthModule } from './auth/auth.module';
import { AuthGuard } from './auth/auth.guard';
import { RateLimitGuard } from './common/rate-limit.guard';
import { Public } from './auth/auth.decorators';
import { DatabaseModule } from './database/database.module';
import { MetadataModule } from './metadata/metadata.module';
import { PropertiesModule } from './properties/properties.module';
import { PropertyOpsModule } from './property-ops/property-ops.module';
import { PropertyToolsModule } from './property-tools/property-tools.module';
import { FeesModule } from './fees/fees.module';
import { PaymentsModule } from './payments/payments.module';
import { CostAllocationModule } from './cost-allocation/cost-allocation.module';
import { PropertyDetailModule } from './property-detail/property-detail.module';
import { ConfigModule } from './config/config.module';
import { ImportsModule } from './imports/imports.module';
import { GridModule } from './grid/grid.module';
import { GisModule } from './gis/gis.module';
import { GridRecordsModule } from './grid-records/grid-records.controller';
import { StaffMobileModule } from './staff-mobile/staff-mobile.controller';
import { CustomersModule } from './customers/customers.module';
// Resident erasure / de-identification under the PPIP Act — see apps/api/src/privacy.
import { PrivacyModule } from './privacy/privacy.module';
import { AuspostModule } from './auspost/auspost.module';
import { CommunicationsModule } from './communications/communications.module';
import { CertificatesModule } from './certificates/certificates.module';
import { DocumentsModule } from './documents/documents.module';
import { EmailModule } from './email/email.module';
import { RatesModule } from './rates/rates.module';
import { WaterModule } from './water/water.module';
import { JobCostingModule } from './jobcosting/jobcosting.module';
import { PlantModule } from './plant/plant.module';
import { InventoryModule } from './inventory/inventory.module';
import { BudgetingModule } from './budgeting/budgeting.module';
import { ReportingModule } from './reporting/reporting.module';
import { LegacyModule } from './legacy/legacy.module';
import { ContractsModule } from './contracts/contracts.module';
import { RegistersModule } from './registers/registers.module';
import { InfringementsModule } from './infringements/infringements.module';
import { FinanceModule } from './finance/finance.module';
import { IntegrationModule } from './integration/integration.module';
import { SettlementsModule } from './settlements/settlements.module';
import { AuditTrailModule } from './audit-trail/audit-trail.module';
import { ArModule } from './ar/ar.module';
import { ApModule } from './ap/ap.module';
import { CashierModule } from './cashier/cashier.module';
import { TicketingModule } from './ticketing/ticketing.module';
import { PcardModule } from './pcard/pcard.module';
import { AssetsModule } from './assets/assets.module';
import { MigrationModule } from './migration/migration.module';
import { StatementsModule } from './statements/statements.module';
import { SrModule } from './servicerequests/sr.module';
import { ProcurementModule } from './procurement/procurement.module';
import { PlanningModule } from './planning/planning.module';
import { ContributionsModule } from './contributions/contributions.module';
import { PermitsModule } from './permits/permits.module';
import { ParkingModule } from './parking/parking.module';
import { AbrModule } from './abr/abr.module';
import { ThemeModule } from './theme/theme.module';
import { NotificationsModule } from './notifications/notifications.module';
// Web Push. The SERVICE half is pulled in by NotificationsModule — push is a
// notification channel, not a second system — so only the resident-facing
// controller is registered here. It is a separate module purely to keep the
// module graph acyclic; see apps/api/src/push/push-portal.module.ts.
import { PushPortalModule } from './push/push-portal.module';
import { AttachmentsModule } from './attachments/attachments.module';
import { InvestmentsModule } from './investments/investments.module';
import { BorrowingsModule } from './borrowings/borrowings.module';
import { GrantsModule } from './grants/grants.module';
import { ReservesModule } from './reserves/reserves.module';
import { WasteModule } from './waste/waste.module';
import { VenueModule } from './venue/venue.module';
import { KbModule } from './kb/kb.module';
import { PortalModule } from './portal/portal.module';
import { LowcodeModule } from './lowcode/lowcode.module';
import { CommunityModule } from './community/community.module';
import { ItsmModule } from './itsm/itsm.module';
import { CommunityGrantsModule } from './community-grants/cgrant.module';
import { FleetModule } from './fleet/fleet.module';
import { SportsgroundsModule } from './sportsgrounds/sportsgrounds.module';
import { RoomsModule } from './rooms/rooms.module';
import { LibrariesModule } from './libraries/libraries.module';
import { SubBrandsModule } from './subbrands/sub-brands.module';
import { SurveysModule } from './surveys/surveys.module';
import { SigningModule } from './signing/signing.module';
import { AppointmentsModule } from './appointments/appointments.module';
import { CouncilServicesModule } from './council-services/council-services.module';
import { ResidentApplicationsModule } from './resident-applications/resident-applications.module';
import { LandTitlesModule } from './land-titles/land-titles.module';
import { MotorVehiclesModule } from './motor-vehicles/motor-vehicles.module';
import { DriverLicencesModule } from './driver-licences/driver-licences.module';
import { RegistersBlModule } from './registers-bl/registers-bl.module';
import { WorkersCompModule } from './workers-comp/workers-comp.module';
import { EnterpriseSalesModule } from './enterprise-sales/enterprise-sales.module';
import { EnterpriseServicesModule } from './enterprise-services/enterprise-services.module';
import { PermitReviewsModule } from './permit-reviews/permit-reviews.module';
import { PropertyInfoModule } from './property-info/property-info.module';
import { ResidentDealingsModule } from './resident-dealings/resident-dealings.module';
import { ResidentServicesModule } from './resident-services/resident-services.module';
import { I18nModule } from './i18n/i18n.module';
import { WorksScheduleModule } from './works-schedule/works-schedule.module';
import { CouncilFormsModule } from './council-forms/council-forms.module';
import { OrgModule } from './org/org.module';
import { RecruitmentModule } from './recruitment/recruitment.module';
import { HrFormsModule } from './hrforms/hrforms.module';
import { PerformanceModule } from './performance/performance.module';
import { SalaryModule } from './salary/salary.module';
import { WhsModule } from './whs/whs.module';
import { TimeModule } from './time/time.module';
import { PayrollModule } from './payroll/payroll.module';
import { StpModule } from './stp/stp.module';
import { RosterModule } from './roster/roster.module';
import { SelfServiceModule } from './selfservice/selfservice.module';
import { MenuPrefsModule } from './menuprefs/menuprefs.module';
import { StaffAssistModule } from './staffassist/staffassist.module';
import { RangeModule } from './range/range.module';
import { AnimalsModule } from './animals/animals.module';
import { OrdersModule } from './orders/orders.module';
import { HealthModule } from './health/health.module';
import { PoolFireModule } from './poolfire/poolfire.module';
import { PublicHolidaysModule } from './public-holidays/public-holidays.module';
// Council Meeting Management — report drafting and review, agenda compilation,
// the live meeting, minutes, resolution tracking and the public decision
// register. See apps/api/src/governance.
import { GovernanceModule } from './governance/governance.module';
import { ProcessModule } from './process/process.module';
import { MessagingModule } from './messaging/messaging.module';
import { APP_BUILD, packageIdentity } from './version';
import { environmentSummary } from './config/environment';
import { JobsModule } from './jobs/jobs.module';
// The council's own colour, read once and cached, for everything the API PRINTS
// — notices, certificates, statements, emails. @Global; see brand/brand.module.ts.
import { BrandModule } from './brand/brand.module';
import { StorageModule } from './storage/storage.module';
// Records metadata and the EDRMS on-ramp. Most councils already run an EDRMS;
// these two exist so that the ones that do not are not trapped in our repository.
import { RecordsModule } from './records/records.module';
import { RecordsExportModule } from './records/export/records-export.module';
// The drop folder: for the councils that ALREADY run an EDRMS. LGERP writes a
// document and its metadata into their ingestion folder, their records system
// reads it, and custody passes only when a return file names our token and their
// record number. See db/migrations/0238_edrms_drop_folder.sql.
import { EdrmsModule } from './edrms/edrms.module';
// Sentencing and disposal under a retention authority — the half of
// recordkeeping a council with no EDRMS has nowhere else to discharge.
import { DisposalModule } from './disposal/disposal.module';
import { DisposalRunModule } from './disposal/run/disposal-run.module';
import { OpsController } from './common/ops.controller';
// Monitoring: the health watchdog (which registers itself on the existing
// maintenance tick) and Administration → System Health. LoggingModule carries
// the request-correlation middleware. Both are inert until their environment
// variables are set — see apps/api/src/ops and apps/api/src/logging.
import { OpsModule } from './ops/ops.module';
import { DrillModule } from './drill/drill.module';
import { HubModule } from './hub/hub.module';
import { ClosingModule } from './closing/closing.module';
import { SmsModule } from './sms/sms.module';
import { M365Module } from './m365/m365.module';
import { NoticeProductionModule } from './rates/notice-production.module';
import { LedgerExportModule } from './ledger-export/ledger-export.module';
import { ManualsModule } from './manuals/manuals.module';
import { RemindersModule } from './reminders/reminders.module';
import { LoggingModule } from './logging/logging.module';
import { MetricsInterceptor } from './common/metrics.interceptor';

@Controller()
class HealthController {
  /**
   * Liveness only — deliberately static and dependency-free, so a process that
   * is running always says so. "Can this instance actually serve traffic?" is a
   * different question with a different answer, and it lives at /ready
   * (OpsController). Point orchestrator liveness probes here, and load-balancer
   * health checks there, or a node with a dead database stays in rotation.
   */
  @Public()
  @Get('health')
  health() {
    /* Which environment answered, beside which build answered.
     *
     * These two facts get asked together and for the same reason: somebody is
     * about to do something and needs to know what they are about to do it TO.
     * "Most 'it's not working' reports have been a stale server" is already the
     * reason `build` is here; "I ran the rates notices against the wrong one" is
     * the reason the environment is. A council runs test and production side by
     * side on purpose, so the answer has to be one request away.
     *
     * `environmentSummary()` reads the resolved environment, never a raw
     * variable — the resolver is where "unset means production, unrecognised
     * means NOT production" lives, and a second reader would eventually
     * disagree with it. */
    /* …and WHICH CONTENT answered, beside which build claims to have.
     *
     * `build` is typed by a person, so two different trees can wear the same one,
     * and one pair already did: a delivered zip and the tree it was supposedly
     * built from both stamped `powershell-parsed-2026-09-12b` while their install
     * scripts were two hundred lines apart. `packageId` is derived from the bytes
     * that shipped and cannot be got wrong, and `packageCheck` says whether the
     * files on this machine still hash to it. See apps/api/src/version.ts. */
    return { status: 'ok', service: 'lgerp-api', build: APP_BUILD, ...packageIdentity(), ...environmentSummary(), ts: new Date().toISOString() };
  }
}

@Module({
  imports: [OverviewModule, AgencyExchangeModule, ThemeModule, AbrModule, InboundEmailModule, SocialChannelsModule, ConfigTransferModule, WebhooksModule, RecordViewsModule, ComplaintsModule, LettersModule, SearchModule, ContactCentreModule, IntegrationModule, SettlementsModule, JobsModule, BrandModule, AiModule, StorageModule, RecordsModule, RecordsExportModule, EdrmsModule, DisposalModule, DisposalRunModule, AuthModule, DatabaseModule, MetadataModule, ConfigModule, ImportsModule, GridModule, GridRecordsModule, StaffMobileModule, GisModule, PropertyDetailModule, PropertiesModule, PropertyOpsModule, PropertyToolsModule, CustomersModule, PrivacyModule, AuspostModule, CommunicationsModule, CertificatesModule, DocumentsModule, EmailModule, RatesModule, WaterModule, FinanceModule, AuditTrailModule, JobCostingModule, PlantModule, InventoryModule, ContractsModule, RegistersModule, ArModule, ApModule, AssetsModule, MigrationModule, StatementsModule, SrModule, FeesModule, PaymentsModule, CostAllocationModule, ProcurementModule, PlanningModule, ContributionsModule, PermitsModule, ParkingModule, InfringementsModule, OrdersModule, HealthModule, PoolFireModule, AttachmentsModule, InvestmentsModule, BorrowingsModule, GrantsModule, ReservesModule, WasteModule, VenueModule, KbModule, NotificationsModule, PortalModule, PushPortalModule, LowcodeModule, CommunityModule, AppointmentsModule, ItsmModule, CommunityGrantsModule, FleetModule, SportsgroundsModule, RoomsModule, LibrariesModule, SubBrandsModule, SurveysModule, SigningModule, OrgModule, RecruitmentModule, HrFormsModule, PerformanceModule, SalaryModule, WhsModule, TimeModule, PayrollModule, StpModule, RosterModule, SelfServiceModule, MenuPrefsModule, StaffAssistModule, RangeModule, AnimalsModule, PublicHolidaysModule, GovernanceModule, ProcessModule, MessagingModule, LoggingModule, OpsModule, DrillModule, ManualsModule, RemindersModule, HubModule, ClosingModule, SmsModule, LedgerExportModule, M365Module, NoticeProductionModule, CashierModule, PcardModule, BudgetingModule, ReportingModule, LegacyModule, RangerModule, TicketingModule, IprModule, FieldModule, CouncilServicesModule, ResidentApplicationsModule, LandTitlesModule, MotorVehiclesModule, DriverLicencesModule, RegistersBlModule, WorkersCompModule, EnterpriseSalesModule, EnterpriseServicesModule, PermitReviewsModule, PropertyInfoModule, ResidentDealingsModule, ResidentServicesModule, I18nModule, WorksScheduleModule, CouncilFormsModule],
  controllers: [HealthController, OpsController],
  // RateLimitGuard first so throttling applies before auth work is done.
  providers: [
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    // Timing first in the interceptor chain, so the latency it records includes
    // the idempotency replay path rather than excluding it.
    { provide: APP_INTERCEPTOR, useClass: MetricsInterceptor },
    // Offline-safe writes: dedupe replayed mutations by their Idempotency-Key.
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    // `?format=pdf` on any route that returns a printable HTML document. Last in
    // the chain, so what it converts is the body the handler actually returned.
    // Build 34 (item 24): every file in a request body is scanned before the route runs.
    { provide: APP_INTERCEPTOR, useClass: UploadScanInterceptor },
    // Build 34 (item 26): the council's classification on every file and printed
    // page a staff request produces. Before the PDF interceptor, so the PDF it
    // makes from a printed page is marked too.
    { provide: APP_INTERCEPTOR, useClass: ClassificationInterceptor },
    { provide: APP_INTERCEPTOR, useClass: PdfInterceptor },
  ],
})
export class AppModule {}
