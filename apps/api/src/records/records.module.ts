import { Global, Module } from '@nestjs/common';
import { RecordMetadataService } from './record-metadata.service';
import { RecordBackfillService } from './record-backfill.service';
import { RecordsController } from './records.controller';
import { FileRegistryService } from './file-registry.service';
import { RecordFileService } from './record-file.service';
import { RecordFileController } from './record-file.controller';

/**
 * Records metadata — what an EDRMS accepts, captured for every council whether
 * or not one is configured. See db/migrations/0214_record_metadata.sql for why
 * this is the part that cannot be done retrospectively.
 *
 * GLOBAL, for the same reason StorageModule and JobsModule are: ten write sites
 * across nine unrelated feature modules store files, and every one of them has
 * to be able to describe what it stored. Threading one import through nine
 * modules adds noise without adding clarity — and, worse, would make "wire the
 * new module up" a step somebody can forget, which is exactly the failure the
 * single BLOB_COLUMNS list exists to prevent.
 */
@Global()
@Module({
  providers: [
    RecordMetadataService, RecordBackfillService,
    // THE FILE. What a council loses when it has no EDRMS: the container that
    // holds a development application AND everything raised on it. Both
    // providers are exported because the Records panel (DisposalModule) has to
    // count the same documents this serves — a Documents tab and a Records tab
    // that disagree about how many documents exist is worse than either being
    // wrong alone.
    FileRegistryService, RecordFileService,
  ],
  controllers: [RecordsController, RecordFileController],
  exports: [RecordMetadataService, RecordBackfillService, FileRegistryService, RecordFileService],
})
export class RecordsModule {}
