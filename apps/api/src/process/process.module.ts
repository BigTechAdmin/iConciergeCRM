import { Module } from '@nestjs/common';
import { ProcessController } from './process.controller';
import { ProcessService } from './process.service';
import { ProcessAnalysisService } from './process.analysis.service';
import { ProcessRunService } from './process.run.service';
import { ProcessAiService } from './process.ai.service';
import { ProcessExportService } from './process.export.service';

/**
 * Process mapping.
 *
 * WHAT IT IMPORTS: nothing.
 *
 * That is worth saying out loud rather than leaving as an absence. This module
 * reads three things that belong to other parts of the product, and reads all
 * three straight out of the database rather than through their services:
 *
 *   disposal.classification   the business classification scheme
 *   property.position         the org chart and its delegations
 *   property.org_unit         the structure
 *
 * The reason is direction. DisposalModule and the people modules must never
 * have to know that process mapping exists, and importing them here would be
 * the first step towards one of them importing back. Everything this module
 * reads is reference data whose shape is fixed by a migration, and it is read
 * with plain SQL in the services, where the join is visible.
 *
 * The traffic that goes the other way is a single query, `for-entity`, which
 * any module can call to ask which published process governs a record in its
 * register. It is a URL rather than an injected service for exactly the same
 * reason: a module that wants to show its officer the procedure should not have
 * to take a compile-time dependency on this one.
 *
 * BrandService and the job queue arrive without an import, because BrandModule
 * and JobsModule are @Global. So does AiService, which is why the AI features
 * added no import either: a language-model call is a cross-cutting capability,
 * and this module borrowing one from SrService would have been exactly the
 * direction this comment argues against.
 */
@Module({
  controllers: [ProcessController],
  providers: [ProcessService, ProcessAnalysisService, ProcessRunService, ProcessAiService, ProcessExportService],
  exports: [ProcessAnalysisService],
})
export class ProcessModule {}
