import { Module } from '@nestjs/common';
import { LettersService } from './letters.service';
import { LettersController } from './letters.controller';
import { EmailModule } from '../email/email.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { SigningModule } from '../signing/signing.module';

@Module({
  imports: [EmailModule, AttachmentsModule, SigningModule],
  providers: [LettersService],
  controllers: [LettersController],
  exports: [LettersService],
})
export class LettersModule {}
