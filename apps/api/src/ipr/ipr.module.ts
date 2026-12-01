import { Module } from '@nestjs/common';
import { IprService } from './ipr.service';
import { IprController } from './ipr.controller';

@Module({ providers: [IprService], controllers: [IprController] })
export class IprModule {}
