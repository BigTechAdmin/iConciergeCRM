import type { NativeStackScreenProps } from '@react-navigation/native-stack';

/** Signed-out flow. */
export type AuthStackParamList = {
  SignIn: undefined;
  Register: undefined;
  /* Help and Information (CRM-04) can be read without signing in. */
  Help: undefined;
  HelpArticle: { id: string };
};

/** Signed-in flow (the resident app). */
export type AppStackParamList = {
  Home: undefined;
  Account: undefined;
  ChangePassword: undefined;
  /** Sign-in & Security: proving the email address, the resident's own second
   *  factor, and the account's own history. Carries no module key, exactly like
   *  Notification Settings: being able to protect your own account is not a
   *  feature a council gets to switch off. */
  Security: undefined;
  Properties: undefined;
  PropertyDetail: { id: string; address?: string };
  // Which bin goes out, and when: the whole published window for one property.
  BinCalendar: { id: string; address?: string };
  AddProperty: undefined;
  DirectDebit: undefined;
  Hardship: undefined;
  // Paying rates in the app: the payment form, and the ratepayer's own receipts
  // and account activity.
  PayRates: { propertyId?: string } | undefined;
  RatesHistory: undefined;
  ServiceRequests: { scope?: string } | undefined;
  ServiceRequestDetail: { id: string; reference?: string };
  /*
   * The ONE service-request screen. There used to be a second, AiServiceRequest,
   * which asked for a description, called the classifier, and then handed its
   * answer to this screen through the `ai*` parameters that used to be listed
   * here. Those parameters are gone with it: they carried a chosen request type,
   * which put this screen straight onto step 2 with a Submit button under the
   * resident's thumb and the type it had chosen shown nowhere at all. See the
   * note at the top of NewServiceRequestScreen.
   */
  /** `ai` only says which door the resident came through: it puts the cursor in
   *  the description box. The screen, the review card and the pickers are the
   *  same either way - see ServiceRequestsScreen. */
  NewServiceRequest: { propertyId?: string; draftId?: string; ai?: boolean } | undefined;
  AddComment: { id: string; reference?: string; councillor?: boolean };

  // Councillor Requests — an elected member's own channel into the organisation.
  // Reachable only when the signed-in account is flagged as a councillor; every
  // endpoint behind these screens enforces the same rule server-side.
  CouncillorRequests: undefined;
  CouncillorRequestDetail: { id: string; reference?: string };
  NewCouncillorRequest: { draftId?: string };

  // The councillor's governance screens: their meetings and papers, their own
  // voting record, their own declared interests, and what came of their own
  // requests. A step narrower than the Councillor Requests screens above, which
  // need only the councillor flag: every endpoint behind THESE re-reads the
  // elected members register and refuses unless the seat is current, so each
  // screen has to be able to explain a refusal arriving at any moment.
  CouncillorMeetings: undefined;
  // `reference` is the MEETING's reference, and it is here only to title the
  // screen. Nothing about an ITEM travels in a route parameter: on the web build
  // AppHeader writes the screen title into the browser tab, which the browser
  // then keeps in its history, and that is outside anything this app controls.
  CouncillorMeetingPack: { id: string; reference?: string };
  CouncillorVotingHistory: undefined;
  CouncillorInterests: undefined;
  CouncillorRequestOutcomes: undefined;

  RateRequest: { id: string; reference?: string };
  FormsList: undefined;
  DynamicScreen: { key: string; title?: string };
  // Notifications — the council's messages to this resident, and the resident's
  // own consent. Settings is reachable even where the council has switched the
  // module off: being able to stop the messages is not a feature a council gets
  // to turn off.
  Notifications: undefined;
  NotificationSettings: undefined;
  About: undefined;
  /**
   * How to reach the council: the phone number, the email address, the street
   * address and the opening hours, from the council's own configuration.
   *
   * Deliberately carries NO module key and is registered for every signed-in
   * account, exactly like Notification Settings above. Seventeen screens in
   * this app end a sentence with "contact the council", and a council able to
   * switch off the one screen that says how would leave every one of those
   * sentences pointing at nothing.
   */
  Contact: undefined;
  Placeholder: { title: string };
  // Venue booking (resident self-service)
  Venues: { pick?: boolean } | undefined;
  VenueSelection: undefined;
  VenueDetail: { id: string; name?: string };
  VenueAvailability: { id: string; name?: string };
  NewVenueBooking: { venueId: string; venueName?: string; date?: string; eventType?: string; attendees?: number };
  VenueBookings: undefined;
  BookSeveralSpaces: undefined;
  TicketEvents: undefined;
  TicketEvent: { id: string };
  MyTickets: undefined;
  Programs: undefined;
  MyPrograms: undefined;
  VenueBookingDetail: { id: string; reference?: string };
  VenueFees: { id: string; reference?: string };
  EditVenueBooking: { id: string; reference?: string };
  // Customer appointments (Concierge) — resident views + requests + cancels own.
  Appointments: undefined;
  RequestAppointment: undefined;
  // Permits (resident applies for + views their own).
  Permits: undefined;
  /** `editId` corrects an application already lodged, in the same form it was
   *  lodged in. Whether the edit window is open is the server's answer, not a
   *  status this screen interprets. */
  ApplyPermit: { editId?: string } | undefined;
  PermitDetail: { id: string; reference?: string };
  /** Paying a permit fee by card, the same way rates and venue hire are paid.
   *  Reached from the permit itself, so the id is always one the resident's own
   *  list gave them — and the server re-checks that it is theirs anyway. */
  PayPermit: { id: string; reference?: string };
  /* PARKING PERMITS. Part of the `permits` module rather than a module of its
     own — the server gates every parking route on the same @PermModule, so a
     council switching permits off switches parking off with it — but its own
     screens, because a parking permit is about a zone, a household and a
     vehicle and the generic permit form asks about none of those.
     Reached from the Permits screen, so these carry no MODULE_DESTINATIONS
     entry of their own. */
  ParkingPermits: undefined;
  ApplyParking: undefined;
  ParkingPermit: { id: string; reference?: string };

  /* PENALTY NOTICES. Two screens and no third: the detail screen carries the
     card form, because a penalty notice has no life after the money and a
     separate Pay screen would be a tap that exists for the architecture's
     benefit rather than the person's. There is no "ask for a review" screen
     either, deliberately — a review is a submission with a statutory decision
     attached, and the council's own wording for how to ask is on the detail. */
  MyInfringements: undefined;
  MyInfringement: { id: string };

  /* MY ANIMALS. Two screens and no third: the detail screen carries the card
     form, because an animal has one payable thing on it and a separate Pay
     screen would be a tap that exists for the architecture rather than for the
     person. There is no screen for an attack report and none for the pound:
     the first names an injured person and the second is a conversation to have
     with somebody, so the detail carries the pound's telephone number instead.
     See the note on MyAnimalsScreen. */
  MyAnimals: undefined;
  MyAnimal: { id: string };
  /* ORDERS AND NOTICES. The list and one matter, and nothing else: there is no
     appeal screen, because an appeal is lodged in the Land and Environment
     Court rather than with the council. See the note on MyOrdersScreen. */
  MyOrders: undefined;
  MyOrder: { id: string };
  /* REGULATED PREMISES. The list and one premises, and nothing else. There is
     no screen for the consent to publish, because that is an agreement given to
     the council and recorded by an officer rather than a switch; and there is
     no screen listing other businesses' ratings, because the published list is
     prepared on the staff side and published by the council itself. See the
     note on MyPremisesScreen. */
  MyPremises: undefined;
  MyPremisesDetail: { id: string };
  /* SWIMMING POOLS. The list and one pool, and NOTHING ELSE: there is no screen
     to certify a barrier, none to exempt one, and none to tell the council the
     gate has been fixed. The last of those is the one worth saying out loud,
     because it looks like a kindness: only an inspection makes a pool compliant,
     because the point of a barrier is that somebody stood at it and tried the
     gate. See the note on MyPoolScreen. */
  /* Complaints, compliments and suggestions (CRM-02). Part of the Service
     Requests module on the council's switches, because they are the same
     front counter, and their own option, not a request type. */
  Help: undefined;
  HelpArticle: { id: string };
  /* The assistant (CRM-15), signed in only. */
  Assistant: { mode?: 'ask' | 'do' } | undefined;
  Complaints: undefined;
  NewComplaint: { kind?: 'complaint' | 'compliment' | 'suggestion' };
  ComplaintDetail: { id: string };
  MyPool: undefined;
  MyPoolDetail: { id: string };
  /* FIRE SAFETY. The list, one building, and lodging a statement where the
     council has turned that on. The lodgement screen is reached from the
     building and is not in this list on its own, because a statement is about a
     schedule and a resident who could reach a bare form would be filling in a
     statement for a building nobody named. */
  MyFireSafety: undefined;
  MyFireSafetyDetail: { id: string };
  /* SUNDRY INVOICES. The list, one invoice, paying an account, and asking to
     pay by instalments. The last two take the DEBTOR ACCOUNT rather than the
     invoice, because both are about the account: a payment is allocated
     oldest-first across it and an arrangement is a promise about the whole of
     it. There is no screen for withdrawing a query, because taking a question
     back is something a person says to a person. */
  MyInvoices: undefined;
  CouncilServices: undefined;
  LandTitles: undefined;
  MyVehicles: undefined;
  MyLicence: undefined;
  MyBusiness: undefined;
  MyWorkersComp: undefined;
  MyEnterprises: undefined;
  MyEnterpriseServices: undefined;
  MyBonds: undefined;
  CommunityGrants: undefined;
  SportsgroundSeasons: undefined;
  LibraryLoans: undefined;
  Surveys: { invitation?: string } | undefined;
  SurveyAnswer: { surveyId?: string; invitation?: string; resume?: string; title?: string };
  // Build 45 (FRM-05): documents sent to this resident to sign.
  Signing: undefined;
  SignDocument: { id: string };
  DeclineDocument: { id: string; title: string };
  PropertyInfo: undefined;
  AddressRequests: undefined;
  InfoAccess: undefined;
  SpeakAtMeeting: undefined;
  GetInvolved: undefined;
  Impounded: undefined;
  Claims: undefined;
  AssistedBins: undefined;
  PersonalInfo: undefined;
  RatingCategory: undefined;
  RateRebates: undefined;
  BinChanges: undefined;
  NatureStrip: undefined;
  ResidentApply: { kind: 'animal' | 'pool' | 'pool_inspection' | 'premises' | 'fire_building'; poolId?: string };
  MyInvoiceDetail: { id: string };
  PayMyAccount: { debtorId: string; accountName?: string };
  AskForArrangement: { debtorId: string; accountName?: string };

  /* Development applications. There is no "Apply" screen and that is the
     design: a DA or a CDC is lodged on the NSW Planning Portal, and a second
     front door would be a lodgement the state never receives. */
  DevelopmentApplications: undefined;
  DevelopmentApplication: { id: string; reference?: string };
  PayDevelopmentFee: { id: string; reference?: string };
  // Waste bookings (resident books / edits / cancels / confirms own).
  WasteBookings: undefined;
  NewWasteBooking: { id?: string; iwasteless?: boolean } | undefined;
  WasteBookingDetail: { id: string; reference?: string };
  WasteNoticeboard: undefined;
  // Community engagement (public consultations).
  Consultations: undefined;
  ConsultationDetail: { id: string; title?: string };
  // `myAnswers` is the resident's OWN previous response, keyed by question id,
  // carried in from the consultation detail. Only one response per person is
  // kept and a new one replaces the old, so "Change my response" has to open
  // the answers being changed rather than an empty form.
  ConsultationSurvey: { survey: any; projectTitle?: string; demographics?: Record<string, boolean>; myAnswers?: Record<string, any> | null };
  // Council-staff designer mode (never a resident).
};

export type AppScreenProps<T extends keyof AppStackParamList> = NativeStackScreenProps<AppStackParamList, T>;
export type AuthScreenProps<T extends keyof AuthStackParamList> = NativeStackScreenProps<AuthStackParamList, T>;
