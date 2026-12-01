import { Module } from '@nestjs/common';
import { AuspostService } from './auspost.service';
import { AuspostController } from './auspost.controller';

@Module({ providers: [AuspostService], controllers: [AuspostController] })
export class AuspostModule {}
