import { Global, Module } from '@nestjs/common';
import { RecordViewsService } from './record-views.service';
import { PrivacyRecordViewsController, RecordViewsController } from './record-views.controller';

/** Global, because every module that opens a sensitive record logs the view. */
@Global()
@Module({
  providers: [RecordViewsService],
  controllers: [RecordViewsController, PrivacyRecordViewsController],
  exports: [RecordViewsService],
})
export class RecordViewsModule {}
