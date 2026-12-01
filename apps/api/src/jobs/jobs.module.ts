import { Global, Module } from '@nestjs/common';
import { JobService } from './job.service';
import { JobRegistry } from './job.registry';
import { JobWorkerService } from './job.worker';
import { MaintenanceService } from './maintenance.service';
import { CacheService } from '../common/cache.service';
import { MetricsService } from '../common/metrics.service';

/**
 * Global because three unrelated things need it: any feature module may enqueue
 * work, the health/metrics endpoints report on it, and the maintenance sweep is
 * a singleton for the whole process. Making it global avoids threading the same
 * import through fifty feature modules.
 *
 * CacheService and MetricsService live here too rather than in their own module —
 * they have the same "one instance, everyone uses it" shape, and a separate
 * module per cross-cutting service adds files without adding clarity.
 */
@Global()
@Module({
  providers: [JobService, JobRegistry, JobWorkerService, MaintenanceService, CacheService, MetricsService],
  exports: [JobService, JobRegistry, JobWorkerService, MaintenanceService, CacheService, MetricsService],
})
export class JobsModule {}
