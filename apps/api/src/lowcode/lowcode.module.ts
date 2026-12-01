import { Module } from '@nestjs/common';
import { LowcodeService } from './lowcode.service';
import { FormInsightService } from './form-insight.service';
import { LowcodeController } from './lowcode.controller';
import { LowcodeRuntimeController } from './lowcode.runtime.controller';
import { LowcodeQueryService } from './lowcode.query.service';
import { LowcodeQueryController, LowcodeQueryRuntimeController } from './lowcode.query.controller';
import { LowcodeNavService } from './lowcode.nav.service';
import { LowcodeNavController, LowcodeNavRuntimeController } from './lowcode.nav.controller';

/**
 * The low-code platform module: metadata-driven SCREEN and QUERY/LIST builders
 * (admin, permission-gated) + staff runtimes that render published screens and
 * run published lists in the web app. Exports LowcodeService so the resident
 * portal can render screens in the mobile app.
 */
@Module({
  providers: [LowcodeService, LowcodeQueryService, LowcodeNavService, FormInsightService],
  controllers: [LowcodeController, LowcodeRuntimeController, LowcodeQueryController, LowcodeQueryRuntimeController, LowcodeNavController, LowcodeNavRuntimeController],
  exports: [LowcodeService, LowcodeQueryService, LowcodeNavService, FormInsightService],
})
export class LowcodeModule {}
