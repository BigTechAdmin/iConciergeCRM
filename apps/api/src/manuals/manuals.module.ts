import { Module } from '@nestjs/common';
import { ManualsService } from './manuals.service';
import { ManualsController } from './manuals.controller';

/** User manuals and FAQs, served from docs/manuals. */
@Module({ providers: [ManualsService], controllers: [ManualsController] })
export class ManualsModule {}
