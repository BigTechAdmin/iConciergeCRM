import { Global, Module } from '@nestjs/common';
import { AiService } from './ai.service';
import { AiGovernanceService } from './ai-governance.service';
import { AiGovernanceController } from './ai-governance.controller';

/**
 * @Global, like BrandModule, and for the same reason: a language-model call is
 * a cross-cutting capability rather than a dependency of one feature. Service
 * requests, the knowledge base and process mapping all want one, and none of
 * them should have to import another feature's module to get it - which is how
 * the knowledge base ended up writing its own instead.
 */
@Global()
@Module({ providers: [AiService, AiGovernanceService], controllers: [AiGovernanceController], exports: [AiService] })
export class AiModule {}
