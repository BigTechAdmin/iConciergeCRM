import { http, apiUrl, fetchDocument } from './client';
import {
  ConcessionStatus,
  RateNotice,
  AccountField,
  AiCreateResult,
  AiExtractResult,
  AppConfig,
  AppointmentHost,
  AppointmentTimes,
  AuthResult,
  MfaChallenge,
  SecurityStatus,
  SecurityEvent,
  StepUpState,
  CouncillorInterest,
  CouncillorMeeting,
  CouncillorRequestOutcome,
  CouncillorRequestType,
  CouncillorVote,
  DuplicateCheckResult,
  MeetingPack,
  PortalAppointment,
  PortalPermitType,
  ParkingType,
  ParkingIdentityOffer,
  VisitorBookOption,
  ParkingAreaAnswer,
  ParkingEligibility,
  ParkingReplacementQuote,
  ParkingDocumentKind,
  ResidentParkingPermit,
  VisitorBalance,
  Recurrence,
  Venue,
  VenueBooking,
  VenueBookingDetail,
  VenueCosts,
  VenueLookups,
  VenueOpenings,
  VenueTimes,
  FeeCategory,
  InsuranceDoc,
  HomeSummary,
  IntakeField,
  NotificationCategoryPref,
  PortalAccount,
  PortalNotification,
  PasswordCheck,
  PermitFees,
  PermitReceipt,
  ResidentAnimal,
  ResidentAnimalDetail,
  AnimalFees,
  AnimalReceipt,
  ResidentInfringement,
  ResidentInfringementDetail,
  InfringementFees,
  InfringementReceipt,
  PortalProperty,
  PushConfig,
  RatesLedger,
  RatesPaymentOptions,
  RatesReceipt,
  ResidentNav,
  ScreenDef,
  ScreenListItem,
  ServiceRequest,
  ServiceRequestDetail,
  ServiceRequestType,
  ReferralAuthority,
  TypeLocations,
  UploadImage,
  PlanningLodgement, DevelopmentApplicationRow, DevelopmentApplicationDetail, DevelopmentApplicationFees, DevelopmentApplicationReceipt,
  ResidentOrder, ResidentOrderDetail, OrderFees, OrderReceipt,
  ResidentPremises, ResidentPremisesDetail, PremisesFees, PremisesReceipt,
  ResidentPool, ResidentPoolDetail, ResidentComplaint, ResidentComplaintDetail, ResidentFireBuilding, ResidentFireBuildingDetail,
  ResidentInvoiceList, ResidentInvoiceDetail, ResidentAccountFees, ResidentAccountReceipt,
  ResidentContributions,
} from './types';

/** How the council asks an owner to prove the rates account (0325). */
export type RatesProof = 'assessment_and_notice' | 'assessment_only' | 'staff';
/** What a resident gives to link a property. relationship: owner | agent | tenant | occupier. */
export interface PropertyLinkInput {
  addressText?: string;
  propertyId?: string;
  relationship: string;
  assessmentNumber?: string;
  noticeAmount?: string;
  note?: string;
}
export interface PropertyLinkResult {
  mode: 'linked' | 'claim' | 'failed';
  propertyId?: string;
  address?: string;
  relationship?: string;
  rates?: { ok: boolean; ratesStatus?: string; message?: string } | null;
  status?: string;
  message?: string;
}

/** Typed calls to every resident portal endpoint the app uses. */
export type VenueCart = {
  id: string; cartNumber: string; status: string; eventName: string | null; total: number | null; balance: number | null;
  waitingForApproval: boolean; payBookingId: string | null;
  spaces: Array<{ id: string; bookingNumber: string; venue: string; startAt: string; endAt: string; status: string; share: number | null }>;
};

/** An application made in the app (an animal, a pool, an inspection, a business, a building). */
export type ResidentApplication = { id: string; reference: string; kind: string; label: string; status: string; details: Record<string, any>; decisionNote?: string | null; bookedFor?: string | null; createdRecordRef?: string | null; createdAt: string; decidedAt?: string | null; address?: string | null };

