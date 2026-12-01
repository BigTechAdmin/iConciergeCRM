import { Global, Module } from '@nestjs/common';
import { ModulesService } from './modules.service';

/**
 * ModulesService, on its own, GLOBAL, and importing nothing.
 *
 * ---- WHY IT IS NOT JUST A PROVIDER IN ConfigModule ANY MORE ---------------
 *
 * It was, and the arrangement held only as long as nothing outside
 * ConfigModule needed it. ConfigModule imports MigrationModule, because
 * `ModuleReadinessService` has to reach the go-live checklist's registry, and
 * the comment on that import said in as many words that MigrationModule
 * "imports only FinanceModule, so there is no cycle back to here".
 *
 * Then the wizard needed to know which modules a council had switched off, so
 * that it neither offers a step for one nor lets a load into it. MigrationModule
 * importing ConfigModule closed exactly the cycle that comment was watching
 * for, and Nest refused to build the application.
 *
 * `forwardRef()` on both sides would have worked and would have left a circular
 * dependency in the graph for the next person to trip over. The honest shape is
 * that "is this module on for this council" is not a config concern that
 * migration happens to want: it is a fact about the council that the
 * authorisation guard, the navigation, the resident app, the wizard and
 * anything added next all need. So it lives in a module of its own, with no
 * imports, which cannot be in a cycle with anything.
 *
 * @Global because the authorisation guard is provided at the application root
 * and injects it on every single staff request. The alternative is every module
 * in the product importing this one to get a service it does not mention.
 */
@Global()
@Module({
  providers: [ModulesService],
  exports: [ModulesService],
})
export class ModulesHostModule {}
