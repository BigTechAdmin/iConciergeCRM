import { Module } from '@nestjs/common';
import { ConfigController } from './config.controller';
import { CouncilIdentityService } from './council-identity.service';
import { EnvironmentController } from './environment.controller';
import { EnvironmentService } from './environment.service';
import { JobsModule } from '../jobs/jobs.module';
import { ModulesService } from './modules.service';
import { ModulesHostModule } from './modules.module';
import { ModuleReadinessService } from './modules.readiness';
import { MigrationModule } from '../migration/migration.module';
import { PublicHolidaysModule } from '../public-holidays/public-holidays.module';
import { StatePackService } from './state-pack.service';
import { StatePackController } from './state-pack.controller';
import { JurisdictionService } from './jurisdiction.service';
import { JurisdictionController } from './jurisdiction.controller';

/**
 * `EnvironmentService` is listed here — and this module is already imported by
 * the application root — because it has to be INSTANTIATED whether or not
 * anything injects it: its `onModuleInit` is what registers the database-stamp
 * probe and the withheld-ledger recorder with the outbound guard. A provider
 * nobody injects is still constructed; that is the point. The export is for
 * anything that later wants to ask the environment directly.
 */
/**
 * `ModuleReadinessService` is listed for the same reason `EnvironmentService`
 * is: nothing injects it, and it still has to be CONSTRUCTED, because its
 * `onModuleInit` is what puts the module checks on the go-live checklist. The
 * MigrationModule import is what lets it reach the checklist's registry; that
 * module imports only FinanceModule, so there is no cycle back to here.
 */
/**
 * `ModulesService` now comes from `ModulesHostModule`, which is @Global and
 * imports nothing. It moved out of here the moment a second module needed it:
 * MigrationModule, which this one imports, so providing it here would have put
 * a cycle in the graph. See the long note on that file.
 */
@Module({
  imports: [JobsModule, MigrationModule, ModulesHostModule, PublicHolidaysModule],
  controllers: [ConfigController, EnvironmentController, StatePackController, JurisdictionController],
  providers: [CouncilIdentityService, EnvironmentService, ModuleReadinessService, StatePackService, JurisdictionService],
  exports: [EnvironmentService, ModulesHostModule, JurisdictionService],
})
export class ConfigModule {}
