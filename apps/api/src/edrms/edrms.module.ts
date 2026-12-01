import { Module } from '@nestjs/common';
import { EdrmsController } from './edrms.controller';
import { EdrmsDropService } from './edrms-drop.service';
import { EdrmsDropWriterService } from './drop-writer.service';
import { EdrmsReturnReaderService } from './return-reader.service';
import { EdrmsDropScheduleService } from './drop-schedule.service';
import { CmLiveService } from './cm-live.service';
import { CmController } from './cm.controller';

/**
 * THE HALF OF THE MARKET THAT ALREADY HAS AN EDRMS.
 *
 * `records/export` is the migration — a folder tree and an index somebody loads
 * by hand, once. This is the integration: a document captured in LGERP on
 * Tuesday is a record in the council's Content Manager, Objective or
 * TechnologyOne ECM on Tuesday, and LGERP then STOPS BEHAVING AS THOUGH IT OWNED
 * IT. See db/migrations/0238_edrms_drop_folder.sql for the six rules the whole
 * module exists to make structural.
 *
 * Nothing is imported. TenantService comes from the @Global DatabaseModule,
 * AttachmentStorageService from the @Global StorageModule, and JobService,
 * JobRegistry and MaintenanceService from the @Global JobsModule — so this module
 * is its services and its controller and no wiring that could drift.
 *
 * EdrmsDropScheduleService is what makes the rest of this module true. Everything
 * here is argued on the grounds that the writer runs unattended on a schedule,
 * and until that service existed nothing ran it but two buttons; see its header.
 *
 * Deliberately a module of its own rather than a folder under `records/`: it
 * writes to a council's file share on a schedule and it is the only place
 * custody of a record leaves this product, and both of those deserve a name in
 * the module graph that a person reading app.module.ts will notice.
 */
@Module({
  imports: [],
  controllers: [EdrmsController, CmController],
  providers: [EdrmsDropService, EdrmsDropWriterService, EdrmsReturnReaderService, EdrmsDropScheduleService, CmLiveService],
  exports: [EdrmsDropService, EdrmsDropWriterService, EdrmsReturnReaderService, CmLiveService],
})
export class EdrmsModule {}
