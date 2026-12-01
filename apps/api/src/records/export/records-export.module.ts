import { Module } from '@nestjs/common';
import { RecordsExportService } from './records-export.service';
import { RecordsExportController } from './records-export.controller';

/**
 * The EDRMS on-ramp: a folder of decrypted files under a human tree plus an
 * index CSV carrying the records metadata. Dataset 18 read exactly this shape;
 * this writes it. Same schema, opposite direction.
 *
 * Nothing is imported here. TenantService, JobService and JobRegistry come from
 * @Global modules (DatabaseModule, JobsModule) and AttachmentStorageService from
 * the @Global StorageModule — so the export registers its queue handler on init
 * exactly as the migration batch, email and privacy erasure do, and is drained
 * by the same worker, retried by the same backoff and reaped by the same sweep.
 */
@Module({
  imports: [],
  controllers: [RecordsExportController],
  providers: [RecordsExportService],
  exports: [RecordsExportService],
})
export class RecordsExportModule {}
