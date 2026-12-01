import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { ParkingService } from './parking.service';
import { ParkingPermitService } from './parking-permit.service';
import { IdentityRegistry } from './identity.registry';
import { ParkingIdentityService } from './identity.service';

/**
 * Parking permits. Gated `@PermModule('parking')`: its OWN module, and its own
 * switch, because a council staffs and buys a parking scheme separately from
 * the register of food premises approvals beside it. The module catalogue
 * records that parking NEEDS permits, because a parking permit is a permit and
 * uses the permit number, the lifecycle and the fee ledger rather than carrying
 * copies of them — but a council can run permits without running parking, and
 * that is the common case.
 *
 * =============================================================================
 * THE THREE TIERS IN HERE, AND WHY THEY ARE NOT ALL THE SAME
 * =============================================================================
 *   CONFIGURATION — the areas, the street mappings, the parking rules on a
 *   type, the entitlement overrides and the fee tiers. `admin.config`, exactly
 *   as the permit catalogue beside it, and for the same reason: these are the
 *   schema other people's permits are created FROM. An officer who may issue
 *   permits all day must not be able to change what a second permit costs or
 *   which streets are in a zone.
 *
 *   CASEWORK — assessing, applying on somebody's behalf, checking documents,
 *   issuing, changing a vehicle, suspending, cancelling. The derived write
 *   rule, so `parking.edit`. This is the job.
 *
 *   THE PLATE CHECK — its own permission, `parking.enforce`, and that is the
 *   one deliberate addition. A parking officer at the kerb needs the lookup and
 *   nothing else in this module: not the register, not the applications, not a
 *   resident's documents. Giving them `parking.view` to get a plate check would
 *   hand them every parking application in the council, including the carer
 *   permits with a health provider's letter attached. So the check is its own
 *   permission and a ranger's role is that permission alone.
 */
@PermModule('parking')
@Controller('api/parking')
export class ParkingController {
  constructor(
    private readonly cfg: ParkingService,
    private readonly svc: ParkingPermitService,
    private readonly identity: IdentityRegistry,
    private readonly identitySvc: ParkingIdentityService,
  ) {}

  // ---- IDENTITY CHECKS ----------------------------------------------------
  /* The council's arrangement with an identity provider. `admin.config` to
     change, like the payment gateways, and for a stronger version of the same
     reason: these settings decide whether somebody gets a permit without an
     officer reading anything, and the credential can ask an issuing authority
     about a named person. */
  @Get('identity/settings') @RequirePermission('admin.config')
  identitySettings(@Council() c: string) { return this.identity.settings(c); }
  @Post('identity/settings') @RequirePermission('admin.config')
  saveIdentity(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.identity.save(c, u || null, b || {});
  }
  /* The checks against one customer, for the officer assessing their
     application. Ordinary casework, so the module's own read permission. */
  @Get('identity/checks') identityChecks(@Council() c: string, @Query('customerId') customerId: string) {
    return this.identitySvc.history(c, customerId);
  }
  /* An officer running one at the counter, for somebody who is not using the
     app. The same method the resident's own route calls. */
  @Post('identity/check') identityCheck(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.identitySvc.check(c, u || null, b || {});
  }

  // ---- THE PLATE CHECK, declared first because it is the one an officer in
  // the street uses and the one with its own permission ----------------------
  /**
   * A POST that reads, deliberately: a plate is personal-ish data about a
   * vehicle and putting it in a URL writes it into every proxy log between the
   * handheld and the server. It also writes a check row, so it is not a read in
   * the honest sense either.
   */
  @Post('check') @RequirePermission('parking.enforce')
  check(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.checkPlate(c, u || null, b || {});
  }
  /* ---- THE OTHER CHECK: THE NUMBER PRINTED ON THE PERMIT ---------------
     `parking.enforce`, the same permission as the plate check and for the same
     reason: it is the officer at the kerb, not the register. The plate lookup
     is the one to use, because it needs nothing from the driver. This is for
     the case the plate lookup cannot serve: a resident holding up a permit
     where there is no signal, or at a counter. It answers in one sentence and
     names nobody, so a number read off a windscreen cannot become a way of
     finding out who lives where. */
  @Post('check-code') @RequirePermission('parking.enforce')
  checkCode(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.checkCode(c, u || null, b || {});
  }
  /* The areas, for the officer's handheld to say where they are. The same
     permission as the check, because an officer who can check a plate has to be
     able to name the area they are standing in or the answer is weaker. */
  @Get('check/areas') @RequirePermission('parking.enforce')
  checkAreas(@Council() c: string) { return this.cfg.listAreas(c, { activeOnly: true }); }
  /* The history of checks. `permits.view` rather than `parking.enforce`: this is
     the register an officer or a manager reads when an infringement is
     contested, and it names which officer checked what, which is a supervision
     question rather than an enforcement one. */
  @Get('checks') checks(@Council() c: string, @Query('plate') plate?: string, @Query('limit') limit?: string) {
    return this.svc.checkHistory(c, { plate, limit: limit ? Number(limit) : undefined });
  }