export const portal = {
  // ---- auth ----
  register: (b: { email: string; password: string; firstName?: string; lastName?: string; mobile?: string; property?: PropertyLinkInput }) =>
    http.post<any>('/api/portal/register', b),
  /** Returns a session, OR — for an account with a second factor — a challenge
   *  and no session at all. The caller has to look at which it got. */
  login: (b: { email: string; password: string }) => http.post<AuthResult | MfaChallenge>('/api/portal/login', b),
  /** The second half of a sign-in that needed a code. The challenge from above
   *  goes back with the six digits, or with one of the recovery codes. */
  loginMfa: (b: { challenge: string; code: string }) => http.post<AuthResult>('/api/portal/login/mfa', b),
  /* Confirming the email address before the first session (crm-2026-11-05c). */
  registerVerify: (b: { ticket: string; code: string }) => http.post<any>('/api/portal/register/verify', b),
  registerResend: (b: { ticket: string }) => http.post<any>('/api/portal/register/resend', b),
  /** The address list while signing up, before there is a session. */
  signupAddressSearch: (q: string) => http.get<string[]>(`/api/portal/signup/address-search?q=${encodeURIComponent(q)}`),
  logout: () => http.post<{ ok: boolean }>('/api/portal/logout', {}),
  /* The one-time link an officer emailed. Public, like login: the resident
     has no password yet. The token is the only thing that authorises it. */
  passwordLinkCheck: (token: string) => http.post<{ valid: boolean; email: string; expiresAt: string }>('/api/portal/password-link/check', { token }),
  passwordLinkUse: (token: string, password: string) => http.post<{ ok: boolean; email: string }>('/api/portal/password-link/use', { token, password }),

  /* ---- Sign-in and security, which the resident owns ----------------------
   * Proving the address, turning a second factor on and off, and proving again
   * before the few acts that need it. None of it is required by the council;
   * all of it is the resident's to switch on. */
  security: () => http.get<SecurityStatus>('/api/portal/mfa'),
  securityHistory: () => http.get<SecurityEvent[]>('/api/portal/security-history'),
  /** With no `newEmail`, proves the address the council already holds, which
   *  changes nothing and so needs no step-up. WITH one, it is a change of
   *  sign-in address and the server asks for a recent re-authentication. */
  startEmailVerification: (newEmail?: string) =>
    http.post<{ sent: boolean; to: string; expiresInMinutes: number }>('/api/portal/email/verify/start', newEmail ? { newEmail } : {}),
  confirmEmailVerification: (code: string) =>
    http.post<{ verified: boolean; email: string; changed: boolean }>('/api/portal/email/verify/confirm', { code }),
  mfaEnrol: () => http.post<{ secret: string; otpauth: string }>('/api/portal/mfa/enrol', {}),
  mfaEnrolConfirm: (code: string) =>
    http.post<{ enabled: boolean; recoveryCodes: string[] }>('/api/portal/mfa/enrol/confirm', { code }),
  mfaDisable: (password: string) => http.post<{ enabled: boolean }>('/api/portal/mfa/disable', { password }),
  stepUpState: () => http.get<StepUpState>('/api/portal/step-up'),
  stepUp: (b: { password?: string; code?: string }) =>
    http.post<{ ok: boolean; goodForMinutes: number }>('/api/portal/step-up', b),
  changePassword: (b: { oldPassword: string; newPassword: string }) =>
    http.post<{ ok: boolean }>('/api/portal/change-password', b),
  /**
   * The council's password rules, and — when a candidate is supplied — a verdict
   * on it from the SAME code that decides whether it may be saved.
   *
   * It is not under /api/portal because it is not resident-specific: staff and
   * residents are held to one rule, so there is one endpoint. Unauthenticated,
   * because the registration screen needs it before anybody has an account.
   * Called with no password for the rules alone.
   */
  passwordCheck: (password?: string, identifiers?: string[]) =>
    http.post<PasswordCheck>('/api/auth/password-check', password == null ? {} : { password, identifiers: identifiers ?? [] }),

  // ---- home ----
  summary: () => http.get<HomeSummary>('/api/portal/summary'),
  // Which app modules the council has enabled (missing key = enabled).
  appConfig: () => http.get<AppConfig>('/api/portal/app-config'),
  /* The council's own menu entries and relabellings. See ResidentNav in
     types.ts for what this is and why it exists; navigation/residentNav.tsx is
     what reads it. */
  nav: () => http.get<ResidentNav>('/api/portal/nav'),
  // The resident's own custom account fields (designed by staff).
  accountFields: () => http.get<{ fields: AccountField[] }>('/api/portal/account/fields'),

  // ---- metadata-driven screens (low-code runtime) ----
  screens: () => http.get<ScreenListItem[]>('/api/portal/screens'),
  screen: (key: string) => http.get<ScreenDef>(`/api/portal/screens/${key}`),
  submitScreen: (key: string, data: Record<string, any>, session?: string) => http.post<{ ok: boolean; id: string }>(`/api/portal/screens/${key}/submit${session ? `?session=${encodeURIComponent(session)}` : ''}`, data),
  // Build 45 (FRM-07): a draft kept for later, and what happened on the form (never an answer).
  formDraft: (key: string) => http.get<{ data: Record<string, any>; sessionId: string | null; updatedAt: string } | null>(`/api/portal/forms/${key}/draft`),
  saveFormDraft: (key: string, b: { data: Record<string, any>; sessionId?: string }) => http.post<{ saved: boolean }>(`/api/portal/forms/${key}/draft`, b),
  clearFormDraft: (key: string) => http.post<{ cleared: boolean }>(`/api/portal/forms/${key}/draft/clear`, {}),
  formEvents: (key: string, b: { sessionId: string; version?: number; events: Array<{ event: string; page?: number; field?: string }> }) => http.post<{ recorded: number }>(`/api/portal/forms/${key}/events`, b),
  // Build 45 (FRM-05): documents the council has sent this resident to sign.
  signingList: () => http.get<any[]>('/api/portal/signing'),
  signingDetail: (id: string) => http.get<any>(`/api/portal/signing/${id}`),
  signDocument: (id: string, b: any) => http.post<any>(`/api/portal/signing/${id}/sign`, b),
  declineDocument: (id: string, reason: string) => http.post<any>(`/api/portal/signing/${id}/decline`, { reason }),

  // ---- app feedback (About) ----
  submitFeedback: (b: { rating?: number | null; category?: string; message: string; appVersion?: string }) =>
    http.post<{ id: string; ok: boolean }>('/api/portal/feedback', b),

  /* ---- installed, or in a browser tab -------------------------------------
   * Two coarse enums, and nothing else — no identifier is sent and none could
   * be, because the call takes no third argument. The server adds one to a
   * counter. See components/InstallPrompt.tsx and migration 0210. */
  appReach: (platform: 'ios' | 'android' | 'other', displayMode: 'installed' | 'browser') =>
    http.post<{ ok: boolean }>('/api/portal/app-reach', { platform, displayMode }),

  // ---- account ----
  account: () => http.get<PortalAccount>('/api/portal/account'),
  updateAccount: (b: Partial<PortalAccount> & { custom?: Record<string, any> }) => http.patch<PortalAccount>('/api/portal/account', b),

  // ---- properties ----
  properties: () => http.get<PortalProperty[]>('/api/portal/properties'),
  /** The resident's pensioner concession: whether the council has it on record,
   *  and their latest claim (card number masked to its last four). */
  concession: () => http.get<ConcessionStatus>('/api/portal/concession'),
  /** Send the card for the council to check. Staff approve or decline it. */
  submitConcession: (b: { cardType: string; cardNumber: string; holderName: string; cardExpiry?: string | null; propertyId?: string | null; declared: boolean }) =>
    http.post<ConcessionStatus>('/api/portal/concession', b),
  withdrawConcession: (id: string) => http.del<ConcessionStatus>(`/api/portal/concession/${id}`),
  property: (id: string) => http.get<PortalProperty>(`/api/portal/properties/${id}`),
  /* The bin calendar for one property. The window is the council's own setting
     (how many months ahead it publishes), and the endpoint re-checks that the
     signed-in resident holds a current role on the property: a bin day is not a
     secret, but "which addresses does this account have" is. */
  propertyCollections: (id: string, from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const s = q.toString();
    return http.get<any>(`/api/portal/properties/${id}/collections${s ? `?${s}` : ''}`);
  },
  // Add-a-property CLAIM (staff verify before any link is granted — no auto access).
  propertyClaims: () => http.get<any[]>('/api/portal/property-claims'),
  submitPropertyClaim: (b: { addressText: string; assessmentRef?: string; relationship?: string; note?: string }) =>
    http.post<{ id: string; status: string }>('/api/portal/property-claims', b),
  /* Linking a property yourself: the property now, the rates account on proof.
     An address the register cannot place comes back as mode 'claim', which is the
     staff-verified request above. */
  propertyLinks: () => http.get<{ selfLink: boolean; ratesProof: RatesProof; links: any[] }>('/api/portal/property-links'),
  addProperty: (b: PropertyLinkInput) => http.post<PropertyLinkResult>('/api/portal/property-links', b),
  verifyPropertyRates: (propertyId: string, b: { assessmentNumber: string; noticeAmount?: string }) =>
    http.post<{ ok: boolean; ratesStatus: string; message?: string }>(`/api/portal/property-links/${propertyId}/verify-rates`, b),
  changePropertyRelationship: (propertyId: string, relationship: string) =>
    http.patch<{ relationship: string; ratesStatus: string }>(`/api/portal/property-links/${propertyId}`, { relationship }),
  unlinkProperty: (propertyId: string) => http.del<{ ok: boolean }>(`/api/portal/property-links/${propertyId}`),
  // Live "start typing an address" dropdown (council street + property register).
  addressSearch: (q: string) => http.get<string[]>(`/api/portal/address-search?q=${encodeURIComponent(q)}`),

  // ---- my rates: assessments, paying, direct debit, hardship ----
  assessments: () => http.get<any[]>('/api/portal/assessments'),
  ratesPaymentOptions: () => http.get<RatesPaymentOptions>('/api/portal/rates-payment-options'),
  // The card number and CVN are sent once, to be charged, and are never stored:
  // the receipt keeps the card type and the last four digits only.
  payRates: (b: { assessmentId: string; amount?: number | string; cardNumber?: string; hosted?: boolean; cvn?: string; expiryMonth?: string; expiryYear?: string; cardHolder?: string }) =>
    http.post<RatesReceipt>('/api/portal/rates-payments', b),
  /* ONE PAGE of the ratepayer's own receipts, newest first, and the true number
     of them on a separate call.

     The list used to be a single uncontrolled read that the server capped at two
     hundred, so a ratepayer with several assessments had older receipts that no
     tap anywhere on the screen could reach. `page` comes back with the count
     rather than being written down here as well: a second copy of the server's
     page size drifts the moment either changes, and then the sentence on the
     screen stops matching the cards underneath it. */
  rateReceipts: (opts: { limit?: number; offset?: number } = {}) => {
    const q: string[] = [];
    if (opts.limit != null) q.push(`limit=${encodeURIComponent(String(opts.limit))}`);
    if (opts.offset != null) q.push(`offset=${encodeURIComponent(String(opts.offset))}`);
    return http.get<RatesReceipt[]>(`/api/portal/rates-receipts${q.length ? `?${q.join('&')}` : ''}`);
  },
  rateReceiptsCount: () => http.get<{ total: number; page: number }>('/api/portal/rates-receipts/count'),
  ratesLedger: (assessmentId: string) => http.get<RatesLedger>(`/api/portal/assessments/${assessmentId}/ledger`),
  /* Rates notices the council's notice supplier produced, on the resident's own
     accounts, and how they want to receive them (M06 WP01.27). */
  rateNotices: (assessmentId: string) => http.get<RateNotice[]>(`/api/portal/assessments/${assessmentId}/notices`),
  rateNoticeDocument: (noticeId: string) => fetchDocument(`/api/portal/rate-notices/${noticeId}/document`),
  noticeDelivery: () => http.get<{ byEmail: boolean; hasEmail: boolean }>('/api/portal/rates-notice-delivery'),
  setNoticeDelivery: (byEmail: boolean) => http.post<{ byEmail: boolean; hasEmail: boolean }>('/api/portal/rates-notice-delivery', { byEmail }),
  directDebits: () => http.get<any[]>('/api/portal/direct-debits'),
  addDirectDebit: (b: { assessmentId?: string | null; assessmentIds?: string[]; plan?: "annual" | "instalments" | "smoothing"; amounts?: Record<string, number>; propertyId?: string | null; bankName?: string; accountHolder: string; bsb?: string; accountNumber: string; frequency?: string; amount?: number | string | null }) =>
    http.post<{ id: string; accountMasked: string }>('/api/portal/direct-debits', b),
  cancelDirectDebit: (id: string) => http.del<{ id: string; status: string }>(`/api/portal/direct-debits/${id}`),
  hardshipOptions: () => http.get<{ reliefTypes: Array<{ code: string; label: string }>; causes: string[] }>('/api/portal/hardship-options'),
  hardship: () => http.get<any[]>('/api/portal/hardship'),
  lodgeHardship: (b: { assessmentId: string; hardshipCategory?: string; reliefType?: string; reason: string; contactPhone?: string; declarationSigned: boolean; declarationName?: string; privacyConsent?: boolean }) =>
    http.post<{ id: string }>('/api/portal/hardship', b),

  // ---- service requests ----
  serviceRequests: (scope?: string) =>
    http.get<ServiceRequest[]>(`/api/portal/service-requests${scope ? `?scope=${encodeURIComponent(scope)}` : ''}`),
  serviceRequestDrafts: () => http.get<ServiceRequest[]>('/api/portal/service-requests/drafts'),
  serviceRequest: (id: string) => http.get<ServiceRequestDetail>(`/api/portal/service-requests/${id}`),
  /**
   * The full-size photo on one of the resident's own requests, as something an
   * <Image> can load. `photoUrl` from the list already carries a short-lived
   * signed ticket — a browser <img> cannot send an Authorization header, which
   * is why a ticket and not the session token — but it is a PATH, and only the
   * app knows where the API is. Same reasoning, and the same trap, as
   * noticeboardPhotoUri: rendered unjoined it resolves against the app's own
   * static server, which answers an extensionless path with index.html and a
   * 200, and the image fails to decode with nothing logged anywhere.
   */
  requestPhotoUri: (photoUrl: string) => apiUrl(photoUrl),
  serviceRequestTypes: (q?: string) =>
    http.get<ServiceRequestType[]>(`/api/portal/service-request-types${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  serviceRequestTypeFields: (typeId: string) =>
    http.get<IntakeField[]>(`/api/portal/service-request-types/${typeId}/fields`),
  /* Who looks after a problem this council does not take. The type list already
     carries these, so this is the refresh for a resident who has had the app
     open since before the council corrected a phone number — which, for the
     after-hours number on a burst main, is the one field where a stale answer
     does real harm. */
  serviceRequestTypeAuthorities: (typeId: string) =>
    http.get<ReferralAuthority[]>(`/api/portal/service-request-types/${typeId}/authorities`),
  // The location kinds THIS request type accepts, whether one must be chosen,
  // and which to preselect. The wizard must never work this out for itself: a
  // type's `location_mode` is council configuration that changes without a
  // release, and it is exactly what the lodgement endpoint refuses on. Offering
  // the council's whole list meant offering "No Location" on the ten seeded
  // types that require one — every choice of it refused at submit, after the
  // resident had filled in the entire form.
  serviceRequestTypeLocations: (typeId: string) =>
    http.get<TypeLocations>(`/api/portal/service-request-types/${typeId}/location-types`),
  aiExtract: (b: { typeId: string; text: string }) =>
    http.post<AiExtractResult>('/api/portal/service-requests/ai-extract', b),
  // AI-first: from a free-text description, classify the request type + extract
  // the address and suggested field values (the resident then reviews/submits).
  aiCreate: (b: { text: string }) =>
    http.post<AiCreateResult>('/api/portal/service-requests/ai-create', b),
  /** Build 27: read a report from a photo (type, description, urgency, address). Nothing is lodged. */
  photoRead: (b: { image: { dataBase64: string; contentType: string }; preview?: { dataBase64: string } | null; gps?: { lat: number; lng: number } | null }) =>
    http.post<any>('/api/portal/service-requests/photo-read', b),
  createServiceRequest: (b: {
    id?: string;                 // set to edit an existing DRAFT (own draft only)
    priority?: string;           // build 27: the urgency read from the photo, if kept
    typeId: string;
    description?: string;
    propertyId?: string | null;
    location?: string;
    locationKind?: string | null;
    intakeData?: Record<string, any> | null;
    isDraft?: boolean;
    /**
     * The photographs, in the order the resident chose them.
     *
     * The server stores that order as `seq`, because "a close-up and then a wide
     * shot" is the resident's own explanation of the problem and is lost if the
     * list comes back in upload order.
     */
    images?: UploadImage[];
    /** Kept for a build cached in a resident's browser: a PWA's service worker
     *  can serve yesterday's bundle for days, and that build sends this. The
     *  server accepts either and never both from the same client. */
    image?: UploadImage | null;
    /** The resident pressed "use my location" and confirmed it. Outranks a
     *  photograph's own tags, because it is a statement rather than an
     *  inference, and is ignored outside Australia. */
    latitude?: number | null;
    longitude?: number | null;
    locationAccuracyM?: number | null;
    locationSource?: 'map';
    pointPropertyId?: string;
  }) => http.post<{ id: string; referenceNumber?: string }>('/api/portal/service-requests', b),
  // Delete one of the resident's OWN drafts.
  deleteServiceRequest: (id: string) => http.del<{ ok: boolean }>(`/api/portal/service-requests/${id}`),
  /**
   * What the council's own register calls a position.
   *
   * Deliberately not a third-party geocoder: the answer comes from the council's
   * street and property register, which works with no internet, discloses the
   * resident's position to nobody, and returns a real PROPERTY rather than a
   * line of text. `property` is null when nothing is close enough to be named
   * honestly, and `summary` is the one sentence to show.
   */
  whereIsThis: (lat: number, lng: number, accuracyM?: number | null) => http.get<{
    latitude: number; longitude: number;
    property: { id: string; label: string; street: string | null; distanceM: number } | null;
    alternatives: Array<{ id: string; label: string; street: string | null; distanceM: number }>;
    streets: Array<{ id: string; name: string; distanceM: number }>;
    external?: { label: string; source: string } | null;
    summary: string;
  }>(`/api/portal/where?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}${accuracyM != null ? `&accuracy=${encodeURIComponent(String(accuracyM))}` : ''}`),
  // Before submitting, ask whether the same issue is already reported nearby.
  checkDuplicates: (b: { typeId: string; propertyId?: string | null; location?: string | null }) =>
    http.post<DuplicateCheckResult>('/api/portal/service-requests/check-duplicates', b),
  // Add my report to an existing open request instead of creating a duplicate.
  // The match context (type + location) is re-verified server-side, so we must
  // pass the same fields the duplicate check used — a resident can only
  // corroborate a request that genuinely surfaced as one of THEIR nearby matches.
  corroborate: (id: string, b: { typeId: string; propertyId?: string | null; location?: string | null }) =>
    http.post<{ requestId: string; referenceNumber: string; reports: number }>(`/api/portal/service-requests/${id}/corroborate`, b),
  addComment: (id: string, b: { body?: string; image?: UploadImage | null }) =>
    http.post<{ ok: boolean; id: string }>(`/api/portal/service-requests/${id}/comments`, b),
  feedbackServiceRequest: (id: string, b: { service: number; app?: number; comment?: string; contact?: boolean }) =>
    http.post<{ ok: boolean }>(`/api/portal/service-requests/${id}/feedback`, b),

  // ---- venue booking ----
  venueLookups: () => http.get<VenueLookups>('/api/portal/venue-lookups'),
  venues: (criteria?: { venueType?: string; facilityType?: string; eventType?: string; attendees?: number | string }) => {
    const q = new URLSearchParams();
    if (criteria?.venueType) q.set('venueType', criteria.venueType);
    if (criteria?.facilityType) q.set('facilityType', criteria.facilityType);
    if (criteria?.eventType) q.set('eventType', criteria.eventType);
    if (criteria?.attendees != null && criteria.attendees !== '') q.set('attendees', String(criteria.attendees));
    const s = q.toString();
    return http.get<Venue[]>(`/api/portal/venues${s ? `?${s}` : ''}`);
  },
  venue: (id: string) => http.get<Venue>(`/api/portal/venues/${id}`),
  venueCalendar: (id: string, from: string, to: string) =>
    http.get<{ slots: Array<{ startAt: string; endAt: string }> }>(`/api/portal/venues/${id}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  // `excludeId` is the resident's own booking when they are moving it: without it
  // the booking's own slot comes back "taken" and the app hides the very times the
  // server would accept. The server checks the booking is theirs before excluding it.
  venueTimes: (id: string, date: string, duration: number, excludeId?: string, recurrence?: any) =>
    http.get<VenueTimes>(`/api/portal/venues/${id}/times?date=${encodeURIComponent(date)}&duration=${duration}${excludeId ? `&excludeId=${encodeURIComponent(excludeId)}` : ''}${recurrence ? `&recurrence=${encodeURIComponent(JSON.stringify(recurrence))}` : ''}`),
  // Which dates this venue can be booked on — opening days, notice period, dates
  // already gone. The wizard asks this rather than offering a free calendar and
  // finding out the rules at submit.
  venueOpenings: (id: string, from: string, to: string) =>
    http.get<VenueOpenings>(`/api/portal/venues/${id}/openings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  venueFeeCategories: () => http.get<FeeCategory[]>('/api/portal/venue-fee-categories'),
  venueCosts: (b: { venueId: string; rateBasis?: string; startAt: string; endAt: string; applicationFeePaid?: boolean; insuranceMeets?: boolean; feeCategoryId?: string; resources?: Array<{ resourceId: string; quantity: number }> }) =>
    http.post<VenueCosts>('/api/portal/venue-costs', b),
  // ---- appointments (resident requests / cancels / adds to calendar) ----
  appointments: () => http.get<PortalAppointment[]>('/api/portal/appointments'),
  appointmentHosts: () => http.get<AppointmentHost[]>('/api/portal/appointment-hosts'),
  // The times this host is actually free on a day. The app used to offer a fixed
  // 9am–4:30pm list of its own, which included days the host doesn't work and
  // times already taken — every one of them refused when the request was sent.
  appointmentHostTimes: (hostId: string, date: string, duration: number) =>
    http.get<AppointmentTimes>(`/api/portal/appointment-hosts/${hostId}/times?date=${encodeURIComponent(date)}&duration=${duration}`),
  requestAppointment: (b: { hostId: string; subject: string; startAt: string; durationMinutes?: number; notes?: string; location?: string }) =>
    http.post<{ id: string; appointmentNumber: string }>('/api/portal/appointments', b),
  cancelAppointment: (id: string, reason?: string) => http.post<{ cancelled: boolean }>(`/api/portal/appointments/${id}/cancel`, { reason }),
  appointmentIcs: (id: string) => http.get<{ filename: string; ics: string }>(`/api/portal/appointments/${id}/ics`),

  // ---- permits (resident applies for + views their own) ----
  /* Each type carries the words it asks its own questions in (PortalPermitType):
     a companion animal registration asks about the animal, a works zone asks
     about the works, and the screen holds no wording of its own. */
  permitTypes: () => http.get<PortalPermitType[]>('/api/portal/permit-types'),
  permits: () => http.get<any[]>('/api/portal/permits'),
  permit: (id: string) => http.get<any>(`/api/portal/permits/${id}`),
  applyForPermit: (b: { permitTypeId: string; propertyId?: string | null; location?: string; description?: string; customData?: Record<string, any> }) =>
    http.post<{ id: string; permitNumber: string }>('/api/portal/permits', b),
  /* What is owing on one of the resident's own permits, and what a card would
     cost. The same figures the officer's finance panel reads, so the resident's
     screen and the office are one number rather than two that agree most of the
     time. Both calls are refused server-side unless the permit's applicant IS
     the signed-in resident: the app only ever asks about a permit it drew from
     their own list, and the server never takes that for granted. */
  /* The applicant corrects their own application. Every field the form drew is
     sent, including the empty ones: the server treats a field it was not told
     about as "keep what is stored" and an empty one as "clear it", which is the
     only way a resident can take something back out of a box. */
  editPermit: (id: string, b: { propertyId?: string | null; location?: string; description?: string; holderReference?: string; customData?: Record<string, any> }) =>
    http.post<any>(`/api/portal/permits/${id}`, b),
  /* The applicant takes their own application back. Allowed up to the moment
     the council ISSUES the permit, and allowed even when the fee has been paid:
     somebody who has paid and then finds they do not need it is exactly who this
     is for. The money is the council's to return, and the screen says so. */
  withdrawPermit: (id: string, b: { reason?: string } = {}) => http.post<any>(`/api/portal/permits/${id}/withdraw`, b),
  permitFees: (id: string) => http.get<PermitFees>(`/api/portal/permits/${id}/fees`),
  /** Where the card is typed: the app's own form, or the bank's page (BR-14). */
  cardEntry: () => http.get<{ capture: string; hosted: boolean; mode: string | null }>('/api/portal/card-entry'),
  payPermit: (id: string, b: { amount?: number; cardNumber?: string; hosted?: boolean; cvn?: string; expiryMonth?: string; expiryYear?: string; cardHolder?: string }) =>
    http.post<PermitReceipt>(`/api/portal/permits/${id}/pay`, b),

  /* ---- MY ANIMALS ----------------------------------------------------------
   * The answer to the question a council otherwise gives on the telephone a
   * hundred times a year: is my dog registered?
   *
   * SCOPED ON THE SERVER to the signed-in resident's own customer_id. Neither
   * read takes a customer id, and naming somebody else's animal answers 404
   * rather than telling the caller that an animal with that id exists.
   *
   * THERE IS NO INCIDENT ROUTE AND NO POUND ROUTE, on purpose. An attack report
   * names an injured person; an animal in a pound is a conversation. See the
   * note on PortalService.myAnimals. */
  myAnimals: () => http.get<ResidentAnimal[]>('/api/portal/animals'),
  myAnimal: (id: string) => http.get<ResidentAnimalDetail>(`/api/portal/animals/${id}`),
  myAnimalFees: (id: string) => http.get<AnimalFees>(`/api/portal/animals/${id}/fees`),
  payAnimal: (id: string, b: { amount?: number; cardNumber?: string; hosted?: boolean; cvn?: string; expiryMonth?: string; expiryYear?: string; cardHolder?: string }) =>
    http.post<AnimalReceipt>(`/api/portal/animals/${id}/pay`, b),

  /* ---- REGULATORY ORDERS AND NOTICES -------------------------------------
   * Two writes, and they are different in kind. The payment is the one every
   * module has. The REPRESENTATION is the person answering a notice of
   * intention inside the period the Act gives them: it lands in the register as
   * a representation, and the council has to consider it before it decides
   * whether to give the order.
   *
   * SCOPED ON THE SERVER to the signed-in resident's own customer_id. No read
   * takes a customer id, and naming somebody else's order answers 404 rather
   * than telling the caller that an order with that id exists.
   *
   * THERE IS NO APPEAL ROUTE, on purpose. An appeal against an order is lodged
   * in the Land and Environment Court and not with the council, so a form here
   * would look like one and do nothing. The screen gives the council's own
   * wording and the period instead. */
  myOrders: () => http.get<ResidentOrder[]>('/api/portal/orders'),
  myOrder: (id: string) => http.get<ResidentOrderDetail>(`/api/portal/orders/${id}`),
  myOrderFees: (id: string) => http.get<OrderFees>(`/api/portal/orders/${id}/fees`),
  addOrderRepresentation: (id: string, b: { detail: string }) =>
    http.post<{ ok: boolean; id: string; note: string }>(`/api/portal/orders/${id}/representations`, b),
  payOrder: (id: string, b: { amount?: number; cardNumber?: string; hosted?: boolean; cvn?: string; expiryMonth?: string; expiryYear?: string; cardHolder?: string }) =>
    http.post<OrderReceipt>(`/api/portal/orders/${id}/pay`, b),

  /* ---- REGULATED PREMISES --------------------------------------------------
   * A proprietor reading their own premises, and the one write here that is not
   * a payment: asking the council to review a score.
   *
   * THAT WRITE IS THE REASON THIS SURFACE EXISTS. The window to ask is days
   * rather than weeks, and a business that spends two of them finding the right
   * form has lost two. What they write lands on the register as the submission
   * the council's reasons have to answer, which is why there is no "send the
   * council a message" shape here: a message goes into a mailbox and a
   * submission goes into a process.
   *
   * SCOPED ON THE SERVER to the signed-in proprietor's own customer_id. No
   * route takes a customer id, and naming somebody else's premises answers 404
   * rather than telling the caller that a premises with that id exists.
   *
   * THERE IS NO CONSENT-TO-PUBLISH ROUTE, on purpose. Whether a council may put
   * a rating on its website is an agreement the proprietor gives the council
   * and an officer records; a toggle here would be an opt-out exercised in the
   * week a premises scored badly, which is not the same thing at all. The
   * detail says what the council currently holds.
   *
   * AND THERE IS NO ROUTE THAT RETURNS ANYBODY ELSE'S RATING. The published
   * list is prepared on the staff side for the council to publish itself. */
  myPremises: () => http.get<ResidentPremises[]>('/api/portal/premises'),
  myPremisesDetail: (id: string) => http.get<ResidentPremisesDetail>(`/api/portal/premises/${id}`),
  myPremisesFees: (id: string) => http.get<PremisesFees>(`/api/portal/premises/${id}/fees`),
  requestPremisesReview: (id: string, b: { ground: string; submission: string }) =>
    http.post<{ ok: boolean; id: string; closesOn: string; targetDays: number; note: string }>(`/api/portal/premises/${id}/review`, b),
  payPremises: (id: string, b: { amount?: number; cardNumber?: string; hosted?: boolean; cvn?: string; expiryMonth?: string; expiryYear?: string; cardHolder?: string }) =>
    http.post<PremisesReceipt>(`/api/portal/premises/${id}/pay`, b),

  /* ---- SWIMMING POOLS AND FIRE SAFETY --------------------------------------
   * Two registers that answer one question, WHEN IS MINE DUE, and the answer
   * saves a council a phone call every time it is right.
   *
   * THE POOLS HALF IS READ ONLY, and that is not an omission. A resident cannot
   * certify their own barrier, cannot exempt it, and cannot record that the gate
   * has been fixed: that last one is a statement the council takes from an
   * inspection, because the point of a barrier is that somebody stood at it and
   * tried the gate. There is nothing here to write with.
   *
   * THE ONE WRITE IS LODGING A FIRE SAFETY STATEMENT, and the council has to
   * have turned it on. Where it has not, the route REFUSES with a sentence
   * telling the owner to send the signed statement the way the letter asked,
   * and the detail says so up front rather than offering a button that fails.
   *
   * WHAT LODGING DOES AND DOES NOT DO: it records that the statement arrived.
   * It does NOT accept it, and the due date does not move until the council
   * does, which the response says in those words. A product that moved the date
   * on lodgement would be telling an owner they were compliant on the strength
   * of their own form.
   *
   * SCOPED ON THE SERVER to the signed-in owner's own customer_id, like every
   * other register here: no route takes a customer id, and naming somebody
   * else's pool answers 404 rather than confirming that it exists. */
  /* Help and Information (CRM-04). Public: these work signed out too. */
  helpCategories: () => http.get<Array<{ id: string; name: string; articles: number }>>('/api/portal/help/categories'),
  helpArticles: (q: string, categoryId: string | null) => http.get<any[]>(`/api/portal/help/articles?q=${encodeURIComponent(q)}${categoryId ? `&categoryId=${encodeURIComponent(categoryId)}` : ''}`),
  helpArticle: (id: string) => http.get<any>(`/api/portal/help/articles/${encodeURIComponent(id)}`),
  /** One turn with the assistant (CRM-15). */
  assistant: (message: string, conversationId?: string | null) => http.post<{ conversationId: string; reply: string; automated: true; intent: string; kind?: 'information' | 'action' | 'other'; sources: Array<{ kind: string; id?: string; title: string }>; request?: { id: string; reference: string } | null; suggestions?: string[]; actions?: Array<{ label: string; screen: 'PayRates' | 'Properties' | 'HelpArticle'; params?: Record<string, string> }> }>('/api/portal/assistant', { message, conversationId: conversationId || undefined }),
  /** The collection notice for where the resident is about to give us something (CRM-12). */
  privacyNotice: (context: 'registration' | 'request' | 'complaint') => http.get<{ context: string; body: string }>(`/api/portal/privacy-notice?context=${context}`),
  helpSuggest: (typeId: string | undefined, text: string) => http.get<any[]>(`/api/portal/help/suggest?${typeId ? `typeId=${encodeURIComponent(typeId)}&` : ''}text=${encodeURIComponent(text.slice(0, 300))}`),
  helpFeedback: (id: string, b: { helpful: boolean; comment?: string; channel: 'app' | 'web' }) => http.post<{ ok: true }>(`/api/portal/help/articles/${encodeURIComponent(id)}/feedback`, b),
  helpAttachmentUrl: (articleId: string, attachmentId: string) => apiUrl(`/api/portal/help/articles/${encodeURIComponent(articleId)}/attachments/${encodeURIComponent(attachmentId)}`),
  /* Complaints, compliments and suggestions (CRM-02). The resident's own only. */
  /* ABN Lookup (9 November): the check digit on the device, the register on the server. */
  wasteAllowance: (propertyId: string, date?: string | null) => http.get<{ year: number; limit: number | null; used: number; remaining: number | null; oversizedItem: string | null; oversizedMinQty: number | null; oversizedCountsAs: number | null }>(`/api/portal/waste-allowance?propertyId=${encodeURIComponent(propertyId)}${date ? `&date=${encodeURIComponent(date)}` : ''}`),
  abnLookup: (abn: string) => http.get<{ abn: string; valid: boolean; configured: boolean; found: boolean; entityName?: string | null; businessName?: string | null; status?: string | null; message?: string | null }>(`/api/portal/abn/${encodeURIComponent(abn)}`),
  abnSearch: (name: string) => http.get<{ configured: boolean; results: Array<{ abn: string; name: string; state?: string | null }> }>(`/api/portal/abn-search?name=${encodeURIComponent(name)}`),
  // Council services (14 November): the resident's own records, and applying.
  councilServiceTypes: () => http.get<any[]>('/api/portal/council-services/types'),
  councilServiceAvailability: (typeId: string) => http.get<Array<{ date: string; left: number | null }>>(`/api/portal/council-services/types/${typeId}/availability`),
  councilServicesMine: () => http.get<any[]>('/api/portal/council-services/mine'),
  applyCouncilService: (b: { typeId: string; details: Record<string, string>; bookedFor?: string; quantity?: number; propertyId?: string }) =>
    http.post<{ id: string; reference: string; status: string }>('/api/portal/council-services/apply', b),
  // My licence (18b): the resident's own driver licence and photo card.
  permitReview: (id: string) => http.get<any>(`/api/portal/permits/${id}/review`),
  askForReview: (id: string, grounds: string) => http.post<any>(`/api/portal/permits/${id}/review`, { grounds }),
  withdrawReview: (id: string) => http.post<any>(`/api/portal/permit-reviews/${id}/withdraw`, {}),
  myCertificateOrders: () => http.get<any>('/api/portal/property-info/certificates'),
  orderCertificate: (b: any) => http.post<any>('/api/portal/property-info/certificates', b),
  cancelCertificateOrder: (id: string) => http.post<any>(`/api/portal/property-info/certificates/${id}/cancel`, {}),
  certificateDocument: (id: string) => fetchDocument(`/api/portal/property-info/certificates/${id}/document`),
  myNumberingRequests: () => http.get<any>('/api/portal/property-info/numbering'),
  askForNumbering: (b: any) => http.post<any>('/api/portal/property-info/numbering', b),
  withdrawNumbering: (id: string) => http.post<any>(`/api/portal/property-info/numbering/${id}/withdraw`, {}),
  myInformationAccess: () => http.get<any>('/api/portal/information-access'),
  lodgeInformationAccess: (b: any) => http.post<any>('/api/portal/information-access', b),
  reviewInformationAccess: (id: string, grounds: string) => http.post<any>(`/api/portal/information-access/${id}/review`, { grounds }),
  withdrawInformationAccess: (id: string) => http.post<any>(`/api/portal/information-access/${id}/withdraw`, {}),
  mySpeaking: () => http.get<any>('/api/portal/speak'),
  registerToSpeak: (b: any) => http.post<any>('/api/portal/speak', b),
  withdrawSpeaking: (id: string) => http.post<any>(`/api/portal/speak/${id}/withdraw`, {}),
  myGetInvolved: () => http.get<any>('/api/portal/get-involved'),
  applyToVolunteer: (b: any) => http.post<any>('/api/portal/get-involved/volunteer', b),
  withdrawVolunteering: (id: string) => http.post<any>(`/api/portal/get-involved/volunteer/${id}/withdraw`, {}),
  nominatePlaque: (b: any) => http.post<any>('/api/portal/get-involved/plaque', b),
  withdrawPlaque: (id: string) => http.post<any>(`/api/portal/get-involved/plaque/${id}/withdraw`, {}),
  myImpounded: () => http.get<any>('/api/portal/impounded'),
  claimImpounded: (id: string, detail: string) => http.post<any>(`/api/portal/impounded/${id}/claim`, { detail }),
  surrenderVehicle: (b: any) => http.post<any>('/api/portal/vehicle-surrenders', b),
  withdrawSurrender: (id: string) => http.post<any>(`/api/portal/vehicle-surrenders/${id}/withdraw`, {}),
  myClaims: () => http.get<any>('/api/portal/claims'),
  lodgeClaim: (b: any) => http.post<any>('/api/portal/claims', b),
  withdrawClaim: (id: string) => http.post<any>(`/api/portal/claims/${id}/withdraw`, {}),
  myAnimalRequests: () => http.get<any>('/api/portal/animal-requests'),
  askAnimalChange: (animalId: string, b: any) => http.post<any>(`/api/portal/animals/${animalId}/requests`, b),
  withdrawAnimalChange: (id: string) => http.post<any>(`/api/portal/animal-requests/${id}/withdraw`, {}),
  acceptAnimalTransfer: (id: string, propertyId?: string | null) => http.post<any>(`/api/portal/animal-requests/${id}/accept`, { propertyId: propertyId || undefined }),
  declineAnimalTransfer: (id: string) => http.post<any>(`/api/portal/animal-requests/${id}/decline`, {}),
  myPermitRenewal: (animalId: string) => http.get<any>(`/api/portal/animals/${animalId}/permit-renewal`),
  renewMyPermit: (animalId: string) => http.post<any>(`/api/portal/animals/${animalId}/permit-renewal`, {}),
  myAssistedBins: () => http.get<any>('/api/portal/assisted-bins'),
  askAssistedBins: (b: any) => http.post<any>('/api/portal/assisted-bins', b),
  withdrawAssistedBins: (id: string) => http.post<any>(`/api/portal/assisted-bins/${id}/withdraw`, {}),
  myLanguage: () => http.get<any>('/api/portal/language'),
  setMyLanguage: (language: string) => http.post<any>('/api/portal/language', { language }),
  myPersonalInfo: () => http.get<any>('/api/portal/personal-info'),
  askPersonalInfo: (b: any) => http.post<any>('/api/portal/personal-info', b),
  withdrawPersonalInfo: (id: string) => http.post<any>(`/api/portal/personal-info/${id}/withdraw`, {}),
  myFireTime: (buildingId: string) => http.get<any>(`/api/portal/fire-safety/${buildingId}/time-requests`),
  askFireTime: (buildingId: string, b: any) => http.post<any>(`/api/portal/fire-safety/${buildingId}/time-requests`, b),
  withdrawFireTime: (id: string) => http.post<any>(`/api/portal/fire-time/${id}/withdraw`, {}),
  myInspections: (permitId: string) => http.get<any>(`/api/portal/permits/${permitId}/inspections`),
  askFinalInspection: (permitId: string, b: any) => http.post<any>(`/api/portal/permits/${permitId}/final-inspection`, b),
  myRatingCategory: () => http.get<any>('/api/portal/rating-category'),
  askRatingCategory: (b: any) => http.post<any>('/api/portal/rating-category', b),
  withdrawRatingCategory: (id: string) => http.post<any>(`/api/portal/rating-category/${id}/withdraw`, {}),
  myRateRebates: () => http.get<any>('/api/portal/rate-rebates'),
  askRateRebate: (b: any) => http.post<any>('/api/portal/rate-rebates', b),
  withdrawRateRebate: (id: string) => http.post<any>(`/api/portal/rate-rebates/${id}/withdraw`, {}),
  myBinRequests: () => http.get<any>('/api/portal/bin-requests'),
  askBinRequest: (b: any) => http.post<any>('/api/portal/bin-requests', b),
  withdrawBinRequest: (id: string) => http.post<any>(`/api/portal/bin-requests/${id}/withdraw`, {}),
  myNatureStrip: () => http.get<any>('/api/portal/nature-strip'),
  askNatureStrip: (b: any) => http.post<any>('/api/portal/nature-strip', b),
  withdrawNatureStrip: (id: string) => http.post<any>(`/api/portal/nature-strip/${id}/withdraw`, {}),
  myBonds: () => http.get<any>('/api/portal/bonds'),
  /* Community grants (build 42): the organisation applies, the council assesses. */
  /* Build 43: sportsground seasonal allocation and library loans. */
  sgHome: () => http.get<any>('/api/portal/sportsgrounds'),
  sgStart: (b: any) => http.post<any>('/api/portal/sportsgrounds/applications', b),
  sgApplication: (id: string) => http.get<any>(`/api/portal/sportsgrounds/applications/${id}`),
  sgSave: (id: string, b: any) => http.post<any>(`/api/portal/sportsgrounds/applications/${id}`, b),
  sgAddDocument: (id: string, b: any) => http.post<any>(`/api/portal/sportsgrounds/applications/${id}/documents`, b),
  sgRemoveDocument: (id: string, docId: string) => http.post<any>(`/api/portal/sportsgrounds/applications/${id}/documents/${docId}/remove`, {}),
  sgSubmit: (id: string) => http.post<any>(`/api/portal/sportsgrounds/applications/${id}/submit`, {}),
  sgWithdraw: (id: string) => http.post<any>(`/api/portal/sportsgrounds/applications/${id}/withdraw`, {}),
  libraryHome: () => http.get<any>('/api/portal/library'),
  libraryCheck: (memberNumber: string) => http.post<any>('/api/portal/library/check', { memberNumber }),
  libraryRequest: (b: any) => http.post<any>('/api/portal/library/loans', b),
  libraryCancel: (id: string) => http.post<any>(`/api/portal/library/loans/${id}/cancel`, {}),
  /* Customer experience surveys (build 44). */
  surveys: () => http.get<any>('/api/portal/surveys'),
  surveyStart: (id: string, lang?: string) => http.post<any>(`/api/portal/surveys/${id}/start`, { lang, channel: 'app' }),
  surveyStartInvitation: (token: string, lang?: string) => http.post<any>(`/api/portal/surveys/invitations/${token}/start`, { lang }),
  surveyState: (resume: string, lang?: string) => http.get<any>(`/api/portal/surveys/responses/${resume}${lang ? `?lang=${encodeURIComponent(lang)}` : ''}`),
  surveyPage: (resume: string, body: { pageId: string; answers: Record<string, any> }) => http.post<any>(`/api/portal/surveys/responses/${resume}/page`, body),
  grantsHome: () => http.get<any>('/api/portal/grants'),
  grantCreateOrganisation: (b: any) => http.post<any>('/api/portal/grants/organisations', b),
  grantUpdateOrganisation: (id: string, b: any) => http.post<any>(`/api/portal/grants/organisations/${id}`, b),
  grantInviteMember: (id: string, email: string) => http.post<any>(`/api/portal/grants/organisations/${id}/members`, { email }),
  grantRemoveMember: (id: string, memberId: string) => http.post<any>(`/api/portal/grants/organisations/${id}/members/${memberId}/remove`, {}),
  grantAcceptInvitation: (id: string) => http.post<any>(`/api/portal/grants/invitations/${id}/accept`, {}),
  grantCheck: (roundId: string, organisationId: string) => http.get<any>(`/api/portal/grants/rounds/${roundId}/check?organisationId=${encodeURIComponent(organisationId)}`),
  grantRoundForm: (roundId: string) => http.get<any>(`/api/portal/grants/rounds/${roundId}/form`),
  grantStart: (b: any) => http.post<any>('/api/portal/grants/applications', b),
  grantApplication: (id: string) => http.get<any>(`/api/portal/grants/applications/${id}`),
  grantSave: (id: string, b: any) => http.post<any>(`/api/portal/grants/applications/${id}`, b),
  grantAddDocument: (id: string, b: any) => http.post<any>(`/api/portal/grants/applications/${id}/documents`, b),
  grantRemoveDocument: (id: string, docId: string) => http.post<any>(`/api/portal/grants/applications/${id}/documents/${docId}/remove`, {}),
  grantSubmit: (id: string) => http.post<any>(`/api/portal/grants/applications/${id}/submit`, {}),
  grantWithdraw: (id: string, reason?: string) => http.post<any>(`/api/portal/grants/applications/${id}/withdraw`, { reason }),
  grantAcceptAward: (id: string) => http.post<any>(`/api/portal/grants/awards/${id}/accept`, {}),
  grantReport: (id: string, b: any) => http.post<any>(`/api/portal/grants/awards/${id}/reports`, b),
  claimBond: (id: string, b: any) => http.post<any>(`/api/portal/bonds/${id}/claim`, b),
  withdrawBondClaim: (id: string) => http.post<any>(`/api/portal/bond-claims/${id}/withdraw`, {}),
  myEnterpriseServices: () => http.get<any>('/api/portal/enterprise-services'),
  openShipCalls: () => http.get<any>('/api/portal/enterprise-services/calls'),
  bookCargo: (callId: string, b: any) => http.post<any>(`/api/portal/enterprise-services/calls/${callId}/consignments`, b),
  cancelCargo: (id: string) => http.post<any>(`/api/portal/enterprise-services/consignments/${id}/cancel`, {}),
  quoteRadioAd: (b: any) => http.post<any>('/api/portal/enterprise-services/radio/quote', b),
  bookRadioAd: (b: any) => http.post<any>('/api/portal/enterprise-services/radio', b),
  cancelRadioAd: (id: string) => http.post<any>(`/api/portal/enterprise-services/radio/${id}/cancel`, {}),
  myEnterprises: () => http.get<any>('/api/portal/enterprises'),
  enterpriseCatalogue: (outlet: string) => http.get<any>(`/api/portal/enterprises/${outlet}/catalogue`),
  applyTradeAccount: (b: any) => http.post<any>('/api/portal/enterprises/accounts', b),
  placeEnterpriseOrder: (b: any) => http.post<any>('/api/portal/enterprises/orders', b),
  cancelEnterpriseOrder: (id: string) => http.post<any>(`/api/portal/enterprises/orders/${id}/cancel`, {}),
  myWorkersComp: () => http.get<any>('/api/portal/workers-comp'),
  declareWages: (policyId: string, b: any) => http.post<any>(`/api/portal/workers-comp/policies/${policyId}/declare`, b),
  lodgeWorkersCompClaim: (b: any) => http.post<any>('/api/portal/workers-comp/claims', b),
  myBusiness: () => http.get<any>('/api/portal/business'),
  businessNameAvailable: (name: string) => http.get<any>(`/api/portal/business/name-available?name=${encodeURIComponent(name)}`),
  applyBusinessName: (b: any) => http.post<any>('/api/portal/business/names', b),
  renewBusinessName: (id: string, termYears: number) => http.post<any>(`/api/portal/business/names/${id}/renew`, { termYears }),
  renewLiquorLicence: (id: string) => http.post<any>(`/api/portal/business/licences/${id}/renew`, {}),
  myLicence: () => http.get<any>('/api/portal/licence'),
  licenceQuote: (years: number) => http.get<any>(`/api/portal/licence/quote?years=${years}`),
  renewLicence: (termYears: number) => http.post<{ renewedTo: string }>('/api/portal/licence/renew', { termYears }),
  // My vehicles (18a): the vehicles the resident is the registered operator of.
  myVehicles: () => http.get<any[]>('/api/portal/vehicles'),
  vehicleQuote: (id: string, term: number) => http.get<any>(`/api/portal/vehicles/${id}/quote?term=${term}`),
  renewVehicle: (id: string, termMonths: number) => http.post<{ ok: boolean }>(`/api/portal/vehicles/${id}/renew`, { termMonths }),
  // My land titles (17a): only titles the council's records link the resident to.
  myLandTitles: () => http.get<any[]>('/api/portal/land-titles/mine'),
  landTitleFees: () => http.get<Array<{ kind: string; label: string; amount: number }>>('/api/portal/land-titles/fees'),
  myLandDealings: () => http.get<any[]>('/api/portal/land-titles/dealings'),
  lodgeLandDealing: (b: any) => http.post<any>('/api/portal/land-titles/dealings', b),
  withdrawLandDealing: (id: string) => http.post<any>(`/api/portal/land-titles/dealings/${id}/withdraw`, {}),
  myLandSearches: () => http.get<any[]>('/api/portal/land-titles/searches'),
  requestLandSearch: (b: { titleRef: string; purpose?: string }) => http.post<{ id: string; searchNumber: string; status: string }>('/api/portal/land-titles/searches', b),
  // Applying from Animals, My pool, My premises and Fire safety (16 November).
  residentApplicationOptions: () => http.get<{ properties: Array<{ id: string; address: string }>; pools: Array<{ id: string; poolNumber: string; address: string }> }>('/api/portal/resident-applications/options'),
  residentApplications: (kinds: string[]) => http.get<ResidentApplication[]>(`/api/portal/resident-applications?kinds=${encodeURIComponent(kinds.join(','))}`),
  applyResident: (b: { kind: string; details: Record<string, any>; propertyId?: string; addressText?: string; poolId?: string }) =>
    http.post<{ id: string; reference: string; status: string; label: string }>('/api/portal/resident-applications', b),
  withdrawResidentApplication: (id: string) => http.post<{ id: string; status: string }>(`/api/portal/resident-applications/${id}/withdraw`, {}),
  myComplaints: () => http.get<ResidentComplaint[]>('/api/portal/complaints'),
  myComplaint: (id: string) => http.get<ResidentComplaintDetail>(`/api/portal/complaints/${id}`),
  complaintCategories: (kind: string) => http.get<Array<{ id: string; name: string; description?: string }>>(`/api/portal/complaints/categories?kind=${encodeURIComponent(kind)}`),
  lodgeComplaint: (b: { kind: string; categoryId?: string | null; subject: string; description?: string; expectedResult?: string; serviceRequestId?: string }) =>
    http.post<{ id: string; reference: string; acknowledged: boolean }>('/api/portal/complaints', b),
  addComplaintInfo: (id: string, body: string) => http.post<{ ok: true }>(`/api/portal/complaints/${id}/info`, { body }),
  myPools: () => http.get<ResidentPool[]>('/api/portal/pools'),
  myPoolDetail: (id: string) => http.get<ResidentPoolDetail>(`/api/portal/pools/${id}`),
  myFireBuildings: () => http.get<ResidentFireBuilding[]>('/api/portal/fire-safety'),
  myFireBuildingDetail: (id: string) => http.get<ResidentFireBuildingDetail>(`/api/portal/fire-safety/${id}`),
  lodgeFireStatement: (id: string, b: {
    kind?: string; statementDate?: string; assessedFrom?: string; assessedTo?: string;
    practitionerName?: string; practitionerAccreditation?: string; practitionerScheme?: string;
    signedByName?: string; signedCapacity?: string;
    frnswCopyConfirmed?: boolean; displayedConfirmed?: boolean;
    measureIds?: string[]; detail?: string;
  }) => http.post<{ ok: boolean; statementNumber: string; statementDate: string; note: string }>(
    `/api/portal/fire-safety/${id}/statements`, b),

  /* ---- SUNDRY INVOICES -----------------------------------------------------
   * THE TWO WRITES ARE WHY THIS SURFACE PAYS FOR ITSELF. A question about an
   * invoice stops the council chasing that invoice, and an arrangement asked
   * for takes the debtor out of the recovery run while somebody decides it. A
   * council that took those only at the counter is a council whose recovery run
   * writes to people who are already trying.
   *
   * BOTH ARE THE COUNCIL'S TO ALLOW, and `myInvoices` says which are on. Where
   * one is off the route REFUSES with a sentence telling the debtor what to do
   * instead, and the screen says the same thing rather than offering a button
   * that fails.
   *
   * A PART PAYMENT IS ALLOWED HERE and nowhere else in this app, because a
   * sundry account is a running balance rather than a fee you have either paid
   * or not. Somebody paying what they can afford today is somebody paying, and
   * refusing it because it is not the lot is how a council turns a part payment
   * into no payment. The receipt goes through the AR ledger, so it posts its
   * journal, allocates oldest-first, and moves any live arrangement forward.
   *
   * AN INVOICE UNDER QUERY IS NOT OFFERED FOR PAYMENT, and is listed and marked
   * rather than hidden: asking somebody to pay the invoice they have just
   * queried is the council not having read its own screen. */
  myInvoices: () => http.get<ResidentInvoiceList>('/api/portal/invoices'),
  myInvoice: (id: string) => http.get<ResidentInvoiceDetail>(`/api/portal/invoices/${id}`),
  queryMyInvoice: (id: string, b: { question: string }) =>
    http.post<{ ok: boolean; queryNumber: string; invoiceNumber: string; note: string }>(
      `/api/portal/invoices/${id}/query`, b),
  myAccountFees: (debtorId: string) =>
    http.get<ResidentAccountFees>(`/api/portal/invoices/accounts/${debtorId}/fees`),
  askForArrangement: (debtorId: string, b: {
    instalmentAmount: number; frequency: string; firstDueOn: string; note?: string;
  }) => http.post<{ ok: boolean; arrangementNumber: string; note: string }>(
    `/api/portal/invoices/accounts/${debtorId}/arrangement`, b),
  payMyAccount: (debtorId: string, b: {
    amount?: number; invoiceId?: string; cardNumber?: string; hosted?: boolean; cvn?: string; expiryMonth?: string; expiryYear?: string; cardHolder?: string;
  }) => http.post<ResidentAccountReceipt>(`/api/portal/invoices/accounts/${debtorId}/pay`, b),

  /* ---- PENALTY NOTICES -----------------------------------------------------
   * The one thing in this app a person opens while they are annoyed, so it says
   * the four things they came for and nothing else: the offence, when and where,
   * what is owed, and by when.
   *
   * SCOPED ON THE SERVER to the signed-in resident's own customer_id. Neither
   * route takes a customer id, because both read one off the session, and
   * naming somebody else's notice id answers 404 rather than telling the caller
   * that a notice with that id exists.
   *
   * THERE IS NO REVIEW ROUTE, on purpose. A review is a submission with a
   * statutory decision attached; `reviewWording` on the detail is the council's
   * own instruction for how to ask, which they edit in Infringement Settings. */
  myInfringements: () => http.get<ResidentInfringement[]>('/api/portal/infringements'),
  myInfringement: (id: string) => http.get<ResidentInfringementDetail>(`/api/portal/infringements/${id}`),
  myInfringementFees: (id: string) => http.get<InfringementFees>(`/api/portal/infringements/${id}/fees`),
  /* A penalty notice is paid IN FULL and carries NO CARD SURCHARGE: the amount
     is fixed by regulation, so a council collecting the penalty plus a
     percentage has collected more than the penalty. The server enforces both. */
  payInfringement: (id: string, b: { amount?: number; cardNumber?: string; hosted?: boolean; cvn?: string; expiryMonth?: string; expiryYear?: string; cardHolder?: string }) =>
    http.post<InfringementReceipt>(`/api/portal/infringements/${id}/pay`, b),

  /* ---- PARKING PERMITS -----------------------------------------------------
   * Part of the permits module, with a path of its own because a parking permit
   * asks nothing the generic permit form asks: which of the resident's own
   * properties, which zone that property is in, which vehicle, how the address
   * will be proved, and how many of the household's permits this is.
   *
   * EVERY ONE of these is scoped on the server to the signed-in resident's own
   * customer_id and to a property on their own account. `assessParking` and
   * `applyForParking` take a propertyId, and the server refuses it unless the
   * account holds it; `parkingPermits` never takes a customer id at all,
   * because it reads one off the session. */
  /* WITH A PROPERTY, the list is narrowed to the permits THAT address could
     actually hold. A council running two schemes used to offer both schemes'
     resident permits in one dropdown, told apart by a suburb in the name of
     one of them, which reads as a council that does not know which permit
     applies to you. Without a property it is still the whole catalogue, which
     is what the screen needs before they have chosen one. */
  parkingTypes: (propertyId?: string | null) => http.get<ParkingType[]>(
    `/api/portal/parking/types${propertyId ? `?propertyId=${encodeURIComponent(propertyId)}` : ''}`),
  parkingDocumentKinds: (typeId?: string) =>
    http.get<ParkingDocumentKind[]>(`/api/portal/parking/document-kinds${typeId ? `?typeId=${encodeURIComponent(typeId)}` : ''}`),
  parkingPermits: () => http.get<ResidentParkingPermit[]>('/api/portal/parking/permits'),
  /* What the council's identity arrangement offers, and whether this resident
     already has a check that stands. A read of configuration: it costs the
     council nothing and contacts nobody. */
  parkingIdentity: () => http.get<ParkingIdentityOffer>('/api/portal/parking/identity'),
  /* The check itself. Rate-limited on the server, because every live one costs
     the council money. The customer is taken from the session and never from
     this body: a route that took a name from the caller would be a way to run
     identity checks against other people. */
  checkMyIdentity: (b: { documentKind: string; documentNumber?: string; givenName?: string; familyName?: string; dateOfBirth?: string; propertyId?: string | null; verificationId?: string | null }) =>
    http.post<any>('/api/portal/parking/identity/check', b),
  /* The book sizes this council sells. A visitor permit is priced by how many
     days are in it, not by which of the household's permits it is. */
  parkingBookOptions: (permitTypeId: string, concession = false) =>
    http.get<VisitorBookOption[]>(`/api/portal/parking/types/${permitTypeId}/books${concession ? '?concession=true' : ''}`),
  /** Which zone one of the resident's own properties is in. Ambiguous is an
   *  answer: a street in two zones is reported rather than guessed, because a
   *  resident put in the wrong zone holds a permit valid where they do not park. */
  parkingArea: (propertyId: string) => http.get<ParkingAreaAnswer>(`/api/portal/parking/properties/${propertyId}/area`),
  /** "Could I have one, and what would it cost" — answered before anything is
   *  uploaded and before anything is lodged. */
  assessParking: (b: { propertyId: string; permitTypeId: string; areaId?: string | null; offstreetSpaces?: number | null; leaseEndDate?: string | null; concession?: boolean; plate?: string | null; plateState?: string | null }) =>
    http.post<ParkingEligibility>('/api/portal/parking/assess', b),
  applyForParking: (b: Record<string, any>) => http.post<any>('/api/portal/parking/apply', b),
  /** The document goes up WITH the evidence row, in one call. A row saying a
   *  lease was supplied with no file behind it is worse than a refusal: an
   *  officer reads it as evidence and has nothing to open. */
  addParkingEvidence: (verificationId: string, b: { kind: string; documentDate?: string | null; document?: UploadImage }) =>
    http.post<any>(`/api/portal/parking/verifications/${verificationId}/evidence`, b),
  /** The code from the council's letter. Five attempts, because a six-digit
   *  code with unlimited tries is not a check. */
  confirmParkingCode: (verificationId: string, code: string) =>
    http.post<any>(`/api/portal/parking/verifications/${verificationId}/code`, { code }),
  visitorPasses: (propertyId: string) => http.get<VisitorBalance>(`/api/portal/parking/properties/${propertyId}/visitor-passes`),
  /* Activating a day names a date AND a vehicle, which is the whole difference
     from a scratch card: a parking officer checking the registration sees it,
     the same pass cannot be on two cars, and a photocopy is worth nothing
     because the paper was never the permit. */
  activateVisitorPass: (b: { propertyId: string; useDate: string; plate?: string | null; plateState?: string | null }) =>
    http.post<any>('/api/portal/parking/visitor-passes', b),
  cancelVisitorPass: (dayId: string) => http.post<any>(`/api/portal/parking/visitor-passes/${dayId}/cancel`, {}),
  /* The resident changes their own vehicle, rather than ringing the council.
     The old vehicle is ENDED and not overwritten, so the permit can still answer
     what was covered on an earlier date. */
  changeParkingVehicle: (permitId: string, b: { plate: string; plateState?: string | null; make?: string | null; model?: string | null; colour?: string | null; reason?: string | null }) =>
    http.post<any>(`/api/portal/parking/permits/${permitId}/vehicle`, b),
  /* Taking an application back. Allowed up to the moment the council issues
     the permit and refused afterwards with a sentence saying who to ask: a
     holder of a current permit may be owed part of the fee back, and that is
     the council's decision rather than a button's. */
  withdrawParkingPermit: (permitId: string, b: { reason?: string } = {}) =>
    http.post<any>(`/api/portal/parking/permits/${permitId}/withdraw`, b),
  /* ASKING FOR THE PERMIT TO BE PRINTED AGAIN. Two calls rather than one,
     because the resident is being asked to pay: the quote says what it would
     cost and whether it is allowed, and nothing is written until they ask. The
     reason is part of the quote because it changes the price, so a council
     error is quoted at nil rather than charged and refunded. */
  parkingReplacementQuote: (permitId: string, reason: string) =>
    http.get<ParkingReplacementQuote>(`/api/portal/parking/permits/${permitId}/replacement?reason=${encodeURIComponent(reason)}`),
  replaceParkingPermit: (permitId: string, b: { reason: string; note?: string }) =>
    http.post<any>(`/api/portal/parking/permits/${permitId}/replace`, b),

  // ---- development applications (the resident WATCHES; the state LODGES) ----
  /* There is no lodge call here, and that is the design rather than an omission:
     a DA or a CDC is lodged on the NSW Planning Portal, and a second front door
     would be a lodgement the state never receives. `planningLodgement` is how
     the app knows where to send a resident instead. */
  planningLodgement: () => http.get<PlanningLodgement>('/api/portal/planning/lodgement'),
  developmentApplications: () => http.get<DevelopmentApplicationRow[]>('/api/portal/development-applications'),
  developmentApplication: (id: string) => http.get<DevelopmentApplicationDetail>(`/api/portal/development-applications/${id}`),
  developmentApplicationFees: (id: string) => http.get<DevelopmentApplicationFees>(`/api/portal/development-applications/${id}/fees`),
  /* WHAT THE CONTRIBUTION PAID FOR: the works schedule of the plan it was
     levied under, and what is payable today after indexation. Both come off the
     contributions module rather than being recomputed, so the factor an
     applicant is shown is the factor an officer sees. */
  developmentApplicationContributions: (id: string) =>
    http.get<ResidentContributions>(`/api/portal/development-applications/${id}/contributions`),
  payDevelopmentApplication: (id: string, b: { amount?: number; cardNumber?: string; hosted?: boolean; cvn?: string; expiryMonth?: string; expiryYear?: string; cardHolder?: string }) =>
    http.post<DevelopmentApplicationReceipt>(`/api/portal/development-applications/${id}/pay`, b),
  /* Connecting an application lodged on the Planning Portal to this account. It
     answers the same sentence whatever the reason it did not match, so the app
     has nothing to interpret and shows what it is given. */
  trackDevelopmentApplication: (reference: string) =>
    http.post<{ id: string; applicationNumber: string; alreadyYours: boolean }>('/api/portal/development-applications/track', { reference }),
  /* Taking it back off. Only a link the app itself made can be removed: one an
     officer recorded is the council's record of who it told what. */
  untrackDevelopmentApplication: (id: string) =>
    http.post<{ removed: boolean }>(`/api/portal/development-applications/${id}/untrack`, {}),

  // ---- councillor requests (elected members only) ----
  // Every one of these is refused server-side unless the signed-in account's
  // customer record is flagged as a councillor, so the app hiding the section is
  // a convenience rather than the access control.
  councillorRequestTypes: (q?: string) =>
    http.get<CouncillorRequestType[]>(`/api/portal/councillor-request-types${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  councillorRequestTypeFields: (typeId: string) =>
    http.get<IntakeField[]>(`/api/portal/councillor-request-types/${typeId}/fields`),
  councillorRequests: (scope?: string) =>
    http.get<ServiceRequest[]>(`/api/portal/councillor-requests${scope ? `?scope=${encodeURIComponent(scope)}` : ''}`),
  councillorRequest: (id: string) => http.get<ServiceRequestDetail>(`/api/portal/councillor-requests/${id}`),
  createCouncillorRequest: (b: {
    id?: string;                    // set to edit an existing DRAFT (own draft only)
    typeId: string;
    description?: string;           // the title / subject line
    location?: string;
    intakeData?: Record<string, any> | null;
    isDraft?: boolean;
    attachments?: UploadImage[];    // images, PDFs or plain text
  }) => http.post<{ id: string; referenceNumber?: string }>('/api/portal/councillor-requests', b),
  councillorRequestComment: (id: string, b: { body?: string; image?: UploadImage | null }) =>
    http.post<{ ok: boolean; id: string }>(`/api/portal/councillor-requests/${id}/comments`, b),
  deleteCouncillorRequest: (id: string) => http.del<{ ok: boolean }>(`/api/portal/councillor-requests/${id}`),

  /* ---- the councillor's meetings (elected members with a current seat) ------
   * These five are the councillor tier of apps/api/src/governance. They are a
   * step narrower than the councillor-request calls above: those ask only
   * whether the customer record is flagged as a councillor, while every one of
   * these re-reads the elected members register and refuses unless the seat is
   * ACTIVE right now (CouncillorService.require). A member whose term ended
   * yesterday keeps their own past requests and loses the papers, which is the
   * correct answer and the reason entitlement is never carried on the session
   * token.
   *
   * So a 403 here is an ordinary answer, not a fault, and each screen says so
   * in words rather than showing an error box. See auth/councillorAccess.ts,
   * which asks the question once for the menu and interprets the refusal. */
  councillorMeetings: () => http.get<CouncillorMeeting[]>('/api/portal/councillor/meetings'),
  /** The pack INCLUDING the confidential items. Answers 404 with an
   *  explanation until the agenda is published, because until then the reports
   *  are still moving through the officer chain and are not yet the council's
   *  business. */
  councillorMeetingPack: (meetingId: string) =>
    http.get<MeetingPack>(`/api/portal/councillor/meetings/${meetingId}/pack`),
  /**
   * The absolute address of one document on a report in the pack.
   *
   * The pack hands back a PATH carrying a short-lived signature, for the same
   * reason the photo helpers above do: the app and the API are on different
   * origins, so an unjoined path resolves against the static server, and a
   * browser NAVIGATION (which is how a file is opened) cannot carry the bearer
   * token that every other call uses.
   *
   * The signature is identity and NOT permission. The server asks
   * property.gov_may_read_pack again on every request, against the meeting the
   * document's own report belongs to, so a link stops working the moment a
   * committee appointment ends — there is nothing here to revoke and nothing
   * cached to clear. Which is also why this is a function and not a stored value:
   * nothing in this app keeps one.
   */
  councillorAttachmentUri: (path: string) => apiUrl(path),
  /** This councillor's own votes. Scoped to their councillor row server-side,
   *  so there is no parameter here that could ask for somebody else's. */
  councillorVotingHistory: () => http.get<CouncillorVote[]>('/api/portal/councillor/voting-history'),
  /** This councillor's own declared interests. Read-only: declarations are
   *  recorded in the chamber by the governance team, and there is no endpoint
   *  to lodge or amend one from the app. */
  councillorInterests: () => http.get<CouncillorInterest[]>('/api/portal/councillor/interests'),
  /** Which of this councillor's own requests became a report, a resolution or
   *  an action somebody is now accountable for. */
  councillorRequestOutcomes: () => http.get<CouncillorRequestOutcome[]>('/api/portal/councillor/request-outcomes'),

  // ---- waste bookings (resident books / edits / cancels / confirms own) ----
  wasteTypes: () => http.get<Array<{ id: string; name: string; description?: string; freePerYear?: number | null; overLimitFee: number; leadDays?: number | null; maxItems?: number | null; iwasteless?: boolean; unlimitedFree?: boolean; fields: Array<{ fieldKey: string; label: string; fieldType: string; options: string[]; isRequired?: boolean; helpText?: string }> }>>('/api/portal/waste-types'),
  // `photoPath` carries a short-lived signed ticket, so it loads in a plain
  // <Image> with no headers — which is the only thing that works on the web
  // build. It is a PATH: join it to the API base (see noticeboardPhotoUri), or
  // the browser resolves it against the app's own static server and silently
  // gets index.html instead of an image.
  wasteNoticeboard: () => http.get<Array<{ id: string; type?: string; description?: string; displayLocation?: string; proposedCollectionDate?: string; hasPhoto?: boolean; photoPath?: string | null; mine?: boolean }>>('/api/portal/waste-noticeboard'),
  noticeboardPhotoUri: (photoPath: string) => apiUrl(photoPath),
  withdrawNoticeboardListing: (id: string) => http.post<{ withdrawn: boolean }>(`/api/portal/waste-noticeboard/${id}/withdraw`, {}),
  // Which days the council will actually accept, for the booking calendar. The
  // app must never work these out for itself: which weekdays run, their daily
  // maximum and the type's lead time are council configuration that changes
  // without a release, and they are exactly what the save endpoint refuses on.
  wasteBookableDays: (q: { typeId?: string | null; bookingId?: string | null; from?: string; to?: string }) =>
    http.get<{ from: string; to: string; leadDays: number | null; earliest: string | null; typeId: string | null;
      days: Array<{ date: string; day: string; configured: boolean; on: boolean; max: number; booked: number; available: number | null; bookable: boolean; reason: string | null }> }>(
      `/api/portal/waste-bookable-days?${new URLSearchParams(Object.entries(q).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString()}`),
  wasteBookings: () => http.get<any[]>('/api/portal/waste-bookings'),
  wasteBooking: (id: string) => http.get<any>(`/api/portal/waste-bookings/${id}`),
  createWasteBooking: (b: { typeId: string; propertyId?: string | null; locationText?: string; collectionDate?: string | null; description?: string; items?: Array<{ description: string; quantity?: number }>; intakeData?: Record<string, any>; iwasteless?: boolean; asDraft?: boolean; photo?: UploadImage | null; photos?: UploadImage[] }) =>
    http.post<{ id: string; bookingNumber: string; status: string }>('/api/portal/waste-bookings', b),
  // `clearItems` / `clearIntake` say out loud that an empty list or an empty set
  // of intake answers is a deliberate emptying rather than a field the screen
  // simply did not send: the edit endpoint keeps what it is not given, so
  // without them a resident who removed every item kept the items they removed.
  // They belong in this signature rather than in a cast at the one call site.
  editWasteBooking: (id: string, b: { typeId?: string; propertyId?: string | null; locationText?: string; collectionDate?: string | null; description?: string; items?: Array<{ description: string; quantity?: number }>; clearItems?: boolean; intakeData?: Record<string, any>; clearIntake?: boolean; iwasteless?: boolean; photo?: UploadImage | null; photos?: UploadImage[] }) =>
    http.post<{ id: string; bookingNumber: string; status: string }>(`/api/portal/waste-bookings/${id}/edit`, b),
  addWasteBookingPhoto: (id: string, image: UploadImage) => http.post<{ id: string }>(`/api/portal/waste-bookings/${id}/photo`, image),
  // Same signed-ticket reasoning as the noticeboard photo above.
  wasteBookingPhotoUri: (photoPath: string) => apiUrl(photoPath),
  cancelWasteBooking: (id: string, reason?: string) => http.post<{ cancelled: boolean }>(`/api/portal/waste-bookings/${id}/cancel`, { reason }),
  confirmWasteDraft: (id: string) => http.post<{ id: string; bookingNumber: string; status: string }>(`/api/portal/waste-bookings/${id}/confirm`, {}),

  venueBookings: () => http.get<VenueBooking[]>('/api/portal/venue-bookings'),
  // BR-21: several spaces in one booking, one invoice, paid once.
  createVenueCart: (b: { items: Array<{ venueId: string; startAt: string; endAt: string; rateBasis?: string; attendees?: number }>; feeCategoryId?: string | null; eventName?: string | null; attendees?: number; acceptedTerms?: Record<string, string> }) =>
    http.post<VenueCart>('/api/portal/venue-carts', b),
  venueCarts: () => http.get<Array<{ id: string; cartNumber: string; status: string; eventName: string | null; spaces: number; total: number | null; balance: number | null; createdAt: string }>>('/api/portal/venue-carts'),
  venueCart: (id: string) => http.get<VenueCart>(`/api/portal/venue-carts/${id}`),
  // Event tickets (BR-T1 to BR-T9). Every order, ticket and credit is the resident's own.
  ticketEvents: () => http.get<Array<{ id: string; title: string; venue: string | null; startsAt: string; seated: boolean; description: string | null; salesOpenAt: string | null }>>('/api/portal/ticket-events'),
  ticketEvent: (id: string) => http.get<any>(`/api/portal/ticket-events/${id}`),
  /* Programs (ML-08, BR-24): a parent's own participants and registrations. */
  programs: () => http.get<any[]>('/api/portal/programs'),
  programParticipants: () => http.get<any[]>('/api/portal/program-participants'),
  saveProgramParticipant: (b: any) => http.post<any>('/api/portal/program-participants', b),
  myProgramRegistrations: () => http.get<any[]>('/api/portal/program-registrations'),
  registerForProgram: (b: { programId: string; participantId: string }) => http.post<any>('/api/portal/program-registrations', b),
  acceptProgramOffer: (id: string) => http.post<any>(`/api/portal/program-registrations/${id}/accept`, {}),
  declineProgramOffer: (id: string) => http.post<any>(`/api/portal/program-registrations/${id}/decline`, {}),
  cancelProgramRegistration: (id: string) => http.post<any>(`/api/portal/program-registrations/${id}/cancel`, {}),
  ticketSeasons: () => http.get<Array<{ id: string; name: string; description: string | null; kind: 'season' | 'bundle'; price: number; maxEvents: number | null }>>('/api/portal/ticket-seasons'),
  createTicketOrder: (b: { eventId?: string; seasonId?: string; items?: Array<{ ticketTypeId: string; quantity?: number; seatIds?: string[] }> }) => http.post<any>('/api/portal/ticket-orders', b),
  ticketOrders: () => http.get<any[]>('/api/portal/ticket-orders'),
  ticketOrder: (id: string) => http.get<any>(`/api/portal/ticket-orders/${id}`),
  payTicketOrder: (id: string, b: any) => http.post<any>(`/api/portal/ticket-orders/${id}/pay`, b),
  cancelTicketOrder: (id: string) => http.post<any>(`/api/portal/ticket-orders/${id}/cancel`, {}),
  ticketCredits: () => http.get<Array<{ id: string; amount: number; remaining: number; expiresOn: string; reason: string | null }>>('/api/portal/ticket-credits'),
  ticketRefundQuote: (ticketIds: string[]) => http.post<{ daysBefore: number; pct: number; gross: number; adminFee: number; refund: number; credit: number; allowCredit: boolean }>('/api/portal/ticket-refund-quote', { ticketIds }),
  returnTickets: (ticketIds: string[], mode: 'refund' | 'credit') => http.post<{ mode: string; amount: number }>('/api/portal/ticket-refunds', { ticketIds, mode }),
  appleWalletPass: (ticketId: string) => http.get<{ fileName: string; contentType: string; contentBase64: string }>(`/api/portal/tickets/${ticketId}/apple-wallet`),
  googleWalletLink: (ticketId: string) => http.get<{ url: string }>(`/api/portal/tickets/${ticketId}/google-wallet`),
  // The hire terms a hirer of this type must accept to book this venue, and the
  // equipment they may add. Both come from the council's own set-up.
  venueBookingTerms: (venueId: string, feeCategoryId?: string | null) => http.get<{ terms: { id: string; title: string; body: string; version: number } | null; resources: Array<{ id: string; name: string; category: string; quantity: number; unitPrice: number; priceBasis: string }> }>(`/api/portal/venues/${venueId}/booking-terms${feeCategoryId ? `?feeCategoryId=${feeCategoryId}` : ''}`),
  venueBooking: (id: string) => http.get<VenueBookingDetail>(`/api/portal/venue-bookings/${id}`),
  // `grandTotal` is the whole cost of the hire and includes the refundable bond;
  // `outstanding` is what is actually payable now. Both are returned so the screen
  // can label them apart instead of showing a total the invoice disagrees with.
  venueBookingFees: (id: string) => http.get<{ reference: string; venue: string; startAt: string; endAt: string; feeCategoryName?: string; status: string; lines: Array<{ label: string; qty: number; amount: number; gst: number; gstApplies?: boolean }>; totalGst: number; grandTotal: number; bondAmount?: number; bondStatus?: string | null; outstanding?: number; canPay?: boolean; cardSurchargePct?: number | null }>(`/api/portal/venue-bookings/${id}/fees`),
  createVenueBooking: (b: {
    venueId: string; startAt: string; endAt: string; rateBasis?: string;
    eventName?: string; eventDescription?: string; purpose?: string; attendees?: number | null; eventType?: string;
    intakeData?: Record<string, any>; contactName?: string; contactPhone?: string;
    // `tentative` places a provisional hold instead of a firm booking — offered
    // only when the venue's tentative policy (see Venue.tentative) allows it.
    propertyId?: string | null; tentative?: boolean; recurrence?: Recurrence | null;
    durationMinutes?: number | null; feeCategoryId?: string; setupTimeAllowed?: boolean; specialEvent?: boolean;
    applicationFeePaid?: boolean; insuranceMeets?: boolean; insuranceDoc?: InsuranceDoc | null;
    paymentOption?: 'now' | 'within_2h';
    acceptedTermsId?: string; resources?: Array<{ resourceId: string; quantity: number }>;
  }) => http.post<{ seriesId: string | null; booked: VenueBooking[]; skipped: Array<{ startAt: string; endAt: string; reason: string }>; count: number }>('/api/portal/venue-bookings', b),
  payVenueBooking: (id: string, b: { cardNumber?: string; hosted?: boolean; cvn?: string; expiryMonth?: string; expiryYear?: string; cardHolder?: string }) =>
    http.post<{ payment: any; finance: any; booking: VenueBooking }>(`/api/portal/venue-bookings/${id}/pay`, b),
  editVenueBooking: (id: string, b: any) =>
    http.post<VenueBookingDetail>(`/api/portal/venue-bookings/${id}/edit`, b),
  // Turn a provisional hold into a real booking. A hold the resident can place but
  // not confirm is a hold they have to ring the council about.
  confirmVenueHold: (id: string) => http.post<VenueBookingDetail>(`/api/portal/venue-bookings/${id}/confirm-hold`, {}),
  cancelVenueBooking: (id: string) => http.post<VenueBooking>(`/api/portal/venue-bookings/${id}/cancel`, {}),

  // ---- notifications (the council's messages to this resident) ----
  // Every one of these is scoped to the signed-in resident's own deliveries
  // server-side, so a guessed id reads nothing and changes nothing.
  notifications: (unreadOnly?: boolean) =>
    http.get<{ items: PortalNotification[]; unread: number }>(`/api/portal/notifications${unreadOnly ? '?unreadOnly=1' : ''}`),
  // Deliberately its own tiny endpoint: the badge is asked for on every launch
  // and must not cost a full inbox load. It answers 0 rather than failing when
  // the council has the module switched off.
  notificationCount: () => http.get<{ unread: number }>('/api/portal/notifications/count'),
  markNotificationRead: (id: string) => http.post<{ id: string; readAt: string }>(`/api/portal/notifications/${id}/read`, {}),
  markAllNotificationsRead: () => http.post<{ marked: number }>('/api/portal/notifications/read-all', {}),
  // Removes the resident's own copy. The message itself, and who it went to,
  // stay on the council's record — this is an inbox, not an audit trail.
  deleteNotification: (id: string) => http.del<{ id: string; deleted: boolean }>(`/api/portal/notifications/${id}`),
  notificationPreferences: () => http.get<NotificationCategoryPref[]>('/api/portal/notification-preferences'),
  // One decision at a time: send EITHER a categoryId (the whole category switch)
  // or a topicId (one topic within it), never both.
  setNotificationPreference: (b: { categoryId?: string; topicId?: string; enabled: boolean }) =>
    http.post<{ categoryId?: string; topicId?: string; enabled: boolean }>('/api/portal/notification-preferences', b),
  // HOW the resident wants to be told, which is a different question from whether
  // they want to hear at all. With a categoryId it applies to that category only;
  // without one it sets their account-wide default for the channel. Email, sms
  // and push are switchable — the in-app copy is the record and is always sent,
  // so the API refuses 'inapp' here rather than pretending it can be turned off.
  setNotificationChannel: (b: { categoryId?: string | null; channel: string; enabled: boolean }) =>
    http.post<{ categoryId: string | null; channel: string; enabled: boolean }>('/api/portal/notification-channels', b),

  // ---- push alerts (Web Push — one subscription per device) ----
  // The DEVICE subscription below is a separate thing from the per-category
  // `push` channel switch above, and both must be on for anything to arrive.
  // This one is "may the council reach this browser at all"; that one is "and
  // about what". Keeping them apart is what lets a resident sign a phone up once
  // and then decide, category by category, what is worth a buzz — and what lets
  // those choices survive them changing phones.
  pushConfig: () => http.get<PushConfig>('/api/portal/push/config'),
  // An upsert on the endpoint, so the app can call it on every start to keep the
  // subscription fresh without creating a second row for the same device.
  pushSubscribe: (b: {
    endpoint: string;
    keys: { p256dh?: string; auth?: string };
    expirationTime?: number | null;
    deviceLabel?: string | null;
    /** Which kind of device this browser is on, in the vocabulary the server
     *  de-duplicates on. It is what stops one notice arriving twice on a phone
     *  that has BOTH the store app and this page on its home screen. */
    deviceClass?: string | null;
  }) => http.post<{ id: string; deviceLabel: string | null; subscribed: boolean }>('/api/portal/push/subscribe', b),
  // Identified by endpoint rather than id, because this is the browser saying
  // "stop sending to ME" and the endpoint is what it knows itself by.
  pushUnsubscribe: (endpoint: string) =>
    http.post<{ removed: number }>('/api/portal/push/unsubscribe', { endpoint }),
  // Removing a device the resident no longer has, from the list on the settings
  // screen. Scoped to their own devices server-side.
  removePushDevice: (id: string) => http.del<{ removed: number }>(`/api/portal/push/devices/${id}`),

  // ---- push alerts (the STORE build: Apple APNs / Google FCM) ----
  // The native equivalent of pushSubscribe, and the reason the per-council store
  // builds exist at all: on iOS, Web Push only works once a resident has tapped
  // Share → Add to Home Screen, and there is no way for a page to detect that or
  // ask for it. A store build has a real device token and none of that ritual.
  //
  // Called on every launch, exactly like pushSubscribe: it is an upsert on the
  // token, so repeating it is free, and it is what keeps the registration from
  // being pruned as stale. `installationId` is the app's own value for this
  // install and is what makes a REISSUED token replace the old row instead of
  // adding a second one — Apple and Google both rotate tokens on their own
  // schedule, and without it a resident grows a phantom device per rotation.
  registerDevice: (b: {
    transport: 'apns' | 'fcm';
    token: string;
    deviceClass?: string | null;
    deviceLabel?: string | null;
    installationId?: string | null;
    bundleId?: string | null;
    environment?: 'sandbox' | 'production' | null;
    appVersion?: string | null;
  }) => http.post<{ id: string; deviceLabel: string | null; registered: boolean; transport: string }>(
    '/api/portal/push/register-device', b),
  // Identified by the token rather than the id, because this is the installation
  // saying "stop sending to ME" and the token is what it knows itself by.
  unregisterDevice: (b: { token?: string; installationId?: string }) =>
    http.post<{ removed: number }>('/api/portal/push/unregister-device', b),

  // ---- Consultations (public engagement hub) ----
  consultations: () => http.get<any[]>('/api/portal/consultations'),
  consultation: (idOrSlug: string) => http.get<any>(`/api/portal/consultations/${idOrSlug}`),
  consultationView: (id: string) => http.post<{ ok: boolean }>(`/api/portal/consultations/${id}/view`, {}),
  consultationSubscribe: (id: string, subscribe: boolean) => http.post<{ ok: boolean }>(`/api/portal/consultations/${id}/subscribe`, { subscribe }),
  consultationComment: (id: string, body: string) => http.post<{ id: string; status: string }>(`/api/portal/consultations/${id}/comments`, { body }),
  submitSurvey: (surveyId: string, b: { answers: Record<string, any>; demographics?: Record<string, any> }) =>
    http.post<{ id: string; participantId: string }>(`/api/portal/surveys/${surveyId}/respond`, b),
};
