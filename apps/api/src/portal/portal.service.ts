import { htmlToPlainText } from '../common/html-sanitize';
import { Injectable, BadRequestException, UnauthorizedException, ConflictException, NotFoundException, ForbiddenException, Logger, Optional } from '@nestjs/common';
import { LibrariesService } from '../libraries/libraries.service';
import { NoticeProductionService } from '../rates/notice-production.service';
import { hostedFrom } from '../payments/hosted';
import { randomBytes, createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { PortalIdentityService } from './portal-identity.service';
import { SrService } from '../servicerequests/sr.service';
import { ReferralService } from '../servicerequests/referral.service';
import { ParkingService } from '../parking/parking.service';
import { ParkingPermitService } from '../parking/parking-permit.service';
import { ParkingIdentityService } from '../parking/identity.service';
import { LowcodeService } from '../lowcode/lowcode.service';
import { MetadataService } from '../metadata/metadata.service';
import { EntityWriterService } from '../write/entity-writer.service';
import { VenueService } from '../venue/venue.service';
import { VenueExtrasService } from '../venue/venue-extras.service';
import { VenueProgramsService } from '../venue/venue-programs.service';
import { CommunityService } from '../community/community.service';
import { AppointmentsService } from '../appointments/appointments.service';
import { RatesService } from '../rates/rates.service';
import { CustomersService } from '../customers/customers.service';
import { PropertyLinksService } from '../customers/property-links.service';
import { PermitsService, permitWording } from '../permits/permits.service';
import { PlanningService } from '../planning/planning.service';
import { WasteService } from '../waste/waste.service';
import { CollectionService } from '../waste/collection.service';
import { NotificationsService } from '../notifications/notifications.service';
import { APP_BUILD } from '../version';
import { TtlCache } from '../common/ttl-cache';
import { CacheService, CACHE_NS, CACHE_TTL } from '../common/cache.service';
import { AttachmentStorageService, BlobDelivery } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { sealBlob, tryOpenBlob } from '../storage/blob-crypto';
import { makeThumbnail, deviceThumbnail } from '../common/image-thumbnail';
import { readGeotag, withinAustralia } from '../common/image-geotag';
import { passwords } from '../identity/password-store';
import { formatAuPhone, phoneKey } from '../common/phone';
import { GENERIC_TERMS, identityPhrases, OFFENCE_TERMS, saidOffence, settingTerms, sharedSubjectTerms, standaloneTerms, stemKey, verbStems } from '../servicerequests/sr-vocab';
import { residentTicketKey } from '../common/ticket-keys';
import { effectiveModules, placementOf, MODULE_SWITCHES } from '../config/modules.catalogue';
import { InfringementsService } from '../infringements/infringements.service';
import { HealthPremisesService } from '../health/health-premises.service';
import { FireSafetyService } from '../poolfire/firesafety.service';
import { ArService } from '../ar/ar.service';
import { CollectionsService } from '../ar/collections.service';
import { ContributionsService } from '../contributions/contributions.service';
import { GatewayService } from '../payments/gateway.service';
import { PaymentsService } from '../payments/payments.service';
import { onStreetTypesChanged } from '../grid/address-types.service';

const SESSION_HOURS = 24 * 14;   // residents stay signed in on their own device for a fortnight
const MAX_FAILED = 6;
const LOCK_MINUTES = 15;
/* How long a resident has to type the code from their authenticator after the
   password has been accepted. Short, because it is not a session and nothing
   can be done with it but submit one code for one account. */
const MFA_CHALLENGE_MINUTES = 5;
const THROTTLE_MAX = 20;
const THROTTLE_WINDOW_MS = 60_000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The "my requests" list used to inline every request's photo into the response
 * as a base64 data URL, at full stored size. A resident phone photo is commonly
 * 3–5 MB, base64 adds a third again, and a resident with a dozen reports would
 * receive tens of megabytes to render a page of thumbnails — assembled in the
 * API's memory first. Across 100,000 residents that is the single largest
 * response in the system, produced on the most-visited screen.
 *
 * The inlining existed for a real reason, though: on the web build an <Image>
 * cannot send an Authorization header, so a plain URL to the authenticated photo
 * endpoint would not load. The fix keeps both properties — small images are
 * still inlined (so nothing regresses for the common small case), and every
 * request also carries a short-lived signed photo URL that needs no header.
 * Large photos are served through that URL instead of being inlined.
 */
const THUMB_INLINE_MAX_BYTES = Number(process.env.PORTAL_THUMB_INLINE_MAX_BYTES ?? 128 * 1024);
const PHOTO_TICKET_SECONDS = Number(process.env.PORTAL_PHOTO_TICKET_SECONDS ?? 900);

/**
 * How many of a list's rows carry an INLINE thumbnail.
 *
 * The per-image cap above bounds one picture. Nothing bounded the SUM, and the
 * resident list is not paged — it returns up to 500 requests. A stored thumbnail
 * may be 64 KB (the database check constraint on sr_attachment), which is ~87 KB
 * once base64'd into JSON, so a customer with a long history was sent a response
 * measured in tens of megabytes on the app's home screen. That is not a
 * hypothetical customer: an agent, a body corporate or a business ratepayer
 * accumulates hundreds of requests, and measured here a customer with 237 live
 * requests already produced a 1.45 MB response from thumbnails a quarter of the
 * permitted size.
 *
 * A card list draws a handful of rows before anybody scrolls, and every row
 * ALREADY carries `photoUrl` — the signed, header-free link the same code
 * documents as what a card renders when there is no inline thumbnail. So the
 * newest rows (the ones on screen) are inlined and the rest use the link that
 * was always there. `hasPhoto` stays true for every row either way, so nothing
 * downstream can tell the difference except the size of the response.
 */
const THUMB_INLINE_ROWS = Number(process.env.PORTAL_THUMB_INLINE_ROWS ?? 40);

/**
 * One row of the service-request catalogue as the on-device classifier reads it.
 *
 * `isPublic` is here because the classifier now reads the NON-lodgeable types
 * too. It never classifies into one. It reads them so that a resident whose
 * words plainly describe a bee swarm is told that bees are taken another way,
 * rather than being handed the nearest lodgeable type without a word about it.
 * See aiCreateRequest §2b.
 */
interface SrClassifyType {
  id: string;
  code: string;
  name: string;
  synonyms: string | null;
  descr: string | null;
  category: string | null;
  categoryId: string | null;
  isPublic: boolean;
  /** The council's own flag that this kind of request can involve a danger to
   *  people. Read only to decide how urgently the referral below tells a
   *  resident to phone: a dog attack and an asbestos dump cannot wait. */
  isPossibleHazard: boolean;
}

/** One type's standing against the resident's words: what it scored in total,
 *  and how much of that came from words naming the PROBLEM rather than the
 *  place. `hasStrong` is the eligibility test (a name or synonym was hit). */
interface SrScoredType {
  typeId: string;
  typeName: string;
  category: string | null;
  categoryId: string | null;
  isPossibleHazard: boolean;
  score: number;
  problem: number;
  hasStrong: boolean;
  /**
   * THE THREE THINGS A MATCHED WORD CAN BE, kept as words rather than only as
   * the totals above, because two of the decisions below are about WHICH words
   * matched and not about how much they were worth.
   *
   * `subject` is the weight of the identity words that name the THING the
   * request is about ("dog", "bin"), the ones several types share, which
   * `sharedSubjectTerms()` demotes because they cannot choose between those
   * types. It ranks between the problem and the total: naming what a request is
   * about says more than naming where it is.
   *
   * `problemTerms` and `subjectTerms` are those same words, so the referral in
   * §2b can ask whether a type the resident may not lodge was matched on
   * evidence the lodgeable one has no word for, and whether two types are
   * arguing about the same subject. Comparing WORDS across the two rankings is
   * sound where comparing their weights is not: each set has its own IDF base.
   *
   * `namedSomething` is the confidence test: the resident named a problem, or a
   * subject, or wrote out a whole multi-word phrase the catalogue lists. A type
   * matched on nothing but PLACE words has been told where to go and not what to
   * do, and is not an answer. See §2c.
   */
  subject: number;
  problemTerms: string[];
  subjectTerms: string[];
  namedSomething: boolean;
}

/**
 * A photograph the resident app is entitled to see, opened but NOT YET READ.
 *
 * The three methods that produce one — `requestPhoto` (which serves both the
 * service request and the councillor request route), `wasteBookingPhoto` and
 * `noticeboardPhoto` — each finish every ownership and scoping check before they
 * return, and hand the bytes back as a thunk the controller calls afterwards. That
 * shape is the point: there is no line left in any of them between "allowed" and
 * "read", so a later edit cannot slide a read in front of a check. `body()` gives
 * a stream for a photo on the share or in the bucket and a bounded buffer for one
 * in a `bytea` or an encrypted envelope.
 *
 * `byteSize` is what the row recorded at upload. It is carried for the bound, and
 * is deliberately NOT what the response declares as its length — see
 * `common/file-response.ts`.
 */
export interface PortalPhoto {
  contentType: string;
  filename: string;
  byteSize: number;
  body: () => Promise<BlobDelivery>;
}

export interface PortalPrincipal {
  accountId: string;
  customerId: string;
  email: string;
  name: string;
  /**
   * The session row this principal was resolved from, when it came from a bearer
   * token. Used so "change my password" can end every OTHER session without
   * signing the resident out of the device they are using. Absent for a
   * principal established by a signed photo ticket, which has no session.
   */
  sessionId?: string;
  /**
   * Whether this account belongs to an elected member.
   *
   * Councillor Requests are a councillor's channel into the organisation, not a
   * resident service, so authority has to come from the SERVER — the flag a
   * councillor's customer record carries (set by staff in the Customer 360
   * screen), resolved on every request alongside the session. Hiding a menu item
   * in the app is presentation, not access control.
   */
  isCouncillor?: boolean;
  isMayor?: boolean;
}

/**
 * PortalService — the resident-facing self-service layer that the native app /
 * PWA sits on top of. It is a SEPARATE authentication system from staff:
 * residents log in with a `property.portal_account` (bound 1:1 to a customer),
 * never a staff `platform.app_user`. The security invariant of the whole layer
 * is that EVERY read and write is scoped to the signed-in resident's own
 * `customer_id` — a resident can never see or touch another resident's account,
 * properties or service requests. Council scoping (the tenant) is on top of that.
 */
/** Amenity key → display label (mirror of the app's amenity map), so the venue
 *  search can match a Facility Type like "Air conditioning" to the "aircon" key. */
const AMENITY_LABELS: Record<string, string> = {
  kitchen: 'Kitchen', restroom: 'Restroom', tables: 'Tables', chairs: 'Chairs', aircon: 'Air conditioning',
  av: 'Audio Visual', parking: 'Parking', disabled: 'Disabled Access', wifi: 'Wi-Fi', stage: 'Stage',
  heating: 'Heating', kiosk: 'Kiosk',
};

/**
 * The property roles that carry the rates liability, and therefore the only ones
 * that may see a rates account in the app.
 *
 * A tenant or an occupant is a legitimate current link to the property — they
 * book waste collections and report faults against it — but the balance, the
 * ledger, the receipts and a hardship application belong to whoever pays the
 * rates. An agent is included because a managing agent acts for the owner on
 * exactly these matters; a tenant is not, and that is the distinction.
 */
/* The roles that see the rates account. Since 0325 the rule itself lives in the
   view property.resident_property_access, and db/propertylinktest.js fails if
   the two ever disagree. Exported for that comparison. */
export const RATEPAYING_ROLES = ['owner', 'ratepayer', 'agent'];

@Injectable()
export class PortalService {
  private readonly log = new Logger(PortalService.name);
  constructor(
    private readonly tenant: TenantService,
    /* The resident's own identity: proving the address, the optional second
       factor, and the step-up. Its own service because none of it is about
       rates, requests or bookings, and because the sign-in path needs exactly
       two calls into it. */
    private readonly identity: PortalIdentityService,
    private readonly sr: SrService,
    /* The other authorities that own things in this council's area. Injected
       rather than queried here, so the resident projection of an authority —
       which deliberately leaves out the internal notes and the officers'
       lodgement mailbox — exists in exactly one place and the portal cannot grow
       a second, wider version of it by accident. SrModule exports it. */
    private readonly referrals: ReferralService,
    /* Parking permits. Two services because a council SETS UP areas, types and
       fee tiers once and a resident APPLIES every day, and the two are read by
       different people; the portal needs the configuration only to tell a
       resident which area their house is in. ParkingModule exports both. */
    private readonly parking: ParkingService,
    private readonly parkingPermits: ParkingPermitService,
    private readonly parkingIdentity: ParkingIdentityService,
    private readonly lowcode: LowcodeService,
    private readonly meta: MetadataService,
    private readonly writer: EntityWriterService,
    private readonly venue: VenueService,
    private readonly venueExtras: VenueExtrasService,
    private readonly programs: VenueProgramsService,
    private readonly community: CommunityService,
    private readonly appts: AppointmentsService,
    private readonly rates: RatesService,
    /* Notices the supplier produced (M06 WP01.27): the ratepayer reads and opens
       their own, and chooses email or post. */
    private readonly noticeProduction: NoticeProductionService,
    private readonly customers: CustomersService,
    /* The resident's own property links and the rates proof (migration 0325). */
    private readonly propertyLinks: PropertyLinksService,
    private readonly permits: PermitsService,
    private readonly planning: PlanningService,
    private readonly waste: WasteService,
    /* The kerbside calendar. WasteModule exports it; the portal already imports
       that module for bookings, so this costs no new dependency. */
    private readonly collections: CollectionService,
    private readonly storage: AttachmentStorageService,
    private readonly notifications: NotificationsService,
    private readonly cache: CacheService,
    private readonly records: RecordMetadataService,
    /* Penalty notices. The resident READS their own from this service's own
       queries (the projection a recipient is entitled to is narrower than the
       officer's — no officer name, no draft), and PAYS one through the module,
       so the authorisation and the ledger posting are the module's single path
       rather than a second one written here. */
    private readonly infringements: InfringementsService,
    /* The card and the ledger. Every other module in this product that takes a
       resident's card does it through its OWN service; companion animals has no
       card path of its own because a registration is settled by paying its fee
       charge, which is a thing the payments module already does. So the portal
       authorises and posts directly here rather than growing a method on the
       animals service whose only caller would be this one. PaymentsModule
       exports both. */
    private readonly gateway: GatewayService,
    private readonly payments: PaymentsService,
    /* Regulated premises. The proprietor READS their own from this service's own
       queries, because the projection a business is entitled to is narrower than
       the officer's, and ASKS FOR A REVIEW of a score through the module. The
       review goes through the module deliberately: the seven-day window, the
       four grounds, the one-open-review rule and the warning that a review can
       LOWER the rating are the module's, and a second copy of them written here
       would be the copy that drifted. HealthModule exports it. */
    private readonly health: HealthPremisesService,
    /* Fire safety. The owner READS their own building from this service's own
       queries, for the same reason as the premises, and LODGES a statement
       through the module where the council has turned that on. Lodging goes
       through the module deliberately: the window, the supplementary-measure
       rule, the self-signing check and the sentence that the due date does not
       move until the council accepts it are the module's, and a second copy of
       them written here would be the copy that drifted. PoolFireModule exports
       it. The POOLS half needs no service here, because a resident makes no
       write against a pool at all: they read what the council found and what
       the council says is due. */
    private readonly fireSafety: FireSafetyService,
    /* Sundry debtors. The RECEIPT goes through the AR ledger, because a payment
       is a journal and a journal belongs to the ledger; the QUERY and the
       ARRANGEMENT go through collections, because the window, the smallest
       instalment this council accepts, the one-live-arrangement rule and the
       sentence that an arrangement is not agreed until somebody decides it are
       all the module's. A second copy of any of them written here would be the
       copy that drifted. ArModule exports both. */
    private readonly ar: ArService,
    private readonly debtRecovery: CollectionsService,
    /* Developer contributions. The applicant's own levy, what it is indexed to
       today, and the works schedule of the plan it was levied under. The
       indexation and the schedule both come from the module rather than being
       recomputed here: the factor is the one an officer sees, and a second copy
       of it would be the copy that drifted. */
    private readonly contributions: ContributionsService,
    // Build 43: library member pricing at a library venue.
    @Optional() private readonly libraries?: LibrariesService,
  ) {
    // A change on the Address Types screen is read at once, not after a minute.
    onStreetTypesChanged((council) => this.streetPatternCache.delete(council));
  }

  // ---- Appointments (read-only for the resident) ----------------------------
  /** The signed-in resident's own appointments, newest first, resident-safe fields only. */
  async myAppointments(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'appointments', 'Appointments');
    const list = await this.appts.list(council, { customerId: p.customerId }) as any[];
    return list.map((a) => ({
      id: a.id, appointmentNumber: a.appointmentNumber, subject: a.subject,
      host: a.host, hostTitle: a.hostTitle, location: a.location,
      startAt: a.startAt, endAt: a.endAt, status: a.status,
      // Deliberately NOT the internal notes or the staff cancellation reason: both
      // are written for council eyes, and portaltest holds this payload to that.
    }));
  }

  /** Who a resident can request an appointment with (active hosts only). Each host
   *  carries when they can be seen, so the app can say "Tuesdays and Thursdays,
   *  9am–5pm" up front rather than after a refusal. */
  async appointmentHosts(council: string) {
    await this.assertModuleEnabled(council, 'appointments', 'Appointments');
    const hosts = await this.appts.listHosts(council, { activeOnly: true });
    return hosts.map((h: any) => ({
      id: h.id, name: h.name, title: h.title,
      availableDays: String(h.availableDays || '').split(',').filter(Boolean).map(Number),
      availableFrom: h.availableFrom, availableTo: h.availableTo,
      slotMinutes: h.slotMinutes, minNoticeHours: h.minNoticeHours,
    }));
  }

  /** The times a host is free on a date. The app's time picker is built from this
   *  answer rather than from a fixed list of half hours: the fixed list offered
   *  Sundays, times already taken and times inside the host's notice period — every
   *  one of which the request itself then refused, after the resident had filled the
   *  whole form in. */
  async appointmentHostTimes(council: string, hostId: string, date: string, durationMinutes?: number) {
    await this.assertModuleEnabled(council, 'appointments', 'Appointments');
    if (!hostId) throw new BadRequestException('Choose who you would like to meet with');
    return this.appts.availableTimes(council, hostId, date, durationMinutes);
  }

  /** Confirm an appointment is the signed-in resident's own (or throw). */
  private async ownAppointment(council: string, p: PortalPrincipal, id: string) {
    const a = await this.appts.get(council, id).catch(() => null);
    if (!a || a.customerId !== p.customerId) throw new NotFoundException('That appointment is not on your account');
    return a;
  }

  /** The resident requests an appointment. It is created as Pending Confirmation
   *  for the council to confirm — always for the signed-in resident themselves. */
  async requestAppointment(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'appointments', 'Appointments');
    const hostId = String(dto?.hostId || '').trim();
    if (!hostId) throw new BadRequestException('Choose who you would like to meet with');
    const subject = String(dto?.subject || '').trim();
    if (!subject) throw new BadRequestException('Tell us what the appointment is about');
    const startAt = dto?.startAt;
    if (!startAt || isNaN(new Date(startAt).getTime())) throw new BadRequestException('Choose a preferred date and time');
    if (new Date(startAt).getTime() < Date.now()) throw new BadRequestException('Choose a time in the future');
    // When the caller names no length, take the host's own slot length rather than
    // a flat 30 minutes. The times endpoint has always defaulted that way, so the
    // two disagreed for any host a council set to something other than half an
    // hour: a 15-minute host offered its last slot of the day and this then asked
    // whether the half hour starting there was free, which it never is.
    const minutes = dto?.durationMinutes
      ? Math.min(120, Math.max(15, Number(dto.durationMinutes) || 30))
      : await this.appts.defaultDurationMinutes(council, hostId);
    const endAt = new Date(new Date(startAt).getTime() + minutes * 60000).toISOString();
    // The time must be one the host is actually available for. This is the same
    // check that produced the list of times the app offered, so a resident who
    // picked from that list always passes it; anyone reaching the endpoint another
    // way gets told what the host's hours are instead of a bare "clash".
    const problem = await this.appts.availabilityProblem(council, hostId, startAt, endAt);
    if (problem) throw new BadRequestException(problem);
    try {
      return await this.appts.save(council, null, {
        customerId: p.customerId, hostId, subject,
        notes: dto?.notes ? String(dto.notes).slice(0, 2000) : null,
        location: dto?.location ? String(dto.location).slice(0, 300) : null,
        startAt, endAt,
      });
    } catch (e: any) {
      // Surface the host double-booking message as a friendly "pick another time".
      throw new BadRequestException(e?.message || 'That time is not available — please choose another.');
    }
  }

  /** The resident cancels their own appointment. Only one that is still ahead of
   *  them and still live: an appointment they have already attended, or that the
   *  council has cancelled or marked as missed, is a record of what happened, and
   *  rewriting it to "cancelled by resident" would lose that. */
  async cancelMyAppointment(council: string, p: PortalPrincipal, id: string, reason?: string) {
    await this.assertModuleEnabled(council, 'appointments', 'Appointments');
    const a = await this.ownAppointment(council, p, id);
    if (!['pending_confirmation', 'confirmed'].includes(a.status)) {
      throw new BadRequestException(`This appointment is ${a.status === 'checked_out' ? 'already finished' : a.status === 'checked_in' ? 'under way' : `already ${String(a.status).replace('_', ' ')}`} and can’t be cancelled here — please contact the council.`);
    }
    if (new Date(a.endAt).getTime() < Date.now()) throw new BadRequestException('That appointment has already passed — please contact the council.');
    await this.appts.setStatus(council, null, id, 'cancelled', (reason && String(reason).slice(0, 300)) || 'Cancelled by resident');
    return { cancelled: true };
  }

  /** The resident's own appointment as a calendar (.ics) file ("add to calendar"). */
  async myAppointmentIcs(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'appointments', 'Appointments');
    const a = await this.ownAppointment(council, p, id);
    return { filename: `appointment-${a.appointmentNumber || id}.ics`, ics: await this.appts.ics(council, id) };
  }

  // ===========================================================================
  //  Permits (resident surface) — a resident applies for and views only their
  //  own permits. Every read/write is scoped to their customer_id.
  // ===========================================================================

  /** Does the signed-in resident hold a role on this property? */
  private async ownsProperty(council: string, p: PortalPrincipal, propertyId: string) {
    if (!propertyId) return false;
    return !!(await this.tenant.query<any>(council,
      /* `is_current` IS the entitlement, and this was the one check in the file
         that left it out.
         Every READ path here filters on it and says why - "a property_role is
         ended when somebody sells" - and the rows are deliberately kept after a
         sale, because ownership history is a record a council has to hold. So a
         former owner or a moved-out tenant kept an open-ended write against their
         old address: lodging a service request against the new occupant's
         frontage, taking out a permit on their house, and booking a bulky waste
         collection at their address - which, where the waste noticeboard is
         switched on, publishes THE NEW OCCUPANT'S STREET ADDRESS to every signed
         in resident of the council. That is the one deliberate address
         disclosure in this product, and it could be triggered by somebody who no
         longer lives there. */
      /* Since 0325, through the one view: a council-held link or a link the
         resident made themselves. Both are current by construction. */
      `SELECT 1 FROM property.resident_property_access WHERE customer_id=$1 AND property_id=$2 LIMIT 1`,
      [p.customerId, propertyId]))[0];
  }

  /** Normalise a stored option list to a plain string array. Some tables keep
   *  options as a jsonb array, others as a comma-separated string; both reach
   *  the app as the list of choices the server will accept. */
  private optionList(v: any): string[] {
    if (Array.isArray(v)) return v.map((o) => String(o).trim()).filter(Boolean);
    return v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : [];
  }

  /**
   * The fields of a permit type a RESIDENT is asked, as against the ones the
   * council keeps for itself.
   *
   * Identical rule, and identical reasoning, to `typeFieldsFor` further down
   * this file, which does this for service requests and for venue hire: a field
   * is asked when the council has left "Ask in public app" ticked, OR when it is
   * required. `applyForPermit` enforces every required field on the type
   * whatever show_public says, so a required field withheld from the form would
   * make a permit type no resident could ever lodge — the app would never draw
   * the question and the lodgement would refuse for want of its answer.
   *
   * Until migration 0281 property.permit_type_field had no such column at all,
   * so a field a council wrote for its own inspector was put to the resident.
   */
  private residentPermitFields(fields: any[]) {
    return fields.filter((f) => f.showPublic !== false || f.required === true);
  }

  /* ---- THE ANSWERS FOLLOW THE QUESTIONS ----------------------------------
   *
   * Four resident screens filtered the FIELD LIST they showed and then returned
   * the stored answer blob whole on a neighbouring line: a permit's custom_data,
   * a waste booking's intakeData, a venue booking's intakeData and a service
   * request's intakeData. In each case a council had cleared "Ask in public app"
   * on a question meant for an inspector or an assessing officer, staff had
   * answered it, and the answer was served to the applicant while its label was
   * withheld. The apps drew only the labelled ones, so the values sat on the
   * wire and in the device's memory rather than on the screen, which is what
   * made it survive four screens and two audits.
   *
   * IT REMOVES, IT DOES NOT ALLOW-LIST, and that distinction is the whole of
   * this function. The first attempt kept only the keys of fields the resident
   * is shown, which is the obvious shape and is WRONG: it also drops every key
   * with no field definition behind it, and those are not council secrets. They
   * are answers to a question a council has since deleted or renamed, and on
   * this product's own catalogue twenty-five of thirty public request types
   * declare no intake fields at all. Dropping them broke the draft-preservation
   * rule outright: a resident reopening their own draft got every saved answer
   * back as an empty object, and because the save path REPLACES the blob, the
   * next save would have written that emptiness down.
   *
   * So the rule is narrow and says what it means: a key is withheld when a field
   * definition exists for it AND that field is one the resident is not shown.
   * Everything else is the resident's own answer and travels with them.
   *
   * Removing the key rather than blanking it is also deliberate: a null against
   * a withheld code still tells the reader the question exists and was asked. */
  private static withoutHidden(data: any, hiddenCodes: Iterable<string>): Record<string, any> {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    const hidden = new Set<string>(); for (const c of hiddenCodes) hidden.add(String(c));
    const out: Record<string, any> = {};
    for (const k of Object.keys(data)) if (!hidden.has(k)) out[k] = data[k];
    return out;
  }

  /* The other half of the same rule, for the WRITE path.
     A resident's save sends back the blob they were given, and that blob no
     longer carries the office-only answers, so a statement that REPLACES
     intake_data would delete the council's own working the first time a hirer
     edited their own booking. The read and the write have to be symmetrical or
     the filter stops being a privacy fix and becomes a data-loss bug: what a
     resident cannot see, they must not be able to erase. */
  private static keepHidden(stored: any, incoming: any, hiddenCodes: Iterable<string>): Record<string, any> {
    const hidden = new Set<string>(); for (const c of hiddenCodes) hidden.add(String(c));
    const keep: Record<string, any> = {};
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      for (const k of Object.keys(stored)) if (hidden.has(k)) keep[k] = stored[k];
    }
    const sent = (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) ? incoming : {};
    // The resident's answers win for every key they are allowed to set; the
    // withheld ones are restored underneath them.
    return { ...sent, ...keep };
  }

  /** Permit types a resident can apply for (active types), each with the public
   *  application fields, the words this type asks its questions in, and the fee
   *  they'll pay. */
  async permitTypesForResident(council: string) {
    await this.assertModuleEnabled(council, 'permits', 'Permits');
    const types = await this.permits.listTypes(council, { activeOnly: true }) as any[];
    const out: any[] = [];
    for (const t of types) {
      const fields = this.residentPermitFields((await this.permits.listTypeFields(council, t.id)) as any[]);
      out.push({
        id: t.id, name: t.name, category: t.category, description: t.description,
        requiresProperty: t.requiresProperty, termMonths: t.termMonths,
        fee: Number(t.defaultFee || 0),
        /* WHAT THIS TYPE ASKS FOR, IN ITS OWN WORDS. The application screen used
           to carry one hard-coded pair of questions for every permit a council
           issues, so a companion animal registration asked the resident for a
           "description of works". The wording belongs to the permit type now
           (migration 0281), already resolved against the type's category where
           the council has not written its own, and the app draws what it is
           given. `asksLocation` false means the free text place question is not
           drawn at all, which is the honest answer for a dog registration and
           for a mobility parking permit. */
        ...(t.wording || {}),
        // Permit field options are stored as a jsonb ARRAY. Flattening one to a
        // string and splitting it on commas quietly tore an option like
        // "Yes, with a marquee" into two choices, neither of which the server
        // would then accept.
        fields: fields.map((f) => ({ code: f.code, label: f.label, fieldType: f.fieldType, options: this.optionList(f.options), required: f.required, helpText: f.helpText })),
      });
    }
    return out;
  }

  /* ===========================================================================
   * PARKING PERMITS, FROM THE RESIDENT'S SIDE
   *
   * =========================================================================
   * WHY THIS IS A SEPARATE PATH FROM THE GENERIC PERMIT APPLICATION
   * =========================================================================
   * The resident app can already apply for any permit a council issues, and for
   * nearly all of them the form is the right shape: a type, a property, some
   * free text and the council's own custom questions.
   *
   * A parking permit is not that shape, and the difference is not cosmetic:
   *   • the application is ASSESSED AS IT IS FILLED IN, because a resident
   *     should be told "your household already holds the two this area allows"
   *     before they have typed a registration number, not after an officer has
   *     read it a week later;
   *   • it names a VEHICLE, which is a record rather than an answer to a
   *     question;
   *   • it has to say WHICH AREA, and for some addresses the council's own
   *     street mapping cannot say on its own;
   *   • and it carries a RESIDENCY PROOF, which for most applicants is the
   *     council's own rates record and therefore no upload at all.
   *
   * Putting all of that through the generic custom-field form would have meant
   * modelling a vehicle as four text questions and the entitlement rules as
   * nothing, which is what a permit product bolted onto a form builder looks
   * like. The generic path is still what creates the permit underneath.
   * ======================================================================= */

  /** The parking permit types a resident may apply for, with the council's own
   *  eligibility wording. */
  /**
   * The parking permits this council issues, and where a property is named,
   * the ones THAT property could actually hold.
   *
   * Without the property the resident was shown every type the council had
   * ever configured, including the ones belonging to a scheme on the other
   * side of the municipality. A council running two schemes had to put the
   * suburb in the permit's NAME to let a resident tell them apart, which is a
   * naming workaround for a missing rule and reads, to the resident, as the
   * council not knowing which one applies to them.
   *
   * The property is checked against their own account first, because this is
   * otherwise a route that answers "which parking scheme covers this address"
   * for any address in the council.
   */
  async parkingTypes(council: string, p: PortalPrincipal, propertyId?: string | null) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    let areaIds: string[] | null = null;
    if (propertyId) {
      if (!(await this.ownsProperty(council, p, propertyId))) {
        throw new ForbiddenException('That property is not on your account');
      }
      const areas = await this.parking.areasForProperty(council, propertyId);
      areaIds = areas.candidates.map((c: any) => c.areaId);
    }
    return this.parking.listParkingTypes(council, { publicOnly: true, areaIds });
  }

  /**
   * Which parking area the resident's own property is in.
   *
   * Scoped to a property on THEIR account, which is not a formality: without it
   * this route is a way for any signed-in resident to ask which parking zone
   * any address in the council is in, and while that is published on the
   * council's website it is not this product's job to turn it into an API.
   */
  async myParkingArea(council: string, p: PortalPrincipal, propertyId: string) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    if (!(await this.ownsProperty(council, p, propertyId))) throw new ForbiddenException('That property is not on your account');
    return this.parking.areasForProperty(council, propertyId);
  }

  /**
   * ASSESS IT BEFORE THEY APPLY, which is the whole point of doing this inside
   * the council's own register.
   *
   * The same method the server uses at lodgement, so the screen that says "you
   * are eligible for one permit and it will be $81, and we have confirmed your
   * address from the rates record" and the server that accepts the application
   * cannot disagree. A form with its own copy of the rules is a resident told
   * yes and then refused.
   */
  async assessParking(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    const propertyId = String(dto?.propertyId || '');
    if (!(await this.ownsProperty(council, p, propertyId))) throw new ForbiddenException('That property is not on your account');
    const el = await this.parkingPermits.assess(council, {
      customerId: p.customerId, propertyId,
      permitTypeId: String(dto?.permitTypeId || ''),
      areaId: dto?.areaId || null,
      offstreetSpaces: dto?.offstreetSpaces ?? null,
      leaseEndDate: dto?.leaseEndDate || null,
      concession: dto?.concession === true,
      plate: dto?.plate || null, plateState: dto?.plateState || null,
    });
    /* THE OFFICER'S WORDING OF THE PROOF IS NOT THE RESIDENT'S. `basis` is
       written for an auditor reading it in two years ("the council's own rates
       record names this applicant as the owner of ..., currently"), which is
       right for the officer screen and reads oddly to the person it is about.
       So the resident gets the SAME FACT in their own terms, and the fuller
       sentence stays on the verification record where it belongs. */
    return {
      ...el,
      verification: el.verification ? {
        method: el.verification.method,
        documentsRequired: el.verification.documentsRequired,
        postedCodeRequired: el.verification.postedCodeRequired,
        residentText: this.parkingProofText(el.verification.method, el.verification.documentsRequired),
      } : null,
    };
  }

  /** What the resident is told about how their address will be proved. */
  private parkingProofText(method: string, docs: number): string {
    if (method === 'rates_record') {
      return 'The council has confirmed your address from its own rates record, so you do not need to upload anything.';
    }
    if (method === 'register_occupier') {
      return 'The council has confirmed your address from its own property register, so you do not need to upload anything.';
    }
    /* ---- THE TIER THAT HAD NO SENTENCE --------------------------------
     * `identity_check` is the newest of the five and this list never learned
     * about it, so it fell through to the catch-all and told a resident who
     * needed to upload NOTHING that they would "need to upload 0 documents
     * showing you live there". The one tier whose whole value is that a tenant
     * is finished in seconds was the one that read as broken. */
    if (method === 'identity_check') {
      return 'The identity check you passed confirmed your enrolled address as this property, which is a government register placing you here, so you do not need to upload anything.';
    }
    if (method === 'posted_code') {
      return 'The council will post a code to the property and you enter it here when it arrives. It is slower than uploading a document and it is the strongest proof there is, because only somebody at the address can open the letter.';
    }
    /* AND NO DOCUMENTS IS NEVER PHRASED AS A NUMBER OF DOCUMENTS. Whatever
       tier arrives here, a count of zero means nothing is being asked for, and
       "upload 0 documents" is the sentence that made this obvious. */
    if (!docs || docs < 1) {
      return 'The council has what it needs to confirm your address, so you do not need to upload anything.';
    }
    return docs === 1
      ? 'The council\'s records do not place you at this address, so you will need to upload one document showing you live there, and an officer will check it.'
      : `The council's records do not place you at this address, so you will need to upload ${docs} documents showing you live there, and an officer will check them.`;
  }

  /** Lodge it. */
  async applyForParking(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    const propertyId = String(dto?.propertyId || '');
    if (!(await this.ownsProperty(council, p, propertyId))) throw new ForbiddenException('That property is not on your account');
    const name = [p.name].filter(Boolean).join(' ').trim() || p.email;
    /* A concession is a reduced fee the council checks, so the card it rests on
       has to come with it. The app used to send a bare tick and nothing an
       officer could check. */
    if (dto?.concession === true && !String(dto?.concessionBasis || '').trim()) {
      throw new BadRequestException('Give the details of your pensioner or concession card: the type of card, its number and its expiry date.');
    }
    /* `customerId` comes from the SESSION and never from the body. A resident
       applying on somebody else's behalf is a counter transaction, and the
       staff route is where that happens with an officer's name on it. */
    return this.parkingPermits.apply(council, null, {
      ...dto, customerId: p.customerId, propertyId, applicantName: name,
    });
  }

  /** The resident's own parking permits, as digital permits. */
  async myParkingPermits(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    return this.parkingPermits.residentPermits(council, p.customerId);
  }

  /** The document kinds this council accepts for a type, so the app lists the
   *  council's own answer rather than a built-in guess at what proves an
   *  address. */
  async parkingDocumentKinds(council: string, typeId?: string) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    return this.parkingPermits.listDocumentKinds(council, typeId);
  }

  /**
   * Upload a document against the resident's own verification.
   *
   * The ownership check is on the VERIFICATION and not on the permit, because
   * the verification is the thing being added to and a resident must not be able
   * to attach a document to somebody else's application. Without it, the route
   * is a way to put a file into a stranger's assessment.
   */
  async addParkingEvidence(council: string, p: PortalPrincipal, verificationId: string, dto: any) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    const own = (await this.tenant.query<any>(council,
      `SELECT 1 FROM property.parking_verification WHERE id=$1 AND customer_id=$2`,
      [verificationId, p.customerId]))[0];
    if (!own) throw new ForbiddenException('That application is not yours');
    return this.parkingPermits.addEvidence(council, null, verificationId, dto);
  }

  /**
   * The applicant withdraws their own parking application.
   *
   * Ownership is checked on the PERMIT, not taken from the body, for the same
   * reason every other call in this family does it: the customer id comes from
   * the session and the route would otherwise be a way to cancel a stranger's
   * application by guessing an id.
   */
  async withdrawMyParkingPermit(council: string, p: PortalPrincipal, permitId: string, dto: any) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    const own = (await this.tenant.query<any>(council,
      `SELECT 1 FROM property.permit WHERE id=$1 AND applicant_customer_id=$2`, [permitId, p.customerId]))[0];
    if (!own) throw new ForbiddenException('That permit is not yours');
    return this.parkingPermits.cancel(council, null, permitId, {
      reason: String(dto?.reason || "").trim().slice(0, 500) || null,
      /* The flag the service branches on: a resident may withdraw an
         application and may not cancel an issued permit, and it refuses the
         second with a sentence rather than this screen guessing at the rule. */
      byResident: true,
    });
  }

  /**
   * THE RESIDENT LOST THEIR PERMIT.
   *
   * Two routes rather than one, because the resident is being asked to pay:
   * the quote says what it would cost and whether it is even allowed, and
   * nothing is written until they ask for it.
   *
   * Scoped to the signed-in resident's own permit by the `customerId` passed
   * through to the service, which is where the refusal lives rather than here:
   * a resident who types another permit's id is told it does not exist, not
   * that it is somebody else's.
   *
   * A resident cannot waive their own fee, which is why nothing from their
   * request reaches the service but the reason and their own sentence.
   */
  async myReplacementQuote(council: string, p: PortalPrincipal, permitId: string, reason: string) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    return this.parkingPermits.replacementQuote(council, permitId, String(reason || 'lost'), p.customerId);
  }

  async replaceMyParkingPermit(council: string, p: PortalPrincipal, permitId: string, dto: any) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    return this.parkingPermits.replace(council, null, permitId, {
      reason: String(dto?.reason || '').trim(),
      note: String(dto?.note || '').trim().slice(0, 500) || null,
    }, p.customerId);
  }

  /**
   * IDENTITY, FROM THE RESIDENT'S SIDE.
   *
   * `offer` is what the app asks before it draws anything: is there a check
   * available at this council, what will it ask for, would passing it also
   * settle the address, and has this resident already got one that stands.
   */
  async parkingIdentityOffer(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    return this.parkingIdentity.offer(council, p.customerId);
  }

  /**
   * The resident runs the check on THEMSELVES.
   *
   * `customerId` comes from the session and is never read from the body, which
   * matters more here than anywhere else in this module: a route that took a
   * customer id from a caller would let somebody run identity checks against
   * other people's names, which is the one thing an identity feature must not
   * become. The property is checked to be on their own account for the same
   * reason: the address half must not be usable to find out who is enrolled at
   * an address the asker chose.
   */
  async checkMyIdentity(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    if (dto?.propertyId && !(await this.ownsProperty(council, p, String(dto.propertyId)))) {
      throw new ForbiddenException('That property is not on your account');
    }
    if (dto?.verificationId) {
      const own = (await this.tenant.query<any>(council,
        `SELECT 1 FROM property.parking_verification WHERE id=$1 AND customer_id=$2`,
        [dto.verificationId, p.customerId]))[0];
      if (!own) throw new ForbiddenException('That application is not yours');
    }
    return this.parkingIdentity.check(council, null, {
      ...dto,
      customerId: p.customerId,
    });
  }

  /** The book sizes this council sells, for the resident choosing one. */
  async parkingBookOptions(council: string, permitTypeId: string, concession = false) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    return this.parking.listBookOptions(council, permitTypeId, concession);
  }

  /** The resident types in the code the council posted to their property. */
  async confirmParkingCode(council: string, p: PortalPrincipal, verificationId: string, code: string) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    return this.parkingPermits.confirmPostedCode(council, p.customerId, verificationId, code);
  }

  /** How many visitor passes are left on one of their properties. */
  async myVisitorPasses(council: string, p: PortalPrincipal, propertyId: string) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    if (!(await this.ownsProperty(council, p, propertyId))) throw new ForbiddenException('That property is not on your account');
    return this.parkingPermits.visitorBalance(council, propertyId);
  }

  /**
   * Activate a visitor day pass from the app.
   *
   * This is the route that replaces a scratch card, and the reason it matters is
   * enforcement: a scratched card tells a parking officer that a date has been
   * rubbed off and nothing else, while an activated day is a row the plate check
   * answers. `byResident` is true here and false on the counter route, so a
   * council can see which of its residents use the app and which need the desk.
   */
  async activateVisitorPass(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    const propertyId = String(dto?.propertyId || '');
    if (!(await this.ownsProperty(council, p, propertyId))) throw new ForbiddenException('That property is not on your account');
    return this.parkingPermits.activateVisitorDay(council, null, {
      propertyId, useDate: dto?.useDate, plate: dto?.plate || null, plateState: dto?.plateState || null,
      byResident: true,
    });
  }

  async cancelVisitorPass(council: string, p: PortalPrincipal, dayId: string) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    return this.parkingPermits.cancelVisitorDay(council, null, dayId, p.customerId);
  }

  /**
   * Change the vehicle on the resident's own permit.
   *
   * Offered to the resident rather than being a counter-only act, and that is a
   * deliberate improvement on how councils run this today: somebody who has sold
   * a car and bought another has not got a new permit, and making them ring the
   * council to say so is the commonest reason a permit ends up on a plate its
   * holder no longer owns. The old link is ended rather than overwritten, so the
   * history still answers "what was covered last Tuesday".
   */
  async changeMyParkingVehicle(council: string, p: PortalPrincipal, permitId: string, dto: any) {
    await this.assertModuleEnabled(council, 'parking_permits', 'Parking permits');
    const own = (await this.tenant.query<any>(council,
      `SELECT 1 FROM property.permit WHERE id=$1 AND applicant_customer_id=$2`, [permitId, p.customerId]))[0];
    if (!own) throw new ForbiddenException('That permit is not yours');
    return this.parkingPermits.changeVehicle(council, null, permitId, {
      ...dto,
      /* A RESIDENT'S REASON IS STILL A REASON, and it is theirs rather than an
         officer's: the history has to say a person asked for this and why, and
         "changed by the permit holder" with no further words would be the kind
         of entry that explains nothing in six months. */
      reason: String(dto?.reason || '').trim() || 'Changed by the permit holder in the app',
    });
  }

  /** The resident's own permits (application register), resident-safe fields. */
  async myPermits(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'permits', 'Permits');
    const rows = await this.tenant.query<any>(council,
      `SELECT pm.id, pm.permit_number AS "permitNumber", pm.status, t.name AS "typeName", t.category,
              COALESCE(pm.location, prop.formatted_address) AS "location", pm.description,
              pm.lodged_date AS "lodgedDate", pm.issued_date AS "issuedDate", pm.expiry_date AS "expiryDate",
              pm.fee_total AS "feeTotal",
              /* What is still OWING, so the list can say which fee is waiting to
                 be paid rather than only what the fee was. Until the resident
                 could pay in the app that was a distinction without a
                 difference; now it is the question they open the list with. */
              (SELECT COALESCE(sum(f.amount),0) FROM property.permit_fee f
                WHERE f.permit_id=pm.id AND NOT f.is_paid) AS "feeOutstanding",
              (pm.expiry_date IS NOT NULL AND pm.expiry_date < current_date AND pm.status IN ('active','issued')) AS "isExpired"
         FROM property.permit pm
         JOIN property.permit_type t ON t.id=pm.permit_type_id
         LEFT JOIN property.property prop ON prop.id=pm.property_id
        WHERE pm.applicant_customer_id=$1
        ORDER BY pm.created_at DESC LIMIT 200`, [p.customerId]);
    return rows;
  }

  /** One of the resident's own permits, with type fields + conditions + fees
   *  (resident-safe — no internal notes). Throws if it isn't theirs. */
  async myPermit(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'permits', 'Permits');
    const pm = (await this.tenant.query<any>(council,
      `SELECT pm.id, pm.permit_number AS "permitNumber", pm.status, pm.permit_type_id AS "permitTypeId",
              t.name AS "typeName", t.category, t.statutory_reference AS "statutoryReference",
              t.asks_location AS "asksLocation", t.location_label AS "locationLabel", t.location_hint AS "locationHint",
              t.description_label AS "descriptionLabel", t.description_hint AS "descriptionHint",
              t.details_heading AS "detailsHeading", t.requires_property AS "requiresProperty",
              COALESCE(pm.location, prop.formatted_address) AS "location", pm.property_id AS "propertyId",
              pm.description, pm.holder_reference AS "holderReference", pm.custom_data AS "customData",
              pm.lodged_date AS "lodgedDate", pm.decision_date AS "decisionDate", pm.issued_date AS "issuedDate",
              pm.start_date AS "startDate", pm.expiry_date AS "expiryDate", pm.refused_reason AS "refusedReason",
              pm.fee_total AS "feeTotal"
         FROM property.permit pm
         JOIN property.permit_type t ON t.id=pm.permit_type_id
         LEFT JOIN property.property prop ON prop.id=pm.property_id
        WHERE pm.id=$1 AND pm.applicant_customer_id=$2`, [id, p.customerId]))[0];
    if (!pm) throw new NotFoundException('That permit is not on your account');
    /* The permit is read back in the same words it was asked in. A resident who
       was asked "About your animal" and is then shown "Application details" over
       their own answers has been handed two different documents, and the second
       one is the generic wording this was all about. Resolved, so the raw NULL
       columns never reach the app. */
    Object.assign(pm, permitWording(pm));
    pm.conditions = await this.tenant.query<any>(council,
      `SELECT condition_number AS "conditionNumber", text FROM property.permit_condition WHERE permit_id=$1 ORDER BY condition_number, created_at`, [id]);
    pm.fees = await this.tenant.query<any>(council,
      `SELECT description, amount, is_paid AS "isPaid", paid_date AS "paidDate" FROM property.permit_fee WHERE permit_id=$1 ORDER BY created_at`, [id]);
    /* The same filter as the application form, for the same reason it is applied
       to a service request's intake answers below: a field the council keeps to
       itself is not labelled back to the resident, and one that IS asked of them
       — including a required field with "Ask in public app" cleared — has to be,
       or they answer a question and then cannot see what they said. */
    const allTypeFields = (await this.permits.listTypeFields(council, pm.permitTypeId)) as any[];
    const shownFields = this.residentPermitFields(allTypeFields);
    pm.typeFields = shownFields.map((f) => ({ code: f.code, label: f.label, fieldType: f.fieldType }));
    /* AND THE ANSWERS ARE FILTERED TO THE SAME SET AS THE LABELS.
       The line above withholds the LABEL of an office-only question; custom_data
       carried its ANSWER back on the very next line, so the assessing officer's
       or the inspector's notes on a field the designer promises "the resident
       never sees" were served to the applicant. The app drew only the labelled
       ones, which meant the answers were on the wire and not on the screen.
       One key set decides both now, so the two cannot drift apart. */
    const hiddenPermitCodes = (allTypeFields as any[])
      .filter((f) => !shownFields.some((sf: any) => String(sf.code) === String(f.code)))
      .map((f) => String(f.code));
    pm.customData = PortalService.withoutHidden(pm.customData, hiddenPermitCodes);
    /* MAY THE APPLICANT STILL CHANGE THIS, AND IF NOT, WHY NOT.
       From the same method the write enforces, so the Edit button and the save
       can never disagree. The reason travels with the answer deliberately: a
       screen that simply hides the button leaves somebody looking for it, and
       "the council has already decided this" is the sentence that stops them
       ringing up to ask. */
    const edit = await this.permits.applicantEditability(council, id);
    pm.canEdit = edit.canEdit;
    pm.editClosedReason = edit.reason;
    /* And whether they may take it back, which is a different question from
       whether they may change it: a paid application can no longer be edited and
       can still be withdrawn. `paidToRefund` travels with it so the screen can
       say, before they confirm, that there is money the council will have to
       return rather than letting them find that out afterwards. */
    const wd = await this.permits.applicantWithdrawability(council, id);
    pm.canWithdraw = wd.canWithdraw;
    pm.withdrawClosedReason = wd.reason;
    pm.paidToRefund = wd.paidToRefund;
    return pm;
  }

  /**
   * THE ONE PLACE A PERMIT IS DECIDED TO BE THIS RESIDENT'S.
   *
   * Written once and called by both the fee read and the payment, rather than
   * repeated in each, because this is the sentence the whole portal is built on
   * and two copies of it is how one of them ends up missing an `AND`. It is the
   * same shape as `ownWasteBooking` and the venue check beside it.
   */
  /* ===========================================================================
   * A RESIDENT'S OWN PENALTY NOTICES.
   *
   * Scoped on `customer_id` like everything else a resident reads, and narrower
   * than the staff register in three deliberate ways:
   *
   *   THE OFFICER IS NOT NAMED. A penalty notice is issued by the council, not
   *   by an individual, and councils take the officer's name off what the
   *   recipient is shown for reasons that have nothing to do with privacy law.
   *
   *   A DRAFT IS NOT A NOTICE. Until it is issued it is a note an officer made,
   *   and showing somebody a fine that has not been issued to them is worse
   *   than showing them nothing.
   *
   *   THE WORDS ABOUT A REVIEW COME WITH IT. The one thing a person wants from
   *   this screen after the amount is how to challenge it, and a product that
   *   shows the fine and not the right is doing half the job.
   * ========================================================================= */
  /* =========================================================================
   * MY ANIMALS
   *
   * The resident's own animals, and the answer to the question a council
   * otherwise answers on the telephone a hundred times a year: is my dog
   * registered?
   *
   * ---- WHAT IS DELIBERATELY NOT HERE ------------------------------------
   * THE INCIDENT REGISTER. A dog attack report names an injured person and
   * very often a child, with their injuries and what treatment they had. None
   * of that is the dog owner's to read, even about their own dog, and no portal
   * route touches `property.animal_incident` at all.
   *
   * THE POUND. An animal in a pound is a conversation to have with a person:
   * the owner needs to know where it is, what it will cost and by when, and a
   * row in an app that says "held until the 14th" without any of that is worse
   * than a telephone call. So the portal does not read
   * `property.animal_impound` either, and the council's own pound details are
   * on the screen instead.
   *
   * THE OFFICER'S NAME is not in the projection, for the reason it is not on a
   * penalty notice: a declaration is the council's, not an individual's.
   * ===================================================================== */
  async myAnimals(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'animals', 'Companion animals');
    return this.tenant.query(council,
      `SELECT a.id, a.animal_number AS "animalNumber", a.species, a.name, a.breed, a.colour, a.sex,
              a.is_desexed AS "isDesexed", a.microchip_number AS "microchipNumber",
              a.date_of_birth AS "dateOfBirth", a.status,
              p2.formatted_address AS "keptAt",
              lr.id IS NOT NULL AS "isRegistered",
              lr.starts_on AS "registeredOn", lr.expires_on AS "registrationExpiresOn",
              ap.expires_on AS "permitExpiresOn",
              (SELECT d.declaration_type FROM property.dangerous_dog d
                WHERE d.animal_id = a.id AND d.stage = 'declared' LIMIT 1) AS "declaredAs",
              COALESCE((SELECT sum(COALESCE(fc.balance, 0)) FROM property.animal_registration r2
                          JOIN property.fee_charge fc ON fc.id = r2.fee_charge_id
                         WHERE r2.animal_id = a.id AND fc.status IN ('outstanding','part_paid')), 0) AS outstanding
         FROM property.animal a
         LEFT JOIN property.property p2 ON p2.id = a.property_id
         LEFT JOIN LATERAL (SELECT * FROM property.animal_registration r
                WHERE r.animal_id = a.id AND r.kind IN ('lifetime','term') AND r.status = 'active' AND (r.expires_on IS NULL OR r.expires_on >= current_date)
                ORDER BY r.starts_on DESC LIMIT 1) lr ON true
         LEFT JOIN property.animal_registration ap
                ON ap.animal_id = a.id AND ap.kind = 'annual_permit' AND ap.status = 'active'
        WHERE a.customer_id = $1 AND a.status <> 'transferred_out'
        ORDER BY a.species, a.name`, [p.customerId]);
  }

  private async ownAnimal(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'animals', 'Companion animals');
    const [row] = await this.tenant.query<any>(council,
      `SELECT a.* FROM property.animal a WHERE a.id = $1 AND a.customer_id = $2`, [id, p.customerId]);
    if (!row) throw new NotFoundException('That animal is not on your account');
    return row;
  }

  async myAnimal(council: string, p: PortalPrincipal, id: string) {
    const a = await this.ownAnimal(council, p, id);
    const [settings] = await this.tenant.query<any>(council,
      `SELECT pound_name AS "poundName", pound_phone AS "poundPhone", car_wording AS "carWording",
              registration_age_months AS "registrationAgeMonths"
         FROM property.animal_settings WHERE id = 1`);
    const registrations = await this.tenant.query(council,
      `SELECT r.kind, r.category_code AS "categoryCode", r.amount, r.starts_on AS "startsOn",
              r.expires_on AS "expiresOn", r.status,
              fc.charge_number AS "chargeNumber", COALESCE(fc.amount_paid,0) AS "amountPaid",
              COALESCE(fc.balance,0) AS outstanding, r.id
         FROM property.animal_registration r
         LEFT JOIN property.fee_charge fc ON fc.id = r.fee_charge_id
        WHERE r.animal_id = $1 AND r.status <> 'superseded'
        ORDER BY r.starts_on DESC`, [id]);
    /* THE DECLARATION IS SHOWN, and what the owner must do about it, because
       the control requirements are OBLIGATIONS ON THEM: an enclosure, a collar,
       signage and desexing by a date. An owner who cannot see the date is an
       owner who misses it and is then fined for missing it. What is left out is
       the grounds and the council's own notes, which are its working record. */
    const [declaration] = await this.tenant.query<any>(council,
      `SELECT d.declaration_type AS "declarationType", d.stage,
              d.declared_date AS "declaredDate",
              d.objection_closes_on AS "objectionClosesOn",
              d.desexing_required_by AS "desexingRequiredBy",
              d.enclosure_required AS "enclosureRequired",
              d.enclosure_compliant AS "enclosureCompliant",
              d.collar_issued_on AS "collarIssuedOn",
              d.signage_displayed AS "signageDisplayed"
         FROM property.dangerous_dog d
        WHERE d.animal_id = $1 AND d.stage IN ('notice_of_intention','declared')
        ORDER BY d.declared_date DESC LIMIT 1`, [id]);
    return {
      id: a.id, animalNumber: a.animal_number, species: a.species, name: a.name,
      breed: a.breed, colour: a.colour, sex: a.sex,
      isDesexed: a.is_desexed, desexedDate: a.desexed_date,
      dateOfBirth: a.date_of_birth, microchipNumber: a.microchip_number,
      microchipImplantedDate: a.microchip_implanted_date,
      status: a.status, registrations, declaration: declaration || null,
      poundName: settings?.poundName || null, poundPhone: settings?.poundPhone || null,
      carWording: settings?.carWording
        || 'Your animal\u2019s details are also held on the NSW Companion Animals Register, which is run by the Office of Local Government and not by the council. Tell the council if anything changes and we will update the Register for you.',
    };
  }

  /** What is owed on one animal, in the shape every payable thing here uses. */
  async myAnimalFees(council: string, p: PortalPrincipal, id: string) {
    const a = await this.ownAnimal(council, p, id);
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id AS "registrationId", r.kind, r.category_code AS "categoryCode",
              fc.id AS "feeChargeId", fc.charge_number AS "chargeNumber",
              fc.amount, COALESCE(fc.amount_paid,0) AS "amountPaid", COALESCE(fc.balance,0) AS outstanding
         FROM property.animal_registration r
         JOIN property.fee_charge fc ON fc.id = r.fee_charge_id
        WHERE r.animal_id = $1 AND fc.status IN ('outstanding','part_paid')
        ORDER BY r.starts_on`, [id]);
    const outstanding = rows.reduce((t, r) => t + (Number(r.outstanding) || 0), 0);
    const pct = await this.animalCardSurchargePct(council);
    return {
      animalId: a.id, animalNumber: a.animal_number, name: a.name,
      lines: rows, outstanding,
      canPay: outstanding > 0,
      whyNot: outstanding > 0 ? null : 'There is nothing to pay on this animal.',
      /* A SURCHARGE APPLIES HERE AND NOT ON A PENALTY NOTICE, and the
         difference is not an inconsistency. A penalty is fixed by regulation,
         so a council collecting the penalty plus a percentage has collected
         more than the penalty. A registration is a fee for a service the
         council provides, and recovering the merchant fee on it is ordinary.
         It is shown before the card form, never only on the receipt. */
      cardSurchargePct: pct,
      surcharge: pct > 0 ? Math.round(outstanding * pct) / 100 : 0,
      totalToCharge: Math.round((outstanding + (pct > 0 ? outstanding * pct / 100 : 0)) * 100) / 100,
    };
  }

  /** The council's card surcharge for a payment taken in the app. One figure,
   *  read from the one place the permit and venue screens read it from. */
  private async animalCardSurchargePct(council: string): Promise<number> {
    const row = (await this.tenant.query<any>(council,
      `SELECT card_surcharge_pct AS pct FROM property.venue_settings LIMIT 1`).catch(() => [] as any[]))[0];
    const pct = Number(row?.pct);
    return Number.isFinite(pct) && pct > 0 ? pct : 0;
  }

  /**
   * The resident pays what is owed on their own animal.
   *
   * Ownership is re-checked here and never inferred from the id having come out
   * of a list the app drew. The card goes to the gateway in memory only; the
   * card type and the last four are all that reach the database.
   */
  async payAnimal(council: string, p: PortalPrincipal, id: string, dto: any) {
    const fin = await this.myAnimalFees(council, p, id);
    if (!fin.canPay) throw new BadRequestException(fin.whyNot || 'There is nothing to pay on this animal.');
    const owing = Number(fin.outstanding);
    if (dto?.amount != null && dto.amount !== '' && Math.abs(Number(dto.amount) - owing) > 0.005) {
      throw new BadRequestException(`A registration is paid in full. The amount outstanding is $${owing.toFixed(2)}.`);
    }
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');
    const auth = await this.gateway.authoriseCard(council, {
      gatewayCode: dto.gateway || dto.gatewayCode || undefined,
      amount: Number(fin.totalToCharge),
      cardNumber: pan, ...hosted, cvn: dto.cvn || dto.cvv,
      expiryMonth: dto.expiryMonth || dto.mm, expiryYear: dto.expiryYear || dto.yy,
      cardHolder: dto.cardHolder || p.name,
      crn: fin.animalNumber, reference: fin.animalNumber,
    });
    /* ONE PAYMENT PER CHARGE, because that is how a fee charge is settled and
       because an animal can owe for a registration AND a permit at once: a
       single lump against one of them would leave the other outstanding with
       the resident believing they had paid. The surcharge rides on the first,
       which is where every other module in this product puts it. */
    const receipts: any[] = [];
    let first = true;
    for (const line of fin.lines) {
      const common = {
        feeChargeId: line.feeChargeId, amount: Number(line.outstanding), method: 'card',
        customerId: p.customerId, cardHolder: dto.cardHolder || p.name,
        moduleCode: 'animals', sourceRecordId: id,
        regarding: `${fin.animalNumber} \u00b7 ${line.kind === 'annual_permit' ? 'annual permit' : 'registration'}`,
        paymentFor: `Companion animal \u2014 ${fin.animalNumber}`,
        crn: fin.animalNumber,
        gatewayCode: auth.gatewayCode, cardType: auth.cardType, cardLast4: auth.cardLast4,
        responseCode: auth.responseCode, responseText: auth.responseText,
        surchargeAmount: first ? fin.surcharge : 0,
        notes: 'Paid by the owner in the app',
      };
      if (!auth.approved) {
        await this.payments.takePayment(council, null, { ...common, status: 'declined' });
        throw new BadRequestException(auth.responseText || 'The card was declined.');
      }
      receipts.push(await this.payments.takePayment(council, null, {
        ...common, authCode: (auth as any).authCode || null, bankReceipt: (auth as any).bankReceipt || null,
      }));
      first = false;
    }
    return {
      ok: true, animalNumber: fin.animalNumber, amount: owing,
      surcharge: fin.surcharge, charged: fin.totalToCharge,
      councilReceipt: receipts[0]?.councilReceipt || null,
      cardType: auth.cardType, cardLast4: auth.cardLast4,
    };
  }

  async myInfringements(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'infringements', 'Penalty notices');
    return this.tenant.query(council,
      `SELECT i.id, i.notice_number AS "noticeNumber", i.status, i.offence_at AS "offenceAt",
              i.location_text AS "locationText", i.plate, i.amount, i.due_date AS "dueDate",
              o.short_title AS "offence", o.legislation,
              COALESCE(fc.amount_paid, 0) AS paid,
              COALESCE(fc.balance, CASE WHEN i.status IN ('withdrawn','cautioned') THEN 0 ELSE i.amount END) AS outstanding
         FROM property.infringement i
         JOIN property.offence o ON o.id = i.offence_id
         LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
        WHERE i.customer_id = $1 AND i.status <> 'draft'
        ORDER BY i.offence_at DESC`, [p.customerId]);
  }

  private async ownInfringement(council: string, p: PortalPrincipal, id: string) {
    /* The switch is asserted on the OWNERSHIP helper rather than on each route,
       so a council that has switched the resident side off cannot be reached
       through any of them — including one added next year that forgets to ask. */
    await this.assertModuleEnabled(council, 'infringements', 'Penalty notices');
    const [row] = await this.tenant.query<any>(council,
      `SELECT i.*, o.short_title AS "offence", o.legislation, o.clause,
              fc.charge_number AS "chargeNumber", COALESCE(fc.amount_paid,0) AS "amountPaid",
              COALESCE(fc.balance, CASE WHEN i.status IN ('withdrawn','cautioned') THEN 0 ELSE i.amount END) AS outstanding
         FROM property.infringement i
         JOIN property.offence o ON o.id = i.offence_id
         LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
        WHERE i.id = $1 AND i.customer_id = $2 AND i.status <> 'draft'`, [id, p.customerId]);
    if (!row) throw new NotFoundException('That penalty notice is not on your account');
    return row;
  }

  async myInfringement(council: string, p: PortalPrincipal, id: string) {
    const row = await this.ownInfringement(council, p, id);
    const [settings] = await this.tenant.query<any>(council,
      `SELECT review_wording AS "reviewWording", enforcement_agency AS "enforcementAgency"
         FROM property.infringement_settings WHERE id = 1`);
    return {
      id: row.id, noticeNumber: row.notice_number, status: row.status,
      offence: row.offence, legislation: row.legislation, clause: row.clause,
      offenceAt: row.offence_at, locationText: row.location_text,
      plate: row.plate, plateState: row.plate_state,
      amount: Number(row.amount), amountPaid: Number(row.amountPaid), outstanding: Number(row.outstanding),
      dueDate: row.due_date, servedAt: row.served_at,
      withdrawnAt: row.withdrawn_at,
      reviewWording: settings?.reviewWording
        || 'If you believe this notice should not have been issued you can ask the council to review it. Contact the council and say which notice it is about and why.',
    };
  }

  /** What is owed on it, in the shape every other payable thing in this app uses. */
  async myInfringementFees(council: string, p: PortalPrincipal, id: string) {
    const row = await this.ownInfringement(council, p, id);
    return {
      infringementId: row.id,
      noticeNumber: row.notice_number,
      feeChargeId: row.fee_charge_id,
      amount: Number(row.amount),
      amountPaid: Number(row.amountPaid),
      outstanding: Number(row.outstanding),
      dueDate: row.due_date,
      /* A withdrawn or cautioned notice is not payable, and a notice elected to
         a court is not paid to the council at all: it is the court's now. */
      canPay: Number(row.outstanding) > 0 && !['withdrawn', 'cautioned', 'court_elected'].includes(row.status),
      whyNot: Number(row.outstanding) <= 0 ? 'There is nothing left to pay on this notice.'
        : row.status === 'withdrawn' ? 'This notice has been withdrawn, so there is nothing to pay.'
        : row.status === 'cautioned' ? 'A caution was given instead of a penalty, so there is nothing to pay.'
        : row.status === 'court_elected' ? 'This matter has been elected to a court, so it is no longer paid to the council.'
        : null,
    };
  }

  /**
   * The resident pays their own penalty notice by card.
   *
   * Ownership is re-checked here and not inferred from the id having come out of
   * a list the app drew: an id alone must never be enough to pay money onto
   * somebody else's notice, nor to learn what is owing on it by watching whether
   * the attempt is refused. The card details go to the gateway in memory only;
   * the card type and the last four are all that ever reach the database.
   */
  async payInfringement(council: string, p: PortalPrincipal, id: string, dto: any) {
    const own = await this.ownInfringement(council, p, id);
    return this.infringements.takeCardPayment(council, null, own.id, {
      amount: dto?.amount,
      cardNumber: dto?.cardNumber,
      cvn: dto?.cvn || dto?.cvv,
      expiryMonth: dto?.expiryMonth || dto?.mm,
      expiryYear: dto?.expiryYear || dto?.yy,
      cardHolder: dto?.cardHolder || p.name,
      paidByCustomerId: p.customerId,
      notes: 'Paid by the recipient in the app',
    });
  }

  /* ===========================================================================
   * REGULATORY ORDERS AND NOTICES, as the person they were given to sees them.
   *
   * ---- WHY THIS IS HERE AT ALL ----------------------------------------------
   * Before giving an order a council has to tell the recipient what is coming
   * and give them a period to say something about it. A person who has a
   * fortnight to make representations should not have to spend part of it
   * finding the right mailbox, so they can read what is proposed and answer it
   * in the app, and what they write lands as a representation in the register
   * where the council has to consider it before it decides.
   *
   * ---- WHAT IS DELIBERATELY NOT PROJECTED ----------------------------------
   * THE COMPLAINANT. An order very often begins with a neighbour's report, and
   * the register keeps the link to that service request for the council's own
   * file. Nothing here reads it. A recipient who could see which request
   * produced the order against them can work out who reported them, and in a
   * neighbour dispute that is the fact that escalates it into something worse
   * than the order was ever about. db/orderstest.js asserts the projection
   * carries nothing from that column.
   *
   * THE SERVICE RECORDS. One order is served on everybody who has to get it:
   * the owner, the occupier, the builder, the certifier. Who ELSE the council
   * served is not the recipient's to read, so what they are shown is the
   * order's own two dates, which is what they actually need: when they were
   * told it was coming, and when it was given.
   *
   * THE OFFICER'S NOTES. `notes` is the council's internal file note and is not
   * part of the instrument.
   * ========================================================================= */
  async myOrders(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'orders', 'Orders and notices');
    return this.tenant.query(council,
      `SELECT o.id, o.order_number AS "orderNumber", o.stage, o.compliance,
              o.act, o.provision, t.name AS "orderTypeName",
              o.location_text AS "locationText",
              o.intention_served_at AS "intentionServedAt",
              o.representations_close_on AS "representationsCloseOn",
              (o.stage = 'intention' AND o.representations_close_on IS NOT NULL
                 AND o.representations_close_on >= current_date) AS "representationsOpen",
              o.given_at AS "givenAt",
              COALESCE(o.extended_to, o.comply_by) AS "complyBy",
              o.is_emergency AS "isEmergency",
              COALESCE((SELECT sum(COALESCE(fc.balance, 0)) FROM property.order_work w
                          JOIN property.fee_charge fc ON fc.id = w.fee_charge_id
                         WHERE w.order_id = o.id AND fc.status IN ('outstanding','part_paid')), 0) AS outstanding
         FROM property.regulatory_order o
         JOIN property.order_type t ON t.id = o.order_type_id
        WHERE o.customer_id = $1
        ORDER BY COALESCE(o.given_at, o.intention_served_at, o.created_at) DESC`, [p.customerId]);
  }

  private async ownOrder(council: string, p: PortalPrincipal, id: string) {
    /* The switch is asserted on the OWNERSHIP helper rather than on each route,
       so a council that has switched the resident side off cannot be reached
       through any of them, including one added next year that forgets to ask. */
    await this.assertModuleEnabled(council, 'orders', 'Orders and notices');
    const [row] = await this.tenant.query<any>(council,
      `SELECT o.*, t.name AS order_type_name
         FROM property.regulatory_order o JOIN property.order_type t ON t.id = o.order_type_id
        WHERE o.id = $1 AND o.customer_id = $2`, [id, p.customerId]);
    if (!row) throw new NotFoundException('That order is not on your account');
    return row;
  }

  async myOrder(council: string, p: PortalPrincipal, id: string) {
    const o = await this.ownOrder(council, p, id);
    const [reps, insp, work, settings] = await Promise.all([
      /* Their own representations, with what the council made of each one. The
         consideration note is the council's reasoning on what this person said,
         addressed to them, so it is theirs to read. */
      this.tenant.query(council,
        `SELECT id, channel, made_at AS "madeAt", detail, is_late AS "isLate",
                considered_at AS "consideredAt", consideration_note AS "considerationNote"
           FROM property.order_representation WHERE order_id = $1 ORDER BY made_at`, [id]),
      /* What the council found when it came and looked, which is the basis of
         anything it says next about compliance. The officer's name is left out:
         what matters to the recipient is the finding and the date. */
      this.tenant.query(council,
        `SELECT inspected_on AS "inspectedOn", found, detail
           FROM property.order_inspection WHERE order_id = $1 ORDER BY inspected_on DESC`, [id]),
      this.tenant.query(council,
        `SELECT w.description, w.carried_out_on AS "carriedOutOn", w.cost,
                fc.charge_number AS "chargeNumber", COALESCE(fc.balance, 0) AS outstanding
           FROM property.order_work w
           LEFT JOIN property.fee_charge fc ON fc.id = w.fee_charge_id
          WHERE w.order_id = $1 ORDER BY w.carried_out_on`, [id]),
      this.tenant.query<any>(council,
        `SELECT appeal_window_days AS "appealWindowDays", appeal_wording AS "appealWording",
                recovery_wording AS "recoveryWording", portal_representations AS "portalRepresentations"
           FROM property.order_settings WHERE id = 1`),
    ]);
    const s = (settings as any[])[0] || {};
    const open = o.stage === 'intention' && o.representations_close_on
      && String(o.representations_close_on).slice(0, 10) >= new Date().toISOString().slice(0, 10);
    return {
      id: o.id, orderNumber: o.order_number, stage: o.stage, compliance: o.compliance,
      orderTypeName: o.order_type_name, act: o.act, provision: o.provision,
      requiresWhat: o.requires_what,
      locationText: o.location_text,
      recipientName: o.recipient_name, recipientRole: o.recipient_role,
      /* THE GROUNDS, THE TERMS AND THE REASONS are the document. The recipient
         was served all three, so there is nothing to withhold and a portal that
         showed only "an order was given" would be making them ring up to be
         read their own order back. */
      grounds: o.grounds,
      terms: o.stage === 'given' ? o.terms : o.proposed_terms,
      isProposal: o.stage === 'intention',
      reasons: o.reasons,
      isEmergency: o.is_emergency, emergencyGrounds: o.emergency_grounds,
      intentionServedAt: o.intention_served_at,
      representationsCloseOn: o.representations_close_on,
      representationsOpen: !!open,
      canMakeRepresentation: !!open && s.portalRepresentations !== false,
      modificationDetail: o.modification_detail,
      givenAt: o.given_at, complyBy: o.extended_to || o.comply_by,
      extendedTo: o.extended_to, extensionReason: o.extension_reason,
      compliedAt: o.complied_at,
      withdrawnAt: o.withdrawn_at, withdrawalReason: o.withdrawal_reason,
      revokedAt: o.revoked_at, revocationReason: o.revocation_reason,
      notGivenAt: o.not_given_at, notGivenReason: o.not_given_reason,
      appealLodgedAt: o.appeal_lodged_at, appealOutcome: o.appeal_outcome,
      representations: reps, inspections: insp, work,
      appealWindowDays: s.appealWindowDays || null,
      appealWording: s.appealWording || null,
      recoveryWording: s.recoveryWording || null,
    };
  }

  /**
   * The recipient makes representations in the app.
   *
   * REFUSED ONCE THE PERIOD HAS CLOSED, and the refusal says so with the date
   * rather than accepting it silently and leaving them thinking they have
   * answered. A council that wants to take a late one still can: it is entered
   * at the counter and recorded as late, which is the council's decision to
   * make and not the app's.
   */
  async addOrderRepresentation(council: string, p: PortalPrincipal, id: string, dto: any) {
    const o = await this.ownOrder(council, p, id);
    const detail = String(dto?.detail ?? '').trim();
    if (!detail) throw new BadRequestException('Write what you would like the council to consider.');
    if (detail.length > 8000) throw new BadRequestException('That is longer than this form can take. Please shorten it, or send it to the council directly.');
    const [s] = await this.tenant.query<any>(council,
      `SELECT portal_representations AS "portalRepresentations" FROM property.order_settings WHERE id = 1`);
    if (s && s.portalRepresentations === false) {
      throw new BadRequestException(
        'The council is not taking representations through the app. Contact the council directly and quote '
        + `${o.order_number}.`);
    }
    if (o.stage !== 'intention') {
      throw new BadRequestException(
        o.stage === 'given'
          ? `${o.order_number} has already been given, so the time for representations has passed. If you believe the `
            + 'order should not have been given, contact the council: an order may be appealed to the Land and '
            + 'Environment Court.'
          : `${o.order_number} is closed, so there is nothing to make representations about.`);
    }
    const close = o.representations_close_on ? String(o.representations_close_on).slice(0, 10) : null;
    if (!close) {
      throw new BadRequestException(
        `No notice of intention has been served on ${o.order_number} yet, so the period for representations has not `
        + 'started.');
    }
    if (close < new Date().toISOString().slice(0, 10)) {
      throw new BadRequestException(
        `The period for representations on ${o.order_number} closed on ${close}. Contact the council if you would `
        + 'still like something considered: the council can take a late representation, and it will be recorded as a '
        + 'late one.');
    }
    return this.tenant.withUser(council, null, async (c) => {
      const [row] = (await c.query(
        `INSERT INTO property.order_representation
           (order_id, made_by_name, channel, detail, customer_id)
         VALUES ($1,$2,'portal',$3,$4) RETURNING id`,
        [id, p.name || 'The recipient', detail, p.customerId])).rows;
      await c.query(
        `INSERT INTO property.order_event (order_id, kind, detail, officer_name)
         VALUES ($1,'representation',$2,NULL)`,
        [id, `Representation received through the resident app from ${p.name || 'the recipient'}.`]);
      return {
        ok: true, id: row.id,
        note: 'The council has it. It has to consider what you have said before it decides whether to give the order, '
          + `and the period closes on ${close}.`,
      };
    });
  }

  /** What is owed on an order, in the shape every payable thing here uses. */
  async myOrderFees(council: string, p: PortalPrincipal, id: string) {
    const o = await this.ownOrder(council, p, id);
    const rows = await this.tenant.query<any>(council,
      `SELECT w.id AS "workId", w.description, fc.id AS "feeChargeId", fc.charge_number AS "chargeNumber",
              fc.amount, COALESCE(fc.amount_paid, 0) AS "amountPaid", COALESCE(fc.balance, 0) AS outstanding
         FROM property.order_work w
         JOIN property.fee_charge fc ON fc.id = w.fee_charge_id
        WHERE w.order_id = $1 AND fc.status IN ('outstanding','part_paid')
        ORDER BY w.carried_out_on`, [id]);
    const outstanding = rows.reduce((t, r) => t + (Number(r.outstanding) || 0), 0);
    const pct = await this.animalCardSurchargePct(council);
    return {
      orderId: o.id, orderNumber: o.order_number,
      lines: rows, outstanding,
      canPay: outstanding > 0,
      whyNot: outstanding > 0 ? null : 'There is nothing to pay on this order.',
      /* A SURCHARGE APPLIES HERE, on the same reasoning as a registration and
         not a penalty: this is the recovery of what work actually cost the
         council, which is a debt for a service rather than a figure fixed by
         regulation, so recovering the merchant fee on it is ordinary. Shown
         before the card form, never only on the receipt. */
      cardSurchargePct: pct,
      surcharge: pct > 0 ? Math.round(outstanding * pct) / 100 : 0,
      totalToCharge: Math.round((outstanding + (pct > 0 ? outstanding * pct / 100 : 0)) * 100) / 100,
    };
  }

  /** The recipient pays what the council's work cost. */
  async payOrder(council: string, p: PortalPrincipal, id: string, dto: any) {
    const fin = await this.myOrderFees(council, p, id);
    if (!fin.canPay) throw new BadRequestException(fin.whyNot || 'There is nothing to pay on this order.');
    const owing = Number(fin.outstanding);
    if (dto?.amount != null && dto.amount !== '' && Math.abs(Number(dto.amount) - owing) > 0.005) {
      throw new BadRequestException(`This is paid in full. The amount outstanding is $${owing.toFixed(2)}.`);
    }
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');
    const auth = await this.gateway.authoriseCard(council, {
      gatewayCode: dto.gateway || dto.gatewayCode || undefined,
      amount: Number(fin.totalToCharge),
      cardNumber: pan, ...hosted, cvn: dto.cvn || dto.cvv,
      expiryMonth: dto.expiryMonth || dto.mm, expiryYear: dto.expiryYear || dto.yy,
      cardHolder: dto.cardHolder || p.name,
      crn: fin.orderNumber, reference: fin.orderNumber,
    });
    const receipts: any[] = [];
    let first = true;
    for (const line of fin.lines) {
      const common = {
        feeChargeId: line.feeChargeId, amount: Number(line.outstanding), method: 'card',
        customerId: p.customerId, cardHolder: dto.cardHolder || p.name,
        moduleCode: 'orders', sourceRecordId: id,
        regarding: `${fin.orderNumber} · recovery of the cost of work carried out by the council`,
        paymentFor: `Order — ${fin.orderNumber}`,
        crn: fin.orderNumber,
        gatewayCode: auth.gatewayCode, cardType: auth.cardType, cardLast4: auth.cardLast4,
        responseCode: auth.responseCode, responseText: auth.responseText,
        surchargeAmount: first ? fin.surcharge : 0,
        notes: 'Paid by the recipient in the app',
      };
      if (!auth.approved) {
        await this.payments.takePayment(council, null, { ...common, status: 'declined' });
        throw new BadRequestException(auth.responseText || 'The card was declined.');
      }
      receipts.push(await this.payments.takePayment(council, null, {
        ...common, authCode: (auth as any).authCode || null, bankReceipt: (auth as any).bankReceipt || null,
      }));
      first = false;
    }
    return {
      ok: true, orderNumber: fin.orderNumber, amount: owing,
      surcharge: fin.surcharge, charged: fin.totalToCharge,
      councilReceipt: receipts[0]?.councilReceipt || null,
      cardType: auth.cardType, cardLast4: auth.cardLast4,
    };
  }

  /* ===========================================================================
   * REGULATED PREMISES, as the proprietor sees them.
   *
   * ---- WHY THIS IS HERE AT ALL ----------------------------------------------
   * A business that gets a score has seven days to ask the council to review it.
   * Seven days is short enough that the afternoon spent finding the right form
   * is a material part of it, so the proprietor reads the inspection, sees the
   * window and the date it closes, and asks for the review in the app. What they
   * write lands on the register as the submission the council's reasons have to
   * answer.
   *
   * ---- WHAT IS PROJECTED, AND WHY IT IS MORE THAN YOU MIGHT EXPECT ----------
   * THE FINDINGS, each with its points and whether it was critical. This looks
   * like a lot to give a business, and it is exactly what they were already
   * given: the officer leaves the report on the premises, and the whole of the
   * scheme rests on the proprietor being able to see what cost them the points.
   * A portal that showed "3 stars" and nothing else would be one where the only
   * way to find out why is to ring up and be read the report back, inside a
   * seven-day window.
   *
   * ---- WHAT IS DELIBERATELY NOT PROJECTED ----------------------------------
   * THE OFFICER'S NAME, on the same reasoning as an order and a penalty notice:
   * the finding and the date are what the business needs, and the name of the
   * person who wrote it is how an argument about a score becomes an argument
   * about a person.
   *
   * `notes`, which is the council's internal file note and not part of the
   * report that was left on the premises.
   *
   * THE COMPLAINANT, and here there is nothing to withhold because there is
   * nothing stored: `property.premises_inspection` has no complainant column and
   * no link to the service request that prompted the visit. A complaint
   * inspection is projected as one, because a business told an officer was
   * responding to a complaint is a business that knows what to fix, but the
   * question "who complained?" has no answer on this file to leak.
   *
   * ANOTHER BUSINESS'S RATING. Every read here is scoped to the signed-in
   * proprietor's customer_id. The list of ratings a council may publish is
   * prepared on the STAFF side, by a council that then publishes it itself; it
   * is not reachable from the portal, because a resident endpoint that returned
   * every premises in the area would be a public register wearing a login.
   * ========================================================================= */
  async myPremises(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'health', 'Food and health inspections');
    return this.tenant.query(council,
      `SELECT pr.id, pr.premises_number AS "premisesNumber", pr.trading_name AS "tradingName",
              pr.premises_kind AS "premisesKind", pr.status,
              COALESCE(prop.formatted_address, pr.address_text) AS address,
              pr.in_rating_scheme AS "inRatingScheme",
              live.id AS "ratingInspectionId", live.stars, live.rating_band AS "ratingBand",
              live.inspected_on AS "ratedOn",
              (live.certificate_issued_at IS NOT NULL
                 AND live.certificate_returned_at IS NULL) AS "certificateIssued"
         FROM property.premises pr
         LEFT JOIN property.property prop ON prop.id = pr.property_id
         LEFT JOIN property.premises_inspection live
                ON live.premises_id = pr.id AND live.stars IS NOT NULL
                   AND live.rating_superseded_at IS NULL
        WHERE pr.customer_id = $1
        ORDER BY pr.status, pr.trading_name`, [p.customerId]);
  }

  private async ownPremises(council: string, p: PortalPrincipal, id: string) {
    /* The switch is asserted on the OWNERSHIP helper rather than on each route,
       so a council that has switched the resident side off cannot be reached
       through any of them, including one added next year that forgets to ask. */
    await this.assertModuleEnabled(council, 'health', 'Food and health inspections');
    const [row] = await this.tenant.query<any>(council,
      `SELECT pr.*, COALESCE(prop.formatted_address, pr.address_text) AS address
         FROM property.premises pr
         LEFT JOIN property.property prop ON prop.id = pr.property_id
        WHERE pr.id = $1 AND pr.customer_id = $2`, [id, p.customerId]);
    if (!row) throw new NotFoundException('That premises is not on your account');
    return row;
  }

  async myPremisesDetail(council: string, p: PortalPrincipal, id: string) {
    const pr = await this.ownPremises(council, p, id);
    const [inspections, items, reviews, settings] = await Promise.all([
      this.tenant.query<any>(council,
        `SELECT i.id, i.inspection_number AS "inspectionNumber", i.kind, i.announced,
                i.inspected_on AS "inspectedOn", i.points, i.critical_failure AS "criticalFailure",
                i.stars, i.rating_band AS "ratingBand", i.detail,
                i.certificate_issued_at AS "certificateIssuedAt",
                i.certificate_returned_at AS "certificateReturnedAt",
                i.rating_superseded_at AS "ratingSupersededAt",
                i.next_due_on AS "nextDueOn"
           FROM property.premises_inspection i
          WHERE i.premises_id = $1
          ORDER BY i.inspected_on DESC, i.created_at DESC`, [id]),
      this.tenant.query<any>(council,
        `SELECT it.inspection_id AS "inspectionId", it.area_code AS "areaCode", it.detail,
                it.points, it.is_critical AS "isCritical",
                it.rectify_by AS "rectifyBy", it.rectified_on AS "rectifiedOn"
           FROM property.premises_inspection_item it
           JOIN property.premises_inspection i ON i.id = it.inspection_id
          WHERE i.premises_id = $1
          ORDER BY it.is_critical DESC, it.points DESC, it.area_code`, [id]),
      /* Their own review requests and what the council made of each one. The
         reasons are the council's answer to this business's own submission,
         addressed to them, so they are theirs to read. The name of the officer
         who DECIDED it is left out for the same reason the inspector's is. */
      this.tenant.query<any>(council,
        `SELECT r.id, r.inspection_id AS "inspectionId", r.requested_at AS "requestedAt",
                r.ground, r.submission, r.decided_at AS "decidedAt", r.outcome,
                r.new_stars AS "newStars", r.reasons
           FROM property.premises_rating_review r
           JOIN property.premises_inspection i ON i.id = r.inspection_id
          WHERE i.premises_id = $1
          ORDER BY r.requested_at DESC`, [id]),
      this.tenant.query<any>(council,
        `SELECT scheme_name AS "schemeName", review_window_days AS "reviewWindowDays",
                review_target_days AS "reviewTargetDays", portal_reviews AS "portalReviews",
                return_wording AS "returnWording"
           FROM property.premises_settings WHERE id = 1`),
    ]);
    const s = settings[0] || {};
    const byInspection = new Map<string, any[]>();
    for (const it of items) {
      if (!byInspection.has(it.inspectionId)) byInspection.set(it.inspectionId, []);
      byInspection.get(it.inspectionId)!.push({
        areaCode: it.areaCode, detail: it.detail, points: it.points,
        isCritical: it.isCritical, rectifyBy: it.rectifyBy, rectifiedOn: it.rectifiedOn,
      });
    }
    const window = Number(s.reviewWindowDays ?? 7);
    const today = new Date().toISOString().slice(0, 10);
    const openReview = reviews.find((r) => !r.decidedAt) || null;
    const live = inspections.find((i) => i.stars !== null && !i.ratingSupersededAt) || null;
    /* WHETHER THEY CAN ASK FOR A REVIEW is computed here and said on the screen
       rather than discovered by a refusal, because the window is seven days and
       a business that spends two of them finding out it was allowed has lost
       two. The module decides it again when the request arrives: this is what
       the screen says, not what the rule is. */
    let closesOn: string | null = null;
    let canRequestReview = false;
    let whyNotReview: string | null = null;
    if (!live) {
      whyNotReview = 'There is no current score on this premises to review.';
    } else {
      const d = new Date(`${String(live.inspectedOn).slice(0, 10)}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + window);
      closesOn = d.toISOString().slice(0, 10);
      if (s.portalReviews === false) {
        whyNotReview = 'The council is not taking review requests through the app. Contact the council directly and '
          + `quote ${live.inspectionNumber}.`;
      } else if (openReview) {
        whyNotReview = 'A review of this score is already with the council.';
      } else if (closesOn < today) {
        whyNotReview = `The period for asking the council to review this score closed on ${closesOn}, ${window} days `
          + 'after the inspection. What you can still do is ask for a rating review inspection, which you pay for, or '
          + 'wait for the next routine inspection.';
      } else {
        canRequestReview = true;
      }
    }
    return {
      id: pr.id, premisesNumber: pr.premises_number, tradingName: pr.trading_name,
      premisesKind: pr.premises_kind, status: pr.status, address: pr.address,
      proprietorName: pr.proprietor_name, abn: pr.abn,
      inRatingScheme: pr.in_rating_scheme,
      /* WHETHER THE COUNCIL MAY PUBLISH THIS RATING, shown to the proprietor
         because it is their own agreement and they are entitled to see what it
         currently says. It is READ-ONLY here: consent is given to the council
         and recorded by an officer, not toggled in an app, and a product that
         let it be switched off from a phone the week a premises scored badly
         would have built an opt-out rather than a scheme. */
      publishConsent: pr.publish_consent,
      nextDueOn: pr.next_due_on,
      schemeName: s.schemeName || null,
      stars: live ? live.stars : null,
      ratingBand: live ? live.ratingBand : null,
      ratedOn: live ? live.inspectedOn : null,
      ratingInspectionId: live ? live.id : null,
      certificateIssued: !!(live && live.certificateIssuedAt && !live.certificateReturnedAt),
      certificateIssuedAt: live ? live.certificateIssuedAt : null,
      /* A CERTIFICATE HAS NO EXPIRY DATE and the app says so, because the
         obvious reading of a certificate with no date on it is that it has
         lapsed. It stands until the next inspection that produces a rating. */
      certificateNote: live && live.certificateIssuedAt && !live.certificateReturnedAt
        ? 'This certificate has no expiry date. It stands until the next inspection that produces a rating.'
        : null,
      returnWording: s.returnWording || null,
      inspections: inspections.map((i) => ({ ...i, findings: byInspection.get(i.id) || [] })),
      reviews,
      reviewWindowDays: window,
      reviewTargetDays: Number(s.reviewTargetDays ?? 10),
      reviewClosesOn: closesOn,
      canRequestReview,
      whyNotReview,
    };
  }

  /**
   * The proprietor asks the council to review a score.
   *
   * Handed to the health module rather than written here. The seven-day window,
   * the four grounds a review may be asked on, the refusal of a second open
   * review and the warning that the rating may go DOWN are all the module's, and
   * a copy of them in the portal would be the copy that drifted the first time a
   * council changed the window. What the portal adds is the two things only it
   * knows: that this premises is on this signed-in proprietor's account, and
   * that the request is theirs rather than an officer's.
   */
  async requestPremisesReview(council: string, p: PortalPrincipal, id: string, dto: any) {
    const pr = await this.ownPremises(council, p, id);
    const [s] = await this.tenant.query<any>(council,
      `SELECT portal_reviews AS "portalReviews" FROM property.premises_settings WHERE id = 1`);
    if (s && s.portalReviews === false) {
      throw new BadRequestException(
        'The council is not taking review requests through the app. Contact the council directly and quote '
        + `${pr.premises_number}.`);
    }
    const [live] = await this.tenant.query<any>(council,
      `SELECT id, inspection_number AS "inspectionNumber"
         FROM property.premises_inspection
        WHERE premises_id = $1 AND stars IS NOT NULL AND rating_superseded_at IS NULL`, [id]);
    if (!live) {
      throw new BadRequestException(
        `There is no current score on ${pr.trading_name} to review. A score is given at a routine, initial or rating `
        + 'review inspection.');
    }
    const submission = String(dto?.submission ?? '').trim();
    if (submission.length > 8000) {
      throw new BadRequestException(
        'That is longer than this form can take. Please shorten it, or send it to the council directly.');
    }
    return this.health.requestReview(council, null, null, live.id, {
      /* The signed-in proprietor is who is asking, and the customer id goes on
         the review so the council can see it came from the account rather than
         over the counter. Neither is taken from the request body: a review whose
         author is whatever name the app posted is a review anybody could file in
         somebody else's name. */
      requestedByName: p.name || pr.proprietor_name || pr.trading_name,
      ground: dto?.ground,
      submission,
      customerId: p.customerId,
    });
  }

  /** What is owed on a premises, in the shape every payable thing here uses. */
  async myPremisesFees(council: string, p: PortalPrincipal, id: string) {
    const pr = await this.ownPremises(council, p, id);
    const rows = await this.tenant.query<any>(council,
      `SELECT i.id AS "inspectionId", i.inspection_number AS "inspectionNumber", i.kind,
              fc.id AS "feeChargeId", fc.charge_number AS "chargeNumber",
              fc.amount, COALESCE(fc.amount_paid, 0) AS "amountPaid",
              COALESCE(fc.balance, 0) AS outstanding
         FROM property.premises_inspection i
         JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
        WHERE i.premises_id = $1 AND fc.status IN ('outstanding','part_paid')
        ORDER BY i.inspected_on`, [id]);
    const outstanding = rows.reduce((t, r) => t + (Number(r.outstanding) || 0), 0);
    const pct = await this.animalCardSurchargePct(council);
    return {
      premisesId: pr.id, premisesNumber: pr.premises_number, tradingName: pr.trading_name,
      lines: rows, outstanding,
      canPay: outstanding > 0,
      whyNot: outstanding > 0 ? null : 'There is nothing to pay on this premises.',
      /* A SURCHARGE APPLIES, on the same reasoning as a registration and not a
         penalty: an inspection fee is a charge for a service the council
         performed, not a figure fixed by regulation, so recovering the merchant
         fee on it is ordinary. Shown before the card form, never only on the
         receipt. */
      cardSurchargePct: pct,
      surcharge: pct > 0 ? Math.round(outstanding * pct) / 100 : 0,
      totalToCharge: Math.round((outstanding + (pct > 0 ? outstanding * pct / 100 : 0)) * 100) / 100,
    };
  }

  /** The proprietor pays an inspection charge. */
  async payPremises(council: string, p: PortalPrincipal, id: string, dto: any) {
    const fin = await this.myPremisesFees(council, p, id);
    if (!fin.canPay) throw new BadRequestException(fin.whyNot || 'There is nothing to pay on this premises.');
    const owing = Number(fin.outstanding);
    if (dto?.amount != null && dto.amount !== '' && Math.abs(Number(dto.amount) - owing) > 0.005) {
      throw new BadRequestException(`This is paid in full. The amount outstanding is $${owing.toFixed(2)}.`);
    }
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');
    const auth = await this.gateway.authoriseCard(council, {
      gatewayCode: dto.gateway || dto.gatewayCode || undefined,
      amount: Number(fin.totalToCharge),
      cardNumber: pan, ...hosted, cvn: dto.cvn || dto.cvv,
      expiryMonth: dto.expiryMonth || dto.mm, expiryYear: dto.expiryYear || dto.yy,
      cardHolder: dto.cardHolder || p.name,
      crn: fin.premisesNumber, reference: fin.premisesNumber,
    });
    const receipts: any[] = [];
    let first = true;
    for (const line of fin.lines) {
      const common = {
        feeChargeId: line.feeChargeId, amount: Number(line.outstanding), method: 'card',
        customerId: p.customerId, cardHolder: dto.cardHolder || p.name,
        moduleCode: 'health', sourceRecordId: id,
        regarding: `${fin.premisesNumber} · ${fin.tradingName} · inspection fee`,
        paymentFor: `Premises — ${fin.premisesNumber}`,
        crn: fin.premisesNumber,
        gatewayCode: auth.gatewayCode, cardType: auth.cardType, cardLast4: auth.cardLast4,
        responseCode: auth.responseCode, responseText: auth.responseText,
        surchargeAmount: first ? fin.surcharge : 0,
        notes: 'Paid by the proprietor in the app',
      };
      if (!auth.approved) {
        await this.payments.takePayment(council, null, { ...common, status: 'declined' });
        throw new BadRequestException(auth.responseText || 'The card was declined.');
      }
      receipts.push(await this.payments.takePayment(council, null, {
        ...common, authCode: (auth as any).authCode || null, bankReceipt: (auth as any).bankReceipt || null,
      }));
      first = false;
    }
    return {
      ok: true, premisesNumber: fin.premisesNumber, amount: owing,
      surcharge: fin.surcharge, charged: fin.totalToCharge,
      councilReceipt: receipts[0]?.councilReceipt || null,
      cardType: auth.cardType, cardLast4: auth.cardLast4,
    };
  }

  /* ===========================================================================
   * SWIMMING POOLS AND FIRE SAFETY, FROM THE OWNER'S SIDE
   *
   * What these answer is the question the counter actually gets: WHEN IS MINE
   * DUE, and does the council think I am compliant. That is the whole of the
   * value here, and it is why the pool list leads with the certificate expiry
   * and the building list leads with the statement due date.
   *
   * WHAT IS WITHHELD, and why each one:
   *
   * THE OFFICER'S NAME on a pool inspection, on the same reasoning the
   * inspections module uses: the owner gets every finding, each with what does
   * not comply and the steps required, and does not get the name of the person
   * who stood at their gate. The CERTIFIER'S name is DIFFERENT and IS given,
   * because the owner engaged them and already knows it, and because on a
   * certifier's inspection the certifier is the author of the instrument rather
   * than an officer of the council.
   *
   * THE EXEMPTION GROUNDS AND WHO GRANTED THEM. That an exemption exists and
   * when it falls to be reviewed is the owner's business and is given. The
   * council's reasoning and the name of the manager who signed it are the
   * council's own record of a decision, projected as the bare fact of it.
   *
   * THE COUNCIL'S INTERNAL FILE NOTE on either register ("dog on site", "gate
   * through the garage"), and the staff checks run against a statement. A
   * resident is told the statement was RETURNED and the reason that was sent to
   * them; they are not handed the officer's working list.
   *
   * ANOTHER OWNER'S ANYTHING. Every read is scoped to the signed-in customer_id
   * through `ownPool` / `ownFireBuilding`, and the module switch is asserted on
   * those helpers rather than on each route, so a route added next year that
   * forgets to ask is still covered.
   *
   * AND NOTHING HERE ASSERTS WHAT THE LAW SAYS. The resident is shown dates,
   * findings and the council's own wording; no provision, penalty or threshold
   * is printed at a resident, because the published sources this module was
   * built against disagree with each other and the council is the one entitled
   * to make the statement.
   * ========================================================================= */
  async myPools(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'pools', 'Swimming pools');
    return this.tenant.query(council,
      `SELECT pl.id, pl.pool_number AS "poolNumber", pl.pool_kind AS "poolKind", pl.status,
              COALESCE(prop.formatted_address, pl.address_text) AS address,
              pl.state_register_ref AS "stateRegisterRef",
              pl.next_due_on AS "nextDueOn",
              (pl.exempt_at IS NOT NULL) AS exempt,
              pl.exemption_review_on AS "exemptionReviewOn",
              live.certificate_number AS "certificateNumber",
              live.certificate_expires_on AS "certificateExpiresOn",
              (live.id IS NOT NULL AND live.certificate_expires_on >= current_date) AS "certificateCurrent",
              (SELECT count(*)::int FROM property.pool_inspection i
                 JOIN property.pool_defect d ON d.inspection_id = i.id
                WHERE i.pool_id = pl.id AND d.rectified_on IS NULL) AS "openMatters"
         FROM property.pool pl
         LEFT JOIN property.property prop ON prop.id = pl.property_id
         LEFT JOIN property.pool_inspection live
                ON live.pool_id = pl.id AND live.certificate_issued_at IS NOT NULL
                   AND live.certificate_superseded_at IS NULL
        WHERE pl.customer_id = $1
        ORDER BY pl.status, pl.pool_number`, [p.customerId]);
  }

  private async ownPool(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'pools', 'Swimming pools');
    const [row] = await this.tenant.query<any>(council,
      `SELECT pl.*, COALESCE(prop.formatted_address, pl.address_text) AS address
         FROM property.pool pl
         LEFT JOIN property.property prop ON prop.id = pl.property_id
        WHERE pl.id = $1 AND pl.customer_id = $2`, [id, p.customerId]);
    if (!row) throw new NotFoundException('That pool is not on your account');
    return row;
  }

  async myPoolDetail(council: string, p: PortalPrincipal, id: string) {
    const pl = await this.ownPool(council, p, id);
    const [inspections, defects, settings] = await Promise.all([
      this.tenant.query<any>(council,
        `SELECT i.id, i.inspection_number AS "inspectionNumber", i.reason,
                i.inspected_on AS "inspectedOn", i.issued_by AS "issuedBy",
                i.certifier_name AS "certifierName",
                i.outcome, i.significant_risk AS "significantRisk",
                i.certificate_number AS "certificateNumber",
                i.certificate_expires_on AS "certificateExpiresOn",
                i.certificate_superseded_at AS "certificateSupersededAt",
                i.rectify_by AS "rectifyBy", i.detail
           FROM property.pool_inspection i
          WHERE i.pool_id = $1
          ORDER BY i.inspected_on DESC, i.created_at DESC`, [id]),
      this.tenant.query<any>(council,
        `SELECT d.inspection_id AS "inspectionId", d.area,
                d.what_does_not_comply AS "whatDoesNotComply", d.steps_required AS "stepsRequired",
                d.is_significant AS "isSignificant",
                d.rectify_by AS "rectifyBy", d.rectified_on AS "rectifiedOn"
           FROM property.pool_defect d
           JOIN property.pool_inspection i ON i.id = d.inspection_id
          WHERE i.pool_id = $1
          ORDER BY d.is_significant DESC, d.created_at`, [id]),
      this.tenant.query<any>(council,
        `SELECT certificate_months AS "certificateMonths", rectify_days AS "rectifyDays",
                certificate_wording AS "certificateWording"
           FROM property.pool_fire_settings WHERE id = 1`),
    ]);
    const byInspection = new Map<string, any[]>();
    for (const d of defects) {
      if (!byInspection.has(d.inspectionId)) byInspection.set(d.inspectionId, []);
      byInspection.get(d.inspectionId)!.push({
        area: d.area, whatDoesNotComply: d.whatDoesNotComply, stepsRequired: d.stepsRequired,
        isSignificant: d.isSignificant, rectifyBy: d.rectifyBy, rectifiedOn: d.rectifiedOn,
      });
    }
    const s = settings[0] || {};
    const live = inspections.find((i) => i.certificateNumber && !i.certificateSupersededAt) || null;
    const now = new Date().toISOString().slice(0, 10);
    return {
      id: pl.id, poolNumber: pl.pool_number, poolKind: pl.pool_kind, status: pl.status,
      address: pl.address, barrierDetail: pl.barrier_detail,
      stateRegisterRef: pl.state_register_ref, registeredOn: pl.registered_on,
      registered: !!String(pl.state_register_ref || '').trim(),
      nextDueOn: pl.next_due_on,
      /* The bare fact of the exemption and its review date. NOT the grounds the
         council recorded and NOT the name of whoever granted it. */
      exempt: !!pl.exempt_at, exemptionReviewOn: pl.exemption_review_on,
      certificate: live
        ? {
          number: live.certificateNumber, expiresOn: live.certificateExpiresOn,
          current: String(live.certificateExpiresOn).slice(0, 10) >= now,
          issuedBy: live.issuedBy, certifierName: live.certifierName,
        }
        : null,
      inspections: inspections.map((i) => ({
        id: i.id, inspectionNumber: i.inspectionNumber, reason: i.reason,
        inspectedOn: i.inspectedOn, issuedBy: i.issuedBy,
        /* The certifier IS named; the council's officer is NOT. The owner
           engaged the certifier and already knows who they were. */
        certifierName: i.issuedBy === 'certifier' ? i.certifierName : null,
        outcome: i.outcome, significantRisk: i.significantRisk,
        certificateNumber: i.certificateNumber,
        certificateExpiresOn: i.certificateExpiresOn,
        rectifyBy: i.rectifyBy, detail: i.detail,
        matters: byInspection.get(i.id) || [],
      })),
      openMatters: defects.filter((d) => !d.rectifiedOn).length,
      certificateMonths: s.certificateMonths ?? null,
      rectifyDays: s.rectifyDays ?? null,
      councilWording: s.certificateWording || null,
      /* Said to the owner in plain words, because it is the single commonest
         misunderstanding at the counter and it costs a council a phone call
         every time: registering the pool and having it certified are two
         different things, and the first is the owner's own job. */
      registrationNote: String(pl.state_register_ref || '').trim()
        ? 'Your pool is recorded on the NSW Swimming Pool Register with the number shown. Registering it is separate '
          + 'from having the barrier certified.'
        : 'The council has no NSW Swimming Pool Register number for this pool. Registering a pool is the owner’s own '
          + 'duty, it is separate from having the barrier inspected, and a certificate of compliance cannot be issued '
          + 'until it is done. If you have registered it, let the council know the number.',
    };
  }

  async myFireBuildings(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'fire_safety', 'Fire safety');
    return this.tenant.query(council,
      `SELECT b.id, b.building_number AS "buildingNumber", b.name, b.status,
              COALESCE(prop.formatted_address, b.address_text) AS address,
              b.statement_due_on AS "statementDueOn",
              (b.statement_due_on IS NOT NULL AND b.statement_due_on < current_date) AS overdue,
              (SELECT count(*)::int FROM property.fire_safety_measure m WHERE m.building_id = b.id) AS measures,
              (SELECT count(*)::int FROM property.fire_safety_measure m
                WHERE m.building_id = b.id AND m.supplementary_months IS NOT NULL) AS "criticalMeasures",
              (SELECT max(s.statement_date) FROM property.fire_safety_statement s
                WHERE s.building_id = b.id AND s.kind = 'annual' AND s.accepted_at IS NOT NULL) AS "lastAcceptedOn"
         FROM property.fire_safety_building b
         LEFT JOIN property.property prop ON prop.id = b.property_id
        WHERE b.customer_id = $1
        ORDER BY b.status, b.name`, [p.customerId]);
  }

  private async ownFireBuilding(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'fire_safety', 'Fire safety');
    const [row] = await this.tenant.query<any>(council,
      `SELECT b.*, COALESCE(prop.formatted_address, b.address_text) AS address
         FROM property.fire_safety_building b
         LEFT JOIN property.property prop ON prop.id = b.property_id
        WHERE b.id = $1 AND b.customer_id = $2`, [id, p.customerId]);
    if (!row) throw new NotFoundException('That building is not on your account');
    return row;
  }

  async myFireBuildingDetail(council: string, p: PortalPrincipal, id: string) {
    const b = await this.ownFireBuilding(council, p, id);
    const [measures, statements, settings] = await Promise.all([
      this.tenant.query<any>(council,
        `SELECT id, measure, standard_of_performance AS "standardOfPerformance",
                is_critical AS "isCritical", supplementary_months AS "supplementaryMonths"
           FROM property.fire_safety_measure WHERE building_id = $1 ORDER BY seq, measure`, [id]),
      this.tenant.query<any>(council,
        `SELECT s.id, s.statement_number AS "statementNumber", s.kind,
                s.statement_date AS "statementDate",
                s.practitioner_name AS "practitionerName",
                s.practitioner_accreditation AS "practitionerAccreditation",
                s.signed_by_name AS "signedByName",
                s.received_at AS "receivedAt", s.received_how AS "receivedHow",
                s.accepted_at AS "acceptedAt", s.returned_at AS "returnedAt",
                s.returned_reason AS "returnedReason", s.covers_to AS "coversTo",
                s.frnsw_copy_confirmed AS "frnswCopyConfirmed",
                s.displayed_confirmed AS "displayedConfirmed"
           FROM property.fire_safety_statement s
          WHERE s.building_id = $1
          ORDER BY s.statement_date DESC, s.created_at DESC`, [id]),
      this.tenant.query<any>(council,
        `SELECT statement_months AS "statementMonths", annual_window_days AS "annualWindowDays",
                portal_lodgement AS "portalLodgement", overdue_wording AS "overdueWording"
           FROM property.pool_fire_settings WHERE id = 1`),
    ]);
    const s = settings[0] || {};
    const now = new Date().toISOString().slice(0, 10);
    return {
      id: b.id, buildingNumber: b.building_number, name: b.name, status: b.status,
      address: b.address, buildingClass: b.building_class,
      scheduleReference: b.schedule_reference, scheduleDated: b.schedule_dated,
      statementDueOn: b.statement_due_on,
      overdue: !!b.statement_due_on && String(b.statement_due_on).slice(0, 10) < now,
      measures, statements,
      statementMonths: s.statementMonths ?? null,
      assessmentWindowDays: s.annualWindowDays ?? null,
      canLodge: s.portalLodgement === true && b.status === 'active',
      councilWording: s.overdueWording || null,
      /* The owner is told what a statement has to carry BEFORE they get one,
         because the commonest reason a council sends one back is that it was
         signed by the person who assessed it, and that is a mistake made weeks
         earlier when the assessor was engaged. */
      whatItNeeds: (measures as any[]).length
        ? 'Each measure above has to be assessed by an accredited practitioner, who certifies it can perform to a '
          + 'standard no less than the one shown. You issue and sign the statement; the practitioner carries out the '
          + 'assessment. They are two different people, and a statement signed by its own assessor is the commonest '
          + 'reason one is sent back.'
        : 'The council has not yet recorded the measures on this building’s schedule, so it cannot tell you what a '
          + 'statement has to certify. Ask the council for the schedule before engaging a practitioner.',
    };
  }

  /** The owner lodges a statement through the app, where the council has turned
   *  that on. It is OFF by default, and the reason is on the staff settings
   *  screen: a statement is a signed instrument with a practitioner's
   *  accreditation on it, and a council that takes one through a web form
   *  without the document behind it has a record of a form rather than a
   *  statement. Where it is on, what arrives is LOGGED exactly as a posted one
   *  is, with the same checks, and it is NOT accepted. */
  async lodgeFireStatement(council: string, p: PortalPrincipal, id: string, dto: any) {
    const b = await this.ownFireBuilding(council, p, id);
    const [s] = await this.tenant.query<any>(council,
      `SELECT portal_lodgement AS allowed FROM property.pool_fire_settings WHERE id = 1`);
    if (s?.allowed !== true) {
      throw new ForbiddenException(
        'This council does not take fire safety statements through the app. Send the signed statement to the council '
        + 'the way its letter asks.');
    }
    if (b.status !== 'active') {
      throw new BadRequestException('The council does not hold a current fire safety schedule for this building.');
    }
    const r: any = await this.fireSafety.receive(council, null, p.name || 'the owner, in the app', id, {
      kind: dto?.kind || 'annual',
      statementDate: dto?.statementDate,
      assessedFrom: dto?.assessedFrom, assessedTo: dto?.assessedTo,
      practitionerName: dto?.practitionerName,
      practitionerAccreditation: dto?.practitionerAccreditation,
      practitionerScheme: dto?.practitionerScheme,
      signedByName: dto?.signedByName || p.name,
      signedCapacity: dto?.signedCapacity || 'owner',
      receivedHow: 'portal',
      receivedByName: p.name || null,
      frnswCopyConfirmed: dto?.frnswCopyConfirmed,
      displayedConfirmed: dto?.displayedConfirmed,
      measureIds: dto?.measureIds,
      detail: dto?.detail,
    });
    /* The resident is told it ARRIVED and that the council still has to accept
       it. The checks the council will run are NOT sent back: they are the
       officer's working list, and a resident shown them would be being asked to
       argue with a machine rather than with the council. */
    return {
      ok: true, statementNumber: r.statementNumber, statementDate: r.statementDate,
      note: 'The council has recorded that your statement arrived today. It still has to be checked and accepted, '
        + 'and the council will tell you if anything is missing. Keep the signed original, and remember the copies '
        + 'that go to Fire and Rescue NSW and on display in the building.',
    };
  }

  /* ===========================================================================
   * SUNDRY INVOICES, FROM THE DEBTOR'S SIDE
   *
   * This is the module where the resident surface pays for itself, and the
   * reason is unglamorous: almost every telephone call a council's accounts
   * receivable team takes is one of four questions, and all four are answerable
   * on a screen.
   *
   *   What do I owe and when is it due.
   *   Can I have a copy of the invoice.
   *   I think this invoice is wrong.
   *   I cannot pay it all at once.
   *
   * The third and the fourth are WRITES, and they are the two that change what
   * the council does next: a query stops that invoice ageing, and an
   * arrangement asked for takes the debtor out of the recovery run while it is
   * decided. A council that took those at the counter and not here is a council
   * whose recovery run writes to people who are already trying.
   *
   * WHAT IS WITHHELD. The council's internal file note on the debtor; the hold
   * REASON, which is the council's record of its own decision about a person,
   * where the fact of a hold is theirs to know; the officer's name on anything;
   * and every other debtor's anything, because every read is scoped through
   * `ownDebtor` to the signed-in customer's own debtor records.
   *
   * ONE DEBTOR, OR SEVERAL. A customer can be more than one debtor account: a
   * person who hires a hall and also runs a business the council invoices. So
   * these read ACROSS the customer's debtor accounts and say which account each
   * invoice belongs to, rather than picking one and hiding the rest.
   * ========================================================================= */
  async myInvoices(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'invoices', 'Invoices');
    const s = await this.debtRecovery.settings(council) as any;
    if (s.portalInvoices === false) {
      throw new ForbiddenException('Invoices are not available in this council’s app.');
    }
    const invoices = await this.tenant.query(council,
      `SELECT i.id, i.invoice_number AS "invoiceNumber", i.invoice_date AS "invoiceDate",
              i.due_date AS "dueDate", i.description, i.total, i.balance, i.status,
              (i.balance > 0.005 AND i.due_date < current_date) AS overdue,
              (current_date - i.due_date) AS "daysPastDue",
              d.id AS "debtorId", d.debtor_number AS "debtorNumber", d.name AS "accountName",
              q.id AS "queryId", q.query_number AS "queryNumber", q.status AS "queryStatus",
              q.raised_at AS "queryRaisedAt", q.answer AS "queryAnswer", q.outcome AS "queryOutcome"
         FROM property.ar_invoice i
         JOIN property.ar_debtor d ON d.id = i.debtor_id
         LEFT JOIN LATERAL (
           SELECT x.* FROM property.ar_invoice_query x
            WHERE x.invoice_id = i.id ORDER BY x.raised_at DESC LIMIT 1) q ON true
        WHERE d.customer_id = $1 AND i.status <> 'cancelled'
        ORDER BY i.balance > 0.005 DESC, i.due_date`, [p.customerId]);
    const accounts = await this.tenant.query(council,
      `SELECT d.id, d.debtor_number AS "debtorNumber", d.name, d.balance,
              (d.held_at IS NOT NULL) AS "onHold",
              (d.referred_at IS NOT NULL) AS referred,
              a.id AS "arrangementId", a.arrangement_number AS "arrangementNumber",
              a.status AS "arrangementStatus", a.instalment_amount AS "instalmentAmount",
              a.frequency, a.next_due_on AS "arrangementNextDueOn",
              a.total_at_start AS "arrangementTotal", a.paid_since_start AS "arrangementPaid"
         FROM property.ar_debtor d
         LEFT JOIN LATERAL (
           SELECT x.* FROM property.ar_arrangement x
            WHERE x.debtor_id = d.id AND x.status IN ('proposed','active')
            ORDER BY x.created_at DESC LIMIT 1) a ON true
        WHERE d.customer_id = $1 AND d.is_active
        ORDER BY d.debtor_number`, [p.customerId]);
    const owing = (invoices as any[]).reduce((t, i) => t + Number(i.balance || 0), 0);
    const overdue = (invoices as any[]).filter((i) => i.overdue)
      .reduce((t, i) => t + Number(i.balance || 0), 0);
    return {
      accounts, invoices,
      outstanding: Math.round(owing * 100) / 100,
      overdue: Math.round(overdue * 100) / 100,
      canQuery: s.portalQueries !== false,
      canAskForArrangement: s.portalArrangements === true,
      councilWording: s.statementWording || null,
      /* SAID BEFORE THEY RING UP, which is the whole point of the screen. */
      help: s.portalArrangements === true
        ? 'If an invoice looks wrong, ask about it here and the council will stop chasing that invoice while it '
          + 'answers you. If you cannot pay it all at once, you can ask to pay by instalments.'
        : 'If an invoice looks wrong, ask about it here and the council will stop chasing that invoice while it '
          + 'answers you. If you cannot pay it all at once, contact the council: it can usually agree instalments.',
    };
  }

  private async ownDebtorInvoice(council: string, p: PortalPrincipal, invoiceId: string) {
    await this.assertModuleEnabled(council, 'invoices', 'Invoices');
    const [row] = await this.tenant.query<any>(council,
      `SELECT i.*, d.customer_id, d.debtor_number, d.name AS debtor_name
         FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id = i.debtor_id
        WHERE i.id = $1 AND d.customer_id = $2`, [invoiceId, p.customerId]);
    if (!row) throw new NotFoundException('That invoice is not on your account');
    return row;
  }

  private async ownDebtor(council: string, p: PortalPrincipal, debtorId: string) {
    await this.assertModuleEnabled(council, 'invoices', 'Invoices');
    const [row] = await this.tenant.query<any>(council,
      `SELECT d.* FROM property.ar_debtor d WHERE d.id = $1 AND d.customer_id = $2`,
      [debtorId, p.customerId]);
    if (!row) throw new NotFoundException('That account is not yours');
    return row;
  }

  async myInvoice(council: string, p: PortalPrincipal, id: string) {
    const i = await this.ownDebtorInvoice(council, p, id);
    const [lines, queries, s] = await Promise.all([
      this.tenant.query(council,
        `SELECT description, quantity, unit_price AS "unitPrice", amount, gst_amount AS "gstAmount"
           FROM property.ar_invoice_line WHERE invoice_id = $1 ORDER BY sort_order`, [id]),
      this.tenant.query(council,
        `SELECT query_number AS "queryNumber", raised_at AS "raisedAt", question, status,
                answered_at AS "answeredAt", answer, outcome
           FROM property.ar_invoice_query WHERE invoice_id = $1 ORDER BY raised_at DESC`, [id]),
      this.debtRecovery.settings(council),
    ]);
    const settings: any = s;
    const open = (queries as any[]).find((q) => q.status === 'open') || null;
    return {
      id: i.id, invoiceNumber: i.invoice_number, invoiceDate: i.invoice_date, dueDate: i.due_date,
      description: i.description, subtotal: i.subtotal, gst: i.gst, total: i.total,
      balance: i.balance, status: i.status,
      debtorId: i.debtor_id, debtorNumber: i.debtor_number, accountName: i.debtor_name,
      lines, queries,
      underQuery: !!open,
      canQuery: settings.portalQueries !== false && !open && Number(i.balance) > 0.005,
      /* THE SENTENCE THAT STOPS THE PHONE CALL, said on the invoice itself. */
      queryNote: open
        ? 'You have asked about this invoice and the council has not answered yet. While that is open the council '
          + 'will not chase this invoice, and the amount stays on your account.'
        : (settings.portalQueries !== false
          ? 'If this invoice looks wrong, ask about it here. The council will stop chasing this invoice while it '
            + 'answers you, and your other invoices carry on as they are.'
          : null),
    };
  }

  /** Their own statement of account, rendered by the ledger that owns it so the
   *  figures cannot differ from the one an officer prints. `?format=pdf` works
   *  on it like every other printed document in this product. */
  async myStatementHtml(council: string, p: PortalPrincipal, debtorId: string) {
    await this.ownDebtor(council, p, debtorId);
    return this.ar.statementHtml(council, debtorId);
  }

  async queryMyInvoice(council: string, p: PortalPrincipal, id: string, dto: any) {
    const i = await this.ownDebtorInvoice(council, p, id);
    const s = await this.debtRecovery.settings(council) as any;
    if (s.portalQueries === false) {
      throw new ForbiddenException(
        'This council does not take questions about an invoice through the app. Contact the council and it will '
        + 'record your question.');
    }
    const r: any = await this.debtRecovery.raiseQuery(council, null, p.name || 'the account holder', id, {
      question: dto?.question,
      raisedHow: 'portal',
      raisedByName: p.name || null,
    });
    return {
      ok: true, queryNumber: r.queryNumber, invoiceNumber: i.invoice_number,
      note: `The council has recorded your question about ${i.invoice_number}. It will not chase this invoice while `
        + `the question is open, and it aims to answer within ${s.queryAnswerDays} days. Your other invoices are `
        + 'unaffected, so please keep paying those as they fall due.',
    };
  }

  async askForArrangement(council: string, p: PortalPrincipal, debtorId: string, dto: any) {
    const d = await this.ownDebtor(council, p, debtorId);
    const s = await this.debtRecovery.settings(council) as any;
    if (s.portalArrangements !== true) {
      throw new ForbiddenException(
        'This council does not take arrangements to pay through the app. Contact the council: it can usually agree '
        + 'instalments, and asking costs nothing.');
    }
    const r: any = await this.debtRecovery.requestArrangement(council, null, p.name || 'the account holder',
      debtorId, {
        instalmentAmount: dto?.instalmentAmount,
        frequency: dto?.frequency,
        firstDueOn: dto?.firstDueOn,
        source: 'portal',
        requestedNote: dto?.note,
      });
    return {
      ok: true, arrangementNumber: r.arrangementNumber, accountName: d.name,
      /* WHAT HAPPENS NEXT, in the only terms that matter to them: has the
         chasing stopped, and is this agreed. One yes and one not yet. */
      note: 'The council has your proposal. It is NOT agreed yet, and somebody at the council has to decide it. '
        + 'While it waits the council will not send you a recovery notice, and the amount owing does not change. '
        + 'You will be told the decision.',
    };
  }

  async myInvoiceFees(council: string, p: PortalPrincipal, debtorId: string) {
    const d = await this.ownDebtor(council, p, debtorId);
    const rows = await this.tenant.query<any>(council,
      `SELECT i.id AS "invoiceId", i.invoice_number AS "invoiceNumber", i.due_date AS "dueDate",
              i.balance AS outstanding,
              (q.id IS NOT NULL) AS "underQuery"
         FROM property.ar_invoice i
         LEFT JOIN property.ar_invoice_query q ON q.invoice_id = i.id AND q.status = 'open'
        WHERE i.debtor_id = $1 AND i.balance > 0.005 AND i.status <> 'cancelled'
        ORDER BY i.due_date`, [debtorId]);
    /* AN INVOICE UNDER QUERY IS NOT OFFERED FOR PAYMENT and is not hidden
       either: it is listed, marked, and left out of the total, because asking
       somebody to pay the invoice they have just queried is the council not
       having read its own screen. */
    const payable = rows.filter((r) => !r.underQuery);
    const outstanding = Math.round(payable.reduce((t, r) => t + Number(r.outstanding || 0), 0) * 100) / 100;
    const pct = await this.animalCardSurchargePct(council);
    return {
      debtorId: d.id, debtorNumber: d.debtor_number, accountName: d.name,
      lines: rows, outstanding,
      canPay: outstanding > 0,
      whyNot: outstanding > 0
        ? null
        : (rows.length
          ? 'Everything outstanding on this account is under query, so there is nothing to pay until the council has '
            + 'answered you.'
          : 'There is nothing outstanding on this account.'),
      cardSurchargePct: pct,
      surcharge: pct > 0 ? Math.round(outstanding * pct) / 100 : 0,
      totalToCharge: Math.round((outstanding + (pct > 0 ? outstanding * pct / 100 : 0)) * 100) / 100,
    };
  }

  /** The debtor pays their account by card. */
  async payMyInvoices(council: string, p: PortalPrincipal, debtorId: string, dto: any) {
    const fin = await this.myInvoiceFees(council, p, debtorId);
    if (!fin.canPay) throw new BadRequestException(fin.whyNot || 'There is nothing to pay on this account.');
    /* 26 November testing: one invoice can be paid on its own. Only an invoice
       on this resident's own account, open and not under query, is offered. */
    const one = dto?.invoiceId ? (fin.lines as any[]).find((l) => l.invoiceId === dto.invoiceId) : null;
    if (dto?.invoiceId && !one) throw new NotFoundException('That invoice is not open on this account.');
    if (one?.underQuery) throw new BadRequestException('That invoice is under query, so there is nothing to pay on it until the council has answered you.');
    const owing = one ? Math.round(Number(one.outstanding) * 100) / 100 : Number(fin.outstanding);
    if (dto?.amount != null && dto.amount !== '') {
      const asked = Number(dto.amount);
      if (!Number.isFinite(asked) || asked <= 0) throw new BadRequestException('Enter the amount you want to pay.');
      if (asked > owing + 0.005) {
        throw new BadRequestException(one ? `The amount outstanding on invoice ${one.invoiceNumber} is $${owing.toFixed(2)}.` : `The amount outstanding on this account is $${owing.toFixed(2)}.`);
      }
    }
    /* A PART PAYMENT IS ALLOWED HERE, and that is deliberate. Everywhere else in
       this product a card payment is the whole of a fee, because a fee is a
       thing you have either paid for or not. A sundry account is a running
       balance: somebody paying what they can afford today is somebody paying,
       and refusing it because it is not the lot is how a council turns a part
       payment into no payment. */
    const amount = dto?.amount != null && dto.amount !== '' ? Math.round(Number(dto.amount) * 100) / 100 : owing;
    const pct = Number(fin.cardSurchargePct) || 0;
    const surcharge = pct > 0 ? Math.round(amount * pct) / 100 : 0;
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');
    const auth = await this.gateway.authoriseCard(council, {
      gatewayCode: dto.gateway || dto.gatewayCode || undefined,
      amount: Math.round((amount + surcharge) * 100) / 100,
      cardNumber: pan, ...hosted, cvn: dto.cvn || dto.cvv,
      expiryMonth: dto.expiryMonth || dto.mm, expiryYear: dto.expiryYear || dto.yy,
      cardHolder: dto.cardHolder || p.name,
      crn: fin.debtorNumber, reference: fin.debtorNumber,
    });
    if (!auth.approved) throw new BadRequestException(auth.responseText || 'The card was declined.');
    /* THROUGH THE LEDGER, because a receipt is a journal. The AR service
       allocates it oldest-first across the open invoices, posts the journal, and
       moves any live arrangement forward by whole instalments. The last of
       those is why a debtor paying an instalment in the app does not get a
       final notice the following week. */
    const receipt: any = await this.ar.createReceipt(council, null, {
      debtorId,
      amount,
      method: 'card',
      reference: one ? `${one.invoiceNumber} app payment` : `${fin.debtorNumber} app payment`,
      notes: one ? `Paid by the account holder in the app against invoice ${one.invoiceNumber}` : 'Paid by the account holder in the app',
      ...(one ? { allocations: [{ invoiceId: one.invoiceId, amount }] } : {}),
    });
    return {
      ok: true, debtorNumber: fin.debtorNumber, amount, surcharge,
      charged: Math.round((amount + surcharge) * 100) / 100,
      receiptNumber: receipt.receiptNumber,
      allocated: receipt.allocated,
      cardType: auth.cardType, cardLast4: auth.cardLast4,
      arrangement: receipt.arrangement || null,
      note: receipt.arrangement
        ? (receipt.arrangement.status === 'completed'
          ? 'Thank you. That clears the amount your arrangement was made over.'
          : `Thank you. Your next instalment is due ${String(receipt.arrangement.nextDueOn || '').slice(0, 10)}.`)
        : one ? `Thank you. The payment has been put against invoice ${one.invoiceNumber}.` : 'Thank you. The payment has been allocated to your oldest invoices first.',
    };
  }

  /* ===========================================================================
   * WHAT A DEVELOPER'S CONTRIBUTION PAID FOR
   *
   * A contribution is the largest single sum most people ever pay a council,
   * and until now an applicant could see the AMOUNT and nothing else. The
   * questions they actually ring up with are the other two:
   *
   *   why is the figure on my consent not the figure I have to pay today;
   *   and what is the money for.
   *
   * The first is indexation, which this product has always done and never
   * explained. The second is the works schedule of the plan the contribution
   * was levied under, which the council adopted after exhibiting it publicly,
   * so there is nothing here a developer is not already entitled to read.
   *
   * WHAT IS WITHHELD: the plan's POSITION. Whether a plan can fund its own
   * schedule is a matter for the council to work out and answer for, and a
   * developer told "this plan is four million short" would be being handed an
   * argument the council has not yet had with itself. The works and the years
   * are theirs to see; the council's balance sheet is not.
   *
   * AND IT IS THE COUNCIL'S SWITCH. Off, the applicant sees the amount and the
   * indexation and is told to contact the council about the works, rather than
   * the screen going blank.
   * ========================================================================= */
  async myApplicationContributions(council: string, p: PortalPrincipal, id: string) {
    await this.ownApplication(council, p, id);
    const s = await this.contributions.settings(council) as any;
    const d = await this.contributions.forApplication(council, id);
    const levies = (d.levies as any[]).map((l) => ({
      id: l.id, amount: l.amount, leviedDate: l.leviedDate, status: l.status,
      paidDate: l.paidDate, paidAmount: l.paidAmount, description: l.description,
      planCode: l.planCode, planName: l.planName, planType: l.planType,
      /* WHAT IS PAYABLE TODAY, which is the question. The base is what the
         consent said and the factor is the indexation since; both are shown,
         because a bigger number with no explanation reads as a mistake or as
         sharp practice. */
      payable: l.payable ? {
        base: l.payable.base, indexFactor: l.payable.indexFactor,
        payable: l.payable.payable, asAt: l.payable.asAt,
      } : null,
      /* AND WHAT IT IS FOR, where the council shows it. */
      works: s.portalContributions === false ? [] : (l.works || []),
    }));
    return {
      levies,
      showsWorks: s.portalContributions !== false,
      councilWording: d.councilWording,
      note: s.portalContributions === false
        ? 'A contribution is levied under a plan the council adopted after public exhibition, and that plan sets out '
          + 'the works the money is for. Contact the council for a copy of the plan.'
        : d.note,
    };
  }

  private async ownPermit(council: string, p: PortalPrincipal, id: string) {
    const pm = (await this.tenant.query<any>(council,
      `SELECT pm.id, pm.permit_number AS "permitNumber", pm.status,
              pm.applicant_customer_id AS "applicantCustomerId",
              (pp.permit_id IS NOT NULL) AS "isParking"
         FROM property.permit pm
         LEFT JOIN property.parking_permit pp ON pp.permit_id = pm.id
        WHERE pm.id=$1 AND pm.applicant_customer_id=$2`, [id, p.customerId]))[0];
    if (!pm) throw new NotFoundException('That permit is not on your account');
    return pm;
  }

  /**
   * WHICH MODULE A PERMIT BELONGS TO, asked of the permit rather than assumed.
   *
   * Paying for a permit, reading what is owed on it and amending it are the
   * same three acts whether it is a food premises approval or a parking
   * permit — but they are now two different resident modules, and a council
   * can switch one off and leave the other on. Asserting 'permits' for all of
   * them meant a council running parking without the general permit register
   * had residents who could apply for a parking permit and then not pay for
   * it, which is the worst possible half of a feature to have working.
   *
   * The permit is looked up first and the module asserted second, so the
   * answer is about the record in front of us rather than about the route.
   */
  private async assertPermitModule(council: string, pm: { isParking?: boolean }) {
    return pm?.isParking
      ? this.assertModuleEnabled(council, 'parking_permits', 'Parking permits')
      : this.assertModuleEnabled(council, 'permits', 'Permits');
  }

  /**
   * What the resident owes on their own permit, and what a card would cost.
   *
   * The same method the staff finance panel reads, so the amount on the resident's
   * screen and the amount in the office are one number rather than two that agree
   * most of the time.
   */
  async myPermitFees(council: string, p: PortalPrincipal, id: string) {
    const owned = await this.ownPermit(council, p, id);
    await this.assertPermitModule(council, owned);
    const fin: any = await this.permits.permitFinance(council, id);
    /* Projected down rather than returned whole. `permitFinance` carries the
       applicant's customer id and the staff payment register, and a resident has
       no business with either; mapping the fields out by name means a column
       added to that method tomorrow cannot widen this response by accident. */
    return {
      permitId: id,
      permitNumber: fin.permit.permitNumber,
      outstanding: fin.outstanding,
      canPay: fin.canPay,
      cardSurchargePct: fin.cardSurchargePct,
      surcharge: fin.surcharge,
      totalToCharge: fin.totalToCharge,
      fees: (fin.fees || []).map((f: any) => ({ description: f.description, amount: f.amount, isPaid: f.isPaid, paidDate: f.paidDate })),
      payments: (fin.payments || [])
        .filter((t: any) => t.status === 'approved')
        .map((t: any) => ({ councilReceipt: t.councilReceipt, amount: t.amount, surchargeAmount: t.surchargeAmount, cardType: t.cardType, cardLast4: t.cardLast4, processedOn: t.processedOn })),
    };
  }

  /**
   * The resident pays their own permit fee by card.
   *
   * Ownership is re-checked here and not inferred from the id having come out of
   * a list the app drew: an id alone must never be enough to pay money onto
   * somebody else's permit, nor to learn what is owing on it by watching whether
   * the attempt is refused. The full card details go to the gateway in memory
   * only; the card type and last four are all that ever reach the database.
   */
  async payPermit(council: string, p: PortalPrincipal, id: string, dto: any) {
    const own = await this.ownPermit(council, p, id);
    await this.assertPermitModule(council, own);
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');
    return this.permits.takeCardPayment(council, null, id, {
      amount: dto.amount,
      cardNumber: pan, ...hosted,
      cvn: dto.cvn || dto.cvv,
      expiryMonth: dto.expiryMonth || dto.mm,
      expiryYear: dto.expiryYear || dto.yy,
      cardHolder: dto.cardHolder || p.name,
      paidByCustomerId: p.customerId,
      notes: 'Paid by the applicant in the app',
    });
  }

  /**
   * The applicant edits their own permit application.
   *
   * The window belongs to `permits.applicantEditability` and is enforced again,
   * under a row lock, inside `permits.editByApplicant`. Nothing about it is
   * decided here.
   *
   * What this method owns is the SHAPE of what a resident may change, and it is
   * narrower than the application form:
   *
   *   THE PERMIT TYPE CANNOT CHANGE. A different type is a different fee, a
   *   different set of questions and a different statutory power. Allowing it
   *   would mean silently re-pricing an application an officer is holding, so it
   *   is refused with the honest instruction instead: withdraw it and apply
   *   again.
   *
   *   A PROPERTY MUST STILL BE ONE OF THEIRS, through the same `ownsProperty`
   *   helper the application uses. Editing is not a side door onto an address.
   *
   *   ONLY THE QUESTIONS THIS TYPE ASKS A RESIDENT are read out of customData,
   *   and the type's own required rule is applied to the MERGED answers rather
   *   than to what arrived, so posting one changed answer cannot fail validation
   *   on eleven fields the resident never touched, and cannot blank a required
   *   one either.
   */
  async editMyPermit(council: string, p: PortalPrincipal, id: string, dto: any = {}) {
    const own = await this.ownPermit(council, p, id);
    await this.assertPermitModule(council, own);
    const pm = (await this.tenant.query<any>(council,
      `SELECT permit_type_id AS "permitTypeId", custom_data AS "customData" FROM property.permit WHERE id=$1`, [id]))[0];
    if (dto?.permitTypeId && String(dto.permitTypeId) !== String(pm.permitTypeId)) {
      throw new BadRequestException('The type of permit cannot be changed on an application that has been lodged. Contact the council, or cancel this one and apply again.');
    }
    const type = (await this.permits.listTypes(council, {}) as any[]).find((t) => t.id === pm.permitTypeId);
    if (!type) throw new NotFoundException('That permit type is no longer available');

    const patch: any = {};
    if (dto.propertyId !== undefined) {
      const propertyId = dto.propertyId ? String(dto.propertyId) : null;
      if (propertyId && !(await this.ownsProperty(council, p, propertyId))) throw new ForbiddenException('That property is not on your account');
      if (type.requiresProperty && !propertyId) throw new BadRequestException('This permit needs one of your properties selected');
      patch.propertyId = propertyId;
    }
    /* A type that does not ask for a place still does not record one, exactly as
       on the application: the form draws no box, so a location arriving here did
       not come from the form. Sent against such a type it is dropped rather than
       written into the register's Location column. */
    const asksLocation = type.wording ? type.wording.asksLocation !== false : true;
    if (dto.location !== undefined && asksLocation) patch.location = dto.location;
    if (dto.description !== undefined) patch.description = dto.description;
    if (dto.holderReference !== undefined) patch.holderReference = dto.holderReference;

    if (dto.customData && typeof dto.customData === 'object') {
      const fieldDefs = this.residentPermitFields((await this.permits.listTypeFields(council, pm.permitTypeId)) as any[]);
      const held = pm.customData && typeof pm.customData === 'object' ? pm.customData : {};
      const incoming: Record<string, any> = {};
      for (const f of fieldDefs) {
        if (!(f.code in dto.customData)) continue;
        const v = dto.customData[f.code];
        if (v == null || String(v).trim() === '') { incoming[f.code] = null; continue; }
        const options = this.optionList(f.options);
        if (f.fieldType === 'select' && options.length && !options.includes(String(v))) {
          throw new BadRequestException(`"${f.label || f.code}": "${v}" is not one of the available choices.`);
        }
        incoming[f.code] = v;
      }
      // Required is judged on the MERGED answers, not on the patch.
      const merged = { ...held, ...incoming };
      const missing = fieldDefs
        .filter((f) => f.required && (merged[f.code] == null || String(merged[f.code]).trim() === ''))
        .map((f) => f.label || f.code);
      if (missing.length) throw new BadRequestException(`Please complete: ${missing.join(', ')}`);
      patch.customData = incoming;
    }

    await this.permits.editByApplicant(council, null, id, patch, p.name || p.email || 'The applicant');
    return { ...(await this.myPermit(council, p, id)), permitNumber: own.permitNumber };
  }

  /**
   * The applicant withdraws their own application.
   *
   * Ownership here, the window and the write in permits.service, which re-checks
   * the window under a row lock. Nothing about when it is allowed is decided in
   * this method, for the same reason the edit window is not: one rule, one
   * place, and the screen asks the same method the write enforces.
   */
  async withdrawMyPermit(council: string, p: PortalPrincipal, id: string, dto: any = {}) {
    await this.assertModuleEnabled(council, 'permits', 'Permits');
    await this.ownPermit(council, p, id);
    await this.permits.withdrawByApplicant(council, null, id, dto, p.name || p.email || 'The applicant');
    return this.myPermit(council, p, id);
  }

  /** The resident applies for a permit — always as themselves, lodged for review. */
  async applyForPermit(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'permits', 'Permits');
    const permitTypeId = String(dto?.permitTypeId || '').trim();
    if (!permitTypeId) throw new BadRequestException('Choose the type of permit');
    const type = (await this.permits.listTypes(council, { activeOnly: true }) as any[]).find((t) => t.id === permitTypeId);
    if (!type) throw new NotFoundException('That permit type is not available');
    // A property, when supplied, must be one the resident is linked to.
    let propertyId: string | null = dto?.propertyId ? String(dto.propertyId) : null;
    if (propertyId && !(await this.ownsProperty(council, p, propertyId))) throw new ForbiddenException('That property is not on your account');
    if (type.requiresProperty && !propertyId) throw new BadRequestException('This permit needs one of your properties selected');
    const name = [p.name].filter(Boolean).join(' ').trim() || p.email;
    // Keep only recognised custom fields for this type, and hold the
    // application to the type's own rules. Until now an unanswered REQUIRED
    // question was simply dropped: the application was accepted and reached an
    // assessing officer with the very detail the council said it could not be
    // assessed without. The messages match the ones the form shows, so the two
    // never disagree about what is wrong.
    // Only the fields this type actually asks a resident. A field the council
    // keeps for its own inspector is not on the form, so an answer to it did not
    // come from the form either, and it is dropped with every other key the type
    // does not declare.
    const fieldDefs = this.residentPermitFields((await this.permits.listTypeFields(council, permitTypeId)) as any[]);
    const customData: Record<string, any> = {};
    const missing: string[] = [];
    for (const f of fieldDefs) {
      const v = dto?.customData?.[f.code];
      const empty = v == null || String(v).trim() === '';
      if (empty) { if (f.required) missing.push(f.label || f.code); continue; }
      const options = this.optionList(f.options);
      if (f.fieldType === 'select' && options.length && !options.includes(String(v))) {
        throw new BadRequestException(`"${f.label || f.code}": "${v}" is not one of the available choices.`);
      }
      customData[f.code] = v;
    }
    if (missing.length) throw new BadRequestException(`Please complete: ${missing.join(', ')}`);
    /* A type that does not ask for a place does not record one. The form does
       not draw the box (a companion animal registration has nowhere to put "the
       location of the works"), so anything arriving in that field came from
       something other than the form, and storing it would put text into the
       register's Location column that no officer asked for and no applicant was
       shown. */
    const asksLocation = type.wording ? type.wording.asksLocation !== false : true;
    return this.permits.savePermit(council, null, {
      permitTypeId, status: 'lodged',
      applicantCustomerId: p.customerId, applicantName: name,
      propertyId, location: asksLocation && dto?.location ? String(dto.location).slice(0, 300) : null,
      description: dto?.description ? String(dto.description).slice(0, 2000) : null,
      customData,
    });
  }

  // ===========================================================================
  //  Waste bookings (resident surface) — a resident books, edits, cancels and
  //  confirms only their own collections. Scoped to their customer_id.
  // ===========================================================================

  /** Booking types a resident can request (active types + their public fields). */
  async wasteTypesForResident(council: string) {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    const types = await this.waste.listTypes(council, { activeOnly: true }) as any[];
    const out: any[] = [];
    for (const t of types) {
      const fields = (await this.waste.typeFields(council, t.id)) as any[];
      out.push({
        id: t.id, name: t.name, description: t.description,
        freePerYear: t.freePerYear, overLimitFee: Number(t.overLimitFee || 0), leadDays: t.leadDays,
        maxItems: t.maxItems, iwasteless: t.iwastelessEnabled, unlimitedFree: !!t.unlimitedFree,
        fields: fields.filter((f) => f.showPublic !== false).map((f) => ({ fieldKey: f.fieldKey, label: f.label, fieldType: f.fieldType, options: f.options ? String(f.options).split(',').map((s: string) => s.trim()).filter(Boolean) : [], isRequired: f.isRequired, helpText: f.helpText })),
      });
    }
    return out;
  }

  /* =========================================================================
   * DEVELOPMENT APPLICATIONS — WATCHING ONE, NOT LODGING ONE
   *
   * In NSW a development application, a complying development certificate and
   * everything beside them are lodged on the NSW PLANNING PORTAL, which is the
   * state's system. A council product that offered a second front door would be
   * offering a lodgement the state would never receive, and the resident would
   * find that out weeks later. So there is no lodge method here and there will
   * not be one: the app says where to lodge, links to it, and then does the part
   * a council actually owns.
   *
   * That part is everything after lodgement. Where has it got to, what is it
   * waiting on, how many of the statutory days have gone, and what do I owe. A
   * council's telephone rings about exactly those four things.
   *
   * ---------------------------------------------------------------------------
   * WHOSE APPLICATION IS IT
   *
   * Two ways, and both are the council's own record rather than anything the
   * resident asserts:
   *
   *   · the council recorded them as the APPLICANT or the OWNER on the
   *     application, which is what `applicant_customer_id` / `owner_customer_id`
   *     mean, or
   *   · the council recorded them as a PARTY with their customer record
   *     attached — the applicant's own agent arrangement, a co-owner, or a claim
   *     they made through the app and the council accepted.
   *
   * Deliberately NOT "anyone who currently owns the land". A development
   * application on a property is a matter of public record in NSW and a council
   * may well choose to show it to the owner, but the owner is not always the
   * applicant and the applicant's contact details, their fees and their
   * correspondence are not the owner's business. If a council wants the owner on
   * an application, an officer adds them as a party, which is a decision with a
   * person behind it.
   *
   * ---------------------------------------------------------------------------
   * WHAT A RESIDENT IS SHOWN, AND WHAT THEY ARE NOT
   *
   * The detail is PROJECTED, field by field, rather than filtered. The staff
   * application record carries submissions (other people's objections, by name),
   * referral comments (another agency's internal advice), the assessing
   * officer's identity, inspection notes, breach notices and appeal papers. None
   * of those is the applicant's to read in an app, and a filter-based approach
   * would hand every one of them over on the day somebody adds a field. So this
   * builds a new object out of named columns and nothing reaches the wire that
   * is not written here.
   *
   * Referrals are the one judgement call: an applicant IS entitled to know their
   * application is with the Rural Fire Service and whether that body has come
   * back, because it is the commonest reason an application sits. So the body
   * and whether a response has arrived are shown, and the response itself is
   * not.
   * ======================================================================= */

  /** The NSW Planning Portal address, and the plain statement of who lodges. */
  async planningLodgement(council: string) {
    await this.assertModuleEnabled(council, 'development_applications', 'Development applications');
    const cfg = (await this.tenant.query<any>(council,
      `SELECT lodgement_url AS url FROM property.planning_portal_config WHERE id=1`))[0];
    return {
      lodgementUrl: String(cfg?.url || 'https://www.planningportal.nsw.gov.au/').trim(),
      /* Said once, in the one place the app reads it, so the wording cannot
         drift between three screens. */
      lodgeWith: 'NSW Planning Portal',
      note: 'Development applications and complying development certificates are lodged with the NSW Planning Portal, '
        + 'not with the council directly. Once it has been lodged there, the council receives it and you can follow it here.',
    };
  }

  /** The applications this council holds for the signed-in resident. */
  async myDevelopmentApplications(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'development_applications', 'Development applications');
    return this.tenant.query<any>(council,
      `SELECT a.id, a.application_number AS "applicationNumber", a.portal_reference AS "portalReference",
              t.code AS "typeCode", t.name AS "typeName", a.category,
              a.description, a.lodged_date AS "lodgedDate",
              s.name AS "statusName", s.stage, s.is_final AS "isFinal",
              a.determination, a.determination_date AS "determinationDate",
              pr.formatted_address AS "address",
              (SELECT COALESCE(sum(f.amount),0) FROM property.da_fee f
                WHERE f.application_id=a.id AND NOT f.is_paid) AS "feeOutstanding",
              CASE WHEN a.applicant_customer_id=$1 THEN 'applicant'
                   WHEN a.owner_customer_id=$1 THEN 'owner'
                   ELSE 'party' END AS "yourRole"
         FROM property.da_application a
         JOIN property.da_application_type t ON t.id=a.type_id
         LEFT JOIN property.da_status s ON s.id=a.status_id
         LEFT JOIN property.property pr ON pr.id=a.property_id
        WHERE a.applicant_customer_id=$1
           OR a.owner_customer_id=$1
           OR EXISTS (SELECT 1 FROM property.da_party dp WHERE dp.application_id=a.id AND dp.customer_id=$1)
        ORDER BY a.lodged_date DESC NULLS LAST, a.created_at DESC
        LIMIT 200`, [p.customerId]);
  }

  /* ---- WHO MAY DO WHAT WITH AN APPLICATION --------------------------------
   * Two levels, deliberately, because they are two different claims about a
   * person.
   *
   *   THE APPLICANT and THE OWNER are who the council recorded on the
   *   application itself. They are the people whose application it is, and they
   *   may do everything a resident can do with it, which is read it and pay it.
   *
   *   A PARTY is anybody else the council has connected to it, including a
   *   resident who claimed it through the app because they own the land. They
   *   may READ it and nothing else.
   *
   * The second level exists because of what claiming is. It is accepted on the
   * strength of the council's own property register rather than on knowledge of
   * a reference number, which is the right bar for "may I follow this" — the
   * application is on their land and the notice is nailed to their fence. It is
   * NOT the right bar for spending money on somebody else's application, and a
   * fee paid by the wrong person is a refund, a telephone call and an
   * explanation. So reading is granted and paying is not.
   * ----------------------------------------------------------------------- */

  /** This application, or a 404 that says nothing about whether it exists. */
  private async ownApplication(council: string, p: PortalPrincipal, id: string, opts: { forPay?: boolean } = {}) {
    const a = (await this.tenant.query<any>(council,
      `SELECT a.id, a.application_number AS "applicationNumber",
              (a.applicant_customer_id=$2 OR a.owner_customer_id=$2) AS "isPrincipal"
         FROM property.da_application a
        WHERE a.id=$1
          AND (a.applicant_customer_id=$2 OR a.owner_customer_id=$2
               OR EXISTS (SELECT 1 FROM property.da_party dp WHERE dp.application_id=a.id AND dp.customer_id=$2))`,
      [id, p.customerId]))[0];
    if (!a) throw new NotFoundException('That application is not on your account');
    if (opts.forPay && !a.isPrincipal) {
      /* A 403 rather than a 404, and on purpose. They can already SEE this
         application — the list they tapped it from is their own — so refusing
         with "it does not exist" would be a lie they can disprove by scrolling
         up. What they cannot do is pay it, and the sentence says who can. */
      throw new ForbiddenException(
        'Only the applicant or the owner named on this application can pay its fees. '
        + 'You are following it because it is on a property you own.');
    }
    return a;
  }

  /**
   * One of the resident's own applications: where it is up to, and why.
   *
   * The statutory clock is the figure a council is asked about most, so it is
   * computed here rather than left for the app to guess from dates: elapsed
   * days, the days the type is allowed, and whether the clock is stopped because
   * the council is waiting on the applicant. "Stopped, because the council has
   * asked you for more information" is the single most useful sentence this
   * screen can carry, and it is the one that stops a telephone call.
   */
  async myDevelopmentApplication(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'development_applications', 'Development applications');
    await this.ownApplication(council, p, id);
    const a = (await this.tenant.query<any>(council,
      `SELECT a.id, a.application_number AS "applicationNumber", a.portal_reference AS "portalReference",
              t.code AS "typeCode", t.name AS "typeName", t.statutory_days AS "statutoryDays",
              a.category, a.description, a.estimated_cost AS "estimatedCost",
              a.lodged_date AS "lodgedDate", a.accepted_date AS "acceptedDate",
              s.name AS "statusName", s.stage, s.is_final AS "isFinal", s.stops_clock AS "stopsClock",
              a.clock_stopped_since AS "clockStoppedSince",
              a.notification_start AS "notificationStart", a.notification_end AS "notificationEnd",
              a.determination, a.determination_date AS "determinationDate",
              a.consent_date AS "consentDate", a.lapse_date AS "lapseDate", a.refusal_reason AS "refusalReason",
              pr.formatted_address AS "address",
              ${/* The one statutory-clock expression the staff register uses, so the
                   resident's screen and the officer's cannot disagree about the
                   number that matters. */ ''}
              GREATEST(0, property.da_clock_days(a.days_basis, a.lodged_date, COALESCE(a.determination_date, current_date))
                - a.clock_stopped_days
                - CASE WHEN a.clock_stopped_since IS NOT NULL AND a.determination_date IS NULL
                       THEN property.da_clock_days(a.days_basis, a.clock_stopped_since, current_date) ELSE 0 END) AS "assessmentDays",
              CASE WHEN a.applicant_customer_id=$2 THEN 'applicant'
                   WHEN a.owner_customer_id=$2 THEN 'owner'
                   ELSE 'party' END AS "yourRole"
         FROM property.da_application a
         JOIN property.da_application_type t ON t.id=a.type_id
         LEFT JOIN property.da_status s ON s.id=a.status_id
         LEFT JOIN property.property pr ON pr.id=a.property_id
        WHERE a.id=$1`, [id, p.customerId]))[0];

    /* THE PROGRESS TRAIL, de-identified. da_status_history records who changed
       it; a resident is shown WHAT changed and WHEN, and never which officer.
       The note an officer typed is internal and does not come either. */
    const history = await this.tenant.query<any>(council,
      `SELECT h.changed_at AS "at", s.name AS "statusName", s.stage
         FROM property.da_status_history h
         LEFT JOIN property.da_status s ON s.id=h.to_status_id
        WHERE h.application_id=$1
        ORDER BY h.changed_at`, [id]);

    /* Referrals: the body and whether it has answered. Not the answer, not the
       comments, not the officer's reading of either. */
    const referrals = await this.tenant.query<any>(council,
      `SELECT r.body_name AS "bodyName", r.referred_date AS "referredDate",
              (r.response IS NOT NULL AND r.response <> 'pending') AS "responded"
         FROM property.da_referral r WHERE r.application_id=$1 ORDER BY r.referred_date`, [id]);

    /* Conditions are the applicant's own obligations and are shown ONLY once the
       application has been approved. Before determination they are an officer's
       working draft, and a draft condition read as final is how somebody builds
       the wrong thing. */
    const conditions = a?.determination === 'approved'
      ? await this.tenant.query<any>(council,
        `SELECT c.condition_number AS "number", c.category, c.title, c.text
           FROM property.da_condition c WHERE c.application_id=$1 ORDER BY c.seq, c.condition_number`, [id])
      : [];

    const fees = await this.tenant.query<any>(council,
      `SELECT f.description, f.amount, f.is_paid AS "isPaid", f.paid_date AS "paidDate"
         FROM property.da_fee f WHERE f.application_id=$1 ORDER BY f.created_at`, [id]);
    const outstanding = Math.round(fees.filter((f: any) => !f.isPaid)
      .reduce((n: number, f: any) => n + Number(f.amount || 0), 0) * 100) / 100;

    return {
      ...a,
      assessmentDays: Number(a?.assessmentDays || 0),
      statutoryDays: Number(a?.statutoryDays || 0),
      /* Said in words, because "clock stopped" means nothing to a resident and
         "we are waiting on you" means everything. */
      waitingOnYou: !!a?.stopsClock && !a?.determinationDate,
      /* Whether THIS resident may pay it. Somebody following an application on
         their own land may read it and may not spend money on it, and the
         screen has to know that before it draws a Pay button rather than
         finding out when the button is refused. */
      payableByYou: a?.yourRole === 'applicant' || a?.yourRole === 'owner',
      /* And whether they may take it off their own account, which is true only
         of a link the app itself made. */
      canUntrack: a?.yourRole === 'party',
      history, referrals, conditions, fees, feeOutstanding: outstanding,
    };
  }

  /** What the resident owes on their own application, and what a card costs. */
  async myDevelopmentApplicationFees(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'development_applications', 'Development applications');
    const own = await this.ownApplication(council, p, id);
    const fin: any = await this.planning.applicationFinance(council, id);
    /* Projected rather than returned whole, for the same reason the permit one
       is: `applicationFinance` carries the applicant's customer id and the staff
       payment register, and a column added to it tomorrow must not be able to
       widen this response by accident. */
    return {
      applicationId: id,
      applicationNumber: fin.application.applicationNumber,
      outstanding: fin.outstanding,
      /* AND whether THIS resident may pay it, which is not the same question as
         whether the application can be paid at all. Somebody following an
         application on their land sees what is owed and is told, here, that
         paying it is the applicant's to do — rather than finding out by
         pressing a button and being refused. */
      canPay: fin.canPay && own.isPrincipal === true,
      payableByYou: own.isPrincipal === true,
      cardSurchargePct: fin.cardSurchargePct,
      surcharge: fin.surcharge,
      totalToCharge: fin.totalToCharge,
      fees: (fin.fees || []).map((f: any) => ({ description: f.description, amount: f.amount, isPaid: f.isPaid, paidDate: f.paidDate })),
      payments: (fin.payments || [])
        .filter((t: any) => t.status === 'approved')
        .map((t: any) => ({ councilReceipt: t.councilReceipt, amount: t.amount, surchargeAmount: t.surchargeAmount, cardType: t.cardType, cardLast4: t.cardLast4, processedOn: t.processedOn })),
    };
  }

  /** The resident pays their own application fee by card. */
  async payDevelopmentApplication(council: string, p: PortalPrincipal, id: string, dto: any) {
    await this.assertModuleEnabled(council, 'development_applications', 'Development applications');
    await this.ownApplication(council, p, id, { forPay: true });
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');
    return this.planning.takeCardPayment(council, null, id, {
      amount: dto.amount,
      cardNumber: pan, ...hosted,
      cvn: dto.cvn || dto.cvv,
      expiryMonth: dto.expiryMonth || dto.mm,
      expiryYear: dto.expiryYear || dto.yy,
      cardHolder: dto.cardHolder || p.name,
      paidByCustomerId: p.customerId,
      notes: 'Paid by the applicant in the app',
    });
  }

  /**
   * "I lodged one on the Planning Portal and it is not in my list."
   *
   * It will not be, and that is not a defect: the state's payload names a person
   * and an address, not a council customer record, so an ingested application
   * arrives attached to nobody. The resident has to be able to connect it.
   *
   * THE CLAIM IS NOT TAKEN ON TRUST, AND IT IS NOT TAKEN ON KNOWLEDGE EITHER.
   * Knowing an application number proves nothing — they are sequential and they
   * are printed on the notice stuck to the fence. What is required is that the
   * application is against a property this council's own register says the
   * resident CURRENTLY holds. That is an entitlement the council already
   * recorded, through the same `property_role` the rates and property screens
   * are scoped by, and `is_current` is what stops a previous owner claiming an
   * application on the house they sold.
   *
   * WHEN IT DOES NOT MATCH, IT SAYS THE SAME THING EVERY TIME. Not "no such
   * application", not "that application is not yours" — one sentence that is
   * true whether the reference is unknown, is somebody else's, or is on a
   * property they do not own. A refusal that distinguishes those three is a
   * lookup tool for the whole register.
   *
   * WHAT IT WRITES is a party row marked as having come from the app, so an
   * officer opening the file can tell a party a resident claimed from a party an
   * officer typed in. It does not make them the applicant, it does not change
   * the application, and it raises no fee.
   */
  async trackDevelopmentApplication(council: string, p: PortalPrincipal, dto: any = {}) {
    await this.assertModuleEnabled(council, 'development_applications', 'Development applications');
    const ref = String(dto?.reference || '').trim();
    if (ref.length < 3) throw new BadRequestException('Enter the application number or the Planning Portal reference.');
    const NO = 'We could not match that reference to an application on a property you own. '
      + 'Check the number on your Planning Portal receipt, or contact the council.';
    /* A REFERENCE IS NOT A KEY, AND IT MUST NOT BECOME ONE BY REPETITION.
       Every refusal below is the same sentence, so one attempt teaches nothing.
       A thousand attempts would still teach nothing about any single reference,
       but they would map which references exist against which properties a
       person owns, one guess at a time. Five failures in ten minutes is well
       above anybody typing their own receipt number in wrong and well below
       walking a register. Successful claims do not count against it. */
    const key = `da-claim:${council}:${p.accountId}`;
    if (!this.allowAttempt(key, 5, 10 * 60_000)) {
      throw new BadRequestException(
        'Too many attempts. Wait a few minutes and try again, or contact the council and they will add it for you.');
    }

    const a = (await this.tenant.query<any>(council,
      `SELECT a.id, a.application_number AS "applicationNumber", a.property_id AS "propertyId",
              a.applicant_customer_id AS "applicantCustomerId", a.owner_customer_id AS "ownerCustomerId"
         FROM property.da_application a
        WHERE upper(btrim(a.application_number)) = upper($1)
           OR upper(btrim(COALESCE(a.portal_reference,''))) = upper($1)
        LIMIT 1`, [ref]))[0];
    /* One message, one shape, whatever the reason. */
    if (!a) { this.countAttempt(key); throw new NotFoundException(NO); }
    if (String(a.applicantCustomerId || '') === String(p.customerId)
      || String(a.ownerCustomerId || '') === String(p.customerId)) {
      return { id: a.id, applicationNumber: a.applicationNumber, alreadyYours: true };
    }
    if (!a.propertyId || !(await this.ownsProperty(council, p, String(a.propertyId)))) {
      this.countAttempt(key);
      throw new NotFoundException(NO);
    }

    const name = String(p.name || '').trim() || 'Resident';
    await this.tenant.query(council,
      `INSERT INTO property.da_party (application_id, role, customer_id, name, email, is_primary, added_via)
       VALUES ($1,'owner',$2,$3,$4,false,'resident_app')
       ON CONFLICT DO NOTHING`, [a.id, p.customerId, name.slice(0, 200), p.email || null]);
    return { id: a.id, applicationNumber: a.applicationNumber, alreadyYours: false, canPay: false };
  }

  /**
   * And taking it back off their account.
   *
   * Somebody who claimed the wrong application, or who has sold the property,
   * has to be able to stop following it, and they should not have to telephone
   * the council to do it. It removes ONLY the party row the app itself created
   * — `added_via = 'resident_app'` — so a resident cannot delete themselves out
   * of an application an officer deliberately named them on, which is a record
   * of who the council told what and is not theirs to edit.
   */
  async untrackDevelopmentApplication(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'development_applications', 'Development applications');
    await this.ownApplication(council, p, id);
    const rows = await this.tenant.query<any>(council,
      `DELETE FROM property.da_party
        WHERE application_id=$1 AND customer_id=$2 AND added_via='resident_app'
        RETURNING id`, [id, p.customerId]);
    if (!rows.length) {
      throw new BadRequestException(
        'The council recorded you on this application, so it cannot be removed here. '
        + 'Contact the council if that is wrong.');
    }
    return { removed: true };
  }

  /** The resident's own waste bookings, newest first, resident-safe fields. */
  async myWasteBookings(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    const rows = await this.waste.listBookings(council, { customerId: p.customerId }) as any[];
    return rows.map((b) => ({
      id: b.id, bookingNumber: b.bookingNumber, status: b.status, type: b.type, typeId: b.typeId,
      collectionDate: b.collectionDate, location: b.location, description: b.description,
      itemCount: b.itemCount, chargeable: b.chargeable, feeAmount: b.feeAmount, iwasteless: b.iwasteless,
    }));
  }

  /** Confirm a waste booking belongs to the signed-in resident (or throw). */
  private async ownWasteBooking(council: string, p: PortalPrincipal, id: string) {
    const b = await this.waste.getBooking(council, id).catch(() => null);
    if (!b || b.customerId !== p.customerId) throw new NotFoundException('That booking is not on your account');
    return b;
  }

  /** One of the resident's own waste bookings (resident-safe detail). */
  async myWasteBooking(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    const b = await this.ownWasteBooking(council, p, id);
    return {
      id: b.id, bookingNumber: b.bookingNumber, status: b.status, type: b.type, typeId: b.typeId,
      collectionDate: b.collectionDate, location: b.location, propertyId: b.propertyId,
      description: b.description, itemCount: b.itemCount, chargeable: b.chargeable, feeAmount: b.feeAmount,
      // intakeData is cut to the SAME key set as `fields` below. It used to be
      // returned whole beside a filtered field list, so a council's office-only
      // question about this booking came back ANSWERED but unlabelled, and the
      // app drew only the labelled ones. The edit form posts this blob straight
      // back, so filtering here also stops a resident's own save echoing a staff
      // answer to a question they were never shown. See withoutHidden.
      iwasteless: b.iwasteless,
      intakeData: PortalService.withoutHidden(b.intakeData, (b.fields || []).filter((f: any) => f.showPublic === false && f.isRequired !== true).map((f: any) => String(f.fieldKey))),
      items: (b.items || []).map((i: any) => ({ description: i.description, quantity: i.quantity })),
      /* A REQUIRED field is shown whatever `show_public` says, the same rule
         service requests and permits already follow and for the same reason:
         `saveBooking` enforces required fields, so a required office-only
         question the resident is never shown makes the whole booking type
         impossible to lodge. Waste was the one module without the rescue. */
      fields: (b.fields || []).filter((f: any) => f.showPublic !== false || f.isRequired === true).map((f: any) => ({ fieldKey: f.fieldKey, label: f.label, fieldType: f.fieldType, options: f.options ? String(f.options).split(',').map((s: string) => s.trim()).filter(Boolean) : [], isRequired: f.isRequired, helpText: f.helpText })),
      canModify: b.canModify, changeDeadline: b.changeDeadline,
      // The photo the resident attached, as a short-lived signed path — an
      // <Image> cannot send an Authorization header, and the staff attachment
      // route is behind the staff `waste` permission, so a resident pointed at
      // it would only ever see a broken image.
      hasPhoto: !!this.wasteBookingImage(b),
      photoPath: this.wasteBookingImage(b) ? this.wasteBookingPhotoPath(council, p, b.id) : null,
      /* Every photo on the booking, oldest first, so a resident who sent the
         sofa and the fridge sees both (crm-2026-11-05d). photoPath stays as the
         newest one, which is the one the noticeboard shows. */
      photoPaths: this.wasteBookingImages(b).map((_: any, i: number) => this.wasteBookingPhotoPath(council, p, b.id, i)),
      // The listing's own state, so the resident can see that the neighbour
      // claim went through and can take their own listing down again.
      noticeboardStatus: b.noticeboard?.status || null,
      noticeboardId: b.noticeboard?.id || null,
    };
  }

  /** The most recent public image on a booking, which is the one the noticeboard
   *  advertises and the one the resident's booking screen shows back to them. */
  private wasteBookingImage(b: any) {
    return (b?.attachments || []).find((a: any) => a.isImage && a.isPublic !== false) || null;
  }

  /** Every public image on a booking, oldest first (the order they were added). */
  private wasteBookingImages(b: any): any[] {
    return (b?.attachments || []).filter((a: any) => a.isImage && a.isPublic !== false).slice().reverse();
  }

  /** Several items, several photos: up to this many on one booking. */
  static readonly WASTE_MAX_PHOTOS = 6;

  /** The photos sent with a create or an edit: `photos` (a list) or the older
   *  single `photo`, never more than the booking can still hold. */
  private async addWastePhotosFrom(council: string, p: PortalPrincipal, id: string, dto: any) {
    const list = [...(Array.isArray(dto?.photos) ? dto.photos : []), ...(dto?.photo?.dataBase64 ? [dto.photo] : [])]
      .filter((x: any) => x && x.dataBase64);
    if (!list.length) return;
    const b = await this.ownWasteBooking(council, p, id);
    const room = PortalService.WASTE_MAX_PHOTOS - this.wasteBookingImages(b).length;
    if (list.length > room) throw new BadRequestException(room > 0
      ? `A booking can hold ${PortalService.WASTE_MAX_PHOTOS} photos, and this one has room for ${room} more.`
      : `A booking can hold ${PortalService.WASTE_MAX_PHOTOS} photos, and this one already has them all.`);
    for (const ph of list) await this.addWasteBookingPhoto(council, p, id, ph);
  }

  /**
   * The days a resident may actually choose for a collection, over a window.
   *
   * This exists because the app cannot be allowed to guess. Which weekdays run,
   * how many pickups each takes, and how many are already booked all live in the
   * council's annual parameters, change without a release, and are exactly the
   * things `saveBooking` refuses on. A calendar that offers every day therefore
   * offers mostly days the server will reject — which is what a resident meets as
   * "I can't book anything". The verdict per day comes from `WasteService`, the
   * same one the save path applies, plus the type's lead days.
   *
   * `bookingId` is the booking being edited: it is left out of each day's tally
   * so the day it already occupies is still offered back to it.
   */
  async wasteBookableDays(council: string, p: PortalPrincipal, opts: { typeId?: string; bookingId?: string; from?: string; to?: string } = {}) {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    let typeId = opts.typeId ? String(opts.typeId) : null;
    let excludeBookingId: string | null = null;
    if (opts.bookingId) {
      const own = await this.ownWasteBooking(council, p, String(opts.bookingId));
      excludeBookingId = own.id;
      if (!typeId) typeId = own.typeId || null;
    }
    const types = await this.waste.listTypes(council, { activeOnly: true }) as any[];
    const type = typeId ? types.find((t) => t.id === typeId) : null;
    if (typeId && !type) throw new NotFoundException('That collection type is not available');
    // With no type chosen yet the calendar still has to show something sensible,
    // so fall back to the strictest lead time any type imposes rather than none.
    const leadDays = type ? Math.max(0, Number(type.leadDays) || 0)
      : types.reduce((m, t) => Math.max(m, Number(t.leadDays) || 0), 0);
    const res = await this.waste.bookableDays(council, { from: opts.from, to: opts.to, leadDays, excludeBookingId });
    return { ...res, typeId: type?.id || null };
  }

  /**
   * The property's allowance of bookings for the calendar year (9 November):
   * how many it has and how many are used, so the app can say so before the
   * resident fills the form in. A count and nothing else: never whose
   * bookings they were. Only for a property on the resident's own account.
   */
  async wasteAllowance(council: string, p: PortalPrincipal, propertyId: string, date?: string) {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    if (!propertyId || !(await this.ownsProperty(council, p, String(propertyId)))) throw new ForbiddenException('That property is not on your account');
    const year = Number(String(date && /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? date : new Date().toISOString()).slice(0, 4));
    const a = await this.waste.propertyAllowance(council, String(propertyId), year);
    return {
      year, limit: a.limit, used: a.used, remaining: a.remaining,
      oversizedItem: a.rule?.oversized_rule ? String(a.rule.oversized_item) : null,
      oversizedMinQty: a.rule?.oversized_rule ? Number(a.rule.oversized_min_qty) : null,
      oversizedCountsAs: a.rule?.oversized_rule ? Number(a.rule.oversized_counts_as) : null,
    };
  }

  /** Refuse a collection day the council would refuse, before anything is saved,
   *  and in the same words — the resident endpoint above offers exactly the days
   *  this accepts, so the app can never present an unbookable one. */
  private async assertWasteDayBookable(council: string, date: string, leadDays: number, excludeBookingId: string | null) {
    const day = await this.waste.dayAvailability(council, date, { leadDays, excludeBookingId });
    if (!day.bookable) throw new BadRequestException(day.reason!);
  }

  /**
   * Validate + normalise a resident's booking payload (create or edit).
   *
   * `isEdit` decides what "no location" means. On a CREATE there is nothing to
   * fall back on, so one of the two must be given. On an EDIT the booking already
   * has a location, and a payload that mentions neither is simply not changing it
   * — demanding one there turned every partial edit ("move it to Thursday") into
   * "Choose a property or enter a collection address" for a booking that has had
   * an address all along. When either IS given the pair travels together, so a
   * resident switching from a registered property to a typed address detaches the
   * property rather than keeping the old address on the crew's run sheet.
   */
  private async wasteBookingInput(council: string, p: PortalPrincipal, dto: any, ctx: { leadDays: number; excludeBookingId: string | null; isEdit?: boolean }) {
    const propertyId: string | null = dto?.propertyId ? String(dto.propertyId) : null;
    if (propertyId && !(await this.ownsProperty(council, p, propertyId))) throw new ForbiddenException('That property is not on your account');
    const locationText = dto?.locationText ? String(dto.locationText).slice(0, 300) : null;
    const locationSent = dto?.propertyId !== undefined || dto?.locationText !== undefined;
    if ((!ctx.isEdit || locationSent) && !propertyId && !locationText) throw new BadRequestException('Choose a property or enter a collection address');
    const items = Array.isArray(dto?.items)
      ? dto.items.filter((i: any) => i && String(i.description || '').trim()).slice(0, 20)
          .map((i: any) => ({ description: String(i.description).slice(0, 200), quantity: Math.max(1, Number(i.quantity) || 1) }))
      : [];
    const collectionDate = dto?.collectionDate ? String(dto.collectionDate).slice(0, 10) : null;
    if (collectionDate) await this.assertWasteDayBookable(council, collectionDate, ctx.leadDays, ctx.excludeBookingId);
    return {
      propertyId, locationText, items, collectionDate,
      description: dto?.description ? String(dto.description).slice(0, 2000) : null,
      intakeData: dto?.intakeData && typeof dto.intakeData === 'object' ? dto.intakeData : {},
      iwasteless: !!dto?.iwasteless,
    };
  }

  /** The resident books a collection (from "book collection" or the iWasteless
   *  noticeboard). Always for themselves; saved as a draft or a live request. */
  async createWasteBooking(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    const typeId = String(dto?.typeId || '').trim();
    if (!typeId) throw new BadRequestException('Choose the type of collection');
    const type = (await this.waste.listTypes(council, { activeOnly: true }) as any[]).find((t) => t.id === typeId);
    if (!type) throw new NotFoundException('That collection type is not available');
    const input = await this.wasteBookingInput(council, p, dto, { leadDays: Math.max(0, Number(type.leadDays) || 0), excludeBookingId: null });
    const b = await this.waste.saveBooking(council, null, {
      typeId, customerId: p.customerId, asDraft: dto?.asDraft === true,
      ...input,
    });
    // The photo travels with the booking so the resident makes one trip, not two
    // — and an iWasteless listing without a picture is close to useless.
    await this.addWastePhotosFrom(council, p, b.id, dto);
    return { id: b.id, bookingNumber: b.bookingNumber, status: b.status };
  }

  /** The resident edits their own booking's details (before the change cut-off).
   *  Fields the caller omits keep their existing value — so an edit that only
   *  changes the date doesn't quietly drop the iWasteless listing or intake. */
  async editWasteBooking(council: string, p: PortalPrincipal, id: string, dto: any) {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    const existing = await this.ownWasteBooking(council, p, id);
    if (['collected', 'cancelled'].includes(existing.status)) throw new BadRequestException(`A ${existing.status} booking can’t be edited.`);
    if (existing.canModify === false && existing.status !== 'draft') throw new BadRequestException('Changes for this booking have closed (past the cut-off before collection).');
    const type = (await this.waste.listTypes(council, {}) as any[]).find((t) => t.id === existing.typeId);
    const input: any = await this.wasteBookingInput(council, p, dto, { leadDays: Math.max(0, Number(type?.leadDays) || 0), excludeBookingId: id, isEdit: true });
    // Normalising a payload gives every field a value, including the ones the
    // caller never mentioned: items become [], intake becomes {}, iwasteless
    // becomes false, the description and the date become null. Passing those on
    // is indistinguishable from "delete these", and that is how a re-list from
    // the noticeboard used to blank a booking's description, items and
    // collection day. Drop what was not sent and let saveBooking keep the stored
    // value, which is what this method promises.
    //
    // `iwasteless` and `intakeData` are in this set rather than being restored
    // from `existing` a line at a time: one list is one rule, and a field added
    // to the normaliser later is covered by it instead of having to be
    // remembered. `iwasteless` in particular is the resident's own opt-in to
    // advertise the item, and an edit that never mentions it must not revoke it.
    for (const k of ['items', 'description', 'collectionDate', 'intakeData', 'iwasteless']) if (dto?.[k] === undefined) delete input[k];
    /* AN EMPTY LIST IS NOT THE SAME AS A DECISION TO EMPTY IT.
     *
     * "Absent means unchanged" only protects a caller that knows to leave a
     * field out. The resident app builds this payload from its form state and
     * always sends all three, so a form that failed to load its booking sends
     * `items: []` and `intakeData: {}`, and those were written straight through
     * as "delete them all". A resident who opened Edit on a live booking, saw a
     * blank form, filled the type and address back in and saved lost the sofa
     * and the fridge off the crew's run sheet and the "where will the items be
     * placed" answer the council requires, without ever being told.
     *
     * So an EMPTY items list or an EMPTY intake object on an edit is treated as
     * "not sent" unless the caller says plainly that it means "delete them",
     * with `clearItems` / `clearIntake`. The app sends those flags only once the
     * booking it is editing has actually loaded, so they say what they mean: the
     * resident genuinely cleared the list. Every other caller gets the safe
     * reading, which is the one the draft-preservation rule asks for.
     *
     * Deliberately NOT applied to `iwasteless`: false is a real value there (the
     * resident untook the listing) and there is no empty to distinguish it from.
     * What protects that is the client refusing to save an unloaded form at all.
     */
    if (Array.isArray(input.items) && input.items.length === 0 && dto?.clearItems !== true) delete input.items;
    if (input.intakeData && Object.keys(input.intakeData).length === 0 && dto?.clearIntake !== true) delete input.intakeData;
    /* WHAT THE RESIDENT CANNOT SEE, THEY CANNOT ERASE. The same write half the
       venue edit and the resident service-request save carry, and waste needs it
       for the same reason: the detail response now withholds the answers to
       office-only booking questions, `saveBooking` REPLACES intake_data when a
       key is sent, and the app posts back the blob it was given. Without this, a
       resident changing their collection date deleted the crew's hazard note. */
    if (input.intakeData !== undefined) {
      const hidden = ((existing.fields || []) as any[])
        .filter((f: any) => f.showPublic === false && f.isRequired !== true)
        .map((f: any) => String(f.fieldKey));
      input.intakeData = PortalService.keepHidden(existing.intakeData, input.intakeData, hidden);
    }
    // The location is one fact spread over two fields, so it moves as a pair or
    // not at all. Sending only the half the resident filled in is what let a
    // switch from a registered property to a typed address leave the property
    // attached: the typed address was stored, the property was not cleared, and
    // the run sheet — which reads the property first — went on showing the old
    // address while the app showed the new one.
    if (dto?.propertyId === undefined && dto?.locationText === undefined) { delete input.propertyId; delete input.locationText; }
    const b = await this.waste.saveBooking(council, null, { id, ...input });
    await this.addWastePhotosFrom(council, p, id, dto);
    return { id: b.id, bookingNumber: b.bookingNumber, status: b.status };
  }

  /**
   * Attach a photo of the items to the resident's own booking.
   *
   * Photographs only, and through exactly the same gate as the service-request
   * path — see SAFE_IMAGE_TYPES. This route matched `image/*`, which accepts
   * `image/svg+xml`: a script dressed as a picture, published straight onto the
   * iWasteless board (`isPublic` is true because appearing on the board is the
   * whole point) and served back inline to every resident who browses it. An
   * allow-list of real photo formats is what both paths now share, so neither can
   * drift away from the other.
   */
  async addWasteBookingPhoto(council: string, p: PortalPrincipal, id: string, image: any) {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    const own = await this.ownWasteBooking(council, p, id);
    if (this.wasteBookingImages(own).length >= PortalService.WASTE_MAX_PHOTOS) {
      throw new BadRequestException(`A booking can hold ${PortalService.WASTE_MAX_PHOTOS} photos, and this one already has them all.`);
    }
    const b64 = String(image?.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
    if (!b64) throw new BadRequestException('That photo could not be read — please try another.');
    const ct = String(image?.contentType || 'image/jpeg');
    if (!PortalService.isSafeImageType(ct)) throw new BadRequestException('Only image attachments are allowed.');
    const maxBytes = Number(process.env.PORTAL_MAX_IMAGE_BYTES ?? 8 * 1024 * 1024);
    const bytes = Buffer.from(b64, 'base64').length;
    if (!bytes) throw new BadRequestException('That photo could not be read — please try another.');
    if (bytes > maxBytes) throw new BadRequestException(`That photo is too large (max ${Math.round(maxBytes / (1024 * 1024))} MB). Please choose a smaller one.`);
    const a = await this.waste.addAttachment(council, null, id, {
      filename: String(image?.filename || 'photo.jpg').slice(0, 200), contentType: ct, dataBase64: b64, isPublic: true,
    });
    return { id: a.id };
  }

  /**
   * A signed, short-lived, GET-only link to the photo on one of the resident's
   * own bookings — same secret and the same reason as the service-request photo
   * link (an <img> cannot carry a bearer token).
   *
   * The `wb.` prefix, and the matching `wb|` inside the signed payload, are what
   * keep the two kinds of ticket apart. Without them both were signed over
   * `COUNCIL|customer|id|exp` — an identical construction — so the only thing
   * stopping a ticket minted for one record being presented at the other route
   * was that the two ids happen never to be equal. That is an accident of UUIDs,
   * not a guarantee, and it would quietly stop holding the day a third route
   * signed the same shape over an id drawn from the same table. Domain-separating
   * the payload makes the confusion impossible rather than improbable.
   */
  private wasteBookingPhotoPath(council: string, p: PortalPrincipal, bookingId: string, n?: number): string {
    const exp = Math.floor(Date.now() / 1000) + PHOTO_TICKET_SECONDS;
    const sig = createHmac('sha256', this.photoTicketSecret)
      .update(`wb|${council.toUpperCase()}|${p.customerId}|${bookingId}|${exp}`).digest('base64url');
    return `/api/portal/waste-bookings/${bookingId}/photo?t=wb.${exp}.${p.customerId}.${sig}&c=${encodeURIComponent(council.toUpperCase())}${n === undefined ? '' : `&n=${n}`}`;
  }

  /** Verify a waste-booking photo ticket → the customer it was minted for, or
   *  null. As with the service-request ticket the caller must STILL confirm that
   *  customer owns the booking; this only says who is asking. */
  verifyWasteBookingTicket(council: string, bookingId: string, ticket: string): string | null {
    const parts = (ticket || '').split('.');
    if (parts.length !== 4 || parts[0] !== 'wb') return null;
    const [, expStr, customerId, sig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
    const expected = createHmac('sha256', this.photoTicketSecret)
      .update(`wb|${council.toUpperCase()}|${customerId}|${bookingId}|${exp}`).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return customerId;
  }

  /** The photo on the resident's own booking. The ticket only establishes
   *  identity; ownership is re-checked here against the database. `openAttachment`
   *  reads nothing — the controller's `body()` call does, after this method has
   *  returned and therefore after `ownWasteBooking` has been satisfied. */
  async wasteBookingPhoto(council: string, p: PortalPrincipal, id: string, n?: number): Promise<PortalPhoto> {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    const b = await this.ownWasteBooking(council, p, id);
    // `n` picks one of the booking's OWN photos by position, so it can only
    // ever reach a picture on a booking the ownership check has just passed.
    const img = Number.isInteger(n) && (n as number) >= 0 ? this.wasteBookingImages(b)[n as number] || null : this.wasteBookingImage(b);
    if (!img) throw new NotFoundException('No photo on this booking');
    const a = await this.waste.openAttachment(council, img.id);
    return { contentType: a.contentType, filename: a.filename, byteSize: a.byteSize, body: a.body };
  }

  /** The resident cancels their own booking. */
  async cancelWasteBooking(council: string, p: PortalPrincipal, id: string, reason?: string) {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    await this.ownWasteBooking(council, p, id);
    await this.waste.cancel(council, null, id, { reason: (reason && String(reason).slice(0, 300)) || 'Cancelled by resident' });
    return { cancelled: true };
  }

  /** The resident confirms their own draft booking (draft → requested). */
  async confirmWasteDraft(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'waste_bookings', 'Waste bookings');
    await this.ownWasteBooking(council, p, id);
    const b = await this.waste.confirmDraft(council, null, id);
    return { id: b.id, bookingNumber: b.bookingNumber, status: b.status };
  }

  /**
   * The public iWasteless reuse noticeboard (active listings anyone can browse).
   *
   * The photo needs care. `WasteService.noticeboard` hands back a STAFF path,
   * `/api/waste/attachments/<id>` — relative, and behind the staff `waste`
   * permission. In the resident app that produced a silently broken image every
   * time: the PWA is served by its own static server, so a relative /api path
   * resolves against that server, which has no /api route, does not 404 an
   * extensionless path, and cheerfully returns index.html with a 200. The
   * <Image> received an HTML document where JPEG bytes should have been and
   * failed to decode, leaving a grey rectangle and no error anywhere.
   *
   * So the portal emits its OWN photo path, carrying a short-lived signed
   * ticket. A browser <img> cannot send an Authorization header, which is why a
   * ticket rather than the session token — the same reasoning as the
   * service-request photo links, and the same secret.
   *
   * `photoPath` is a path, not a URL: the client joins it to its configured API
   * base, because only the client knows where that is.
   */
  async wasteNoticeboard(council: string, p?: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'waste_noticeboard', 'The reuse noticeboard is');
    const rows = await this.waste.noticeboard(council, { status: 'active' }) as any[];
    return rows.map((n) => ({
      id: n.id,
      type: n.type,
      description: n.description,
      displayLocation: n.displayLocation,
      proposedCollectionDate: n.proposedCollectionDate,
      hasPhoto: !!n.photoAttachmentId,
      photoPath: n.photoAttachmentId ? this.noticeboardPhotoPath(council, n.id) : null,
      // Whether THIS listing is the caller's own, so their own card offers
      // "Remove". It is a boolean and nothing more: the owner's identity is never
      // sent to anybody, which is why the comparison happens here rather than by
      // shipping the customer id out to be compared in the app.
      mine: !!(p?.customerId && n.ownerCustomerId && n.ownerCustomerId === p.customerId),
    }));
  }

  /*
   * There is deliberately no resident "claim" here.
   *
   * A claim button was built and then removed on the owner's instruction: the
   * board is a noticeboard, not a marketplace. Claiming online promises a
   * reservation the council cannot enforce — the item is on a kerb, anyone
   * walking past can take it, and a resident who "claimed" a bookcase and drove
   * across the suburb to find it gone blames the app rather than the kerb. Left
   * as a plain board, what it says is exactly what it can deliver: here is what
   * is out there, go and look.
   *
   * Staff keep their own "Mark claimed" in the Waste workspace, which is a record
   * of what happened rather than a promise to a resident.
   */

  /**
   * The giver takes their own listing back off the board. Only their own — a
   * resident cannot remove a neighbour's giveaway.
   *
   * A CLAIMED listing counts. Looking only at active ones meant that the moment
   * somebody said they would collect the item, the giver lost the button — and
   * was told "That listing is not on your account" about a listing that plainly
   * was. The two commonest reasons to take a giveaway down are that the claimer
   * never came and that the giver changed their mind, and both happen after a
   * claim; the underlying withdraw has always handled either state.
   */
  async withdrawMyNoticeboardListing(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'waste_noticeboard', 'The reuse noticeboard is');
    const listing = (await this.waste.noticeboard(council, { status: 'active' }) as any[]).find((n) => n.id === id)
      || (await this.waste.noticeboard(council, { status: 'claimed' }) as any[]).find((n) => n.id === id);
    if (!listing || listing.ownerCustomerId !== p.customerId) throw new NotFoundException('That listing is not on your account');
    await this.waste.withdrawNotice(council, null, id);
    return { withdrawn: true };
  }

  /** A signed, short-lived, GET-only link to one noticeboard listing's photo. */
  private noticeboardPhotoPath(council: string, listingId: string): string {
    const exp = Math.floor(Date.now() / 1000) + PHOTO_TICKET_SECONDS;
    const sig = createHmac('sha256', this.photoTicketSecret)
      .update(`nb|${council.toUpperCase()}|${listingId}|${exp}`).digest('base64url');
    return `/api/portal/waste-noticeboard/${listingId}/photo?t=nb.${exp}.${sig}&c=${encodeURIComponent(council.toUpperCase())}`;
  }

  /**
   * Verify a noticeboard photo ticket. Unlike the service-request one this is not
   * bound to a customer: a reuse noticeboard is deliberately visible to every
   * signed-in resident, so the ticket only has to prove "this link was issued by
   * us, recently, for this listing".
   */
  verifyNoticeboardTicket(council: string, listingId: string, ticket: string): boolean {
    const parts = (ticket || '').split('.');
    if (parts.length !== 3 || parts[0] !== 'nb') return false;
    const exp = Number(parts[1]);
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
    const expected = createHmac('sha256', this.photoTicketSecret)
      .update(`nb|${council.toUpperCase()}|${listingId}|${exp}`).digest('base64url');
    const a = Buffer.from(parts[2]), b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /**
   * The bytes of a noticeboard listing's photo, for the resident app.
   *
   * This read used to hand `a.data` straight back to the browser, which was
   * wrong in two ways that only showed up once a council changed a setting:
   * with ATTACHMENT_ENCRYPTION on it returned the CIPHERTEXT as though it were a
   * JPEG (a broken image, on a public screen, with no error anywhere), and with
   * an external attachment store the column is NULL and there was nothing to
   * return at all. Every other download path in the system goes through the
   * storage service; this one was missed because the noticeboard reaches waste
   * photos by a join rather than through WasteService.
   */
  async noticeboardPhoto(council: string, listingId: string): Promise<PortalPhoto> {
    await this.assertModuleEnabled(council, 'waste_noticeboard', 'The reuse noticeboard is');
    // `a.data` is no longer selected; the rest of the statement — the join, the
    // `status = 'active'` and the `a.is_public = true` — is untouched, and it is
    // still what decides whether this listing has a photo anybody may see.
    const row = (await this.tenant.query<any>(council,
      `SELECT a.id, a.filename, a.content_type AS "contentType", a.byte_size AS "byteSize", a.storage, a.storage_key AS "storageKey"
         FROM property.waste_noticeboard nb
         JOIN property.waste_attachment a ON a.id = nb.photo_attachment_id
        WHERE nb.id = $1 AND nb.status = 'active' AND a.is_public = true`, [listingId]))[0];
    if (!row) throw new NotFoundException('No photo on this listing');
    const ref = { council, table: 'property.waste_attachment', column: 'data', rowKey: row.id };
    return {
      filename: row.filename, contentType: row.contentType, byteSize: Number(row.byteSize || 0),
      body: () => this.storage.openStored(ref, row.storage, row.storageKey, Number(row.byteSize || 0),
        async () => (await this.tenant.query<any>(council,
          `SELECT data FROM property.waste_attachment WHERE id=$1`, [row.id]))[0]?.data ?? null),
    };
  }

  // ===========================================================================
  //  Public consultations (Online Community Engagement Hub — resident surface)
  //  Anyone can browse published consultations; a signed-in resident can
  //  participate (register-to-have-your-say), with their portal account acting
  //  as their engagement participant identity.
  // ===========================================================================

  /** Public list of consultations a resident/visitor can see (published + archived). */
  async publicConsultations(council: string) {
    await this.assertModuleEnabled(council, 'consultations', 'Consultations');
    const rows = await this.community.listProjects(council, { publicOnly: true });
    return rows.map((p: any) => ({
      id: p.id, slug: p.slug, title: p.title, summary: p.summary, category: p.category,
      status: p.status, stage: p.stage, opensAt: p.opensAt, closesAt: p.closesAt, closed: p.closed,
      participantCount: p.participantCount, surveyCount: p.surveyCount,
    }));
  }

  /** A single consultation for the public hub — strips staff-only fields and
   *  returns only approved comments.
   *
   *  When the reader is a signed-in resident it also reports where THEY are up
   *  to: whether they are subscribed, and which surveys they have already
   *  answered. Without that the app had to assume "not subscribed, not
   *  answered" every time it opened, so the subscribe button lied and a
   *  completed survey still invited them to start it. */
  async publicConsultation(council: string, idOrSlug: string, p0?: PortalPrincipal | null) {
    await this.assertModuleEnabled(council, 'consultations', 'Consultations');
    const p = await this.community.getProject(council, idOrSlug);
    if (!['published', 'archived'].includes(p.status)) throw new NotFoundException('Consultation not found');
    const comments = await this.community.listComments(council, { projectId: p.id, status: 'approved' });
    const closed = p.status === 'archived' || (p.closesAt && new Date(p.closesAt) < new Date());
    // The reader's own participation, looked up by their email — the same key
    // `ensureParticipant` uses to map a portal account to a participant. We
    // deliberately do NOT create a participant record just because someone read
    // the page; registration happens when they actually take part.
    let subscribed = false;
    let answered = new Set<string>();
    // What THIS resident said last time, keyed by question id — see below.
    const myAnswers = new Map<string, Record<string, any>>();
    if (p0?.email) {
      const me = (await this.tenant.query<any>(council,
        `SELECT id FROM property.engagement_participant WHERE email=$1`, [p0.email]))[0];
      if (me) {
        subscribed = (await this.tenant.query<any>(council,
          `SELECT 1 FROM property.engagement_subscription WHERE project_id=$1 AND participant_id=$2`, [p.id, me.id])).length > 0;
        const mine = await this.tenant.query<any>(council,
          `SELECT id, survey_id AS "surveyId" FROM property.engagement_response WHERE project_id=$1 AND participant_id=$2`, [p.id, me.id]);
        answered = new Set(mine.map((r: any) => String(r.surveyId)));
        /*
         * "Change my response" used to open a BLANK form, and submitting it
         * REPLACED the stored response outright (one row per participant per
         * survey). So a resident who came back to correct one answer, or who
         * tapped it to check what they had said, silently overwrote a
         * considered submission with a half-remembered one — and there was no
         * copy of the original anywhere they could see.
         *
         * Their own previous answers now come back with the consultation, keyed
         * by question id, so the form can be pre-filled with what they actually
         * said and the change is a change rather than a re-do. Scoped to the
         * participant record that matches the signed-in resident's email — the
         * same key ensureParticipant uses — so it can only ever be their own.
         *
         * `null` (not an empty object) when they have not responded, so the app
         * can tell "never answered" from "answered, and left this one blank".
         */
        if (mine.length) {
          const rows = await this.tenant.query<any>(council,
            `SELECT a.response_id AS "responseId", a.question_id AS "questionId", a.value, a.values
               FROM property.engagement_answer a WHERE a.response_id = ANY($1::uuid[])`,
            [mine.map((r: any) => r.id)]);
          for (const r of mine) myAnswers.set(String(r.surveyId), {});
          const bySurvey = new Map<string, string>();
          for (const r of mine) bySurvey.set(String(r.id), String(r.surveyId));
          for (const a of rows) {
            const sid = bySurvey.get(String(a.responseId));
            if (!sid) continue;
            // A multi-choice question answers with the array; everything else
            // with the scalar. The app renders each control from its own value.
            myAnswers.get(sid)![String(a.questionId)] = a.values != null ? a.values : a.value;
          }
        }
      }
    }
    return {
      subscribed,
      id: p.id, slug: p.slug, title: p.title, summary: p.summary, body: p.body, bannerImageUrl: p.bannerImageUrl,
      category: p.category, status: p.status, stage: p.stage, opensAt: p.opensAt, closesAt: p.closesAt,
      closed, collectDemographics: p.collectDemographics, introMessage: p.introMessage, thanksMessage: p.thanksMessage,
      keyDates: p.keyDates, library: p.library,
      // Flat, keyed by question id (question ids are uuids, so they do not
      // collide across the surveys on one consultation), and null when this
      // reader has not responded at all — the shape the app's "Change my
      // response" form pre-fills from. Each survey also carries its own slice,
      // so a page with more than one survey does not have to split it back up.
      myAnswers: myAnswers.size ? Object.assign({}, ...myAnswers.values()) : null,
      surveys: (p.surveys || []).filter((s: any) => s.isActive !== false)
        .map((s: any) => ({ ...s, responded: answered.has(String(s.id)), myAnswers: myAnswers.get(String(s.id)) ?? null })),
      /*
       * PRIVACY BOUNDARY, and it is easy to miss because this page LOOKS like a
       * public noticeboard rather than resident data.
       *
       * `listComments` is the staff moderation projection, and its `participant`
       * column is `engagement_participant.username`. For anybody who commented
       * from the resident app that username was never chosen by them: it is
       * `email.split('@')[0]`, written by `ensureParticipant` below. So a
       * resident who tapped "leave a comment" had the local part of their email
       * address — usually their actual name — published on a page THIS ENDPOINT
       * SERVES TO ANYONE, signed in or not, with no account of any kind. They
       * were never asked, and were never shown that it would happen.
       *
       * The comment is the contribution and it stays. The author label does not:
       * it becomes a fixed word, so the thread still reads as people talking
       * without saying which people. If a council ever wants attributed
       * submissions, that is a screen where the resident chooses a display name
       * and is told where it will appear — a decision, not a column that leaked.
       */
      comments: comments.map((c: any) => ({ participant: 'Resident', body: c.body, createdAt: c.createdAt })),
      canParticipate: !closed && p.status === 'published',
    };
  }

  /** Record a page view for visitation analytics. */
  async recordConsultationView(council: string, id: string) {
    await this.assertModuleEnabled(council, 'consultations', 'Consultations');
    return this.community.recordPageview(council, id);
  }

  /* =========================================================================
   * HOW THE APP IS BEING RUN — installed to the home screen, or in a browser
   *
   * The one number that decides whether iOS push is a real channel for this
   * council, and therefore whether a native build is worth its cost. It is a
   * COUNTER: this method may increment an integer and may do nothing else. It
   * receives no resident, no session and no request, so there is nothing it
   * could record about a person even by accident — which is the point, and is
   * why the parameters stop at two enums.
   *
   * Anything it is not told to expect is discarded rather than stored. The
   * table's CHECK constraints say the same thing a second time, so a future
   * caller that invents a value fails loudly instead of widening the data.
   * ===================================================================== */
  async recordAppReach(council: string, platform: any, displayMode: any) {
    const p = platform === 'ios' || platform === 'android' ? platform : 'other';
    const d = displayMode === 'installed' ? 'installed' : 'browser';
    await this.tenant.query(council,
      `INSERT INTO platform.resident_app_reach (day, platform, display_mode, devices)
            VALUES (CURRENT_DATE, $1, $2, 1)
       ON CONFLICT (day, platform, display_mode)
       DO UPDATE SET devices = platform.resident_app_reach.devices + 1`,
      [p, d]);
    // Nothing useful to return, and nothing that should be returned: an endpoint
    // that answered with a running total would let anyone who can sign in read
    // the council's own numbers back out of it.
    return { ok: true };
  }

  /** Map the signed-in resident to an engagement participant (register once). */
  private async ensureParticipant(council: string, u: PortalPrincipal) {
    const r = await this.community.registerParticipant(council, { email: u.email, username: (u.email || '').split('@')[0], fullName: u.name });
    return r.id as string;
  }
  private async assertOpen(council: string, projectId: string) {
    const p = await this.community.getProject(council, projectId);
    const closed = p.status !== 'published' || (p.closesAt && new Date(p.closesAt) < new Date());
    if (closed) throw new BadRequestException('This consultation is not currently open for feedback.');
    return p;
  }

  /** Submit a survey response as the signed-in resident (one entry per person).
   *  Only accepted while the consultation is published and open for feedback. */
  async respondToConsultation(council: string, u: PortalPrincipal, surveyId: string, body: any) {
    await this.assertModuleEnabled(council, 'consultations', 'Consultations');
    const sv = (await this.tenant.query<any>(council, `SELECT project_id AS "projectId" FROM property.engagement_survey WHERE id=$1`, [surveyId]))[0];
    if (!sv) throw new NotFoundException('Survey not found');
    await this.assertOpen(council, sv.projectId);
    const participantId = await this.ensureParticipant(council, u);
    return this.community.submitResponse(council, {
      surveyId, participantId, demographics: body?.demographics || {}, answers: body?.answers || {},
    });
  }

  /** Post a comment on a consultation (goes to moderation). */
  async commentOnConsultation(council: string, u: PortalPrincipal, projectId: string, bodyText: string) {
    await this.assertModuleEnabled(council, 'consultations', 'Consultations');
    await this.assertOpen(council, projectId);
    const participantId = await this.ensureParticipant(council, u);
    return this.community.submitComment(council, { projectId, participantId, body: bodyText });
  }

  /** Subscribe / unsubscribe to a consultation's updates. */
  async subscribeConsultation(council: string, u: PortalPrincipal, projectId: string, subscribe: boolean) {
    await this.assertModuleEnabled(council, 'consultations', 'Consultations');
    const participantId = await this.ensureParticipant(council, u);
    return this.community.subscribe(council, { projectId, participantId, subscribe });
  }

  // ---- Metadata-driven screens (low-code runtime) ---------------------------
  /** Published screens the resident app can render. */
  async runtimeScreens(council: string) {
    await this.assertModuleEnabled(council, 'council_forms', 'Council forms');
    // residentOnly: an internal screen is not the resident app's business.
    return this.lowcode.publishedList(council, { residentOnly: true });
  }
  /** The published definition for one screen (never a draft). */
  async runtimeScreen(council: string, key: string) {
    await this.assertModuleEnabled(council, 'council_forms', 'Council forms');
    return this.lowcode.published(council, key, { residentOnly: true });
  }
  /** Submit a metadata-rendered form (server re-validates the rules). */
  async submitScreen(council: string, p: PortalPrincipal, key: string, data: any, meta?: { ip?: string | null; ua?: string | null; sessionId?: string | null }) {
    await this.assertModuleEnabled(council, 'council_forms', 'Council forms');
    return this.lowcode.submit(council, key, data || {}, { customerId: p.customerId }, { residentOnly: true, meta });
  }

  /* ---- A SECOND, SMALLER THROTTLE, FOR GUESSING RATHER THAN FOR SIGNING IN
     The sign-in throttle below counts every attempt and locks the account out.
     This one counts only FAILURES and only refuses the one route, because the
     thing it is defending against is different: not somebody trying to get into
     an account, but somebody with a perfectly good account walking a register
     one reference at a time. Same shape as the one below — per instance,
     best effort, size bounded — and the authoritative limit for a product
     behind a load balancer belongs at the gateway (see SCALING.md). The route
     also carries a declared @RateLimit, so this is the second of two. */
  private guesses = new Map<string, number[]>();
  private prune(map: Map<string, number[]>, key: string, windowMs: number): number[] {
    const now = Date.now();
    if (map.size > PortalService.THROTTLE_MAX_KEYS) {
      for (const [k, ts] of map) { if (!ts.some((t) => now - t < windowMs)) map.delete(k); }
      if (map.size > PortalService.THROTTLE_MAX_KEYS) map.clear();
    }
    const kept = (map.get(key) || []).filter((t) => now - t < windowMs);
    map.set(key, kept);
    return kept;
  }
  /** Is there room for another try? Does not consume one. */
  private allowAttempt(key: string, max: number, windowMs: number): boolean {
    return this.prune(this.guesses, key, windowMs).length < max;
  }
  /** Record one FAILED try. A success deliberately records nothing. */
  private countAttempt(key: string, windowMs = 10 * 60_000): void {
    const kept = this.prune(this.guesses, key, windowMs);
    kept.push(Date.now());
    this.guesses.set(key, kept);
  }

  private hashToken(token: string) { return createHash('sha256').update(token).digest('hex'); }
  private digits(s?: string | null) { return (s || '').replace(/\D/g, ''); }

  // Sliding-window in-memory throttle, keyed by council:email. NOTE: this is a
  // per-INSTANCE, best-effort guard. Behind a load balancer with many API
  // instances the authoritative rate limiting belongs at the gateway/WAF (or a
  // shared store like Redis) — see SCALING.md. The map is size-bounded here so it
  // can never leak memory under a flood of distinct keys.
  private attempts = new Map<string, number[]>();
  private static readonly THROTTLE_MAX_KEYS = 50_000;
  private throttle(key: string) {
    const now = Date.now();
    if (this.attempts.size > PortalService.THROTTLE_MAX_KEYS) {
      for (const [k, ts] of this.attempts) {
        if (!ts.some((t) => now - t < THROTTLE_WINDOW_MS)) this.attempts.delete(k);
      }
      // If still over budget (sustained flood of fresh keys), reset rather than grow.
      if (this.attempts.size > PortalService.THROTTLE_MAX_KEYS) this.attempts.clear();
    }
    const recent = (this.attempts.get(key) || []).filter((t) => now - t < THROTTLE_WINDOW_MS);
    recent.push(now);
    this.attempts.set(key, recent);
    if (recent.length > THROTTLE_MAX) throw new UnauthorizedException('Too many attempts — please wait a minute and try again.');
  }

  // ---- Registration ---------------------------------------------------------
  /**
   * Register a resident. If a customer with this email already exists (and has
   * no portal account yet) we LINK to it, so the resident's history — their
   * properties and past requests — is theirs from day one. Otherwise we create a
   * new customer record. Either way the account is bound 1:1 to a customer.
   */
  async register(council: string, dto: any, userAgent?: string) {
    const email = String(dto?.email || '').trim();
    const password = String(dto?.password || '');
    if (!EMAIL_RE.test(email)) throw new BadRequestException('Enter a valid email address');
    /* The mobile in the international form the SMS gateway takes, and the
       council's sign-up rules (crm-2026-11-05c). */
    const mobile = formatAuPhone(dto?.mobile, 'mobile');
    const rules = await this.signUpRules(council);
    if (mobile && rules.uniqueResidentMobile) await this.assertMobileFree(council, mobile, null);
    /*
     * The SAME rules as staff — see PasswordStore for why the split that looked
     * obvious ("residents are the public, hold them to less") is the wrong call
     * here. This account reaches a rates ledger, a card payment form and a
     * hardship application; a weaker rule for it is a statement about whose data
     * matters, and the breach notification reads the same either way.
     *
     * `id: null` because the account does not exist yet, so there is no history
     * to check — only the policy. The email is passed as an identifier, so
     * "jane.smith@…" cannot choose "janesmith2026".
     */
    await passwords.assertAcceptable(this.tenant, council,
      { kind: 'resident', id: null, identifiers: [email, dto?.firstName, dto?.lastName] }, password);

    const accountId = await this.tenant.withUser(council, null, async (c) => {
      // Already registered?
      const taken = (await c.query(`SELECT 1 FROM property.portal_account WHERE email=$1`, [email])).rows[0];
      if (taken) throw new ConflictException('An account already exists for this email — try signing in instead.');

      /* ===================================================================
       * REGISTERING NEVER REACHES A RECORD THE COUNCIL ALREADY HOLDS.
       *
       * This used to look for an active customer with the same email address and
       * no portal account, and link the new login straight to it. That was an
       * account takeover of every resident the council already had on file and
       * who had not yet signed up - which, on a fresh install, is all of them,
       * because their records came out of the rates roll or the data import.
       * Type somebody's email address into the registration form and you received
       * their addresses, their rates balance and ledger, their payment history,
       * their service requests with the photographs attached, their permits,
       * their bookings and their hardship application. `PATCH /account` would
       * then let you change the phone number and email on the council's own
       * customer record, redirecting their post to you while you kept the login.
       *
       * `email_verified` was written `false` on the row and is read nowhere as an
       * authorisation input, so it protected nothing. The staff sign-on path says
       * this in as many words - "email_verified: false must never match anything:
       * this is the single most important line in the file" - and the resident
       * path did the thing that file calls the worst case.
       *
       * The security suite passed because it registers its residents on fresh
       * addresses, so this branch was never once exercised.
       *
       * There is no verification flow in the portal, so there is nothing here
       * that could make an email address safe to trust. But the product already
       * has the right answer and states it thirty lines below: a property is
       * added by a STAFF-VERIFIED CLAIM, never a self-granted link. So
       * registration now does what it should always have done, which is create a
       * record for somebody the council has not met, and connecting that person
       * to what the council holds is a decision an officer makes.
       *
       * The cost is a duplicate customer record where a resident registers with
       * the address the council already has for them. That is a data-quality task
       * with a note left on the existing record for staff to act on, and it is a
       * far better problem than the one it replaces.
       * =================================================================== */
      const known = (await c.query(
        `SELECT id FROM property.customer WHERE is_active AND lower(email::text)=lower($1)
           AND NOT EXISTS (SELECT 1 FROM property.portal_account pa WHERE pa.customer_id=customer.id)
         ORDER BY created_at LIMIT 1`, [email])).rows[0];
      const num = (await c.query(`SELECT meta.next_sequence_value('CUSTOMER_NUMBER') AS n`)).rows[0]?.n || null;
      const customer = (await c.query(
        `INSERT INTO property.customer (customer_number, kind, first_name, last_name, email, mobile, consent_given, consent_at)
         VALUES ($1,'person',$2,$3,$4,$5,true,now()) RETURNING id`,
        [num, dto.firstName || null, dto.lastName || null, email, mobile])).rows[0];
      if (known) {
        /* Left on the EXISTING record rather than the new one, because that is
           the file an officer has open when they wonder why there are two of
           somebody. It says what to check and what to do, and it is the visible
           replacement for a link that used to be made silently. */
        await c.query(
          `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
           VALUES ('customer',$1,'note','inbound',$2,$3,NULL)`,
          [known.id, 'Somebody registered for the resident app using this email address',
           `A resident-app account was created with ${email}, which is the address on this record. The two are NOT linked, `
           + `because registering cannot reach a record the council already holds: an email address is not proof of identity. `
           + `If this is the same person, confirm who they are and then merge the duplicate customer, or approve the property `
           + `claim they lodge. If it is not the same person, there is nothing to do and nothing has been disclosed.`]);
      }
      const acc = (await c.query(
        `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
         VALUES ($1,$2, crypt($3, gen_salt('bf',10)), false, now()) RETURNING id`,
        [customer.id, email, password])).rows[0];
      // Inside the same transaction, so a rolled-back registration cannot leave
      // a history row for an account that does not exist.
      await passwords.recordChange(this.tenant, council, { kind: 'resident', id: acc.id, identifiers: [] }, c);
      return acc.id as string;
    });

    // Read-after-write outside the transaction, then mint a session.
    /* THE ADDRESS PROVEN BEFORE THE ACCOUNT IS USED (crm-2026-11-05c). When
       the council asks for it, a new account gets no session: a code goes to
       the address and the resident types it in before anything else. The
       property is still linked, so nothing they entered is lost. */
    const session: any = rules.requireEmailVerification
      ? await this.startSignUpVerification(council, accountId, email)
      : await this.issueSession(council, accountId, userAgent);

    /* THE PROPERTY, AT SIGN-UP (0325). Optional, and never a reason for the
       registration to fail: the account exists by now, and a property that
       cannot be linked is reported back so the app can say what happened and
       offer My Properties, rather than leaving the resident with no account. */
    if (dto?.property && (dto.property.addressText || dto.property.propertyId)) {
      try {
        const acc = (await this.tenant.query<any>(council,
          `SELECT pa.customer_id AS "customerId", c.full_name AS name FROM property.portal_account pa
             JOIN property.customer c ON c.id = pa.customer_id WHERE pa.id = $1`, [accountId]))[0];
        const principal: any = { accountId, customerId: acc.customerId, email, name: acc.name || email };
        session.propertyLink = await this.addProperty(council, principal, dto.property);
      } catch (e: any) {
        session.propertyLink = { mode: 'failed', message: e?.message || String(e) };
      }
    }
    return session;
  }

  // ---- Login ----------------------------------------------------------------
  async login(council: string, email: string, password: string, userAgent?: string,
              ctx: { ip?: string } = {}) {
    email = String(email || '').trim();
    if (!email || !password) throw new BadRequestException('Enter your email and password');
    this.throttle(`${council}:${email.toLowerCase()}`);
    const a = (await this.tenant.query<any>(council,
      `SELECT pa.id, pa.customer_id AS "customerId", pa.is_active AS "isActive", pa.locked_until AS "lockedUntil",
              cu.is_active AS "customerActive",
              (pa.password_hash IS NOT NULL AND pa.password_hash = crypt($2, pa.password_hash)) AS ok
         FROM property.portal_account pa
         JOIN property.customer cu ON cu.id = pa.customer_id
        WHERE pa.email=$1`, [email, password]))[0];
    if (a && a.lockedUntil && new Date(a.lockedUntil) > new Date()) {
      await this.identity.record(council, a.id, 'sign_in_failed',
        { email, ip: ctx.ip, userAgent, detail: 'Refused while the account was locked' });
      throw new UnauthorizedException(`Too many failed attempts — this account is locked for ${LOCK_MINUTES} minutes.`);
    }
    if (!a || !a.ok) {
      if (a) {
        const next = (await this.tenant.query<any>(council,
          `UPDATE property.portal_account
              SET failed_login_count = failed_login_count + 1,
                  locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END
            WHERE id=$1 RETURNING locked_until`, [a.id, MAX_FAILED, String(LOCK_MINUTES)]))[0];
        /* RECORDED AGAINST THE ACCOUNT, AND ONLY WHEN THERE IS ONE. A failed
           attempt on an address that belongs to nobody is not a fact about any
           resident, and writing a row for it would let anybody fill this table
           with addresses of their choosing. */
        await this.identity.record(council, a.id, 'sign_in_failed', { email, ip: ctx.ip, userAgent });
        if (next?.locked_until && new Date(next.locked_until) > new Date()) {
          await this.identity.record(council, a.id, 'locked',
            { email, ip: ctx.ip, userAgent, detail: `Locked for ${LOCK_MINUTES} minutes after ${MAX_FAILED} failed attempts` });
          throw new UnauthorizedException(`Too many failed attempts — this account is now locked for ${LOCK_MINUTES} minutes.`);
        }
      }
      throw new UnauthorizedException('Incorrect email or password');
    }
    if (!a.isActive) throw new UnauthorizedException('This account has been deactivated');
    // The CUSTOMER behind the login has to be live too, not just the login. A
    // customer record is deactivated when it is merged into another one or
    // deleted, and until now only `validate` looked at that — so somebody whose
    // record had been merged away could still sign in successfully and then get
    // 401 on the very next request, which reads as "the app is broken" rather
    // than "this login is no longer the one to use". Refuse at the door, with a
    // sentence that tells them what to do about it.
    if (a.customerActive === false) {
      throw new UnauthorizedException('This login is no longer in use — your details have been moved to another record. Please contact the council.');
    }
    await this.tenant.query(council, `UPDATE property.portal_account SET failed_login_count=0, locked_until=NULL, last_login_at=now() WHERE id=$1`, [a.id]);

    /* ---- AN ADDRESS NOT YET CONFIRMED, WHERE THE COUNCIL REQUIRES IT ------
       The password was right, so this is the account holder; what is missing
       is proof of the address. No session until the code comes back. A code
       is sent only when there is no live one already, so signing in twice
       does not fill the inbox. (crm-2026-11-05c) */
    if ((await this.signUpRules(council)).requireEmailVerification) {
      const v = (await this.tenant.query<any>(council,
        `SELECT pa.email_verified AS ok, pa.email::text AS email,
                EXISTS (SELECT 1 FROM property.portal_email_verification ev
                         WHERE ev.account_id = pa.id AND ev.used_at IS NULL AND ev.expires_at > now()) AS pending
           FROM property.portal_account pa WHERE pa.id=$1`, [a.id]))[0];
      if (v && v.ok !== true) return this.startSignUpVerification(council, a.id, v.email, { send: !v.pending });
    }

    /* ---- THE SECOND FACTOR, WHERE THE RESIDENT HAS CHOSEN TO HAVE ONE -----
     *
     * Checked HERE, between the password being right and a session existing,
     * because that is the only place it cannot be skipped: there is no token
     * to hold and nothing to call with until the code comes back. The caller
     * gets a short-lived CHALLENGE instead of a session, and exchanges it at
     * `POST /api/portal/login/mfa`.
     *
     * The challenge is signed rather than stored, and carries only the account
     * id and an expiry. It is not a session: it authorises exactly one thing,
     * which is the submission of a code for that one account.
     *
     * Returns the ordinary session for everybody else, which is almost
     * everybody, so the common path is unchanged. */
    if (await this.mfaEnabled(council, a.id)) {
      return {
        mfaRequired: true,
        challenge: this.signMfaChallenge(council, a.id),
        expiresInMinutes: MFA_CHALLENGE_MINUTES,
      };
    }
    return this.issueSession(council, a.id, userAgent, ctx);
  }

  /* ===================================================================
   * SIGN-UP RULES (crm-2026-11-05c). Kept with the customer duplicate
   * settings, where a council already decides how strictly duplicates are
   * stopped, and switched on in the same staff screen.
   * ================================================================= */
  async signUpRules(council: string): Promise<{ uniqueResidentMobile: boolean; requireEmailVerification: boolean }> {
    const s: any = await this.customers.getSettings(council).catch(() => ({}));
    return { uniqueResidentMobile: s?.uniqueResidentMobile === true, requireEmailVerification: s?.requireEmailVerification === true };
  }

  /** Refuse a mobile another active customer already holds (last nine digits). */
  private async assertMobileFree(council: string, mobile: string, exceptCustomerId: string | null) {
    const taken = (await this.tenant.query<any>(council,
      `SELECT 1 FROM property.customer
        WHERE is_active AND right(regexp_replace(COALESCE(mobile,''),'\\D','','g'), 9) = $1
          AND ($2::uuid IS NULL OR id <> $2) LIMIT 1`, [phoneKey(mobile), exceptCustomerId]))[0];
    if (taken) {
      throw new ConflictException('That mobile number is already registered with the council. '
        + 'If you already have an account, sign in instead. Otherwise contact the council and they will sort it out.');
    }
  }

  /** Send the code (unless one is live) and hand back a ticket for the code screen. */
  private async startSignUpVerification(council: string, accountId: string, email: string, opts: { send?: boolean } = {}) {
    let to = email;
    if (opts.send !== false) {
      const sent: any = await this.identity.startVerification(council,
        { accountId, customerId: '', email, name: email } as any, undefined, {});
      to = sent?.to || email;
    }
    return {
      verificationRequired: true,
      verifyTicket: this.signVerifyTicket(council, accountId),
      to: opts.send === false ? email.replace(/^(.).*?(@.*)$/, '$1•••$2') : to,
      message: opts.send === false
        ? 'Confirm your email address to finish signing in. Use the code we sent you, or ask for a new one.'
        : 'We have emailed you a 6-digit code. Type it in to confirm your email address.',
    };
  }

  /* A ticket like the MFA challenge (`ver|` prefix, so neither can stand in
     for the other), good for the life of a code. It authorises exactly two
     things for one account: submitting the code, and asking for a new one. */
  private signVerifyTicket(council: string, accountId: string): string {
    const exp = Math.floor(Date.now() / 1000) + 60 * 60;
    const sig = createHmac('sha256', this.photoTicketSecret).update(`ver|${council}|${accountId}|${exp}`).digest('base64url');
    return `${accountId}.${exp}.${sig}`;
  }
  private readVerifyTicket(council: string, ticket: string): string {
    const parts = String(ticket ?? '').split('.');
    const again = 'Start again: sign in with your email and password.';
    if (parts.length !== 3) throw new UnauthorizedException(again);
    const [accountId, expRaw, sig] = parts;
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) throw new UnauthorizedException(again);
    const expect = Buffer.from(createHmac('sha256', this.photoTicketSecret).update(`ver|${council}|${accountId}|${exp}`).digest('base64url'));
    const got = Buffer.from(String(sig));
    if (expect.length !== got.length || !timingSafeEqual(expect, got)) throw new UnauthorizedException(again);
    return accountId;
  }

  /** The code from the email: confirms the address and only then signs in. */
  async confirmSignUpEmail(council: string, ticket: string, code: string, userAgent?: string, ctx: { ip?: string } = {}) {
    const accountId = this.readVerifyTicket(council, ticket);
    const a = (await this.tenant.query<any>(council,
      `SELECT pa.email::text AS email, pa.is_active AS "isActive", cu.is_active AS "customerActive"
         FROM property.portal_account pa JOIN property.customer cu ON cu.id = pa.customer_id WHERE pa.id=$1`, [accountId]))[0];
    if (!a || !a.isActive || a.customerActive === false) throw new UnauthorizedException('This account cannot be used. Please contact the council.');
    await this.identity.confirmVerification(council, { accountId, customerId: '', email: a.email, name: a.email } as any, code, { ip: ctx.ip, userAgent });
    if (await this.mfaEnabled(council, accountId)) {
      return { mfaRequired: true, challenge: this.signMfaChallenge(council, accountId), expiresInMinutes: MFA_CHALLENGE_MINUTES };
    }
    return this.issueSession(council, accountId, userAgent, ctx);
  }

  async resendSignUpEmail(council: string, ticket: string) {
    const accountId = this.readVerifyTicket(council, ticket);
    const a = (await this.tenant.query<any>(council, `SELECT email::text AS email, email_verified AS ok FROM property.portal_account WHERE id=$1`, [accountId]))[0];
    if (!a) throw new UnauthorizedException('Start again: sign in with your email and password.');
    if (a.ok === true) return { verificationRequired: false, message: 'Your email address is already confirmed. Sign in.' };
    return this.startSignUpVerification(council, accountId, a.email);
  }

  private async mfaEnabled(council: string, accountId: string): Promise<boolean> {
    const r = (await this.tenant.query<any>(council,
      `SELECT mfa_enabled AS "enabled" FROM property.portal_account WHERE id=$1`, [accountId]))[0];
    return r?.enabled === true;
  }

  /* The challenge is an HMAC over council, account and expiry, in the same
     shape and with the same domain separation as every other ticket in this
     service (`wb|`, `nb|`, `cr|`). `mfa|` is its prefix, so a ticket minted for
     a photo can never be presented as one of these. */
  private signMfaChallenge(council: string, accountId: string): string {
    const exp = Math.floor(Date.now() / 1000) + MFA_CHALLENGE_MINUTES * 60;
    const sig = createHmac('sha256', this.photoTicketSecret)
      .update(`mfa|${council}|${accountId}|${exp}`).digest('base64url');
    return `${accountId}.${exp}.${sig}`;
  }

  /** Reads a challenge back, or refuses. Never says WHICH part failed: a
   *  forged challenge and an expired one are the same answer to whoever is
   *  holding one they should not have. */
  private readMfaChallenge(council: string, challenge: string): string {
    const parts = String(challenge ?? '').split('.');
    if (parts.length !== 3) throw new UnauthorizedException('Start signing in again.');
    const [accountId, expRaw, sig] = parts;
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) throw new UnauthorizedException('Start signing in again.');
    const expect = Buffer.from(createHmac('sha256', this.photoTicketSecret)
      .update(`mfa|${council}|${accountId}|${exp}`).digest('base64url'));
    const got = Buffer.from(String(sig));
    if (expect.length !== got.length || !timingSafeEqual(expect, got)) {
      throw new UnauthorizedException('Start signing in again.');
    }
    return accountId;
  }

  /** The second half of a sign-in that needed a code. */
  async loginMfa(council: string, challenge: string, code: string, userAgent?: string,
                 ctx: { ip?: string } = {}) {
    const accountId = this.readMfaChallenge(council, challenge);
    await this.identity.verifyAtSignIn(council, accountId, code, { ip: ctx.ip, userAgent });
    /* ---- THE DOOR CHECKS THE SAME THINGS THE FIRST HALF DID ---------------
     * A challenge is good for five minutes, and `login` refuses a locked
     * account, a deactivated account and an account whose customer record has
     * been merged away. Issuing the session straight off the code would skip
     * all three: an officer who deactivates an account while the resident is
     * reaching for their phone would watch the sign-in succeed anyway. It is
     * read again rather than carried in the challenge, because the point is
     * that it may have CHANGED since the challenge was minted.
     */
    const a = (await this.tenant.query<any>(council,
      `SELECT pa.is_active AS "isActive", pa.locked_until AS "lockedUntil", cu.is_active AS "customerActive"
         FROM property.portal_account pa
         JOIN property.customer cu ON cu.id = pa.customer_id
        WHERE pa.id=$1`, [accountId]))[0];
    if (!a) throw new UnauthorizedException('Start signing in again.');
    if (a.lockedUntil && new Date(a.lockedUntil) > new Date()) {
      throw new UnauthorizedException(`Too many failed attempts — this account is locked for ${LOCK_MINUTES} minutes.`);
    }
    if (!a.isActive) throw new UnauthorizedException('This account has been deactivated');
    if (a.customerActive === false) {
      throw new UnauthorizedException('This login is no longer in use — your details have been moved to another record. Please contact the council.');
    }
    return this.issueSession(council, accountId, userAgent, ctx);
  }

  /*
   * A SESSION IS BORN ELEVATED, AND THEN STOPS BEING SO.
   *
   * `stepped_up_at` is stamped at sign-in rather than left null, because the
   * resident has just proved who they are: asking for the same password again
   * four seconds later protects nothing, and it teaches people that the prompt
   * is noise. What the step-up actually guards against is stated in migration
   * 0295 and it is the OTHER end of the session: a phone left open on a
   * kitchen table since last Tuesday, still signed in, now being used to point
   * a direct debit at a different bank account.
   *
   * So the elevation decays. Ten minutes after sign-in this stamp is stale and
   * the three acts that need it ask for the password again, in the session
   * where that is worth doing and not in the one where it is not.
   */
  private async issueSession(council: string, accountId: string, userAgent?: string,
                             ctx: { ip?: string } = {}) {
    const token = randomBytes(32).toString('base64url');
    await this.tenant.query(council,
      `INSERT INTO property.portal_session (account_id, token_hash, expires_at, user_agent, stepped_up_at)
       VALUES ($1,$2, now() + ($3 || ' hours')::interval, $4, now())`,
      [accountId, this.hashToken(token), String(SESSION_HOURS), userAgent || null]);
    const me = await this.account(council, await this.principalFor(council, accountId));
    /* RECORDED HERE, which is the only place both halves of a sign-in meet. A
     * resident with a second factor arrives through `loginMfa` and one without
     * through `login`, and a security history that recorded one and not the
     * other would be a history that says least about the accounts carrying the
     * most protection. */
    await this.identity.record(council, accountId, 'sign_in', { email: me?.email ?? null, ip: ctx.ip, userAgent });
    return { token, account: me };
  }

  private async principalFor(council: string, accountId: string): Promise<PortalPrincipal> {
    const r = (await this.tenant.query<any>(council,
      `SELECT pa.id AS "accountId", pa.customer_id AS "customerId", pa.email, cu.full_name AS name,
              cu.is_councillor AS "isCouncillor", cu.is_mayor AS "isMayor"
         FROM property.portal_account pa JOIN property.customer cu ON cu.id=pa.customer_id
        WHERE pa.id=$1`, [accountId]))[0];
    if (!r) throw new NotFoundException('Account not found');
    return r;
  }

  /** Validate a portal bearer token → the resident principal, or null. */
  async validate(council: string, token: string): Promise<PortalPrincipal | null> {
    if (!token) return null;
    const rows = await this.tenant.query<any>(council,
      `SELECT pa.id AS "accountId", pa.customer_id AS "customerId", pa.email, cu.full_name AS name, s.id AS "sessionId",
              cu.is_councillor AS "isCouncillor", cu.is_mayor AS "isMayor"
         FROM property.portal_session s
         JOIN property.portal_account pa ON pa.id=s.account_id
         JOIN property.customer cu ON cu.id=pa.customer_id
        WHERE s.token_hash=$1 AND s.expires_at > now() AND pa.is_active AND cu.is_active`, [this.hashToken(token)]);
    if (!rows[0]) return null;
    // Write last_seen_at at most once a minute per session rather than on every
    // request. This ran as a second query and a real row UPDATE on every single
    // authenticated portal call; with 100,000 residents that is a continuous
    // write stream into a hot table, with the WAL traffic and autovacuum load
    // that implies, to maintain a timestamp nothing reads at finer than
    // fifteen-minute granularity.
    this.touchPortalSession(council, rows[0].sessionId);
    return {
      accountId: rows[0].accountId, customerId: rows[0].customerId, email: rows[0].email, name: rows[0].name,
      sessionId: rows[0].sessionId, isCouncillor: !!rows[0].isCouncillor, isMayor: !!rows[0].isMayor,
    };
  }

  /** Bounded record of which sessions have had their last_seen_at written recently. */
  private readonly lastSeenWrites = new TtlCache<number>(50_000);

  private touchPortalSession(council: string, sessionId: string): void {
    if (!sessionId) return;
    const key = `${council.toUpperCase()}:${sessionId}`;
    if (this.lastSeenWrites.get(key)) return;
    this.lastSeenWrites.set(key, Date.now(), Number(process.env.SESSION_TOUCH_MS ?? 60_000));
    this.tenant.query(council, `UPDATE property.portal_session SET last_seen_at=now() WHERE id=$1`, [sessionId]).catch(() => {});
  }

  async logout(council: string, token: string, ctx: { ip?: string; userAgent?: string } = {}) {
    if (token) {
      /* The account is read from the row being deleted, so a sign-out is
         recorded against the right resident without the caller naming one. */
      const gone = (await this.tenant.query<any>(council,
        `DELETE FROM property.portal_session WHERE token_hash=$1 RETURNING account_id AS "accountId"`,
        [this.hashToken(token)]))[0];
      if (gone?.accountId) {
        await this.identity.record(council, gone.accountId, 'sign_out', { ip: ctx.ip, userAgent: ctx.userAgent });
      }
    }
    return { ok: true };
  }

  async changePassword(council: string, p: PortalPrincipal, oldPassword: string, newPassword: string,
                       ctx: { ip?: string; userAgent?: string } = {}) {
    // The current password is checked FIRST, before the new one is assessed, for
    // the same reason as the staff path: the other order turns this endpoint
    // into an oracle for "has this account ever used this string?", which is
    // exactly what the reuse history must never disclose.
    const ok = (await this.tenant.query<any>(council,
      `SELECT (password_hash = crypt($2, password_hash)) AS ok FROM property.portal_account WHERE id=$1`, [p.accountId, oldPassword]))[0]?.ok;
    if (!ok) throw new BadRequestException('Your current password is incorrect');
    await passwords.assertAcceptable(this.tenant, council,
      { kind: 'resident', id: p.accountId, identifiers: [p.email, p.name] }, String(newPassword ?? ''));
    await this.tenant.query(council,
      `UPDATE property.portal_account SET password_hash=crypt($2, gen_salt('bf',10)), password_changed_at=now() WHERE id=$1`, [p.accountId, newPassword]);
    await passwords.recordChange(this.tenant, council, { kind: 'resident', id: p.accountId, identifiers: [] });
    // Sign out other devices. The comment said this happened; the code did not
    // do it — so a resident who changed their password precisely because they
    // believed someone else had access left that other session live for up to a
    // fortnight. The staff equivalent (AuthService.resetPassword) has always
    // done this. Sessions other than the caller's are removed; the caller stays
    // signed in on the device they just used.
    await this.tenant.query(council,
      `DELETE FROM property.portal_session WHERE account_id=$1 AND id <> COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
      [p.accountId, p.sessionId ?? null]);
    await this.identity.record(council, p.accountId, 'password_changed',
      { email: p.email, ip: ctx.ip, userAgent: ctx.userAgent, detail: 'Other devices were signed out' });
    return { ok: true };
  }

  // ---- Resident-app configuration -------------------------------------------
  /** Which app modules are enabled for this council. A module absent from the map
   *  is enabled by default; admins turn one off (in the staff web app) by setting
   *  it false. The app hides any module the map marks false. */
  /* CACHED, because `assertModuleEnabled` below is on the front of sixty-five
   * resident endpoints and this was a real SELECT on platform.council every time
   * one of them was called. On a 100,000-resident council that is one extra round
   * trip and one extra read of the settings blob per screen the app draws — the
   * exact shape CacheService's COUNCIL namespace exists for, and the shape
   * BrandService already uses for the neighbouring key in the same row.
   *
   * The switches change when an administrator flips one on Administration →
   * Resident App, which bumps the namespace (see ConfigController.setResidentApp),
   * so propagation is immediate on the writing instance and one signal poll
   * elsewhere. The worst case is a resident seeing a tile for a few seconds after
   * it was switched off, and the endpoint behind it is re-checked on the next
   * call — which is the same guarantee every other cached council setting gives. */
  /* A RESIDENT SWITCH IS NOT THE WHOLE ANSWER ANY MORE.
     A council can now switch a module off for its own staff as well, and a
     resident front door onto a module the council does not run is a door into
     an empty room: a permit lodged into a module nobody can open, a venue
     booking the counter cannot take. So the two maps are settled together here
     (config/modules.catalogue.ts) and what comes out is what is actually
     available. The resident map still wins on its own terms — a council can run
     venues for its staff and keep them off the app — but it can no longer
     promise a resident something the staff side cannot deliver. */
  async appConfig(council: string) {
    return this.cache.wrap(council, CACHE_NS.COUNCIL, 'residentAppModules', CACHE_TTL.council, async () => {
      const rows = await this.tenant.query<any>(council,
        `SELECT settings->'residentApp'->'modules'   AS m,
                settings->'staffApp'->'modules'      AS s,
                settings->'residentApp'->'placement' AS p,
                settings->'maps'->'defaultCenter'    AS mc,
                settings->'maps'->'defaultZoom'      AS mz
           FROM platform.council LIMIT 1`);
      const stored = (rows[0]?.m || {}) as Record<string, boolean>;
      const on = effectiveModules({ resident: stored, staff: (rows[0]?.s || {}) as Record<string, boolean> });
      // Start from what the administrator stored, so a key this catalogue does
      // not know about is passed through untouched rather than quietly dropped,
      // then overlay what the dependencies settled to.
      const modules: Record<string, boolean> = { ...stored };
      for (const [q, v] of Object.entries(on)) {
        if (q.startsWith('resident:')) modules[q.slice('resident:'.length)] = v;
      }
      /* WHERE each module is offered, which is presentation and nothing else.
         It is sent beside `modules` rather than folded into it on purpose: a
         module shown only in the menu is fully USABLE, so it has to stay `true`
         in the map the endpoints are gated on. Folding the two together would
         make "not on the home screen" and "switched off" the same fact, and the
         first one must not close a door. */
      const placementStored = (rows[0]?.p || {}) as Record<string, any>;
      const placement: Record<string, { home: boolean; menu: boolean }> = {};
      for (const k of Object.keys(modules)) placement[k] = placementOf(placementStored, k);
      /* ---- AND ONE PLACEMENT KEY THAT IS NOT A MODULE -------------------
       *
       * `bin_days` is the card at the top of the resident's home screen that
       * says which bin goes out and when. It is not a module and must not
       * become one: it has no screen of its own, no menu destination that
       * would work (the bin calendar is opened against a PROPERTY), and
       * switching it off has to close no door.
       *
       * Which is exactly what placement is for. Off the home screen, the bin
       * calendar is still reached from the property, so this is a decision
       * about the home screen and nothing else. It is listed here rather than
       * left to default because the screen that edits placement draws its rows
       * from what this returns, and a key the app honours but the council
       * cannot see is a setting nobody can change.
       *
       * It defaults to ON, like every other placement, so no council's app
       * changes on upgrade. */
      placement.bin_days = placementOf(placementStored, 'bin_days');
      /* Build 33 (item 19): where the resident's map picker opens when there is
         no better place to start, from the same council map setting the staff
         maps use. */
      const mc = rows[0]?.mc || {};
      const lat = Number(mc.lat), lng = Number(mc.lng);
      const map = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng, zoom: Number(rows[0]?.mz) || 15 } : null;
      return { modules, placement, map };
    });
  }

  /* =========================================================================
   * THE RESIDENT'S MENU, SO A COUNCIL CAN CHANGE IT WITHOUT A NEW APP.
   *
   * WHAT WAS WRONG. The resident app's menu is a fixed `MENU` array in
   * components/AppHeader.tsx and a fixed set of tiles in HomeScreen.tsx. The
   * labels, the sub-lines, the order and the three section headings are
   * compiled into the bundle, so a council that wanted "Concierge" called
   * "Book an appointment", or wanted its own published form on the home screen
   * rather than two taps down inside Council Forms, needed a new build of the
   * resident app. On the web PWA that is an export and a repackage. In an App
   * Store build it is a resubmission and a review. Neither is a thing a
   * council should have to buy in order to rename a menu entry.
   *
   * meta.nav_item has existed since migration 0129 for exactly this, and that
   * migration's own header says "the staff web sidebar; the resident app menu
   * later". This is later. 0294 gives the table an audience, a fourth target
   * kind ('module', naming a built-in part of the app), a home-screen flag and
   * a sub-line.
   *
   * ---- WHAT IS SENT, AND WHAT DELIBERATELY IS NOT ------------------------
   *
   * SENT: a label, a sub-line, a section, an order, whether it belongs on the
   * home screen, an icon NAME, and what it opens — a module key, a published
   * form key, or a URL.
   *
   * NOT SENT: a route. RootNavigator.tsx explains at length why a screen name
   * that arrived from outside the app is checked against an allow-list rather
   * than trusted — a crafted `?lgerpPush=` could once put a resident on a
   * staff screen — and a menu composed by staff in a database is outside the
   * app. So a 'module' item carries a KEY, the app matches it against its own
   * built-in registry, and the destination never crosses the wire. A key this
   * council has typed and the installed app does not know is skipped by the
   * app rather than drawn, so a council running an older build is never shown
   * an entry that goes nowhere.
   *
   * ---- FOUR THINGS ARE DROPPED HERE, EVERY ONE OF THEM RE-CHECKED --------
   *
   * The navigation designer validates on the way in. This re-checks on the way
   * out, because the designer is one route and a row in a table outlives the
   * route that wrote it.
   *
   *   A LIST ('query') is dropped, always. A low-code list is a SELECT over an
   *   allow-listed BUSINESS source and the runtime that runs one requires
   *   `lowcode.run` plus the data permission for that source. Nothing in that
   *   engine scopes a row to one person, there is no resident-scoped source,
   *   and so a resident-facing list is a list of OTHER RESIDENTS' records.
   *   That is the one thing this product's privacy model exists to prevent.
   *   The designer refuses to save one and migration 0294 carries a CHECK
   *   constraint that refuses to store one; this is the third of the three,
   *   and it is the one that holds if a future route forgets.
   *
   *   A FORM the resident may not see is dropped. meta.screen.resident_facing
   *   defaults to false and exists because the portal once served every
   *   published screen, including the dashboards and search screens an
   *   administrator built for staff (migration 0283). A nav item is a second
   *   door onto the same renderer, so it asks the same question: is this
   *   screen active, resident-facing, and does it have a published version.
   *   Any no and the entry is not drawn — rather than drawn and then refused
   *   on the tap, which teaches a resident the app is broken.
   *
   *   A MODULE THE COUNCIL HAS SWITCHED OFF is dropped. Otherwise the
   *   navigation designer would be a way back in: a council switches Permits
   *   off on the Modules screen and a menu entry pointing at `permits` would
   *   put the tile back. Presentation must never re-open a door. The endpoints
   *   behind it would refuse anyway (assertModuleEnabled), which is exactly
   *   why the entry must not be offered.
   *
   *   A URL THAT IS NOT http(s) is dropped. `javascript:` in a menu label is
   *   the oldest trick there is, and the app opens a URL item in a new window
   *   rather than navigating itself to it.
   *
   * ---- WHY IT IS NOT GATED ON A MODULE SWITCH ---------------------------
   *
   * This is the app's own shell, like `account`: it answers for every
   * signed-in resident whatever the council has switched off. A council that
   * had turned Council Forms off would otherwise lose their relabelling of
   * Rates along with it, which is not a thing the forms switch was ever
   * supposed to mean.
   *
   * Cached in the COUNCIL namespace, which every write to the navigation
   * designer and to platform.council.settings bumps, so an administrator's
   * change reaches residents on their next foreground rather than after a TTL.
   * ========================================================================= */
  async residentNav(council: string) {
    return this.cache.wrap(council, CACHE_NS.COUNCIL, 'residentNav', CACHE_TTL.council, async () => {
      /* One query and one round trip. The screen checks are two left joins
         rather than a lookup per item, for the reason LowcodeNavService.runtime
         sets out about the staff menu: this is read on launch and on every
         foreground, so a per-item lookup would be ten round trips before the
         app could draw its menu. */
      const rows = await this.tenant.query<any>(council,
        `SELECT n.id, n.section, n.label, n.sub_label AS "subLabel", n.icon,
                n.target_type AS "targetType", n.target_key AS "targetKey", n.url,
                n.sort_order AS "sortOrder", n.show_on_home AS "showOnHome",
                (s.id IS NOT NULL AND s.is_active AND s.resident_facing
                   AND v.screen_id IS NOT NULL) AS "formOpenToResidents"
           FROM meta.nav_item n
           LEFT JOIN meta.screen s
                  ON n.target_type = 'screen' AND s.key = n.target_key
           LEFT JOIN meta.screen_version v
                  ON v.screen_id = s.id AND v.state = 'published'
          WHERE n.is_active AND n.audience IN ('resident', 'both')
          ORDER BY n.sort_order, n.label`);

      const { modules } = await this.appConfig(council);
      const residentKeys = new Set(MODULE_SWITCHES.filter((m) => m.side === 'resident').map((m) => m.key));

      const items: Array<Record<string, any>> = [];
      for (const r of rows) {
        const label = String(r.label || '').trim();
        if (!label) continue;
        let target: Record<string, string> | null = null;
        if (r.targetType === 'module') {
          const key = String(r.targetKey || '').trim();
          // Known to the catalogue AND on. An unknown key is a council naming
          // something this build does not have; an off one is a door the
          // Modules screen closed and a menu may not re-open.
          if (!residentKeys.has(key) || modules[key] === false) continue;
          target = { kind: 'module', key };
        } else if (r.targetType === 'screen') {
          if (r.formOpenToResidents !== true) continue;
          target = { kind: 'form', key: String(r.targetKey || '').trim() };
        } else if (r.targetType === 'url') {
          const url = String(r.url || '').trim();
          if (!/^https?:\/\//i.test(url)) continue;
          target = { kind: 'url', url };
        } else {
          // 'query', or anything a later migration adds that this code has not
          // been taught. Dropped rather than guessed at.
          continue;
        }
        items.push({
          id: r.id,
          label,
          sub: String(r.subLabel || '').trim() || null,
          section: String(r.section || '').trim() || null,
          icon: String(r.icon || '').trim() || null,
          order: Number(r.sortOrder ?? 100),
          /* NULL on a renaming, deliberately. WHERE a built-in module shows —
             home screen, menu or both — is the `placement` map on app-config,
             and that has to stay the only answer to that question. A second
             answer here would mean two settings that can disagree, and the one
             a council edited most recently winning by accident. So a 'module'
             entry changes what a module is CALLED and where it SITS within its
             section, and nothing about whether it is on the front page. */
          home: target.kind === 'module' ? null : r.showOnHome === true,
          target,
        });
      }
      return { items };
    });
  }

  /**
   * THE TENANT'S OWN NAME, for anything the resident reads as coming from their
   * council.
   *
   * This used to be a constant, `'Digital City Council'`, sitting inside the
   * service-request detail and signing every council entry on the timeline of
   * both a service request and a councillor request. LGERP is multi-tenant: a
   * Ballina resident opened their pothole report and read a reply attributed to
   * a council that is not theirs, and a DEMO instance signed itself with a name
   * that is not even the seeded one ("Demo Regional Council"). It is the last
   * hardcoded tenant name in the API.
   *
   * The shape is the one eight other services already use (certificates, MFA,
   * rates notices, community events): read `platform.council.name`, fall back to
   * something neutral rather than to another council's name. It is cached in the
   * COUNCIL namespace beside `appConfig` for the same reason that one is: the
   * name is read on every request detail and it changes when an administrator
   * renames the council, which bumps the namespace.
   */
  private async councilName(council: string): Promise<string> {
    return this.cache.wrap(council, CACHE_NS.COUNCIL, 'councilName', CACHE_TTL.council, async () => {
      const rows = await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`);
      return String(rows[0]?.name || '').trim() || 'Council';
    });
  }

  /* =========================================================================
   * MODULE SWITCHES ARE A SERVER RULE, NOT A MENU
   *
   * Administration → Resident App has thirteen switches. Ten of them used to do
   * nothing but hide a tile: the app stopped drawing the button, and every
   * endpoint behind it kept answering. A council that switched Permits off
   * because it does not take permit applications through the app still had a
   * live "apply for a permit" API, reachable by anyone with a resident account
   * and the URL — and the applications would land in a queue nobody was
   * watching. Only rates, notifications and venue bookings asserted anything.
   *
   * `assertModuleEnabled` is the one helper all thirteen now go through. A key
   * that is absent from the map is ENABLED — that has always been the contract
   * (a council that has never touched the screen gets everything), and it means
   * this change cannot switch anything off by surprise.
   *
   * TWO KEYS DELIBERATELY ASSERT NOTHING, and this is the important part:
   *
   *   • `account` — a resident must always be able to see and correct the
   *     contact details the council holds about them. That is not a feature a
   *     council gets to switch off; it is how somebody stops a rates notice
   *     going to an address they moved out of. The switch hides the tile.
   *   • notification PREFERENCES — `notifications` refuses the inbox, but
   *     /api/portal/notification-preferences and the two channel/preference
   *     writes stay reachable whatever the switch says. They are the resident's
   *     own consent: a person must always be able to say "stop messaging me",
   *     and a council that hides the notifications tile must not thereby trap
   *     somebody in messages they cannot turn off.
   *
   * Two more are deliberately left open for narrower reasons, noted at the
   * methods themselves: `address-search` (a typeahead over the public street
   * register, shared by more than one wizard) and `location-types` (a small
   * reference list). Neither returns anything about a resident.
   * ========================================================================= */
  /** Refuse if the council has switched this module off in the resident app. */
  /** The same switch check, for routes served by another module's service. */
  assertResidentModule(council: string, key: string, label: string) { return this.assertModuleEnabled(council, key, label); }

  private async assertModuleEnabled(council: string, key: string, label: string) {
    const cfg = await this.appConfig(council);
    if (cfg.modules?.[key] === false) throw new ForbiddenException(`${label} are not available in this council’s app.`);
  }

  /**
   * The resident's own custom customer fields (label/type/section/order + any
   * lookup options) so the Account screen can render them. Resident-safe: only
   * visible, non-system custom fields, no internal metadata.
   *
   * `required`, `helpText` and `maxLength` are part of that contract, not extras.
   * The save path validates every custom field it is sent against the same
   * metadata, so a field staff marked mandatory refuses the whole save — and the
   * app, never told which fields those were, drew them all identically and gave
   * the resident a Save button that could not succeed and no way to see why. The
   * screen has to be shown the rule it is going to be judged against.
   */
  /**
   * Custom customer fields a RESIDENT must never be handed.
   *
   * `accountFields` published every visible custom field on the customer entity
   * and `updateAccount` accepted every one of them back, which meant My Account
   * offered a resident a tick box marked "Deceased", a "Date of death", a "Do
   * not contact" flag and the concession-card fields, and wrote whatever they
   * chose onto their own customer master where staff then read it. These are
   * back-office lifecycle and entitlement fields: a council records them, on
   * evidence, about a person. A person does not assert them about themselves.
   *
   * Matched on the code rather than listed exactly, because a council adds its
   * own fields through the designer and will spell them its own way. Anything
   * genuinely resident-editable and unluckily named can be renamed, which is a
   * better failure than the one this replaces.
   */
  private static readonly STAFF_ONLY_CUSTOMER_FIELDS = [
    /deceased/i, /date_?of_?death/i, /do_?not_?contact/i,
    /concession/i, /pension/i, /\bacn\b/i,
    /debt|hardship|bankrupt/i, /vip|flag|alert|watch/i,
  ];

  /* =========================================================================
   * DETAILS THAT COME AS A SET (crm-2026-11-05c).
   *
   * Ticking "Registered for GST" now needs the ABN, and a driver licence
   * number needs its state and expiry. The ABN is checked against the ATO's
   * check-digit rule, so a mistyped one is caught here rather than on an
   * invoice. The ABN is the resident's own business detail, so it is no
   * longer in the staff-only list above; the ACN stays there.
   * ======================================================================= */
  static abnValid(raw: any): boolean {
    const d = String(raw ?? '').replace(/\D/g, '');
    if (!/^\d{11}$/.test(d)) return false;
    const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
    const n = d.split('').map(Number); n[0] -= 1;
    return n.reduce((sum, x, i) => sum + x * w[i], 0) % 89 === 0;
  }
  static checkAccountDetails(payload: Record<string, any>, existing: Record<string, any>, businessName?: any) {
    const val = (k: string) => (k in payload ? payload[k] : existing?.[k]);
    const yes = (v: any) => v === true || ['true', 'yes', 'y', '1', 'on'].includes(String(v ?? '').trim().toLowerCase());
    if ('abn' in payload && payload.abn != null && String(payload.abn).trim() !== '') {
      if (!PortalService.abnValid(payload.abn)) throw new BadRequestException('That ABN is not valid. An ABN is 11 digits, for example 51 824 753 556. Check it against your ABN record.');
      const d = String(payload.abn).replace(/\D/g, '');
      payload.abn = `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}`;
    }
    if (yes(val('gst_registered')) && ('gst_registered' in payload || 'abn' in payload) && !String(val('abn') ?? '').trim()) {
      throw new BadRequestException('You ticked Registered for GST, so enter your ABN too.');
    }
    void businessName;
    const licKey = Object.keys(payload).find((k) => /licen[cs]e/i.test(k) && !/state|expir/i.test(k));
    if (licKey && String(payload[licKey] ?? '').trim()) {
      const stateKey = Object.keys(payload).find((k) => /licen[cs]e/i.test(k) && /state/i.test(k));
      const expKey = Object.keys(payload).find((k) => /licen[cs]e/i.test(k) && /expir/i.test(k));
      if (stateKey && !String(val(stateKey) ?? '').trim()) throw new BadRequestException('Choose the state or territory that issued your driver licence.');
      if (expKey && !String(val(expKey) ?? '').trim()) throw new BadRequestException('Enter the expiry date on your driver licence.');
    }
  }

  private static residentMayEdit(code: string): boolean {
    return !PortalService.STAFF_ONLY_CUSTOMER_FIELDS.some((re) => re.test(code));
  }

  async accountFields(council: string) {
    const all = await this.meta.getFields(council, 'customer');
    const fields = (all.fields || [])
      .filter((f: any) => f.isCustom && f.visible)
      .filter((f: any) => PortalService.residentMayEdit(String(f.code || '')));
    const out: any[] = [];
    for (const f of fields) {
      let options: Array<{ code: string; label: string }> | undefined;
      if (f.lookupSetCode) options = await this.meta.getLookup(council, f.lookupSetCode).catch(() => []);
      out.push({
        code: f.code, label: f.formLabel, dataType: f.dataType, fieldGroup: f.fieldGroup || null,
        displayOrder: f.displayOrder, readonly: !!f.readonly, options,
        required: !!f.mandatory,
        helpText: f.hint || null,
        maxLength: f.maxLength ?? null,
      });
    }
    return { fields: out };
  }

  // ---- Venue booking (resident self-service) --------------------------------
  /** Refuse if the council has switched the Venue Bookings module off in the app. */
  /** Ticketing in the app sits under Venue Bookings (the BR document's own home for it). */
  assertTicketsEnabled(council: string) { return this.assertModuleEnabled(council, 'venue_bookings', 'Event tickets'); }

  private assertVenueEnabled(council: string) {
    return this.assertModuleEnabled(council, 'venue_bookings', 'Venue bookings');
  }

  /** Bookable venues for residents — only the public-facing facts. Optional
   *  "search venue" criteria (matching the iConcierge filter step): venue type =
   *  category, facility type = amenity, event type, and a minimum attendee count
   *  the venue's capacity must accommodate. */
  async venuesForResident(council: string, criteria: any = {}) {
    await this.assertVenueEnabled(council);
    const all = await this.venue.listVenues(council, { activeOnly: true });
    const internal = new Set((await this.tenant.query<any>(council, `SELECT id FROM property.venue WHERE is_internal`)).map((r) => r.id));
    let list = all.filter((v: any) => v.isBookable !== false && !internal.has(v.id));
    const eq = (a: any, b: any) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
    // A blank value or the "Show all" option means "don't filter on this".
    const applies = (v: any) => v != null && String(v).trim() !== '' && !['show all', 'select all'].includes(String(v).trim().toLowerCase());
    if (applies(criteria.venueType)) list = list.filter((v: any) => eq(v.category, criteria.venueType));
    if (applies(criteria.facilityType)) {
      // Facility type may be stored as the venue's facility_type, or as an amenity —
      // amenities are keys (e.g. "aircon"), so match on the key OR its display label.
      const want = String(criteria.facilityType).trim().toLowerCase();
      list = list.filter((v: any) => {
        if (eq(v.facilityType, criteria.facilityType)) return true;
        const amen = Array.isArray(v.amenities) ? v.amenities : [];
        return amen.some((a: any) => eq(a, criteria.facilityType) || (AMENITY_LABELS[String(a).toLowerCase()] || '').toLowerCase() === want);
      });
    }
    if (criteria.attendees != null && criteria.attendees !== '') { const n = Number(criteria.attendees); if (n > 0) list = list.filter((v: any) => v.capacity == null || Number(v.capacity) >= n); }
    // Event type is filtered by which venues declare support for it, when configured.
    if (criteria.eventType) list = list.filter((v: any) => !Array.isArray(v.eventTypes) || v.eventTypes.length === 0 || v.eventTypes.some((e: any) => eq(e, criteria.eventType)));
    /* The council's own default, read once for the whole list, so a venue whose
       own setting is NULL ("inherit") reports the answer that is actually true
       rather than defaulting to false. Read here and not per venue: a list of
       sixty halls must not become sixty settings queries. */
    const councilApproval = !!(await this.venue.getSettings(council).catch(() => ({} as any)))?.bookingsRequireApproval;
    return list.map((v: any) => this.publicVenue(v, councilApproval));
  }

  async venueForResident(council: string, id: string) {
    await this.assertVenueEnabled(council);
    const all = await this.venue.listVenues(council, { activeOnly: true });
    const v = all.find((x: any) => x.id === id);
    if (!v || v.isBookable === false) throw new NotFoundException('Venue not found');
    /* Build 43: the council's own meeting rooms are never shown to residents;
       a library venue tells the app to ask for a member number. */
    const [flags] = await this.tenant.query<any>(council, `SELECT is_internal, library_rates FROM property.venue WHERE id=$1`, [id]);
    if (flags?.is_internal) throw new NotFoundException('Venue not found');
    const detail = this.publicVenue(v, !!(await this.venue.getSettings(council).catch(() => ({} as any)))?.bookingsRequireApproval);
    // Custom intake fields for this venue (they drive the booking form). Public
    // fields, PLUS any field marked required: the booking is refused without a
    // required field, so one that the app never renders makes the venue unbookable
    // from the app — the resident fills the wizard in and is told at the last step
    // that an answer they were never asked for is missing.
    (detail as any).libraryRates = !!flags?.library_rates;
    detail.fields = (await this.tenant.query<any>(council,
      `SELECT field_key AS "fieldKey", label, field_type AS "fieldType", options, is_required AS "isRequired"
         FROM property.venue_field WHERE venue_id=$1 AND (show_public=true OR is_required=true) ORDER BY seq, label`, [id]))
      .map((f: any) => ({ ...f, options: f.options ? String(f.options).split(',').map((s: string) => s.trim()).filter(Boolean) : [] }));
    // The effective tentative-hold rule for a resident (the venue's own setting, else
    // the council default, and only when resident self-service holds are switched
    // on). The app shows a "hold it for now" option only when this says it may.
    detail.tentative = await this.venue.tentativePolicy(council, id, true).catch(() => ({ enabled: false, holdHours: 0 }));
    return detail;
  }

  /* `councilRequiresApproval` is the council-wide default, and it is a parameter
     rather than a lookup because this method is called once per venue in a list.
     The venue's own column is a NULLABLE OVERRIDE now (migration 0284), so the
     answer is resolved through VenueService.resolveApproval — the same rule the
     booking path enforces, not a second copy of it. It used to test the column
     `=== true`, which was right while the column was NOT NULL and would now tell
     every inheriting venue that no approval was needed.
     The resident's booking form reads this and says, before they start, whether
     they will be paying at the end or waiting to hear back. */
  private publicVenue(v: any, councilRequiresApproval = false) {
    return {
      id: v.id, name: v.name, description: v.description || null, locationText: v.locationText || v.location_text || null,
      capacity: v.capacity ?? null, amenities: Array.isArray(v.amenities) ? v.amenities : [],
      heroImage: v.heroImage || null, facilityType: v.facilityType || null, category: v.category || null,
      hourlyRate: v.hourlyRate ?? null, dailyRate: v.dailyRate ?? null, sessionRate: v.sessionRate ?? null,
      bondAmount: v.bondAmount ?? null, feeTaxable: v.feeTaxable !== false, minHours: v.minHours ?? null,
      requiresApproval: VenueService.resolveApproval(v.requiresApproval, councilRequiresApproval),
      tentativeEnabled: v.tentativeEnabled === true,
      hireConditions: v.hireConditions || null, accessNotes: v.accessNotes || null,
      // How much notice this venue needs. The app's date step asks the server which
      // dates are open (see venueOpenings) rather than working it out from this, but
      // the number itself is worth showing on the venue card.
      minNoticeDays: v.minNoticeDays != null ? Number(v.minNoticeDays) : 0,
      // Additional-Details step config (per venue).
      applicationFee: v.application_fee != null ? Number(v.application_fee) : 0,
      insuranceFee: v.insurance_fee != null ? Number(v.insurance_fee) : 0,
      minPublicLiability: v.min_public_liability != null ? Number(v.min_public_liability) : null,
    } as any;
  }

  /** Venue + event + facility types, for the "search / filter venues" step. */
  async venueLookups(council: string) {
    await this.assertVenueEnabled(council);
    const [venueTypes, eventTypes, facilityTypes] = await Promise.all([
      this.venue.listVenueTypes(council).catch(() => []),
      this.venue.listEventTypes(council).catch(() => []),
      this.venue.listFacilityTypes(council).catch(() => []),
    ]);
    return {
      venueTypes: (venueTypes as any[]).map((t) => t.name),
      eventTypes: (eventTypes as any[]).map((t) => t.name),
      facilityTypes: (facilityTypes as any[]).map((t) => t.name),
    };
  }

  /**
   * "Is this slot free?" — available, plus the taken slots that say why not,
   * DE-IDENTIFIED on the same terms as `venueCalendar` below.
   *
   * `VenueService.availability` is the STAFF answer and returns the clashing
   * booking rows whole: `eventName` and `bookingNumber` among them. That was
   * handed straight to the resident app, so asking whether next Saturday
   * afternoon was free came back naming the other hirer's event — and
   * `event_name` is free text the hirer typed into a box whose own placeholder
   * in this app reads "e.g. Sarah's 40th birthday". A neighbour's party, their
   * wedding, a funeral, a support-group meeting, one probe at a time across a
   * calendar.
   *
   * A resident needs to know a slot is taken, and needs nothing else about it, so
   * the start and end are all that leave here — the shape the de-identified
   * calendar already settled on. Mapped down rather than deleted field by field,
   * so a column added to the staff query in future cannot widen this response.
   */
  async venueAvailability(council: string, dto: any) {
    await this.assertVenueEnabled(council);
    if (!dto?.venueId || !dto?.startAt || !dto?.endAt) throw new BadRequestException('Choose a venue, start and end time');
    const res = await this.venue.availability(council, dto.venueId, dto.startAt, dto.endAt);
    const conflicts = (res.conflicts as Array<{ startAt: string; endAt: string }>)
      .map((c) => ({ startAt: c.startAt, endAt: c.endAt }));
    return { available: res.available, conflicts };
  }

  /** A venue's booked time-slots over a date range, DE-IDENTIFIED — residents see
   *  only that a slot is taken (start/end), never who booked it or the event. Staff
   *  see the full calendar in the web app. */
  async venueCalendar(council: string, id: string, from?: string, to?: string) {
    await this.assertVenueEnabled(council);
    const f = from || new Date().toISOString();
    const t = to || new Date(Date.now() + 62 * 86400000).toISOString();
    const slots = await this.tenant.query<any>(council,
      `SELECT start_at AS "startAt", end_at AS "endAt"
         FROM property.venue_booking
        WHERE venue_id=$1 AND status NOT IN ('cancelled','declined','lapsed')
          AND start_at < $3 AND end_at > $2
        ORDER BY start_at`, [id, f, t]);
    return { slots };
  }

  async venueQuote(council: string, dto: any) {
    await this.assertVenueEnabled(council);
    if (!dto?.venueId || !dto?.startAt || !dto?.endAt) throw new BadRequestException('Choose a venue, start and end time');
    return this.venue.quoteBooking(council, { venueId: dto.venueId, rateBasis: dto.rateBasis, startAt: dto.startAt, endAt: dto.endAt });
  }

  /** Available start-times for a date at the chosen duration (the "Venue Booking
   *  Time" step) — each slot already excludes clashes with existing bookings, days
   *  the venue is closed, times that have gone and the venue's notice period, so
   *  everything offered here is something the booking endpoint accepts.
   *  `excludeId` is the resident's own booking when they are editing it: its slot
   *  must be offered back, because moving a booking does not clash with itself. */
  async venueTimes(council: string, p: PortalPrincipal, venueId: string, date: string, durationMinutes: number, excludeId?: string, recurrence?: any) {
    await this.assertVenueEnabled(council);
    if (!venueId) throw new BadRequestException('Choose a venue');
    // A booking may only be excluded by the resident who owns it — otherwise anyone
    // could name someone else's booking and be told their slot was free.
    let exclude: string | undefined;
    if (excludeId) {
      const own = (await this.tenant.query<any>(council,
        `SELECT id FROM property.venue_booking WHERE id=$1 AND customer_id=$2`, [excludeId, p.customerId]))[0];
      exclude = own ? excludeId : undefined;
    }
    return this.venue.availableTimes(council, venueId, date, durationMinutes, exclude, recurrence);
  }

  /** Which dates this venue can be booked on, and why not when it can't — the app's
   *  date step asks this instead of showing a free calendar and finding out at
   *  submit. */
  async venueOpenings(council: string, venueId: string, from?: string, to?: string) {
    await this.assertVenueEnabled(council);
    if (!venueId) throw new BadRequestException('Choose a venue');
    return this.venue.openings(council, venueId, from, to);
  }

  /** Full cost breakdown incl. the Additional-Details fees (application fee unless
   *  already paid; public-liability shortfall fee unless cover meets the minimum). */
  async venueCosts(council: string, dto: any) {
    await this.assertVenueEnabled(council);
    if (!dto?.venueId || !dto?.startAt || !dto?.endAt) throw new BadRequestException('Choose a venue, start and end time');
    // The card surcharge rides with the quote, so the pay step can show what
    // the card will be charged in the same words as the booking's Pay screen.
    const settings = await this.venue.getSettings(council).catch(() => ({} as any));
    const quoted: any = await this.venue.bookingCosts(council, dto.venueId, {
      rateBasis: dto.rateBasis, startAt: dto.startAt, endAt: dto.endAt,
      applicationFeePaid: dto.applicationFeePaid === true, insuranceMeets: dto.insuranceMeets === true,
      feeCategoryId: dto.feeCategoryId || undefined,
      resources: Array.isArray(dto.resources) ? dto.resources.filter((r: any) => r?.resourceId && Number(r.quantity) > 0).map((r: any) => ({ resourceId: r.resourceId, quantity: Math.floor(Number(r.quantity)) })) : null,
      // A repeat booking is priced as the whole series (crm-2026-11-05d).
      recurrence: dto.recurrence && dto.recurrence.frequency ? dto.recurrence : undefined,
      byCustomer: true,
    } as any);
    return { ...quoted, cardSurchargePct: settings?.cardSurchargePct ?? null };
  }

  /** The hire tiers (Fee Categories) a resident can choose on the booking form. */
  async venueFeeCategories(council: string) {
    await this.assertVenueEnabled(council);
    return this.venue.listFeeCategories(council, { activeOnly: true });
  }

  async myVenueBookings(council: string, p: PortalPrincipal) {
    await this.assertVenueEnabled(council);
    let list = await this.venue.listBookings(council, { customerId: p.customerId }) as any[];
    /* A space released because the rest of a multi-space booking could not be
       made was never a booking the resident made, so it is not listed as one
       of theirs, cancelled (13 November resident testing). */
    const neverMade = new Set((await this.tenant.query<any>(council,
      `SELECT id FROM property.venue_booking WHERE customer_id=$1 AND status='cancelled' AND cancel_reason LIKE 'The multi-space booking % could not be completed'`, [p.customerId]).catch(() => [] as any[])).map((r: any) => r.id));
    if (neverMade.size) list = list.filter((b) => !neverMade.has(b.id));
    // Which of them still have money owing, so an approved booking that has
    // not been paid says "Awaiting payment" rather than looking settled.
    const owing = new Set((await this.tenant.query<any>(council,
      `SELECT b.id FROM property.venue_booking b
         LEFT JOIN property.ar_invoice i ON i.id = b.fee_invoice_id AND i.status <> 'cancelled'
         LEFT JOIN property.ar_invoice x ON x.id = b.extra_invoice_id AND x.status <> 'cancelled'
        WHERE b.customer_id = $1 AND COALESCE(i.balance, 0) + COALESCE(x.balance, 0) > 0.005`, [p.customerId]).catch(() => [] as any[])).map((r: any) => r.id));
    for (const b of list) b.paymentDue = owing.has(b.id);
    /* Held for payment: a "pay within 2 hours" booking not yet paid is still a
       hold that can lapse, so the app lists it with the tentative holds rather
       than with the bookings that are settled (13 November resident testing). */
    const held = new Set((await this.tenant.query<any>(council,
      `SELECT id FROM property.venue_booking WHERE customer_id=$1 AND payment_option='within_2h' AND pay_by IS NOT NULL AND pay_by > now() AND status IN ('requested','approved')`, [p.customerId]).catch(() => [] as any[])).map((r: any) => r.id));
    for (const b of list) b.heldForPayment = held.has(b.id) && (b.paymentDue === true || b.status === 'requested');
    // Attach each venue's hero image so the booking cards show the venue photo
    // (the resident's own list is small, so the extra weight is negligible).
    const ids = Array.from(new Set(list.map((b) => b.venueId).filter(Boolean)));
    if (ids.length) {
      const imgs = await this.tenant.query<any>(council, `SELECT id, hero_image AS "heroImage" FROM property.venue WHERE id = ANY($1::uuid[])`, [ids]);
      const map = new Map(imgs.map((r) => [r.id, r.heroImage]));
      for (const b of list) b.venueImage = map.get(b.venueId) || null;
    }
    return list;
  }

  /** One of the resident's own bookings, with its fee/payment state. */
  async venueBookingDetail(council: string, p: PortalPrincipal, id: string) {
    await this.assertVenueEnabled(council);
    const b = await this.venue.getBooking(council, id).catch(() => null);
    if (!b || b.customerId !== p.customerId) throw new NotFoundException('That booking is not on your account');
    const finance = await this.venue.bookingFinance(council, id);
    // The card surcharge belongs on the DETAIL, not only on the fee breakdown.
    // The detail screen is where the Pay button lives, so this is the last
    // number the resident sees before the card form — and it was the one number
    // that did not include the surcharge. They were quoted the outstanding
    // amount and charged more, and found out afterwards. Same source as
    // venueBookingFees so the two screens cannot disagree.
    const settings = await this.venue.getSettings(council).catch(() => ({} as any));
    // `outstanding` and `extraInvoice` both matter here. When a booking's price
    // rises after it was paid, the extra is raised as a SUPPLEMENTARY invoice;
    // returning only the primary one told the resident they owed $0.00 while the
    // app still showed a Pay button — money owed that the person paying it could
    // not see. The resident gets the same two numbers staff see.
    /* The hirer's own answers, cut to the questions they were actually asked.
       `residentVenueBooking` removes the raw blob; this puts back only the keys
       whose field the venue shows publicly or requires, which is the same set
       `venueForResident` labels. An answer a council's officer typed into an
       office-only field stays with the council. */
    const hiddenVenueKeys = (await this.tenant.query<any>(council,
      `SELECT field_key AS "fieldKey" FROM property.venue_field
        WHERE venue_id=$1 AND show_public = false AND is_required = false`, [b.venueId])
      .catch(() => [] as any[])).map((f: any) => String(f.fieldKey));
    return {
      ...this.residentVenueBooking(b),
      intakeData: PortalService.withoutHidden(b.intakeData ?? b.intake_data, hiddenVenueKeys),
      /* …AND THE QUESTION GOES WITH THE ANSWER. `VenueService.getBooking`
         attaches the venue's whole field list, unfiltered, so withholding the
         value while still naming the field, its hint and its options told the
         hirer exactly what the council had asked itself about their booking.
         `venueForResident` already filters the same list correctly; this is the
         detail response catching up with it. */
      fields: ((b.fields || []) as any[]).filter((f: any) => !hiddenVenueKeys.includes(String(f.fieldKey))),
      cardSurchargePct: settings?.cardSurchargePct ?? null,
      /* The series this date belongs to, as a whole (crm-2026-11-05d): every
         date, its hours and fee, and what is owed across them, so the Pay
         button can pay the series rather than one Tuesday of it. */
      series: b.seriesId ? PortalService.residentSeries(await this.venue.seriesSummary(council, id).catch(() => null)) : null,
      finance: {
        invoice: finance.invoice,
        extraInvoice: finance.extraInvoice,
        outstanding: finance.outstanding,
        payments: finance.payments,
        canPay: finance.canTake,
        // Why not, when not. See venuePayBlockedReason.
        payClosedReason: await this.venuePayBlockedReason(council, b, finance.outstanding, finance.canTake),
        awaitingApproval: b.status === 'requested',
      },
    };
  }

  /* =========================================================================
   *  WHY THERE IS NOTHING TO PAY ON THIS BOOKING YET
   *
   *  `canPay` on its own produces a screen with a missing button, which is the
   *  commonest way a resident ends up on the telephone: they can see a fee, they
   *  cannot see how to pay it, and nothing on the page says whether that is
   *  because the council has not finished with it or because something is
   *  broken. The sentence is written here, once, in the second person, and the
   *  app renders it rather than guessing from the status.
   *
   *  Returned for the HIRER'S OWN booking only, so it may name the council's
   *  process: it says nothing about any other hirer.
   * =======================================================================*/
  private async venuePayBlockedReason(council: string, b: any, outstanding: number, canPay: boolean): Promise<string | null> {
    if (canPay) return null;
    if (b.status === 'tentative') {
      return 'This is a hold rather than a booking. Confirm it to secure the hall, and you can pay the hire fee straight afterwards.';
    }
    if (b.status === 'declined' || b.status === 'cancelled' || b.status === 'lapsed') {
      return 'This booking is not going ahead, so there is nothing to pay.';
    }
    if (b.status === 'requested') {
      const policy = await this.venue.approvalPolicy(council, b.venueId, { feeCategoryId: b.feeCategoryId || null, eventType: b.eventType || null, attendees: b.attendees }).catch(() => ({ requiresApproval: true } as any));
      /* Both arms say the council has to approve it, because on a requested
         booking that is simply true. They differ in whether it is the council's
         normal process or an exception, which is the difference between "this is
         how it works here" and "this one is being looked at" — and the second
         arm is reachable: a council that switches to pay-now still has the
         requests it took before, and a resident opening one of those must not be
         told to try again shortly, because nothing changes by waiting. */
      return policy.requiresApproval
        ? 'The council is checking this booking. You will be able to pay the hire fee as soon as it is approved, and we will let you know when that happens.'
        : 'This booking still has to be approved by the council before the hire fee can be paid. We will let you know as soon as it is.';
    }
    if (!(outstanding > 0.005)) return null;   // nothing owing is not a blocked payment
    return 'The hire fee for this booking cannot be paid in the app at the moment. Please contact the council and they will take the payment for you.';
  }

  /**
   * Strip the council's internal working from a venue booking before it is
   * handed to the hirer.
   *
   * `VenueService.getBooking` is the STAFF row and was returned whole. It
   * carries the id of the officer who created the booking and the officer who
   * approved it, the general-ledger journals the bond was posted to, and the
   * pricing decisions staff made about this hire — a manual fee override, a
   * concession percentage, a discount and, in free text, the reason for it. None
   * of that is the hirer's business, and the discount reason in particular is an
   * internal note ("waived, mayor's request") written in the belief that only
   * staff would read it. What a booking's price ended up being is shown, in
   * full, by the fee breakdown and the invoice; how the council arrived at it
   * internally is not part of that answer.
   *
   * Removed rather than allow-listed because the resident app and the suites
   * legitimately read a long, mixed list of columns off this row in both naming
   * conventions, and an allow-list that had to enumerate them would go stale in a
   * different and quieter way. The names below are the internal columns; both
   * spellings of each are removed, so an alias cannot smuggle one through.
   */
  private residentVenueBooking(b: any) {
    const INTERNAL = [
      'created_by', 'createdBy', 'approved_by', 'approvedBy',
      'bond_journal_id', 'bondJournalId', 'refund_journal_id', 'refundJournalId',
      'fee_override', 'feeOverride', 'concession_pct', 'concessionPct',
      'discount_reason', 'discountReason',
      // The hirer's ANSWERS to the venue's questions, including the ones the
      // council cleared "Ask in public app" on. `venueForResident` filters the
      // QUESTIONS to public-or-required and this row carried the answers to all
      // of them straight past that filter, in both spellings. Removed here and
      // added back, filtered to the same key set, by `venueBookingDetail`, which
      // is the one resident screen that shows a single booking in full.
      'intake_data', 'intakeData',
    ];
    // `discount_amount` deliberately STAYS. It is money off the hirer's own
    // bill, it already appears as a line on the fee breakdown they are shown,
    // and hiding a number the person is paying would be the opposite of the
    // point. What is removed is why the council granted it.
    const out: any = { ...b };
    for (const k of INTERNAL) delete out[k];
    return out;
  }

  /** The itemised fee breakdown for the resident's OWN booking (the "Fees" view):
   *  every fee line with GST, any card surcharge, and the total. Scoped to them. */
  async venueBookingFees(council: string, p: PortalPrincipal, id: string) {
    await this.assertVenueEnabled(council);
    const b = await this.venue.getBooking(council, id).catch(() => null);
    if (!b || b.customerId !== p.customerId) throw new NotFoundException('That booking is not on your account');
    const conf = await this.venue.bookingConfirmation(council, id);
    const fin = await this.venue.bookingFinance(council, id);
    const settings = await this.venue.getSettings(council).catch(() => ({} as any));
    /* SEVERAL SPACES, ONE INVOICE (13 November resident testing). A space in a
       multi-space booking was shown with ITS OWN fee lines beside the balance of
       the WHOLE booking's invoice, so the screen said a total of $1,073.55 and
       "Payable now $947.10" for the same booking. Every space's lines are shown
       together now, each named for its venue, so the lines, the total and the
       amount payable are all the same booking. */
    const cartId = (await this.tenant.query<any>(council, `SELECT cart_id AS "cartId" FROM property.venue_booking WHERE id=$1`, [id]))[0]?.cartId || null;
    if (cartId) {
      const k: any = await this.venue.getCart(council, cartId).catch(() => null);
      const live = (k?.spaces || []).filter((x: any) => !['cancelled', 'declined', 'lapsed'].includes(x.status));
      if (k && live.length > 1) {
        const lines: any[] = []; let grandTotal = 0; let totalGst = 0; let bond = 0;
        for (const sp of live) {
          const c2: any = await this.venue.bookingConfirmation(council, sp.id);
          for (const l of c2.lines || []) lines.push({ ...l, label: `${l.label} (${sp.venue})` });
          grandTotal += Number(c2.grandTotal) || 0; totalGst += Number(c2.totalGst) || 0;
          const bb = await this.venue.getBooking(council, sp.id).catch(() => null);
          bond += Number(bb?.bondAmount) || 0;
        }
        const r2 = (n: number) => Math.round(n * 100) / 100;
        return {
          reference: k.cartNumber, venue: live.map((x: any) => x.venue).join(' and '), startAt: live[0].startAt, endAt: live[live.length - 1].endAt,
          feeCategoryName: conf.feeCategoryName, status: conf.status,
          lines, totalGst: r2(totalGst), grandTotal: r2(grandTotal),
          bondAmount: r2(bond), bondStatus: b.bondStatus || null,
          outstanding: fin.outstanding, canPay: fin.canTake,
          payClosedReason: await this.venuePayBlockedReason(council, b, fin.outstanding, fin.canTake),
          awaitingApproval: b.status === 'requested',
          cardSurchargePct: settings?.cardSurchargePct ?? null,
          series: null, spaces: live.length,
        };
      }
    }
    // grandTotal is the whole cost of the hire, and it INCLUDES the refundable
    // bond. The invoice deliberately does not — a bond is held, not charged. Shown
    // as one number those two read as a contradiction ("total $450, balance $250"),
    // so the bond and the amount actually payable now are both returned and the app
    // labels them apart, rather than quietly reconciling to whichever is smaller.
    return {
      reference: conf.reference, venue: conf.venue, startAt: conf.startAt, endAt: conf.endAt,
      feeCategoryName: conf.feeCategoryName, status: conf.status,
      lines: conf.lines, totalGst: conf.totalGst, grandTotal: conf.grandTotal,
      bondAmount: b.bondAmount != null ? Number(b.bondAmount) : 0,
      bondStatus: b.bondStatus || null,
      outstanding: fin.outstanding,
      canPay: fin.canTake,
      payClosedReason: await this.venuePayBlockedReason(council, b, fin.outstanding, fin.canTake),
      awaitingApproval: b.status === 'requested',
      cardSurchargePct: settings?.cardSurchargePct ?? null,
      series: b.seriesId ? PortalService.residentSeries(await this.venue.seriesSummary(council, id).catch(() => null)) : null,
    };
  }

  /** A series summary cut to what the hirer needs: no internal ids beyond their own bookings. */
  static residentSeries(sum: any) {
    if (!sum) return null;
    return {
      seriesNumber: sum.seriesNumber, count: sum.count, hours: sum.hours, hoursEach: sum.hoursEach,
      total: sum.total, grandTotal: sum.grandTotal, bondAmount: sum.bondAmount, totalGst: sum.totalGst,
      outstanding: sum.outstanding, canPay: sum.canPay, lines: sum.lines, oneOffFees: sum.oneOffFees ?? 0,
      occurrences: (sum.occurrences || []).map((o: any) => ({ id: o.id, bookingNumber: o.bookingNumber, seriesSeq: o.seriesSeq, status: o.status,
        startAt: o.startAt, endAt: o.endAt, hours: o.hours, total: o.total, dateFee: o.dateFee ?? o.total, outstanding: o.outstanding, live: o.live })),
    };
  }

  /**
   * Lodge a venue booking AS the resident (single, recurring or tentative). The
   * customer is forced to the signed-in resident.
   *
   * Which of the council's two processes applies comes from
   * `venue.approvalPolicy`: pay-now venues are approved on creation so the
   * hire-fee invoice exists and the resident pays in the same sitting, and
   * approve-first venues stay a request until staff decide.
   */
  async createVenueBooking(council: string, p: PortalPrincipal, dto: any, ip?: string | null) {
    await this.assertVenueEnabled(council);
    if (!dto?.venueId) throw new BadRequestException('Choose a venue');
    /* THE HIRE TERMS (M18 BR-01, BR-06). Where the council has terms for this
       venue and hirer type, the booking is made only once the hirer has read
       and accepted the current version, and which version they accepted is
       kept on the booking. */
    const terms = await this.venueExtras.termsFor(council, dto.venueId, dto.feeCategoryId || null);
    if (terms && dto.acceptedTermsId !== terms.id) throw new BadRequestException(`Read and accept the hire terms (${terms.title}, version ${terms.version}) to book.`);
    const wantResources = Array.isArray(dto.resources) ? dto.resources.filter((r: any) => r?.resourceId && Number(r.quantity) > 0) : [];
    const venue = (await this.tenant.query<any>(council, `SELECT id, requires_approval AS "requiresApproval", is_active AS "isActive", is_bookable AS "isBookable", is_internal AS "isInternal" FROM property.venue WHERE id=$1`, [dto.venueId]))[0];
    if (!venue || venue.isActive === false || venue.isBookable === false || venue.isInternal) throw new BadRequestException('That venue can’t be booked');
    // If a property is named it must be the resident's own.
    if (dto.propertyId) {
      // Through the one helper, so the `is_current` rule cannot be right here and
      // missing in the copy next door - which is exactly how it was.
      if (!(await this.ownsProperty(council, p, dto.propertyId))) {
        throw new ForbiddenException('That property is not linked to your account');
      }
    }
    /* LIBRARY VENUES (build 43): a member number is checked with the library
       system and decides the member or guest rate; a number that is not current
       is refused unless the resident chooses to book as a guest. */
    const lib = this.libraries ? await this.libraries.rateForBooking(council, dto.venueId, { libraryMemberNumber: dto.libraryMemberNumber || null, libraryGuest: dto.libraryGuest === true }, { customerId: p.customerId }) : null;
    if (lib?.feeCategoryId) dto = { ...dto, feeCategoryId: lib.feeCategoryId };
    const base = {
      venueId: dto.venueId, customerId: p.customerId, propertyId: dto.propertyId || null,
      startAt: dto.startAt, endAt: dto.endAt, rateBasis: dto.rateBasis || 'hourly',
      eventName: dto.eventName || dto.eventDescription || null, eventDescription: dto.eventDescription || null,
      purpose: dto.purpose || null, attendees: dto.attendees,
      eventType: dto.eventType || null, intakeData: dto.intakeData || {},
      contactName: dto.contactName || p.name, contactPhone: dto.contactPhone || null,
      byCustomer: true, tentative: dto.tentative === true,
      // Additional-Details + Payment-Selection attributes captured in the app.
      durationMinutes: dto.durationMinutes != null ? Number(dto.durationMinutes) : null,
      feeCategoryId: dto.feeCategoryId || null,
      setupTimeAllowed: dto.setupTimeAllowed, specialEvent: dto.specialEvent,
      applicationFeePaid: dto.applicationFeePaid, insuranceMeets: dto.insuranceMeets,
      insuranceDoc: dto.insuranceDoc || null,
      paymentOption: dto.paymentOption === 'within_2h' ? 'within_2h' : 'now',
    };

    let booked: any[]; let skipped: any[] = []; let seriesId: string | null = null;
    if (dto.recurrence && dto.recurrence.frequency) {
      const r = await this.venue.saveRecurringBooking(council, null, { ...base, recurrence: dto.recurrence });
      booked = r.booked; skipped = r.skipped; seriesId = r.seriesId;
    } else {
      booked = [await this.venue.saveBooking(council, null, base)];
    }
    if (lib) for (const b of booked) await this.tenant.query(council, `UPDATE property.venue_booking SET library_rate=$2, library_member_mask=$3 WHERE id=$1`, [b.id, lib.rate, lib.mask]);
    for (const b of booked) {
      if (terms) await this.venueExtras.acceptTerms(council, b.id, terms.id, { customerId: p.customerId, ip: ip || null });
      /* Resources asked for are set before the booking is approved below, so
         the invoice approval raises carries them. Not enough free cancels the
         booking just made rather than leave it without what was asked for. */
      if (wantResources.length) {
        try { await this.venueExtras.setBookingResources(council, null, b.id, wantResources, { byHirer: true }); }
        catch (e) { for (const x of booked) await this.venue.cancel(council, null, x.id, { reason: 'Resources were not available' }).catch(() => undefined); throw e; }
      }
    }
    /* ---- WHICH OF THE TWO PROCESSES THIS VENUE RUNS ------------------------
       PAY NOW (the shipped default): the booking is approved on creation, which
       is what raises the hire-fee invoice, so the resident can pay in the same
       sitting without an officer in the middle.

       APPROVE FIRST: the booking stays a request. No invoice is raised, so there
       is nothing to pay and nothing to refund if the council declines it, and
       the app says so in words rather than quietly omitting the Pay button.

       The answer comes from `venue.approvalPolicy` and not from a flag read
       here. This block used to approve EVERY non-tentative resident booking
       regardless, which meant a council that had ticked "requires approval" on a
       venue got pay-now anyway and had no way to tell: the only thing the flag
       changed was confirming a tentative hold. Tentative holds remain the other
       exception, because a hold is a "keep it while I decide" and is not a
       request yet. */
    const policy = await this.venue.approvalPolicy(council, dto.venueId, { feeCategoryId: dto.feeCategoryId || null, eventType: dto.eventType || null, attendees: dto.attendees });
    if (!base.tentative && !policy.requiresApproval) {
      for (const b of booked) { try { await this.venue.approve(council, null, b.id); } catch { /* leave pending if it can't */ } }
    }
    // Through the same resident-safe filter the detail view uses — the reload is
    // the staff row, and the response to "I have made a booking" must not be a
    // wider view of it than the response to "show me my booking".
    const reloaded = (await Promise.all(booked.map((b) => this.venue.getBooking(council, b.id))))
      .map((b) => this.residentVenueBooking(b));
    return { seriesId, booked: reloaded, skipped, count: reloaded.length };
  }

  /* ---- BR-21: several spaces in one booking, from the resident app ---------
     Each space is checked and booked as an ordinary booking would be (open
     days, notice, clashes, the hire terms for that venue), together under one
     reference: all of them or none. Where none of the venues needs an officer's
     approval, the whole booking is confirmed on the spot onto ONE invoice and
     paid once; otherwise it waits as a request, and nothing is owed until an
     officer approves it. Only the resident's own carts are ever read back. */
  async createVenueCart(council: string, p: PortalPrincipal, dto: any, ip?: string | null) {
    await this.assertVenueEnabled(council);
    const items: any[] = Array.isArray(dto?.items) ? dto.items : [];
    if (items.length < 2) throw new BadRequestException('Choose at least two spaces to book them together.');
    if (items.length > 10) throw new BadRequestException('At most ten spaces can be booked together.');
    const accepted: Record<string, string> = dto?.acceptedTerms && typeof dto.acceptedTerms === 'object' ? dto.acceptedTerms : {};
    const termsByVenue = new Map<string, any>();
    for (const it of items) {
      if (!it?.venueId || !it?.startAt || !it?.endAt) throw new BadRequestException('Each space needs the venue and its start and finish.');
      const v = (await this.tenant.query<any>(council, `SELECT id, name, is_active AS "isActive", is_bookable AS "isBookable" FROM property.venue WHERE id=$1`, [it.venueId]))[0];
      if (!v || v.isActive === false || v.isBookable === false) throw new BadRequestException('One of those spaces can\u2019t be booked.');
      const terms = await this.venueExtras.termsFor(council, it.venueId, dto.feeCategoryId || null);
      if (terms && accepted[it.venueId] !== terms.id) throw new BadRequestException(`Read and accept the hire terms for ${v.name} (${terms.title}, version ${terms.version}) to book.`);
      if (terms) termsByVenue.set(it.venueId, terms);
    }
    const cart: any = await this.venue.createCart(council, null, {
      customerId: p.customerId, eventName: dto.eventName || null, contactName: dto.contactName || p.name, contactPhone: dto.contactPhone || null, byCustomer: true,
      items: items.map((it) => ({
        venueId: it.venueId, startAt: it.startAt, endAt: it.endAt, rateBasis: it.rateBasis || 'hourly', feeCategoryId: dto.feeCategoryId || null,
        attendees: it.attendees ?? dto.attendees, eventType: dto.eventType || null, purpose: dto.purpose || null, intakeData: {},
      })),
    });
    for (const sp of cart.spaces || []) {
      const venueId = (await this.tenant.query<any>(council, `SELECT venue_id FROM property.venue_booking WHERE id=$1`, [sp.id]))[0]?.venue_id;
      const t = venueId ? termsByVenue.get(venueId) : null;
      if (t) await this.venueExtras.acceptTerms(council, sp.id, t.id, { customerId: p.customerId, ip: ip || null });
    }
    let needsApproval = false;
    for (const it of items) {
      const pol = await this.venue.approvalPolicy(council, it.venueId, { feeCategoryId: dto.feeCategoryId || null, eventType: dto.eventType || null, attendees: it.attendees ?? dto.attendees });
      if (pol.requiresApproval) needsApproval = true;
    }
    if (!needsApproval) await this.venue.approveCart(council, null, cart.id).catch(() => undefined);
    return this.myVenueCart(council, p, cart.id);
  }

  async myVenueCarts(council: string, p: PortalPrincipal) {
    await this.assertVenueEnabled(council);
    return (await this.venue.listCarts(council, { customerId: p.customerId })).map((k: any) => ({
      id: k.id, cartNumber: k.cartNumber, status: k.status, eventName: k.eventName, spaces: k.spaces, total: k.total, balance: k.balance, createdAt: k.createdAt,
    }));
  }

  async myVenueCart(council: string, p: PortalPrincipal, id: string) {
    await this.assertVenueEnabled(council);
    const k: any = await this.venue.getCart(council, id).catch(() => null);
    if (!k || k.customerId !== p.customerId) throw new NotFoundException('That booking is not on your account');
    const live = (k.spaces || []).filter((s: any) => !['cancelled', 'declined'].includes(s.status));
    return {
      id: k.id, cartNumber: k.cartNumber, status: k.status, eventName: k.eventName, total: k.total, balance: k.balance,
      waitingForApproval: k.status !== 'approved' && k.status !== 'cancelled',
      payBookingId: k.balance > 0 && live.length ? live[0].id : null,
      spaces: (k.spaces || []).map((s: any) => ({ id: s.id, bookingNumber: s.bookingNumber, venue: s.venue, startAt: s.startAt, endAt: s.endAt, status: s.status, share: s.share })),
    };
  }

  /**
   * Pay a booking's hire fee IN THE APP. We capture only card metadata (type, last
   * four, a gateway auth reference) — never the full card number — and record the
   * payment against the AR invoice (settling the ledger). A real gateway can be
   * dropped in later; here the charge is recorded as accepted.
   */
  async payVenueBooking(council: string, p: PortalPrincipal, id: string, dto: any) {
    await this.assertVenueEnabled(council);
    const b = await this.venue.getBooking(council, id).catch(() => null);
    if (!b || b.customerId !== p.customerId) throw new NotFoundException('That booking is not on your account');
    const fin = await this.venue.bookingFinance(council, id);
    if (!fin.canTake && !(b.seriesId && dto?.wholeSeries !== false)) throw new BadRequestException('There’s nothing to pay on this booking right now.');
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');
    // No amount is passed deliberately. takeBookingPayment chooses which invoice to
    // settle — the primary hire invoice, or the supplementary one raised when a
    // paid booking's price rose — and pays that invoice's balance. Sending the
    // primary invoice's balance from here charged $0.00 whenever the primary was
    // already settled and the amendment was the thing actually owed.
    // Full card details go to the gateway (BPOINT) in memory only; only the card
    // type + last 4 are ever stored against the receipt.
    // A date in a series pays the whole series in one go unless the app says
    // otherwise (crm-2026-11-05d): what the resident was quoted was the series.
    const pay = b.seriesId && dto?.wholeSeries !== false
      ? (x: any) => this.venue.takeSeriesPayment(council, null, id, x)
      : (x: any) => this.venue.takeBookingPayment(council, null, id, x);
    return pay({
      method: 'card',
      cardNumber: pan, ...hosted,
      cvn: dto.cvn || dto.cvv,
      expiryMonth: dto.expiryMonth || dto.mm,
      expiryYear: dto.expiryYear || dto.yy,
      cardHolder: dto.cardHolder || p.name,
      notes: 'Paid by the resident in the app',
    });
  }

  /**
   * Edit one of the resident's own bookings. Supports the same rich edit as staff
   * (details, date/time, attendees, custom fields, and — for a series — a scope of
   * this / this-and-following / all). The venue service enforces the pricing and
   * payment guards (e.g. a paid booking's price can't silently change).
   *
   * MASS ASSIGNMENT. The whole request body used to be spread into
   * `VenueService.saveBooking`, which is the STAFF save and accepts the fields
   * only staff should be setting. A resident editing the name of their own event
   * could therefore add `concessionPct: 100` or `hireFeeOverride: 0` and have the
   * hire re-priced to nothing — the invoice is recomputed from those very fields
   * and, being unpaid, is cancelled and reissued at the new price. `customerId`
   * was worse: change the hirer and the reissued invoice is raised against
   * ANOTHER resident's debtor account, so one person's party is billed to a
   * stranger. `discountReason` and `conditions` are free-text staff fields that
   * appear on the booking as though the council had written them.
   *
   * So the portal takes only the fields a hirer is entitled to change about
   * their own hire, by name. Everything else is dropped rather than refused —
   * this is not the client misbehaving, it is a boundary that should always have
   * been drawn — and the price, the hirer and the council's decisions stay where
   * they belong. `id` and `byCustomer` are still forced, as before.
   */
  private static readonly RESIDENT_VENUE_EDIT_FIELDS = [
    'venueId', 'startAt', 'endAt', 'rateBasis', 'durationMinutes',
    'eventName', 'eventDescription', 'eventType', 'purpose', 'attendees',
    'intakeData', 'contactName', 'contactPhone',
    // Priced tiers and the Additional-Details declarations: the resident already
    // chooses these when they make the booking, so they may change them on it.
    'feeCategoryId', 'setupTimeAllowed', 'specialEvent', 'applicationFeePaid', 'insuranceMeets', 'insuranceDoc',
    // Which occurrences of a recurring booking the edit applies to.
    'applyTo',
  ];

  async editVenueBooking(council: string, p: PortalPrincipal, id: string, dto: any) {
    await this.assertVenueEnabled(council);
    const b = await this.venue.getBooking(council, id).catch(() => null);
    if (!b || b.customerId !== p.customerId) throw new NotFoundException('That booking is not on your account');
    if (['cancelled', 'completed', 'declined'].includes(b.status)) throw new BadRequestException(`A ${b.status} booking can’t be changed.`);
    const safe: any = {};
    for (const k of PortalService.RESIDENT_VENUE_EDIT_FIELDS) if (dto?.[k] !== undefined) safe[k] = dto[k];
    /* WHAT THE HIRER CANNOT SEE, THEY CANNOT ERASE.
       `venue.saveBooking` REPLACES intake_data rather than merging it, and the
       detail response no longer carries the office-only answers, so an app that
       reloads a booking and posts it back on edit would have deleted the
       council's own working the first time a hirer changed their start time.
       Filtering the read without this is not a privacy fix, it is a data-loss
       bug with a privacy fix in front of it. The withheld keys are restored from
       storage underneath whatever the resident sent. */
    if (safe.intakeData !== undefined) {
      const hiddenKeys = (await this.tenant.query<any>(council,
        `SELECT field_key AS "fieldKey" FROM property.venue_field
          WHERE venue_id=$1 AND show_public = false AND is_required = false`, [b.venueId])
        .catch(() => [] as any[])).map((f: any) => String(f.fieldKey));
      safe.intakeData = PortalService.keepHidden(b.intakeData ?? b.intake_data, safe.intakeData, hiddenKeys);
    }
    const saved: any = await this.venue.saveBooking(council, null, { ...safe, id, byCustomer: true });
    // A series edit answers with a count and a skipped list rather than a
    // booking, and sometimes carries one under `booking`; filter whichever
    // shape came back so neither route around the projection above.
    if (saved?.id) return this.residentVenueBooking(saved);
    if (saved?.booking?.id) return { ...saved, booking: this.residentVenueBooking(saved.booking) };
    return saved;
  }

  /** Turn the resident's own tentative hold into a firm booking. A hold is a "keep
   *  this for me while I decide"; without this the app could place one (and listed
   *  them under Tentative Bookings) but the only way to act on it was to ring the
   *  council. The venue service re-checks the slot and the expiry. */
  async confirmMyVenueHold(council: string, p: PortalPrincipal, id: string) {
    await this.assertVenueEnabled(council);
    const b = await this.venue.getBooking(council, id).catch(() => null);
    if (!b || b.customerId !== p.customerId) throw new NotFoundException('That booking is not on your account');
    await this.venue.confirmHold(council, null, id);
    // Confirming a hold is the resident saying "yes, book it" — so it follows the
    // same path as any other booking they make in the app: approved on the spot so
    // the invoice exists and they can pay, unless the venue needs staff approval.
    // Through the same one method the booking path asks, rather than reading the
    // venue column here: that is how the two came to disagree in the first place.
    const policy = await this.venue.approvalPolicy(council, b.venueId, { feeCategoryId: b.feeCategoryId || null, eventType: b.eventType || null, attendees: b.attendees });
    if (!policy.requiresApproval) await this.venue.approve(council, null, id).catch(() => { /* leave it pending for staff */ });
    return this.venueBookingDetail(council, p, id);
  }

  /** The hire terms a resident booking this venue as this hirer type must
   *  accept, and the resources they may add. */
  async venueBookingTerms(council: string, venueId: string, feeCategoryId?: string) {
    await this.assertVenueEnabled(council);
    return { terms: await this.venueExtras.termsFor(council, venueId, feeCategoryId || null), resources: await this.venueExtras.resources(council, { venueId, forHirer: true }) };
  }
  /** A change to one of the resident's own bookings, under the venue's change
   *  rules: the notice it needs, its fee, and whether staff review it. */
  async requestVenueChange(council: string, p: PortalPrincipal, id: string, dto: any) {
    await this.assertVenueEnabled(council);
    return this.venueExtras.requestChange(council, { customerId: p.customerId }, id, dto || {});
  }
  async myVenueChanges(council: string, p: PortalPrincipal, id: string) {
    await this.assertVenueEnabled(council);
    const b = await this.venue.getBooking(council, id).catch(() => null);
    if (!b || b.customerId !== p.customerId) throw new NotFoundException('That booking is not on your account');
    return (await this.venueExtras.changeRequests(council, { bookingId: id, customerId: p.customerId })).map((r: any) => ({ id: r.id, changeType: r.changeType, requested: r.requested, feeAmount: r.feeAmount, status: r.status, requestedAt: r.requestedAt, decisionNote: r.decisionNote }));
  }
  async myVenueTerms(council: string, p: PortalPrincipal, id: string) {
    await this.assertVenueEnabled(council);
    const b = await this.venue.getBooking(council, id).catch(() => null);
    if (!b || b.customerId !== p.customerId) throw new NotFoundException('That booking is not on your account');
    return (await this.venueExtras.bookingTerms(council, id)).map((t: any) => ({ title: t.title, version: t.version, acceptedAt: t.acceptedAt, body: t.body }));
  }

  /* ---- PUBLIC VENUE VIEW (M18 BR-16) ------------------------------------------------
     Anybody, signed in or not, can browse the venues a council shows publicly and
     see when each is free or booked. No hirer, booking number or event name is
     ever in it: the calendar is start and end times only. A venue the council
     keeps off the public view is not found; one shown without its details gives
     its name, type and capacity and nothing more. */
  private async publicFlags(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT id, show_publicly, public_details FROM property.venue WHERE is_active`);
    return new Map(rows.map((r) => [r.id, r]));
  }
  async publicVenues(council: string, criteria: any = {}) {
    const flags = await this.publicFlags(council);
    const list = await this.venuesForResident(council, criteria);
    return list.filter((v: any) => flags.get(v.id)?.show_publicly !== false).map((v: any) => flags.get(v.id)?.public_details === false ? { id: v.id, name: v.name, category: v.category, capacity: v.capacity, detailsHidden: true } : v);
  }
  async publicVenueView(council: string, id: string) {
    const f = (await this.publicFlags(council)).get(id);
    if (!f || f.show_publicly === false) throw new NotFoundException('That venue is not shown publicly.');
    const v: any = await this.venueForResident(council, id);
    return f.public_details === false ? { id: v.id, name: v.name, category: v.category, capacity: v.capacity, detailsHidden: true } : v;
  }
  async publicCalendar(council: string, id: string, from?: string, to?: string) {
    const f = (await this.publicFlags(council)).get(id);
    if (!f || f.show_publicly === false) throw new NotFoundException('That venue is not shown publicly.');
    const cal = await this.venueCalendar(council, id, from, to);
    const closures = await this.tenant.query<any>(council, `SELECT starts_at AS "startAt", ends_at AS "endAt" FROM property.venue_closure WHERE (venue_id IS NULL OR venue_id=$1) AND ends_at > now() ORDER BY starts_at`, [id]).catch(() => [] as any[]);
    return { slots: cal.slots.map((s: any) => ({ startAt: s.startAt, endAt: s.endAt })), closed: closures };
  }

  /* ---- PROGRAMS (M18 BR-13) --------------------------------------------------------
     A parent's participants, registrations and offers are theirs alone: every
     call carries the signed-in resident's customer id down to the query. */
  async programCatalogue(council: string) {
    await this.assertVenueEnabled(council);
    return (await this.programs.programs(council, { openOnly: true })).map((p: any) => ({ id: p.id, name: p.name, description: p.description, venue: p.venue, minAge: p.minAge, maxAge: p.maxAge, fee: p.fee, firstSession: p.firstSession, sessions: p.sessions, placesLeft: Math.max(0, p.capacity - p.taken), waitlisted: p.waitlisted }));
  }
  async myParticipants(council: string, p: PortalPrincipal) { await this.assertVenueEnabled(council); return this.programs.participants(council, p.customerId); }
  async saveMyParticipant(council: string, p: PortalPrincipal, dto: any) { await this.assertVenueEnabled(council); return this.programs.saveParticipant(council, p.customerId, dto || {}); }
  async registerForProgram(council: string, p: PortalPrincipal, dto: any) { await this.assertVenueEnabled(council); return this.programs.register(council, { customerId: p.customerId }, dto || {}); }
  async myProgramRegistrations(council: string, p: PortalPrincipal) { await this.assertVenueEnabled(council); return this.programs.myRegistrations(council, p.customerId); }
  async acceptProgramOffer(council: string, p: PortalPrincipal, id: string) { await this.assertVenueEnabled(council); return this.programs.acceptOffer(council, p.customerId, id); }
  async declineProgramOffer(council: string, p: PortalPrincipal, id: string) { await this.assertVenueEnabled(council); return this.programs.declineOffer(council, p.customerId, id); }
  async cancelProgramRegistration(council: string, p: PortalPrincipal, id: string) { await this.assertVenueEnabled(council); return this.programs.cancel(council, { customerId: p.customerId }, id); }

  /** Cancel one of the resident's own bookings (a single occurrence of a series). */
  async cancelVenueBooking(council: string, p: PortalPrincipal, id: string) {
    await this.assertVenueEnabled(council);
    const b = await this.venue.getBooking(council, id).catch(() => null);
    if (!b || b.customerId !== p.customerId) throw new NotFoundException('That booking is not on your account');
    return this.venue.cancel(council, null, id, { reason: 'Cancelled by the resident in the app' });
  }

  // ---- My Account -----------------------------------------------------------
  /**
   * The "Account Details" screen — the resident's own contact record.
   *
   * Deliberately NOT gated on the `account` module switch, and neither are
   * `updateAccount` or `accountFields`. Every other switch hides a council
   * SERVICE; this one would hide the person's own record of who the council
   * thinks they are and how to reach them. Somebody who has moved house, or
   * whose rates notices are going to an email address they no longer have, has
   * to be able to fix that whatever the council has done to its app menu — the
   * alternative is a resident the council can contact but who cannot correct
   * the contact details. The switch does what it can honestly do: it takes the
   * tile off the home screen.
   */
  async account(council: string, p: PortalPrincipal) {
    const r = (await this.tenant.query<any>(council,
      `SELECT cu.id AS "customerId", cu.customer_number AS "customerNumber", cu.full_name AS name,
              cu.first_name AS "firstName", cu.middle_names AS "middleNames", cu.last_name AS "lastName",
              t.code AS "titleCode", t.label AS "title",
              cu.phone, cu.mobile, cu.email::text AS email, cu.is_pensioner AS "isPensioner",
              cu.business_name AS "businessName",
              -- The app uses these to decide whether to offer Councillor
              -- Requests at all. They are presentation only: every councillor
              -- endpoint checks the same flags server-side.
              cu.is_councillor AS "isCouncillor", cu.is_mayor AS "isMayor",
              cu.custom_data AS "customData",
              pa.id AS "accountId", pa.email::text AS "loginEmail", pa.email_verified AS "emailVerified",
              pa.receive_email_notifications AS "receiveEmailNotifications"
         FROM property.portal_account pa
         JOIN property.customer cu ON cu.id=pa.customer_id
         LEFT JOIN meta.lookup_value t ON t.id=cu.title_id
        WHERE pa.id=$1`, [p.accountId]))[0];
    if (!r) throw new NotFoundException('Account not found');
    /* THE READ HALF OF A RULE WHOSE WRITE HALF WAS ALREADY CLOSED.
     *
     * `custom_data` was handed back whole, so every signed-in resident received
     * the values of the back-office customer fields this product ships:
     * `deceased`, `date_of_death`, `do_not_contact`, the concession card type,
     * NUMBER and expiry, `abn` and `acn`, plus any field a council added and
     * marked not visible. (`date_of_birth` is NOT withheld and should not be:
     * it is the resident's own date of birth, which they may certainly see.
     * An earlier draft of this note listed it, which was wrong about the code
     * and wrong about the principle.) It reaches them through GET
     * /api/portal/account, through the response to saving their own details, and
     * through the sign-in and registration responses, which all end by returning
     * this row.
     *
     * STAFF_ONLY_CUSTOMER_FIELDS and `residentMayEdit` already existed and were
     * already applied in `accountFields()` and in `updateAccount()`, for reasons
     * the comment above them sets out: My Account was offering a resident a tick
     * box marked "Deceased" and a "Do not contact" flag. Blocking the WRITE and
     * shipping the VALUE is half a fix. The resident app only ever drew the
     * fields `accountFields` returns, so this was on the wire and in the app's
     * memory rather than on the screen, which is the part that makes it easy to
     * miss and no better.
     *
     * Filtered through the same catalogue the field list is built from, so the
     * two cannot disagree: a council that hides a field hides its value with it,
     * and a field nobody has defined is not echoed back at all. */
    r.customData = await this.residentVisibleCustomData(council, r.customData);
    return r;
  }

  /** The customer custom fields a resident may see: defined, custom, visible,
   *  and not one of the back-office flags. Anything else is dropped rather than
   *  blanked, so the response cannot even confirm the field exists. */
  private async residentVisibleCustomData(council: string, data: any): Promise<Record<string, any>> {
    if (!data || typeof data !== 'object') return {};
    const all = await this.meta.getFields(council, 'customer').catch(() => ({ fields: [] as any[] }));
    const allowed = new Set(((all as any).fields || [])
      .filter((f: any) => f.isCustom && f.visible && PortalService.residentMayEdit(String(f.code || '')))
      .map((f: any) => String(f.code)));
    const out: Record<string, any> = {};
    for (const k of Object.keys(data)) if (allowed.has(k)) out[k] = data[k];
    return out;
  }

  /**
   * Update the resident's own contact details + notification preference.
   *
   * The Account screen marks a first name, a last name and an email address as
   * required, and nothing checked any of them. The screen sends all three on every
   * save, so a resident who cleared a box wiped the name the council knows them by
   * and — worse — the email address the council reaches them on, which then made
   * their email notifications silently undeliverable with nothing on any screen to
   * explain why. They are checked here because this is the only place that can
   * actually refuse.
   */
  async updateAccount(council: string, p: PortalPrincipal, dto: any) {
    const blank = (v: any) => v !== undefined && String(v ?? '').trim() === '';
    if (blank(dto.firstName)) throw new BadRequestException('Enter your first name');
    if (blank(dto.lastName)) throw new BadRequestException('Enter your last name');
    if (blank(dto.email)) throw new BadRequestException('Enter your email address — the council needs a way to reach you');
    return this.tenant.withUser(council, null, async (c) => {
      // Resident-editable customer fields only (never customer_number, flags, links).
      const sets: string[] = []; const params: any[] = [p.customerId];
      const put = (col: string, val: any) => { params.push(val); sets.push(`${col}=$${params.length}`); };
      if (dto.firstName !== undefined) put('first_name', dto.firstName || null);
      if (dto.middleNames !== undefined) put('middle_names', dto.middleNames || null);
      if (dto.lastName !== undefined) put('last_name', dto.lastName || null);
      /* International form, the shape the SMS gateway takes (crm-2026-11-05c). */
      if (dto.phone !== undefined) put('phone', formatAuPhone(dto.phone, 'phone'));
      if (dto.mobile !== undefined) {
        const m = formatAuPhone(dto.mobile, 'mobile');
        if (m && (await this.signUpRules(council)).uniqueResidentMobile) await this.assertMobileFree(council, m, p.customerId);
        put('mobile', m);
      }
      if (dto.businessName !== undefined) put('business_name', String(dto.businessName || '').trim().slice(0, 200) || null);
      /* is_pensioner is deliberately NOT here. It is a rating concession the
         council grants on evidence, and it was writable straight from the
         resident app: a resident could set it true on their own record and the
         rating side would read it. Staff set it, in the staff app. */
      if (dto.email !== undefined) {
        const e = String(dto.email || '').trim();
        if (e && !EMAIL_RE.test(e)) throw new BadRequestException('Enter a valid email address');
        put('email', e || null);
      }
      if (dto.titleCode !== undefined) {
        let tid: string | null = null;
        if (dto.titleCode) {
          const t = await c.query(`SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='TITLE' AND lv.code=$1`, [dto.titleCode]);
          tid = t.rows[0]?.id ?? null;
        }
        put('title_id', tid);
      }
      if (sets.length) await c.query(`UPDATE property.customer SET ${sets.join(', ')} WHERE id=$1`, params);
      if (dto.receiveEmailNotifications !== undefined) {
        await c.query(`UPDATE property.portal_account SET receive_email_notifications=$2 WHERE id=$1`, [p.accountId, !!dto.receiveEmailNotifications]);
      }
      return { ok: true };
    }).then(async () => {
      // Resident-editable CUSTOM fields (the ones an authorised staff member added
      // via the in-app designer). Only visible, non-readonly custom fields are
      // accepted; the metadata writer validates and merges into custom_data.
      if (dto.custom && typeof dto.custom === 'object') {
        const defs = (await this.meta.getFields(council, 'customer')).fields || [];
        const allowed = new Set((defs as any[])
          .filter((f) => f.isCustom && f.visible && !f.readonly)
          .filter((f) => PortalService.residentMayEdit(String(f.code || '')))
          .map((f) => f.code));
        const payload: Record<string, any> = {};
        for (const [k, v] of Object.entries(dto.custom)) if (allowed.has(k)) payload[k] = v;
        PortalService.checkAccountDetails(payload, ((await this.account(council, p)) as any)?.customData || {}, dto.businessName);
        if (Object.keys(payload).length) await this.writer.update(council, null, 'customer', 'property', 'customer', p.customerId, payload);
      }
    }).then(() => this.account(council, p));
  }

  // ---- My Properties --------------------------------------------------------
  /**
   * The "My Properties" screen. Returns only properties the signed-in resident
   * is CURRENTLY linked to (via property_role), with the display facts the app
   * shows: the address, the title (Lot/DP), zoning, the bin collection day and
   * collection zone, and the current rates balance (for the "Pay my rates"
   * button).
   *
   * `is_current` is the whole of the entitlement TO THE PROPERTY. A property_role
   * is ended when somebody sells — and without this filter the previous owner went
   * on seeing the new owner's address, rates balance and "Pay my rates" button for
   * ever, while the Home screen's own count (which has always been scoped to
   * current links) said they had no properties at all. One of those two numbers was
   * wrong and it was this one.
   *
   * It is NOT the entitlement to the BALANCE, and that is the distinction this
   * screen missed. `property_role.role` accepts 'tenant', 'occupier',
   * 'leaseholder', 'commercial_tenant' and 'mortgagee', and the property-claim
   * flow offers "Tenant" directly — so a current link is routinely somebody who
   * does not pay the rates. Filtering on `is_current` alone put the landlord's
   * outstanding balance on the tenant's My Properties card and property detail
   * screen, while My Rates (which has applied RATEPAYING_ROLES all along)
   * correctly showed them nothing: the contradiction between the two screens is
   * how it was found.
   *
   * The role test is applied to the FIGURE, not to the row. A tenant is
   * legitimately linked to the property — they book waste collections and report
   * faults against it, and `property()` uses this list as the "is it yours"
   * check — so dropping the row would take away something they are entitled to in
   * order to take away something they are not. The balance comes back NULL
   * instead, which is the absence the app already renders (the card omits the
   * figure when it is null).
   *
   * Written as an EXISTS over their links rather than a test on `pr.role`, because
   * the DISTINCT ON keeps an arbitrary one of a resident's several roles on the
   * same property: an owner who is also recorded as the occupier must not lose
   * their own balance to a tie-break.
   */
  async properties(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'properties', 'My Properties is');
    const rows = await this.tenant.query<any>(council,
      /* One row per property, over BOTH kinds of link (0325). Where the council
         holds a record AND the resident linked it themselves, the council's
         record is the one described; rates open if EITHER grants them. */
      `WITH acc AS (
         SELECT property_id,
                bool_or(rates_access) AS rates_access,
                bool_or(source = 'council') AS council_held,
                (array_agg(relationship ORDER BY (source = 'council') DESC))[1] AS relationship,
                (array_agg(link_id ORDER BY (source = 'council') DESC))[1] AS link_id
           FROM property.resident_property_access
          WHERE customer_id = $1
          GROUP BY property_id)
       SELECT acc.link_id AS "linkId", acc.relationship AS role, true AS "isCurrent",
              (SELECT rs.label FROM property.property_role prr JOIN meta.lookup_value rs ON rs.id = prr.residential_status_id
                WHERE prr.property_id = pp.id AND prr.customer_id = $1 AND prr.is_current LIMIT 1) AS "residentialStatus",
              pp.id AS "propertyId", pp.property_number AS "propertyNumber",
              pp.formatted_address AS "address",
              cl.label AS "zoning", cl.code AS "zoningCode",
              pp.custom_data->>'bin_collection_day' AS "binCollectionDay",
              pp.custom_data->>'collection_zone'    AS "collectionZone",
              (SELECT string_agg(par.formatted_title, ', ' ORDER BY par.formatted_title)
                 FROM property.property_parcel ppx
                 JOIN property.parcel par ON par.id=ppx.parcel_id
                WHERE ppx.property_id=pp.id) AS "title",
              CASE WHEN acc.rates_access
                   THEN COALESCE((SELECT sum(ra.balance) FROM property.rate_assessment ra
                                   WHERE ra.property_id=pp.id AND ra.is_active),0)::numeric
              END AS "ratesBalance",
              acc.rates_access AS "ratesAccess",
              CASE WHEN acc.council_held THEN 'council' ELSE 'self' END AS "linkSource",
              CASE WHEN acc.rates_access THEN 'verified'
                   WHEN acc.council_held THEN 'not_applicable'
                   ELSE l.rates_status END AS "ratesStatus",
              l.locked_until AS "ratesLockedUntil",
              l.failed_attempts AS "ratesFailedAttempts"
         FROM acc
         JOIN property.property pp ON pp.id = acc.property_id
         LEFT JOIN meta.lookup_value cl ON cl.id=pp.classification_id
         LEFT JOIN property.portal_property_link l
                ON l.customer_id = $1 AND l.property_id = pp.id AND l.status = 'active'
        ORDER BY pp.formatted_address`, [p.customerId]);

    /* THE NEXT COLLECTION FOR EACH BIN, on the list rather than one tap in.
     *
     * "Which bin goes out, and when" is the question this app is opened for
     * more than any other, and until now the answer here was the word
     * "Tuesday", read out of a free-text key on the property, with no bin, no
     * week and nothing said about Anzac Day.
     *
     * Attached per property rather than fetched by the screen, because a
     * resident with four properties would otherwise be four round trips on a
     * phone. Best-effort: a property with no kerbside service recorded comes
     * back with an empty list and the screen says nothing, which is correct -
     * a commercial property has no bin day and should not be told it has one.
     */
    for (const r of rows) {
      try {
        const c = await this.collections.forProperty(council, r.propertyId);
        r.nextCollections = c.next;
        r.collectionZoneName = c.zone?.name ?? null;
        r.serviceTypeName = c.serviceType?.name ?? null;
        /* Build 36: the property's own scheduled clean-up dates, this year on. */
        r.cleanupDates = c.cleanupDates ?? [];
      } catch { r.nextCollections = []; r.cleanupDates = []; }
    }
    return rows;
  }

  /**
   * The calendar for one property: a month, a year, whatever window is asked
   * for, bounded by the council's own setting.
   *
   * Scoped the same way every other property read in this file is - the
   * resident has to hold a current role on it. A bin day is not a secret, but
   * "which addresses does this account have" is, and an endpoint that answered
   * for any property id would be a way to ask.
   */
  async propertyCollections(council: string, p: PortalPrincipal, propertyId: string, from?: string, to?: string) {
    await this.assertModuleEnabled(council, 'properties', 'My Properties is');
    const [own] = await this.tenant.query<any>(council,
      `SELECT 1 FROM property.resident_property_access
        WHERE property_id = $1 AND customer_id = $2 LIMIT 1`, [propertyId, p.customerId]);
    if (!own) throw new ForbiddenException('That property is not on your account.');
    return this.collections.forProperty(council, propertyId, from, to);
  }

  /** A single property the resident is linked to (ownership re-checked). */
  async property(council: string, p: PortalPrincipal, propertyId: string) {
    await this.assertModuleEnabled(council, 'properties', 'My Properties is');
    const rows = await this.properties(council, p);
    const found = rows.find((r) => r.propertyId === propertyId);
    if (!found) throw new NotFoundException('That property is not linked to your account');
    return found;
  }

  // ---- My Service Requests --------------------------------------------------
  /** The resident's own requests (and any they corroborated), de-identified. */
  async serviceRequests(council: string, p: PortalPrincipal, scope?: string) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    // kind:'service' — councillor requests never surface in the resident portal,
    // even for a councillor who is also a resident customer.
    const rows = await this.sr.list(council, { scope: scope || 'all', customerId: p.customerId, deidentifyForeign: true, kind: 'service' });
    return this.attachHasPhoto(council, rows, p);
  }

  /** Draft requests the resident started but hasn't submitted. */
  async serviceRequestDrafts(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    const rows = await this.sr.list(council, { scope: 'drafts', customerId: p.customerId, deidentifyForeign: true, kind: 'service' });
    return this.attachHasPhoto(council, rows, p);
  }

  /**
   * Attach each request's reported photo (first public, request-level image) for
   * the list cards.
   *
   * `thumb` is a data URL the card can render with no second request and no auth
   * header — which matters because on the web build (the shipped resident app IS
   * the web build) an <Image> cannot send an Authorization header at all. It is
   * filled, in order of preference:
   *
   *   1. From `thumb_data`: a real thumbnail, made once at upload time
   *      (see storeImage / image-thumbnail.ts). This is the case that made the
   *      cards work for actual phone photos. A camera JPEG is 2–5 MB, so before
   *      it existed only rule 2 applied and rule 2 essentially never fired.
   *   2. From the original, when the original is under THUMB_INLINE_MAX_BYTES.
   *      Kept because it is what every row uploaded before this existed relies
   *      on — no backfill was run, deliberately, since backfilling would mean
   *      reading every stored photo in the council's database (and out of object
   *      storage) during an upgrade to produce something the fallback below
   *      already renders correctly.
   *   3. Nothing — and the row's `photoUrl`, a short-lived signed link that also
   *      needs no header, is what the card renders instead.
   *
   * `photoUrl` is set for every request that has a photo, including the ones
   * with a thumbnail, so a client may prefer whichever it likes: the thumbnail
   * for the card, the full photo when it wants the picture.
   *
   * Still one query per page — and it reads the FULL bytes of an image only in
   * case 2, where they are small by definition.
   */
  private async attachHasPhoto(council: string, rows: any[], p?: PortalPrincipal, kind: 'service' | 'councillor' = 'service') {
    // PRIVACY BOUNDARY. A row flagged `alsoReported` is somebody ELSE'S report
    // that this resident merely added a "me too" to. The detail view has always
    // refused to re-hydrate the original reporter's photo for exactly that
    // reason — but the list did not, so a corroboration handed the resident the
    // other person's photograph inlined as a thumbnail AND a signed ticket that
    // fetched the full-size original. That is another household's picture of
    // their own street, obtained by tapping "I have this problem too". The photo
    // never belonged to the corroborator, so it is not looked up for them here.
    //
    // The boundary is drawn HERE, on the ids that go into the query, and not on
    // the fields that come out — which is what keeps it true for a field that
    // did not exist when it was written. The stored thumbnail is exactly such a
    // field: a small copy of the same photograph, and just as much somebody
    // else's, so "we never ask the database about a corroborated request's
    // attachment" is the form of the rule that keeps holding. Anything added to
    // this query in future is covered by it automatically; a per-field check
    // would have had to be remembered.
    const own = rows.filter((r) => r.id && !r.alsoReported);
    const ids = own.map((r) => r.id);
    if (!ids.length) return rows.map((r) => ({ ...this.residentRequestRow(r), hasPhoto: false, thumb: null, photoUrl: null }));
    // The rows whose picture is INLINED — the newest few, which is what a card
    // list draws. See THUMB_INLINE_ROWS. Everything else still reports hasPhoto
    // and still gets a photoUrl; it just does not carry the bytes.
    const inlineIds = ids.slice(0, Math.max(0, THUMB_INLINE_ROWS));
    //
    // The bytes come back RAW rather than base64-encoded by PostgreSQL, which is
    // a change forced by encryption at rest and is worth stating: `encode(...)`
    // in SQL would faithfully base64 the CIPHERTEXT, and every card would render
    // a broken image. Whatever is in the column has to reach Node as bytes so
    // `tryOpenBlob` can decide — it returns a plain buffer untouched (every photo
    // uploaded before a council switched encryption on) and decrypts a sealed
    // one. The base64 for the data URL then happens here instead of in the
    // database, which for the six thumbnails a card list inlines is cheaper than
    // the round trip it replaces.
    //
    // `attId` is selected because the attachment's own id is what the ciphertext
    // is bound to; without it the thumbnail could not be opened at all.
    const imgs = await this.tenant.query<any>(council,
      `SELECT DISTINCT ON (request_id) request_id AS id, id AS "attId", content_type AS ct, byte_size AS bytes,
              thumb_content_type AS "thumbCt",
              CASE WHEN request_id = ANY($3::uuid[]) THEN thumb_data END AS "thumbBytes",
              CASE WHEN request_id = ANY($3::uuid[]) AND thumb_data IS NULL AND byte_size <= $2
                   THEN data END AS "smallBytes"
         FROM property.sr_attachment
        WHERE request_id = ANY($1::uuid[]) AND is_public=true AND comment_id IS NULL AND content_type LIKE 'image/%'
        ORDER BY request_id, created_at`, [ids, THUMB_INLINE_MAX_BYTES, inlineIds]);
    for (const r of imgs as any[]) {
      // A thumbnail that cannot be decrypted must not take the whole list down —
      // the card falls back to the signed photo URL, and THAT route reports the
      // problem loudly. One unreadable small copy should not be a blank screen.
      const t = tryOpenBlob(r.thumbBytes as Buffer | null,
        { council, table: 'property.sr_attachment', column: 'thumb_data', rowKey: r.attId });
      const o = tryOpenBlob(r.smallBytes as Buffer | null,
        { council, table: 'property.sr_attachment', column: 'data', rowKey: r.attId });
      r.thumbB64 = t ? t.toString('base64') : null;
      r.b64 = o ? o.toString('base64') : null;
      r.thumbBytes = null; r.smallBytes = null;
    }
    const byId = new Map(imgs.map((r: any) => [r.id, r]));
    return rows.map((r) => {
      const img: any = r.alsoReported ? null : byId.get(r.id);
      // The stored thumbnail first, the small original second, nothing third.
      // `thumbCt` is required alongside the bytes (the database enforces it too):
      // a data URL with a guessed media type is a picture the browser may refuse
      // to draw, which would look exactly like the bug this replaced.
      const inline = img?.thumbB64 && img?.thumbCt ? `data:${img.thumbCt};base64,${img.thumbB64}`
        : img?.b64 ? `data:${img.ct};base64,${img.b64}`
        : null;
      return {
        ...this.residentRequestRow(r),
        hasPhoto: !!img,
        thumb: inline,
        photoUrl: img && p ? this.photoUrl(council, p, r.id, kind) : null,
      };
    });
  }

  /**
   * Remove the council's internal working from a service-request row before the
   * resident sees it.
   *
   * `SrService.list` is the STAFF projection — the portal uses it because it is
   * the one place the scoping and the corroboration union are written — and it
   * carries, on every row: the name and the internal user id of the officer the
   * job is assigned to, the org unit it sits in, the free-text reason an officer
   * gave for moving the SLA date, and the two risk flags the council sets on a
   * request it thinks may become a public-liability CLAIM or a safety hazard.
   *
   * Every one of those is already nulled by `deidentifyForeignRow` for a request
   * the resident merely corroborated, which is the codebase stating plainly that
   * they are not resident-safe — and then handing them over in full the moment
   * the request is the resident's own. The detail method's own comment says the
   * portal deliberately avoids the staff view "because it carries internal
   * comments and officer names"; this is what closes the gap it was describing.
   *
   * "Who is working on it" is a reasonable thing to want to tell a resident, but
   * it is a decision for a council to make deliberately, on a field it controls —
   * not something that arrives because a shared query happened to select it.
   */
  private residentRequestRow(r: any) {
    const out: any = { ...r };
    for (const k of ['officer', 'officerUserId', 'department',
      /* Build 48: where the request sits in the council's Org Structure is internal too. */
      'directorate', 'section', 'team', 'structureUnitId', 'structureUnit', 'structurePath',
      'slaOverridden', 'slaOverrideReason', 'isPossibleClaim', 'isPossibleHazard', 'rowVersion']) delete out[k];
    return out;
  }

  /**
   * A signed, short-lived, GET-only link to one request's photo.
   *
   * Modelled on the staff download ticket for the same reason: an <img> opened
   * by the browser cannot carry an Authorization header, and putting the
   * resident's fortnight-long session token in a URL — where it lands in history,
   * logs and referrers — would be much worse than a link that expires in fifteen
   * minutes.
   *
   * The ticket binds council + customer + request, and the endpoint STILL checks
   * ownership against the database before returning bytes. The ticket is proof of
   * intent, never the authority: a resident cannot mint one for a request they do
   * not own, and even a leaked ticket cannot widen its own scope.
   */
  /**
   * @param index which of the request's photographs, zero-based.
   *
   * NOT part of what is signed, deliberately. The ticket's claim is "this
   * customer may see this request's photographs", which the handler then proves
   * against the database as it always did; the index only chooses which of them,
   * and every one belongs to that same request. Signing it would mean a separate
   * HMAC per photograph to buy nothing, and would invite the mistake of treating
   * the index as the thing that grants access.
   */
  private photoUrl(council: string, p: PortalPrincipal, requestId: string, kind: 'service' | 'councillor' = 'service', index = 0): string {
    const exp = Math.floor(Date.now() / 1000) + PHOTO_TICKET_SECONDS;
    const nth = index > 0 ? `&n=${Math.floor(index)}` : '';
    if (kind === 'councillor') {
      // A councillor request is the same record behind a different route, and
      // the route is what matters: /service-requests/:id/photo scopes its
      // ownership check to kind='service', so a councillor request presented
      // there is simply not found. It gets its own path — and its own domain
      // (`cr|`) inside what is signed, for the reason spelled out on the
      // waste-booking ticket: two tickets built over the same shape are kept
      // apart today only by ids happening never to collide, which is an accident
      // of UUIDs rather than a guarantee.
      const sig = createHmac('sha256', this.photoTicketSecret)
        .update(`cr|${council.toUpperCase()}|${p.customerId}|${requestId}|${exp}`).digest('base64url');
      return `/api/portal/councillor-requests/${requestId}/photo?t=cr.${exp}.${p.customerId}.${sig}&c=${encodeURIComponent(council.toUpperCase())}${nth}`;
    }
    const payload = `${council.toUpperCase()}|${p.customerId}|${requestId}|${exp}`;
    const sig = createHmac('sha256', this.photoTicketSecret).update(payload).digest('base64url');
    return `/api/portal/service-requests/${requestId}/photo?t=${exp}.${p.customerId}.${sig}&c=${encodeURIComponent(council.toUpperCase())}${nth}`;
  }

  /**
   * Verify a COUNCILLOR request photo ticket → the customer it was minted for,
   * or null. As everywhere else, the ticket says who is asking and nothing more:
   * the handler still proves that customer owns that councillor request, and
   * that they are still an elected member, against the database.
   */
  verifyCouncillorPhotoTicket(council: string, requestId: string, ticket: string): string | null {
    const parts = (ticket || '').split('.');
    if (parts.length !== 4 || parts[0] !== 'cr') return null;
    const [, expStr, customerId, sig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
    const expected = createHmac('sha256', this.photoTicketSecret)
      .update(`cr|${council.toUpperCase()}|${customerId}|${requestId}|${exp}`).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return customerId;
  }

  /**
   * Verify a photo ticket. Returns the customer it was minted for, or null.
   * The caller must still confirm that customer owns the request.
   */
  verifyPhotoTicket(council: string, requestId: string, ticket: string): string | null {
    if (!ticket) return null;
    const parts = ticket.split('.');
    if (parts.length !== 3) return null;
    const [expStr, customerId, sig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
    const expected = createHmac('sha256', this.photoTicketSecret)
      .update(`${council.toUpperCase()}|${customerId}|${requestId}|${exp}`).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return customerId;
  }

  /**
   * Signing key for photo tickets. Falls back to a per-process random value,
   * which is correct on one machine but means a ticket minted by one instance
   * fails on another. The key is now DERIVED from the council's one configured
   * secret under a resident-media domain label, so a multi-node deployment agrees
   * while this family's key can never equal the STAFF download-ticket key however
   * the environment file is filled in. See common/ticket-keys.ts for why that
   * stopped being a comment.
   */
  private readonly photoTicketSecret = residentTicketKey;

  /**
   * The reported photo on one of the resident's OWN requests, opened for delivery.
   *
   * ---- THE ORDER IS THE PRIVACY BOUNDARY --------------------------------------
   *
   * Every check below runs before a single byte is read, and that is not an
   * efficiency: the module gate, the councillor re-check, `ownRequestRow`, the
   * corroborator rule and the `request_id=$1 AND is_public AND comment_id IS NULL`
   * predicate are the whole of what keeps one resident's photograph out of
   * another's hands. The bytes now arrive from the `body()` thunk, which the
   * controller calls after this method has returned — so the read cannot be
   * reordered ahead of a check by accident, because there is nothing left in this
   * method to reorder it past. The SQL is unchanged, and the scoping predicate is
   * exactly as tight as it was.
   *
   * ---- AND WHY IT IS A THUNK ---------------------------------------------------
   *
   * Residents fetch their own photographs through this route and the three beside
   * it, from the app, on their own phones, all at once when a storm takes half a
   * council's trees down. Reading each photograph whole before sending it put the
   * whole file in the heap for the length of the response; a stream does not.
   */
  /**
   * @param index which of the request's photographs, zero-based.
   *
   * CLAMPED, not validated: a resident whose cached app asks for a fifth photo
   * on a report that now has three gets the third, not a 500 and not a blank
   * image. Out of range is the normal consequence of a stale screen, and
   * `OFFSET` past the end would return nothing at all, which the caller turns
   * into "No photo on this request" and a broken image in the app.
   */
  async requestPhoto(council: string, p: PortalPrincipal, id: string, kind: 'service' | 'councillor' = 'service', index = 0): Promise<PortalPhoto> {
    await this.assertModuleEnabled(council, kind === 'councillor' ? 'councillor_requests' : 'service_requests',
      kind === 'councillor' ? 'Councillor requests' : 'Service requests');
    // Councillor authority is checked from the CUSTOMER RECORD here, not from
    // the principal's flag, because this is one of the two routes a signed photo
    // ticket can open — and a ticket carries a customer id and nothing else, so
    // `p.isCouncillor` is undefined on it. Reading the flag out of the database
    // keeps the same rule as every other councillor endpoint, including for
    // somebody who has since stopped being an elected member: their session, and
    // any ticket it minted, stops working at the same moment as everything else.
    if (kind === 'councillor') await this.assertCouncillorCustomer(council, p);
    const row0 = await this.ownRequestRow(council, p, id, kind);
    // Ownership is not the same question as authorship. `ownRequestRow` admits a
    // request the resident CORROBORATED as well as one they raised, because they
    // are entitled to follow its progress — but the photograph on it was taken
    // and uploaded by the other reporter, and is theirs. The detail view already
    // withholds it; so does this, or the endpoint would be the way round that.
    if (row0.alsoReported) throw new NotFoundException('No photo on this request');
    // `data` is deliberately NOT selected. Same predicate, same ordering, same
    // LIMIT 1 as before — only the bytea is left behind, so nothing is loaded
    // until the caller asks for the body.
    /* ORDER BY seq FIRST, and that matters rather than being tidy. A resident
       chooses "the close-up, then the wide shot", and seq is where that choice
       is recorded. `created_at` alone put five photographs uploaded inside the
       same second into whatever order the index felt like, which is how the
       advice everybody gives — lead with the close-up — stops surviving the
       round trip. created_at stays as the tie-break for the photographs that
       pre-date seq, which all carry seq 1 after migration 0309. */
    const want = Math.max(0, Math.min(Math.floor(Number(index) || 0), 98));
    const rows = await this.tenant.query<any>(council,
      `SELECT id, content_type AS "contentType", filename, byte_size AS "byteSize", storage, storage_key AS "storageKey"
         FROM property.sr_attachment
        WHERE request_id=$1 AND is_public=true AND comment_id IS NULL AND content_type LIKE 'image/%'
        ORDER BY seq, created_at, id
        LIMIT $2`, [id, want + 1]);
    // Clamped to what is actually there, so a stale screen asking for the fifth
    // photograph of three gets the third rather than a broken image.
    const row = rows[Math.min(want, rows.length - 1)];
    if (!row) throw new NotFoundException('No photo on this request');
    // Follow the row, not the current configuration — for WHERE the bytes are
    // and, equally, for WHETHER they are encrypted: a photo uploaded before the
    // council switched either setting on still resolves. The attachment's own id
    // is what the ciphertext is bound to, which is why it is selected here.
    const ref = { council, table: 'property.sr_attachment', column: 'data', rowKey: row.id };
    return {
      contentType: row.contentType, filename: row.filename, byteSize: Number(row.byteSize || 0),
      body: () => this.storage.openStored(ref, row.storage, row.storageKey, Number(row.byteSize || 0),
        async () => (await this.tenant.query<any>(council,
          `SELECT data FROM property.sr_attachment WHERE id=$1`, [row.id]))[0]?.data ?? null),
    };
  }

  /**
   * The gate on every resident path that takes a request-type id: the type must be
   * one a resident may actually lodge — public, and a service type rather than a
   * councillor one.
   *
   * It lives in one place because it was applied in one place. `createServiceRequest`
   * refused a non-public type and the duplicate check did not, so a resident could
   * POST any type id from the council's confidential complaint catalogue — Asbestos
   * Complaint, Illegal Building Work, Dog Attack / Menacing — and read back the open
   * matches around their own street: reference number, type name, status, stage,
   * received date, and "Next door". Walked over the catalogue that enumerates the
   * council's live complaint activity in the neighbourhood, which is precisely the
   * information the de-identification everywhere else exists to withhold.
   *
   * The wording is `createServiceRequest`'s, unchanged, because it is the same
   * refusal for the same reason and a resident should not be able to tell the two
   * paths apart.
   */
  private async assertLodgeableType(council: string, typeId: string) {
    const t = (await this.tenant.query<{ isPublic: boolean; kind: string }>(council,
      `SELECT is_public AS "isPublic", kind FROM property.sr_request_type WHERE id=$1`, [typeId]))[0];
    if (!t) throw new BadRequestException('Unknown request type');
    if (!t.isPublic || t.kind !== 'service') throw new ForbiddenException('This request type cannot be lodged online');
  }

  /** "This may already be reported" — de-identified matches for the same issue at
   *  the same/nearby location, so a resident can add to an existing report. */
  async checkServiceRequestDuplicates(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    if (!dto?.typeId) return { matches: [], count: 0 };
    // Before anything is looked up: a type the resident may not lodge is a type
    // they may not search for duplicates of either. `corroborateServiceRequest`
    // re-runs this whole method, so the same gate closes the corroboration path —
    // which without it let a resident inject an internal note onto a councillor
    // request.
    await this.assertLodgeableType(council, dto.typeId);
    if (dto.propertyId) {
      // Through the one helper, so the `is_current` rule cannot be right here and
      // missing in the copy next door - which is exactly how it was.
      if (!(await this.ownsProperty(council, p, dto.propertyId))) {
        throw new ForbiddenException('That property is not linked to your account');
      }
    }
    const res = await this.sr.checkDuplicates(council, {
      typeId: dto.typeId,
      propertyId: dto.propertyId || undefined,
      locationText: dto.location || undefined,
      forCustomerId: p.customerId,   // so matches can flag the resident's OWN requests
      // withinDays omitted → the request type's configured window is used.
    });
    // PRIVACY: the duplicate check never returns who lodged a match (no name or
    // customer id leaves the server). For a match that ISN'T the resident's own,
    // we also hide the exact address of that other person's report — the resident
    // only needs the relative position ("Next door", "A few doors away") to decide
    // whether to add to it. Their OWN reports keep the full address, and an
    // exact-same-location match is shown as "this location" without spelling it out.
    const matches = (res.matches || []).map((m: any) => {
      if (m.mine) return m;
      const { location, ...rest } = m;
      return { ...rest, location: null, locationLabel: m.proximity === 'same' ? 'At this location' : (m.distanceLabel || 'Nearby') };
    });
    return { matches, count: matches.length };
  }

  /** Add the resident's report to an existing open request (a corroboration)
   *  rather than lodging a duplicate. Captured privately; returns the reference.
   *
   *  SECURITY: a resident may only corroborate a request that genuinely surfaced
   *  as one of THEIR nearby matches — same lodgeable type, proximate to their
   *  described location, and open. We re-run the duplicate check server-side and
   *  require the target id to be in the result. Without this, a resident could
   *  POST an arbitrary request id and (a) inject an internal note onto any open
   *  request and (b) unlock its detail via the corroboration read path. */
  async corroborateServiceRequest(council: string, p: PortalPrincipal, id: string, dto: any = {}) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    if (!dto?.typeId) throw new BadRequestException('The request type is required to confirm the match.');
    // Re-run the SAME duplicate check the resident used — which enforces that any
    // supplied propertyId is one of THEIRS — and require the target to be in the
    // result. A resident can only corroborate a request that genuinely surfaced as
    // one of their own nearby matches (never an arbitrary id, and never by naming
    // someone else's property).
    const { matches } = await this.checkServiceRequestDuplicates(council, p, {
      typeId: dto.typeId, propertyId: dto.propertyId || undefined, location: dto.location || undefined,
    });
    if (!(matches || []).some((m: any) => m.id === id)) {
      throw new ForbiddenException('That request is not one of the nearby matches for your report.');
    }
    return this.sr.corroborate(council, null, id, { customerId: p.customerId, source: 'portal_duplicate_check' });
  }

  /**
   * Request types a resident is allowed to lodge (public + currently available).
   *
   * `SrService.listTypes` is the STAFF catalogue projection, and it was handed
   * straight back to anybody who could create a portal account. That published
   * the council's internal routing to the public: the responsible and actioning
   * officers' email addresses, the vendor the work is contracted to, and the
   * division / section / org unit / action group / workflow each type is routed
   * through — an org chart and a list of live mailboxes, assembled and served in
   * one request, which is exactly what a phishing or a targeted-spam campaign
   * against a council starts from. The staff guidance fields went with it
   * (`overview`, `actionByCouncil`, `immediateAction`, `informationRequired` —
   * "issue a penalty notice", "Council will…"), which are written for officers,
   * not for the person reporting the problem.
   *
   * So the portal maps to its own projection instead. Everything here is a fact
   * the resident is entitled to and the app actually renders — what the type is
   * called, what it covers, what it costs, how soon the council aims to respond,
   * and the wording the council wrote FOR them (`customerInstructions`). Adding a
   * column to the staff catalogue can no longer widen this response by accident,
   * which is the property that matters: the leak above happened by delegation,
   * not by anyone deciding to publish a mailbox.
   */
  async serviceRequestTypes(council: string, q?: string) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    const types = (await this.sr.listTypes(council, q, { selectable: true, publicOnly: true, kind: 'service' })) as any[];
    const lodgeable = types.map((t) => this.residentRequestType(t));

    /* ---- AND THE ONES THE COUNCIL DOES NOT TAKE, WHICH IS THE POINT ---------
     *
     * This list used to be the lodgeable half only, and the gap that left is the
     * one worth naming at length, because it is the complaint the whole feature
     * answers.
     *
     * A resident whose water main is leaking opens the app, scrolls the list
     * looking for "Water main leak", and finds NOTHING. The honest reading of
     * that is "this council does not deal with water mains and this app is no
     * use to me" — and they are half right: the council does not deal with it.
     * But there IS an answer, the council knows it, and the app was the one place
     * the knowledge was not. Being told "phone the council" is the one response
     * that cannot help, because the council will tell them to phone Sydney Water
     * and they could have been told that at the start.
     *
     * So referral types are returned in the same list, carrying `lodgeable:
     * false` and the authorities that do look after them. One list, because the
     * resident is not browsing a catalogue of council functions — they are
     * looking for the thing that is wrong outside their house, and which
     * organisation owns it is the app's problem to answer rather than theirs to
     * know before they start.
     *
     * Only types the council has deliberately opted in appear here. The
     * non-public half of the catalogue also holds the confidential intake
     * categories — Asbestos Complaint, Illegal Building Work, Dog Attack — and
     * publishing that list would enumerate the council's confidential
     * categories to anybody who can make an account. */
    const referrals = (await this.referrals.residentReferralTypes(council, q)) as any[];
    return [...lodgeable, ...referrals];
  }

  /**
   * The authorities that look after ONE type, for a resident who has chosen a
   * referral type in the list.
   *
   * Its own route because the list answer is already large on a council with a
   * full catalogue, and because this is what the app calls when somebody taps
   * the row — the moment they are standing in the street wanting a phone number.
   */
  async serviceRequestTypeAuthorities(council: string, typeId: string) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    /* Checked before answering, so that this route cannot be used to read the
       authorities behind a type the council has NOT opted in. On its own that
       would leak little — the authorities are organisations with published
       numbers — but it would confirm that this council holds a type with that
       id, and the ids of the confidential half of the catalogue are exactly what
       a resident is not entitled to enumerate. */
    const t = (await this.tenant.query<any>(council,
      `SELECT show_as_referral AS "showAsReferral", is_active AS "isActive"
         FROM property.sr_request_type WHERE id=$1`, [typeId]))[0];
    if (!t || t.showAsReferral !== true || t.isActive !== true) {
      throw new NotFoundException('That is not something this council refers on.');
    }
    return this.referrals.residentAuthoritiesForType(council, typeId);
  }

  /** The resident-safe shape of one request-type row. Kept next to the caller so
   *  the allow-list is read alongside the reason for it. */
  private residentRequestType(t: any) {
    return {
      id: t.id, code: t.code, name: t.name,
      publicDescription: t.publicDescription ?? null,
      category: t.category ?? null, categoryId: t.categoryId ?? null,
      icon: t.icon ?? null,
      locationMode: ['required', 'optional', 'none'].includes(t.locationMode) ? t.locationMode : 'optional',
      // The guidance the council wrote for the person lodging the request, as
      // opposed to the guidance it wrote for the officer working it.
      instructions: t.customerInstructions != null ? htmlToPlainText(t.customerInstructions) : null,
      // What it costs them and how soon the council aims to answer — both are
      // things a resident is entitled to know before they commit to the form.
      feeAmount: t.feeAmount != null ? Number(t.feeAmount) : null,
      responseMinutes: t.responseMinutes ?? null,
      slaMinutes: t.slaMinutes ?? null,
      // Kept because the app and the suites read them: `isPublic`/`selectable`
      // are the reason this row is in the list at all, and `kind` is what keeps
      // the councillor catalogue provably out of it.
      isPublic: t.isPublic === true, selectable: t.selectable !== false, kind: t.kind ?? 'service',
      /* Stated on every row rather than inferred from the absence of `referTo`.
         The list now carries two kinds of thing — a type that opens a form and a
         type that opens an answer — and a client that branched on "does this
         have authorities" would show a referral as lodgeable the moment a
         council's register was briefly empty. One explicit field, true here,
         false on the referral rows, and the app reads the same word in both. */
      lodgeable: true,
    };
  }

  /** The council-configurable "Location Type" options for the lodgement wizard. */
  locationTypes(council: string) {
    return this.tenant.query(council,
      `SELECT code, label, input, sort_order AS "sortOrder"
         FROM property.sr_location_type WHERE is_active ORDER BY sort_order, label`);
  }

  /**
   * The location choices ONE request type actually accepts.
   *
   * The wizard used to offer the council's whole list of location types for
   * every request type, because that list is all the API would tell it. A type
   * whose `location_mode` is 'required' therefore offered "No Location" — which
   * `assertRequestComplete` refuses at submit, after the resident has filled the
   * whole form. Ten of the fifteen public types shipped that way. Conversely a
   * 'none' type (General Enquiry) made the resident answer a question that has
   * no bearing on anything.
   *
   * So the rule lives here, next to the rule that enforces it, and the app asks
   * for it rather than carrying its own copy: which location kinds are offered,
   * whether one must be chosen, and which to preselect. `mode` and `required`
   * are returned as well so the form can label the field honestly.
   */
  async serviceRequestTypeLocations(council: string, p: PortalPrincipal, typeId: string, kind: 'service' | 'councillor' = 'service') {
    // Belongs to whichever module the caller is in: the same method serves
    // the resident wizard and the elected member's own channel.
    await this.assertModuleEnabled(council, kind === 'councillor' ? 'councillor_requests' : 'service_requests',
      kind === 'councillor' ? 'Councillor requests' : 'Service requests');
    if (kind === 'councillor') this.assertCouncillor(p);
    await this.assertTypeKind(council, typeId, kind);
    const t = (await this.tenant.query<any>(council,
      `SELECT location_mode AS "locationMode" FROM property.sr_request_type WHERE id=$1`, [typeId]))[0];
    // Anything outside the three known modes behaves as 'optional' everywhere
    // else in the system, so it must behave as 'optional' here too.
    const mode = ['required', 'optional', 'none'].includes(t?.locationMode) ? t.locationMode : 'optional';
    const all = (await this.locationTypes(council)) as any[];
    const options = mode === 'none' ? all.filter((l) => l.input === 'none')
      : mode === 'required' ? all.filter((l) => l.input !== 'none')
        : all;
    // Preselect the resident's own property when the type allows it and they
    // have one — the commonest answer by far, and one they have already given.
    const hasProperty = mode !== 'none'
      && ((await this.tenant.query<any>(council,
        `SELECT 1 FROM property.resident_property_access WHERE customer_id=$1 LIMIT 1`, [p.customerId])).length > 0);
    const propertyOption = hasProperty ? options.find((l) => l.input === 'property') : null;
    const defaultCode = (options.length === 1 ? options[0].code : propertyOption?.code) || null;
    return { typeId, locationMode: mode, required: mode === 'required', options, defaultCode };
  }

  /**
   * The public intake fields for a type (rendered on the "Information" step).
   *
   * Refuses a councillor-kind type. The fields are only labels, but a resident
   * has no business enumerating a councillor form, and leaving it open would
   * mean the only thing keeping the two catalogues apart on this path was that
   * nobody had thought to ask.
   */
  async serviceRequestTypeFields(council: string, typeId: string) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    await this.assertTypeKind(council, typeId, 'service');
    return this.typeFieldsFor(council, typeId);
  }

  /** Shared field projection — the shape both intake forms render.
   *
   *  A field that is REQUIRED is always returned, even when the council has
   *  cleared "Ask in public app". `assertRequestComplete` enforces every
   *  required field on the type regardless of that flag, so a required
   *  staff-only field produced a type no resident could ever lodge: the form
   *  never drew the question and the save refused for want of its answer. The
   *  same reasoning already governs venue hire's custom fields. */
  private async typeFieldsFor(council: string, typeId: string) {
    const fields = (await this.sr.typeFields(council, typeId)) as any[];
    return fields
      .filter((f) => f.showPublic || f.isRequired)
      .map((f) => ({
        fieldKey: f.fieldKey, label: f.label, fieldType: f.fieldType,
        options: f.options ? String(f.options).split(',').map((s: string) => s.trim()).filter(Boolean) : [],
        isRequired: f.isRequired, helpText: f.helpText,
      }));
  }

  private async assertTypeKind(council: string, typeId: string, kind: 'service' | 'councillor') {
    const t = (await this.tenant.query<any>(council,
      `SELECT kind FROM property.sr_request_type WHERE id=$1`, [typeId]))[0];
    if (!t) throw new NotFoundException('Unknown request type');
    if (t.kind !== kind) throw new ForbiddenException('That request type is not available here');
  }

  // ===========================================================================
  //  Councillor Requests
  //
  //  An elected member's own channel into the organisation: a request for
  //  information, a matter raised on behalf of a resident, a reimbursement
  //  claim. Structurally these ARE service requests — same table, same workflow,
  //  same SLA clock, same staff queue — distinguished only by their type's
  //  `kind`. That is deliberate: councillors get the whole request machinery
  //  (status history, comments, due dates, reporting) rather than a parallel
  //  half-implementation, and staff work them in the one place they already do.
  //
  //  Two rules hold throughout:
  //
  //   1. **Authority is server-side.** Every method starts at `assertCouncillor`.
  //      The app hides the section from everyone else, but that is presentation;
  //      a resident calling these endpoints directly is refused.
  //   2. **The catalogues never cross.** Councillor types are `is_public = false`
  //      precisely so no resident is ever offered them, and every read and write
  //      here is scoped `kind: 'councillor'`. A councillor's own resident service
  //      requests stay in the resident section, unchanged.
  // ===========================================================================

  /** Refuse anyone who is not an elected member. */
  private assertCouncillor(p: PortalPrincipal) {
    if (!p?.isCouncillor) {
      throw new ForbiddenException('Councillor Requests are available to elected members only.');
    }
  }

  /**
   * The same rule, asked of the DATABASE rather than of the principal.
   *
   * A principal established by a signed photo ticket carries a customer id and
   * nothing else — no session, and therefore none of the flags `validate()`
   * resolves — so `assertCouncillor` would refuse every ticket, including the
   * ones we minted ourselves for a councillor's own request. Reading
   * `is_councillor` off the customer keeps the authority check identical for
   * both ways in, and keeps it current: revoking somebody's councillor status
   * closes this route at the same instant it closes the others, rather than when
   * their session happens to expire.
   */
  private async assertCouncillorCustomer(council: string, p: PortalPrincipal) {
    if (p?.isCouncillor) return;
    const row = (await this.tenant.query<any>(council,
      `SELECT is_councillor AS "isCouncillor" FROM property.customer WHERE id=$1 AND is_active`, [p?.customerId]))[0];
    if (!row?.isCouncillor) {
      throw new ForbiddenException('Councillor Requests are available to elected members only.');
    }
  }

  /**
   * The councillor request catalogue.
   *
   * Deliberately does NOT require `is_public`. That flag means "any resident may
   * lodge this online", and councillor types must never be public — their
   * availability comes from being councillor types and from the caller being a
   * councillor.
   */
  async councillorRequestTypes(council: string, p: PortalPrincipal, q?: string) {
    await this.assertModuleEnabled(council, 'councillor_requests', 'Councillor requests');
    this.assertCouncillor(p);
    const types = (await this.sr.listTypes(council, q, { selectable: true, kind: 'councillor' })) as any[];
    return types.map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category ?? null,
      description: t.publicDescription ?? null,
      // The guidance shown above the form — "Councillors can submit questions or
      // requests using this form…". Council-configurable per type rather than
      // hardcoded in the app, so governance can reword it without a release.
      instructions: (t.customerInstructions ?? t.informationRequired) != null ? htmlToPlainText(t.customerInstructions ?? t.informationRequired) : null,
      slaMinutes: t.slaMinutes ?? null,
      // Whether this type wants a location. The councillor form had no location
      // field at all, so a councillor referring a pothole or a building site
      // could only describe where it was inside the free text — the one thing
      // the guidance for those types explicitly asks them to supply.
      locationMode: ['required', 'optional', 'none'].includes(t.locationMode) ? t.locationMode : 'optional',
    }));
  }

  /** The intake questions for one councillor request type. */
  async councillorRequestTypeFields(council: string, p: PortalPrincipal, typeId: string) {
    await this.assertModuleEnabled(council, 'councillor_requests', 'Councillor requests');
    this.assertCouncillor(p);
    await this.assertTypeKind(council, typeId, 'councillor');
    return this.typeFieldsFor(council, typeId);
  }

  /** The councillor's own requests (live, or their drafts). */
  async councillorRequests(council: string, p: PortalPrincipal, scope?: string) {
    await this.assertModuleEnabled(council, 'councillor_requests', 'Councillor requests');
    this.assertCouncillor(p);
    const rows = await this.sr.list(council, {
      scope: scope === 'drafts' ? 'drafts' : 'all',
      customerId: p.customerId, deidentifyForeign: true, kind: 'councillor',
    });
    // The KIND has to travel with the rows: `photoUrl` names the route that will
    // serve the picture, and the resident route scopes its ownership lookup to
    // kind='service'. Without this the councillor list handed back links to a
    // route that would answer 404 for every one of them.
    return this.attachHasPhoto(council, rows, p, 'councillor');
  }

  /** One councillor request, with its intake answers and timeline. */
  async councillorRequest(council: string, p: PortalPrincipal, id: string) {
    await this.assertModuleEnabled(council, 'councillor_requests', 'Councillor requests');
    this.assertCouncillor(p);
    return this.serviceRequest(council, p, id, 'councillor');
  }

  /** Add a comment (and optionally an image) to the councillor's own request. */
  async councillorRequestComment(council: string, p: PortalPrincipal, id: string, dto: any) {
    await this.assertModuleEnabled(council, 'councillor_requests', 'Councillor requests');
    this.assertCouncillor(p);
    return this.addComment(council, p, id, dto, 'councillor');
  }

  /**
   * Lodge — or update a draft of — a councillor request.
   *
   * Mirrors `createServiceRequest` with the type gate inverted: the type must be
   * councillor-kind, and `is_public` is irrelevant. `customerId` is forced to the
   * signed-in councillor and `lodgedBy` to 'customer', exactly as on the resident
   * path; neither is ever taken from the request body.
   */
  async createCouncillorRequest(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'councillor_requests', 'Councillor requests');
    this.assertCouncillor(p);
    if (!dto?.typeId) throw new BadRequestException('Choose a request type');
    await this.assertTypeKind(council, dto.typeId, 'councillor');

    // Editing is limited to the councillor's OWN draft, same rule as residents.
    let editId: string | null = null;
    if (dto.id) {
      const own = (await this.tenant.query<any>(council,
        `SELECT id FROM property.service_request
          WHERE id=$1 AND customer_id=$2 AND is_draft=true AND deleted_at IS NULL`, [dto.id, p.customerId]))[0];
      if (!own) throw new ForbiddenException('That draft is not on your account');
      editId = own.id;
    }

    const res: any = await this.sr.saveRequest(council, null, {
      id: editId || undefined,
      typeId: dto.typeId,
      description: dto.description || null,
      location: dto.location || null,
      // A councillor names a place in words rather than picking one of the
      // resident wizard's location kinds, so a supplied location is recorded as
      // an address — which is what the staff queue filters and reports on.
      locationKind: dto.location ? 'address' : null,
      intakeData: dto.intakeData || null,
      priority: dto.priority === 'high' || dto.priority === 'urgent' ? dto.priority : 'normal',
      customerId: p.customerId,
      lodgedBy: 'customer',
      isDraft: dto.isDraft === true,
    });

    // Attachments. The reference product allows several per request; each is
    // stored exactly the way a resident photo is, so they inherit the size cap,
    // the content-type check and the pluggable storage backend for free.
    const files: any[] = Array.isArray(dto.attachments) ? dto.attachments : (dto.image ? [dto.image] : []);
    for (const f of files) {
      if (f?.dataBase64 && res?.id) await this.storeImage(council, res.id, null, f, { allowDocuments: true });
    }
    return { id: res?.id, referenceNumber: res?.referenceNumber, rowVersion: res?.rowVersion };
  }

  // ---- AI-assisted intake ----------------------------------------------------
  /**
   * Pull a street address out of free text (best-effort): a house number (or a
   * range, "12-14"), a street name, a street type, and then (only) an optional
   * ", Suburb".
   *
   * THE COMMA IS NOT THE END OF AN ADDRESS, it is the end of a CLAUSE, and the
   * suburb group used to treat every one of them as a suburb. `[A-Za-z'. ]*`
   * matches letters and spaces, so on
   *
   *     "9 Poplar Avenue, the bin has not been collected"
   *
   * the "suburb" was "the bin has not been collected". The resident's address
   * came back with her whole complaint stapled to it and (worse, because it is
   * silent) `stripAddressForClassify` removes exactly what this matched, so the
   * sentence handed to the classifier was one space long. Every word saying what
   * the request WAS had been deleted as part of the address, and the request came
   * back unclassified. A comma before the description is an ordinary way to write
   * one of these, so this was not a rare shape.
   *
   * A suburb is one to three ordinary words AND THEN THE ADDRESS STOPS: the text
   * either ends, or punctuates, or carries on into a state or postcode. That is
   * what the lookahead asks for, and it is why no list of words to exclude is
   * needed: "the bin has" is refused because "collected" follows it, not because
   * anybody wrote down that "the" is not a suburb. A sentence that genuinely runs
   * a suburb into more prose ("…, Elizabeth Hills and the road is broken") simply
   * keeps the street part, which is the safe direction to be wrong in.
   */
  private static readonly ADDRESS_RE = /\b(?<!(?:lot|lots|dp|sp)\s{0,3})(\d+[a-z]?(?:\s*[-/]\s*\d+[a-z]?)?)\s+([A-Za-z][A-Za-z'.\s]*?\b(?:Ave|Avenue|St|Street|Rd|Road|Dr|Drive|Ln|Lane|Cres|Crescent|Pl|Place|Ct|Court|Cl|Close|Way|Pde|Parade|Blvd|Boulevard|Tce|Terrace|Hwy|Highway|Cct|Circuit|Gr|Grove|Row|Esp|Esplanade))\b(\s*,\s*[A-Za-z][A-Za-z']*(?:\s+[A-Za-z][A-Za-z']*){0,2}(?=\s*(?:[.,;:!?)]|$|NSW\b|ACT\b|QLD\b|VIC\b|\d{4}\b)))?/i;
  /** The street type words written into ADDRESS_RE above: the fallback when the
   *  council's list cannot be read. */
  private static readonly BUILTIN_STREET_WORDS = 'ave|avenue|st|street|rd|road|dr|drive|ln|lane|cres|crescent|pl|place|ct|court|cl|close|way|pde|parade|blvd|boulevard|tce|terrace|hwy|highway|cct|circuit|gr|grove|row|esp|esplanade';
  /* THE COUNCIL'S OWN STREET TYPES (build 31, 21 November 2026). The pattern
     that finds an address in what a resident wrote, and the street type the
     description polish completes, listed a fixed set of street types. A type
     the council adds under Address Types ("Glen", "Gln") would never be found,
     so "pothole at 5 Ferny Gln" kept its address in the text it classified and
     was not completed. The pattern is now built from the council's street type
     list (names, abbreviations, codes, other spellings) as well as the fixed
     set, read once a minute and at once after the list changes. */
  private streetPatternCache = new Map<string, { at: number; re: RegExp; words: string }>();
  private async addressPatternFor(council: string): Promise<{ re: RegExp; words: string }> {
    const hit = this.streetPatternCache.get(council);
    if (hit && Date.now() - hit.at < 60_000) return hit;
    let words = PortalService.BUILTIN_STREET_WORDS;
    try {
      const rows = await this.tenant.query<any>(council,
        `SELECT lower(name) AS w FROM property.street_type UNION SELECT lower(abbreviation) FROM property.street_type
          UNION SELECT lower(code::text) FROM property.street_type UNION SELECT lower(a) FROM property.street_type, unnest(aliases) a`);
      const all = new Set(PortalService.BUILTIN_STREET_WORDS.split('|'));
      /* Words that are everyday English as well as street types are left out of
         the pattern, so "3 kids at the walk" or "20 sq metres of rubbish" is
         never read as an address. Address matching itself (address_key) still
         reads every one of them. */
      for (const r of rows) { const w = String(r.w || '').trim(); if (/^[a-z0-9 ]{1,60}$/.test(w) && !PortalService.EVERYDAY_WORDS.has(w)) all.add(w); }
      words = Array.from(all).sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ +/g, '\\s+')).join('|');
    } catch { /* the fixed set stands */ }
    const src = PortalService.ADDRESS_RE.source.replace(PortalService.ADDRESS_TYPE_GROUP, `(?:${words})`);
    const out = { at: Date.now(), re: new RegExp(src, 'i'), words };
    this.streetPatternCache.set(council, out);
    return out;
  }
  private static readonly EVERYDAY_WORDS = new Set(['walk', 'view', 'rise', 'loop', 'track', 'square', 'sq', 'gardens', 'heights', 'pocket', 'ridge', 'park', 'green', 'lane end']);
  private static readonly ADDRESS_TYPE_GROUP = '(?:Ave|Avenue|St|Street|Rd|Road|Dr|Drive|Ln|Lane|Cres|Crescent|Pl|Place|Ct|Court|Cl|Close|Way|Pde|Parade|Blvd|Boulevard|Tce|Terrace|Hwy|Highway|Cct|Circuit|Gr|Grove|Row|Esp|Esplanade)';

  private extractAddress(text: string, re: RegExp = PortalService.ADDRESS_RE): string | null {
    const m = text.match(re);
    if (!m) return null;
    const raw = `${m[1]} ${m[2]}${m[3] || ''}`.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim();
    return raw.replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bAve\b/i, 'Ave');
  }

  /**
   * A LOT AND A DEPOSITED PLAN ARE NOT A HOUSE NUMBER. "Lot 3 DP 12345" is how a
   * NSW resident identifies a block that has no street number yet, and every
   * number in it belongs to the title, not to the street. Read as house numbers
   * they turn a legitimate address into nonsense: "the footpath at Lot 3 DP 12345
   * Kentucky Street" was completed to "the footpath at Lot 3 DP 47 Kentucky St",
   * which is somebody else's house with the resident's plan number still in front
   * of it.
   */
  private static readonly TITLE_NUMBER_RE = /\b(?:lot|lots|dp|sp)\s{0,3}\d+[a-z]?\b/gi;

  /** The house number (or range) the resident wrote, as they wrote it, or null.
   *  Read straight off the sentence rather than off `extractAddress`, because a
   *  resident who names a street without its street type ("49 kentucky") still
   *  gave us a number, and that number is the one their report is about. Lot and
   *  DP numbers are masked out first. See TITLE_NUMBER_RE. */
  private typedHouseNumber(text: string): string | null {
    const cleaned = String(text || '').replace(PortalService.TITLE_NUMBER_RE, ' ');
    const m = cleaned.match(/\b(\d{1,5}[a-z]?(?:\s*[-/]\s*\d{1,5}[a-z]?)?)\b/i);
    return m ? m[1].replace(/\s+/g, '').toLowerCase() : null;
  }

  /** The leading house number (or range) of a formatted address, normalised the
   *  same way, so two of them can be compared. */
  private addressHouseNumber(address: string): string | null {
    const m = String(address || '').match(/^\s*(\d{1,5}[a-z]?(?:\s*[-/]\s*\d{1,5}[a-z]?)?)\b/i);
    return m ? m[1].replace(/\s+/g, '').toLowerCase() : null;
  }

  /** A house number as a pattern that also matches the other ways it is spaced:
   *  "12-14" written as "12 - 14" or "12/14" is the same address. */
  private houseNumberPattern(num: string): string {
    return num.split(/[-/]/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*[-/]\\s*');
  }

  /** Remove a street address from text so the street NAME/suffix (e.g. "Wattle
   *  Road", "Dog Lane") can't sway which request TYPE we classify it as. */
  private stripAddressForClassify(text: string, re: RegExp = PortalService.ADDRESS_RE): string {
    return text.replace(re, ' ');
  }

  /**
   * Tidy a rough resident description into a clean, well-formed sentence WITHOUT
   * changing its meaning: trim/normalise spacing, complete a partial address to
   * the full register address (e.g. "9 poplar" → "9 Poplar Ave, Elizabeth Hills"),
   * apply sentence case, and add a full stop. Conservative on purpose — it never
   * invents facts, only cleans up what the resident actually wrote.
   */
  private polishDescription(text: string, fullAddress?: string | null, streetWords: string = PortalService.BUILTIN_STREET_WORDS): string {
    let s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return s;
    if (fullAddress) {
      const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (s.toLowerCase().includes(fullAddress.toLowerCase())) {
        // Already written out — just normalise its casing (e.g. "8 rose cres" → "8 Rose Cres").
        try { s = s.replace(new RegExp(esc(fullAddress), 'i'), fullAddress); } catch { /* keep */ }
      } else {
        /*
         * Complete a partial address mention ("9 poplar", "9 poplar ave") to the
         * full resolved one.
         *
         * THE HOUSE NUMBER IS THE RESIDENT'S, AND IT IS NEVER OVERWRITTEN. This
         * used to match the street name with ANY leading number and replace the
         * lot, on the argument that the resolved address is authoritative. It is
         * not: the resolver is a nearest-match over a register, and where the
         * number a resident typed is not in that register it would answer with a
         * different house on the same street. "Big pothole at 49 kentucky" came
         * back as "Big pothole at 47 Kentucky St, Armidale", and a report about
         * one house was filed against another one, silently, with nothing on the
         * screen to say a number had been changed. That is worse than failing to
         * complete the address at all, and it is worse for the household at
         * number 47 than for anyone else.
         *
         * It also could not read a RANGE or a lot. "12-14 Kentucky Street" has a
         * number in front of the street name, so `\d+` matched the "14" half and
         * left "12-" standing: "12-47 Kentucky St". Anchoring on the resolved
         * number fixes both faults at once, because the pattern can now only
         * rewrite text that already carries the very number being written back.
         *
         * `aiCreateRequest` holds up the other end of this: it will not resolve
         * to a property whose number is not the one the resident typed, so by the
         * time an address reaches here the two agree, and the completion is only
         * ever adding the street type and the suburb.
         */
        const m = fullAddress.match(/^(\d+[a-z]?(?:\s*[-/]\s*\d+[a-z]?)?)\s+([A-Za-z]+)/);
        if (m) {
          const suffix = `(?:\\s+(?:${streetWords}))?`;
          /**
           * …AND the suburb, if the resident wrote it WITHOUT a comma.
           *
           * "9 Poplar Ave Elizabeth Hills" is how a person types an address. The
           * street part matched, was replaced with the full register address —
           * which ends in ", Elizabeth Hills" — and the suburb the resident had
           * already typed was still sitting there afterwards, so the resident
           * read back "…at 9 Poplar Ave, Elizabeth Hills Elizabeth Hills." on
           * the confirmation screen, and that is the description staff got. Same
           * for "135 Rusden St Armidale" and every other comma-less address,
           * which is most of them. Only the comma form ("9 Poplar Ave, Elizabeth
           * Hills") came out right, because it took the branch above.
           *
           * So the match may also consume a following suburb — but ONLY when it
           * is the suburb we resolved to. A resident who wrote a DIFFERENT
           * suburb from the one the register matched has told us something, and
           * quietly deleting it would change what they said; that text stays,
           * and the address in front of it is the authoritative one.
           */
          const suburb = fullAddress.includes(',') ? fullAddress.slice(fullAddress.lastIndexOf(',') + 1).trim() : '';
          const esc2 = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const alsoSuburb = suburb ? `(?:\\s*,?\\s+${esc2(suburb).replace(/\s+/g, '\\s+')})?` : '';
          try {
            /*
             * THE STREET TYPE IS PART OF THE ADDRESS, COMMA OR NO COMMA.
             *
             * There used to be a `(?!,)` here, refusing the match when a comma
             * followed. It did the opposite of what it looks like it does. The
             * street-type group is optional, so on
             *
             *     "There is a trip hazard outside 9 Poplar Avenue, Elizabeth Hills."
             *
             * the engine matched "Avenue", hit the comma, was refused, backtracked
             * to dropping the street type altogether, and replaced only the words
             * "9 Poplar". Everything the resident had typed after that was left
             * standing, so she read back
             *
             *     "…outside 9 Poplar Ave, Elizabeth Hills Avenue, Elizabeth Hills."
             *
             * on her own confirmation screen, and that is what the crew received.
             * It bit whenever the resident spelled the street type out in full
             * where the register abbreviates it (Avenue for Ave, Street for St),
             * which is the ordinary way to write an address, and it bit the same
             * way on a comma-separated suburb the register did not resolve to.
             *
             * Without the guard the street type is consumed, the suburb clause
             * behind it gets its chance, and one address is left behind rather
             * than one and a half. Nothing else moves: the fully-written form is
             * caught by the `includes` branch above and never reaches here.
             */
            // The number is the resolved one, spelled so the other ways a person
            // spaces a range still match ("12-14", "12 - 14", "12/14"), and never
            // where it is a lot or a deposited plan.
            const num = this.houseNumberPattern(m[1].replace(/\s+/g, ''));
            const re = new RegExp(`(?<!(?:lot|lots|dp|sp)\\s{0,3})\\b${num}\\s+${m[2]}${suffix}\\b${alsoSuburb}`, 'i');
            s = s.replace(re, fullAddress);
          } catch { /* keep original on any regex issue */ }
        }
      }
    }
    // Sentence case: capitalise the first letter and the letter after . ! ?
    s = s.replace(/(^\s*[a-z])|([.!?]\s+[a-z])/g, (x) => x.toUpperCase());
    // A single trailing full stop if there's no terminal punctuation.
    if (!/[.!?]$/.test(s)) s += '.';
    return s;
  }

  /**
   * Match the resident's words against the council's street + property register
   * and return real, full addresses to choose from (e.g. "9 Poplar Ave, Elizabeth
   * Hills"). We look for any registered street whose name appears in the text; if
   * a house number is present we return the actual properties at that number, and
   * we always offer the matched streets too. Best (most specific) first. Empty if
   * nothing in the register matches — the resident's typed address is then used.
   */
  private async addressMatches(council: string, text: string): Promise<string[]> {
    const lower = ` ${String(text || '').toLowerCase()} `;
    // The house number the resident actually gave, with lot and DP numbers
    // masked out (see typedHouseNumber). A RANGE is looked up on its first
    // component, because that is what the register stores as house_number_from.
    // "12-14 Smith St" is found by asking for 12.
    const typedNum = this.typedHouseNumber(text);
    const numTok = typedNum ? typedNum.split(/[-/]/)[0] : null;
    let streets: any[] = [];
    try {
      streets = await this.tenant.query<any>(council,
        `SELECT id, full_name AS "label", name FROM property.street
          WHERE is_active AND char_length(name) >= 3 AND position(lower(name) in $1) > 0
          ORDER BY char_length(name) DESC LIMIT 5`, [lower]);
    } catch { return []; }
    const out: string[] = []; const seen = new Set<string>();
    const push = (label?: string | null) => { const v = (label || '').trim(); if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); } };
    const streetIds = streets.map((s) => s.id);
    // Exact properties at the given house number on a matched street (most precise).
    if (numTok) {
      for (const p of await this.propertiesOnStreets(council, streetIds, numTok, 4)) push(p.label);
    }
    // A few other properties on the matched street(s), so the resident can correct
    // the number if we guessed wrong.
    const byStreet = await this.propertiesOnStreets(council, streetIds, null, 5);
    for (let i = 0; i < streets.length; i++) {
      for (const p of byStreet) { if (p.ord !== i + 1) continue; if (out.length >= 8) break; push(p.label); }
      push(streets[i].label); // the street itself, as a last resort
    }
    return out.slice(0, 8);
  }

  /**
   * Properties on each of several streets, in ONE query.
   *
   * This replaces a loop that issued one query per street — and did so twice per
   * call, so a single lookup cost up to eleven sequential database round trips.
   * Wasteful on the AI-intake path; worse on the "Add a Property" typeahead,
   * which fires from the third character on every keystroke for every resident.
   * That is the shape that turns a working feature into a load problem at
   * 100,000 residents.
   *
   * `WITH ORDINALITY` preserves the caller's street order, so results still come
   * back grouped street by street exactly as the loop produced them, and the
   * LATERAL keeps the limit PER STREET rather than over the whole result.
   */
  private async propertiesOnStreets(
    council: string, streetIds: string[], houseNumber: string | null, perStreet: number,
  ): Promise<Array<{ ord: number; label: string }>> {
    if (!streetIds.length) return [];
    try {
      return await this.tenant.query<any>(council,
        `SELECT s.ord::int AS ord, p.formatted_address AS "label"
           FROM unnest($1::uuid[]) WITH ORDINALITY AS s(id, ord)
     CROSS JOIN LATERAL (
                SELECT formatted_address FROM property.property
                 WHERE street_id = s.id
                   AND formatted_address IS NOT NULL
                   AND ($2::text IS NULL OR house_number_from = $2 OR house_number_to = $2)
                 ORDER BY formatted_address
                 LIMIT $3
           ) p
          ORDER BY s.ord, p.formatted_address`,
        [streetIds, houseNumber, perStreet]);
    } catch {
      return [];                                   // same fail-soft behaviour as the loop it replaces
    }
  }

  /**
   * Live address-typeahead for resident-facing forms that just need "start
   * typing an address, pick it from a dropdown" (e.g. "Add a Property") — as
   * opposed to addressMatches() above, which pulls an address out of a whole
   * free-text SENTENCE for the AI intake and needs the full street name to
   * already appear in it. Here the caller is typing the address itself, a
   * character at a time, so we match on a PREFIX of the street name instead
   * (e.g. "49 kentu" → streets starting with "kentu…") and return full
   * formatted addresses to choose from. Empty until at least 3 characters are
   * typed, and empty once a house number is given with no street text yet.
   *
   * Deliberately NOT gated on the `properties` module switch, even though "Add
   * a Property" is where it is used today. It searches the council's PUBLIC
   * street and property register and returns nothing about any resident, and it
   * is the shared address typeahead — the service-request wizard is the obvious
   * second caller. Tying it to My Properties would break an unrelated screen the
   * day somebody wired it up.
   */
  /**
   * What the council's register calls a position.
   *
   * Thin on purpose: the work is in `SrService.reverseGeocode`, and it is there
   * rather than here because the staff side needs exactly the same answer when
   * an officer corrects a placement. Two copies of a geocoder would eventually
   * disagree about the radius, and the radius is the whole safety property.
   *
   * Not gated on any module switch, for the same reason the address typeahead
   * above is not: it reads the council's own public address register and returns
   * nothing about any resident.
   */
  async whereIsThis(council: string, lat: unknown, lng: unknown, accuracy?: unknown) {
    return this.sr.reverseGeocode(council, Number(lat), Number(lng), accuracy == null || accuracy === '' ? null : Number(accuracy));
  }

  async addressSearch(council: string, q: string): Promise<string[]> {
    const raw = String(q || '').trim();
    if (raw.length < 3) return [];
    const m = raw.match(/^(\d{1,5}[a-z]?)\s*(.*)$/i);
    const numTok = m ? m[1] : null;
    const nameFrag = (m ? m[2] : raw).trim().toLowerCase();
    if (!nameFrag) return [];
    let streets: any[] = [];
    try {
      streets = await this.tenant.query<any>(council,
        `SELECT id, full_name AS "label", name FROM property.street
          WHERE is_active AND lower(name) LIKE $1
          ORDER BY char_length(name) ASC LIMIT 6`, [`${nameFrag}%`]);
    } catch { return []; }
    const out: string[] = []; const seen = new Set<string>();
    const push = (label?: string | null) => { const v = (label || '').trim(); if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); } };
    // Exact properties at the given house number on a matched street first.
    // Both passes are single queries — see propertiesOnStreets. This method runs
    // on every keystroke of the resident address typeahead, so the round-trip
    // count per call is the number that matters here, not the row count.
    const streetIds = streets.map((s) => s.id);
    if (numTok) {
      for (const p of await this.propertiesOnStreets(council, streetIds, numTok, 4)) push(p.label);
    }
    // Then a few more properties on the matched street(s), and the street itself.
    const byStreet = await this.propertiesOnStreets(council, streetIds, null, 5);
    for (let i = 0; i < streets.length; i++) {
      for (const p of byStreet) { if (p.ord !== i + 1) continue; if (out.length >= 8) break; push(p.label); }
      push(streets[i].label);
    }
    return out.slice(0, 8);
  }

  /** Heuristic fill: match select options + an address, no AI key required. */
  private heuristicExtract(text: string, fields: any[], re: RegExp = PortalService.ADDRESS_RE) {
    const lower = ` ${text.toLowerCase()} `;
    const out: Record<string, any> = {};
    for (const f of fields) {
      if (f.fieldType === 'select' && f.options?.length) {
        let best: { opt: string; key: string } | null = null;
        for (const opt of f.options) {
          const key = String(opt).toLowerCase().split('/')[0].trim();
          if (key && lower.includes(` ${key}`) && (!best || key.length > best.key.length)) best = { opt, key };
        }
        if (best) out[f.fieldKey] = best.opt;
      } else if (/address|location|where/i.test(`${f.fieldKey} ${f.label}`)) {
        const a = this.extractAddress(text, re);
        if (a) out[f.fieldKey] = a;
      }
    }
    return out;
  }

  /** LLM extraction of intake-field values (+ address) from free text, via the
   *  council's configured language model (Claude / OpenAI-compatible). Null when
   *  no model is configured or the call fails. */
  private async llmExtract(council: string, text: string, fields: any[]): Promise<Record<string, any> | null> {
    const spec = fields.map((f) => `- ${f.fieldKey} (${f.label})${f.fieldType === 'select' ? ` — one of: ${f.options.join(' | ')}` : ` — ${f.fieldType}`}`).join('\n');
    const sys = 'You extract structured fields from an Australian resident\'s free-text service-request description. Reply ONLY with compact JSON mapping fieldKey to a value. For select fields you MUST use exactly one of the listed options or omit it. Include an "address" key if a street address is present. Omit anything not stated.';
    const usr = `Description: "${text}"\n\nFields:\n${spec}\n- address (the street address, if any)`;
    const content = await this.sr.llmComplete(council, sys, usr, { maxTokens: 512 });
    if (!content) return null;
    try {
      const json = JSON.parse(String(content).replace(/```json|```/g, '').trim());
      return json && typeof json === 'object' ? json : null;
    } catch { return null; }
  }

  /**
   * Read a resident's plain-English description and suggest values for the
   * request's intake fields + a street address. Uses the configured LLM when
   * available, otherwise a solid built-in heuristic — so it always returns
   * something useful. The resident reviews/edits every suggestion before lodging.
   */
  async aiExtract(council: string, _p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    const text = String(dto?.text || '').trim();
    if (!text) throw new BadRequestException('Enter a description first');
    if (!dto?.typeId) throw new BadRequestException('Choose the request type first');
    const fields = await this.serviceRequestTypeFields(council, dto.typeId);
    const addrPat = await this.addressPatternFor(council);

    let engine: 'llm' | 'heuristic' = 'heuristic';
    let raw = this.heuristicExtract(text, fields, addrPat.re);
    const llm = await this.llmExtract(council, text, fields).catch(() => null);
    if (llm) {
      engine = 'llm';
      // Keep only recognised keys; validate select values against their options.
      const merged: Record<string, any> = { ...raw };
      for (const f of fields) {
        const v = (llm as any)[f.fieldKey];
        if (v === undefined || v === null || String(v).trim() === '') continue;
        if (f.fieldType === 'select') { if (f.options.some((o: string) => o.toLowerCase() === String(v).toLowerCase())) merged[f.fieldKey] = f.options.find((o: string) => o.toLowerCase() === String(v).toLowerCase()); }
        else merged[f.fieldKey] = v;
      }
      if ((llm as any).address) (merged as any).__address = (llm as any).address;
      raw = merged;
    }
    const address = (raw as any).__address || this.extractAddress(text, addrPat.re) || null;
    delete (raw as any).__address;
    return { engine, fields: raw, address, description: text };
  }

  // ---- AI-first request creation (classify the TYPE from free text) ----------
  /**
   * Function words, thrown away on BOTH sides: they are stripped from the
   * resident's sentence and from the catalogue's own names and synonyms.
   *
   * The second half is the part that had a hole in it. Catalogue keywords keep
   * every token of two letters or more, so the preposition in **Overgrown
   * Vegetation ON Council Land** was a keyword of that type, and a keyword taken
   * from a NAME is a strong hit. "There is something on the council land."
   * therefore returned that type, confidently, on the word "on". Found while
   * fixing the sentence next door, which did the same thing with "land".
   *
   * These are not the same class as GENERIC_TERMS, which still SCORE because a
   * "damaged" that agrees with the rest of the sentence is real evidence. A
   * preposition agrees with nothing. It is not evidence of anything and it does
   * not belong in the arithmetic at all, so it is dropped rather than demoted.
   *
   * Two-letter entries are chosen with care, because the catalogue does use real
   * two-letter words: "DA" is a synonym of Illegal Building Work. Nothing below
   * is a noun in any council's vocabulary.
   */
  private static readonly AI_STOP = new Set([
    'the', 'and', 'are', 'was', 'has', 'been', 'that', 'this', 'with', 'for', 'near', 'out', 'outside', 'there', 'have', 'from', 'not', 'but', 'you', 'our', 'your', 'their', 'about', 'please', 'would', 'like', 'can', 'could', 'some', 'any',
    'on', 'in', 'at', 'of', 'or', 'to', 'by', 'is', 'it', 'its', 'an', 'as', 'be', 'do', 'so', 'if', 'my', 'me', 'us', 'we', 'am',
    'his', 'him', 'she', 'they', 'them', 'were', 'will', 'when', 'what', 'which', 'who', 'how', 'why', 'than', 'then', 'also', 'just', 'very', 'into', 'onto', 'over', 'under', 'between',
  ]);
  /* Words that describe a FAULT rather than a THING ("broken", "damaged",
   * "missing"), and can therefore never on their own make a request type
   * eligible — the guard that stopped "broken streetlight" classifying as
   * **Bin - Repair or Replace**. The set, and the PLACE vocabulary that is its
   * mirror image, live in servicerequests/sr-vocab.ts, which both on-device
   * classifiers share and which explains both failures in full. */
  private static readonly AI_GENERIC = GENERIC_TERMS;
  // Light synonym expansion so everyday wording maps to a type's own keywords.
  private static readonly AI_EXPAND: Record<string, string[]> = {
    pavement: ['footpath', 'path'], sidewalk: ['footpath', 'path'], kerb: ['footpath'], footpath: ['footpath', 'path'],
    pothole: ['pothole', 'road', 'surface'], road: ['road', 'surface'], rubbish: ['waste'], trash: ['waste'], litter: ['dumping'],
    // A wheelie bin is a BIN, and that is the whole of what these two words
    // say. They used to offer "waste" as well, which sounds harmless and is
    // not: in this catalogue "Waste" is a synonym of Special Event Bins, the
    // bin-HIRE service, so "I need a new wheelie bin" argued for hiring bins
    // for a festival. An expansion should say what the resident's word means,
    // not list every neighbouring idea.
    garbage: ['bin'], wheelie: ['bin'], dumped: ['dumping'], dumping: ['dumping'],
    // "my bin was missed / skipped" → Missed Bin Collection (these words are unique
    // to that type, so they don't pull in the other bin/waste types).
    missed: ['missed'], skipped: ['missed'], unemptied: ['missed'],
    graffiti: ['graffiti', 'vandalism'], tree: ['tree', 'branch', 'prune'], branch: ['tree', 'branch'],
    streetlight: ['light', 'lighting'], noise: ['noise', 'loud'], music: ['noise', 'loud'],
    barking: ['dog', 'barking', 'noise'], barks: ['dog', 'barking', 'noise'], bark: ['dog', 'barking', 'noise'], dog: ['dog'],
    park: ['park', 'reserve'], playground: ['park', 'playground'], drain: ['stormwater', 'drain'], flooding: ['stormwater', 'flood'],
    // The irregular past tenses of the verbs a person uses when an animal has
    // hurt someone. `verbStems` handles "attacked" and "attacking" by rule; no
    // rule turns "bit" into "bite", and "bit" is the word most people write.
    bit: ['bite'], bitten: ['bite'], bites: ['bite'], mauled: ['mauled', 'attack'], savaged: ['savaged', 'attack'],
  };

  /**
   * THE MAP ABOVE IS THE ENGINE SAYING ONE WORD MEANS ANOTHER, and where the
   * word it means is a subject several types share, so is it.
   *
   * **"my wheelie bin has not been collected" came back as Bin - Repair or
   * Replace.** "Wheelie bin" is a synonym of the repair type, so "wheelie"
   * belonged to it alone and, being rare, was worth a great deal; the word
   * "collected", which is the whole of what the resident was reporting, lost to
   * it. Every sentence with "wheelie" in it went to the repair queue whatever it
   * said, and so did every sentence with "garbage".
   *
   * But a wheelie bin is not a kind of fault, it is a kind of BIN, which is
   * exactly what AI_EXPAND already says, mapping "wheelie" to "bin". And "bin" is
   * a word five types claim, so `sharedSubjectTerms()` demotes it: it says which
   * area of council business a request belongs to and nothing about what has gone
   * wrong. A word that means "bin" can say no more than "bin" can.
   *
   * The guard is `settingTerms()`'s guard, for the same reason: a word the
   * catalogue offers ON ITS OWN keeps its own identity. "Barking" also expands to
   * "dog", and the catalogue lists "Barking" as a synonym in its own right, so it
   * goes on naming the problem and "the dog next door barks all night" is still a
   * barking complaint. Nothing here names a type, and nothing has to be revisited
   * when the catalogue changes: a council whose catalogue has only one bin type
   * has no shared word "bin", and "wheelie" goes back to naming a problem.
   */
  private expansionSubjects(
    shared: ReadonlySet<string>, setting: ReadonlySet<string>, standalone: ReadonlySet<string>,
  ): Set<string> {
    const out = new Set<string>();
    for (const [word, expansions] of Object.entries(PortalService.AI_EXPAND)) {
      const key = stemKey(word);
      // Already spoken for: a word the catalogue shares, a word the catalogue
      // offers on its own, or a word that is already a PLACE. The last of those
      // is not merely redundant: a place and a subject rank differently, and
      // promoting "park" from one to the other would change answers this has
      // nothing to do with.
      if (shared.has(key) || setting.has(key) || standalone.has(key)) continue;
      // EVERY meaning it offers has to be a demoted one. "wheelie" offers only
      // "bin", which is shared, so it can say no more than "bin" says. "barks"
      // offers "barking", which names a problem, so it keeps its own identity
      // and "the dog next door barks all night" is still a barking complaint.
      if (expansions.length && expansions.every((e) => shared.has(stemKey(e)) || setting.has(stemKey(e)))) out.add(key);
    }
    return out;
  }
  private aiTokens(s: string): Set<string> {
    const out = new Set<string>();
    for (const t of (s || '').toLowerCase().match(/[a-z]{3,}/g) || []) {
      if (PortalService.AI_STOP.has(t)) continue;
      out.add(t);
      (PortalService.AI_EXPAND[t] || []).forEach((e) => out.add(e));
    }
    return out;
  }

  /**
   * Stem a phrase into a set of comparable tokens (2+ chars, stopwords removed,
   * crude singularisation), the same shape the staff intake engine uses, plus
   * the resident synonym expansion so everyday wording maps to type keywords.
   *
   * The expansion bookkeeping is the second half of the answer, and it exists
   * because of a misroute that could have killed somebody. **"a power line has
   * come down across the road and it is sparking" was classified as Roads
   * Maintenance-Pothole/Road surface repair.**
   *
   * AI_EXPAND maps "road" to `['road', 'surface']`, which is a reasonable thing
   * to say about a resident's vocabulary: somebody reporting a bad road usually
   * means its surface. But "road" is a PLACE word, demoted by the rule in
   * sr-vocab.ts precisely because it says where a request is and not what it is,
   * while "surface" is a word of the pothole type's own NAME. So the expansion
   * laundered a place word into a problem word: the sentence never contained
   * "surface", the resident never said anything about a road surface, and the one
   * word that put a live electrical hazard in a pothole queue was a word the
   * engine had written itself. The same laundering sent "I need a new wheelie
   * bin" to Special Event Bins, by way of "waste".
   *
   * The rule that follows is short: AN EXPANSION OF A DEMOTED WORD IS STILL
   * DEMOTED. A word that says only where the request is, or only which area of
   * council business it belongs to, cannot say more than that by being rewritten.
   * So the source words are kept here, and `srEchoes()` works out (once the
   * council's place and subject vocabularies are known) which tokens the
   * resident never wrote and no undemoted word vouched for.
   *
   * Writing the word yourself is untouched: "the road surface is crumbling" has
   * "surface" in it directly, so it is not an echo and the pothole type keeps
   * every sentence that is genuinely its own.
   */
  private srStems(s: string): { set: Set<string>; written: Set<string>; expanded: Map<string, Set<string>> } {
    const set = new Set<string>();
    const written = new Set<string>();                 // tokens the resident actually typed
    const expanded = new Map<string, Set<string>>();   // expansion -> the words that produced it
    for (const raw of String(s || '').toLowerCase().split(/[^a-z0-9]+/)) {
      if (raw.length < 2 || PortalService.AI_STOP.has(raw)) continue;
      set.add(raw); written.add(raw);
      if (raw.length > 3 && raw.endsWith('s')) { set.add(raw.slice(0, -1)); written.add(raw.slice(0, -1)); }
      // …and the verb forms. The plural "s" above was the whole of the stemming,
      // so "attacked" never reached the synonym "Attack" and "a dog attacked my
      // child" had no word in it that named the problem. See verbStems().
      for (const v of verbStems(raw)) { set.add(v); written.add(v); }
      for (const e of PortalService.AI_EXPAND[raw] || []) {
        set.add(e);
        if (!expanded.has(e)) expanded.set(e, new Set<string>());
        expanded.get(e)!.add(raw);
      }
    }
    return { set, written, expanded };
  }

  /** The tokens the resident never wrote, which only a DEMOTED word put there.
   *  See srStems(): an expansion of a place word or of a shared subject word
   *  cannot name a problem that its source could not name. */
  private srEchoes(
    stems: { written: Set<string>; expanded: Map<string, Set<string>> },
    setting: ReadonlySet<string>, shared: ReadonlySet<string>,
  ): Set<string> {
    const demoted = (w: string) => setting.has(stemKey(w)) || shared.has(stemKey(w));
    const out = new Set<string>();
    for (const [token, sources] of stems.expanded) {
      if (stems.written.has(token)) continue;
      if ([...sources].every(demoted)) out.add(token);
    }
    return out;
  }
  private srHasStem(set: Set<string>, word: string): boolean {
    const w = word.toLowerCase();
    if (w.length < 2 || PortalService.AI_STOP.has(w)) return false;
    if (set.has(w)) return true;
    if (w.length > 3 && w.endsWith('s') && set.has(w.slice(0, -1))) return true;
    return false;
  }
  /** Split a catalogue field into comparable keyword tokens. */
  private srKeywords(field: string): string[] {
    const out: string[] = [];
    for (const w of String(field || '').toLowerCase().split(/[^a-z0-9]+/)) {
      if (w.length < 2 || PortalService.AI_STOP.has(w)) continue;
      out.push(w);
    }
    return out;
  }

  /**
   * True natural-language understanding of the request: the configured language
   * model (Claude / OpenAI-compatible) reads the resident's plain words and picks
   * the single best lodgeable request type, pulls out the street address, and
   * judges priority/hazard — in one structured call. Returns null when no model is
   * configured or the call fails, so the caller falls back to the on-device engine.
   */
  private async llmUnderstand(council: string, text: string, types: any[]): Promise<{ typeId: string; address: string | null; priority?: string; isHazard?: boolean; cleanDescription?: string | null } | null> {
    // Present types by CODE (stable) with their synonyms + category for context.
    const list = types.map((t) => `- ${t.code} :: ${t.name}${t.category ? ` [${t.category}]` : ''}${t.synonyms ? ` (${t.synonyms})` : ''}`).join('\n');
    const sys = 'You are the intake assistant for an Australian local council. A resident describes an issue in their own words. Choose the single best request type CODE from the list that the resident wants to lodge, judging by MEANING (not just shared words) — e.g. "my bin wasn\'t collected" is a missed collection, not a broken bin; a street name like "Wattle Road" is a location, never a reason to pick a roads type. If nothing fits, use "NONE". Also pull out the street address if one is present (normalise it, e.g. "9 Poplar Avenue"), judge priority and whether it is a safety hazard, and rewrite the resident\'s description as ONE clear, polite, well-formed sentence for the council record — fix spelling/casing and make it read well, but DO NOT invent any detail they did not give. Reply ONLY with compact JSON: {"typeCode":"CODE or NONE","confidence":0-1,"address":"... or null","priority":"low|normal|high|urgent","isHazard":true|false,"cleanDescription":"the tidied one-sentence description"}.';
    const usr = `Resident's description: "${text}"\n\nRequest types (CODE :: name [category] (synonyms)):\n${list}`;
    const content = await this.sr.llmComplete(council, sys, usr, { maxTokens: 400 });
    if (!content) return null;
    try {
      const json = JSON.parse(String(content).replace(/```json|```/g, '').trim());
      const code = String(json?.typeCode || '').trim();
      if (!code || code.toUpperCase() === 'NONE') return null;
      const t = types.find((x) => String(x.code).toUpperCase() === code.toUpperCase());
      if (!t) return null;
      const address = json?.address && String(json.address).trim() && String(json.address).toLowerCase() !== 'null' ? String(json.address).trim() : null;
      const cleanDescription = json?.cleanDescription && String(json.cleanDescription).trim() ? String(json.cleanDescription).trim() : null;
      return { typeId: t.id, address, priority: json?.priority, isHazard: json?.isHazard, cleanDescription };
    } catch { return null; }
  }

  /**
   * The AI-first flow: the resident describes the issue in plain words and we
   * CREATE the request shape for them — classifying which lodgeable request TYPE
   * it is, extracting the street address, and pre-filling that type's intake
   * fields. The resident then reviews and submits (they can change anything). No
   * type is chosen up front — that's the whole point of the AI request.
   */
  /** A report read from the resident's photo (build 27). The resident must be
   *  signed in with the service requests module on; the reading itself holds
   *  nothing about anybody else. */
  async photoRead(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    if (!p?.customerId) throw new BadRequestException('Sign in to report a problem.');
    return this.sr.photoRead(council, dto, { publicOnly: true });
  }

  async aiCreateRequest(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    const text = String(dto?.text || '').trim();
    if (!text) throw new BadRequestException('Describe the issue first');
    const addrPat = await this.addressPatternFor(council);

    /*
     * The whole live service catalogue, lodgeable or not, split in two.
     *
     * `types` is unchanged: exactly what a resident may lodge, and the only set
     * the model is offered and the only set a request can be classified into.
     *
     * `counterTypes` is the rest, and it is read for one purpose only, in the
     * referral below: so the app can SAY that the thing the resident described is
     * taken another way, instead of quietly handing back whichever lodgeable type
     * happened to score next. A resident wrote "there are bees on the land at 2
     * Worth Street, Chullora" and received a confident **Overgrown Vegetation on
     * Council Land**, because Bees on Council Land was seeded not lodgeable
     * online and so was never in the running. Being silent about that is the
     * worst of the available answers: she had no way of telling that the one type
     * matching her words had been excluded before the scoring even began.
     */
    const catalogue = await this.tenant.query<SrClassifyType>(council,
      `SELECT t.id, t.code, t.name, t.synonyms, t.public_description AS descr,
              t.is_public AS "isPublic", t.is_possible_hazard AS "isPossibleHazard",
              t.category_id AS "categoryId", c.name AS category
         FROM property.sr_request_type t
         LEFT JOIN property.sr_category c ON c.id = t.category_id
        WHERE t.is_active AND t.kind = 'service'
        -- ORDERED, and it is not cosmetic. Two types can finish level (see the
        -- tie rule in §2b), and an unordered SELECT then let the row order the
        -- database happened to return decide which one a resident was offered.
        -- The same sentence could get a different answer on two installs of the
        -- same product, which is how "a dog attacked my child" was reported as
        -- Dead Animal Removal and reproduced as Dog Barking.
        ORDER BY t.sort_order, t.name`);
    const types = catalogue.filter((t) => t.isPublic);
    const counterTypes = catalogue.filter((t) => !t.isPublic);
    const typeById = new Map<string, SrClassifyType>(types.map((t) => [t.id, t]));

    let engine: 'llm' | 'heuristic' = 'heuristic';
    // `category` and `categoryId` are nullable because a request type is not
    // obliged to sit in a category, and the resident screen has to be able to
    // draw the review card without one rather than printing "null".
    let chosen: { typeId: string; typeName: string; category: string | null; categoryId: string | null } | null = null;
    let candidates: Array<{ typeId: string; typeName: string }> = [];
    let llmAddress: string | null = null;
    let llmClean: string | null = null;

    // ---- 1) TRUE NLU FIRST: if the council has connected a language model, let
    // it read the resident's words and decide the request type (by meaning) and
    // the address. This is the primary path — natural-language understanding.
    const understood = await this.llmUnderstand(council, text, types).catch(() => null);
    const understoodType = understood ? typeById.get(understood.typeId) : undefined;
    if (understood && understoodType) {
      const t = understoodType;
      engine = 'llm';
      chosen = { typeId: t.id, typeName: t.name, category: t.category, categoryId: t.categoryId };
      candidates = [{ typeId: t.id, typeName: t.name }];
      llmAddress = understood.address;
      llmClean = understood.cleanDescription || null;
    }

    // ---- 2) On-device engine: the fallback when no model is connected (or it was
    // unreachable). Stemmed, IDF-weighted match over the PUBLIC catalogue — a rare,
    // discriminating word (e.g. "graffiti") outweighs a common location word (e.g.
    // "park"); the street address is removed first so a street NAME can't sway it.
    const stems = this.srStems(this.stripAddressForClassify(text, addrPat.re));
    const textSet = stems.set;
    // The PLACE words of this council's catalogue: a seed lexicon of public-place
    // nouns plus every word the catalogue itself uses as a compound modifier
    // ("Park bin", "Bus stop", "Car park surface"). See sr-vocab.ts — a type
    // matched only on these is a VENUE match and yields to a PROBLEM match.
    //
    // Derived from the WHOLE service catalogue rather than the lodgeable half,
    // because a place is a place whoever takes the request, and the referral
    // below has to be able to tell a non-lodgeable type matched on its own noun
    // from one matched on nothing but a venue word.
    const setting = settingTerms(catalogue.flatMap((t) => [t.name, t.synonyms]));
    // The SUBJECT words of this council's catalogue: the nouns three or more
    // types claim as their own identity, which therefore say which area of
    // council business the request belongs to and nothing about what is wrong.
    // Counted over the WHOLE catalogue for the same reason the place words are:
    // "dog" is shared whether or not a resident may lodge each of the types
    // sharing it, and the referral below depends on reading both halves the
    // same way. See sr-vocab.ts, which is what stopped "a dog attacked my
    // child" being answered with Dead Animal Removal.
    const catalogueSubjects = sharedSubjectTerms(catalogue.map((t) => [t.name, t.synonyms]));
    // …plus the everyday words the resident's own vocabulary (AI_EXPAND) says
    // MEAN one of those subjects: "wheelie" and "garbage" are ways of saying
    // "bin", and can no more choose between the bin types than "bin" can. See
    // expansionSubjects().
    const standalone = standaloneTerms(catalogue.flatMap((t) => [t.name, t.synonyms]));
    const shared: ReadonlySet<string> = new Set<string>([
      ...catalogueSubjects, ...this.expansionSubjects(catalogueSubjects, setting, standalone),
    ]);
    // …and the tokens the resident never wrote, which only one of those demoted
    // words expanded into ("road" offering "surface"). See srEchoes().
    const echoes = this.srEchoes(stems, setting, shared);
    const scored = this.srRankTypes(types, textSet, setting, shared, echoes);
    const best = scored[0] || null;

    /*
     * ---- 2b) THE ONE THE RESIDENT IS NOT ALLOWED TO LODGE --------------------
     *
     * Her words are plainly about something, and the something is a type this
     * council takes another way. The only dishonest answer is to say nothing and
     * hand back the runner-up, which is what produced a bee swarm filed as
     * overgrown vegetation. So we rank the non-lodgeable half of the catalogue by
     * the same rule and, where it clearly wins, name it and say what to do next.
     *
     * WHEN IT FIRES is deliberately narrow, and the narrowness is the point: this
     * may add an answer where there was none, and it may replace an answer that
     * was only ever a venue guess, but it must never take away a lodgeable type
     * that genuinely names the resident's problem. Rank the whole catalogue as
     * one set and it would: "loud music from the premises next door" would go
     * from Noise Pollution - residential, which a resident may lodge, to Noise
     * Pollution - industry/commercial, which they may not, on the strength of the
     * word "music". Being turned away from a form you were entitled to use is a
     * worse defect than the one being fixed.
     *
     * The conditions live in `srReferralWins()`, which states each of the three
     * in full alongside the report that produced it. All three compare WORDS
     * across the two sets and never the weights: each set has its own IDF base,
     * so the numbers are not on the same scale and comparing them would be
     * arithmetic dressed as reasoning.
     *
     * THE RULE HAS NOT CHANGED since "a dog attacked my child" was answered with
     * Dead Animal Removal, and it is worth saying why, because the guard looked
     * like the culprit. It was reading the catalogue correctly: "dog" IS in Dog
     * Barking's name, so the lodgeable type genuinely had a problem word by the
     * only definition available to it. What was wrong was the definition. A word
     * that four types in the Animals category claim cannot name the problem.
     * It names the subject they all share, and once `sharedSubjectTerms()` says
     * so (see sr-vocab.ts), "a dog attacked my child" leaves every lodgeable type
     * with no problem evidence at all, and this guard fires on the condition it
     * has always had.
     */
    const counter = this.srRankTypes(counterTypes, textSet, setting, shared, echoes)[0] || null;
    /* Did the resident say a rule was BROKEN? Read off the words they actually
       wrote, never off an expansion, and handed to rule (d) below. */
    const offenceClaimed = saidOffence(stems.written);
    const notLodgeableOnline = !chosen && counter && this.srReferralWins(best, counter, offenceClaimed)
      ? {
        typeName: counter.typeName,
        category: counter.category,
        /*
         * One plain instruction, written here rather than read from the type.
         *
         * The obvious source was the type's own `customer_instructions` column,
         * and it is the wrong one: that field is the "what happens next" blurb a
         * council writes for a request it HAS accepted ("Council will assess your
         * request against its service standards and keep you updated on
         * progress"), which as an answer to "how do I report this?" is no answer
         * at all. Nothing in the catalogue models a council's off-line intake
         * path, so the honest thing is to say the one thing that is true of every
         * council: ring them, and a person will take it.
         *
         * TWO SENTENCES RATHER THAN ONE, because "a dog attacked my child" and
         * "the shop next door is being used unlawfully" do not deserve the same
         * answer. A dog attack is a Companion Animals Act matter a ranger
         * attends, and telling that resident to phone in the same unhurried
         * words as a planning complaint would be its own kind of misroute. The
         * urgency is read off the council's own `is_possible_hazard` flag rather
         * than a list of type codes kept here, so a council that flags a new
         * type as hazardous gets the urgent wording without anyone editing this
         * file. It is still one instruction and it still says what to do next.
         */
        instructions: counter.isPossibleHazard
          ? 'Please phone the council straight away so an officer can respond, and call 000 first if anyone is in immediate danger.'
          : 'Please phone the council and a customer service officer will take the details.',
        /* Filled in below when the council has named who DOES look after this. */
        authorities: [] as any[],
      }
      : null;

    /*
     * ---- 2b-ii) WHO DOES LOOK AFTER IT, WHEN THE COUNCIL HAS SAID ------------
     *
     * The instruction above is the honest answer when the council has told this
     * system nothing: ring us, a person will take it. It is also the weakest
     * possible answer, because for a water main or a streetlight on a highway
     * the council's officer is going to say "that is Sydney Water, here is their
     * number" — and the resident could have had that thirty seconds ago without
     * joining a queue.
     *
     * So when the council has pointed this request type at an authority, the
     * authority goes in the answer and the instruction changes to match. Note
     * what this does NOT do: it does not decide anything. The council made the
     * statement "a water main leak here is Sydney Water" when it mapped the
     * type, and this hands that statement to the resident. Where a type has
     * several authorities with a condition each — the council's on a local road,
     * Transport for NSW's on a State road — all of them come back WITH the
     * condition, and the resident picks, which is exactly what the customer
     * service officer would ask them on the phone and is honest about the fact
     * that this system cannot tell from a sentence.
     *
     * `is_public` is irrelevant here on purpose: this path has already decided
     * the resident described something the council does not take online, and
     * whether the council also chose to SHOW that type in the browse list is a
     * separate decision about the catalogue. A council that mapped the authority
     * but has not opted the type into the list still gets the right answer from
     * the AI, because the mapping is the knowledge and the list is presentation.
     */
    if (notLodgeableOnline && counter?.typeId) {
      const authorities = await this.referrals.residentAuthoritiesForType(council, counter.typeId);
      if (authorities.length) {
        notLodgeableOnline.authorities = authorities;
        const one = authorities.length === 1 ? authorities[0] : null;
        /* THE 000 SENTENCE SURVIVES THE REWRITE, and it is worth saying why it
         * is bolted on here rather than written into each of the four strings.
         *
         * The first version of this read the hazard flag only on the
         * single-authority branch, which meant a HAZARD type with three
         * authorities — the live power line, which has exactly three, one per
         * electricity distributor — lost "call 000 first" at the moment the
         * feature made the answer better. Two suites caught it, which is what
         * they are for, and the lesson is the one this file keeps relearning:
         * the urgent half of a sentence must not be a property of whichever
         * branch happened to be written first.
         *
         * Every wording below also says "phone". A resident reading "Ausgrid
         * looks after this" and nothing else has been told whose problem it is
         * and not what to DO, and the whole point of this path is that being
         * named at is not an answer. */
        const danger = counter.isPossibleHazard ? ' Call 000 first if anyone is in immediate danger.' : '';
        notLodgeableOnline.instructions = (one
          ? `${one.name} looks after this rather than the council, so please phone them on the number below rather than us.`
          : 'Another authority looks after this rather than the council, and which one depends on where it is. '
            + 'Each is below with what it covers and the number to phone.') + danger;
      }
    }

    /*
     * ---- 2c) A SENTENCE WITH NO SUBJECT IN IT IS NOT AN ANSWER ---------------
     *
     * The on-device pick, unless the referral above has just said that the type
     * the resident actually described is one this council takes another way, or
     * unless the pick was made on nothing but a PLACE word.
     *
     * **"something wrong in my street" came back as Street Lighting Fault**,
     * confidently, and the whole of the match was the word "street": it is in
     * that type's name, so it made the type eligible and was the only thing that
     * did. The resident named no subject and no problem. This is the same failure
     * as "Something is not right near my place." reaching Public Place Bin, one
     * word class along: that one was fixed by moving "place" into GENERIC_TERMS,
     * which is not available here, because "street" genuinely IS a place word and
     * a place word is meant to make its own type eligible ("the bus shelter roof
     * is leaking" must still work).
     *
     * So it is fixed where it belongs, at the point of ANSWERING rather than of
     * scoring: a type may be ranked on a place word, and may be offered as a
     * candidate on one, but it cannot be the confident answer. §1e of
     * db/nlutest.js is the contract this satisfies: the app can tell "we think
     * this is a footpath job" from "we could not work this out, please choose",
     * and the resident is asked instead of guessed at. See `namedSomething`.
     */
    if (!chosen && !notLodgeableOnline && best && best.namedSomething) {
      chosen = { typeId: best.typeId, typeName: best.typeName, category: best.category, categoryId: best.categoryId };
    }
    // Show the on-device runners-up as alternative suggestions (dedup the pick).
    // Offered even alongside a referral: a resident who reads it and decides the
    // venue type is what they meant after all can still choose it.
    for (const s of scored.slice(0, 4)) if (!candidates.some((c) => c.typeId === s.typeId)) candidates.push({ typeId: s.typeId, typeName: s.typeName });

    /*
     * Address: match the resident's words to the real street/property register so
     * we fill the FULL correct address and offer alternatives to pick from.
     *
     * A REGISTERED PROPERTY IS ONLY AN ANSWER IF IT IS THE ONE SHE MEANT. This
     * used to take the first register match carrying any house number at all, on
     * the argument that a real, complete address beats raw text. It does, right
     * up until the number the resident typed is not in the register, and then the
     * "complete address" is a different house. "Big pothole at 49 kentucky" was
     * answered with "47 Kentucky St, Armidale", and the report, its map pin and
     * its polished description all quietly moved to number 47. The household at
     * 47 had a pothole filed against their frontage and the resident had no way
     * of seeing that a number had been changed. Failing to fill the address in is
     * a nuisance; filling in somebody else's is a fault in the record.
     *
     * So the number decides. Where the resident gave one, only a register
     * property carrying THAT number may stand in for what she wrote. Otherwise
     * her number is kept and the register is used for what it can honestly
     * supply: the street's proper name and suburb, giving "49 Kentucky St,
     * Armidale": her house, spelled the register's way. The real properties on
     * the street stay in `addressCandidates`, which is the "did you mean" list
     * the app already draws, so a resident who mistyped can fix it in one tap.
     */
    const registerAddresses = await this.addressMatches(council, text).catch(() => [] as string[]);
    const typedNumber = this.typedHouseNumber(text);
    const registerProperty = typedNumber
      ? registerAddresses.find((a) => this.addressHouseNumber(a) === typedNumber) || null
      : null;   // no number given (or only a Lot/DP): naming a house would invent one
    // The matched STREET, which the register lists without a house number.
    const registerStreet = registerAddresses.find((a) => !this.addressHouseNumber(a)) || null;
    // Her number on the register's street, when no property at that number exists.
    const numberOnStreet = typedNumber && registerStreet ? `${typedNumber} ${registerStreet}` : null;
    const typed = this.extractAddress(text, addrPat.re);
    const address = llmAddress || registerProperty || numberOnStreet || typed || registerStreet || null;
    // Suggestions the resident can tap: the register matches, plus their own typed
    // address if it isn't already covered.
    const addressCandidates: string[] = [];
    const seenAddr = new Set<string>();
    for (const a of [...(llmAddress ? [llmAddress] : []), ...registerAddresses, ...(typed ? [typed] : [])]) {
      const k = a.trim().toLowerCase();
      if (a.trim() && !seenAddr.has(k)) { seenAddr.add(k); addressCandidates.push(a.trim()); }
    }

    // ---- 3) Field pre-fill for the chosen type: the model extracts values when
    // connected, otherwise the on-device heuristic.
    let fields: Record<string, any> = {};
    if (chosen) {
      const intakeFields = await this.serviceRequestTypeFields(council, chosen.typeId);
      fields = this.heuristicExtract(text, intakeFields, addrPat.re);
      const llm = await this.llmExtract(council, text, intakeFields).catch(() => null);
      if (llm) {
        engine = 'llm';
        for (const f of intakeFields as any[]) {
          const v = (llm as any)[f.fieldKey];
          if (v === undefined || v === null || String(v).trim() === '') continue;
          if (f.fieldType === 'select') { const m = f.options.find((o: string) => o.toLowerCase() === String(v).toLowerCase()); if (m) fields[f.fieldKey] = m; }
          else fields[f.fieldKey] = v;
        }
      }
    }

    // A tidied, elegant version of the resident's description for the record —
    // the model's rewrite when connected, else a conservative on-device clean-up
    // (sentence case, punctuation, full address). The raw text is kept too.
    const description = (llmClean && llmClean.trim()) ? llmClean.trim() : this.polishDescription(text, address, addrPat.words);

    return {
      engine,
      build: APP_BUILD,
      description,
      descriptionOriginal: text,
      typeId: chosen?.typeId || null,
      typeName: chosen?.typeName || null,
      category: chosen?.category || null,
      categoryId: chosen?.categoryId || null,
      confident: !!chosen,
      // Present only when the best reading of the resident's words is a request
      // this council does not take online. See §2b: the app names the service and
      // repeats the council's own instructions rather than silently substituting
      // a type that happens to be lodgeable.
      notLodgeableOnline,
      candidates: candidates.slice(0, 4),
      address,
      addressCandidates: addressCandidates.slice(0, 6),
      locationKind: address ? 'address' : null,
      fields,
    };
  }

  /**
   * Rank one set of request types against the resident's words, by the rule
   * stated in full in servicerequests/sr-vocab.ts.
   *
   * Lifted out of `aiCreateRequest` unchanged so it can be run twice over two
   * disjoint sets: the types a resident may lodge, and the types they may not.
   * Each call computes its OWN document frequencies over the set it was given,
   * which is why only the presence of a problem word, and never the weight of
   * one, is ever compared between two results (see §2b).
   *
   * @param setting the council's place vocabulary, so a type matched only on a
   *   venue word can be told apart from one matched on its own problem noun.
   * @param shared the council's subject vocabulary, the nouns several types
   *   share, so a type matched only on "dog" can be told apart from one matched
   *   on the word that says what the dog did.
   * @param echoes the tokens the resident never wrote, which reached the text
   *   only by expanding a demoted word ("road" offering "surface"). They score,
   *   and they cannot name the problem. See srStems() and srEchoes().
   */
  private srRankTypes(
    types: SrClassifyType[], textSet: Set<string>,
    setting: ReadonlySet<string>, shared: ReadonlySet<string>, echoes: ReadonlySet<string>,
  ): SrScoredType[] {
    const df = new Map<string, number>();
    const typeKw = types.map((t) => {
      // `strong` marks a name/synonym hit. The chosen type MUST have at least one
      // strong hit — this is what stops prose contamination: e.g. "pothole" never
      // appears in Abandoned Vehicles' name or synonyms, so even though the word
      // "road" (which "pothole" expands to) sits in AV's DESCRIPTION, AV has no
      // strong hit and can never be chosen for a pothole report. The description is
      // still scored, but only weakly and only as a tie-nudge among types that
      // already have a strong hit.
      const kw = new Map<string, number>();  // term -> best field weight (syn 3 > name 2 > descr/category 1)
      const nameStrong = new Set<string>();   // terms the NAME vouches for on their own
      const put = (field: string | null, w: number, isStrong: boolean) => {
        // A generic fault word ("broken", "damaged", "missing") never becomes a
        // strong term, whichever field it arrived in — see AI_GENERIC above for
        // why one adjective in one type's synonym list was enough to send
        // "broken streetlight" to Bin - Repair or Replace. It still scores.
        for (const term of this.srKeywords(field || '')) { if ((kw.get(term) || 0) < w) kw.set(term, w); if (isStrong && !PortalService.AI_GENERIC.has(term)) nameStrong.add(term); }
      };
      put(t.descr, 1, false); put(t.category, 1, false); put(t.name, 2, true);
      // The synonyms score exactly as before (weight 3), but they vouch for a
      // word only as complete PHRASES: "Dead dog" no longer hands the word
      // "dog" to Dead Animal Removal, which is what routed "a dog attacked my
      // child" to a dead-animal collection. See identityPhrases() in sr-vocab.ts.
      put(t.synonyms, 3, false);
      const phrases = identityPhrases(t.synonyms, PortalService.AI_STOP);
      for (const term of kw.keys()) df.set(term, (df.get(term) || 0) + 1);
      return { t, kw, nameStrong, phrases };
    });
    const N = Math.max(1, types.length);
    const idf = (term: string) => Math.log(1 + N / (df.get(term) || 1));
    return typeKw.map(({ t, kw, nameStrong, phrases }) => {
      let score = 0; let problem = 0; let subject = 0; let hasStrong = false;
      const problemTerms: string[] = []; const subjectTerms: string[] = [];
      // A synonym phrase vouches for its words only when the resident used all
      // of them. A single-word synonym is the trivial case and behaves exactly
      // as it always has.
      const strong = new Set<string>(nameStrong);
      const matchedPhrases = phrases.filter((p) => p.requires.every((w) => this.srHasStem(textSet, w)));
      for (const phrase of matchedPhrases) for (const w of phrase.grants) strong.add(w);
      // Highest-weighted variant of a word first, so the stem de-duplication
      // below keeps the strongest evidence for each idea.
      const terms = [...kw.entries()].sort((a, b) => b[1] - a[1]);
      const counted = new Set<string>();
      for (const [term, w] of terms) {
        if (!this.srHasStem(textSet, term)) continue;
        // One concept, one score. "Park" the synonym and "Parks & Reserves" the
        // category are the same word said twice, and used to be worth 4 to a
        // sentence that contained "park" once.
        const key = stemKey(term);
        if (counted.has(key)) continue;
        counted.add(key);
        const w8 = w * idf(term);
        score += w8;
        if (!strong.has(term)) continue;
        hasStrong = true;
        // …and the word that qualified it: does it name the PROBLEM, or only
        // the PLACE it is at, or only the SUBJECT several types share?
        // "graffiti on the skate park wall" is a graffiti job that happens to
        // be in a park, and "a dog attacked my child" is not a barking
        // complaint on the strength of the word "dog".
        //
        // A token the resident never wrote, which only exists because a DEMOTED
        // word expanded into it, cannot name the problem either: that is how a
        // fallen power line "across the road" became a road-surface repair. See
        // srStems() and srEchoes().
        if (shared.has(key)) { subject += w8; subjectTerms.push(key); }
        else if (!setting.has(key) && !echoes.has(term)) { problem += w8; problemTerms.push(key); }
      }
      /*
       * A PHRASE THE RESIDENT WROTE IN FULL IS ITSELF THE PROBLEM SHE NAMED.
       *
       * The loop above reads a phrase one word at a time, which is right for
       * scoring and wrong for meaning. "Dangerous dog" is a synonym of Dog Attack
       * / Menacing; its "dangerous" is stripped as a generic fault word and its
       * "dog" is demoted as a subject four types share, so a resident who wrote
       * both words left that type with no problem evidence at all and the sentence
       * went to Dog Barking, a dog attack in a barking-complaint queue. The same
       * emptying makes "New bin" indistinguishable from "Bin stolen".
       *
       * So a fully-matched phrase of two or more words, whose surviving words are
       * all demoted and which had a generic word taken out of it, counts once, at
       * synonym weight and at the rarity of its rarest word. The generic word is
       * what is naming the problem there, and inside a phrase the resident wrote
       * whole it is entitled to: "dangerous dog" is not a kind of dog.
       *
       * Narrow on purpose. It adds nothing to a phrase that already has a problem
       * word of its own ("Dog attack", "Missed bin"), and nothing to a phrase that
       * lost no generic word ("Dumped rubbish", both of whose words are shared).
       * That one really is only telling us the subject area.
       */
      for (const phrase of matchedPhrases) {
        if (phrase.requires.length < 2 || !phrase.generic.length) continue;
        if (phrase.grants.some((w) => !shared.has(stemKey(w)) && !setting.has(stemKey(w)))) continue;
        const w8 = 3 * Math.max(...phrase.requires.map((w) => idf(w)));
        problem += w8; problemTerms.push(phrase.requires.join(' '));
        hasStrong = true;
      }
      /*
       * DID SHE NAME ANYTHING AT ALL? "something wrong in my street" came back as
       * Street Lighting Fault, confidently, and the whole match was the word
       * "street", which is in that type's name and is a PLACE word, so it scored
       * and made the type eligible while naming nothing. A place word says where
       * to go and never what to do, so a type matched on nothing else is not an
       * answer; §2c hands the sentence back and asks. A resident who named a
       * subject ("my bin is broken") or wrote out a whole phrase the catalogue
       * lists ("the park toilet is filthy") has named something, and still gets
       * an answer.
       */
      const namedSomething = problem > 0 || subject > 0 || matchedPhrases.some((p) => p.requires.length >= 2);
      return {
        typeId: t.id, typeName: t.name, category: t.category, categoryId: t.categoryId,
        isPossibleHazard: t.isPossibleHazard, score, problem, subject, hasStrong,
        problemTerms, subjectTerms, namedSomething,
      };
    }).filter((s) => s.score > 0 && s.hasStrong)
      // THE PROBLEM OUTRANKS THE SUBJECT OUTRANKS THE PLACE: rank on the weight
      // of the words that name what is WRONG; where that is equal, on the words
      // that name what the request is ABOUT; and only where both are equal
      // (including where both are nil) on the total score. A place word therefore
      // locates the request but never argues for a KIND of request, so "graffiti
      // in the car park" cannot be a carpark job on the strength of "car" and
      // "park", and "there is a dog in the reserve" is about a dog rather than
      // about a reserve.
      //
      // It yields rather than disqualifies: a place word still scores and still
      // makes its type eligible, so a resident who names only a place ("the bus
      // shelter roof is leaking") still gets the type that is genuinely about
      // that place — nothing outranks it. See sr-vocab.ts for the full rule.
      .sort((a, b) => b.problem - a.problem || b.subject - a.subject || b.score - a.score);
  }

  /**
   * IS THE HONEST ANSWER THE ONE THE RESIDENT MAY NOT LODGE? All the referral
   * reasoning, in one place, because each of its three rules exists for a report
   * and none of them should be rediscovered from the call site.
   *
   * Only WORDS are ever compared between the two rankings, never weights: each
   * ranking computes its own document frequencies over its own half of the
   * catalogue, so the two `problem` totals are not on the same scale and
   * comparing them would be arithmetic dressed as reasoning.
   */
  private srReferralWins(best: SrScoredType | null, counter: SrScoredType | null, offence = false): boolean {
    if (!counter) return false;

    /* (a) THE ORIGINAL RULE, unchanged. The non-lodgeable type is matched on a
     * word naming the problem and no lodgeable type is, either because there is
     * none at all (a bee swarm, before Bees on Council Land was made lodgeable)
     * or because the only one got in on a venue word. */
    if (counter.problem > 0 && (!best || best.problem <= 0)) return true;

    /* (b) EVIDENCE THE LODGEABLE TYPE HAS NO WORD FOR. **"someone dumped
     * asbestos" was classified as Illegal Dumping.** Rule (a) could not fire:
     * "dumped" stems to "dumping", which is Illegal Dumping's own problem word,
     * so a lodgeable type genuinely had one and the asbestos referral was
     * suppressed by the very word that made the sentence dangerous.
     *
     * The resident named a hazardous material. Illegal Dumping has no word for
     * "asbestos" anywhere in its name or synonyms: it cannot account for what
     * she said, it can only account for the rest of the sentence. So where a type
     * the council has flagged as a possible hazard is matched on a problem word
     * that the best lodgeable type does not share, the referral is the honest
     * answer, and the cost of being wrong is asymmetric: a needless phone call
     * against a hazardous-material report worked as a rubbish collection.
     *
     * It is limited to hazard-flagged types for the reason rule (a) is narrow,
     * and the test above is the same one: "loud music from the premises next
     * door" must stay with residential noise, and does: the industrial noise
     * type is not flagged a hazard, and every word it matched the residential one
     * matches too. The lodgeable type also stays in `candidates`, so a resident
     * who reads the referral and disagrees can still choose it. */
    if (counter.isPossibleHazard && counter.problem > 0 && best) {
      const accountedFor = new Set(best.problemTerms);
      if (counter.problemTerms.some((w) => !accountedFor.has(w))) return true;
    }

    /* (c) THE SAFE READING OF A SENTENCE THAT NAMES ONLY ITS SUBJECT. **"a dog
     * went for my child" was classified as Dog Barking.** Nothing in it reaches
     * any type's problem vocabulary (the catalogue has no word for "went for"),
     * so the whole match, on both sides, was "dog", which four types share. Dog
     * Attack / Menacing and Dog Barking finished exactly level at nil, and the
     * total score picked the barking queue for a child being attacked.
     *
     * When no lodgeable type has named a problem, §2c was not going to give a
     * confident answer anyway, so this rule never takes one away: it replaces "we
     * could not work this out" with "here is the serious reading of it, and here
     * is how to reach somebody". It fires only where the council's own hazard
     * flag separates the two readings and both are arguing about the SAME
     * subject, so an ambiguous dog sentence reaches the ranger and an ambiguous
     * bin sentence is untouched. The ordinary readings stay in `candidates`. */
    if (counter.isPossibleHazard && !best?.isPossibleHazard && (!best || best.problem <= 0) && counter.problem <= 0) {
      const sameSubject = new Set(best ? best.subjectTerms : []);
      if (counter.subjectTerms.some((w) => sameSubject.has(w))) return true;
    }

    /* (d) THE RESIDENT SAID A RULE WAS BROKEN. **"illegal tree removal" was
     * answered, confidently, with Tree Maintenance / Pruning**, and so were
     * "unauthorised tree removal", "the street trees have been vandalised",
     * "vandalism to a council tree", "my neighbour poisoned a council tree" and
     * Illegal Tree Removal/Vandalism's own name. This council treats felling a
     * tree without consent as an OFFENCE and hears it at the counter. Every one
     * of those residents was filed into the pruning queue with nothing said.
     *
     * None of (a), (b) or (c) could fire. (a) needs no lodgeable type to have a
     * problem word, and Tree Maintenance genuinely holds "tree". (b) and (c) both
     * turn on the council's `is_possible_hazard` flag, and an offence never
     * carries one, because nobody is in danger from a tree that has already been
     * felled — which made the referral reachable in practice only by the
     * counter-only matters that happen to be physically dangerous.
     *
     * TWO EARLIER ATTEMPTS AT THIS RULE COMPARED WHAT EACH READING COULD ACCOUNT
     * FOR, and both were reverted, because each one independently sent **"there
     * is flooding in my street"** to no type at all instead of to Blocked Drain
     * or Stormwater Pit. That is the failure the guard above this block exists to
     * prevent, in its own words: being turned away from a form you are entitled
     * to use is worse than the defect being fixed. The reason an accounting rule
     * cannot tell the two cases apart is that BOTH are a counter-only type and a
     * lodgeable type arguing about one subject — Stormwater Run-Off really does
     * own the word "flooding" that Blocked Drain has no synonym for, so any "who
     * accounts for more of the sentence" test fires on the flooding sentence too.
     *
     * What separates them is not arithmetic. It is what the resident ASSERTED.
     * "Illegal tree removal" says somebody did something they were not allowed to
     * do. "There is flooding in my street" says water is somewhere. A council
     * hears the first at a counter because it can end in a penalty notice and
     * because who reported it is part of the evidence; it hears the second as a
     * job. So this rule reads the sentence for that assertion and for nothing
     * else, against a small vocabulary about legality alone (OFFENCE_TERMS in
     * sr-vocab.ts, where the word class is argued out in full).
     *
     * THREE CONDITIONS, and each one is load-bearing:
     *
     *   the resident used an offence word IN THEIR OWN WRITING. Not an
     *   expansion: an offence is a claim a person makes and no rewrite of ours
     *   gets to make it for them.
     *
     *   the counter type and the best lodgeable type are arguing about the SAME
     *   THING, sharing at least one matched word. This is what keeps "illegal
     *   dumping" on Illegal Dumping, which a resident MAY lodge: the offence word
     *   is there, but no counter-only type shares "dumping", so nothing fires.
     *   Same for illegal parking.
     *
     *   the counter type named a PROBLEM of its own, and the thing it shares with
     *   the lodgeable type is not merely the offence word. Both halves of that
     *   were found by the suite rather than by reasoning, and the report is worth
     *   keeping: **"there is illegal parking outside my driveway" came back with
     *   no type at all** on the first version of this rule. "Illegal" appears in
     *   five types' names, so the matcher demotes it to a subject word every one
     *   of them shares — which meant Illegal Building Work, matched on nothing
     *   whatsoever except that shared word, counted as a reading of the sentence
     *   and as sharing a subject with Illegal Parking, which a resident MAY
     *   lodge. An offence word cannot be the evidence AND the thing the evidence
     *   is about. So the counter type has to have earned a problem word, and the
     *   overlap has to be a word that says what the matter is.
     *
     * The ordinary readings stay in `candidates`, so a resident who reads the
     * referral and disagrees can still choose the maintenance job. And the
     * controls hold: "fallen tree branch", "the tree needs pruning" and "a limb
     * came down in the storm" contain no offence word at all, so this rule is
     * silent on every ordinary tree job. */
    if (offence && best && counter.problem > 0) {
      const lodgeable = new Set([...best.problemTerms, ...best.subjectTerms]);
      const shared = [...counter.problemTerms, ...counter.subjectTerms]
        .filter((w) => lodgeable.has(w) && !OFFENCE_TERMS.has(stemKey(w)));
      if (shared.length > 0) return true;
    }
    return false;
  }

  /** Confirm a request belongs to the signed-in resident (or throw). Fetches the
   *  single row by id (indexed) rather than scanning the resident's whole list —
   *  O(1) regardless of how many requests they have. */
  /**
   * The one row this principal is allowed to see, or nothing.
   *
   * `kind` keeps the two catalogues apart at the choke point rather than at each
   * call site: an ordinary resident asking for a councillor request by id gets
   * the same "not on your account" answer as for someone else's request, and a
   * councillor endpoint can never accidentally return a resident service
   * request. The customer scope is unchanged and still does the real work.
   */
  private async ownRequestRow(council: string, p: PortalPrincipal, id: string, kind: 'service' | 'councillor' = 'service') {
    const row = (await this.sr.list(council, { customerId: p.customerId, id, deidentifyForeign: true, limit: 1, kind }))[0];
    if (!row) throw new NotFoundException('That request is not on your account');
    return row;
  }

  /**
   * A single one of the resident's own requests, shaped for the resident. We do
   * NOT return the staff view (`sr.getRequest`) — that carries internal comments
   * and officer names. Instead we return the public facts, the reported photo,
   * the public intake answers, and a HISTORY timeline that merges status changes
   * with customer-visible comments — a staff reply shows as the council's own
   * name, the resident's own comment under their name.
   */
  async serviceRequest(council: string, p: PortalPrincipal, id: string, kind: 'service' | 'councillor' = 'service') {
    // Belongs to whichever module the caller is in: the same method serves
    // the resident wizard and the elected member's own channel.
    await this.assertModuleEnabled(council, kind === 'councillor' ? 'councillor_requests' : 'service_requests',
      kind === 'councillor' ? 'Councillor requests' : 'Service requests');
    const row = await this.ownRequestRow(council, p, id, kind);
    // The council signing the timeline is THIS tenant, read from its own row.
    // See councilName(): it was a hardcoded 'Digital City Council' and it signed
    // every council entry here, on both request kinds and on the corroborated
    // branch below.
    const COUNCIL = await this.councilName(council);

    // PRIVACY BOUNDARY. If this is a request the resident only CORROBORATED
    // (someone else's report they added a "me too" to), the row is already
    // de-identified to public incident facts. We must NOT re-hydrate the original
    // reporter's photo, intake answers or comment thread by id — that would leak
    // another resident's content. Return only the public facts plus a
    // council-attributed status timeline (no reporter attribution, no comments).
    if (row.alsoReported) {
      const fhist = await this.tenant.query<any>(council,
        `SELECT ts.name AS status, h.from_status_id AS "fromId", h.changed_at AS at
           FROM property.sr_status_history h
           LEFT JOIN property.sr_status ts ON ts.id=h.to_status_id
          WHERE h.request_id=$1 AND h.to_status_id IS NOT NULL
            AND (h.from_status_id IS NULL OR h.from_status_id <> h.to_status_id)
          ORDER BY h.changed_at`, [id]);
      const timeline = fhist.map((h: any, i: number) => ({
        kind: 'status' as const, at: h.at, author: COUNCIL, authorKind: 'council' as const,
        body: (i === 0 || !h.fromId) ? 'Report received by council' : `Status changed to ${h.status}`,
        image: null as string | null,
      }));
      // No photo by EITHER route. `photoUrl` is the new way to reach the picture
      // and it is withheld here for exactly the same reason the inlined one
      // always was: it is the other household's photograph. The endpoint behind
      // it refuses a corroborated request too, so this is a closed door and not
      // merely an unadvertised one.
      /* A corroborated request is somebody ELSE's report. The photographs are
         theirs and are withheld, so the new count and link list are zero and
         empty here for exactly the same reason `photoUrl` has always been null:
         a field that looked merely unset would be the obvious place for the next
         change to leak five of them instead of one. */
      return { ...this.residentRequestRow(row), photo: null, hasPhoto: false, photoUrl: null, photoCount: 0, photoUrls: [], intake: [], timeline, canComment: false, canRate: false, corroborated: true };
    }

    /*
     * The reported photo.
     *
     * It used to be inlined here as a base64 data URL at full stored size. That
     * is one row, so it never looked as alarming as the list did — but it is the
     * same fault: a 4 MB photo becomes about 5.4 MB of JSON, built in the API's
     * memory and pushed down a phone connection, to draw one picture on one
     * screen. Base64 costs a third again on top of the bytes, and none of it can
     * be cached, ranged, or abandoned when the resident scrolls past.
     *
     * So the detail now carries the same short-lived signed link the list does.
     * It needs no Authorization header (an <Image> cannot send one), the browser
     * fetches it as an image — with its own caching and its own progress — and
     * the response goes back to being a few kilobytes of text.
     *
     * Only the EXISTENCE of a photo is read here; the bytes are never touched by
     * this request at all.
     */
    /* COUNTED, not just tested, because a report can now carry up to five.
       Counting is the same single cheap query — the bytes are still never
       touched — and it is what lets the detail hand back a link per photograph
       instead of the app having to probe for a second one. */
    const photoCount = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.sr_attachment
        WHERE request_id=$1 AND is_public=true AND comment_id IS NULL AND content_type LIKE 'image/%'`,
      [id]))[0]?.n || 0);
    const hasPhoto = photoCount > 0;
    /* One signed link per photograph, each naming its index.
       The ticket is unchanged and still says only "this customer may see this
       request's photographs": the index chooses WHICH, and every one of them
       belongs to the request the resident has already been proven to own. A
       ticket per index would be five HMACs to buy nothing. */
    const photoUrls = Array.from({ length: photoCount }, (_, i) => this.photoUrl(council, p, id, kind, i));
    const photoUrl = photoUrls[0] ?? null;

    /* Public intake answers (label + value), for the "Closest address / Size of
       pothole / …" block, AND the raw answers keyed by fieldKey, which the
       edit-a-draft form needs so a re-save does not drop an answer it did not
       show (the draft-preservation rule).
       BOTH ARE NOW CUT TO THE SAME KEY SET. The raw blob used to be returned
       whole, argued as "it's the resident's OWN request, so this is safe", and
       that argument does not survive the line twelve below it: the labelled list
       deliberately skips a field the council cleared "Ask in public app" on, and
       the raw blob then handed back the ANSWER to that same field. For a
       question a council wrote for an inspector and an officer later filled in,
       the resident got the value with the label withheld.
       The draft form only ever redraws fields the app is given, so restricting
       the blob to those costs it nothing and keeps a re-save from echoing back a
       staff answer to a question the resident never saw. */
    const intake: { label: string; value: string }[] = [];
    let intakeData: Record<string, any> = {};
    if (row.typeId) {
      const rawIntake: Record<string, any> = (await this.tenant.query<any>(council, `SELECT intake_data AS d FROM property.service_request WHERE id=$1`, [id]))[0]?.d || {};
      const fields = await this.sr.typeFields(council, row.typeId);
      intakeData = PortalService.withoutHidden(rawIntake,
        (fields as any[]).filter((f) => !f.showPublic && !f.isRequired).map((f) => String(f.fieldKey)));
      for (const f of fields as any[]) {
        // A required field is asked in the app even when it is not marked
        // public (see typeFieldsFor), so the resident's own answer to it has to
        // be shown back to them — otherwise they answer a question and then
        // cannot see what they said.
        if (!f.showPublic && !f.isRequired) continue;
        const v = intakeData[f.fieldKey];
        if (v === undefined || v === null || String(v).trim() === '') continue;
        intake.push({ label: f.label, value: Array.isArray(v) ? v.join(', ') : String(v) });
      }
    }

    // Status changes → timeline entries. The opening entry reads "Request
    // submitted" and is attributed to the resident; later changes to the council.
    // Only genuine status TRANSITIONS reach the resident. No-op rows (from = to)
    // are internal annotations — assign-to-me, SLA adjustments, reallocations —
    // and must not surface. The internal `note` is never rendered to the resident
    // (it may hold operational detail); customer-facing updates come through the
    // public comment channel below.
    const hist = await this.tenant.query<any>(council,
      `SELECT ts.name AS status, h.from_status_id AS "fromId", h.changed_at AS at
         FROM property.sr_status_history h
         LEFT JOIN property.sr_status ts ON ts.id=h.to_status_id
        WHERE h.request_id=$1 AND h.to_status_id IS NOT NULL
          AND (h.from_status_id IS NULL OR h.from_status_id <> h.to_status_id)
        ORDER BY h.changed_at`, [id]);
    const statusEntries = hist.map((h: any, i: number) => {
      const opening = i === 0 || !h.fromId;
      return {
        kind: 'status' as const,
        at: h.at,
        author: opening ? row.customer || p.name : COUNCIL,
        authorKind: opening ? 'customer' : 'council',
        body: opening ? 'Request submitted' : `Status changed to ${h.status}`,
        image: null as string | null,
      };
    });

    // Customer-visible comments (is_internal=false) → timeline entries, with any
    // image inlined. Staff/public comments are labelled as the council.
    //
    // One LATERAL instead of the two correlated subqueries this used to run, and
    // the bytes come back RAW rather than base64 from PostgreSQL. The change is
    // forced by encryption at rest: `encode(data,'base64')` in SQL would
    // faithfully encode the CIPHERTEXT, and every comment photo in the timeline
    // would render as a broken image. The base64 now happens in Node, after the
    // bytes have been through `tryOpenBlob` — which returns a plain buffer
    // untouched and decrypts a sealed one. The LATERAL also brings back the
    // attachment's own id, which is what its ciphertext is bound to.
    const cmts = await this.tenant.query<any>(council,
      `SELECT c.id, c.body, c.author_kind AS "authorKind", c.author_name AS "authorName", c.created_at AS at,
              img.content_type AS "imgCt", img.id AS "imgId", img.data AS "imgBytes"
         FROM property.sr_comment c
         LEFT JOIN LATERAL (
              SELECT a.id, a.content_type, a.data
                FROM property.sr_attachment a
               WHERE a.comment_id=c.id AND a.is_public AND a.content_type LIKE 'image/%'
               ORDER BY a.created_at LIMIT 1) img ON true
        WHERE c.request_id=$1 AND c.is_internal=false
        ORDER BY c.created_at`, [id]);
    const commentEntries = cmts.map((c: any) => {
      const bytes = tryOpenBlob(c.imgBytes as Buffer | null,
        { council, table: 'property.sr_attachment', column: 'data', rowKey: c.imgId });
      return {
        kind: 'comment' as const,
        at: c.at,
        author: c.authorKind === 'customer' ? (row.customer || p.name) : COUNCIL,
        authorKind: c.authorKind === 'customer' ? 'customer' : 'council',
        body: c.body,
        image: c.imgCt && bytes ? `data:${c.imgCt};base64,${bytes.toString('base64')}` : null,
      };
    });

    const timeline = [...statusEntries, ...commentEntries]
      .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());

    return {
      ...this.residentRequestRow(row),
      // `photo` is kept, always null, as a marker rather than an oversight: it
      // was a data URL for a long time and its absence should read as "this is
      // deliberately not sent any more", not as a field somebody forgot.
      photo: null,
      hasPhoto,
      /* Kept as the FIRST photograph rather than removed. An app build cached in
         a resident's browser reads this field and nothing else, and a PWA's
         service worker can serve yesterday's bundle for days: dropping it would
         blank the picture on every report for every resident who had not
         reloaded. */
      photoUrl,
      photoCount,
      /** One signed link per photograph, in the order the resident chose them. */
      photoUrls,
      intake,
      intakeData,   // raw answers keyed by fieldKey — used to re-load a draft for editing
      timeline,
      canComment: !row.isDraft,
      canRate: !!row.finalisedDate,
      // Whether they have already rated it. A second rating overwrites the
      // first, so the screen has to be able to say "Update your feedback"
      // instead of inviting them to score the same request over and over as if
      // the first one had not registered.
      rated: row.rating != null,
    };
  }

  /**
   * Lodge a request AS the resident. The customer is forced to the signed-in
   * resident and the channel to 'customer' — a client can never lodge on behalf
   * of someone else. If a property is given it must be one of theirs.
   */
  async createServiceRequest(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    if (!dto?.typeId) throw new BadRequestException('Choose what your request is about');
    // A public/self-service request type only — the same gate the duplicate check
    // and the corroboration path now apply, held in one method so the three cannot
    // drift apart again.
    await this.assertLodgeableType(council, dto.typeId);
    // If they named a property, it must be theirs.
    if (dto.propertyId) {
      // Through the one helper, so the `is_current` rule cannot be right here and
      // missing in the copy next door - which is exactly how it was.
      if (!(await this.ownsProperty(council, p, dto.propertyId))) {
        throw new ForbiddenException('That property is not linked to your account');
      }
    }
    // Editing an EXISTING request is only allowed for the resident's OWN DRAFT —
    // never a live request and never someone else's. We verify ownership + draft
    // state here before passing the id through to the shared save (which, as
    // staff, does not itself enforce resident scoping).
    let editId: string | null = null;
    if (dto.id) {
      const own = (await this.tenant.query<any>(council,
        `SELECT id FROM property.service_request WHERE id=$1 AND customer_id=$2 AND is_draft=true AND deleted_at IS NULL`,
        [dto.id, p.customerId]))[0];
      if (!own) throw new ForbiddenException('That draft is not on your account');
      editId = own.id;
    }
    /* WHAT THE RESIDENT CANNOT SEE, THEY CANNOT ERASE. Same rule and same
       reason as the venue edit path. `sr.saveRequest` preserves intake when the
       key is ABSENT (COALESCE) but REPLACES it when one is sent, and the detail
       response no longer carries an office-only answer, so a resident reloading
       their draft and saving it would have wiped whatever an officer had typed
       into a question the council keeps to itself. Narrower than venue, because
       only DRAFTS are editable here, and closed for the same reason. */
    let intakeForSave: any = dto.intakeData || null;
    if (editId && intakeForSave && dto.typeId) {
      const stored = (await this.tenant.query<any>(council,
        `SELECT intake_data AS d FROM property.service_request WHERE id=$1`, [editId]))[0]?.d || {};
      const hidden = ((await this.sr.typeFields(council, dto.typeId)) as any[])
        .filter((f) => !f.showPublic && !f.isRequired).map((f) => String(f.fieldKey));
      intakeForSave = PortalService.keepHidden(stored, intakeForSave, hidden);
    }
    const res: any = await this.sr.saveRequest(council, null, {
      id: editId || undefined,
      typeId: dto.typeId,
      description: dto.description || null,
      location: dto.location || null,
      locationKind: dto.locationKind || null,
      intakeData: intakeForSave,
      /* The urgency read from the resident's photo (build 27), when they kept
         it. Only the four real values; anything else is the old "normal".
         Officers see it as the request's priority and can change it. */
      priority: ['low', 'normal', 'high', 'urgent'].includes(String(dto.priority)) ? dto.priority : 'normal',
      customerId: p.customerId,      // forced — never client-supplied
      propertyId: dto.propertyId || null,
      lodgedBy: 'customer',          // forced
      isDraft: dto.isDraft === true,
    });
    /* ---- The photographs, and where they say the problem is ----------------
     *
     * `images` is the current shape and `image` the one the field has had since
     * there was only ever one. BOTH are accepted, and that is not politeness
     * about old clients: the resident app is a PWA, a resident's browser holds a
     * cached build, and a service worker can serve yesterday's bundle for days.
     * A resident on the old build must still be able to report a pothole.
     */
    const offered: any[] = [
      ...(Array.isArray(dto.images) ? dto.images : []),
      ...(dto.image ? [dto.image] : []),
    ].filter((i) => i && i.dataBase64);

    /* THE CAP, IN ONE PLACE. See migration 0309 for why it is not a database
       constraint: staff legitimately attach more than this to one request, so a
       trigger enforcing the resident's limit would stop them. Refused rather
       than silently truncated — a resident who attached six photographs and had
       the sixth quietly dropped would not know which one went missing, and the
       one they cared about is as likely as any to be the one at the end. */
    if (offered.length > PortalService.MAX_REPORT_PHOTOS) {
      throw new BadRequestException(
        `You can attach up to ${PortalService.MAX_REPORT_PHOTOS} photos to a report. `
        + 'If you need to send more, lodge this one and then add them to it.');
    }

    if (res?.id && offered.length) {
      /* Stored in the order they were offered, which is the order the resident
         chose them in, and the advice everyone gives is "a close-up and then a
         wide shot". Losing that order loses the resident's own explanation. */
      const geotags: Array<{ latitude: number; longitude: number; accuracyMetres: number | null }> = [];
      for (let i = 0; i < offered.length; i++) {
        const tag = await this.storeImage(council, res.id, null, offered[i], { seq: i + 1 });
        if (tag) geotags.push(tag);
      }

      /* ---- Placing the request from the photographs ----------------------
       *
       * Only when the resident has not already told us where it is. A linked
       * property is the resident's own deliberate answer and a photograph's GPS
       * tag is an inference, so the inference never overrides the statement.
       *
       * The FIRST usable tag wins rather than an average of them. Averaging
       * five photographs taken along a street produces a point in the middle of
       * the street that matches none of them, and the first photograph is the
       * one the resident took of the thing they are reporting.
       *
       * A fix outside Australia is discarded, with the reason: it is the
       * everyday mistake, not an attack. A photograph from a holiday, still in
       * the camera roll, attached to a report about the street outside. Placing
       * the request in Fiji would be worse than not placing it, and nudging it
       * to the nearest kerb would be worse still, because it would look right.
       */
      const usable = geotags.find((g) => withinAustralia(g.latitude, g.longitude));
      if (usable && !dto.propertyId) {
        await this.sr.setLocationPoint(council, res.id, {
          latitude: usable.latitude, longitude: usable.longitude,
          source: 'photo', accuracyMetres: usable.accuracyMetres,
        });
      }
    }

    /* The resident pressed "use my location" and confirmed it. A statement, so
       it outranks a photograph's tag, and it is applied after them for exactly
       that reason. Still behind a linked property, which is a statement about
       the PROBLEM where this is a statement about the PHONE. */
    if (res?.id && !dto.propertyId && dto.latitude != null && dto.longitude != null) {
      const lat = Number(dto.latitude), lng = Number(dto.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng) && withinAustralia(lat, lng)) {
        const fromMap = dto.locationSource === 'map';
        await this.sr.setLocationPoint(council, res.id, {
          latitude: lat, longitude: lng, source: fromMap ? 'map' : 'device',
          accuracyMetres: dto.locationAccuracyM != null ? Number(dto.locationAccuracyM) : null,
        });
        /* Build 33 (item 19): the property the resident confirmed for their
           point is stored on the request, but only when the council's own
           register still names that property as the nearest to the point, so a
           client cannot put an arbitrary property on a request. */
        if (dto.pointPropertyId) {
          const near = await this.sr.reverseGeocode(council, lat, lng).catch(() => null);
          if (near?.property?.id && near.property.id === String(dto.pointPropertyId)) {
            await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.service_request SET property_id=$2 WHERE id=$1 AND property_id IS NULL`, [res.id, near.property!.id]));
          }
        }
      }
    }
    return res;
  }

  /**
   * How many photographs a RESIDENT may put on one report.
   *
   * Five, which is what the apps residents already use allow and what the advice
   * everybody gives needs: a close-up of the problem, a wide shot showing where
   * it is, and room for the two or three that make a disputed case. More than
   * that is not a better report, it is a slower one to lodge on mobile data and
   * a slower one for an officer to look through.
   *
   * It is the RESIDENT path only. Staff attach an inspection, a before and an
   * after and a contractor's set to a single request routinely, and that is a
   * different job with a different limit.
   */
  static readonly MAX_REPORT_PHOTOS = 5;

  /**
   * The photo formats a resident may upload — an allow-list, not `image/*`.
   *
   * `image/*` looks like the safe rule and is not, because `image/svg+xml` is an
   * image only in name: it is an XML document that may carry <script>, and every
   * portal photo route serves its bytes back with the stored content type and
   * `Content-Disposition: inline`. A resident could therefore upload a script as
   * their pothole photo and hand out a link — with a valid signed ticket on it —
   * that runs that script on the API's own origin. `X-Content-Type-Options:
   * nosniff` does not help: nothing is being sniffed, the browser is being told
   * quite accurately that this is an SVG. The staff attachment service refuses
   * SVG and HTML for the same reason; this is the resident-facing half of the
   * same rule, and it is stated as what IS allowed so a new active-content image
   * format cannot arrive through the gap in a deny-list.
   *
   * The list is what a phone camera and photo picker actually produce.
   */
  private static readonly SAFE_IMAGE_TYPES = new Set([
    'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/gif',
    'image/webp', 'image/heic', 'image/heif', 'image/bmp', 'image/tiff', 'image/avif',
  ]);
  /** True when `ct` names one of those formats. Parameters (`; charset=…`) and
   *  casing are stripped first, so `IMAGE/SVG+XML ;x=1` cannot slip past. */
  private static isSafeImageType(ct: string): boolean {
    return PortalService.SAFE_IMAGE_TYPES.has(String(ct || '').toLowerCase().split(';')[0].trim());
  }

  /** Insert a base64 image as a public SR attachment (request- or comment-level). */
  /**
   * @param opts.allowDocuments widen the accepted types beyond images.
   *
   * A resident reporting a pothole photographs it, so that path stays
   * images-only — it is the tightest safe rule and nothing legitimate needs
   * more. A councillor lodging a reimbursement claim or a request for
   * information attaches a receipt or a letter, which is usually a PDF, so that
   * path opts in. Deliberately still an allow-list, not "anything": the same
   * reasoning as the staff attachment service, which refuses HTML and SVG
   * outright because a browser would execute them if it ever rendered one
   * inline.
   */
  /**
   * @param opts.seq where this photograph sits in the resident's own order.
   *
   * @returns the position the photograph says it was taken at, or null. Returned
   * rather than acted on here, on purpose: this method's job is to store one
   * file, and deciding which of five photographs gets to place the request is a
   * decision about the REPORT. Made inside the loop that stores the files, the
   * last photograph would quietly win.
   */
  private async storeImage(
    council: string, requestId: string, commentId: string | null, image: any,
    opts: { allowDocuments?: boolean; seq?: number } = {},
  ): Promise<{ latitude: number; longitude: number; accuracyMetres: number | null } | null> {
    const b64 = String(image.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
    if (!b64) return null;
    const buf = Buffer.from(b64, 'base64');
    const maxBytes = Number(process.env.PORTAL_MAX_IMAGE_BYTES ?? 8 * 1024 * 1024);
    if (buf.length > maxBytes) throw new BadRequestException(`That file is too large (max ${Math.round(maxBytes / (1024 * 1024))} MB). Please choose a smaller one.`);
    if (buf.length === 0) throw new BadRequestException('That file could not be read — please try another.');
    const ct = String(image.contentType || 'image/jpeg');
    const accepted = PortalService.isSafeImageType(ct)
      || (opts.allowDocuments && (ct.toLowerCase().split(';')[0].trim() === 'application/pdf' || ct.toLowerCase().split(';')[0].trim() === 'text/plain'));
    if (!accepted) {
      throw new BadRequestException(opts.allowDocuments
        ? 'Attachments must be an image, a PDF or a plain text file.'
        : 'Only image attachments are allowed.');
    }
    // Resident photos are the fastest-growing data in the system, and therefore
    // the main reason to be able to hold bytes outside the database at all. The
    // default is unchanged — straight into the column — and the row records
    // where they actually went, so a later switch needs no migration.
    //
    // The row's id is minted here rather than by the database: it is part of the
    // AAD that binds this photograph's ciphertext to this attachment row when
    // attachment encryption is on (see storage/blob-crypto.ts), so a resident's
    // photo cannot be moved onto another resident's request even by somebody
    // writing directly to the table.
    const attachmentId = randomUUID();
    const placed = await this.storage.put(
      { council, table: 'property.sr_attachment', column: 'data', rowKey: attachmentId }, 'sr', buf, ct);
    // Make the list thumbnail NOW, once, rather than on every read of every
    // list. See image-thumbnail.ts: with no image library available we take the
    // small JPEG the camera already embedded in the photo's EXIF block, or use
    // the original when it is itself already thumbnail-sized. Neither case can
    // fail the upload — a photo we cannot make a thumbnail for is stored with a
    // NULL thumbnail and the list falls back to the signed photo URL.
    //
    // The thumbnail goes in the DATABASE even when the photo itself went to
    // object storage, and that is the point: the list must stay one query. Fetch
    // a thumbnail per card from an object store and the screen is slow in a new
    // way instead of the old one.
    //
    // Only for images. This path also carries a councillor's PDF receipts and
    // letters (allowDocuments), and "the original is already small" would
    // otherwise store a second copy of a small PDF as a thumbnail — bytes nothing
    // will ever read, since the list only ever looks at image attachments.
    const thumb = PortalService.isSafeImageType(ct) ? (makeThumbnail(buf, ct) ?? deviceThumbnail(image.thumbBase64)) : null;
    // The thumbnail is a small copy of the same photograph, so it is sealed on
    // the same terms as the original — under its own column name in the AAD, so
    // the two can never be substituted for one another.
    const thumbData = sealBlob(thumb?.data ?? null,
      { council, table: 'property.sr_attachment', column: 'thumb_data', rowKey: attachmentId });

    /* Where the camera says this photograph was taken, read from the file's own
       GPS tags. Only for images, and only ever advisory: a photograph whose tags
       cannot be parsed stores perfectly well with no position, because the
       picture is the evidence and the coordinate is a convenience.
       See common/image-geotag.ts, including what it deliberately does NOT do. */
    const geo = PortalService.isSafeImageType(ct) ? readGeotag(buf) : null;
    /* Stored on the photograph as well as being returned. Five photographs
       taken four hundred metres apart are a resident reporting a street rather
       than a pothole, and one dated two years ago is a picture of something that
       has probably already been fixed. Neither is visible if only the request
       carries a position. */
    const geoOk = geo && withinAustralia(geo.latitude, geo.longitude) ? geo : null;

    await this.tenant.withUser(council, null, async (c) => {
      await c.query(
        `INSERT INTO property.sr_attachment (id, request_id, comment_id, filename, content_type, byte_size, data, storage, storage_key, is_public,
                                             thumb_data, thumb_content_type, thumb_source, storage_sealed,
                                             seq, latitude, longitude, taken_on)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [attachmentId, requestId, commentId, String(image.filename || 'photo.jpg').slice(0, 200), ct, buf.length,
         placed.inline, placed.storage, placed.key,
         thumbData, thumb?.contentType ?? null, thumb?.source ?? null, placed.sealedKeyId,
         Math.max(1, Math.min(Math.round(Number(opts.seq) || 1), 99)),
         geoOk?.latitude ?? null, geoOk?.longitude ?? null, geo?.takenOn ?? null]);
      // A resident's photograph is a council record from the moment it lands,
      // and it is described here on exactly the same terms as one an officer
      // uploads. Same column, same capture, same classification — the resident
      // path is not a lesser path.
      //
      // NO NAME IS RECORDED. `author` is left blank deliberately (see
      // RecordMetadataService.composeRow): a service request can later be
      // corroborated by a second household, and a reporter's name in a records
      // register would be a new way around the rule that a duplicate report
      // never reveals who lodged the first one. The request's own reference
      // number is the container, which identifies the record without
      // identifying the person.
      await this.records.capture(council, {
        blobTable: 'property.sr_attachment', blobColumn: 'data', rowId: attachmentId,
        registeredBy: null, metadataSource: 'captured', client: c,
      });
    });
    return geoOk ? { latitude: geoOk.latitude, longitude: geoOk.longitude, accuracyMetres: geoOk.accuracyMetres } : null;
  }

  /**
   * Add a comment (optionally with a photo) to the resident's own request. It's
   * a customer-visible comment (is_internal=false) attributed to the resident;
   * staff see it in the request timeline and can reply back as the council.
   */
  async addComment(council: string, p: PortalPrincipal, id: string, dto: any, kind: 'service' | 'councillor' = 'service') {
    // Belongs to whichever module the caller is in: the same method serves
    // the resident wizard and the elected member's own channel.
    await this.assertModuleEnabled(council, kind === 'councillor' ? 'councillor_requests' : 'service_requests',
      kind === 'councillor' ? 'Councillor requests' : 'Service requests');
    const row = await this.ownRequestRow(council, p, id, kind);
    // A request the resident only CORROBORATED is another household's record.
    // The detail view says so — it returns `canComment: false` — but only the
    // client was reading that, so a direct POST wrote a comment, under the
    // corroborator's own name, onto a thread the original reporter reads. That
    // put one resident's name and words in front of another, on a request that
    // is deliberately de-identified in both directions. The rule the API already
    // states is now the rule the API enforces.
    if (row.alsoReported) throw new ForbiddenException('You can only comment on a request you lodged yourself.');
    const body = String(dto?.body || '').trim();
    if (!body && !dto?.image?.dataBase64) throw new BadRequestException('Enter a comment or attach a photo');
    const commentId = await this.tenant.withUser(council, null, async (c) => {
      const r = await c.query(
        `INSERT INTO property.sr_comment (request_id, body, is_internal, author_user_id, author_name, author_kind)
         VALUES ($1,$2,false,NULL,$3,'customer') RETURNING id`,
        [id, body || '(photo)', p.name]);
      return r.rows[0].id as string;
    });
    if (dto?.image?.dataBase64) await this.storeImage(council, id, commentId, dto.image);
    return { ok: true, id: commentId };
  }

  /**
   * Submit the finalised-request survey: a service score and an app-ease score
   * (both 0–10), a comment, and whether the resident wants to be contacted. We
   * also back-fill the legacy 1–5 `rating` so staff reporting keeps working.
   */
  async feedbackServiceRequest(council: string, p: PortalPrincipal, id: string, dto: any) {
    await this.assertModuleEnabled(council, 'service_requests', 'Service requests');
    const row = await this.ownRequestRow(council, p, id);
    // Same boundary as the comment path, and for the same reason: the survey
    // scores and free-text comment are written onto the request row itself, so a
    // corroborator could otherwise overwrite the original reporter's rating of a
    // service they, not the corroborator, received. `canRate` already said no.
    if (row.alsoReported) throw new ForbiddenException('You can only rate a request you lodged yourself.');
    if (!row.finalisedDate) throw new BadRequestException('You can rate a request once it has been finalised');
    const clamp = (v: any) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(10, n)) : null; };
    const service = clamp(dto?.service);
    const app = clamp(dto?.app);
    if (service === null) throw new BadRequestException('Choose a satisfaction score from 0 to 10');
    const rating5 = Math.max(1, Math.min(5, Math.round((service / 10) * 5)));
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(
        `UPDATE property.service_request
            SET rating_service=$2, rating_app=$3, rating_contact=$4, rating_comment=$5, rating=$6, rating_at=now()
          WHERE id=$1`,
        [id, service, app, dto?.contact === true, dto?.comment || null, rating5]);
    });
    return { ok: true };
  }

  /** Delete one of the resident's OWN drafts. Only a draft they raised can be
   *  removed — never a live request and never anyone else's. Soft-delete. */
  async deleteDraftServiceRequest(council: string, p: PortalPrincipal, id: string, kind: 'service' | 'councillor' = 'service') {
    // Belongs to whichever module the caller is in: the same method serves
    // the resident wizard and the elected member's own channel.
    await this.assertModuleEnabled(council, kind === 'councillor' ? 'councillor_requests' : 'service_requests',
      kind === 'councillor' ? 'Councillor requests' : 'Service requests');
    if (kind === 'councillor') this.assertCouncillor(p);
    // The kind check joins through the TYPE, so a resident cannot delete a
    // councillor draft (or the reverse) even by guessing an id — the ownership
    // check alone would let a councillor's two draft kinds cross.
    const own = (await this.tenant.query<any>(council,
      `SELECT sr.id
         FROM property.service_request sr
         LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
        WHERE sr.id=$1 AND sr.customer_id=$2 AND sr.is_draft=true AND sr.deleted_at IS NULL
          AND COALESCE(t.kind, 'service') = $3`,
      [id, p.customerId, kind]))[0];
    if (!own) throw new ForbiddenException('That draft is not on your account');
    return this.sr.deleteRequest(council, null, id);
  }

  // ---- My rates: assessments, direct debit, hardship ------------------------
  /** The resident's own rate assessments (one per property they're linked to),
   *  with the current balance — for the rates overview and the hardship /
   *  direct-debit pickers. Scoped strictly to their own CURRENT property_role
   *  links, and gated on the council having My Rates switched on: every other
   *  rates route asserts that, and this one is what feeds them all. */
  async myAssessments(council: string, p: PortalPrincipal) {
    await this.assertRatesEnabled(council);
    // An assessment reaches a resident two ways: it names their property directly
    // (rate_assessment.property_id — the ordinary single-property case), or it is a
    // multi-property assessment that includes their property through
    // rate_assessment_property. Joining only the first hid consolidated
    // assessments from the very people who pay them — a farm rated as one
    // assessment over several lots simply did not appear in the app.
    return this.tenant.query(council,
      `SELECT DISTINCT ON (ra.id) ra.id, ra.assessment_number AS "assessmentNumber",
              p.formatted_address AS "property", ra.property_id AS "propertyId",
              ra.balance::numeric AS balance,
              COALESCE((SELECT sum(ac.amount - ac.rebate_amount) FROM property.assessment_charge ac
                          JOIN property.financial_year fy ON fy.id=ac.financial_year_id AND fy.is_current
                         WHERE ac.assessment_id=ra.id),0)::numeric AS "currentLevy"
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
        WHERE ra.is_active
          -- Two filters, for two different mistakes.
          --
          -- CURRENT links only: a property_role is ended when the resident sells,
          -- and without this a former owner kept the new owner's balance, ledger,
          -- receipts and the ability to pay — or apply for hardship — on an account
          -- that stopped being theirs at settlement.
          --
          -- RATEPAYING roles only: rates are the OWNER's liability. A current
          -- tenant is legitimately linked to the property — they book waste
          -- collections and report faults against it — but the rates balance,
          -- the ledger, the receipts and a hardship application are their
          -- landlord's private financial affairs, not theirs. Filtering on "any
          -- current link" handed a tenant all of it, and let them pay it.
          AND ra.id IN (
                SELECT ra2.id FROM property.rate_assessment ra2
                  JOIN property.resident_property_access a ON a.property_id=ra2.property_id AND a.customer_id=$1
                   AND a.rates_access
                UNION
                SELECT rap.assessment_id FROM property.rate_assessment_property rap
                  JOIN property.resident_property_access a ON a.property_id=rap.property_id AND a.customer_id=$1
                   AND a.rates_access)
        ORDER BY ra.id, p.formatted_address`, [p.customerId]);
  }

  /** Confirm an assessment belongs to one of the resident's linked properties —
   *  by the assessment's own property, or by any property on a multi-property
   *  assessment. Must stay in step with myAssessments: an assessment the resident
   *  can see but not act on is its own kind of bug. */
  private async ownsAssessment(council: string, p: PortalPrincipal, assessmentId: string): Promise<boolean> {
    const r = (await this.tenant.query<any>(council,
      `SELECT 1
         FROM property.rate_assessment ra
        WHERE ra.id=$1
          AND (EXISTS (SELECT 1 FROM property.resident_property_access a
                        WHERE a.property_id=ra.property_id AND a.customer_id=$2 AND a.rates_access)
            OR EXISTS (SELECT 1 FROM property.rate_assessment_property rap
                         JOIN property.resident_property_access a ON a.property_id=rap.property_id AND a.customer_id=$2
                          AND a.rates_access
                        WHERE rap.assessment_id=ra.id))
        LIMIT 1`, [assessmentId, p.customerId]))[0];
    return !!r;
  }

  // ---- Notifications (resident surface) -------------------------------------
  /** Refuse if the council has switched Notifications off in the app. */
  private assertNotificationsEnabled(council: string) {
    return this.assertModuleEnabled(council, 'notifications', 'Notifications');
  }

  /** The resident's inbox: what they have been sent, newest first, plus the
   *  unread count the app badges the menu with. Scoped by the delivery rows
   *  themselves — there is no query here that could return anyone else's. */
  async myNotifications(council: string, p: PortalPrincipal, unreadOnly?: boolean) {
    await this.assertNotificationsEnabled(council);
    const [items, unread] = await Promise.all([
      this.notifications.inbox(council, p.customerId, { unreadOnly }),
      this.notifications.unreadCount(council, p.customerId),
    ]);
    return { items, unread };
  }

  /** Just the badge number. Asked for on every app launch, so it is deliberately
   *  its own tiny endpoint rather than a side-effect of loading the inbox — and
   *  it answers 0 rather than throwing when the module is off, because a badge
   *  is not worth an error. */
  async myNotificationCount(council: string, p: PortalPrincipal) {
    const cfg = await this.appConfig(council);
    if (cfg.modules?.notifications === false) return { unread: 0 };
    return { unread: await this.notifications.unreadCount(council, p.customerId) };
  }

  markNotificationRead(council: string, p: PortalPrincipal, id: string) {
    return this.notifications.markRead(council, p.customerId, id);
  }
  markAllNotificationsRead(council: string, p: PortalPrincipal) {
    return this.notifications.markAllRead(council, p.customerId);
  }
  deleteNotification(council: string, p: PortalPrincipal, id: string) {
    return this.notifications.deleteDelivery(council, p.customerId, id);
  }

  /**
   * The categories and topics with THIS resident's subscription state — the
   * Notification Settings screen.
   *
   * Deliberately NOT gated on the council's Notifications module switch. Consent
   * is not content: the council can stop the inbox appearing in the app, but the
   * resident's own record of what they have agreed to be sent — and the way to
   * withdraw it — has to keep working, or somebody who wants the messages to stop
   * has no door out but deleting the app. Switching the module off already stops
   * the inbox and the badge; it must not lock the settings screen as well, which
   * is exactly what it did.
   */
  myNotificationPreferences(council: string, p: PortalPrincipal) {
    return this.notifications.preferencesFor(council, p.customerId);
  }

  /** Subscribe or unsubscribe. The customer is taken from the session and never
   *  from the request, so a resident can only ever change their own. Ungated for
   *  the reason given on myNotificationPreferences. */
  async setMyNotificationPreference(council: string, p: PortalPrincipal, dto: any) {
    if (typeof dto?.enabled !== 'boolean') throw new BadRequestException('Say whether you want this on or off');
    return this.notifications.setPreference(council, p.customerId, {
      categoryId: dto.categoryId, topicId: dto.topicId, enabled: dto.enabled,
    });
  }

  /** How the resident wants to be told — email and SMS, per category or as an
   *  account-wide default. In-app is not settable here: it is the record, and a
   *  resident stops hearing about something by switching the category off. Ungated
   *  for the reason given on myNotificationPreferences. */
  async setMyNotificationChannel(council: string, p: PortalPrincipal, dto: any) {
    if (typeof dto?.enabled !== 'boolean') throw new BadRequestException('Say whether you want this on or off');
    return this.notifications.setChannelPreference(council, p.customerId, {
      categoryId: dto.categoryId || null, channel: dto.channel, enabled: dto.enabled,
    });
  }

  // ---- Paying rates in the app ----------------------------------------------
  /** Refuse if the council has switched My Rates off in the app. Applied to every
   *  rates endpoint, not just the read ones: a module switched off in the staff
   *  settings must be off, not merely hidden behind a menu the client draws. */
  private assertRatesEnabled(council: string) {
    return this.assertModuleEnabled(council, 'rates', 'Rates');
  }

  /**
   * What the resident may do about their rates: their accounts and balances, the
   * ways this council accepts payment, and the BPAY details for the ones we
   * don't process ourselves.
   *
   * Every council configures its own payment methods, so the app asks rather
   * than assuming. A council that has switched card payments off gets a screen
   * that offers BPAY and the counter, not a Pay button that fails at the end.
   */
  async ratesPaymentOptions(council: string, p: PortalPrincipal) {
    await this.assertRatesEnabled(council);
    const [assessments, settings] = await Promise.all([
      this.myAssessments(council, p) as Promise<any[]>,
      this.rates.getPaymentMethods(council).catch(() => ({} as any)) as Promise<any>,
    ]);
    const methods = settings?.methods || {};
    const payable = assessments.filter((a) => Number(a.balance) > 0);
    return {
      assessments,
      totalOwing: Math.round(assessments.reduce((s, a) => s + Math.max(0, Number(a.balance || 0)), 0) * 100) / 100,
      canPayByCard: methods.card !== false && payable.length > 0,
      cardSurchargePct: settings?.cardSurchargePct != null ? Number(settings.cardSurchargePct) : 0,
      bpay: methods.bpay !== false ? { billerCode: settings?.bpayBiller || null } : null,
      // The reference a ratepayer quotes is their assessment number; it is on
      // each account above, so the app can show it beside the biller code.
      otherMethods: {
        auspost: methods.auspost !== false,
        centrepay: methods.centrepay === true,
        eft: methods.eft !== false,
        directDebit: methods.directDebit !== false,
      },
      instalments: settings?.instalments || null,
    };
  }

  /**
   * Pay rates by card, on the resident's OWN assessment.
   *
   * Ownership is re-checked here rather than trusted from the request — the
   * assessment id is client-supplied, and paying is the one place where getting
   * that wrong means somebody's money lands on a stranger's account. Everything
   * else (the balance check, the gateway call, the receipt) is the same code the
   * counter uses; only the channel and the payer differ.
   */
  /** Where the resident types a card: the app's own form, or the bank's page (BR-14). */
  cardEntry(council: string) { return this.gateway.cardEntry(council); }

  async payRates(council: string, p: PortalPrincipal, dto: any) {
    await this.assertRatesEnabled(council);
    if (!dto?.assessmentId) throw new BadRequestException('Choose which account you are paying');
    if (!(await this.ownsAssessment(council, p, dto.assessmentId))) {
      throw new ForbiddenException('That assessment is not on your account');
    }
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');
    // The full card details go to the gateway in memory only. Only the card type
    // and last four ever reach the database, on the receipt.
    return this.rates.takeCardPayment(council, null, {
      assessmentId: dto.assessmentId,
      amount: dto.amount,
      cardNumber: pan, ...hosted,
      cvn: dto.cvn || dto.cvv,
      expiryMonth: dto.expiryMonth || dto.mm,
      expiryYear: dto.expiryYear || dto.yy,
      cardHolder: dto.cardHolder || p.name,
      channel: 'portal',
      paidByCustomerId: p.customerId,
      notes: 'Paid by the ratepayer in the app',
    });
  }

  /**
   * ONE PAGE of the resident's own rates receipts, newest first: their payment
   * history, scoped to the assessments on their account and to nothing else.
   *
   * WHY IT PAGES. It used to hand back the first two hundred and stop, with
   * nothing on the screen that could reach the two hundred and first. Twenty-five
   * years of quarterly instalments for an ordinary household, but two years for a
   * ratepayer with eight assessments paying monthly, and those are exactly the
   * people who ring the council about a payment. See the RECEIPTS_PAGE note in
   * rates/rates.service.ts.
   *
   * WHERE THE SCOPE COMES FROM, AND WHY IT IS THE SAME ONE LINE AS THE COUNT.
   * `myAssessments` is where current, RATEPAYING ownership is decided - a former
   * owner loses the account at settlement, and a current tenant never had it -
   * and this passes the ids it returns. Nothing below widens that, and the count
   * beside it is the same ids through the same predicate. A count taken over even
   * slightly looser scope would report a number that includes a record the caller
   * may not read, and a number is a disclosure: "you have 61 payments" when they
   * can see 12 of them says something true about somebody else's account.
   */
  async myRateReceipts(council: string, p: PortalPrincipal, opts: { limit?: number; offset?: number } = {}) {
    await this.assertRatesEnabled(council);
    const ids = ((await this.myAssessments(council, p)) as any[]).map((a) => a.id);
    if (!ids.length) return [];
    return this.rates.listReceiptsForAssessments(council, ids, opts);
  }

  /**
   * How many receipts are on the resident's own account, and the page size the
   * list read uses.
   *
   * Its own call, made once when the payment history opens rather than folded
   * into every page turn, and scoped through `myAssessments` exactly as the list
   * above is. This is the number the app uses to say "the 25 most recent of your
   * 61 payments" and to decide whether to offer a Show earlier payments button at
   * all, so a ratepayer with nothing hidden is never shown a control that would
   * find nothing.
   */
  async myRateReceiptsCount(council: string, p: PortalPrincipal): Promise<{ total: number; page: number }> {
    await this.assertRatesEnabled(council);
    const ids = ((await this.myAssessments(council, p)) as any[]).map((a) => a.id);
    return this.rates.countReceiptsForAssessments(council, ids);
  }

  /**
   * One of the resident's own receipts, printable. Ownership is re-checked
   * through the assessment, because a receipt id alone must never be enough to read one.
   *
   * IT NO LONGER SEARCHES THE LIST. This used to be
   * `(await this.myRateReceipts(...)).find(r => r.id === id)`, which made the
   * receipt reachable only if it happened to be inside the list's cap: the
   * resident's two-hundred-and-first receipt was on their account, was theirs,
   * and could not be opened, and once the list started paging it would have been
   * anything outside the FIRST PAGE. The lookup is now by id, ANDed in SQL with
   * the same assessment ids, so what decides reachability is their ownership and
   * not how far they had scrolled. A borrowed or guessed id still finds nothing.
   */
  async myRateReceipt(council: string, p: PortalPrincipal, id: string) {
    await this.assertRatesEnabled(council);
    const ids = ((await this.myAssessments(council, p)) as any[]).map((a) => a.id);
    const mine = await this.rates.receiptForAssessments(council, ids, id);
    if (!mine) throw new NotFoundException('That receipt is not on your account');
    return mine;
  }

  /** The resident's own rates ledger for one of their assessments: what was
   *  levied, what was paid, what relief was granted — the detail behind the
   *  balance the app shows. */
  /** The notices on one of the resident's own assessments (M06 WP01.27). */
  async myRateNotices(council: string, p: PortalPrincipal, assessmentId: string) {
    await this.assertRatesEnabled(council);
    if (!(await this.ownsAssessment(council, p, assessmentId))) throw new ForbiddenException('That assessment is not on your account');
    return this.noticeProduction.residentNotices(council, assessmentId);
  }

  /** The PDF of one of the resident's own notices, as the supplier produced it. */
  async myRateNoticeDocument(council: string, p: PortalPrincipal, noticeId: string) {
    await this.assertRatesEnabled(council);
    return this.noticeProduction.residentDocument(council, noticeId, (id) => this.ownsAssessment(council, p, id));
  }

  /** Email or post: the resident's own choice, on their own customer record. */
  async myNoticeDelivery(council: string, p: PortalPrincipal) {
    await this.assertRatesEnabled(council);
    return this.noticeProduction.residentDelivery(council, p.customerId);
  }
  async setMyNoticeDelivery(council: string, p: PortalPrincipal, dto: any) {
    await this.assertRatesEnabled(council);
    return this.noticeProduction.setResidentDelivery(council, p.customerId, dto?.byEmail === true);
  }

  async myRatesLedger(council: string, p: PortalPrincipal, assessmentId: string) {
    await this.assertRatesEnabled(council);
    if (!(await this.ownsAssessment(council, p, assessmentId))) {
      throw new ForbiddenException('That assessment is not on your account');
    }
    const [asmt] = (await this.myAssessments(council, p) as any[]).filter((a) => a.id === assessmentId);
    const entries = await this.rates.ledger(council, assessmentId) as any[];
    return {
      assessmentId,
      assessmentNumber: asmt?.assessmentNumber || null,
      property: asmt?.property || null,
      balance: asmt?.balance ?? null,
      entries,
    };
  }

  /** The resident's own direct debits (masked account only — the full number is
   *  never stored, and only theirs is ever returned). */
  async directDebits(council: string, p: PortalPrincipal) {
    await this.assertRatesEnabled(council);
    return this.customers.listDirectDebits(council, p.customerId);
  }

  /**
   * Set up a direct debit on the resident's OWN account. If a property is named
   * it must be one of theirs. The full account number is never stored — only the
   * last-3 masked form (handled by the shared customer service).
   *
   * A direct debit exists to pay a rates ACCOUNT, so it needs one to pay. A
   * resident with no assessment linked to them used to get a cheerful "your
   * details have been saved, the council will be in touch" and a mandate row with
   * nothing attached to it, which no staff queue shows and nobody ever acts on. A
   * resident with several used to get the same thing whenever they left the picker
   * blank. Both are refused here, with the reason, rather than accepted and
   * quietly dropped.
   */
  /**
   * A direct debit for one or several of the resident's rates accounts
   * (crm-2026-11-05d). `plan` is how it pays:
   *   annual       the whole year in one payment, on the first due date
   *   instalments  each quarterly instalment on the notice, on its due date
   *   smoothing    rates smoothing: the amount the resident chose, every month
   * With `assessmentIds` the same bank account pays each one, each with its own
   * schedule, because each is a separate account at the council. A smoothing
   * amount can be given per account in `amounts`, or once in `amount`.
   */
  async addDirectDebit(council: string, p: PortalPrincipal, dto: any) {
    const ids: string[] = Array.isArray(dto?.assessmentIds)
      ? [...new Set<string>(dto.assessmentIds.map((x: any) => String(x || '')).filter(Boolean))] : [];
    if (ids.length <= 1) {
      return this.addOneDirectDebit(council, p, { ...dto, assessmentId: ids[0] || dto?.assessmentId });
    }
    if (ids.length > 20) throw new BadRequestException('Choose up to 20 rates accounts in one direct debit.');
    // Every account is checked before anything is saved, so a refusal on the
    // third leaves no half-made application behind.
    for (const id of ids) if (!(await this.ownsAssessment(council, p, id))) throw new ForbiddenException('That assessment is not on your account');
    const plan = PortalService.ddPlan(dto);
    if (plan === 'smoothing') {
      for (const id of ids) {
        const amt = PortalService.ddAmount(dto?.amounts?.[id] ?? dto?.amount);
        if (!(amt > 0)) throw new BadRequestException('Enter how much you would like taken each month for each property.');
      }
    }
    const results: any[] = [];
    for (const id of ids) {
      results.push(await this.addOneDirectDebit(council, p, { ...dto, assessmentId: id, amount: dto?.amounts?.[id] ?? dto?.amount }));
    }
    return { ...results[0], items: results, count: results.length, pendingVerification: results.some((r) => r.pendingVerification) };
  }

  /** The plan a request names, with the older frequency-only form read as smoothing. */
  static ddPlan(dto: any): 'annual' | 'instalments' | 'smoothing' {
    const v = String(dto?.plan || '').toLowerCase();
    if (v === 'annual' || v === 'instalments' || v === 'smoothing') return v;
    return 'smoothing';
  }
  private static ddAmount(v: any): number {
    return v != null && v !== '' ? Number(String(v).replace(/[^0-9.]/g, '')) : 0;
  }

  private async addOneDirectDebit(council: string, p: PortalPrincipal, dto: any) {
    await this.assertRatesEnabled(council);
    if (dto?.propertyId) {
      const owns = (await this.tenant.query<any>(council,
        `SELECT 1 FROM property.resident_property_access WHERE customer_id=$1 AND property_id=$2 AND rates_access LIMIT 1`, [p.customerId, dto.propertyId]))[0];
      if (!owns) throw new ForbiddenException('That property is not linked to your account');
    }
    if (dto?.assessmentId && !(await this.ownsAssessment(council, p, dto.assessmentId))) {
      throw new ForbiddenException('That assessment is not on your account');
    }
    const mine = await this.myAssessments(council, p) as any[];
    if (!mine.length) {
      throw new BadRequestException('We can’t see a rates account linked to you yet, so there is nothing to pay by direct debit. Add your property under My Properties first, or contact the council.');
    }
    if (!dto?.assessmentId && !dto?.propertyId && mine.length > 1) {
      throw new BadRequestException('Choose which rates account the direct debit should pay');
    }
    // The bank has to be able to present it. The BSB was optional and unchecked,
    // so a mandate could be saved with no BSB at all and only fail weeks later, in
    // a bank file, with nobody able to say whose it was.
    if (String(dto?.bsb || '').replace(/\D/g, '').length !== 6) {
      throw new BadRequestException('Enter the BSB as six digits, e.g. 062-000');
    }
    // The app picks a rates ACCOUNT (an assessment); the mandate record is filed
    // against the property, so derive it rather than asking the resident twice.
    const mandateProperty = dto?.propertyId
      || (dto?.assessmentId
        ? ((await this.myAssessments(council, p) as any[]).find((a) => a.id === dto.assessmentId)?.propertyId || null)
        : null);
    const plan = PortalService.ddPlan(dto);
    const assessmentId = dto?.assessmentId || (await this.assessmentForDirectDebit(council, p, dto?.propertyId));
    const acct = assessmentId ? mine.find((a) => a.id === assessmentId) : null;
    /* Smoothing takes the amount the resident chose. The other two take what
       the notice says, so the amount recorded is the year's levy (annual) or a
       quarter of it (instalments), which is what staff see when they verify. */
    const levy = Math.max(0, Number(acct?.currentLevy) || 0, Number(acct?.balance) || 0);
    const amount = plan === 'smoothing' ? PortalService.ddAmount(dto?.amount)
      : Math.round((plan === 'annual' ? levy : levy / 4) * 100) / 100;
    if (plan === 'smoothing' && !(amount > 0)) throw new BadRequestException('Enter how much you would like taken each month.');
    const frequency = plan === 'annual' ? 'annual' : plan === 'instalments' ? 'quarterly'
      : (['weekly', 'fortnightly', 'monthly', 'quarterly'].includes(dto?.frequency) ? dto.frequency : 'monthly');
    const dd = await this.customers.addDirectDebit(council, null, p.customerId, {
      propertyId: mandateProperty,
      bankName: dto?.bankName, accountHolder: dto?.accountHolder,
      bsb: dto?.bsb, accountNumber: dto?.accountNumber,
      frequency, amount: amount || null,
    });

    // The mandate on its own debits nothing. The rates direct-debit run reads
    // payment_arrangement, so a resident's mandate has to become an arrangement or
    // it is a promise the system never keeps. It is created PENDING: staff verify
    // the BSB and account, then activate it, and only then does it appear in a run
    // or an ABA file. Nothing is ever debited on an unverified web form alone.
    let arrangementId: string | null = null;
    let arrangementStatus: string | null = null;
    // An instalment or annual plan with nothing levied yet still gets its
    // schedule, recorded at a nominal amount: the run reads the notice, not the
    // amount, for those two plans.
    const scheduleAmount = amount > 0 ? amount : (plan === 'smoothing' ? 0 : 0.01);
    if (assessmentId && scheduleAmount > 0) {
      try {
        const arr: any = await this.rates.saveArrangement(council, null, {
          assessmentId, kind: 'direct_debit', amount: scheduleAmount, frequency,
          paymentPlan: plan === 'smoothing' ? 'fixed' : plan,
          bankAccountName: dto?.accountHolder || p.name, bankBsb: dto?.bsb || null,
          bankAccountMasked: dd.accountMasked,
          notes: 'Set up by the resident in the app — verify the bank details before activating.',
          source: 'resident',            // forces status 'pending'
        });
        arrangementId = arr.id; arrangementStatus = arr.status;
        await this.tenant.query(council,
          `UPDATE property.customer_direct_debit SET arrangement_id=$2 WHERE id=$1`, [dd.id, arrangementId]);
      } catch {
        // A mandate the council can see beats no record at all: if the schedule
        // can't be raised (no current assessment, say), the mandate still stands
        // and staff can attach it by hand. It simply never silently debits.
        arrangementId = null; arrangementStatus = null;
      }
    }
    return {
      ...dd, arrangementId, arrangementStatus, plan, assessmentId: assessmentId || null,
      pendingVerification: arrangementStatus === 'pending',
    };
  }

  /** Which assessment a resident's direct debit should pay: the one on the named
   *  property, or — when they have exactly one — that one. Ambiguity is left to
   *  staff rather than guessed at: paying the wrong assessment is worse than
   *  a mandate that waits to be attached. */
  private async assessmentForDirectDebit(council: string, p: PortalPrincipal, propertyId?: string | null): Promise<string | null> {
    const list = await this.myAssessments(council, p) as any[];
    // Exactly one, or none. A property can carry more than one assessment, and
    // picking "the first" would start debiting an account the resident never
    // chose. When it is ambiguous the mandate is still recorded and staff attach
    // it — slower, but it is somebody's money.
    const candidates = propertyId ? list.filter((a) => a.propertyId === propertyId) : list;
    return candidates.length === 1 ? candidates[0].id : null;
  }

  /** Cancel one of the resident's OWN direct debits (ownership re-checked). The
   *  linked arrangement is cancelled with it — otherwise "cancel my direct debit"
   *  left the schedule that actually takes the money running. */
  async cancelDirectDebit(council: string, p: PortalPrincipal, ddId: string) {
    await this.assertRatesEnabled(council);
    const own = (await this.tenant.query<any>(council,
      `SELECT arrangement_id AS "arrangementId" FROM property.customer_direct_debit WHERE id=$1 AND customer_id=$2 LIMIT 1`, [ddId, p.customerId]))[0];
    if (!own) throw new ForbiddenException('That direct debit is not on your account');
    /* ====================================================================
     * THE SCHEDULE GOES FIRST, AND A FAILURE IS NOT SWALLOWED.
     *
     * The mandate is a record. The ARRANGEMENT is what takes the money: the
     * overnight direct-debit run selects on `payment_arrangement.status IN
     * ('active','defaulted')` and never looks at the mandate. So the order here
     * is the whole of the safety.
     *
     * This cancelled the mandate first and then cancelled the arrangement with
     * `.catch(() => null)` on the end - which is precisely the bug the comment
     * above this method describes as the reason the arrangement is cancelled at
     * all. If that call threw for any reason, the resident was shown a
     * confirmation and MONEY KEPT LEAVING THEIR BANK ACCOUNT on every run, with
     * the cancellation notice suppressed as well, so there was no second signal.
     * A resident telling the council they cancelled it, and the council's own
     * screen agreeing with them while the debits continued, is about the worst
     * failure this module has.
     *
     * Now: stop the money, then tidy the record. If stopping the money fails,
     * nothing is cancelled and the resident is told plainly, because a resident
     * who has to ring the council is in a far better position than one who
     * believes it is done.
     * ================================================================== */
    if (own.arrangementId) {
      // The resident is named as the actor so the cancellation notice is not sent
      // back to the person who just tapped Cancel — a joint ratepayer still gets it.
      try {
        await this.rates.setArrangementStatus(council, null, own.arrangementId, 'cancelled', { actorCustomerId: p.customerId });
      } catch (e: any) {
        this.log.error(`Could not cancel the payment arrangement behind direct debit ${ddId}: ${e?.message || e}`);
        throw new BadRequestException(
          'We could not stop the payment schedule behind this direct debit, so nothing has been cancelled and your '
          + 'payments will continue. Please contact the council so somebody can stop it for you.');
      }
    }
    const res = await this.customers.cancelDirectDebit(council, null, ddId);
    return { ...res, arrangementId: own.arrangementId || null };
  }

  /** Options for the hardship form: relief types + common hardship causes. */
  hardshipOptions() {
    return {
      reliefTypes: [
        { code: 'payment_plan', label: 'Payment arrangement (pay by instalments)' },
        { code: 'extension', label: 'Extension of time to pay' },
        { code: 'interest_waiver', label: 'Waive interest charges' },
        { code: 'interest_reduction', label: 'Reduce interest charges' },
        { code: 'postponement', label: 'Postpone part of my rates' },
        { code: 'pension_concession', label: 'Pensioner concession' },
        { code: 'write_off', label: 'Write off part of my debt' },
        { code: 'other', label: 'Something else' },
      ],
      causes: ['Loss of income / unemployment', 'Illness or injury', 'Family or domestic circumstances',
        'Significant change in land valuation', 'Business downturn', 'Natural disaster', 'Cost-of-living pressure', 'Other'],
    };
  }

  /** The resident's own hardship applications (their applications only). */
  async myHardship(council: string, p: PortalPrincipal) {
    await this.assertRatesEnabled(council);
    return this.tenant.query(council,
      // The decision fields are returned deliberately. A resident who is declined,
      // or approved on conditions, is entitled to read the reason and the
      // conditions they now have to meet — a bare "Declined" in the app leaves them
      // ringing the council to ask what everyone else can already see on the file.
      // The assessment id comes back so the app can tell which of the resident's
      // accounts already has an application in flight and stop offering it again —
      // the server refuses a second one, and a form that still lists the account is
      // a form that cannot be submitted.
      `SELECT h.id, h.status, h.assessment_id AS "assessmentId",
              h.relief_type AS "reliefType", h.hardship_category AS "hardshipCategory",
              h.reason, h.applied_date AS "appliedDate", h.decision_date AS "decisionDate",
              h.decision_reason AS "decisionReason", h.conditions, h.review_date AS "reviewDate",
              h.amount,
              pr.formatted_address AS "property", ra.assessment_number AS "assessmentNumber"
         FROM property.hardship_application h
         JOIN property.rate_assessment ra ON ra.id=h.assessment_id
         LEFT JOIN property.property pr ON pr.id=ra.property_id
        WHERE h.applicant_customer_id=$1
        ORDER BY h.applied_date DESC, h.created_at DESC`, [p.customerId]);
  }

  /** Lodge a hardship application AS the resident. The assessment must be one of
   *  theirs; the applicant is forced to the signed-in resident; it always starts
   *  as 'applied' for staff to review. Reuses the audited rates hardship save. */
  async lodgeHardship(council: string, p: PortalPrincipal, dto: any) {
    await this.assertRatesEnabled(council);
    if (!dto?.assessmentId) throw new BadRequestException('Choose which property this is about');
    if (!(await this.ownsAssessment(council, p, dto.assessmentId))) {
      throw new ForbiddenException('That assessment is not on your account');
    }
    if (!dto?.reason || !String(dto.reason).trim()) throw new BadRequestException('Please describe your circumstances');
    if (dto?.declarationSigned !== true) throw new BadRequestException('Please confirm the declaration to submit');
    // One open application per account. Somebody anxious enough to be applying for
    // hardship taps Submit again when nothing visibly happens, and each tap used to
    // raise another application — filling the officer's register with copies of the
    // same request and leaving the resident unsure which one is being looked at.
    const open = (await this.tenant.query<any>(council,
      `SELECT 1 FROM property.hardship_application
        WHERE applicant_customer_id=$1 AND assessment_id=$2 AND status IN ('applied','under_review','deferred') LIMIT 1`,
      [p.customerId, dto.assessmentId]))[0];
    if (open) throw new BadRequestException('You already have a hardship application with the council for this account. We will be in touch about it — please contact the council if your circumstances have changed.');
    return this.rates.saveHardship(council, null, {
      assessmentId: dto.assessmentId,
      applicantCustomerId: p.customerId,     // forced — the signed-in resident
      applicant: p.name,
      contactEmail: p.email,
      contactPhone: dto.contactPhone || null,
      hardshipCategory: dto.hardshipCategory || null,
      reliefType: dto.reliefType || 'payment_plan',
      reason: String(dto.reason).trim(),
      incomeItems: Array.isArray(dto.incomeItems) ? dto.incomeItems : [],
      expenseItems: Array.isArray(dto.expenseItems) ? dto.expenseItems : [],
      declarationSigned: true,
      declarationName: dto.declarationName || p.name,
      declarationDate: new Date().toISOString().slice(0, 10),
      privacyConsent: dto.privacyConsent === true,
      status: 'applied',                     // forced — never auto-approved
    });
  }

  // ---- Add a property (a staff-verified CLAIM, never a self-granted link) ----
  /** The resident's own property claims and their status. */
  async propertyClaims(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'properties', 'My Properties is');
    return this.tenant.query(council,
      `SELECT id, address_text AS "addressText", assessment_ref AS "assessmentRef", relationship,
              note, status, review_note AS "reviewNote", created_at AS "createdAt", reviewed_at AS "reviewedAt"
         FROM property.portal_property_claim WHERE customer_id=$1 ORDER BY created_at DESC`, [p.customerId]);
  }

  /**
   * Lodge a claim to have a property added to the resident's account. This does
   * NOT grant any access — it records a pending request for staff to verify
   * ownership before a link is ever created. The resident only sees "pending".
   */
  async submitPropertyClaim(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'properties', 'My Properties is');
    const address = String(dto?.addressText || '').trim();
    if (!address) throw new BadRequestException('Enter the address of the property');
    const rel = ['owner', 'ratepayer', 'agent', 'tenant', 'other'].includes(dto?.relationship) ? dto.relationship : null;
    // Already waiting, or already theirs. A staff-verified claim can take days, and
    // a screen that accepts the same request every time it is tapped fills the
    // officer's review queue with copies of one request while telling the resident
    // nothing new. Both are answered here rather than lodged.
    const pending = (await this.tenant.query<any>(council,
      `SELECT 1 FROM property.portal_property_claim
        WHERE customer_id=$1 AND status='pending' AND lower(btrim(address_text))=lower(btrim($2)) LIMIT 1`,
      [p.customerId, address]))[0];
    if (pending) throw new BadRequestException('You have already asked for that property to be added. It is with the council to verify — you will see the outcome here.');
    const already = (await this.tenant.query<any>(council,
      `SELECT 1 FROM property.resident_property_access a
         JOIN property.property pp ON pp.id=a.property_id
        WHERE a.customer_id=$1 AND lower(btrim(pp.formatted_address))=lower(btrim($2)) LIMIT 1`,
      [p.customerId, address]))[0];
    if (already) throw new BadRequestException('That property is already linked to your account — you can see it under My Properties.');
    return this.tenant.withUser(council, null, async (c) => {
      const r = await c.query(
        `INSERT INTO property.portal_property_claim (account_id, customer_id, address_text, assessment_ref, relationship, note)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [p.accountId, p.customerId, address, dto?.assessmentRef || null, rel, dto?.note || null]);
      // Leave a trail on the customer so staff see the request in the 360 view.
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
         VALUES ('customer',$1,'note','inbound',$2,$3,NULL)`,
        [p.customerId, 'Property claim submitted via resident app',
         `Resident ${p.name} asked to add property: ${address}${rel ? ` (as ${rel})` : ''}. Verify ownership before linking.`]);
      return { id: r.rows[0].id, status: 'pending' };
    });
  }

  // ---- Linking a property yourself (0325) ----------------------------------
  /**
   * The resident's self-declared links and the council's rules for proving the
   * rates account, so the app can ask for the right things. Only their own.
   */
  async myPropertyLinks(council: string, p: PortalPrincipal) {
    await this.assertModuleEnabled(council, 'properties', 'My Properties is');
    const cfg = await this.propertyLinks.settings(council);
    return {
      selfLink: cfg.selfLink,
      ratesProof: cfg.ratesProof,
      links: await this.propertyLinks.myLinks(council, p.customerId),
    };
  }

  /**
   * Add a property. Where the address is one the register can place exactly and
   * the council allows it, the property is linked NOW and the resident can use it
   * straight away; the rates account still waits for the notice to be proved.
   * Where it is not (a typed address, a brand new subdivision, or a council that
   * keeps the staff check), this is the same claim an officer verifies as before.
   */
  async addProperty(council: string, p: PortalPrincipal, dto: any) {
    await this.assertModuleEnabled(council, 'properties', 'My Properties is');
    const linked = await this.propertyLinks.link(council, p, dto || {});
    if (linked) return { mode: 'linked', ...linked };
    const claim = await this.submitPropertyClaim(council, p, {
      addressText: dto?.addressText, relationship: dto?.relationship,
      assessmentRef: dto?.assessmentNumber || dto?.assessmentRef, note: dto?.note,
    });
    return { mode: 'claim', ...claim };
  }

  async verifyPropertyRates(council: string, p: PortalPrincipal, propertyId: string, dto: any) {
    await this.assertModuleEnabled(council, 'properties', 'My Properties is');
    await this.assertRatesEnabled(council);
    return this.propertyLinks.verifyRates(council, p.customerId, propertyId, dto || {});
  }

  async changePropertyRelationship(council: string, p: PortalPrincipal, propertyId: string, dto: any) {
    await this.assertModuleEnabled(council, 'properties', 'My Properties is');
    return this.propertyLinks.changeRelationship(council, p.customerId, propertyId, dto?.relationship);
  }

  async unlinkProperty(council: string, p: PortalPrincipal, propertyId: string) {
    await this.assertModuleEnabled(council, 'properties', 'My Properties is');
    return this.propertyLinks.unlink(council, p.customerId, propertyId);
  }

  // ---- App feedback (the About screen) --------------------------------------
  /** Submit feedback about the app itself (rating + message) as the resident. */
  async submitFeedback(council: string, p: PortalPrincipal, dto: any) {
    const message = String(dto?.message || '').trim();
    if (!message) throw new BadRequestException('Please enter your feedback');
    const rating = dto?.rating != null && dto.rating !== '' ? Math.max(1, Math.min(5, Math.round(Number(dto.rating)))) : null;
    const category = ['suggestion', 'problem', 'compliment', 'other'].includes(dto?.category) ? dto.category : null;
    return this.tenant.withUser(council, null, async (c) => {
      const r = await c.query(
        `INSERT INTO property.portal_feedback (account_id, customer_id, rating, category, message, app_version)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [p.accountId, p.customerId, rating, category, message, dto?.appVersion || null]);
      // Trail on the customer so staff see it in the 360 view.
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
         VALUES ('customer',$1,'note','inbound',$2,$3,NULL)`,
        [p.customerId, `App feedback${rating ? ` (${rating}★)` : ''}`, message]);
      return { id: r.rows[0].id, ok: true };
    });
  }

  // ---- Home summary (the app's landing screen) ------------------------------
  /** A compact summary for the app home: counts for the resident's dashboard. */
  async summary(council: string, p: PortalPrincipal) {
    const [props, reqs, appts, rates, claims] = await Promise.all([
      this.tenant.query<any>(council, `SELECT count(DISTINCT property_id)::int AS n FROM property.resident_property_access WHERE customer_id=$1`, [p.customerId]),
      this.tenant.query<any>(council,
        `SELECT count(*) FILTER (WHERE sr.is_draft=false AND st.is_open) AS open,
                count(*) FILTER (WHERE sr.is_draft=false) AS total,
                count(*) FILTER (WHERE sr.is_draft=true) AS drafts
           FROM property.service_request sr LEFT JOIN property.sr_status st ON st.id=sr.status_id
          WHERE sr.customer_id=$1 AND sr.deleted_at IS NULL`, [p.customerId]),
      this.tenant.query<any>(council,
        `SELECT count(*)::int AS upcoming FROM property.appointment
          WHERE customer_id=$1 AND status IN ('pending_confirmation','confirmed','checked_in') AND end_at >= now()`, [p.customerId]),
      // What the ratepayer owes, over the same CURRENT, RATEPAYING links every
      // rates screen uses. Home is where people decide what to open, and My Rates
      // was the one tile with nothing on it — a ratepayer had to go two screens in
      // to find out whether they owed anything at all.
      //
      // RATEPAYING_ROLES is not decoration here. This tile is the first thing the
      // app draws, and filtering on "any current link" put the landlord's
      // outstanding balance on the tenant's home screen — the same mistake
      // myAssessments was fixed for, in the query that reaches the most people.
      // The two must agree: a figure on Home that opens a rates screen showing
      // nothing is a figure nobody can account for.
      this.tenant.query<any>(council,
        `SELECT count(*)::int AS accounts,
                COALESCE(sum(GREATEST(ra.balance, 0)), 0)::numeric AS owing,
                count(*) FILTER (WHERE ra.balance > 0)::int AS "accountsOwing"
           FROM property.rate_assessment ra
          WHERE ra.is_active
            AND (EXISTS (SELECT 1 FROM property.resident_property_access a
                          WHERE a.property_id=ra.property_id AND a.customer_id=$1 AND a.rates_access)
              OR EXISTS (SELECT 1 FROM property.rate_assessment_property rap
                           JOIN property.resident_property_access a ON a.property_id=rap.property_id AND a.customer_id=$1
                            AND a.rates_access
                          WHERE rap.assessment_id=ra.id))`, [p.customerId]),
      // A property claim waiting on the council is the other thing a resident opens
      // the app to check, and My Properties gave no sign one was in flight.
      this.tenant.query<any>(council,
        `SELECT count(*)::int AS pending FROM property.portal_property_claim
          WHERE customer_id=$1 AND status='pending'`, [p.customerId]),
    ]);
    const r = reqs[0] || {};
    return {
      name: p.name,
      properties: props[0]?.n || 0,
      binDay: await this.nextBinDay(council, p),
      requests: { open: Number(r.open || 0), total: Number(r.total || 0), drafts: Number(r.drafts || 0) },
      appointments: { upcoming: Number(appts[0]?.upcoming || 0) },
      rates: {
        accounts: Number(rates[0]?.accounts || 0),
        accountsOwing: Number(rates[0]?.accountsOwing || 0),
        balanceOwing: Math.round(Number(rates[0]?.owing || 0) * 100) / 100,
      },
      propertyClaims: { pending: Number(claims[0]?.pending || 0) },
    };
  }

  /**
   * THE NEXT BIN DAY, ON THE HOME SCREEN.
   *
   * "Which bin goes out tonight" is the single most asked question of a council
   * app, and it was two taps in: Home, My Properties, then read a free-text
   * word. On the tile it is one glance, which is what somebody wants at nine
   * o'clock on a Sunday night.
   *
   * It answers for the SOONEST collection across the resident's properties and
   * names the address when there is more than one, because "Tomorrow: red lid"
   * is a wrong answer if it is about the investment property in the next
   * suburb.
   *
   * Best effort by design: anything that goes wrong here returns null and the
   * tile falls back to its ordinary wording. A home screen must not fail to
   * draw because a bin round is misconfigured.
   */
  private async nextBinDay(council: string, p: PortalPrincipal): Promise<Record<string, any> | null> {
    try {
      /* Capped. A resident with forty properties is a property manager, and the
         home screen is not where they do that work; the list screen answers for
         all of them. Ordered so the cap is at least deterministic. */
      const ids = await this.tenant.query<any>(council,
        `SELECT DISTINCT a.property_id AS id, pp.formatted_address AS address
           FROM property.resident_property_access a
           JOIN property.property pp ON pp.id = a.property_id
          WHERE a.customer_id = $1
          ORDER BY pp.formatted_address
          LIMIT 5`, [p.customerId]);
      if (!ids.length) return null;

      /* IN PARALLEL. This awaited one property at a time, and each call is about
         seven queries, so a resident with five properties made up to thirty-five
         SEQUENTIAL round trips after the rest of the home screen had already
         come back in parallel. On the most visited screen in the product, for a
         population of a hundred thousand.
         Five at most (the cap above), each independent, so there is nothing to
         serialise and nothing to be careful about. */
      const perProperty = await Promise.all(
        ids.map((row: any) => this.collections.forProperty(council, row.id).catch(() => null)));

      let best: Record<string, any> | null = null;
      for (let i = 0; i < ids.length; i++) {
        const row = ids[i];
        const c = perProperty[i];
        const next = c?.next ?? [];
        if (!next.length) continue;
        const soonest = next.reduce((a: any, b: any) => (b.date < a.date ? b : a));
        if (best && best.date <= soonest.date) continue;
        /* Every bin going out on that same day, not just the first one: "red
           and yellow" and "red" are different nights. */
        best = {
          propertyId: row.id,
          address: row.address,
          date: soonest.date,
          bins: next.filter((n: any) => n.date === soonest.date)
                    .map((n: any) => ({ shortName: n.shortName, lidColour: n.lidColour, lidColourName: n.lidColourName })),
          /* So the tile can say WHICH property when the resident has several,
             and stay quiet when they have one. */
          ofProperties: ids.length,
        };
      }
      return best;
    } catch { return null; }
  }
}
