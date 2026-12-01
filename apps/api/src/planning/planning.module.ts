import { Module } from '@nestjs/common';
import { PlanningService } from './planning.service';
import { PlanningController } from './planning.controller';
import { FinanceModule } from '../finance/finance.module';
import { CorrespondenceService } from '../correspondence/correspondence.service';
import { DisposalModule } from '../disposal/disposal.module';
import { PaymentsModule } from '../payments/payments.module';

/**
 * CorrespondenceService is a PROVIDER here rather than a module of its own on
 * purpose. It has no controller — nothing calls it over HTTP, and nothing
 * should: a document asserting that a letter was sent must only ever be minted
 * by the code path that recorded the send. Everything it needs (the tenant
 * connection, the brand, the attachment store, records metadata) is already
 * global, so declaring it beside the one feature that sends statutory
 * correspondence keeps the wiring where a reader will look for it. The day a
 * second module sends correspondence, it lists the same provider.
 */
@Module({
  /* DisposalModule for OutcomeSentencingService: determining, withdrawing or
   * lapsing an application re-sentences its whole file, because FA450 classes
   * development applications by what happened to them. The dependency points ONE
   * way — disposal knows nothing about planning, and reaches a register only
   * through the fact vocabulary in disposal/outcome-facts.ts — so there is no
   * cycle. DisposalModule imports MigrationModule, which imports FinanceModule
   * and nothing else. */
  /* PaymentsModule for the card and the refund: a planning fee is receipted
     through the same gateway and the same reversing journal as every other
     payment in the product. */
  imports: [FinanceModule, DisposalModule, PaymentsModule],
  providers: [PlanningService, CorrespondenceService],
  controllers: [PlanningController],
  /* Exported because the resident portal reads an applicant's own application
     through it. The portal calls the SAME methods the officer's screen calls,
     so a resident and an officer can never be shown different money. */
  exports: [PlanningService],
})
export class PlanningModule {}
