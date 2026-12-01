import { Body, Controller, Delete, Get, Param, Post, Patch, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { FeesService } from './fees.service';
import { PermModule } from '../auth/auth.decorators';

@PermModule('finance')
@Controller('api/fees')
export class FeesController {
  constructor(private readonly svc: FeesService) {}

  @Get('financial-years') years(@Council() c: string) { return this.svc.financialYears(c); }
  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }

  // fee modules (maintainable register)
  @Get('modules') modules(@Council() c: string) { return this.svc.listModules(c); }
  @Post('modules') saveModule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveModule(c, u || null, b); }
  @Delete('modules/:id') delModule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteModule(c, u || null, id); }

  // GL number options (for a fee-for-financial-year line)
  @Get('gl-numbers') glNumbers(@Council() c: string) { return this.svc.glNumbers(c); }

  // categories
  @Get('categories') categories(@Council() c: string) { return this.svc.listCategories(c); }
  @Post('categories') saveCategory(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCategory(c, u || null, b); }
  @Delete('categories/:id') delCategory(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteCategory(c, u || null, id); }

  // fees
  @Get('fees') fees(@Council() c: string, @Query() q: any) { return this.svc.listFees(c, q); }
  @Get('fees/:id') fee(@Council() c: string, @Param('id') id: string) { return this.svc.getFee(c, id); }
  @Post('fees') saveFee(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFee(c, u || null, b); }
  @Delete('fees/:id') delFee(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteFee(c, u || null, id); }
  @Post('fees/:id/amount') setAmount(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.setAmount(c, u || null, id, b.financialYearId, Number(b.amount), b.adoptedDate);
  }
  // full "Fee For Financial Year" line (GL code/number, dates, ex/GST/inc, pensioner, bond)
  @Post('fees/:id/schedule') saveScheduleLine(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.saveScheduleLine(c, u || null, id, b);
  }

  // annual roll-forward
  @Post('roll-forward') roll(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.rollForward(c, u || null, b); }

  // charges (foundation for payments / the transactions register)
  @Get('quote') quote(@Council() c: string, @Query('feeId') feeId: string, @Query('quantity') quantity?: string, @Query('financialYearId') fy?: string) {
    return this.svc.quoteFee(c, feeId, Number(quantity) || 1, fy);
  }
  @Get('charges') charges(@Council() c: string, @Query() q: any) { return this.svc.listCharges(c, q); }
  /* How many charges the same filters really match, and what is outstanding
     across all of them. The register above returns 500 and the grid filters
     THOSE in the browser, so a charge number quoted by a customer could not be
     found and the outstanding figure covered only the visible page. Separate
     endpoint, called once per screen open; see common/register-cap.ts. */
  @Get('charges/count') chargesCount(@Council() c: string, @Query() q: any) { return this.svc.chargesCount(c, q); }
  @Post('charges') raise(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.raiseFee(c, u || null, b); }
  @Patch('charges/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancelCharge(c, u || null, id); }

  // composable fee structures (quantity-driven, multi-component charges)
  @Get('structures') structures(@Council() c: string) { return this.svc.listFeeStructures(c); }
  @Get('structures/:id') structure(@Council() c: string, @Param('id') id: string) { return this.svc.getFeeStructure(c, id); }
  @Post('structures') saveStructure(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFeeStructure(c, u || null, b); }
  @Delete('structures/:id') delStructure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteFeeStructure(c, u || null, id); }
  @Post('structures/:id/preview') previewStructure(@Council() c: string, @Param('id') id: string, @Body() b: any) { return this.svc.computeFeeStructure(c, id, b?.drivers || {}, b?.financialYearId); }
}
