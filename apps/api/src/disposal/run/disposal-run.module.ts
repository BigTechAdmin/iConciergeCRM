import { Module } from '@nestjs/common';
import { HoldService } from './hold.service';
import { DisposalDueService } from './disposal-due.service';
import { DisposalRunService } from './disposal-run.service';
import { DisposalErasureService } from './disposal-erasure.service';
import { DisposalRunController } from './disposal-run.controller';

/**
 * Holds, disposal runs and the disposal register — the half of sentencing and
 * disposal that actually destroys things.
 *
 * A module of its own rather than providers added to DisposalModule, because the
 * two halves were built at the same time by different hands and a shared file is
 * a shared edit. Register it in app.module.ts alongside DisposalModule.
 *
 * No `imports`: TenantService, JobService, JobRegistry and
 * AttachmentStorageService all come from @Global() modules (DatabaseModule,
 * JobsModule, StorageModule), the same way every other feature module gets them.
 */
@Module({
  controllers: [DisposalRunController],
  providers: [HoldService, DisposalDueService, DisposalRunService, DisposalErasureService],
  exports: [HoldService, DisposalDueService, DisposalRunService, DisposalErasureService],
})
export class DisposalRunModule {}
