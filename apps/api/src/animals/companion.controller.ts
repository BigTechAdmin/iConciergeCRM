import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { CompanionAnimalsService } from './companion.service';

/**
 * Companion animals. Gated `@PermModule('animals')`, its own module switch,
 * because a council that contracts its ranger service out still runs the
 * register and the Act still makes it the council's register.
 *
 * =============================================================================
 * THE LADDER PLUS THREE, AND EACH OF THE THREE IS A DELEGATION
 * =============================================================================
 *   animals.view / .edit / .delete   DERIVED from @PermModule for every route
 *                                    that is an ordinary read or write: the
 *                                    register, registering an animal, renewing
 *                                    a permit, recording an incident.
 *
 *   animals.declare    Serve a notice of intention, make a declaration, record
 *                      the controls, revoke one, record an appeal. A dangerous
 *                      dog declaration is a statutory decision with an appeal
 *                      to the Local Court attached and it is delegated by name.
 *
 *   animals.impound    Seize an animal, identify it, release it, and decide its
 *                      outcome. The outcome includes destroying it, which is
 *                      why this is not `.edit`.
 *
 *   animals.config     The settings, including the holding periods the Act sets
 *                      a floor under.
 *
 * The person who registers a dog at a counter holds view and edit and can do
 * the whole day's work without any of the three.
 */
@Controller('api/companion-animals')
@PermModule('animals')
export class CompanionAnimalsController {
  constructor(private readonly svc: CompanionAnimalsService) {}

  // ---- The register -------------------------------------------------------
  @Get()
  list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q); }

  @Get('summary')
  summary(@Council() c: string) { return this.svc.summary(c); }

  @Get('categories')
  categories(@Council() c: string) { return this.svc.categories(c); }

  @Get('settings')
  settings(@Council() c: string) { return this.svc.settings(c); }

  @Put('settings') @RequirePermission('animals.config')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSettings(c, u, b);
  }

  /** The figures the Act's annual return is built from. Prepared, never lodged. */
  @Get('annual-return')
  annualReturn(@Council() c: string, @Query('year') year?: string) { return this.svc.annualReturn(c, year); }

  /** ML-04: what is still to be lodged with the Pet Registry, as a file it can import. */
  @Get('registry-file') @RequirePermission('animals.view')
  registryFile(@Council() c: string) { return this.svc.registryFile(c); }

  // ---- Declarations, incidents and the pound, as their own registers ------
  // Declared BEFORE `:id`, or `/declarations` would be read as an animal id.
  @Get('history') @RequirePermission('animals.view')
  history(@Council() c: string, @Query() q: any) { return this.svc.history(c, q || {}); }

  @Get('declarations') @RequirePermission('animals.view')
  declarations(@Council() c: string, @Query() q: any) { return this.svc.listDeclarations(c, q); }

  @Get('incidents')
  incidents(@Council() c: string, @Query() q: any) { return this.svc.listIncidents(c, q); }

  @Post('incidents')
  saveIncident(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.saveIncident(c, u, me?.displayName || me?.username || null, b);
  }

  @Post('incidents/:id/close')
  closeIncident(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.closeIncident(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post('incidents/:id/olg-report')
  olgReport(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.recordOlgReport(c, u, id, b);
  }

  @Get('impounds') @RequirePermission('animals.view')
  impounds(@Council() c: string, @Query() q: any) { return this.svc.listImpounds(c, q); }

  /* SEIZING AN ANIMAL IS `impound`, not `edit`. An officer who keeps the
     register up to date is not thereby authorised to take somebody's dog. */
  @Post('impounds') @RequirePermission('animals.impound')
  impound(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.impound(c, u, me?.displayName || me?.username || null, b);
  }

  @Post('impounds/:id/identify') @RequirePermission('animals.impound')
  identifyImpounded(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.identifyImpounded(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post('impounds/:id/notify') @RequirePermission('animals.impound')
  notifyOwner(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.notifyOwner(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Get('impounds/:id/reclaim-quote') @RequirePermission('animals.view')
  reclaimQuote(@Council() c: string, @Param('id') id: string) { return this.svc.reclaimQuote(c, id); }

  @Post('impounds/:id/reclaim') @RequirePermission('animals.impound')
  reclaim(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.reclaim(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post('impounds/:id/outcome') @RequirePermission('animals.impound')
  closeImpound(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.closeImpound(c, u, me?.displayName || me?.username || null, id, b);
  }

  // ---- Renewals and the register the council does not run ----------------
  @Get('renewals-due')
  renewalsDue(@Council() c: string) { return this.svc.renewalsDue(c); }

  @Post('car-lodgement')
  carLodgement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.recordCarLodgement(c, u, me?.displayName || me?.username || null, b);
  }

  // ---- Registration ------------------------------------------------------
  /** What registering this animal under this category would cost, this year. */
  @Get('quote')
  quote(@Council() c: string, @Query() q: any) { return this.svc.quote(c, q.animalId, q.categoryCode, { concession: q.concession || null, exemptionReference: q.exemptionReference || null, startsOn: q.startsOn || null }); }

  @Post('registrations/:registrationId/renew')
  renewPermit(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('registrationId') id: string, @Body() b: any) {
    return this.svc.renewPermit(c, u, me?.displayName || me?.username || null, id, b);
  }

  // ---- Declaring a dog ---------------------------------------------------
  @Post('declarations/:id/objection') @RequirePermission('animals.declare')
  recordObjection(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.recordObjection(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post('declarations/:id/declare') @RequirePermission('animals.declare')
  declare(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.declare(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post('declarations/:id/controls') @RequirePermission('animals.declare')
  recordControls(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.recordControls(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post('declarations/:id/revoke') @RequirePermission('animals.declare')
  revoke(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.revoke(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post('declarations/:id/appeal') @RequirePermission('animals.declare')
  recordAppeal(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.recordAppeal(c, u, me?.displayName || me?.username || null, id, b);
  }

  // ---- One animal --------------------------------------------------------
  @Get(':id')
  get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }

  @Post()
  save(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.save(c, u, me?.displayName || me?.username || null, b);
  }

  @Put(':id')
  amend(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.save(c, u, me?.displayName || me?.username || null, { ...b, id });
  }

  @Post(':id/register')
  register(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.register(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post(':id/transfer')
  transfer(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.transfer(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post(':id/deceased')
  deceased(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.recordDeceased(c, u, me?.displayName || me?.username || null, id, b);
  }

  /* SERVING A NOTICE OF INTENTION is where a declaration starts, so it hangs
     off the animal rather than off a declaration that does not exist yet. */
  @Post(':id/intention') @RequirePermission('animals.declare')
  serveIntention(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.serveIntention(c, u, me?.displayName || me?.username || null, id, b);
  }
}
