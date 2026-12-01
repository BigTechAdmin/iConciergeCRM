import { Module } from '@nestjs/common';
import { ImportsService } from './imports.service';
import { ImportsController } from './imports.controller';
import { EntityWriterService } from '../write/entity-writer.service';

@Module({ providers: [ImportsService, EntityWriterService], controllers: [ImportsController] })
export class ImportsModule {}
