import { Global, Module } from '@nestjs/common';
import { AttachmentStorageService } from './attachment-storage.service';
import { AttachmentRelocationService } from './attachment-relocation.service';
import { AttachmentConsistencyService } from './attachment-consistency.service';
import { AttachmentStorageController } from './attachment-storage.controller';
import { SecuritySettingsService } from './security-settings.service';
import { MalwareScanService } from './malware-scan.service';

/**
 * Global for the same reason JobsModule is: several unrelated feature modules
 * store files, and threading one import through all of them adds noise without
 * adding clarity.
 *
 * It lives in its own file rather than at the foot of attachment-storage.service.ts,
 * where it used to. The relocation and consistency services both depend on the
 * storage service, so declaring the module beside it made the service file import
 * two files that import it back — a cycle Node resolves by handing Nest an
 * `undefined` constructor parameter type, which surfaces as "Nest can't resolve
 * dependencies" at boot and says nothing about why.
 *
 * Both new services are EXPORTED rather than kept private, because two things
 * outside this folder need them: the watchdog (an unreachable store, and files
 * that have gone missing, are health) and the administration screen.
 */
@Global()
@Module({
  providers: [AttachmentStorageService, AttachmentRelocationService, AttachmentConsistencyService, SecuritySettingsService, MalwareScanService],
  controllers: [AttachmentStorageController],
  exports: [AttachmentStorageService, AttachmentRelocationService, AttachmentConsistencyService, SecuritySettingsService, MalwareScanService],
})
export class StorageModule {}
