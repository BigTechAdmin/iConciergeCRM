import { Module } from '@nestjs/common';
import { MenuPrefsService } from './menuprefs.service';
import { MenuPrefsController, MenuLayoutController } from './menuprefs.controller';

@Module({ providers: [MenuPrefsService], controllers: [MenuPrefsController, MenuLayoutController] })
export class MenuPrefsModule {}