  // ---- THE STAFF REGISTER -------------------------------------------------
  /* `summary` and `permits` are declared ABOVE `permits/:id` and above every
     other literal under this controller for the reason the referral register
     taught: Nest matches in declaration order, so a literal path below a
     sibling carrying a :param is a route that can never be reached. */
  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }
  @Get('permits') permits(@Council() c: string, @Query() qs: Record<string, string>) {
    /* Taken off the query string as a whole rather than named one decorator at
       a time: the register carries eleven filters now, and a twelfth added to
       the service and forgotten here is a filter box that silently does
       nothing. The service names what it accepts and ignores the rest. */
    return this.svc.searchPermits(c, qs || {});
  }
  @Get('permits/:id') permit(@Council() c: string, @Param('id') id: string) { return this.svc.staffPermit(c, id); }

  /* The expiry notice goes out of the nightly sweep, which is where it belongs:
     nobody should have to remember to send it. This route exists so the sweep is
     not the only way to reach it. A council that has just turned the module on
     mid-year, or one that found its mail queue had been stopped for a fortnight,
     can run the same pass by hand and catch up. It is the one pass either way,
     so a permit already told is not told twice. */
  @Post('expiry-notices') @RequirePermission('parking.edit')
  expiryNotices(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.sendExpiryNotices(c, u || null, { days: b?.days == null ? undefined : Number(b.days) });
  }

  // ---- CONFIGURATION ------------------------------------------------------
  @Get('areas') areas(@Council() c: string, @Query('activeOnly') a?: string) {
    return this.cfg.listAreas(c, { activeOnly: a === 'true' || a === '1' });
  }
  @Post('areas') @RequirePermission('admin.config')
  saveArea(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.cfg.saveArea(c, u || null, b); }
  @Delete('areas/:id') @RequirePermission('admin.config')
  deleteArea(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.cfg.deleteArea(c, u || null, id); }
  @Get('areas/:id/streets') areaStreets(@Council() c: string, @Param('id') id: string) { return this.cfg.areaStreets(c, id); }
  /* The street typeahead the mapping screen picks from. A read of the council's
     own street register at permits.view, like the areas above: an officer who
     can see the scheme can see the streets it is drawn on. */
  @Get('streets') streets(@Council() c: string, @Query('q') q?: string) { return this.cfg.searchStreets(c, q || ''); }
  @Post('area-streets') @RequirePermission('admin.config')
  saveAreaStreet(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.cfg.saveAreaStreet(c, u || null, b); }
  @Delete('area-streets/:id') @RequirePermission('admin.config')
  deleteAreaStreet(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.cfg.deleteAreaStreet(c, u || null, id); }

  @Get('types') types(@Council() c: string) { return this.cfg.listParkingTypes(c); }
  @Post('types') @RequirePermission('admin.config')
  saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.cfg.saveParkingType(c, u || null, b); }
  /* ---- WHICH AREAS A TYPE IS ISSUED FOR --------------------------------
     `admin.config`, with the rest of the schema other people's permits are
     created from. Setting this wrongly does not issue a bad permit; it stops a
     resident being offered a real one, which is the quieter of the two faults
     and the reason it belongs with configuration rather than casework. */
  @Get('types/:id/areas') typeAreas(@Council() c: string, @Param('id') id: string) { return this.cfg.listTypeAreas(c, id); }
  @Post('types/:id/areas') @RequirePermission('admin.config')
  saveTypeAreas(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.cfg.setTypeAreas(c, u || null, id, Array.isArray(b?.areaIds) ? b.areaIds : []);
  }
  @Get('types/:id/entitlements') entitlements(@Council() c: string, @Param('id') id: string) { return this.cfg.listEntitlements(c, id); }
  @Post('entitlements') @RequirePermission('admin.config')
  saveEntitlement(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.cfg.saveEntitlement(c, u || null, b); }
  @Delete('entitlements/:id') @RequirePermission('admin.config')
  deleteEntitlement(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.cfg.deleteEntitlement(c, u || null, id); }
  @Get('types/:id/fees') fees(@Council() c: string, @Param('id') id: string) { return this.cfg.listFees(c, id); }
  /* The book sizes a council sells for a visitor type. Its own route rather
     than a filter on the fees above, because a book option is what a resident
     chooses and a fee tier is what an officer configures. */
  @Get('types/:id/books') books(@Council() c: string, @Param('id') id: string, @Query('concession') con?: string) {
    return this.cfg.listBookOptions(c, id, con === 'true' || con === '1');
  }
  @Post('fees') @RequirePermission('admin.config')
  saveFee(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.cfg.saveFee(c, u || null, b); }
  @Delete('fees/:id') @RequirePermission('admin.config')
  deleteFee(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.cfg.deleteFee(c, u || null, id); }
  @Get('document-kinds') documentKinds(@Council() c: string, @Query('typeId') typeId?: string) {
    return this.svc.listDocumentKinds(c, typeId);
  }

  // ---- CASEWORK -----------------------------------------------------------
  /* Which area a property is in, and the ambiguous case. Read by the staff
     application screen and by the resident's, from the one method, so the two
     cannot come to different conclusions about a street in three zones. */
  @Get('properties/:id/areas') propertyAreas(@Council() c: string, @Param('id') id: string) {
    return this.cfg.areasForProperty(c, id);
  }
  /* The assessment, as a POST for the same reason the check is: it takes the
     applicant, the property, the plate and the declared off-street spaces, and
     none of those belong in a query string. It writes nothing. */
  @Post('assess') assess(@Council() c: string, @Body() b: any) { return this.svc.assess(c, b || {}); }
  @Post('apply') apply(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.apply(c, u || null, b || {}); }

  @Get('verifications') verificationQueue(@Council() c: string) { return this.svc.verificationQueue(c); }
  @Get('verifications/:id') verification(@Council() c: string, @Param('id') id: string) { return this.svc.verificationDetail(c, id); }
  @Post('verifications/:id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.decideVerification(c, u || null, id, b || {});
  }
  @Post('verifications/:id/evidence') addEvidence(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.addEvidence(c, u || null, id, b || {});
  }
  /* RAISING A POSTED CODE RETURNS THE CODE, exactly once, to the officer who is
     about to put it in a letter. It is `admin.config` rather than casework not
     because it is configuration but because it is the one route in this module
     that hands a secret to a person, and a council should decide deliberately
     who can do that. */
  @Post('verifications/:id/post-code') @RequirePermission('admin.config')
  postCode(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.raisePostedCode(c, u || null, id);
  }
  @Post('verifications/:id/post-code/sent') markSent(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.markPostedCodeSent(c, u || null, id);
  }

  @Post('permits/:id/issue') issue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.issue(c, u || null, id, b || {});
  }
  @Post('permits/:id/vehicle') changeVehicle(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.changeVehicle(c, u || null, id, b || {});
  }
  /* Cancelling and amending are both WRITES on a permit, so they derive
     `parking.edit` like the rest of the casework. The service decides what may
     be amended and when; nothing about the window lives here. */
  @Post('permits/:id/cancel') cancelPermit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.cancel(c, u || null, id, b || {});
  }
  @Post('permits/:id/amend') amendPermit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.amend(c, u || null, id, b || {});
  }
  @Post('permits/:id/suspend') suspend(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.suspend(c, u || null, id, b || {});
  }
  @Post('permits/:id/unsuspend') unsuspend(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.unsuspend(c, u || null, id);
  }
  /* ---- REPLACING A LOST PERMIT -----------------------------------------
     The quote is a READ of what it would cost and whether it is allowed, so an
     officer and a resident both see the number before anybody commits to it.
     The replacement itself is casework, so the derived write rule. */
  @Get('permits/:id/replacement') replacementQuote(@Council() c: string, @Param('id') id: string, @Query('reason') reason?: string) {
    return this.svc.replacementQuote(c, id, String(reason || 'lost'));
  }
  @Post('permits/:id/replace') replacePermit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.replace(c, u || null, id, b || {});
  }
  @Get('permits/:id/replacements') permitReplacements(@Council() c: string, @Param('id') id: string) {
    return this.svc.replacements(c, id);
  }
  /* ---- DELETING, WHICH IS NOT CANCELLING -------------------------------
     `admin.config` rather than the derived write rule, deliberately. Cancelling
     is casework and every officer who works these does it; removing a permit
     from the register entirely is not casework, and the service refuses it
     outright on anything that was issued, paid for or checked against. */
  @Delete('permits/:id') @RequirePermission('admin.config')
  deletePermit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Query('reason') reason?: string) {
    return this.svc.deletePermit(c, u || null, id, { reason });
  }
  /* The same permission, and NOT `parking.enforce`: an officer at the kerb
     creates checks all day and cannot remove one, which is the separation that
     makes the register worth anything when an infringement is contested. */
  @Delete('checks/:id') @RequirePermission('admin.config')
  deleteCheck(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Query('reason') reason?: string) {
    return this.svc.deleteCheck(c, u || null, id, { reason });
  }

  // ---- VISITOR PASSES -----------------------------------------------------
  @Get('properties/:id/visitor-passes') visitorBalance(@Council() c: string, @Param('id') id: string) {
    return this.svc.visitorBalance(c, id);
  }
  /* An officer activating a day at the counter, for a resident who does not use
     the app. A scheme that only works for people with a smartphone is not a
     scheme a council can run, so the counter path exists and is recorded as
     such on the row. */
  @Post('visitor-passes') activate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.activateVisitorDay(c, u || null, { ...(b || {}), byResident: false });
  }
  @Post('visitor-passes/:id/cancel') cancelDay(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.cancelVisitorDay(c, u || null, id, null);
  }
}
