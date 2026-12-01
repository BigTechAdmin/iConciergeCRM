# Styling Migration S3: hard-coded colours onto tokens

Build crm-2026-11-09d. Every `#rrggbb` in `apps/web/src` (outside brand.ts and the few places listed at the end) now reads a token from `src/styles/tokens.css`.

- Distinct values found: 404
- Tokens they map to: 305
- Uses replaced: 4811

Merged values (two or more old values now one token) differ by less than a just-noticeable amount, except `#5f6672`, which moved to the muted-text token `#5c626e` (darker, so contrast went up).

| Token | Value | Old value(s) | Uses | Files |
|---|---|---|---|---|
| `--lg-white` | `#ffffff` | `#ffffff` | 671 | 144: AnimalsWorkspace.tsx, ApWorkspace.tsx, App.tsx, AppointmentsWorkspace.tsx, ApprovalsWorkspace.tsx, ArWorkspace.tsx and more |
| `--lg-page` | `#eef1f3` | `#eef1f3` | 409 | 100: AnimalsWorkspace.tsx, ApWorkspace.tsx, App.tsx, AppointmentsWorkspace.tsx, ArWorkspace.tsx, AssessmentForm.tsx and more |
| `--lg-blue-750` | `#374151` | `#374151` | 314 | 99: AnimalsWorkspace.tsx, ApWorkspace.tsx, AppointmentsWorkspace.tsx, ApprovalsWorkspace.tsx, ArWorkspace.tsx, AssessmentForm.tsx and more |
| `--lg-line` | `#e6e8ec` | `#e6e8ec` | 211 | 66: AnimalsWorkspace.tsx, App.tsx, ApprovalsWorkspace.tsx, AssessmentForm.tsx, AssessmentView.tsx, BudgetFundPanels.tsx and more |
| `--lg-danger-text` | `#aa0033` | `#aa0033` | 186 | 58: AbrLookup.tsx, ApWorkspace.tsx, AppointmentsWorkspace.tsx, ArWorkspace.tsx, AssessmentView.tsx, AssetsWorkspace.tsx and more |
| `--lg-green-750` | `#256029` | `#256029` | 164 | 55: ApWorkspace.tsx, ApprovalsWorkspace.tsx, ArWorkspace.tsx, AssessmentForm.tsx, AssessmentView.tsx, AssetsWorkspace.tsx and more |
| `--lg-success` | `#117937` | `#117937` | 162 | 34: AbrLookup.tsx, AnimalsWorkspace.tsx, AppointmentsWorkspace.tsx, AssetVision.tsx, AssetsWorkspace.tsx, CollectionsPanels.tsx and more |
| `--lg-red-550` | `#c82020` | `#c82020` | 133 | 18: AppointmentsWorkspace.tsx, AssetVision.tsx, AssetsWorkspace.tsx, CommunityWorkspace.tsx, ContractsWorkspace.tsx, ContributionsWorkspace.tsx and more |
| `--lg-danger` | `#be382b` | `#be382b` | 128 | 40: AnimalsWorkspace.tsx, AppointmentsWorkspace.tsx, Attachments.tsx, CollectionsPanels.tsx, CommunityWorkspace.tsx, ContributionsWorkspace.tsx and more |
| `--lg-grey-50` | `#eeeeee` | `#eeeeee`, `#eceef1`, `#f0f0f0`, `#eceff1` | 121 | 62: ApWorkspace.tsx, AppointmentsWorkspace.tsx, ArWorkspace.tsx, AssessmentView.tsx, AssetsWorkspace.tsx, CommunityWorkspace.tsx and more |
| `--lg-grey-100` | `#e5e7eb` | `#e5e7eb`, `#e6e9ee`, `#e4e7eb`, `#e2e6ea` | 118 | 70: AbrLookup.tsx, AnimalsWorkspace.tsx, ApExtras.tsx, AssetReports.tsx, AwardCurrency.tsx, BankFilesPanel.tsx and more |
| `--lg-warning` | `#945f06` | `#945f06` | 109 | 18: AnimalsWorkspace.tsx, CollectionsPanels.tsx, ContractsWorkspace.tsx, HealthWorkspace.tsx, InfringementsWorkspace.tsx, JobCostingWorkspace.tsx and more |
| `--lg-row-rule` | `#f0f1f3` | `#f0f1f3` | 72 | 29: AnimalsWorkspace.tsx, ApprovalsWorkspace.tsx, AuthorityLoad.tsx, ClassificationChooser.tsx, CouncilIdentity.tsx, CustomerForm.tsx and more |
| `--lg-red-650` | `#a12a1e` | `#a12a1e` | 70 | 17: EstablishmentWorkspace.tsx, HrFormsWorkspace.tsx, OfflineIndicator.tsx, OrganisationWorkspace.tsx, PayrollWorkspace.tsx, RangePhase2.tsx and more |
| `--lg-ink` | `#1f2430` | `#1f2430` | 62 | 20: ApprovalsWorkspace.tsx, AssetsWorkspace.tsx, CostAllocationWorkspace.tsx, CustomerDashboard.tsx, DashKit.tsx, FeesWorkspace.tsx and more |
| `--lg-danger-wash` | `#fdecea` | `#fdecea` | 61 | 31: AnimalsWorkspace.tsx, AuditTrail.tsx, AuthorityLoad.tsx, CommunicationsPanel.tsx, CommunityWorkspace.tsx, CustomTarget.tsx and more |
| `--lg-grey-50-3` | `#f3f4f6` | `#f3f4f6`, `#f4f5f7`, `#f1f3f7`, `#f2f4f6`, `#f4f4f4`, `#f2f3f5`, `#f4f6f7`, `#f4f6f8`, `#f1f2f4`, `#f1f5f9` | 59 | 30: AnimalsWorkspace.tsx, CollectionsPanels.tsx, CommunityWorkspace.tsx, ContentManagerConnector.tsx, ContentManagerDocuments.tsx, CustomerView.tsx and more |
| `--lg-amber-50` | `#fff6e5` | `#fff6e5`, `#fff8e6`, `#fef6e7`, `#fdf4e3`, `#fff7e6` | 58 | 31: ApprovalsWorkspace.tsx, AuthorityLoad.tsx, AwardCurrency.tsx, CollectionsPanels.tsx, CommunityWorkspace.tsx, ContractsWorkspace.tsx and more |
| `--lg-grey-50-2` | `#fdf7ec` | `#fdf7ec`, `#fff7ed`, `#fdf6e9`, `#fff8ef`, `#fff8ee`, `#fff9ec`, `#fbf7ef`, `#fdf6ec` | 55 | 30: ContractsWorkspace.tsx, EstablishmentWorkspace.tsx, FileDocuments.tsx, KbWorkspace.tsx, MessageTemplates.tsx, MigrationReadiness.tsx and more |
| `--lg-success-wash` | `#eef7ee` | `#eef7ee` | 48 | 25: ApWorkspace.tsx, ApprovalsWorkspace.tsx, AssetsWorkspace.tsx, AuthorityLoad.tsx, CustomerMerge.tsx, DynamicForm.tsx and more |
| `--lg-grey-550` | `#636976` | `#636976` | 47 | 22: AssetsWorkspace.tsx, CommunityWorkspace.tsx, DashKit.tsx, EventAttendees.tsx, FeesWorkspace.tsx, FinanceWorkspace.tsx and more |
| `--lg-magenta-650` | `#9f1239` | `#9f1239` | 46 | 5: EmailLetterhead.tsx, KerbsideSetup.tsx, ProcessAiPanels.tsx, ProcessExport.tsx, ProcessWorkspace.tsx |
| `--lg-orange-700` | `#8a5a10` | `#8a5a10`, `#8a5a12` | 46 | 16: AuthorityLoad.tsx, ClassificationChooser.tsx, DisposalAuthorities.tsx, DisposalRuns.tsx, EdrmsDropFolder.tsx, EncryptionAtRest.tsx and more |
| `--lg-grey-25` | `#fafafa` | `#fafafa`, `#f9fafb`, `#fafbfc`, `#fbfcfd`, `#fbfcfc`, `#fafbf7`, `#f8fafa` | 43 | 26: BudgetPrep.tsx, CollectionsPanels.tsx, CommunityWorkspace.tsx, CrmScreens3.tsx, EventAttendees.tsx, EventSearch.tsx and more |
| `--lg-amber-750` | `#826700` | `#826700` | 42 | 15: ArWorkspace.tsx, AssessmentView.tsx, CustomerForm.tsx, CustomerMerge.tsx, CustomerView.tsx, OfflineIndicator.tsx and more |
| `--lg-teal-750` | `#107856` | `#107856` | 42 | 18: CardFields.tsx, ContributionsWorkspace.tsx, DashKit.tsx, OfflineIndicator.tsx, ParkingWorkspace.tsx, PaymentsWorkspace.tsx and more |
| `--lg-amber-750-2` | `#7a5600` | `#7a5600` | 33 | 10: CouncilIdentity.tsx, EstablishmentWorkspace.tsx, MigrationReadiness.tsx, MigrationWizard.tsx, PayrollWorkspace.tsx, RatesFunctions.tsx and more |
| `--lg-orange-650` | `#aa4f09` | `#aa4f09` | 33 | 9: AppointmentsWorkspace.tsx, ParkingWorkspace.tsx, PaymentsWorkspace.tsx, PlanningWorkspace.tsx, ProposalsScreen.tsx, ServiceRequestsWorkspace.tsx and more |
| `--lg-head-fill` | `#fbfbfc` | `#fbfbfc` | 32 | 15: AuthorityLoad.tsx, ClassificationChooser.tsx, CommunicationsPanel.tsx, CouncilIdentity.tsx, DashKit.tsx, EmailLetterhead.tsx and more |
| `--lg-grey-150` | `#dddddd` | `#dddddd` | 31 | 24: AssessmentForm.tsx, CardFields.tsx, CostAllocationWorkspace.tsx, CustomerMerge.tsx, CustomerPropertyLinks.tsx, CustomerScreen.tsx and more |
| `--lg-grey-50-4` | `#edeff3` | `#edeff3`, `#eef1f5`, `#eceef2`, `#eef0f3`, `#eef0f2`, `#f0f1f4` | 31 | 8: DashKit.tsx, Drill.tsx, HostedCheckout.tsx, RangePhase2.tsx, TicketingWorkspace.tsx, UserAdmin.tsx and more |
| `--lg-grey-50-7` | `#f6f7f9` | `#f6f7f9`, `#f6f7f8`, `#f7f8fa`, `#f7f8f9`, `#f7f7f8` | 29 | 18: AppointmentsWorkspace.tsx, CollectionsPanels.tsx, CommunityWorkspace.tsx, Drill.tsx, HealthWorkspace.tsx, MapView.tsx and more |
| `--lg-warning-wash` | `#fff8e1` | `#fff8e1` | 27 | 9: CustomerForm.tsx, CustomerMerge.tsx, OfflineIndicator.tsx, OrganisationWorkspace.tsx, RangePhase2.tsx, RecruitmentWorkspace.tsx and more |
| `--lg-amber-200` | `#f0dcb0` | `#f0dcb0`, `#f3ddb0`, `#efdcae` | 26 | 10: CouncilIdentity.tsx, DashKit.tsx, EstablishmentWorkspace.tsx, MigrationReadiness.tsx, MigrationWizard.tsx, PayrollWorkspace.tsx and more |
| `--lg-info` | `#1e5eeb` | `#1e5eeb` | 25 | 14: AppointmentsWorkspace.tsx, AssetsWorkspace.tsx, CommunityWorkspace.tsx, EmailSettings.tsx, JobCostingWorkspace.tsx, KbWorkspace.tsx and more |
| `--lg-red-600` | `#b42318` | `#b42318` | 24 | 7: AwardCurrency.tsx, ContributionsMore.tsx, CrmScreens.tsx, DateInput.tsx, Drill.tsx, PrivacyBreaches.tsx and more |
| `--lg-red-150` | `#f3c9c4` | `#f3c9c4`, `#f0c9c6`, `#f0c9c4`, `#f3c7c1`, `#f3c7c3`, `#f3c9c5` | 23 | 12: AssetsWorkspace.tsx, AuthorityLoad.tsx, DashKit.tsx, DateInput.tsx, DisposalAuthorities.tsx, DisposalRuns.tsx and more |
| `--lg-grey-150-2` | `#d7dbe0` | `#d7dbe0` | 22 | 15: ApprovalsWorkspace.tsx, EstablishmentWorkspace.tsx, HomeDashboards.tsx, HrFormsWorkspace.tsx, OfflineIndicator.tsx, OrganisationWorkspace.tsx and more |
| `--lg-orange-700-2` | `#985b00` | `#985b00`, `#9a5b00` | 21 | 11: AssessmentView.tsx, Attachments.tsx, CostAllocationWorkspace.tsx, FeesWorkspace.tsx, GrantReservePanels.tsx, PermitsWorkspace.tsx and more |
| `--lg-red-600-2` | `#b91c1c` | `#b91c1c` | 18 | 8: BudgetPrep.tsx, CrmScreens3.tsx, PlantRecords.tsx, PropertySummary.tsx, StatutoryReports.tsx, VenueEvents.tsx and more |
| `--lg-orange-750` | `#7a4a00` | `#7a4a00`, `#7a4b00` | 18 | 6: ApprovalsWorkspace.tsx, ContractsWorkspace.tsx, JobCostingWorkspace.tsx, PlantWorkspace.tsx, StoresWorkspace.tsx, WaterWorkspace.tsx |
| `--lg-grey-50-5` | `#e7f6ec` | `#e7f6ec`, `#e8f6ec`, `#e8f6ed`, `#eaf6ec`, `#e7f4ee` | 18 | 11: AuditTrail.tsx, CommunityWorkspace.tsx, DashKit.tsx, EventAttendees.tsx, GovernanceChrome.tsx, JobCostingWorkspace.tsx and more |
| `--lg-amber-750-3` | `#8a5a00` | `#8a5a00`, `#8a5b00` | 17 | 10: AssessmentView.tsx, ClosingPanels.tsx, FinanceWorkspace.tsx, ModulesSettings.tsx, PlanningWorkspace.tsx, ProcurementWorkspace.tsx and more |
| `--lg-grey-600` | `#646a74` | `#646a74`, `#636a73` | 17 | 7: CardFields.tsx, DashKit.tsx, OrganisationWorkspace.tsx, RangePhase2.tsx, RecruitmentWorkspace.tsx, SalaryWorkspace.tsx and more |
| `--lg-grey-50-11` | `#fdf3f2` | `#fdf3f2`, `#fdf2f1`, `#fdf3f3`, `#fdf4f2`, `#fdf2f2`, `#fef2f2` | 17 | 9: App.tsx, AssetsWorkspace.tsx, EncryptionAtRest.tsx, ParkingWorkspace.tsx, PaymentsWorkspace.tsx, PrivacyWorkspace.tsx and more |
| `--lg-grey-800` | `#333333` | `#333333` | 16 | 9: ArWorkspace.tsx, AssessmentView.tsx, AssetsWorkspace.tsx, PermitsWorkspace.tsx, PlanningWorkspace.tsx, ProcurementWorkspace.tsx and more |
| `--lg-orange-50` | `#fdf3e3` | `#fdf3e3`, `#fdf3e2` | 16 | 12: AuthorityLoad.tsx, ClassificationChooser.tsx, DisposalAuthorities.tsx, DisposalRuns.tsx, FinanceWorkspace.tsx, GovernanceChrome.tsx and more |
| `--lg-grey-50-8` | `#f0fdf4` | `#f0fdf4`, `#f2faf5` | 16 | 7: CardFields.tsx, KbWorkspace.tsx, ParkingWorkspace.tsx, PaymentsWorkspace.tsx, PermitsWorkspace.tsx, PlanningWorkspace.tsx and more |
| `--lg-orange-150` | `#fed7aa` | `#fed7aa` | 15 | 13: FileDocuments.tsx, KbWorkspace.tsx, PlanningWorkspace.tsx, ProcurementWorkspace.tsx, PropertySummary.tsx, RecordSentence.tsx and more |
| `--lg-red-650-2` | `#aa1111` | `#aa1111` | 15 | 5: AssessmentForm.tsx, CostAllocationWorkspace.tsx, FeesWorkspace.tsx, FieldDesigner.tsx, PaymentsWorkspace.tsx |
| `--lg-grey-50-6` | `#fdecef` | `#fdecef`, `#fdecec` | 15 | 5: AwardCurrency.tsx, ProcessAiPanels.tsx, ProcessWorkspace.tsx, StpWorkspace.tsx, TicketingWorkspace.tsx |
| `--lg-grey-100-2` | `#e2e5e8` | `#e2e5e8`, `#e2e4e8`, `#dfe3e8`, `#e3e5e8` | 15 | 8: DashKit.tsx, GovernanceChrome.tsx, GovernanceMeeting.tsx, GovernanceReport.tsx, Login.tsx, MfaPanel.tsx and more |
| `--lg-orange-750-2` | `#8a5200` | `#8a5200` | 14 | 4: EmailLetterhead.tsx, KerbsideSetup.tsx, ProcessAiPanels.tsx, ProcessWorkspace.tsx |
| `--lg-blue-150` | `#cbd5e1` | `#cbd5e1` | 14 | 12: CertificatesPanel.tsx, CustomerMerge.tsx, CustomerScreen.tsx, CustomerTypeahead.tsx, EmailDialog.tsx, FinanceWorkspace.tsx and more |
| `--lg-amber-150` | `#f0dcb8` | `#f0dcb8` | 13 | 10: AuthorityLoad.tsx, ClassificationChooser.tsx, DisposalAuthorities.tsx, DisposalRuns.tsx, EdrmsDropFolder.tsx, EncryptionAtRest.tsx and more |
| `--lg-red-650-3` | `#a0301f` | `#a0301f` | 13 | 8: CommunityWorkspace.tsx, CostAllocationWorkspace.tsx, Dialog.tsx, DisposalRuns.tsx, EdrmsDropFolder.tsx, EncryptionAtRest.tsx and more |
| `--lg-amber-750-4` | `#7a5410` | `#7a5410` | 11 | 3: OtherAuthorities.tsx, ParkingWorkspace.tsx, PaymentsWorkspace.tsx |
| `--lg-amber-250` | `#f0d98a` | `#f0d98a` | 11 | 2: ServiceRequestsWorkspace.tsx, WasteWorkspace.tsx |
| `--lg-amber-650` | `#816637` | `#816637` | 11 | 5: CommunityWorkspace.tsx, NotificationsWorkspace.tsx, PrivacyWorkspace.tsx, PropertyClaims.tsx, Subdivide.tsx |
| `--lg-grey-50-9` | `#f0f2f4` | `#f0f2f4`, `#eef2f7`, `#eff5f4` | 11 | 6: CommunityWorkspace.tsx, OrganisationWorkspace.tsx, ParkingWorkspace.tsx, PayrollWorkspace.tsx, VenueWorkspace.tsx, ui.ts |
| `--lg-warning-text` | `#8a5300` | `#8a5300` | 10 | 7: AbrLookup.tsx, Dialog.tsx, EmailSettings.tsx, EstablishmentWorkspace.tsx, GovernanceChrome.tsx, PayrollWorkspace.tsx and more |
| `--lg-amber-200-2` | `#f5d99a` | `#f5d99a` | 10 | 3: CommunityWorkspace.tsx, NotificationsWorkspace.tsx, StpWorkspace.tsx |
| `--lg-blue-850` | `#1f2937` | `#1f2937` | 10 | 8: CustomerForm.tsx, KbQuickFavorites.tsx, KbWorkspace.tsx, ProcessDiagram.tsx, ServiceRequestsWorkspace.tsx, VenueWorkspace.tsx and more |
| `--lg-orange-650-2` | `#9a3412` | `#9a3412` | 10 | 6: KbWorkspace.tsx, ProcurementWorkspace.tsx, Reminders.tsx, ServiceRequestsWorkspace.tsx, VenueWorkspace.tsx, WasteWorkspace.tsx |
| `--lg-green-150` | `#bbf7d0` | `#bbf7d0` | 10 | 5: CardFields.tsx, KbWorkspace.tsx, PermitsWorkspace.tsx, PlanningWorkspace.tsx, WasteWorkspace.tsx |
| `--lg-red-650-4` | `#8f2a20` | `#8f2a20` | 10 | 2: MigrationReadiness.tsx, MigrationWizard.tsx |
| `--lg-grey-25-2` | `#fff4f4` | `#fff4f4`, `#fff7f6` | 10 | 3: ContractsWorkspace.tsx, DashKit.tsx, StoresWorkspace.tsx |
| `--lg-red-600-3` | `#a0342b` | `#a0342b` | 9 | 3: AuthorityLoad.tsx, DisposalAuthorities.tsx, DisposalRuns.tsx |
| `--lg-green-750-2` | `#166534` | `#166534` | 9 | 6: ContactCentre.tsx, CrmScreens.tsx, CrmScreens2.tsx, CrmScreens3.tsx, KbWorkspace.tsx, WasteWorkspace.tsx |
| `--lg-blue-650` | `#475569` | `#475569` | 9 | 4: RangePhase2.tsx, UserAdmin.tsx, VenueWorkspace.tsx, WasteWorkspace.tsx |
| `--lg-teal-700` | `#06738e` | `#06738e`, `#067590` | 9 | 5: CommunityWorkspace.tsx, ContributionsWorkspace.tsx, DashKit.tsx, PlanningWorkspace.tsx, VenueWorkspace.tsx |
| `--lg-orange-700-5` | `#9d5900` | `#9d5900`, `#9c5900` | 9 | 7: ArWorkspace.tsx, MapView.tsx, PayrollWorkspace.tsx, PostalAddressLookup.tsx, RatesFunctions2.tsx, StpWorkspace.tsx and more |
| `--lg-grey-50-12` | `#f2f7fd` | `#f2f7fd`, `#eff6ff`, `#f0f7ff` | 9 | 8: CollectionsPanels.tsx, FeesWorkspace.tsx, HealthWorkspace.tsx, KbWorkspace.tsx, OrdersWorkspace.tsx, PoolFireWorkspace.tsx and more |
| `--lg-amber-200-3` | `#f0d8a0` | `#f0d8a0` | 8 | 8: AuthorityLoad.tsx, FieldTime.tsx, ImportExportWizard.tsx, ImportTitles.tsx, MigrationWizard.tsx, RangerField.tsx and more |
| `--lg-grey-650` | `#555555` | `#555555` | 8 | 5: FinanceWorkspace.tsx, PropertyActionModals.tsx, RatesFunctions4.tsx, ServiceRequestsWorkspace.tsx, ui.ts |
| `--lg-amber-800` | `#6b5600` | `#6b5600` | 8 | 2: ServiceRequestsWorkspace.tsx, WasteWorkspace.tsx |
| `--lg-red-650-5` | `#9a2b20` | `#9a2b20` | 8 | 2: ParkingWorkspace.tsx, PaymentsWorkspace.tsx |
| `--lg-grey-50-14` | `#fdf9f1` | `#fdf9f1`, `#fffbf2`, `#fffaf0`, `#fff8f0` | 8 | 6: EdrmsDropFolder.tsx, EncryptionAtRest.tsx, NotificationsWorkspace.tsx, PaymentsWorkspace.tsx, PushCredentials.tsx, VenueWorkspace.tsx |
| `--lg-blue-550` | `#6b7280` | `#6b7280` | 7 | 4: MigrationWizard.tsx, OrdersWorkspace.tsx, ProcessDiagram.tsx, ui.ts |
| `--lg-orange-700-3` | `#996206` | `#996206` | 7 | 4: DashKit.tsx, PoolFireWorkspace.tsx, ProcessDiagram.tsx, ServiceRequestsWorkspace.tsx |
| `--lg-green-700` | `#14793a` | `#14793a` | 7 | 1: VenueWorkspace.tsx |
| `--lg-green-750-3` | `#1d6b3e` | `#1d6b3e`, `#1f6b3f` | 7 | 3: EstablishmentWorkspace.tsx, ParkingWorkspace.tsx, PaymentsWorkspace.tsx |
| `--lg-red-200` | `#e6b0aa` | `#e6b0aa`, `#e6b3ac` | 7 | 3: CommunityWorkspace.tsx, ParkingWorkspace.tsx, PrivacyWorkspace.tsx |
| `--lg-olive-750` | `#497609` | `#497609`, `#4a7509` | 7 | 6: AssetVision.tsx, AssetsWorkspace.tsx, CommunityWorkspace.tsx, PlanningWorkspace.tsx, ProcessDiagram.tsx, ServiceRequestsWorkspace.tsx |
| `--lg-amber-800-2` | `#6b4e00` | `#6b4e00` | 6 | 6: AuthorityLoad.tsx, ImportExportWizard.tsx, ImportTitles.tsx, MigrationWizard.tsx, RatesImport.tsx, StoresWorkspace.tsx |
| `--lg-orange-700-4` | `#9d5705` | `#9d5705` | 6 | 4: AssetVision.tsx, AssetsWorkspace.tsx, CommunityWorkspace.tsx, NotificationsWorkspace.tsx |
| `--lg-amber-200-4` | `#f0dcb4` | `#f0dcb4` | 6 | 5: CollectionsPanels.tsx, HealthWorkspace.tsx, OrdersWorkspace.tsx, PoolFireWorkspace.tsx, WorksSchedulePanels.tsx |
| `--lg-grey-50-10` | `#ecfdf5` | `#ecfdf5` | 6 | 6: BudgetPrep.tsx, InfringementStages.tsx, VenueEvents.tsx, VenueHireRules.tsx, VenuePrograms.tsx, VenueWorkspace.tsx |
| `--lg-teal-800` | `#0b5e56` | `#0b5e56` | 6 | 5: AssessmentView.tsx, CostAllocationWorkspace.tsx, FinanceWorkspace.tsx, NotificationsWorkspace.tsx, ui.ts |
| `--lg-magenta-600` | `#be185d` | `#be185d` | 6 | 2: ProcessDiagram.tsx, ServiceRequestsWorkspace.tsx |
| `--lg-teal-700-2` | `#26746c` | `#26746c`, `#27716a` | 6 | 4: CustomerDashboard.tsx, VenueWorkspace.tsx, WasteWorkspace.tsx, ui.ts |
| `--lg-orange-750-3` | `#713f12` | `#713f12` | 5 | 3: KerbsideSetup.tsx, ProcessAiPanels.tsx, ProcessWorkspace.tsx |
| `--lg-cyan-650` | `#0b6ea8` | `#0b6ea8` | 5 | 3: ProcurementWorkspace.tsx, RatesFunctions2.tsx, RatesFunctions4.tsx |
| `--lg-blue-100` | `#d6e5f7` | `#d6e5f7` | 5 | 5: CollectionsPanels.tsx, HealthWorkspace.tsx, OrdersWorkspace.tsx, PoolFireWorkspace.tsx, WorksSchedulePanels.tsx |
| `--lg-green-200` | `#a7f3d0` | `#a7f3d0` | 5 | 5: BudgetPrep.tsx, InfringementStages.tsx, VenueEvents.tsx, VenueHireRules.tsx, VenuePrograms.tsx |
| `--lg-red-200-2` | `#e7c3bd` | `#e7c3bd` | 5 | 3: EstablishmentWorkspace.tsx, OrganisationWorkspace.tsx, PayrollWorkspace.tsx |
| `--lg-grey-250` | `#b9c7c3` | `#b9c7c3` | 5 | 4: HrFormsWorkspace.tsx, OrganisationWorkspace.tsx, TimeWorkspace.tsx, WhsWorkspace.tsx |
| `--lg-blue-500` | `#0b61ee` | `#0b61ee` | 5 | 3: DashKit.tsx, ProcessDiagram.tsx, ServiceRequestsWorkspace.tsx |
| `--lg-green-750-4` | `#117b38` | `#117b38` | 5 | 4: CommunityWorkspace.tsx, EventSearch.tsx, ProcessDiagram.tsx, ServiceRequestsWorkspace.tsx |
| `--lg-amber-550` | `#b4832a` | `#b4832a` | 5 | 2: ParkingWorkspace.tsx, PaymentsWorkspace.tsx |
| `--lg-red-700` | `#7f1d1d` | `#7f1d1d` | 5 | 1: ProcessWorkspace.tsx |
| `--lg-grey-50-13` | `#fdf0ef` | `#fdf0ef` | 5 | 2: MigrationReadiness.tsx, MigrationWizard.tsx |
| `--lg-orange-700-6` | `#92400e` | `#92400e` | 5 | 3: CrmScreens.tsx, UserAdmin.tsx, VenueWorkspace.tsx |
| `--lg-amber-700` | `#816618` | `#816618` | 5 | 2: QueryBuilder.tsx, ScreenBuilder.tsx |
| `--lg-grey-200` | `#c7ccd2` | `#c7ccd2`, `#c9ccd1`, `#c9ccd0` | 5 | 5: DashKit.tsx, PasswordStrength.tsx, RosterWorkspace.tsx, TimeWorkspace.tsx, WhsWorkspace.tsx |
| `--lg-green-800-2` | `#14532d` | `#14532d`, `#14562c` | 5 | 3: JobCostingWorkspace.tsx, ParkingWorkspace.tsx, PlantWorkspace.tsx |
| `--lg-grey-50-15` | `#f4faf4` | `#f4faf4`, `#f2f8f3`, `#f6fbf7`, `#f4f8f4` | 5 | 4: AssetsWorkspace.tsx, RegistersWorkspace.tsx, StpWorkspace.tsx, WasteWorkspace.tsx |
| `--lg-amber-250-2` | `#fde68a` | `#fde68a` | 4 | 3: KerbsideSetup.tsx, ProcessAiPanels.tsx, ProcessWorkspace.tsx |
| `--lg-amber-250-3` | `#e8cf9a` | `#e8cf9a` | 4 | 2: OtherAuthorities.tsx, ParkingWorkspace.tsx |
| `--lg-red-650-6` | `#991b1b` | `#991b1b` | 4 | 3: AssetVision.tsx, AssetsWorkspace.tsx, VenueWorkspace.tsx |
| `--lg-info-wash` | `#eef4ff` | `#eef4ff` | 4 | 4: AwardCurrency.tsx, EstablishmentWorkspace.tsx, OfflineIndicator.tsx, PayrollWorkspace.tsx |
| `--lg-blue-650-2` | `#274690` | `#274690` | 4 | 3: EstablishmentWorkspace.tsx, OfflineIndicator.tsx, PayrollWorkspace.tsx |
| `--lg-amber-750-5` | `#7a4f00` | `#7a4f00` | 4 | 2: ModulesSettings.tsx, PlanningWorkspace.tsx |
| `--lg-grey-850` | `#222222` | `#222222` | 4 | 3: FormsRuntime.tsx, PaymentsWorkspace.tsx, TicketingWorkspace.tsx |
| `--lg-red-550-2` | `#b3362a` | `#b3362a` | 4 | 2: ParkingWorkspace.tsx, PaymentsWorkspace.tsx |
| `--lg-red-200-3` | `#e7b3ad` | `#e7b3ad` | 4 | 2: RosterWorkspace.tsx, SelfServiceWorkspace.tsx |
| `--lg-orange-700-7` | `#8a4b08` | `#8a4b08` | 4 | 1: NotificationsWorkspace.tsx |
| `--lg-orange-700-8` | `#935f0b` | `#935f0b` | 4 | 1: FinanceWorkspace.tsx |
| `--lg-grey-25-3` | `#fbfaff` | `#fbfaff`, `#faf8ff` | 4 | 4: AssessmentForm.tsx, CustomerScreen.tsx, NumberingRegister.tsx, PropertyDrawer.tsx |
| `--lg-grey-25-4` | `#fffaf3` | `#fffaf3`, `#fffdf5` | 4 | 2: OrganisationWorkspace.tsx, VenueWorkspace.tsx |
| `--lg-amber-100-2` | `#fef3c7` | `#fef3c7`, `#fdf0c8` | 4 | 2: ServiceRequestsWorkspace.tsx, VenueWorkspace.tsx |
| `--lg-grey-25-5` | `#fffdf8` | `#fffdf8`, `#fffdf6`, `#fffdf7` | 4 | 3: ContractsWorkspace.tsx, CouncilIdentity.tsx, RosterWorkspace.tsx |
| `--lg-grey-700` | `#4a5059` | `#4a5059`, `#495057` | 4 | 3: CommunityWorkspace.tsx, EventAttendees.tsx, EventSearch.tsx |
| `--lg-orange-650-3` | `#b45309` | `#b45309` | 3 | 3: LegacyArchive.tsx, PlantRecords.tsx, VenueEvents.tsx |
| `--lg-amber-200-5` | `#f0d9a8` | `#f0d9a8` | 3 | 3: ModulesSettings.tsx, PlanningWorkspace.tsx, PrivacyWorkspace.tsx |
| `--lg-amber-200-6` | `#e9d3a8` | `#e9d3a8` | 3 | 3: GovernanceChrome.tsx, GovernanceMeeting.tsx, GovernanceReport.tsx |
| `--lg-amber-150-2` | `#f0e2c8` | `#f0e2c8` | 3 | 3: PayrollWorkspace.tsx, StpAtoLodgement.tsx, StpWorkspace.tsx |
| `--lg-amber-700-2` | `#6f5626` | `#6f5626` | 3 | 1: StpWorkspace.tsx |
| `--lg-green-750-5` | `#28503a` | `#28503a` | 3 | 2: StpAtoLodgement.tsx, StpWorkspace.tsx |
| `--lg-amber-100` | `#f0ead0` | `#f0ead0` | 3 | 1: OrganisationWorkspace.tsx |
| `--lg-red-150-2` | `#f5c6c0` | `#f5c6c0` | 3 | 2: NotificationsWorkspace.tsx, RangePhase2.tsx |
| `--lg-orange-700-9` | `#8a4708` | `#8a4708` | 3 | 3: FileDocuments.tsx, RecordSentence.tsx, RecordTriggerDate.tsx |
| `--lg-green-200-2` | `#bfe3c9` | `#bfe3c9` | 3 | 2: AssetsWorkspace.tsx, CommunityWorkspace.tsx |
| `--lg-blue-500-2` | `#2876d2` | `#2876d2` | 3 | 3: AnimalsWorkspace.tsx, DashKit.tsx, InfringementsWorkspace.tsx |
| `--lg-teal-750-2` | `#0a766c` | `#0a766c` | 3 | 3: AppointmentsWorkspace.tsx, CommunityWorkspace.tsx, VenueWorkspace.tsx |
| `--lg-violet-500` | `#6d28d9` | `#6d28d9` | 3 | 1: AppointmentsWorkspace.tsx |
| `--lg-orange-650-4` | `#b54708` | `#b54708` | 3 | 2: AwardCurrency.tsx, ContributionsMore.tsx |
| `--lg-blue-500-3` | `#1d4ed8` | `#1d4ed8` | 3 | 1: RegistersWorkspace.tsx |
| `--lg-teal-750-3` | `#0f766e` | `#0f766e` | 3 | 2: CommunityWorkspace.tsx, VenueWorkspace.tsx |
| `--lg-magenta-100` | `#fbcfe8` | `#fbcfe8` | 3 | 1: ProcessWorkspace.tsx |
| `--lg-green-200-3` | `#bfe0bf` | `#bfe0bf` | 3 | 2: MigrationReadiness.tsx, MigrationWizard.tsx |
| `--lg-red-250` | `#e0a0a0` | `#e0a0a0` | 3 | 3: NavigationDesigner.tsx, QueryBuilder.tsx, ScreenBuilder.tsx |
| `--lg-green-700-2` | `#2c7847` | `#2c7847` | 3 | 2: CostAllocationWorkspace.tsx, FinanceWorkspace.tsx |
| `--lg-orange-150-2` | `#f0dcc2` | `#f0dcc2` | 3 | 1: VenueWorkspace.tsx |
| `--lg-teal-700-3` | `#0e728e` | `#0e728e` | 3 | 1: VenueWorkspace.tsx |
| `--lg-green-800` | `#11603a` | `#11603a` | 3 | 1: ProcessAiPanels.tsx |
| `--lg-red-700-2` | `#8a241b` | `#8a241b` | 3 | 1: ParkingWorkspace.tsx |
| `--lg-green-750-6` | `#1c6b33` | `#1c6b33`, `#1d6b34` | 3 | 2: EventAttendees.tsx, GovernanceChrome.tsx |
| `--lg-red-600-4` | `#a4452f` | `#a4452f` | 2 | 1: OtherAuthorities.tsx |
| `--lg-black` | `#000000` | `#000000` | 2 | 2: CustomerMerge.tsx, GovernanceWorkspace.tsx |
| `--lg-green-150-2` | `#cfe6cf` | `#cfe6cf` | 2 | 2: AuthorityLoad.tsx, MigrationRecords.tsx |
| `--lg-amber-550-2` | `#e0a400` | `#e0a400` | 2 | 2: OfflineIndicator.tsx, RecruitmentWorkspace.tsx |
| `--lg-red-650-7` | `#8a1c1c` | `#8a1c1c` | 2 | 2: App.tsx, ModulesSettings.tsx |
| `--lg-orange-500` | `#f59e0b` | `#f59e0b` | 2 | 2: CrmScreens3.tsx, TreasuryExtras.tsx |
| `--lg-grey-850-2` | `#1f2933` | `#1f2933` | 2 | 2: App.tsx, IntegrationsHub.tsx |
| `--lg-red-700-3` | `#7d2020` | `#7d2020` | 2 | 2: StpAtoLodgement.tsx, StpWorkspace.tsx |
| `--lg-red-700-4` | `#8a1c12` | `#8a1c12` | 2 | 2: AnimalsWorkspace.tsx, TimeWorkspace.tsx |
| `--lg-blue-150-2` | `#bfdbfe` | `#bfdbfe` | 2 | 2: KbWorkspace.tsx, PropertySummary.tsx |
| `--lg-blue-600` | `#1e40af` | `#1e40af` | 2 | 1: KbWorkspace.tsx |
| `--lg-grey-250-2` | `#b6bcc4` | `#b6bcc4` | 2 | 2: CustomerForm.tsx, ServiceRequestsWorkspace.tsx |
| `--lg-red-550-3` | `#cb1637` | `#cb1637` | 2 | 1: ServiceRequestsWorkspace.tsx |
| `--lg-violet-400` | `#7c3aed` | `#7c3aed` | 2 | 2: ProcessDiagram.tsx, ServiceRequestsWorkspace.tsx |
| `--lg-magenta-700` | `#a4004b` | `#a4004b` | 2 | 2: EnvironmentBanner.tsx, EnvironmentChip.tsx |
| `--lg-blue-650-3` | `#4b5563` | `#4b5563` | 2 | 2: PaymentsWorkspace.tsx, ProcessDiagram.tsx |
| `--lg-amber-750-6` | `#7e670d` | `#7e670d` | 2 | 2: CustomerForm.tsx, CustomerMerge.tsx |
| `--lg-red-750` | `#7a1a12` | `#7a1a12` | 2 | 2: AwardCurrency.tsx, TicketingWorkspace.tsx |
| `--lg-red-600-5` | `#b3261e` | `#b3261e` | 2 | 2: VenueWorkspace.tsx, WasteWorkspace.tsx |
| `--lg-red-200-4` | `#e7b9b6` | `#e7b9b6` | 2 | 2: VenueWorkspace.tsx, WasteWorkspace.tsx |
| `--lg-blue-550-2` | `#2e6cac` | `#2e6cac` | 2 | 1: CommunityWorkspace.tsx |
| `--lg-amber-700-3` | `#8a6414` | `#8a6414` | 2 | 1: EventAttendees.tsx |
| `--lg-grey-600-2` | `#666666` | `#666666` | 2 | 2: FormsRuntime.tsx, PropertyScreen.tsx |
| `--lg-green-700-3` | `#2c7730` | `#2c7730` | 2 | 2: CustomerMerge.tsx, MigrationWizard.tsx |
| `--lg-amber-600` | `#b07a10` | `#b07a10` | 2 | 2: MigrationReadiness.tsx, MigrationWizard.tsx |
| `--lg-red-150-3` | `#f0c4bd` | `#f0c4bd` | 2 | 2: EncryptionAtRest.tsx, PushCredentials.tsx |
| `--lg-blue-100-2` | `#cfe3fb` | `#cfe3fb` | 2 | 1: FeesWorkspace.tsx |
| `--lg-cyan-700` | `#28527a` | `#28527a` | 2 | 1: FeesWorkspace.tsx |
| `--lg-orange-250` | `#f0c987` | `#f0c987` | 2 | 1: VenueWorkspace.tsx |
| `--lg-amber-650-2` | `#83652e` | `#83652e` | 2 | 1: VenueWorkspace.tsx |
| `--lg-orange-700-10` | `#8a5a1a` | `#8a5a1a` | 2 | 1: VenueWorkspace.tsx |
| `--lg-grey-50-16` | `#eef2ff` | `#eef2ff` | 2 | 2: ProcessDiagram.tsx, VenueWorkspace.tsx |
| `--lg-blue-500-4` | `#2162d9` | `#2162d9` | 2 | 1: FinanceWorkspace.tsx |
| `--lg-green-200-4` | `#b7e2c8` | `#b7e2c8` | 2 | 1: ProcessAiPanels.tsx |
| `--lg-blue-900` | `#111827` | `#111827` | 2 | 2: ProcessDiagram.tsx, SystemHealth.tsx |
| `--lg-amber-750-7` | `#8a6100` | `#8a6100` | 2 | 1: SystemHealth.tsx |
| `--lg-blue-350` | `#9aa4b2` | `#9aa4b2` | 2 | 1: ProcessDiagram.tsx |
| `--lg-grey-250-3` | `#b9bec7` | `#b9bec7` | 2 | 1: DashKit.tsx |
| `--lg-green-800-3` | `#0f5c2c` | `#0f5c2c`, `#0d5c2a` | 2 | 2: ProcessDiagram.tsx, StoresWorkspace.tsx |
| `--lg-blue-600-2` | `#5b6470` | `#5b6470`, `#5b6270` | 2 | 2: AuthImg.tsx, MigrationWizard.tsx |
| `--lg-amber-50-3` | `#fcf4e3` | `#fcf4e3`, `#fbf3e2` | 2 | 2: DashKit.tsx, Subdivide.tsx |
| `--lg-amber-250-4` | `#f0d58a` | `#f0d58a`, `#f3d38a` | 2 | 2: ProcurementWorkspace.tsx, SelfServiceWorkspace.tsx |
| `--lg-green-600` | `#4c9a2a` | `#4c9a2a` | 1 | 1: KerbsideSetup.tsx |
| `--lg-cyan-800` | `#003b5c` | `#003b5c` | 1 | 1: CouncilIdentity.tsx |
| `--lg-blue-500-5` | `#3a63c0` | `#3a63c0` | 1 | 1: OfflineIndicator.tsx |
| `--lg-teal-600` | `#498781` | `#498781` | 1 | 1: App.tsx |
| `--lg-grey-50-17` | `#eefaf0` | `#eefaf0` | 1 | 1: StoresWorkspace.tsx |
| `--lg-green-150-3` | `#cde3d2` | `#cde3d2` | 1 | 1: StpWorkspace.tsx |
| `--lg-red-150-4` | `#f3c9c9` | `#f3c9c9` | 1 | 1: StpWorkspace.tsx |
| `--lg-grey-200-2` | `#cccccc` | `#cccccc` | 1 | 1: KbWorkspace.tsx |
| `--lg-blue-650-4` | `#1e3a8a` | `#1e3a8a` | 1 | 1: KbWorkspace.tsx |
| `--lg-green-600-2` | `#3b8a4f` | `#3b8a4f` | 1 | 1: HealthWorkspace.tsx |
| `--lg-red-650-8` | `#8a2a1e` | `#8a2a1e` | 1 | 1: OrganisationWorkspace.tsx |
| `--lg-grey-100-3` | `#dfe8e5` | `#dfe8e5` | 1 | 1: OrganisationWorkspace.tsx |
| `--lg-red-200-5` | `#e0b4b4` | `#e0b4b4` | 1 | 1: RatesFunctions.tsx |
| `--lg-red-150-5` | `#e6c3c3` | `#e6c3c3` | 1 | 1: RatesFunctions.tsx |
| `--lg-grey-50-18` | `#eaf1f1` | `#eaf1f1` | 1 | 1: ui.ts |
| `--lg-grey-100-4` | `#e2eceb` | `#e2eceb` | 1 | 1: ui.ts |
| `--lg-amber-150-3` | `#f0e6c8` | `#f0e6c8` | 1 | 1: ServiceRequestsWorkspace.tsx |
| `--lg-amber-700-4` | `#8f5e00` | `#8f5e00` | 1 | 1: ServiceRequestsWorkspace.tsx |
| `--lg-teal-700-4` | `#0b7285` | `#0b7285` | 1 | 1: ServiceRequestsWorkspace.tsx |
| `--lg-olive-750-2` | `#5a6b1f` | `#5a6b1f` | 1 | 1: PaymentsWorkspace.tsx |
| `--lg-amber-550-3` | `#e6b800` | `#e6b800` | 1 | 1: PaymentsWorkspace.tsx |
| `--lg-amber-50-2` | `#fbf4dd` | `#fbf4dd` | 1 | 1: AnimalsWorkspace.tsx |
| `--lg-amber-300` | `#e3cf8a` | `#e3cf8a` | 1 | 1: AnimalsWorkspace.tsx |
| `--lg-amber-750-8` | `#6b5312` | `#6b5312` | 1 | 1: AnimalsWorkspace.tsx |
| `--lg-violet-150` | `#c4b5fd` | `#c4b5fd` | 1 | 1: CrmScreens2.tsx |
| `--lg-grey-50-19` | `#fffbeb` | `#fffbeb` | 1 | 1: CrmScreens3.tsx |
| `--lg-orange-800` | `#6b3a06` | `#6b3a06` | 1 | 1: AwardCurrency.tsx |
| `--lg-blue-450` | `#3b5bdb` | `#3b5bdb` | 1 | 1: AwardCurrency.tsx |
| `--lg-blue-750-2` | `#1d2b6b` | `#1d2b6b` | 1 | 1: AwardCurrency.tsx |
| `--lg-grey-50-20` | `#eafbf0` | `#eafbf0` | 1 | 1: WasteWorkspace.tsx |
| `--lg-cyan-700-2` | `#0369a1` | `#0369a1` | 1 | 1: WasteWorkspace.tsx |
| `--lg-grey-150-3` | `#d5d8de` | `#d5d8de` | 1 | 1: ProcessExport.tsx |
| `--lg-magenta-550` | `#c32069` | `#c32069` | 1 | 1: CommunityWorkspace.tsx |
| `--lg-grey-300` | `#aab2bd` | `#aab2bd` | 1 | 1: CommunityWorkspace.tsx |
| `--lg-grey-25-6` | `#f5f3ff` | `#f5f3ff` | 1 | 1: ProcessWorkspace.tsx |
| `--lg-violet-100` | `#ddd6fe` | `#ddd6fe` | 1 | 1: ProcessWorkspace.tsx |
| `--lg-grey-50-21` | `#e9eefb` | `#e9eefb` | 1 | 1: EventAttendees.tsx |
| `--lg-blue-600-3` | `#31479b` | `#31479b` | 1 | 1: EventAttendees.tsx |
| `--lg-grey-50-22` | `#efe9fd` | `#efe9fd` | 1 | 1: EventAttendees.tsx |
| `--lg-violet-500-2` | `#5a3fc0` | `#5a3fc0` | 1 | 1: EventAttendees.tsx |
| `--lg-amber-150-4` | `#f0e0b8` | `#f0e0b8` | 1 | 1: Subdivide.tsx |
| `--lg-orange-650-5` | `#946412` | `#946412` | 1 | 1: MigrationWizard.tsx |
| `--lg-orange-700-11` | `#8a3b12` | `#8a3b12` | 1 | 1: MigrationWizard.tsx |
| `--lg-blue-50` | `#e0edff` | `#e0edff` | 1 | 1: PlanningWorkspace.tsx |
| `--lg-amber-300-2` | `#f0c674` | `#f0c674` | 1 | 1: PlanningWorkspace.tsx |
| `--lg-green-300` | `#8fd19e` | `#8fd19e` | 1 | 1: PlanningWorkspace.tsx |
| `--lg-blue-200` | `#a9c7e8` | `#a9c7e8` | 1 | 1: PlanningWorkspace.tsx |
| `--lg-red-200-6` | `#e5b4b4` | `#e5b4b4` | 1 | 1: PlanningWorkspace.tsx |
| `--lg-orange-700-12` | `#945f07` | `#945f07` | 1 | 1: PlanningWorkspace.tsx |
| `--lg-amber-50-4` | `#fff9e8` | `#fff9e8` | 1 | 1: ProcurementWorkspace.tsx |
| `--lg-grey-50-23` | `#eef4fb` | `#eef4fb` | 1 | 1: UserAdmin.tsx |
| `--lg-green-600-3` | `#4f7a63` | `#4f7a63` | 1 | 1: ScreenBuilder.tsx |
| `--lg-orange-600` | `#c2410c` | `#c2410c` | 1 | 1: MessageTemplates.tsx |
| `--lg-orange-700-13` | `#7c2d12` | `#7c2d12` | 1 | 1: MessageTemplates.tsx |
| `--lg-grey-800-2` | `#2b2f38` | `#2b2f38` | 1 | 1: UserManuals.tsx |
| `--lg-amber-300-3` | `#f0c36d` | `#f0c36d` | 1 | 1: PrivacyBreaches.tsx |
| `--lg-amber-800-3` | `#5c3d00` | `#5c3d00` | 1 | 1: PrivacyBreaches.tsx |
| `--lg-teal-750-4` | `#0f6b7a` | `#0f6b7a` | 1 | 1: ContributionsMore.tsx |
| `--lg-blue-600-4` | `#2f5ea8` | `#2f5ea8` | 1 | 1: ContributionsMore.tsx |
| `--lg-amber-50-5` | `#fff6e0` | `#fff6e0` | 1 | 1: ContributionsMore.tsx |
| `--lg-teal-700-5` | `#2b746a` | `#2b746a` | 1 | 1: CostAllocationWorkspace.tsx |
| `--lg-orange-650-6` | `#8c601e` | `#8c601e` | 1 | 1: CostAllocationWorkspace.tsx |
| `--lg-blue-500-6` | `#3764cd` | `#3764cd` | 1 | 1: CostAllocationWorkspace.tsx |
| `--lg-magenta-500` | `#aa4a63` | `#aa4a63` | 1 | 1: CostAllocationWorkspace.tsx |
| `--lg-green-650` | `#387746` | `#387746` | 1 | 1: CostAllocationWorkspace.tsx |
| `--lg-orange-600-2` | `#9e5732` | `#9e5732` | 1 | 1: CostAllocationWorkspace.tsx |
| `--lg-orange-250-2` | `#e6c9a3` | `#e6c9a3` | 1 | 1: VenueWorkspace.tsx |
| `--lg-red-100` | `#fecaca` | `#fecaca` | 1 | 1: VenueWorkspace.tsx |
| `--lg-teal-750-5` | `#047857` | `#047857` | 1 | 1: VenueWorkspace.tsx |
| `--lg-green-100` | `#d1fae5` | `#d1fae5` | 1 | 1: VenueWorkspace.tsx |
| `--lg-grey-150-4` | `#cdd3da` | `#cdd3da` | 1 | 1: VenueWorkspace.tsx |
| `--lg-red-50` | `#fee2e2` | `#fee2e2` | 1 | 1: VenueWorkspace.tsx |
| `--lg-orange-200` | `#f0c9a8` | `#f0c9a8` | 1 | 1: NotificationsWorkspace.tsx |
| `--lg-grey-900` | `#1a1a1a` | `#1a1a1a` | 1 | 1: FourStateBarcode.tsx |
| `--lg-red-600-6` | `#a4262c` | `#a4262c` | 1 | 1: GovernanceChrome.tsx |
| `--lg-amber-150-5` | `#eddfc4` | `#eddfc4` | 1 | 1: GovernanceChrome.tsx |
| `--lg-red-450` | `#d64545` | `#d64545` | 1 | 1: PasswordStrength.tsx |
| `--lg-orange-450` | `#d68a45` | `#d68a45` | 1 | 1: PasswordStrength.tsx |
| `--lg-green-600-4` | `#3f8f4f` | `#3f8f4f` | 1 | 1: PasswordStrength.tsx |
| `--lg-green-650-2` | `#2f7d3f` | `#2f7d3f` | 1 | 1: PasswordStrength.tsx |
| `--lg-grey-100-5` | `#e3f4e8` | `#e3f4e8` | 1 | 1: RiskRegister.tsx |
| `--lg-amber-100-3` | `#fff4d6` | `#fff4d6` | 1 | 1: RiskRegister.tsx |
| `--lg-orange-100` | `#fde3cf` | `#fde3cf` | 1 | 1: RiskRegister.tsx |
| `--lg-red-100-2` | `#f9d4d4` | `#f9d4d4` | 1 | 1: RiskRegister.tsx |
| `--lg-grey-200-3` | `#c9ced6` | `#c9ced6` | 1 | 1: TicketingWorkspace.tsx |
| `--lg-blue-50-2` | `#e6f0ff` | `#e6f0ff` | 1 | 1: TicketingWorkspace.tsx |
| `--lg-green-800-4` | `#155d2b` | `#155d2b` | 1 | 1: TicketingWorkspace.tsx |
| `--lg-amber-700-5` | `#9a6b00` | `#9a6b00` | 1 | 1: RecruitmentWorkspace.tsx |
| `--lg-grey-200-4` | `#c3c8ce` | `#c3c8ce` | 1 | 1: RecruitmentWorkspace.tsx |
| `--lg-orange-850` | `#4a3005` | `#4a3005` | 1 | 1: ProcessDiagram.tsx |
| `--lg-blue-750-3` | `#0b2f78` | `#0b2f78` | 1 | 1: ProcessDiagram.tsx |
| `--lg-violet-50` | `#f3e8ff` | `#f3e8ff` | 1 | 1: ProcessDiagram.tsx |
| `--lg-violet-750` | `#3b1a6b` | `#3b1a6b` | 1 | 1: ProcessDiagram.tsx |
| `--lg-olive-850` | `#2c4605` | `#2c4605` | 1 | 1: ProcessDiagram.tsx |
| `--lg-red-400` | `#ef4444` | `#ef4444` | 1 | 1: DashKit.tsx |
| `--lg-teal-600-2` | `#10b981` | `#10b981` | 1 | 1: DashKit.tsx |
| `--lg-teal-600-3` | `#14b8a6` | `#14b8a6` | 1 | 1: DashKit.tsx |
| `--lg-magenta-400` | `#ec4899` | `#ec4899` | 1 | 1: DashKit.tsx |
| `--lg-olive-650` | `#65a30d` | `#65a30d` | 1 | 1: DashKit.tsx |
| `--lg-orange-550` | `#ce4914` | `#ce4914` | 1 | 1: DashKit.tsx |
| `--lg-green-700-4` | `#15875e` | `#15875e` | 1 | 1: DashKit.tsx |
| `--lg-violet-450` | `#6a4bd0` | `#6a4bd0` | 1 | 1: DashKit.tsx |
| `--lg-amber-550-4` | `#e0a10f` | `#e0a10f` | 1 | 1: DashKit.tsx |
| `--lg-grey-50-24` | `#fdeceb` | `#fdeceb` | 1 | 1: DashKit.tsx |
| `--lg-orange-650-7` | `#8f5f19` | `#8f5f19` | 1 | 1: DashKit.tsx |
| `--lg-green-200-5` | `#bfe3d3` | `#bfe3d3` | 1 | 1: DashKit.tsx |
| `--lg-blue-550-3` | `#246abd` | `#246abd` | 1 | 1: DashKit.tsx |
| `--lg-grey-50-25` | `#eaf2fc` | `#eaf2fc` | 1 | 1: DashKit.tsx |
| `--lg-blue-100-3` | `#c9defa` | `#c9defa` | 1 | 1: DashKit.tsx |
| `--lg-grey-900-2` | `#111820` | `#111820` | 1 | 1: DashKit.tsx |
| `--lg-orange-400` | `#dd8054` | `#dd8054` | 1 | 1: DashKit.tsx |
| `--lg-orange-600-3` | `#c9520f` | `#c9520f` | 1 | 1: DashKit.tsx |
| `--lg-orange-700-14` | `#9c3d09` | `#9c3d09` | 1 | 1: DashKit.tsx |
| `--lg-green-250` | `#9fd3b6` | `#9fd3b6` | 1 | 1: ParkingWorkspace.tsx |
| `--lg-amber-200-7` | `#f1d9ad` | `#f1d9ad` | 1 | 1: ScreenTabs.tsx |

