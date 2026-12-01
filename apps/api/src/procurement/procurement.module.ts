import { Module } from '@nestjs/common';
import { ProcurementService } from './procurement.service';
import { ProcurementController } from './procurement.controller';
import { FinanceModule } from '../finance/finance.module';
import { ApModule } from '../ap/ap.module';
/* JobCostingModule for the job budget check before a purchase order is approved
 * (F219). JobCostingModule imports Finance and Ar, neither of which imports
 * procurement, so this cannot create a cycle. */
import { JobCostingModule } from '../jobcosting/jobcosting.module';
/* OrgModule for who may approve a purchase (the organisation chart). It imports
 * only EmailModule, so this cannot create a cycle. */
import { OrgModule } from '../org/org.module';
import { ContractsModule } from '../contracts/contracts.module';
import { EmailModule } from '../email/email.module';
import { ProcurementLifecycleService } from './procurement-lifecycle.service';
import { PoDocumentsService } from './po-documents.service';
import { AttachmentsModule } from '../attachments/attachments.module';
import { EdrmsModule } from '../edrms/edrms.module';
import { DocumentLinksService } from './document-links.service';

@Module({ imports: [FinanceModule, ApModule, JobCostingModule, OrgModule, ContractsModule, EmailModule, AttachmentsModule, EdrmsModule], providers: [ProcurementService, ProcurementLifecycleService, PoDocumentsService, DocumentLinksService], controllers: [ProcurementController] })
export class ProcurementModule {}
