import { Module } from '@nestjs/common';
import { MigrationService } from './migration.service';
import { MigrationController } from './migration.controller';
import { MigrationBatchService } from './migration-batch.service';
import { MigrationLoaders } from './loaders';
import { MigrationReadinessService } from './migration.readiness';
import { CivicaAuthorityService } from './civica-authority.service';
import { CivicaAuthorityController } from './civica-authority.controller';
import { FinanceModule } from '../finance/finance.module';

/**
 * The migration module. JobService and JobRegistry come from JobsModule, which
 * is @Global — the batch worker registers its queue handler on init exactly as
 * email, notifications and privacy erasure do, so a council data load is drained
 * by the same worker, retried by the same backoff and reaped by the same sweep.
 */
@Module({
  /* ModulesService arrives from the @Global ModulesHostModule, so this module
     imports only FinanceModule and stays out of the cycle ConfigModule's own
     comment is watching for. The wizard needs it to know which modules a council
     has switched off, so that it neither offers a step for one nor lets a load
     into it. See the `module` field on LoaderDefinition. */
  imports: [FinanceModule],
  providers: [MigrationService, MigrationBatchService, MigrationLoaders, MigrationReadinessService, CivicaAuthorityService],
  controllers: [MigrationController, CivicaAuthorityController],
  exports: [MigrationService, MigrationBatchService, MigrationLoaders, MigrationReadinessService],
})
export class MigrationModule {}