## Left as a literal, on purpose

- KerbsideSetup.tsx:211: <input type="color" style={{ ...S.input, height: 40, padding: 3 }} value={edit.lidColour ?? '#4c9a2a'}
- ui.ts:336: '--lg-brand': '#0b5e56', '--lg-brand-on': '#ffffff', '--lg-brand-hover': '#0a534c',
- ui.ts:336: '--lg-brand': '#0b5e56', '--lg-brand-on': '#ffffff', '--lg-brand-hover': '#0a534c',
- ui.ts:336: '--lg-brand': '#0b5e56', '--lg-brand-on': '#ffffff', '--lg-brand-hover': '#0a534c',
- ui.ts:337: '--lg-brand-active': '#094943', '--lg-brand-light': '#27716a', '--lg-brand-wash': '#f8fafa',
- ui.ts:337: '--lg-brand-active': '#094943', '--lg-brand-light': '#27716a', '--lg-brand-wash': '#f8fafa',
- ui.ts:337: '--lg-brand-active': '#094943', '--lg-brand-light': '#27716a', '--lg-brand-wash': '#f8fafa',
- ui.ts:338: '--lg-brand-tint': '#eff5f4', '--lg-brand-chip': '#eaf1f1', '--lg-brand-edge': '#e2eceb',
- ui.ts:338: '--lg-brand-tint': '#eff5f4', '--lg-brand-chip': '#eaf1f1', '--lg-brand-edge': '#e2eceb',
- ui.ts:338: '--lg-brand-tint': '#eff5f4', '--lg-brand-chip': '#eaf1f1', '--lg-brand-edge': '#e2eceb',
- GisLayers.tsx:172: pointToLayer: (_f: any, ll: any) => L.circleMarker(ll, { radius: 5, color: '#2563eb' }),
- WasteWorkspace.tsx:1363: const icon = L.divIcon({ className: '', html: `<div style="background:${brandHex()};color:#fff;border-radius:50%;width:24px;height:24px;disp
- WasteWorkspace.tsx:1363: const icon = L.divIcon({ className: '', html: `<div style="background:${brandHex()};color:#fff;border-radius:50%;width:24px;height:24px;disp
- WasteWorkspace.tsx:1364: L.marker(p, { icon }).addTo(map).bindPopup(`<b>${s.seq}. ${s.referenceNumber}</b><br>${s.address}${s.oversized ? '<br><b style="color:#b4530
- ProcessExport.tsx:151: <button onclick="window.print()" style="background:${brandHex()};color:#fff;border:none;border-radius:7px;padding:9px 16px;font-size:14px;cu
- EventSearch.tsx:326: onCreate={canEdit ? () => setEdit({ colour: '#3b5bdb', sortOrder: 100, isActive: true }) : undefined}
- EventSearch.tsx:380: <input id="et-colour" type="color" style={{ ...S.input, height: 38, padding: 3 }} value={f.colour || '#3b5bdb'}
