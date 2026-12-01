import { Module } from '@nestjs/common';
import { WatchdogService } from './watchdog.service';
import { SystemHealthController } from './system-health.controller';
import { EmailModule } from '../email/email.module';
import { RecoveryService } from './recovery.service';
import { RecoveryController } from './recovery.controller';
import { ExitExportService } from './exit-export.service';
import { AvailabilityService } from './availability.service';
import { ResponseTimesService } from './response-times.service';
import { SecurityController } from './security.controller';
import { BackupNowService, BackupNowController } from './backup-now.service';

/**
 * Monitoring and alerting.
 *
 * It imports EmailModule (the only way an alert leaves the machine) and reaches
 * MaintenanceService through the global JobsModule, where it registers itself as
 * a tick hook. Nothing imports THIS module in return, which is what keeps the
 * dependency arrow pointing one way: ops → email → jobs, never back.
 *
 * Removing this module from app.module.ts would leave the rest of the system
 * exactly as it was; nothing else depends on it.
 */
@Module({
  imports: [EmailModule],
  providers: [WatchdogService, RecoveryService, ExitExportService, AvailabilityService, ResponseTimesService, BackupNowService],
  controllers: [SystemHealthController, RecoveryController, SecurityController, BackupNowController],
  exports: [WatchdogService],
})
export class OpsModule {}
