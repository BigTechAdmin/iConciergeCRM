import { Global, Module } from '@nestjs/common';
import { BrandService } from './brand.service';
import { LetterheadService } from './letterhead.service';
import { BrandController } from './brand.controller';

/**
 * Global for the same reason JobsModule is: everything that PRINTS needs it.
 *
 * Rate notices, s10.7 certificates, contributions statements, remittance
 * advices, debtor statements, financial reports, document templates, knowledge
 * articles and every automated email all render server-side HTML, and every one
 * of them has to carry the council's colour. That is nine feature modules plus
 * the four email senders — threading one import through thirteen module files to
 * share a single cached row would be noise, and the next renderer somebody adds
 * would quietly go back to a hex literal rather than edit its module.
 */
@Global()
@Module({
  controllers: [BrandController],
  providers: [BrandService, LetterheadService],
  exports: [BrandService, LetterheadService],
})
export class BrandModule {}
