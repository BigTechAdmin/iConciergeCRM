import { Module } from '@nestjs/common';
import { LinklyService } from './linkly.service';
import { EftposController } from './eftpos.controller';

@Module({ providers: [LinklyService], controllers: [EftposController], exports: [LinklyService] })
export class EftposModule {}
