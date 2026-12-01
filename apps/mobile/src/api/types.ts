/** Shapes returned by the LGERP resident portal API (see apps/api/src/portal). */

export interface PortalAccount {
  accountId: string;
  customerId: string;
  customerNumber?: string | null;
  name: string;
  /** Trading name, asked for once "Registered for GST" is ticked (crm-2026-11-05c). */
  businessName?: string | null;
  firstName?: string | null;
  middleNames?: string | null;
  lastName?: string | null;
  titleCode?: string | null;
  title?: string | null;
  phone?: string | null;
  mobile?: string | null;
  email?: string | null;
  loginEmail?: string | null;
  emailVerified?: boolean;
  isPensioner?: boolean;
  /**
   * Elected member. Decides whether the app offers Councillor Requests at all —
   * presentation only: every councillor endpoint re-checks the same flag on the
   * server, so hiding the menu is a convenience, not the access control.
   */
  isCouncillor?: boolean;
  isMayor?: boolean;
  receiveEmailNotifications?: boolean;
  customData?: Record<string, any> | null;
}

export interface AuthResult {
  token: string;
  account: PortalAccount;
}

/**
 * What a sign-in answers with when the account carries a second factor.
 *
 * The password was right and there is still NO session: what comes back is a
 * short-lived challenge, which is not a bearer token and will not open a single
 * endpoint. The app shows the code box and sends the challenge back with the six
 * digits. A resident who has not turned two-factor on never sees this shape at
 * all, and gets an AuthResult exactly as before.
 */
export interface MfaChallenge {
  mfaRequired: true;
  challenge: string;
  expiresInMinutes: number;
}

/**
 * Sign-up or sign-in when the council requires the email address confirmed
 * first (crm-2026-11-05c). No session yet: the app shows the code box and sends
 * the ticket back with the six digits to /api/portal/register/verify.
 */
export interface EmailVerification {
  verificationRequired: true;
  verifyTicket: string;
  to: string;
  message: string;
}

/** GET /api/portal/mfa — the resident's own sign-in and security settings. */
export interface SecurityStatus {
  enabled: boolean;
  enabledAt?: string | null;
  enrolling: boolean;
  recoveryCodesLeft: number;
  emailVerified: boolean;
  email: string;
  /** Said by the server, so the app cannot disagree with it: no council forces this. */
  required: boolean;
  note: string;
}

/** GET /api/portal/step-up — whether this session has been proved recently. */
export interface StepUpState {
  stepped: boolean;
  goodForMinutes: number;
  canUsePassword: boolean;
  canUseCode: boolean;
  protects: Record<string, string>;
}

