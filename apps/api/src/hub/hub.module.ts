import { ApModule } from '../ap/ap.module';
import { FinanceModule } from '../finance/finance.module';
import { Module } from '@nestjs/common';
import { HubService } from './hub.service';
import { TrustService } from './trust.service';
import { HubController, NarController, RatingReviewController, TrustController } from './hub.controller';

/** The property as the hub, the one name and address register, rating reviews and the trust register (M04). */
@Module({ imports: [ApModule, FinanceModule], providers: [HubService, TrustService], controllers: [HubController, NarController, RatingReviewController, TrustController], exports: [HubService, TrustService] })
export class HubModule {}
