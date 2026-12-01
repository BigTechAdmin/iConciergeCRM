import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { PermitsModule } from '../permits/permits.module';
import { HubModule } from '../hub/hub.module';
import { PermitReviewsService } from './permit-reviews.service';
import { PermitReviewsController, BondClaimsController } from './permit-reviews.controller';

@Module({ imports: [ArModule, PermitsModule, HubModule], controllers: [PermitReviewsController, BondClaimsController], providers: [PermitReviewsService], exports: [PermitReviewsService] })
export class PermitReviewsModule {}
