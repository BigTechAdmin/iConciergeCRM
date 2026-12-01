import { Module } from '@nestjs/common';
import { CertificatesService } from './certificates.service';
import { CertificatesController } from './certificates.controller';
import { EmailModule } from '../email/email.module';
import { MessagingModule } from '../messaging/messaging.module';
import { FinanceModule } from '../finance/finance.module';

/* MessagingModule so a council can write the covering note. The document
 * itself is still rendered here and attached. */
@Module({ imports: [EmailModule, FinanceModule, MessagingModule], providers: [CertificatesService], controllers: [CertificatesController], exports: [CertificatesService] })
export class CertificatesModule {}
