import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PropertyOpsService } from './property-ops.service';

/** Subdivision & consolidation operations. */
import { PermModule } from '../auth/auth.decorators';

@PermModule('property')
@Controller('api/property-ops')
export class PropertyOpsController {
  constructor(private readonly ops: PropertyOpsService) {}

  @Post('subdivide/torrens')
  torrens(@Council() council: string, @ActingUser() user: string | null, @Body() dto: any) {
    return this.ops.subdivideTorrens(council, user || null, dto);
  }

  @Post('subdivide/strata')
  strata(@Council() council: string, @ActingUser() user: string | null, @Body() dto: any) {
    return this.ops.subdivideStrata(council, user || null, dto);
  }

  @Post('subdivide/company')
  company(@Council() council: string, @ActingUser() user: string | null, @Body() dto: any) {
    return this.ops.subdivideCompany(council, user || null, dto);
  }

  @Post('subdivide/part-strata')
  partStrata(@Council() council: string, @ActingUser() user: string | null, @Body() dto: any) {
    return this.ops.subdividePartStrata(council, user || null, dto);
  }

  @Post('consolidate')
  consolidate(@Council() council: string, @ActingUser() user: string | null, @Body() dto: any) {
    return this.ops.consolidate(council, user || null, dto);
  }

  @Get('lineage/:parcelId')
  lineage(@Council() council: string, @Param('parcelId') parcelId: string) {
    return this.ops.lineage(council, parcelId);
  }

  // --- rates assessments for subdivided parcels ---
  @Post('create-assessments')
  createAssessments(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.ops.createAssessmentsForProperties(c, u || null, b);
  }

  // --- parcel maintenance ---
  @Get('parcels/search')
  searchParcels(@Council() c: string, @Query('q') q?: string) { return this.ops.searchParcels(c, q || ''); }
  @Delete('parcels/:id')
  deleteParcel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.ops.deleteParcel(c, u || null, id); }

  // --- subdivision / consolidation proposals ---
  @Get('proposals')
  listProposals(@Council() c: string, @Query('q') q?: string) { return this.ops.listProposals(c, q); }
  /* How many proposals the same search really matches. The register above returns
     the newest 500 and the grid filtered THOSE in the browser, so a proposal older
     than the last five hundred could not be found from the screen at all — on a
     register that is permanent and consulted years later, because a proposal is the
     paper trail for how one parcel became several. Separate endpoint, called once
     per screen open; see common/register-cap.ts.
     DECLARED BEFORE 'proposals/:id', which would otherwise take "count" for a
     proposal id and answer with a 404 about a proposal nobody asked for. */
  @Get('proposals/count')
  proposalsCount(@Council() c: string, @Query('q') q?: string) { return this.ops.proposalsCount(c, q); }
  @Get('proposals/:id')
  getProposal(@Council() c: string, @Param('id') id: string) { return this.ops.getProposal(c, id); }
  @Post('proposals')
  saveProposal(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.ops.saveProposal(c, u || null, b); }
  @Delete('proposals/:id')
  deleteProposal(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.ops.deleteProposal(c, u || null, id); }
  @Post('proposals/:id/execute')
  executeProposal(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.ops.executeProposal(c, u || null, id, b || {}); }
}
