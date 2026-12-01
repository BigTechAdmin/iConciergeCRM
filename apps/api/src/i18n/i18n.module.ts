import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { I18nService } from './i18n.service';
import { I18nController, I18nAdminController } from './i18n.controller';

@Module({ imports: [AiModule], controllers: [I18nController, I18nAdminController], providers: [I18nService], exports: [I18nService] })
export class I18nModule {}