/** One line of the resident's own security history. */
export interface SecurityEvent {
  event: string;
  at: string;
  detail?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * What POST /api/auth/password-check answers with.
 *
 * `policy` is the council's rules, so a screen can state them before anybody
 * types rather than refusing afterwards. `strength` is present only when a
 * candidate password was sent, and comes from the same code that decides
 * whether it may be saved — so the meter and the server can never disagree.
 */
export interface PasswordPolicy {
  minLength: number;
  maxLength: number;
  commonPasswordsBlocked: number;
  rules: string[];
  notRequired: string[];
}
export interface PasswordVerdict {
  ok: boolean;
  reasons: string[];
  message: string | null;
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  /** Always a suggestion, never a demand — and empty once the answer is good. */
  hint: string;
}
export interface PasswordCheck {
  policy: PasswordPolicy;
  strength?: PasswordVerdict;
}

export interface Principal {
  accountId: string;
  customerId: string;
  email: string;
  name: string;
}

/** One kerbside collection, as a resident reads it. */
export interface BinCollection {
  date: string;              // ISO date, the day it actually goes out
  binTypeId: string;
  code: string;
  name: string;
  shortName: string;
  lidColour: string;
  lidColourName: string;     // the colour in words, for anyone who cannot see it
  goesIn?: string | null;
  keepOut?: string | null;
  movedFrom?: string | null; // set only where it differs from the ordinary rule
  changeReason?: string | null;
}

export interface PortalProperty {
  linkId: string;
  role: string;
  isCurrent: boolean;
  residentialStatus?: string | null;
  propertyId: string;
  propertyNumber?: string | null;
  address: string;
  zoning?: string | null;
  zoningCode?: string | null;
  binCollectionDay?: string | null;
  collectionZone?: string | null;
  /* The real answer, one per bin, from the council's rounds. The two free-text
     fields above are what a council typed on the property record before there
     were rounds, and they stay as the fallback: an install that has not set up
     kerbside collections yet must not lose the word it already had. */
  nextCollections?: BinCollection[];
  collectionZoneName?: string | null;
  serviceTypeName?: string | null;
  /* Build 36: the property's scheduled kerbside clean-up dates (YYYY-MM-DD), this year on. */
  cleanupDates?: string[];
  title?: string | null;
  ratesBalance?: number | string | null;
  /* Since 0325. Whether THIS resident sees the rates account for the property
     (an owner or agent who has proved the notice, or the council's own record
     names them as a ratepayer), where the link came from, and for a link they
     made themselves, where the rates proof stands. */
  ratesAccess?: boolean;
  linkSource?: 'council' | 'self';
  ratesStatus?: 'verified' | 'unverified' | 'not_applicable' | 'locked' | 'staff_check';
  ratesLockedUntil?: string | null;
  ratesFailedAttempts?: number | null;
}

export interface ServiceRequest {
  id: string;
  referenceNumber: string;
  description?: string | null;
  type?: string | null;
  typeId?: string | null;
  category?: string | null;
  status?: string | null;
  statusCode?: string | null;
  stage?: string | null;
  color?: string | null;
  isFinal?: boolean;
  isDraft?: boolean;
  priority?: string | null;
  property?: string | null;
  propertyId?: string | null;
  location?: string | null;
  /**
   * The privacy-safe stand-in for a location the resident may not be told
   * exactly ("At this location", "Nearby"). It is on the wire for every
   * de-identified row, and for those rows it is the ONLY location there is, so
   * a screen that does not read it shows a dash. It was declared on
   * DuplicateMatch alone, which is why two screens reached it through a local
   * cast; it is a property of a service request, so it is declared here.
   */
  locationLabel?: string | null;
  receivedDate?: string | null;
  dueDate?: string | null;
  finalisedDate?: string | null;
  overdue?: boolean;
  rating?: number | null;
  alsoReported?: boolean;
  hasPhoto?: boolean;
  /**
   * A small image inlined as a data URL, for the card thumbnail. Present when
   * the server has one small enough to send inline — since the upload path
   * started extracting the camera's own EXIF thumbnail that is most photos, but
   * never all of them (a large PNG screenshot has no embedded thumbnail to lift,
   * and neither does anything uploaded before that existed).
   */
  thumb?: string | null;
  /**
   * A short-lived signed PATH to the full photo, set whenever the request has a
   * photo at all — including when `thumb` is set, so a screen may use either.
   * It carries a ticket rather than needing an Authorization header, which is
   * the whole reason it exists: an <Image> on the web build cannot send one.
   * Join it to the API base with portal.requestPhotoUri before use; rendered raw
   * it resolves against the app's own static server and quietly yields HTML.
   */
  photoUrl?: string | null;
  /** How many photographs are on the report. */
  photoCount?: number;
  /** A signed link per photograph, in the order the resident chose them. The
   *  single `photoUrl` above is the first of these, kept because a PWA can
   *  serve a resident a cached build that reads only that one. */
  photoUrls?: string[];
}

export interface DuplicateMatch {
  id: string;
  referenceNumber: string;
  type?: string | null;
  location?: string | null;
  status?: string | null;
  stage?: string | null;
  receivedDate?: string | null;
  reports: number;
  proximity: 'same' | 'nearby';
  distanceLabel: string;
  locationLabel?: string | null;   // privacy-safe relative position for others' reports
  mine?: boolean;   // true if this is the querying resident's own request
}

export interface DuplicateCheckResult {
  matches: DuplicateMatch[];
  count: number;
}

/** Which resident-app modules are enabled (missing key = enabled), and WHERE
 *  each one is offered (missing key = both places).
 *
 *  The two are deliberately separate. `modules` is access: a module that is off
 *  has its endpoints refused server-side. `placement` is presentation only: a
 *  module shown in the menu and not on the home screen is fully usable, its
 *  notifications arrive and its deep links open. Folding them together would
 *  make "not on the home screen" close a door, which is not what a council
 *  means by it. */
export interface AppConfig {
  modules: Record<string, boolean>;
  placement?: Record<string, { home: boolean; menu: boolean }>;
  /** Where the map picker opens when nothing better is known (build 33). */
  map?: { lat: number; lng: number; zoom: number } | null;
}

/* ===========================================================================
 * THE COUNCIL'S OWN MENU.
 *
 * The labels, sub-lines, order and section headings in this app used to be
 * compiled into it — a fixed MENU array in components/AppHeader.tsx and a fixed
 * set of tiles in screens/HomeScreen.tsx. A council that wanted "Concierge"
 * called something else, or wanted one of its own published forms on the home
 * screen rather than two taps down inside Council Forms, needed a new build of
 * this app: an export and a repackage of the PWA, or a store resubmission and a
 * review for an App Store build.
 *
 * /api/portal/nav is how that stopped being true. It carries the entries a
 * council has composed in the staff Navigation screen, and there are two kinds:
 *
 *   kind 'module'   CHANGES something already here. `key` is a resident module
 *                   key ('rates', 'appointments'), and the label, sub-line,
 *                   section and order replace the ones in this bundle. WHERE it
 *                   shows is NOT decided here — that is the placement map on
 *                   AppConfig, so there is exactly one answer to that question.
 *                   `home` is therefore null on these.
 *
 *   'form' / 'url'  ADDS something. A published form, or a web link.
 *
 * WHAT NEVER ARRIVES IN HERE IS A ROUTE. navigation/RootNavigator.tsx explains
 * at length why a screen name from outside the app is checked against an
 * allow-list rather than trusted, and a menu typed by staff into a database is
 * outside the app. So a 'module' entry carries a key, this app matches it
 * against its own registry of destinations, and a key this build does not know
 * is SKIPPED rather than drawn — which is also what makes an older installed
 * app safe to leave alone when the server learns a new module.
 * ======================================================================== */
export type ResidentNavTarget =
  | { kind: 'module'; key: string }
  | { kind: 'form'; key: string }
  | { kind: 'url'; url: string };

export interface ResidentNavItem {
  id: string;
  label: string;
  /** The line under the label on a home tile. Null means use the app's own. */
  sub: string | null;
  /** Which home-screen heading it belongs under. Null means the app's own. */
  section: string | null;
  /** An icon name. Checked against this build's glyphs before it is drawn. */
  icon: string | null;
  order: number;
  /** Also a home-screen tile. Null on a 'module' entry — see above. */
  home: boolean | null;
  target: ResidentNavTarget;
}

export interface ResidentNav { items: ResidentNavItem[] }

/** A resident-editable custom field on the Account screen (designed by staff). */
export interface AccountField {
  code: string;
  label: string;
  dataType: string;
  fieldGroup: string | null;
  displayOrder: number;
  readonly: boolean;
  options?: Array<{ code: string; label: string }>;
  /**
   * Set when staff marked the field mandatory. The save endpoint validates every
   * custom field it is sent against the same metadata and refuses the WHOLE save
   * if a mandatory one is blank — so a screen that does not know which those are
   * offers a Save button that cannot succeed, on a form where nothing looks wrong.
   */
  required?: boolean;
  /** The council's own hint text for the field, shown under it. */
  helpText?: string | null;
  /** Longest value the save will accept, so the input can stop rather than fail. */
  maxLength?: number | null;
}


// ---- Venue booking (resident self-service) ----
export interface VenueField { fieldKey: string; label: string; fieldType: string; options: string[]; isRequired?: boolean }
export interface Venue {
  id: string; name: string; description?: string | null; locationText?: string | null;
  capacity?: number | null; amenities: string[]; heroImage?: string | null; facilityType?: string | null; category?: string | null;
  hourlyRate?: number | null; dailyRate?: number | null; sessionRate?: number | null; bondAmount?: number | null;
  feeTaxable?: boolean; minHours?: number | null; requiresApproval?: boolean; tentativeEnabled?: boolean;
  hireConditions?: string | null; accessNotes?: string | null; fields?: VenueField[];
  applicationFee?: number; insuranceFee?: number; minPublicLiability?: number | null;
  /** How many days' notice this venue needs. Which DATES are bookable comes from
   *  `venueOpenings`, which applies this rule together with the venue's opening
   *  days — the number is here to explain that answer, not to be re-applied. */
  minNoticeDays?: number;
  /** Whether THIS resident may place a provisional hold, and for how long. The
   *  council policy and the venue's override are resolved server-side. */
  tentative?: { enabled: boolean; holdHours: number };
}
/** Which dates a venue can be booked on, and why not when it can't — the answer the
 *  wizard's date step is built from, so it never offers a date the booking refuses. */
export interface VenueOpeningDay { date: string; weekday: string; bookable: boolean; reason: string | null; openTime: string | null; closeTime: string | null }
export interface VenueOpenings {
  venueId: string; minNoticeDays: number; minHours: number | null; earliestDate: string;
  hoursConfigured: boolean; days: VenueOpeningDay[];
}
/** The start times a venue will accept on one date, with why there are none. */
export interface VenueTimes { slots: VenueTimeSlot[]; allSlots: VenueTimeSlot[]; closed?: boolean; reason?: string | null; openTime?: string | null; closeTime?: string | null }
export interface VenueQuote { hours: number; hireFee: number; bondAmount: number; feeTaxable: boolean; pricedFrom?: string }
export interface FeeLine { label: string; qty: number; amount: number; gst: number; gstApplies: boolean; note?: string }
export interface VenueCosts {
  hireFee: number; supervisionFee: number; bondAmount: number; feeTaxable: boolean;
  applicationFee: number; insuranceFee: number; total: number; grandTotal: number; totalGst: number;
  hours: number; minPublicLiability?: number | null;
  feeCategoryId?: string | null; feeCategoryName?: string | null; lines: FeeLine[];
}
export interface FeeCategory { id: string; code?: string; name: string; hourlyRate: number; supervisionRate: number; taxable?: boolean; sortOrder?: number; isActive?: boolean }
export interface VenueTimeSlot { start: string; end: string; startAt: string; endAt: string; taken?: boolean }
export interface VenueAvailability { available: boolean; conflicts: any[] }
/** Public-liability insurance document a hirer uploads at the Additional-Details step. */
export interface InsuranceDoc { filename?: string; contentType?: string; dataBase64: string }
export interface Recurrence { frequency: 'daily' | 'weekly' | 'monthly'; interval?: number; daysOfWeek?: number[]; count?: number; until?: string }
export interface VenueLookups { venueTypes?: string[]; eventTypes: string[]; facilityTypes: string[] }
export interface VenueBooking {
  id: string; bookingNumber: string; status: string; eventName?: string | null;
  startAt: string; endAt: string; rateBasis?: string; hireFee?: number | null; bondAmount?: number | null;
  bondStatus?: string | null; feeInvoiceId?: string | null; holdExpiresAt?: string | null; seriesId?: string | null;
  venue?: string | null; venueId?: string | null; contactName?: string | null; contactPhone?: string | null;
  venueImage?: string | null;
}
export interface VenueBookingInvoice { total: number; balance: number; paid: number; status: string; invoiceNumber: string }

export interface VenueBookingDetail extends VenueBooking {
  finance?: {
    invoice?: VenueBookingInvoice | null;
    /** A supplementary invoice raised when an already-paid booking's price rose.
     *  Without it the app showed the primary invoice's $0.00 balance next to a
     *  live Pay button. */
    extraInvoice?: VenueBookingInvoice | null;
    /** What is actually owed across both invoices — the number to pay. */
    outstanding?: number;
    payments?: any[];
    canPay?: boolean;
    /** WHY NOT, when canPay is false. Written by the server so it can name the
     *  council's own process (a booking waiting for approval, a hold not yet
     *  confirmed, a booking that is not going ahead) rather than this app
     *  guessing it from a status. Null when there is nothing to explain. */
    payClosedReason?: string | null;
    /** The booking is lodged and with the council. Separated from the sentence
     *  above so the app can choose how to present it without parsing prose. */
    awaitingApproval?: boolean;
  };
  /** What the council decided and why — a declined or conditionally-approved
   *  booking has to be able to explain itself to the person who made it. */
  decisionNotes?: string | null;
  conditions?: string | null;
  cancelReason?: string | null;
  fields?: VenueField[];
}


/**
 * Another organisation that owns something inside the council's area, as the
 * council itself recorded it.
 *
 * There is no email and no notes field here, and that is the server's answer
 * rather than an omission in this file: the register's internal notes, and the
 * lodgement mailbox an officer refers through, are not part of a resident's
 * answer. See ReferralService.authorityForResident for why.
 */
export interface ReferralAuthority {
  id: string;
  code?: string;
  name: string;
  /** What they look after, in the council's own words. */
  responsibility?: string | null;
  phone?: string | null;
  /** The number that matters at two in the morning. */
  afterHoursPhone?: string | null;
  website?: string | null;
  /** Their own reporting page, where they have one. */
  reportUrl?: string | null;
  /**
   * WHEN this one applies, written by the council and shown to the resident so
   * THEY can tell which it is: "if the light is on a State road or a motorway".
   * Null means it always applies to this type.
   */
  appliesWhen?: string | null;
}

export interface ServiceRequestType {
  id: string;
  code?: string;
  name: string;
  publicDescription?: string | null;
  isPublic?: boolean;
  selectable?: boolean;
  category?: string | null;
  categoryId?: string | null;
  icon?: string | null;
  locationMode?: string | null;
  /**
   * Whether choosing this opens a form.
   *
   * The catalogue now carries two kinds of row. Most are things the council
   * takes, and lodgeable is true. A few are things it does NOT take but has
   * named an authority for, so that a resident looking for "water main leak"
   * finds it rather than concluding the app is no use — those come back with
   * lodgeable false and referTo filled in, and choosing one shows who to ring
   * instead of a form.
   *
   * Read this rather than testing referTo: a council whose register was briefly
   * empty would otherwise have its referral rows rendered as forms.
   */
  lodgeable?: boolean;
  referTo?: ReferralAuthority[];
  /** The council's own wording for the person reporting it, where it wrote any. */
  instructions?: string | null;
}

export interface TimelineEntry {
  kind: 'status' | 'comment';
  at: string;
  author: string;
  authorKind: 'customer' | 'council';
  body: string;
  image?: string | null;
}

export interface ServiceRequestDetail extends ServiceRequest {
  description?: string | null;
  /**
   * Always null now. This used to be the reported photo inlined as a base64 data
   * URL, which turned a 4 MB photo into roughly 5.4 MB of JSON for one screen.
   * The picture comes through `photoUrl` instead (inherited from
   * ServiceRequest) — the same short-lived signed link the list card uses. Kept
   * in the type deliberately, so that a screen still reading it is a visible
   * mistake rather than a silently blank image.
   */
  photo?: string | null;
  intake?: { label: string; value: string }[];
  /**
   * The saved answers keyed by fieldKey, as opposed to the `intake` label/value
   * pairs above, which exist to be read. The draft editor needs these: it has to
   * put every saved answer back into the form, including any belonging to a
   * question it is not currently showing, or a re-save quietly drops them.
   */
  intakeData?: Record<string, unknown> | null;
  /** Which KIND of location the request was saved with (`address`,
   *  `linked_property`, and the rest of the council's list). The draft editor
   *  reselects it so the form asks the same question it asked last time. */
  locationKind?: string | null;
  /**
   * Present only where the row carries a category id of its own; the service
   * request detail returns the category NAME. The wizard groups its type
   * catalogue by whichever of the two it is given, so the draft editor reads
   * this first and falls back to `category`.
   */
  categoryId?: string | null;
  timeline?: TimelineEntry[];
  canComment?: boolean;
  canRate?: boolean;
  /** They have already rated this one; a further rating replaces it. */
  rated?: boolean;
  /**
   * This request was lodged by SOMEBODY ELSE and the resident only added their
   * own report to it. The server de-identifies the record in that case —
   * `photo` is null, `intake` empty, `canComment` and `canRate` false — so the
   * detail screen has to explain those absences rather than render what looks
   * like a half-broken record.
   */
  corroborated?: boolean;
}

export interface LocationType {
  code: string;
  label: string;
  input: 'property' | 'address' | 'street' | 'suburb' | 'asset' | 'none' | string;
  sortOrder?: number;
}

/** The location rule for ONE request type, as the server states it: which kinds
 *  of location it accepts, whether one is compulsory, and which to preselect.
 *  The wizard renders this instead of deciding for itself. */
export interface TypeLocations {
  typeId: string;
  locationMode: 'required' | 'optional' | 'none' | string;
  required: boolean;
  options: LocationType[];
  defaultCode: string | null;
}

export interface IntakeField {
  fieldKey: string;
  label: string;
  fieldType: 'text' | 'textarea' | 'number' | 'date' | 'select' | 'phone' | 'checkbox' | string;
  options: string[];
  isRequired?: boolean;
  helpText?: string | null;
}

export interface AiExtractResult {
  engine: 'llm' | 'heuristic';
  fields: Record<string, any>;
  address?: string | null;
  description: string;
}

/**
 * What the AI made of a resident's plain-words description. Nothing here has
 * been created: this is a reading of the sentence, for the resident to check.
 *
 * `notLodgeableOnline` is the honest answer to the case that caused a bee swarm
 * to be filed as overgrown vegetation. The best reading of the words is a
 * request type this council does not take online, so instead of quietly
 * substituting one it does take, the server names the service and says what to
 * do. `build` is which API build read the sentence, shown to the resident so a
 * report about a wrong answer can be traced to a build in one glance.
 */
export interface AiCreateResult {
  engine: 'llm' | 'heuristic' | string;
  build?: string;
  description: string;
  descriptionOriginal?: string;
  typeId: string | null;
  typeName: string | null;
  category: string | null;
  categoryId: string | null;
  confident: boolean;
  /**
   * `authorities` is who DOES look after it, when the council has said. Empty
   * when it has not, and then `instructions` is the honest fallback ("please
   * phone the council"). More than one means the council named a condition
   * against each, and the resident picks — which is what the customer service
   * officer would ask them on the phone.
   */
  notLodgeableOnline?: { typeName: string; category: string | null; instructions: string; authorities?: ReferralAuthority[] } | null;
  candidates: Array<{ typeId: string; typeName: string }>;
  address: string | null;
  addressCandidates?: string[];
  locationKind: string | null;
  fields: Record<string, unknown>;
}

export interface UploadImage {
  dataBase64: string;
  contentType: string;
  filename: string;
  /** A small JPEG preview drawn on the phone (web), used when the photo has none. */
  thumbBase64?: string;
}

export interface ScreenListItem {
  key: string;
  name: string;
  screenType: string;
  version: number;
}

export interface ScreenDef {
  key: string;
  name: string;
  screenType: string;
  version: number;
  layout: any;
  rules: any[];
}

export interface HomeSummary {
  name: string;
  properties: number;
  requests: { open: number; total: number; drafts: number };
  appointments?: { upcoming: number };
  /** What the ratepayer owes across their own accounts, so the My Rates tile can
   *  say so on the Home screen instead of making them open it to find out. */
  rates?: { accounts: number; accountsOwing: number; balanceOwing: number };
  /** "Add a property" requests still with the council. Badged on My Properties so
   *  a resident waiting on a claim can see it has not been forgotten. */
  propertyClaims?: { pending: number };
  /** The soonest collection across the resident's properties, so Home can answer
   *  "which bin goes out tonight" without being opened twice. Null where the
   *  council has no rounds set up, or the resident has no serviced property. */
  binDay?: {
    propertyId: string;
    address: string;
    date: string;
    bins: Array<{ shortName: string; lidColour: string; lidColourName: string }>;
    ofProperties: number;
  } | null;
}

export interface PortalAppointment {
  id: string;
  appointmentNumber: string;
  subject?: string | null;
  host?: string | null;
  hostTitle?: string | null;
  location?: string | null;
  startAt: string;
  endAt: string;
  status: string;
}

/** Somebody a resident can ask to meet, and when they are available. The days and
 *  hours come from the council's own configuration; the app shows them and asks
 *  `appointmentHostTimes` for the actual slots rather than inventing a timetable. */
export interface AppointmentHost {
  id: string; name: string; title?: string | null;
  availableDays?: number[];        // ISO weekdays, 1=Mon … 7=Sun
  availableFrom?: string; availableTo?: string;
  slotMinutes?: number; minNoticeHours?: number;
}
export interface AppointmentSlot { start: string; end: string; startAt: string; endAt: string; taken: boolean }
export interface AppointmentTimes {
  hostId: string; host: string; date: string; durationMinutes: number; slotMinutes: number;
  availableFrom: string; availableTo: string; availableDays: number[]; minNoticeHours: number;
  slots: AppointmentSlot[]; reason: string | null;
}

/** A councillor request type, as offered in the app's type picker. */
export interface CouncillorRequestType {
  id: string;
  name: string;
  category?: string | null;
  description?: string | null;
  /** Guidance shown above the form; council-configurable per type. */
  instructions?: string | null;
  slaMinutes?: number | null;
  /** Whether this type wants the place it concerns: 'required' | 'optional' |
   *  'none'. The form shows a location field for the first two. */
  locationMode?: 'required' | 'optional' | 'none' | string;
}

/** A rates account as the resident sees it. */
export interface RatesAssessment {
  id: string;
  assessmentNumber: string;
  property?: string | null;
  propertyId?: string | null;
  balance: number;
  currentLevy?: number;
}

/** What this council accepts, and what the ratepayer owes. Councils configure
 *  their own payment methods, so the app asks rather than assuming — a council
 *  with card payments switched off must not show a Pay button that fails at the
 *  end of the form. */
export interface RatesPaymentOptions {
  assessments: RatesAssessment[];
  totalOwing: number;
  canPayByCard: boolean;
  cardSurchargePct: number;
  bpay?: { billerCode: string | null } | null;
  otherMethods?: { auspost: boolean; centrepay: boolean; eft: boolean; directDebit: boolean };
  instalments?: string | null;
}

/** A rates receipt. `amount` clears the assessment; `surcharge` is the card
 *  company's fee, charged to the cardholder and never credited against rates. */
export interface RatesReceipt {
  id: string;
  receiptNumber: string;
  assessmentId?: string;
  assessmentNumber?: string;
  address?: string | null;
  amount: number;
  surcharge?: number;
  charged?: number;
  balanceAfter?: number;
  tenderType?: string;
  cardType?: string | null;
  cardLast4?: string | null;
  channel?: string;
  reference?: string | null;
  receiptDate?: string;
  status?: string;
}

/**
 * What is owing on one of the resident's own permits.
 *
 * `outstanding` is the sum of the permit's UNPAID fees, so a permit part
 * receipted at the counter shows what is actually left rather than the headline
 * fee. `canPay` is the server's decision and not the app's: a cancelled permit,
 * or one with nothing left owing, comes back false and the screen offers no
 * card form at all rather than one that fails at the end.
 *
 * A permit fee is paid in full. There is no part-payment here, which is the one
 * way this differs from rates: a half-paid permit is not issued, so paying half
 * of one buys the resident nothing and leaves them chasing the rest.
 */
/* ---- MY ANIMALS -----------------------------------------------------------
 * The owner's view of their own animal, and it is narrower than an officer's on
 * two axes that matter. There is no incident: a dog attack report names an
 * injured person and often a child, with their injuries, and none of that is
 * the dog owner's to read even about their own dog. And there is no pound: an
 * animal in a pound is a conversation to have with a person, so what the screen
 * carries instead is the pound's name and telephone number. */
export interface ResidentAnimal {
  id: string;
  animalNumber: string;
  species: string;
  name?: string | null;
  breed?: string | null;
  colour?: string | null;
  sex?: string | null;
  isDesexed: boolean;
  microchipNumber?: string | null;
  dateOfBirth?: string | null;
  status: string;
  keptAt?: string | null;
  /** Registered FOR LIFE. Not the same question as identified: a microchip is
   *  implanted by twelve weeks, registration happens by six months. */
  isRegistered: boolean;
  registeredOn?: string | null;
  /** An annual permit, which only a cat that is not desexed and a declared
   *  dangerous or restricted dog need. Null for everything else. */
  permitExpiresOn?: string | null;
  declaredAs?: string | null;
  outstanding: number;
}

export interface ResidentAnimalDetail extends ResidentAnimal {
  desexedDate?: string | null;
  microchipImplantedDate?: string | null;
  registrations: Array<{
    id: string; kind: string; categoryCode: string; amount: number;
    startsOn: string; expiresOn?: string | null; status: string;
    chargeNumber?: string | null; amountPaid: number; outstanding: number;
  }>;
  /** The declaration and, more to the point, WHAT THE OWNER MUST DO about it:
   *  an enclosure, a collar, signage and desexing by a date. An owner who
   *  cannot see the date is an owner who misses it and is then fined for
   *  missing it. The council's grounds and notes are not here. */
  declaration?: {
    declarationType: string; stage: string;
    declaredDate?: string | null; objectionClosesOn?: string | null;
    desexingRequiredBy?: string | null;
    enclosureRequired: boolean; enclosureCompliant?: boolean | null;
    collarIssuedOn?: string | null; signageDisplayed?: boolean | null;
  } | null;
  poundName?: string | null;
  poundPhone?: string | null;
  /** What the council tells an owner about the register it does not run. */
  carWording: string;
}

/** What is owed on one animal. A surcharge DOES apply here, unlike on a penalty
 *  notice: a penalty is fixed by regulation so a council may not collect more
 *  than it, while a registration is a fee for a service and recovering the
 *  merchant fee on it is ordinary. It is shown before the card form. */
export interface AnimalFees {
  animalId: string;
  animalNumber: string;
  name?: string | null;
  lines: Array<{
    registrationId: string; kind: string; categoryCode: string;
    feeChargeId: string; chargeNumber?: string | null;
    amount: number; amountPaid: number; outstanding: number;
  }>;
  outstanding: number;
  canPay: boolean;
  whyNot?: string | null;
  cardSurchargePct: number;
  surcharge: number;
  totalToCharge: number;
}

export interface AnimalReceipt {
  ok: boolean;
  animalNumber: string;
  amount: number;
  surcharge: number;
  charged: number;
  councilReceipt?: string | null;
  cardType?: string | null;
  cardLast4?: string | null;
}

/* ---- REGULATORY ORDERS AND NOTICES ---------------------------------------
 * The RECIPIENT'S view of an order, and it is narrower than an officer's in one
 * way that matters more than all the others: THERE IS NOTHING HERE ABOUT
 * WHOEVER REPORTED THE MATTER. An order very often begins with a neighbour's
 * report; the register keeps the link to that service request for the council's
 * own file, and no resident route reads it, because a recipient who can see
 * which request produced the order against them can work out who reported them.
 *
 * There is also nothing from the service records, which name every party the
 * council served including the builder and the certifier, and nothing from the
 * officer's internal file note. What a recipient actually needs is the order's
 * own two dates, and those are here. */
export interface ResidentOrder {
  id: string;
  orderNumber: string;
  /** intention (proposed) | given | not_given | withdrawn | revoked | set_aside */
  stage: string;
  compliance?: string | null;
  act: string;
  provision?: string | null;
  orderTypeName: string;
  locationText?: string | null;
  intentionServedAt?: string | null;
  representationsCloseOn?: string | null;
  /** Whether the period for representations is still open TODAY, worked out on
   *  the server so the app and the register cannot disagree about it. */
  representationsOpen: boolean;
  givenAt?: string | null;
  complyBy?: string | null;
  isEmergency: boolean;
  outstanding: number;
}

export interface ResidentOrderDetail extends ResidentOrder {
  requiresWhat?: string | null;
  recipientName: string;
  recipientRole?: string | null;
  /** The circumstances, the terms and the reasons. All three were on the
   *  document served on this person, so there is nothing to withhold, and an
   *  app that showed only "an order was given" would make them ring the council
   *  to be read their own order back. */
  grounds?: string | null;
  terms?: string | null;
  reasons?: string | null;
  /** At the proposal stage `terms` carries the terms AS PROPOSED, and this says
   *  so, because somebody reading proposed terms as final ones will do the work
   *  before they had to. */
  isProposal: boolean;
  emergencyGrounds?: string | null;
  canMakeRepresentation: boolean;
  modificationDetail?: string | null;
  extendedTo?: string | null;
  extensionReason?: string | null;
  compliedAt?: string | null;
  withdrawnAt?: string | null;
  withdrawalReason?: string | null;
  revokedAt?: string | null;
  revocationReason?: string | null;
  notGivenAt?: string | null;
  notGivenReason?: string | null;
  appealLodgedAt?: string | null;
  appealOutcome?: string | null;
  representations: Array<{
    id: string; channel: string; madeAt: string; detail: string; isLate: boolean;
    consideredAt?: string | null; considerationNote?: string | null;
  }>;
  inspections: Array<{ inspectedOn: string; found: string; detail?: string | null }>;
  work: Array<{
    description: string; carriedOutOn: string; cost: number;
    chargeNumber?: string | null; outstanding: number;
  }>;
  appealWindowDays?: number | null;
  appealWording?: string | null;
  recoveryWording?: string | null;
}

export interface OrderFees {
  orderId: string;
  orderNumber: string;
  lines: Array<{
    workId: string; description: string; feeChargeId: string;
    chargeNumber?: string | null; amount: number; amountPaid: number; outstanding: number;
  }>;
  outstanding: number;
  canPay: boolean;
  whyNot?: string | null;
  cardSurchargePct: number;
  surcharge: number;
  totalToCharge: number;
}

export interface OrderReceipt {
  ok: boolean;
  orderNumber: string;
  amount: number;
  surcharge: number;
  charged: number;
  councilReceipt?: string | null;
  cardType?: string | null;
  cardLast4?: string | null;
}

/* ---- REGULATED PREMISES ---------------------------------------------------
 * The PROPRIETOR'S view of their own premises, and it is wider than you might
 * expect in one place and narrower in another.
 *
 * WIDER: the findings are here, each with the points it cost and whether it was
 * critical. That is not generosity, it is what the business was already given —
 * the officer leaves the report on the premises — and the whole of the scheme
 * rests on a proprietor being able to see what cost them the points. A screen
 * showing "3 stars" and nothing else would make the only route to an answer a
 * telephone call, inside a window measured in days.
 *
 * NARROWER: there is no `officerName`, on the same reasoning as an order and a
 * penalty notice. The finding and the date are what the business needs, and the
 * name of the person who wrote it is how an argument about a score becomes an
 * argument about a person. The council's internal file note is not here either.
 *
 * AND THERE IS NOTHING ABOUT ANY OTHER BUSINESS. Every read is scoped to the
 * signed-in proprietor's customer_id. The list of ratings a council may publish
 * is prepared on the staff side and published by the council itself; no resident
 * route returns it, because an endpoint that gave back every premises in the
 * area would be a public register wearing a login. */
export interface ResidentPremises {
  id: string;
  premisesNumber: string;
  tradingName: string;
  premisesKind: string;
  status: string;
  address?: string | null;
  inRatingScheme: boolean;
  ratingInspectionId?: string | null;
  stars?: number | null;
  ratingBand?: string | null;
  ratedOn?: string | null;
  certificateIssued: boolean;
}

export interface ResidentPremisesFinding {
  areaCode: string;
  detail: string;
  points: number;
  isCritical: boolean;
  rectifyBy?: string | null;
  rectifiedOn?: string | null;
}

export interface ResidentPremisesInspection {
  id: string;
  inspectionNumber: string;
  kind: string;
  announced: boolean;
  inspectedOn: string;
  points: number;
  criticalFailure: boolean;
  stars?: number | null;
  ratingBand?: string | null;
  detail?: string | null;
  certificateIssuedAt?: string | null;
  certificateReturnedAt?: string | null;
  ratingSupersededAt?: string | null;
  nextDueOn?: string | null;
  findings: ResidentPremisesFinding[];
}

export interface ResidentPremisesReview {
  id: string;
  inspectionId: string;
  requestedAt: string;
  ground: string;
  submission: string;
  decidedAt?: string | null;
  outcome?: string | null;
  newStars?: number | null;
  reasons?: string | null;
}

export interface ResidentPremisesDetail extends ResidentPremises {
  proprietorName?: string | null;
  abn?: string | null;
  /** What the council currently holds about publication. READ-ONLY here: the
   *  agreement is given to the council and recorded by an officer, and a toggle
   *  in an app would be an opt-out exercised the week a premises scored badly. */
  publishConsent: boolean;
  nextDueOn?: string | null;
  schemeName?: string | null;
  certificateIssuedAt?: string | null;
  /** Said rather than computed: a certificate with no date on it reads as
   *  lapsed, and it is not. It stands until the next inspection. */
  certificateNote?: string | null;
  returnWording?: string | null;
  inspections: ResidentPremisesInspection[];
  reviews: ResidentPremisesReview[];
  reviewWindowDays: number;
  reviewTargetDays: number;
  reviewClosesOn?: string | null;
  /** Worked out on the server so the app and the register cannot disagree about
   *  whether the window is open. */
  canRequestReview: boolean;
  whyNotReview?: string | null;
}

export interface PremisesFees {
  premisesId: string;
  premisesNumber: string;
  tradingName: string;
  lines: Array<{
    inspectionId: string; inspectionNumber: string; kind: string; feeChargeId: string;
    chargeNumber?: string | null; amount: number; amountPaid: number; outstanding: number;
  }>;
  outstanding: number;
  canPay: boolean;
  whyNot?: string | null;
  cardSurchargePct: number;
  surcharge: number;
  totalToCharge: number;
}

export interface PremisesReceipt {
  ok: boolean;
  premisesNumber: string;
  amount: number;
  surcharge: number;
  charged: number;
  councilReceipt?: string | null;
  cardType?: string | null;
  cardLast4?: string | null;
}

/* ---- PENALTY NOTICES ------------------------------------------------------
 * The RECIPIENT'S view of a notice, which is narrower than an officer's on two
 * axes that matter. There is no `officerName`: a penalty notice names the
 * council, not the individual who wrote it, and councils take the officer's name
 * off what a resident is shown because of what has happened to rangers who were
 * named. And there are no DRAFTS: a notice nobody has issued has not been issued
 * to anybody, and showing one would tell a person they had been fined before the
 * council had decided to fine them. */
export interface ResidentInfringement {
  id: string;
  noticeNumber: string;
  status: string;
  offence: string;
  legislation?: string | null;
  offenceAt: string;
  locationText?: string | null;
  plate?: string | null;
  amount: number;
  paid: number;
  outstanding: number;
  dueDate?: string | null;
}

export interface ResidentInfringementDetail extends ResidentInfringement {
  clause?: string | null;
  plateState?: string | null;
  amountPaid: number;
  servedAt?: string | null;
  withdrawnAt?: string | null;
  /** The council's own instruction for how to ask for a review. Never a form:
   *  a review is a submission with a statutory decision attached. */
  reviewWording: string;
}

/** What is owed on one notice. NO SURCHARGE FIELDS, and that is not an omission:
 *  the penalty is fixed by regulation, so a council adding a card fee to it
 *  would be collecting more than the penalty. `whyNot` carries the sentence for
 *  the cases where there is nothing to pay — withdrawn, cautioned, already paid,
 *  or elected to a court, which is no longer the council's money. */
export interface InfringementFees {
  infringementId: string;
  noticeNumber: string;
  feeChargeId?: string | null;
  amount: number;
  amountPaid: number;
  outstanding: number;
  dueDate?: string | null;
  canPay: boolean;
  whyNot?: string | null;
}

export interface InfringementReceipt {
  ok: boolean;
  noticeNumber: string;
  amount: number;
  councilReceipt?: string | null;
  cardType?: string | null;
  cardLast4?: string | null;
}

export interface PermitFees {
  permitId: string;
  permitNumber: string;
  outstanding: number;
  canPay: boolean;
  cardSurchargePct: number;
  surcharge: number;
  totalToCharge: number;
  fees: Array<{ description: string; amount: number; isPaid: boolean; paidDate?: string | null }>;
  payments: Array<{ councilReceipt: string; amount: number; surchargeAmount?: number; cardType?: string | null; cardLast4?: string | null; processedOn?: string }>;
}

/** A permit fee receipt. `amount` clears the fees; `surcharge` is the card
 *  company's fee, charged to the cardholder and not credited to the council. */
export interface PermitReceipt {
  id: string;
  councilReceipt: string;
  permitId: string;
  permitNumber: string;
  amount: number;
  surcharge: number;
  charged: number;
  cardType?: string | null;
  cardLast4?: string | null;
  authCode?: string | null;
  gateway?: string | null;
  feesPaid: number;
}

/* =============================================================================
 * DEVELOPMENT APPLICATIONS — what the council holds, not what the app lodges.
 *
 * A DA or a CDC is lodged on the NSW Planning Portal. These shapes are
 * deliberately read-only apart from the fee payment and the one call that
 * connects a Planning Portal reference to the resident's account: there is no
 * lodge type here because there is no lodge route.
 * ===========================================================================*/
export interface PlanningLodgement {
  lodgementUrl: string;
  lodgeWith: string;
  note: string;
}

export interface DevelopmentApplicationRow {
  id: string;
  applicationNumber: string;
  portalReference?: string | null;
  typeCode: string;
  typeName: string;
  category?: string | null;
  description?: string | null;
  lodgedDate?: string | null;
  statusName?: string | null;
  stage?: string | null;
  isFinal?: boolean;
  determination?: string | null;
  determinationDate?: string | null;
  address?: string | null;
  feeOutstanding?: number | string | null;
  yourRole: 'applicant' | 'owner' | 'party';
}

export interface DevelopmentApplicationDetail extends DevelopmentApplicationRow {
  statutoryDays: number;
  assessmentDays: number;
  /** True when the council has asked the applicant for something and the
   *  statutory clock is stopped until it arrives. */
  waitingOnYou: boolean;
  /** Whether THIS resident may pay the fees. Somebody following an application
   *  on their own land may read it and may not spend money on it. */
  payableByYou: boolean;
  /** Whether they may take it off their own account, which is true only of a
   *  link the app itself made, never of one an officer recorded. */
  canUntrack: boolean;
  estimatedCost?: number | string | null;
  acceptedDate?: string | null;
  notificationStart?: string | null;
  notificationEnd?: string | null;
  consentDate?: string | null;
  lapseDate?: string | null;
  refusalReason?: string | null;
  history: Array<{ at: string; statusName?: string | null; stage?: string | null }>;
  /** The body and whether it has answered. Never the answer. */
  referrals: Array<{ bodyName: string; referredDate?: string | null; responded: boolean }>;
  /** Only ever present once the application has been APPROVED. */
  conditions: Array<{ number?: string | null; category?: string | null; title?: string | null; text: string }>;
  fees: Array<{ description: string; amount: number; isPaid: boolean; paidDate?: string | null }>;
  feeOutstanding: number;
}

export interface DevelopmentApplicationFees {
  applicationId: string;
  applicationNumber: string;
  outstanding: number;
  /** Can be paid, AND by this resident. */
  canPay: boolean;
  /** Whether this resident is the applicant or the owner rather than somebody
   *  following it because it is on their land. */
  payableByYou: boolean;
  cardSurchargePct: number;
  surcharge: number;
  totalToCharge: number;
  fees: Array<{ description: string; amount: number; isPaid: boolean; paidDate?: string | null }>;
  payments: Array<{ councilReceipt: string; amount: number; surchargeAmount?: number; cardType?: string | null; cardLast4?: string | null; processedOn?: string }>;
}

export interface DevelopmentApplicationReceipt {
  id: string;
  councilReceipt: string;
  applicationId: string;
  applicationNumber: string;
  amount: number;
  surcharge: number;
  charged: number;
  cardType?: string | null;
  cardLast4?: string | null;
  authCode?: string | null;
  gateway?: string | null;
  feesPaid: number;
}

/** The rates ledger for one of the resident's own assessments. */
/** A rates notice on one of the resident's own accounts (M06 WP01.27). */
export interface RateNotice {
  id: string;
  noticeNumber: string;
  type: 'annual' | 'instalment' | 'supplementary' | 'reminder' | 'final';
  issuedDate: string;
  amount: number;
  instalmentSeq: number | null;
  yearCode: string | null;
  delivery: 'mail' | 'email' | null;
  hasDocument: boolean;
}

export interface RatesLedger {
  assessmentId: string;
  assessmentNumber: string | null;
  property: string | null;
  balance: number | null;
  entries: Array<{ id: string; type: string; amount: number; method?: string | null; reference?: string | null; reason?: string | null; date: string }>;
}

/**
 * One notification as it sits in the resident's OWN inbox. `id` is the delivery,
 * not the message: the same council notice sent to a thousand residents is one
 * message and a thousand deliveries, and read/remove act on the resident's copy.
 *
 * `icon` and `tone` are chosen by staff when they set the category up, so they
 * are plain strings here rather than the app's own union types — the app has to
 * cope with a value it has never heard of (a newer council catalogue, a typo in
 * an icon name) by falling back, not by crashing.
 */
export interface PortalNotification {
  id: string;
  /** Null until the resident opens it — the whole basis of the unread styling. */
  readAt?: string | null;
  receivedAt: string;
  messageId: string;
  reference?: string | null;
  title: string;
  body?: string | null;
  /**
   * Where tapping the notification should take the resident, as a screen name in
   * AppStackParamList — but written by staff into the database, so it may name a
   * screen this build of the app does not have. Always check before navigating.
   */
  linkScreen?: string | null;
  linkParams?: Record<string, any> | null;
  /** 'staff' for a notice somebody composed, 'system' for one the software raised. */
  source?: 'staff' | 'system' | string;
  moduleCode?: string | null;
  sourceRecordId?: string | null;
  categoryCode?: string | null;
  category?: string | null;
  icon?: string | null;
  tone?: string | null;
  topicCode?: string | null;
  topic?: string | null;
}

/** One topic inside a category, with THIS resident's subscription resolved. */
export interface NotificationTopicPref {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  subscribed: boolean;
  /**
   * True when the resident has actually decided this, false when `subscribed` is
   * only the default they have never touched. The app does not change what it
   * draws either way — a default-on topic is on — but it is the difference
   * between consent and an assumption, so it is carried through rather than
   * flattened away.
   */
  chosen: boolean;
}

/**
 * One extra way of being told about a category — email, a text message, or an
 * alert pushed to a device.
 *
 * In-app is deliberately NOT in this list. The copy in the resident's inbox is
 * the record of what the council said, so it is always delivered and cannot be
 * switched off on its own; a resident who wants to stop hearing about something
 * switches the whole CATEGORY off, which stops every channel at once. Email, SMS
 * and push only decide whether the same message is also pushed at them elsewhere.
 */
export interface NotificationChannelPref {
  channel: 'email' | 'sms' | 'push';
  /** The council's own words for it ('Email' / 'Text message') — shown as sent. */
  label: string;
  enabled: boolean;
  /** False when `enabled` is still the shipped default rather than a decision. */
  chosen: boolean;
  /**
   * True when the council has no way to reach the resident this way — no email
   * address or no mobile number on file, or no device signed up for alerts. The
   * switch is disabled rather than hidden, because a toggle that silently never
   * sends is worse than one that says what is missing and where to add it.
   */
  unreachable: boolean;
  /**
   * What is missing when `unreachable` — which the app names in plain words.
   * `device` is different in kind from the other two: there is nothing to type
   * in, the resident turns alerts on for the device they are holding.
   */
  needs: 'email' | 'mobile' | 'device' | null;
  /**
   * True when "Receive email notifications" is switched off under My Account. That
   * master switch vetoes every email copy at send time, so a switch here reading
   * "on" would promise a message that is never sent — the row says where the veto
   * lives instead, because the fix is a different screen from the one that is
   * missing an email address.
   */
  blockedByAccount?: boolean;
}

/** A notification category as one resident sees it, with its topics. */
export interface NotificationCategoryPref {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  icon?: string | null;
  tone?: string | null;
  enabled: boolean;
  chosen: boolean;
  /** How the resident wants to be told, on top of the in-app copy they always get. */
  channels: NotificationChannelPref[];
  topics: NotificationTopicPref[];
}

/**
 * One device signed up for push alerts.
 *
 * Note what is NOT here: the push endpoint and the subscription keys. Together
 * they are the ability to put a notification on this person's lock screen — a
 * bearer capability — and the server never returns them to anybody, including
 * the resident who owns them. A label and a date is all this list needs in order
 * to answer the only question it is asked: which one do I remove?
 */
export interface PushDevice {
  id: string;
  /** A coarse bucket the app chose ('iPhone', 'Windows PC'), never a user agent. */
  deviceLabel?: string | null;
  createdAt: string;
  lastSeenAt?: string | null;
  lastSuccessAt?: string | null;
  /** 'app' = an installation from the App Store or Google Play; 'browser' = the
   *  PWA. A resident can hold both, and the settings screen names which. */
  kind?: 'app' | 'browser';
  transport?: 'apns' | 'fcm' | 'web';
  /**
   * Whether this entry is currently one the council would push to.
   *
   * FALSE is a real and normal answer, not a fault: with the store app installed
   * on the same handset, the browser entry for that handset is deliberately not
   * pushed to, so one notice does not arrive twice on one phone. The rule lives
   * in the database (migration 0211) and this is the only place the resident can
   * see it — a list that showed both as live would be lying about the one thing
   * they might otherwise notice and not understand.
   */
  receivesAlerts?: boolean;
}

/** What the council's system offers this app for push. */
export interface PushConfig {
  /** False when the council has push switched off, or has not migrated to it. */
  available: boolean;
  /** The council's VAPID public key — the browser's `applicationServerKey`. */
  publicKey: string | null;
  /**
   * Whether the council has Apple / Google push credentials configured. Only a
   * STORE build can act on these, and it must: a resident on an iPhone whose
   * council has never pasted an Apple key should be told so rather than left
   * with a switch that turns on and never buzzes.
   */
  native?: { apns: boolean; fcm: boolean };
  devices: PushDevice[];
}

/**
 * Where a resident stands with push on THIS device. Each value has a different
 * explanation and a different fix, which is why they are not collapsed into a
 * boolean:
 *
 *   unsupported — the browser has no Push API (in practice: an old browser, or
 *                 the app opened as a native build rather than on the web).
 *   insecure    — the page is plain http://, so the browser will not allow push
 *                 at all. The fix is the council's, not the resident's.
 *   unavailable — the council's own system has push switched off.
 *   denied      — the resident (or their browser) blocked notifications. This is
 *                 the one that cannot be undone from code.
 *   off         — allowed and possible, not yet asked for.
 *   ready       — permission granted, this device not currently subscribed.
 *   on          — subscribed; the council can reach this device.
 */
export type PushState = 'unsupported' | 'insecure' | 'unavailable' | 'denied' | 'off' | 'ready' | 'on';

/* =============================================================================
 * The councillor's own governance surface (apps/api/src/governance).
 *
 * Everything below is served by GovernancePortalController's councillor tier,
 * and every one of those routes re-reads entitlement from the database before
 * it answers (CouncillorService.require): a resident session is not enough, the
 * customer must be flagged as a councillor AND hold a councillor row whose term
 * has not ended. So these shapes only ever arrive for a serving elected member,
 * and a 403 is a normal thing for these screens to receive rather than a fault.
 * ===========================================================================*/

/** A meeting an elected member has (or will have) papers for. */
export interface CouncillorMeeting {
  id: string;
  reference: string | null;
  title: string;
  meetingDate: string;
  /** 'HH:MM', already formatted by the server. Null where none was recorded. */
  startTime: string | null;
  location: string | null;
  status: string;
  meetingTypeName: string;
  /** 'council', 'committee', 'workshop'… — the meeting type's own category. */
  meetingTypeCategory: string | null;
  /** The committee that is meeting. All three are null for a whole-council
   *  meeting or a workshop, which is what makes "is a committee meeting here?"
   *  a single test rather than a guess from the title. */
  committeeId: string | null;
  committeeCode: string | null;
  committeeName: string | null;
  /** Cancelled meetings are LISTED, not filtered out, so a councillor can always
   *  tell a cancelled meeting from a committee they are not a member of and from
   *  a meeting whose agenda is not published yet. A meeting missing from the list
   *  answers all three questions the same way. */
  isCancelled: boolean;
  /**
   * Whether this councillor may read this meeting's closed session.
   *
   * THE SERVER'S ANSWER, and the only one. It comes out of the same
   * property.gov_may_read_pack that the pack route itself calls. The app must
   * never re-derive it from committee membership: that would be a second copy of
   * the rule, in a place nobody would think to change, and the two would drift.
   */
  mayReadConfidential: boolean;
  /** 'full' when the pack opens with its confidential business in it, 'public'
   *  when only the public agenda is served. Mirrors `mayReadConfidential`. */
  packScope: 'full' | 'public';
  /** The product's own sentence explaining why the closed session is not shown,
   *  naming the committee. Null when this councillor is entitled to it. */
  confidentialWithheldReason: string | null;
  /** Null until the agenda is published, which is when papers reach councillors. */
  agendaPublishedAt: string | null;
  minutesPublishedAt: string | null;
  minutesConfirmedAt: string | null;
  items: number;
  /** How many of those items are confidential (closed session) — whether or not
   *  this councillor may READ them. A count is not the business, and it is the
   *  difference between an agenda that skips a number and one that looks broken. */
  confidentialItems: number;
}

/** One heading and body from the report behind an agenda item. */
export interface MeetingPackSection {
  heading: string | null;
  body: string | null;
}

/**
 * One document attached to a report, as the pack carries it.
 *
 * ================ WHAT THIS IS, AND WHAT IT IS NOT ==========================
 *
 * A report to council is about something — a map, a concept plan, a valuation, a
 * submission — and until this arrived the pack carried every word of the report
 * and none of those. They appeared only in the staff business paper, so a
 * councillor reading a committee pack on a phone could read the recommendation
 * and not the plan it recommends.
 *
 * `url` IS A PATH AND CARRIES A SHORT-LIVED SIGNATURE. It is not a permanent
 * address and it is not a permission. The signature says WHO is asking (a browser
 * navigation cannot carry the session token, which is why it exists at all); the
 * server re-asks property.gov_may_read_pack about the meeting on every single
 * request, so a link that worked while somebody sat on a committee stops working
 * the moment that appointment ends. Nothing in this app may store one, and
 * nothing does: the pack is fetched fresh on every focus and lives in component
 * state.
 *
 * It is a PATH, so it has to be joined to the API base before it is opened — the
 * app and the API are on different origins. portal.councillorAttachmentUri does
 * that, the same way the photo helpers do.
 */
export interface MeetingPackAttachment {
  id: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  /** Signed, short-lived, and under /api — which is what makes the service
   *  worker's blanket refusal to cache /api apply to the document as well as to
   *  the pack (see apps/mobile/pwa/sw.js). */
  url: string;
}

export interface MeetingPackItem {
  id: string;
  itemNo: string | null;
  title: string;
  summary: string | null;
  /** The agenda section this item sits in ('report', 'notice_of_motion', …).
   *  A code, not the council's own label for it: the pack endpoint does not
   *  return agenda_section.label. */
  sectionCode: string;
  /** Closed session. The flag is carried on the item itself, which is why the
   *  screens mark the item rather than relying on which section it fell into. */
  isConfidential: boolean;
  closureGroundCode: string | null;
  closureGroundName: string | null;
  confidentialReason: string | null;
  status: string;
  recordingOffsetSeconds: number | null;
  isLateItem: boolean;
  reportReference: string | null;
  reportId: string | null;
  department: string | null;
  /** Present only where the item has a report behind it. */
  sections?: MeetingPackSection[];
  /** The documents this item's report is about. Present only where there are any
   *  AND this councillor may have them: an attachment belongs to a REPORT and not
   *  to a section, so a report carrying a confidential annexure has attachments
   *  nobody can classify, and those go to an entitled member and to nobody else
   *  (property.gov_report_attachments_are_public, migration 0274). */
  attachments?: MeetingPackAttachment[];
  /** The product's one sentence for why the documents are not here — the same
   *  wording, from the same place, as every other withheld shape in the module.
   *  Rendered AS GIVEN. Null when nothing is withheld, which is the ordinary
   *  case. It is shown rather than the files being silently absent, because a
   *  report that says "see the attached plan" and shows no plan sends a
   *  councillor to ring the governance team about a working system. */
  attachmentsWithheldReason?: string | null;
}

export interface MeetingPackMinuteItem {
  itemNo: string | null;
  title: string;
  body: string | null;
  isConfidential: boolean;
}

/**
 * The pack.
 *
 * ONE SHAPE, TWO CONTENTS. The route answers 200 whether or not this councillor
 * may read the closed session, and returns the same fields either way — so the
 * screen labels itself from the response rather than from guessing at what
 * happens to be in `items`. When `confidentialWithheld` is true, `items` came
 * from the PUBLIC views: no item is marked confidential, confidential-only
 * report sections are absent, and there is nothing withheld anywhere in this
 * object for the app to leak by accident. The only trace is a COUNT.
 */
export interface MeetingPack {
  id: string;
  reference: string | null;
  title: string;
  meetingDate: string;
  startTime: string | null;
  location: string | null;
  status: string;
  recordingUrl: string | null;
  meetingTypeName: string;
  /** 'council', 'committee', 'workshop'… */
  meetingTypeCategory: string | null;
  /** The committee that is meeting; null for a whole-council meeting. */
  committeeId: string | null;
  committeeCode: string | null;
  committeeName: string | null;
  /** 'standing', 'advisory'… — the committee's own kind. */
  committeeKind: string | null;
  /** The meeting did not go ahead. The papers are still served, so a councillor
   *  can see what had been listed and can tell a cancellation from a refusal. */
  isCancelled: boolean;
  /** The server's entitlement decision for this meeting, re-evaluated on this
   *  request. Never cached, here or anywhere else in this app. */
  mayReadConfidential: boolean;
  packScope: 'full' | 'public';
  /** True when the closed session is not in this response. */
  confidentialWithheld: boolean;
  /** The product's sentence for why, naming the committee. Rendered AS GIVEN:
   *  a second wording in the client is a second decision about what a councillor
   *  is told. Null when nothing is withheld. */
  confidentialWithheldReason: string | null;
  /** How many non-withdrawn items are not in `items`. 0 when nothing is
   *  withheld. Said out loud, because an agenda that runs 8.1, 8.3 with no
   *  explanation reads as a defect. */
  confidentialItemsWithheld: number;
  agendaPublishedAt: string | null;
  minutesPublishedAt: string | null;
  /** When the body CONFIRMED these minutes at a later meeting. Until then they
   *  are a draft record that may still be amended, which is not the same thing
   *  and is the distinction a councillor would act on. */
  minutesConfirmedAt: string | null;
  /** Where the minutes have got to, named rather than inferred from which of the
   *  two dates above happen to be set. */
  minutesStatus: 'confirmed' | 'published_unconfirmed' | 'not_published';
  /** The product's sentence for that state. Rendered AS GIVEN, for the same
   *  reason confidentialWithheldReason is: a second wording in the client is a
   *  second decision about what a councillor is told. */
  minutesNote: string;
  quorumRequired: number | null;
  items: MeetingPackItem[];
  /** Present only once the minutes have been published. */
  minutes?: MeetingPackMinuteItem[];
  /** Who was in the room. Served to a non-member too: the attendance is the
   *  first page of every set of published minutes. */
  attendance: MeetingPackAttendee[];
  /** Interests declared at this meeting and what the member did about them. A
   *  non-member sees only those against items the public agenda carries. */
  declarations: MeetingPackDeclaration[];
  /** What the council resolved to have done, and whether it has been. The
   *  oversight half of the job, and it had no door in this app at all. */
  actions: MeetingPackAction[];
}

/** One councillor's attendance at a meeting. */
export interface MeetingPackAttendee {
  councillorId: string;
  name: string;
  ward: string | null;
  /** 'Mayor', 'Deputy Mayor' or 'Councillor'. */
  office: string;
  /** 'present', 'apology', 'absent', 'leave'… as the governance team recorded it. */
  status: string;
  arrivedAt: string | null;
  leftAt: string | null;
  note: string | null;
}

/** One interest declared at the meeting (Model Code of Conduct). */
export interface MeetingPackDeclaration {
  id: string;
  declaredAt: string | null;
  /** 'pecuniary', 'non_pecuniary_significant', 'non_pecuniary_less_significant'. */
  interestKind: string | null;
  nature: string | null;
  /** What the member did: left the chamber, remained and took no part, … */
  actionTaken: string | null;
  councillorName: string;
  ward: string | null;
  office: string;
  itemNo: string | null;
  itemTitle: string | null;
}

/** One action arising from a resolution of this meeting. */
export interface MeetingPackAction {
  id: string;
  reference: string | null;
  title: string;
  detail: string | null;
  /** 'open', 'in_progress', 'completed', 'cancelled'. */
  status: string;
  dueDate: string | null;
  completedAt: string | null;
  isOverdue: boolean;
  resolutionNo: string | null;
  isConfidential: boolean;
  itemNo: string | null;
  /** The OFFICER carrying it out. A councillor is not being given a task here,
   *  they are being told whether the resolution they voted for is being done. */
  assignedTo: string | null;
  assignedPosition: string | null;
}

/** The five values property.gov_vote allows (migration 0205). */
export type CouncillorVoteValue = 'for' | 'against' | 'abstain' | 'absent' | 'excluded';

/**
 * One vote of this councillor's own, with the resolution it was cast on.
 *
 * ================ A VOTE CAN ARRIVE WITH ITS CONTENT WITHHELD ==============
 *
 * "This row is about me" is not the same question as "may I read this closed
 * session", and until this round this route asked only the first. It kept
 * serving a confidential resolution's body after a committee membership had been
 * REVOKED, and served it to a councillor recorded as `excluded` from the item —
 * the person who left the chamber, and precisely the person who must not learn
 * what was resolved in it.
 *
 * So the resolution and the item title are now withheld IN SQL, separately,
 * because they can differ: a public item can carry a confidential resolution,
 * and a closed item's resolution is closed with it. `body`, `outcome` and
 * `itemTitle` are therefore nullable, and a client that renders them with a
 * `!!x &&` guard and nothing else shows a councillor a blank.
 */
export interface CouncillorVote {
  vote: CouncillorVoteValue;
  note: string | null;
  /** The CITATION, kept on a withheld record on purpose: a resolution number
   *  carries no subject matter and is what lets a councillor ask the governance
   *  team about one particular record. */
  resolutionNo: string | null;
  /** What was resolved. NULL where this councillor may not read that meeting's
   *  closed session today — entitlement is evaluated at read time, so a
   *  membership that has ended has already ended here. */
  body: string | null;
  /** Goes with `body`, because "carried" is part of what was resolved. */
  outcome: string | null;
  isConfidential: boolean;
  recordedAt: string;
  /** Kept on a withheld record: an ordinal position on an agenda, with no
   *  business in it. Without it a councillor cannot tell one of their own
   *  withheld records from another, and so cannot check their own record. */
  itemNo: string | null;
  /** NULL where the item itself is closed business. A closed item's title
   *  ("Tender T26-14, Bellevue Road drainage upgrade") is the commercial fact
   *  the closure ground exists to protect. */
  itemTitle: string | null;
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  /** True when the body, the outcome, the item title, or all three, are absent
   *  from this record because of the closed session rather than because nothing
   *  was recorded. */
  confidentialWithheld: boolean;
  /** The product's ONE sentence for why, composed server-side and naming which
   *  of the three cases it is. Rendered AS GIVEN. Null when nothing is
   *  withheld. */
  confidentialWithheldReason: string | null;
  /** `vote === 'excluded'`, said by the server so the app does not have to
   *  decide what the enum means. */
  wasExcluded: boolean;
  /** Why an excluded row is not a vote they failed to cast: a declared interest
   *  took them out of the count. Their own act on their own record, so it is
   *  served whether or not anything else here is withheld. Null otherwise. */
  exclusionNote: string | null;
}

/** The three kinds and three outcomes property.gov_interest_declaration allows. */
export type InterestKind = 'pecuniary' | 'non_pecuniary_significant' | 'non_pecuniary_less_significant';
export type InterestAction = 'left_chamber' | 'did_not_vote' | 'remained';

/**
 * One declaration of this councillor's own.
 *
 * The declaration itself stays whole — when, what kind, the nature they gave,
 * what they did about it. What the ITEM was called is the council's closed
 * business and is withheld unless they may read that meeting's closed session
 * TODAY, which on a tender item is exactly what the closure ground exists to
 * protect. The service method carries a long note on why this is not relaxed for
 * somebody who plainly knew the item at the time.
 */
export interface CouncillorInterest {
  id: string;
  declaredAt: string;
  interestKind: InterestKind;
  nature: string;
  actionTaken: InterestAction;
  /** Kept on a withheld record, as an ordinal position with no business in it. */
  itemNo: string | null;
  /** Null where the item is closed business — and also, legitimately, where the
   *  declaration was made for the whole meeting rather than for one item. The
   *  two must not be drawn the same way: `confidentialWithheld` is what tells
   *  them apart. */
  itemTitle: string | null;
  meetingTitle: string;
  meetingDate: string;
  /** True when `itemTitle` is absent because of the closed session. False on a
   *  whole-of-meeting declaration, which has no item to name. */
  confidentialWithheld: boolean;
  /** The product's own sentence for why. Rendered AS GIVEN; null when nothing
   *  is withheld. */
  confidentialWithheldReason: string | null;
}

/**
 * What became of one of this councillor's own requests.
 *
 * The three lists come back from `json_agg`, which returns NULL rather than an
 * empty array when nothing matched — so every one of them is nullable, and a
 * screen that maps over them without saying so crashes on the first request
 * nobody has acted on yet.
 */
export interface CouncillorRequestOutcome {
  requestId: string;
  reference: string;
  description: string | null;
  lodgedAt: string;
  requestStatus: string | null;
  /**
   * THE WIDEST OF THE THREE DISCLOSURES, AND THE MOST ORDINARY. A councillor
   * asks about a contract, a personnel matter or a piece of land, and the answer
   * is a report to a committee's closed session — so the route whose whole
   * purpose is to say what came of a request was the route most likely to be
   * carrying closed-session business, and it was the one with no entitlement
   * test in it. It returned the full body of a confidential resolution and the
   * title of a confidential report to a councillor who had never been a member,
   * including from agendas that had never been published.
   *
   * Each of the three kinds is now judged against ITS OWN meeting, because one
   * request can become a report to one committee and a resolution of another.
   * On a withheld record the content field is null and
   * `confidentialWithheldReason` carries the sentence that goes in its place.
   */
  reports: Array<{
    reportId: string;
    /** The citation, kept. */
    reference: string | null;
    /** Null where withheld. */
    title: string | null;
    status: string;
    /** Kept: a councillor is entitled to know their request produced a
     *  confidential report to a meeting they cannot read, which is the
     *  difference between an answer they cannot see and no answer at all. */
    isConfidential: boolean;
    meetingId: string | null;
    confidentialWithheld: boolean;
    confidentialWithheldReason: string | null;
  }> | null;
  resolutions: Array<{
    resolutionId: string;
    /** The citation, kept. */
    resolutionNo: string | null;
    /** Null where withheld. */
    body: string | null;
    /** Null where withheld: "carried" is part of what was resolved. */
    outcome: string | null;
    isConfidential: boolean;
    meetingDate: string;
    confidentialWithheld: boolean;
    confidentialWithheldReason: string | null;
  }> | null;
  actions: Array<{
    actionId: string;
    /** The citation, kept. */
    reference: string | null;
    /** Null where the action springs from closed business: an action's title is
     *  written from the resolution it implements and routinely repeats it. */
    title: string | null;
    status: string;
    dueDate: string | null;
    assignedTo: string | null;
    confidentialWithheld: boolean;
    confidentialWithheldReason: string | null;
  }> | null;
}

/**
 * One permit type a resident can apply for, and THE WORDS IT ASKS ITS QUESTIONS
 * IN.
 *
 * The application screen used to hold one hard-coded pair of questions for every
 * permit a council issues: "Location / description of works", "Where the permit
 * applies (if not a property above)" and "Briefly describe what you're applying
 * for". A council runs companion animal registrations, footpath dining, skip bin
 * placement, busking and works zones through that one form, so a resident
 * registering a dog was asked to describe the works.
 *
 * The wording is the permit type's now, set by the council beside the fee and
 * the term (migration 0281), and the API resolves it against the type's category
 * where the council has not written its own. These fields are therefore always
 * present and never blank: the screen renders what it is handed and holds no
 * fallback of its own, because a fallback here is how the old wording would
 * quietly come back.
 */
export interface PortalPermitType {
  id: string;
  name: string;
  category?: string;
  description?: string;
  /** Must one of the applicant's own properties be attached? Drives the chips. */
  requiresProperty?: boolean;
  termMonths?: number | null;
  fee: number;
  /**
   * Does this type ask for a place in FREE TEXT at all? False for a companion
   * animal registration (the animal is kept at the applicant's address) and for
   * a mobility parking permit (which is about a person, not a place), and the
   * question is then not drawn. Separate from `requiresProperty`: that one asks
   * which of your properties, this one asks somewhere else entirely.
   */
  asksLocation: boolean;
  /** What this type calls the place question, e.g. "Where the skip bin will stand". */
  locationLabel: string;
  /** The example under it, e.g. "Street address, and whether it goes on the road, the footpath or the nature strip". */
  locationHint: string;
  /** What this type calls the free-text description question. */
  descriptionLabel: string;
  /** The example under the description question. */
  descriptionHint: string;
  /** The heading over the council's own configured fields, in this type's own
   *  words ("About your animal") rather than "Application details". */
  detailsHeading: string;
  /** The council's own questions for this type. Only the ones a resident is
   *  asked: a field with "Ask in public app" cleared is not returned here. */
  fields: Array<{ code: string; label: string; fieldType: string; options: string[]; required?: boolean; helpText?: string }>;
}

/* ===========================================================================
 * PARKING PERMITS, from the resident's side.
 *
 * Part of the `permits` resident module rather than a module of its own: the
 * server gates every parking route on the same @PermModule('permits'), so a
 * council switching permits off switches parking off with it, and there is one
 * switch rather than two that can disagree.
 * ======================================================================== */

/** A parking permit type a resident may apply for. The council's own words. */
export interface ParkingType {
  permitTypeId: string;
  code: string;
  name: string;
  description?: string | null;
  /** resident | visitor | carer | business | other. Decides what is asked. */
  kind: string;
  needsVehicle: boolean;
  maxVehicles: number;
  /** Only meaningful for kind='visitor': how many day passes a book holds. */
  passesPerBook: number | null;
  monthsValid: number;
  maxPerHousehold: number | null;
  /** The most visitor days one property may USE in a year, across every book
   *  it buys. Distinct from passesPerBook, which is one purchase. */
  maxPassesPerYear?: number | null;
  offstreetRule: 'ignore' | 'disclose' | 'refuse' | 'reduce';
  /** Whether the council posts a physical permit as well as holding the
   *  record. False is the default and this product's own scheme. */
  issuesPhysical?: boolean;
  minLeaseMonths: number | null;
  allowCompanyVehicle: boolean;
  maxTonnes: number | null;
  excludeTrailers: boolean;
  acceptRatesRecord: boolean;
  documentsRequired: number;
  requirePostedCode: boolean;
  eligibilityText?: string | null;
  isActive: boolean;
}

/** Which parking area a property is in — resolved, or ambiguous and saying so. */
export interface ParkingAreaAnswer {
  candidates: Array<{ areaId: string; name: string; signText?: string | null; description?: string | null; match: string; note?: string | null }>;
  resolved: { areaId: string; name: string; signText?: string | null; description?: string | null } | null;
  ambiguous: boolean;
  /** Why it could not be resolved, in words a resident can act on. */
  reason?: string | null;
}

/** The answer to "could I have one, and what would it cost", BEFORE applying. */
export interface ParkingEligibility {
  eligible: boolean;
  needsAreaChoice: boolean;
  areaId: string | null;
  areaName: string | null;
  areaCandidates: Array<{ areaId: string; name: string; signText?: string | null; description?: string | null; match: string; note?: string | null }>;
  householdSeq: number;
  held: number;
  maxPerHousehold: number | null;
  offstreetRule: 'ignore' | 'disclose' | 'refuse' | 'reduce';
  /** On a `reduce` scheme: what is available at THIS address once the declared
   *  off-street spaces have come off the area's cap, and how many came off. The
   *  cap and the allowance are different numbers there, and the resident is
   *  owed the one that applies to them rather than the one in the by-law. */
  allowance?: number | null;
  offstreetReduction?: number;
  minLeaseMonths: number | null;
  fee: { amount: number; label: string | null; tier: number | null };
  /** How the address would be proved, worked out before anything is uploaded.
   *  `residentText` is the resident's wording; the officer's fuller sentence
   *  stays on the verification record where an auditor reads it. */
  verification: {
    method: 'rates_record' | 'register_occupier' | 'document' | 'posted_code';
    documentsRequired: number;
    postedCodeRequired: boolean;
    residentText: string;
  } | null;
  reasons: string[];
  notices: string[];
}

/** A document kind this council accepts, and the rules it carries. */
export interface ParkingDocumentKind {
  id: string;
  code: string;
  name: string;
  proves: string;
  maxAgeMonths: number | null;
  mustNameApplicant: boolean;
  guidance?: string | null;
  isRequired?: boolean;
}

/** One visitor day that has been activated, or could be given back. */
export interface VisitorDay {
  id: string;
  useDate: string;
  plate?: string | null;
  plateState?: string | null;
  activatedByResident?: boolean;
  cancellable?: boolean;
}

/** The household's visitor quota for the period the council has set. */
export interface VisitorBalance {
  period: string;
  /** How many days they may USE this period: the smaller of what they bought
   *  and what the council allows one property in a year. */
  passes: number;
  /** How many they have actually bought, which can be more than they may use. */
  bought?: number;
  yearlyCap?: number | null;
  used: number;
  remaining: number;
  capped?: boolean;
  capNote?: string | null;
  books?: Array<{ id: string; passes: number; used: number; areaName?: string | null; permitNumber?: string | null }>;
  days: VisitorDay[];
}

/**
 * THE DIGITAL PERMIT. Everything the resident needs to read or show.
 *
 * ---- THE CHECK CODE IS HERE NOW, AND WHY THAT CHANGED --------------------
 * It was deliberately left out, on the argument that a screenshot of this
 * screen must not work as a permit. That argument was sound and it was aimed at
 * the wrong thing: enforcement in this product is a REGISTRATION LOOKUP, so a
 * screenshot has never been worth anything at the kerb, and withholding the
 * code from the resident meant the column existed with a documented purpose
 * that nothing in the product could serve.
 *
 * What it is for is the case the lookup cannot serve: a resident holding their
 * permit up at a counter, or an officer with no signal. The person entitled to
 * read it is the holder, which is who this interface is for, and the list it
 * comes from is scoped to the signed-in resident on the server. It is sent only
 * once the permit is enforceable, and it is re-minted whenever the permit is
 * printed again, which is what makes a lost permit's number stop working.
 */
export interface ResidentParkingPermit {
  id: string;
  permitNumber: string;
  status: string;
  lodgedDate?: string | null;
  startDate?: string | null;
  expiryDate?: string | null;
  feeTotal?: number | null;
  paid?: number | null;
  displayCode: string;
  householdSeq: number;
  suspendedAt?: string | null;
  suspendedReason?: string | null;
  concession?: boolean;
  areaName?: string | null;
  signText?: string | null;
  areaDescription?: string | null;
  typeName: string;
  kind: string;
  needsVehicle: boolean;
  address?: string | null;
  /** The property the permit is for, which the identity check names when it
   *  asks whether the applicant is enrolled there. The resident never types an
   *  address: they name a property that is already on their account. */
  propertyId?: string | null;
  verificationStatus?: string | null;
  verificationMethod?: string | null;
  verificationId?: string | null;
  verificationRefusedReason?: string | null;
  codePostedAt?: string | null;
  codeExpiresAt?: string | null;
  vehicles: Array<{ plate: string; plateState: string; make?: string | null; model?: string | null; colour?: string | null; validFrom: string; validTo?: string | null }>;
  /** What the resident has to do next, composed by the server from the state.
   *  A permit screen that says "pending" and nothing else is a phone call. */
  next: string;
  /** The period, including when there is not one yet. A permit that has not
   *  been issued has not started, deliberately, so the two dates are null and
   *  this says so in words rather than letting a screen draw "— to —". */
  periodText: string;
  /** Whether a parking officer checking the registration would see it. */
  enforceable: boolean;
  /** Whether the council posts a permit for the windscreen as well as holding
   *  the record. False is this product's own scheme and the default: nothing is
   *  printed, nothing is displayed, and there is nothing to lose. */
  issuesPhysical?: boolean;
  /** The number printed beside the code on a posted permit, for confirming it
   *  where there is no signal. Null unless the permit is current AND the
   *  council posts one. Re-minted on every reprint. */
  checkCode?: string | null;
  /** How many times this permit has been printed again. 0 is the original. */
  replacementSeq?: number;
  visitor?: { period: string; passes: number; used: number; remaining: number } | null;
  /** What is still owed, so the screen can offer to take it. */
  feeOutstanding?: number | null;
}

/** What it would cost this resident to have their permit printed again, and
 *  whether it is even allowed, worked out before they commit to it. */
export interface ParkingReplacementQuote {
  permitId: string;
  displayCode: string;
  typeName: string;
  reason: string;
  reasonLabel: string;
  amount: number;
  label?: string | null;
  /** False where the council has set no replacement price, which means free
   *  rather than unavailable. */
  configured: boolean;
  replacementSeq: number;
  allowed: boolean;
  /** The sentence to show instead of the button, in the council's own terms. */
  refusal?: string | null;
}

/** What the council's identity arrangement offers this resident, if anything. */
export interface ParkingIdentityOffer {
  available: boolean;
  provider: string;
  providerName: string;
  /** The long form, written for the staff catalogue. */
  source: string;
  /** The same answer in two or three words, for the sentence a resident reads. */
  askedOf?: string;
  simulated: boolean;
  /** Whether passing the check would also settle the address, which is the
   *  thing the resident wants to know: it decides whether they are about to be
   *  finished or about to be asked for a lease. */
  provesAddress: boolean;
  documentKinds: Array<{ code: string; name: string; hint: string; provesAddress?: boolean }>;
  current: { id: string; status: string; documentKind?: string | null; documentLast4?: string | null; checkedAt?: string | null; expiresAt?: string | null; detail?: string | null } | null;
  explain: string;
}

/** One size of visitor book a council sells. */
export interface VisitorBookOption {
  id: string;
  passes: number;
  amount: number;
  label?: string | null;
}

/* ===========================================================================
 * SWIMMING POOLS AND FIRE SAFETY, FROM THE OWNER'S SIDE
 *
 * Two registers that answer one question: WHEN IS MINE DUE. Both shapes are
 * narrower than the officer's, and in both of them what is missing is missing on
 * purpose.
 *
 * `certifierName` IS here and the officer's name is NOT. On a certifier's
 * inspection the certifier is the author of the instrument and the owner engaged
 * them; on a council inspection the officer is a person who stood at somebody's
 * gate, and the owner gets every finding without the name.
 *
 * The exemption arrives as `exempt` and `exemptionReviewOn` and NOTHING ELSE.
 * The grounds the council recorded and the name of whoever granted it are the
 * council's own record of its decision.
 *
 * A statement's `warnings` are not here at all. The council's checks are an
 * officer's working list; a resident handed them would be arguing with a machine
 * rather than with the council. What a resident gets is `returnedReason`, which
 * is what the council actually said to them.
 * ========================================================================= */

/** One pool on the signed-in owner's account. */
export interface ResidentPool {
  id: string;
  poolNumber: string;
  poolKind: string;
  status: string;
  address?: string | null;
  stateRegisterRef?: string | null;
  nextDueOn?: string | null;
  exempt: boolean;
  exemptionReviewOn?: string | null;
  certificateNumber?: string | null;
  certificateExpiresOn?: string | null;
  certificateCurrent?: boolean | null;
  openMatters: number;
}

/** One matter an inspection found, in the words the notice used. */
export interface ResidentPoolMatter {
  area: string;
  whatDoesNotComply: string;
  stepsRequired: string;
  isSignificant: boolean;
  rectifyBy?: string | null;
  rectifiedOn?: string | null;
}

/** One inspection of the owner's pool. */
export interface ResidentPoolInspection {
  id: string;
  inspectionNumber: string;
  reason: string;
  inspectedOn: string;
  issuedBy: string;
  /** Named only where a private certifier carried it out. */
  certifierName?: string | null;
  outcome: string;
  significantRisk: boolean;
  certificateNumber?: string | null;
  certificateExpiresOn?: string | null;
  rectifyBy?: string | null;
  detail?: string | null;
  matters: ResidentPoolMatter[];
}

export interface ResidentPoolDetail {
  id: string;
  poolNumber: string;
  poolKind: string;
  status: string;
  address?: string | null;
  barrierDetail?: string | null;
  stateRegisterRef?: string | null;
  registeredOn?: string | null;
  registered: boolean;
  nextDueOn?: string | null;
  exempt: boolean;
  exemptionReviewOn?: string | null;
  certificate: {
    number: string;
    expiresOn: string;
    current: boolean;
    issuedBy: string;
    certifierName?: string | null;
  } | null;
  inspections: ResidentPoolInspection[];
  openMatters: number;
  certificateMonths?: number | null;
  rectifyDays?: number | null;
  /** The council's own wording, where it has entered any. Never ours. */
  councilWording?: string | null;
  registrationNote: string;
}

/** One building with a fire safety schedule, on the owner's account. */
export interface ResidentFireBuilding {
  id: string;
  buildingNumber: string;
  name: string;
  status: string;
  address?: string | null;
  statementDueOn?: string | null;
  overdue: boolean;
  measures: number;
  criticalMeasures: number;
  lastAcceptedOn?: string | null;
}

export interface ResidentFireMeasure {
  id: string;
  measure: string;
  standardOfPerformance: string;
  isCritical: boolean;
  supplementaryMonths?: number | null;
}

export interface ResidentFireStatement {
  id: string;
  statementNumber: string;
  kind: string;
  statementDate: string;
  practitionerName?: string | null;
  practitionerAccreditation?: string | null;
  signedByName?: string | null;
  receivedAt?: string | null;
  receivedHow?: string | null;
  acceptedAt?: string | null;
  returnedAt?: string | null;
  /** What the council told the owner. NOT the council's own checklist. */
  returnedReason?: string | null;
  coversTo?: string | null;
  frnswCopyConfirmed?: boolean | null;
  displayedConfirmed?: boolean | null;
}

export interface ResidentFireBuildingDetail {
  id: string;
  buildingNumber: string;
  name: string;
  status: string;
  address?: string | null;
  buildingClass?: string | null;
  scheduleReference?: string | null;
  scheduleDated?: string | null;
  statementDueOn?: string | null;
  overdue: boolean;
  measures: ResidentFireMeasure[];
  statements: ResidentFireStatement[];
  statementMonths?: number | null;
  assessmentWindowDays?: number | null;
  /** Whether this council takes a statement through the app at all. Off by
   *  default, and the screen says what to do instead rather than hiding. */
  canLodge: boolean;
  councilWording?: string | null;
  whatItNeeds: string;
}

/* ===========================================================================
 * SUNDRY INVOICES, FROM THE DEBTOR'S SIDE
 *
 * The four questions a council's accounts receivable team takes all day: what
 * do I owe, can I have a copy, I think this is wrong, and I cannot pay it all
 * at once. The last two are writes, and they are the two that change what the
 * council does next.
 *
 * `canQuery` and `canAskForArrangement` are the COUNCIL'S switches, not a
 * guess at them. Where one is off the screen says what to do instead rather
 * than hiding, because a debtor who cannot see how to ask rings up, which is
 * the call the screen exists to prevent.
 *
 * WHAT IS NOT HERE: the council's internal file note on the debtor, the REASON
 * a debtor was put on hold (the fact of it is theirs; the council's reasoning
 * about a person is the council's), the officer's name on anything, and every
 * other debtor's anything.
 * ========================================================================= */

/** One sundry debtor account the signed-in customer is. A customer can be more
 *  than one: a person who hires a hall and also runs a business. */
export interface ResidentDebtorAccount {
  id: string;
  debtorNumber: string;
  name: string;
  balance: number;
  onHold: boolean;
  referred: boolean;
  arrangementId?: string | null;
  arrangementNumber?: string | null;
  arrangementStatus?: string | null;
  instalmentAmount?: number | null;
  frequency?: string | null;
  arrangementNextDueOn?: string | null;
  arrangementTotal?: number | null;
  arrangementPaid?: number | null;
}

export interface ResidentInvoice {
  id: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  description?: string | null;
  total: number;
  balance: number;
  status: string;
  overdue: boolean;
  daysPastDue: number;
  debtorId: string;
  debtorNumber: string;
  accountName: string;
  /** Their own question about this invoice, where they have asked one. */
  queryId?: string | null;
  queryNumber?: string | null;
  queryStatus?: string | null;
  queryRaisedAt?: string | null;
  queryAnswer?: string | null;
  queryOutcome?: string | null;
}

export interface ResidentInvoiceList {
  accounts: ResidentDebtorAccount[];
  invoices: ResidentInvoice[];
  outstanding: number;
  overdue: number;
  canQuery: boolean;
  canAskForArrangement: boolean;
  councilWording?: string | null;
  help: string;
}

export interface ResidentInvoiceQuery {
  queryNumber: string;
  raisedAt: string;
  question: string;
  status: string;
  answeredAt?: string | null;
  answer?: string | null;
  outcome?: string | null;
}

export interface ResidentInvoiceDetail {
  id: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  description?: string | null;
  subtotal: number;
  gst: number;
  total: number;
  balance: number;
  status: string;
  debtorId: string;
  debtorNumber: string;
  accountName: string;
  lines: Array<{ description?: string | null; quantity: number; unitPrice: number; amount: number; gstAmount: number }>;
  queries: ResidentInvoiceQuery[];
  underQuery: boolean;
  canQuery: boolean;
  queryNote?: string | null;
}

export interface ResidentAccountFees {
  debtorId: string;
  debtorNumber: string;
  accountName: string;
  lines: Array<{ invoiceId: string; invoiceNumber: string; dueDate: string; outstanding: number; underQuery: boolean }>;
  outstanding: number;
  canPay: boolean;
  whyNot?: string | null;
  cardSurchargePct: number;
  surcharge: number;
  totalToCharge: number;
}

export interface ResidentAccountReceipt {
  ok: boolean;
  debtorNumber: string;
  amount: number;
  surcharge: number;
  charged: number;
  receiptNumber: string;
  allocated: number;
  cardType?: string | null;
  cardLast4?: string | null;
  arrangement?: { status: string; nextDueOn?: string | null } | null;
  note: string;
}

/* ===========================================================================
 * WHAT A DEVELOPER'S CONTRIBUTION PAID FOR
 *
 * An applicant could see the AMOUNT and nothing else, and the two questions
 * they ring up with are the other two: why the figure on the consent is not the
 * figure payable today, and what the money is for.
 *
 * The first is `payable`: the base from the consent, the indexation factor
 * since, and the result. This product has always indexed a contribution and
 * never explained it, and a bigger number with no explanation reads as a
 * mistake or as sharp practice.
 *
 * The second is `works`: the schedule of the plan the contribution was levied
 * under, which the council adopted after exhibiting it publicly, so there is
 * nothing here an applicant is not already entitled to read.
 *
 * WHAT IS NOT HERE is the plan's own position. Whether a plan can fund its
 * schedule is the council's to work out and answer for, and an applicant handed
 * "this plan is four million short" would be being given an argument the
 * council has not yet had with itself.
 * ========================================================================= */
export interface ResidentContributionWork {
  workRef?: string | null;
  description: string;
  category?: string | null;
  status: string;
  year?: string | null;
  contributionFunded: number;
}

export interface ResidentContributionLevy {
  id: string;
  amount: number;
  leviedDate: string;
  status: string;
  paidDate?: string | null;
  paidAmount?: number | null;
  description?: string | null;
  planCode: string;
  planName: string;
  planType?: string | null;
  payable?: { base: number; indexFactor: number; payable: number; asAt: string } | null;
  works: ResidentContributionWork[];
}

export interface ResidentContributions {
  levies: ResidentContributionLevy[];
  /** Whether this council shows the works schedule in the app. Off, the screen
   *  says to contact the council rather than going blank. */
  showsWorks: boolean;
  councilWording?: string | null;
  note: string;
}

/** A complaint, compliment or suggestion of the resident's own (CRM-02). */
export interface ResidentComplaint {
  id: string;
  reference: string;
  kind: 'complaint' | 'compliment' | 'suggestion';
  kindLabel: string;
  subject: string;
  description: string | null;
  stage: string;
  stageName: string;
  categoryName: string | null;
  receivedAt: string;
  acknowledgedAt: string | null;
  dueAt: string | null;
  closedAt: string | null;
  isReview: boolean;
  serviceRequestReference: string | null;
  /** Only once the council has sent the outcome. */
  outcome: string | null;
  outcomeLabel: string | null;
  findings: string | null;
  remedy: string | null;
  outcomeSentAt: string | null;
}
export interface ResidentComplaintDetail extends ResidentComplaint {
  notes: Array<{ id: string; body: string; author: 'You' | 'Council'; createdAt: string }>;
  history: Array<{ stage: string; changedAt: string }>;
}

/** A resident's pensioner concession claim, as the resident sees it. */
export interface ConcessionClaim {
  id: string;
  status: 'submitted' | 'approved' | 'declined' | 'withdrawn';
  cardType: string;
  cardLabel: string;
  /** Masked to its last four characters. */
  cardNumber: string | null;
  holderName: string | null;
  cardExpiry: string | null;
  propertyId: string | null;
  propertyAddress: string | null;
  submittedAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
}
export interface ConcessionStatus { isPensioner: boolean; claim: ConcessionClaim | null }
