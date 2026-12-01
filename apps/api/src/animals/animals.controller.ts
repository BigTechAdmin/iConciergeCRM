import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { AnimalsService } from './animals.service';

// The dangerous-dog register is a property-linked feature, so it shares the
// property permission module: property.view to look, property.edit to change.
@PermModule('property')
@Controller('api/animals')
export class AnimalsController {
  constructor(private readonly svc: AnimalsService) {}

  @Get('dogs') dogs(@Council() c: string, @Query('propertyId') propertyId: string) { return this.svc.listDogs(c, propertyId); }
  @Get('dogs/count') count(@Council() c: string, @Query('propertyId') propertyId: string) { return this.svc.countForProperty(c, propertyId); }
  @Get('dogs/:id') dog(@Council() c: string, @Param('id') id: string) { return this.svc.getDog(c, id); }
  @Post('dogs') saveDog(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveDog(c, u || null, b); }
  @Post('dogs/:id/delete') deleteDog(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteDog(c, u || null, id); }
}
