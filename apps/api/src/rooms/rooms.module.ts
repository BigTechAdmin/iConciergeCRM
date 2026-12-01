import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { RoomsService } from './rooms.service';
import { RoomsController, MyRoomsController, RoomPanelController } from './rooms.controller';

@Module({ imports: [EmailModule], providers: [RoomsService], controllers: [RoomsController, MyRoomsController, RoomPanelController], exports: [RoomsService] })
export class RoomsModule {}
