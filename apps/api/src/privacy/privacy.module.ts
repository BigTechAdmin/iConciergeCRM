import { PrivacyNoticeService } from './privacy-notice.service';
import { PrivacyNoticeController } from './privacy-notice.controller';
import { Module } from '@nestjs/common';
import { PrivacyService } from './privacy.service';
import { PrivacyController } from './privacy.controller';
import { BreachService } from './breach.service';
import { BreachController } from './breach.controller';
import { StorageModule } from '../storage/storage.module';

/**
 * The erasure module.
 *
 * StorageModule because an erasure has to destroy FILES as well as rows — a
 * photo the resident uploaded to a service request can show their house, their
 * car or their face, and deleting the database row while leaving the object in
 * the store would be the kind of erasure that looks complete and is not.
 *
 * JobService and JobRegistry come from JobsModule, which is @Global — an erasure
 * is background work (see the note on runErasure).
 */
@Module({
  imports: [StorageModule],
  providers: [PrivacyService, BreachService, PrivacyNoticeService],
  controllers: [PrivacyNoticeController, PrivacyController, BreachController],
  exports: [PrivacyService, PrivacyNoticeService],
})
export class PrivacyModule {}
