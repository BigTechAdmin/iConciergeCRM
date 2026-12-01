import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { WorkersCompService } from './workers-comp.service';
import { WorkersCompController } from './workers-comp.controller';

@Module({ imports: [ArModule], controllers: [WorkersCompController], providers: [WorkersCompService], exports: [WorkersCompService] })
export class WorkersCompModule {}
