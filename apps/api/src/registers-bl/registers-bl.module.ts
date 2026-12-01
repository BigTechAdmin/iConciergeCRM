import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { RegistersBlService } from './registers-bl.service';
import { BusinessNamesController, LiquorLicencesController } from './registers-bl.controller';

@Module({ imports: [ArModule], controllers: [BusinessNamesController, LiquorLicencesController], providers: [RegistersBlService], exports: [RegistersBlService] })
export class RegistersBlModule {}
